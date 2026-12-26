// contract.mjs - The database capability: what any database provider must do.
//
// FROZEN on 23/09/2026. AMENDED on 02/10/2026 by a decision of the plan (lot 6, step 5 bis: a
// database without cheap copies is backed up by an export, with a key bounded to its project):
// two optional verbs, backupAccess and removeBackupAccess, and what backupJob says of its keys
// and of its needs. AMENDED again on 03/10/2026 (lot 6, step 5 bis.6, decided by the author the same
// day: such a copy goes back into a NEW database, by one pass of a clock that runs images): two
// optional verbs, listBackups and restoreJob. AMENDED a third time on 08/10/2026 (lot 7, step 4d:
// decision 5 of the lot, granted by the author on 06/10/2026, a project made by a person enters an
// organisation without anything being copied; the exception of rule 7 granted by him on
// 08/10/2026): two optional verbs, requestTransfer and acceptTransfer, rule 7's one exception,
// and what a module that handed databases over before the seam declares of its old handover
// file (`meta.handover`, below MANIFEST). Nothing else moved. AMENDED a fourth time on 12/10/2026
// (lot 7, step 6, in the plan since 23/09/2026: a database whose provider keeps nothing that can
// be restored is exported every week by its project's repository): two optional verbs,
// exportAccess and removeExportAccess, and what the repository's export reads (EXPORT).
// AMENDED a fifth time on 22/10/2026 (the pass before lot 9, decisions 17 and 18 of the author, the
// same day): what a module declares of its archive (`meta.archiveFreesName`, under
// archiveDatabase: whether archiving frees the database's name, so that a caller replacing the
// database knows BEFORE acting whether to archive it or to destroy it after a backup), and three
// comments that now follow the behaviour, with no verb, rule or list moved: driver() names
// supportFiles, schemaTool and versions; CONNECTION_SOURCES no longer says two scripts read the
// files in opposite orders. AMENDED a sixth time on 21/11/2026 (decision of the author the same day,
// after a real deletion on the European stack that left the backups' bucket and its Project): one
// option of destroyDatabase, `withBackups`, and what its answer says then (`backups.destroyed`,
// `scopeRemoved`). No verb, rule or list moved. AMENDED a seventh time on 30/11/2026 (decision of
// the author the same day, decision 5 of 24/11/2026: an organisation's project is deleted in two
// times): rule 3 and archiveDatabase say the second time. An organisation archives its database
// first, always; it is destroyed (destroyDatabase, `withBackups`) only when the administrator
// answers yes to "delete for good?", after a double confirmation of its own. No verb, rule number
// or list moved.
// Lot 4 of docs/conception-stack-modulaire.md: written on 20/09/2026 from
// the inventory of what the three harnesses did with their one database provider, reread by
// The author the same day, implemented by the facade (db.mjs), the SQL command (run-sql.mjs) and
// the default provider's module, then by two more providers, each passed on a real account on
// 23/09/2026: PostgreSQL over its own protocol with a provider's API as a preset (28 checks out
// of 28: a connection issued per key, keys that expire under an organisation's cap) and a
// provider with one password per database, a pooler shared by a region and its own
// certificate authority (20 out of 20). Those second providers are what the freeze waited
// for: a contract drawn from one implementation looks like it.
//
// Frozen means: a verb, a rule or a list below changes here only by a decision written in the
// plan, with every module and the recette moved in the same change. The recette holds the
// frozen lists (test-db-contract.mjs, "the contract is the frozen one"): a verb added in
// passing makes it fail. What a provider cannot do is never a reason to change the contract:
// it answers "not supported", with its procedure (code 6).
//
// A DATABASE belongs to a project: one PostgreSQL database, reached by one connection URL.
// Where it lives is its RESIDENCY: an explicit value (a region of the provider), carried by
// the call that creates it, recorded in the project's manifest, and never inferred from the
// look of a host name.
//
// Two planes, as for storage, and the split is the point:
//   - the DATA plane is PostgreSQL itself: SQL, through a connection URL. The code generated
//     in a project speaks it through a DRIVER, and the harness speaks it too (running a
//     statement, reading the catalogue before a schema push, exporting the data). Providers
//     differ here in ONE thing, how a client connects: some answer SQL over HTTP (nothing to
//     install, and what the project's code uses on a serverless host), every one answers
//     the PostgreSQL protocol. A module says which driver a project installs and hands the
//     harness an executor; everything above the executor is common (the guard against
//     destructive SQL, the drift check before a forced push, the export);
//   - the MANAGEMENT plane (create a database where it was asked, find it, hand out its
//     connection, renew its password, measure it, copy it, suspend it, destroy it) is where
//     providers differ. That is what a module implements.
//
// Eight rules every provider keeps, because they are what the harness promises. Each one
// closes a defect found in the inventory (the plan lists them, with file and line):
//   1. Residency is never lost. A database is created where it was asked (in the EU by
//      default), its residency is recorded in the manifest, and an existing database whose
//      residency the provider does not say is "unknown", never assumed to be the default.
//      A module that cannot guarantee the residency asked for refuses (code 6).
//   2. A connection URL is a secret, whole: it never transits through the conversation,
//      never sits in a process argument, is never printed, not even in an error. It is
//      written by the script that received it, straight into the project's environment and
//      its hosting, or, for an organisation, onto the standard input of the vault.
//   3. Destruction only after a backup of the data, or the person's explicit refusal of
//      one, and the exact name repeated. An organisation archives rather than destroys
//      (renamed, suspended, its data kept) unless the person asks for the destruction: the
//      second time of its project's deletion (amendment of 30/11/2026), once archived, on the
//      administrator's second yes with its own double confirmation, with its backups.
//   4. Destructive SQL is refused unless it was asked for by name, whoever the provider
//      is, and a schema is only pushed with force after the drift check has SEEN that no
//      data goes. A check that could not see (a filter it cannot read, a catalogue it
//      could not reach) refuses the force: it never degrades into a warning.
//   5. "Absent" (4) is only ever answered when the lookup itself succeeded. A refused key,
//      a closed vault, a provider in error are said as what they are: a database taken for
//      absent is a database created twice, or a collaborator's copy left alive and billed
//      while the report says it is gone.
//   6. What a plan allows (storage, compute, outgoing traffic, number of databases, of
//      copies) is said in ONE place, the module's `limits()`, dated. Skills, rules written
//      into a project and the clock's alert job read it, none of them carries a number.
//   7. An access handed to someone else is bounded to what it serves: a collaborator, a
//      continuous-integration run and the clock's backup job each get the narrowest
//      credential the provider can mint, never the organisation's own key. A collaborator's
//      harness never reads a provider key at all, not even one left in a personal vault by
//      an earlier installation: it would reach another account than the organisation's.
//      ONE gesture is the exception, named: asking the provider to hand over a database the
//      person brings from THEIR own account (requestTransfer, /transfer-project), made with
//      their own key, read from their own vault for that gesture alone, when the command asks
//      for it explicitly. No other verb is ever reached with it (the facade refuses).
//   8. In an organisation, what a collaborator's machine writes to by default is the
//      collaborator's OWN database, never production. When the harness cannot tell (no
//      database of their own was filed, their identity could not be read), every verb that
//      changes a schema or its data refuses and says why: it never falls back on production
//      in silence. Production's schema changes through the repository's pipeline, and its
//      connection leaves the vault for one verb only, for a person allowed to, never for
//      "any name asked".
//
// Errors are thrown as ProviderError (scripts/stack/contract.mjs): 4 absent, 6 unsupported
// (with its procedure by hand), 7 not set up, 2 and 3 the vault to open, 1 anything else.

