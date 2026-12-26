---
name: delete-project
description: "Cleanly deletes a Hypervibe project and all of its cloud infrastructure - the site at its host, the database, the file storage (every residency), db-backup, scheduled crons on the shared clock, Stripe webhook, OAuth clients, Upstash, the project's own sending key, etc. What it leaves in the DNS and the email, and the Workers of an earlier version, are shown one by one and kept unless the user names them. First a BIG warning and a double confirmation (irreversible action), then a COMPLETE inventory, also scanning environment variables for third-party services outside the hypervibe stack (OpenAI, Mapbox, Sentry, etc.). At the end, it gives the paths (not the commands) of the folders to delete via Windows Explorer. Use when the user says \"delete project X\", \"completely clean up X\", \"/delete-project X\", \"clean up project X\", or wants to decommission a project."
allowed-tools: Bash Read Edit Write Glob AskUserQuestion TodoWrite
compatibility: "Agent Skills standard (Claude Code or Codex). Requires Node.js; most workflows also use pnpm, git, and project CLIs (the forge's and the hosting provider's)."
---

# Delete Project - Complete decommissioning

## Communication
- Detect the user's language from the conversation (the user's own messages, anywhere in the session - not just this invocation: a bare slash command like `/bootstrap` carries no language signal by itself). If nothing in the conversation gives a signal, fall back to the OS locale (`node -e "console.log(Intl.DateTimeFormat().resolvedOptions().locale)"`) before defaulting to English. ALWAYS reply in that language for every user-facing message: questions, progress, confirmations, summaries, errors - including any example text quoted in this skill, which is illustrative and must be translated, never sent verbatim.
- Use plain, non-technical business language. Never expose internal script names (*.mjs) or jargon; describe actions in human terms.
- When generating user-facing content for the scaffolded project (UI labels, emails, copy), write it in the user's language too.
- Show progress as a short natural-language checklist (in-progress and done states).

You delete a Hypervibe project and **all** of its associated cloud infrastructure. The user is **non-technical**: no commands for them to type, no bare jargon, file paths to open in Windows Explorer rather than `rm -rf`.

The skill relies on 3 scripts that do the heavy lifting:

- **`scripts/delete-project/discover-resources.mjs`**: Phase 1 (inventory). Scans every surface in parallel (the site at its host, the database, the file storage, the zone and the routing of addresses, the email sender, the project's jobs on the shared clock, env vars, etc.). Returns 1 structured JSON. ~3-5 sec.
- **`scripts/delete-project/execute-deletions.mjs`**: Phase 3 (execution). Takes the inventory + the scope chosen by the user, deletes in parallel where it is safe. Returns a {deleted, failed, skipped} report. Requires `--confirm <project-name>`, matched against the inventory: nothing it does can be undone, so the target is named rather than inherited from a command line that may be stale.
- **`scripts/delete-project/db-backup-remove-target.mjs`**: sub-script that now only serves the standalone backup worker of versions before 2.5 (a setup whose backups were never taken over by the shared clock): it removes the project's entry there. A backup on the shared clock never goes through it: the execution script removes it through the clock.

Your role = orchestrate the confirmations, validate the scope, present things nicely, never hand-code what the scripts already handle.

---

## Rules of use

- **The source of truth.** For each piece of data, say which tool holds the reference and read it there, never in a copy and never from memory. When that tool cannot be reached, say so and stop instead of answering from elsewhere.
- **A result with its proof.** Announce a result with what proves it: where it was read, when, and the figure or the line itself. Never say that something is done or checked without it.

## Phase 0 - Identify the project + BIG WARNING + double confirmation

### 0.1 Identify the project

Find which project is meant **before** displaying the warning (otherwise the warning would be generic), and ask only what is not already plain:

- **The user gave the name** (`/delete-project <name>` or *"delete cool-trattoria"*): take it.
- **No name, but one project is plainly meant** (the session's folder is itself a project, with its `package.json` and its `.hypervibe/` folder or its link to the site's host; or the conversation has been about one project only): do not ask for the name. Name it (*"I understand you want to delete `X`."*) and go on to the warning: the double confirmation of 0.4 is where the person says yes or no, and its second question has them type the name.
- **Several folders match** (the name given is the start of several, `bistro` and `bistro-chic`; or no name was given and several projects are in reach): never pick one. Ask which, listing them as numbered options (`AskUserQuestion`), each with its folder.
- **Nothing matches, or no project is in reach**: ask for the name.

If the name is ambiguous ("art", "site", "blog"), confirm: *"Do you want to delete the exact project `X`? I will look everywhere for resources named `X` or `X-*`."*

None of this lightens the double confirmation of 0.4, which stays as it is.

### 0.2 Display the warning (mandatory, never skippable)

```
╔══════════════════════════════════════════════════════════════╗
║  ⚠️  ⚠️  ⚠️    WARNING - IRREVERSIBLE ACTION    ⚠️  ⚠️  ⚠️    ║
╚══════════════════════════════════════════════════════════════╝

I am about to PERMANENTLY delete the project `<PROJECT_NAME>` and all
of its infrastructure:

 • The database and ALL its data (customers, orders,
   bookings, uploaded photos, user accounts...)
 • The automatic backups of the database, those kept inside it and
   those kept apart in a storage space of their own (the inventory
   will show you where they are, and how many)
 • The weekly copies of the database, when it has an export
   (/add-backup-db): they go with it
 • The deployed site and its custom URL
 • The stored files (photos, documents, avatars)
 • Any paid subscriptions possibly linked to it
   (Stripe, Upstash, etc.)
 • The code repository at its forge, when /bootstrap created it
   for this project (the inventory says so, and you can keep it)

🔴  This is IRREVERSIBLE.
🔴  Nothing can be recovered after deletion.
🔴  If the project contains real data, take a manual backup first.
```

### 0.3 Offer an upfront backup (safety net)

**Even before the double confirmation**, explicitly offer the user to take a snapshot of the project. Display:

> 💡 **A tip before continuing**: do you have a complete backup of the project? If not, I can make one right now - it will create a zip with: code + Git history, database, env variables, the stored files, Claude memory, configs. You will have a safety net in case you change your mind or need to recover some data later.

Use `AskUserQuestion`:
- Question: "Take a backup of the project right before deleting it?"
- Options:
  - `Yes, do the snapshot now (recommended)`
  - `No, I already have a recent backup`
  - `No, I want to delete without a backup`

→ If **"Yes, do the snapshot now"**: **run inline** the snapshot script (without leaving the `/delete-project` skill). See the block below. Once the snapshot has completed successfully, continue with 0.4.
→ If **"No, already backed up"** or **"No, without a backup"**: continue directly with 0.4.

#### If a snapshot is requested: run it inline

First, silently check whether the project's storage is set up in its local environment:

```bash
(cd "<detected-project-path>" && node "${CLAUDE_SKILL_DIR}/../../scripts/check-deps.mjs" storage)
```

- If `storage.ok === true`: ask via `AskUserQuestion`, "Include the stored files (can be heavy)?" - options `Yes` / `No, skip the stored files`.
- If `storage.ok === false`: this only says the storage keys are not in the local `.env`, **not** that the project has no bucket (keys kept only at the host, a bucket created by hand...). **Do not skip the storage**: run the snapshot without `--skip-storage`, and do not ask. Without the keys, the storage facade looks for the project's buckets with the management credential (the project's manifest first, then the name `/add-storage` gives, in every residency) and downloads them, or reports that there is none. Skipping here used to leave the files out of the backup in silence, while Phase 3 then emptied the bucket.

No need to ask again for the project (we already have it) or the output folder (the default `~/Dropbox/Download/` is fine for this case).

Then run:

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/save-project/build-snapshot.mjs" \
  --project "<PROJECT_NAME>" \
  --project-dir "<detected-project-path>" \
  [--skip-storage ONLY if the user explicitly answered "No, skip the stored files"]
