---
name: update-hypervibe-code
description: Update the Hypervibe plugin to the latest published version. A marketplace install is updated by Claude Code's own commands, offered here; a zip uploaded in the Claude app is updated here (download, verify, swap). Also turns the updates that install themselves on or off. Use when the user says "/update-hypervibe-code", "update hypervibe", "mets a jour hypervibe", "is there a new version?", "which version is running?", or asks whether their plugin is up to date.
compatibility: "Agent Skills standard (Claude Code or Codex). Requires Node.js 18+. No account and no API key: the plugin is open source, the published version is read from the public repository and the archive is downloaded without a token."
---

# Update Hypervibe

Updates **this plugin** to the latest published version.

Hypervibe is installed in one of two ways, and only one of them needs you:

- **Marketplace install** (`/plugin marketplace add flavien-ia/hypervibe-code`): Claude Code updates the plugin with its own commands (by itself only when the person turned that on for this marketplace: it is off by default). Replacing files behind its back would put it at odds with its own registry. You offer those commands and stop.
- **Manual upload** (the zip from hypervibe.fr, dropped into Claude Desktop): Claude Code never updates it. That is the case this skill exists for, and the one where new versions can install themselves (see "Updates that install themselves").

The mode is read from Claude Code's own registry, never guessed.

## Progress reporting

The audience may not be technical. Plain sentences, no jargon: "I am checking whether a newer version exists", "I am replacing the plugin files", never "unzip" or "backup directory" without explaining.

## Step 1 - Check

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/update/update-hypervibe.mjs" check
```

Then, silently, whether the installed plugin still has all its files:

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/plugin-check.mjs"
```

`intact: false` (exit 1), or this command failing with `Cannot find module` → the installation is damaged (on Windows, usually an antivirus that deleted scripts of the plugin). Say so with the `missing` files. With `mode: "manuel"` and a `publishedVersion` that is not older than `localVersion`, offer to go through Steps 2 and 3 even when no newer version exists (`updateAvailable: false`): downloading and installing the published version puts every file back; on the yes, do it, and that case does not STOP below. Otherwise (a marketplace install, a version newer than the published one such as a beta, a download or an install refused) give the remedy of `message`: reinstall the plugin by hand, from the archive the user installed. Never install an older version to repair a newer one. On Windows, say in either case that an exclusion for the plugin's folder in the antivirus comes first, or the files will go again.

Then, silently too, whether the plugin is still installed under its former name:

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/update/former-plugin.mjs"
```

- `found: []` → say nothing.
- Otherwise the plugin is still installed under its former name (`hypervibe`, until 3.4), next to this one: both run, with two sets of commands and two guards, the older one by its old rules. Say it in one or two sentences, with its `version`, and ask the person to remove it: `remove` says what they do (a command they type in Claude Code, or the Plugins screen of Claude Desktop), then they restart Claude. `enabled: false` → it is turned off and runs nothing: say it can be removed, no hurry. Their projects, vault and scheduled tasks do not live in the plugin: nothing is lost. The person removes it: never remove it yourself, neither its folder nor its line in Claude Code's registry.

Read the JSON of `check`:

- `offline: true` → *"I cannot reach the update server right now, try again a little later."* **STOP.**
- `mode: "marketplace"` → Claude Code owns the update. Report the versions. With `updateAvailable: true`, offer to run the two commands of `commands`, in their order (the first only refreshes the list, the second installs), and run them on the yes; then ask for `/reload-plugins` or a new conversation. If `updateAvailable` is false, run Step 3b (the rules), the hooks-chain step (Step 3c - Close the hooks chain), Step 3d, Step 3f and Step 3i first. **STOP** (do not download anything).
- `updateAvailable: false` → *"Your plugin is already up to date (version `localVersion`)."* Run Step 3b (the rules), the hooks-chain step (Step 3c - Close the hooks chain), Step 3d, Step 3f and Step 3i, then **STOP.**
- `updateAvailable: true` and `mode: "manuel"` → announce: *"A new version is available: `publishedVersion` (you have `localVersion`). Shall I download and install it?"* Wait for the yes.

## Step 2 - Download

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/update/update-hypervibe.mjs" download
```

The JSON gives `file` (the archive, in `~/.hypervibe/updates/`), `signatureFile` (its signature, next to it), `version`, `files`, `sha256`, `sha256Verified` and `signatureVerified`.

**The download verifies itself, twice.** The script compares the hash of what it received against the fingerprint the site publishes for that version, then checks that the archive is **signed by the author**, with the public key this installed copy carries (never a key that came with the archive). It keeps the archive only when both hold, and otherwise returns `ok: false` with a `reason` rather than handing you an archive to install:

- `sha256-mismatch`: the download does not match what was published.
- `signature-absente`, `signature-fausse`, `signature-illisible`: nothing proves the archive comes from the author (no signature published with it, a signature by another key, or a signature that does not read). Above all, **never install it by another way**, even if its fingerprint looks right.
- `sha256-absent`: the site published no fingerprint for that version.
- `version-changee`: a version is being published at that very moment; offer to retry in a few minutes.
- `cle-absente`, `verificateur-absent`, `ssh-keygen-absent`, `ssh-keygen-ancien`: this computer cannot check the signature; pass on the `message`, which says what to do.

In every one of these cases, **stop**: say plainly that nothing was installed, and pass on the `message`. Do not retry blindly, do not install anyway.

⚠️ **Compare `version` with the `publishedVersion` of Step 1.** The repository announces the release, the site serves it; on the rare occasion the two disagree, the download is the one telling the truth. If they differ, say so plainly and offer to retry later rather than installing something the user did not agree to. **STOP** on any failure, passing on the `message`.

## Step 3 - Install

