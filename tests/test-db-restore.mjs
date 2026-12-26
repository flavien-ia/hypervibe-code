#!/usr/bin/env node
// test-db-restore.mjs - Recette of a copy of the backup put back into a NEW database, end to end:
// the PostgreSQL module for its `scaleway` preset (listBackups, restoreJob), the database's facade
// (db.mjs restore-backup) and the clock on Scaleway Serverless Jobs (runImage), held together.
//
// Against the provider kept in memory: its account and database APIs, its Secret Manager and its
// Serverless Jobs (a `fetch` handed in-process), and its object storage (a local server that
// recomputes every signature, a link's included, reached under the bucket's own host). The pass
// of the image is PLAYED with what the provider would hand it: the link it is given must read the
// copy, and the connection it is given must reach the new database, and that one only.
//
// What it holds: the project's database is never written to, nor anything made for it; a copy goes
// back into a NEW database, in a scope of its own whose key reaches nothing else (rule 7); nothing
// is made for a pass that cannot run, and all that was made is taken back when the pass wrote
// nothing; a link and a connection never come out (rule 2); the restored database is then a
// database like any other, read by its own name and destroyed by it, its scope with it.
//
// No network beyond the loopback, no vault, no account.
//
//   node tests/test-db-restore.mjs

import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...p) => pathToFileURL(join(ROOT, "scripts", ...p)).href;
const { EXIT } = await import(at("stack", "contract.mjs"));
const facade = await import(at("db", "db.mjs"));
const pgModule = await import(at("db", "providers", "postgres", "index.mjs"));
const clockModule = await import(at("clock", "providers", "scaleway-jobs", "index.mjs"));
const { RESTORED_ENV, writeLocalConnection } = await import(at("db", "connection.mjs"));
const { run: runSql } = await import(at("db", "run-sql.mjs"));
const harness = await import(at("db", "credentials.mjs"));
// The organisation's vault, in memory (the administrator's harness only): its spaces' items, and
// a switch that closes it. What it is handed on its standard input is the only way in.
const orgVault = { items: new Map(), closed: false, failPut: false, calls: [] };
harness.useOrgVaultForRecette?.((args, input) => {
  orgVault.calls.push(args);
  if (orgVault.closed) return { status: 2, stdout: "", stderr: "vault locked" };
  const [verb, space, item] = args;
  if (space !== "Cabinet - Admin") return { status: 4, stdout: "", stderr: "no such space" };
  if (verb === "resolve-space") return { status: 0, stdout: JSON.stringify({ id: "s1", name: space }), stderr: "" };
  if (verb === "put-secret") {
    if (orgVault.failPut || args[3] !== "--stdin") return { status: 1, stdout: "", stderr: "refused" };
    orgVault.items.set(item, JSON.parse(input).fields[0].value);
    return { status: 0, stdout: JSON.stringify({ status: "created", item }), stderr: "" };
  }
  if (verb === "get-secret") return orgVault.items.has(item) ? { status: 0, stdout: orgVault.items.get(item), stderr: "" } : { status: 4, stdout: "", stderr: "absent" };
  if (verb === "delete-secret") return { status: 0, stdout: JSON.stringify({ status: orgVault.items.delete(item) ? "deleted" : "absent" }), stderr: "" };
  return { status: 1, stdout: "", stderr: "unknown verb" };
});
const { fakeScalewayAccount } = await import(at("..", "tests", "fixtures", "fake-scaleway-account.mjs"));
const { fakeScalewaySql } = await import(at("..", "tests", "fixtures", "fake-scaleway-sql.mjs"));
const { fakeScalewayHost } = await import(at("..", "tests", "fixtures", "fake-scaleway-host.mjs"));
const { fakeScalewayJobs } = await import(at("..", "tests", "fixtures", "fake-scaleway-jobs.mjs"));
const { startFakeS3 } = await import(at("..", "tests", "fixtures", "fake-s3.mjs"));
const { viaHost } = await import(at("..", "tests", "fixtures", "s3-via-host.mjs"));

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 400)})`}`);
}
async function attempt(fn) {
  try {
    return { r: await fn() };
  } catch (e) {
    return { e };
  }
}
const said = (x) => (x.e ? `${x.e.message} [${x.e.code}]` : JSON.stringify(x.r));

const REGION = "fr-par";
const S3_HOST = `s3.${REGION}.scw.cloud`;
const PROJECT = "vitrine";
const COPY = `bk-${PROJECT}-a-2026-10-03.pg_dump`;
// Everything the facade's command line answered, and every secret seen: none may ever be in it.
const SAID = [];
const SECRETS = [];

