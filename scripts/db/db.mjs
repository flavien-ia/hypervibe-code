#!/usr/bin/env node
// db.mjs - The database facade: a project's database, whichever provider keeps it.
//
// Two planes (scripts/db/contract.mjs). The MANAGEMENT plane is the database module chosen
// for the project (scripts/stack/resolve.mjs, capability "db"), configured here with the
// credential the module declares and that this harness finds where it keeps it
// (credentials.mjs). The DATA plane is PostgreSQL: an executor the module hands over, and
// above it what is common to every provider (sql-guard.mjs, the export, run-sql.mjs).
//
// Skills and scripts never name a provider: they call this file.
//
//   node db.mjs providers                          the database modules this harness ships, with their presets
//   node db.mjs use <provider> [--preset <p>] [--project-dir <d>]
//                                                  the project's choice, written in its stack manifest
//   node db.mjs requirements  [--project-dir <d>]  what setting this provider up takes: its setup
//                                                  sheet (where the key is created, screen by screen)
//                                                  and the arguments of the vault's window
//   node db.mjs status        [--project-dir <d>]  provider, signed in or not, which organisation
//   node db.mjs residencies   [--project-dir <d>]  where this provider can keep a database
//   node db.mjs limits | driver | rules            what the plan allows (dated), what a project installs
//   node db.mjs wire-client [--client-dir <d>] [--config <file>] [--project-dir <d>]
//                             the project's code wired onto the module, with no key: the client file it
//                             ships (index.ts, in src/server/db by default), the files that client
//                             imports beside it, and drizzle.config.ts's credentials when the module
//                             says they go through them; `left` says what could not be done
//   node db.mjs list                               every database of the account (`partial` when the
//                                                  part of the account that was read is undecided)
//   node db.mjs scope    [--set <id>]              WHICH part of the account the key reads (an
//                                                  organisation), decided or not; --set records it
//   node db.mjs find     <project>
//   node db.mjs status | list | find | scope ... --own-account [--scope <id>]
//                             with the key of a person's OWN account (a collaborator's harness: the
//                             database they bring to the organisation), reads only; --scope picks a
//                             part of that account for this command, never recorded
//   node db.mjs create   <project> --residency <r> [--project-dir <d>]
//                             find or create, recorded in the project's manifest with its residency. A
//                             provider that shows the connection once, at creation, has it written at once
//                             (as `deliver` does): only its host is printed
//   node db.mjs record   <project> [--project-dir <d>]
//                             an EXISTING database recorded in the project's manifest, with the
//                             residency the provider says. Never creates: absent is code 4
//   node db.mjs deliver  <project> [--copy <name>] [--direct] [--targets <env,...>] [--project-dir <d>]
//                             the connection URL, read at the provider and written into the project's
//                             .env and hosting (push-env-vars.mjs --stdin). NEVER printed: only its host.
//                             --targets: which environments of the hosting (production, preview,
//                             development; default production and preview). The connection of a COPY
//                             is never written to production: --copy demands --targets preview
//   node db.mjs renew-password <project> [--project-dir <d>]
//                             a new password, the old one dead at once, delivered the same way.
//                             Both say what the site online needs (`redeploy`, `redeployNote`): it
//                             keeps the connection it was deployed with until its next deployment;
//                             "now" when that one died with the call (a renewal, or a provider with
//                             one password per database), "needed" otherwise
//   node db.mjs expiry   <project>                 the day the connection in service stops working by
//                             itself (`expiresAt`, null when it does not expire). `create`, `deliver`
//                             and `renew-password` say it too (`connectionExpiresAt`): a date goes to the
//                             clock, which reminds it (the clock facade's register)
//   node db.mjs check         [--project-dir <d>]  the project's own DATABASE_URL reaches its database
//   node db.mjs copies   <project> | --id <database-id>   (a read: by exact name, or by identifier)
//   node db.mjs copy     <project> <name> [--from <copy>]
//   node db.mjs delete-copy <project> <name>       never the main copy
//   node db.mjs inventory --project <name> [--project-dir <d>]   from the manifest, by the host of the
//                             project's own connection, by name; `checked: false` when this harness
//                             holds no key (the manifest's entries are then given unconfirmed)
//   node db.mjs archive  <project> --confirm <project>           out of service, its data kept
//   node db.mjs destroy  <project> --confirm <project> --backed-up yes|refused
//   node db.mjs access   <project>                 an organisation's side: what exists, never a secret
//   node db.mjs remove-access <project> --confirm <project> [--old-keys]
//   node db.mjs backup-target <project> [--id <database id>]   what a clock is told of the project's database to
//                             back it up (`target`, piped as it is into the job a skill registers), and,
//                             where the module makes the job's key itself (`issued`): where the copies go
//                             (`place`), whether a key exists and until when, what the provider itself
//                             keeps. Nothing is made, and never a secret: the key is made when the clock
//                             registers the job, in the same process. `--id`: THAT database (the one the
//                             project's connection points at), when it does not bear the project's name
//   node db.mjs remove-backup-access <project> --confirm <project> [--old-keys]
//                             the key of the project's backup job, its bearer and its rights. Never the
//                             place of the copies, nor a copy
//   node db.mjs restore-backup <project> [--copy <name>]
//                             without --copy: the copies the project's backup made, newest first (a read).
//                             With it: THAT copy put back into a NEW database, by one pass of the project's
//                             clock (it must run images), never over the project's database; the new one
//                             is read (its tables and their rows), and its connection is written in the
//                             project's .env under DATABASE_URL_RESTORED (the person's harness; never the
//                             hosting, never DATABASE_URL), or, in an organisation, in the administrators'
//                             space of the vault (credentials.mjs, restoredConnection). It is read with
//                             run-sql.mjs --restored and destroyed by name like any database (destroy <its
//                             name>), its connection with it
//   node db.mjs export-status <project> [--project-dir <d>]
//   node db.mjs export-setup  <project> [--dry-run] [--schedule "<five fields>"] [--rotate-key] [--storage <storage module>]
//                             [--replace-customised] [--no-run] [--project-dir <d>]
//   node db.mjs export-run    <project> [--project-dir <d>]
//                             the weekly export of a database its provider keeps no backup of, by the
//                             project's own repository (export.mjs): what is in place, putting it in
//                             place (the keys first, filed as the repository's secrets, then the files
//                             in the project's folder, which the person publishes), one export now
//   node db.mjs restore-export <project> [--from <YYYY-MM-DD | before-restore/YYYY-MM-DD-HHMM[-n]>]
//                             [--into-project --confirm <project>] [--residency <r>] [--dry-run]
//                             without --from: the exports the bucket keeps, newest first, and the
//                             copies kept before a restoration (a read). With it: THAT export put
//                             back (restore-export.mjs), into a NEW database by default (its schema by
//                             the project's own tool, its connection under DATABASE_URL_RESTORED as
//                             for restore-backup), or into the project's own database, its exact name
//                             repeated, a copy of it as it is kept first in the exports' bucket
//   node db.mjs quotas
//   node db.mjs subprocessor --residency <r> [--apply] [--project-dir <d>]
//
// A connection URL is a secret, whole (rule 2): no command prints one, none takes one as an
// argument. A script that needs it in-process calls connectionOf().
//
// Every command prints ONE JSON object on stdout. Exit codes: scripts/stack/contract.mjs
// (0 ok, 1 error, 2 vault closed, 3 session expired, 4 absent, 6 not supported by this
// provider, with its `procedure`, 7 not set up).

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { EXIT, ProviderError, unsupported } from "../stack/contract.mjs";
import { applyEntry } from "../privacy/apply-entry.mjs";
import { loadModule, projectStackFile } from "../stack/resolve.mjs";
import { settledFor } from "../stack/settled.mjs";
import { ENV, MANAGEMENT } from "./contract.mjs";
import { RESTORED_ENV, hostOf, removeLocalConnection, resolveConnection, userOf, writeLocalConnection } from "./connection.mjs";
import { KEPT_IN, managementCredential, recordSetting, restoredConnection } from "./credentials.mjs";
import * as harnessCredentials from "./credentials.mjs";
import { OWN_ACCOUNT_INSTANCE, OWN_ACCOUNT_VERBS, restrictTo } from "../stack/own-account.mjs";
import { everyModule, refuseOwn, sheetIn, sheetOf } from "../stack/modules.mjs";
import { manifestExistant } from "../manifest/locate.mjs";
import { exportRun, exportSetup, exportStatus } from "./export.mjs";
import { exportsKept, restoreExport } from "./restore-export.mjs";
import { wireSchemaTool } from "./schema-tool.mjs";
import { missingScript } from "../plugin-check.mjs";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Whether this harness's env helper takes a value on its standard input (the only way a
 *  connection is ever handed to it: an argument is readable in the process list). */
