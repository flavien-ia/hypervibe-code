// index.mjs - The database module for Neon (scripts/db/contract.mjs).
//
// The management plane goes through Neon's REST API, with the account key the facade hands
// over (the vault's, for the person or the organisation's administrator): this module never
// looks for a secret itself. No command-line tool: none is installed by the harness.
//
// What only this provider has, and what the harness builds on it:
//   - COPIES ("branches"): a copy of a database at a point in time, cheap because unchanged
//     pages are shared. The clock's backups, a collaborator's own database, the throwaway
//     copy a schema change is tried on and a cleaning tried aside all rest on them;
//   - SQL OVER HTTP: the executor posts to https://<host>/sql, nothing to install;
//   - compute that stops after five minutes without a query, the number every advice about
//     polling, scheduled tasks and page caching is derived from (limits().idleAfterSeconds);
//   - organisation keys bounded to ONE project (projectAccess).
//   - a role that can only read, made through SQL over HTTP, for the export a project keeps
//     OUTSIDE this provider on top of its copies (exportAccess).
//
// Neon scopes every /projects call to ONE organisation, and omitting the scope does NOT
// fail: a personal key with no organisation named silently answers for the account's
// DEFAULT one. The organisation is therefore resolved once and carried on every collection
// call (org.mjs), and an undecided answer is said as such, never assumed.
//
// Every response is checked. A list that failed THROWS: an empty array would read as "no
// such database" (rule 5), and a database taken for absent is a database created twice, or
// a collaborator's copy left alive and billed while the report says it is gone.

import { randomBytes, randomUUID } from "node:crypto";
import { EXIT, ProviderError, unsupported } from "../../../stack/contract.mjs";
import { hoteDuFournisseur } from "./host.mjs";
import { describeOrg, resolveOrg, withOrg } from "./org.mjs";
import { PLAN } from "./plan.js";

const API = "https://console.neon.tech/api/v2";
const SETUP = "scripts/db/providers/neon/SETUP.md";
const PG_VERSION = 17;

export const meta = {
  capability: "db",
  provider: "neon",
  displayName: "Neon",
  /** What the person pays, said before a database is created. */
  freeTier: {
    summary: "per database: 0.5 GB stored, 100 compute hours and 5 GB of outgoing traffic per month; 100 databases per account",
    url: "https://neon.com/docs/introduction/plans",
    checked: "2026-09-20",
  },
  /** What the provider costs (stack/contract.mjs, costProblems), the same figures and the same
   *  day as `freeTier` and as the sheet's "Before you start": one place for the stack's list and
   *  for the configurator. No paid price was read: none is written. */
  costs: {
    checked: "2026-09-20",
    source: "https://neon.com/docs/introduction/plans",
    free: "The Free plan, per database: 0.5 GB stored, 100 compute hours and 5 GB of outgoing traffic a month; 100 databases per account. A database that reaches a ceiling is suspended until the next month: nothing is billed without a paid plan",
    billedWhen: ["a paid plan chosen in the provider's console, billed by use"],
    prices: [],
  },
  /** The management credential and where each harness finds it. `orgId` is not a secret
   *  and may be missing (most accounts never set it): it names the organisation the
   *  account's databases live in, when the account has several. */
  secret: {
    item: "NEON",
    fields: { apiKey: "api_key", orgId: "org_id" },
    optional: ["orgId"],
    env: { apiKey: ["NEON_API_KEY"], orgId: ["NEON_ORG_ID"] },
    label: "the Neon API key",
  },
  /** A second key, for ONE gesture: the keys bounded to one project (projectAccess). Neon lets only
   *  a PERSONAL key of an administrator of the organisation mint, list and remove them, and answers
   *  an organisation's own key « This endpoint requires a personal API key » (seen on a real
   *  organisation on 09/12/2026). Optional: without it the management key is tried, and a refusal
   *  says what to file. */
  mintingSecret: {
    item: "NEON_PERSO",
    field: "api_key",
    env: ["NEON_PERSONAL_API_KEY"],
    label: "a personal Neon API key of an administrator of the organisation",
    serves: "the keys bounded to one project (the previews of an organisation's collaborators)",
    procedure: `${SETUP}#project-access`,
  },
  /** How the project's manifest records a Neon database, since before the contract. Kept
   *  as it is: a manifest is read by every version of the harness in an organisation. */
  manifest: {
    kinds: ["neon-project"],
    /** null when the manifest never said: "unknown", never assumed to be the default (rule 1). */
    residencyOf: (entry) => entry?.region || entry?.fields?.region || null,
    record: (database) => ({
      kind: "neon-project",
      id: database.id,
      name: database.name,
      fields: { ...(database.host ? { host: database.host } : {}), ...(database.residency ? { region: database.residency } : {}) },
    }),
  },
  /** Which organisation of the account is read: where the facade records the choice
   *  (`db.mjs scope --set`), and what an identifier looks like. */
  scope: { field: "orgId", pattern: "^org-[a-z0-9-]+$", what: "an organisation" },
  /** The handover file of a project brought into an organisation, as the versions before the
   *  seam wrote it (version 1): the database under a field of this provider's name. Kept, like the
   *  manifest's kind: a collaborator on an earlier version may still hand a project over. */
  handover: { legacyIdField: "neonProjectId" },
  /** The archive is renamed "[archive] <name>": its name is free for a new database (decision 18). */
  archiveFreesName: true,
  // The backup job reads the account's own key (the provider's copies are made with it): this
  // module issues no key bounded to one database's backups.
  unsupported: {
    backupAccess: `${SETUP}#backups`,
    removeBackupAccess: `${SETUP}#backups`,
    // A backup here is a copy of the project (a branch), read and copied back from where it is.
    listBackups: `${SETUP}#restore`,
    restoreJob: `${SETUP}#restore`,
  },
  /** Its copies keep the history, and the clock takes them: an export of the data, kept OUTSIDE
   *  this provider, comes on top of them (decided on 09/12/2026), never in their place. What the
   *  facade says of an export that is not set: a choice, never a database without a backup. */
  ownBackups: { procedure: `${SETUP}#backups` },
  // Carried by the facade for every module, from the verbs below and the executor.
  notApplicable: ["inventory", "snapshot", "remove"],
};

// ── configuration (set by the facade, in-process only) ─────────────────────
let ctx = { credential: null, mintingCredential: null, fetchImpl: null, org: null, optionOrgId: null };

/** @param {{credential: () => {apiKey: string, orgId?: string}|string, mintingCredential?: (() => string)|null, options?: {orgId?: string}, fetchImpl?: typeof fetch}} c */
export function configure({ credential, mintingCredential = null, options = {}, fetchImpl } = {}) {
  // `options.timeoutMs`: how long a request may take, its answer read whole (recettes only).
  ctx = { credential, mintingCredential, fetchImpl: fetchImpl ?? fetch, org: null, optionOrgId: options.orgId ?? null, timeoutMs: Number.isFinite(options.timeoutMs) ? options.timeoutMs : null };
}

/** The personal key filed for the keys bounded to one project (meta.mintingSecret), or null when
 *  none is filed: the management key is then the one tried. A closed vault stays an answer of its
 *  own (2, 3), never "no key". */
function mintingKey() {
  if (typeof ctx.mintingCredential !== "function") return null;
  try {
    const value = ctx.mintingCredential();
    return (typeof value === "string" ? value : value?.apiKey) || null;
  } catch (e) {
    if (e?.code === EXIT.NOT_CONFIGURED) return null;
    throw e;
  }
}

