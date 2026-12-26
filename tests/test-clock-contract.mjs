#!/usr/bin/env node
// test-clock-contract.mjs - The clock's contract, its facade, and every clock module this harness
// ships (lot 6 of docs/conception-stack-modulaire.md). The same suite in the three harnesses:
// what differs between them is where the clock's key is kept (scripts/clock/credentials.mjs).

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const CLOCK = join(ROOT, "scripts", "clock");
const load = (...parts) => import(pathToFileURL(join(...parts)).href);
const contract = await load(CLOCK, "contract.mjs");
const stack = await load(ROOT, "scripts", "stack", "contract.mjs");
const facade = await load(CLOCK, "clock.mjs");
const credentials = await load(CLOCK, "credentials.mjs");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${detail})` : ""}`);
}

// ── The contract ──────────────────────────────────────────────────────────
console.log("── Le contrat ──");
const PROVIDER_WORDS = /cloudflare|wrangler|workers\.dev|scaleway|github|\bgh\b|neon|vercel|brevo|resend|supabase/i;
for (const f of ["contract.mjs", "clock.mjs", "credentials.mjs", "cron.mjs", "watch.mjs", "alert-key.mjs"]) {
  const text = readFileSync(join(CLOCK, f), "utf8");
  check(`${f} ne nomme aucun fournisseur`, !PROVIDER_WORDS.test(text), PROVIDER_WORDS.exec(text)?.[0]);
}
{
  const EXPECTED = {
    required: ["limits", "setup", "update", "jobs", "register", "unregister", "putSecret", "lastRuns"],
    // runImage : ajoute le 03/10/2026 (lot 6, etape 5 bis.6), le passage unique d'une image qui
    // remet une copie dans une base neuve. Le tout fige le 04/10/2026 (lot 6, etape 7). retire : ajoute
    // le 29/11/2026, retirer une ancienne horloge entiere (decision de l'auteur).
    optional: ["trigger", "runImage", "retire", "logs", "slots", "pause", "resume", "removeSecret", "refreshSecrets", "renewKeys", "local", "ownResources", "migrate", "watch", "watchAccess", "removeWatchAccess"],
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  check("les verbes du contrat sont ceux qui ont ete arretes (un changement est une decision du plan)", same([...contract.MANAGEMENT.required], EXPECTED.required) && same([...contract.MANAGEMENT.optional], EXPECTED.optional));
  check("deux facons de reveiller", same([...contract.MODELS], ["dispatcher", "triggers"]));
  check("trois sortes de job", same(Object.keys(contract.JOB_KINDS), ["route", "module", "expiry"]));
  check("une sonde dit deploye, absent ou inconnu, jamais autre chose (regle 4)", same([...contract.STATES], ["deployed", "absent", "unknown"]));
  check("le secret des taches d'un projet garde le nom qu'il a sur les horloges deployees", contract.projectSecretName("vitrine-app") === "CRON_SECRET_VITRINE_APP");
  check("une cle emise pour un projet se garde sous le nom que le job declare, suivi du projet : un nom de secret valable, propre a ce projet", contract.issuedSecretName("CLE_DE_SAUVEGARDE", "vitrine-app") === "CLE_DE_SAUVEGARDE_VITRINE_APP" && contract.SECRET_NAME.test(contract.issuedSecretName("CLE_DE_SAUVEGARDE", "vitrine-app")) && contract.issuedSecretName("CLE", "a") !== contract.issuedSecretName("CLE", "b"));
  check(
    "ce qu'un job demande a un passage se compare a ce que l'horloge donne : ce qui depasse est nomme, un plafond absent convient a tout",
    same(contract.needsUnmet({ seconds: 600, calls: 1000, cpuMs: 60000 }, { calls: 50, cpuMs: 10, seconds: 900 }), ["calls", "cpuMs"]) &&
      contract.needsUnmet({ seconds: 600, calls: 1000, cpuMs: 60000 }, { calls: null, cpuMs: null, seconds: 900 }).length === 0 &&
      same(contract.needsUnmet({ seconds: 901 }, { seconds: 900 }), ["seconds"]) &&
      contract.needsUnmet({ seconds: 900 }, { seconds: 900 }).length === 0 &&
      contract.needsUnmet(undefined, { seconds: 900 }).length === 0 &&
      contract.needsUnmet({ calls: 5 }, undefined).length === 0,
  );
  // Fige le 04/10/2026 (lot 6, etape 7) : un verbe, une regle ou une liste ne change plus que par
  // une decision ecrite au plan, avec chaque module et cette recette dans le meme changement.
  const texteDuContrat = readFileSync(join(CLOCK, "contract.mjs"), "utf8");
  check("le contrat est fige, et dit depuis quand", /^\/\/ FROZEN on 04\/10\/2026/m.test(texteDuContrat) && !/PROVISIONAL/.test(texteDuContrat));
  // Decision 4 of the pass before lot 9 (final review 4.15 c): the alert channel carries the
  // language of its alerts, an amendment dated in the contract's header.
  check(
    "le contrat dit son amendement du 23/10/2026 (decision 4) : le canal d'alerte porte la langue de ses alertes, parmi une liste figee dont la premiere vaut pour un canal qui n'en nomme aucune",
    /^\/\/ AMENDED on 23\/10\/2026 \(decision 4 of the pass before lot 9/m.test(texteDuContrat) && same([...contract.ALERT_LANGUAGES], ["fr", "en"]) && Object.isFrozen(contract.ALERT_LANGUAGES) && /emailProvider\?: string, lang\?: string\}\}\):/.test(texteDuContrat),
  );
  check(
    "le contrat est fige : les etats d'un passage, les raisons d'un statut, les jobs des modules, ce qu'une horloge fait d'elle-meme, le chemin des routes",
    same([...contract.RUN_STATES], ["running", "silent", "idle", "unknown"]) &&
      same([...contract.STATUS_REASONS], ["no-key", "refused", "unreachable", "no-account", "absent", "behind", "ahead", "held-elsewhere"]) &&
      same([...contract.MODULE_JOBS], ["snapshot", "usage"]) &&
      same(Object.keys(contract.IMPLICIT), ["catchUp", "retries", "overlap"]) &&
      contract.ROUTE_PREFIX === "/api/cron/",
  );
  check("ce qu'une cle tenue par l'horloge peut atteindre se dit en un mot : le projet du job, ou le compte entier (regle 3)", same([...contract.REACHES], ["project", "account"]));
  // Rule 1: what a watchdog runs and reads, the same whatever the clock and whatever the forge.
  check("le script d'un veilleur a un nom, le meme quelle que soit l'horloge", contract.WATCH_SCRIPT === "clock-watch.mjs");
  check("ce qu'il lit : une cle, ou vit l'horloge, et depuis quand regarder", same(Object.keys(contract.WATCH_ENV), ["token", "space", "id", "since", "every"]) && Object.values(contract.WATCH_ENV).every((n) => /^CLOCK_[A-Z_]+$/.test(n)) && new Set(Object.values(contract.WATCH_ENV)).size === 5);
  const alarms = (answer) => contract.alarms(answer).join();
  check("un veilleur alerte sur le silence et sur l'illisible, jamais sur « rien n'etait du » ni sur une horloge qui tourne", alarms({ state: "silent" }) === "silent" && alarms({ state: "unknown" }) === "unknown" && alarms({ state: "idle" }) === "" && alarms({ state: "running" }) === "");
  check("... sur une tache en retard, quoi que dise le pouls (une horloge a declencheurs)", alarms({ state: "running", late: [{ job: "vitrine/hebdo", lastAt: null, everySeconds: 604800 }] }) === "late" && alarms({ state: "silent", late: [{ job: "vitrine/digest" }] }) === "silent,late" && alarms({ state: "running", late: [] }) === "");
  check("... et une reponse qu'il ne sait pas lire n'est jamais « tout va bien »", alarms({ state: "ok" }) === "unknown" && alarms({}) === "unknown" && alarms(null) === "unknown" && alarms(undefined) === "unknown");
}

// ── The form of a job ─────────────────────────────────────────────────────
console.log("\n── La forme d'un job ──");
const route = { project: "vitrine", task: "digest", kind: "route", schedule: "0 8 * * *", url: "https://vitrine.example/api/cron/digest", secrets: ["CRON_SECRET_VITRINE"] };
const problemsOf = (patch) => contract.jobProblems({ ...route, ...patch });
check("une route bien formee passe", contract.jobProblems(route).length === 0, contract.jobProblems(route).join("; "));
check("une route en http est refusee", problemsOf({ url: "http://vitrine.example/api/cron/digest" }).length > 0);
check("une route qui n'est pas celle de la tache est refusee", problemsOf({ url: "https://vitrine.example/api/cron/autre" }).length > 0);
check("une adresse qui porte un identifiant ou un parametre est refusee (regle 2)", problemsOf({ url: "https://u:p@vitrine.example/api/cron/digest" }).length > 0 && problemsOf({ url: "https://vitrine.example/api/cron/digest?key=x" }).length > 0);
check("une route appartient a un projet (regle 6)", problemsOf({ project: null }).length > 0);
check("un nom de tache non kebab est refuse", problemsOf({ task: "Digest" }).length > 0);
check("une planification a quatre champs est refusee", problemsOf({ schedule: "0 8 * *" }).length > 0);
check("une sorte inconnue est refusee", problemsOf({ kind: "ping" }).length > 0);
check("les secrets se declarent par leur NOM", problemsOf({ secrets: ["cron_secret"] }).length > 0);
{
  const backup = { project: "vitrine", task: "backup", kind: "module", schedule: "0 3 1,15 * *", module: { capability: "db", job: "snapshot", target: { databaseId: "db-1" } } };
  check("la sauvegarde d'une base, job apporte par son module, passe", contract.jobProblems(backup).length === 0, contract.jobProblems(backup).join("; "));
  check("un job de module inconnu est refuse", contract.jobProblems({ ...backup, module: { capability: "db", job: "export" } }).length > 0);
  const watch = { project: null, task: "quotas", kind: "module", schedule: "0 6 * * *", module: { job: "usage" } };
  check("la veille des quotas, job du compte, n'a ni projet ni capacite (elle lit tous les modules)", contract.jobProblems(watch).length === 0, contract.jobProblems(watch).join("; "));
  check("la veille d'une capacite nommee n'est pas celle du compte", contract.jobProblems({ ...watch, module: { capability: "db", job: "usage" } }).length > 0);
  const expiry = { project: "vitrine", task: "rappel-base", kind: "expiry", schedule: "0 7 * * *", expiresAt: "2027-09-30T00:00:00Z", what: "db-connection" };
  check("un rappel d'echeance passe", contract.jobProblems(expiry).length === 0, contract.jobProblems(expiry).join("; "));
  check("un rappel sans date ou sans projet est refuse", contract.jobProblems({ ...expiry, expiresAt: "bientot" }).length > 0 && contract.jobProblems({ ...expiry, project: null }).length > 0);
  check("un job se designe par son projet et sa tache (regle 6)", contract.jobKey(route) === "vitrine/digest" && contract.jobKey(watch) === "*/quotas");
}

