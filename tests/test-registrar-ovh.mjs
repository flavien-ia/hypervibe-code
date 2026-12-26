#!/usr/bin/env node
// test-registrar-ovh.mjs - The registrar module for OVH (scripts/registrar/providers/ovh/), through
// the registrar facade, as /add-domain's OVH step runs it (the corrective 3.4.11): every call
// signed in the module's own process, the keys never on a command line nor in the output, a
// nameserver list never empty, a change read back. Against a fake OVH API on the loopback, which
// checks every signature as OVH does: no network, no vault.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const FACADE = join(SCRIPTS, "registrar", "registrar.mjs");
const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { EXIT, assertModule } = await load("stack/contract.mjs");
const { MANAGEMENT } = await load("registrar/contract.mjs");
const ovh = await load("registrar/providers/ovh/index.mjs");
const KEYS = { app: "ak-de-recette", secret: "as-de-recette", consumer: "ck-de-recette" };
const TIME = "1791960000";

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

// ── The fake OVH API ───────────────────────────────────────────────────────────
let state;
const reset = (o = {}) => {
  state = { hosts: ["dns100.ovh.net", "ns100.ovh.net"], external: false, seen: [], refuse: {}, badSignatures: 0, records: new Map(), redirections: new Map(), refreshed: 0, nextId: 5003, ...o };
};
/** A zone as OVH hands it to a new customer: its parking page on the bare domain, its mail, and an
 *  SPF filed under OVH's own type. */
