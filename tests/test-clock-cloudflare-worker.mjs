#!/usr/bin/env node
// test-clock-cloudflare-worker.mjs - The clock on Cloudflare Workers, behind the clock's contract
// (lot 6, step 2). Against a fake Cloudflare kept in memory: this recette never deploys, never
// opens the vault, never calls the network. What it holds, rule by rule of
// scripts/clock/contract.mjs: a clock that could not be read is never deployed over (4), a
// registration is said done only once Cloudflare shows it (7), the code changes only by update
// (10), the clock's own key goes to the vault first and is never printed (2), a job is found by
// its project and its task (6), the alert channel is the clock's own (9), and the provider is the
// truth, a machine's folder a working copy: any machine reads the clock, takes it over and
// changes it without erasing what another one did (12). And the keys: what only reads is given a
// token that can only read (3), checked before it is used; the watch the module ships is run as
// the forge runs it, against the same in-memory provider served on the loopback (1).

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ACCOUNT as ACC, fakeCloudflareClock as fakeCloudflare, fakeVault, quietGit } from "./fixtures/fake-cloudflare-clock.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const load = (...parts) => import(pathToFileURL(join(ROOT, ...parts)).href);

// The module commits each change of its folder: the throwaway folders of this recette skip the
// machine's hooks (the fixture says why).
quietGit();
const mod = await load("scripts", "clock", "providers", "cloudflare-worker", "index.mjs");
const { REGISTRY_VAR, CODE_VAR, VERSION_VAR } = await load("scripts", "clock", "providers", "cloudflare-worker", "api.mjs");
const { hashOf } = await load("scripts", "clock", "providers", "cloudflare-worker", "registry.mjs");
const codeVersion = await load("scripts", "clock", "runtime", "code-version.mjs");
/** The clock's code as this harness ships it: what a clock in step declares. */
const HARNESS = { sha256: await codeVersion.harnessCodeFingerprint(), version: codeVersion.recordedCodeVersion().version };
const facade = await load("scripts", "clock", "clock.mjs");
const jobModules = await load("scripts", "clock", "runtime", "job-modules.mjs");
const stackContract = await load("scripts", "stack", "contract.mjs");
const { EXIT } = stackContract;
const contract = await load("scripts", "clock", "contract.mjs");
// The context GitHub's automations give the watch's script (where a watch runs), as its forge's
// module ships it.
const forge = await load("scripts", "forge", "providers", "github", "index.mjs");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${detail})` : ""}`);
}

const TOKEN = "cle-cloudflare-de-recette";
const MAIL_KEY = "cle-courriel-de-recette";
const SAID = [];
const said = (r) => (SAID.push(JSON.stringify(r ?? null)), r);

const READ_OTHERS = [];
function credentialOf(secret) {
  return () => {
    READ_OTHERS.push(secret.item);
    if (secret.item === "BREVO") return MAIL_KEY;
    // The stack's Scaleway key, read for one field (C1, 27/11/2026: the alerts sent through Scaleway).
    if (secret.item === "SCALEWAY" && secret.field) return { [secret.field]: "cle-scaleway-de-recette" };
    if (secret.fields) return Object.fromEntries(Object.keys(secret.fields).map((k) => [k, `valeur-${k}-de-recette`]));
    throw Object.assign(new Error("absent"), { code: EXIT.NOT_CONFIGURED });
  };
}

