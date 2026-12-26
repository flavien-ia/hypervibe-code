#!/usr/bin/env node
// test-clock-backup-export.mjs - A database's backup by export, END TO END: the clock on Scaleway
// Serverless Jobs (scripts/clock/providers/scaleway-jobs), the PostgreSQL module's `scaleway`
// preset (scripts/db/providers/postgres) and the job file it brings, held together through the
// two facades a skill calls. What each recette of its own proves on one side (the clock's, the
// module's, the job's) is proven here on the seam between them:
//
//   - the target the database's facade gives is the one the clock registers, as it is;
//   - the key is ISSUED by the database's module when the job is registered (never at blank),
//     kept on the clock under a name of the project's own, and it is the key the run works with;
//   - the definition the clock wrote is PLAYED, by this machine's Node, the way the provider
//     starts it (its own code, its own variables, the secrets its references name): the export is
//     asked for, downloaded and copied into the backups' bucket, with that key and no other;
//   - a renewal makes a new key next to the old one, the job reads it, and only then the old one
//     dies; a key that died behind the clock's back makes the run fail and mail the clock's alert
//     channel, with the gesture that repairs it, in the module's own words; that gesture repairs it;
//   - removing the job removes its key, on the clock and at the provider, and never a copy.
//
// The provider is kept in memory (its account, its jobs, its Secret Manager, its databases) and on
// the loopback (its object storage, which recomputes every signature; the exports it serves).
// Nothing leaves this machine, no vault is opened, nothing is deployed.
//
//   node tests/test-clock-backup-export.mjs

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...p) => pathToFileURL(join(ROOT, "scripts", ...p)).href;
const { EXIT } = await import(at("stack", "contract.mjs"));
const clock = await import(at("clock", "clock.mjs"));
const clockContract = await import(at("clock", "contract.mjs"));
const clockModule = await import(at("clock", "providers", "scaleway-jobs", "index.mjs"));
const dbFacade = await import(at("db", "db.mjs"));
const pgModule = await import(at("db", "providers", "postgres", "index.mjs"));
const nd = await import(at("clock", "runtime", "node-delivery.mjs"));
const { fakeScalewayAccount } = await import(at("..", "tests", "fixtures", "fake-scaleway-account.mjs"));
const { fakeScalewayHost, serveScaleway } = await import(at("..", "tests", "fixtures", "fake-scaleway-host.mjs"));
const { fakeScalewayJobs } = await import(at("..", "tests", "fixtures", "fake-scaleway-jobs.mjs"));
const { fakeScalewaySql } = await import(at("..", "tests", "fixtures", "fake-scaleway-sql.mjs"));
const { startFakeS3 } = await import(at("..", "tests", "fixtures", "fake-s3.mjs"));
const { viaHost } = await import(at("..", "tests", "fixtures", "s3-via-host.mjs"));
const { s3Raw } = await import(at("..", "tests", "fixtures", "s3-raw.mjs"));

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 600)})`}`);
}

const REGION = "fr-par";
const S3_HOST = `s3.${REGION}.scw.cloud`;
const EXPORTS = `https://exports.sdb.${REGION}.scw.cloud`;
const MAIL = "https://api.brevo.com";
const MAILKEY = "cle-d-envoi-de-la-recette-de-bout-en-bout";
const PROJECT = "vitrine";
const TASK = "db-backup";
const ACCESS = "SCW_BACKUP_ACCESS_KEY";
const SECRET = "SCW_BACKUP_SECRET_KEY";
const WORK = mkdtempSync(join(tmpdir(), "hv-sauvegarde-export-"));
// Everything a facade answered and everything a run printed: no key may ever be in it.
const SAID = [];
const SECRETS = [MAILKEY];
const text = (base64) => Buffer.from(String(base64 ?? ""), "base64").toString("utf8");
const dayOf = (iso) => String(iso).slice(0, 10);

