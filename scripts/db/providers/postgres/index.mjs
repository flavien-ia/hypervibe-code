// index.mjs - The database module for PostgreSQL reached over its own protocol
// (scripts/db/contract.mjs), with or without a provider's API to manage it.
//
// Two ways to use it:
//   - WITHOUT a preset, any PostgreSQL the person already has (their own server, a provider the
//     harness does not know): the database is reached by its connection alone, DATABASE_URL in
//     the project. The harness runs SQL on it, checks it, exports it; creating, renewing or
//     destroying it is the provider's business, and every such verb answers "not supported"
//     with its procedure by hand (SETUP.md);
//   - WITH a preset, a provider whose own API the harness drives: today `scaleway`, Scaleway
//     Serverless SQL Database. The preset brings its residencies, its plan, its registry entry
//     and its management; the data plane stays the same.
//
// The data plane is the harness's own PostgreSQL client (scripts/db/pg-wire.mjs): nothing to
// install, TLS checked against the machine's authorities, the password never printed. A project
// reaches the database through the `pg` driver, with the client file this module ships.
//
// Scaleway, as walked through its API (scaleway.mjs) and its documentation (23/09/2026):
//   - a project of the harness gets ONE project of the Scaleway account, `hypervibe-<name>`,
//     the very scope the storage capability gives it: its database and its buckets together,
//     its bill read on its own;
//   - there are no users in SQL: a login is an IAM principal, a password one of its API keys.
//     The database's connection is borne by an IAM application of its own,
//     `hypervibe-<name>-db`, whose policy allows tables and data IN THAT PROJECT ONLY (rule 7):
//     a key that leaks from a site reaches no other project's database;
//   - a key's secret is shown ONCE, when it is made. So `connection()` never reads a secret
//     back: it issues a new key, dated, next to the ones in service, and `renewPassword()`
//     issues one and retires every other. The connection travels in-process only (rule 2);
//   - no copies at this provider: the four uses the contract lists fall back as decided
//     (FALLBACKS in contract.mjs). Its own backups are daily and kept 7 days, included in the
//     price of the storage; restoring one is a gesture of the person's (SETUP.md#restore);
//   - beyond those 7 days, the module brings the clock a backup job (clock-job.js): an EXPORT of
//     the provider's latest backup, copied into a bucket kept for that in the project's scope,
//     with the rotation of the harness's other backups. The bucket's policy names the account's
//     own bearer and the backup's, nobody else (a site's key never enters it), and the job works
//     with a key of a bearer of its own, `hypervibe-<name>-backup`, which reads the project's
//     backups and that bucket's objects, and nothing else (rule 7);
//   - such a copy goes back into a NEW database (restoreJob), never over the project's: one pass
//     of a clock that runs images, on PostgreSQL's official image, streams the copy from a link
//     that expires into a database made for it in a scope of its OWN, `hypervibe-<name>-r<minute>`
//     (a key of this provider reaches every database of its scope: a scope of its own is what
//     keeps the pass's key away from production). It is then a database like any other, found,
//     read and destroyed under its own name, and its scope goes with it;
//   - it sleeps after 5 minutes without a query and bills compute only while awake, at least
//     one vCPU: whatever queries it more often keeps it awake, and that costs money (limits()).

import { EXIT, ProviderError, unsupported } from "../../../stack/contract.mjs";
import { scalewayAccount } from "../../../storage/providers/s3/scaleway-account.mjs";
import { keyReadiness } from "../../../storage/providers/s3/scaleway-rights.mjs";
import { s3Client } from "../../../storage/s3.mjs";
import { pgExecutor } from "../../pg-wire.mjs";
import { isRestoredDatabase, restoredNameOf } from "../../restored.mjs";
// What the module brings to the clock: the job file says its own secrets and needs, once.
import * as backupFile from "./clock-job.js";
import { serverlessSql } from "./scaleway.mjs";

const SETUP = "scripts/db/providers/postgres/SETUP.md";
const PROJECT_NAME = /^[a-z0-9][a-z0-9-]{1,39}$/;

/** Known providers, and what the harness knows of each (read on the date said). */
const PRESETS = Object.freeze({
  scaleway: {
    displayName: "Scaleway Serverless SQL Database",
    // The account's API key, the same vault item as the storage capability's (one item per
    // account). The access key identifies the key's bearer and organisation; the secret key
    // authenticates every call.
    secret: {
      item: "SCALEWAY",
      fields: { accessKeyId: "access_key_id", secretKey: "secret_access_key" },
      env: { accessKeyId: ["SCW_ACCESS_KEY"], secretKey: ["SCW_SECRET_KEY"] },
      label: "the Scaleway API key (its access key and secret key)",
    },
    // What the ACCOUNT's key needs for a database (SETUP.md#rights): the database in a Project of
    // its own, the bearer of its connection and that bearer's keys, and, for the copies the clock
    // takes beyond the provider's seven days, the bucket of each project's Project (#backup-rights).
    // Said by requirements() for the one key the stack composes, checked by status() with a read
    // (decision of 19/11/2026).
    keyRights: [
      { set: "ServerlessSQLDatabaseFullAccess", everywhere: true },
      { set: "ObjectStorageFullAccess", everywhere: true },
      { set: "ObjectStorageBucketPolicyFullAccess", everywhere: true },
      { set: "ProjectManager" },
      { set: "IAMManager" },
    ],
    // What it costs (stack/contract.mjs, costProblems), the same figures and the same day as
    // `plan.price` below and as the sheet's "Before you start": one place for the stack's list
    // and for the configurator.
    costs: {
      checked: "2026-09-23",
      source: "https://api.scaleway.com/product-catalog/v2alpha1/public-catalog/products?product_types=serverless_sql_database",
      free: "No free plan, billed by use: compute only while the database is awake (it sleeps after 5 minutes without a query), storage, and the provider's 7 days of backups included. The account needs a payment method, and nothing is prepaid",
      billedWhen: [
        "every hour the database is awake, at least one vCPU: a site read an hour a day costs about 4 EUR a month",
        "a database that something queries more often than every 5 minutes stays awake around the clock: about 100 EUR a month without a single visitor",
        "the data stored",
      ],
      prices: [
        { item: "Compute, per vCPU and per second awake (0.1375 EUR per hour awake at the smallest size)", amount: 0.0000382, currency: "EUR", per: "vCPU-second" },
        { item: "Storage, per GB as the catalogue quotes it (it does not say per what period)", amount: 0.000272, currency: "EUR", per: "GB" },
      ],
    },
    residencies: [{ id: "fr-par", label: "Paris, France", eu: true, default: true }],
    // What a harness-made database may scale up to: autoscaling stops there. The provider
    // allows 15; a runaway query at 15 vCPU costs fifteen times the rate below.
    cpuMax: 4,
    host: /^([0-9a-f-]{36})\.pg\.sdb\.([a-z]{2}-[a-z]{3})\.scw\.cloud$/i,
    // Prices from Scaleway's public product catalogue (api.scaleway.com/product-catalog,
    // serverless_sql_database, fr-par), specifications from its documentation.
    plan: {
      checkedOn: "2026-09-23",
      plan: "pay-as-you-go",
      url: "https://www.scaleway.com/en/docs/serverless-sql-databases/reference-content/serverless-sql-databases-overview/",
      perDatabase: { storageGB: 1024, computeHours: null, egressGB: null, copies: 0, vcpuMax: 15, connections: 1000, backupDays: 7 },
      perAccount: { databases: null },
      idleAfterSeconds: 300,
      // At least one vCPU while awake: one vCPU-hour per hour awake, at the smallest size.
      computeHoursPerAwakeHour: 1,
      price: {
        currency: "EUR",
        perVcpuSecond: 0.0000382,
        perAwakeHour: 0.13752,
        // The catalogue says "0.000272 EUR per GB" and not per what period: it is quoted as
        // it is, never turned into a monthly figure the provider did not write.
        perGBStored: 0.000272,
        source: "https://api.scaleway.com/product-catalog/v2alpha1/public-catalog/products?product_types=serverless_sql_database",
      },
      atCeiling: null,
    },
    registry: {
      key: "scaleway-serverless-sql",
      name: "Scaleway SAS",
      address: "8 rue de la Ville l'Évêque, 75008 Paris, France",
      country: "FR",
      privacyUrl: "https://www.scaleway.com/en/privacy-policy/",
    },
  },
});

// ── configuration (set by the facade, in-process only) ─────────────────────
let ctx = { credential: null, fetchImpl: null, preset: null, presetName: null, problem: null };

export const meta = {
  capability: "db",
  provider: "postgres",
  get displayName() {
    return ctx.preset?.displayName ?? "PostgreSQL";
  },
  /** No preset: nothing to manage with, so no credential at all. A preset names its own. */
  secret: null,
  /** connection() ISSUES a new secret at each call (the provider never shows one twice): a
   *  script that needs the connection asks for it once. */
  get issuesConnections() {
    return Boolean(ctx.preset);
  },
  /** The provider cannot rename a database: the archive keeps its name, its keys retired (decision
   *  18: replacing it is destroying it after a backup). A database brought by the person is not
   *  archived by the harness at all. */
  archiveFreesName: false,
  presets: Object.keys(PRESETS),
  get freeTier() {
    return null;
  },
  /** What the provider set here costs, when its preset says it (dated, sourced): null for a
   *  database the person brings, which is paid wherever they keep it. */
  get costs() {
    return ctx.preset?.costs ?? null;
  },
  /** The kinds of the manifest a database of this module is recorded under: the neutral one. */
  manifest: {
    kinds: [],
    residencyOf: (entry) => entry?.residency ?? entry?.fields?.residency ?? null,
  },
  unsupported: {
    listCopies: `${SETUP}#copies`,
    createCopy: `${SETUP}#copies`,
    deleteCopy: `${SETUP}#copies`,
    suspend: `${SETUP}#idle`,
    projectAccess: `${SETUP}#organisation`,
    removeProjectAccess: `${SETUP}#organisation`,
    requestTransfer: `${SETUP}#transfer`,
    acceptTransfer: `${SETUP}#transfer`,
  },
  /** Its backups are the provider's own, and an export of them by the clock into a bucket of the
   *  SAME provider: an export of the data kept outside it comes on top of them (decided on
   *  09/12/2026), with a key that only reads, made here (exportAccess). Only where a preset
   *  manages the database: a database reached by its connection alone has no API to make such a
   *  key with, and its backups are its own provider's business. */
  ownBackups: { procedure: `${SETUP}#backups` },
  exportable: () => Boolean(ctx.preset),
  // Carried by the facade for every module, from the verbs below and the executor.
  notApplicable: ["inventory", "snapshot", "remove"],
};

