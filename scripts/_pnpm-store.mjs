// _pnpm-store.mjs - The environment a `pnpm` command of the plugin runs with: the store the
// project was installed from, named to pnpm, for that command only.
//
// Why this file exists. Beta 3.5.0, 11/11/2026, on Windows: every `pnpm add` a setup script
// launched (setup-db, setup-auth-users, then setup-email and setup-map) stopped on
// ERR_PNPM_UNEXPECTED_STORE. The project had been installed from the store of the person's
// AppData (%LOCALAPPDATA%\pnpm\store), and pnpm now wanted C:\.pnpm-store, which it created on
// the spot. The same command, typed by hand in the same folder, worked.
//
// C:\.pnpm-store is pnpm's fallback: when no store is configured, pnpm takes the one of its home
// folder, but first checks that it can hard-link from it into the project; when it cannot, it
// takes a store at the root of the project's drive instead. Claude Desktop installed from the
// Microsoft Store is a packaged app, and Windows virtualises %LOCALAPPDATA% for it and every
// program it starts (scripts/forge/tool-path.mjs tells the same story for a forge's sign-in, and
// the vault's module took the same cure in 3.4.1): what pnpm writes there to try its link lands
// in the app's private folder, the link test can fail, and the fallback is taken. A behavioural
// antivirus that blocks the test file would do the same. Either way, pnpm then compares the store
// it picked to the one the project's node_modules records, and refuses.
//
// The cure the person found, and the one applied here: pnpm is told the store the project
// already uses (node_modules/.modules.yaml, `storeDir`), through `npm_config_store_dir`, for the
// pnpm command alone. A store named explicitly is taken as it is, without the link test. Nothing
// is written anywhere (a store path is the machine's, never the project's: the repository is
// built elsewhere), nothing changes for any other command (npm would warn about a setting it does
// not know), and nothing is done when the person or the project already names a store, or when
// the project has no node_modules yet (its first install chooses the store, consistently).

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** The variables by which a store can already be named to pnpm: then it is left alone. */
const NAMED = ["npm_config_store_dir", "NPM_CONFIG_STORE_DIR", "pnpm_config_store_dir", "PNPM_CONFIG_STORE_DIR"];

/** The value of `storeDir` in a .modules.yaml text, unquoted, or null. */
export function storeDirOf(yamlText) {
  const m = /^storeDir:[ \t]*(.+?)[ \t]*$/m.exec(String(yamlText ?? ""));
  if (!m) return null;
  let v = m[1];
  if (/^'.*'$/.test(v)) v = v.slice(1, -1).replace(/''/g, "'");
  else if (/^".*"$/.test(v)) v = v.slice(1, -1).replace(/\\(["\\/])/g, "$1");
  return v.trim() || null;
}

/** The store the project at (or above) `dir` was installed from, without its version folder
 *  (pnpm adds its own: v10, v11), when it is recorded and still exists; else null. Read from the
 *  nearest node_modules/.modules.yaml, up to the repository's root. */
export function recordedStore(dir) {
  let at = resolve(dir);
  for (let i = 0; i < 12; i++) {
    const file = join(at, "node_modules", ".modules.yaml");
    if (existsSync(file)) {
      let text = "";
      try {
        text = readFileSync(file, "utf8");
      } catch {
        return null;
      }
      const recorded = storeDirOf(text);
      if (!recorded) return null;
      const base = recorded.replace(/[\\/]v\d+[\\/]?$/, "");
      return existsSync(base) ? base : null;
    }
    if (existsSync(join(at, ".git")) || existsSync(join(at, "pnpm-workspace.yaml"))) return null;
    const up = dirname(at);
    if (up === at) return null;
    at = up;
  }
  return null;
}

/** A command line that runs pnpm (`pnpm add ...`, `pnpm.cmd install`). */
export const isPnpmCommand = (cmd) => /^\s*(?:"[^"]*[\\/])?pnpm(?:\.cmd|\.exe)?"?(?:\s|$)/i.test(String(cmd ?? ""));

/** The environment for `cmd` run in `cwd`: `env` itself, or a copy that names the project's store
 *  to pnpm when `cmd` is a pnpm command and nothing names a store yet. */
export function pnpmEnv(cmd, cwd, env = process.env) {
  if (!isPnpmCommand(cmd)) return env;
  if (NAMED.some((k) => env[k])) return env;
  const store = recordedStore(cwd ?? process.cwd());
  return store ? { ...env, npm_config_store_dir: store } : env;
}