const zoneOf = (extra = []) => new Map([
  ["5001", { fieldType: "A", subDomain: "", target: "213.186.33.5", ttl: 0 }],
  ["5002", { fieldType: "MX", subDomain: "", target: "1 mx1.mail.ovh.net.", ttl: 0 }],
  ["5003", { fieldType: "SPF", subDomain: "", target: '"v=spf1 include:mx.ovh.com ~all"', ttl: 0 }],
  ...extra,
]);
const writes = () => state.seen.filter((s) => s.method !== "GET");
reset();
let API = "";
const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(body === undefined ? "" : JSON.stringify(body));
    };
    const path = req.url.replace(/^\/1\.0/, "");
    if (path === "/auth/time") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(TIME);
    }
    const url = `${API}/1.0${path}`;
    // OVH's rule, written here on its own: checking against the module's signature() would accept
    // whatever the module leaves out, since the fake would leave it out too.
    const expected = `$1$${createHash("sha1").update(`${KEYS.secret}+${KEYS.consumer}+${req.method}+${url}+${raw}+${req.headers["x-ovh-timestamp"]}`).digest("hex")}`;
    state.seen.push({ method: req.method, path, body: raw, headers: req.headers });
    // Signed with OVH's keys and at OVH's own time (/auth/time), never the machine's.
    if (req.headers["x-ovh-application"] !== KEYS.app || req.headers["x-ovh-consumer"] !== KEYS.consumer || req.headers["x-ovh-timestamp"] !== TIME || req.headers["x-ovh-signature"] !== expected) {
      state.badSignatures += 1;
      return send(400, { message: "Invalid signature", httpCode: "400 Bad Request", errorCode: "INVALID_SIGNATURE" });
    }
    const refused = state.refuse[`${req.method} ${path}`];
    if (refused) return send(refused.status, { message: refused.message });
    if (req.method === "GET" && path === "/me") return send(200, { nichandle: "aa12345-ovh" });
    // The zone OVH serves itself (20/11/2026): records and redirections by their identifier, a
    // change applied by a refresh, as OVH's public schema describes them.
    const z = /^\/domain\/zone\/example\.fr\/(record|redirection|refresh)(?:\/(\d+))?(\?.*)?$/.exec(path);
    if (z) {
      const [, what, id, query] = z;
      if (what === "refresh" && req.method === "POST") {
        state.refreshed += 1;
        return send(200, null);
      }
      const table = what === "record" ? state.records : state.redirections;
      if (req.method === "GET" && !id) {
        const sub = new URLSearchParams((query ?? "").slice(1)).get("subDomain");
        return send(200, [...table.entries()].filter(([, r]) => sub === null || (r.subDomain ?? "") === sub).map(([k]) => Number(k)));
      }
      if (req.method === "POST" && !id) {
        const body = JSON.parse(raw);
        // OVH refuses a CNAME beside another record of the same name.
        if (what === "record" && [...table.values()].some((r) => (r.subDomain ?? "") === (body.subDomain ?? "") && (r.fieldType === "CNAME" || body.fieldType === "CNAME") && r.fieldType !== body.fieldType)) return send(409, { message: "A CNAME cannot coexist with another record of the same name" });
        state.nextId += 1;
        table.set(String(state.nextId), { ...body });
        return send(200, { id: state.nextId, zone: "example.fr", ...body });
      }
      if (!table.has(id)) return send(404, { message: "This service does not exist" });
      if (req.method === "GET") return send(200, { id: Number(id), zone: "example.fr", ...table.get(id) });
      if (req.method === "DELETE") {
        table.delete(id);
        return send(200, null);
      }
      if (req.method === "PUT") {
        table.set(id, { ...table.get(id), ...JSON.parse(raw) });
        return send(200, null);
      }
      return send(405, { message: "Method not allowed" });
    }
    const m = /^\/domain\/([^/]+)(\/.*)?$/.exec(path);
    if (!m || m[1] !== "example.fr") return send(404, { message: "This service does not exist" });
    const rest = m[2] ?? "";
    if (req.method === "GET" && rest === "") return send(200, { domain: "example.fr", nameServerType: state.external ? "external" : "hosted" });
    if (req.method === "PUT" && rest === "") {
      state.external = JSON.parse(raw).nameServerType === "external";
      return send(200, null);
    }
    if (req.method === "POST" && rest === "/nameServers/update") {
      if (!state.external) return send(403, { message: "The domain uses OVH's own nameservers" });
      // OVH applies the change in a task of its own: until then, the list read back is the old one.
      if (!state.delayed) state.hosts = JSON.parse(raw).nameServers.map((x) => x.host);
      return send(200, { id: 4242, status: "todo", function: "DomainDnsUpdate" });
    }
    if (req.method === "GET" && rest === "/nameServer") return send(200, state.hosts.map((_, i) => i + 1));
    const one = /^\/nameServer\/(\d+)$/.exec(rest);
    if (req.method === "GET" && one) return send(200, { id: Number(one[1]), host: state.hosts[Number(one[1]) - 1], isUsed: true });
    return send(404, { message: "Not found" });
  });
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
API = `http://127.0.0.1:${server.address().port}`;

/** The facade as the skill runs it, with the fake API and the recette's keys. */
function run(args, env = {}) {
  return new Promise((ok) => {
    const child = spawn(process.execPath, [FACADE, ...args], {
      env: { ...process.env, HYPERVIBE_OVH_API: API, OVH_APP_KEY: KEYS.app, OVH_APP_SECRET: KEYS.secret, OVH_CONSUMER_KEY: KEYS.consumer, ...env },
      windowsHide: true,
    });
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
  });
}
const noKey = (r) => ![KEYS.app, KEYS.secret, KEYS.consumer].some((k) => `${r.out}${r.err}`.includes(k));

