#!/usr/bin/env node
// test-email-scaleway-tem.mjs - The Scaleway Transactional Email module of the email capability
// (scripts/email/providers/scaleway-tem/, 26/11/2026), against a copy of its API and of Scaleway's
// account API in memory (fixtures/fake-scaleway-tem.mjs, fixtures/fake-scaleway-account.mjs), and
// on the loopback for the command line; with what it brought to the harness around it: the rule
// of choice (B1 of scripts/email/contract.mjs: proposed first for a project with a domain of its own
// on the European stack, Brevo otherwise, the default stack unchanged), the account's key that
// carries its line (scripts/stack/account-keys.mjs), a record written only where its name holds
// none (B3), a key in two fields (B4), the guardrail in both directions (rule 5e), and what
// /delete-project does with it; and the plan of a Project (02/12/2026): chosen once where a Project
// has none, never changed where it has one, a refusal said for what it is, and a domain just created
// read back until Scaleway serves it. Nothing reaches Scaleway nor the network.
//
//   node tests/test-email-scaleway-tem.mjs

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const ROOT = join(SCRIPTS, "..");
const WORK = mkdtempSync(join(tmpdir(), "hv-scaleway-tem-"));
const HOME = join(WORK, "home");
process.env.HYPERVIBE_STACK_HOME = HOME;

const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { EXIT, assertModule, costProblems } = await load("stack/contract.mjs");
const C = await load("email/contract.mjs");
const tem = await load("email/providers/scaleway-tem/index.mjs");
const facade = await load("email/email.mjs");
const creds = await load("email/credentials.mjs");
const { PRESETS, applyPreset } = await load("stack/preset.mjs");
const { accountKeys } = await load("stack/account-keys.mjs");
const { revokeOwnKeys } = await load("delete-project/_zone.mjs");
const { fakeScalewayAccount } = await load("../tests/fixtures/fake-scaleway-account.mjs");
const { fakeScalewayTem, startFakeScalewayTem } = await load("../tests/fixtures/fake-scaleway-tem.mjs");
const { memoryDns } = await load("../tests/fixtures/dns-memory.mjs");
const { decide } = await import(pathToFileURL(join(ROOT, "hooks", "rules.mjs")).href);
const { openCodeSays } = await load("../tests/fixtures/opencode-glob.mjs");

let checks = 0;
let failures = 0;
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
const noNetwork = async (url) => {
  throw new Error(`no network in this recette (${url})`);
};

/** An account whose own key holds the stack's lines, `withTem` deciding whether it holds this
 *  module's too (a key made before 26/11/2026 does not). */
function anAccount({ withTem = true } = {}) {
  const account = fakeScalewayAccount({ passthrough: noNetwork });
  const callerApp = [...account.applications.values()][0];
  const sets = ["ContainersFullAccess", "IAMManager", "ProjectManager", ...(withTem ? ["TransactionalEmailFullAccess"] : [])];
  const policyId = randomUUID();
  account.policies.set(policyId, { id: policyId, name: "hypervibe-ressources", organization_id: account.organizationId, application_id: callerApp.id, rules: [{ permission_set_names: sets, organization_id: account.organizationId }] });
  const temApi = fakeScalewayTem({ account, foreign: ["pris.fr"] });
  const credential = () => ({ accessKeyId: account.callerKey.accessKeyId, secretKey: account.callerKey.secretAccessKey });
  return { account, temApi, credential };
}

