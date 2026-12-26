#!/usr/bin/env node
// test-delete-vault.mjs - /delete-project et l'état du coffre : jamais une suppression à moitié,
// et un inventaire qui ne dit que ce qui est.
//
// Un coffre refermé entre la validation du périmètre et l'exécution laissait supprimer ce qui ne
// lui demande rien (le site, chez un hébergeur qui garde sa propre connexion), puis échouait sur
// le reste derrière un coffre fermé : un projet retiré à moitié (vu le 25/09/2026 et le
// 29/09/2026). Les deux scripts refusent désormais d'entrée, avec les codes du coffre (2
// verrouillé, 3 expiré).
//
// Les scripts sont lancés pour de vrai, avec un dossier personnel de recette (le coffre y est
// verrouillé : aucune session ; ou expiré : une session de treize heures) et une copie de l'API
// de l'hébergeur servie en boucle locale. Aucun réseau au-delà, aucun compte, aucun coffre : la
// base, le stockage et l'horloge ne sont jamais ouverts (le refus vient avant, et les cas qui
// passent n'ont rien à leur demander).
//
// Depuis la décision 20 (23/10/2026), la première lecture qui trouve la session expirée la
// verrouille pour de vrai (`bw lock`, puis son fichier retiré, providers/bitwarden/session.mjs) :
// la suivante trouve un coffre verrouillé, d'où le code 2 ou 3 selon l'ordre des lectures. `bw lock`
// y est joué par un faux (HYPERVIBE_BW_STANDIN) : une recette ne lance jamais l'outil du coffre.
//
//   node tests/test-delete-vault.mjs

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fakeVercel, serveFake } from "./fixtures/fake-vercel.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXECUTE = join(ROOT, "scripts", "delete-project", "execute-deletions.mjs");
const DISCOVER = join(ROOT, "scripts", "delete-project", "discover-resources.mjs");
const { isSystemVar, isStripeVar, settleStripeWithoutKey, stripeSection } = await import(
  pathToFileURL(join(ROOT, "scripts", "delete-project", "_inventory-rules.mjs")).href
);
const { KEPT_IN } = await import(pathToFileURL(join(ROOT, "scripts", "db", "credentials.mjs")).href);
const { KEPT_IN: CLOCK_KEPT_IN } = await import(pathToFileURL(join(ROOT, "scripts", "clock", "credentials.mjs")).href);
// Les clés que le script de suppression lit lui-même, hors des façades : jamais remises à ce qu'il
// lance ici, pour qu'aucune vraie clé n'atteigne un vrai service.
const CLES_DIRECTES = ["CLOUDFLARE_API_TOKEN", "CF_API_TOKEN", "RENDER_API_KEY", "STRIPE_SECRET_KEY"];
const JETON = "jeton-de-recette-coffre";
const EQUIPE = { id: "team_recette", slug: "recette", name: "Recette", plan: "pro" };

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 600)})`}`);
}

const racine = mkdtempSync(join(tmpdir(), "hv-delete-vault-"));
// Le dossier du projet : ses options de recette (aucune pause entre deux essais, jamais la
// connexion de la machine), et son dossier de pile.
const projet = join(racine, "recette-coffre");
mkdirSync(join(projet, ".hypervibe"), { recursive: true });
writeFileSync(join(projet, ".hypervibe", "stack.json"), JSON.stringify({ host: { provider: "vercel", retryDelays: [0], noLocalCli: true } }));

// ── le faux hébergeur : un compte, un site ──
let v;
let serveur;
let site;
async function compte() {
  if (serveur) await serveur.close();
  v = fakeVercel({ token: JETON, teams: [EQUIPE] });
  site = v.project({ name: "recette-coffre", accountId: EQUIPE.id });
  serveur = await serveFake(v);
}
const siteLa = () => v.projects.includes(site);
const suppressions = () => v.calls.filter((c) => c.method === "DELETE").length;

/** Un dossier personnel de recette. `coffre` : "verrouille" (aucune session) ou "expire". */
function maison(coffre) {
  const dir = mkdtempSync(join(racine, "maison-"));
  if (coffre === "expire") {
    mkdirSync(join(dir, ".hypervibe"), { recursive: true });
    const ilYaTreizeHeures = Math.floor(Date.now() / 1000) - 13 * 3600;
    writeFileSync(join(dir, ".hypervibe", "bw-session"), `${ilYaTreizeHeures}\nsession-de-recette\n`);
  }
  // "muet" : une session d'il y a un instant, et un outil qui n'obtient pas de réponse (FAKE_BW_MUET).
  if (coffre === "muet") {
    mkdirSync(join(dir, ".hypervibe"), { recursive: true });
    writeFileSync(join(dir, ".hypervibe", "bw-session"), `${Math.floor(Date.now() / 1000)}\nsession-de-recette\n`);
  }
  return dir;
}

