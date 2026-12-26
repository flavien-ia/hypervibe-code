#!/usr/bin/env node
// test-db-reads-rule.mjs - The project rule « Lectures en base », rewritten in the corrective
// 3.4.16 / 2.4.15 from what was measured on a real account on a paid plan (mail of
// 22/10/2026), and reported into the seam in the pass before lot 9 (R5c): it lives in the default
// database module's rules() (scripts/db/providers/neon/index.mjs), its numbers of the plan taken
// from limits().
//   - the costliest reads went through `findFirst` without columns (530 kB a row to check an
//     owner, 2.1 GB in three weeks): the rule names findFirst, findMany and .select();
//   - a page's `revalidate` protects nothing once its tree reads the request (the session, a CSP
//     nonce), and twice the idle delay (600 s) is woken at each expiry by a regular automated
//     visitor (7 h awake a day before it, 17 to 19 h after): the READ is cached (unstable_cache, or
//     'use cache' with cacheTag in Next 16), an hour at least, invalidated by revalidateTag;
//   - its reasons hold on the free plan (quotas) and on a paid one (the bill).
// The rest (polling, binaries, real time) is unchanged. A project that holds the 3.4.15 wording,
// untouched, gets the new one at its next sync; one that holds the corrective's is left as it is;
// one the person edited keeps theirs. The other database module's rule (Postgres) says the same
// two points.
//
//   node tests/test-db-reads-rule.mjs

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const neon = await import(pathToFileURL(join(ROOT, "scripts", "db", "providers", "neon", "index.mjs")).href);

