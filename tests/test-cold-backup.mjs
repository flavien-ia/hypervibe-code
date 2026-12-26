#!/usr/bin/env node
// test-cold-backup.mjs - The cold backup a person's own Claude takes of a project on a schedule
// (scripts/save-project/cold-backup.mjs, decided on 10/12/2026), with a snapshot and a storage
// handed over. No network, no account, no vault, no scheduled task.
//
// What it holds: the complete snapshot stays on the computer, the latest four of the project and
// nothing else of the folder removed; its light copy goes to the backups' storage, under cold/ in
// the bucket kept for the exports (made when it is not there), read back, the latest four kept and
// the weekly exports beside them never touched; a storage that refuses, a copy too heavy, a closed
// vault are said and never lose the snapshot; only a backup that went well to its end is noted as
// such; partial backups never push out the last complete one, on the computer nor in the storage, an
// archive made before the archives said whether they are complete counting as one that could be;
// the start of a session says one line when a scheduled backup stopped running, and nothing
// otherwise; the light copy carries no value of the environment and no file of the storage; the
// scheduled task is created by /save-project, which /bootstrap and /add-backup-db offer.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const load = (...p) => import(pathToFileURL(join(ROOT, "scripts", ...p)).href);
const lire = (...p) => (existsSync(join(ROOT, ...p)) ? readFileSync(join(ROOT, ...p), "utf8").replace(/\r\n/g, "\n") : null);

const HOME = mkdtempSync(join(tmpdir(), "hv-cold-home-"));
const ENV = { HYPERVIBE_STACK_HOME: HOME };
const { EXIT } = await load("stack", "contract.mjs");
const cold = await load("save-project", "cold-backup.mjs");
const { zipDirectory } = await load("_zip.mjs");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 400)})` : ""}`);
}

const PROJECT = "vitrine";
const dirs = [HOME];
const folder = (prefix) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};
const stamp = (n) => `2026${String(n).padStart(2, "0")}01-030000`;
/** What builds the snapshot, in memory: a complete zip in the folder, and its light copy aside. */
function snapshotDouble({ n = 12, status = "ok", fail = false, lightBytes = 20 } = {}) {
  const calls = [];
  const lights = [];
  const fn = ({ project, out, light }) => {
    calls.push({ project, out, light });
    if (fail) return { code: 1, report: { status: "error", reason: "le dépôt est illisible" } };
    const zipPath = join(out, `${project}-snapshot-${stamp(n)}.zip`);
    writeFileSync(zipPath, "complet");
    let lightZipPath = null;
    if (light) {
      lightZipPath = join(folder("hv-cold-light-"), `${project}-snapshot-${stamp(n)}-light.zip`);
      writeFileSync(lightZipPath, Buffer.alloc(lightBytes, 1));
      lights.push(lightZipPath);
    }
    return { code: 0, report: { status, project, zipPath, zipSize: "7 B", ...(lightZipPath ? { lightZipPath } : {}), ...(status === "partial" ? { incompleteSteps: [{ step: "storage", status: "partial" }] } : {}) } };
  };
  return { fn, calls, lights };
}
/** A storage in memory, opened as the backups' storage is. */
function storageDouble({ exists = true, refuse = null, forget = false, objectAccess = true, unreadable = false } = {}) {
  const objects = new Map();
  const calls = [];
  const module = {
    meta: { provider: "stockage-memoire", displayName: "Stockage en mémoire", unsupported: objectAccess ? {} : { objectAccess: "scripts/storage/providers/memoire/SETUP.md#objects" } },
    async exportPlace(project, { residency, inspect } = {}) {
      calls.push(["exportPlace", { residency, inspect }]);
      return { exists, bucket: { name: `${project}-exports`, residency } };
    },
    async createBucket(bucket) {
      calls.push(["createBucket", bucket.name]);
      return { created: true };
    },
  };
  if (objectAccess) {
    module.objectAccess = (bucket) => ({
      async list() {
        return [...objects.keys()].map((key) => ({ key, size: objects.get(key).length }));
      },
      async get(key) {
        calls.push(["get", key]);
        if (unreadable || !objects.has(key)) throw new Error("absent");
        return objects.get(key);
      },
      async put(key, bytes) {
        if (refuse) throw Object.assign(new Error(refuse.message), { code: refuse.code });
        calls.push(["put", bucket.name, key]);
        if (!forget) objects.set(key, Buffer.from(bytes));
      },
      async delete(key) {
        calls.push(["delete", key]);
        objects.delete(key);
      },
    });
  }
  const open = async ({ projectDir }) => ({ provider: "stockage-memoire", displayName: "Stockage en mémoire", module, projectDir, backups: { own: true, source: "default", residency: null } });
  return { open, objects, calls };
}

