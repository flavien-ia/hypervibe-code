// tool-path.mjs - Where the forge's command line lands on this system, as its module declares it
// (requirements().clis[].installs[<system>].dir, lot 7, step 7b), put in front of the PATH of the
// process that runs it: a session opened before the tool was installed (by /start-hypervibe-code, minutes earlier)
// still finds it. And where it keeps its sign-in (requirements().clis[].home[<system>], lot 8, step
// 6f), when its module declares a folder of the harness for it. Nothing here names a forge or a tool.
//
// Why a folder of the harness: Claude Desktop installed from the Microsoft Store is a packaged app,
// and Windows virtualises %APPDATA% and %LOCALAPPDATA% for it and for every program it starts. A
// command line signed in from Claude keeps its sign-in in the app's private folder, which a program
// started OUTSIDE Claude never sees (the Run button of a command block, an ordinary terminal): there
// it is signed out, and its calls are refused. Seen on 14/10/2026 with a forge's command line, as on
// 03/10/2026 with the vault's, whose module took the same cure (3.4.1).
// A folder under the person's own folder, outside AppData, is the same for every program. The
// first time, the sign-in already made is COPIED there, never moved, nothing deleted: the most
// recent of the folders the module names; then a mark says it is done, and those folders are never
// read again. The tool's own variable points it at the folder, unless the person set it themselves.

import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** A declared folder with its environment variables (`%LOCALAPPDATA%`) replaced by their values,
 *  read without regard to case, as Windows reads them; null when one of them is not set. */
export function expandDir(dir, env = process.env) {
  if (!dir) return null;
  let missing = false;
  const out = String(dir).replace(/%([^%]+)%/g, (_, name) => {
    const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
    if (!key || !env[key]) missing = true;
    return key ? String(env[key] ?? "") : "";
  });
  return missing ? null : out;
}

/** The folder a command line lands in on this system, when it exists here. */
export function toolDir(cli, { platform = process.platform, env = process.env } = {}) {
  const dir = expandDir(cli?.installs?.[platform]?.dir, env);
  return dir && existsSync(dir) ? dir : null;
}

/** The folders a declared path names, a `*` in one of its parts standing for any name there (one
 *  installation of a packaged app per folder): those that exist, sorted. */
function existing(path, platform) {
  const parts = path.split(/[\\/]/);
  const star = parts.findIndex((p) => p.includes("*"));
  if (star < 0) return existsSync(path) ? [path] : [];
  const parent = parts.slice(0, star).join(platform === "win32" ? "\\" : "/");
  const rest = parts.slice(star + 1);
  const like = new RegExp(`^${parts[star].split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, platform === "win32" ? "i" : "");
  let names = [];
  try {
    names = existsSync(parent) ? readdirSync(parent).filter((n) => like.test(n)).sort() : [];
  } catch {
    names = [];
  }
  return names.flatMap((n) => existing(join(parent, n, ...rest), platform));
}

/** Where a command line keeps its sign-in on this system, as its module declares it, or null:
 *  {variable, dir, earlier, files}. `variable`: the tool's own environment variable that points it
 *  at a folder; `dir`: the folder of the harness; `earlier`: the folders an earlier sign-in may be
 *  in, those that exist; `files`: what makes up a sign-in there, the first one deciding which is
 *  the most recent. */
export function toolHome(cli, { platform = process.platform, env = process.env } = {}) {
  const h = cli?.home?.[platform];
  if (!h?.variable || !h.dir || !Array.isArray(h.files) || !h.files.length) return null;
  const dir = expandDir(h.dir, env);
  if (!dir) return null;
  const earlier = (h.earlier ?? []).map((d) => expandDir(d, env)).filter(Boolean).flatMap((d) => existing(d, platform));
  return { variable: h.variable, dir, earlier: earlier.filter((d, i) => earlier.indexOf(d) === i && d !== dir), files: [...h.files] };
}

/** The mark that says the earlier sign-in was taken over: once there, the old folders are never read. */
const MARK = ".taken-over";

/**
 * The folder made ready, after taking over an earlier sign-in once: {dir, copiedFrom, pending}.
 * `copiedFrom`, the folder copied this time; `pending`, the folder could not be written, tried
 * again next time, the tool's own folder staying in use until then. A copy already there gives way
 * only to a more recent sign-in (one made by hand, pointing the tool there before the harness did).
 */
export function adoptHome(home, { now = () => new Date() } = {}) {
  const mark = join(home.dir, MARK);
  if (existsSync(mark)) return { dir: home.dir, copiedFrom: null, pending: false };
  let source = null;
  let newest = -Infinity;
  for (const candidate of home.earlier) {
    const decides = join(candidate, home.files[0]);
    if (!existsSync(decides)) continue;
    const written = statSync(decides).mtimeMs;
    if (written > newest) {
      source = candidate;
      newest = written;
    }
  }
  let copiedFrom = null;
  try {
    mkdirSync(home.dir, { recursive: true });
    if (source) {
      for (const name of home.files) {
        const from = join(source, name);
        const to = join(home.dir, name);
        if (!existsSync(from)) continue;
        if (!existsSync(to) || statSync(from).mtimeMs > statSync(to).mtimeMs) {
          mkdirSync(dirname(to), { recursive: true });
          copyFileSync(from, to);
          copiedFrom = source;
        }
      }
    }
    writeFileSync(mark, `${now().toISOString()}\n${source ?? "no earlier sign-in"}\n`);
  } catch {
    return { dir: home.dir, copiedFrom: null, pending: true };
  }
  return { dir: home.dir, copiedFrom, pending: false };
}

/** The value of a variable of an environment, read without regard to case (as Windows does). */
const valueOf = (env, name) => {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key ? env[key] : undefined;
};

/**
 * The variables a command line runs with so that it keeps its sign-in in the folder of the
 * harness: {[variable]: folder}, or {} when its module declares none on this system, when the
 * person set the variable themselves, when the folder could not be made ready this time, or during
 * a recette (HYPERVIBE_TOOL_HOMES=off, set by the recettes' guard: taking over the machine's real
 * sign-in is not a recette's business).
 */
export function homeEnv(cli, { platform = process.platform, env = process.env } = {}) {
  const home = toolHome(cli, { platform, env });
  if (!home || valueOf(env, home.variable) || valueOf(env, "HYPERVIBE_TOOL_HOMES") === "off") return {};
  const ready = adoptHome(home);
  return ready.pending ? {} : { [home.variable]: ready.dir };
}

/** An environment whose PATH starts with the tool's folder, when it exists and is not there yet
 *  (the PATH variable found whatever its case: "Path" on Windows), and that points the tool at the
 *  folder of the harness for its sign-in, when its module declares one (homeEnv). `home: false`:
 *  a recette's stand-in of the tool, which has no sign-in to keep anywhere. */
export function toolEnv(env, cli, { platform = process.platform, home: withFolder = true } = {}) {
  const home = withFolder ? homeEnv(cli, { platform, env }) : {};
  const withHome = Object.keys(home).length ? { ...env, ...home } : env;
  const dir = toolDir(cli, { platform, env });
  if (!dir) return withHome;
  const key = Object.keys(withHome).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const sep = platform === "win32" ? ";" : ":";
  const parts = String(withHome[key] ?? "").split(sep).filter(Boolean);
  const same = (a) => (platform === "win32" ? a.toLowerCase() === dir.toLowerCase() : a === dir);
  if (parts.some(same)) return withHome;
  return { ...withHome, [key]: [dir, ...parts].join(sep) };
}