/** The start of an export in PostgreSQL's own format, as pg_dump writes it: its magic, its
 *  archive version, its header (integers on four bytes behind a sign byte, strings behind their
 *  length), then whatever follows. */
function archive({ madeBy = "16.15", server = "16.15 (Debian 16.15-1.pgdg12+2)", database = PROJECT, version = [1, 15, 0], format = 1 } = {}) {
  const int = (n) => {
    const b = Buffer.alloc(5);
    b[0] = n < 0 ? 1 : 0;
    b.writeUInt32LE(Math.abs(n), 1);
    return b;
  };
  const str = (s) => Buffer.concat([int(Buffer.byteLength(s)), Buffer.from(s)]);
  const compression = version[0] > 1 || version[1] >= 15 ? Buffer.from([0]) : int(-1);
  return Buffer.concat([Buffer.from("PGDMP"), Buffer.from([...version, 4, 8, format]), compression, ...[12, 30, 15, 3, 9, 126, 0].map(int), str(database), str(server), str(madeBy), Buffer.alloc(300, 7)]);
}

/** The provider in memory, the database's module and the clock's configured on it, a project's
 *  database, its backup's bucket and one copy in it. */
async function world() {
  const account = fakeScalewayAccount({ passthrough: async () => new Response("no network in a recette", { status: 599 }) });
  const sql = fakeScalewaySql({ account });
  sql.readyAfter = 1;
  const host = fakeScalewayHost({ account });
  const jobs = fakeScalewayJobs({ account, host });
  const s3 = await startFakeS3({ accessKeyId: account.callerKey.accessKeyId, secretAccessKey: account.callerKey.secretAccessKey, region: REGION, allowList: { principal: account.callerKey.principal }, virtualHost: S3_HOST, minPartBytes: 8 });
  account.onKey = (k) => s3.addKey(k);
  account.holds = (projectId) => [...s3.projectOf.values()].includes(projectId);
  const send = viaHost(s3.port);
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    if (u.host.endsWith(`.${S3_HOST}`) || u.host === S3_HOST) return send(String(url), init);
    if (u.pathname.startsWith("/serverless-sqldb/")) return sql.fetch(url, init);
    return jobs.fetch(url, init);
  };
  const key = { accessKeyId: account.callerKey.accessKeyId, secretKey: account.callerKey.secretAccessKey };
  SECRETS.push(key.secretKey);
  const dir = mkdtempSync(join(tmpdir(), "hv-db-restore-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "essai", version: "0.0.0" }));
  // The restored database is read with its own connection: through an executor that says what it
  // was opened with, and answers what pg_restore would have left in the new database.
  const opened = [];
  const restored = { tables: [] };
  const executor = (url) => {
    opened.push(url);
    return {
      async query(text) {
        if (/information_schema\.tables/.test(text)) return { rows: restored.tables.map((t) => ({ schema_name: "public", table_name: t.name })), rowCount: restored.tables.length, command: "SELECT" };
        const m = /FROM "public"\."([^"]+)"/.exec(text);
        const t = restored.tables.find((x) => x.name === m?.[1]);
        if (!t) throw new Error(`relation does not exist`);
        if (t.unreadable) throw new Error("permission denied");
        return { rows: [{ n: String(t.rows) }], rowCount: 1, command: "SELECT" };
      },
      async batch() {
        return [];
      },
      async close() {},
    };
  };
  const mod = { ...pgModule, executor };
  const db = await facade.openDb({ projectDir: dir, module: mod, options: { preset: "scaleway" }, credential: () => key, fetchImpl });
  const made = await facade.create(db, PROJECT, { residency: REGION, record: false });
  const scope = [...account.projects.values()].find((p) => p.name === `hypervibe-${PROJECT}`);
  const bucket = `hv-backups-${PROJECT}-${scope.id.slice(0, 8)}`;
  // The backup's place, as the module makes it, then one copy in it.
  const access = await facade.backupAccessOf(db, PROJECT, {});
  SECRETS.push(access.values.secretKey);
  s3.buckets.get(bucket).set(COPY, archive());
  clockModule.configure({ credential: () => key, options: { pollSeconds: 0, pollTimes: 5, retryDelays: [0] }, fetchImpl, projectDir: dir });
  await clockModule.setup({});
  const clock = { provider: clockModule.meta.provider, displayName: clockModule.meta.displayName, module: clockModule };
  // The pass of the image, played with what the provider hands it.
  const pass = { handed: null, outcome: null };
  jobs.executes = ({ definition, secrets }) => {
    pass.handed = { image: definition.image_uri, command: definition.startup_command, secrets: { ...secrets } };
    for (const v of Object.values(secrets)) SECRETS.push(v);
    if (pass.outcome) return pass.outcome;
    restored.tables = [{ name: "temoin", rows: 500 }, { name: "verrou", unreadable: true }];
    return null;
  };
  const cli = (argv) => facade.runCli([...argv, "--project-dir", dir], { module: mod, options: { preset: "scaleway" }, credential: () => key, fetchImpl, clock }).then((r) => (SAID.push(JSON.stringify(r.out)), r));
  const scopes = (prefix) => [...account.projects.values()].filter((p) => p.name.startsWith(prefix));
  const named = (map, name) => [...map.values()].find((x) => x.name === name) ?? null;
  const close = async () => {
    await s3.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { account, sql, host, jobs, s3, send, db, mod, database: made.database, scope, bucket, dir, cli, clock, pass, restored, opened, scopes, named, fetchImpl, key, close };
}
const restoredScopes = (w) => w.scopes(`hypervibe-${PROJECT}-r`);

