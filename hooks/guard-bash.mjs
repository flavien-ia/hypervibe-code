#!/usr/bin/env node
// guard-bash.mjs - PreToolUse hook: reads the shell command Claude is about to
// run and either lets it through, asks the user, or refuses it with the
// correct alternative.
//
// Four tools run a command line: Bash, Monitor (a background watcher whose
// `command` is a shell script too), PowerShell (Claude Code's shell on Windows,
// where it is the primary one), and the desktop app's terminal, which types the
// line into the person's own shell. A guard that only watched Bash left the
// other doors open (Monitor: 3.0.4; PowerShell and the
// terminal: the bench of 21/10/2026, where a push went through PowerShell
// without a question): hooks.json matches all four, and this file reads each
// line the way its shell runs it (SHELL_TOOLS). Same input field for all four.
//
// Contract (Claude Code):
//   stdin  {"tool_name":"Bash"|"Monitor"|"PowerShell"|"mcp__terminal__run_in_terminal",
//           "tool_input":{"command":"...",...},"cwd":"...",...}
//   stdout {"hookSpecificOutput":{"hookEventName":"PreToolUse",
//           "permissionDecision":"deny"|"ask","permissionDecisionReason":"..."}}
//   exit 0 with no output = no decision, the normal permission flow applies.
//
// FAIL-OPEN, on purpose. This runs before EVERY Bash call: a crash here would
// wedge the whole session. It is a seatbelt, not an airlock. Anything
// unexpected leaves through exit 0 with a line on stderr, and the guard that
// really cannot be bypassed lives in the scripts themselves (run-sql.mjs,
// execute-deletions.mjs), which is also what protects a host that runs no hook,
// and one that cannot ask: Codex runs this hook, keeps its refusals and ignores
// its questions, so ask-in-chat.mjs turns them there into a refusal that sends
// the assistant to ask the person in the conversation.
//
// The rules are loaded INSIDE the safety net, never by a static import: a
// static import is resolved before any line of this file runs, so a missing
// neighbour (a hooks/ folder copied alone, an interrupted install, a synced
// folder that prunes) let every command through behind a Node stack trace
// instead of this file's own line (3.2.6).

import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

/** The tools whose `command` a shell runs, and how its line is read: `posix` by rules.mjs, `powershell`
 *  by powershell.mjs (as PowerShell runs it), `both` for the desktop app's terminal, whose shell is
 *  PowerShell on Windows and a login shell over SSH. The command is in `command` for all four: the
 *  PowerShell tool's fields "match the Bash tool" (Claude Code's hooks reference), and the terminal's
 *  own schema names it so. */
const SHELL_TOOLS = new Map([
  ["Bash", "posix"],
  ["Monitor", "posix"],
  ["PowerShell", "powershell"],
  ["mcp__terminal__run_in_terminal", "both"],
]);

/** The folder a terminal's command runs in: its own `cwd` (absolute, `~`, or relative to the
 *  session's folder), or the session's. */
function folderOf(payload) {
  const base = typeof payload?.cwd === "string" && payload.cwd ? payload.cwd : undefined;
  const own = payload?.tool_input?.cwd;
  if (typeof own !== "string" || !own) return base;
  if (own === "~" || own.startsWith("~/") || own.startsWith("~\\")) return join(homedir(), own.slice(1));
  if (isAbsolute(own)) return own;
  return base ? resolve(base, own) : undefined;
}

// ─── The commits a push sends (3.4.16 / 2.4.15) ───────────────────────────────
// On 21/10/2026, a "yes, push" given for one commit also sent two commits that another session
// had made in the same repository. When the push rule asks, its question now names the commits
// that leave: `git log --oneline @{u}..HEAD`, in the session's folder (the hook's `cwd`) or the
// one the command names with -C. Only for a push this file reads whole: one command,
// `git [-C <dir>] push`, flags that change nothing of what leaves, and as words either the remote
// of its upstream alone, or a remote and a branch written plainly (`git push origin main`, the
// most common form: `<remote>/<branch>..<branch>`, when the remote's reference exists). Any other
// refspec, a missing upstream or remote reference, an error or two seconds of git: the question
// stays as it was, silent, since a wrong list would be worse than none. The decision itself never
// depends on this: rules.mjs stays pure, and git runs only on a push's question.
//
// A forced push also says what the remote loses (3.4.17 / 2.4.16, report of
// 25/10/2026): for `git push --force origin main`, the list said what leaves (`origin/main..main`),
// never the commits the remote branch loses (`main..origin/main`), and the "yes" covered a push that
// looked ordinary. For `--force`, `-f`, `--force-with-lease` (with or without a value) and a `+`
// refspec (`git push origin +main`), the same reading in the other direction is added, as this copy
// last saw the remote. `--force-if-includes` alone forces nothing.