/** The credential for these options: a preset keeps its account under its own vault item. */
export function secretFor(options = {}) {
  return PRESETS[options?.preset]?.secret ?? null;
}

/** @param {{credential?: () => object|null, options?: {preset?: string}, source?: string, fetchImpl?: typeof fetch}} c */
export function configure({ credential, options = {}, fetchImpl } = {}) {
  const name = options.preset ?? null;
  const preset = name ? PRESETS[name] ?? null : null;
  ctx = {
    credential,
    fetchImpl: fetchImpl ?? fetch,
    preset,
    presetName: preset ? name : null,
    problem: name && !preset ? `Unknown preset "${name}" for the PostgreSQL module (known: ${Object.keys(PRESETS).join(", ")}).` : null,
    // How often a wait asks the provider again, in seconds (a recette sets 0), as the host modules
    // read it: a number, never an address.
    pollSeconds: Number.isFinite(options.pollSeconds) && options.pollSeconds >= 0 ? options.pollSeconds : null,
  };
  // Nothing else is read from the options: they come from a stack manifest, which can arrive
  // with a clone. An address written there would send the account's key wherever it says.

}

function ready() {
  if (ctx.problem) throw new ProviderError(EXIT.ERROR, ctx.problem);
}

/** A verb that needs a provider's API: without a preset, the person does it at the provider. */
function managed(verb, anchor) {
  ready();
  if (!ctx.preset) throw unsupported("postgres", verb, `${SETUP}#${anchor}`);
  return ctx.preset;
}

function keys() {
  const value = typeof ctx.credential === "function" ? ctx.credential() : ctx.credential;
  if (!value?.secretKey || !value?.accessKeyId) throw new ProviderError(EXIT.NOT_CONFIGURED, `${ctx.preset?.secret?.label ?? "The provider's key"} is not readable here: nothing was checked.`);
  return value;
}

function apis() {
  const k = keys();
  return {
    sql: serverlessSql({ secretKey: k.secretKey, fetchImpl: ctx.fetchImpl }),
    account: scalewayAccount({ accessKeyId: k.accessKeyId, secretAccessKey: k.secretKey, fetchImpl: ctx.fetchImpl }),
  };
}

/** The names a project's database lives under, at the provider. */
export function namesOf(project) {
  const name = String(project ?? "");
  if (!PROJECT_NAME.test(name)) throw new ProviderError(EXIT.ERROR, `Invalid project name: "${name}" (2 to 40 lowercase letters, digits and dashes).`);
  // `hypervibe-<name>` is the storage capability's scope for the same project: one scope per project.
  return { project: name, scope: `hypervibe-${name}`, bearer: `hypervibe-${name}-db`, policy: `hypervibe-${name}-db`, database: name, exportBearer: `hypervibe-${name}-export`, exportPolicy: `hypervibe-${name}-export`, backupBearer: `hypervibe-${name}-backup`, backupPolicy: `hypervibe-${name}-backup` };
}

/** The bucket a project's backups go to. A bucket's name is shared by every customer of the
 *  provider: it carries the start of the project's own scope, which no other account has. */
const backupBucketOf = (n, scope) => `hv-backups-${n.project}-${String(scope.id).slice(0, 8)}`;

const projectOfScope = (scopeName, fallback) => (String(scopeName ?? "").startsWith("hypervibe-") ? scopeName.slice("hypervibe-".length) : fallback);

function hostOfDatabase(d) {
  try {
    const host = new URL(String(d.endpoint ?? "").replace(/^postgres(ql)?:/, "http:")).hostname;
    if (host) return host.toLowerCase();
  } catch {
    // an endpoint the provider did not fill: the host is built from the id, as documented
  }
  return d.id && d.region ? `${d.id}.pg.sdb.${d.region}.scw.cloud` : null;
}

const toDatabase = (project, d) => ({
  project,
  id: d.id,
  name: d.name,
  // What the provider ANSWERED, or null: never a default (rule 1).
  residency: d.region || null,
  host: hostOfDatabase(d),
});

// ── residencies ─────────────────────────────────────────────────────────────
export function residencies() {
  ready();
  return (ctx.preset?.residencies ?? []).map((r) => ({ ...r }));
}

// ── find, list ──────────────────────────────────────────────────────────────
async function organisation(api) {
  const who = await api.account.identity();
  return who.organizationId;
}

/** Every database of the account: the API lists them per project, so every project is read. */
export async function listDatabases() {
  managed("listDatabases", "bring-your-own");
  const api = apis();
  const org = await organisation(api);
  const projects = await api.account.listProjects(org);
  const databases = [];
  for (const p of projects) {
    for (const r of ctx.preset.residencies) {
      for (const d of await api.sql.listDatabases(r.id, p.id)) databases.push(toDatabase(projectOfScope(p.name, d.name), d));
    }
  }
  return { organisation: org, partial: false, databases };
}

/** The database of a project and its scope, or null for either: said only after lookups that ran. */
async function locate(api, project) {
  const n = namesOf(project);
  const org = await organisation(api);
  const scope = await api.account.findProject(org, n.scope);
  if (!scope) return { org, scope: null, database: null, n };
  for (const r of ctx.preset.residencies) {
    const hit = (await api.sql.listDatabases(r.id, scope.id, n.database)).find((d) => d.name === n.database);
    if (hit) return { org, scope, database: hit, n };
  }
  return { org, scope, database: null, n };
}

/** The database of a project, by its exact name. Absent (4) only after lookups that SUCCEEDED. */
export async function findDatabase(project) {
  managed("findDatabase", "bring-your-own");
  const api = apis();
  const { database, scope, n } = await locate(api, project);
  if (!database) {
    throw new ProviderError(EXIT.NOT_FOUND, scope ? `${ctx.preset.displayName}: no database "${n.database}" in the project ${n.scope}.` : `${ctx.preset.displayName}: no project ${n.scope} in this account, hence no database for "${project}".`);
  }
  return toDatabase(project, database);
}

/** Waits for a database the provider is still creating: its host answers only once it is ready.
 *  Rights on a Project just created reach the database API a moment after the creation went
 *  through (live test of 23/09/2026: a 403 on the very database the key had just created):
 *  such a refusal is waited out like the creation itself, and one that lasts is thrown as is. */
async function whenReady(api, region, id, { tries = 60, every = 2000 } = {}) {
  let refused = null;
  for (let i = 0; i < tries; i += 1) {
    let d = null;
    try {
      d = await api.sql.getDatabase(region, id);
      refused = null;
    } catch (e) {
      if (!e?.permission && e?.code !== EXIT.NOT_FOUND) throw e;
      refused = e;
    }
    if (d?.status === "ready") return d;
    if (d?.status === "error" || d?.status === "locked") throw new ProviderError(EXIT.ERROR, `${ctx.preset.displayName}: the database ${id} is "${d.status}" at the provider.`);
    await new Promise((resolve) => setTimeout(resolve, every));
  }
  if (refused) throw refused;
  throw new ProviderError(EXIT.ERROR, `${ctx.preset.displayName}: the database ${id} was still being created after ${Math.round((tries * every) / 1000)} s. Look at it in the console before retrying: it is never created twice.`);
}

// ── the bearer of the connection (rule 7) ────────────────────────────────────
/** The application that bears the database's connection, and its policy: tables and data, in
 *  the project's scope ONLY. Found or made; nothing else is touched. */
async function bearerOf(api, org, scope, n) {
  let app = await api.account.findApplication(org, n.bearer);
  if (!app) app = await api.account.createApplication(org, n.bearer, `Hypervibe: the database connection of the project ${n.project}`);
  const rules = [{ permission_set_names: ["ServerlessSQLDatabaseReadWrite"], project_ids: [scope.id] }];
  const policy = await api.account.findPolicy(org, n.policy);
  if (!policy) {
    await api.account.createPolicy({ organizationId: org, name: n.policy, description: `Hypervibe: tables and data of ${n.project}, in its project only`, applicationId: app.id, rules });
  } else {
    if (policy.application_id !== app.id) await api.account.attachPolicy(policy.id, app.id);
    const current = await api.account.rulesOf(policy.id);
    const same = current.length === 1 && JSON.stringify(current[0].permission_set_names ?? []) === JSON.stringify(rules[0].permission_set_names) && JSON.stringify(current[0].project_ids ?? []) === JSON.stringify(rules[0].project_ids);
    if (!same) await api.account.setRules(policy.id, rules);
  }
  return app;
}

/** A new key for the bearer, and the connection it opens. The secret travels in-process only.
 *  Where the organisation caps the life of its keys, the key expires a little before the cap,
 *  and the connection with it, unless renew-password gives it a new key before (SETUP.md#renew);
 *  without a cap, it lives until it is renewed. */
async function issue(api, org, scope, n, database) {
  const app = await bearerOf(api, org, scope, n);
  const key = await api.account.createKey({ applicationId: app.id, description: `Hypervibe: connection of ${n.project}, ${new Date().toISOString().slice(0, 10)}`, expiresAt: await api.account.keyExpiry(org), defaultProjectId: scope.id });
  const host = database.host ?? hostOfDatabase(database);
  const url = `postgresql://${app.id}:${encodeURIComponent(key.secretKey)}@${host}:5432/${encodeURIComponent(database.name)}?sslmode=require`;
  return { url, accessKey: key.accessKey, expiresAt: key.expiresAt, app };
}

async function scopeOf(api, database) {
  const n = namesOf(database.project ?? database.name);
  const org = await organisation(api);
  const scope = await api.account.findProject(org, n.scope);
  if (!scope) throw new ProviderError(EXIT.NOT_FOUND, `${ctx.preset.displayName}: no project ${n.scope} in this account.`);
  return { org, scope, n };
}

// ── create ──────────────────────────────────────────────────────────────────
/** A database made in a scope, where it was asked, waited for until it is ready, and its
 *  connection issued (a secret, rule 2). `fresh`: the scope was made by this very call, and the
 *  rights on it may not be there yet (see whenReady): a refusal is retried for a minute. A refused
 *  creation created nothing, so nothing is doubled. */