// Le faux `bw` : il note ce qu'il reçoit (la session de recette dans son environnement, ou non).
const FAUX_BW = join(racine, "faux-bw.mjs");
writeFileSync(
  FAUX_BW,
  'import { appendFileSync } from "node:fs";\n' +
    "appendFileSync(process.env.FAKE_BW_LOG, JSON.stringify({ argv: process.argv.slice(2), session: process.env.BW_SESSION === 'session-de-recette' }) + '\\n');\n" +
    "if (process.env.FAKE_BW_MUET) { process.stderr.write('Unable to fetch ServerConfig from https://vault.example.test: FetchError\\n'); process.exit(1); }\n" +
    "process.stdout.write('Your vault is locked.\\n');\n",
);
// La vérification de la session n'a pas de variable pour son outil : un préchargement le remplace
// dans le processus lancé, avec des pauses courtes. Le vrai outil n'est jamais lancé.
const PRECHARGE_MUET = join(racine, "outil-muet.mjs");
writeFileSync(
  PRECHARGE_MUET,
  `import { useCliForRecette } from ${JSON.stringify(pathToFileURL(join(ROOT, "scripts", "vault", "providers", "bitwarden", "cli.mjs")).href)};
import { useCheckForRecette } from ${JSON.stringify(pathToFileURL(join(ROOT, "scripts", "vault", "providers", "bitwarden", "index.mjs")).href)};
useCliForRecette(process.execPath, [${JSON.stringify(FAUX_BW)}]);
useCheckForRecette({ pausesMs: [10, 10, 10] });
`,
);
const appelsBw = (dossier) => {
  const log = join(dossier, "faux-bw.log");
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
};