/** The one name a project's connection URL carries, in its environment and at its hosting.
 *  Projects already deployed read it: it does not change. */
export const ENV = Object.freeze({ url: "DATABASE_URL" });

/** In an organisation, a collaborator's own copy of the database is filed in the project's
 *  space under this prefix, followed by the collaborator's login in capitals. Installing the
 *  project makes it the local DATABASE_URL, so that production is never what a collaborator's
 *  machine writes to by default. */
export const PREVIEW_PREFIX = "DATABASE_URL_PREVIEW_";

/**
 * @typedef {{project: string, id: string|null, name: string, residency: string|null, host: string|null}} Database
 *   id: the provider's identifier of what holds the database. residency: the module's own
 *   value ("aws-eu-central-1", "fr-par"...), or null when the provider does not say (rule 1).
 *
 * @typedef {{name: string, id: string, parent: string|null, createdAt: string|null}} Copy
 *   A copy of a database at a point in time, with a connection of its own.
 *
 * @typedef {{rows: object[], rowCount: number|null, command: string|null}} Result
 *   command: "SELECT", "INSERT"... as the server names it, null when the driver does not say.
 *
 * @typedef {{query(text: string, params?: any[]): Promise<Result>,
 *            batch(statements: string[], opts?: {atomic: boolean}): Promise<Result[]>,
 *            close(): Promise<void>}} Executor
 *   batch: atomic unless asked otherwise. Not atomic, a failure carries `applied`, the number
 *   of statements already applied and NOT rolled back.
 */

