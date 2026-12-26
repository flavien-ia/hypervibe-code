---
name: add-cron
description: "Add a scheduled task (cron) to the project: a protected /api/cron route registered on the account's shared clock, or on the schedule of the project's own repository when no shared clock is set up. Triggered by an event rather than a clock? /add-automation."
argument-hint: "[description of what the cron should do]"
compatibility: "Agent Skills standard (Claude Code or Codex). Requires Node.js; most workflows also use pnpm, git, and project CLIs (the forge's and the hosting provider's)."
---


# Add Cron - Scheduled tasks (auto-routing between 2 clocks)

## Communication
- Detect the user's language from the conversation (the user's own messages, anywhere in the session - not just this invocation: a bare slash command like `/bootstrap` carries no language signal by itself). If nothing in the conversation gives a signal, fall back to the OS locale (`node -e "console.log(Intl.DateTimeFormat().resolvedOptions().locale)"`) before defaulting to English. ALWAYS reply in that language for every user-facing message: questions, progress, confirmations, summaries, errors - including any example text quoted in this skill, which is illustrative and must be translated, never sent verbatim.
- Use plain, non-technical business language. Never expose internal script names (*.mjs) or jargon; describe actions in human terms.
- When generating user-facing content for the scaffolded project (UI labels, emails, copy), write it in the user's language too.
- Show progress as a short natural-language checklist (in-progress and done states).

You add a scheduled task to the current Next.js project. You **decide yourself** which clock is best, based on the nature of the task. You ask the user NOTHING about this choice - you act, then you explain in 1 sentence what you did in the final summary.

## Rules of use

- **The source of truth.** For each piece of data, say which tool holds the reference and read it there, never in a copy and never from memory. When that tool cannot be reached, say so and stop instead of answering from elsewhere.
- **A result with its proof.** Announce a result with what proves it: where it was read, when, and the figure or the line itself. Never say that something is done or checked without it.

## Non-tech audience: language rules

The users of this plugin may be non-technical. In EVERYTHING you show to the user:

- **Zero gratuitous jargon**. No "Worker", "Action", "workflow", "endpoint", "slot", "trigger", "cron expression", "bearer token", "repo", "yaml" without explanation. When a technical term is unavoidable, put it in parentheses or explain it in a short clause.
- **Speak in business terms, not infrastructure**. Say *"a scheduled task"* rather than *"a cron"*, *"your shared clock"* / *"your project's own schedule"* rather than a clock's technical name, *"your site"* rather than *"your Next.js endpoint"*, *"your keys"* rather than *"your env vars"*.
- **NEVER suggest commands to type**. The user does not open a terminal. When an action is possible (delete, test, view the logs, change the schedule), offer it in natural language - *"tell me 'delete task X' and I'll take care of it"*, *"do you want me to run it right now to test it?"*. Claude executes, the user does not type.
- **Avoid tech anglicisms** (*"skipped"*, *"overkill"*, *"fallback"*, *"deploy"*) in user-facing blocks. Internal use only.

---

## Architecture (identical for both clocks)

```
Clock → fetch() → the site /api/cron/<task-name> (protected by CRON_SECRET)
```

The business logic always lives in Next.js (`/api/cron/<task-name>/route.ts`), protected by a `CRON_SECRET` bearer. The clock only pings the endpoint at the desired time. What changes between the options is solely **who presses the button**.

## The two options

### 1. The shared clock - the DEFAULT (precise, one clock for everything)
The account's shared clock, used by ALL the user's projects and roles (scheduled pings, database backups, quota watch). A new task is registered on it through its facade (Step 6): nothing of its own to create or maintain, no matter how many tasks and projects use it. How often it can run a task and what the account has left are read through that facade, never assumed (`node "$CLOCK" limits`, `node "$CLOCK" slots`; `CLOCK` is set in Step 0). This is where virtually every scheduled task belongs.

