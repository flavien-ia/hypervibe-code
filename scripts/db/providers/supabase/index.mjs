// index.mjs - The database module for Supabase (scripts/db/contract.mjs): the PostgreSQL
// database of a Supabase project, managed through Supabase's Management API (api.mjs),
// reached through its pooler.
//
// Supabase, as read in its API description and its documentation, and probed (23/09/2026):
//   - a database is a Supabase PROJECT (its `ref`, twenty letters), in an organisation of the
//     account; a project of the harness gets one Supabase project, named after it;
//   - ONE password per database, chosen by whoever creates or resets it, never shown back.
//     The harness draws it, writes the connection where it belongs and keeps nothing.
//     connection() and renewPassword() both set a NEW password: the one in service dies at
//     once (`meta.connectionReplaces`), so a caller asks once and writes the result
//     everywhere in the same gesture;
//   - the database is reached through the pooler (Supavisor): reachable in IPv4, a host
//     shared by the projects of a region, the user naming the project (`postgres.<ref>`).
//     Transaction mode for the app (what a serverless host opens by the hundred), session
//     mode on the same host for a schema push (directOf);
//   - the pooler's certificate is signed by Supabase's own authority (Supabase Root 2021 CA,
//     through Supabase Intermediate 2021 CA), which the machine's authorities refuse: it is
//     shipped here (ca.mjs), trusted on top of them, and a project receives it in its client
//     files (client/supabase-tls.ts);
//   - the Free plan: two ACTIVE projects across the account, 500 MB of database (read-only
//     beyond), 5 GB of egress, PAUSED after a week of low activity, no backup to restore or
//     download; no cheap copies.

import { randomBytes } from "node:crypto";
import { CAPABILITIES, EXIT, ProviderError, unsupported } from "../../../stack/contract.mjs";
import { pgExecutor, scramVerifier } from "../../pg-wire.mjs";
import { isRestoredDatabase } from "../../restored.mjs";
import { managementApi, REF } from "./api.mjs";
import { SUPABASE_ROOT_CA } from "./ca.mjs";

const SETUP = "scripts/db/providers/supabase/SETUP.md";
const PROJECT_NAME = /^[a-z0-9][a-z0-9-]{1,39}$/;
const DIRECT_HOST = /^db\.([a-z]{20})\.supabase\.co$/;
const POOLER_HOST = /^aws-\d+-[a-z]{2}-[a-z]+-\d\.pooler\.supabase\.(?:com|co)$/;
const POOLER_USER = /^postgres\.([a-z]{20})$/;
/** Transaction mode for the app, session mode for a schema push: the same host (Supabase's
 *  documentation of its pooler, 23/09/2026). */
const SESSION_PORT = 5432;

/** Where Supabase can keep a database, in the European Union (read on 23/09/2026 in the region
 *  list of its API). London and Zurich exist too, outside the Union: not offered. */
const RESIDENCIES = Object.freeze([
  { id: "eu-west-3", label: "Paris, France", eu: true, default: true },
  { id: "eu-central-1", label: "Frankfurt, Germany", eu: true },
  { id: "eu-west-1", label: "Dublin, Ireland", eu: true },
  { id: "eu-north-1", label: "Stockholm, Sweden", eu: true },
]);

/** What the Free plan allows, in ONE place (rule 6), from supabase.com/pricing and its
 *  documentation, read on 23/09/2026. */
const PLAN = Object.freeze({
  checkedOn: "2026-09-23",
  plan: "free",
  url: "https://supabase.com/pricing",
  perDatabase: { storageGB: 0.5, computeHours: null, egressGB: 5, copies: 0, backupDays: 0 },
  // Active projects across every organisation where the person is owner or admin; a paused
  // project does not count.
  perAccount: { databases: 2 },
  // It never sleeps: it is PAUSED after a week of low activity, and wakes only when restored.
  idleAfterSeconds: null,
  pauseAfterDays: 7,
  computeHoursPerAwakeHour: null,
  price: null,
  atCeiling: "read-only beyond 500 MB of database; a third active project is refused",
});

// ── configuration (set by the facade, in-process only) ─────────────────────
let ctx = { credential: null, fetchImpl: null, org: null };

