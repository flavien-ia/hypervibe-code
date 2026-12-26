#!/usr/bin/env node
// test-db-export-restore.mjs - An export of a project's database put back, through the database's
// facade (scripts/db/restore-export.mjs, lot 7, step 6d-2): the list of what can be put back, an
// export into a NEW database, an export into the project's own database, against a storage kept
// in memory, a database module whose databases live in memory (fixtures/pg-memory.mjs), the
// exports themselves made by dump-core.mjs, and a schema tool given by the recette. No network, no
// account, no vault.
//
// What it holds: the list reads and changes nothing; a `--from` that names no whole export, a
// database that keeps its own backups, a target that cannot be reached are refused before anything
// is made; a new database is made in the project's residency, its schema by the project's own tool
// pointed at IT, loaded, its connection kept where a restored copy's is, and taken back on any
// failure; the project's database is overwritten only on its exact name, through a connection that
// designates it, after a copy of it as it is was kept whole in the bucket, and that copy puts it
// back; the temporary folder goes; a collaborator's harness refuses; and never a connection on
// screen.
//
//   node tests/test-db-export-restore.mjs

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts");
const imp = (...p) => import(pathToFileURL(join(SCRIPTS, ...p)).href);
const { runCli, DELIVERS_LOCALLY } = await imp("db", "db.mjs");
const { MANAGES_DATABASES } = await imp("db", "credentials.mjs");
const { dump } = await imp("db", "dump-core.mjs");
const { projectSchemaTool } = await imp("db", "restore-export.mjs");
const { EXIT, ProviderError } = await imp("stack", "contract.mjs");
const { pgMemory } = await imp("..", "tests", "fixtures", "pg-memory.mjs");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 400)})` : ""}`);
}
const show = (v) => {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
};

const PROJECT = "vitrine";
const NOW = new Date("2026-10-13T01:30:00Z");
const LATER = new Date("2026-10-13T02:45:00Z");
const RESTORED = "vitrine-r2610130130";
const urlOf = (name, port = 6543) => `postgresql://postgres.${name}:mdp-${name}-secret@hote-${name}:${port}/postgres?sslmode=require`;
const SECRETS = ["mdp-", "postgresql://"];
const said = [];
const outOf = (r) => {
  said.push(show(r.out));
  return r;
};

// ── the schema, and what the export of the 12th holds ──────────────────────
const COLUMNS = {
  users: [
    { name: "id", type: "integer", serial: true, primary: true, nullable: false },
    { name: "email", nullable: false },
  ],
  posts: [
    { name: "id", type: "integer", serial: true, primary: true, nullable: false },
    { name: "author_id", type: "integer", nullable: false },
    { name: "title" },
  ],
};
const FOREIGN = [{ name: "posts_author_id_fkey", of: "public.posts", columns: ["author_id"], to: "public.users", refColumns: ["id"] }];
const EXPORTED = {
  users: [
    { id: "1", email: "a@exemple.fr" },
    { id: "2", email: "b@exemple.fr" },
    { id: "3", email: "c@exemple.fr" },
  ],
  posts: [
    { id: "10", author_id: "1", title: "Bonjour" },
    { id: "11", author_id: "3", title: "Encore" },
  ],
};
const TODAY = {
  users: [
    { id: "1", email: "a@exemple.fr" },
    { id: "4", email: "nouveau@exemple.fr" },
  ],
  posts: [{ id: "12", author_id: "4", title: "D'aujourd'hui" }],
};
/** The provider's own table a hosted database carries beside the project's (sign-in accounts):
 *  the project's connection sees it, the export's key never does. */
const PROVIDER_OWN = { schema: "auth", table: "users", columns: [{ name: "id" }, { name: "encrypted_password" }], rows: [{ id: "u1", encrypted_password: "HASH-SECRET-DU-FOURNISSEUR" }] };
const schemaOf = ({ rows = {}, required = false, failOn = null, provider = false } = {}) =>
  pgMemory({
    tables: [
      { table: "users", columns: [...COLUMNS.users, ...(required ? [{ name: "phone", nullable: false }] : [])], rows: rows.users ?? [] },
      { table: "posts", columns: COLUMNS.posts, rows: rows.posts ?? [] },
      ...(provider ? [PROVIDER_OWN] : []),
    ],
    foreign: FOREIGN,
    failOn,
  });

const work = mkdtempSync(join(tmpdir(), "hv-restore-recette-"));
let made = 0;
/** The files of an export of `rows`, as dump-core.mjs writes them. */
async function exportFiles(rows) {
  const outDir = join(work, `export-${(made += 1)}`);
  const report = await dump({ executor: schemaOf({ rows }).executor, outDir, via: "pg-wire" });
  if (report.status !== "ok") throw new Error(`the recette's export failed: ${show(report)}`);
  return Object.fromEntries(readdirSync(outDir).map((f) => [f, readFileSync(join(outDir, f))]));
}
const EXPORT_12 = await exportFiles(EXPORTED);
const EXPORT_05 = await exportFiles({ users: EXPORTED.users.slice(0, 1), posts: [] });

