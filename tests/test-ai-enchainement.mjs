#!/usr/bin/env node
// test-ai-enchainement.mjs - The chain of steps /add-ai lays in an app (templates/ai/enchainement.ts),
// played for real with a database held in memory: what is tried again and what never is, the trace
// left by each run, an event received twice. The template's own code runs, its types removed by
// Node; only its two imports are doubled. The condition that takes a failed run back is SQL: it was
// played on PostgreSQL when it was written (24/12/2026), and is held here by its text.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
let checks = 0;
let failures = 0;
const check = (label, ok, detail = "") => {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${detail})`}`);
};

const source = readFileSync(join(ROOT, "templates", "ai", "enchainement.ts"), "utf8");
const table = readFileSync(join(ROOT, "templates", "ai", "enchainement-schema-snippet.ts"), "utf8");
const WORK = mkdtempSync(join(tmpdir(), "hv-enchainement-"));
try {
  writeFileSync(join(WORK, "double.mjs"), `
export const lignes = [];
let reprise = false;
export const reprendre = (v) => { reprise = v; };
export const eq = (colonne, id) => ({ id });
export const sql = (morceaux) => ({ texte: morceaux.join("?") });
export const aiRun = { id: "id", cle: "cle", statut: "statut", commenceLe: "commence_le" };
export const db = {
  insert: () => ({ values: (v) => ({ onConflictDoNothing: () => ({ returning: async () => {
    if (v.cle !== null && lignes.some((l) => l.cle === v.cle)) return [];
    lignes.push({ id: lignes.length + 1, ...v });
    return [{ id: lignes.length }];
  } }) }) }),
  update: () => ({ set: (v) => ({ where: (ou) => {
    if (ou.id) { Object.assign(lignes[ou.id - 1], structuredClone(v)); return Promise.resolve(); }
    return { returning: async () => (reprise ? (Object.assign(lignes.at(-1), v), [{ id: lignes.length }]) : []) };
  } }) }),
};
`);
  const js = stripTypeScriptTypes(source, { mode: "strip" })
    .replace(/from "(?:drizzle-orm|~\/server\/db|~\/server\/db\/schema)"/g, 'from "./double.mjs"')
    .replace("const PAUSE_MS = 2000;", "const PAUSE_MS = 1;");
  writeFileSync(join(WORK, "enchainement.mjs"), js);
  const { enchainer } = await import(pathToFileURL(join(WORK, "enchainement.mjs")).href);
  const { lignes, reprendre } = await import(pathToFileURL(join(WORK, "double.mjs")).href);

  let r = await enchainer({ nom: "tri", evenement: "e1" }, async (etape) => {
    const lu = await etape("lire", async () => 20);
    return etape("classer", async () => lu + 1);
  });
  check("les étapes se suivent, le résultat est rendu, la trace les garde toutes", r.statut === "fait" && r.resultat === 21 && lignes[0].statut === "fait" && lignes[0].etapes.map((e) => e.nom).join() === "lire,classer", JSON.stringify(lignes[0]));

  let joue = 0;
  r = await enchainer({ nom: "tri", evenement: "e1" }, async () => { joue += 1; });
  check("le même événement reçu deux fois n'est pas rejoué", r.statut === "deja-recu" && joue === 0 && lignes.length === 1);

  let essais = 0;
  await enchainer({ nom: "tri" }, async (etape) => etape("modele", async () => { essais += 1; if (essais === 1) throw new Error("raté"); }, { retenter: true }));
  check("une étape à retenter l'est une fois, et la trace le dit", essais === 2 && lignes[1].etapes[0].essais === 2 && lignes[1].etapes[0].ok === true);

  essais = 0;
  let dit = null;
  try {
    await enchainer({ nom: "tri", evenement: "e2" }, async (etape) => { await etape("envoyer", async () => { essais += 1; throw new Error("panne"); }); await etape("suite", async () => { essais += 100; }); });
  } catch (e) {
    dit = e.message;
  }
  check("une étape qui agit n'est jamais retentée d'elle-même, la suite ne part pas, l'erreur remonte et reste dans la trace", dit === "panne" && essais === 1 && lignes[2].statut === "echec" && lignes[2].erreur === "panne" && lignes[2].etapes[0].erreur === "panne", JSON.stringify(lignes[2]));

  reprendre(true);
  r = await enchainer({ nom: "tri", evenement: "e2" }, async (etape) => etape("envoyer", async () => "parti"));
  check("un passage en échec est repris sur sa propre ligne", r.statut === "fait" && lignes.length === 3 && lignes[2].statut === "fait" && lignes[2].erreur === null);

  check("la reprise se décide dans la mise à jour elle-même : un échec, ou un passage coupé depuis plus de 30 minutes", /= 'echec' or \(\$\{aiRun\.statut\} = 'en-cours' and \$\{aiRun\.commenceLe\} < now\(\) - interval '30 minutes'\)/.test(source));
  check("la fin vient de l'horloge de la base, comme le début", /finiLe: sql`now\(\)`/.test(source) && /\.default\(sql`now\(\)`\)/.test(table) && !/new Date\(/.test(source));
  check("un événement n'a qu'une ligne : sa clé est unique en base", /cle: text\("cle"\)\.unique\(\)/.test(table));
  const skill = readFileSync(join(ROOT, "skills", "add-ai", "SKILL.md"), "utf8");
  check("/add-ai pose les deux fichiers", skill.includes("enchainement.ts") && skill.includes("enchainement-schema-snippet.ts"));
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} vérifications`);
if (failures) process.exit(1);
