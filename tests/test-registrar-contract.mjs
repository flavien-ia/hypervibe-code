#!/usr/bin/env node
// test-registrar-contract.mjs - The registrar capability: its contract, its facade (detection by the
// public registration data, gestures by the detected module), and where this harness keeps a
// registrar's keys.
//
// Every module under scripts/registrar/providers/ goes through the same conformance checks
// (scripts/registrar/contract.mjs). The facade is then run on registrars in memory
// (fixtures/registrar-memory.mjs) and on a fake registration service: nothing here reaches a real
// account nor the network. The rules of the contract each have their checks, marked (rule N).

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const WORK = mkdtempSync(join(tmpdir(), "hv-registrar-"));
process.env.HYPERVIBE_STACK_HOME = join(WORK, "home");

const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { EXIT, assertModule } = await load("stack/contract.mjs");
const C = await load("registrar/contract.mjs");
const facade = await load("registrar/registrar.mjs");
const creds = await load("registrar/credentials.mjs");
const { memoryRegistrar } = await load("../tests/fixtures/registrar-memory.mjs");
const { driftProblems } = await load("../tests/fixtures/drift.mjs");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${ok || !detail ? "" : ` (${String(detail).slice(0, 400)})`}`);
}
async function rejects(promise) {
  try {
    await promise;
    return null;
  } catch (e) {
    return e;
  }
}
const thrown = (fn) => {
  try {
    fn();
    return null;
  } catch (e) {
    return e;
  }
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// A registration record, as the registries answer it (RDAP).
const record = (name, registrar, iana) => ({
  objectClassName: "domain",
  ldhName: name,
  entities: [{ objectClassName: "entity", roles: ["registrar"], publicIds: iana ? [{ type: "IANA Registrar ID", identifier: String(iana) }] : [], vcardArray: ["vcard", [["version", {}, "text", "4.0"], ["fn", {}, "text", registrar]]] }],
});
let registry = {};
let rdapAsked = [];
let rdapAgents = [];
const rdap = createServer((req, res) => {
  const name = decodeURIComponent(new URL(req.url, "http://x").pathname.replace(/^\/domain\//, ""));
  rdapAsked.push(name);
  rdapAgents.push(req.headers["user-agent"] ?? null);
  // As rdap.org does (14/10/2026): a request without a User-Agent of its own is refused.
  if (!req.headers["user-agent"] || /^node$/i.test(req.headers["user-agent"])) {
    res.writeHead(403);
    return res.end();
  }
  const hit = registry[name];
  if (hit === "fail") {
    res.writeHead(503);
    return res.end();
  }
  res.writeHead(hit ? 200 : 404, { "content-type": "application/rdap+json" });
  res.end(JSON.stringify(hit ?? { errorCode: 404, title: "Not Found" }));
});
await new Promise((ok) => rdap.listen(0, "127.0.0.1", ok));
const RDAP = `http://127.0.0.1:${rdap.address().port}`;
const env = { ...process.env, HYPERVIBE_RDAP_URL: RDAP };

