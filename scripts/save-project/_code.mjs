// _code.mjs - The code of a project in its backup: the whole history, and everything git holds or
// sees that no commit carries yet (the uncommitted changes, the untracked files, every stash).
//
// A backup is what a deletion rests on (/delete-project), so nothing is left out in silence: every
// git answer is read by its exit code, every name is taken as git holds it (`-z`: without it, git
// writes an accented name between quotes, with octal escapes, and the file was never found), and
// whatever could not be saved goes into `missing`, which makes the step `partial` (22/12/2026).
// Nothing is written in the project's own repository, not even an object or a temporary reference.

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** Above this, an untracked file is left out of the archive, and named as missing. */
export const MAX_UNTRACKED_BYTES = 50 * 1024 * 1024;
/** What the archive's writer can hold of one file (_zip.mjs has no zip64). */
const ZIP_FILE_LIMIT = 0xffffffff;

const megabytes = (n) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;

/** One git command: its answer whole (a buffer of Node's default size cut it at 1 MB), and why it
 *  failed when it did. `out` is null on a failure, so that a half answer is never read. */
function gitAt(dir) {
  return (args, { input } = {}) => {
    const r = spawnSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: 512 * 1024 * 1024,
      input,
      env: { ...process.env, LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0" },
    });
    const ok = r.status === 0 && !r.error;
    const stderr = String(r.stderr ?? "");
    return { ok, out: ok ? r.stdout : null, stderr, why: ok ? null : (stderr.trim() || r.error?.message || `exit ${r.status}`).split("\n")[0].slice(0, 200) };
  };
}
const list = (out) => String(out ?? "").split("\0").filter(Boolean);

/** Whether the folder is a git repository's: true, false, or null with why git could not say. */
export function gitRepository(projectDir) {
  const r = gitAt(projectDir)(["rev-parse", "--is-inside-work-tree"]);
  if (r.ok) return { repo: r.out.trim() === "true" };
  return /not a git repository/i.test(r.why) ? { repo: false } : { repo: null, why: r.why };
}

/**
 * Saves the code into `codeDir`: repo.bundle, working-changes.patch, untracked/ with
 * untracked-files.txt (and untracked-links.txt), stashes.bundle with stashes.txt. What could not
 * be saved is in `missing`, and written whole in _MANQUANTS.txt.
 * @param {{projectDir: string, codeDir: string, workDir: string, maxUntrackedBytes?: number}} o
 *        `workDir`: a folder of the caller's own, for what the stashes need while they are saved
 * @returns {{bundle: {ok: boolean, bytes: number, why: string|null}, dirty: boolean, untracked: object|null, stashes: number, missing: {what: string, reason: string}[]}}
 */
