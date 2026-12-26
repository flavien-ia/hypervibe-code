#!/usr/bin/env node
// test-email-brevo.mjs - The Brevo module of the email capability (scripts/email/providers/brevo/),
// against a copy of Brevo's API v3 on the loopback (fixtures/fake-brevo.mjs), and the facade's
// gestures that go through it: the records published into a zone in memory (Brevo asks for its own
// DMARC), a project's sending application (22/11/2026: made, listed without its secret, revoked,
// renewed, its fallback when the route refuses), the key of the earlier kind a project may still
// hold (held-key "legacy"). Nothing reaches Brevo nor the network.
//
//   node tests/test-email-brevo.mjs

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const WORK = mkdtempSync(join(tmpdir(), "hv-brevo-"));
const HOME = join(WORK, "home");
process.env.HYPERVIBE_STACK_HOME = HOME;

const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { EXIT, assertModule, costProblems } = await load("stack/contract.mjs");
const C = await load("email/contract.mjs");
const brevo = await load("email/providers/brevo/index.mjs");
const facade = await load("email/email.mjs");
// Where a project's key is filed from this machine (the person's harness): the facade's held-key and
// its command line's project-key file there; the administrator's and the collaborator's harnesses
// file elsewhere, or never.
const filesHere = typeof (await load("email/credentials.mjs")).fileProjectKey === "function";
const { startFakeBrevo } = await load("../tests/fixtures/fake-brevo.mjs");
const { memoryDns } = await load("../tests/fixtures/dns-memory.mjs");
const { startFakeDoh } = await load("../tests/fixtures/fake-doh.mjs");

let checks = 0;
let failures = 0;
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
let n = 0;
function project(files = {}) {
  n += 1;
  const dir = join(WORK, `projet-${n}`);
  mkdirSync(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), typeof content === "string" ? content : JSON.stringify(content, null, 2));
  }
  return dir;
}

const fake = await startFakeBrevo({
  domains: [{ name: "monsite.fr", authenticated: true }, { name: "deuxcles.fr", dkimPair: true }, { name: "attente.fr", recordsOk: false }, { name: "arobase.fr", hostAt: true }],
  senders: [{ email: "contact@monsite.fr", name: "Mon site", active: true }, { email: "vieux@ailleurs.test", name: "Ancien", active: false }],
});
const wire = (credential) => brevo.configure({ credential, env: { HYPERVIBE_BREVO_API: fake.url } });