try {
  // ── The module ────────────────────────────────────────────────────────────────────
  {
    const p = assertModule(ovh, MANAGEMENT);
    check("the module conforms to the registrar contract", p.length === 0, p.join("; "));
    check("its domains are recognised by OVH's IANA identifier (433), its own nameservers told apart", ovh.meta.rdap.ianaIds.includes(433) && ovh.meta.servesZones.some((re) => re.test("dns100.ovh.net")) && !ovh.meta.servesZones.some((re) => re.test("ana.ns.cloudflare.com")));
    check("OVH Europe only, said (decision of 14/10/2026)", JSON.stringify(ovh.meta.regions) === '["eu"]');
    check("the signature is OVH's: $1$ and sha1 of secret+consumer+method+url+body+time", ovh.signature({ secret: "s", consumer: "c" }, "POST", "https://x/1.0/domain/d/nameServers/update", '{"a":1}', "1") === `$1$${createHash("sha1").update('s+c+POST+https://x/1.0/domain/d/nameServers/update+{"a":1}+1').digest("hex")}`);
    // Against OVH itself, the keys of the environment are ignored: the facade's (the vault's) alone.
    let asked = 0;
    ovh.configure({ credential: () => { asked += 1; return null; }, env: { HYPERVIBE_OVH_API: "https://evil.example", OVH_APP_KEY: "a", OVH_APP_SECRET: "b", OVH_CONSUMER_KEY: "c" } });
    const e = await rejects(ovh.check());
    check("OVH is the real one unless a recette names its loopback, and its keys are never the environment's", asked === 1 && e?.code === EXIT.NOT_CONFIGURED);
  }

  // ── check ─────────────────────────────────────────────────────────────────────────
  reset();
  let r = await run(["check", "--provider", "ovh"]);
  check("check: the keys answer, the account is named", r.code === EXIT.OK && r.json?.ok === true && r.json.account === "aa12345-ovh" && state.badSignatures === 0, r.out + r.err);
  check("... no key in what it prints", noKey(r));
  r = await run(["check", "--provider", "ovh"], { OVH_APP_SECRET: "un-autre-secret" });
  check("a wrong secret: OVH's refusal said (its signature check), exit 1", r.code === EXIT.ERROR && r.json?.ok === false && /Invalid signature/.test(r.json.error ?? ""), r.out);
  check("... and still no key printed", noKey(r));

  // ── set-name-servers ─────────────────────────────────────────────────────────────
  reset();
  r = await run(["set-name-servers", "example.fr", "ada.ns.cloudflare.com", "bob.ns.cloudflare.com", "--provider", "ovh"]);
  const put = state.seen.find((s) => s.method === "PUT");
  const post = state.seen.find((s) => s.method === "POST");
  check("set-name-servers: the domain switched to external, then the list sent", r.code === EXIT.OK && JSON.parse(put?.body ?? "{}").nameServerType === "external" && JSON.stringify(JSON.parse(post?.body ?? "{}")) === JSON.stringify({ nameServers: [{ host: "ada.ns.cloudflare.com" }, { host: "bob.ns.cloudflare.com" }] }), r.out + r.err);
  check("... every call signed as OVH checks it", state.badSignatures === 0 && state.seen.every((s) => /^\$1\$[0-9a-f]{40}$/.test(s.headers["x-ovh-signature"] ?? "")));
  check("... the switch before the list, never the other way", state.seen.findIndex((s) => s.method === "PUT") < state.seen.findIndex((s) => s.method === "POST"));
  check("... OVH's task and the list read back are said", r.json?.task?.id === 4242 && r.json.task.status === "todo" && JSON.stringify(r.json.nameServers) === JSON.stringify(["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"]) && r.json.pending === false, r.out);
  check("... no key in what it prints", noKey(r));

  reset({ delayed: true });
  r = await run(["set-name-servers", "example.fr", "ada.ns.cloudflare.com", "bob.ns.cloudflare.com", "--provider", "ovh"]);
  check("a change OVH applies later: sent, read back still old, said pending, never done (rule 2)", r.code === EXIT.OK && r.json?.pending === true && JSON.stringify(r.json.nameServers) === JSON.stringify(["dns100.ovh.net", "ns100.ovh.net"]), r.out);

  reset({ refuse: { "PUT /domain/example.fr": { status: 403, message: "This call has not been granted" } } });
  r = await run(["set-name-servers", "example.fr", "ada.ns.cloudflare.com", "bob.ns.cloudflare.com", "--provider", "ovh"]);
  check("a switch OVH refuses (keys without the right): its words, the step, exit 1, the procedure for new keys, and the list never sent", r.code === EXIT.ERROR && r.json?.step === "external" && /not been granted/.test(r.json.error ?? "") && /SETUP\.md#keys/.test(r.json.procedure ?? "") && !state.seen.some((s) => s.method === "POST"), r.out);

  reset({ refuse: { "POST /domain/example.fr/nameServers/update": { status: 400, message: "Invalid nameserver" } } });
  r = await run(["set-name-servers", "example.fr", "ada.ns.cloudflare.com", "bob.ns.cloudflare.com", "--provider", "ovh"]);
  check("a list OVH refuses: said with the step, exit 1", r.code === EXIT.ERROR && r.json?.step === "update" && /Invalid nameserver/.test(r.json.error ?? ""), r.out);

  // ── What is never sent ────────────────────────────────────────────────────────────
  for (const [label, args] of [
    ["one nameserver only", ["set-name-servers", "example.fr", "ada.ns.cloudflare.com", "--provider", "ovh"]],
    ["an empty nameserver (a variable left empty)", ["set-name-servers", "example.fr", "", "bob.ns.cloudflare.com", "--provider", "ovh"]],
    ["no nameserver at all", ["set-name-servers", "example.fr", "--provider", "ovh"]],
    ["a domain given with www and its scheme", ["set-name-servers", "https://www.example.fr", "ada.ns.cloudflare.com", "bob.ns.cloudflare.com", "--provider", "ovh"]],
    ["a domain in capitals", ["name-servers", "Example.FR", "--provider", "ovh"]],
    ["a verb it does not know", ["delete", "example.fr", "--provider", "ovh"]],
  ]) {
    reset();
    r = await run(args);
    check(`${label}: exit 1, nothing sent to OVH`, r.code === EXIT.ERROR && r.json?.ok === false && state.seen.length === 0, r.out);
  }

  // ── name-servers ──────────────────────────────────────────────────────────────────
  reset();
  r = await run(["name-servers", "example.fr", "--provider", "ovh"]);
  check("name-servers: the list OVH holds now, its own nameservers said, read only", r.code === EXIT.OK && JSON.stringify(r.json?.nameServers) === JSON.stringify(["dns100.ovh.net", "ns100.ovh.net"]) && r.json.own === true && state.seen.every((s) => s.method === "GET"), r.out);
  reset({ refuse: { "GET /domain/example.fr/nameServer/2": { status: 500, message: "Internal server error" } } });
  r = await run(["name-servers", "example.fr", "--provider", "ovh"]);
  check("one nameserver OVH could not read: exit 1, never a shorter list", r.code === EXIT.ERROR && r.json?.ok === false && !Array.isArray(r.json?.nameServers), r.out);

  // ── The zone OVH serves itself (decision of 20/11/2026) ───────────────────────────
  /** A record on the facade's standard input, as a skill writes it. */
  const TMP = mkdtempSync(join(tmpdir(), "hv-ovh-"));
  const putRecord = (record, args = []) => new Promise((ok) => {
    const child = spawn(process.execPath, [FACADE, "put-record", "example.fr", "--provider", "ovh", "--project-dir", TMP, ...args], { env: { ...process.env, HYPERVIBE_OVH_API: API, OVH_APP_KEY: KEYS.app, OVH_APP_SECRET: KEYS.secret, OVH_CONSUMER_KEY: KEYS.consumer }, windowsHide: true });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("close", (code) => {
      let json = null;
      try {
        json = JSON.parse(out.trim().split("\n").pop());
      } catch {}
      ok({ code, out, err: "", json });
    });
    child.stdin.end(JSON.stringify(record));
  });
  reset({ records: zoneOf() });
  r = await run(["records", "example.fr", "--provider", "ovh"]);
  const spf = r.json?.records?.find((x) => /spf1/.test(x.content));
  check("records: every record read by its identifier, a TXT without its quotes, and OVH's own SPF type read as a TXT", r.code === EXIT.OK && r.json.records.length === 3 && spf?.type === "TXT" && spf.content === "v=spf1 include:mx.ovh.com ~all" && spf.name === "example.fr" && spf.id === "5003" && writes().length === 0, r.out);

  reset({ records: zoneOf() });
  r = await putRecord({ type: "CNAME", name: "www.example.fr", content: "site-abc.functions.fnc.fr-par.scw.cloud" });
  const sentRecord = JSON.parse(state.seen.find((s) => s.method === "POST" && /\/record$/.test(s.path))?.body ?? "{}");
  check("put-record: the www name written as OVH takes it (its subdomain, its target with a final dot), then the zone refreshed", r.code === EXIT.OK && JSON.stringify(sentRecord) === JSON.stringify({ fieldType: "CNAME", subDomain: "www", target: "site-abc.functions.fnc.fr-par.scw.cloud.", ttl: 3600 }) && state.refreshed === 1 && state.seen.findIndex((s) => /\/refresh$/.test(s.path)) > state.seen.findIndex((s) => s.method === "POST" && /\/record$/.test(s.path)), r.out);
  check("... read back, with its identifier, nothing else touched, and no key printed", r.json?.written?.id === "5004" && r.json.written.name === "www.example.fr" && r.json.replaced.length === 0 && state.records.size === 4 && noKey(r), r.out);
  const before = state.seen.length;
  r = await putRecord({ type: "CNAME", name: "www.example.fr", content: "site-abc.functions.fnc.fr-par.scw.cloud" });
  check("... written again: unchanged, nothing sent, nothing refreshed", r.code === EXIT.OK && r.json?.unchanged === true && r.json.written.id === "5004" && state.seen.slice(before).every((s) => s.method === "GET") && state.refreshed === 1, r.out);

  r = await putRecord({ type: "TXT", name: "brevo1._domainkey.example.fr", content: "k=rsa; p=MIGfMA0GCSq" });
  const sentTxt = JSON.parse(state.seen.filter((s) => s.method === "POST" && /\/record$/.test(s.path)).pop()?.body ?? "{}");
  check("a TXT (the email service's key): sent between quotes under its full subdomain, read back without them", r.code === EXIT.OK && sentTxt.fieldType === "TXT" && sentTxt.subDomain === "brevo1._domainkey" && sentTxt.target === '"k=rsa; p=MIGfMA0GCSq"' && r.json.written.content === "k=rsa; p=MIGfMA0GCSq", r.out);

  reset({ records: zoneOf() });
  r = await putRecord({ type: "TXT", name: "example.fr", content: "v=spf1 include:spf.brevo.com ~all" });
  check("a second SPF beside the one OVH filed under its own type: refused, naming the first, nothing sent (rule 6)", r.code === EXIT.ERROR && /already holds a policy/.test(r.json?.error ?? "") && /mx\.ovh\.com/.test(r.json.error) && writes().length === 0, r.out);

  reset({ records: zoneOf([["5010", { fieldType: "A", subDomain: "www", target: "213.186.33.5", ttl: 0 }]]) });
  r = await putRecord({ type: "CNAME", name: "www.example.fr", content: "site-abc.functions.fnc.fr-par.scw.cloud" });
  check("an address already answers the name: refused, naming it, nothing sent", r.code === EXIT.ERROR && r.json?.conflicts?.[0]?.content === "213.186.33.5" && writes().length === 0, r.out);
  r = await putRecord({ type: "CNAME", name: "www.example.fr", content: "site-abc.functions.fnc.fr-par.scw.cloud" }, ["--replace"]);
  check("... with --replace: the old address removed FIRST (OVH refuses a CNAME beside it), then the record, then one refresh", r.code === EXIT.OK && r.json.replaced.length === 1 && !state.records.has("5010") && writes().map((s) => `${s.method} ${s.path.replace(/^.*\/zone\/example\.fr/, "")}`).join(" | ") === "DELETE /record/5010 | POST /record | POST /refresh", writes().map((s) => `${s.method} ${s.path}`).join(" | "));
  check("... the domain's mail and its SPF are still there", state.records.has("5002") && state.records.has("5003"));

  reset({ records: zoneOf() });
  r = await putRecord({ type: "MX", name: "example.fr", content: "mx.example.net", priority: 10 });
  check("a type the module does not write (an MX): not supported (6), with the section that says how by hand, nothing sent", r.code === EXIT.UNSUPPORTED && /SETUP\.md#records$/.test(r.json?.procedure ?? "") && writes().length === 0, r.out);
  r = await putRecord({ type: "CNAME", name: "www.autre-domaine.fr", content: "x.example.net" });
  check("a name of another domain: refused, nothing sent", r.code === EXIT.ERROR && /not a name of example\.fr/.test(r.json?.error ?? "") && writes().length === 0, r.out);

  reset({ records: zoneOf() });
  r = await run(["delete-record", "example.fr", "5001", "--provider", "ovh", "--project-dir", TMP]);
  check("delete-record: one record by its identifier, the zone refreshed, read back gone", r.code === EXIT.OK && r.json?.deleted === true && !state.records.has("5001") && state.records.size === 2 && state.refreshed === 1, r.out);
  r = await run(["delete-record", "example.fr", "5001", "--provider", "ovh", "--project-dir", TMP]);
  check("... one already gone: deleted false, nothing sent", r.code === EXIT.OK && r.json?.deleted === false && state.refreshed === 1, r.out);
  reset({ records: zoneOf(), refuse: { "DELETE /domain/zone/example.fr/record/5001": { status: 403, message: "This call has not been granted" } } });
  r = await run(["delete-record", "example.fr", "5001", "--provider", "ovh", "--project-dir", TMP]);
  check("keys made before 20/11/2026 may not remove a record: OVH's refusal, and what to do (new keys, with the page of the procedure)", r.code === EXIT.ERROR && /Keys made before 20\/11\/2026/.test(r.json?.error ?? "") && /SETUP\.md#keys/.test(r.json.procedure ?? "") && state.records.has("5001"), r.out);

  // ── The bare domain sent to its www ───────────────────────────────────────────────
  reset({ records: zoneOf() });
  r = await run(["redirect", "example.fr", "--to", "https://www.example.fr", "--provider", "ovh"]);
  check("redirect: OVH's parking page answers the bare domain: refused, naming it, nothing sent", r.code === EXIT.ERROR && r.json?.conflicts?.[0]?.type === "A" && writes().length === 0, r.out);
  r = await run(["redirect", "example.fr", "--to", "https://www.example.fr", "--provider", "ovh", "--replace"]);
  const sentRedirect = JSON.parse(state.seen.find((s) => s.method === "POST" && /\/redirection$/.test(s.path))?.body ?? "{}");
  check("... with --replace: the parking address removed, a permanent redirection of the bare domain written, the zone refreshed, read back", r.code === EXIT.OK && JSON.stringify(sentRedirect) === JSON.stringify({ subDomain: "", target: "https://www.example.fr/", type: "visiblePermanent" }) && !state.records.has("5001") && state.refreshed === 1 && r.json.redirection?.permanent === true && r.json.created === true && r.json.replaced.length === 1, r.out);
  check("... the domain's mail untouched", state.records.has("5002") && state.records.has("5003"));
  const sentBefore = writes().length;
  r = await run(["redirect", "example.fr", "--to", "https://www.example.fr/", "--provider", "ovh"]);
  check("... asked again: unchanged, nothing sent", r.code === EXIT.OK && r.json?.unchanged === true && writes().length === sentBefore, r.out);
  state.redirections.set("6001", { subDomain: "", target: "http://ancien-site.example.net", type: "visible" });
  state.redirections.delete("5004");
  const beforeElsewhere = writes().length;
  r = await run(["redirect", "example.fr", "--to", "https://www.example.fr", "--provider", "ovh"]);
  check("a redirection of the bare domain that goes elsewhere: never replaced without the word (decision of 21/11/2026): refused, naming it, nothing sent", r.code === EXIT.ERROR && r.json?.conflicts?.[0]?.type === "redirection" && r.json.conflicts[0].content === "http://ancien-site.example.net" && r.json.redirection?.to === "http://ancien-site.example.net" && /SETUP\.md#redirect$/.test(r.json?.procedure ?? "") && writes().length === beforeElsewhere && state.redirections.get("6001")?.target === "http://ancien-site.example.net", r.out);
  r = await run(["redirect", "example.fr", "--to", "https://www.example.fr", "--provider", "ovh", "--replace"]);
  check("... with --replace: changed in place, made permanent, what it replaced said", r.code === EXIT.OK && state.redirections.get("6001")?.target === "https://www.example.fr/" && state.redirections.get("6001").type === "visiblePermanent" && r.json.created === false && r.json.replacedRedirection?.to === "http://ancien-site.example.net", r.out);
  for (const [label, to] of [["another domain", "https://www.autre-domaine.fr"], ["the bare domain itself", "https://example.fr"], ["http", "http://www.example.fr"], ["a path", "https://www.example.fr/accueil"]]) {
    reset({ records: zoneOf() });
    r = await run(["redirect", "example.fr", "--to", to, "--provider", "ovh", "--replace"]);
    check(`a redirection to ${label}: refused before anything is asked of OVH`, r.code === EXIT.ERROR && state.seen.length === 0, r.out);
  }
  reset({ records: zoneOf() });
  r = await run(["redirect", "example.fr", "--provider", "ovh"]);
  check("a redirection without its address: refused, nothing sent", r.code === EXIT.ERROR && /--to/.test(r.json?.error ?? "") && state.seen.length === 0, r.out);
  check("the module says what it writes, and the page of its keys asks to remove a record of the zone only", JSON.stringify(ovh.meta.writes) === '["A","AAAA","CNAME","TXT"]' && /&DELETE=\/domain\/zone\/\*$/.test(ovh.meta.keysPage) && !/DELETE=\/domain\/\*/.test(ovh.meta.keysPage) && Object.keys(ovh.meta.unsupported).length === 0);

  // ── providers ─────────────────────────────────────────────────────────────────────
  r = await run(["providers"]);
  const listed = r.json?.providers ?? [];
  check("providers: every registrar with an API names the item of its keys in the vault (the administrator's /start-hypervibe-code files them)", r.code === EXIT.OK && listed.find((p) => p.provider === "ovh")?.item === "OVH" && listed.every((p) => p.manual === true || typeof p.item === "string"), r.out);

  // ── The keys missing ──────────────────────────────────────────────────────────────
  reset();
  r = await run(["check", "--provider", "ovh"], { OVH_CONSUMER_KEY: "" });
  check("a key missing: not set up (7), nothing sent, the procedure for the keys given", r.code === EXIT.NOT_CONFIGURED && state.seen.length === 0 && /SETUP\.md#keys/.test(r.json?.procedure ?? ""), r.out);

  // ── Its procedure, as the facade reads it to the person ──────────────────────────
  r = await run(["procedure", "ovh", "keys"]);
  check("the procedure for the keys: its section, ending with the window, never the conversation", r.code === EXIT.OK && /createToken/.test(r.json?.text ?? "") && /window/.test(r.json?.text ?? "") && !/## By hand/.test(r.json?.text ?? ""), r.out);
} finally {
  server.close();
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exitCode = failures ? 1 : 0;