// ── the provider, in memory and on the loopback ─────────────────────────────
const account = fakeScalewayAccount({ passthrough: async () => new Response("no network in a recette", { status: 599 }) });
const host = fakeScalewayHost({ account });
const jobs = fakeScalewayJobs({ account, host });
const sql = fakeScalewaySql({ account });
sql.readyAfter = 1;
const s3 = await startFakeS3({ accessKeyId: account.callerKey.accessKeyId, secretAccessKey: account.callerKey.secretAccessKey, region: REGION, allowList: { principal: account.callerKey.principal }, virtualHost: S3_HOST, minPartBytes: 8 });
// A key made at the account's API is known to the storage at once, with its bearer's rights.
account.onKey = (k) => s3.addKey(k);
account.holds = (projectId) => [...s3.projectOf.values()].includes(projectId);
const KEY = { accessKeyId: account.callerKey.accessKeyId, secretKey: account.callerKey.secretAccessKey };
SECRETS.push(KEY.secretKey);
const toStorage = viaHost(s3.port);
/** What the two modules are handed as their network: each address goes to the copy that keeps it. */
const fetchImpl = (url, init = {}) => {
  const u = new URL(String(url));
  if (u.host === S3_HOST || u.host.endsWith(`.${S3_HOST}`)) return toStorage(String(url), init);
  if (u.pathname.startsWith("/serverless-sqldb/")) return sql.fetch(url, init);
  return jobs.fetch(url, init);
};

// What a run reaches, as a process of its own: the database API and the exports on the loopback,
// the storage under the bucket's own host.
const api = await serveScaleway({ fetch: sql.fetch });
const exportsServer = createServer((req, res) => {
  const bytes = sql.exports.get(`${EXPORTS}${req.url}`);
  if (!bytes) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(bytes.length) }).end(bytes);
});
await new Promise((ok) => exportsServer.listen(0, "127.0.0.1", ok));
// The email service the clock's alerts leave through: what it received, kept.
const mails = [];
const mailServer = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    mails.push({ key: req.headers["api-key"] ?? null, body: JSON.parse(body || "{}") });
    res.writeHead(201, { "content-type": "application/json" }).end('{"messageId":"x"}');
  });
});
await new Promise((ok) => mailServer.listen(0, "127.0.0.1", ok));
const stub = join(WORK, "mene-le-fetch.mjs");
writeFileSync(
  stub,
  [
    `import { viaHost } from ${JSON.stringify(at("..", "tests", "fixtures", "s3-via-host.mjs"))};`,
    "const real = globalThis.fetch;",
    "const lead = JSON.parse(process.env.HV_TEST_LEAD);",
    "const send = viaHost(lead.storagePort);",
    "globalThis.fetch = (url, init) => {",
    "  const u = new URL(String(url));",
    "  if (u.host.endsWith(lead.storageSuffix)) return send(String(url), init);",
    "  const to = lead.origins[u.origin];",
    "  return real(to ? to + u.pathname + u.search : url, init);",
    "};",
    "",
  ].join("\n"),
  "utf8",
);
const LEAD = JSON.stringify({ storagePort: s3.port, storageSuffix: `.${S3_HOST}`, origins: { "https://api.scaleway.com": api.url, [EXPORTS]: `http://127.0.0.1:${exportsServer.address().port}`, [MAIL]: `http://127.0.0.1:${mailServer.address().port}` } });

// ── the project: its folder, its database, the two facades ──────────────────
const dir = join(WORK, "projet");
mkdirSync(dir);
writeFileSync(join(dir, "package.json"), JSON.stringify({ name: PROJECT, version: "0.0.0" }));
const dbInject = { module: pgModule, options: { preset: "scaleway" }, credential: () => KEY, fetchImpl };
const db = (argv) => dbFacade.runCli([...argv, "--project-dir", dir], dbInject).then((r) => (SAID.push(JSON.stringify(r.out)), r));
const clockInject = (accessOf = clock.accessFor(dir, dbInject)) => ({ module: clockModule, options: { pollSeconds: 0, pollTimes: 5, retryDelays: [0] }, credential: () => KEY, credentialOf: (secret) => () => (secret?.item === "BREVO" ? MAILKEY : null), accessOf, fetchImpl });
const run = (argv, stdin, accessOf) => clock.runCli([...argv, "--project-dir", dir], { ...clockInject(accessOf), ...(stdin === undefined ? {} : { stdin }) }).then((r) => (SAID.push(JSON.stringify(r.out)), r));

