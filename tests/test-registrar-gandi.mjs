#!/usr/bin/env node
// test-registrar-gandi.mjs - The registrar module for Gandi (scripts/registrar/providers/gandi/),
// through the registrar facade: the token read in the module's process and never printed, a refusal
// that may be a wrong, expired or short token said as such, a domain the account does not hold told
// by its list of domains (never a 403 alone), a change applied later said pending, and ONE record
// written in the LiveDNS zone (decision D3) without touching the others. Against a fake Gandi API on
// the loopback that answers as its reference and its live answers did on 14/10/2026: 403 for any
// token it refuses, 202 for a nameserver change, rrsets without identifiers, in pages. No network,
// no vault.

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const FACADE = join(SCRIPTS, "registrar", "registrar.mjs");
const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { EXIT, assertModule } = await load("stack/contract.mjs");
const { MANAGEMENT } = await load("registrar/contract.mjs");
const gandi = await load("registrar/providers/gandi/index.mjs");
const TOKEN = "jeton-gandi-de-recette";

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 400)})`}`);
}
async function rejects(promise) {
  try {
    await promise;
    return null;
  } catch (e) {
    return e;
  }
}

// ── The fake Gandi API ──────────────────────────────────────────────────────────
let state;
const reset = (o = {}) => {
  state = {
    domains: {
      "example.fr": {
        ns: ["ns-1-a.gandi.net", "ns-2-b.gandi.net", "ns-3-c.gandi.net"],
        current: "livedns",
        rrsets: [
          { rrset_name: "@", rrset_type: "A", rrset_ttl: 10800, rrset_values: ["217.70.184.38"] },
          { rrset_name: "@", rrset_type: "TXT", rrset_ttl: 10800, rrset_values: ['"v=spf1 include:_mailcust.gandi.net ?all"', '"google-site-verification=abc"'] },
          { rrset_name: "www", rrset_type: "CNAME", rrset_ttl: 10800, rrset_values: ["webredir.vip.gandi.net."] },
        ],
      },
    },
    userInfoRefused: false,
    delayed: false,
    seen: [],
    ...o,
  };
};
reset();
const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const url = new URL(req.url, "http://x");
    const path = url.pathname.replace(/^\/v5/, "");
    const body = raw ? JSON.parse(raw) : null;
    state.seen.push({ method: req.method, path, query: url.search, body });
    const send = (status, payload) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(payload === undefined ? "" : JSON.stringify(payload));
    };
    if (!req.headers.authorization) return send(401, { message: "You must provide an access token or an API Key. See https://api.gandi.net/docs/authentication/" });
    const forbidden = () => send(403, { object: "HTTPForbidden", cause: "Forbidden", code: 403, message: "Access was denied to this resource." });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return forbidden();
    if (path === "/organization/user-info") return state.userInfoRefused ? forbidden() : send(200, { id: "u-1", username: "atelier-jo", name: "Atelier Jo" });
    if (path === "/domain/domains" && req.method === "GET") {
      const fq = url.searchParams.get("fqdn");
      const list = Object.keys(state.domains).filter((d) => !fq || d === fq).map((fqdn) => ({ fqdn, owner: "atelier-jo" }));
      return send(200, list.slice(0, Number(url.searchParams.get("per_page") ?? 100)));
    }
    let m = /^\/domain\/domains\/([^/]+)\/(nameservers|livedns)$/.exec(path);
    if (m) {
      const d = state.domains[decodeURIComponent(m[1])];
      if (!d || d.forbidden) return forbidden(); // Gandi does not say "not yours": the list does.
      if (m[2] === "livedns") return send(200, { current: d.current, nameservers: d.ns });
      if (req.method === "GET") return send(200, d.ns);
      if (req.method === "PUT") {
        if (!Array.isArray(body?.nameservers) || body.nameservers.length < 2) return send(400, { status: "error", errors: [{ location: "body", name: "nameservers", description: "at least two nameservers" }] });
        if (!state.delayed) {
          d.ns = [...body.nameservers];
          d.current = "other";
        }
        return send(202, { message: "The nameservers are being updated." });
      }
    }
    // Web redirections, as Gandi's reference describes them (read on 20/11/2026): one per host;
    // without `override`, a host that already has a DNS record is refused.
    m = /^\/domain\/domains\/([^/]+)\/webredirs(?:\/([^/]+))?$/.exec(path);
    if (m) {
      const d = state.domains[decodeURIComponent(m[1])];
      if (!d) return forbidden();
      d.webredirs ??= {};
      const host = m[2] ? decodeURIComponent(m[2]) : body?.host;
      if (req.method === "GET") return m[2] ? (d.webredirs[host] ? send(200, d.webredirs[host]) : send(404, { message: "Not Found" })) : send(200, Object.values(d.webredirs));
      const apex = host === decodeURIComponent(m[1]);
      const taken = apex && d.rrsets.some((s) => s.rrset_name === "@" && ["A", "AAAA", "CNAME"].includes(s.rrset_type));
      if (req.method === "POST" && !m[2]) {
        if (taken && body.override !== true) return send(409, { message: "A DNS record already exists for this host" });
        if (taken) d.rrsets = d.rrsets.filter((s) => !(s.rrset_name === "@" && ["A", "AAAA", "CNAME"].includes(s.rrset_type)));
        d.webredirs[host] = { host, type: body.type, url: body.url, protocol: body.protocol, cert_status: "pending" };
        return send(201, { message: "The web redirection is being created." });
      }
      if (req.method === "PATCH" && m[2] && d.webredirs[host]) {
        d.webredirs[host] = { ...d.webredirs[host], type: body.type, url: body.url, protocol: body.protocol };
        return send(200, { message: "The web redirection is being updated." });
      }
    }
    m = /^\/livedns\/domains\/([^/]+)\/records(?:\/([^/]+)\/([A-Z]+))?$/.exec(path);
    if (m) {
      const d = state.domains[decodeURIComponent(m[1])];
      if (!d) return forbidden();
      if (!m[2] && req.method === "GET") {
        const per = Number(url.searchParams.get("per_page") ?? 100);
        const page = Number(url.searchParams.get("page") ?? 1);
        return send(200, d.rrsets.slice((page - 1) * per, page * per));
      }
      const name = decodeURIComponent(m[2]);
      const type = m[3];
      if (req.method === "PUT") {
        if (Number(body?.rrset_ttl) < 300) return send(400, { status: "error", errors: [{ name: "rrset_ttl", description: "must be at least 300" }] });
        const set = d.rrsets.find((s) => s.rrset_name === name && s.rrset_type === type);
        if (set) set.rrset_values = [...body.rrset_values];
        else d.rrsets.push({ rrset_name: name, rrset_type: type, rrset_ttl: body.rrset_ttl, rrset_values: [...body.rrset_values] });
        return send(201, { message: "DNS Record Created" });
      }
      if (req.method === "DELETE") {
        d.rrsets = d.rrsets.filter((s) => !(s.rrset_name === name && s.rrset_type === type));
        return send(204);
      }
    }
    return send(404, { message: "Not Found" });
  });
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const API = `http://127.0.0.1:${server.address().port}`;