try {
  // ── 1. The module as the contract wants it ─────────────────────────────────────────────
  {
    const p = assertModule(brevo, C.MANAGEMENT);
    check("the Brevo module conforms to the contract", p.length === 0, p.join("; "));
    check("... what it costs, dated and sourced", costProblems(brevo.meta.costs).length === 0, costProblems(brevo.meta.costs).join("; "));
    check("... a project's key limited to sending, made by the harness (a sending application, 22/11/2026), its four verbs, and the fallback a person follows", brevo.meta.projectKey.level === "restricted" && brevo.meta.projectKey.sending === true && brevo.meta.projectKey.domain === false && brevo.meta.projectKey.byApi === true && ["projectKey", "projectKeys", "revokeProjectKey", "renewProjectSecret"].every((v) => typeof brevo[v] === "function") && /SETUP\.md#project-key$/.test(brevo.meta.projectKey.procedure) && /SETUP\.md#project-key-manual$/.test(brevo.meta.projectKey.fallback) && Object.keys(brevo.meta.unsupported).length === 0);
    check("... Brevo asks for its own DMARC", brevo.meta.dmarc === true);
    check("... the vault's item and the project's variables (the sender's address, never CONTACT_EMAIL: S21)", brevo.meta.secret.item === "BREVO" && brevo.meta.env.key === "BREVO_API_KEY" && brevo.meta.env.sender === "BREVO_SENDER_EMAIL" && brevo.meta.env.senderName === "BREVO_SENDER_NAME" && same(brevo.meta.env.projectKey, ["BREVO_CLIENT_ID", "BREVO_CLIENT_SECRET"]) && same(C.projectKeyVariables(brevo.meta), ["BREVO_CLIENT_ID", "BREVO_CLIENT_SECRET"]));
    check("... a project tells it by its application's variable, its key of the earlier kind, or either of its packages", brevo.meta.detect.env.includes("BREVO_CLIENT_ID") && brevo.meta.detect.env.includes("BREVO_API_KEY") && brevo.meta.detect.packages.includes("@getbrevo/brevo") && brevo.meta.detect.packages.includes("@sendinblue/client"));
    check("... and the code a project receives needs no package (fetch alone, D2)", same(brevo.meta.templates.packages, []));
    check("... one page where a person makes the account's key (S38)", brevo.meta.keysPage === "https://app.brevo.com/settings/keys/api");
    let asked = 0;
    brevo.configure({ credential: () => { asked += 1; return null; }, env: { HYPERVIBE_BREVO_API: "https://evil.example", BREVO_API_KEY: "xkeysib-x" } });
    const e = await rejects(brevo.domains());
    check("Brevo is the real one unless a recette names its loopback, and the key is never the environment's", asked === 1 && e?.code === EXIT.NOT_CONFIGURED);
    const seen = [];
    brevo.configure({ credential: () => "xkeysib-cle-de-recette", fetchImpl: async (url) => { seen.push(String(url)); return new Response(JSON.stringify({ code: "unauthorized", message: "Key not found" }), { status: 401 }); }, env: { HYPERVIBE_BREVO_API: "https://evil.example" } });
    await rejects(brevo.domains());
    check("... an address that is not the loopback is ignored: the provider's own API is the one called", seen.length >= 1 && seen.every((u) => u.startsWith("https://api.brevo.com/v3/")), seen.join(" "));
  }

  // ── 1b. A call that does not arrive (22/11/2026: the list of applications went unanswered twice
  //        from a test machine, and the project's key stayed active) ─────────────────────────
  {
    const late = (n, ok) => {
      let left = n;
      const calls = [];
      return { calls, fetchImpl: async (url, init) => { calls.push(init?.method ?? "GET"); if (left > 0) { left -= 1; throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); } return ok(); } };
    };
    let pauses = [];
    const pause = async (ms) => { pauses.push(ms); };
    let f = late(2, () => new Response("[]", { status: 200 }));
    brevo.configure({ credential: () => "xkeysib-cle-de-recette", fetchImpl: f.fetchImpl, pause });
    const listed = await brevo.projectKeys().catch((e) => e);
    check("a read that does not arrive is asked again: twice unanswered, the third answer is the one used, after the pauses said", Array.isArray(listed) && listed.length === 0 && f.calls.length === 3 && same(pauses, [...brevo.RETRY_PAUSES_MS]), JSON.stringify({ calls: f.calls, pauses, listed: String(listed) }));
    pauses = [];
    f = late(9, () => new Response("[]", { status: 200 }));
    brevo.configure({ credential: () => "xkeysib-cle-de-recette", fetchImpl: f.fetchImpl, pause });
    const never = await rejects(brevo.projectKeys());
    check("... never answered: an error that says how many tries, never \"no application\"", never?.code === EXIT.ERROR && /did not answer \(timeout, 3 tries\)/.test(never.message) && f.calls.length === 3, never?.message);
    pauses = [];
    f = late(2, () => new Response(null, { status: 204 }));
    brevo.configure({ credential: () => "xkeysib-cle-de-recette", fetchImpl: f.fetchImpl, pause });
    await brevo.revokeProjectKey("abc").catch(() => null);
    check("... a deletion is asked again too (one already done answers 404, accepted)", f.calls.filter((m) => m === "DELETE").length === 3 && pauses.length === 2, JSON.stringify(f.calls));
    pauses = [];
    f = late(1, () => new Response("{}", { status: 201 }));
    brevo.configure({ credential: () => "xkeysib-cle-de-recette", fetchImpl: f.fetchImpl, pause });
    const made = await rejects(brevo.projectKey("atelier"));
    check("... a creation is never asked again: a second POST would make a second application", made?.code === EXIT.ERROR && f.calls.length === 1 && pauses.length === 0, JSON.stringify({ calls: f.calls, message: made?.message }));
  }

  wire(() => fake.token);

  // ── 2. Domains: read by their name, every entry of their records (S24, rule 4) ──────────
  {
    check("the domains of the account, with their state", same(await brevo.domains(), [{ name: "monsite.fr", status: "verified" }, { name: "deuxcles.fr", status: "not_started" }, { name: "attente.fr", status: "not_started" }, { name: "arobase.fr", status: "not_started" }]));
    const d = await brevo.domain("monsite.fr");
    const by = Object.fromEntries(d.records.map((r) => [r.purpose, r]));
    check("a domain's records named in full: the code at the domain itself, DKIM, DMARC", by.verification?.name === "monsite.fr" && by.dkim?.name === "mail._domainkey.monsite.fr" && by.dmarc?.name === "_dmarc.monsite.fr");
    check("... each said found or not by Brevo", d.records.every((r) => r.status === "verified"));
    const two = await brevo.domain("deuxcles.fr");
    const dkims = two.records.filter((r) => r.purpose === "dkim");
    check("an account that asks for two DKIM CNAMEs: both read, none assumed", dkims.length === 2 && dkims.every((r) => r.type === "CNAME" && /^brevo[12]\._domainkey\.deuxcles\.fr$/.test(r.name)) && two.records.every((r) => r.status === "not_found"));
    check("a domain the account does not have: null, after a read that worked", (await brevo.domain("autre.fr")) === null);
    const at = await brevo.domain("arobase.fr");
    check("a host Brevo writes \"@\": the domain itself", at.records.find((r) => r.purpose === "verification")?.name === "arobase.fr");
    fake.state.notFoundOnRead = "monsite.fr";
    const nf = await rejects(brevo.domain("monsite.fr"));
    fake.state.notFoundOnRead = null;
    check("a 404 for a domain the list holds: an error, never \"absent\" (rule 4)", nf !== null && nf.code === EXIT.ERROR);
  }

  // ── 2 bis. A subdomain's records, whichever base Brevo names them against (lot 8, step 8l) ──
  {
    const fake3 = await startFakeBrevo({ domains: [{ name: "news.monsite.fr", dkimPair: true }, { name: "lettre.monsite.fr", dkimPair: true, rootRelative: true }] });
    brevo.configure({ credential: () => fake3.token, env: { HYPERVIBE_BREVO_API: fake3.url } });
    try {
      const own = await brevo.domain("news.monsite.fr");
      const ownBy = Object.fromEntries(own.records.filter((r) => r.purpose !== "dkim").map((r) => [r.purpose, r.name]));
      const ownDkim = own.records.filter((r) => r.purpose === "dkim").map((r) => r.name).sort();
      check("a subdomain named against itself: the names completed with it, as for a domain (8l)", ownBy.verification === "news.monsite.fr" && ownBy.dmarc === "_dmarc.news.monsite.fr" && same(ownDkim, ["brevo1._domainkey.news.monsite.fr", "brevo2._domainkey.news.monsite.fr"]), JSON.stringify({ ownBy, ownDkim }));
      const reg = await brevo.domain("lettre.monsite.fr");
      const regBy = Object.fromEntries(reg.records.filter((r) => r.purpose !== "dkim").map((r) => [r.purpose, r.name]));
      const regDkim = reg.records.filter((r) => r.purpose === "dkim").map((r) => r.name).sort();
      check("... named against the registered domain: completed with it, never twice (lettre.lettre.monsite.fr)", regBy.verification === "lettre.monsite.fr" && regBy.dmarc === "_dmarc.lettre.monsite.fr" && same(regDkim, ["brevo1._domainkey.lettre.monsite.fr", "brevo2._domainkey.lettre.monsite.fr"]), JSON.stringify({ regBy, regDkim }));
    } finally {
      await fake3.close();
      wire(() => fake.token);
    }
  }

  // ── 3. Created once (rule 3), authenticated, refused in Brevo's words ──────────────────
  {
    fake.state.calls.length = 0;
    let a = await brevo.addDomain("monsite.fr");
    check("a domain the account knows is found, never created twice", a.created === false && !fake.state.calls.some((c) => c.method === "POST"));
    a = await brevo.addDomain("nouveau.fr");
    check("a new one is created, its records read back by its name", a.created === true && a.records.length === 3 && fake.state.domains.has("nouveau.fr"));
    const refused = await rejects(brevo.verifyDomain("attente.fr"));
    check("records Brevo does not find yet: its refusal, with what is not found, to retry later", /could not authenticate attente\.fr yet/.test(refused?.message ?? "") && /Not found by Brevo yet/.test(refused.message) && Array.isArray(refused.records));
    const ok = await brevo.verifyDomain("nouveau.fr");
    check("records found: authenticated, read back", ok.status === "verified" && fake.state.domains.get("nouveau.fr").authenticated === true);
    check("authenticating a domain the account does not have: absent (4)", (await rejects(brevo.verifyDomain("autre.fr")))?.code === EXIT.NOT_FOUND);
  }

  // ── 4. Senders ──────────────────────────────────────────────────────────────────────────
  {
    check("the senders, as Brevo shows them: an active one can send", same(await brevo.senders(), [{ address: "contact@monsite.fr", name: "Mon site", verified: true }, { address: "vieux@ailleurs.test", name: "Ancien", verified: false }]));
    fake.state.calls.length = 0;
    let s = await brevo.addSender({ address: "contact@monsite.fr", name: "Mon site" });
    check("a sender already there is said, never added twice", s.created === false && !fake.state.calls.some((c) => c.method === "POST"));
    s = await brevo.addSender({ address: "bonjour@monsite.fr", name: "Bonjour" });
    check("an address on an authenticated domain: active at once, read back", s.created === true && s.verified === true);
    s = await brevo.addSender({ address: "moi@ailleurs.test", name: "Moi" });
    check("another one waits for the code Brevo mails, with the procedure", s.created === true && s.verified === false && /SETUP\.md#sender/.test(s.procedure ?? ""));
    const noName = await rejects(brevo.addSender({ address: "x@monsite.fr", name: " " }));
    check("a sender without a name is refused before anything is sent (Brevo refuses an empty one)", noName?.code === EXIT.ERROR && !fake.state.senders.has("x@monsite.fr"));
    const ch = await brevo.alertChannel();
    check("alert channel: the active senders and the account's own address, proposed (S27)", ch.from.includes("contact@monsite.fr") && !ch.from.includes("vieux@ailleurs.test") && same(ch.to, ["compte@recette.test"]));
  }

  // ── 5. Status, quotas, refusals ─────────────────────────────────────────────────────────
  {
    const st = await brevo.status();
    check("status: the key answers, for which account", st.signedIn === true && st.account === "Recette" && st.owner === "compte@recette.test");
    const q = await brevo.quotas({ now: new Date("2026-10-14T15:00:00Z") });
    const stats = fake.state.calls.find((c) => c.path === "/smtp/statistics/aggregatedReport");
    check("quotas: the plan as the account tells it, and what was sent today (S39, C30)", same(q.plan, [{ type: "free", credits: 287, creditsType: "sendLimit" }]) && q.sent.today === 12 && stats?.query.startDate === "2026-10-14" && stats.query.endDate === "2026-10-14");
    check("... the free plan's allowance, dated", q.allowance?.emailsPerDay === 300 && q.checked === brevo.meta.costs.checked);
    wire(() => "xkeysib-une-cle-inconnue");
    let e = await rejects(brevo.domains());
    check("a key Brevo refuses: wrong, deactivated after 90 days without a call, or deleted, with the procedure", /90 days/.test(e?.message ?? "") && /SETUP\.md#keys/.test(e?.procedure ?? ""));
    check("... status then says not signed in, with the reason", (await brevo.status()).signedIn === false);
    wire(() => fake.token);
    fake.state.ipRefused = true;
    e = await rejects(brevo.domains());
    check("an address Brevo does not know yet: named, never taken for a wrong key, with the procedure", /does not know yet \(203\.0\.113\.9\)/.test(e?.message ?? "") && !/90 days/.test(e.message) && /SETUP\.md#address/.test(e?.procedure ?? ""));
    fake.state.ipRefused = false;
    fake.state.busy = true;
    e = await rejects(brevo.senders());
    check("Brevo limits the calls (429): said, never \"no sender\"", /limits the calls/.test(e?.message ?? ""));
    fake.state.busy = false;
  }

  // ── 6. The facade: Brevo's DMARC, a project's key, the relaxation ──────────────────────
  {
    const dir = project({});
    // The process's environment, with the loopback: the relaxation is read in this recette's home.
    const e = await facade.openEmail({ provider: "brevo", projectDir: dir, credential: () => fake.token, env: { ...process.env, HYPERVIBE_BREVO_API: fake.url } });
    let zone = memoryDns({ zones: [{ name: "deuxcles.fr" }] });
    let out = await facade.publishRecords(e, { module: zone.module }, "deuxcles.fr");
    const recs = zone.zone("deuxcles.fr").records;
    check("Brevo's records written, both DKIM CNAMEs and its own DMARC among them, no observation one added", out.written.length === 4 && !out.observationDmarc && recs.some((r) => r.name === "deuxcles.fr" && /^brevo-code:/.test(r.content)) && recs.filter((r) => r.type === "CNAME").length === 2 && recs.filter((r) => r.name === "_dmarc.deuxcles.fr").length === 1);
    zone = memoryDns({ zones: [{ name: "deuxcles.fr", records: [{ type: "TXT", name: "_dmarc.deuxcles.fr", content: "v=DMARC1; p=reject" }] }] });
    out = await facade.publishRecords(e, { module: zone.module }, "deuxcles.fr");
    check("a DMARC already in the zone is kept, Brevo's not added, and said", out.keptDmarc.length === 1 && /p=reject/.test(out.keptDmarc[0].kept) && zone.zone("deuxcles.fr").records.filter((r) => r.name === "_dmarc.deuxcles.fr").length === 1 && out.written.length === 3);
    zone = memoryDns({ zones: [{ name: "monsite.fr", records: [{ type: "A", name: "monsite.fr", content: "1.2.3.4" }, { type: "TXT", name: "monsite.fr", content: "v=spf1 mx ~all" }] }] });
    out = await facade.publishRecords(e, { module: zone.module }, "monsite.fr");
    const back = zone.zone("monsite.fr").records.map((r) => ({ ...r }));
    check("a domain Brevo says authenticated whose zone lost every record: they are written again, and it is said", out.restored === true && !out.verified && out.written.length === 3 && back.length === 5, JSON.stringify(out));
    zone = memoryDns({ zones: [{ name: "monsite.fr", records: back.filter((r) => r.type !== "CNAME" && !/^v=spf1/.test(r.content)).slice(0, 2) }] });
    const held = zone.zone("monsite.fr").records.length;
    out = await facade.publishRecords(e, { module: zone.module }, "monsite.fr");
    check("... one of them there: nothing written over a working setup, what it lists said left", out.verified === true && !out.restored && out.written.length === 0 && out.left.length === 2 && zone.zone("monsite.fr").records.length === held, JSON.stringify(out));
    // A first run interrupted after writing the records, then run again (bench, 04/11/2026): the
    // records it finds in the zone enter the project's manifest too, so /delete-project sees them.
    {
      const withManifest = project({ ".hypervibe/resources.json": { version: 1, project: "deuxcles", resources: [] } });
      const eM = await facade.openEmail({ provider: "brevo", projectDir: withManifest, credential: () => fake.token, env: { ...process.env, HYPERVIBE_BREVO_API: fake.url } });
      const zM = memoryDns({ zones: [{ name: "deuxcles.fr" }] });
      await facade.publishRecords(eM, { module: zM.module }, "deuxcles.fr");
      writeFileSync(join(withManifest, ".hypervibe", "resources.json"), JSON.stringify({ version: 1, project: "deuxcles", resources: [] }));
      const again = await facade.publishRecords(eM, { module: zM.module, projectDir: withManifest }, "deuxcles.fr");
      const held = JSON.parse(readFileSync(join(withManifest, ".hypervibe", "resources.json"), "utf8")).resources.filter((r) => r.kind === "dns-record");
      check("run again over records already in the zone: nothing written twice, and each one recorded in the project's manifest", again.written.length === 0 && again.alreadyThere.length === 4 && held.length === 4 && held.filter((r) => r.type === "CNAME").length === 2, JSON.stringify(held.map((r) => r.name)));
    }
    const r = await facade.relax({ provider: "brevo", by: "moi@monsite.fr", now: new Date("2026-10-14T12:00:00Z") });
    check("the relaxation for Brevo: the condition of its fallback only, said so (22/11/2026), written and read back", r.dedicatedKeys === true && r.provider === "brevo" && /refuses to make a project's key limited to sending/.test(r.accepted) && JSON.parse(readFileSync(join(HOME, ".hypervibe", "stack.json"), "utf8")).emailRelaxation?.provider === "brevo", r.accepted);
    const still = await facade.makeProjectKey(e, "relache", { file: async () => ({ filed: [".env"] }) });
    check("... and the harness still makes the sending application: the relaxation never takes its place", Boolean(fake.state.apps.get(still.key.id)) && still.key.restricted?.sending === true);
  }

  // ── 6 bis. The corrective 3.4.13: what Brevo hands out since 16/10/2026 ─────────────────
  {
    const fake2 = await startFakeBrevo({
      domains: [
        { name: "monsite.fr", authenticated: true },
        { name: "strict.fr", dkimPair: true, dmarcPolicy: "quarantine", emptyEntry: true },
        { name: "lent.fr", dkimPair: true, authenticateAfter: 2 },
        { name: "jamais.fr", recordsOk: false },
      ],
      // An active sender at another domain: Brevo would send from it, the facade must not.
      senders: [{ email: "contact@monsite.fr", name: "Mon site", active: true }, { email: "attente@strict.fr", name: "Attente", active: false }, { email: "contact@ailleurs.test", name: "Ailleurs", active: true }],
    });
    const doh = await startFakeDoh();
    const KEY = `v=DKIM1; k=rsa; p=${"MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC".repeat(3)}AB`;
    try {
      const dir = project({});
      const e = await facade.openEmail({ provider: "brevo", projectDir: dir, credential: () => fake2.token, env: { ...process.env, HYPERVIBE_BREVO_API: fake2.url, HYPERVIBE_DOH_URL: doh.url } });
      const d = await brevo.domain("strict.fr");
      check("dkim_record null and an entry without a value: no record, the two CNAMEs read with their own type", d.records.length === 4 && d.records.filter((r) => r.type === "CNAME").length === 2 && !d.records.some((r) => r.content === ""), JSON.stringify(d.records));
      let zone = memoryDns({ zones: [{ name: "strict.fr" }] });
      let out = await facade.publishRecords(e, { module: zone.module }, "strict.fr");
      const dmarc = zone.zone("strict.fr").records.filter((r) => r.name === "_dmarc.strict.fr");
      check("a DMARC Brevo suggests at quarantine is written at p=none, its reports' address kept, and said", dmarc.length === 1 && /^v=DMARC1; p=none; rua=mailto:rua@dmarc\.brevo\.com$/.test(dmarc[0].content) && out.dmarcAtNone?.[0]?.asked.includes("p=quarantine"), JSON.stringify(out));
      check("... the rest written as Brevo asks, each with its type", out.written.length === 4 && zone.zone("strict.fr").records.filter((r) => r.type === "CNAME").length === 2);

      const pauses = [];
      let v = await facade.verifyWaiting(e, "lent.fr", { pause: async (ms) => pauses.push(ms) });
      check("verify --wait: Brevo refuses twice while the zone publishes, the third try authenticates", v.verified === true && v.attempts === 3 && v.status === "verified" && same(pauses, [15000, 30000, 30000]), JSON.stringify({ v, pauses }));
      pauses.length = 0;
      const never = await rejects(facade.verifyWaiting(e, "jamais.fr", { attempts: 3, pause: async (ms) => pauses.push(ms) }));
      check("... records never found: Brevo's words after the last try, with how long it waited", never?.code === EXIT.ERROR && /could not authenticate jamais\.fr yet/.test(never.message) && /3 tries/.test(never.message) && pauses.length === 3, never?.message);
      pauses.length = 0;
      const absent = await rejects(facade.verifyWaiting(e, "autre.fr", { pause: async (ms) => pauses.push(ms) }));
      check("... a domain the account does not have: said at once, never tried again", absent?.code === EXIT.NOT_FOUND && pauses.length === 1);

      let t = await facade.sendTest(e, { domain: "monsite.fr", from: "contact@monsite.fr", to: "moi@exemple.test" });
      const sent = fake2.state.sent.at(-1);
      check("test: one message from the domain's sender to the person's inbox, its subject carrying the code", /^[0-9a-f]{6}$/.test(t.code) && Boolean(t.messageId) && sent?.from === "contact@monsite.fr" && same(sent.to, ["moi@exemple.test"]) && sent.subject === `Hypervibe: signature test for monsite.fr (${t.code})`, JSON.stringify({ t, sent }));
      const elsewhere = await rejects(facade.sendTest(e, { domain: "monsite.fr", from: "contact@ailleurs.test", to: "moi@exemple.test" }));
      check("... never from an address outside the domain it checks, even one the provider would send from", elsewhere?.code === EXIT.ERROR && /from an address at the domain it checks/.test(elsewhere.message) && fake2.state.sent.length === 1, elsewhere?.message);
      const noTo = await rejects(facade.sendTest(e, { domain: "monsite.fr", from: "contact@monsite.fr", to: "pas-une-adresse" }));
      check("... nor to something that is not an address", noTo?.code === EXIT.ERROR && fake2.state.sent.length === 1);
      const inactive = await rejects(facade.sendTest(e, { domain: "strict.fr", from: "attente@strict.fr", to: "moi@exemple.test" }));
      check("... a sender Brevo has not validated: refused in its words", inactive?.code === EXIT.ERROR && /Sender is not valid/.test(inactive.message) && fake2.state.sent.length === 1);

      check("Brevo also signs with the account's own key, under the selector mail", brevo.meta.accountSignature?.selector === "mail" && /SETUP\.md#account-key$/.test(brevo.meta.accountSignature.procedure));
      doh.world({ records: { "mail._domainkey.monsite.fr|TXT": [[16, `"${KEY.slice(0, 120)}" "${KEY.slice(120)}"`]] } });
      let k = await facade.accountKey(e, null, "strict.fr");
      check("account-key: the key read on another verified domain of the account, never printed", k.found === true && k.from === "monsite.fr" && k.written === false && !JSON.stringify(k).includes("MIGfMA0"), JSON.stringify(k));
      zone = memoryDns({ zones: [{ name: "strict.fr" }] });
      k = await facade.accountKey(e, { module: zone.module }, "strict.fr", { publish: true });
      const at = zone.zone("strict.fr").records.filter((r) => r.name === "mail._domainkey.strict.fr");
      check("... with --publish: written under mail._domainkey of the domain, the key whole", k.written === true && at.length === 1 && at[0].type === "TXT" && at[0].content === KEY && !JSON.stringify(k).includes("MIGfMA0"), JSON.stringify(k));
      k = await facade.accountKey(e, { module: zone.module }, "strict.fr", { publish: true });
      check("... again: already there, nothing written twice", k.alreadyThere === true && zone.zone("strict.fr").records.filter((r) => r.name === "mail._domainkey.strict.fr").length === 1);
      zone = memoryDns({ zones: [{ name: "strict.fr", records: [{ type: "TXT", name: "mail._domainkey.strict.fr", content: "v=DKIM1; k=rsa; p=AUTRE" }] }] });
      const conflict = await rejects(facade.accountKey(e, { module: zone.module }, "strict.fr", { publish: true }));
      check("... another record under that name: nothing overwritten, said", conflict?.code === EXIT.ERROR && /nothing was overwritten/.test(conflict.message) && zone.zone("strict.fr").records.filter((r) => r.name === "mail._domainkey.strict.fr").length === 1);
      // The domain being set up never lends its own record: the key comes from the account's OTHER
      // verified domains (monsite.fr is verified, and is the one asked about here).
      k = await facade.accountKey(e, null, "monsite.fr");
      check("... never read on the domain being set up itself", k.found === false && !k.looked.includes("monsite.fr"), JSON.stringify(k));
      doh.world({ records: {} });
      k = await facade.accountKey(e, null, "strict.fr");
      check("... no other domain shows it: found false, the verified domains looked at named (never the one set up), with the procedure", k.found === false && same(k.looked, ["monsite.fr", "lent.fr"]) && /SETUP\.md#account-key$/.test(k.procedure ?? ""), JSON.stringify(k));
      doh.world({ servfail: ["mail._domainkey.monsite.fr|TXT"] });
      const unread = await rejects(facade.accountKey(e, null, "strict.fr"));
      check("... public DNS that does not answer: an error, never \"not found\"", unread?.code === EXIT.ERROR && /could not be read/.test(unread.message));
    } finally {
      await doh.close();
      await fake2.close();
    }
  }

  // ── 7. The command line ────────────────────────────────────────────────────────────────
  {
    const run = (args) =>
      new Promise((ok) => {
        const child = spawn(process.execPath, [join(SCRIPTS, "email", "email.mjs"), ...args], { windowsHide: true, cwd: WORK, env: { ...process.env, HYPERVIBE_BREVO_API: fake.url, BREVO_API_KEY: fake.token, HYPERVIBE_STACK_HOME: HOME } });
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
    let r = await run(["senders", "--provider", "brevo"]);
    check("senders: one JSON object, the account's key never printed", r.code === 0 && Array.isArray(r.json?.senders) && !r.out.includes(fake.token), r.out);
    r = await run(["add-sender", "--address", "x@monsite.fr", "--provider", "brevo"]);
    check("add-sender without a name: refused, nothing added", r.code === EXIT.ERROR && !fake.state.senders.has("x@monsite.fr"), r.out);
    fake.state.appStore = { status: 404, body: { error: "not found", code: "not_found" } };
    r = await run(["project-key", "boutique", "--provider", "brevo", "--project-dir", project({})]);
    fake.state.appStore = null;
    check(
      filesHere
        ? "project-key when Brevo's route refuses: not supported (6), its fallback and the procedure of a key a person makes, on the command line"
        : "project-key on the command line of a harness that files no project's key here: not supported (6), nothing asked of Brevo",
      filesHere ? r.code === EXIT.UNSUPPORTED && r.json?.fallback === "dashboard-key" && /SETUP\.md#project-key-manual/.test(r.json?.procedure ?? "") && !r.out.includes(fake.token) : r.code === EXIT.UNSUPPORTED && !r.out.includes(fake.token),
      r.out,
    );
    r = await run(["project-keys", "--provider", "brevo", "--project-dir", project({})]);
    check("project-keys on the command line: names and limits, never a secret", r.code === 0 && Array.isArray(r.json?.keys) && ![...fake.state.apps.values()].some((a) => r.out.includes(a.client_secret)), r.out);
    r = await run(["quotas", "--provider", "brevo"]);
    check("quotas: the plan as Brevo tells it", r.code === 0 && Array.isArray(r.json?.plan), r.out);
    const before = fake.state.sent.length;
    r = await run(["test", "monsite.fr", "--from", "contact@monsite.fr", "--to", "moi@exemple.test", "--provider", "brevo"]);
    check("test: the message sent, its code and messageId given, the key never printed", r.code === 0 && /^[0-9a-f]{6}$/.test(r.json?.code ?? "") && Boolean(r.json?.messageId) && fake.state.sent.length === before + 1 && !r.out.includes(fake.token), r.out);
    r = await run(["test", "monsite.fr", "--from", "contact@monsite.fr", "--provider", "brevo"]);
    check("... without the person's inbox: refused, nothing sent", r.code === EXIT.ERROR && fake.state.sent.length === before + 1, r.out);
    // Final review, 20/10/2026 (6.5): the records an answer carries reach the command line, a refusal's
    // included (the ones still missing, or the ones to create where a zone the harness cannot write lives).
    r = await run(["verify-domain", "attente.fr", "--provider", "brevo"]);
    check("a refusal that carries the domain's records relays them on the command line", r.code === EXIT.ERROR && Array.isArray(r.json?.records) && r.json.records.length > 0 && !r.out.includes(fake.token), r.out);
  }
  // ── 8. A project's sending application (22/11/2026, the email contract amended: A1 to A3, D3) ──
  {
    wire(() => fake.token);
    fake.state.tokenCalls.length = 0;
    const k = await brevo.projectKey("boutique");
    const app = fake.state.apps.get(k.key.id);
    check("an application made for the project: private, machine to machine, the sending scope alone, under the project's name", Boolean(app) && app.name === "boutique" && same(app.scopes, ["transactional.email:write"]) && k.created === true && same(k.key.restricted, { sending: true, domain: null }));
    check("... its credentials as the project files them, the secret whole", same(Object.keys(k.value), ["BREVO_CLIENT_ID", "BREVO_CLIENT_SECRET"]) && k.value.BREVO_CLIENT_ID === app.client_id && k.value.BREVO_CLIENT_SECRET === app.client_secret && !JSON.stringify(k.key).includes(app.client_secret));
    check("... and proven before it leaves: a token asked with the sending scope named", fake.state.tokenCalls.length === 1 && fake.state.tokenCalls[0].scope === "transactional.email:write" && fake.state.tokenCalls[0].clientId === app.client_id);
    const created = fake.state.calls.filter((c) => c.method === "POST" && c.path === "/app-store/apps").at(-1);
    check("... asked of Brevo as its CLI asks it", created?.body?.distribution_type === "private" && created.body.app_type === "oauth.m2m" && created.body.auth?.type === "m2m" && same(created.body.auth.scopes, ["transactional.email:write"]));
    check("a name Brevo would refuse is brought to what it accepts: 48 characters at most, its letters kept", brevo.applicationName("x".repeat(60)).length === 48 && brevo.applicationName("Café du coin !") === "Café du coin" && brevo.applicationName("a/b") === "a-b" && brevo.applicationName("") === "hypervibe-project");
    const twice = await brevo.projectKey("boutique");
    check("two applications may carry one name: each is known by its id", twice.key.id !== k.key.id && fake.state.apps.size >= 2);
    const listed = await brevo.projectKeys();
    const secrets = [...fake.state.apps.values()].map((a) => a.client_secret);
    check("the list: names and limits, NEVER a secret (Brevo's list gives them in clear)", listed.length === fake.state.apps.size && listed.every((x) => x.restricted.sending === true) && !secrets.some((sec) => JSON.stringify(listed).includes(sec)), JSON.stringify(listed).slice(0, 200));
    const renewed = await brevo.renewProjectSecret(k.key.id);
    check("renewed in place: the same application, a new secret, proven", renewed.key.id === k.key.id && renewed.value.BREVO_CLIENT_ID === k.value.BREVO_CLIENT_ID && renewed.value.BREVO_CLIENT_SECRET !== k.value.BREVO_CLIENT_SECRET && renewed.value.BREVO_CLIENT_SECRET === fake.state.apps.get(k.key.id).client_secret);
    const old = await fetch(`${fake.url}/realms/partner/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "client_credentials", client_id: k.value.BREVO_CLIENT_ID, client_secret: k.value.BREVO_CLIENT_SECRET, scope: "transactional.email:write" }).toString() });
    check("... the old secret refused at once", old.status === 401);
    let out = await brevo.revokeProjectKey(twice.key.id);
    check("revoked: deleted, then read back gone, and the hour a token lingers said", out.revoked === true && !out.wasGone && !fake.state.apps.has(twice.key.id) && /an hour/.test(out.lingering ?? ""));
    out = await brevo.revokeProjectKey(twice.key.id);
    check("... a second time: already gone, said", out.revoked === true && out.wasGone === true);

    // The fallback (A3): the route refused, said as "not supported" with the procedure of a key a person makes.
    for (const [status, body] of [[404, { error: "not found", code: "not_found" }], [405, null], [500, { message: "internal error" }], [400, { error: "please provide a valid app name", code: "invalid_parameter" }]]) {
      fake.state.appStore = { status, body };
      const e = await rejects(brevo.projectKey("repli"));
      check(`the route answers ${status}: not supported (6), fallback "dashboard-key", the manual procedure, no application left`, e?.code === EXIT.UNSUPPORTED && e.fallback === "dashboard-key" && /SETUP\.md#project-key-manual$/.test(e.procedure ?? "") && !e.keyId, e?.message);
    }
    fake.state.appStore = null;
    wire(() => "xkeysib-une-cle-inconnue");
    let e = await rejects(brevo.projectKey("repli"));
    check("the account's key refused (401): the key's refusal, never the fallback", e?.code === EXIT.ERROR && !e.fallback && /90 days/.test(e.message), e?.message);
    wire(() => fake.token);
    fake.state.busy = true;
    e = await rejects(brevo.projectKey("repli"));
    fake.state.busy = false;
    check("Brevo limits the calls (429): said, never the fallback", e?.code === EXIT.ERROR && !e.fallback && /limits the calls/.test(e.message), e?.message);

    // Made, but not as asked: the facade deletes it at once, and the fallback travels with the refusal.
    const dir = project({ ".hypervibe/resources.json": { version: 1, project: "boutique", resources: [] } });
    const eF = await facade.openEmail({ provider: "brevo", projectDir: dir, credential: () => fake.token, env: { ...process.env, HYPERVIBE_BREVO_API: fake.url } });
    for (const [what, set] of [["an answer without its secret", () => (fake.state.appShape = "no-secret")], ["a scope wider than sending", () => (fake.state.appShape = "wide-scope")], ["a token refused", () => (fake.state.tokenRefused = true)]]) {
      const before = fake.state.apps.size;
      set();
      const err = await rejects(facade.makeProjectKey(eF, "boutique", { file: async () => ({ filed: [".env"] }) }));
      fake.state.appShape = null;
      fake.state.tokenRefused = false;
      check(`an application made with ${what}: deleted at once, said, with the fallback`, err?.code === EXIT.UNSUPPORTED && err.fallback === "dashboard-key" && /revoked at once/.test(err.message) && fake.state.apps.size === before, err?.message);
    }
    const filed = [];
    const madeKey = await facade.makeProjectKey(eF, "boutique", { file: async (what) => (filed.push(what), { filed: [".env", "host"], variables: Object.keys(what.values) }) });
    check("the facade files the two variables in one gesture (A1), never in its answer", filed.length === 1 && same(Object.keys(filed[0].values), ["BREVO_CLIENT_ID", "BREVO_CLIENT_SECRET"]) && filed[0].name === undefined && !JSON.stringify(madeKey).includes(filed[0].values.BREVO_CLIENT_SECRET) && madeKey.manifest === "recorded", JSON.stringify(madeKey));
    const lost = await rejects(facade.makeProjectKey(eF, "autre", { replacing: true, file: async () => { throw new Error("the host refused"); } }));
    check("... made but not filed: deleted at once, said", /revoked at once/.test(lost?.message ?? "") && !fake.state.apps.has(lost?.keyId ?? ""), lost?.message);

    // held-key, A2: the key of the earlier kind told apart (where a project's key lives in the
    // project's environment: the person's harness; the administrator's held-email-key has its own).
    const ACCOUNT = fake.token;
    if (filesHere) {
    const held = async (envText, manifest = true) => {
      const d = project({ ".env": envText, ...(manifest ? { ".hypervibe/resources.json": { version: 1, project: "p", resources: [{ kind: "email-key", name: "p", id: "app-1", fields: { provider: "brevo" } }] } } : {}) });
      const ee = await facade.openEmail({ provider: "brevo", projectDir: d, credential: () => ACCOUNT, env: { ...process.env, HYPERVIBE_BREVO_API: fake.url } });
      return facade.heldKey(ee);
    };
    let h = await held("BREVO_CLIENT_ID=id\nBREVO_CLIENT_SECRET=secret\n");
    check("held-key: the application's two variables, recorded: own", h.holds === "own" && same(h.variables, ["BREVO_CLIENT_ID", "BREVO_CLIENT_SECRET"]), JSON.stringify(h));
    h = await held(`BREVO_API_KEY=xkeysib-faite-a-la-main\n`, false);
    check("... an API key a person made: legacy, its variable named", h.holds === "legacy" && h.legacyVariable === "BREVO_API_KEY" && h.ownAlready === false, JSON.stringify(h));
    h = await held(`BREVO_API_KEY=${ACCOUNT}\n`, false);
    check("... the account's own key: account, its variable named", h.holds === "account" && h.legacyVariable === "BREVO_API_KEY", JSON.stringify(h));
    h = await held(`BREVO_CLIENT_ID=id\nBREVO_CLIENT_SECRET=secret\nBREVO_API_KEY=xkeysib-faite-a-la-main\n`);
    check("... the application beside the old key: legacy, ownAlready (the move half done)", h.holds === "legacy" && h.ownAlready === true, JSON.stringify(h));
    h = await held("BREVO_CLIENT_ID=id\n");
    check("... one variable of two: none, the missing one named", h.holds === "none" && same(h.missing, ["BREVO_CLIENT_SECRET"]), JSON.stringify(h));
    }

    // renew-project-secret (D3): the recorded application renewed in place, the new secret filed.
    const rec = project({ ".hypervibe/resources.json": { version: 1, project: "boutique", resources: [{ kind: "email-key", name: "boutique", id: k.key.id, fields: { provider: "brevo" } }] } });
    const eR = await facade.openEmail({ provider: "brevo", projectDir: rec, credential: () => fake.token, env: { ...process.env, HYPERVIBE_BREVO_API: fake.url } });
    const filedR = [];
    const rr = await facade.renewRecordedSecret(eR, "boutique", { file: async (what) => (filedR.push(what), { filed: [".env", "host"] }) });
    check("renew-project-secret: the recorded application renewed, its new secret filed, never in the answer, the deployment asked at once", rr.key.id === k.key.id && filedR[0]?.values.BREVO_CLIENT_SECRET === fake.state.apps.get(k.key.id).client_secret && !JSON.stringify(rr).includes(filedR[0].values.BREVO_CLIENT_SECRET) && rr.siteHasIt === true && /now/.test(rr.deploy), JSON.stringify(rr));
    const two = project({ ".hypervibe/resources.json": { version: 1, project: "boutique", resources: [{ kind: "email-key", name: "boutique", id: "app-a", fields: { provider: "brevo" } }, { kind: "email-key", name: "boutique", id: "app-b", fields: { provider: "brevo" } }] } });
    const eT = await facade.openEmail({ provider: "brevo", projectDir: two, credential: () => fake.token, env: { ...process.env, HYPERVIBE_BREVO_API: fake.url } });
    const none = await rejects(facade.renewRecordedSecret(eT, "boutique", { file: async () => ({ filed: [] }) }));
    check("... a project whose manifest records several keys: refused, the older ones to revoke first", none?.code === EXIT.ERROR && /records \d+ keys/.test(none.message), none?.message);
  }

  // Final review 6.45 (21/10/2026): the text bodies of the templates split `{{` only, and `{{{` became
  // `{ {{`, still a `{{` for Brevo's templating (a message dropped in silence after a 201). Each brace
  // neutralizer the templates write is evaluated as written, on the shapes a robot sends.
  {
    const forms = [];
    for (const f of ["contact-router.ts", "auth-router-with-reset.ts"]) {
      const src = readFileSync(join(SCRIPTS, "email", "providers", "brevo", "templates", f), "utf8");
      for (const m of src.matchAll(/\.replace\(\s*\/((?:\\.|[^/\n])+)\/g,\s*"([^"]*)",?\s*\)/g)) {
        if (m[1].includes("\\{")) forms.push([f, new RegExp(m[1], "g"), m[2]]);
      }
    }
    const left = forms.filter(([, re, by]) => ["{{", "{{{", "{{{{", "a{{b}}c", "{{{{{"].some((s) => s.replace(re, by).includes("{{")));
    check(`every brace neutralizer of a Brevo template splits each pair: \`{{{\` leaves no \`{{\` (6.45, ${forms.length} found)`, forms.length >= 3 && left.length === 0, left.map(([f, re]) => `${f} ${re}`).join(" | "));
    const rule = (await brevo.rules()).rules.find((r) => r.id === "email-brevo-template-braces")?.text ?? "";
    check("... and the rule written into a project's CLAUDE.md gives that same expression (6.45)", rule.includes(".replace(/\\{(?=\\{)/g, \"{ \")") && !rule.includes(".replace(/\\{\\{/g"), rule.slice(0, 200));
  }
} finally {
  await fake.close();
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exitCode = failures ? 1 : 0;
