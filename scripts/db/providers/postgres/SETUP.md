# PostgreSQL (your own database, or Scaleway Serverless SQL Database)

The database module for PostgreSQL reached over its own protocol. Two ways to use it: a database the person already has, reached by its connection alone, or a provider whose API the harness drives (a *preset*: today Scaleway Serverless SQL Database). The harness speaks to the database through its own PostgreSQL client (nothing to install, TLS checked against the machine's authorities); a project speaks to it through the `pg` driver and the client file this module ships.

## What is particular to this module

- **No copies.** The default provider can copy a database cheaply at a point in time; here there is no such thing. The four features built on copies fall back as decided on 20/09/2026 (`#copies`).
- **A connection is issued, never read back.** At Scaleway the login of a database is an IAM identity and its password one of that identity's API keys, whose secret is shown once. Each `deliver` issues a new key next to the ones in service; `renew-password` issues one and retires every other.
- **A connection may expire.** Its password is a key, and an organisation may cap the life of its keys (a new one does, at a year): the connection then has to be renewed before that day, and the clock reminds it (`#renew`).
- **Billed by use, no free plan.** The database sleeps after 5 minutes without a query and bills compute only while awake (`#idle`): anything that queries it more often keeps it awake around the clock, and that costs money.

## Before you start {#prepare}

What the person needs before the first database, said once, before anything is created (`/start-hypervibe-code` reads it for the stack's list, and `/add-db` says the cost again before it creates).

- **Account**: at Scaleway, the same account as the stack's other services there, with its application `hypervibe`. A PostgreSQL the person already has needs no account here: only its connection (`#bring-your-own`).
- **Payment**: a payment method registered on the Scaleway account; nothing to prepay.
- **Cost** (checked 2026-09-23, https://api.scaleway.com/product-catalog/v2alpha1/public-catalog/products?product_types=serverless_sql_database , Scaleway's public product catalogue, the same figures as the module's `meta.costs`): no free plan, billed by use. Compute only while the database is awake: 0.1375 EUR per hour at the smallest size, and it sleeps after 5 minutes without a query. A site read an hour a day costs about 4 EUR a month; a database that something queries more often than every 5 minutes stays awake around the clock, about 100 EUR a month without a single visitor (`#idle`). Storage and the provider's 7 days of backups: cents at a site's scale.
- **Time**: a database is created in under a minute. A connection ends with the key that bears it: a year on a new organisation, and the clock reminds it (`#renew`).

## The key's rights for a database, checked by a read {#rights}

At Scaleway the module works with the account's API key, made ONCE for everything the stack does there: the storage's sheet says how, with every module's sets at once (`scripts/storage/providers/s3/SETUP.md#rights`). For a database, the key's application needs:

- on **All Projects** (each project gets a Scaleway Project of its own): `ServerlessSQLDatabaseFullAccess`, and, for the copies the clock takes beyond the provider's 7 days, `ObjectStorageFullAccess` and `ObjectStorageBucketPolicyFullAccess` (`#backup-rights`);
- on the organisation: `IAMManager` and `ProjectManager` (the Project, the bearer of the database's connection and its keys).

`node "$DB" status` reads the key's policies at Scaleway and names what is missing (`missing`), or what it could not read (`untried`, with `rightsNote`). A key filed for the storage alone answers "signed in" with the database's sets in `missing`: add them to the application's policies in the console (`#scaleway`, steps 2 and 3, or the storage's sheet), they apply at once, then `status` again. A PostgreSQL the person already has: no key, hence no rights to check.

## Choosing this provider {#choose}

Only when the person says so of their own accord, or when the stack this machine chose names it (`/start-hypervibe-code`): the default provider is the only one the harness proposes by itself. Then, from the project's folder:

```bash
node "$DB" use postgres --preset scaleway --project-dir "<PROJECT_ROOT>"   # Scaleway Serverless SQL Database
node "$DB" use postgres --project-dir "<PROJECT_ROOT>"                     # a PostgreSQL the person already has
```

`use` writes the choice in the project's `.hypervibe/stack.json`, which travels with the repository. Then follow `#scaleway` (the account and its key) or `#bring-your-own`, and run `status` again.

## A PostgreSQL you already have {#bring-your-own}

The database lives wherever the person keeps it (their own server, a provider the harness does not know). The harness does not create it, rename it, back it up or destroy it: those are gestures at that provider, and every such command answers code 6 with this section. What it does:

- the connection goes into the project through the masked window, never through the conversation:

  ```bash
  node "$LAUNCH" collect-env --lang <LANG> --project-dir "<PROJECT_ROOT>" --keys "DATABASE_URL:secret"
  ```

  The URL must carry `sslmode=require` (or `verify-full`) unless the server is this very machine: the harness refuses to send a password in clear to another host;
- `node "$DB" check --project-dir "<PROJECT_ROOT>"` says whether the database answers (only its host is shown);
- the SQL command, the drift check before a schema push and the export work as with any provider.

Its privacy registry entry is written by hand (`#privacy`): the harness cannot know where that database lives.

## The key {#key}

It depends on where the database lives. At Scaleway, the account's API key (the vault's item `SCALEWAY`, the same as the storage's): [Scaleway, step by step](#scaleway) makes it and gives it its rights. A PostgreSQL you already have needs no key: only its connection, through the masked window ([A PostgreSQL you already have](#bring-your-own)).

## Renewing a password by hand {#password}

At Scaleway, never by hand: `renew-password` issues the new connection and writes it everywhere the old one was ([When a connection expires](#renew)). A PostgreSQL you already have: the password changes at its provider, by its own means; then the new connection goes into the project through the masked window, as the first time ([A PostgreSQL you already have](#bring-your-own)), in every place that held the old one.

## Residencies {#residencies}

Scaleway Serverless SQL Database exists in one region, **fr-par** (Paris, France): a database asked anywhere else is refused before anything is created. Scaleway SAS is a French company: the data stays in the European Union.

## Scaleway, step by step {#scaleway}

Walked for real on 23/09/2026, screen by screen, on an organisation whose application had been deleted: the application, its two policies and its key made again, then a database created, joined, renewed, archived and destroyed by the harness (28 checks out of 28, the account counted the same before and after). Guide the person in their language: they click, and you never see a key.

**1. The account and its application.** The same account as for Scaleway storage, if the person has one (`scripts/storage/providers/s3/SETUP.md#scaleway`, steps 1 and 2): an organisation, a payment method registered (**Add billing information**, a step for the person alone), and an application named `hypervibe`. Without the application: IAM, tab **Applications** → **Create application**: **Name** `hypervibe`, a **Description**, **Attach a policy (optional)** left empty → **Create application**. Its **Overview** shows its **ID** (not a secret).

**2. Its rights on databases.** The harness gives each project a Scaleway Project of its own (`hypervibe-<project>`) and creates the database in it. IAM, tab **Policies** → **Create policy**:
- **Name** `hypervibe-bases`, and a description ("Hypervibe harness: databases");
- **Assign policy to principal**: **Principal type** **Applications**, then **Application name** `hypervibe`;
- **Rule #1**, step **Select permission sets**: category **Resource management** (selected already), product **Serverless SQL**, tick **ServerlessSQLDatabaseFullAccess** → **Next**;
- step **Select scope**: **All Projects** → **Next**;
- step **Add conditions (optional)**: none → **Confirm rule**;
- **Create Policy**.

**3. Its rights on the organisation.** For each project the harness creates a Scaleway Project, the application that bears the database's connection, that application's policy and its keys: this takes **IAMManager** and **ProjectManager**, at the organisation's level. They live in a policy of their own, `hypervibe-organisation`, which storage uses too for an organisation's projects (`scripts/storage/providers/s3/SETUP.md#organisation-project-access`): if it exists, nothing to add. Otherwise, **Create policy**: **Name** `hypervibe-organisation`, a description; principal **Applications** → `hypervibe`; **Rule #1**: category **Organization management**, product **IAM** → tick **IAMManager**, product **Project** → tick **ProjectManager** → **Next**; the only scope offered is **Organization-level** → **Next** → no condition → **Confirm rule** → **Create Policy**. A rule holds one category, which is why these rights cannot join the rule of step 2. The console describes IAMManager as including ProjectManager's permissions: ticking both is harmless.

Say it plainly to the person: IAMManager lets this key create keys for any application of the organisation, so it is worth an administrator's key, as the key of an organisation's storage is. It lives in their vault and nowhere else.

**For the backups the clock takes** (`#backups`), the application also needs rights on Object Storage, in every Project: `#backup-rights`. A policy made for the site's storage alone does not give them.

The application that bears a database's connection gets **ServerlessSQLDatabaseReadWrite** on its Project alone, which the console describes as read, write, and edit table structure: a schema push needs it. `ServerlessSQLDatabaseDataReadWrite` (read and write only) would refuse it.

**4. The key.** If the vault already holds the key of `hypervibe` (item `SCALEWAY`, filed for storage), nothing to do: its new rights apply at once. Otherwise, IAM, tab **API keys** → **Generate an API key**:
- **Select API key bearer**: **An application** (not "Myself (IAM user)", the default), then `hypervibe`;
- **API key description**, for instance "Hypervibe - databases and storage";
- **API key expiration**: the longest the organisation allows, **1 year** on a new one; no expiry when its owner removed the cap (`#renew`). This key is the harness's own, in the vault: when it expires, the harness can do nothing more at the provider until a new one is filed (step 5 again, the application's ID kept);
- **Will this API key be used for Object Storage?**: **No, skip for now** for databases alone, **Yes, set up preferred Project** if the same key will serve storage (the storage sheet, step 4);
- **Generate API key**, clicked by the person, and you do not look at the screen from then on.

**5. Into the vault.** Before opening the window, tell the person what it asks, in this order, and wait for their answer: the access key (it starts with `SCW`) and the secret key, both masked; then, if the key will also serve storage, the application's ID, in clear (the storage module names the application in its buckets' policies), which they may leave empty (Enter): the storage module then reads it from the key at Scaleway.

```bash
node "$LAUNCH" add --lang <LANG> --name SCALEWAY --service Scaleway \
  --fields "access_key_id:secret,secret_access_key:secret,application_id:text?"
```

`node "$DB" requirements` returns the arguments for the two keys (`vaultWindow`). The window files them without them going through the conversation; check afterwards by exit codes only, never by reading a value.

**6. The check.** `node "$DB" status --project-dir "<PROJECT_ROOT>"` answers `signedIn: true` and the organisation. A refusal (`reason: refused`) with a key that works for storage means step 2 or 3 is missing.

Two delays, measured on 23/09/2026, that the harness waits out by itself: the rights on a Scaleway Project just created reach the database a few seconds after it (a creation or a read refused at first), and a new database refuses its very first connection for a few seconds (8 s, twice). If a check made by hand right after a creation is refused, wait a moment and run it again before looking for another cause.

What it costs, from Scaleway's public product catalogue on 23/09/2026: compute 0.0000382 EUR per vCPU-second (0.1375 EUR per hour awake at the smallest size, one vCPU), storage 0.000272 EUR per GB as the catalogue quotes it, backups of the last 7 days included. `node "$DB" limits` carries these numbers, dated.

## When a connection expires {#renew}

At Scaleway the password of a database is the secret of an API key, and an organisation may cap the life of its keys: its security settings, `max_api_key_expiration_duration`. **A new organisation has a cap of a year** (seen on 23/09/2026 on an organisation created four days before, whose owner had set nothing), and then refuses any key asked without an expiry. The harness reads that setting each time it issues a connection:

- **no cap**: the key does not expire, like a database password elsewhere; nothing to remind;
- **a cap**: the key expires a day before it. That day the project's connection stops working, in production too, unless it was renewed before.

The owner of the organisation can remove the cap (Settings, **Organization security**, section **Credential limitations**, **Set up API keys duration**, remove the limitation). It is a security setting of their account, for every future key of the organisation, theirs included: their decision, never the harness's. Keys that exist keep their date.

With a cap, `create`, `deliver` and `renew-password` say the date (`connectionExpiresAt`, and `node "$DB" expiry <project>` reads it again), and the skills put it on the clock, which emails a reminder 30, 14, 7, 3 and 1 day(s) before, on the day, then after it for four weeks (`$CLOCK`: the plugin's clock facade, `scripts/clock/clock.mjs`; the command changes the clock, so the guardrail asks first):

```bash
printf '%s' '{"project":"<project>","task":"expiry-db-connection","kind":"expiry","schedule":"0 7 * * *","expiresAt":"<date>","what":"db-connection"}' | node "$CLOCK" register
```

To renew:

```bash
node "$DB" renew-password <project> --project-dir "<PROJECT_ROOT>"
```

It issues a new key, writes the new connection wherever the old one was (the project's `.env` and its hosting), then retires every other key of the database. Measured on 23/09/2026: the new connection answers at once, and the old ones are refused at once. The site online keeps the old connection, now refused, until its next deployment: redeploy it right after (the answer says `redeploy: "now"`). Then the reminder: register it again with the new date (the command above replaces the one in place), or remove it when the new key does not expire (`node "$CLOCK" unregister --project <project> --task expiry-db-connection`).

In an organisation that command is not the gesture, and it refuses before issuing anything: a project's connection is issued, filed in the project's space of the vault, posted to its repository and written on its hosting by the administrator's provisioning script, all at once. The administrator runs `/add-db <project>` again: it delivers a new connection everywhere, next to the old one, which keeps working until its own date; it redeploys production so that the site takes the new one; and only once that deployment is ready does it put the new date on the clock (before that, the reminder keeps the old date, the one the site online still depends on). The old key is not retired: it keeps working until its date. The date of a key can also be read in the console: IAM, tab **API keys**, the key of the application `hypervibe-<project>-db`.

Each delivery issues a key, so a project's creation (`/new-project`) delivers its connection once, everywhere in one call, with `--retire-others` (`provision-project.mjs deliver-database-url <project> --space <space> --repo <repo> --hosting --retire-others`): the database then holds that key only, the one its creation issued, which nothing held, retired (nothing is online yet). The same option works at any time, everywhere at once, and every other key dies with it: the site online then needs a redeploy right away (`redeploy: "now"`).

## No copies {#copies}

The four things the harness builds on cheap copies, at a provider that has none (decided on 20/09/2026):

- **backups**: the provider's own for 7 days, and beyond them the clock's, by export (`#backups`);
- **a collaborator's own database**: an empty database of their own, its schema pushed from the repository, never a copy of production's data (also the safer default);
- **trying a schema change before production**: the drift check by catalogue that the harness runs before any forced push, which needs SQL only;
- **a cleaning tried aside**: not supported. Restore a backup into a new database (`#restore`), try the cleaning there, then decide.

## Backups {#backups}

Two layers. Without a preset (a PostgreSQL reached by its connection alone) the harness knows neither: backups are the business of whoever keeps the database, and `/save-project` writes a dated copy of the data wherever the person keeps it.

**The provider's own.** Scaleway backs each database up every day, keeps each backup 7 days, and includes them in the price of the storage. Nothing to set up.

**The clock's, beyond those 7 days**, on a clock that runs the harness's code and gives a run minutes (`node "$CLOCK" status` says `runsCode`; a clock whose runs last milliseconds refuses this job, code 6, and says so). On the 1st and the 15th of the month, the job asks the provider for the export of its latest backup and copies the file into a bucket kept for that, at the same provider, in the database's region. Kept: the two latest copies, and one checkpoint a quarter for nine months (five files at the most). The data never leaves the provider.

- **Where the copies go**: a bucket of the project's own Scaleway Project, `hv-backups-<project>-<8 characters>`, whose access policy names two bearers and nobody else: the application of the account's key, and the backup's own. The site's storage key does not enter it, whatever its rights: a bug of the site, or a site key that leaks, cannot erase the backups along with the files.
- **The key the job works with** is made for it: an application `hypervibe-<project>-backup`, which may read the project's backups, ask for their export, and write in that bucket. It READS the database's data and never writes it: the provider's read-only set, the narrowest that lets it ask for an export, also opens the tables to a connection (seen in the real trial of 03/10/2026; a copy is that data anyway). The account, the clock and the list of the Project's buckets answer it 403, and the site's bucket, whose policy does not name it, is not its to read. The clock is handed it when the backup is registered, and keeps it; it is shown to nobody, and it is not in the vault.
- **What a skill reads**: `node "$DB" backup-target <project>` gives the target the job is registered with (piped as it is), the bucket, whether a key exists and until when, and what the provider itself keeps. It makes nothing.
- **It ends** where the organisation caps the life of its keys (`#renew`): the registration says the date, a reminder goes on the clock like the connection's, and `node "$CLOCK" renew-keys --project <project> --task db-backup` makes a new key, hands it to the clock, then retires the old one.
- **Removing it**: `node "$DB" remove-backup-access <project> --confirm <project>` removes the key, its bearer and its rights. The bucket and its copies STAY: only the person deletes them, in the provider's console, once they decide the copies are no longer needed. Destroying the database does the same by itself, and names the bucket that still holds its copies.
- **"The bucket keeps the account's own key out"**: its access policy was changed by hand and no longer names the application `hypervibe`. The organisation's owner can always edit a bucket's policy in the console: name that application there again, then run the command again.
- **A database younger than two days** has no backup at the provider yet: the run says so and succeeds, the first copy comes at the next run.

What it costs: the storage of five export files at the storage's price, and the seconds of two runs a month. The stack's costs say the figures, dated.

### A copy kept outside Scaleway {#export}

The two layers above live at Scaleway: the provider's own backups, and the clock's copies in a bucket of the project's Scaleway Project. An account that is closed takes both with the database. A project that has a code repository at a forge may therefore keep a copy of its data OUTSIDE Scaleway, on top of them: the weekly export of its repository (`scripts/db/EXPORT.md`), into the storage the project chose for its backups (`EXPORT.md#destination`: another provider's, to be worth it).

- The export connects with a key of its own, borne by an application `hypervibe-<project>-export` whose policy allows READING the database in the project's Scaleway Project and nothing else (the permission set `ServerlessSQLDatabaseReadOnly`; the real trial of 03/10/2026 showed that it opens the tables to a connection, for reading only). `db.mjs export-setup` makes it; its secret goes to the repository's secrets and nowhere else.
- **It ends** where the organisation caps the life of its keys (`#renew`): `export-setup` says the date (`keyExpiresAt`). `db.mjs export-setup <project> --rotate-key` makes a new one next to it, files it, then retires the old one: do it before that date, or the exports fail from that day on (the forge tells of a failed run).
- Only with the `scaleway` preset. A PostgreSQL reached by its connection alone has no export here: its backups are the business of whoever keeps it.
- Removing it: the export's key, its bearer and its policy go with `EXPORT.md#stop`.

## The rights the backups ask of the account's key {#backup-rights}

The copies go to a bucket of the project's own Scaleway Project, and the harness makes that bucket and writes its access policy with the account's key. That key's application therefore needs two permission sets on Object Storage, **in every Project**: each project has a Scaleway Project of its own, made when its database is. The policy the storage sheet has made for a site's files is bounded to one Project (`scripts/storage/providers/s3/SETUP.md#scaleway`, step 3): it does not cover them.

IAM, tab **Policies** → **Create policy**:
- **Name** `hypervibe-sauvegardes`, and a description ("Hypervibe harness: the buckets of the backups");
- **Assign policy to principal**: **Principal type** **Applications**, then **Application name** `hypervibe`;
- **Rule #1**, step **Select permission sets**: category **Resource management**, product **Object Storage**, tick **ObjectStorageFullAccess** and **ObjectStorageBucketPolicyFullAccess** → **Next**;
- step **Select scope**: **All Projects** → **Next**;
- step **Add conditions (optional)**: none → **Confirm rule**;
- **Create Policy**.

Nothing changes in the vault: the key's new rights apply at once. These labels are the ones of steps 2 and 3 above and of the storage sheet, walked on the real console; this very policy has not been walked yet.

Without these rights nothing is made: `node "$DB" backup-target <project>` and the registration of the backup answer that the account's key has no right on the storage (code 7), and name this section. Read on a real account on 02/10/2026: a key holding every other right of this sheet and none on Object Storage is answered 403 `AccessDenied`, for a bucket's check as for the list of a Project's buckets.

Say it plainly to the person: these rights reach every bucket of the organisation that no access policy keeps the application out of, the site's files among them. The key that holds them stays in the vault. The backup's own key, the one the clock is handed, holds none of them: it reads the project's backups and writes in its one bucket (`#backups`).

## Getting data back {#restore}

Never improvise it. In the console, **Databases** → **Serverless SQL**, the database, tab **Backups**:

- **Create database from backup** (the safe way): a NEW database holding that day's data, production untouched. Read from it, copy back what is needed, with the person's agreement on what gets overwritten;
- **Restore database**: puts production BACK to that day, and everything written since is lost. Only when the person decides it, knowing that;
- **Prepare export**, then **Download**: the backup as a `.pg_dump` file.

**A copy of the clock's** (`#backups`) is that same export, kept longer, in the backups' bucket. The harness puts it back itself, into a NEW database, never over production:

- `node "$DB" restore-backup <project>` lists the copies, newest first, with their size and date. It only reads.
- `node "$DB" restore-backup <project> --copy <name>` (the guardrail asks first) puts THAT copy back into a new database named after the project and the minute, in UTC (`vitrine-r2610031530`), in a Scaleway Project of its own, `hypervibe-<that name>`, with the bearer of its connection. A key of this provider reaches every database of its Project: a Project of its own is what keeps the key that restores away from production.
- One pass of the clock does it, on PostgreSQL's official image (16, the version of the provider's exports, tried on a real account on 03/10/2026). The copy streams from a link that reads it alone and expires in 30 minutes into `pg_restore`, as ONE transaction, without the old database's owners, rights, comments, publications, subscriptions, security labels or tablespaces. A pass that did not end well wrote nothing, and everything made for it is taken back.
- It needs a clock that runs images, Scaleway Serverless Jobs (`node "$CLOCK" status`). Another clock answers that it runs none (code 6) and nothing is made: then do it by hand as the console allows (above), into a new database.
- Once the copy is back, the new database is read: its tables and their rows are in the answer. Its connection is written in the project's `.env` under `DATABASE_URL_RESTORED`, never `DATABASE_URL` and never the hosting (the site keeps reading production), and `node run-sql.mjs --restored "<SQL>"` reads it. An organisation's harness writes no connection on a machine: there it is filed in the administrators' own space of the vault (never the project's, which a collaborator's install copies into their files), read into the environment of the same command (the answer's `readWith`), and taken out of the vault when the new database is destroyed.
- The person compares, then decides what to copy back into production, with their agreement on what gets overwritten. The new database is then destroyed by its own name, `node "$DB" destroy <its name> --confirm <its name> --backed-up yes` (its data is a copy of a backup that stays in the bucket): its Project goes with it, and its line leaves the `.env`.
- A copy made by another version of PostgreSQL than the one the harness has tried is refused (code 6), nothing made: restore it by hand, with that version's `pg_restore`, into a new database.

What it costs: a pass of a few minutes on the clock, and the new database while it lives, billed like any other (it sleeps after 5 minutes without a query). A restore by the console is billed as ordinary activity (a few minutes for a database under 10 GB).

## Idle, and what an hour awake costs {#idle}

The database sleeps after 5 minutes without a query, by itself: there is nothing to suspend. It wakes on the next query (under five seconds). While awake it runs at least one vCPU, billed by the second: a database that something queries more often than every 5 minutes stays awake around the clock, about 100 EUR a month without a single visitor. The rule the harness writes into the project's CLAUDE.md says so, and a scheduled task's cost is computed before its cadence is accepted.

## An organisation {#organisation}

What an organisation's administrator does with the default provider (a key bounded to one project for continuous integration, a copy per collaborator) rests on copies and on a key the provider mints per project. Here, the administrator creates the project's database and delivers its connection (a renewal is followed by a redeployment of production, `#renew`). Continuous integration works without copies: the repository's pipeline applies the schema when it publishes, and stops before a change that would remove data (applied by hand, then published again). The harness does not make the two others here: a collaborator's own database (`provision-project.mjs ensure-db-copy` answers code 4 with `#copies`), so a collaborator's machine reads production and its schema pushes are refused, a schema change going through the repository; and a key bounded to one project (`db.mjs access` answers code 6 with this section, `provision-project.mjs mint-db-project-key` code 4).

## A database handed over to an organisation {#transfer}

The harness has no transfer between accounts here: a database of the Scaleway preset stays in the Scaleway Project it was made in, and a PostgreSQL you run yourself belongs to whoever runs its server. The way that always works is a copy, at a quiet hour (what is written in between is not carried over):

1. the organisation creates the project's database on its own account (`/add-db`);
2. the data goes over with PostgreSQL's own tools: `pg_dump` from the old database, `pg_restore` into the new one, each with its own connection, never pasted into the conversation;
3. the new connection is delivered to the project (`node "$DB" deliver <project>`), the site is put online again, and the old database is kept until the site has been checked against the new one.

## Privacy registry {#privacy}

With the Scaleway preset, `node "$DB" subprocessor --residency fr-par --apply` writes Scaleway's entry. For a database reached by its connection alone, the provider is not known to the harness: add it by hand to `src/lib/subprocessors.json` (who keeps the data, in which country, under which contract), or with `update-privacy-policy.mjs --entry <file>`.
