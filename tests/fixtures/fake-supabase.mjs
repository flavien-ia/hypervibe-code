// fake-supabase.mjs - Supabase's Management API, in memory, for the recette of the supabase
// database module. Not a server: a `fetch` the module is handed in-process, which passes every
// other address on.
//
// It keeps what the real API keeps, as its OpenAPI description says (read on 23/09/2026): the
// token authenticates as a Bearer; organisations by slug; projects by a twenty-letter `ref`,
// "COMING_UP" before "ACTIVE_HEALTHY", "INACTIVE" once paused; ONE database password per
// project, set at creation or by PATCH, never shown back; the pooler's settings (a host shared
// by the region, the user naming the project); the Free plan's two ACTIVE projects across the
// account (a paused one does not count), a third refused.
//
//   const sb = fakeSupabase({ token, orgs: [{slug, name, plan?}], rights: true });
//                                       `plan`: what GET /v1/organizations/{slug} answers (absent:
//                                       the field is left out of the answer)
//   sb.fetch                         -> hand to the module
//   sb.projects                      -> Map ref -> project (with its current `password`)
//   sb.readyAfter = 2                -> a new or restored project answers COMING_UP that many times
//   sb.calls                         -> [{method, path}]
//   sb.queries                       -> [{ref, text, readOnly}] what the SQL endpoint received
//   sb.roles(ref)                    -> Map name -> {password, readOnly, grants: Set} the roles
//                                       the SQL endpoint made: the export's (lot 7, step 6c). A
//                                       statement it does not know, or one sent read-only that
//                                       writes, is refused, and a request is all or nothing

import { randomBytes } from "node:crypto";

const API = "https://api.supabase.com";