export const meta = {
  capability: "db",
  provider: "supabase",
  displayName: "Supabase",
  /** What the person pays, said before a database is created. */
  freeTier: {
    summary: "per account: 2 active projects (one database each), 500 MB of database, 5 GB of outgoing traffic; a project is paused after a week of low activity, and no backup can be restored",
    url: "https://supabase.com/pricing",
    checked: "2026-09-23",
  },
  /** A personal access token of the account. The organisation is not a secret, and may be
   *  missing: it is only needed when the account belongs to several. */
  secret: {
    item: "SUPABASE",
    fields: { token: "access_token", organization: "organization_slug" },
    optional: ["organization"],
    env: { token: ["SUPABASE_ACCESS_TOKEN"], organization: ["SUPABASE_ORGANIZATION"] },
    label: "the Supabase access token",
  },
  /** connection() sets a NEW password at each call, never read back... */
  issuesConnections: true,
  /** ...and the one in service dies at once: one password per database. */
  connectionReplaces: true,
  /** The archive is a PAUSED project, under its name: a new database of that name would find it
   *  (decision 18: replacing it is destroying it after a backup). */
  archiveFreesName: false,
  manifest: {
    kinds: [],
    residencyOf: (entry) => entry?.residency ?? entry?.fields?.residency ?? null,
  },
  /** Which organisation of the account a database is created in (`db.mjs scope --set`). */
  scope: { field: "organization", pattern: "^[a-z0-9][a-z0-9-]{2,63}$", what: "an organisation" },
  unsupported: {
    listCopies: `${SETUP}#copies`,
    createCopy: `${SETUP}#copies`,
    deleteCopy: `${SETUP}#copies`,
    backupJob: `${SETUP}#backups`,
    backupAccess: `${SETUP}#backups`,
    removeBackupAccess: `${SETUP}#backups`,
    listBackups: `${SETUP}#restore`,
    restoreJob: `${SETUP}#restore`,
    projectAccess: `${SETUP}#organisation`,
    removeProjectAccess: `${SETUP}#organisation`,
    requestTransfer: `${SETUP}#transfer`,
    acceptTransfer: `${SETUP}#transfer`,
  },
  // Carried by the facade for every module, from the verbs below and the executor.
  notApplicable: ["inventory", "snapshot", "remove"],
};

/** @param {{credential?: () => ({token: string, organization?: string}|string|null), options?: object, fetchImpl?: typeof fetch}} c */
export function configure({ credential, fetchImpl } = {}) {
  // Nothing is read from the options: they come from a stack manifest, which can arrive with
  // a clone. An address written there would send the account's token wherever it says.
  ctx = { credential, fetchImpl: fetchImpl ?? fetch, org: null };
}

function keys() {
  const value = typeof ctx.credential === "function" ? ctx.credential() : ctx.credential;
  const token = typeof value === "string" ? value : value?.token;
  if (!token) throw new ProviderError(EXIT.NOT_CONFIGURED, "The Supabase access token is not readable here: nothing was checked.");
  return { token, organization: typeof value === "object" ? value?.organization ?? null : null };
}

const api = () => managementApi({ token: keys().token, fetchImpl: ctx.fetchImpl });

// ── which organisation ──────────────────────────────────────────────────────
/** Named by the person, or the only one the account has. Never a guess among several: a
 *  token of an account that belongs to other people's organisations sees them too. An
 *  undecided answer is never memoised. */
async function organisation(a = api()) {
  if (ctx.org) return ctx.org;
  const named = String(keys().organization ?? "").trim();
  if (named) return (ctx.org = { slug: named, source: "configured", orgs: [] });
  let list;
  try {
    list = await a.organizations();
  } catch (e) {
    if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED || e?.code === EXIT.NOT_CONFIGURED) throw e;
    return { slug: null, source: "unreachable", orgs: [], reason: e.message };
  }
  const orgs = (Array.isArray(list) ? list : []).map((o) => ({ id: o.slug ?? o.id, name: o.name }));
  ctx.org = orgs.length === 1 ? { slug: orgs[0].id, source: "unique", orgs } : { slug: null, source: orgs.length ? "ambiguous" : "none", orgs };
  return ctx.org;
}

/** One sentence naming what was read, and how to decide when it could not be. Shown to the
 *  person, hence in French. */
function describe(o) {
  if (o.source === "configured") return `Organisation Supabase : ${o.slug} (réglée par toi).`;
  if (o.source === "unique") return `Organisation Supabase : ${o.slug} (la seule que le jeton voit).`;
  if (o.source === "unreachable") return `Organisation Supabase indéterminée (${o.reason ?? "Supabase n'a pas répondu"}).`;
  if (o.source === "none") return "Ce compte Supabase n'a aucune organisation : en créer une dans la console Supabase d'abord.";
  const liste = o.orgs.map((x) => `${x.name} (${x.id})`).join(", ");
  return `Ce compte Supabase appartient à plusieurs organisations : ${liste}. Pour dire laquelle porte tes bases : node db.mjs scope --set <identifiant>.`;
}

