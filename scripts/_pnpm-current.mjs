#!/usr/bin/env node
// _pnpm-current.mjs - The pnpm a command of the harness really runs is recent enough (11 or later).
//
// Why this file exists (23/12/2026). A machine can hold two pnpm: the one Node was installed with,
// first on the PATH, and a newer one elsewhere. `pnpm self-update` then fails or updates the other
// one, and the advice given until then (`npm i -g pnpm@latest`) installed a second pnpm that nothing
// runs. The project was created with the old one, and the check of its dependencies, which needs
// pnpm 11, answered an error that was taken for "nothing to report".
//
// So the pnpm that answers is looked for where it is, and that one is replaced, by what installed it.
//
//   node _pnpm-current.mjs
//       One JSON object: { ok, version, path, installedBy, command?, tried }. `command` is the gesture
//       that is left when `ok` is false. Exit: 0 recent enough, 1 not.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

export const PNPM_MIN = 11;
export const majorOf = (version) => Number.parseInt(String(version ?? "").trim().split(".")[0], 10) || 0;

const paths = (platform) => (platform === "win32" ? path.win32 : path.posix);
const names = (platform) => (platform === "win32" ? ["pnpm.exe", "pnpm.cmd", "pnpm"] : ["pnpm"]);

/** The pnpm a command runs: the first of the PATH, as { dir, file }, or null. */
export function firstPnpm({ env = process.env, platform = process.platform, exists = existsSync } = {}) {
  const p = paths(platform);
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH");
  for (const raw of String(env[key] ?? "").split(platform === "win32" ? ";" : ":")) {
    const dir = raw.trim().replace(/^"|"$/g, "");
    if (!dir) continue;
    for (const name of names(platform)) if (exists(p.join(dir, name))) return { dir, file: p.join(dir, name) };
  }
  return null;
}

/** What installed it, and the command that replaces THAT one: { by, command }. command null: nothing
 *  known replaces it, the file is the person's to take away. */
export function replacementOf(found, { platform = process.platform, exists = existsSync, read = (f) => readFileSync(f, "utf8"), real = realpathSync } = {}) {
  const p = paths(platform);
  let shim = "";
  let target = found.file;
  try {
    if (!found.file.endsWith(".exe")) shim = read(found.file).slice(0, 4000);
  } catch {
    shim = "";
  }
  try {
    target = real(found.file);
  } catch {
    target = found.file;
  }
  if (/corepack/i.test(shim) || /[\\/]corepack[\\/]/i.test(target)) return { by: "corepack", command: "corepack prepare pnpm@latest --activate" };
  if (/[\\/]Cellar[\\/]/.test(target)) return { by: "homebrew", command: "brew upgrade pnpm" };
  // npm keeps a global package beside its commands on Windows, under lib/ elsewhere.
  const prefix = platform === "win32" ? found.dir : p.dirname(found.dir);
  const kept = platform === "win32" ? p.join(prefix, "node_modules", "pnpm") : p.join(prefix, "lib", "node_modules", "pnpm");
  if (exists(kept)) return { by: "npm", command: `npm install -g --prefix "${prefix}" pnpm@latest` };
  return { by: "unknown", command: null };
}

/** Brings the pnpm that answers to 11 or later: its own update first, then the one of what installed
 *  it. Never throws, never says it worked without reading the version again.
 *  @param {{capture:(cmd:string)=>{stdout?:string}, run:(cmd:string)=>unknown, find?:Function, replacement?:Function}} o */
export function ensurePnpm({ capture, run, find = firstPnpm, replacement = replacementOf }) {
  const version = () => String(capture("pnpm --version").stdout ?? "").trim();
  const tried = [];
  let v = version();
  const answer = (more = {}) => ({ ok: majorOf(v) >= PNPM_MIN, version: v || null, tried, ...more });
  if (majorOf(v) >= PNPM_MIN) return answer();
  tried.push("pnpm self-update");
  run("pnpm self-update");
  v = version();
  if (majorOf(v) >= PNPM_MIN) return answer();
  const found = find();
  if (!found) return answer({ path: null, installedBy: null });
  const { by, command } = replacement(found);
  if (command) {
    tried.push(command);
    run(command);
    v = version();
  }
  return answer({ path: found.file, installedBy: by, ...(majorOf(v) >= PNPM_MIN ? {} : { command }) });
}

/** What is left to do, in one sentence, when it is still too old. */
export function pnpmAdvice(state) {
  if (!state.path) return "No pnpm answers on this machine's PATH: run /start-hypervibe-code, which installs it.";
  return state.command
    ? `The one that answers is ${state.path}. Replace that one: ${state.command} (a refusal of the system asks for a terminal with administrator rights). Installing pnpm elsewhere changes nothing while this one comes first.`
    : `The one that answers is ${state.path}, and nothing known here installed it: it has to be updated the way it was installed, or taken away so that a newer one answers.`;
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
  // The commands' own output goes to the error output: the answer is alone on the standard one.
  const sh = (cmd) => spawnSync(cmd, { shell: true, encoding: "utf8", windowsHide: true });
  const state = ensurePnpm({ capture: sh, run: (cmd) => process.stderr.write(sh(cmd).stderr ?? "") });
  process.stdout.write(`${JSON.stringify({ ...state, ...(state.ok ? {} : { advice: pnpmAdvice(state) }) }, null, 2)}\n`);
  process.exitCode = state.ok ? 0 : 1;
}