/** The management plane. Every provider implements all of `required`; a verb its provider
 *  cannot do throws `unsupported(...)` with the procedure by hand. */
export const MANAGEMENT = Object.freeze({
  capability: "db",
  required: [
    // residencies(): {id: string, label: string, eu: boolean, default?: boolean}[]
    //   Where this provider can keep a database. The harness offers an EU one by default.
    "residencies",

    // createDatabase(project: string, opts: {residency: string}): {created: boolean, database: Database, connection?: string}
    //   Find or create. A residency the provider does not have is refused (6) before anything
    //   is created, and a database that was created ELSEWHERE than asked is an error, said.
    //   `connection` (a secret, rule 2) only when the provider shows it at creation and never
    //   again: it goes to the script that called, which writes it where it belongs and
    //   returns nothing of it (the facade's `create` delivers it in the same process). A
    //   provider whose connection can always be read again returns none. An existing database
    //   is never re-created under another name.
    "createDatabase",

    // listDatabases(): {databases: Database[], organisation?: string, partial?: boolean}
    // findDatabase(project: string): Database
    //   Every page, in the part of the account the key reads (see scope() below: a key that
    //   sees several says which one was read, in `organisation`). `partial: true` when that
    //   part could not be decided: the account may hold databases this list did not see, and
    //   whoever concludes "no such name" from it says so. Absent (4) only after a list that
    //   succeeded (rule 5).
    "listDatabases",
    "findDatabase",

    // connection(database: Database, opts?: {copy?: string, pooled?: boolean}): string
    //   The connection URL (a secret, rule 2), of the database or of one of its copies.
    //   `pooled` for what a serverless host opens by the hundred, not pooled for a schema push.
    //   A provider that never shows a secret twice ISSUES a new one, next to those in service
    //   (renewPassword is what retires the older ones): it never reads a secret back
    //   (`meta.issuesConnections`). One with a single password per database REPLACES the one in
    //   service when it issues (`meta.connectionReplaces`): the previous connection dies at
    //   once, so a caller asks once and writes the result everywhere in the same gesture, and
    //   the facade refuses to write it to fewer places than the old one was.
    "connection",

    // renewPassword(database: Database): string
    //   A new password, the old one dead at once: the new connection URL (rule 2). The caller
    //   writes it everywhere the old one was before anything else runs.
    "renewPassword",

    // executor(connection: string, opts: {projectDir?: string}): Executor
    //   The data plane for the harness: run SQL against this connection. Over HTTP where
    //   the provider answers it (nothing to install), otherwise through the PostgreSQL
    //   driver the project already installed. Never a command-line client the person
    //   would have to install. A module that speaks HTTP checks FIRST that the host of the
    //   connection is one of its provider's: the whole connection, password included,
    //   travels in that request, and a URL that points elsewhere (another provider, a stale
    //   file) must never be posted to whatever answers at that name. `batch` is atomic
    //   unless asked otherwise, and says which statements were applied when it is not.
    "executor",

    // driver(): {packages: string[], devPackages?: string[], clientFile: string,
    //   supportFiles?: string[], schemaTool?: {importLine: string, credentials: string}, versions?: Record<string, string>,
    //   orm: string, notes: string[]}
    //   What a project installs to reach this provider, and the file that opens the
    //   connection: the module SHIPS it (a path from the harness's root, inside the module's
    //   folder), the generic templates import nothing of a provider. `supportFiles`: the
    //   files that client imports, shipped by the module too and written beside it;
    //   `schemaTool`: the import and the credentials the schema tool's configuration takes when
    //   they must go through those files (both read by the facade's `wire-client`, amendment of
    //   22/10/2026); `versions`: the ranges of the packages, for what installs them outside the
    //   web app (an agent).
    "driver",

    // limits(): {checkedOn: string, plan: string, perDatabase: {...}, perAccount: {...}, idleAfterSeconds: number|null, computeHoursPerAwakeHour?: number, price?: {currency, perAwakeHour, ...}, atCeiling?: string}
    //   What the plan allows, in ONE place, dated (rule 6). `idleAfterSeconds`: after how
    //   long without a query the provider stops billing compute, the number every advice
    //   about polling, scheduled tasks and page caching is derived from; null when it never stops.
    //   `computeHoursPerAwakeHour`: what an hour awake costs in compute hours at the smallest
    //   size, so that the cost of a schedule (a task every N minutes keeps the database awake)
    //   is COMPUTED against the ceiling instead of being typed in a skill. `price`: a plan billed
    //   by use has no ceiling to compute against: what an hour awake COSTS (`perAwakeHour`, in
    //   `currency`, at the smallest size) is said instead, and the cost of a schedule is computed
    //   in money. `atCeiling`: what happens when a ceiling is reached (null: there is none).
    "limits",

    // archiveDatabase(database: Database): {archived: boolean, renamedTo: string|null, suspended: boolean|null}
    //   Out of service, its data kept: renamed so that it reads as archived, its compute
    //   stopped where the provider allows it. What an organisation does at the end of a project,
    //   first: destroyDatabase comes only at the second time (rule 3, amendment of 30/11/2026).
    //   `meta.archiveFreesName` (amendment of 22/10/2026), declared by every module: true when
    //   the archive is renamed (`renamedTo`), its name free for a new database; false when the
    //   provider keeps it under its name (paused, its keys retired). A caller that replaces a
    //   database reads it BEFORE acting: where the name is not freed, it proposes to destroy the
    //   database after a backup rather than archive it and leave the site with no database.
    "archiveDatabase",

    // destroyDatabase(database: Database, opts: {confirm: string, backedUp: boolean|"refused", withBackups?: boolean}): {destroyed: boolean, copiesDestroyed: number,
    //   backups?: {bucket: string, kept: true, objectsDeleted?: number, error?: string}|{bucket: string, destroyed: true, objectsDeleted: number},
    //   scopeRemoved?: string, scopeHeld?: {scope: string, buckets: string[], line: string},
    //   exportAccessRemoved?: string[], left?: string[]}
    //   With its copies and its backups. Only if `confirm` is the exact name and rule 3 holds.
    //   `backups` (amendment of 02/10/2026): the copies a backup job made that are kept APART from
    //   the database (files in a storage space) are not destroyed with it; the answer names
    //   where they are, whether or not a key of that backup was still there to remove.
    //   `withBackups` (amendment of 21/11/2026, decided by the author that day after a real deletion
    //   that left them): those copies go too, emptied then their place deleted, for a caller that
    //   showed them to the person before asking (/delete-project); one that resists keeps its place,
    //   `kept` with its `error`. A module that keeps a project's resources in a scope of the
    //   project's own at the provider then removes that scope too, last, and only once nothing is
    //   left in it (`scopeRemoved`, its name), else says it in `left`. `left`: what the module
    //   should have removed with the database and could not. Amended on 18/12/2026 (European
    //   stack, /delete-project): a scope kept because it still holds buckets says so in `left`
    //   AND in `scopeHeld` (its name, those buckets, the very line of `left`), so that a caller
    //   that destroys those buckets afterwards takes that line back instead of reporting a scope
    //   to delete by hand that it removed itself; the key of the database's weekly export
    //   (exportAccess) goes with the database, said in `exportAccessRemoved`.
    "destroyDatabase",
  ],
  optional: [
    // listCopies(database): Copy[]   createCopy(database, name, opts?: {from?: string}): Copy   deleteCopy(database, name): {deleted: boolean}
    //   A copy of the database at a point in time, cheap because the provider shares what did
    //   not change. Four things of the harness rest on it: the backups the clock takes, a
    //   collaborator's own database, the throwaway copy a schema change is tried on before
    //   production, a cleaning tried aside. A provider without it declares them unsupported,
    //   and each of the four says its fallback or its absence (see FALLBACKS below).
    "listCopies",
    "createCopy",
    "deleteCopy",

    // backupJob(): {kind: "snapshot", entry: string, files: string[], secrets: {[NAME]: {from: string, required: boolean, reaches?: "project"|"account", issued?: boolean}}, targetShape: string[], targetId: string, copiesKept?: number, needs?: {seconds?: number, calls?: number, cpuMs?: number}}
    //   What the module brings to the clock: the FILES of its jobs (relative to the module's
    //   folder; `entry` is the one the clock imports), which the clock ships as they are; the
    //   secrets the clock must hold, each filled from a field of the module's credential; what
    //   a target of the backup is (`targetShape`: the fields it carries, `targetId`: the one
    //   that names the database). The job file is web-standard JavaScript in the form the
    //   clock checks (scripts/clock/runtime/job-modules.mjs): it exports `provider`,
    //   `displayName`, `secrets`, and `snapshot {run(target, ctx), diagnose(target, message)}`
    //   and/or `usage {check(config, ctx)}`, and takes everything from
    //   ctx = {secrets, fetch, now, log, warn}, which ANY clock can hand over. A provider whose
    //   databases the clock does not back up declares the verb unsupported and says what is
    //   kept: its own backups and for how long, or nothing at all (a free plan may keep none).
    //   `issued`: such a secret is not a field of the account's key. It is MADE for the job's
    //   project by backupAccess (below), bounded to it (rule 7), and `from` names the field of
    //   what that verb returns: the clock asks for it when the job is registered, keeps it under
    //   a name of the project's own, and hands it to that job alone.
    //   `needs`: what a run must be allowed for the job to be worth registering. A provider
    //   without cheap copies backs a database up by an EXPORT of its data to a storage of the
    //   same provider (decided on 02/10/2026): minutes, and no small ceiling on calls nor on
    //   computing. A clock whose runs cannot give that refuses the job (6) and says so (a
    //   dispatcher of ten milliseconds and fifty calls a run does).
    "backupJob",

    // backupAccess(database, opts?: {rotate?: boolean, inspect?: boolean}): BackupAccess
    // removeBackupAccess(database, opts?: {oldKeysOnly?: boolean}): {removed: string[], kept: string[]}
    //   The key a backup job works with, where the module issues one (rule 7), with the shape
    //   and the guarantees of projectAccess: found or made, together with what the backup needs
    //   at the provider (the place its copies go to, kept apart from the project's own storage:
    //   a site's key never reaches it; the bearer of the key, and its rights). A key in place
    //   that its provider shows once is never read again (`existing`, and no value), unless
    //   `rotate` asks for a new one NEXT TO it (the old ones go once the new one is on the
    //   clock: oldKeysOnly); `inspect` makes nothing. BackupAccess: {scope, existing, expiresAt,
    //   previousKeys, target, place, values: {[field]: string}, takeBack()}. `target`: what a
    //   clock must be told of THIS database to run its backup job (the fields of `targetShape`
    //   beyond the project's name), read at the provider: a skill pipes it as it is into the job
    //   it registers, and composes nothing of it. With `inspect`, `providerBackups`: what the
    //   provider itself keeps of the database ([{createdAt, status, expiresAt}]). The answer
    //   carries a secret: it goes to the clock in the same process, never to a command line,
    //   and takeBack() deletes what the call made when it cannot be filed. removeBackupAccess
    //   never removes the place nor a copy in it: the backups outlive the key, and the database.
    //   A module whose backup job reads the account's own key (it issues none) declares both
    //   unsupported: the target of its job is then the database's identifier, and nothing else.
    "backupAccess",
    "removeBackupAccess",

    // listBackups(database): {place: {bucket: string, residency: string|null}|null,
    //   copies: {name: string, size: number, createdAt: string|null}[]}
    //   The copies a backup job made of the database and keeps APART from it (the place
    //   backupAccess gives them), newest first. A read: nothing is made, no link is given, no
    //   secret. `place: null` when no backup ever made that place: there is nothing to put back.
    //   A module whose provider keeps the backups itself declares it unsupported, with how its
    //   provider gives them back.
    "listBackups",

    // restoreJob(database, opts: {copy: string}): RestoreJob
    //   What a clock that runs images is handed to put ONE of those copies (by its name, as
    //   listBackups gave it) back into a NEW database, made by this call and never in the place of
    //   the database: the database itself is never written to, and nothing is overwritten. The new
    //   one is a database of the module like any other, under a name of its own
    //   (`database.name`): found, connected to and destroyed afterwards by the verbs above, its
    //   connection bounded to it alone (rule 7), and destroying it never touches the database it
    //   came from nor what was made for that one. RestoreJob: {database: Database, image: string,
    //   command: string[], secrets: {[NAME]: string}, connection: string, seconds: number,
    //   copy: {name: string, size: number, madeBy: string|null}, takeBack(): {left: string[]}}.
    //   `image`: designated by its digest, of the version the copy was made by (read in the copy
    //   itself, never assumed; a version the module knows no image for is refused, 6, with the
    //   procedure by hand). `command`: what the pass runs. It prints its verdict first, one line in
    //   the clock's form, and its exit code says how it went: 0, restored; anything else, NOTHING
    //   was written (the copy goes in as one transaction). `secrets`: what the pass reads, and
    //   nothing else: a link to that one copy that expires (never a key of the storage), and the
    //   new database's connection (rule 2: in-process only, never printed, never an argument).
    //   `connection`: that same connection, for the caller that reads the new database once the
    //   pass has ended. `seconds`: what the pass may last. `copy.madeBy`: the version that made
    //   it. takeBack(): the new database destroyed, with what was made for it, when the pass wrote
    //   nothing; `left` names what could not be removed.
    "restoreJob",

    // projectAccess(project, opts?) / removeProjectAccess(project, opts?)
    //   An organisation's side, as for storage: a credential bounded to ONE project, for a
    //   continuous-integration run or a collaborator (rule 7). Same shape, same guarantees:
    //   find or create, never read again what exists, secrets returned to a script that
    //   files them in the same process, `takeBack()` when they cannot be filed.
    "projectAccess",
    "removeProjectAccess",

    // suspend(database): {suspended: boolean}
    //   Stop its compute now, where the provider has the gesture.
    "suspend",

    // scope(): {settled: boolean, source: ScopeSource, id: string|null, candidates: {id, name}[], note: string}
    //   WHICH part of the account the key reads, when a key can see several (an organisation,
    //   a project of the provider's). `source` is one of SCOPE_SOURCES below. Never a guess
    //   among several: the candidates a key lists may be other people's. A module that
    //   declares `meta.scope = {field, pattern, what}` lets the facade RECORD the choice
    //   (`db.mjs scope --set <id>`) next to the credential, where this harness keeps it: an
    //   identifier is not a secret, so no window opens, but an identifier the account does
    //   not show is refused.
    "scope",

    // ownsHost(host: string): boolean
    //   Whether a connection host is one of this provider's, WITHOUT any request. What the
    //   executor of a module that speaks HTTP checks first, and what adoption asks before
    //   recording a host under this provider's name.
    "ownsHost",

    // findDatabaseByHost(host: string, hint?: {user: string|null}): Database|null
    //   The database the HOST of a connection belongs to: adopting a project that already has
    //   a database, its files name a host and the manifest wants the database (and its
    //   residency, rule 1). Only the host is handed over, with the connection's user name for
    //   a provider whose host is shared between databases (a pooler): never the connection,
    //   never its password (rule 2).
    //   null when the host is not this provider's, or when no database of the account answers
    //   on it, said only after a search that ran (rule 5).
    "findDatabaseByHost",

    // connectionExpiry(database): {expiresAt: string|null, keys: number}
    //   The day the connection in service stops working by itself, where the provider's
    //   passwords expire (a key of the account, under the cap its owner sets). `expiresAt` is
    //   the date of the most recently issued credential (the one delivered last), null when it
    //   does not expire. A module whose passwords never expire answers null without asking the
    //   provider. The clock reminds a date before it comes (scripts/clock/runtime, kind
    //   "expiry").
    "connectionExpiry",

    // requestTransfer(database: Database, opts?: {ttlSeconds?: number}): {requestId: string, expiresAt: string|null}
    //   The person who brings a database into an organisation asks its provider to hand it
    //   over. NOTHING moves until the organisation accepts, and the request expires by itself
    //   (a day by default). The request's identifier is, until then, the right to receive the
    //   database: it goes to the caller in the same process, which writes it where the receiving
    //   side reads it, never to an output (a conversation is no place for it). Made with the
    //   person's own key, on the person's own account: the one gesture rule 7 lets a
    //   collaborator's harness make with a personal key.
    "requestTransfer",

    // acceptTransfer({databaseId: string, requestId: string, scope: string}): {state: "accepted"|"already-here", database: Database}
    //   The organisation receives a database a person asked to hand over, into `scope` (the part
    //   of the account it settled, scope()), with the organisation's key. Read back at the
    //   provider: `database` is the database as the organisation's account shows it afterwards,
    //   its residency said and never assumed (rule 1). Its connection does not change: what reads
    //   it keeps reading it. "already-here": a relaunch after a success, nothing accepted twice.
    //   A request that expired, was accepted already or names another database: 4, said as such.
    "acceptTransfer",

    // exportAccess(database, opts?: {rotate?: boolean, inspect?: boolean}): ExportAccess
    // removeExportAccess(database, opts?: {oldKeysOnly?: boolean}): {removed: string[], kept: string[]}
    //   The connection a project's repository exports the database with, every week, where its
    //   provider keeps nothing that can be restored (lot 7, step 6): READ-ONLY, bounded to that
    //   database and to that export, never the site's own (rule 7). Found or made; one the provider
    //   shows once is never read again (`existing`, and no value) unless `rotate` asks for a new
    //   one next to it; `inspect` makes nothing. ExportAccess: {existing, expiresAt, values: {url},
    //   authority: string|null, sizeBytes?: number|null, takeBack()}. `sizeBytes`: what the database
    //   weighs, read where it is, when the module can say it (the facade measures an export's
    //   outgoing traffic against limits() with it, and never guesses one). `authority`: the certificate authority the export
    //   connects to the database with, in PEM, when the provider's is not among the usual ones (it
    //   is public, and the repository carries it as EXPORT.authorityFile), null otherwise. The
    //   answer carries a secret: it goes to a secret of the repository in the same process, never
    //   to a command line (rule 2), and takeBack() deletes what the call made when it cannot be
    //   filed. A provider whose databases are backed up by the clock into a storage of its own
    //   declares both unsupported, with where its backups are said. A provider that keeps copies
    //   of its own INSIDE itself carries both and says so (`meta.ownBackups: {procedure}`): the
    //   export is then a copy kept outside the provider on top of them (decided on 09/12/2026), a
    //   choice of the person's, and its absence is never a database without a backup. A module that
    //   carries them for some of its databases only (those a preset manages) adds
    //   `meta.exportable(): boolean`, read once it is configured: false, the facade answers as for
    //   a module that carries none.
    "exportAccess",
    "removeExportAccess",
  ],
});

