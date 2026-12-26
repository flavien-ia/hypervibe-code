#!/usr/bin/env node
// test-gitleaks-hook.mjs - Recette of the machine-wide gitleaks hook (3.5.0 beta, 30/11/2026).
//
// Three faults seen together on a Windows machine running the Claude app:
//   1. the binary was installed under %LOCALAPPDATA%, which the packaged app (MSIX) redirects to
//      its private copy: the person's own terminal never saw it;
//   2. the hook then let the commit through, with a line nobody read;
//   3. every re-run rewrote the hook (undoing the person's own fix) and still answered OK.
// This recette asserts the opposite: a file that exists only in a packaged app's private copy is
// told apart, a binary the hook already uses is found again, a hook without its scanner REFUSES
// the commit, and a hook is only written when its text changes. The commits run in throwaway
// repositories with a throwaway global config: nothing of the machine is touched.
//
//   node tests/test-gitleaks-hook.mjs

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "setup-gitleaks-global.mjs");
const { privateCopyOnly, hookBinary, hookContent } = await import(pathToFileURL(SCRIPT).href);

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

const base = mkdtempSync(join(tmpdir(), "hypervibe-gitleaks-"));

// ── 1. A file that exists only in a packaged app's private copy ──
const local = join(base, "AppData", "Local");
const legacy = join(local, "gitleaks", "gitleaks.exe");
mkdirSync(join(local, "Packages", "Claude_test", "LocalCache", "Local", "gitleaks"), { recursive: true });
writeFileSync(join(local, "Packages", "Claude_test", "LocalCache", "Local", "gitleaks", "gitleaks.exe"), "");
check("a binary present only in the app's private copy is told apart", privateCopyOnly(legacy, { win: true, localAppData: local }) === true);
check("... another file of the same folder, without a private copy, is not", privateCopyOnly(join(local, "autre", "x.exe"), { win: true, localAppData: local }) === false);
check("... a file outside AppData is never one (the home folder is not redirected)", privateCopyOnly(join(base, ".hypervibe", "bin", "gitleaks.exe"), { win: true, localAppData: local }) === false);
check("... and nothing is one outside Windows", privateCopyOnly(legacy, { win: false, localAppData: local }) === false);

// ── 2. The binary the hook already uses ──
// The hook as Windows writes it (a Git Bash path): hookContent converts a path only on Windows, so the
// text is set here, and the reading is checked on every system (red on macOS, 02/12/2026).
const ours = hookContent(["C:", "Users", "alex", ".hypervibe", "bin", "gitleaks.exe"].join("\\"), "8.30.0").replace(/^GITLEAKS="[^"]*"/m, 'GITLEAKS="/c/Users/alex/.hypervibe/bin/gitleaks.exe"');
check("the hook's binary is read back as a Windows path", hookBinary(ours, true) === ["C:", "Users", "alex", ".hypervibe", "bin", "gitleaks.exe"].join("/"), hookBinary(ours, true));
check("... a hook that is not ours names none", hookBinary('#!/bin/sh\nGITLEAKS="/x/gitleaks"\n', true) === null);
check("... no hook, no binary", hookBinary(null, true) === null);

// ── 3. The hook in a real commit ──
const globalCfg = join(base, "gitconfig-global");
writeFileSync(globalCfg, "");
// The machine's own gitleaks, wherever it is on the PATH, is kept out: the hook would otherwise
// find it there, and the case "no scanner" would test nothing.
const sep = process.platform === "win32" ? ";" : ":";
const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
const withoutGitleaks = (process.env[pathKey] ?? "")
  .split(sep)
  .filter((d) => d && !existsSync(join(d, "gitleaks")) && !existsSync(join(d, "gitleaks.exe")))
  .join(sep);
const env = { ...process.env, [pathKey]: withoutGitleaks, GIT_CONFIG_GLOBAL: globalCfg, GIT_CONFIG_NOSYSTEM: "1", HOME: base, USERPROFILE: base };
const git = (dir, args) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", env });

function repoWithHook(name, binary) {
  const hooks = join(base, `${name}-hooks`);
  mkdirSync(hooks);
  const hook = join(hooks, "pre-commit");
  writeFileSync(hook, hookContent(binary, "8.30.0"), { mode: 0o755 });
  chmodSync(hook, 0o755);
  const repo = join(base, name);
  mkdirSync(repo);
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.email", "recette@example.test"]);
  git(repo, ["config", "user.name", "recette"]);
  git(repo, ["config", "core.hooksPath", hooks.replace(/\\/g, "/")]);
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, ["add", "a.txt"]);
  return repo;
}
const committed = (repo) => git(repo, ["rev-parse", "--verify", "-q", "HEAD"]).status === 0;

// A stand-in scanner: a script whose exit code is the verdict.
function fakeScanner(name, code) {
  const p = join(base, name);
  writeFileSync(p, `#!/bin/sh\nexit ${code}\n`, { mode: 0o755 });
  chmodSync(p, 0o755);
  return p;
}