const settledOrThrow = (o) => {
  if (!o.slug) throw new ProviderError(EXIT.ERROR, `Supabase : ${describe(o)}`, { procedure: `${SETUP}#organisation-choice` });
  return o.slug;
};

// ── residencies, find, list ────────────────────────────────────────────────
export function residencies() {
  return RESIDENCIES.map((r) => ({ ...r }));
}

const toDatabase = (p) => ({
  project: p.name,
  id: p.ref ?? p.id,
  name: p.name,
  // What the provider ANSWERED, or null: never a default (rule 1).
  residency: p.region || null,
  host: p.database?.host ?? (REF.test(String(p.ref ?? "")) ? `db.${p.ref}.supabase.co` : null),
});

async function projectsOf(a, slug) {
  const all = await a.projects();
  return (Array.isArray(all) ? all : []).filter((p) => !slug || p.organization_slug === slug);
}

/** Every database the token sees, in the organisation when one is settled, else in all. */
export async function listDatabases() {
  const a = api();
  const o = await organisation(a);
  const found = await projectsOf(a, o.slug);
  // Supabase lists the projects of EVERY organisation the token sees: nothing is left out
  // when no organisation is settled, so the list is complete either way.
  return { organisation: describe(o), partial: false, databases: found.map(toDatabase) };
}

export async function findDatabase(project) {
  const a = api();
  const o = await organisation(a);
  const hits = (await projectsOf(a, o.slug)).filter((p) => p.name === project);
  if (hits.length > 1) throw new ProviderError(EXIT.ERROR, `Supabase : ${hits.length} projects are named "${project}" (${hits.map((p) => `${p.ref} in ${p.organization_slug}`).join(", ")}). ${describe(o)}`);
  if (!hits.length) throw new ProviderError(EXIT.NOT_FOUND, `Supabase : no project named "${project}". ${describe(o)}`);
  return toDatabase(hits[0]);
}

// ── create ──────────────────────────────────────────────────────────────────
const newPassword = () => randomBytes(24).toString("base64url");

/** Waits for a project Supabase is still creating (or restoring). */
async function whenActive(a, ref, { tries = 90, every = 4000 } = {}) {
  for (let i = 0; i < tries; i += 1) {
    const p = await a.project(ref);
    if (p?.status === "ACTIVE_HEALTHY") return p;
    if (["INIT_FAILED", "REMOVED", "RESTORE_FAILED", "PAUSE_FAILED"].includes(p?.status)) throw new ProviderError(EXIT.ERROR, `Supabase : the project ${ref} is "${p.status}".`);
    await new Promise((resolve) => setTimeout(resolve, every));
  }
  throw new ProviderError(EXIT.ERROR, `Supabase : the project ${ref} was not ready after ${Math.round((tries * every) / 60000)} min. Look at it in the Supabase console before retrying: it is never created twice.`);
}

/** The pooler's settings for the primary database: transaction mode when offered. */
async function poolerOf(a, ref) {
  const list = await a.pooler(ref);
  const primary = (Array.isArray(list) ? list : []).filter((p) => (p.database_type ?? "PRIMARY") === "PRIMARY");
  const chosen = primary.find((p) => p.pool_mode === "transaction") ?? primary[0];
  if (!chosen?.db_host || !chosen?.db_user) throw new ProviderError(EXIT.ERROR, `Supabase : the pooler of the project ${ref} did not say its host.`);
  return chosen;
}

/** The connection, built here and returned in-process (rule 2). `sslmode=require`: the harness's
 *  client and the project's check the server with Supabase's authority. */
function urlOf(pool, password, { pooled = true } = {}) {
  const port = pooled ? pool.db_port ?? 6543 : SESSION_PORT;
  return `postgresql://${encodeURIComponent(pool.db_user)}:${encodeURIComponent(password)}@${pool.db_host}:${port}/${encodeURIComponent(pool.db_name ?? "postgres")}?sslmode=require`;
}

/** The session-mode form of a pooled connection, same credential: for a schema push. */
export function directOf(url) {
  try {
    const u = new URL(url);
    if (!POOLER_HOST.test(u.hostname)) return url;
    u.port = String(SESSION_PORT);
    return u.toString();
  } catch {
    return url;
  }
}

