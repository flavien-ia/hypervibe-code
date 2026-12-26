// hooks/rules.mjs - The decision function behind the Bash guardrail.
//
// Why a hook and not a rule in CLAUDE.md: a written rule is a probabilistic
// influence competing with everything else in the context. It was measured, on
// a user's own transcripts, to change nothing at all: a week after the rule was
// added, the forbidden pattern still accounted for 17 of 40 failing calls. The
// hook changed the behaviour immediately, for a mechanical reason: the call
// cannot happen, and the model gets told what to do instead.
//
// Two decisions, and the difference matters:
//   deny -> there is no legitimate use here, and there is a correct alternative
//           we can name. The model reads the reason and takes the other path.
//   ask  -> the action is legitimate, but it is irreversible or outward-facing,
//           so a human confirms. Consent lives in the conversation, which a
//           hook cannot read: blocking outright would also block the push that
//           follows the user's "yes". In a non-interactive session `ask` fails
//           closed, which is the safe direction.
//
// Deliberately short. Every extra pattern brings the guardrail closer to the
// one that blocks everything, and a guardrail that cries wolf gets bypassed.
// Style and architecture stay in CLAUDE.md, where they belong.

// The SQL check lives beside run-sql.mjs, which applies it too. Loaded inside a safety net:
// a hooks/ folder copied alone must keep every other rule and say that this one is off,
// rather than fail to load and let everything through (3.2.6). Without the
// file, run-sql.mjs cannot run either, so rule 6 has nothing left to guard.
let statementsDestructrices = null;
try {
  ({ statementsDestructrices } = await import("../scripts/db/sql-guard.mjs"));
} catch (e) {
  process.stderr.write(
    `[Hypervibe] the SQL rule of the guard is off, scripts/db/sql-guard.mjs could not be loaded: ${
      e instanceof Error ? e.message : String(e)
    }\n`,
  );
}

// The PowerShell reading (powershell.mjs, beside this file) reads what PowerShell or cmd is handed
// to run from a POSIX line (`powershell -Command "git push"`, `cmd /c ...`). Loaded inside the same
// kind of net: a file missing leaves every other rule in force, says so, and such a launch is then
// asked about rather than let through.
let powershell = null;
try {
  powershell = await import("./powershell.mjs");
} catch (e) {
  process.stderr.write(
    `[Hypervibe] the PowerShell reading of the guard is off, hooks/powershell.mjs could not be loaded: ${
      e instanceof Error ? e.message : String(e)
    }\n`,
  );
}

// A dispensing variable typed at the head of the command dispenses nothing (3.5.0): the escapes
// are read from the environment Claude Code was launched in, never from the command, which the
// model writes. Said back so that the person sees the attempt in the question itself.
const TYPED_PREFIX =
  " Note for the person: the command carries a variable meant to skip this check. Typed in the command it skips nothing, and was not used to skip it.";

/** Reads a command line the way a shell would, as far as judging it needs: the segments
 *  it runs one after the other (split on newlines, `;`, `&`, `&&`, `||`, `|`), each
 *  without its substitutions, and what those substitutions run, as command lines of
 *  their own. What is text stays text, and what runs is found wherever it hides:
 *  - single quotes make everything literal; inside double quotes an apostrophe is an
 *    ordinary character and `$(...)` still runs (`"l'accord $(git push)"` is a push:
 *    the apostrophe hid it until 3.1.9);
 *  - `$(...)`, backticks and process substitutions `<(...)` `>(...)` run their content
 *    (the last two walked past every rule until the same review);
 *  - a heredoc's body is data: a commit message written through
 *    `git commit -m "$(cat <<'EOF' ...)"` that mentions `git add -A` is not a sweep (it
 *    was refused on 3.1.9). With an unquoted delimiter the body still expands `$(...)`
 *    and backticks, which are judged;
 *  - a comment runs to the end of its line, apostrophes included;
 *  - a backslash makes the next character literal (`\$(x)` in a commit message runs
 *    nothing), and at the end of a line it continues the command;
 *  - what a segment reads on its standard input when the command line writes it (a
 *    heredoc's body, a here-string's word) stays with that segment (`stdin`), and so do
 *    the commands of the `<(...)` it takes as files (`procIn`) and whether a pipe feeds
 *    it (`piped`). Data for most commands, but the SCRIPT of a shell that reads one:
 *    `bash <<'EOF'` runs its body (3.2.4).
 *  Returns [{ text, inner, stdin, procIn, piped }] in the order a shell would run them. */
export function readCommandLine(command) {
  return scanShell(String(command), 0, null).parts;
}

/** The segments alone, as text, for anything that only needs to split. */
export function segments(command) {
  return readCommandLine(command).map((part) => part.text);
}

// A heredoc delimiter ends at a blank or at a character the shell treats as an operator.
const WORD_END = /[\s;&|<>()]/;

/** The index of the backtick closing the one at `start` (or the end of `src`). */
function closingBacktick(src, start) {
  for (let i = start + 1; i < src.length; i += 1) {
    if (src[i] === "\\") i += 1;
    else if (src[i] === "`") return i;
  }
  return src.length;
}

/** A substitution opened at `start` (on `$(`, `<(` or `>(`): its content, and the index
 *  right after it. Read by the same scanner, so the quotes, heredocs and nesting inside
 *  are understood, and the parenthesis that closes it is the right one. */
function readSubstitution(src, start) {
  const sub = scanShell(src, start + 2, ")");
  return { content: src.slice(start + 2, sub.closed ? sub.end - 1 : src.length), end: sub.end };
}

/** A double-quoted string opened at `start`: its text (without what its substitutions
 *  run) and the substitutions found in it. An apostrophe is an ordinary character here. */
function readDoubleQuoted(src, start) {
  let text = '"';
  const inner = [];
  let i = start + 1;
  while (i < src.length) {
    const c = src[i];
    if (c === "\\") {
      text += src.slice(i, i + 2);
      i += 2;
    } else if (c === '"') {
      return { text: `${text}"`, inner, end: i + 1 };
    } else if (c === "$" && src[i + 1] === "(") {
      const sub = readSubstitution(src, i);
      inner.push(sub.content);
      i = sub.end;
    } else if (c === "`") {
      const end = closingBacktick(src, i);
      inner.push(src.slice(i + 1, end));
      i = end + 1;
    } else {
      text += c;
      i += 1;
    }
  }
  return { text, inner, end: src.length };
}

/** The `<<` or `<<-` operator at `start`, and its delimiter. A quote or a backslash
 *  anywhere in the delimiter makes the body literal, as in a shell. */
function readHeredocOperator(src, start) {
  let i = start + 2;
  const stripTabs = src[i] === "-";
  if (stripTabs) i += 1;
  while (src[i] === " " || src[i] === "\t") i += 1;
  let delim = "";
  let quoted = false;
  while (i < src.length && !WORD_END.test(src[i])) {
    const c = src[i];
    if (c === "'" || c === '"') {
      const close = src.indexOf(c, i + 1);
      const stop = close < 0 ? src.length : close;
      delim += src.slice(i + 1, stop);
      quoted = true;
      i = stop + 1;
    } else if (c === "\\") {
      delim += src[i + 1] ?? "";
      quoted = true;
      i += 2;
    } else {
      delim += c;
      i += 1;
    }
  }
  return { delim, quoted, stripTabs, end: Math.min(i, src.length) };
}

/** What a stretch of text expands, quotes being literal there (the body of a heredoc
 *  whose delimiter is unquoted): its `$(...)` and its backticks. */
function expansions(text) {
  const found = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "\\") {
      i += 2;
    } else if (c === "$" && text[i + 1] === "(") {
      const sub = readSubstitution(text, i);
      found.push(sub.content);
      i = sub.end;
    } else if (c === "`") {
      const end = closingBacktick(text, i);
      found.push(text.slice(i + 1, end));
      i = end + 1;
    } else {
      i += 1;
    }
  }
  return found;
}

/** The body of a heredoc, from `start` to its delimiter line (or the end): its text, the
 *  standard input of the segment that opened it, and what it expands when the delimiter
 *  is unquoted. */
function readHeredocBody(src, start, { delim, quoted, stripTabs }) {
  const lines = [];
  let i = start;
  while (i < src.length) {
    const nl = src.indexOf("\n", i);
    const raw = src.slice(i, nl < 0 ? src.length : nl).replace(/\r$/, "");
    const line = stripTabs ? raw.replace(/^\t+/, "") : raw;
    i = nl < 0 ? src.length : nl + 1;
    if (line === delim) break;
    lines.push(line);
  }
  const text = lines.join("\n");
  return { text, inner: quoted ? [] : expansions(text), end: i };
}

/** The word a here-string reads (`<<< word`): as the scanner keeps it in the segment's
 *  text (a substitution never stays in the text), what the command receives (quotes and
 *  escapes removed), and what its substitutions run. */