/** The exports' bucket, in memory: what the management key lists, reads, writes and removes. */
function storageDouble(dir, { objectAccess = true, exists = true, shortOn = null } = {}) {
  const bucket = new Map();
  const calls = [];
  for (const [f, bytes] of Object.entries(EXPORT_12)) bucket.set(`exports/2026-10-12/${f}`, bytes);
  for (const [f, bytes] of Object.entries(EXPORT_05)) bucket.set(`exports/2026-10-05/${f}`, bytes);
  bucket.set("exports/2026-09-28/public.users.json", EXPORT_12["public.users.json"]);
  bucket.set("ailleurs/autre.json", Buffer.from("{}"));
  const mod = {
    meta: { provider: "stockage-memoire", displayName: "Stockage en mémoire" },
    async exportPlace(project, { residency = "eu", inspect = false } = {}) {
      calls.push(["exportPlace", { inspect }]);
      return { bucket: { name: `${project}-exports`, residency }, created: false, exists, existing: false, values: null, takeBack: async () => {} };
    },
  };
  if (objectAccess) {
    mod.objectAccess = () => ({
      list: async () => [...bucket.entries()].map(([key, v]) => ({ key, size: v.length })),
      get: async (key) => {
        if (!bucket.has(key)) throw new ProviderError(EXIT.NOT_FOUND, `Reading "${key}" failed (HTTP 404).`);
        return Buffer.from(bucket.get(key));
      },
      put: async (key, bytes) => {
        calls.push(["put", key]);
        const b = Buffer.from(bytes);
        bucket.set(key, shortOn && key.endsWith(shortOn) ? b.subarray(0, Math.max(0, b.length - 1)) : b);
      },
      delete: async (key) => {
        calls.push(["delete", key]);
        bucket.delete(key);
      },
    });
  }
  return { st: { provider: mod.meta.provider, displayName: mod.meta.displayName, module: mod, projectDir: dir }, bucket, calls };
}

/** A database module whose databases live in memory: the project's, and the ones it makes. */
function dbDouble({ exports = true, project = true, today = TODAY, failOn = null } = {}) {
  const bases = new Map();
  const calls = [];
  const add = (name, mem, residency = "eu-west") => {
    bases.set(name, { database: { id: `id-${name}`, name, host: `hote-${name}`, residency }, url: urlOf(name), mem });
  };
  if (project) add(PROJECT, schemaOf({ rows: today, failOn, provider: true }));
  const byHost = (host) => [...bases.values()].find((b) => b.database.host === host) ?? null;
  const mod = {
    meta: { provider: "base-memoire", displayName: "Base en mémoire", secret: null, unsupported: exports ? {} : { exportAccess: "scripts/db/providers/memoire/SETUP.md#backups" } },
    configure() {},
    async findDatabase(name) {
      calls.push(["findDatabase", name]);
      const b = bases.get(name);
      if (!b) throw new ProviderError(EXIT.NOT_FOUND, `No database ${name}.`);
      return { ...b.database };
    },
    async findDatabaseByHost(host, { user } = {}) {
      calls.push(["findDatabaseByHost", host, user]);
      const b = byHost(host);
      return b && user === `postgres.${b.database.name}` ? { ...b.database } : null;
    },
    async createDatabase(name, { residency } = {}) {
      calls.push(["createDatabase", name, residency]);
      if (bases.has(name)) return { created: false, database: { ...bases.get(name).database } };
      add(name, pgMemory({ tables: [] }), residency);
      return { created: true, database: { ...bases.get(name).database }, connection: bases.get(name).url };
    },
    async destroyDatabase(database, { confirm, backedUp } = {}) {
      calls.push(["destroyDatabase", database.name, confirm, backedUp]);
      if (confirm !== database.name || (backedUp !== true && backedUp !== "refused")) throw new ProviderError(EXIT.ERROR, "Refused.");
      bases.delete(database.name);
      return { destroyed: true };
    },
    directOf: (url) => url.replace(":6543/", ":5432/"),
    executor(url, opts = {}) {
      calls.push(["executor", url, opts.queryTimeoutMs ?? null]);
      const b = byHost(new URL(url).hostname);
      if (!b) throw new ProviderError(EXIT.ERROR, "No database answers there.");
      return { query: (t, p) => b.mem.executor.query(t, p), close: async () => {} };
    },
  };
  if (exports) mod.exportAccess = async () => ({ existing: true, values: null, takeBack: async () => {} });
  return { mod, bases, calls };
}

/** The project's own schema tool, as the recette plays it: its check is the harness's own; its run
 *  makes the project's tables in the database the URL it is handed reaches, and nowhere else. */
function schemaTool(dbd, { fail = false, required = false } = {}) {
  const runs = [];
  return {
    runs,
    check: projectSchemaTool.check,
    run({ projectDir, url }) {
      runs.push({ projectDir, url });
      if (fail) return { ok: false, detail: `Error: could not reach ${url} (the recette's refusal)` };
      const host = new URL(url).hostname;
      const b = [...dbd.bases.values()].find((x) => x.database.host === host);
      if (b) b.mem = schemaOf({ required });
      return { ok: true, detail: "[✓] Changes applied" };
    },
  };
}

/** A project's folder: its schema tool declared and pointed at DATABASE_URL, its bucket. */
function projectFolder({ dbPush = true, readsUrl = true, envFile = true } = {}) {
  const dir = mkdtempSync(join(work, "projet-"));
  mkdirSync(join(dir, ".hypervibe"), { recursive: true });
  writeFileSync(join(dir, ".hypervibe", "resources.json"), JSON.stringify({ resources: [{ kind: "storage-bucket", name: `${PROJECT}-assets`, residency: "eu" }] }, null, 2));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: PROJECT, scripts: dbPush ? { "db:push": "drizzle-kit push" } : { dev: "next dev" } }, null, 2));
  writeFileSync(join(dir, "drizzle.config.ts"), readsUrl ? 'export default { dbCredentials: { url: env.DATABASE_URL } };\n' : 'export default { dbCredentials: { url: "postgresql://ailleurs" } };\n');
  if (envFile) writeFileSync(join(dir, ".env"), `DATABASE_URL=${urlOf(PROJECT)}\nAUTH_SECRET=autre\n`);
  return dir;
}