export const DELIVERS_LOCALLY = (() => {
  // An organisation's harness (its plugin's name) never delivers a connection itself, whatever its
  // env helper can take: there a connection is filed by the administrator's script, and a
  // collaborator's machine writes to their own copy (rule 8). Since 3.3.2 the organisation's
  // helper also takes its values on the standard input, so that alone no longer tells.
  try {
    const plugin = JSON.parse(readFileSync(join(SCRIPTS, "..", ".claude-plugin", "plugin.json"), "utf8"));
    // Under any of its three names (Hypervibe Code Enterprise since 3.5.0, the one of 2.5.0, the oldest).
    if (/^hypervibe-(?:code-enterprise|enterprise|team)-/.test(plugin.name ?? "")) return false;
  } catch {
    // No manifest beside the scripts: judged on the helper alone, as before.
  }
  const helper = join(SCRIPTS, "push-env-vars.mjs");
  // Missing, the plugin is damaged: never read as "this harness does not deliver" (beta 3.5.0).
  const damaged = missingScript(helper);
  if (damaged) throw new Error(damaged);
  return /"--stdin"/.test(readFileSync(helper, "utf8"));
})();

/** The database of one project: its module, configured.
 *  `module`, `options`, `source`, `credential`, `fetchImpl`: recettes only, in-process. */
export async function openDb({ projectDir = process.cwd(), module, options, source, credential, mintingCredential, fetchImpl, eager = false, ownAccount = false, scope } = {}) {
  const dir = resolvePath(projectDir);
  // `ownAccount`: the key of the person's OWN account, for the one gesture rule 7 names (a database
  // the person brings, asked to be handed over), where this harness says where that key is: in an
  // instance of the module of its own, seen through that gesture's verbs (stack/own-account.mjs).
  if (ownAccount && typeof harnessCredentials.ownAccountCredential !== "function") {
    throw new ProviderError(EXIT.ERROR, "This harness makes no gesture with the key of a person's own account at the database provider (an organisation's collaborator does, for /transfer-project). Nothing was done.");
  }
  if (scope !== undefined && !ownAccount) {
    throw new ProviderError(EXIT.ERROR, "A part of the account is chosen for one opening only with a person's own key: the organisation's is recorded (db.mjs scope --set). Nothing was done.");
  }
  const resolved = module
    ? { provider: module.meta.provider, source: source ?? "injected", options: options ?? {}, module }
    : await loadModule("db", { projectDir: dir, ...(ownAccount ? { instance: OWN_ACCOUNT_INSTANCE } : {}) });
  const mod = resolved.module;
  // A preset may keep its account under an item of its own; a module without any provider API
  // (a database reached by its connection alone) declares no credential at all.
  const secret = typeof mod.secretFor === "function" ? mod.secretFor(resolved.options ?? {}) : mod.meta.secret;
  let read = credential ?? (!secret ? () => null : ownAccount ? harnessCredentials.ownAccountCredential(secret) : managementCredential(secret, { projectDir: dir }));
  if (scope !== undefined) read = withScope(resolved, read, scope);
  // `eager`: read the credential NOW rather than when a verb first needs it. Reading the vault
  // is synchronous and slow (seconds a field), and a synchronous read stops the whole process:
  // the timers of the requests already in flight keep running and expire during it. A script
  // that runs several services in parallel therefore opens with `eager`, before anything has
  // left (seen on 20/09/2026: four services out of six came out "too slow"). A closed vault or
  // a missing key then throws HERE, with its code, before any request.
  if (eager) read();
  // A second key a module asks for ONE gesture (meta.mintingSecret: the keys bounded to one project,
  // where the provider lets only a person's key make them). Read where the management key is, and
  // only when that gesture is made: a key that is not filed is an answer the module knows. Never
  // with a person's own account (that gesture is the organisation's), nor under an injected
  // credential unless the recette gives one.
  const minting = mintingCredential ?? (credential || ownAccount || !mod.meta.mintingSecret ? null : managementCredential(mod.meta.mintingSecret, { projectDir: dir }));
  mod.configure({
    credential: read,
    mintingCredential: minting,
    options: resolved.options ?? {},
    source: resolved.source,
    fetchImpl,
  });
  const seen = ownAccount ? restrictTo(mod, OWN_ACCOUNT_VERBS.db, { label: mod.meta.displayName }) : mod;
  return { provider: resolved.provider, displayName: mod.meta.displayName, source: resolved.source, module: seen, projectDir: dir, fetchImpl, secret, ownAccount };
}

/** A part of the account chosen for ONE opening with a person's own key (nothing is ever recorded
 *  for that account): put where the module reads the recorded one, next to the key
 *  (meta.scope.field), checked against its pattern. */
function withScope(resolved, read, id) {
  const decl = resolved.module.meta.scope;
  if (!decl?.field) throw unsupported(resolved.provider, "scope", resolved.module.meta.unsupported?.scope ?? null);
  if (!id || (decl.pattern && !new RegExp(decl.pattern).test(id))) {
    throw new ProviderError(EXIT.ERROR, `Refused: "${id ?? ""}" is not the identifier of ${decl.what ?? "a part of the account"} at ${resolved.module.meta.displayName}.`);
  }
  return () => {
    const value = read();
    if (!value || typeof value !== "object") throw new ProviderError(EXIT.ERROR, `${resolved.module.meta.displayName} keeps no part of the account next to its key: none can be chosen here.`);
    return { ...value, [decl.field]: id };
  };
}

/** A verb the contract makes optional: implemented, or refused with its procedure (6). */
function optional(db, verb) {
  const fn = db.module[verb];
  if (typeof fn === "function") return fn;
  throw unsupported(db.provider, verb, db.module.meta.unsupported?.[verb] ?? null);
}

/** The database a READ is about: by its exact name, or by its identifier when the caller holds
 *  one. "Absent" is said only after the list was read (rule 5), and a list that may be partial
 *  says so. */
async function databaseOf(db, project, id) {
  if (!id) return db.module.findDatabase(project);
  const { databases, partial } = await db.module.listDatabases();
  const hit = databases.find((d) => d.id === id);
  if (hit) return hit;
  throw new ProviderError(EXIT.NOT_FOUND, `No database with the identifier "${id}" at ${db.displayName}${partial ? ", in the part of the account that was read (several could be read, none was named: another one may hold it)" : ""}.`);
}

// ── the project's manifest ──────────────────────────────────────────────────
/** The databases the project's manifest declares. `state`: read, absent, unreadable. */
export function manifestDatabases(db, file = manifestExistant(db.projectDir)) {
  if (!file || file === "none") return { state: "absent", databases: [] };
  let m;
  try {
    m = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { state: "unreadable", databases: [], file };
  }
  const own = db.module.meta.manifest ?? {};
  const kinds = new Set(["db-database", ...(own.kinds ?? [])]);
  const databases = (m.resources || [])
    .filter((r) => kinds.has(r.kind) && (r.kind !== "db-database" || !r.provider || r.provider === db.provider))
    .map((r) => ({
      id: r.id ?? null,
      name: r.name ?? null,
      host: r.host ?? r.fields?.host ?? null,
      // null = the manifest never said: "unknown", never assumed (rule 1).
      residency: r.kind === "db-database" ? r.residency ?? null : own.residencyOf?.(r) ?? null,
    }));
  return { state: "read", databases, file };
}

/** The database's entry in a project's manifest (`manifest.mjs add`, which refuses a secret),
 *  written in `db.projectDir`. Exported for the administrator, who has no clone of the project
 *  and records it in a copy of the repository's manifest (provision-project.mjs record-database). */
export function recordInManifest(db, database) {
  const rec = db.module.meta.manifest?.record?.(database) ?? {
    kind: "db-database",
    id: database.id,
    name: database.name,
    fields: { provider: db.provider, ...(database.host ? { host: database.host } : {}), ...(database.residency ? { residency: database.residency } : {}) },
  };
  const args = [join(SCRIPTS, "manifest", "manifest.mjs"), "add", "--project-dir", db.projectDir, "--kind", rec.kind, "--name", rec.name];
  if (rec.id) args.push("--id", rec.id);
  for (const [k, v] of Object.entries(rec.fields ?? {})) args.push("--field", `${k}=${v}`);
  args.push("--added-by", "db");
  const r = spawnSync(process.execPath, args, { encoding: "utf8", windowsHide: true });
  return r.status === 0 ? "recorded" : `not recorded (${(r.stdout || r.stderr || "").trim().slice(0, 200)})`;
}

