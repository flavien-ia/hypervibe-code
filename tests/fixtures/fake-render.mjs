// fake-render.mjs - The part of Render's REST API the process module uses, in memory, for the
// process recettes. A `fetch` handed to the module in-process; or, for a recette that runs the
// harness's scripts as processes, the same fake behind a server on the loopback (`serveFake`),
// which they reach through HYPERVIBE_PROCESS_API: the module's only knob, honoured on the
// loopback only, so that it can never send the key anywhere else.
//
// It keeps what the real API keeps, and answers the way it answers where it matters, as Render's
// own description of its API says it (api-docs.render.com/openapi/render-public-api-1.json,
// version 1.0.0, read on 05/10/2026) and its documentation (render.com/docs, same day):
//   - one key opens every workspace of its account (`GET /owners`), and a service's name is
//     unique INSIDE a workspace, not across the account;
//   - a list, a service, its variables, its deployments and its logs have the shapes a read-only
//     trial on a real account found on 05/10/2026;
//   - lists are arrays of {<item>, cursor}, paginated by `limit` and `cursor`;
//   - a free plan exists for a web service only: a background worker asked on it is refused;
//   - a service's address is read in `serviceDetails.url`, and it is not always its name (the
//     address is unique across Render, the name only inside a workspace);
//   - a variable's value comes back on a list; writing one answers it too;
//   - triggering a deployment answers 201 with the deployment, or 202 without a body (queued);
//     a deployment then moves through its states one read at a time, as scripted;
//   - suspending and resuming answer 202, deleting answers 204;
//   - a repository Render's application cannot read is refused at creation.
//
//   const r = fakeRender({ key, owners: [{id, name, type}], pageSize, repos });
//     repos: the repositories Render may read (default: any github.com one)
//   r.fetch                       -> hand to the module
//   r.service({...})              -> seeds a service, returns it
//   r.services()                  -> every service, as stored
//   r.vars(serviceId)             -> its variables, as stored (values included: the recette's eyes)
//   r.deploy(serviceId, {...})    -> seeds a deployment ({states: ["build_in_progress", "live"], commit})
//   r.deploys(serviceId)          -> its deployments, newest first
//   r.domain(serviceId, name)     -> seeds a custom domain
//   r.logLines(serviceId, [...])  -> seeds log lines ({message, timestamp})
//   r.fail(method, pathRegex, status, {times, message}) -> the next matching calls answer `status`
//   r.queueNextDeploy(serviceId)  -> the next deployment triggered answers 202, without a body
//   r.stubborn(serviceId)         -> deleting, suspending or resuming it is accepted (204, 202)
//                                    and changes nothing: what Render accepted is not yet what it did
//   r.calls                       -> [{method, path, query, body}]
//   await serveFake(r)            -> {url, close}: the fake on 127.0.0.1, for HYPERVIBE_PROCESS_API

const API = "https://api.render.com/v1";

/** The fake behind an HTTP server on the loopback. The recette launches the scripts
 *  ASYNCHRONOUSLY: a synchronous launch would block the very process that answers them. */
export async function serveFake(r) {
  const { createServer } = await import("node:http");
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const answer = await r.fetch(`${API}${req.url.replace(/^\/v1/, "")}`, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks).toString("utf8") : undefined });
    res.writeHead(answer.status, { "content-type": "application/json" });
    res.end(await answer.text());
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      server.closeAllConnections?.();
      return new Promise((ok) => server.close(() => ok()));
    },
  };
}

const TYPES = ["static_site", "web_service", "private_service", "background_worker", "cron_job"];
const REGIONS = ["frankfurt", "oregon", "ohio", "singapore", "virginia"];
const TERMINAL = ["live", "deactivated", "build_failed", "update_failed", "canceled", "pre_deploy_failed"];

