#!/usr/bin/env node
// test-email-resend.mjs - The Resend module of the email capability (scripts/email/providers/resend/),
// against a copy of Resend's API on the loopback (fixtures/fake-resend.mjs), and the facade's
// gestures that go through it: the records published into a zone in memory, a project's key made
// and filed without its value ever being printed. Nothing reaches Resend nor the network.
//
//   node tests/test-email-resend.mjs

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const WORK = mkdtempSync(join(tmpdir(), "hv-resend-"));
process.env.HYPERVIBE_STACK_HOME = join(WORK, "home");

const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { EXIT, assertModule, costProblems } = await load("stack/contract.mjs");
const C = await load("email/contract.mjs");
const resend = await load("email/providers/resend/index.mjs");
const facade = await load("email/email.mjs");
const creds = await load("email/credentials.mjs");
const { startFakeResend } = await load("../tests/fixtures/fake-resend.mjs");
const { memoryDns } = await load("../tests/fixtures/dns-memory.mjs");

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

// What the account sent, newest first: 3 today, 2 earlier this month, 4 the month before.
const NOW = new Date("2026-10-14T15:00:00Z");
const at = (iso) => ({ created_at: `${iso.replace("T", " ").replace("Z", "")}.123456+00` });
const EMAILS = [
  at("2026-10-14T14:00:00Z"), at("2026-10-14T09:30:00Z"), at("2026-10-14T00:05:00Z"),
  at("2026-10-09T12:00:00Z"), at("2026-10-01T00:01:00Z"),
  at("2026-09-30T23:59:00Z"), at("2026-09-20T10:00:00Z"), at("2026-09-02T10:00:00Z"), at("2026-09-01T10:00:00Z"),
];
const many = Array.from({ length: 103 }, (_, i) => ({ name: `site-${String(i).padStart(3, "0")}.fr`, status: "verified" }));
const fake = await startFakeResend({ domains: [{ name: "monsite.fr", status: "verified" }, ...many, { name: "attente.fr", status: "pending" }], emails: EMAILS, foreign: ["pris.fr"] });
const wire = (credential, extra = {}) => resend.configure({ credential, env: { HYPERVIBE_RESEND_API: fake.url }, ...extra });