```

While it runs, relay the script's `[step] status` logs on stderr to the user (one `↳ ...` per step that finishes).

At the end, the script writes `{status, zipPath, zipSize, ...}` to stdout. Capture it, display the recap:

> ✅ **Snapshot created**: `<zipPath>` (`<zipSize>`) (this recap is valid only when `status` is `ok`; see the `partial` case below)
>
> The zip contains **secrets in plain text**: treat it as a confidential document. We can now continue with the deletion.

**If the snapshot fails** (script exit 1 or `status: "error"`): **stop the `/delete-project` skill** and warn the user. We never delete without a successful backup when the user has explicitly requested one. Display the error and offer: (a) re-run `/save-project` manually to diagnose, (b) re-run `/delete-project` afterwards saying that they already have the backup, (c) abort.

**If the snapshot comes back `status: "partial"`**: it succeeded, but with holes, and `incompleteSteps` names them (typically code that is not in the zip, `git-bundle`; stored files that could not be downloaded after three retries, a storage that could not be checked at all: `unverified`, often a closed vault, or variables, a clock, processes, a repository or a zone that exist and did not answer). **Stop here too, and ask before going further.** This is the worst moment to round a hole up to a success: what the backup is missing is about to be deleted for good. Show which steps are incomplete and how many objects are missing; for the code, name each thing missing with its reason (`missing`, and `missingCount` when there are more, all listed in `code/_MANQUANTS.txt` of the zip), or say that none of the code is in the zip when that step is an `error` (a folder that is not a git repository: section 1.1 point 5 gives the copy to make instead). Then offer: (a) re-run the snapshot (a fresh run, it does not resume; `--max-untracked-mb <n>` takes the files left out for their size), (b) continue the deletion anyway, knowing exactly what will be lost, (c) abort. Only an explicit answer from the user, given after seeing that list, moves past this: neither a yes said earlier in the conversation nor the double confirmation of 0.4 stands for it.

**If the `git-bundle` step carries a `warning`**, even with `status: "ok"`: the repository could not be reached before the backup, so branches others pushed since may be only there, and this skill deletes that repository. Say it, and offer the same three choices.

**Remember `<STORAGE_BACKUP>` for Phase 3.** `yes` when the snapshot included the stored files and its storage step is `ok`, or when the user said they already have a recent backup. `refused` when the user explicitly chose to delete without a backup, answered "No, skip the stored files", or chose to continue despite missing files. The stored files are the one thing no other backup covers: Phase 3 refuses to destroy a bucket without one of these two answers.

**Remember `<DB_BACKUP>` for Phase 3, the same way.** `yes` when the snapshot's database step (`db-dump`) is `ok`, or when the user said they already have a recent backup. `refused` when the user explicitly chose to delete without a backup, or chose to continue although the database step came back `partial` or `error` (say then exactly which tables are in no backup). The project's automatic backups go with its database, those kept inside it and those its provider keeps apart (Phase 2 shows them).

### 0.4 Double confirmation (Q1 via `AskUserQuestion`, Q2 as a free-text reply)

**Question 1**: "Do you confirm that you want to **permanently delete** the project `<PROJECT_NAME>` and that you accept the irreversible loss of all of its data?"
- Options: `Yes, I confirm` / `No, just pause it` / `No, cancel`

→ If **"pause it"**: explain briefly (suspend the site at its host: `node "${CLAUDE_SKILL_DIR}/../../scripts/host/host.mjs" suspend --confirm <site name> --project-dir "<project folder>"`; put the database to sleep: `node "${CLAUDE_SKILL_DIR}/../../scripts/db/db.mjs" archive <project> --confirm <project> --project-dir "<project folder>"` renames it and stops its compute, its data kept) then **stop the skill**.
→ If **"cancel"**: stop the skill.
→ If **"Yes"**: continue with Q2.

**Question 2** (free-text confirmation, **NOT** `AskUserQuestion`).
Ask it as a plain chat message. Do not use `AskUserQuestion`: it requires ≥2 preset options and cannot be a free-text field, so a single-option call fails validation with `too_small: options expected array to have >=2 items`. Send:
> "Final confirmation: reply with the exact name `<PROJECT_NAME>` (nothing else) to confirm the deletion."

Then compare the user's next reply to `<PROJECT_NAME>` **exactly** (case-sensitive, trimmed of surrounding whitespace). If it matches, proceed. If it does not match, refuse and stop.

**Under NO pretext should you proceed to the scan or the execution before these two explicit confirmations.** Even if the user wrote "delete everything without asking me again", the double-check is intentional.

---

## Phase 1 - Inventory (1 script call)

**Open the vault first**: invoke `_ensure-vault` before the inventory. The scan reads from the vault the keys of the database provider, the shared clock, the file storage and the zone host, and with the vault locked or expired every cloud section comes back `unknown` behind a message that reads like a missing key (reported on 3.1.5). A scope must never be built on a sleeping vault.

```bash
# A folder of its own for THIS run (mkdtemp: unique name, created atomically), in the
# system temp dir, forward slashes so bash, node and the Read tool resolve the same path.
# Never a fixed file name: on 25/09/2026 two deletions running at the same time wrote the
# same inventory file, and one of them read a JSON mixed with the other project's.
# Never /tmp/... either: on Windows Git Bash it is not where node looks.
RUN_DIR="$(node -e "const fs=require('fs'),os=require('os'),p=require('path');console.log(fs.mkdtempSync(p.join(os.tmpdir(),'hv-delete-<PROJECT_NAME>-')).replaceAll(String.fromCharCode(92),'/'))")"
INV="$RUN_DIR/inventory.json"
node "${CLAUDE_SKILL_DIR}/../../scripts/delete-project/discover-resources.mjs" \
  --project "<PROJECT_NAME>" \
  --project-dir "<detected-project-path>" > "$INV"; CODE=$?
