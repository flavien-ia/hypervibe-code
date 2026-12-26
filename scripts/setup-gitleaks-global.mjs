#!/usr/bin/env node
// setup-gitleaks-global.mjs
// Idempotent machine-wide install of gitleaks + global pre-commit hook.
// Protects all repos on this machine (past/present/future) from secret leaks.
//
// Outputs a single line on stdout:
//   OK         → already installed + configured (no-op)
//   INSTALLED  → fresh setup completed (binary + hook + config + git config)
//   ERROR: <reason> → something went wrong (non-fatal - /start-hypervibe-code continues)
//
// Cross-platform: Windows, macOS, Linux. Node stdlib only (no extra deps).
// Respects the "no setx PATH" rule on Windows (uses [Environment]::SetEnvironmentVariable).

import { execSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  writeFileSync,
  chmodSync,
  readFileSync,
  unlinkSync,
  createWriteStream,
  readdirSync,
} from "node:fs";
import { homedir, tmpdir, platform, arch as osArch } from "node:os";
import { join, relative, isAbsolute } from "node:path";
import { createHash } from "node:crypto";
import https from "node:https";
import { chainBlock, ensureHooksChain } from "./ensure-hooks-chain.mjs";

// ─── Constants ──────────────────────────────────────────────────────────

const HOME = homedir();
const IS_WIN = platform() === "win32";
const IS_MAC = platform() === "darwin";
const IS_LINUX = platform() === "linux";
const ARCH = osArch() === "arm64" ? "arm64" : "x64";

const HOOK_DIR = join(HOME, ".git-hooks");
const HOOK_PATH = join(HOOK_DIR, "pre-commit");
const CONFIG_PATH = join(HOME, ".gitleaks.toml");
const HOOK_MARKER = "# hypervibe-managed gitleaks pre-commit";
const CONFIG_MARKER = "# hypervibe-managed gitleaks config";

// On Windows, in the user's home, never under %LOCALAPPDATA% (until 3.5.0). The Claude app for
// Windows is a packaged app (MSIX): what a program it starts writes under AppData lands in the
// app's private copy (AppData\Local\Packages\<app>\LocalCache\Local\...), which the person's own
// terminal never sees. The hook then found no binary for the person's own commits and let them
// through without a word (3.5.0 beta, 30/11/2026). The home folder itself is not redirected.
const LOCAL_APPDATA = process.env.LOCALAPPDATA || join(HOME, "AppData", "Local");
const INSTALL_DIR = IS_WIN
  ? join(HOME, ".hypervibe", "bin")
  : join(HOME, ".local", "bin");
const BIN_NAME = IS_WIN ? "gitleaks.exe" : "gitleaks";
const BIN_PATH_DEFAULT = join(INSTALL_DIR, BIN_NAME);
// Where the versions before 3.5.0 installed it on Windows: still used when it is really there.
const BIN_PATH_LEGACY = IS_WIN ? join(LOCAL_APPDATA, "gitleaks", BIN_NAME) : null;

// ─── Helpers ────────────────────────────────────────────────────────────

function bail(msg) {
  console.log(`ERROR: ${msg}`);
  process.exit(0);
}