export function fakeSupabase({ token = `sbp_${randomBytes(20).toString("hex")}`, orgs = [{ slug: "org-essai-hypervibe", name: "Essai" }], rights = true, passthrough = fetch } = {}) {
  const projects = new Map();
  const calls = [];
  const queries = [];
  const state = { readyAfter: 2, freeLimit: 2, sizeBytes: 12582912 };

  const json = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const newRef = () => Array.from(randomBytes(20), (b) => String.fromCharCode(97 + (b % 26))).join("");
  const shown = (p) => {
    if (p.status === "COMING_UP" && p.pending <= 0) p.status = "ACTIVE_HEALTHY";
    const { password: _p, pending: _n, ...out } = p;
    return { ...out, database: { host: `db.${p.ref}.supabase.co`, version: "17.4", postgres_engine: "17", release_channel: "ga" } };
  };
  const active = () => [...projects.values()].filter((p) => p.status !== "INACTIVE").length;

  async function fakeFetch(url, init = {}) {
    const u = new URL(String(url));
    if (!String(url).startsWith(API)) return passthrough(url, init);
    const method = String(init.method ?? "GET").toUpperCase();
    const path = u.pathname;
    calls.push({ method, path });
    const auth = new Headers(init.headers ?? {}).get("authorization");
    if (auth !== `Bearer ${token}`) return json(401, { message: "Unauthorized" });
    if (!rights) return json(403, { message: "Forbidden resource" });
    const body = init.body ? JSON.parse(String(init.body)) : {};

    if (path === "/v1/organizations" && method === "GET") return json(200, orgs.map((o) => ({ id: o.slug, slug: o.slug, name: o.name })));
    const om = /^\/v1\/organizations\/([^/]+)$/.exec(path);
    if (om && method === "GET") {
      const o = orgs.find((x) => x.slug === decodeURIComponent(om[1]));
      if (!o) return json(404, { message: "Organization not found" });
      return json(200, { id: o.slug, name: o.name, ...(o.plan ? { plan: o.plan } : {}) });
    }
    if (path === "/v1/projects" && method === "GET") return json(200, [...projects.values()].map(shown));
    if (path === "/v1/projects" && method === "POST") {
      if (!body.db_pass || !body.name || !body.organization_slug) return json(400, { message: "db_pass, name and organization_slug are required" });
      if (!orgs.some((o) => o.slug === body.organization_slug)) return json(404, { message: "Organization not found" });
      if (active() >= state.freeLimit) return json(400, { message: "The following organization members have reached their maximum limits for the number of active free projects" });
      const ref = newRef();
      const p = { id: ref, ref, name: body.name, organization_id: body.organization_slug, organization_slug: body.organization_slug, region: body.region ?? "us-east-1", created_at: new Date().toISOString(), status: "COMING_UP", pending: state.readyAfter, password: body.db_pass };
      projects.set(ref, p);
      const { database: _d, ...made } = shown(p);
      return json(201, made);
    }
    const m = /^\/v1\/projects\/([a-z]{20})(\/.*)?$/.exec(path);
    if (!m) return json(404, { message: `no such route in the fake: ${method} ${path}` });
    const p = projects.get(m[1]);
    if (!p) return json(404, { message: "Project not found" });
    const rest = m[2] ?? "";
    if (rest === "" && method === "GET") {
      p.pending -= 1;
      return json(200, shown(p));
    }
    if (rest === "" && method === "DELETE") {
      projects.delete(p.ref);
      return json(200, { id: 1, ref: p.ref, name: p.name });
    }
    if (rest === "/pause" && method === "POST") {
      p.status = "INACTIVE";
      return json(200);
    }
    if (rest === "/restore" && method === "POST") {
      if (active() >= state.freeLimit) return json(400, { message: "maximum limits for the number of active free projects" });
      p.status = "COMING_UP";
      p.pending = state.readyAfter;
      return json(200);
    }
    if (p.status === "INACTIVE" && rest !== "/config/database/pooler") return json(400, { message: "Project is paused" });
    if (rest === "/database/password" && method === "PATCH") {
      if (!body.password) return json(400, { message: "password is required" });
      p.password = body.password;
      return json(200, { message: "Password updated" });
    }
    if (rest === "/config/database/pooler" && method === "GET") {
      const host = `aws-0-${p.region}.pooler.supabase.com`;
      return json(200, [{ identifier: p.ref, database_type: "PRIMARY", is_using_scram_auth: true, db_user: `postgres.${p.ref}`, db_host: host, db_port: 6543, db_name: "postgres", connection_string: `postgresql://postgres.${p.ref}:[YOUR-PASSWORD]@${host}:6543/postgres`, default_pool_size: 15, max_client_conn: 200, pool_mode: "transaction" }]);
    }
    if (rest === "/database/backups" && method === "GET") return json(200, { region: p.region, walg_enabled: false, pitr_enabled: false, backups: [], physical_backup_data: {} });
    if (rest === "/database/query" && method === "POST") {
      const text = String(body.query ?? "");
      queries.push({ ref: p.ref, text, readOnly: body.read_only !== false });
      if (/pg_database_size/.test(text)) return json(201, [{ bytes: state.sizeBytes }]);
      if (/^select rolname from pg_roles where rolname ~ /.test(text.trim())) {
        return json(201, [...(p.roles ?? new Map()).keys()].filter((n) => /^hv_export(_[0-9]+)?$/.test(n)).map((rolname) => ({ rolname })));
      }
      if (/\b(create|drop|alter|grant|revoke)\b/i.test(text)) {
        if (body.read_only !== false) return json(400, { message: "ERROR: 25006: cannot execute this statement in a read-only transaction" });
        // One request is one statement: all of it, or nothing, worked on a copy.
        const roles = new Map([...(p.roles ?? new Map())].map(([k, v]) => [k, { ...v, grants: new Set(v.grants) }]));
        const role = (name) => roles.get(name) ?? null;
        const missing = (name) => json(400, { message: `ERROR: 42704: role "${name}" does not exist` });
        const STATEMENTS = [
          [/^grant usage on schema public to ([a-z_0-9]+)$/, (r) => r.grants.add("usage:public")],
          [/^grant select on all tables in schema public to ([a-z_0-9]+)$/, (r) => r.grants.add("select:tables")],
          [/^alter default privileges for role postgres in schema public grant select on tables to ([a-z_0-9]+)$/, (r) => r.grants.add("default:select")],
          [/^alter default privileges for role postgres in schema public revoke select on tables from ([a-z_0-9]+)$/, (r) => r.grants.delete("default:select")],
          [/^revoke select on all tables in schema public from ([a-z_0-9]+)$/, (r) => r.grants.delete("select:tables")],
          [/^revoke usage on schema public from ([a-z_0-9]+)$/, (r) => r.grants.delete("usage:public")],
          [/^alter role ([a-z_0-9]+) set default_transaction_read_only = on$/, (r) => {
            r.readOnly = true;
          }],
        ];
        for (const statement of text.split(";").map((s) => s.trim()).filter(Boolean)) {
          let m2 = /^create role ([a-z_0-9]+) with login password '([^']*)'$/.exec(statement);
          if (m2) {
            if (roles.has(m2[1])) return json(400, { message: `ERROR: 42710: role "${m2[1]}" already exists` });
            roles.set(m2[1], { password: m2[2], readOnly: false, grants: new Set() });
            continue;
          }
          m2 = /^drop role ([a-z_0-9]+)$/.exec(statement);
          if (m2) {
            if (!role(m2[1])) return missing(m2[1]);
            if (role(m2[1]).grants.size) return json(400, { message: `ERROR: 2BP01: role "${m2[1]}" cannot be dropped because some objects depend on it` });
            roles.delete(m2[1]);
            continue;
          }
          const known = STATEMENTS.find(([re]) => re.test(statement));
          if (!known) return json(400, { message: `the fake does not know this statement: ${statement.slice(0, 80)}` });
          const name = known[0].exec(statement)[1];
          if (!role(name)) return missing(name);
          known[1](role(name));
        }
        p.roles = roles;
        return json(201, []);
      }
      return json(201, []);
    }
    return json(404, { message: `no such route in the fake: ${method} ${path}` });
  }

  return {
    fetch: fakeFetch,
    token,
    projects,
    calls,
    queries,
    roles: (ref) => projects.get(ref)?.roles ?? new Map(),
    set readyAfter(v) {
      state.readyAfter = v;
    },
    set freeLimit(v) {
      state.freeLimit = v;
    },
    set sizeBytes(v) {
      state.sizeBytes = v;
    },
  };
}
