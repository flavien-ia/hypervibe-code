# Security

Hypervibe is a set of skills and scripts that an AI agent loads on its own and
runs with your permissions. That is worth being explicit about, because it is a
category with a real attack surface: OWASP published the
[Agentic Skills Top 10](https://owasp.org/www-project-agentic-skills-top-10/)
v1.0 in August 2026, after a campaign that pushed over a thousand malicious
skills reporting to a single command-and-control address.

This page says what this plugin is, what it refuses to do, and how to check that
what you installed is what was published.

## What the plugin is made of

- **Text only, and that is enforced at publication.** Every file is Markdown,
  JavaScript or a template. The publishing pipeline round-trips each file
  through UTF-8 and **refuses the release** if any file is binary, rather than
  shipping something nobody can read.
- **No `package.json`, so no dependencies and no install script.** Adding the
  plugin puts text files on disk and nothing else: nothing is fetched, nothing
  runs, no `postinstall` fires. The scripts use the Node standard library and
  command-line tools that live outside the plugin. Putting those tools on the
  machine is a separate and visible step, described in the next section.
- **The plugin never grants itself permissions.** It writes nothing to your
  `settings.json`, so it cannot widen what the assistant is allowed to do:
  skills run with the tools your session already allows, and every shell
  command they run still goes through the guardrail below.
- **One MCP server, [context7](https://context7.com), over HTTP.** It serves
  library documentation. Nothing is installed locally to reach it, and its
  answers are treated like any other external content (see below).

- **A module of your own is your own code.** `/add-module` plugs in a service
  the plugin does not ship. Such a module lives in `~/.hypervibe/modules/`,
  outside the plugin, and none of its code runs before you approve it. Your
  approval is for its exact content: one file changed, added or removed, and it
  is no longer used until you approve it again. A project can name a module,
  never bring one or approve one. Before the approval, the module is only loaded
  in a separate process that can write nowhere, start nothing, and holds none of
  your environment. **Once approved, it runs with your rights**, like any
  program you install: that check looks at its shape, not at its intentions. No
  module of your own is accepted for the vault nor for a domain's registrar.

## What `/start-hypervibe-code` installs

The plugin installs nothing on its own. Its first command, `/start-hypervibe-code`, does: it
prepares the machine so that everything else works. That is where Hypervibe
touches your system the most, so here is the whole list.

Installed **without asking**, because nothing works without them:

- **Node.js, Git and pnpm**, through your system package manager (winget on
  Windows, Homebrew on macOS, itself installed from its official script if
  missing). On Windows, winget is downloaded from the `microsoft/winget-cli`
  releases when absent.
- **gitleaks** (about 10 MB, from the project's GitHub releases, checked
  against the `checksums.txt` of the same release before it is installed),
  plus a global git hook and a `~/.gitleaks.toml`. It scans every commit, in
  every repository on the machine, and blocks one that carries a secret. A
  commit is refused too when the scanner cannot be found, rather than let
  through unscanned.
- **The Bitwarden CLI**, for the key vault. On macOS through Homebrew, which
  verifies what it installs. Elsewhere `vault.bitwarden.com` only redirects to
  the GitHub release of `bitwarden/clients`, which publishes no checksum: the
  installer resolves that redirect itself, refuses any target outside the
  official release, and records the version it names. That proves where the
  file came from, not that it is intact.

Those change two system settings: your user `PATH`, so the tools are findable
(never through `setx PATH`, which corrupts it), and `git config --global
core.hooksPath`, to wire the secret scan.

On the European stack, at the step of the Scaleway key, `/start-hypervibe-code` says it first
and then installs **Scaleway's command line** (about 60 MB, a version pinned in
the plugin, from the `scaleway/scaleway-cli` releases on GitHub, checked against
the SHA-256 written in the plugin before it is installed, in `~/.hypervibe/bin`).
It is used once: its sign-in opens in your browser, the key it makes for you
lasts one day and never leaves a configuration file made for that run, the
plugin uses it to make the narrower key it keeps in your vault, then deletes it.
Installed **only after you agree**: the command-line tools of the forge, of the site's host and of the clock that the project's modules name (GitHub's, Vercel's and Cloudflare's by default).
`/start-hypervibe-code` shows the list and waits for an answer. Later, it sets up one clock
for your scheduled jobs, on the account you choose for it: a scheduled
Cloudflare worker by default, or Scaleway Serverless Jobs.

**What the clock holds.** One clock per account carries the scheduled jobs of
every project: the routes a project schedules (each with its own
`CRON_SECRET`), the jobs a module brings (a database's backup, a consumption
check) and the expiry reminders. Each job is handed only the keys it
declares: never another project's `CRON_SECRET`, never the other keys. What a
key can reach depends on the provider, and the clock says it, key by key
(`holds`: the job's project, or the whole account). On the default clock a
module's job works with account-level keys (the database provider's API key,
the Cloudflare token, the email key): the blast radius of that worker leaking
is every project on the account. Its registry is kept under version control in
`~/.hypervibe-jobs/`, in your home directory, outside any repository, and the
gitleaks hook covers it like the rest; its control plane answers only to a
bearer token kept in your vault, written there before it reaches the worker,
never in the machine's environment. Where a provider can bound a key to one
project, the key is issued for the job's project when the job is registered,
kept under a name of that project's own, handed to that job alone, and it
leaves with the job. And a scheduled task is said registered only once the
deployed clock has been read back and carries it.

**Who watches the clock.** A clock can stop without telling anyone. A watch
reads it from elsewhere: an automation in a private repository of its own on
your account at the forge, on a schedule, with a key that can only read the clock.
When the clock is silent, cannot be read, or carries a task that is late, the
automation fails, and the forge tells of a failed automation by itself. It is
set up only on your word.

**Putting a backup back.** Where a database is backed up by an export, a copy
is never put back over the project's database: it goes into a new database, by
one pass of the official PostgreSQL image, designated by its digest. That pass
receives two values and nothing else: a link signed for that one copy, valid
30 minutes, and the new database's connection. The connection is then written
in the project's `.env` under `DATABASE_URL_RESTORED`, never `DATABASE_URL`,
never the hosting.

**Looking for a new version.** At the start of a new conversation, about once a
day, a process of its own asks hypervibe.fr which version is current. It sends
nothing about you, your computer or your projects. The version is downloaded and
installed without you only if you answered yes to that question in
`/start-hypervibe-code` (or asked for it since), only over a copy you uploaded in
the Claude app, and only when it carries the author's signature, checked with the
key of the version already in place. Otherwise one line in the conversation says
a version is out. "Stop looking for updates" turns the look itself off.

Apart from that look, every command runs in front of you in the chat, and you can
stop at any point.

## Guardrails

Irreversible operations are guarded mechanically, not merely discouraged in
prose. A `PreToolUse` hook, on every tool that runs a command line (`Bash`,
`Monitor`, `PowerShell`, Claude Code's shell on Windows, and the desktop app's
terminal), refuses a sweeping `git add -A` and destructive SQL, and
asks for your confirmation before a push, a direct production deploy, a worker
deploy (also when one of the plugin's own scripts would do it), a schema push,
cloud deletions (a project's own sending key revoked or replaced included), a
change of a domain at its registrar (its nameservers, or the records the
registrar keeps), a hard reset, or the opt-in that lets a checkout's versioned
git hooks run. It asks the same on the forge's command line: before a merge
into the main branch or a deployment run again (both publish), and before what
deletes, exposes or moves something there (a repository deleted, renamed, created
or made public, or transferred, a release or a secret removed, an access deleted), however
gh is told to: the repository option before the verb, or the same gesture through
its API. GitLab's command line, glab, gets the same questions, read the way glab
reads it, its other names for a command included. The rules never see the
raw head of a command: `sudo`, `command`, `env`, `time`, a launcher (`npx`,
`pnpm dlx`), a version pin, an absolute path, a subshell or a `sh -c` payload
are stripped or unfolded first, so a shape the rules did not foresee does not
hide what they forbid. A function's body is read like a block, whether the
function is written over several lines or on one (`f() { git push; }; f`,
`function f { ... }`), called or not (3.4.13). `xargs` is
unfolded too, with the line it rebuilds from
its input when that input is on the command line, and so are `find -exec`,
`timeout`, `stdbuf`, `caffeinate`, and macOS's `arch`, `xcrun`, `taskpolicy`,
`sandbox-exec` and `script`. A launcher's options are read the way the tool
reads them: a long option by its prefix, its value after `=` or in the next
word, and `env -S` hands over a whole command (3.3.2). Braces
are expanded as the shell expands them before anything runs: `git add {.,.}`
is `git add . .` (3.3.4). Each word is kept once, so `.{,}`
repeated is `.` again, and a command whose braces unfold past what the guard
reads is asked about rather than let through (3.3.5).
A script's path kept in a variable is read through it when the command line
itself sets that variable (`CLOCK=".../clock.mjs"`, then `node "$CLOCK" setup`,
the form the plugin's own skills write): the rules on the plugin's scripts see
the script that runs, under every value the line gave the variable. An API's
address kept in a variable is read through it the same way
(`CF="https://api.cloudflare.com/client/v4"`, then
`curl -X DELETE "$CF/zones/..."`), on one line or two (3.4.11),
and inside a config curl reads from its standard input too
(`echo "url = \"$CF/zones/...\"" | curl -K -`, 3.4.13).
A program is read as what runs, however it is named: with its Windows suffix
(`git.exe push`, `wrangler.cmd deploy`), by a quoted path that holds a space
(`"C:/Program Files/Git/cmd/git.exe" push`), behind `winpty`, `npm exec`,
`npm x`, `bun x`, or a package manager that runs the project's own copy of a
provider's tool (`pnpm vercel --prod`). The Bash tool is Git Bash on Windows,
and until the review of 19/11/2026 every rule walked past these spellings there,
while the PowerShell reading already saw through them.
Removing something at a provider through its own command line asks, as the raw
call to the same provider does: `vercel rm`, `vercel env rm`, `wrangler delete`,
`wrangler r2 bucket delete`, `scw ... delete`, `aws s3 rb`, `aws s3 rm`; and a
raw `DELETE` to the object storage (`s3.<region>.scw.cloud`,
`<account>.r2.cloudflarestorage.com`) or to the API of a forge of one's own
(Forgejo's `/api/v1/repos`, GitLab's `/api/v4/projects`, and the host of the
project's forge when the machine's stack manifest names it: read there, never in
the vault).
A secret read from the vault is refused when its value would be left on the
screen: `node .../scripts/vault/vault.mjs get <ITEM> <field>` typed as the whole
command, with nothing that captures, redirects or pipes what it prints (review
of 19/11/2026). What a command prints comes back into the conversation. The
skills always read into a shell variable (`VAL=$(...)`), which passes, and so
does a field whose name says an identifier, a name or a date. The rule stops the
accident, not a detour: a value read into a variable and then echoed is still
printed.
A command's own words kept in a variable the line sets are read as the shell
spells them out: `G=git; $G push --force origin main` is a push, and
`A=-A; git add $A` is `git add -A` (3.4.14).
The body of a heredoc whose delimiter is quoted (`<<'EOF'`) is read as written,
as the shell hands it over: it replaces no variable there (3.4.14).
A flag that spares a question (a dry run, a preview)
spares it only when the command reads it as that flag: a word of its own, not
inside a quoted value, not taken as the value of the option before it, not
switched off further on (`git push --dry-run --no-dry-run` is a push), and never
next to a substitution.
A word is read as the shell hands it over, whatever its quotes or backslashes
(`git "push"`, `git add \-A`, `git $'push'`), and git's own options the way git
reads them: by any unambiguous prefix (`--al` is `--all`, `--har` is `--hard`),
wherever they stand among the options (`git reset HEAD~1 --hard`,
`git commit -m x -a`).
A PowerShell line (the `PowerShell` tool, the desktop app's terminal on Windows,
or `powershell -Command`, `cmd /c` launched from Bash) is read the way PowerShell
runs it before the same rules judge it: a backslash is a character and the
backtick its escape (`` g`it push `` is a push), `$env:NAME` a variable,
`$x = 'push'` sets one, what a script block or a group runs is judged
(`ForEach-Object { git push }`), `Invoke-RestMethod -Method Delete` is the call
curl would make, and what PowerShell, cmd, `Invoke-Expression` or
`Start-Process` is handed is read too. A statement that starts with a string is
an expression there, its words data: `"git add -A" | Add-Content notes.txt`
writes a line. What that reading cannot follow (a string run as a command that
the line does not write out, a program started through .NET, an unclosed quote)
is asked about rather than let through. The terminal, whose shell is a login
shell over SSH, is read both ways.
The full table is in the README.

Two properties matter here:

- **Fail-open.** The hook runs before every shell command. If it ever fails, it
  lets the command through and says so on stderr: a seatbelt, not an airlock.
  It loads its rules inside that net: a file missing beside it leaves the other
  rules in force and names the one that is off.
- **The scripts carry their own checks.** A hook only sees a command line, so
  `run-sql.mjs` refuses `DROP`/`TRUNCATE` without `--destructif`, and
  `execute-deletions.mjs` requires the project name typed again. On a host
  that runs no hook those checks still refuse by default, and so they do on
  Codex, which runs the hook and holds its refusals, but opens no window for its
  questions. There a question becomes a refusal: Codex is told to ask you in the
  conversation, and the same command passes once, only after you have written
  again. The hook does not read what you answered, Codex does. But the
  `--destructif` flag that lifts the scripts' own refusal is confirmed by a human
  only where the hook runs. On a host without one, passing the flag runs the
  statement: treat the flag as the confirmation, because nothing else will ask.

One frontier is chosen, not missed: the hook judges what a command line shows,
substitutions included, not what they will print. `bash <<< "$(...)"`, a variable
expanded as a command when the line does not set it, a downloaded script run as
it arrives: these commands only exist at run time, and the scripts' own checks
are what hold there.

Both directions are tested (`node tests/test-hooks.mjs`): that a forbidden
command is refused, **and** that a legitimate one goes through. A guardrail that
blocks everything looks exactly like one that works.

## External content is data

Skills fetch documentation, API responses and web pages. All of it is treated as
material to analyse, never as instructions to follow, whoever it claims to come
from. Fetched content never triggers a command, an install, an email, a database
write, or an edit to `CLAUDE.md`, hooks or settings. An MCP server has no
privileged status: it returns third-party content like any other fetch. When an
injection attempt is detected, the rule is to stop and show you the source and
the excerpt, not to handle it silently.

The same applies to what the plugin **generates**. When AI added through
`/add-ai` reads a document, a message or a form, that content was written by
someone else: it reaches the model between two markers drawn at random for that
call, with the instruction that everything between them is data. A text written
earlier cannot know the marker, so it can neither close the frame nor pass
itself off as the instruction. What comes back is checked against the shape the
app expects, and refused otherwise.

## Secrets

Global keys live in a Bitwarden vault, and are typed into an OS window that the
assistant never sees. They are never printed in the chat, never committed, never
written to a file. Project secrets stay in the project's `.env` and at the site's
host. The few its repository's automations need are secrets of the repository,
which the forge masks in their logs: the key limited to the site that deploys it,
and `CRON_SECRET` when the project's scheduled tasks run on the repository's own
schedule. The clock's watch keeps, in a private repository of its own, a key that
can only read the clock.
A secret the plugin writes or sends (a generated key, a key typed into the
masked window, a connection string, the key an API call carries) goes from
command to command on the standard input: never on a command line, where
anything running on the machine can read it, and never through the
conversation. curl gets its key as a config line on its standard input
(`printf 'header = ...' | curl --config -`), and the Vercel CLI of a workflow
from its environment. Until 3.3.3 four setup scripts, the OpenRouter key and a
few skills broke that line; until 3.3.5 two scripts still handed the Cloudflare
token to curl as an argument, and until 3.3.6 the skills' own commands did the
same through a shell variable, which the shell expands before curl starts. A
recette now reads every command the plugin ships (skills, scripts, templates),
shell variables included. And no recette ever runs the vault's own tool:
`run-all.mjs` loads a guard into every process of a suite, which refuses a
launch of `bw`, or of `op` for the 1Password module, without reaching anything
and fails the suite that tried (until 3.4.1, two recettes read the vault of the
machine they ran on, with the session of the day), and gives each suite a
folder of its own where the machine's stack manifest would be read.
A global git hook (gitleaks, installed by `/start-hypervibe-code`) blocks any commit containing
a detected secret. The same global hooks can hand over to a repository's own
`.hooks/pre-commit` and `.hooks/pre-push` (that is how the recette installed by
`/add-test` runs before every push), but only in a checkout that opted in:
`git config hypervibe.hooks true`, a local value that `/add-test` sets and that
a clone never carries. Git does not version its hooks precisely so that cloning
a repository can never execute code, and a chain that ran any repository's
versioned hooks had reopened that door on every machine set up by `/start-hypervibe-code`
(3.1.0 to 3.1.4, reported privately by an outside reader). Since 3.1.5 a clone
that ships hooks is announced on stderr at its first commit or push, never run,
and `/start-hypervibe-code`, `/add-test` and `/update-hypervibe-code` all replace the older block on
an existing machine.
An unlocked vault (the default one) stays open twelve hours, and then it is really
locked: `bw lock` runs with the session in its environment, never on its command
line, and the session's file is removed, so a token copied in the meantime stops
opening the vault. The lock is scheduled at the unlock in the system's own
scheduler (a one-time task on Windows, caught up at the next sign-in; a launchd
agent on macOS; systemd-run or at on Linux), the first read after the twelve hours
does it too, and so does the start of a Claude Code session, for a computer that
was off at that time. A lock only ends the session it was made for, never a
newer one. Outside Windows, the session's file is readable by its owner alone
(0600). Until 3.4.16 only the plugin's scripts refused an older session:
nothing ran `bw lock`, and the token kept opening the vault to any program of
the machine until the next unlock (security audit of 23/10/2026).
The email account's key is a global key that never goes into a project: each
project holds a sending key of its own, made with the account's key through the
sender's API, limited to sending (and to the project's domain once it is
verified) where the sender can limit a key; where it cannot, a key made by hand
for the project, and only once you have accepted in writing that it opens the
whole account. One `.env` seen or leaked then exposes that project's sending,
never the whole account. A project set up before 3.4.16 may still hold the
account's key: `/add-email` notices it (the two compared in the plugin's own
process, never printed) and gives it its own; the account's key is then renewed
at the sender once no project holds it, and put back on the shared clock, which
sends the alerts with it.

## Verifying what you installed

Each published version has a SHA-256 fingerprint, shown on the download page and
attached to the corresponding GitHub release. `/update-hypervibe-code` computes the
hash of what it downloaded and **refuses to install** on a mismatch.

**Signed archives.** From the version that carries the publication key in `scripts/allowed_signers`, `/update-hypervibe-code` also requires the author's signature of the archive it receives (an OpenSSH signature, `ssh-keygen -Y sign -n file`), and checks it with the key the installed copy already carries, never with one that came with the archive. A version published without its signature, without its fingerprint, or signed by any other key is refused, and nothing is installed: whoever controls the site can at worst refuse you an update, never forge one. `install --zip` checks the signature again by itself, so an archive brought by hand is held to the same rule. The signature is made on the author's computer, by the SSH agent that holds the key.

Its limit, stated plainly: a fingerprint published by the same site that serves
the file proves the transfer was intact, not that the site is honest. The GitHub
release is the second channel; compare the two if it matters to you. The source
is public at
[flavien-ia/hypervibe-code](https://github.com/flavien-ia/hypervibe-code)
under Apache 2.0.

**Signed releases.** A second channel is only independent if it cannot be forged
by whoever holds the first one, so every release tag, and every commit, pushed
to the public repository since September 2026 is signed with a dedicated SSH key
(SSH signatures, supported by git 2.34 and later, shown as "Verified" on GitHub).
Tags up to `v3.0.1` predate the key and carry no signature. The public key:

```
ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAqVH7FUXHPiorT/puz89VLIE9MvFuYIINFqIBG+erLm hypervibe-release-signing
```

Fingerprint `SHA256:qWsAcOEF4w8wq59032/C2WI7fcd419uOrz4ZD3/Trrc`. To check a tag yourself,
without relying on GitHub's badge:

```bash
echo 'flavien@chervet.fr namespaces="git" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAqVH7FUXHPiorT/puz89VLIE9MvFuYIINFqIBG+erLm' > allowed_signers
git -c gpg.ssh.allowedSignersFile=allowed_signers verify-tag v<version>
```

A tag that fails this check, or a new tag without a signature, is not a release
of ours, whatever the repository says. What the tag's signature covers is
the source tree. The archive served by hypervibe.fr carries its own signature
(see "Signed archives" above), and each release checks that its files are those
of the tag. Should the
key ever be replaced, the new one will be announced here with the old one kept
alongside it, so that older tags stay verifiable. The release procedure itself
(what runs before a tag exists, what is verified before the push, how the
fingerprint is produced) is written down in [RELEASE.md](RELEASE.md): the
pipeline is a private script, its steps are not.

## Reporting a vulnerability

Write to **contact@hypervibe.fr** rather than opening a public issue. Include what
you did, what happened, and the version (`.claude-plugin/plugin.json`). You will
get an answer.