function run(cmd) {
  try {
    return execSync(cmd, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return null;
  }
}

/** Whether a file under %LOCALAPPDATA% exists only in a packaged app's private copy of that
 *  folder (AppData\Local\Packages\<app>\LocalCache\Local\<same path>): seen from here, it exists;
 *  seen from the person's terminal, it does not. Always false outside Windows. */
export function privateCopyOnly(p, { win = IS_WIN, localAppData = LOCAL_APPDATA } = {}) {
  if (!win || !p) return false;
  const rel = relative(localAppData, p);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return false;
  let apps = [];
  try {
    apps = readdirSync(join(localAppData, "Packages"));
  } catch {
    return false;
  }
  return apps.some((app) => existsSync(join(localAppData, "Packages", app, "LocalCache", "Local", rel)));
}

/** The binary the current hook names, when the hook is ours: its `GITLEAKS="..."` line, brought
 *  back to a Windows path (the hook writes /c/Users/..., Git Bash style). */
export function hookBinary(hookText, win = IS_WIN) {
  if (!hookText || !hookText.includes(HOOK_MARKER)) return null;
  const m = hookText.match(/^GITLEAKS="([^"]+)"/m);
  if (!m) return null;
  return win ? m[1].replace(/^\/([a-zA-Z])\//, (_, d) => `${d.toUpperCase()}:/`) : m[1];
}

/** A binary that is really there for the person and answers its version. */
function usable(bin) {
  return Boolean(bin) && existsSync(bin) && !privateCopyOnly(bin) && Boolean(getGitleaksVersion(bin));
}

function findGitleaks(currentHook) {
  // 1. The binary the hook already uses: kept while it works, so that a re-run never moves a
  //    working hook (nor undoes one the person pointed elsewhere by hand).
  // 2. In PATH (which/where), every answer, in order.
  // 3. This install's location, then the one of the versions before 3.5.0.
  const lookup = IS_WIN ? "where gitleaks" : "command -v gitleaks";
  const candidates = [
    hookBinary(currentHook),
    ...(run(lookup) ?? "").split(/\r?\n/).map((l) => l.trim()),
    BIN_PATH_DEFAULT,
    BIN_PATH_LEGACY,
  ];
  return candidates.find(usable) ?? null;
}

function getGitleaksVersion(bin) {
  const out = run(`"${bin}" version`);
  if (!out) return null;
  const m = out.match(/v?(\d+\.\d+\.\d+)/);
  return m ? m[1] : null;
}

// Detect which command-line syntax this gitleaks version expects for staged-diff scanning.
// v8.22+ removed `protect` → use `git --staged` (NOT `--pre-commit` which scans unstaged diff)
// v8.x <8.22 supports both
function gitleaksScanCmd(version) {
  if (!version) return "git --staged"; // safest default for modern versions
  const [maj, min] = version.split(".").map(Number);
  if (maj < 8) return "protect --staged"; // very old, fallback
  if (maj === 8 && min < 22) return "protect --staged";
  return "git --staged";
}

async function httpsRequest(url, depth = 0, accept = null) {
  if (depth > 5) throw new Error("Too many redirects");
  return new Promise((resolve, reject) => {
    https
      .get(
        url,
        {
          headers: {
            "User-Agent": "hypervibe-setup-gitleaks",
            Accept: accept ?? "application/json,application/octet-stream,*/*",
          },
        },
        (res) => {
          if (
            res.statusCode >= 300 &&
            res.statusCode < 400 &&
            res.headers.location
          ) {
            res.resume();
            httpsRequest(res.headers.location, depth + 1, accept).then(resolve, reject);
            return;
          }
          resolve(res);
        },
      )
      .on("error", reject);
  });
}

// GitHub answers a 5xx or a 429 now and then, or drops the connection, on a request that passes a
// moment later (bench of 08/11/2026: a 504 on the release archive, and /start-hypervibe-code ended without the
// guard). Such a failure is asked again three times (2, 5 then 10 s) before it is said.
async function getPatiently(url, accept = null) {
  for (const wait of [2, 5, 10, 0]) {
    let res = null;
    try {
      res = await httpsRequest(url, 0, accept);
    } catch (e) {
      if (!wait) throw e;
    }
    if (res && !(res.statusCode >= 500 || res.statusCode === 429)) return res;
    if (!wait) return res;
    res?.resume();
    await new Promise((done) => setTimeout(done, wait * 1000));
  }
}

async function fetchJson(url) {
  const res = await getPatiently(url, null);
  if (res.statusCode !== 200) {
    throw new Error(`HTTP ${res.statusCode} on ${url}`);
  }
  let data = "";
  res.setEncoding("utf8");
  for await (const chunk of res) data += chunk;
  return JSON.parse(data);
}

async function fetchText(url, accept = null) {
  const res = await getPatiently(url, accept);
  if (res.statusCode !== 200) {
    throw new Error(`HTTP ${res.statusCode} on ${url}`);
  }
  let data = "";
  res.setEncoding("utf8");
  for await (const chunk of res) data += chunk;
  return data;
}

async function downloadFile(url, dest, accept = null) {
  const res = await getPatiently(url, accept);
  if (res.statusCode !== 200) {
    throw new Error(`HTTP ${res.statusCode} downloading ${url}`);
  }
  await new Promise((resolve, reject) => {
    const out = createWriteStream(dest);
    res.pipe(out);
    out.on("finish", () => out.close(resolve));
    out.on("error", reject);
  });
}

function platformAssetRegex() {
  const plat = IS_WIN ? "windows" : IS_MAC ? "darwin" : "linux";
  const archStr = ARCH;
  const ext = IS_WIN ? "zip" : "tar\\.gz";
  return new RegExp(`gitleaks_[\\d.]+_${plat}_${archStr}\\.${ext}$`);
}

async function installGitleaks() {
  const release = await fetchJson(
    "https://api.github.com/repos/gitleaks/gitleaks/releases/latest",
  );
  const rx = platformAssetRegex();
  const asset = release.assets.find((a) => rx.test(a.name));
  if (!asset) {
    throw new Error(
      `No gitleaks asset matching ${rx} in release ${release.tag_name}`,
    );
  }

  // The release also publishes `gitleaks_<v>_checksums.txt`, in the same
  // assets array we just parsed: no extra request, and no reason to install
  // an archive we did not verify. Same origin serves both, so this proves the
  // transfer was intact, not who signed the release (there is no .sig upstream);
  // it is still the difference between "downloaded" and "downloaded unchanged".
  const sums = release.assets.find((a) => /_checksums\.txt$/.test(a.name));
  if (!sums) {
    throw new Error(
      `Release ${release.tag_name} publishes no checksums file: refusing to install an unverified binary`,
    );
  }

  // A piece of the release is read by its public link, and by the API when that link fails (bench
  // of 08/11/2026: github.com's release pages answered 504 for minutes while the API answered).
  // Same file either way: the checksum below proves it.
  const fromAsset = async (a, read) => {
    try {
      return await read(a.browser_download_url, null);
    } catch (e) {
      if (!a.url) throw e;
      return read(a.url, "application/octet-stream");
    }
  };

  mkdirSync(INSTALL_DIR, { recursive: true });
  const tmpFile = join(tmpdir(), asset.name);
  await fromAsset(asset, (u, accept) => downloadFile(u, tmpFile, accept));

  const attendu = (await fromAsset(sums, (u, accept) => fetchText(u, accept)))
    .split(/\r?\n/)
    .map((l) => l.trim().split(/\s+/))
    .find((parts) => parts.length >= 2 && parts[parts.length - 1] === asset.name)?.[0];
  if (!attendu) {
    try { unlinkSync(tmpFile); } catch {}
    throw new Error(`No checksum for ${asset.name} in ${sums.name}`);
  }
  const obtenu = createHash("sha256").update(readFileSync(tmpFile)).digest("hex");
  if (obtenu !== attendu.toLowerCase()) {
    try { unlinkSync(tmpFile); } catch {}
    throw new Error(
      `Checksum mismatch for ${asset.name}: expected ${attendu.slice(0, 12)}..., got ${obtenu.slice(0, 12)}... (download discarded)`,
    );
  }

  if (IS_WIN) {
    expandZip(tmpFile, INSTALL_DIR);
  } else {
    const r = spawnSync(
      "tar",
      ["xzf", tmpFile, "-C", INSTALL_DIR, "gitleaks"],
      { encoding: "utf8" },
    );
    if (r.status !== 0) {
      throw new Error(`tar extract failed: ${r.stderr || r.stdout}`);
    }
    chmodSync(BIN_PATH_DEFAULT, 0o755);
  }

  try {
    unlinkSync(tmpFile);
  } catch {}

  if (!existsSync(BIN_PATH_DEFAULT)) {
    throw new Error(
      `gitleaks binary not found at ${BIN_PATH_DEFAULT} after extraction`,
    );
  }
  return BIN_PATH_DEFAULT;
}

function ensurePathOnWindows() {
  // CRITICAL: never use `setx PATH ...` - see global CLAUDE.md rule.
  // Use PowerShell [Environment]::SetEnvironmentVariable which writes REG_SZ
  // and reads the resolved (expanded) current value.
  //
  // Pass INSTALL_DIR via env var (not string interpolation) so we never have
  // to worry about backslash escaping between JS, PowerShell, and the registry.
  const ps = `
$user = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not $user) { $user = "" }
$target = $env:HYPERVIBE_GITLEAKS_TARGET
if ($user -notlike "*$target*") {
  $sep = ""
  if ($user -and -not $user.EndsWith(";")) { $sep = ";" }
  $new = "$user$sep$target"
  [Environment]::SetEnvironmentVariable("Path", $new, "User")
  Write-Output "ADDED"
} else {
  Write-Output "ALREADY"
}
  `.trim();
  const r = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps],
    {
      encoding: "utf8",
      env: { ...process.env, HYPERVIBE_GITLEAKS_TARGET: INSTALL_DIR },
    },
  );
  if (r.status !== 0) {
    throw new Error(`PATH update failed: ${r.stderr || r.stdout}`);
  }
  return r.stdout.trim();
}