export function saveCode({ projectDir, codeDir, workDir, maxUntrackedBytes = MAX_UNTRACKED_BYTES }) {
  const git = gitAt(projectDir);
  const missing = [];
  const miss = (what, reason) => missing.push({ what, reason });

  const bundlePath = join(codeDir, "repo.bundle");
  const made = git(["bundle", "create", bundlePath, "--all"]);
  const bundle = { ok: made.ok && existsSync(bundlePath), bytes: existsSync(bundlePath) ? statSync(bundlePath).size : 0, why: made.why };
  if (git(["rev-parse", "--is-shallow-repository"]).out?.trim() === "true") {
    miss("the older history", "this clone holds only the latest commits (a shallow clone): the bundle lacks the older ones, and may refuse to be cloned");
  }

  // The uncommitted changes, binary files included, written by git straight into the file. The
  // person's own display settings (prefixes, colours, an external tool) never shape a patch that
  // has to be applied again. Before a first commit, everything staged counts from nothing.
  const base = git(["rev-parse", "--verify", "--quiet", "HEAD"]).ok ? "HEAD" : (git(["hash-object", "-t", "tree", "--stdin"], { input: "" }).out ?? "").trim();
  const patch = join(codeDir, "working-changes.patch");
  const diff = git(["-c", "diff.relative=false", "diff", "--binary", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", `--output=${patch}`, base]);
  if (!diff.ok) miss("the uncommitted changes", `git could not write them: ${diff.why}`);
  const changed = existsSync(patch) && statSync(patch).size > 0;
  // A patch cut short looks like a good one until the day it is applied: none is left.
  if (existsSync(patch) && (!changed || !diff.ok)) rmSync(patch);

  const untracked = saveUntracked({ git, projectDir, codeDir, maxUntrackedBytes, miss });

  const lfs = git(["ls-files", "-z", "--", ":(attr:filter=lfs)"]);
  const heavy = list(lfs.out);
  if (heavy.length) miss(`${heavy.length} file(s) kept by Git LFS`, `the archive holds their pointers only, not their content (${heavy.slice(0, 3).join(", ")}${heavy.length > 3 ? "..." : ""})`);
  for (const line of list(git(["ls-files", "-s", "-z"]).out)) {
    if (line.startsWith("160000 ")) miss(`${line.slice(line.indexOf("\t") + 1)}/`, "a submodule: a repository of its own, whose content is not in the archive");
  }

  const stashes = saveStashes({ git, codeDir, workDir, miss });

  if (missing.length) writeFileSync(join(codeDir, "_MANQUANTS.txt"), `${missing.map((m) => `${m.what}\t${m.reason}`).join("\n")}\n`);
  return { bundle, dirty: changed || !diff.ok || untracked.seen > 0, untracked: untracked.seen ? { copied: untracked.copied } : null, stashes, missing };
}

/** The files git does not follow yet, COPIED: a list is not a backup (reported on 3.1.5). Ignored
 *  files are never listed by git, so neither node_modules nor .next comes along. */
function saveUntracked({ git, projectDir, codeDir, maxUntrackedBytes, miss }) {
  const r = git(["ls-files", "-z", "--others", "--exclude-standard"]);
  if (!r.ok) {
    miss("the files git does not follow yet", `git could not list them: ${r.why}`);
    return { seen: 0, copied: 0 };
  }
  // A folder git may not open is a warning, never a failure: its files are in no list.
  for (const [, folder, why] of r.stderr.matchAll(/could not open directory '(.*?)': (.*)/g)) miss(folder, `git could not read this folder: ${why}`);
  const names = list(r.out);
  if (!names.length) return { seen: 0, copied: 0 };
  writeFileSync(join(codeDir, "untracked-files.txt"), `${names.join("\n")}\n`);
  const links = [];
  let copied = 0;
  for (const rel of names) {
    const src = join(projectDir, rel);
    if (rel.endsWith("/")) {
      const reason = nestedRepository(git, src);
      if (reason) miss(rel, reason);
      continue;
    }
    try {
      const st = lstatSync(src);
      if (st.isSymbolicLink()) {
        links.push(`${rel}\t${readlinkSync(src)}`);
        continue;
      }
      if (!st.isFile()) {
        miss(rel, "neither a file nor a folder");
        continue;
      }
      const limit = Math.min(maxUntrackedBytes, ZIP_FILE_LIMIT);
      if (st.size > limit) {
        miss(rel, `${megabytes(st.size)}, above the limit of ${megabytes(limit)} for a file git does not follow`);
        continue;
      }
      const dest = join(codeDir, "untracked", rel);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(src, dest);
      copied += 1;
    } catch (e) {
      miss(rel, `could not be copied: ${String(e?.message ?? e).slice(0, 160)}`);
    }
  }
  // A link is its target: written down, since an archive of plain files cannot hold it.
  if (links.length) writeFileSync(join(codeDir, "untracked-links.txt"), `${links.join("\n")}\n`);
  return { seen: names.length, copied };
}

/** Why a repository found inside the project is not saved, or null when nothing of it is lost: a
 *  worktree of this same repository, with nothing uncommitted and every commit on a branch or a
 *  tag, is in the bundle already. */
function nestedRepository(git, dir) {
  const inner = gitAt(dir);
  const common = (g) => {
    const r = g(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    return r.ok ? resolve(r.out.trim()).toLowerCase() : null;
  };
  const own = common(inner);
  if (!own || own !== common(git)) return "a git repository of its own inside the project: its content is not in the archive";
  const status = inner(["status", "--porcelain", "-z"]);
  if (!status.ok || status.out) return "a worktree of the project with uncommitted changes: they are not in the archive";
  const loose = inner(["rev-list", "--max-count=1", "HEAD", "--not", "--branches", "--tags", "--remotes"]);
  if (!loose.ok || loose.out.trim()) return "a worktree of the project with commits no branch holds: they may not be in the archive";
  return null;
}

/** Every stash, not the latest alone: `git bundle --all` carries refs/stash, which names one of
 *  them, and the others live in that reference's log, which no bundle holds. Each is given a
 *  reference in a temporary repository that borrows the project's objects, and bundled from there. */
function saveStashes({ git, codeDir, workDir, miss }) {
  const listed = git(["stash", "list", "--format=%H%x09%gs"]);
  if (!listed.ok) {
    miss("the stashes", `git could not list them: ${listed.why}`);
    return 0;
  }
  const stashes = listed.out.split("\n").filter(Boolean).map((line) => {
    const cut = line.indexOf("\t");
    return { sha: line.slice(0, cut), message: line.slice(cut + 1) };
  });
  if (!stashes.length) return 0;
  const lost = (why) => {
    rmSync(join(codeDir, "stashes.bundle"), { force: true });
    miss(`${stashes.length} stash(es)`, `they could not be saved: ${why}`);
    return 0;
  };
  const where = (name) => git(["rev-parse", "--path-format=absolute", "--git-path", name]);
  const objects = where("objects");
  const format = git(["rev-parse", "--show-object-format"]);
  if (!objects.ok || !format.ok) return lost(objects.why ?? format.why);

  const temp = join(workDir, "stashes.git");
  mkdirSync(temp, { recursive: true });
  const raw = gitAt(temp);
  // The machine's own hooks never run for it.
  const aside = (args, o) => raw(["-c", "core.hooksPath=/dev/null", ...args], o);
  const init = aside(["init", "--quiet", "--bare", "--template=", `--object-format=${format.out.trim()}`]);
  if (!init.ok) return lost(init.why);
  mkdirSync(join(temp, "objects", "info"), { recursive: true });
  writeFileSync(join(temp, "objects", "info", "alternates"), `${objects.out.trim()}\n`);
  const shallow = where("shallow");
  if (shallow.ok && existsSync(shallow.out.trim())) writeFileSync(join(temp, "shallow"), readFileSync(shallow.out.trim()));

  // The branches are there only to be left out: a clone of repo.bundle has them already.
  const heads = (git(["for-each-ref", "--format=%(objectname)", "refs/heads"]).out ?? "").split("\n").filter(Boolean);
  const refs = [...stashes.map((s, i) => `create refs/stashes/${i} ${s.sha}`), ...heads.map((sha, i) => `create refs/heads/b${i} ${sha}`)];
  const written = aside(["update-ref", "--stdin"], { input: `${refs.join("\n")}\n` });
  if (!written.ok) return lost(written.why);

  const file = join(codeDir, "stashes.bundle");
  let why = null;
  for (const without of [["--not", "--branches"], []]) {
    const made = aside(["bundle", "create", file, "--glob=refs/stashes/*", ...without]);
    const held = made.ok ? aside(["bundle", "list-heads", file]) : made;
    // Read back: a stash that is also on a branch is dropped by the first form, never by the second.
    if (held.ok && stashes.every((s, i) => held.out.includes(`${s.sha} refs/stashes/${i}\n`))) {
      writeFileSync(join(codeDir, "stashes.txt"), `${stashes.map((s, i) => `refs/stashes/${i}\t${s.sha}\t${s.message}`).join("\n")}\n`);
      return stashes.length;
    }
    why = held.why ?? "the bundle does not hold them all";
  }
  return lost(why);
}
