# Scaleway Serverless Jobs as the clock

Read by the clock skills when `clock.mjs status` names the provider `scaleway-jobs`, or when an answer of the clock facade points at an anchor of this file (`procedure`, `alertProcedure`). The skill that sent you here defines `$CLOCK` (the clock facade); use it as it is. Speak to the person in their language, in plain words.

Built against the provider's published API on 01/10/2026, then tried on a real account on 02/10/2026: the setup, a registration, a secret, a run by hand and a run on time, a renewal, a pause (17 checks out of 17, with a first version that called routes with a small script); the watch, 15 out of 15, with the key it makes; the clock's own code, delivered in a job and run under the official Node image; then this module as it is now (19 checks out of 19): a job written by its first version brought up to date, a route and a reminder registered, a run by hand whose reason is the job's own words, a run on time, a pause. The alert channel was tried for real the same day (a real email received, 9 checks out of 9), and a backup whose key its database's module issues (`#secret`) on 03/10/2026 (17 checks out of 17, the key renewed then removed). The API is still an alpha: when an answer of the provider does not look like what this sheet says, relay it as it is, and do not improvise around it.

## What is particular to this clock

- **One job per scheduled task, at the provider.** Each task is a job of its own at Scaleway, with its schedule. Nothing of the clock lives on this machine: any machine that holds the account's key reads and changes it, and what `node "$CLOCK" jobs` shows is what the provider runs.
- **It lives in one Project of the account, `clock-hypervibe`**, in one region (Paris by default), next to the Projects of the account's sites. It is the account's: deleting a project of the harness never touches it, only that project's tasks.
- **A minute at the shortest, in the person's timezone.** A job's `timezone` (an IANA name, such as `Europe/Paris`) is kept with its schedule: nine in the morning stays nine in the morning when the clocks change. Without one, the schedule is in UTC. The provider commits to starting a scheduled run within ten minutes of its time. Measured on 02/10/2026: a run started between five seconds and a minute after its time, and a little over two minutes after it the first time, while the provider fetched the image. So a task here is on time to the minute or two, never to the second: say so to a person who asks for an exact minute.
- **It is the clock that goes with a site at Scaleway.** `node "$CLOCK" settle --project-dir <folder>` writes it in the stack of a project whose site lives at Scaleway, when nobody chose a clock for that project: the project then needs no other account for its scheduled tasks and its backups. Where a person's harness creates a project, it does so by itself. Once written it is the project's own choice, read like any other; `status` says who chose a project's clock (`chosenBy`), and `node "$CLOCK" use <name> --project-dir <folder>` names another one.
- **It runs the harness's own code for the clock** (`#jobs`): a site's scheduled routes, a database's backup, the account's watch, the reminders of a credential's end. `status` says so (`runsCode: true`).
- **A route answers within five minutes.** A run gives up on a call that got no answer by then, and fails. A task that works longer answers at once and goes on working: say it to a person whose route is slow.
- **It mails its failures itself, once it has an alert channel** (`#alerts`): one address for everything the clock alerts about. Its watch says the rest (`#watch`): a clock that fell silent, and the failures nobody was told of.
- **It costs what its runs use**, within the account's monthly allowance, shared with what the account hosts at Scaleway: a run lasts a few seconds. Each secret a job reads is kept in the provider's Secret Manager (a few cents a month each), the alert channel and the key its emails are sent with among them. `node "$CLOCK" limits` and the stack's costs say the figures, dated.

## Before you start {#prepare}