# 2 or 3: the vault is locked or expired and no key is readable without it. No inventory.
if [ "$CODE" = "2" ] || [ "$CODE" = "3" ]; then echo "VAULT_CLOSED=$CODE"; rm -f "$INV"; rmdir "$RUN_DIR"; exit 0; fi
# 9: the vault's tool did not answer in time. The vault is NOT closed: nothing to unlock. No inventory.
if [ "$CODE" = "9" ]; then echo "VAULT_NOT_ANSWERING"; rm -f "$INV"; rmdir "$RUN_DIR"; exit 0; fi
echo "INVENTORY_FILE=$INV"
cat "$INV"
```

**If the block prints `VAULT_NOT_ANSWERING`**: the vault is not closed, its tool did not answer in time (a very busy computer). Unlock nothing, say it in one sentence, and offer to run the same block again in a moment.

**If the block prints `VAULT_CLOSED=...`**: the script refused to scan. The database, the storage and the clock read their key in the vault, and each of those sections would have come back "unknown". No inventory exists. Invoke `_ensure-vault`, then run the block again.

The script scans every surface in parallel: the site at its host (through the host facade: every site of the account, in every space, every page; the site the project's manifest records, or its folder is linked to, checked at the host by its identifier), the database (through the database facade: every database of the account is read, by the module the project chose), the zone that serves the project's domain and the routing of its addresses (through the zone host's facade: the records the harness wrote for the project, by their identifier, and the site addresses an earlier version left, guessed from the project's name; a domain's own mail records are never guessed), the project's sending domain and its own key at its sender (through the email facade), the Workers an earlier version left on the account, the file storage (through the storage facade, every residency), the project's jobs on the shared clock (through the clock facade, read once: its database backup, its scheduled tasks, its reminders; a backup still held by the standalone backup worker of a version before 2.5 is looked for too), Stripe (webhooks + products), Upstash, env vars (the names of the site's production variables at its host + diff whitelist) → detection of third-party services (Sentry, PostHog, Mapbox, OpenAI, etc.), local folder + package.json, Claude memory, the repository at the forge, Google/GitHub OAuth via present vars.

The resulting JSON has the form:

```json
{
  "project": "cool-trattoria",
  "scannedAt": "...",
  "host":         {
    "provider": "<the host module>",
    "displayName": "<its name, to say>",
    "found": true,
    "projects": [{ "id": "...", "name": "cool-trattoria", "scope": "...", "space": "Acme", "via": "link" }],
    "ambiguous": false,
    "designated": { "id": "...", "from": "link", "status": "found", "name": "cool-trattoria" },
    "names": [...]
  },
  "db":           { "found": true, "provider": "...", "projects": [{ "id": "...", "name": "...", "region": "...",
                    "backups": { "bucket": "hv-backups-cool-trattoria-0a1b2c3d", "residency": "fr-par", "objectCount": 5, "sizeBytes": 2400000 } }] },
  "workers":      { "found": true, "keptUnlessNamed": true, "workers": [{ "id": "cool-trattoria-cron" }] },
  "storage":      { "found": true, "displayName": "...", "buckets": [{ "name": "cool-trattoria-assets", "residency": "eu", "why": "the name /add-storage gives", "objectCount": 543, "sizeBytes": 84700646 }], "similar": [], "excluded": [], "missing": [],
                    "exports": [{ "name": "cool-trattoria-exports", "residency": "eu", "objectCount": 16, "sizeBytes": 9100000, "key": { "vaultItem": "STORAGE_EXPORT_COOL_TRATTORIA", "byHand": "https://...", "procedure": "scripts/storage/providers/.../SETUP.md#export-key" } }] },
  "dns":          { "found": true, "keptUnlessNamed": true, "zones": [{ "name": "cooltrattoria.fr", "found": true, "declared": true }],
                    "records": [{ "recordId": "...", "type": "A", "name": "cooltrattoria.fr", "content": "...", "zoneName": "cooltrattoria.fr", "declared": true, "via": "manifest", "purpose": "site" }] },
  "dbBackup":     { "isTarget": true, "entry": { "name": "cool-trattoria", "task": "db-backup", "databaseId": "...", "provider": "..." }, "totalTargets": 3, "source": "clock" },
  "cronJobs":     { "found": true, "jobs": [{ "name": "cool-trattoria-rapport-hebdo", "project": "cool-trattoria", "task": "rapport-hebdo", "cron": "0 8 * * 1", "url": "https://...", "secretName": "CRON_SECRET_COOL_TRATTORIA" }], "secretName": "CRON_SECRET_COOL_TRATTORIA", "source": "clock" },
  "reminders":    { "found": true, "jobs": [{ "project": "cool-trattoria", "task": "expiry-db-connection", "what": "db-connection", "expiresAt": "..." }], "source": "clock" },
  "stripe":       { "webhooksFound": true, "webhooks": [...] },
  "upstash":      { "found": false, "skipped": "no Upstash account on this machine, and the project references nothing at Upstash" },
  "emailRouting": { "found": true, "keptUnlessNamed": true, "rules": [{ "id": "...", "address": "contact@cooltrattoria.fr", "to": "...", "declared": true, "via": "manifest" }] },
  "email":        { "found": true, "domains": [{ "name": "cooltrattoria.fr", "provider": "...", "found": true, "status": "verified", "revocable": true, "scope": "hypervibe-cool-trattoria" }],
                    "keys": [{ "id": "...", "name": "cool-trattoria", "provider": "...", "found": true }] },
  "envVars":      {
    "sources": ["host-production", "local-.env"],
    "thirdPartyDetected": [
      { "envVar": "SENTRY_DSN", "service": "Sentry", "label": "...", "actionUrl": "...", "instructions": "..." }
    ],
    "unknownUnclassified": [],
    "hasGoogleOAuth": true,
    "hasGitHubOAuth": false
  },
  "localDir":     { "exists": true, "path": "/path/to/cool-trattoria", "dependencies": [...],
                    "git": { "repo": true, "root": "/path/to/cool-trattoria", "insideLarger": false, "uncommitted": 0, "upstream": "origin/main", "unpushed": 0, "stashed": 0, "submodules": 0,
                             "remotes": ["origin"], "remotesAnswered": ["origin"], "remotesSilent": [], "remoteAhead": false } },
  "memory":       { "files": [...] },
  "repository":   { "exists": true, "repo": "owner/name", "url": "...", "provider": "...", "displayName": "...", "procedure": "...",
                    "foundVia": "manifest", "pushes": true,
                    "deletion": { "deletable": true, "repository": "owner/name", "right": { "ok": true, "account": "..." } } }
}
```

The three sections read on the **project's clock** (`dbBackup`, `cronJobs`, `reminders`) carry `source: "clock"`: the script reads them through the clock facade (the whole clock, then asked by the project's name), never in a file of the clock. That clock is the account's shared clock, or the project repository's own schedule when the project chose it (`/add-cron`, on a machine without a shared clock): its tasks are then automations of the project's repository, run from its default branch.

- `dbBackup`: `{ isTarget, entry: { name, task, databaseId, provider }, totalTargets, source: "clock" }` when the project's backup is on the clock. `source: "db-backup-worker"` (with `entry` in its older form) means the backup is still held by the standalone backup worker of a version before 2.5. `clockError` means the clock could not be read: whether it backs the project up is then unknown, not "no".
- `cronJobs`: `{ found, jobs: [{ name, project, task, cron, url, secretName }], secretName, source: "clock" }`: the project's scheduled tasks, each designated by its `project` and its `task`, and the name of the project's secret on the clock (on the repository's own schedule, the repository's `CRON_SECRET`). It carries `error` when the clock could not be read.
- `reminders`: `{ found, jobs: [{ project, task, what, expiresAt }], source: "clock" }`: the reminders the clock holds for the project, about the day one of its accesses stops working (`what`: `db-connection` for the connection to its database, `storage-keys` for the keys of its storage, `db-backup-key` for the key its database's backup works with, `ci-key` for the key its repository deploys the site with, `publish-key` and `build-key` for those the site is published and built with, `email-key` for its sending key, `ai-key` for the site's AI key). They are **not a category the user chooses**: each one leaves with the access it is about (see Phase 3).

Any section may also carry an **`excluded`** array: resources whose name matched but that were re-attributed to a **more specific sibling project** (`bistro-chic` when deleting `bistro`), or recognized as **shared Hypervibe infrastructure** (the account's shared clock itself), or **declared shared in the project's manifest**, whatever their kind (a database, a bucket, a DNS zone, an email route, a scheduled task, a hosting project, a repository...). The two sections that hold a single resource say it by their flag: a shared backup target sets `dbBackup.isTarget` to false, a shared repository sets the repository section's `exists` to false, and the resource moves into their `excluded` array. They are NEVER deleted; surface them in section 2.4 with their `excludedReason`.

The block prints the inventory JSON directly (and echoes its absolute path as `INVENTORY_FILE=…`). Read the JSON from that output. **Keep the `INVENTORY_FILE=…` path**: Phase 3 is given that exact path, pasted as is. The run folder has a unique name, so it cannot be rebuilt by hand, and no other deletion running at the same time can write into it. Move on to Phase 2, unless the inventory is empty in the cloud (section 1.1).

### 1.1 An empty cloud inventory: a folder without infrastructure

An old project, a mock-up, a folder copied from somewhere: it may have nothing in the cloud at all. The inventory is **empty in the cloud** when every cloud section found nothing (`host`, `db`, `workers`, `dns`, `emailRouting`, `email`, `cronJobs`, `reminders`, `upstash` with `found: false`, `storage` with no bucket and no `exports`, `dbBackup.isTarget` false, no Stripe webhook nor product, `repository.exists` false, no `ai-key` entry in the manifest) **and** no section carries an `error` (nor `dbBackup.clockError`). A section with `skipped` counts as one that found nothing: this computer has no account at that service, and nothing in the project points to it, in its folder or its workspaces; its `skipped` text says which. A scan that failed is not a scan that found nothing: with an `error`, stay in the normal path (section 2.3b says what could not be checked).

Then there is nothing to delete automatically, and the only thing at stake is the folder itself, which the person deletes by hand. The question becomes: **would the code be lost?** Skip Phases 2 and 3, and answer it:

1. **Say it plainly**: nothing of `<PROJECT_NAME>` lives in the cloud (no site, no database, no stored files, no scheduled task, no code repository at a forge), so nothing will be deleted for them. If sections were `skipped` for want of an account, name those services in one line, as not looked at: this computer has no account there, and nothing in the project points to them (*"Upstash was not looked at: no account on this computer, and the project does not use it"*).
2. **Where the code stands**, read in `localDir.git`:
   - `repo: false`: the folder is not a git repository, its code exists only here. Unless the person keeps another copy, **code lost if deleted**.
   - `insideLarger: true`: the folder is only part of the repository at `root`. Deleting it is a change in that repository (to commit there), and the figures below are that repository's.
   - `uncommitted` above 0: that many files modified or new, never committed. **Code lost if deleted**, for those.
   - The remotes were asked what they really hold (`git ls-remote`), never what this copy remembers of them: `remotesAnswered` answered, `remotesSilent` did not (a remote repository deleted, no access, or no network).
   - `unpushed` above 0: that many commits that no remote that answered holds, the local branches, the tags and a detached `HEAD` counted. **Code lost if deleted**, unless they are on a remote of `remotesSilent`, which could not tell. With `remoteAhead: true`, a remote holds commits this copy never fetched, and some of these may be among them: a `git fetch`, then the inventory again, tells.
   - `stashed` above 0: that many changes put aside with `git stash`. A stash is never pushed. **Code lost if deleted**.
   - `submodules` above 0: that many submodules, not looked into. Nothing is proven for them: no "without loss" verdict.
   - `remotes` empty: no remote at all, every commit exists only here. **Code lost if deleted**.
   - `remotes` not empty but `remotesAnswered` empty: no remote answered, so nothing proves the code exists elsewhere (`unpushed` is `null`). **Unknown**: name the remotes of `remotesSilent`, say why it may be (the repository deleted, typically, for a folder whose cloud is gone), and give no "without loss" verdict.
   - `uncommitted`, `unpushed`, `stashed` and `submodules` at 0, and at least one remote in `remotesAnswered`: **deletable without loss**, the code is on that remote.
   - A figure at `null` (git did not answer), or `repo: null` with an `error`: nothing is proven. Say what could not be checked, and give no "without loss" verdict.
   - An `.env` in the folder is never in git: its keys go with the folder. They still exist at their services; only a key kept nowhere else would be lost, say so if there is one.
3. **The references to the project**, so that nothing keeps pointing to a folder that no longer exists: the memory files of the inventory (`memory.files`, each with its path), and the skills that name the project or its folder: search `~/.claude/skills` (and the project's own `.claude/skills`, if any) for `<PROJECT_NAME>` and for the folder's path, with the Grep tool. List what you find; the person decides what to change in it, never you.
4. **The verdict, in one line**: *"Deletable without loss: the code is on `<remote>`, nothing else lives only here."*, *"Code lost if deleted: <the reasons above, plainly>."*, or, when nothing could be proven, *"Unknown: <what could not be checked, plainly>. Nothing proves the code exists elsewhere."*
5. **Offer a backup first**, always when the code would be lost or the verdict is unknown. For a git repository, `/save-project`: its zip keeps the whole history, the uncommitted changes, the files git does not track yet and what was put aside with git stash. For a folder that is not a repository, `/save-project` would not keep the code (it saves the code through git): say so, and offer the simplest copy instead, the folder zipped from the Explorer (right-click, Send to, Compressed folder) or the Finder (Compress), kept outside the folder. Wait for the answer.
6. **The folder to delete by hand**: its path (`localDir.path`), to delete from Windows Explorer (right-click, Delete) or the Finder. Never delete the folder yourself, not even here: deleting a project's folder is the person's gesture.

Then end with section 4.5's closing note. Nothing was deleted, so no report of deletions.

---

## Phase 2 - Present the inventory + validate the scope

Display a clear recap in 3 distinct sections, with a non-tech communication tone:

### 2.1 Section "🔵 Hypervibe infrastructure (I can delete it automatically)"

Markdown table listing each category where `found === true` (or `isTarget === true` for dbBackup, `webhooksFound === true` for stripe). For each row: resource (in plain language, e.g. "<host.displayName> (the site's host)"), identifier, planned action.

The reminders of the shared clock (`reminders.found === true`) get no row of their own: mention each one on the row of the access it is about (`what: "db-connection"` on the database's row, `what: "storage-keys"` on the file storage's row, `what: "db-backup-key"` on the backup's row, `what: "ci-key"`, `what: "publish-key"` or `what: "build-key"` on the site's row, `what: "email-key"` on the sending key's row, `what: "ai-key"` with the project's AI keys), e.g. *"the database - destroyed, with the reminder of the day its connection ends"*. They leave with that access, and stay when it is kept.

For the file storage, state the volume at stake and where it lives, using `objectCount` / `sizeBytes` / `residency`: *"File storage: bucket `x-assets`, **543 files, 84 MB**, in the EU - emptied then deleted"*. A bucket line without a number reads as an empty shell, and the user validates the destruction of their uploads without realizing it. If the backup of 0.3 was made without the files (the user answered "No, skip the stored files"), or if there was no backup at all, say it on that same line: *"these files are in no backup"*.

**The backups made by the shared clock**, when a database of `db.projects` carries `backups` (`db.projects[].backups`: where the database's provider keeps them apart from it, in a storage space of their own): they are the last copy of the data, so they get a row of their own, next to the database, with their volume and where they live: *"the backups made by the shared clock: bucket `hv-backups-cool-trattoria-0a1b2c3d`, **5 copies, 2.4 MB**, in the EU - emptied then deleted, with the database"*. They **go with the database** (decision of 21/11/2026), under the same backup answer (`<DB_BACKUP>`), and stay when the database is kept. If the backup of 0.3 was not made or did not hold the database, say on that line that nothing else keeps this data. A database carrying `backupsError` instead: its copies could not be looked for, section 2.3b.

At such a provider the project's resources live in a space of the project's own at the provider (named after the project), which the provider deletes only once nothing is left in it. Say it in one line under the table: once everything above is gone, that empty space is removed too, last. Nothing to choose about it.

The storage facade only keeps as the project's buckets those its manifest declares, its environment names, or that carry the name `/add-storage` gives. Four more lists:
- `storage.exports`: the bucket of the database's **weekly exports** (the copies the project's repository makes of its database, where the provider keeps none: `/add-backup-db`). It is the project's, and it is **not** among the files: say it on its own line, next to the database, with its volume (*"the weekly copies of the database: 16 files, 9 MB, in the EU"*). It **goes with the database**: destroyed once the database is, under the same backup answer (`<DB_BACKUP>`: these are copies of the database, and the backup of 0.3 holds the same data), and kept when the database is kept. The key the copies are written with, made by hand at the provider, is taken away there by the user: Phase 4 says where, with what becomes of the export's automation.
- `storage.similar`: buckets whose name only **resembles** the project's (a sibling project's, typically). List them apart and say they will **not** be touched. One joins the deletion only if the user names it expressly as belonging to this project; then have them confirm it by its exact name, and destroy it after Phase 3 (see "A bucket named by the user" there).
- `storage.excluded`: buckets the manifest declares shared. Never deleted here, say so.
- `storage.missing`: buckets the manifest declares but the account no longer has. Say so, nothing to delete.

For the memory files: name the files that will be deleted (`isProjectSpecific: true`), the files that mention the project but are kept for review (say so: they stay), and quote each index line that will be removed from `MEMORY.md` (`memory.indexLines`, one per line). Only lines whose link points to a deleted file are removed; a line that merely cites the project stays.

### 2.1a The site: which one, in which space

A site's name is unique inside ONE space of the host's account (a team, a project...), not across the account, and many accounts have several spaces (the free space a host creates for everyone, a company space, a client's space). So every site row names **the space** too: *"<host.displayName> (the site's host): site `cool-trattoria`, in the space Acme"* (`space` of each entry, else its `scope`). Each entry of `host.projects` says how it was found (`via`):

- `link` - the project folder is linked to it (the host's own link file): it is THE site, whatever its name.
- `manifest` - declared by the project's manifest and verified at the host by its identifier.
- `name` - found only because it bears the project's name: say it is a guess, and have the user confirm it.

Then, depending on the inventory:

- `ambiguous: true` - several sites could be the project's (the same name in several spaces, or a name match while the site the project designates could not be checked). **Nothing is deleted at the host until the user picks.** Ask via `AskUserQuestion` (`multiSelect: true`), one option per `projects` entry whose `via` is `name`, labelled with the site and its space (*"`cool-trattoria`, space Acme"*), plus one option to keep them all. Phase 3 passes the ids picked with `--host-site`; if the user keeps them all, drop `host` from the scope.
- `nameMismatch: true` - the project designates a site whose name differs from the project's (renamed at the host, or a folder named differently). Name both and have the user confirm.
- `homonyms` - sites bearing the same name in another space. They are NOT deleted: list them in section 2.4.
- `designated.status: "missing"` - the site the manifest or the folder's link points to no longer exists: say it in one line (already deleted, or a stale folder).
- `warning` - the project's manifest could not be read, the folder's link alone designated the site: say it.

### 2.1b The resource manifest, when the project has one

The inventory carries a `manifest` section when the project declares its resources in `.hypervibe/resources.json` (written by the `add-*` skills at provisioning time). Each declared resource has a `status`:

- `seen-in-scan` / `injected` - it is in the tables above; an `injected` one was found by its **exact identifier** even though its name looks nothing like the project. Mark these rows as *"declared by the project"*: they are the most trustworthy part of the inventory.
- `former-stack` - declared at a provider the project **no longer uses** (its site, database or storage before a move to another stack), and found there by its identifier, read with the module of that provider (the inventory's `formerStack` section, one group per provider, each item `present` or `missing`). **List these in 2.1, in a section of their own**, "left at the former provider", with the provider's name: they may still be billed. They go with the category `former-stack` (in `["all"]`), a database or stored files there under the same `--db-backup` and `--storage-backup` answers as the project's own (without them, they are not touched and the report says which answer is missing). A group with an `error` (the key of that provider is not on this machine, the vault is closed) stays unverified: say which key is missing.
- `missing` - declared but verified gone from the account. Mention it in one line (nothing to delete, the manifest is just stale).
- `shared` - declared as shared infrastructure: it is in section 2.4, never in the deletion scope, whatever its name matches.
- `sharedIgnored` (a note, next to the status) - a registration of this project on the shared clock that the manifest marks shared by mistake (a scheduled task, or the backup of a database the manifest does not declare shared): it stays in the deletion scope, since the clock would otherwise keep working for a project that is gone. Say so in one line in the review.
- `unverified` - declared but not checkable automatically (a kind no scan reads, or a scan that could not run). **List these in 2.1 too**, marked *"declared by the project - please confirm it is really this project's"*: a declaration is a strong signal, but it is not a live verification.

Conversely, a resource found ONLY by name similarity (no `declared: true`) deserves the opposite caution: say it was **guessed from its name**, and have the user confirm it truly belongs to this project before it enters the scope.

### 2.1c The project's AI keys

A `kind: "ai-key"` entry in the manifest means the project has a spending-capped
key of its own. It is not
deleted by the inventory script: revoke them explicitly, in the execution phase,
once the user has validated the scope:

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/ai/ai.mjs" revoke --id <hash> --provider <provider> --project-dir "<project-root>"
```

