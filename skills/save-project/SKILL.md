---
name: save-project
description: "Creates a complete backup (timestamped zip) of a Hypervibe project - code (git bundle), database (schema + JSON data), environment variables (the site's host and the local files), the stored files (every bucket of the project), Claude memory files, and configs (the site at its host, the project's zone, a project's own worker, Stripe). Useful before `/delete-project`, before a big refactor, at the end of a mission, or for an offline archive."
allowed-tools: Bash Read Edit Write Glob AskUserQuestion
compatibility: "Agent Skills standard (Claude Code or Codex). Requires Node.js; most workflows also use pnpm, git, and project CLIs (the forge's and the hosting provider's)."
---

# /save-project - Complete snapshot of a Hypervibe project

You create a complete zip of everything that defines a Hypervibe project, at a given point in time. The zip is used as a safety net before a risky operation (deletion, refactor, end of mission) or as a personal/client archive.

## Communication
- Detect the user's language from the conversation (the user's own messages, anywhere in the session - not just this invocation: a bare slash command like `/bootstrap` carries no language signal by itself). If nothing in the conversation gives a signal, fall back to the OS locale (`node -e "console.log(Intl.DateTimeFormat().resolvedOptions().locale)"`) before defaulting to English. ALWAYS reply in that language for every user-facing message: questions, progress, confirmations, summaries, errors - including any example text quoted in this skill, which is illustrative and must be translated, never sent verbatim.
- Use plain, non-technical business language. Never expose internal script names (*.mjs) or jargon; describe actions in human terms.
- When generating user-facing content for the scaffolded project (UI labels, emails, copy), write it in the user's language too.
- Show progress as a short natural-language checklist (in-progress and done states).

---

## Rules of use

- **The source of truth.** For each piece of data, say which tool holds the reference and read it there, never in a copy and never from memory. When that tool cannot be reached, say so and stop instead of answering from elsewhere.
- **A result with its proof.** Announce a result with what proves it: where it was read, when, and the figure or the line itself. Never say that something is done or checked without it.

## Step 1 - Preflight

### 1a. Determine the project

The project name can come from:
- A direct argument (`/save-project <name>`)
- The current directory (read `package.json` at the root of `process.cwd()`, take the `name` field)
- A directory further up if we are in a monorepo (`apps/web/package.json`)

If the name is ambiguous (e.g. a monorepo where the root `package.json` has a different name than `apps/web/package.json`), show both and ask which one to use.

If really nothing can be found, ask the user:

> *"Which folder contains the project to back up? (absolute or relative path)"*

### 1b. Verify that it really is a Hypervibe project

Criteria:
- `package.json` exists at the root of the project
- At least one of: a site recorded for the project or linked in its folder (from the project folder, `node "${CLAUDE_SKILL_DIR}/../../scripts/check-deps.mjs" host` answers `"ok": true`, without any network call), the configuration of a project's own worker, `.git/`, presence of `next` in the dependencies

If nothing matches, flag it but offer to continue anyway (it might be a non-Hypervibe project that the user still wants to back up).

### 1c. Present the plan to the user

Show a concise recap:

> ## 📦 Snapshot of project **<name>**
>
> Here is what will be included in the zip:
>
> | Item | Status | Notes |
> |---|---|---|
> | **Code + Git history** | ✅ included | Complete git bundle, restorable via `git clone` |
> | **Working changes** | <✅ included / ➖ none> | Uncommitted changes, the files git does not follow yet, and everything put aside with git stash |
> | **Database** | <✅ included / ⚠️ not detected> | Schema + all tables, JSON format |
> | **Env variables** | <✅ included / ⚠️ no site at a host: local `.env` files only> | each environment the site's host keeps (production and preview; development too at a host that keeps one, elsewhere the local `.env` is the development environment; a secret's value is never given back: its name is listed), plus the local `.env` files |
> | **Stored files** | <to confirm> | See question below |
> | **Claude memory** | ✅ included | Files in `~/.claude/projects/.../memory/` |
> | **Configs** | ✅ included | the site at its host, the project's scheduled tasks on its clock, its repository at the forge and its zone, each when the project has one; a project's own worker configuration and its Stripe webhooks (URLs only, **no secrets**) when it has them |
>
> ⚠️ **Important note**: the zip will contain **plaintext secrets** in the `.env` files. Treat it as a confidential document after creation.

