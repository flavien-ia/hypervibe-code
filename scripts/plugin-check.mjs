#!/usr/bin/env node
// plugin-check.mjs - Whether the plugin's own files are all there, and what to say when one is not.
//
// Why this file exists. On Windows, an antivirus that judges behaviour (Kaspersky's "System
// Watcher", beta 3.5.0, 11/11/2026) took two scripts of the plugin for an information stealer
// (they read the project's .env) and deleted them from the plugin's folder, while it was in use.
// What followed was worse than a stop: one script printed "check-deps.mjs not found" and went on
// without the forgot-password flow, another failed on "Cannot find module", and nothing said the
// installation itself was damaged. A missing file of the plugin is never a degraded mode: the run
// stops, and says to reinstall the plugin (and, on Windows, to add an antivirus exclusion).
//
// Two uses:
//   - a library: `missingScript(path)` is the message a script fails with when a sibling it
//     needs is not there (null when it is); `rethrowIfDamaged(e)` turns a module of the plugin
//     that could not be loaded into that same message, where a caller would otherwise swallow it;
//   - a command, run at the start of /start-hypervibe-code and /update-hypervibe-code:
//       node plugin-check.mjs [--root <plugin folder>]  -> {intact, missing[], checked, message?}
//     exit 0 intact, 1 damaged. Cheap (the plugin's own text, read once, nothing launched): every
//     script a skill names through the plugin's folder, the hooks the plugin declares, and every
//     module those scripts import statically by a relative path, followed from module to module.
//     A file the plugin never shipped is never reported: only what something present points at.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
/** The plugin's root: the folder that holds scripts/, skills/ and hooks/. */
export const PLUGIN_ROOT = resolve(HERE, "..");

const rel = (root, p) => relative(root, p).split(sep).join("/");

/** The sentence a run stops with when files of the plugin are missing. */
export function damagedInstallMessage(missing, { root = PLUGIN_ROOT } = {}) {
  const list = [...new Set(missing)];
  const named = list.length > 3 ? `${list.slice(0, 3).join(", ")} and ${list.length - 3} more` : list.join(", ");
  return (
    `PLUGIN_DAMAGED: the plugin's installation is damaged, ${named} ${list.length > 1 ? "are" : "is"} missing from its folder (${root}). ` +
    "Nothing was done past this point, and nothing must be done in a reduced mode: reinstall the plugin (its archive added again in Claude), then run the same step again. " +
    "On Windows, an antivirus is the usual cause (a script that reads a project's .env can be taken for a password stealer and deleted): add an exclusion for the plugin's folder, and for Node.js in its behaviour monitoring, before reinstalling, or the files will go again."
  );
}

/** Null when the plugin's file `path` is there; otherwise the message to stop with. */
export function missingScript(path, { root = PLUGIN_ROOT } = {}) {
  return existsSync(path) ? null : damagedInstallMessage([rel(root, path)], { root });
}

/** The output of a script of the plugin that died because one of the plugin's own modules is
 *  missing ("Cannot find module '<plugin>/scripts/...'"): the message to stop with, or null. */
export function damagedFromOutput(text, { root = PLUGIN_ROOT } = {}) {
  const missing = [];
  for (const m of String(text ?? "").matchAll(/Cannot find module '([^']+)'/g)) {
    const target = resolve(m[1].replace(/^file:\/\/\/?/, ""));
    if ((target + sep).toLowerCase().startsWith((root + sep).toLowerCase()) && !existsSync(target)) missing.push(rel(root, target));
  }
  return missing.length ? damagedInstallMessage(missing, { root }) : null;
}

/** A module of the plugin that could not be loaded is a damaged installation: thrown again as
 *  such. Any other error is thrown again as it is; a missing module outside the plugin (a
 *  project's dependency) too, it is not this function's to judge. Never returns quietly. */