try {
  console.log("── Un passage ──");
  {
    const dir = folder("hv-cold-projet-");
    const out = folder("hv-cold-poste-");
    const snap = snapshotDouble();
    const st = storageDouble({ exists: false });
    st.objects.set("exports/2026-11-30/_summary.json", Buffer.from("{}"));
    const r = await cold.run({ project: PROJECT, projectDir: dir, out, env: ENV, snapshot: snap.fn, open: st.open, now: new Date("2026-12-01T03:00:00Z") });
    check("la sauvegarde complète est sur le poste, dans le dossier demandé", r.code === 0 && r.out.ok === true && r.out.complete === true && existsSync(join(out, `${PROJECT}-snapshot-${stamp(12)}.zip`)), JSON.stringify(r.out));
    check("... et sa copie légère est demandée avec elle", snap.calls.length === 1 && snap.calls[0].light === true);
    check("la copie légère part dans le compartiment des exports, sous cold/, créé quand il n'existe pas", st.calls.some((c) => c[0] === "createBucket" && c[1] === `${PROJECT}-exports`) && st.objects.has(`cold/${PROJECT}-snapshot-${stamp(12)}-light.zip`) && r.out.storage.sent === true && r.out.storage.bucket === `${PROJECT}-exports`, JSON.stringify(r.out.storage));
    check("... les exports de la semaine, à côté, ne sont pas touchés", st.objects.has("exports/2026-11-30/_summary.json") && !st.calls.some((c) => c[0] === "delete"));
    check("... et le fichier temporaire de la copie légère est retiré du poste", snap.lights.length === 1 && !existsSync(snap.lights[0]));
    const noted = cold.status({ projectDir: dir, env: ENV });
    check("une sauvegarde allée au bout est notée, avec son moment et son fichier", noted.lastOk === "2026-12-01T03:00:00.000Z" && /snapshot-20261201-030000\.zip$/.test(noted.lastZip ?? ""), JSON.stringify(noted));
  }

  console.log("\n── Ce qui est gardé ──");
  {
    const dir = folder("hv-cold-projet-");
    const out = folder("hv-cold-poste-");
    for (const n of [5, 6, 7, 8, 9]) writeFileSync(join(out, `${PROJECT}-snapshot-${stamp(n)}.zip`), "ancien");
    writeFileSync(join(out, "notes.txt"), "à garder");
    writeFileSync(join(out, `autre-snapshot-${stamp(1)}.zip`), "un autre projet");
    const st = storageDouble();
    for (const n of [5, 6, 7, 8, 9]) st.objects.set(`cold/${PROJECT}-snapshot-${stamp(n)}-light.zip`, Buffer.from("x"));
    st.objects.set("cold/lisez-moi.txt", Buffer.from("x"));
    const r = await cold.run({ project: PROJECT, projectDir: dir, out, env: ENV, snapshot: snapshotDouble({ n: 10 }).fn, open: st.open });
    const here = readdirSync(out).sort();
    check("sur le poste : les quatre dernières du projet restent, les plus anciennes partent", r.out.kept === 4 && r.out.removed === 2 && cold.snapshotsIn(here, PROJECT).length === 4 && !here.includes(`${PROJECT}-snapshot-${stamp(5)}.zip`) && here.includes(`${PROJECT}-snapshot-${stamp(10)}.zip`), here.join(", "));
    check("... et rien d'autre du dossier n'est touché (un autre fichier, la sauvegarde d'un autre projet)", here.includes("notes.txt") && here.includes(`autre-snapshot-${stamp(1)}.zip`));
    const there = [...st.objects.keys()].sort();
    check("dans le stockage : les quatre dernières copies restent, et rien d'autre n'est touché", r.out.storage.kept === 4 && r.out.storage.removed === 2 && there.filter((k) => /-light\.zip$/.test(k)).length === 4 && there.includes("cold/lisez-moi.txt") && !there.includes(`cold/${PROJECT}-snapshot-${stamp(5)}-light.zip`), there.join(", "));
    check("les noms que ce harnais écrit, et eux seuls", JSON.stringify(cold.snapshotsIn(["vitrine-snapshot-20260101-030000.zip", "vitrine-snapshot-20260201-030000-light.zip", "vitrine-snapshot-x.zip", "vitrine2-snapshot-20260101-030000.zip"], "vitrine")) === JSON.stringify(["vitrine-snapshot-20260101-030000.zip"]) && JSON.stringify(cold.snapshotsIn(["vitrine-snapshot-20260201-030000-light.zip", "vitrine-snapshot-20260101-030000.zip"], "vitrine", { light: true })) === JSON.stringify(["vitrine-snapshot-20260201-030000-light.zip"]));
  }

  console.log("\n── La dernière complète n'est jamais chassée par des partielles ──");
  {
    // Real archives: `complete` and `partial` as the backup writes them now, `old...` as it wrote
    // them before (its report in the manifest, nothing that says whether the archive is complete).
    const FENCE = "`".repeat(3);
    const archive = async (path, kind) => {
      const root = join(folder("hv-cold-archive-"), "vitrine");
      mkdirSync(join(root, "code"), { recursive: true });
      writeFileSync(join(root, "code", "SNAPSHOT.json"), JSON.stringify({ complete: true, note: "un fichier du projet" }));
      const steps = { "git-bundle": { status: kind === "oldHole" ? "partial" : "ok" }, storage: { status: "skipped", reason: "no bucket" } };
      if (kind === "oldSkipped") steps["git-bundle"].untracked = { copied: 1, skipped: [{ file: "x.mov", reason: "61 MB > 50 MB" }] };
      if (kind.startsWith("old")) writeFileSync(join(root, "MANIFEST.md"), ["# Snapshot", "", "## Rapport d'exécution", "", `${FENCE}json`, JSON.stringify(steps, null, 2), FENCE, ""].join("\n"));
      else writeFileSync(join(root, "SNAPSHOT.json"), JSON.stringify({ format: 1, complete: kind === "complete" }));
      await zipDirectory(root, path);
      return path;
    };
    const name = (n, light = false) => `${PROJECT}-snapshot-${stamp(n)}${light ? "-light" : ""}.zip`;
    const months = (names, light) => cold.snapshotsIn(names, PROJECT, { light }).map((x) => Number(/-2026(\d\d)/.exec(x)[1])).reverse().join();
    /** Archives of the months given, on the computer and in the storage, then one backup more. */
    const scene = async (kinds, { local = true, status = "partial", unreadable = false } = {}) => {
      const out = folder("hv-cold-poste-");
      const aside = folder("hv-cold-copies-");
      const st = storageDouble({ unreadable });
      for (const [n, kind] of Object.entries(kinds)) {
        if (local) await archive(join(out, name(n)), kind);
        st.objects.set(`cold/${name(n, true)}`, readFileSync(await archive(join(aside, name(n, true)), kind)));
      }
      const r = await cold.run({ project: PROJECT, projectDir: folder("hv-cold-projet-"), out, env: ENV, snapshot: snapshotDouble({ n: 12, status }).fn, open: st.open });
      return { out: r.out, here: months(readdirSync(out), false), there: months([...st.objects.keys()].map((k) => k.slice(5)), true), gets: st.calls.filter((c) => c[0] === "get").length };
    };
    const PARTIALS = { 5: "partial", 6: "partial", 7: "partial", 8: "partial" };
    let s = await scene({ 3: "complete", 4: "complete", ...PARTIALS });
    check("sur le poste : la dernière complète reste, au-delà des quatre, et la complète d'avant part", s.here === "4,6,7,8,12" && s.out.keptBeyond?.join() === name(4) && s.out.kept === 5 && s.out.removed === 2, JSON.stringify(s));
    check("dans le stockage aussi, son état lu dans la sauvegarde du poste sans rien télécharger", s.there === "4,6,7,8,12" && s.out.storage.keptBeyond?.join() === name(4, true) && s.gets === 0, JSON.stringify(s));
    s = await scene({ 3: "complete", 4: "complete", ...PARTIALS }, { local: false });
    check("... et lu dans la copie elle-même quand le poste n'a plus la sauvegarde", s.there === "4,6,7,8,12" && s.gets > 0, JSON.stringify(s));
    s = await scene({ 3: "complete", 4: "complete", ...PARTIALS }, { local: false, unreadable: true });
    check("... un stockage qui ne rend pas ses copies : aucune n'est retirée tant que rien ne dit laquelle est complète", s.there === "3,4,5,6,7,8,12", JSON.stringify(s));
    s = await scene({ 3: "old", 4: "old", 5: "oldHole", 6: "partial", 7: "partial", 8: "partial" });
    check("des archives d'avant ce contrôle, sans trou connu : dans le doute, la plus récente reste", s.here === "4,6,7,8,12" && s.there === "4,6,7,8,12", JSON.stringify(s));
    s = await scene({ 3: "old", 4: "oldSkipped", ...PARTIALS });
    check("... une ancienne dite « ok » dont le rapport nomme des fichiers écartés n'est pas complète", s.here === "3,6,7,8,12", JSON.stringify(s));
    s = await scene({ 3: "complete", 4: "old", ...PARTIALS });
    check("... une douteuse plus récente ne remplace pas la dernière complète", s.here === "3,6,7,8,12", JSON.stringify(s));
    s = await scene({ 3: "complete", 4: "complete", ...PARTIALS }, { status: "ok" });
    check("une nouvelle sauvegarde complète : les quatre dernières, comme avant", s.here === "6,7,8,12" && s.there === "6,7,8,12" && s.out.keptBeyond === undefined, JSON.stringify(s));
  }

  console.log("\n── Ce qui ne perd jamais la sauvegarde du poste ──");
  {
    const scene = async (stOptions, snapOptions = {}, runOptions = {}) => {
      const dir = folder("hv-cold-projet-");
      const out = folder("hv-cold-poste-");
      const st = storageDouble(stOptions);
      const r = await cold.run({ project: PROJECT, projectDir: dir, out, env: ENV, snapshot: snapshotDouble(snapOptions).fn, open: st.open, ...runOptions });
      return { r, st, dir, out, noted: cold.status({ projectDir: dir, env: ENV }) };
    };
    let s = await scene({ refuse: { message: "AccessDenied" } });
    check("un stockage qui refuse : dit, la sauvegarde reste sur le poste, et elle n'est pas notée comme allée au bout", s.r.code === 0 && s.r.out.ok === true && s.r.out.complete === false && s.r.out.storage.sent === false && s.r.out.storage.reason === "refused" && readdirSync(s.out).length === 1 && s.noted.lastOk === null && typeof s.noted.lastRun === "string", JSON.stringify(s.r.out));
    s = await scene({ refuse: { message: "coffre fermé", code: EXIT.LOCKED } });
    check("un coffre fermé au moment d'envoyer : dit comme tel, la sauvegarde reste", s.r.code === 0 && s.r.out.storage.reason === "vault-closed" && s.r.out.complete === false && readdirSync(s.out).length === 1, JSON.stringify(s.r.out.storage));
    s = await scene({ forget: true });
    check("une copie que le stockage ne liste pas après l'avoir prise : pas envoyée, et dit", s.r.out.storage.sent === false && s.r.out.storage.reason === "not-read-back", JSON.stringify(s.r.out.storage));
    s = await scene({ objectAccess: false });
    check("un stockage qui ne prend pas de copie d'ici : dit, avec sa fiche", s.r.out.storage.reason === "unsupported" && /#objects$/.test(s.r.out.storage.procedure ?? ""), JSON.stringify(s.r.out.storage));
    s = await scene({}, { lightBytes: cold.LIGHT_MAX_BYTES + 1 });
    check("une copie légère trop lourde : elle reste sur le poste, rien n'est envoyé", s.r.out.storage.reason === "too-large" && s.st.calls.every((c) => c[0] !== "put"), JSON.stringify(s.r.out.storage));
    s = await scene({}, { status: "partial" });
    check("une sauvegarde partielle : gardée, ses manques nommés, et pas notée comme allée au bout", s.r.code === 0 && s.r.out.complete === false && s.r.out.snapshot.status === "partial" && s.r.out.snapshot.incompleteSteps?.length === 1 && s.noted.lastOk === null, JSON.stringify(s.r.out));
    s = await scene({}, { fail: true });
    check("une sauvegarde qui ne se fait pas : code 1, sa raison, rien d'envoyé", s.r.code === EXIT.ERROR && s.r.out.ok === false && /illisible/.test(s.r.out.detail ?? "") && s.st.calls.length === 0, JSON.stringify(s.r.out));
    s = await scene({}, {}, { storage: false });
    check("sans le stockage (--no-storage) : la sauvegarde du poste seule, complète, rien d'envoyé", s.r.out.complete === true && s.r.out.storage.reason === "not-asked" && s.st.calls.length === 0 && s.noted.lastOk !== null, JSON.stringify(s.r.out));
  }

  console.log("\n── L'avis du début de session ──");
  {
    const DAY = 86400000;
    const t0 = Date.parse("2026-12-01T09:00:00Z");
    const dir = folder("hv-cold-projet-");
    check("un projet sans sauvegarde planifiée : rien", cold.noticeOf(dir, { env: ENV, now: t0 }) === null);
    cold.register({ project: PROJECT, projectDir: dir, everyDays: 7, env: ENV, now: new Date(t0) });
    check("planifiée depuis peu, pas encore passée : rien", cold.noticeOf(dir, { env: ENV, now: t0 + 3 * DAY }) === null);
    const never = cold.noticeOf(dir, { env: ENV, now: t0 + 15 * DAY });
    check("planifiée, jamais allée au bout après deux périodes : une ligne, qui nomme le projet", /^\[Hypervibe\] /.test(never ?? "") && /vitrine/.test(never) && /never run/.test(never) && !never.includes("\n"), never);
    await cold.run({ project: PROJECT, projectDir: dir, out: folder("hv-cold-poste-"), env: ENV, snapshot: snapshotDouble().fn, open: storageDouble().open, now: new Date(t0 + 16 * DAY) });
    check("après une sauvegarde allée au bout : rien", cold.noticeOf(dir, { env: ENV, now: t0 + 20 * DAY }) === null);
    const late = cold.noticeOf(dir, { env: ENV, now: t0 + 16 * DAY + 15 * DAY });
    check("plus de deux périodes après la dernière : une ligne, avec le nombre de jours", /15 days ago/.test(late ?? "") && /every 7 days/.test(late), late);
    check("le même dossier écrit autrement est le même projet", cold.noticeOf(`${dir}${process.platform === "win32" ? "\\" : "/"}`, { env: ENV, now: t0 + 16 * DAY + 15 * DAY }) === late);
    const gone = cold.unregister({ projectDir: dir, env: ENV });
    check("la planification retirée : plus d'avis, et ce qui a été noté reste", gone.unregistered === true && cold.noticeOf(dir, { env: ENV, now: t0 + 90 * DAY }) === null && cold.status({ projectDir: dir, env: ENV }).lastOk !== null);
    mkdirSync(join(HOME, ".hypervibe"), { recursive: true });
    writeFileSync(join(HOME, ".hypervibe", "cold-backups.json"), "{ illisible");
    check("un fichier d'état illisible : aucun avis, aucune erreur", cold.noticeOf(dir, { env: ENV, now: t0 }) === null);
  }

  console.log("\n── Ce que porte le harnais ──");
  {
    const snapshot = lire("scripts", "save-project", "build-snapshot.mjs") ?? "";
    check("la copie légère laisse les valeurs de l'environnement et les fichiers du stockage sur le poste", /--light-copy/.test(snapshot) && /rel === "env" \|\| rel\.startsWith\("env\/"\) \|\| rel === "storage" \|\| rel\.startsWith\("storage\/"\)/.test(snapshot));
    check("... et un fichier .env non suivi, copié avec le code, aussi", /code\/untracked\//.test(snapshot) && /\\\.env/.test(snapshot));
    check("... elle dit dans l'archive ce qu'elle ne porte pas", /LIGHT-COPY\.md/.test(snapshot) && /does NOT hold/.test(snapshot));
    const hooks = JSON.parse(lire("hooks", "hooks.json") ?? "{}");
    const start = (hooks.hooks?.SessionStart ?? []).flatMap((e) => e.hooks ?? []);
    const notice = start.find((x) => /scripts\/save-project\/cold-backup\.mjs\\?" notice$/.test(x.command ?? ""));
    check("le début de session lance l'avis, avec une limite courte, à côté du coffre", Boolean(notice) && (notice.timeout ?? 60) <= 10 && start.some((x) => /vault\.mjs\\?" sweep$/.test(x.command ?? "")), JSON.stringify(start));
    const save = lire("skills", "save-project", "SKILL.md") ?? "";
    check("/save-project crée la tâche planifiée, la note, et sait la retirer", /cold-backup\.mjs" register --project/.test(save) && /cold-backup\.mjs" unregister/.test(save) && /--scheduled/.test(save) && /backup-<PROJECT_NAME>/.test(save));
    check("... le passage planifié ne pose aucune question et n'ouvre aucune fenêtre", /ask nothing, open no window/.test(save) && /cold-backup\.mjs" run --project "<PROJECT_NAME>" --project-dir "<project-root>"/.test(save));
    check("... et dit ce que la tâche coûte et quand elle tourne", /while the Claude app is open/.test(save) && /subscription/.test(save));
    const bootstrap = lire("skills", "bootstrap", "SKILL.md") ?? "";
    check("/bootstrap dit où vivent les sauvegardes de la base et propose la sauvegarde planifiée, par une question posée seule", /Backups - A copy that does not depend on one provider/.test(bootstrap) && /asked alone/.test(bootstrap) && /\/add-backup-db` sets it up, and has you create a key/.test(bootstrap));
    const backup = lire("skills", "add-backup-db", "SKILL.md") ?? "";
    check("/add-backup-db propose d'abord la sauvegarde planifiée, puis la copie par le dépôt", /cold-backup\.mjs" status --project-dir/.test(backup) && backup.indexOf("a weekly backup by my Claude") > 0 && backup.indexOf("a weekly backup by my Claude") < backup.indexOf("by my code repository, even with my computer off"));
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