async function makeDatabase(api, { org, scope, n, where, fresh }) {
  const create = () => api.sql.createDatabase(where.id, { projectId: scope.id, name: n.database, cpuMin: 0, cpuMax: ctx.preset.cpuMax });
  let made = null;
  for (let i = 0; !made; i += 1) {
    try {
      made = await create();
    } catch (e) {
      if (!e?.permission || !fresh || i >= 30) throw e;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
  if (!made?.id) throw new ProviderError(EXIT.ERROR, `${ctx.preset.displayName}: unexpected answer to the creation (no database id).`);
  if (made.region && made.region !== where.id) {
    throw new ProviderError(EXIT.ERROR, `${ctx.preset.displayName} created "${n.project}" in ${made.region} although ${where.id} was asked. Nothing else was done: tell the person, the project's privacy policy promises where the data lives.`);
  }
  const database = toDatabase(n.project, await whenReady(api, where.id, made.id));
  const { url } = await issue(api, org, scope, n, database);
  return { database, connection: url };
}

/** Find or create, where it was asked. At creation, the connection is issued at once and
 *  returned (a secret, rule 2): the caller writes it where it belongs and returns nothing of it. */
export async function createDatabase(project, { residency } = {}) {
  const preset = managed("createDatabase", "bring-your-own");
  const where = preset.residencies.find((r) => r.id === residency);
  if (!where) throw unsupported("postgres", `createDatabase in "${residency ?? "(no residency asked)"}"`, `${SETUP}#residencies`);
  const api = apis();
  const found = await locate(api, project);
  if (found.database) return { created: false, database: toDatabase(project, found.database) };
  const scope = found.scope ?? (await api.account.createProject(found.org, found.n.scope, `Hypervibe: the project ${project}`));
  const { database, connection } = await makeDatabase(api, { org: found.org, scope, n: found.n, where, fresh: !found.scope });
  return { created: true, database, connection };
}

// ── connection ──────────────────────────────────────────────────────────────
/** A connection to the database: a NEW key of its bearer, dated, next to the keys in service
 *  (a secret is never shown twice). renewPassword() is what retires the older ones. */
export async function connection(database, { copy } = {}) {
  managed("connection", "bring-your-own");
  if (copy) throw unsupported("postgres", "connection of a copy", `${SETUP}#copies`);
  const api = apis();
  const { org, scope, n } = await scopeOf(api, database);
  return (await issue(api, org, scope, n, database)).url;
}

/** The day the connection in service stops working by itself: the date of the bearer's most
 *  recent key (the one delivered last), null when that key does not expire. */
export async function connectionExpiry(database) {
  managed("connectionExpiry", "bring-your-own");
  const api = apis();
  const { org, n } = await scopeOf(api, database);
  const app = await api.account.findApplication(org, n.bearer);
  if (!app) throw new ProviderError(EXIT.NOT_FOUND, `${ctx.preset.displayName}: the database "${database.name}" has no connection bearer (${n.bearer}): nothing connects to it.`);
  const held = await api.account.keysOf(org, app.id);
  if (!held.length) return { expiresAt: null, keys: 0, note: "No key: nothing connects to this database (archived?)." };
  const newest = held.reduce((a, b) => (Date.parse(b.createdAt ?? 0) > Date.parse(a.createdAt ?? 0) ? b : a));
  // Each delivery issues a key NEXT TO those in service, and nothing retires them but a renewal:
  // beyond two, as many valid connections to the database lie in as many places, and that is said
  // (review of 19/11/2026).
  const note = held.length > 2 ? `${held.length} connections to this database are valid at once: each delivery issues one next to those in service. renew-password issues a new one and retires every other (the site is redeployed right after).` : null;
  return { expiresAt: newest.expiresAt ?? null, keys: held.length, ...(note ? { note } : {}) };
}

/** A new key, and every other key of the bearer retired at once: the new connection is
 *  returned, and the caller writes it everywhere the old one was before anything else runs. */
export async function renewPassword(database) {
  managed("renewPassword", "bring-your-own");
  const api = apis();
  const { org, scope, n } = await scopeOf(api, database);
  const fresh = await issue(api, org, scope, n, database);
  for (const k of await api.account.keysOf(org, fresh.app.id)) {
    if (k.accessKey !== fresh.accessKey) await api.account.deleteKey(k.accessKey);
  }
  return fresh.url;
}

// ── the export kept outside this provider: a key that can only read ─────────────────────────
// The clock's backups are exported into a bucket of this same provider: an account that is closed
// takes them with the database. A project may therefore export its data every week to a storage
// of its own choice (scripts/db/export.mjs). There are no users in SQL here: the export connects
// as an IAM application of its own, `hypervibe-<name>-export`, whose policy allows READING the
// database in that project only (rule 7: the set that reads, which the real trial of 03/10/2026
// showed opens the tables to a connection for reading only), with a key made for it. A key's
// secret is shown once: one in place is never read again (`existing`), `rotate` makes another
// next to it, and removeExportAccess({oldKeysOnly}) retires the older ones once the new one is
// filed. The key expires under the organisation's cap, like the site's own: `expiresAt` says when.
const EXPORT_SETS = Object.freeze(["ServerlessSQLDatabaseReadOnly"]);

/** The export's bearer and its policy, found or made, bounded to the database's scope. */
async function exportBearerOf(api, org, scope, n) {
  let app = await api.account.findApplication(org, n.exportBearer);
  const made = !app;
  if (!app) app = await api.account.createApplication(org, n.exportBearer, `Hypervibe: the export of the project ${n.project}'s data, read-only`);
  const rules = [{ permission_set_names: [...EXPORT_SETS], project_ids: [scope.id] }];
  const policy = await api.account.findPolicy(org, n.exportPolicy);
  if (!policy) {
    await api.account.createPolicy({ organizationId: org, name: n.exportPolicy, description: `Hypervibe: reading the data of ${n.project}, in its project only`, applicationId: app.id, rules });
  } else {
    if (policy.application_id !== app.id) await api.account.attachPolicy(policy.id, app.id);
    const current = await api.account.rulesOf(policy.id);
    const same = current.length === 1 && JSON.stringify(current[0].permission_set_names ?? []) === JSON.stringify(rules[0].permission_set_names) && JSON.stringify(current[0].project_ids ?? []) === JSON.stringify(rules[0].project_ids);
    if (!same) await api.account.setRules(policy.id, rules);
  }
  return { app, made };
}

/** The export's bearer with its policy gone, when nothing connects with it any more. */
async function dropExportBearer(api, org, n, app) {
  const policy = await api.account.findPolicy(org, n.exportPolicy);
  if (policy) await api.account.deletePolicy(policy.id);
  await api.account.deleteApplication(app.id);
}

/** @returns {Promise<{existing: boolean, expiresAt: string|null, previousKeys: number, values: {url: string}|null, authority: null, sizeBytes: null, takeBack: () => Promise<void>}>} */
export async function exportAccess(database, { rotate = false, inspect = false } = {}) {
  managed("exportAccess", "backups");
  const api = apis();
  const { org, scope, n } = await scopeOf(api, database);
  const found = await api.account.findApplication(org, n.exportBearer);
  const held = found ? await api.account.keysOf(org, found.id) : [];
  const newest = held.reduce((a, b) => (a && Date.parse(a.createdAt ?? 0) >= Date.parse(b.createdAt ?? 0) ? a : b), null);
  // The provider's certificates are signed by an authority every machine knows: none to carry. What
  // the database weighs is not read: its plan caps no outgoing traffic (limits()).
  const described = { expiresAt: newest?.expiresAt ?? null, previousKeys: held.length, authority: null, sizeBytes: null };
  const nothing = async () => {};
  if (inspect) return { ...described, existing: held.length > 0, values: null, takeBack: nothing };
  // A key in place has a secret nobody can read again: it is where it was filed.
  if (held.length && !rotate) return { ...described, existing: true, values: null, takeBack: nothing };
  const { app, made } = await exportBearerOf(api, org, scope, n);
  const key = await api.account.createKey({ applicationId: app.id, description: `Hypervibe: export of ${n.project}, read-only, ${new Date().toISOString().slice(0, 10)}`, expiresAt: await api.account.keyExpiry(org), defaultProjectId: scope.id });
  const host = database.host ?? hostOfDatabase(database);
  let taken = false;
  return {
    ...described,
    expiresAt: key.expiresAt ?? null,
    existing: false,
    values: { url: `postgresql://${app.id}:${encodeURIComponent(key.secretKey)}@${host}:5432/${encodeURIComponent(database.name)}?sslmode=require` },
    /** The key of this call cannot be filed: it goes, once, and its bearer with it when this call made it. */
    takeBack: async () => {
      if (taken) return;
      taken = true;
      await api.account.deleteKey(key.accessKey);
      if (made) await dropExportBearer(api, org, n, app);
    },
  };
}

/** @returns {Promise<{removed: string[], kept: string[]}>} */
export async function removeExportAccess(database, { oldKeysOnly = false } = {}) {
  managed("removeExportAccess", "backups");
  const api = apis();
  // The bearer is the organisation's, found by the project's name: it is removed even when the
  // database, or its whole scope, is no longer at the provider.
  const n = namesOf(database.project ?? database.name);
  const org = await organisation(api);
  return dropExportAccess(api, org, n, { oldKeysOnly });
}

/** The export's keys, then its bearer and its policy unless `oldKeysOnly`: what removeExportAccess
 *  does, and what destroyDatabase does once the database is gone (nothing is left to read). No
 *  bearer: nothing, without an error. */
async function dropExportAccess(api, org, n, { oldKeysOnly = false } = {}) {
  const bearer = await api.account.findApplication(org, n.exportBearer);
  if (!bearer) return { removed: [], kept: [] };
  const held = [...(await api.account.keysOf(org, bearer.id))].sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")));
  const doomed = oldKeysOnly ? held.slice(0, -1) : held;
  const removed = [];
  for (const k of doomed) {
    await api.account.deleteKey(k.accessKey);
    removed.push(`the export's key ${k.accessKey}`);
  }
  const kept = held.filter((k) => !doomed.includes(k)).map((k) => `the export's key ${k.accessKey}`);
  if (oldKeysOnly) return { removed, kept };
  await dropExportBearer(api, org, n, bearer);
  removed.push(`the export's bearer ${n.exportBearer}`);
  return { removed, kept: [] };
}

// ── the backup of a database, by export (what the module brings to the clock) ─────────────
/** What the bearer of a backup key holds, in the project's scope ONLY (rule 7): reading the
 *  database's backups and asking for their export, and the objects of the scope's buckets (the
 *  backups' bucket is the only one whose policy names it). The provider does not publish which
 *  set an export asks for: the narrowest was given, and the real trial of 03/10/2026 showed that it
 *  suffices, and that it also opens the tables to a connection, for reading only. */
const BACKUP_SETS = Object.freeze(["ServerlessSQLDatabaseReadOnly", "ObjectStorageObjectsRead", "ObjectStorageObjectsWrite", "ObjectStorageObjectsDelete"]);
/** What it may do in the backups' bucket: its objects and their listing, and what a file sent in
 *  parts needs (without the right to abort, an interrupted upload leaves its parts behind). */
const BACKUP_ACTIONS = Object.freeze(["s3:ListBucket", "s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts", "s3:ListBucketMultipartUploads"]);
const POLICY_VERSION = "2023-04-17";

/** What this module brings to the clock for the databases of its `scaleway` preset. No key, no
 *  network: a clock asks it of every module it ships, whatever the project. */
export function backupJob() {
  return {
    kind: "snapshot",
    entry: "clock-job.js",
    files: ["clock-job.js", "s3-web.js"],
    secrets: Object.fromEntries(Object.entries(backupFile.secrets).map(([name, s]) => [name, { ...s }])),
    targetShape: ["name", "databaseId", "region", "bucket"],
    targetId: backupFile.snapshot.targetId,
    copiesKept: backupFile.snapshot.copiesKept,
    needs: { ...backupFile.needs },
  };
}

/** Where a database lives, for a verb that changes or destroys it: what the provider said, when
 *  the caller carries it; else looked for, by the database's identifier, in every residency of the
 *  preset, the one where a database of that very name answers. Never a default (rule 1): with a
 *  second residency, the first of the list was asked for a database that lives in the other, and
 *  the refusal that followed named nothing ("is named undefined", review of 19/11/2026). */
async function whereIs(api, database) {
  if (database?.residency) return database.residency;
  for (const r of ctx.preset.residencies) {
    try {
      const d = await api.sql.getDatabase(r.id, database.id);
      if (d?.name === database.name) return r.id;
    } catch (e) {
      // Not there (or refused, as a database that is gone is): the next residency is asked.
      if (e?.code !== EXIT.NOT_FOUND && !e?.permission) throw e;
    }
  }
  throw new ProviderError(EXIT.NOT_FOUND, `${ctx.preset.displayName}: where the database "${database?.name}" lives is not known, and no residency of this provider shows a database of that name under this identifier. Nothing was done.`);
}

/** Where a database lives, as the provider said it: never a default (rule 1). */
function regionOfDatabase(database) {
  if (!database?.residency) throw new ProviderError(EXIT.ERROR, `${ctx.preset.displayName}: where the database "${database?.name}" lives is not known. Nothing was done.`);
  return database.residency;
}

/** The storage of the project's scope, as the account's own key reaches it: the provider takes
 *  the scope after the access key ("key@project", its documentation of the keys of its object
 *  storage, read on 02/10/2026), whatever the key's own default. */
function scopeStorage(scope, region) {
  const k = keys();
  return s3Client({ endpoint: `https://s3.${region}.scw.cloud`, region, forcePathStyle: false, accessKeyId: `${k.accessKeyId}@${scope.id}`, secretAccessKey: k.secretKey, fetchImpl: ctx.fetchImpl });
}

/** What a bucket policy names a bearer by: an application's ID. */
const principalOf = (bearer) => ({ SCW: `application_id:${bearer.id}` });

/** The bearer of the account's own key, which a bucket's policy must name or the harness itself
 *  is kept out of the bucket. An application, as the setup sheet has the key made: a person's own
 *  key is not what the harness is set up with. */
async function managerOf(api) {
  const manager = (await api.account.identity()).bearer;
  if (manager?.type !== "application") throw new ProviderError(EXIT.NOT_CONFIGURED, `${ctx.preset.displayName}: the account's key is borne by a person, not by an application. The backups' bucket names the bearer of the key that manages it: make the key as the setup sheet says. Nothing was made.`, { procedure: `${SETUP}#scaleway` });
  return manager;
}

/** The policy of a backups' bucket: the account's own bearer for everything, the backup's for
 *  its objects, nobody else. Under this provider a bucket's policy is a list of who gets in:
 *  whoever it does not name stays out, whatever rights they hold (a site's key among them). */
function backupPolicy(bucket, manager, backupBearerId) {
  const on = [bucket, `${bucket}/*`];
  return {
    Version: POLICY_VERSION,
    Statement: [
      { Sid: "HypervibeManage", Effect: "Allow", Principal: principalOf(manager), Action: ["s3:*"], Resource: on },
      ...(backupBearerId ? [{ Sid: "HypervibeBackup", Effect: "Allow", Principal: { SCW: `application_id:${backupBearerId}` }, Action: [...BACKUP_ACTIONS], Resource: on }] : []),
    ],
  };
}

const samePolicy = (current, wanted) => {
  try {
    return JSON.stringify(JSON.parse(current)) === JSON.stringify(wanted);
  } catch {
    return false;
  }
};

/** What the provider itself keeps of a database: its own backups, newest first. Never a link. */
async function providerBackups(api, database) {
  const list = await api.sql.listBackups(regionOfDatabase(database), database.id);
  return list.map((b) => ({ createdAt: b.created_at ?? null, status: b.status ?? null, expiresAt: b.expires_at ?? null }));
}

/**
 * Whether the backups' bucket is there, as the account's own key sees it. A refusal (403) is one
 * of three things, told apart by ONE more read, the list of the scope's buckets:
 *   - the list is refused too: the account's key has no right on the storage at all (read on a
 *     real account on 02/10/2026: a key with every other right is answered 403 AccessDenied on
 *     both). Said as that, with the sheet's section: never as a bucket's policy to repair, the
 *     bucket does not even exist;
 *   - the bucket is in the list: its access policy keeps the key out (changed by hand);
 *   - it is not: the name is held outside the scope (bucket names are shared by all the
 *     provider's customers). Deduced, not read on a real account yet.
 */
async function backupBucketThere(storage, bucket, n) {
  const unread = (e) => new ProviderError(EXIT.ERROR, `${ctx.preset.displayName}: the backups' bucket of "${n.project}" could not be looked for (${e?.status ?? e?.message ?? "?"}${e?.s3Code ? ` ${e.s3Code}` : ""}). Nothing was made.`);
  try {
    return await storage.bucketExists(bucket);
  } catch (e) {
    if (e?.status !== 403) throw unread(e);
    let inScope;
    try {
      inScope = (await storage.listBuckets()).some((b) => b.name === bucket);
    } catch (l) {
      if (l?.status !== 403) throw unread(l);
      throw new ProviderError(EXIT.NOT_CONFIGURED, `${ctx.preset.displayName}: the account's key has no right on the storage, where the backups of "${n.project}" go. Its application needs them in every Project of the account: the setup sheet says which ones, and how to give them. Nothing was made.`, { reason: "refused", procedure: `${SETUP}#backup-rights` });
    }
    // Under this provider a bucket's policy is the list of who gets in: one that no longer names
    // the bearer of the account's key keeps the harness itself out (changed by hand in the console).
    if (inScope) throw new ProviderError(EXIT.ERROR, `${ctx.preset.displayName}: the backups' bucket "${bucket}" keeps the account's own key out: its access policy no longer names the application that manages it. The organisation's owner can always edit a bucket's policy in the provider's console: name that application there again, then retry. Nothing was made.`, { procedure: `${SETUP}#backups` });
    throw new ProviderError(EXIT.ERROR, `${ctx.preset.displayName}: the name "${bucket}" is held by someone else at this provider (bucket names are shared by all its customers). Nothing was made.`);
  }
}

/**
 * The key a backup job works with, and what it needs at the provider: the backups' bucket in the
 * project's scope, with its policy; the bearer of the key, with its rights. Found or made. A
 * key's secret is shown once: a key in place is only described, unless `rotate` asks for a new
 * one NEXT TO it (the old ones go once the new one is on the clock: removeBackupAccess with
 * oldKeysOnly). The answer carries the key: it goes to the clock in the same process, never to a
 * command line, and `takeBack()` deletes what the call made when it cannot be filed. It also says
 * the `target` a clock is told of this database, and, with `inspect`, what the provider itself
 * keeps of it.
 */
export async function backupAccess(database, { rotate = false, inspect = false } = {}) {
  managed("backupAccess", "backups");
  const api = apis();
  const { org, scope, n } = await scopeOf(api, database);
  const region = regionOfDatabase(database);
  const bucket = backupBucketOf(n, scope);
  const storage = scopeStorage(scope, region);
  let bearer = await api.account.findApplication(org, n.backupBearer);
  const held = bearer ? await api.account.keysOf(org, bearer.id) : [];
  const newest = held.length ? held.reduce((a, b) => (Date.parse(b.createdAt ?? 0) > Date.parse(a.createdAt ?? 0) ? b : a)) : null;
  let bucketThere = await backupBucketThere(storage, bucket, n);
  const place = () => ({ bucket, residency: region, exists: bucketThere });
  const target = { databaseId: database.id, region, bucket };
  if (inspect || (held.length > 0 && bucketThere && !rotate)) {
    return { scope: scope.id, existing: held.length > 0, expiresAt: newest?.expiresAt ?? null, previousKeys: held.length, target, place: place(), ...(inspect ? { providerBackups: await providerBackups(api, database) } : {}), values: {}, takeBack: async () => {} };
  }
  const undo = [];
  const takeBack = async () => {
    for (const step of undo.splice(0).reverse()) await step().catch(() => {});
  };
  try {
    const manager = await managerOf(api);
    if (!bearer) {
      bearer = await api.account.createApplication(org, n.backupBearer, `Hypervibe: the backups of the project ${n.project} (it reads the database's backups and writes in their bucket)`);
      undo.push(() => api.account.deleteApplication(bearer.id));
    }
    if (bearer.id === manager.id) throw new ProviderError(EXIT.ERROR, `"${n.backupBearer}" is the bearer of the account's own key: a backup's access never touches it.`);
    const rules = [{ permission_set_names: [...BACKUP_SETS], project_ids: [scope.id] }];
    const policy = await api.account.findPolicy(org, n.backupPolicy);
    if (!policy) {
      const made = await api.account.createPolicy({ organizationId: org, name: n.backupPolicy, description: `Hypervibe: the backups of ${n.project}, in its project only`, applicationId: bearer.id, rules });
      undo.push(() => api.account.deletePolicy(made.id));
    } else {
      if (policy.application_id !== bearer.id) await api.account.attachPolicy(policy.id, bearer.id);
      const current = await api.account.rulesOf(policy.id);
      const set = (a) => JSON.stringify([...(a ?? [])].sort());
      const same = current.length === 1 && set(current[0].permission_set_names) === set(rules[0].permission_set_names) && set(current[0].project_ids) === set(rules[0].project_ids);
      if (!same) await api.account.setRules(policy.id, rules);
    }
    if (!bucketThere) {
      try {
        await storage.createBucket(bucket, { locationConstraint: region });
      } catch (e) {
        if (e?.s3Code === "BucketAlreadyExists") throw new ProviderError(EXIT.ERROR, `${ctx.preset.displayName}: the name "${bucket}" is held by someone else at this provider (bucket names are shared by all its customers). Nothing was made.`);
        throw new ProviderError(EXIT.ERROR, `${ctx.preset.displayName}: the backups' bucket "${bucket}" could not be created (${e?.status ?? e?.message ?? "?"}${e?.s3Code ? ` ${e.s3Code}` : ""}).`);
      }
      bucketThere = true;
      // An empty bucket this call made goes back with it; one that holds a copy never does.
      undo.push(() => storage.deleteBucket(bucket));
    }
    // The bucket's policy, whole: this bucket is the harness's own, and it names two bearers.
    const wanted = backupPolicy(bucket, manager, bearer.id);
    if (!samePolicy(await storage.getBucketPolicy(bucket), wanted)) await storage.putBucketPolicy(bucket, wanted);
    const expiresAt = await api.account.keyExpiry(org);
    const k = await api.account.createKey({ applicationId: bearer.id, description: `Hypervibe: backups of ${n.project}, ${new Date().toISOString().slice(0, 10)}`, expiresAt, defaultProjectId: scope.id });
    undo.push(() => api.account.deleteKey(k.accessKey));
    return { scope: scope.id, existing: false, expiresAt: k.expiresAt ?? expiresAt, previousKeys: held.length, target, place: place(), values: { accessKey: k.accessKey, secretKey: k.secretKey }, takeBack };
  } catch (e) {
    await takeBack();
    throw e;
  }
}

/** The backup's keys, or all but the newest (`oldKeysOnly`, after a rotation, once the new one is
 *  on the clock). Without it: the keys, the bearer and its rights, and its line in the bucket's
 *  policy. NEVER the bucket nor a copy in it: the backups outlive the key, and the database. */
export async function removeBackupAccess(database, { oldKeysOnly = false } = {}) {
  managed("removeBackupAccess", "backups");
  const api = apis();
  // The bearer is the organisation's, found by the project's name: it is removed even when the
  // database, or the whole scope it lived in, is no longer at the provider.
  const n = namesOf(database.project ?? database.name);
  const org = await organisation(api);
  const bearer = await api.account.findApplication(org, n.backupBearer);
  if (!bearer) return { removed: [], kept: [] };
  const manager = await managerOf(api);
  if (bearer.id === manager.id) throw new ProviderError(EXIT.ERROR, `"${n.backupBearer}" is the bearer of the account's own key: nothing was removed.`);
  const held = [...(await api.account.keysOf(org, bearer.id))].sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")));
  const doomed = oldKeysOnly ? held.slice(0, -1) : held;
  const removed = [];
  for (const k of doomed) {
    await api.account.deleteKey(k.accessKey);
    removed.push(k.accessKey);
  }
  const kept = held.filter((k) => !doomed.includes(k)).map((k) => k.accessKey);
  if (oldKeysOnly) return { removed, kept };
  const policy = await api.account.findPolicy(org, n.backupPolicy);
  if (policy) await api.account.deletePolicy(policy.id);
  await api.account.deleteApplication(bearer.id);
  removed.push(n.backupBearer);
  // The bucket stays, and so do its copies: only the account's own bearer is named there now.
  // (Where the database lived is what says where its bucket is: without it, the bucket is left
  // as it is, its policy naming a bearer that no longer exists.)
  const scope = database?.residency ? await api.account.findProject(org, n.scope) : null;
  if (scope) {
    const bucket = backupBucketOf(n, scope);
    const storage = scopeStorage(scope, database.residency);
    if (await storage.bucketExists(bucket).catch(() => false)) {
      await storage.putBucketPolicy(bucket, backupPolicy(bucket, manager, null)).catch(() => {});
      kept.push(bucket);
    }
  }
  return { removed, kept };
}

// ── a copy put back into a NEW database (what a clock that runs images is handed) ──────────
/** PostgreSQL's official image a copy goes back in with, by the version of pg_dump that made the
 *  copy, designated by its digest (a name can be moved to another image, a digest cannot). Only
 *  what was tried for real is here: 16, the version of the provider's exports, run on a real
 *  account on 03/10/2026 (its pg_restore is 16.15, the version of the copy's pg_dump, and the image
 *  downloads over HTTPS by itself). Another version is refused (6), with the procedure by hand. */
const RESTORE_IMAGES = Object.freeze({
  16: "docker.io/library/postgres@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea",
});
/** What a pass that puts a copy back may last, and how long the link to the copy lives: the
 *  provider checks a link when it is used, and the pass uses it as it starts. */
const RESTORE_SECONDS = 3600;
const LINK_SECONDS = 1800;
/** How the scope of a database put back from a copy describes itself: the module recognises its
 *  own by it, and removes the scope with the database (nothing else is ever there). */
const RESTORED = "Hypervibe: a database restored from a backup";
/** The names a pass reads its two secrets under: the link to the copy, the new database's
 *  connection. */
const RESTORE_FROM = "HV_RESTORE_FROM";
const RESTORE_INTO = "HV_RESTORE_INTO";

/**
 * What the pass runs, in the image's own shell. The copy streams from its link through pg_restore,
 * which turns it into SQL, into psql, without a file in between, and goes in as ONE transaction
 * that the pass commits only once the copy was downloaded and read whole (else it rolls back), and
 * that an error of the database stops (ON_ERROR_STOP): a pass that did not end well wrote nothing.
 * What is the provider's or the old database's (owners, rights, comments, publications,
 * subscriptions, security labels, tablespaces) stays out: the new database is reached by its own
 * connection.
 * The settings the copy's header opens a session with (an empty search_path, row_security off, no
 * statement timeout) are made LOCAL to that transaction, and the session is RESET once it has
 * ended: this provider hands a client's server connection to the next client as it was left. Seen
 * for real on 03/10/2026: pg_restore run against the database directly left them there, and every
 * connection after it, a new key included, found no table by its bare name.
 * A database just made may take a moment to accept its connection (the backup trial of 02/10/2026
 * waited up to two minutes for one): the pass asks it a question first, every five seconds for two
 * minutes. The verdict comes first, in the clock's form (`hv <job> failed: <cause>`), and the exit
 * code decides: 0 restored, 2 the copy could not be downloaded, 3 the new database did not answer,
 * 4 the copy could not be read or did not go in. Nothing it prints carries a secret: the
 * download's own messages (which would name the link) stay in a file, only an HTTP status comes
 * out of it. No "$(" anywhere: the provider rewrites $(NAME) in what a pass runs.
 */
const RESTORE_SCRIPT = [
  "cd /tmp || exit 9",
  `N=0; until psql -Atq -d "$${RESTORE_INTO}" -c "SELECT 1" >/dev/null 2>c.err; do N=\`expr $N + 1\`; if [ "$N" -ge 24 ]; then E=\`head -c 300 c.err | tr -cd 'A-Za-z0-9 ,.:;()_/-' | cut -c1-150\`; echo "hv restore failed: the new database did not answer ($E), nothing was written" >&2; exit 3; fi; sleep 5; done`,
  `{ echo "BEGIN;"; { wget -q -T 120 -O - "$${RESTORE_FROM}" 2>w.err; echo $? > w.code; } | pg_restore --no-owner --no-privileges --no-comments --no-publications --no-subscriptions --no-security-labels --no-tablespaces --file=- 2>r.err; echo $? > r.code; if [ "\`cat r.code\`" = 0 ] && [ "\`cat w.code\`" = 0 ]; then echo "COMMIT;"; else echo "ROLLBACK;"; fi; echo "RESET ALL;"; } | sed -E "1,/^(CREATE|ALTER|COPY|COMMENT) /{s/^SET ([a-z_]+) = /SET LOCAL \\1 = /;s/set_config\\('search_path', '', false\\)/set_config('search_path', '', true)/;}" | psql -X -q -v ON_ERROR_STOP=1 -d "$${RESTORE_INTO}" >/dev/null 2>p.err`,
  "P=$?",
  "W=`cat w.code 2>/dev/null || echo 9`",
  "R=`cat r.code 2>/dev/null || echo 9`",
  `if [ "$W" != 0 ]; then H=\`grep -o 'HTTP/1.[01] [0-9][0-9][0-9]' w.err | head -1 | cut -c10-12\`; echo "hv restore failed: the copy could not be downloaded (wget $W\${H:+, HTTP $H}), nothing was written" >&2; exit 2; fi`,
  `if [ "$P" != 0 ]; then E=\`grep -m1 'ERROR' p.err | tr -cd 'A-Za-z0-9 ,.:;()_/-' | cut -c1-150\`; echo "hv restore failed: the copy did not go in, nothing was written ($E)" >&2; exit 4; fi`,
  `if [ "$R" != 0 ]; then E=\`grep -m1 -i 'error' r.err | tr -cd 'A-Za-z0-9 ,.:;()_/-' | cut -c1-150\`; echo "hv restore failed: the copy could not be read, nothing was written ($E)" >&2; exit 4; fi`,
  'echo "hv restore ok" >&2',
  "exit 0",
].join("\n");

/** What the start of a copy says of itself, read the way pg_restore reads it: PostgreSQL's own
 *  ("custom") format begins with PGDMP and the archive's version, then a header that holds the
 *  database's name and two versions, the server's and pg_dump's. Never a value of the data.
 *  @returns {{ok: true, archive: string, database: string|null, server: string|null, madeBy: string|null}|{ok: false, why: string}} */
export function readArchiveHeader(bytes) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? []);
  const no = (why) => ({ ok: false, why });
  if (b.length < 11 || b.subarray(0, 5).toString("latin1") !== "PGDMP") return no("it does not start the way PostgreSQL's own format does");
  const [vmaj, vmin, vrev, intSize, , format] = [b[5], b[6], b[7], b[8], b[9], b[10]];
  if (format !== 1) return no(`it is not in the custom format (format ${format})`);
  if (!(intSize >= 1 && intSize <= 8)) return no("its integers cannot be read");
  let at = 11;
  // An integer: a sign byte, then its bytes, the lowest first. A string: its length, then itself.
  const readInt = () => {
    if (at + 1 + intSize > b.length) throw new Error("short");
    let v = 0;
    for (let i = 0; i < intSize; i += 1) v += b[at + 1 + i] * 2 ** (8 * i);
    const negative = b[at] !== 0;
    at += 1 + intSize;
    return negative ? -v : v;
  };
  const readStr = () => {
    const length = readInt();
    if (length < 0) return null;
    if (at + length > b.length) throw new Error("short");
    const s = b.subarray(at, at + length).toString("utf8");
    at += length;
    return s;
  };
  try {
    // The compression: its algorithm in one byte from archive 1.15 (PostgreSQL 16), its level before.
    if (vmaj > 1 || (vmaj === 1 && vmin >= 15)) at += 1;
    else readInt();
    for (let i = 0; i < 7; i += 1) readInt(); // the moment it was made
    const database = readStr();
    const server = readStr();
    const madeBy = readStr();
    return { ok: true, archive: `${vmaj}.${vmin}.${vrev}`, database, server, madeBy };
  } catch {
    return no("its header is cut short");
  }
}