function ensurePathOnUnix() {
  const rcPath = IS_MAC ? join(HOME, ".zshrc") : join(HOME, ".bashrc");
  const marker = "# gitleaks (hypervibe)";
  let existing = "";
  try {
    existing = readFileSync(rcPath, "utf8");
  } catch {}
  if (existing.includes(marker)) return "ALREADY";
  // ~/.local/bin in PATH? If yes, no need to add - just leave the marker.
  const line = `export PATH="$HOME/.local/bin:$PATH"  ${marker}`;
  writeFileSync(
    rcPath,
    existing + (existing.endsWith("\n") || !existing ? "" : "\n") + line + "\n",
  );
  return "ADDED";
}

function toPosixPath(p) {
  if (!IS_WIN) return p;
  // C:\Users\foo → /c/Users/foo (Git Bash style)
  return (
    "/" + p.replace(/^([A-Z]):/, (_, d) => d.toLowerCase()).replace(/\\/g, "/")
  );
}

/** The hook's text for this binary and this version. */
export function hookContent(gitleaksPath, version) {
  const binPosix = toPosixPath(gitleaksPath);
  const scanCmd = gitleaksScanCmd(version);

  return `#!/usr/bin/env sh
${HOOK_MARKER}
# Auto-installed by Hypervibe /start-hypervibe-code. Scans staged changes for secrets.
# Bypass exceptionally with: git commit --no-verify
# Allowlist false positives in ~/.gitleaks.toml
# Uninstall: git config --global --unset core.hooksPath && rm "$0"

${chainBlock("pre-commit")}
GITLEAKS="${binPosix}"
if [ ! -x "$GITLEAKS" ]; then
  ALT=$(command -v gitleaks 2>/dev/null)
  [ -n "$ALT" ] && GITLEAKS="$ALT"
fi
# No scanner, no commit (until 3.5.0 the commit went through, with a line nobody saw): a guard
# that vanishes in silence is worse than none, since the person believes they are protected.
if [ -z "$GITLEAKS" ] || [ ! -x "$GITLEAKS" ]; then
  echo "" 1>&2
  echo "[gitleaks] Commit BLOCKED - gitleaks was not found at ${binPosix}: the secret scan cannot run." 1>&2
  echo "[gitleaks] Run /start-hypervibe-code again (Hypervibe) to reinstall it." 1>&2
  echo "[gitleaks] For this commit only, knowingly: git commit --no-verify" 1>&2
  exit 1
fi

# The config flag is written inline, never through a variable: an unquoted
# expansion splits on spaces, so a $HOME like /c/Users/First Last became two
# arguments and gitleaks failed to load its config, blocking EVERY commit on
# every repo. Quoting the variable is not enough either, since an empty one
# would still be passed as an empty argument.
if [ -f "$HOME/.gitleaks.toml" ]; then
  "$GITLEAKS" ${scanCmd} --redact --no-banner --config="$HOME/.gitleaks.toml"
else
  "$GITLEAKS" ${scanCmd} --redact --no-banner
fi
RC=$?
if [ $RC -ne 0 ]; then
  echo "" 1>&2
  echo "[gitleaks] Commit BLOCKED - a secret was detected in your staged changes." 1>&2
  echo "[gitleaks] Exceptional bypass: git commit --no-verify" 1>&2
  echo "[gitleaks] Or add an exception in ~/.gitleaks.toml" 1>&2
  exit 1
fi
exit 0
`;
}