function secrets() {
  const value = typeof ctx.credential === "function" ? ctx.credential() : ctx.credential;
  const pair = typeof value === "string" ? { apiKey: value } : value;
  if (!pair?.apiKey) throw new ProviderError(EXIT.NOT_CONFIGURED, "The Neon API key is not readable here: nothing was checked.");
  return pair;
}

async function call(path, { method = "GET", body, timeoutMs = ctx.timeoutMs ?? 45000, minting = false } = {}) {
  const late = () => new ProviderError(EXIT.ERROR, `Neon did not answer in time (timeout, ${method} ${path.split("?")[0]}).`);
  // The key is read before the request, outside the try that turns a failed request into "Neon did
  // not answer": a closed vault (2, 3) or no key here (7) is the answer itself (final review, D1, the
  // same defect as the host's module).
  // `minting`: a gesture on the keys bounded to one project, made with the personal key when one
  // is filed (meta.mintingSecret).
  const apiKey = (minting ? mintingKey() : null) ?? secrets().apiKey;
  let res;
  try {
    res = await ctx.fetchImpl(`${API}${path}`, {
      method,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${apiKey}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new ProviderError(EXIT.ERROR, `Neon did not answer (${e.name === "TimeoutError" ? "timeout" : e.message}).`);
  }
  // The answer is read under the same delay: one cut by it, or cut by the network, is a failure
  // that says so, never an empty answer (C4 of the final review: a list read whole as "nothing").
  const text = await res.text().catch((e) => {
    if (e?.name === "TimeoutError" || e?.name === "AbortError") throw late();
    throw new ProviderError(EXIT.ERROR, `Neon's answer was cut before its end (${e?.message ?? "network"}, ${method} ${path.split("?")[0]}).`);
  });
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { ok: res.ok, status: res.status, json };
}

/** A refused call, said as what it is. Nothing of the key, nothing of a connection string. */
function failed(what, r) {
  const detail = String(r.json?.message || r.json?.error || "").slice(0, 200);
  const hint = r.status === 401 || r.status === 403 ? " The key was refused: nothing was checked." : "";
  return new ProviderError(EXIT.ERROR, `Neon: ${what} failed (HTTP ${r.status})${detail ? `: ${detail}` : ""}.${hint}`, { httpStatus: r.status });
}

async function org() {
  if (ctx.org) return ctx.org;
  const configured = ctx.optionOrgId ?? secrets().orgId ?? null;
  const resolved = await resolveOrg({ configured, call });
  // An undecided answer (the API did not say) is never memoised: the next call asks again.
  if (resolved.source !== "unreachable") ctx.org = resolved;
  return resolved;
}

// ── residency ───────────────────────────────────────────────────────────────
// Read in Neon's documentation on 20/09/2026 (neon.com/docs/introduction/regions). The
// Azure regions are deprecated: no database can be created there any more.
const RESIDENCIES = Object.freeze([
  { id: "aws-eu-central-1", label: "Frankfurt, Germany (European Union)", eu: true, default: true },
  { id: "aws-eu-west-2", label: "London, United Kingdom (outside the European Union)", eu: false },
  { id: "aws-us-east-1", label: "N. Virginia, United States", eu: false },
  { id: "aws-us-east-2", label: "Ohio, United States", eu: false },
  { id: "aws-us-west-2", label: "Oregon, United States", eu: false },
  { id: "aws-ap-southeast-1", label: "Singapore", eu: false },
  { id: "aws-ap-southeast-2", label: "Sydney, Australia", eu: false },
  { id: "aws-sa-east-1", label: "São Paulo, Brazil", eu: false },
]);

export function residencies() {
  return RESIDENCIES.map((r) => ({ ...r }));
}

const toDatabase = (project, p, host = null) => ({
  project,
  id: p.id,
  name: p.name,
  // What the provider ANSWERED, or null: never a default (rule 1).
  residency: p.region_id || null,
  host,
});

// ── find, list, create ──────────────────────────────────────────────────────
/** Every project of the organisation read, or of `scope` when one is named (null: the
 *  account's default, which a listing without org_id answers for). */
async function everyProject(scope) {
  const o = await org();
  const orgId = scope === undefined ? o.orgId : scope;
  const found = [];
  let cursor = "";
  for (let page = 0; page < 50; page++) {
    const r = await call(withOrg(`/projects?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, orgId));
    if (!r.ok) throw Object.assign(failed("listing the databases", r), { organisation: describeOrg(o) });
    const projects = r.json?.projects || [];
    found.push(...projects);
    cursor = r.json?.pagination?.cursor || "";
    if (!cursor || projects.length === 0) break;
  }
  return found;
}

/** Every database of the account, in the organisation read (said in `organisation`). */
export async function listDatabases() {
  const projects = await everyProject();
  const o = await org();
  // Undecided: the provider's DEFAULT organisation was read, another one may hold more.
  const partial = o.source === "ambiguous" || o.source === "unreachable";
  return { organisation: describeOrg(o), partial, databases: projects.map((p) => toDatabase(p.name, p)) };
}

/** WHICH organisation is read, and whether that was decided (contract: scope). The
 *  candidates are listed even when one is already recorded, so that the facade can refuse
 *  to record an identifier the account does not show. */
export async function scope() {
  const o = await org();
  let candidates = o.orgs ?? [];
  if (o.source === "configured") {
    const r = await call("/users/me/organizations").catch(() => null);
    candidates = r?.ok ? (r.json?.organizations || []).map((x) => ({ id: x.id, name: x.name })) : [];
  }
  return {
    settled: o.source !== "ambiguous" && o.source !== "unreachable",
    source: o.source,
    id: o.orgId ?? null,
    candidates,
    note: describeOrg(o),
  };
}

/** Whether a connection host is one of Neon's, without any request. */
export function ownsHost(host) {
  return hoteDuFournisseur(String(host ?? "").toLowerCase());
}

/** The database the host of a connection belongs to (adopting a project that already has
 *  one). Pooled connections carry a `-pooler` infix the endpoints do not: same endpoint.
 *  null when the host is not one of Neon's or when no database answers on it; a database
 *  whose endpoints could not be read makes "not found" impossible to say (rule 5).
 *
 *  The host designates ONE database whatever the organisation, and this lookup only reads: the
 *  organisation read by default first, then every other one the key belongs to. Until 3.3.9 a
 *  database in another organisation of the key was never found, and adopting its project said
 *  the key was missing (a user's eight projects, 29/09/2026). */
export async function findDatabaseByHost(host) {
  const wanted = String(host ?? "").toLowerCase().replace("-pooler.", ".");
  if (!ownsHost(wanted)) return null;
  const o = await org();
  const scopes = [o.orgId ?? null, ...(o.orgs ?? []).map((x) => x.id).filter((id) => id && id !== o.orgId)];
  let unread = 0;
  let unreadScopes = 0;
  for (const scope of scopes) {
    let projects;
    try {
      projects = await everyProject(scope);
    } catch (e) {
      // The organisation read by default says it as before; another one that cannot be listed
      // only makes "no database answers on this host" impossible to say.
      if (scope === scopes[0]) throw e;
      unreadScopes += 1;
      continue;
    }
    for (let i = 0; i < projects.length; i += 8) {
      const hits = await Promise.all(
        projects.slice(i, i + 8).map(async (p) => {
          const r = await call(`/projects/${encodeURIComponent(p.id)}/endpoints`);
          if (!r.ok) {
            unread += 1;
            return null;
          }
          return (r.json?.endpoints || []).some((e) => String(e.host ?? "").toLowerCase() === wanted) ? p : null;
        }),
      );
      const hit = hits.find(Boolean);
      if (hit) return toDatabase(hit.name, hit, wanted);
    }
  }
  if (unread > 0 || unreadScopes > 0) {
    const what = [unread ? `the endpoints of ${unread} database(s)` : "", unreadScopes ? `the databases of ${unreadScopes} organisation(s)` : ""].filter(Boolean).join(" and ");
    throw new ProviderError(EXIT.ERROR, `Neon: ${what} could not be read, so "no database answers on this host" cannot be said. ${describeOrg(o)}`);
  }
  return null;
}

/** The database of a project, by its exact name. Absent (4) only after a list that
 *  SUCCEEDED; the message names the organisation that was read, because "not found" used to
 *  mean "not in the organisation we happened to read". */
export async function findDatabase(project) {
  const match = (await everyProject()).find((p) => p.name === project);
  if (!match) {
    throw new ProviderError(EXIT.NOT_FOUND, `Neon: no database named "${project}". ${describeOrg(await org())}`);
  }
  return toDatabase(project, match);
}

/** Find or create. Never returns a connection: it can always be read again (connection()),
 *  and whatever a script returns ends up printed somewhere. */
export async function createDatabase(project, { residency } = {}) {
  if (!project) throw new ProviderError(EXIT.ERROR, "createDatabase needs the project's name.");
  const where = RESIDENCIES.find((r) => r.id === residency);
  if (!where) {
    throw unsupported("neon", `createDatabase in "${residency ?? "(no residency asked)"}"`, `${SETUP}#residencies`);
  }
  try {
    return { created: false, database: await findDatabase(project) };
  } catch (e) {
    if (e.code !== EXIT.NOT_FOUND) throw e;
  }
  const o = await org();
  const body = { project: { name: project, region_id: where.id, pg_version: PG_VERSION, ...(o.orgId ? { org_id: o.orgId } : {}) } };
  const r = await call("/projects", { method: "POST", body });
  if (!r.ok) {
    // A benign race (someone created it meanwhile) is read again, never created twice.
    if (r.status === 409) return { created: false, database: await findDatabase(project) };
    throw Object.assign(failed(`creating the database "${project}"`, r), { organisation: describeOrg(o) });
  }
  const created = r.json?.project;
  if (!created?.id) throw new ProviderError(EXIT.ERROR, "Neon: unexpected answer to the creation (no database id).");
  if (created.region_id !== where.id) {
    throw new ProviderError(
      EXIT.ERROR,
      `Neon created "${project}" in ${created.region_id || "an unknown region"} although ${where.id} was asked. Nothing else was done: tell the person, the project's privacy policy promises where the data lives.`,
      { database: toDatabase(project, created) },
    );
  }
  return { created: true, database: toDatabase(project, created) };
}

// ── copies ("branches") ─────────────────────────────────────────────────────
async function branches(database) {
  const r = await call(`/projects/${encodeURIComponent(database.id)}/branches`);
  if (!r.ok) throw failed(`listing the copies of "${database.name}"`, r);
  return r.json?.branches || [];
}

const toCopy = (b) => ({ name: b.name, id: b.id, parent: b.parent_id ?? null, createdAt: b.created_at ?? null, main: b.default === true });

export async function listCopies(database) {
  return (await branches(database)).map(toCopy);
}

export async function createCopy(database, name, { from } = {}) {
  if (!name) throw new ProviderError(EXIT.ERROR, "createCopy needs a name.");
  const all = await branches(database);
  const existing = all.find((b) => b.name === name);
  if (existing) return { created: false, copy: toCopy(existing) };
  const parent = from ? all.find((b) => b.name === from) : all.find((b) => b.default) || all[0];
  if (!parent) throw new ProviderError(EXIT.NOT_FOUND, `Neon: no copy named "${from ?? "(main)"}" to start from on "${database.name}".`);
  const r = await call(`/projects/${encodeURIComponent(database.id)}/branches`, {
    method: "POST",
    body: { branch: { name, parent_id: parent.id }, endpoints: [{ type: "read_write" }] },
  });
  if (!r.ok) {
    const again = (await branches(database)).find((b) => b.name === name);
    if (again) return { created: false, copy: toCopy(again) };
    throw failed(`creating the copy "${name}" of "${database.name}"`, r);
  }
  return { created: true, copy: toCopy(r.json?.branch ?? { name }) };
}

/** Never the main copy: it IS the database, production and every backup with it. */
export async function deleteCopy(database, name) {
  const copy = (await branches(database)).find((b) => b.name === name);
  if (!copy) return { deleted: false, absent: true };
  if (copy.default) throw new ProviderError(EXIT.ERROR, `Refused: "${name}" is the main copy of "${database.name}", the database itself.`);
  const r = await call(`/projects/${encodeURIComponent(database.id)}/branches/${encodeURIComponent(copy.id)}`, { method: "DELETE" });
  if (!r.ok && r.status !== 404) throw failed(`deleting the copy "${name}" of "${database.name}"`, r);
  return { deleted: true, absent: false };
}

// ── connection ──────────────────────────────────────────────────────────────
/** The connection URL of a database, or of one of its copies. A secret, whole (rule 2): it
 *  goes to the script that asked, which writes it where it belongs and returns nothing of it. */
export async function connection(database, { copy, pooled = true } = {}) {
  const all = await branches(database);
  const main = all.find((b) => b.default) || all[0];
  const branch = copy ? all.find((b) => b.name === copy) : main;
  if (!branch) throw new ProviderError(EXIT.NOT_FOUND, `Neon: no copy named "${copy}" on "${database.name}".`);
  // Roles and databases are inherited from the main copy.
  const dbs = await call(`/projects/${encodeURIComponent(database.id)}/branches/${encodeURIComponent(main.id)}/databases`);
  if (!dbs.ok) throw failed(`reading the databases of "${database.name}"`, dbs);
  const first = (dbs.json?.databases || [])[0];
  if (!first?.name) throw new ProviderError(EXIT.ERROR, `Neon: "${database.name}" holds no database on its main copy.`);
  const q = new URLSearchParams({ branch_id: branch.id, database_name: first.name, role_name: first.owner_name, pooled: pooled ? "true" : "false" });
  const r = await call(`/projects/${encodeURIComponent(database.id)}/connection_uri?${q.toString()}`);
  if (!r.ok || !r.json?.uri) throw failed(`reading the connection of "${database.name}"`, r);
  return r.json.uri;
}

/** A new password for the owner of the database, the old one dead at once. Returns the new
 *  connection URL: the caller writes it everywhere the old one was before anything else runs. */
export async function renewPassword(database, { pooled = true } = {}) {
  const all = await branches(database);
  const main = all.find((b) => b.default) || all[0];
  if (!main) throw new ProviderError(EXIT.ERROR, `Neon: "${database.name}" has no main copy.`);
  const dbs = await call(`/projects/${encodeURIComponent(database.id)}/branches/${encodeURIComponent(main.id)}/databases`);
  if (!dbs.ok) throw failed(`reading the databases of "${database.name}"`, dbs);
  const role = (dbs.json?.databases || [])[0]?.owner_name;
  if (!role) throw new ProviderError(EXIT.ERROR, `Neon: no owner role found on "${database.name}".`);
  const r = await call(
    `/projects/${encodeURIComponent(database.id)}/branches/${encodeURIComponent(main.id)}/roles/${encodeURIComponent(role)}/reset_password`,
    { method: "POST" },
  );
  if (!r.ok) throw failed(`renewing the password of "${database.name}"`, r);
  return connection(database, { pooled });
}

/** A password here lives until it is renewed: nothing to remind, nothing to ask. */
export async function connectionExpiry() {
  return { expiresAt: null, keys: null };
}

// ── the data plane, for the harness ─────────────────────────────────────────
/** SQL over HTTP: nothing to install. The host is checked FIRST: the whole connection
 *  string, password included, travels in the request.
 *  @returns {import("../../contract.mjs").Executor} */
export function executor(connectionUrl, { fetchImpl } = {}) {
  let host;
  try {
    host = new URL(connectionUrl).hostname;
  } catch {
    throw new ProviderError(EXIT.ERROR, "Invalid connection string.");
  }
  if (!hoteDuFournisseur(host)) {
    // The host is not a secret, the string is: only the host is ever shown.
    throw new ProviderError(
      EXIT.ERROR,
      `The host of the connection (${host}) is not a Neon database. SQL over HTTP sends the whole connection string, password included: it is never sent to another host. Check the project's DATABASE_URL, or choose the provider this database really is at.`,
      { host },
    );
  }
  const send = fetchImpl ?? ctx.fetchImpl ?? fetch;
  const post = async (body, extra = {}) => {
    let res;
    try {
      res = await send(`https://${host}/sql`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Neon-Connection-String": connectionUrl,
          "Neon-Raw-Text-Output": "true",
          "Neon-Array-Mode": "false",
          ...extra,
        },
        body: JSON.stringify(body),
      });
    } catch (e) {
      throw new ProviderError(EXIT.ERROR, `The database did not answer (${e.message}).`);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new ProviderError(EXIT.ERROR, `SQL HTTP ${res.status}: ${text.slice(0, 400)}`, { httpStatus: res.status });
    }
    return res.json();
  };
  const shape = (r) => ({ rows: r.rows ?? [], rowCount: r.rowCount ?? null, command: r.command ?? null });
  return {
    async query(text, params = []) {
      return shape(await post({ query: text, params }));
    },
    /** Atomic unless asked otherwise. Not atomic: the error says how many were applied. */
    async batch(statements, { atomic = true } = {}) {
      if (atomic) {
        const data = await post({ queries: statements.map((q) => ({ query: q, params: [] })) }, { "Neon-Batch-Isolation-Level": "ReadCommitted" });
        return (data.results || []).map(shape);
      }
      const done = [];
      for (const [i, statement] of statements.entries()) {
        try {
          done.push(shape(await post({ query: statement, params: [] })));
        } catch (e) {
          throw Object.assign(e, { applied: i, failedStatement: i + 1 });
        }
      }
      return done;
    },
    async close() {},
  };
}

/** What a project installs to reach this provider, and the file that opens the connection. */
export function driver() {
  return {
    packages: ["@neondatabase/serverless"],
    devPackages: [],
    // Shipped by this module, relative to the harness's root: the generic templates import
    // nothing of a provider. `versions`: the ranges this
    // module was written against, for a package.json written without an install.
    clientFile: "scripts/db/providers/neon/client/index.ts",
    versions: { "@neondatabase/serverless": "^1.1.0" },
    orm: "drizzle-orm/neon-http",
    notes: [
      "The HTTP driver has no interactive transaction: several writes that must succeed together go in ONE db.batch().",
      "The schema tool (drizzle-kit) connects over the PostgreSQL protocol with the same DATABASE_URL.",
    ],
  };
}

// ── what the plan allows, in ONE place, dated (rule 6) ──────────────────────
export function limits() {
  // ONE place, dated: plan.js, which the jobs this module brings to the clock read too.
  return { ...PLAN, perDatabase: { ...PLAN.perDatabase }, perAccount: { ...PLAN.perAccount } };
}

// ── out of service, and gone ────────────────────────────────────────────────
// ── a database handed over between accounts (lot 7, 4d: /transfer-project, /adopt-project) ──
const DATABASE_ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const TRANSFER_REQUEST = /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/;

/** Ask Neon to hand the database over (contract: requestTransfer). Nothing moves until the
 *  receiving organisation accepts, and the request expires by itself. The database is read first
 *  on THIS account, by its identifier, and must bear the name it was designated by. The request's
 *  identifier goes back to the caller only: until it expires, it is the right to receive it. */
export async function requestTransfer(database, { ttlSeconds = 86400 } = {}) {
  if (!DATABASE_ID.test(database?.id ?? "")) throw new ProviderError(EXIT.ERROR, "requestTransfer needs the database, by its identifier. Nothing was asked.");
  const ttl = Number(ttlSeconds);
  if (!Number.isInteger(ttl) || ttl < 60 || ttl > 7 * 86400) throw new ProviderError(EXIT.ERROR, "requestTransfer: a request lasts between a minute and a week. Nothing was asked.");
  const base = `/projects/${encodeURIComponent(database.id)}`;
  const read = await call(base);
  if (read.status === 404) throw new ProviderError(EXIT.NOT_FOUND, `Neon: no database "${database.id}" on this account. Nothing was asked.`);
  if (!read.ok) throw failed(`reading "${database.name ?? database.id}"`, read);
  const named = read.json?.project?.name;
  if (database.name && named !== database.name) {
    throw new ProviderError(EXIT.ERROR, `Neon: the database ${database.id} is named "${named ?? "?"}", not "${database.name}". Nothing was asked.`);
  }
  const r = await call(`${base}/transfer_requests`, { method: "POST", body: { ttl_seconds: ttl } });
  if (!r.ok || !r.json?.id) throw failed(`asking to hand over "${named ?? database.id}"`, r);
  return { requestId: String(r.json.id), expiresAt: r.json.expires_at ?? null };
}

/** Receive a database a person asked to hand over (contract: acceptTransfer), into `scope`, with
 *  the organisation's key. Read back: it shows in that organisation afterwards, its residency as
 *  Neon says it. Its connection does not change. */
export async function acceptTransfer({ databaseId, requestId, scope } = {}) {
  if (!DATABASE_ID.test(databaseId ?? "")) throw new ProviderError(EXIT.ERROR, "acceptTransfer: the database's identifier is unreadable. Nothing was accepted.");
  if (!TRANSFER_REQUEST.test(requestId ?? "")) throw new ProviderError(EXIT.ERROR, "acceptTransfer: the request's identifier is unreadable. Nothing was accepted.");
  if (!scope) throw new ProviderError(EXIT.ERROR, "acceptTransfer: the organisation that receives is named (its scope). Nothing was accepted.");
  const base = `/projects/${encodeURIComponent(databaseId)}`;
  const before = await call(base);
  let state = "accepted";
  if (before.ok && before.json?.project?.org_id === scope) state = "already-here";
  else {
    const r = await call(`${base}/transfer_requests/${encodeURIComponent(requestId)}`, { method: "PUT", body: { org_id: scope } });
    if (r.status === 404) {
      throw new ProviderError(EXIT.NOT_FOUND, "Neon: no such transfer request. It expired, was accepted already, or names another database: the person asks again (/transfer-project), nothing else moved.");
    }
    if (r.status === 406) throw failed(`receiving "${databaseId}" into ${scope} (this organisation cannot receive it)`, r);
    if (!r.ok) throw failed(`accepting the hand-over of "${databaseId}"`, r);
  }
  const after = await call(base);
  if (!after.ok) throw failed(`reading "${databaseId}" after the hand-over`, after);
  const p = after.json?.project;
  if (p?.org_id !== scope) throw new ProviderError(EXIT.ERROR, `Neon answered the hand-over of "${databaseId}" and does not show it in ${scope}: not said received.`);
  return { state, database: toDatabase(p.name, p) };
}

export async function suspend(database) {
  const r = await call(`/projects/${encodeURIComponent(database.id)}/endpoints`);
  if (!r.ok) throw failed(`reading the compute of "${database.name}"`, r);
  const suspended = [];
  const alreadyIdle = [];
  const errors = [];
  for (const ep of r.json?.endpoints || []) {
    if (ep.current_state === "idle") {
      alreadyIdle.push(ep.id);
      continue;
    }
    const s = await call(`/projects/${encodeURIComponent(database.id)}/endpoints/${encodeURIComponent(ep.id)}/suspend`, { method: "POST" });
    if (s.ok) suspended.push(ep.id);
    else errors.push(`suspending ${ep.id} was refused (HTTP ${s.status})`);
  }
  return { suspended: errors.length === 0, endpoints: suspended, alreadyIdle, errors };
}

/** Out of service, its data kept: renamed so that it reads as archived, compute stopped.
 *  Every answer is checked: a rename that was refused is never reported as done. */
export async function archiveDatabase(database) {
  const base = `/projects/${encodeURIComponent(database.id)}`;
  const current = await call(base);
  if (!current.ok) throw failed(`reading "${database.name}"`, current);
  const actual = current.json?.project?.name || "";
  // The id must be the one of THIS database: an id copied from another line of an
  // inventory would archive someone else's.
  if (actual !== database.name && actual !== `[archive] ${database.name}`) {
    throw new ProviderError(EXIT.ERROR, `Refused: the database ${database.id} is named "${actual}", not "${database.name}".`);
  }
  const errors = [];
  const target = actual.startsWith("[archive] ") ? actual : `[archive] ${actual}`;
  let renamed = actual === target;
  if (!renamed) {
    const r = await call(base, { method: "PATCH", body: { project: { name: target } } });
    renamed = r.ok;
    if (!r.ok) errors.push(`the rename was refused (HTTP ${r.status})`);
  }
  let stopped = null;
  try {
    const s = await suspend(database);
    stopped = s.suspended;
    errors.push(...s.errors);
  } catch (e) {
    errors.push(`${e.message} The compute was not suspended.`);
  }
  return { archived: errors.length === 0, renamedTo: renamed ? target : null, suspended: stopped, errors };
}

/** With its copies and its backups. Only if `confirm` is the exact name, and after a backup
 *  of the data or the person's explicit refusal of one (rule 3). */
export async function destroyDatabase(database, { confirm, backedUp } = {}) {
  if (confirm !== database.name) {
    throw new ProviderError(EXIT.ERROR, `Refused: destroying "${database.name}" needs its exact name repeated (confirm).`);
  }
  if (backedUp !== true && backedUp !== "refused") {
    throw new ProviderError(EXIT.ERROR, `Refused: "${database.name}" is only destroyed after a backup of its data, or the person's explicit refusal of one.`);
  }
  const copies = (await branches(database)).filter((b) => !b.default).length;
  const r = await call(`/projects/${encodeURIComponent(database.id)}`, { method: "DELETE" });
  if (!r.ok && r.status !== 404) throw failed(`destroying "${database.name}"`, r);
  return { destroyed: true, copiesDestroyed: copies };
}

// ── the clock's backup ──────────────────────────────────────────────────────
/** What this module brings to the clock (scripts/clock/runtime): the backup it runs (a dated
 *  copy every two weeks, two recent ones kept, then one per quarter kept nine months), the FILES
 *  of its jobs, which the clock ships as they are next to its own code, and what a registration
 *  needs to know (a key and, per database, its name and its id). The jobs themselves are in
 *  clock-job.js, in web-standard JavaScript: they run where the clock runs, not where the
 *  harness runs. */
export function backupJob() {
  return {
    kind: "snapshot",
    /** Shipped to the clock, relative to this module's folder. `entry` is the one it imports. */
    entry: "clock-job.js",
    files: ["clock-job.js", "plan.js"],
    /** The secrets the clock must hold, and the field of meta.secret each one is filled from. */
    // `reaches`: what the key can reach, said to the clock (rule 3 of its contract). ONE key
    // serves every database the clock backs up and reads the consumption of: it is the account's.
    // The provider makes keys limited to one database's project (for an organisation's projects),
    // which could do a backup: the job would then need one key per database.
    secrets: { NEON_API_KEY: { from: "apiKey", required: true, reaches: "account" }, NEON_ORG_ID: { from: "orgId", required: false } },
    /** A target of the backup job: the project's name, and the id of its database here. */
    targetShape: ["name", "projectId"],
    targetId: "projectId",
    copiesKept: 5,
  };
}

// ── the export kept outside this provider: a role that can only read ────────
// The copies above live at this provider: an account that is closed, or a provider that is down,
// takes them with the database. A project may therefore export its data every week to a storage
// of its own choice (scripts/db/export.mjs), with a role made here for that alone, through SQL over
// HTTP with the owner's connection: LOGIN, its transactions read-only by default, the right to see
// the schema `public` and to read its tables, those of today and those the site will create (the
// default privileges of the owner, the role the site creates its tables with). This provider takes
// a role's password in plain text only (its documentation: "hashed passwords are not supported"):
// the statement carries it, to the database's own host, and nothing here prints it. A role in
// place is never read again (`existing`); `rotate` makes another one next to it (`hv_export_2`...),
// and removeExportAccess({oldKeysOnly}) drops the older ones once the new one is filed. A copy
// (a branch) made afterwards inherits the role: it reads that copy as it reads the database.
const EXPORT_ROLE = "hv_export";
const EXPORT_ROLES = /^hv_export(?:_([0-9]+))?$/;
const exportRank = (name) => Number(EXPORT_ROLES.exec(name)?.[1] ?? 1);
/** What this module draws: 32 characters of the URL-safe alphabet, 192 bits. */
const EXPORT_PASSWORD = /^[A-Za-z0-9_-]{32}$/;
const ident = (name) => `"${String(name).replace(/"/g, '""')}"`;

/** The owner's own connection (never pooled: roles are made on the database itself), what runs SQL
 *  with it, and the role the site creates its tables with. */
async function ownerOf(database) {
  const url = await connection(database, { pooled: false });
  let owner;
  try {
    owner = decodeURIComponent(new URL(url).username);
  } catch {
    owner = "";
  }
  if (!owner) throw new ProviderError(EXIT.ERROR, `Neon: the owner of "${database.name}" could not be read: nothing was made.`);
  return { url, owner, sql: executor(url) };
}

/** The export's roles of a database, oldest first. */
async function exportRoles(sql) {
  const { rows } = await sql.query("select rolname from pg_roles where rolname ~ '^hv_export(_[0-9]+)?$'");
  return rows.map((r) => String(r.rolname)).filter((n) => EXPORT_ROLES.test(n)).sort((x, y) => exportRank(x) - exportRank(y));
}

/** What gives a role the export's rights, and nothing more: applied together or not at all. */
function exportGrants(role, password, owner) {
  if (!EXPORT_ROLES.test(role) || !EXPORT_PASSWORD.test(password)) throw new ProviderError(EXIT.ERROR, "Neon: the export's role could not be described safely: nothing was made.");
  return [
    `create role ${role} with login password '${password}'`,
    `alter role ${role} set default_transaction_read_only = on`,
    `grant usage on schema public to ${role}`,
    `grant select on all tables in schema public to ${role}`,
    `alter default privileges for role ${ident(owner)} in schema public grant select on tables to ${role}`,
  ];
}

/** What takes them back, then the role. */
function exportDrop(role, owner) {
  if (!EXPORT_ROLES.test(role)) throw new ProviderError(EXIT.ERROR, `Neon: "${role}" is not one of the export's roles: nothing was removed.`);
  return [
    `alter default privileges for role ${ident(owner)} in schema public revoke select on tables from ${role}`,
    `revoke select on all tables in schema public from ${role}`,
    `revoke usage on schema public from ${role}`,
    `drop role ${role}`,
  ];
}

/** What the database weighs, read where it is: what an export may make leave it. null when the
 *  database does not say. */
async function weightOf(sql) {
  try {
    const bytes = Number((await sql.query("select pg_database_size(current_database()) as bytes")).rows[0]?.bytes);
    return Number.isFinite(bytes) ? bytes : null;
  } catch {
    return null;
  }
}

/** @returns {Promise<{existing: boolean, expiresAt: null, previousKeys: number, values: {url: string}|null, authority: null, sizeBytes: number|null, takeBack: () => Promise<void>}>} */
export async function exportAccess(database, { rotate = false, inspect = false } = {}) {
  const { url, owner, sql } = await ownerOf(database);
  const roles = await exportRoles(sql);
  // The provider's certificates are signed by an authority every machine knows: none to carry.
  const described = { expiresAt: null, previousKeys: roles.length, authority: null, sizeBytes: inspect ? await weightOf(sql) : null };
  const nothing = async () => {};
  if (inspect) return { ...described, existing: roles.length > 0, values: null, takeBack: nothing };
  // A role in place has a password nobody can read again: it is where it was filed.
  if (roles.length && !rotate) return { ...described, existing: true, values: null, takeBack: nothing };
  const role = roles.length ? `${EXPORT_ROLE}_${Math.max(...roles.map(exportRank)) + 1}` : EXPORT_ROLE;
  const password = randomBytes(24).toString("base64url");
  await sql.batch(exportGrants(role, password, owner));
  // The same host and the same database as the owner's connection, with the role of the export.
  const reach = new URL(url);
  let taken = false;
  return {
    ...described,
    existing: false,
    values: { url: `postgresql://${role}:${password}@${reach.host}${reach.pathname}?sslmode=require` },
    /** The role of this call cannot be filed: it goes, once. */
    takeBack: async () => {
      if (taken) return;
      taken = true;
      await sql.batch(exportDrop(role, owner));
    },
  };
}

/** @returns {Promise<{removed: string[], kept: string[]}>} */
export async function removeExportAccess(database, { oldKeysOnly = false } = {}) {
  const { owner, sql } = await ownerOf(database);
  const newestFirst = (await exportRoles(sql)).reverse();
  const going = oldKeysOnly ? newestFirst.slice(1) : newestFirst;
  const removed = [];
  for (const role of going) {
    await sql.batch(exportDrop(role, owner));
    removed.push(`the export's role ${role}`);
  }
  return { removed, kept: oldKeysOnly && newestFirst[0] ? [`the export's role ${newestFirst[0]}`] : [] };
}

// ── an organisation's side: a key bounded to ONE project (rule 7) ───────────
const accessKeyPrefix = (project) => `hventerprise-${project}`;
/** The same key under the name it carried before Hypervibe Enterprise (2.5.0): still in service on the
 *  repositories it was posted to, so it is read as the project's, and retired with the old ones. */
const formerAccessKeyPrefix = (project) => `hvteam-${project}`;

async function organisationOf(database) {
  const r = await call(`/projects/${encodeURIComponent(database.id)}`);
  if (!r.ok) throw failed(`reading "${database.name}"`, r);
  const orgId = r.json?.project?.org_id;
  if (!orgId) throw unsupported("neon", "projectAccess (the database is not in a Neon organisation)", `${SETUP}#project-access`);
  return orgId;
}

/** Neon's answer to an organisation's own key on the keys of an organisation: a personal key is
 *  asked. Said as what it is (7, with the procedure and the item to file), never as a failure of
 *  the provider: nothing is wrong at Neon, a key is missing here. */
const PERSONAL_KEY_ASKED = /personal api key/i;
function keysFailed(what, r) {
  if (![401, 403, 404].includes(r.status) || !PERSONAL_KEY_ASKED.test(String(r.json?.message || r.json?.error || ""))) return failed(what, r);
  const { item, field, procedure } = meta.mintingSecret;
  const filed = mintingKey() !== null;
  return new ProviderError(
    EXIT.NOT_CONFIGURED,
    `Neon lets only a PERSONAL API key of an administrator of the organisation make, list and remove a key bounded to one project: ${filed ? `the key filed for that (item ${item}) was refused as not being one` : "the key in the vault is the organisation's own, and no personal one is filed"}. File a personal key of an administrator of the organisation (item ${item}, field ${field}), then retry. Nothing was changed.`,
    { reason: "personal-key-needed", procedure, item, field, httpStatus: r.status },
  );
}

async function keysOf(orgId, project) {
  const r = await call(`/organizations/${encodeURIComponent(orgId)}/api_keys`, { minting: true });
  if (!r.ok) throw keysFailed("listing the organisation's keys", r);
  const all = Array.isArray(r.json) ? r.json : r.json?.api_keys || [];
  const prefixes = [accessKeyPrefix(project), formerAccessKeyPrefix(project)];
  return all
    .filter((k) => prefixes.some((prefix) => k.name === prefix || String(k.name).startsWith(`${prefix}-`)))
    .sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")));
}

/**
 * A key limited to ONE project, for a continuous-integration run. The provider never shows a
 * key twice, so an existing access is only described (`inspect`), and `rotate` mints a NEW
 * key next to the one in service: the old one is removed afterwards
 * (removeProjectAccess with oldKeysOnly), once the new one is filed. A key in service is
 * never revoked before its replacement is in place.
 */
export async function projectAccess(project, { rotate = false, inspect = false } = {}) {
  const database = await findDatabase(project);
  const orgId = await organisationOf(database);
  const existing = await keysOf(orgId, project);
  const describe = { scope: database.id, bearers: existing.map((k) => k.name), inPlace: existing.length > 0 };
  if (inspect || (existing.length > 0 && !rotate)) {
    return { ...describe, existing: true, expiresAt: null, previousKeys: existing.length, variables: [], takeBack: async () => {} };
  }
  // Dated, and unique: two keys of one project never share a name (the provider refuses a
  // name twice), so a rotation never has to revoke the key in service first.
  const name = `${accessKeyPrefix(project)}-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${randomUUID().slice(0, 6)}`;
  const r = await call(`/organizations/${encodeURIComponent(orgId)}/api_keys`, { method: "POST", body: { key_name: name, project_id: database.id }, minting: true });
  if (!r.ok || !r.json?.key) throw keysFailed(`minting the key of "${project}"`, r);
  const id = r.json.id;
  return {
    scope: database.id,
    bearers: [...existing.map((k) => k.name), name],
    inPlace: true,
    existing: false,
    expiresAt: null,
    previousKeys: existing.length,
    variables: [
      { name: "NEON_API_KEY", value: r.json.key, secret: true },
      { name: "NEON_PROJECT_ID", value: database.id, secret: false },
    ],
    /** When the secrets could not be filed: the key just minted is taken back. */
    takeBack: async () => {
      if (id) await call(`/organizations/${encodeURIComponent(orgId)}/api_keys/${encodeURIComponent(id)}`, { method: "DELETE", minting: true });
    },
  };
}

export async function removeProjectAccess(project, { oldKeysOnly = false } = {}) {
  const database = await findDatabase(project);
  const orgId = await organisationOf(database);
  const keys = await keysOf(orgId, project);
  const doomed = oldKeysOnly ? keys.slice(0, -1) : keys;
  const removed = [];
  for (const k of doomed) {
    const r = await call(`/organizations/${encodeURIComponent(orgId)}/api_keys/${encodeURIComponent(k.id)}`, { method: "DELETE", minting: true });
    if (!r.ok && PERSONAL_KEY_ASKED.test(String(r.json?.message || r.json?.error || ""))) throw keysFailed(`removing the key "${k.name}"`, r);
    if (!r.ok && r.status !== 404) throw failed(`removing the key "${k.name}"`, r);
    removed.push(k.name);
  }
  return { removed, kept: keys.filter((k) => !doomed.includes(k)).map((k) => k.name) };
}

// ── the common verbs ────────────────────────────────────────────────────────
export function requirements() {
  return { clis: [], secrets: [{ ...meta.secret, permissions: "a personal or an organisation API key" }] };
}

/** Why the key cannot be used, in the contract's words (STATUS_REASONS): a caller decides on
 *  this, never on the free text of `detail`. */
function whyNot(e) {
  if (e?.code === EXIT.NOT_CONFIGURED || e?.code === EXIT.NOT_FOUND) return "no-key";
  if (e?.httpStatus === 401 || e?.httpStatus === 403) return "refused";
  return "unreachable";
}

export async function status() {
  try {
    const o = await org();
    const r = await call(withOrg("/projects?limit=1", o.orgId));
    if (!r.ok) {
      const e = failed("reading the account", r);
      return { signedIn: false, reason: whyNot(e), account: null, detail: e.message };
    }
    return { signedIn: true, account: describeOrg(o), organisation: o.orgId ?? null, organisationSource: o.source };
  } catch (e) {
    if (e.code === EXIT.LOCKED || e.code === EXIT.EXPIRED) throw e;
    return { signedIn: false, reason: whyNot(e), account: null, detail: e.message };
  }
}

/** The size of a database where Neon computes the free plan's cap: the sum of the logical_size of
 *  its branches (« The Free plan caps storage per project based on logical_size across branches »,
 *  « Sum across branches to get total project storage »: Neon's usage calculations, read on
 *  23/10/2026). The project's own figure (synthetic_storage_size) is a legacy counter: 0 on a
 *  usage-based plan (312 MB of a Launch account shown as 0 GB, 22/10/2026), and 0 on
 *  the 17 projects of a free account on 16/10/2026, full databases included, behind a green 0 %. It
 *  is only a fallback now, when the branches do not answer. A size read nowhere is null, never 0
 *  (the corrective 3.4.16 / 2.4.15, reported in R5c).
 *  @returns {Promise<{bytes: number|null, from: "branches"|"project"|"unread"}>} */
async function sizeOf(project) {
  let r = null;
  try {
    r = await call(`/projects/${encodeURIComponent(project.id)}/branches`);
  } catch {
    r = null;
  }
  if (r?.ok && Array.isArray(r.json?.branches)) return { bytes: r.json.branches.reduce((n, b) => n + (Number(b.logical_size) || 0), 0), from: "branches" };
  const own = Number(project.synthetic_storage_size) || 0;
  return own > 0 ? { bytes: own, from: "project" } : { bytes: null, from: "unread" };
}

/** Consumption against limits(), per database (the ceilings are per database). The list
 *  does not carry the counters: each database is read, eight at a time, its size on its branches. */
export async function quotas() {
  const projects = await everyProject();
  const cap = limits();
  const detailed = [];
  for (let i = 0; i < projects.length; i += 8) {
    const chunk = await Promise.all(
      projects.slice(i, i + 8).map(async (p) => {
        const r = await call(`/projects/${encodeURIComponent(p.id)}`);
        if (!r.ok) return { ...p, unread: true };
        const project = r.json?.project ?? p;
        return { ...project, size: await sizeOf(project) };
      }),
    );
    detailed.push(...chunk);
  }
  // Whose plan applies to these numbers? The databases say which organisation they come from:
  // surer than guessing, since with no organisation named the provider answered for the
  // account's default one. "unknown" is only said when it truly cannot be told: announcing
  // it wrongly would read as "no ceiling".
  const o = await org();
  const orgs = await call("/users/me/organizations");
  const known = orgs.ok ? orgs.json?.organizations || [] : [];
  const effective = o.orgId || projects[0]?.org_id || null;
  const plan = effective ? known.find((x) => x.id === effective)?.plan || "free" : known.length === 1 ? known[0].plan || "free" : "unknown";
  const GB = 1073741824;
  return {
    provider: "neon",
    checkedOn: cap.checkedOn,
    plan,
    // The plan's name as Neon writes it, for what /quotas shows (D3): the identifier is not a name.
    planName: { free: "Free", launch: "Launch", scale: "Scale", business: "Business", enterprise: "Enterprise" }[plan] ?? null,
    /** The ceilings below only bind the free plan: a paid plan is billed by use. A plan that
     *  could not be told is treated as the free one: wrongly showing a ceiling costs nothing,
     *  wrongly hiding one lets a database reach it unseen. */
    ceilingsApply: plan === "free" || plan === "unknown",
    organisation: describeOrg(o),
    // The free plan caps the storage of all the databases together too (20 GB, read on 23/10/2026).
    account: { databases: projects.length, databasesMax: cap.perAccount.databases, storageGBMax: cap.perAccount.storageGB ?? null },
    databases: detailed.map((p) => ({
      name: p.name,
      id: p.id,
      residency: p.region_id || null,
      unread: p.unread === true,
      // Read on the branches, or the project's own figure when they did not answer; null when
      // neither said anything (never a 0 nobody read). `storageFrom` says which.
      storageGB: p.unread || p.size?.bytes === null || p.size?.bytes === undefined ? null : p.size.bytes / GB,
      storageFrom: p.unread ? null : p.size?.from ?? null,
      computeHours: p.unread ? null : (p.compute_time_seconds || 0) / 3600,
      egressGB: p.unread ? null : (p.data_transfer_bytes || 0) / GB,
      // How long the database was AWAKE in the period (wall-clock hours): what tells a
      // database kept awake around the clock from one that simply works hard. null when the
      // provider does not say.
      awakeHours: p.unread || typeof p.active_time_seconds !== "number" ? null : p.active_time_seconds / 3600,
      // The billing period these counters cover, as the provider states it.
      period: p.unread ? null : { start: p.consumption_period_start ?? null, end: p.consumption_period_end ?? null },
    })),
    ceilings: cap.perDatabase,
    // The month's cost, only what is sure (the corrective 3.4.16 / 2.4.15, reported in R5c): $0 on
    // the free plan; billed by use otherwise, which this module does not estimate.
    cost: plan === "free"
      ? { status: "free", currency: "USD", monthToDate: 0, projected: 0, note: "Free plan: $0." }
      : { status: "not-estimated", note: `Plan ${plan}: billed by use; the bill is read in Neon's console (Billing), it is not estimated here.` },
  };
}

/** The lines for a project's CLAUDE.md, built from limits(): no number typed twice. */
export function rules() {
  const cap = limits();
  const idleMinutes = Math.round(cap.idleAfterSeconds / 60);
  return [
    {
      // Written into a project's CLAUDE.md, hence in French. The numbers of the plan come from
      // limits() (rule 6); the others are measurements, said as such. Rewritten from what was
      // measured on a real account on the Launch plan (mail of 22/10/2026; the corrective
      // 3.4.16 / 2.4.15, reported in R5c): a page rendered at every visit whatever its
      // `revalidate` (its tree read the session, or a CSP nonce), twice the idle delay woken by a
      // regular automated visitor (7 h awake a day before it, 17 to 19 h after, about 80 % of the
      // bill), and 2.1 GB sent in three weeks by `findFirst` calls without columns that only
      // checked an owner. With today's ceilings this is, byte for byte, the wording the corrective
      // shipped (the recette holds its fingerprint).
      id: "db-egress-reads",
      scope: "project",
      text: `Lectures en base : chaque lecture se paie deux fois. En trafic sortant : il ne dépend pas de la taille de la base mais du nombre de lectures multiplié par ce que chacune renvoie (une base de 40 Mo lue 100 fois envoie 4 Go). En temps d'éveil : la base se suspend après ${idleMinutes} min sans requête, et tout ce qui la sollicite plus souvent la garde éveillée. Sur le plan gratuit Neon, ce sont les deux quotas qui sautent en premier (${cap.perDatabase.egressGB} Go de trafic sortant et ${cap.perDatabase.computeHours} h de calcul par mois et par projet, après quoi la base est suspendue jusqu'au mois suivant) ; sur un plan payant, rien ne bloque, mais le temps d'éveil multiplié par la taille de calcul fait la facture. Dans tout code qui lit en base : (1) ne sélectionner que les colonnes réellement affichées : jamais de \`findFirst\`, de \`findMany\` ni de \`.select()\` sans liste de colonnes (\`columns: {...}\`, ou un objet dans \`.select({...})\`), même pour vérifier un seul champ comme un propriétaire (mesuré : 530 Ko par ligne pour un tel contrôle, 2,1 Go envoyés en trois semaines), et toujours borner une liste par un \`limit\` - une colonne large non affichée (texte long, JSON, logs) reste hors de la requête ; (2) préférer un événement ou un rafraîchissement déclenché par l'utilisateur au polling, et si le polling est inévitable, l'arrêter dès qu'il n'y a plus rien en cours (\`refetchInterval\` en fonction qui renvoie \`false\`) et ne jamais descendre sous 30 s au repos ; (3) mettre en cache la LECTURE, pas la page : \`unstable_cache(fn, [clé], { tags: [tag], revalidate: 3600 })\` (Next 15 et 16), ou en Next 16 \`'use cache'\` avec \`cacheTag(tag)\` et \`cacheLife('hours')\` (option \`cacheComponents\`), une heure au moins, et dans chaque mutation qui change la réponse \`revalidateTag(tag)\` (Next 15) ou \`revalidateTag(tag, { expire: 0 })\` (Next 16 ; \`updateTag(tag)\` dans une Server Action). Un \`revalidate\` de page ne protège rien dès que l'arbre de la page lit la requête (la session, donc les cookies ; un jeton CSP par requête) : la page est rendue à chaque visite, sans avertissement. Et ${cap.idleAfterSeconds * 2} s ne suffisent pas : un visiteur automatique régulier (une sonde, un robot) réveille la base à chaque expiration (mesuré : 7 h d'éveil par jour avant un tel visiteur, 17 à 19 h après). Jamais de \`force-dynamic\` sur ce qui lit la base sans ce cache ; (4) ne jamais stocker ni servir de binaire (images, PDF, gros JSON) depuis la base, ça va sur le stockage objet. Avant de proposer une fonctionnalité temps réel (collaboration, live update, présence), le signaler explicitement avec un ordre de grandeur du volume sortant.`,
      // The earlier wordings: the corrective 3.4.15's (2fc1acadc502), and the one that believed the
      // outgoing traffic pooled across the account, until 18/09/2026 (8c1edb069d4e).
      previousShas: ["2fc1acadc502", "8c1edb069d4e"],
    },
    {
      // Retired: it told the assistant to manage the database by raw calls to this provider's
      // API, which check nothing. Replaced by the neutral `db-management` rule of the harness
      // (everything goes through the facade). Known by the fingerprints of every wording the
      // three harnesses ever shipped, so that an untouched copy is removed, an edited one kept.
      id: "neon-rest-vault",
      scope: "project",
      retired: true,
      // 63e544e59714: the wording of the 3.2.6 correction (no more `--conn <url>`).
      textShas: ["7989f95bfc20", "a776aec5e83b", "d009440f5482", "63e544e59714"],
    },
  ];
}

export function subprocessor({ residency } = {}) {
  const where = RESIDENCIES.find((r) => r.id === residency) ?? null;
  const eu = where?.eu === true;
  const place = where ? `${where.id}, ${where.label}` : "région non relevée";
  const entry = {
    key: "neon",
    name: "Databricks, Inc. (Neon)",
    address: "160 Spear Street, 13th Floor, San Francisco, CA 94105, USA",
    country: "US",
    purpose: "Hébergement de la base de données PostgreSQL",
    dataTypes: ["Toutes les données applicatives stockées en base"],
    retention: "Durée de vie du compte (suppression sur demande)",
    legalBasis: "Exécution du contrat (art. 6.1.b RGPD)",
    isEUResident: false,
    transferMechanism: eu
      ? `Base hébergée dans l'Union européenne (${place}). Entité juridique américaine : clauses contractuelles types (CCT)`
      : `Clauses contractuelles types (CCT). Base hébergée hors de l'Union européenne ou région non relevée (${place})`,
    privacyUrl: "https://neon.tech/privacy-policy",
    dpaUrl: "https://neon.tech/dpa",
    i18n: {
      en: {
        purpose: "PostgreSQL database hosting",
        dataTypes: ["All application data stored in the database"],
        retention: "Account lifetime (deletion on request)",
        legalBasis: "Contract performance (Art. 6.1.b GDPR)",
        transferMechanism: eu
          ? `Database hosted in the European Union (${where.id}). American legal entity: Standard Contractual Clauses (SCC)`
          : `Standard Contractual Clauses (SCC). Database hosted outside the European Union, or region not recorded (${where?.id ?? "unknown"})`,
      },
    },
  };
  return {
    key: entry.key,
    residency: residency ?? null,
    euResident: eu,
    note: eu ? null : "The residency of this database is outside the European Union, or was never recorded: the privacy policy must not promise the EU.",
    entry,
  };
}