const dirs = [];
function world({ options = {}, vault = fakeVault(), cf = fakeCloudflare(), credential = () => TOKEN, credentialOfImpl = credentialOf } = {}) {
  const dir = options.dir ?? join(mkdtempSync(join(tmpdir(), "hv-horloge-")), "hypervibe-jobs");
  dirs.push(dir);
  const opts = { dir, deploy: cf.deploy, wranglerReady: true, confirmWaitMs: 0, confirmTries: 2, patientConfirmWaitMs: 0, patientConfirmTries: 3, legacyAdminKey: () => null, ...options };
  mod.configure({ credential, keep: vault.keep, credentialOf: credentialOfImpl, options: opts, fetchImpl: cf.fetch, projectDir: ROOT });
  return { dir, cf, vault, opts };
}
const reconfigure = (w, patch = {}) => mod.configure({ credential: () => TOKEN, keep: w.vault.keep, credentialOf, options: { ...w.opts, ...patch }, fetchImpl: w.cf.fetch, projectDir: ROOT });
async function attempt(fn) {
  try {
    return { result: said(await fn()) };
  } catch (e) {
    said({ error: e.message });
    return { error: e };
  }
}
const registryOf = (dir) => JSON.parse(/export default\s*([\s\S]*?);?\s*$/.exec(readFileSync(join(dir, "jobs.js"), "utf8"))[1]);
const fileOf = (dir, f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : null);
const clean = (dir) => (spawnSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" }).stdout || "").trim() === "";

const route = (project, task) => ({ project, task, kind: "route", schedule: "0 8 * * *", url: `https://${project}.example/api/cron/${task}` });

/** The clock of `w` as a version of the harness from BEFORE it carried its registry left it: its
 *  folder's configuration attaches nothing, and its deployment says nothing of its code. What that
 *  version had written in the folder is what it had deployed: `registry`, `worker`, `toml`. */
function asEarlierVersion(w, { registry = null, worker = null, toml = (t) => t } = {}) {
  const file = join(w.dir, "wrangler.toml");
  const attach = /find_additional_modules|^\[\[rules\]\]$|^type = "ESModule"$|^globs = \["jobs\.js"\]$|^fallthrough = true$|travels as a file of its own|read it back at the provider/;
  writeFileSync(file, toml(readFileSync(file, "utf8").split("\n").filter((l) => !attach.test(l)).join("\n")));
  if (registry) writeFileSync(join(w.dir, "jobs.js"), `export default ${JSON.stringify(registry, null, 2)};\n`);
  if (worker !== null) writeFileSync(join(w.dir, "worker.js"), worker);
  Object.assign(w.cf, { hash: hashOf(readFileSync(join(w.dir, "jobs.js"))), code: null, codeVersion: null, registryFile: null });
}

/** The clock of `w`, which carries its registry, running an OLDER code than this harness ships:
 *  the one the machine that deployed it still holds in its folder, under an earlier version. */
function asOlderCode(w, worker = "// le code d'une version precedente\n", version = HARNESS.version - 1) {
  writeFileSync(join(w.dir, "worker.js"), worker);
  Object.assign(w.cf, { code: codeVersion.folderCodeFingerprint(w.dir), codeVersion: version });
}

// ── Setting the clock up ──────────────────────────────────────────────────
console.log("── La mise en place ──");
check("le faux compte porte l'empreinte sous le nom que lit le module", REGISTRY_VAR === "HYPERVIBE_REGISTRY_SHA256" && readFileSync(join(HERE, "fixtures", "fake-cloudflare-clock.mjs"), "utf8").includes(`"${REGISTRY_VAR}"`));
{
  const w = world();
  w.cf.unknown = true;
  let r = await attempt(() => mod.setup({}));
  check("une horloge dont l'etat n'a pas pu etre lu : rien n'est cree, rien n'est deploye (regle 4)", r.error?.code === EXIT.ERROR && r.error?.state === "unknown" && !existsSync(w.dir) && w.cf.deploys.length === 0, r.error?.message);

  w.cf.unknown = false;
  r = await attempt(() => mod.setup({ dryRun: true, alert: { recipient: "moi@exemple.fr", senderEmail: "horloge@exemple.fr", emailProvider: "brevo" } }));
  check("a blanc : dit qu'elle creerait, ne cree rien", r.result?.state === "would-create" && !existsSync(w.dir) && w.cf.deploys.length === 0, JSON.stringify(r.result));

  r = await attempt(() => mod.setup({ alert: { recipient: "moi@exemple.fr", senderEmail: "horloge@exemple.fr", emailProvider: "brevo" } }));
  const reg = existsSync(join(w.dir, "jobs.js")) ? registryOf(w.dir) : null;
  check("la creation depose le code, le registre et l'adresse du compte, puis deploie une fois", r.result?.state === "created" && w.cf.deploys.length === 1 && /account_id = "0123456789abcdef0123456789abcdef"/.test(fileOf(w.dir, "wrangler.toml") ?? ""), JSON.stringify(r.result ?? r.error?.message));
  check("le deploiement est relu chez Cloudflare avant d'etre dit fait (regle 7)", r.result?.confirmed === true && w.cf.hash === w.cf.deploys[0]);
  check("... et il porte le registre comme un fichier a part, avec l'empreinte et la version du code (regle 12)", w.cf.registryFile?.equals(readFileSync(join(w.dir, "jobs.js"))) === true && w.cf.code === HARNESS.sha256 && w.cf.codeVersion === HARNESS.version, JSON.stringify({ code: w.cf.code, version: w.cf.codeVersion }));
  check("le canal d'alerte est celui de l'horloge, dans son registre (regle 9)", reg?.alert?.recipient === "moi@exemple.fr" && reg?.alert?.emailProvider === "brevo" && r.result?.alert === "set");
  check("... avec la description de son service, celle de son module : le programme ne connait aucun service (C1, 27/11/2026)", JSON.stringify(reg?.alert?.delivery) === JSON.stringify((await import(pathToFileURL(join(ROOT, "scripts", "email", "providers", "brevo", "index.mjs")).href)).meta.alertDelivery));
  check("la cle d'envoi des alertes est posee sur l'horloge, lue la ou ce harnais la range", r.result?.alertKey === "put" && w.cf.secrets.get("BREVO_API_KEY") === MAIL_KEY && READ_OTHERS.includes("BREVO"));
  const admin = w.vault.fields.get("admin_token");
  check("la cle d'administration va au coffre, et la meme sur l'horloge (regle 2)", r.result?.adminKey === "set" && typeof admin === "string" && admin.length >= 32 && w.cf.secrets.get("ADMIN_TOKEN") === admin);
  check("le plan de controle est allume quand le compte a une adresse workers.dev", /^workers_dev = true$/m.test(fileOf(w.dir, "wrangler.toml") ?? ""));
  check("le dossier est versionne, rien ne reste hors commit", existsSync(join(w.dir, ".git")) && clean(w.dir));

  const deploys = w.cf.deploys.length;
  r = await attempt(() => mod.setup({}));
  check("une seconde mise en place sans rien a changer ne redeploie pas, et garde la cle", r.result?.state === "existing" && w.cf.deploys.length === deploys && r.result?.adminKey === "kept" && r.result?.alert === "kept", JSON.stringify(r.result));
  check("une mise en place ou rien ne demande la personne ne renvoie a aucune fiche", r.result?.procedure === undefined);

  // Banc Enterprise du 10/12/2026 : une premiere mise en place s'arretait avant la cle
  // d'administration, et un /start relance lisait l'horloge a jour sans rappeler setup.
  let st = await attempt(() => mod.status());
  check("une horloge a jour, sa cle d'administration au coffre et sur l'horloge : status ne signale rien", st.result?.upToDate === true && st.result?.adminKey === undefined, JSON.stringify(st.result));
  const cleAvant = w.vault.fields.get("admin_token");
  w.vault.fields.delete("admin_token");
  w.cf.secrets.delete("ADMIN_TOKEN");
  st = await attempt(() => mod.status());
  check("la cle d'administration absente : status le dit (adminKey: missing), l'horloge restant a jour", st.result?.upToDate === true && st.result?.adminKey === "missing", JSON.stringify(st.result));
  const avantRep = w.cf.deploys.length;
  r = await attempt(() => mod.setup({ dryRun: true }));
  check("... setup a blanc dit qu'il la pose, sans rien changer", r.result?.state === "would-repair" && r.result.reasons.some((x) => /administration key/.test(x)) && !w.vault.fields.get("admin_token") && w.cf.deploys.length === avantRep, JSON.stringify(r.result));
  r = await attempt(() => mod.setup({}));
  const cleApres = w.vault.fields.get("admin_token");
  check("... setup la pose au coffre et sur l'horloge, sans redeployer", r.result?.adminKey === "set" && typeof cleApres === "string" && cleApres.length >= 32 && cleApres !== cleAvant && w.cf.secrets.get("ADMIN_TOKEN") === cleApres && w.cf.deploys.length === avantRep, JSON.stringify(r.result));
  st = await attempt(() => mod.status());
  check("... et status ne la signale plus", st.result?.adminKey === undefined, JSON.stringify(st.result));

  // The channel changes one field at a time: the recipient alone, the rest is kept.
  r = await attempt(() => mod.setup({ alert: { recipient: "nouvelle@exemple.fr" } }));
  let now = registryOf(w.dir).alert;
  check("le destinataire des alertes change seul : l'expediteur et le fournisseur d'envoi sont gardes", r.result?.alert === "set" && now?.recipient === "nouvelle@exemple.fr" && now?.senderEmail === "horloge@exemple.fr" && now?.emailProvider === "brevo" && w.cf.deploys.length === deploys + 1, JSON.stringify(r.result ?? r.error?.message));
  r = await attempt(() => mod.status());
  check("l'horloge dit ou vont ses alertes : des adresses, jamais une cle, et la langue de ses alertes", r.result?.alert === "set" && r.result?.channel?.recipient === "nouvelle@exemple.fr" && r.result?.channel?.senderEmail === "horloge@exemple.fr" && r.result?.channel?.emailProvider === "brevo" && Object.keys(r.result?.channel ?? {}).sort().join() === "emailProvider,lang,recipient,senderEmail", JSON.stringify(r.result));

  // The language of the alerts (decision 4 of the pass before lot 9): kept with the channel,
  // changed alone like the rest; a channel that names none is written in French.
  check("un canal qui ne nomme aucune langue : l'etat dit le francais, et le registre n'en ecrit aucune (rien a redeployer pour cela)", r.result?.channel?.lang === "fr" && registryOf(w.dir).alert?.lang === undefined, JSON.stringify(r.result?.channel));
  let n = w.cf.deploys.length;
  r = await attempt(() => mod.setup({ alert: { lang: "en" } }));
  now = registryOf(w.dir).alert;
  check("la langue des alertes change seule : le canal la garde avec le reste, et l'horloge est redeployee (decision 4 de la passe avant le lot 9)", r.result?.alert === "set" && now?.lang === "en" && now?.recipient === "nouvelle@exemple.fr" && now?.senderEmail === "horloge@exemple.fr" && now?.emailProvider === "brevo" && w.cf.deploys.length === n + 1, JSON.stringify(r.result ?? r.error?.message));
  r = await attempt(() => mod.setup({ alert: { recipient: "autre@exemple.fr" } }));
  now = registryOf(w.dir).alert;
  check("... et elle reste quand une adresse change", r.result?.alert === "set" && now?.lang === "en" && now?.recipient === "autre@exemple.fr", JSON.stringify(now));
  r = await attempt(() => mod.status());
  check("... l'etat la dit avec les adresses", r.result?.channel?.lang === "en", JSON.stringify(r.result?.channel));
  n = w.cf.deploys.length;
  r = await attempt(() => mod.setup({ alert: { lang: "de" } }));
  check("une langue que l'horloge n'ecrit pas est refusee par le module aussi : rien d'ecrit, rien de deploye", r.error?.code === EXIT.ERROR && /written in fr or en/.test(r.error?.message ?? "") && w.cf.deploys.length === n && registryOf(w.dir).alert?.lang === "en", r.error?.message);
}

{
  // Banc Enterprise du 10/12/2026 : sur un compte sans horloge, wrangler 4.157 sort en erreur
  // (« This Worker does not exist on your account » [10007]) alors que Cloudflare a bien pris le
  // deploiement, qu'il ne montre que plus tard.
  const cf = fakeCloudflare();
  const w = world({ cf, options: { deploy: (args) => (cf.deploy(args), { ok: false, reason: "wrangler deploy failed: This Worker does not exist on your account. [code: 10007]" }) } });
  let r = await attempt(() => mod.setup({ alert: { recipient: "moi@exemple.fr", senderEmail: "horloge@exemple.fr", emailProvider: "brevo" } }));
  check("wrangler dit l'echec mais Cloudflare a pris le deploiement : l'horloge relue est dite creee, avec l'avertissement", r.result?.state === "created" && r.result?.confirmed === true && r.result?.lateConfirmation === true && /10007/.test(r.result?.deployWarning ?? ""), JSON.stringify(r.result ?? r.error?.message));
  check("... et la suite de la mise en place est faite : la cle d'administration au coffre et sur l'horloge", r.result?.adminKey === "set" && w.cf.secrets.get("ADMIN_TOKEN") === w.vault.fields.get("admin_token"), JSON.stringify(r.result));

  const cf2 = fakeCloudflare();
  const w2 = world({ cf: cf2, options: { deploy: () => ({ ok: false, reason: "wrangler deploy failed: refused." }) } });
  r = await attempt(() => mod.setup({ alert: { recipient: "moi@exemple.fr", senderEmail: "horloge@exemple.fr", emailProvider: "brevo" } }));
  check("un vrai echec, l'horloge introuvable meme relue : une erreur qui dit de relancer setup plus tard, rien n'est dit cree", r.error?.code === EXIT.ERROR && r.error?.reason === "deploy-unconfirmed" && /Run the same setup again/.test(r.error?.message ?? "") && cf2.deployed === false && !w2.vault.fields.get("admin_token"), r.error?.message ?? JSON.stringify(r.result));
}

// A channel takes both addresses the first time, and a key the vault does not give is said.
{
  const w = world();
  let r = await attempt(() => mod.setup({ dryRun: true, alert: { recipient: "moi@exemple.fr" } }));
  check("un canal d'alerte avec une seule adresse sur une horloge qui n'en a pas : refuse, meme a blanc, rien n'est cree", r.error?.code === EXIT.ERROR && /both addresses/.test(r.error?.message ?? "") && !existsSync(w.dir) && w.cf.deploys.length === 0, r.error?.message);
  const noMailKey = (secret) => () => {
    if (secret.item === "BREVO") throw Object.assign(new Error("absent"), { code: EXIT.NOT_FOUND });
    return credentialOf(secret)();
  };
  mod.configure({ credential: () => TOKEN, keep: w.vault.keep, credentialOf: noMailKey, options: w.opts, fetchImpl: w.cf.fetch, projectDir: ROOT });
  r = await attempt(() => mod.setup({ alert: { recipient: "moi@exemple.fr", senderEmail: "horloge@exemple.fr", emailProvider: "brevo" } }));
  check("la cle d'envoi absente du coffre : l'horloge est creee, la cle est dite manquante, et la reponse renvoie a sa fiche", r.result?.state === "created" && r.result?.alertKey === "missing" && r.result?.procedure === "scripts/clock/providers/cloudflare-worker/SETUP.md#setup" && !w.cf.secrets.has("BREVO_API_KEY"), JSON.stringify(r.result ?? r.error?.message));
  check("... et cette fiche existe, avec cette section", existsSync(join(ROOT, "scripts", "clock", "providers", "cloudflare-worker", "SETUP.md")) && readFileSync(join(ROOT, "scripts", "clock", "providers", "cloudflare-worker", "SETUP.md"), "utf8").includes("{#setup}"));
}

// A clock set up before the contract: its key in the machine's environment, its alert channel
// borrowed from the account's watch, its control plane off.
{
  const cf = fakeCloudflare();
  const w = world({ cf, options: { legacyAdminKey: () => "ancienne-cle-d-administration" } });
  await mod.setup({});
  const reg = registryOf(w.dir);
  delete reg.alert;
  reg.jobs.push({ kind: "quota", name: "quota-monitor", cron: "0 6 * * *", config: { cloudflareAccountId: ACC, recipient: "moi@exemple.fr", senderEmail: "moi@exemple.fr", senderName: "Moi", emailProvider: "brevo", r2ThresholdGb: 9 } });
  asEarlierVersion(w, { registry: reg, toml: (t) => t.replace(/^workers_dev = true$/m, "workers_dev = false") });
  cf.secrets.set("ADMIN_TOKEN", "ancienne-cle-d-administration");
  w.vault.fields.clear();
  const deploys = cf.deploys.length;
  const r = await attempt(() => mod.setup({}));
  check("un canal emprunte a un job devient celui de l'horloge", registryOf(w.dir).alert?.recipient === "moi@exemple.fr" && r.result?.alert === "set" && (r.result?.reasons ?? []).some((x) => /borrowed/.test(x)), JSON.stringify(r.result));
  check("le plan de controle eteint est rallume, en un seul deploiement", /^workers_dev = true$/m.test(fileOf(w.dir, "wrangler.toml") ?? "") && cf.deploys.length === deploys + 1);
  check("la cle laissee dans l'environnement passe au coffre, celle de l'horloge ne change pas", r.result?.adminKey === "moved-to-vault" && w.vault.fields.get("admin_token") === "ancienne-cle-d-administration" && cf.secrets.get("ADMIN_TOKEN") === "ancienne-cle-d-administration");
  check("... et la mise en place ne change ni son code ni la facon dont elle porte son registre : la mise a niveau seule le fait (regle 10)", cf.code === null && cf.registryFile === null && !/find_additional_modules/.test(fileOf(w.dir, "wrangler.toml") ?? ""));
}

// The same clock of an earlier version, met by the update instead (what /update-hypervibe-code runs for
// everyone who already has a clock): ONE gesture, one deployment, settles all of it.
{
  const cf = fakeCloudflare();
  const w = world({ cf, options: { legacyAdminKey: () => "ancienne-cle-d-administration" } });
  await mod.setup({});
  const reg = registryOf(w.dir);
  delete reg.alert;
  reg.jobs.push({ kind: "quota", name: "quota-monitor", cron: "0 6 * * *", config: { cloudflareAccountId: ACC, recipient: "moi@exemple.fr", senderEmail: "moi@exemple.fr", senderName: "Moi", emailProvider: "brevo", r2ThresholdGb: 9 } });
  asEarlierVersion(w, { registry: reg, worker: "// le code d'une version precedente\n" });
  cf.secrets.set("ADMIN_TOKEN", "ancienne-cle-d-administration");
  w.vault.fields.clear();
  const deploys = cf.deploys.length;
  let r = await attempt(() => mod.update({ dryRun: true }));
  check("a blanc, la mise a niveau ne touche ni au registre ni au coffre", r.result?.behind === true && registryOf(w.dir).alert === undefined && w.vault.fields.size === 0 && cf.deploys.length === deploys);
  // Bêta 3.5.0 (16/11/2026) : la simulation dit ce qui reste et ce qui s'ouvre.
  {
    const p = r.result ?? {};
    const quota = (p.stays?.jobs ?? []).find((j) => j.task === "quota-watch" || j.schedule === "0 6 * * *");
    check("a blanc, la simulation dit ce qui reste : les taches avec leurs horaires, et le canal d'alerte", Boolean(quota) && p.stays?.alert?.recipient === "moi@exemple.fr" && p.stays.alert.from === "borrowed" && (p.says ?? []).some((l) => /^Stays as it is: the \d+ task\(s\) the clock runs, with their schedules \(.*at 0 6 \* \* \*/.test(l)) && (p.says ?? []).some((l) => /^Stays as it is: the alert channel, to moi@exemple\.fr/.test(l)), JSON.stringify(p.says ?? p));
    check("... et ce qui s'ouvre ou reste ouvert : le plan de controle, derriere sa cle d'administration", (p.says ?? []).some((l) => /control plane \(\/status and \/trigger\).*ADMIN_TOKEN/.test(l)) && /Changes: the clock's code/.test((p.says ?? []).at(-1) ?? ""), JSON.stringify(p.says));
  }
  r = await attempt(() => mod.update({}));
  check("la mise a niveau d'une horloge d'avant : son adresse d'alerte devient celle de l'horloge, en un seul deploiement, relu", r.result?.updated === true && r.result?.confirmed === true && registryOf(w.dir).alert?.recipient === "moi@exemple.fr" && cf.deploys.length === deploys + 1 && cf.hash === cf.deploys.at(-1), JSON.stringify(r.result ?? r.error?.message));
  check("... et son canal, d'avant les descriptions, recoit au passage celle de son service (C1, 27/11/2026)", JSON.stringify(registryOf(w.dir).alert?.delivery) === JSON.stringify((await import(pathToFileURL(join(ROOT, "scripts", "email", "providers", "brevo", "index.mjs")).href)).meta.alertDelivery), JSON.stringify(registryOf(w.dir).alert));
  check("... et sa cle d'administration passe de l'environnement au coffre, sans changer sur l'horloge (regle 2)", r.result?.adminKey === "moved-to-vault" && w.vault.fields.get("admin_token") === "ancienne-cle-d-administration" && cf.secrets.get("ADMIN_TOKEN") === "ancienne-cle-d-administration");
  r = await attempt(() => mod.status());
  check("... apres quoi l'horloge est a jour, avec son canal a elle", r.result?.upToDate === true && r.result?.alert === "set", JSON.stringify(r.result));
  check("... et elle porte desormais son registre, avec l'empreinte et la version de son code (regle 12)", r.result?.carriesRegistry === true && cf.registryFile?.equals(readFileSync(join(w.dir, "jobs.js"))) === true && cf.code === HARNESS.sha256 && cf.codeVersion === HARNESS.version, JSON.stringify({ code: cf.code, version: cf.codeVersion }));
}

// ── Any email service sewn, as data (C1 of the email contract, 27/11/2026) ──────
console.log("\n── Un service d'envoi quelconque, decrit en donnees (C1, 27/11/2026) ──");
{
  const w = world();
  const tem = (await import(pathToFileURL(join(ROOT, "scripts", "email", "providers", "scaleway-tem", "index.mjs")).href)).meta.alertDelivery;
  const r = await attempt(() => mod.setup({ alert: { recipient: "moi@exemple.fr", senderEmail: "alerts@vitrine.fr", emailProvider: "scaleway-tem", fields: { projectId: "proj-1" } } }));
  const reg = registryOf(w.dir);
  check("un service que le programme ne connait pas (Scaleway) : le registre porte sa description et ce qu'il demande en plus (son Project)", r.result?.state === "created" && JSON.stringify(reg?.alert?.delivery) === JSON.stringify(tem) && reg.alert.fields?.projectId === "proj-1", JSON.stringify(r.result ?? r.error?.message));
  check("... sa cle posee sur l'horloge sous le nom que dit sa description, lue au coffre dans le champ qu'elle dit", r.result?.alertKey === "put" && w.cf.secrets.get("SCALEWAY_TEM_ALERT_KEY") === "cle-scaleway-de-recette" && READ_OTHERS.includes("SCALEWAY"), JSON.stringify(r.result));
}

// ── Two machines, one clock (rule 12) ─────────────────────────────────────
// The provider is the truth, a machine's folder a working copy. `a`, `b`, `c`: three machines of
// the same account, which share its vault (an organisation's administrators, or one person's
// machines).
console.log("\n── Deux postes, une horloge (regle 12) ──");
{
  const alert = { recipient: "moi@exemple.fr", senderEmail: "horloge@exemple.fr", emailProvider: "brevo" };
  const pings = (dir) => registryOf(dir).jobs.filter((j) => j.kind === "ping").map((j) => `${j.project}/${j.task}`).sort().join();
  const said2 = (r) => JSON.stringify(r.result ?? r.error?.message);
  const harnessWorker = readFileSync(join(ROOT, "scripts", "clock", "runtime", "worker.js"), "utf8");

  // A clock an earlier version deployed: its registry lives with the machine that set it up.
  const a = world();
  const other = (options = {}) => world({ cf: a.cf, vault: a.vault, options });
  await mod.setup({ alert });
  await mod.register(route("vitrine", "digest"));
  await mod.register({ project: "vitrine", task: "rappel-base", kind: "expiry", schedule: "0 7 * * *", expiresAt: "2027-09-18T10:00:00Z", what: "db-connection" });
  asEarlierVersion(a, { worker: "// un code plus ancien\n" });
  let r = await attempt(() => mod.pause({ project: "vitrine", task: "rappel-base" }));
  check("une horloge d'avant dont le code ne sait pas mettre une seule cible en pause : refuse, rien ne change", r.error?.reason === "behind" && registryOf(a.dir).jobs.find((j) => j.kind === "expiry")?.targets?.[0]?.enabled === undefined, r.error?.message);

  {
    // Such a clock cannot give its registry back: when it does not show this folder's, the same
    // registration deploys the folder again, so that what is said registered is what runs.
    const shown = a.cf.hash;
    const n = a.cf.deploys.length;
    a.cf.hash = "un-autre-registre";
    r = await attempt(() => mod.register(route("vitrine", "digest")));
    check("une horloge d'avant qui ne montre pas le registre du dossier : la meme inscription la redeploie, et elle est relue", r.result?.registered === true && r.result?.unchanged === undefined && a.cf.deploys.length === n + 1 && a.cf.hash === shown && a.cf.registryFile === null && a.cf.code === null, JSON.stringify(r.result ?? r.error?.message));
  }

  const b = other();
  const before = { hash: a.cf.hash, deploys: a.cf.deploys.length };
  r = await attempt(() => mod.setup({ alert: { recipient: "autre@exemple.fr", senderEmail: "autre@exemple.fr" } }));
  check("un second poste ne recree rien par-dessus une horloge d'avant (regles 4 et 12)", r.error?.code === EXIT.ERROR && r.error?.reason === "held-elsewhere" && !existsSync(b.dir) && a.cf.hash === before.hash && a.cf.deploys.length === before.deploys, r.error?.message);
  r = await attempt(() => mod.setup({ dryRun: true }));
  check("... a blanc non plus", r.error?.reason === "held-elsewhere" && !existsSync(b.dir));
  r = await attempt(() => mod.status());
  check("... l'etat de l'horloge le dit d'un mot, avec la fiche a lire", r.result?.state === "deployed" && r.result?.heldHere === false && r.result?.carriesRegistry === false && r.result?.upToDate === null && r.result?.reason === "held-elsewhere" && /SETUP\.md#elsewhere$/.test(r.result?.procedure ?? "") && r.result?.channel === undefined, JSON.stringify(r.result));
  r = await attempt(() => mod.register(route("boutique", "digest")));
  check("... une inscription d'ici : 7, tenue ailleurs, rien n'est cree ni deploye", r.error?.code === EXIT.NOT_CONFIGURED && r.error?.reason === "held-elsewhere" && /SETUP\.md#elsewhere$/.test(r.error?.procedure ?? "") && !existsSync(b.dir) && a.cf.deploys.length === before.deploys, r.error?.message);
  r = await attempt(() => mod.jobs());
  check("... et ses jobs ne se lisent pas d'ici", r.error?.reason === "held-elsewhere", said2(r));
  {
    const empty = world();
    r = await attempt(() => mod.register(route("boutique", "digest")));
    check("sur un compte sans horloge : 7 aussi, mais dite absente, avec une autre fiche", r.error?.code === EXIT.NOT_CONFIGURED && r.error?.reason === "absent" && /SETUP\.md#setup$/.test(r.error?.procedure ?? "") && !existsSync(empty.dir), r.error?.message);
  }

  // The machine that holds it brings it up to date once: from then on it belongs to the account.
  reconfigure(a);
  r = await attempt(() => mod.update({}));
  check("le poste qui la tient la met a niveau une fois : elle porte son registre, et dit le code qu'elle fait tourner", r.result?.updated === true && r.result?.confirmed === true && a.cf.registryFile?.equals(readFileSync(join(a.dir, "jobs.js"))) === true && a.cf.hash === hashOf(a.cf.registryFile) && a.cf.code === HARNESS.sha256 && a.cf.codeVersion === HARNESS.version, said2(r));

  reconfigure(b);
  r = await attempt(() => mod.status());
  check("depuis le second poste, elle se lit desormais sans dossier : a jour, avec son canal", r.result?.heldHere === false && r.result?.carriesRegistry === true && r.result?.upToDate === true && r.result?.reason === undefined && r.result?.procedure === undefined && r.result?.channel?.recipient === "moi@exemple.fr" && !existsSync(b.dir), JSON.stringify(r.result));
  r = await attempt(() => mod.jobs({ project: "vitrine" }));
  check("... ses jobs aussi, lus chez le fournisseur et confirmes", r.result?.length === 2 && r.result.every((j) => j.confirmed === true) && !existsSync(b.dir), said2(r));
  r = await attempt(() => mod.trigger({ project: "vitrine", task: "digest" }));
  check("... une tache s'y lance a la main, avec la cle du coffre", r.result?.started === true && a.cf.triggers.at(-1) === "/trigger?name=vitrine-digest" && !existsSync(b.dir), said2(r));
  r = await attempt(() => mod.refreshSecrets());
  check("... et ses cles s'y reposent, lues dans le registre qu'elle fait tourner", (r.result?.put ?? []).includes("BREVO_API_KEY") && !existsSync(b.dir), said2(r));
  r = await attempt(() => mod.register(route("blog", "digest"), { dryRun: true }));
  check("une inscription a blanc depuis un poste sans dossier : dit qu'il reprendrait l'horloge, et ne cree rien", r.result?.dryRun === true && r.result?.tookOver === true && !existsSync(b.dir), said2(r));

  // Taking it over deploys nothing and erases nothing.
  let deploys = a.cf.deploys.length;
  r = await attempt(() => mod.setup({ dryRun: true }));
  check("a blanc, la mise en place dit qu'elle reprendrait l'horloge, et n'ecrit rien", r.result?.state === "would-take-over" && !existsSync(b.dir) && a.cf.deploys.length === deploys, said2(r));
  r = await attempt(() => mod.setup({}));
  check("la mise en place reprend l'horloge : le dossier est refait autour du registre relu, octet pour octet, et rien n'est deploye", r.result?.state === "taken-over" && a.cf.deploys.length === deploys && readFileSync(join(b.dir, "jobs.js")).equals(a.cf.registryFile) && r.result?.adminKey === "kept" && r.result?.procedure === undefined && clean(b.dir), said2(r));
  check("... et ce poste la tient a son tour, en accord avec elle", (await mod.status()).heldHere === true && (await mod.status()).upToDate === true && (await mod.local()).behind === false);
  r = await attempt(() => mod.setup({}));
  check("une seconde mise en place sur ce poste ne trouve rien a faire", r.result?.state === "existing" && a.cf.deploys.length === deploys, said2(r));
  r = await attempt(() => mod.register(route("boutique", "digest")));
  check("une inscription depuis le second poste : relue, et rien de ce que portait l'horloge n'est perdu", r.result?.registered === true && r.result?.confirmed === true && pings(b.dir) === "boutique/digest,vitrine/digest" && registryOf(b.dir).jobs.some((j) => j.kind === "expiry") && registryOf(b.dir).alert?.recipient === "moi@exemple.fr", said2(r));

  // Back on the first machine: its folder is behind what the clock runs.
  reconfigure(a);
  const stale = fileOf(a.dir, "jobs.js");
  r = await attempt(() => mod.jobs());
  check("de retour sur le premier poste : la liste est celle que l'horloge fait tourner, pas celle de son dossier, qu'une lecture ne touche pas", r.result?.some((j) => j.project === "boutique") === true && r.result.every((j) => j.confirmed === true) && fileOf(a.dir, "jobs.js") === stale, said2(r));
  r = await attempt(() => mod.register(route("vitrine", "hebdo"), { dryRun: true }));
  check("a blanc : dit que le dossier se remettrait d'accord avec l'horloge, et n'ecrit rien", r.result?.dryRun === true && r.result?.synced === true && fileOf(a.dir, "jobs.js") === stale, said2(r));
  r = await attempt(() => mod.register(route("vitrine", "hebdo")));
  check("son changement part du registre que l'horloge fait tourner : ce que l'autre poste a inscrit n'est pas efface", r.result?.registered === true && r.result?.synced === true && pings(a.dir) === "boutique/digest,vitrine/digest,vitrine/hebdo" && a.cf.registryFile.equals(readFileSync(join(a.dir, "jobs.js"))) && clean(a.dir), said2(r));

  // A third machine changes the clock without having set anything up.
  const c = other();
  deploys = a.cf.deploys.length;
  r = await attempt(() => mod.unregister({ project: "vitrine", task: "hebdo" }));
  check("un troisieme poste, sans dossier : le retrait reprend l'horloge puis se deploie, une seule fois", r.result?.removed === true && r.result?.confirmed === true && pings(c.dir) === "boutique/digest,vitrine/digest" && a.cf.deploys.length === deploys + 1 && clean(c.dir), said2(r));

  // A hand edit of a working copy is never deployed: the clock is what the provider runs.
  reconfigure(a);
  await mod.register(route("vitrine", "soir"));
  const byHand = registryOf(a.dir);
  byHand.jobs.push({ kind: "ping", name: "a-la-main", project: "main", task: "x", cron: "0 1 * * *", url: "https://main.example/api/cron/x", secretName: "CRON_SECRET_MAIN" });
  writeFileSync(join(a.dir, "jobs.js"), `export default ${JSON.stringify(byHand, null, 2)};\n`);
  r = await attempt(() => mod.register(route("vitrine", "matin")));
  const history = spawnSync("git", ["log", "-p", "--all"], { cwd: a.dir, encoding: "utf8" }).stdout || "";
  check("un registre modifie a la main dans le dossier n'est jamais deploye, et le dossier garde la modification dans son historique", r.result?.registered === true && r.result?.synced === true && !pings(a.dir).includes("main/x") && !a.cf.registryFile.toString("utf8").includes("a-la-main") && history.includes("a-la-main"), said2(r));

  // The provider runs another registry than this folder's, and it could not be read (rule 4).
  reconfigure(b);
  const held = fileOf(b.dir, "jobs.js");
  deploys = a.cf.deploys.length;
  a.cf.contentUnknown = true;
  r = await attempt(() => mod.register(route("boutique", "hebdo")));
  check("un registre que l'horloge fait tourner et qui n'a pas pu etre lu n'est jamais ecrase depuis le dossier (regle 4)", r.error?.code === EXIT.ERROR && r.error?.state === "unknown" && fileOf(b.dir, "jobs.js") === held && a.cf.deploys.length === deploys, r.error?.message);
  r = await attempt(() => mod.jobs());
  check("... une lecture montre alors ce que tient le dossier, et dit que ce n'est pas confirme", r.result?.length > 0 && r.result.every((j) => j.confirmed === false && /could not be read/.test(j.why ?? "")), said2(r));
  a.cf.contentUnknown = false;
  const declared = a.cf.hash;
  a.cf.hash = "0".repeat(64);
  r = await attempt(() => mod.register(route("boutique", "hebdo")));
  check("un registre relu qui n'est pas celui que le deploiement declare : refuse, rien ne change", r.error?.code === EXIT.ERROR && r.error?.state === "unknown" && /fingerprints differ/.test(r.error?.message ?? "") && fileOf(b.dir, "jobs.js") === held && a.cf.deploys.length === deploys, r.error?.message);
  a.cf.hash = declared;
  {
    const nowhere = other();
    a.cf.contentUnknown = true;
    r = await attempt(() => mod.jobs());
    const changed = await attempt(() => mod.register(route("boutique", "hebdo")));
    a.cf.contentUnknown = false;
    check("sans dossier, un registre illisible est une erreur : ni une horloge vide, ni une horloge tenue ailleurs", r.error?.code === EXIT.ERROR && r.error?.state === "unknown" && changed.error?.state === "unknown" && !existsSync(nowhere.dir) && a.cf.deploys.length === deploys, r.error?.message);
  }

  // Versions (rule 10): a change of the registry never carries another code with it.
  reconfigure(b);
  await mod.register(route("boutique", "hebdo"));
  const kept = fileOf(b.dir, "jobs.js");
  deploys = a.cf.deploys.length;
  const newer = "f".repeat(64);
  Object.assign(a.cf, { code: newer, codeVersion: HARNESS.version + 1 });
  r = await attempt(() => mod.status());
  check("une horloge au code plus recent que ce harnais : dite en avance, avec la fiche a lire, jamais en retard", r.result?.reason === "ahead" && r.result?.upToDate === false && r.result?.behind === undefined && /SETUP\.md#versions$/.test(r.result?.procedure ?? ""), JSON.stringify(r.result));
  r = await attempt(() => mod.register(route("boutique", "soir")));
  check("... aucun changement n'y est deploye d'ici : il emporterait le code de ce poste (regle 10)", r.error?.code === EXIT.ERROR && r.error?.reason === "ahead" && /SETUP\.md#versions$/.test(r.error?.procedure ?? "") && fileOf(b.dir, "jobs.js") === kept && a.cf.deploys.length === deploys, r.error?.message);
  r = await attempt(() => mod.register(route("boutique", "soir"), { dryRun: true }));
  check("... a blanc, le meme refus", r.error?.reason === "ahead", said2(r));
  r = await attempt(() => mod.update({}));
  const blank = await attempt(() => mod.update({ dryRun: true }));
  check("... et la mise a niveau ne la ramene jamais en arriere, a blanc comme pour de vrai", r.error?.reason === "ahead" && blank.error?.reason === "ahead" && a.cf.deploys.length === deploys && a.cf.code === newer, r.error?.message);
  r = await attempt(() => mod.setup({ alert: { recipient: "autre@exemple.fr" } }));
  check("... la mise en place non plus ne change rien", r.error?.reason === "ahead" && a.cf.deploys.length === deploys && fileOf(b.dir, "jobs.js") === kept, said2(r));
  r = await attempt(() => mod.jobs());
  check("... mais elle se lit toujours", r.result?.length > 0 && r.result.every((j) => j.confirmed === true), said2(r));
  {
    const late = other();
    r = await attempt(() => mod.setup({}));
    const dry = await attempt(() => mod.setup({ dryRun: true }));
    check("... et un poste sans dossier n'en fait pas de copie de travail tant que son harnais est plus ancien", r.error?.reason === "ahead" && dry.error?.reason === "ahead" && !existsSync(late.dir), said2(r));
  }

  // The clock runs an OLDER code, deployed from another machine: this one does not hold it.
  Object.assign(a.cf, { code: "e".repeat(64), codeVersion: HARNESS.version - 1 });
  reconfigure(b);
  r = await attempt(() => mod.status());
  check("une horloge au code plus ancien : en retard, lu chez le fournisseur", r.result?.reason === "behind" && r.result?.upToDate === false && (r.result?.behind ?? []).some((x) => /version/.test(x)) && r.result?.procedure === undefined, JSON.stringify(r.result));
  r = await attempt(() => mod.register(route("boutique", "soir")));
  check("... depuis un poste qui ne tient pas ce code-la, aucun changement n'est deploye avant la mise a niveau (regle 10)", r.error?.code === EXIT.ERROR && r.error?.reason === "behind" && /SETUP\.md#versions$/.test(r.error?.procedure ?? "") && fileOf(b.dir, "jobs.js") === kept && a.cf.deploys.length === deploys, r.error?.message);
  {
    const fresh = other();
    r = await attempt(() => mod.register(route("boutique", "soir")));
    check("... un poste sans dossier : le meme refus, et aucun dossier n'est cree", r.error?.reason === "behind" && !existsSync(fresh.dir), said2(r));
    r = await attempt(() => mod.update({ dryRun: true }));
    check("... la mise a niveau a blanc, d'ici, dit le retard sans rien ecrire", r.result?.behind === true && r.result?.updated === false && (r.result?.fixes ?? []).length === 0 && !existsSync(fresh.dir) && a.cf.deploys.length === deploys, said2(r));
    const registryBefore = Buffer.from(a.cf.registryFile);
    r = await attempt(() => mod.update({}));
    check("... et pour de vrai : il reprend l'horloge et deploie le code du harnais, une fois, sans toucher au registre", r.result?.updated === true && r.result?.tookOver === true && r.result?.confirmed === true && a.cf.deploys.length === deploys + 1 && a.cf.code === HARNESS.sha256 && a.cf.codeVersion === HARNESS.version && a.cf.registryFile.equals(registryBefore) && clean(fresh.dir), said2(r));
  }

  // A working copy that still holds the code this machine had deployed, on a clock another
  // machine brought up to date since.
  reconfigure(a);
  writeFileSync(join(a.dir, "worker.js"), "// le code que ce poste avait deploye\n");
  check("un poste dont la copie de travail porte encore l'ancien code le dit sans rien demander", (await mod.local()).behind === true);
  deploys = a.cf.deploys.length;
  r = await attempt(() => mod.update({ dryRun: true }));
  // Revue de la bêta 3.5.0 : un essai à blanc n'écrit rien, pas même la copie de travail (son
  // commit pouvait partir vers un dépôt distant). Il dit le retard ; la vraie passe remet la copie.
  check("... la mise a niveau a blanc constate que l'horloge est deja a jour et dit la copie de travail en retard, sans rien ecrire ni deployer", r.result?.behind === false && r.result?.updated === false && r.result?.workingCopy === "stale" && a.cf.deploys.length === deploys && fileOf(a.dir, "worker.js") !== harnessWorker, said2(r));
  r = await attempt(() => mod.update({}));
  check("... la vraie passe remet la copie de travail d'accord, sans rien deployer", r.result?.behind === false && r.result?.updated === false && r.result?.workingCopy === "refreshed" && a.cf.deploys.length === deploys && fileOf(a.dir, "worker.js") === harnessWorker && clean(a.dir), said2(r));
  check("... apres quoi ce poste ne se dit plus en retard, et une seconde passe n'a plus rien a remettre", (await mod.local()).behind === false && (await mod.update({ dryRun: true })).workingCopy === undefined);
  writeFileSync(join(a.dir, "worker.js"), "// le code que ce poste avait deploye\n");
  r = await attempt(() => mod.register(route("vitrine", "nuit")));
  check("... et une inscription depuis une copie de travail en retard part avec le code que l'horloge fait deja tourner, jamais l'ancien", r.result?.registered === true && a.cf.code === HARNESS.sha256 && a.cf.codeVersion === HARNESS.version && fileOf(a.dir, "worker.js") === harnessWorker, said2(r));

  // A folder an earlier version wrote (its configuration attaches nothing), on a clock that
  // carries its registry: the clock keeps carrying it, whichever folder deploys.
  {
    const file = join(a.dir, "wrangler.toml");
    writeFileSync(file, readFileSync(file, "utf8").split("\n").filter((l) => !/find_additional_modules|^\[\[rules\]\]$|^type = "ESModule"$|^globs = |^fallthrough = true$/.test(l)).join("\n"));
    r = await attempt(() => mod.register(route("vitrine", "midi")));
    check("un dossier qui n'attache pas le registre ne referme jamais une horloge qui le porte", r.result?.registered === true && a.cf.registryFile?.equals(readFileSync(join(a.dir, "jobs.js"))) === true && a.cf.code === HARNESS.sha256 && a.cf.codeVersion === HARNESS.version && /find_additional_modules = true/.test(fileOf(a.dir, "wrangler.toml") ?? ""), said2(r));
  }

  // A code deployed without a version (a folder changed by hand) is behind, never ahead.
  Object.assign(a.cf, { code: "d".repeat(64), codeVersion: null });
  r = await attempt(() => mod.status());
  const fixed = await attempt(() => mod.update({}));
  check("un code deploye sans version est en retard, jamais en avance, et la mise a niveau le remplace", r.result?.reason === "behind" && fixed.result?.updated === true && a.cf.code === HARNESS.sha256 && a.cf.codeVersion === HARNESS.version, JSON.stringify(r.result));
}

// ── Registering ───────────────────────────────────────────────────────────
console.log("\n── Les inscriptions ──");
{
  const w = world();
  await mod.setup({ alert: { recipient: "moi@exemple.fr", senderEmail: "horloge@exemple.fr", emailProvider: "brevo" } });
  let r = await attempt(() => mod.register(route("vitrine", "digest")));
  const entry = registryOf(w.dir).jobs.find((j) => j.kind === "ping");
  check("une route s'inscrit, se deploie et n'est dite inscrite qu'une fois relue (regle 7)", r.result?.registered === true && r.result?.confirmed === true && w.cf.hash === w.cf.deploys.at(-1), JSON.stringify(r.result));
  check("l'entree garde la forme que lit le worker, le secret du projet sous son nom", entry?.url === "https://vitrine.example/api/cron/digest" && entry?.secretName === "CRON_SECRET_VITRINE" && entry?.task === "digest" && entry?.cron === "0 8 * * *");
  check("le secret du projet absent de l'horloge est signale par son nom", (r.result?.missingSecrets ?? []).includes("CRON_SECRET_VITRINE"));
  check("chaque inscription est versionnee", clean(w.dir));
  check("l'inscription dit que ses alertes ont une adresse : le canal de l'horloge (regle 9)", r.result?.alert === "set");
  {
    const deploys = w.cf.deploys.length;
    const again = await attempt(() => mod.register(route("vitrine", "digest")));
    check("la meme inscription une seconde fois : rien n'est redeploye, et elle reste confirmee", again.result?.registered === true && again.result?.unchanged === true && w.cf.deploys.length === deploys, JSON.stringify(again.result));
    // Another machine changed the clock in the meantime: the provider runs another registry.
    const elsewhere = registryOf(w.dir);
    elsewhere.jobs.push({ kind: "ping", name: "autre-poste-digest", project: "autre-poste", task: "digest", cron: "0 9 * * *", url: "https://autre-poste.example/api/cron/digest", secretName: "CRON_SECRET_AUTRE_POSTE" });
    w.cf.registryFile = Buffer.from(`export default ${JSON.stringify(elsewhere, null, 2)};\n`);
    w.cf.hash = hashOf(w.cf.registryFile);
    const drift = await attempt(() => mod.register(route("vitrine", "digest")));
    check("... et si l'horloge a ete changee depuis un autre poste, le dossier se remet d'accord avec elle : rien n'est redeploye, rien n'est efface (regle 12)", drift.result?.registered === true && drift.result?.unchanged === true && drift.result?.synced === true && w.cf.deploys.length === deploys && registryOf(w.dir).jobs.some((j) => j.project === "autre-poste") && readFileSync(join(w.dir, "jobs.js")).equals(w.cf.registryFile), JSON.stringify(drift.result ?? drift.error?.message));
    const before = fileOf(w.dir, "jobs.js");
    const blank = await attempt(() => mod.register(route("vitrine", "essai"), { dryRun: true }));
    check("a blanc : rien n'est ecrit, rien n'est deploye, aucun secret n'est pose", blank.result?.dryRun === true && blank.result?.registered === false && fileOf(w.dir, "jobs.js") === before && w.cf.deploys.length === deploys);
  }

  await mod.register(route("a-b", "c"));
  await mod.register(route("a", "b-c"));
  const pings = registryOf(w.dir).jobs.filter((j) => j.kind === "ping");
  check("`a-b` + `c` et `a` + `b-c` restent deux jobs, aucun n'ecrase l'autre (regle 6)", pings.some((j) => j.project === "a-b" && j.task === "c") && pings.some((j) => j.project === "a" && j.task === "b-c") && new Set(pings.map((j) => j.name)).size === pings.length);

  const deploys = w.cf.deploys.length;
  const before = fileOf(w.dir, "jobs.js");
  r = await attempt(() => mod.register({ ...route("vitrine", "hebdo"), schedule: "0 8 * * MON" }));
  check("une planification que le worker ne sait pas lire est refusee, rien ne bouge", r.error?.code === EXIT.ERROR && fileOf(w.dir, "jobs.js") === before && w.cf.deploys.length === deploys, r.error?.message);
  r = await attempt(() => mod.register({ ...route("vitrine", "hebdo"), timezone: "Europe/Paris" }));
  check("un fuseau horaire est refuse avec la marche a suivre (UTC seulement)", r.error?.code === EXIT.UNSUPPORTED && /UTC/.test(r.error?.procedure ?? ""));

  w.cf.unknown = true;
  r = await attempt(() => mod.register(route("vitrine", "hebdo")));
  w.cf.unknown = false;
  check("une horloge illisible : rien n'est ecrit dans le dossier, rien n'est deploye (regle 4)", r.error?.code === EXIT.ERROR && fileOf(w.dir, "jobs.js") === before && w.cf.deploys.length === deploys, r.error?.message);

  w.cf.frozen = true;
  r = await attempt(() => mod.register(route("vitrine", "hebdo")));
  w.cf.frozen = false;
  check("un deploiement que Cloudflare ne montre pas n'est pas une inscription (regle 7)", r.result?.registered === false && r.result?.confirmed === false && /another registry/.test(r.result?.reason ?? ""), JSON.stringify(r.result));
  const listed = await mod.jobs({ project: "vitrine" });
  check("la liste dit ce que l'horloge fait tourner : la tache dont le deploiement n'a pas ete vu n'y est pas", listed.length === 1 && listed[0].task === "digest" && listed[0].confirmed === true, JSON.stringify(listed));
  const retried = await attempt(() => mod.register(route("vitrine", "hebdo")));
  const after = await mod.jobs({ project: "vitrine" });
  check("la meme inscription relancee repart du registre que l'horloge fait tourner, et cette fois elle est relue", retried.result?.registered === true && retried.result?.synced === true && after.length === 2 && after.every((j) => j.confirmed === true), JSON.stringify(retried.result ?? retried.error?.message));

  // A backup, brought by a database module: whichever this harness ships that a run of this
  // clock can carry (what its job asks of a run, and a key this clock can keep).
  const perRun = (await mod.limits()).perRun;
  const carried = (m) => contract.needsUnmet(m.declaration.needs, perRun).length === 0 && !Object.values(m.declaration.secrets).some((s) => s.issued);
  const db = (await jobModules.shippedJobModules()).find((m) => m.capability === "db" && carried(m));
  if (db) {
    const backup = { project: "vitrine", task: "db-backup", kind: "module", schedule: "0 3 1,15 * *", module: { capability: "db", job: "snapshot", provider: db.provider, target: { databaseId: "base-1" } } };
    r = await attempt(() => mod.register(backup));
    const snap = registryOf(w.dir).jobs.find((j) => j.kind === "snapshot");
    const required = Object.entries(db.declaration.secrets).filter(([, s]) => s.required).map(([n]) => n);
    check("une sauvegarde s'inscrit comme cible du job de sauvegarde, sous l'identifiant de son module", r.result?.registered === true && snap?.targets?.[0]?.[db.declaration.targetId] === "base-1" && snap?.targets?.[0]?.provider === db.provider, JSON.stringify(r.result));
    check("les cles que son module declare sont posees depuis ses identifiants, rien ne manque", required.every((n) => (r.result?.secretsPut ?? []).includes(n) && w.cf.secrets.has(n)) && (r.result?.missingSecrets ?? []).length === 0, JSON.stringify(r.result));
    r = await attempt(() => mod.register({ ...backup, project: "boutique", schedule: "0 4 * * *", module: { ...backup.module, target: { databaseId: "base-2" } } }));
    check("une base ne peut pas avoir sa propre heure de sauvegarde : 6, avec la raison (regle 8)", r.error?.code === EXIT.UNSUPPORTED);
    check("... et l'horaire en place est rendu dans un champ, pas seulement dans une phrase", r.error?.schedule === backup.schedule && registryOf(w.dir).jobs.find((j) => j.kind === "snapshot")?.targets?.length === 1, JSON.stringify({ schedule: r.error?.schedule }));
    {
      // The cadence of the backups is changed for all of them at once, when that is what is asked.
      const second = { ...backup, project: "boutique", module: { ...backup.module, target: { databaseId: "base-2" } } };
      await mod.register(second);
      const deploys = w.cf.deploys.length;
      let s = await attempt(() => mod.register({ ...backup, schedule: "0 3 * * 1" }, { dryRun: true, sharedSchedule: true }));
      check("changer la cadence commune, a blanc : dit qui d'autre elle deplacerait, ne change rien", s.result?.dryRun === true && (s.result?.moved ?? []).join() === "boutique" && registryOf(w.dir).jobs.find((j) => j.kind === "snapshot")?.cron === backup.schedule && w.cf.deploys.length === deploys, JSON.stringify(s.result ?? s.error?.message));
      s = await attempt(() => mod.register({ ...backup, schedule: "0 3 * * 1" }, { sharedSchedule: true }));
      const moved = registryOf(w.dir).jobs.find((j) => j.kind === "snapshot");
      check("... pour de vrai : toutes les sauvegardes passent au nouvel horaire, en un deploiement, relu", s.result?.registered === true && (s.result?.moved ?? []).join() === "boutique" && moved?.cron === "0 3 * * 1" && moved?.targets?.length === 2 && w.cf.deploys.length === deploys + 1, JSON.stringify(s.result ?? s.error?.message));
      check("... et chaque sauvegarde se relit avec cet horaire", (await mod.jobs()).filter((j) => j.module?.job === "snapshot").every((j) => j.schedule === "0 3 * * 1"));
      // Back to the default cadence, through the facade this time, for what follows.
      const viaFacade = await facade.runCli(["register", "--shared-schedule"], { module: mod, credential: () => TOKEN, keep: w.vault.keep, credentialOf, fetchImpl: w.cf.fetch, options: w.opts, stdin: JSON.stringify(backup) });
      check("par la facade aussi (--shared-schedule), et le refus sans le drapeau rend l'horaire en place", viaFacade.code === 0 && viaFacade.out.registered === true && registryOf(w.dir).jobs.find((j) => j.kind === "snapshot")?.cron === backup.schedule, JSON.stringify(viaFacade.out));
      const refused = await facade.runCli(["register"], { module: mod, credential: () => TOKEN, keep: w.vault.keep, credentialOf, fetchImpl: w.cf.fetch, options: w.opts, stdin: JSON.stringify({ ...backup, schedule: "0 5 * * *" }) });
      check("... un refus par la facade porte l'horaire en place", refused.code === EXIT.UNSUPPORTED && refused.out.schedule === backup.schedule, JSON.stringify(refused.out));
      await mod.unregister({ project: "boutique", task: second.task });
    }
    check("le job de sauvegarde d'un registre neuf porte un nom qui ne nomme aucun fournisseur", snap?.name === "db-backups");
    const before = fileOf(w.dir, "jobs.js");
    r = await attempt(() => mod.register({ ...backup, project: "ailleurs", module: { ...backup.module, provider: "inconnu", target: { databaseId: "x" } } }));
    check("un fournisseur dont aucun module n'apporte de job de sauvegarde est refuse, rien n'est ecrit", r.error?.code === EXIT.ERROR && fileOf(w.dir, "jobs.js") === before);
    // A provider that backs its databases up by itself (its module says so): an answer, not a failure.
    const { readdirSync } = await import("node:fs");
    let own = null;
    for (const p of readdirSync(join(ROOT, "scripts", "db", "providers"))) {
      const its = (await load("scripts", "db", "providers", p, "index.mjs")).meta;
      if (typeof its?.unsupported?.backupJob === "string") own = { provider: p, procedure: its.unsupported.backupJob };
    }
    if (own) {
      r = await attempt(() => mod.register({ ...backup, project: "ailleurs", module: { ...backup.module, provider: own.provider, target: { databaseId: "x" } } }));
      check("un fournisseur qui sauvegarde lui-meme : 6, avec la marche a suivre de son module, rien d'ecrit", r.error?.code === EXIT.UNSUPPORTED && r.error?.procedure === own.procedure && fileOf(w.dir, "jobs.js") === before, r.error?.message);
    }
    // A backup that asks of a run more than this clock's runs give (one that copies a file): 6,
    // with ITS module's sheet, nothing written, no key of that provider's account put on the clock.
    for (const big of (await jobModules.shippedJobModules()).filter((m) => m.capability === "db" && contract.needsUnmet(m.declaration.needs, perRun).length > 0)) {
      const held = [...w.cf.secrets.keys()].sort().join();
      const asks = contract.needsUnmet(big.declaration.needs, perRun);
      const job = { ...backup, project: "ailleurs", module: { ...backup.module, provider: big.provider, target: { databaseId: "x", region: "fr-par", bucket: "un-bucket" } } };
      r = await attempt(() => mod.register(job));
      check(`une sauvegarde qui demande a un passage plus que cette horloge n'en donne (${big.provider} : ${asks.join(", ")}) : 6, avec la fiche de SON module, rien d'ecrit, aucune cle posee`, r.error?.code === EXIT.UNSUPPORTED && asks.every((a) => (r.error?.message ?? "").includes(a)) && r.error?.procedure === `scripts/db/providers/${big.provider}/SETUP.md#backups` && fileOf(w.dir, "jobs.js") === before && [...w.cf.secrets.keys()].sort().join() === held, `${r.error?.message} ${r.error?.procedure}`);
      r = await attempt(() => mod.register(job, { dryRun: true }));
      check("... a blanc aussi", r.error?.code === EXIT.UNSUPPORTED && fileOf(w.dir, "jobs.js") === before, r.error?.message);
      check("... et la section de la fiche de ce module existe", readFileSync(join(ROOT, "scripts", "db", "providers", big.provider, "SETUP.md"), "utf8").includes("{#backups}"));
    }

    // A registry written before the seam: the backup job found by its kind keeps its name, and
    // its old target (no provider, no task) is listed, and removed, like the others.
    const old = world();
    await mod.setup({});
    const reg = registryOf(old.dir);
    const legacyName = `${db.provider}-backups`;
    reg.jobs.push({ kind: "snapshot", name: legacyName, cron: "0 3 1,15 * *", targets: [{ name: "vieux", [db.declaration.targetId]: "base-0" }] });
    asEarlierVersion(old, { registry: reg });
    r = await attempt(() => mod.register({ ...backup, project: "neuf", module: { ...backup.module, target: { databaseId: "base-9" } } }));
    const kept = registryOf(old.dir).jobs.filter((j) => j.kind === "snapshot");
    check("un registre d'avant la couture : le job de sauvegarde, retrouve par son genre, garde son nom et sa vieille cible telle quelle", r.result?.registered === true && kept.length === 1 && kept[0].name === legacyName && kept[0].targets.length === 2 && JSON.stringify(kept[0].targets[0]) === JSON.stringify({ name: "vieux", [db.declaration.targetId]: "base-0" }), JSON.stringify(kept));
    const listed = (await mod.jobs()).filter((j) => j.kind === "module");
    check("la liste dit la base de chaque cible sous UN nom neutre, la vieille comprise, avec le fournisseur par defaut", listed.length === 2 && listed.find((j) => j.project === "vieux")?.module?.target?.databaseId === "base-0" && listed.find((j) => j.project === "vieux")?.task === "db-backup" && listed.find((j) => j.project === "vieux")?.module?.provider === db.provider);
    // The update names, once, the provider of a target registered before targets named theirs:
    // the one the harness knew before the seam, the database capability's fallback. Never what the
    // folder it runs from resolves (final review, 4.7): played here with a database resolved to
    // another module (the variable a project's own choice amounts to).
    const fallback = stackContract.CAPABILITIES.db.fallback;
    const other = (await jobModules.shippedJobModules()).find((m) => m.capability === "db" && m.provider !== fallback)?.provider ?? "un-autre";
    const forcedDb = process.env.HYPERVIBE_STACK_DB;
    process.env.HYPERVIBE_STACK_DB = other;
    try {
      r = await attempt(() => mod.update({}));
    } finally {
      if (forcedDb === undefined) delete process.env.HYPERVIBE_STACK_DB;
      else process.env.HYPERVIBE_STACK_DB = forcedDb;
    }
    const stamped = registryOf(old.dir).jobs.find((j) => j.kind === "snapshot").targets;
    check("la mise a niveau nomme le fournisseur d'une vieille cible, une fois, avec le repli de la base (celui d'avant la couture)", r.result?.updated === true && r.result?.confirmed === true && fallback === db.provider && stamped.find((t) => t.name === "vieux")?.provider === fallback && stamped.every((t) => typeof t.provider === "string") && old.cf.registryFile?.equals(readFileSync(join(old.dir, "jobs.js"))) === true, JSON.stringify(stamped));
    check("... jamais la base que resout le dossier d'ou elle est lancee, ni dans le registre ni dans l'index des modules (revue finale 4.7)", stamped.find((t) => t.name === "vieux")?.provider !== other && new RegExp(`export const DB_DEFAULT = ${JSON.stringify(fallback)};`).test(fileOf(old.dir, "modules.js") ?? ""), `${other} ; ${(fileOf(old.dir, "modules.js") ?? "").split("\n").find((l) => l.includes("DB_DEFAULT"))}`);
    r = await attempt(() => mod.unregister({ project: "vieux", task: "db-backup" }));
    check("la vieille cible se retire par son projet et sa tache", r.result?.removed === true && registryOf(old.dir).jobs.find((j) => j.kind === "snapshot").targets.length === 1);
    // The backups of a database kept by a module of the person's own, that this computer lacks: a
    // deployment from here would send the clock without their program.
    const far = world();
    await mod.setup({});
    const farReg = registryOf(far.dir);
    farReg.jobs.push({ kind: "snapshot", name: legacyName, cron: "0 3 1,15 * *", targets: [{ name: "loin", task: "db-backup", provider: "ma-base", [db.declaration.targetId]: "base-1" }] });
    asEarlierVersion(far, { registry: farReg });
    const [sent, was] = [far.cf.deploys.length, fileOf(far.dir, "jobs.js")];
    const missing = [await attempt(() => mod.update({})), await attempt(() => mod.register(route("boutique", "relance")))];
    check("des sauvegardes dont ce poste n'a pas le module (celui de quelqu'un) : ni mise à niveau ni ajout ne déploient l'horloge sans elles, et le registre reste tel quel", missing.every((x) => x.error?.reason === "backup-module-missing" && /ma-base/.test(x.error.message)) && far.cf.deploys.length === sent && fileOf(far.dir, "jobs.js") === was, missing.map((x) => x.error?.message ?? JSON.stringify(x.result)).join(" | "));
    r = await attempt(() => mod.unregister({ project: "loin", task: "db-backup" }));
    check("... les retirer reste possible", r.result?.removed === true, r.error?.message);
    reconfigure(w);
  } else console.log("     (aucun module de base ne livre de job de sauvegarde ici)");

  r = await attempt(() => mod.register({ project: null, task: "quotas", kind: "module", schedule: "0 6 * * *", module: { job: "usage", target: { storageThresholdGb: 8, dbThresholdPct: 55, dbScope: "org-de-recette" } } }));
  const quota = registryOf(w.dir).jobs.find((j) => j.kind === "quota");
  check("la veille du compte s'inscrit sur son compte, avec ses seuils", r.result?.registered === true && quota?.config?.cloudflareAccountId === ACC && quota?.config?.r2ThresholdGb === 8 && quota?.config?.dbThresholdPct === 55 && quota?.config?.dbScope === "org-de-recette", JSON.stringify(r.result));
  {
    // Rule 3: what each key a job reads can reach, for whoever looks at the clock.
    const listed = await mod.jobs();
    const reachOf = (j) => (j.holds ?? []).map((h) => `${h.secret}:${h.reaches}`).join();
    const routes = listed.filter((j) => j.kind === "route");
    check("une route dit que son secret n'atteint que son projet", routes.length > 0 && routes.every((j) => reachOf(j) === `CRON_SECRET_${j.project.toUpperCase().replace(/-/g, "_")}:project`), JSON.stringify(routes.map(reachOf)));
    const declared = (await jobModules.shippedJobModules()).flatMap((m) => Object.entries(m.declaration.secrets).filter(([, s]) => s.required).map(([name, s]) => ({ name, reaches: s.reaches, issued: s.issued === true, provider: m.provider })));
    check("chaque cle qu'un job de module exige dit ce qu'elle atteint, dans un mot du contrat", declared.every((d) => contract.REACHES.includes(d.reaches)), JSON.stringify(declared));
    // What this clock keeps: the keys taken from a module's own credential. A key a module ISSUES
    // for one project is never one of them (this clock refuses the job that would read it).
    const taken = declared.filter((d) => !d.issued);
    const backups = listed.filter((j) => j.kind === "module" && j.module.job === "snapshot");
    if (taken.length && backups.length) {
      check("... et l'horloge le repete pour la sauvegarde d'une base : la cle de son fournisseur atteint le compte", backups.every((j) => taken.filter((d) => d.provider === j.module.provider).every((d) => (j.holds ?? []).some((h) => h.secret === d.name && h.reaches === d.reaches))) && backups.every((j) => (j.holds ?? []).length > 0), JSON.stringify(backups.map(reachOf)));
    }
    const account = listed.find((j) => j.project === null);
    check("... pour la veille du compte aussi, qui lit chaque module", !taken.length || taken.every((d) => (account?.holds ?? []).some((h) => h.secret === d.name && h.reaches === d.reaches)), reachOf(account ?? {}));
    check("... et jamais une cle qu'un module emet pour un seul projet : cette horloge n'en tient aucune", listed.every((j) => (j.holds ?? []).every((h) => !declared.some((d) => d.issued && d.name === h.secret))) && declared.filter((d) => d.issued).every((d) => !w.cf.secrets.has(d.name)));
    check("ce que dit atteindre une cle est un mot du contrat, jamais autre chose", listed.every((j) => (j.holds ?? []).every((h) => contract.REACHES.includes(h.reaches) && /^[A-Z][A-Z0-9_]*$/.test(h.secret))));
  }
  {
    // A database module that issues a key for ONE project (rule 3): this clock keeps one value
    // under a key's name, whatever the project. It refuses that backup, and never takes such a
    // key from the account's own, for a backup nor for the account's watch.
    const emitter = {
      capability: "db",
      provider: "base-a-cle",
      displayName: "Base a cle",
      secret: { item: "BASE_A_CLE", fields: { apiKey: "api_key", accessKey: "access_key" }, label: "la cle du compte de la base a cle" },
      dir: join(ROOT, "scripts", "db", "providers", "base-a-cle"),
      declaration: { kind: "snapshot", entry: "clock-job.js", files: [], targetId: "baseId", secrets: { BASE_A_CLE_API_KEY: { from: "apiKey", required: true, reaches: "account" }, BASE_A_CLE_SAUVEGARDE: { from: "accessKey", required: true, issued: true, reaches: "project" } } },
    };
    const k = world({ options: { jobModules: [...(await jobModules.shippedJobModules()), emitter] } });
    await mod.setup({});
    const untouched = fileOf(k.dir, "jobs.js");
    let q = await attempt(() => mod.register({ project: "vitrine", task: "db-backup", kind: "module", schedule: "0 3 1,15 * *", module: { capability: "db", job: "snapshot", provider: "base-a-cle", target: { databaseId: "b-1" } } }));
    check("une sauvegarde dont le module emet une cle pour un seul projet : 6, avec la fiche de SON module, rien d'ecrit, rien de pose", q.error?.code === EXIT.UNSUPPORTED && /made for its project alone/.test(q.error?.message ?? "") && q.error?.procedure === "scripts/db/providers/base-a-cle/SETUP.md#backups" && fileOf(k.dir, "jobs.js") === untouched && !k.cf.secrets.has("BASE_A_CLE_SAUVEGARDE") && !k.cf.secrets.has("BASE_A_CLE_API_KEY"), q.error?.message);
    q = await attempt(() => mod.register({ project: null, task: "quotas", kind: "module", schedule: "0 6 * * *", module: { job: "usage", target: { storageThresholdGb: 8, dbThresholdPct: 55, dbScope: "org-de-recette" } } }));
    check("la veille du compte prend la cle du COMPTE de ce module, jamais celle qu'il emet pour un projet, le coffre la tiendrait-il sous ce champ", q.result?.registered === true && (q.result?.secretsPut ?? []).includes("BASE_A_CLE_API_KEY") && !(q.result?.secretsPut ?? []).includes("BASE_A_CLE_SAUVEGARDE") && k.cf.secrets.get("BASE_A_CLE_API_KEY") === "valeur-apiKey-de-recette" && !k.cf.secrets.has("BASE_A_CLE_SAUVEGARDE") && !(q.result?.missingSecrets ?? []).includes("BASE_A_CLE_SAUVEGARDE"), JSON.stringify(q.result ?? q.error?.message));
    const heldByWatch = ((await mod.jobs()).find((j) => j.project === null)?.holds ?? []).map((h) => h.secret);
    check("... la liste ne la dit pas tenue", heldByWatch.includes("BASE_A_CLE_API_KEY") && !heldByWatch.includes("BASE_A_CLE_SAUVEGARDE"), heldByWatch.join());
    q = await attempt(() => mod.refreshSecrets());
    check("... et reposer les cles depuis le coffre ne la pose pas davantage", (q.result?.put ?? []).includes("BASE_A_CLE_API_KEY") && !(q.result?.put ?? []).includes("BASE_A_CLE_SAUVEGARDE") && !(q.result?.missing ?? []).some((m) => /SAUVEGARDE/.test(m)) && !k.cf.secrets.has("BASE_A_CLE_SAUVEGARDE"), JSON.stringify(q.result ?? q.error?.message));
    check("cette horloge n'a aucune cle emise a renouveler : le verbe n'existe pas, et son module le declare avec la section de sa fiche", mod.renewKeys === undefined && /SETUP\.md#jobs$/.test(mod.meta.unsupported.renewKeys ?? ""));
    reconfigure(w);
  }
  const watch = (await mod.jobs()).find((j) => j.project === null);
  check("elle se relit avec ses seuils sous des noms qui ne nomment personne", watch?.module?.target?.storageThresholdGb === 8 && watch?.module?.target?.dbThresholdPct === 55 && watch?.module?.target?.dbScope === "org-de-recette" && watch?.module?.capability === undefined);
  check("la veille recoit la cle dont elle lit le stockage", w.cf.secrets.get("CLOUDFLARE_API_TOKEN") === TOKEN);
  r = await attempt(() => mod.register({ project: "vitrine", task: "rappel", kind: "expiry", schedule: "0 7 * * *", expiresAt: "2027-09-18T10:00:00Z", what: "carte-bancaire" }));
  check("un rappel de ce que l'horloge ne sait pas dire est refuse : 6", r.error?.code === EXIT.UNSUPPORTED);
  r = await attempt(() => mod.register({ project: "vitrine", task: "rappel-base", kind: "expiry", schedule: "0 7 * * *", expiresAt: "2027-09-18T10:00:00Z", what: "db-connection" }));
  check("un rappel d'echeance s'inscrit", r.result?.registered === true);
  await mod.register({ project: "vitrine", task: "expiry-db-connection", kind: "expiry", schedule: "0 7 * * *", expiresAt: "2028-01-10T10:00:00Z", what: "db-connection" });
  const dates = registryOf(w.dir).jobs.find((j) => j.kind === "expiry").targets.filter((t) => t.name === "vitrine" && t.what === "db-connection");
  check("une nouvelle date pour le meme acces remplace le rappel, sous quelque nom de tache qu'il ait ete inscrit", dates.length === 1 && dates[0].expiresAt.startsWith("2028-01-10"));
  await mod.register({ project: "vitrine", task: "rappel-base", kind: "expiry", schedule: "0 7 * * *", expiresAt: "2027-09-18T10:00:00Z", what: "db-connection" });
  // What this clock accepts, the code it runs must say: a reminder it would take without a text of
  // its own would reach the person in general terms only (lot 7: the repository's deploy key).
  const workerCode = readFileSync(join(ROOT, "scripts", "clock", "runtime", "worker.js"), "utf8");
  const sayable = [...(/const EXPIRY_WHAT = \{([\s\S]*?)\n\};/.exec(workerCode)?.[1] ?? "").matchAll(/^ {2}"([a-z-]+)": \{/gm)].map((m) => m[1]);
  const { EXPIRY_WHATS, toJobs } = await import(pathToFileURL(join(ROOT, "scripts", "clock", "providers", "cloudflare-worker", "registry.mjs")).href);
  // A registry written by 3.4.8 names the organisation its watch reads under the old name, and one
  // from before the seam its threshold: the database module reads both, so the listing says both.
  const legacyWatch = toJobs({ jobs: [{ kind: "quota", name: "quota-monitor", cron: "0 6 * * *", config: { r2ThresholdGb: 9, neonThresholdPct: 50, neonOrgId: "org-348" } }] }).find((j) => j.project === null);
  check("une veille d'avant la couture se relit avec son organisation et son seuil, sous les noms d'aujourd'hui", legacyWatch?.module?.target?.dbScope === "org-348" && legacyWatch?.module?.target?.dbThresholdPct === 50, JSON.stringify(legacyWatch));
  check("les echeances que cette horloge accepte, le code qu'elle fait tourner sait toutes les dire, la cle de mise en ligne du depot comprise", EXPIRY_WHATS.length >= 3 && EXPIRY_WHATS.every((x) => sayable.includes(x)) && EXPIRY_WHATS.includes("ci-key"), `${EXPIRY_WHATS.join(", ")} / ${sayable.join(", ")}`);
  r = await attempt(() => mod.register({ project: "vitrine", task: "rappel-cle", kind: "expiry", schedule: "0 7 * * *", expiresAt: "2027-10-01T10:00:00Z", what: "ci-key" }));
  const ciReminder = registryOf(w.dir).jobs.find((j) => j.kind === "expiry")?.targets.find((t) => t.name === "vitrine" && t.what === "ci-key");
  check("... et le rappel de la cle de mise en ligne du depot s'inscrit, a sa date", r.result?.registered === true && ciReminder?.expiresAt.startsWith("2027-10-01"), JSON.stringify(r.error?.message ?? ciReminder));
  r = await attempt(() => mod.unregister({ project: "vitrine", task: "rappel-cle" }));
  const stillThere = registryOf(w.dir).jobs.find((j) => j.kind === "expiry")?.targets.filter((t) => t.name === "vitrine") ?? [];
  check("... puis se retire, sans emporter le rappel de la base du meme projet", r.result?.removed === true && stillThere.length === 1 && stillThere[0].what === "db-connection", JSON.stringify(r.error?.message ?? stillThere));

  // No. 17 of the control of 4.0.0: a project has as many agents' keys and wake keys as agents and
  // processes. A reminder of one never takes the place of another's, nor of the site's own AI key.
  for (const [task, what, expiresAt] of [["expiry-ai-key", "ai-key", "2027-10-01"], ["expiry-agent-ai-key-veille", "agent-ai-key", "2027-10-02"], ["expiry-agent-ai-key-tri", "agent-ai-key", "2027-10-03"], ["expiry-wake-key-veille", "wake-key", "2027-10-04"], ["expiry-email-key", "email-key", "2027-10-05"], ["expiry-agent-ai-key-veille", "agent-ai-key", "2028-10-02"]]) {
    r = await attempt(() => mod.register({ project: "agents", task, kind: "expiry", schedule: "0 7 * * *", expiresAt: `${expiresAt}T10:00:00Z`, what }));
    if (r.error) break;
  }
  const several = registryOf(w.dir).jobs.find((j) => j.kind === "expiry")?.targets.filter((t) => t.name === "agents").map((t) => `${t.task}@${t.expiresAt.slice(0, 10)}`) ?? [];
  check("la cle d'envoi, la cle d'IA de chaque agent et la cle qui reveille chaque processus ont leur rappel, l'un ne remplace pas l'autre, une nouvelle date remplace le sien (n° 17)", !r.error && several.join(" ") === "expiry-ai-key@2027-10-01 expiry-agent-ai-key-veille@2028-10-02 expiry-agent-ai-key-tri@2027-10-03 expiry-wake-key-veille@2027-10-04 expiry-email-key@2027-10-05", r.error?.message ?? several.join(" "));
  for (const t of ["expiry-ai-key", "expiry-agent-ai-key-veille", "expiry-agent-ai-key-tri", "expiry-wake-key-veille", "expiry-email-key"]) await attempt(() => mod.unregister({ project: "agents", task: t }));

  // Rule 10: registering never brings the code up to date on the way. The clock runs the code of
  // an earlier version: the one this machine deployed, and still holds.
  asOlderCode(w, "// un code plus ancien\n");
  const older = w.cf.code;
  r = await attempt(() => mod.register(route("vitrine", "nuit")));
  check("une inscription ne met jamais le code a niveau au passage, elle dit le retard (regle 10)", r.result?.registered === true && fileOf(w.dir, "worker.js") === "// un code plus ancien\n" && w.cf.code === older && w.cf.codeVersion === HARNESS.version - 1 && (r.result?.behind ?? []).some((x) => /version/.test(x)), JSON.stringify(r.result ?? r.error?.message));
  const deploys2 = w.cf.deploys.length;
  r = await attempt(() => mod.update({ dryRun: true }));
  check("la mise a niveau a blanc dit ce qui est en retard et ne touche a rien", r.result?.behind === true && r.result?.updated === false && fileOf(w.dir, "worker.js") === "// un code plus ancien\n" && w.cf.deploys.length === deploys2 && w.cf.code === older);
  r = await attempt(() => mod.update({}));
  check("la mise a niveau, geste nomme, remet le code et redeploie une fois (regle 10)", r.result?.updated === true && r.result?.confirmed === true && fileOf(w.dir, "worker.js") === readFileSync(join(ROOT, "scripts", "clock", "runtime", "worker.js"), "utf8") && w.cf.deploys.length === deploys2 + 1 && w.cf.code === HARNESS.sha256 && w.cf.codeVersion === HARNESS.version, JSON.stringify(r.result ?? r.error?.message));
  r = await attempt(() => mod.pause({ project: "vitrine", task: "rappel-base" }));
  check("sur un code a jour, une cible se met en pause et se relit", r.result?.enabled === false && r.result?.confirmed === true && registryOf(w.dir).jobs.find((j) => j.kind === "expiry")?.targets?.[0]?.enabled === false);
  r = await attempt(() => mod.resume({ project: "vitrine", task: "rappel-base" }));
  check("et reprend", r.result?.enabled === true && registryOf(w.dir).jobs.find((j) => j.kind === "expiry")?.targets?.[0]?.enabled === undefined);

  r = await attempt(() => mod.unregister({ project: "personne", task: "rien" }));
  check("retirer ce que l'horloge ne porte pas le dit, sans deployer", r.result?.removed === false);
  await mod.register(route("boutique", "digest"));
  const deploys3 = w.cf.deploys.length;
  r = await attempt(() => mod.remove({ project: "vitrine" }));
  const left = registryOf(w.dir).jobs;
  check(
    "retirer un projet emporte ses routes, sa sauvegarde et ses rappels, en un deploiement (regle 6)",
    r.result?.confirmed === true && w.cf.deploys.length === deploys3 + 1 && !left.some((j) => j.project === "vitrine" || (j.targets ?? []).some((t) => t.name === "vitrine")) && left.some((j) => j.project === "boutique"),
    JSON.stringify(r.result),
  );
}

// ── Secrets, runs, a run by hand ──────────────────────────────────────────
console.log("\n── Secrets, passages, lancement a la main ──");
{
  const w = world();
  await mod.setup({});
  let r = await attempt(() => mod.putSecret("CRON_SECRET_VITRINE", "valeur-du-secret-de-recette"));
  check("un secret se pose par l'API, dans le corps de la requete", r.result?.put === true && r.result?.replaced === false && w.cf.secrets.get("CRON_SECRET_VITRINE") === "valeur-du-secret-de-recette" && !w.cf.requests.some((q) => q.where.includes("valeur-du-secret")));
  r = await attempt(() => mod.putSecret("CRON_SECRET_VITRINE", "nouvelle-valeur-de-recette"));
  check("une rotation remplace, et le dit", r.result?.replaced === true && w.cf.secrets.get("CRON_SECRET_VITRINE") === "nouvelle-valeur-de-recette");
  w.cf.unknown = true;
  r = await attempt(() => mod.putSecret("CRON_SECRET_AUTRE", "x-de-recette"));
  w.cf.unknown = false;
  check("une liste de secrets illisible n'est pas une liste vide : rien n'est ecrit (regle 4)", r.error?.state === "unknown" && !w.cf.secrets.has("CRON_SECRET_AUTRE"));
  r = await attempt(() => mod.removeSecret("CRON_SECRET_ABSENT"));
  check("retirer un secret que l'horloge n'a pas le dit", r.result?.removed === false);
  r = await attempt(() => mod.removeSecret("CRON_SECRET_VITRINE"));
  check("un secret retire quitte l'horloge", r.result?.removed === true && !w.cf.secrets.has("CRON_SECRET_VITRINE"));

  w.cf.runs = [{ datetime: new Date(Date.now() - 60_000).toISOString(), cron: "* * * * *", status: "success" }];
  r = await attempt(() => mod.lastRuns());
  check("les passages vus par Cloudflare : une minute a peine, elle tourne (regle 1)", r.result?.state === "running" && r.result?.runs?.[0]?.ok === true);
  w.cf.runs = [{ datetime: new Date(Date.now() - 3 * 3600_000).toISOString(), cron: "* * * * *", status: "success" }];
  check("trois heures sans passage : silencieuse", (await mod.lastRuns()).state === "silent");
  // Bêta 3.5.0 (16/11/2026) : le jeu des passages planifies reste vide alors que
  // le worker tourne chaque minute (workersInvocationsAdaptive : 1 413 invocations en 24 h).
  const inv = (minutesAgo, status = "success") => ({ sum: { requests: 1, errors: status === "success" ? 0 : 1 }, dimensions: { datetime: new Date(Date.now() - minutesAgo * 60_000).toISOString(), status } });
  w.cf.runs = [];
  w.cf.invocations = Array.from({ length: 12 }, (_, i) => inv(i + 1));
  r = await attempt(() => mod.lastRuns());
  check("passages planifies vides mais invocations recentes : elle tourne, jamais « silent »", r.result?.state === "running" && r.result?.basis === "invocations" && r.result?.runs?.[0]?.ok === true && /invoked/.test(r.result?.note ?? ""), JSON.stringify(r.result));
  check("... la question posee porte les deux jeux, sur CE worker", (() => { const q = JSON.parse(w.cf.requests.filter((x) => x.where.endsWith("/graphql")).at(-1).body); return /workersInvocationsScheduled/.test(q.query) && /workersInvocationsAdaptive\(limit: 50, filter: \{scriptName: \$scriptName, datetime_geq: \$since\}, orderBy: \[datetime_DESC\]\)/.test(q.query) && q.variables.scriptName === "hypervibe-jobs"; })());
  w.cf.invocations = [inv(1), inv(1.2), inv(2)];
  r = await attempt(() => mod.lastRuns());
  check("... trois appels au plan de controle dans la demi-heure ne font pas une horloge vivante : silencieuse (decision du 18/11)", r.result?.state === "silent", JSON.stringify(r.result));
  w.cf.invocations = [inv(50)];
  r = await attempt(() => mod.lastRuns());
  check("... des invocations vieilles de cinquante minutes ne la font pas tourner : silencieuse, avec la date de la derniere", r.result?.state === "silent" && typeof r.result?.lastInvocationAt === "string", JSON.stringify(r.result));
  w.cf.runs = [{ datetime: new Date(Date.now() - 60_000).toISOString(), cron: "* * * * *", status: "success" }];
  w.cf.invocations = [inv(1)];
  check("... des passages planifies recents parlent les premiers", (await mod.lastRuns()).basis === "scheduled");
  w.cf.runs = [{ datetime: new Date(Date.now() - 3 * 3600_000).toISOString(), cron: "* * * * *", status: "success" }];
  w.cf.invocations = [];
  {
    // logs : lire ce qui peut l'etre, dire clairement pourquoi le reste ne l'est pas.
    w.cf.runs = [{ datetime: new Date(Date.now() - 60_000).toISOString(), cron: "0 3 1,15 * *", status: "success" }, { datetime: new Date(Date.now() - 120_000).toISOString(), cron: "* * * * *", status: "scriptThrewException" }];
    const l = await mod.logs({ job: { project: "vitrine", task: "db-backup" } });
    check("logs lit l'issue des passages, et dit pourquoi la sortie des taches ne se relit pas", l.readable === "outcomes" && l.lines.length === 2 && /\(0 3 1,15 \* \*\): ended well$/.test(l.lines[0]) && /did not end well$/.test(l.lines[1]) && /keeps no copy of what the tasks printed/.test(l.why) && /vitrine\/db-backup included/.test(l.why) && /SETUP\.md#logs$/.test(l.procedure), JSON.stringify(l));
    w.cf.graphqlError = "unknown field";
    const u = await mod.logs();
    w.cf.graphqlError = null;
    check("... et une lecture ratee le dit, sans rendre une liste vide muette", u.readable === false && u.lines.length === 0 && /could not be read either \(.*unknown field/.test(u.why), JSON.stringify(u));
    w.cf.runs = [{ datetime: new Date(Date.now() - 3 * 3600_000).toISOString(), cron: "* * * * *", status: "success" }];
  }
  w.cf.graphqlError = "unknown field";
  check("une lecture en erreur : inconnu, jamais silencieuse ni en marche", (await mod.lastRuns()).state === "unknown");
  w.cf.graphqlError = null;

  r = await attempt(() => mod.register(route("vitrine", "digest")));
  check("sur une horloge sans canal d'alerte, l'inscription le dit : ses echecs n'iraient a personne (regle 9)", r.result?.registered === true && r.result?.alert === "missing", JSON.stringify(r.result));
  {
    // A job whose key the clock does not hold runs and fails: the list names the key.
    const lacking = await mod.jobs({ project: "vitrine" });
    check("la liste nomme la cle qui manque a un job sur l'horloge", lacking.length === 1 && (lacking[0].missingSecrets ?? []).join() === "CRON_SECRET_VITRINE", JSON.stringify(lacking));
    await mod.putSecret("CRON_SECRET_VITRINE", "valeur-du-secret-de-recette");
    check("... et ne dit plus rien une fois la cle posee", (await mod.jobs({ project: "vitrine" }))[0].missingSecrets === undefined);
  }
  r = await attempt(() => mod.trigger({ project: "vitrine", task: "digest" }));
  const admin = w.vault.fields.get("admin_token");
  check("un lancement a la main passe par l'adresse lue chez Cloudflare et la cle du coffre (regle 11)", r.result?.started === true && w.cf.triggers.at(-1) === "/trigger?name=vitrine-digest", JSON.stringify(r.result ?? r.error?.message));
  w.cf.secrets.set("ADMIN_TOKEN", "une-autre-cle-de-recette");
  r = await attempt(() => mod.trigger({ project: "vitrine", task: "digest" }));
  check("une cle qui ne correspond plus est dite, avec la marche a suivre", r.error?.code === EXIT.ERROR && /SETUP\.md#trigger/.test(r.error?.procedure ?? ""));
  w.cf.secrets.set("ADMIN_TOKEN", admin);
  w.vault.fields.delete("admin_token");
  r = await attempt(() => mod.trigger({ project: "vitrine", task: "digest" }));
  check("sans la cle ici : non pris en charge, avec la marche a suivre, sans rien appeler", r.error?.code === EXIT.UNSUPPORTED && /SETUP\.md#trigger/.test(r.error?.procedure ?? ""));
  w.vault.fields.set("admin_token", admin);
  await mod.register({ project: "vitrine", task: "rappel-base", kind: "expiry", schedule: "0 7 * * *", expiresAt: "2027-09-18T10:00:00Z", what: "db-connection" });
  r = await attempt(() => mod.trigger({ project: "vitrine", task: "rappel-base" }));
  check("un rappel ne se lance pas a la main : 6, il part a son jour", r.error?.code === EXIT.UNSUPPORTED);
  r = await attempt(() => mod.slots());
  check("les declencheurs du compte sont comptes chez Cloudflare", r.result?.used === 3 && r.result?.left === 2);
  check("... avec qui les tient, pour que la personne sache lequel liberer", (r.result?.holders ?? []).reduce((n, h) => n + h.triggers, 0) === 3 && (r.result?.holders ?? []).some((h) => h.name === "hypervibe-jobs" && h.triggers === 1), JSON.stringify(r.result));
  w.cf.unknown = true;
  r = await attempt(() => mod.slots());
  w.cf.unknown = false;
  check("un compte illisible : ce qu'il reste est inconnu, ni zero ni tout (regle 4)", r.result?.left === null && r.result?.used === null && (r.result?.holders ?? []).length === 0, JSON.stringify(r.result ?? r.error?.message));

  // The clock's own consumption, for the quota report.
  w.cf.requestsToday = { requests: 1234, errors: 2 };
  r = await attempt(() => mod.quotas({ now: new Date() }));
  const metric = (name) => (r.result?.metrics ?? []).find((m) => m.name.startsWith(name));
  check("la consommation de l'horloge : les requetes du jour contre le plafond du plan, et les declencheurs du compte", r.result?.available === true && metric("Requ")?.used === 1234 && metric("Requ")?.limit === 100000 && metric("Erreurs")?.used === 2 && metric("D")?.used === 3 && metric("D")?.limit === 5, JSON.stringify(r.result));
  w.cf.requestsToday = null;
  r = await attempt(() => mod.quotas({}));
  check("aucune requete aujourd'hui se lit zero, apres une lecture reussie", r.result?.available === true && (r.result?.metrics ?? []).find((m) => m.name.startsWith("Requ"))?.used === 0);
  w.cf.graphqlError = "analytics indisponibles";
  r = await attempt(() => mod.quotas({}));
  w.cf.graphqlError = null;
  check("des statistiques illisibles sont dites, jamais montrees a zero (regle 4)", r.result?.available === false && !(r.result?.metrics ?? []).some((m) => m.name.startsWith("Requ")) && /pas pu/.test(r.result?.note ?? ""), JSON.stringify(r.result));
  {
    const report = readFileSync(join(ROOT, "scripts", "quotas-fetch.mjs"), "utf8");
    check("le rapport des quotas lit l'horloge par sa facade, sa cle lue avec les autres, sans nommer son fournisseur", /openClock\(\{ projectDir: process\.cwd\(\), eager: true \}\)/.test(report) && /st\.module\.quotas\(\{ now: NOW \}\)/.test(report) && !/cloudflare|wrangler|workers\.dev|workersInvocations/i.test(report));
  }
}

// ── What the clock says of itself ─────────────────────────────────────────
console.log("\n── Ce que l'horloge dit d'elle-meme ──");
{
  const w = world({ credential: () => {
    throw Object.assign(new Error("Le jeton n'est pas dans le coffre."), { code: EXIT.NOT_CONFIGURED });
  } });
  let r = await attempt(() => mod.status());
  check("sans cle : pas connectee, et pourquoi, avec la section de la fiche qui dit quoi faire", r.result?.connected === false && r.result?.reason === "no-key" && /SETUP\.md#key$/.test(r.result?.procedure ?? ""));
  reconfigure(w);
  w.cf.unknown = true;
  r = await attempt(() => mod.status());
  check("un compte illisible : etat inconnu, jamais absent (regle 4)", r.result?.state === "unknown" && r.result?.reason === "unreachable", JSON.stringify(r.result));
  check("... et aucune fiche a lire : une lecture ratee se retente", r.result?.procedure === undefined);
  w.cf.unknown = false;
  r = await attempt(() => mod.status());
  check("pas encore d'horloge : absente, apres une lecture reussie", r.result?.state === "absent" && r.result?.reason === "absent");
  check("... sur un compte qui a son adresse workers.dev : aucune fiche a lire", r.result?.procedure === undefined, JSON.stringify(r.result));
  // A new account (06/10/2026): no workers.dev address until its Workers page is opened once.
  w.cf.subdomain = null;
  r = await attempt(() => mod.status());
  w.cf.subdomain = "exemple";
  check("un compte qui n'a jamais ouvert sa page Workers, sans adresse workers.dev : l'horloge a creer renvoie a la section qui dit comment l'obtenir", r.result?.state === "absent" && /SETUP\.md#workers-dev$/.test(r.result?.procedure ?? ""), JSON.stringify(r.result));
  w.cf.failing.set("subdomain", 500);
  r = await attempt(() => mod.status());
  w.cf.failing.clear();
  check("... mais une adresse qui n'a pas pu etre lue n'est pas une absence : rien a ouvrir (regle 4)", r.result?.state === "absent" && r.result?.procedure === undefined, JSON.stringify(r.result));
  {
    const sheet = readFileSync(join(ROOT, "scripts", "clock", "providers", "cloudflare-worker", "SETUP.md"), "utf8");
    check("... et cette section existe, avec la page a ouvrir une fois et le script qui l'ouvre", sheet.includes("{#workers-dev}") && sheet.includes("https://dash.cloudflare.com/<account>/workers-and-pages") && sheet.includes("scripts/open-url.mjs"));
  }
  await mod.setup({});
  r = await attempt(() => mod.status());
  check("une horloge a jour sans canal d'alerte le dit", r.result?.state === "deployed" && r.result?.upToDate === true && r.result?.alert === "missing", JSON.stringify(r.result));
  {
    // What this machine can say for free, without the provider nor the key (a dependency check's line).
    const asked = w.cf.requests.length;
    mod.configure({ credential: () => { throw new Error("la cle ne doit pas etre lue"); }, keep: w.vault.keep, credentialOf, options: w.opts, fetchImpl: w.cf.fetch, projectDir: ROOT });
    const here = await mod.local();
    check("ce que la machine tient de l'horloge se dit sans cle ni reseau", here.heldHere === true && here.behind === false && w.cf.requests.length === asked, JSON.stringify(here));
    reconfigure(w);
  }
  asOlderCode(w, "// plus ancien\n");
  r = await attempt(() => mod.status());
  check("un code en retard : en retard, avec la raison, lue dans ce que l'horloge dit de son code", r.result?.reason === "behind" && r.result?.upToDate === false && (r.result?.behind ?? []).some((x) => /version/.test(x)), JSON.stringify(r.result));
  check("... et la machine le sait sans rien demander au fournisseur", (await mod.local()).behind === true);
  await mod.register(route("vitrine", "digest"));
  w.cf.hash = null;
  const old = await mod.jobs();
  check("une horloge deployee avant son empreinte : rien de confirme, et la raison est dite", old.length === 1 && old[0].confirmed === false && /before it carried/.test(old[0].why ?? ""), JSON.stringify(old));

  const several = world({ cf: fakeCloudflare({ accounts: [{ id: ACC, name: "Un" }, { id: "fedcba9876543210fedcba9876543210", name: "Deux" }] }) });
  r = await attempt(() => mod.setup({}));
  check("un jeton qui voit plusieurs comptes : on choisit, on ne devine pas (regle 5)", r.error?.code === EXIT.NOT_CONFIGURED && r.error?.reason === "no-account" && /Deux/.test(r.error?.message ?? "") && !existsSync(several.dir));
  r = await attempt(() => mod.status());
  check("... et l'etat de l'horloge renvoie a la section qui dit comment le choisir", r.result?.reason === "no-account" && /SETUP\.md#account$/.test(r.result?.procedure ?? ""), JSON.stringify(r.result));
  const named = world({ cf: several.cf, options: { accountId: ACC } });
  r = await attempt(() => mod.setup({}));
  check("le compte inscrit au manifeste de la pile est celui de l'horloge", r.result?.state === "created" && several.cf.deployed === true);
  // A project that names ANOTHER account than the one this machine's clock folder belongs to:
  // the API would be asked about one account while the deployment goes to the other.
  const registryBefore = fileOf(named.dir, "jobs.js");
  reconfigure(named, { accountId: "fedcba9876543210fedcba9876543210" });
  r = await attempt(() => mod.register(route("vitrine", "digest")));
  check("un projet qui nomme un autre compte que celui du dossier de l'horloge : refuse, rien ne bouge", r.error?.code === EXIT.NOT_CONFIGURED && r.error?.reason === "no-account" && fileOf(named.dir, "jobs.js") === registryBefore, r.error?.message);
}

// A clock made on an account that had no workers.dev address yet: without its control plane,
// until the address exists (06/10/2026).
{
  const cf = fakeCloudflare({ subdomain: null });
  const w = world({ cf });
  await mod.setup({});
  check("une horloge creee sur un compte sans adresse workers.dev : sans plan de controle", /^workers_dev = false$/m.test(fileOf(w.dir, "wrangler.toml") ?? ""));
  let r = await attempt(() => mod.status());
  check("... et son etat renvoie a la section qui dit comment obtenir l'adresse", r.result?.state === "deployed" && /SETUP\.md#workers-dev$/.test(r.result?.procedure ?? ""), JSON.stringify(r.result));
  cf.subdomain = "exemple";
  r = await attempt(() => mod.status());
  check("... l'adresse en place, plus de fiche : l'horloge est dite en retard, son plan de controle a rallumer", r.result?.procedure === undefined && r.result?.reason === "behind" && (r.result?.behind ?? []).some((x) => /control plane/.test(x)), JSON.stringify(r.result));
  const deploys = cf.deploys.length;
  r = await attempt(() => mod.setup({}));
  check("... et la mise en place le rallume, en un seul deploiement", /^workers_dev = true$/m.test(fileOf(w.dir, "wrangler.toml") ?? "") && (r.result?.reasons ?? []).some((x) => /switched on/.test(x)) && cf.deploys.length === deploys + 1, JSON.stringify(r.result));
}

// ── The clocks of an earlier version, keys put again, what an update fixes ─
console.log("\n── Les horloges d'avant, les cles remises, ce que corrige une mise a niveau ──");
{
  const w = world();
  await mod.setup({});
  const legacyRoot = mkdtempSync(join(tmpdir(), "hv-anciennes-"));
  dirs.push(join(legacyRoot, "x"));
  const legacyDirs = { backups: join(legacyRoot, "sauvegardes"), watch: join(legacyRoot, "veille"), routes: join(legacyRoot, "routes") };
  let r = await attempt(() => { reconfigure(w, { legacyDirs }); return mod.migrate({}); });
  check("sans horloge d'avant : rien a reprendre, rien ne bouge", r.result?.nothing === true && (r.result?.skipped ?? []).length === 3);

  const put = (d, text) => {
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "wrangler.toml"), text);
  };
  put(legacyDirs.backups, `name = "db-backup"\n[triggers]\ncrons = ["0 3 1,15 * *"]\n[vars]\nBACKUP_TARGETS = '[{"name":"ancienne","projectId":"p-ancien"}]'\n`);
  put(legacyDirs.watch, `name = "quota-monitor"\n[triggers]\ncrons = ["0 6 * * *"]\n[vars]\nCLOUDFLARE_ACCOUNT_ID = "${ACC}"\nALERT_RECIPIENT = "moi@exemple.fr"\nBREVO_SENDER_EMAIL = "veille@exemple.fr"\nR2_THRESHOLD_GB = "8"\n`);
  put(legacyDirs.routes, `name = "cron-dispatcher"\n[vars]\nTASKS = '[{"name":"vitrine-digest","project":"vitrine","cron":"0 8 * * *","url":"https://vitrine.example/api/cron/digest","secretName":"CRON_SECRET_VITRINE"}]'\n`);
  const before = JSON.stringify(registryOf(w.dir));
  const deploys = w.cf.deploys.length;
  r = await attempt(() => mod.migrate({ dryRun: true }));
  check("a blanc : dit ce qu'il reprendrait, ne touche a rien", r.result?.dryRun === true && r.result?.migrated?.length === 3 && JSON.stringify(registryOf(w.dir)) === before && w.cf.deploys.length === deploys, JSON.stringify(r.result));
  {
    // Building the plan reads no key and no secret: only the old folders and the registry.
    const asked = w.cf.requests.length;
    const readBefore = READ_OTHERS.length;
    mod.configure({ credential: () => { throw new Error("la cle ne doit pas etre lue"); }, keep: w.vault.keep, credentialOf, options: { ...w.opts, legacyDirs }, fetchImpl: w.cf.fetch, projectDir: ROOT });
    r = await attempt(() => mod.migrate({ dryRun: true }));
    check("... sans lire ni la cle de l'horloge ni aucun secret, et sans rien demander au fournisseur", r.result?.dryRun === true && w.cf.requests.length === asked && READ_OTHERS.length === readBefore, JSON.stringify(r.result ?? r.error?.message));
    reconfigure(w, { legacyDirs });
  }
  {
    // Someone coming from before 2.5: the old workers are there, the shared clock is not yet.
    const none = world({ options: { legacyDirs } });
    const asked = none.cf.requests.length;
    r = await attempt(() => mod.migrate({ dryRun: true }));
    check("a blanc sur une machine sans horloge : dit ce qu'il reprendrait, et que l'horloge se met en place d'abord, sans rien demander au fournisseur", r.result?.dryRun === true && r.result?.needsSetup === true && r.result?.migrated?.length === 3 && /SETUP\.md#setup$/.test(r.result?.procedure ?? "") && !existsSync(none.dir) && none.cf.requests.length === asked, JSON.stringify(r.result ?? r.error?.message));
    r = await attempt(() => mod.migrate({}));
    check("... et pour de vrai, sans horloge : 7, rien n'est cree", r.error?.code === EXIT.NOT_CONFIGURED && !existsSync(none.dir) && none.cf.deploys.length === 0, r.error?.message);
    reconfigure(w, { legacyDirs });
  }
  r = await attempt(() => mod.migrate({}));
  const reg = registryOf(w.dir);
  check("les sauvegardes, la veille et les routes d'avant rejoignent le registre, relu chez Cloudflare", r.result?.confirmed === true && reg.jobs.some((j) => j.kind === "snapshot" && j.targets?.some((t) => t.name === "ancienne" && t.projectId === "p-ancien")) && reg.jobs.some((j) => j.kind === "quota") && reg.jobs.some((j) => j.kind === "ping" && j.name === "vitrine-digest"), JSON.stringify(r.result));
  check("l'adresse de l'ancienne veille devient le canal d'alerte de l'horloge (regle 9)", reg.alert?.recipient === "moi@exemple.fr" && reg.alert?.senderEmail === "veille@exemple.fr");
  check("la cle d'une route ne se relit nulle part : elle est nommee, a poser depuis le projet", (r.result?.routeSecrets ?? []).includes("CRON_SECRET_VITRINE"));
  check("les anciennes horloges sont listees a retirer, jamais retirees ici", r.result?.retire?.length === 3 && existsSync(join(legacyDirs.backups, "wrangler.toml")) && /BACKUP_TARGETS/.test(fileOf(legacyDirs.backups, "wrangler.toml") ?? ""));
  const deploysAfter = w.cf.deploys.length;
  r = await attempt(() => mod.migrate({}));
  const again = registryOf(w.dir);
  check("reprendre deux fois ne double rien : un seul job de sauvegarde, une seule cible", again.jobs.filter((j) => j.kind === "snapshot").length === 1 && again.jobs.find((j) => j.kind === "snapshot").targets.filter((t) => t.name === "ancienne").length === 1);
  check("... et le dit : rien n'a rejoint l'horloge, rien n'est redeploye, il ne reste qu'a retirer les anciennes", r.result?.unchanged === true && r.result?.confirmed === true && w.cf.deploys.length === deploysAfter && r.result?.retire?.length === 3 && r.result?.migrated?.every((x) => x.detail.joined === 0), JSON.stringify(r.result));
  {
    // The same old folders on another machine of the account, which has no folder of the shared
    // clock: the adoption takes the clock over on its way, and finds everything already there.
    const second = world({ cf: w.cf, vault: w.vault, options: { legacyDirs } });
    r = await attempt(() => mod.migrate({}));
    check("depuis un autre poste du compte, sans dossier : la reprise des anciennes reprend d'abord l'horloge, sans rien deployer ni rien doubler", r.result?.unchanged === true && r.result?.confirmed === true && w.cf.deploys.length === deploysAfter && readFileSync(join(second.dir, "jobs.js")).equals(w.cf.registryFile), JSON.stringify(r.result ?? r.error?.message));
    reconfigure(w, { legacyDirs });
  }

  // The old folders stay until the person retires them, so the adoption runs again (/start-hypervibe-code
  // proposes it at each launch): what the person changed through the harness in the meantime
  // must survive it.
  await mod.register({ project: "vitrine", task: "digest", kind: "route", schedule: "30 9 * * 1", url: "https://vitrine.example/api/cron/digest" });
  await mod.pause({ project: null, task: "quotas" });
  await mod.setup({ alert: { recipient: "aujourdhui@exemple.fr" } });
  const mine = JSON.stringify(registryOf(w.dir));
  r = await attempt(() => mod.migrate({ dryRun: true }));
  check("a blanc, apres une premiere reprise : dit que rien ne changerait, et ce qu'il reste a retirer", r.result?.unchanged === true && r.result?.retire?.length === 3 && /SETUP\.md#legacy$/.test(r.result?.procedure ?? ""), JSON.stringify(r.result));
  r = await attempt(() => mod.migrate({}));
  const kept = registryOf(w.dir);
  check("une tache dont la personne a change l'horaire depuis n'est pas remise a l'ancien par une nouvelle reprise", kept.jobs.find((j) => j.kind === "ping" && j.name === "vitrine-digest")?.cron === "30 9 * * 1" && kept.jobs.filter((j) => j.kind === "ping").length === 1, JSON.stringify(kept.jobs.filter((j) => j.kind === "ping")));
  check("la veille mise en pause depuis le reste, et le canal d'alerte change depuis aussi", kept.jobs.find((j) => j.kind === "quota")?.enabled === false && kept.alert?.recipient === "aujourdhui@exemple.fr" && JSON.stringify(kept) === mine, JSON.stringify(kept));
  await mod.resume({ project: null, task: "quotas" });

  // An old worker's folder still there with nothing left to adopt: said, with the same sheet.
  writeFileSync(join(legacyDirs.backups, "wrangler.toml"), `name = "db-backup"\n[triggers]\ncrons = ["0 3 1,15 * *"]\n[vars]\nBACKUP_TARGETS = '[]'\n`);
  r = await attempt(() => mod.migrate({ dryRun: true }));
  check("un ancien worker reste la sans rien a reprendre : il est nomme, a retirer", (r.result?.empty ?? []).some((e) => e.legacy === "backups" && e.dir === legacyDirs.backups) && /SETUP\.md#legacy$/.test(r.result?.procedure ?? ""), JSON.stringify(r.result));
  {
    const lone = world();
    await mod.setup({});
    reconfigure(lone, { legacyDirs: { backups: legacyDirs.backups, watch: join(legacyRoot, "absent-a"), routes: join(legacyRoot, "absent-b") } });
    r = await attempt(() => mod.migrate({ dryRun: true }));
    check("... meme quand il est le seul : rien a reprendre, mais un ancien worker a retirer", r.result?.nothing === true && r.result?.empty?.length === 1 && /SETUP\.md#legacy$/.test(r.result?.procedure ?? ""), JSON.stringify(r.result));
    reconfigure(w, { legacyDirs });
  }
  put(legacyDirs.backups, `name = "db-backup"\n[triggers]\ncrons = ["0 3 1,15 * *"]\n[vars]\nBACKUP_TARGETS = '[{"name":"ancienne","projectId":"p-ancien"}]'\n`);

  // A route of the old dispatcher that did not carry its project: the project its secret names,
  // never an invented one.
  {
    const { readLegacy } = await load("scripts", "clock", "providers", "cloudflare-worker", "legacy.mjs");
    const lost = join(legacyRoot, "routes-sans-projet");
    put(lost, `name = "cron-dispatcher"\n[vars]\nTASKS = '[{"name":"mon-app-digest","cron":"0 8 * * *","url":"https://mon-app.example/api/cron/digest","secretName":"CRON_SECRET_MON_APP"},{"name":"perdue","cron":"0 9 * * *","url":"https://x.example/api/cron/perdue","secretName":"AUTRE_SECRET"}]'\n`);
    const tasks = readLegacy({ backups: join(legacyRoot, "absent-a"), watch: join(legacyRoot, "absent-b"), routes: lost }).found[0]?.tasks ?? [];
    check("une ancienne tache sans projet prend celui que nomme son secret, jamais un projet invente", tasks.find((t) => t.name === "mon-app-digest")?.project === "mon-app" && tasks.find((t) => t.name === "perdue")?.project === null, JSON.stringify(tasks));
  }

  // Keys put again after a renewal (defect 2).
  const db = (await jobModules.shippedJobModules()).find((m) => m.capability === "db");
  if (db) {
    const [name] = Object.entries(db.declaration.secrets).find(([, s]) => s.required);
    w.cf.secrets.set(name, "valeur-perimee-de-recette");
    r = await attempt(() => mod.refreshSecrets());
    check("une cle renouvelee au coffre rejoint l'horloge, meme deja posee", (r.result?.put ?? []).includes(name) && w.cf.secrets.get(name) !== "valeur-perimee-de-recette", JSON.stringify(r.result));
    reconfigure(w, { legacyDirs });
    mod.configure({ credential: () => TOKEN, keep: w.vault.keep, credentialOf: () => () => { throw Object.assign(new Error("ferme"), { code: EXIT.LOCKED }); }, options: { ...w.opts, legacyDirs }, fetchImpl: w.cf.fetch, projectDir: ROOT });
    r = await attempt(() => mod.refreshSecrets());
    check("un coffre ferme est dit, cle par cle, rien n'est remplace par du vide", (r.result?.missing ?? []).some((m) => m.includes("vault closed")) && w.cf.secrets.get(name) !== undefined && w.cf.secrets.get(name) !== "");
    reconfigure(w);
  }

  asOlderCode(w, "export function jobContext(env) { return { secrets: env, fetch }; }\n");
  r = await attempt(() => mod.update({ dryRun: true }));
  check("la mise a niveau dit en clair ce qu'elle corrige", r.result?.behind === true && (r.result?.fixes ?? []).some((f) => f.id === "every-secret-to-every-job"), JSON.stringify(r.result));

  // The defects of past versions of the clock's code, recognised by their source.
  const { knownBugsIn } = await load("scripts", "clock", "providers", "cloudflare-worker", "known-bugs.mjs");
  const ids = (src) => knownBugsIn(src).map((b) => b.id).join();
  const current = readFileSync(join(ROOT, "scripts", "clock", "runtime", "worker.js"), "utf8");
  check("le code d'aujourd'hui ne porte aucun des defauts connus", ids(current) === "");
  check("l'alerte de stockage qui ne voyait que le plus gros bucket est reconnue par son nom", ids("r2StorageAdaptiveGroups(\n limit: 1,\n filter: {}") === "r2-storage-single-bucket");
  check("le trafic sortant additionne sur tout le compte est reconnu par son nom", ids("if (egress > X_FREE.egressGB) alert();") === "db-egress-summed-across-projects");
  check("la sauvegarde en echec jamais envoyee par email est reconnue par son nom", ids("const cfg = job.config || {};\n  if (!resolveEmailProvider(env, cfg) || !cfg.senderEmail) return;") === "snapshot-failure-never-mailed");
  check("la sauvegarde qui ne demarrait pas, passee sans email, est reconnue par son nom", ids('console.error(`[${job.name}] ${missing.join(", ")} secret missing - skipping ${t.name}.`);\n      skipped += 1;\n      continue;') === "backup-not-started-never-mailed");
  check("une difference sans defaut connu ne nomme rien, mais reste un retard", ids("// un code un peu different\n") === "" && (await mod.update({ dryRun: true })).behind === true);
  const usageOfOld = "async function checkBaseUsage(env, cfg) {\n  const { projects } = await call(\"GET\", `/projects?limit=400${scope}`);\n}";
  check("la veille qui ne savait pas quelle partie du compte lire est reconnue par sa forme", ids(usageOfOld) === "quota-watch-org-required");
  check("... et pas celle qui traduit deja le refus (3.4.8)", ids(`${usageOfOld}\n// "org_id is required"`) === "");

  // A job file of a module behind the harness is a clock behind, although worker.js is the harness's.
  const u = world();
  await mod.setup({});
  const { readdirSync } = await import("node:fs");
  const modulesDir = join(u.dir, "modules");
  if (existsSync(modulesDir) && readdirSync(modulesDir).length) {
    const folder = join(modulesDir, readdirSync(modulesDir)[0]);
    const file = join(folder, readdirSync(folder)[0]);
    const good = readFileSync(file, "utf8");
    // On a clock of an earlier version, the comparison is made in the folder that deployed it.
    asEarlierVersion(u);
    writeFileSync(file, "// une vieille version du job\n");
    r = await attempt(() => mod.update({ dryRun: true }));
    check("un fichier de job d'un module en retard : l'horloge est en retard, a blanc rien ne change", r.result?.behind === true && r.result?.reasons?.some((x) => /is behind the plugin/.test(x)) && readFileSync(file, "utf8") === "// une vieille version du job\n", JSON.stringify(r.result));
    r = await attempt(() => mod.update({}));
    check("la mise a niveau remet le fichier du module, et le passage suivant ne trouve plus rien", r.result?.updated === true && readFileSync(file, "utf8") === good && (await mod.update({ dryRun: true })).behind === false);
    // On a clock that says what code it runs, a module's job file counts in that fingerprint.
    writeFileSync(file, "// une vieille version du job\n");
    Object.assign(u.cf, { code: codeVersion.folderCodeFingerprint(u.dir), codeVersion: HARNESS.version - 1 });
    r = await attempt(() => mod.status());
    check("sur une horloge qui dit son code, le fichier de job d'un module compte dans son empreinte : en retard", r.result?.reason === "behind" && r.result?.upToDate === false, JSON.stringify(r.result));
    r = await attempt(() => mod.update({}));
    check("... et la mise a niveau le remet", r.result?.updated === true && readFileSync(file, "utf8") === good && u.cf.code === HARNESS.sha256);
  }

  // Adopting the old backup worker into a registry that already backs databases up: the job
  // there keeps its name and its cadence, the other jobs are left alone.
  const m = world();
  await mod.setup({});
  await mod.register(route("boutique", "digest"));
  const mreg = registryOf(m.dir);
  mreg.jobs.push({ kind: "snapshot", name: "un-nom-d-avant", cron: "0 4 2,16 * *", targets: [{ name: "connue", projectId: "p-connu" }] });
  asEarlierVersion(m, { registry: mreg });
  const oldBackups = join(legacyRoot, "sauvegardes-2");
  mkdirSync(oldBackups, { recursive: true });
  writeFileSync(join(oldBackups, "wrangler.toml"), `name = "db-backup"\n[triggers]\ncrons = ["0 3 1,15 * *"]\n[vars]\nBACKUP_TARGETS = '[{"name":"connue","projectId":"p-connu"},{"name":"nouvelle","projectId":"p-nouveau"}]'\n`);
  reconfigure(m, { legacyDirs: { backups: oldBackups, watch: join(legacyRoot, "absent-1"), routes: join(legacyRoot, "absent-2") } });
  r = await attempt(() => mod.migrate({}));
  const after = registryOf(m.dir);
  const snaps = after.jobs.filter((j) => j.kind === "snapshot");
  check("reprise dans un registre qui sauvegarde deja : UN job, son nom et sa cadence gardes, la cible inconnue le rejoint", snaps.length === 1 && snaps[0].name === "un-nom-d-avant" && snaps[0].cron === "0 4 2,16 * *" && snaps[0].targets.map((t) => t.name).join() === "connue,nouvelle", JSON.stringify(snaps));
  check("les autres jobs ne bougent pas", JSON.stringify(after.jobs.find((j) => j.kind === "ping")) === JSON.stringify(mreg.jobs.find((j) => j.kind === "ping")));
  const fresh = world();
  await mod.setup({});
  writeFileSync(join(oldBackups, "wrangler.toml"), `name = "db-backup"\n[triggers]\ncrons = ["30 2 5 * *"]\n[vars]\nBACKUP_TARGETS = '[{"name":"seule","projectId":"p-seul"}]'\n`);
  reconfigure(fresh, { legacyDirs: { backups: oldBackups, watch: join(legacyRoot, "absent-1"), routes: join(legacyRoot, "absent-2") } });
  await mod.migrate({});
  const created = registryOf(fresh.dir).jobs.find((j) => j.kind === "snapshot");
  check("dans un registre neuf : le job est cree sous le nom d'aujourd'hui, avec la cadence de l'ancien worker", created?.name === "db-backups" && created?.cron === "30 2 5 * *" && created?.targets?.[0]?.projectId === "p-seul");
}

// ── A project's scheduled route, in one command ───────────────────────────
// The person's harness: the route's file is created in the project, and the project's secret is
// read in its .env. (An organisation's administrator registers a route with register-route.mjs,
// in the section after this one: each harness runs the one it ships.)
if (existsSync(join(ROOT, "scripts", "clock", "schedule-route.mjs"))) {
  console.log("\n── La route planifiee d'un projet, en une commande ──");
  const route1 = await load("scripts", "clock", "schedule-route.mjs");
  const w = world();
  const web = mkdtempSync(join(tmpdir(), "hv-projet-"));
  dirs.push(join(web, "x"));
  const SITE_SECRET = "valeur-du-secret-du-site-de-recette";
  const inject = (over = {}) => ({
    clock: { module: mod, credential: () => TOKEN, keep: w.vault.keep, credentialOf, fetchImpl: w.cf.fetch, options: w.opts },
    address: async () => "https://vitrine.example/",
    checkAddress: async () => ({ checked: true, owned: true, kind: "production" }),
    ...over,
  });
  const args = (task, extra = []) => ["--web-dir", web, "--project", "vitrine", "--task", task, "--schedule", "0 8 * * *", ...extra];
  const routeFile = (task) => join(web, "src", "app", "api", "cron", task, "route.ts");

  writeFileSync(join(web, ".env"), `CRON_SECRET="${SITE_SECRET}"\n`);
  let r = await route1.runCli(args("digest"), inject());
  said(r.out);
  check("sans horloge mise en place : 7, avec la marche a suivre, rien n'est cree dans le projet", r.code === EXIT.NOT_CONFIGURED && /SETUP\.md#setup/.test(r.out.procedure ?? "") && !existsSync(routeFile("digest")), JSON.stringify(r.out));

  await mod.setup({});
  writeFileSync(join(web, ".env"), "AUTRE=1\n");
  r = await route1.runCli(args("digest"), inject());
  said(r.out);
  check("sans le secret du site dans le .env du projet : 4, rien n'est cree ni inscrit", r.code === EXIT.NOT_FOUND && r.out.reason === "no-site-secret" && !existsSync(routeFile("digest")) && !registryOf(w.dir).jobs.length);
  writeFileSync(join(web, ".env"), `CRON_SECRET="${SITE_SECRET}"\n`);

  const deploys = w.cf.deploys.length;
  r = await route1.runCli(args("digest", ["--dry-run"]), inject());
  said(r.out);
  check("a blanc : l'adresse lue chez l'hebergeur, ce qui serait cree, et rien ne bouge", r.code === 0 && r.out.dryRun === true && r.out.url === "https://vitrine.example/api/cron/digest" && r.out.route?.wouldCreate === true && !existsSync(routeFile("digest")) && !w.cf.secrets.has("CRON_SECRET_VITRINE") && w.cf.deploys.length === deploys, JSON.stringify(r.out));
  check("... et dit deja, avant que la tache existe, que ses echecs n'auraient pas d'adresse ou aller (regle 9)", r.out.alert === "missing", JSON.stringify(r.out));
  check("... et que la route a creer devra etre commitee, poussee avec accord et deployee avant que la tache marche", r.out.publish?.needed === true && /answers 404/.test(r.out.publish.why ?? "") && r.out.publish.steps.some((x) => /explicit agreement/.test(x)), JSON.stringify(r.out.publish));

  r = await route1.runCli(args("digest"), inject());
  said(r.out);
  check("pour de vrai : la route est creee dans le projet, avec le nom de la tache", r.code === 0 && r.out.route?.created === true && /\[CRON:digest\]/.test(fileOf(web, join("src", "app", "api", "cron", "digest", "route.ts")) ?? "") && !/\{\{TASK_NAME\}\}/.test(fileOf(web, join("src", "app", "api", "cron", "digest", "route.ts")) ?? ""), JSON.stringify(r.out));
  check("le secret du site va sur l'horloge depuis le .env, sous le nom du projet, sans jamais ressortir", w.cf.secrets.get("CRON_SECRET_VITRINE") === SITE_SECRET && r.out.secret?.name === "CRON_SECRET_VITRINE" && r.out.secret?.put === true && !JSON.stringify(r.out).includes(SITE_SECRET));
  check("le job est inscrit, relu chez le fournisseur, et rien ne manque", r.out.registered === true && r.out.confirmed === true && (r.out.missingSecrets ?? []).length === 0 && registryOf(w.dir).jobs.some((j) => j.project === "vitrine" && j.task === "digest" && j.url === "https://vitrine.example/api/cron/digest"));
  // Bêta 3.5.0 (16/11/2026) : la tache appelait une route jamais publiee (404).
  {
    const probes = [];
    r = await route1.runCli(args("purge"), inject({ probe: async (u) => (probes.push(u), { live: false, status: 404 }) }));
    check("la route repond 404 apres l'inscription : dit en clair, la tache echouera tant qu'elle n'est pas publiee", r.code === 0 && r.out.registered === true && r.out.route?.live === false && r.out.route?.status === 404 && /answers 404/.test(r.out.warning ?? "") && /Every run of the task fails until the route is committed, pushed with the person's agreement, and deployed/.test(r.out.warning ?? "") && r.out.publish?.needed === true && r.out.publish.steps.some((x) => /explicit agreement/.test(x)) && r.out.publish.steps.some((x) => /401, never 404/.test(x)) && probes.join() === "https://vitrine.example/api/cron/purge", JSON.stringify(r.out));
    r = await route1.runCli(args("purge"), inject({ probe: async () => ({ live: true, status: 401 }) }));
    check("... une route en ligne (401 sans le secret) : rien a publier, aucun avertissement", r.code === 0 && r.out.route?.live === true && r.out.publish === undefined && r.out.warning === undefined, JSON.stringify(r.out));
    // Un depot : un fichier de route jamais commite est nomme.
    const git = (...a) => spawnSync("git", ["-C", web, ...a], { encoding: "utf8", windowsHide: true });
    if (git("init", "-q").status === 0) {
      git("-c", "user.email=r@e.fr", "-c", "user.name=R", "commit", "-q", "--allow-empty", "-m", "init");
      r = await route1.runCli(args("nettoyage"), inject({ probe: async () => ({ live: null, status: null }) }));
      check("... dans un depot, un fichier de route non commite : dit, et la publication commence par le commit", r.out.route?.committed === false && /the route file is not committed/.test(r.out.warning ?? "") && /^Commit the route file/.test(r.out.publish?.steps?.[0] ?? ""), JSON.stringify(r.out));
      rmSync(join(web, ".git"), { recursive: true, force: true });
    }
  }

  writeFileSync(routeFile("digest"), "// la logique ecrite par la personne\n");
  r = await route1.runCli(["--web-dir", web, "--project", "vitrine", "--task", "digest", "--schedule", "30 6 * * 1"], inject());
  said(r.out);
  check("relance avec un autre horaire : la route de la personne n'est jamais ecrasee, le job est remplace", r.code === 0 && r.out.route?.created === false && fileOf(web, join("src", "app", "api", "cron", "digest", "route.ts")) === "// la logique ecrite par la personne\n" && r.out.replaced === true && registryOf(w.dir).jobs.filter((j) => j.project === "vitrine" && j.task === "digest").length === 1 && r.out.secret?.replaced === true);

  const before = { deploys: w.cf.deploys.length, registry: fileOf(w.dir, "jobs.js") };
  r = await route1.runCli(args("ailleurs"), inject({ checkAddress: async () => ({ checked: true, owned: false }) }));
  said(r.out);
  check("une adresse qui n'est pas celle du site du projet : refusee avant tout, ni fichier ni secret ni inscription (regle 5)", r.code === EXIT.ERROR && r.out.reason === "not-the-site" && !existsSync(routeFile("ailleurs")) && fileOf(w.dir, "jobs.js") === before.registry && w.cf.deploys.length === before.deploys, JSON.stringify(r.out));
  r = await route1.runCli(["--web-dir", web, "--project", "vitrine", "--task", "hebdo", "--schedule", "0 8 * * MON"], inject());
  said(r.out);
  check("une planification que l'horloge ne sait pas lire : refusee avant tout, rien dans le projet", r.code === EXIT.ERROR && !existsSync(routeFile("hebdo")) && w.cf.deploys.length === before.deploys);
  r = await route1.runCli(args("mensuel"), inject({ address: async () => { throw Object.assign(new Error("aucun site"), { code: EXIT.NOT_CONFIGURED, reason: "no-address" }); } }));
  said(r.out);
  check("un site dont l'hebergeur ne donne pas l'adresse : dit, jamais devine (regle 5)", r.code === EXIT.NOT_CONFIGURED && !existsSync(routeFile("mensuel")));
  r = await route1.runCli(args("mensuel", ["--url", "https://www.vitrine.fr/api/cron/mensuel"]), inject({ address: async () => { throw new Error("ne doit pas etre lue"); } }));
  said(r.out);
  check("une adresse donnee (un domaine a soi) est prise telle quelle, et verifiee comme les autres", r.code === 0 && r.out.url === "https://www.vitrine.fr/api/cron/mensuel" && r.out.address?.owned === true && r.out.registered === true);
  r = await route1.runCli(args("mensuel", ["--url", "https://www.vitrine.fr/api/cron/autre"]), inject());
  check("une adresse qui n'est pas la route de la tache est refusee", r.code === EXIT.ERROR);
  {
    // The route alone: no clock is asked anything, no secret is read.
    const before = { requests: w.cf.requests.length, deploys: w.cf.deploys.length };
    r = await route1.runCli(["--web-dir", web, "--task", "seule", "--route-only", "--dry-run"], inject({ address: async () => { throw new Error("ne doit pas etre lue"); } }));
    check("la route seule, a blanc : dit ce qui serait cree, et ne cree rien", r.code === 0 && r.out.routeOnly === true && r.out.route?.wouldCreate === true && !existsSync(routeFile("seule")), JSON.stringify(r.out));
    r = await route1.runCli(["--web-dir", web, "--task", "seule", "--route-only"], inject({ address: async () => { throw new Error("ne doit pas etre lue"); } }));
    check("la route seule : son fichier est cree depuis le meme gabarit, et rien n'est demande a l'horloge", r.code === 0 && r.out.route?.created === true && /\[CRON:seule\]/.test(fileOf(web, join("src", "app", "api", "cron", "seule", "route.ts")) ?? "") && w.cf.requests.length === before.requests && w.cf.deploys.length === before.deploys && r.out.registered === undefined, JSON.stringify(r.out));
    r = await route1.runCli(["--web-dir", web, "--task", "seule", "--route-only"], inject());
    check("... et une route deja la n'est jamais ecrasee", r.code === 0 && r.out.route?.created === false);
  }
  {
    // A flag is never another flag's value, nor written with `=`: read as they were, both meant
    // "no blank run", and the run was real.
    const before = { deploys: w.cf.deploys.length, registry: fileOf(w.dir, "jobs.js") };
    r = await route1.runCli(args("nuit", ["--url", "--dry-run"]), inject());
    check("un drapeau donne en valeur d'un autre est refuse, rien ne bouge (--url --dry-run)", r.code === EXIT.ERROR && /takes a value, and/.test(r.out.error ?? "") && !existsSync(routeFile("nuit")) && w.cf.deploys.length === before.deploys && fileOf(w.dir, "jobs.js") === before.registry, JSON.stringify(r.out));
    r = await route1.runCli(args("nuit", ["--dry-run=false"]), inject());
    check("... et un drapeau ecrit avec = aussi (--dry-run=false)", r.code === EXIT.ERROR && /takes no value/.test(r.out.error ?? "") && !existsSync(routeFile("nuit")) && w.cf.deploys.length === before.deploys, JSON.stringify(r.out));
    r = await route1.runCli(args("nuit", ["--url=https://vitrine.example/api/cron/nuit"]), inject());
    check("... un drapeau et sa valeur sont deux mots", r.code === EXIT.ERROR && /two words/.test(r.out.error ?? "") && !existsSync(routeFile("nuit")), JSON.stringify(r.out));
  }
  check("le script ne nomme aucun fournisseur", !/cloudflare|wrangler|workers\.dev|scaleway|github|\bgh\b|neon|vercel|brevo|resend|supabase/i.test(readFileSync(join(ROOT, "scripts", "clock", "schedule-route.mjs"), "utf8")));
}

// An organisation's administrator: the route lives in a collaborator's project, nothing of it is
// on this machine. The address is read at the organisation's host for the site that bears the
// project's name, and the project's secret in its space of the organisation's vault.
if (existsSync(join(ROOT, "scripts", "clock", "register-route.mjs"))) {
  console.log("\n── La tache d'un projet inscrite par l'administrateur, en une commande ──");
  const route2 = await load("scripts", "clock", "register-route.mjs");
  const w = world();
  const PROJECT_SECRET = "valeur-du-secret-du-projet-de-recette";
  const asked = [];
  const inject = (over = {}) => ({
    clock: { module: mod, credential: () => TOKEN, keep: w.vault.keep, credentialOf, fetchImpl: w.cf.fetch, options: w.opts },
    address: async (project) => {
      asked.push(project);
      return "https://vitrine.example/";
    },
    secret: () => PROJECT_SECRET,
    checkAddress: async () => ({ checked: true, owned: true, kind: "production" }),
    ...over,
  });
  const args = (task, extra = []) => ["--project", "vitrine", "--task", task, "--schedule", "0 8 * * *", ...extra];

  let r = await route2.runCli(args("digest"), inject());
  said(r.out);
  check("sans horloge mise en place : 7, avec la marche a suivre, aucun secret pose", r.code === EXIT.NOT_CONFIGURED && /SETUP\.md#setup/.test(r.out.procedure ?? "") && w.cf.secrets.size === 0, JSON.stringify(r.out));

  await mod.setup({});
  const held = new Set(w.cf.secrets.keys());
  r = await route2.runCli(args("digest"), inject({ secret: () => { throw Object.assign(new Error("Le projet n'a pas de CRON_SECRET."), { code: EXIT.NOT_FOUND, reason: "no-project-secret" }); } }));
  said(r.out);
  check("sans le secret du projet dans son espace du coffre : 4, rien n'est inscrit", r.code === EXIT.NOT_FOUND && r.out.reason === "no-project-secret" && !registryOf(w.dir).jobs.length && !w.cf.secrets.has("CRON_SECRET_VITRINE"));

  const deploys = w.cf.deploys.length;
  r = await route2.runCli(args("digest", ["--dry-run"]), inject());
  said(r.out);
  check("a blanc : l'adresse lue chez l'hebergeur pour le site qui porte le nom du projet, et rien ne bouge", r.code === 0 && r.out.dryRun === true && r.out.url === "https://vitrine.example/api/cron/digest" && asked.at(-1) === "vitrine" && !w.cf.secrets.has("CRON_SECRET_VITRINE") && w.cf.deploys.length === deploys, JSON.stringify(r.out));

  r = await route2.runCli(args("digest"), inject());
  said(r.out);
  check("pour de vrai : le secret du projet va sur l'horloge depuis le coffre, sous le nom du projet, sans jamais ressortir", r.code === 0 && w.cf.secrets.get("CRON_SECRET_VITRINE") === PROJECT_SECRET && r.out.secret?.name === "CRON_SECRET_VITRINE" && r.out.secret?.put === true && !JSON.stringify(r.out).includes(PROJECT_SECRET), JSON.stringify(r.out));
  check("le job est inscrit, relu chez le fournisseur, et rien ne manque", r.out.registered === true && r.out.confirmed === true && (r.out.missingSecrets ?? []).length === 0 && registryOf(w.dir).jobs.some((j) => j.kind === "ping" && j.project === "vitrine" && j.task === "digest"), JSON.stringify(r.out));
  check("rien n'est ecrit hors de l'horloge : aucun fichier de route sur cette machine", [...w.cf.secrets.keys()].filter((n) => !held.has(n)).join() === "CRON_SECRET_VITRINE");

  const before = { deploys: w.cf.deploys.length };
  r = await route2.runCli(args("ailleurs"), inject({ checkAddress: async () => ({ checked: true, owned: false }) }));
  check("une adresse qui n'est pas celle du site du projet : refusee avant tout, ni secret ni inscription (regle 5)", r.code === EXIT.ERROR && r.out.reason === "not-the-site" && w.cf.deploys.length === before.deploys && !registryOf(w.dir).jobs.some((j) => j.task === "ailleurs"), JSON.stringify(r.out));
  r = await route2.runCli(["--project", "vitrine", "--task", "hebdo", "--schedule", "0 8 * * MON"], inject());
  check("une planification que l'horloge ne sait pas lire : refusee avant tout", r.code === EXIT.ERROR && w.cf.deploys.length === before.deploys);
  r = await route2.runCli(args("mensuel"), inject({ address: async () => { throw Object.assign(new Error("aucun site"), { code: EXIT.NOT_CONFIGURED, reason: "no-address" }); } }));
  check("un projet dont l'hebergeur ne donne pas l'adresse : dit, jamais devine (regle 5)", r.code === EXIT.NOT_CONFIGURED && r.out.reason === "no-address" && !registryOf(w.dir).jobs.some((j) => j.task === "mensuel"));
  r = await route2.runCli(args("mensuel", ["--url", "https://www.vitrine.fr/api/cron/mensuel"]), inject({ address: async () => { throw new Error("ne doit pas etre lue"); } }));
  check("une adresse donnee (un domaine a soi) est prise telle quelle, et verifiee comme les autres", r.code === 0 && r.out.url === "https://www.vitrine.fr/api/cron/mensuel" && r.out.address?.owned === true, JSON.stringify(r.out));
  r = await route2.runCli(["--project", "Vitrine", "--task", "x", "--schedule", "0 8 * * *"], inject());
  check("un nom de projet mal forme est refuse avant toute lecture", r.code === EXIT.ERROR);
  {
    // A flag is never another flag's value, nor written with `=`: read as they were, both meant
    // "no blank run", and the run was real.
    const still = { deploys: w.cf.deploys.length };
    r = await route2.runCli(args("nuit", ["--url", "--dry-run"]), inject());
    check("un drapeau donne en valeur d'un autre est refuse, rien ne bouge (--url --dry-run)", r.code === EXIT.ERROR && /takes a value, and/.test(r.out.error ?? "") && w.cf.deploys.length === still.deploys && !registryOf(w.dir).jobs.some((j) => j.task === "nuit"), JSON.stringify(r.out));
    r = await route2.runCli(args("nuit", ["--dry-run=false"]), inject());
    check("... et un drapeau ecrit avec = aussi (--dry-run=false)", r.code === EXIT.ERROR && /takes no value/.test(r.out.error ?? "") && w.cf.deploys.length === still.deploys, JSON.stringify(r.out));
    r = await route2.runCli(args("nuit", ["--url=https://vitrine.example/api/cron/nuit"]), inject());
    check("... un drapeau et sa valeur sont deux mots", r.code === EXIT.ERROR && /two words/.test(r.out.error ?? "") && !registryOf(w.dir).jobs.some((j) => j.task === "nuit"), JSON.stringify(r.out));
  }
  const source = readFileSync(join(ROOT, "scripts", "clock", "register-route.mjs"), "utf8");
  check("le script ne nomme aucun fournisseur, et lit le secret par la facade de l'organisation au coffre", !/cloudflare|wrangler|workers\.dev|scaleway|github|\bgh\b|neon|vercel|brevo|resend|supabase|bitwarden/i.test(source) && /vault", "org\.mjs"/.test(source) && /"get-secret"/.test(source));
}

// ── Through the facade ────────────────────────────────────────────────────
console.log("\n── Par la facade ──");
{
  const cf = fakeCloudflare();
  const vault = fakeVault();
  const dir = join(mkdtempSync(join(tmpdir(), "hv-horloge-")), "hypervibe-jobs");
  dirs.push(dir);
  const inject = { module: mod, credential: () => TOKEN, keep: vault.keep, credentialOf, fetchImpl: cf.fetch, options: { dir, deploy: cf.deploy, wranglerReady: true, confirmWaitMs: 0, confirmTries: 2, legacyAdminKey: () => null }, checkAddress: async () => ({ checked: true, owned: true }) };
  let r = await facade.runCli(["setup", "--recipient", "moi@exemple.fr", "--sender", "horloge@exemple.fr", "--email-provider", "brevo"], inject);
  said(r.out);
  check("la facade cree l'horloge avec son canal et sa cle d'envoi", r.code === 0 && r.out.state === "created" && r.out.alertKey === "put" && r.out.provider === "cloudflare-worker", JSON.stringify(r.out));
  r = await facade.runCli(["register"], { ...inject, stdin: JSON.stringify(route("vitrine", "digest")) });
  said(r.out);
  check("une inscription par la facade est relue chez Cloudflare", r.code === 0 && r.out.registered === true && r.out.address?.owned === true, JSON.stringify(r.out));
  r = await facade.runCli(["put-secret", "CRON_SECRET_VITRINE"], { ...inject, stdin: "valeur-par-la-facade-de-recette\n" });
  said(r.out);
  check("un secret par l'entree standard arrive sur l'horloge, la fin de ligne en moins", r.code === 0 && cf.secrets.get("CRON_SECRET_VITRINE") === "valeur-par-la-facade-de-recette");
  r = await facade.runCli(["remove", "--project", "vitrine", "--confirm", "vitrine"], inject);
  said(r.out);
  check("retirer le projet par la facade emporte ses jobs et son secret", r.code === 0 && !cf.secrets.has("CRON_SECRET_VITRINE") && !registryOf(dir).jobs.some((j) => j.project === "vitrine"), JSON.stringify(r.out));
  r = await facade.runCli(["setup", "--recipient", "moi@exemple.fr", "--sender", "horloge@exemple.fr", "--email-provider", "Faux Mail"], inject);
  check("un nom de fournisseur d'e-mail mal forme est refuse", r.code === 1);
  const channelBefore = JSON.stringify(registryOf(dir).alert);
  r = await facade.runCli(["setup", "--recipient", "pas-une-adresse"], inject);
  check("une adresse qui n'en est pas une est refusee, le canal ne bouge pas", r.code === 1 && JSON.stringify(registryOf(dir).alert) === channelBefore, JSON.stringify(r.out));
  r = await facade.runCli(["setup", "--recipient", "seule@exemple.fr"], inject);
  said(r.out);
  check("par la facade aussi, le destinataire change seul", r.code === 0 && registryOf(dir).alert?.recipient === "seule@exemple.fr" && registryOf(dir).alert?.senderEmail === "horloge@exemple.fr", JSON.stringify(r.out));
  r = await facade.runCli(["requirements"], inject);
  check("la fiche du module est donnee par son chemin depuis la racine du harnais", r.out.setup === "scripts/clock/providers/cloudflare-worker/SETUP.md" && existsSync(join(ROOT, r.out.setup)), JSON.stringify(r.out));
  // What it needs (8e): wrangler, which never signs in, and the account's token with its lines.
  const tool = r.out.clis?.find((c) => c.name === "wrangler");
  const key = r.out.secrets?.[0];
  check("ce qu'il lui faut : wrangler, qui ne se connecte jamais, et le jeton du compte avec ses lignes et sa section (8e)", tool?.login === null && tool?.version === "wrangler --version" && key?.item === "CLOUDFLARE" && key?.field === "api_token" && ["Account · Workers Scripts · Edit", "Account · Account Analytics · Read", "User · Memberships · Read"].every((l) => key.rights?.includes(l)) && key.procedure === "scripts/clock/providers/cloudflare-worker/SETUP.md#key" && key.page === "https://dash.cloudflare.com/profile/api-tokens", JSON.stringify(r.out));
}

// ── S29: a service of email with no module here has no key the clock could read ──
console.log("\n── Un service d'envoi sans module ici : aucune cle a lire (S29) ──");
{
  const w = world();
  const r = await attempt(() => mod.setup({ alert: { recipient: "moi@exemple.fr", senderEmail: "horloge@exemple.fr", emailProvider: "pigeon-voyageur" } }));
  check("l'horloge est creee, la cle d'envoi est dite inconnue, rien n'est pose ni lu au coffre pour elle, et la reponse renvoie a la fiche", r.result?.state === "created" && r.result?.alertKey === "provider-unknown" && ![...w.cf.secrets.keys()].some((k) => /PIGEON/.test(k)) && !READ_OTHERS.some((i) => /PIGEON/.test(i)) && typeof r.result?.procedure === "string", JSON.stringify(r.result ?? r.error?.message));
}

// ── What the provider answers, read as it is (rule 4) ─────────────────────
console.log("\n── Ce que le fournisseur repond, lu sans le deformer (regle 4) ──");
{
  const { cloudflare } = await load("scripts", "clock", "providers", "cloudflare-worker", "api.mjs");
  const answering = (status, body = {}) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  const failing = async () => {
    throw new Error("reseau coupe");
  };
  const at = (fetchImpl) => cloudflare({ token: TOKEN, fetchImpl });
  check("un worker que l'API rend est deploye", (await at(answering(200, { success: true, result: {} })).script(ACC, "x")).state === "deployed");
  check("un 404 est une absence", (await at(answering(404, { success: false })).script(ACC, "x")).state === "absent");
  for (const status of [429, 500, 502]) {
    check(`un ${status} est inconnu, jamais une absence`, (await at(answering(status, {})).script(ACC, "x")).state === "unknown");
  }
  check("un refus du jeton est dit refuse, jamais une absence", (await at(answering(403, { success: false })).script(ACC, "x")).state === "refused" && (await at(answering(401, {})).script(ACC, "x")).state === "refused");
  check("une panne de reseau est inconnue", (await at(failing).script(ACC, "x")).state === "unknown");
  check("un sous-domaine enregistre est present, avec son nom", (await at(answering(200, { success: true, result: { subdomain: "moi" } })).subdomain(ACC)).subdomain === "moi");
  check("un compte qui n'en a pas : absent", (await at(answering(404, { success: false })).subdomain(ACC)).state === "absent" && (await at(answering(400, { success: false, errors: [{ message: "No subdomain registered" }] })).subdomain(ACC)).state === "absent");
  check("le code 10007 de Cloudflare (introuvable) aussi, quel que soit le statut : wrangler le lit de meme", (await at(answering(400, { success: false, errors: [{ code: 10007, message: "not found" }] })).subdomain(ACC)).state === "absent");
  check("un refus n'est pas une absence de sous-domaine : inconnu", (await at(answering(403, { success: false })).subdomain(ACC)).state === "unknown");
  check("une panne de reseau non plus", (await at(failing).subdomain(ACC)).state === "unknown");
  check("une liste de secrets en erreur est inconnue, jamais vide", (await at(answering(500, {})).secretNames(ACC, "x")).state === "unknown" && (await at(failing).secretNames(ACC, "x")).state === "unknown");
  check("une empreinte illisible est inconnue, une horloge sans empreinte est lue (nulle)", (await at(answering(500, {})).deployedRegistryHash(ACC, "x")).state === "unknown" && (await at(answering(200, { success: true, result: { bindings: [] } })).deployedRegistryHash(ACC, "x")).hash === null);
  check("un jeton qui ne liste aucun compte : vide, ni refuse ni inconnu", (await at(answering(200, { success: true, result: [] })).accounts()).state === "empty");

  // What a deployment says of itself, and the registry it carries (rule 12).
  const settings = (bindings) => answering(200, { success: true, result: { bindings } });
  const plain = (name, text) => ({ type: "plain_text", name, text });
  const told = await at(settings([plain(REGISTRY_VAR, "aa"), plain(CODE_VAR, "bb"), plain(VERSION_VAR, "7")])).deployedState(ACC, "x");
  check("ce qu'un deploiement dit de lui-meme se lit dans ses variables en clair", told.state === "read" && told.registryHash === "aa" && told.codeHash === "bb" && told.codeVersion === 7, JSON.stringify(told));
  const silent = await at(settings([])).deployedState(ACC, "x");
  check("une horloge qui n'en dit rien est lue, chaque valeur nulle", silent.state === "read" && silent.registryHash === null && silent.codeHash === null && silent.codeVersion === null);
  check("une version qui n'est pas un entier n'est pas une version", (await at(settings([plain(VERSION_VAR, "1.2")])).deployedState(ACC, "x")).codeVersion === null);
  check("des reglages illisibles sont inconnus, jamais une horloge qui ne dit rien (regle 4)", (await at(answering(500, {})).deployedState(ACC, "x")).state === "unknown" && (await at(failing).deployedState(ACC, "x")).state === "unknown");
  const parts = (files, status = 200) => async () => {
    const form = new FormData();
    for (const [name, text] of Object.entries(files)) form.append(name, new File([text], name, { type: "application/javascript+module" }));
    return new Response(form, { status });
  };
  const REGISTRY = 'export default {"jobs":[]};\n';
  const part = await at(parts({ "worker.js": "// fondu\n", "jobs.js": REGISTRY })).deployedFile(ACC, "x", "jobs.js");
  check("le registre qu'un deploiement porte se relit octet pour octet", part.state === "read" && part.bytes.toString("utf8") === REGISTRY, JSON.stringify(part.state));
  check("un deploiement qui ne le porte pas : aucun, apres une lecture reussie", (await at(parts({ "worker.js": "// fondu\n" })).deployedFile(ACC, "x", "jobs.js")).state === "none");
  const text = (status, body = "{}") => async () => new Response(body, { status, headers: { "Content-Type": "text/plain" } });
  check("un 404 est une horloge absente ; une erreur, une panne ou une reponse qui n'est pas un formulaire sont inconnues, jamais « aucun »", (await at(text(404)).deployedFile(ACC, "x", "jobs.js")).state === "absent" && (await at(text(500)).deployedFile(ACC, "x", "jobs.js")).state === "unknown" && (await at(failing).deployedFile(ACC, "x", "jobs.js")).state === "unknown" && (await at(text(200, "pas un formulaire")).deployedFile(ACC, "x", "jobs.js")).state === "unknown");

  // The clock's own files, read as they are.
  const w = world();
  await mod.setup({});
  const toml = fileOf(w.dir, "wrangler.toml");
  writeFileSync(join(w.dir, "wrangler.toml"), toml.split("\n").filter((l) => !/workers_dev|control plane|ADMIN_TOKEN secret/.test(l)).join("\n"));
  let r = await attempt(() => mod.setup({ dryRun: true }));
  check("un dossier qui ne dit rien du plan de controle le sert (le defaut de l'outil) : rien a reparer", r.result?.state === "existing" && !(r.result?.reasons ?? []).some((x) => /control plane/.test(x)), JSON.stringify(r.result));
  writeFileSync(join(w.dir, "wrangler.toml"), toml);

  const none = world();
  r = await attempt(() => mod.update({ dryRun: true }));
  check("mettre a niveau une horloge que cette machine ne tient pas : 7, rien n'est cree", r.error?.code === EXIT.NOT_CONFIGURED && !existsSync(none.dir) && none.cf.deploys.length === 0);

  // The defects of past versions are told apart: one is not taken for another.
  const { knownBugsIn } = await load("scripts", "clock", "providers", "cloudflare-worker", "known-bugs.mjs");
  const old = ["const NEON_FREE = { egressGB: 5 };", "  if (egressGB >= (NEON_FREE.egressGB * pct) / 100) {}", "  const cfg = job.config || {};", "  if (!resolveEmailProvider(env, cfg) || !cfg.senderEmail || !cfg.recipient) {}", ""].join("\n");
  const found = knownBugsIn(old).map((b) => b.id);
  check("un ancien code de sauvegarde : ses deux defauts reconnus, sans etre pris pour celui du stockage", found.includes("db-egress-summed-across-projects") && found.includes("snapshot-failure-never-mailed") && !found.includes("r2-storage-single-bucket"), found.join(", "));
}

// ── What the clock is made of, and who else reads it ──────────────────────
console.log("\n── Ce dont l'horloge est faite, et qui la lit ──");
{
  const legacyRoot = mkdtempSync(join(tmpdir(), "hv-anciennes-noms-"));
  dirs.push(join(legacyRoot, "x"));
  const renamed = join(legacyRoot, "sauvegardes");
  mkdirSync(renamed, { recursive: true });
  writeFileSync(join(renamed, "wrangler.toml"), 'name = "mes-sauvegardes"\n');
  const w = world({ options: { legacyDirs: { backups: renamed, watch: join(legacyRoot, "absent-1"), routes: join(legacyRoot, "absent-2") } } });
  const asked = w.cf.requests.length;
  mod.configure({ credential: () => { throw new Error("la cle ne doit pas etre lue"); }, keep: w.vault.keep, credentialOf, options: w.opts, fetchImpl: w.cf.fetch, projectDir: ROOT });
  const own = mod.ownResources();
  const names = own.filter((r) => r.kind === "cf-worker").map((r) => r.name);
  check("l'horloge nomme ce dont elle est faite chez son fournisseur, sans cle ni reseau", names.includes("hypervibe-jobs") && w.cf.requests.length === asked && own.every((r) => typeof r.kind === "string" && typeof r.name === "string"), JSON.stringify(own));
  check("... les horloges d'avant comprises, sous le nom que porte leur propre dossier", ["db-backup", "quota-monitor", "cron-dispatcher", "mes-sauvegardes"].every((n) => names.includes(n)), names.join(", "));
  reconfigure(w);

  // Nothing of the harness reads the clock's folder or its key outside its module: the clock is
  // reached through its facade (lot 6, step 3).
  const { readdirSync, statSync } = await import("node:fs");
  const outside = [];
  const visit = (dir, rel) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      const at = rel ? `${rel}/${name}` : name;
      if (statSync(full).isDirectory()) {
        if (at === "clock/providers" || at === "tests" || name === "node_modules") continue;
        visit(full, at);
      } else if (/\.(?:mjs|js|sh)$/.test(name) && /\.hypervibe-jobs|HYPERVIBE_JOBS_ADMIN_TOKEN/.test(readFileSync(full, "utf8"))) outside.push(at);
    }
  };
  visit(join(ROOT, "scripts"), "");
  check("aucun script hors du module de l'horloge ne lit son dossier ni sa cle d'administration", outside.length === 0, outside.join(", "));
  // Two callers of the person's harness only: its name guard reads the projects the clock carries
  // (an organisation's reads the organisation's repositories instead), and its deletion has an
  // inventory script (an organisation's deletion is driven by its skill).
  const guard = readFileSync(join(ROOT, "scripts", "check-name-collision.mjs"), "utf8");
  if (/fromClock/.test(guard) || !existsSync(join(ROOT, "scripts", "clock", "register-route.mjs"))) {
    // (A person's: the clock the project about to be created will take, `ofNewProject`. An
    // organisation's, which has one clock for all its projects: that clock, opened from where the
    // administrator stands; its name guard reads it since the Enterprise lot 6.)
    const organisation = existsSync(join(ROOT, "scripts", "vault", "org.mjs"));
    const opens = organisation ? /openClock\(\{ projectDir: process\.cwd\(\), eager: true \}\)/ : /openClock\(\{ projectDir: PARENT_DIR, eager: true, ofNewProject: true \}\)/;
    check("la garde des noms de projet lit les projets que l'horloge porte par sa facade, sa cle lue avec les autres", opens.test(guard) && /module\.jobs\(\{\}\)/.test(guard) && !/homedir|jobs\.js/.test(guard));
  }
  const inventoryFile = join(ROOT, "scripts", "delete-project", "discover-resources.mjs");
  if (existsSync(inventoryFile)) {
    const inventory = readFileSync(inventoryFile, "utf8");
    check("l'inventaire d'une suppression ecarte ce dont l'horloge est faite d'apres son module", /module\.ownResources\?\.\(\)/.test(inventory) && !/\.hypervibe-jobs/.test(inventory));
  }
}

// ── The key that can only read (rule 3) ───────────────────────────────────
// (What watchAccess answers carries a token: it is never handed to `attempt`, which records every
// answer to check at the end that no value ever came back.)
console.log("\n── La cle qui ne fait que lire : faite par la personne, verifiee avant de servir (regle 3) ──");
const READ = "jeton-de-lecture-de-recette";
const BROAD = "un-autre-jeton-qui-peut-tout";
const BLIND = "un-jeton-qui-ne-lit-pas-l-analytique";
const GONE = "un-jeton-que-le-fournisseur-ne-connait-plus";
const SEES_WORKERS = "un-jeton-qui-lit-aussi-les-workers";
const SEES_ZONES = "un-jeton-qui-lit-aussi-les-domaines";
/** The vault as a harness reads it for another credential: the read-only token under its field. */
const withReadKey = (value) => (secret) => () => {
  if (secret.field === "read_token") {
    if (value === null) throw Object.assign(new Error("absent"), { code: EXIT.NOT_CONFIGURED });
    if (value === "FERME") throw Object.assign(new Error("coffre ferme"), { code: EXIT.LOCKED });
    return value;
  }
  return credentialOf(secret)();
};
/** A clock set up on an account that tells its tokens apart. */
async function keyedWorld(value) {
  const w = world({ credentialOfImpl: withReadKey(value) });
  w.cf.tokens.set(TOKEN, "all").set(READ, ["analytics"]).set(BROAD, "all").set(BLIND, ["workers"]).set(SEES_WORKERS, ["analytics", "workers"]).set(SEES_ZONES, ["analytics", "zones"]);
  w.use = (v) => mod.configure({ credential: () => TOKEN, keep: w.vault.keep, credentialOf: withReadKey(v), options: w.opts, fetchImpl: w.cf.fetch, projectDir: ROOT });
  return w;
}
const tokenOf = (answer) => answer.variables.find((v) => v.name === contract.WATCH_ENV.token);
{
  check("le module declare la cle de lecture comme sa cle de gestion : un element du coffre, un champ, et la page qui la fait", mod.meta.readSecret?.item === "CLOUDFLARE" && mod.meta.readSecret?.field === "read_token" && /^https:\/\/dash\.cloudflare\.com\/profile\/api-tokens\?permissionGroupKeys=/.test(mod.meta.readSecret?.page ?? "") && decodeURIComponent(mod.meta.readSecret.page).includes('[{"key":"account_analytics","type":"read"}]'));
  check("... cette page ne demande qu'un droit, celui de lire l'analytique", (decodeURIComponent(mod.meta.readSecret.page).match(/"key":/g) ?? []).length === 1 && !/edit|write|run|purge/.test(decodeURIComponent(mod.meta.readSecret.page).split("&name=")[0]));

  const w = await keyedWorld(null);
  let r = await attempt(() => mod.watchAccess({ inspect: true }));
  check("sans horloge, aucune cle a remettre : 7", r.error?.code === EXIT.NOT_CONFIGURED && r.error?.reason === "absent", r.error?.message);
  await mod.setup({});
  r = await attempt(() => mod.watchAccess({ inspect: true }));
  const identifier = (answer, name) => answer?.identifiers?.find((i) => i.name === name)?.value;
  check("decrire l'acces d'un veilleur : ce qu'il veille (le compte, le worker), et qu'aucune cle n'est rangee", r.result?.existing === false && r.result?.variables.length === 0 && identifier(r.result, contract.WATCH_ENV.space) === ACC && identifier(r.result, contract.WATCH_ENV.id) === "hypervibe-jobs", JSON.stringify(r.result ?? r.error?.message));
  r = await attempt(() => mod.watchAccess());
  check("sans cle de lecture au coffre : 7, avec la section de la fiche, et de quoi ouvrir la fenetre qui la range", r.error?.code === EXIT.NOT_CONFIGURED && r.error?.reason === "no-read-key" && /SETUP\.md#read-key$/.test(r.error?.procedure ?? "") && r.error?.window?.item === "CLOUDFLARE" && r.error?.window?.field === "read_token" && r.error?.window?.page === mod.meta.readSecret.page, JSON.stringify({ ...r.error }));

  w.use(READ);
  const requests = w.cf.requests.length;
  const got = await mod.watchAccess();
  const asked = w.cf.requests.slice(requests);
  check("une cle de lecture rangee et verifiee : la reponse la porte sous le nom que lit le veilleur, avec ce qu'il veille", got.existing === true && tokenOf(got)?.value === READ && tokenOf(got)?.secret === true && got.variables.length === 3 && identifier(got, contract.WATCH_ENV.space) === ACC);
  check("... verifiee chez le fournisseur avant d'etre remise : elle lit les passages de l'horloge, et on lui demande ce qu'elle ne doit pas obtenir (les workers, leur adresse, les domaines)", asked.some((q) => q.where.endsWith("/client/v4/graphql")) && asked.some((q) => q.where.endsWith(`/accounts/${ACC}/workers/scripts`)) && asked.some((q) => q.where.endsWith(`/accounts/${ACC}/workers/subdomain`)) && asked.some((q) => q.where.includes("/client/v4/zones")));
  // What the real provider answers a token that only reads the analytics (read on 02/10/2026): its
  // lists come back EMPTY, with a 200, where a single resource refuses it. The key above was
  // handed over through exactly those answers.
  {
    const answers = [];
    for (const where of [`accounts/${ACC}/workers/scripts`, `accounts/${ACC}/workers/subdomain`, "zones?per_page=1"]) {
      const res = await w.cf.fetch(`https://api.cloudflare.com/client/v4/${where}`, { headers: { Authorization: `Bearer ${READ}` } });
      const body = await res.json();
      answers.push(`${res.status}${Array.isArray(body.result) ? `:${body.result.length}` : ""}`);
    }
    check("... et ce sont les reponses du vrai fournisseur : une liste vide (200) pour les workers et les domaines, un refus (403) pour l'adresse", answers.join(" ") === "200:0 403 200:0", answers.join(" "));
  }
  r = await attempt(() => mod.watchAccess({ inspect: true }));
  check("la decrire dit qu'elle est rangee, sans la remettre", r.result?.existing === true && r.result?.variables.length === 0);

  // The likeliest mistake: the account's own token, filed a second time.
  w.use(TOKEN);
  const before = w.cf.requests.length;
  r = await attempt(() => mod.watchAccess());
  check("le jeton du compte range comme cle de lecture : refuse, sans un appel de plus au fournisseur", r.error?.code === EXIT.ERROR && r.error?.reason === "not-bounded" && /own token/.test(r.error?.message ?? "") && w.cf.requests.slice(before).every((q) => !q.where.endsWith("/graphql")), r.error?.message);
  w.use(BROAD);
  r = await attempt(() => mod.watchAccess());
  check("un autre jeton qui peut plus que lire : refuse, il n'est pas borne", r.error?.code === EXIT.ERROR && r.error?.reason === "not-bounded" && /is shown the account's workers/.test(r.error?.message ?? "") && /SETUP\.md#read-key$/.test(r.error?.procedure ?? ""), r.error?.message);
  // Each question catches a token by itself: one that reads the analytics AND one more thing.
  w.use(SEES_WORKERS);
  r = await attempt(() => mod.watchAccess());
  check("un jeton qui lit l'analytique et voit les workers : refuse, parce que leur liste lui montre quelque chose", r.error?.reason === "not-bounded" && /is shown the account's workers/.test(r.error?.message ?? ""), r.error?.message);
  w.cf.scripts = [];
  r = await attempt(() => mod.watchAccess());
  check("... sur un compte dont la liste des workers est vide : refuse quand meme, parce qu'on lui repond sur leur adresse", r.error?.reason === "not-bounded" && /workers\.dev address/.test(r.error?.message ?? ""), r.error?.message);
  w.cf.subdomain = null;
  r = await attempt(() => mod.watchAccess());
  check("... et sur un compte qui n'a pas d'adresse : une reponse « il n'y en a pas » n'est pas un refus, le jeton n'est pas borne", r.error?.reason === "not-bounded" && /workers\.dev address/.test(r.error?.message ?? ""), r.error?.message);
  w.cf.subdomain = "exemple";
  w.cf.scripts = [{ id: "hypervibe-jobs" }, { id: "autre-worker" }];
  w.use(SEES_ZONES);
  r = await attempt(() => mod.watchAccess());
  check("un jeton qui lit l'analytique et voit les domaines : refuse, parce que leur liste lui montre quelque chose", r.error?.reason === "not-bounded" && /is shown the account's domains/.test(r.error?.message ?? ""), r.error?.message);
  w.cf.zones = [];
  // (Never through `attempt`: an answer that carries a token is not recorded.)
  let passed;
  try {
    passed = await mod.watchAccess();
  } catch (e) {
    passed = { thrown: e?.message ?? String(e) };
  }
  check("... sur un compte sans domaine, sa liste est vide pour tout le monde : rien ne le distingue, il passe", passed.existing === true && (passed.variables ? tokenOf(passed)?.value : null) === SEES_ZONES, passed.thrown ?? "");
  w.cf.zones = [{ id: "zone-de-recette", name: "exemple.fr" }];
  w.use(BLIND);
  r = await attempt(() => mod.watchAccess());
  check("un jeton qui ne lit pas l'analytique : refuse, dit tel", r.error?.code === EXIT.ERROR && r.error?.reason === "refused", r.error?.message);
  w.use(GONE);
  r = await attempt(() => mod.watchAccess());
  check("un jeton que le fournisseur ne connait plus (revoque, expire) : refuse, dit tel", r.error?.code === EXIT.ERROR && r.error?.reason === "refused", r.error?.message);
  w.use(READ);
  w.cf.graphqlError = "analytics indisponibles";
  r = await attempt(() => mod.watchAccess());
  w.cf.graphqlError = null;
  check("une verification qui n'a pas pu se faire : la cle n'est pas remise, et l'etat est dit inconnu", r.error?.code === EXIT.ERROR && r.error?.state === "unknown" && r.error?.reason === undefined, r.error?.message);
  // The question that MUST be refused does not answer at all: a refusal nobody saw is no refusal.
  w.cf.scriptsUnknown = true;
  r = await attempt(() => mod.watchAccess());
  w.cf.scriptsUnknown = false;
  check("... de meme quand c'est la question qui doit etre refusee qui ne repond pas : la cle n'est pas dite bornee", r.error?.code === EXIT.ERROR && r.error?.state === "unknown" && /could not be checked/.test(r.error?.message ?? ""), r.error?.message);
  w.cf.zonesUnknown = true;
  r = await attempt(() => mod.watchAccess());
  w.cf.zonesUnknown = false;
  check("... et la derniere question compte autant que la premiere : les domaines qui ne repondent pas, la cle n'est pas dite bornee", r.error?.code === EXIT.ERROR && r.error?.state === "unknown" && /could not be checked/.test(r.error?.message ?? ""), r.error?.message);
  // Neither « too many requests » nor a request that never answered is an answer: the key is not
  // said too broad (the person would make another one for nothing), it is said unchecked.
  for (const [status, quoi] of [[429, "trop de demandes"], [0, "une demande restee sans reponse"]]) {
    w.cf.failing.set("subdomain", status);
    r = await attempt(() => mod.watchAccess());
    w.cf.failing.clear();
    check(`... ${quoi} : la cle n'est ni dite bornee ni dite trop large, elle n'a pas pu etre verifiee`, r.error?.code === EXIT.ERROR && r.error?.state === "unknown" && r.error?.reason === undefined && /could not be checked/.test(r.error?.message ?? ""), r.error?.message);
  }
  // A refusal is a refusal under either status: the provider answers 401 to some questions where
  // it answers 403 to others (both read for real on 02/10/2026).
  w.cf.failing.set("subdomain", 401);
  let refusedAs401;
  try {
    refusedAs401 = await mod.watchAccess();
  } catch (e) {
    refusedAs401 = { thrown: e?.message ?? String(e) };
  }
  w.cf.failing.clear();
  check("... un refus dit en 401 est un refus comme un autre : la cle est remise", refusedAs401.existing === true, refusedAs401.thrown ?? "");
  w.use("FERME");
  r = await attempt(() => mod.watchAccess());
  const closed = await attempt(() => mod.watchAccess({ inspect: true }));
  check("un coffre ferme est dit ferme (2), jamais « pas de cle »", r.error?.code === EXIT.LOCKED && closed.result?.existing === null, `${r.error?.message} ${JSON.stringify(closed.result)}`);
  w.use(READ);
  r = await attempt(() => mod.watchAccess({ rotate: true }));
  check("une nouvelle cle ne se fait pas d'ici : c'est la personne qui la fait, et la reponse dit comment", r.error?.code === EXIT.NOT_CONFIGURED && r.error?.reason === "made-by-hand" && r.error?.window?.field === "read_token" && /revoke the old one/.test(r.error?.message ?? ""), r.error?.message);
  check("... la retirer non plus : 6 par la facade, avec la fiche", typeof mod.removeWatchAccess === "undefined" && /SETUP\.md#read-key$/.test(mod.meta.unsupported?.removeWatchAccess ?? ""));
  w.cf.unknown = true;
  r = await attempt(() => mod.watchAccess());
  const unread = await attempt(() => mod.watchAccess({ inspect: true }));
  w.cf.unknown = false;
  check("une horloge illisible : aucune cle n'est remise (regle 4)", r.error?.code === EXIT.ERROR && r.error?.state === "unknown" && /no key was handed over/.test(r.error?.message ?? ""), r.error?.message);
  check("... et la decrire n'affirme rien non plus : ce qui n'a pas pu etre lu n'est pas dit a veiller", unread.error?.state === "unknown" && unread.result === undefined, JSON.stringify(unread.result ?? unread.error?.message));
}

// ── The account's watch job is given the read-only key ────────────────────
console.log("\n── La veille du compte recoit la cle de lecture, et la reponse dit laquelle elle a recue ──");
{
  const watchJob = { project: null, task: "quotas", kind: "module", schedule: "0 6 * * *", module: { job: "usage", target: { storageThresholdGb: 8 } } };
  let w = await keyedWorld(READ);
  await mod.setup({});
  let r = await attempt(() => mod.register(watchJob));
  check("avec une cle de lecture au coffre, la veille la recoit, jamais le jeton du compte", r.result?.registered === true && w.cf.secrets.get("CLOUDFLARE_API_TOKEN") === READ && r.result?.access?.CLOUDFLARE_API_TOKEN === "read-only" && r.result?.readKey === undefined, JSON.stringify(r.result ?? r.error?.message));
  r = await attempt(() => mod.register(watchJob));
  check("... une seconde inscription ne repose rien et ne dit rien d'une cle qu'elle n'a pas posee", r.result?.access === undefined && w.cf.secrets.get("CLOUDFLARE_API_TOKEN") === READ, JSON.stringify(r.result));

  w = await keyedWorld(null);
  await mod.setup({});
  r = await attempt(() => mod.register(watchJob));
  check("sans cle de lecture : le jeton du compte, comme avant, et la reponse le dit, avec la fiche", r.result?.registered === true && w.cf.secrets.get("CLOUDFLARE_API_TOKEN") === TOKEN && r.result?.access?.CLOUDFLARE_API_TOKEN === "account" && r.result?.readKey === "missing" && /SETUP\.md#read-key$/.test(r.result?.readKeyProcedure ?? ""), JSON.stringify(r.result ?? r.error?.message));
  // The read-only token is filed afterwards: putting the keys again takes the account's off the clock.
  w.use(READ);
  r = await attempt(() => mod.refreshSecrets());
  check("la cle de lecture rangee apres coup : remettre les cles la pose a la place du jeton du compte", (r.result?.put ?? []).includes("CLOUDFLARE_API_TOKEN") && w.cf.secrets.get("CLOUDFLARE_API_TOKEN") === READ && r.result?.access?.CLOUDFLARE_API_TOKEN === "read-only", JSON.stringify(r.result ?? r.error?.message));
  w.use(BROAD);
  r = await attempt(() => mod.refreshSecrets());
  check("une « cle de lecture » qui peut plus que lire n'est jamais posee comme telle : le jeton du compte, et la raison", w.cf.secrets.get("CLOUDFLARE_API_TOKEN") === TOKEN && r.result?.access?.CLOUDFLARE_API_TOKEN === "account" && r.result?.readKey === "not-bounded", JSON.stringify(r.result));
  w.use("FERME");
  w.cf.secrets.set("CLOUDFLARE_API_TOKEN", READ);
  r = await attempt(() => mod.refreshSecrets());
  check("un coffre ferme : la cle n'est pas remise, ce que l'horloge tenait reste, et c'est dit", (r.result?.missing ?? []).some((m) => /CLOUDFLARE_API_TOKEN \(vault closed\)/.test(m)) && w.cf.secrets.get("CLOUDFLARE_API_TOKEN") === READ && r.result?.readKey === "vault-closed", JSON.stringify(r.result));
}

// ── The watch, played for real ────────────────────────────────────────────
// What the module ships, written where the forge keeps an automation's scripts, next to the
// forge's own ci-context.mjs, and run as the forge runs it: a process of its own, with the
// read-only token and nothing else. The provider is the same in-memory copy, on the loopback.
console.log("\n── Le veilleur, joue pour de vrai : ce que le module livre, lance comme la forge le lance ──");
{
  const shipped = mod.watch();
  const names = shipped.files.map((f) => f.path);
  const here = (...parts) => readFileSync(join(ROOT, "scripts", "clock", "providers", "cloudflare-worker", ...parts), "utf8");
  check("ce que le module livre : le script sous le nom que dit le contrat, et sa lecture des passages", names.join() === `${contract.WATCH_SCRIPT},clock-pulse.mjs` && shipped.files.every((f) => typeof f.content === "string" && f.content.length > 200), names.join());
  check("... la lecture des passages est le fichier meme que lisent le module et son client", shipped.files[1].content === here("watch", "clock-pulse.mjs") && here("index.mjs").includes('from "./watch/clock-pulse.mjs"') && here("api.mjs").includes('from "./watch/clock-pulse.mjs"'));
  check("... il lit ce que le contrat nomme, et dit en mots ce qui le fait alerter", shipped.env.every((n) => Object.values(contract.WATCH_ENV).includes(n)) && shipped.env.includes(contract.WATCH_ENV.token) && shipped.alertsOn.length === 3 && shipped.alertsOn.every((a) => typeof a === "string" && a.length > 10));
  const entry = shipped.files[0].content;
  const imports = shipped.files.flatMap((f) => [...f.content.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]));
  check("le lot se suffit : chaque fichier n'importe que des fichiers du lot, ou celui que la forge pose a cote", imports.length === 2 && imports.every((i) => i === "./ci-context.mjs" || (i.startsWith("./") && names.includes(i.slice(2)))), imports.join(" "));
  check("... la lecture des passages n'importe rien : c'est ce qui la laisse lire par le module ET par le veilleur", !/^import /m.test(shipped.files[1].content));
  check("le script ne nomme aucune forge", !/github|gitlab|\bgh\b/i.test(shipped.files.map((f) => f.content).join("\n")));
  check("le script lit son jeton dans son environnement, le masque, et n'affiche rien par lui-meme", /process\.env\.CLOCK_TOKEN/.test(entry) && /ci\.mask\(token\)/.test(entry) && !/console\.(?:log|error|warn)|process\.std(?:out|err)/.test(entry));
  check("il ne pose qu'une question au fournisseur : celle des passages, la meme que le module", (entry.match(/\bfetch\(/g) ?? []).length === 1 && entry.includes("`${API}/graphql`") && entry.includes("query: QUERY"));
  check("... qui ne porte que sur CE worker, depuis un instant, les passages les plus recents d'abord", /workersInvocationsScheduled\(limit: 50, filter: \{scriptName: \$scriptName, datetime_geq: \$since\}, orderBy: \[datetime_DESC\]\)/.test(shipped.files[1].content));
  // The token goes where this line says, and nowhere else: the line itself is held, whole.
  const ADDRESS = String.raw`return override && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(override) ? ` + "`${override}/client/v4`" + ' : "https://api.cloudflare.com/client/v4";';
  check("une autre adresse que celle du fournisseur n'est prise que sur la boucle locale (recettes)", entry.includes(ADDRESS));

  const dir = join(mkdtempSync(join(tmpdir(), "hv-veilleur-cf-")), "scripts");
  dirs.push(dir);
  mkdirSync(dir, { recursive: true });
  for (const f of [...shipped.files, ...forge.ciFiles()]) writeFileSync(join(dir, f.path), f.content, "utf8");
  const w = await keyedWorld(READ);
  await mod.setup({});
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString("utf8");
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers[k] = v;
    const answer = await w.cf.fetch(`https://api.cloudflare.com${req.url}`, { method: req.method, headers, ...(body ? { body } : {}) });
    res.writeHead(answer.status, { "content-type": "application/json" }).end(await answer.text());
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const summaryFile = join(dir, "..", "resume.md");
  const play = (env) =>
    new Promise((done) => {
      rmSync(summaryFile, { force: true });
      const given = { ...process.env, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost", GITHUB_STEP_SUMMARY: summaryFile, HYPERVIBE_CLOCK_API: `http://127.0.0.1:${server.address().port}`, [contract.WATCH_ENV.token]: READ, [contract.WATCH_ENV.space]: ACC, [contract.WATCH_ENV.id]: "hypervibe-jobs", ...env };
      for (const k of Object.keys(given)) if (given[k] === undefined) delete given[k];
      const child = spawn(process.execPath, [join(dir, contract.WATCH_SCRIPT)], { env: given, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      let out = "";
      let err = "";
      child.stdout.on("data", (c) => (out += c));
      child.stderr.on("data", (c) => (err += c));
      child.on("close", (code) => done({ code, out, err, summary: existsSync(summaryFile) ? readFileSync(summaryFile, "utf8") : "" }));
    });
  const errors = (run) => run.out.split(/\r?\n/).filter((l) => l.startsWith("::error::")).map((l) => l.slice("::error::".length));
  const run = (minutesAgo, status = "success") => ({ datetime: new Date(Date.now() - minutesAgo * 60_000).toISOString(), cron: "* * * * *", status });
  // The watch and the module, on the same clock at the same moment.
  const pairs = [];
  const both = async (env) => {
    const watched = await play(env);
    const reading = await mod.lastRuns();
    pairs.push({ alert: watched.code !== 0, alarms: contract.alarms(reading) });
    return { watched, reading };
  };
  try {
    w.cf.runs = [run(1), run(2), run(3, "scriptThrewException"), run(4)];
    const before = w.cf.requests.length;
    let b = await both();
    check("une horloge qui tourne : le veilleur finit bien, et le dit", b.watched.code === 0 && errors(b.watched).length === 0 && /::notice title=Clock watch::The clock runs: its last run started at /.test(b.watched.out) && b.reading.state === "running", JSON.stringify(b.watched));
    check("... un passage rate parmi d'autres est dit, sans faire echouer le veilleur : cette horloge envoie ses propres alertes", /1 of its 4 runs of the last half hour did not end well/.test(b.watched.out));
    const mine = w.cf.requests.slice(before).filter((q) => q.where.endsWith("/graphql"));
    check("... il n'a pose que la question des passages, au compte et au worker que dit l'automatisme", mine.length === 2 && w.cf.requests.slice(before).every((q) => q.where.endsWith("/graphql")) && JSON.parse(mine[0].body).variables.accountTag === ACC && JSON.parse(mine[0].body).variables.scriptName === "hypervibe-jobs", JSON.stringify(w.cf.requests.slice(before).map((q) => q.where)));
    const carrying = `${b.watched.out}\n${b.watched.err}`.split(/\r?\n/).filter((l) => l.includes(READ));
    check("... son jeton n'apparait que dans la ligne qui demande a la forge de le masquer", carrying.length === 1 && carrying[0] === `::add-mask::${READ}`, carrying.join(" | ").replaceAll(READ, "<jeton>"));
    check("... et le resume du passage dit la meme chose a la personne qui l'ouvre", /^### Clock watch/m.test(b.watched.summary) && /The clock runs/.test(b.watched.summary) && !b.watched.summary.includes(READ));
    // The watch itself fails (it cannot write its summary): never taken for "all is well".
    const mute = await play({ GITHUB_STEP_SUMMARY: join(dir, "nulle-part", "resume.md") });
    check("un veilleur qui echoue de lui-meme, sur une horloge qui tourne : il finit en echec, et le dit", mute.code === 1 && /^The watch itself failed/.test(errors(mute).at(-1) ?? ""), JSON.stringify(errors(mute)));

    w.cf.runs = [run(45), run(46)];
    b = await both();
    check("trois quarts d'heure sans passage : le veilleur echoue, et dit depuis quand", b.watched.code === 1 && errors(b.watched).length === 1 && /^The clock is silent: its last run started at .*, and it runs every minute\.$/.test(errors(b.watched)[0]) && b.reading.state === "silent", JSON.stringify(errors(b.watched)));
    check("... et le resume porte l'alerte", /\*\*Alert\*\*: The clock is silent/.test(b.watched.summary));
    w.cf.runs = [];
    w.cf.invocations = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((m) => ({ sum: { requests: 1, errors: 0 }, dimensions: { datetime: new Date(Date.now() - m * 60_000).toISOString(), status: "success" } }));
    b = await both();
    w.cf.invocations = [];
    check("passages planifies vides, invocations recentes : le veilleur ne crie pas au loup", b.watched.code === 0 && errors(b.watched).length === 0 && /The clock runs: .*read from its invocations/.test(b.watched.out) && b.reading.state === "running" && b.reading.basis === "invocations", JSON.stringify(errors(b.watched)));
    b = await both();
    check("aucun passage du tout : silencieuse, dit sans inventer de date", b.watched.code === 1 && /shows no run of it in the last two hours/.test(errors(b.watched)[0] ?? "") && b.reading.state === "silent", JSON.stringify(errors(b.watched)));
    w.cf.runs = [run(1, "scriptThrewException"), run(2, "exceededResources"), run(3, "scriptThrewException"), run(40)];
    b = await both();
    check("elle tourne et chaque passage de la derniere demi-heure echoue : le veilleur echoue, elle ne sait plus envoyer ses alertes", b.watched.code === 1 && /^The clock runs and none of its 3 runs of the last half hour ended well/.test(errors(b.watched)[0] ?? "") && b.reading.state === "running", JSON.stringify(errors(b.watched)));
    w.cf.runs = [run(1)];
    w.cf.graphqlError = "unknown field";
    b = await both();
    w.cf.graphqlError = null;
    check("une question que le fournisseur ne comprend plus : illisible, le veilleur echoue et le dit", b.watched.code === 1 && /^The clock could not be read at its provider \(Cloudflare answered 200 \(unknown field\)\)/.test(errors(b.watched)[0] ?? "") && b.reading.state === "unknown", JSON.stringify(errors(b.watched)));
    w.cf.unknown = true;
    b = await both();
    w.cf.unknown = false;
    check("un fournisseur en erreur : illisible, jamais « elle tourne » ni « elle se tait »", b.watched.code === 1 && /could not be read/.test(errors(b.watched)[0] ?? "") && b.reading.state === "unknown", JSON.stringify(errors(b.watched)));
    // A run the provider does not say the end of: neither a success nor a failure.
    w.cf.runs = [{ datetime: new Date(Date.now() - 60_000).toISOString(), cron: "* * * * *" }];
    const unqualified = await mod.lastRuns();
    check("un passage dont le fournisseur ne dit pas comment il a fini n'est dit ni reussi ni rate", unqualified.state === "running" && unqualified.runs.length === 1 && unqualified.runs[0].ok === null, JSON.stringify(unqualified.runs));
    // An answer that no longer carries the runs at all: unreadable, never "no run".
    w.cf.runs = null;
    b = await both();
    w.cf.runs = [run(1)];
    check("une reponse qui ne porte plus les passages du tout : illisible, jamais « aucun passage »", b.watched.code === 1 && /^The clock could not be read at its provider \(Cloudflare's answer carries no scheduled run/.test(errors(b.watched)[0] ?? "") && b.reading.state === "unknown", JSON.stringify(errors(b.watched)));
    let r = await play({ [contract.WATCH_ENV.token]: GONE });
    check("un jeton refuse (revoque, expire) : le veilleur echoue, et dit comment on en remet un", r.code === 1 && /refused the watch's token/.test(errors(r)[0] ?? "") && /watch-setup/.test(errors(r)[0] ?? "") && !`${r.out}${r.err}`.split(/\r?\n/).some((l) => l.includes(GONE) && !l.startsWith("::add-mask::")), JSON.stringify(errors(r)));
    r = await play({ [contract.WATCH_ENV.token]: BLIND });
    check("un jeton qui ne lit pas l'analytique : refuse de meme", r.code === 1 && /refused the watch's token \(not authorized/.test(errors(r)[0] ?? ""), JSON.stringify(errors(r)));
    const untouched = w.cf.requests.length;
    r = await play({ [contract.WATCH_ENV.token]: undefined });
    check("sans jeton : le veilleur echoue avant tout appel, et dit qui le pose", r.code === 1 && /has no CLOCK_TOKEN/.test(errors(r)[0] ?? "") && w.cf.requests.length === untouched, JSON.stringify(errors(r)));
    r = await play({ [contract.WATCH_ENV.space]: "pas-un-compte" });
    const noWorker = await play({ [contract.WATCH_ENV.id]: "" });
    check("sans savoir quelle horloge veiller : il echoue de meme, sans appel", r.code === 1 && noWorker.code === 1 && /does not say which clock it watches/.test(errors(r)[0] ?? "") && w.cf.requests.length === untouched, JSON.stringify(errors(r)));
    check("le veilleur ne dit jamais moins que le module : chaque silence, chaque lecture ratee du module est une alerte du veilleur", pairs.length === 8 && pairs.every((p) => p.alarms.length === 0 || p.alert) && pairs.filter((p) => p.alarms.length > 0).length === 5 && pairs.some((p) => !p.alert), JSON.stringify(pairs));
  } finally {
    server.closeAllConnections?.();
    await new Promise((ok) => server.close(() => ok()));
  }
}

// ── Rule 2: no value, ever, in what the clock answers ─────────────────────
console.log("\n── Regle 2 ──");
{
  const all = SAID.join("\n");
  const leaked = [TOKEN, MAIL_KEY, READ, BROAD, BLIND, GONE, SEES_WORKERS, SEES_ZONES, "ancienne-cle-d-administration", "valeur-du-secret-de-recette", "valeur-par-la-facade-de-recette", "valeur-apiKey-de-recette"].filter((v) => all.includes(v));
  check("aucune reponse ne porte un jeton, une cle ou un secret", leaked.length === 0, leaked.join(", "));
}

// ── The sheet never has wrangler run without the vault's key (final review, 4.2) ─────────────
// The module hands wrangler the key from the vault each time it runs it (deploy()); the sheet's
// own commands (the old workers' removal, the live logs) must do the same, or wrangler refuses in
// Claude's shell, or acts with a sign-in left on the machine, which may be another account.
console.log("\n── La fiche ne fait jamais lancer wrangler sans sa cle (revue finale 4.2) ──");
{
  const sheet = readFileSync(join(ROOT, "scripts", "clock", "providers", "cloudflare-worker", "SETUP.md"), "utf8");
  const runs = [...sheet.matchAll(/`([^`\n]*\bwrangler (?:delete|tail|deploy)\b[^`\n]*)`/g)].map((m) => m[1]);
  const bare = runs.filter((cmd) => !/wrangler-env-init\.mjs/.test(cmd.slice(0, cmd.search(/\bwrangler (?:delete|tail|deploy)\b/))));
  check("chaque commande de la fiche qui lance wrangler lit d'abord la cle du coffre, dans la meme commande", runs.length >= 2 && bare.length === 0, `${runs.length} commande(s) ; a nu : ${bare.join(" | ")}`);
  check("... et ne lance wrangler que si la cle vient du coffre ou de l'environnement (HV_ZONE_KEY), jamais avec sa propre session", runs.length >= 2 && runs.every((cmd) => /\{ eval "\$\(node "\$\(dirname "\$CLOCK"\)\/\.\.\/wrangler-env-init\.mjs"\)"; if \[ "\$HV_ZONE_KEY" = vault \] \|\| \[ "\$HV_ZONE_KEY" = env \]; then npx wrangler /.test(cmd) && /^cd "?[^"]+"? && \{/.test(cmd)), runs.join(" | "));
  const module = readFileSync(join(ROOT, "scripts", "clock", "providers", "cloudflare-worker", "index.mjs"), "utf8");
  check("... et le README que le module ecrit dans le dossier de l'horloge ne fait pas lancer wrangler a nu", !/`npx wrangler tail`/.test(module) && /the harness's clock sheet gives that command/.test(module));
}

for (const d of dirs) rmSync(dirname(d), { recursive: true, force: true });
console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) process.exit(1);
