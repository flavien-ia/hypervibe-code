#!/usr/bin/env node
// test-email-contract.mjs - The email capability: its contract, its facade (the project's sender
// detected, the organisation's choice, the administrator's relaxation), and where this harness
// keeps the account's key.
//
// Every module under scripts/email/providers/ goes through the same conformance checks
// (scripts/email/contract.mjs). The facade is then run on senders in memory
// (fixtures/email-memory.mjs): nothing here reaches a real account nor the network. The rules of
// the contract each have their checks, marked (rule N).

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
import { startText } from "./_start-texts.mjs";
const WORK = mkdtempSync(join(tmpdir(), "hv-email-"));
const HOME = join(WORK, "home");
process.env.HYPERVIBE_STACK_HOME = HOME;

const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { EXIT, assertModule, costProblems } = await load("stack/contract.mjs");
const C = await load("email/contract.mjs");
const facade = await load("email/email.mjs");
const creds = await load("email/credentials.mjs");
const { fullName, nameBase } = await load("email/record-names.mjs");
const { memoryEmail } = await load("../tests/fixtures/email-memory.mjs");
const { memoryDns } = await load("../tests/fixtures/dns-memory.mjs");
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
const machine = (manifest) => {
  mkdirSync(join(HOME, ".hypervibe"), { recursive: true });
  writeFileSync(join(HOME, ".hypervibe", "stack.json"), JSON.stringify(manifest));
};
const noMachine = () => rmSync(join(HOME, ".hypervibe", "stack.json"), { force: true });