one line per entry, with the entry's own `hash` and `provider` (each key is
revoked at the provider that made it, whatever the project's stack says today;
`ai.mjs inventory --project-dir "<project-root>"` lists them). Where the provider
bore the key on an identity of its own, the same command removes that identity
once it holds no other key, and says it in `removed`. An answer with code 4
means the key is already gone: nothing to do.

When `reminders.jobs` of the inventory holds a reminder about such a key (`what`:
`ai-key`), remove it too, only once that key is revoked or already gone, or
its emails would go on for a key that no longer exists (a key kept, or whose
revocation failed, keeps its reminder):

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/clock/clock.mjs" unregister --project "<project>" --task "<task>"
```

Two reasons not to skip this. A key left alive after the project is gone is a
key nobody watches any more, and the cap that made it safe is now protecting
nothing. And the entries carry the `hash`, so there is no guessing: revoke
exactly those, never "the keys whose name looks like the project".

An entry with `mode: "direct"` has no key of ours to revoke: the project calls a
provider on the user's own account. Say so in section 2.2, so they can revoke it
themselves if they want to.

### 2.1d The code repository

**`repository.none: true`: the project has no forge** (its site is built by its host from this machine, its manifest declares no repository, and its folder pushes nowhere: the European stack needs none). No forge was opened and nothing was looked for. Say nothing of a repository or a forge anywhere: no row, no question, no manual step and no scan that could not run. The code in the folder is still read in 2.4b, as for every project.

`repository.deletion` says whether this skill deletes the repository itself. **It deletes one repository, and only that one: the repository `/bootstrap` created for this project** (declared in the manifest by `/bootstrap`, at the project's forge, and the one the project's folder pushes to). Any other repository stays a manual step, whatever the person answers: one found by the account and the project's name, one adopted from the folder's remote, one another skill declared, one the manifest names differently, one declared shared. A repository holds the code and its whole history, and none is deleted on a guess.

- `deletable: true` → a row of 2.1, said plainly: *"<repository.displayName> (the code repository): `acme/cool-trattoria`, created by /bootstrap for this project - **deleted, with its whole history** (code, versions, issues). The code also stays in your local folder until you delete it."* The person can keep it at 2.5.
- `pending: true` → the forge deletes it already (a deletion asked before): a line of 2.4, with the day it goes (`until`). Nothing to do.
- otherwise → section 2.3, with `deletion.reason` put in plain language.

### 2.1e Section "🟣 What the project leaves in the DNS and the email (kept unless you name it)"

Only when `dns`, `emailRouting`, `email` or `workers` holds something. Nothing of it is deleted by default (lot 8, decision D2): removing a record or a routing rule can make the domain's mail bounce, and a domain often serves more than the project. Each item on its own numbered line, so that the person can name it:

- `dns.zones`: the zone of the domain, at its host (*"the zone `cooltrattoria.fr`, at <dns.displayName>"*). Deleting it removes every record of the domain, its mail included: it only makes sense when the domain served nothing else.
- `dns.records`: each record, its type, its name and its value. `via: "manifest"` is a record the harness wrote for the project (say what for, from `purpose`: the site, the sender's records...); `via: "name"` was guessed from the project's name (an earlier version wrote it without recording it): say it is a guess. A record with `at: "registrar:<provider>"` lives in the zone the domain's registrar serves (a subdomain pointed there): say so; named, it is removed at that registrar. Such a record needs no zone host: on a machine without the zone host's key it is still read and listed, with a `dns.note` saying that only what a registrar holds was read, and named it is removed all the same. A domain's own mail records are never in this list.
- `emailRouting.rules`: each routed address (*"contact@cooltrattoria.fr forwards to moi@gmail.com"*). Removing one makes the mail sent to that address bounce. An entry with `catchAll: true` is the domain's catch-all (*"every address of cooltrattoria.fr that no rule names forwards to moi@gmail.com"*): named by its `id`, it is turned off, and the mail sent to those addresses then bounces.
- `email.domains`: the sending domain at the sender. Removing it stops every mail sent from that domain. With `revocable: true`, its sender's module says it serves this project alone (where the sender keeps a space of the project's own, it lives in it, `scope`, the only one the project's key sends from): the person may name it, and it is then revoked at the sender, and the project's Project, which it kept, can leave once empty (*"the sending domain `cooltrattoria.fr`, at <provider>, used by this project alone: kept unless you name it; named, its mail stops leaving, and so do the clock's alerts if you chose an address of this domain for them"*). Any other (`revocable` false or absent: another sender, or a domain that lives elsewhere and may serve more than the project) is never removed here: the person does it in the sender's dashboard if they want to (`email.mjs requirements --provider <provider>` gives its page). `revocable: null` with `ownerReason`: whose it is could not be read; it stays, said in 2.3b.
- `workers.workers`: each Worker an earlier version made for the project on the account, before the shared clock. Harmless once the site is gone.

`dns.missing` and `emailRouting.missing`: what the manifest records and the zone no longer holds. One line, nothing to delete.

The project's own sending key (an entry of `email.keys` with `found: true`) is not in this section: it serves no other project, and it is revoked with the project (category `email-keys`), a row of 2.1: *"<provider>: the project's own sending key `<name>` - revoked"*. A key with `found: null` could not be read at its sender: say it in 2.3b, and say that the execution will still delete it by its identifier, then check it is gone (a list that did not answer says nothing about the key itself). Only if that deletion fails too does its result say to revoke it by hand in the sender's dashboard.

**No key of its own in `email.keys`** while the project sends (`node "${CLAUDE_SKILL_DIR}/../../scripts/email/email.mjs" which --project-dir "<project dir>"` says `how: "project"`): ask the facade which key it holds, compared in its own process with the account's key, never printed (decision 21):

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/email/email.mjs" held-key --project-dir "<project dir>"
```

`holds: "account"`: a project set up before 3.4.16 holds the sender ACCOUNT's key itself. Nothing to revoke for the project (the account stays, and other projects may still use that key): say it in 4.3. `holds: "other"`: a key the harness did not make (made by hand, at a sender whose keys a person makes, or another): it is deleted by hand in the sender's dashboard (4.2). `holds: "legacy"` (Hypervibe 3.5.0): the project still holds `legacyVariable`, a key of the earlier kind a person made for it: deleted by hand in the sender's dashboard too (4.2), beside the project's own key the execution revokes, when `email.keys` has one.

**A sending key made by hand** is in no manifest, and nothing here revokes it: a sender that cannot limit a key (`node "${CLAUDE_SKILL_DIR}/../../scripts/email/email.mjs" providers` gives its `projectKey.level` as `dedicated`) has each project hold a key a person made in its dashboard, under the project's name, which opens the whole sending account; so does a project whose sender's route refused to make its key (`projectKey.fallback`), or one set up before the sender made its keys itself. When the project's sender (`email.mjs which --project-dir <the project's folder>`) is such a sender, or names its key of the earlier kind apart (`variables.key` is not among `variables.projectKey` in `providers`), and that variable (`variables.key`) is among the project's variables (`email.mjs snapshot --project-dir <the project's folder>`, names only), a row of 2.1: *"<provider>: the project's own sending key, made by hand - to delete in its dashboard"*, said again in 4.2.