try {
  // ── 0. The contract is the frozen one (20/10/2026, lot 8, step 8k) ─────────────────────
  // A verb changes only by a decision written in the plan, with every module and this recette in
  // the same change.
  {
    // Amended on 20/11/2026 (decision of the author: the European stack keeps the zone at the
    // registrar): `redirection` and `setRedirection`, with every module moved in the same change.
    const FROZEN = { required: ["check", "nameServers", "setNameServers"], optional: ["records", "putRecord", "deleteRecord", "redirection", "setRedirection"] };
    const now = { required: [...C.MANAGEMENT.required], optional: [...C.MANAGEMENT.optional] };
    const moved = Object.keys(FROZEN).filter((k) => !same(now[k], FROZEN[k]));
    check("the contract is the frozen one: its verbs, required and optional", moved.length === 0, `${moved.join(", ")}: a decision for the plan, with every module and this list moved together`);
    const head = readFileSync(join(SCRIPTS, "registrar", "contract.mjs"), "utf8");
    check("... and its header says so, since when, and what frozen means", /^\/\/ FROZEN on 20\/10\/2026/m.test(head) && /^\/\/ Frozen means:/m.test(head) && !/PROVISIONAL/.test(head));
    // Decision 12 of the pass before lot 9 (21/10/2026): a sentence amended, dated in the header,
    // no verb moved (the frozen lists above still hold).
    check("... amended on 20/11/2026, dated in its header: the bare domain's redirection, and the record types a module writes", /Amended on 20\/11\/2026 by a\s*(?:\/\/\s*)?decision of the author/.test(head) && /`redirection` and `setRedirection`/.test(head) && /`meta\.writes`/.test(head));
    {
      // A redirection goes to an https address of one of the domain's own names, and nowhere else.
      const refused = (to) => {
        try {
          C.redirectTarget("example.fr", to);
          return false;
        } catch (e) {
          return e.code === EXIT.ERROR;
        }
      };
      check("... a bare domain is redirected to an https address of one of its own names, nowhere else (refused before anything is sent)", C.redirectTarget("example.fr", "https://www.example.fr") === "https://www.example.fr/" && ["https://example.fr", "https://www.autre.fr", "http://www.example.fr", "https://www.example.fr/page", "https://www.example.fr/?a=1", "pas une adresse", "https://faux-example.fr", "https://user@www.example.fr"].every(refused));
      const writers = (await facade.shippedProviders()).filter((p) => typeof p.meta.writes !== "undefined");
      check("... every module that writes records says which types (meta.writes), and none says it without the verb", writers.length >= 5 && writers.every((p) => Array.isArray(p.meta.writes) && p.meta.writes.length > 0 && !p.meta.unsupported?.putRecord));
    }
    check("... amended once after it froze, dated: the record a registrar writes for a subdomain is the project's (decision 12, 6.34)", /Amended after it froze, on 21\/10\/2026, by decision 12/.test(head) && !/a project owns no\s*(?:\/\/\s*)?registrar's resource/.test(head) && /What a project does own there is the record a\s*(?:\/\/\s*)?registrar writes for a subdomain/.test(head));
  }

  // ── 1. A list of nameservers, checked before anything is sent (rule 2) ─────────────────
  {
    check("two nameservers, in any case, with final dots: the list, normalised", same(C.nameServerList(["Ana.NS.Cloudflare.com.", "bob.ns.cloudflare.com"]), ["ana.ns.cloudflare.com", "bob.ns.cloudflare.com"]));
    check("an empty or single list is refused: it would take the domain offline", thrown(() => C.nameServerList([]))?.code === EXIT.ERROR && /at least two/.test(thrown(() => C.nameServerList(["a.ns.test"]))?.message ?? ""));
    check("... a name that is not a host, or the same server twice, too", /Not a nameserver/.test(thrown(() => C.nameServerList(["a.ns.test", "pas un nom"]))?.message ?? "") && /twice/.test(thrown(() => C.nameServerList(["a.ns.test", "A.ns.test."]))?.message ?? ""));
    check("two lists name the same servers whatever their order and case", C.sameNameServers(["b.ns.test", "A.ns.test."], ["a.ns.test", "b.ns.test"]) && !C.sameNameServers(["a.ns.test"], ["a.ns.test", "b.ns.test"]) && !C.sameNameServers([], []));
  }

  // ── 2. Conformance: every module, the same checks ──────────────────────────────────────
  {
    for (const [label, m] of [["by API", memoryRegistrar()], ["by hand (rule 6)", memoryRegistrar({ manual: true })], ["serving no zone", memoryRegistrar({ servesZone: false })]]) {
      const p = assertModule(m.module, C.MANAGEMENT);
      check(`a registrar in memory, ${label}, conforms to the contract`, p.length === 0, p.join("; "));
    }
    // Revue finale, 20/10/2026 (6.9): a step of a sheet nobody sends to is a step nobody takes. LWS's
    // "this machine's address" was cited by nothing: the first switch was refused, and its procedure
    // had the key made again. Each section of its own (beyond those the skills name: keys, by-hand,
    // name-servers, records, why) is cited by its module's answers or reached from its keys section.
    const GENERIC = new Set(["keys", "by-hand", "name-servers", "records", "why"]);
    for (const { provider } of await facade.shippedProviders()) {
      const sheetFile = join(SCRIPTS, "registrar", "providers", provider, "SETUP.md");
      if (!existsSync(sheetFile)) continue;
      const sheet = readFileSync(sheetFile, "utf8");
      const code = readFileSync(join(SCRIPTS, "registrar", "providers", provider, "index.mjs"), "utf8");
      const keysSection = sheet.slice(sheet.indexOf("{#keys}"), sheet.indexOf("\n## ", sheet.indexOf("{#keys}")));
      const own = [...sheet.matchAll(/\{#([a-z0-9-]+)\}/g)].map((m) => m[1]).filter((a) => !GENERIC.has(a));
      const unreached = own.filter((a) => !new RegExp(`SETUP(?:\\}|\\.md)#${a}\\b`).test(code) && !keysSection.includes(`#${a}`));
      check(`the sheet of "${provider}": each section of its own is cited by its module or reached from its keys section (revue finale 6.9)`, unreached.length === 0, unreached.join(", "));
    }
    for (const { provider, meta } of await facade.shippedProviders()) {
      const mod = await load(`registrar/providers/${provider}/index.mjs`);
      const p = assertModule(mod, C.MANAGEMENT);
      check(`the shipped registrar "${provider}" conforms to the contract`, p.length === 0, p.join("; "));
      check(`... it says how its domains are recognised, and its nameservers (rule 1)`, (meta.rdap?.ianaIds?.length > 0 || meta.rdap?.names?.length > 0) && Array.isArray(meta.servesZones));
      check(`... its keys, or that it has no API; where a person makes them, or acts by hand; its gestures for the guardrail (rules 3, 5, 6)`, meta.manual === true ? !meta.secret && /^https:\/\//.test(meta.dashboard ?? "") : Boolean(meta.secret?.item) && Array.isArray(meta.guard) && meta.guard.length > 0 && typeof meta.keysPage === "string");
      const driftOf = driftProblems(meta.drift, { hosts: (meta.guard ?? []).map((g) => g.host) });
      check(`... what the drift watch probes: its API, without a key, at the host it drives; nothing for a registrar without an API (8j)`, meta.manual === true ? meta.drift === undefined : driftOf.length === 0, meta.manual === true ? "a registrar without an API declares a probe" : driftOf.join("; "));
    }
  }

  // ── 3. Detected, never guessed (rule 1) ─────────────────────────────────────────────────
  {
    const modules = [{ provider: "memory", meta: { rdap: { ianaIds: [9999], names: [/memoire/i] } } }, { provider: "autre", meta: { rdap: { ianaIds: [1], names: [/autre/i] } } }];
    check("a registrar is recognised by its IANA identifier first", facade.moduleFor({ name: "Autre SAS", ianaId: 9999 }, modules)?.provider === "memory");
    check("... else by its name", facade.moduleFor({ name: "Registraire Memoire", ianaId: null }, modules)?.provider === "memory");
    check("... else none, never the nearest", facade.moduleFor({ name: "Inconnu", ianaId: 4242 }, modules) === null && facade.moduleFor(null, modules) === null);
    registry = { "monsite.fr": record("monsite.fr", "Registraire Memoire SAS", 9999) };
    rdapAsked = [];
    rdapAgents = [];
    let d = await facade.detect("app.monsite.fr", { env }).catch((err) => ({ refused: err.message }));
    check("a subdomain's registrar is its registered domain's, read up from the name given", d.registered === "monsite.fr" && d.registrar?.ianaId === 9999 && d.registrar?.name === "Registraire Memoire SAS" && same(rdapAsked, ["app.monsite.fr", "monsite.fr"]), d.refused);
    check("... asked with a User-Agent of its own (rdap.org refuses Node's default request)", facade.RDAP_AGENT.startsWith("hypervibe-harness") && rdapAgents.length === 2 && rdapAgents.every((a) => a === facade.RDAP_AGENT), `sent: ${rdapAgents.join(", ") || "nothing"}`);
    check("... a registrar this harness ships no module for: said, with what the data says", d.provider === null || typeof d.provider === "string");
    registry = {};
    let e = await rejects(facade.detect("inconnu.fr", { env }));
    check("a domain no registry knows: absent, said (4)", e?.code === EXIT.NOT_FOUND);
    registry = { "monsite.fr": "fail" };
    e = await rejects(facade.detect("monsite.fr", { env }));
    check("a registry that does not answer: an error, never \"unknown\" (rule 4)", e?.code === EXIT.ERROR && /could not be read/.test(e.message));
    e = await rejects(facade.detect("monsite.fr", { env, fetchImpl: async () => { throw new Error("ECONNRESET"); } }));
    check("... nor a network that fails", e?.code === EXIT.ERROR && /ECONNRESET/.test(e.message));
    check("the registration service is the real one unless a recette names its loopback", facade.rdapBase({}) === "https://rdap.org/domain/" && facade.rdapBase({ HYPERVIBE_RDAP_URL: "https://evil.example" }) === "https://rdap.org/domain/");
    const rdapProbe = driftProblems(facade.DRIFT, { hosts: [new URL(facade.rdapBase({})).hostname] });
    check("registration data: the drift watch probes rdap.org as detect() asks it, with the harness's User-Agent (8j)", rdapProbe.length === 0 && facade.DRIFT.every((p) => p.url.startsWith(facade.rdapBase({})) && p.headers?.["user-agent"] === facade.RDAP_AGENT), rdapProbe.join("; "));
  }

  // ── 4. Gestures through a module (rules 2, 3, 4, 6) ──────────────────────────────────────
  {
    let m = memoryRegistrar({ domains: { "monsite.fr": { nameServers: ["dns1.memory-registrar.test", "dns2.memory-registrar.test"], own: true } } });
    let r = await facade.openRegistrar({ module: m.module, credential: () => ({ key: "k" }) });
    check("check: the keys answer, for an account", (await r.module.check()).account === "compte-memoire");
    const ns = await r.module.nameServers("monsite.fr");
    check("the nameservers as the registrar holds them, its own said", ns.own === true && ns.nameServers.length === 2);
    let w = await r.module.setNameServers("monsite.fr", ["ana.ns.zone.test", "bob.ns.zone.test"]);
    check("a change sent, then read back (rule 2)", same(w.sent, ["ana.ns.zone.test", "bob.ns.zone.test"]) && same(w.nameServers, w.sent) && w.pending === false);
    let e = await rejects(r.module.setNameServers("monsite.fr", ["ana.ns.zone.test"]));
    check("a single nameserver: refused before the keys are even read", e?.code === EXIT.ERROR && m.calls.filter((c) => c === "setNameServers").length === 1);
    e = await rejects(r.module.nameServers("autre.fr"));
    check("a domain the account does not hold: absent (4)", e?.code === EXIT.NOT_FOUND);
    m = memoryRegistrar({ domains: { "monsite.fr": {} }, delayed: true });
    r = await facade.openRegistrar({ module: m.module, credential: () => ({ key: "k" }) });
    w = await r.module.setNameServers("monsite.fr", ["ana.ns.zone.test", "bob.ns.zone.test"]);
    check("a change the registrar applies later: pending, never \"done\"", w.pending === true);
    m = memoryRegistrar({ domains: { "monsite.fr": {} }, refuse: true });
    r = await facade.openRegistrar({ module: m.module, credential: () => ({ key: "k" }) });
    e = await rejects(r.module.check());
    check("keys refused: said as refused, not as missing (rule 4)", e !== null && /refused/.test(e.message) && e.code !== EXIT.NOT_CONFIGURED);
    m = memoryRegistrar({ manual: true });
    r = await facade.openRegistrar({ module: m.module, credential: () => null });
    e = await rejects(r.module.setNameServers("monsite.fr", ["a.ns.test", "b.ns.test"]));
    check("a registrar without an API: not supported, with its procedure (rule 6)", e?.code === EXIT.UNSUPPORTED && /SETUP\.md#/.test(e.procedure ?? ""));
    m = memoryRegistrar({ domains: { "monsite.fr": { records: [{ id: "r1", type: "A", name: "app.monsite.fr", content: "1.1.1.1" }] } } });
    r = await facade.openRegistrar({ module: m.module, credential: () => ({ key: "k" }) });
    e = await rejects(r.module.putRecord("monsite.fr", { type: "CNAME", name: "app.monsite.fr", content: "host.test" }));
    check("one record in the zone a registrar serves (D3): what answers the name is named, not replaced", e !== null && /app\.monsite\.fr/.test(e.message) && m.domain("monsite.fr").records.length === 1);
    w = await r.module.putRecord("monsite.fr", { type: "CNAME", name: "app.monsite.fr", content: "host.test" }, { replace: true });
    check("... replaced when the caller says so, the replaced one returned", w.replaced.length === 1 && m.domain("monsite.fr").records.length === 1 && m.domain("monsite.fr").records[0].type === "CNAME");
  }

  // ── 4 bis. The zone a registrar serves, for a name under its domain (D3; final review, 20/10/2026) ──
  // The registrar's API answers for the domain its account holds: asked about app.monsite.fr, it said
  // the account did not hold it, and the D3 branch "the zone is the registrar's" never wrote anything.
  {
    const shipped = (await facade.shippedProviders()).find((p) => (p.meta.rdap?.ianaIds ?? []).length > 0);
    registry = { "monsite.fr": record("monsite.fr", "Un registraire livré", shipped.meta.rdap.ianaIds[0]) };
    const m = memoryRegistrar({ domains: { "monsite.fr": { records: [] } } });
    const opened = [];
    const open = async ({ provider }) => {
      opened.push(provider);
      return facade.openRegistrar({ module: m.module, credential: () => ({ key: "k" }) });
    };
    // A refusal is said by its check, never as a crash of the recette.
    const settle = async (p) => {
      try {
        return await p;
      } catch (e) {
        return { refused: e?.message ?? String(e) };
      }
    };
    const put = await settle(facade.zoneGesture("put-record", "app.monsite.fr", { record: { type: "CNAME", name: "app.monsite.fr", content: "host.test" }, env, open }));
    check("put-record on a name under a domain: written in the REGISTERED domain's zone, the module asked about that domain, never the name given", m.domain("monsite.fr").records.some((x) => x.name === "app.monsite.fr" && x.type === "CNAME") && put.domain === "app.monsite.fr" && put.zone === "monsite.fr" && opened[0] === shipped.provider, JSON.stringify(put));
    const listed = await settle(facade.zoneGesture("records", "app.monsite.fr", { env, open }));
    check("... records read in that zone too", listed.zone === "monsite.fr" && (listed.records ?? []).some((x) => x.name === "app.monsite.fr"), JSON.stringify(listed));
    const id = m.domain("monsite.fr").records.find((x) => x.name === "app.monsite.fr")?.id ?? "absent";
    const gone = await settle(facade.zoneGesture("delete-record", "app.monsite.fr", { id, env, open }));
    check("... and delete-record removes it there", gone.deleted === true && m.domain("monsite.fr").records.length === 0, JSON.stringify(gone));
    rdapAsked = [];
    const named = await settle(facade.zoneGesture("records", "monsite.fr", { flags: { provider: "memory" }, env, open }));
    check("... with the module named, nothing is detected: the name given is the zone (the skills pass the apex of dns.mjs cut)", !named.refused && named.zone === undefined && named.domain === "monsite.fr" && rdapAsked.length === 0, JSON.stringify(named));
    registry = {};
    const unknown = await rejects(facade.detect("inconnu.de", { env }));
    check("a domain no registry answers for: 4, and never said \"not registered\" (an extension without registration data answers the same, 20/10/2026)", unknown?.code === EXIT.NOT_FOUND && /either it is not registered, or its extension publishes no registration data/.test(unknown.message), unknown?.message);
  }

  // ── 4 ter. What a registrar writes for a project enters its manifest (final review, 6.34) ─────
  // A record written at a registrar was in no manifest: after /delete-project, the CNAME of a
  // subdomain stayed there, never shown, pointing at a site that no longer exists.
  {
    const m = memoryRegistrar({ domains: { "monsite.fr": { records: [] } } });
    const open = async () => facade.openRegistrar({ module: m.module, credential: () => ({ key: "k" }) });
    const proj = join(WORK, "projet-registraire");
    mkdirSync(join(proj, ".git"), { recursive: true });
    mkdirSync(join(proj, ".hypervibe"), { recursive: true });
    writeFileSync(join(proj, ".hypervibe", "resources.json"), JSON.stringify({ version: 1, project: "site", resources: [] }));
    const held = () => JSON.parse(readFileSync(join(proj, ".hypervibe", "resources.json"), "utf8")).resources.filter((x) => x.kind === "dns-record");
    const put = await facade.zoneGesture("put-record", "monsite.fr", { flags: { provider: "memory" }, record: { type: "CNAME", name: "app.monsite.fr", content: "host.test" }, projectDir: proj, purpose: "site", open });
    const first = held();
    check("a record written at a registrar for a project enters its manifest by its identifier, at that registrar, in the registered domain's zone, never with its value (6.34)", put.manifest?.recorded?.length === 1 && first.length === 1 && first[0].id === String(put.written.id) && first[0].at === "registrar:memory" && first[0].zone === "monsite.fr" && first[0].purpose === "site" && first[0].type === "CNAME" && !JSON.stringify(first).includes("host.test"), JSON.stringify({ put, first }));
    const again = await facade.zoneGesture("put-record", "monsite.fr", { flags: { provider: "memory" }, record: { type: "A", name: "app.monsite.fr", content: "192.0.2.7" }, replace: true, projectDir: proj, purpose: "site", open });
    const second = held();
    check("... a record it replaces leaves the manifest, the new one enters it", (again.manifest?.forgotten ?? []).includes(first[0].id) && second.length === 1 && second[0].id === String(again.written.id) && second[0].type === "A", JSON.stringify({ again, second }));
    const gone = await facade.zoneGesture("delete-record", "monsite.fr", { flags: { provider: "memory" }, id: second[0].id, projectDir: proj, open });
    check("... and one it deletes leaves it too", gone.deleted === true && held().length === 0 && (gone.forgotten ?? []).includes(second[0].id), JSON.stringify(gone));
    const bareDir = join(WORK, "sans-manifeste-registraire");
    mkdirSync(join(bareDir, ".git"), { recursive: true });
    const bare = await facade.zoneGesture("put-record", "monsite.fr", { flags: { provider: "memory" }, record: { type: "TXT", name: "monsite.fr", content: "verification=1" }, projectDir: bareDir, open });
    check("... a project without a manifest records nothing, and says so", bare.manifest?.manifest === "absent" && !existsSync(join(bareDir, ".hypervibe")), JSON.stringify(bare.manifest));
  }

  // ── 5. The command line ──────────────────────────────────────────────────────────────────
  {
    const run = (args) =>
      new Promise((ok) => {
        const child = spawn(process.execPath, [join(SCRIPTS, "registrar", "registrar.mjs"), ...args], { windowsHide: true, env });
        let out = "";
        child.stdout.on("data", (d) => (out += d));
        child.stderr.on("data", (d) => (out += d));
        child.on("close", (code) => {
          let json = null;
          try {
            json = JSON.parse(out.trim().split("\n").pop());
          } catch {}
          ok({ code, json, out });
        });
      });
    let r = await run(["providers"]);
    check("providers: the registrars this harness ships", r.code === 0 && Array.isArray(r.json?.providers), r.out);
    registry = { "monsite.fr": record("monsite.fr", "Un registraire sans module", 4242) };
    r = await run(["detect", "app.monsite.fr"]);
    check("detect: the registered domain and its registrar, its module or none", r.code === 0 && r.json?.registered === "monsite.fr" && r.json.registrar?.ianaId === 4242 && r.json.provider === null, r.out);
    r = await run(["set-name-servers", "monsite.fr", "seul.ns.test"]);
    check("a single nameserver on the command line: refused before anything is asked", r.code === EXIT.ERROR && /at least two/.test(r.json?.error ?? ""), r.out);
    r = await run(["set-name-servers", "monsite.fr", "a.ns.test", "b.ns.test"]);
    check("a change for a registrar without a module: not set up, the registrar named, nothing sent", r.code === EXIT.NOT_CONFIGURED && /Un registraire sans module/.test(r.json?.error ?? ""), r.out);
    r = await run(["nimporte"]);
    check("an unknown verb: the usage", r.code === EXIT.ERROR && /Usage/.test(r.json?.error ?? ""), r.out);
  }

  // ── 6. Where this harness keeps a registrar's keys (rule 3) ────────────────────────────
  {
    const secret = { item: "REG", fields: { app: "app_key", secret: "app_secret" }, label: "the registrar's keys" };
    if (creds.KEPT_IN === "vault") {
      let read = creds.managementCredential(secret, { readVault: (item, field) => `${item}:${field}` });
      check("in the vault, every part of the key", same(read(), { app: "REG:app_key", secret: "REG:app_secret" }));
      read = creds.managementCredential(secret, { readVault: () => { throw Object.assign(new Error("locked"), { code: EXIT.LOCKED }); } });
      let e = thrown(() => read());
      check("a closed vault is said as such, never \"no keys\" (rule 4)", e?.code === EXIT.LOCKED);
      const saved = process.env.REG_APP_KEY;
      process.env.REG_APP_KEY = "dans-l-environnement";
      read = creds.managementCredential({ ...secret, env: ["REG_APP_KEY"] }, { readVault: () => { throw Object.assign(new Error("absent"), { code: EXIT.NOT_FOUND }); } });
      e = thrown(() => read());
      if (saved === undefined) delete process.env.REG_APP_KEY;
      else process.env.REG_APP_KEY = saved;
      check("a key the vault does not hold is never looked for in the machine's environment", e?.code === EXIT.NOT_CONFIGURED);
    } else {
      check("a collaborator's harness keeps no registrar's keys", creds.KEPT_IN === "nowhere");
      const e = thrown(() => creds.managementCredential(secret)());
      check("... asked for them, it says who holds them, with the 7 of every key its machine never holds (1.14)", e?.code === EXIT.NOT_CONFIGURED && /administrator/.test(e.message));
    }
  }
} finally {
  await new Promise((ok) => rdap.close(ok));
  rmSync(WORK, { recursive: true, force: true });
}

// ── A closed vault never makes a module's status() say "not signed in" (rule 4, A13; lot 8, 7e) ──
// Each shipped module with an API, its key read by this harness's own reader with a vault that is
// closed, opened by the facade: its status() lets the closed vault rise (code 2), and calls nothing.
// A module that said "not signed in" here would have /start-hypervibe-code file a new key over the old one, which
// stays valid at the provider. A harness that keeps no key of this capability in a vault (a
// collaborator's) never asks it: said as such.
{
  const fs = await import("node:fs");
  const creds = await load("registrar/credentials.mjs");
  const opener = await load("registrar/registrar.mjs");
  let fetched = 0;
  const fetchImpl = async () => {
    fetched += 1;
    throw new Error("no network in this recette");
  };
  const dir = join(SCRIPTS, "registrar", "providers");
  const wrong = [];
  let vaulted = 0;
  let elsewhere = 0;
  for (const p of fs.readdirSync(dir).filter((x) => fs.existsSync(join(dir, x, "index.mjs"))).sort()) {
    const mod = await import(pathToFileURL(join(dir, p, "index.mjs")).href);
    if (mod.meta?.manual || !mod.meta?.secret || typeof mod.status !== "function") continue;
    let asked = false;
    const lockedVault = () => {
      asked = true;
      throw Object.assign(new Error("locked"), { code: EXIT.LOCKED });
    };
    let said;
    try {
      const credential = creds.managementCredential(mod.meta.secret, { readVault: lockedVault, env: {} });
      const opened = await opener.openRegistrar({ module: mod, credential, fetchImpl });
      said = await (opened.module ?? opened).status();
    } catch (e) {
      said = e;
    }
    if (!asked) {
      elsewhere += 1;
      continue;
    }
    vaulted += 1;
    if (said?.code !== EXIT.LOCKED) wrong.push(`${p}: ${said?.code ?? JSON.stringify(said).slice(0, 160)}`);
  }
  if (vaulted) check(`a closed vault rises from the status of each module whose key this harness keeps in the vault (${vaulted}), never "not signed in" (rule 4, A13), and nothing is called`, wrong.length === 0 && fetched === 0, `${wrong.join(" | ")}${fetched ? ` | ${fetched} call(s)` : ""}`);
  else check(`this harness keeps no key of this capability in a vault (${elsewhere} module(s) with an API, their key read elsewhere): a closed vault cannot be taken for one`, elsewhere > 0);
}

// ── A registrar's purchase proposal is its module's (lot 8, step 8a: no registrar named in a skill) ──
// One module proposes itself for a purchase by default, one at most as the Swiss alternative; each
// gives its pages (https) and its reason; the facade hands them over with the registrars.
{
  const fs = await import("node:fs");
  const { spawnSync: run } = await import("node:child_process");
  const dir = join(SCRIPTS, "registrar", "providers");
  const metas = [];
  for (const p of fs.readdirSync(dir).filter((x) => fs.existsSync(join(dir, x, "index.mjs"))).sort()) metas.push((await import(pathToFileURL(join(dir, p, "index.mjs")).href)).meta);
  const offers = metas.filter((m) => m.purchase);
  const pagesOf = (m) => Object.values(m.purchase.pages ?? {});
  const bad = offers.filter((m) => !["default", "swiss"].includes(m.purchase.proposed) || !pagesOf(m).length || !pagesOf(m).every((u) => /^https:\/\//.test(u)) || typeof m.purchase.why !== "string" || m.purchase.why.length < 12).map((m) => m.provider);
  const defaults = offers.filter((m) => m.purchase.proposed === "default").length;
  const swiss = offers.filter((m) => m.purchase.proposed === "swiss").length;
  check(`a purchase is proposed by its module: one by default (${defaults}), one Swiss alternative at most (${swiss}), each with its pages and its reason`, defaults === 1 && swiss <= 1 && bad.length === 0, bad.join(", "));
  const r = run(process.execPath, [join(SCRIPTS, "registrar", "registrar.mjs"), "providers"], { encoding: "utf8" });
  let listed = [];
  try {
    listed = JSON.parse(r.stdout).providers ?? [];
  } catch {
    listed = [];
  }
  check("... and the facade hands it over with the registrars (registrar.mjs providers)", listed.filter((x) => x.purchase?.proposed === "default").length === 1 && listed.length === metas.length, `${r.status} ${String(r.stdout).slice(0, 200)}`);
  // Decision 14 (R3, C3): the fields of each registrar's vault item, which /start-hypervibe-code 8.b hands to the
  // pipe that files it in the organisation's vault; each a secret, none for a registrar without keys.
  const fieldsOf = (m) => (m.secret?.fields ? Object.values(m.secret.fields) : [m.secret?.field]).filter(Boolean);
  const wrongFields = metas.filter((m) => (listed.find((x) => x.provider === m.provider)?.itemFields ?? null) !== (m.secret?.item ? fieldsOf(m).map((f) => `${f}:secret`).join(",") : null)).map((m) => m.provider);
  check("... with the fields of each registrar's vault item, which /start-hypervibe-code 8.b hands to the pipe (decision 14)", listed.length === metas.length && listed.some((x) => x.itemFields) && wrongFields.length === 0, wrongFields.join(", "));
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exitCode = failures ? 1 : 0;