// ── the verbs the facade carries for every module ───────────────────────────
/** The databases of a project: what its manifest declares first, its exact name second. */
export async function inventory(db, { project, manifest = manifestDatabases(db), env = process.env } = {}) {
  const found = [];
  // No key in this harness: the provider cannot be asked, and that is SAID (`checked: false`),
  // while what the manifest recorded is still given, unconfirmed. A vault to open stays an
  // exit code: the person opens it and the same command runs again.
  let byName = null;
  let unchecked = null;
  try {
    byName = await db.module.findDatabase(project);
  } catch (e) {
    // No key in this harness, or no provider API at all (a database reached by its connection
    // alone): the provider cannot be asked, and that is said the same way.
    if (e.code === EXIT.NOT_CONFIGURED || e.code === EXIT.UNSUPPORTED) unchecked = String(e.message);
    else if (e.code !== EXIT.NOT_FOUND) throw e;
  }
  // The database the project's OWN connection points at: the one fact that does not depend
  // on how anything was named. Only the host goes to the module (rule 2), and a search that
  // could not run SAYS so (rule 5): `connection.reason`, never "no database".
  const own = resolveConnection({ projectDir: db.projectDir, env });
  const adoption = own && !unchecked ? await adoptionOf(db, own.url) : null;
  const byHost = adoption?.resolved ? adoption.entry : null;
  for (const declared of manifest.databases) {
    const confirmed = (byHost?.id && byHost.id === declared.id) || (byName ? byName.id === declared.id : false);
    found.push({ ...declared, source: "manifest", confirmed });
  }
  if (byHost?.id && !found.some((d) => d.id === byHost.id)) {
    found.push({ id: byHost.id, name: byHost.name ?? null, residency: db.module.meta.manifest?.residencyOf?.(byHost) ?? null, source: "connection", confirmed: true });
  }
  if (byName && !found.some((d) => d.id === byName.id)) found.push({ ...byName, source: "name", confirmed: !byHost });
  const why = unchecked ?? adoption?.reason ?? null;
  const connection = !own ? { found: false } : { found: true, host: adoption?.host ?? hostOf(own.url), ours: adoption?.ours ?? null, resolved: adoption?.resolved === true, ...(why ? { reason: why } : {}) };
  return { project, manifest: manifest.state, checked: !unchecked, ...(unchecked ? { reason: unchecked } : {}), connection, databases: found };
}

/** Find or create, where it was asked, and record it with its residency. A provider that shows
 *  the connection once, at creation, hands it here: it is returned IN-PROCESS (`connection`, a
 *  secret, rule 2) to the script that asked, which writes it and prints nothing of it. */
export async function create(db, project, { residency, record = true } = {}) {
  const wanted = residency ?? db.module.residencies().find((r) => r.default)?.id;
  const { created, database, connection } = await db.module.createDatabase(project, { residency: wanted });
  const known = db.module.residencies().find((r) => r.id === database.residency) ?? null;
  return {
    ...(connection ? { connection } : {}),
    created,
    database,
    // An existing database whose residency the provider does not say is "unknown", and one
    // that lives elsewhere than asked is SAID: the privacy policy is written from this.
    residencyOk: database.residency === wanted,
    euResident: known ? known.eu === true : null,
    manifest: record ? recordInManifest(db, database) : "not asked",
  };
}

/** The connection URL of a project's database, for a script that uses it IN-PROCESS and
 *  returns nothing of it (rule 2). */
export async function connectionOf(db, project, { copy, pooled = true } = {}) {
  const database = await db.module.findDatabase(project);
  return { database, url: await db.module.connection(database, { copy, pooled }) };
}

/** The connections a script works with right after `create` (setup-db.mjs), IN-PROCESS only (rule
 *  2): the one the provider showed at creation, or one asked now, and its direct form for a schema
 *  push. A database that EXISTED, at a provider whose new connection replaces the one in service
 *  (`meta.connectionReplaces`), is never asked for one here: the site online would lose its
 *  database at once and keep the dead password until its next deployment (revue finale, 2.1).
 *  Refused before anything is asked of the provider, code 1 with `reason: "connection-in-service"`.
 *  @returns {Promise<{pooled: string, direct: string}>} */
export async function connectionsAfterCreate(db, made) {
  const mod = db.module;
  if (!made.connection && !made.created && mod.meta.connectionReplaces) {
    throw new ProviderError(
      EXIT.ERROR,
      `"${made.database?.name}" already exists at ${db.displayName}, where a new connection replaces the one in service at once: the site online would lose its database until its next deployment. Nothing was issued. The connection in service is read at the site's hosting (the _pull-env-vars skill), never issued again; a new one is issued on purpose with \`db.mjs deliver ${made.database?.name}\`, which writes it everywhere, the site redeployed right after.`,
      { reason: "connection-in-service" },
    );
  }
  const pooled = made.connection ?? (await mod.connection(made.database, { pooled: true }));
  // One credential for both where the provider showed it once or issues one per request: the module
  // says the direct form of a pooled connection, when it serves one (a pooler's session mode).
  const direct = made.connection || mod.meta.issuesConnections ? (typeof mod.directOf === "function" ? mod.directOf(pooled) : pooled) : await mod.connection(made.database, { pooled: false });
  return { pooled, direct };
}

/** What the site online needs once a connection was written (deliver, renew-password): a deployment
 *  keeps the connection it was built with until the next one (revue finale, 2.1 and 2.M1). "now": the
 *  one it holds died with this call (a renewal, or a provider with one password per database), so the
 *  site has no database until it is redeployed; "needed": a new connection stands next to the one in
 *  service, or the same one was written again where it may have been missing. */
export function redeployAfter(db, { renewed = false } = {}) {
  const cut = renewed || db.module.meta.connectionReplaces === true;
  return {
    redeploy: cut ? "now" : "needed",
    redeployNote: cut
      ? `The connection the site online was deployed with died at once (${renewed ? "a renewed password" : `${db.displayName} keeps one password per database`}): the site has no database until its next deployment. Redeploy it now.`
      : "The site online keeps the connection it was deployed with until its next deployment: redeploy it so that it takes this one.",
  };
}

/** In an organisation a connection is filed in the project's space of the vault and posted to the
 *  repository by the administrator's own script, never written by this command. Said BEFORE
 *  anything is asked of the provider: a connection issued and then refused would be lost, and
 *  where a new one replaces the one in service (one password per database), or where renewing
 *  retires every other key, production would lose its database for a refusal. */
export function refuseDeliveryHere(verb) {
  if (DELIVERS_LOCALLY) return;
  throw new ProviderError(
    EXIT.UNSUPPORTED,
    "This harness does not write a connection into a project's local files: in an organisation it is issued, filed and posted by the administrator's provisioning script (provision-project.mjs deliver-database-url), and a collaborator receives theirs at /install-project. Nothing was issued, nothing was changed.",
    { verb },
  );
}

/** Writes DATABASE_URL where the project reads it: its .env first, its hosting next, through
 *  the harness's own helper, on its standard input. */
export function deliverUrl(db, url, { targets } = {}) {
  const helper = join(SCRIPTS, "push-env-vars.mjs");
  // Asked again here, for a caller that did not ask first (refuseDeliveryHere).
  refuseDeliveryHere("deliver");
  const args = [helper, "--stdin", ...(targets ? [`--target=${targets}`] : [])];
  const r = spawnSync(process.execPath, args, { cwd: db.projectDir, input: `${ENV.url}=${url}\n`, encoding: "utf8", windowsHide: true });
  if (r.status !== 0) {
    const detail = String(r.stderr || "").split("\n").filter(Boolean).slice(-2).join(" | ").replaceAll(url, "[connection]").slice(0, 300);
    throw new ProviderError(EXIT.ERROR, `The connection was read but could not be written everywhere (${detail || `exit ${r.status}`}). The helper writes .env first: check it, never print the value.`);
  }
  return { host: hostOf(url), written: ENV.url };
}

/** The project's own DATABASE_URL reaches its database. Only the host is ever shown. */
export async function check(db, { env = process.env } = {}) {
  const found = resolveConnection({ projectDir: db.projectDir, env });
  if (!found) return { ok: null, reason: `No ${ENV.url} in the environment nor in the project's .env files.` };
  const host = hostOf(found.url);
  try {
    const ex = db.module.executor(found.url, { projectDir: db.projectDir, fetchImpl: db.fetchImpl });
    await ex.query("SELECT 1 AS ok");
    await ex.close();
    return { ok: true, host, source: found.source === "environment" ? "environment" : "project file" };
  } catch (e) {
    return { ok: false, host, reason: String(e.message).replaceAll(found.url, "[connection]").slice(0, 300) };
  }
}