// The name a copy goes back under, and how the facade knows such a database again: one rule for
// every module that makes one (scripts/db/restored.mjs), the export's restoration included.
export { isRestoredDatabase, restoredNameOf };

/** A scope made for a database alone, removed once it is empty: the provider refuses a scope that
 *  still holds something, and a database it is deleting holds it a moment (a minute at most). */
async function removeScope(api, scope, { tries = 30, every = 2000 } = {}) {
  const waited = Math.round((tries * every) / 1000);
  for (let i = 0; i < tries; i += 1) {
    try {
      await api.account.deleteProject(scope.id);
      return { removed: true };
    } catch (e) {
      const busy = e?.httpStatus === 412 || e?.status === 412 || /not empty|still in use|precondition/i.test(String(e?.message ?? ""));
      if (!busy) return { removed: false, why: String(e?.message ?? e).slice(0, 160) };
      await new Promise((resolve) => setTimeout(resolve, every));
    }
  }
  return { removed: false, why: `it still held something after ${waited >= 120 ? `${Math.round(waited / 60)} minutes` : waited === 60 ? "a minute" : `${waited} s`}` };
}

/** How long a wait for a scope to empty lasts: `tries` asks, every two seconds unless the module
 *  was configured otherwise (`pollSeconds`). */
const waitOf = (tries) => ({ tries, every: (ctx.pollSeconds ?? 2) * 1000 });