### 1d. Stored files question

If the project may store files online (do not check beforehand, the script detects it):

Use **AskUserQuestion**:

> Question: "Include the stored files (the content of the project's buckets) in the snapshot?"
> - Option 1: **Yes - include everything (recommended)** - may take a while if there are many files (videos, images)
> - Option 2: **No - skip the stored files** - faster snapshot, does not contain the uploaded files
> - Option 3: **Just the buckets, not the content** - equivalent to "no" right now (the script cannot dump only the metadata)

If the answer is "Just the buckets, not the content", use `--skip-storage` like option 2 (and explain to the user that in this version, the skill cannot export the metadata without the content, so it amounts to the same thing).

**Two paths, both complete, through the storage facade.** With the project's S3 keys in its `.env` (the neutral `S3_*` names, or the older names of a project created before them), its own bucket is read through S3 (`via: "s3"` in `storage/_BUCKETS.json`). The project's other buckets (those its manifest declares, the one `/add-storage` names) are read with the management credential from the vault (`via: "management"`), which lists and reads objects just as well: a project whose keys were never put in the `.env` is still backed up in full. When neither can be reached (a closed vault, no keys), the step says `unverified`: never read that as "no storage".

### 1e. Output path question

Use **AskUserQuestion**:

> Question: "Where to save the zip?"
> - Option 1: **the Downloads folder (recommended)** - `~/Downloads` when it exists (the script also accepts a Dropbox download folder if that is what the machine has), otherwise the home folder
> - Option 2: **In the current folder** - convenient if you want everything in the same place
> - Option 3: **Other path** - the user specifies it explicitly

If Option 3, ask for the path as a follow-up (free text). Verify that it exists or can be created.

### 1f. Final confirmation

Before launching, one last confirmation:

> Final recap:
> - Project: `<name>`
> - Source: `<path>`
> - Destination: `<path>/<name>-snapshot-<TS>.zip`
> - Stored files: <included / skipped>
>
> Launch the backup?

If yes, move on to Step 2. Otherwise, cancel cleanly.

---

## Step 2 - Execution

Launch the bundled script:

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/save-project/build-snapshot.mjs" \
  --project "<name>" \
  --project-dir "<absolute-path-of-the-project>" \
  --out "<destination-path>" \
  [--skip-storage if the user said no]