/** Records WHICH part of the account is read, next to the credential, where this harness
 *  keeps it. An identifier is not a secret, so no window opens; but one the account does
 *  not show is refused: a typo would silently point every later command at nothing. */
export async function setScope(db, id, { record = recordSetting } = {}) {
  const decl = db.module.meta.scope;
  if (!decl?.field) throw unsupported(db.provider, "scope --set", db.module.meta.unsupported?.scope ?? null);
  if (!id || (decl.pattern && !new RegExp(decl.pattern).test(id))) {
    throw new ProviderError(EXIT.ERROR, `Refused: "${id ?? ""}" is not the identifier of ${decl.what ?? "a part of the account"} at ${db.displayName}.`);
  }
  const seen = await optional(db, "scope")();
  if (seen.candidates?.length && !seen.candidates.some((c) => c.id === id)) {
    throw new ProviderError(EXIT.ERROR, `Refused: this account does not show "${id}". It shows: ${seen.candidates.map((c) => `${c.name} (${c.id})`).join(", ")}.`);
  }
  return { recorded: true, state: record(db.module.meta.secret, decl.field, id, { service: db.displayName }), id };
}

/** A database a person brings into an organisation, asked to be handed over (contract:
 *  requestTransfer): found by its exact name on the account this facade was opened with ("absent"
 *  only after a lookup that ran, rule 5). The request goes back to the CALLER, in the same
 *  process: until it expires, its identifier is the right to receive the database, and the caller
 *  files it where the receiving side reads it, never printed. */
export async function requestTransfer(db, project, { ttlSeconds } = {}) {
  const verb = optional(db, "requestTransfer");
  const database = await db.module.findDatabase(project);
  const asked = await verb(database, ttlSeconds === undefined ? {} : { ttlSeconds });
  return { database, requestId: asked.requestId, expiresAt: asked.expiresAt ?? null };
}

/** The organisation receives a database a person handed over (contract: acceptTransfer), into the
 *  part of the account it settled (scope(): settled, with its identifier): never a guess among
 *  several, an unsettled part is refused before anything is accepted. Read back by the module; the
 *  answer says whether the database lives in the EU (rule 1: said, never assumed). */
export async function acceptTransfer(db, { databaseId, requestId } = {}) {
  const verb = optional(db, "acceptTransfer");
  const part = await optional(db, "scope")();
  if (!part?.settled || !part.id) {
    throw new ProviderError(EXIT.ERROR, `The part of the account that receives the database is not settled (${part?.note ?? "unknown"}): choose it once (db.mjs scope, then scope --set <id>). Nothing was accepted.`);
  }
  const done = await verb({ databaseId, requestId, scope: part.id });
  const known = db.module.residencies().find((r) => r.id === done.database?.residency) ?? null;
  return { ...done, scope: part.id, euResident: known ? known.eu === true : null };
}

/** Adopting a project that already has a database: the manifest entry of the database its
 *  connection belongs to. Only the HOST goes to the module, nothing of the URL is kept.
 *    ours      the module says this host is its provider's (null: it cannot say)
 *    resolved  the database that answers on it was found: `entry` carries its residency
 *    reason    why it was not: no key in this harness, the provider in error. NEVER read as
 *              "no database": the host alone is then recorded, which is still an identifier.
 *  A host that is not this provider's gets no entry at all: another provider's database is
 *  not recorded under this one's name. */
export async function adoptionOf(db, url) {
  const host = hostOf(url);
  if (!host) return null;
  const mod = db.module;
  const ours = typeof mod.ownsHost === "function" ? mod.ownsHost(host) === true : null;
  if (ours === false) return { resolved: false, ours, host, entry: null, reason: null };
  const kind = mod.meta.manifest?.kinds?.[0] ?? "db-database";
  const hostOnly = { kind, fields: { ...(kind === "db-database" ? { provider: db.provider } : {}), host } };
  let database = null;
  let reason = null;
  try {
    // The user name goes with the host (never the password): a provider whose host is shared
    // between databases (a pooler) tells them apart by it.
    database = typeof mod.findDatabaseByHost === "function" ? await mod.findDatabaseByHost(host, { user: userOf(url) }) : null;
  } catch (e) {
    reason = String(e?.message || e).replaceAll(url, "[connection]").slice(0, 300);
  }
  if (!database) return { resolved: false, ours, host, entry: ours ? hostOnly : null, reason };
  const entry = mod.meta.manifest?.record?.({ ...database, host }) ?? {
    kind: "db-database",
    id: database.id,
    name: database.name,
    fields: { provider: db.provider, host, ...(database.residency ? { residency: database.residency } : {}) },
  };
  return { resolved: true, ours: true, host, entry, reason: null };
}

/** What a skill needs to set this provider up WITHOUT naming it: the module's setup sheet, and
 *  the arguments of the vault's window for the credential the module declares (a field the
 *  module marks optional is an identifier the facade records by itself: `scope --set`). */
export function requirementsOf(db) {
  const meta = db.module.meta;
  const base = typeof db.module.requirements === "function" ? db.module.requirements() : { clis: [], secrets: [] };
  const secret = db.secret === undefined ? meta.secret ?? null : db.secret;
  const optionalKeys = new Set(secret?.optional ?? []);
  const fields = secret?.fields ? Object.entries(secret.fields).filter(([k]) => !optionalKeys.has(k)).map(([, f]) => f) : secret?.field ? [secret.field] : [];
  return {
    clis: base.clis ?? [],
    freeTier: meta.freeTier ?? null,
    setup: sheetOf("db", db.provider),
    credential: secret ? { label: secret.label, keptIn: KEPT_IN, item: secret.item, fields } : null,
    // A second key the module asks for one gesture alone (meta.mintingSecret), or null: what it
    // serves, the sheet that says how to make it, and the arguments of the vault's window. Optional:
    // a skill offers it, never requires it.
    mintingCredential: meta.mintingSecret && KEPT_IN === "vault"
      ? {
          label: meta.mintingSecret.label,
          serves: meta.mintingSecret.serves ?? null,
          keptIn: KEPT_IN,
          item: meta.mintingSecret.item,
          fields: [meta.mintingSecret.field],
          procedure: meta.mintingSecret.procedure ?? null,
          vaultWindow: ["--name", meta.mintingSecret.item, "--service", db.displayName, "--fields", `${meta.mintingSecret.field}:secret`],
        }
      : null,
    // Whether archiving frees the database's name (meta.archiveFreesName, amendment of 22/10/2026
    // of the contract): read by a skill BEFORE it replaces a database (/add-db, choice 2); null
    // when the module does not say, which a skill reads as "keeps it".
    archiveFreesName: typeof meta.archiveFreesName === "boolean" ? meta.archiveFreesName : null,
    // node scripts/vault/launch.mjs add <these>: the values are typed in the window, never here.
    vaultWindow: secret && KEPT_IN === "vault" ? ["--name", secret.item, "--service", db.displayName, "--fields", fields.map((f) => `${f}:secret`).join(",")] : null,
    // Every field of that vault item, as secret-pipe.mjs --fields takes them: the window's, then
    // the identifiers the facade records next to the key (scope --set). What files the item in
    // the organisation's vault without losing a field (/start-hypervibe-code 8.b, decision 14 of the pass
    // before lot 9).
    itemFields: secret && KEPT_IN === "vault" ? [...fields.map((f) => `${f}:secret`), ...Object.entries(secret.fields ?? {}).filter(([k]) => optionalKeys.has(k)).map(([, f]) => `${f}:text`)].join(",") : null,
  };
}

/**
 * The project's code wired onto its database's provider (revue finale, 2.2), from what the module
 * says (`driver()`), with no key at all: what setup-db does after creating a database, and what a
 * collaborator's /add-db does on the database the administrator made. Three things, in this order:
 *   - the client file the module ships (`clientFile`), as `index.ts` in `clientDir` (default:
 *     `src/server/db` of the project, whose index.ts must exist: T3 may have moved it);
 *   - the files that client imports, beside it (`supportFiles`: a provider's own certificate
 *     authority, say). A client written without them does not compile;
 *   - the schema tool's credentials, when the module says they must go through those files
 *     (`schemaTool`): `config` (default: the project's drizzle.config.ts) rewritten by
 *     schema-tool.mjs, its import pointed at where the support file was written. Only the T3 shape
 *     is rewritten; anything else is left as it is, and said in `left`: a schema push would refuse
 *     the server's certificate until it is done.
 * Nothing of a connection is read. A client folder that does not exist is refused (4) before
 * anything is written.
 * @returns {{client: string, support: string[], config: {path: string, changed: boolean, reason: string|null}|null, left: string[], packages: string[], devPackages: string[], orm: string, notes: string[]}}
 */