try {
  // ── 0. The contract is the frozen one (20/10/2026, lot 8, step 8k) ─────────────────────
  // A verb or a list changes only by a decision written in the plan, with every module and this
  // recette in the same change.
  {
    const FROZEN = {
      required: ["domains", "domain", "addDomain", "verifyDomain"],
      // renewProjectSecret: amended on 22/11/2026 (decision D3, a key that leaked renewed in place).
      optional: ["projectKey", "projectKeys", "revokeProjectKey", "renewProjectSecret", "senders", "addSender", "alertChannel", "templates", "sendTest"],
      projectKeyLevels: ["restricted", "container", "dedicated"],
      relaxation: { key: "emailRelaxation", field: "dedicatedKeys" },
      observationDmarc: "v=DMARC1; p=none",
      manifestKinds: { domain: "email-domain", key: "email-key" },
      templateRoles: ["mail", "contact-router", "auth-reset-router"],
    };
    const now = { required: [...C.MANAGEMENT.required], optional: [...C.MANAGEMENT.optional], projectKeyLevels: [...C.PROJECT_KEY_LEVELS], relaxation: { ...C.EMAIL_RELAXATION }, observationDmarc: C.OBSERVATION_DMARC, manifestKinds: { ...C.MANIFEST_KINDS }, templateRoles: [...C.TEMPLATE_ROLES] };
    const moved = Object.keys(FROZEN).filter((k) => !same(now[k], FROZEN[k]));
    check("the contract is the frozen one: its verbs, required and optional, a project's key levels, the relaxation of D1, the observation DMARC, what it records in a project's manifest, the roles of the code a project receives", moved.length === 0, `${moved.join(", ")}: a decision for the plan, with every module and this list moved together`);
    const head = readFileSync(join(SCRIPTS, "email", "contract.mjs"), "utf8");
    check("... and its header says so, since when, and what frozen means", /^\/\/ FROZEN on 20\/10\/2026/m.test(head) && /^\/\/ Frozen means:/m.test(head) && !/PROVISIONAL/.test(head));
    check("... and its amendment of 22/11/2026 says A1 to A3 and D3", /^\/\/ AMENDED on 22\/11\/2026/m.test(head) && ["A1.", "A2.", "A3.", "D3."].every((x) => head.includes(`//   ${x}`)));
  }
  // A1 (22/11/2026): a project's key may hold several variables.
  {
    const one = { env: { key: "K" } };
    const two = { env: { key: "K", projectKey: ["ID", "SECRET"] } };
    check("a project's key under one variable by default, the module's key variable", same(C.projectKeyVariables(one), ["K"]) && same(C.projectKeyVariables(two), ["ID", "SECRET"]) && same(C.projectKeyVariables({}), []));
    check("... its value as {VARIABLE: value}: a string for one variable, an object for several", same(C.projectKeyValues(one, "v"), { K: "v" }) && same(C.projectKeyValues(two, { ID: "i", SECRET: " s " }), { ID: "i", SECRET: "s" }));
    check("... never a value that misses a variable, or a string for several", C.projectKeyValues(two, { ID: "i" }) === null && C.projectKeyValues(two, "v") === null && C.projectKeyValues(two, { ID: "i", SECRET: " " }) === null && C.projectKeyValues(one, null) === null);
  }
  // C1 (27/11/2026): the description of an alert's sending, checked before a clock receives it.
  {
    const good = { label: "Pigeon", url: "https://api.pigeon.test/send", method: "POST", auth: { header: "X-Key", format: "{{key}}", secret: "PIGEON_KEY" }, body: { from: "{{from}}", to: "{{to}}", subject: "{{subject}}", html: "{{html}}", region: "{{region}}" }, fields: { region: "where the domain lives" } };
    check("an alert's description the contract accepts: its address, its key's header and secret, its cases", C.alertDeliveryProblems(good).length === 0, C.alertDeliveryProblems(good).join("; "));
    const said = (d) => C.alertDeliveryProblems(d).join(" | ");
    check("... and each wrong one said: a case it does not know, the key in the body, a missing message, an address that is not https", /\{\{nowhere\}\}/.test(said({ ...good, body: { ...good.body, x: "{{nowhere}}" } })) && /key in the body/.test(said({ ...good, body: { ...good.body, k: "{{key}}" } })) && /\{\{to\}\}/.test(said({ ...good, body: { from: "{{from}}", subject: "{{subject}}", html: "{{html}}" } })) && /https/.test(said({ ...good, url: "http://x.test/" })) && /secret/.test(said({ ...good, auth: { ...good.auth, secret: "bad name" } })));
  }
  check("a DMARC the harness writes asks for observation only, whatever policy is suggested, its reports kept", C.dmarcAtNone("v=DMARC1; p=quarantine; rua=mailto:r@x.test") === "v=DMARC1; p=none; rua=mailto:r@x.test" && C.dmarcAtNone("v=DMARC1; p = reject") === "v=DMARC1; p=none" && C.dmarcAtNone(C.OBSERVATION_DMARC) === C.OBSERVATION_DMARC && C.dmarcAtNone("v=DMARC1; p=none; sp=reject").startsWith("v=DMARC1; p=none"));
  check("the observation DMARC changes nothing to delivery (p=none)", C.OBSERVATION_DMARC === "v=DMARC1; p=none");

  // ── 0 bis. The names a sender gives, made full (lot 8, step 8l) ──────────────────────────
  {
    check("a sender naming against the domain itself: its DKIM key alone, and the domain is the base", nameBase(["send", "resend._domainkey"], "monsite.fr") === "monsite.fr" && nameBase(["", "mail._domainkey.", "_dmarc"], "monsite.fr") === "monsite.fr" && nameBase(["brevo1._domainkey"], "news.monsite.fr") === "news.monsite.fr");
    check("... naming a subdomain's records against the registered domain: the base read in the DKIM key's name", nameBase(["send.envoi", "resend._domainkey.envoi"], "envoi.monsite.fr") === "monsite.fr" && nameBase(["resend._domainkey.a.b"], "a.b.monsite.fr") === "monsite.fr");
    check("... names already full, or no DKIM key at all: the domain itself", nameBase(["resend._domainkey.envoi.monsite.fr"], "envoi.monsite.fr") === "envoi.monsite.fr" && nameBase(["send", "_dmarc"], "envoi.monsite.fr") === "envoi.monsite.fr");
    // Brevo, a subdomain: its DKIM key named against the subdomain, its other records against the
    // registered domain (bench, 04/11/2026: _dmarc.mail.solo-0411.mail.solo-0411... was written).
    check("a sender mixing the two ways on one subdomain: each name made full once (Brevo, 04/11/2026)", nameBase(["brevo1._domainkey", "mail.app", "_dmarc.mail.app"], "mail.app.monsite.fr") === "mail.app.monsite.fr" && fullName("mail.app", "mail.app.monsite.fr") === "mail.app.monsite.fr" && fullName("_dmarc.mail.app", "mail.app.monsite.fr") === "_dmarc.mail.app.monsite.fr" && fullName("brevo1._domainkey", "mail.app.monsite.fr") === "brevo1._domainkey.mail.app.monsite.fr");
    check("... and a name relative to the domain itself still completed with it", fullName("send", "monsite.fr") === "send.monsite.fr" && fullName("_dmarc", "news.monsite.fr") === "_dmarc.news.monsite.fr" && fullName("brevo1._domainkey", "news.monsite.fr") === "brevo1._domainkey.news.monsite.fr");
    check("a name made full against its base, never twice (send.envoi.envoi.monsite.fr was written on 20/10/2026)", fullName("send.envoi", "envoi.monsite.fr", "monsite.fr") === "send.envoi.monsite.fr" && fullName("resend._domainkey.envoi", "envoi.monsite.fr", "monsite.fr") === "resend._domainkey.envoi.monsite.fr");
    check("... the domain itself for an empty name or @, a full name kept, a name like the domain's first label completed", fullName("", "envoi.monsite.fr", "monsite.fr") === "envoi.monsite.fr" && fullName("@", "monsite.fr") === "monsite.fr" && fullName("send.envoi.monsite.fr.", "envoi.monsite.fr", "monsite.fr") === "send.envoi.monsite.fr" && fullName("_dmarc.monsite.fr", "envoi.monsite.fr", "monsite.fr") === "_dmarc.monsite.fr" && fullName("send", "send.fr") === "send.send.fr" && fullName("send.monsite.fr", "monsite.fr") === "send.monsite.fr" && fullName("monsite.fr", "monsite.fr") === "monsite.fr");
  }

  // ── 1. The project's sender, detected (S28, A25, C27) ──────────────────────────────────
  {
    const mods = [memoryEmail({ provider: "alpha", env: { key: "ALPHA_API_KEY", sender: "ALPHA_FROM" }, detect: { env: ["ALPHA_API_KEY"], packages: ["alpha-sdk"] } }).module, memoryEmail({ provider: "beta", env: { key: "BETA_API_KEY", sender: "BETA_FROM" }, detect: { env: ["BETA_API_KEY"], packages: ["beta-sdk"] } }).module].map((m) => ({ provider: m.meta.provider, meta: m.meta }));
    check("a project holding one sender's key: that sender", same(C.detectSender({ env: { ALPHA_API_KEY: "x" } }, mods), { providers: ["alpha"], ambiguous: false }));
    check("... or its package, without a key yet (C19)", same(C.detectSender({ env: {}, packages: ["beta-sdk"] }, mods).providers, ["beta"]));
    check("... an empty variable tells nothing", C.detectSender({ env: { ALPHA_API_KEY: "  " } }, mods).providers.length === 0);
    check("two senders' keys: ambiguous, never a silent pick", C.detectSender({ env: { ALPHA_API_KEY: "x", BETA_API_KEY: "y" } }, mods).ambiguous === true);
  }

  // ── 2. A sender already set is kept (rule 1, the corrective) ───────────────────────────
  {
    const meta = { env: { key: "K", sender: "FROM", senderName: "FROM_NAME" } };
    let p = C.senderPlan({ sender: { address: "test@x.test", name: "Test" }, inPlace: { FROM: "contact@verifie.fr", FROM_NAME: null } }, meta);
    check("the address in place is kept, the missing name pushed", same(p.kept, ["FROM"]) && same(p.pushed, ["FROM_NAME=Test"]));
    p = C.senderPlan({ sender: { address: "test@x.test" }, inPlace: {} }, { env: { key: "K", sender: "FROM" } });
    check("nothing in place: the address pushed", same(p.pushed, ["FROM=test@x.test"]) && p.kept.length === 0);
    p = C.senderPlan({ sender: { address: null }, inPlace: {} }, meta);
    check("no value to give: nothing pushed, never an empty variable", p.pushed.length === 0);
  }

  // ── 3. Conformance: every module, the same checks ──────────────────────────────────────
  {
    for (const [label, m] of [["that limits its keys", memoryEmail()], ["that cannot (D1)", memoryEmail({ restricted: false })]]) {
      const p = assertModule(m.module, C.MANAGEMENT);
      check(`a sender in memory ${label} conforms to the contract`, p.length === 0, p.join("; "));
    }
    for (const { provider, meta } of await facade.shippedProviders()) {
      const mod = await load(`email/providers/${provider}/index.mjs`);
      const p = assertModule(mod, C.MANAGEMENT);
      check(`the shipped sender "${provider}" conforms to the contract`, p.length === 0, p.join("; "));
      check(`... it says what it costs, dated and sourced (rule 6)`, costProblems(meta.costs).length === 0, costProblems(meta.costs).join("; "));
      check(`... its key, the project's variables, what tells a project uses it`, Boolean(meta.secret?.item) && Boolean(meta.env?.key) && Boolean(meta.env?.sender) && (meta.detect?.env ?? []).includes(meta.env.key));
      const pk = meta.projectKey ?? {};
      check(`... the narrowest key a project can hold there, what it is limited to, and the procedure (D1)`, C.PROJECT_KEY_LEVELS.includes(pk.level) && typeof pk.sending === "boolean" && typeof pk.domain === "boolean" && typeof pk.byApi === "boolean" && /SETUP\.md#/.test(String(pk.procedure ?? "")));
      check(`... a key made by the harness has the verbs, a dedicated one declares them unsupported`, pk.level === "dedicated" ? ["projectKey", "projectKeys", "revokeProjectKey"].every((v) => typeof mod[v] !== "function" && meta.unsupported?.[v]) : ["projectKey", "projectKeys", "revokeProjectKey"].every((v) => typeof mod[v] === "function"));
      check(`... where a person makes the account's key, one page (S38)`, /^https:\/\//.test(String(meta.keysPage ?? "")));
      // C1 and C2 (27/11/2026): it says, as data, how the clock sends an alert through it, or that it carries none.
      check(`... how the clock sends an alert through it, as data the contract accepts, or that it carries none (C1, C2)`, meta.unsupported?.alertChannel ? !meta.alertDelivery : typeof mod.alertChannel === "function" && C.alertDeliveryProblems(meta.alertDelivery).length === 0, JSON.stringify(C.alertDeliveryProblems(meta.alertDelivery)));
      const driftOf = driftProblems(meta.drift, { hosts: (meta.guard ?? []).map((g) => g.host) });
      check(`... what the drift watch probes: its API, without a key, at the host it drives (8j)`, driftOf.length === 0, driftOf.join("; "));
      // Its rules for a project's block (8g, decision 3): entries with an id of its own, in the
      // project's scope, with their text (or a retired wording known by its fingerprints).
      const ruleSet = (await mod.rules({}))?.rules;
      const entryOk = (r) => typeof r?.id === "string" && r.id.startsWith(`email-${provider}-`) && r.scope === "project" && ((typeof r.text === "string" && r.text.trim().length > 0) || (r.retired === true && Array.isArray(r.textShas) && r.textShas.length > 0));
      check(`... its rules for a project's block: entries with an id of its own, in the project's scope, with their text (8g)`, Array.isArray(ruleSet) && ruleSet.every(entryOk) && new Set(ruleSet.map((r) => r.id)).size === ruleSet.length, JSON.stringify(ruleSet));
    }
  }

  // ── 4. The facade on a module ──────────────────────────────────────────────────────────
  {
    let m = memoryEmail({ domains: { "monsite.fr": "verified" } });
    let e = await facade.openEmail({ module: m.module, credential: () => "account-key" });
    check("the domains of the account", same(await e.module.domains(), [{ name: "monsite.fr", status: "verified" }]));
    const d = await e.module.domain("monsite.fr");
    check("a domain's records read in detail, with what they are for (S24)", d.records.length === 2 && d.records.every((r) => r.purpose));
    check("a domain the account does not have: null, after a read that worked", (await e.module.domain("autre.fr")) === null);
    let a = await e.module.addDomain("monsite.fr");
    check("a domain already known is found, not created twice (rule 3)", a.created === false && !m.calls.includes("addDomain"));
    a = await e.module.addDomain("autre.fr");
    check("... a new one is created, its records given", a.created === true && a.records.length > 0);
    const k = await e.module.projectKey("boutique", { domain: "monsite.fr" });
    check("a project's key: limited to sending and to its domain, its value given once (D1)", k.key.restricted.sending === true && k.key.restricted.domain === "monsite.fr" && typeof k.value === "string" && k.value.length > 0);
    const listed = await e.module.projectKeys();
    check("... listed by name and limits, never with a value (rule 5)", listed.length === 1 && !JSON.stringify(listed).includes(k.value));
    check("... revoked, read back gone", (await e.module.revokeProjectKey(k.key.id)).revoked === true && (await e.module.projectKeys()).length === 0);
    m = memoryEmail({ refuse: true });
    e = await facade.openEmail({ module: m.module, credential: () => "account-key" });
    const err = await rejects(e.module.domains());
    check("an account's key refused: said as refused, never \"no domain\" (rule 4)", err !== null && /refused/.test(err.message));
    m = memoryEmail({ restricted: false });
    check("a sender that cannot limit a key declares it: a dedicated key, made by a person, with the procedure (D1)", m.module.meta.projectKey.level === "dedicated" && m.module.meta.projectKey.byApi === false && typeof m.module.projectKey !== "function" && /SETUP\.md#/.test(m.module.meta.unsupported.projectKey));
    check("the levels, from the narrowest", same(C.PROJECT_KEY_LEVELS, ["restricted", "container", "dedicated"]));
  }

  // ── 5. Which sender a project uses: detected, else the organisation's, else asked ──────
  {
    noMachine();
    const empty = project({});
    let w = await facade.which({ projectDir: empty });
    check("nothing in the project, nothing chosen: none, said", w.provider === null && w.ambiguous === false);
    machine({ email: "alpha" });
    w = await facade.which({ projectDir: empty });
    check("nothing in the project: the organisation's choice", w.provider === "alpha" && w.how === "organisation");
    machine({ email: "beta", emailRelaxation: { dedicatedKeys: true, provider: "beta", by: "admin@org.test", at: "2026-10-14" } });
    check("the administrator's relaxation, as the machine records it: dedicated keys accepted (D1)", same(facade.relaxation(), { dedicatedKeys: true, provider: "beta", by: "admin@org.test", at: "2026-10-14" }));
    machine({ email: "beta", emailRelaxation: { accountKey: true } });
    check("... never the account's own key: an old or hand-written field accepts nothing", facade.relaxation().dedicatedKeys === false);
    machine({ email: "alpha" });
    check("... and no relaxation unless it was written", facade.relaxation().dedicatedKeys === false);
    noMachine();
  }

  // ── 5b. The facade's gestures (lot 8, step 4) ────────────────────────────────────────────
  {
    // The one rule of choice (S28, A25, C27): proposed, with its reason, never taken.
    const mods = [
      { provider: "zulu", meta: { projectKey: { level: "dedicated" } } },
      { provider: "beta", meta: { projectKey: { level: "restricted" } } },
      { provider: "alpha", meta: { projectKey: { level: "restricted" } } },
    ];
    check("the one rule of choice: the narrowest project keys, ties by name, with its reason", C.proposedSender(mods)?.provider === "alpha" && /D1/.test(C.proposedSender(mods).reason));
    check("... nothing shipped, nothing proposed", C.proposedSender([]) === null);
    // Between senders as narrow as each other, the module's own rank, never the alphabet (23/11/2026).
    const ranked = [
      { provider: "alpha", meta: { projectKey: { level: "restricted" }, proposal: { rank: 2 } } },
      { provider: "omega", meta: { projectKey: { level: "restricted" }, proposal: { rank: 1, reason: "the reason it gives" } } },
      { provider: "zeta", meta: { projectKey: { level: "dedicated" }, proposal: { rank: 0 } } },
    ];
    check("... a module's proposal.rank breaks a tie before the name, never a narrower key, and its reason is said", C.proposedSender(ranked)?.provider === "omega" && C.proposedSender(ranked).reason === "the reason it gives");
    const firstShipped = (await facade.shippedProviders())[0];
    if (firstShipped) {
      const eT = await facade.openEmail({ provider: firstShipped.provider, projectDir: project({}), credential: () => null });
      check("a template's role the contract does not know: refused, nothing read", /Not a template's role/.test((await rejects(facade.templateFor(eT, "nimporte")))?.message ?? ""));
    }
    noMachine();
    const shipped = await facade.shippedProviders();
    const narrowest = C.proposedSender(shipped);
    const w = await facade.which({ projectDir: project({}) });
    check("nothing in the project, nothing chosen: a sender PROPOSED with its reason, never taken as the project's", w.provider === null && w.how === null && w.proposed?.provider === narrowest?.provider);
    const notSet = await rejects(facade.openEmail({ projectDir: project({}) }));
    check("... opening the project's sender then says it is not set up, with the proposal", notSet?.code === EXIT.NOT_CONFIGURED && notSet.proposed?.provider === narrowest?.provider);

    // The relaxation (D1): beside the organisation's choice, never in it.
    const dedicated = shipped.find((m) => m.meta.projectKey?.level === "dedicated");
    // A sender that limits its keys and needs no fallback (A3, 22/11/2026: Brevo names one, and
    // its relaxation is that fallback's condition).
    const restricted = shipped.find((m) => m.meta.projectKey?.level === "restricted" && !m.meta.projectKey?.fallback);
    machine({ email: "alpha" });
    if (dedicated) {
      const r = await facade.relax({ provider: dedicated.provider, by: "admin@org.test", now: new Date("2026-10-14T12:00:00Z") });
      const written = JSON.parse(readFileSync(join(HOME, ".hypervibe", "stack.json"), "utf8"));
      check("relax: written beside the organisation's choice, which it never changes", written.email === "alpha" && written.emailRelaxation?.dedicatedKeys === true && written.emailRelaxation.provider === dedicated.provider && written.emailRelaxation.by === "admin@org.test" && written.emailRelaxation.at === "2026-10-14");
      check("... what it accepts is said: a key per project that opens the whole account", /opens the whole/.test(r.accepted) && r.dedicatedKeys === true);
      check("... read back by the facade", facade.relaxation().dedicatedKeys === true && facade.relaxation().provider === dedicated.provider);
      check("... never without the name of who accepts it", (await rejects(facade.relax({ provider: dedicated.provider, by: " " })))?.code === EXIT.ERROR);
    }
    if (restricted) check("relax: refused for a sender that limits its keys (nothing to relax)", /nothing to relax/.test((await rejects(facade.relax({ provider: restricted.provider, by: "x" })))?.message ?? ""));
    noMachine();

    const manifestText = readFileSync(join(SCRIPTS, "manifest", "manifest.mjs"), "utf8");
    const known = manifestText.slice(manifestText.indexOf("const KNOWN_KINDS"), manifestText.indexOf("];", manifestText.indexOf("const KNOWN_KINDS")));
    check("the project's manifest knows the two kinds of sending (its domain, its key)", Object.values(C.MANIFEST_KINDS).every((k) => known.includes(`"${k}"`)));

    // A project's key (D1): filed in this process, never printed, never another project's.
    if (creds.MAKES_PROJECT_KEYS === true) {
      const m = memoryEmail({ domains: { "monsite.fr": "verified" } });
      const dir = project({});
      const e = await facade.openEmail({ module: m.module, credential: () => "account-key", projectDir: dir });
      const filed = [];
      const file = async (what) => {
        // The keys that answer at the moment of the filing: a rotation files its new key while
        // the old one still answers.
        filed.push({ ...what, alive: (await m.module.projectKeys()).map((k) => k.id) });
        return { filed: [".env"] };
      };
      const made = await facade.makeProjectKey(e, "boutique", { domain: "monsite.fr", file });
      check("a project's key made and filed in this process: its value goes to the filing only (rule 5)", filed.length === 1 && filed[0].name === m.module.meta.env.key && typeof filed[0].value === "string" && filed[0].value.length > 0 && !JSON.stringify(made).includes(filed[0].value));
      const rec = facade.manifestEmail(dir);
      check("... recorded in the project's manifest by its id, never its value", rec.keys.length === 1 && rec.keys[0].id === made.key.id && rec.keys[0].domain === "monsite.fr" && !readFileSync(rec.file, "utf8").includes(filed[0].value));
      // Revue finale 6.M2: a project that holds its own key already is never given a second one in
      // silence. Refused (5) before anything is made, as the administrator's mint-email-key refuses it;
      // renewing it is a rotation.
      const keysBeforeAgain = (await m.module.projectKeys()).length;
      const again = await rejects(facade.makeProjectKey(e, "boutique", { domain: "monsite.fr", file }));
      check("project-key on a project whose manifest records its own key: refused (5), nothing made nor filed, the rotation named (6.M2)", again?.code === 5 && again.ownKeyAlready === true && /rotate-project-key/.test(again.message) && (await m.module.projectKeys()).length === keysBeforeAgain && filed.length === 1, again?.message);
      const other = await m.module.projectKey("autre-projet", {});
      const refused = await rejects(facade.revokeRecordedKey(e, other.key.id));
      check("a key the project's manifest does not record is never revoked from it (another project's, or the account's)", refused !== null && /not one the project's manifest records/.test(refused.message) && (await m.module.projectKeys()).some((k) => k.id === other.key.id));
      // Final review, 20/10/2026 (6.2, 6.M1): a value changed at the host takes effect at the site's
      // next deployment, so the live site still sends with the older key until then. A rotation is
      // two gestures: the new key made and filed, the older ones left valid and listed; then, once
      // the site runs with the new key, each older one revoked by revoke-project-key.
      const onSite = async (what) => ({ ...(await file(what)), filed: [".env", "host"] });
      const rotated = await facade.rotateProjectKey(e, "boutique", { domain: "monsite.fr", file: onSite });
      const now = (await m.module.projectKeys()).map((k) => k.id);
      check("rotation, first gesture: the new key filed while the older one answers, and the older one left valid for the live site, listed to revoke once it runs with the new key", filed.length === 2 && filed[1].alive.includes(made.key.id) && now.includes(made.key.id) && now.includes(rotated.key.id) && same(rotated.toRevoke.map((k) => k.id), [made.key.id]) && rotated.siteHasIt === true && !("revoked" in rotated), JSON.stringify(rotated));
      check("... the manifest records both until the older one is revoked", same(facade.manifestEmail(dir).keys.map((k) => k.id).sort(), [made.key.id, rotated.key.id].sort()));
      const second = await facade.revokeRecordedKey(e, made.key.id);
      const after = (await m.module.projectKeys()).map((k) => k.id);
      check("rotation, second gesture: the older key revoked and read back gone (S30)", second.revoked === true && !after.includes(made.key.id) && after.includes(rotated.key.id));
      check("... the other projects' keys untouched", after.includes(other.key.id));
      check("... the manifest records the new key only", same(facade.manifestEmail(dir).keys.map((k) => k.id), [rotated.key.id]));
      const offSite = await facade.rotateProjectKey(e, "boutique", { file: async (what) => ({ ...(await file(what)), filed: [".env"], hostSkipped: "[host] no site linked to this folder" }) });
      check("a rotation whose new key did not reach the site says so: the older key, the only one the site holds, stays valid and listed, never to revoke before the site has the new one", offSite.siteHasIt === false && same(offSite.toRevoke.map((k) => k.id), [rotated.key.id]) && (await m.module.projectKeys()).some((k) => k.id === rotated.key.id) && /not yet/.test(offSite.revokeWhen), JSON.stringify(offSite));
      const refusedHost = await facade.rotateProjectKey(e, "boutique", { file: async (what) => ({ ...(await file(what)), vault: "Projet - boutique", hosting: "not written", reason: "the host refused" }) });
      check("... and so does an administrator's filing the host refused (hosting not written)", refusedHost.siteHasIt === false && (await m.module.projectKeys()).some((k) => k.id === rotated.key.id) && refusedHost.toRevoke.some((k) => k.id === rotated.key.id), JSON.stringify(refusedHost));
      const before = (await m.module.projectKeys()).length;
      const eFresh = await facade.openEmail({ module: m.module, credential: () => "account-key", projectDir: project({}) });
      const lost = await rejects(facade.makeProjectKey(eFresh, "boutique", { file: async () => { throw new Error("the host refused"); } }));
      check("a key made but not filed is revoked at once, and said: never left open to no one's knowledge", lost !== null && /revoked at once/.test(lost.message) && (await m.module.projectKeys()).length === before);
      // Final review, 20/10/2026 (6.32, point 3): a manifest that cannot be read. The keys it records
      // cannot be told: a rotation listed none to revoke, a revocation called the project's own key
      // "not the project's". Refused, before any key is made.
      const broken = project({ ".hypervibe/resources.json": "{ pas du json" });
      const eBroken = await facade.openEmail({ module: m.module, credential: () => "account-key", projectDir: broken });
      const keysBeforeBroken = (await m.module.projectKeys()).length;
      const rotBroken = await rejects(facade.rotateProjectKey(eBroken, "boutique", { file }));
      check("a project whose manifest cannot be read: no rotation and no key made, said (6.32)", rotBroken?.code === EXIT.ERROR && /manifest could not be read/.test(rotBroken.message) && (await m.module.projectKeys()).length === keysBeforeBroken, rotBroken?.message);
      check("... nor a list, nor a revocation that would call a key \"not the project's\"", /manifest could not be read/.test((await rejects(facade.listProjectKeys(eBroken)))?.message ?? "") && /manifest could not be read/.test((await rejects(facade.revokeRecordedKey(eBroken, rotated.key.id)))?.message ?? ""));
      const ded = memoryEmail({ restricted: false });
      const e2 = await facade.openEmail({ module: ded.module, credential: () => "account-key", projectDir: dir });
      const no = await rejects(facade.makeProjectKey(e2, "boutique", { file }));
      check("a sender that cannot limit a key: no key made, the procedure given (D1)", no?.code === EXIT.UNSUPPORTED && /SETUP\.md#/.test(no.procedure ?? ""));
    } else {
      const m = memoryEmail({ domains: { "monsite.fr": "verified" } });
      const e = await facade.openEmail({ module: m.module, credential: () => "project-key", projectDir: project({}) });
      const no = await rejects(facade.makeProjectKey(e, "boutique", {}));
      check("a collaborator's harness never makes a project's key (D1)", no?.code === EXIT.UNSUPPORTED && /administrator/.test(no.message) && !m.calls.includes("projectKey"));
    }
    // Decision 21 (the corrective 3.4.16, R5c): which key a project holds is told only where a
    // project's key lives in the project's environment (the person's harness); the administrator's
    // lives in the project's space of the vault, and a collaborator's harness never reads the
    // account's key.
    {
      const m = memoryEmail({});
      const dir = project({ ".env": "MEMORY_API_KEY=une-cle\n" });
      const e = await facade.openEmail({ module: m.module, credential: () => "account-key", projectDir: dir });
      if (typeof creds.fileProjectKey === "function") {
        const held = await facade.heldKey(e);
        check("held-key: the key a project holds, compared with the account's in this process, never printed (decision 21)", held.holds === "other" && !JSON.stringify(held).includes("une-cle"), JSON.stringify(held));
      } else {
        const no = await rejects(facade.heldKey(e));
        check("held-key: not in this harness, where a project's key does not live in the project's environment (decision 21)", no?.code === EXIT.UNSUPPORTED, no?.message);
      }
    }

    // Final review, 20/10/2026 (6.5): a sending domain whose DNS is kept elsewhere. Its records are
    // listed all the same, each unknown (present: null), never refused; nothing is written there.
    const elsewhere = memoryEmail({ domains: { "ailleurs.fr": "pending" } });
    const eElsewhere = await facade.openEmail({ module: elsewhere.module, credential: () => "account-key", projectDir: project({}) });
    const noZoneHere = { module: { zoneOf: async () => null } };
    // A refusal is said by its check, never as a crash of the recette.
    const settle = async (p) => {
      try {
        return await p;
      } catch (e) {
        return { refused: e?.message ?? String(e), code: e?.code ?? null, records: [] };
      }
    };
    const listed = await settle(facade.askedRecords(eElsewhere, noZoneHere, "ailleurs.fr"));
    check("records of a domain the zone's host does not serve: listed, each present: null, zone: null", listed.zone === null && listed.records.length > 0 && listed.records.every((r) => r.present === null), JSON.stringify(listed));
    const noKeyHere = { module: { zoneOf: async () => { throw Object.assign(new Error("No key of the zone's host on this machine."), { code: EXIT.NOT_CONFIGURED }); } } };
    const unread = await settle(facade.askedRecords(eElsewhere, noKeyHere, "ailleurs.fr"));
    check("... and on a machine without the zone's key (its DNS kept elsewhere): listed the same, the reason said", !unread.refused && unread.zone === null && unread.zoneUnread?.code === EXIT.NOT_CONFIGURED && unread.records.length === listed.records.length, JSON.stringify(unread));
    const closedHere = { module: { zoneOf: async () => { throw Object.assign(new Error("closed"), { code: EXIT.LOCKED }); } } };
    check("... a closed vault stays an answer of its own (2), never \"elsewhere\"", (await rejects(facade.askedRecords(eElsewhere, closedHere, "ailleurs.fr")))?.code === EXIT.LOCKED);
    const notWritten = await rejects(facade.publishRecords(eElsewhere, noKeyHere, "ailleurs.fr"));
    check("... publish-records writes nothing there: the zone's own code (7), the records carried for the command line", notWritten?.code === EXIT.NOT_CONFIGURED && Array.isArray(notWritten.records) && notWritten.records.length === listed.records.length, notWritten?.message);
    const notServed = await rejects(facade.publishRecords(eElsewhere, noZoneHere, "ailleurs.fr"));
    check("... and no zone of that name: not found (4), the records carried", notServed?.code === EXIT.NOT_FOUND && Array.isArray(notServed.records), notServed?.message);

    // Final review, 20/10/2026 (6.26): a sending domain under the zone's apex, whose domain has a
    // DMARC. That DMARC covers it: nothing written at the sending domain, said with where it lives.
    const sub = memoryEmail({ domains: { "mail.parent.fr": "pending" } });
    const eSub = await facade.openEmail({ module: sub.module, credential: () => "account-key", projectDir: project({}) });
    const parentZone = memoryDns({ zones: [{ name: "parent.fr", records: [{ type: "TXT", name: "_dmarc.parent.fr", content: "v=DMARC1; p=reject" }] }] });
    const subOut = await facade.publishRecords(eSub, { module: parentZone.module }, "mail.parent.fr");
    check("a sending domain under a domain whose DMARC covers it: no DMARC written at the sending domain, no observation one, said with where it lives (6.26)", parentZone.zone("parent.fr").records.filter((r) => r.name === "_dmarc.mail.parent.fr").length === 0 && !subOut.observationDmarc && subOut.keptDmarc?.[0]?.at === "_dmarc.parent.fr" && /p=reject/.test(subOut.keptDmarc[0].kept ?? ""), JSON.stringify(subOut));
    sub.domain("mail.parent.fr").records.push({ type: "TXT", name: "_dmarc.mail.parent.fr", content: "v=DMARC1; p=quarantine", purpose: "dmarc" });
    const subOut2 = await facade.publishRecords(eSub, { module: parentZone.module }, "mail.parent.fr");
    check("... nor the DMARC the sender asks for there: kept out, said with what it asked", parentZone.zone("parent.fr").records.filter((r) => r.name === "_dmarc.mail.parent.fr").length === 0 && (subOut2.keptDmarc ?? []).some((k) => k.at === "_dmarc.parent.fr" && /p=quarantine/.test(k.asked ?? "")), JSON.stringify(subOut2));
    const flat = memoryDns({ zones: [{ name: "parent.fr" }] });
    const flatOut = await facade.publishRecords(eSub, { module: flat.module }, "mail.parent.fr");
    check("... while a domain without one leaves the sending domain its own, at p=none", flat.zone("parent.fr").records.some((r) => r.name === "_dmarc.mail.parent.fr" && /p=none/.test(r.content)) && !(flatOut.keptDmarc ?? []).length, JSON.stringify(flatOut));
    // 6.33: what a person creates by hand follows the same rules as what the zone receives.
    const hand = facade.recordsByHand("ailleurs.fr", [{ type: "TXT", name: "_dmarc.ailleurs.fr", content: "v=DMARC1; p=quarantine; rua=mailto:r@x.test", purpose: "dmarc" }, { type: "MX", name: "send.ailleurs.fr", content: "mx.test", priority: 10 }], { dmarc: true });
    check("records created by hand: a DMARC the sender suggests stricter given at p=none, said, with the notes that keep one SPF and one DMARC per name (6.33)", hand.records.some((r) => r.name === "_dmarc.ailleurs.fr" && /^v=DMARC1; p=none; rua=/.test(r.content)) && hand.dmarcAtNone?.length === 1 && hand.notes.some((x) => /One SPF and one DMARC per name/.test(x)), JSON.stringify(hand));
    const handObs = facade.recordsByHand("ailleurs.fr", [{ type: "MX", name: "send.ailleurs.fr", content: "mx.test", priority: 10 }], { dmarc: false });
    check("... the observation DMARC where the sender asks for none, to create only where the domain has none", handObs.records.some((r) => r.name === "_dmarc.ailleurs.fr" && r.content === "v=DMARC1; p=none" && r.onlyIfNone === true), JSON.stringify(handObs));
    check("... and the records listed for a zone the harness cannot read carry them (byHand)", Array.isArray(listed.byHand?.records) && listed.byHand.records.some((r) => r.onlyIfNone === true) && Array.isArray(listed.byHand.notes), JSON.stringify(listed.byHand));
  }

  // ── 6. The command line ──────────────────────────────────────────────────────────────────
  {
    const run = (args, cwd = WORK) =>
      new Promise((ok) => {
        const child = spawn(process.execPath, [join(SCRIPTS, "email", "email.mjs"), ...args], { windowsHide: true, cwd, env: { ...process.env, HYPERVIBE_STACK_HOME: HOME } });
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
    {
      // The facade names each sender's variables (8g: /add-email writes the project's lines from
      // them), as its module declares them, names only.
      const listed = r.json?.providers ?? [];
      const wrong = [];
      for (const { provider, meta } of await facade.shippedProviders()) {
        const v = listed.find((x) => x.provider === provider)?.variables;
        if (!v || v.key !== meta.env?.key || v.sender !== meta.env?.sender || (v.senderName ?? null) !== (meta.env?.senderName ?? null)) wrong.push(provider);
      }
      check("providers names each sender's variables as its module declares them, names only (8g)", listed.length > 0 && wrong.length === 0, wrong.join(", "));
    }
    check("providers: the senders this harness ships, and what their keys can be limited to", r.code === 0 && Array.isArray(r.json?.providers), r.out);
    const listed = r.json?.providers ?? [];
    const own = await Promise.all(listed.map(async (p) => ({ p, meta: (await load(`email/providers/${p.provider}/index.mjs`)).meta })));
    check("... each with its sender's variable and its test address, the module's own (what the skills read)", listed.length > 0 && own.every(({ p, meta }) => p.senderVariable === (meta.env?.sender ?? null) && p.senderVariable && p.testSender === (meta.env?.testSender ?? null)), JSON.stringify(listed));
    r = await run(["which", "--project-dir", project({})]);
    check("which: one JSON object", r.code === 0 && r.json?.ok === true && "provider" in r.json, r.out);
    r = await run(["nimporte"]);
    check("an unknown verb: the usage, nothing opened", r.code === EXIT.ERROR && /Usage/.test(r.json?.error ?? ""), r.out);
    const first = (await facade.shippedProviders())[0];
    if (first) {
      r = await run(["templates", "--provider", first.provider]);
      check("templates: the three roles of the code a project receives, with their packages (none for a layer that sends with fetch alone), no key read", r.code === 0 && same(r.json?.templates?.map((t) => t.role).sort(), [...C.TEMPLATE_ROLES].sort()) && r.json.templates.every((t) => Array.isArray(t.packages)), r.out);
      const dir = project({ "package.json": { name: "site" } });
      r = await run(["template", "mail", "--provider", first.provider, "--project-dir", dir, "--write"]);
      check("template --write: the file at its place in the project's web folder", r.code === 0 && r.json?.written === true && existsSync(join(dir, r.json.path)), r.out);
      r = await run(["template", "mail", "--provider", first.provider, "--project-dir", dir, "--write"]);
      check("... never over a file already there without --replace", r.code === EXIT.ERROR && /already exists/.test(r.json?.error ?? ""), r.out);
    }
    r = await run(["snapshot", "--project-dir", project({ ".env": "RESEND_API_KEY=re_secret_value_1234567890\nCONTACT_RECIPIENT_EMAIL=moi@site.test\n" })]);
    check("snapshot: the names of the project's email variables, never a value", r.code === 0 && r.json?.variables?.includes("CONTACT_RECIPIENT_EMAIL") && !r.out.includes("re_secret_value"), r.out);
    r = await run(["inventory", "--project-dir", project({})]);
    check("inventory without a manifest: said absent, nothing read", r.code === 0 && r.json?.manifest === "absent", r.out);
  }

  // ── 7. Where this harness keeps the account's key ──────────────────────────────────────
  {
    const secret = { item: "SENDER", field: "api_key", env: ["SENDER_API_KEY"], label: "the sender account's key" };
    if (creds.KEPT_IN === "vault") {
      check("here the account's key is in the vault, and projects' keys are made here (D1)", creds.MAKES_PROJECT_KEYS === true);
      let read = creds.managementCredential(secret, { readVault: () => "from-vault", env: {} });
      check("read in the vault", read() === "from-vault");
      // Revue finale 6.48: nothing hands the account's key down, so a variable named like a handed-
      // down key, left on the machine, is never read before the vault.
      read = creds.managementCredential(secret, { readVault: () => "from-vault", env: { HV_SENDER_API_KEY: "left-on-the-machine" } });
      check("a variable named like a key handed down (HV_SENDER_API_KEY) never wins over the vault (6.48)", read() === "from-vault" && typeof creds.handDown !== "function");
      read = creds.managementCredential(secret, { readVault: () => { throw Object.assign(new Error("expired"), { code: EXIT.EXPIRED }); }, env: { SENDER_API_KEY: "stale" } });
      const closed = thrown(() => read());
      check("a closed vault is said as such, with what to do (rule 4, S32)", closed?.code === EXIT.EXPIRED && /vault is closed/.test(closed.message));
    } else {
      check("a collaborator holds the project's key, in the project's files, and makes none (D1)", creds.KEPT_IN === "project" && creds.MAKES_PROJECT_KEYS === false);
      const dir = project({ "apps/web/.env.local": "SENDER_API_KEY=cle-du-projet\n" });
      check("... read where the site lives, apps/web included (C4)", creds.managementCredential(secret, { projectDir: dir })() === "cle-du-projet");
      const none = project({ ".env": "SENDER_API_KEY=changeme\n" });
      check("... a placeholder is no key: not set up, with who provides it", thrown(() => creds.managementCredential(secret, { projectDir: none })())?.code === EXIT.NOT_CONFIGURED);
    }
  }

  // ── 8. The quota report reads the senders through their facade (lot 8, step 5d: S31, S32) ──
  {
    const report = join(SCRIPTS, "quotas-fetch.mjs");
    const src = existsSync(report) ? readFileSync(report, "utf8") : "";
    if (src.includes("fetchEmailSenders")) {
      const [, rest = ""] = src.split("// ─── Keys:");
      const [keys = "", tail = ""] = rest.split("// ─── End of the keys");
      check("the quota report reads each shipped sender's account key in its keys block, and opens its module with it", /shippedProviders\(\)/.test(keys) && /managementCredential\(meta\.secret\)\(\)/.test(keys) && /openEmail\(\{[^}]*credential: \(\) => key/.test(keys));
      check("... what was sent and the plan's allowance come from the module's quotas(), never an address or a figure typed in the report", /value\.module\.quotas\(\)/.test(tail) && !/api\.brevo\.com|api\.resend\.com|emailsPerDay: \d|emailsPerMonth: \d|quotas-limits/.test(src));
      check("... a closed vault said as such, never \"not configured\" (S32), and no key said self-healed that nothing makes (S31)", /error\.code === 2 \|\| error\.code === 3/.test(tail) && /verrouill/.test(tail) && !/ensureResendFullAccessKey|justCreated|writeUserEnv/.test(src));
      // Final review, 20/10/2026 (6.19): one sender that failed took every sender's figures with it.
      check("... each sender's quotas() in a try of its own: one that fails gets its own line with its reason, the others keep theirs", /try \{\s*q = await value\.module\.quotas\(\);\s*\} catch \(e\) \{[\s\S]*?return svc\(provider, label, false, \[\], note\);\s*\}/.test(tail));
    }
  }
} finally {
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
  const creds = await load("email/credentials.mjs");
  const opener = await load("email/email.mjs");
  let fetched = 0;
  const fetchImpl = async () => {
    fetched += 1;
    throw new Error("no network in this recette");
  };
  const dir = join(SCRIPTS, "email", "providers");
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
      const opened = await opener.openEmail({ module: mod, credential, fetchImpl });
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

// ── /start-hypervibe-code names no email service (S41; lot 8, 7e): its name, its vault item, its page and its API
// are its module's, said by the facade (providers, which, requirements, status) ──
{
  const fs = await import("node:fs");
  const dir = join(SCRIPTS, "email", "providers");
  const escape = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const namesIn = (text, words) => words.filter((w) => new RegExp(`(^|[^A-Za-z0-9_])${escape(w)}(?![A-Za-z0-9_])`).test(text));
  const words = [];
  for (const p of fs.readdirSync(dir).filter((x) => fs.existsSync(join(dir, x, "index.mjs"))).sort()) {
    const { meta } = await import(pathToFileURL(join(dir, p, "index.mjs")).href);
    words.push(...[meta.displayName, meta.secret?.item, meta.keysPage, ...(meta.guard ?? []).map((g) => g.host)].filter(Boolean));
  }
  const start = startText(join(SCRIPTS, ".."));
  const named = namesIn(start, words);
  check(`/start-hypervibe-code names no email service, neither its name, its vault item, its page nor its API (${words.length} words read in the modules): the facade says them (S41)`, words.length > 0 && named.length === 0, named.join(", "));
  check("... and that check sees a service named in a step", namesIn(`node "$VAULT" get ${words[1] ?? "X"} api_key`, words).length > 0);
}

// ── The internal skills that read or describe keys never describe a sender in place of its module
// (S41; lot 8, 7f): its vault item, its page, its API and its keys' variables are its module's.
// Naming a sender as an example stays allowed (the documentation's rule: a default as an example) ──
{
  const fs = await import("node:fs");
  const dir = join(SCRIPTS, "email", "providers");
  const escape = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const namesIn = (text, words) => words.filter((w) => new RegExp(`(^|[^A-Za-z0-9_])${escape(w)}(?![A-Za-z0-9_])`).test(text));
  const words = [];
  for (const p of fs.readdirSync(dir).filter((x) => fs.existsSync(join(dir, x, "index.mjs"))).sort()) {
    const { meta } = await import(pathToFileURL(join(dir, p, "index.mjs")).href);
    words.push(...[meta.secret?.item, meta.keysPage, ...(meta.guard ?? []).map((g) => g.host), meta.env?.key, ...(meta.secret?.env ?? [])].filter(Boolean));
  }
  const unique = [...new Set(words)];
  const named = [];
  for (const skill of ["_check-deps", "_get-secret", "_detect-project-root", "_collect-secret", "_ensure-vault"]) {
    const file = join(SCRIPTS, "..", "skills", skill, "SKILL.md");
    if (fs.existsSync(file)) for (const w of namesIn(fs.readFileSync(file, "utf8"), unique)) named.push(`${skill}: ${w}`);
  }
  check(`the internal skills that read or describe keys name no sender's vault item, page, API or key variable (${unique.length} words read in the modules): its module says them (S41)`, unique.length > 0 && named.length === 0, named.join(", "));
}

// ── The senders' registry entries are their modules' (lot 8, step 7c) ──
// Each sender's module words its whole entry (French, and English in i18n); the facade writes it
// into a project's registry (--apply) through the registry's own checks; the catalogue refuses the
// senders' keys, naming the facade.
{
  const fs = await import("node:fs");
  const { spawnSync: run } = await import("node:child_process");
  const REQUIRED = ["key", "name", "address", "country", "purpose", "retention", "legalBasis", "privacyUrl"];
  const dir = join(SCRIPTS, "email", "providers");
  const providers = fs.readdirSync(dir).filter((x) => fs.existsSync(join(dir, x, "index.mjs"))).sort();
  const subs = {};
  const holes = [];
  for (const p of providers) {
    const sub = await (await import(pathToFileURL(join(dir, p, "index.mjs")).href)).subprocessor();
    subs[p] = sub;
    const e = sub?.entry;
    const missing = e ? REQUIRED.filter((f) => typeof e[f] !== "string" || !e[f].trim()) : ["(no entry)"];
    if (!e || sub.key !== e.key || missing.length || !Array.isArray(e.dataTypes) || typeof e.isEUResident !== "boolean" || !e.i18n?.en?.purpose) holes.push(`${p}: ${missing.join(", ") || "incomplete"}`);
  }
  check(`each sender's module words its whole registry entry, in French and English (${providers.length})`, providers.length > 0 && holes.length === 0, holes.join(" | "));
  const UPP = join(SCRIPTS, "update-privacy-policy.mjs");
  if (fs.existsSync(UPP)) {
    const proj = mkdtempSync(join(tmpdir(), "hv-email-registry-"));
    fs.writeFileSync(join(proj, "package.json"), JSON.stringify({ name: "demo", dependencies: { next: "15.0.0" } }));
    const first = providers[0];
    const applied = run(process.execPath, [join(SCRIPTS, "email", "email.mjs"), "subprocessor", "--provider", first, "--apply", "--project-dir", proj], { encoding: "utf8", env: { ...process.env, HYPERVIBE_STACK_HOME: proj } });
    const regFile = join(proj, "src", "lib", "subprocessors.json");
    const reg = fs.existsSync(regFile) ? JSON.parse(fs.readFileSync(regFile, "utf8")) : [];
    check("... written into a project's registry by the facade (--apply), through the registry's own checks", applied.status === 0 && reg.some((x) => x.key === subs[first].key && x.name === subs[first].entry.name), `${applied.status} ${String(applied.stdout + applied.stderr).slice(0, 300)}`);
    // Revue finale 6.44: a project marked as a private tool keeps no registry; the facade said
    // "applied" all the same. It reads what the registry's script answered (one helper for the six
    // facades that write an entry).
    const privateTool = mkdtempSync(join(tmpdir(), "hv-email-private-"));
    fs.writeFileSync(join(privateTool, "package.json"), JSON.stringify({ name: "outil", dependencies: { next: "15.0.0" } }));
    const { PRIVATE_TOOL_MARKER } = await import(pathToFileURL(join(SCRIPTS, "privacy", "layout.mjs")).href);
    fs.writeFileSync(join(privateTool, "CLAUDE.md"), `# outil\n\n${PRIVATE_TOOL_MARKER}\n`);
    const kept = run(process.execPath, [join(SCRIPTS, "email", "email.mjs"), "subprocessor", "--provider", first, "--apply", "--project-dir", privateTool], { encoding: "utf8", env: { ...process.env, HYPERVIBE_STACK_HOME: privateTool } });
    let keptOut = null;
    try {
      keptOut = JSON.parse(kept.stdout);
    } catch {
      keptOut = null;
    }
    check("... a project marked as a private tool: nothing written, and the facade says so, never \"applied\" (6.44)", kept.status === 0 && keptOut?.applied === false && /private tool/.test(keptOut?.reason ?? "") && !fs.existsSync(join(privateTool, "src", "lib", "subprocessors.json")) && !fs.existsSync(join(privateTool, "lib", "subprocessors.json")), `${kept.status} ${String(kept.stdout + kept.stderr).slice(0, 300)}`);
    fs.rmSync(privateTool, { recursive: true, force: true });
    const facades = ["email/email.mjs", "dns/dns.mjs", "db/db.mjs", "storage/storage.mjs", "host/host.mjs", "process/process.mjs", "host/through-forge.mjs"].filter((f) => fs.existsSync(join(SCRIPTS, f)));
    const own = facades.filter((f) => { const src = fs.readFileSync(join(SCRIPTS, f), "utf8"); return /update-privacy-policy\.mjs/.test(src) || /applied: true/.test(src); });
    check("... and every facade that writes an entry goes through that one helper, never its own call nor a bare \"applied: true\" (6.44)", facades.length >= 6 && own.length === 0, own.join(", "));
    const accepted = providers.map((p) => [subs[p].key, run(process.execPath, [UPP, "--add", subs[p].key], { cwd: proj, encoding: "utf8" })]).filter(([, r]) => r.status === 0 || !/email\.mjs subprocessor/.test(r.stderr));
    check("... and the catalogue refuses their keys (--add), naming the facade", accepted.length === 0, accepted.map(([k, r]) => `${k}: ${r.status} ${String(r.stderr).slice(0, 160)}`).join(" | "));
    fs.rmSync(proj, { recursive: true, force: true });
  } else {
    check("(this harness keeps no privacy registry: nothing is written here)", true);
  }
  // The skills write a sender's entry through the facade: none takes its key any more to add it to
  // the catalogue, which would refuse it.
  const skillsDir = join(SCRIPTS, "..", "skills");
  const oldWay = [];
  for (const s of fs.readdirSync(skillsDir).sort()) {
    const f = join(skillsDir, s, "SKILL.md");
    if (!fs.existsSync(f)) continue;
    if (fs.readFileSync(f, "utf8").split("\n").some((line) => /(?:\$EMAIL"?|email\.mjs"?)\s+subprocessor\b[^\n]*\|\s*node -e/.test(line))) oldWay.push(s);
  }
  check("... and no skill takes a sender's key to add it to the catalogue: they write through the facade", oldWay.length === 0, oldWay.join(", "));
}

{
  // The agent's mail helper (lot 8, step 8g): runtime code of the project's agent, which cannot import
  // the harness's modules, held equal to them here. It reads each shipped sender's key, its sender
  // address and its sender name by the names its module declares, and no key of a sender this harness
  // does not ship.
  const helper = join(SCRIPTS, "..", "templates", "agent", "mail.ts");
  if (existsSync(helper)) {
    const text = readFileSync(helper, "utf8");
    const shipped = await facade.shippedProviders();
    const declared = shipped.flatMap(({ meta }) => [meta.env?.key, ...(Array.isArray(meta.env?.projectKey) ? meta.env.projectKey : []), meta.env?.sender, meta.env?.senderName].filter(Boolean));
    const missing = declared.filter((n) => !text.includes(`process.env.${n}`));
    const keys = [...text.matchAll(/process\.env\.([A-Z0-9_]+_API_KEY)\b/g)].map((m) => m[1]);
    const strangers = [...new Set(keys)].filter((k) => !shipped.some(({ meta }) => meta.env?.key === k));
    check("the agent's mail helper reads each sender's variables by the names its module declares, and no key of a sender not shipped (8g)", declared.length > 0 && missing.length === 0 && strangers.length === 0, JSON.stringify({ missing, strangers }));
  }
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exitCode = failures ? 1 : 0;