let checks = 0;
let failures = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? `   (${String(detail).slice(0, 400)})` : ""}`);
}
const sha = (t) => createHash("sha256").update(t, "utf8").digest("hex").slice(0, 12);

const rule = neon.rules().find((r) => r.id === "db-egress-reads");
const text = rule?.text ?? "";
const cap = neon.limits();
// The wording shipped until 3.4.15 / 2.4.14, as projects hold it (with the ceilings of today).
const SHIPPED =
  "Lectures en base : l'egress (trafic sortant) est le quota qui saute en premier sur le plan gratuit Neon : 5 Go par mois et par projet, après quoi la base du projet est suspendue jusqu'au mois suivant. Il ne dépend pas de la taille de la base mais du nombre de lectures multiplié par ce que chacune renvoie : une base de 40 Mo lue 100 fois envoie 4 Go, donc même une base minuscule peut crever son quota. Dans tout code qui lit en base : (1) ne sélectionner que les colonnes réellement affichées (jamais de `.select()` nu, jamais de `findMany()` sans `columns`) et toujours borner une liste par un `limit` - une colonne large non affichée (texte long, JSON, logs) reste hors de la requête ; (2) préférer un événement ou un rafraîchissement déclenché par l'utilisateur au polling, et si le polling est inévitable, l'arrêter dès qu'il n'y a plus rien en cours (`refetchInterval` en fonction qui renvoie `false`) et ne jamais descendre sous 30 s au repos ; (3) sur une page ou une route adossée à la base, `revalidate` >= 600 et jamais de `force-dynamic` - la base se suspend après 5 min sans requête, tout ce qui la sollicite plus souvent la garde éveillée 24/7 et brûle les 100 h de calcul mensuelles ; la fraîcheur immédiate se fait par `revalidatePath()`/`revalidateTag()` dans la mutation qui publie, pas en raccourcissant l'intervalle ; (4) ne jamais stocker ni servir de binaire (images, PDF, gros JSON) depuis la base, ça va sur le stockage objet. Avant de proposer une fonctionnalité temps réel (collaboration, live update, présence), le signaler explicitement avec un ordre de grandeur du volume sortant.";
// The wording the corrective 3.4.16 / 2.4.15 shipped: projects already passed to it hold it.
const CORRECTIVE = "1a4be56b258d";

console.log("── Ce que dit la règle ──");
check("la règle existe, sous son identifiant, dans le module de base par défaut", Boolean(rule) && rule.scope === "project");
check("(1) jamais de findFirst, de findMany ni de .select() sans liste de colonnes, même pour un seul champ", /jamais de `findFirst`, de `findMany` ni de `\.select\(\)` sans liste de colonnes/.test(text) && /même pour vérifier un seul champ/.test(text));
check("... avec le cas mesuré (530 Ko par ligne, 2,1 Go en trois semaines)", /530 Ko/.test(text) && /2,1 Go/.test(text));
check("... et toujours une liste bornée", /borner une liste par un `limit`/.test(text));
check("(3) la lecture mise en cache, pas la page : unstable_cache, ou 'use cache' avec cacheTag, une heure au moins", /mettre en cache la LECTURE, pas la page/.test(text) && /`unstable_cache\(/.test(text) && /'use cache'/.test(text) && /cacheTag\(/.test(text) && /une heure au moins/.test(text) && /revalidate: 3600/.test(text));
check("... invalidée dans les mutations, avec l'API de Next 15 et celle de Next 16", /`revalidateTag\(tag\)` \(Next 15\)/.test(text) && /`revalidateTag\(tag, \{ expire: 0 \}\)` \(Next 16/.test(text) && /updateTag/.test(text) && /cacheComponents/.test(text));
check("... un revalidate de page ne protège rien quand l'arbre lit la requête (session, cookies, jeton CSP)", /`revalidate` de page ne protège rien dès que l'arbre de la page lit la requête/.test(text) && /cookies/.test(text) && /CSP/.test(text) && /rendue à chaque visite/.test(text));
check("... deux fois le délai de veille ne suffisent pas, avec la mesure (7 h, puis 17 à 19 h d'éveil par jour)", text.includes(`Et ${cap.idleAfterSeconds * 2} s ne suffisent pas`) && /visiteur automatique régulier/.test(text) && /7 h d'éveil par jour/.test(text) && /17 à 19 h/.test(text));
check("plus jamais « revalidate >= ... » comme remède", !/>= \d/.test(text));
check("la raison vaut pour le plan gratuit (ses quotas, lus dans limits()) et pour un plan payant (temps d'éveil, taille de calcul, facture)", text.includes(`${cap.perDatabase.egressGB} Go de trafic sortant et ${cap.perDatabase.computeHours} h de calcul`) && text.includes(`après ${Math.round(cap.idleAfterSeconds / 60)} min sans requête`) && /plan payant/.test(text) && /temps d'éveil multiplié par la taille de calcul fait la facture/.test(text));
{
  // What does not change: the polling, the binaries, the real time, word for word.
  const part = (from, to) => {
    const a = SHIPPED.indexOf(from);
    const b = to ? SHIPPED.indexOf(to, a) : SHIPPED.length;
    return a >= 0 && b > a ? SHIPPED.slice(a, b) : null;
  };
  const polling = part("(2) préférer", " ; (3)");
  const binaries = part("(4) ne jamais stocker", " Avant de proposer");
  const realtime = part("Avant de proposer", null);
  check("le polling, les binaires et le temps réel sont gardés mot pour mot", Boolean(polling && binaries && realtime) && text.includes(polling) && text.includes(binaries) && text.includes(realtime));
}
check("aucun tiret long dans la règle", ![String.fromCharCode(0x2013), String.fromCharCode(0x2014)].some((c) => text.includes(c)));

console.log("\n── Un projet qui porte une formulation d'avant ──");
check("la formulation livrée jusqu'à la 3.4.15 est reconnue par son empreinte", (rule?.previousShas ?? []).includes(sha(SHIPPED)), `${sha(SHIPPED)} / ${JSON.stringify(rule?.previousShas)}`);
check("celle de la corrective 3.4.16 aussi : c'est le texte d'aujourd'hui, ou une empreinte gardée", sha(text) === CORRECTIVE || (rule?.previousShas ?? []).includes(CORRECTIVE), sha(text));
const CLI = join(ROOT, "scripts", "rules", "update-project-claude-md.mjs");
const boxes = [];
if (existsSync(CLI)) {
  const project = (lines) => {
    const dir = mkdtempSync(join(tmpdir(), "hv-lectures-"));
    boxes.push(dir);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", dependencies: { next: "15.0.0", "drizzle-orm": "0.44.0" } }));
    writeFileSync(join(dir, "CLAUDE.md"), ["# demo", "", "## Conventions", "", "<!-- hypervibe:project-rules -->", "### Règles Hypervibe (projet)", "", ...lines, "<!-- /hypervibe:project-rules -->", "", "## Environment Variables", ""].join("\n"));
    return dir;
  };
  const sync = (dir) => JSON.parse(execFileSync(process.execPath, [CLI, "--dir", dir], { encoding: "utf8", cwd: dir }).trim().split("\n").pop());
  {
    const dir = project(["<!-- rule:db-egress-reads -->", `- ${SHIPPED}`]);
    const r = sync(dir);
    const after = readFileSync(join(dir, "CLAUDE.md"), "utf8");
    check("intacte, la formulation de la 3.4.15 est mise à jour à la synchronisation suivante", r.updated?.includes("db-egress-reads") && !r.keptEdited?.includes("db-egress-reads"), JSON.stringify(r));
    check("... le nouveau texte en place, l'ancien parti, une seule fois", after.includes(text) && !after.includes(SHIPPED) && (after.match(/rule:db-egress-reads/g) ?? []).length === 1);
  }
  {
    const dir = project(["<!-- rule:db-egress-reads -->", `- ${SHIPPED} Et ma précision à moi.`]);
    const r = sync(dir);
    check("retouchée par la personne, elle reste la sienne, mot pour mot", r.keptEdited?.includes("db-egress-reads") && readFileSync(join(dir, "CLAUDE.md"), "utf8").includes("Et ma précision à moi."), JSON.stringify(r));
  }
}

console.log("\n── La règle de l'autre module de base (Postgres) dit les mêmes deux points ──");
{
  const pg = readFileSync(join(ROOT, "scripts", "db", "providers", "postgres", "index.mjs"), "utf8");
  check("(1) elle nomme findFirst, findMany et .select() sans liste de colonnes", /jamais de \\`findFirst\\`, de \\`findMany\\` ni de \\`\.select\(\)\\` sans liste de colonnes/.test(pg));
  check("(3) elle met en cache la lecture, pas la page, et ne promet plus « revalidate >= ... »", /mettre en cache la LECTURE, pas la page/.test(pg) && /ne protège rien dès que l'arbre de la page lit la requête/.test(pg) && !/\\`revalidate\\` >= \$\{/.test(pg));
}

console.log("\n── Les copies de la règle dans les skills ──");
{
  const read = (rel) => (existsSync(join(ROOT, rel)) ? readFileSync(join(ROOT, rel), "utf8") : null);
  const addDb = read("skills/add-db/SKILL.md");
  // Only the /add-db that describes the reading doctrine (the solo's, the collaborator's): the
  // administrator's provisions the database and says nothing of how the code reads it.
  // Le solo et le collaborateur sont en anglais depuis R7b-1 (décision 16).
  if (addDb !== null && /reading doctrine/.test(addDb)) check("/add-db ne promet plus « revalidate >= 600 » et dit la lecture mise en cache", !/`revalidate` >= 600/.test(addDb) && !/never goes below 600/.test(addDb) && /read cached for an hour/.test(addDb));
  // Les puces que /install-project écrit dans le CLAUDE.md d'un projet, en anglais depuis R7b-2 : lues
  // en français, la vérification se taisait (aucune puce « - Cache : »), d'où le compte ci-dessous.
  let bullets = 0;
  for (const rel of ["skills/add-db/SKILL.md", "skills/install-project/SKILL.md"]) {
    const s = read(rel);
    if (s === null || !/- Cache:/.test(s)) continue;
    bullets += 1;
    check(`${rel} : la puce « Cache » met la lecture en cache, la puce « Requêtes » nomme findFirst`, /- Cache: cache the read, not the page/.test(s) && !/(?:utilise|uses?) \\`revalidate\\` >= 600/.test(s) && /never a \\`findFirst\\` or a \\`findMany\\` without \\`columns\\`/.test(s));
  }
  if (read("skills/install-project/SKILL.md") !== null) check("... /install-project porte bien ces puces, la vérification ne se tait pas (R7b-2)", bullets > 0);
  const optimize = read("skills/optimize/SKILL.md");
  if (optimize !== null) check("/optimize ne prend plus 600 s pour seuil, et cherche la page qui lit la requête", !/revalidate` (?:below|sous) 600/.test(optimize) && /whose tree reads the request/.test(optimize));
}

for (const d of boxes) rmSync(d, { recursive: true, force: true });
console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.error(`${failures} ECHEC(S)`);
  process.exit(1);
}
