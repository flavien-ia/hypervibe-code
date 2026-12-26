---
name: _migrate-workers
description: "Internal helper invoked by /start-hypervibe-code. One-time migration from a version older than 2.5: the old separate background mechanisms move into the account's shared clock. Does nothing when there is nothing to migrate, deletes nothing without consent."
user-invocable: false
allowed-tools: Bash, Read
compatibility: "Agent Skills standard (Claude Code or Codex). Requires Node.js; uses the vault and the command line of the clock's provider."
---

# _migrate-workers - Consolidate the old background mechanisms into the shared clock (internal)

Invoked by `/start-hypervibe-code` when it detects the background mechanisms of a version older than 2.5 on the machine. Users never call this directly: the user-facing instruction is simply "re-run `/start-hypervibe-code`".

## Communication
- Detect the user's language from the conversation (the user's own messages, anywhere in the session - not just this invocation: a bare slash command like `/bootstrap` carries no language signal by itself). If nothing in the conversation gives a signal, fall back to the OS locale (`node -e "console.log(Intl.DateTimeFormat().resolvedOptions().locale)"`) before defaulting to English. ALWAYS reply in that language for every user-facing message: questions, progress, confirmations, summaries, errors - including any example text quoted in this skill, which is illustrative and must be translated, never sent verbatim.
- Use plain, non-technical business language. Never expose internal script names (*.mjs) or jargon; describe actions in human terms.
- Show progress as a short natural-language checklist (in-progress and done states).
- NEVER ask the user to type shell commands. You run everything; they only answer questions.

## What this does (say it simply if asked)

Older Hypervibe versions could set up to three separate background mechanisms on the user's account: database backups, quota alerts, and scheduled task triggers. Version 2.5 unifies all three into ONE mechanism ("your shared clock"). Same schedules, same behavior, safer bookkeeping, and retiring the old mechanisms gives back the triggers they hold on the account.

## Safety rails (absolute)
1. NOTHING legacy is modified or deleted until the new mechanism is deployed AND verified with a real run.
2. Decommission (Step 6) happens ONLY after explicit user consent, never silently.
3. Every command here can be run again: on any failure, fix the cause and re-run. The legacy mechanisms keep working the whole time.

## The clock facade (everything goes through it)

```bash
CLOCK="${CLAUDE_SKILL_DIR}/../../scripts/clock/clock.mjs"
```

Every command of the shared clock is `node "$CLOCK" <command> --machine` (`--machine`: the clock of this machine, never the one the stack of the folder's project names; the commands a section of its sheet gives take it too), and each command block below opens with this line again (a shell variable does not survive from one command to the next). Never call one of the clock's scripts directly, never read or edit the clock's own files by hand, never call the clock's address: what an earlier version left behind is read by the facade too (`migrate --dry-run`), not by looking into its folders. The facade knows which provider runs the clock: never name it yourself, and when a sentence to the user really needs its name, use the `displayName` that `node "$CLOCK" status --machine` returned.

Every command prints one JSON object. Exit codes: `0` done; `1` an error or a refusal (`error`, often with a `reason`); `2` or `3` the vault is closed (unlock it as Step 2 says, then run the same command again); `4` absent; `6` this clock cannot do it (the JSON carries a `procedure`); `7` the clock is not set up yet, or the key of its provider is not in the vault (a `procedure` too). A `procedure` is a sentence to follow, or the path of a setup sheet with one of its sections (a path from the plugin's root: read the sheet at `${CLAUDE_SKILL_DIR}/../../<path>`; the clock's own sheet is also what `node "$CLOCK" requirements --machine` returns as `setup`). Read the section it names, never guess the procedure.

The guardrail asks the user for confirmation before every command that changes the clock (`setup`, `migrate` without `--dry-run`, `put-secret`, `refresh-secrets`): say in one sentence what is about to happen, run the command, and that question is the user's yes. Reading (`status`, `jobs`, `last-runs`, `slots`, the dry runs) and running a job by hand (`trigger`) are free.

---

## Step 1 - Detect what needs migrating (do this FIRST, before anything)

```bash
CLOCK="${CLAUDE_SKILL_DIR}/../../scripts/clock/clock.mjs"
node "$CLOCK" migrate --machine --dry-run
```

The dry run changes nothing, and answers on any machine, a shared clock set up or not: it reads what an earlier version left behind and says what the migration would take over.

- **`nothing: true`** then there is nothing to migrate. Tell the user, in one friendly sentence, that everything is already up to date (fresh install, or already migrated) and STOP here. Do not run any of the following steps. (This is the expected result for anyone who never used a pre-2.5 version.) One exception: when the answer carries `empty`, an old mechanism is still on the machine with nothing left to take over (no database, no task). Nothing is waited for: offer to retire it (Step 6, with its explicit yes, `empty` in place of `retire`), then stop.
- **`migrated` is not empty, with `unchanged: true`** then the shared clock already carries everything the old mechanisms held (an earlier run migrated them, and they were not retired then). Nothing is to be carried over again: go to Step 5 to verify, then Step 6 with the `retire` this answer lists.
- **`migrated` is not empty** otherwise, then continue. Each entry names an old mechanism (`legacy`) and what it holds (`detail`); the ones the user does not have are in `skipped`. List them to the user in plain words (which of the three old mechanisms they have) and tell them you will consolidate them, safely, step by step. `needsSetup: true` says this machine holds no folder of the shared clock yet: Step 3 reads where the account's clock stands and creates it when the account has none; when it already runs, Step 4 takes it over on its way.
- **Exit code `2` or `3`** then the vault is closed: do Step 2, then run this dry run again.

## Step 2 - Prerequisites

The migration reads the key of the clock's provider (and the database provider's key and the key the alerts are sent with, for backups/quota) from the vault. Ensure it is unlocked: follow **`_ensure-vault`**. Nothing else to load: the clock facade reads its key from the vault by itself.