// ── 1. What a copy says of itself, and the name it goes back under ───────────
console.log("── Ce qu'une copie dit d'elle-meme, et le nom sous lequel elle revient ──");
{
  const h = pgModule.readArchiveHeader(archive());
  check("l'en-tete d'une copie au format propre de PostgreSQL : sa version d'archive, sa base, le serveur et le pg_dump qui l'ont faite", h.ok && h.archive === "1.15.0" && h.database === PROJECT && h.server === "16.15 (Debian 16.15-1.pgdg12+2)" && h.madeBy === "16.15", JSON.stringify(h));
  const older = pgModule.readArchiveHeader(archive({ version: [1, 14, 0], madeBy: "15.8", server: "15.8" }));
  check("... une archive d'avant 1.15 (sa compression est un entier, pas un octet) se lit aussi", older.ok && older.madeBy === "15.8" && older.archive === "1.14.0", JSON.stringify(older));
  check("... ce qui ne commence pas comme le format de PostgreSQL n'en est pas une", !pgModule.readArchiveHeader(Buffer.from("PK\x03\x04une archive zip")).ok && !pgModule.readArchiveHeader(Buffer.alloc(0)).ok);
  check("... ni une archive tar de pg_dump (ce n'est pas le format que lit un passage)", !pgModule.readArchiveHeader(archive({ format: 3 })).ok);
  check("... un en-tete coupe court : dit, jamais lu de travers", pgModule.readArchiveHeader(archive().subarray(0, 40)).ok === false && /cut short/.test(pgModule.readArchiveHeader(archive().subarray(0, 40)).why));
  const name = pgModule.restoredNameOf(PROJECT, new Date("2026-10-03T15:30:59Z"));
  check("le nom de la base neuve : celui du projet, une marque et la minute (UTC), jamais celui du projet", name === "vitrine-r2610031530" && name !== PROJECT, name);
  const long = pgModule.restoredNameOf("un-nom-de-projet-tres-long-qui-prend-tout", new Date("2026-10-03T15:30:00Z"));
  check("... dans les quarante caracteres d'un nom de projet, meme pour un nom long", long.length <= 40 && /^[a-z0-9][a-z0-9-]{1,39}$/.test(long) && long.endsWith("-r2610031530") && !long.includes("--"), long);
  const dir = mkdtempSync(join(tmpdir(), "hv-db-restore-env-"));
  let refused = false;
  try {
    writeLocalConnection(dir, "DATABASE_URL", "postgresql://u:p@h/db");
  } catch {
    refused = true;
  }
  check("l'ecriture locale d'une connexion refuse DATABASE_URL : celle du projet s'ecrit avec l'hebergement, jamais ici", refused && !existsSync(join(dir, ".env")));
  rmSync(dir, { recursive: true, force: true });
}

