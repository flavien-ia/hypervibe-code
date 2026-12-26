#!/usr/bin/env node
// test-storage-backups.mjs - Where a project's backups go (scripts/storage/backups.mjs): the
// project's own storage unless its stack manifest names another, the entry that names it, and the
// storage it opens. No network, no account, no vault: the keys are handed over, and never read.
//
// What it holds: a project that never chose keeps its backups in its own storage, and nothing is
// written; the entry names a storage module this harness ships, by its name and nothing else (never
// a path, never an option a project's manifest may not set, never a key it does not know); a
// manifest that cannot be read is an error, never the default; recording moves that one entry and
// nothing else of the manifest, and the project's own storage, named, takes the entry away; the
// destination opened is a storage like any other, a module of its own when it is another one than
// the project's (the two never share a configuration); a destination asked for and not recorded
// writes nothing; the exports' residency is the project's bucket's in its own storage, the one the
// destination was given, else the EU, in another.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts");
const load = (...p) => import(pathToFileURL(join(SCRIPTS, ...p)).href);

// The machine's own manifest and choices are never read here: an empty home, no forced provider.
const HOME = mkdtempSync(join(tmpdir(), "hv-backups-home-"));
process.env.HYPERVIBE_STACK_HOME = HOME;
delete process.env.HYPERVIBE_STACK_STORAGE;

const { EXIT } = await load("stack", "contract.mjs");
const { resolveProvider } = await load("stack", "resolve.mjs");
const { BACKUPS_KEY, backupsDestination, recordBackupsDestination, openBackupsStorage } = await load("storage", "backups.mjs");
const { residencyOf, storageOf } = await load("db", "export.mjs");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 400)})` : ""}`);
}
function thrown(fn) {
  try {
    fn();
    return null;
  } catch (e) {
    return e;
  }
}
async function thrownAsync(fn) {
  try {
    await fn();
    return null;
  } catch (e) {
    return e;
  }
}

// The storage a project gets here when it says nothing: this harness's own choice, else the default.
const OWN = resolveProvider("storage", { projectDir: HOME }).provider;
const OTHER = OWN === "s3" ? "r2" : "s3";
const dirs = [HOME];
/** A project's folder, with the stack manifest given (an object, a raw text, or none). */
function project(stack) {
  const dir = mkdtempSync(join(tmpdir(), "hv-backups-"));
  dirs.push(dir);
  if (stack !== undefined) {
    mkdirSync(join(dir, ".hypervibe"), { recursive: true });
    writeFileSync(join(dir, ".hypervibe", "stack.json"), typeof stack === "string" ? stack : `${JSON.stringify(stack, null, 2)}\n`);
  }
  return dir;
}
const stackOf = (dir) => (existsSync(join(dir, ".hypervibe", "stack.json")) ? JSON.parse(readFileSync(join(dir, ".hypervibe", "stack.json"), "utf8")) : null);
/** Keys handed over, which nothing here reads: opening a storage asks for none. */
const credential = () => {
  throw new Error("la recette ne lit aucune clé");
};

