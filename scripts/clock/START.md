# What /start-hypervibe-code does for the clock

The account's shared clock: its creation, its alert channel, the quota watch and the clock's own watch. Read by `/start-hypervibe-code` when `scripts/stack/readiness.mjs check` names one of its sections (`procedure`, or the capability's `start`). Nothing here names a provider: each facade says which one answers, and its module's own sheet says what is particular to it. `${CLAUDE_SKILL_DIR}/../../` is the plugin's root, as in the skill that sent you here. Speak to the person in their language, in plain words.

## The shared clock and the quota alert {#clock}

Once **all the other dependencies are configured** (the tools installed and connected, the email service's key filed: the check says the clock last for that reason), set up the account's **shared clock**: ONE mechanism for all the account-wide scheduled jobs (the projects' scheduled tasks, database backups, quota alerts). Which provider makes it tick, and what that provider allows, are not yours to know by heart: the clock facade says it (`status` names the provider, `limits` and `slots` give its ceilings). Read where the clock stands first:

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../../"
CLOCK="$PLUGIN_DIR/scripts/clock/clock.mjs"
node "$CLOCK" status --machine
```

`$CLOCK` is the clock facade; shell variables do not persist between commands, so each command below sets `PLUGIN_DIR` and `CLOCK` again. Every command of the clock here carries `--machine`, those a section of its sheet gives included: it is the account's clock, the one of this machine, whatever folder /start-hypervibe-code runs in (without it, a project's folder that chose its repository's schedule would answer for its own clock, and the shared clock would go unmade). `status` reads and changes nothing. It names the clock's provider (`displayName`, the name to say to the user) and says where the clock stands:

- `runsCode: false` → this clock calls the projects' scheduled routes and nothing else: it runs no backup, no quota watch and no reminder, and it has no alert address to set. Read its `state` as below, with three differences. There is no alert channel to work out: `alertProcedure` names the section of its sheet that says who is told when a task fails, read it and say it to the user in one sentence. An absent clock is created without any address: `node "$CLOCK" setup --machine --dry-run`, then `node "$CLOCK" setup --machine` (said first, and confirmed by the guardrail's question, as below). And the quota watch is not registered: say nothing of it.
- `state: "deployed"` and `upToDate: true` → the clock is in place and in step: nothing to create, whichever of the user's machines set it up (the clock is the account's: every machine that holds its key reads it and works on it). Go on with **its alert channel** below (only when `alert` is `"missing"`), then the legacy check.
- `state: "deployed"` and `upToDate: false` (`reason: "behind"`, `behind` lists why) → the clock is in place but runs an older version of its code, which only changes when asked. `node "$CLOCK" update --machine --dry-run` changes nothing and says what bringing it up to date fixes (`fixes`: say each `message` in plain words). Offer it, and run `node "$CLOCK" update --machine` **only once the user agrees**; the guardrail asks for confirmation at that moment, and that question is the same yes (`updated: true` in its answer: the clock now runs this version's code). If the user declines, the clock keeps the code it runs. Either way, go on as for a clock in step.
- `state: "deployed"` with `reason: "held-elsewhere"` (`upToDate` is then `null`) → the account's clock was deployed by an earlier version of the plugin, which kept its registry on the machine that set it up. Set nothing up from here: tell the user in one sentence that the clock is brought up to date once from that machine, after which every one of their machines works on it (the answer's `procedure` names the section of the clock's sheet that says how), and skip the rest of this section (the legacy check and the quota watch are done from that machine).
- `state: "deployed"` with `reason: "ahead"` → the clock runs a newer version of its code than this plugin: another machine, whose plugin is more recent, brought it up to date. Change nothing from here: tell the user in one sentence that `/update-hypervibe-code` brings this machine up to date, and skip the rest of this section.
- `state: "unknown"` → nothing could be read (`reason` and `detail` say why). Never take it for "absent": **create nothing**. Report it briefly (when the answer carries a `procedure`, read the section it names and say what it asks), do not block (re-running `/start-hypervibe-code` later, or `/quotas`, tries again), and skip the rest of this section.
- `connected: false` with `reason: "no-key"` → the key the clock is managed with is not in the vault: report it briefly, do not block, and skip the rest of this section.
- an error instead of an answer (`error`, a non-zero exit code) → exit code 2 or 3 means the vault is closed: open it (`launch.mjs unlock`), then read the status again. Any other error: report it briefly, do not block, and skip the rest of this section.
- `state: "absent"` → the clock is to be created, with its alert channel in the same gesture: work the channel out first (just below), then create the clock. When this answer also carries a `procedure`, read that section and do what it says before anything else (a provider may need a page of its console opened once, with nothing to do on it, for its clock to be whole), then read the status again.

A `procedure`, here and in every answer of the facade, is a section of a setup sheet: the sheet's path from the plugin's root, then `#` and the section's anchor. Read it at `$PLUGIN_DIR/<that path>` and say what it asks in plain words, never guess it.

**The alert channel** is where the clock sends its alerts (a backup that failed, a scheduled task in error, a quota about to be reached): one address for everything it alerts about, kept by the clock itself, and the language its alerts are written in (`--lang`: `fr` or `en`, the user's language when it is one of them, `en` otherwise). `status` says where it stands: `alert: "set"` (its `channel` shows the two addresses and the language) or `"borrowed"` (an address an earlier version set: it works as it is) → nothing to work out, except a `channel.lang` that is not the user's language: say so in one sentence, then `node "$CLOCK" setup --machine --lang <the user's language>` changes it alone (the guardrail asks, and that question is the user's yes). `"missing"`, or a clock to be created → work the channel out. The email facade proposes it; the user confirms. First, which sender sends the alerts: the one whose account key is in the vault (`node "$PLUGIN_DIR/scripts/email/email.mjs" status --provider <each one of: node "$PLUGIN_DIR/scripts/email/email.mjs" providers>` answers signed in), leaving out a sender that cannot carry them (its `alert-channel` below answers not supported, exit 6); two of them → ask which one; none → no channel yet (the "no email key" message). Then:

```bash
node "$PLUGIN_DIR/scripts/email/email.mjs" alert-channel --provider <that sender>
```

It answers `from` (the addresses that sender may send from: its verified senders, or `alerts@` each domain it has verified), `to` (the account's own address, when the sender gives it) and, for a sender that asks for more than the message, `fields`: for each address of `from`, what goes with it (identifiers, never a key), handed to the clock's setup below as `--email-field <name>=<value>` (several: separated by commas) for the address chosen. The clock keeps, with the channel, how that sender sends: its module's description, nothing to say about it. Before that, when the clock's sheet has a section `#alerts` (`requirements` gives the sheet), read there which key it then holds with that sender, and say it to the user in one sentence: it is part of what they agree to. **Propose ONE sender address and ONE recipient, and use them only once the user confirms**: on an account that serves several clients, an address of another client's domain is never taken without saying so; the recipient is the user's own address (the proposed `to`, else ask). `from` empty → the sender has no address it may send from yet: its setup sheet says how (`requirements` gives its path; the sections `#sender` and `#domain`), and the clock goes on without a channel for now. **Never fall back to the sender's test address** (`testSender` in `providers`): it only delivers to the sender account owner's own address, so an alert would be lost silently whenever the recipient differs.

**Creating the clock, or giving it its channel**: one command does both, and it is run only when there is something to do (a clock to create, or a clock in place whose `alert` is `"missing"` and whose channel was just worked out). Look first, without changing anything:

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../../"
CLOCK="$PLUGIN_DIR/scripts/clock/clock.mjs"
node "$CLOCK" setup --machine --recipient <email> --sender <sender> --email-provider <the sender's provider> --lang <fr|en> [--email-field <name>=<value>] --dry-run
```

(When no sender could be found, leave the four flags out, here and below: the clock is created without a channel. On a clock already in place there is then nothing to run.) The dry run says what the real run would do: `state: "would-create"` or `"would-repair"` (`reasons` says why; `"existing"` would mean nothing to do: then run nothing more). Say in one sentence what is about to happen on the user's account (to say where the clock runs, use the `displayName` that `status` returned), then run the real command below; the guardrail asks for confirmation at that moment, and that question is the user's yes (3.1.6):

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../../"
CLOCK="$PLUGIN_DIR/scripts/clock/clock.mjs"
node "$CLOCK" setup --machine --recipient <email> --sender <sender> --email-provider <the sender's provider> --lang <fr|en> [--email-field <name>=<value>]
```

JSON output: `{ state: "created" | "existing" | "taken-over", deployed, confirmed, reasons, alert, alertKey, adminKey }`. `state: "taken-over"` → the clock already ran, set up from another machine: this one made its own working copy of it, and nothing was deployed for that. `confirmed: false` → the clock was deployed but could not be read back at its provider yet: say so rather than announcing a certainty. `alert: "set"` with `alertKey: "present"` or `"put"` → the clock has its channel and holds the key the alerts are sent with. When the answer carries a `procedure`, the clock is there but something of it still needs the user (a key the vault did not give: `alertKey` and `adminKey` say which): read the section it names and say what it asks; `alertKey: "vault-closed"` → open the vault (`launch.mjs unlock`), then run the same command again. An error instead (`{ error, reason, procedure }`, a non-zero exit code) → report it briefly, do not block (the clock can be set up later via `/quotas` or `/add-backup-db`), and skip the rest of this section; `reason: "held-elsewhere"` means the account's clock keeps its registry on the machine that set it up (the case above), and nothing was changed.

**Legacy safety net (users coming from a version older than 2.5)**: right after the setup, check whether the old standalone mechanisms still exist on the machine. The clock facade looks for them, and its dry run changes nothing:

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../../"
CLOCK="$PLUGIN_DIR/scripts/clock/clock.mjs"
node "$CLOCK" migrate --machine --dry-run
```

If `migrated` lists at least one entry, or if the answer carries `empty` (an old mechanism still on the machine with nothing left to take over), tell the user in plain words that you noticed the older background mechanisms from a previous Hypervibe version (running in parallel with the new shared clock), and that you will consolidate them now, safely. Then **invoke the internal `_migrate-workers` helper skill**: it handles the whole consolidation (carry the old configuration over, verify with a real test run, and remove the old mechanisms only after the user consents). When it returns, fold its result into the onboarding summary.

If the answer says `nothing: true` and carries no `empty`, say nothing and continue. This is the case for every fresh install, so the check is invisible to new users. (Exit code 6: this clock has nothing of an earlier version to take over. Say nothing and continue.)

Then register the **quota watch job** (a daily check of what the file storage and the database consume, alert email to the clock's alert channel on overage; for the storage, threshold 9 GB, 90 % of the default storage's free allowance, configurable in the job's `storageThresholdGb`):

1. `node "$CLOCK" jobs --machine` (with `PLUGIN_DIR` and `CLOCK` set as above) → the watch is the account's own job, the one whose `project` is `null` and whose `module.job` is `usage`: if the `jobs` array already contains it, skip (silent).
2. Otherwise, a watch that cannot mail anyone is not worth registering: when the clock has no alert channel (no sender could be found above, or the `alertKey` that `setup` answered was neither `present` nor `put`), report it briefly and do not register (the `/quotas` safety net tries again later).
3. Register the watch. The address the alerts go to is not part of the job: it is the clock's alert channel, set above. One command, stopped by the guardrail, whose question is the user's yes: say in one sentence what is about to happen first. The keys the watch needs are read from the vault and put on the clock by this command (its answer gives names, never values).
   - `printf '%s' '{"project":null,"task":"quotas","kind":"module","schedule":"0 6 * * *","module":{"job":"usage","target":{"storageThresholdGb":9,"dbThresholdPct":60,"dbScope":"<id>"}}}' | node "$CLOCK" register --machine` → `dbScope` is the `id` that `node "$PLUGIN_DIR/scripts/db/db.mjs" scope` returns when its `settled` is `true` (the part of the database account settled in Step 7); on any other answer, leave `dbScope` out of the JSON. Read the registration's answer: `registered: true` → the clock, read back at its provider, carries the watch. `registered: false` → the watch is NOT registered, whatever the rest of the answer says: report it briefly, with `reason`. `missingSecrets` not empty → the watch will not run until those keys are on the clock: `node "$CLOCK" refresh-secrets --machine` puts the vault's keys on the clock again (the guardrail asks, same yes), and report what its `missing` still lists.

## The end of an account's key {#account-key}

An account's key may end on a day its provider set (a year, as a rule), and everything it serves stops with it. When the check gives an item with `keyExpiresAt`, the clock has no reminder of that day, or has one at the date of the key before: register it, with the item's own `project` (a name for the account, no project of the person's) and `keyExpiresAt`. Say in one sentence that the clock will write to them a month before; the guardrail's question is their yes:

```bash
CLOCK="${CLAUDE_SKILL_DIR}/../../scripts/clock/clock.mjs"
printf '%s' '{"project":"<project>","task":"expiry-account-key","kind":"expiry","schedule":"0 7 * * *","expiresAt":"<keyExpiresAt>","what":"account-key"}' | node "$CLOCK" register --machine
```

`registered: true` → done, and the same command with another date moves the reminder. A clock with no alert channel (`alert: "missing"`) can tell nobody: say it, and offer to set the channel (`#clock`). Exit 6: this clock keeps no such reminder, say the date to the person instead, once. Any other answer: report it briefly, do not block.

## The clock's watch {#watch}

**The clock's watch** (part of the clock: put in place in this step, without a question of its own). A clock can stop without telling anyone, and nothing inside it can say so. A watch reads the clock from elsewhere (an automation on the user's forge account, on a schedule, with a key that can only read the clock), and the forge tells the user when the clock is silent. The accounts it needs are the stack's own (the clock's provider, the forge): nothing is asked of the user that the clock did not already ask. Read where it stands, which changes nothing:

```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../../"
CLOCK="$PLUGIN_DIR/scripts/clock/clock.mjs"
node "$CLOCK" watch-status --machine
```

- `watch: "set"` → the clock is watched. Say each line of `problems` in plain words, once; an empty list: say nothing.
- `watch: "unsupported"` → this clock has no watch to set. Read the section its `procedure` names and say in one sentence what stands in its place.
- `watch: "unknown"` → it could not be read (`reason`, `detail`). Never take it for "no watch": say nothing more, `/quotas` looks again.
- `watch: "absent"` or `"other-clock"` → nothing watches this clock: put the watch in place now, as the sheet says (`$PLUGIN_DIR/scripts/clock/WATCH.md`, section `#setup`). Ask nothing in the conversation. `node "$CLOCK" watch-setup --machine --dry-run` first, which changes nothing and says what would be created and the refusals it would meet; then say in one sentence what is about to happen (a private repository on their forge account, holding a key that can only read the clock, which checks the clock every few hours) and run `node "$CLOCK" watch-setup --machine`: the guardrail asks at that moment, as it did for the clock, and that question is the user's yes. A no is respected: say in one sentence that the clock is not watched, and go on. An answer with `key: "needed"` (a provider where the person must make the read-only key) is not a failure and does not stop the step: say in one sentence that the watch waits for that key, give the section its `procedure` names, and go on; `/quotas` puts the watch in place once the key is in the vault. Any other refusal (`reason`): say it in one sentence with the sheet's section for it, and go on.

**Why a job of its own rather than the provider's billing alerts**: those are not on every plan (the free ones often have none), and an earlier version that relied on them sent false alerts. The shared clock does exactly what we want, for the whole account.

What to say in the onboarding summary:
- Clock just created (`setup` answered `state: "created"`) and/or quota job just registered (`registered: true`) → mention once: *"Your shared clock is in place: one mechanism for all your projects' scheduled tasks, database backups and quota alerts."* Then say what the watch will really read, from the registration's answer and never from habit: with a storage among its `reads`, *"It will email you if you approach the free allowance of your file storage."*; with databases only, that it watches what the databases consume; with an empty `reads` (a clock that reads no consumption yet, or a stack billed by use with no ceiling to approach), say nothing of an alert that will never come.
- Clock already in place and in step, and quota job already registered → say nothing (silent).
- Watch just put in place (`watch-setup` answered `confirmed: true`) → one line: the clock is watched from their forge account (the repository's name), what its first run saw (`firstRun`), and the one thing only they can do: the forge tells of a failed watch only if their own notification settings ask for it, so give `notificationsPage` and the setting named in `notificationsSetting` to check once (nothing can read it from here). When `notifiesYou` is `false`, say who is told instead (`notifies`) and that `watch-notify` makes it them.
- A sender address or a domain the email service has not verified yet → covered in **The alert channel** above.
- Any other error → report it briefly, it is not critical.
