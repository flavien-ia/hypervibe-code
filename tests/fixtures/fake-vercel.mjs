// fake-vercel.mjs - The part of the Vercel REST API the host module uses, in memory, for the
// host recettes. A `fetch` handed to the module in-process; or, for a recette that runs the
// harness's scripts as processes, the same fake behind a server on the loopback (`serveFake`),
// which they reach through HYPERVIBE_HOST_API: the module's only knob, honoured on the loopback
// only, so that it can never send a token anywhere else.
//
// It keeps what the real API keeps, and answers the way it answers where it matters (measured
// on real accounts on 17/09/2026, or read in its reference, openapi.vercel.sh, on 27/09/2026):
//   - a project name is unique per space; on a current account (`northstar`) there is no
//     personal space, and a call without teamId answers for the DEFAULT team;
//   - lists are paginated with `pagination.next`, a timestamp passed back as `until`;
//   - a sensitive variable cannot target development (HTTP 400), and two entries of one key
//     cannot share an environment (the creation answers 201 with the refusal in `failed`);
//   - a deployment moves through its states one read at a time, as scripted;
//   - an address of the host's own domain is known as an alias or as a deployment's URL;
//   - a token can be made limited to ONE project (since 30/07/2026): only a classic token of the
//     whole account may make one (403 otherwise, with Vercel's own words), it is shown once
//     (`bearerToken`), and it opens its project's resources only: another project, the account,
//     its teams and its tokens answer 403.
//
//   const v = fakeVercel({ token, northstar, teams: [{id, slug, name, plan}], pageSize, classic, login, gitNamespaces });
//     gitNamespaces: the accounts where Vercel's application is installed on the forge
//     classic: false, a token limited to a team or a project; login: true, the sign-in of Vercel's
//     command line (its OAuth application): neither may make a key, each refused in its own words
//   v.fetch                  -> hand to the module
//   v.project({...})         -> seeds a project, returns it
//   v.env(projectId)         -> its variables, as stored (values included: the recette's eyes)
//   v.deployment({...})      -> seeds a deployment ({states: ["QUEUED","BUILDING","READY"]})
//   v.fail(method, pathRegex, status, {times}) -> the next matching calls answer `status`
//   v.calls                  -> [{method, path, query, by}]  (`by`: "account" or a made token's id)
//   v.tokens                 -> the tokens made, with their bearer (the recette's eyes)
//   await serveFake(v)       -> {url, close}: the fake on 127.0.0.1, for HYPERVIBE_HOST_API
//
// For the stand-in of Vercel's command line (fake-vercel-cli.mjs), one route of its own:
//   POST /_fake/cli-deploy {production, meta}  -> a READY deployment of the token's project; a
//     first production deployment gives the site its address on the host's domain, as Vercel does.

const API = "https://api.vercel.com";

/** The fake behind an HTTP server on the loopback. The recette launches the scripts
 *  ASYNCHRONOUSLY: a synchronous launch would block the very process that answers them. */
export async function serveFake(v) {
  const { createServer } = await import("node:http");
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const r = await v.fetch(`${API}${req.url}`, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks).toString("utf8") : undefined });
    res.writeHead(r.status, { "content-type": "application/json" });
    res.end(await r.text());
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