/** Writes the hook only when its text changes, and says whether it did: a re-run that rewrote
 *  the hook used to answer OK all the same (3.5.0 beta, 30/11/2026). */
function writeHook(gitleaksPath, version, currentHook) {
  const hook = hookContent(gitleaksPath, version);
  if (hook === currentHook) return false;
  if (!existsSync(HOOK_DIR)) mkdirSync(HOOK_DIR, { recursive: true });
  writeFileSync(HOOK_PATH, hook);
  if (!IS_WIN) chmodSync(HOOK_PATH, 0o755);
  return true;
}

function writeConfigIfMissing() {
  if (existsSync(CONFIG_PATH)) {
    try {
      const content = readFileSync(CONFIG_PATH, "utf8");
      return content.includes(CONFIG_MARKER) ? "ALREADY" : "USER_OWNED";
    } catch {
      return "USER_OWNED";
    }
  }
  const cfg = `${CONFIG_MARKER}
# Global gitleaks allowlist - minimizes false positives on placeholders,
# lockfiles, fixtures, and typical Hypervibe patterns.
# You can safely edit this file: it will not be overwritten by re-runs.

[extend]
useDefault = true

[allowlist]
description = "Hypervibe global allowlist"
paths = [
  '''(^|/)\\.env\\.(example|sample|template)$''',
  '''(^|/)pnpm-lock\\.yaml$''',
  '''(^|/)package-lock\\.json$''',
  '''(^|/)yarn\\.lock$''',
  '''(^|/)__fixtures__/''',
  '''(^|/)__snapshots__/''',
  '''(^|/)test/fixtures/''',
  '''(^|/)tests/fixtures/''',
  '''(^|/)CHANGELOG\\.md$''',
  '''(^|/)\\.git-hooks/''',
]
regexes = [
  '''postgres(ql)?://postgres:password@localhost''',
  '''postgres(ql)?://user:password@''',
  '''sk-XXX''',
  '''sk-proj-XXX''',
  '''your[-_]?api[-_]?key''',
  '''<your[-_].*[-_]here>''',
]
`;
  writeFileSync(CONFIG_PATH, cfg);
  return "CREATED";
}