/** Flags of `git push` that leave the commits it sends as they are. */
const PUSH_FLAGS = new Set([
  "-f", "--force", "--force-with-lease", "--force-if-includes", "-u", "--set-upstream",
  "-v", "--verbose", "-q", "--quiet", "--atomic", "--no-atomic", "--follow-tags",
  "--no-follow-tags", "--progress", "--no-progress", "--thin", "--no-thin", "--signed",
  "--no-signed", "-4", "-6", "--ipv4", "--ipv6",
]);

/** A command line split into words as the shell would, for plain lines only: null when it holds
 *  what this reading does not follow (an operator, a redirection, a variable, a substitution, a
 *  backslash outside double quotes, an unbalanced quote). */
function plainWords(line) {
  if (/[;&|<>`\r\n]|\$/.test(line)) return null;
  const words = [];
  let word = "";
  let started = false;
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      else word += c;
    } else if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === "\\" && (line[i + 1] === '"' || line[i + 1] === "\\")) word += line[(i += 1)];
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      started = true;
    } else if (c === "\\") {
      return null;
    } else if (/\s/.test(c)) {
      if (started) words.push(word);
      word = "";
      started = false;
    } else {
      word += c;
      started = true;
    }
  }
  if (quote) return null;
  if (started) words.push(word);
  return words;
}

/** The flags that make a push replace what the remote branch holds. */
const FORCING = new Set(["-f", "--force", "--force-with-lease"]);

/** {dir, remote, branch, forced} of a push read whole, or null. */
function plainPush(command) {
  const words = plainWords(String(command ?? "").trim());
  if (!words || words[0] !== "git") return null;
  let i = 1;
  let dir = null;
  while (i < words.length && words[i] !== "push") {
    if (words[i] === "-C" && dir === null && i + 1 < words.length) {
      dir = words[i + 1];
      i += 2;
      continue;
    }
    return null;
  }
  if (words[i] !== "push") return null;
  const operands = [];
  let forced = false;
  for (const w of words.slice(i + 1)) {
    if (w.startsWith("-")) {
      if (!PUSH_FLAGS.has(w.split("=")[0])) return null;
      if (FORCING.has(w.split("=")[0])) forced = true;
      continue;
    }
    operands.push(w);
  }
  if (operands.length > 2) return null;
  // `git push <remote> <branch>` (or `+<branch>`, which forces), both written plainly; any other
  // refspec keeps the question.
  if (operands.length === 2 && operands[1].startsWith("+")) {
    forced = true;
    operands[1] = operands[1].slice(1);
  }
  if (operands.length === 2 && !(PLAIN_REMOTE.test(operands[0]) && PLAIN_BRANCH.test(operands[1]))) return null;
  return { dir, remote: operands[0] ?? null, branch: operands[1] ?? null, forced };
}

/** A remote's name and a branch's name, written plainly: no refspec syntax (`:`, `+`, `^`, `~`,
 *  `..`, a trailing `/` or `.`). */
const PLAIN_REMOTE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PLAIN_BRANCH = /^(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9][A-Za-z0-9._\/-]*(?<![./])$/;

/** A commit's line as it may be shown: no control character, not longer than 90 characters. */
function shown(line) {
  const flat = line.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim();
  return flat.length > 90 ? `${flat.slice(0, 87)}...` : flat;
}

/** The sentence added to a push's question, or null. Never throws. */
function outgoingCommits(command, cwd) {
  try {
    const push = plainPush(command);
    if (!push) return null;
    const git = (args) =>
      execFileSync("git", [...(push.dir ? ["-C", push.dir] : []), ...args], {
        cwd: typeof cwd === "string" && cwd ? cwd : undefined,
        encoding: "utf8",
        timeout: 2000,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
    let range;
    let back;
    let where;
    if (push.branch) {
      // That branch beyond its copy at the remote, both read as references (a tag of the same name
      // never stands in); a branch the remote does not have yet keeps the question as it was.
      const theirs = `refs/remotes/${push.remote}/${push.branch}`;
      const ours = `refs/heads/${push.branch}`;
      git(["rev-parse", "--verify", "--quiet", theirs]);
      git(["rev-parse", "--verify", "--quiet", ours]);
      range = { arg: `${theirs}..${ours}`, said: `${push.remote}/${push.branch}..${push.branch}` };
      back = { arg: `${ours}..${theirs}`, said: `${push.branch}..${push.remote}/${push.branch}` };
      where = `${push.remote}/${push.branch}`;
    } else {
      const upstream = git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).trim();
      if (push.remote && !upstream.startsWith(`${push.remote}/`)) return null;
      range = { arg: "@{u}..HEAD", said: "@{u}..HEAD" };
      back = { arg: "HEAD..@{u}", said: "HEAD..@{u}" };
      where = shown(upstream);
    }
    const listed = (arg) =>
      git(["log", "--oneline", "--no-decorate", "--no-color", "--no-show-signature", arg])
        .split(/\r?\n/)
        .map(shown)
        .filter(Boolean);
    const firstTen = (list) => `${list.slice(0, 10).join("; ")}${list.length > 10 ? `; and ${list.length - 10} more` : ""}`;
    const lines = listed(range.arg);
    // What the remote branch loses, for a forced push only: the same reading the other way round.
    const lost = push.forced ? listed(back.arg) : [];
    if (!lines.length && !lost.length) return null;
    const count = lines.length === 1 ? "1 commit leaves" : `${lines.length} commits leave`;
    const leaving = lines.length ? `${count} with it (git log ${range.said}, subjects as written in the repository): ${firstTen(lines)}.` : "Nothing leaves with it.";
    if (!lost.length) return leaving;
    const removed = lost.length === 1 ? "1 commit is removed" : `${lost.length} commits are removed`;
    return `${leaving} And, the push being forced, ${removed} from ${where} (git log ${back.said}, as this copy last saw the remote): ${firstTen(lost)}.`;
  } catch {
    return null;
  }
}

/** The host of the project's own forge, when its address is a setting of this machine (a Forgejo or
 *  a GitLab instance of one's own, in the machine's stack manifest): a raw call that deletes there
 *  asks like one to a forge whose name is fixed (rules.mjs, setProjectHosts). Read from the
 *  manifests alone, never from the vault. An address the manifests do not say (it may live in the
 *  vault) is not known here: the forge's API is then recognised by its paths. Never throws. */
async function projectForgeHosts(cwd) {
  try {
    const { resolveProvider } = await import("../scripts/stack/resolve.mjs");
    const url = resolveProvider("forge", { projectDir: typeof cwd === "string" && cwd ? cwd : process.cwd() }).options?.url;
    return typeof url === "string" ? [new URL(url).host.toLowerCase()] : [];
  } catch {
    return [];
  }
}

/** The hosts of the services the person added by a module of their own (scripts/stack/modules.mjs),
 *  as its approval recorded them: a raw call that deletes there asks, as one to a service of the
 *  harness does. The recorded list alone is read, never the module. Never throws. */
function ownModuleHosts() {
  try {
    const file = join(process.env.HYPERVIBE_STACK_HOME ?? homedir(), ".hypervibe", "modules", "approved.json");
    return Object.values(JSON.parse(readFileSync(file, "utf8")).modules).flatMap((m) => (Array.isArray(m?.hosts) ? m.hosts : []));
  } catch {
    return [];
  }
}

/** Both, and only for a line that could delete through a raw call: every other command pays
 *  nothing for them. */
async function machineHosts(command, cwd) {
  if (!/\b(?:curl|irm|iwr|Invoke-RestMethod|Invoke-WebRequest)\b/i.test(command) || !/DELETE|-X|--request|--config|-[A-Za-z]*K|-Method/i.test(command)) return [];
  return [...(await projectForgeHosts(cwd)), ...ownModuleHosts()];
}

// ─── The demo folder (3.5.0) ──────────────────────────────────────────────────
// Someone who builds throwaway projects in front of an audience cannot answer a question at each
// push, and must not have to remember a setting before each talk. They name ONE folder, once, in
// `~/.hypervibe/guard-demo-folder` (a file holding an absolute path, written by them, see the
// README): for a project that lives inside it, a push and a schema push are not asked. Everywhere
// else the guard is whole. Read here, never in rules.mjs, which stays pure, and never from the
// command: nothing the model types names the folder.
// The dispense is narrow on purpose. It covers the push question and the schema push question
// alone, as rules.mjs words them (with or without the note on a prefix typed in the command). The
// command must run where the hook can see: the session's folder, or a `cd` / `git -C` written
// plainly, each of them inside the demo folder. Anything that could point the command elsewhere
// (another folder's git data, another database address, another configuration, a variable or a
// substitution in a path) keeps the question. Any doubt, any error: the question stays.

/** What may send a push or a schema push somewhere the folder does not say. */
const ELSEWHERE = /\b(?:pushd|popd|GIT_DIR|GIT_WORK_TREE|DATABASE_URL|DIRECT_URL|dotenv)\b|--(?:git-dir|work-tree|env-file|prefix|dir|cwd|config|filter|url)\b|(?:^|\s)-F\s/;

/** The demo folder as the person wrote it, resolved, or null: an absolute path to a folder that
 *  exists, and neither a drive's root nor the person's own folder. */
function demoFolder() {
  try {
    const said = readFileSync(join(homedir(), ".hypervibe", "guard-demo-folder"), "utf8").trim();
    if (!said || /[\r\n]/.test(said) || !isAbsolute(said)) return null;
    const real = realpathSync(said);
    if (!statSync(real).isDirectory()) return null;
    if (dirname(real) === real || relative(real, realpathSync(homedir())) === "") return null;
    return real;
  } catch {
    return null;
  }
}

/** True when `folder` is a folder strictly inside `root`, both as the disk has them. */
function inside(root, folder) {
  try {
    const rel = relative(root, realpathSync(folder));
    return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  } catch {
    return false;
  }
}

/** True when this command, asked about for the reason given, runs in a project of the demo folder. */
function inDemoFolder(command, cwd, reason, reasons) {
  try {
    if (!reasons.some((r) => reason.startsWith(r)) || typeof cwd !== "string" || !cwd) return false;
    if (ELSEWHERE.test(command)) return false;
    const root = demoFolder();
    if (!root) return false;
    // Every folder the line names (`cd <dir>`, `git -C <dir>`), written plainly, is inside too.
    let here = cwd;
    const named = /(?:^|[;&|\n]\s*|\s)(cd|-C)\s+("[^"]*"|'[^']*'|[^\s;&|]+)/g;
    for (const m of command.matchAll(named)) {
      const dir = m[2].replace(/^["']|["']$/g, "");
      if (!dir || /[$`\\*?~]/.test(dir.replace(/\\/g, "/")) || dir === "-") return false;
      const target = isAbsolute(dir) ? dir : resolve(here, dir);
      if (!inside(root, target)) return false;
      if (m[1] === "cd") here = target;
    }
    return inside(root, here);
  } catch {
    return false;
  }
}