## Step 3 - Provision the unified shared clock (idempotent)

```bash
CLOCK="${CLAUDE_SKILL_DIR}/../../scripts/clock/clock.mjs"
node "$CLOCK" status --machine
```

It changes nothing and says where the account's clock stands (`displayName`: the name of its provider, the one to say to the user). Read the answer in this order:

- `connected: false` with `reason: "no-key"`: the key of the clock's provider is not in the vault. Stop and say so in plain words (usually: run `/start-hypervibe-code`, which sets up what the shared clock needs).
- `state: "unknown"`: nothing could be read (`reason` and `detail` say why). **Create nothing**: a clock that could not be read is never taken for an absent one. Say why in plain words, and stop until it can be read: retry in a moment, or, when the answer carries a `procedure`, read the section it names and say what it asks.
- `state: "deployed"` and `upToDate: true`: the clock is in place and in step. **Do not run anything**, go to Step 4.
- `state: "deployed"` with `reason: "behind"` (`behind` lists why): the clock is in place and runs an older version of its code. This skill never changes the clock's code: say it in one sentence (your shared clock runs an older version of its code; `/update-hypervibe-code` brings it up to date) and go to Step 4.
- `state: "deployed"` with `reason: "held-elsewhere"` or `reason: "ahead"`: nothing can be changed on the account's clock from this machine as it stands (it keeps its registry on the machine that set it up, or it runs a newer version of its code than this plugin). The answer carries the `procedure` to read: follow it with the user, and stop.
- `state: "absent"`: the clock is to be created. `node "$CLOCK" setup --machine --dry-run` changes nothing and says what the real run would do (`state: "would-create"` or `"would-repair"`, `reasons` says why). Say in one sentence what is about to happen on the user's account at the clock's provider, then run the real command below; the guardrail asks for confirmation at that moment, and that question is the user's yes (3.1.6):

```bash
CLOCK="${CLAUDE_SKILL_DIR}/../../scripts/clock/clock.mjs"
node "$CLOCK" setup --machine
```

Parse the JSON. Expect `state: "created"` or `"existing"`, with `deployed: true`. On a non-zero exit code (the JSON carries `error`), stop and explain it in plain words: when it carries `procedure`, read the section it names and relay it (usually: run `/start-hypervibe-code`, which sets up what the shared clock needs).

## Step 4 - Carry over the legacy configurations

Say in one sentence what is about to happen (the jobs of the old mechanisms join the shared clock; nothing of theirs is deleted nor changed), then:

```bash
CLOCK="${CLAUDE_SKILL_DIR}/../../scripts/clock/clock.mjs"
node "$CLOCK" migrate --machine
```

Parse the JSON:
- `migrated` - what was carried over (the databases to back up, the quota watch, the scheduled tasks). Recap it in plain words. Each `detail.joined` says how much actually joined the clock: what the shared clock already carried keeps the values it has there (a schedule changed since, a paused job, its alert address), the old copy never overwrites it.
- `skipped` entries about mechanisms the user does not have are NORMAL, not errors.
- `confirmed` - `true`: the clock, read back at its provider, carries what was carried over. Anything else: say frankly that the migration is not confirmed yet, and do not go past Step 5 before it is.
- `secretsPut` / `missingSecrets` - the keys the shared clock needs (the ones the database module declares for the backups, plus the keys the quota watch and its alerts use) are put from the vault automatically. If anything remains in `missingSecrets`, the vault did not give that key: open the vault (or have the key filed in it), then run `node "$CLOCK" refresh-secrets --machine`, whose answer names what was put (`put`) and what the vault still did not give (`missing`).
- `routeSecrets` (only when old scheduled tasks were carried over) - these secret VALUES cannot be read back from where the old mechanism kept them. For each name (e.g. `CRON_SECRET_MYAPP`), the value lives in the matching project's `.env` file under `CRON_SECRET`. If you know where that project is, put it from there: the value goes from that `.env` to the clock on the standard input, without passing through the conversation, and nothing is sent when it is absent:
  ```bash
  CLOCK="${CLAUDE_SKILL_DIR}/../../scripts/clock/clock.mjs"
  V=$(node "${CLAUDE_SKILL_DIR}/../../scripts/env-value.mjs" --project-dir "<that project's folder>" CRON_SECRET) && [ -n "$V" ] \
    || { echo "CRON_SECRET is not in that project's .env: nothing was put on the clock."; exit 1; }
  printf '%s' "$V" | node "$CLOCK" put-secret --machine <NAME>
  ```
  Otherwise ask the user where that project's folder is. Until a secret is put, that specific scheduled task is skipped, nothing crashes. Tell the user which ones still need their key.