/** The copies the clock's backup made of the database, in their bucket, newest first. A read:
 *  nothing is made, no link given. */
export async function listBackups(database) {
  managed("listBackups", "backups");
  const api = apis();
  const { scope, n } = await scopeOf(api, database);
  const region = regionOfDatabase(database);
  const bucket = backupBucketOf(n, scope);
  const storage = scopeStorage(scope, region);
  if (!(await backupBucketThere(storage, bucket, n))) return { place: null, copies: [] };
  const copies = (await storage.listObjects(bucket))
    .map((o) => ({ name: o.key, size: o.size, createdAt: o.lastModified ?? null }))
    .sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")) || b.name.localeCompare(a.name));
  return { place: { bucket, residency: region }, copies };
}

/**
 * What a clock that runs images is handed to put ONE copy back into a NEW database. Made here: the
 * new database, in a scope of its own (`hypervibe-<project>-r<minute>`) with the bearer of its
 * connection, and a link to that one copy that expires. Nothing of the project's database or of
 * its scope is touched. The answer carries two secrets (the link, the new connection): it goes to
 * the clock in the same process, never to a command line, and `takeBack()` removes all that was
 * made when the pass wrote nothing.
 */
export async function restoreJob(database, { copy, now = new Date() } = {}) {
  managed("restoreJob", "restore");
  if (!(typeof copy === "string" && copy)) throw new ProviderError(EXIT.ERROR, "Which copy goes back: its name, as the list of the backups gives it. Nothing was made.");
  const api = apis();
  const { org, scope, n } = await scopeOf(api, database);
  const region = regionOfDatabase(database);
  const where = ctx.preset.residencies.find((r) => r.id === region);
  if (!where) throw unsupported("postgres", `a database put back in "${region}"`, `${SETUP}#residencies`);
  const bucket = backupBucketOf(n, scope);
  const storage = scopeStorage(scope, region);
  if (!(await backupBucketThere(storage, bucket, n))) {
    throw new ProviderError(EXIT.NOT_FOUND, `${ctx.preset.displayName}: "${n.project}" has no backups' bucket: the clock never made a copy of it, there is nothing to put back. Nothing was made.`);
  }
  const found = (await storage.listObjects(bucket)).find((o) => o.key === copy);
  if (!found) throw new ProviderError(EXIT.NOT_FOUND, `${ctx.preset.displayName}: no copy named "${copy}" in the backups' bucket of "${n.project}" (its list comes without --copy). Nothing was made.`);
  const head = readArchiveHeader(await storage.getObject(bucket, copy, { bytes: 1024 }));
  if (!head.ok) throw new ProviderError(EXIT.ERROR, `${ctx.preset.displayName}: "${copy}" is not an export of PostgreSQL in its own format (${head.why}). Nothing was made.`, { procedure: `${SETUP}#restore` });
  const image = RESTORE_IMAGES[Number(/^(\d+)/.exec(head.madeBy ?? "")?.[1] ?? 0)];
  if (!image) {
    throw unsupported("postgres", `putting back a copy made by PostgreSQL ${head.madeBy ?? "(version unread)"}: the harness has tried PostgreSQL ${Object.keys(RESTORE_IMAGES).join(", ")} only`, `${SETUP}#restore`);
  }
  // A NEW database, under a name of its own, in a scope of its own: never over anything.
  const rn = namesOf(restoredNameOf(n.project, now));
  if (await api.account.findProject(org, rn.scope)) {
    throw new ProviderError(EXIT.ERROR, `${ctx.preset.displayName}: "${rn.scope}" already exists, and a copy is never put back over anything: ask again in a minute (the name carries the minute). Nothing was made.`);
  }
  let made = null;
  /** Everything this call made, found by its names (what was not made is simply not found). */
  const takeBack = async () => {
    const left = [];
    if (!made) return { left };
    const scopeMade = made;
    made = null;
    const there = await api.sql.listDatabases(where.id, scopeMade.id, rn.database).catch(() => []);
    for (const d of there.filter((x) => x.name === rn.database)) await api.sql.deleteDatabase(where.id, d.id).catch((e) => left.push(`the database ${rn.database} (${e.message})`));
    const policy = await api.account.findPolicy(org, rn.policy).catch(() => null);
    if (policy) await api.account.deletePolicy(policy.id).catch((e) => left.push(`the policy ${rn.policy} (${e.message})`));
    const app = await api.account.findApplication(org, rn.bearer).catch(() => null);
    if (app) await api.account.deleteApplication(app.id).catch((e) => left.push(`the application ${rn.bearer} (${e.message})`));
    const gone = await removeScope(api, scopeMade);
    if (!gone.removed) left.push(`the scope ${rn.scope} (${gone.why})`);
    return { left };
  };
  try {
    made = await api.account.createProject(org, rn.scope, `${RESTORED} of ${n.project} (${copy}). Managed by the harness, not by hand.`);
    const { database: fresh, connection } = await makeDatabase(api, { org, scope: made, n: rn, where, fresh: true });
    const link = storage.presignGet(bucket, copy, { expiresSeconds: LINK_SECONDS });
    return {
      database: fresh,
      image,
      command: ["sh", "-c", RESTORE_SCRIPT],
      secrets: { [RESTORE_FROM]: link, [RESTORE_INTO]: connection },
      connection,
      seconds: RESTORE_SECONDS,
      copy: { name: copy, size: found.size, madeBy: head.madeBy },
      takeBack,
    };
  } catch (e) {
    await takeBack();
    throw e;
  }
}