/** What a project's repository reads for its weekly export (lot 7, step 6): the script it runs,
 *  carried there with what it imports (scripts/db/export.mjs puts them there), the file of the
 *  certificate authority beside it (exportAccess's `authority`), the names of the repository's
 *  secrets it reads its two keys from, where it puts each export in the place the storage gives
 *  it (a dated folder under `prefix`), how many it keeps, and its schedule unless the person
 *  chooses another (once a week, on the hour: every forge runs that). The same at every forge and
 *  for every provider: a forge's automation hands the secrets over, a provider never names them.
 *  `egressShare`, `monthlySchedule`: what leaves a database is counted by its provider, and an
 *  export may read all of it. Where a database's weight, read every week, would pass that share of
 *  what its plan lets out in a month (limits().perDatabase.egressGB), the export is set once a
 *  month instead, unless the person chooses a schedule. */
export const EXPORT = Object.freeze({
  script: "db-export.mjs",
  authorityFile: "db-export-ca.pem",
  env: Object.freeze({
    url: "DB_EXPORT_URL",
    endpoint: "DB_EXPORT_S3_ENDPOINT",
    region: "DB_EXPORT_S3_REGION",
    bucket: "DB_EXPORT_S3_BUCKET",
    accessKeyId: "DB_EXPORT_S3_KEY_ID",
    secretAccessKey: "DB_EXPORT_S3_SECRET",
  }),
  prefix: "exports/",
  keep: 8,
  schedule: "0 3 * * 1",
  monthlySchedule: "0 3 1 * *",
  egressShare: 0.2,
});