/** Find or create, where it was asked. At creation, the connection is returned in-process. */
export async function createDatabase(project, { residency } = {}) {
  if (!PROJECT_NAME.test(String(project ?? ""))) throw new ProviderError(EXIT.ERROR, `Invalid project name: "${project}" (2 to 40 lowercase letters, digits and dashes).`);
  const where = RESIDENCIES.find((r) => r.id === residency);
  if (!where) throw unsupported("supabase", `createDatabase in "${residency ?? "(no residency asked)"}"`, `${SETUP}#residencies`);
  const a = api();
  const slug = settledOrThrow(await organisation(a));
  const existing = (await projectsOf(a, slug)).find((p) => p.name === project);
  if (existing) return { created: false, database: toDatabase(existing) };
  const password = newPassword();
  let made;
  try {
    made = await a.createProject({ name: project, organizationSlug: slug, region: where.id, dbPass: password });
  } catch (e) {
    if (e?.httpStatus && e.httpStatus !== 401 && /limit|maximum|free project|quota/i.test(e.message)) {
      throw new ProviderError(EXIT.ERROR, `${e.message} Supabase's Free plan allows two active projects across the account: pause or delete one, or keep this project's database elsewhere (${SETUP}#free-plan).`, { procedure: `${SETUP}#free-plan` });
    }
    throw e;
  }
  if (!REF.test(String(made?.ref ?? ""))) throw new ProviderError(EXIT.ERROR, "Supabase : unexpected answer to the creation (no project reference).");
  if (made.region && made.region !== where.id) {
    throw new ProviderError(EXIT.ERROR, `Supabase created "${project}" in ${made.region} although ${where.id} was asked. Nothing else was done: tell the person, the project's privacy policy promises where the data lives.`);
  }
  const ready = await whenActive(a, made.ref);
  return { created: true, database: toDatabase(ready), connection: urlOf(await poolerOf(a, made.ref), password) };
}

// ── connection ──────────────────────────────────────────────────────────────
/** A connection to the database: a NEW password, which replaces the one in service at once
 *  (`meta.connectionReplaces`). The caller writes it everywhere in the same gesture. */
export async function connection(database, { copy, pooled = true } = {}) {
  if (copy) throw unsupported("supabase", "connection of a copy", `${SETUP}#copies`);
  const a = api();
  const ref = refOf(database);
  const password = newPassword();
  await a.setPassword(ref, password);
  return urlOf(await poolerOf(a, ref), password, { pooled });
}

/** The same gesture as connection(), under its own name: one password per database. */
export async function renewPassword(database) {
  return connection(database, { pooled: true });
}

/** A password here lives until it is renewed. */
export async function connectionExpiry() {
  return { expiresAt: null, keys: null };
}

// ── the repository's weekly export: a role that can only read (lot 7, step 6c) ──
// The Free plan keeps nothing that can be restored: the project's repository exports the database
// every week (scripts/db/export.mjs), with a role of its own, made here through the platform's SQL
// endpoint. LOGIN, its transactions read-only by default, the right to see the schema `public` and
// to read its tables, those of today and those the site will create (the default privileges of
// `postgres`, the role the site creates its tables with). Its password is drawn here and handed
// over once: the statement carries only what PostgreSQL keeps of it (its SCRAM verifier), never the
// password, which a log of the database's statements could otherwise keep. It is reached through
// the pooler in session mode, as `<role>.<ref>`, with Supabase's authority. A role in place is
// never read again (`existing`); `rotate` makes another one next to it (`hv_export_2`...), and
// removeExportAccess({oldKeysOnly}) drops the older ones once the new one is filed.
const EXPORT_ROLE = "hv_export";
const EXPORT_ROLES = /^hv_export(?:_([0-9]+))?$/;
const exportRank = (name) => Number(EXPORT_ROLES.exec(name)?.[1] ?? 1);
const SCRAM_VERIFIER = /^SCRAM-SHA-256\$[0-9]+:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/;

/** The export's roles of a project, oldest first. */
async function exportRoles(a, ref) {
  const rows = await a.query(ref, "select rolname from pg_roles where rolname ~ '^hv_export(_[0-9]+)?$'", { readOnly: true });
  return (Array.isArray(rows) ? rows : []).map((r) => String(r.rolname)).filter((n) => EXPORT_ROLES.test(n)).sort((x, y) => exportRank(x) - exportRank(y));
}