const defOf = (project = PROJECT) => [...jobs.definitions.values()].find((d) => d.environment_variables.HV_PROJECT === project && d.environment_variables.HV_TASK === TASK) ?? null;
const refsOf = (d) => [...jobs.refs.values()].filter((r) => r.job_definition_id === d.id);
const secretNamed = (name) => [...host.secrets.values()].find((s) => s.name === name && s.status !== "scheduled_for_deletion") ?? null;
const keptAs = (name) => {
  const s = secretNamed(name);
  return s ? text((host.versions.get(s.id) ?? []).filter((v) => v.status === "enabled").at(-1)?.data) : null;
};
const valueOf = (ref) => text((host.versions.get(ref.secret_manager_id) ?? []).find((v) => String(v.revision) === String(ref.secret_manager_version))?.data);
const bearer = () => [...account.applications.values()].find((a) => a.name === `hypervibe-${PROJECT}-backup`) ?? null;
const keysOfBearer = () => [...account.keys.values()].filter((k) => k.application_id === bearer()?.id);
const copies = (bucket) => [...(s3.buckets.get(bucket)?.keys() ?? [])].sort();

/** One run of a definition, the way the provider starts it: the files its arguments carry, its
 *  own variables, and the secrets its references name, read where the clock keeps them. */
const play = (d) =>
  new Promise((done) => {
    const at = mkdtempSync(join(WORK, "passage-"));
    for (const f of nd.unpack(d.args)) {
      mkdirSync(dirname(join(at, f.rel)), { recursive: true });
      writeFileSync(join(at, f.rel), f.content, "utf8");
    }
    const given = Object.fromEntries(refsOf(d).map((ref) => [ref.env_var.name, valueOf(ref)]));
    const env = { ...process.env, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost", HV_TEST_LEAD: LEAD, ...d.environment_variables, ...given };
    const child = spawn(process.execPath, ["--import", pathToFileURL(stub).href, join(at, nd.ENTRY)], { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (err += c));
    child.on("close", (code) => {
      SAID.push(out, err);
      done({ code, out, err, first: err.split("\n")[0] ?? "", given });
    });
  });

try {
  const made = await dbFacade.create(await dbFacade.openDb({ projectDir: dir, ...dbInject }), PROJECT, { residency: REGION, record: false });
  const database = made.database;
  const scope = [...account.projects.values()].find((p) => p.name === `hypervibe-${PROJECT}`);
  const BUCKET = `hv-backups-${PROJECT}-${scope.id.slice(0, 8)}`;
  let r = await run(["setup"]);
  check("l'horloge est en place sur le compte, dans son propre Projet", r.code === 0 && [...account.projects.values()].some((p) => p.name === "clock-hypervibe"), JSON.stringify(r.out));

  // ── 1. From the database's facade to the clock's ────────────────────────────
  console.log("── De la facade de la base a celle de l'horloge ──");
  const seen = await db(["backup-target", PROJECT]);
  const target = seen.out.target;
  check("la facade de la base donne la cible de la sauvegarde : la base, sa region, le bucket de ses copies, sans rien fabriquer", seen.code === 0 && seen.out.issued === true && JSON.stringify(target) === JSON.stringify({ databaseId: database.id, region: REGION, bucket: BUCKET }) && bearer() === null && !s3.buckets.has(BUCKET), JSON.stringify(seen.out));
  const job = { project: PROJECT, task: TASK, kind: "module", schedule: "0 3 1,15 * *", timezone: "Europe/Paris", module: { capability: "db", job: "snapshot", provider: "postgres", target } };
  check("un job fait de cette cible, telle quelle, a la forme que le contrat de l'horloge demande", clockContract.jobProblems(job).length === 0, clockContract.jobProblems(job).join("; "));

  r = await run(["register", "--dry-run"], JSON.stringify(job));
  check("a blanc : l'horloge dit la cle que la vraie inscription ferait emettre, et rien n'est fabrique chez le fournisseur ni sur l'horloge", r.code === 0 && r.out.dryRun === true && JSON.stringify(r.out.wouldIssue) === JSON.stringify([ACCESS, SECRET]) && r.out.missingSecrets.length === 0 && bearer() === null && !s3.buckets.has(BUCKET) && defOf() === null && secretNamed(`${SECRET}_VITRINE`) === null, JSON.stringify(r.out));

  // A job that names another database module than the one of this folder's project: a key is
  // never asked of the wrong module, and nothing is registered.
  {
    const neon = await import(at("db", "providers", "neon", "index.mjs"));
    const wrong = await run(["register"], JSON.stringify(job), clock.accessFor(dir, { module: neon, credential: () => "une-cle-qui-ne-sert-pas", fetchImpl }));
    check("depuis le dossier d'un projet dont la base est tenue par un AUTRE module : aucune cle n'est demandee a ce module-la, rien n'est inscrit, et l'erreur dit d'ou relancer", wrong.code === EXIT.ERROR && /run this from the project's own folder/.test(wrong.out.error ?? "") && /Nothing was registered/.test(wrong.out.error ?? "") && defOf() === null && bearer() === null, JSON.stringify(wrong.out));
  }

  {
    const ghost = await run(["register"], JSON.stringify({ ...job, module: { ...job.module, target: { ...target, databaseId: "00000000-0000-4000-8000-000000000000" } } }));
    check("une cible qui nomme une base que le fournisseur ne montre pas : la cle n'est jamais faite pour celle qui porte seulement le nom du projet ; absent (4), rien n'est inscrit", ghost.code === EXIT.NOT_FOUND && /Nothing was registered/.test(ghost.out.error ?? "") && defOf() === null && bearer() === null, JSON.stringify(ghost.out));
  }

  r = await run(["register"], JSON.stringify(job));
  const d = defOf();
  const firstKey = keysOfBearer()[0] ?? null;
  if (firstKey) SECRETS.push(firstKey.secret_key);
  check("l'inscription : le job est inscrit et relu, sa cle emise par le module de la base, avec le jour ou elle finit", r.code === 0 && r.out.registered === true && r.out.confirmed === true && JSON.stringify(r.out.issued) === JSON.stringify([ACCESS, SECRET]) && typeof r.out.keysExpireAt === "string" && Date.parse(r.out.keysExpireAt) > Date.now() && r.out.missingSecrets.length === 0, JSON.stringify(r.out));
  check("chez le fournisseur : un porteur propre a la sauvegarde, UNE cle, et le bucket des copies avec sa politique", Boolean(bearer()) && keysOfBearer().length === 1 && s3.buckets.has(BUCKET) && JSON.parse(s3.policies.get(BUCKET) ?? "{}").Statement?.length === 2);
  check("sur l'horloge : cette cle, et elle seule, sous un nom propre au projet", keptAs(`${ACCESS}_VITRINE`) === firstKey?.access_key && keptAs(`${SECRET}_VITRINE`) === firstKey?.secret_key && secretNamed(ACCESS) === null && secretNamed(SECRET) === null && keptAs(`${SECRET}_VITRINE`) !== KEY.secretKey);
  check("le job la lit sous les noms que son module declare, et ne lit rien d'autre", JSON.stringify(refsOf(d).map((x) => x.env_var.name).sort()) === JSON.stringify([ACCESS, SECRET]));
  r = await run(["jobs", "--project", PROJECT]);
  const listed = r.out.jobs?.[0];
  check("la liste de l'horloge le montre : sa cible entiere, ses cles et ce qu'elles atteignent (son projet), confirme", r.code === 0 && listed?.confirmed === true && JSON.stringify(listed.module) === JSON.stringify({ capability: "db", job: "snapshot", provider: "postgres", target }) && JSON.stringify(listed.holds) === JSON.stringify([{ secret: ACCESS, reaches: "project" }, { secret: SECRET, reaches: "project" }]) && listed.timezone === "Europe/Paris", JSON.stringify(r.out));
  const again = await db(["backup-target", PROJECT]);
  check("... et la facade de la base dit desormais la cle en place, sans la montrer", again.code === 0 && again.out.existing === true && typeof again.out.expiresAt === "string" && again.out.place?.exists === true && again.out.values === undefined, JSON.stringify(again.out));

  // ── 2. The run, played ──────────────────────────────────────────────────────
  console.log("\n── Le passage, joue comme le fournisseur le demarre ──");
  const EXPORT = Buffer.from("PGDMP - l'export d'une sauvegarde du fournisseur, tel qu'il le sert\n".repeat(40));
  const yesterday = sql.addBackup(database.id, { daysAgo: 1, bytes: EXPORT, fileName: "backup.pg_dump" });
  let p = await play(d);
  const firstCopy = `bk-${PROJECT}-a-${dayOf(yesterday.created_at)}.pg_dump`;
  check("le passage sort a 0, et son premier mot est son verdict", p.code === 0 && p.first === `hv ${TASK} ok`, `${p.code} ${p.first} | ${p.err.slice(-500)}`);
  check("il n'a recu que la cle emise pour ce projet, sous les noms que le job declare", JSON.stringify(Object.keys(p.given).sort()) === JSON.stringify([ACCESS, SECRET]) && p.given[SECRET] === firstKey?.secret_key && p.given[SECRET] !== KEY.secretKey);
  check("la copie est dans le bucket, sous le nom du jour de la sauvegarde du fournisseur, octet pour octet : la premiere est un point d'etape", JSON.stringify(copies(BUCKET)) === JSON.stringify([firstCopy]) && s3.buckets.get(BUCKET).get(firstCopy)?.equals(EXPORT) === true, JSON.stringify(copies(BUCKET)));
  check("aucun envoi n'est reste inacheve", s3.uploads.size === 0);
  check("le passage n'a affiche aucune cle", Boolean(firstKey) && !`${p.out}${p.err}`.includes(firstKey.secret_key) && !`${p.out}${p.err}`.includes(KEY.secretKey));
  p = await play(d);
  check("le meme jour, une seconde fois : rien a copier, le passage le dit et sort a 0", p.code === 0 && p.first === `hv ${TASK} ok` && /already in the bucket/.test(p.err) && copies(BUCKET).length === 1, `${p.code} ${p.first}`);

  // ── 3. The renewal ──────────────────────────────────────────────────────────
  console.log("\n── Le renouvellement de la cle ──");
  r = await run(["renew-keys", "--project", PROJECT, "--task", TASK]);
  const secondKey = keysOfBearer().find((k) => k.access_key !== firstKey.access_key) ?? null;
  if (secondKey) SECRETS.push(secondKey.secret_key);
  check("renouveler, par la facade de l'horloge : une nouvelle cle, le job relu la lisant, l'ancienne retiree chez le fournisseur", r.code === 0 && r.out.job === `${PROJECT}/${TASK}` && r.out.confirmed === true && JSON.stringify(r.out.renewed) === JSON.stringify([ACCESS, SECRET]) && r.out.retired === 1 && typeof r.out.keysExpireAt === "string" && keysOfBearer().length === 1 && Boolean(secondKey), JSON.stringify(r.out));
  check("l'horloge garde la nouvelle, et plus l'ancienne", keptAs(`${SECRET}_VITRINE`) === secondKey?.secret_key && keptAs(`${ACCESS}_VITRINE`) === secondKey?.access_key && (host.versions.get(secretNamed(`${SECRET}_VITRINE`).id) ?? []).filter((v) => v.status === "enabled").length === 1);
  const asOld = { endpoint: s3.endpoint, region: REGION, forcePathStyle: true, accessKeyId: firstKey.access_key, secretAccessKey: firstKey.secret_key };
  const refused = await s3Raw(asOld, "GET", BUCKET, "", { query: { "list-type": "2" } });
  check("l'ancienne cle est morte : le stockage la refuse", refused.status === 403, String(refused.status));
  const EXPORT2 = Buffer.from("PGDMP - la sauvegarde du jour\n".repeat(64));
  const today = sql.addBackup(database.id, { daysAgo: 0, bytes: EXPORT2, fileName: "backup.pg_dump" });
  p = await play(d);
  const secondCopy = `bk-${PROJECT}-r-${dayOf(today.created_at)}.pg_dump`;
  check("le passage suivant travaille avec la nouvelle cle : la sauvegarde du jour est copiee a cote du point d'etape", p.code === 0 && p.first === `hv ${TASK} ok` && p.given[SECRET] === secondKey?.secret_key && JSON.stringify(copies(BUCKET)) === JSON.stringify([firstCopy, secondCopy].sort()) && s3.buckets.get(BUCKET).get(secondCopy)?.equals(EXPORT2) === true, `${p.code} ${p.first} ${JSON.stringify(copies(BUCKET))} | ${p.err.slice(-400)}`);

  // A key that died behind the clock's back (revoked in the provider's console, or expired).
  account.keys.delete(secondKey.access_key);
  sql.addBackup(database.id, { at: new Date(Date.now() + 3_600_000).toISOString(), bytes: EXPORT2, fileName: "backup.pg_dump" });
  p = await play(d);
  check("une cle morte dans le dos de l'horloge, sur une horloge sans canal d'alerte : le passage echoue, sort a 1 (personne n'a ete prevenu) et son verdict le dit", p.code === 1 && p.first === `hv ${TASK} failed: 1 backup(s) failed` && copies(BUCKET).length === 2 && mails.length === 0, `${p.code} ${p.first}`);
  check("... sans rien afficher de la cle", !`${p.out}${p.err}`.includes(secondKey.secret_key));
  // The clock gets its alert channel: the same failure is mailed, with what repairs it.
  r = await run(["setup", "--recipient", "moi@exemple.fr", "--sender", "horloge@exemple.fr", "--email-provider", "brevo"]);
  check("le canal d'alerte de l'horloge est regle, sa cle d'envoi posee : chaque job les lit desormais, celui-ci compris", r.code === 0 && r.out.alert === "set" && r.out.alertKey === "put" && refsOf(d).length === 4, JSON.stringify(r.out));
  p = await play(d);
  const mail = mails[0]?.body ?? {};
  // What the email says (its sending key travels in a header of the request, never in it).
  SAID.push(JSON.stringify(mails.map((m) => m.body)));
  check("le meme echec, le canal regle : l'alerte part a l'adresse de l'horloge, avec sa cle d'envoi, et le passage sort a 40 (un echec dont la personne a ete prevenue)", p.code === 40 && p.first === `hv ${TASK} failed and mailed: 1 backup(s) failed` && mails.length === 1 && mails[0].key === MAILKEY && mail.to?.[0]?.email === "moi@exemple.fr" && mail.sender?.email === "horloge@exemple.fr", `${p.code} ${p.first} ${mails.length}`);
  check("... et elle dit le geste qui repare, dans les mots du module de la base : refaire la cle de CETTE sauvegarde, par la facade de l'horloge", new RegExp(`clock\\.mjs renew-keys --project ${PROJECT} --task ${TASK}`).test(mail.htmlContent ?? "") && new RegExp(PROJECT).test(mail.subject ?? ""), String(mail.htmlContent ?? "").slice(0, 400));
  r = await run(["renew-keys", "--project", PROJECT, "--task", TASK]);
  const thirdKey = keysOfBearer()[0] ?? null;
  if (thirdKey) SECRETS.push(thirdKey.secret_key);
  p = await play(d);
  check("... et le meme geste le repare : une cle neuve, et le passage suivant reussit", r.code === 0 && r.out.confirmed === true && keysOfBearer().length === 1 && thirdKey?.access_key !== secondKey.access_key && p.code === 0 && p.first === `hv ${TASK} ok`, `${JSON.stringify(r.out)} | ${p.code} ${p.first}`);

  // ── 4. The end ──────────────────────────────────────────────────────────────
  console.log("\n── Le retrait ──");
  const kept = copies(BUCKET);
  r = await run(["unregister", "--project", PROJECT, "--task", TASK]);
  check("retirer la sauvegarde, par la facade de l'horloge : le job part, sa cle quitte l'horloge, et le module de la base la retire chez le fournisseur", r.code === 0 && r.out.removed === true && r.out.confirmed === true && JSON.stringify(r.out.keysRemoved) === JSON.stringify([ACCESS, SECRET]) && r.out.accessRemoved === true && defOf() === null && secretNamed(`${SECRET}_VITRINE`) === null && secretNamed(`${ACCESS}_VITRINE`) === null && bearer() === null && ![...account.keys.values()].some((k) => k.access_key === thirdKey.access_key), JSON.stringify(r.out));
  const statements = JSON.parse(s3.policies.get(BUCKET) ?? "{}").Statement ?? [];
  check("le bucket et ses copies RESTENT, et sa politique ne nomme plus que le porteur de la cle du compte", s3.buckets.has(BUCKET) && JSON.stringify(copies(BUCKET)) === JSON.stringify(kept) && kept.length >= 2 && statements.length === 1 && statements[0].Principal?.SCW === `application_id:${account.callerKey.principal}`, JSON.stringify(statements));
  r = await run(["register"], JSON.stringify(job));
  const anew = keysOfBearer()[0] ?? null;
  if (anew) SECRETS.push(anew.secret_key);
  p = await play(defOf());
  check("la reinscrire plus tard : un porteur et une cle neufs, le meme bucket, ses copies toujours la, et le passage reussit", r.code === 0 && r.out.registered === true && JSON.stringify(r.out.issued) === JSON.stringify([ACCESS, SECRET]) && keysOfBearer().length === 1 && kept.every((k) => copies(BUCKET).includes(k)) && p.code === 0 && p.first === `hv ${TASK} ok`, `${JSON.stringify(r.out)} | ${p.code} ${p.first} | ${p.err.slice(-300)}`);

  // The order /delete-project follows: the database first, then its backup on the clock.
  const before = copies(BUCKET);
  const gone = await db(["destroy", PROJECT, "--confirm", PROJECT, "--backed-up", "refused"]);
  check("detruire la base : les copies restent, et la reponse dit ou elles sont", gone.code === 0 && gone.out.destroyed === true && gone.out.backups?.bucket === BUCKET && gone.out.backups.kept === true && JSON.stringify(copies(BUCKET)) === JSON.stringify(before) && before.length >= 2, JSON.stringify(gone.out));
  r = await run(["unregister", "--project", PROJECT, "--task", TASK]);
  check("... puis retirer sa sauvegarde de l'horloge, la base n'etant plus la : le job part, sa cle quitte l'horloge, et rien n'est dit reste chez le fournisseur (la cle y est partie avec la base)", r.code === 0 && r.out.removed === true && r.out.accessRemoved === true && r.out.accessLeft === undefined && defOf() === null && bearer() === null && secretNamed(`${SECRET}_VITRINE`) === null, JSON.stringify(r.out));

  // ── 5. Nothing ever said a key ──────────────────────────────────────────────
  console.log("\n── Aucune cle n'est jamais dite ──");
  const leaked = SECRETS.filter((s) => SAID.some((x) => String(x).includes(s)));
  check("aucune reponse d'une facade, aucun affichage d'un passage ne porte une cle (ni celle du compte, ni celles emises)", SECRETS.length >= 5 && SAID.length >= 20 && leaked.length === 0, `${SECRETS.length} cles, ${SAID.length} reponses, ${leaked.length} fuites`);
} finally {
  await s3.close();
  await api.close();
  for (const server of [exportsServer, mailServer]) {
    server.closeAllConnections?.();
    await new Promise((ok) => server.close(() => ok()));
  }
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} verifications`);
process.exitCode = failures ? 1 : 0;