// ── 2. The copies, listed ─────────────────────────────────────────────────────
console.log("\n── Les copies, listees ──");
{
  const w = await world();
  w.s3.buckets.get(w.bucket).set(`bk-${PROJECT}-r-2026-10-02.pg_dump`, archive());
  w.s3.modified.set(`${w.bucket}/bk-${PROJECT}-r-2026-10-02.pg_dump`, "2026-10-02T03:00:00.000Z");
  w.s3.modified.set(`${w.bucket}/${COPY}`, "2026-10-03T03:00:00.000Z");
  const writes = () => [...w.account.calls, ...w.sql.calls, ...w.jobs.calls].filter((c) => c.method !== "GET").length;
  const before = writes();
  const r = await w.cli(["restore-backup", PROJECT]);
  check("sans --copy : les copies, la plus recente d'abord, avec leur taille et leur date", r.code === 0 && r.out.copies?.length === 2 && r.out.copies[0].name === COPY && r.out.copies[0].size === archive().length && r.out.place?.bucket === w.bucket, JSON.stringify(r.out));
  check("... une lecture : aucune base faite, aucun passage, rien d'ecrit chez le fournisseur", restoredScopes(w).length === 0 && w.jobs.definitions.size === 0 && writes() === before, `${writes()} / ${before}`);
  w.s3.buckets.get(w.bucket).clear();
  const none = await w.cli(["restore-backup", PROJECT]);
  check("... un seau vide : aucune copie, dit tel quel", none.code === 0 && none.out.copies.length === 0 && none.out.place?.bucket === w.bucket, JSON.stringify(none.out));
  await w.close();
}