function run(args, env = {}, input = null) {
  return new Promise((ok) => {
    const child = spawn(process.execPath, [FACADE, ...args], { env: { ...process.env, HYPERVIBE_GANDI_API: API, GANDI_API_TOKEN: TOKEN, ...env }, windowsHide: true });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => {
      let json = null;
      try {
        json = JSON.parse(out.trim().split("\n").pop());
      } catch {}
      ok({ code, out, err, json });
    });
    child.stdin.end(input ?? "");
  });
}
const noKey = (r) => !`${r.out}${r.err}`.includes(TOKEN);
const writes = () => state.seen.filter((s) => s.method !== "GET");
const set = (name, type) => state.domains["example.fr"].rrsets.find((s) => s.rrset_name === name && s.rrset_type === type);
const P = ["--provider", "gandi"];

try {
  // ── The module ────────────────────────────────────────────────────────────────────
  {
    const p = assertModule(gandi, MANAGEMENT);
    check("the module conforms to the registrar contract", p.length === 0, p.join("; "));
    check("its domains recognised by Gandi's IANA identifier (81) or its name, its own nameservers told apart", gandi.meta.rdap.ianaIds.includes(81) && gandi.meta.rdap.names.some((re) => re.test("GANDI")) && gandi.meta.servesZones.some((re) => re.test("ns-1-a.gandi.net")) && !gandi.meta.servesZones.some((re) => re.test("ana.ns.cloudflare.com")));
    check("its key is the one the vault already holds (item GANDI, field api_token)", gandi.meta.secret.item === "GANDI" && gandi.meta.secret.field === "api_token" && gandi.meta.guard.some((g) => g.host === "api.gandi.net"));
    let asked = 0;
    gandi.configure({ credential: () => { asked += 1; return null; }, env: { HYPERVIBE_GANDI_API: "https://evil.example", GANDI_API_TOKEN: "x" } });
    const e = await rejects(gandi.check());
    check("Gandi is the real one unless a recette names its loopback, and its token is never the environment's", asked === 1 && e?.code === EXIT.NOT_CONFIGURED);
  }

  // ── check ─────────────────────────────────────────────────────────────────────────
  reset();
  let r = await run(["check", ...P]);
  check("check: the token answers, the account is named", r.code === EXIT.OK && r.json?.account === "atelier-jo" && noKey(r), r.out + r.err);
  reset({ userInfoRefused: true });
  r = await run(["check", ...P]);
  check("a token limited to some products, refused the user: proven by the list of domains, the account said null", r.code === EXIT.OK && r.json?.account === null, r.out);
  r = await run(["check", ...P], { GANDI_API_TOKEN: "un-autre-jeton" });
  check("a token Gandi refuses (403): wrong, expired, revoked or short of a right, all said; exit 1, the procedure", r.code === EXIT.ERROR && /expired/.test(r.json?.error ?? "") && /right/.test(r.json?.error ?? "") && /SETUP\.md#keys/.test(r.json?.procedure ?? "") && noKey(r), r.out);

  // ── name-servers ──────────────────────────────────────────────────────────────────
  reset();
  r = await run(["name-servers", "example.fr", ...P]);
  check("name-servers: the list Gandi holds, its LiveDNS said own, nothing changed", r.code === EXIT.OK && r.json?.nameServers?.length === 3 && r.json.own === true && r.json.dns === "livedns" && writes().length === 0, r.out);
  r = await run(["name-servers", "autre.fr", ...P]);
  check("a domain the account does not hold: Gandi's 403, then its list says so, absent (4)", r.code === EXIT.NOT_FOUND && state.seen.some((s) => s.query.includes("fqdn=autre.fr")), r.out);

  reset();
  state.domains["example.fr"].forbidden = true;
  r = await run(["name-servers", "example.fr", ...P]);
  check("a 403 for a domain the account's list does hold: an error, never \"absent\" (rule 4)", r.code === EXIT.ERROR, r.out);

  // ── set-name-servers ─────────────────────────────────────────────────────────────
  reset();
  r = await run(["set-name-servers", "example.fr", "ada.ns.cloudflare.com", "bob.ns.cloudflare.com", ...P]);
  const put = state.seen.find((s) => s.method === "PUT");
  check("set-name-servers: the list sent, accepted (202), read back, not pending", r.code === EXIT.OK && JSON.stringify(put?.body) === JSON.stringify({ nameservers: ["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"] }) && r.json?.pending === false, r.out);
  check("... no token in what it prints", noKey(r));
  reset({ delayed: true });
  r = await run(["set-name-servers", "example.fr", "ada.ns.cloudflare.com", "bob.ns.cloudflare.com", ...P]);
  check("applied later by Gandi: the old list read back, said pending, never done (rule 2)", r.code === EXIT.OK && r.json?.pending === true, r.out);
  reset();
  r = await run(["set-name-servers", "autre.fr", "ada.ns.cloudflare.com", "bob.ns.cloudflare.com", ...P]);
  check("a change on a domain the account does not hold: absent (4), never sent elsewhere", r.code === EXIT.NOT_FOUND, r.out);

  // ── The LiveDNS zone (D3) ─────────────────────────────────────────────────────────
  reset();
  r = await run(["records", "example.fr", ...P]);
  const recs = r.json?.records ?? [];
  check("records: Gandi's rrsets read value by value, full names, a TXT as text, a CNAME without its final dot", r.code === EXIT.OK && recs.length === 4 && recs.some((x) => x.type === "TXT" && x.content === "google-site-verification=abc") && recs.some((x) => x.type === "CNAME" && x.name === "www.example.fr" && x.content === "webredir.vip.gandi.net"), r.out);
  reset();
  for (let i = 0; i < 130; i += 1) state.domains["example.fr"].rrsets.push({ rrset_name: `h${i}`, rrset_type: "A", rrset_ttl: 300, rrset_values: [`10.0.0.${i % 250}`] });
  r = await run(["records", "example.fr", ...P]);
  check("a zone longer than a page: every page read (rule 3)", r.code === EXIT.OK && (r.json?.records ?? []).length === 134, r.out);
  reset();
  r = await run(["put-record", "example.fr", ...P], {}, JSON.stringify({ type: "CNAME", name: "app.example.fr", content: "cname.host.test" }));
  check("put-record: a subdomain's CNAME written as its rrset (a relative name, the target with its final dot), read back", r.code === EXIT.OK && JSON.stringify(set("app", "CNAME")?.rrset_values) === '["cname.host.test."]' && state.seen.some((s) => s.method === "PUT" && s.path.endsWith("/records/app/CNAME")), r.out);
  check("... the rest of the zone untouched", set("@", "TXT")?.rrset_values.length === 2 && set("@", "A")?.rrset_values[0] === "217.70.184.38");
  reset();
  r = await run(["put-record", "example.fr", ...P], {}, JSON.stringify({ type: "TXT", name: "example.fr", content: "brevo-code:12345" }));
  check("a TXT added beside the others of its name: the set rewritten with them all, quoted as Gandi takes them", r.code === EXIT.OK && JSON.stringify(set("@", "TXT")?.rrset_values) === JSON.stringify(['"v=spf1 include:_mailcust.gandi.net ?all"', '"google-site-verification=abc"', '"brevo-code:12345"']), r.out);
  reset();
  r = await run(["put-record", "example.fr", ...P], {}, JSON.stringify({ type: "A", name: "example.fr", content: "76.76.21.21" }));
  check("an address over another one: refused, naming it, nothing sent", r.code === EXIT.ERROR && /217\.70\.184\.38/.test(r.json?.error ?? "") && writes().length === 0, r.out);
  reset();
  r = await run(["put-record", "example.fr", "--replace", ...P], {}, JSON.stringify({ type: "A", name: "example.fr", content: "76.76.21.21" }));
  check("... with --replace: the apex's A set rewritten with the new address alone, read back", r.code === EXIT.OK && JSON.stringify(set("@", "A")?.rrset_values) === '["76.76.21.21"]', r.out);
  reset();
  r = await run(["put-record", "example.fr", ...P], {}, JSON.stringify({ type: "TXT", name: "example.fr", content: "v=spf1 include:spf.brevo.com ~all" }));
  check("a second SPF beside the first: refused, nothing sent", r.code === EXIT.ERROR && /policy/.test(r.json?.error ?? "") && writes().length === 0, r.out);
  reset();
  r = await run(["put-record", "example.fr", ...P], {}, JSON.stringify({ type: "MX", name: "example.fr", content: "mx.example.net", priority: 10 }));
  check("a type this module does not write (MX): not supported (6), by hand, nothing sent", r.code === EXIT.UNSUPPORTED && /SETUP\.md#records/.test(r.json?.procedure ?? "") && writes().length === 0, r.out);
  reset();
  r = await run(["delete-record", "example.fr", "TXT:example.fr:google-site-verification=abc", ...P]);
  check("delete-record: the set rewritten with its other values, the record gone, read back", r.code === EXIT.OK && r.json?.deleted === true && JSON.stringify(set("@", "TXT")?.rrset_values) === JSON.stringify(['"v=spf1 include:_mailcust.gandi.net ?all"']), r.out);
  reset();
  r = await run(["delete-record", "example.fr", "CNAME:www.example.fr:webredir.vip.gandi.net", ...P]);
  check("... the last value of its set: the set removed", r.code === EXIT.OK && r.json?.deleted === true && !set("www", "CNAME") && state.seen.some((s) => s.method === "DELETE"), r.out);

  // ── The bare domain sent to its www (decision of 20/11/2026) ───────────────────────
  reset();
  r = await run(["redirect", "example.fr", "--to", "https://www.example.fr", ...P]);
  check("redirect: an address already answers the bare domain: refused, naming it, nothing sent", r.code === EXIT.ERROR && r.json?.conflicts?.[0]?.type === "A" && /SETUP\.md#redirect$/.test(r.json.procedure ?? "") && writes().length === 0, r.out);
  r = await run(["redirect", "example.fr", "--to", "https://www.example.fr", "--replace", ...P]);
  const sentRedir = state.seen.find((s) => s.method === "POST" && /\/webredirs$/.test(s.path))?.body;
  check("... with --replace: Gandi's permanent redirection of the bare domain, in https, written over the old address, read back", r.code === EXIT.OK && JSON.stringify(sentRedir) === JSON.stringify({ host: "example.fr", type: "http301", url: "https://www.example.fr/", protocol: "https", override: true }) && r.json.redirection?.permanent === true && r.json.created === true && r.json.replaced.length === 1 && !set("@", "A"), r.out);
  check("... the domain's SPF and its verification untouched", set("@", "TXT")?.rrset_values.length === 2);
  const sentSoFar = writes().length;
  r = await run(["redirect", "example.fr", "--to", "https://www.example.fr", ...P]);
  check("... asked again: unchanged, nothing sent", r.code === EXIT.OK && r.json?.unchanged === true && writes().length === sentSoFar, r.out);
  state.domains["example.fr"].webredirs["example.fr"] = { host: "example.fr", type: "http302", url: "http://ancien.example.net/", protocol: "http" };
  const beforeElsewhere = writes().length;
  r = await run(["redirect", "example.fr", "--to", "https://www.example.fr", ...P]);
  check("a redirection that goes elsewhere: never replaced without the word (decision of 21/11/2026): refused, naming it, nothing sent", r.code === EXIT.ERROR && r.json?.conflicts?.[0]?.type === "redirection" && r.json.conflicts[0].content === "http://ancien.example.net/" && /SETUP\.md#redirect$/.test(r.json?.procedure ?? "") && writes().length === beforeElsewhere && state.domains["example.fr"].webredirs["example.fr"].type === "http302", r.out);
  r = await run(["redirect", "example.fr", "--to", "https://www.example.fr", "--replace", ...P]);
  check("... with --replace: changed in place (PATCH), made permanent, what it replaced said", r.code === EXIT.OK && state.seen.some((s) => s.method === "PATCH") && state.domains["example.fr"].webredirs["example.fr"].type === "http301" && r.json.created === false && r.json.replacedRedirection?.to === "http://ancien.example.net/", r.out);
  reset();
  r = await run(["redirect", "example.fr", "--to", "https://www.autre-domaine.fr", "--replace", ...P]);
  check("a redirection to another domain: refused before anything is asked of Gandi", r.code === EXIT.ERROR && state.seen.length === 0, r.out);

  // ── providers, procedure ──────────────────────────────────────────────────────────
  r = await run(["providers"]);
  check("providers: Gandi names the item of its token in the vault", r.code === EXIT.OK && (r.json?.providers ?? []).find((p) => p.provider === "gandi")?.item === "GANDI", r.out);
  r = await run(["procedure", "gandi", "keys"]);
  check("the procedure for the token: the organisation, what it reaches and its consequence, the right, the window", r.code === EXIT.OK && /organisation/.test(r.json?.text ?? "") && /added later will need a new token/.test(r.json?.text ?? "") && /technical configurations/.test(r.json?.text ?? "") && /window/.test(r.json?.text ?? ""), r.out);
} finally {
  await new Promise((ok) => server.close(ok));
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exitCode = failures ? 1 : 0;
