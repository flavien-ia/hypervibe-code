#!/usr/bin/env node
// test-registrar-hostinger.mjs - The registrar module for Hostinger (scripts/registrar/providers/
// hostinger/), through the registrar facade: the token read in the module's process and never
// printed, a nameserver list never empty nor longer than Hostinger takes, a change read back, and
// ONE record written in the zone Hostinger serves (decision D3) without touching the others. Against
// a fake Hostinger API on the loopback that answers as its specification says (read on 14/10/2026):
// records in sets of one name and one type, without identifiers; a write that replaces its set
// unless `overwrite` is false (true by default); 401 for a token it does not know; 429 when the
// account's calls run out. No network, no vault.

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
const hostinger = await load("registrar/providers/hostinger/index.mjs");
const TOKEN = "jeton-hostinger-de-recette";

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

// ── The fake Hostinger API ──────────────────────────────────────────────────────
let state;
const reset = (o = {}) => {
  state = {
    portfolio: [{ id: 1, domain: "example.fr", type: "domain", status: "active" }, { id: 2, domain: null, type: "free_domain", status: "requested" }],
    ns: { "example.fr": { ns1: "ns1.dns-parking.com", ns2: "ns2.dns-parking.com" } },
    zone: {
      "example.fr": [
        { name: "@", type: "A", ttl: 14400, records: [{ content: "2.57.91.1", is_disabled: false }] },
        { name: "@", type: "TXT", ttl: 14400, records: [{ content: '"v=spf1 include:_spf.mail.hostinger.com ~all"', is_disabled: false }, { content: '"google-site-verification=abc"', is_disabled: false }] },
        { name: "www", type: "CNAME", ttl: 14400, records: [{ content: "example.fr.", is_disabled: false }] },
      ],
    },
    delayed: false,
    refuse: {},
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
    const path = url.pathname;
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const body = raw ? JSON.parse(raw) : null;
    state.seen.push({ method: req.method, path, body, auth: req.headers.authorization });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { message: "Unauthenticated", correlation_id: "c-1" });
    const refused = state.refuse[`${req.method} ${path}`];
    if (refused) return send(refused.status, refused.body);
    if (req.method === "GET" && path === "/api/domains/v1/portfolio") return send(200, state.portfolio);
    let m = /^\/api\/domains\/v1\/portfolio\/([^/]+)(\/nameservers)?$/.exec(path);
    if (m) {
      const d = decodeURIComponent(m[1]);
      if (!state.ns[d]) return send(404, { message: "Not found", correlation_id: "c-2" });
      if (req.method === "GET" && !m[2]) return send(200, { domain: d, status: "active", name_servers: state.ns[d], is_locked: false });
      if (req.method === "PUT" && m[2]) {
        if (!body?.ns1 || !body?.ns2) return send(422, { message: "The given data was invalid.", errors: { ns2: ["The ns2 field is required."] }, correlation_id: "c-3" });
        if (!state.delayed) state.ns[d] = Object.fromEntries(Object.entries(body).filter(([k]) => /^ns\d$/.test(k)));
        return send(200, { message: "Request accepted" });
      }
    }
    m = /^\/api\/dns\/v1\/zones\/([^/]+)$/.exec(path);
    if (m) {
      const d = decodeURIComponent(m[1]);
      const zone = state.zone[d];
      if (!zone) return send(404, { message: "Not found" });
      if (req.method === "GET") return send(200, zone);
      if (req.method === "PUT") {
        const overwrite = body?.overwrite !== false; // Hostinger's default: true
        for (const e of body?.zone ?? []) {
          const others = zone.filter((s) => s.name === e.name && s.type !== e.type);
          if ((e.type === "CNAME" && others.length) || (e.type !== "CNAME" && zone.some((s) => s.name === e.name && s.type === "CNAME"))) {
            return send(422, { message: "CNAME record conflicts with another record of the same name.", correlation_id: "c-4" });
          }
          const set = zone.find((s) => s.name === e.name && s.type === e.type);
          const fresh = (e.records ?? []).map((r) => ({ content: r.content, is_disabled: false }));
          if (!set) zone.push({ name: e.name, type: e.type, ttl: e.ttl ?? 14400, records: fresh });
          else if (overwrite) set.records = fresh;
          else for (const r of fresh) if (!set.records.some((x) => x.content === r.content)) set.records.push(r);
        }
        return send(200, { message: "Request accepted" });
      }
      if (req.method === "DELETE") {
        for (const f of body?.filters ?? []) state.zone[d] = state.zone[d].filter((s) => !(s.name === f.name && s.type === f.type));
        return send(200, { message: "Request accepted" });
      }
    }
    return send(404, { message: "Not found" });
  });
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const API = `http://127.0.0.1:${server.address().port}`;

