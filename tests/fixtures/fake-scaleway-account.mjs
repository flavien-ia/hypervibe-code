// fake-scaleway-account.mjs - Scaleway's account API (Projects, and IAM: applications,
// policies and their rules, API keys), in memory, for the storage recettes. Not a server: a
// `fetch` the module is handed in-process, which passes every other address on.
//
// It keeps what the real API keeps, and answers the way it answers where it matters (shapes
// read in Scaleway's published API descriptions on 20/09/2026): the secret key authenticates
// in X-Auth-Token; a bearer without the right is refused with 403 `permissions_denied`; lists
// are paginated and their `name` filter matches PARTS of names; a key's secret is returned
// once, at creation; a Project that still holds resources cannot be deleted; deleting an
// application deletes its keys and leaves its policies without a principal. An organisation
// may cap the life of its keys (`max_api_key_expiration_duration` of its security settings: a
// year on a new organisation, "0s" for none, read on a real account on 23/09/2026): under a
// cap, a key asked without an expiry, or beyond it, is refused with 400 `invalid_arguments`,
// as for real.
//
//   const account = fakeScalewayAccount({ organizationId, caller: { accessKey, secretKey, rights: ["iam", "projects"] }, maxKeySeconds });
//   account.maxKeySeconds = 0         -> the owner removed the cap (null or 0: none)
//   account.fetch                     -> hand to the module
//   account.projects / applications / policies / keys   -> Maps, to inspect or seed
//   account.onKey = (key) => ...      -> called for each key created: {accessKeyId, secretAccessKey,
//                                        principal, project, rights()} (wire it to the fake S3)
//   account.holds = (projectId) => bool   -> does this Project still hold resources ?
//   account.calls                     -> [{method, path}]
//   account.failOn = "POST /iam/v1alpha1/api-keys#2"   -> the 2nd such call answers 500 (undo paths)
//   account.callerRights = ["projects"]   -> what the organisation's own key may do, from now on
//   caller: { user: true }            -> the organisation's key is borne by a PERSON, not by an
//                                        application (a key someone made for themselves)

import { randomUUID } from "node:crypto";

const API = "https://api.scaleway.com";