/** A keeper of the restored connection, for a harness that files it in an organisation's vault:
 *  the recette never reaches a vault. */
function keeperDouble({ closed = false } = {}) {
  const kept = [];
  return {
    kept,
    ready() {
      if (closed) throw new ProviderError(EXIT.LOCKED, "The vault is closed: open it, then retry.");
    },
    keep: (job) => (kept.push(job), { written: "vault", item: `DATABASE_URL_RESTORED_${job.database.name.toUpperCase()}` }),
  };
}

/** db.mjs, as a skill calls it, with the doubles handed over. In a harness that files a restored
 *  connection in an organisation's vault, EVERY call gets a keeper in memory: the facade's own
 *  would reach for the vault before anything else (a recette never does, 13/10/2026). */
async function db(args, { dbd, st, tool, dir, env = {}, now = NOW, keeper }) {
  const kept = keeper ?? (DELIVERS_LOCALLY ? null : keeperDouble());
  return outOf(
    await runCli([...args, "--project-dir", dir], {
      module: dbd.mod,
      credential: () => "cle-de-la-base",
      export_storage: st,
      restore_schemaTool: tool,
      restore_env: env,
      restore_now: now,
      ...(kept ? { restore_keeper: kept } : {}),
    }),
  );
}
const tmpLeft = () => readdirSync(tmpdir()).filter((f) => f.startsWith("hv-restore-") && !f.startsWith("hv-restore-recette-"));
const rowsOf = (b, table) => (b?.mem.rows(`public.${table}`) ?? []).map((r) => JSON.stringify(Object.keys(r).sort().map((k) => [k, r[k]]))).sort();
const sortedRows = (rows) => rows.map((r) => JSON.stringify(Object.keys(r).sort().map((k) => [k, r[k]]))).sort();