// ── What a module declares ────────────────────────────────────────────────
console.log("\n── Ce qu'un module declare ──");
const goodMeta = {
  capability: "clock",
  provider: "faux",
  displayName: "Faux",
  secret: { item: "FAUX", field: "key", env: [], label: "la cle du faux" },
  model: "dispatcher",
  minIntervalSeconds: 60,
  timezones: false,
  runsCode: true,
  region: null,
  narrowestAccess: "clock",
  costs: { checked: "2026-09-30", source: "https://faux.example/prix", free: "tout", billedWhen: ["jamais"], prices: [], options: [] },
  implicit: { catchUp: "jamais", retries: "non", overlap: "saute" },
  unsupported: { logs: "Lire les journaux dans la console du faux.", migrate: "Rien a reprendre : cette horloge n'a pas de forme plus ancienne.", runImage: "Cette horloge ne lance aucune image.", retire: "Rien a retirer : ce faux ne vit chez aucun fournisseur." },
  notApplicable: ["inventory", "snapshot", "remove"],
};
check("une declaration complete passe", contract.metaProblems(goodMeta).length === 0, contract.metaProblems(goodMeta).join("; "));
check("un module qui ne dit pas comment il reveille est refuse", contract.metaProblems({ ...goodMeta, model: "cron" }).length > 0);
check("une cle du compte entier sans la marche a suivre est refusee (regle 3)", contract.metaProblems({ ...goodMeta, narrowestAccess: "account" }).length > 0);
check("ce que le fournisseur fait de lui-meme doit etre dit", contract.metaProblems({ ...goodMeta, implicit: { catchUp: "jamais" } }).length > 0);
check("une horloge sans cle a elle (celle d'une forge) le declare", contract.metaProblems({ ...goodMeta, secret: null }).length === 0);
check("ce que l'horloge garde pour elle se nomme par un element du coffre, ou rien", contract.metaProblems({ ...goodMeta, keeps: { item: "FAUX_HORLOGE", label: "la cle de l'horloge" } }).length === 0 && contract.metaProblems({ ...goodMeta, keeps: null }).length === 0 && contract.metaProblems({ ...goodMeta, keeps: { item: "FAUX_HORLOGE" } }).length > 0);
check(
  "une cle qui ne fait que lire, quand c'est la personne qui la fait, se declare comme la cle de gestion (regle 3)",
  contract.metaProblems({ ...goodMeta, readSecret: { item: "FAUX", field: "read_key", env: [], label: "la cle de lecture du faux" } }).length === 0 && contract.metaProblems({ ...goodMeta, readSecret: { item: "FAUX", label: "sans champ" } }).length > 0 && contract.metaProblems({ ...goodMeta, readSecret: null }).length > 0,
);

// ── A schedule, read ──────────────────────────────────────────────────────
console.log("\n── Une planification, lue ──");
{
  const cron = await load(CLOCK, "cron.mjs");
  const gaps = (expr) => cron.scheduleGaps(expr);
  check("chaque minute : un passage toutes les 60 secondes", gaps("* * * * *").min === 60 && gaps("* * * * *").max === 60);
  check("un pas de cinq minutes se lit, un pas de quatre aussi (c'est au module de dire s'il le tient)", gaps("*/5 * * * *").min === 300 && gaps("*/4 * * * *").min === 240);
  check("deux minutes qui se suivent dans une liste : l'ecart le plus court est le leur", gaps("0,2 0 * * *").min === 120 && gaps("0,2 0 * * *").max === 86280);
  check("le 1er et le 15 : de 14 a 17 jours entre deux passages", gaps("0 3 1,15 * *").min === 14 * 86400 && gaps("0 3 1,15 * *").max === 17 * 86400);
  check("une date qui n'existe pas ne passe jamais, et ce n'est pas une erreur de forme", gaps("0 0 31 2 *").runs === 0 && gaps("0 0 31 2 *").problem === undefined && gaps("0 0 31 2 *").min === null);
  check("un 29 fevrier passe une fois en quatre ans : aucun ecart a dire", gaps("0 0 29 2 *").runs === 1 && gaps("0 0 29 2 *").max === null);
  check("les deux jours restreints : l'un OU l'autre suffit (la regle habituelle)", cron.isDue(cron.parseSchedule("0 9 1 * 1"), new Date(Date.UTC(2028, 0, 3, 9, 0))) && gaps("0 9 1 * 1").min === 86400);
  check("un seul jour restreint decide seul", !cron.isDue(cron.parseSchedule("0 9 * * 1"), new Date(Date.UTC(2028, 0, 4, 9, 0))) && gaps("0 9 * * 1").min === 7 * 86400);
  check("un nom de jour, quatre champs, une minute hors bornes : un probleme dit, jamais un horaire devine", ["0 8 * * MON", "0 8 * *", "61 * * * *", "*/0 * * * *", "5-1 * * * *"].every((e) => typeof gaps(e).problem === "string" && typeof cron.parseSchedule(e).problem === "string"));
}