### 2. The project repository's own schedule (when no shared clock is set up)
The forge that keeps the project's code runs the task from the project's repository: one automation per task, written in the project, running once it is published on the default branch. Used ONLY when no shared clock is set up on this machine. The project's choice is written in its stack manifest, so it keeps its tasks there on any machine until they are moved (Natural-language management). Free on a public repository; on a private one each run counts at least one minute of the account's monthly automation minutes, shared by all its private repositories (the registration's answer says how many). Five minutes at the shortest, and **a run can start late under load** (up to an hour, mostly at the start of an hour). What this clock allows is read through the clock facade once the project chose it (`node "$CLOCK" limits`), never assumed.

---

## Preflight - vault unlocked

This skill reads the shared clock's key from the vault, through the clock's facade → first, make sure it is unlocked: follow **`_ensure-vault`**. (Not needed for a project whose tasks run on its repository's own schedule: that clock holds no key.)

---

## Step 0 - Preflight: the project's clock

Read which clock this project uses, and make sure it is in place (a read first: nothing changes when the clock is already there). Run it from the project's folder: a project may have chosen a clock of its own.

```bash
CLOCK="${CLAUDE_SKILL_DIR}/../../scripts/clock/clock.mjs"
node "$CLOCK" status
```

`$CLOCK` is the clock facade: everything this skill does on the shared clock goes through it. Shell variables do not persist between commands, so each block below sets it again. Every facade command prints one JSON object. Exit codes: `0` done; `2` or `3` the vault is closed (`_ensure-vault`: unlock, then run the same command again); `4` absent; `6` this clock cannot do it through the harness; `7` not set up yet; `1` anything else (relay the `error`, translated). When an answer carries a `procedure` (an error, or an answer that needs the user), it names a section of the clock's setup sheet (the sheet's path from the plugin's root, then `#` and the anchor of the section), unless it is a plain sentence to follow: read the section it names, at `${CLAUDE_SKILL_DIR}/../../<path>`, and say what it asks in plain words. Without a `procedure`, the sheet's path is `setup` in `node "$CLOCK" requirements`.

`status` reads and changes nothing. It names the clock's provider (`displayName`), who chose it (`chosenBy`) and whether it runs code (`runsCode`), and says where the clock stands:

- `chosenBy: "project"` and `runsCode: false` → this project already runs its tasks on its repository's own schedule (it chose it earlier, Step 6a): store `CHOICE=repository` and go on to Step 0.b. `state: "deployed"` is expected; `reason: "no-key"` (the forge's command line is not signed in on this machine) or `state: "absent"` → read the section `procedure` names, say what it asks (typically `/start-hypervibe-code`), and stop here.
- `state: "deployed"` and `upToDate: true` → the clock is in place and in step: store `CF_OK=true` (silent).
- `state: "deployed"` and `upToDate: false` (`reason: "behind"`) → the clock is in place but runs an older version of its code, and nothing here brings it up to date on the way. Say it in one sentence (*"your shared clock runs an older version of its code; /update-hypervibe-code brings it up to date"*) and continue with `CF_OK=true`.
- `state: "deployed"` with `reason: "held-elsewhere"` → the account's clock was deployed by an earlier version of the plugin, which kept its registry on the machine that set it up: nothing can be registered on it from here yet. The answer carries a `procedure`: read the section it names, tell the user what it says, and stop here.
- `state: "deployed"` with `reason: "ahead"` → the clock runs a newer version of its code than this plugin, and nothing is changed on it from a machine whose plugin is older. Say it in one sentence (*"your shared clock runs a newer version than the plugin on this machine; /update-hypervibe-code brings this machine up to date"*) and stop here.
- `connected: false` with `reason: "no-key"` → the key the clock is managed with is not in the vault: the shared clock is not usable on this machine. Store `CF_OK=false`. Do NOT abort: the project's own repository can still run the task (Step 4 chooses it). Mention `/start-hypervibe-code` as the way to connect the shared clock later.
- `state: "unknown"` with any other `reason` → nothing could be read (`reason` and `detail` say why). Never take it for "absent": **create nothing**, say why in plain words, and stop here. A passing failure (`unreachable`) is tried again in a moment; for the others, the answer carries a `procedure`: read the section it names.
- `state: "absent"` → the clock is to be created. Look first, without changing anything:

```bash
CLOCK="${CLAUDE_SKILL_DIR}/../../scripts/clock/clock.mjs"
node "$CLOCK" setup --dry-run
```

The dry run says what the real run would do: `state: "would-create"` or `"would-repair"` (`reasons` says why). Say in one sentence what is about to happen on the user's account (name where the clock runs with the `displayName` that `status` returned), then run the real command below; the guardrail asks for confirmation at that moment, and that question is the user's yes (3.1.6):

```bash
CLOCK="${CLAUDE_SKILL_DIR}/../../scripts/clock/clock.mjs"
node "$CLOCK" setup
```

Parse the JSON:
- `state: "created"` → store `CF_OK=true`, and one sentence to the user: *"I set up your shared clock, a single mechanism that will serve all your projects"*. `state: "existing"` → `CF_OK=true` (silent).
- An error instead (`{ error, reason, procedure }`, a non-zero exit code) → the clock was not set up. Exit code `7` (something is missing on this machine, the sheet `procedure` names says what) → same as the `no-key` case above: `CF_OK=false`, the task can still go to the clock Step 4 falls back to. Any other error → say why in plain words and stop here.

Whether the clock has an alert channel (where a task that fails is reported) is read again in Step 6, in the registration's own answer.

### Step 0.b - Sanity check (is the need really a cron?)

Briefly verify that the user's need is really a cron:

**Good candidate:**
- Periodic tasks that run inside one of the site's functions (within the host's maximum request duration, `maxRequestSeconds` in `node "${CLAUDE_SKILL_DIR}/../../scripts/host/host.mjs" limits`; stateless)
- Daily, hourly, or every-N-minutes schedules
- No need for persistent in-memory state between runs

**Bad candidate (say it plainly, and set nothing up as is):**
- Work longer than that maximum duration: offer to cut it, the app records what is to be done and the task handles a few at each pass
- A continuous listener (WebSocket, queue consumer), or a state kept in memory between runs: this plugin does not build a program that never stops
- Something triggered by an event rather than a time → `/add-automation`

If no red flag, continue silently.

---

## Step 1 - Get the cron description

If the user passed a description as an argument (`$ARGUMENTS` not empty), use it directly. **Do not ask.**