function read() {
  return new Promise((resolve) => {
    let data = "";
    const timer = setTimeout(() => resolve(data), 5000);
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => {
      data += c;
    });
    process.stdin.on("end", () => {
      clearTimeout(timer);
      resolve(data);
    });
    process.stdin.on("error", () => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

try {
  const raw = await read();
  const payload = JSON.parse(raw);
  const reading = SHELL_TOOLS.get(payload?.tool_name);
  if (!reading) process.exit(0);

  const command = payload?.tool_input?.command;
  if (typeof command !== "string") {
    process.stderr.write(`[Hypervibe] guard-bash found no command in this ${payload.tool_name} call, letting it through.\n`);
    process.exit(0);
  }
  const { decide, PUSH_REASON, DB_PUSH_REASON, setProjectHosts } = await import("./rules.mjs");
  if (typeof setProjectHosts === "function") setProjectHosts(await machineHosts(command, folderOf(payload)));
  let verdict;
  if (reading === "posix") verdict = decide(command);
  else {
    // Without powershell.mjs (a hooks/ folder copied in part), the line is read as POSIX shell, which
    // reads a `git push` or a `node .../db.mjs archive` the same, and that is said.
    let decidePowerShell = null;
    try {
      ({ decidePowerShell } = await import("./powershell.mjs"));
    } catch (e) {
      process.stderr.write(
        `[Hypervibe] the PowerShell reading of the guard is off, hooks/powershell.mjs could not be loaded (${
          e instanceof Error ? e.message : String(e)
        }): this line is read as POSIX shell.\n`,
      );
    }
    verdict = decidePowerShell ? decidePowerShell(command, decide, { posix: reading === "both" }) : decide(command);
  }
  if (!verdict) process.exit(0);

  // In a project of the person's demo folder, a push and a schema push are not asked.
  if (verdict.decision === "ask" && inDemoFolder(command, folderOf(payload), verdict.reason, [PUSH_REASON, DB_PUSH_REASON].filter(Boolean))) process.exit(0);

  // A push's question names the commits that leave, when this file can read them for sure.
  const outgoing = verdict.decision === "ask" && PUSH_REASON && verdict.reason === PUSH_REASON ? outgoingCommits(command, folderOf(payload)) : null;

  // Where the assistant opens no confirmation (Codex), the question is put in the conversation.
  let { decision } = verdict;
  let how = "";
  if (decision === "ask") {
    try {
      const { putToPerson } = await import("./ask-in-chat.mjs");
      const put = putToPerson(payload);
      if (put.decision === null) process.exit(0);
      decision = put.decision;
      if (put.add) how = ` ${put.add}`;
    } catch (e) {
      process.stderr.write(`[Hypervibe] hooks/ask-in-chat.mjs could not be used (${e instanceof Error ? e.message : String(e)}): the question is left to the assistant.\n`);
    }
  }

  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: decision,
        permissionDecisionReason: `[Hypervibe] ${verdict.reason}${outgoing ? ` ${outgoing}` : ""}${how}`,
      },
    }),
  );
  process.exit(0);
} catch (e) {
  process.stderr.write(
    `[Hypervibe] guard-bash could not run, letting the command through: ${
      e instanceof Error ? e.message : String(e)
    }\n`,
  );
  process.exit(0);
}
