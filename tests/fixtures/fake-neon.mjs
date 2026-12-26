// fake-neon.mjs - A Neon account that lives in memory: the management API and SQL over HTTP.
//
// For the recettes of the database capability. It answers the routes the module calls, with
// the shapes the real API answers (checked against the module's real run of 20/09/2026),
// and it can be told to fail: a refused key, a throttled API, a creation that lands in
// another region. Everything it received is kept in `calls`, so a recette can prove that a
// secret never travelled where it should not.
//
//   const neon = fakeNeon();            neon.fetch is a fetch
//   neon.addProject("vitrine")          an existing database
//   neon.fail = { "GET /projects": 403 }

const json = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

export const FAKE_PASSWORD = "motdepasse-qui-ne-doit-jamais-sortir";

// `defaultOrg`: the organisation a listing WITHOUT org_id answers for, as Neon does for a personal
// key (unset: every project, as before).
// `personalKey`: under `keyKind: "organisation"`, the one key the organisation's api_keys accept
// (Neon answers every other one 404 « This endpoint requires a personal API key », 09/12/2026).
export function fakeNeon({ organisations = [], keyKind = "personal", defaultOrg, personalKey } = {}) {
  const state = {
    projects: [],
    keys: [],
    calls: [],
    sql: [],
    /** `"<METHOD> <path prefix>": status` answered instead of the real thing. */
    fail: {},
    /** The region a creation REALLY lands in, whatever was asked (a provider can do that). */
    createsIn: null,
    /** Set to true to answer a creation without any region. */
    silentRegion: false,
    /** Set to true for a database that does not say what it weighs. */
    sizeUnread: false,
    passwordSerial: 1,
    organisations,
  };
  let serial = 1;
  const id = (p) => `${p}-${serial++}`;
  const host = (p, pooled) => `ep-${p.id}${pooled ? "-pooler" : ""}.eu-central-1.aws.neon.tech`;
  const uri = (p, branch, pooled) => `postgresql://owner:${FAKE_PASSWORD}-${p.passwordSerial}@${host(p, pooled)}/neondb?sslmode=require&branch=${branch.id}`;

  // `logicalSize`: the size of its main branch, where Neon computes the free plan's cap (by
  // default the project's own figure); `syntheticSize`: that legacy figure, 0 on a usage-based plan.
  function addProject(name, { region = "aws-eu-central-1", orgId = null, idle = false, logicalSize = 12 * 1024 * 1024, syntheticSize = 12 * 1024 * 1024 } = {}) {
    const p = {
      id: id("proj"),
      name,
      region_id: region,
      org_id: orgId,
      passwordSerial: 1,
      synthetic_storage_size: syntheticSize,
      compute_time_seconds: 7200,
      data_transfer_bytes: 50 * 1024 * 1024,
      branches: [{ id: id("br"), name: "main", default: true, created_at: "2026-09-01T00:00:00Z", logical_size: logicalSize }],
      endpoints: [{ id: id("ep"), current_state: idle ? "idle" : "active" }],
    };
    // The endpoints API names the DIRECT host: a pooled connection carries `-pooler` on top.
    p.endpoints[0].host = host(p, false);
    state.projects.push(p);
    return p;
  }

  const failing = (method, path) => {
    for (const [key, status] of Object.entries(state.fail)) {
      const [m, prefix] = key.split(" ");
      if (m === method && path.startsWith(prefix)) return status;
    }
    return null;
  };

  async function fetchImpl(url, init = {}) {
    const method = init.method || "GET";
    const u = new URL(url);
    const headers = init.headers || {};
    state.calls.push({ method, url: String(url), headers, body: init.body ?? null });

    // ── SQL over HTTP ──
    if (u.pathname === "/sql") {
      const body = JSON.parse(init.body);
      state.sql.push({ host: u.hostname, connection: headers["Neon-Connection-String"], body });
      if (state.fail["POST /sql"]) return json(state.fail["POST /sql"], { message: "refused" });
      // The roles of the database the host belongs to, as its statements made them (the export's
      // role: created, bounded, dropped), and what the database weighs.
      const owning = state.projects.find((x) => u.hostname.startsWith(`ep-${x.id}`));
      const roles = owning ? (owning.roles ??= new Map()) : new Map();
      const one = (q) => {
        if (/boom/i.test(q)) return null;
        if (/select 1/i.test(q)) return { rows: [{ ok: "1" }], rowCount: 1, command: "SELECT" };
        const text = q.trim();
        if (/^select rolname from pg_roles where rolname ~ /i.test(text)) {
          const found = [...roles.keys()].filter((n) => /^hv_export(_[0-9]+)?$/.test(n));
          return { rows: found.map((rolname) => ({ rolname })), rowCount: found.length, command: "SELECT" };
        }
        if (/^select pg_database_size/i.test(text)) {
          if (state.sizeUnread) return null;
          return { rows: [{ bytes: String(owning?.branches[0]?.logical_size ?? 0) }], rowCount: 1, command: "SELECT" };
        }
        let m;
        if ((m = /^create role (\w+) with login password '([^']*)'$/i.exec(text))) {
          if (roles.has(m[1])) return null;
          roles.set(m[1], { password: m[2], readOnly: false, grants: new Set() });
        } else if ((m = /^alter role (\w+) set default_transaction_read_only = on$/i.exec(text))) {
          roles.get(m[1]).readOnly = true;
        } else if ((m = /^grant usage on schema public to (\w+)$/i.exec(text))) {
          roles.get(m[1]).grants.add("usage:public");
        } else if ((m = /^grant select on all tables in schema public to (\w+)$/i.exec(text))) {
          roles.get(m[1]).grants.add("select:tables");
        } else if ((m = /^alter default privileges for role "([^"]+)" in schema public grant select on tables to (\w+)$/i.exec(text))) {
          roles.get(m[2]).grants.add(`default:select:${m[1]}`);
        } else if ((m = /^alter default privileges for role "[^"]+" in schema public revoke select on tables from (\w+)$/i.exec(text))) {
          roles.get(m[1])?.grants.delete([...(roles.get(m[1])?.grants ?? [])].find((g) => g.startsWith("default:select:")));
        } else if ((m = /^revoke select on all tables in schema public from (\w+)$/i.exec(text))) {
          roles.get(m[1])?.grants.delete("select:tables");
        } else if ((m = /^revoke usage on schema public from (\w+)$/i.exec(text))) {
          roles.get(m[1])?.grants.delete("usage:public");
        } else if ((m = /^drop role (\w+)$/i.exec(text))) {
          if (!roles.has(m[1]) || roles.get(m[1]).grants.size) return null;
          roles.delete(m[1]);
        }
        return { rows: [], rowCount: 0, command: text.split(/\s+/)[0].toUpperCase() };
      };
      if (body.queries) {
        const results = body.queries.map((q) => one(q.query));
        if (results.includes(null)) return json(400, { message: "boom in the batch" });
        return json(200, { results });
      }
      const r = one(body.query);
      return r ? json(200, r) : json(400, { message: "boom" });
    }

    // ── the management API ──
    const path = u.pathname.replace("/api/v2", "");
    const forced = failing(method, path);
    if (forced) return json(forced, { message: "refused" });

    if (path === "/users/me/organizations") {
      if (keyKind === "organisation") return json(403, { message: "not allowed for an organisation key" });
      return json(200, { organizations: state.organisations });
    }
    if (path === "/projects" && method === "GET") {
      const org = u.searchParams.get("org_id");
      const visible = state.projects.filter((p) => (org ? p.org_id === org : defaultOrg === undefined || p.org_id === defaultOrg));
      return json(200, { projects: visible.map(({ branches, endpoints, passwordSerial, ...p }) => p), pagination: {} });
    }
    if (path === "/projects" && method === "POST") {
      const asked = JSON.parse(init.body).project;
      if (state.projects.some((p) => p.name === asked.name)) return json(409, { message: "name already in use" });
      const p = addProject(asked.name, { region: state.silentRegion ? undefined : state.createsIn ?? asked.region_id, orgId: asked.org_id ?? null });
      if (state.silentRegion) delete p.region_id;
      return json(201, { project: { id: p.id, name: p.name, region_id: p.region_id }, connection_uris: [{ connection_uri: uri(p, p.branches[0], false) }] });
    }
    const m = /^\/projects\/([^/]+)(\/.*)?$/.exec(path);
    if (m) {
      const p = state.projects.find((x) => x.id === decodeURIComponent(m[1]));
      if (!p) return json(404, { message: "project not found" });
      const rest = m[2] ?? "";
      if (rest === "" && method === "GET") {
        const { branches, endpoints, passwordSerial, ...pub } = p;
        return json(200, { project: pub });
      }
      if (rest === "" && method === "PATCH") {
        p.name = JSON.parse(init.body).project.name;
        return json(200, { project: { id: p.id, name: p.name } });
      }
      if (rest === "" && method === "DELETE") {
        state.projects = state.projects.filter((x) => x !== p);
        return json(200, {});
      }
      if (rest === "/branches" && method === "GET") return json(200, { branches: p.branches });
      if (rest === "/branches" && method === "POST") {
        const asked = JSON.parse(init.body).branch;
        const b = { id: id("br"), name: asked.name, parent_id: asked.parent_id, default: false, created_at: new Date().toISOString() };
        p.branches.push(b);
        return json(201, { branch: b });
      }
      const br = /^\/branches\/([^/]+)(\/.*)?$/.exec(rest);
      if (br) {
        const b = p.branches.find((x) => x.id === decodeURIComponent(br[1]));
        if (!b) return json(404, { message: "branch not found" });
        if (!br[2] && method === "DELETE") {
          p.branches = p.branches.filter((x) => x !== b);
          return json(200, {});
        }
        if (br[2] === "/databases") return json(200, { databases: [{ name: "neondb", owner_name: "owner" }] });
        if (/^\/roles\/[^/]+\/reset_password$/.test(br[2]) && method === "POST") {
          p.passwordSerial += 1;
          return json(200, { role: { name: "owner" } });
        }
      }
      if (rest === "/connection_uri") {
        const b = p.branches.find((x) => x.id === u.searchParams.get("branch_id"));
        if (!b) return json(404, { message: "branch not found" });
        return json(200, { uri: uri(p, b, u.searchParams.get("pooled") === "true") });
      }
      // A transfer request (requestTransfer): nothing moves until it is accepted, and it expires.
      // `state.refusesTransfersInto`: an organisation that cannot receive (406); `state.lostTransfers`:
      // an acceptance answered and never applied (what a read-back catches).
      if (rest === "/transfer_requests" && method === "POST") {
        const asked = JSON.parse(init.body ?? "{}");
        const t = { id: `tr${serial++}-0000-4000-8000-000000000000`, project_id: p.id, expires_at: new Date(Date.now() + (asked.ttl_seconds ?? 86400) * 1000).toISOString(), accepted: false };
        (state.transfers ??= []).push(t);
        return json(201, { id: t.id, project_id: t.project_id, expires_at: t.expires_at, created_at: new Date().toISOString() });
      }
      const tr = /^\/transfer_requests\/([^/]+)$/.exec(rest);
      if (tr && method === "PUT") {
        const t = (state.transfers ?? []).find((x) => x.id === decodeURIComponent(tr[1]) && x.project_id === p.id);
        if (!t || t.accepted || Date.parse(t.expires_at) <= Date.now()) return json(404, { message: "transfer request not found" });
        const asked = JSON.parse(init.body ?? "{}");
        if (state.refusesTransfersInto && state.refusesTransfersInto === asked.org_id) return json(406, { message: "the organization cannot receive this project" });
        t.accepted = true;
        if (!state.lostTransfers) p.org_id = asked.org_id;
        return json(204, {});
      }
      if (rest === "/endpoints") return json(200, { endpoints: p.endpoints });
      const ep = /^\/endpoints\/([^/]+)\/suspend$/.exec(rest);
      if (ep && method === "POST") {
        const e = p.endpoints.find((x) => x.id === ep[1]);
        if (e) e.current_state = "idle";
        return json(200, {});
      }
    }
    const k = /^\/organizations\/([^/]+)\/api_keys(?:\/([^/]+))?$/.exec(path);
    if (k) {
      if (keyKind === "organisation" && headers.Authorization !== `Bearer ${personalKey}`) return json(404, { message: "This endpoint requires a personal API key" });
      if (method === "GET") return json(200, state.keys.filter((x) => x.org === k[1]).map(({ secret, ...pub }) => pub));
      if (method === "POST") {
        const asked = JSON.parse(init.body);
        if (state.keys.some((x) => x.name === asked.key_name)) return json(409, { message: "a key of that name exists" });
        const key = { id: id("key"), org: k[1], name: asked.key_name, project_id: asked.project_id, created_at: new Date(Date.now() + serial).toISOString(), secret: `napi_${id("secret")}-qui-ne-doit-jamais-sortir` };
        state.keys.push(key);
        return json(200, { id: key.id, key: key.secret });
      }
      if (method === "DELETE") {
        state.keys = state.keys.filter((x) => x.id !== k[2]);
        return json(200, {});
      }
    }
    return json(404, { message: `unexpected ${method} ${path}` });
  }

  return {
    fetch: fetchImpl,
    state,
    addProject,
    /** The roles SQL made on a database, by name: {password, readOnly, grants}. */
    roles: (projectId) => state.projects.find((x) => x.id === projectId)?.roles ?? new Map(),
    get calls() {
      return state.calls;
    },
    set fail(v) {
      state.fail = v;
    },
    /** Every string the fake received or answered about, for "the secret went nowhere else". */
    everythingSent: () => JSON.stringify(state.calls.map((c) => [c.url, c.body])),
  };
}