When the sender's revocation of the project's key answers `lingering` (a token the key gave keeps working a while after it is gone), say it in the recap, in one line.

### 2.2 Section "🟠 Third-party services detected (to delete by hand)"

For each entry in `envVars.thirdPartyDetected`: name of the service with its label (plain language), how it was detected (env var), URL to open, short instructions. If the list is empty, say so clearly: *"No third-party service detected outside the Hypervibe stack."*

### 2.3 Section "🟡 Manual accounts (never automatable)"

Include conditionally:
- If `envVars.hasGoogleOAuth === true` → Google Cloud Console OAuth action + entire GCP project
- If `envVars.hasGitHubOAuth === true` → GitHub OAuth App action
- Deletion of the repository, when `repository.exists` and this skill does not delete it (`repository.deletion.deletable` false, and not `pending`: section 2.1d), at its forge (`repository.displayName`): say why in one plain sentence (`deletion.reason`; with a `deletion.procedure`, the forge does not let the harness delete one). It is the repository the project's manifest declares (`repository.foundVia: "manifest"`) or the one its folder pushes to (`"origin"`); with `repository.guessed: true` the folder pushed nowhere and the repository was found by the signed-in account and the project's name only: say so, and have the user confirm it is this project's before listing it. With `repository.error`, the repository could not be read: it goes in 2.3b, never left out. With `repository.skipped`, the folder pushes to another forge than the project's: say so, and list nothing
- Deletion of the local folder if `localDir.exists` (to be done via Windows Explorer)

### 2.3b Section "🔴 Scans that could not run" (only if at least one `error`)