// ── the data plane, for the harness ─────────────────────────────────────────
/** The PostgreSQL protocol, TLS checked: the password goes to the host the connection names,
 *  and only inside the protocol.
 *  @returns {import("../../contract.mjs").Executor} */
export function executor(connectionUrl, opts = {}) {
  ready();
  return pgExecutor(connectionUrl, { queryTimeoutMs: opts.queryTimeoutMs ?? 120000, connectTimeoutMs: opts.connectTimeoutMs ?? 30000 });
}

/** What a project installs to reach the database, and the file that opens the connection. */
export function driver() {
  return {
    packages: ["pg"],
    devPackages: ["@types/pg"],
    clientFile: "scripts/db/providers/postgres/client/index.ts",
    versions: { pg: "^8.13.0", "@types/pg": "^8.11.10" },
    orm: "drizzle-orm/node-postgres",
    notes: [
      "A serverless host opens one pool per instance: the client file keeps it small (a few connections) and reuses it between requests.",
      "The connection carries sslmode=require: the pg driver then checks the server's certificate.",
      ...(ctx.presetName === "scaleway" ? ["No temporary tables and no session settings to rely on at this provider (connection pooling): set what a statement needs inside its transaction (SET LOCAL), never for the session. A session setting can also stay on the server connection and reach the NEXT client, until the database sleeps (seen for real on 03/10/2026)."] : []),
    ],
  };
}

