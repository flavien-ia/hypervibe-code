// fake-scaleway-tem.mjs - Scaleway Transactional Email (v1alpha1, fr-par), in memory, beside the
// account's API of fake-scaleway-account.mjs (one host at Scaleway: the same keys authenticate
// both). For the recettes of scripts/email/providers/scaleway-tem/: nothing reaches Scaleway.
//
// It answers as the API answers where it matters (shapes read in Scaleway's generated SDKs on
// 26/11/2026): `X-Auth-Token` is the secret key of a key the account knows; a domain belongs to a
// Project, is listed in pages ({domains, total_count}, `name` matching the whole name here), read on
// its own with its records ({spf, dkim, dmarc, mx}, each {name, value}), checked later (POST
// /check), revoked by a POST; a message is refused from a domain that is not checked in its
// Project, or shorter than 10 characters; a project's key sends where its policy gives it
// TransactionalEmailEmailApiCreate on that Project, and is refused everything else (403).
//
// The plans, as a real account answered on 02/12/2026: a Project holds NO plan until one is chosen
// (GET /offer-subscriptions?project_id= answers {total_count: 0, offer_subscriptions: []}); POST
// /domains in such a Project answers 403, its message "No active offer subscription" (only the
// status and those words were kept from the real answer: the fake gives it no `type`); PATCH
// /offer-subscriptions {project_id, name} answers 200 with the subscription (the fields a real
// "essential" one carried). And a domain just created is not served at once: its own read answered
// 404 for a few seconds.
//
//   const tem = fakeScalewayTem({ account, foreign: ["pris.fr"] });
//   tem.fetch                       -> hand to the module (in-process); anything else goes to account.fetch
//   tem.domains / tem.emails / tem.calls
//   tem.checkPasses = true          -> the next checks find the records
//   tem.temDenied = true            -> the account's own key may not use Transactional Email (403)
//   tem.subscriptions               -> Map(project id -> its subscription); tem.subscribe(id, "scale") seeds one
//   tem.offerRefused = true         -> the next choices of a plan are refused (403)
//   tem.lateOwn = 2 / tem.lateList = 1 -> the next domain created answers 404 to its first two reads on its
//                                      own / is missing from the first list that would hold it
//   const srv = await startFakeScalewayTem({ account }) -> {url, close} on the loopback, the same API

import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

const API = "https://api.scaleway.com";
const BASE = "/transactional-email/v1alpha1/regions/fr-par";
const SENDING = "TransactionalEmailEmailApiCreate";