function readWord(src, start) {
  let i = start;
  while (src[i] === " " || src[i] === "\t") i += 1;
  let text = src.slice(start, i);
  let value = "";
  const inner = [];
  while (i < src.length && !WORD_END.test(src[i])) {
    const c = src[i];
    if (c === "'") {
      const close = src.indexOf("'", i + 1);
      const stop = close < 0 ? src.length : close;
      value += src.slice(i + 1, stop);
      text += src.slice(i, stop + 1);
      i = stop + 1;
    } else if (c === '"') {
      const quoted = readDoubleQuoted(src, i);
      const closed = quoted.text.length > 1 && quoted.text.endsWith('"');
      value += quoted.text.slice(1, closed ? -1 : undefined).replace(/\\([$`"\\])/g, "$1");
      text += quoted.text;
      inner.push(...quoted.inner);
      i = quoted.end;
    } else if (c === "\\") {
      value += src[i + 1] ?? "";
      text += src.slice(i, i + 2);
      i += 2;
    } else if (c === "$" && src[i + 1] === "(") {
      const sub = readSubstitution(src, i);
      inner.push(sub.content);
      i = sub.end;
    } else if (c === "`") {
      const end = closingBacktick(src, i);
      inner.push(src.slice(i + 1, end));
      i = end + 1;
    } else {
      value += c;
      text += c;
      i += 1;
    }
  }
  return { text, value, inner, end: Math.min(i, src.length) };
}

/** Scans `src` from `start` until an unbalanced `closer` (")" for a substitution) or the
 *  end. Returns the parts met, where it stopped, and whether the closer was found. */
function scanShell(src, start, closer) {
  const parts = [];
  let text = "";
  let inner = [];
  let stdin = [];
  // Per input of `stdin`: whether the shell reads nothing into it (a heredoc with a quoted delimiter).
  let literal = [];
  let procIn = [];
  let piped = false;
  let pending = [];
  let depth = 0;
  let i = start;
  // `feeds`: the segment being closed pipes its output into the next one (`|`, `|&`).
  const cut = (feeds = false) => {
    const runs = inner.map((x) => x.trim()).filter(Boolean);
    const pushed = Boolean(text.trim() || runs.length || stdin.length || procIn.length);
    if (pushed) parts.push({ text: text.trim(), inner: runs, stdin, literal, procIn, piped });
    text = "";
    inner = [];
    stdin = [];
    literal = [];
    procIn = [];
    // A pipe followed by a newline still feeds the command on the next line.
    piped = pushed ? feeds : piped || feeds;
  };
  const atWordStart = () => i === start || /[\s;&|()]/.test(src[i - 1]);
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];
    if (c === "\\") {
      text += next === "\n" ? " " : src.slice(i, i + 2);
      i += 2;
    } else if (c === "'") {
      const close = src.indexOf("'", i + 1);
      const stop = close < 0 ? src.length : close + 1;
      text += src.slice(i, stop);
      i = stop;
    } else if (c === '"') {
      const quotedText = readDoubleQuoted(src, i);
      text += quotedText.text;
      inner.push(...quotedText.inner);
      i = quotedText.end;
    } else if (c === "#" && atWordStart()) {
      const nl = src.indexOf("\n", i);
      i = nl < 0 ? src.length : nl;
    } else if ((c === "$" || c === "<" || c === ">") && next === "(") {
      const sub = readSubstitution(src, i);
      inner.push(sub.content);
      if (c === "<") procIn.push(sub.content);
      i = sub.end;
    } else if (c === "`") {
      const end = closingBacktick(src, i);
      inner.push(src.slice(i + 1, end));
      i = end + 1;
    } else if (c === "(" && next === "(" && atWordStart()) {
      // An arithmetic command, `(( x = 1 << 2 ))`: text, and its `<<` opens no heredoc.
      const close = src.indexOf("))", i + 2);
      const stop = close < 0 ? src.length : close + 2;
      text += src.slice(i, stop);
      i = stop;
    } else if (c === "<" && next === "<" && src[i + 2] === "<") {
      // A here-string: the word after it is the segment's standard input.
      const word = readWord(src, i + 3);
      text += `<<<${word.text}`;
      inner.push(...word.inner);
      stdin.push(word.value);
      literal.push(false);
      i = word.end;
    } else if (c === "<" && next === "<") {
      const operator = readHeredocOperator(src, i);
      // The body comes after the line: remember which segment it feeds.
      if (operator.delim) pending.push({ ...operator, part: parts.length });
      text += src.slice(i, operator.end);
      i = operator.end;
    } else if (c === "\n") {
      cut();
      i += 1;
      // The bodies of the heredocs opened on that line come right after it, each one the
      // standard input of the segment that opened it.
      for (const operator of pending) {
        const body = readHeredocBody(src, i, operator);
        const runs = body.inner.map((x) => x.trim()).filter(Boolean);
        const owner = parts[operator.part] ?? parts[parts.length - 1];
        if (owner) {
          owner.inner.push(...runs);
          owner.stdin.push(body.text);
          owner.literal.push(operator.quoted);
        } else if (runs.length) {
          parts.push({ text: "", inner: runs, stdin: [body.text], literal: [operator.quoted], procIn: [], piped: false });
        }
        i = body.end;
      }
      pending = [];
    } else if (c === "(") {
      depth += 1;
      text += c;
      i += 1;
    } else if (c === ")" && closer === ")" && depth === 0) {
      cut();
      return { parts, end: i + 1, closed: true };
    } else if (c === ")") {
      if (depth > 0) depth -= 1;
      text += c;
      i += 1;
    } else if (c === ";") {
      cut();
      i += 1;
    } else if (c === "|" && src[i - 1] !== ">") {
      // `|` and `|&` feed the next segment; `||` runs it only when this one fails.
      cut(next !== "|");
      i += next === "|" || next === "&" ? 2 : 1;
    } else if (c === "&" && next === "&") {
      cut();
      i += 2;
    } else if (c === "&" && next !== ">" && src[i - 1] !== ">" && src[i - 1] !== "<") {
      cut(); // a command sent to the background: the next one runs all the same
      i += 1;
    } else {
      text += c;
      i += 1;
    }
  }
  cut();
  return { parts, end: src.length, closed: false };
}

/** Drops leading environment assignments (`FOO=1 git push`) so the command
 *  itself can be matched, and reports the ones we care about. */
function withoutEnv(segment) {
  const env = new Map();
  let rest = segment;
  for (;;) {
    // The assignment is one word, read as the shell reads it: a quoted value may hold a blank
    // (`FOO="a b" git push`). Until 14/12/2026 the value ended at its first blank, the rest of it
    // was read as the command, and every rule walked past the real one.
    const first = words(rest)[0];
    const m = first ? /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(first.raw) : null;
    if (!m) break;
    const after = rest.trimStart().slice(first.raw.length);
    if (!/^\s+\S/.test(after)) break;
    env.set(m[1], first.raw.slice(m[0].length));
    rest = after.trimStart();
  }
  return { env, rest };
}

/** The quoted payload of a command, unquoted. Used to look at the command
 *  string a shell is handed (`sh -c "..."`), not at the shell that runs it. */
function quotedPayloads(segment) {
  const out = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'/g;
  let m;
  while ((m = re.exec(segment)) !== null) out.push(m[1] ?? m[2] ?? "");
  return out;
}

/** `git -C <dir> add -A` is still `git add -A`. Git accepts global options
 *  before the subcommand (-C <dir>, -c key=val, --git-dir=..., --no-pager):
 *  strip them so the subcommand sits right after `git`, whatever precedes it.
 *  Without this, `git -C "$DIR" push` slipped past every pattern: found on the
 *  plugin's own release skill, which pushes exactly that way. And `git stage` is
 *  git's own synonym of `git add`: read as it, so that one set of rules holds. */
function normaliseGit(seg) {
  const m = /^git\s+/.exec(seg);
  if (!m) return seg;
  let rest = seg.slice(m[0].length);
  const option =
    /^(?:-C\s+(?:"[^"]*"|'[^']*'|\S+)|-c\s+(?:"[^"]*"|'[^']*'|\S+)|--(?:git-dir|work-tree|namespace|exec-path)=\S+|--no-pager|--no-replace-objects|--literal-pathspecs|--bare)\s+/;
  let o;
  while ((o = option.exec(rest)) !== null) rest = rest.slice(o[0].length);
  return `git ${rest.replace(/^stage(?=\s|$)/, "add")}`;
}

/** `npx vercel --prod` is still `vercel --prod`. A one-shot runner (npx, bunx,
 *  pnpm dlx, yarn dlx, pnpm exec) only prefixes the real command: strip it,
 *  and its own flags, so the rules below see the tool they name. Found by an
 *  outside reader on 2.9.5: `pnpm dlx vercel --prod` walked past rule 3, and
 *  it is the very form the plugin recommends elsewhere.
 *  npm's own runner (`npm exec`, `npm x`, with or without the `--` that ends its options) and
 *  bun's (`bun x`) are the same prefix (review of 19/11/2026: `npm exec -- vercel --prod` passed).
 *  `npm exec -c "<line>"` is left whole: it hands a shell a command line, judged as one (decide). */
function withoutLauncher(seg) {
  const m =
    /^(?:npx|bunx|(?:pnpm|yarn)\s+(?:dlx|exec)|npm\s+(?:exec|x)(?![^\n]*\s(?:-c|--call)(?:[=\s]|$))|bun\s+x)\s+(?:(?:-y|-q|--yes|--quiet|--silent|-p\s+\S+|--package[= ]\S+)\s+)*(?:--\s+)?/.exec(
      seg,
    );
  return m ? seg.slice(m[0].length) : seg;
}

/** The command lines of the providers and of the forge, which a package manager also runs from the
 *  project's own node_modules (`pnpm vercel --prod`, `yarn wrangler deploy`, `bun run wrangler
 *  deploy`): the same tool, the same question. Only before one of these names: `pnpm install` or
 *  `pnpm db:push` stay what they are, for the rules that read them whole. */
const RUN_BY_PACKAGE_MANAGER = /^(?:pnpm|yarn|bun|npm\s+run)\s+(?:(?:run|exec|x)\s+)?(?:--\s+)?(?=(?:vercel|wrangler|gh|glab|scw|aws|neonctl|supabase|tea)(?:\.(?:cmd|exe|bat))?(?:\s|$))/i;

/** A program named by a quoted or escaped word that holds a path or a space (`"C:/Program
 *  Files/Git/cmd/git.exe" push`, `'/Applications/My Tools/git' push`): the word as the shell hands
 *  it over, reduced to the program it names. Left as typed when the line hides it (a variable, a
 *  substitution: read elsewhere), and when what is left is no single word. The POSIX reading is the
 *  one of Git Bash on Windows, where such a path is how a program is often named; the PowerShell
 *  reading already reduced it (review of 19/11/2026). */
function bareProgram(seg) {
  const list = words(seg);
  const head = list[0];
  if (!head || head.raw === head.value || /[$`]/.test(head.raw)) return seg;
  if (!/[\\/\s]/.test(head.value) && !/\.(?:exe|cmd|bat)$/i.test(head.value)) return seg;
  const base = head.value.split(/[\\/]/).pop();
  if (!base || /\s/.test(base)) return seg;
  return [base, ...list.slice(1).map((w) => w.raw)].join(" ");
}

/** `wrangler@latest deploy` is `wrangler deploy`: a version pin on the head
 *  token is dropped, a scoped package (`@scope/pkg`) keeps its `@`. Found by
 *  an outside reader on 3.0.4: `withoutLauncher` alone left it unmatched. */
function withoutVersion(seg) {
  return seg.replace(/^([^@\s]+)@[^\s/]+(?=\s|$)/, "$1");
}

/** The launchers that run the command after them unchanged, and how each one reads its
 *  options, the way getopt reads them: `value`, the short options that take a value (attached,
 *  `-n5`, or in the next word, `-n 5`); `optional`, those whose value can only be attached
 *  (`sudo -h`); `long`, the long options, a trailing `=` marking those that take a value
 *  (after `=`, or in the next word), each accepted by any unambiguous prefix (`--sig` is
 *  `--signal`); `split`, the options whose value is itself the command (`env -S "git push"`);
 *  `operands`, the words between the options and the command (the duration of `timeout`).
 *  They all stop reading options at the first word that is not one. Reading only some forms let
 *  `timeout --signal KILL 60 git push`, `sudo --user root git push` and `env -C /tmp git push`
 *  through (3.3.2, and the rest of the family measured then). */
const LAUNCHERS = {
  sudo: {
    value: "aCcDgpRrTtUu",
    optional: "h",
    long: [
      "askpass", "auth-type=", "background", "bell", "chdir=", "chroot=", "close-from=",
      "command-timeout=", "edit", "group=", "help", "host=", "list", "login", "login-class=",
      "no-update", "non-interactive", "other-user=", "preserve-env", "preserve-groups", "prompt=",
      "remove-timestamp", "reset-timestamp", "role=", "set-home", "shell", "stdin", "type=",
      "user=", "validate", "version",
    ],
  },
  doas: { value: "aCu" },
  env: {
    value: "CLPSUu",
    long: [
      "block-signal", "chdir=", "debug", "default-signal", "help", "ignore-environment",
      "ignore-signal", "list-signal-handling", "null", "split-string=", "unset=", "version",
    ],
    split: ["S", "split-string"],
    dash: true,
  },
  nice: { value: "n", long: ["adjustment=", "help", "version"], number: true },
  time: { value: "fo", long: ["append", "format=", "help", "output=", "portability", "quiet", "verbose", "version"] },
  timeout: {
    value: "ks",
    long: ["foreground", "help", "kill-after=", "preserve-status", "signal=", "verbose", "version"],
    operands: 1,
  },
  stdbuf: { value: "eio", long: ["error=", "help", "input=", "output=", "version"] },
  caffeinate: { value: "tw" },
  nohup: { long: ["help", "version"] },
  exec: { value: "a" },
  setsid: { long: ["ctty", "fork", "help", "version", "wait"] },
  // Git Bash's own (review of 19/11/2026): `winpty` runs the program that follows in a console,
  // after its options (`-Xallow-non-tty`, `-Xplain`, `--mouse`...).
  winpty: { anyDash: true, long: ["help", "mouse", "showkey", "version"] },
  // macOS (3.3.4). `arch` reads whole words after one dash: an architecture
  // (`-arm64`, `-x86_64`), or `-arch <name>`, `-d <name>`, `-e <name=value>`.
  arch: { words: { arch: true, d: true, e: true }, anyDash: true },
  // `xcrun` runs the tool it names; `--find` only prints its path. Its long options are also
  // written after a single dash (`-sdk macosx`).
  xcrun: {
    value: "f",
    long: [
      "find=", "help", "kill-cache", "log", "no-cache", "run", "sdk=", "show-sdk-build-version",
      "show-sdk-path", "show-sdk-platform-path", "show-sdk-platform-version", "show-sdk-version",
      "toolchain=", "verbose", "version",
    ],
    singleDashLong: true,
  },
  // macOS (3.3.5). `taskpolicy` runs its program under a policy (`-p <pid>` only
  // changes a running process: nothing follows it). `sandbox-exec` runs its command in a profile.
  // `script` records a terminal: on macOS its first operand is the file and the rest the command
  // it runs; on Linux the command comes in -c, a command line of its own.
  taskpolicy: { value: "ctldgp" },
  "sandbox-exec": { value: "fnpD" },
  script: {
    value: "tTIOBmEoc",
    long: [
      "append", "command=", "echo=", "flush", "force", "help", "log-in=", "log-io=", "log-out=",
      "log-timing=", "logging-format=", "output-limit=", "quiet", "return", "timing", "version",
    ],
    split: ["c", "command"],
    operands: 1,
  },
};
LAUNCHERS.gtimeout = LAUNCHERS.timeout;

/** The segment after a launcher and its options (see LAUNCHERS), or null when the segment
 *  does not start with one. */
function afterLauncher(seg) {
  const list = words(seg);
  const spec = list.length ? LAUNCHERS[list[0].value] : null;
  if (!spec) return null;
  const rest = (from, head = []) => [...head, ...list.slice(from).map((x) => x.raw)].join(" ");
  const bare = (o) => o.replace(/=$/, "");
  const long = spec.long ?? [];
  let i = 1;
  while (i < list.length) {
    const v = list[i].value;
    if (v === "--") {
      i += 1;
      break;
    }
    if ((v === "-" && spec.dash) || (spec.number && /^-\d+$/.test(v))) {
      i += 1;
      continue;
    }
    // Options that are whole words after a single dash (`arch -arch arm64`, `xcrun -sdk
    // macosx`): read as the launcher reads them, never letter by letter.
    if (/^-[^-]/.test(v)) {
      const name = v.slice(1);
      if (spec.words && Object.hasOwn(spec.words, name)) {
        i += spec.words[name] ? 2 : 1;
        continue;
      }
      const single = spec.singleDashLong && name.length > 1 ? long.find((o) => bare(o) === name) : null;
      if (single) {
        i += single.endsWith("=") ? 2 : 1;
        continue;
      }
      if (spec.anyDash) {
        i += 1;
        continue;
      }
    }
    if (/^--[^=]/.test(v)) {
      const eq = v.indexOf("=");
      const name = eq < 0 ? v.slice(2) : v.slice(2, eq);
      const prefixed = long.filter((o) => bare(o).startsWith(name));
      const opt = long.find((o) => bare(o) === name) ?? (prefixed.length === 1 ? prefixed[0] : null);
      i += 1;
      if (opt && spec.split?.includes(bare(opt))) {
        return eq >= 0 ? rest(i, [v.slice(eq + 1)]) : rest(i + 1, [list[i]?.value ?? ""]);
      }
      if (opt?.endsWith("=") && eq < 0) i += 1;
      continue;
    }
    if (/^-./.test(v)) {
      i += 1;
      for (let j = 1; j < v.length; j += 1) {
        if (spec.optional?.includes(v[j])) break;
        if (!spec.value?.includes(v[j])) continue;
        const attached = v.slice(j + 1);
        if (spec.split?.includes(v[j])) return attached ? rest(i, [attached]) : rest(i + 1, [list[i]?.value ?? ""]);
        if (!attached) i += 1;
        break;
      }
      continue;
    }
    break;
  }
  return rest(i + (spec.operands ?? 0));
}

/** Where a command hides. `sudo git add -A`, `/usr/bin/git add -A`,
 *  `command git add -A`, `(git add -A && ...)`, `{ git add -A; }`,
 *  `if x; then git add -A; fi`: one family, and the family is infinite, so
 *  a pattern per shape never closes it (3.0.4). The rules
 *  therefore never see the raw head of a segment: the openers a shell
 *  swallows are peeled off, the prefixes that run the rest unchanged are
 *  dropped with their own options, a quoted or backslashed head is
 *  unquoted, a launcher and a version pin go, and a path is reduced to its
 *  binary. Repeated until nothing changes, because the shapes stack
 *  (`sudo env FOO=1 /usr/bin/git ...`). The assignments met on the way are
 *  collected: the escape prefixes are read from them. */
function normalise(raw) {
  const env = new Map();
  const cut = [];
  let s = raw.trim();
  for (let round = 0; round < 16; round += 1) {
    const before = s;
    // Braces first, as the shell expands them before anything runs: `{git,} add .` is
    // `git add .`, and an opener `{` stripped first would have hidden it.
    s = expandBraces(s, cut);
    // A word is read as the shell hands it over, whatever its quotes: `git "push"` is `git push`.
    s = plainWords(s);
    // A function written on one line (`f() { git push; }; f`, `function f { ... }`, `f() ( ... )`,
    // zsh's `() { ... }`): its header is no command, and the body behind it went unread. Peeled
    // here, the body is read as any block is, called or not, like that of a function written over
    // several lines, whose lines are segments of their own (3.4.13).
    s = s.replace(/^(?:function(?:\s+[^\s(){};|&<>]+)?(?:\s*\(\s*\))?(?=[\s({]|$)|[^\s(){};|&<>=]*\s*\(\s*\))\s*/, "");
    // Openers and keywords a shell swallows before the command itself, and
    // the closers of the same blocks at the end.
    s = s.replace(/^(?:[({]\s*|(?:then|do|else|elif|if|while|until)\s+|!\s+)/, "");
    // A `)` closes a subshell even attached (`(git add -A)`); a `}` closes a group only as
    // a word of its own (`{ git add -A; }`). Attached, it belongs to a word: the `{}` that
    // `xargs -I{} git add {}` fills in, read as a closer, left `git add {` (3.3.2).
    s = s.replace(/(?:[\s;]*\)|(?:^|[\s;]+)\})+$/, "");
    // A whole segment in quotes (`eval "git push"`) is the command it quotes.
    s = s.replace(/^(["'])(.*)\1$/, "$2");
    // `FOO=1 git push`: assignments carry the escape prefixes, keep them.
    const e = withoutEnv(s);
    for (const [k, v] of e.env) env.set(k, v);
    s = e.rest;
    // Prefixes that run the rest unchanged, read with their options as they read them.
    const launched = afterLauncher(s);
    if (launched !== null) s = launched;
    s = s.replace(/^(?:command(?:\s+-p)?|builtin|eval)\s+/, "");
    // A quoted or escaped head: `"git" push`, `\git push`.
    s = s.replace(/^(["'])([^"'\s]+)\1(?=\s|$)/, "$2").replace(/^\\(?=\S)/, "");
    // ... and one whose quotes hold a path with a space in it.
    s = bareProgram(s);
    // A launcher, a version pin, a path: `npx wrangler@latest deploy`,
    // `/usr/bin/git push`, `./node_modules/.bin/vercel --prod`.
    s = withoutVersion(withoutLauncher(s)).replace(RUN_BY_PACKAGE_MANAGER, "");
    s = s.replace(/^(?:[A-Za-z]:)?[^\s"'=]*\/(?=[^\s/]+(?:\s|$))/, "");
    // Windows finds a program with or without its suffix: `git.exe push` is `git push`,
    // `wrangler.cmd deploy` is `wrangler deploy`, whatever the case. The PowerShell reading said
    // so; this one, which also reads Git Bash on Windows, did not, and every rule walked past a
    // suffixed program (review of 19/11/2026).
    s = s.replace(/^([A-Za-z0-9_+-][A-Za-z0-9_.+-]*?)\.(?:exe|cmd|bat)(?=\s|$)/i, (_all, name) => name.toLowerCase());
    s = normaliseGit(s);
    if (s === before) break;
  }
  return { env, seg: s.trim(), unread: cut.length > 0 };
}

/** Brace expansion, as the shell does it before running a command: `git add {.,.}` is
 *  `git add . .`, `git add -{A,A}` is `git add -A -A`, `{git,} add .` is `git add .`. The
 *  refused word never appears as typed, the same gesture as `:/` (3.3.4). The
 *  expansion is lexical and deterministic, so it is within the reader's reach, done as the shell
 *  does it: an unquoted, unescaped `{...}` with a comma at its top level, or a sequence
 *  (`{a..c}`, `{1..3}`), never `${...}`, never an assignment word; an empty word it leaves is
 *  dropped. `git add src/{a,b}.ts` still passes, and a quoted `'{.,.}'` is a name. Every
 *  word is kept once while it unfolds: a duplicate changes nothing to the rules, and `.{,}`
 *  repeated is `.` again. What still unfolds past BRACE_LIMIT words is left as typed, and put in
 *  `cut`: the command is then asked about, because a word the guard could not unfold is not a word
 *  with nothing in it (3.3.5: thirteen `{,}` made `git add .` pass). A sequence
 *  too long to unfold stays a name: its words are numbers, never a refused one. */
const BRACE_LIMIT = 4096;
const BRACE_ROUNDS = 256;
function expandBraces(seg, cut = null) {
  if (!seg.includes("{")) return seg;
  const out = [];
  for (const w of words(seg)) {
    if (!w.raw.includes("{") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w.raw)) {
      out.push(w.raw);
      continue;
    }
    const unfolded = braceWords(w.raw);
    if (unfolded === null) {
      cut?.push(w.raw);
      out.push(w.raw);
    } else {
      out.push(...unfolded.filter((x) => x !== ""));
    }
  }
  return out.join(" ");
}

/** The words one word expands to, braces expanded first to last, nested ones included, each
 *  word kept once. null when it does not unfold within BRACE_LIMIT words and BRACE_ROUNDS rounds. */
function braceWords(raw) {
  let results = [raw];
  for (let round = 0; round < BRACE_ROUNDS; round += 1) {
    let changed = false;
    const next = [];
    const seen = new Set();
    const add = (w) => {
      if (seen.has(w)) return;
      seen.add(w);
      next.push(w);
    };
    for (const r of results) {
      const b = firstBrace(r);
      if (!b) {
        add(r);
        continue;
      }
      changed = true;
      for (const item of b.items) add(`${r.slice(0, b.open)}${item}${r.slice(b.close + 1)}`);
      if (next.length > BRACE_LIMIT) return null;
    }
    results = next;
    if (!changed) return results;
  }
  return results.some((r) => firstBrace(r)) ? null : results;
}

/** Which characters of a word are quoted or escaped, and so never part of an expansion. */
function literalMask(r) {
  const mask = new Array(r.length).fill(false);
  let i = 0;
  while (i < r.length) {
    if (r[i] === "\\") {
      mask[i] = true;
      if (i + 1 < r.length) mask[i + 1] = true;
      i += 2;
    } else if (r[i] === "'") {
      const close = r.indexOf("'", i + 1);
      const stop = close < 0 ? r.length - 1 : close;
      for (let k = i; k <= stop; k += 1) mask[k] = true;
      i = stop + 1;
    } else if (r[i] === '"') {
      let j = i + 1;
      while (j < r.length && r[j] !== '"') j += r[j] === "\\" ? 2 : 1;
      const stop = Math.min(j, r.length - 1);
      for (let k = i; k <= stop; k += 1) mask[k] = true;
      i = stop + 1;
    } else {
      i += 1;
    }
  }
  return mask;
}

/** The first brace of a word the shell expands: where it opens and closes, and its items. */
function firstBrace(r) {
  const lit = literalMask(r);
  for (let open = 0; open < r.length; open += 1) {
    if (r[open] !== "{" || lit[open] || (open > 0 && r[open - 1] === "$" && !lit[open - 1])) continue;
    let depth = 0;
    const commas = [];
    for (let k = open; k < r.length; k += 1) {
      if (lit[k]) continue;
      if (r[k] === "{") depth += 1;
      else if (r[k] === "," && depth === 1) commas.push(k);
      else if (r[k] === "}") {
        depth -= 1;
        if (depth > 0) continue;
        if (commas.length) {
          const items = [];
          let from = open + 1;
          for (const c of commas) {
            items.push(r.slice(from, c));
            from = c + 1;
          }
          items.push(r.slice(from, k));
          return { open, close: k, items };
        }
        const seq = braceSequence(r.slice(open + 1, k));
        if (seq) return { open, close: k, items: seq };
        break;
      }
    }
  }
  return null;
}

/** `{1..5}`, `{a..e}`, with an optional step (`{1..9..2}`): the words of a sequence. */
function braceSequence(body) {
  const m = /^(-?\d+)\.\.(-?\d+)(?:\.\.(-?\d+))?$/.exec(body) ?? /^([A-Za-z])\.\.([A-Za-z])(?:\.\.(-?\d+))?$/.exec(body);
  if (!m) return null;
  const numeric = /^-?\d/.test(m[1]);
  const a = numeric ? Number(m[1]) : m[1].charCodeAt(0);
  const b = numeric ? Number(m[2]) : m[2].charCodeAt(0);
  const step = Math.abs(Number(m[3] ?? 1)) || 1;
  const out = [];
  for (let x = a; a <= b ? x <= b : x >= b; x += a <= b ? step : -step) {
    out.push(numeric ? String(x) : String.fromCharCode(x));
    if (out.length > BRACE_LIMIT) return null;
  }
  return out;
}

/** The words of a segment, each as typed (`raw`) and as the command receives it (`value`:
 *  quotes and escapes removed). */
function words(seg) {
  const out = [];
  let i = 0;
  while (i < seg.length) {
    while (i < seg.length && /\s/.test(seg[i])) i += 1;
    if (i >= seg.length) break;
    let raw = "";
    let value = "";
    while (i < seg.length && !/\s/.test(seg[i])) {
      const c = seg[i];
      if (c === "'") {
        const close = seg.indexOf("'", i + 1);
        const stop = close < 0 ? seg.length : close;
        value += seg.slice(i + 1, stop);
        raw += seg.slice(i, stop + 1);
        i = stop + 1;
      } else if (c === '"') {
        let j = i + 1;
        while (j < seg.length && seg[j] !== '"') j += seg[j] === "\\" ? 2 : 1;
        value += seg.slice(i + 1, Math.min(j, seg.length)).replace(/\\([$`"\\])/g, "$1");
        raw += seg.slice(i, j + 1);
        i = j + 1;
      } else if (c === "$" && seg[i + 1] === "'") {
        // An ANSI-C string, `$'...'`: its escapes are read as the shell reads them.
        let j = i + 2;
        while (j < seg.length && seg[j] !== "'") j += seg[j] === "\\" ? 2 : 1;
        value += ansiC(seg.slice(i + 2, Math.min(j, seg.length)));
        raw += seg.slice(i, j + 1);
        i = j + 1;
      } else if (c === "$" && seg[i + 1] === '"') {
        // A localised string, `$"..."`: the double-quoted string it is.
        raw += c;
        i += 1;
      } else if (c === "\\") {
        value += seg[i + 1] ?? "";
        raw += seg.slice(i, i + 2);
        i += 2;
      } else {
        value += c;
        raw += c;
        i += 1;
      }
    }
    out.push({ raw, value });
  }
  return out;
}

// A redirection as typed: `> out`, `2>&1`, `&> log`, `< in`, a heredoc operator with its
// delimiter, a here-string with its word. Alone, its target is the next word.
const REDIRECTION = /^(?:\d*|&)(?:<<<|<<-?|<>|>>|>\||>&|<&|>|<)/;

function redirection(raw) {
  const m = REDIRECTION.exec(raw);
  return m ? { alone: m[0].length === raw.length } : null;
}

/** The words that are arguments, redirections and their targets left out. */
function operandsOf(list) {
  const out = [];
  for (let w = 0; w < list.length; w += 1) {
    const r = redirection(list[w].raw);
    if (r) {
      if (r.alone) w += 1;
      continue;
    }
    out.push(list[w]);
  }
  return out;
}

/** `\n` and `\t` as `echo -e` and `printf` would print them. Read that way whatever the
 *  flags: judging a script as more lines than it has can only ask more, never less. */
function escapesOf(text) {
  return text.replace(/\\n/g, "\n").replace(/\\t/g, "\t");
}

/** What segment `k` prints, when the command line says it: `echo` or `printf` of literal
 *  words, `cat` of its heredoc or here-string, and what `cat` or `tee` pass through from
 *  the segment piped into them. null when it cannot be read from the command line (a
 *  file, a program, the network): nothing can be judged then. */
function producedBy(parts, k, depth = 0) {
  const part = parts[k];
  if (!part || depth > 8) return null;
  const list = words(normalise(part.text).seg);
  const head = list[0]?.value;
  const args = operandsOf(list.slice(1)).map((w) => w.value);
  if (head === "echo") {
    while (args.length && /^-[neE]+$/.test(args[0])) args.shift();
    return escapesOf(args.join(" "));
  }
  if (head === "printf") {
    if (args[0] === "--") args.shift();
    // Everything it could print, the format and its arguments alike.
    return args.map(escapesOf).join("\n");
  }
  const passesInput = (head === "cat" && args.every((a) => a === "-")) || head === "tee";
  if (!passesInput) return null;
  if (part.stdin.length) return part.stdin.join("\n");
  return part.piped ? producedBy(parts, k - 1, depth + 1) : null;
}

/** What a command line prints (the content of a `<(...)`): the output of the last segment
 *  of each of its pipelines, when every one of them can be read. */
function outputOf(commandLine) {
  const parts = readCommandLine(commandLine);
  const printed = [];
  for (let k = 0; k < parts.length; k += 1) {
    if (parts[k + 1]?.piped) continue;
    const out = producedBy(parts, k);
    if (out === null) return null;
    printed.push(out);
  }
  return printed.length ? printed.join("\n") : null;
}

const SHELLS = /^(?:sh|bash|zsh|dash|ksh|mksh|fish)$/;
const SOURCING = /^(?:source|\.)$/;
const FROM_STDIN = /^(?:-|\/dev\/stdin|\/dev\/fd\/0|\/proc\/self\/fd\/0)$/;

/** The scripts a shell segment runs from elsewhere than a `-c` string: its standard input
 *  (a heredoc, a here-string, what a pipe brings) or the `<(...)` given as its script
 *  file; `source` and `.` likewise. Returns the scripts that can be read, [] when none can
 *  (a script file, a program's output), and null when the segment is no such command. */
function scriptsOf(parts, k, seg) {
  const list = words(seg);
  const head = list[0]?.value ?? "";
  const shell = SHELLS.test(head);
  if (!shell && !SOURCING.test(head)) return null;
  let readsStdin = false;
  let script = null;
  const rest = list.slice(1);
  for (let w = 0; w < rest.length; w += 1) {
    const r = redirection(rest[w].raw);
    if (r) {
      if (r.alone) w += 1;
      continue;
    }
    const v = rest[w].value;
    if (shell && /^[-+][A-Za-z]/.test(v)) {
      if (/^-[A-Za-z]*c/.test(v)) return null; // a -c string: read by the rule above
      if (/^-[A-Za-z]*s/.test(v)) readsStdin = true;
      if (/^[-+][oO]$/.test(v)) w += 1; // `-o pipefail`
      continue;
    }
    if (shell && v.startsWith("--")) {
      if (/^--(?:rcfile|init-file)$/.test(v)) w += 1;
      continue;
    }
    script = v;
    break;
  }
  const part = parts[k];
  const fromInput = () => {
    if (part.stdin.length) return part.stdin;
    const piped = part.piped ? producedBy(parts, k - 1) : null;
    return piped === null ? [] : [piped];
  };
  if (script === null && part.procIn.length) {
    const printed = outputOf(part.procIn[0]);
    return printed === null ? [] : [printed];
  }
  if (script === null) return shell ? fromInput() : [];
  if (FROM_STDIN.test(script) || readsStdin) return fromInput();
  return [];
}

/** The command lines `find` runs through `-exec`, `-execdir`, `-ok` or `-okdir`: the words
 *  after the action, up to its `;` or `+`, as written (`{}` stays: what it names cannot be read
 *  from the command line). `find . -exec git push \;` is a push (3.3.1). */
function findCommands(seg) {
  const list = words(seg);
  const out = [];
  for (let w = 1; w < list.length; w += 1) {
    if (!/^-(?:exec|execdir|ok|okdir)$/.test(list[w].value)) continue;
    const parts = [];
    let k = w + 1;
    for (; k < list.length && list[k].value !== ";" && list[k].value !== "+"; k += 1) parts.push(list[k].raw);
    if (parts.length) out.push(parts.join(" "));
    w = k;
  }
  return out;
}

/** The command lines `xargs` would run: the command after its options, with what the
 *  segment piped into it prints when the command line says it (`producedBy`), put in place
 *  of the replacement string (`-I{}`, `-i`, `--replace`) or appended as arguments. Without
 *  a readable input, the command as written: `xargs git push` is still a push. */
function xargsCommands(parts, k, seg) {
  const list = words(seg);
  let replace = null;
  let bsdJ = false;
  let fromFile = false;
  let nul = false;
  let w = 1;
  for (; w < list.length; w += 1) {
    const v = list[w].value;
    if (v === "--") {
      w += 1;
      break;
    }
    if (!v.startsWith("-") || v === "-") break;
    // GNU's options, and BSD's (macOS): -J replaces like -I, -R and -S take a value. Unknown to
    // the reader, a value would become the command (3.3.1).
    if (/^-[IEdnLPsaJRS]$/.test(v) || /^--(?:max-args|max-lines|max-procs|max-chars|delimiter|arg-file|eof|process-slot-var)$/.test(v)) {
      if (v === "-I" || v === "-J") replace = list[w + 1]?.value ?? null;
      if (v === "-J") bsdJ = true;
      if (v === "-a" || v === "--arg-file") fromFile = true;
      w += 1;
      continue;
    }
    if (v.startsWith("-I") || v.startsWith("-J")) replace = v.slice(2);
    if (v.startsWith("-J")) bsdJ = true;
    else if (/^-i/.test(v)) replace = v.slice(2) || "{}";
    else if (/^--replace(?:=|$)/.test(v)) replace = v.includes("=") ? v.slice(v.indexOf("=") + 1) : "{}";
    else if (/^(?:-a.|--arg-file=)/.test(v)) fromFile = true;
    if (v === "-0" || v === "--null" || /^-[^-]*0/.test(v)) nul = true;
  }
  const command = list
    .slice(w)
    .map((x) => x.raw)
    .join(" ");
  if (!command) return [];
  const part = parts[k];
  let input = null;
  if (!fromFile) {
    if (part.stdin.length) input = part.stdin.join("\n");
    else if (part.piped) input = producedBy(parts, k - 1);
  }
  if (input === null) return [command];
  if (replace) {
    const quote = (s) => `'${s.replace(/'/g, "'\\''")}'`;
    const items = (nul ? input.split("\0") : input.split("\n").map((l) => l.trim())).filter(Boolean);
    const withWord = (sub, item) =>
      list
        .slice(w)
        .map((x) => (x.value === replace ? sub : x.raw.split(replace).join(item)))
        .join(" ");
    if (bsdJ) {
      // BSD -J: the input's ARGUMENTS take the replacement's place (its words, or each item of
      // -0 as one argument): `echo push origin main | xargs -J % git %` is `git push origin main`.
      const args = nul ? items.map(quote).join(" ") : input.split(/\s+/).filter(Boolean).join(" ");
      return [withWord(args, args)];
    }
    // -I, -i, --replace: each line becomes ONE argument where the replacement is a whole word
    // (`xargs -0 -I % bash -c %` hands the whole line to `-c`). Judged under both readings, as
    // that one argument and as its words: the worse verdict wins, a question too many costs less
    // than a push let through.
    const lines = items.flatMap((item) => [withWord(quote(item), item), withWord(item, item)]);
    return lines.length ? lines : [command];
  }
  const args = input.split(/\s+/).filter(Boolean).join(" ");
  return [args ? `${command} ${args}` : command];
}

/** `git add` given a pathspec that means the whole tree: `.`, `*`, or the top magic with
 *  nothing after it (`:/`, `':(top)'`), which from a subfolder stages MORE than the refused
 *  `.` does (3.2.4); or nothing but exclusions (`':!secret'`), which stage
 *  everything else. */
function sweepingPathspecs(seg) {
  if (!/^git\s+add\b/.test(seg)) return false;
  const specs = [];
  let options = true;
  for (const w of operandsOf(words(seg).slice(2))) {
    if (options && w.value === "--") {
      options = false;
      continue;
    }
    if (options && w.value.startsWith("-")) continue;
    specs.push(w.value);
  }
  if (!specs.length) return false;
  const kinds = specs.map(pathspecKind);
  return kinds.includes("whole") || kinds.every((kind) => kind === "exclude");
}

/** "whole", "exclude" or "part", from git's pathspec magic: the short form (`:/`, `:!x`,
 *  `:^x`) and the long one (`:(top,glob)x`). */
function pathspecKind(spec) {
  let rest = spec;
  let top = false;
  let exclude = false;
  const long = /^:\(([^)]*)\)/.exec(rest);
  if (long) {
    const magic = long[1].split(",").map((x) => x.trim().toLowerCase());
    top = magic.includes("top");
    exclude = magic.includes("exclude");
    rest = rest.slice(long[0].length);
  } else if (rest.startsWith(":")) {
    let j = 1;
    for (; j < rest.length && "/!^".includes(rest[j]); j += 1) {
      if (rest[j] === "/") top = true;
      else exclude = true;
    }
    if (rest[j] === ":") j += 1;
    rest = rest.slice(j);
  }
  if (exclude) return "exclude";
  const everything = top ? ["", ".", "./", "*", "./*"] : [".", "./", "*", "./*"];
  return everything.includes(rest) ? "whole" : "part";
}

// ── A word, as the shell hands it over ──────────────────────────────────────
// The rules name a command's words (`git push`, `git add -A`, `git reset --hard`) and read them in
// the segment's text. A word the shell hands over unchanged but that is not typed bare walked
// past every one of them: `git "push"`, `git add '-A'`, `git add \-A`, `git pu"sh"`,
// `git $'push'` (found while rewriting the rules, 3.3.10; they had read text since their first version).
// So before any rule runs, a word whose value is plain (the letters, digits and punctuation of a
// command, an option, a path or a ref) is written as its value. A word that carries a blank, a
// quote, a `$` or a glob stays as typed: it is a value, or something the shell will expand, and
// the rules that read values (a commit message, a SQL statement, a payload) still find it quoted.
const PLAIN_WORD = /^[A-Za-z0-9_@%+=:,.\/~^-]+$/;

/** A segment with each plain word written as the command receives it. */
function plainWords(seg) {
  const list = words(seg);
  const dressed = (w) => w.raw !== w.value && PLAIN_WORD.test(w.value);
  return list.some(dressed) ? list.map((w) => (dressed(w) ? w.value : w.raw)).join(" ") : seg;
}

/** What an ANSI-C string (`$'...'`) holds once the shell has read its escapes: `$'\x70ush'` is
 *  `push`. */
function ansiC(body) {
  const simple = { a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };
  return body.replace(/\\(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8})|([0-7]{1,3})|c([\s\S])|([\s\S]))/g, (whole, hex, u4, u8, octal, control, one) => {
    if (hex ?? u4 ?? u8) return String.fromCodePoint(Math.min(parseInt(hex ?? u4 ?? u8, 16), 0x10ffff));
    if (octal) return String.fromCharCode(parseInt(octal, 8) & 0xff);
    if (control) return String.fromCharCode(control.toUpperCase().charCodeAt(0) ^ 0x40);
    return simple[one] ?? one;
  });
}

// ── An option, as git reads it ──────────────────────────────────────────────
// Git takes a long option by any unambiguous prefix (`--al` is `--all`, `--har` is `--hard`,
// `--forc` is `--force`), and an option wherever it stands among the arguments
// (`git reset HEAD~1 --hard`, `git commit -m x -a`, `git clean . -f`). The rules read `--all`,
// `--hard`, `--force` in full, and right after the subcommand: each of the forms above staged
// everything, discarded work or deleted files with no refusal and no question (same finding).

/** The arguments of `git <subcommand>` that can be options: what follows the subcommand, up to
 *  a `--`. Null when the segment is not that subcommand. */
function gitOptions(seg, subcommand) {
  if (!new RegExp(`^git\\s+${subcommand}(?:\\s|$)`).test(seg)) return null;
  const args = operandsOf(words(seg))
    .slice(2)
    .map((w) => w.value);
  const end = args.indexOf("--");
  return end < 0 ? args : args.slice(0, end);
}

/** `git add` told to stage everything by an option: `-A`, `-u`, a cluster that carries one of
 *  them, `--all`, `--update`, or a prefix git takes for one of those. */
const addSweeps = (seg) => (gitOptions(seg, "add") ?? []).some((w) => /^-[a-zA-Z]*[Au][a-zA-Z]*$/.test(w) || /^--(?:a(?:ll?)?|u(?:p(?:d(?:a(?:te?)?)?)?)?)$/.test(w));

/** The options of `git commit` that take their value in the next word. */
const COMMIT_VALUED = ["--message", "--file", "--reuse-message", "--reedit-message", "--fixup", "--squash", "--author", "--date", "--template", "--cleanup", "--trailer", "--pathspec-from-file"];

/** `git commit` told to stage every tracked change on its way (`-a`, `--all`), as git reads it:
 *  among its options, in a cluster before any letter that takes a value (`-am` is `-a -m`, `-ma`
 *  is the message "a"), and never the value of the option before it (`-m -a` is a commit whose
 *  message is "-a"). */
function commitSweeps(seg) {
  const options = gitOptions(seg, "commit");
  if (!options) return false;
  for (let i = 0; i < options.length; i += 1) {
    const w = options[i];
    if (w === "--all") return true;
    if (w.startsWith("--")) {
      // A long option that takes a value takes the next word, unless it carries it after `=`.
      if (!w.includes("=") && w.length > 3 && COMMIT_VALUED.some((o) => o.startsWith(w))) i += 1;
    } else if (/^-[a-zA-Z]/.test(w)) {
      for (let k = 1; k < w.length; k += 1) {
        if (w[k] === "a") return true;
        // `-S` and `-u` take their value attached; the others take the rest of the word, or
        // the next word when nothing follows the letter.
        if ("Su".includes(w[k])) break;
        if ("mFCct".includes(w[k])) {
          if (k === w.length - 1) i += 1;
          break;
        }
      }
    }
  }
  return false;
}

/** `git reset` told to discard the working tree: `--hard`, `--merge`, or a prefix git takes. */
const resetDiscards = (seg) => (gitOptions(seg, "reset") ?? []).some((w) => /^--(?:h(?:a(?:rd?)?)?|me(?:r(?:ge?)?)?)$/.test(w));

/** `git clean` told to delete: `-f`, a cluster that carries it, `--force` or a prefix of it. */
const cleanForces = (seg) => (gitOptions(seg, "clean") ?? []).some((w) => /^-[a-zA-Z]*f[a-zA-Z]*$/.test(w) || /^--f(?:o(?:r(?:ce?)?)?)?$/.test(w));

/** `git checkout` or `git restore` given a pathspec that means the whole tree (`.`, `*`, `:/`):
 *  every uncommitted change of the tree goes, whatever comes before it (`git checkout HEAD -- .`,
 *  `git restore -SW .`). */
function restoresWholeTree(seg) {
  if (!/^git\s+(?:checkout|restore)(?:\s|$)/.test(seg)) return false;
  return operandsOf(words(seg))
    .slice(2)
    .some((w) => !w.value.startsWith("-") && pathspecKind(w.value) === "whole");
}


// ── A flag that spares a question ───────────────────────────────────────────
// A dry-run push publishes nothing, a blank run of the clock changes nothing, a preview deploy
// is not production: those pass. But only when the command READS the flag as that flag. Looked
// for in the segment's text, it was found where the command does not read it: inside a quoted
// value (`--url "x --dry-run y"`), as part of another word (`main:x--dry-run` is a branch),
// taken as the value of the option before it (`git push --repo --dry-run origin main` pushes),
// or switched off further on (`git push --dry-run --no-dry-run` pushes too). Each spared the
// question for a real run (found while rewriting the rules, 3.3.10; the push rule had read its flag that way
// since its first version). So a flag counts as a word of its own, as the command receives it,
// where the command's own reading of its options makes it that flag, and never in a segment
// that carries a substitution: the scanner takes what a substitution runs out of the text, and
// `--dry-run$(echo x)` would be left reading `--dry-run`.

/** The words a command receives, redirections and their targets left out; `unread` when one of
 *  them is not on the command line (a variable): it could be anything, the option that takes
 *  the flag as its value included. */
function argumentsOf(seg) {
  const list = operandsOf(words(seg));
  return { args: list.map((w) => w.value), unread: list.some((w) => /[$`]/.test(w.raw.replace(/'[^']*'/g, ""))) };
}

/** Whether a segment carries `flag` as a word of its own. Enough for the plugin's own scripts:
 *  they refuse a flag given as another flag's value, and a flag written with `=`. */
const carries = (seg, flag) => operandsOf(words(seg)).some((w) => w.value === flag);

/** The options of `git push` that take no value: `--dry-run` right after one of them is still
 *  an option. After any other option (`-o`, `--repo`, `--receive-pack`, `--exec`, an
 *  abbreviation of one of them) it may be that option's value, and it is not counted. */
const PUSH_VALUELESS = new Set(["--all", "--atomic", "--branches", "--delete", "--dry-run", "--follow-tags", "--force", "--force-if-includes", "--force-with-lease", "--mirror", "--porcelain", "--progress", "--prune", "--quiet", "--set-upstream", "--tags", "--thin", "--verbose", "-4", "-6", "-d", "-f", "-n", "-q", "-u", "-v"]);

/** Whether a `git push` is a dry run as git reads it: `--dry-run` among its options, a word of
 *  its own, not the value of the option before it, and never switched off (git reads the last
 *  of `--dry-run` and `--no-dry-run`, and takes either by any unambiguous prefix). */
function pushIsDryRun(seg) {
  const { args, unread } = argumentsOf(seg);
  if (unread) return false;
  const rest = args.slice(args.indexOf("push") + 1);
  const end = rest.indexOf("--");
  const options = end < 0 ? rest : rest.slice(0, end);
  if (options.some((w) => /^--no-d/.test(w))) return false;
  return options.some((w, i) => w === "--dry-run" && (i === 0 || !options[i - 1].startsWith("-") || options[i - 1].includes("=") || PUSH_VALUELESS.has(options[i - 1])));
}

/** The options of `git config` that take no value. */
const CONFIG_VALUELESS = new Set(["--local", "--global", "--system", "--worktree", "--bool", "--int", "--bool-or-int", "--path", "--expiry-date", "--no-type", "--null", "-z", "--name-only", "--show-origin", "--show-scope", "--show-names", "--includes", "--no-includes", "--fixed-value", "--all", "--regexp"]);

/** Whether a `git config` segment only reads or removes the key found at `key`, as git reads
 *  it. A subcommand (`get`, `unset`, `list`) is the first word after `config`; an option
 *  (`--get`, `--unset`, `--list`...) is a word of its own before the key that is not the value of
 *  the option before it: `git config --comment --unset hypervibe.hooks true` SETS the key, with
 *  "--unset" as its comment. */
function configOnlyReads(seg, key) {
  const before = operandsOf(words(seg.slice(0, key.index))).map((w) => w.value);
  const options = before.slice(before.indexOf("config") + 1);
  if (/^(?:get|unset|list)$/.test(options[0] ?? "")) return true;
  return options.some((w, i) => /^--(?:get(?:-all|-regexp)?|unset(?:-all)?|list)$/.test(w) && (i === 0 || !options[i - 1].startsWith("-") || options[i - 1].includes("=") || CONFIG_VALUELESS.has(options[i - 1])));
}

/** Whether a host facade's `deploy` goes to a preview, as the facade reads it: `--environment`
 *  once, with `preview` as the word after it. */
function deploysToPreview(seg) {
  const args = operandsOf(words(seg)).map((w) => w.value);
  const at = args.indexOf("--environment");
  return at >= 0 && args[at + 1] === "preview" && args.indexOf("--environment", at + 1) < 0;
}

/** Whether a wrangler command is a dry run as wrangler reads it: `--dry-run` once, a word of its
 *  own before any `--`, with no value after it (`--dry-run false`), and no other spelling around
 *  that switches it off (`--no-dry-run`, `--dry-run=false`, `--dryRun=false`). */
function wranglerIsDryRun(seg) {
  const { args, unread } = argumentsOf(seg);
  if (unread) return false;
  const end = args.indexOf("--");
  const options = end < 0 ? args : args.slice(0, end);
  const about = options.filter((w) => /dry-?run/i.test(w));
  if (about.length !== 1 || about[0] !== "--dry-run") return false;
  return !/^(?:true|false|0|1|yes|no|on|off)$/i.test(options[options.indexOf("--dry-run") + 1] ?? "");
}

/** The verbs of the clock facade (scripts/clock/clock.mjs) that change the clock: each deploys it
 *  or writes one of its secrets (rule 9). The ones in CLOCK_DRY_RUN read --dry-run. */
export const CLOCK_DRY_RUN = new Set(["setup", "update", "register", "retarget", "migrate", "watch-setup", "retire"]);
export const CLOCK_CHANGES = new Set([...CLOCK_DRY_RUN, "unregister", "remove", "pause", "resume", "put-secret", "remove-secret", "refresh-secrets", "renew-keys", "watch-notify"]);

/** The gestures of the forge's facade that ask (rule 9 ter): what publishes or sends code (merge,
 *  rerun, push), takes an access or a person away (remove, remove-member, member-role), deletes or
 *  moves (delete-branch, delete-secret, archive, transfer). The README's table names each one, and a
 *  verb added here asks even without a message of its own. */
export const FORGE_CHANGES = new Set(["merge", "rerun", "push", "remove", "remove-member", "member-role", "delete-branch", "delete-secret", "archive", "delete-repository", "transfer", "set-git-sign-in"]);
/** The verbs of the database facade that ask (a database or a copy destroyed with its data, a database
 *  taken out of service, an access in service cut, a password renewed: a brief outage).
 *  `restore-backup --copy` and `restore-export --from` ask too. Exported, as FORGE_CHANGES (R7). */
export const DB_ASKS = new Set(["destroy", "archive", "delete-copy", "remove-access", "remove-backup-access", "renew-password"]);
/** The verbs of the host facade that ask whatever follows them; `deploy` (unless to a preview),
 *  `vars remove`, `domain detach` and `always-on --on` ask too. */
export const HOST_ASKS = new Set(["destroy", "suspend", "delete-preview", "disconnect"]);
/** The verbs of the storage facade that ask: a bucket destroyed, an access to it in service cut. */
export const STORAGE_ASKS = new Set(["destroy", "remove-access", "revoke"]);
export const OWN_MODULE_ASKS = new Set(["approve", "remove"]);
/** The list of what the person approved, and the setting that makes the harness read another folder
 *  than the person's own: two ways around the question `approve` asks. */
const APPROVALS_FILE = /(?:^|[\\/])modules[\\/]+approved\.json/;
/** Where ask-in-chat.mjs notes the questions put in the conversation, on an assistant that opens no
 *  confirmation: written by hand, it would answer in the person's place. */
const QUESTIONS_FILE = /(?:^|[\\/])guard[\\/]+asked\.json/;
const PLAIN_READ = /^(?:cat|head|tail|less|more|ls|dir|stat|wc|grep|rg|jq|diff|type|Get-Content|gc|Get-Item|Test-Path)\b[^>]*$/i;
const HOME_SETTING = "HYPERVIBE_STACK_HOME";
/** Every verb of these facades, and of the AI keys', the clock's and the forge's, classed: what asks
 *  (an example of its words) and what passes. test-guard-coverage.mjs replays each example under the
 *  three forms the skills write (the facade's path, the plugin's path quoted, a variable the line
 *  sets), checks that every verb each facade answers is classed here and that a verb the command line
 *  does not show asks; test-hooks.mjs replays them in OpenCode's table, where the harness carries one,
 *  `variable` being the name the skills give the facade's path (`DB=".../db.mjs"`, then
 *  `node "$DB" ...`). R7: these facades had no declaration, and a verb added to one of them that
 *  destroys passed without anything failing. The facades of the zone, the registrar and the sending
 *  declare theirs in their contract (FACADE_GESTURES). */
export const GUARDED_FACADES = {
  db: {
    facade: "db.mjs",
    variable: "DB",
    asks: [
      "destroy site --confirm site", "archive site", "delete-copy site --copy c1", "remove-access site --access a1",
      "remove-backup-access site --confirm site", "renew-password site", "restore-backup site --copy bk-site-2026-10-03.pg_dump",
      "restore-export site --from exports/site-2026-10-03.sql.gz",
    ],
    passes: [
      "requirements", "status", "residencies", "limits", "driver", "wire-client", "rules", "list", "find site", "scope",
      "create site", "expiry site", "record site", "deliver site", "check site", "copies site", "copy site --name essai",
      "inventory site", "access site", "backup-target site", "export-status site", "export-setup site", "export-run site",
      "quotas", "subprocessor", "restore-backup site", "restore-export site", "restore-export site --from exports/site.sql.gz --dry-run",
    ],
  },
  host: {
    facade: "host.mjs",
    variable: "HOST",
    asks: [
      "deploy", "deploy --site site", "suspend --site site --confirm site", "destroy --site site --confirm site",
      "delete-preview --site site --preview p1", "vars remove NOM", "domain detach www.example.fr", "disconnect --site site",
      "always-on --on",
    ],
    passes: [
      "status", "requirements", "regions", "limits", "runtime", "rules", "scope", "sites", "find site", "create site", "record", "link",
      "vars list", "vars set", "deploy --environment preview", "wait --id d1", "address", "dashboard", "owns site", "retarget",
      "connect --repo acme/site", "repository-app", "repository-links", "previews", "ai-crawlers", "domain attach www.example.fr", "domain status www.example.fr",
      "always-on --off", "inventory", "subprocessor",
    ],
  },
  storage: {
    facade: "storage.mjs",
    variable: "STORAGE",
    asks: ["destroy seau", "remove-access site", "revoke seau --principal p1"],
    passes: [
      "status", "residencies", "list", "create seau", "env", "settings", "env-names", "public seau", "cors seau", "credentials",
      "check seau", "grant seau --principal p1", "access site", "inventory", "snapshot", "quotas", "rules", "subprocessor",
    ],
  },
  // The AI capability's facade (22/11/2026). The key script it launches for the default provider,
  // ai-setup.mjs, keeps its own rule below (`revoquer` asks): the organisation's harnesses class it.
  ai: {
    facade: "ai.mjs",
    variable: "AI",
    asks: ["revoke --id h1", "revoke --id h1 --provider p1", "remove --confirm site"],
    passes: [
      "providers", "which", "requirements", "status", "quotas", "rules", "models --tier eco", "estimate --profile chat --per-day 50 --tier eco",
      "endpoint", "prices --models m1", "brick --out src/server/ai.ts", "create-key --name site --cap 10", "keys", "inventory", "subprocessor --apply",
    ],
  },
  clock: {
    facade: "clock.mjs",
    variable: "CLOCK",
    asks: [
      "setup", "update", "register --project site --task t1", "retarget", "migrate", "watch-setup", "unregister --project site --task t1",
      "remove --project site --confirm site", "pause --project site", "resume --project site", "put-secret --project site --name NOM",
      "remove-secret --project site --name NOM", "refresh-secrets", "renew-keys", "watch-notify --to equipe@example.fr", "retire --former p1",
    ],
    passes: [
      "status", "requirements", "limits", "rules", "slots", "jobs --project site", "trigger --project site --task t1", "local",
      "last-runs", "watch-status", "watch-run", "logs", "inventory", "snapshot", "subprocessor", "setup --dry-run",
      "update --dry-run", "register --project site --task t1 --dry-run", "retarget --dry-run", "migrate --dry-run",
      "watch-setup --dry-run", "retire --former p1 --dry-run",
    ],
  },
  forge: {
    facade: "forge.mjs",
    variable: "FORGE",
    asks: [
      "merge --request 3", "rerun --run 9", "push", "remove bob", "remove-member bob", "member-role bob --role maintainer",
      "delete-branch feat/x", "delete-secret NOM", "archive", "delete-repository acme/site --confirm site", "transfer --to acme", "set-git-sign-in",
    ],
    passes: [
      "status", "requirements", "tool", "home", "limits", "quotas", "repository", "collaborators", "invite bob", "secrets",
      "snapshot", "branch", "merge-request", "repositories", "clone acme/site", "merge-requests", "create-branch feat/x",
      "members", "invite-member bob", "may-publish", "deployment", "wait-run --run 9", "set-secret NOM",
      "git-sign-in",
    ],
  },
  // The person's own modules (25/12/2026): their yes to code that runs with their rights.
  stack: {
    facade: "own-modules.mjs",
    asks: ["approve email mon-service --digest 0123456789ab", "remove email mon-service"],
    passes: ["list", "copy email brevo mon-service", "check email mon-service", "use email mon-service --machine", "review"],
  },
};

/** How a runtime reads the words before the script it runs. Until 14/12/2026 the script was taken
 *  to be the first word after the runtime's options, each option one word: the VALUE of an option
 *  that takes one (`node -r ./x.cjs scripts/clock/clock.mjs remove`, `--import`, `--env-file .env`,
 *  `--loader`) was read as the script, and every rule on a facade walked past the real one (review
 *  of the harnesses, 14/12/2026). Per runtime: `values`, the options whose value may be the next
 *  word; `preloads`, those whose value is code that runs in the same process, with the script's
 *  arguments (`node --import scripts/clock/clock.mjs ./x.mjs remove` runs the clock's removal);
 *  `evals`, those whose value is code, the words after it then being its arguments, read here as a
 *  script would be (`node -e "import(process.argv.slice(1)[0])" scripts/clock/clock.mjs remove`); `flags`,
 *  options known to take no value; `subcommands`, the words the script follows (`bun run`, `deno
 *  run`, `tsx watch`, `node inspect`), and `evalSubcommands`, those code follows (`deno eval`). An
 *  option in none of these lists is read both ways, taking the next word and not: what the guard
 *  cannot settle is judged under every reading, never guessed. */
const NODE_PRELOADS = ["-r", "--require", "--import", "--loader", "--experimental-loader"];
const NODE_EVALS = ["-e", "--eval", "-p", "--print", "-pe"];
const NODE_VALUES = [
  "-C", "--conditions", "--env-file", "--env-file-if-exists", "--input-type", "--inspect-port", "--debug-port",
  "--title", "--redirect-warnings", "--unhandled-rejections", "--icu-data-dir", "--openssl-config",
  "--tls-cipher-list", "--tls-keylog", "--diagnostic-dir", "--heapsnapshot-signal", "--heapsnapshot-near-heap-limit",
  "--cpu-prof-dir", "--cpu-prof-name", "--cpu-prof-interval", "--heap-prof-dir", "--heap-prof-name",
  "--heap-prof-interval", "--report-dir", "--report-directory", "--report-filename", "--report-signal",
  "--policy-integrity", "--experimental-policy", "--dns-result-order", "--disable-proto", "--disable-warning",
  "--max-http-header-size", "--secure-heap", "--secure-heap-min", "--trace-event-categories",
  "--trace-event-file-pattern", "--watch-path", "--test-reporter", "--test-reporter-destination",
  "--test-name-pattern", "--test-skip-pattern", "--test-concurrency", "--test-timeout", "--test-shard",
  "--localstorage-file", "--experimental-sea-config", "--snapshot-blob", "--run", "--allow-fs-read",
  "--allow-fs-write", "--experimental-default-type", "--experimental-config-file",
];
const NODE_FLAGS = [
  "-c", "--check", "-i", "--interactive", "-v", "--version", "-h", "--help", "--inspect", "--inspect-brk",
  "--inspect-wait", "--watch", "--watch-preserve-output", "--test", "--test-only", "--enable-source-maps",
  "--expose-gc", "--trace-warnings", "--trace-deprecation", "--trace-uncaught", "--trace-exit",
  "--throw-deprecation", "--pending-deprecation", "--abort-on-uncaught-exception", "--preserve-symlinks",
  "--preserve-symlinks-main", "--frozen-intrinsics", "--zero-fill-buffers", "--permission",
  "--experimental-permission", "--experimental-vm-modules", "--experimental-strip-types",
  "--experimental-transform-types", "--experimental-detect-module", "--experimental-require-module",
  "--experimental-test-coverage", "--experimental-wasm-modules", "--experimental-websocket",
  "--experimental-sqlite", "--prof", "--cpu-prof", "--heap-prof", "--report-on-signal",
  "--report-uncaught-exception", "--report-on-fatalerror", "--report-compact", "--use-openssl-ca",
  "--use-bundled-ca", "--insecure-http-parser", "--v8-options",
];
const RUNTIME_OPTIONS = {
  node: { preloads: NODE_PRELOADS, evals: NODE_EVALS, values: NODE_VALUES, flags: NODE_FLAGS, subcommands: ["inspect"] },
  tsx: {
    preloads: NODE_PRELOADS,
    evals: NODE_EVALS,
    values: [...NODE_VALUES, "--tsconfig", "--ignore", "--include", "--exclude"],
    flags: [...NODE_FLAGS, "--no-cache"],
    subcommands: ["watch"],
  },
  bun: {
    preloads: ["-r", "--preload", "--require", "--import"],
    evals: ["-e", "--eval", "-p", "--print"],
    values: [
      "--cwd", "-c", "--config", "--env-file", "--tsconfig-override", "-d", "--define", "-l", "--loader",
      "--conditions", "--main-fields", "--extension-order", "--port", "--shell", "-F", "--filter", "--elide-lines",
      "--console-depth", "--title", "--unhandled-rejections",
    ],
    flags: ["--watch", "--hot", "--no-clear-screen", "--smol", "--bun", "-b", "--silent", "--if-present", "-v", "--version", "-h", "--help"],
    subcommands: ["run"],
  },
  deno: {
    preloads: ["--preload", "--require"],
    evals: [],
    values: ["-c", "--config", "--import-map", "--cert", "--location", "--seed", "--ext", "-L", "--log-level"],
    flags: ["-A", "--allow-all", "-q", "--quiet", "--no-check", "--watch", "--no-prompt", "--no-remote", "--no-npm", "--cached-only", "--frozen", "--no-lock", "--no-config"],
    subcommands: ["run", "serve", "test", "bench"],
    evalSubcommands: ["eval"],
  },
};
/** How many readings of one runtime's command line are judged: past it, the first ones. */
const LAUNCH_READINGS = 16;

/** A script's path as the guard compares it: slashes one way, `.` and `x/..` folded, in lower case
 *  (Windows finds `scripts/clock/./Clock.mjs` where it finds `scripts/clock/clock.mjs`). A path the
 *  command line does not show (a variable, a substitution) is kept as typed. */
function scriptPath(value) {
  if (/[$`]/.test(value)) return value;
  const out = [];
  for (const part of value.replace(/\\/g, "/").split("/")) {
    if (part === "." || (part === "" && out.length)) continue;
    if (part === ".." && out.length && out[out.length - 1] !== ".." && out[out.length - 1] !== "") {
      out.pop();
      continue;
    }
    out.push(part);
  }
  return out.join("/").toLowerCase();
}

/** The scripts a runtime runs in a segment, read as the runtime reads its options (RUNTIME_OPTIONS),
 *  or null when the segment is not a runtime: { runtime, plain, readings: [{ path, base, rest, line }] }.
 *  The first reading is the script the options leave (or, after an eval, the first word its code is
 *  given); then each code a preload runs, with the script's arguments; then the readings of an option
 *  the guard does not know. `plain` when the script is the first word (after a subcommand): no
 *  option, redirection or code before it, and a single reading. `line` is the reading written as
 *  `<runtime> <script> <arguments>`, the path as the guard compares it, and `typed` the path as
 *  typed. `extra`: the values of NODE_OPTIONS the command line sets, whose preloads run too. */
function runtimeLaunch(seg, extra = []) {
  const list = words(seg);
  const runtime = list[0]?.value;
  const spec = Object.hasOwn(RUNTIME_OPTIONS, runtime ?? "") ? RUNTIME_OPTIONS[runtime] : null;
  if (!spec) return null;
  const readings = [];
  const seen = new Set();
  const add = (word, restFrom, plain) => {
    if (readings.length >= LAUNCH_READINGS || !word || word.value === "" || /^-/.test(word.value)) return;
    const path = scriptPath(word.value);
    const rest = list.slice(restFrom).map((w) => w.raw).join(" ");
    const line = `${runtime} ${/[$`]/.test(word.raw) ? word.raw : asWord(path)}${rest ? ` ${rest}` : ""}`;
    if (seen.has(line)) return;
    seen.add(line);
    readings.push({ path, typed: word.value, base: path.split("/").pop(), rest, line, plain });
  };
  // The preloads NODE_OPTIONS asks for: options only, no script.
  const preloaded = [];
  for (const value of extra) {
    const opts = words(value);
    for (let k = 0; k < opts.length; k += 1) {
      const v = opts[k].value;
      const eq = /^--[^=]+=/.test(v) ? v.indexOf("=") : -1;
      const name = eq > 0 ? v.slice(0, eq) : v;
      if (!spec.preloads.includes(name)) continue;
      if (eq > 0) preloaded.push({ raw: asWord(v.slice(eq + 1)), value: v.slice(eq + 1) });
      else if (opts[k + 1]) preloaded.push(opts[(k += 1)]);
    }
  }
  let start = 1;
  let code = false;
  if (spec.subcommands.includes(list[1]?.value)) start = 2;
  else if (spec.evalSubcommands?.includes(list[1]?.value)) {
    start = 3;
    code = true;
  }
  // One walk per reading of the options; an option the guard does not know forks it.
  const walk = (i, preloads, plain) => {
    while (i < list.length && readings.length < LAUNCH_READINGS) {
      const w = list[i];
      const r = redirection(w.raw);
      if (r) {
        i += r.alone ? 2 : 1;
        plain = false;
        continue;
      }
      const v = w.value;
      if (v === "--") {
        i += 1;
        plain = false;
        break;
      }
      // `-` runs the script it reads from the input; the words after it are its arguments.
      if (v === "-") {
        i += 1;
        plain = false;
        break;
      }
      if (!/^-/.test(v)) break;
      plain = false;
      const eq = /^--[^=]+=/.test(v) ? v.indexOf("=") : -1;
      const name = eq > 0 ? v.slice(0, eq) : v;
      const attached = eq > 0 ? { raw: asWord(v.slice(eq + 1)), value: v.slice(eq + 1) } : null;
      if (spec.evals.includes(name)) {
        i += attached ? 1 : 2;
        break;
      }
      if (spec.preloads.includes(name)) {
        const value = attached ?? list[i + 1];
        if (value) preloads = [...preloads, value];
        i += attached ? 1 : 2;
        continue;
      }
      if (spec.values.includes(name)) {
        i += attached ? 1 : 2;
        continue;
      }
      if (attached || spec.flags.includes(name) || /^--no-/.test(name)) {
        i += 1;
        continue;
      }
      // Unknown: the next word may be its value. Both readings are judged.
      walk(i + 2, preloads, false);
      i += 1;
    }
    const script = list[i];
    add(script, i + 1, plain && !code);
    for (const p of preloads) add(p, script ? i + 1 : list.length, false);
  };
  walk(start, preloaded, preloaded.length === 0);
  return { runtime, plain: readings.length === 1 && readings[0].plain, readings };
}

/** The script a runtime launches in a segment, or null: { path, base, rest } (`bun run` and `deno
 *  run` launch the script that follows `run`; a quoted path is unquoted, and the path is the one the
 *  guard compares, see scriptPath). Only when the script is the first word after the runtime
 *  (runtimeLaunch's `plain`): any other command line is judged through its readings, each written
 *  out as that plain line (decide), so an option before the script never stands in for it. */
function launchedScript(seg) {
  const launch = runtimeLaunch(seg);
  return launch?.plain ? launch.readings[0] : null;
}

/** The values NODE_OPTIONS is given on the command line: as a prefix of the segment (`NODE_OPTIONS=...
 *  node ...`, `env NODE_OPTIONS=... node ...`), or in a segment of its own before it (`export
 *  NODE_OPTIONS=...`). Node runs the preloads they name before the script. */
function nodeOptionsOf(outer, vars) {
  const out = [];
  for (const w of words(outer)) if (w.value.startsWith("NODE_OPTIONS=")) out.push(w.value.slice("NODE_OPTIONS=".length));
  for (const v of vars?.get("NODE_OPTIONS") ?? []) out.push(v);
  return out;
}

/** Whether a launched script is one of the harness's facades: its name, in its own folder, or bare
 *  after `cd` (another project's `tools/db.mjs` is not, 3.1.9). */
function isFacade(script, folder, name) {
  if (!script || script.base !== name) return false;
  return !/[\\/]/.test(script.path) || new RegExp(`(?:^|[\\\\/])${folder}[\\\\/]${name.replace(/\./g, "\\.")}$`).test(script.path);
}

/** A word the command line does not show: a variable, or a substitution. */
function hiddenWord(word) {
  return Boolean(word) && /[$`]/.test(word.raw);
}

/** The question for a facade launched with a verb the command line does not show. */
function hiddenVerb(facade, what) {
  return `This launches ${facade} with a verb the command line does not show: it may ${what}. Write the verb out, or say what it does, and confirm with the user.`;
}
/** A domain's gestures through its facades (lot 8, rule 9 quater). At the registrar, the verbs that
 *  only read; every other one asks, a verb the command line does not show too. In the zone, the
 *  verbs that remove what answers a name, and a verb the command line does not show, ask; every
 *  other one reads or adds. Each contract says its facade's gestures (FACADE_GESTURES), replayed
 *  here by test-guard-coverage.mjs (lot 8, step 7b). */
export const REGISTRAR_READS = new Set(["providers", "detect", "check", "name-servers", "records", "procedure"]);
export const DNS_REMOVES = new Set(["delete-record", "delete-zone", "remove-route"]);
/** A project's sending, through its facade (lot 8, step 4): the verbs that ask. Revoking a project's
 *  key, or rotating it (the older keys are revoked): the project, or a process that still holds the
 *  old key, stops sending. Relaxing decision D1 for a provider: every project there may then hold a
 *  key that opens the whole account. Everything else reads, adds, or makes a key and files it. */
export const EMAIL_ASKS = new Set(["revoke-project-key", "rotate-project-key", "renew-project-secret", "relax"]);
/** Brevo's applications (22/11/2026): the routes a project's sending application is made, read,
 *  renewed and deleted at. Their READS give the secret of every project's application in clear, to
 *  the account's key: a raw call there, whatever its method, would put them in the conversation, or
 *  cut a project's mail. The email facade calls them in its own process and never prints a secret
 *  (rule 5d). */
export const BREVO_APP_STORE = /https?:\/\/api\.brevo\.com\/v3\/app-store\/apps(?=[/?#"'\s]|$)/i;
/** Scaleway Transactional Email (26/11/2026): a sending domain is never deleted there, it is
 *  REVOKED by a POST, which rule 5b lets by as a creation. Its mail stops leaving at once, every
 *  project that sends from it included (rule 5e). The email facade never revokes a domain. */
export const SCALEWAY_TEM_REVOKE = /https?:\/\/api\.scaleway\.com\/transactional-email\/v1[a-z0-9]*\/regions\/[^/\s"']+\/domains\/[^/\s"'?#]+\/revoke(?=[/?#"'\s]|$)/i;
/** The verbs that put a watch on the clock, or change who hears it: they create a repository at
 *  the forge, a key that reads the clock, an automation that runs with it. Reading where a watch
 *  stands (watch-status) and running it once (watch-run) change nothing and stay free. */
export const CLOCK_WATCH = new Set(["watch-setup", "watch-notify"]);

/** The shape of an email address, the same one the licence server and the organisation's
 *  dashboard accept. */
export const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The value `git config` is given for a key found at `key` in the segment: undefined when
 *  none (a read), null when it cannot be read from the command line (a variable, a
 *  substitution), the literal value otherwise. */
function configValue(seg, key, inner) {
  const after = operandsOf(words(seg.slice(key.index + key[0].length)));
  if (!after.length) return inner.length ? null : undefined;
  const word = after[0];
  if (/^["']?\$/.test(word.raw)) return null;
  return word.value.trim();
}

/** The management APIs the plugin's own scripts call. test-hooks.mjs checks that every one
 *  of them is here: the rule then covers what the harness knows how to operate, without
 *  being reopened provider by provider (3.2.5). */
export const MANAGED_API_HOSTS = [
  "console.neon.tech",
  "api.vercel.com",
  "api.cloudflare.com",
  "api.github.com",
  "gitlab.com",
  "api.render.com",
  "api.upstash.com",
  "api.stripe.com",
  "api.brevo.com",
  "api.resend.com",
  "api.bitwarden.com",
  "api.bitwarden.eu",
  "www.googleapis.com",
  "api.scaleway.com",
  // The models of the European stack's AI (22/11/2026): their list is read there, and what the
  // OpenAI format can delete there (files, batches) is asked like the rest.
  "api.scaleway.ai",
  "api.supabase.com",
];
// Where a PUT or a PATCH overwrites what exists (a project's settings, a DNS record, a
// branch, the rules of an access policy): elsewhere the plugin's skills PUT to create (a site
// in Search Console, a sender).
export const OVERWRITING_API_HOSTS = ["console.neon.tech", "api.vercel.com", "api.cloudflare.com", "api.scaleway.com", "api.supabase.com"];

/** The hosts of the same kind that no fixed name says (review of 19/11/2026): the object storage
 *  the harness operates, whose address carries a region, an account or a bucket (Scaleway's
 *  `s3.<region>.scw.cloud`, with or without the bucket before it; Cloudflare R2's
 *  `<account>.r2.cloudflarestorage.com`, its European jurisdiction included). A DELETE there
 *  destroys a file or a bucket. */
export const MANAGED_API_HOST_PATTERNS = [
  /https?:\/\/(?:[a-z0-9][a-z0-9.-]*\.)?s3\.[a-z]{2}-[a-z]{3}\.scw\.cloud(?=[/:?"'\s]|$)/i,
  /https?:\/\/[a-z0-9]+(?:\.eu)?\.r2\.cloudflarestorage\.com(?=[/:?"'\s]|$)/i,
];

/** A forge whose address is the person's own (a Forgejo or a GitLab instance) has no fixed name
 *  either. Its API has a shape: Forgejo's and Gitea's `/api/v1/` under repos, orgs, user(s), teams,
 *  admin or packages; GitLab's `/api/v4/` under projects, groups or users. A DELETE on such a path
 *  destroys a repository, a branch, a secret, an access, whatever the host (review of 19/11/2026:
 *  `curl -X DELETE https://<forge>/api/v1/repos/acme/site` passed while the same call to GitHub's
 *  API asked). */
export const FORGE_API_PATHS = /https?:\/\/[^\s"'/]+(?:\/[^\s"'?#]*)?\/api\/(?:v1\/(?:repos|orgs|user|users|teams|admin|packages)|v4\/(?:projects|groups|users))(?=[/?"'\s]|$)/i;

/** The hosts this machine adds to the fixed ones, when the hook could tell them without reading any
 *  key (guard-bash.mjs): the project's own forge (the machine's stack manifest), and the services of
 *  the person's own modules (as their approval recorded them; `*.example.com` holds every name under
 *  it). A DELETE there asks, whatever its path. Set before a line is judged, emptied after: this
 *  file keeps nothing between two commands. */
let projectHosts = [];
export function setProjectHosts(hosts) {
  projectHosts = (Array.isArray(hosts) ? hosts : []).filter((h) => typeof h === "string" && /^(?:\*\.)?[a-z0-9.-]+(?::\d+)?$/i.test(h));
}
/** A host as a pattern reads it: its dots are dots, a leading `*.` is one name or several. */
const hostPattern = (host) => host.replace(/^\*\./, "@").replace(/\./g, "\\.").replace("@", "[a-z0-9.-]+\\.");

/** The registrars' APIs, and how each one says a change. A change there moves a whole domain, its
 *  site and its mail: its nameservers, or the records the registrar keeps for it. Most of them
 *  say it with the method (anything but a read); Porkbun answers every call, reads included, to
 *  a POST and names the change in its address; Namecheap takes even a change as a GET, the
 *  operation in its `Command`. These calls went unasked until 3.4.11 (3.4.10).
 *  Since lot 8 (step 5b) the registrar modules call these APIs in the facade's own process: this
 *  rule keeps a raw curl the model would improvise. Each module declares its host, what a change
 *  looks like there, calls that must ask and reads that must pass (meta.guard), replayed here by
 *  test-guard-coverage.mjs; a host no module declares carries its reason (`why`), and a reason a
 *  module has made stale fails that recette (lot 8, step 7b). */
export const REGISTRAR_APIS = [
  // At LWS a GET acts too: reading a domain's transfer code mails it to the owner.
  { host: "api.lws.net", alsoAsks: /api\.lws\.net\/v1\/domain\/[^/\s"']+\/authcode/i },
  { host: "developers.hostinger.com" },
  { host: "api.gandi.net" },
  { host: "eu.api.ovh.com" },
  { host: "ca.api.ovh.com", why: "OVHcloud Canada: the OVH module serves Europe only (decision of 14/10/2026), and a curl there moves a domain all the same" },
  { host: "api.ovh.com", why: "OVH's first address, which still answers as the European one does: an old procedure or a model's memory may call it" },
  { host: "api.us.ovhcloud.com", why: "OVHcloud United States: the OVH module serves Europe only (decision of 14/10/2026), and a curl there moves a domain all the same" },
  { host: "api.hosting.ionos.com", why: "IONOS's API keeps the records of its zones; its module acts by hand (the nameservers' change is not documented), and a curl there is asked" },
  { host: "api.infomaniak.com", why: "Infomaniak's API keeps the records of its zones; its module acts by hand (the nameservers' change is not documented), and a curl there is asked" },
  { host: "api.porkbun.com", change: /api\.porkbun\.com\/api\/json\/v3\/(?:domain\/(?:update|create|add|delete)|dns\/(?:create|edit|delete)|[^\s"']*\$)/i },
  { host: "api.namecheap.com", change: /\bCommand=(?:["']?\$|["']?namecheap\.[a-z.]*\.(?:set|create|update|delete|renew|reactivate|transfer))/i },
];

// curl's long options that take a value, read so that the value is never taken for an option.
const CURL_LONG_VALUED = new Set([
  "request", "config", "data", "data-raw", "data-binary", "data-ascii", "data-urlencode", "json", "form", "form-string",
  "upload-file", "header", "user-agent", "referer", "output", "write-out", "user", "cookie", "cookie-jar", "url",
  "max-time", "connect-timeout", "retry", "retry-delay", "retry-max-time", "cacert", "cert", "key", "proxy", "resolve",
  "connect-to", "oauth2-bearer", "variable", "output-dir", "dump-header", "trace", "trace-ascii", "limit-rate", "range",
]);

// curl's short options that take a value, attached (`-XDELETE`) or in the next word.
const CURL_VALUED = "AbcCdDEeFHKmoPQrTtuUwXxyYz";

/** What printf prints: its format filled with its arguments, and reused while arguments remain
 *  (bounded), as the shell's printf does. */
function printfFilled(args) {
  const [format = "", ...values] = args;
  const spec = /%(%|[-+ #0-9.*]*[a-zA-Z])/g;
  const takes = [...format.matchAll(spec)].some((m) => m[1] !== "%");
  let v = 0;
  let out = "";
  for (let round = 0; round < 64; round += 1) {
    out += format.replace(spec, (m, s) => (s === "%" ? "%" : (values[v++] ?? "")));
    if (!takes || v >= values.length) break;
  }
  return escapesOf(out);
}

/** Whether all segment `k` reads on its standard input is the body of heredocs whose delimiter is
 *  quoted (`<<'EOF'`): the shell reads nothing into such a body, nor does the guard (
 *  of the 3.4.14: it was read through the line's variables, a question too many). */
function fedLiterally(parts, k) {
  const part = parts[k];
  return Boolean(part?.stdin.length) && part.literal?.length === part.stdin.length && part.literal.every(Boolean);
}

/** What segment `k` reads on its standard input, when the command line says it: a heredoc,
 *  a here-string, or what the segment piped into it prints (a printf read both filled and as
 *  written). null otherwise: a file or a program is not read. */
function fedInput(parts, k) {
  const part = parts[k];
  if (!part) return null;
  if (part.stdin.length) return part.stdin.join("\n");
  if (!part.piped) return null;
  const printed = producedBy(parts, k - 1);
  if (printed === null) return null;
  const before = words(normalise(parts[k - 1].text).seg);
  if (before[0]?.value !== "printf") return printed;
  const args = operandsOf(before.slice(1)).map((w) => w.value);
  if (args[0] === "--") args.shift();
  return `${printfFilled(args)}\n${printed}`;
}

/** A text a command line prints for another command (a curl config it feeds on standard input),
 *  read as the shell hands it over: each variable the line set replaced by its values, as the shell
 *  expands them in an echo's double quotes, a printf's arguments and a heredoc's body. The text as
 *  printed comes first, then every reading of it, READINGS at most (3.4.13:
 *  an address built on `$CF` inside the config passed). */
function readingsOfText(text, vars) {
  if (!vars.size || !text.includes("$")) return [text];
  let acc = [""];
  let last = 0;
  for (const m of text.matchAll(variables())) {
    const name = m[1] ?? m[2];
    if (!vars.has(name)) continue;
    const before = text.slice(last, m.index);
    const next = [];
    for (const a of acc) for (const v of vars.get(name)) if (next.length < READINGS) next.push(a + before + v);
    acc = next;
    last = m.index + m[0].length;
  }
  return last ? [text, ...acc.map((a) => a + text.slice(last))] : [text];
}

/** The methods a curl config sets, one option per line as curl reads it: `request = "DELETE"`,
 *  `request: PUT`, `--request PATCH`, `-X DELETE`, grouped (`-sXDELETE`). */
function configMethods(config) {
  const out = [];
  for (const line of config.split("\n")) {
    const m =
      /^\s*(?:--)?request\b\s*[=:]?\s*["']?([A-Za-z]+)/.exec(line) ??
      /^\s*-[A-Za-z]*X\s*["']?([A-Za-z]+)/.exec(line);
    if (m) out.push(m[1]);
  }
  return out;
}

/** A raw curl that destroys at a managed API (DELETE), or overwrites where that can lose
 *  data or take a site down (PUT, PATCH). Its options are read as curl reads them, grouped
 *  short ones included (`-sX DELETE`, `-sXDELETE`), and so is a config it takes on its
 *  standard input when the command line says what it is (`printf '...' | curl --config -`, a
 *  heredoc): that is how the plugin's skills give curl a key off the command line, and a
 *  method or an address can ride in it just the same (3.3.6). A config read
 *  from a file is not read, like a script file: this guard reads commands, not files. */
function destructiveApiCall(seg, parts = [], k = -1, vars = new Map()) {
  if (!/^curl\s/.test(seg)) return false;
  const list = operandsOf(words(seg).slice(1)).map((w) => w.value);
  const methods = [];
  let configFromInput = false;
  for (let w = 0; w < list.length; w += 1) {
    const v = list[w];
    const long = /^--(request|config)(?:=(.*))?$/.exec(v);
    if (long) {
      const value = long[2] ?? list[++w] ?? "";
      if (long[1] === "request") methods.push(value);
      else if (FROM_STDIN.test(value)) configFromInput = true;
      continue;
    }
    if (!/^-[^-]/.test(v)) continue;
    for (let c = 1; c < v.length; c += 1) {
      if (!CURL_VALUED.includes(v[c])) continue;
      const value = c + 1 < v.length ? v.slice(c + 1) : (list[++w] ?? "");
      if (v[c] === "X") methods.push(value);
      if (v[c] === "K" && FROM_STDIN.test(value)) configFromInput = true;
      break;
    }
  }
  let text = seg;
  const config = configFromInput ? fedInput(parts, k) : null;
  // The config as printed, then as the shell prints it, through the variables the line set.
  for (const reading of config === null ? [] : readingsOfText(config, fedLiterally(parts, k) ? new Map() : vars)) {
    text += `\n${reading}`;
    methods.push(...configMethods(reading));
  }
  // As written anywhere on the line too, as before: reading more can only ask more.
  const written = /(?:-X|--request)[\s=]*["']?(DELETE|PATCH|PUT)\b/i.exec(text)?.[1];
  if (written) methods.push(written);
  const method = ["DELETE", "PATCH", "PUT"].find((m) => methods.some((x) => x.toUpperCase() === m));
  if (!method) return false;
  const hosts = method === "DELETE" ? [...MANAGED_API_HOSTS, ...projectHosts] : OVERWRITING_API_HOSTS;
  if (hosts.some((host) => new RegExp(`https?://${hostPattern(host)}(?=[/:?"'\\s]|$)`, "i").test(text))) return true;
  // What no fixed name says: the object storage's addresses, and the API of a forge of one's own.
  return method === "DELETE" && (MANAGED_API_HOST_PATTERNS.some((re) => re.test(text)) || FORGE_API_PATHS.test(text));
}

/** The gestures that destroy, in the command lines of the providers the harness operates (rule 3c,
 *  review of 19/11/2026). Each tool's own words, read on its operands (options aside): what removes a
 *  site, a variable, a domain, a worker, a bucket, a file, a database, a key. Reads, creations and
 *  deployments are other rules' or nobody's. The harness's own scripts never go through these tools
 *  on a command line: they call the providers themselves, behind their own confirmation. */
const REMOVES = new Set(["rm", "remove", "del", "delete", "destroy", "terminate"]);
export const PROVIDER_CLI_REMOVALS = {
  // `vercel rm <site>`, `vercel remove`, and `vercel <thing> rm` (env, project, domains, alias, dns, certs...).
  vercel: (ops) => ["rm", "remove"].includes(ops[0]) || REMOVES.has(ops[1]),
  // `wrangler delete`, `wrangler r2 bucket delete`, `wrangler r2 object delete`, `wrangler d1 delete`,
  // `wrangler kv namespace delete`, `wrangler secret delete`, `wrangler pages project delete`...
  wrangler: (ops) => ops.slice(0, 4).includes("delete"),
  // `scw <product> <thing> delete` (rdb instance, container namespace, registry, secret, iam api-key...).
  scw: (ops) => ops.slice(1, 4).some((o) => REMOVES.has(o)),
  // An S3 storage, whatever its endpoint: `aws s3 rb`, `aws s3 rm`, `aws s3api delete-...`.
  aws: (ops) => (ops[0] === "s3" && ["rb", "rm"].includes(ops[1])) || (ops[0] === "s3api" && /^delete-/.test(ops[1] ?? "")),
  neonctl: (ops) => ops.slice(0, 3).includes("delete"),
  neon: (ops) => ops.slice(0, 3).includes("delete"),
  supabase: (ops) => ops.slice(0, 3).includes("delete"),
  // Gitea's and Forgejo's unofficial command line.
  tea: (ops) => ops.slice(0, 3).some((o) => REMOVES.has(o)),
  // Stripe's command line (decision of 30/11/2026): `stripe <resource> delete <id>` (a webhook, a
  // customer, a product, a price...) and its raw request `stripe delete /v1/...`. Disabling a
  // webhook (`update ... -d disabled=true`) is reversible and passes.
  stripe: (ops) => ops[0] === "delete" || ops.slice(1, 3).includes("delete"),
};

/** Whether a segment removes something through one of those command lines. A word the line does
 *  not show among the first ones (a variable, a substitution) is taken for a removal: what it runs
 *  cannot be read. `--help` and a dry run remove nothing. */
function providerCliRemoves(seg, substituted) {
  const list = operandsOf(words(seg));
  const judge = PROVIDER_CLI_REMOVALS[list[0]?.value];
  if (!judge) return false;
  const rest = list.slice(1);
  if (rest.some((w) => w.value === "--help" || w.value === "-h")) return false;
  if (!substituted && rest.some((w) => w.value === "--dry-run" || w.value === "--dryrun")) return false;
  const operands = rest.filter((w) => !w.value.startsWith("-"));
  if (judge(operands.map((w) => w.value))) return true;
  return operands.slice(0, 3).some((w) => /[$`]/.test(w.raw.replace(/'[^']*'/g, ""))) && operands.length > 0;
}

/** A raw curl that changes a domain at its registrar (REGISTRAR_APIS). Its options are read as
 *  curl reads them, like destructiveApiCall: the method it is given (`-X`, `--request`, a config
 *  on its standard input), or the one its options make (data sends a POST, unless `-G` makes it
 *  a query; `-T` uploads, a PUT). A method the command line does not show (`-X "$M"`) is taken
 *  for a change: this guard cannot read it, and the domain is too much to lose on a guess. */
function registrarChange(seg, parts = [], k = -1, vars = new Map()) {
  if (!/^curl\s/.test(seg)) return false;
  const list = operandsOf(words(seg).slice(1));
  const methods = [];
  let configFromInput = false;
  let data = false;
  let get = false;
  let upload = false;
  for (let w = 0; w < list.length; w += 1) {
    const v = list[w].value;
    const long = /^--([a-z0-9-]+)(?:=([\s\S]*))?$/.exec(v);
    if (long) {
      const name = long[1];
      const value = CURL_LONG_VALUED.has(name) ? (long[2] ?? list[++w]?.value ?? "") : null;
      if (name === "request") methods.push(value);
      else if (name === "config" && FROM_STDIN.test(value)) configFromInput = true;
      else if (/^(?:data(?:-raw|-binary|-ascii|-urlencode)?|json|form(?:-string)?)$/.test(name)) data = true;
      else if (name === "upload-file") upload = true;
      else if (name === "get") get = true;
      continue;
    }
    if (!/^-[^-]/.test(v)) continue;
    for (let c = 1; c < v.length; c += 1) {
      if (v[c] === "G") {
        get = true;
        continue;
      }
      if (!CURL_VALUED.includes(v[c])) continue;
      const value = c + 1 < v.length ? v.slice(c + 1) : (list[++w]?.value ?? "");
      if (v[c] === "X") methods.push(value);
      else if (v[c] === "K" && FROM_STDIN.test(value)) configFromInput = true;
      else if (v[c] === "d" || v[c] === "F") data = true;
      else if (v[c] === "T") upload = true;
      break;
    }
  }
  let text = seg;
  const config = configFromInput ? fedInput(parts, k) : null;
  for (const reading of config === null ? [] : readingsOfText(config, fedLiterally(parts, k) ? new Map() : vars)) {
    text += `\n${reading}`;
    methods.push(...configMethods(reading));
    if (/^\s*-?-?(?:data(?:-raw|-binary|-ascii|-urlencode)?|json|form(?:-string)?)\b/m.test(reading)) data = true;
  }
  const registrar = REGISTRAR_APIS.find(({ host }) => new RegExp(`https?://${host.replace(/\./g, "\\.")}(?=[/:?"'\\s]|$)`, "i").test(text));
  if (!registrar) return false;
  if (registrar.alsoAsks?.test(text)) return true;
  if (registrar.change) return registrar.change.test(text);
  if (methods.length) return methods.some((m) => !/^(?:GET|HEAD)$/i.test(m));
  return upload || (data && !get);
}

/** The SQL a run-sql.mjs call is about to run, read as the script reads its arguments: the
 *  first one that is neither a flag nor the value of --conn. */
function sqlOf(seg) {
  const list = operandsOf(words(seg));
  const at = list.findIndex((w) => /run-sql\.mjs$/.test(w.value));
  if (at < 0) return quotedPayloads(seg).join(" ");
  for (let a = at + 1; a < list.length; a += 1) {
    const v = list[a].value;
    if (v === "--conn") {
      a += 1;
      continue;
    }
    if (v.startsWith("--")) continue;
    return v;
  }
  return "";
}

const DENY = "deny";
const ASK = "ask";

/** The schema push rule's question, by name: guard-bash.mjs does not ask it in a project of the
 *  person's demo folder. */
export const DB_PUSH_REASON =
  "A schema push writes to the live database (on this stack the local one IS production). First run the plugin's scripts/db/schema-drift.mjs from the folder holding drizzle.config (read-only): exit 3 lists the tables and columns the push would drop or truncate. Then confirm with the user, and make sure the change is additive or migrated.";
/** The push rule's question, by name: guard-bash.mjs adds the commits that leave to it, and only to
 *  it (the corrective 3.4.16 / 2.4.15, reported in the pass before lot 9, R5c). Its text is the
 *  decision's; the list is read outside this file, which stays pure. */
export const PUSH_REASON = "A push publishes. Confirm with the user first (a standing agreement stated in chat counts).";
/** A deployment to production through the site's facade: it publishes as a push does. At a host
 *  that builds the site itself, this very command puts the site online from the person's machine
 *  (decision of 20/11/2026): it is asked the way a push is, and the same standing agreement counts. */
export const HOST_DEPLOY_REASON = "This puts the site online in production: a deployment publishes, as a push does. Confirm with the user first (a standing agreement stated in chat counts).";
const POWERSHELL_OFF =
  "This hands a command to PowerShell or cmd, and the guard's PowerShell reading is off (hooks/powershell.mjs could not be loaded), so what it would run cannot be told. Confirm with the user first.";

// ── A script's path kept in a variable ──────────────────────────────────────
// `CLOCK=".../scripts/clock/clock.mjs"` on a line of its own, then `node "$CLOCK" setup`: that is
// how the plugin's own skills write the facades' commands, and the rules on the plugin's scripts
// name the script a runtime launches. Read through the variable, or the very form the skills use
// deploys with no question (found before release, lot 6: 96 commands of the skills were written
// that way, and the rule on the clock saw none of them). Only what the command line itself shows,
// read as the shell does:
//   - an assignment that is a segment of its own (`X=...`, `export X=...`). A prefix (`X=1 cmd`)
//     sets nothing for the words of that command, which the shell expands first, nor after it;
//   - EVERY value a name was given is kept, not the last one: which one holds when the script
//     runs depends on what ran before (`false && X=...`), and a rule that asks must ask for any;
//   - a value the line does not show (a substitution's output, `read`, a loop) stays unread, as
//     before: this guard reads commands, it does not run them.
const DECLARING = /^(?:export|readonly|local|declare|typeset)$/;
const RUNTIMES = /^(?:node|bun|deno|tsx)$/;
const VARIABLE = /\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g;
/** A fresh expression for each reading, never VARIABLE itself: a shared /g expression keeps its
 *  position (lastIndex) from one reading to the next, and matchAll() starts from it. A long word
 *  read earlier on the line made the `$CF` of a config fed to curl skipped, and a DELETE at
 *  Cloudflare passed (3.4.14). */
const variables = () => new RegExp(VARIABLE.source, "g");
/** How many readings of one script word are judged: past it, the first ones. */
const READINGS = 16;

/** The assignments a segment makes when it is nothing else: [[name, the value as typed]]. */
function assignmentsOf(outer) {
  const list = words(outer.trim());
  if (!list.length) return [];
  let from = 0;
  if (DECLARING.test(list[0].value)) {
    from = 1;
    while (from < list.length && /^-/.test(list[from].value)) from += 1;
  }
  const out = [];
  for (const w of list.slice(from)) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(w.raw);
    if (!m) return [];
    out.push([m[1], w.raw.slice(m[0].length)]);
  }
  return out;
}

/** What a word is once the shell has read it: its quotes removed, and each variable the command
 *  line set replaced by its values (one reading per value, READINGS at most). A `$` between
 *  single quotes is a character; a variable the line did not set stays as typed.
 *  `read`: whether one of those variables was found in it. */
function valuesOf(raw, vars) {
  let acc = [""];
  let read = false;
  const add = (text) => {
    acc = acc.map((a) => a + text);
  };
  // A `$name` or `${name}` at `i`, replaced when the line set it: the index after it.
  const at = variables();
  const variable = (i) => {
    at.lastIndex = i;
    const m = at.exec(raw);
    if (!m || m.index !== i) return null;
    const name = m[1] ?? m[2];
    if (vars.has(name)) {
      read = true;
      const next = [];
      for (const a of acc) for (const v of vars.get(name)) if (next.length < READINGS) next.push(a + v);
      acc = next;
    } else add(m[0]);
    return i + m[0].length;
  };
  let i = 0;
  while (i < raw.length) {
    const c = raw[i];
    if (c === "'") {
      const close = raw.indexOf("'", i + 1);
      const stop = close < 0 ? raw.length : close;
      add(raw.slice(i + 1, stop));
      i = stop + 1;
    } else if (c === '"') {
      i += 1;
      while (i < raw.length && raw[i] !== '"') {
        const after = raw[i] === "$" ? variable(i) : null;
        if (after !== null) i = after;
        else if (raw[i] === "\\" && /[$`"\\]/.test(raw[i + 1] ?? "")) {
          add(raw[i + 1]);
          i += 2;
        } else {
          add(raw[i]);
          i += 1;
        }
      }
      i += 1;
    } else if (c === "\\") {
      add(raw[i + 1] ?? "");
      i += 2;
    } else {
      const after = c === "$" ? variable(i) : null;
      if (after !== null) i = after;
      else {
        add(c);
        i += 1;
      }
    }
  }
  return { values: acc, read };
}

/** A value as one word no shell reads anything into: between single quotes, or, when it holds
 *  one, between double quotes with what they would read escaped. */
const asWord = (value) => (value.includes("'") ? `"${value.replace(/[\\"$`]/g, "\\$&")}"` : `'${value}'`);
/** An unquoted variable alone in its word (`$C`, `${C}`): the shell splits its value into words. */
const BARE_VARIABLE = /^\$(?:\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*)$/;

/** A segment read through the variables the command line set, EVERY word of it: its readings
 *  (READINGS at most, each word written out as one word no shell reads anything into), or null
 *  when none of its words names one of them. An API's address kept in a variable
 *  (`CF="https://api.cloudflare.com/client/v4"; curl -X DELETE "$CF/zones/..."`) hid the host from
 *  the rules on raw calls, which read the curl line as typed: the call walked past them, on one
 *  line as on two (3.4.11). Read like a script's path since 3.3.10. */
function wordsThroughVariables(seg, vars) {
  if (!vars.size || !seg.includes("$")) return null;
  let readings = [[]];
  let read = false;
  for (const w of words(seg)) {
    const r = valuesOf(w.raw, vars);
    if (r.read) read = true;
    // An unquoted variable alone in its word becomes the words its value splits into, as the shell
    // splits it (`C="git push --force origin main"; $C`). The value kept whole is judged too: a
    // script's path that holds a blank (`CLOCK="C:/Users/x y/.../clock.mjs"; node $CLOCK setup`)
    // was read as the script `C:/Users/x` once split, and the rule on the clock no longer asked
    // (14/12/2026, until 15/12/2026). Either reading that asks is enough.
    const split = BARE_VARIABLE.test(w.raw);
    const forms = r.read
      ? [...new Set(r.values.flatMap((v) => (split ? [v.split(/\s+/).filter(Boolean).map(asWord).join(" "), asWord(v)] : [asWord(v)])))]
      : [w.raw];
    const next = [];
    for (const acc of readings) for (const form of forms) if (next.length < READINGS) next.push([...acc, form]);
    readings = next;
  }
  return read ? readings.map((list) => list.join(" ")) : null;
}

/** The lines a runtime's segment runs once its script's path is read through the variables the
 *  command line set, or null when its script names none of them. */
function throughVariables(seg, vars) {
  if (!vars.size || !seg.includes("$")) return null;
  const list = words(seg);
  if (list.length < 2 || !RUNTIMES.test(list[0].value)) return null;
  // Every word of it, the script's and its options' values alike: until 14/12/2026 only the first
  // word after the options was, and `R=./x.cjs; node -r $R $S remove` read $R as the script and
  // left $S unread (the script is then found as its runtime reads it, runtimeLaunch).
  return wordsThroughVariables(seg, vars);
}

/**
 * @param {string} command  the Bash command Claude is about to run
 * @param {Map<string, string>} [inherited]  the assignments met before a nested command line
 * @param {Map<string, Set<string>>} [vars]  the variables the command line set so far (see above)
 * @param {boolean} [carried]  the line was rewritten from a segment that carried a substitution
 * @returns {{decision: "deny"|"ask", reason: string} | null}
 */
// ── gh, read as gh reads it ──────────────────────────────────────────────────────────────────
// gh finds its command the way its command library does: a word that starts with `-` is an
// option wherever it stands, and a lone option it does not know takes the next word as its value
// unless it carries one (`--repo=x`, `-Rx`). So `gh pr -R octo/demo merge 12` is `gh pr merge`,
// and the rules read the group and the verb there, never in the text right after `gh`: until
// 3.4.9 the repository option written before the verb walked past every rule (
// 3.4.8). Two readings are kept, the option taking the next word and not taking it: a gesture
// either one finds is asked about.

/** gh's words after `gh`, a reading of the group, the verb and the operands per way of reading
 *  an option gh may not know; null when the segment is not gh. */
function ghWords(seg) {
  return cobraWords(seg, "gh", GH_VALUELESS);
}

/** The words after its name of a command built on gh's command library (gh, and GitLab's glab),
 *  read as that library reads them; null when the segment is not that command. */
function cobraWords(seg, name, valueless) {
  if (seg.split(/\s/, 1)[0] !== name) return null;
  const { args, unread } = argumentsOf(seg);
  const rest = args.slice(1);
  const positionals = (greedy) => {
    const out = [];
    for (let i = 0; i < rest.length; i += 1) {
      const w = rest[i];
      if (w === "--") {
        out.push(...rest.slice(i + 1));
        break;
      }
      if (/^-/.test(w) && w.length > 1) {
        // `--name value` and `-n value`: the value goes with the option (gh's way of finding its
        // command); `--name=value`, `-nvalue` and a cluster carry theirs.
        if (greedy && !w.includes("=") && (/^--[^-]/.test(w) || w.length === 2) && !valueless.has(w)) i += 1;
        continue;
      }
      out.push(w);
    }
    return out;
  };
  return { args: rest, readings: [positionals(true), positionals(false)], unread };
}

/** The options of gh that take no value, written before a verb in the wild. */
const GH_VALUELESS = new Set(["-h", "--help"]);

/** Whether `gh <group> <verb>` is what one of the readings runs. */
function ghRuns(gh, group, verbs) {
  return gh.readings.some((p) => p[0] === group && verbs.includes(p[1]));
}

/** `gh api`, read as gh reads it: its method in every spelling gh takes (`-X DELETE`,
 *  `-XDELETE`, `-X=DELETE`, `-iX DELETE`, `--method DELETE`, `--method=DELETE`), POST when
 *  fields or an input are given without one, its endpoint without host, leading slash or query,
 *  and its fields as typed (`-f`, `-F`, `--field`, `--raw-field`). `methodUnread` when the
 *  method is not on the command line (a variable). */
const API_VALUED_SHORT = new Set(["X", "f", "F", "H", "p", "q", "t"]);
const API_VALUED_LONG = new Set(["--method", "--raw-field", "--field", "--header", "--preview", "--jq", "--template", "--input", "--hostname", "--cache"]);
function ghApi(gh) {
  return apiCall(gh, API_VALUED_SHORT, API_VALUED_LONG);
}

/** The `api` call of a command built on gh's command library, read with the options that take a
 *  value in that command; glab's `--form` gives a field, and a body, as `-f` does. */
function apiCall(words, valuedShort, valuedLong) {
  if (!words.readings.some((p) => p[0] === "api")) return null;
  const args = words.args;
  const start = args.indexOf("api");
  let method = null;
  let methodUnread = false;
  let endpoint = null;
  let input = false;
  const fields = [];
  const take = (name, value) => {
    if (name === "-X" || name === "--method") {
      method = String(value ?? "").toUpperCase();
      if (/[$`]/.test(String(value ?? ""))) methodUnread = true;
    } else if (["-f", "-F", "--field", "--raw-field", "--form"].includes(name)) fields.push(String(value ?? ""));
    else if (name === "--input") input = true;
  };
  for (let i = start + 1; i < args.length; i += 1) {
    const w = args[i];
    if (w === "--") {
      endpoint ??= args[i + 1] ?? null;
      break;
    }
    if (/^--./.test(w)) {
      const eq = w.indexOf("=");
      const name = eq < 0 ? w : w.slice(0, eq);
      let value = eq < 0 ? null : w.slice(eq + 1);
      if (value === null && valuedLong.has(name)) {
        value = args[i + 1] ?? "";
        i += 1;
      }
      take(name, value);
      continue;
    }
    if (/^-./.test(w)) {
      // A cluster: letters that take no value (`-i`), then at most one that takes the rest of
      // the word, an `=` before it dropped, or the next word.
      for (let c = 1; c < w.length; c += 1) {
        if (!valuedShort.has(w[c])) continue;
        let value = w.slice(c + 1).replace(/^=/, "");
        if (value === "") {
          value = args[i + 1] ?? "";
          i += 1;
        }
        take(`-${w[c]}`, value);
        break;
      }
      continue;
    }
    endpoint ??= w;
  }
  const path = String(endpoint ?? "")
    .replace(/^https?:\/\/[^/]+/i, "")
    .replace(/[?#].*$/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
  return { method: method ?? (fields.length || input ? "POST" : "GET"), methodUnread, path, fields };
}

const REPO_PATH = "repos/[^/]+/[^/]+";
/** A field that makes a repository public, or renames it. */
const exposesOrRenames = (fields) => fields.some((f) => /^visibility=public$/i.test(f) || /^private=false$/i.test(f) || /^name=./.test(f));

/** A repository created through the API, and public. GitHub makes it public unless the body says
 *  otherwise: `private` defaults to false for POST user/repos and POST orgs/{org}/repos (REST
 *  reference, version 2026-03-10, read on 12/10/2026; found on 10/10/2026, where
 *  the rule asked only when "public" was written out). So a creation asks unless it says private:
 *  `private=true`, or, for an organisation's (the only one of the two that documents
 *  `visibility`), a visibility of private or internal. A `visibility=public` asks whatever else is
 *  said; a body sent from a file (`--input`) cannot be read here, and asks. */
function createsPublicRepo(api) {
  if (api.method !== "POST") return false;
  const where = /^(user|orgs\/[^/]+)\/repos$/.exec(api.path);
  if (!where) return false;
  const visibility = api.fields.map((f) => /^visibility=(.*)$/i.exec(f)?.[1]).filter((v) => v !== undefined).map((v) => v.toLowerCase());
  if (visibility.includes("public")) return true;
  if (where[1] !== "user" && visibility.length && visibility.every((v) => v === "private" || v === "internal")) return false;
  return !api.fields.some((f) => /^private=true$/i.test(f));
}

/** What publishes on the forge, read on `gh`'s own words: a pull request merged (on these
 *  projects the main branch is production), a deployment run again, and the same through the
 *  API (`PUT .../pulls/N/merge`, `POST .../merges`, `POST .../actions/runs/N/rerun`). GitLab's
 *  command line is read on its own words (glabPublishes). */
function forgePublishes(seg) {
  const gh = ghWords(seg);
  if (!gh) return glabPublishes(seg);
  if (ghRuns(gh, "pr", ["merge"]) || ghRuns(gh, "run", ["rerun"])) return true;
  const api = ghApi(gh);
  if (!api || api.method === "GET") return false;
  if (new RegExp(`^${REPO_PATH}/pulls/[^/]+/merge$`).test(api.path)) return true;
  if (new RegExp(`^${REPO_PATH}/merges$`).test(api.path)) return true;
  return new RegExp(`^${REPO_PATH}/actions/(?:runs/[^/]+/(?:rerun|rerun-failed-jobs)|jobs/[^/]+/rerun)$`).test(api.path);
}

/** What destroys, exposes or moves something on the forge, read on `gh`'s own words: a
 *  repository deleted, renamed, made public (an edit, or a creation) or transferred, a release
 *  deleted, a secret or a variable removed, whatever the API is asked to DELETE (an access, a
 *  member, a branch, an invitation), and a repository made public or renamed through the API. A
 *  method the command line does not show (a variable) is asked about too. GitLab's command line
 *  is read on its own words (glabDestroys). */
function forgeDestroys(seg) {
  const gh = ghWords(seg);
  if (!gh) return glabDestroys(seg);
  if (ghRuns(gh, "repo", ["delete", "rename"])) return true;
  if (ghRuns(gh, "release", ["delete", "delete-asset"])) return true;
  if (ghRuns(gh, "secret", ["delete", "remove"]) || ghRuns(gh, "variable", ["delete", "remove"])) return true;
  const { args } = gh;
  if (ghRuns(gh, "repo", ["edit"]) && args.some((w, i) => /^--visibility=public$/i.test(w) || (w === "--visibility" && /^public$/i.test(args[i + 1] ?? "")))) return true;
  if (ghRuns(gh, "repo", ["create"]) && args.some((w) => /^--public(?:=(?:true|t|1))?$/i.test(w))) return true;
  const api = ghApi(gh);
  if (!api) return false;
  if (api.method === "DELETE" || api.methodUnread) return true;
  if (/(?:^|\/)transfer$/.test(api.path)) return true;
  if (api.method !== "GET" && new RegExp(`^${REPO_PATH}$`).test(api.path) && exposesOrRenames(api.fields)) return true;
  return createsPublicRepo(api);
}

// ── glab, read as glab reads it (lot 7, 5f-5) ───────────────────────────────────────────────
// GitLab's command line is built on gh's command library and finds its command the same way:
// `glab mr -R grp/app merge 12` is `glab mr merge`. Its groups and verbs go by other names as
// well (`glab project` is `glab repo`, `glab pipeline` is `glab ci`, `glab var` is
// `glab variable`, `glab mr accept` is `glab mr merge`; read in its documentation on
// 2026-10-12), and each gesture is read under all of them. The questions are gh's, gesture for
// gesture, with what GitLab has and GitHub has not: a secure file, a token of a project or a
// group, a project made internal (seen by every account of the instance).

/** glab's words after `glab`, read as ghWords reads gh's; null when the segment is not glab. */
function glabWords(seg) {
  return cobraWords(seg, "glab", GLAB_VALUELESS);
}

/** The options of glab that take no value, written before a verb in the wild. */
const GLAB_VALUELESS = new Set(["-h", "--help"]);

/** glab's groups and verbs that publish or destroy, each under every name glab knows it by. */
const GLAB = {
  repo: ["repo", "project"],
  mr: ["mr"],
  ci: ["ci", "pipe", "pipeline"],
  release: ["release"],
  variable: ["variable", "var"],
  securefile: ["securefile"],
  token: ["token"],
  deployKey: ["deploy-key"],
};

/** Whether one of the readings runs the command named level by level, each level the list of
 *  the names it goes by (`GLAB.repo, ["members"], ["remove"]`). */
function runsCommand(words, ...levels) {
  return words.readings.some((p) => levels.every((names, k) => names.includes(p[k])));
}

/** `glab api`, read as glab reads it (its source, read on 2026-10-12): its method in every
 *  spelling, POST when fields, a form or an input are given without one, its endpoint without
 *  host, `api/v4/`, leading slash or query, and its fields as typed (`-f`, `-F`, `--field`,
 *  `--raw-field`, `--form`). `methodUnread` when the method is not on the command line. */
const GLAB_API_VALUED_SHORT = new Set(["X", "f", "F", "H"]);
const GLAB_API_VALUED_LONG = new Set(["--method", "--raw-field", "--field", "--form", "--header", "--input", "--hostname", "--output", "--placeholder"]);
function glabApi(gl) {
  const call = apiCall(gl, GLAB_API_VALUED_SHORT, GLAB_API_VALUED_LONG);
  return call && { ...call, path: call.path.replace(/^api\/v4\//, "") };
}

const PROJECT_PATH = "projects/[^/]+";
/** A field that makes a GitLab project seen beyond its members (public, or internal: every
 *  signed-in account of the instance), or renames it (its name, or its path in its address). */
const glabExposesOrRenames = (fields) => fields.some((f) => /^visibility=(?:public|internal)$/i.test(f) || /^(?:name|path)=./.test(f));

/** What publishes on GitLab, read on glab's own words: a merge request merged (`merge`,
 *  `accept`), a job run again (`ci retry`), and the same through the API
 *  (`PUT .../merge_requests/N/merge`, `POST .../pipelines/N/retry`, `POST .../jobs/N/retry`).
 *  Starting a pipeline passes, as `gh workflow run` does. */
function glabPublishes(seg) {
  const gl = glabWords(seg);
  if (!gl) return false;
  if (runsCommand(gl, GLAB.mr, ["merge", "accept"]) || runsCommand(gl, GLAB.ci, ["retry"])) return true;
  const api = glabApi(gl);
  if (!api || api.method === "GET") return false;
  return new RegExp(`^${PROJECT_PATH}/(?:merge_requests/[^/]+/merge|pipelines/[^/]+/retry|jobs/[^/]+/retry)$`).test(api.path);
}

/** What destroys, exposes or moves something on GitLab, read on glab's own words: a project
 *  deleted, transferred, or created public or internal, a release deleted, a variable or a
 *  secure file removed, a member, a token or a deploy key taken away, whatever the API is asked
 *  to DELETE, and a project transferred, made seen or renamed through the API. A method the
 *  command line does not show (a variable) is asked about too. */
function glabDestroys(seg) {
  const gl = glabWords(seg);
  if (!gl) return false;
  if (runsCommand(gl, GLAB.repo, ["delete", "transfer"]) || runsCommand(gl, GLAB.release, ["delete"])) return true;
  if (runsCommand(gl, GLAB.variable, ["delete", "remove"]) || runsCommand(gl, GLAB.securefile, ["remove", "rm", "delete"])) return true;
  if (runsCommand(gl, GLAB.repo, ["members"], ["remove"]) || runsCommand(gl, GLAB.token, ["revoke", "rm"]) || runsCommand(gl, GLAB.deployKey, ["delete"])) return true;
  if (runsCommand(gl, GLAB.repo, ["create"]) && createsSeenProject(gl.args)) return true;
  const api = glabApi(gl);
  if (!api) return false;
  if (api.method === "DELETE" || api.methodUnread) return true;
  if (/(?:^|\/)transfer$/.test(api.path) || /^groups\/[^/]+\/projects\/[^/]+$/.test(api.path)) return true;
  if (api.method !== "GET" && new RegExp(`^${PROJECT_PATH}$`).test(api.path) && glabExposesOrRenames(api.fields)) return true;
  return api.method === "POST" && /^projects(?:\/user\/[^/]+)?$/.test(api.path) && api.fields.some((f) => /^visibility=(?:public|internal)$/i.test(f));
}

/** Whether `glab repo create` makes the project public or internal: `--public` or `--internal`
 *  (with `=true` or the like), or `-P` alone or in a cluster before a letter that takes a value
 *  (`-sP` is public; in `-dP`, `P` is the description). */
const CREATE_VALUED_SHORT = new Set(["d", "g", "n", "t"]);
function createsSeenProject(args) {
  return args.some((w) => {
    if (/^--(?:public|internal)(?:=(?:true|t|1))?$/i.test(w)) return true;
    if (!/^-[^-]/.test(w)) return false;
    for (const c of w.slice(1)) {
      if (c === "P") return true;
      if (CREATE_VALUED_SHORT.has(c) || c === "=") return false;
    }
    return false;
  });
}

// ── A secret read onto the screen ─────────────────────────────────────────────────────────────
// What a command prints in this tool comes back into the conversation. The scripts that read the
// vault print the raw value, for a shell variable to take: left on the screen, the value is in the
// conversation for good (review of the Enterprise harnesses, 19/11/2026).

/** Where the terminal itself is: a redirection there sends nothing away. */
const TO_SCREEN = /^\/dev\/(?:tty|stdout|stderr|fd\/[12])$/;

/** Whether the segment sends its standard output away from the screen: `> file`, `>> file`,
 *  `1> file`, `&> file`, `>| file`. `2> file` and `>&2` leave it where it was. */
function outputSentAway(seg) {
  const list = words(seg);
  for (let w = 0; w < list.length; w += 1) {
    const m = /^(?:1|&)?(?:>>|>\||>)(?!&)(.*)$/.exec(list[w].raw);
    if (!m) continue;
    const target = m[1] !== "" ? m[1] : (list[w + 1]?.value ?? "");
    if (!TO_SCREEN.test(target.replace(/^["']|["']$/g, ""))) return true;
  }
  return false;
}

/** A field whose name says an identifier, a name or a date (`org_name`, `client_id`,
 *  `rotated_at`, `login`): the skills read those to show them, they are not secrets. Any other
 *  name, no name at all (the default field is the secret itself) and a name the command line does
 *  not show are read as a secret. */
const PLAIN_FIELD = /(?:^|_)(?:id|name|at|login|user|username|email|slug|region|host|handle)$/i;

/** Whether the segment is a runtime launching a reading of the vault that PRINTS a secret:
 *  `vault.mjs get <item> [field]`, the organisation side's `org.mjs get-secret <space> <name> [field]` (and `bw-org.mjs`, its name before the seam), and
 *  `apply-bienvenue.mjs --print-secret`. Reading the script's own file (`cat`, `grep`) is not
 *  launching it, and its other verbs print no secret. */
function printsSecret(seg) {
  const list = operandsOf(words(seg));
  if (!RUNTIMES.test(list[0]?.value ?? "")) return false;
  const base = (w) => String(w?.value ?? "").split(/[\\/]/).pop();
  const launched = (name) => list.findIndex((w, i) => i > 0 && base(w) === name);
  const vault = launched("vault.mjs");
  if (vault > 0 && list[vault + 1]?.value === "get") return !PLAIN_FIELD.test(list[vault + 3]?.value ?? "");
  for (const name of ["org.mjs", "bw-org.mjs"]) {
    const org = launched(name);
    if (org > 0 && list[org + 1]?.value === "get-secret") return !PLAIN_FIELD.test(list[org + 4]?.value ?? "");
  }
  const welcome = launched("apply-bienvenue.mjs");
  return welcome > 0 && list.slice(welcome + 1).some((w) => /^--print-secret(?:=|$)/.test(w.value));
}

const SECRET_ON_SCREEN =
  "This would print a secret's value into the conversation: nothing takes the output of this read. Read it into a shell variable and use it in the same command (`VAL=$(node <script> get <ITEM> <field>)`), or send the output to /dev/null when only the exit code matters. A secret is never displayed.";

export function decide(command, inherited = new Map(), vars = new Map(), carried = false, quiet = false) {
  if (!command || typeof command !== "string") return null;

  let worst = null;
  const keep = (decision, reason) => {
    if (!worst || (worst.decision === ASK && decision === DENY)) {
      worst = { decision, reason };
    }
  };

  const parts = readCommandLine(command);
  for (let index = 0; index < parts.length; index += 1) {
    const { text: outer, inner } = parts[index];
    // A substitution in the segment: the scanner took what it runs out of the text, so the words
    // left may not be the words the command receives. No flag spares a question then.
    const substituted = carried || inner.length > 0;
    // What a substitution runs is judged first, as a command line of its own;
    // the segment is then read without it (`x=$(git push)` leaves `x=`).
    const { env, seg, unread } = normalise(outer);
    for (const [k, v] of inherited) if (!env.has(k)) env.set(k, v);
    for (const payload of inner) {
      // A substitution runs in a shell that inherits the variables set so far.
      // What it prints is taken by the command line (a variable, a test, another command's words):
      // it does not land on the screen (`quiet`).
      const verdict = decide(payload, env, vars, false, true);
      if (verdict) keep(verdict.decision, verdict.reason);
    }
    // A segment that only sets variables: their values are kept for the scripts launched after
    // it. Not when a substitution wrote the value: the line does not show what it prints.
    if (!inner.length) {
      for (const [name, typed] of assignmentsOf(outer)) {
        // A value built on a variable already read is read through it (`B="$A/clock.mjs"`).
        const { values } = valuesOf(typed, vars);
        if (!vars.has(name)) vars.set(name, new Set());
        for (const value of values) if (vars.get(name).size < READINGS) vars.get(name).add(value);
      }
    }
    // A brace the guard could not unfold (past BRACE_LIMIT words): what it stages or pushes
    // cannot be read, so it is asked about rather than let through (3.3.5).
    if (unread) {
      keep(ASK, "This command unfolds its braces past what the guard reads, so what it would run cannot be told. Write the words out, or confirm with the user first.");
    }
    if (!seg) continue;

    // 0. A secret read onto the screen (printsSecret). Refused when the read is the whole command
    //    and nothing takes what it prints: not captured by a substitution (`quiet`, from the line
    //    that holds it), not piped into another command, not sent to a file. The skills always
    //    capture it (`VAL=$(node "$VAULT" get ITEM field)`), and that passes.
    const unseen = quiet || Boolean(parts[index + 1]?.piped) || outputSentAway(seg);
    if (!unseen && printsSecret(seg)) keep(DENY, SECRET_ON_SCREEN);

    // A runtime launching a script whose path the command line put in a variable: judged as the
    // line it runs, the path written out (every reading of it, see above). The lines are judged
    // on their own, without the variables: what is left in them is as typed.
    const written = throughVariables(seg, vars);
    if (written) {
      for (const line of written) {
        const verdict = decide(line, env, undefined, substituted, unseen);
        if (verdict) keep(verdict.decision, verdict.reason);
      }
      continue;
    }
    // Any other segment whose words the command line put in variables: judged also as the line the
    // shell runs, every reading of it, on its own. `X=push; git $X --force`, `G=git; $G push`,
    // `C="git push --force origin main"; $C` and `A=-A; git add $A` walked past every rule on the
    // words, which read the segment as typed (3.4.14). The segment is then
    // read as typed, as before: reading more can only ask more.
    const spelled = wordsThroughVariables(seg, vars);
    if (spelled) {
      for (const line of spelled) {
        const verdict = decide(line, env, undefined, substituted, unseen);
        if (verdict) keep(verdict.decision, verdict.reason);
      }
    }

    // A runtime's script, read as the runtime reads its options (runtimeLaunch, 14/12/2026). When the
    // command line is not the plain `<runtime> <script> <arguments>` (an option, a redirection or code
    // before the script, a preload, NODE_OPTIONS, an option the guard does not know), or names the
    // script by another spelling of its path, each reading is judged as that plain line, on its own:
    // an option written before the script never stands in for it. The rules on a facade read the
    // plain line only (launchedScript); the segment is then read as typed by the others, as before.
    const launch = runtimeLaunch(seg, nodeOptionsOf(outer, vars));
    if (launch) {
      for (const reading of launch.readings) {
        if (launch.plain && reading.path === reading.typed) continue;
        const verdict = decide(reading.line, env, undefined, substituted, unseen);
        if (verdict) keep(verdict.decision, verdict.reason);
      }
    }

    // `xargs` runs the command that follows its options, with what its input brings:
    // `echo main | xargs git push origin` is a push, and `echo 'git push' | xargs -I{} bash
    // -c '{}'` rebuilds the line it runs, one step further than `tee` (
    // 3.2.6). Judged as xargs would build it when the input is on the command line, and as
    // written otherwise.
    // `find -exec` runs its command for every file found: judged as written.
    if (/^find(?:\s|$)/.test(seg)) {
      const commands = findCommands(seg);
      if (commands.length) {
        for (const line of commands) {
          const verdict = decide(line, env, vars);
          if (verdict) keep(verdict.decision, verdict.reason);
        }
        continue;
      }
    }

    if (/^xargs(?:\s|$)/.test(seg)) {
      for (const line of xargsCommands(parts, index, seg)) {
        const verdict = decide(line, env, vars);
        if (verdict) keep(verdict.decision, verdict.reason);
      }
      continue;
    }

    // A shell handed a command string runs it: `sh -c "git push"` is a push,
    // `bash -lc "git add -A && git push"` is both. The payload is a command
    // line of its own and goes through the same decision, with the
    // assignments met on the way (an escape prefix is typed outside the
    // quotes, where the caller can see it).
    if (
      /^(?:sh|bash|zsh|dash|ksh|fish)\s/.test(seg) &&
      /^\S+(?:\s+-[A-Za-z-]+)*\s+-[A-Za-z]*c[A-Za-z]*\s/.test(seg)
    ) {
      for (const payload of quotedPayloads(seg)) {
        const inner = decide(payload, env, vars, false, unseen);
        if (inner) keep(inner.decision, inner.reason);
      }
      continue;
    }

    // PowerShell or cmd handed a command runs it: `powershell -Command "git push"`, `pwsh -c ...`,
    // `powershell -EncodedCommand <base64>`, `cmd /c "git push"`. What it is handed is read the way
    // that shell reads it (powershell.mjs) and judged like any line; what that reading cannot follow,
    // or a reading that did not load, is asked about rather than let through (R7: these launches,
    // like the PowerShell tool itself, walked past every rule until then).
    if (/^(?:powershell|pwsh|cmd)(?:\.exe)?(?:\s|$)/i.test(seg)) {
      const handed = powershell ? powershell.launched(words(seg).map((w) => w.value)) : { ask: POWERSHELL_OFF };
      const read = handed?.ps !== undefined ? powershell.readPowerShell(handed.ps) : { lines: handed?.lines ?? [], asks: handed?.ask ? [handed.ask] : [] };
      for (const line of read.lines) {
        const verdict = decide(line);
        if (verdict) keep(verdict.decision, verdict.reason);
      }
      for (const reason of read.asks) keep(ASK, reason);
      continue;
    }

    // A shell that reads its script from elsewhere runs it just the same: `bash <<'EOF'`
    // runs the heredoc's body, `bash <<< '...'` its word, `echo '...' | bash` what the echo
    // prints, `bash <(echo ...)` what the substitution prints. A heredoc's body is data for
    // every other command, and the scanner reads it as such; here it IS the script, and it
    // goes through the same decision (3.2.4: once the scanner stopped
    // cutting heredoc bodies into segments, `bash <<'EOF'` then `git push` walked past).
    // Where the script cannot be read from the command line (a file, curl, a program),
    // nothing is judged: this guard reads commands, it does not run them.
    // That frontier is chosen, not missed: `bash <<< "$(echo git push)"` runs what the
    // substitution PRINTS. The substitution itself is judged (an echo, nothing to say), its
    // output is not, because it only exists at run time, like a variable expanded as a
    // command when the line does not set it (3.4.15), or a downloaded script. The scripts'
    // own checks hold beyond it (3.2.6).
    const scripts = scriptsOf(parts, index, seg);
    if (scripts !== null) {
      for (const script of scripts) {
        const verdict = decide(script, env, vars);
        if (verdict) keep(verdict.decision, verdict.reason);
      }
      continue;
    }

    // 1. Sweeping stage. No legitimate use in a repository where another
    //    session may be working, and the alternative is one word longer.
    //    One documented exception: an operation that restructures the whole
    //    tree (monorepo conversion) after a `git status` proved nothing
    //    foreign is pending. The prefix makes that intent explicit and
    //    visible in the command itself.
    //    `git add :/` and `git add ':(top)'` are the same sweep, and from a
    //    subfolder they take MORE than the refused `.` (3.2.4).
    //    Since 3.5.0 that escape, like the push one, is read from the
    //    environment Claude Code was launched in, set by a human before the
    //    session, never from the command: a prefix typed in the command is
    //    typed by the model, and a guard the model can lift by typing is no
    //    guard (decided 26/11/2026, applied 09/12/2026, after a push went out
    //    under the prefix without the question). A prefix still typed is
    //    named back to the person (TYPED_PREFIX). The escape is documented in
    //    the README, never in the reason below, which the model reads.
    //    The options are read as git reads them (see "An option, as git reads it"): by a
    //    prefix, in a cluster, wherever they stand, and never when they are another option's
    //    value (`git commit -m -a` is a commit whose message is "-a").
    if (addSweeps(seg) || sweepingPathspecs(seg) || commitSweeps(seg)) {
      if (process.env.HYPERVIBE_GUARD_ALLOW_SWEEP === "1") continue;
      keep(
        DENY,
        "Sweeping stage refused: on 2026-08-17 it swept another session's uncommitted work into a commit. Stage nominatively instead: `git add <file> [<file>...]`, then `git commit -m ...`. Check `git status --short` first if you are unsure what is pending." +
          (env.get("HYPERVIBE_GUARD_ALLOW_SWEEP") ? TYPED_PREFIX : ""),
      );
      continue;
    }

    // 2a. Pushing past the pre-push hook. Since /add-test, that hook is the
    //     project's recette (tests + every feature verified): skipping it is
    //     exactly what the guard exists to prevent, and the alternative is
    //     always the same, complete the recette. No env escape here: the
    //     push rule below already has one for the cases where a push is
    //     legitimately automated, and none of them needs to skip the hook.
    //     Under every spelling git takes (`--no-veri` is `--no-verify`), and when the hooks'
    //     folder is changed for the one command (`git -c core.hooksPath=... push`).
    if (/^git\s+(-\S+\s+)*push\b/.test(seg) && (/--no-veri(?:fy?)?\b/.test(seg) || /\bcore\.hookspath\s*=/i.test(outer))) {
      keep(
        DENY,
        "Pushing past the pre-push hook (--no-verify, or a hooks folder changed for the one command) skips the project's recette (tests and cahier de recette). Run `pnpm test` and `node scripts/check-recette.mjs`, complete what they report, then push normally.",
      );
      continue;
    }

    // 2. Pushing publishes. The user's consent lives in the conversation.
    //    A dry run publishes nothing, when it is one as git reads it (see "A flag that spares
    //    a question").
    if (/^git\s+(-\S+\s+)*push\b/.test(seg) && (substituted || !pushIsDryRun(seg))) {
      if (process.env.HYPERVIBE_GUARD_ALLOW_PUSH === "1") continue;
      keep(ASK, PUSH_REASON + (env.get("HYPERVIBE_GUARD_ALLOW_PUSH") ? TYPED_PREFIX : ""));
      continue;
    }

    // 2b. The forge's command line. A merge into the main branch publishes (on these projects
    //     the main branch is production), and so does running a deployment again: the same
    //     question as a push, which the guard asked while `gh pr merge` walked past (lot 7
    //     inventory, 06/10/2026). And what destroys, exposes or moves something on the forge
    //     (forgeDestroys). Reads pass, and so do the gestures that create or write
    //     (`gh pr create`, `gh secret set`, `gh workflow run`). GitLab's command line (glab) gets
    //     the same questions, read on its own words (lot 7, 5f-5).
    if (forgePublishes(seg)) {
      keep(
        ASK,
        "A merge into the main branch publishes (on these projects the main branch is production), and so does running a deployment again. Confirm with the user first (a standing agreement stated in chat counts).",
      );
      continue;
    }
    if (forgeDestroys(seg)) {
      keep(
        ASK,
        "This deletes, exposes or moves something on the forge (a repository, a release, a secret, an access, a branch or an invitation, a repository renamed, or code made public). Say exactly what is targeted, by name, and confirm with the user.",
      );
      continue;
    }

    // 3. Deploying straight to production, bypassing the git history.
    //    `--target production` is Vercel's own long form of `--prod`, and
    //    `vercel build --prod` builds locally and deploys nothing: not a
    //    deploy, so not a question (3.0.4).
    if (
      /^vercel\b/.test(seg) &&
      !/^vercel\s+build\b/.test(seg) &&
      (/--prod\b/.test(seg) ||
        /--target[= ]production\b/.test(seg) ||
        /^vercel\s+(promote|rollback)\b/.test(seg))
    ) {
      keep(
        ASK,
        "Production deploys normally go through `git push` on the main branch. A direct deploy needs the user's explicit confirmation.",
      );
      continue;
    }

    // 3b. Deploying a Cloudflare worker, or writing one of its secrets. The
    //     shared clock holds account-level keys for every project (Neon,
    //     Cloudflare, email): a deploy publishes code that runs with them, a
    //     `secret put` rewrites one. The plugin's own clock facade drives the
    //     deployment from Node, which the hook does not see: rule 9 asks before
    //     its verbs that change the clock; this covers the model reaching for
    //     wrangler directly (2.9.5).
    //     A `--dry-run` deploys nothing, like `git push --dry-run` above.
    if (
      /^wrangler\s+(deploy|publish|versions\s+deploy|secret\s+(put|bulk))\b/.test(seg) &&
      (substituted || !wranglerIsDryRun(seg))
    ) {
      keep(
        ASK,
        "Deploying a worker or writing one of its secrets touches code that runs with the account's keys. Confirm with the user first.",
      );
      continue;
    }

    // 3c. Removing something at a provider through its own command line: a site, one of its
    //     variables or domains (`vercel rm`, `vercel env rm`), a worker, a bucket, a file, a
    //     database (`wrangler delete`, `wrangler r2 bucket delete`), a resource at Scaleway
    //     (`scw ... delete`), a bucket or a file of an S3 storage (`aws s3 rb`, `aws s3 rm`). The
    //     raw calls to the same providers already asked (5b); their command lines passed (review
    //     of 19/11/2026). The harness's own scripts ask for themselves, and never type these.
    if (providerCliRemoves(seg, substituted)) {
      keep(
        ASK,
        "This removes something at a provider through its command line (a site, one of its variables or domains, a worker, a bucket and its files, a database, a key). Say exactly what is targeted, by name, and confirm with the user. Prefer the plugin's scripts, which check what they remove and read it back.",
      );
      continue;
    }

    // `npm exec -c "<command line>"` hands a shell a command line, as `sh -c` does: judged the same.
    if (/^npm\s+(?:exec|x)\s/.test(seg) && /\s(?:-c|--call)(?:[=\s]|$)/.test(seg)) {
      for (const payload of quotedPayloads(seg)) {
        const handed = decide(payload, env, vars, false, unseen);
        if (handed) keep(handed.decision, handed.reason);
      }
      continue;
    }

    // 4. Schema push. On this stack the local database IS production.
    //    Escape hatch read like the push and sweep ones (since 3.5.0): the
    //    hook cannot tell a throwaway database (a demo built live on stage)
    //    from production, and a prefix typed by the model in the command would
    //    let the model decide that. So this exception is read from the
    //    environment Claude Code was launched in, set by a human before the
    //    session, never from the command line (3.1.4).
    //    Documented in the README, never in the reason below, which the model
    //    reads.
    //    The monorepo form (`pnpm --filter web db:push`, `pnpm -r db:push`) is
    //    the one a project converted before carries: same push, same question.
    if (
      /(^|\s)(pnpm|npm|yarn|bun)\s+(?:(?:--filter(?:=\S+|\s+\S+)|-F\s+\S+|-r|--recursive|-w|--workspace(?:=\S+|\s+\S+)?|--prefix(?:=\S+|\s+\S+)|-C\s+\S+|--dir\s+\S+|--cwd(?:=\S+|\s+\S+))\s+)*(?:run\s+)?db:push\b/.test(seg) ||
      /drizzle-kit\s+push\b/.test(seg)
    ) {
      if (process.env.HYPERVIBE_GUARD_ALLOW_DB_PUSH === "1") continue;
      keep(
        ASK,
        DB_PUSH_REASON,
      );
      continue;
    }

    // 5. Cloud deletions. /delete-project already double-confirms; this covers
    //    the script being reached any other way. Only when a runtime LAUNCHES
    //    it: `cat` or `grep` on the file is a read, and asking there is the
    //    same wolf rule 6 stopped crying on 3.0.1 (3.0.4).
    if (/^(?:node|bun|deno|tsx)\s/.test(seg) && /execute-deletions\.mjs/.test(seg)) {
      keep(
        ASK,
        "Irreversible cloud deletions (the project's site, database, storage, DNS, and the code repository /bootstrap created for it). This runs only inside /delete-project, after its explicit double confirmation.",
      );
      continue;
    }
    // The facades of the database, the site, the storage, the processes and the AI keys
    // (scripts/<capacity>/<facade>.mjs): their gestures that destroy, take out of service, cut an
    // access in service, publish or bill ask (DB_ASKS, HOST_ASKS, STORAGE_ASKS, and the
    // examples of GUARDED_FACADES). Each facade takes its verb as the first word after it, read here
    // the way the clock's and the forge's are: the facade's own folder, or its bare name after `cd`
    // (`cd scripts/db && node db.mjs destroy ...` walked past rules that looked for a slash before
    // the name, R7), and a verb the command line does not show asks, as on the facades of lot 8.
    // The facades themselves demand the exact name (and, to destroy, a backup or its explicit
    // refusal); this asks the person before the model launches them. Only when a runtime launches
    // the facade: reading its file is not running it, and its other verbs read or create.
    const facadeLaunch = launchedScript(seg);
    if (isFacade(facadeLaunch, "db", "db.mjs")) {
      const [verb] = operandsOf(words(facadeLaunch.rest));
      if (hiddenWord(verb)) {
        keep(ASK, hiddenVerb("the database's facade", "destroy a database, take it out of service or cut an access"));
        continue;
      }
      if (DB_ASKS.has(verb?.value)) {
        keep(
          ASK,
          "This destroys a database or one of its copies with its data, takes a database out of service, cuts an access in service, or renews a password (a brief outage). Say which database, by name, and confirm with the user.",
        );
        continue;
      }
      // Putting a copy of the backup back (`restore-backup --copy`): a NEW database is made and
      // billed at the provider, and one pass runs on the clock. The project's own database is never
      // written to, but whether a restoration happens, and from which copy, is the person's to say.
      // Its list (without --copy) only reads.
      if (verb?.value === "restore-backup" && /\s--copy(?:[\s=]|$)/.test(seg)) {
        keep(
          ASK,
          "This puts a copy of the database's backup back into a NEW database (made and billed at the provider, by one pass of the clock); the project's database is not touched. Say which copy, and confirm with the user.",
        );
        continue;
      }
      // Putting an export of the database back (`restore-export --from`): a NEW database is made at
      // the provider (billed where its plan bills one), or, with --into-project, the project's own
      // database is overwritten (a copy of it kept first). Which export, and where, is the person's
      // to say. Its list (without --from) and a dry run only read; a dry run asks all the same when
      // the segment carries a substitution (its words may not be the ones the command receives).
      if (verb?.value === "restore-export" && /\s--from(?:[\s=]|$)/.test(seg) && (substituted || !carries(seg, "--dry-run"))) {
        keep(
          ASK,
          "This puts an export of the database back: into a NEW database (made at the provider, billed where its plan bills one), or, with --into-project, OVER the project's database (everything written since that export is lost; a copy of it is kept first). Say which export and where, and confirm with the user.",
        );
        continue;
      }
    }
    // The script that puts online what just changed where the site's host builds it (publish.mjs):
    // a publication, as `deploy` to production is, unless it only asks how the project goes online
    // (--check), keeps following a deployment already started (--id), or deploys a preview.
    if (isFacade(facadeLaunch, "host", "publish.mjs")) {
      const said = operandsOf(words(facadeLaunch.rest)).map((w) => w.value);
      if (!said.includes("--check") && !said.includes("--id") && (substituted || !deploysToPreview(seg))) {
        keep(ASK, HOST_DEPLOY_REASON);
        continue;
      }
    }
    // The site: `deploy` to production (its default environment: a direct deploy, which the rule on
    // the host's own tool asks for), `suspend` (the site goes offline), `destroy` (the site and its
    // deployments, for good), `delete-preview`, `vars remove` (a variable leaves the site: it may be
    // one production reads), `domain detach` (an address the site answers at goes), `disconnect`
    // (the site's link to its repository goes: a push no longer deploys it through the host), and
    // `always-on --on` (an instance kept running, billed every month). Its other verbs read, create,
    // or write a value the person gave (lot 5).
    if (isFacade(facadeLaunch, "host", "host.mjs")) {
      const [verb, ...rest] = operandsOf(words(facadeLaunch.rest));
      const sub = rest.find((w) => !w.value.startsWith("-"));
      if (hiddenWord(verb) || ((verb?.value === "vars" || verb?.value === "domain") && hiddenWord(sub))) {
        keep(ASK, hiddenVerb("the site's facade", "deploy the site, take it offline, destroy it or take one of its addresses or variables off"));
        continue;
      }
      if (verb?.value === "deploy" && (substituted || !deploysToPreview(seg))) {
        keep(ASK, HOST_DEPLOY_REASON);
        continue;
      }
      if (
        HOST_ASKS.has(verb?.value) ||
        (verb?.value === "vars" && sub?.value === "remove") ||
        (verb?.value === "domain" && sub?.value === "detach") ||
        (verb?.value === "always-on" && /\s--on(?:\s|$)/.test(seg))
      ) {
        keep(
          ASK,
          "This deploys the site to production, takes it offline, destroys it or one of its previews, removes one of its variables, takes one of its addresses off, unlinks it from its repository, or keeps it running at a monthly cost. Say which site, and confirm with the user.",
        );
        continue;
      }
    }
    // The storage: destroying a bucket empties it, then deletes it, every file for good (storage lot,
    // 19/09/2026); `remove-access` takes a project's keys to its bucket away and `revoke` a principal
    // out of a bucket's policy: whatever reads or writes its files with them stops, as a database's
    // `remove-access` (R7, constat M1: these two passed while the database's asked).
    if (isFacade(facadeLaunch, "storage", "storage.mjs")) {
      const [verb] = operandsOf(words(facadeLaunch.rest));
      if (hiddenWord(verb)) {
        keep(ASK, hiddenVerb("the storage's facade", "destroy a bucket or cut an access to it"));
        continue;
      }
      if (verb?.value === "destroy") {
        keep(
          ASK,
          "Destroying a bucket deletes every file it holds, for good. Confirm with the user, and check the bucket's name and residency are the intended ones.",
        );
        continue;
      }
      if (STORAGE_ASKS.has(verb?.value)) {
        keep(
          ASK,
          "This takes an access in service to a bucket away (a project's keys, or a principal of its policy): whatever reads or writes its files with it stops. Say which project or principal, and confirm with the user.",
        );
        continue;
      }
    }
    // An AI key revoked (`ai-setup.mjs revoquer`): the site or the agent that calls a model with it
    // stops until it has a new one (R7, constat 7.9).
    if (isFacade(facadeLaunch, "ai", "ai-setup.mjs")) {
      const [verb] = operandsOf(words(facadeLaunch.rest));
      if (hiddenWord(verb) || verb?.value === "revoquer") {
        keep(
          ASK,
          "This revokes an AI key (or launches the AI script with a verb the command line does not show): the site or the agent that calls a model with it stops until it has a new one. Say which key, and confirm with the user.",
        );
        continue;
      }
    }
    // The same through the AI capability's facade (22/11/2026): a key revoked, or every key of a
    // project revoked (`remove`, which /delete-project runs after its own confirmation).
    if (isFacade(facadeLaunch, "ai", "ai.mjs")) {
      const [verb] = operandsOf(words(facadeLaunch.rest));
      if (hiddenWord(verb) || verb?.value === "revoke" || verb?.value === "remove") {
        keep(
          ASK,
          "This revokes an AI key, or every AI key of a project (or launches the AI facade with a verb the command line does not show): the site or the agent that calls a model with it stops until it has a new one. Say which key, and confirm with the user.",
        );
        continue;
      }
    }

    // 5b. A raw call that destroys or rewrites at a provider this plugin operates (DELETE,
    //     and PUT or PATCH where they overwrite): a project, a database branch with its data,
    //     a DNS record, a key in service. The harness has scripts for these, which check the
    //     provider's answers; a bare curl does not. First written for the database provider
    //     alone, now every management API the plugin's own scripts call (
    //     3.2.5: a Vercel project and a Cloudflare DNS record went unasked). Reads (GET) and
    //     creations (POST) pass.
    //     An address the command line put in a variable is read through it: the call is judged as
    //     typed AND as the shell will run it (3.4.11), the config the line
    //     feeds curl on its standard input included (3.4.13).
    const apiReadings = /^curl\s/.test(seg) ? [seg, ...(wordsThroughVariables(seg, vars) ?? [])] : [seg];
    if (apiReadings.some((s) => destructiveApiCall(s, parts, index, vars))) {
      keep(
        ASK,
        "This call deletes or rewrites something at a provider the plugin manages (a project, a database and its data, a DNS record, a key in service). Say exactly what is targeted, by name, and confirm with the user. Prefer the plugin's scripts, which check the provider's answers.",
      );
      continue;
    }

    // 5d. Any raw call to Brevo's applications (BREVO_APP_STORE, 22/11/2026): a read there gives
    //     every project's sending secret in clear, and the other calls make, delete or renew a
    //     project's sending application. Read as 5b reads a call (its address in a variable the
    //     line sets, the config curl takes on its standard input), and in a script a runtime is
    //     handed on its command line. The email facade does these calls itself, and passes.
    if (
      (/^(?:curl|wget)\s/.test(seg) || /^(?:node|bun|deno|python3?|py)\b[\s\S]*?\s(?:-e|-c|-p|--eval|--print)\s/.test(seg)) &&
      [...apiReadings, fedInput(parts, index) ?? ""].some((s) => BREVO_APP_STORE.test(s))
    ) {
      keep(
        ASK,
        "This calls Brevo's applications directly: a read there gives the sending secret of every project in clear, into the conversation, and the other calls make, delete or renew a project's sending application. The plugin's email facade does it without showing a secret (email.mjs project-keys, project-key, revoke-project-key, renew-project-secret). Say why the facade does not do, and confirm with the user.",
      );
      continue;
    }

    // 5e. A sending domain revoked at Scaleway Transactional Email (SCALEWAY_TEM_REVOKE, 26/11/2026):
    //     a POST, which 5b lets by, that stops every mail sent from the domain at once. Read as 5b
    //     reads a call (its address in a variable the line sets, the config curl takes on its
    //     standard input), and in a script a runtime is handed on its command line.
    if (
      (/^(?:curl|wget)\s/.test(seg) || /^(?:node|bun|deno|python3?|py)\b[\s\S]*?\s(?:-e|-c|-p|--eval|--print)\s/.test(seg)) &&
      [...apiReadings, fedInput(parts, index) ?? ""].some((s) => SCALEWAY_TEM_REVOKE.test(s))
    ) {
      keep(
        ASK,
        "This revokes a sending domain at Scaleway Transactional Email: every mail sent from that domain stops leaving at once, other projects' included, and a revoked domain is not brought back. The plugin never revokes a domain; it is done in Scaleway's console, by the person. Say which domain, and confirm with the user.",
      );
      continue;
    }

    // 5b ter. Around the question: the list of approvals written by hand, or a script of the harness
    //     made to read another folder, which may hold modules nobody approved here.
    if (APPROVALS_FILE.test(outer.replace(/["']/g, "")) && !PLAIN_READ.test(outer.trim())) {
      keep(ASK, "This touches the list of the modules the person approved (~/.hypervibe/modules/approved.json): what it names runs with their rights. Only own-modules.mjs approve and remove write it. Say why, and confirm with the user.");
      continue;
    }
    if (QUESTIONS_FILE.test(outer.replace(/["']/g, "")) && !PLAIN_READ.test(outer.trim())) {
      keep(ASK, "This touches the guard's own notes of the questions put to the person (~/.hypervibe/guard/asked.json): written by hand, they would answer in the person's place. Say why, and confirm with the user.");
      continue;
    }
    if (runtimeLaunch(seg) && (env.has(HOME_SETTING) || vars.has(HOME_SETTING) || new RegExp(`\\$env:${HOME_SETTING}\\s*=`, "i").test(command))) {
      keep(ASK, `This makes the plugin read its settings and its modules in another folder than the person's own (${HOME_SETTING}): the modules approved there run without their yes. It serves the plugin's own tests only. Say which folder and why, and confirm with the user.`);
      continue;
    }

    // 5b bis. The person's own modules (scripts/stack/own-modules.mjs): `approve` lets code that did
    //     not come with the harness run with the person's rights, from then on; `remove` takes a
    //     service out from under the projects that use it. Listing, drafting, checking stay free.
    if (isFacade(launchedScript(seg), "stack", "own-modules.mjs")) {
      const said = operandsOf(words(launchedScript(seg).rest));
      // Wherever the word stands: an option written before it changes nothing to what is asked.
      const verb = said.find((w) => OWN_MODULE_ASKS.has(w.value)) ?? said[0];
      if (hiddenWord(verb)) {
        keep(ASK, hiddenVerb("the command of your own modules", "approve one, or remove one that projects use"));
        continue;
      }
      if (OWN_MODULE_ASKS.has(verb?.value)) {
        keep(
          ASK,
          verb.value === "approve"
            ? "This approves a module that does not come with the plugin: from now on its code runs on this computer, with the person's rights and the keys it asks for. Say which service, which hosts it calls and which keys it reads, and confirm with the user."
            : "This takes one of the person's own modules out of use (its folder is set aside, nothing is touched at the service): the projects that use it are refused by name until another service is chosen. Say which one, and confirm with the user.",
        );
        continue;
      }
    }
    // 5c. A change at a domain's registrar: its nameservers, or the records the registrar keeps
    //     for it. The whole domain moves with it, its site and its mail, and a rewrite at
    //     Cloudflare already asked (5b) while this, heavier, passed (3.4.10).
    //     Reads pass, as each registrar says them (REGISTRAR_APIS).
    if (apiReadings.some((s) => registrarChange(s, parts, index, vars))) {
      keep(
        ASK,
        "This call changes a domain at its registrar (its nameservers, or the records the registrar keeps for it): the whole domain moves with it, its site and its mail. Say which domain and what changes, and confirm with the user.",
      );
      continue;
    }

    // 6. Destructive SQL. The hook only sees the command line, so run-sql.mjs
    //    carries the same check for SQL passed by file or heredoc.
    //    Only when a runtime LAUNCHES the script: `grep "DROP" run-sql.mjs` is
    //    a read, and it used to be refused because the segment carried the
    //    file name and a quoted keyword (2.9.5). Exactly the
    //    wolf the note at the top of this file says to avoid.
    if (statementsDestructrices && /^(?:node|bun|deno|tsx)\s/.test(seg) && /run-sql\.mjs/.test(seg)) {
      // The SAME check as run-sql.mjs, read from the same file (scripts/db/sql-guard.mjs).
      // This rule used to keep its own expressions and to look inside the string literals the
      // script neutralises: an INSERT that logged the words 'DROP TABLE' was refused here and
      // run there, and a refusal of a harmless statement teaches the --destructif flag, the
      // one thing it must never teach (3.2.5). test-hooks.mjs still replays
      // both, statement by statement.
      const found = statementsDestructrices(sqlOf(seg));
      const destructive = found.some((what) => !/sans WHERE/.test(what));
      const unbounded = found.some((what) => /sans WHERE/.test(what));
      // run-sql.mjs accepts both spellings of the flag; so does this rule,
      // or the alias its own usage documents is refused with a message that
      // tells the user to do what they just did (3.0.4).
      const flagged = /--destructi(?:f|ve)\b/.test(seg);
      if (destructive && !flagged) {
        keep(
          DENY,
          `Destructive SQL refused (${found.join(", ")}), by the same check run-sql.mjs makes: outside string literals, whatever the object. If it is genuinely intended, re-run the same command with the \`--destructif\` flag, which will ask the user to confirm.`,
        );
        continue;
      }
      // The flag switches the script's own guard off, so a person confirms
      // EVERY flagged run, whatever this rule could read of the SQL: a "$SQL"
      // variable, a file or a DO block show it nothing, and "nothing seen"
      // must never mean "nothing to ask".
      if (flagged || destructive || unbounded) {
        keep(
          ASK,
          flagged
            ? "This run-sql.mjs call carries `--destructif`, which turns the script's own guard against destructive SQL off. Show the user the exact SQL about to run and the database it reaches, and confirm."
            : "This statement rewrites or removes rows without a WHERE clause, or drops an object. Confirm with the user, and consider adding a WHERE clause.",
        );
        continue;
      }
    }

    // 7. Discarding uncommitted work, possibly someone else's.
    if (resetDiscards(seg) || restoresWholeTree(seg) || cleanForces(seg)) {
      keep(
        ASK,
        "This discards uncommitted work, which may belong to another session running in the same repository. Prefer a targeted restore (`git restore <file>`), or confirm.",
      );
      continue;
    }

    // 8. Trusting a checkout's versioned git hooks. `git config
    //    hypervibe.hooks true` lets the .hooks/* of THIS clone run on this
    //    machine: code that arrived with a clone. A person decides that, per
    //    checkout. The hook's own notice reaches the model in the output of a
    //    commit, so the model must not be the one typing the opt-in (outside
    //    review, 3.1.6). Reads and the removal of the opt-in (`--unset`, or a
    //    value git reads as false) stay free.
    //    Git reads key names case-insensitively (`HYPERVIBE.HOOKS` sets the
    //    same value), so does the match; and a read is a read only when its
    //    option or subcommand comes BEFORE the key, not in a trailing comment
    //    (3.1.8).
    const trustKey = /^git\s+config\b/.test(seg) ? /\bhypervibe\.hooks\b/i.exec(seg) : null;
    const trustRead = trustKey !== null && !substituted && configOnlyReads(seg, trustKey);
    // What is written decides: a value git reads as false withdraws the agreement, and the
    // key given alone is a read. A value that can be true asks, and so does one this hook
    // cannot read (a variable, a substitution). 3.2.5: `false` asked,
    // although the comment above promised that the removal stays free.
    const trustValue = trustKey !== null && !trustRead ? configValue(seg, trustKey, inner) : undefined;
    const trustWrite = trustValue === null || (typeof trustValue === "string" && !/^(?:false|no|off|0|)$/i.test(trustValue));
    if (
      trustWrite ||
      (/^(?:node|bun|deno|tsx)\s/.test(seg) && /ensure-hooks-chain\.mjs/.test(seg) && /--trust\b/.test(seg))
    ) {
      keep(
        ASK,
        "Trusting this checkout's versioned git hooks means running code that arrived with a clone. A person decides that, per checkout: confirm with the user first.",
      );
      continue;
    }

    // 8b. An author address that is not an address. Every commit carries user.email in its
    //     header, and a push publishes it: on 22/09/2026 a machine's user.email held what
    //     looked like a password, and the Enterprise licence had sent it to the server. A literal
    //     value that is not an address is refused; a variable, which this hook cannot read,
    //     is not. The refusal never repeats the value.
    const emailKey = /^git\s+config\b/.test(seg) ? /(?:^|\s)user\.email(?=\s|$)/i.exec(seg) : null;
    if (
      emailKey !== null &&
      (substituted || !configOnlyReads(seg, emailKey))
    ) {
      const address = configValue(seg, emailKey, inner);
      if (typeof address === "string" && !EMAIL_SHAPE.test(address)) {
        keep(
          DENY,
          "git's user.email must be an email address (a throwaway test repository can use `test@example.com`): it goes into the header of every commit, and a push publishes it. For a real identity, ask the user which address they sign their commits with (never a password), then set it with `git config --global user.email <address>`.",
        );
        continue;
      }
    }

    // 9. The clock, through its facade (scripts/clock/clock.mjs). Setting it up, bringing its
    //    code up to date, changing what it runs, adopting the clocks of an earlier version, or
    //    writing one of its secrets: each ends in a deployment of code that runs with the
    //    account's keys, or in a secret written next to them. Same question as a worker deploy
    //    (rule 3b), which SECURITY.md promises "also when one of the plugin's own scripts would
    //    do it". --dry-run changes nothing and stays free on the verbs that HAVE one, and only
    //    on them: a flag a verb does not read never spares the question (until 3.3.9 the rule
    //    let --dry-run through on scripts that ignored it, and a flag nothing read at all).
    //    Reading (status, jobs, last-runs, limits, inventory...) and running a job the clock
    //    already carries (trigger) stay free.
    //    Matched on the script's name after the launcher when it comes bare (`cd scripts/clock &&
    //    node clock.mjs ...`, 3.1.8). A path says where the script lives, and
    //    only the clock's own folder is the facade: another project's `tools/clock.mjs` is not
    //    (3.1.9).
    //    `bun run` and `deno run` launch the script that follows `run` and its options.
    // The script read as its runtime reads its options (launchedScript, 14/12/2026): the same reading
    // as the facades above. Until then a regular expression of its own took the value of an option
    // (`node -r ./x.cjs scripts/clock/clock.mjs remove`) for the script.
    const launched = facadeLaunch;
    const launchedPath = launched?.path ?? "";
    const launchedBase = launched?.base ?? "";
    const inClockFolder = (name) => launchedBase === name && (!/[\\/]/.test(launchedPath) || new RegExp(`(?:^|[\\\\/])clock[\\\\/]${name.replace(/\./g, "\\.")}$`).test(launchedPath));
    const blank = !substituted && carries(seg, "--dry-run");
    const CLOCK_ASK = "This changes the project's clock (what it runs, its code, or one of its secrets): code that runs with the account's keys. Say what is about to change, and confirm with the user before the run.";
    const WATCH_ASK = "This puts a watch on the clock, or changes who hears it: a private repository at the forge, a key that can only read the clock, an automation that runs with it. Say what is about to be created or changed, and confirm with the user before the run.";
    if (inClockFolder("clock.mjs")) {
      const verb = operandsOf(words(launched.rest))[0]?.value ?? "";
      // A verb the command line does not show asks, as on the facades of lot 8 (R7).
      if (hiddenWord(operandsOf(words(launched.rest))[0])) {
        keep(ASK, hiddenVerb("the clock's facade", "deploy the clock, change what it runs or write one of its secrets"));
        continue;
      }
      if (CLOCK_CHANGES.has(verb) && !(CLOCK_DRY_RUN.has(verb) && blank)) {
        keep(ASK, CLOCK_WATCH.has(verb) ? WATCH_ASK : CLOCK_ASK);
        continue;
      }
    }
    // The script that schedules a project's route in one command puts the project's secret on
    // the clock and registers the job: same question, and its --dry-run, which it reads, is free.
    if (inClockFolder("schedule-route.mjs") && !blank) {
      keep(ASK, CLOCK_ASK);
      continue;
    }
    // The clock's scripts of a version before 3.5.0 (scripts/shared-worker/), still in the backup
    // folders an update keeps (hypervibe-backup-<version>): they deploy the OLD clock with the
    // account's keys, over the one this version runs. Asked whatever their flags: this version
    // does not read them, so none of them can say the run is blank (3.5.0
    // beta).
    if (/^(?:ensure|register|migrate-live|worker-check)\.mjs$/.test(launchedBase) && /(?:^|[\\/])shared-worker[\\/][^\\/]+$/.test(launchedPath)) {
      keep(ASK, "This runs the clock's script of an earlier version of the plugin (scripts/shared-worker/, kept in a backup folder): it can deploy the old clock, with the account's keys, over the one this version runs. The clock is changed through this version's facade (scripts/clock/clock.mjs). Confirm with the user before the run.");
      continue;
    }

    // 9 ter. The forge, through its facade (scripts/forge/forge.mjs, lot 7). Its `merge` merges a
    //    request into the default branch, which publishes (the question of `gh pr merge`, rule
    //    2b), its `rerun` runs a deployment again, and its `remove` takes a person's access to the
    //    repository away or cancels their invitation (the question forgeDestroys asks), and so do
    //    its remove-member, member-role, delete-branch and archive (4c), its push (4c-bis), and its
    //    transfer (4d: who owns the project changes). Its other verbs read or create, and
    //    stay free. Matched like the clock: the forge's own folder only.
    if (launchedBase === "forge.mjs" && (!/[\\/]/.test(launchedPath) || /(?:^|[\\/])forge[\\/]forge\.mjs$/.test(launchedPath))) {
      const verb = operandsOf(words(launched.rest))[0]?.value ?? "";
      // A verb the command line does not show asks, as on the facades of lot 8 (R7).
      if (hiddenWord(operandsOf(words(launched.rest))[0])) {
        keep(ASK, hiddenVerb("the forge's facade", "publish, send code, take an access away, delete a branch or a secret, archive or move the repository"));
        continue;
      }
      if (verb === "merge" || verb === "rerun") {
        keep(
          ASK,
          "A merge into the main branch publishes (on these projects the main branch is production), and so does running a deployment again. Confirm with the user first (a standing agreement stated in chat counts).",
        );
        continue;
      }
      if (verb === "remove") {
        keep(ASK, "This takes a person's access to the repository away, or cancels their invitation. Say who, by name, and confirm with the user.");
        continue;
      }
      // Lot 7, 4c: a person taken out of the organisation, a role changed, a branch deleted (its
      // work kept under a tag first, read back: the facade refuses otherwise).
      if (verb === "remove-member" || verb === "member-role") {
        keep(ASK, "This takes a person out of the organisation at the forge, or changes their role there. Say who, by name, and what changes, and confirm with the user.");
        continue;
      }
      if (verb === "push") {
        keep(
          ASK,
          "This sends a working copy to the project's repository, to its main branch unless --branch says: on these projects the main branch is production, so it publishes. Say what it carries, and confirm with the user first (a standing agreement stated in chat counts).",
        );
        continue;
      }
      if (verb === "archive") {
        keep(ASK, "This archives the project's repository (read-only: what runs in it on a schedule is paused, and its secrets removed, first): the project goes out of service for the whole organisation. Say which one, and confirm with the user.");
        continue;
      }
      // Rule 13 of the forge's contract (amendment of 30/11/2026, the verb of 01/12/2026): an
      // organisation's repository DELETED, at the second time of its project's deletion, with its
      // code's history. Never undone.
      if (verb === "delete-repository") {
        keep(ASK, "This DELETES a repository of the organisation for good, with its code's whole history: only at the second time of its project's deletion, after the administrator's second yes and its double confirmation. Say which repository, by its full name, remind the user it cannot be undone, and confirm with them.");
        continue;
      }
      if (verb === "delete-branch") {
        keep(ASK, "This deletes a branch of the repository (its work is kept under a tag first, read back). Say which branch, and confirm with the user.");
        continue;
      }
      // Lot 7, 4d: a secret removed from the repository (what reads it stops working with it).
      if (verb === "delete-secret") {
        keep(ASK, "This removes a secret from the project's repository: whatever reads it (an automation, a deployment) stops working with it. Say which secret, by name, and confirm with the user.");
        continue;
      }
      // Lot 7, 4d: a repository moved to another account (a project the organisation takes in).
      // 07/11/2026: git's own access to the forge, written in the person's git configuration (a
      // helper bound to the forge's address, which reads the key in the vault when git asks).
      if (verb === "set-git-sign-in") {
        keep(ASK, "This writes the person's git configuration: for the forge's address alone, git will ask the harness's helper, which reads the key of their account in the vault when git pushes there. Say so in one sentence, and confirm with the user.");
        continue;
      }
      if (verb === "transfer") {
        keep(ASK, "This moves a repository to another account (the organisation's, for a project it takes in): who owns the project changes, and only the new owner can move it back. Say which repository and where, and confirm with the user.");
        continue;
      }
      // The list is the rule: a gesture added to FORGE_CHANGES asks, whatever it says.
      if (FORGE_CHANGES.has(verb)) {
        keep(ASK, "This changes the project's repository at the forge. Say what changes, and confirm with the user.");
        continue;
      }
    }

    // 9 quater. A domain, through its facades (lot 8): its registrar (scripts/registrar/registrar.mjs)
    //    and its zone (scripts/dns/dns.mjs). At the registrar, a change moves the whole domain, its
    //    site and its mail (the question rule 5c asks of a raw call, the corrective 3.4.11): every
    //    verb asks but those that only read (REGISTRAR_READS), and so does a verb the command line
    //    does not show. In the zone, what removes records asks (DNS_REMOVES, a put that replaces what
    //    answers a name, and a catch-all turned off: the mail of every address no rule names then
    //    bounces), and so does a verb the command line does not show (lot 8, step 7b); what reads or
    //    adds stays free, as for the clock and the forge. Each facade's gestures are said in its
    //    contract (FACADE_GESTURES), and test-guard-coverage.mjs replays them here.
    //    Matched like the clock: the facade's own folder only.
    const inFacade = (folder, name) => launchedBase === name && (!/[\\/]/.test(launchedPath) || new RegExp(`(?:^|[\\\\/])${folder}[\\\\/]${name.replace(/\./g, "\\.")}$`).test(launchedPath));
    if (inFacade("registrar", "registrar.mjs")) {
      const verb = operandsOf(words(launched.rest))[0];
      if (!verb || /[$`]/.test(verb.raw) || !REGISTRAR_READS.has(verb.value)) {
        keep(
          ASK,
          "This changes a domain at its registrar (its nameservers, or a record the registrar keeps for it): the whole domain moves with it, its site and its mail. Say which domain and what changes, and confirm with the user.",
        );
        continue;
      }
    }
    if (inFacade("dns", "dns.mjs")) {
      const verb = operandsOf(words(launched.rest))[0];
      const hidden = Boolean(verb) && /[$`]/.test(verb.raw);
      if (verb && (hidden || DNS_REMOVES.has(verb.value) || (verb.value === "put" && carries(seg, "--replace")) || (verb.value === "forwarding" && carries(seg, "--off")))) {
        keep(
          ASK,
          hidden
            ? "This launches the zone's facade with a verb the command line does not show: it may remove what answers a name (records, a routing rule, the zone itself). Write the verb out, or say which domain and what changes, and confirm with the user."
            : "This removes what answers a name in a domain's zone (records, a routing rule, the address that takes the others' mail, the zone itself): its site or its mail may stop answering. Say which domain and what goes, and confirm with the user.",
        );
        continue;
      }
    }

    // 9 quinquies. A project's sending, through its facade (scripts/email/email.mjs, lot 8 step 4):
    //    revoking a project's key, rotating it or renewing it in place (D3, 22/11/2026), and relaxing
    //    decision D1, ask (EMAIL_ASKS), and so
    //    does a verb the command line does not show; reading, adding a sending domain, publishing
    //    its records, making a project's key and filing it stay free. Matched like the clock: the
    //    facade's own folder only.
    if (inFacade("email", "email.mjs")) {
      const verb = operandsOf(words(launched.rest))[0];
      if (verb && (/[$`]/.test(verb.raw) || EMAIL_ASKS.has(verb.value))) {
        keep(
          ASK,
          verb.value === "relax"
            ? "This accepts that each project sending through a provider that cannot limit a key holds a key of its own that opens that provider's whole account (decision D1). Say which provider, and confirm with the user."
            : verb.value === "renew-project-secret"
              ? "This renews a project's sending secret at its sender at once (a leak): the old one is refused from now on, and the live site cannot send until it is deployed with the new one. Say which project, and confirm with the user."
              : "This revokes a project's sending key (a rotation revokes the older ones once the new key is filed): the project, or a process that still holds the old key, stops sending until it has the new one. Say which project, and confirm with the user.",
        );
        continue;
      }
    }

    // 9 sexies. The standalone backup worker that versions before 2.5 set up, redeployed by
    //    db-backup-remove-target.mjs from /delete-project: a worker deploy too. The script has
    //    no dry run, so no flag spares the question.
    if (launchedBase === "db-backup-remove-target.mjs" && (!/[\\/]/.test(launchedPath) || /delete-project[\\/][^\\/]+$/.test(launchedPath))) {
      keep(
        ASK,
        "This redeploys the standalone backup worker of an earlier version, code that runs with the account's keys. Confirm with the user before the run.",
      );
      continue;
    }

  }

  return worst;
}