export function wireClient(db, { clientDir, config } = {}) {
  const driver = db.module.driver();
  const dir = resolvePath(clientDir ?? join(db.projectDir, "src", "server", "db"));
  const index = join(dir, "index.ts");
  if (!existsSync(dir) || (!clientDir && !existsSync(index))) {
    throw new ProviderError(EXIT.NOT_FOUND, `${clientDir ? dir : index} not found (T3 may have moved the database client): pass --client-dir <the folder that holds it>. Nothing was written.`);
  }
  // From the harness's root for a module it ships; one of the person's own gives a whole path.
  const shipped = (file) => readFileSync(resolvePath(SCRIPTS, "..", file), "utf8");
  writeFileSync(index, shipped(driver.clientFile));
  const support = [];
  for (const rel of driver.supportFiles ?? []) {
    const to = join(dir, basename(rel));
    writeFileSync(to, shipped(rel));
    support.push(to);
  }
  const left = [];
  let wired = null;
  if (driver.schemaTool) {
    const path = resolvePath(config ?? join(db.projectDir, "drizzle.config.ts"));
    // The import names the support file by its path from the schema tool's own file: the module
    // writes it for the T3 layout, and a client written elsewhere (a monorepo's package) moves it.
    const tool = { ...driver.schemaTool };
    const named = /from\s+"([^"]+)"/.exec(tool.importLine)?.[1];
    const target = named ? support.find((f) => basename(f).replace(/\.ts$/, "") === basename(named)) : null;
    if (target) {
      const rel = relative(dirname(path), target.replace(/\.ts$/, "")).replace(/\\/g, "/");
      tool.importLine = tool.importLine.replace(/from\s+"[^"]+"/, `from "${rel.startsWith(".") ? rel : `./${rel}`}"`);
    }
    const before = existsSync(path) ? readFileSync(path, "utf8") : null;
    const w = wireSchemaTool(before, tool);
    if (w.changed) writeFileSync(path, w.after);
    wired = { path, changed: w.changed, reason: w.reason };
    if (w.reason) left.push(`${path}: ${w.reason}, so it was left as it is. Its credentials must come from ${tool.credentials} (${tool.importLine}), or a schema push refuses the server's certificate.`);
  }
  return { client: index, support, config: wired, left, packages: driver.packages ?? [], devPackages: driver.devPackages ?? [], orm: driver.orm, notes: driver.notes ?? [] };
}

const firstOf = (positional) => {
  if (!positional[0]) throw new ProviderError(EXIT.ERROR, "A provider name is expected.");
  return positional[0];
};

const sameName = (what, confirm, name) => {
  if (confirm !== name) throw new ProviderError(EXIT.ERROR, `Refused: ${what} "${name}" needs its exact name repeated (--confirm ${name}).`);
};

// ── CLI ─────────────────────────────────────────────────────────────────────
/** What a recette hands the export (export.mjs): the project's forge and storage, opened already,
 *  the exports' key, and the network the key's check goes through. */
function exportInject(inject) {
  return Object.fromEntries(["forge", "storage", "exportKey", "fetchImpl"].filter((k) => inject[`export_${k}`] !== undefined).map((k) => [k, inject[`export_${k}`]]));
}

/** What a recette hands the restoration (restore-export.mjs): the project's storage, the
 *  project's schema tool, the environment its connection is read from, the minute, and where a
 *  new database's connection is kept (never an organisation's vault from a recette). */
function restoreInject(inject) {
  return {
    ...(inject.export_storage !== undefined ? { storage: inject.export_storage } : {}),
    ...Object.fromEntries(["schemaTool", "env", "now", "keeper"].filter((k) => inject[`restore_${k}`] !== undefined).map((k) => [k, inject[`restore_${k}`]])),
  };
}

function parse(argv) {
  const [cmd, ...rest] = argv;
  const flags = {};
  const positional = [];
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const key = a.slice(2);
    if (["direct", "apply", "old-keys", "own-account", "dry-run", "rotate-key", "replace-customised", "no-run", "into-project"].includes(key)) flags[key] = true;
    else {
      flags[key] = rest[i + 1];
      i += 1;
    }
  }
  return { cmd, flags, positional };
}

async function shippedProviders() {
  const out = [];
  for (const { dir, own, module: mod } of await everyModule("db")) {
    out.push({ provider: mod.meta.provider, displayName: mod.meta.displayName, freeTier: mod.meta.freeTier ?? null, presets: mod.meta.presets ?? [], setup: sheetIn(dir), ...(own ? { own } : {}) });
  }
  return out;
}

/** The packages of OTHER database modules' drivers that the project's package.json still lists and
 *  that no file of its src/ imports: what a change of provider and back leaves behind (
 *  26/11/2026). Said, never removed: a package may be imported where this does not look. */
async function formerDrivers(db) {
  const pkgFile = join(db.projectDir, "package.json");
  if (!existsSync(pkgFile)) return [];
  let deps;
  try {
    const pkg = JSON.parse(readFileSync(pkgFile, "utf8"));
    deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  } catch {
    return [];
  }
  const own = new Set([...(db.module.driver().packages ?? []), ...(db.module.driver().devPackages ?? [])]);
  const others = new Set();
  for (const { module: mod } of await everyModule("db")) {
    try {
      for (const pkg of mod.driver?.().packages ?? []) if (!own.has(pkg)) others.add(pkg);
    } catch {
      // a module that cannot say its driver without being configured: passed over
    }
  }
  const candidates = [...others].filter((pkg) => deps[pkg] !== undefined);
  if (!candidates.length) return [];
  const sources = [];
  const walk = (d) => {
    for (const entry of existsSync(d) ? readdirSync(d, { withFileTypes: true }) : []) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const full = join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(m?[jt]sx?)$/.test(entry.name)) sources.push(readFileSync(full, "utf8"));
    }
  };
  walk(join(db.projectDir, "src"));
  const imported = (pkg) => sources.some((s) => s.includes(`"${pkg}"`) || s.includes(`'${pkg}'`) || s.includes(`"${pkg}/`) || s.includes(`'${pkg}/`));
  return candidates.filter((pkg) => !imported(pkg));
}

/** `use <provider> [--preset <p>]`: the project's choice, merged into its stack manifest. */
async function useProvider(provider, flags) {
  const dir = resolvePath(flags["project-dir"] ?? process.cwd());
  const shipped = await shippedProviders();
  const target = shipped.find((p) => p.provider === provider);
  if (!target) await refuseOwn("db", provider);
  if (!target) throw new ProviderError(EXIT.NOT_CONFIGURED, `No database module named "${provider}" (shipped: ${shipped.map((p) => p.provider).join(", ")}).`);
  if (flags.preset && !target.presets.includes(flags.preset)) throw new ProviderError(EXIT.ERROR, `Unknown preset "${flags.preset}" for "${provider}" (${target.presets.join(", ") || "none"}).`);
  const file = projectStackFile(dir);
  let manifest = {};
  if (existsSync(file)) {
    try {
      manifest = JSON.parse(readFileSync(file, "utf8"));
      if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("not a JSON object");
    } catch (e) {
      throw new ProviderError(EXIT.ERROR, `Unreadable stack manifest: ${file} (${e.message}). Fix or remove it, then choose again.`);
    }
  }
  manifest.db = flags.preset ? { provider, preset: flags.preset } : provider;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return { db: manifest.db, file };
}

/** The day the connection in service stops working by itself, or null. A module without the
 *  verb has nothing to say. Never a failure of its caller: a date that cannot be read (a
 *  connection the harness does not manage) is said unknown, `expires: null`. */
export async function expiryOf(db, database) {
  if (typeof db.module.connectionExpiry !== "function") return { expiresAt: null, expires: false };
  try {
    const { expiresAt, keys, note } = await db.module.connectionExpiry(database);
    return { expiresAt: expiresAt ?? null, expires: Boolean(expiresAt), keys, ...(note ? { note } : {}) };
  } catch (e) {
    return { expiresAt: null, expires: null, reason: String(e?.message ?? e).slice(0, 200) };
  }
}

// ── the backup a module brings to the clock ─────────────────────────────────
/** What a clock must be told of a project's database to run its backup job, and what that job
 *  is kept with. A module that makes the job's key itself says the target (its backupAccess, at
 *  blank: nothing is made); one whose job reads the account's own key has the database's
 *  identifier for a target, and nothing else. A provider the clock takes no backup of answers
 *  for itself (6, with what it keeps). No secret ever leaves here. `id`: THAT database, by its
 *  identifier, when the caller holds it (it may not bear the project's name). */
