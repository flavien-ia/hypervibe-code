#!/usr/bin/env node
// test-dump-db.mjs - Recette of scripts/save-project/dump-db.mjs.
//
// An export of a database nothing could be read from is not a backup: it must never say
// "ok". And the connection string is a secret: it reaches the script through its
// environment, never its arguments, and never comes back out.
//
// No network, no database: the export reads through an EXECUTOR (scripts/db/contract.mjs),
// and the recette hands it one that answers from a script of table names (a name starting
// with "refusee" throws). The command line itself is launched only on inputs it must refuse
// before connecting.
//
//   node tests/test-dump-db.mjs

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "save-project", "dump-db.mjs");
const { dump, moduleFor } = await import(pathToFileURL(SCRIPT).href);
const { CAPABILITIES } = await import(pathToFileURL(join(ROOT, "scripts", "stack", "contract.mjs")).href);
const SECRET = "motdepasse-qui-ne-doit-jamais-sortir";
const CONN = `postgres://app:${SECRET}@db.exemple.fr:5432/app`;

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${detail})`}`);
}

function fakeExecutor(tables) {
  const queries = [];
  return {
    queries,
    async query(text) {
      queries.push(text);
      if (/information_schema\.tables/.test(text)) return { rows: tables.map((t) => ({ table_schema: "public", table_name: t })), rowCount: tables.length, command: "SELECT" };
      if (/information_schema\.columns/.test(text)) return { rows: [], rowCount: 0, command: "SELECT" };
      const m = /FROM "public"\."([^"]+)"/.exec(text);
      if (m && m[1].startsWith("refusee")) throw new Error(`permission denied for table ${m[1]}`);
      return { rows: [{ id: 1 }, { id: 2 }], rowCount: 2, command: "SELECT" };
    },
    async close() {},
  };
}

async function run(tables) {
  const out = mkdtempSync(join(tmpdir(), "hv-dump-db-"));
  const report = await dump({ executor: fakeExecutor(tables), outDir: out, via: "fournisseur de test" });
  const summary = existsSync(join(out, "_summary.json")) ? JSON.parse(readFileSync(join(out, "_summary.json"), "utf8")) : null;
  const files = ["schema.json", "_summary.json", ...tables.map((t) => `public.${t}.json`)].filter((f) => existsSync(join(out, f)));
  rmSync(out, { recursive: true, force: true });
  return { report, summary, files };
}

console.log("── Toutes les tables lues ──");
{
  const { report, files } = await run(["clients", "commandes"]);
  check("statut ok", report.status === "ok");
  check("2 tables, 4 lignes", report.tableCount === 2 && report.totalRows === 4);
  check("pas de failedTables quand tout est lu", !("failedTables" in report));
  check("un fichier par table, le schema et le resume", files.length === 4, files.join());
  check("il dit par quoi la base a ete lue, et ce qu'il ne capture pas", report.driver === "fournisseur de test" && report.notCaptured.includes("indexes") && report.notCaptured.includes("sequences"));
}

console.log("\n── Des tables refusees : la sauvegarde a des trous, et le dit ──");
{
  const { report, summary, files } = await run(["clients", "refusee_paiements", "commandes"]);
  check("statut partial", report.status === "partial");
  check("la table non lue est nommee", JSON.stringify(report.failedTables) === JSON.stringify(["public.refusee_paiements"]));
  check("une raison lisible accompagne le statut", /1 of 3 table/.test(report.reason || ""));
  check("_summary.json garde la raison de la table", summary?.tables?.some((t) => t.name === "public.refusee_paiements" && /permission denied/.test(t.error)));
  check("aucun fichier n'est ecrit pour la table non lue", !files.includes("public.refusee_paiements.json"));
}

console.log("\n── Aucune table lisible : ce n'est pas une sauvegarde ──");
{
  const { report } = await run(["refusee_a", "refusee_b"]);
  check("statut error (avant : ok, 0 ligne)", report.status === "error");
  check("les deux tables sont nommees", report.failedTables?.length === 2);
}