**First, whether files of the plugin were changed on this computer** (an update replaces them): run the `verify` command below. `modified` or `added` not empty → name those files, say the update replaces the modified ones and leaves the added ones out, that a copy of each is kept outside the plugin, and wait for a yes that covers it. `intact: true`, only `missing` files, or `reason: "reference-absente"` → go on without a word.

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/update/update-hypervibe.mjs" install --zip "<file from step 2>"
```

The script checks the author's signature again (the `.sig` file next to the archive), then unpacks the archive to a temporary folder and checks it is a complete plugin **before** touching the installation in place. An archive without its signature is refused here too, whoever brought it. Only then does it move the current folder aside as a backup and put the new one in its place. If anything fails at any point, the previous version is restored on its own.

- `ok: true` → the JSON gives `version`, `oldVersion`, `backup`, `backupKept` and `desktop`. Go to Step 3b. Keep `backupKept` and `desktop` for Step 4.
- `ok: false` → nothing was replaced, or the previous version was put back. Report the `message` honestly. **STOP.**
- `reason: "retour-en-arriere"` → the archive is OLDER than the version in place: nothing was replaced. An older version brings back the defects fixed since (guardrails included). Say it in one sentence with both versions, and stop. Run again with `--allow-downgrade` only if the person asks for that step back explicitly, after hearing what it brings back; the answer then carries `downgrade: true`: say it once more.
- `reason: "files-changed"` or `"changes-unknown"` → only with `--unless-changed`, which the updates that install themselves pass and this step does not: here the person is there to say yes.
- `reason: "plugin-dir-refuse"` → `--plugin-dir` is for the recettes only: never pass it here, the plugin's folder is the script's own.

**What changed since the installation.** When the person asks whether their plugin is the version the author signed, or what changed in it, run:

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/update/update-hypervibe.mjs" verify
```

It compares every file in place with the signed archive of that version (the one `install` keeps, its signature checked again; or the one the site serves, when it is the same version) and changes nothing. `intact: true` → say it in one sentence. Otherwise give its `message`, then the `modified`, `missing` and `added` files: a finding, never a blocking. Going back to the signed version is a new install of that version. `reason: "reference-absente"` → no signed archive of this version on the computer and the site serves another: pass on the `message`.

## Step 3b - Bring the rules in step

The plugin writes a managed block of rules into `~/.claude/CLAUDE.md`. Until now it was only ever synced by `/start-hypervibe-code`, so an installed machine kept the rules of the day it was set up: a rule shipped with a mistake stayed wrong, and new rules never arrived. Run it here, right after a successful install, and also when Step 1 finds the plugin already up to date (marketplace or manual): a plugin uploaded by hand in Claude Desktop, or updated natively by Claude Code, arrives without this step having run. The script is idempotent and safe to run again:

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/update-global-claude-md.mjs"
```

One JSON line comes back. Mention only what is not empty, in one sentence, in the user's language: rules added, updated, removed. **If `keptEdited` is not empty, name those rules**: they have a newer version, but the user's own wording was kept.

**A rule that names an old copy of the plugin (`stalePaths`).** A rule that differs from the plugin's wording only by the plugin's folder is no longer taken for the user's own: it is updated like any other, and lands in `updated`. A rule kept as the user's that still names the folder of a plugin version (`stalePaths`: its `id` and the `paths` it names) is another matter: it sends Claude to an old copy of the plugin, which may still be on disk and run without anyone noticing. Never say "your wording is kept" alone for it. Say which rule names which folder, that this folder is a former version of the plugin, and offer to put the plugin's current wording back (what the user added to that rule is lost: show both texts first). Only on a yes:

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/update-global-claude-md.mjs" --reset <id>[,<id>]
```

**The permissions that name an old copy of the plugin.** When the user answers "yes, and don't ask again" to a command, Claude Code keeps that command in its own settings, the plugin's folder included: under a folder that carries a version, the permission stops matching at the next version, or keeps allowing the scripts of an old copy. The plugin never writes Claude Code's settings, these permissions included: it only looks for them (a read):

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/rules/stale-permissions.mjs"
```

`stale` empty → say nothing. Otherwise say, in one sentence, how many permissions still name a former version of the plugin, and show each `rule` and what it `becomes` (the same permission, on the folder of the version that runs). Never change them yourself, nor offer to: the person removes each old one in Claude Code with `/permissions` (the next "yes, and don't ask again" writes the new one), or edits the file named in `file` by hand.

⚠️ **If `movedToProject` is not empty, say so and give the command, whatever folder we are in.** Those rules left the global block because they belong to a web project, and until the user writes the project block into each of their existing repositories, **they apply nowhere**. The gap is invisible: the rules simply vanish from `~/.claude/CLAUDE.md`. Reported on 2026-08-21 by a user who watched seven rules disappear with no way to know he had to go and fetch them:

> Those rules now live in your projects rather than in every session. In each existing web project, run: `node "<PLUGIN_DIR>/scripts/rules/update-project-claude-md.mjs"` (replace `<PLUGIN_DIR>` with the real path). New projects get the block on their own.

**The rules of the current project, every time, even when `movedToProject` is empty.** A project keeps the rules of the version that created it until this runs. If the current folder is itself a web project (`package.json` with `next`, and a `CLAUDE.md`), look first, without writing:

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/rules/update-project-claude-md.mjs" --dry-run
```