try {
  if (MANAGES_DATABASES !== true) {
    // ── an organisation's collaborator: refused, and nothing read ─────────────
    console.log("\n=== a collaborator's harness manages no database: it refuses, and reads nothing ===\n");
    const dir = projectFolder();
    const dbd = dbDouble();
    const { st, calls } = storageDouble(dir);
    const l = await db(["restore-export", PROJECT], { dbd, st, tool: schemaTool(dbd), dir });
    check("la liste est refusee, en le disant", l.code === EXIT.UNSUPPORTED && /administrator/.test(l.out.error ?? "") && /#organisation$/.test(l.out.procedure ?? ""), show(l));
    const r = await db(["restore-export", PROJECT, "--from", "2026-10-12", "--into-project", "--confirm", PROJECT], { dbd, st, tool: schemaTool(dbd), dir });
    check("la restauration aussi", r.code === EXIT.UNSUPPORTED && /administrator/.test(r.out.error ?? ""), show(r));
    check("... et rien n'est lu : ni le compartiment, ni la base", calls.length === 0 && !dbd.calls.some((c) => c[0] !== "findDatabase"), show({ calls, db: dbd.calls }));
  } else {
    // ── 1. the list ───────────────────────────────────────────────────────────
    console.log("\n=== the list: what can be put back, read without changing anything ===\n");
    {
      const dir = projectFolder();
      const dbd = dbDouble();
      const { st, bucket, calls } = storageDouble(dir);
      const before = show([...bucket.keys()].sort());
      const l = await db(["restore-export", PROJECT], { dbd, st, tool: schemaTool(dbd), dir });
      check("la liste dit les exports, du plus recent au plus ancien, avec leurs tables et leurs lignes", l.code === 0 && show(l.out.exports) === show([{ from: "2026-10-12", tables: 2, rows: 5, whole: true }, { from: "2026-10-05", tables: 2, rows: 1, whole: true }, { from: "2026-09-28", tables: null, rows: null, whole: false }]), show(l.out));
      check("un export incomplet est dit comme tel, jamais compte", l.out.exports?.find((e) => e.from === "2026-09-28")?.whole === false, show(l.out.exports));
      check("ce qui n'est pas un export n'y parait pas", !show(l.out).includes("ailleurs"), show(l.out));
      check("la liste ne change rien : ni le compartiment, ni aucune base", show([...bucket.keys()].sort()) === before && !calls.some((c) => c[0] === "put" || c[0] === "delete") && !dbd.calls.some((c) => ["createDatabase", "destroyDatabase", "executor"].includes(c[0])), show({ calls, db: dbd.calls }));
      check("... et dit comment en remettre un", /restore-export vitrine --from/.test(l.out.restoreWith ?? ""), show(l.out));
    }

    // ── 2. refused before anything is made ────────────────────────────────────
    console.log("\n=== refused before anything is made ===\n");
    {
      const dir = projectFolder();
      const dbd = dbDouble();
      const { st, calls } = storageDouble(dir);
      const tool = schemaTool(dbd);
      const bad = await db(["restore-export", PROJECT, "--from", "12/10/2026"], { dbd, st, tool, dir });
      check("un --from qui n'est ni un jour ni une copie gardee est refuse", bad.code === EXIT.ERROR && /--from takes/.test(bad.out.error ?? ""), show(bad));
      const absent = await db(["restore-export", PROJECT, "--from", "2026-10-01"], { dbd, st, tool, dir });
      check("un export absent du compartiment est refuse", absent.code === EXIT.NOT_FOUND && /not a whole export/.test(absent.out.error ?? ""), show(absent));
      const partial = await db(["restore-export", PROJECT, "--from", "2026-09-28"], { dbd, st, tool, dir });
      check("un export incomplet aussi", partial.code === EXIT.NOT_FOUND && /not a whole export/.test(partial.out.error ?? ""), show(partial));
      check("... et rien n'a ete fait : aucune base faite, le schema jamais pousse", !dbd.calls.some((c) => c[0] === "createDatabase") && tool.runs.length === 0, show(dbd.calls));

      const keeps = dbDouble({ exports: false });
      const k = await db(["restore-export", PROJECT, "--from", "2026-10-12"], { dbd: keeps, st, tool, dir });
      check("une base dont le fournisseur garde ses sauvegardes n'a rien a remettre : elle dit ou elles sont", k.code === EXIT.UNSUPPORTED && /keeps backups of its own/.test(k.out.error ?? "") && /#backups$/.test(k.out.procedure ?? ""), show(k));
      const kl = await db(["restore-export", PROJECT], { dbd: keeps, st, tool, dir });
      check("... sa liste aussi", kl.code === 0 && kl.out.restore === "not-needed" && /#backups$/.test(kl.out.procedure ?? ""), show(kl));

      const seen = { storage: calls.length, db: dbd.calls.filter((c) => c[0] !== "findDatabase").length };
      const noConfirm = await db(["restore-export", PROJECT, "--from", "2026-10-12", "--into-project"], { dbd, st, tool, dir });
      const wrong = await db(["restore-export", PROJECT, "--from", "2026-10-12", "--into-project", "--confirm", "autre"], { dbd, st, tool, dir });
      check("ecraser la base du projet exige son nom exact", noConfirm.code === EXIT.ERROR && /--confirm vitrine/.test(noConfirm.out.error ?? "") && wrong.code === EXIT.ERROR && /--confirm vitrine/.test(wrong.out.error ?? ""), show({ noConfirm, wrong }));
      check("... sans rien lire avant : ni le compartiment, ni la base", calls.length === seen.storage && dbd.calls.filter((c) => c[0] !== "findDatabase").length === seen.db, show({ calls, db: dbd.calls }));

      const noPush = projectFolder({ dbPush: false });
      const np = await db(["restore-export", PROJECT, "--from", "2026-10-12"], { dbd, st, tool, dir: noPush });
      check("une base neuve sans outil de schema dans le projet est refusee, avant que rien ne soit fait", np.code === EXIT.UNSUPPORTED && /declares no db:push/.test(np.out.error ?? "") && /--into-project/.test(np.out.error ?? "") && !dbd.calls.some((c) => c[0] === "createDatabase"), show(np));
      const elsewhere = projectFolder({ readsUrl: false });
      const ew = await db(["restore-export", PROJECT, "--from", "2026-10-12"], { dbd, st, tool, dir: elsewhere });
      check("... comme un outil qui ne lit pas sa connexion dans DATABASE_URL (il pousserait ailleurs)", ew.code === EXIT.UNSUPPORTED && /does not read its connection from DATABASE_URL/.test(ew.out.error ?? "") && !dbd.calls.some((c) => c[0] === "createDatabase"), show(ew));

      const noAccess = storageDouble(dir, { objectAccess: false });
      const na = await db(["restore-export", PROJECT], { dbd, st: noAccess.st, tool, dir });
      check("un stockage qui ne lit pas ses objets le dit, avec sa marche a suivre", na.code === EXIT.UNSUPPORTED && /#restore$/.test(na.out.procedure ?? ""), show(na));
      const noBucket = storageDouble(dir, { exists: false });
      const nb = await db(["restore-export", PROJECT, "--from", "2026-10-12", "--into-project", "--confirm", PROJECT], { dbd, st: noBucket.st, tool, dir });
      check("un compartiment des exports absent : rien n'a jamais ete exporte", nb.code === EXIT.NOT_FOUND && /no export was ever made/.test(nb.out.error ?? ""), show(nb));
    }

    // ── 3. into a NEW database ────────────────────────────────────────────────
    console.log("\n=== into a NEW database: made where the project's lives, its schema by the project's tool, loaded, kept ===\n");
    {
      const dir = projectFolder();
      const dbd = dbDouble();
      const { st } = storageDouble(dir);
      const tool = schemaTool(dbd);
      const keeper = DELIVERS_LOCALLY ? undefined : keeperDouble();
      const projectBefore = dbd.bases.get(PROJECT).mem.snapshot();

      const dry = await db(["restore-export", PROJECT, "--from", "2026-10-12", "--dry-run"], { dbd, st, tool, dir, keeper });
      check("l'essai a blanc dit la base qui serait faite, ou, et ce qu'elle recevrait", dry.code === 0 && dry.out.dryRun === true && dry.out.database?.name === RESTORED && dry.out.database?.residency === "eu-west" && dry.out.export?.tables === 2 && dry.out.export?.rows === 5, show(dry));
      check("... sans rien faire", !dbd.calls.some((c) => ["createDatabase", "executor"].includes(c[0])) && tool.runs.length === 0, show(dbd.calls));

      const r = await db(["restore-export", PROJECT, "--from", "2026-10-12"], { dbd, st, tool, dir, keeper });
      const made = dbd.bases.get(RESTORED);
      check("l'export est remis dans une base neuve", r.code === 0 && r.out.restored === true && r.out.into === "new" && r.out.database?.name === RESTORED, show(r));
      check("... faite une seule fois, sous un nom a elle, dans la residence de la base du projet", dbd.calls.filter((c) => c[0] === "createDatabase").length === 1 && show(dbd.calls.find((c) => c[0] === "createDatabase")) === show(["createDatabase", RESTORED, "eu-west"]), show(dbd.calls));
      check("son schema vient de l'outil du projet, pointe sur ELLE, en mode session", tool.runs.length === 1 && tool.runs[0].url === urlOf(RESTORED, 5432) && tool.runs[0].projectDir === dir, show(tool.runs));
      check("elle tient l'export, table par table", show(rowsOf(made, "users")) === show(sortedRows(EXPORTED.users)) && show(rowsOf(made, "posts")) === show(sortedRows(EXPORTED.posts)), show({ users: made?.mem.rows("public.users"), posts: made?.mem.rows("public.posts") }));
      check("... chargee par sa connexion en mode session, avec le temps qu'il faut", dbd.calls.some((c) => c[0] === "executor" && c[1] === urlOf(RESTORED, 5432) && c[2] >= 600000), show(dbd.calls.filter((c) => c[0] === "executor")));
      check("la base du projet n'est pas touchee", dbd.bases.get(PROJECT).mem.snapshot() === projectBefore, "la base du projet a change");
      if (DELIVERS_LOCALLY) {
        const env = readFileSync(join(dir, ".env"), "utf8");
        check("sa connexion est gardee la ou l'est celle d'une copie remise (DATABASE_URL_RESTORED)", env.includes(`DATABASE_URL_RESTORED=${urlOf(RESTORED)}`) && r.out.connection?.written === "DATABASE_URL_RESTORED", show(r.out.connection));
        check("... et la connexion du projet reste la sienne", env.includes(`DATABASE_URL=${urlOf(PROJECT)}`), env);
      } else {
        check("sa connexion est confiee au coffre de l'organisation, sous le nom de la base", keeper.kept.length === 1 && keeper.kept[0].database.name === RESTORED && keeper.kept[0].connection === urlOf(RESTORED) && r.out.connection?.written === "vault", show(r.out.connection));
      }
      check("la reponse dit les tables chargees, et comment s'en defaire", show(r.out.loaded) === show([{ name: "public.posts", rows: 2 }, { name: "public.users", rows: 3 }]) && /destroy vitrine-r2610130130/.test(r.out.then ?? ""), show(r.out));
      check("le dossier temporaire est parti", tmpLeft().length === 0, show(tmpLeft()));

      const dbf = dbDouble();
      const failing = schemaTool(dbf, { fail: true });
      const f = await db(["restore-export", PROJECT, "--from", "2026-10-12"], { dbd: dbf, st, tool: failing, dir: projectFolder(), keeper: DELIVERS_LOCALLY ? undefined : keeperDouble() });
      check("un outil de schema qui echoue : la base neuve est reprise, et c'est dit", f.code === EXIT.ERROR && /schema tool failed/.test(f.out.error ?? "") && /taken back/.test(f.out.error ?? "") && !dbf.bases.has(RESTORED) && show(dbf.calls.find((c) => c[0] === "destroyDatabase")) === show(["destroyDatabase", RESTORED, RESTORED, "refused"]), show(f));
      check("... et ce que l'outil a dit passe, sans la connexion", !(f.out.error ?? "").includes("postgresql://") && (f.out.error ?? "").includes("[connection]"), f.out.error);

      const dbl = dbDouble();
      const blocked = schemaTool(dbl, { required: true });
      const ldir = projectFolder();
      const lf = await db(["restore-export", PROJECT, "--from", "2026-10-12"], { dbd: dbl, st, tool: blocked, dir: ldir, keeper: DELIVERS_LOCALLY ? undefined : keeperDouble() });
      check("un chargement qui ne peut pas se faire : la base neuve est reprise, et le refus dit pourquoi", lf.code === EXIT.ERROR && /phone must hold a value/.test(lf.out.error ?? "") && /taken back/.test(lf.out.error ?? "") && !dbl.bases.has(RESTORED), show(lf));
      check("... et aucune connexion n'est gardee", !(existsSync(join(ldir, ".env")) && readFileSync(join(ldir, ".env"), "utf8").includes("DATABASE_URL_RESTORED")), "une connexion gardee");

      const shut = dbDouble();
      const sh = await db(["restore-export", PROJECT, "--from", "2026-10-12"], { dbd: shut, st, tool: schemaTool(shut), dir: projectFolder(), keeper: keeperDouble({ closed: true }) });
      check("la ou la connexion sera gardee est verifie d'abord : un coffre ferme est dit avant que rien ne soit fait", sh.code === EXIT.LOCKED && /vault is closed/.test(sh.out.error ?? "") && !shut.calls.some((c) => c[0] === "createDatabase"), show(sh));

      const gone = dbDouble({ project: false });
      const g = await db(["restore-export", PROJECT, "--from", "2026-10-12"], { dbd: gone, st, tool: schemaTool(gone), dir: projectFolder(), keeper: DELIVERS_LOCALLY ? undefined : keeperDouble() });
      check("sans base du projet pour dire ou vivre, la residence est demandee, et rien n'est fait", g.code === EXIT.NOT_CONFIGURED && /--residency/.test(g.out.error ?? "") && !gone.calls.some((c) => c[0] === "createDatabase"), show(g));
      const gr = await db(["restore-export", PROJECT, "--from", "2026-10-12", "--residency", "eu-central"], { dbd: gone, st, tool: schemaTool(gone), dir: projectFolder(), keeper: DELIVERS_LOCALLY ? undefined : keeperDouble() });
      check("... et, dite, la base neuve y est faite", gr.code === 0 && show(gone.calls.find((c) => c[0] === "createDatabase")) === show(["createDatabase", RESTORED, "eu-central"]), show(gr));
    }

    // ── 4. into the project's own database ────────────────────────────────────
    console.log("\n=== into the project's database: on its exact name, through its own connection, a copy of it kept first ===\n");
    {
      const dir = projectFolder();
      const dbd = dbDouble();
      const { st, bucket, calls } = storageDouble(dir);
      const tool = schemaTool(dbd);
      const project = dbd.bases.get(PROJECT);
      const before = project.mem.snapshot();

      const dry = await db(["restore-export", PROJECT, "--from", "2026-10-12", "--into-project", "--dry-run"], { dbd, st, tool, dir });
      check("l'essai a blanc dit, pour chaque table, ses lignes d'aujourd'hui et celles de l'export", dry.code === 0 && dry.out.dryRun === true && show(dry.out.tables) === show([{ name: "public.posts", now: 1, export: 2 }, { name: "public.users", now: 2, export: 3 }]), show(dry.out));
      check("... et le nom de la copie qui serait gardee d'abord", dry.out.keptFirst === "before-restore/2026-10-13-0130", show(dry.out));
      check("... sans jamais compter les tables du fournisseur parmi celles qu'il laisse", show(dry.out.untouched) === "[]", show(dry.out.untouched));
      check("... sans rien ecrire, ni dans la base, ni dans le compartiment", project.mem.snapshot() === before && !calls.some((c) => c[0] === "put"), show(calls));

      const noConn = projectFolder({ envFile: false });
      const nc = await db(["restore-export", PROJECT, "--from", "2026-10-12", "--into-project", "--confirm", PROJECT], { dbd, st, tool, dir: noConn });
      check("sans la connexion du projet, rien n'est fait, et il est dit ou elle est lue", nc.code === EXIT.NOT_CONFIGURED && /DATABASE_URL/.test(nc.out.error ?? "") && project.mem.snapshot() === before, show(nc));

      const other = dbDouble();
      other.bases.set("autre", { database: { id: "id-autre", name: "autre", host: "hote-autre", residency: "eu-west" }, url: urlOf("autre"), mem: schemaOf({ rows: TODAY }) });
      const otherDir = projectFolder({ envFile: false });
      writeFileSync(join(otherDir, ".env"), `DATABASE_URL=${urlOf("autre")}\n`);
      const ot = await db(["restore-export", PROJECT, "--from", "2026-10-12", "--into-project", "--confirm", PROJECT], { dbd: other, st, tool, dir: otherDir });
      check("une connexion qui designe une autre base : rien n'est ecrase", ot.code === EXIT.ERROR && /does not designate the database of vitrine/.test(ot.out.error ?? "") && other.bases.get("autre").mem.snapshot() === schemaOf({ rows: TODAY }).snapshot(), show(ot));

      const r = await db(["restore-export", PROJECT, "--from", "2026-10-12", "--into-project", "--confirm", PROJECT], { dbd, st, tool, dir });
      check("l'export est remis dans la base du projet", r.code === 0 && r.out.restored === true && r.out.into === "project", show(r));
      check("... qui ne tient plus que l'export", show(rowsOf(project, "users")) === show(sortedRows(EXPORTED.users)) && show(rowsOf(project, "posts")) === show(sortedRows(EXPORTED.posts)), show(project.mem.rows("public.users")));
      const kept = [...bucket.keys()].filter((k) => k.startsWith("before-restore/2026-10-13-0130/")).sort();
      check("une copie de la base telle qu'elle etait est gardee d'abord dans le compartiment", show(kept) === show(["before-restore/2026-10-13-0130/_summary.json", "before-restore/2026-10-13-0130/public.posts.json", "before-restore/2026-10-13-0130/public.users.json", "before-restore/2026-10-13-0130/schema.json"]), show(kept));
      check("la copie ne garde que les tables que l'export ecrase, jamais celles du fournisseur", !kept.some((k) => k.includes("auth.")) && ![...bucket.values()].some((v) => v.toString("utf8").includes("HASH-SECRET")), show(kept));
      check("... et les tables du fournisseur restent telles quelles", project.mem.rows("auth.users")?.length === 1, show(project.mem.rows("auth.users")));
      const putAt = calls.findIndex((c) => c[0] === "put");
      check("... avant que rien ne soit ecrase : ses lignes sont celles d'avant", putAt >= 0 && show(sortedRows(JSON.parse(bucket.get("before-restore/2026-10-13-0130/public.users.json").toString("utf8")))) === show(sortedRows(TODAY.users)), bucket.get("before-restore/2026-10-13-0130/public.users.json")?.toString("utf8"));
      check("la reponse dit ou est la copie, et comment la remettre", r.out.keptBefore?.from === "before-restore/2026-10-13-0130" && r.out.keptBefore?.rows === 3 && r.out.putBackWith === "restore-export vitrine --from before-restore/2026-10-13-0130 --into-project --confirm vitrine", show(r.out));
      check("... par la connexion du projet en mode session, jamais par une nouvelle (son mot de passe reste le sien)", dbd.calls.some((c) => c[0] === "executor" && c[1] === urlOf(PROJECT, 5432)) && !dbd.calls.some((c) => c[0] === "createDatabase"), show(dbd.calls));

      const l = await db(["restore-export", PROJECT], { dbd, st, tool, dir });
      check("la liste montre la copie gardee", show(l.out.kept) === show([{ from: "before-restore/2026-10-13-0130", tables: 2, rows: 3, whole: true }]), show(l.out.kept));
      const back = await db(["restore-export", PROJECT, "--from", "before-restore/2026-10-13-0130", "--into-project", "--confirm", PROJECT], { dbd, st, tool, dir, now: LATER });
      check("la copie remet la base comme elle etait", back.code === 0 && show(rowsOf(project, "users")) === show(sortedRows(TODAY.users)) && show(rowsOf(project, "posts")) === show(sortedRows(TODAY.posts)), show(back));
      check("... apres en avoir garde une autre", [...bucket.keys()].some((k) => k.startsWith("before-restore/2026-10-13-0245/")), show([...bucket.keys()]));

      // The real trial of 13/10/2026: the copy of a minute put back in that same minute had its
      // own copy written over the one it was putting back.
      const putsTo = (prefix) => calls.filter((c) => c[0] === "put" && String(c[1]).startsWith(prefix)).length;
      const firstCopy = putsTo("before-restore/2026-10-13-0130/");
      const dry2 = await db(["restore-export", PROJECT, "--from", "before-restore/2026-10-13-0130", "--into-project", "--dry-run"], { dbd, st, tool, dir });
      check("une remise dans une minute qui a deja sa copie : la sienne porte un numero apres la minute", dry2.code === 0 && dry2.out.keptFirst === "before-restore/2026-10-13-0130-2", show(dry2.out));
      const again = await db(["restore-export", PROJECT, "--from", "before-restore/2026-10-13-0130", "--into-project", "--confirm", PROJECT], { dbd, st, tool, dir });
      check("... et la copie qu'elle remet n'est jamais reecrite", again.code === 0 && again.out.keptBefore?.from === "before-restore/2026-10-13-0130-2" && putsTo("before-restore/2026-10-13-0130/") === firstCopy && [...bucket.keys()].some((k) => k.startsWith("before-restore/2026-10-13-0130-2/")), show(again.out));
      const third = await db(["restore-export", PROJECT, "--from", "before-restore/2026-10-13-0130-2", "--into-project", "--dry-run"], { dbd, st, tool, dir });
      check("... la copie numerotee se remet par son nom, et la suivante prend le numero d'apres", third.code === 0 && third.out.keptFirst === "before-restore/2026-10-13-0130-3", show(third.out));
      const listed = await db(["restore-export", PROJECT], { dbd, st, tool, dir });
      check("la liste les montre toutes, la plus recente d'abord", show(listed.out.kept?.map((k) => k.from)) === show(["before-restore/2026-10-13-0245", "before-restore/2026-10-13-0130-2", "before-restore/2026-10-13-0130"]), show(listed.out.kept));
      check("le dossier temporaire est parti", tmpLeft().length === 0, show(tmpLeft()));
    }

    // ── 5. what stops the overwriting ─────────────────────────────────────────
    console.log("\n=== nothing overwritten without a whole copy, and a failed load undoes everything ===\n");
    {
      const short = projectFolder();
      const dbs = dbDouble();
      const s = storageDouble(short, { shortOn: "public.users.json" });
      const before = dbs.bases.get(PROJECT).mem.snapshot();
      const r = await db(["restore-export", PROJECT, "--from", "2026-10-12", "--into-project", "--confirm", PROJECT], { dbd: dbs, st: s.st, tool: schemaTool(dbs), dir: short });
      check("une copie qui ne se relit pas entiere : rien n'est ecrase", r.code === EXIT.ERROR && /did not read back whole/.test(r.out.error ?? "") && dbs.bases.get(PROJECT).mem.snapshot() === before, show(r));
      check("... et ce qui en avait ete depose est retire", ![...s.bucket.keys()].some((k) => k.startsWith("before-restore/")), show([...s.bucket.keys()]));

      const unread = projectFolder();
      const dbu = dbDouble({ failOn: (t) => /^SELECT \* FROM "public"\."posts"$/.test(t) });
      const u = storageDouble(unread);
      const ub = dbu.bases.get(PROJECT).mem.snapshot();
      const ur = await db(["restore-export", PROJECT, "--from", "2026-10-12", "--into-project", "--confirm", PROJECT], { dbd: dbu, st: u.st, tool: schemaTool(dbu), dir: unread });
      check("une base qui ne se lit pas entiere : rien n'est ecrase sans sa copie", ur.code === EXIT.ERROR && /could not be read whole/.test(ur.out.error ?? "") && dbu.bases.get(PROJECT).mem.snapshot() === ub && !u.calls.some((c) => c[0] === "put"), show(ur));

      const failed = projectFolder();
      const dbx = dbDouble({ failOn: (t) => /ADD CONSTRAINT "posts_author_id_fkey"/.test(t) });
      const x = storageDouble(failed);
      const xb = dbx.bases.get(PROJECT).mem.snapshot();
      const xr = await db(["restore-export", PROJECT, "--from", "2026-10-12", "--into-project", "--confirm", PROJECT], { dbd: dbx, st: x.st, tool: schemaTool(dbx), dir: failed });
      check("un chargement qui echoue en route : la base est exactement comme avant", xr.code === EXIT.ERROR && /Nothing was written/.test(xr.out.error ?? "") && dbx.bases.get(PROJECT).mem.snapshot() === xb, show(xr));
      check("... et la copie gardee d'abord reste, et c'est dit", /before-restore\/2026-10-13-0130/.test(xr.out.error ?? "") && [...x.bucket.keys()].some((k) => k.startsWith("before-restore/2026-10-13-0130/")), show(xr));

      const blockedDir = projectFolder();
      const dbb = dbDouble();
      dbb.bases.get(PROJECT).mem = pgMemory({ tables: [{ table: "users", columns: [...COLUMNS.users, { name: "phone", nullable: false }], rows: [] }, { table: "posts", columns: COLUMNS.posts, rows: [] }], foreign: FOREIGN });
      const bb = storageDouble(blockedDir);
      const br = await db(["restore-export", PROJECT, "--from", "2026-10-12", "--into-project", "--confirm", PROJECT], { dbd: dbb, st: bb.st, tool: schemaTool(dbb), dir: blockedDir });
      check("un chargement impossible est dit avant toute copie, et rien n'est ecrase", br.code === EXIT.ERROR && /phone must hold a value/.test(br.out.error ?? "") && !bb.calls.some((c) => c[0] === "put"), show(br));
    }
  }

  // ── 6. never a connection on screen ─────────────────────────────────────────
  console.log("\n=== never a connection on screen, and every procedure leads somewhere ===\n");
  check("aucune reponse de cette recette ne porte une connexion ni un mot de passe", said.every((s) => SECRETS.every((x) => !s.includes(x))), said.find((s) => SECRETS.some((x) => s.includes(x))));
  const source = readFileSync(join(SCRIPTS, "db", "restore-export.mjs"), "utf8");
  const sheet = readFileSync(join(SCRIPTS, "db", "EXPORT.md"), "utf8");
  const anchors = [...new Set([...source.matchAll(/\$\{SHEET\}#([a-z-]+)/g)].map((m) => m[1]))];
  const missing = anchors.filter((a) => !sheet.includes(`{#${a}}`));
  check("chaque marche a suivre de la restauration mene a une section de la fiche de l'export", anchors.includes("restore") && missing.length === 0, `manquantes : ${missing.join(", ")}`);
  const { restoredNameOf, isRestoredDatabase } = await imp("db", "restored.mjs");
  const supabase = await imp("db", "providers", "supabase", "index.mjs");
  const postgres = await imp("db", "providers", "postgres", "index.mjs");
  check("une base restauree porte le nom du projet, une marque et la minute", restoredNameOf(PROJECT, NOW) === RESTORED && postgres.restoredNameOf(PROJECT, NOW) === RESTORED, restoredNameOf(PROJECT, NOW));
  check("le module Supabase la reconnait a son nom, et rien d'autre : sa connexion part avec elle", supabase.isRestoredDatabase?.({ name: RESTORED }) === true && supabase.isRestoredDatabase({ name: PROJECT }) === false && isRestoredDatabase({ name: RESTORED }) === true, String(supabase.isRestoredDatabase));
} finally {
  rmSync(work, { recursive: true, force: true });
}


// ── What the skill and the sheets make of it (6d-3): /add-backup-db says how to get an export back,
// the list first, a dry run before each restoration, the project's database on its name only; in an
// organisation the project's connection goes from the vault to the command; Supabase's sheet and
// rule say it. Read in each harness that carries them. ──
{
  const ROOT = join(SCRIPTS, "..");
  const read = (...p) => (existsSync(join(ROOT, ...p)) ? readFileSync(join(ROOT, ...p), "utf8").replace(/\r\n/g, "\n") : null);
  const backup = read("skills", "add-backup-db", "SKILL.md");
  if (backup !== null) {
    console.log("\n=== /add-backup-db says how to get data back from the weekly export ===\n");
    const list = backup.indexOf('node "$DB" restore-export "<PROJECT_NAME>"\n');
    const blankNew = backup.indexOf('restore-export "<PROJECT_NAME>" --from "<FROM>" --dry-run\n');
    const realNew = backup.indexOf('restore-export "<PROJECT_NAME>" --from "<FROM>"\n');
    check("/add-backup-db lit d'abord les exports, puis fait un essai a blanc avant de remettre l'un d'eux dans une base neuve", list > 0 && blankNew > list && realNew > blankNew, `${list} ${blankNew} ${realNew}`);
    const blankProject = backup.indexOf('--from "<FROM>" --into-project --dry-run');
    const realProject = backup.indexOf('--from "<FROM>" --into-project --confirm "<PROJECT_NAME>"');
    check("... la base du projet seulement apres son essai a blanc, et sur son nom exact", blankProject > realNew && realProject > blankProject, `${blankProject} ${realProject}`);
    check("... et dit ou est la copie gardee avant, et la commande qui la remet", /`keptBefore\.from`/.test(backup) && /`putBackWith`/.test(backup));
    if (!DELIVERS_LOCALLY) {
      // The command lines of the skill that put an export back into the project's database.
      const lines = backup.split("\n").filter((l) => /restore-export/.test(l) && /--into-project/.test(l) && /^\s+(?:node |DATABASE_URL=)/.test(l));
      check("... la connexion du projet va du coffre a la commande, jamais a l'ecran", lines.length === 2 && lines.every((l) => /^DATABASE_URL="\$\(node "\$\{CLAUDE_SKILL_DIR\}\/\.\.\/\.\.\/scripts\/vault\/org\.mjs" get-secret "Projet - <PROJECT_NAME>" DATABASE_URL\)" (?:HYPERVIBE_STACK_ID="\$PILE" )?node "\$DB" restore-export/.test(l.trim())), lines.join(" | "));
    }
  }
  console.log("\n=== Supabase's sheet and rule say how an export comes back ===\n");
  const sheet = read("scripts", "db", "providers", "supabase", "SETUP.md") ?? "";
  const section = sheet.slice(sheet.indexOf("{#restore}"), sheet.indexOf("{#renew}"));
  check("la fiche Supabase dit comment remettre un export, et renvoie a la fiche de l'export", /`restore-export`/.test(section) && /EXPORT\.md#restore/.test(section) && /two active projects/.test(section), section.slice(0, 300));
  check("... et qu'un export ne tient jamais les tables du fournisseur (les comptes de Supabase Auth)", /never Supabase's own/.test(section), section.slice(0, 400));
  const rule = read("scripts", "db", "providers", "supabase", "index.mjs") ?? "";
  check("la regle du module dit que /add-backup-db sait remettre une copie de la semaine", /et \/add-backup-db sait en remettre une\)/.test(rule));
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.log(`${failures} ECHEC(S)`);
  process.exit(1);
}