try {
  console.log("── Un projet qui n'a rien choisi ──");
  {
    const dir = project();
    const d = backupsDestination(dir);
    check("ses sauvegardes vont dans son propre stockage, et c'est le choix par défaut", d.own === true && d.source === "default" && d.provider === OWN && d.residency === null, JSON.stringify(d));
    check("... rien n'est écrit pour le dire", stackOf(dir) === null);
    const st = await openBackupsStorage({ projectDir: dir, credential });
    check("... le stockage ouvert est celui du projet", st.provider === OWN && st.backups?.own === true && st.backups.source === "default", JSON.stringify(st.backups));
  }

  console.log("\n── L'entrée du manifeste ──");
  {
    let d = backupsDestination(project({ [BACKUPS_KEY]: OTHER }));
    check("un nom de stockage, seul : un autre stockage que celui du projet", d.own === false && d.source === "project" && d.provider === OTHER && JSON.stringify(d.options) === "{}", JSON.stringify(d));
    d = backupsDestination(project({ [BACKUPS_KEY]: { storage: { provider: "s3", preset: "scaleway" }, residency: "fr-par" } }));
    check("un stockage avec son préréglage et une résidence : lus tels quels", d.provider === "s3" && d.options.preset === "scaleway" && d.residency === "fr-par" && d.own === false, JSON.stringify(d));
    d = backupsDestination(project({ storage: OWN, [BACKUPS_KEY]: { storage: OWN } }));
    check("le stockage du projet, nommé sans rien d'autre : c'est le sien", d.own === true && d.source === "project", JSON.stringify(d));
    d = backupsDestination(project({ [BACKUPS_KEY]: { storage: OWN, residency: "eu" } }));
    check("... avec une résidence à lui : une destination à part", d.own === false && d.residency === "eu", JSON.stringify(d));

    const refused = (stack) => thrown(() => backupsDestination(project(stack)));
    let e = refused({ [BACKUPS_KEY]: { storage: "../ailleurs/module" } });
    check("un chemin à la place d'un nom : refusé, jamais chargé", e?.code === EXIT.ERROR && /never a path/.test(e.message), e?.message);
    e = refused({ [BACKUPS_KEY]: { storage: { provider: "s3", endpoint: "https://ailleurs.exemple" } } });
    check("une option qu'un manifeste de projet ne peut pas poser (il arrive avec un clone) : refusée, nommée", e?.code === EXIT.ERROR && /"endpoint"/.test(e.message) && /clone/.test(e.message), e?.message);
    e = refused({ [BACKUPS_KEY]: { storage: "s3", cle: "valeur" } });
    check("une clé que l'entrée ne connaît pas : refusée, nommée", e?.code === EXIT.ERROR && /"cle"/.test(e.message), e?.message);
    e = refused({ [BACKUPS_KEY]: { residency: "eu" } });
    check("une entrée sans stockage : refusée", e?.code === EXIT.ERROR && /needs a "storage"/.test(e.message), e?.message);
    e = refused({ [BACKUPS_KEY]: { storage: "s3", residency: "Paris, France" } });
    check("une résidence qui n'est pas un nom de résidence : refusée", e?.code === EXIT.ERROR && /residency/.test(e.message), e?.message);
    e = refused("{ ceci n'est pas du JSON");
    check("un manifeste illisible : une erreur, jamais le choix par défaut", e?.code === EXIT.ERROR && /Unreadable stack manifest/.test(e.message), e?.message);
  }

  console.log("\n── Enregistrer la destination ──");
  {
    const dir = project({ storage: OWN, host: "vercel" });
    let r = recordBackupsDestination(dir, { provider: "s3", options: { preset: "scaleway" }, residency: "fr-par" });
    check("l'entrée est écrite, avec son préréglage et sa résidence", r.changed === true && JSON.stringify(stackOf(dir)[BACKUPS_KEY]) === JSON.stringify({ storage: { provider: "s3", preset: "scaleway" }, residency: "fr-par" }), JSON.stringify(stackOf(dir)));
    check("... et rien d'autre du manifeste ne bouge", stackOf(dir).storage === OWN && stackOf(dir).host === "vercel" && Object.keys(stackOf(dir)).length === 3);
    r = recordBackupsDestination(dir, { provider: "s3", options: { preset: "scaleway" }, residency: "fr-par" });
    check("la même une seconde fois : rien n'est réécrit", r.changed === false);
    r = recordBackupsDestination(dir, { provider: OTHER });
    check("un nom seul s'écrit comme un nom", r.changed === true && JSON.stringify(stackOf(dir)[BACKUPS_KEY]) === JSON.stringify({ storage: OTHER }), JSON.stringify(stackOf(dir)));
    r = recordBackupsDestination(dir, { provider: null });
    check("revenir au stockage du projet retire l'entrée", r.changed === true && !(BACKUPS_KEY in stackOf(dir)) && stackOf(dir).storage === OWN);
    let e = thrown(() => recordBackupsDestination(dir, { provider: "un-stockage-inconnu" }));
    check("un stockage que ce harnais ne livre pas : refusé (7), rien n'est écrit", e?.code === EXIT.NOT_CONFIGURED && !(BACKUPS_KEY in stackOf(dir)), e?.message);
    e = thrown(() => recordBackupsDestination(dir, { provider: "s3", options: { endpoint: "https://ailleurs.exemple" } }));
    check("une option interdite : refusée, rien n'est écrit", e?.code === EXIT.ERROR && !(BACKUPS_KEY in stackOf(dir)), e?.message);
    const neuf = project();
    r = recordBackupsDestination(neuf, { provider: OTHER });
    check("un projet sans manifeste de pile : il est créé, avec cette seule entrée", r.changed === true && JSON.stringify(stackOf(neuf)) === JSON.stringify({ [BACKUPS_KEY]: { storage: OTHER } }));
  }

  console.log("\n── Le stockage ouvert ──");
  {
    const dir = project({ [BACKUPS_KEY]: { storage: { provider: "s3", preset: "scaleway" }, residency: "fr-par" } });
    const own = await (await load("storage", "storage.mjs")).openStorage({ projectDir: dir, credential });
    const st = await openBackupsStorage({ projectDir: dir, credential });
    check("un autre stockage que celui du projet : ouvert comme un stockage, sous son nom", st.provider === "s3" && st.backups?.own === false && st.backups.source === "project" && st.backups.residency === "fr-par" && typeof st.module.exportPlace === "function", JSON.stringify(st.backups));
    check("... un module à lui : il ne partage pas sa configuration avec le stockage du projet, ouvert dans le même processus", own.provider === OWN && st.module !== own.module);
    check("la résidence des exports, dans un autre stockage : celle que la destination a reçue", residencyOf(st) === "fr-par");
    const eu = await openBackupsStorage({ projectDir: project({ [BACKUPS_KEY]: OTHER }), credential });
    check("... sans résidence dite : l'Union européenne", residencyOf(eu) === "eu", residencyOf(eu));

    const projet = project();
    mkdirSync(join(projet, ".hypervibe"), { recursive: true });
    writeFileSync(join(projet, ".hypervibe", "resources.json"), JSON.stringify({ resources: [{ kind: "storage-bucket", name: "vitrine-assets", residency: "weur" }] }));
    const sien = await openBackupsStorage({ projectDir: projet, credential });
    check("dans le stockage du projet : la résidence de son propre compartiment, comme avant", sien.backups.own === true && residencyOf(sien) === "weur", residencyOf(sien));

    const asked = await openBackupsStorage({ projectDir: projet, entry: { provider: "s3", options: { preset: "scaleway" }, residency: null }, credential });
    check("une destination demandée et pas encore enregistrée : ouverte, et rien n'est écrit", asked.provider === "s3" && asked.backups.own === false && asked.backups.source === "asked" && stackOf(projet) === null, JSON.stringify(asked.backups));
    const same = await openBackupsStorage({ projectDir: projet, entry: { provider: OWN, options: {}, residency: null }, credential });
    check("... le stockage du projet, demandé par son nom : c'est le sien", same.backups.own === true && same.provider === OWN);
    const viaExport = await storageOf(projet, null, { provider: "s3", options: { preset: "scaleway" }, residency: "nl-ams" });
    check("la mise en place de l'export ouvre la destination qu'on lui demande", viaExport.provider === "s3" && viaExport.backups.own === false && residencyOf(viaExport) === "nl-ams", JSON.stringify(viaExport.backups));

    const inconnu = await thrownAsync(() => openBackupsStorage({ projectDir: project({ [BACKUPS_KEY]: "un-stockage-inconnu" }), credential }));
    check("un stockage que ce harnais ne livre pas : refusé (7), en nommant qui l'a choisi", inconnu?.code === EXIT.NOT_CONFIGURED && /un-stockage-inconnu/.test(inconnu.message) && /stack\.json/.test(inconnu.message), inconnu?.message);
  }

  console.log("\n── La commande de la façade ──");
  {
    const { runCli } = await load("storage", "storage.mjs");
    const dir = project({ storage: OWN });
    let r = await runCli(["backups", "--project-dir", dir]);
    check("lire : le stockage du projet, par défaut, sans rien écrire", r.code === 0 && r.out.own === true && r.out.source === "default" && r.out.storage === OWN && r.out.changed === undefined && !(BACKUPS_KEY in stackOf(dir)), JSON.stringify(r.out));
    r = await runCli(["backups", "--set", "s3", "--preset", "scaleway", "--residency", "fr-par", "--project-dir", dir]);
    check("choisir un autre stockage : enregistré, et le fichier à commiter est nommé", r.code === 0 && r.out.own === false && r.out.storage === "s3" && r.out.options?.preset === "scaleway" && r.out.residency === "fr-par" && r.out.changed === true && JSON.stringify(r.out.commit) === JSON.stringify([".hypervibe/stack.json"]), JSON.stringify(r.out));
    r = await runCli(["backups", "--project-dir", dir]);
    check("... relu ensuite tel qu'il a été choisi", r.out.own === false && r.out.source === "project" && r.out.storage === "s3");
    r = await runCli(["backups", "--reset", "--project-dir", dir]);
    check("revenir au stockage du projet : l'entrée est retirée", r.code === 0 && r.out.own === true && r.out.changed === true && !(BACKUPS_KEY in stackOf(dir)), JSON.stringify(r.out));
    r = await runCli(["backups", "--set", OWN, "--project-dir", dir]);
    check("nommer le stockage du projet lui-même : rien n'est écrit", r.code === 0 && r.out.own === true && r.out.changed === false && !(BACKUPS_KEY in stackOf(dir)), JSON.stringify(r.out));
    r = await runCli(["backups", "--set", "../ailleurs", "--project-dir", dir]);
    check("un chemin à la place d'un nom : refusé, rien n'est écrit", r.code === EXIT.ERROR && !(BACKUPS_KEY in stackOf(dir)), JSON.stringify(r.out));
  }
} catch (e) {
  check("la recette va jusqu'au bout", false, e?.stack ?? e);
} finally {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.error(`${failures} ECHEC(S)`);
  process.exit(1);
}
