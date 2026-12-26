// fake-resend.mjs - The part of Resend's REST API that scripts/email/providers/resend/ uses, on the
// loopback, for the email recettes (HYPERVIBE_RESEND_API). It keeps what the real API keeps and
// answers the way it answers where it matters (documentation read on 14/10/2026):
//   - domains are listed in pages (`limit` at most 100, `after`, `has_more`), and only a domain read
//     on its own carries its records; a domain is created once (a second creation is refused);
//   - API keys are created with a permission and, for a sending key, a domain; the list gives only
//     their id, name and dates, never the permission, the domain or the value; a key's value is in
//     the creation's answer and nowhere else;
//   - a key the recette does not know is refused (403 invalid_api_key), a sending key on anything but
//     sending is refused (401 restricted_api_key), and `state.busy` answers 429 with a Retry-After.
//
//   const r = await startFakeResend({ domains: [{ name: "monsite.fr", status: "verified" }] });
//   r.url            -> HYPERVIBE_RESEND_API
//   r.token          -> the account's key (full access)
//   r.state          -> {domains: Map<id, domain>, keys: Map<id, key>, calls, busy, sent}
//   await r.close()

import { createServer } from "node:http";

// The names relative to the REGISTERED domain (the last two labels here), as Resend writes them:
// `send` for monsite.fr, `send.envoi` for envoi.monsite.fr (a real trial, 20/10/2026).
const records = (name) => {
  const sub = name.split(".").slice(0, -2).join(".");
  const at = (p) => (sub ? `${p}.${sub}` : p);
  return [
    { record: "SPF", name: at("send"), type: "MX", ttl: "Auto", status: "not_started", value: "feedback-smtp.eu-west-1.amazonses.com", priority: 10 },
    { record: "SPF", name: at("send"), type: "TXT", ttl: "Auto", status: "not_started", value: '"v=spf1 include:amazonses.com ~all"' },
    { record: "DKIM", name: at("resend._domainkey"), type: "TXT", ttl: "Auto", status: "not_started", value: `p=MIGfMA0GCSqGSIb3DQEB${name.length}AQUAA4GNADCBiQKBgQDsc4Lh8xilsngyKEgN2S84` },
  ];
};