/** What gives a role the export's rights, and nothing more, in one statement. */
function exportGrants(role, verifier) {
  if (!EXPORT_ROLES.test(role) || !SCRAM_VERIFIER.test(verifier)) throw new ProviderError(EXIT.ERROR, "Supabase : the export's role could not be described safely: nothing was made.");
  return [
    `create role ${role} with login password '${verifier}'`,
    `alter role ${role} set default_transaction_read_only = on`,
    `grant usage on schema public to ${role}`,
    `grant select on all tables in schema public to ${role}`,
    `alter default privileges for role postgres in schema public grant select on tables to ${role}`,
  ].join(";\n") + ";";
}

/** What takes them back, then the role: in one statement too. */
function exportDrop(role) {
  if (!EXPORT_ROLES.test(role)) throw new ProviderError(EXIT.ERROR, `Supabase : "${role}" is not one of the export's roles: nothing was removed.`);
  return [
    `alter default privileges for role postgres in schema public revoke select on tables from ${role}`,
    `revoke select on all tables in schema public from ${role}`,
    `revoke usage on schema public from ${role}`,
    `drop role ${role}`,
  ].join(";\n") + ";";
}

/** @returns {Promise<{existing: boolean, expiresAt: null, previousKeys: number, values: {url: string}|null, authority: string, takeBack: () => Promise<void>}>} */
export async function exportAccess(database, { rotate = false, inspect = false } = {}) {
  const a = api();
  const ref = refOf(database);
  const roles = await exportRoles(a, ref);
  // What the database weighs, read where it is, for the facade's measure of an export's outgoing
  // traffic: asked with `inspect` only, and null when the database does not say.
  let sizeBytes = null;
  if (inspect) {
    try {
      const r = await a.query(ref, "select pg_database_size(current_database()) as bytes", { readOnly: true });
      const bytes = Number((Array.isArray(r) ? r[0] : r?.result?.[0])?.bytes);
      sizeBytes = Number.isFinite(bytes) ? bytes : null;
    } catch {
      sizeBytes = null;
    }
  }
  const described = { expiresAt: null, previousKeys: roles.length, authority: SUPABASE_ROOT_CA, sizeBytes };
  const nothing = async () => {};
  if (inspect) return { ...described, existing: roles.length > 0, values: null, takeBack: nothing };
  // A role in place has a password nobody can read again: it is where it was filed.
  if (roles.length && !rotate) return { ...described, existing: true, values: null, takeBack: nothing };
  // The pooler first: a role is never made that could not be handed over.
  const pool = await poolerOf(a, ref);
  const role = roles.length ? `${EXPORT_ROLE}_${Math.max(...roles.map(exportRank)) + 1}` : EXPORT_ROLE;
  const password = newPassword();
  await a.query(ref, exportGrants(role, scramVerifier(password)), { readOnly: false });
  let taken = false;
  return {
    ...described,
    existing: false,
    values: { url: `postgresql://${encodeURIComponent(`${role}.${ref}`)}:${encodeURIComponent(password)}@${pool.db_host}:${SESSION_PORT}/${encodeURIComponent(pool.db_name ?? "postgres")}?sslmode=require` },
    /** The role of this call cannot be filed: it goes, once. */
    takeBack: async () => {
      if (taken) return;
      taken = true;
      await a.query(ref, exportDrop(role), { readOnly: false });
    },
  };
}

/** @returns {Promise<{removed: string[], kept: string[]}>} */
export async function removeExportAccess(database, { oldKeysOnly = false } = {}) {
  const a = api();
  const ref = refOf(database);
  const newestFirst = (await exportRoles(a, ref)).reverse();
  const going = oldKeysOnly ? newestFirst.slice(1) : newestFirst;
  const removed = [];
  for (const role of going) {
    await a.query(ref, exportDrop(role), { readOnly: false });
    removed.push(`the export's role ${role}`);
  }
  return { removed, kept: oldKeysOnly && newestFirst[0] ? [`the export's role ${newestFirst[0]}`] : [] };
}

function refOf(database) {
  const ref = database?.id;
  if (!REF.test(String(ref ?? ""))) throw new ProviderError(EXIT.ERROR, `Not a Supabase project reference: "${ref}".`);
  return ref;
}

// ── the data plane, for the harness ─────────────────────────────────────────
/** The PostgreSQL protocol, the server checked with Supabase's authority on top of the
 *  machine's: the password goes to the host the connection names, inside the protocol only.
 *  @returns {import("../../contract.mjs").Executor} */