function run(args, env = {}, input = null) {
  return new Promise((ok) => {
    const child = spawn(process.execPath, [FACADE, ...args], { env: { ...process.env, HYPERVIBE_HOSTINGER_API: API, HOSTINGER_API_TOKEN: TOKEN, ...env }, windowsHide: true });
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
    if (input !== null) child.stdin.end(input);
    else child.stdin.end();
  });
}
const noKey = (r) => !`${r.out}${r.err}`.includes(TOKEN);
const writes = () => state.seen.filter((s) => s.method !== "GET");
const P = ["--provider", "hostinger"];

try {
  // ── The module ────────────────────────────────────────────────────────────────────
  {
    const p = assertModule(hostinger, MANAGEMENT);
    check("the module conforms to the registrar contract", p.length === 0, p.join("; "));
    check("its domains recognised by Hostinger's IANA identifier (1636), its own nameservers told apart", hostinger.meta.rdap.ianaIds.includes(1636) && hostinger.meta.servesZones.some((re) => re.test("ns1.dns-parking.com")) && !hostinger.meta.servesZones.some((re) => re.test("ana.ns.cloudflare.com")));
    check("its key is the one the vault already holds (item HOSTINGER, field api_token), every call but reads guarded", hostinger.meta.secret.item === "HOSTINGER" && hostinger.meta.secret.field === "api_token" && hostinger.meta.guard.some((g) => g.host === "developers.hostinger.com"));
    let asked = 0;
    hostinger.configure({ credential: () => { asked += 1; return null; }, env: { HYPERVIBE_HOSTINGER_API: "https://evil.example", HOSTINGER_API_TOKEN: "x" } });
    const e = await rejects(hostinger.check());
    check("Hostinger is the real one unless a recette names its loopback, and its token is never the environment's", asked === 1 && e?.code === EXIT.NOT_CONFIGURED);
  }

  // ── check ─────────────────────────────────────────────────────────────────────────
  reset();
  let r = await run(["check", ...P]);
  check("check: the token answers; no read names the account, said null; its domains counted", r.code === EXIT.OK && r.json?.account === null && r.json.domains === 1 && state.seen.every((s) => s.method === "GET"), r.out + r.err);
  check("... no token in what it prints", noKey(r));
  r = await run(["check", ...P], { HOSTINGER_API_TOKEN: "un-autre-jeton" });
  check("a token Hostinger does not know: its words, exit 1, the procedure for a new one", r.code === EXIT.ERROR && /Unauthenticated/.test(r.json?.error ?? "") && /SETUP\.md#keys/.test(r.json?.procedure ?? ""), r.out);
  r = await run(["check", ...P], { HOSTINGER_API_TOKEN: "" });
  check("no token: not set up (7), nothing sent", r.code === EXIT.NOT_CONFIGURED && state.seen.filter((s) => !s.auth?.includes("un-autre")).length === 1, r.out);

  // ── name-servers ──────────────────────────────────────────────────────────────────
  reset();
  r = await run(["name-servers", "example.fr", ...P]);
  check("name-servers: the list Hostinger holds, its own nameservers said, read only", r.code === EXIT.OK && JSON.stringify(r.json?.nameServers) === JSON.stringify(["ns1.dns-parking.com", "ns2.dns-parking.com"]) && r.json.own === true && writes().length === 0, r.out);
  r = await run(["name-servers", "autre.fr", ...P]);
  check("a domain the account does not hold (404, and absent from its list): absent (4)", r.code === EXIT.NOT_FOUND, r.out);
  reset({ refuse: { "GET /api/domains/v1/portfolio/example.fr": { status: 404, body: { message: "Not found" } } } });
  r = await run(["name-servers", "example.fr", ...P]);
  check("a 404 for a domain the account's list holds: an error, never \"absent\" (rule 4)", r.code === EXIT.ERROR, r.out);

  // ── set-name-servers ─────────────────────────────────────────────────────────────
  reset();
  r = await run(["set-name-servers", "example.fr", "ada.ns.cloudflare.com", "bob.ns.cloudflare.com", ...P]);
  const put = state.seen.find((s) => s.method === "PUT");
  check("set-name-servers: ns1 and ns2 sent, then read back, not pending", r.code === EXIT.OK && JSON.stringify(put?.body) === JSON.stringify({ ns1: "ada.ns.cloudflare.com", ns2: "bob.ns.cloudflare.com" }) && r.json?.pending === false && JSON.stringify(r.json.nameServers) === JSON.stringify(["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"]), r.out);
  check("... no token in what it prints", noKey(r));
  reset({ delayed: true });
  r = await run(["set-name-servers", "example.fr", "ada.ns.cloudflare.com", "bob.ns.cloudflare.com", ...P]);
  check("accepted but not applied yet: read back still old, said pending, never done (rule 2)", r.code === EXIT.OK && r.json?.pending === true && JSON.stringify(r.json.nameServers) === JSON.stringify(["ns1.dns-parking.com", "ns2.dns-parking.com"]), r.out);
  reset();
  r = await run(["set-name-servers", "example.fr", "a.ns.example.net", "b.ns.example.net", "c.ns.example.net", "d.ns.example.net", "e.ns.example.net", ...P]);
  check("five nameservers: Hostinger takes four, refused before anything is sent", r.code === EXIT.ERROR && /four/.test(r.json?.error ?? "") && writes().length === 0, r.out);
  reset({ refuse: { "PUT /api/domains/v1/portfolio/example.fr/nameservers": { status: 422, body: { message: "The given data was invalid.", errors: { ns1: ["The ns1 must be a valid hostname."] } } } } });
  r = await run(["set-name-servers", "example.fr", "ada.ns.cloudflare.com", "bob.ns.cloudflare.com", ...P]);
  check("a list Hostinger refuses: its words and the field, the step, exit 1", r.code === EXIT.ERROR && r.json?.step === "update" && /valid hostname/.test(r.json?.error ?? ""), r.out);
  reset({ refuse: { "PUT /api/domains/v1/portfolio/example.fr/nameservers": { status: 429, body: { message: "Too Many Attempts." } } } });
  r = await run(["set-name-servers", "example.fr", "ada.ns.cloudflare.com", "bob.ns.cloudflare.com", ...P]);
  check("the account's calls run out (429): said, with the wait, exit 1", r.code === EXIT.ERROR && /wait a minute/.test(r.json?.error ?? ""), r.out);
  reset({ refuse: { "GET /api/domains/v1/portfolio": { status: 500, body: { message: "[Domains:9999] Request failed." } } } });
  r = await run(["check", ...P]);
  check("Hostinger failing on its side (500): said as its failure, the token never blamed, exit 1 (8l: its domains API, a whole morning)", r.code === EXIT.ERROR && /failed on its side/.test(r.json?.error ?? "") && /Request failed/.test(r.json?.error ?? "") && !/refused|make a new one/.test(r.json?.error ?? "") && !r.json?.procedure, r.out);

  // ── The zone Hostinger serves (D3) ────────────────────────────────────────────────
  reset();
  r = await run(["records", "example.fr", ...P]);
  const recs = r.json?.records ?? [];
  check("records: full names, a TXT as text, an identifier made of type, name and value", r.code === EXIT.OK && recs.some((x) => x.type === "A" && x.name === "example.fr" && x.id === "A:example.fr:2.57.91.1") && recs.some((x) => x.type === "TXT" && x.content === "v=spf1 include:_spf.mail.hostinger.com ~all") && recs.some((x) => x.type === "CNAME" && x.name === "www.example.fr" && x.content === "example.fr"), r.out);
  reset();
  r = await run(["put-record", "example.fr", ...P], {}, JSON.stringify({ type: "CNAME", name: "app.example.fr", content: "cname.host.test" }));
  const w = state.seen.find((s) => s.method === "PUT");
  check("put-record: a subdomain's CNAME added (overwrite false, a relative name, the target with its final dot), read back", r.code === EXIT.OK && w?.body?.overwrite === false && w.body.zone?.[0]?.name === "app" && w.body.zone[0].records?.[0]?.content === "cname.host.test." && state.zone["example.fr"].some((s) => s.name === "app" && s.type === "CNAME"), r.out);
  check("... the rest of the zone untouched", state.zone["example.fr"].find((s) => s.type === "TXT")?.records.length === 2 && state.zone["example.fr"].some((s) => s.name === "@" && s.type === "A"));
  reset();
  r = await run(["put-record", "example.fr", ...P], {}, JSON.stringify({ type: "A", name: "example.fr", content: "76.76.21.21" }));
  check("an address over another one: refused, naming it, nothing sent", r.code === EXIT.ERROR && /2\.57\.91\.1/.test(r.json?.error ?? "") && writes().length === 0, r.out);
  reset();
  r = await run(["put-record", "example.fr", "--replace", ...P], {}, JSON.stringify({ type: "A", name: "example.fr", content: "76.76.21.21" }));
  const order = writes().map((s) => s.method);
  check("... with --replace: the old set removed by name and type, then the new value written, read back", r.code === EXIT.OK && order.join(",") === "DELETE,PUT" && JSON.stringify(state.seen.find((s) => s.method === "DELETE")?.body) === JSON.stringify({ filters: [{ name: "@", type: "A" }] }) && JSON.stringify(state.zone["example.fr"].find((s) => s.name === "@" && s.type === "A")?.records.map((x) => x.content)) === '["76.76.21.21"]', r.out);
  reset();
  r = await run(["put-record", "example.fr", ...P], {}, JSON.stringify({ type: "TXT", name: "example.fr", content: "v=spf1 include:spf.brevo.com ~all" }));
  check("a second SPF beside the first: refused, naming it, nothing sent", r.code === EXIT.ERROR && /policy/.test(r.json?.error ?? "") && writes().length === 0, r.out);
  reset();
  r = await run(["put-record", "example.fr", ...P], {}, JSON.stringify({ type: "MX", name: "example.fr", content: "mx.example.net", priority: 10 }));
  check("a type this module does not write (MX): not supported (6), by hand, nothing sent", r.code === EXIT.UNSUPPORTED && /SETUP\.md#records/.test(r.json?.procedure ?? "") && writes().length === 0, r.out);
  reset();
  r = await run(["put-record", "example.fr", ...P], {}, JSON.stringify({ type: "A", name: "app.autre.fr", content: "1.2.3.4" }));
  check("a name outside the domain: refused, nothing sent", r.code === EXIT.ERROR && writes().length === 0, r.out);
  reset();
  r = await run(["put-record", "example.fr", ...P], {}, JSON.stringify({ type: "A", name: "example.fr", content: "2.57.91.1" }));
  check("a record already there: unchanged, nothing sent", r.code === EXIT.OK && r.json?.unchanged === true && writes().length === 0, r.out);
  reset();
  state.zone["example.fr"][0].records.push({ content: "9.9.9.9", is_disabled: false });
  r = await run(["put-record", "example.fr", "--replace", ...P], {}, JSON.stringify({ type: "A", name: "example.fr", content: "2.57.91.1" }));
  check("a value already there, its neighbours replaced: the set removed, then the value written back alone, read back", r.code === EXIT.OK && JSON.stringify(state.zone["example.fr"].find((s) => s.name === "@" && s.type === "A")?.records.map((x) => x.content)) === '["2.57.91.1"]', r.out);
  reset();
  r = await run(["delete-record", "example.fr", "TXT:example.fr:google-site-verification=abc", ...P]);
  const del = state.seen.find((s) => s.method === "PUT");
  check("delete-record: the other values of its set written back (overwrite true), the record gone, read back", r.code === EXIT.OK && r.json?.deleted === true && del?.body?.overwrite === true && JSON.stringify(state.zone["example.fr"].find((s) => s.type === "TXT")?.records.map((x) => x.content)) === JSON.stringify(["v=spf1 include:_spf.mail.hostinger.com ~all"]), r.out);
  reset();
  r = await run(["delete-record", "example.fr", "A:example.fr:9.9.9.9", ...P]);
  check("... one that is not there: not deleted, nothing sent", r.code === EXIT.OK && r.json?.deleted === false && writes().length === 0, r.out);

  // ── The bare domain's redirection: refused by Hostinger, proved on 21/11/2026 ──────────
  // Its API answered "[Domains:2047] Domain and redirect url cannot be the same.." for cocoprompt.fr
  // to https://www.cocoprompt.fr: the module drives neither verb, and carries no dead write.
  check("la redirection du domaine nu : non prise en charge, les deux verbes, avec la section de la fiche, et aucun code d'écriture laissé", hostinger.redirection === undefined && hostinger.setRedirection === undefined && /SETUP\.md#redirect$/.test(hostinger.meta.unsupported.redirection ?? "") && /SETUP\.md#redirect$/.test(hostinger.meta.unsupported.setRedirection ?? ""));
  reset();
  r = await run(["redirect", "example.fr", "--to", "https://www.example.fr", "--replace", ...P]);
  check("... la façade répond « non pris en charge » (6), avec la section, et rien n'est demandé à Hostinger", r.code === EXIT.UNSUPPORTED && /hostinger\/SETUP\.md#redirect$/.test(r.json?.procedure ?? "") && state.seen.length === 0, r.out);
  r = await run(["procedure", "hostinger", "redirect"]);
  check("... et la section dit le refus prouvé (code 2047, date, domaine d'essai), ce que voit la personne (le site sur www, le domaine nu sans réponse) et le geste à la main, refusé lui aussi sur un compte le 30/11/2026", r.code === EXIT.OK && /Domains:2047/.test(r.json?.text ?? "") && /21\/11\/2026/.test(r.json?.text ?? "") && /cocoprompt\.fr/.test(r.json?.text ?? "") && /does not answer for now/.test(r.json?.text ?? "") && /Redirects/.test(r.json?.text ?? "") && /refused on an account/.test(r.json?.text ?? "") && /30\/11\/2026/.test(r.json?.text ?? "") && !/to read again on an account/.test(r.json?.text ?? ""), r.out);

  // ── providers, procedure ──────────────────────────────────────────────────────────
  r = await run(["providers"]);
  check("providers: Hostinger names the item of its token in the vault", r.code === EXIT.OK && (r.json?.providers ?? []).find((p) => p.provider === "hostinger")?.item === "HOSTINGER", r.out);
  r = await run(["procedure", "hostinger", "keys"]);
  check("the procedure for the token: its page, an expiry, ending with the window, never the conversation", r.code === EXIT.OK && /hpanel\.hostinger\.com\/api/.test(r.json?.text ?? "") && /expiry/.test(r.json?.text ?? "") && /window/.test(r.json?.text ?? "") && /--name HOSTINGER/.test(r.json?.text ?? ""), r.out);
} finally {
  await new Promise((ok) => server.close(ok));
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exitCode = failures ? 1 : 0;