Otherwise, ask:

> What will this scheduled task be used for?
>
> Describe in one sentence what it should do, e.g.:
> - *"send a weekly SEO report by email"*
> - *"reset user quotas at midnight"*
> - *"sync the mailing list's contacts every hour"*
> - *"clean up temporary files every night"*

Capture the answer in `TASK_DESCRIPTION`.

---

## Step 2 - Project prerequisites

Invoke `_detect-project-root` to retrieve `PROJECT_NAME`, `WEB_DIR`, `IS_NEXTJS`, `IS_MONOREPO`. Abort if `IS_NEXTJS=no`.

---

## Step 3 - Ask for the schedule

> When do you want this task to run?
>
> Say it in your own words, for example: *"every day at 9am"*, *"every Monday morning"*, *"every hour"*, *"on the 1st of the month at midnight"*.

Convert it into a 5-field cron expression **in the user's local time**, and name their timezone (an IANA name such as `Europe/Paris`: `node -e "console.log(Intl.DateTimeFormat().resolvedOptions().timeZone)"`). Store them in `CRON_EXPR` and `TASK_TZ`, and keep the human-readable version in `CRON_HUMAN`. A clock that keeps a timezone keeps nine in the morning at nine when the clocks change. Only when the clock answers that it runs in UTC (exit code `6` in Step 6), convert the schedule to UTC and run the command again without `--timezone`:

```
Bash: date -u +%H
# To convert a local time to UTC, on a clock that runs in UTC only
```

