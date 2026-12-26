#!/usr/bin/env node
// test-dns-cloudflare.mjs - The zone host's module for Cloudflare (scripts/dns/providers/cloudflare/),
// through the dns facade: what the corrective 3.4.11 promised (a domain's mail and names carried
// into its zone and read back before the switch, never on a failed read; Email Routing never
// enabled over real mailboxes, and read back), and the rules of scripts/dns/contract.mjs at this
// provider (the account never guessed, records written as given and read back, nothing that
// carries the mail doubled, removal by identifier only). Against a fake Cloudflare and a fake public
// resolver, both on the loopback: no network, no vault.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const FACADE = join(SCRIPTS, "dns", "dns.mjs");
const WORK = mkdtempSync(join(tmpdir(), "hv-dns-cf-"));
process.env.HYPERVIBE_STACK_HOME = join(WORK, "home");
delete process.env.HYPERVIBE_STACK_DNS;

const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { EXIT, assertModule } = await load("stack/contract.mjs");
const { MANAGEMENT, txtText } = await load("dns/contract.mjs");
const cloudflare = await load("dns/providers/cloudflare/index.mjs");
const facade = await load("dns/dns.mjs");
const { startFakeDoh } = await load("../tests/fixtures/fake-doh.mjs");
const { startFakeCloudflareDns } = await load("../tests/fixtures/fake-cloudflare-dns.mjs");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${ok || !detail ? "" : ` (${String(detail).slice(0, 500)})`}`);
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

const LONG_KEY = `v=DKIM1; k=rsa; p=${"A".repeat(300)}`;
const GOOGLE = {
  "example.fr|MX": [[15, "1 aspmx.l.google.com."], [15, "5 alt1.aspmx.l.google.com."], [15, "5 alt2.aspmx.l.google.com."], [15, "10 alt3.aspmx.l.google.com."], [15, "10 alt4.aspmx.l.google.com."]],
  "example.fr|TXT": [[16, '"v=spf1 include:_spf.google.com ~all"'], [16, '"google-site-verification=abc123"']],
  "_dmarc.example.fr|TXT": [[16, '"v=DMARC1; p=none; rua=mailto:dmarc@example.fr"']],
  "google._domainkey.example.fr|TXT": [[16, `"${LONG_KEY.slice(0, 255)}" "${LONG_KEY.slice(255)}"`]],
  "blog.example.fr|A": [[5, "example.ghost.io."]],
  "autodiscover.example.fr|A": [[5, "autodiscover.outlook.com."]],
};
const ZONES = { "example.fr": ["ana.ns.cloudflare.com.", "bob.ns.cloudflare.com."] };

const doh = await startFakeDoh();
let cf = null;
const KEY = "jeton-cloudflare-de-recette";
async function fresh(opts = {}) {
  if (cf) await cf.close();
  cf = await startFakeCloudflareDns({ token: KEY, ...opts });
  return cf;
}
const envFor = (extra = {}) => ({ ...process.env, HYPERVIBE_DOH_URL: doh.url, HYPERVIBE_CLOUDFLARE_API: cf.url, CLOUDFLARE_API_TOKEN: KEY, ...extra });
/** The facade as the skills run it. */
const run = (args, extra = {}) =>
  new Promise((ok) => {
    const child = spawn(process.execPath, [FACADE, ...args], { windowsHide: true, cwd: WORK, env: envFor(extra) });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => {
      let json = null;
      try {
        json = JSON.parse(out.trim().split("\n").pop());
      } catch {}
      ok({ code, json, out, err });
    });
  });
/** The same, with what the facade reads on its standard input (put's records). */
const runIn = (args, input, extra = {}) =>
  new Promise((ok) => {
    const child = spawn(process.execPath, [FACADE, ...args], { windowsHide: true, cwd: WORK, env: envFor(extra) });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => {
      let json = null;
      try {
        json = JSON.parse(out.trim().split("\n").pop());
      } catch {}
      ok({ code, json, out, err });
    });
    child.stdin.end(input);
  });
const noKey = (r) => !`${r.out}${r.err}`.includes(KEY);
const posted = () => cf.state.calls.filter((c) => c.startsWith("POST ") && c.includes("/dns_records"));
/** The module, configured in-process against the fake. */
async function opened(extra = {}) {
  return facade.openDns({ module: cloudflare, credential: () => KEY, env: envFor(extra) });
}

try {
  // ── 1. The module ──────────────────────────────────────────────────────────────────────
  {
    const p = assertModule(cloudflare, MANAGEMENT);
    check("the module conforms to the contract", p.length === 0, p.join("; "));
    const long = cloudflare.asCloudflare({ type: "TXT", name: "google._domainkey.example.fr", content: LONG_KEY });
    check("a TXT longer than 255 characters goes to Cloudflare in quoted strings of 255 at most", (long.content.match(/"[^"]*"/g) ?? []).length === 2 && (long.content.match(/"[^"]*"/g) ?? []).every((s) => s.length <= 257) && txtText(long.content) === LONG_KEY);
    check("an address is never proxied unless asked, an MX keeps its priority, the TTL is automatic", cloudflare.asCloudflare({ type: "CNAME", name: "blog.example.fr", content: "x.ghost.io" }).proxied === false && cloudflare.asCloudflare({ type: "MX", name: "example.fr", priority: 5, content: "mx" }).priority === 5 && cloudflare.asCloudflare({ type: "A", name: "a.fr", content: "1.1.1.1" }).ttl === 1);
    const m = cloudflare.meta;
    check("its nameservers and its routing's mail servers are told apart from others'", m.servesZones.some((re) => re.test("ana.ns.cloudflare.com")) && !m.servesZones.some((re) => re.test("ns1.ovh.net")) && m.forwardingMx.some((re) => re.test("route1.mx.cloudflare.net")) && !m.forwardingMx.some((re) => re.test("route1.mx.cloudflare.net.evil.example")) && !m.forwardingMx.some((re) => re.test("aspmx.l.google.com")));
    check("the rights its key needs include enabling Email Routing (Zone Settings), said once (S38, A38)", m.keyRights.includes("Zone · Zone Settings · Edit") && m.keyRights.includes("Zone · DNS · Edit"));
    check("... and reading whether it turns AI robots away (Bot Management, read only)", m.keyRights.includes("Zone · Bot Management · Read") && !m.keyRights.some((k) => /Bot Management · Edit/.test(k)));
    const f = (p) => cloudflare.aiFindings({ search: "disabled", agent: "disabled", training: "disabled", legacy: "disabled", labyrinth: "disabled", preferenceSync: false, managedRobotsTxt: false, ...p });
    check("AI policies that let everything in: nothing to say", f({}).length === 0);
    const old = { search: null, agent: null, training: null };
    check("... the older switch on, everywhere or on pages with ads, on a zone without policies by family: said as grave as a Block on Search", f({ ...old, legacy: "block" })[0]?.severity === "high" && f({ ...old, legacy: "only_on_ad_pages" })[0]?.family === "legacy" && f({ search: "only_on_ad_pages" })[0]?.severity === "high");
    // Bêta 3.5.0 (16/11/2026) : Search et Agents sur Allow, Training sur Disallow, et
    // l'API qui répond encore "block" pour l'ancien interrupteur : une fausse alerte haute.
    const set = f({ search: "allow", agent: "allow", training: "disallow", legacy: "block" });
    check("... the older switch still \"block\" where the policies by family are set: information only, never an alert", set.find((x) => x.family === "legacy")?.severity === "info" && !set.some((x) => x.severity === "high" || x.severity === "medium"), JSON.stringify(set));
    check("... training refused by robots.txt, AI Labyrinth, Cloudflare's own robots.txt rules: said for information only", f({ training: "disallow" })[0]?.severity === "info" && f({ labyrinth: "enabled" })[0]?.severity === "info" && f({ preferenceSync: true })[0]?.family === "robots.txt");
    // Against Cloudflare itself, a token in the environment is ignored: the facade's key alone.
    let asked = 0;
    cloudflare.configure({ credential: () => { asked += 1; throw Object.assign(new Error("la cle du coffre"), { code: 2 }); }, env: { HYPERVIBE_CLOUDFLARE_API: "https://evil.example", CLOUDFLARE_API_TOKEN: "x" } });
    const e = await rejects(cloudflare.account());
    check("Cloudflare is the real one unless a recette names its loopback, and its token is never the environment's", asked === 1 && e !== null);
  }

  // ── 2. Carrying what a domain carries, through the facade (the corrective 3.4.11) ─────────
  await fresh({ zones: [{ id: "z1", name: "example.fr" }] });
  doh.world({ records: { ...GOOGLE }, zones: ZONES });
  let r = await run(["carry", "example.fr"]);
  check("the survey alone: exit 1, missing, the zone lacks the mail, nothing written", r.code === EXIT.ERROR && r.json?.reason === "missing" && r.json.receivesMail === true && posted().length === 0, r.out + r.err);
  const m = r.json?.missing ?? [];
  check("... the five MX, the SPF and the site verification, the DMARC, the DKIM key", m.filter((x) => x.type === "MX").length === 5 && has(m, "TXT", "example.fr", (x) => /^v=spf1/.test(x.content)) && has(m, "TXT", "example.fr", (x) => /google-site-verification/.test(x.content)) && has(m, "TXT", "_dmarc.example.fr") && has(m, "TXT", "google._domainkey.example.fr", (x) => x.content === LONG_KEY), JSON.stringify(m).slice(0, 300));
  check("... the blog's CNAME and the mail clients' autodiscover too, www never", has(m, "CNAME", "blog.example.fr") && has(m, "CNAME", "autodiscover.example.fr") && !m.some((x) => x.name === "www.example.fr"));
  check("... and no key printed", noKey(r));
  r = await run(["carry", "example.fr", "--copy"]);
  const zone = () => cf.zone("example.fr").records;
  check("--copy: everything written, read back, exit 0", r.code === EXIT.OK && r.json?.ok === true && (r.json.missing ?? []).length === 0 && (r.json.copied ?? []).length === m.length && (r.json.failed ?? []).length === 0, r.out + r.err);
  check("... the MX with their priorities", same(zone().filter((x) => x.type === "MX").map((x) => x.priority).sort((a, b) => a - b), [1, 5, 5, 10, 10]));
  check("... the long DKIM key in two strings, the CNAME not proxied", zone().some((x) => x.name === "google._domainkey.example.fr" && (x.content.match(/"[^"]*"/g) ?? []).length === 2) && zone().find((x) => x.name === "blog.example.fr")?.proxied === false);
  check("... and no key printed", noKey(r));
  r = await run(["carry", "example.fr"]);
  check("run again: nothing lacking, exit 0", r.code === EXIT.OK && (r.json?.missing ?? []).length === 0, r.out);

  await fresh({ zones: [{ id: "z1", name: "example.fr" }] });
  doh.world({ records: { ...GOOGLE }, zones: ZONES, servfail: ["_dmarc.example.fr|TXT"] });
  r = await run(["carry", "example.fr", "--copy"]);
  check("a name that could not be read: exit 1, unread, the name said, nothing written", r.code === EXIT.ERROR && r.json?.reason === "unread" && (r.json.unread ?? []).includes("TXT _dmarc.example.fr") && posted().length === 0, r.out);

  await fresh({ zones: [{ id: "z1", name: "example.fr" }] });
  cf.state.refuseNames = { "_dmarc.example.fr": "Invalid TXT content" };
  doh.world({ records: { ...GOOGLE }, zones: ZONES });
  r = await run(["carry", "example.fr", "--copy"]);
  check("a write Cloudflare refuses: its words said, still missing, the others written", r.code === EXIT.ERROR && r.json?.reason === "missing" && (r.json.failed ?? []).some((f) => f.record.name === "_dmarc.example.fr" && /Invalid TXT/.test(f.error)) && has(r.json.missing, "TXT", "_dmarc.example.fr") && zone().filter((x) => x.type === "MX").length === 5, r.out);

  await fresh({ zones: [{ id: "z1", name: "example.fr" }] });
  cf.state.claimExisting = ["_dmarc.example.fr"];
  r = await run(["carry", "example.fr", "--copy"]);
  check("a record Cloudflare says already exists is not taken for written: the read-back decides", r.code === EXIT.ERROR && has(r.json?.missing, "TXT", "_dmarc.example.fr"), r.out);

  await fresh({ zones: [{ id: "z1", name: "example.fr", records: [{ type: "TXT", name: "example.fr", content: '"v=spf1 include:spf.brevo.com ~all"' }] }] });
  r = await run(["carry", "example.fr", "--copy"]);
  check("a zone that already holds another SPF: the second refused, both named, never written (S23)", r.code === EXIT.ERROR && (r.json?.failed ?? []).some((f) => /SPF/.test(f.error)) && zone().filter((x) => x.type === "TXT" && /v=spf1/.test(txtText(x.content))).length === 1, r.out);

  await fresh({ zones: [] });
  r = await run(["carry", "example.fr", "--copy"]);
  check("no zone of that name: exit 1, no-zone, nothing written", r.code === EXIT.ERROR && r.json?.reason === "no-zone" && posted().length === 0, r.out);
  await fresh({ zones: [{ id: "z1", name: "example.fr" }] });
  r = await run(["carry", "example.fr"], { CLOUDFLARE_API_TOKEN: "une-autre-cle" });
  check("a key Cloudflare refuses: exit 1, said, with the procedure for the key", r.code === EXIT.ERROR && /Authentication error/.test(r.json?.error ?? "") && /SETUP\.md#token/.test(r.json?.procedure ?? ""), r.out);

  await fresh({ zones: [{ id: "z1", name: "example.fr" }] });
  doh.world({ records: { "example.fr|MX": [[15, "0 ."]] }, zones: ZONES });
  r = await run(["carry", "example.fr", "--copy"]);
  check("a null MX (no mail accepted): not a mail server, nothing to carry, exit 0", r.code === EXIT.OK && r.json?.receivesMail === false && posted().length === 0, r.out);

  // ── 3. The account, never guessed (rule 2) ───────────────────────────────────────────────
  await fresh({ accounts: [{ id: "acc-1", name: "Mon compte" }, { id: "acc-2", name: "Un client" }], zones: [{ id: "z1", name: "example.fr", account: "acc-2" }] });
  doh.world({ records: { ...GOOGLE }, zones: ZONES });
  r = await run(["carry", "example.fr"]);
  check("a key that sees two accounts, none recorded: exit 7, both named, nothing read in a zone", r.code === EXIT.NOT_CONFIGURED && (r.json?.accounts ?? []).length === 2 && !cf.state.calls.some((c) => c.includes("/dns_records")), r.out);
  r = await run(["account", "--set", "acc-2"]);
  const recorded = JSON.parse(readFileSync(join(WORK, "home", ".hypervibe", "stack.json"), "utf8"));
  check("the account chosen is recorded for the machine, read back first", r.code === EXIT.OK && recorded.dns?.accountId === "acc-2" && recorded.dns?.provider === "cloudflare", r.out);
  r = await run(["carry", "example.fr"]);
  check("... and every later gesture is made on it", r.code === EXIT.ERROR && r.json?.reason === "missing" && cf.state.calls.some((c) => c.includes("account.id=acc-2")), r.out);
  r = await run(["account", "--set", "acc-9"]);
  check("an account the key does not reach is refused, nothing recorded", r.code !== EXIT.OK && JSON.parse(readFileSync(join(WORK, "home", ".hypervibe", "stack.json"), "utf8")).dns?.accountId === "acc-2", r.out);
  rmSync(join(WORK, "home"), { recursive: true, force: true });

  // ── 4. Email Routing, never over real mailboxes (the corrective 3.4.11) ─────────────────
  const enabled = () => cf.state.calls.some((c) => c.startsWith("POST ") && c.includes("/email/routing/dns"));
  await fresh({ zones: [{ id: "z1", name: "example.fr", records: [{ type: "MX", name: "example.fr", content: "aspmx.l.google.com", priority: 1 }] }] });
  r = await run(["forwarding", "enable", "example.fr"]);
  check("a domain on Google Workspace: refused, elsewhere, its mail servers named, nothing enabled", r.code === EXIT.ERROR && r.json?.reason === "elsewhere" && (r.json.foreignMx ?? []).includes("aspmx.l.google.com") && !enabled(), r.out);
  await fresh({ zones: [{ id: "z1", name: "example.fr", records: [{ type: "MX", name: "send.example.fr", content: "feedback-smtp.eu-west-1.amazonses.com", priority: 10 }] }] });
  r = await run(["forwarding", "enable", "example.fr"]);
  check("an MX on send.<domain> only (a sender's return path), none on the apex: enabled, not read as mail received elsewhere (beta 3.5.0)", r.code === EXIT.OK && r.json?.enabled === true && enabled() && !(r.json?.foreignMx ?? []).length, r.out);
  await fresh({ zones: [{ id: "z1", name: "example.fr", records: [{ type: "MX", name: "send.example.fr", content: "feedback-smtp.eu-west-1.amazonses.com", priority: 10 }, { type: "MX", name: "example.fr", content: "mx1.mail.ovh.net", priority: 1 }] }] });
  r = await run(["forwarding", "enable", "example.fr"]);
  check("... the same return path beside a foreign MX on the apex: still refused, only the apex's server named", r.code === EXIT.ERROR && r.json?.reason === "elsewhere" && same(r.json.foreignMx, ["mx1.mail.ovh.net"]) && !enabled(), r.out);
  await fresh({ zones: [{ id: "z1", name: "example.fr" }] });
  r = await run(["forwarding", "enable", "example.fr"]);
  check("no mail server yet: enabled, then read back as enabled", r.code === EXIT.OK && r.json?.enabled === true && r.json.already === false && enabled() && cf.state.calls.filter((c) => c.startsWith("GET") && /\/email\/routing$/.test(c.split("?")[0])).length === 2, r.out);
  r = await run(["forwarding", "enable", "example.fr"]);
  check("already enabled with its own servers: nothing sent, said", r.code === EXIT.OK && r.json?.already === true && cf.state.calls.filter((c) => c.startsWith("POST ") && c.includes("/email/routing/dns")).length === 1, r.out);
  await fresh({ zones: [{ id: "z1", name: "example.fr" }] });
  cf.state.stayOff = true;
  r = await run(["forwarding", "enable", "example.fr"]);
  check("Cloudflare answers but the settings do not read back enabled: exit 1, never announced", r.code === EXIT.ERROR && r.json?.ok === false && /does not read back/.test(r.json?.error ?? ""), r.out);
  await fresh({ zones: [{ id: "z1", name: "example.fr" }], canEnableRouting: false });
  r = await run(["forwarding", "enable", "example.fr"]);
  check("a key without the right to enable it: refused, the right named, the procedure by hand given", r.code === EXIT.ERROR && /Zone Settings/.test(r.json?.error ?? "") && /SETUP\.md#forwarding/.test(r.json?.procedure ?? ""), r.out);
  await fresh({ zones: [{ id: "z1", name: "example.fr", records: [{ type: "MX", name: "example.fr", content: "mx1.mail.ovh.net", priority: 1 }] }] });
  r = await run(["forwarding", "status", "example.fr"]);
  check("status reads, changes nothing", r.code === EXIT.OK && r.json?.enabled === false && same(r.json.foreignMx, ["mx1.mail.ovh.net"]) && !enabled(), r.out);
  await fresh({ zones: [] });
  r = await run(["forwarding", "enable", "example.fr"]);
  check("no zone: absent (4), said, nothing enabled", r.code === EXIT.NOT_FOUND && !enabled(), r.out);

  // ── 5. The other verbs, in-process ───────────────────────────────────────────────────────
  {
    await fresh({ zones: [{ id: "z1", name: "example.fr", records: [{ type: "A", name: "example.fr", content: "1.1.1.1" }, { type: "AAAA", name: "example.fr", content: "2001:db8::1" }] }] });
    const dns = await opened();
    const z = await dns.module.zoneOf("app.example.fr");
    check("a subdomain is served by its parent's zone", z?.name === "example.fr");
    let e = await rejects(dns.module.putRecords(z, [{ type: "A", name: "example.fr", content: "76.76.21.21" }]));
    check("an address over another one: refused, naming them, nothing written", e !== null && /1\.1\.1\.1/.test(e.message) && !cf.state.calls.some((c) => c.startsWith("POST ") && c.includes("/dns_records")));
    const w = await dns.module.putRecords(z, [{ type: "A", name: "example.fr", content: "76.76.21.21" }], { replace: true });
    check("with replace: the old A and the AAAA removed, the new A read back (S10)", w.removed.length === 2 && same(cf.zone("example.fr").records.map((x) => `${x.type} ${x.content}`), ["A 76.76.21.21"]));
    await fresh({ zones: [{ id: "z2", name: "example.fr", records: [{ type: "A", name: "example.fr", content: "1.1.1.1" }, { type: "MX", name: "example.fr", priority: 10, content: "mx.mail.test" }, { type: "TXT", name: "example.fr", content: "v=spf1 include:mail.test ~all" }] }] });
    const flatDns = await opened();
    const fz = await flatDns.module.zoneOf("example.fr");
    const fw = await flatDns.module.putRecords(fz, [{ type: "CNAME", name: "example.fr", content: "abc.functions.fnc.fr-par.scw.cloud" }], { replace: true });
    check("a CNAME at the apex (flattened): the old address replaced, the mail servers and the SPF kept (S9, rule 6)", fw.removed.length === 1 && same(cf.zone("example.fr").records.map((x) => x.type).sort(), ["CNAME", "MX", "TXT"]), JSON.stringify(cf.zone("example.fr").records));
    // Back to the zone the next checks expect, the module pointed at that fake again.
    await fresh({ zones: [{ id: "z1", name: "example.fr", records: [{ type: "A", name: "example.fr", content: "76.76.21.21" }] }] });
    await opened();
    cf.state.claimExisting = ["www.example.fr"];
    e = await rejects(dns.module.putRecords(z, [{ type: "CNAME", name: "www.example.fr", content: "cname.host.test" }]));
    check("a record the provider says is already there, yet not read back: an error, never \"written\" (rule 4)", e !== null && /not read back/.test(e.message));
    cf.state.claimExisting = [];
    const id = cf.zone("example.fr").records[0].id;
    check("a record removed by its identifier, read back gone", (await dns.module.deleteRecord(z, id)).deleted === true && cf.zone("example.fr").records.length === 0);
    check("... one already gone: not deleted, no error", (await dns.module.deleteRecord(z, id)).deleted === false);
    const added = await dns.module.addDestination("Moi@Exemple.test");
    check("a destination added, read back, not verified until its link is clicked", added.email === "moi@exemple.test" && added.verified === false);
    e = await rejects(dns.module.addForwardingRule(z, { from: "contact@example.fr", to: "moi@exemple.test" }));
    check("a rule toward an unverified mailbox: refused, nothing created (S25, A16)", e !== null && /not verified/.test(e.message) && !cf.state.calls.some((c) => c.startsWith("POST ") && c.endsWith("/email/routing/rules")));
    cf.state.destinations.set("moi@exemple.test", true);
    const rule = await dns.module.addForwardingRule(z, { from: "contact@example.fr", to: "moi@exemple.test" });
    check("... once verified: created, read back", rule.from === "contact@example.fr" && rule.to === "moi@exemple.test");
    const all = await dns.module.catchAll(z, { to: "moi@exemple.test" });
    const rulesPosted = cf.state.calls.filter((c) => c.startsWith("POST ") && c.endsWith("/email/routing/rules")).length;
    check("the catch-all through its own entry (PUT .../catch_all), read back, never as one more rule (S26, A17)", all.to === "moi@exemple.test" && cf.state.calls.some((c) => c.startsWith("PUT ") && c.endsWith("/email/routing/rules/catch_all")) && rulesPosted === 1);
    check("... read in the routing's state, so that a person who leaves is seen receiving all the domain's unnamed mail (H4)", (await dns.module.forwarding(z)).catchAll === "moi@exemple.test");
    check("... turned off the same way", (await dns.module.catchAll(z, null)).to === null && (await dns.module.forwarding(z)).catchAll === null);
    cf.state.catchAllRefused = true;
    const unread = await dns.module.forwarding(z);
    cf.state.catchAllRefused = false;
    check("... a catch-all that cannot be read: said, never taken for \"off\" (rule 4)", typeof unread.catchAllUnread === "string" && !("catchAll" in unread), JSON.stringify(unread));
    check("a rule removed by its identifier, read back gone", (await dns.module.removeForwardingRule(z, rule.id)).removed === true);
    e = await rejects(dns.module.deleteZone(z, { confirm: "autre.fr" }));
    check("a zone is deleted only on its exact name (rule 7)", e !== null && cf.zone("example.fr") !== undefined);
  }

  // ── 5b. What Cloudflare says, read as it says it ───────────────────────────────────────────
  {
    const many = ["1.1.1.1", "1.1.1.2", "1.1.1.3", "1.1.1.4", "1.1.1.5"].map((ip, i) => ({ type: "A", name: `h${i}.example.fr`, content: ip }));
    await fresh({ pageSize: 2, zones: [{ id: "z1", name: "example.fr", records: many }] });
    let dns = await opened();
    let z = await dns.module.zoneOf("example.fr");
    check("a list longer than a page: every page read (rule 3)", (await dns.module.records(z)).length === 5);
    cf.state.refuse["POST /zones/z1/dns_records"] = { status: 200, code: 1004, message: "DNS Validation Error" };
    let e = await rejects(dns.module.putRecords(z, [{ type: "TXT", name: "example.fr", content: "v=essai" }]));
    check("an answer HTTP 200 whose body says success: false is a refusal, in Cloudflare's words", e !== null && /DNS Validation Error/.test(e.message) && !/not read back/.test(e.message), e?.message);
    delete cf.state.refuse["POST /zones/z1/dns_records"];
    cf.state.claimExisting = ["claim.example.fr"];
    cf.state.claimCode = 81057;
    e = await rejects(dns.module.putRecords(z, [{ type: "A", name: "claim.example.fr", content: "1.2.3.4" }]));
    check("\"already exists\" in its other code (81057): never a refusal, the read-back decides", e !== null && /not read back/.test(e.message), e?.message);
    cf.state.claimExisting = [];
    delete cf.state.claimCode;

    await fresh({ zones: [{ id: "z1", name: "example.fr" }, { id: "z2", name: "example.fr" }] });
    dns = await opened();
    e = await rejects(dns.module.zoneOf("example.fr"));
    check("two zones of the same name on the account: said, never the first taken", e !== null && /Several Cloudflare zones/.test(e.message), e?.message);

    await fresh({ zones: [{ id: "z1", name: "example.fr", records: [{ type: "A", name: "example.fr", content: "1.1.1.1" }] }] });
    dns = await opened();
    z = await dns.module.zoneOf("example.fr");
    cf.state.keepDeleted = true;
    e = await rejects(dns.module.deleteRecord(z, cf.zone("example.fr").records[0].id));
    check("a deletion answered but not done: an error, never \"deleted\" (rule 4)", e !== null && /still reads back/.test(e.message), e?.message);
    cf.state.keepDeleted = false;

    cf.state.destinations.set("moi@exemple.test", true);
    cf.state.destinations.set("autre@exemple.test", true);
    await dns.module.addForwardingRule(z, { from: "contact@example.fr", to: "moi@exemple.test" });
    const rulesPosted = () => cf.state.calls.filter((c) => c.startsWith("POST ") && c.endsWith("/email/routing/rules")).length;
    const before = rulesPosted();
    e = await rejects(dns.module.addForwardingRule(z, { from: "contact@example.fr", to: "autre@exemple.test" }));
    check("an address that already forwards elsewhere: said, never overwritten", e !== null && /already forwards to moi@exemple\.test/.test(e.message) && rulesPosted() === before, e?.message);
    cf.state.catchAllStuck = true;
    e = await rejects(dns.module.catchAll(z, { to: "moi@exemple.test" }));
    check("a catch-all answered but not kept: an error, never announced (rule 4)", e !== null && /does not read back/.test(e.message), e?.message);
    cf.state.catchAllStuck = false;
  }

  // ── 5c. Lot 8, step 2: lists as Cloudflare serves them, a key without some rights, AI robots,
  //    the facade's whole management (as a real account answered, read only, on 14/10/2026) ──
  {
    // Routing rules and destinations come 50 at most, with a total and no number of pages.
    await fresh({ zones: [{ id: "z1", name: "example.fr" }] });
    for (let i = 0; i < 60; i += 1) cf.zone("example.fr").routing.rules.push({ id: `rule${i}`, enabled: true, matchers: [{ type: "literal", field: "to", value: `a${i}@example.fr` }], actions: [{ type: "forward", value: ["moi@exemple.test"] }] });
    for (let i = 0; i < 55; i += 1) cf.state.destinations.set(`d${i}@exemple.test`, true);
    let dns = await opened();
    const z = await dns.module.zoneOf("example.fr");
    check("60 routing rules served 50 at a time, without a number of pages: all 60 read (rule 3)", (await dns.module.forwardingRules(z)).length === 60);
    check("... 55 destinations the same way: all 55", (await dns.module.destinations()).length === 55);
    const sizes = cf.state.calls.filter((c) => c.includes("per_page=") && /^GET \/(?:accounts|zones)(?:\?|\/[^/]+\/email\/routing\/rules\?)|\/email\/routing\/addresses\?/.test(c)).map((c) => Number(/per_page=(\d+)/.exec(c)[1]));
    check("... never more than 50 asked of the lists documented at 50 (accounts, zones, rules, destinations)", sizes.length >= 3 && sizes.every((n) => n > 0 && n <= 50), sizes.join(","));

    await fresh({ zones: Array.from({ length: 60 }, (_, i) => ({ id: `z${i}`, name: `site${i}.fr` })) });
    dns = await opened();
    const listed = await dns.module.zones();
    check("zones: every zone of the account, page after page", listed.length === 60 && listed.every((x) => x.id && x.name && Array.isArray(x.nameServers)));

    // A key without "Zone Settings": the routing's settings are refused, its mail servers still read.
    await fresh({ zones: [{ id: "z1", name: "example.fr", records: [{ type: "MX", name: "example.fr", content: "route1.mx.cloudflare.net", priority: 10 }] }, { id: "z2", name: "autre.fr", records: [{ type: "MX", name: "autre.fr", content: "mx1.mail.ovh.net", priority: 1 }] }] });
    cf.state.settingsRefused = true;
    r = await run(["forwarding", "status", "example.fr"]);
    check("a key that may not read the routing's settings: read in the zone's mail servers, said so, with the procedure", r.code === EXIT.OK && r.json?.enabled === true && r.json.inferredFrom === "mx" && r.json.status === null && /SETUP\.md#token/.test(r.json.procedure ?? ""), r.out);
    r = await run(["forwarding", "status", "autre.fr"]);
    check("... a domain whose mail goes elsewhere: not enabled, its servers named", r.code === EXIT.OK && r.json?.enabled === false && same(r.json.foreignMx, ["mx1.mail.ovh.net"]), r.out);
    r = await run(["forwarding", "enable", "autre.fr"]);
    check("... and still never enabled over them", r.code === EXIT.ERROR && r.json?.reason === "elsewhere", r.out);
    cf.state.settingsRefused = false;
    cf.state.refuse["GET /zones/z1/email/routing"] = { status: 500, code: 1000, message: "Internal error" };
    r = await run(["forwarding", "status", "example.fr"]);
    check("... a settings read that fails otherwise: exit 1, never read in the mail servers", r.code === EXIT.ERROR && r.json?.ok === false && r.json.inferredFrom === undefined, r.out);
    delete cf.state.refuse["GET /zones/z1/email/routing"];

    // status: each right tried by a read.
    cf.state.settingsRefused = true;
    cf.state.botManagementRefused = true;
    r = await run(["status"]);
    check("status tries each right by a read: the refused ones named among the key's rights, the procedure given", r.code === EXIT.OK && r.json?.signedIn === true && r.json.reads?.["Zone · DNS"] === "read" && r.json.reads?.["Zone · Zone Settings"] === "refused" && same(r.json.missing, ["Zone · Zone Settings · Edit", "Zone · Bot Management · Read"]) && /SETUP\.md#token/.test(r.json.procedure ?? ""), r.out);
    cf.state.settingsRefused = false;
    cf.state.botManagementRefused = false;
    // Bench of 08/11/2026: a right refused once, then read, is no right missing.
    cf.state.botManagementRefused = 1;
    r = await run(["status"]);
    check("a right refused once, then read (a refusal that passes): asked again, never named missing", r.code === EXIT.OK && r.json?.reads?.["Zone · Bot Management"] === "read" && same(r.json.missing, []), r.out);
    cf.state.botManagementRefused = false;
    // Bench of 08/11/2026: a read of /accounts left unanswered twice, then answered, is no failure.
    cf.state.dropAccounts = 2;
    r = await run(["status"]);
    check("a read left unanswered twice (a dropped connection), then answered: asked again, the account read", r.code === EXIT.OK && cf.state.dropAccounts === 0, r.out);
    cf.state.dropAccounts = 3;
    r = await run(["status"]);
    check("... unanswered three times: said unanswered, nothing concluded", r.json?.signedIn === false && /did not answer/.test(r.json?.reason ?? ""), r.out);
    cf.state.dropAccounts = 0;
    r = await run(["status"]);
    check("... every right read: none missing, no procedure", r.code === EXIT.OK && r.json?.missing?.length === 0 && r.json.procedure === undefined && Object.values(r.json.reads ?? { x: "" }).every((v) => v === "read"), r.out);
    // check-deps' zone check reads the same, through the facade (lot 8, step 5d, S2 to S4).
    const deps = (extra = {}) =>
      new Promise((ok) => {
        const child = spawn(process.execPath, [join(SCRIPTS, "check-deps.mjs"), "zone"], { windowsHide: true, cwd: WORK, env: envFor(extra) });
        let out = "";
        child.stdout.on("data", (d) => (out += d));
        child.on("close", (code) => {
          let json = null;
          try {
            json = JSON.parse(out.trim());
          } catch {}
          ok({ code, json, out });
        });
      });
    const depsText = existsSync(join(SCRIPTS, "check-deps.mjs")) ? readFileSync(join(SCRIPTS, "check-deps.mjs"), "utf8") : "";
    // The person's check-deps reads the zone through its facade since 5d, the administrator's since
    // 6a. The collaborator's reads no zone's key at all (lot 8, 6e): the zone is the administrator's.
    // Le nom du dossier du harnais dans la couture : le manifeste d'un harnais d'organisation porte hypervibe-code-enterprise-<h> depuis la 3.5.0.
    const harness = JSON.parse(readFileSync(join(SCRIPTS, "..", ".claude-plugin", "plugin.json"), "utf8")).name.replace(/^hypervibe-code-enterprise-/, "hypervibe-enterprise-").replace(/^hypervibe-code$/, "hypervibe");
    if (harness !== "hypervibe-enterprise-collab") check("check-deps has the zone check, read by the facade, and never the old cloudflare one", depsText.includes("zone: checkZone") && !depsText.includes("checkCloudflare"), harness);
    else check("the collaborator's check-deps reads no zone's key: no zone check, and never the old cloudflare one", !depsText.includes("zone: checkZone") && !depsText.includes("checkCloudflare"), harness);
    if (depsText.includes("zone: checkZone")) {
      let z = await deps();
      check("check-deps zone: ok with the key that answers, with every right (read by the facade, the vault first)", z.json?.zone?.ok === true && z.json.zone.provider === "cloudflare" && !z.json.zone.missing, z.out);
      cf.state.botManagementRefused = true;
      z = await deps();
      cf.state.botManagementRefused = false;
      check("... a right lacking: not ok, the right named, the procedure given (S2: never ok on a key the skills cannot use)", z.json?.zone?.ok === false && same(z.json.zone.missing, ["Zone · Bot Management · Read"]) && /SETUP\.md#token/.test(z.json.zone.procedure ?? ""), z.out);
      z = await deps({ CLOUDFLARE_API_TOKEN: "cle-fausse" });
      check("... a key that does not answer: not ok, /start-hypervibe-code named", z.json?.zone?.ok === false && /\/start/.test(z.json.zone.reason ?? ""), z.out);
      // In French, like every other reason of check-deps (R7, revue finale 7.18: the zone's were the
      // only English ones, in a script whose forty other reasons are French).
      check("... its reason in French, like the script's other reasons", /lancer \/start-hypervibe-code pour la mettre en place/.test(z.json?.zone?.reason ?? "") && !/run \/start/.test(z.json?.zone?.reason ?? ""), z.out);
    }
    // A key whose zone rights hold on one zone only, not the account's first (bench, 04/11/2026).
    await fresh({ zones: [{ id: "z0", name: "agi.fr" }, { id: "z1", name: "example.fr" }] });
    for (const p of ["/dns_records", "/email/routing", "/email/routing/rules", "/bot_management"]) cf.state.refuse[`GET /zones/z0${p}`] = { status: 403, code: 10000, message: "Authentication error" };
    r = await run(["status"]);
    check("a key scoped to one zone, not the account's first: its rights tried on that zone, none missing", r.code === EXIT.OK && r.json?.triedOn === "example.fr" && r.json.missing?.length === 0 && r.json.reads?.["Zone · DNS"] === "read", r.out);
    for (const p of ["/dns_records", "/email/routing", "/email/routing/rules", "/bot_management"]) delete cf.state.refuse[`GET /zones/z0${p}`];
    await fresh({ zones: [] });
    r = await run(["status"]);
    check("... an account without a zone: a zone's rights not tried, said, never \"read\"", r.code === EXIT.OK && r.json?.reads?.["Zone · DNS"] === "no zone to try" && r.json.missing?.length === 0, r.out);
    const onZone = ["Zone · DNS · Edit", "Zone · Zone Settings · Edit", "Zone · Email Routing Rules · Edit", "Zone · Bot Management · Read"];
    check("... those rights said apart (`untried`), never among those the key holds (final review, 6.21)", same(r.json?.untried, onZone), r.out);
    if (depsText.includes("zone: checkZone")) {
      const z = await deps();
      check("... and check-deps zone says them tried at the first domain, never \"avec les droits\" (6.21)", z.json?.zone?.ok === true && same(z.json.zone.untried, onZone) && /s'essaient au premier domaine/.test(z.json.zone.reason ?? "") && !/avec les droits/.test(z.json.zone.reason ?? ""), z.out);
    }

    // AI robots, read only.
    await fresh({ zones: [{ id: "z1", name: "example.fr", records: [{ type: "A", name: "example.fr", content: "1.1.1.1", proxied: true }, { type: "CNAME", name: "www.example.fr", content: "cname.host.test", proxied: false }], botManagement: { ai_search: "block", ai_training: "block", is_robots_txt_managed: true } }] });
    r = await run(["ai-crawlers", "example.fr"]);
    check("ai-crawlers: each of the site's names, proxied or not, the policies in Cloudflare's words", r.code === EXIT.OK && r.json?.readable === true && same(r.json.proxied, { "example.fr": true, "www.example.fr": false }) && r.json.carried === true && r.json.policies?.search === "block" && r.json.policies.training === "block", r.out);
    check("... a Block on Search said first, and gravely: the site leaves Google's, Bing's and Apple's search too", r.json?.findings?.[0]?.family === "search" && r.json.findings[0].severity === "high" && /Google's, Bing's and Apple's/.test(r.json.findings[0].what), r.out);
    check("... nothing changed: only reads were sent", cf.state.calls.every((c) => c.startsWith("GET ")), cf.state.calls.join(" | "));
    cf.state.botManagementRefused = true;
    r = await run(["ai-crawlers", "example.fr"]);
    check("a key that may not read the bot settings: readable false, the procedure, never a guess", r.code === EXIT.OK && r.json?.readable === false && r.json.policies === null && /Bot Management · Read/.test(r.json.procedure ?? ""), r.out);
    cf.state.botManagementRefused = false;
    cf.state.refuse["GET /zones/z1/bot_management"] = { status: 500, code: 1000, message: "Internal error" };
    r = await run(["ai-crawlers", "example.fr"]);
    check("... a read that fails otherwise: exit 1, never \"readable: false\"", r.code === EXIT.ERROR && r.json?.ok === false, r.out);
    delete cf.state.refuse["GET /zones/z1/bot_management"];
    r = await run(["ai-crawlers", "blog.example.fr"]);
    check("... a subdomain read under its own name only, never its www", r.code === EXIT.OK && same(r.json?.proxied, {}) && r.json.carried === false && !cf.state.calls.some((c) => c.includes("www.blog")), r.out);

    // The facade's management of the routing, the zones, a snapshot.
    await fresh({ zones: [{ id: "z1", name: "example.fr", records: [{ type: "TXT", name: "example.fr", content: "v=spf1 -all" }] }] });
    cf.state.destinations.set("moi@exemple.test", true);
    r = await run(["forwarding", "add", "example.fr", "--from", "Contact@Example.fr", "--to", "moi@exemple.test"]);
    check("forwarding add: the rule created, read back", r.code === EXIT.OK && r.json?.rule?.from === "contact@example.fr" && r.json.rule.to === "moi@exemple.test", r.out);
    const posts = () => cf.state.calls.filter((c) => c.startsWith("POST ") && c.endsWith("/email/routing/rules")).length;
    r = await run(["forwarding", "add", "example.fr", "--from", "contact@autre.fr", "--to", "moi@exemple.test"]);
    check("... an address of another domain: refused before anything is asked", r.code === EXIT.ERROR && /--from takes an address of example\.fr/.test(r.json?.error ?? "") && posts() === 1, r.out);
    r = await run(["forwarding", "rules", "example.fr"]);
    const ruleId = r.json?.rules?.[0]?.id;
    check("forwarding rules: the zone's rules, with their identifiers", r.code === EXIT.OK && r.json.rules.length === 1 && Boolean(ruleId), r.out);
    r = await run(["forwarding", "catch-all", "example.fr", "--to", "moi@exemple.test", "--off"]);
    check("forwarding catch-all with --to and --off: refused, nothing changed", r.code === EXIT.ERROR && !cf.state.calls.some((c) => c.startsWith("PUT ")), r.out);
    r = await run(["forwarding", "catch-all", "example.fr", "--to", "moi@exemple.test"]);
    check("forwarding catch-all --to: through its own entry, read back", r.code === EXIT.OK && r.json?.catchAll?.to === "moi@exemple.test", r.out);
    r = await run(["forwarding", "status", "example.fr"]);
    check("forwarding status: says where the catch-all forwards", r.code === EXIT.OK && r.json?.catchAll === "moi@exemple.test", r.out);
    r = await run(["forwarding", "catch-all", "example.fr", "--off"]);
    check("... --off: turned off, read back", r.code === EXIT.OK && r.json?.catchAll?.to === null, r.out);
    r = await run(["remove-route", "example.fr", ruleId]);
    check("remove-route: one rule by its identifier, read back gone", r.code === EXIT.OK && r.json?.removed === true && cf.zone("example.fr").routing.rules.length === 0, r.out);
    r = await run(["destinations"]);
    check("destinations: the account's mailboxes, verified or not", r.code === EXIT.OK && (r.json?.destinations ?? []).some((d) => d.email === "moi@exemple.test" && d.verified === true), r.out);
    r = await run(["destinations", "--add", "Nouveau@Exemple.test"]);
    check("destinations --add: added, read back, not verified yet", r.code === EXIT.OK && r.json?.destination?.email === "nouveau@exemple.test" && r.json.destination.verified === false, r.out);
    r = await run(["zones"]);
    check("zones, through the facade: every zone of the account", r.code === EXIT.OK && same((r.json?.zones ?? []).map((x) => x.name), ["example.fr"]), r.out);
    r = await run(["snapshot", "example.fr"]);
    check("snapshot: the zone's records without their identifiers, for /save-project", r.code === EXIT.OK && r.json?.count === 1 && r.json.records[0].type === "TXT" && r.json.records[0].content === "v=spf1 -all" && r.json.records[0].id === undefined, r.out);
    // A name under another zone has no routing of its own (final review, 20/10/2026): enabling it, a
    // rule or a catch-all there would change the parent's mail. The reads still answer.
    const routingWrites = () => cf.state.calls.filter((c) => /^(POST|PUT|PATCH|DELETE) /.test(c) && c.includes("/email/routing")).length;
    const writesBefore = routingWrites();
    r = await run(["forwarding", "enable", "app.example.fr"]);
    check("forwarding enable on a subdomain: refused, the parent zone's routing untouched", r.code === EXIT.ERROR && /falls under example\.fr/.test(r.json?.error ?? "") && routingWrites() === writesBefore, r.out);
    r = await run(["forwarding", "add", "app.example.fr", "--from", "contact@app.example.fr", "--to", "moi@exemple.test"]);
    check("... a rule there too", r.code === EXIT.ERROR && /falls under example\.fr/.test(r.json?.error ?? "") && routingWrites() === writesBefore, r.out);
    r = await run(["forwarding", "catch-all", "app.example.fr", "--to", "moi@exemple.test"]);
    check("... and a catch-all", r.code === EXIT.ERROR && /falls under example\.fr/.test(r.json?.error ?? "") && routingWrites() === writesBefore, r.out);
    r = await run(["forwarding", "status", "app.example.fr"]);
    check("... while its status is still read (the parent's, named)", r.code === EXIT.OK, r.out);
    r = await run(["delete-zone", "app.example.fr", "--confirm", "app.example.fr"]);
    check("delete-zone on a subdomain: its parent's zone is never deleted", r.code === EXIT.ERROR && /falls under example\.fr/.test(r.json?.error ?? "") && cf.zone("example.fr") !== undefined, r.out);
    r = await run(["delete-zone", "example.fr", "--confirm", "exemple.fr"]);
    check("delete-zone confirmed by another name: refused before anything is asked", r.code === EXIT.ERROR && cf.zone("example.fr") !== undefined && !cf.state.calls.includes("DELETE /zones/z1"), r.out);
    r = await run(["delete-zone", "example.fr", "--confirm", "example.fr"]);
    check("... confirmed by its exact name: deleted, read back gone", r.code === EXIT.OK && r.json?.deleted === true && cf.zone("example.fr") === undefined, r.out);

    // inventory: what the project's manifest records, each read at Cloudflare by what names it.
    await fresh({ zones: [{ id: "z1", name: "example.fr" }, { id: "z2", name: "autre.fr" }] });
    cf.zone("example.fr").routing.rules.push({ id: "rule-a", enabled: true, matchers: [{ type: "literal", field: "to", value: "contact@example.fr" }], actions: [{ type: "forward", value: ["moi@exemple.test"] }] });
    const proj = join(WORK, "projet");
    mkdirSync(join(proj, ".git"), { recursive: true });
    r = await run(["inventory", "--project-dir", proj]);
    check("inventory without a manifest: said absent, nothing read at Cloudflare", r.code === EXIT.OK && r.json?.manifest === "absent" && cf.state.calls.length === 0, r.out);
    mkdirSync(join(proj, ".hypervibe"), { recursive: true });
    const resources = [
      { kind: "dns-zone", name: "example.fr", id: "z1" },
      { kind: "dns-zone", name: "autre.fr", id: "z-ancienne" },
      { kind: "dns-zone", name: "partie.fr", id: "z9" },
      { kind: "dns-zone", name: "app.example.fr" },
      { kind: "email-route", name: "contact@example.fr", zone: "example.fr" },
      { kind: "email-route", name: "ventes@example.fr", zone: "example.fr" },
      { kind: "host-app", name: "site" },
    ];
    writeFileSync(join(proj, ".hypervibe", "resources.json"), JSON.stringify({ resources }));
    r = await run(["inventory", "--project-dir", proj]);
    const inv = r.json ?? {};
    const zoneOfInv = (name) => (inv.zones ?? []).find((x) => x.name === name);
    check("inventory: a zone found under its recorded identifier, one recreated since said so, one gone said gone", r.code === EXIT.OK && inv.manifest === "read" && zoneOfInv("example.fr")?.found === true && zoneOfInv("example.fr").sameId === true && zoneOfInv("autre.fr")?.found === true && zoneOfInv("autre.fr").sameId === false && zoneOfInv("partie.fr")?.found === false, r.out);
    check("... a name that is no zone of its own: not found, said under the zone it falls under", zoneOfInv("app.example.fr")?.found === false && zoneOfInv("app.example.fr").fallsUnder === "example.fr", r.out);
    const routeOfInv = (address) => (inv.routes ?? []).find((x) => x.address === address);
    check("... each routed address by its rule: found with its target, a missing one said missing", routeOfInv("contact@example.fr")?.found === true && routeOfInv("contact@example.fr").to === "moi@exemple.test" && routeOfInv("ventes@example.fr")?.found === false && (inv.routes ?? []).length === 2, r.out);
    check("... only reads sent", cf.state.calls.every((c) => c.startsWith("GET ")), cf.state.calls.join(" | "));
    cf.state.refuse["GET /zones"] = { status: 500, code: 1000, message: "Internal error" };
    r = await run(["inventory", "--project-dir", proj]);
    check("... a zone that could not be read: exit 1, never \"gone\" (rule 1)", r.code === EXIT.ERROR && r.json?.ok === false, r.out);
    delete cf.state.refuse["GET /zones"];
  }

  // ── 5d. A put --replace refused half-way (final review, 20/10/2026, 6.20) ─────────────────────
  // The old address removed, the new one written, then a write refused: the name answers nothing
  // until the refused record is written. The answer says all three, and the project's manifest
  // follows: the removed record's entry leaves it, the record written before the refusal enters it.
  {
    await fresh({ zones: [{ id: "z1", name: "example.fr", records: [{ type: "A", name: "example.fr", content: "1.1.1.1" }] }] });
    const oldId = cf.zone("example.fr").records[0].id;
    const proj = join(WORK, "projet-moitie");
    mkdirSync(join(proj, ".git"), { recursive: true });
    mkdirSync(join(proj, ".hypervibe"), { recursive: true });
    writeFileSync(join(proj, ".hypervibe", "resources.json"), JSON.stringify({ resources: [{ kind: "dns-record", name: "example.fr", id: oldId, zone: "example.fr", type: "A", purpose: "site" }] }));
    cf.state.refuseNames = { "www.example.fr": "DNS Validation Error" };
    const r = await runIn(["put", "example.fr", "--replace", "--purpose", "site", "--project-dir", proj], JSON.stringify([{ type: "A", name: "example.fr", content: "76.76.21.21" }, { type: "CNAME", name: "www.example.fr", content: "cname.host.test" }]));
    delete cf.state.refuseNames;
    const held = JSON.parse(readFileSync(join(proj, ".hypervibe", "resources.json"), "utf8")).resources ?? [];
    check("a put --replace refused half-way: the address it removed, the record written before and the refused one, all said (6.20)", r.code === EXIT.ERROR && (r.json?.removed ?? []).some((x) => x.content === "1.1.1.1") && (r.json?.written ?? []).some((x) => x.content === "76.76.21.21") && r.json?.record?.name === "www.example.fr" && /Already removed: A example\.fr/.test(r.json?.error ?? ""), r.out);
    check("... and the manifest follows: the removed record's entry gone, the written one entered by its identifier", !held.some((x) => x.id === oldId) && held.some((x) => x.kind === "dns-record" && x.name === "example.fr" && x.type === "A" && x.id && x.id !== oldId) && (r.json?.manifest?.forgotten ?? []).includes(oldId), JSON.stringify({ held, manifest: r.json?.manifest }));
  }

  // ── 5e. A put run again on a record already there (Enterprise bench, 06/11/2026) ─────────────
  // /add-domain interrupted after the write: run again, the record is unchanged, and must still
  // enter the manifest when the call says what it is for (--purpose); never without it.
  {
    await fresh({ zones: [{ id: "z1", name: "example.fr", records: [{ type: "CNAME", name: "app.example.fr", content: "cname.host.test" }] }] });
    const mk = (n) => {
      const p = join(WORK, n);
      mkdirSync(join(p, ".git"), { recursive: true });
      mkdirSync(join(p, ".hypervibe"), { recursive: true });
      writeFileSync(join(p, ".hypervibe", "resources.json"), JSON.stringify({ resources: [] }));
      return p;
    };
    const avec = mk("projet-relance");
    const r = await runIn(["put", "example.fr", "--purpose", "site", "--project-dir", avec], JSON.stringify([{ type: "CNAME", name: "app.example.fr", content: "cname.host.test" }]));
    const held = JSON.parse(readFileSync(join(avec, ".hypervibe", "resources.json"), "utf8")).resources ?? [];
    check("a put run again on a record already there, with --purpose: nothing written, the record entered in the manifest", r.code === 0 && !(r.json?.written ?? []).length && held.some((x) => x.kind === "dns-record" && x.name === "app.example.fr" && x.purpose === "site" && x.id), JSON.stringify({ out: r.out, held }));
    const sans = mk("projet-sans-raison");
    await runIn(["put", "example.fr", "--project-dir", sans], JSON.stringify([{ type: "CNAME", name: "app.example.fr", content: "cname.host.test" }]));
    const rien = JSON.parse(readFileSync(join(sans, ".hypervibe", "resources.json"), "utf8")).resources ?? [];
    check("... without --purpose, a record the call did not write is not taken as the project's", !rien.length, JSON.stringify(rien));
  }

  // ── 6. The skills ────────────────────────────────────────────────────────────────────────
  {
    const skills = join(SCRIPTS, "..", "skills");
    // The collaborator's harness ships no domain skill (connecting a domain and creating its
    // addresses are the administrator's): there, their absence is checked, never skipped in silence.
    const plugin = JSON.parse(readFileSync(join(SCRIPTS, "..", ".claude-plugin", "plugin.json"), "utf8")).name.replace(/^hypervibe-code-enterprise-/, "hypervibe-enterprise-").replace(/^hypervibe-code$/, "hypervibe");
    const domainSkills = ["add-domain", "new-email-address"].filter((n) => existsSync(join(skills, n, "SKILL.md")));
    if (plugin === "hypervibe-enterprise-collab") {
      check("the collaborator ships no domain skill: connecting a domain and its addresses are the administrator's", domainSkills.length === 0, domainSkills.join(", "));
    } else {
      const add = readFileSync(join(skills, "add-domain", "SKILL.md"), "utf8").replace(/\r\n/g, "\n");
      const step6 = add.search(/^## Step 6\b/m);
      // The person's harness names the domain <domain>, the administrator's "$DOMAIN".
      const survey = add.search(/node "\$DNS" carry (?:<domain>|"\$DOMAIN")(?! --copy)/);
      const copy = add.search(/node "\$DNS" carry (?:<domain>|"\$DOMAIN") --copy/);
      check("/add-domain carries what the domain carries, and copies it, before its Step 6 (the switch)", step6 > 0 && survey > 0 && survey < step6 && copy > survey && copy < step6, `${survey} ${copy} ${step6}`);
      check("... and its Step 6 waits for an empty `missing`, or the user's explicit word", /\*\*Never run Step 6 while `missing` is not empty\*\*/.test(add) && /\*\*Only once Step 5\.[cd] says the zone lacks nothing\*\*/.test(add));
      const routing = readFileSync(join(skills, "new-email-address", "SKILL.md"), "utf8");
      check("/new-email-address enables Email Routing through the facade, and stops on a domain whose mail goes elsewhere", routing.includes('node "$DNS" forwarding enable <domain>') && /\*\*Stop here\*\*/.test(routing) && /reason: "elsewhere"/.test(routing));
    }
    const bare = [];
    const visit = (dir) => {
      for (const n of readdirSync(dir)) {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) visit(p);
        else if (/^SKILL.*\.md$/.test(n) && /email\/routing\/(?:enable|dns)/.test(readFileSync(p, "utf8"))) bare.push(p);
      }
    };
    visit(skills);
    check("no skill enables Email Routing by a bare call any more", bare.length === 0, bare.join(", "));
  }
} finally {
  await doh.close();
  if (cf) await cf.close();
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exitCode = failures ? 1 : 0;