// ── 3. A copy put back ────────────────────────────────────────────────────────
console.log("\n── Une copie remise dans une base neuve ──");
{
  const w = await world();
  const before = { keys: [...w.account.keys.values()].filter((k) => k.application_id === w.named(w.account.applications, `hypervibe-${PROJECT}-db`)?.id).length, databases: [...w.sql.databases.values()].length };
  const r = await w.cli(["restore-backup", PROJECT, "--copy", COPY]);
  const rs = restoredScopes(w);
  check("la copie est remise : une base NEUVE, relue (ses tables et leurs lignes)", r.code === 0 && r.out.restored === true && r.out.from?.copy === COPY && r.out.from.madeBy === "16.15" && r.out.tables === 2 && r.out.counted?.[0]?.table === "public.temoin" && r.out.counted[0].rows === 500, JSON.stringify(r.out));
  check("... une table dont le decompte n'a pas pu etre lu est dite inconnue, jamais vide", r.out.counted?.[1]?.table === "public.verrou" && r.out.counted[1].rows === null, JSON.stringify(r.out.counted));
  check("... sous un nom a elle, dans un perimetre a elle qui dit ce qu'il est", rs.length === 1 && r.out.database?.name === rs[0].name.slice("hypervibe-".length) && /^Hypervibe: a database restored from a backup of vitrine/.test(rs[0].description), JSON.stringify(rs.map((p) => p.name)));
  const bearer = w.named(w.account.applications, `${rs[0]?.name}-db`);
  const reach = bearer ? w.account.rightsOf(bearer.id) : null;
  check("... sa connexion n'atteint qu'elle : son porteur n'a de droits que dans son perimetre, jamais dans celui du projet (regle 7)", reach && JSON.stringify(reach.projects) === JSON.stringify([rs[0].id]) && !reach.projects.includes(w.scope.id), JSON.stringify(reach));
  const handed = w.pass.handed;
  check("le passage tourne sur l'image officielle de PostgreSQL 16, designee par son empreinte", /^docker\.io\/library\/postgres@sha256:[0-9a-f]{64}$/.test(handed?.image ?? "") && handed.command[0] === "sh" && handed.command[1] === "-c", handed?.image);
  check("... il recoit deux secrets, et eux seuls : un lien vers la copie et la connexion de la base neuve", JSON.stringify(Object.keys(handed?.secrets ?? {}).sort()) === JSON.stringify(["HV_RESTORE_FROM", "HV_RESTORE_INTO"]));
  const into = new URL(handed.secrets.HV_RESTORE_INTO);
  const fresh = [...w.sql.databases.values()].find((d) => d.name === r.out.database.name);
  check("... la connexion qu'il recoit mene a la base neuve, jamais a celle du projet", into.hostname === r.out.database.host && into.hostname !== w.database.host && into.username === bearer?.id && fresh?.project_id === rs[0].id && into.searchParams.get("sslmode") === "require");
  const link = handed.secrets.HV_RESTORE_FROM;
  const fetched = await w.send(link);
  const body = Buffer.from(await fetched.arrayBuffer());
  check("... le lien qu'il recoit lit la copie, octet pour octet, sans aucune cle", fetched.status === 200 && body.equals(archive()) && /X-Amz-Expires=1800/.test(link) && !link.includes(encodeURIComponent(w.key.secretKey)), `${fetched.status}`);
  const other = await w.send(link.replace(COPY, `bk-${PROJECT}-r-2026-01-01.pg_dump`));
  check("... et rien d'autre (le meme lien vers une autre copie est refuse)", other.status === 403);
  const script = handed.command[2] ?? "";
  const begins = script.indexOf('echo "BEGIN;"');
  check("ce que le passage execute : la copie coule dans pg_restore, qui en fait du SQL, puis dans psql, sans proprietaires ni droits d'origine, et sans « $( » (le fournisseur le reecrit)", /wget -q -T \d+ -O - "\$HV_RESTORE_FROM"/.test(script) && /pg_restore [^|]*--file=- /.test(script) && /--no-owner/.test(script) && /--no-privileges/.test(script) && /\| psql -X -q -v ON_ERROR_STOP=1 -d "\$HV_RESTORE_INTO"/.test(script) && !/--dbname=/.test(script) && !script.includes("$("));
  check("... en UNE transaction, validee seulement si la copie a ete telechargee et lue en entier, et qu'une erreur de la base arrete (rien d'ecrit sinon)", begins > 0 && begins < script.indexOf("pg_restore") && script.includes('if [ "`cat r.code`" = 0 ] && [ "`cat w.code`" = 0 ]; then echo "COMMIT;"; else echo "ROLLBACK;"; fi') && /ON_ERROR_STOP=1/.test(script));
  check("... ses reglages de session (chemin de recherche vide, securite par ligne coupee) restent dans sa transaction, et la session est remise a zero ensuite : le fournisseur passe une connexion au client suivant telle qu'elle a ete laissee (vu en reel le 03/10/2026)", script.includes("s/^SET ([a-z_]+) = /SET LOCAL \\1 = /") && script.includes("s/set_config\\('search_path', '', false\\)/set_config('search_path', '', true)/") && /^sed -E "1,\/\^\(CREATE\|ALTER\|COPY\|COMMENT\) \/\{/m.test(script.split("| ").find((p) => p.startsWith("sed")) ?? "") && script.includes('fi; echo "RESET ALL;"; }'));
  check("... son verdict vient en premier, dans la forme de l'horloge, et ce que le telechargement affiche (qui nommerait le lien) reste dans un fichier", /echo "hv restore failed: [^"]*" >&2; exit 2/.test(script) && /echo "hv restore failed: [^"]*" >&2; exit 4/.test(script) && /2>w\.err/.test(script) && !/cat w\.err/.test(script));
  const waits = script.indexOf('until psql -Atq -d "$HV_RESTORE_INTO" -c "SELECT 1"');
  check("... il attend d'abord que la base neuve reponde (une base tout juste faite peut tarder), deux minutes au plus, avant d'y verser quoi que ce soit", waits > 0 && waits < script.indexOf("pg_restore") && /-ge 24 \]; then/.test(script) && /sleep 5; done/.test(script) && /echo "hv restore failed: the new database did not answer [^"]*" >&2; exit 3/.test(script));
  const local = facade.DELIVERS_LOCALLY;
  const env = existsSync(join(w.dir, ".env")) ? readFileSync(join(w.dir, ".env"), "utf8") : "";
  if (local) {
    check("sa connexion est rangee dans le .env du projet, sous un nom a elle, jamais DATABASE_URL", r.out.connection?.written === RESTORED_ENV && env.includes(`${RESTORED_ENV}=${handed.secrets.HV_RESTORE_INTO}`) && !/^DATABASE_URL=/m.test(env), JSON.stringify(r.out.connection));
    const gitignore = existsSync(join(w.dir, ".gitignore")) ? readFileSync(join(w.dir, ".gitignore"), "utf8") : "";
    check("... et le .env reste hors du depot", /^\.env$/m.test(gitignore));
    const ran = [];
    const sqlModule = { executor: (url) => (ran.push(url), { query: async () => ({ rows: [{ n: 1 }], rowCount: 1, command: "SELECT" }), batch: async () => [], close: async () => {} }) };
    writeFileSync(join(w.dir, ".env"), `${env}DATABASE_URL=postgresql://u:p@prod.exemple:5432/vitrine\n`);
    const q = await runSql(["--restored", "SELECT 1"], { module: sqlModule, env: {}, cwd: w.dir });
    check("run-sql --restored interroge la base neuve, jamais celle du projet", q.code === 0 && ran.length === 1 && new URL(ran[0]).hostname === r.out.database.host, q.stderr);
    const plain = await runSql(["SELECT 1"], { module: sqlModule, env: {}, cwd: w.dir });
    check("... et sans --restored, c'est toujours DATABASE_URL", plain.code === 0 && new URL(ran[1]).hostname === "prod.exemple");
  } else {
    const item = harness.restoredConnection.itemOf(r.out.database.name);
    check("dans une organisation, sa connexion est rangee au coffre, dans l'espace des administrateurs, sous un nom tire de la base neuve : jamais sur le poste, jamais dans l'espace du projet", r.out.connection?.written === "vault" && r.out.connection.space === "Cabinet - Admin" && r.out.connection.item === item && orgVault.items.get(item) === handed.secrets.HV_RESTORE_INTO && !env.includes(RESTORED_ENV) && orgVault.calls.every((c) => c[1] === "Cabinet - Admin"), JSON.stringify(r.out.connection));
    check("... par l'entree standard de l'outil du coffre, jamais en argument", orgVault.calls.filter((c) => c[0] === "put-secret").every((c) => c.length === 4 && c[3] === "--stdin" && !c.some((a) => a.includes("postgres"))));
    check("... et ce qui la lit est dit sans la valeur : dans l'environnement de run-sql --restored", /DATABASE_URL_RESTORED="\$\(node .*org\.mjs get-secret "Cabinet - Admin" "DATABASE_URL_RESTORED_[A-Z0-9_]+"\)" node .*run-sql\.mjs --restored/.test(r.out.connection.readWith ?? "") && !(r.out.connection.readWith ?? "").includes("postgresql"), r.out.connection.readWith);
    const ran = [];
    const sqlModule = { executor: (url) => (ran.push(url), { query: async () => ({ rows: [{ n: 1 }], rowCount: 1, command: "SELECT" }), batch: async () => [], close: async () => {} }) };
    const q = await runSql(["--restored", "SELECT 1"], { module: sqlModule, env: { DATABASE_URL_RESTORED: orgVault.items.get(item) }, cwd: w.dir });
    check("... run-sql --restored interroge alors la base neuve", q.code === 0 && ran.length === 1 && new URL(ran[0]).hostname === r.out.database.host, q.stderr);
  }
  const after = { keys: [...w.account.keys.values()].filter((k) => k.application_id === w.named(w.account.applications, `hypervibe-${PROJECT}-db`)?.id).length };
  check("la base du projet n'est jamais touchee : toujours la, ni cle de plus, ni rien d'ecrit", w.sql.databases.has(w.database.id) && after.keys === before.keys && [...w.sql.databases.values()].length === before.databases + 1);
  check("... et rien du passage ne reste sur l'horloge", w.jobs.definitions.size === 0 && [...w.host.secrets.values()].filter((s) => s.path === "/hypervibe-clock/once").every((s) => s.status === "scheduled_for_deletion"));
  check("la relecture s'est faite avec la connexion de la base neuve", w.opened.length === 1 && new URL(w.opened[0]).hostname === r.out.database.host);

  // A second copy put back a minute later: the .env now holds ITS connection, and destroying the
  // first never takes away the line of the second.
  const second = await facade.restoreBackup(w.db, PROJECT, { copy: COPY, clock: w.clock, now: new Date(Date.now() + 60_000) });
  const first = await w.cli(["destroy", r.out.database.name, "--confirm", r.out.database.name, "--backed-up", "yes"]);
  const kept = existsSync(join(w.dir, ".env")) ? readFileSync(join(w.dir, ".env"), "utf8") : "";
  check("une seconde copie remise : detruire la premiere ne retire pas la ligne de la seconde", second.restored === true && first.code === 0 && (local ? first.out.forgotten === undefined && kept.includes(`${RESTORED_ENV}=postgresql://`) && kept.includes(second.database.host) : first.out.forgotten === harness.restoredConnection.itemOf(r.out.database.name) && orgVault.items.has(harness.restoredConnection.itemOf(second.database.name))), JSON.stringify(first.out));

  // The restored database is a database like any other: destroyed by its own name, its scope with it.
  const name = second.database.name;
  const gone = await w.cli(["destroy", name, "--confirm", name, "--backed-up", "yes"]);
  check("la base neuve se detruit par son nom, et son perimetre part avec elle", gone.code === 0 && gone.out.destroyed === true && gone.out.scopeRemoved === `hypervibe-${name}` && restoredScopes(w).length === 0 && !w.named(w.account.applications, `hypervibe-${name}-db`), JSON.stringify(gone.out));
  check("... sa connexion part avec elle (et seulement elle)", local ? gone.out.forgotten === RESTORED_ENV && !readFileSync(join(w.dir, ".env"), "utf8").includes(RESTORED_ENV) && /^DATABASE_URL=/m.test(readFileSync(join(w.dir, ".env"), "utf8")) : gone.out.forgotten === harness.restoredConnection.itemOf(name) && orgVault.items.size === 0, JSON.stringify(gone.out));
  check("... et le projet n'y perd rien : sa base, son porteur, sa sauvegarde, son seau", w.sql.databases.has(w.database.id) && w.named(w.account.applications, `hypervibe-${PROJECT}-db`) && w.named(w.account.applications, `hypervibe-${PROJECT}-backup`) && w.s3.buckets.has(w.bucket) && w.account.projects.has(w.scope.id));
  // Last, the project's own database destroyed: never a reason to reach the organisation's vault.
  if (!local) {
    const before = orgVault.calls.length;
    const other = await w.cli(["destroy", PROJECT, "--confirm", PROJECT, "--backed-up", "yes"]);
    check("detruire une base qui n'a pas ete remise ne touche jamais le coffre de l'organisation", other.code === 0 && other.out.forgotten === undefined && orgVault.calls.length === before, JSON.stringify(orgVault.calls.slice(before)));
  }
  check("le module reconnait ce qu'il a remis, a son nom, et rien d'autre", pgModule.isRestoredDatabase({ name: "vitrine-r2610031530" }) && !pgModule.isRestoredDatabase({ name: "vitrine" }) && !pgModule.isRestoredDatabase({ name: "vitrine-r2" }));
  await w.close();
}