try {
  // ── 1. The module as the contract wants it ─────────────────────────────────────────────
  {
    const p = assertModule(resend, C.MANAGEMENT);
    check("the Resend module conforms to the contract", p.length === 0, p.join("; "));
    check("... what it costs, dated and sourced", costProblems(resend.meta.costs).length === 0, costProblems(resend.meta.costs).join("; "));
    check("... a project's key limited to sending and to its domain, made by the harness (D1)", same(resend.meta.projectKey.level, "restricted") && resend.meta.projectKey.sending && resend.meta.projectKey.domain && resend.meta.projectKey.byApi);
    check("... no DMARC asked: the facade writes the observation one (A19)", resend.meta.dmarc === false);
    check("... the vault's item, the project's variables, the test sender", resend.meta.secret.item === "RESEND" && resend.meta.env.key === "RESEND_API_KEY" && resend.meta.env.sender === "RESEND_FROM_EMAIL" && resend.meta.env.testSender === "onboarding@resend.dev");
    check("... a project tells it by its key's variable or its package", resend.meta.detect.env.includes("RESEND_API_KEY") && resend.meta.detect.packages.includes("resend"));
    let asked = 0;
    resend.configure({ credential: () => { asked += 1; return null; }, env: { HYPERVIBE_RESEND_API: "https://evil.example", RESEND_API_KEY: "re_x" } });
    const e = await rejects(resend.domains());
    check("Resend is the real one unless a recette names its loopback, and the key is never the environment's", asked === 1 && e?.code === EXIT.NOT_CONFIGURED && /SETUP\.md#keys/.test(e.procedure ?? ""));
    const seen = [];
    resend.configure({ credential: () => "re_cle_de_recette_00000000000000", fetchImpl: async (url) => { seen.push(String(url)); return new Response(JSON.stringify({ statusCode: 401, name: "invalid_api_key", message: "API key is invalid" }), { status: 401 }); }, env: { HYPERVIBE_RESEND_API: "https://evil.example" } });
    await rejects(resend.domains());
    check("... an address that is not the loopback is ignored: the provider's own API is the one called", seen.length >= 1 && seen.every((u) => u.startsWith("https://api.resend.com/")), seen.join(" "));
  }

  wire(() => fake.token);

  // ── 2. Domains: every page, each read on its own (S24, rule 4) ─────────────────────────
  {
    fake.state.calls.length = 0;
    const list = await resend.domains();
    const pages = fake.state.calls.filter((c) => c.method === "GET" && c.path === "/domains");
    check("every domain of the account, page after page (105, served 100 at a time)", list.length === 105 && pages.length === 2 && pages[1].query.after !== undefined && pages.every((c) => c.query.limit === "100"));
    const d = await resend.domain("monsite.fr");
    const byPurpose = Object.fromEntries(d.records.map((r) => [r.purpose, r]));
    check("a domain read on its own, its records named in full", d.name === "monsite.fr" && byPurpose["return-path"]?.name === "send.monsite.fr" && byPurpose.dkim?.name === "resend._domainkey.monsite.fr");
    check("... the return path an MX with its priority, the SPF a TXT without its quotes", byPurpose["return-path"].type === "MX" && byPurpose["return-path"].priority === 10 && byPurpose.spf.type === "TXT" && byPurpose.spf.content === "v=spf1 include:amazonses.com ~all");
    check("... each with its state at Resend", d.records.every((r) => r.status === "verified"));
    check("a domain the account does not have: null, after a read that worked", (await resend.domain("autre.fr")) === null);
  }

  // ── 3. Created once (rule 3), verified, refused in its own words ───────────────────────
  {
    fake.state.calls.length = 0;
    let a = await resend.addDomain("monsite.fr");
    check("a domain the account knows is found, never created twice", a.created === false && !fake.state.calls.some((c) => c.method === "POST"));
    a = await resend.addDomain("nouveau.fr");
    const post = fake.state.calls.find((c) => c.method === "POST" && c.path === "/domains");
    check("a new one is created in the EU region, its records read back in detail", a.created === true && post?.body?.region === "eu-west-1" && a.records.length === 3 && fake.domainByName("nouveau.fr"));
    a = await resend.addDomain("envoi.monsite.fr");
    const sub = Object.fromEntries(a.records.map((r) => [r.purpose, r.name]));
    check("a subdomain's records, which Resend names against the registered domain (send.envoi): completed with it, never twice (8l: send.envoi.envoi.monsite.fr before)", sub["return-path"] === "send.envoi.monsite.fr" && sub.spf === "send.envoi.monsite.fr" && sub.dkim === "resend._domainkey.envoi.monsite.fr", JSON.stringify(sub));
    a = await resend.addDomain("send.fr");
    const sendFr = Object.fromEntries(a.records.map((r) => [r.purpose, r.name]));
    check("... and a domain whose own name starts like one of them keeps it whole", sendFr["return-path"] === "send.send.fr" && sendFr.dkim === "resend._domainkey.send.fr", JSON.stringify(sendFr));
    const taken = await rejects(resend.addDomain("pris.fr"));
    check("a domain another Resend account holds: said so, never taken for a failure of this one", /another Resend account holds it/.test(taken?.message ?? ""));
    const v = await resend.verifyDomain("attente.fr");
    check("verify: Resend asked to check again, the domain read back", v.status === "verified" && fake.state.calls.some((c) => c.method === "POST" && /\/verify$/.test(c.path)));
    check("verify a domain the account does not have: absent (4)", (await rejects(resend.verifyDomain("autre.fr")))?.code === EXIT.NOT_FOUND);
  }

  // ── 4. A project's key (D1) ────────────────────────────────────────────────────────────
  {
    fake.state.calls.length = 0;
    const k = await resend.projectKey("boutique", { domain: "monsite.fr" });
    const post = fake.state.calls.find((c) => c.method === "POST" && c.path === "/api-keys");
    const stored = fake.state.keys.get(k.key.id);
    check("a project's key: asked with sending access and the domain's id", post?.body?.permission === "sending_access" && post.body.domain_id === fake.domainByName("monsite.fr").id && post.body.name === "boutique");
    check("... made so at Resend, its value given once to the caller", stored?.permission === "sending_access" && stored.domain_id === fake.domainByName("monsite.fr").id && k.value === stored.value && /^re_/.test(k.value));
    check("... said limited to sending and to its domain, under the project's name", same(k.key.restricted, { sending: true, domain: "monsite.fr" }) && k.created === true && k.key.name === "boutique");
    fake.state.loseKeys = true;
    const lost = await rejects(resend.projectKey("perdu", {}));
    fake.state.loseKeys = false;
    check("a key Resend answers but does not list when read back: refused, never said made", /does not list it when read back/.test(lost?.message ?? "") && Boolean(lost.keyId));
    const kept = await resend.projectKey("garde", {});
    fake.state.keepRevoked = true;
    const notGone = await rejects(resend.revokeProjectKey(kept.key.id));
    fake.state.keepRevoked = false;
    check("a key still listed after its deletion: said not revoked", /still lists the key/.test(notGone?.message ?? ""));
    await resend.revokeProjectKey(kept.key.id);
    const posts = () => fake.state.calls.filter((c) => c.method === "POST" && c.path === "/api-keys").length;
    const postsBefore = posts();
    const noDomain = await rejects(resend.projectKey("boutique", { domain: "autre.fr" }));
    check("a key limited to a domain the account does not have: absent (4), nothing made", noDomain?.code === EXIT.NOT_FOUND && posts() === postsBefore);
    // The key itself: it can only send, and only from its domain.
    const sendWith = (key, from) => fetch(`${fake.url}/emails`, { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify({ from, to: "x@y.test", subject: "s", html: "h" }) });
    check("... it sends from its domain", (await sendWith(k.value, "Moi <contact@monsite.fr>")).status === 200);
    check("... and from no other", (await sendWith(k.value, "contact@nouveau.fr")).status === 403);
    wire(() => k.value);
    const restricted = await rejects(resend.domains());
    check("a project's key given for the account's: refused, said to be a sending key, with the procedure", /can only send/.test(restricted?.message ?? "") && /SETUP\.md#keys/.test(restricted?.procedure ?? ""));
    wire(() => fake.token);
    const listed = await resend.projectKeys();
    check("the account's keys: names and dates, never a value, never a limit Resend does not tell", listed.length >= 2 && listed.every((x) => x.restricted === null) && !JSON.stringify(listed).includes(k.value) && !JSON.stringify(listed).includes(fake.token));
    const revoked = await resend.revokeProjectKey(k.key.id);
    check("revoked, then read back gone", revoked.revoked === true && !fake.state.keys.has(k.key.id));
    const again = await resend.revokeProjectKey(k.key.id);
    check("... a key already gone: said so, after the list was read", again.revoked === true && again.wasGone === true);
  }

  // ── 5. Refusals in Resend's words, never "nothing there" ───────────────────────────────
  {
    wire(() => "re_une_cle_inconnue_000000000000");
    let e = await rejects(resend.domains());
    check("a key Resend does not know: wrong or revoked, with the procedure", /wrong or was revoked/.test(e?.message ?? "") && /SETUP\.md#keys/.test(e?.procedure ?? ""));
    wire(() => fake.token);
    fake.state.busy = true;
    e = await rejects(resend.domains());
    check("Resend limits the calls (429): said, with the wait it asks", /limits the calls/.test(e?.message ?? "") && /Wait 1 s/.test(e.message));
    fake.state.busy = false;
    const s = await resend.status();
    check("status: the key answers, with the right to manage", s.signedIn === true && s.domains === 108 && s.verified === 105, JSON.stringify(s));
    wire(() => "re_une_cle_inconnue_000000000000");
    check("status with a key refused: not signed in, the reason said", (await resend.status()).signedIn === false);
    wire(() => fake.token);
  }

  // ── 6. Quotas, the alert channel, the code a project receives ──────────────────────────
  {
    const q = await resend.quotas({ now: NOW });
    check("quotas: what was sent this month and today, counted from the list of emails (S39)", q.sent.month === 5 && q.sent.today === 3 && q.sent.complete === true);
    check("... the plan's allowance dated, said not readable through the API (C30)", q.plan === null && q.allowance.emailsPerMonth === 3000 && q.checked === resend.meta.costs.checked && /does not tell the plan/.test(q.planSaid));
    const ch = await resend.alertChannel();
    check("alert channel: an address on each verified domain, proposed; the recipient asked (S27)", ch.from.includes("alerts@monsite.fr") && !ch.from.includes("alerts@nouveau.fr") && ch.to.length === 0);
    const t = await resend.templates();
    check("templates: the three roles, the package pinned to its major version", same(t.map((x) => x.role).sort(), [...C.TEMPLATE_ROLES].sort()) && t.every((x) => same(x.packages, ["resend@6"])));
  }

  // ── 7. The facade: the records published into the zone (rule 3, S23, A19) ──────────────
  {
    const e = await facade.openEmail({ provider: "resend", projectDir: project({}), credential: () => fake.token, env: { HYPERVIBE_RESEND_API: fake.url } });
    let zone = memoryDns({ zones: [{ name: "nouveau.fr", records: [{ type: "A", name: "nouveau.fr", content: "1.2.3.4" }] }] });
    let out = await facade.publishRecords(e, { module: zone.module }, "nouveau.fr");
    const recs = zone.zone("nouveau.fr").records;
    check("the records Resend asks for written into the zone", out.written.length === 4 && recs.some((r) => r.type === "MX" && r.name === "send.nouveau.fr") && recs.some((r) => r.name === "resend._domainkey.nouveau.fr"));
    check("... with the observation DMARC, where the provider asks for none and the zone has none (A19)", out.observationDmarc === C.OBSERVATION_DMARC && recs.some((r) => r.name === "_dmarc.nouveau.fr" && r.content.includes("p=none")));
    out = await facade.publishRecords(e, { module: zone.module }, "nouveau.fr");
    check("... published again: nothing written twice", out.written.length === 0 && out.alreadyThere.length === 3);
    zone = memoryDns({ zones: [{ name: "nouveau.fr", records: [{ type: "TXT", name: "_dmarc.nouveau.fr", content: "v=DMARC1; p=quarantine; rua=mailto:dmarc@nouveau.fr" }] }] });
    out = await facade.publishRecords(e, { module: zone.module }, "nouveau.fr");
    check("a DMARC already in the zone is kept, never a second one", !out.observationDmarc && zone.zone("nouveau.fr").records.filter((r) => r.name === "_dmarc.nouveau.fr").length === 1 && zone.zone("nouveau.fr").records.find((r) => r.name === "_dmarc.nouveau.fr").content.includes("quarantine"));
    zone = memoryDns({ zones: [{ name: "nouveau.fr", records: [{ type: "TXT", name: "send.nouveau.fr", content: "v=spf1 include:_spf.autre.test ~all" }] }] });
    const spf = await rejects(facade.publishRecords(e, { module: zone.module }, "nouveau.fr"));
    check("an SPF of another value under the same name: refused by the zone, naming it, nothing written (S23)", spf !== null && /send\.nouveau\.fr/.test(spf.message) && zone.zone("nouveau.fr").records.length === 1);
    zone = memoryDns({ zones: [{ name: "monsite.fr" }] });
    out = await facade.publishRecords(e, { module: zone.module }, "monsite.fr");
    check("a domain Resend says verified whose zone lost every record: they are written again, and it is said", out.restored === true && !out.verified && out.written.length === 4, JSON.stringify(out));
    zone = memoryDns({ zones: [{ name: "monsite.fr", records: [{ type: "TXT", name: "resend._domainkey.monsite.fr", content: "p=uneAutreCle" }] }] });
    out = await facade.publishRecords(e, { module: zone.module }, "monsite.fr");
    check("a domain Resend says verified: none of its records written over a working setup, only the observation DMARC", out.verified === true && out.left.length === 3 && same(out.written.map((r) => r.name), ["_dmarc.monsite.fr"]) && out.observationDmarc === C.OBSERVATION_DMARC);
    zone = memoryDns({ zones: [] });
    const noZone = await rejects(facade.publishRecords(e, { module: zone.module }, "nouveau.fr"));
    check("no zone for the domain at the zone's host: absent (4), the records given to write elsewhere", noZone?.code === EXIT.NOT_FOUND && Array.isArray(noZone.records) && noZone.records.length === 3);
    // The corrective 3.4.13: a test message, and no account key at Resend.
    const before = fake.state.sent.length;
    const t = await facade.sendTest(e, { domain: "monsite.fr", from: "contact@monsite.fr", to: "moi@exemple.test" });
    const sent = fake.state.sent.at(-1);
    check("test: one message from the domain to the person's inbox, its subject carrying the code", fake.state.sent.length === before + 1 && /contact@monsite\.fr/.test(sent?.from ?? "") && same(sent.to, ["moi@exemple.test"]) && sent.subject === `Hypervibe: signature test for monsite.fr (${t.code})` && Boolean(t.messageId), JSON.stringify({ t, sent }));
    const noKey = await rejects(facade.accountKey(e, null, "monsite.fr"));
    check("account-key: Resend signs with the domain's own records only, said (6)", noKey?.code === EXIT.UNSUPPORTED && !resend.meta.accountSignature);
  }

  // ── 8. The command line: a project's key filed, its value never printed ────────────────
  {
    const run = (args, cwd = WORK) =>
      new Promise((ok) => {
        const child = spawn(process.execPath, [join(SCRIPTS, "email", "email.mjs"), ...args], { windowsHide: true, cwd, env: { ...process.env, HYPERVIBE_RESEND_API: fake.url, RESEND_API_KEY: fake.token, HYPERVIBE_STACK_HOME: join(WORK, "home") } });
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
    const dir = project({ "package.json": { name: "boutique" }, ".env": "AUTRE=1\n" });
    const before = new Set(fake.state.keys.keys());
    const r = await run(["project-key", "boutique", "--domain", "monsite.fr", "--provider", "resend", "--project-dir", dir]);
    const made = [...fake.state.keys.values()].find((k) => !before.has(k.id));
    if (creds.MAKES_PROJECT_KEYS === true && typeof creds.fileProjectKey === "function") {
      const env = readFileSync(join(dir, ".env"), "utf8");
      check("project-key: made, filed in the project's .env, recorded in its manifest", r.code === 0 && made && env.includes(`RESEND_API_KEY=${made.value}`) && facade.manifestEmail(dir).keys.some((k) => k.id === made.id), r.out);
      check("... its value never printed (the answer carries its id and limits only)", made && !r.out.includes(made.value) && r.json?.key?.id === made.id && r.json.key.restricted.domain === "monsite.fr", r.out);
      check("... in a folder no site is linked to: said in the local .env only, never on a host it did not reach (8l)", same(r.json?.filed?.filed, [".env"]) && r.json?.filed?.variable === "RESEND_API_KEY" && /no site|local \.env only/i.test(r.json?.filed?.hostSkipped ?? ""), r.out);
      // Revue finale 6.M2: run again on a project that holds its own key, it is refused (5) before a
      // second key is made, the .env untouched; renewing it is rotate-project-key.
      const keysAfterFirst = fake.state.keys.size;
      const envAfterFirst = readFileSync(join(dir, ".env"), "utf8");
      const again = await run(["project-key", "boutique", "--domain", "monsite.fr", "--provider", "resend", "--project-dir", dir]);
      check("project-key run again: refused with 5, no second key made, the .env untouched, the rotation named (6.M2)", again.code === 5 && fake.state.keys.size === keysAfterFirst && readFileSync(join(dir, ".env"), "utf8") === envAfterFirst && /rotate-project-key/.test(again.json?.error ?? ""), again.out);
      const pushed = await creds.fileProjectKey({ webDir: dir, name: "X_ESSAI", value: "v" }, { push: () => ({ status: 0, stdout: "[env] Updated .env (1 var)\n[host] Pushing to vercel (boutique).\n✅ Pushed 1 env var to .env + vercel (production, preview).\n" }) });
      check("... and where push-env-vars reached the site: said in the .env and at the host", same(pushed.filed, [".env", "host"]) && pushed.hostSkipped === undefined, JSON.stringify(pushed));
      // Final review, 20/10/2026 (6.32, point 4): push-env-vars writes the local .env before the host.
      // A host that refuses then left the new key in the .env, revoked at once, in place of the one
      // that works: the .env is put back as it was.
      const envBefore = readFileSync(join(dir, ".env"), "utf8");
      const refusedFiling = await rejects(creds.fileProjectKey({ webDir: dir, name: "RESEND_API_KEY", value: "re_nouvelle" }, { push: (webDir) => { writeFileSync(join(webDir, ".env"), `${envBefore}RESEND_API_KEY=re_nouvelle\n`); return { status: 1, stdout: "", stderr: "Failures:\n  RESEND_API_KEY: the host refused" }; } }));
      check("a filing the host refused after the local .env was written: the .env put back as it was, and said (6.32)", /put back as it was/.test(refusedFiling?.message ?? "") && readFileSync(join(dir, ".env"), "utf8") === envBefore, refusedFiling?.message);
      const fresh = project({ "package.json": { name: "neuf" } });
      const refusedFresh = await rejects(creds.fileProjectKey({ webDir: fresh, name: "RESEND_API_KEY", value: "re_nouvelle" }, { push: (webDir) => { writeFileSync(join(webDir, ".env"), "RESEND_API_KEY=re_nouvelle\n"); return { status: 1, stdout: "", stderr: "Failures" }; } }));
      check("... a .env it created is taken away again", /put back as it was/.test(refusedFresh?.message ?? "") && !existsSync(join(fresh, ".env")), refusedFresh?.message);
      wire(() => fake.token);
      const other = (await resend.projectKey("autre-projet", {})).key.id;
      const refused = await run(["revoke-project-key", other, "--provider", "resend", "--project-dir", dir]);
      check("revoke-project-key: a key the project's manifest does not record is refused, untouched", refused.code === EXIT.ERROR && fake.state.keys.has(other), refused.out);
      const open = (o) => facade.openEmail({ ...o, credential: () => fake.token, env: { HYPERVIBE_RESEND_API: fake.url } });
      // Final review, 20/10/2026 (6.32, point 5): a key made, then not read back (a limit after its
      // making). Its id goes with the error, and the facade revokes it at once: never left open.
      const keysBeforeHalf = new Set(fake.state.keys.keys());
      fake.state.busyNextKeyList = true;
      const half = await rejects(facade.makeProjectKey(await open({ provider: "resend", projectDir: project({ "package.json": { name: "boutique" } }) }), "boutique", { file: async () => ({ filed: [".env"] }) }));
      const leftover = [...fake.state.keys.keys()].filter((id) => !keysBeforeHalf.has(id));
      check("a key made, then not read back: its id said, revoked at once, never left open (6.32)", Boolean(half?.keyId) && half.revoked === true && /revoked at once/.test(half.message) && leftover.length === 0, JSON.stringify({ message: half?.message, keyId: half?.keyId, leftover }));
      await facade.addDomain(await open({ provider: "resend", projectDir: dir }), "monsite.fr");
      let inv = await facade.inventory({ projectDir: dir, open });
      check("inventory: the sending domain and the key the manifest records, each found at Resend", inv.manifest === "read" && inv.domains.some((d) => d.name === "monsite.fr" && d.found === true) && inv.keys.some((k) => k.id === made.id && k.found === true));
      fake.state.keys.delete(made.id);
      inv = await facade.inventory({ projectDir: dir, open });
      check("... a key gone at Resend: said not found", inv.keys.some((k) => k.id === made.id && k.found === false));
      fake.state.busy = true;
      inv = await facade.inventory({ projectDir: dir, open });
      fake.state.busy = false;
      check("... Resend unreadable: neither found nor gone, the reason said (rule 4)", inv.keys.every((k) => k.found === null && k.reason) && inv.domains.every((d) => d.found === null && d.reason));
    } else {
      check("project-key on a harness that does not make projects' keys: refused, nothing made at Resend", r.code === EXIT.UNSUPPORTED && !made, r.out);
    }
    check("the account's key never appears in what the facade prints", !r.out.includes(fake.token));
  }
} finally {
  await fake.close();
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exitCode = failures ? 1 : 0;