export async function backupTargetOf(db, project, { id } = {}) {
  optional(db, "backupJob");
  const database = await databaseOf(db, project, id);
  if (typeof db.module.backupAccess !== "function") return { database: database.name, issued: false, target: { databaseId: database.id } };
  const { values: _values, takeBack: _takeBack, ...seen } = await db.module.backupAccess(database, { inspect: true });
  return { database: database.name, issued: true, ...seen };
}

/** The key a project's backup job works with, made or found (the module's backupAccess), for the
 *  clock that registers the job, IN-PROCESS: the answer carries a secret (rule 2), it is never
 *  printed, and `takeBack()` undoes what the call made when the clock cannot file it. `id`: the
 *  database the job backs up, by the identifier its target names: the key is made for THAT one. */
export async function backupAccessOf(db, project, { id, ...opts } = {}) {
  const make = optional(db, "backupAccess");
  return make(await databaseOf(db, project, id), opts);
}

/** The backup's key removed (all its keys, or the older ones after a rotation). A database that
 *  is no longer at its provider (destroyed, or deleted there by hand) leaves nothing to find it
 *  by: what was made for its backup is then found by the project's name alone, and still removed. */
export async function removeBackupAccessOf(db, project, { id, ...opts } = {}) {
  const remove = optional(db, "removeBackupAccess");
  let database;
  try {
    database = await databaseOf(db, project, id);
  } catch (e) {
    if (e?.code !== EXIT.NOT_FOUND) throw e;
    database = { id: id ?? null, name: project, project };
  }
  return remove(database, opts);
}

/** A connection a provider showed once, at creation: written where `deliver` writes, or said
 *  not kept when this harness cannot write it (`deliver` or `renew-password` issues another). */
function deliverIssued(db, url) {
  if (!DELIVERS_LOCALLY) return { issued: true, written: null, host: hostOf(url), note: "Shown once by the provider and not kept here: issue another with `deliver` where the connection is filed." };
  return { issued: true, ...deliverUrl(db, url) };
}

// ── a copy of the backup put back into a NEW database ───────────────────────
/** The copies the project's backup made, newest first (the module's listBackups). A read. */
export async function backupsOf(db, project) {
  const list = optional(db, "listBackups");
  const database = await db.module.findDatabase(project);
  return { database: database.name, ...(await list(database)) };
}

/** How many tables of a restored database get their rows counted (each count is one query). */
const COUNTED_TABLES = 100;

/** The tables of a database a copy was put back into, and the rows of each, read with its own
 *  connection, in-process. A count that could not be read is null: a table is never said empty
 *  because its count failed. */
async function readRestored(db, url) {
  const ex = db.module.executor(url, { projectDir: db.projectDir, fetchImpl: db.fetchImpl });
  try {
    const listed = await ex.query("SELECT table_schema AS schema_name, table_name FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1, 2 LIMIT 501");
    const all = listed.rows.slice(0, 500);
    const quoted = (s) => `"${String(s).replace(/"/g, '""')}"`;
    const counted = [];
    for (const t of all.slice(0, COUNTED_TABLES)) {
      const table = `${t.schema_name}.${t.table_name}`;
      try {
        const n = (await ex.query(`SELECT count(*) AS n FROM ${quoted(t.schema_name)}.${quoted(t.table_name)}`)).rows[0]?.n;
        counted.push({ table, rows: n === undefined || n === null ? null : Number(n) });
      } catch {
        counted.push({ table, rows: null });
      }
    }
    return { tables: all.length, ...(listed.rows.length > all.length ? { moreTables: true } : {}), counted, ...(all.length > COUNTED_TABLES ? { notCounted: all.length - COUNTED_TABLES } : {}) };
  } finally {
    await ex.close().catch(() => {});
  }
}

/**
 * ONE copy of the project's backup put back into a NEW database, by one pass of the project's
 * clock, in this order so that nothing is made for nothing: the module must know how to put a copy
 * back, the clock must run images and be there; then the module makes the new database and what
 * the pass reads (restoreJob); the clock runs the pass and follows it to its end; a pass that did
 * not end well wrote nothing, and all that was made for it is taken back. The new database is then
 * read (its tables and their rows), and its connection written where the person's harness writes
 * one, under a name of its own (RESTORED_ENV, never DATABASE_URL, never the hosting). The project's
 * database is never written to.
 * `clock`: a clock opened in-process (clock.mjs openClock), for a recette. `now`: the minute the
 * new database is named after.
 */
export async function restoreBackup(db, project, { copy, clock, now } = {}) {
  const prepare = optional(db, "restoreJob");
  const st = clock ?? (await (await import(pathToFileURL(join(SCRIPTS, "clock", "clock.mjs")).href)).openClock({ projectDir: db.projectDir }));
  const byHand = db.module.meta.unsupported?.restoreJob ?? `${sheetOf("db", db.provider)}#restore`;
  if (typeof st.module.runImage !== "function") {
    throw new ProviderError(EXIT.UNSUPPORTED, `Putting a copy back takes one pass of a clock that runs images, and this project's clock (${st.displayName ?? st.provider}) runs none. Nothing was made: the database's sheet says how to do it by hand.`, { verb: "runImage", procedure: byHand });
  }
  const standing = await st.module.status().catch((e) => ({ state: "unknown", detail: e?.message }));
  if (standing.state !== "deployed") {
    throw new ProviderError(EXIT.NOT_CONFIGURED, `The project's clock is not there to run the pass (${standing.state ?? "unknown"}${standing.detail ? `: ${String(standing.detail).slice(0, 160)}` : ""}). Nothing was made.`, { procedure: standing.procedure ?? byHand });
  }
  // An organisation files the new database's connection in its vault: said closed BEFORE anything
  // is made, never discovered once a database was made and billed.
  if (!DELIVERS_LOCALLY && restoredConnection) restoredConnection.ready();
  const database = await db.module.findDatabase(project);
  const job = await prepare(database, { copy, ...(now ? { now } : {}) });
  const takenBack = async () => {
    const back = await job.takeBack().catch((e) => ({ left: [String(e?.message ?? e)] }));
    return back?.left?.length ? `, except: ${back.left.join("; ")}` : "";
  };
  let ran;
  try {
    ran = await st.module.runImage({ image: job.image, command: job.command, secrets: job.secrets, seconds: job.seconds, label: "restore" });
  } catch (e) {
    // The pass was never started: nothing was written in the new database.
    const left = await takenBack();
    throw new ProviderError(e?.code ?? EXIT.ERROR, `${e?.message ?? e} The pass did not start: the new database was taken back${left}.`, { ...(e?.procedure ? { procedure: e.procedure } : {}) });
  }
  const leftOnClock = ran.left?.length ? { leftOnClock: ran.left } : {};
  if (ran.ok === null) {
    // Its end was not seen in the time it was allowed: whether it wrote is not known, so nothing
    // is taken back and nothing is written here. Said, with the new database's name.
    return { restored: null, database: { name: job.database.name, id: job.database.id }, reason: `${ran.reason ?? "the pass had not ended"}: look at the new database before deciding anything (run-sql cannot reach it from here, its connection was not kept), or destroy it by its name`, ...leftOnClock };
  }
  if (ran.ok !== true) {
    const left = await takenBack();
    throw new ProviderError(EXIT.ERROR, `The copy was not put back: ${ran.reason ?? "the pass did not end well"}. Nothing was written, and the new database was taken back${left}.`);
  }
  const read = await readRestored(db, job.connection).catch((e) => ({ unread: String(e?.message ?? e).replaceAll(job.connection, "[connection]").slice(0, 200) }));
  const kept = restoredKeeper(db).keep(job);
  return {
    restored: true,
    from: { database: database.name, copy: job.copy.name, size: job.copy.size, madeBy: job.copy.madeBy },
    database: { name: job.database.name, id: job.database.id, host: job.database.host, residency: job.database.residency },
    pass: { seconds: ran.seconds ?? null },
    ...read,
    connection: kept,
    ...leftOnClock,
  };
}

/** Where the connection of a database something was put back into is kept (a copy of a backup, an
 *  export): the project's .env under RESTORED_ENV in the person's harness, the administrators'
 *  space of the vault in an organisation. `ready()`: said BEFORE anything is made, a vault to open
 *  never discovered once a database was made and billed. */
function restoredKeeper(db) {
  return {
    ready() {
      if (!DELIVERS_LOCALLY && restoredConnection) restoredConnection.ready();
    },
    keep(job) {
      return DELIVERS_LOCALLY
        ? { ...writeLocalConnection(db.projectDir, RESTORED_ENV, job.connection), readWith: "run-sql.mjs --restored" }
        : restoredConnection
          ? fileRestored(job)
          : { written: null, note: "This harness writes no connection into a project's local files: the new database stays at the provider under its name, to destroy by its name." };
    },
  };
}

