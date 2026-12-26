// _sessions.mjs - Which of Claude Code's per-project folders are a project's own (its
// conversations and its memory), for its backup.
//
// Claude Code names such a folder after the path a session was opened on, every character that is
// neither a letter nor a digit written as a dash: C:\Code\my.project -> C--Code-my-project. Until
// 22/12/2026 the backup looked for the project's NAME anywhere in the folder's name: the backup of
// `app` took the conversations of `my-app` and `app-client` with it. A folder is now taken when its
// name is the exact name of the project's path, of one of its worktrees, or of a folder inside one
// of them. The last case is not readable in the name alone (`my-project-admin` is a project beside
// it as much as a folder in it): the conversations say it, by the folder they record (`cwd`).

import { closeSync, openSync, readSync, readdirSync, realpathSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";

/** A path as Claude Code names its folder. */
export const encodePath = (path) => path.replace(/[^A-Za-z0-9]/g, "-");
/** Beyond this length the platform cuts the name and adds a mark of its own. */
const LONGEST = 200;

/** The paths that are the project: its folder, as given and as the disk resolves it, and the
 *  worktrees of its repository, wherever they are. */
function projectRoots(projectDir) {
  const roots = new Set([resolve(projectDir)]);
  try {
    roots.add(realpathSync.native(projectDir));
  } catch {
    // the path as given is enough
  }
  const git = (...args) => spawnSync("git", ["-C", projectDir, ...args], { encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  // Only when the project is the repository, never one folder of a larger one: that one's
  // worktrees hold other projects.
  const prefix = git("rev-parse", "--show-prefix");
  if (prefix.status === 0 && prefix.stdout.trim() === "") {
    const r = git("worktree", "list", "--porcelain");
    if (r.status === 0) for (const [, path] of r.stdout.matchAll(/^worktree (.+)$/gm)) roots.add(resolve(path));
  }
  return [...roots];
}

/** The folders the conversations of `dir` record, read in the first part of each file. */
function recordedFolders(dir) {
  const found = new Set();
  let names = [];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".jsonl"));
  } catch {
    return found;
  }
  const buffer = Buffer.alloc(256 * 1024);
  for (const name of names) {
    let fd = null;
    try {
      fd = openSync(join(dir, name), "r");
      const text = buffer.toString("utf8", 0, readSync(fd, buffer, 0, buffer.length, 0));
      for (const [, quoted] of text.matchAll(/"cwd":("(?:[^"\\]|\\.)*")/g)) found.add(JSON.parse(quoted));
    } catch {
      // unreadable: it says nothing
    } finally {
      if (fd !== null) closeSync(fd);
    }
  }
  return found;
}

/**
 * @param {{claudeProjects: string, projectDir: string, project: string}} o  `claudeProjects`: the
 *        folder Claude Code keeps these folders in
 * @returns {{own: string[], similar: string[]}}  `similar`: folders whose name only resembles the
 *          project's, left out and said
 */
export function sessionFolders({ claudeProjects, projectDir, project }) {
  const fold = process.platform === "linux" ? (s) => s : (s) => s.toLowerCase();
  const roots = projectRoots(projectDir).map((r) => fold(encodePath(r)));
  const resembles = encodePath(project).toLowerCase();
  const own = [];
  const similar = [];
  for (const entry of readdirSync(claudeProjects, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = entry.name;
    // `<name>.<16 hexadecimal digits>` is a companion folder of <name>.
    const name = fold(dir).replace(/\.[0-9a-f]{16}$/, "");
    const belongs = (root) => {
      if (root.length > LONGEST) return name.startsWith(`${root.slice(0, LONGEST)}-`);
      if (name === root || name.startsWith(`${root}--claude-worktrees-`)) return true;
      if (!name.startsWith(`${root}-`)) return false;
      // The encoding keeps the length: what follows the root's own letters in the real path is a
      // separator for a folder inside it, anything else for a neighbour.
      return [...recordedFolders(join(claudeProjects, dir))].some((f) => fold(encodePath(f)) === name && "/\\".includes(f.charAt(root.length)));
    };
    if (roots.some(belongs)) own.push(dir);
    else if (dir.toLowerCase().includes(resembles)) similar.push(dir);
  }
  return { own, similar };
}
