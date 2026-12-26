# Cloudflare Workers as the clock

Read by the clock skills when `clock.mjs status` names the provider `cloudflare-worker`, or when an answer of the clock facade points at an anchor of this file (`procedure`). The skill that sent you here defines `$CLOCK` (the clock facade); use it as it is. Speak to the person in their language, in plain words.

## What is particular to this clock

- **One worker for the whole account.** `hypervibe-jobs` wakes every minute (UTC) and runs what its registry says is due: the sites' scheduled routes, the databases' backups, the account's watch, the reminders. It takes ONE of the account's cron triggers (five on the free plan), whatever the number of jobs.
- **The registry ships with the code, and Cloudflare is where it is read.** Each deployment carries the registry as a file of its own, with its fingerprint, and the facade reads it back at Cloudflare before saying a job is registered (`registered: true`). A job answered `registered: false` is not running yet.
- **The clock is the account's, a machine's folder is a working copy.** The clock's folder (`~/.hypervibe-jobs`, a git repository) is what a machine deploys from. Before each change the facade reads the registry the clock RUNS: a machine that has no folder makes one from it (`tookOver`), a machine whose folder is behind what another machine did brings it in step (`synced`), and the change is applied on top. Nothing another machine registered is ever erased. An edit made in the folder by hand is never deployed: change the clock through the facade.
- **UTC, to the minute.** No timezone: a schedule is written in UTC, and summer time moves it by an hour for the person.
- **A missed minute is lost.** When Cloudflare does not wake the clock (six hours on 5 August 2026, without any sign), those runs never happen. `node "$CLOCK" last-runs` says what Cloudflare saw run; the clock's watch reads it from another provider, and tells the person (`#watch`).
- **Its code changes only when asked, and never backwards.** `node "$CLOCK" update` brings the worker and the modules' jobs up to this harness, after the person agrees. Registering a job never does it on the way: the answer then carries `behind`, with the reasons. Each deployment says which version of its code the clock runs, so a machine whose plugin is older never takes it back (`#versions`).
- **A run shares 50 calls on the free plan.** That is why the databases are backed up each in a minute of their own, within one shared hour: a backup cannot have a schedule of its own on this clock.

## The key {#key}