/** The connection of a new database filed in the organisation's vault. The database is there and
 *  holds the copy whatever happens here: a filing that failed is said, never thrown, and never
 *  with the connection in it. */
function fileRestored(job) {
  try {
    return restoredConnection.file(job.database.name, job.connection);
  } catch (e) {
    const why = String(e?.message ?? e).replaceAll(job.connection, "[connection]").slice(0, 200);
    return { written: null, note: `${why} The new database stays at the provider under its name (${job.database.name}): destroy it by its name, then put the copy back again with the vault open.` };
  }
}

/** What kept a restored database's connection, taken out once that database is destroyed, and
 *  only when it names that very database's host: the line of the project's .env, or the item of
 *  the organisation's vault. @returns {string|false} what was taken out */
function forgetRestored(db, database) {
  if (!database?.host) return false;
  if (!DELIVERS_LOCALLY) {
    // Only a database a copy was put back into, as its module knows it: any other destruction
    // never reaches the organisation's vault.
    if (!restoredConnection || typeof db.module.isRestoredDatabase !== "function" || !db.module.isRestoredDatabase(database)) return false;
    try {
      return restoredConnection.forget(database.name);
    } catch {
      return false;
    }
  }
  const kept = resolveConnection({ projectDir: db.projectDir, env: {}, name: RESTORED_ENV });
  if (!kept || kept.source !== join(db.projectDir, ".env") || hostOf(kept.url) !== database.host) return false;
  return removeLocalConnection(db.projectDir, RESTORED_ENV) ? RESTORED_ENV : false;
}

export async function runCli(argv, inject = {}) {
  const { cmd, flags, positional } = parse(argv);
  try {
    // Choosing the database does not need a database to answer: these two come first.
    if (cmd === "providers") return { code: 0, out: { available: await shippedProviders() } };
    if (cmd === "use") return { code: 0, out: await useProvider(firstOf(positional), flags) };
    // With the key of a person's own account, only what finds the database they bring and the part
    // of the account it lives in: the gesture itself is /transfer-project's.
    const ownAccount = flags["own-account"] === true;
    if (ownAccount && !(["status", "list", "find"].includes(cmd) || (cmd === "scope" && flags.set === undefined))) {
      throw new ProviderError(EXIT.ERROR, `--own-account only reads what a person's own account holds (status, list, find, scope): "${cmd}" is never made with it. Nothing was done.`);
    }
    if (flags.scope !== undefined && !ownAccount) {
      throw new ProviderError(EXIT.ERROR, "--scope picks a part of a person's own account for one command: it goes with --own-account (the organisation's is recorded with scope --set). Nothing was done.");
    }
    // A project whose site is at another host than the stack it would resolve to: nothing is created
    // before the person said where it lives (stack/settled.mjs).
    if (!inject.module) await settledFor("db", cmd, flags["project-dir"] ?? process.cwd());
    const db = await openDb({ projectDir: flags["project-dir"] ?? process.cwd(), ...inject, ...(ownAccount ? { ownAccount: true } : {}), ...(flags.scope !== undefined ? { scope: flags.scope } : {}) });
    const mod = db.module;
    const head = { provider: db.provider, displayName: db.displayName };
    const [project, second] = positional;
    switch (cmd) {
      case "requirements":
        return { code: 0, out: { ...head, ...requirementsOf(db) } };
      case "status":
        return { code: 0, out: { ...head, source: db.source, ...(await mod.status()) } };
      case "residencies":
        return { code: 0, out: { ...head, residencies: mod.residencies() } };
      case "limits":
        return { code: 0, out: { ...head, limits: mod.limits() } };
      case "driver":
        return { code: 0, out: { ...head, driver: mod.driver() } };
      case "wire-client":
        // The project's code wired onto the module, with no key (revue finale, 2.2).
        {
          const wired = wireClient(db, { clientDir: flags["client-dir"], config: flags.config });
          const unused = await formerDrivers(db);
          return { code: 0, out: { ...head, ...wired, ...(unused.length ? { formerDrivers: unused, formerDriversNote: `Still in package.json, imported by no file of src/: the driver of another database module (${unused.join(", ")}), left by an earlier wiring. Removing it is the person's choice: pnpm remove ${unused.join(" ")}.` } : {}) } };
        }
      case "rules":
        return { code: 0, out: { ...head, rules: mod.rules() } };
      case "list":
        return { code: 0, out: { ...head, ...(await mod.listDatabases()) } };
      case "find":
        return { code: 0, out: { ...head, database: await mod.findDatabase(project) } };
      case "scope": {
        const read = optional(db, "scope");
        if (flags.set === undefined) return { code: 0, out: { ...head, ...(await read()) } };
        return { code: 0, out: { ...head, ...(await setScope(db, flags.set, { record: inject.recordSetting })) } };
      }
      case "create": {
        // The issued connection never reaches the output: written, then only its host is said.
        const { connection, ...made } = await create(db, project, { residency: flags.residency });
        const expiry = connection ? { connectionExpiresAt: (await expiryOf(db, made.database)).expiresAt } : {};
        return { code: 0, out: { ...head, ...made, ...(connection ? { connection: deliverIssued(db, connection) } : {}), ...expiry } };
      }
      case "expiry": {
        const database = await mod.findDatabase(project);
        return { code: 0, out: { ...head, database: database.name, ...(await expiryOf(db, database)) } };
      }
      case "record": {
        // Found, never created: a wrong name must not give birth to a second database.
        const database = await mod.findDatabase(project);
        const known = mod.residencies().find((r) => r.id === database.residency) ?? null;
        return { code: 0, out: { ...head, database, euResident: known ? known.eu === true : null, manifest: recordInManifest(db, database) } };
      }
      case "deliver": {
        // A copy is a sandbox: its connection reaching production would make the live site read
        // and write a copy, silently. Refused before anything is read at the provider.
        // A provider that sets a new password at each connection kills the one in service: the
        // new connection must reach EVERY place the old one was, so no narrowing.
        if (!flags.copy && flags.targets && mod.meta.connectionReplaces) {
          throw new ProviderError(EXIT.ERROR, `Refused: at ${db.displayName} a new connection replaces the one in service (one password per database). It must be written everywhere at once: run deliver without --targets.`);
        }
        if (flags.copy && !/^(preview|development)(,(preview|development))*$/.test(String(flags.targets ?? ""))) {
          throw new ProviderError(EXIT.ERROR, "Refused: the connection of a COPY is never written to production. Pass --targets preview (the hosting's previews only; the project's .env is written too, so restore the main connection afterwards with `deliver <project>`).");
        }
        refuseDeliveryHere("deliver");
        const { database, url } = await connectionOf(db, project, { copy: flags.copy, pooled: !flags.direct });
        const written = deliverUrl(db, url, { targets: flags.targets });
        // The main connection: what the site online needs to take it is said (redeployAfter), and,
        // where each delivery issues a connection next to those in service, how many are valid at
        // once, with the module's word on it when they pile up.
        const inService = flags.copy ? {} : await expiryOf(db, database);
        // Several valid at once (a project moved away and back, 26/11/2026): the
        // older ones stay valid and the reminder of their end still points at them. What to do is
        // said here, as the next step, never done by this call.
        const piled = Number.isInteger(inService.keys) && inService.keys > 1
          ? {
              connectionsInService: inService.keys,
              ...(inService.note ? { connectionsNote: inService.note } : {}),
              olderConnections: `${inService.keys - 1} older connection(s) of this database still work: the site online keeps the one it was deployed with until its next deployment. Once it reads this one, offer to retire the older ones (the person's yes first): node scripts/db/db.mjs renew-password ${project} issues one more and, at a provider with one password per connection, retires every other (the site is then redeployed again); elsewhere they go in the provider's console.${inService.expiresAt ? " Register the end of this connection on the clock again (the expiry job, with this connectionExpiresAt): it replaces the date of the older one." : ""}`,
            }
          : {};
        return { code: 0, out: { ...head, database: database.name, copy: flags.copy ?? null, ...written, ...(flags.copy ? {} : { connectionExpiresAt: inService.expiresAt, ...piled, ...redeployAfter(db) }) } };
      }
      case "renew-password": {
        // The old password dies at once: the new connection must reach every environment.
        if (flags.targets) throw new ProviderError(EXIT.ERROR, "Refused: a renewed password must reach every place the old one was (the project's .env and every environment of its hosting): run renew-password without --targets.");
        refuseDeliveryHere("renew-password");
        const database = await mod.findDatabase(project);
        const url = await mod.renewPassword(database);
        const written = deliverUrl(db, url, { targets: flags.targets });
        return { code: 0, out: { ...head, database: database.name, renewed: true, ...written, connectionExpiresAt: (await expiryOf(db, database)).expiresAt, ...redeployAfter(db, { renewed: true }) } };
      }
      case "check":
        return { code: 0, out: { ...head, ...(await check(db)) } };
      case "copies": {
        // A backup target keeps the IDENTIFIER of its database, whose name may differ from the
        // project's: a read may be asked by identifier. The gestures that change something
        // (copy, delete-copy) stay by exact name.
        // Without a name nor --id, the usage: never a search for a database named "undefined"
        // (seen on 2026-11-10).
        if (!project && !flags.id) throw new ProviderError(EXIT.ERROR, "Usage: db.mjs copies <project> | --id <database-id> (the database whose copies to list, by its exact name or its identifier).");
        const database = await databaseOf(db, project, flags.id);
        // The main copy IS the database (a module marks it `main`): said apart, never counted among
        // its copies (the list showed it as one, 10/11/2026).
        const listed = await optional(db, "listCopies")(database);
        const all = Array.isArray(listed) ? listed : [];
        const main = all.find((c) => c?.main === true) ?? null;
        return { code: 0, out: { ...head, database: { id: database.id, name: database.name }, main: main ? { name: main.name, id: main.id ?? null } : null, copies: all.filter((c) => c?.main !== true) } };
      }
      case "copy":
        return { code: 0, out: { ...head, ...(await optional(db, "createCopy")(await mod.findDatabase(project), second, { from: flags.from })) } };
      case "delete-copy":
        return { code: 0, out: { ...head, copy: second, ...(await optional(db, "deleteCopy")(await mod.findDatabase(project), second)) } };
      case "inventory":
        return { code: 0, out: { ...head, ...(await inventory(db, { project: flags.project })) } };
      case "archive": {
        sameName("archiving", flags.confirm, project);
        return { code: 0, out: { ...head, database: project, ...(await mod.archiveDatabase(await mod.findDatabase(project))) } };
      }
      case "destroy": {
        sameName("destroying", flags.confirm, project);
        const backedUp = flags["backed-up"] === "yes" ? true : flags["backed-up"] === "refused" ? "refused" : null;
        const database = await mod.findDatabase(project);
        const gone = await mod.destroyDatabase(database, { confirm: flags.confirm, backedUp });
        // A database a copy was put back into: its connection leaves the project's .env (or the
        // organisation's vault) with it.
        const forgotten = forgetRestored(db, database);
        return { code: 0, out: { ...head, database: project, ...gone, ...(forgotten ? { forgotten } : {}) } };
      }
      case "access": {
        // Creating an access returns secrets, so it is NOT a command: an administrator's
        // script calls projectAccess() in-process and files them itself.
        const { variables, takeBack, ...seen } = await optional(db, "projectAccess")(project, { inspect: true });
        return { code: 0, out: { ...head, project, ...seen } };
      }
      case "remove-access": {
        sameName("removing the access of", flags.confirm, project);
        return { code: 0, out: { ...head, project, ...(await optional(db, "removeProjectAccess")(project, { oldKeysOnly: flags["old-keys"] === true })) } };
      }
      case "backup-target":
        return { code: 0, out: { ...head, project, ...(await backupTargetOf(db, project, { id: flags.id })) } };
      case "remove-backup-access": {
        sameName("removing the backup's access of", flags.confirm, project);
        return { code: 0, out: { ...head, project, ...(await removeBackupAccessOf(db, project, { oldKeysOnly: flags["old-keys"] === true })) } };
      }
      case "restore-backup": {
        if (flags.copy === undefined) return { code: 0, out: { ...head, project, ...(await backupsOf(db, project)) } };
        return { code: 0, out: { ...head, project, ...(await restoreBackup(db, project, { copy: flags.copy, ...(inject.clock ? { clock: inject.clock } : {}) })) } };
      }
      case "export-status":
        return { code: 0, out: { ...head, project, ...(await exportStatus(db, project, exportInject(inject))) } };
      case "export-setup": {
        const r = await exportSetup(db, project, {
          dryRun: flags["dry-run"] === true,
          ...(flags.schedule !== undefined ? { schedule: flags.schedule } : {}),
          rotateKey: flags["rotate-key"] === true,
          replaceCustomised: flags["replace-customised"] === true,
          run: flags["no-run"] !== true,
          ...(flags.storage !== undefined ? { destination: { provider: String(flags.storage), options: flags["storage-preset"] !== undefined ? { preset: String(flags["storage-preset"]) } : {}, residency: flags["storage-residency"] !== undefined ? String(flags["storage-residency"]) : null } } : {}),
          ...exportInject(inject),
        });
        return { code: r.code, out: { ...head, project, ...r.out } };
      }
      case "export-run":
        return { code: 0, out: { ...head, project, ...(await exportRun(db, project, exportInject(inject))) } };
      case "restore-export": {
        if (flags.from === undefined) return { code: 0, out: { ...head, project, ...(await exportsKept(db, project, restoreInject(inject))) } };
        const r = await restoreExport(db, project, {
          from: flags.from,
          intoProject: flags["into-project"] === true,
          confirm: flags.confirm,
          dryRun: flags["dry-run"] === true,
          ...(flags.residency !== undefined ? { residency: flags.residency } : {}),
          keeper: restoredKeeper(db),
          ...restoreInject(inject),
        });
        return { code: 0, out: { ...head, project, ...r } };
      }
      case "quotas":
        return { code: 0, out: { ...head, ...(await mod.quotas()) } };
      case "subprocessor": {
        const sub = mod.subprocessor({ residency: flags.residency });
        if (!flags.apply) return { code: 0, out: { ...head, ...sub } };
        // A project marked as a private tool keeps no registry: `applied: false`, said (6.44).
        return { code: 0, out: { ...head, key: sub.key, residency: sub.residency, euResident: sub.euResident, ...applyEntry(db.projectDir, sub.entry) } };
      }
      default:
        throw new ProviderError(EXIT.ERROR, `Usage: db.mjs <providers|use|requirements|status|residencies|limits|driver|wire-client|rules|list|find|scope|create|record|deliver|renew-password|expiry|check|copies|copy|delete-copy|inventory|archive|destroy|access|remove-access|backup-target|remove-backup-access|restore-backup|export-status|export-setup|export-run|restore-export|quotas|subprocessor> ... (verbs of the contract: ${MANAGEMENT.required.length} required)`);
    }
  } catch (e) {
    // What the person and the skill need, never the stack trace, never a connection URL. `reason`: the
    // word a skill decides on (the export's "forge-not-ready", "another-project"...), never free text.
    const extra = {};
    for (const k of ["verb", "procedure", "organisation", "host", "httpStatus", "reason"]) if (e?.[k] !== undefined) extra[k] = e[k];
    const code = Number.isInteger(e?.code) && e.code > 0 ? e.code : EXIT.ERROR;
    return { code, out: { error: e?.message || String(e), ...extra } };
  }
}