export function executor(connectionUrl, opts = {}) {
  return pgExecutor(connectionUrl, { ca: SUPABASE_ROOT_CA, queryTimeoutMs: opts.queryTimeoutMs ?? 120000, connectTimeoutMs: opts.connectTimeoutMs ?? 30000 });
}

/** What a project installs, the files that open the connection, and how the schema tool
 *  checks the server too. */
export function driver() {
  return {
    packages: ["pg"],
    devPackages: ["@types/pg"],
    clientFile: "scripts/db/providers/supabase/client/index.ts",
    // Written next to the client file: the authority and the TLS settings both files import.
    supportFiles: ["scripts/db/providers/supabase/client/supabase-tls.ts"],
    // drizzle.config.ts: its credentials come from this file, so that a schema push checks the
    // server with the same authority (setup-db writes it, and says so when it cannot).
    schemaTool: {
      importLine: 'import { pgCredentials } from "./src/server/db/supabase-tls";',
      credentials: "pgCredentials(env.DATABASE_URL)",
    },
    versions: { pg: "^8.13.0", "@types/pg": "^8.11.10" },
    orm: "drizzle-orm/node-postgres",
    notes: [
      "The connection goes through Supabase's pooler in transaction mode: no named prepared statements, no session settings kept between transactions.",
      "The server's certificate is signed by Supabase's own authority: the client files carry it (supabase-tls.ts). Never turn the check off.",
    ],
  };
}

// ── what the plan allows, in ONE place, dated (rule 6) ──────────────────────
export function limits() {
  return { ...PLAN, perDatabase: { ...PLAN.perDatabase }, perAccount: { ...PLAN.perAccount } };
}

// ── out of service, and gone ────────────────────────────────────────────────
// A project an export was put back into (db.mjs restore-export) is named by the rule every module
// shares (scripts/db/restored.mjs): the facade forgets its connection when it is destroyed.
export { isRestoredDatabase };

/** Out of service, its data kept: the project is PAUSED. It no longer counts among the two
 *  active projects of the Free plan, and it can be restored from the console. */
export async function archiveDatabase(database) {
  const a = api();
  const ref = refOf(database);
  const current = await a.project(ref);
  if (current?.status !== "INACTIVE") await a.pause(ref);
  return { archived: true, renamedTo: null, suspended: true, errors: [] };
}

/** Pause it now: nothing connects until it is restored. */
export async function suspend(database) {
  const a = api();
  const ref = refOf(database);
  const current = await a.project(ref);
  if (current?.status !== "INACTIVE") await a.pause(ref);
  return { suspended: true };
}

/** Only if `confirm` is the exact name, and after a backup of the data or the person's explicit
 *  refusal of one (rule 3). The whole Supabase project goes with it. */
export async function destroyDatabase(database, { confirm, backedUp } = {}) {
  if (confirm !== database?.name) throw new ProviderError(EXIT.ERROR, `Refused: destroying "${database?.name}" needs its exact name repeated (confirm).`);
  if (backedUp !== true && backedUp !== "refused") throw new ProviderError(EXIT.ERROR, `Refused: "${database.name}" is only destroyed after a backup of its data, or the person's explicit refusal of one.`);
  const a = api();
  const ref = refOf(database);
  const current = await a.project(ref);
  // The reference must be the one of THIS database: one copied from another line would destroy someone else's.
  if (current?.name !== database.name) throw new ProviderError(EXIT.ERROR, `Refused: the project ${ref} is named "${current?.name}", not "${database.name}".`);
  await a.deleteProject(ref);
  return { destroyed: true, copiesDestroyed: 0, backupsDestroyed: "none kept on the Free plan; the project's own, if any, with it" };
}

// ── the account ─────────────────────────────────────────────────────────────
export async function scope() {
  const o = await organisation();
  return {
    settled: o.source !== "ambiguous" && o.source !== "unreachable",
    source: o.source,
    id: o.slug ?? null,
    candidates: o.orgs ?? [],
    note: describe(o),
  };
}

/** Whether a connection host is Supabase's, WITHOUT any request. */
export function ownsHost(host) {
  const h = String(host ?? "").toLowerCase();
  return DIRECT_HOST.test(h) || POOLER_HOST.test(h);
}

/** The database a connection belongs to: by its host for a direct one, by its user for the
 *  pooler, whose host every project of a region shares. Never the password. */