try {
  // ── 1. The module as the contract wants it ─────────────────────────────────────────────
  console.log("── 1. Le module, tel que le contrat le veut ──");
  {
    const p = assertModule(tem, C.MANAGEMENT);
    check("the module conforms to the email contract (required verbs, optional ones or their procedure, common verbs)", p.length === 0, p.join("; "));
    check("... it says what it costs, dated and sourced (rule 6)", costProblems(tem.meta.costs).length === 0, costProblems(tem.meta.costs).join("; "));
    const m = tem.meta;
    check("its key is the stack's own (vault item SCALEWAY, a pair), nothing of it in the environment", m.secret.item === "SCALEWAY" && same(m.secret.fields, { accessKeyId: "access_key_id", secretKey: "secret_access_key" }) && Array.isArray(m.secret.env) && m.secret.env.length === 0);
    check("a project's key: limited to sending and to its Project's domains, made by the harness (D1, restricted)", m.projectKey.level === "restricted" && m.projectKey.sending === true && m.projectKey.domain === true && m.projectKey.byApi === true && /SETUP\.md#project-key$/.test(m.projectKey.procedure));
    check("... filed under two variables, its secret and its Project (A1), the first one what tells a project uses it", same(C.projectKeyVariables(m), ["SCALEWAY_TEM_SECRET_KEY", "SCALEWAY_TEM_PROJECT_ID"]) && m.detect.env.includes(m.env.key) && m.env.sender === "SCALEWAY_TEM_FROM_EMAIL" && !("testSender" in m.env));
    check("no variable under SCW_, which Scaleway's containers reserve", !JSON.stringify(m.env).includes("SCW_"));
    check("offered only for a project with a domain (proposal.only), ranked after Brevo and Resend, with its reason", m.proposal.only === "with-domain" && m.proposal.rank > 2 && /domain/.test(m.proposal.reason));
    check("it has no senders of its own, nor a key renewed in place: each said, with its procedure", ["senders", "addSender", "renewProjectSecret"].every((v) => typeof tem[v] !== "function" && /SETUP\.md#/.test(m.unsupported[v])));
    check("it carries the clock's alerts (C1, 27/11/2026): alertChannel, and a description its key and its Project fill", typeof tem.alertChannel === "function" && !m.unsupported.alertChannel && C.alertDeliveryProblems(m.alertDelivery).length === 0 && m.alertDelivery.auth.secret === "SCALEWAY_TEM_ALERT_KEY" && m.alertDelivery.key.field === "secret_access_key" && Boolean(m.alertDelivery.fields.projectId));
    const sheet = readFileSync(join(SCRIPTS, "email", "providers", "scaleway-tem", "SETUP.md"), "utf8");
    const anchors = [...new Set([m.projectKey.procedure, ...Object.values(m.unsupported), `${"x"}#keys`, "x#rights", "x#domain", "x#prepare", "x#offer"].map((p) => p.split("#")[1]))];
    check("every anchor the module points at is a section of its sheet", anchors.every((a) => sheet.includes(`{#${a}}`)), anchors.filter((a) => !sheet.includes(`{#${a}}`)).join(", "));
    const costLine = sheet.split(/\r?\n/).find((l) => l.startsWith("- **Cost**")) ?? "";
    check("its sheet and its costs say the plan the harness chooses for a project's Project (Essential, no commitment), and count the 300 emails per Project's subscription, never per organisation", /harness chooses/.test(costLine) && /#offer/.test(costLine) && /no commitment/.test(costLine) && /no commitment/.test(m.costs.free) && /harness chooses/.test(m.costs.free) && !/per organisation/.test(`${costLine} ${m.costs.free}`) && /Select a plan/.test(sheet) && tem.OFFER === "essential", costLine);
    const roles = (await tem.templates()).map((t) => t.role).sort();
    check("the three roles of the code a project receives, no package (fetch alone)", same(roles, [...C.TEMPLATE_ROLES].sort()) && tem.meta.templates.packages.length === 0);
    const mail = readFileSync(join(SCRIPTS, "email", "providers", "scaleway-tem", "templates", "mail.ts"), "utf8");
    check("its mail layer: Scaleway's API in fr-par, the project's two variables, read at the first send, the links to localhost refused, no SDK", /api\.scaleway\.com\/transactional-email\/v1alpha1\/regions\/fr-par\/emails/.test(mail) && /process\.env\.SCALEWAY_TEM_SECRET_KEY/.test(mail) && /process\.env\.SCALEWAY_TEM_PROJECT_ID/.test(mail) && /refuseLocalLinks/.test(mail) && !/^import /m.test(mail) && /function credentials\(\)/.test(mail) && !/^const .*process\.env/m.test(mail));
    const files = ["index.mjs", "SETUP.md", "templates/mail.ts", "templates/contact-router.ts", "templates/auth-router-with-reset.ts"].map((f) => readFileSync(join(SCRIPTS, "email", "providers", "scaleway-tem", f), "utf8"));
    const dashes = [String.fromCodePoint(0x2013), String.fromCodePoint(0x2014)];
    const escape = new RegExp(`${"\\\\"}u[0-9a-fA-F]{4}`);
    check("no em or en dash, and no Unicode escape sequence, in the module's files", files.every((t) => !dashes.some((d) => t.includes(d)) && !escape.test(t)));
    const ruleSet = (await tem.rules()).rules;
    check("its rules for a project's block: ids of its own, in French", ruleSet.length === 2 && ruleSet.every((r) => r.id.startsWith("email-scaleway-tem-") && r.scope === "project" && /clé|domaine/.test(r.text)));
    const sub = await tem.subprocessor();
    check("its registry entry: Scaleway SAS, in the EU, worded in French and English", sub.key === "scaleway-tem" && sub.entry.isEUResident === true && sub.entry.country === "FR" && Boolean(sub.entry.i18n?.en?.purpose));
  }

  // ── 2. A key in two fields (B4) ────────────────────────────────────────────────────────
  console.log("\n── 2. Une clé en deux champs (B4) ──");
  {
    const asked = [];
    const read = creds.managementCredential(tem.meta.secret, { readVault: (item, field) => (asked.push(`${item}.${field}`), `${field}-value`), env: { SCW_SECRET_KEY: "dans-l-environnement" } });
    check("both fields read in the vault, under the one item, and handed as a pair", same(read(), { accessKeyId: "access_key_id-value", secretKey: "secret_access_key-value" }) && same(asked, ["SCALEWAY.access_key_id", "SCALEWAY.secret_access_key"]));
    const locked = creds.managementCredential(tem.meta.secret, { readVault: () => { throw Object.assign(new Error("locked"), { code: EXIT.LOCKED }); } });
    let e = null;
    try {
      locked();
    } catch (x) {
      e = x;
    }
    check("a closed vault rises as such (rule 4), never \"no key\"", e?.code === EXIT.LOCKED && /vault is closed/.test(e.message));
    const half = creds.managementCredential(tem.meta.secret, { readVault: (item, field) => { if (field === "secret_access_key") throw Object.assign(new Error("no field"), { code: EXIT.FIELD_NOT_FOUND }); return "x"; }, env: { SCW_SECRET_KEY: "dans-l-environnement" } });
    e = null;
    try {
      half();
    } catch (x) {
      e = x;
    }
    check("a field the vault does not hold: not set up (7), and never taken from the environment", e?.code === EXIT.NOT_CONFIGURED && /secret_access_key/.test(e.message));
    const one = creds.managementCredential({ item: "SENDER", field: "api_key", env: ["SENDER_KEY"], label: "x" }, { readVault: () => "seule" });
    check("a key in one field reads as before", one() === "seule");
  }

  // ── 3. The account, its rights, its domains ────────────────────────────────────────────
  console.log("\n── 3. Le compte, ses droits, ses domaines ──");
  const { account, temApi, credential } = anAccount();
  const dir = project({ "package.json": { name: "boutique" }, ".hypervibe/resources.json": { version: 1, project: "boutique", resources: [] } });
  const open = async (projectDir = dir) => facade.openEmail({ module: tem, credential, fetchImpl: temApi.fetch, projectDir, env: {} });
  {
    let e = await open();
    const st = await e.module.status();
    check("status: the key answers, its organisation said, nothing missing", st.signedIn === true && st.account === account.organizationId && Array.isArray(st.missing) && st.missing.length === 0, JSON.stringify(st));
    const old = anAccount({ withTem: false });
    const eOld = await facade.openEmail({ module: tem, credential: old.credential, fetchImpl: old.temApi.fetch, projectDir: dir, env: {} });
    const stOld = await eOld.module.status();
    check("a key made before this module (no Transactional Email line): said missing, with the procedure that adds it", stOld.signedIn === true && same(stOld.missing, ["TransactionalEmailFullAccess (on all Projects)"]) && /SETUP\.md#rights$/.test(stOld.procedure), JSON.stringify(stOld));
    check("... and the gesture that adds it through the person's sign-in, proposed, never run from here (make-key --refresh-rules, 27/11/2026)", stOld.refresh?.script === "scripts/host/providers/scaleway/make-key.mjs" && same(stOld.refresh.args, ["--refresh-rules"]) && typeof stOld.refresh.says === "string", JSON.stringify(stOld.refresh));
    check("... a key that has every line: nothing proposed", st.refresh === undefined);
    // The module keeps one configuration at a time, like every module: the account of this
    // section is opened again.
    e = await open();
    const req = await tem.requirements();
    check("requirements: the stack's key, the line of this service with the ones it needs to make a project's key", req.secrets[0].item === "SCALEWAY" && same(req.secrets[0].rights, ["TransactionalEmailFullAccess", "IAMManager", "ProjectManager"]));

    check("an account without a domain: none, after a read that worked (rule 4)", same(await e.module.domains(), []) && (await e.module.domain("monsite.fr")) === null);
    const added = await facade.addDomain(e, "monsite.fr");
    const scope = [...account.projects.values()].find((p) => p.name === "hypervibe-boutique");
    const stored = [...temApi.domains.values()].find((d) => d.name === "monsite.fr");
    check("a domain added: in the project's own Scaleway Project (hypervibe-<project>, made for it), never autoconfigured", added.created === true && Boolean(scope) && stored?.project_id === scope.id && stored.autoconfig === false, JSON.stringify({ projects: [...account.projects.values()].map((p) => p.name), stored: stored?.project_id, name: tem.projectNameOf(dir) }));
    check("... recorded in the project's manifest", facade.manifestEmail(dir).domains.some((d) => d.name === "monsite.fr" && d.provider === "scaleway-tem"));
    check("... its Project had no plan: the pay-as-you-go one chosen first, and said in the answer the facade hands on (offer)", same(added.offer, { name: "essential", chosen: true, includedMonthlyEmails: 300 }) && temApi.subscriptions.get(scope.id)?.offer_name === "essential", JSON.stringify(added.offer));
    const recs = added.records;
    const byPurpose = Object.fromEntries(recs.map((r) => [r.purpose, r]));
    check("its records read in detail and made full: SPF at the domain, DKIM under its selector, DMARC, the blackhole MX split into priority and exchange", byPurpose.spf?.type === "TXT" && byPurpose.spf.name === "monsite.fr" && /include:_spf\.scw-tem\.cloud/.test(byPurpose.spf.content) && byPurpose.dkim?.name === `${scope.id}._domainkey.monsite.fr` && byPurpose.dmarc?.name === "_dmarc.monsite.fr" && byPurpose.mx?.type === "MX" && byPurpose.mx.priority === 10 && byPurpose.mx.content === "blackhole.scw-tem.cloud", JSON.stringify(recs));
    check("... the MX only where its name holds none (B3)", byPurpose.mx.onlyIfNone === true && !recs.some((r) => r.type === "TXT" && r.onlyIfNone));
    const again = await facade.addDomain(e, "monsite.fr");
    check("added again: found, never created twice (rule 3), and no plan read nor chosen again", again.created === false && [...temApi.domains.values()].filter((d) => d.name === "monsite.fr").length === 1 && again.offer === undefined && temApi.calls.filter((c) => c.method === "PATCH").length === 1);
    const taken = await rejects(e.module.addDomain("pris.fr"));
    check("a domain another Scaleway account holds: said so, nothing more", taken?.code === EXIT.ERROR && /another Scaleway account holds it/.test(taken.message));
    check("the statuses in the contract's words", tem.statusOf("checked") === "verified" && tem.statusOf("unchecked") === "pending" && tem.statusOf("autoconfiguring") === "pending" && tem.statusOf("invalid") === "failed" && tem.statusOf("revoked") === "revoked");

    // B3: the zone receives the records, the domain's own mail kept.
    const withMail = memoryDns({ zones: [{ name: "monsite.fr", records: [{ type: "MX", name: "monsite.fr", content: "mx1.registrar.example", priority: 10 }] }] });
    const pub = await facade.publishRecords(e, { module: withMail.module }, "monsite.fr");
    const z = withMail.zone("monsite.fr").records;
    check("a domain that receives mail keeps its MX alone: the blackhole is not written beside it, and that is said (B3)", z.filter((r) => r.type === "MX").length === 1 && z.some((r) => r.type === "MX" && r.content === "mx1.registrar.example") && pub.keptBesides?.some((k) => k.type === "MX"), JSON.stringify({ pub, z }));
    check("... the SPF, the DKIM and the DMARC written, the DMARC at p=none whatever Scaleway suggests", z.some((r) => r.type === "TXT" && r.name === "monsite.fr" && /spf1/.test(r.content)) && z.some((r) => r.name === `${scope.id}._domainkey.monsite.fr`) && z.some((r) => r.name === "_dmarc.monsite.fr" && /p=none/.test(r.content) && !/quarantine/.test(r.content)) && pub.dmarcAtNone?.length === 1, JSON.stringify(z));
    const noMail = memoryDns({ zones: [{ name: "monsite.fr" }] });
    await facade.publishRecords(e, { module: noMail.module }, "monsite.fr");
    check("a domain that receives no mail gets the blackhole MX", noMail.zone("monsite.fr").records.some((r) => r.type === "MX" && r.content === "blackhole.scw-tem.cloud" && r.priority === 10));
    const listed = await facade.askedRecords(e, { module: withMail.module }, "monsite.fr");
    check("records: the MX said held by the domain's own (nameHolds), the SPF and the DKIM present (the DMARC was written at p=none, not as asked)", listed.records.find((r) => r.type === "MX")?.nameHolds === true && listed.records.filter((r) => r.purpose === "spf" || r.purpose === "dkim").every((r) => r.present === true) && listed.dmarc?.inZone === true, JSON.stringify(listed));
    const hand = facade.recordsByHand("monsite.fr", recs, tem.meta);
    check("by hand, where the zone cannot be written: the MX keeps its onlyIfNone, with its note", hand.records.some((r) => r.type === "MX" && r.onlyIfNone === true) && hand.notes.some((x) => /onlyIfNone/.test(x)));

    // The check.
    const pending = await e.module.verifyDomain("monsite.fr");
    check("a check asked before the zone is seen: pending, with each record's state", pending.status === "pending" && pending.checks?.spf?.status === "not_found");
    temApi.checkPasses = true;
    const waited = await facade.verifyWaiting(e, "monsite.fr", { attempts: 2, pause: async () => {} });
    check("... and once Scaleway sees them: verified (verify-domain --wait)", waited.verified === true && waited.status === "verified");
    check("a check of a domain the account does not have: not found (4)", (await rejects(e.module.verifyDomain("autre.fr")))?.code === EXIT.NOT_FOUND);

    // The clock's alerts: an address on each checked domain proposed, with its Project (C1).
    const ch = await e.module.alertChannel();
    check("alert-channel: an address on each checked domain, proposed with the Project it sends from, the recipient asked", same(ch.from, ["alerts@monsite.fr"]) && ch.fields["alerts@monsite.fr"]?.projectId === scope.id && same(ch.to, []), JSON.stringify(ch));

    // The test message, sent with the account's key from the domain's own Project.
    const t = await facade.sendTest(e, { domain: "monsite.fr", from: "contact@monsite.fr", to: "moi@exemple.net" });
    check("a test message: sent from the domain's Project, its message id given", Boolean(t.messageId) && temApi.emails.some((m) => m.mail_rcpt === "moi@exemple.net" && m.project_id === scope.id && m.by === "account"), JSON.stringify(t));

    // The project's key (D1).
    const filed = [];
    const made = await facade.makeProjectKey(e, "boutique", { domain: "monsite.fr", file: async (what) => (filed.push(what), { filed: [".env", "host"] }) });
    const app = [...account.applications.values()].find((a) => a.name === "hypervibe-boutique-mail");
    const policy = [...account.policies.values()].find((p) => p.name === "hypervibe-boutique-mail");
    check("a project's key: an application of its own, a policy that gives it the sending set on the project's Project alone", Boolean(app) && policy?.application_id === app.id && same(policy.rules, [{ permission_set_names: ["TransactionalEmailEmailApiCreate"], project_ids: [scope.id] }]), JSON.stringify(policy));
    const value = filed[0]?.values ?? {};
    check("... its secret and its Project filed together in this process (A1), never in the answer (rule 5)", same(Object.keys(value), ["SCALEWAY_TEM_SECRET_KEY", "SCALEWAY_TEM_PROJECT_ID"]) && value.SCALEWAY_TEM_PROJECT_ID === scope.id && value.SCALEWAY_TEM_SECRET_KEY.length > 10 && !JSON.stringify(made).includes(value.SCALEWAY_TEM_SECRET_KEY));
    check("... recorded in the project's manifest by its access key, with its domain", facade.manifestEmail(dir).keys.some((k) => k.id === made.key.id && k.provider === "scaleway-tem" && k.domain === "monsite.fr") && made.key.restricted.sending === true && Boolean(made.key.expiresAt));
    const projectKey = [...account.keys.values()].find((k) => k.access_key === made.key.id);
    const asProject = async (method, path, body) => temApi.fetch(`https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par${path}`, { method, headers: { "X-Auth-Token": projectKey.secret_key, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const sent = await asProject("POST", "/emails", { from: { email: "bonjour@monsite.fr" }, to: [{ email: "client@exemple.net" }], subject: "Votre commande", text: "Merci pour votre commande.", html: "<p>Merci pour votre commande.</p>", project_id: scope.id });
    const read = await asProject("GET", "/domains");
    check("the project's key sends from the project's domain, and may read nothing (403 on its domains)", sent.status === 200 && read.status === 403);
    check("project-key again on a project that holds one: refused (5), nothing made", (await rejects(facade.makeProjectKey(e, "boutique", { domain: "monsite.fr", file: async () => ({}) })))?.code === 5);
    const listedKeys = await facade.listProjectKeys(e);
    check("project-keys: the project's key marked as its own, never a secret", listedKeys.keys.some((k) => k.id === made.key.id && k.project === true) && !JSON.stringify(listedKeys).includes(projectKey.secret_key));
    check("the account's own key is never taken for a project's", !listedKeys.keys.some((k) => k.id === account.callerKey.accessKeyId));

    // A rotation, then the revocations.
    const rotated = await facade.rotateProjectKey(e, "boutique", { domain: "monsite.fr", file: async () => ({ filed: [".env", "host"] }) });
    check("a rotation: a second key of the same application, the older one listed to revoke, still valid", rotated.toRevoke.some((k) => k.id === made.key.id) && account.keys.has(made.key.id) && account.keys.has(rotated.key.id));
    const first = await facade.revokeRecordedKey(e, made.key.id);
    check("the older key revoked, read back gone; the application stays, it serves the new one", first.revoked === true && !account.keys.has(made.key.id) && [...account.applications.values()].some((a) => a.name === "hypervibe-boutique-mail"));
    const other = await e.module.projectKey("autre-site", {});
    const refused = await rejects(facade.revokeRecordedKey(e, other.key.id));
    check("a key the manifest does not record is never revoked from this project (another project's)", refused !== null && account.keys.has(other.key.id));
    const notMine = await rejects(e.module.revokeProjectKey(account.callerKey.accessKeyId));
    check("the module never revokes a key of an application it did not make (the account's own)", notMine?.code === EXIT.ERROR && account.keys.has(account.callerKey.accessKeyId));

    // /delete-project: the project's key revoked, its application with it, its sending domain kept.
    const inv = await facade.inventory({ projectDir: dir, open: async () => open() });
    const del = await revokeOwnKeys(inv, { projectDir: dir, open: async () => open() });
    check("/delete-project: the project's own key revoked through the facade, its application and policy taken away with the last key", del.status !== "failed" && !account.keys.has(rotated.key.id) && ![...account.applications.values()].some((a) => a.name === "hypervibe-boutique-mail") && ![...account.policies.values()].some((p) => p.name === "hypervibe-boutique-mail"), JSON.stringify(del));
    check("... its sending domain kept (decision D2): still listed, never revoked", [...temApi.domains.values()].some((d) => d.name === "monsite.fr" && d.status === "checked") && !temApi.calls.some((c) => /revoke/.test(c.path)));
    check("... the other project's key untouched", account.keys.has(other.key.id));

    const q = await e.module.quotas();
    check("quotas: what each sending Project subscribed and sent this month, read at Scaleway", q.plan.length === 1 && q.plan[0].offer === "essential" && q.plan[0].sentThisMonth === 2 && q.checked === tem.meta.costs.checked, JSON.stringify(q));
    temApi.temDenied = true;
    const denied = await rejects(e.module.domains());
    check("a refusal for lack of rights: said with the procedure that adds the line (never \"no domain\")", denied?.code === EXIT.ERROR && /SETUP\.md#rights$/.test(denied.procedure ?? ""));
    temApi.temDenied = false;
    // A closed vault: status lets it rise, nothing called.
    const before = temApi.calls.length + account.calls.length;
    const closed = await facade.openEmail({ module: tem, credential: creds.managementCredential(tem.meta.secret, { readVault: () => { throw Object.assign(new Error("locked"), { code: EXIT.LOCKED }); } }), fetchImpl: temApi.fetch, projectDir: dir, env: {} });
    check("a closed vault rises from status, and nothing is called (rule 4)", (await rejects(closed.module.status()))?.code === EXIT.LOCKED && temApi.calls.length + account.calls.length === before);
    e = null;
  }

  // ── 3 bis. The plan of a Project, and a domain served late (02/12/2026) ────────────────
  console.log("\n── 3 bis. L'offre du Project, et un domaine servi en retard (02/12/2026) ──");
  {
    const b = anAccount();
    const paused = [];
    /** The module opened on this section's account, its waits counted, never slept. */
    const openOn = async (projectDir, fetchImpl = b.temApi.fetch) => {
      const e = await facade.openEmail({ module: tem, credential: b.credential, fetchImpl, projectDir, env: {} });
      tem.configure({ credential: b.credential, fetchImpl, projectDir: e.projectDir, env: {}, pause: async (ms) => void paused.push(ms) });
      return e;
    };
    const aProject = (name) => project({ "package.json": { name }, ".hypervibe/resources.json": { version: 1, project: name, resources: [] } });
    const scopeOf = (name) => [...b.account.projects.values()].find((p) => p.name === `hypervibe-${name}`);
    const seen = (method, path) => b.temApi.calls.filter((c) => c.method === method && c.path === path).length;
    const at = (method, path) => b.temApi.calls.findIndex((c) => c.method === method && c.path === path);
    const sheet = readFileSync(join(SCRIPTS, "email", "providers", "scaleway-tem", "SETUP.md"), "utf8");

    // A Project without a plan: chosen once, before the domain, and said.
    let e = await openOn(aProject("atelier"));
    const first = await facade.addDomain(e, "atelier.fr");
    const atelier = scopeOf("atelier");
    check("a Project without a plan: Essential chosen for it, before its domain is created, and said (offer.chosen)", first.created === true && same(first.offer, { name: "essential", chosen: true, includedMonthlyEmails: 300 }) && b.temApi.subscriptions.get(atelier?.id)?.offer_name === "essential" && seen("PATCH", "/offer-subscriptions") === 1 && at("PATCH", "/offer-subscriptions") < at("POST", "/domains"), JSON.stringify({ offer: first.offer, calls: b.temApi.calls.slice(-8) }));
    const second = await facade.addDomain(e, "atelier-bis.fr");
    check("... a second domain of the same Project: its plan read, said in place (chosen: false), never chosen twice", second.created === true && same(second.offer, { name: "essential", chosen: false, includedMonthlyEmails: 300 }) && seen("PATCH", "/offer-subscriptions") === 1, JSON.stringify(second.offer));

    // A plan in place, whichever it is, is left as it is.
    const grand = { id: randomUUID(), name: "hypervibe-grand", organization_id: b.account.organizationId, description: "" };
    b.account.projects.set(grand.id, grand);
    b.temApi.subscribe(grand.id, "scale");
    e = await openOn(aProject("grand"));
    const kept = await facade.addDomain(e, "grand.fr");
    check("a Project that has a plan (the other one): left exactly as it is, the domain created in it, nothing chosen", kept.created === true && kept.offer?.name === "scale" && kept.offer.chosen === false && kept.offer.includedMonthlyEmails === 100000 && b.temApi.subscriptions.get(grand.id)?.offer_name === "scale" && seen("PATCH", "/offer-subscriptions") === 1, JSON.stringify(kept.offer));

    // The choice refused: a plan is what is missing, never a right of the key.
    b.temApi.offerRefused = true;
    e = await openOn(aProject("refuse"));
    const posts = seen("POST", "/domains");
    const refused = await rejects(e.module.addDomain("refuse.fr"));
    b.temApi.offerRefused = false;
    check("the choice of a plan refused: said as a plan missing, with the console's gesture and the sheet's section (#offer), nothing created", refused?.code === EXIT.ERROR && refused.reason === "offer" && /SETUP\.md#offer$/.test(refused.procedure ?? "") && /no Transactional Email plan/.test(refused.message) && /Select a plan/.test(refused.message) && /Nothing was created/.test(refused.message) && seen("POST", "/domains") === posts && ![...b.temApi.domains.values()].some((d) => d.name === "refuse.fr"), `${refused?.message} ${refused?.procedure}`);
    check("... never as a right the account's key would lack", refused !== null && !/lacks a right/.test(refused.message) && !/#rights/.test(refused.procedure ?? "") && refused.reason !== "rights");
    check("... and the section it points at says the gesture (Select a plan, Essential), with the Project to select", /\{#offer\}/.test(sheet) && /\*\*Select a plan\*\*/.test(sheet) && /\*\*Essential\*\*/.test(sheet) && /hypervibe-<project>/.test(sheet.slice(sheet.indexOf("{#offer}"), sheet.indexOf("{#domain}"))));
    const later = await e.module.addDomain("refuse.fr");
    check("... run again once a plan can be chosen: the domain is added, the plan said chosen", later.created === true && later.offer?.chosen === true);

    // "No active offer subscription" met elsewhere: at the creation, at the check.
    const answering = (method, tail) => async (url, init = {}) => (String(init.method ?? "GET").toUpperCase() === method && String(url).split("?")[0].endsWith(tail) ? new Response(JSON.stringify({ message: "No active offer subscription" }), { status: 403, headers: { "content-type": "application/json" } }) : b.temApi.fetch(url, init));
    e = await openOn(aProject("grand"), answering("POST", "/domains"));
    const atCreate = await rejects(e.module.addDomain("grand-bis.fr"));
    check("a 403 that says the Project has no plan, at the creation: a plan missing (#offer), never the key's rights", atCreate?.code === EXIT.ERROR && atCreate.reason === "offer" && /SETUP\.md#offer$/.test(atCreate.procedure ?? "") && /No active offer subscription/.test(atCreate.message) && /key has its rights/.test(atCreate.message) && !/lacks a right/.test(atCreate.message), `${atCreate?.message} ${atCreate?.procedure}`);
    e = await openOn(aProject("atelier"), answering("POST", "/check"));
    const atCheck = await rejects(e.module.verifyDomain("atelier.fr"));
    check("... and at the check of a domain: the same", atCheck?.reason === "offer" && /SETUP\.md#offer$/.test(atCheck.procedure ?? "") && !/lacks a right/.test(atCheck.message), `${atCheck?.message} ${atCheck?.procedure}`);
    b.temApi.temDenied = true;
    e = await openOn(aProject("atelier"));
    const noRight = await rejects(e.module.domains());
    b.temApi.temDenied = false;
    check("... a refusal for lack of rights is still said as one (#rights)", noRight?.reason === "rights" && /SETUP\.md#rights$/.test(noRight.procedure ?? ""));

    // A domain just created, served late: read back until it is there, within bounds.
    e = await openOn(aProject("lent"));
    paused.length = 0;
    b.temApi.lateOwn = 1;
    const slow = await e.module.addDomain("lent.fr");
    check("a domain just created that answers 404 to its first read: read again after a pause, then said created with its records", slow.created === true && slow.domain.name === "lent.fr" && slow.records.length === 4 && same(paused, [2000]), JSON.stringify({ paused, slow: slow.domain }));
    paused.length = 0;
    b.temApi.lateList = 2;
    const unlisted = await e.module.addDomain("lent-bis.fr");
    check("... one the list does not hold yet: the same, as many pauses as reads that missed it", unlisted.created === true && same(paused, [2000, 3000]), JSON.stringify(paused));
    paused.length = 0;
    b.temApi.lateOwn = 99;
    const never = await rejects(e.module.addDomain("jamais.fr"));
    check("... one that never comes: a bounded wait (four pauses, five reads), then said not listed yet, to run again, never created twice", never?.code === EXIT.ERROR && /does not list it when read back, 5 times over/.test(never.message) && /run this again/.test(never.message) && same(paused, [2000, 3000, 5000, 10000]) && [...b.temApi.domains.values()].filter((d) => d.name === "jamais.fr").length === 1, `${never?.message} ${JSON.stringify(paused)}`);
    paused.length = 0;
    b.temApi.lateOwn = 6;
    const lateOnce = await rejects(e.module.addDomain("tard.fr"));
    const postsThen = seen("POST", "/domains");
    paused.length = 0;
    const foundLater = await e.module.addDomain("tard.fr");
    check("... run again while its own read still answers 404: found in the list, read with the same patience, said found (created: false), never created twice", lateOnce?.code === EXIT.ERROR && foundLater.created === false && foundLater.domain.name === "tard.fr" && foundLater.records.length === 4 && same(paused, [2000]) && seen("POST", "/domains") === postsThen && [...b.temApi.domains.values()].filter((d) => d.name === "tard.fr").length === 1, `${lateOnce?.message} ${JSON.stringify(paused)}`);
    e = await openOn(aProject("neuf"));
    paused.length = 0;
    b.temApi.lateOwn = 99;
    const lateAndChosen = await rejects(e.module.addDomain("neuf.fr"));
    check("... and when the plan was chosen just before, the error says the choice stays", lateAndChosen?.offer?.chosen === true && /essential plan chosen for the Project just before stays in place/.test(lateAndChosen.message), lateAndChosen?.message);
    // The loopback of the recettes (an address nothing listens on: the calls are handed to the fake).
    const loop = "http://127.0.0.1:9";
    const quick = await facade.openEmail({ module: tem, credential: b.credential, fetchImpl: (url, init) => b.temApi.fetch(String(url).replace(loop, "https://api.scaleway.com"), init), projectDir: aProject("atelier"), env: { HYPERVIBE_SCALEWAY_TEM_API: loop, SCW_ACCESS_KEY: b.account.callerKey.accessKeyId, SCW_SECRET_KEY: b.account.callerKey.secretAccessKey } });
    const t0 = Date.now();
    b.temApi.lateOwn = 2;
    const onLoopback = await quick.module.addDomain("boucle.fr");
    check("on the recettes' loopback the module does not sleep between two reads", onLoopback.created === true && Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
  }

  // ── 4. The rule of choice (B1, B2) ─────────────────────────────────────────────────────
  console.log("\n── 4. La règle de choix (B1, B2) ──");
  {
    const shipped = await facade.shippedProviders();
    check("the general proposal never takes a sender offered only with a domain (B2): the default stack still proposes Brevo first", C.proposedSender(shipped)?.provider === "brevo");
    noMachine();
    const bare = project({});
    let w = await facade.which({ projectDir: bare });
    check("the default stack, nothing chosen: Brevo proposed, as before, never this service", w.provider === null && w.proposed?.provider === "brevo");
    w = await facade.which({ projectDir: bare, domain: "monsite.fr" });
    check("... even for a project with a domain: the default stack does not change (decision of 23/11/2026)", w.proposed?.provider === "brevo");
    const euro = applyPreset({}, "euro").manifest;
    check("the European preset: Brevo, and this service named for a project with a domain of its own", same(PRESETS.euro.modules.email, { provider: "brevo", withDomain: "scaleway-tem" }) && euro.email.withDomain === "scaleway-tem");
    machine(euro);
    w = await facade.which({ projectDir: bare });
    check("European stack, a project without a domain: Brevo, the organisation's sender, as today, saying what a domain would bring forward", w.provider === "brevo" && w.how === "organisation" && w.withDomain?.provider === "scaleway-tem");
    w = await facade.which({ projectDir: bare, domain: "MonSite.fr." });
    check("European stack, a project with a domain: this service PROPOSED first, with its reason, Brevo kept as the other choice, nothing taken", w.provider === null && w.how === null && w.proposed?.provider === "scaleway-tem" && /domain/.test(w.proposed.reason) && w.proposed.domain === "monsite.fr" && w.organisation === "brevo" && w.proposed.instead === "brevo", JSON.stringify(w));
    const recorded = project({ ".hypervibe/resources.json": { version: 1, project: "vitrine", resources: [{ kind: "dns-record", name: "www.vitrine.fr", id: "r1", fields: { zone: "vitrine.fr" } }] } });
    w = await facade.which({ projectDir: recorded });
    check("... a domain the project's manifest records is enough to tell it", w.proposed?.provider === "scaleway-tem" && w.proposed.domain === "vitrine.fr", JSON.stringify(w));
    const sending = project({ ".env": "BREVO_CLIENT_ID=id\n" });
    w = await facade.which({ projectDir: sending, domain: "monsite.fr" });
    check("a project that already sends keeps its sender, domain or not (never a switch in silence)", w.provider === "brevo" && w.how === "project");
    const notSet = await rejects(facade.openEmail({ projectDir: recorded }));
    check("opening the sender of a project with a domain, nothing chosen yet: not set up, the proposal said", notSet?.code === EXIT.NOT_CONFIGURED && notSet.proposed?.provider === "scaleway-tem");
    machine({ email: "brevo" });
    w = await facade.which({ projectDir: bare, domain: "monsite.fr" });
    check("an organisation that chose Brevo by hand, without the stack's word: Brevo, nothing proposed", w.provider === "brevo" && w.how === "organisation" && !w.proposed && !w.withDomain);
    const completed = applyPreset({ email: "brevo", host: "scaleway" }, "euro");
    check("a machine already on the European stack receives the proposal at the next apply (completed), its choice kept", completed.manifest.email.provider === "brevo" && completed.manifest.email.withDomain === "scaleway-tem" && completed.completed.some((c) => c.capability === "email") && completed.kept.includes("email") && !completed.conflicts.length, JSON.stringify(completed.completed));
    const twice = applyPreset(completed.manifest, "euro");
    check("... and nothing more the time after", twice.completed.length === 0);
    check("the default preset names no email service, as before", PRESETS.perf.modules.email === undefined);
    noMachine();
  }

  // ── 5. The account's key carries its line (account-keys.mjs) ───────────────────────────
  console.log("\n── 5. La clé du compte porte sa ligne ──");
  {
    const euroHome = join(WORK, "maison-euro");
    mkdirSync(join(euroHome, ".hypervibe"), { recursive: true });
    writeFileSync(join(euroHome, ".hypervibe", "stack.json"), JSON.stringify(applyPreset({}, "euro").manifest));
    const k = (await accountKeys({ projectDir: null, home: euroHome, env: {} })).keys.find((x) => x.item === "SCALEWAY");
    check("European stack: the Scaleway key comes with the line of this service, beside every other module's", k?.rights.includes("TransactionalEmailFullAccess") && k.rights.includes("ContainersFullAccess") && k.rights.includes("IAMManager"), JSON.stringify(k?.rights));
    const from = k?.from.find((f) => f.capability === "email");
    check("... said as this sender's, alongside: the key stays the stack's, never the email service's own", from?.provider === "scaleway-tem" && from.alongside === true && k.checks.includes("scripts/email/email.mjs status --provider scaleway-tem"));
    check("... and the stack's email service keeps its own key", (await accountKeys({ projectDir: null, home: euroHome, env: {} })).keys.some((x) => x.item === "BREVO" && x.from.some((f) => f.capability === "email" && f.provider === "brevo" && !f.alongside)));
    const perfHome = join(WORK, "maison-perf");
    mkdirSync(perfHome, { recursive: true });
    const perf = await accountKeys({ projectDir: null, home: perfHome, env: {} });
    check("the default stack: no Scaleway key, nothing of this service anywhere (it opens no account of its own)", !perf.keys.some((x) => x.item === "SCALEWAY") && !perf.keys.some((x) => x.rights.includes("TransactionalEmailFullAccess")), JSON.stringify(perf.keys.map((x) => x.item)));
  }

  // ── 6. The guardrail, both ways (rules 5b and 5e) ──────────────────────────────────────
  console.log("\n── 6. Le garde-fou, dans les deux sens (règles 5b, 5e) ──");
  {
    const says = (c) => decide(c)?.decision ?? "allow";
    const table = JSON.parse(readFileSync(join(ROOT, "hooks", "opencode.permission.json"), "utf8")).permission.bash;
    const revoke = 'curl -s -X POST "https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/domains/d1/revoke"';
    check("a sending domain revoked by a raw POST: asked (5e), and by the OpenCode table", says(revoke) === "ask" && openCodeSays(table, revoke) === "ask");
    check("... its address in a variable, a config on standard input, wget or node -e: asked too", says('U="https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/domains/d1/revoke"; curl -s -X POST "$U"') === "ask" && says('printf \'url = "https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/domains/d1/revoke"\\nrequest = "POST"\' | curl -K -') === "ask" && says('wget --method=POST "https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/domains/d1/revoke"') === "ask" && says('node -e "fetch(\'https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/domains/d1/revoke\', {method: \'POST\'})"') === "ask");
    check("a project's key or its application deleted: asked (5b)", says('curl -s -X DELETE "https://api.scaleway.com/iam/v1alpha1/api-keys/SCWABCDEFGHIJKLMNOPQ"') === "ask" && says('curl -s -X DELETE "https://api.scaleway.com/iam/v1alpha1/applications/3f8c1a2e-0000-4000-8000-000000000001"') === "ask");
    check("what reads, creates a domain or asks for its check passes", ['curl -s "https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/domains"', 'curl -s -X POST "https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/domains" --data @-', 'curl -s -X POST "https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/domains/d1/check"', 'curl -s "https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/domains/d1/revoked-list"'].every((c) => says(c) === "allow"));
    check("a Project's plan chosen or changed by a raw PATCH: asked (the module alone chooses the pay-as-you-go one, once); reading the plans passes", says('curl -s -X PATCH "https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/offer-subscriptions" --data @-') === "ask" && says('curl -s "https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/offer-subscriptions?project_id=p1"') === "allow" && says('curl -s "https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/offers"') === "allow");
    check("the facade's own gestures: which --domain reads, a key revoked asks", says('node scripts/email/email.mjs which --domain monsite.fr') === "allow" && says('node scripts/email/email.mjs revoke-project-key SCWABCDEFGHIJKLMNOPQ --provider scaleway-tem') === "ask");
  }

  // ── 7. The command line, on the loopback ───────────────────────────────────────────────
  console.log("\n── 7. La ligne de commande, sur la boucle locale ──");
  {
    const a = anAccount();
    const srv = await startFakeScalewayTem({ account: a.account });
    try {
      const run = (args, env = {}) =>
        new Promise((ok) => {
          const child = spawn(process.execPath, [join(SCRIPTS, "email", "email.mjs"), ...args], { windowsHide: true, cwd: WORK, env: { ...process.env, HYPERVIBE_STACK_HOME: HOME, ...env } });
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
      const keyEnv = { SCW_ACCESS_KEY: a.account.callerKey.accessKeyId, SCW_SECRET_KEY: a.account.callerKey.secretAccessKey };
      let r = await run(["status", "--provider", "scaleway-tem"], { HYPERVIBE_SCALEWAY_TEM_API: srv.url, ...keyEnv });
      check("status through the fake API on the loopback (HYPERVIBE_SCALEWAY_TEM_API): signed in, nothing missing", r.code === 0 && r.json?.signedIn === true && Array.isArray(r.json.missing) && r.json.missing.length === 0, r.out);
      check("... the key never printed", !r.out.includes(a.account.callerKey.secretAccessKey));
      r = await run(["providers"]);
      const mine = r.json?.providers?.find((p) => p.provider === "scaleway-tem");
      check("providers: this service, its two variables, its proposal (only with a domain), no test address", mine?.displayName === "Scaleway Transactional Email" && same(mine.variables.projectKey, ["SCALEWAY_TEM_SECRET_KEY", "SCALEWAY_TEM_PROJECT_ID"]) && mine.proposal?.only === "with-domain" && mine.testSender === null, JSON.stringify(mine));
      machine(applyPreset({}, "euro").manifest);
      r = await run(["which", "--project-dir", project({}), "--domain", "monsite.fr"]);
      check("which --domain on the European stack: this service proposed, Brevo the other choice", r.code === 0 && r.json?.proposed?.provider === "scaleway-tem" && r.json.organisation === "brevo", r.out);
      noMachine();
      const away = { ...keyEnv, HYPERVIBE_SCALEWAY_TEM_API: "https://exemple.invalid" };
      tem.configure({ credential: () => null, env: away });
      const e = await rejects(tem.domains());
      check("an override that is not the loopback is ignored: the key from the environment is not read", e?.code === EXIT.NOT_CONFIGURED);
    } finally {
      await srv.close();
    }
  }

  // ── 8. What the harness around it reads ────────────────────────────────────────────────
  console.log("\n── 8. Ce que le harnais autour lit ──");
  {
    const { alertKeyOf, alertDeliveryOf, alertSenders } = await load("clock/alert-key.mjs");
    const k = await alertKeyOf("scaleway-tem");
    check("the clock's alert key for it: the stack account's secret key, under the name its description gives", k?.name === "SCALEWAY_TEM_ALERT_KEY" && k.secret.item === "SCALEWAY" && k.secret.field === "secret_access_key");
    check("... its description handed to the clock's modules, and the three senders among those a clock sends with", (await alertDeliveryOf("scaleway-tem"))?.fields?.projectId && same((await alertSenders()).map((x) => x.provider), ["brevo", "resend", "scaleway-tem"]));
    const start = readFileSync(join(SCRIPTS, "email", "START.md"), "utf8");
    check("/start-hypervibe-code's sheet leaves out a service offered only with a domain, and names none", /proposal\.only/.test(start) && !/Scaleway|scaleway/.test(start));
    const skill = readFileSync(join(ROOT, "skills", "add-email", "SKILL.md"), "utf8");
    check("/add-email proposes it with the stack's sender as the other choice, and names no provider", /`organisation`/.test(skill) && /withDomain/.test(skill) && !/Scaleway|scaleway|Brevo|brevo/.test(skill));
    check("/add-email proposes to give the account's key its missing line, said simply, and runs the module's `refresh` only on a yes", /`missing`[^\n]*with `refresh`/.test(skill) && skill.includes('on a yes run `node "${CLAUDE_SKILL_DIR}/../../<refresh.script>" <refresh.args>`') && /Nothing changes in your vault/.test(skill));
    check("/add-email says the plan chosen for the project in one plain line (offer.chosen), a refusal of it by its own section (#offer), a domain not listed yet run again, and names no provider", /`offer` with `chosen: true`/.test(skill) && /pay-as-you-go plan/.test(skill) && /300 emails a month are included/.test(skill) && /ends in `#offer`/.test(skill) && /not a matter of the key's rights/.test(skill) && /not listed yet when read back/.test(skill) && !/Scaleway|scaleway|Essential/.test(skill));
    const doc = ["DOC.md", "DOC.fr.md"].map((f) => readFileSync(join(ROOT, "skills", "add-email", f), "utf8"));
    check("... and its two pages say it simply: the service turned on for the project on the pay-as-you-go plan, 300 emails a month included", /pay-as-you-go plan \(Essential\): 300 emails a month are included/.test(doc[0]) && /offre à l'usage de Scaleway \(Essential\) : 300 mails par mois compris/.test(doc[1]));
  }
} finally {
  noMachine();
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exitCode = failures ? 1 : 0;