export function fakeScalewayAccount({ organizationId = randomUUID(), caller = {}, pageSize = 100, passthrough = fetch, maxKeySeconds = 31536000 } = {}) {
  const projects = new Map();
  const applications = new Map();
  const policies = new Map();
  const keys = new Map();
  const calls = [];
  const counts = new Map();
  const state = { onKey: null, holds: () => false, failOn: null, maxKeySeconds };

  // The organisation's own bearer and key: what the module authenticates with.
  const callerApp = { id: randomUUID(), name: caller.name ?? "hypervibe", description: "", organization_id: organizationId };
  applications.set(callerApp.id, callerApp);
  const callerUser = caller.user ? { id: randomUUID(), email: "personne@exemple.fr", organization_id: organizationId } : null;
  const callerKey = { access_key: caller.accessKey ?? "SCWCALLERKEY00000001", secret_key: caller.secretKey ?? randomUUID(), application_id: callerUser ? null : callerApp.id, user_id: callerUser?.id ?? null, default_project_id: organizationId, created_at: "2026-09-19T10:00:00.000Z", expires_at: "2027-09-19T10:00:00.000Z" };
  keys.set(callerKey.access_key, callerKey);
  const callerRights = new Set(caller.rights ?? ["iam", "projects"]);
  const defaultProject = { id: organizationId, name: "default", organization_id: organizationId, description: "" };
  projects.set(defaultProject.id, defaultProject);

  const json = (status, body) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const denied = (what) => json(403, { type: "permissions_denied", message: "insufficient permissions", details: [{ resource: what, action: "write" }] });
  const notFound = (what) => json(404, { type: "not_found", message: `${what} not found`, resource: what });
  const invalid = (argument_name, reason, help_message) => json(400, { type: "invalid_arguments", message: "invalid argument(s)", details: [{ argument_name, reason, help_message }] });

  /** The rights a key's bearer holds now: the permission sets of its policies, and where. */
  function rightsOf(applicationId) {
    const sets = new Set();
    const where = new Set();
    for (const p of policies.values()) {
      if (p.application_id !== applicationId) continue;
      for (const r of p.rules) {
        for (const s of r.permission_set_names ?? []) sets.add(s);
        for (const id of r.project_ids ?? []) where.add(id);
      }
    }
    return { sets: [...sets], projects: [...where] };
  }

  function page(items, key, query) {
    const size = Math.min(pageSize, Number(query.get("page_size") ?? pageSize));
    const n = Math.max(1, Number(query.get("page") ?? 1));
    return json(200, { [key]: items.slice((n - 1) * size, n * size), total_count: items.length });
  }

  async function fakeFetch(url, init = {}) {
    const u = new URL(String(url));
    if (!String(url).startsWith(API)) return passthrough(url, init);
    const method = String(init.method ?? "GET").toUpperCase();
    const path = u.pathname;
    calls.push({ method, path });
    const signature = `${method} ${path.replace(/\/[0-9a-f-]{36}$|\/SCW[A-Z0-9]+$/, "/{id}")}`;
    counts.set(signature, (counts.get(signature) ?? 0) + 1);
    if (state.failOn && state.failOn === `${signature}#${counts.get(signature)}`) return json(500, { type: "internal", message: "the provider failed" });

    const token = new Headers(init.headers ?? {}).get("x-auth-token");
    const me = [...keys.values()].find((k) => k.secret_key === token);
    if (!me) return json(401, { type: "denied_authentication", message: "authentication is denied", method: "api_key", reason: "invalid_argument" });
    const mine = me.access_key === callerKey.access_key;
    const may = (right) => mine && callerRights.has(right);
    const body = init.body ? JSON.parse(String(init.body)) : {};
    const q = u.searchParams;
    const last = decodeURIComponent(path.split("/").pop());

    // ── Projects ──
    if (path === "/account/v3/projects") {
      if (method === "GET") {
        if (!may("projects") && !may("iam")) return denied("project");
        const name = q.get("name");
        return page([...projects.values()].filter((p) => p.organization_id === q.get("organization_id") && (!name || p.name.includes(name))), "projects", q);
      }
      if (method === "POST") {
        if (!may("projects")) return denied("project");
        if ([...projects.values()].some((p) => p.name === body.name)) return json(409, { type: "already_exists", message: "a project with this name exists" });
        const p = { id: randomUUID(), name: body.name, organization_id: body.organization_id, description: body.description ?? "" };
        projects.set(p.id, p);
        return json(200, p);
      }
    }
    if (path.startsWith("/account/v3/projects/") && method === "DELETE") {
      if (!may("projects")) return denied("project");
      if (!projects.has(last)) return notFound("project");
      if (state.holds(last)) return json(412, { type: "precondition_failed", message: "the project is not empty", precondition: "resource_still_in_use" });
      projects.delete(last);
      return json(204);
    }

    // ── IAM: the organisation's security settings (read with the IAM rights) ──
    if (/^\/iam\/v1alpha1\/organizations\/[^/]+\/security-settings$/.test(path) && method === "GET") {
      if (!may("iam")) return denied("security_settings");
      return json(200, { enforce_password_renewal: false, grace_period_duration: "259200s", login_attempts_before_locked: 5, max_login_session_duration: "2592000s", max_api_key_expiration_duration: `${state.maxKeySeconds || 0}s` });
    }

    // ── IAM: API keys ──
    if (path === "/iam/v1alpha1/api-keys") {
      if (method === "GET") {
        if (!may("iam")) return denied("api_key");
        const bearer = q.get("bearer_id");
        const found = [...keys.values()].filter((k) => !bearer || k.application_id === bearer).map(({ secret_key: _s, ...k }) => k);
        return page(found, "api_keys", q);
      }
      if (method === "POST") {
        if (!may("iam")) return denied("api_key");
        if (!applications.has(body.application_id)) return notFound("application");
        if (!projects.has(body.default_project_id)) return notFound("project");
        if (state.maxKeySeconds) {
          const until = Date.parse(body.expires_at ?? "");
          if (!body.expires_at) return invalid("expires_at", "required", "the organization requires an expiration date for API keys");
          if (!Number.isFinite(until) || until - Date.now() > state.maxKeySeconds * 1000) return invalid("expires_at", "constraint", "the expiration date exceeds the organization's maximum");
        }
        const k = {
          access_key: `SCW${randomUUID().replace(/-/g, "").slice(0, 17).toUpperCase()}`,
          secret_key: randomUUID(),
          application_id: body.application_id,
          default_project_id: body.default_project_id,
          description: body.description ?? "",
          expires_at: body.expires_at ?? null,
          created_at: new Date(Date.parse("2026-09-20T10:00:00.000Z") + keys.size * 1000).toISOString(),
        };
        keys.set(k.access_key, k);
        state.onKey?.({ accessKeyId: k.access_key, secretAccessKey: k.secret_key, principal: k.application_id, project: k.default_project_id, rights: () => rightsOf(k.application_id), alive: () => keys.has(k.access_key) });
        return json(200, k);
      }
    }
    if (path.startsWith("/iam/v1alpha1/api-keys/")) {
      const k = keys.get(last);
      if (method === "GET") {
        // A key may always look at itself; at another one, with the right only.
        if (!k || (k.access_key !== me.access_key && !may("iam"))) return notFound("api_key");
        const { secret_key: _s, ...shown } = k;
        return json(200, shown);
      }
      if (method === "DELETE") {
        if (!may("iam")) return denied("api_key");
        if (!k) return notFound("api_key");
        keys.delete(last);
        return json(204);
      }
    }

    // ── IAM: the person who bears the organisation's key, when it is one (a key looks at its own bearer) ──
    if (path.startsWith("/iam/v1alpha1/users/") && method === "GET") {
      if (!callerUser || !mine || last !== callerUser.id) return notFound("user");
      return json(200, callerUser);
    }

    // ── IAM: applications ──
    if (path === "/iam/v1alpha1/applications") {
      if (method === "GET") {
        if (!may("iam")) return denied("application");
        const name = q.get("name");
        return page([...applications.values()].filter((a) => a.organization_id === q.get("organization_id") && (!name || a.name.includes(name))), "applications", q);
      }
      if (method === "POST") {
        if (!may("iam")) return denied("application");
        const a = { id: randomUUID(), name: body.name, description: body.description ?? "", organization_id: body.organization_id };
        applications.set(a.id, a);
        return json(200, a);
      }
    }
    if (path.startsWith("/iam/v1alpha1/applications/")) {
      const a = applications.get(last);
      if (method === "GET") {
        // A key may always look at its own bearer.
        if (!a || (a.id !== me.application_id && !may("iam"))) return notFound("application");
        return json(200, a);
      }
      if (method === "DELETE") {
        if (!may("iam")) return denied("application");
        if (!a) return notFound("application");
        applications.delete(last);
        for (const [ak, k] of keys) if (k.application_id === last) keys.delete(ak);
        for (const p of policies.values()) if (p.application_id === last) p.application_id = null; // left orphaned, as for real
        return json(204);
      }
    }

    // ── IAM: policies and their rules ──
    if (path === "/iam/v1alpha1/policies") {
      if (method === "GET") {
        if (!may("iam")) return denied("policy");
        const name = q.get("policy_name");
        return page([...policies.values()].filter((p) => p.organization_id === q.get("organization_id") && (!name || p.name.includes(name))).map(({ rules: _r, ...p }) => p), "policies", q);
      }
      if (method === "POST") {
        if (!may("iam")) return denied("policy");
        if (!applications.has(body.application_id)) return notFound("application");
        const p = { id: randomUUID(), name: body.name, description: body.description ?? "", organization_id: body.organization_id, application_id: body.application_id, rules: body.rules ?? [] };
        policies.set(p.id, p);
        const { rules: _r, ...shown } = p;
        return json(200, shown);
      }
    }
    if (path.startsWith("/iam/v1alpha1/policies/")) {
      const p = policies.get(last);
      if (!may("iam")) return denied("policy");
      if (!p) return notFound("policy");
      if (method === "PATCH") {
        if (body.application_id) p.application_id = body.application_id;
        const { rules: _r, ...shown } = p;
        return json(200, shown);
      }
      if (method === "DELETE") {
        policies.delete(last);
        return json(204);
      }
    }
    if (path === "/iam/v1alpha1/rules") {
      if (!may("iam")) return denied("policy");
      if (method === "GET") {
        const p = policies.get(q.get("policy_id"));
        if (!p) return notFound("policy");
        return page(p.rules, "rules", q);
      }
      if (method === "PUT") {
        const p = policies.get(body.policy_id);
        if (!p) return notFound("policy");
        p.rules = body.rules ?? [];
        return json(200, { rules: p.rules, total_count: p.rules.length });
      }
    }
    return json(404, { type: "not_found", message: `no such route in the fake: ${method} ${path}` });
  }

  return {
    fetch: fakeFetch,
    organizationId,
    callerKey: { accessKeyId: callerKey.access_key, secretAccessKey: callerKey.secret_key, principal: callerUser ? null : callerApp.id },
    projects, applications, policies, keys, calls, rightsOf,
    set onKey(f) { state.onKey = f; },
    set holds(f) { state.holds = f; },
    set failOn(v) { state.failOn = v; counts.clear(); },
    set maxKeySeconds(v) { state.maxKeySeconds = v; },
    set callerRights(list) {
      callerRights.clear();
      for (const r of list) callerRights.add(r);
    },
  };
}