What the person needs before the clock is created, said once (`/start-hypervibe-code` reads it for the stack's list).

- **Account**: the same Scaleway account as the stack's other services there. Nothing to install on the machine.
- **Payment**: a payment method registered on the account; nothing to prepay.
- **Cost** (checked 2026-10-02, https://www.scaleway.com/en/pricing/serverless/): billed by use, within the account's monthly allowance (200 000 vCPU-s and 400 000 GB-s, shared with the site and the processes): a run lasts a few seconds. Each secret the clock keeps costs about 0.04 EUR a month (Secret Manager): count well under 1 EUR a month for a few projects.
- **Time**: the clock is created in under a minute, by `/start-hypervibe-code`, once the email service's key is filed (its alerts leave through it).

## The key's rights for the clock, checked by a read {#rights}

The clock works with the account's API key, made ONCE for everything the stack does at Scaleway: the storage's sheet says how, with every module's sets at once (`scripts/storage/providers/s3/SETUP.md#rights`). For the clock, the key's application needs:

- on **All Projects** (the clock lives in a Project of its own, `clock-hypervibe`, which does not exist when the key is made): `ServerlessJobsFullAccess` (product **Serverless Jobs**) and `SecretManagerFullAccess` (product **Secret Manager**: a job that reads a secret takes reading secrets too);
- on the organisation: `ProjectManager` (the clock's Project is found or made) and `IAMManager` (the key of the clock's watch, `#watch-key`, and the key a database's backup works with).

`ServerlessJobsFullAccess` follows the name of the set the watch's key is made with (`ServerlessJobsReadOnly`, tried on a real account on 02/10/2026); its exact name and the product's label in the console are to read again on an account: if the console names it otherwise, tick the set that gives full access to Serverless Jobs, and relay the name.

`node "$CLOCK" status` reads the key's policies at Scaleway and names what is missing (`missing`, with `rightsProcedure`), or what it could not read (`untried`, with `rightsNote`). A missing set is added to the application's policy in the console (IAM, tab **Policies**), applies at once, and nothing changes in the vault.

## The key {#key}

The clock uses the account's Scaleway API key, the same as the site's, the storage's and the database's: one item in the vault (`node "$CLOCK" requirements` names it). Its rights, named: `#rights`. `reason: "no-key"`: the vault does not hold it; the storage or the site's setup sheet says how the key is made and stored, in the vault's own window, never in the conversation. A closed vault is not that: the facade then ends in 2 or 3, and the vault is opened before the same command is run again.

`reason: "refused"` or `reason: "rights"`: the provider refused the key, or the key may not do what was asked. The clock needs, on its own Project, the rights to manage Serverless Jobs and Secret Manager (starting a job that reads a secret takes the right to read secrets as well as the rights on jobs), and the right to read and create Projects to set itself up. A key made for one site only (a continuous integration's key) cannot manage the clock: use the account's key. The sets are named in `#rights`, and `status` reads which ones the key lacks. `setup` asks before it makes anything, a blank run included: a key that may not manage Serverless Jobs is refused with `reason: "rights"`, and no Project is created for nothing; `slots` says the same (`reason: "rights"`, with this section as its `procedure`). The common case is an account's key that has every right its sites need and none for Serverless Jobs: setting a site up never asked for them.

## Setting the clock up {#setup}

`node "$CLOCK" setup --dry-run` says what the real run would do (`state: "would-create"`, and the `region` the clock would live in); `node "$CLOCK" setup` creates the clock's Project and reads it back (`state: "created"`). On an account where the clock already exists, from this machine or another, it answers `state: "existing"` and leaves it as it is. The same command sets the clock's alert channel, at once or later (`#alerts`).

A code 7 with `reason: "absent"` on any other command means the clock is not set up on this account yet: set it up first, then run the command again.

An error that says the provider accepted the clock's Project and does not show it: nothing is known of the clock. Read `node "$CLOCK" status` in a moment before setting it up again.

## The clock's region {#region}

The clock lives in one region, chosen when it is created (Paris, `fr-par`, unless the project's stack names another among `fr-par`, `nl-ams`, `pl-waw`) and written in the description of its Project: every machine reads it there. A site hosted in another region is called all the same: the region is where the jobs run, not where the sites are.

`reason: "no-account"` with this anchor: the Project's description no longer says the region (someone changed it by hand in the provider's console, or a Project of that name was made by hand and is not the clock's). Tell the person; the description must carry `region=<the region>` again, as the harness wrote it. Never move a clock to another region by editing that line: its jobs and its secrets stay where they were created.

## Who is told when a task fails {#alerts}

**The clock's alert channel** is one address that receives everything the clock alerts about (a scheduled task in error, a backup that failed or could not start, a quota about to be reached, a credential about to end), an address the emails are sent from, and the email service they go through. It is the clock's own, set once, whatever the job. It is kept as a secret of the clock: every job reads it, and nobody who can only read the clock's jobs does.

- **Setting it**: `node "$CLOCK" setup --recipient <address> --sender <address> --email-provider <service> --lang <fr|en>` (and `--sender-name <name>` if wanted), on a clock that exists or not: the same command creates the clock first when the account has none. Both addresses the first time; afterwards, what is given changes alone, the rest is kept. `--dry-run` says what would change and writes nothing. The sender must be an address the email service accepts to send from (a verified sender, or a verified domain): the skill that set the email service up knows which.
- **The key it is given**, to say to the person before setting the channel: the clock keeps a copy of the email service's ACCOUNT key, as a secret of its Project that every one of its jobs reads, whatever the project the job is for. With Brevo, it is the Brevo account's key: it sends from every sender of that account. With Scaleway's transactional email (`scaleway-tem`), it is **the secret key of the whole Scaleway account** (the vault's `SCALEWAY`), the one that manages the sites, the databases, the files and the account's keys: whoever may read the secrets of the clock's Project then holds the account. No key limited to sending is made for the clock yet. A person who does not want that gives the clock another email service (`--email-provider`), whose key opens only the emails. The copy does not follow the vault: after the key is renewed, `node "$CLOCK" refresh-secrets`.
- **What the answer says**: `alert` is `"set"` (it was set or changed), `"kept"` (nothing to change) or `"missing"` (the clock has none yet). `alertKey` says where the key of the email service stands on the clock: `"put"` (taken from the vault, just now), `"present"`, `"missing"` (the vault does not hold it), `"vault-closed"`, `"provider-unknown"` (the channel names no email service: give `--email-provider`), `"other-service"` (the clock holds another service's key only: its emails leave through that one until the right key is there), `"no-channel"`. With `"missing"`, `"vault-closed"`, `"provider-unknown"` or `"other-service"`, the answer carries this section as its `procedure`: once the vault is open and holds the key, run the same `setup` again, or `node "$CLOCK" refresh-secrets`; by hand, `printf '%s' "$VALUE" | node "$CLOCK" put-secret <the service's key name>`, never in the conversation.
- **`status`** says where the alerts go (`channel`: addresses, never a key, and the language they are written in) and whether a key is there (`alertKey`). `--lang` is that language, `fr` or `en`: the person's when it is one of them; a channel that names none is written in French. `channelUnread`: the channel is set, and what it holds could not be read from this machine (the account's key may not read what a secret holds, or the secret was changed by hand in the console): changing it then takes both addresses again.
- **A registration** says `alert: "missing"` when the clock has no channel yet: tell the person that a failure of this task will then be known only through the clock's watch (`#watch`), and offer to set the channel. `alertKey: "missing"` in a registration: the channel is set and no email can leave, for lack of a key: same fix as above.
- At blank (`--dry-run`), `alertKey: "would-put"` says the real run would take the key from the vault.
- An email service the clock's code does not send with is refused (code 6), nothing set: it sends with the email services the harness sets up.

**What is mailed, and when.** A task that fails is mailed when the failing run is the first one its schedule has in a six-hour window (the windows start at 00:00, 06:00, 12:00 and 18:00 UTC, whatever the schedule's timezone). A task that runs once a day or less is therefore mailed at each failure; a task that runs every five minutes is mailed four times a day at most, and its other failures are the watch's to say (`#watch`). A backup that failed, or could not start, is mailed at each run. A reminder goes thirty, fourteen, seven, three and one day(s) before a credential ends, on the day, then after it. A run mails once and is not started again by the provider: nothing is retried by itself.

What a failure looks like, for whoever looks: `node "$CLOCK" last-runs` shows each run with its outcome (`ok: false`, with the task's name), and its `state` says `"silent"` when the most frequent task did not run when it should have. `"idle"` is no failure: nothing was due yet (no task awake, or the most frequent one was registered too recently to have run). `"unknown"`: the runs could not be read, conclude nothing.

## The watch of this clock {#watch}

`node "$CLOCK" watch-status` says whether the clock is watched; the watch's own sheet (`scripts/clock/WATCH.md`) says what a watch is, how it is set up and how it is read. What is particular here:

- **It says what the clock cannot say of itself.** It fails, and the forge then tells the person, when the clock cannot be read, when a job awake is late, when a job awake has lost its trigger, and when a job failed since the previous watch WITHOUT anyone being told: a run the provider could not start, a job that stopped before saying why, a failure the clock could not mail (no alert channel yet, no key, an email the service refused) or kept quiet (a later failure within the same six hours). A failure the clock mailed itself is noted in the watch's summary and does not alert a second time. So a clock without an alert channel is still watched for every failure, a few hours late at most; with one, the person hears of a failure at once, and of a silence at the next watch.
- **It reads every job for itself.** Each job has its own trigger, which fires or is lost by itself: a job that runs every week and stopped firing is not hidden by the one that runs every hour. `node "$CLOCK" last-runs` says the same from here: `late` lists every job awake whose last run, or first, is overdue.
- **Its key can only read the jobs of the clock's Project** (`#watch-key`): it cannot start a job, change one, nor read a secret, the alert channel's addresses included.

## The watch's key {#watch-key}

`watch-setup` has the module make the key: a bearer of its own at the provider (`hypervibe-clock-watch`), a policy that gives it the read-only rights on Serverless Jobs for the clock's Project and nowhere else, and an API key, which goes straight into the watch's repository: it is shown to nobody, and the harness keeps it nowhere else.

- **`reason: "rights"`** (the answer says `key: "needed"`): the account's key may not make keys. That takes the right to manage the organisation's IAM (applications, policies, API keys), on top of what the clock itself needs (`#key`). Two ways, the person chooses:
  - give the account's key that right in the provider's console, where the key's policy is edited (read the names of the rights there, never guess them), then run `watch-setup` again;
  - or make the watch's key by hand in the console: an application, a policy that gives it ONLY the read-only rights on Serverless Jobs, on the clock's Project only, and an API key. The person then sets it themselves as the secret of the watch's repository the answer names (`secretName`), on the page it gives (`secretsPage`): never in the conversation. `watch-setup` run again finds it there, keeps it, and goes on.
- **It ends.** An organisation caps the life of its keys (a year unless its owner changed it): the answer gives the day (`keyExpiresAt`), `watch-status` says it a month ahead, and the watch fails from that day, saying its key was refused. `node "$CLOCK" watch-setup --rotate-key` makes a new one next to it, files it, then removes the old one.
- **Revoking it** is done in the provider's console: deleting the bearer `hypervibe-clock-watch` deletes its keys; its policy is deleted with it. The harness never does it by itself.

## What this clock runs {#jobs}

Each job runs the harness's own code for the clock, the same code whichever clock runs it, under the official Node image. The code travels in the job itself, and a run does ONE job.

- **A site's scheduled route**: the run calls the route with the project's secret, and fails when the site does not answer well within five minutes.
- **A database's backup**, when the database's module brings one. Its target comes from the database's own facade (`node "$PLUGIN_DIR/scripts/db/db.mjs" backup-target <project>`, the `target` of its answer), given as it is: a module may ask for more than the database's identifier (a region, a bucket), and the registration is refused, nothing written, when one is missing. A database whose provider keeps its backups by itself brings none: the registration is refused (code 6) with that module's own words on its backups, which is what to relay; so is a backup that asks of a run more than this clock's runs give (fifteen minutes). Each database has its own job and its own schedule here: no schedule is shared.
- **The account's watch**: what each database module reads of its own consumption, with the keys the clock holds. The answer of its registration says what it will read (`reads`); an empty list means it has nothing to read yet. This clock reads no storage's consumption: a threshold given for the storage is left out.
- **A reminder of a credential's end** (a database's connection, a project's storage keys, the key of a database's backups, the key a project's repository deploys its site with): an email to the clock's alert channel (`#alerts`). Without a channel, its run fails on the day a reminder is due and says so, and the watch tells the person.

Refused, nothing registered: a backup of something else than a database, a reminder for another kind of credential than the ones the answer lists, a usage watch of a single project (this clock carries one, the account's: register it without a project).

## One pass of an image {#once}

What a module of another capability needs done once, with a tool the person's machine does not have: today, a database put back from a copy of its backup (`db.mjs restore-backup`, the database module's sheet, `#restore`). The clock runs ONE pass of the image the module names, designated by its digest, and follows it to its end. It is not a job: no schedule, no task, and nothing that reads the clock's jobs sees it (its jobs, its last runs, its watch).

- What the pass reads (a link, a connection) goes in Secret Manager, under the path `/hypervibe-clock/once`, referenced by its definition alone: never in its variables, which whoever reads the clock's jobs (its watch) reads too.
- Once it has ended, well or not, its definition goes, then each of its secrets: the version first (its deletion is final), then the secret, which the provider keeps a week without its value. What could not be removed is said by name.
- If this machine stopped in the middle of a pass (a closed terminal), its definition (`hv-once-<word>-<8 characters>`) and its secrets stay: the next pass removes them once they are older than any pass can last (twelve hours). Removing them by hand is safe too, in the clock's Project: the definition in Serverless Jobs, then the secrets of the path `/hypervibe-clock/once` in Secret Manager.
- What it costs: the seconds of its run, at the size of the clock's jobs (140 mvCPU, 256 MiB).

## A step shorter than a minute {#interval}

The provider's schedules have five fields: a minute is the shortest step. Nothing was registered.

## The secrets a job reads {#secret}

A job reads the secrets it declares, and no other: each is kept in the provider's Secret Manager, in the clock's own Project, and handed to the runs of the jobs that declare it only. `node "$CLOCK" jobs` names them for each job (`secrets`), and says what each key can reach when its module declares it (`holds`).

**A project's own secret.** A route's run presents the project's `CRON_SECRET` to the site, under the name the facade gives it (`secret.name` in an answer). `missingSecrets` in an answer names a secret the clock does not hold yet: every run of that project would be refused by the site until it does.

- Putting it: the skill that schedules a route does it in the same command; by hand, `printf '%s' "$VALUE" | node "$CLOCK" put-secret <NAME>`, the value on the standard input, never as an argument, never shown.
- A renewal: put it again. The new value reaches every task of the project, and the previous one is removed once they all read the new one. The answer says how many tasks now read it (`references`).
- A renewal that stopped midway (an error of `put-secret`): put the secret again. Until then `node "$CLOCK" jobs` says of each task left behind that it reads an earlier value (`confirmed: false`, with `why`), which the site may refuse.

**A module's key** (the key of a database's provider, for a backup or the watch). The registration takes it from the vault and puts it on the clock by itself (`secretsPut` names what it put), never shown.

- `missingSecrets` names such a key: the vault does not hold it, or was closed (`vault: "closed"`). Once the vault is open and holds the key, register the job again: the key is put, and the job reads it.
- After the key was renewed in the vault: `node "$CLOCK" refresh-secrets` puts the modules' keys again and points every job at the new value (`put`); `missing` names what the vault could not give.
- It leaves the clock with the last job that reads it (`keysRemoved` in the answer of `unregister`).

**A key a module issues for one project** (the key a database's backup works with, where the database's module makes one). It is not in the vault and nobody types it: the registration asks the database's module for it, keeps it on the clock under a name of the project's own (the name the job declares, then the project's), and hands it to that backup alone. What it can do is said in that module's sheet.

- The answer of the registration names what was made (`issued`) and the day it ends when it does (`keysExpireAt`): register a reminder for that day (a job of kind `expiry`, `what: "db-backup-key"`), so that the person hears of it a month ahead. At blank (`--dry-run`) nothing is made: `wouldIssue` names what the real run would make, and a refusal of the database's module is heard then.
- A refusal that comes from the database's module (its account's key may not make keys, its bucket keeps the harness out) is relayed as that module says it, with ITS sheet as the `procedure`: the rights it lacks are not the clock's.
- `issuer: "unavailable"`, with the key's names in `missingSecrets`: this harness could not ask the module for the key. The job is registered and every run of it fails until it is registered again from a machine that can.
- **Renewing it**: `node "$CLOCK" renew-keys --project <project> --task <task>` has a new key made NEXT TO the one in service, puts it on the clock, reads the job back reading it, and only then retires the old one (`retired`). `confirmed: false`: the old key was left in place; run it again. Then move the reminder to the new day (`keysExpireAt`). `retireLeft`: the new key is in service and the old one could not be retired at the provider: run `renew-keys` again.
- It is never put by hand: `put-secret` refuses its name (code 6), and `refresh-secrets` leaves it alone.
- It leaves with its job: `unregister` removes it from the clock (`keysRemoved`) and has the module remove it at the provider (`accessRemoved: true`); what the job wrote with it stays where it is. `accessLeft` says when the provider's side could not be removed: the database's own facade does it (`node "$PLUGIN_DIR/scripts/db/db.mjs" remove-backup-access <project> --confirm <project>`).

**The key the clock's emails are sent with** is the clock's own, read by every job (`#alerts`). The alert channel itself is not put with `put-secret` (code 6): it is set, whole, by `setup`.

Any other name is refused (code 6): no job of this clock would read it.

## A job written by another version of the harness {#versions}

Each job says which version of the harness wrote it, and which version of the clock's code it carries. `status` answers `reason: "behind"` when some run what an earlier version wrote, or no longer run what the harness wrote in them (changed in the provider's console): `node "$CLOCK" update --dry-run` names them, and `node "$CLOCK" update` rewrites them (a change of what the jobs run: say it, and confirm with the person).

- **Registering never brings a job up to date on the way.** Changing a job that is behind is refused with `reason: "behind"`: run `update` first (the person confirms), then register it again. Registering the very same job again changes nothing and is not refused; a new job is registered as this harness writes it, whatever the others run. Pausing, resuming and removing a job work whatever it runs.
- **`unreadable`** in the answer of `update`, or `reason: "unreadable"` on a registration: a job no longer says what it is (its variables were changed in the console), so it cannot be written again from itself. Remove it (`node "$CLOCK" unregister ...`), then register it again.
- **`reason: "ahead"`**: a job was written by a NEWER harness than this machine's. It keeps running; this machine reads it, and does not change it: update this machine's harness first. Nothing ever takes a job backwards.

## Reading what a run printed {#logs}

Whether a run went well, and when, is `node "$CLOCK" last-runs`. Running a task now and reading its outcome is `node "$CLOCK" trigger --project <project> --task <task>` (`--account` for the account's watch): `ok: true` means the job did what it had to; `ok: false` comes with a `reason`; `ok: null`, the run had not ended when the command stopped waiting: `last-runs` says how it ended.

What a `reason` says:

- `the job said: ...`: the job's own few words on its failure (the site answered in error, the site did not answer, the project's secret is not on the clock, a backup failed, and so on). They are the job's, never what a site or a provider answered it: a run writes them first, before its journal, because the provider gives back only the beginning of what a run printed.
- `the provider could not start this run (...)`: nothing of the job ran. Seen once on a real account, on a first run, while the provider had not fetched the image yet. Run it again; if it lasts, relay the provider's word as it is.
- `the run ended ... without saying why`: the provider shows no word of the job at the start of what the run printed. Either the run stopped before saying how it went, or it lasted more than five minutes and its journal went out before its last word. What it printed is read in the provider's console, on the job's page, among its runs.
- `(it mailed this failure to the clock's alert channel)`, at the end of a reason: the person was told by email already. It is read in the run's exit code (`exitCode: 40`), never in what the run printed. Any other code above 0: nobody was told by the clock, and its watch will say it (`#watch`).

Do not describe the console's menus from memory: tell the person the job's project and task, and that the job carries them in its name.