`result: "no-change"` → nothing to do, say nothing. Otherwise say in one sentence what changes (`added`, `updated`, `retired`), offer to bring its project rules in step right away, and run it only if the user agrees:

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/rules/update-project-claude-md.mjs"
```

## Step 3b bis - Adopt the resource manifest in existing projects

Recent plugin versions record every cloud resource a project owns in `.hypervibe/resources.json` (the **resource manifest**), at the moment the resource is created. Backups and deletion read it first, instead of guessing resources by name - the guessing is what used to make a backup silently skip a bucket named differently from the project. Projects created before this mechanism have no manifest: this step catches them up, the same way Step 3b catches up the rules.

If the current folder is a web project (`package.json` with `next`) **without** `.hypervibe/resources.json`, offer to adopt it. If the user agrees:

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/manifest/manifest.mjs" adopt --project-dir "<project-root>"
```

This is a **dry run**: it derives resources from the project's own identifiers (database host, storage variables, the link the host's own tool left in the folder, git remote, the configuration of a project's own worker, public URL) - never from name similarity - and touches nothing. Present what it found, in plain language, with each `source`, and what it could not record (`notRecorded`: a site, a database or a repository whose module could not be opened or did not recognise it, a zone that is not the project's), each with its reason. Then, only after the user confirms:

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/manifest/manifest.mjs" adopt --project-dir "<project-root>" --write
```

Three things to say around it:

1. **The file is meant to be committed** (never gitignored): it holds identifiers only, no secrets, and documents the project's infrastructure.
2. **Adoption only sees what the project itself declares locally.** Resources with no local trace (a cron on the shared clock, a domain zone the env does not mention, a storage bucket whose credentials are kept elsewhere) are not found - list what obviously might be missing and offer to record them with `manifest.mjs add` (the `_track-resource` skill documents kinds and fields). Better an explicitly incomplete manifest than a guessed one.
3. **Other existing projects need the same pass**: adoption runs per project. Mention it once, with the command to run from each project's folder.

If the current folder is **not** itself a web project, do not stop at that: it may be an **umbrella folder** holding several sub-projects (a parent directory with `site/`, `cockpit/`, `protos/<name>/`, each being its own repository). Look one and two levels down for folders that are **their own repository** (they contain `.git`, plus a `package.json`), list what you find, and offer to adopt each sub-project - each gets its own manifest at its own root, through the same dry-run then `--write` flow. A folder with a `package.json` but no `.git` of its own, sitting INSIDE a repository (e.g. `apps/web`), is an app of a **monorepo**, not a sub-project: the monorepo takes ONE manifest at its repository root, and the adoption runs from anywhere inside it (the tool anchors at the root on its own). The rule to state plainly: **one manifest per repository root, never in the umbrella folder** - the umbrella owns nothing, its sub-projects do. This nesting is exactly how existing projects get missed: a tour that only looks at the top level walks straight past them. If nothing is found at any level, mention that each existing project can be adopted by running the command from its folder, and move on.

## Step 3c - Close the hooks chain on this machine

Until 3.1.4 the global git hooks written by `/start-hypervibe-code` ran the versioned `.hooks/pre-commit` and `.hooks/pre-push` of ANY repository, a clone included, which is exactly what git's own hooks are never versioned to prevent. The block now runs a checkout's hooks only after a local opt-in (`git config hypervibe.hooks true`, set by `/add-test`, never cloned). An installed machine keeps the old block until something rewrites it, so run this right after the install, and also when Step 1 finds the plugin already up to date (marketplace or manual: a plugin uploaded by hand or updated natively arrives without this step; idempotent, a few milliseconds):

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/ensure-hooks-chain.mjs"
```

`REFRESHED` means the old block was replaced in both global hooks; `OK` means the machine was already closed; `INSTALLED` means the pre-push chain was missing and is now in place; `FOREIGN` means a pre-push that is not Hypervibe's exists and was left alone (say so, in one sentence). `LOCAL` means this machine has no machine-wide git hooks (the secret scan was never installed by `/start-hypervibe-code`): there is nothing to close, and **nothing was written, nothing was trusted**. Say it in one plain sentence (*"this computer has no machine-wide git hooks, so there was nothing to close here"*), never as an unexpected result, and never as "the hooks of this repository were set up". Then, if the current folder is a repository equipped by `/add-test` (it has a `.hooks/pre-push`), tell the user that its hook is now inert on this machine until they opt in, and offer the command `git config hypervibe.hooks true`. Run it only if they agree: it is their decision, per checkout. After `LOCAL`, that opt-in alone runs nothing (no chain hook exists on this machine): offer `/start-hypervibe-code` instead, which installs the secret scan and the chain, or, for this repository only, `node "$PLUGIN_DIR/scripts/ensure-hooks-chain.mjs" --trust` (the guardrail asks first). Only with the user's agreement.

## Step 3d - Bring the shared clock in step

The shared clock is what `/start-hypervibe-code` sets up on the user's account to wake the scheduled jobs: it runs the database backups, the quota alerts and the projects' scheduled tasks. Installing a new plugin never touches it, so a machine can run the newest plugin and an old clock for months. And its code changes only when asked, here or in `/start-hypervibe-code`: registering a job never brings it up to date on the way. Check it after a successful install, and when Step 1 finds the plugin already up to date (the plugin files may have moved forward while the clock stayed behind, for instance after a manual install):

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
CLOCK="$PLUGIN_DIR/scripts/clock/clock.mjs"
node "$CLOCK" update --machine --dry-run
```

`--machine`: the shared clock, the one of this machine, whatever folder this skill runs in; every command of this step carries it. The dry run never creates a clock and changes nothing. One JSON line comes back, with an exit code:

- **exit code 7** on this dry run → there is no clock to bring in step from here (the account has none, or its clock keeps its registry on the machine that set it up, which is the one that brings it up to date): say nothing.
- `behind: false` → the clock already runs this version's code: say nothing (`workingCopy: "refreshed"`, when present, only says this machine's copy of the clock was brought in step with it; `"stale"`, after the dry run, says that copy is behind and is brought in step by the real command, which changes nothing of the clock).
- an error whose `reason` is `ahead` → the clock already runs a NEWER version of its code than this plugin (another machine, whose plugin is more recent, brought it there): nothing to bring in step and nothing to run. Say nothing, unless this skill just failed to install the latest version: then one sentence, the clock is ahead of the plugin on this machine.
- `behind: true` → the clock runs an older version of its code (`reasons` lists what is behind). Say so in one sentence, and what bringing it up to date fixes when `fixes` is not empty (in plain words, from each `message`; for the storage bug: *"your storage alert only looked at the largest bucket instead of the whole account"*). Then say that bringing it in step **redeploys the clock on the user's account**, and run the real command **only once the user agrees**; the guardrail asks for confirmation at that moment, and that question is the same yes (3.1.6):

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
CLOCK="$PLUGIN_DIR/scripts/clock/clock.mjs"
node "$CLOCK" update --machine
```