A section carrying a `skipped` field (`stripe.skipped: "project has no Stripe"`; `upstash`, `db`, `host` or `storage` when this machine holds no account there AND nothing of the project points to it, in its folder or its workspaces (`apps/*`, `packages/*`): no variable (`.env`, `.env.local`, or the site's production), no package, no entry of its manifest, no folder linked to a site) is **not** a scan that failed: the project simply has nothing of that kind, and there is nothing to say about it. When something of the project does point to it, the section keeps its `error`: it goes to 2.3b (*"the project uses Upstash, but this computer has no Upstash account: its database could not be checked"*). A backup the project's manifest records keeps `dbBackup.clockError` the same way on a machine without a clock.

Any section carrying an `error` field (typically `host.error` or `storage.error`: vault locked, sign-in expired, storage never enabled on the account) did **not** return "nothing found", it returned "unknown". List them plainly, e.g. *"I could not check the file storage: <reason>. There may be a bucket left."* and offer to fix the cause then re-run Phase 1 before going further. The clock says it in two fields: `cronJobs.error` and `dbBackup.clockError` (the clock could not be read: the project's scheduled tasks, its backup and its reminders there are then unknown). A database carrying `backupsError`: the copies its backup keeps apart could not be looked for (*"I could not check whether copies of the database are kept apart: <reason>"*); the execution still deletes them if they are there, and says it. A clock the project chose is never taken for "no clock here": when its tasks run on the repository's own schedule and the forge's command line is signed out on this machine, the error says so; have the user sign in again (`/start-hypervibe-code`), then re-run Phase 1. Never let the user validate a scope built on a failed scan. `dns.outOfReach` is not one: it lists the zones of the account this machine's key has no right to read, where the project's manifest records nothing. The harness writes with that key, so it left nothing there: say it in one line (`outOfReachNote`), never as a scan that failed, and never ask what to do about it.

### 2.4 Section "⚪ Deliberately left untouched"

- The email sender's account and its account key (only the project's own key is revoked)
- Everything of section 2.1e the person does not name
- Stripe products (if found but rarely scoped to the project)
- Every `excluded` entry from the inventory sections (resource attributed to a sibling project, shared Hypervibe infrastructure like the account's shared clock, or a resource the project's manifest declares shared) - list each with its reason in plain language
- Every `host.homonyms` entry: *"a site with the same name exists in the space X, it is left untouched"*
- The repository, when its forge deletes it already (`repository.deletion.pending`): *"the code repository is already being deleted by <repository.displayName>, which keeps it until <until>"*

### 2.4b Section "💾 The code in your folder" (only if `localDir.exists`)

The inventory reads where the folder's code stands for every project, not only for a folder without infrastructure: `localDir.git`. Read it here with the same rules and the same three verdicts as section 1.1 (its points 2 and 4: `repo`, `insideLarger`, `uncommitted`, `unpushed`, `stashed`, `submodules`, `remotes`, `remotesAnswered`, `remotesSilent`, `remoteAhead`), and show the verdict in this message, before the scope question: *"Deletable without loss: the code is on `<remote>`, nothing else lives only here."*, *"Code lost if deleted: <the reasons, plainly>."*, or *"Unknown: <what could not be checked>."*

What the verdict changes here: the code repository is about to be deleted (2.1d) or advised for deletion (2.3), and the folder too. A remote that answered is no safe place when it is that repository: commits that only it and this folder hold disappear with both.

- **Code lost if deleted, or unknown** → offer `/save-project` again before the scope question, unless the snapshot of 0.3 was made in this run with `status: "ok"` (its zip already holds the history, the uncommitted changes, the files git does not follow and every stash): *"Some of your code exists only in this folder (<the reasons>). Do I make a backup first with /save-project?"* For a folder that is not a git repository, the zipped folder instead, as section 1.1 point 5 says. Wait for the answer; a no is the person's choice, said again in 4.2.
- **Deletable without loss, but the only remote that holds the code is the repository about to be deleted or advised for deletion** → say it in one line: once the repository and the folder are gone, nothing of the code remains. The same offer of `/save-project`.
- **Never offer to push** to the repository this skill deletes or advises deleting: a push there only moves the code to where it is about to disappear. A push is offered only to a remote that stays (one of `remotesAnswered` that is not that repository).

### 2.5 Mandatory scope question

**The inventory is shown first, as a message the user reads.** Sections 2.1 to 2.4b are sent as a visible message BEFORE the `AskUserQuestion` call. A summary kept in your own reasoning does not count; the question never points at a list that was not displayed; and the table of 2.1 is mandatory even for a single resource. Nobody validates an irreversible deletion on a list they have not seen (it happened on 29/09/2026).

Then ask via `AskUserQuestion`:

> "Do I delete **everything** listed under 🔵 (auto infrastructure), or do you want to **keep** some resources?"

**Build the options from the inventory**, never from a fixed list:
- `Delete everything` - always.
- `Keep the database` (excludes `db` + `db-backup` from the scope; the weekly copies of the database and the backups the shared clock keeps apart stay with it) - only if `db.found`.
- `Keep the code repository` (excludes `repository` from the scope) - only if `repository.deletion.deletable`.

The local folder is never an option: this skill never deletes it (section 2.3).

How the question is asked depends on what is left:
- **Two things or more to keep** (`Delete everything` and at least two `Keep`): `multiSelect: true`. If the answer holds `Delete everything` together with a `Keep`, the `Keep` wins: say so in one line before executing.
- **One thing to keep** (`Delete everything` and ONE `Keep`): a single-choice question. The two exclude each other, and a multi-select offered them together.
- **Nothing to keep** (no database, no repository the skill deletes: a site alone, for instance): a single-choice question all the same, `Delete what is listed` or `Cancel, delete nothing`. Never an improvised yes/no in plain text, and never no question at all.

**Do not proceed until the scope is explicitly validated.** The Phase 0 confirmations are about the **principle**. Phase 2 confirms the **exact inventory**.

**Then, only when section 2.1e lists something**, a second question via `AskUserQuestion`: *"Everything under 🟣 stays by default. Do you want me to remove some of it?"* Options: `Keep all of it` (first) / `Name what to remove`. On `Name what to remove`, the person names the items by their number; say them back by name (*"I will remove: the A record of cooltrattoria.fr, the routed address contact@cooltrattoria.fr"*) and wait for a yes. A zone is confirmed apart, by its exact name typed by the person: it takes the domain's mail with it.

### 2.6 The right to delete the code repository (only when it is in the scope)

`repository.deletion.right` says whether the identity this harness acts with at the forge may delete the repository, read without changing anything. A forge's own sign-in does not always hold that right.

- `ok: true` → nothing to do.
- `ok: false` with a `command` → ask via `AskUserQuestion`: *"To delete the code repository myself, <repository.displayName> has to give me one more permission: deleting repositories. Do I ask for it now? You will paste a short code on a <repository.displayName> page."* Options: `Yes, ask for it` / `No, I will delete it myself at the end`.
  - **Yes** → run the `command` the inventory gives (the forge module's own: a sign-in command of the forge's tool) in the background (`run_in_background`: the tool waits for the person while it runs), never in the foreground. After a few seconds, read its output: the tool writes a one-time code and the page to open. Give both to the person, the page as a link: they open it, sign in with the account the inventory names (`right.account`) if asked, paste the code and authorize. The command ends by itself once they have. The execution reads the right again before deleting anything; if it is still missing, the repository becomes a manual step of the final report.
  - **No**, or the command fails, or the person stops there (the code expires after a few minutes) → take `repository` out of the scope: the repository becomes a manual step (section 4.2).
  - Never authorize on the person's behalf, and never open the page in a browser yourself.
- `ok: false` without a `command` → the right comes from elsewhere: `remedy` says what gives it (a role at the forge that someone else grants, or a key an environment variable gives, `fromEnvironment`). Say it in one or two plain lines and take `repository` out of the scope: manual step.
- `ok: null` → the right cannot be read (`reason` says why): take `repository` out of the scope, manual step, and say why in one line.

---

## Phase 3 - Execution (1 script call)

**Open the vault again first**: invoke `_ensure-vault` before the execution. Confirmations can take an evening, or a night: the vault's session lasts twelve hours with the default vault, and it may have closed since the inventory.

Build the `scope` JSON array from the Phase 2.5 choices. Possible categories:

```
["host","db","storage","workers","dns","db-backup","cron-jobs","stripe-webhooks","upstash","email-routing","email-keys","email-domains","memory","repository","former-stack"]
```

A project without a forge (`repository.none: true`) has no `repository` category: the script leaves it out of the scope, `["all"]` included, and its report holds no line about a repository.

If the user chose "Delete everything", pass `["all"]`. Otherwise remove the categories they want to keep. When 2.6 took `repository` out of the scope, list the categories instead of `["all"]`: `["all"]` includes the repository. `repository` deletes only the repository `/bootstrap` created for this project (section 2.1d): the script decides it again from the inventory's facts, and any other repository is reported as a manual step, whatever the scope says.

`["all"]` never holds what section 2.1e lists: `dns`, `email-routing`, `email-domains` and `workers` delete only the items named in 2.5, passed by what the inventory calls them, comma-separated: `--dns-records <recordId,...>`, `--zones <zone name,...>`, `--routes <the rule's id,...>`, `--workers <id,...>`, `--email-domains <domain name,...>` (a sending domain with `revocable: true` only). Naming an item puts its category in the scope. Nothing named: none of these flags. The script refuses the whole run (code 7) when an item named is not in the inventory, or is kept as shared.

```bash
# The EXACT path Phase 1 printed as INVENTORY_FILE=..., pasted as is (shell state does not
# persist between calls, and the run folder has a unique name: never rebuild it by hand).
INV="<INVENTORY_FILE printed by Phase 1>"
REPORT="$(dirname "$INV")/report.json"
# --confirm names the target: the script refuses to run unless it matches the
# inventory. Substitute the real project name (the one confirmed above).
node "${CLAUDE_SKILL_DIR}/../../scripts/delete-project/execute-deletions.mjs" \
  --inventory "$INV" \
  --confirm "<project-name>" \
  --storage-backup <STORAGE_BACKUP> \
  --db-backup <DB_BACKUP> \
  --scope '["all"]' <THE ITEMS NAMED IN 2.5, IF ANY> > "$REPORT"; CODE=$?
cat "$REPORT"
# The inventory is removed only when the script ran: a refusal keeps it for the next attempt.
if [ "$CODE" = "0" ]; then rm -f "$INV" "$REPORT" && rmdir "$(dirname "$INV")"; else echo "EXIT_CODE=$CODE - the inventory is kept: $INV"; fi
```

**Give this command time**: run it with the longest timeout the command tool allows (10 minutes), never the default one. A provider that keeps a project in a space of its own lets that space go only once it has emptied it, and the run waits for it, a few minutes at most each time: at the database's step, and at its very end for the space the site lived in (it then writes `[delete-project] Waiting for the host ...` on its error output). A run cut short by a timeout prints no report, and is the "any other failure" described below.

`--storage-backup` takes `<STORAGE_BACKUP>` from 0.3 (`yes` or `refused`). Without it, the storage deletion fails and no bucket is touched: pass it whenever the scope holds `storage`.

`--db-backup` takes `<DB_BACKUP>` from 0.3, the same way, whenever the scope holds `db`. Without it, the database is NOT destroyed (the step comes back `failed`, nothing else is affected): destroying a database destroys the backups kept inside it, and the provider's own, so it only ever happens after a backup of the data, or the user's explicit refusal of one.

**A bucket named by the user** (one of `storage.similar`, confirmed by its exact name in Phase 2): after the script, destroy it on its own, with its residency:

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/storage/storage.mjs" destroy "<BUCKET>" --residency <RESIDENCY> \
  --confirm "<BUCKET>" --backed-up <STORAGE_BACKUP> --project-dir "<detected-project-path>"
```

When Phase 2 had the user pick among sites (`host.ambiguous`), add `--host-site` followed by the ids picked, comma-separated, to that command. Sites designated by the folder's link or by the manifest are always included; without the flag, an ambiguous inventory deletes nothing at the host (`failed.host.needsChoice`, with the `choices`). A category the script does not know is refused before anything is deleted.

The script exits `0` once it has run, whatever each category did (the report says what failed). These exit codes are refusals BEFORE the first deletion, and nothing was deleted:
- **`2` or `3`**: the vault is locked (`2`) or expired (`3`), and a category of the scope needs a key it keeps. Invoke `_ensure-vault`, then run the same command again with the same inventory: it is still valid. Before this check, the site was deleted at its host and the database then failed behind a closed vault.
- **`9`**, here as at the inventory (`VAULT_NOT_ANSWERING`): the vault's tool did not answer in time. The vault is **not** closed: never open the unlock window for it. Say that nothing was deleted, that the computer is probably very busy, and offer to run the same command again in a moment (the inventory, when there is one, stays valid).
- **`7`**: the inventory is unreadable or comes from an earlier version, or `--confirm` does not name the project.
- **`1`** with a message: an argument is missing or malformed (the inventory's path, the scope, a category nobody knows).

Any other failure (the script crashed half way, the report is empty) says nothing by itself about what was deleted: never tell the user "nothing was deleted" on it. Run the Phase 1 inventory again, and report what is left.

Create a todo list with one entry per scope category. Mark "in_progress" before the run and "completed" after (a single script run ⇒ you mark them within 2 seconds max).

The script runs:
- **In parallel**: the site at its host, the file storage (every residency), Stripe webhooks, Upstash, the project's own sending key, and what the person named of section 2.1e (records and zones, routed addresses, Workers)
- **Sequentially afterwards**: the database → db-backup (its backup leaves the clock once the database is gone; a database that is still there keeps it) → cron-jobs (same shared clock as db-backup: one change at a time, never concurrent) → the reminders of the accesses that just went (same clock, not a category: see below) → Memory → the repository (last: everything else is gone or reported before the code is)

The resulting JSON:

```json
{
  "project": "cool-trattoria",
  "deleted": {
    "host":    { "status": "deleted", "results": [{ "id": "...", "name": "...", "space": "Acme", "status": "deleted", "verified": true }] },
    "db":      { "status": "deleted", "results": [...] },
    ...
  },
  "failed":  { "<category>": { "status": "failed", "error": "..." } },
  "skipped": { "<category>": { "status": "skipped", "reason": "..." } }
}
```

A category's `status` means the same everywhere: `deleted`, all of it is gone; `partial` (under `deleted`), some of it is gone and some is still there, each `failed` result with its `error`; `failed`, nothing of it went. Never present a `partial` or a `failed` one as cleaned up.

What the shared clock's entries of that report say:

- `db-backup` under `skipped` with `kept: true`: a database of the project is still there (its deletion failed, wholly or in part, or the inventory could not read it), so its backup goes on. Say it in Phase 4, with the reason the database resisted; once that is settled, the same deletion run again takes both.
- `db-backup`, for a backup on the clock: `{ status: "deleted" | "partial" | "failed", ... }`. `partial` means the backup was removed from the clock's registry, but the clock could not be read back yet: read each entry's own `status` (a `partial` one is listed among the `deleted` ones) and say so in Phase 4. Where the backup worked with a key made for it alone, the entry also says what became of that key: `keysRemoved` (it left the clock), and `accessRemoved: true` (it was removed at the database's provider) or `accessLeft` (it could not be: say so in Phase 4, with the sentence it carries).
- `db`: each database of `results` may carry `backups`, the copies its backup made in a storage space of their own at the database's provider, which leave with it: `{ bucket, destroyed: true, objectsDeleted }` (emptied, then the space deleted), or `{ bucket, kept: true, error }` when they resisted (the space stays, and `left` says the gesture). It may also carry `scopeRemoved`: the project's own space at the provider, removed last once nothing was left in it. When that space could not be removed (something still in it, or the provider still emptying it after five minutes), `left` says so, with where to delete it; when what still held it was the bucket of the weekly exports, which goes right after the database, the execution takes that line back once the bucket is gone, and the space's fate is said once, on the site's line (below). `exportAccessRemoved`: the key the weekly export read the database with, and its bearer, gone with the database: say it in one line. Say all of it in Phase 4.
- `cron-jobs`: `{ status, results: [{ task, url, status, confirmed?, note?, error?, file? }], secret: { name, status: "deleted" | "absent" | "kept", reason?, procedure? } }`: one result per scheduled task, then what became of the project's secret on the clock (`kept` comes with its `reason`, and a `procedure` when the clock removes no secret through the harness). A result's `status` is `deleted` (the task left the clock), `failed`, or `paused`: on the repository's own schedule, a task leaves the clock only once its removal is published on the default branch, which a project being deleted never does (its folder goes); it was paused where it runs instead, read back, and its automation (`file`) stays in the repository, paused, until the repository is deleted.
- `repository`: `{ status: "deleted", results: [{ repository, url, state: "deleted" | "pending" | "absent", until? }] }` once the forge's module read it back: `deleted`, the forge no longer has it; `pending`, the forge deleted it the way it does, keeping it until `until` (its owner can still restore it until then); `absent`, it was already gone. Under `skipped`, with `manual: true` and a `reason` (not the one /bootstrap created, or a forge that does not let the harness delete one, then with its `procedure`), or with `pending: true` (the forge deletes it already). Under `failed`, with `right` when the right to delete was missing at the execution (nothing was asked of the forge), or the forge's `error`.
- `exports`: an entry of the report too, present once the database's deletion was tried: `{ buckets, automation }` (no `automation` for a project without a forge: nothing ran the export there, say nothing of it). `buckets`: each bucket of the weekly exports, destroyed with the database (`status: "deleted"`, with `objectsDeleted`), or still there: `status: "failed"` with its `error` (it resisted: say it, and put its removal in the provider's console among the steps below), or `kept: true` with its `reason` when a database of the project was not destroyed (its copies stay with it). Each carries `key`: where the key the copies are written with is filed (`vaultItem`) and, for a key a person made at the provider, the page where it is taken away (`byHand`) and its `procedure`. `automation`: in a repository the user keeps, the export's automation `paused` at the forge and read back (`path`), so that it does not fail every week against a database that is gone; `skipped` with its `reason` (a database is still there and its export goes on, the repository goes too, no export there, or it was not running); `failed` with its `error` (it still runs, and the forge will email a failure each week: say it).
- `email-domains`: the sending domains the person named (2.1e, `revocable: true`), each `deleted` (revoked at the sender, read back gone, its entry out of the manifest), `already gone`, or `failed` with its `error` (it still sends: say it, and its removal in the sender's dashboard goes among the steps of 4.2).
- `reminders`: an entry of the report, although it is not a category of the scope. A reminder leaves with the access it is about, once that access is really gone: `db-connection` when `db` is, `storage-keys` when `storage` is, `db-backup-key` when `db-backup` is, `ci-key` when `host` is, `publish-key` when `host` is and `build-key` when `host` is (the site, and with it the keys it was deployed with), `email-key` when `email-keys` is. The AI keys' own reminders are not in this entry: you remove them yourself (2.1c). When that deletion failed, wholly or in part, the reminder stays. The entry sits under `deleted`, `failed` or `skipped` like the others (when `skipped`, its `reason` says why).

### 3.1 The project's preview entry

`/bootstrap` registered the project in the workspace's preview configuration (the workspace's `.claude/launch.json`, shared by every project there). Once the execution ran, take the project's entry out, whatever the scope (it only says where the project's folder is, and that folder is about to go):

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/delete-project/preview-entry.mjs" remove --project-dir "<localDir.path>"
```

Only the entry whose folder is the project's leaves, never one that merely shares its name; the other projects' entries stay as they are. Keep its answer as `preview` for Phase 4: `preview.removed` names what left; `launchJson: null`, nothing to do. Exit 1 (the file does not read as JSON): nothing was changed, say it in one line in Phase 4, the person's preview keeps listing the project until that file is put right.

---

## Phase 4 - Final report

Display a recap to the user, plain language, with the following structure:

**A sending key still active comes FIRST, before 4.1.** When the `email-keys` entry of the report (under `failed`, or `deleted` with `status: "partial"`) carries `stillActive`, open the recap with it, in its own paragraph, never inside a table: *"⚠️ The project's sending key at <provider> (<name or id>) is STILL ACTIVE: it could not be revoked (<the result's error>). Until it is deleted in <provider>'s dashboard, whoever holds the project's old environment can send email from your account."* (`certain: false`: the sender could not be read, so the key MAY still be active: say it that way). Never call the project cleaned up while one is listed, and repeat it in 4.2.

### 4.1 "✅ Deleted automatically"
Table of the `report.deleted` entries translated into accessible language.

Name each site with its space. A result `absent` means the site was already gone. `verified: false` means the host accepted the deletion but it could not be checked afterwards (the `note` says why): say so, and suggest a look at the space's page in the host's dashboard rather than announcing a certainty.

For the code repository (`deleted.repository.results`): `deleted` names the repository, gone from its forge; `pending` says the day the forge deletes it for good (`until`), and that until then its owner can restore it from the forge's own pages (the forge module's setup sheet, at the `procedure` of the inventory, says where); `absent` means it was already gone.

Same honesty for the clock. A backup whose `status` is `partial`, or a scheduled task whose result says `confirmed: false`, was removed from the clock's registry but the clock could not be read back yet: say so rather than announcing a certainty. A task `paused` no longer calls anything: say that it was stopped at the forge, and that its automation leaves with the repository (step 2 below). A task `failed` whose `error` says it still runs goes on calling the site's address, which no longer answers, at every run, and the forge emails a failure each time: say it plainly, and put the repository's deletion first among the steps below. The project's secret on the clock reported `kept` stays there: say why (its `reason`); with a `procedure`, read the section it names in the clock's setup sheet and say it in plain words (on the repository's own schedule: the secret belongs to the repository, and leaves with it). And say which reminders left with the database, its backup or the file storage.

