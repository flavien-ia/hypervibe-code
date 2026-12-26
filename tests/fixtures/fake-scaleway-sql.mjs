// fake-scaleway-sql.mjs - Scaleway's Serverless SQL Database API, in memory, for the recette of
// the PostgreSQL module's `scaleway` preset. Built on the account fake (fake-scaleway-account.mjs):
// same keys, same X-Auth-Token, same 401 and 403, and everything that is not Serverless SQL is
// handed to it. Not a server: a `fetch` the module is handed in-process.
//
// It keeps what the real API keeps, as its official SDK describes it (read on 23/09/2026):
// databases listed per project or per organisation (one of `project_id` and `organization_id`
// is required: without either, 400, seen live; `name` matching PARTS of names), a new database
// "creating" before it is "ready", a region per database, backups listed by database, newest
// first. A database deleted answers 403 when read by its id, not 404 (seen live on 23/09/2026).
//
//   const sql = fakeScalewaySql({ account, sqlRights: true });
//   sql.fetch                       -> hand to the module (it answers the account API too)
//   sql.databases / backups         -> Maps, to inspect or seed
//   sql.createsIn = "nl-ams"        -> the next creations land in another region than asked
//   sql.readyAfter = 2              -> a new database answers "creating" that many times first
//   sql.forbidReads = 2             -> the next reads of a database answer 403 that many times (the
//                                      rights of a Project just created, not yet everywhere: live)
//   sql.forbidCreates = 1           -> the next creations answer 403 that many times, creating nothing
//
// Backups, as the SDK describes them (read again on 02/10/2026): one backup read by its id, and
// its EXPORT (POST .../backups/{id}/export), which answers the backup with a `download_url` and
// the date that address ends. Nothing published says whether the address comes at once: here it
// comes after `exportReadyAfter` reads (0: at once).
//   sql.addBackup(databaseId, {daysAgo, dbSize, status, bytes})  -> a backup; `bytes`: what its
//                                      export holds (a Buffer; a small one by default)
//   sql.exports                     -> Map<address, Buffer>: what a recette serves at an export's
//                                      address (this fake answers no such address itself)
//   sql.exportReadyAfter = 2        -> an export's address comes after that many reads of the backup
//   sql.exportFails = true          -> the next export leaves its backup in "error"
//   sql.exportHost = "https://..."  -> where the exports' addresses point
//   sql.clock = () => ms            -> the provider's present (an export's address ends an hour
//                                      after it): a recette that plays another day sets it
// A key other than the account's own reads a database and its backups, and asks for an export,
// when its bearer holds `backupRights` (a permission set; "ServerlessSQLDatabaseFullAccess"
// always passes) on the database's Project, and nothing else of this API. WHICH set the real
// provider asks for an export is not published: it is read at the real trial.

import { randomUUID } from "node:crypto";

const API = "https://api.scaleway.com";
const BASE = "/serverless-sqldb/v1alpha1/regions/";