function lancer(script, args, coffre) {
  const chezSoi = maison(coffre);
  const env = { ...process.env, HOME: chezSoi, USERPROFILE: chezSoi, VERCEL_TOKEN: JETON, HYPERVIBE_HOST_API: serveur.url, HYPERVIBE_STACK_HOME: projet, HYPERVIBE_BW_STANDIN: FAUX_BW, FAKE_BW_LOG: join(chezSoi, "faux-bw.log"), ...(coffre === "muet" ? { FAKE_BW_MUET: "1", NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${pathToFileURL(PRECHARGE_MUET).href}`].filter(Boolean).join(" ") } : {}) };
  for (const cle of CLES_DIRECTES) delete env[cle];
  return new Promise((fini) => {
    const p = spawn(process.execPath, [script, ...args], { env, cwd: racine, windowsHide: true });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("close", (code) => {
      let rapport = null;
      try {
        rapport = JSON.parse(stdout);
      } catch {
        /* dit par les contrôles */
      }
      fini({ code, stdout, stderr, rapport, dossier: chezSoi });
    });
  });
}

async function executer(inventaire, perimetre, coffre, enPlus = []) {
  await compte();
  const fichier = join(racine, `inventaire-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(fichier, JSON.stringify(inventaire(site)));
  return lancer(EXECUTE, ["--inventory", fichier, "--scope", JSON.stringify(perimetre), "--confirm", "recette-coffre", ...enPlus], coffre);
}

const hote = (s) => ({ provider: "vercel", displayName: "Vercel", found: true, names: [], ambiguous: false, projects: [{ id: s.id, name: s.name, scope: s.accountId, space: "Recette", via: "link" }] });
const avecBase = (s) => ({ project: "recette-coffre", localDir: { exists: true, path: projet }, host: hote(s), db: { found: true, databases: [{ id: "recette-inexistante", name: "recette-coffre" }] } });
const sansBase = (s) => ({ project: "recette-coffre", localDir: { exists: true, path: projet }, host: hote(s), db: { found: false } });
const dit = (r) => `code ${r.code} | ${r.stderr.slice(-300)} | ${r.stdout.slice(0, 200)}`;

try {
  check("ce harnais garde les clés de ses façades au coffre (c'est ce que la recette suppose)", KEPT_IN === "vault", KEPT_IN);

  console.log("── L'exécution, coffre fermé ──");
  let r = await executer(avecBase, ["host", "db"], "verrouille");
  check("coffre verrouillé, une base à supprimer : refus, code 2", r.code === 2, dit(r));
  check("... qui dit le coffre, ce qui attend sa clé, et que rien n'est supprimé (en anglais, la langue du harnais : revue finale 3.23)", /the vault is locked/.test(r.stderr) && /\bdb\b/.test(r.stderr) && /NOTHING was deleted/.test(r.stderr), r.stderr);
  check("... le site est toujours chez son hébergeur, aucune suppression ne lui a été demandée", siteLa() && suppressions() === 0, JSON.stringify(v.calls.map((c) => `${c.method} ${c.path}`)));
  check("... et aucun compte rendu n'est écrit (rien n'a tourné)", r.stdout.trim() === "", r.stdout.slice(0, 200));

  r = await executer(avecBase, ["host", "db"], "expire");
  check("coffre expiré : refus (code 3, ou 2 une fois la session verrouillée par la première lecture), le site intact", (r.code === 3 || r.code === 2) && /expire|locked/.test(r.stderr) && siteLa() && suppressions() === 0, dit(r));
  const verrou = appelsBw(r.dossier);
  check("... et la session expirée a été verrouillée pour de vrai : bw lock, sa session dans l'environnement, son fichier retiré", verrou.length >= 1 && verrou.every((c) => c.argv.join(" ") === "lock" && c.session) && !existsSync(join(r.dossier, ".hypervibe", "bw-session")), JSON.stringify(verrou));

  r = await executer(avecBase, ["all"], "verrouille");
  check("périmètre « tout » : même refus", r.code === 2 && siteLa(), dit(r));

  // L'horloge lit sa clé par sa façade, comme la base : un coffre fermé arrête tout autant.
  check("ce harnais garde aussi la clé de son horloge au coffre", CLOCK_KEPT_IN === "vault", CLOCK_KEPT_IN);
  r = await executer((s) => ({ ...sansBase(s), cronJobs: { found: true, jobs: [{ name: "recette-coffre-ping" }] } }), ["host", "cron-jobs"], "verrouille");
  check("coffre verrouillé, des tâches à retirer de l'horloge : refus, code 2, le site intact", r.code === 2 && /cron-jobs/.test(r.stderr) && siteLa() && suppressions() === 0, dit(r));
  r = await executer((s) => ({ ...sansBase(s), dbBackup: { isTarget: true, source: "clock" } }), ["host", "db-backup"], "verrouille");
  check("... et une sauvegarde à retirer de l'horloge : même refus", r.code === 2 && /db-backup/.test(r.stderr) && siteLa() && suppressions() === 0, dit(r));

  // Une clé que le script lit lui-même (Cloudflare pour les workers) : introuvable coffre fermé,
  // elle arrête tout de même. Joué seulement si aucune clé Cloudflare n'est lisible hors du coffre
  // sur ce poste (le compte de l'utilisateur, hors de portée de la recette) : sinon le script la
  // trouverait, et un vrai service serait appelé.
  const horsCoffre = await lancer(join(ROOT, "scripts", "_read-user-env.mjs"), ["CLOUDFLARE_API_TOKEN"], "verrouille");
  const horsCoffreBis = await lancer(join(ROOT, "scripts", "_read-user-env.mjs"), ["CF_API_TOKEN"], "verrouille");
  if (horsCoffre.code === 0 || horsCoffreBis.code === 0) {
    console.log("     (une clé Cloudflare est lisible hors du coffre sur ce poste : le cas d'une clé lue par le script n'est pas joué, pour ne jamais appeler le vrai service)");
  } else {
    // Un worker d'une version antérieure ne part que nommé (lot 8, D2) : il l'est ici.
    r = await executer((s) => ({ ...sansBase(s), cloudflareAccountId: "compte-de-recette-inexistant", workers: { found: true, workers: [{ id: "recette-coffre-inexistant" }] } }), ["host", "workers"], "verrouille", ["--workers", "recette-coffre-inexistant"]);
    check("coffre verrouillé, un worker nommé à supprimer et sa clé introuvable : refus, code 2, le site intact", r.code === 2 && /workers/.test(r.stderr) && siteLa() && suppressions() === 0, dit(r));
  }

  console.log("\n── Ce qui ne demande rien au coffre passe, coffre fermé ──");
  r = await executer(avecBase, ["host"], "verrouille");
  check("périmètre limité au site : il est supprimé, code 0 (la base n'est pas dans le périmètre)", r.code === 0 && !siteLa() && r.rapport?.deleted?.host?.results?.[0]?.status === "deleted", dit(r));

  r = await executer(sansBase, ["host", "db"], "verrouille");
  check("un projet qui n'a qu'un site : supprimé, code 0 (rien n'attend de clé)", r.code === 0 && !siteLa() && r.rapport?.skipped?.db?.status === "skipped", dit(r));

  console.log("\n── L'inventaire, coffre fermé ──");
  await compte();
  r = await lancer(DISCOVER, ["--project", "recette-coffre", "--project-dir", projet], "verrouille");
  check("coffre verrouillé : refus d'entrée, code 2, rien sur la sortie standard", r.code === 2 && r.stdout.trim() === "" && /vault is locked/.test(r.stderr), dit(r));
  check("... sans avoir rien demandé à l'hébergeur", v.calls.length === 0, JSON.stringify(v.calls.map((c) => `${c.method} ${c.path}`)));
  r = await lancer(DISCOVER, ["--project", "recette-coffre", "--project-dir", projet], "expire");
  check("coffre expiré : refus d'entrée (code 3, ou 2 une fois la session verrouillée par la première lecture), rien sur la sortie standard", (r.code === 3 || r.code === 2) && r.stdout.trim() === "" && /vault is (?:expired|locked)/.test(r.stderr), dit(r));
  check("... et la session expirée a été verrouillée pour de vrai, son fichier retiré", appelsBw(r.dossier).some((c) => c.argv.join(" ") === "lock" && c.session) && !existsSync(join(r.dossier, ".hypervibe", "bw-session")), JSON.stringify(appelsBw(r.dossier)));

  // L'outil du coffre n'a pas répondu à temps : la session n'est pas refusée, le coffre n'est pas
  // fermé. Rien ne part, mais jamais les codes 2 ou 3, qui envoient rouvrir le coffre.
  console.log("\n── L'outil du coffre ne répond pas ──");
  await compte();
  const inventaireMuet = join(racine, "inventaire-muet.json");
  writeFileSync(inventaireMuet, JSON.stringify(avecBase(site)));
  const [muetExecute, muetInventaire] = await Promise.all([
    lancer(EXECUTE, ["--inventory", inventaireMuet, "--scope", JSON.stringify(["host", "db"]), "--confirm", "recette-coffre"], "muet"),
    lancer(DISCOVER, ["--project", "recette-coffre", "--project-dir", projet], "muet"),
  ]);
  check("exécution : arrêt avec un code à lui (9), ni 2 ni 3, et rien n'est supprimé", muetExecute.code === 9 && siteLa() && suppressions() === 0 && muetExecute.stdout.trim() === "", dit(muetExecute));
  check("... le message dit que le coffre n'est PAS fermé, que l'ordinateur est peut-être trop chargé, et jamais de le rouvrir", /The vault is NOT closed: do not unlock it again/.test(muetExecute.stderr) && /too busy/.test(muetExecute.stderr) && /NOTHING was deleted/.test(muetExecute.stderr) && !/expired|_ensure-vault/.test(muetExecute.stderr), muetExecute.stderr);
  check("inventaire : arrêt avec le même code, aucun inventaire sur la sortie standard", muetInventaire.code === 9 && muetInventaire.stdout.trim() === "", dit(muetInventaire));
  check("... le même message, sans demander de rouvrir", /The vault is NOT closed: do not unlock it again/.test(muetInventaire.stderr) && !/expired|_ensure-vault/.test(muetInventaire.stderr), muetInventaire.stderr);
  check("... et la session est restée en place (rien ne l'a verrouillée)", existsSync(join(muetExecute.dossier, ".hypervibe", "bw-session")) && !appelsBw(muetExecute.dossier).some((c) => c.argv.join(" ") === "lock"));
  check("... et c'est bien la doublure qui a répondu, quatre fois à chacun", [muetExecute, muetInventaire].every((x) => appelsBw(x.dossier).filter((c) => c.argv[0] === "unlock").length === 4), JSON.stringify([muetExecute, muetInventaire].map((x) => appelsBw(x.dossier).map((c) => c.argv.join(" ")))));

  console.log("\n── La mémoire : ce qui est gardé n'est pas dit supprimé ──");
  const memoire = mkdtempSync(join(racine, "memoire-"));
  writeFileSync(join(memoire, "notes.md"), "une note qui cite recette-coffre en passant\n");
  writeFileSync(join(memoire, "project_recette-coffre.md"), "la fiche du projet\n");
  const cite = { dir: memoire, filename: "notes.md", path: join(memoire, "notes.md"), isProjectSpecific: false };
  const fiche = { dir: memoire, filename: "project_recette-coffre.md", path: join(memoire, "project_recette-coffre.md"), isProjectSpecific: true };
  r = await executer(() => ({ project: "recette-coffre", memory: { files: [cite] } }), ["memory"], "verrouille");
  const gardee = r.rapport?.skipped?.memory;
  check("un fichier qui cite le projet sans lui appartenir : gardé, et la catégorie est « skipped », pas « deleted »", r.code === 0 && gardee?.status === "skipped" && /1 file\(s\) mention the project and were kept for review/.test(gardee?.reason || "") && !r.rapport?.deleted?.memory && existsSync(cite.path), dit(r));
  check("... le compte rendu garde la liste de ce qui est à relire", gardee?.results?.[0]?.status === "kept", JSON.stringify(gardee));
  r = await executer(() => ({ project: "recette-coffre", memory: { files: [cite, fiche] } }), ["memory"], "verrouille");
  check("la fiche du projet, elle, part : la catégorie est « deleted », la note reste", r.rapport?.deleted?.memory?.status === "deleted" && !existsSync(fiche.path) && existsSync(cite.path), dit(r));

  console.log("\n── Les règles de l'inventaire ──");
  check("les variables que l'outillage de construction pose de lui-même sont mises de côté", ["TURBO_TEAM", "TURBO_CACHE", "NX_DAEMON"].every(isSystemVar));
  check("... pas un compte (NX_CLOUD_*), ni une variable du projet qui leur ressemble", !["NX_CLOUD_ACCESS_TOKEN", "DATABASE_URL", "TURBOPACK", "MY_TURBO_TOKEN"].some(isSystemVar));
  const decouverte = readFileSync(DISCOVER, "utf8");
  check("... et celles de l'hébergeur ne sont pas jugées là : son module les déclare, l'inventaire les y lit", /hostSt\?\.module\.meta\.injectedEnv/.test(decouverte) && /filter\(\(v\) => !isSystemVar\(v\)\)/.test(decouverte));
  check("une variable Stripe est reconnue, publique ou non", ["STRIPE_SECRET_KEY", "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY"].every(isStripeVar) && !isStripeVar("MY_STRIPE_KEY"));
  check("... et l'inventaire en tient compte : une variable Stripe du projet garde l'erreur d'une section sans clé", /hasStripe: \[\.\.\.envVarNames\]\.some\(isStripeVar\)/.test(decouverte) && /hasStripeVar: envVars\?\.hasStripe === true/.test(decouverte));

  let stripe = { found: false, error: "STRIPE_SECRET_KEY missing" };
  check("sans clé, un projet qui ne cite Stripe nulle part : « skipped », plus d'erreur", settleStripeWithoutKey(stripe, { hasStripeVar: false, dependencies: ["next"], manifestKinds: ["database"] }) === true && stripe.skipped === "project has no Stripe" && !("error" in stripe) && stripe.found === false && stripe.webhooksFound === false, JSON.stringify(stripe));
  for (const [nom, contexte] of [
    ["une de ses variables", { hasStripeVar: true }],
    ["le paquet", { dependencies: ["next", "stripe"] }],
    ["un webhook qu'il déclare", { manifestKinds: ["stripe-webhook"] }],
  ]) {
    stripe = { found: false, error: "STRIPE_SECRET_KEY missing" };
    check(`sans clé, un projet qui cite Stripe (${nom}) : l'erreur reste, ses webhooks n'ont pas pu être listés`, settleStripeWithoutKey(stripe, contexte) === false && stripe.error === "STRIPE_SECRET_KEY missing" && !("skipped" in stripe), JSON.stringify(stripe));
  }

  // Une clé que Stripe refuse (22/12/2026) : la réponse d'erreur n'a pas de liste, et se lisait
  // « aucun webhook ».
  {
    const du = (nom) => nom.includes("recette");
    const refusee = stripeSection({ __error: "HTTP 401" }, { __error: "HTTP 401" }, du);
    check("une clé Stripe refusée : les webhooks sont illisibles, pas absents", refusee.webhooksFound === false && /webhooks.*HTTP 401/.test(refusee.error ?? ""), JSON.stringify(refusee));
    const enPartie = stripeSection({ data: [{ id: "we_1", url: "https://recette.fr/api" }, { id: "we_2", url: "https://autre.fr" }] }, { __error: "HTTP 403" }, du);
    check("... une clé qui lit les webhooks et pas les produits : les webhooks sont gardés, les produits dits illisibles", enPartie.webhooks.map((w) => w.id).join() === "we_1" && enPartie.webhooksFound === true && /products.*HTTP 403/.test(enPartie.error ?? "") && !/webhooks/.test(enPartie.error), JSON.stringify(enPartie));
    check("... et ces webhooks ne sont jamais effacés, même quand le projet ne cite Stripe nulle part", settleStripeWithoutKey(enPartie, {}) === false && enPartie.webhooksFound === true && !("skipped" in enPartie));
    const vide = stripeSection({ data: [] }, { data: [] }, du);
    check("... un compte lu et vide : aucun webhook, aucune erreur", vide.webhooksFound === false && vide.error === undefined);
    check("... l'inventaire passe par là, et un projet sans Stripe n'en porte pas l'erreur", /return stripeSection\(webhooks, products, /.test(decouverte) && /if \(stripe\?\.error\) \{\s*settleStripeWithoutKey/.test(decouverte));
  }

  // D5 (relevé par R5c, fait en R6) : la section Upstash répondait « ~/.upstash.json missing » sur
  // toute machine sans compte Upstash, et la section 1.1 de la skill (un dossier sans rien dans le
  // nuage) exige qu'aucune section ne porte d'erreur. De même pour la base, le site et le stockage
  // quand le poste n'en tient aucune clé. L'erreur reste dès que le projet y pointe.
  console.log("\n── Pas de compte sur ce poste, rien du projet n'y pointe (D5) ──");
  {
    const regles = await import(pathToFileURL(join(ROOT, "scripts", "delete-project", "_inventory-rules.mjs")).href);
    const sansCompte = () => ({ found: false, error: "~/.upstash.json missing", noAccount: true });
    let upstash = sansCompte();
    check("pas de compte Upstash ici, et le projet n'y pointe pas : « skipped », plus d'erreur (D5)", regles.settleWithoutAccount(upstash, { references: regles.referencesUpstash({ hasUpstashVar: false, dependencies: ["next"], manifestKinds: ["db-database"] }), skipped: "no Upstash account on this machine, and the project references nothing at Upstash" }) === true && !("error" in upstash) && upstash.found === false && /no Upstash account/.test(upstash.skipped) && !("noAccount" in upstash), JSON.stringify(upstash));
    for (const [nom, contexte] of [
      ["une de ses variables", { hasUpstashVar: true }],
      ["un paquet d'Upstash", { dependencies: ["@upstash/redis"] }],
      ["une base que son manifeste inscrit", { manifestKinds: ["upstash-db"] }],
    ]) {
      upstash = sansCompte();
      check(`... le projet y pointe (${nom}) : l'erreur reste`, regles.settleWithoutAccount(upstash, { references: regles.referencesUpstash(contexte), skipped: "x" }) === false && upstash.error === "~/.upstash.json missing" && !("skipped" in upstash), JSON.stringify(upstash));
    }
    const lue = { found: false, error: "HTTP 500" };
    check("... une lecture ratée (pas marquée « pas de compte ») reste une erreur, même sans rien du projet", regles.settleWithoutAccount(lue, { references: false, skipped: "x" }) === false && lue.error === "HTTP 500");
    check("une clé absente du poste se reconnaît (code 7 marqué absent), jamais une clé refusée, un coffre fermé ou une requête ratée", regles.noAccountHere({ code: 7, absent: true }) && !regles.noAccountHere({ code: 7, procedure: "SETUP.md#sign-in" }) && !regles.noAccountHere({ code: 2 }) && !regles.noAccountHere({ code: 1, absent: true }));
    check("une connexion vers une base en ligne lie le projet à elle, jamais une base locale ni un gabarit", regles.cloudConnection("postgresql://u:p@ep-x.eu-central-1.aws.neon.tech/app") && !regles.cloudConnection("postgresql://postgres:password@localhost:5432/app") && !regles.cloudConnection("") && !regles.cloudConnection("file:./dev.db"));
    const { managementCredential: hote } = await import(pathToFileURL(join(ROOT, "scripts", "host", "credentials.mjs")).href);
    const { managementCredential: stockage } = await import(pathToFileURL(join(ROOT, "scripts", "storage", "credentials.mjs")).href);
    const vide = () => {
      throw Object.assign(new Error("absent"), { code: 4 });
    };
    const leve = (lire) => {
      try {
        lire();
        return null;
      } catch (e) {
        return e;
      }
    };
    const eh = leve(() => hote({ item: "HOTE", field: "jeton", label: "la clé de l'hébergeur", env: [] }, { env: {}, localLogin: () => null, readVault: vide })());
    const es = leve(() => stockage({ item: "STOCKAGE", field: "jeton", label: "la clé du stockage" }, { readVault: vide })());
    check("les lecteurs de clés du poste disent une clé absente comme telle (absent), pour l'hébergeur et pour le stockage (et donc la base)", eh?.code === 7 && eh.absent === true && es?.code === 7 && es.absent === true, JSON.stringify([eh?.code, eh?.absent, es?.code, es?.absent]));
    check("l'inventaire marque « pas de compte ici » Upstash sans fichier et les sections dont la clé est absente, puis les règle sur les références du projet", /return \{ found: false, error: "~\/\.upstash\.json missing", noAccount: true \};/.test(decouverte) && (decouverte.match(/noAccountHere\(/g) ?? []).length >= 4 && /hasUpstash: \[\.\.\.envVarNames\]\.some\(isUpstashVar\)/.test(decouverte) && (decouverte.match(/settleWithoutAccount\((upstash|dbScan|host|storage), \{/g) ?? []).length === 4);
  }

  // Le premier volet de la corrective 3.4.17, reporté en R7c : ce que le D5 de la couture ne faisait
  // pas encore. Les faits du projet lus dans son dossier ET ses espaces de travail (apps/*, packages/*),
  // `.env.local` compris ; la section des processus, réglée comme les autres ; une sauvegarde que le
  // manifeste inscrit, jamais « aucune » sur un poste sans horloge.
  console.log("\n── Les espaces de travail, .env.local, les processus et les sauvegardes (corrective 3.4.17) ──");
  {
    const regles = await import(pathToFileURL(join(ROOT, "scripts", "delete-project", "_inventory-rules.mjs")).href);
    const mono = join(racine, "monorepo");
    const poser = (rel, texte) => {
      mkdirSync(dirname(join(mono, rel)), { recursive: true });
      writeFileSync(join(mono, rel), texte);
    };
    poser("package.json", JSON.stringify({ name: "racine", private: true }));
    poser(".env.local", "UPSTASH_REDIS_REST_URL=https://exemple.invalid\n");
    poser("apps/web/package.json", JSON.stringify({ name: "web", dependencies: { stripe: "^18.0.0", next: "^15.5.28" } }));
    poser("apps/api/.env", 'DATABASE_URL="postgresql://u:p@base-en-ligne.exemple.net/app"\n');
    poser("apps/worker/signe.yaml", "services: []\n");
    poser("packages/db/.env.local", "DATABASE_URL=postgresql://postgres:password@localhost:5432/app\n");
    const f = regles.readProjectFacts(mono, { files: ["signe.yaml"] });
    check("les faits du projet lisent .env.local et les espaces de travail : une variable de .env.local, un paquet d'apps/web, un fichier d'apps/worker", f.varNames.includes("UPSTASH_REDIS_REST_URL") && f.dependencies.includes("stripe") && JSON.stringify(f.files) === JSON.stringify(["apps/worker/signe.yaml"]) && f.unreadable.length === 0, JSON.stringify(f));
    check("... une base en ligne d'un espace de travail se voit, par ce seul mot, jamais par sa valeur", f.cloudDatabase === true && !JSON.stringify(f).includes("base-en-ligne"), JSON.stringify(f));
    check("... et les racines lues sont le dossier et chacun de ses espaces de travail", ["", "apps/web", "apps/api", "apps/worker", "packages/db"].every((rel) => f.roots.some((r) => r.replace(/\\/g, "/").endsWith(rel ? `/monorepo/${rel}` : "/monorepo"))), JSON.stringify(f.roots));
    const locale = join(racine, "base-locale");
    mkdirSync(locale, { recursive: true });
    writeFileSync(join(locale, ".env"), "DATABASE_URL=postgresql://postgres:password@localhost:5432/app\nPGHOST=localhost\n");
    check("une base locale n'est jamais « en ligne »", regles.readProjectFacts(locale).cloudDatabase === false);
    poser("packages/casse/package.json", "{ pas du json");
    check("un fichier du projet illisible pointe partout : il est nommé (unreadable)", regles.readProjectFacts(mono).unreadable.includes("packages/casse/package.json"));

    const { managementCredential: cleIA } = await import(pathToFileURL(join(ROOT, "scripts", "ai", "credentials.mjs")).href);
    const vide = () => {
      throw Object.assign(new Error("absent"), { code: 4 });
    };
    const leve = (lire) => {
      try {
        lire();
        return null;
      } catch (e) {
        return e;
      }
    };
    const seule = leve(() => cleIA({ item: "IA", field: "cle", label: "la clé de l'IA", env: [] }, { env: {}, readVault: vide })());
    const paire = leve(() => cleIA({ item: "IA", fields: { id: "id", secret: "secret" }, env: {}, label: "la paire de l'IA" }, { env: {}, readVault: vide })());
    const fermee = leve(() => cleIA({ item: "IA", field: "cle", label: "x", env: [] }, { env: {}, readVault: () => { throw Object.assign(new Error("verrouillé"), { code: 2 }); } })());
    check("le lecteur de la clé de l'IA dit une clé absente comme telle (absent), seule ou en paire, jamais un coffre fermé", seule?.code === 7 && seule.absent === true && paire?.code === 7 && paire.absent === true && fermee?.code === 2 && fermee.absent !== true, JSON.stringify([seule?.code, seule?.absent, paire?.code, paire?.absent, fermee?.code, fermee?.absent]));

    check("l'inventaire lit les faits du projet une fois, et les noms des variables de la production (jamais leurs valeurs)", /readProjectFacts\(PROJECT_DIR\)/.test(decouverte) && /PRODUCTION_VAR_NAMES\.add\(k\)/.test(decouverte) && /const factVars = \[\.\.\.new Set\(\[\.\.\.projectFacts\.varNames, \.\.\.PRODUCTION_VAR_NAMES\]\)\]/.test(decouverte));
    // Stripe's packages read on its own lines: Upstash reads factDeps too, and a check on one would
    // pass for the other.
    check("... Stripe et Upstash les lisent : variables et paquets des espaces de travail, .env.local", /hasStripeVar: envVars\?\.hasStripe === true \|\| factVars\.some\(isStripeVar\),\n\s*dependencies: factDeps,/.test(decouverte) && /hasUpstashVar: envVars\?\.hasUpstash === true \|\| factVars\.some\(isUpstashVar\), dependencies: factDeps,/.test(decouverte));
    check("... la base, le site et le stockage aussi : une base en ligne, un dossier lié, un compartiment nommé, dans un espace de travail", /\|\| projectFacts\.cloudDatabase \|\|/.test(decouverte) && /roots\.some\(\(dir\) => Boolean\(hostSt\?\.module\.localLink\?\.\(dir\)\)\)/.test(decouverte) && /roots\.some\(\(dir\) => storageFromEnv\(readProjectEnv\(dir\)\)\.naming !== null\)/.test(decouverte));
    check("... un fait illisible pointe partout : aucune des quatre sections n'est tue sur lui", (decouverte.match(/references: factsUnknown \|\|/g) ?? []).length === 4);
    check("... et une sauvegarde que le manifeste inscrit reste inconnue sur un poste sans horloge", /backupSection\(await readClockJobs\(\), scanDbBackupLegacy\(\), \{ recorded: MANIFEST_RESOURCES\.some\(\(r\) => r\.kind === "db-backup"\) \}\)/.test(decouverte));

    const skillDp = readFileSync(join(ROOT, "skills", "delete-project", "SKILL.md"), "utf8");
    const s11 = skillDp.slice(skillDp.indexOf("### 1.1 An empty cloud inventory"), skillDp.indexOf("## Phase 2"));
    check("la skill, 1.1 : une section « skipped » compte comme vide, et les services non regardés sont nommés en une ligne", /A section with `skipped` counts as one that found nothing/.test(s11) && /If sections were `skipped` for want of an account, name those services in one line/.test(s11));
    check("... et le piège « A scan that fails » dit qu'une section « skipped » n'est jamais un inconnu", /A section with `skipped` is the opposite case, never an unknown/.test(skillDp));
  }

  console.log("\n── Ce que disent les scripts et la skill ──");
  const exec = readFileSync(EXECUTE, "utf8");
  check("l'exécution décide du coffre avant la première suppression", exec.indexOf("const NEED_THE_VAULT") > 0 && exec.indexOf("const NEED_THE_VAULT") < exec.indexOf("const parallelTasks"));
  check("l'inventaire refuse avant le premier balayage, et passe par les règles tenues ici", decouverte.includes('from "./_inventory-rules.mjs"') && decouverte.indexOf("No inventory was written") > 0 && decouverte.indexOf("No inventory was written") < decouverte.indexOf("async function scanStripe"));
  const skill = readFileSync(join(ROOT, "skills", "delete-project", "SKILL.md"), "utf8");
  check("la skill rouvre le coffre avant l'exécution, et lit le code de sortie", /Open the vault again first/.test(skill) && /CODE=\$\?/.test(skill));
  check("... l'inventaire n'est retiré que sur un code 0", /if \[ "\$CODE" = "0" \]; then rm -f "\$INV" "\$REPORT"/.test(skill));
  check("... et les codes 2, 3 et 7 y sont dits", /\*\*`2` or `3`\*\*/.test(skill) && /\*\*`7`\*\*/.test(skill));
} finally {
  if (serveur) await serveur.close();
  try {
    rmSync(racine, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (e) {
    // Un script lancé plus haut tient encore le dossier : le dire plutôt que de masquer le compte
    // des contrôles derrière ce nettoyage.
    console.log(`note : le dossier de recette n'a pas pu être retiré (${e.code}) : ${racine}`);
  }
}

console.log(`\n${checks - failures}/${checks} verifications`);
process.exitCode = failures ? 1 : 0;