**The backups kept apart.** When a database's result carries `backups`, say in its own paragraph what became of them. `backups.destroyed`: the copies the automatic backup made were deleted with the database (name the space, `backups.bucket`, with the number of copies, `objectsDeleted`). `kept: true` with its `error`: they resisted, they still take storage at the database's provider, and the user deletes them in the provider's console (the line of `left` says how): put it among the steps of 4.2, and never call the project fully gone while it is there. When the result carries `scopeRemoved`, add one line: the project's own space at the provider, empty, was removed too, last. Any line of `left` about that space goes to 4.2 as well, with its gesture in plain words. A site's `remains` that named that space is gone from the report once it was removed: never say it stays.

**The weekly exports.** When the report carries `exports.buckets`, say in its own paragraph what became of them: destroyed with the database (name the bucket, with the number of files deleted); or still there, `failed` (the bucket resisted: its `error`, and the user removes it in the provider's console) or `kept` (a database of the project was not destroyed, and its copies stay with it). Then the key they were written with, which reached that bucket: a key a person made (`key.byHand`) is removed by the user at that page (its `procedure`, a section of the storage's setup sheet, says where: read it and say it in plain words); and its copy in the vault (`key.vaultItem`) can go, with the user's yes: `node "${CLAUDE_SKILL_DIR}/../../scripts/vault/vault.mjs" delete <key.vaultItem>`. And the automation: `paused`, it no longer runs (it leaves with the repository); `failed`, it still runs and fails every week: say it, and put its stop first among the steps below (`scripts/db/EXPORT.md#stop`).

When `preview.removed` is not empty, add one line: the project no longer appears among the previews Claude offers to start.

### 4.2 "🟡 To do yourself via Windows Explorer / the browser"

Ordered list with click-by-click instructions. **The order is the one to follow**: first keep what only the folder holds, then the repository, then the folder. Deleting the folder first, or the repository before the code is kept, loses what lived only there.

1. **Keep the code that lives only in the folder** (only when the verdict of 2.4b was "code lost if deleted" or "unknown", and no backup was made since)
   - Either push it to a remote that stays (one of `remotesAnswered` that is not the repository deleted above nor the one of item 2), or zip it with `/save-project` (for a folder that is not a git repository, the zipped folder, as section 1.1 point 5 says)
   - **Never offer to push to the repository deleted above, nor to the one item 2 advises deleting**: the code would only move to where it disappears. When no remote stays, the backup is the only way
   - When the person declined the backup at 2.4b, say it again in one line: what the folder alone holds goes with it

