# Neon: setting up the database module

What the orchestrating skill reads when it sets this provider up (`db.mjs requirements` names
this file), and when a verb answers "not supported" (code 6) or "not set up" (code 7). What a
person needs once: a key in the vault.

## The key {#key}

The page to open (a skill opens it with `scripts/open-url.mjs`):
<https://console.neon.tech/app/settings/api-keys>

1. Sign in, or create an account: a free one is enough. See `db.mjs limits` for what the free
   plan allows (per database: storage, compute hours, outgoing traffic; per account: the number
   of databases), with the date it was last checked.
2. On that page, **Create new API key**. Name it after what will use it (`claude-code` for a
   person, `hypervibe-enterprise` for an organisation). A personal key manages every organisation
   the account belongs to; an organisation key manages that organisation only.
3. **Copy the key**: it is displayed only once.
4. Put it in the vault through the masked window, never in the conversation. The arguments of
   the window are the ones `db.mjs requirements` returns (`vaultWindow`):
   `node scripts/vault/launch.mjs add --name NEON --service Neon --fields "api_key:secret"`.

For an ORGANISATION (the administrator's harness): create an organisation at the provider
first (console, Organization menu, **Create organization**, free), and create the key from
that organisation's settings. The databases of the organisation's projects then live in it,
which is what a key bounded to one project needs (see below). That gesture alone asks for a
second key, a personal one: [A key bounded to one project](#project-access) says why and how.

## Which organisation {#organisation}

Neon scopes every listing to ONE organisation, and a personal key with no organisation named
silently answers for the account's default one. The module therefore resolves it once
(`db.mjs scope`):

- an organisation named by the person wins. `db.mjs scope --set <org-id>` records it next to
  the key (the `org_id` field of the vault item `NEON`, not a secret); the machine's stack
  manifest can also name it: `{"db": {"provider": "neon", "orgId": "org-..."}}`;
- a single organisation on the account is used as it is (the skills record it, so that it
  stays so the day the account joins a second one);
- several organisations and none named: nothing is guessed. `db.mjs scope` says so and lists
  them (`candidates`); name the right one as above. An identifier the account does not show is
  refused.

## Residencies {#residencies}

`db.mjs residencies` lists where a database can be created. One of them is in the European
Union (Frankfurt), and it is the default. London is in the United Kingdom, outside the Union.
A region is fixed at creation: moving a database means creating another one and migrating.
The Azure regions are deprecated at the provider, no database can be created there any more.

## A key bounded to one project {#project-access}

`projectAccess` mints an organisation key limited to ONE database, for a continuous-integration
run. It needs the database to live in a Neon **organisation**: a database of a personal space
has no such key, and the verb answers "not supported". Create an organisation in the console
(Organization menu, **Create organization**), create the project's database in it, and name
the organisation as in [Which organisation](#organisation).

**Neon lets only a PERSONAL key make, list and remove these keys**, and the person it belongs to
must be an **Admin** of the organisation. To an organisation's own key it answers
"This endpoint requires a personal API key" (HTTP 404), and the verb then answers "not
configured" (code 7, `reason: "personal-key-needed"`), with this paragraph as its procedure:
nothing was changed, a key is missing here. Two ways, either is enough:

- **Keep the organisation's key and file a personal one next to it** (what `db.mjs requirements`
  returns as `mintingCredential`). An administrator of the organisation creates it on
  <https://console.neon.tech/app/settings/api-keys> (the account's own page, not the
  organisation's settings), and files it through the masked window:
  `node scripts/vault/launch.mjs add --name NEON_PERSO --service Neon --fields "api_key:secret"`.
  It serves these keys alone: everything else is done with the organisation's key.
- **File a personal key of an administrator as the management key itself** (item `NEON`): it
  manages every organisation its account belongs to, name the one to read as in
  [Which organisation](#organisation). No second key is needed then.

A personal key reaches every organisation and every personal database of its account, and stops
working when that person leaves the organisation: say so to whoever files it, and file another
administrator's when that day comes (the keys already made stay valid).

A rotation mints a NEW key next to the one in service; the old ones are removed afterwards
(`db.mjs remove-access <project> --confirm <project> --old-keys`), once the new one is filed.

## Renewing a password by hand {#password}

`db.mjs renew-password <project>` does it and writes the new connection where the project reads
it. (In an organisation that command refuses before changing anything: the administrator
delivers a new connection everywhere with `/add-db <project>`.) By hand, only if that command
cannot run: console, the project, **Roles & Databases**,
the role (often `neondb_owner`), **Reset password**; the new connection string is then shown
once, to be written into the project's `.env` and its hosting without passing through the
conversation.

## Backups {#backups}

The clock takes a dated copy of each registered database every two weeks: the two latest are
kept, then one per quarter, for nine months, five copies at most. The free plan allows ten
copies per database, the main one included: what is left goes to each collaborator's own
database and to the throwaway copy a schema change is tried on.

HOW a database is backed up is this module's business, not the clock's: the job is in
`clock-job.js` (with `plan.js`), in web-standard JavaScript, and the clock ships both files as
they are next to its own code (`scripts/clock/runtime/job-modules.mjs`). It receives what any
clock can hand over (its secrets, `fetch`, the time, a journal), so the day the clock runs
somewhere else this job does not change. A copy that carries a backup prefix but no date
(renamed by hand) is left alone and said in the journal: it no longer freezes the rotation.

### A copy kept outside Neon {#export}

The clock's backups are branches: they live at Neon, in the same account as the database. An
account that is closed, a project that is deleted, or Neon itself being down takes them with it.
A project may therefore keep a copy of its data OUTSIDE Neon, on top of them: the weekly export of
its repository (`scripts/db/EXPORT.md`), into a bucket of the storage the project chose.

- The export reads the database with a role of its own, `hv_export`, that can only read: made by
  `db.mjs export-setup` through SQL over HTTP with the owner's connection, its transactions
  read-only by default, with the right to read the tables of the schema `public`, those of today
  and those the owner creates later. Neon takes a role's password in plain text only (its
  documentation says hashed passwords are not supported): the statement that creates the role
  carries it, to the database's own host, and nothing prints it. The password then lives in the
  repository's secrets, nowhere else.
- What the export makes leave the database counts against the plan's outgoing traffic (5 GB a
  month on the Free plan, per database). It reads only the tables that changed since the latest
  export, and `export-setup` sets it once a month instead of once a week for a database heavy
  enough that a weekly export could pass a fifth of that allowance (`EXPORT.md#reads`).
- A branch made after the role inherits it: the role reads that branch as it reads the database.
- Stopping it: `EXPORT.md#stop`. The role goes with
  `drop role hv_export` once its rights are revoked, or with the database.

### Restoring a backup {#restore}

Nothing restores by itself, and the harness has no command for it: a restore has consequences,
the person does it. A backup is a BRANCH of the project at Neon, named `bk-<project>-r-<date>`
(the two latest) or `bk-<project>-a-<date>` (one per quarter). It holds the data as it was that
day, and it has its own connection.

- **Look before touching: always possible, production is not changed.** In the console
  (console.neon.tech, the project, **Branches**), open the backup branch, **Connect**, and read
  the data from there, or point a LOCAL copy of the project at it. What is needed is then copied
  back into production: by SQL for a few rows, by an export of the backup imported again for
  more. This is the way a backup of the clock comes back.
- **Putting production back in time with one click is Neon's "instant restore", and it has
  limits to know BEFORE counting on it** (read in Neon's documentation on 21/09/2026,
  neon.com/docs/guides/branch-restore). It restores a ROOT branch from its own history, or from
  another root branch, within the history window of the plan. A backup taken by the clock is a
  CHILD branch: it cannot be the source of an instant restore. So instant restore serves a
  mistake made a moment ago (the main branch put back to just before it, from its own history),
  not a backup of last month. The state of just before is kept in a branch named
  `<branch>_old_<timestamp>`, which counts against the copies of the plan and cannot always be
  deleted afterwards: say so before doing it, and everything written since the chosen moment is
  lost on the main branch.

`node scripts/db/db.mjs copies <project>` (or `--id <database-id>`) lists the copies with their
dates, without opening the console.

The clock holds the secrets this module declares (`backupJob().secrets`): the account key, and
the organisation to read when one is recorded. After the key was renewed at the provider:
`node scripts/clock/clock.mjs refresh-secrets` puts the vault's
one on the clock again, never displayed.

## Before you start {#prepare}

What the person needs before the first use, said once, before anything is created (`/start-hypervibe-code` reads it for the stack's list).

- **Account**: a Neon account (the free plan is enough), and one API key of it, filed once in the vault (`#key`).
- **Payment**: none.
- **Cost** (checked 2026-09-20, https://neon.com/docs/introduction/plans): free, per database: 0.5 GB stored, 100 compute hours and 5 GB of outgoing traffic a month; 100 databases per account. A database that reaches a ceiling is suspended until the next month: nothing is billed without a paid plan.
- **Time**: about a minute for the key; a database is created in a few seconds.
