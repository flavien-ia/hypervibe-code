#!/usr/bin/env node
// preview-entry.mjs - The project's entry in the workspace's preview configuration, which /bootstrap
// writes (scripts/bootstrap-init.mjs, launchJsonConfig): the workspace's .claude/launch.json, found
// the way /bootstrap finds it (the first one up from the project's parent folder, six levels at
// most, never above the person's home folder). /delete-project takes it out once the project is
// gone, so that the preview no longer offers a project whose folder is about to go (B5, passe de
// maintenance du 06/11/2026).
//
// The file is SHARED by every project of the workspace: only an entry whose `cwd` is the project's
// own folder is taken out, never one that merely shares its name, and the others stay as they are.
// A file that does not read as JSON is left untouched, and said.
//
//   node preview-entry.mjs list   --project-dir <dir>
//   node preview-entry.mjs remove --project-dir <dir>
// Prints {launchJson, entries|removed, kept}: `launchJson` null when the workspace has none.
// Exit 0; 1 on a usage error or a file that cannot be read as JSON (nothing written).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

/** The workspace's launch.json above a project's folder, the way /bootstrap finds it, or null. */
export function workspaceLaunchJson(projectDir, { home = homedir() } = {}) {
  let probe = dirname(resolve(projectDir));
  for (let depth = 0; depth < 6; depth++) {
    const candidate = join(probe, ".claude", "launch.json");
    if (existsSync(candidate)) return candidate;
    if (probe === home || dirname(probe) === probe) break;
    probe = dirname(probe);
  }
  return null;
}

const same = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

/** The entries of a launch.json whose folder is the project's (its cwd, read from the workspace). */
function entriesOf(config, file, projectDir) {
  const root = dirname(dirname(file));
  const target = resolve(projectDir);
  return (Array.isArray(config.configurations) ? config.configurations : []).filter(
    (c) => c && typeof c.cwd === "string" && c.cwd.trim() && same(resolve(isAbsolute(c.cwd) ? c.cwd : join(root, c.cwd)), target),
  );
}

export function previewEntry(action, projectDir, opts = {}) {
  const file = workspaceLaunchJson(projectDir, opts);
  if (!file) return { launchJson: null, ...(action === "remove" ? { removed: [] } : { entries: [] }) };
  let config;
  const raw = readFileSync(file, "utf8");
  try {
    config = JSON.parse(raw);
  } catch (e) {
    const err = new Error(`${file} does not read as JSON (${e.message}): nothing was changed.`);
    err.code = 1;
    throw err;
  }
  const mine = entriesOf(config, file, projectDir);
  if (action === "list") return { launchJson: file, entries: mine.map((c) => c.name ?? null), kept: (config.configurations?.length ?? 0) - mine.length };
  if (!mine.length) return { launchJson: file, removed: [], kept: config.configurations?.length ?? 0 };
  const left = config.configurations.filter((c) => !mine.includes(c));
  writeFileSync(file, `${JSON.stringify({ ...config, configurations: left }, null, 2)}\n`);
  return { launchJson: file, removed: mine.map((c) => c.name ?? null), kept: left.length };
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
  const [action, ...rest] = process.argv.slice(2);
  const at = rest.indexOf("--project-dir");
  const dir = at >= 0 ? rest[at + 1] : undefined;
  if (!["list", "remove"].includes(action) || !dir) {
    process.stderr.write("Usage: preview-entry.mjs <list|remove> --project-dir <dir>\n");
    process.exit(1);
  }
  try {
    process.stdout.write(`${JSON.stringify(previewEntry(action, dir))}\n`);
  } catch (e) {
    process.stdout.write(`${JSON.stringify({ error: e.message })}\n`);
    process.exit(1);
  }
}