const missing = repoWithHook("sans-binaire", join(base, "nulle-part", "gitleaks.exe"));
const r1 = git(missing, ["commit", "-q", "-m", "premier"]);
check("no scanner: the commit is REFUSED", r1.status !== 0 && !committed(missing), `exit ${r1.status}`);
check("... and the reason is said, with the repair and the knowing bypass", /not found/.test(r1.stderr) && /\/start/.test(r1.stderr) && /--no-verify/.test(r1.stderr), r1.stderr.trim());

const clean = repoWithHook("propre", fakeScanner("scanner-ok", 0));
const r2 = git(clean, ["commit", "-q", "-m", "premier"]);
check("a scanner that finds nothing: the commit goes through", r2.status === 0 && committed(clean), r2.stderr.trim());

const leak = repoWithHook("secret", fakeScanner("scanner-secret", 1));
const r3 = git(leak, ["commit", "-q", "-m", "premier"]);
check("a scanner that finds a secret: the commit is refused", r3.status !== 0 && !committed(leak) && /secret was detected|secret a ete detecte/.test(r3.stderr), `exit ${r3.status}`);

// ── 3b. The machine's git setting, read back after it is written ──
// The script itself, with a stand-in scanner already installed: nothing is downloaded, and git's
// global settings are a file of this bench.
{
  const home = join(base, "poste l'essai");
  const win = process.platform === "win32";
  const bin = join(home, win ? ".hypervibe" : ".local", "bin", win ? "gitleaks.exe" : "gitleaks");
  mkdirSync(dirname(bin), { recursive: true });
  // On Windows a real program is needed: Node answers any "version" request without harm.
  if (win) copyFileSync(process.execPath, bin);
  else {
    writeFileSync(bin, "#!/bin/sh\necho 8.30.0\n", { mode: 0o755 });
    chmodSync(bin, 0o755);
  }
  const cfg = join(base, "gitconfig-poste");
  writeFileSync(cfg, "");
  const preload = join(base, "sans-path.mjs");
  // The bench never touches this computer's PATH: PowerShell answers nothing here.
  writeFileSync(preload, `import cp from "node:child_process"; import { syncBuiltinESMExports } from "node:module";
const real = cp.spawnSync; const realExec = cp.execSync;
cp.spawnSync = (c, ...a) => (/powershell/i.test(String(c)) ? { status: 0, stdout: "", stderr: "" } : real(c, ...a));
cp.execSync = (c, ...a) => { if (/powershell|setx/i.test(String(c))) return ""; return realExec(c, ...a); };
syncBuiltinESMExports();`);
  const play = () => spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, SCRIPT], { encoding: "utf8", env: { ...env, GIT_CONFIG_GLOBAL: cfg, HOME: home, USERPROFILE: home, SHELL: "/bin/sh" }, windowsHide: true, timeout: 60000 });
  // Git's settings held by another program: git refuses to write them.
  writeFileSync(`${cfg}.lock`, "");
  let r = play();
  check("git's settings that cannot be written: ERROR, never a protection said to be on", /^ERROR: .*core\.hooksPath/m.test(r.stdout) && !/^(OK|INSTALLED)/m.test(r.stdout), `${r.stdout}${r.stderr}`.trim().slice(0, 300));
  rmSync(`${cfg}.lock`);
  r = play();
  check("... once they can be: installed, and the setting is there", /^(OK|INSTALLED)/m.test(r.stdout) && /hooksPath/i.test(readFileSync(cfg, "utf8")), `${r.stdout}${r.stderr}`.trim().slice(0, 300));
}

// ── 3c. The archive unpacked on Windows, whatever the folder's name ──
if (process.platform === "win32") {
  const from = join(base, "source l'une");
  const to = join(base, "chez Hélène O'Brien");
  mkdirSync(from);
  mkdirSync(to);
  writeFileSync(join(from, "gitleaks.exe"), "binaire");
  const zip = join(from, "g.zip");
  spawnSync("powershell.exe", ["-NoProfile", "-Command", `Compress-Archive -LiteralPath '${join(from, "gitleaks.exe").replace(/'/g, "''")}' -DestinationPath '${zip.replace(/'/g, "''")}'`], { windowsHide: true });
  let error = "";
  try {
    const { expandZip } = await import(pathToFileURL(SCRIPT).href);
    expandZip(zip, to);
  } catch (e) {
    error = e.message;
  }
  check("an apostrophe or an accent in the person's folder does not stop the unpacking", existsSync(join(to, "gitleaks.exe")), error);
}

// ── 4. What the script decides, read in its source ──
const src = readFileSync(SCRIPT, "utf8");
check("on Windows the binary goes to the home folder, never under AppData", /IS_WIN\s*\n?\s*\? join\(HOME, "\.hypervibe", "bin"\)/.test(src));
check("the hook is written only when its text changes, and that is said (INSTALLED)", /if \(hook === currentHook\) return false;/.test(src) && /hookWritten \|\|/.test(src));
check("the binary the hook uses is tried first", /hookBinary\(currentHook\)/.test(src));
check("a binary seen only in the app's private copy is never taken", /!privateCopyOnly\(bin\)/.test(src));

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.error(`${failures} ECHEC(S)`);
  process.exit(1);
}