- `updated: true` → one sentence: the shared clock now runs this version of the plugin (`tookOver: true`, when present, only says this machine made its own working copy of the clock on the way). If `confirmed` is `false`, say instead that the new code was sent but could not be confirmed at the clock's provider yet: `node "$CLOCK" status --machine` tells in a moment whether the clock is in step (`upToDate`). The same run settles what an earlier version left its own way (the clock's alert address becomes the clock's own, its administration key moves from the machine's environment to the vault): nothing to say, unless the answer's `adminKey` is `vault-closed` or `failed`, in which case running a task by hand may be refused until `/start-hypervibe-code` is run again.
- **exit code 2 or 3** → the vault is closed: follow **`_ensure-vault`**, then run the check once more.
- any other error (`error`, with `reason` and `procedure` when present) → pass on `error`, and when the answer names a `procedure` (a section of the clock's setup sheet: the sheet's path from the plugin's root, then `#` and the section), read that section at `$PLUGIN_DIR/<that path>` and say what it asks in plain words. Say the clock keeps its previous version until the next update. Never hold the rest of the update on it.

**A project on a clock of its own.** When this skill runs in a project's folder whose stack chose another clock (`node "$PLUGIN_DIR/scripts/clock/clock.mjs" status --project-dir "<that folder>"` answers `chosenBy: "project"` and another `provider` than the shared clock's), that project's tasks are brought up to date apart, and said as such: never as the shared clock's. `node "$PLUGIN_DIR/scripts/clock/clock.mjs" update --dry-run --project-dir "<that folder>"` says which of the project's own files are behind (`reasons`); with the person's agreement, the same command without `--dry-run` rewrites them in the project (`files`, `pending: "publication"`): a change of the project's repository like any other, committed by name and published, after which the clock runs them in their new form. Nothing behind: say nothing.

**The quota watch's part of the database account.** Unless the dry run answered exit code 7 (no clock to work on from here), check it, whatever the clock's version: a watch registered by an earlier version may name no part of the database account to read, and a database provider may then refuse to list the account's databases: the watch reads none, so it sees no overage either.

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/clock/clock.mjs" jobs --machine
```

The watch is the job whose `project` is `null` and whose `module.job` is `usage`. No such job, or its `module.target` already carries a `dbScope` → nothing to do, say nothing. Otherwise read the part of the account the database facade knows:

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/db/db.mjs" scope
```

`settled: true` with an `id` → say in one sentence that the quota watch did not know which part of the database account to read and that you record it, then register the watch again, as listed (same `task`, `schedule` and thresholds), with `"dbScope":"<id>"` added to its `module.target`; the guardrail asks, and that question is the yes:

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
printf '%s' '<the listed watch, as JSON, with "dbScope":"<id>" in module.target>' | node "$PLUGIN_DIR/scripts/clock/clock.mjs" register --machine
```

`registered: true` → done, nothing more to say. Anything else (`settled: false`, `id: null`, an error) → nothing certain to record: say nothing (choosing a part of the account among several is `/start-hypervibe-code`'s business). Never hold the rest of the update on it.

## Step 3e - Repair the code check of the current project

Projects made by `/bootstrap` before 3.4.5 may have a broken code check: `pnpm lint` stops on "ESLint couldn't find the plugin eslint-plugin-react-hooks", because pnpm 10 and later no longer put ESLint's plugins at the project's root. If the current folder is a web project (`package.json` with `next`), diagnose it (nothing is written):

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/repair-lint.mjs" --project-dir "<project-root>"
```