export async function findDatabaseByHost(host, { user } = {}) {
  const h = String(host ?? "").toLowerCase();
  const ref = DIRECT_HOST.exec(h)?.[1] ?? (POOLER_HOST.test(h) ? POOLER_USER.exec(String(user ?? ""))?.[1] : null);
  if (!ref) return null;
  try {
    return toDatabase(await api().project(ref));
  } catch (e) {
    if (e.code === EXIT.NOT_FOUND) return null;
    throw e;
  }
}

// ── the common verbs ────────────────────────────────────────────────────────
export function requirements() {
  return {
    clis: [],
    secrets: [{ ...meta.secret, permissions: "a personal access token of the account (Account, Access Tokens): it reaches every project of every organisation the account belongs to" }],
  };
}

function whyNot(e) {
  if (e?.code === EXIT.NOT_CONFIGURED || e?.code === EXIT.NOT_FOUND) return "no-key";
  if (e?.httpStatus === 401 || e?.httpStatus === 403 || e?.permission) return "refused";
  return "unreachable";
}

export async function status() {
  try {
    const a = api();
    await a.organizations();
    const o = await organisation(a);
    return { signedIn: true, account: describe(o), organisation: o.slug ?? null, organisationSource: o.source };
  } catch (e) {
    if (e.code === EXIT.LOCKED || e.code === EXIT.EXPIRED) throw e;
    return { signedIn: false, reason: whyNot(e), account: null, detail: e.message };
  }
}

/** The plan of the organisation the databases live in, as Supabase says it (the `plan` of the
 *  organisation, its management API), lowercased; "unknown" when it could not be read, never
 *  assumed: an organisation on a paid plan was told it was on the Free plan (revue finale, 2.12). */
async function planOf(a, o) {
  if (!o.slug) return "unknown";
  try {
    const org = await a.organization(o.slug);
    return typeof org?.plan === "string" && org.plan.trim() ? org.plan.trim().toLowerCase() : "unknown";
  } catch (e) {
    if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED) throw e;
    return "unknown";
  }
}

/** Each database against the plan: its size (read by the platform, read-only), whether it is
 *  paused, and the count of active projects against the two of the Free plan. The Free plan's
 *  ceilings bind only an organisation on that plan; one whose plan could not be read gets them
 *  for reference, said. */
export async function quotas() {
  const a = api();
  const o = await organisation(a);
  const found = await projectsOf(a, o.slug);
  const cap = limits();
  const plan = await planOf(a, o);
  const out = [];
  for (const p of found) {
    const paused = p.status === "INACTIVE";
    let storageGB = null;
    let unread = false;
    if (!paused) {
      try {
        const r = await a.query(p.ref, "select pg_database_size(current_database()) as bytes", { readOnly: true });
        const bytes = Number((Array.isArray(r) ? r[0] : r?.result?.[0])?.bytes);
        storageGB = Number.isFinite(bytes) ? bytes / 1073741824 : null;
      } catch {
        unread = true;
      }
    }
    out.push({ name: p.name, id: p.ref, residency: p.region ?? null, status: p.status, paused, unread, storageGB, computeHours: null, egressGB: null, awakeHours: null, period: null });
  }
  const paused = out.filter((d) => d.paused).map((d) => d.name);
  const free = `${Math.round(cap.perDatabase.storageGB * 1000)} MB of database (read-only beyond), ${cap.perAccount.databases} active projects; a project paused after a week of low activity does not count, and wakes only when restored`;
  return {
    provider: "supabase",
    checkedOn: cap.checkedOn,
    plan,
    // The plan's name as Supabase writes it, for what /quotas shows (D3): the identifier is not a name.
    planName: { free: "Free", pro: "Pro", team: "Team", enterprise: "Enterprise" }[plan] ?? null,
    // "unknown" keeps the Free plan's ceilings, for reference only (quotas-fetch says so).
    ceilingsApply: plan === "free" || plan === "unknown",
    organisation: describe(o),
    account: { databases: out.filter((d) => !d.paused).length, databasesMax: cap.perAccount.databases },
    databases: out,
    ceilings: cap.perDatabase,
    note: [
      plan === "free" ? `Free plan: ${free}.` : plan === "unknown" ? `The organisation's plan could not be read: the Free plan's ceilings are given for reference (${free}).` : `Plan ${plan}: the Free plan's ceilings do not apply (see the organisation's usage in the Supabase console).`,
      paused.length ? `Paused: ${paused.join(", ")} (the site no longer reads them until restored).` : null,
    ].filter(Boolean).join(" "),
  };
}