export async function startFakeResend({ token = "re_cle-du-compte-de-recette", domains = [], keys = [], emails = [], foreign = [], pageMax = 100 } = {}) {
  let n = 0;
  const nextId = (p) => `${p}-${String((n += 1)).padStart(4, "0")}-4b6e-9a3c-recette`;
  // emails: what the account sent, newest first, as the list of emails gives them ({created_at});
  // foreign: domains another Resend account holds (their creation is refused here).
  const state = { domains: new Map(), keys: new Map(), calls: [], busy: false, loseKeys: false, keepRevoked: false, sent: [], emails: emails.map((m, i) => ({ id: `mail-${i + 1}`, ...m })), foreign: new Set(foreign) };
  const addDomain = (d) => {
    const id = d.id ?? nextId("dom");
    const status = d.status ?? "not_started";
    state.domains.set(id, {
      id,
      name: d.name,
      status,
      created_at: d.created_at ?? "2026-10-14 18:00:00.000000+00",
      region: d.region ?? "eu-west-1",
      records: (d.records ?? records(d.name)).map((r) => ({ ...r, status: status === "verified" ? "verified" : r.status })),
    });
    return id;
  };
  for (const d of domains) addDomain(d);
  // The account's key, and the keys a recette starts with (made elsewhere: no value known here).
  state.keys.set("key-account", { id: "key-account", name: "Compte", permission: "full_access", domain_id: null, value: token, created_at: "2026-01-01 00:00:00.000000+00" });
  for (const k of keys) state.keys.set(k.id, { permission: "sending_access", domain_id: null, value: null, created_at: "2026-10-01 00:00:00.000000+00", ...k });

  const listPage = (all, url) => {
    // Without `limit`, everything at once, as the documentation says; with it, at most 100.
    const asked = url.searchParams.get("limit");
    const limit = asked === null ? all.length : Math.min(Math.max(Number(asked) || 1, 1), pageMax);
    const after = url.searchParams.get("after");
    const from = after ? all.findIndex((x) => x.id === after) + 1 : 0;
    const data = all.slice(from, from + limit);
    return { object: "list", has_more: from + limit < all.length, data };
  };

  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const url = new URL(req.url, "http://127.0.0.1");
      const path = url.pathname;
      let body = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = "unreadable";
      }
      const auth = String(req.headers.authorization ?? "");
      state.calls.push({ method: req.method, path, query: Object.fromEntries(url.searchParams), body, auth: auth ? "Bearer ..." : "" });
      const send = (status, obj, headers = {}) => {
        res.writeHead(status, { "content-type": "application/json", ...headers });
        res.end(obj === undefined ? "" : JSON.stringify(obj));
      };
      const error = (status, name, message) => send(status, { statusCode: status, name, message });

      if (state.busy) return send(429, { statusCode: 429, name: "rate_limit_exceeded", message: "Too many requests. You can only make 2 requests per second." }, { "retry-after": "1" });
      // state.busyNextKeyList: the next read of the keys answers 429, once (a key made, then not read
      // back: what the facade must revoke at once).
      if (state.busyNextKeyList && path === "/api-keys" && req.method === "GET") {
        state.busyNextKeyList = false;
        return send(429, { statusCode: 429, name: "rate_limit_exceeded", message: "Too many requests. You can only make 2 requests per second." }, { "retry-after": "1" });
      }
      const presented = auth.startsWith("Bearer ") ? auth.slice(7) : null;
      if (!presented) return error(401, "missing_api_key", "Missing API key in the authorization header.");
      const key = [...state.keys.values()].find((k) => k.value === presented);
      if (!key) return error(403, "invalid_api_key", "API key is invalid");
      const sending = path === "/emails" && req.method === "POST";
      if (key.permission !== "full_access" && !sending) return error(401, "restricted_api_key", "This API key is restricted to only send emails");
      if (body === "unreadable") return error(422, "validation_error", "Invalid JSON.");

      // ── Domains ──
      if (path === "/domains" && req.method === "GET") {
        const all = [...state.domains.values()].map(({ records: _r, ...d }) => ({ ...d, open_tracking: false, click_tracking: false, capabilities: { sending: "enabled", receiving: "disabled" } }));
        return send(200, listPage(all, url));
      }
      if (path === "/domains" && req.method === "POST") {
        const name = String(body?.name ?? "").toLowerCase();
        if (!name) return error(422, "validation_error", "Missing `name` field.");
        if ([...state.domains.values()].some((d) => d.name === name) || state.foreign.has(name)) return error(403, "validation_error", `The domain ${name} has been registered already.`);
        const id = addDomain({ name, region: body?.region });
        const d = state.domains.get(id);
        return send(200, { id, name: d.name, created_at: d.created_at, status: d.status, records: d.records, region: d.region });
      }
      const dm = path.match(/^\/domains\/([^/]+)(\/verify)?$/);
      if (dm) {
        const d = state.domains.get(dm[1]);
        if (!d) return error(404, "not_found", "Domain not found");
        if (dm[2] && req.method === "POST") {
          // The check runs later at Resend: the domain is pending until it is read again.
          d.status = d.recordsOk === false ? "failed" : "pending";
          if (d.recordsOk !== false) d.verifyOnNextRead = true;
          return send(200, { object: "domain", id: d.id });
        }
        if (!dm[2] && req.method === "GET") {
          if (d.verifyOnNextRead) {
            d.status = "verified";
            d.records = d.records.map((r) => ({ ...r, status: "verified" }));
            delete d.verifyOnNextRead;
          }
          return send(200, { object: "domain", ...d, open_tracking: false, click_tracking: false, capabilities: { sending: "enabled", receiving: "disabled" } });
        }
        if (!dm[2] && req.method === "DELETE") {
          state.domains.delete(d.id);
          return send(200, { object: "domain", id: d.id, deleted: true });
        }
      }

      // ── API keys ──
      if (path === "/api-keys" && req.method === "POST") {
        const name = String(body?.name ?? "");
        if (!name || name.length > 50) return error(422, "validation_error", "The `name` must be between 1 and 50 characters.");
        const permission = body?.permission ?? "full_access";
        if (!["full_access", "sending_access"].includes(permission)) return error(422, "validation_error", "Invalid `permission`.");
        const domainId = body?.domain_id ?? null;
        if (domainId && !state.domains.has(domainId)) return error(404, "not_found", "Domain not found");
        const id = nextId("key");
        const value = `re_${id.replace(/-/g, "")}`;
        // state.loseKeys: a key answered, then not kept (what a read back must catch).
        if (!state.loseKeys) state.keys.set(id, { id, name, permission, domain_id: permission === "sending_access" ? domainId : null, value, created_at: "2026-10-14 19:00:00.000000+00" });
        return send(201, { id, token: value });
      }
      if (path === "/api-keys" && req.method === "GET") {
        const all = [...state.keys.values()].map((k) => ({ id: k.id, name: k.name, created_at: k.created_at, last_used_at: null }));
        return send(200, listPage(all, url));
      }
      const km = path.match(/^\/api-keys\/([^/]+)$/);
      if (km && req.method === "DELETE") {
        if (!state.keys.has(km[1])) return error(404, "not_found", "API key not found");
        // state.keepRevoked: a deletion answered, the key still listed (what a read back must catch).
        if (!state.keepRevoked) state.keys.delete(km[1]);
        return send(200, { object: "api_key", id: km[1], deleted: true });
      }

      // ── The emails sent (what the quotas count), newest first, in pages ──
      if (path === "/emails" && req.method === "GET") return send(200, listPage(state.emails, url));

      // ── Sending (a sending key's only right) ──
      if (sending) {
        const from = String(body?.from ?? "");
        const domain = from.replace(/^.*<|>$/g, "").split("@")[1]?.toLowerCase() ?? "";
        if (key.domain_id && state.domains.get(key.domain_id)?.name !== domain) return error(403, "validation_error", `This API key is restricted to send emails from ${state.domains.get(key.domain_id)?.name}.`);
        state.sent.push({ from, to: body?.to, subject: body?.subject, key: key.id });
        return send(200, { id: nextId("email") });
      }
      return error(404, "not_found", "The requested endpoint does not exist.");
    });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    token,
    state,
    domainByName: (name) => [...state.domains.values()].find((d) => d.name === name) ?? null,
    close: () => new Promise((ok) => server.close(ok)),
  };
}