// ── what the plan allows, in ONE place, dated (rule 6) ──────────────────────
export function limits() {
  ready();
  if (!ctx.preset) {
    return { checkedOn: null, plan: "unknown", perDatabase: {}, perAccount: {}, idleAfterSeconds: null, computeHoursPerAwakeHour: null, atCeiling: null, note: "Reached by its connection alone: the harness does not know this provider's plan." };
  }
  const p = ctx.preset.plan;
  return { ...p, perDatabase: { ...p.perDatabase }, perAccount: { ...p.perAccount }, price: { ...p.price } };
}

// ── out of service, and gone ────────────────────────────────────────────────
/** Out of service, its data kept. The provider cannot rename a database: it is taken out of
 *  service by retiring every key of its bearer (nothing connects any more), and it sleeps by
 *  itself after 5 minutes. Its backups stay for 7 days, and so does the data, until destroyed. */
export async function archiveDatabase(database) {
  managed("archiveDatabase", "bring-your-own");
  const api = apis();
  const { org, n } = await scopeOf(api, database);
  const errors = [];
  const app = await api.account.findApplication(org, n.bearer);
  let retired = 0;
  if (app) {
    for (const k of await api.account.keysOf(org, app.id)) {
      try {
        await api.account.deleteKey(k.accessKey);
        retired += 1;
      } catch (e) {
        errors.push(`a key could not be retired (${e.message})`);
      }
    }
  }
  try {
    await api.sql.updateDatabase(await whereIs(api, database), database.id, { cpuMin: 0 });
  } catch (e) {
    errors.push(`its minimum compute could not be set to zero (${e.message})`);
  }
  return { archived: errors.length === 0, renamedTo: null, suspended: errors.length === 0, keysRetired: retired, errors };
}

/** The bucket of the backups, emptied then deleted, with the account's own key (the bucket's
 *  policy names its bearer for everything). A copy that resists keeps the bucket: said, never
 *  counted as gone. */
async function destroyBackupBucket(storage, bucket) {
  const listed = await storage.listObjects(bucket);
  let objectsDeleted = 0;
  const failed = [];
  for (const o of listed) {
    try {
      await storage.deleteObject(bucket, o.key);
      objectsDeleted += 1;
    } catch (e) {
      failed.push(o.key);
    }
  }
  if (failed.length) return { destroyed: false, objectsDeleted, why: `${failed.length} cop${failed.length > 1 ? "ies" : "y"} could not be deleted (${failed.slice(0, 3).join(", ")})` };
  try {
    await storage.deleteBucket(bucket);
  } catch (e) {
    return { destroyed: false, objectsDeleted, why: `the emptied bucket could not be deleted (${e?.status ?? e?.message ?? "?"}${e?.s3Code ? ` ${e.s3Code}` : ""})` };
  }
  return { destroyed: true, objectsDeleted };
}

/** With the provider's backups. Only if `confirm` is the exact name, and after a backup of the
 *  data or the person's explicit refusal of one (rule 3). Its bearer and policy go with it, and
 *  the bearer of its weekly export with its keys when the project had one (exportAccess). The
 *  copies the clock made, kept apart in their bucket, stay, unless `withBackups` (amendment of
 *  21/11/2026: /delete-project, which showed them to the person before asking): the bucket is then
 *  emptied and deleted, and the project's scope with it once nothing is left in it (the provider
 *  refuses a scope that still holds something: the site's registry and namespace take some
 *  minutes to leave, and are waited for; a bucket still there is not, it is said at once). */
export async function destroyDatabase(database, { confirm, backedUp, withBackups = false } = {}) {
  managed("destroyDatabase", "bring-your-own");
  if (confirm !== database.name) throw new ProviderError(EXIT.ERROR, `Refused: destroying "${database.name}" needs its exact name repeated (confirm).`);
  if (backedUp !== true && backedUp !== "refused") throw new ProviderError(EXIT.ERROR, `Refused: "${database.name}" is only destroyed after a backup of its data, or the person's explicit refusal of one.`);
  const api = apis();
  const region = await whereIs(api, database);
  const current = await api.sql.getDatabase(region, database.id);
  // The id must be the one of THIS database: an id copied from another line would destroy someone else's.
  if (current?.name !== database.name) throw new ProviderError(EXIT.ERROR, `Refused: the database ${database.id} is named "${current?.name}", not "${database.name}".`);
  await api.sql.deleteDatabase(region, database.id);
  // What goes with the database is found by its names, which need no call; a lookup that failed is
  // said in `left`, never taken for "nothing left" (rule 5; revue finale, 2.7). The policy and the
  // bearers live at the organisation's level: even a scope removed by hand leaves them in place.
  const n = namesOf(database.project ?? database.name);
  const left = [];
  let org = null;
  let scope = null;
  try {
    org = await organisation(api);
  } catch (e) {
    left.push(`the connection's bearer ${n.bearer} and its policy, the backup's bearer ${n.backupBearer}, the export's bearer ${n.exportBearer}, and the backups' bucket hv-backups-${n.project}-*, if they exist: none could be looked for (${e?.message ?? e}); look for them in the console`);
  }
  if (org) {
    try {
      scope = await api.account.findProject(org, n.scope);
    } catch (e) {
      left.push(`the backups' bucket hv-backups-${n.project}-*, if it exists (the scope ${n.scope} could not be read: ${e?.message ?? e}): the copies in it are never removed`);
    }
  }
  let backups = null;
  let bucketUnknown = false;
  let exportRemoved = [];
  if (org) {
    const unread = (what) => (e) => {
      left.push(`${what}, if it exists (it could not be looked for: ${e?.message ?? e})`);
      return null;
    };
    const policy = await api.account.findPolicy(org, n.policy).catch(unread(`the policy ${n.policy}`));
    if (policy) await api.account.deletePolicy(policy.id).catch((e) => left.push(`the policy ${n.policy} (${e.message})`));
    const app = await api.account.findApplication(org, n.bearer).catch(unread(`the application ${n.bearer}`));
    if (app) await api.account.deleteApplication(app.id).catch((e) => left.push(`the application ${n.bearer} (${e.message})`));
    // The key of its backup job goes too: nothing is left to back up. The copies already made
    // stay in their bucket: they are all that remains of the data, and only the person removes them.
    try {
      await removeBackupAccess({ ...database, residency: region });
    } catch (e) {
      left.push(`the backup's bearer ${n.backupBearer} (${e.message})`);
    }
    // The export's read-only key (exportAccess), made when the project exports its data every
    // week: it reads a database that is gone, and its bearer would outlive it at the organisation.
    // Removed whether or not the project had an export (none: nothing, no error).
    try {
      exportRemoved = (await dropExportAccess(api, org, n)).removed;
    } catch (e) {
      left.push(`the export's bearer ${n.exportBearer} and its keys, if they exist (${e?.message ?? e}): delete them in the console, IAM, Applications`);
    }
    // Named whenever that bucket exists, whether or not a key was still there to remove: a backup
    // switched off long ago left its copies too, and nothing else would say where they are.
    // A bucket that could not be looked for is never taken for no bucket: copies of the data may
    // still be in it, and the answer is all that would say so.
    const bucket = scope ? backupBucketOf(n, scope) : null;
    if (bucket) {
      const storage = scopeStorage(scope, region);
      let there = null;
      try {
        there = await storage.bucketExists(bucket);
      } catch (e) {
        bucketUnknown = true;
        left.push(`the backups' bucket ${bucket}, if it exists (it could not be looked for: ${e?.status ?? e?.message ?? "?"}${e?.s3Code ? ` ${e.s3Code}` : ""}): the copies in it ${withBackups ? "were not deleted" : "are never removed"}`);
      }
      if (there && !withBackups) backups = { bucket, kept: true };
      else if (there) {
        let gone;
        try {
          gone = await destroyBackupBucket(storage, bucket);
        } catch (e) {
          gone = { destroyed: false, objectsDeleted: 0, why: `its copies could not be listed (${e?.status ?? e?.message ?? "?"}${e?.s3Code ? ` ${e.s3Code}` : ""})` };
        }
        if (gone.destroyed) backups = { bucket, destroyed: true, objectsDeleted: gone.objectsDeleted };
        else {
          backups = { bucket, kept: true, objectsDeleted: gone.objectsDeleted, error: gone.why };
          left.push(`the backups' bucket ${bucket} (${gone.why}): empty it and delete it in the console`);
        }
      }
    }
  }
  // A database put back from a copy lived in a scope made for it alone: the scope goes with it.
  // A project's own scope goes only with its backups (`withBackups`), last of what the module
  // removes, and only once nothing is left in it: the provider refuses a scope that still holds
  // something, and a bucket still there (a bucket of the files that resisted, the backups' own) is
  // said at once rather than waited for.
  let scopeRemoved = false;
  let scopeHeld = null;
  const restored = String(scope?.description ?? "").startsWith(RESTORED);
  if (scope && !backups && restored) {
    const gone = await removeScope(api, scope, waitOf(30));
    if (gone.removed) scopeRemoved = true;
    else left.push(`the scope ${scope.name}, made for this database alone (${gone.why}): it holds nothing else, delete it in the console`);
  } else if (scope && withBackups && !restored && !(backups && !backups.destroyed) && !bucketUnknown) {
    let buckets = null;
    try {
      buckets = (await scopeStorage(scope, region).listBuckets()).map((b) => b.name);
    } catch (e) {
      left.push(`the project ${scope.name} of the account, if nothing is left in it (what it holds could not be read: ${e?.status ?? e?.message ?? "?"}): delete it in the console, Settings, Delete Project`);
    }
    if (buckets && buckets.length) {
      const line = `the project ${scope.name} of the account: it still holds the bucket${buckets.length > 1 ? "s" : ""} ${buckets.join(", ")}; once ${buckets.length > 1 ? "they are" : "it is"} gone, delete it in the console, Settings, Delete Project`;
      left.push(line);
      // The same, for a caller that removes those buckets afterwards (/delete-project destroys the
      // weekly exports' bucket once the database is gone): it takes this line back, never guessed
      // from its words.
      scopeHeld = { scope: scope.name, buckets: [...buckets], line };
    } else if (buckets) {
      // The site's registry and namespace, deleted a moment ago, take some minutes to leave.
      const gone = await removeScope(api, scope, waitOf(150));
      if (gone.removed) scopeRemoved = true;
      else left.push(`the project ${scope.name} of the account (${gone.why}): once it shows no resource, delete it in the console, Settings, Delete Project`);
    }
  }
  return { destroyed: true, copiesDestroyed: 0, backupsDestroyed: "the provider's own, with the database", ...(backups ? { backups } : {}), ...(scopeRemoved ? { scopeRemoved: scope.name } : {}), ...(scopeHeld ? { scopeHeld } : {}), ...(exportRemoved.length ? { exportAccessRemoved: exportRemoved } : {}), left };
}