2. **Delete the repository** (if `repository.exists` and it was not deleted above: kept out of the scope, `skipped.repository` with `manual: true`, or `failed.repository`)
   - Why it is left to them, in one line: not the one /bootstrap created for this project (`reason`), the right to delete it missing (`right`), the forge refused (`error`), or their own choice. When the `right` carries a `command` and they would rather have it done for them, offer section 2.6, then the execution again with `--scope '["repository"]'` on a fresh inventory
   - Address: `<repository.url>` (the one the inventory read at the forge, never one composed from an account and a name)
   - Action: the gesture of the `procedure` the inventory gives (a section of the forge module's setup sheet, read it and say it in plain words)
   - When the project's tasks ran on the repository's own schedule (results `paused` in `cron-jobs`): say that this deletion also takes their paused automations and the repository's `CRON_SECRET`

3. **Delete the local folder** (if `localDir.exists`), last, once item 1 is done or declined
   - Path: `<localDir.path>`, as the inventory read it
   - Action: Open Windows Explorer → right-click → Delete (or Shift+Delete), or the Finder on a Mac
   - Note: *"I would have liked to do it automatically, but my sandbox blocks deleting project folders for your safety."*

4. **Delete the Google OAuth client** (if `envVars.hasGoogleOAuth === true`)
   - URL: `https://console.cloud.google.com` → select the project → APIs and services → Credentials
   - Action: find the OAuth client `<PROJECT_NAME>-nextauth` (or similar) → trash

5. **Delete the entire GCP project** (optional, if Google OAuth is present)
   - URL: `https://console.cloud.google.com` → IAM → Manage resources
   - Action: check `<PROJECT_NAME>` → Delete (30-day grace period)

6. **Detected third-party services** (for each entry in `envVars.thirdPartyDetected`):
   - Name of the service with label
   - Exact URL (from `actionUrl`)
   - Precise instructions (from `instructions`)

7. **The sending key made by hand** (2.1e: a sender whose `projectKey.level` is `dedicated`), and any key whose revocation failed (`failed.email-keys`, a key that could not be read at its sender included)
   - Action: delete it in the sender's dashboard (its page: `email.mjs requirements --provider <provider>`)
   - Why, in one line: until it is deleted, it opens the whole sending account

### 4.3 "ℹ️ Deliberately left untouched"
- A project that held the sender ACCOUNT's key (`holds: "account"`, 2.1e): nothing was revoked for it. Advise renewing the account's key in the sender's dashboard once no project holds it any more (`/add-email` in each older project gives it its own key first), storing the new one in the vault, and putting it back on the shared clock, which sends the alerts with it (`node "${CLAUDE_SKILL_DIR}/../../scripts/clock/clock.mjs" refresh-secrets --machine`, the guardrail asks).
- The email sender's account (only the project's own key was revoked) and, unless the person named them, the zone, its records, the routed addresses, the sending domain and the Workers of an earlier version (section 2.1e): say which stayed, one line each
- Stripe products (if found): risk of being used by other projects
- **What a site's deletion leaves at its host, on purpose**: a site's result (under `deleted.host.results`) may carry `remains`, a list the host's module wrote (`what`, `why`, `cost`, `remove`). Say each one in a sentence or two, in the person's language: what stays, that it is expected and why, what it costs (nothing, where the module says so), and how to remove it by hand for a clean account. Never as a failure, and never left out: the person will see it in the provider's console.
- **The project's own space at the host, removed by the execution**: where a host keeps a site in a space of the project's own, the execution does not leave it behind, database or not. At its very end it waits for the host to finish emptying that space (a few minutes at most), then removes it itself. Removed: its entry is gone from `remains`, and `scopeRemoved` on the site's own line (under `deleted.host.results`) names it: say it in one sentence, in the person's language (the project's own space at the host, empty, was removed too), and never say it stays. Not removed: its entry is still in `remains`, and its `why` ends with what the execution tried and why it did not work. Either the host was still emptying it after a few minutes: say so, with the entry's `remove` as the gesture for later, or running `/delete-project` again in a while. Or, with `holdsOther: true`, it still holds something else of the project (the files or the database the person chose to keep, or one that failed to leave, or, on the European stack, the project's sending domain at the email sender, kept unless named in 2.1e: see their own lines of the report): say that it stays as long as they do and leaves with them, never as a failure. For a kept sending domain, say that naming it in a new `/delete-project` run revokes it, and that the space then leaves with it.
- **The memory files kept for review**: every result `kept` of the memory step (under `deleted.memory.results`, or under `skipped.memory.results` when nothing was deleted at all: its `reason` then says how many). Name each file and say why it stayed: it mentions the project without being the project's own. The user decides what to do with it.

### 4.4 The right to delete repositories, given back (only when section 2.6 ran its `command` in this run)

The forge's tool may keep a right it gave until it is taken back: once the repository is gone, every later session could delete a repository, with only the guard's question in front of it. So when section 2.6 ran its `command` in this run (`Yes`), whatever became of the repository, and the inventory gave `repository.deletion.right.giveBack`, ask via `AskUserQuestion`: *"I no longer need the right to delete repositories that <repository.displayName> gave me earlier. Do I give it back now? The same short code on a <repository.displayName> page."* Options: `Yes, give it back` / `No, keep it`.

- **Yes** → run `right.giveBack` in the background, exactly as in section 2.6 (the one-time code and the page given to the person; the command ends by itself once they have authorised; never in their place, never the page opened by you).
- **No**, or the command fails → one line: the right stays, and the same command gives it back whenever they like.

A right that was there before this run (`right.ok: true` at the inventory), or a forge that gives none to take back (no `giveBack`): leave it as it is. (A remark, 10/10/2026.)

### 4.5 Closing note
> "There you go, the automatable cloud infrastructure is cleaned up. You still have the X manual actions above to finish the cleanup. No rush - you can do it at your own pace. If you want, I can stay here and guide you step by step when you click."

---

## Non-tech communication rule

- Technical terms always paired with plain language:
  - "<host.displayName> (the site's host)"
  - "The database"
  - "the file storage (where the site keeps its uploaded files)"
  - "the shared clock (the robot that runs the automatic backups and the scheduled tasks)"
- For manual actions, always give: **where to click / what to open + why**. Never a shell command for the user.
- For reports, markdown tables with 3 distinct sections (✅ / 🟡 / ⚪).

---

## Known pitfalls (edge cases)

### The site: a name is not an address
A site's name is unique inside one space of the host's account, and the host's own tool acts on the space it is set to. Deleting with a bare `<tool> project rm <name>` missed a site living in the account's other space (2026-09-17), and would have deleted a same-named site of the current space instead. The inventory and the deletion now go through the host's facade (`scripts/host/host.mjs`): the account's sites are listed in every space, every page, and a listing that fails is an error, never "no site" (the older listing read only the first page of the current space, and left sites orphaned). Each site is attributed to the space its own record names, never to the listing that returned it. The deletion goes by **identifier and space**, and every deletion is followed by a check that the site is gone. Never delete a site by hand with a bare name either: name its space.

### The repository: the one this skill deletes
The execution deletes the repository `/bootstrap` created for the project, through the forge's facade, and no other (`scripts/delete-project/_repository.mjs`, rule 13 of the forge contract). Four facts must agree, all read again by the execution from the inventory, never taken from a flag: the manifest declares it, at the project's forge; the declaration comes from `/bootstrap` (`addedBy: "bootstrap"`; `adopt` or another skill does not count); the forge names it as the manifest does; and the project's folder pushes to it (`pushes: true`, never a guess by account and name). Until 3.4.9 the step was always manual, and two demonstration projects kept their repository (23/09/2026). The right to delete is read at the inventory and again at the execution, and asked of the person when the forge's tool can ask for it (section 2.6), never on their behalf. A forge may keep a deleted repository a while before it goes: the report says until when. The repository goes last.

### Storage: residencies, and emptying before deleting
The storage goes through the storage facade (`scripts/storage/storage.mjs`), which looks in every residency of the provider: two residencies can be separate namespaces, where the SAME bucket name exists twice. Each bucket of the inventory carries its `residency`, which the deletion replays. A provider refuses to delete a bucket that still holds objects, so the facade empties it first, with the management credential: no S3 key pair is needed. The report gives `objectsDeleted` per bucket; announce that number in Phase 4, it is irreversible data. Where the harness had made the site's own key for the bucket, that key leaves with it (`siteKeyRemoved`: nothing to say beyond "with its key"); `siteKeyLeft`, when present, names what could not be removed at the provider: put it among the steps the person does by hand, in plain words.

An object whose key has a `.` or `..` segment cannot be addressed without being rewritten on the way (it would reach, or delete, another object): the facade refuses it, the bucket is then kept (`objects-remaining`), and that key is to be removed from the provider's dashboard. Say so in the report rather than retrying.

### A scan that fails is not a scan that found nothing
The `host` and `storage` sections carry an `error` field when the call itself failed (vault locked, sign-in expired, storage never enabled). `found: false` **with** an `error` means "unknown", not "nothing to delete" - surface it in Phase 2 and offer to re-run rather than letting the user validate a truncated inventory. A section with `skipped` is the opposite case, never an unknown: nothing there to look at (no account at that service on this computer, and nothing in the project points to it; or a project without Stripe).

### Sandbox `rm -rf` on C:\DEV\
The Claude Code classifier often blocks `rm -rf` under `C:\DEV\` (deny rule), even with the user's explicit authorization. Trying via PowerShell or Node.js is also detected. **Do not try to work around it** - give the path to the user in the final report so they delete it via Windows Explorer.

### The standalone backup worker of versions before 2.5
A setup whose backups were never taken over by the shared clock still holds them in a standalone backup worker, shared across **all** the databases of the account (`dbBackup.source` is then `"db-backup-worker"`). Only in that case, the `db-backup-remove-target.mjs` script does a surgical edit there (removes ONLY the project's entry + redeploys that worker). If the redeploy fails, it rolls its configuration back automatically. A backup on the shared clock never goes through this script.

### The shared clock (backup, scheduled tasks, reminders)
The project's backup, the scheduled tasks created by `/add-cron` and its reminders all live on the account's shared clock, next to the jobs of the other projects. Without cleanup, the clock keeps calling a dead URL at every schedule after the project is gone. The scripts read and change the clock through its facade, never in a file of the clock, and one change at a time. Three subtleties:
- **Matching**: a job is designated by its project and its task, never by a composed name. The scan keeps the scheduled tasks whose `project` is the project's (with the name of the project's secret as a fallback for the tasks registered before they carried their project). Each one is then removed through the clock, by its project and its task: the jobs of the other projects are untouched.
- **The project repository's own schedule**: there, a task is an automation of the project's repository, and removing it only acts once the removal is published on the default branch. A project being deleted publishes nothing any more, and its tasks would go on calling a site that is gone until the repository is deleted by hand, or for good if it is kept. So the execution pauses each published task at the forge, read back (`paused`); a task written in the folder and never published only leaves the folder. The repository keeps their automations, paused, and its `CRON_SECRET`, which leave with it.
- **The project's secret on the clock**: once no scheduled task of the project remains there (the clock is read again to be sure), the execution also removes `CRON_SECRET_<PROJECT>` from the clock. The result's `secret` says what happened: `deleted`, `absent` (the clock did not hold it), or `kept` with its `reason` (a scheduled task still uses it, typically because a removal failed, or the clock could not be read again) - safe to retry with scope `["cron-jobs"]`. The app-side `CRON_SECRET` env var disappears with the site.
- **Reminders**: the day the connection to the database or the keys of the storage stop working is a reminder on the clock. It leaves with the access it is about (`db` or `storage` in the scope) and stays when that access is kept, so that a kept database keeps its reminder.

### The database's automatic backups
What the clock's backups are depends on the database's provider. Where they are dated copies that live **inside the database itself**, they go with it when the database is destroyed (Phase 3, category `db`): no separate action, and no way back. That is why `--db-backup` is required. Where they are files kept in a storage space of their own, the inventory shows them on the database (`db.projects[].backups`, read by the database's module), and since 21/11/2026 (decision of the author, after a real deletion that left them, and with them the project's space at the provider) they go with the database too, by the database's own module, under the same answer: the key the backup worked with, then the copies, then their space, then the project's space at the provider once nothing is left in it. Kept with the database when the database is kept. That storage space never appears among the buckets of the file storage: it belongs to the database, not to the files.

### Google OAuth
No MCP / CLI lets you delete a Google Cloud Console OAuth client. Always manual (URL provided in Phase 4.2).

### Accounts shared between projects (keep list)
An account the person uses for several projects (a personal API key, a shared CRM) must never be offered for deletion: removing it for one project cuts all the others. The person lists those accounts on their machine, in `~/.hypervibe/delete-project-keep.json`, never in the plugin:

```json
{ "keep": [{ "pattern": "^MYCRM_", "label": "My CRM, shared by my projects" }] }
```

Each pattern matches environment variable names; a match is reported as "keep", ahead of the generic entry of the same service. **If the discovery prints that this file could not be read, or that a rule is not a valid pattern, say so to the user before Phase 2**: the list protects nothing in this run, so ask which shared accounts to keep, and suggest fixing the file. When the user mentions an account shared between projects, offer to add its rule to the file.

### Detected third-party services
The env vars scan (Phase 1, env vars sub-step) is **conservative**: any non-whitelisted var is flagged. Better a false positive (the user says "oh no, that one is fine") than a false negative (a third-party service keeps billing). The whitelist lives in `templates/delete-project/known-env-vars.json`. To add a new var to the standard stack, edit this file.

### Stripe products
The **webhooks** are safe to delete (1 per project, URL clearly linked). The **products** are rarely scoped per project → the script does NOT delete them automatically, they are merely mentioned in the report for a manual decision.

### Ambiguous names
Matching is word-boundary based, not substring based: deleting `art` does not match `smart-app`, and the shared background mechanisms (the account's shared clock, the standalone workers of versions before 2.5) are excluded by name whatever the project is called. When several projects share a prefix (`bistro` and `bistro-chic`), every resource that also matches a **more specific known project** (known = the projects the shared clock carries jobs for, sibling folders of the project dir, the lists of the account's databases and sites) is automatically moved to the section's `excluded` array and left untouched. Limit: a sibling project with zero local footprint (no folder, no job on the shared clock, not visible among the account's databases or sites) cannot be recognized, so its derived resources would still show up in the inventory. **The Phase 2 review stays the final safety net**: read the resource names carefully before validating the scope, and when in doubt ask the user.

### The site's production variables
The Phase 1 script reads the NAMES of the site's production variables (never their values) through the host's facade, to detect the third-party services the project is connected to. The host's own tool reads them in a temporary folder of the system, outside the project, removed at once: nothing is written in the project's folder.

### The email sender
Its account and its account key are never touched: since each project has its own sending key (lot 8, decision D1), only that key is revoked, by the email facade, which revokes no key the manifest does not record as the project's. A key a person made by hand (a `dedicated` key, D1 relaxed) is in no manifest: it is never revoked here, and the report says to delete it in the sender's dashboard (2.1e, 4.2). A project set up before 3.4.16 may hold the account's key itself (`held-key` answers `account`): nothing is revoked then, and the report advises renewing the account's key (4.3). The project's sending domain stays unless the person names it, and only one its sender's module says serves this project alone can be named (`revocable`, section 2.1e): revoked then through the email facade, which revokes no domain the manifest does not record. The senders' variables are known from their modules (`email.mjs providers`: each one's `senderVariable`), never from a list kept here.