// ── Every module this harness ships ───────────────────────────────────────
console.log("\n── Chaque module livre tient le contrat ──");
{
  const dir = join(CLOCK, "providers");
  const shipped = existsSync(dir) ? readdirSync(dir).filter((n) => existsSync(join(dir, n, "index.mjs"))) : [];
  if (!shipped.length) console.log("     (aucun module livre dans ce harnais pour l'instant)");
  for (const name of shipped) {
    const mod = await load(dir, name, "index.mjs");
    const problems = [...stack.assertModule(mod, contract.MANAGEMENT), ...contract.metaProblems(mod.meta), ...stack.costProblems(mod.meta?.costs)];
    check(`${name} : verbes, declarations et couts`, problems.length === 0, problems.join(" | "));
    check(`${name} : sa fiche de mise en place existe`, existsSync(join(dir, name, "SETUP.md")));
    check(`${name} : le dossier porte le nom du fournisseur`, mod.meta?.provider === name);
    // What a refusal hands the person: the module's own sheet, by its path from the harness
    // root, at a section that exists. A bare "SETUP.md#x" leads a skill nowhere.
    const sources = readdirSync(join(dir, name)).filter((f) => f.endsWith(".mjs")).map((f) => readFileSync(join(dir, name, f), "utf8")).join("\n");
    const sheet = existsSync(join(dir, name, "SETUP.md")) ? readFileSync(join(dir, name, "SETUP.md"), "utf8") : "";
    const cited = [...new Set([...sources.matchAll(/\$\{SETUP\}#([a-z0-9-]+)/g)].map((m) => m[1]))];
    const lost = cited.filter((a) => !sheet.includes(`{#${a}}`));
    check(`${name} : chaque marche a suivre pointe vers une section de sa fiche`, cited.length > 0 && lost.length === 0, lost.join(", "));
    check(
      `${name} : ... par le chemin de la fiche depuis la racine du harnais, jamais un nom nu`,
      sources.includes(`const SETUP = "scripts/clock/providers/${name}/SETUP.md";`) && !/["'`]SETUP\.md[#"'`]/.test(sources),
    );
    // Rule 1: every module answers for its watch. Either it ships one, with the key it reads with
    // (and what it runs reads the clock through the very file the module reads it with), or it
    // says why not, in its own sheet.
    const ships = typeof mod.watch === "function";
    if (ships) {
      const bundle = mod.watch();
      const names = bundle.files.map((f) => f.path);
      check(`${name} : son veilleur est livre avec la cle qu'il lit (regle 1, regle 3)`, typeof mod.watchAccess === "function" && names.includes(contract.WATCH_SCRIPT) && names.every((n) => /^[a-z0-9-]+\.mjs$/.test(n)) && new Set(names).size === names.length, names.join());
      check(`${name} : ... il ne lit que ce que le contrat nomme, et dit en mots ce qui le fait alerter`, bundle.env.length > 0 && bundle.env.every((n) => Object.values(contract.WATCH_ENV).includes(n)) && bundle.env.includes(contract.WATCH_ENV.token) && bundle.alertsOn.length > 0);
      check(`${name} : ... ce qu'il lit des passages est le fichier meme par lequel le module les lit`, names.includes("clock-pulse.mjs") && existsSync(join(dir, name, "watch", "clock-pulse.mjs")) && sources.includes('from "./watch/clock-pulse.mjs"'));
      check(`${name} : ... et sa fiche a la section du veilleur`, sheet.includes("{#watch}"));
    } else {
      const why = mod.meta?.unsupported ?? {};
      check(`${name} : sans veilleur, il dit pourquoi dans sa fiche, pour le veilleur comme pour sa cle (regle 1)`, ["watch", "watchAccess", "removeWatchAccess"].every((v) => why[v] === `scripts/clock/providers/${name}/SETUP.md#watch`) && sheet.includes("{#watch}"), JSON.stringify(why));
    }
    const said = await facade.runCli(["requirements"], { module: mod, credential: () => null });
    check(
      `${name} : la facade rend ce meme chemin, et la cle sous sa forme a elle`,
      said.out.setup === `scripts/clock/providers/${name}/SETUP.md` && (said.out.credential === null || typeof said.out.credential?.label === "string") && Array.isArray(said.out.clis) && Array.isArray(said.out.secrets),
      JSON.stringify(said.out),
    );
    // What it needs, as every capability says it (amended on 17/10/2026, lot 8 step 8e): its command
    // lines, and its management key with what that key must be allowed, in the provider's words or
    // in plain words, with the section of its sheet that says how.
    const needs = mod.requirements();
    const keyOk = (s) => typeof s?.item === "string" && ((Array.isArray(s.rights) && s.rights.length > 0 && s.rights.every((r) => typeof r === "string" && r.trim())) || (typeof s.need === "string" && s.need.trim().length > 0)) && typeof s.procedure === "string" && s.procedure.startsWith(`scripts/clock/providers/${name}/SETUP.md#`) && sheet.includes(`{#${s.procedure.split("#")[1]}}`);
    check(`${name} : ce qu'il lui faut, comme toute capacite : ses lignes de commande, sa cle et ce qu'elle doit pouvoir, avec sa section (8e)`, Array.isArray(needs.clis) && needs.clis.every((c) => typeof c?.name === "string" && c.name.length > 0) && Array.isArray(needs.secrets) && needs.secrets.every(keyOk), JSON.stringify(needs));
    check(`${name} : ... et la cle qu'il y nomme est celle qu'il declare, jamais une autre`, needs.secrets.every((s) => s.item === mod.meta.secret?.item), JSON.stringify(needs.secrets));
  }
}

// ── The forge account the harness's own repositories live in ──────────────
{
  // The clock's watch lives in the account the forge's MODULE names as the harness's own
  // (homeAccount, lot 7, 5d). An organisation's administrator's harness hands it the
  // organisation's account (scripts/forge/credentials.mjs, forgeOptions: the module's item and
  // account field, the environment first, as the administrator's other gestures read it); a
  // person's harness and a collaborator's hand it none, and the account signed in is theirs.
  const forgeCredentials = await load(ROOT, "scripts", "forge", "credentials.mjs");
  const secret = (await load(ROOT, "scripts", "forge", "providers", "github", "index.mjs")).meta.secret;
  const vault = (code) => () => {
    throw Object.assign(new Error("vault"), { code });
  };
  const accountOf = (readVault, env = {}) => {
    try {
      return { answered: forgeCredentials.forgeOptions(secret, { readVault, env }).account?.() };
    } catch (e) {
      return { code: e?.code, message: e?.message };
    }
  };
  if (forgeCredentials.IDENTITY === "organisation") {
    check("le compte de l'organisation a la forge se lit la ou les gestes de l'administrateur le lisent, l'environnement d'abord : le veilleur de l'horloge vit dans ce compte", accountOf(vault(stack.EXIT.LOCKED), { [`HV_${secret.item}_ACCOUNT`]: "atelier-de-recette" }).answered === "atelier-de-recette");
    check("... puis le coffre", accountOf((item, field) => (item === secret.item && field === secret.accountField ? "atelier-du-coffre" : null)).answered === "atelier-du-coffre");
    const closed = [accountOf(vault(stack.EXIT.LOCKED)), accountOf(vault(stack.EXIT.EXPIRED))];
    check("un coffre ferme sort sous son propre code (2, 3), jamais comme « pas d'organisation » : le veilleur atterrirait dans le compte de la personne", closed[0].code === stack.EXIT.LOCKED && closed[1].code === stack.EXIT.EXPIRED, JSON.stringify(closed));
    const unfiled = [accountOf(vault(stack.EXIT.NOT_FOUND)), accountOf(vault(stack.EXIT.FIELD_NOT_FOUND))];
    check("un compte pas encore range : 7, avec la skill qui le range, jamais le compte de la personne", unfiled.every((x) => x.code === stack.EXIT.NOT_CONFIGURED && /\/start/.test(x.message ?? "")), JSON.stringify(unfiled));
    check("toute autre panne du coffre est une erreur, jamais un compte devine", accountOf(vault(stack.EXIT.ERROR)).code === stack.EXIT.ERROR);
  } else {
    check("un harnais sans organisation ne nomme aucun compte de la forge : celui qui est connecte est le sien", accountOf(vault(stack.EXIT.LOCKED), { [`HV_${secret.item}_ACCOUNT`]: "atelier-de-recette" }).answered === undefined);
  }
  const forgeFacade = await load(ROOT, "scripts", "forge", "forge.mjs");
  check("... et rien d'autre ne le dit a la place du module : ni fichier a cote de lui, ni fonction de la facade", !existsSync(join(ROOT, "scripts", "forge", "providers", "github", "home-account.mjs")) && typeof forgeFacade.homeAccount === "undefined");
}

// ── The facade, with a fake module ────────────────────────────────────────
console.log("\n── La facade, avec un faux module ──");
function fakeClock() {
  const jobs = new Map();
  const secrets = new Map();
  const calls = [];
  const mod = {
    meta: goodMeta,
    configure(ctx) {
      calls.push(["configure"]);
      mod.ctx = ctx;
    },
    requirements: () => ({ clis: [], secrets: [], setup: "ailleurs.md", credential: "a-ma-facon" }),
    status: async () => ({ connected: true, account: "compte-1", state: "deployed", upToDate: true }),
    // (the facade adds what the module is to this answer: checked below)
    quotas: async () => ({ runs: 0 }),
    rules: async () => ({ lines: [] }),
    subprocessor: async () => ({ key: "faux", entry: {} }),
    limits: async () => ({ plan: "gratuit", checked: "2026-09-30", model: "dispatcher", minIntervalSeconds: 60, perRun: null, triggers: null, monthly: null, sources: [] }),
    setup: async (o) => (calls.push(["setup", o]), { state: o.dryRun ? "would-create" : "created", deployed: !o.dryRun, reasons: [], alert: o.alert ? "set" : "missing" }),
    update: async (o) => (calls.push(["update", o]), { behind: true, updated: !o.dryRun, reasons: [] }),
    jobs: async ({ project } = {}) => [...jobs.values()].filter((j) => !project || j.project === project),
    register: async (job, o) => {
      calls.push(["register", job.task]);
      if (!o.dryRun) jobs.set(contract.jobKey(job), job);
      return { registered: !o.dryRun, job, replaced: false };
    },
    unregister: async (j) => ({ removed: jobs.delete(contract.jobKey(j)) }),
    putSecret: async (name, value) => {
      calls.push(["putSecret", name]);
      const replaced = secrets.has(name);
      secrets.set(name, value);
      return { put: true, replaced };
    },
    removeSecret: async (name) => ({ removed: secrets.delete(name) }),
    refreshSecrets: async () => (calls.push(["refreshSecrets"]), { put: [...secrets.keys()], missing: [] }),
    renewKeys: async (j) => (calls.push(["renewKeys", j]), { renewed: ["CLE_EMISE"], keysExpireAt: "2027-10-01T00:00:00.000Z", retired: 1, confirmed: true }),
    local: async () => ({ heldHere: false, behind: null, reasons: [] }),
    ownResources: () => [{ kind: "faux-declencheur", name: "horloge-du-compte" }],
    lastRuns: async () => ({ runs: [], everySeconds: 60, alertAfterSeconds: 10800, source: "faux", state: "unknown" }),
    trigger: async () => ({ started: true, at: "2026-09-30T00:00:00Z" }),
    slots: async () => ({ used: jobs.size, max: null, left: null, what: "un passage" }),
    pause: async () => ({ enabled: false }),
    resume: async () => ({ enabled: true }),
    // Rule 1: what a watch runs, and the key it reads with (a secret: never printed).
    watch: () => ({ files: [{ path: contract.WATCH_SCRIPT, content: "// ce que le veilleur du faux fait tourner\n" }], env: Object.values(contract.WATCH_ENV), alertsOn: ["le faux se tait"] }),
    watchAccess: async (o = {}) => {
      calls.push(["watchAccess", o]);
      const identifiers = [{ name: contract.WATCH_ENV.space, value: "compte-1", secret: false }, { name: contract.WATCH_ENV.id, value: "horloge-du-compte", secret: false }];
      const made = !o.inspect && (o.rotate || !mod.watchKey);
      if (made) mod.watchKey = `cle-de-lecture-du-faux-${calls.length}`;
      return {
        scope: "compte-1",
        existing: !made && Boolean(mod.watchKey),
        expiresAt: null,
        previousKeys: 0,
        identifiers,
        variables: made ? [{ name: contract.WATCH_ENV.token, value: mod.watchKey, secret: true }, ...identifiers] : [],
        takeBack: async () => {
          calls.push(["takeBack"]);
          mod.watchKey = null;
        },
      };
    },
    removeWatchAccess: async (o = {}) => (calls.push(["removeWatchAccess", o]), { removed: [], kept: [] }),
  };
  return { mod, jobs, secrets, calls };
}
{
  const fake = fakeClock();
  check("le faux module tient lui-meme le contrat", stack.assertModule(fake.mod, contract.MANAGEMENT).length === 0, stack.assertModule(fake.mod, contract.MANAGEMENT).join(" | "));
  const run = (argv, extra = {}) => facade.runCli(argv, { module: fake.mod, credential: () => "cle", checkAddress: async () => ({ checked: true, owned: true }), ...extra });
  {
    // The sheet and the credential are the facade's to say: a module that answered them in its
    // own way (a bare file name, a sentence) would lead every skill to a path that does not exist.
    const q = await run(["requirements"]);
    check("la fiche et la cle sont dites par la facade : un module ne les remplace pas", q.code === 0 && q.out.setup !== "ailleurs.md" && q.out.credential?.label === goodMeta.secret.label && Array.isArray(q.out.clis) && q.out.clis.length === 0, JSON.stringify(q.out));
  }

  {
    // What the module is goes with where its clock stands: a skill branches on it without naming a
    // provider (a clock that only calls routes takes no backup, no watch, no alert address).
    const s = await run(["status"]);
    const q = await run(["requirements"]);
    check("la facade dit ce que le module est, avec son etat et avec ce qu'il lui faut", s.code === 0 && s.out.runsCode === goodMeta.runsCode && s.out.model === goodMeta.model && s.out.state === "deployed" && q.out.runsCode === goodMeta.runsCode, JSON.stringify(s.out));
    const routesOnly = { ...fake.mod, meta: { ...goodMeta, runsCode: false } };
    const t = await facade.runCli(["status"], { module: routesOnly, credential: () => "cle" });
    check("... et une horloge qui n'appelle que des routes est dite telle", t.code === 0 && t.out.runsCode === false, JSON.stringify(t.out));
  }

  let r = await run(["register"], { stdin: JSON.stringify(route) });
  check("un job bien forme s'inscrit, et la reponse dit le controle de son adresse", r.code === 0 && r.out.registered === true && r.out.address?.owned === true && fake.jobs.size === 1, JSON.stringify(r.out));
  r = await run(["register"], { stdin: JSON.stringify({ ...route, task: "purge", url: "https://ailleurs.example/api/cron/purge" }), checkAddress: async () => ({ checked: true, owned: false }) });
  check("une adresse qui n'est pas celle du site du projet est refusee, rien n'est inscrit (regle 5)", r.code === 1 && fake.jobs.size === 1 && !fake.calls.some(([v, t]) => v === "register" && t === "purge"), JSON.stringify(r.out));
  r = await run(["register"], { stdin: JSON.stringify({ ...route, task: "rapport", url: "https://vitrine.example/api/cron/rapport" }), checkAddress: async () => ({ checked: false, reason: "aucune cle de l'hebergeur ici" }) });
  check("une adresse invérifiable ici est dite, jamais devinee", r.code === 0 && r.out.address?.checked === false && /cle/.test(r.out.address?.reason ?? ""), JSON.stringify(r.out));
  const registers = () => fake.calls.filter(([v]) => v === "register").length;
  const before = registers();
  r = await run(["register"], { stdin: JSON.stringify({ ...route, url: "http://vitrine.example/api/cron/digest" }) });
  check("un job mal forme est refuse avant tout appel au module", r.code === 1 && registers() === before && Array.isArray(r.out.reason), JSON.stringify(r.out));
  {
    // Rule 6: the project's routes follow its site to a new domain (lot 8, step 5b, S15).
    const f = fakeClock();
    const go = (argv, extra = {}) => facade.runCli(argv, { module: f.mod, credential: () => "cle", ...extra });
    // The host says which addresses are the site's: its address at the host, and its new domain.
    const own = async (st, job) => ({ checked: true, owned: ["vitrine.hote.test", "vitrine.fr"].includes(new URL(job.url).host) });
    f.jobs.set("vitrine/digest", { project: "vitrine", task: "digest", kind: "route", schedule: "0 8 * * *", url: "https://vitrine.hote.test/api/cron/digest", secrets: ["CRON_SECRET_VITRINE"], enabled: false, confirmed: true, holds: [{ secret: "CRON_SECRET_VITRINE", reaches: "project" }] });
    f.jobs.set("vitrine/purge", { project: "vitrine", task: "purge", kind: "route", schedule: "0 3 * * *", url: "https://autre-site.hote.test/api/cron/purge" });
    f.jobs.set("vitrine/sauvegarde", { project: "vitrine", task: "sauvegarde", kind: "module", schedule: "0 2 * * *", module: { capability: "db", job: "snapshot" } });
    f.jobs.set("autre/digest", { project: "autre", task: "digest", kind: "route", schedule: "0 8 * * *", url: "https://vitrine.hote.test/api/cron/digest" });
    let t = await go(["retarget", "--project", "vitrine", "--to-origin", "https://vitrine.fr", "--dry-run"], { checkAddress: own });
    check("retarget a blanc : dit ce qui bougerait, rien ne bouge", t.code === 0 && t.out.changed.length === 1 && f.jobs.get("vitrine/digest").url === "https://vitrine.hote.test/api/cron/digest", JSON.stringify(t.out));
    t = await go(["retarget", "--project", "vitrine", "--to-origin", "https://vitrine.fr"], { checkAddress: own });
    const moved = f.jobs.get("vitrine/digest");
    check("les routes du projet suivent son nouveau domaine : chemin, horaire, secrets et etat gardes, rien de la liste reinscrit (regle 6)", t.code === 0 && t.out.changed.length === 1 && moved.url === "https://vitrine.fr/api/cron/digest" && moved.schedule === "0 8 * * *" && moved.secrets?.[0] === "CRON_SECRET_VITRINE" && moved.enabled === false && !("confirmed" in moved) && !("holds" in moved), JSON.stringify(t.out));
    check("... une adresse que l'hebergeur ne dit pas du site n'est jamais touchee, et elle est dite", f.jobs.get("vitrine/purge").url === "https://autre-site.hote.test/api/cron/purge" && t.out.kept.some((k) => k.task === "purge"));
    check("... ni une tache de module, ni une tache d'un autre projet", f.jobs.get("vitrine/sauvegarde").url === undefined && f.jobs.get("autre/digest").url === "https://vitrine.hote.test/api/cron/digest");
    f.jobs.set("vitrine/rapport", { project: "vitrine", task: "rapport", kind: "route", schedule: "0 9 * * 1", url: "https://vitrine.hote.test/api/cron/rapport" });
    const unsure = await go(["retarget", "--project", "vitrine", "--to-origin", "https://vitrine.fr"], { checkAddress: async () => ({ checked: false, reason: "aucune cle de l'hebergeur ici" }) });
    check("... une adresse inverifiable ici n'est pas touchee : gardee, avec sa raison", unsure.code === 0 && unsure.out.changed.length === 0 && f.jobs.get("vitrine/rapport").url === "https://vitrine.hote.test/api/cron/rapport" && unsure.out.kept.some((k) => k.task === "rapport" && /cle/.test(k.why)), JSON.stringify(unsure.out));
    const notYet = await go(["retarget", "--project", "vitrine", "--to-origin", "https://pas-encore.fr"], { checkAddress: async (st, job) => ({ checked: true, owned: new URL(job.url).host === "vitrine.hote.test" }) });
    check("... un domaine que l'hebergeur ne sert pas encore : la tache reste ou elle etait, l'echec est dit (1)", notYet.code === 1 && f.jobs.get("vitrine/rapport").url === "https://vitrine.hote.test/api/cron/rapport" && notYet.out.failed.some((x) => x.task === "rapport") && /rapport/.test(notYet.out.error ?? ""), JSON.stringify(notYet.out));
    const bad = await Promise.all([["retarget", "--to-origin", "https://vitrine.fr"], ["retarget", "--project", "vitrine", "--to-origin", "http://vitrine.fr"], ["retarget", "--project", "vitrine", "--to-origin", "https://vitrine.fr/api"]].map((a) => go(a, { checkAddress: own })));
    check("... sans projet, en http ou avec un chemin : refuse, rien ne bouge", bad.every((x) => x.code === 1) && f.jobs.get("vitrine/rapport").url === "https://vitrine.hote.test/api/cron/rapport", JSON.stringify(bad.map((x) => x.out.error)));
  }
  r = await run(["register", "vitrine"], { stdin: JSON.stringify(route) });
  check("register ne prend rien en argument", r.code === 1);
  r = await run(["register"], { stdin: "ceci n'est pas du JSON" });
  check("un job illisible est refuse", r.code === 1);
  r = await run(["register", "--dry-run"], { stdin: JSON.stringify({ ...route, task: "essai", url: "https://vitrine.example/api/cron/essai" }) });
  check("--dry-run ne change rien", r.code === 0 && r.out.registered === false && !fake.jobs.has("vitrine/essai"));
  {
    // A flag is never another flag's value, and never written with `=`: read as they were, both
    // meant "no blank run", and the run was real (the guard lets a blank run through on the flag).
    const setups = () => fake.calls.filter(([v]) => v === "setup").length;
    const n = setups();
    let q = await run(["setup", "--recipient", "--dry-run"]);
    check("un drapeau donne en valeur d'un autre est refuse, rien n'est lance (--recipient --dry-run)", q.code === 1 && setups() === n && /takes a value, and/.test(q.out.error ?? ""), JSON.stringify(q.out));
    q = await run(["setup", "--dry-run=false"]);
    check("... un drapeau sans valeur ecrit avec = aussi (--dry-run=false)", q.code === 1 && setups() === n && /takes no value/.test(q.out.error ?? ""), JSON.stringify(q.out));
    q = await run(["setup", "--recipient=a@b.test", "--sender", "a@b.test"]);
    check("... un drapeau et sa valeur sont deux mots (--recipient=...)", q.code === 1 && setups() === n && /two words/.test(q.out.error ?? ""), JSON.stringify(q.out));
    q = await run(["setup", "--", "--dry-run"]);
    check("... et rien ne passe apres un -- seul", q.code === 1 && setups() === n, JSON.stringify(q.out));
    q = await run(["setup", "--dry-run"]);
    check("... un essai a blanc bien ecrit reste un essai a blanc", q.code === 0 && fake.calls.filter(([v, o]) => v === "setup" && o?.dryRun === true).length === 1 && setups() === n + 1, JSON.stringify(q.out));
  }

  const VALUE = "valeur-de-recette-qui-ne-doit-pas-ressortir";
  r = await run(["put-secret", "CRON_SECRET_VITRINE"], { stdin: `${VALUE}\n` });
  check("un secret arrive par l'entree standard, la fin de ligne du tube en moins", r.code === 0 && fake.secrets.get("CRON_SECRET_VITRINE") === VALUE, JSON.stringify(r.out));
  check("la valeur ne ressort jamais (regle 2)", !JSON.stringify(r.out).includes(VALUE));
  r = await run(["put-secret", "CRON_SECRET_VITRINE"], { stdin: `${VALUE}\n` });
  check("une rotation remplace le secret deja pose, et le dit", r.code === 0 && r.out.replaced === true);
  const puts = fake.calls.filter(([v]) => v === "putSecret").length;
  r = await run(["put-secret", "CRON_SECRET_VITRINE", VALUE]);
  check("une valeur en argument est refusee, rien n'est ecrit", r.code === 1 && fake.calls.filter(([v]) => v === "putSecret").length === puts && !JSON.stringify(r.out).includes(VALUE));
  r = await run(["put-secret", "CRON_SECRET_VITRINE"], { stdin: "" });
  check("une entree vide n'ecrit rien", r.code === 1);
  r = await run(["put-secret", "cron_secret"], { stdin: VALUE });
  check("un nom de secret en minuscules est refuse", r.code === 1);

  r = await run(["unregister", "--project", "vitrine"]);
  check("retirer demande la tache", r.code === 1);
  r = await run(["unregister", "--project", "vitrine", "--account", "--task", "digest"]);
  check("--project ou --account, pas les deux", r.code === 1);
  r = await run(["trigger", "--account", "--task", "quotas"]);
  check("--account designe le job du compte", r.code === 0 && r.out.job === "*/quotas");

  await run(["register"], { stdin: JSON.stringify({ ...route, project: "autre", url: "https://autre.example/api/cron/digest", secrets: [] }) });
  r = await run(["remove", "--project", "vitrine"]);
  check("retirer un projet demande de repeter son nom, rien ne part sans", r.code === 1 && fake.jobs.has("vitrine/digest"));
  r = await run(["remove", "--project", "vitrine", "--confirm", "vitrine"]);
  check(
    "retirer un projet emporte tous ses jobs et son secret, rien d'un autre projet (regle 6)",
    r.code === 0 && ![...fake.jobs.keys()].some((k) => k.startsWith("vitrine/")) && fake.jobs.has("autre/digest") && !fake.secrets.has("CRON_SECRET_VITRINE") && r.out.secret?.removed === true,
    JSON.stringify(r.out),
  );
  {
    // Rule 7: the removal of a whole project is read back too, whichever way the module does it.
    const whole = fakeClock();
    whole.mod.remove = async ({ project }) => ({ removed: [project + "/digest"], confirmed: false, reason: "pas relu" });
    let rr = await facade.runCli(["remove", "--project", "vitrine", "--confirm", "vitrine"], { module: whole.mod, credential: () => "cle" });
    check("retirer un projet dit quand le fournisseur ne montre pas encore l'horloge sans lui (regle 7)", rr.code === 0 && rr.out.confirmed === false && rr.out.reason === "pas relu" && rr.out.removed.length === 1, JSON.stringify(rr.out));
    const answers = [];
    for (const order of [[true, false], [false, true], [true, true]]) {
      const oneByOne = fakeClock();
      const said = [...order];
      oneByOne.mod.jobs = async () => [{ project: "vitrine", task: "a" }, { project: "vitrine", task: "b" }];
      oneByOne.mod.unregister = async () => ({ removed: true, confirmed: said.shift(), reason: "pas relu" });
      rr = await facade.runCli(["remove", "--project", "vitrine", "--confirm", "vitrine"], { module: oneByOne.mod, credential: () => "cle" });
      answers.push(rr.code === 0 && rr.out.removed.length === 2 ? rr.out.confirmed : `code ${rr.code}`);
    }
    check("... job par job, un seul retrait non relu suffit a le dire, qu'il vienne en premier ou en dernier", JSON.stringify(answers) === JSON.stringify([false, false, true]), JSON.stringify(answers));
  }
  {
    // Rule 6: a project's secret leaves with its last route, and stays as long as one remains.
    const s = fakeClock();
    const go = (args, stdin) => facade.runCli(args, { module: s.mod, credential: () => "cle", ...(stdin === undefined ? {} : { stdin }), checkAddress: async () => ({ checked: true, owned: true }) });
    for (const task of ["un", "deux"]) await go(["register"], JSON.stringify({ project: "vitrine", task, kind: "route", schedule: "0 8 * * *", url: `https://vitrine.example/api/cron/${task}` }));
    await go(["put-secret", "CRON_SECRET_VITRINE"], "valeur");
    let u = await go(["unregister", "--project", "vitrine", "--task", "un"]);
    check("retirer une route parmi d'autres laisse le secret du projet sur l'horloge", u.code === 0 && u.out.removed === true && u.out.secret === undefined && s.secrets.has("CRON_SECRET_VITRINE"), JSON.stringify(u.out));
    u = await go(["unregister", "--project", "vitrine", "--task", "deux"]);
    check("retirer la derniere route d'un projet emporte son secret (regle 6)", u.code === 0 && u.out.removed === true && u.out.secret?.name === "CRON_SECRET_VITRINE" && u.out.secret?.removed === true && !s.secrets.has("CRON_SECRET_VITRINE"), JSON.stringify(u.out));
    u = await go(["unregister", "--project", "vitrine", "--task", "deux"]);
    check("retirer ce que l'horloge ne portait pas ne touche a aucun secret", u.code === 0 && u.out.removed === false && u.out.secret === undefined);

    // A database another project reads keeps its backup, and the reminder of its connection.
    const k = fakeClock();
    const listed = [
      { project: "vitrine", task: "digest", kind: "route" },
      { project: "vitrine", task: "db-backup", kind: "module", module: { capability: "db", job: "snapshot" } },
      { project: "vitrine", task: "expiry-db-connection", kind: "expiry", what: "db-connection" },
      { project: "vitrine", task: "expiry-storage-keys", kind: "expiry", what: "storage-keys" },
      { project: "vitrine", task: "expiry-db-backup-key", kind: "expiry", what: "db-backup-key" },
    ];
    const gone = [];
    k.mod.jobs = async () => listed.filter((j) => !gone.includes(j.task));
    k.mod.unregister = async (j) => (gone.push(j.task), { removed: true, confirmed: true });
    let whole = 0;
    k.mod.remove = async () => ((whole += 1), { removed: listed.map((j) => `${j.project}/${j.task}`), confirmed: true });
    const kr = await facade.runCli(["remove", "--project", "vitrine", "--confirm", "vitrine", "--keep-backup"], { module: k.mod, credential: () => "cle" });
    check(
      "--keep-backup : la sauvegarde de la base reste, avec le rappel de sa connexion et celui de la cle de cette sauvegarde ; tout le reste du projet part",
      kr.code === 0 && whole === 0 && gone.sort().join() === "digest,expiry-storage-keys" && kr.out.kept.sort().join() === "vitrine/db-backup,vitrine/expiry-db-backup-key,vitrine/expiry-db-connection" && kr.out.removed.length === 2 && kr.out.confirmed === true,
      JSON.stringify(kr.out),
    );
    const all = await facade.runCli(["remove", "--project", "vitrine", "--confirm", "vitrine"], { module: k.mod, credential: () => "cle" });
    check("sans lui, tout le projet part en un geste, sauvegarde comprise", all.code === 0 && whole === 1 && all.out.kept === undefined && all.out.removed.length === 5);
    {
      // Job by job, what became of a key a job's module had issued for it is said: removed at its
      // provider, or left there with the reason. Never dropped on the way.
      const keyed = fakeClock();
      keyed.mod.jobs = async () => [{ project: "vitrine", task: "digest", kind: "route" }, { project: "vitrine", task: "db-backup", kind: "module", module: { capability: "db", job: "snapshot" } }, { project: "vitrine", task: "autre-sauvegarde", kind: "module", module: { capability: "db", job: "snapshot" } }];
      keyed.mod.unregister = async (j) => ({ removed: true, confirmed: true, ...(j.task === "db-backup" ? { keysRemoved: ["CLE"], accessRemoved: true } : j.task === "autre-sauvegarde" ? { accessRemoved: false, accessLeft: "le fournisseur ne repond pas" } : {}) });
      const out = (await facade.runCli(["remove", "--project", "vitrine", "--confirm", "vitrine"], { module: keyed.mod, credential: () => "cle" })).out;
      check("retirer un projet dit ce qu'est devenue, chez son fournisseur, la cle faite pour chacune de ses sauvegardes : retiree, ou restee, avec la raison", JSON.stringify(out.accessRemoved) === JSON.stringify(["vitrine/db-backup"]) && JSON.stringify(out.accessLeft) === JSON.stringify([{ job: "vitrine/autre-sauvegarde", why: "le fournisseur ne repond pas" }]) && out.removed.length === 3, JSON.stringify(out));
      const plain = fakeClock();
      plain.mod.jobs = async () => [{ project: "vitrine", task: "digest", kind: "route" }];
      plain.mod.unregister = async () => ({ removed: true, confirmed: true });
      const quiet = (await facade.runCli(["remove", "--project", "vitrine", "--confirm", "vitrine"], { module: plain.mod, credential: () => "cle" })).out;
      check("... et n'en dit rien quand aucun job n'avait de telle cle", quiet.accessRemoved === undefined && quiet.accessLeft === undefined && quiet.removed.length === 1, JSON.stringify(quiet));
    }
  }
  r = await run(["unregister", "--decommission-confirme", "--project", "autre", "--task", "digest"]);
  check("le signal qu'un /delete-project d'organisation donne a son garde-fou ne change rien ici, et n'avale pas l'argument qui le suit", r.code === 0 && !fake.jobs.has("autre/digest"), JSON.stringify(r.out));

  r = await run(["logs"]);
  check("un verbe que le fournisseur n'a pas repond 6, avec la marche a suivre", r.code === 6 && /console/.test(r.out.procedure ?? ""), JSON.stringify(r.out));
  r = await run(["migrate", "--dry-run"]);
  check("reprendre les horloges d'avant, sur un module qui n'en a pas : 6, avec la raison", r.code === 6 && /plus ancienne/.test(r.out.procedure ?? ""), JSON.stringify(r.out));
  r = await run(["refresh-secrets"]);
  check("remettre les cles des jobs passe au module", r.code === 0 && Array.isArray(r.out.put) && fake.calls.some(([v]) => v === "refreshSecrets"), JSON.stringify(r.out));
  r = await run(["renew-keys", "--project", "vitrine", "--task", "db-backup"]);
  check("renouveler les cles qu'un module emet pour un job passe au module, le job designe par son projet et sa tache", r.code === 0 && r.out.job === "vitrine/db-backup" && JSON.stringify(r.out.renewed) === JSON.stringify(["CLE_EMISE"]) && r.out.retired === 1 && fake.calls.some(([v, j]) => v === "renewKeys" && j?.project === "vitrine" && j?.task === "db-backup"), JSON.stringify(r.out));
  {
    const renewals = () => fake.calls.filter(([v]) => v === "renewKeys").length;
    const n = renewals();
    r = await run(["renew-keys", "--account", "--task", "quotas"]);
    check("... jamais pour le job du compte (une cle emise l'est pour un projet) : refuse, rien n'est demande au module", r.code === 1 && renewals() === n, JSON.stringify(r.out));
    r = await run(["renew-keys", "--project", "vitrine"]);
    check("... et la tache est demandee", r.code === 1 && renewals() === n);
    const without = { ...fake.mod, renewKeys: undefined, meta: { ...goodMeta, unsupported: { ...goodMeta.unsupported, renewKeys: "Cette horloge ne tient aucune cle emise pour un projet." } } };
    const q = await facade.runCli(["renew-keys", "--project", "vitrine", "--task", "db-backup"], { module: without, credential: () => "cle" });
    check("... sur une horloge qui n'en tient aucune : 6, avec ce que son module en dit", q.code === 6 && /aucune cle emise/.test(q.out.procedure ?? ""), JSON.stringify(q.out));
  }
  {
    // What a module needs to ask for the keys a job's module issues: a function, handed by the
    // facade, which goes through that module's own facade. Never a value.
    check("la facade remet au module de quoi demander les cles qu'un job fait emettre : une fonction, jamais une valeur", typeof fake.mod.ctx?.accessOf === "function");
    const mine = async () => null;
    await facade.runCli(["status"], { module: fake.mod, credential: () => "cle", accessOf: mine });
    check("... et celle qu'une recette lui donne est remise telle quelle", fake.mod.ctx?.accessOf === mine);
    // Only a database's backup has a key issued: for any other job nothing is asked, and no
    // other capability's facade is opened (the module handed here would throw if it were).
    const opened = [];
    const never = { meta: { provider: "jamais-ouvert", displayName: "Jamais ouvert" }, configure: () => opened.push("ouvert"), findDatabase: async () => opened.push("lu") };
    const ask = facade.accessFor(process.cwd(), { module: never, credential: () => "cle" });
    const answers = [await ask(route, { rotate: true }), await ask({ project: null, task: "quotas", kind: "module", module: { job: "usage" } }, { rotate: true }), await ask({ project: "vitrine", task: "x", kind: "module", module: { capability: "storage", job: "snapshot" } }, { remove: true }), await ask({ project: null, task: "x", kind: "module", module: { capability: "db", job: "snapshot" } }, { rotate: true })];
    check("... un job qui n'est pas la sauvegarde de la base d'un projet ne fait rien emettre, et rien n'est ouvert pour lui", answers.every((a) => a === null) && opened.length === 0, JSON.stringify(opened));
  }
  r = await run(["status"]);
  check("l'etat vient du module, avec sa facon de reveiller", r.code === 0 && r.out.state === "deployed" && r.out.model === "dispatcher");
  r = await run(["setup", "--dry-run", "--recipient", "moi@exemple.fr", "--sender", "horloge@exemple.fr"]);
  check("la mise en place a blanc passe son canal d'alerte au module, et ne cree rien", r.code === 0 && r.out.state === "would-create" && fake.calls.some(([v, o]) => v === "setup" && o.dryRun === true && o.alert?.recipient === "moi@exemple.fr"));
  r = await run(["setup", "--recipient", "pas-une-adresse", "--sender", "horloge@exemple.fr"]);
  check("un canal d'alerte sans adresse valable est refuse", r.code === 1);
  r = await run(["setup", "--dry-run", "--recipient", "moi@exemple.fr", "--sender", "horloge@exemple.fr", "--email-provider", "faux-courriel"]);
  check("le fournisseur d'e-mail du canal passe au module", r.code === 0 && fake.calls.some(([v, o]) => v === "setup" && o.alert?.emailProvider === "faux-courriel"));
  const setups = fake.calls.filter(([v]) => v === "setup").length;
  r = await run(["setup", "--recipient", "moi@exemple.fr", "--sender", "horloge@exemple.fr", "--email-provider", "Faux Courriel"]);
  check("un fournisseur d'e-mail mal nomme est refuse avant le module", r.code === 1 && fake.calls.filter(([v]) => v === "setup").length === setups);
  // What is given of the channel reaches the module alone: it lays it over what the clock
  // already has, or refuses a first channel with one address (the module's own recette).
  const lastAlert = () => JSON.stringify(fake.calls.filter(([v]) => v === "setup").at(-1)?.[1]?.alert ?? null);
  r = await run(["setup", "--email-provider", "faux-courriel"]);
  check("le fournisseur d'e-mail seul passe au module, sans les adresses", r.code === 0 && lastAlert() === JSON.stringify({ emailProvider: "faux-courriel" }), lastAlert());
  r = await run(["setup", "--recipient", "moi@exemple.fr"]);
  check("une adresse seule aussi : le destinataire change sans que l'expediteur soit redemande", r.code === 0 && lastAlert() === JSON.stringify({ recipient: "moi@exemple.fr" }), lastAlert());
  r = await run(["setup"]);
  check("sans rien du canal, le module ne recoit aucun canal", r.code === 0 && lastAlert() === "null", lastAlert());
  // The language its alerts are written in (decision 4 of the pass before lot 9): one of the
  // contract's, refused before the module otherwise, and passed alone like the rest.
  r = await run(["setup", "--lang", "en"]);
  check("la langue des alertes passe seule au module, comme le reste du canal (decision 4 de la passe avant le lot 9)", r.code === 0 && lastAlert() === JSON.stringify({ lang: "en" }), lastAlert());
  const avantLangue = fake.calls.filter(([v]) => v === "setup").length;
  r = await run(["setup", "--recipient", "moi@exemple.fr", "--sender", "horloge@exemple.fr", "--lang", "de"]);
  check("... et une langue que l'horloge n'ecrit pas est refusee avant le module, rien n'est lance", r.code === 1 && /--lang <fr\|en>/.test(r.out.error ?? "") && fake.calls.filter(([v]) => v === "setup").length === avantLangue, JSON.stringify(r.out));

  const tmp = mkdtempSync(join(tmpdir(), "hv-clock-"));
  try {
    r = await facade.runCli(["use", "faux", "--project-dir", tmp]);
    check("un fournisseur qu'aucun module ne porte ici n'est jamais inscrit au projet", r.code === stack.EXIT.NOT_CONFIGURED && !existsSync(join(tmp, ".hypervibe", "stack.json")));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ── This harness and the clock's key ──────────────────────────────────────
console.log("\n── Ce harnais et la cle de l'horloge ──");
{
  if (credentials.KEPT_IN === "nowhere") {
    check("un collaborateur ne tient aucune cle de l'horloge de l'organisation", credentials.MANAGES_CLOCK === false);
    let code = null;
    try {
      credentials.managementCredential(goodMeta.secret)();
    } catch (e) {
      code = e.code;
    }
    check("un module qui demande une cle repond 7 ici, en disant qui inscrit une tache", code === stack.EXIT.NOT_CONFIGURED);
  } else {
    check("ce harnais tient la cle de son horloge au coffre", credentials.MANAGES_CLOCK === true && credentials.KEPT_IN === "vault");
  }
  // A clock that needs no key of its own is opened without anything read.
  const keyless = fakeClock();
  keyless.mod.meta = { ...goodMeta, secret: null };
  const st = await facade.openClock({ module: keyless.mod, projectDir: ROOT });
  check("une horloge sans cle a elle s'ouvre sans rien lire", typeof st.module.ctx.credential === "function" && st.module.ctx.credential() === null);

  // What the clock keeps for itself (its administration key, rule 2): where this harness keeps it.
  // Nothing is read here: the keeper is built, never called.
  const keeping = fakeClock();
  keeping.mod.meta = { ...goodMeta, keeps: { item: "FAUX_HORLOGE", label: "la cle de l'horloge" } };
  const kst = await facade.openClock({ module: keeping.mod, projectDir: ROOT, credential: () => "cle" });
  if (credentials.KEPT_IN === "nowhere") {
    check("un collaborateur ne garde rien pour une horloge", kst.module.ctx.keep === null);
  } else {
    check("ce harnais garde ce que l'horloge fait pour elle, au coffre", typeof kst.module.ctx.keep?.read === "function" && typeof kst.module.ctx.keep?.write === "function");
  }
  check("une horloge qui ne garde rien ne recoit rien a garder", st.module.ctx.keep === null);
  check("la cle d'un autre module se lit comme ce harnais la lit", typeof kst.module.ctx.credentialOf === "function");
  const injected = { read: () => null, write: () => {} };
  const ist = await facade.openClock({ module: keeping.mod, projectDir: ROOT, credential: () => "cle", keep: injected });
  check("une recette peut fournir son propre coffre", ist.module.ctx.keep === injected);
}

// ── What differs from one harness to the next (credentials.mjs) ───────────
console.log("\n── Ce qui change d'un harnais a l'autre ──");
{
  // The clocks an earlier version left on a machine are a PERSON's: only the person's harness
  // adopts them. An organisation's harness refuses before the module is asked anything.
  const old = fakeClock();
  let asked = 0;
  old.mod.migrate = async (o) => {
    asked += 1;
    return { migrated: [], skipped: [], nothing: true, dryRun: Boolean(o?.dryRun) };
  };
  old.mod.meta = { ...goodMeta, unsupported: { logs: goodMeta.unsupported.logs } };
  const r = await facade.runCli(["migrate", "--dry-run"], { module: old.mod, credential: () => "cle" });
  // What makes a harness an organisation's: its administrators' space of the vault, or no clock
  // of its own to manage (a collaborator's).
  const organisation = Boolean(credentials.ADMIN_SPACE) || credentials.MANAGES_CLOCK === false;
  // The clock a project runs on when nothing chose one: a harness's own default is a module it
  // ships, and a harness that holds no clock key names a clock that needs none.
  const own = credentials.DEFAULT_CLOCK;
  check("un harnais qui ne tient aucune cle d'horloge nomme la sienne par defaut, les autres laissent le defaut de la pile", credentials.MANAGES_CLOCK === false ? Boolean(own?.provider) : own === null, JSON.stringify(own));
  if (own) {
    const index = join(CLOCK, "providers", own.provider, "index.mjs");
    const its = existsSync(index) ? await load(index) : null;
    check("... un module que ce harnais livre, et qui ne demande aucune cle", its !== null && its.meta.secret === null, own.provider);
    const home = process.env.HYPERVIBE_STACK_HOME;
    const forced = process.env.HYPERVIBE_STACK_CLOCK;
    const nowhere = mkdtempSync(join(tmpdir(), "hv-clock-default-"));
    process.env.HYPERVIBE_STACK_HOME = nowhere;
    delete process.env.HYPERVIBE_STACK_CLOCK;
    try {
      const opened = await facade.openClock({ projectDir: nowhere });
      check("... c'est elle que la facade ouvre quand aucun manifeste ne nomme d'horloge, avec ses options", opened.provider === own.provider && opened.source === "harness");
      mkdirSync(join(nowhere, ".hypervibe"), { recursive: true });
      writeFileSync(join(nowhere, ".hypervibe", "stack.json"), JSON.stringify({ clock: "un-autre" }));
      let code = null;
      try {
        await facade.openClock({ projectDir: nowhere });
      } catch (e) {
        code = e.code;
      }
      check("... et un manifeste qui en nomme une autre l'emporte : le defaut du harnais ne masque jamais un choix", code === stack.EXIT.NOT_CONFIGURED);
    } finally {
      if (home === undefined) delete process.env.HYPERVIBE_STACK_HOME;
      else process.env.HYPERVIBE_STACK_HOME = home;
      if (forced !== undefined) process.env.HYPERVIBE_STACK_CLOCK = forced;
      rmSync(nowhere, { recursive: true, force: true });
    }
  }
  check("un harnais d'organisation ne reprend jamais les horloges d'une version d'avant", !organisation || credentials.LEGACY_CLOCKS === false);
  if (credentials.LEGACY_CLOCKS) {
    check("le harnais d'une personne reprend les horloges que sa version precedente a laissees", r.code === 0 && asked === 1, JSON.stringify(r.out));
  } else {
    check("un harnais d'organisation ne reprend aucune horloge d'avant : 6, sans rien demander au module", r.code === stack.EXIT.UNSUPPORTED && asked === 0 && /person/.test(r.out.procedure ?? ""), JSON.stringify(r.out));
  }

  if (credentials.ADMIN_SPACE) {
    // The administrator: what the clock makes for itself goes to the space of the vault the
    // organisation's administrators share, the value on the standard input, never an argument.
    const calls = [];
    const answers = [];
    const org = (args, input) => {
      calls.push({ args, input });
      return answers.shift() ?? { code: 0, out: "", err: "" };
    };
    const k = credentials.keeper({ item: "FAUX_HORLOGE" }, { org });
    // The space only the organisation's administrators read: a collaborator who could read the
    // clock's administration key could run any job of any project.
    check("cet espace est celui des administrateurs, pas celui que partagent les collaborateurs", credentials.ADMIN_SPACE === "Cabinet - Admin" && readFileSync(join(ROOT, "scripts", "vault", "contract.mjs"), "utf8").includes(`"${credentials.ADMIN_SPACE}"`));
    answers.push({ code: 0, out: "la-cle-de-recette\n", err: "" });
    check("l'administrateur lit la cle de l'horloge dans l'espace que partagent les administrateurs", k.read("admin_token") === "la-cle-de-recette" && calls[0].args.join("|") === `get-secret|${credentials.ADMIN_SPACE}|FAUX_HORLOGE|admin_token`);
    answers.push({ code: stack.EXIT.NOT_FOUND, out: "", err: "" });
    answers.push({ code: stack.EXIT.FIELD_NOT_FOUND, out: "", err: "" });
    check("un element ou un champ absent se lit nul, sans erreur", k.read("admin_token") === null && k.read("admin_token") === null);
    answers.push({ code: stack.EXIT.LOCKED, out: "", err: "" });
    let closed = null;
    try {
      k.read("admin_token");
    } catch (e) {
      closed = e.code;
    }
    check("un coffre ferme est dit (2), jamais pris pour une cle absente", closed === stack.EXIT.LOCKED);
    calls.length = 0;
    k.write("admin_token", "valeur-de-recette");
    const w = calls[0];
    check(
      "il l'y range par l'entree standard, jamais en argument",
      w.args.join("|") === `put-secret|${credentials.ADMIN_SPACE}|FAUX_HORLOGE|--stdin` && !w.args.join(" ").includes("valeur-de-recette") && JSON.parse(w.input).fields[0].name === "admin_token" && JSON.parse(w.input).fields[0].value === "valeur-de-recette" && JSON.parse(w.input).fields[0].type === "secret",
    );
    // What the vault's own tool printed may echo what it was given: it is never passed on.
    answers.push({ code: 1, out: "", err: "refus : valeur-de-recette" });
    let refused = null;
    try {
      k.write("admin_token", "valeur-de-recette");
    } catch (e) {
      refused = e;
    }
    check("un rangement refuse est une erreur, qui ne repete jamais la valeur", refused?.code === stack.EXIT.ERROR && !String(refused?.message).includes("valeur-de-recette"));
  }

  // Rule 5: the site a route's address is checked against is the one the project's folder
  // records, else the one that bears the project's name at the host (an administrator registers
  // the task of a project that is not on their machine).
  const source = readFileSync(join(CLOCK, "clock.mjs"), "utf8");
  check("l'adresse d'une route se verifie contre le site du projet, retrouve par son nom quand le dossier n'en consigne aucun", /host\.appOf\(h, \{ name: job\.project \}\)/.test(source));
}

// ── The clock of a new project (settle) ───────────────────────────────────
// When nobody chose a clock, a project being created takes the one that works with the same
// account as its site, and writes it in its own manifest (decision of 02/10/2026). Played with the
// modules this harness ships, in temporary folders: nothing is asked of a provider, no key is read.
console.log("\n── L'horloge d'un projet neuf ──");
{
  const companions = await load(ROOT, "scripts", "stack", "companions.mjs");
  const HOSTS = join(ROOT, "scripts", "host", "providers");
  const shipped = (dir) => (existsSync(dir) ? readdirSync(dir).filter((n) => existsSync(join(dir, n, "index.mjs"))).sort() : []);
  const hosts = shipped(HOSTS);
  const clocks = shipped(join(CLOCK, "providers"));
  const own = credentials.DEFAULT_CLOCK;
  const fallback = stack.CAPABILITIES.clock.fallback;
  const kept = Object.fromEntries(["HYPERVIBE_STACK_HOME", "HYPERVIBE_STACK_CLOCK", "HYPERVIBE_STACK_HOST"].map((k) => [k, process.env[k]]));
  const tmp = mkdtempSync(join(tmpdir(), "hv-clock-settle-"));
  const machine = join(tmp, "poste", ".hypervibe", "stack.json");
  mkdirSync(dirname(machine), { recursive: true });
  process.env.HYPERVIBE_STACK_HOME = join(tmp, "poste");
  delete process.env.HYPERVIBE_STACK_CLOCK;
  delete process.env.HYPERVIBE_STACK_HOST;
  const machineSays = (value) => (value === null ? rmSync(machine, { force: true }) : writeFileSync(machine, JSON.stringify(value)));
  const manifestAt = (dir) => join(dir, ".hypervibe", "stack.json");
  const project = (name, manifest) => {
    const dir = join(tmp, name);
    mkdirSync(join(dir, ".hypervibe"), { recursive: true });
    if (manifest !== undefined) writeFileSync(manifestAt(dir), typeof manifest === "string" ? manifest : JSON.stringify(manifest));
    return dir;
  };
  const textAt = (dir) => (existsSync(manifestAt(dir)) ? readFileSync(manifestAt(dir), "utf8") : null);
  const settle = (dir, ...more) => facade.runCli(["settle", "--project-dir", dir, ...more]);
  try {
    machineSays(null);
    let dir = project("sans-rien");
    let r = await settle(dir);
    check("sans manifeste nulle part, rien n'est ecrit : la pile d'aujourd'hui, ou l'horloge propre a ce harnais", r.code === 0 && r.out.recorded === false && r.out.chosenBy === (own ? "harness" : "default") && textAt(dir) === null, JSON.stringify(r.out));
    check("... et la reponse nomme cette horloge", r.out.clock === (own?.provider ?? fallback) && typeof r.out.displayName === "string" && r.out.displayName.length > 0, JSON.stringify(r.out));

    machineSays({ clock: clocks[0] });
    r = await settle(dir);
    check("le manifeste du poste nomme une horloge : c'est lui qui a choisi, rien n'est ecrit dans le projet", r.code === 0 && r.out.chosenBy === "machine" && r.out.clock === clocks[0] && r.out.recorded === false && textAt(dir) === null, JSON.stringify(r.out));

    // Each host this harness ships, chosen for the machine; the project's manifest names its site
    // and its space, as the project's creation leaves it.
    let taken = 0;
    for (const host of hosts) {
      machineSays({ host });
      const site = { host: { provider: host, scope: "espace-1" } };
      dir = project(`site-${host}`, site);
      const before = textAt(dir);
      const hostModule = await load(HOSTS, host, "index.mjs");
      const goesWith = own ? [] : await companions.companions("clock", companions.accountOf(hostModule));
      const blank = await settle(dir, "--dry-run");
      if (goesWith.length === 1) {
        taken += 1;
        check(`un site chez ${host} : a blanc, l'horloge du meme compte est dite avec son site, rien n'est ecrit`, blank.code === 0 && blank.out.wouldRecord === true && blank.out.recorded === false && blank.out.clock === goesWith[0].provider && blank.out.withSite === hostModule.meta.displayName && blank.out.chosenBy === "site" && textAt(dir) === before, JSON.stringify(blank.out));
        r = await settle(dir);
        const written = JSON.parse(textAt(dir));
        check(`... pour de bon, elle est ecrite dans le manifeste du projet, a cote de ce qu'il disait deja`, r.code === 0 && r.out.recorded === true && r.out.chosenBy === "site" && r.out.file === manifestAt(dir) && written.clock === goesWith[0].provider && JSON.stringify(written.host) === JSON.stringify(site.host) && Object.keys(written).length === 2, JSON.stringify({ out: r.out, written }));
        check("... la reponse nomme l'horloge et le site avec lequel elle va, par les noms que leurs modules montrent", r.out.clock === goesWith[0].provider && r.out.withSite === hostModule.meta.displayName && r.out.displayName === (await load(CLOCK, "providers", goesWith[0].provider, "index.mjs")).meta.displayName, JSON.stringify(r.out));
        const again = await settle(dir);
        check("... ensuite c'est le choix du projet, lu comme un autre : rien n'est reecrit", again.code === 0 && again.out.chosenBy === "project" && again.out.recorded === false && again.out.clock === goesWith[0].provider && textAt(dir) === `${JSON.stringify(written, null, 2)}\n`, JSON.stringify(again.out));
        // The machine changes its mind later: the project keeps the clock it took.
        machineSays({ host: hosts.find((h) => h !== host) ?? host, clock: clocks.find((c) => c !== goesWith[0].provider) ?? clocks[0] });
        const opened = await facade.openClock({ projectDir: dir });
        check("... et le projet la garde quoi que le poste choisisse plus tard", opened.provider === goesWith[0].provider && opened.source === "project");
        machineSays({ host });
        // Outside the creation of a project, affinity resolves nothing.
        const elsewhere = project(`hors-creation-${host}`);
        const plain = await facade.openClock({ projectDir: elsewhere });
        check("hors de la creation d'un projet, l'affinite ne resout rien : l'horloge est celle que quelqu'un a choisie, ou le repli", plain.source === "default" && plain.provider === fallback && plain.withSite === undefined);
        const ahead = await facade.openClock({ projectDir: elsewhere, ofNewProject: true });
        check("avant que le projet existe, qui le demande lit l'horloge qu'il prendra", ahead.source === "site" && ahead.provider === goesWith[0].provider && ahead.withSite === hostModule.meta.displayName && textAt(elsewhere) === null);
      } else {
        check(`un site chez ${host} : aucune horloge ne va avec, rien n'est ecrit (a blanc comme pour de bon)`, blank.code === 0 && blank.out.recorded === false && blank.out.wouldRecord === undefined && (await settle(dir)).out.recorded === false && textAt(dir) === before && blank.out.chosenBy === (own ? "harness" : "default"), JSON.stringify(blank.out));
      }
    }
    // The decided case, by its names, where this harness ships both and has no clock of its own.
    if (!own && hosts.includes("scaleway") && clocks.includes("scaleway-jobs")) {
      machineSays({ host: "scaleway" });
      dir = project("chez-scaleway");
      r = await settle(dir);
      check("le cas decide le 02/10/2026 : un projet dont le site est chez Scaleway prend l'horloge de Scaleway", r.out.recorded === true && r.out.clock === "scaleway-jobs" && JSON.parse(textAt(dir)).clock === "scaleway-jobs", JSON.stringify(r.out));
      check("... et au moins un hebergeur livre a une horloge qui va avec lui", taken >= 1);
    }
    if (own) check("un harnais qui a sa propre horloge ne prend jamais celle d'un site", taken === 0);

    // The same on a tree of fixture modules, for what the shipped modules cannot show: a clock
    // that goes with a site through a preset, and two clocks for one account.
    const FIXTURES = join(HERE, "fixtures", "stack");
    const onTree = (at, ...more) => facade.runCli(["settle", "--project-dir", at, ...more], { scriptsRoot: FIXTURES });
    machineSays({ host: "beta" });
    dir = project("prereglage");
    r = await onTree(dir);
    if (own) {
      check("... et pas davantage sur un arbre de modules factices", r.code === 0 && r.out.chosenBy === "harness" && r.out.recorded === false && textAt(dir) === null, JSON.stringify(r.out));
    } else {
      check("une horloge qui va avec le site par un prereglage est ecrite AVEC lui", r.code === 0 && r.out.recorded === true && r.out.clock === "preset-clock" && r.out.withSite === "Beta Sites" && JSON.stringify(JSON.parse(textAt(dir)).clock) === JSON.stringify({ provider: "preset-clock", preset: "beta" }), JSON.stringify(r.out));
      const back = await facade.openClock({ projectDir: dir, scriptsRoot: FIXTURES });
      check("... et relue ensuite avec ce prereglage, comme le choix du projet", back.source === "project" && back.provider === "preset-clock" && JSON.stringify(back.options) === JSON.stringify({ preset: "beta" }), JSON.stringify({ source: back.source, options: back.options }));
      machineSays({ host: "alpha" });
      dir = project("sans-prereglage");
      r = await onTree(dir);
      check("une horloge sans prereglage est ecrite par son seul nom", r.out.recorded === true && JSON.parse(textAt(dir)).clock === "alpha-jobs", textAt(dir) ?? "");
      machineSays({ host: "gamma" });
      dir = project("deux-horloges");
      r = await onTree(dir);
      check("deux horloges pour le compte du site : refus (7) qui les nomme, et rien n'est ecrit", r.code === stack.EXIT.NOT_CONFIGURED && r.out.reason === "several" && /gamma-clock, gamma-two/.test(r.out.error ?? "") && textAt(dir) === null, JSON.stringify(r.out));
      const blankTwo = await onTree(dir, "--dry-run");
      check("... a blanc aussi", blankTwo.code === stack.EXIT.NOT_CONFIGURED && textAt(dir) === null);
    }

    // A manifest that cannot be read is an error: nothing is written over it.
    machineSays(hosts.length ? { host: hosts[0] } : null);
    dir = project("illisible", "{ ceci n'est pas du JSON");
    r = await settle(dir);
    check("un manifeste de projet illisible est une erreur, et il n'est pas reecrit", r.code === stack.EXIT.ERROR && textAt(dir) === "{ ceci n'est pas du JSON", JSON.stringify(r.out));
    r = await facade.runCli(["settle", "--project-dir", project("drapeau"), "--dry-run=false"]);
    check("un drapeau mal ecrit est refuse avant tout", r.code === stack.EXIT.ERROR && /Nothing was changed/.test(r.out.error ?? ""), JSON.stringify(r.out));

    // `use` still writes a name next to what the manifest says.
    machineSays(null);
    dir = project("par-son-nom", { host: "un-hebergeur" });
    r = await facade.runCli(["use", clocks[0], "--project-dir", dir]);
    check("use ecrit toujours le nom donne, a cote de ce que le manifeste disait", r.code === 0 && r.out.clock === clocks[0] && r.out.file === manifestAt(dir) && JSON.stringify(JSON.parse(textAt(dir))) === JSON.stringify({ host: "un-hebergeur", clock: clocks[0] }), JSON.stringify(r.out));
    r = await facade.runCli(["use", "une-horloge-absente", "--project-dir", dir]);
    check("... et refuse un module que ce harnais ne livre pas, sans rien ecrire", r.code === stack.EXIT.NOT_CONFIGURED && JSON.parse(textAt(dir)).clock === clocks[0]);
    // Beta 2 (26/11/2026): a job stays on the former clock when the project changes clock.
    if (clocks.length > 1) {
      const moved = await facade.runCli(["use", clocks[1], "--project-dir", dir]);
      check("changer d'horloge dit l'ancienne, et comment lister et retirer ce qui y reste (--former), sans rien lire chez un fournisseur", moved.code === 0 && moved.out.former?.provider === clocks[0] && /--former /.test(moved.out.former?.jobs ?? "") && /unregister .*--former /.test(moved.out.former?.remove ?? ""), JSON.stringify(moved.out));
      const same = await facade.runCli(["use", clocks[1], "--project-dir", dir]);
      check("... et rien quand l'horloge ne change pas", same.code === 0 && same.out.former === undefined, JSON.stringify(same.out));
      const utc = [];
      for (const c of clocks) {
        const m = await import(pathToFileURL(join(CLOCK, "providers", c, "index.mjs")).href);
        if (m.meta?.timezones === false) utc.push(c);
      }
      if (utc.length) {
        const toUtc = await facade.runCli(["use", utc[0], "--project-dir", dir]);
        check("une horloge sans fuseau le dit dès qu'on la choisit (26/11)", toUtc.code === 0 && toUtc.out.timezones === false && /UTC/.test(toUtc.out.timezoneNote ?? ""), JSON.stringify(toUtc.out));
      }
      const wrongVerb = await facade.runCli(["status", "--former", clocks[0], "--project-dir", dir]);
      check("--former ne va qu'avec jobs et unregister", wrongVerb.code === stack.EXIT.ERROR && /--former only goes with/.test(wrongVerb.out.error ?? ""), JSON.stringify(wrongVerb.out));
    }
    dir = project("par-son-nom-illisible", "[]");
    r = await facade.runCli(["use", clocks[0], "--project-dir", dir]);
    check("... et n'ecrit jamais par-dessus un manifeste qu'il ne sait pas lire", r.code === stack.EXIT.ERROR && textAt(dir) === "[]", JSON.stringify(r.out));

    // status says who chose the clock.
    const fake = fakeClock();
    r = await facade.runCli(["status"], { module: fake.mod, credential: () => "cle" });
    check("status dit qui a choisi l'horloge", r.code === 0 && r.out.chosenBy === "injected" && r.out.state === "deployed", JSON.stringify(r.out));
  } finally {
    for (const [k, v] of Object.entries(kept)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ── Who settles it: the script that creates a project's site ──────────────
// That script runs real tools from an empty folder to a deployed site: no recette plays it. What
// it does about the clock is one call to the facade (played above), held here by its text.
{
  const read = (...parts) => (existsSync(join(ROOT, ...parts)) ? readFileSync(join(ROOT, ...parts), "utf8") : "");
  const boot = read("scripts", "bootstrap-init.mjs");
  // A top-level function, from its first line to the brace that closes it at the margin.
  const body = (name) => {
    const from = boot.indexOf(`async function ${name}(`);
    return from < 0 ? "" : boot.slice(from, boot.indexOf("\n}\n", from));
  };
  if (/async function createSite\(/.test(boot)) {
    const create = body("createSite");
    const settle = body("settleClock");
    check("la creation d'un projet fixe son horloge une fois le site cree", create.indexOf('hostCli(["create"') >= 0 && create.indexOf("await settleClock()") > create.indexOf('hostCli(["create"'));
    check("... par la facade, dans le dossier du projet, et pour de bon", /clockCli\(\["settle", "--project-dir", PROJECT_DIR\]\)/.test(settle) && !/dry-run/.test(settle));
    check("... sans jamais arreter la creation : un echec est un avertissement nomme, puis plus rien", /if \(r\.code !== 0\) \{\n    warn\(\s*`CLOCK_NOT_SETTLED[\s\S]*?\);\n    return;\n  \}/.test(settle) && !/\bfail\(/.test(settle));
    check("... et ne dit l'horloge prise avec le site que quand elle a ete ecrite", settle.indexOf("if (!r.out.recorded) return;") >= 0 && settle.indexOf("clockTaken = r.out") > settle.indexOf("if (!r.out.recorded) return;") && /const clockNote = clockTaken \? /.test(boot) && /\$\{asleep\}\$\{clockNote\}/.test(boot));
    check("le controle du nom lit l'horloge que le projet prendra, pas celle du dossier parent", /openClock\(\{[^}]*ofNewProject: true[^}]*\}\)/.test(read("scripts", "check-name-collision.mjs")));
    const skill = read("skills", "bootstrap", "SKILL.md");
    check("la skill dit quoi faire d'une horloge qui n'a pas pu etre fixee, par la facade", /### Warning: `CLOCK_NOT_SETTLED`/.test(skill) && /clock\.mjs" settle --project-dir/.test(skill) && /clock\.mjs" use <name> --project-dir/.test(skill));
    check("... et ne parle de l'horloge a la personne que quand le script l'a prise avec le site", /only when the script printed a `Clock:` line/.test(skill) && /Without that line, leave the clock out/.test(skill));
  } else {
    check("ce harnais ne cree pas le site d'un projet : rien n'y fixe l'horloge d'un projet", !/clockCli|\["settle"/.test(boot) && !/ofNewProject/.test(read("scripts", "check-name-collision.mjs")));
  }
}

// ── The installers' verb (8f): the clock's tool for one system, no key read ──
console.log("\n── L'outil de l'horloge, pour les installeurs (8f) ──");
{
  const noKey = () => {
    throw new Error("aucune cle ne doit etre lue pour l'outil");
  };
  const withTool = { meta: { provider: "faux", displayName: "Fausse horloge" }, requirements: () => ({ clis: [{ name: "outil-x", label: "Outil X", version: "outil-x --version", login: null, install: "installé par /start-hypervibe-code", installs: { win32: { command: "installe outil-x", dir: "C:/outils" } } }], secrets: [] }) };
  let t = await facade.runCli(["tool", "--os", "win32"], { module: withTool, credential: noKey });
  check("tool : l'outil que declare le module, pour ce systeme, sans lire aucune cle", t.code === 0 && t.out.name === "outil-x" && t.out.label === "Outil X" && t.out.check === "outil-x --version" && t.out.installCommand === "installe outil-x" && t.out.installDir === "C:/outils" && t.out.login === "" && t.out.os === "win32", JSON.stringify(t.out));
  t = await facade.runCli(["tool", "--os", "darwin", "--field", "installCommand"], { module: withTool, credential: noKey });
  check("... une seule valeur, en texte, pour un script du shell (vide quand ce systeme n'en a pas, meme quand le module dit en phrase comment l'installer)", t.code === 0 && t.out === "", JSON.stringify(t.out));
  t = await facade.runCli(["tool", "--os", "win32"], { module: { meta: { provider: "nu" }, requirements: () => ({ clis: [], secrets: [] }) }, credential: noKey });
  check("... une horloge qui n'en nomme aucun : code 6", t.code === 6, JSON.stringify(t.out));
  t = await facade.runCli(["tool", "--os", "amiga"], { module: withTool, credential: noKey });
  check("... un systeme inconnu refuse", t.code === 1, JSON.stringify(t.out));
  t = await facade.runCli(["tool", "--os", "win32", "--field", "secret"], { module: withTool, credential: noKey });
  check("... un champ inconnu refuse", t.code === 1, JSON.stringify(t.out));
  // Launched as a script, the one value goes out as text: a script of the shell reads it as it is.
  const shipped = existsSync(join(CLOCK, "providers")) ? readdirSync(join(CLOCK, "providers")).filter((n) => existsSync(join(CLOCK, "providers", n, "index.mjs"))) : [];
  let withCli = null;
  for (const name of shipped) {
    const mod = await load(CLOCK, "providers", name, "index.mjs");
    const cli = mod.requirements().clis?.[0];
    if (cli?.installs?.win32?.command) {
      withCli = { name, cli };
      break;
    }
  }
  if (withCli) {
    const r = spawnSync(process.execPath, [join(CLOCK, "clock.mjs"), "tool", "--os", "win32", "--field", "name"], { encoding: "utf8", windowsHide: true, env: { ...process.env, HYPERVIBE_STACK_CLOCK: withCli.name } });
    check("... lancee en script, une valeur demandee sort en texte, sans guillemets", r.status === 0 && String(r.stdout).trim() === withCli.cli.name, `${r.status} ${r.stdout} ${r.stderr}`);
  }
}

// ── S29: the key a clock sends its alerts with, declared by the email service's module ──
console.log("\n── La cle d'envoi des alertes, declaree par le module d'envoi (S29) ──");
{
  const { alertKeyOf } = await load(CLOCK, "alert-key.mjs");
  const senders = join(ROOT, "scripts", "email", "providers");
  const shipped = existsSync(senders) ? readdirSync(senders).filter((n) => existsSync(join(senders, n, "index.mjs"))) : [];
  for (const name of shipped) {
    const mod = await load(senders, name, "index.mjs");
    const key = await alertKeyOf(name);
    // A sender that cannot carry the clock's alerts (C2: `alertChannel` declared unsupported) has no
    // alert key: none is read.
    if (mod.meta.unsupported?.alertChannel) {
      check(`${name} : ne porte pas les alertes de l'horloge (alertChannel non pris en charge) : aucune cle d'envoi a lire pour elle`, key === null, JSON.stringify(key));
      continue;
    }
    // C1 (27/11/2026): the name of the key on the clock and its vault field, as its description
    // says them (auth.secret, key.field), else meta.env.key and meta.secret.field.
    const d = mod.meta.alertDelivery;
    check(`${name} : le nom de la cle d'envoi sur l'horloge, et l'endroit ou ce harnais la range, sont ceux que declare son module`, key?.name === (d?.auth?.secret ?? mod.meta.env?.key) && key?.secret.item === mod.meta.secret?.item && key?.secret.field === (d?.key?.field ?? mod.meta.secret?.field), JSON.stringify(key));
    const { alertDeliveryProblems } = await load(ROOT, "scripts", "email", "contract.mjs");
    check(`${name} : il dit en donnees comment l'horloge envoie une alerte par lui (C1), et sa description est conforme au contrat`, Boolean(d) && alertDeliveryProblems(d).length === 0, JSON.stringify(alertDeliveryProblems(d)));
  }
  check("un service d'envoi sans module ici : aucune cle a lire, rien d'invente", (await alertKeyOf("pigeon-voyageur")) === null && (await alertKeyOf("../email")) === null && (await alertKeyOf("")) === null);
  // A service whose key's name and vault item are not its name in capitals: what its module says is
  // what is read, never a name composed from the service's.
  {
    const tree = mkdtempSync(join(tmpdir(), "hv-alert-key-"));
    try {
      mkdirSync(join(tree, "email", "providers", "pigeon-voyageur"), { recursive: true });
      writeFileSync(join(tree, "email", "providers", "pigeon-voyageur", "index.mjs"), 'export const meta = { env: { key: "COLOMBE_CLE" }, secret: { item: "VOLIERE", field: "jeton", label: "la cle de la voliere" } };\n');
      const k = await alertKeyOf("pigeon-voyageur", { scriptsRoot: tree });
      check("... et un service dont le nom de la cle et l'element du coffre ne sont pas son nom en capitales : ce que dit son module", k?.name === "COLOMBE_CLE" && k?.secret.item === "VOLIERE" && k?.secret.field === "jeton" && JSON.stringify(k?.secret.env) === JSON.stringify(["COLOMBE_CLE"]), JSON.stringify(k));
    } finally {
      rmSync(tree, { recursive: true, force: true });
    }
  }
  // Neither its name nor its vault item is composed from the service's name in a clock's module.
  const modules = existsSync(join(CLOCK, "providers")) ? readdirSync(join(CLOCK, "providers")).filter((n) => existsSync(join(CLOCK, "providers", n, "index.mjs"))) : [];
  const composes = modules.filter((m) => /toUpperCase\(\)\.replace\(\/-\/g, "_"\)/.test(readFileSync(join(CLOCK, "providers", m, "index.mjs"), "utf8")));
  check("aucun module d'horloge ne compose le nom de la cle d'envoi ni son element du coffre a partir du nom du service", composes.length === 0, composes.join(", "));
  const runtime = join(CLOCK, "runtime", "worker.js");
  if (existsSync(runtime)) {
    // The program knows no service (C1, 27/11/2026): for a channel written before the descriptions,
    // it keeps the two services of that time, and that table must say what their modules say.
    const { EMAIL_KEYS, LEGACY_DELIVERIES } = await load(runtime);
    const declared = Object.fromEntries(await Promise.all(shipped.map(async (n) => [n, (await alertKeyOf(n))?.name ?? null])));
    const runtimeOnly = Object.keys(EMAIL_KEYS).filter((n) => !shipped.includes(n));
    const differ = Object.keys(EMAIL_KEYS).filter((n) => EMAIL_KEYS[n] !== declared[n]);
    const described = [];
    for (const n of Object.keys(LEGACY_DELIVERIES ?? {})) {
      const mod = await load(senders, n, "index.mjs");
      if (JSON.stringify(LEGACY_DELIVERIES[n]) !== JSON.stringify(mod.meta.alertDelivery)) described.push(n);
    }
    check("le programme de l'horloge ne connait aucun service sans module, et sa table des canaux d'avant dit ce que disent leurs modules (le nom de la cle, la description)", runtimeOnly.length === 0 && differ.length === 0 && described.length === 0 && Boolean(LEGACY_DELIVERIES), JSON.stringify({ runtimeOnly, differ, described }));
    const src = readFileSync(runtime, "utf8");
    const sending = src.slice(src.indexOf("async function sendAlertEmail"), src.indexOf("// ── Backups spread over their hour"));
    check("... et son envoi ne nomme aucun service : il remplit la description que porte le canal", sending.length > 0 && !/brevo|resend|scaleway/i.test(sending), sending.slice(0, 200));
  } else {
    check("ce harnais ne livre pas le programme de l'horloge : aucun module d'horloge n'y garde de cle d'envoi", modules.every((m) => !/alertKeyOf/.test(readFileSync(join(CLOCK, "providers", m, "index.mjs"), "utf8"))), modules.join(", "));
  }
}

// ── The machine's clock (final review, 4.4) ─────────────────────────────
// The account's gestures (/start-hypervibe-code, /update-hypervibe-code, the adoption of an earlier version's clocks,
// the installers) run from any folder: a project whose stack chose its repository's schedule
// answered for its own clock there, and the shared clock went unmade or unmended. --machine
// reads no project.
console.log("\n── L'horloge de la machine (revue finale 4.4) ──");
{
  const kept = Object.fromEntries(["HYPERVIBE_STACK_HOME", "HYPERVIBE_STACK_CLOCK"].map((k) => [k, process.env[k]]));
  const tmp = mkdtempSync(join(tmpdir(), "hv-clock-machine-"));
  process.env.HYPERVIBE_STACK_HOME = join(tmp, "poste");
  delete process.env.HYPERVIBE_STACK_CLOCK;
  try {
    const projet = join(tmp, "projet");
    mkdirSync(join(projet, ".hypervibe"), { recursive: true });
    writeFileSync(join(projet, ".hypervibe", "stack.json"), JSON.stringify({ clock: "un-autre" }));
    let code = null;
    try {
      await facade.openClock({ projectDir: projet });
    } catch (e) {
      code = e.code;
    }
    check("sans --machine, la facade suit le choix du projet du dossier (ici un module qu'aucun harnais ne livre : 7)", code === stack.EXIT.NOT_CONFIGURED);
    const libre = await facade.openClock({ projectDir: projet, machine: true }).catch((e) => ({ provider: "un-autre", source: e.message }));
    check("avec --machine, le choix du projet du dossier n'est pas lu : l'horloge de la machine", libre.provider !== "un-autre" && ["default", "harness"].includes(libre.source), `${libre.provider} (${libre.source})`);
    const premier = (await facade.runCli(["providers"])).out.available[0]?.provider;
    mkdirSync(join(tmp, "poste", ".hypervibe"), { recursive: true });
    writeFileSync(join(tmp, "poste", ".hypervibe", "stack.json"), JSON.stringify({ clock: premier }));
    const poste = await facade.openClock({ projectDir: projet, machine: true }).catch((e) => ({ provider: null, source: e.message }));
    check("... et le manifeste du poste, lui, est lu : c'est le choix de la machine", poste.provider === premier && poste.source === "machine", `${poste.provider} (${poste.source})`);
    let r = await facade.runCli(["status", "--machine", "--project-dir", projet]);
    check("--machine avec --project-dir : refuse, rien d'ouvert", r.code === stack.EXIT.ERROR && /--machine names the clock of this machine/.test(r.out.error ?? ""), JSON.stringify(r.out));
    // From a folder of their own: the two verbs write a project's manifest in the folder they run
    // in, and a refusal that went missing must never write one into the harness.
    const ailleurs = join(tmp, "ailleurs");
    mkdirSync(ailleurs, { recursive: true });
    const ici = process.cwd();
    process.chdir(ailleurs);
    try {
      for (const verb of ["use", "settle"]) {
        r = await facade.runCli([verb, ...(verb === "use" ? [premier] : []), "--machine"]);
        check(`--machine avec ${verb} : refuse, le choix d'un projet ne s'ecrit jamais au nom de la machine`, r.code === stack.EXIT.ERROR && /never with use or settle/.test(r.out.error ?? "") && !existsSync(join(ailleurs, ".hypervibe")), JSON.stringify(r.out));
      }
    } finally {
      process.chdir(ici);
    }
  } finally {
    for (const [k, v] of Object.entries(kept)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(tmp, { recursive: true, force: true });
  }
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) process.exit(1);