export function fakeScalewaySql({ account, sqlRights = true, pageSize = 100, backupRights = "ServerlessSQLDatabaseReadOnly" } = {}) {
  const databases = new Map();
  const deleted = new Set();
  const backups = new Map();
  const exports = new Map();
  const calls = [];
  const state = { createsIn: null, readyAfter: 2, forbidReads: 0, forbidCreates: 0, exportReadyAfter: 0, exportFails: false, exportHost: "https://exports.sdb.fr-par.scw.cloud", clock: () => Date.now() };

  const json = (status, body) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const page = (items, key, q) => {
    const size = Math.min(pageSize, Number(q.get("page_size") ?? pageSize));
    const n = Math.max(1, Number(q.get("page") ?? 1));
    return json(200, { [key]: items.slice((n - 1) * size, n * size), total_count: items.length });
  };
  const shown = (d) => {
    if (d.status === "creating" && d.pending <= 0) d.status = "ready";
    const { pending: _p, ...out } = d;
    return out;
  };

  async function fakeFetch(url, init = {}) {
    const u = new URL(String(url));
    if (!String(url).startsWith(API) || !u.pathname.startsWith(BASE)) return account.fetch(url, init);
    const method = String(init.method ?? "GET").toUpperCase();
    calls.push({ method, path: u.pathname });
    const token = new Headers(init.headers ?? {}).get("x-auth-token");
    const me = [...account.keys.values()].find((k) => k.secret_key === token);
    if (!me) return json(401, { type: "denied_authentication", message: "authentication is denied" });
    const caller = me.access_key === account.callerKey.accessKeyId;
    const [region, collection, id, action] = u.pathname.slice(BASE.length).split("/");
    const q = u.searchParams;
    const body = init.body ? JSON.parse(String(init.body)) : {};
    const refused = (what = "write") => json(403, { type: "permissions_denied", message: "insufficient permissions", details: [{ resource: "serverless_sql_database", action: what }] });
    if (caller && !sqlRights) return refused();
    if (!caller) {
      // A key made for a backup: a database, its backups, an export, in the Projects its bearer's
      // rights cover; nothing else of this API.
      const rights = account.rightsOf(me.application_id);
      const holds = (projectId) => (rights.sets.includes(backupRights) || rights.sets.includes("ServerlessSQLDatabaseFullAccess")) && rights.projects.includes(projectId);
      const projectOf = () => {
        if (collection === "databases" && id && !action && method === "GET") return databases.get(id)?.project_id ?? null;
        if (collection === "backups" && !id && method === "GET") return databases.get(q.get("database_id") ?? "")?.project_id ?? null;
        if (collection === "backups" && id && ((method === "GET" && !action) || (method === "POST" && action === "export"))) return backups.get(id)?.project_id ?? null;
        return undefined;
      };
      const project = projectOf();
      if (project === undefined) return refused();
      // What the key may not see does not exist for it: refused, never "not found".
      if (!project || !holds(project)) return refused("read");
    }
    // What a backup shows: its own fields (what this fake keeps beside them is not listed).
    const shownBackup = (b) => ({ ...b });

    if (collection === "databases" && !id) {
      if (method === "GET") {
        const project = q.get("project_id");
        const organization = q.get("organization_id");
        if (!project && !organization) return json(400, { type: "invalid_arguments", message: "invalid argument(s)", details: [{ argument_name: "project_id", reason: "required", help_message: "project_id or organization_id is required" }] });
        const name = q.get("name");
        const found = [...databases.values()].filter((d) => d.region === region && (project ? d.project_id === project : d.organization_id === organization) && (!name || d.name.includes(name))).map(shown);
        return page(found, "databases", q);
      }
      if (method === "POST") {
        if (state.forbidCreates > 0) {
          state.forbidCreates -= 1;
          return json(403, { type: "permissions_denied", message: "insufficient permissions", details: [{ resource: "serverless_sql_database", action: "write" }] });
        }
        if (!account.projects.has(body.project_id)) return json(404, { type: "not_found", message: "project not found" });
        if ([...databases.values()].some((d) => d.project_id === body.project_id && d.name === body.name && d.region === region)) {
          return json(409, { type: "already_exists", message: "a database with this name exists" });
        }
        const where = state.createsIn ?? region;
        const dbId = randomUUID();
        const d = {
          id: dbId,
          name: body.name,
          status: "creating",
          pending: state.readyAfter,
          endpoint: `postgres://${dbId}.pg.sdb.${where}.scw.cloud:5432/${body.name}?sslmode=require`,
          organization_id: account.organizationId,
          project_id: body.project_id,
          region: where,
          created_at: new Date().toISOString(),
          cpu_min: body.cpu_min,
          cpu_max: body.cpu_max,
          cpu_current: 0,
          started: false,
          engine_major_version: 16,
        };
        databases.set(dbId, d);
        return json(200, shown({ ...d }));
      }
    }
    if (collection === "databases" && id && !action) {
      const d = databases.get(id);
      if (deleted.has(id)) return json(403, { type: "permissions_denied", message: "insufficient permissions", details: [{ resource: "serverless_sql_database", action: "read" }] });
      if (!d || d.region !== region) return json(404, { type: "not_found", message: "database not found" });
      if (method === "GET") {
        if (state.forbidReads > 0) {
          state.forbidReads -= 1;
          return json(403, { type: "permissions_denied", message: "insufficient permissions", details: [{ resource: "serverless_sql_database", action: "read" }] });
        }
        d.pending -= 1;
        return json(200, shown(d));
      }
      if (method === "PATCH") {
        if (body.cpu_min !== undefined) d.cpu_min = body.cpu_min;
        if (body.cpu_max !== undefined) d.cpu_max = body.cpu_max;
        return json(200, shown(d));
      }
      if (method === "DELETE") {
        databases.delete(id);
        deleted.add(id);
        for (const [bid, b] of backups) if (b.database_id === id) backups.delete(bid);
        return json(200, { ...shown(d), status: "deleting" });
      }
    }
    if (collection === "backups" && !id && method === "GET") {
      const found = [...backups.values()].filter((b) => b.region === region && (!q.get("database_id") || b.database_id === q.get("database_id"))).sort((a, b) => (q.get("order_by") === "created_at_asc" ? a.created_at.localeCompare(b.created_at) : b.created_at.localeCompare(a.created_at)));
      return page(found.map(shownBackup), "backups", q);
    }
    if (collection === "backups" && id) {
      const b = backups.get(id);
      if (!b || b.region !== region) return json(404, { type: "not_found", message: "backup not found" });
      if (method === "GET" && !action) {
        // An export being prepared: its address comes after some reads.
        if (b.pending > 0) {
          b.pending -= 1;
          if (b.pending === 0) {
            b.download_url = b.exportAt;
            b.download_url_expires_at = new Date(state.clock() + 3600_000).toISOString();
          }
        }
        return json(200, shownBackup(b));
      }
      if (method === "POST" && action === "export") {
        if (b.status !== "ready") return json(409, { type: "precondition_failed", message: "the backup is not ready" });
        if (state.exportFails) {
          state.exportFails = false;
          b.status = "error";
          return json(200, shownBackup(b));
        }
        b.exportAt = `${state.exportHost}/${b.id}/${b.fileName}`;
        exports.set(b.exportAt, b.bytes);
        if (state.exportReadyAfter > 0) b.pending = state.exportReadyAfter;
        else {
          b.download_url = b.exportAt;
          b.download_url_expires_at = new Date(state.clock() + 3600_000).toISOString();
        }
        return json(200, shownBackup(b));
      }
    }
    return json(404, { type: "not_found", message: `no such route in the fake: ${method} ${u.pathname}` });
  }

  return {
    fetch: fakeFetch,
    databases,
    backups,
    exports,
    calls,
    /** A backup of a database, as the provider takes one each day. `bytes`: what its export
     *  holds; `at`: its date (else `daysAgo` before now); `fileName`: the export's file. */
    addBackup(databaseId, { daysAgo = 0, at = null, dbSize = 52428800, status = "ready", bytes = Buffer.from("-- the export of a backup\n"), fileName = "backup.sql.gz" } = {}) {
      const d = databases.get(databaseId);
      const b = { id: randomUUID(), status, organization_id: account.organizationId, project_id: d.project_id, database_id: databaseId, created_at: at ?? new Date(Date.now() - daysAgo * 86_400_000).toISOString(), expires_at: null, size: bytes.length, db_size: dbSize, download_url: null, download_url_expires_at: null, region: d.region };
      Object.defineProperties(b, { bytes: { value: bytes, enumerable: false, writable: true }, fileName: { value: fileName, enumerable: false }, pending: { value: 0, enumerable: false, writable: true }, exportAt: { value: null, enumerable: false, writable: true } });
      backups.set(b.id, b);
      return b;
    },
    set exportReadyAfter(n) {
      state.exportReadyAfter = Number(n);
    },
    set exportFails(v) {
      state.exportFails = Boolean(v);
    },
    set exportHost(v) {
      state.exportHost = String(v);
    },
    set clock(f) {
      state.clock = f;
    },
    set createsIn(v) {
      state.createsIn = v;
    },
    set forbidReads(v) {
      state.forbidReads = v;
    },
    set forbidCreates(v) {
      state.forbidCreates = v;
    },
    set readyAfter(v) {
      state.readyAfter = v;
    },
  };
}
