// fake-cloudflare.mjs - The R2 part of the Cloudflare REST API, in memory, for the storage
// recettes. Not a server: a `fetch` the module is handed in-process (the module has no
// knob that would let a command line or a manifest point it elsewhere).
//
// It keeps what the real API keeps, and answers the way it answers where it matters:
// jurisdictions are separate namespaces chosen by the `cf-r2-jurisdiction` header, lists
// are paginated with a cursor, a bucket holding objects cannot be deleted, a failed object
// delete can answer 200 with `success: false`, a token that is not the account's is refused,
// and an account where R2 was never enabled says so (code 10042).
//
//   const cf = fakeCloudflare({ token: "t", pageSize: 2 });
//   cf.fetch        -> hand to the module (other URLs are passed to `passthrough`)
//   cf.bucket(name, residency)  -> the stored bucket (objects: Map<key, Buffer>), or undefined
//   cf.seed(name, residency, {objects, managed, custom})
//   cf.calls        -> [{method, path, residency}]

import { createHash } from "node:crypto";

const API = "https://api.cloudflare.com/client/v4";

export function fakeCloudflare({ token = "cf-recette-token", accountId = "0123456789abcdef0123456789abcdef", extraAccounts = [], r2Enabled = true, pageSize = 1000, passthrough = fetch } = {}) {
  const buckets = new Map();
  const calls = [];
  const failDelete = new Set();
  const storageSamples = [];
  const operations = [];
  const id = (name, residency) => `${residency}:${name}`;

  function seed(name, residency, { objects = {}, managed = false, custom = [] } = {}) {
    const b = {
      name, residency, createdAt: "2026-09-19T08:00:00.000Z",
      objects: new Map(Object.entries(objects).map(([k, v]) => [k, Buffer.from(v)])),
      managed: { enabled: managed, domain: `pub-${createHash("sha1").update(id(name, residency)).digest("hex").slice(0, 32)}.r2.dev` },
      custom, cors: null,
    };
    buckets.set(id(name, residency), b);
    return b;
  }

  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const ok = (result, extra = {}) => json(200, { success: true, errors: [], messages: [], result, ...extra });
  const fail = (status, code, message) => json(status, { success: false, errors: [{ code, message }], messages: [], result: null });

  async function handle(url, init) {
    const u = new URL(url);
    const method = (init.method || "GET").toUpperCase();
    const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    const residency = headers["cf-r2-jurisdiction"] === "eu" ? "eu" : "global";
    const path = u.pathname.replace(/^\/client\/v4/, "");
    calls.push({ method, path, residency, query: Object.fromEntries(u.searchParams) });
    if (headers.authorization !== `Bearer ${token}`) return fail(401, 10000, "Authentication error");
    const isJson = String(headers["content-type"] || "").startsWith("application/json");
    const body = init.body && isJson ? JSON.parse(String(init.body)) : null;
    const bytes = init.body && !isJson ? Buffer.from(init.body) : null;

    if (path === "/accounts" && method === "GET") return ok([{ id: accountId, name: "Compte de recette" }, ...extraAccounts]);
    if (path === "/graphql" && method === "POST") {
      return json(200, { data: { viewer: { accounts: [{ r2StorageAdaptiveGroups: storageSamples, r2OperationsAdaptiveGroups: operations }] } }, errors: null });
    }
    const m = /^\/accounts\/([^/]+)\/r2\/buckets(?:\/([^/]+)(?:\/(objects|cors|domains\/managed|domains\/custom)(?:\/(.+))?)?)?$/.exec(path);
    if (!m) return fail(404, 7000, "No route for that URI");
    if (m[1] !== accountId) return fail(403, 10000, "Authentication error");
    if (!r2Enabled) return fail(403, 10042, "Please enable R2 through the Cloudflare Dashboard.");
    const name = m[2] ? decodeURIComponent(m[2]) : null;
    const b = name ? buckets.get(id(name, residency)) : null;

    if (!name) {
      if (method === "GET") {
        const all = [...buckets.values()].filter((x) => x.residency === residency).sort((a, c) => a.name.localeCompare(c.name));
        const start = Number(u.searchParams.get("cursor") || 0);
        const page = all.slice(start, start + pageSize);
        const more = start + pageSize < all.length;
        return ok({ buckets: page.map((x) => ({ name: x.name, creation_date: x.createdAt, location: "WEUR", ...(residency === "eu" ? { jurisdiction: "eu" } : {}) })) }, { result_info: { cursor: more ? String(start + pageSize) : "", per_page: pageSize } });
      }
      if (method === "POST") {
        if (buckets.has(id(body.name, residency))) return fail(409, 10004, "The bucket you tried to create already exists, and you own it.");
        seed(body.name, residency);
        return ok({ name: body.name, creation_date: "2026-09-19T09:00:00.000Z", location: "WEUR", jurisdiction: residency === "eu" ? "eu" : "default" });
      }
    }
    if (!b) return fail(404, 10006, "The specified bucket does not exist.");

    if (!m[3]) {
      if (method === "DELETE") {
        if (b.objects.size) return fail(409, 10008, "The bucket you tried to delete is not empty.");
        buckets.delete(id(name, residency));
        return ok({});
      }
      return fail(405, 10000, "method not allowed");
    }
    if (m[3] === "domains/managed") {
      if (method === "PUT") b.managed.enabled = Boolean(body.enabled);
      return ok({ bucketId: id(name, residency), domain: b.managed.domain, enabled: b.managed.enabled });
    }
    if (m[3] === "domains/custom") return ok({ domains: b.custom });
    if (m[3] === "cors") {
      if (method === "PUT") b.cors = body;
      return ok(method === "PUT" ? {} : b.cors);
    }
    // objects
    const key = m[4] ? m[4].split("/").map(decodeURIComponent).join("/") : null;
    if (!key) {
      const keys = [...b.objects.keys()].sort();
      const start = Number(u.searchParams.get("cursor") || 0);
      const page = keys.slice(start, start + pageSize);
      const more = start + pageSize < keys.length;
      return ok(page.map((k) => ({ key: k, size: b.objects.get(k).length })), { result_info: { is_truncated: more, cursor: more ? String(start + pageSize) : null, per_page: pageSize } });
    }
    if (method === "GET") {
      if (!b.objects.has(key)) return fail(404, 10007, "The specified key does not exist.");
      return new Response(b.objects.get(key), { status: 200 });
    }
    if (method === "PUT") {
      b.objects.set(key, bytes ?? Buffer.alloc(0));
      return ok({ key, size: (bytes ?? Buffer.alloc(0)).length });
    }
    if (method === "DELETE") {
      if (failDelete.has(key)) {
        failDelete.delete(key);
        return json(200, { success: false, errors: [{ code: 10001, message: "Internal error" }], messages: [], result: null });
      }
      b.objects.delete(key);
      return ok({});
    }
    return fail(405, 10000, "method not allowed");
  }

  return {
    fetch: (url, init = {}) => (String(url).startsWith(API) ? handle(String(url), init) : passthrough(url, init)),
    bucket: (name, residency) => buckets.get(id(name, residency)),
    seed,
    calls,
    failDelete,
    storageSamples,
    operations,
    accountId,
  };
}
