#!/usr/bin/env node
// test-dns-contract.mjs - The dns capability: its contract, its facade, and where this harness keeps
// the zone host's key.
//
// Every module under scripts/dns/providers/ goes through the same conformance checks
// (scripts/dns/contract.mjs). The facade is then run end to end on a zone host in memory
// (fixtures/dns-memory.mjs) and a fake public resolver on the loopback (fixtures/fake-doh.mjs):
// nothing here reaches a real account nor the network. The rules of the contract each have their
// checks, marked (rule N).

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const WORK = mkdtempSync(join(tmpdir(), "hv-dns-"));
// Never the machine's own stack manifest.
process.env.HYPERVIBE_STACK_HOME = join(WORK, "home");
delete process.env.HYPERVIBE_STACK_DNS;

const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { CAPABILITIES, EXIT, ProviderError, assertModule, costProblems } = await load("stack/contract.mjs");
const C = await load("dns/contract.mjs");
const facade = await load("dns/dns.mjs");
const pub = await load("dns/public.mjs");
const creds = await load("dns/credentials.mjs");
const { memoryDns } = await load("../tests/fixtures/dns-memory.mjs");
const { startFakeDoh } = await load("../tests/fixtures/fake-doh.mjs");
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
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const has = (list, type, name, pred = () => true) => (list ?? []).some((x) => x.type === type && x.name === name && pred(x));

const doh = await startFakeDoh();
const env = { ...process.env, HYPERVIBE_DOH_URL: doh.url };
const LONG_KEY = `v=DKIM1; k=rsa; p=${"A".repeat(300)}`;
const GOOGLE = {
  "example.fr|MX": [[15, "1 aspmx.l.google.com."], [15, "5 alt1.aspmx.l.google.com."], [15, "5 alt2.aspmx.l.google.com."], [15, "10 alt3.aspmx.l.google.com."], [15, "10 alt4.aspmx.l.google.com."]],
  "example.fr|TXT": [[16, '"v=spf1 include:_spf.google.com ~all"'], [16, '"google-site-verification=abc123"']],
  "_dmarc.example.fr|TXT": [[16, '"v=DMARC1; p=none; rua=mailto:dmarc@example.fr"']],
  "google._domainkey.example.fr|TXT": [[16, `"${LONG_KEY.slice(0, 255)}" "${LONG_KEY.slice(255)}"`]],
  "blog.example.fr|A": [[5, "example.ghost.io."]],
  "autodiscover.example.fr|A": [[5, "autodiscover.outlook.com."]],
};
const ZONES = { "example.fr": ["ana.ns.memory.test.", "bob.ns.memory.test."] };