```

During execution, the script logs each step to stderr with a `[step] status` prefix. You can relay these logs to the user in real time via `↳ ...` (one per step that completes).

At the end, the script writes a JSON `{status, zipPath, zipSize, timestamp, incompleteSteps?, steps}` to stdout. Capture it.

The top-level `status` is computed from the steps, so it can be trusted on its own: `ok` when every step completed or was deliberately skipped, `partial` when at least one step came back `partial` or `error` (the zip exists, it has holes), and `error` only when the run crashed and produced no zip at all. When it is `partial`, `incompleteSteps` names exactly which steps and why: report them, never round `partial` up to a success. A step is `partial` as soon as something that EXISTS could not be read: `env-vars` when the site's host did not give its variables, even though the local `.env` is in the zip (production's own values are then missing); `git-bundle` when a file, a change or a stash could not be taken; `configs` when the clock, a process, the forge or the domain's zone did not answer. What the project does not have (no site recorded, no clock) leaves the step `ok`.

### Partial errors

It is OK if some steps are skipped (e.g. no stored files, no site at a host for this project) - the script continues. An `error` step does not block the next one. Only one step is truly fatal = the zip itself fails.

---

## Step 3 - Report to the user

Show a clear recap:

> ## ✅ Snapshot complete
>
> **File**: `<zipPath>`
> **Size**: `<zipSize>`
>
> ### Content
>
> | Step | Status | Notes |
> |---|---|---|
> | Code + history | <✅ ok / ⚠️ partial / ❌ error> | <bundleBytes in MB>, uncommitted changes: <yes/no>, <stashes> put aside<, MISSING: N items> |
> | Env variables | ✅ ok | <one count per environment the host keeps, e.g. production: X vars, preview: Y; an entry `kept: false` is an environment the host does not keep, held by the local `.env`, never a failure> |
> | Database | <✅ ok / ⚠️ partial / ➖ skipped> | <driver>, <tableCount> tables, <totalRows> rows in total<, NOT READ: N tables>; when `db-dump` is `skipped` because the database holds no table yet, say just that: there is nothing to back up there, which is normal right after `/add-db` |
> | Stored files | <✅ ok / ⚠️ partial / ❓ unverified / ➖ skipped> | <provider>, <bucketsScanned> buckets, <totalObjects> objects (<totalSize>)<, MISSING: N objects> |
> | Claude memory | ✅ ok | <matchedDirs> memory folder(s) copied |
> | Configs | ✅ ok | <captured> |
>
> ### ⚠️ Zip security
>
> This file contains **plaintext secrets**. Before anything:
> - Do not share it by unencrypted email or on a public channel
> - If you put it on a cloud service (Dropbox, iCloud...), make sure it is your personal account, not a shared one
> - If you no longer need it, delete it
>
> ### To restore
>
> The `MANIFEST.md` inside the zip explains the procedure. In short: `git clone code/repo.bundle`, then recreate the DB / buckets / webhooks from the provided files (each bucket in the residency `storage/_BUCKETS.json` gives it: an EU residency must stay in the EU). You can always reopen Claude Code in the extracted folder and ask it to guide the restoration.

If a step has `status: "error"`, mention it honestly with the error message - no need to hide it.

If the `storage` step is `unverified`, say so just as prominently: the stored files could not be checked (often a closed vault), so this zip may lack them. Offer to open the vault and run the backup again.

The configs step also keeps what the project's clock carries for it (`clockJobs`: the number of scheduled tasks, backup and reminders written to `config/clock-jobs.json`, schedules and addresses only). If it reports `clockJobsUnread` instead, the clock exists and could not be read (often a closed vault, or a clock whose place at its provider was changed by hand, its region no longer written on it): say that the zip lacks the list of the project's scheduled tasks, which a restore then rebuilds from the resource manifest, and offer to run the backup again.

If the `storage` step lists `similarNotIncluded`, name those buckets: their names only resemble the project's (a sibling project's, typically), so they were deliberately left out. If one of them does belong to this project, record it in the project's manifest (see `_track-resource`) and run the backup again.

If the `memory` step lists `similarNotIncluded`, name those folders the same way: Claude's memory of projects whose name only resembles this one, left out on purpose. If one is this project's (it was moved or renamed since), tell the user where it is so that they can keep a copy.

If the `storage` step has `status: "partial"`, say so PROMINENTLY - this is a backup with holes in it, and the whole point of a backup is that the holes are found now, not the day it is needed. Give the number of missing objects and point to `storage/_MANQUANTS.txt` inside the zip, which lists every missing key. Each object was already retried three times with growing backoff, so what remains is not a transient cut: either the object disappeared from the bucket between the listing and the download, or something is genuinely wrong with the storage. Offer to re-run the backup (a new run starts from scratch; it does not resume this one).

If `db-dump` has `status: "partial"`, say so just as PROMINENTLY: some tables could not be read (`failedTables` names them, `db/_summary.json` inside the zip gives the reason for each), so their rows are NOT in this backup. Usual causes: a role without the right on that table, a database that went to sleep or hit its quota mid-run. Offer to re-run, and never present this zip as a complete backup of the data. When no table at all could be read the step comes back `error`, not `partial`: the zip then holds no data.

If the `git-bundle` step has `status: "partial"`, say so just as PROMINENTLY: part of the code is NOT in this backup. Name what is missing (`missing`, each with its `reason`) and how many (`missingCount`); `code/_MANQUANTS.txt` inside the zip lists them all. A file left out only for its size (above 50 MB by default) can be taken: offer to run the backup again with `--max-untracked-mb <n>`, above the size of the largest one. For the others (a file another program holds, a repository inside the repository, a submodule), say what each needs and offer to run the backup again.

If the `git-bundle` step has `status: "error"`, insist: **the project's code, or its history, is not in the snapshot** (the `error` says why: the folder is not a git repository, or git could not save it). Offer a copy of the folder itself (zipped from the file explorer), and ask the user whether they still want to keep this zip or cancel everything.

Before the bundle, the script fetches the branches of the project's repository, so that a branch someone else pushed since this clone last fetched is in the backup too (a fetch changes neither the files nor the local branches). When the `git-bundle` step carries a `warning` (`fetched: false`: no network, or no access to the repository), say it in one sentence: the code of this machine is in the zip, and branches pushed by others in the meantime may be missing from it.

The configs step also keeps what the forge knows of the project (`forge`, in `config/forge.json`): its repository and default branch, the NAMES of its secrets (never a value), its collaborators and pending invitations, its automations and their state. A part listed in `forge.unread` could not be read: say which, as missing from the zip, never as empty. `forgeUnread` instead: the forge could not be read at all (often the forge's command line not signed in on this machine): say that the zip lacks this list, which a restore then rebuilds by hand, and offer to run the backup again once signed in.

The configs step also keeps the project's zone, when its manifest records one (`dnsZones`: each zone's records in `config/dns-<zone>.json`, as the zone host holds them, never a secret; `emailRoutes`: the addresses its routing forwards, in `config/email-routes.json`). `dnsUnread` instead: the zone could not be read (often a closed vault, or no key of the zone host on this machine): say that the zip lacks the zone's records, which a restore would then rebuild by hand, and offer to run the backup again.

---

## The scheduled cold backup

A project can have its backup taken by itself, every week: the person's own Claude runs it on this computer, keeps the complete snapshot here, and sends a light copy of it to the storage the project's backups go to. Nothing to create for it: it uses what this computer already holds (the vault, the project's folder). Two entries: setting it up (the person asks for it, or accepted the offer of `/bootstrap` or `/add-backup-db`), and the run itself (`--scheduled`, which the scheduled task calls).

### Setting it up (`/save-project --schedule`)

1. **Can this session schedule a task on this computer?** It can when it has the scheduled-task tools of the Claude desktop app (creating and listing scheduled tasks). When it cannot (a terminal session, another assistant), say it in one sentence, name the two other ways (`/save-project` by hand, whenever asked; the weekly copy made by the code repository, which `/add-backup-db` sets up and which needs a key of the storage made for it), and stop.
2. **Say what it is**, in plain words, adapted:

   > Every week, your Claude takes a complete backup of this project by itself: the code and its history, the database's data, the settings and the stored files. The complete backup stays on this computer (the four latest are kept, and always the last complete one). A lighter copy, without your secret settings and without the stored files, also goes to your storage, so that a copy exists somewhere else than this computer.
   >
   > It runs on this computer, while the Claude app is open: if the app is closed at that time, the backup happens the next time you open it. Each run uses a little of your Claude subscription, like a short conversation.

3. **Create the scheduled task**, weekly, a few minutes off the hour in the person's local time (Monday around 9am unless they say otherwise), with an identifier `backup-<PROJECT_NAME>` and this mission, which starts from nothing and must stand alone (fill the two values, keep the rest as it is):

   ```
   Go to the folder <project-root>. Run the Hypervibe command /save-project with the argument --scheduled, for the project <PROJECT_NAME>. Ask no question and open no window. When it is done, say in three lines at most what was saved and where, or what went wrong.
   ```

   Then list the scheduled tasks and check the new one is there with its schedule. A task that is not listed was not created: say so, and stop.
4. **Note it**, so that the start of a session can tell when it stopped running:

   ```bash
   node "${CLAUDE_SKILL_DIR}/../../scripts/save-project/cold-backup.mjs" register --project "<PROJECT_NAME>" --project-dir "<project-root>" --every-days 7
   ```
5. **Offer one run now** ("Run now" on the task): the permissions it needs are approved once, and the first backup exists today.
6. **Say where the backups go**: the folder on this computer (`node "${CLAUDE_SKILL_DIR}/../../scripts/save-project/cold-backup.mjs" status --project-dir "<project-root>"` names the last one once a run went well; by default a folder `Hypervibe backups/<PROJECT_NAME>` in the person's documents), and the storage. And how to stop it: *"stop my scheduled backup"*.

   **Another storage for the copies**, on the person's word only: the light copies go to the project's own storage unless the project names another one for its backups. `node "${CLAUDE_SKILL_DIR}/../../scripts/storage/storage.mjs" backups --project-dir "<project-root>"` says where they go; `node "${CLAUDE_SKILL_DIR}/../../scripts/storage/storage.mjs" providers` lists the storages this plugin knows; `backups --set <module> [--preset <preset>] [--residency <residency>] --project-dir "<project-root>"` records the choice in a file of the project (`commit` names it: it goes with the project's next commit), and `backups --reset` goes back to the project's own. The plugin reaches that storage with the key the vault already holds for it: when it holds none, the next backup says so, and `/start-hypervibe-code` files one.

Add to the project's `CLAUDE.md`, section `## Backups` (through `_update-claude-md`, appended to what is there): `- **Scheduled cold backup**: every week, by the person's Claude on this computer (scheduled task backup-<PROJECT_NAME>). The complete snapshot stays in their documents (Hypervibe backups/<PROJECT_NAME>, the four latest kept, and always the last complete one); a light copy without the environment's values nor the stored files goes to the backups' storage (cold/). "Stop my scheduled backup" removes it.`