/** How scope() says its answer was reached. `settled` is false for the last two only. */
export const SCOPE_SOURCES = Object.freeze([
  "configured", // the person said which one: always wins
  "unique", // the key sees exactly one: unambiguous (the harness records it, so that it stays so)
  "key", // the key scopes itself (an organisation's own key): nothing to say, nothing to record
  "none", // the account has no such thing (a personal account): nothing to record
  "ambiguous", // several, none named: the provider's default was read, and that is SAID
  "unreachable", // the provider did not answer: undecided, never memoised
]);

/** Why status() answers `signedIn: false`: its `reason`. A caller decides on this word, never on
 *  the free text of `detail` (a skill in quiet mode tells "the key is missing, ask for it later"
 *  from "the network failed, say so"). A vault to open is not one of them: it is an exit code. */
export const STATUS_REASONS = Object.freeze([
  "no-key", // the key is not kept where the harness keeps it: nothing was asked of the provider
  "refused", // the provider refused the key (revoked, mistyped, of another account)
  "unreachable", // the provider did not answer, or answered an error that says nothing of the key
  "unmanaged", // this module has no provider API here (a database reached by its connection alone): no key to ask for
]);

/** What each feature built on copies does at a provider that has none (decided with the author
 *  on 20/09/2026: as proposed). */