/** Unpacks a zip on Windows, over what is there. A quote in a path (an account named O'Brien) is
 *  doubled, as PowerShell reads it in a quoted text; no shell in between. */
export function expandZip(zip, dir) {
  const quoted = (p) => `'${String(p).replace(/'/g, "''")}'`;
  const r = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `$ErrorActionPreference = 'Stop'; Expand-Archive -LiteralPath ${quoted(zip)} -DestinationPath ${quoted(dir)} -Force`],
    { encoding: "utf8", windowsHide: true },
  );
  if (r.status !== 0) throw new Error(`PowerShell extract failed: ${r.stderr || r.stdout}`);
}

function ensureHooksPath() {
  const current = run("git config --global --get core.hooksPath");
  // Git for Windows has a quirk: if core.hooksPath uses MSYS/Cygwin-style
  // paths like `/c/Users/...`, Git invokes the hook but ignores its exit
  // code (silent skip - confirmed empirically). Use native forward-slash
  // Windows paths instead: `C:/Users/...`.
  const target = IS_WIN ? HOOK_DIR.replace(/\\/g, "/") : HOOK_DIR;
  // Tolerate prior installs that may have stored variants.
  const accepted = [
    target,
    HOOK_DIR,
    HOOK_DIR.replace(/\\/g, "/"),
    toPosixPath(HOOK_DIR),
    "~/.git-hooks",
  ];
  if (current && !accepted.includes(current)) {
    return { state: "CONFLICT", current };
  }
  if (current === target) return { state: "ALREADY" };
  run(`git config --global core.hooksPath "${target}"`);
  // Read back: git may refuse to write (its settings locked or read-only), and a protection that
  // is not on must never be said to be.
  if (run("git config --global --get core.hooksPath") !== target) {
    throw new Error("git did not keep core.hooksPath: the scan before each commit is NOT on (git's global settings may be locked or read-only)");
  }
  return { state: "SET" };
}

// ─── Main ───────────────────────────────────────────────────────────────