**Cadence guard (database wake cost, apply BEFORE accepting the schedule).** If the cron route touches the database, every tick wakes the database's compute, which then stays awake for as long as its provider keeps it after the last query (`limits.idleAfterSeconds`, from `node "${CLAUDE_SKILL_DIR}/../../scripts/db/db.mjs" limits`). The math adds up fast against a free plan's monthly compute hours per database (`limits.perDatabase.computeHours`), and it is COMPUTED, never guessed: each tick costs about `limits.idleAfterSeconds` of time awake (plus the handler's own run), an hour awake costs `limits.computeHoursPerAwakeHour` compute hours, and a cadence at or under the idle delay keeps the database awake around the clock (about 730 hours a month). Work the numbers out for the cadence asked and say them against the ceiling. A plan billed by use has no ceiling (`limits.perDatabase.computeHours` is null): `limits.price` says what an hour awake costs (`perAwakeHour`, in `currency`), so say the cost in money instead (the hours awake in a month, about 730 at most, times that price). So:
- If the user asks for a sub-hourly cadence, check whether the actual send/processing windows tolerate hourly (a catch-up window in the handler almost always makes hourly enough , an idempotent handler with a 90-min window is always covered by an hourly tick). If so, propose hourly and explain the quota cost in one sentence.
- Avoid night ticks when the task only matters during the day: prefer `0 6-22 * * *` over `0 * * * *` when it fits.
- Never schedule below every 15 min without the user explicitly acknowledging the compute cost.

Also ask:

> Give a short name for this task, so we can recognize it easily later. For example: `rapport-hebdo`, `sync-clients`, `nettoyage`.

Store it in `TASK_NAME` (kebab-case ASCII).

---

## Step 4 - Infer the clock (silently)

**You ask the user nothing.** The logic is simple: the shared clock when it is there, the fallback clock otherwise. A task never gets a clock of its own: earlier versions could give it one, and the account's shared clock does the same thing for every task (the last section says what to do with one that exists).

| Case | What Step 0 found | → `CHOICE` |
|---|---|---|
| 1 | `CF_OK=true` | `shared` (the default for virtually everything) |
| 2 | `CF_OK=false` (no shared clock on this machine) | `repository` |
| 3 | the project already chose its repository's schedule | `repository` |

Also build `REASON` (1 non-tech sentence) for the final summary:
- `shared`: *"I put it on your shared clock: it runs on time, and it serves all your projects at zero extra cost"*
- `repository`: *"No shared clock is set up on this machine, so your project's own repository runs the task (<displayName>): free on a public repository, while on a private one each run counts at least one minute of its monthly allowance, and a run can start late under load. If that ever matters, /start-hypervibe-code sets up your shared clock, and I can move the task there."*

If `CHOICE=repository` AND the task smells timing-critical (frequency > 1x/hour, "exactly at midnight", "reset", user-visible consequence when late), be honest in the final summary about the concrete impact of a possible delay.

---

## Step 5 - Generate CRON_SECRET (if absent)

Check whether `CRON_SECRET` already exists in `.env`:
```bash
grep -q "^CRON_SECRET=" .env 2>/dev/null && echo "exists" || echo "missing"
```

### If missing
Generate it and send it to the project in one command: the value goes from the generator into `.env` and the site's hosting, never into the conversation nor into a process argument (`printf` is a shell builtin):

```bash
NEW_VALUE=$(node "${CLAUDE_SKILL_DIR}/../../scripts/generate-secret.mjs" --format hex --length 32) && [ -n "$NEW_VALUE" ] \
  || { echo "The generator failed: nothing was written."; exit 1; }
printf 'CRON_SECRET=%s\n' "$NEW_VALUE" | node "${CLAUDE_SKILL_DIR}/../../scripts/push-env-vars.mjs" --stdin
```

### If present
Nothing to do here. The commands below read it from `.env` themselves (the shared clock's command reads it by itself; the others through `env-value.mjs`, into a shell variable): the value never appears in the conversation.

---

## Step 6 - Implement according to `CHOICE`

### If `CHOICE=shared` → the shared clock (one command does everything)

**The route goes online BEFORE the clock calls it.** The clock calls the site in production, never this machine: a route file that exists only here answers 404, and every run fails, silently, until the next deployment (seen on 16/11/2026: a task registered on a route that was never committed). So, when `src/app/api/cron/<TASK_NAME>/route.ts` does not exist yet in `<WEB_DIR>`:

1. Create the route alone, no clock is asked anything: `node "${CLAUDE_SKILL_DIR}/../../scripts/clock/schedule-route.mjs" --web-dir "<WEB_DIR>" --task "<TASK_NAME>" --route-only`.
2. Commit it by name (`git add "<route.file>"`, never `git add -A`), with `.hypervibe/stack.json` when this skill wrote it.
3. Put it online. **How this project goes online is asked first, never assumed**: `node "${CLAUDE_SKILL_DIR}/../../scripts/host/publish.mjs" --check --project-dir "<project-root>"`. `how: "repository"`: go on as written here. `how: "host"`: the site is built at its host from this machine, where a push publishes nothing and the project may have no repository at all: follow that answer's `do` in place of the push, the redeployment and the wait written here. Where a push deploys: say it in one sentence first (*"to put the route online I need to publish it: may I push?"*), and push only on the user's explicit yes (the guardrail asks too). Without that yes, stop here and say plainly that the task is not registered yet, because it would call a route that is not online.
4. Follow THAT deployment by its commit, never a hand-rolled loop: `node "${CLAUDE_SKILL_DIR}/../../scripts/host/wait-deploy.mjs" --project-dir "<project-root>" --sha $(git rev-parse HEAD) --target production --timeout 600`.
5. Check the route online, without its secret: it must answer `401` (`curl -s -o /dev/null -w "%{http_code}" -X POST "<site address>/api/cron/<TASK_NAME>"`). `404` → not online yet: say so, and do not register.

Then register the task as below. When the route already exists, register directly: the command checks the route online right after registering (`route.live`) and says when it is not.

Say in one sentence what is about to happen (the task goes on the shared clock, which will call the site's route on that schedule), then run the command; the guardrail asks for confirmation at that moment, and that question is the user's yes:

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/clock/schedule-route.mjs" \
  --web-dir "<WEB_DIR>" \
  --project "<PROJECT_NAME>" \
  --task "<TASK_NAME>" \
  --schedule "<CRON_EXPR>" \
  --timezone "<TASK_TZ>"
```

Two optional flags: `--project-dir "<folder>"` when the project's stack manifest lives elsewhere than the web folder, and `--url "https://<its own domain>/api/cron/<TASK_NAME>"` only when the site answers on a domain of its own (the address is checked against the project's site either way). Nothing else to pass: the command reads the project's secret and the site's address itself.

This single call: creates the protected Next.js route (if absent, never overwritten), reads the site's production address at its host (never written by hand), puts the project's `CRON_SECRET` on the shared clock from the project's `.env` (the value never appears in the conversation), registers the task, and reads the clock back. Everything is tried at blank first: a refusal leaves nothing behind. Parse the JSON:
- `registered: true` → the clock, read back at its provider, carries the task. `replaced` says whether a task of that name was already there (same project + same task = update in place), `route.created` whether the route file was just written, `url` the address the clock will call.
- `registered: false` → the task is NOT on the clock, whatever the rest says: tell the user plainly, with `reason`.
- `route.live` (asked right after registering, without the secret): `true` → the route answers online (401 without its secret). `false` (it answers 404) or `route.committed: false` → the answer carries a `warning`: the task is on the clock and **every run fails until the route is online**. Say it plainly, never "the task is in place", and do the steps of `publish.steps` with the user (commit, push on their explicit yes, follow that deployment, check 401). `null` with `publish.needed: null` → nothing could tell: check the route online yourself (step 5 above) before saying it works.
- `missingSecrets` should be empty (the project's secret was just put: `secret.put`). If not, the task will not run until those keys are on the clock: say so, and put what can be (`node "$CLOCK" refresh-secrets` for the keys the vault holds; `CLOCK` as in Step 0).
- `behind` → the clock runs an older version of its code: the one sentence of Step 0, if not said yet.
- `alert: "missing"` → the clock has no alert channel yet: the paragraph below says what to tell the user. With an `alertProcedure` in the same answer, this clock has no alert address to set at all: read the section it names, say what it says about who is told when a task fails, and do not suggest `/quotas`.
- `alertKey: "missing"` → the clock has its alert channel, and not the key its emails are sent with: until that key is on the clock no mail can leave, for this task or for any other. Say so plainly, then read the section `alertKeyProcedure` names and do what it says with the user.
- An error instead (nothing was changed): exit code `4` with `reason: "no-site-secret"` → `CRON_SECRET` is not in the project's `.env`: see Step 5. Exit code `7` with `reason: "no-address"` → the site has no address at its host yet: put it online first, then run this again. Exit code `7` otherwise → nothing can be registered on the clock from this machine yet (the account has none, or it keeps its registry on another machine: read the sheet `procedure` names): back to Step 0. Exit code `1` with `reason: "behind"` or `"ahead"` → the clock runs another version of its code than this plugin, and no change is deployed on it from this machine as it stands: read the section `procedure` names and do what it says with the user (`behind`: bring the clock up to date, with their agreement; `ahead`: the plugin of this machine is updated first), then run this again. Exit code `1` with `reason: "not-the-site"` → the address is not the one of this project's site (correct `--url`, or drop it); any other exit code `1` → relay `error` (often a schedule the clock cannot read). Exit code `6` → this clock runs in UTC: write the schedule in UTC (Step 3).

**If the task ever answers in error** (expired secret, renamed route, application crash), the shared clock emails its alert channel, at most once every 6 hours per task. Worth telling the user in plain words: a scheduled task that fails does not retry on its own, so the mail is what tells them the work did not happen. If the clock has no alert channel yet (`alert: "missing"` in the answer above), the failure is only written to the clock's logs, which nobody reads - in that case say so, and suggest running `/quotas`, which sets that address. None of this paragraph applies to a clock whose answer carries an `alertProcedure`: it emails nobody, and the section it names says how a failure is seen.

### If `CHOICE=repository` → the project repository's own schedule

The forge that keeps the project's code runs the task itself, from the project's repository: one automation per task, written in the project, which runs once it is published on the default branch. Everything goes through the clock facade, which reaches the forge through its own facade: never write the automation by hand, never call the forge's command line yourself.

#### 6a. The project chooses its repository's schedule (once)

When Step 0 did not already find this choice (`chosenBy: "project"` on a clock that runs no code), write it in the project's stack manifest:

```bash
CLOCK="${CLAUDE_SKILL_DIR}/../../scripts/clock/clock.mjs"
node "$CLOCK" use forge --project-dir "<project-root>"
```

The answer names the file it wrote (`file`, the project's `.hypervibe/stack.json`): it is committed with the task (6c), so the project keeps its tasks there on any machine. Then read that clock:

```bash
CLOCK="${CLAUDE_SKILL_DIR}/../../scripts/clock/clock.mjs"
node "$CLOCK" status --project-dir "<project-root>"
```

- `state: "deployed"` → keep `displayName` (the name to say: never one learnt elsewhere), `private` and `notifies`.
- Anything else (`reason: "no-key"`: the forge's command line is not signed in on this machine; `state: "absent"`: the folder has no repository at the forge yet) → take the choice back, so that nothing is left half done, then read the section `procedure` names and say what it asks (typically `/start-hypervibe-code`, or `/bootstrap` to put the project at the forge first), and stop here:

```bash
CLOCK="${CLAUDE_SKILL_DIR}/../../scripts/clock/clock.mjs"
node "$CLOCK" use --unset --project-dir "<project-root>"
```

#### 6b. The task, in one command

The same command as the shared clock's: it creates the protected route (if absent, never overwritten), reads the site's production address at its host and checks it is the project's own (never written by hand), puts the project's `CRON_SECRET` from its `.env` in the repository's secrets (the value never appears in the conversation), and writes the task's automation in the project, from the one template the forge's module ships. This clock keeps a timezone: write the schedule in the user's local time and name their timezone (an IANA name such as `Europe/Paris`, `node -e "console.log(Intl.DateTimeFormat().resolvedOptions().timeZone)"`), so that nine in the morning stays nine when the clocks change. Say in one sentence what is about to happen; the guardrail asks for confirmation at that moment, and that question is the user's yes:

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/clock/schedule-route.mjs" \
  --web-dir "<WEB_DIR>" \
  --project "<PROJECT_NAME>" \
  --task "<TASK_NAME>" \
  --schedule "<CRON_LOCAL>" \
  --timezone "<TASK_TZ>"
```

Parse the JSON:
- `registered: false` with `pending: "publication"` → expected here: the task is WRITTEN in the project (`file`, from the repository's root), and does not run yet. `route.file` is the route's file, `route.created` whether it was just written. `rootFile`, when present: the one file this forge reads to find its automations, written because it was missing: publish it with the task. `armed: true`: this forge keeps the task's schedule apart from its file, and the schedule is already made in your name (`nextRunAt`: when the forge says it runs next): it starts running once the file is published.
- `secret.put: true` → the repository holds the project's `CRON_SECRET`. `missingSecrets` should be empty; if not, the task would fail at each run: say so plainly.
- `minutesPerMonth` (the runs a month that count against the account's monthly automation minutes: a private repository's on the default forge, at least one minute each; every project's, by the second, on a forge that counts them all) or `sleepsWhenIdle` (a public repository on the default forge: free, but the forge puts its scheduled tasks to sleep after 60 days without any activity in the repository): keep them for the summary. `notifies` says who the forge tells of a failure. Both at once, with `visibility: "unknown"`: the forge did not say whether the repository is private: say both, never one guessed. `mayWriteAutomations: null`: the forge did not say whether this machine's sign-in may push an automation's file; if the push of 6c is refused for that reason, `/start-hypervibe-code` renews the sign-in with that right.
- An error instead (nothing was changed): exit code `4` with `reason: "no-site-secret"` → see Step 5; exit code `7` with `reason: "no-address"` → the site has no address at its host yet: put it online first; exit code `7` with `reason: "no-write-right"` → this machine's sign-in at the forge may not push an automation's file, so nothing was written (neither the route nor the task): say it in plain words, and `/start-hypervibe-code` renews the sign-in with that right (the section `procedure` names); exit code `6` with a `procedure` (a step shorter than this clock keeps) → read the section it names, and offer a slower schedule; exit code `1` with `reason: "edited"` → an automation of that name is already in the project, written by hand or by an earlier version (the last section): it is the user's, and the harness never replaces it; say it, and offer to remove it first (Natural-language management, "delete this task"); exit code `1` with `reason: "not-the-site"` → the address is not the project's site (correct `--url`, or drop it); exit code `1` with `reason: "root-not-including"` → the project's own root file for the forge does not include the harness's automations: nothing was written; say what to add (the section `procedure` names), and register again once it is added; exit code `7` with `reason: "no-schedule-right"` → the task's file is written, and the forge makes its schedule only for whoever may publish the project: say who (the section `procedure` names); any other error → relay it.

#### 6c. Publish it

The task runs once its automation is on the repository's default branch. Commit, by name, the files the answers named: the automation (`file`), the route when it was just created (`route.file`), the forge's root file when the answer named it (`rootFile`), and the stack manifest when 6a wrote it. Never `git add -A`:

```bash
cd "<project-root>" && git add "<file>" "<route.file>" .hypervibe/stack.json && git commit -m "feat: scheduled task <TASK_NAME>" && git push
```

With a `rootFile`, add it to the `git add` above.

When the current branch is not the repository's default branch (`defaultBranch` in `node "${CLAUDE_SKILL_DIR}/../../scripts/forge/forge.mjs" repository`), the task is written and runs only once that branch is merged: say so, and do 6d after the merge.

#### 6d. Check it for real, before saying it is in place

1. The push deploys the site where a push deploys it (how the project goes online is asked first, `node "${CLAUDE_SKILL_DIR}/../../scripts/host/publish.mjs" --check --project-dir "<project-root>"`: at `how: "host"` follow its `do`, a push publishes nothing there, the push above having then only carried the automation to the repository), and the route must be online before the task can call it. Follow THAT deployment, by its commit (never "the latest one"; `run_in_background` for a long one, never a hand-rolled polling loop):

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/host/wait-deploy.mjs" --project-dir "<project-root>" --sha $(git rev-parse HEAD) --target production --timeout 600
```

2. The task on the clock, as the forge shows it on the default branch:

```bash
CLOCK="${CLAUDE_SKILL_DIR}/../../scripts/clock/clock.mjs"
node "$CLOCK" jobs --project "<PROJECT_NAME>"
```

The task with `confirmed: true` is in place; `confirmed: false` comes with `why` (not published yet, or the forge could not be read): say it as it is.

3. One run now, followed to its end:

```bash
CLOCK="${CLAUDE_SKILL_DIR}/../../scripts/clock/clock.mjs"
node "$CLOCK" trigger --project "<PROJECT_NAME>" --task "<TASK_NAME>"
```

`ok: true`: the site answered well, the whole chain works (the secret, the address, the route). `ok: false`: `reason` gives the run's own words; the section `#trigger` of the clock's sheet (`node "$CLOCK" requirements` gives its path in `setup`) says what each means (HTTP 401: the repository's secret and the site's differ; HTTP 404: the route is not in production yet). Exit code `4` with `reason: "not-published"`: the automation is not on the default branch yet (6c). Only once this run went well is the task "in place".

---

## Step 7 - Update CLAUDE.md

Invoke `_update-claude-md` with:
- `custom` heading: `## Cron`
- Body (adapt to the type):

For a **shared clock** cron:
```
- **<TASK_NAME>** (shared clock) - `<CRON_EXPR>` (<CRON_HUMAN>) → registered as task `<TASK_NAME>` of project `<PROJECT_NAME>` → calls `/api/cron/<TASK_NAME>`
```

For a task on the **project repository's schedule**:
```
- **<TASK_NAME>** (the project's repository) - `<CRON_LOCAL>` <TASK_TZ> (<CRON_HUMAN>) → registered as task `<TASK_NAME>` of project `<PROJECT_NAME>` → calls `/api/cron/<TASK_NAME>`
```

Add as the section intro (created only once). A clock's lines are never written from memory: they are the `lines` that `node "$CLOCK" rules` returns for the clock this project uses, word for word (`CLOCK` as in Step 0, run from the project's folder):
```
Scheduled tasks. A clock pings the `/api/cron/<name>` endpoint on the Next.js side, protected by `CRON_SECRET`. The business logic lives in Next.js.
- <the lines `rules` returned>
```

And `env-vars`:
- `- \`CRON_SECRET\` - Bearer token used to authenticate cron clock against \`/api/cron/<name>\``

---

## Step 8 - Final summary

Choose the right block according to `CHOICE`, incorporating `REASON` in non-tech language.

### If `shared`
> ## ✅ Your task **<TASK_NAME>** is in place
>
> It will trigger **<CRON_HUMAN>**. <REASON>
>
> <If the shared clock was created on this occasion: *"I set up your shared clock for the first time: a single mechanism that will serve all your current and future projects at no extra cost."*>
>
> For now it does nothing concrete - I prepared the file where you will write what it should do (*<TASK_DESCRIPTION>*). Tell me what it should run and I'll code the logic for you.
>
> You can also ask me at any time:
> - *"run the task right now to test it"*
> - *"show me the latest triggers"*
> - *"change the schedule to X"*
> - *"delete this task"*

### If `repository`
> ## ✅ Your task **<TASK_NAME>** is in place
>
> It will trigger **<CRON_HUMAN>**. <REASON>
>
> I ran it once just now to check it: <the site answered well / what went wrong, from Step 6d>.
>
> A small reminder: a run can start late under load<, concrete consequence for this task if relevant>.<On a private repository (`minutesPerMonth`): Each run counts at least one minute of the monthly allowance of your project's repository, about <minutesPerMonth> minutes a month for this task.><On a public repository (`sleepsWhenIdle`): Runs are free, but the forge puts the task to sleep after 60 days without any change in the repository: I will tell you when I read your tasks, and one sentence wakes it.> If it ever fails, <displayName> emails you (`notifies`).
>
> **If the delay ever becomes a problem**, `/start-hypervibe-code` sets up your shared clock on this machine: then tell me *"move this task to my shared clock"* and I'll move it.
>
> For now it does nothing concrete - I prepared the file where you will write what it should do (*<TASK_DESCRIPTION>*). Tell me what it should run and I'll code the logic for you.

---

## Natural-language management (after setup)

On either clock, a task is designated by its project and its task (`--project "<PROJECT_NAME>" --task "<TASK_NAME>"`), never by a composed name - when in doubt, `jobs` shows each job's `project` and `task`. Everything below goes through the clock facade, run from the project's folder (it opens the clock this project uses), `CLOCK` as in Step 0 (set it again in each command: shell variables do not persist). The reads (`jobs`, `last-runs`, `logs`) and `trigger` are free. Before `pause`, `resume`, `unregister` and the Step 6 command, say in one sentence what is about to happen, then run the command: the guardrail asks for confirmation at that moment, and that question is the user's yes. On the project repository's schedule, a registration, a change of schedule and a removal are written in the project and take effect once published (Step 6c): say so, and publish.

- **"run the task right now"**: `node "$CLOCK" trigger --project "<PROJECT_NAME>" --task "<TASK_NAME>"` (it answers `started` and `at`; a clock that follows the run to its end, the repository's schedule among them, also answers `ok`, how the call to the site went, with `reason` when it did not go well). An error that carries a `procedure` (exit code `6`: this clock cannot run a task by hand as it stands) → read the sheet it names, and say when the task runs on its own instead.
- **"show me my scheduled tasks"**: `node "$CLOCK" jobs --project "<PROJECT_NAME>"` (on the shared clock, without `--project`, every project's; and a `cron-workers/` folder for a task an earlier version gave a Worker of its own: the last sections). Each job carries its `task`, its `schedule`, `enabled`, and `confirmed` (the clock's provider shows it; when it does not, `why` says why: on the repository's schedule, a task not published yet, or one the forge put to sleep). Present them in plain language.
- **"show me the latest triggers"**: `node "$CLOCK" last-runs` says when the clock last ran, as its provider saw it (`runs`, and `state`: `running`; `silent`, the most frequent task did not run when it should have, say it plainly; `idle`, nothing was due yet, the clock carries no task awake or the most frequent one was just registered; `unknown`, the runs could not be read, conclude nothing; and `late`, when the answer carries it: each task awake whose own last run, or first, is overdue, to be named even when `state` is `running`). For what the tasks wrote, `node "$CLOCK" logs` returns what can be read from here (`lines`, how each run ended when the provider keeps nothing of what it printed), `why` when something cannot be read (say it plainly, never leave the person with a bare pointer), and a `procedure` (and on the repository's schedule the `page` where the runs are read): read the sheet it names.
- **"pause this task"** / **"resume it"**: `node "$CLOCK" pause --project "<PROJECT_NAME>" --task "<TASK_NAME>"`, and `resume` the same way (`enabled` says where the task stands, `confirmed` that the clock was read back). On the repository's schedule, `resume` also wakes a task the forge put to sleep.
- **"change the schedule"**: re-run the Step 6 command with the new schedule (same project + same task name = update in place; on the repository's schedule, then publish).
- **"delete this task"**: `node "$CLOCK" unregister --project "<PROJECT_NAME>" --task "<TASK_NAME>"` (`removed: false`: the clock did not carry it; on the repository's schedule, `pending: "publication"`: publish the removal). Also offer to delete the now-unused `/api/cron/<TASK_NAME>` route.
- **"move this task to my shared clock"** (a project on its repository's schedule, once `/start-hypervibe-code` set up the shared clock): read the section `#move` of the clock's sheet (`node "$CLOCK" requirements` gives its path in `setup`) and follow it: each task removed and the removal published first, then the project's own choice taken out (`use --unset`), then each task registered from Step 0, which then finds the shared clock.
- If **after** the final summary the user says *"no, on my project's repository instead"*, restart from Step 6 with the forced `CHOICE=repository` (Step 6a writes the choice). Not before - the automatic decision is the default.


---

## Resource manifest (always)

Every cloud resource this skill creates or adopts is recorded in the project resource manifest (`.hypervibe/resources.json`, versioned with the code) - it is what `/save-project` and `/delete-project` read first, instead of guessing resources by name. Run the recording right after the resource exists; it is idempotent, silent on success, and stores identifiers only (never secrets). Full reference: the `_track-resource` skill.

Record the scheduled task, naming the clock that carries it (`clock=shared` on the shared clock, `clock=repository` on the project repository's own schedule):

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/manifest/manifest.mjs" add --project-dir "<project-root>" \
  --kind cron-job --name "<task-name>" --field clock=<shared|repository> --field "schedule=<cron-expr>" --added-by add-cron
```

The shared clock itself is not recorded here: it belongs to the account, not to this project, and it is never deleted with it. Nor is the repository's schedule: it is the project's repository, recorded on its own.

---

## A task that has a Worker of its own (earlier versions)

Earlier versions of this skill could give a task a Cloudflare Worker of its own: a `cron-workers/<TASK_NAME>/` folder in the project, and a Worker named `<project>-cron-<task>` on the account. This skill no longer creates one: the account's shared clock does the same thing for every task, on a single trigger, where each of these Workers takes one of the account's few. One that exists keeps running, and nothing here touches it unasked.

- **When the project has a `cron-workers/` folder**, say it once in the final summary, in plain words: this task has a clock of its own from an earlier version, it keeps working, and it can move to the shared clock whenever the user wants. It was never written in the project's resource manifest: `/save-project` and `/delete-project` only find it by its name.
- **The other skills still look after it**: `/rotate-secret` puts a new `CRON_SECRET` on it as on the shared clock (it reads the Workers kept in the project's folder), and `/delete-project` finds it by its name.
- **To run it by hand**, call the route with the project's `CRON_SECRET`, read from `.env` into a shell variable (the header reaches curl on its standard input, `-H @-`: the secret is never an argument):
  ```bash
  V=$(node "${CLAUDE_SKILL_DIR}/../../scripts/env-value.mjs" --project-dir "<WEB_DIR>" CRON_SECRET) \
    && printf 'Authorization: Bearer %s\n' "$V" | curl -s -X POST -H @- "<site address>/api/cron/<TASK_NAME>"
  ```
  (the site address: its production address, `url` in the answer of `node "${CLAUDE_SKILL_DIR}/../../scripts/host/host.mjs" address`, never composed from memory nor taken from the local `.env`, which holds the development address).
- **To move it to the shared clock** (only when the user asks), in one go, because between the first and the last step the task runs twice at each of its times:
  1. Register it on the shared clock with the Step 6 command: same project, same task name, the schedule read in `cron-workers/<TASK_NAME>/wrangler.toml` (`crons`). The route is already there and is never overwritten: read it first. The shared clock calls it with POST, where the Worker called it with GET: a route that only exports `GET` is given a `POST` that runs the same code (`export async function POST(req: Request) { return GET(req); }`) before the task is registered, or every call would be refused (405).
  2. Run it once (`trigger`) and check how the call to the site went.
  3. Put the old Worker to sleep: in `cron-workers/<TASK_NAME>/wrangler.toml` set `crons = []`, then `wrangler deploy` from that folder, after `eval "$(node "${CLAUDE_SKILL_DIR}/../../scripts/wrangler-env-init.mjs")"`, which hands wrangler the key from the vault (the guardrail asks for confirmation). Only when it sets `HV_ZONE_KEY` to `vault` or `env`: `closed` (open the vault first) or `none` (no key: `/start-hypervibe-code`) means no deployment, never one with wrangler's own session. The Worker stays on the account and never runs again. Nothing is deleted: tell the user they can remove that Worker in their Cloudflare dashboard whenever they like, and offer to remove the `cron-workers/<TASK_NAME>/` folder from the project once they have.
  4. Update the `## Cron` section of `CLAUDE.md` (the task is now on the shared clock).

---

## A task an earlier version wrote in the repository

Earlier versions of this skill wrote the automation of a task on the repository's schedule themselves, without the harness's mark, with two secrets of the repository (`CRON_SECRET`, and the site's address), and on a public repository a monthly empty commit to keep the tasks awake (it also triggered a deployment each month). Such a task keeps running, and nothing here touches it unasked.

- Once the project chose its repository's schedule (Step 6a), `jobs` shows it, and the harness never replaces it: a registration under its name answers `reason: "edited"`.
- **To bring it to the harness's form** (a time limit on each run, the site's address checked), only when the user asks: remove it (`unregister`, then publish the removal), then register it again with the Step 6 command, same name and schedule. The old secret holding the site's address can stay: nothing reads it any more, and removing it is the user's decision.
- `/rotate-secret` keeps its `CRON_SECRET` in step, whichever version wrote it.