The clock is managed with the Cloudflare account token the harness already holds (vault item `CLOUDFLARE`, field `api_token`): it deploys the worker and writes its secrets, and it stays in the vault. Its lines for the clock, on Cloudflare's token page, each in the block of its scope (an **Account policy** with **Include** · **All accounts**, a **User policy**; the zone's sheet says how to fill a block, `scripts/dns/providers/cloudflare/SETUP.md#token`): **Account · Workers Scripts · Edit** (to deploy the worker, write its secrets and its schedule), **Account · Account Analytics · Read** (what its quotas read), **User · Memberships · Read** (to list the accounts it reaches), and **Account · Account Settings · Read** with **User · User Details · Read** (what Wrangler may read of the account and of the person while it deploys: kept until a trial shows a token without them deploys). The token is the zone's and the storage's too: it is made once with every line the modules declare (the harness's `scripts/stack/account-keys.mjs` lists them; in an organisation, its administrator makes it). A token that lacks one of them is refused by Cloudflare on that gesture only, in its words: add the missing line to the token in Cloudflare's dashboard (in the block of its scope), never make a second token.

What only READS is given a token that can only read (`#read-key`): the watch that reads the clock from elsewhere (`#watch`), and the account's watch job, which reads what the storage consumes. Without that token, the watch job keeps the account's own token on the worker, as it always has: an answer that puts that key says which one it put (`access`: `"read-only"` or `"account"`), and `readKey` says why it is not the read-only one.

What else the clock holds, and what each reaches: each project's `CRON_SECRET` (that project's routes, nothing else); its administration key (the clock's own, made by the harness, kept in the vault); the key of the email provider its alerts are sent with, and the key of a database's provider when the clock backs databases up or reads their consumption. These last two reach their whole account today. For a database's provider, the job that reads the key says so (`reaches`, in its declaration), and `node "$CLOCK" jobs` repeats it job by job (`holds`); a route's own secret is said there too, and reaches its project only.

Never ask the person for a token's value in the conversation: it is typed in the vault's window.

## The read-only token {#read-key}

A token that can only read the account's analytics (Account Analytics: Read): all the clock's watch and the account's watch job need. Cloudflare has the person make it: the harness never asks for the right to make tokens, which would let its own token make stronger ones.

1. **Make it.** Open the page the answer gives (`window.page`; `node "$CLOCK" watch-setup --dry-run` gives it too): it opens Cloudflare's token creation with that one right already chosen. The person checks it is the ONLY right listed, limits it to the clock's account, and creates the token.
2. **File it** in the vault, in the item and under the field the answer names (`window.item`, `window.field`), next to the account's token: `node "$PLUGIN_DIR/scripts/vault/launch.mjs" add --name <item> --service Cloudflare --fields "<field>:secret"`. The window takes the value: it never goes through the conversation.
3. **Hand it over.** `node "$CLOCK" refresh-secrets` gives it to the account's watch job in place of the account's own token (the answer says `access`), and `node "$CLOCK" watch-setup` files it in the watch's repository. The guard asks before each.

The module checks the token every time before it uses it: it must read the clock's runs, AND Cloudflare must give it nothing else. It is asked three things only a broader token gets an answer to: the account's workers, its workers.dev address, its domains. Cloudflare does not refuse a list to a token that may not read it, it answers an empty one (seen for real on 02/10/2026): so the workers and the domains must come back empty, and the address must be refused.

- `reason: "no-read-key"`: the vault holds none yet: the three steps above.
- `reason: "not-bounded"`: the token filed can do more than read. The account's own token filed a second time is the usual case. Make the right one, and file it in its place.
- `reason: "refused"`: revoked, expired, or made without the right to read the analytics.
- `reason: "made-by-hand"` (a new key was asked for): a renewal is the same three steps; the person then revokes the old token in Cloudflare's dashboard. The harness cannot make nor revoke it.
- A check that could not be made (`state: "unknown"`): the token is not handed over. Retry in a moment.

Since September 2026 Cloudflare can also limit an account-owned token to chosen workers. A token limited to the clock's worker alone would be narrower still for the watch. Whether it reads the clock's scheduled runs is not documented, and it would not read the storage's consumption: the harness keeps to the analytics token until that has been tried for real.

## The watch of this clock {#watch}

`node "$CLOCK" watch-status` says whether the clock is watched; the watch's own sheet (`scripts/clock/WATCH.md`) says what a watch is, how it is set up and how it is read. What is particular here:

- **The clock sends its own alerts when a job fails.** The watch says what the clock cannot say of itself: that it no longer runs (no run for half an hour, when it is woken every minute), that it cannot be read, or that it runs and every run of the last half hour failed.
- **Its key is the read-only token** (`#read-key`): made by the person, kept in the vault, checked before it is filed in the watch's repository. Without it, `watch-setup` answers `key: "needed"` and says how to make it.

## The clock's account {#account}

When the token sees several Cloudflare accounts, or cannot list them, the clock's account is chosen, never guessed. The facade's answer lists the accounts it saw (name and id). Ask the person which one the clock lives on, then record it in the project's stack manifest, `.hypervibe/stack.json`, as the `clock` entry:

```json
{ "clock": { "provider": "cloudflare-worker", "accountId": "<the account's id>" } }
```

A clock already set up records its account in its own folder (`wrangler.toml`): nothing to do then.

## Setting the clock up {#setup}

```bash
node "$CLOCK" setup --dry-run
```

says what would be done, without changing anything. Then, with the person's alert address:

```bash
node "$CLOCK" setup --recipient <address> --sender <address> --email-provider <the email provider> --lang <fr|en>
```

creates the clock (or repairs it), its alert channel, and its administration key, kept in the vault (item `HYPERVIBE_JOBS`) before it goes on the clock. It needs `wrangler`, installed by /start-hypervibe-code. It never deploys over a clock whose state could not be read: retry in a moment, the answer says so.

On an account whose clock already runs, from a machine that has no folder of it, `setup` creates nothing: it reads the registry back at Cloudflare and makes this machine's working copy around it (`state: "taken-over"`, and `would-take-over` at blank). Nothing is deployed for that, and the alert addresses need not be given again: the clock keeps its channel. The machine then registers, pauses and removes jobs like the one that set the clock up. Any change from a machine without a folder does the same on its way (its answer carries `tookOver: true`): `setup` is only the way to do it ahead.

The alert channel takes both addresses the first time. Afterwards what is given changes alone, the rest is kept: `node "$CLOCK" setup --recipient <address>` moves the alerts to another address without asking for the sender again, and `node "$CLOCK" status` says where they go now (`channel`: the two addresses, the email provider and the language, never a key). `--lang` is the language the alerts are written in, `fr` or `en`: the person's when it is one of them; a channel that names none is written in French.

When the answer carries `procedure` (this section), the clock is there but something of it still needs the person. Two fields say what:

The answer's `adminKey` says where the clock's administration key stands: `set` (made, kept in the vault, put on the clock), `kept` (already both), `moved-to-vault` (a clock set up by an earlier version kept it in the machine's environment, under `HYPERVIBE_JOBS_ADMIN_TOKEN`: it is in the vault now, that variable is no longer read, and the person may remove it), `held-elsewhere` (the clock has a key this machine does not know: see `#trigger`), `vault-closed` (open the vault, then run setup again), `failed` (Cloudflare refused the key: run setup again in a moment), `unknown` (the clock's secrets could not be listed: run setup again in a moment). Without that key the jobs run on their schedule all the same: only a run by hand needs it.

The answer's `alertKey` says whether the clock holds the key it sends alerts with: `present` or `put` is fine; `no-channel` means the clock has no alert channel yet; `provider-unknown` means the channel does not say which email provider sends (`node "$CLOCK" setup --email-provider <the email provider>`); `missing` means the vault holds no key for that email provider (set the email up first, /start-hypervibe-code); `vault-closed` means the vault was closed: open it, then run setup again; `failed` or `unknown`: run setup again in a moment. Until the clock holds that key, a job that fails cannot mail anyone.

## The account's workers.dev address {#workers-dev}

A Cloudflare account that has never opened its Workers page (a brand-new account, typically) has no workers.dev address yet. A clock made then runs its jobs all the same, but without its control plane (`/status`, `/trigger`): no job can be run by hand. The first opening of that page in the Cloudflare dashboard registers the address, with nothing to do on it (seen on a new account, 6 October 2026). `status` points here on such an account, when the clock is to be created or when this machine's clock has its control plane off.

1. Tell the person in one sentence that a Cloudflare page is about to open in their browser, that there is nothing to do on it (they sign in only if Cloudflare asks them to), and that they can close it.
2. Open it, `<account>` being the `account` that `status` returned (`$PLUGIN_DIR` and `$CLOCK` set as the skill that sent you here sets them):

   ```bash
   node "$PLUGIN_DIR/scripts/open-url.mjs" "https://dash.cloudflare.com/<account>/workers-and-pages"
   ```

3. Read `node "$CLOCK" status` again. It no longer points here → go on with its new answer. It still does (the browser was not signed in to Cloudflare, for instance) → go on all the same, and never insist: the clock is made without its control plane, and `setup` or `update` switches it on at a later run, once the address exists.

## A clock held by another machine {#elsewhere}

The account's clock was deployed by a version of the harness that kept its registry on the machine that set it up, and nowhere else: from this machine nothing of it can be read nor changed (`reason: "held-elsewhere"`, and `carriesRegistry: false` in `status`). Nothing was changed.

It is settled once, from the machine that holds its folder: `node "$CLOCK" update --dry-run` there says what the update would do, and `node "$CLOCK" update`, after the person agrees, deploys the clock again with its registry as a file of its own. From then on any machine that holds the key reads the clock and works on it, this one included: run the gesture again here.

When that machine is no longer at hand, its folder is what is needed: copy the whole of it (`~/.hypervibe-jobs`, a git repository; a backup of that machine, or the remote its repository pushes to when one was configured) to the same place here, then run `update` from here.

When the folder is lost for good, the registry cannot be read back: the jobs have to be registered again, on a clock set up afresh. Do it WITH the person, never on your own: list what the clock ran first (each project's `src/app/api/cron/` routes, the databases that were backed up, the account's watch), have the person remove the old worker themselves in the Cloudflare dashboard, then run `/start-hypervibe-code` and register each job again through its skill. Every key the old worker held leaves with it and is put again by those skills.

Never set up a second clock on the account by hand, and never deploy from an empty folder: it would replace the registry of the clock that runs, and every job it ran would stop.

## A clock that runs another version of its code {#versions}

Each deployment says which version of its code the clock runs. `status` compares it with the code this plugin ships: `upToDate: true`, or `upToDate: false` with `reason`.

- **`reason: "behind"`**: the clock runs an older code than this plugin ships. On the machine that deployed that code and still holds it, nothing is blocked: jobs are registered as before, the answers carry `behind`, and the clock is brought up to date when the person agrees (`/update-hypervibe-code`, or `/update-hypervibe-code-enterprise-admin` in an organisation; they run `node "$CLOCK" update --dry-run`, then `node "$CLOCK" update`). On any OTHER machine a change is refused (`reason: "behind"`, this anchor): deployed from there, it would carry that machine's code with it, which only `update` may do. Run the two `update` commands from this machine, with the person's agreement, then the gesture again. The update never touches the registry.
- **`reason: "ahead"`**: the clock runs a NEWER code than the plugin of this machine: another machine, whose plugin is more recent, brought it up to date. Nothing is changed from here, `update` included: it would take the clock backwards. Update the plugin on this machine (`/update-hypervibe-code`, or `/update-hypervibe-code-enterprise-admin`), then run the gesture again. Until then this machine still reads the clock (`status`, `jobs`, `last-runs`).

A working copy may hold an older code than the clock runs, when another machine brought the clock up to date: `node "$CLOCK" local` then says this machine is behind. `node "$CLOCK" update --dry-run` looks, finds the clock already in step, and refreshes the working copy (`workingCopy: "refreshed"`, nothing is deployed): there is nothing to tell the person.

Two machines that change the clock within the same seconds: Cloudflare keeps the second deployment. The first one's answer says so (`registered: false` or `confirmed: false`, with the reason), and its next gesture starts from the registry the clock runs: run it again.

## Running a job now {#trigger}

A run by hand goes through the clock's control plane: its workers.dev address, read at Cloudflare, and its administration key, in the vault (item `HYPERVIBE_JOBS`, field `admin_token`). When the facade answers "not supported" with this anchor, one of them is missing:

- **The account has no workers.dev subdomain.** It appears the first time the account's Workers page is opened in the Cloudflare dashboard, with nothing to do on it (`#workers-dev`). Then `node "$CLOCK" setup` switches the control plane on.
- **This machine's vault does not hold the key** (the clock was set up before the key moved to the vault, on a machine where it is no longer in the environment). `node "$CLOCK" setup` from the machine that set the clock up moves it to the vault.
- **The clock refused the key** (the two no longer match): `node "$CLOCK" remove-secret ADMIN_TOKEN`, then `node "$CLOCK" setup`, which puts the vault's key back on the clock.

Without a run by hand, the job runs at its next due minute.

## The clocks of an earlier version {#legacy}

Before version 2.5 the harness set up to three separate workers on the account, each with its own folder and its own cron trigger: one for the databases' backups (`~/.db-backup-worker`), one for the quota watch (`~/.quota-monitor-worker`), one that called the sites' scheduled routes (`~/.cron-dispatcher`). `node "$CLOCK" migrate --dry-run` says what it would adopt, without changing anything, on any machine: `nothing: true` when there is no old worker to adopt, and `needsSetup: true` when this machine holds no folder of the shared clock yet: when the account has no clock either, set it up first (`#setup`), then run `migrate`; when its clock already runs, `migrate` takes it over on its way. `node "$CLOCK" migrate` writes their jobs into the shared clock and reads the clock back; it never deletes nor changes an old worker. Its answer carries:

- `routeSecrets`: the names of the secrets the old routes used. A secret's value cannot be read back from Cloudflare: each one is put again from ITS project's `.env`, never copied by hand. For each name `CRON_SECRET_<PROJECT>`: `V=$(node "<plugin>/scripts/env-value.mjs" --project-dir "<that project's folder>" CRON_SECRET) && [ -n "$V" ] && printf '%s' "$V" | node "$CLOCK" put-secret <NAME>`. Until then that route is skipped, and the clock's alert says the secret is missing.
- `missingSecrets`: a key the clock needs for a backup or the watch that the vault did not give. Open the vault, then `node "$CLOCK" refresh-secrets`.
- `retire`: the folders of the old workers, to retire ONLY once the shared clock is seen running their jobs: run one by hand (`node "$CLOCK" trigger --project <project> --task <task>`, or `--account --task quotas`), then read `node "$CLOCK" last-runs`. Then, with the person's agreement, for each folder of `retire`, the old worker is deleted (it frees one of the account's five cron triggers) by ONE command, which reads the account's key from the vault and hands it to wrangler, never left to a sign-in of its own (`#key`): `cd "<folder>" && { eval "$(node "$(dirname "$CLOCK")/../wrangler-env-init.mjs")"; if [ "$HV_ZONE_KEY" = vault ] || [ "$HV_ZONE_KEY" = env ]; then npx wrangler delete; else echo "HV_ZONE_KEY=${HV_ZONE_KEY:-unread}: nothing deleted"; fi; }`. `HV_ZONE_KEY=closed`: open the vault, then run it again; `none`: the vault holds no key (`/start-hypervibe-code`); nothing is deleted either way. Then move the folder away (rename it, for instance to `<folder>-decommissioned-<date>`): as long as it sits at its place, the harness finds it again at each /start-hypervibe-code. The renamed folder can be deleted after a few healthy cycles.
- `empty`: an old worker whose folder is still there with nothing left to adopt (no database, no task). Nothing is waited for: with the person's agreement, the same two gestures, the command above from that folder, then move it away.
- `unchanged: true`: the shared clock already carries everything the old workers held (an earlier run adopted them). Nothing was written; what remains is `retire`.