export const FALLBACKS = Object.freeze({
  backups: "the provider's own backups when it has them (their retention said by the module), else a dated export to the project's storage by the clock",
  collaboratorDatabase: "an empty database of the collaborator's own, its schema pushed from the repository: no copy of production data (which is also the safer default)",
  schemaGuard: "the drift check by catalogue (what the person's harness already does before a forced push): compares the schema to come with the database as it is, needs SQL only",
  cleaningAside: "unsupported: the cleaning is proposed on a database restored from a backup, by hand",
});

// The common verbs of scripts/stack/contract.mjs, as a database answers them:
//   requirements  what the management plane needs (a key in the vault, no command-line tool)
//   status        signed in or not, in which organisation, a vault to open said as such (its
//                 exit code). Not signed in: `reason`, one of STATUS_REASONS, and `detail`
//   inventory     the databases of a project: from its manifest first, by name second
//   quotas        consumption against limits(), per database (the ceilings are per database)
//   snapshot      an export of the data the harness can write without any installed client;
//                 what it cannot capture (indexes, constraints, sequences, extensions) is
//                 SAID in its summary, and the provider's own backup is named next to it.
//                 A table that could not be read makes the snapshot "unverified", never
//                 "ok": an export of a database nothing could be read from is not a backup
//   remove        archiveDatabase for an organisation, destroyDatabase for a person (rule 3)
//   rules         what this module brings to the rules written into a project's CLAUDE.md, in
//                 the person's language, built from limits() (no number typed): entries shaped
//                 like the harness's own ({id, scope, text, previousShas?} or, for a wording
//                 it retired, {id, retired: true, textShas}). An earlier wording is known by
//                 its fingerprint: a provider's name never has to be copied out of its module
//   subprocessor  the privacy registry entry, with the residency actually recorded (rule 1)

/** The manifest entry of a database (.hypervibe/resources.json): the neutral kind, written
 *  by a module that has no kind of its own. A provider that was there before the seam keeps
 *  the kind its projects already carry (`meta.manifest.kinds`, with `record` and
 *  `residencyOf`), exactly as for storage: a manifest is read by every version of the
 *  harness in an organisation, older ones included, and those kinds stay readable for ever.
 *  A residency the manifest never recorded reads as null: "unknown", never assumed (rule 1).
 *  The same goes for the handover file a person writes when bringing a project into an
 *  organisation (/transfer-project): its version 2 names the database by neutral fields, and a
 *  module that handed databases over before the seam declares the field its version 1 used
 *  (`meta.handover.legacyIdField`), so that its name never leaves the module's folder. */
export const MANIFEST = Object.freeze({
  kind: "db-database",
  fields: ["provider", "id", "name", "host", "residency"],
});

/** Where the harness finds a project's connection, in this order, in EVERY script (the
 *  facade's resolveConnection, which every reader goes through since the final review, 2.8):
 *  the environment, then the project's `.env` (the only file the schema tool loads), then its
 *  `.env.local`. */
export const CONNECTION_SOURCES = Object.freeze(["environment", ".env", ".env.local"]);
