#!/usr/bin/env node
// test-db-export.mjs - The weekly export a project's repository runs (lot 7, step 6): the files the
// harness carries there (scripts/db/export/bundle.mjs) and the script itself
// (scripts/db/export/db-export.mjs), played for real in a folder laid out as the repository's,
// against a PostgreSQL server and an S3 storage kept in memory (fixtures/fake-pg.mjs,
// fixtures/fake-s3.mjs). No network, no account.
//
// What it holds: every file the repository carries imports nothing but Node and its neighbours; the
// script reads the names the database's contract freezes; an export is put in the folder of the day
// (in UTC), read back, and only then are the exports beyond the latest eight removed, and nothing
// else of the place; a folder of the day is whole or absent (an export that does not read back whole
// is taken back, a second run the same day leaves nothing of the first); a partial export, and one
// that reads no row, put and remove nothing and fail; a table that has not moved since the latest
// export is not read again, its file carried over inside the place; a refusal of the storage or
// of the database is said in one line, and told to the forge as an error; no connection, key or row
// is ever printed, and the forge is asked to mask the connection and the keys in its log.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const load = (...p) => import(pathToFileURL(join(SCRIPTS, ...p)).href);
const { EXPORT } = await load("db", "contract.mjs");
const { CI_CONTEXT, CI_CONTEXT_EXPORTS } = await load("forge", "contract.mjs");
const { exportFiles } = await load("db", "export", "bundle.mjs");
const { fakePg } = await load("..", "tests", "fixtures", "fake-pg.mjs");
const { startFakeS3 } = await load("..", "tests", "fixtures", "fake-s3.mjs");
const { memoryForge } = await load("..", "tests", "fixtures", "forge-memory.mjs");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 300)})` : ""}`);
}

const norm = (t) => t.trim().replace(/\s+/g, " ");
const TABLES_SQL = norm(`SELECT table_schema, table_name FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY table_schema, table_name`);
const COLUMNS_SQL = norm(`SELECT table_schema, table_name, column_name, data_type, is_nullable, column_default, ordinal_position FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY table_schema, table_name, ordinal_position`);
const rowsOf = (columns, rows) => ({ columns, rows, tag: `SELECT ${rows.length}` });
/** A database of two tables, as the export reads it. */
function answers({ clients = [["1", "Dupont"], ["2", "Martin"]], commandes = [["10", "1"]], broken = false } = {}) {
  return {
    [TABLES_SQL]: rowsOf(["table_schema", "table_name"], [["public", "clients"], ["public", "commandes"]]),
    [COLUMNS_SQL]: rowsOf(["table_schema", "table_name", "column_name", "data_type", "is_nullable", "column_default", "ordinal_position"], [["public", "clients", "id", "integer", "NO", null, "1"]]),
    'SELECT * FROM "public"."clients"': rowsOf(["id", "nom"], clients),
    'SELECT * FROM "public"."commandes"': broken ? { error: { code: "42501", message: "permission denied for table commandes" } } : rowsOf(["id", "client"], commandes),
  };
}

const KEYS = { accessKeyId: "CLE-EXPORT-RECETTE", secretAccessKey: "secret-du-stockage-de-recette" };
const BUCKET = "vitrine-exports";
const TODAY = new Date().toISOString().slice(0, 10);

/** A context of the forge's that writes down what the script tells the forge, one line each, in the
 *  file HV_CI_LOG names. */
const RECORDING = [
  'import { appendFileSync } from "node:fs";',
  ...CI_CONTEXT_EXPORTS.map((name) => `export function ${name}(...said) {\n  appendFileSync(process.env.HV_CI_LOG, JSON.stringify([${JSON.stringify(name)}, ...said]) + "\\n");\n  return null;\n}`),
  "",
].join("\n");
const told = (log) => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

/** A folder laid out as the repository's scripts folder: what the harness carries, and a context of
 *  the forge's (the memory forge's, silent, or one that writes down what it is told). */