export function rethrowIfDamaged(e, { root = PLUGIN_ROOT } = {}) {
  if (e?.code === "ERR_MODULE_NOT_FOUND") {
    const m = /Cannot find module '([^']+)'/.exec(String(e.message ?? ""));
    const target = m ? resolve(m[1].replace(/^file:\/\/\/?/, "")) : null;
    if (target && (target + sep).toLowerCase().startsWith((root + sep).toLowerCase()) && !existsSync(target)) {
      const err = new Error(damagedInstallMessage([rel(root, target)], { root }));
      err.code = "PLUGIN_DAMAGED";
      throw err;
    }
  }
  throw e;
}

function walk(dir, keep, out = []) {
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    if (name === "node_modules" || name === ".git") continue;
    const full = join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) walk(full, keep, out);
    else if (keep(name)) out.push(full);
  }
  return out;
}

// A script or a hook named through the plugin's folder, the only way a skill reaches its own files
// (`${CLAUDE_SKILL_DIR}/../../scripts/...`, `$PLUGIN_DIR/scripts/...`, `${CLAUDE_PLUGIN_ROOT}/hooks/...`).
const NAMED = /(?:\.\.\/\.\.\/|PLUGIN_DIR\}?\/|PLUGIN_ROOT\}?\/)((?:scripts|hooks)\/[A-Za-z0-9_./-]+\.(?:mjs|cjs|js|sh|ps1))/g;
// A module imported STATICALLY by a relative path (a statement at the start of a line, so neither a
// comment nor indented code a script writes): without it the script cannot even load. A dynamic
// import is left out, it is lazy on purpose, and some harnesses ship without its target where the
// branch never runs (a harness that writes no project's code). Only .mjs/.cjs/.js: the code a
// script WRITES into a project (TypeScript, imports without extension) is not the plugin's own.
const IMPORTED = /^(?:import|export)\s[^;]*?\bfrom\s*["'](\.\.?\/[^"'\n]+\.(?:mjs|cjs|js))["']|^import\s*["'](\.\.?\/[^"'\n]+\.(?:mjs|cjs|js))["']/gm;

/** The plugin's files that something present in the plugin points at and that are not there. */
export function missingPluginFiles(root = PLUGIN_ROOT) {
  const wanted = new Map();
  const want = (abs, by) => {
    if (!wanted.has(abs)) wanted.set(abs, by);
  };
  for (const file of walk(join(root, "skills"), (n) => n === "SKILL.md")) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(NAMED)) want(join(root, m[1]), rel(root, file));
  }
  const hooksJson = join(root, "hooks", "hooks.json");
  if (existsSync(hooksJson)) {
    for (const m of readFileSync(hooksJson, "utf8").matchAll(NAMED)) want(join(root, m[1]), "hooks/hooks.json");
  }
  // Followed from what the skills and hooks run, module by module: only code that runs in place.
  // A file the plugin copies elsewhere (a job bundle, a CI step) imports neighbours that only
  // exist once copied, and is reached by no import; a recette is reached by none either.
  const queue = [...wanted.keys()].filter((p) => /\.(?:mjs|cjs|js)$/.test(p));
  const read = new Set();
  while (queue.length) {
    const file = queue.shift();
    if (read.has(file) || !existsSync(file)) continue;
    read.add(file);
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(IMPORTED)) {
      const target = resolve(dirname(file), m[1] ?? m[2]);
      want(target, rel(root, file));
      if (!read.has(target)) queue.push(target);
    }
  }
  const missing = [];
  for (const [abs, by] of wanted) if (!existsSync(abs)) missing.push({ file: rel(root, abs), by });
  return { missing, checked: wanted.size };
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

const isMain = launchedDirectly();
if (isMain) {
  const at = process.argv.indexOf("--root");
  const root = at > 0 && process.argv[at + 1] ? resolve(process.argv[at + 1]) : PLUGIN_ROOT;
  const { missing, checked } = missingPluginFiles(root);
  const out = { intact: missing.length === 0, missing, checked };
  if (missing.length) out.message = damagedInstallMessage(missing.map((m) => m.file), { root });
  process.stdout.write(`${JSON.stringify(out)}\n`);
  process.exitCode = missing.length ? 1 : 0;
}