// ── 4. Nothing made for a pass that cannot run, all taken back when it wrote nothing ──
console.log("\n── Rien de fait pour rien, tout repris quand rien n'a ete ecrit ──");
{
  const w = await world();
  const nothingMade = () => restoredScopes(w).length === 0 && w.jobs.definitions.size === 0;
  const runImage = w.clock.module.runImage;
  const noImages = { provider: "faux", displayName: "Une horloge sans image", module: { meta: { unsupported: { runImage: "Elle ne lance aucune image." } }, status: async () => ({ state: "deployed" }) } };
  let r = await attempt(() => facade.restoreBackup(w.db, PROJECT, { copy: COPY, clock: noImages }));
  check("une horloge qui ne lance pas d'image : non pris en charge (6), avec la fiche de la base, rien de fait", r.e?.code === EXIT.UNSUPPORTED && /SETUP\.md#restore$/.test(r.e.procedure ?? "") && nothingMade(), said(r));
  const absent = { ...w.clock, module: { ...w.clock.module, runImage, status: async () => ({ state: "absent", procedure: "SETUP.md#setup" }) } };
  r = await attempt(() => facade.restoreBackup(w.db, PROJECT, { copy: COPY, clock: absent }));
  check("une horloge qui n'est pas la : non installee (7), rien de fait", r.e?.code === EXIT.NOT_CONFIGURED && nothingMade(), said(r));
  r = await attempt(() => facade.restoreBackup(w.db, PROJECT, { copy: "bk-vitrine-a-1999-01-01.pg_dump", clock: w.clock }));
  check("une copie qui n'existe pas : absente (4), rien de fait", r.e?.code === EXIT.NOT_FOUND && nothingMade(), said(r));
  w.s3.buckets.get(w.bucket).set("bk-vitrine-a-2026-09-01.pg_dump", Buffer.from("PK\x03\x04 une archive zip"));
  r = await attempt(() => facade.restoreBackup(w.db, PROJECT, { copy: "bk-vitrine-a-2026-09-01.pg_dump", clock: w.clock }));
  check("un fichier qui n'est pas un export de PostgreSQL : refuse, rien de fait", r.e?.code === EXIT.ERROR && /not an export of PostgreSQL/.test(r.e.message) && nothingMade(), said(r));
  w.s3.buckets.get(w.bucket).set("bk-vitrine-a-2026-08-01.pg_dump", archive({ madeBy: "17.2", server: "17.2" }));
  r = await attempt(() => facade.restoreBackup(w.db, PROJECT, { copy: "bk-vitrine-a-2026-08-01.pg_dump", clock: w.clock }));
  check("une copie faite par une version dont le harnais n'a pas essaye l'image : non pris en charge (6), avec la marche a la main, rien de fait", r.e?.code === EXIT.UNSUPPORTED && /17\.2/.test(r.e.message) && /#restore$/.test(r.e.procedure ?? "") && nothingMade(), said(r));
  const now = new Date("2026-10-03T16:00:00Z");
  const taken = w.account.projects.size;
  await w.account.fetch?.("https://api.scaleway.com/account/v3/projects", { method: "POST", headers: { "x-auth-token": w.key.secretKey, "content-type": "application/json" }, body: JSON.stringify({ name: `hypervibe-${pgModule.restoredNameOf(PROJECT, now)}`, organization_id: w.scope.organization_id, description: "deja la" }) });
  const occupied = w.account.projects.size === taken + 1;
  r = await attempt(() => facade.restoreBackup(w.db, PROJECT, { copy: COPY, clock: w.clock, now }));
  check("un nom deja pris a cette minute : refuse, jamais remis par-dessus, rien de fait de plus", occupied && r.e && /never put back over anything/.test(r.e.message) && w.account.projects.size === taken + 1 && w.jobs.definitions.size === 0, said(r));
  for (const p of restoredScopes(w)) w.account.projects.delete(p.id);

  w.pass.outcome = { outcome: "failed", exitCode: 4, message: "hv restore failed: pg_restore stopped, nothing was written (relation temoin already exists)" };
  r = await attempt(() => facade.restoreBackup(w.db, PROJECT, { copy: COPY, clock: w.clock }));
  check("un passage qui echoue : dit en mots simples, et la base neuve est reprise (rien n'y a ete ecrit)", r.e?.code === EXIT.ERROR && /The copy was not put back: the pass said: pg_restore stopped, nothing was written/.test(r.e.message) && /taken back/.test(r.e.message) && nothingMade(), said(r));
  check("... son perimetre, son porteur et sa regle sont partis avec elle", restoredScopes(w).length === 0 && ![...w.account.applications.values()].some((a) => a.name.startsWith(`hypervibe-${PROJECT}-r`)) && ![...w.account.policies.values()].some((p) => p.name.startsWith(`hypervibe-${PROJECT}-r`)));
  w.pass.outcome = { outcome: "never-started" };
  r = await attempt(() => facade.restoreBackup(w.db, PROJECT, { copy: COPY, clock: w.clock }));
  check("un passage que le fournisseur n'a jamais demarre : dit, et tout est repris", r.e && /could not start this run/.test(r.e.message) && nothingMade(), said(r));
  w.pass.outcome = null;
  w.jobs.failOn = "POST job-definitions";
  r = await attempt(() => facade.restoreBackup(w.db, PROJECT, { copy: COPY, clock: w.clock }));
  w.jobs.failOn = null;
  check("un passage que l'horloge n'a pas pu lancer : la base neuve est reprise", r.e && /The pass did not start: the new database was taken back/.test(r.e.message) && nothingMade(), said(r));
  check("... et le .env n'a jamais rien recu", !existsSync(join(w.dir, ".env")) || !readFileSync(join(w.dir, ".env"), "utf8").includes(RESTORED_ENV));
  if (!facade.DELIVERS_LOCALLY) {
    // In an organisation the connection goes to the vault: a closed vault is said BEFORE anything
    // is made and billed, and a filing refused once the copy is back loses nothing.
    orgVault.closed = true;
    r = await attempt(() => facade.restoreBackup(w.db, PROJECT, { copy: COPY, clock: w.clock }));
    orgVault.closed = false;
    check("dans une organisation, un coffre ferme se dit avant tout (2) : rien de fait, rien de facture", r.e?.code === 2 && /Nothing was made/.test(r.e.message) && nothingMade(), said(r));
    orgVault.failPut = true;
    r = await attempt(() => facade.restoreBackup(w.db, PROJECT, { copy: COPY, clock: w.clock }));
    orgVault.failPut = false;
    const left = restoredScopes(w);
    check("... un rangement refuse apres la remise : la base reste, dite par son nom, sans sa connexion, avec le geste", r.r?.restored === true && r.r.connection?.written === null && r.r.connection.note.includes(r.r.database.name) && /destroy it by its name/.test(r.r.connection.note) && !r.r.connection.note.includes("postgresql") && left.length === 1, said(r));
    for (const p of left) w.account.projects.delete(p.id);
  }
  await w.close();
}

// ── 5. What never comes out ───────────────────────────────────────────────────
console.log("\n── Ce qui ne sort jamais ──");
{
  const seen = SECRETS.filter(Boolean);
  const leaked = seen.filter((v) => SAID.some((s) => s.includes(v) || s.includes(encodeURIComponent(v))));
  check("aucune reponse de la facade ne porte un lien, une connexion ni une cle (regle 2)", SAID.length >= 4 && seen.length >= 4 && leaked.length === 0, leaked.map((v) => v.slice(0, 12)).join(", "));
  const passwords = seen.filter((v) => v.startsWith("postgresql://")).map((v) => decodeURIComponent(new URL(v).password));
  check("... ni le mot de passe d'une base neuve, sous quelque forme que ce soit", passwords.length >= 1 && passwords.every((p) => p && !SAID.some((s) => s.includes(p))));
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) process.exitCode = 1;
