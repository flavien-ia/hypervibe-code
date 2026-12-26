#!/usr/bin/env node
// wrangler-env-init.mjs - Shell `export` lines for a Bash session about to run wrangler: the zone
// host's key, and the folder where pnpm puts wrangler on PATH.
//
// WHAT REMAINS TO RUN WRANGLER FOR
// --------------------------------
// The Workers an earlier version left in a project (before the shared clock): /add-domain repoints
// and redeploys them, /add-cron puts one to sleep. And the shared clock's sheet
// (scripts/clock/providers/cloudflare-worker/SETUP.md): the old workers of the account deleted
// (#legacy), the clock's live logs (#logs). Nothing makes a Worker any more.
//
// WHERE THE KEY COMES FROM
// ------------------------
// The vault (item CLOUDFLARE, field api_token). An older installation's environment variable
// (CLOUDFLARE_API_TOKEN, CF_API_TOKEN) is read only when the vault does not hold the key. A CLOSED
// vault is never "no key": nothing is exported, and wrangler, left to its own session, would deploy
// on another account or none while the skill says the vault's key is used (final review,
// 20/10/2026). The line `export HV_ZONE_KEY=<where>` says where the key came from (vault, env), or
// why there is none (closed, none): a skill reads it after the eval, before anything is deployed,
// since an eval loses the exit code.
//
// USAGE (in any SKILL that calls wrangler)
// ----------------------------------------
//   eval "$(node \"${CLAUDE_SKILL_DIR}/../../scripts/wrangler-env-init.mjs\")"
//   [ "$HV_ZONE_KEY" = vault ] || [ "$HV_ZONE_KEY" = env ] || echo "no key: nothing deployed"
//
// OUTPUT (stdout, eval-safe shell commands, never printed on their own)
// --------------------------------------------------------------------
//   export CLOUDFLARE_API_TOKEN='...'
//   export CF_API_TOKEN='...'
//   export HV_ZONE_KEY=vault                  # or env, closed, none
//   export PATH="$HOME/Library/pnpm:$PATH"   # when the pnpm folder exists
//
// Each value is single-quoted (no expansion), which works on Unix, macOS and Git Bash on Windows.
//
// Exit codes:
//   0 -> the lines written (HV_ZONE_KEY says whether a key was found)
//   2 -> the vault is closed: no key exported (HV_ZONE_KEY=closed), open it then run again

import { existsSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { readUserEnv } from "./_read-user-env.mjs";
import { getSecret } from "./vault/vault.mjs";

/** The lines to eval, and the exit code: {code, lines}. `read`, `readEnv`, `os`, `home`, `exists`:
 *  recettes only. */
export function envLines({ read = () => getSecret("CLOUDFLARE", "api_token"), readEnv = readUserEnv, os = platform(), home = homedir(), exists = existsSync } = {}) {
  const lines = [];
  let token = null;
  let from = "none";
  try {
    token = read();
    if (token) from = "vault";
  } catch (e) {
    if (e?.code === 2 || e?.code === 3) return { code: 2, lines: ["export HV_ZONE_KEY=closed"] };
    // Absent from the vault: an older installation's environment variable, below.
  }
  if (!token) {
    token = readEnv("CLOUDFLARE_API_TOKEN") || readEnv("CF_API_TOKEN") || null;
    if (token) from = "env";
  }
  if (token) {
    const quoted = `'${String(token).replace(/'/g, "'\\''")}'`;
    lines.push(`export CLOUDFLARE_API_TOKEN=${quoted}`);
    lines.push(`export CF_API_TOKEN=${quoted}`);
  }
  lines.push(`export HV_ZONE_KEY=${from}`);
  // The pnpm folder, per system. Always added when it exists: the shell finds the first match on
  // PATH, no harm in a repeat. Unix-style, which Git Bash on Windows accepts.
  const pnpmBin = os === "darwin" ? join(home, "Library", "pnpm") : os === "win32" ? join(home, "AppData", "Local", "pnpm") : join(home, ".local", "share", "pnpm");
  if (exists(pnpmBin)) {
    const unixPath = os === "win32" ? pnpmBin.replace(/^([A-Z]):/, (_, d) => `/${d.toLowerCase()}`).replace(/\\/g, "/") : pnpmBin;
    lines.push(`export PATH="${unixPath}:$PATH"`);
  }
  return { code: 0, lines };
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

if (launchedDirectly()) {
  const { code, lines } = envLines();
  if (code === 2) process.stderr.write("The vault is closed: the zone host's key cannot be read. Open it (_ensure-vault), then run this again. No key was exported.\n");
  process.stdout.write(`${lines.join("\n")}\n`);
  process.exitCode = code;
}