try {
  // ── 0. The contract is the frozen one (20/10/2026, lot 8, step 8k) ─────────────────────
  // A verb or a list changes only by a decision written in the plan, with every module and this
  // recette in the same change.
  {
    const FROZEN = {
      required: ["account", "zoneOf", "createZone", "records", "putRecords", "deleteRecord"],
      optional: ["forwarding", "enableForwarding", "destinations", "addDestination", "forwardingRules", "addForwardingRule", "removeForwardingRule", "catchAll", "deleteZone", "zones", "aiCrawlers"],
      recordTypes: ["A", "AAAA", "CNAME", "MX", "TXT", "CAA", "SRV", "NS"],
      addressTypes: ["A", "AAAA", "CNAME"],
      manifestKinds: { zone: "dns-zone", record: "dns-record", route: "email-route" },
    };
    const now = { required: [...C.MANAGEMENT.required], optional: [...C.MANAGEMENT.optional], recordTypes: [...C.RECORD_TYPES], addressTypes: [...C.ADDRESS_TYPES], manifestKinds: { ...C.MANIFEST_KINDS } };
    const moved = Object.keys(FROZEN).filter((k) => !same(now[k], FROZEN[k]));
    check("the contract is the frozen one: its verbs, required and optional, the records it writes, those that make an address, what it records in a project's manifest", moved.length === 0, `${moved.join(", ")}: a decision for the plan, with every module and this list moved together`);
    const head = readFileSync(join(SCRIPTS, "dns", "contract.mjs"), "utf8");
    check("... and its header says so, since when, and what frozen means", /^\/\/ FROZEN on 20\/10\/2026/m.test(head) && /^\/\/ Frozen means:/m.test(head) && !/PROVISIONAL/.test(head));
    check("dns is a capability of the project, with today's zone host for fallback", CAPABILITIES.dns?.scope === "project" && typeof CAPABILITIES.dns?.fallback === "string");
    check("the registrar is a capability too, detected, never chosen in a manifest", CAPABILITIES.registrar?.scope === "project" && CAPABILITIES.registrar?.fallback === null);
  }

  // ── 1. The pieces ──────────────────────────────────────────────────────────────────────
  {
    check("a domain typed with its scheme, a path, a port, capitals and a final dot is normalised; www. is kept", C.normaliseDomain("https://WWW.MonSite.fr:443/contact?x=1") === "www.monsite.fr" && C.normaliseDomain("monsite.fr.") === "monsite.fr");
    check("... what is not a domain is null, never guessed", C.normaliseDomain("monsite") === null && C.normaliseDomain("mon site.fr") === null && C.normaliseDomain("") === null);
    check("a TXT in several quoted strings is one text (a long DKIM key)", C.txtText('"ab" "cd"') === "abcd" && C.txtText("v=spf1 -all") === "v=spf1 -all" && C.txtText('"a\\"b"') === 'a"b');
    check("a record compares the same whatever the trailing dot, the case or the quotes", C.recordKey({ type: "mx", name: "Example.fr.", priority: 10, content: "MX.Example.fr." }) === C.recordKey({ type: "MX", name: "example.fr", priority: 10, content: "mx.example.fr" }) && C.recordKey({ type: "TXT", name: "example.fr", content: '"v=spf1 -all"' }) === C.recordKey({ type: "TXT", name: "example.fr", content: "v=spf1 -all" }));
    check("... and an MX of another priority is another record", C.recordKey({ type: "MX", name: "a.fr", priority: 10, content: "mx" }) !== C.recordKey({ type: "MX", name: "a.fr", priority: 20, content: "mx" }));
    check("policies are told by their value: an SPF, a DMARC, else none", C.policyOf({ type: "TXT", content: '"v=spf1 -all"' }) === "spf" && C.policyOf({ type: "TXT", content: "v=DMARC1; p=none" }) === "dmarc" && C.policyOf({ type: "TXT", content: "google-site-verification=x" }) === null && C.policyOf({ type: "CNAME", content: "v=spf1" }) === null);
  }

  // ── 2. What putRecords does, decided once (rules 5 and 6) ──────────────────────────────
  {
    const zone = [
      { id: "1", type: "A", name: "example.fr", content: "1.1.1.1" },
      { id: "2", type: "AAAA", name: "example.fr", content: "2001:db8::1" },
      { id: "3", type: "TXT", name: "example.fr", content: "v=spf1 include:_spf.google.com ~all" },
      { id: "4", type: "MX", name: "example.fr", priority: 1, content: "aspmx.l.google.com" },
      { id: "5", type: "A", name: "www.example.fr", content: "1.1.1.1" },
    ];
    const site = [{ type: "A", name: "example.fr", content: "76.76.21.21" }, { type: "CNAME", name: "www.example.fr", content: "cname.host.test" }];
    let p = C.planRecords(zone, site);
    check("a site's records over an old host's: the old A, the AAAA left behind (S10) and the A of www are conflicts, nothing removed", p.conflicts.map((r) => r.id).sort().join(",") === "1,2,5" && p.remove.length === 0 && p.write.length === 2);
    check("... the mail of the domain is never a conflict of its site (rule 6)", !p.conflicts.some((r) => r.type === "MX" || r.type === "TXT"));
    p = C.planRecords(zone, site, { replace: true });
    check("with replace: those three removed, the two written, nothing in conflict", p.remove.map((r) => r.id).sort().join(",") === "1,2,5" && p.conflicts.length === 0 && p.write.length === 2);
    p = C.planRecords(zone, [{ type: "A", name: "example.fr", content: "1.1.1.1" }]);
    check("a record already there with its value: unchanged, nothing to write", p.unchanged.length === 1 && p.write.length === 0 && p.conflicts.some((r) => r.id === "2"));
    p = C.planRecords(zone, [{ type: "TXT", name: "example.fr", content: "v=spf1 include:spf.brevo.com ~all" }], { replace: true });
    check("a second SPF under one name: a policy refused, even with replace (S23)", p.policies.length === 1 && p.policies[0].existing.id === "3");
    p = C.planRecords([{ id: "9", type: "TXT", name: "_dmarc.example.fr", content: "v=DMARC1; p=reject" }], [{ type: "TXT", name: "_dmarc.example.fr", content: "v=DMARC1; p=none" }]);
    check("... a second DMARC too", p.policies.length === 1);
    p = C.planRecords([], [{ type: "TXT", name: "a.fr", content: "v=spf1 -all" }, { type: "TXT", name: "a.fr", content: "v=spf1 ~all" }]);
    check("... and two SPF of different values in one call", p.policies.length >= 1);
    // A DKIM key under its selector (the corrective 3.4.13): one per selector, never a second beside it.
    const dkim = (content, name = "mail._domainkey.example.fr") => ({ type: "TXT", name, content });
    check("a DKIM key is told by its name and value: a policy, nowhere else", C.policyOf(dkim("v=DKIM1; k=rsa; p=MIGf")) === "dkim" && C.policyOf(dkim("k=rsa; p=MIGf")) === "dkim" && C.policyOf(dkim("v=DKIM1; p=x", "example.fr")) === null && C.policyOf(dkim("brevo-code:abc")) === null && C.policyLabel(dkim("k=rsa; p=MIGf")) === "a DKIM key");
    p = C.planRecords([{ id: "8", ...dkim("v=DKIM1; k=rsa; p=AUTRE") }], [dkim("v=DKIM1; k=rsa; p=NOUVELLE")], { replace: true });
    check("... a second DKIM key of another value under one selector: refused, even with replace", p.policies.length === 1 && p.policies[0].existing.id === "8" && p.write.length === 1);
    p = C.planRecords([{ id: "8", ...dkim("v=DKIM1; k=rsa; p=AUTRE") }], [dkim("v=DKIM1; k=rsa; p=NOUVELLE", "brevo1._domainkey.example.fr")]);
    check("... a key under another selector: no conflict", p.policies.length === 0 && p.write.length === 1);
    p = C.planRecords([{ id: "7", type: "TXT", name: "app.example.fr", content: "x" }], [{ type: "CNAME", name: "app.example.fr", content: "host.test" }]);
    check("a CNAME shares its name with nothing: a TXT under it is a conflict", p.conflicts.some((r) => r.id === "7"));
    const flat = [{ type: "CNAME", name: "example.fr", content: "abc.functions.fnc.fr-par.scw.cloud" }];
    p = C.planRecords(zone, flat, { replace: true, apex: "example.fr" });
    check("a CNAME at the apex (flattened, S9): only the apex's addresses removed, its mail and SPF kept (rule 6)", p.remove.map((r) => r.id).sort().join(",") === "1,2" && p.write.length === 1, JSON.stringify(p.remove));
    p = C.planRecords(zone, flat, { apex: "example.fr" });
    check("... without replace: only those addresses in conflict", p.conflicts.map((r) => r.id).sort().join(",") === "1,2");
    p = C.planRecords(zone, flat, { replace: true });
    check("... a plan that does not know the apex keeps the strict rule (a CNAME shares its name with nothing)", p.remove.some((r) => r.type === "MX"));
  }

  // ── 3. Conformance: every module, the same checks ──────────────────────────────────────
  {
    const m = memoryDns();
    check("the zone host in memory conforms to the contract", assertModule(m.module, C.MANAGEMENT).length === 0, assertModule(m.module, C.MANAGEMENT).join("; "));
    const broken = { ...m.module, putRecords: undefined, meta: { ...m.module.meta, unsupported: {} } };
    delete broken.catchAll;
    const problems = assertModule(broken, C.MANAGEMENT);
    check("a module without a required verb, or an optional one neither done nor declared, does not", problems.some((p) => /putRecords/.test(p)) && problems.some((p) => /catchAll/.test(p)));
    for (const { provider, meta } of await facade.shippedProviders()) {
      const mod = await load(`dns/providers/${provider}/index.mjs`);
      const pr = assertModule(mod, C.MANAGEMENT);
      check(`the shipped module "${provider}" conforms to the contract`, pr.length === 0, pr.join("; "));
      // A module that delegates to the domain's registrar (20/11/2026) serves no zone itself: it has
      // no price, no key, no nameserver, no API of its own, and says so. Its checks are its own recette's
      // (test-dns-registrar.mjs).
      if (meta.delegates === "registrar") {
        check(`... it delegates to the domain's registrar: no key, no price, no nameserver, no API host of its own, and no alias at a bare domain`, meta.secret === null && meta.costs === null && meta.keyRights.length === 0 && meta.servesZones.length === 0 && meta.guard.length === 0 && meta.drift.length === 0 && meta.apexCname === "unsupported");
        continue;
      }
      check(`... it says what it costs, dated and sourced`, costProblems(meta.costs).length === 0, costProblems(meta.costs).join("; "));
      check(`... its key, the rights it needs, the nameservers it assigns, its apex, its gestures for the guardrail`, meta.secret?.item && Array.isArray(meta.keyRights) && meta.keyRights.length > 0 && Array.isArray(meta.servesZones) && meta.servesZones.length > 0 && ["flattened", "unsupported"].includes(meta.apexCname) && Array.isArray(meta.guard) && meta.guard.length > 0);
      const driftOf = driftProblems(meta.drift, { hosts: (meta.guard ?? []).map((g) => g.host) });
      check(`... what the drift watch probes: its API, without a key, at the host it drives (8j)`, driftOf.length === 0, driftOf.join("; "));
    }
  }

  // ── 4. The account is never guessed (rule 2) ───────────────────────────────────────────
  {
    let m = memoryDns();
    let dns = await facade.openDns({ module: m.module, credential: () => "k", env });
    check("one account: it is the account", (await dns.module.account()).id === "acc-1");
    m = memoryDns({ accounts: [{ id: "a1", name: "Mon compte" }, { id: "a2", name: "Un client" }] });
    dns = await facade.openDns({ module: m.module, credential: () => "k", env });
    let e = await rejects(dns.module.account());
    check("two accounts and none recorded: refused, both named (S5, A4, C7)", e?.code === EXIT.NOT_CONFIGURED && /a1/.test(e.message) && /a2/.test(e.message));
    e = await rejects(dns.module.zoneOf("example.fr"));
    check("... and nothing is looked up on a guessed account", e?.code === EXIT.NOT_CONFIGURED);
    dns = await facade.openDns({ module: m.module, options: { accountId: "a2" }, credential: () => "k", env });
    check("the account recorded is the one used", (await dns.module.account()).id === "a2");
    // The facade records the account for the machine, read back first.
    const home = join(WORK, "home-account");
    mkdirSync(join(home, ".hypervibe"), { recursive: true });
    writeFileSync(join(home, ".hypervibe", "stack.json"), JSON.stringify({ host: "vercel" }));
    const envHome = { ...env, HYPERVIBE_STACK_HOME: home };
    dns = await facade.openDns({ module: m.module, credential: () => "k", env: envHome });
    const r = await facade.account(dns, { set: "a1" });
    const written = JSON.parse(readFileSync(join(home, ".hypervibe", "stack.json"), "utf8"));
    check("account --set records the account in the machine's manifest, the rest kept", r.account.id === "a1" && written.dns?.accountId === "a1" && written.dns?.provider === "memory" && written.host === "vercel", JSON.stringify(written));
    const reopened = await facade.openDns({ module: memoryDns({ accounts: [{ id: "a1", name: "Mon compte" }, { id: "a2", name: "Un client" }] }).module, credential: () => "k", env: envHome });
    check("... and read back by the next opening, for the same provider (rule 2)", (await reopened.module.account()).id === "a1" && reopened.options.accountId === "a1");
    e = await rejects(facade.account(dns, { set: "a9" }));
    const after = JSON.parse(readFileSync(join(home, ".hypervibe", "stack.json"), "utf8"));
    check("... an account the key does not reach is refused, nothing recorded", e !== null && after.dns?.accountId === "a1");
    // A module that answers another account than the one asked is not believed either.
    const liar = memoryDns({ accounts: [{ id: "a1", name: "Mon compte" }] }).module;
    const lying = await facade.openDns({ module: { ...liar, account: async () => ({ id: "a1", name: "Mon compte" }), configure: () => {} }, credential: () => "k", env: envHome });
    e = await rejects(facade.account(lying, { set: "a2" }));
    const still = JSON.parse(readFileSync(join(home, ".hypervibe", "stack.json"), "utf8"));
    check("... nor one the module answers for another: read back, compared, refused", e !== null && /does not reach the account a2/.test(e.message) && still.dns?.accountId === "a1");
  }

  // ── 5. A zone looked up, never taken for absent (rule 1) ───────────────────────────────
  {
    const m = memoryDns({ zones: [{ name: "example.fr" }] });
    const dns = await facade.openDns({ module: m.module, credential: () => "k", env });
    check("a subdomain is served by its parent's zone", (await dns.module.zoneOf("app.example.fr"))?.name === "example.fr");
    check("a domain no zone serves: null, after a read that worked", (await dns.module.zoneOf("autre.fr")) === null);
    const failing = memoryDns({ zones: [{ name: "example.fr" }], failReads: true });
    const d2 = await facade.openDns({ module: failing.module, credential: () => "k", env });
    const e = await rejects(d2.module.zoneOf("example.fr"));
    check("a read that fails throws: never \"no zone\" (S6, A13)", e !== null && e.code !== EXIT.NOT_FOUND);
  }

  // ── 6. Written, read back, nothing lost or doubled (rules 4, 5, 6) ─────────────────────
  {
    const records = [
      { type: "A", name: "example.fr", content: "1.1.1.1" },
      { type: "AAAA", name: "example.fr", content: "2001:db8::1" },
      { type: "TXT", name: "example.fr", content: "v=spf1 include:_spf.google.com ~all" },
    ];
    let m = memoryDns({ zones: [{ name: "example.fr", records }] });
    let dns = await facade.openDns({ module: m.module, credential: () => "k", env });
    let zone = await dns.module.zoneOf("example.fr");
    let e = await rejects(dns.module.putRecords(zone, [{ type: "A", name: "example.fr", content: "76.76.21.21" }]));
    check("an address over another one, without replace: refused, naming it, nothing written", e !== null && /1\.1\.1\.1/.test(e.message) && m.zone("example.fr").records.length === 3);
    const w = await dns.module.putRecords(zone, [{ type: "A", name: "example.fr", content: "76.76.21.21" }], { replace: true });
    check("with replace: the old A and the AAAA go, the new A is read back (S10)", w.removed.length === 2 && m.zone("example.fr").records.filter((r) => r.type === "A" || r.type === "AAAA").map((r) => r.content).join() === "76.76.21.21");
    check("... the SPF stays", m.zone("example.fr").records.some((r) => r.type === "TXT"));
    e = await rejects(dns.module.putRecords(zone, [{ type: "TXT", name: "example.fr", content: "v=spf1 include:spf.brevo.com ~all" }], { replace: true }));
    check("a second SPF: refused, the first named (S23)", e !== null && /_spf\.google\.com/.test(e.message));
    m = memoryDns({ zones: [{ name: "example.fr" }], loseWrites: true });
    dns = await facade.openDns({ module: m.module, credential: () => "k", env });
    zone = await dns.module.zoneOf("example.fr");
    e = await rejects(dns.module.putRecords(zone, [{ type: "CNAME", name: "www.example.fr", content: "host.test" }]));
    check("a write that does not read back is an error, never \"done\" (rule 4)", e !== null && /not read back/.test(e.message));
  }

  // ── 7. Carrying what a domain carries, before its switch (the corrective 3.4.11) ───────
  {
    doh.world({ records: { ...GOOGLE }, zones: ZONES });
    let m = memoryDns({ zones: [{ name: "example.fr" }] });
    let dns = await facade.openDns({ module: m.module, credential: () => "k", env });
    let r = await facade.carry(dns, "example.fr", { env });
    const missing = r.missing ?? [];
    check("the survey alone: the zone lacks the mail, said, nothing written", r.ok === false && r.reason === "missing" && r.receivesMail === true && !m.calls.includes("putRecords"));
    check("... the five MX, the SPF, the site verification, the DMARC, the DKIM key", missing.filter((x) => x.type === "MX").length === 5 && has(missing, "TXT", "example.fr", (x) => /^v=spf1/.test(x.content)) && has(missing, "TXT", "example.fr", (x) => /google-site-verification/.test(x.content)) && has(missing, "TXT", "_dmarc.example.fr") && has(missing, "TXT", "google._domainkey.example.fr", (x) => x.content === LONG_KEY));
    check("... the blog's CNAME and the mail clients' autodiscover too, www never", has(missing, "CNAME", "blog.example.fr") && has(missing, "CNAME", "autodiscover.example.fr") && !missing.some((x) => x.name === "www.example.fr"));
    check("... the DKIM selector found is named", same(r.dkimFound, ["google"]) && r.dkimUnknown === false);
    r = await facade.carry(dns, "example.fr", { copy: true, env });
    check("--copy: everything written and read back", r.ok === true && r.missing.length === 0 && r.copied.length === missing.length && r.failed.length === 0, JSON.stringify(r.failed));
    check("... the MX with their priorities", same(m.zone("example.fr").records.filter((x) => x.type === "MX").map((x) => x.priority).sort((a, b) => a - b), [1, 5, 5, 10, 10]));
    r = await facade.carry(dns, "example.fr", { env });
    check("run again: nothing lacking", r.ok === true && r.missing.length === 0);

    doh.world({ records: { ...GOOGLE }, zones: ZONES, servfail: ["_dmarc.example.fr|TXT"] });
    m = memoryDns({ zones: [{ name: "example.fr" }] });
    dns = await facade.openDns({ module: m.module, credential: () => "k", env });
    r = await facade.carry(dns, "example.fr", { copy: true, env });
    check("a name that could not be read: unread, the name said, nothing written", r.ok === false && r.reason === "unread" && r.unread.includes("TXT _dmarc.example.fr") && !m.calls.includes("putRecords"));

    doh.world({ records: { ...GOOGLE }, zones: ZONES });
    m = memoryDns({ zones: [{ name: "example.fr", records: [{ type: "TXT", name: "example.fr", content: "v=spf1 include:spf.brevo.com ~all" }] }] });
    dns = await facade.openDns({ module: m.module, credential: () => "k", env });
    r = await facade.carry(dns, "example.fr", { copy: true, env });
    check("a zone that already holds another SPF: that one refused and said, the rest written", r.ok === false && r.reason === "missing" && r.failed.some((f) => /^v=spf1 include:_spf/.test(f.record.content)) && m.zone("example.fr").records.filter((x) => x.type === "MX").length === 5);

    r = await facade.carry(dns, "blog.example.fr", { env });
    check("a name that is not its zone's apex: nothing to carry, said", r.ok === false && r.reason === "not-apex" && r.zone === "example.fr");
    r = await facade.carry(dns, "autre.fr", { env });
    check("a domain without a zone: said, nothing written", r.ok === false && r.reason === "no-zone");

    doh.world({ records: { "example.fr|MX": [[15, "0 ."]] }, zones: ZONES });
    m = memoryDns({ zones: [{ name: "example.fr" }] });
    dns = await facade.openDns({ module: m.module, credential: () => "k", env });
    r = await facade.carry(dns, "example.fr", { copy: true, env });
    check("a null MX (no mail accepted): not a mail server, nothing to carry", r.ok === true && r.receivesMail === false && !m.calls.includes("putRecords"));
    doh.world({ records: { "shop.example.fr|A": [[5, "shops.myshopify.com."]] }, zones: ZONES, wildcard: { domain: "example.fr", address: "185.0.0.1" } });
    r = await facade.carry(dns, "example.fr", { env });
    check("a wildcard (registrar parking): said, the names it answers not carried, a name of its own kept", r.wildcard === true && r.found.names.length === 1 && r.found.names[0].name === "shop.example.fr", JSON.stringify(r.found.names));
  }

  // ── 8. The zone a name falls under, in public DNS (decision D3) ───────────────────────
  {
    doh.world({ zones: { "example.fr": ["ns1.registrar.test.", "ns2.registrar.test."] } });
    const c = await facade.cut("App.Example.fr", { env });
    check("a subdomain: its zone, its nameservers, said as a subdomain", c.apex === "example.fr" && c.subdomain === true && same(c.nameServers, ["ns1.registrar.test", "ns2.registrar.test"]));
    const a = await facade.cut("example.fr", { env });
    check("an apex: itself", a.apex === "example.fr" && a.subdomain === false);
    check("a delegation the registry does not sign: said (dnssec.signed false)", c.dnssec?.signed === false && a.dnssec?.signed === false, JSON.stringify(a.dnssec));
    doh.world({ records: { "example.fr|DS": [[43, "2371 13 2 1F987CC6583E92DF0890718C42"]] }, zones: { "example.fr": ["ns1.registrar.test.", "ns2.registrar.test."] } });
    const signed = await facade.cut("App.Example.fr", { env });
    check("a delegation the registry signs (a DS at the parent): said, with its DS, for a subdomain's apex too", signed.dnssec?.signed === true && signed.dnssec.ds.length === 1 && signed.dnssec.ds[0].startsWith("2371 13 2"), JSON.stringify(signed.dnssec));
    doh.world({ zones: { "example.fr": ["ns1.registrar.test.", "ns2.registrar.test."] }, servfail: ["example.fr|DS"] });
    const unread = await facade.cut("example.fr", { env });
    check("... a signing that could not be read: null with its error, never \"not signed\"", unread.dnssec?.signed === null && /could not be read/.test(unread.dnssec.error ?? ""), JSON.stringify(unread.dnssec));
    doh.world({ zones: { "example.co.uk": ["ns1.registrar.test.", "ns2.registrar.test."] } });
    const uk = await facade.cut("app.example.co.uk", { env });
    check("a domain under a composed suffix: its zone read in public DNS, never its two last labels (S35, C26)", uk.apex === "example.co.uk" && uk.subdomain === true);
    doh.world({ zones: { "example.fr": ["ns1.registrar.test.", "ns2.registrar.test."] } });
    check("who serves it, among the shipped modules: none for an unknown provider", c.servedBy === null);
    check("... a module whose patterns match every nameserver is named", pub.servedBy(["a.ns.x.test", "b.ns.x.test"], [{ provider: "x", capability: "dns", meta: { servesZones: [/\.ns\.x\.test$/] } }])?.provider === "x" && pub.servedBy(["a.ns.x.test", "ns.other.test"], [{ provider: "x", capability: "dns", meta: { servesZones: [/\.ns\.x\.test$/] } }]) === null);
    doh.world({ zones: {}, servfail: ["nowhere.test|SOA"] });
    const e = await rejects(facade.cut("nowhere.test", { env }));
    check("a zone public DNS could not tell: an error, never a guess", e !== null);
    // A name that is an alias of another zone's name (a www handed to a site's host): asked for its
    // SOA, a resolver follows the alias and gives the TARGET's zone, which was taken for the name's
    // own (final review, 20/10/2026, 6.13). Its zone is its parent's.
    doh.world({ records: { "www.monsite.fr|A": [[5, "cname.host-dns.test."]] }, zones: { "monsite.fr": ["ns1.registrar.test.", "ns2.registrar.test."], "host-dns.test": ["ns1.host-dns.test."] } });
    const aliased = await facade.cut("www.monsite.fr", { env });
    check("a name that is an alias of another zone's name: its own parent's zone, never its target's (6.13)", aliased.apex === "monsite.fr" && aliased.subdomain === true && same(aliased.nameServers, ["ns1.registrar.test", "ns2.registrar.test"]), JSON.stringify(aliased));
    const aliasRelay = await facade.siteRelay("www.monsite.fr", { env });
    check("... and the audit, starting from that address, reads the mail of that zone (C20)", aliasRelay.apex === "monsite.fr" && doh.asked.includes("monsite.fr|MX") && !doh.asked.includes("host-dns.test|MX"), JSON.stringify({ aliasRelay, asked: doh.asked }));
  }

  // ── 8 bis. Whether a domain only relays its addresses (the corrective 3.4.13) ─────────
  {
    const ROUTING = { "monsite.fr|MX": [[15, "86 route1.mx.cloudflare.net."], [15, "12 route2.mx.cloudflare.net."], [15, "35 route3.mx.cloudflare.net."]] };
    doh.world({ records: ROUTING, zones: { "monsite.fr": ["ns1.registrar.test."] } });
    let r = await facade.relay("monsite.fr", { env });
    check("a domain whose mail servers are a zone host's routing: relayed, by that module, its servers by priority", r.relayed === true && r.by?.provider === "cloudflare" && same(r.mx, ["route2.mx.cloudflare.net", "route3.mx.cloudflare.net", "route1.mx.cloudflare.net"]), JSON.stringify(r));
    check("... read in public DNS alone: no zone host asked, no key", doh.asked.every((q) => q === "monsite.fr|MX"), doh.asked.join(" "));
    doh.world({ records: { "monsite.fr|MX": [[15, "10 mx1.boites.test."], [15, "20 mx2.boites.test."]] }, zones: { "monsite.fr": ["ns1.registrar.test."] } });
    r = await facade.relay("monsite.fr", { env });
    check("real mailboxes: not relayed", r.relayed === false && r.by === null && r.mx.length === 2);
    doh.world({ records: { "monsite.fr|MX": [[15, "10 route1.mx.cloudflare.net."], [15, "20 mx.boites.test."]] }, zones: { "monsite.fr": ["ns1.registrar.test."] } });
    r = await facade.relay("monsite.fr", { env });
    check("a routing server beside a mailbox of its own: not taken for relayed", r.relayed === false);
    doh.world({ zones: { "monsite.fr": ["ns1.registrar.test."] } });
    r = await facade.relay("monsite.fr", { env });
    check("no mail server at all: a reading, not relayed", r.relayed === false && r.mx.length === 0);
    doh.world({ zones: {}, servfail: ["monsite.fr|MX"] });
    const e = await rejects(facade.relay("monsite.fr", { env }));
    check("... public DNS that does not answer: an error, never \"not relayed\"", e?.code === EXIT.ERROR && /could not be read/.test(e.message));
    doh.world({ records: ROUTING, zones: { "monsite.fr": ["ns1.registrar.test."] } });
    const bad = await rejects(facade.relay("pas un domaine", { env }));
    check("... and something that is not a domain: refused before any question", bad?.code === EXIT.ERROR && doh.asked.length === 0);
  }

  // ── 8 ter. The zone host's entry in the privacy registry (lot 8, step 8i, decision C20) ───
  {
    // The zone host is a subprocessor only while its routing carries the domain's mail: its module
    // words the whole entry, the facade writes it for such a domain alone.
    const UPP = join(SCRIPTS, "update-privacy-policy.mjs");
    const REQUIRED = ["key", "name", "address", "country", "purpose", "retention", "legalBasis", "privacyUrl"];
    const complete = (e) =>
      Boolean(e) &&
      REQUIRED.every((f) => typeof e[f] === "string" && e[f].trim()) &&
      Array.isArray(e.dataTypes) && e.dataTypes.length > 0 &&
      typeof e.isEUResident === "boolean" && /^https:/.test(e.privacyUrl) && e.manuallyDeclared === true &&
      ["purpose", "retention", "legalBasis", "transferMechanism"].every((f) => typeof e.i18n?.en?.[f] === "string") && Array.isArray(e.i18n?.en?.dataTypes);
    const incomplete = [];
    for (const { provider, module } of await facade.shippedProviders()) {
      // No zone host, no entry: a module that delegates relays nobody's mail (20/11/2026).
      if (module.meta.delegates === "registrar") continue;
      const sub = await module.subprocessor({});
      if (!complete(sub?.entry) || sub.entry.key !== sub.key || sub.routedOnly !== true) incomplete.push(provider);
    }
    check("every zone host words its whole entry, in French and in English, declared by hand, for a routed domain only", incomplete.length === 0, incomplete.join(", "));

    const proj = join(WORK, "projet-8i");
    mkdirSync(join(proj, "src", "app"), { recursive: true });
    writeFileSync(join(proj, "package.json"), JSON.stringify({ name: "projet", dependencies: { next: "15.0.0" } }));
    const registry = join(proj, "src", "lib", "subprocessors.json");
    const readRegistry = () => (existsSync(registry) ? JSON.parse(readFileSync(registry, "utf8")) : []);

    // The key at hand: the routing read at the zone host itself.
    const ENTRY = { key: "memory-dns", name: "Zones en mémoire", address: "Nulle part", country: "FR", purpose: "DNS et relais du courrier", dataTypes: ["Requêtes DNS"], retention: "Aucune", legalBasis: "Exécution du contrat", isEUResident: true, transferMechanism: null, privacyUrl: "https://memory.test/privacy", manuallyDeclared: true };
    const mem = memoryDns({ zones: [{ name: "monsite.fr" }] });
    const memModule = { ...mem.module, subprocessor: async () => ({ key: "memory-dns", routedOnly: true, entry: ENTRY }) };
    let dns = await facade.openDns({ module: memModule, credential: () => "k", env, projectDir: proj });
    let r = await facade.routesMail(dns, "monsite.fr");
    check("the routing read at the zone host when the key allows: off, not routed", r.routed === false && r.read === "zone host", JSON.stringify(r));
    let w = await facade.declareSubprocessor(dns, "monsite.fr", { projectDir: proj });
    check("... and nothing written: no subprocessor for a domain whose mail it does not carry", w.applied === false && w.routed === false && /nothing was written/.test(w.reason ?? "") && !existsSync(registry), JSON.stringify(w));
    await mem.module.enableForwarding(await mem.module.zoneOf("monsite.fr"));
    r = await facade.routesMail(dns, "monsite.fr");
    check("... on: routed, read at the zone host", r.routed === true && r.read === "zone host", JSON.stringify(r));
    w = await facade.declareSubprocessor(dns, "monsite.fr", { projectDir: proj });
    check("... its entry then written by the registry's own script, whole", w.applied === true && readRegistry().some((e) => e.key === "memory-dns" && e.manuallyDeclared === true && e.name === ENTRY.name), JSON.stringify({ w, reg: readRegistry() }));

    // No key here (the collaborator's harness): the routing read in public DNS, the real module's.
    rmSync(registry, { force: true });
    // A domain whose mail another zone host routes is no subprocessor of this one.
    const keyless = memoryDns({ zones: [{ name: "monsite.fr" }] });
    const elsewhere = await facade.openDns({
      module: { ...keyless.module, subprocessor: async () => ({ key: "memory-dns", routedOnly: true, entry: ENTRY }) },
      credential: () => {
        throw new ProviderError(EXIT.NOT_CONFIGURED, "no key in this harness");
      },
      env,
      projectDir: proj,
    });
    doh.world({ records: { "monsite.fr|MX": [[15, "10 route1.mx.cloudflare.net."], [15, "20 route2.mx.cloudflare.net."]] }, zones: { "monsite.fr": ["ns1.registrar.test."] } });
    const other = await facade.declareSubprocessor(elsewhere, "monsite.fr", { projectDir: proj });
    check("a domain whose mail ANOTHER zone host routes: not this one's subprocessor, nothing written", other.applied === false && other.read === "public DNS" && /goes through/.test(other.reason ?? "") && !existsSync(registry), JSON.stringify(other));
    // ... but a zone host whose read FAILS is an error: only a key that is not there, or a closed
    // vault, sends the facade to public DNS.
    const failing = memoryDns({ zones: [{ name: "monsite.fr" }], failReads: true });
    const failingDns = await facade.openDns({ module: { ...failing.module, subprocessor: async () => ({ key: "memory-dns", routedOnly: true, entry: ENTRY }) }, credential: () => "k", env, projectDir: proj });
    doh.world({ records: { "monsite.fr|MX": [[15, "10 mx1.boites.test."]] }, zones: { "monsite.fr": ["ns1.registrar.test."] } });
    const broken = await rejects(facade.declareSubprocessor(failingDns, "monsite.fr", { projectDir: proj }));
    check("a zone host whose read fails: an error, never read again in public DNS, nothing written", broken?.code === EXIT.ERROR && /could not be read/.test(broken?.message ?? "") && !existsSync(registry) && !doh.asked.length, `${broken?.message} | ${doh.asked.join(" ")}`);
    const noKey = () => {
      throw new ProviderError(EXIT.NOT_CONFIGURED, "no key in this harness");
    };
    const router = (await facade.shippedProviders()).find((m) => Array.isArray(m.meta.forwardingMx) && m.meta.forwardingMx.some((re) => re.test("route1.mx.cloudflare.net")));
    dns = await facade.openDns({ module: router.module, credential: noKey, env, projectDir: proj });
    doh.world({ records: { "monsite.fr|MX": [[15, "10 route1.mx.cloudflare.net."], [15, "20 route2.mx.cloudflare.net."]] }, zones: { "monsite.fr": ["ns1.registrar.test."] } });
    r = await facade.routesMail(dns, "monsite.fr");
    check("without the key: the routing read in public DNS, routed", r.routed === true && r.read === "public DNS", JSON.stringify(r));
    w = await facade.declareSubprocessor(dns, "monsite.fr", { projectDir: proj });
    check("... and its entry written as its module words it", w.applied === true && readRegistry().some((e) => e.key === w.key && e.manuallyDeclared === true && Boolean(e.i18n?.en)), JSON.stringify(w));
    rmSync(registry, { force: true });
    // The harness's OWN reader of the zone host's key (final review, 20/10/2026): a collaborator's never
    // holds one, and says so with a 6, which the routing took for an error; only a harness that keeps
    // the key nowhere is played here (any other would open the vault).
    if (creds.KEPT_IN === "nowhere") {
      const own = await facade.openDns({ module: router.module, env, projectDir: proj });
      // A refusal is said by its check, never as a crash of the recette.
      const settle = async (p) => {
        try {
          return await p;
        } catch (e) {
          return { refused: e?.message ?? String(e), code: e?.code ?? null };
        }
      };
      r = await settle(facade.routesMail(own, "monsite.fr"));
      check("a collaborator's own key reader (it never holds the key, 7): the routing read in public DNS, routed", r.routed === true && r.read === "public DNS", JSON.stringify(r));
      w = await settle(facade.declareSubprocessor(own, "monsite.fr", { projectDir: proj }));
      check("... and the entry written, the one gesture its audit gives (subprocessor --apply)", w.applied === true && readRegistry().some((e) => e.key === w.key), JSON.stringify(w));
      rmSync(registry, { force: true });
    }
    doh.world({ records: { "monsite.fr|MX": [[15, "10 mx1.boites.test."]] }, zones: { "monsite.fr": ["ns1.registrar.test."] } });
    w = await facade.declareSubprocessor(dns, "monsite.fr", { projectDir: proj });
    check("... real mailboxes: not routed, nothing written", w.applied === false && w.read === "public DNS" && !existsSync(registry), JSON.stringify(w));
    doh.world({ zones: {}, servfail: ["monsite.fr|MX"] });
    const failed = await rejects(facade.declareSubprocessor(dns, "monsite.fr", { projectDir: proj }));
    check("... public DNS that does not answer: an error, nothing written, never \"not routed\"", failed?.code === EXIT.ERROR && !existsSync(registry), failed?.message);

    // The catalogue gives the key up, and names the facade that writes the entry.
    const refused = spawnSync(process.execPath, [UPP, "--add", w.key], { cwd: proj, encoding: "utf8" });
    check("the registry's catalogue refuses the zone host's key, and names the zone facade", refused.status !== 0 && /dns\.mjs subprocessor --apply --domain/.test(refused.stderr) && !existsSync(registry), String(refused.stderr).slice(0, 300));

    // No skill reads the key to add it from the catalogue any more: the facade writes the entry.
    const skillsDir = join(SCRIPTS, "..", "skills");
    const oldWay = [];
    const newWay = [];
    for (const s of readdirSync(skillsDir)) {
      const f = join(skillsDir, s, "SKILL.md");
      if (!existsSync(f)) continue;
      const t = readFileSync(f, "utf8");
      if (/(?:\$DNS"?|dns\.mjs"?)\s+subprocessor\b[^\n]*\|\s*node -e/.test(t)) oldWay.push(s);
      if (/(?:\$DNS"?|dns\.mjs"?)\s+subprocessor --apply --domain /.test(t)) newWay.push(s);
    }
    check("no skill reads the zone host's key to add it from the catalogue any more", oldWay.length === 0, oldWay.join(", "));
    const routes = existsSync(join(skillsDir, "new-email-address", "SKILL.md"));
    check("... the skill that routes an address writes its entry through the facade, for that domain", !routes || newWay.includes("new-email-address"), newWay.join(", "));
    doh.world({});
  }

  // ── 8 quater. One resolver's absence is not the name's (lot 8, step 8l) ─────────────────────
  // The two real resolvers, answered by a stand-in of fetch: nothing reaches the network.
  {
    const real = globalThis.fetch;
    const hosts = [];
    globalThis.fetch = async (url) => {
      const u = new URL(String(url));
      hosts.push(u.host);
      const served = u.host === "dns.nextdns.io" && u.searchParams.get("name") === "blog.example.fr" && u.searchParams.get("type") === "A";
      const body = served ? { Status: 0, Answer: [{ name: "blog.example.fr.", type: 1, TTL: 300, data: "192.0.2.10" }] } : { Status: 3 };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/dns-json" } });
    };
    try {
      const open = { ...process.env };
      delete open.HYPERVIBE_DOH_URL;
      const first = await pub.ask("blog.example.fr", "A", { env: open });
      const every = await pub.askEverywhere("blog.example.fr", "A", { env: open });
      check("a record one resolver serves while another still says the name absent: kept (8l: a cache answered NXDOMAIN minutes after the name was made)", first.ok && first.records.length === 0 && every.ok && every.records.length === 1 && every.records[0].content === "192.0.2.10" && hosts.includes("dns.google") && hosts.includes("dns.nextdns.io"));
      const s = await pub.survey("example.fr", { env: open });
      check("... and the survey a nameserver switch relies on finds it", s.ok && s.names.some((r) => r.name === "blog.example.fr" && r.content === "192.0.2.10"), JSON.stringify(s.names));
      const none = await pub.askEverywhere("rien.example.fr", "A", { env: open });
      check("... an absence every resolver says is an absence", none.ok && none.records.length === 0);
    } finally {
      globalThis.fetch = real;
    }
  }

  // ── 8 quinquies. Where an absence decides, every resolver is asked (final review, 6.31) ─────
  // The two real resolvers, answered by a stand-in of fetch: one still serves a DS, or the routing's
  // mail servers, that the other says absent; then the first is down while the second finds nothing.
  {
    const real = globalThis.fetch;
    const urls = [];
    let firstDown = false;
    globalThis.fetch = async (url) => {
      const u = new URL(String(url));
      urls.push(u);
      const name = u.searchParams.get("name");
      const type = u.searchParams.get("type");
      if (firstDown && u.host === "dns.google") return new Response("", { status: 503 });
      const second = u.host === "dns.nextdns.io";
      let body = { Status: 3 };
      if (second && name === "signe.example.fr" && type === "DS") body = { Status: 0, Answer: [{ name: "signe.example.fr.", type: 43, TTL: 300, data: "2371 13 2 1F987CC6583E92DF0890718C42" }] };
      if (second && name === "relaye.example.fr" && type === "MX") body = { Status: 0, Answer: [{ name: "relaye.example.fr.", type: 15, TTL: 300, data: "10 route1.mx.cloudflare.net." }] };
      if (name === "signe.example.fr" && type === "SOA") body = { Status: 0, Answer: [{ name: "signe.example.fr.", type: 6, TTL: 300, data: "ns1.registrar.test. hostmaster.signe.example.fr. 1 7200 3600 1209600 300" }] };
      if (name === "signe.example.fr" && type === "NS") body = { Status: 0, Answer: [{ name: "signe.example.fr.", type: 2, TTL: 300, data: "ns1.registrar.test." }] };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/dns-json" } });
    };
    try {
      const open = { ...process.env };
      delete open.HYPERVIBE_DOH_URL;
      const ds = await pub.delegationSigning("signe.example.fr", { env: open });
      check("a DS one resolver still serves while the other says none: signed, never \"not signed\" (the nameservers would move under a signed delegation)", ds.ok && ds.signed === true && ds.ds.length === 1, JSON.stringify(ds));
      const r = await facade.relay("relaye.example.fr", { env: open });
      check("... the routing's mail servers one resolver serves: relayed (the zone host's registry entry depends on it, C20)", r.relayed === true && r.by?.provider === "cloudflare", JSON.stringify(r));
      urls.length = 0;
      const c = await pub.zoneCut("signe.example.fr", { env: open });
      await pub.delegationSigning("signe.example.fr", { env: open });
      const located = urls.filter((u) => ["SOA", "NS", "DS"].includes(u.searchParams.get("type")));
      check("the reads that locate a zone and its signing ask with DNSSEC checking disabled (cd=1), so a domain whose DNSSEC is broken still answers", c.ok && located.length >= 3 && located.every((u) => u.searchParams.get("cd") === "1"), located.map((u) => `${u.searchParams.get("type")} cd=${u.searchParams.get("cd")}`).join(" "));
      urls.length = 0;
      await pub.askEverywhere("rien.example.fr", "A", { env: open });
      check("... and the other reads do not (cd only where it serves)", urls.length > 0 && urls.every((u) => u.searchParams.get("cd") === null));
      firstDown = true;
      const gap = await pub.askEverywhere("rien.example.fr", "A", { env: open });
      check("one resolver down, the other finding nothing: unread, never an absence", gap.ok === false, JSON.stringify(gap));
      const dsGap = await pub.delegationSigning("plat.example.fr", { env: open });
      check("... a signing read so is unread, never \"not signed\"", dsGap.ok === false && /could not be read/.test(dsGap.error ?? ""), JSON.stringify(dsGap));
    } finally {
      globalThis.fetch = real;
    }
  }

  // ── 9. Public DNS is the real one unless a recette names its loopback ──────────────────
  {
    check("the resolvers: two public ones by default", same(pub.resolvers({}), ["https://dns.google/resolve", "https://dns.nextdns.io/dns-query"]));
    check("... a recette's loopback only, anything else ignored", pub.resolvers({ HYPERVIBE_DOH_URL: "https://evil.example" })[0] === "https://dns.google/resolve" && pub.resolvers({ HYPERVIBE_DOH_URL: doh.url })[0].startsWith("http://127.0.0.1:"));
  }

  // ── 9 bis. What the drift watch probes (lot 8, step 8j) ─────────────────────────────────
  {
    const sample = [{ id: "exemple", label: "Une API", url: "https://api.example.test/v1/me", expect: [401] }];
    const fine = driftProblems(sample, { hosts: ["api.example.test"] });
    check("the probes' check: a probe as a module writes it passes", fine.length === 0, fine.join("; "));
    for (const [why, probes, hosts] of [
      ["no probe at all", undefined],
      ["an empty list", []],
      ["an address that is not https", [{ ...sample[0], url: "http://api.example.test/v1/me" }]],
      ["an address at another host than the one the module drives", sample, ["api.other.test"]],
      ["no expected status", [{ ...sample[0], expect: [] }]],
      ["a key in the address", [{ ...sample[0], url: "https://api.example.test/v1/me?api_key=x" }]],
      ["a key in its headers", [{ ...sample[0], headers: { Authorization: "Bearer x" } }]],
      ["the same id twice", [sample[0], { ...sample[0] }]],
      ["a field the watch does not read", [{ ...sample[0], method: "POST" }]],
      ["a capture the watch cannot read", [{ ...sample[0], capture: [{ from: "body", as: "x" }] }]],
    ]) {
      check(`... and refuses ${why}`, driftProblems(probes, { hosts: hosts ?? ["api.example.test"] }).length > 0);
    }
    const bases = pub.resolvers({}).map((b) => new URL(b));
    const fromPublic = driftProblems(pub.DRIFT, { hosts: bases.map((u) => u.hostname) });
    check("public DNS: a probe for each resolver, at its address, asked as ask() asks", fromPublic.length === 0 && bases.every((u) => pub.DRIFT.some((p) => p.url.startsWith(`${u.href}?`) && p.headers?.accept === "application/dns-json")), fromPublic.join("; "));
    check("... the dns facade gives the watch that same list", facade.DRIFT === pub.DRIFT);
    const ids = [];
    for (const cap of ["dns", "registrar", "email"]) {
      const f = await load(`${cap}/${cap}.mjs`);
      for (const { meta } of await f.shippedProviders()) ids.push(...(meta.drift ?? []).map((p) => p.id));
      ids.push(...(f.DRIFT ?? []).map((p) => p.id));
    }
    check("an id appears once across the zone, registrar and email modules and their facades (the watch keeps its baseline under it)", ids.length > 0 && new Set(ids).size === ids.length, ids.join(", "));
    for (const cap of ["dns", "registrar", "email"]) {
      const text = readFileSync(join(SCRIPTS, cap, "contract.mjs"), "utf8");
      check(`the ${cap} contract says what a module declares for the drift watch`, text.includes("//   drift         what the drift watch probes"));
    }
  }

  // ── 10. The command line ──────────────────────────────────────────────────────────────
  {
    // Launched without blocking: the fake resolver answers from this very process.
    const run = (args) =>
      new Promise((ok) => {
        const child = spawn(process.execPath, [join(SCRIPTS, "dns", "dns.mjs"), ...args], { windowsHide: true, env: { ...env, HYPERVIBE_STACK_HOME: join(WORK, "home") } });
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
    check("providers: the shipped zone hosts and the one resolved", r.code === 0 && r.json?.ok === true && Array.isArray(r.json.providers) && typeof r.json.current?.provider === "string", r.out);
    doh.world({ zones: { "example.fr": ["ns1.registrar.test.", "ns2.registrar.test."] } });
    r = await run(["cut", "app.example.fr"]);
    check("cut: one JSON object, the zone of the name", r.code === 0 && r.json?.apex === "example.fr" && r.json.subdomain === true, r.out);
    r = await run(["cut", "pas un domaine"]);
    check("a name that is not one: exit 1, said, nothing asked", r.code === EXIT.ERROR && r.json?.ok === false && /Not a name/.test(r.json.error ?? ""), r.out);
    r = await run(["nimporte"]);
    check("an unknown verb: the usage, exit 1", r.code === EXIT.ERROR && /Usage/.test(r.json?.error ?? ""), r.out);
    r = await run(["subprocessor", "--apply"]);
    check("subprocessor --apply without --domain: refused, exit 1, before anything is read (decision C20)", r.code === EXIT.ERROR && r.json?.ok === false && /--domain/.test(r.json.error ?? ""), r.out);
  }

  // ── 11. Where this harness keeps the key ───────────────────────────────────────────────
  {
    const secret = { item: "ZONE", field: "api_token", env: ["ZONE_TOKEN"], label: "the zone host's key" };
    if (creds.KEPT_IN === "vault") {
      let read = creds.managementCredential(secret, { readVault: () => "from-vault", env: {} });
      check("in the vault: read there", read() === "from-vault");
      read = creds.managementCredential(secret, { readVault: () => { throw Object.assign(new Error("locked"), { code: EXIT.LOCKED }); }, env: { ZONE_TOKEN: "stale" } });
      let e = null;
      try {
        read();
      } catch (x) {
        e = x;
      }
      check("a closed vault is said as such, never the variable left on the machine (S3)", e?.code === EXIT.LOCKED && /vault is closed/.test(e.message) && !/stale/.test(String(e.message)));
      // Decision 7 of the final review, followed by the zone in R3: the organisation's administrator
      // never reads the module's own names, not even when the vault lacks the key; the person's
      // harness still does, for an installation that predates the vault.
      // Le nom du dossier du harnais dans la couture : le manifeste d'un harnais d'organisation porte hypervibe-code-enterprise-<h> depuis la 3.5.0.
      const admin = JSON.parse(readFileSync(join(SCRIPTS, "..", ".claude-plugin", "plugin.json"), "utf8")).name.replace(/^hypervibe-code-enterprise-/, "hypervibe-enterprise-").replace(/^hypervibe-code$/, "hypervibe") === "hypervibe-enterprise-admin";
      const previousToken = process.env.ZONE_TOKEN;
      process.env.ZONE_TOKEN = "old-install";
      read = creds.managementCredential(secret, { readVault: () => { throw Object.assign(new Error("absent"), { code: EXIT.NOT_FOUND }); }, env: { ZONE_TOKEN: "old-install" } });
      if (admin) {
        e = null;
        try {
          read();
        } catch (x) {
          e = x;
        }
        check("the organisation's administrator: never a key under the module's own names, not even when the vault lacks it: not set up (7), said where it goes (decision 7)", e?.code === EXIT.NOT_CONFIGURED && /\/start/.test(e.message) && creds.MODULE_NAMES === false, e?.message);
      } else {
        check("only a key the vault does not hold is looked for in the environment", read() === "old-install");
      }
      if (previousToken === undefined) delete process.env.ZONE_TOKEN;
      else process.env.ZONE_TOKEN = previousToken;
      read = creds.managementCredential(secret, { readVault: () => { throw Object.assign(new Error("absent"), { code: EXIT.NOT_FOUND }); }, env: {} });
      e = null;
      try {
        read();
      } catch (x) {
        e = x;
      }
      check("... and nowhere: not set up, with where to set it up", e?.code === EXIT.NOT_CONFIGURED && /\/start/.test(e.message));
      // Revue finale 6.48: nothing hands the zone host's key down (no script the dashboard runs opens
      // the zone), so a variable named like a handed-down key, left on the machine, is never read.
      read = creds.managementCredential(secret, { readVault: () => "from-vault", env: { HV_ZONE_API_TOKEN: "left-on-the-machine" } });
      check("a variable named like a key handed down (HV_ZONE_API_TOKEN) never wins over the vault: nothing hands this key down (6.48)", read() === "from-vault" && typeof creds.handDown !== "function");
    } else {
      check("a collaborator's harness keeps no zone host's key", creds.KEPT_IN === "nowhere");
      let e = null;
      try {
        creds.managementCredential(secret)();
      } catch (x) {
        e = x;
      }
      check("... asked for one, it says who holds it, with the 7 of every key its machine never holds (1.14)", e?.code === EXIT.NOT_CONFIGURED && /administrator/.test(e.message));
    }
  }
} finally {
  await doh.close();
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
  const creds = await load("dns/credentials.mjs");
  const opener = await load("dns/dns.mjs");
  let fetched = 0;
  const fetchImpl = async () => {
    fetched += 1;
    throw new Error("no network in this recette");
  };
  const dir = join(SCRIPTS, "dns", "providers");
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
      const opened = await opener.openDns({ module: mod, credential, fetchImpl });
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

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exitCode = failures ? 1 : 0;