console.log("\n── La ligne de commande ──");
{
  const noConn = spawnSync(process.execPath, [SCRIPT, "--out-dir", join(tmpdir(), "hv-dump-rien")], { encoding: "utf8", env: { ...process.env, DUMP_DB_CONN: "" } });
  check("sans chaine : exit 1 et l'usage cite la variable d'environnement", noConn.status === 1 && /DUMP_DB_CONN/.test(noConn.stderr));
  // A host that is not the provider's is refused by the project's module BEFORE anything is
  // sent: the command must fail without ever showing the connection string. The project CHOSE its
  // module (the harness's default, written in its stack): nothing is read in another one's place,
  // and nothing reaches the network.
  const dir = mkdtempSync(join(tmpdir(), "hv-dump-cli-"));
  mkdirSync(join(dir, ".hypervibe"), { recursive: true });
  writeFileSync(join(dir, ".hypervibe", "stack.json"), JSON.stringify({ db: CAPABILITIES.db.fallback }));
  const foreign = spawnSync(process.execPath, [SCRIPT, "--out-dir", join(dir, "db"), "--project-dir", dir], { encoding: "utf8", env: { ...process.env, DUMP_DB_CONN: CONN } });
  let payload = null;
  try {
    payload = JSON.parse((foreign.stdout || "").trim().split("\n").pop());
  } catch {}
  rmSync(dir, { recursive: true, force: true });
  check("une base que le module du projet ne sait pas joindre : error, exit 1", foreign.status === 1 && payload?.status === "error", `exit ${foreign.status}`);
  check("le refus ne montre jamais la chaine ni son mot de passe", !(foreign.stdout + foreign.stderr).includes(SECRET));
  check("aucun avertissement quand la chaine vient de l'environnement", !/conn-string/.test(foreign.stderr));
  // A project that chose its module too: the run is refused before anything is sent (2.9 would
  // otherwise read this foreign host with another module, which means connecting to it).
  const argDir = mkdtempSync(join(tmpdir(), "hv-dump-arg-"));
  mkdirSync(join(argDir, ".hypervibe"), { recursive: true });
  writeFileSync(join(argDir, ".hypervibe", "stack.json"), JSON.stringify({ db: CAPABILITIES.db.fallback }));
  const byArg = spawnSync(process.execPath, [SCRIPT, "--out-dir", join(argDir, "db"), "--project-dir", argDir, "--conn-string", CONN], { encoding: "utf8", env: { ...process.env, DUMP_DB_CONN: "" }, timeout: 60_000 });
  rmSync(argDir, { recursive: true, force: true });
  check("l'ancien passage par argument reste accepte, avec son avertissement", /DUMP_DB_CONN/.test(byArg.stderr) && !(byArg.stdout + byArg.stderr).includes(SECRET));
}

console.log("\n── Revue finale 2.9 : une base hors du fournisseur par defaut, sans pile inscrite ──");
{
  // In memory: the module is only chosen, never asked to connect. The machine's stack manifest is
  // out of reach (an empty home).
  const home = mkdtempSync(join(tmpdir(), "hv-dump-home-"));
  const bare = mkdtempSync(join(tmpdir(), "hv-dump-bare-"));
  const any = await moduleFor(bare, CONN, { home });
  check("un hote que le module par defaut ne joint pas : lu par le module qui joint toute base par sa connexion, et dit, avec la commande qui inscrit le choix", any.readAs !== null && any.readAs.provider !== CAPABILITIES.db.fallback && any.module.ownsHost("db.exemple.fr") === true && /db\.mjs use /.test(any.readAs.note) && !any.readAs.note.includes(SECRET), JSON.stringify(any.readAs));
  const pooled = `postgresql://postgres.abcdefghijklmnopqrst:${SECRET}@aws-0-eu-west-3.pooler.supabase.com:6543/postgres`;
  const specific = await moduleFor(bare, pooled, { home });
  check("... un hote qu'un module reconnait comme le sien : celui-la, avant celui qui joint tout", specific.readAs !== null && specific.module.ownsHost("hypervibe-no-such-host.invalid") === false && specific.readAs.provider !== any.readAs.provider);
  mkdirSync(join(bare, ".hypervibe"), { recursive: true });
  writeFileSync(join(bare, ".hypervibe", "stack.json"), JSON.stringify({ db: CAPABILITIES.db.fallback }));
  const chosen = await moduleFor(bare, CONN, { home });
  check("... un choix inscrit est toujours suivi : rien n'est lu a sa place", chosen.readAs === null && chosen.module.ownsHost("db.exemple.fr") === false);
  rmSync(bare, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
}

console.log("\n── Le script ne nomme aucun fournisseur, et build-snapshot.mjs ne passe plus la chaine en argument ──");
{
  const own = readFileSync(SCRIPT, "utf8");
  check("dump-db.mjs lit par l'executeur du module du projet", /loadModule\("db"/.test(own) && !/neon|supabase|scaleway/i.test(own));
  const src = readFileSync(join(ROOT, "scripts", "save-project", "build-snapshot.mjs"), "utf8");
  check("plus de --conn-string dans l'appel", !/"--conn-string"/.test(src));
  check("la chaine voyage par l'environnement de l'enfant", /DUMP_DB_CONN:\s*connString/.test(src));
  check("un export partiel est rapporte comme tel", /logStep\("db-dump", "partial"/.test(src));
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.error(`${failures} ECHEC(S)`);
  process.exit(1);
}