Running `migrate` again changes nothing more, and never undoes what the person changed since: a database already backed up by the shared clock is not added a second time, a task whose schedule was changed through the harness keeps it, a paused watch stays paused, the alert channel stays the clock's.

## What this clock runs {#jobs}

The sites' scheduled routes, the account's watch, the reminders of a credential's end, and a database's backup when its module brings one that fits in a run of this clock.

A run here is short: 50 calls and 10 ms of computing on the free plan, shared by everything due in the same minute. A backup that asks for more than that (one that copies a file, where another only asks its provider for a copy) is refused when it is registered (code 6), nothing written: the answer's `procedure` is the sheet of that database's module, which says which clock runs it. So is a backup that works with a key made for its project alone: this clock keeps one value under a key's name, whatever the project. Relay the module's words, and never try to make such a backup fit here.

A database whose provider keeps its backups by itself brings no job at all: its registration is refused the same way, with that module's own words on its backups.

No job of this clock reads a key made for one project: `node "$CLOCK" renew-keys` answers "not supported" (code 6) here. The keys this clock holds are renewed from the vault (`#refresh`).

## After a key was renewed {#refresh}

The clock holds a copy of the keys its jobs use: the database account's key for the backups and the watch, the key the alerts are sent with, the Cloudflare token for the watch. When one of them is renewed in the vault, `node "$CLOCK" refresh-secrets` puts them on the clock again; its answer names what was put (`put`) and what the vault did not give (`missing`). A project's own `CRON_SECRET` is not one of them: after it changes, `printf '%s' "$V" | node "$CLOCK" put-secret CRON_SECRET_<PROJECT>` (the value read where the project keeps it: its `.env`, or its space of the organisation's vault), or its scheduled tasks answer 401.

## Reading what the jobs printed {#logs}

The clock's logs are read live only, from its folder, with the account's key read from the vault in the same command (wrangler never signs in, `#key`): `cd ~/.hypervibe-jobs && { eval "$(node "$(dirname "$CLOCK")/../wrangler-env-init.mjs")"; if [ "$HV_ZONE_KEY" = vault ] || [ "$HV_ZONE_KEY" = env ]; then npx wrangler tail --format pretty; else echo "HV_ZONE_KEY=${HV_ZONE_KEY:-unread}: no key to read the logs with"; fi; }`, run in the background and stopped once read (a machine that has no folder of the clock yet makes its working copy first: `node "$CLOCK" setup`, `#setup`). `HV_ZONE_KEY=closed`: open the vault, then run it again. Nothing printed before is kept. What Cloudflare saw run, and whether it went well, is `node "$CLOCK" last-runs`.

## Before you start {#prepare}

What the person needs before the first use, said once, before anything is created (`/start-hypervibe-code` reads it for the stack's list).

- **Account**: the same Cloudflare account as the zone's and the storage's. Its command line is installed by `/start-hypervibe-code` and never signs in: it works with the account's token from the vault (`#key`).
- **Payment**: none.
- **Cost** (checked 2026-09-30, https://developers.cloudflare.com/workers/platform/pricing/): free: 100,000 requests a day and 5 scheduled triggers per account, of which the clock takes one for all its tasks. The paid plan (5 USD a month) is only needed to go past the free plan's ceilings.
- **Time**: `/start-hypervibe-code` creates the clock in about a minute, once the email service's key is filed (its alerts leave through it). A new account opens its Workers page once first (`#workers-dev`).