// ── the account ─────────────────────────────────────────────────────────────
/** An API key belongs to ONE organisation: nothing to choose, nothing to record. */
export async function scope() {
  managed("scope", "bring-your-own");
  const org = await organisation(apis());
  return { settled: true, source: "key", id: org, candidates: [], note: "An API key belongs to one organisation of the account: the one read." };
}

/** Whether a connection host is this provider's, WITHOUT any request. Without a preset, any
 *  PostgreSQL host is: the database is reached by its connection, whoever keeps it. */
export function ownsHost(host) {
  ready();
  if (!ctx.preset) return true;
  return ctx.preset.host.test(String(host ?? "").toLowerCase());
}

/** The database a connection host belongs to (adopting a project that already has one). */
export async function findDatabaseByHost(host) {
  ready();
  if (!ctx.preset) return null;
  const m = ctx.preset.host.exec(String(host ?? "").toLowerCase());
  if (!m) return null;
  const api = apis();
  let d;
  try {
    d = await api.sql.getDatabase(m[2], m[1]);
  } catch (e) {
    if (e.code === EXIT.NOT_FOUND) return null;
    // A database deleted, or one of another organisation, answers 403 when read by its id, not
    // 404 (live test of 23/09/2026). The organisation's list decides: absent from it, no
    // database of this account answers on that host; listed, the refusal is a real one.
    if (e.permission && !(await api.sql.listDatabasesInOrganization(m[2], await organisation(api))).some((x) => x.id === m[1])) return null;
    throw e;
  }
  const org = await organisation(api);
  const owner = (await api.account.listProjects(org)).find((p) => p.id === d.project_id);
  return toDatabase(projectOfScope(owner?.name, d.name), d);
}

// ── the common verbs ────────────────────────────────────────────────────────
export function requirements() {
  ready();
  return {
    clis: [],
    secrets: ctx.preset ? [{ ...ctx.preset.secret, rights: (ctx.preset.keyRights ?? []).map((r) => r.set), procedure: `${SETUP}#rights` }] : [],
  };
}

function whyNot(e) {
  if (e?.code === EXIT.NOT_CONFIGURED || e?.code === EXIT.NOT_FOUND) return "no-key";
  if (e?.httpStatus === 401 || e?.httpStatus === 403 || e?.status === 401 || e?.status === 403 || e?.permission) return "refused";
  return "unreachable";
}

export async function status() {
  ready();
  if (!ctx.preset) {
    return { signedIn: false, reason: "unmanaged", account: null, detail: "No provider API here: the database is reached by its connection (DATABASE_URL) alone." };
  }
  try {
    const org = await organisation(apis());
    // What the key may do is read too, never supposed (19/11/2026): a key filed for the storage
    // answered here "signed in" and was refused at the first database.
    const rights = ctx.preset.keyRights ? await keyReadiness(apis().account, ctx.preset.keyRights, `${SETUP}#rights`) : {};
    return { signedIn: true, account: `organisation ${org}`, organisation: org, organisationSource: "key", ...rights };
  } catch (e) {
    if (e.code === EXIT.LOCKED || e.code === EXIT.EXPIRED) throw e;
    return { signedIn: false, reason: whyNot(e), account: null, detail: e.message };
  }
}

/** What each database weighs and does, against the plan. Billed by use: no ceiling applies. */
export async function quotas() {
  managed("quotas", "bring-your-own");
  const { databases, organisation: org } = await listDatabases();
  const api = apis();
  const cap = limits();
  const out = [];
  for (const d of databases) {
    let stored = null;
    let unread = false;
    let state = null;
    try {
      const full = await api.sql.getDatabase(d.residency, d.id);
      state = { status: full.status, started: full.started === true, cpuCurrent: full.cpu_current ?? null, cpuMax: full.cpu_max ?? null };
      const last = (await api.sql.listBackups(d.residency, d.id))[0];
      stored = last?.db_size != null ? Number(last.db_size) / 1073741824 : null;
    } catch {
      unread = true;
    }
    out.push({ name: d.name, id: d.id, residency: d.residency, unread, storageGB: stored, computeHours: null, egressGB: null, awakeHours: null, period: null, ...(state ?? {}) });
  }
  return {
    provider: "postgres",
    preset: ctx.presetName,
    checkedOn: cap.checkedOn,
    plan: cap.plan,
    planName: cap.plan === "pay-as-you-go" ? "Pay-as-you-go" : null,
    ceilingsApply: false,
    organisation: org,
    account: { databases: databases.length, databasesMax: cap.perAccount.databases },
    databases: out,
    ceilings: cap.perDatabase,
    price: cap.price,
    note: "Billed by use: compute only while awake (at least one vCPU), storage always. The size is the one of the latest backup.",
  };
}

/** The lines for a project's CLAUDE.md, built from limits(): no number typed twice. */
export function rules() {
  ready();
  if (!ctx.preset) return [];
  const cap = limits();
  const idleMinutes = Math.round(cap.idleAfterSeconds / 60);
  const perHour = cap.price.perAwakeHour.toFixed(2).replace(".", ",");
  const perMonth = Math.round(cap.price.perAwakeHour * 730);
  return [
    {
      // Written into a project's CLAUDE.md, hence in French; every number of the plan comes from
      // limits(). Points (1) and (3) follow what was measured on a database that sleeps
      // when idle (mail of 22/10/2026, the corrective 3.4.16 / 2.4.15, reported in R5c), as the
      // database rule of the default provider does: `findFirst` without columns, and a page's
      // `revalidate` that protects nothing once its tree reads the request.
      id: "db-awake-cost",
      scope: "project",
      text: `Lectures en base : la base (${ctx.preset.displayName}) se met en veille après ${idleMinutes} min sans requête et n'est facturée en calcul que pendant l'éveil, au moins ${perHour} € de l'heure (1 vCPU minimum) : une base que quelque chose sollicite plus souvent que toutes les ${idleMinutes} min reste éveillée en permanence et coûte environ ${perMonth} € par mois, sans aucun visiteur. Dans tout code qui lit en base : (1) ne sélectionner que les colonnes réellement affichées : jamais de \`findFirst\`, de \`findMany\` ni de \`.select()\` sans liste de colonnes (\`columns: {...}\`, ou un objet dans \`.select({...})\`), même pour vérifier un seul champ comme un propriétaire, et toujours borner une liste par un \`limit\` ; (2) préférer un événement ou un rafraîchissement déclenché par l'utilisateur au polling, et si le polling est inévitable, l'arrêter dès qu'il n'y a plus rien en cours (\`refetchInterval\` en fonction qui renvoie \`false\`) et ne jamais descendre sous 30 s au repos ; (3) mettre en cache la LECTURE, pas la page : \`unstable_cache(fn, [clé], { tags: [tag], revalidate: 3600 })\` (Next 15 et 16), ou en Next 16 \`'use cache'\` avec \`cacheTag(tag)\` et \`cacheLife('hours')\` (option \`cacheComponents\`), une heure au moins, et dans chaque mutation qui change la réponse \`revalidateTag(tag)\` (Next 15) ou \`revalidateTag(tag, { expire: 0 })\` (Next 16 ; \`updateTag(tag)\` dans une Server Action). Un \`revalidate\` de page ne protège rien dès que l'arbre de la page lit la requête (la session, donc les cookies ; un jeton CSP par requête) : la page est rendue à chaque visite, sans avertissement. Et ${cap.idleAfterSeconds * 2} s ne suffisent pas : un visiteur automatique régulier (une sonde, un robot) réveille la base à chaque expiration. Jamais de \`force-dynamic\` sur ce qui lit la base sans ce cache ; (4) une tâche planifiée qui touche la base : son coût se calcule (chaque passage la garde éveillée ${idleMinutes} min) avant d'accepter la cadence ; (5) ne jamais stocker ni servir de binaire (images, PDF, gros JSON) depuis la base, ça va sur le stockage objet. Avant de proposer une fonctionnalité temps réel (collaboration, live update, présence), le signaler explicitement avec un ordre de grandeur de son coût.`,
    },
  ];
}

export function subprocessor({ residency } = {}) {
  const preset = managed("subprocessor", "privacy");
  const where = preset.residencies.find((r) => r.id === residency) ?? null;
  const eu = where?.eu === true;
  const r = preset.registry;
  const place = where ? `${where.id}, ${where.label}` : "région non relevée";
  const entry = {
    key: r.key,
    name: r.name,
    address: r.address,
    country: r.country,
    purpose: "Hébergement de la base de données PostgreSQL",
    dataTypes: ["Toutes les données applicatives stockées en base"],
    retention: "Durée de vie du compte (suppression sur demande), sauvegardes gardées 7 jours",
    legalBasis: "Exécution du contrat (art. 6.1.b RGPD)",
    isEUResident: eu,
    transferMechanism: eu ? `Aucun transfert hors de l'Union européenne : entité française, base hébergée dans l'Union (${place})` : `Région non relevée (${place}) : ne rien promettre sur le lieu des données`,
    privacyUrl: r.privacyUrl,
    i18n: {
      en: {
        purpose: "PostgreSQL database hosting",
        dataTypes: ["All application data stored in the database"],
        retention: "Account lifetime (deletion on request), backups kept 7 days",
        legalBasis: "Contract performance (Art. 6.1.b GDPR)",
        transferMechanism: eu ? `No transfer outside the European Union: French entity, database hosted in the Union (${where.id})` : `Region not recorded (${where?.id ?? "unknown"}): promise nothing about where the data lives`,
      },
    },
  };
  return { key: entry.key, residency: residency ?? null, euResident: eu, note: eu ? null : "The residency of this database was never recorded: the privacy policy must not promise the EU.", entry };
}
