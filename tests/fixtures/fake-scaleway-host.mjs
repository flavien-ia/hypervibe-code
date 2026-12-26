// fake-scaleway-host.mjs - Scaleway's Serverless Containers (v1), Container Registry (v1) and
// Secret Manager (v1beta1) APIs, in memory, for the host recettes. A `fetch` handed in-process,
// or served on the loopback (serveScaleway) for a script run as a process. The routes it keeps are
// told by their PATH, whatever the origin; every other one goes on to the fake account API
// (fake-scaleway-account.mjs), whose keys and policies it reads to authenticate and authorise:
// nothing is ever sent to a real address.
//
// It keeps what the real APIs keep, and answers the way they answer where it matters (shapes read
// in Scaleway's API reference and its Go SDK on 29/09/2026): the secret key authenticates in
// X-Auth-Token; the account's own key may do everything, another key only what its policies give,
// on their projects; lists are paginated; a registry name is unique across the region, every
// organisation included; an update of a container replaces its variables dictionaries whole and
// redeploys it, and is refused (409) while it is still being deployed; a container's secrets are
// never given back (hashed); a container whose image was never pushed ends in error; a domain added
// before its record leads to the container ends in error; a secret's versions are enabled, disabled
// or deleted, and `latest_enabled` is read.
//
//   const host = fakeScalewayHost({ account })   account: fakeScalewayAccount(...)
//   host.fetch                       -> hand to the module
//   host.push(image)                 -> an image pushed to the registry (the stand-in of docker
//                                       calls POST /_fake/push {image} on the served fake)
//   host.dns                         -> Map hostname -> addresses, for options.resolve
//   host.readyAfter = 2              -> reads before a creating or updating thing is ready
//   host.namespacesStartCreating = true -> a namespace is made "creating", ready after readyAfter
//                                       reads of it (a container asked for before: 409 transient_state)
//   host.taken = ["hv-..."]          -> registry names another organisation holds
//   host.namespaces / containers / domains / registries / images / tags / secrets / versions -> Maps
//   host.calls                       -> [{method, path, key, body}] (key: the access key used)

import { createHash, randomUUID } from "node:crypto";

const SCALEWAY = "https://api.scaleway.com";
const REGIONS = new Set(["fr-par", "nl-ams", "pl-waw"]);
const MINE = /^\/(containers\/v1|registry\/v1|secret-manager\/v1beta1)\/regions\/([a-z]{2}-[a-z]{3})(\/.*)$/;

/** The fake behind an HTTP server on the loopback, for HYPERVIBE_HOST_API. The recette launches
 *  the scripts ASYNCHRONOUSLY: a synchronous launch would block the very process that answers. */
export async function serveScaleway(host) {
  const { createServer } = await import("node:http");
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const r = await host.fetch(`${SCALEWAY}${req.url}`, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks).toString("utf8") : undefined });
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