const made = [];
function repositoryFolder({ authority = null, recording = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hv-db-export-depot-"));
  made.push(dir);
  const context = recording ? [{ path: CI_CONTEXT, content: RECORDING }] : memoryForge().module.ciFiles();
  for (const f of [...exportFiles({ authority }), ...context]) writeFileSync(join(dir, f.path), f.content);
  return dir;
}
/** One run of the script, as the repository's automation launches it: with what the repository
 *  hands over and nothing else. Never synchronous: the database and the storage it speaks to live
 *  in this process, and would not answer while it waits. */
function runIn(dir, env) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [join(dir, EXPORT.script)], { cwd: dir, env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT ?? "", TEMP: process.env.TEMP ?? "", TMP: process.env.TMP ?? "", ...env }, windowsHide: true });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const timer = setTimeout(() => child.kill(), 60_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, out });
    });
  });
}
const seed = (s3, keys) => {
  if (!s3.buckets.has(BUCKET)) s3.buckets.set(BUCKET, new Map());
  for (const k of keys) s3.buckets.get(BUCKET).set(k, Buffer.from("{}"));
};
const keysOf = (s3) => [...(s3.buckets.get(BUCKET)?.keys() ?? [])].sort();

let pg = null;
let s3 = null;
try {
  console.log("── Ce que le dépôt emporte ──");
  // The script runs where the harness is not: it is read from a folder laid out as the repository's,
  // next to what it imports, never from the harness's own folder.
  let script = null;
  let unloaded = null;
  try {
    script = await import(pathToFileURL(join(repositoryFolder(), EXPORT.script)).href);
  } catch (e) {
    unloaded = e;
  }
  check("le script se charge depuis un dossier tel que le dépôt le tient : tout ce qu'il importe y est", script !== null, unloaded?.message);
  {
    const files = exportFiles();
    const names = files.map((f) => f.path);
    check("le script et ce qu'il importe, à plat, sous les noms que le dépôt lit", JSON.stringify(names) === JSON.stringify([EXPORT.script, "pg-wire.mjs", "dump-core.mjs", "s3.mjs"]), names.join(", "));
    const bundled = new Set([...names, "ci-context.mjs"]);
    const astray = [];
    for (const f of files) {
      for (const m of f.content.matchAll(/^\s*import\s[^;]*?from\s+["']([^"']+)["']/gm)) {
        const spec = m[1];
        if (spec.startsWith("node:")) continue;
        if (!(spec.startsWith("./") && bundled.has(spec.slice(2)))) astray.push(`${f.path}: ${spec}`);
      }
    }
    check("chacun n'importe que Node et ses voisins : rien à installer dans le dépôt", astray.length === 0, astray.join(" | "));
    const withCa = exportFiles({ authority: "-----BEGIN CERTIFICATE-----\nRECETTE\n-----END CERTIFICATE-----\n" });
    check("l'autorité de la base l'accompagne quand elle en a une, sous son nom", withCa.some((f) => f.path === EXPORT.authorityFile && /RECETTE/.test(f.content)) && !files.some((f) => f.path === EXPORT.authorityFile));
    check("le script lit les noms que le contrat de la base fige : ses secrets, son autorité, son dossier, combien il garde", JSON.stringify({ ...script.ENV }) === JSON.stringify({ ...EXPORT.env }) && script.AUTHORITY === EXPORT.authorityFile && script.PREFIX === EXPORT.prefix && script.KEEP === EXPORT.keep);
    const dir = repositoryFolder({ authority: "PEM-DE-RECETTE" });
    check("l'autorité posée à côté est lue, et aucune quand il n'y en a pas", script.authorityOf(dir) === "PEM-DE-RECETTE" && script.authorityOf(repositoryFolder()) === null);
    const folders = ["exports/2026-01-05/a.json", "exports/2026-01-12/a.json", "exports/2026-01-12/b.json", "exports/notes.txt", "autre/2026-01-01/a.json", "exports/2026-1-3/a.json"];
    check("les dossiers du jour, les plus récents d'abord, et rien d'autre de l'endroit", JSON.stringify(script.dayFolders(folders)) === JSON.stringify(["exports/2026-01-12/", "exports/2026-01-05/"]) && JSON.stringify(script.foldersToRemove(folders, 1)) === JSON.stringify(["exports/2026-01-05/"]));
  }

  pg = await fakePg({ auth: "scram", answers: answers() });
  s3 = await startFakeS3(KEYS);
  const env = (over = {}) => ({
    [EXPORT.env.url]: pg.url(),
    [EXPORT.env.endpoint]: s3.endpoint,
    [EXPORT.env.region]: "auto",
    [EXPORT.env.bucket]: BUCKET,
    [EXPORT.env.accessKeyId]: KEYS.accessKeyId,
    [EXPORT.env.secretAccessKey]: KEYS.secretAccessKey,
    ...over,
  });
  const secretsIn = (out) => [pg.password, KEYS.secretAccessKey, pg.url()].filter((s) => out.includes(s));

  console.log("\n── Un passage ──");
  {
    seed(s3, []);
    const dir = repositoryFolder({ recording: true });
    const log = join(dir, "forge.log");
    const r = await runIn(dir, { ...env(), HV_CI_LOG: log });
    const keys = keysOf(s3);
    check("il exporte et le dit en une ligne", r.code === 0 && new RegExp(`^DB_EXPORT ok Exported to exports/${TODAY}/ \\(2 table\\(s\\), 3 row\\(s\\)\\); 1 export\\(s\\) kept\\.$`, "m").test(r.out), r.out);
    check("l'export est dans le dossier du jour, au format de /save-project", ["schema.json", "public.clients.json", "public.commandes.json", "_summary.json"].every((n) => keys.includes(`exports/${TODAY}/${n}`)), keys.join(", "));
    const clients = JSON.parse(String(s3.buckets.get(BUCKET).get(`exports/${TODAY}/public.clients.json`)));
    check("... avec les lignes de chaque table", JSON.stringify(clients) === JSON.stringify([{ id: "1", nom: "Dupont" }, { id: "2", nom: "Martin" }]), JSON.stringify(clients));
    check("aucune connexion, aucune clé, aucune ligne n'est affichée", secretsIn(r.out).length === 0 && !/Dupont|Martin/.test(r.out), secretsIn(r.out).join(", "));
    const forge = told(log);
    const masked = forge.filter(([what]) => what === "mask").map(([, value]) => value);
    check("la forge masque dans son journal la connexion et les deux clés de l'export", [pg.url(), KEYS.accessKeyId, KEYS.secretAccessKey].every((s) => masked.includes(s)), `${masked.length} masque(s)`);
    check("... et reçoit une note de ce qui a été fait", forge.some(([what, line]) => what === "notice" && /^Exported to exports\//.test(line)) && !forge.some(([what]) => what === "error"), JSON.stringify(forge.filter(([what]) => what !== "mask")));
  }

  console.log("\n── Le jour du passage ──");
  {
    s3.buckets.set(BUCKET, new Map());
    const r = await script.run({ env: env(), now: new Date("2026-03-01T23:30:00Z") });
    check("le dossier du jour se date en temps universel, quel que soit le fuseau de la machine", r.code === 0 && /^Exported to exports\/2026-03-01\//.test(r.line) && keysOf(s3).includes("exports/2026-03-01/schema.json"), `${r.line} | ${keysOf(s3).join(", ")}`);
  }

  console.log("\n── Un dossier du jour, entier ou absent ──");
  {
    // A storage that says yes to every file and keeps nothing of one: the export does not read back whole.
    class Forgetful extends Map {
      set(key, value) {
        return String(key).endsWith("/_summary.json") ? this : super.set(key, value);
      }
    }
    const old = Array.from({ length: 9 }, (_, i) => `exports/2020-01-${String(i + 1).padStart(2, "0")}/schema.json`);
    s3.buckets.set(BUCKET, new Forgetful());
    seed(s3, old);
    let r = await runIn(repositoryFolder(), env());
    check("un export qui ne se relit pas en entier est repris, et aucun ancien ne part", r.code === 1 && /^DB_EXPORT failed The export did not read back whole \(1 file\(s\) missing in exports\/\d{4}-\d{2}-\d{2}\/\): it was taken back, the earlier exports stay\.$/m.test(r.out) && JSON.stringify(keysOf(s3)) === JSON.stringify([...old].sort()), `${r.out} | ${keysOf(s3).join(", ")}`);

    s3.buckets.set(BUCKET, new Map());
    seed(s3, [`exports/${TODAY}/public.supprimee.json`, `exports/${TODAY}/schema.json`]);
    r = await runIn(repositoryFolder(), env());
    const today = keysOf(s3).filter((k) => k.startsWith(`exports/${TODAY}/`));
    check("un second passage le même jour : le dossier du jour ne garde rien du premier", r.code === 0 && JSON.stringify(today) === JSON.stringify(["_summary.json", "public.clients.json", "public.commandes.json", "schema.json"].map((n) => `exports/${TODAY}/${n}`)), today.join(", "));
  }

  console.log("\n── Ce qu'il garde ──");
  {
    s3.buckets.set(BUCKET, new Map());
    const old = Array.from({ length: 9 }, (_, i) => `exports/2020-01-${String(i + 1).padStart(2, "0")}/schema.json`);
    seed(s3, [...old, "exports/a-garder.txt", "notes/lisez-moi.txt"]);
    const r = await runIn(repositoryFolder(), env());
    const keys = keysOf(s3);
    const kept = script.dayFolders(keys);
    check("les huit exports les plus récents restent, les plus anciens partent", r.code === 0 && kept.length === 8 && kept[0] === `exports/${TODAY}/` && !keys.some((k) => k.startsWith("exports/2020-01-01/") || k.startsWith("exports/2020-01-02/")) && keys.includes("exports/2020-01-03/schema.json"), kept.join(", "));
    check("... et rien d'autre de l'endroit n'est touché", keys.includes("exports/a-garder.txt") && keys.includes("notes/lisez-moi.txt"));
    check("... ce qui est dit", /8 export\(s\) kept, 2 older removed\.$/m.test(r.out), r.out);
  }

  console.log("\n── Ne relire que ce qui a changé ──");
  {
    const { fingerprintQuery, fingerprintOf } = await load("db", "dump-core.mjs");
    const figures = (n, a, b) => rowsOf(["n", "a", "b"], [[n, a, b]]);
    /** The same database, which also computes each table's fingerprint where the table is. */
    const printed = ({ clients, commandes, rows = {} }) => ({
      ...answers(rows),
      [norm(fingerprintQuery("public", "clients"))]: figures(...clients),
      [norm(fingerprintQuery("public", "commandes"))]: figures(...commandes),
    });
    const readsOf = (table) => pg.log.queries.filter((q) => q.text.includes(`SELECT * FROM "public"."${table}"`)).length;
    const summaryOf = (day) => JSON.parse(String(s3.buckets.get(BUCKET).get(`exports/${day}/_summary.json`)));
    const fileOf = (day, name) => String(s3.buckets.get(BUCKET).get(`exports/${day}/${name}`) ?? "");

    check("l'empreinte d'une table : son nombre de lignes, deux sommes et ses colonnes ; des chiffres illisibles n'en donnent aucune", fingerprintOf({ n: "2", a: "11", b: "12" }, [{ column_name: "id", data_type: "integer" }]) === fingerprintOf({ n: "2", a: "11", b: "12" }, [{ column_name: "id", data_type: "integer" }]) && fingerprintOf({ n: "2", a: "11", b: "12" }, [{ column_name: "id", data_type: "integer" }]) !== fingerprintOf({ n: "2", a: "11", b: "12" }, [{ column_name: "ident", data_type: "integer" }]) && fingerprintOf({ n: "2", a: "11", b: "13" }, []) !== fingerprintOf({ n: "2", a: "11", b: "12" }, []) && fingerprintOf({ n: "deux", a: "11", b: "12" }, []) === null && fingerprintOf(undefined, []) === null);

    await pg.close();
    pg = await fakePg({ auth: "scram", answers: printed({ clients: ["2", "11", "12"], commandes: ["1", "21", "22"] }) });
    s3.buckets.set(BUCKET, new Map());
    let r = await script.run({ env: env(), now: new Date("2026-04-06T03:00:00Z") });
    let summary = summaryOf("2026-04-06");
    check("un premier export lit tout, et garde l'empreinte de chaque table dans son sommaire, avec sa taille", r.code === 0 && !/unchanged/.test(r.line) && readsOf("clients") === 1 && readsOf("commandes") === 1 && summary.tables.every((t) => /^v1:\d+:\d+:\d+:[0-9a-f]{16}$/.test(t.fingerprint ?? "") && t.bytes > 0 && !t.unchanged), `${r.line} | ${JSON.stringify(summary.tables)}`);

    // A week later: a row was added to the orders, the clients have not moved.
    await pg.close();
    pg = await fakePg({ auth: "scram", answers: printed({ clients: ["2", "11", "12"], commandes: ["2", "31", "32"], rows: { commandes: [["10", "1"], ["11", "2"]] } }) });
    r = await script.run({ env: env(), now: new Date("2026-04-13T03:00:00Z") });
    summary = summaryOf("2026-04-13");
    check("une semaine après : la table qui n'a pas bougé n'est pas relue, celle qui a changé l'est", r.code === 0 && readsOf("clients") === 0 && readsOf("commandes") === 1, `${r.line} | clients ${readsOf("clients")}, commandes ${readsOf("commandes")}`);
    check("... ce qui est dit en une ligne", /^Exported to exports\/2026-04-13\/ \(2 table\(s\), 4 row\(s\), 1 of them unchanged since exports\/2026-04-06\/ and not read again\); 2 export\(s\) kept\.$/.test(r.line), r.line);
    check("... son fichier est reporté tel quel depuis l'export précédent : le dossier du jour porte toutes les tables", fileOf("2026-04-13", "public.clients.json") !== "" && fileOf("2026-04-13", "public.clients.json") === fileOf("2026-04-06", "public.clients.json") && JSON.parse(fileOf("2026-04-13", "public.commandes.json")).length === 2, keysOf(s3).join(", "));
    check("... et le sommaire le dit inchangée, avec la même empreinte", summary.tables.find((t) => t.name === "public.clients")?.unchanged === true && summary.tables.find((t) => t.name === "public.clients")?.fingerprint === summaryOf("2026-04-06").tables.find((t) => t.name === "public.clients")?.fingerprint && summary.tables.find((t) => t.name === "public.commandes")?.unchanged !== true && summary.totalRows === 4, JSON.stringify(summary.tables));

    // The same day again: what has not moved is where it is, and stays.
    const before = pg.log.queries.length;
    r = await script.run({ env: env(), now: new Date("2026-04-13T09:00:00Z") });
    const again = pg.log.queries.slice(before).filter((q) => /SELECT \* FROM/.test(q.text)).length;
    check("un second passage le même jour ne relit aucune table et laisse le dossier du jour entier", r.code === 0 && again === 0 && /2 of them unchanged since exports\/2026-04-13\//.test(r.line) && ["schema.json", "public.clients.json", "public.commandes.json", "_summary.json"].every((n) => keysOf(s3).includes(`exports/2026-04-13/${n}`)), `${r.line} | ${again} lecture(s)`);

    // A file of the latest export that is gone from the place: its table is read, never taken for carried.
    s3.buckets.get(BUCKET).delete("exports/2026-04-13/public.clients.json");
    let reads = pg.log.queries.length;
    r = await script.run({ env: env(), now: new Date("2026-04-20T03:00:00Z") });
    check("un fichier disparu de l'export précédent : sa table est relue, l'autre est reportée", r.code === 0 && pg.log.queries.slice(reads).filter((q) => q.text.includes('"public"."clients"') && /SELECT \*/.test(q.text)).length === 1 && /1 of them unchanged since exports\/2026-04-13\//.test(r.line) && JSON.parse(fileOf("2026-04-20", "public.clients.json")).length === 2, r.line);

    // A storage that hands the latest export's file over no more, after listing it: everything is read again, once.
    // (It is listed, and gone when it is read: the read that follows the first table carried over.)
    class Vanishing extends Map {
      armed = false;
      once = false;
      set(key, value) {
        if (!this.once && String(key) === "exports/2026-04-27/public.clients.json") {
          this.armed = true;
          this.once = true;
        }
        return super.set(key, value);
      }
      get(key) {
        if (this.armed && String(key) === "exports/2026-04-20/public.commandes.json") {
          this.armed = false;
          return undefined;
        }
        return super.get(key);
      }
    }
    const holed = new Vanishing(s3.buckets.get(BUCKET));
    s3.buckets.set(BUCKET, holed);
    reads = pg.log.queries.length;
    r = await script.run({ env: env(), now: new Date("2026-04-27T03:00:00Z") });
    const whole = pg.log.queries.slice(reads).filter((q) => /SELECT \* FROM/.test(q.text)).length;
    check("une table qui ne peut pas être reportée : l'export est refait en lisant tout, et il est entier", r.code === 0 && whole === 2 && !/unchanged/.test(r.line) && ["schema.json", "public.clients.json", "public.commandes.json", "_summary.json"].every((n) => keysOf(s3).includes(`exports/2026-04-27/${n}`)), `${r.line} | ${whole} lecture(s)`);

    // A table written to between its fingerprint and its read keeps no fingerprint: read again next time.
    await pg.close();
    pg = await fakePg({ auth: "scram", answers: printed({ clients: ["5", "1", "2"], commandes: ["2", "31", "32"], rows: { commandes: [["10", "1"], ["11", "2"]] } }) });
    s3.buckets.set(BUCKET, new Map());
    r = await script.run({ env: env(), now: new Date("2026-05-04T03:00:00Z") });
    summary = summaryOf("2026-05-04");
    check("une empreinte qui ne dit pas les lignes lues (la table a été écrite entre les deux) n'est pas gardée", r.code === 0 && summary.tables.find((t) => t.name === "public.clients")?.fingerprint === undefined && typeof summary.tables.find((t) => t.name === "public.commandes")?.fingerprint === "string", JSON.stringify(summary.tables));

    // A database that cannot compute a fingerprint (the role lacks a right, a type has no text form): everything is read.
    await pg.close();
    pg = await fakePg({ auth: "scram", answers: answers() });
    r = await script.run({ env: env(), now: new Date("2026-05-11T03:00:00Z") });
    check("une base qui ne sait pas calculer l'empreinte : tout est lu, rien n'est reporté, l'export réussit", r.code === 0 && !/unchanged/.test(r.line) && readsOf("clients") === 1 && readsOf("commandes") === 1 && summaryOf("2026-05-11").tables.every((t) => t.fingerprint === undefined), r.line);
  }

  console.log("\n── Ce qu'il refuse ──");
  {
    await pg.close();
    pg = await fakePg({ auth: "scram", answers: answers({ broken: true }) });
    s3.buckets.set(BUCKET, new Map());
    const old = Array.from({ length: 9 }, (_, i) => `exports/2020-01-${String(i + 1).padStart(2, "0")}/schema.json`);
    seed(s3, old);
    let r = await runIn(repositoryFolder(), env());
    check("un export partiel ne dépose rien, ne retire rien, et échoue", r.code === 1 && /^DB_EXPORT failed The export is partial/m.test(r.out) && JSON.stringify(keysOf(s3)) === JSON.stringify([...old].sort()), r.out);
    check("... en nommant la table illisible et ce que la base a répondu", /^DB_EXPORT failed The export is partial: 1 of 2 table\(s\) could not be read \(public\.commandes\), the first one: [^\n]*permission denied for table commandes[^\n]*\. Nothing was put, the earlier exports stay\.$/m.test(r.out), r.out);

    await pg.close();
    pg = await fakePg({ auth: "scram", answers: answers({ clients: [], commandes: [] }) });
    r = await runIn(repositoryFolder(), env());
    check("un export sans aucune ligne : rien de déposé, rien de retiré, et il échoue (une clé qui a perdu un droit voit une base vide)", r.code === 1 && /^DB_EXPORT failed The export read no row \(2 table\(s\)\): nothing was put, the earlier exports stay\. If the database does hold data, the key the export reads it with does not see it\.$/m.test(r.out) && JSON.stringify(keysOf(s3)) === JSON.stringify([...old].sort()), r.out);

    await pg.close();
    pg = await fakePg({ auth: "scram", answers: answers() });
    const dir = repositoryFolder({ recording: true });
    const log = join(dir, "forge.log");
    r = await runIn(dir, { ...env({ [EXPORT.env.secretAccessKey]: "une-autre-cle-refusee" }), HV_CI_LOG: log });
    check("un stockage qui refuse la clé : dit en une ligne, rien de retiré, la clé jamais affichée", r.code === 1 && /^DB_EXPORT failed The place of the exports refused putting the export in its place: [^\n]*[^.]\.$/m.test(r.out) && !r.out.includes("une-autre-cle-refusee") && JSON.stringify(keysOf(s3)) === JSON.stringify([...old].sort()), r.out);
    check("... et la forge le signale comme une erreur", told(log).some(([what, line]) => what === "error" && /^The place of the exports refused/.test(line)) && !told(log).some(([what]) => what === "notice"), JSON.stringify(told(log).filter(([what]) => what !== "mask")));

    r = await runIn(repositoryFolder(), env({ [EXPORT.env.url]: pg.url({ withPassword: "mauvais-mot-de-passe" }) }));
    check("une base qui refuse la connexion : dit en une ligne, sans la connexion", r.code === 1 && /^DB_EXPORT failed The database could not be read: [^\n]+[^.]\. Nothing was exported\.$/m.test(r.out) && !r.out.includes("mauvais-mot-de-passe"), r.out);

    const missing = env();
    delete missing[EXPORT.env.secretAccessKey];
    r = await runIn(repositoryFolder(), missing);
    check("un secret que le dépôt ne donne pas : nommé, rien n'est exporté", r.code === 1 && r.out.includes(EXPORT.env.secretAccessKey) && /nothing was exported/i.test(r.out) && secretsIn(r.out).length === 0, r.out);
    r = await runIn(repositoryFolder(), env({ [EXPORT.env.url]: "postgres://u:" + ["se", "cret-illisib", "le"].join("") + "@h.exemple.fr/d?sslmode=peut-etre" }));
    check("une connexion illisible : dite en une ligne nette, sans la répéter", r.code === 1 && /^DB_EXPORT failed The connection the repository hands the export cannot be read \([^\n]*[^.]\)\. Nothing was exported\.$/m.test(r.out) && !r.out.includes("secret-illisible"), r.out);
  }
} catch (e) {
  check("la recette va jusqu'au bout", false, e?.stack ?? e);
} finally {
  await pg?.close();
  await s3?.close();
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.error(`${failures} ECHEC(S)`);
  process.exit(1);
}
