#!/usr/bin/env node
// test-registrar-lws.mjs - The registrar module for LWS (scripts/registrar/providers/lws/), through
// the registrar facade: the identifier and the key read in the module's process and never printed,
// success read in LWS's envelope (never the HTTP status), a refusal that may be the key or the
// address said as both, a nameserver change processed in the background said pending, and ONE
// record written in the zone LWS serves (decision D3) without touching the others. Against a fake
// LWS API on the loopback that answers as its specification (09/09/2026) and its live answers on
// 14/10/2026 do: {code, info, data} envelopes, a 401 labelled text/html, 314 for a domain the
// account does not hold, no identifier back for a record written, seven TTLs. No network, no vault.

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
const lws = await load("registrar/providers/lws/index.mjs");
const LOGIN = "123456";
const KEY = "cle-api-lws-de-recette";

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

// ── The fake LWS API ────────────────────────────────────────────────────────────
const TTLS = [900, 1800, 3600, 7200, 21600, 43200, 86400];
let state;
let n = 500;
const reset = (o = {}) => {
  state = {
    domains: {
      "example.fr": {
        ns: { dns1: "ns1.lwsdns.com", dns2: "ns2.lwsdns.com", dns3: "ns3.lwsdns.com", dns4: "ns4.lwsdns.com" },
        zone: [
          { id: 11, type: "A", name: "@", value: "185.98.131.1", ttl: 3600 },
          { id: 12, type: "TXT", name: "@", value: '"v=spf1 include:_spf.lws.fr ~all"', ttl: 3600 },
          { id: 13, type: "CNAME", name: "www", value: "example.fr.", ttl: 3600 },
        ],
      },
    },
    immediate: false,
    busy: false,
    seen: [],
    ...o,
  };
};
reset();
const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const path = new URL(req.url, "http://x").pathname.replace(/^\/v1/, "");
    const body = raw ? JSON.parse(raw) : null;
    state.seen.push({ method: req.method, path, body, login: req.headers["x-auth-login"], pass: req.headers["x-auth-pass"] });
    const send = (status, payload, type = "application/json") => {
      res.writeHead(status, { "content-type": type });
      res.end(JSON.stringify(payload));
    };
    if (req.headers["x-auth-login"] !== LOGIN || req.headers["x-auth-pass"] !== KEY) {
      return send(401, { code: 401, info: "Unauthorized access to the API. Please specify X-Auth-Pass and X-Auth-Login to proceed." }, "text/html");
    }
    if (state.busy) return send(429, { code: 429, info: "Rate limit exceeded. Please try again later." });
    if (req.method === "GET" && path === "/contact/0/credit") return send(200, { code: 200, info: "Remaining credits fetched", data: 4200.5 });
    const m = /^\/domain\/([^/]+)(\/dns|\/zdns)?$/.exec(path);
    if (!m) return send(405, { code: 405, info: "Request Not Allowed", data: [] });
    const d = state.domains[decodeURIComponent(m[1])];
    if (!d) return send(200, { code: 314, info: "Provided domain has not been found on your account. You must own this domain to manage it." });
    if (!m[2] && req.method === "GET") return send(200, { code: 200, info: "Fetched domain", data: { domain: m[1], ...d.ns, owner: "Jo", redemption: "0", clientHold: "0" } });
    if (m[2] === "/dns" && req.method === "PUT") {
      const four = ["ns1", "ns2", "ns3", "ns4"];
      if (!four.every((k) => typeof body?.[k] === "string" && body[k])) return send(400, { code: 400, info: "At least 2 nameservers are required", data: ["ns3 is missing"] });
      if (state.immediate) {
        const unique = [...new Set(four.map((k) => body[k]))];
        d.ns = { dns1: unique[0] ?? "", dns2: unique[1] ?? "", dns3: unique[2] ?? "", dns4: unique[3] ?? "" };
      }
      return send(200, { code: 200, info: "Your request to change the DNS of the domain is currently pending. If no changes are made after a few minutes, please make sure the nameservers are valid.", data: "pending" });
    }
    if (m[2] === "/zdns" && req.method === "GET") return send(200, { code: 200, info: "Fetched DNS zone", data: d.zone });
    if (m[2] === "/zdns" && req.method === "POST") {
      // A soft failure: HTTP 200, code 201 in the body.
      if (state.softFail) return send(200, { code: 201, info: "Could not add the line in the DNS Zone" });
      if (!TTLS.includes(body?.ttl)) return send(200, { code: 201, info: "Could not add the line: invalid TTL" });
      d.zone.push({ id: (n += 1), type: body.type, name: body.name, value: body.value, ttl: body.ttl });
      return send(200, { code: 200, info: "Added a new line in the DNS Zone", data: null });
    }
    if (m[2] === "/zdns" && req.method === "DELETE") {
      const before = d.zone.length;
      d.zone = d.zone.filter((x) => x.id !== body?.id);
      return d.zone.length < before ? send(200, { code: 200, info: "Success: Removed record in the DNS Zone" }) : send(200, { code: 201, info: "Record does not exist or has already been deleted" });
    }
    return send(405, { code: 405, info: "Request Not Allowed", data: [] });
  });
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const API = `http://127.0.0.1:${server.address().port}`;