- `retire` and `procedure` - the folders of the old mechanisms (`legacy`, `dir`), and the section of the clock's setup sheet that says how they are retired. Keep both for Step 6: nothing is retired before Step 5 passes. `empty`, when present, lists an old mechanism that had nothing left to take over: it is retired the same way in Step 6, and nothing has to be verified for it first.

## Step 5 - Verify before touching anything legacy

```bash
CLOCK="${CLAUDE_SKILL_DIR}/../../scripts/clock/clock.mjs"
node "$CLOCK" jobs --machine
node "$CLOCK" last-runs --machine
```

Check every migrated job is listed with the right `schedule`, and with `confirmed: true` (the clock's provider shows this very list; otherwise `why` says why). `last-runs` says what the provider saw run: `state: "running"` expected. Then force a real run of ONE migrated job and verify its effect. A job is designated by its project and its task (the account's own job, the quota watch, has no project: `--account` instead of `--project`): read them in the `jobs` answer, never write them from memory. If `trigger` answers exit code `6` (this clock cannot run a job by hand as it stands: `procedure` names the section of its setup sheet that says what is missing), no run can be forced: verify at the next scheduled run instead (`last-runs`, and the clock's logs of the last point below), and say so.

- **If backups were migrated**: a backup is a job whose `module.job` is `snapshot` in the `jobs` answer above. `node "$CLOCK" trigger --machine --project "<one migrated project>" --task "<its task>"` (one database at a time), wait ~30 seconds, then verify that a fresh copy named `bk-<project>-r-<today>` exists for that database: the same `jobs` entry gives its `module.target.databaseId`, and `node "${CLAUDE_SKILL_DIR}/../../scripts/db/db.mjs" copies --id "<databaseId>"` lists the copies of that very database (the database facade reads the provider's key from the vault; exit code 4 means the account the key reads no longer holds that database: trigger another project's backup). This is the strong proof.
- **If only scheduled tasks were migrated**: trigger one of them the same way (a job whose `kind` is `route`) and confirm the target endpoint answered (or read the clock's logs while triggering: `node "$CLOCK" logs --machine` returns the `procedure` to follow).

Do not continue until a verification passes. If it fails, say so honestly, LEAVE the legacy mechanisms in place (they still work), and troubleshoot.

## Step 6 - Decommission the old mechanisms (with explicit consent)

Show the user what will be removed and why it is now safe (the shared clock is deployed and verified; retiring the old mechanisms gives back the triggers they hold on the account). Ask for an explicit yes. Then retire each old mechanism the way the clock's setup sheet says: the migration's answer named the section (`procedure`) and listed the folders (`retire`: `legacy`, `dir`). Read that section, follow it for each folder, and ARCHIVE the folders rather than deleting them:

```bash
# for each `dir` of `retire` (uses today's date):
D=$(date +%Y-%m-%d)
[ -d "<dir>" ] && mv "<dir>" "<dir>-decommissioned-$D"
```

Tell the user the archived folders can be deleted after a few healthy cycles (for example after the next 1st-or-15th backup run).

If the user prefers NOT to decommission yet: fine, stop here. Warn them that until they do, the old and new mechanisms both run (duplicate backups each cycle, and the triggers the old ones hold on the account stay taken), and they can re-run `/start-hypervibe-code` any time to finish.

## Step 7 - Final recap (plain words)

Summarize: what was migrated, what was verified (with the concrete proof, e.g. "a fresh backup was created a minute ago"), what the account has left for other triggers now that the old mechanisms are retired (`node "$CLOCK" slots --machine`: `used`, `left`), where the shared clock runs now (the `displayName` that `node "$CLOCK" status --machine` returned), and how to interact with it from now on: just ask Claude ("show my scheduled tasks", "run a backup right now", "change the quota alert threshold"). No further action is needed unless some `routeSecrets` remain.