// ─── Launched as a script, or imported ────────────────────────────────────────
// Node gives a module its real path and keeps in argv[1] the path as it was typed. Compared as
// they come, the two differ as soon as the plugin is reached through a symbolic link (macOS's
// temporary folder, a ~/.claude kept by a configuration repository): the script then did
// nothing and exited 0, "I could not" read as "nothing to report" (3.3.9).
// Both are read to their real path. The same block in every script, held by
// tests/test-entry-point.mjs.
import { realpathSync as realPathOf } from "node:fs";
import { fileURLToPath as pathOfUrl } from "node:url";
function launchedDirectly() {
  try {
    if (!process.argv[1]) return false;
    const self = realPathOf(pathOfUrl(import.meta.url));
    const launched = realPathOf(process.argv[1]);
    return process.platform === "win32" ? self.toLowerCase() === launched.toLowerCase() : self === launched;
  } catch {
    return false;
  }
}

const isMain = launchedDirectly();
if (isMain) {
  // No await at the top level: export.mjs, which this file loads, imports this file back when it
  // checks whose folder it works in. A module still waiting at its top level never finishes
  // loading, the import waited for the load and the load for the import, and Node left with
  // code 13 and nothing written: export-status, export-setup and export-run answered nothing
  // (seen on the bench, 10 December 2026). A rejection still ends the process in error.
  runCli(process.argv.slice(2)).then(({ code, out }) => {
    process.stdout.write(`${JSON.stringify(out)}\n`);
    // exitCode, not exit(): on Windows, exiting within milliseconds of an HTTPS response
    // trips a libuv assertion and the process reports 127 instead of its real code.
    process.exitCode = code;
  });
}