async function main() {
  let installedBin = false;

  // 0) The hook as it stands (its binary is the first one tried, and its text tells whether
  //    anything changes).
  let currentHook = null;
  try {
    currentHook = readFileSync(HOOK_PATH, "utf8");
  } catch {}

  // 1) Discover / install gitleaks
  let bin = findGitleaks(currentHook);
  if (!bin) {
    try {
      bin = await installGitleaks();
      installedBin = true;
    } catch (e) {
      return bail(`gitleaks install failed: ${e.message}`);
    }
  }

  // 2) Detect version to choose the right scan command
  const version = getGitleaksVersion(bin);

  // 3) PATH (best-effort, idempotent - hook uses absolute path anyway,
  //    but having gitleaks in PATH is nice for manual invocation).
  //    Only when binary is in our managed location; if user has a system-wide
  //    install (e.g. brew), don't touch their PATH.
  let pathState = "SKIP";
  if (bin === BIN_PATH_DEFAULT) {
    try {
      pathState = IS_WIN ? ensurePathOnWindows() : ensurePathOnUnix();
    } catch {
      pathState = "ERROR";
    }
  }

  // 4) Hook
  const hookExisted = existsSync(HOOK_PATH);
  const hookIsOurs = Boolean(currentHook?.includes(HOOK_MARKER));
  if (hookExisted && !hookIsOurs) {
    return bail(
      `~/.git-hooks/pre-commit already exists and is not Hypervibe-managed. Manual merge required.`,
    );
  }
  // Written only when its text changes, and then said (INSTALLED, never OK).
  let hookWritten;
  try {
    hookWritten = writeHook(bin, version, currentHook);
  } catch (e) {
    return bail(`hook write failed: ${e.message}`);
  }

  // 5) Config
  let cfgState;
  try {
    cfgState = writeConfigIfMissing();
  } catch (e) {
    return bail(`config write failed: ${e.message}`);
  }

  // 6) core.hooksPath
  let hp;
  try {
    hp = ensureHooksPath();
  } catch (e) {
    return bail(`git config update failed: ${e.message}`);
  }
  if (hp.state === "CONFLICT") {
    return bail(
      `core.hooksPath already set to "${hp.current}". Manual merge required.`,
    );
  }

  // 6b) The pre-push chain hook: hands over to each repository's own
  //     .hooks/pre-push (the recette installed by /add-test). Written here so
  //     that every /start-hypervibe-code equips the machine for it, alongside the scan.
  //     A foreign pre-push is left alone: it must not fail the gitleaks setup.
  let chainState = "OK";
  try {
    chainState = ensureHooksChain();
  } catch {
    chainState = "ERROR";
  }

  // 7) Decide OK vs INSTALLED
  //    OK = nothing changed (full idempotent re-run)
  //    INSTALLED = at least one thing was set up this run
  const changed =
    installedBin ||
    !hookExisted ||
    !hookIsOurs ||
    hookWritten ||
    cfgState === "CREATED" ||
    hp.state === "SET" ||
    pathState === "ADDED" ||
    chainState === "INSTALLED";
  console.log(changed ? "INSTALLED" : "OK");
}

// ─── Launched as a script, or imported ────────────────────────────────────────
// Node gives a module its real path and keeps in argv[1] the path as it was typed. Compared as
// they come, the two differ as soon as the plugin is reached through a symbolic link (macOS's
// temporary folder, a ~/.claude kept by a configuration repository): the script then did
// nothing and exited 0, "I could not" read as "nothing to report" (3.3.9).
// Both are read to their real path. The same block in every script, held by
// tests/test-entry-point.mjs.
import { realpathSync as realPathOf } from "node:fs";
import { fileURLToPath as pathOfUrl } from "node:url";
function launchedDirectly() {
  try {
    if (!process.argv[1]) return false;
    const self = realPathOf(pathOfUrl(import.meta.url));
    const launched = realPathOf(process.argv[1]);
    return process.platform === "win32" ? self.toLowerCase() === launched.toLowerCase() : self === launched;
  } catch {
    return false;
  }
}

// Run as a script only: a recette imports the helpers above without installing anything.
if (launchedDirectly()) main().catch((e) => bail(e.message || String(e)));