// `charges`: the lines the billing route answers (FOCUS 1.3, one JSON object per line), or a status
// (403: a key whose role does not see the billing) (the corrective 3.4.16, reported in R5c).
export function fakeVercel({ token = "vercel-recette-token", northstar = true, user = {}, teams = [{ id: "team_defaut", slug: "defaut", name: "Défaut", plan: "hobby" }], pageSize = 100, userPlan = "hobby", classic = true, login = false, gitNamespaces = [], charges = [] } = {}) {
  const me = { id: "user_recette", username: "personne", version: northstar ? "northstar" : undefined, defaultTeamId: northstar ? teams[0]?.id ?? null : null, billing: { plan: userPlan }, ...user };
  const projects = [];
  const envs = new Map();
  const deployments = [];
  const aliases = new Map();
  const domains = new Map();
  let keepOnDelete = false;
  // ignoreRedirect: a redirect answered and never applied (what a read-back catches).
  let ignoreRedirect = false;
  const failures = [];
  const calls = [];
  /** Tokens made through the API: {id, name, bearer, projectId, createdAt}. */
  const tokens = [];
  // The fake's clock starts in the CURRENT month, a few minutes ago: what it creates is then
  // "this month's". With a fixed date (21/09/2026 until then), the count of the month's
  // deployments read zero from the first day of the next month (found on 01/10/2026).
  const today = new Date();
  let clock = Math.max(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1) + 1000, Date.now() - 300_000);
  let seq = 0;
  const nextId = (p) => `${p}_${(seq += 1).toString().padStart(6, "0")}`;

  // No content (204): no body at all, as the real answer (a Response refuses one there).
  const json = (status, body) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const error = (status, message, code = "bad_request") => json(status, { error: { code, message } });

  /** The account a call acts on: the team named, else the default team (northstar), else the
   *  personal account. */
  const accountOf = (q) => q.get("teamId") || (northstar ? me.defaultTeamId : me.id);
  const teamKnown = (id) => id === me.id || teams.some((t) => t.id === id);

  function project({ name, accountId = northstar ? me.defaultTeamId : me.id, region = null, link = null, aliases: prodAliases = [] } = {}) {
    const p = { id: nextId("prj"), name, accountId, serverlessFunctionRegion: region, link, paused: false, createdAt: (clock += 1000), targets: { production: { alias: [...prodAliases] } } };
    projects.push(p);
    envs.set(p.id, []);
    for (const a of prodAliases) aliases.set(a, { projectId: p.id });
    return p;
  }
  function deployment({ projectId, sha = null, ref = "main", target = null, states = ["READY"], url = null, commitShaKey = "githubCommitSha" } = {}) {
    const p = projects.find((x) => x.id === projectId);
    const d = {
      uid: nextId("dpl"),
      projectId,
      url: url ?? `${p?.name ?? "site"}-${Math.random().toString(36).slice(2, 11).padEnd(9, "x")}-${teams[0]?.slug ?? "perso"}.vercel.app`,
      target,
      meta: { ...(sha ? { [commitShaKey]: sha } : {}), githubCommitRef: ref },
      states: [...states],
      createdAt: (clock += 1000),
      inspectorUrl: `https://vercel.com/inspect/${seq}`,
    };
    deployments.push(d);
    return d;
  }
  const stateOf = (d) => d.states[0];
  const advance = (d) => {
    if (d.states.length > 1) d.states.shift();
  };
  const view = (d) => ({ uid: d.uid, id: d.uid, url: d.url, target: d.target, readyState: stateOf(d), state: stateOf(d), meta: d.meta, projectId: d.projectId, createdAt: d.createdAt, created: d.createdAt, inspectorUrl: d.inspectorUrl });

  function page(list, q) {
    const limit = Math.min(Number(q.get("limit") || pageSize), pageSize);
    const until = q.get("until") ? Number(q.get("until")) : Infinity;
    const sorted = list.filter((x) => x.createdAt < until).sort((a, b) => b.createdAt - a.createdAt);
    const items = sorted.slice(0, limit);
    const more = sorted.length > limit;
    return { items, pagination: { count: items.length, next: more ? items[items.length - 1].createdAt : null, prev: null } };
  }

  const findProject = (key, account) => projects.find((p) => (p.id === key || p.name === key) && (p.id === key ? true : p.accountId === account));

  const tokenView = (t) => ({ id: t.id, name: t.name, type: "oauth2-token", origin: "manual", scopes: t.projectId ? [{ type: "project", projectId: t.projectId, origin: "manual" }] : [{ type: "user", origin: "manual" }], createdAt: t.createdAt, activeAt: t.createdAt, expiresAt: t.expiresAt ?? undefined });

  /** A token limited to a project opens that project's resources, and nothing else: another
   *  project, the account, its teams and its tokens answer 403. null when the call is in scope. */
  function outsideScope(made, method, path, q, body) {
    let m;
    const deny = () => error(403, "The token is not authorized to access this resource.", "forbidden");
    if (method === "POST" && /^\/v3\/user\/tokens$/.test(path)) return error(403, `To create a token you must be authenticated to scope "${me.username}".`, "forbidden");
    // The account, as Vercel answers it to such a key (measured on 28/09/2026): not found.
    if (/^\/v2\/user$/.test(path)) return error(404, "User not found.", "not_found");
    if ((m = /^\/v\d+\/projects\/([^/]+)(?:\/.*)?$/.exec(path))) {
      const key = decodeURIComponent(m[1]);
      const p = projects.find((x) => x.id === key || x.name === key);
      return p && p.id === made.projectId ? null : deny();
    }
    if (/^\/v\d+\/deployments$/.test(path)) return (method === "POST" ? body?.project : q.get("projectId")) === made.projectId ? null : deny();
    if ((m = /^\/v\d+\/deployments\/([^/]+)$/.exec(path))) {
      const key = decodeURIComponent(m[1]);
      const d = deployments.find((x) => x.uid === key || x.url === key);
      return !d || d.projectId === made.projectId ? null : deny();
    }
    if (path === "/_fake/cli-deploy") return null;
    // A preview's fixed address (2.5.16): the site's own deployments and the site's own names.
    if ((m = /^\/v2\/deployments\/([^/]+)\/aliases$/.exec(path)) && method === "POST") {
      const key = decodeURIComponent(m[1]);
      const d = deployments.find((x) => x.uid === key || x.url === key);
      if (d && d.projectId !== made.projectId) return deny();
      const held = aliases.get(body?.alias);
      return held && held.projectId !== made.projectId && projects.some((x) => x.id === held.projectId) ? deny() : null;
    }
    if ((m = /^\/v4\/aliases\/([^/]+)$/.exec(path)) && method === "GET") {
      const held = aliases.get(decodeURIComponent(m[1]));
      return !held || held.projectId === made.projectId ? null : deny();
    }
    if (/^\/v4\/aliases$/.test(path) && method === "GET") return q.get("projectId") === made.projectId ? null : deny();
    if ((m = /^\/v2\/aliases\/([^/]+)$/.exec(path)) && method === "DELETE") {
      const key = decodeURIComponent(m[1]);
      const held = aliases.get(key) ?? [...aliases.values()].find((a) => a.uid === key);
      return !held || held.projectId === made.projectId ? null : deny();
    }
    return deny();
  }

  async function handle(url, init) {
    const u = new URL(url);
    const method = (init.method || "GET").toUpperCase();
    const path = u.pathname;
    const q = u.searchParams;
    const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    const bearer = String(headers.authorization ?? "").replace(/^Bearer /, "");
    const made = tokens.find((t) => t.bearer === bearer) ?? null;
    calls.push({ method, path, query: Object.fromEntries(q), by: made ? made.id : bearer === token ? "account" : "unknown" });
    for (const f of failures) {
      if (f.times > 0 && f.method === method && f.path.test(path)) {
        f.times -= 1;
        return error(f.status, "scripted failure", "scripted");
      }
    }
    if (bearer !== token && !made) return error(403, "Not authorized", "forbidden");
    const body = init.body ? JSON.parse(String(init.body)) : null;
    const account = accountOf(q);
    if (q.get("teamId") && !teamKnown(q.get("teamId"))) return error(403, "You don't have permission to access this team", "forbidden");
    if (made) {
      const refusal = outsideScope(made, method, path, q, body);
      if (refusal) return refusal;
    }
    let m;

    // tokens: the account's, never a team's
    if (method === "POST" && /^\/v3\/user\/tokens$/.test(path)) {
      if (login) return error(403, "Cannot create tokens for this app.", "forbidden");
      if (!classic) return error(403, "Only user authentication tokens can be used to create new tokens.", "forbidden");
      if (!body?.name) return error(400, "The name is required");
      if (body.projectId && !projects.some((p) => p.id === body.projectId)) return error(404, "Project not found", "not_found");
      // As Vercel: a key limited to a project is made in that project's team, never without one
      // (measured on 28/09/2026).
      if (body.projectId) {
        const owner = projects.find((p) => p.id === body.projectId).accountId;
        if (!q.get("teamId") || !String(owner).startsWith("team_")) return error(400, "Project-scoped tokens must be created within a team scope", "bad_request");
        if (q.get("teamId") !== owner) return error(404, "Project not found", "not_found");
      }
      const t = { id: nextId("tok"), name: body.name, bearer: `vcp_recette_${(seq += 1).toString(36)}_${Math.random().toString(36).slice(2, 10)}`, projectId: body.projectId ?? null, createdAt: (clock += 1000), expiresAt: body.expiresAt ?? null };
      tokens.push(t);
      return json(200, { token: tokenView(t), bearerToken: t.bearer });
    }
    if (method === "GET" && /^\/v\d+\/user\/tokens$/.test(path)) {
      const { items, pagination } = page(tokens, q);
      return json(200, { tokens: items.map(tokenView), pagination });
    }
    if (method === "DELETE" && (m = /^\/v3\/user\/tokens\/([^/]+)$/.exec(path))) {
      const t = tokens.find((x) => x.id === decodeURIComponent(m[1]));
      if (!t) return error(404, "The token was not found", "not_found");
      tokens.splice(tokens.indexOf(t), 1);
      return json(200, { tokenId: t.id });
    }

    // the stand-in of the command line deploys through here (fake-vercel-cli.mjs)
    if (method === "POST" && path === "/_fake/cli-deploy") {
      const p = projects.find((x) => x.id === (made ? made.projectId : body?.projectId));
      if (!p) return error(404, "Project not found", "not_found");
      const d = deployment({ projectId: p.id, sha: body?.meta?.commitSha ?? null, ref: body?.meta?.commitRef ?? null, target: body?.production ? "production" : null, states: ["READY"], commitShaKey: "commitSha" });
      if (body?.production && !(p.targets.production.alias ?? []).length) {
        const host = `${p.name}.vercel.app`;
        p.targets.production.alias.push(host);
        aliases.set(host, { projectId: p.id });
      }
      return json(200, { id: d.uid, url: `https://${d.url}` });
    }

    // a site's link to its repository
    if ((m = /^\/v\d+\/projects\/([^/]+)\/link$/.exec(path)) && method === "DELETE") {
      const p = findProject(decodeURIComponent(m[1]), account);
      if (!p || p.accountId !== account) return error(404, "Project not found", "not_found");
      p.link = null;
      return json(200, p);
    }

    // Vercel's application on the forge: the account's installations, never a team's (the real
    // API refuses a teamId with 400, measured on 30/09/2026).
    if (method === "GET" && path === "/v1/integrations/git-namespaces") {
      if (q.has("teamId") || q.has("slug")) return error(400, "Invalid request: specifying `teamId` or `slug` is not supported by this endpoint.", "bad_request");
      return json(200, gitNamespaces.filter((n) => !q.get("provider") || n.provider === q.get("provider")));
    }
    if (method === "GET" && /^\/v2\/user$/.test(path)) return json(200, { user: me });
    if (method === "GET" && /^\/v2\/teams$/.test(path)) {
      const list = teams.map((t, i) => ({ ...t, createdAt: 1_700_000_000_000 - i }));
      const { items, pagination } = page(list, q);
      return json(200, { teams: items.map((t) => ({ id: t.id, slug: t.slug, name: t.name })), pagination });
    }
    if ((m = /^\/v2\/teams\/([^/]+)$/.exec(path)) && method === "GET") {
      const t = teams.find((x) => x.id === m[1]);
      return t ? json(200, { id: t.id, slug: t.slug, name: t.name, billing: t.plan ? { plan: t.plan } : null }) : error(404, "Team not found", "not_found");
    }
    // The month's charges: JSON lines, never one JSON document.
    if (method === "GET" && path === "/v1/billing/charges") {
      if (typeof charges === "number") return error(charges, "You don't have permission to access the billing", "forbidden");
      return new Response(charges.map((c) => JSON.stringify(c)).join("\n"), { status: 200, headers: { "content-type": "application/jsonl" } });
    }

    // projects
    if (/^\/v\d+\/projects$/.test(path) && method === "GET") {
      const { items, pagination } = page(projects.filter((p) => p.accountId === account), q);
      return json(200, { projects: items, pagination });
    }
    if (/^\/v\d+\/projects$/.test(path) && method === "POST") {
      if (projects.some((p) => p.name === body.name && p.accountId === account)) return error(409, "A project with this name already exists", "conflict");
      const p = project({ name: body.name, accountId: account, region: body.serverlessFunctionRegion ?? null });
      p.framework = body.framework ?? null;
      return json(200, p);
    }
    if ((m = /^\/v1\/projects\/([^/]+)\/pause$/.exec(path)) && method === "POST") {
      const p = projects.find((x) => x.id === m[1] && x.accountId === account);
      if (!p) return error(400, "Project not found");
      p.paused = true;
      return json(200, null);
    }
    if ((m = /^\/v\d+\/projects\/([^/]+)$/.exec(path))) {
      const p = findProject(decodeURIComponent(m[1]), account);
      if (!p || p.accountId !== account) return error(404, "Project not found", "not_found");
      if (method === "GET") return json(200, p);
      if (method === "DELETE") {
        projects.splice(projects.indexOf(p), 1);
        return json(204, null);
      }
    }

    // variables
    if ((m = /^\/v\d+\/projects\/([^/]+)\/env$/.exec(path))) {
      const p = findProject(decodeURIComponent(m[1]), account);
      if (!p || p.accountId !== account) return error(404, "Project not found", "not_found");
      const list = envs.get(p.id);
      if (method === "GET") {
        // As Vercel (measured on 28/09/2026): the list gives ciphertext, `decrypt=true` or not, and
        // nothing for a secret; the read of ONE variable decrypts it (below).
        const cipher = (e) => (e.type === "sensitive" ? "" : `eyJ2IjoiZmFrZS1jaXBoZXIi${Buffer.from(String(e.value ?? "")).toString("base64").split("").reverse().join("")}`);
        return json(200, { envs: list.map((e) => ({ id: e.id, key: e.key, type: e.type, target: e.target, gitBranch: e.gitBranch ?? null, value: cipher(e) })) });
      }
      if (method === "POST") {
        const items = Array.isArray(body) ? body : [body];
        const failed = [];
        let created = null;
        for (const it of items) {
          if (it.type === "sensitive" && it.target.includes("development")) return error(400, "You cannot set a Sensitive Environment Variable's target to development.");
          const clash = list.find((e) => e.key === it.key && !e.gitBranch && e.target.some((t) => it.target.includes(t)));
          if (clash) {
            failed.push({ error: { code: "ENV_ALREADY_EXISTS", message: `A variable with the name ${it.key} already exists for the target`, key: it.key } });
            continue;
          }
          created = { id: nextId("env"), key: it.key, value: it.value, type: it.type, target: [...it.target], gitBranch: it.gitBranch ?? null };
          list.push(created);
        }
        return json(201, { created, failed });
      }
    }
    if ((m = /^\/v\d+\/projects\/([^/]+)\/env\/([^/]+)$/.exec(path))) {
      const p = findProject(decodeURIComponent(m[1]), account);
      if (!p || p.accountId !== account) return error(404, "Project not found", "not_found");
      const list = envs.get(p.id);
      const e = list.find((x) => x.id === m[2]);
      if (!e) return error(404, "Environment variable not found", "not_found");
      if (method === "GET") {
        const secret = e.type === "sensitive";
        return json(200, { id: e.id, key: e.key, type: e.type, target: e.target, gitBranch: e.gitBranch ?? null, decrypted: !secret, ...(secret ? {} : { value: e.value }) });
      }
      if (method === "DELETE") {
        list.splice(list.indexOf(e), 1);
        return json(200, e);
      }
      if (method === "PATCH") {
        const next = { ...e, ...(body.value !== undefined ? { value: body.value } : {}), ...(body.type ? { type: body.type } : {}), ...(body.target ? { target: [...body.target] } : {}) };
        if (next.type === "sensitive" && next.target.includes("development")) return error(400, "You cannot set a Sensitive Environment Variable's target to development.");
        if (list.some((x) => x !== e && x.key === next.key && !x.gitBranch && x.target.some((t) => next.target.includes(t)))) return error(400, "Another entry of this variable already holds that target");
        Object.assign(e, next);
        return json(200, e);
      }
    }

    // deployments
    if (/^\/v\d+\/deployments$/.test(path) && method === "GET") {
      let list = deployments.filter((d) => {
        const p = projects.find((x) => x.id === d.projectId);
        return p && p.accountId === account;
      });
      if (q.get("projectId")) list = list.filter((d) => d.projectId === q.get("projectId"));
      if (q.get("target")) list = list.filter((d) => d.target === q.get("target"));
      if (q.get("sha")) list = list.filter((d) => Object.values(d.meta).includes(q.get("sha")));
      if (q.get("since")) list = list.filter((d) => d.createdAt >= Number(q.get("since")));
      const { items, pagination } = page(list, q);
      for (const d of items) advance(d);
      return json(200, { deployments: items.map(view), pagination });
    }
    if (/^\/v\d+\/deployments$/.test(path) && method === "POST") {
      const p = projects.find((x) => x.id === body.project || x.name === body.name);
      if (!p) return error(404, "Project not found", "not_found");
      if (!body.gitSource?.repoId || !body.gitSource?.ref) return error(400, "gitSource needs repoId and ref");
      const d = deployment({ projectId: p.id, sha: `${body.gitSource.ref}-head`, ref: body.gitSource.ref, target: body.target ?? null, states: ["QUEUED", "BUILDING", "READY"] });
      return json(200, { id: d.uid, url: d.url, readyState: stateOf(d), target: d.target, aliasAssigned: false });
    }
    if ((m = /^\/v\d+\/deployments\/([^/]+)$/.exec(path))) {
      const key = decodeURIComponent(m[1]);
      const d = deployments.find((x) => x.uid === key || x.url === key);
      if (!d) return error(404, "Deployment not found", "not_found");
      if (method === "GET") {
        const out = view(d);
        advance(d);
        return json(200, out);
      }
      if (method === "DELETE") {
        deployments.splice(deployments.indexOf(d), 1);
        return json(200, { uid: d.uid, state: "DELETED" });
      }
    }
    if ((m = /^\/v4\/aliases\/([^/]+)$/.exec(path)) && method === "GET") {
      const a = aliases.get(decodeURIComponent(m[1]));
      return a ? json(200, { alias: decodeURIComponent(m[1]), projectId: a.projectId, deploymentId: a.deploymentId ?? null, uid: a.uid ?? null }) : error(404, "Alias not found", "not_found");
    }
    // A preview's fixed address (2.5.16).
    if (/^\/v4\/aliases$/.test(path) && method === "GET") {
      const list = [...aliases.entries()].filter(([, a]) => !q.get("projectId") || a.projectId === q.get("projectId")).map(([alias, a]) => ({ alias, uid: a.uid ?? alias, deploymentId: a.deploymentId ?? null, projectId: a.projectId }));
      return json(200, { aliases: list, pagination: { count: list.length, next: null, prev: null } });
    }
    if ((m = /^\/v2\/deployments\/([^/]+)\/aliases$/.exec(path)) && method === "POST") {
      const key = decodeURIComponent(m[1]);
      const d = deployments.find((x) => x.uid === key || x.url === key);
      if (!d) return error(404, "The deployment was not found", "not_found");
      const name = body?.alias;
      if (!name || !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app$/.test(name)) return error(400, "The supplied alias is invalid", "invalid_alias");
      const held = aliases.get(name);
      // A name of another account: Vercel never hands it over.
      if (held && !projects.some((x) => x.id === held.projectId)) return error(409, "The domain is not allowed to be used", "not_allowed");
      if (held && held.deploymentId === d.uid) return error(409, "The provided alias is already assigned to the given deployment", "alias_in_use");
      const uid = held?.uid ?? nextId("als");
      aliases.set(name, { projectId: d.projectId, deploymentId: d.uid, uid });
      return json(200, { alias: name, uid, created: new Date(clock).toISOString(), ...(held?.deploymentId ? { oldDeploymentId: held.deploymentId } : {}) });
    }
    if ((m = /^\/v2\/aliases\/([^/]+)$/.exec(path)) && method === "DELETE") {
      const key = decodeURIComponent(m[1]);
      const name = aliases.has(key) ? key : [...aliases.entries()].find(([, a]) => a.uid === key)?.[0];
      if (!name) return error(404, "The alias was not found", "not_found");
      aliases.delete(name);
      return json(200, { status: "SUCCESS" });
    }
    if ((m = /^\/v\d+\/projects\/([^/]+)$/.exec(path)) && method === "PATCH" && body && "ssoProtection" in body) {
      const p = findProject(decodeURIComponent(m[1]), account);
      if (!p) return error(404, "Project not found", "not_found");
      p.ssoProtection = body.ssoProtection;
      return json(200, p);
    }

    // the firewall's configurations of a project: read only here, {active, draft, versions}
    if (path === "/v1/security/firewall/config" && method === "GET") {
      const p = findProject(q.get("projectId") ?? "", account);
      if (!p) return error(404, "Unable to find project", "not_found");
      return json(200, p.firewall ?? { active: null, draft: null, versions: [] });
    }

    // domains
    if ((m = /^\/v\d+\/projects\/([^/]+)\/domains$/.exec(path)) && method === "GET") {
      const p = findProject(decodeURIComponent(m[1]), account);
      if (!p) return error(404, "Project not found", "not_found");
      return json(200, { domains: [...domains.values()].filter((d) => d.projectId === p.id), pagination: { count: 0, next: null, prev: null } });
    }
    if ((m = /^\/v\d+\/projects\/([^/]+)\/domains$/.exec(path)) && method === "POST") {
      const p = findProject(decodeURIComponent(m[1]), account);
      if (!p) return error(404, "Project not found", "not_found");
      const owner = domains.get(body.name);
      if (owner && owner.projectId !== p.id) return error(409, "Domain already in use by another project", "domain_already_in_use");
      if (owner) return error(400, "Domain already added to this project");
      if (body.redirect && body.redirect === body.name) return error(400, "A domain cannot redirect to itself");
      const d = { name: body.name, projectId: p.id, verified: false, verification: [{ type: "TXT", domain: `_vercel.${body.name}`, value: `vc-domain-verify=${body.name},abc123`, reason: "pending_domain_verification" }], configured: false, ...(body.redirect && !ignoreRedirect ? { redirect: body.redirect, redirectStatusCode: body.redirectStatusCode ?? 307 } : {}) };
      domains.set(body.name, d);
      return json(200, d);
    }
    if ((m = /^\/v\d+\/projects\/([^/]+)\/domains\/([^/]+)$/.exec(path)) && method === "GET") {
      const d = domains.get(decodeURIComponent(m[2]));
      return d && d.projectId === findProject(decodeURIComponent(m[1]), account)?.id ? json(200, d) : error(404, "Domain not found", "not_found");
    }
    if ((m = /^\/v\d+\/projects\/([^/]+)\/domains\/([^/]+)$/.exec(path)) && method === "PATCH") {
      const d = domains.get(decodeURIComponent(m[2]));
      if (!d || d.projectId !== findProject(decodeURIComponent(m[1]), account)?.id) return error(404, "Domain not found", "not_found");
      if ("redirect" in body && !ignoreRedirect) Object.assign(d, { redirect: body.redirect, redirectStatusCode: body.redirectStatusCode ?? 307 });
      return json(200, d);
    }
    if ((m = /^\/v\d+\/projects\/([^/]+)\/domains\/([^/]+)$/.exec(path)) && method === "DELETE") {
      const name = decodeURIComponent(m[2]);
      const d = domains.get(name);
      if (!d || d.projectId !== findProject(decodeURIComponent(m[1]), account)?.id) return error(404, "Domain not found", "not_found");
      // keepOnDelete: a removal answered and never applied (what a read-back catches).
      if (!keepOnDelete) domains.delete(name);
      return json(200, {});
    }
    if ((m = /^\/v6\/domains\/([^/]+)\/config$/.exec(path)) && method === "GET") {
      const d = domains.get(decodeURIComponent(m[1]));
      return json(200, {
        configuredBy: d?.configured ? "A" : null,
        misconfigured: !d?.configured,
        acceptedChallenges: ["http-01"],
        recommendedIPv4: [{ rank: 1, value: ["76.76.21.21"] }],
        recommendedCNAME: [{ rank: 1, value: "cname.vercel-dns.com." }],
      });
    }
    return error(404, `No route in the fake: ${method} ${path}`, "not_found");
  }

  return {
    fetch: async (url, init = {}) => {
      if (!String(url).startsWith(API)) throw new Error(`The fake only answers ${API}: ${url}`);
      return handle(url, init);
    },
    project,
    deployment,
    env: (projectId) => envs.get(projectId),
    projects,
    deployments,
    alias: (host, projectId, deploymentId = null) => aliases.set(host, { projectId, deploymentId }),
    aliases,
    keepDomainsOnDelete: (on = true) => {
      keepOnDelete = on;
    },
    ignoreRedirects: (on = true) => {
      ignoreRedirect = on;
    },
    domain: (name) => domains.get(name),
    configure: (domain) => {
      const d = domains.get(domain);
      if (d) Object.assign(d, { configured: true, verified: true });
    },
    fail: (method, path, status, { times = 1 } = {}) => failures.push({ method, path, status, times }),
    calls,
    tokens,
  };
}