- `needed: false` → say nothing.
- `needed: true` → say it in one sentence (with `reachable: true`, the check works today only thanks to an older install, and the next reinstall would break it), then what the repair does: one block in `pnpm-workspace.yaml`, the same setting in `.npmrc` when the project's version of pnpm reads it only there (an older pnpm 10, `reason: "npmrc-missing"`), then a reinstall of the project's dependencies (about a minute; the lockfile does not change). Run it only if the user agrees:

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/repair-lint.mjs" --project-dir "<project-root>" --write
```

`repaired: true` → the code check works again, and the files to commit are the ones `commit` lists (`pnpm-workspace.yaml`, `.npmrc`, or both: offer to commit them by name). `repaired: false` after a reinstall → say so plainly, the code check still stops: nothing more is tried, and the files written stay to look at. `note` present → no dependencies are installed here: the block is in place, and the next `pnpm install` finishes the job. `ok: false` with `step: "install"` → pass on `detail`: the lockfile is probably not in step with `package.json`; a `pnpm install` run by the user brings it in step, then the same command again.

Other projects made by `/bootstrap` need the same pass: mention it once, with the command to run from each project's folder.

## Step 3f - Close the admin space of existing projects

Until 3.4.17, the admin space that `/add-auth` creates was protected by its layout alone. Next.js renders a layout and its page at the same time: when the layout sends a visitor without a session to the sign-in page, the content of the page, already prepared, leaves with that redirect. A browser shows nothing, a plain request reads it all. 3.4.17 fixed what the plugin writes and taught `/security` to find the defect, but a project built before stays exposed until it is repaired, and its CLAUDE.md keeps teaching Claude the old pattern for every new admin page. This step offers the repair for every project of this machine that needs it.

The same pass repairs a second defect, in the same projects and with the same agreement. From 3.3.11 to 3.4.18, the sign-in pages, the notification bell and the click on a system notification checked the address a link brings back to (`?callbackUrl=`, a notification's link) with a pattern on its raw text. A browser drops tabs and line breaks before reading an address: `/%09/evil.com` passes the pattern and leads to another site, right after signing in. 3.4.19 reads that address with the URL reader (`internalPath`). The script rewrites the old lines where they are still the templates' own, word for word, and never another one.

The same pass repairs a third defect, in the same projects and with the same agreement. Up to 3.4.22, the limit on sign-in attempts (5 per address in 15 minutes) lived in the API route of NextAuth (`src/app/api/auth/[...nextauth]/route.ts`), which answered the sixth attempt itself in a way next-auth's sign-in cannot read: the sign-in button stayed frozen and no message appeared (reported on 02/11/2026). 3.4.23 moves the limit into `authorize()` (`src/server/auth.ts`), gives the route back to NextAuth's own handlers, and the sign-in forms say "too many attempts" and always give their button back. The script rewrites these files only where they are still the templates' own, word for word, and never another one; the route never loses its limit before `authorize()` has it.

Run it after a successful install, and also when Step 1 finds the plugin already up to date (marketplace or manual): the update that brought this step ran the text of the previous version, which did not have it, so the projects are caught up by the next `/update-hypervibe-code`.

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/repair-admin-gate.mjs" --scan --cwd "$(pwd)" --redirects --login-limit
```

`--redirects` and `--login-limit` (on every call of this step) add the return address and the sign-in limit to the repair. It looks at the current folder and its project, and at the folders where this machine keeps projects, one and two levels down (never the whole disk). It writes nothing and prints one JSON line.

- `needed: 0` → one sentence (*"None of your projects has an admin space or a sign-in link left open, nor a sign-in that freezes."*), then the other copies below (`otherCopies`), then the lines left to `/security` below (`openRedirect`, then `loginLimit`), then go on.
- `unreadable` not empty → name those folders in one sentence: they were not looked at. Never stop on them.
- Otherwise, list each project of `projects` whose `needed` is true, in plain words, one line each: its `name`, its folder (`dir`) and the number of pages to correct (`counts.toFix + counts.manual + counts.review`), adding *"its CLAUDE.md still teaches the old rule"* when one of its `claudeMd` entries says `outdated` or `edited`, and *"and N sign-in or notification links to make safe"* when `counts.redirect` is above 0, and *"and N sign-in files to correct"* when `counts.login` is above 0. Then say what happens today, in one sentence each, only for what the list holds: *"A page of the admin space can let its content be read by someone who asks for it without being signed in: a browser shows nothing, a simple request reads it."*; *"A trapped link can send someone, right after they sign in, to another site that copies yours."*; *"After five failed sign-in attempts, the sign-in button freezes and says nothing: the person thinks the site is broken."* Then ask which projects to repair, offering every one of them (a multiple choice when they fit in one question, otherwise the numbered list and an answer in words: all of them, or their numbers). **Nothing is written before that answer.** A project left out stays as it is: say it once.
- **A project with `copies`** is one repository with several working copies (folders made by `git worktree add`, each on its own branch): it is ONE project, never one line per folder. Its line names the branch of `dir` (`branch`), the copy offered first: the one on the branch the site deploys from (`productionBranch`, read in the repository's own files: its remote's default branch, otherwise `main`, then `master`; `productionFrom` says which; `firstCopy` says why that copy comes first). The project's `needed`, its counts and the repair are that copy's alone: a repair reaches the live site only through that branch. When `productionBranch` is null, say that the branch the site deploys from could not be read, and ask which copy holds it before repairing.
- **The other copies that still have the old pages** (`otherCopies`, on any project of `projects`, `needed` or not; the scan's `otherCopies` counts the projects that have some): one line per project, never one per folder, after the list above: *"<name>: N other working copies of this project still have the pages from before (<their branches>)"*, then what their `state` says: `merged`, *"with nothing pending, and already in <containedIn>"*; `work`, *"with work in progress"* (`uncommitted` true: files not saved yet; `contained` false: commits that <containedIn> does not have); `unread`, *"I could not read whether they hold work in progress"*. Then: *"They are not what is online. Each can be brought up to date from <containedIn>, or removed once it is of no use."* Never offer to repair them, to write in them, or to remove them: this step only says it, and the person decides (a copy with work in progress is theirs to finish first).
- **The return address after signing in** (`openRedirect`: the number of projects concerned, each project's `openRedirect` naming its lines, and `copies[].openRedirect` counting a copy's): a line with `fix: "auto"` is the templates' own, and is part of the repair above (`counts.redirect`). A line with `fix: "manual"` (changed by hand, or the form before 3.3.11 that follows the address as it comes) is never rewritten by this step, it is only said. Name each project that has one, in one line: *"<name>: after signing in (or on a notification's link), the address carried by the link is still checked in a way that a link to another site gets through, written differently from the templates: `/security` in this project fixes it."* A project without a `manual` line is not named here.
- **The limit on sign-in attempts** (`loginLimit`: the number of projects concerned, each project's `loginLimit` naming its files, and `copies[].loginLimit` counting a copy's): an entry with `fix: "auto"` is the templates' own, and is part of the repair above (`counts.login`): the route (`kind: "route"`) and `authorize()` (`kind: "authorize"`) always go together, the forms (`kind: "form"`) on their own. An entry with `fix: "manual"` (a route, an `authorize()` or a form changed by hand, a limiter switched to the shared counter, a translated form whose messages files are written in another layout; its `reason` says which) is never rewritten by this step, it is only said. Name each project that has one, in one line: *"<name>: the sign-in limit is still answered by the API route, or a sign-in form gives its button back too early, written differently from the templates: `/security` in this project fixes it."* A project without a `manual` entry is not named here. When the same project also has a form with `fix: "auto"` while its route or its `authorize()` is `manual`, the repair above corrects the form alone and the route keeps answering the limit its old way: add on its line *"until then, after five failed attempts its sign-in page gives the button back but says that the sign-in or the password is wrong, instead of "too many attempts"."* The person must not read the right message as a sign that the limit is fixed.