/** The lines for a project's CLAUDE.md, built from limits(): no number typed twice. The
 *  harness's default provider is named from the stack's contract, never typed here. */
export function rules() {
  const cap = limits();
  const fallback = String(CAPABILITIES.db.fallback ?? "");
  const other = fallback ? fallback.charAt(0).toUpperCase() + fallback.slice(1) : "le fournisseur par défaut du harnais";
  return [
    {
      // Written into a project's CLAUDE.md, hence in French; every number comes from limits().
      id: "db-supabase-free",
      scope: "project",
      text: `Base de données (Supabase, plan gratuit) : un projet sans activité suffisante pendant ${cap.pauseAfterDays} jours est MIS EN PAUSE par Supabase, et le site ne lit plus sa base tant que personne ne le réveille (bouton « Restore » de la console Supabase). La base passe en lecture seule au-delà de ${Math.round(cap.perDatabase.storageGB * 1000)} Mo, le trafic sortant est plafonné à ${cap.perDatabase.egressGB} Go, et le compte n'a droit qu'à ${cap.perAccount.databases} projets actifs. Aucune sauvegarde n'est restaurable sur ce plan : le dépôt du projet en fait une copie chaque semaine quand /add-backup-db l'a mise en place (les huit dernières sont gardées dans un compartiment du stockage réservé à elles, et /add-backup-db sait en remettre une) ; sans elle, l'export du harnais (/save-project) est la seule copie des données. Pour un projet qui doit rester en ligne sans surveillance, le dire à la personne et proposer ${other}, le fournisseur par défaut du harnais, qui n'a pas cette mise en pause. Dans tout code qui lit en base : ne sélectionner que les colonnes réellement affichées, toujours borner une liste par un \`limit\`, ne jamais stocker ni servir de binaire depuis la base (le stockage objet est fait pour ça). Pousser le schéma : \`pnpm db:push\` (drizzle.config.ts lit le certificat de Supabase dans src/server/db/supabase-tls.ts ; ne jamais désactiver la vérification du certificat).`,
    },
  ];
}

/** Supabase Pte. Ltd (Singapore), from its privacy policy and its data processing addendum,
 *  read on 23/09/2026. The data stays in the region chosen; the company is outside the Union,
 *  and its transfers are covered by the standard contractual clauses of its DPA. `isEUResident`
 *  speaks of the legal entity, as for every module: false whatever the region (revue finale,
 *  2.11); the region is `euResident`, in the facade's answer. */
export function subprocessor({ residency } = {}) {
  const where = RESIDENCIES.find((r) => r.id === residency) ?? null;
  const eu = where?.eu === true;
  const place = where ? `${where.id}, ${where.label}` : "région non relevée";
  const entry = {
    key: "supabase",
    name: "Supabase Pte. Ltd",
    address: "65 Chulia Street #38-02/03, OCBC Centre, Singapore 049513",
    country: "SG",
    purpose: "Hébergement de la base de données PostgreSQL",
    dataTypes: ["Toutes les données applicatives stockées en base"],
    retention: "Durée de vie du projet (suppression sur demande) ; aucune sauvegarde gardée sur le plan gratuit",
    legalBasis: "Exécution du contrat (art. 6.1.b RGPD)",
    isEUResident: false,
    transferMechanism: eu
      ? `Données hébergées dans l'Union (${place}) par une société singapourienne : transferts encadrés par les clauses contractuelles types de la Commission européenne (accord de traitement de Supabase)`
      : `Région non relevée (${place}) : ne rien promettre sur le lieu des données`,
    privacyUrl: "https://supabase.com/privacy",
    i18n: {
      en: {
        purpose: "PostgreSQL database hosting",
        dataTypes: ["All application data stored in the database"],
        retention: "Project lifetime (deletion on request); no backup kept on the Free plan",
        legalBasis: "Contract performance (Art. 6.1.b GDPR)",
        transferMechanism: eu
          ? `Data hosted in the Union (${where.id}) by a Singapore company: transfers covered by the European Commission's standard contractual clauses (Supabase's data processing addendum)`
          : `Region not recorded (${where?.id ?? "unknown"}): promise nothing about where the data lives`,
      },
    },
  };
  return { key: entry.key, residency: residency ?? null, euResident: eu, note: eu ? null : "The residency of this database was never recorded: the privacy policy must not promise the EU.", entry };
}