export function fakeScalewayTem({ account, foreign = [], records = null } = {}) {
  const domains = new Map();
  const subscriptions = new Map();
  const late = new Map();
  const emails = [];
  const calls = [];
  const state = { checkPasses: false, temDenied: false, offerRefused: false, lateOwn: 0, lateList: 0 };
  const json = (status, body) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const denied = () => json(403, { type: "permissions_denied", message: "insufficient permissions", details: [{ resource: "transactional_email", action: "write" }] });

  /** A subscription as Scaleway answers it: the fields a real Essential one carried on 02/12/2026;
   *  of the other plan, only what its documentation says (100,000 emails, a dedicated address). */
  const subscriptionOf = (projectId, name) => {
    const at = new Date().toISOString();
    const essential = name === "essential";
    return { organization_id: account.organizationId, project_id: projectId, offer_name: name, subscribed_at: at, cancellation_available_at: at, sla: 0, max_domains: 5, max_dedicated_ips: essential ? 0 : 1, included_monthly_emails: essential ? 300 : 100000, max_webhooks_per_domain: 1, max_custom_blocklists_per_domain: 0 };
  };
  const subscribe = (projectId, name = "essential") => {
    subscriptions.set(projectId, subscriptionOf(projectId, name));
    return subscriptions.get(projectId);
  };

  const recordsFor = (name, projectId) =>
    records
      ? records(name, projectId)
      : {
          spf: { name: "", value: "v=spf1 include:_spf.scw-tem.cloud -all" },
          dkim: { name: `${projectId}._domainkey`, value: `v=DKIM1; h=sha256; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA${"x".repeat(40)}` },
          dmarc: { name: "_dmarc", value: "v=DMARC1; p=quarantine; rua=mailto:dmarc@scw-tem.cloud" },
          mx: { name: "", value: "10 blackhole.scw-tem.cloud." },
        };

  async function fakeFetch(url, init = {}) {
    const u = new URL(String(url));
    if (!String(url).startsWith(`${API}${BASE}`)) return account.fetch(url, init);
    const method = String(init.method ?? "GET").toUpperCase();
    const path = u.pathname.slice(BASE.length);
    calls.push({ method, path });
    const token = new Headers(init.headers ?? {}).get("x-auth-token");
    const me = [...account.keys.values()].find((k) => k.secret_key === token);
    if (!me) return json(401, { type: "denied_authentication", message: "authentication is denied" });
    const isCaller = me.access_key === account.callerKey.accessKeyId;
    const rights = isCaller ? null : account.rightsOf(me.application_id);
    const mayManage = isCaller && !state.temDenied;
    const maySendFrom = (projectId) => (isCaller ? !state.temDenied : rights.sets.includes(SENDING) && rights.projects.includes(projectId));
    const body = init.body ? JSON.parse(String(init.body)) : {};
    const q = u.searchParams;
    const shown = (d) => ({ ...d, records: d.records });

    if (path === "/domains" && method === "GET") {
      if (!mayManage) return denied();
      const name = q.get("name");
      const all = [...domains.values()].filter((d) => (!name || d.name === name) && (!q.get("project_id") || d.project_id === q.get("project_id"))).filter((d) => {
        // A domain just created, not listed yet (tem.lateList).
        const l = late.get(d.id);
        if (!l || l.list <= 0) return true;
        l.list -= 1;
        return false;
      });
      const size = Number(q.get("page_size") ?? 100);
      const n = Number(q.get("page") ?? 1);
      return json(200, { domains: all.slice((n - 1) * size, n * size).map(shown), total_count: all.length });
    }
    if (path === "/domains" && method === "POST") {
      if (!mayManage) return denied();
      if (!body.domain_name || !body.project_id) return json(400, { type: "invalid_arguments", message: "invalid argument(s)", details: [{ argument_name: body.domain_name ? "project_id" : "domain_name", reason: "required" }] });
      if (!account.projects.has(body.project_id)) return json(404, { type: "not_found", message: "project not found" });
      if (!subscriptions.has(body.project_id)) return json(403, { message: "No active offer subscription" });
      if (foreign.includes(body.domain_name) || [...domains.values()].some((d) => d.name === body.domain_name && d.status !== "revoked")) return json(409, { type: "conflict", message: "domain already exists" });
      const d = { id: randomUUID(), name: body.domain_name, project_id: body.project_id, organization_id: account.organizationId, status: body.autoconfig ? "autoconfiguring" : "unchecked", autoconfig: Boolean(body.autoconfig), region: "fr-par", records: recordsFor(body.domain_name, body.project_id) };
      domains.set(d.id, d);
      if (state.lateOwn > 0 || state.lateList > 0) late.set(d.id, { own: state.lateOwn, list: state.lateList });
      state.lateOwn = 0;
      state.lateList = 0;
      return json(200, shown(d));
    }
    const m = /^\/domains\/([^/]+)(\/check|\/verification|\/revoke)?$/.exec(path);
    if (m) {
      if (!mayManage) return denied();
      const d = domains.get(m[1]);
      if (!d) return json(404, { type: "not_found", message: "domain not found" });
      if (!m[2] && method === "GET") {
        // A domain just created, not served on its own yet (tem.lateOwn).
        const l = late.get(d.id);
        if (l && l.own > 0) {
          l.own -= 1;
          return json(404, { type: "not_found", message: "resource is not found" });
        }
        return json(200, shown(d));
      }
      if (m[2] === "/check" && method === "POST") {
        d.status = state.checkPasses ? "checked" : "pending";
        return json(200, shown(d));
      }
      if (m[2] === "/verification" && method === "GET") {
        const st = state.checkPasses ? "valid" : "not_found";
        return json(200, { domain_id: d.id, domain_name: d.name, spf_record: { status: st }, dkim_record: { status: st }, dmarc_record: { status: st }, mx_record: { status: st }, autoconfig_state: { enabled: false, autoconfigurable: false } });
      }
      if (m[2] === "/revoke" && method === "POST") {
        d.status = "revoked";
        return json(200, shown(d));
      }
    }
    if (path === "/emails" && method === "POST") {
      const project = body.project_id ?? me.default_project_id;
      if (!maySendFrom(project)) return denied();
      const at = String(body.from?.email ?? "").split("@")[1] ?? "";
      const d = [...domains.values()].find((x) => x.name === at && x.project_id === project);
      if (!d || d.status !== "checked") return json(400, { type: "invalid_arguments", message: `domain ${at} is not checked in this project` });
      if ([body.subject, body.text, body.html].some((v) => typeof v !== "string" || v.length < 10)) return json(400, { type: "invalid_arguments", message: "subject, text and html must be at least 10 characters" });
      const out = (body.to ?? []).map((r) => ({ id: randomUUID(), message_id: `${randomUUID()}@scw-tem.cloud`, mail_from: body.from.email, mail_rcpt: r.email, status: "new", project_id: project }));
      emails.push(...out.map((e) => ({ ...e, subject: body.subject, text: body.text, by: isCaller ? "account" : me.access_key })));
      return json(200, { emails: out });
    }
    if (path === "/offer-subscriptions" && method === "GET") {
      if (!mayManage) return denied();
      const held = [...subscriptions.values()].filter((s) => !q.get("project_id") || s.project_id === q.get("project_id"));
      return json(200, { total_count: held.length, offer_subscriptions: held });
    }
    if (path === "/offer-subscriptions" && method === "PATCH") {
      if (!mayManage) return denied();
      if (state.offerRefused) return denied();
      if (!body.project_id || !["essential", "scale"].includes(body.name)) return json(400, { type: "invalid_arguments", message: "invalid argument(s)", details: [{ argument_name: body.project_id ? "name" : "project_id", reason: "required" }] });
      if (!account.projects.has(body.project_id)) return json(404, { type: "not_found", message: "project not found" });
      return json(200, subscribe(body.project_id, body.name));
    }
    if (path === "/project-consumption" && method === "GET") {
      if (!mayManage) return denied();
      const p = q.get("project_id");
      return json(200, { project_id: p, monthly_emails_count: emails.filter((e) => e.project_id === p).length, domains_count: [...domains.values()].filter((d) => d.project_id === p && d.status !== "revoked").length });
    }
    return json(404, { type: "not_found", message: `no such route in the fake: ${method} ${path}` });
  }

  return {
    fetch: fakeFetch,
    domains,
    subscriptions,
    subscribe,
    emails,
    calls,
    set checkPasses(v) { state.checkPasses = v; },
    set temDenied(v) { state.temDenied = v; },
    set offerRefused(v) { state.offerRefused = Boolean(v); },
    set lateOwn(v) { state.lateOwn = Number(v) || 0; },
    set lateList(v) { state.lateList = Number(v) || 0; },
  };
}

/** The same API on the loopback, for a command line run in its own process. */
export async function startFakeScalewayTem(options) {
  const tem = fakeScalewayTem(options);
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const r = await tem.fetch(`${API}${req.url}`, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks).toString("utf8") : undefined });
    const text = await r.text();
    res.writeHead(r.status, { "content-type": "application/json" });
    res.end(text);
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const { port } = server.address();
  return { ...tem, tem, url: `http://127.0.0.1:${port}`, close: () => new Promise((ok) => server.close(ok)) };
}