Then, for each project chosen, one after the other:

1. **What will change.** `node "$PLUGIN_DIR/scripts/repair-admin-gate.mjs" --project-dir "<project folder>" --redirects --login-limit` (writes nothing). Say it in plain words: the check added at the top of each page of `pages` whose `status` is `to-fix`, the helper that check calls when `helper.status` is `would-write`, the first barrier when `middleware.status` is `would-write` (its `file`), the rule of the CLAUDE.md brought up to date, and each file of `openRedirect` with `fix: "auto"` (its `file`), where the address of the link is read by the URL reader from now on (a small function, `internalPath`, added once at the top of the file, nothing else changed), and each file of `loginLimit` with `fix: "auto"`: `authorize()` counts the attempts at its top (`kind: "authorize"`), the API route goes back to NextAuth's own handlers (`kind: "route"`), each sign-in form says "too many attempts" and always gives its button back (`kind: "form"`), and the messages files a translated form needs (`messages`) get the new sentence, nothing else in them. A `skipped` one is not written by `--write`: never announce it; its `reason` says why (the pages' own reason, or `nothing-to-fix` when no page will call the check; for the barrier, see point 4). When `uncommitted` lists files, say that they already hold changes not committed yet: committing the repair would take those changes along, and the person decides when. When `uncommitted` is `null`, git could not be asked (a folder that is not a repository, or git did not answer): it is never "nothing pending". Say it: *"I could not check whether these files already hold changes not saved yet: look at them before the commit."*
2. **The repair.** `node "$PLUGIN_DIR/scripts/repair-admin-gate.mjs" --project-dir "<project folder>" --write --redirects --login-limit`. It touches only what the diagnosis named: `await requireAdmin();` first in each `to-fix` page, with its import, and `async` when the function was not, nothing else in the page; the layout keeps its own check; and the old lines of the return address that are still the templates' own (`redirects` lists the files), nothing else in the file; and the files of the sign-in limit still written as the templates wrote them (`loginLimit` lists the files written), `authorize()` before the route. `ok: false` → pass on `step` and `detail`, name what was already written (`commit`), and go to the next project.
3. **What the script leaves to you** (`remaining`). An entry with `kind: "redirect"` (a return address written differently from the templates) or `kind: "login-limit"` (the sign-in limit written differently from the templates) is not corrected in this step: say it, and that `/security` in this project fixes it. The others are corrected by hand with the rule of `/security` (Step 3, point 2): each `manual` page (its `reason` says why) and each `review` page (a page its layout alone protects: a members' area, a role's space, an admin space outside `admin/(protected)`, or a layout whose check the script could not read for sure, which it counts as one) gets the check that `fix` names, on its first lines, before any read, nothing else changed, and never a weaker one than its layout's: `requireAdmin` is `await requireAdmin();` (from `~/server/require-admin`); `layout` is the check of the layout named in `layout` (the same condition, the same redirect), copied on the page's first lines; `admin` is the project's own admin check (`isAdmin()` from `~/server/auth` when it exists; otherwise ask the person what closes their admin space). Before closing a `review` page, make sure it is meant for signed-in people only: a public page (the home page, the pricing, a page anyone may read) stays as it is, and when in doubt, ask. A rule of the CLAUDE.md marked `edited` (the old rule, in other words) is rewritten as the current one, keeping what the person added. Show each change and apply it only on a yes. When `review` pages were corrected and the CLAUDE.md has no rule for the pages of signed-in users (`users: "absent"`), offer to add it (`_update-claude-md`, section Conventions, the line `_setup-auth-users` writes).
4. **A middleware the project already has** (`middleware.status: "existing"`, named in `file`): never replaced. When that is safe, merge the gate of `${CLAUDE_SKILL_DIR}/../../templates/auth/admin/middleware.ts` into it (the cookie check first, for the admin paths only, then its own logic, with `// hypervibe:admin-gate` as its first line so that the next check recognises it), shown first, on a yes; otherwise say in one sentence what is missing. The pages are protected by `requireAdmin()` either way. When `middleware.status` is `skipped`, no barrier is written, and its `reason` says why, in one sentence: no `/admin/signin` page to send to (`no-signin`), or a session cookie that is not the one it looks for (`next-auth-4`, a next-auth older than 5; `custom-cookie`, a configuration that renames it), where it would send the administrator back to sign-in forever.
5. **The code check.** In each app of the project (`apps[].dir`), when its dependencies are installed (a `node_modules` folder there): `pnpm tsc --noEmit && pnpm lint`, and fix what they raise. Without `node_modules`, say so: the check runs after the next `pnpm install`.
6. **The commit, offered.** The files of `commit` and the ones corrected by hand in this step, by name, each path in quotes: `git add -- <files>` then `git commit -m "<what changed, in a few words>" -- <files>`. Say it again first when one of them was in `uncommitted`. When `uncommittedBefore` (or `uncommitted` of point 1) is `null`, nothing tells whether those files held changes of the person's before the repair: say it again, and offer no commit until the person has looked at those files and said the commit may take them as they are. A project that is not a git repository has nothing to commit: say so.
7. **Putting it online, offered too.** **The repair protects the live site only once it is deployed**: until then, the site keeps the old behaviour: a request without a session still reads the pages, a trapped link still leads elsewhere, and the sign-in still freezes after five failed attempts. Say it plainly. **How this project goes online is asked first, never assumed**: `node "$PLUGIN_DIR/scripts/host/publish.mjs" --check --project-dir "<project-root>"`. `how: "repository"`: go on as written here. `how: "host"`: the site is built at its host from this machine, where a push publishes nothing and the project may have no repository at all: follow that answer's `do` in place of the push, the redeployment and the wait written here. When the project deploys from its pushes, `git push` puts it online; the guardrail asks at that moment and lists what leaves, and that question is the person's yes (so is its question on `publish.mjs` at `how: "host"`). A branch other than the one the site deploys from (usually `main`) is not online yet: say so.
8. **The proof, once online.** When the site has a production address (`node "$PLUGIN_DIR/scripts/host/host.mjs" address --project-dir "<app folder>"` gives it in `url`, read at the site's host and never taken from the local `.env`, which holds the development address; exit code 4: the site was never put into production), wait for the deployment of that commit (where step 7 went through `publish.mjs`, its answer IS that wait: `status: "ready"`; otherwise `node "$PLUGIN_DIR/scripts/host/wait-deploy.mjs" --project-dir "<app folder>" --sha "$(git rev-parse HEAD)" --timeout 600`, in the background, until `status: ready`), then ask, without any cookie, for one page that was `to-fix` (its address is its folders after `src/app`, route groups in parentheses left out; `/admin` itself when its page was one), the proof without risk of `/security` (1b):

   ```bash
   curl -s -o /dev/null -w "%{http_code} %{size_download}\n" https://<site>/admin/<page>
   ```

   A redirect of a few dozen bytes: the first barrier answered, and the page no longer leaves with it. When the project kept its own middleware without the gate, the redirect comes from the page itself and weighs a few kilobytes: count a word the page shows instead (`curl -s https://<site>/admin/<page> | grep -c "<a word of the page>"`), and 0 means its content no longer leaves. **Never print what comes back**: it may be personal data. Without a production address (exit code 4, or a host that cannot be read: say why, in its own words), say that `/security` makes the same check once the site is online.

To finish, one sentence: this repair closes the admin space, and a complete audit of each project remains the job of `/security`.

## Step 3g - Give the current project the base of the Content-Security-Policy

Since 3.5.0 the plugin writes a Content-Security-Policy into every new site (`next.config`, one marked block): a base, enforced, that blocks nothing a site loads (no plugin, no `<base>` tag, no page shown in another site's frame, forms sent to the site only), and a script policy that is only **reported**: the browser says in its console what it would block, and blocks nothing. A project made before has none. If the current folder is a web project (`package.json` with `next`), read it (nothing is written):

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/host/csp.mjs" status --web-dir "<web-dir>"
```

- `state: "block"` or `"present"` (a policy of the project's own, never touched) or `"none"` → say nothing.
- `state: "absent"` → say it in one sentence, then what the addition does, in plain words: the base protects the site against being shown inside another site and against a few injections, and changes nothing the visitor sees; the second part only watches. Run it only if the user agrees:

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/host/csp.mjs" adopt --web-dir "<web-dir>"
node "$PLUGIN_DIR/scripts/dns/human-check.mjs" csp --web-dir "<web-dir>"
node "$PLUGIN_DIR/scripts/storage/storage.mjs" csp --project-dir "<project-root>" --web-dir "<web-dir>"
```

The first writes the block and adds the domains of what the project already loads (analytics, a map, a video: `presets` lists them); the second and the third add those of the contact form's anti-robot check and of the project's files, and do nothing when the project has neither (the third answers exit 7 then: say nothing of it). A `state: "review"` names what to do by hand: pass it on. **Never make the script policy blocking here**: that is a decision for each project, after reading its reports (`/security` says how). Then offer to commit `next.config` by name, and say that the base applies from the next deployment.

Other projects made by `/bootstrap` need the same pass: mention it once, with the command to run from each project's folder.

## Step 3h - Give the current project's sign-in the site's address

Until 3.5.0 nothing told the sign-in library the site's address. On the default stack the platform does it by itself. On a host that runs the site in a container, the library answers an error 500 to every one of its routes in production: the site is online, its pages answer, and **nobody can sign in**, whatever the password (found on 20/11/2026 by the first real `/bootstrap` on such a host). A project made before on such a host stays that way until it is given its address. If the current folder is a web project with a sign-in (`package.json` with `next-auth`), read where it stands (nothing is written, no key is needed for the first answer):

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/_auth-url.mjs" --project-dir "<web-dir>"
```

- `signIn: false`, or `needs: "host"` → nothing to do, say nothing.
- `needs: "project"` and `atHost: true` → the address is given already. Read the sign-in online once (`node "$PLUGIN_DIR/scripts/_auth-url.mjs" --check --project-dir "<web-dir>"`): `ok: true`, say nothing; `ok: false`, relay what `next` says.
- `needs: "project"` and `atHost: false` → say it in one plain sentence (*"On your host, the sign-in of this site has never known the site's address: online, nobody can sign in. I can repair it: one variable at your host, then the site put online again."*), and on the person's yes:

  ```bash
  PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
  node "$PLUGIN_DIR/scripts/_auth-url.mjs" --write --project-dir "<web-dir>"
  ```

  `status: "written"`: `AUTH_URL` is at the host for production, read by the next deployment. Put the site online again the way the project goes online (`node "$PLUGIN_DIR/scripts/host/publish.mjs" --check --project-dir "<web-dir>"` says which: that script itself where the host builds the site, a push with the person's yes where the repository deploys; the guardrail asks), then read the sign-in online (`--check`): `ok: true` → *"✅ The sign-in of your site answers again."* `status: "no-address"`: the site was never put online, nothing to repair yet. `status: "failed"`: relay `reason` and `next`.
- `atHost: null` → the host's variables could not be read (a closed vault, no key on this machine): say so, and that `--check` alone tells whether the sign-in answers online.

Nothing is ever written in the project's `.env`, and neither `AUTH_TRUST_HOST` nor `trustHost` is ever set: the address given is the one read at the host. Once the plugin is up to date, a publication through `publish.mjs` gives the address by itself before it builds, and reads the sign-in afterwards: a project left out here is repaired at its next publication.

## Step 3i - The modules of the person's own

Someone may have plugged in a service the plugin does not ship (`/add-module`). Those modules live outside the plugin, in `~/.hypervibe/modules/`: an update never touches them, but it may ask more of them than before. Look, silently, after an install and when the plugin is already up to date:

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/stack/own-modules.mjs" review
```

- `toSay` empty → say nothing.
- Otherwise say each one in a sentence, in the person's language, and offer `/add-module` to bring it up to date or to look at it again. A module that no longer fits is refused by its name where it is used, and no other service takes its place: say what stops working until then. Never approve one yourself.

## Step 4 - Wrap up

> **Update installed (version `<version>`)! ✨**
>
> One last thing: **type `/reload-plugins`** (or open a new conversation) so Claude loads the new version, its guardrails and rules included.

Then, depending on the JSON of Step 3:

- `backupKept: true` → add: *"The previous version is kept as a backup (`hypervibe-backup-<old version>`): once you have confirmed everything works, you can ask me to delete it."* If a `hypervibe-backup-*` folder from an **earlier** update is still lying around and the current plugin works, offer to delete that one too.
- `backupKept: false` → **never promise a backup.** The plugin does not live in a marketplace folder (on Claude Desktop, the registry of uploaded plugins deletes every folder it does not know a few minutes after an update, the backup included). The backup only served to undo the swap if it had failed. Say nothing about it, unless the user asks: then say exactly that.
- `foreignFiles` (with `foreignCount` and `foreignKeptIn`) → files of the previous installation that the new version does not carry: added by hand in the plugin's folder, or removed by this version. They are NOT in the new folder; a copy of each is kept in `foreignKeptIn`, outside the plugin (the backup does not keep them for long). List them to the person in one short block, with that folder, and say: *"if a scheduled task or a script of yours used one of them, copy it back where it belongs, never into the plugin's folder: the next update would take it away again"*. Without `foreignFiles`, say nothing of it.
- `changedFiles` (with `changedCount` and `changedKeptIn`) → files of the plugin that had been changed on this computer: the new version's are in place, and the person's are kept in `changedKeptIn`. List them with that folder. If they were there to plug in another service, that is what `/add-module` is for: a module of their own is never touched by an update.
- `changesKnown: false` → nothing could tell whether files had been changed (no signed archive of the former version within reach). With `replacedKeptIn`, the former copy of every file that was replaced is kept there: say it in one sentence, with that folder, for someone who had changed some.
- `desktop: true` → add one sentence: *"Claude Desktop will keep showing the old number in its Plugins screen, that is normal: the version that runs is `<version>`."* (Desktop shows the version of the upload, never the one on disk.)

## Updates that install themselves

An uploaded plugin can keep itself up to date: about once a day, at the start of a conversation, it looks for a newer version, installs it in the background with the same checks as Steps 2 and 3 (nothing without the author's signature), and the next conversation says so in one sentence. Without that choice, it only says a version is out.

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../.."
node "$PLUGIN_DIR/scripts/auto-update.mjs" state
```

- The person asks what is set → `choice`: `on` (new versions install themselves), `off` (they are told, nothing is installed), `silent` (no look at all), `null` (never asked: they are told, nothing is installed).
- The person asks to change it → `node "$PLUGIN_DIR/scripts/auto-update.mjs" set on`, `off` or `silent`. Only on their word.
- After an update installed on their yes, with `canInstall: true` and `choice: null` → ask once: *"Shall I let the next versions install themselves? I will tell you each time."*, then `set on` or `set off`.
- `canInstall: false` → this copy is not an uploaded one (`place`): it is never replaced by itself, whatever the choice. Never offer it there.

**It never replaces files changed on this computer.** If someone changed or added files in the plugin's folder, the update does not install itself: the next conversation says so, and this skill lists them, keeps a copy and installs on a yes (Steps 1 to 3).

**When a conversation opened on "The plugin updated itself"** and the person wants the rest: run Step 1, which finds the plugin up to date and goes through the steps that need their agreement (the clock, the projects).

## Which version is running?

When the user asks which version of Hypervibe runs (*"quelle version tourne ?"*, *"which version do I have?"*), **never search the disk for a `plugin.json`**: other copies may lie around (an old bench, a download) and the Plugins screen of Claude Desktop shows the version of the upload, not the one that runs. Run Step 1 only and answer with its `localVersion` and its `pluginDir`: they are read in the very folder this skill was loaded from. If an update was installed earlier in this conversation without `/reload-plugins`, say that the conversation still runs the previous version until then. Then stop: offer the update only if `updateAvailable` is true, and install nothing without a yes.