export function fakeRender({ key = "rnd_recette", owners = [{ id: "tea-perso", name: "Mon espace", type: "user" }], pageSize = 100, repos = null } = {}) {
  const services = new Map();
  const vars = new Map();
  const deploys = new Map();
  const domains = new Map();
  const logs = new Map();
  const failures = [];
  const queued = new Set();
  const stubborn = new Set();
  const calls = [];
  let seq = 0;
  // Render's identifiers: a prefix, then twenty lowercase letters and digits.
  const next = (prefix) => `${prefix}-${(seq += 1).toString(36).padStart(20, "0")}`;
  const now = () => new Date(Date.UTC(2026, 9, 5, 12, 0, seq)).toISOString();
  const json = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const error = (status, message) => json(status, { id: `err-${status}`, message });
  // Render's address is unique across Render: a name already taken somewhere gets a suffix.
  const slugOf = (name) => {
    const taken = new Set([...services.values()].map((s) => s.slug));
    if (!taken.has(name)) return name;
    for (let i = 1; ; i += 1) if (!taken.has(`${name}-${String(i).padStart(4, "0")}`)) return `${name}-${String(i).padStart(4, "0")}`;
  };

  function seedService({ id, name, ownerId = owners[0].id, type = "web_service", plan, region = "frankfurt", repo = "https://github.com/acme/atelier", branch = "main", rootDir = "", suspended = "not_suspended", url, runtime = "node", healthCheckPath = "" } = {}) {
    const slug = slugOf(name);
    const s = {
      id: id ?? next("srv"),
      autoDeploy: "yes",
      autoDeployTrigger: "commit",
      branch,
      createdAt: now(),
      dashboardUrl: "",
      name,
      notifyOnFail: "default",
      ownerId,
      repo,
      rootDir,
      slug,
      suspended,
      suspenders: suspended === "suspended" ? ["user"] : [],
      type,
      updatedAt: now(),
      serviceDetails: {
        env: runtime,
        runtime,
        plan: plan ?? (type === "web_service" ? "free" : "0.5c-512mb"),
        region,
        numInstances: 1,
        envSpecificDetails: {},
        ...(type === "web_service" ? { healthCheckPath, url: url ?? `https://${slug}.onrender.com` } : { url: "" }),
      },
    };
    s.dashboardUrl = `https://dashboard.render.com/${type === "web_service" ? "web" : "worker"}/${s.id}`;
    services.set(s.id, s);
    vars.set(s.id, new Map());
    deploys.set(s.id, []);
    return s;
  }

  function seedDeploy(serviceId, { id, states = ["live"], commit = "0123456789abcdef0123456789abcdef01234567", trigger = "api" } = {}) {
    const d = { id: id ?? next("dep"), commit: commit ? { id: commit, message: "recette", createdAt: now() } : undefined, status: states[0], trigger, createdAt: now(), updatedAt: now(), states: [...states] };
    deploys.get(serviceId).unshift(d);
    return d;
  }

  const publicDeploy = (d) => {
    const { states: _s, ...rest } = d;
    return rest;
  };

  function failing(method, path) {
    const i = failures.findIndex((f) => f.method === method && f.re.test(path) && f.times > 0);
    if (i < 0) return null;
    failures[i].times -= 1;
    return failures[i];
  }

  /** One page of a list, Render's way: [{<item>, cursor}], then the page after `cursor`. */
  function page(items, query, wrap) {
    const limit = Math.min(Number(query.get("limit") ?? 20), pageSize);
    const cursor = query.get("cursor");
    const start = cursor ? Number(cursor.replace(/^c/, "")) + 1 : 0;
    return items.slice(start, start + limit).map((it, k) => ({ [wrap]: it, cursor: `c${start + k}` }));
  }

  async function handle(method, path, query, body) {
    let m;
    if (method === "GET" && path === "/owners") {
      return json(200, page(owners.map((o) => ({ id: o.id, name: o.name, email: o.email ?? `${o.id}@example.test`, type: o.type ?? "team" })), query, "owner"));
    }
    if (method === "GET" && path === "/services") {
      // Render's `name` matches exactly, case included (read-only trial on a real account,
      // 05/10/2026; its description does not say). The fake takes the pessimistic reading, a name
      // CONTAINING it, so that the recette proves the module keeps the exact name by itself.
      const names = query.getAll("name");
      const nameMatches = (s) => names.some((x) => s.name.includes(x));
      const ownerIds = query.getAll("ownerId");
      const types = query.getAll("type");
      const list = [...services.values()].filter((s) => (!names.length || nameMatches(s)) && (!ownerIds.length || ownerIds.includes(s.ownerId)) && (!types.length || types.includes(s.type)));
      return json(200, page(list, query, "service"));
    }
    if (method === "POST" && path === "/services") {
      const b = body ?? {};
      if (!TYPES.includes(b.type) || !b.name || !b.ownerId) return error(400, "type, name and ownerId are required");
      if (!owners.some((o) => o.id === b.ownerId)) return error(404, "owner not found");
      if ([...services.values()].some((s) => s.ownerId === b.ownerId && s.name === b.name)) return error(409, `a service named ${b.name} already exists`);
      const d = b.serviceDetails ?? {};
      if (!d.runtime) return error(400, "serviceDetails.runtime is required");
      if (d.region && !REGIONS.includes(d.region)) return error(400, `invalid region ${d.region}`);
      if (d.plan === "free" && b.type !== "web_service" && b.type !== "static_site") return error(400, "the free instance type is not available for private services, background workers, or cron jobs");
      if (b.repo) {
        const readable = repos ? repos.includes(b.repo) : /^https:\/\/github\.com\/[^/]+\/[^/]+$/.test(b.repo);
        if (!readable) return error(400, "Render could not access the repository: make sure the Render GitHub app has access to it");
      }
      const s = seedService({ name: b.name, ownerId: b.ownerId, type: b.type, plan: d.plan, region: d.region ?? "oregon", repo: b.repo, branch: b.branch ?? "main", rootDir: b.rootDir ?? "", runtime: d.runtime, healthCheckPath: d.healthCheckPath ?? "" });
      s.serviceDetails.envSpecificDetails = d.envSpecificDetails ?? {};
      s.autoDeployTrigger = b.autoDeployTrigger ?? "commit";
      for (const e of b.envVars ?? []) vars.get(s.id).set(e.key, e.generateValue ? `gen-${e.key.toLowerCase()}` : e.value);
      const dep = seedDeploy(s.id, { states: ["build_in_progress", "live"], commit: "fedcba9876543210fedcba9876543210fedcba98", trigger: "service_updated" });
      return json(201, { service: s, deployId: dep.id });
    }
    if ((m = /^\/services\/([^/]+)$/.exec(path))) {
      const s = services.get(m[1]);
      if (!s) return error(404, "service not found");
      if (method === "GET") return json(200, s);
      if (method === "DELETE") {
        if (stubborn.has(s.id)) return json(204);
        services.delete(s.id);
        vars.delete(s.id);
        deploys.delete(s.id);
        return json(204);
      }
    }
    if ((m = /^\/services\/([^/]+)\/(suspend|resume)$/.exec(path)) && method === "POST") {
      const s = services.get(m[1]);
      if (!s) return error(404, "service not found");
      if (stubborn.has(s.id)) return json(202);
      s.suspended = m[2] === "suspend" ? "suspended" : "not_suspended";
      s.suspenders = m[2] === "suspend" ? ["user"] : [];
      return json(202);
    }
    if ((m = /^\/services\/([^/]+)\/env-vars$/.exec(path)) && method === "GET") {
      if (!services.has(m[1])) return error(404, "service not found");
      return json(200, page([...vars.get(m[1]).entries()].map(([k, v]) => ({ key: k, value: v })), query, "envVar"));
    }
    if ((m = /^\/services\/([^/]+)\/env-vars\/([^/]+)$/.exec(path))) {
      if (!services.has(m[1])) return error(404, "service not found");
      const k = decodeURIComponent(m[2]);
      const store = vars.get(m[1]);
      if (method === "PUT") {
        const b = body ?? {};
        if (typeof b.value !== "string" && b.generateValue !== true) return error(400, "value or generateValue is required");
        const v = b.generateValue ? `gen-${k.toLowerCase()}` : b.value;
        store.set(k, v);
        return json(200, { key: k, value: v });
      }
      if (method === "DELETE") {
        if (!store.has(k)) return error(404, "environment variable not found");
        store.delete(k);
        return json(204);
      }
    }
    if ((m = /^\/services\/([^/]+)\/deploys$/.exec(path))) {
      const list = deploys.get(m[1]);
      if (!list) return error(404, "service not found");
      if (method === "POST") {
        const b = body ?? {};
        if (queued.has(m[1])) {
          queued.delete(m[1]);
          seedDeploy(m[1], { states: ["queued", "build_in_progress", "live"], commit: b.commitId ?? list[0]?.commit?.id ?? null });
          return json(202);
        }
        const d = seedDeploy(m[1], { states: ["build_in_progress", "update_in_progress", "live"], commit: b.commitId ?? list[0]?.commit?.id ?? "0123456789abcdef0123456789abcdef01234567" });
        return json(201, publicDeploy(d));
      }
      if (method === "GET") return json(200, page(list.map(publicDeploy), query, "deploy"));
    }
    if ((m = /^\/services\/([^/]+)\/deploys\/([^/]+)$/.exec(path)) && method === "GET") {
      const d = (deploys.get(m[1]) ?? []).find((x) => x.id === m[2]);
      if (!d) return error(404, "deploy not found");
      // One read, one step: the state the recette scripted, then the next one.
      const answer = publicDeploy(d);
      if (d.states.length > 1) d.states.shift();
      d.status = d.states[0];
      if (TERMINAL.includes(d.status)) d.finishedAt ??= now();
      return json(200, answer);
    }
    if ((m = /^\/services\/([^/]+)\/custom-domains$/.exec(path)) && method === "GET") {
      if (!services.has(m[1])) return error(404, "service not found");
      return json(200, page((domains.get(m[1]) ?? []).map((name) => ({ id: `cdm-${name}`, name, domainType: "apex", verificationStatus: "verified" })), query, "customDomain"));
    }
    if (method === "GET" && path === "/logs") {
      if (!query.get("ownerId") || !query.getAll("resource").length) return error(400, "ownerId and resource are required");
      const lines = query.getAll("resource").flatMap((id) => logs.get(id) ?? []);
      return json(200, { hasMore: false, nextStartTime: now(), nextEndTime: now(), logs: lines.map((l, i) => ({ id: `log-${i}`, message: l.message, timestamp: l.timestamp, labels: [] })) });
    }
    return error(404, `no such route in the fake: ${method} ${path}`);
  }

  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const path = u.pathname.replace(/^\/v1/, "");
    const method = (init.method ?? "GET").toUpperCase();
    let body = null;
    try {
      body = init.body ? JSON.parse(init.body) : null;
    } catch {
      body = null;
    }
    calls.push({ method, path, query: Object.fromEntries(u.searchParams), body });
    const auth = (init.headers?.authorization ?? init.headers?.Authorization ?? "").toString();
    if (auth !== `Bearer ${key}`) return error(401, "Unauthorized");
    const f = failing(method, path);
    if (f) return error(f.status, f.message ?? `scripted failure ${f.status}`);
    return handle(method, path, u.searchParams, body);
  };

  return {
    fetch: fetchImpl,
    calls,
    service: (spec) => seedService(spec),
    services: () => [...services.values()],
    vars: (id) => vars.get(id),
    deploy: (id, spec) => seedDeploy(id, spec),
    deploys: (id) => deploys.get(id) ?? [],
    domain: (id, name) => domains.set(id, [...(domains.get(id) ?? []), name]),
    logLines: (id, lines) => logs.set(id, lines),
    fail: (method, re, status, { times = 1, message } = {}) => failures.push({ method, re, status, times, message }),
    queueNextDeploy: (id) => queued.add(id),
    stubborn: (id) => stubborn.add(id),
  };
}