### The run (`/save-project --scheduled`)

Nobody is there to answer: ask nothing, open no window, never wait for a confirmation. The project is the one of the current folder (its `package.json` name, as in Step 1a; an ambiguous name is the one the mission gave).

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/save-project/cold-backup.mjs" run --project "<PROJECT_NAME>" --project-dir "<project-root>"
```

Give it a long timeout (ten minutes). It answers one JSON object:

- `complete: true`: the backup is on this computer (`snapshot.zip`) and its light copy is in the storage (`storage.storage`, `storage.bucket`). Say it in two lines.
- `ok: true`, `complete: false`: the backup is on this computer, and something is missing. `snapshot.incompleteSteps`: the parts that could not be saved, named in plain words. `storage.sent: false`: the copy did not reach the storage; `storage.reason` says why: `vault-closed` (the vault was closed: *"open your vault, then tell me to run the backup again"*), `too-large` (it stays on this computer only), `unsupported` or `refused` (`storage.detail`, in plain words). Say it in three lines at most, without alarm: the complete backup is there.
- `keptBeyond` (or `storage.keptBeyond`): older backups kept on top of the four latest, because none of those is known to be complete. Say in one sentence that the last complete backup is kept, and that the recent ones have holes to look at.
- Exit code `1`: no backup was made (`detail`). Say why in one sentence.

Never run it a second time in the same run, and never try to repair anything from here: the person reads the result at their next visit, and the start of their next session tells them when the backups stopped (the plugin notes each backup that went well).

### Stopping it

On the person's word: remove the scheduled task `backup-<PROJECT_NAME>` (list the scheduled tasks first, and remove that one only), then:

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/save-project/cold-backup.mjs" unregister --project-dir "<project-root>"
```