export function fakeScalewayHost({ account, pageSize = 100 } = {}) {
  const namespaces = new Map();
  const containers = new Map();
  const domains = new Map();
  const registries = new Map();
  const images = new Map();
  const tags = new Map();
  const secrets = new Map();
  const versions = new Map();
  const pushed = new Set();
  const dns = new Map();
  const calls = [];
  // keepDomainsOnDelete: a removal answered and never applied (what a read-back catches).
  const state = { readyAfter: 1, taken: new Set(), namespacesStartCreating: false, keepDomainsOnDelete: false };

  const json = (status, body) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const denied = (what) => json(403, { type: "permissions_denied", message: `insufficient permissions: ${what}`, details: [{ resource: what, action: "write" }] });
  const notFound = (what) => json(404, { type: "not_found", message: `${what} not found`, resource: what });
  const invalid = (argument_name, reason) => json(400, { type: "invalid_arguments", message: "invalid argument(s)", details: [{ argument_name, reason }] });
  let clock = 0;
  const now = () => new Date(Date.UTC(2026, 8, 29, 10, 0, 0) + 1000 * (clock += 1)).toISOString();

  function page(items, key, q) {
    const size = Math.min(pageSize, Number(q.get("page_size") ?? pageSize));
    const n = Math.max(1, Number(q.get("page") ?? 1));
    return json(200, { [key]: items.slice((n - 1) * size, n * size), total_count: items.length });
  }

  /** Who calls, and what it may do: the account's own key everything, another key its policies. */
  function caller(init) {
    const token = new Headers(init.headers ?? {}).get("x-auth-token");
    const key = [...account.keys.values()].find((k) => k.secret_key === token);
    if (!key) return null;
    const own = key.access_key === account.callerKey.accessKeyId;
    const rights = key.application_id ? account.rightsOf(key.application_id) : { sets: [], projects: [] };
    const may = (set, projectId) => own || (rights.sets.includes(set) && (!projectId || rights.projects.includes(projectId)));
    return { key, own, may };
  }
  const reads = (who, product, projectId) => who.may(`${product}ReadOnly`, projectId) || who.may(`${product}FullAccess`, projectId);

  /** A creating or updating thing becomes ready after `readyAfter` reads, or fails. */
  function progress(thing, fail) {
    // "pending" is a container deploying at Scaleway (right after its variables changed).
    if (!["creating", "updating", "upgrading", "pending"].includes(thing.status)) return;
    thing.reads = (thing.reads ?? 0) + 1;
    if (thing.reads < state.readyAfter) return;
    const why = fail(thing);
    thing.status = why ? "error" : "ready";
    thing.error_message = why ?? null;
  }
  const containerFails = (c) => (pushed.has(c.image) ? null : `image ${c.image} not found in the registry`);
  const domainFails = (d) => {
    const c = containers.get(d.container_id);
    const mine = dns.get(d.hostname) ?? [];
    const theirs = c ? dns.get(c.public_endpoint) ?? [] : [];
    return mine.some((a) => theirs.includes(a)) ? null : "the HTTP-01 challenge failed: the domain does not lead to the container";
  };
  /** What the API gives back of a container: its secrets hashed, never their values. */
  const shown = (c) => {
    const { reads: _reads, ...rest } = c;
    return {
      ...rest,
      secret_environment_variables: Object.fromEntries(Object.keys(c.secret_environment_variables ?? {}).map((k) => [k, `$argon2id$v=19$m=65536,t=1,p=2$${createHash("sha256").update(k).digest("hex").slice(0, 16)}`])),
    };
  };

  function push(image) {
    const m = /^rg\.([a-z]{2}-[a-z]{3})\.scw\.cloud\/([^/]+)\/([^:]+):(.+)$/.exec(String(image));
    if (!m) throw new Error(`not an image of this registry: ${image}`);
    const reg = [...registries.values()].find((r) => r.name === m[2] && r.region === m[1]);
    if (!reg) throw new Error(`no registry ${m[2]}`);
    let img = [...images.values()].find((i) => i.namespace_id === reg.id && i.name === m[3]);
    if (!img) {
      img = { id: randomUUID(), name: m[3], namespace_id: reg.id, status: "ready", visibility: "inherit", created_at: now() };
      images.set(img.id, img);
    }
    if (![...tags.values()].some((t) => t.image_id === img.id && t.name === m[4])) {
      const id = randomUUID();
      tags.set(id, { id, name: m[4], image_id: img.id, status: "ready", digest: `sha256:${createHash("sha256").update(image).digest("hex")}`, created_at: now() });
    }
    pushed.add(image);
  }

  async function fakeFetch(url, init = {}) {
    const u = new URL(String(url));
    const method = String(init.method ?? "GET").toUpperCase();
    const path = u.pathname;
    const q = u.searchParams;
    if (path === "/_fake/push" && method === "POST") {
      try {
        push(JSON.parse(String(init.body)).image);
        return json(200, { pushed: true });
      } catch (e) {
        return json(400, { message: e.message });
      }
    }
    const mine = MINE.exec(path);
    // Every other route is the account's: handed on under Scaleway's own origin, never elsewhere.
    if (!mine) return account.fetch(`${SCALEWAY}${path}${u.search}`, init);
    const who = caller(init);
    const body = init.body ? JSON.parse(String(init.body)) : {};
    calls.push({ method, path, key: who?.key.access_key ?? null, body });
    if (!who) return json(401, { type: "denied_authentication", message: "authentication is denied" });
    const [, product, region, rest] = mine;
    if (!REGIONS.has(region)) return invalid("region", "unknown region");
    const seg = rest.split("/").filter(Boolean);

    // ── Serverless Containers ──
    if (product === "containers/v1") {
      if (seg[0] === "namespaces") {
        if (seg.length === 1 && method === "GET") {
          const list = [...namespaces.values()].filter((n) =>
            n.region === region
            && (!q.get("project_id") || n.project_id === q.get("project_id"))
            && (!q.get("name") || n.name.includes(q.get("name")))
            && reads(who, "Containers", n.project_id));
          return page(list, "namespaces", q);
        }
        if (seg.length === 1 && method === "POST") {
          if (!who.may("ContainersFullAccess", body.project_id)) return denied("namespace");
          if (!account.projects.has(body.project_id)) return notFound("project");
          if ([...namespaces.values()].some((n) => n.project_id === body.project_id && n.region === region && n.name === body.name)) return json(409, { type: "conflict", message: "a namespace with this name exists" });
          // Ready at once, unless the recette asks for one Scaleway is still making.
          const n = { id: randomUUID(), name: body.name, project_id: body.project_id, region, status: state.namespacesStartCreating ? "creating" : "ready", description: body.description ?? "", tags: body.tags ?? [], environment_variables: {}, secret_environment_variables: {}, created_at: now() };
          namespaces.set(n.id, n);
          return json(200, n);
        }
        const n = namespaces.get(seg[1]);
        if (!n || n.region !== region) return notFound("namespace");
        if (method === "GET") {
          if (!reads(who, "Containers", n.project_id)) return denied("namespace");
          progress(n, () => null);
          const { reads: _reads, ...shownNamespace } = n;
          return json(200, shownNamespace);
        }
        if (!who.may("ContainersFullAccess", n.project_id)) return denied("namespace");
        if (method === "PATCH") {
          for (const k of ["description", "tags", "environment_variables"]) if (body[k] !== undefined) n[k] = body[k];
          return json(200, n);
        }
        if (method === "DELETE") {
          for (const c of [...containers.values()]) if (c.namespace_id === n.id) containers.delete(c.id);
          namespaces.delete(n.id);
          return json(204);
        }
      }
      if (seg[0] === "containers") {
        if (seg.length === 1 && method === "GET") {
          const list = [...containers.values()].filter((c) => {
            const n = namespaces.get(c.namespace_id);
            return n && n.region === region
              && (!q.get("namespace_id") || c.namespace_id === q.get("namespace_id"))
              && (!q.get("name") || c.name.includes(q.get("name")))
              && reads(who, "Containers", n.project_id);
          });
          for (const c of list) progress(c, containerFails);
          return page(list.map(shown), "containers", q);
        }
        if (seg.length === 1 && method === "POST") {
          const n = namespaces.get(body.namespace_id);
          if (!n || n.region !== region) return notFound("namespace");
          if (!who.may("ContainersFullAccess", n.project_id)) return denied("container");
          // As for real: no container in a namespace Scaleway is still making (seen 06/10/2026).
          if (n.status !== "ready") return json(409, { type: "transient_state", message: "resource is in a transient state", resource: "namespace", resource_id: n.id, current_state: n.status });
          if (!body.image) return invalid("image", "required");
          if ([...containers.values()].some((c) => c.namespace_id === n.id && c.name === body.name)) return json(409, { type: "conflict", message: "a container with this name exists" });
          const c = {
            id: randomUUID(),
            name: body.name,
            namespace_id: n.id,
            region,
            status: "creating",
            image: body.image,
            environment_variables: body.environment_variables ?? {},
            secret_environment_variables: body.secret_environment_variables ?? {},
            min_scale: body.min_scale ?? 0,
            max_scale: body.max_scale ?? 20,
            port: body.port ?? 8080,
            privacy: body.privacy ?? "public",
            timeout: body.timeout ?? "300s",
            tags: body.tags ?? [],
            // A container created without a size takes the provider's own (1000 mvCPU and 2048 MB,
            // its limits page read on 13/12/2026): what is given after replaces it.
            mvcpu_limit: 1000,
            memory_limit_bytes: 2048 * 1000 * 1000,
            // Kept as given, read back as given (the process module sets them).
            ...Object.fromEntries(["sandbox", "mvcpu_limit", "memory_limit_bytes", "startup_probe", "https_connections_only", "protocol", "command", "args"].filter((k) => body[k] !== undefined).map((k) => [k, body[k]])),
            public_endpoint: `${n.name}${randomUUID().slice(0, 8)}-${body.name}.functions.fnc.${region}.scw.cloud`,
            created_at: now(),
            deployments: 1,
          };
          containers.set(c.id, c);
          return json(200, shown(c));
        }
        const c = containers.get(seg[1]);
        const n = c ? namespaces.get(c.namespace_id) : null;
        if (!c || !n || n.region !== region) return notFound("container");
        if (method === "GET") {
          if (!reads(who, "Containers", n.project_id)) return denied("container");
          progress(c, containerFails);
          return json(200, shown(c));
        }
        if (!who.may("ContainersFullAccess", n.project_id)) return denied("container");
        if (method === "PATCH") {
          if (["creating", "updating"].includes(c.status)) return json(409, { type: "transient_state", message: "resource is in a transient state" });
          // Each dictionary given replaces the one in place, whole; every update redeploys.
          for (const k of ["image", "environment_variables", "secret_environment_variables", "privacy", "min_scale", "max_scale", "timeout", "tags", "sandbox", "mvcpu_limit", "memory_limit_bytes", "startup_probe", "port", "https_connections_only", "protocol", "command", "args"]) if (body[k] !== undefined) c[k] = body[k];
          c.status = "updating";
          c.reads = 0;
          c.deployments += 1;
          return json(200, shown(c));
        }
        if (method === "DELETE") {
          for (const d of [...domains.values()]) if (d.container_id === c.id) domains.delete(d.id);
          containers.delete(c.id);
          return json(200, shown(c));
        }
      }
      if (seg[0] === "domains") {
        if (seg.length === 1 && method === "GET") {
          const list = [...domains.values()].filter((d) => d.region === region && (!q.get("container_id") || d.container_id === q.get("container_id")));
          for (const d of list) progress(d, domainFails);
          return page(list, "domains", q);
        }
        if (seg.length === 1 && method === "POST") {
          const c = containers.get(body.container_id);
          const n = c ? namespaces.get(c.namespace_id) : null;
          if (!c || !n) return notFound("container");
          if (!who.may("ContainersFullAccess", n.project_id)) return denied("domain");
          if ([...domains.values()].some((d) => d.hostname === body.hostname)) return json(409, { type: "conflict", message: "domain already exists" });
          const d = { id: randomUUID(), container_id: c.id, hostname: body.hostname, region, status: "creating", created_at: now() };
          domains.set(d.id, d);
          return json(200, d);
        }
        const d = domains.get(seg[1]);
        if (!d) return notFound("domain");
        if (method === "DELETE") {
          if (!state.keepDomainsOnDelete) domains.delete(d.id);
          return json(200, d);
        }
      }
    }

    // ── Container Registry ──
    if (product === "registry/v1") {
      if (seg[0] === "namespaces") {
        if (seg.length === 1 && method === "GET") {
          const list = [...registries.values()].filter((r) => r.region === region && (!q.get("project_id") || r.project_id === q.get("project_id")) && (!q.get("name") || r.name.includes(q.get("name"))) && reads(who, "ContainerRegistry", r.project_id));
          return page(list, "namespaces", q);
        }
        if (seg.length === 1 && method === "POST") {
          if (!who.may("ContainerRegistryFullAccess", body.project_id)) return denied("registry");
          if ([...registries.values()].some((r) => r.name === body.name && r.region === region) || state.taken.has(body.name)) return json(409, { type: "conflict", message: "namespace name already taken" });
          const r = { id: randomUUID(), name: body.name, project_id: body.project_id, region, status: "ready", is_public: Boolean(body.is_public), endpoint: `rg.${region}.scw.cloud/${body.name}`, description: body.description ?? "", created_at: now() };
          registries.set(r.id, r);
          return json(200, r);
        }
        const r = registries.get(seg[1]);
        if (!r || r.region !== region) return notFound("registry");
        if (method === "GET") return reads(who, "ContainerRegistry", r.project_id) ? json(200, r) : denied("registry");
        if (method === "DELETE") {
          if (!who.may("ContainerRegistryFullAccess", r.project_id)) return denied("registry");
          for (const i of [...images.values()]) {
            if (i.namespace_id !== r.id) continue;
            for (const [tid, t] of [...tags]) if (t.image_id === i.id) tags.delete(tid);
            images.delete(i.id);
          }
          registries.delete(r.id);
          return json(200, r);
        }
      }
      if (seg[0] === "images") {
        const registryOf = (i) => registries.get(i.namespace_id);
        if (seg.length === 1 && method === "GET") {
          const list = [...images.values()].filter((i) => (!q.get("namespace_id") || i.namespace_id === q.get("namespace_id")) && (!q.get("name") || i.name === q.get("name")) && reads(who, "ContainerRegistry", registryOf(i)?.project_id));
          return page(list.map((i) => ({ ...i, tags: [...tags.values()].filter((t) => t.image_id === i.id).map((t) => t.name) })), "images", q);
        }
        if (seg.length === 3 && seg[2] === "tags" && method === "GET") {
          const img = images.get(seg[1]);
          if (!img) return notFound("image");
          if (!reads(who, "ContainerRegistry", registryOf(img)?.project_id)) return denied("tags");
          return page([...tags.values()].filter((t) => t.image_id === img.id), "tags", q);
        }
      }
      if (seg[0] === "tags" && seg.length === 2 && method === "DELETE") {
        const t = tags.get(seg[1]);
        if (!t) return notFound("tag");
        if (!who.may("ContainerRegistryFullAccess", registries.get(images.get(t.image_id)?.namespace_id)?.project_id)) return denied("tag");
        tags.delete(seg[1]);
        return json(200, t);
      }
    }

    // ── Secret Manager ──
    if (product === "secret-manager/v1beta1" && seg[0] === "secrets") {
      const mayRead = (s) => who.may("SecretManagerReadOnly", s.project_id) || who.may("SecretManagerFullAccess", s.project_id);
      if (seg.length === 1 && method === "GET") {
        const list = [...secrets.values()].filter((s) => s.region === region && s.status !== "scheduled_for_deletion" && (!q.get("project_id") || s.project_id === q.get("project_id")) && (!q.get("name") || s.name.includes(q.get("name"))) && (!q.get("path") || s.path === q.get("path")) && mayRead(s));
        return page(list, "secrets", q);
      }
      if (seg.length === 1 && method === "POST") {
        if (!who.may("SecretManagerSecretCreate", body.project_id) && !who.may("SecretManagerFullAccess", body.project_id)) return denied("secret");
        if ([...secrets.values()].some((s) => s.project_id === body.project_id && s.region === region && s.name === body.name && s.path === (body.path ?? "/") && s.status !== "scheduled_for_deletion")) return json(409, { type: "conflict", message: "a secret with this name and path exists" });
        const s = { id: randomUUID(), project_id: body.project_id, name: body.name, path: body.path ?? "/", type: body.type ?? "opaque", tags: body.tags ?? [], region, status: "ready", created_at: now() };
        secrets.set(s.id, s);
        versions.set(s.id, []);
        return json(200, s);
      }
      const s = secrets.get(seg[1]);
      if (!s || s.region !== region || s.status === "scheduled_for_deletion") return notFound("secret");
      const list = versions.get(s.id);
      if (seg.length === 2 && method === "DELETE") {
        if (!who.may("SecretManagerSecretDelete", s.project_id) && !who.may("SecretManagerFullAccess", s.project_id)) return denied("secret");
        s.status = "scheduled_for_deletion";
        return json(204);
      }
      if (seg[2] === "versions" && seg.length === 3 && method === "POST") {
        if (!who.may("SecretManagerSecretCreate", s.project_id) && !who.may("SecretManagerFullAccess", s.project_id)) return denied("secret version");
        if (s.type === "key_value") {
          let v = null;
          try {
            v = JSON.parse(Buffer.from(String(body.data ?? ""), "base64").toString("utf8"));
          } catch {
            v = null;
          }
          if (!v || typeof v !== "object" || Array.isArray(v)) return invalid("data", "a key_value secret holds a flat JSON object");
        }
        if (body.disable_previous) for (const v of list) if (v.status === "enabled") v.status = "disabled";
        const v = { revision: list.length + 1, secret_id: s.id, status: "enabled", data: body.data, created_at: now() };
        list.push(v);
        return json(200, { revision: v.revision, secret_id: s.id, status: v.status, created_at: v.created_at });
      }
      if (seg[2] === "versions" && seg.length === 3 && method === "GET") {
        if (!mayRead(s)) return denied("secret versions");
        return page(list.map(({ data: _data, ...meta }) => meta), "versions", q);
      }
      if (seg[2] === "versions" && seg.length === 5 && seg[4] === "access" && method === "GET") {
        if (!who.may("SecretManagerSecretAccess", s.project_id) && !who.may("SecretManagerFullAccess", s.project_id)) return denied("secret access");
        const v = seg[3] === "latest_enabled" ? [...list].reverse().find((x) => x.status === "enabled") : seg[3] === "latest" ? list.at(-1) : list.find((x) => String(x.revision) === seg[3]);
        if (!v || v.status === "deleted") return notFound("secret version");
        return json(200, { secret_id: s.id, revision: v.revision, data: v.data, type: s.type });
      }
      if (seg[2] === "versions" && seg.length === 4 && method === "DELETE") {
        if (!who.may("SecretManagerSecretDelete", s.project_id) && !who.may("SecretManagerFullAccess", s.project_id)) return denied("secret version");
        const v = list.find((x) => String(x.revision) === seg[3]);
        if (!v) return notFound("secret version");
        v.status = "deleted";
        v.data = null;
        return json(204);
      }
    }
    return json(404, { type: "not_found", message: `no route ${method} ${path}` });
  }

  return {
    fetch: fakeFetch,
    push,
    dns,
    namespaces,
    containers,
    domains,
    registries,
    images,
    tags,
    secrets,
    versions,
    calls,
    get readyAfter() {
      return state.readyAfter;
    },
    set readyAfter(n) {
      state.readyAfter = n;
    },
    set taken(names) {
      state.taken = new Set(names);
    },
    set namespacesStartCreating(on) {
      state.namespacesStartCreating = Boolean(on);
    },
    set keepDomainsOnDelete(on) {
      state.keepDomainsOnDelete = Boolean(on);
    },
  };
}