function run(args, env = {}, input = null) {
  return new Promise((ok) => {
    const child = spawn(process.execPath, [FACADE, ...args], { env: { ...process.env, HYPERVIBE_LWS_API: API, LWS_LOGIN: LOGIN, LWS_API_KEY: KEY, ...env }, windowsHide: true });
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
const noKey = (r) => !`${r.out}${r.err}`.includes(KEY);
const writes = () => state.seen.filter((s) => s.method !== "GET");
const P = ["--provider", "lws"];

try {
  // ── The module ────────────────────────────────────────────────────────────────────
  {
    const p = assertModule(lws, MANAGEMENT);
    check("the module conforms to the registrar contract", p.length === 0, p.join("; "));
    check("its domains recognised by LWS's IANA identifier (1630) or its names, its own nameservers told apart", lws.meta.rdap.ianaIds.includes(1630) && lws.meta.rdap.names.some((re) => re.test("SAS Ligne Web Services - LWS")) && lws.meta.rdap.names.some((re) => re.test("LWS")) && lws.meta.servesZones.some((re) => re.test("ns1.lwsdns.com")) && !lws.meta.servesZones.some((re) => re.test("ana.ns.cloudflare.com")));
    check("its keys are those the vault already holds (item LWS, fields login and api_key); the transfer code's GET guarded too", lws.meta.secret.item === "LWS" && lws.meta.secret.fields.login === "login" && lws.meta.secret.fields.key === "api_key" && lws.meta.guard.some((g) => g.host === "api.lws.net" && /authcode/.test(g.change)));
    let asked = 0;
    lws.configure({ credential: () => { asked += 1; return null; }, env: { HYPERVIBE_LWS_API: "https://evil.example", LWS_LOGIN: "1", LWS_API_KEY: "x" } });
    const e = await rejects(lws.check());
    check("LWS is the real one unless a recette names its loopback, and its keys are never the environment's", asked === 1 && e?.code === EXIT.NOT_CONFIGURED);
  }

  // ── check ─────────────────────────────────────────────────────────────────────────
  reset();
  let r = await run(["check", ...P]);
  check("check: the keys answer, the account is its LWS identifier", r.code === EXIT.OK && r.json?.account === LOGIN && noKey(r), r.out + r.err);
  reset();
  r = await run(["check", ...P], { LWS_LOGIN: "LWS-123456" });
  check("an identifier copied with its LWS- prefix: sent as its digits", r.code === EXIT.OK && state.seen[0]?.login === LOGIN, r.out);
  r = await run(["check", ...P], { LWS_API_KEY: "une-autre-cle" });
  // The address first (final review, 20/10/2026): a key just made answers from no address until one is
  // allowed; the procedure sent to the key alone, and the person made a new key for nothing.
  check("a refusal (401, labelled text/html): read anyway, said as the address OR the key, exit 1, the procedure of this machine's address", r.code === EXIT.ERROR && /address/.test(r.json?.error ?? "") && /SETUP\.md#address$/.test(r.json?.procedure ?? "") && noKey(r), r.out);

  // ── name-servers ──────────────────────────────────────────────────────────────────
  reset();
  r = await run(["name-servers", "example.fr", ...P]);
  check("name-servers: LWS's four fields read, its own nameservers said, nothing changed", r.code === EXIT.OK && r.json?.nameServers?.length === 4 && r.json.own === true && writes().length === 0, r.out);
  r = await run(["name-servers", "autre.fr", ...P]);
  check("a domain the account does not hold (code 314 in an HTTP 200): absent (4)", r.code === EXIT.NOT_FOUND, r.out);

  // ── set-name-servers ─────────────────────────────────────────────────────────────
  reset();
  r = await run(["set-name-servers", "example.fr", "ada.ns.cloudflare.com", "bob.ns.cloudflare.com", ...P]);
  const put = state.seen.find((s) => s.method === "PUT");
  check("set-name-servers: the four fields filled, the two servers repeated (LWS drops duplicates)", r.code === EXIT.OK && JSON.stringify(put?.body) === JSON.stringify({ ns1: "ada.ns.cloudflare.com", ns2: "bob.ns.cloudflare.com", ns3: "ada.ns.cloudflare.com", ns4: "bob.ns.cloudflare.com" }), r.out);
  check("... processed in the background: the old list read back, said pending, never done (rule 2)", r.json?.pending === true && r.json.nameServers?.includes("ns1.lwsdns.com"), r.out);
  reset({ immediate: true });
  r = await run(["set-name-servers", "example.fr", "ada.ns.cloudflare.com", "bob.ns.cloudflare.com", ...P]);
  check("... applied: read back, not pending", r.code === EXIT.OK && r.json?.pending === false && JSON.stringify(r.json.nameServers) === JSON.stringify(["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"]), r.out);
  reset();
  r = await run(["set-name-servers", "example.fr", "a.ns.example.net", "b.ns.example.net", "c.ns.example.net", "d.ns.example.net", "e.ns.example.net", ...P]);
  check("five nameservers: LWS takes four, refused before anything is sent", r.code === EXIT.ERROR && /four/.test(r.json?.error ?? "") && writes().length === 0, r.out);
  reset({ busy: true });
  r = await run(["set-name-servers", "example.fr", "ada.ns.cloudflare.com", "bob.ns.cloudflare.com", ...P]);
  check("LWS limits the calls (429): said, with the wait, exit 1", r.code === EXIT.ERROR && /wait/.test(r.json?.error ?? ""), r.out);

  // ── The zone LWS serves (D3) ──────────────────────────────────────────────────────
  reset();
  r = await run(["records", "example.fr", ...P]);
  const recs = r.json?.records ?? [];
  check("records: full names, a TXT as text, LWS's identifiers", r.code === EXIT.OK && recs.some((x) => x.id === "11" && x.name === "example.fr" && x.type === "A") && recs.some((x) => x.type === "TXT" && x.content === "v=spf1 include:_spf.lws.fr ~all") && recs.some((x) => x.type === "CNAME" && x.name === "www.example.fr" && x.content === "example.fr"), r.out);
  reset();
  r = await run(["put-record", "example.fr", ...P], {}, JSON.stringify({ type: "CNAME", name: "app.example.fr", content: "cname.host.test", ttl: 300 }));
  const post = state.seen.find((s) => s.method === "POST");
  check("put-record: a subdomain's CNAME added under its relative name, a TTL LWS takes (300 raised to 900)", r.code === EXIT.OK && post?.body?.name === "app" && post.body.value === "cname.host.test" && post.body.ttl === 900, r.out);
  check("... no identifier back from LWS: found again in the zone, the rest untouched", /^\d+$/.test(r.json?.written?.id ?? "") && state.domains["example.fr"].zone.length === 4);
  reset();
  r = await run(["put-record", "example.fr", ...P], {}, JSON.stringify({ type: "A", name: "example.fr", content: "76.76.21.21" }));
  check("an address over another one: refused, naming it, nothing sent", r.code === EXIT.ERROR && /185\.98\.131\.1/.test(r.json?.error ?? "") && writes().length === 0, r.out);
  reset();
  r = await run(["put-record", "example.fr", "--replace", ...P], {}, JSON.stringify({ type: "A", name: "example.fr", content: "76.76.21.21" }));
  const order = writes().map((s) => s.method).join(",");
  check("... with --replace: the old one removed by its identifier, then the new one added, read back", r.code === EXIT.OK && order === "DELETE,POST" && JSON.stringify(state.seen.find((s) => s.method === "DELETE")?.body) === '{"id":11}' && state.domains["example.fr"].zone.filter((x) => x.type === "A").map((x) => x.value).join() === "76.76.21.21", r.out);
  reset();
  r = await run(["put-record", "example.fr", ...P], {}, JSON.stringify({ type: "TXT", name: "example.fr", content: "v=spf1 include:spf.brevo.com ~all" }));
  check("a second SPF beside the first: refused, nothing sent", r.code === EXIT.ERROR && /policy/.test(r.json?.error ?? "") && writes().length === 0, r.out);
  reset();
  r = await run(["put-record", "example.fr", ...P], {}, JSON.stringify({ type: "MX", name: "example.fr", content: "mx.example.net", priority: 10 }));
  check("a type this module does not write (MX): not supported (6), by hand, nothing sent", r.code === EXIT.UNSUPPORTED && /SETUP\.md#records/.test(r.json?.procedure ?? "") && writes().length === 0, r.out);
  reset({ softFail: true });
  r = await run(["put-record", "example.fr", ...P], {}, JSON.stringify({ type: "A", name: "app.example.fr", content: "1.2.3.4" }));
  check("a soft failure (code 201 in an HTTP 200): a refusal in LWS's words, never \"written\"", r.code === EXIT.ERROR && /Could not add/.test(r.json?.error ?? ""), r.out);
  reset();
  r = await run(["delete-record", "example.fr", "13", ...P]);
  check("delete-record: by LWS's identifier, read back gone, the others kept", r.code === EXIT.OK && r.json?.deleted === true && state.domains["example.fr"].zone.length === 2, r.out);
  reset();
  r = await run(["delete-record", "example.fr", "999", ...P]);
  check("... one that is not there (LWS's code 201): not deleted, no error", r.code === EXIT.OK && r.json?.deleted === false, r.out);
  reset();
  r = await run(["delete-record", "example.fr", "A:example.fr:1.2.3.4", ...P]);
  check("... an identifier that is not LWS's: refused, nothing sent", r.code === EXIT.ERROR && writes().length === 0, r.out);

  // ── providers, procedure ──────────────────────────────────────────────────────────
  r = await run(["providers"]);
  check("providers: LWS names the item of its keys in the vault", r.code === EXIT.OK && (r.json?.providers ?? []).find((p) => p.provider === "lws")?.item === "LWS", r.out);
  r = await run(["procedure", "lws", "address"]);
  check("the procedure for this machine's address: read in IPv4, added on the Api LWS page", r.code === EXIT.OK && /ipify/.test(r.json?.text ?? "") && /Add an IP address/.test(r.json?.text ?? ""), r.out);
  r = await run(["procedure", "lws", "keys"]);
  check("the procedure for the key: ending with the window, never the conversation", r.code === EXIT.OK && /window/.test(r.json?.text ?? "") && /--name LWS/.test(r.json?.text ?? ""), r.out);
} finally {
  await new Promise((ok) => server.close(ok));
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exitCode = failures ? 1 : 0;