The backups already taken stay where they are, on the computer and in the storage: say so.

---

## Common errors to handle

- **The zip fails** (the last step, made by the script itself, nothing to install: a full disk, a file another program holds open): the `WORK_DIR` folder that the script shows on error holds everything already gathered. Offer to free some space or close that program and run the backup again, or to zip that folder by hand.
- **DATABASE_URL not found**: the project may not have a database, or the variable has a different name. Ask the user whether they want to continue without a DB (the snapshot is still useful for the code/env/configs).
- **The site's host out of reach** (not signed in on this machine and its key not in an open vault, or no site recorded for the project nor linked in its folder): the env-vars step keeps only the local `.env` files, we continue. Mention it in the report.
- **A bucket not found while the project HAS storage**: the storage facade takes the project's buckets from its manifest (`.hypervibe/resources.json`, exact name and residency), from its environment (the bucket its `.env` names), and from the name `/add-storage` gives (`<project>-assets`). A bucket under any other name, recorded nowhere, only shows up in `similarNotIncluded` if its name resembles the project's, and otherwise not at all: the step then reads exactly like "this project has no storage". Never relay that as fact without checking. The durable fix is to record the bucket in the manifest (see `_track-resource`), or to have its name and S3 keys in the project's `.env`. Seen in the wild: a project named `app-<name>` whose bucket is `<name>-assets`.
- **The script crashes entirely (exit 1)**: the `WORK_DIR` is left as is for debugging. The path is in the JSON output. Give it to the user so they can go check / delete it manually.

---

## What NOT to do

- ❌ Never launch `/save-project` automatically from another skill without explicit confirmation (the zip has a cost in time and disk)
- ❌ Never include the `whsec_*` (Stripe webhook secrets) - the script already handles this but stay vigilant if you are reading code in parallel
- ❌ Do not offer an automatic `/restore-project` - it does not exist and that is intentional (too dangerous). Restoration is manual and assisted.
- ❌ Do not do an automatic `git push` or `commit` - we work read-only on the project
