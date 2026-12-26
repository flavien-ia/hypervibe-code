#!/usr/bin/env node
// test-db-postgres-backup.mjs - Recette of the backup the PostgreSQL module brings to the clock for
// its `scaleway` preset, on the MODULE's side: what it declares (backupJob), the place its copies
// go to, the bearer of the job's key and its rights, the key itself (backupAccess,
// removeBackupAccess), and what leaves or stays with the database. Rule 7 of
// scripts/db/contract.mjs: the backup job gets the narrowest credential the provider can mint.
//
// Against the provider kept in memory: its account API and its database API (a `fetch` handed
// in-process) and its object storage (a local server that recomputes every signature, reached
// under the bucket's own host). And the job itself is PLAYED with the key the module made: what
// the module prepares is what the job needs, held end to end.
//
// No network beyond the loopback, no vault, no account.
//
//   node tests/test-db-postgres-backup.mjs

import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...p) => pathToFileURL(join(ROOT, "scripts", ...p)).href;
const { EXIT } = await import(at("stack", "contract.mjs"));
const facade = await import(at("db", "db.mjs"));
const pgModule = await import(at("db", "providers", "postgres", "index.mjs"));
const jobModules = await import(at("clock", "runtime", "job-modules.mjs"));
const { fakeScalewayAccount } = await import(at("..", "tests", "fixtures", "fake-scaleway-account.mjs"));
const { fakeScalewaySql } = await import(at("..", "tests", "fixtures", "fake-scaleway-sql.mjs"));
const { startFakeS3 } = await import(at("..", "tests", "fixtures", "fake-s3.mjs"));
const { viaHost } = await import(at("..", "tests", "fixtures", "s3-via-host.mjs"));
const { s3Raw, uploadIdOf } = await import(at("..", "tests", "fixtures", "s3-raw.mjs"));
const MODULE_DIR = join(ROOT, "scripts", "db", "providers", "postgres");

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
const KEYS = [];
// Everything the facade's command line answered: no key may ever be in it.
const SAID = [];

/** The two permission sets the setup sheet has the account's application given on the storage. */
const STORAGE_SETS = ["ObjectStorageFullAccess", "ObjectStorageBucketPolicyFullAccess"];

/** The provider in memory, the module configured on it, and a project's database.
 *  `storageRights(account)`: the account's own key is bounded on the storage by what its bearer
 *  holds, as it is for real (a function answering {sets, projects}, read at each request).
 *  Without it the key may do everything there, as the first recettes assumed. */
async function world({ taken = [], caller = {}, storageRights = null } = {}) {
  // Nothing of a world leaves for the network: an address none of the fakes knows answers 599.
  const account = fakeScalewayAccount({ caller, passthrough: async () => new Response("no network in a recette", { status: 599 }) });
  const sql = fakeScalewaySql({ account });
  sql.readyAfter = 1;
  // A bounded account key is one key among others of the storage, whose own root nobody holds.
  const root = storageRights ? { accessKeyId: "SCWROOTOFTHEFAKE0001", secretAccessKey: randomUUID() } : { accessKeyId: account.callerKey.accessKeyId, secretAccessKey: account.callerKey.secretAccessKey };
  const s3 = await startFakeS3({ ...root, region: REGION, allowList: { principal: storageRights ? null : account.callerKey.principal }, virtualHost: S3_HOST, minPartBytes: 8, taken });
  if (storageRights) s3.addKey({ accessKeyId: account.callerKey.accessKeyId, secretAccessKey: account.callerKey.secretAccessKey, principal: account.callerKey.principal, project: null, rights: storageRights(account), alive: () => true });
  // A key made at the account's API is known to the storage at once, with its bearer's rights.
  account.onKey = (k) => s3.addKey(k);
  // A scope that still holds a bucket is not empty.
  account.holds = (projectId) => [...s3.projectOf.values()].includes(projectId);
  const send = viaHost(s3.port);
  const seen = { s3: [] };
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    if (u.host.endsWith(`.${S3_HOST}`) || u.host === S3_HOST) {
      seen.s3.push({ method: init.method ?? "GET", host: u.host, path: u.pathname, credential: /Credential=([^/]+)\//.exec(new Headers(init.headers ?? {}).get("authorization") ?? "")?.[1] ?? null });
      return send(String(url), init);
    }
    return sql.fetch(url, init);
  };
  const key = { accessKeyId: account.callerKey.accessKeyId, secretKey: account.callerKey.secretAccessKey };
  KEYS.push(key.secretKey);
  const dir = mkdtempSync(join(tmpdir(), "hv-db-backup-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "essai", version: "0.0.0" }));
  const db = await facade.openDb({ projectDir: dir, module: pgModule, options: { preset: "scaleway" }, credential: () => key, fetchImpl });
  const made = await facade.create(db, PROJECT, { residency: REGION, record: false });
  const database = made.database;
  const scope = [...account.projects.values()].find((p) => p.name === `hypervibe-${PROJECT}`);
  const cli = (argv) => facade.runCli([...argv, "--project-dir", dir], { module: pgModule, options: { preset: "scaleway" }, credential: () => key, fetchImpl }).then((r) => (SAID.push(JSON.stringify(r.out)), r));
  const bearerNamed = (name) => [...account.applications.values()].find((a) => a.name === name) ?? null;
  const policyNamed = (name) => [...account.policies.values()].find((p) => p.name === name) ?? null;
  const keysOf = (app) => [...account.keys.values()].filter((k) => k.application_id === app?.id);
  const close = async () => {
    await s3.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { account, sql, s3, db, database, scope, dir, cli, fetchImpl, seen, key, bearerNamed, policyNamed, keysOf, close };
}
const bucketOf = (w) => `hv-backups-${PROJECT}-${w.scope.id.slice(0, 8)}`;

// ── 1. What the module declares ─────────────────────────────────────────────
console.log("── Ce que le module apporte a l'horloge ──");
{
  const declaration = pgModule.backupJob();
  const job = await import(pathToFileURL(join(MODULE_DIR, declaration.entry)).href);
  check("le module declare ses fichiers, son entree, ses secrets, ce qu'est une cible et ce que le job demande a un passage", declaration.kind === "snapshot" && declaration.files.includes(declaration.entry) && declaration.files.every((f) => existsSync(join(MODULE_DIR, f))) && declaration.targetId === "databaseId" && JSON.stringify(declaration.targetShape) === JSON.stringify(["name", "databaseId", "region", "bucket"]) && declaration.copiesKept === 5);
  check("ses secrets et ses besoins sont ceux du fichier de job : dits une fois, lus la", JSON.stringify(declaration.secrets) === JSON.stringify(job.secrets) && JSON.stringify(declaration.needs) === JSON.stringify(job.needs));
  check("chaque secret est une cle EMISE pour le projet, qui n'atteint que lui", Object.values(declaration.secrets).every((s) => s.issued === true && s.reaches === "project"));
  check("la declaration se lit sans cle, sans reseau, sans prereglage : une horloge la demande a chaque module qu'elle livre", (() => {
    pgModule.configure({ options: {} });
    const bare = pgModule.backupJob();
    return bare.entry === declaration.entry;
  })());
  check("son fichier de jobs a la forme que l'horloge verifie", (() => {
    try {
      jobModules.assertJobModule(job);
      return true;
    } catch {
      return false;
    }
  })());
  const shipped = await jobModules.shippedJobModules();
  check("le module est trouve parmi ceux qui apportent un job a l'horloge", shipped.some((m) => m.capability === "db" && m.provider === "postgres" && m.declaration.entry === "clock-job.js"));
  check("il ne dit plus « non pris en charge » d'un job qu'il apporte", pgModule.meta.unsupported.backupJob === undefined);
  // Without a preset, a database is reached by its connection alone: nothing to back up with.
  pgModule.configure({ options: {} });
  const bare = await attempt(() => pgModule.backupAccess({ name: "x", project: "x", id: "y", residency: REGION }));
  check("sans prereglage (une base jointe par sa seule connexion) : aucune cle a faire, dit comme non pris en charge avec sa fiche", bare.e?.code === EXIT.UNSUPPORTED && /#backups$/.test(bare.e?.procedure ?? ""), said(bare));
}

// ── 2. The place, the bearer, the key ───────────────────────────────────────
console.log("\n── La place des copies, le porteur, la cle ──");
{
  const w = await world();
  try {
    const bucket = bucketOf(w);
    // At blank: what there is, and nothing made.
    const before = { apps: w.account.applications.size, policies: w.account.policies.size, keys: w.account.keys.size };
    const blank = await w.cli(["backup-target", PROJECT]);
    check("la facade, sur un projet dont rien n'est encore en place : la cible et la place a venir, sans rien fabriquer", blank.code === 0 && blank.out.issued === true && blank.out.existing === false && blank.out.place?.exists === false && blank.out.target?.bucket === bucket && w.account.applications.size === before.apps && w.account.policies.size === before.policies && w.account.keys.size === before.keys && !w.s3.buckets.has(bucket), JSON.stringify(blank.out));
    let x = await attempt(() => pgModule.backupAccess(w.database, { inspect: true }));
    check("a blanc : la cible, la place et ce que le fournisseur garde, sans rien fabriquer", x.r?.existing === false && x.r.previousKeys === 0 && x.r.place?.exists === false && x.r.place.bucket === bucket && x.r.place.residency === REGION && JSON.stringify(x.r.target) === JSON.stringify({ databaseId: w.database.id, region: REGION, bucket }) && Array.isArray(x.r.providerBackups) && Object.keys(x.r.values).length === 0 && w.account.applications.size === before.apps && w.account.policies.size === before.policies && w.account.keys.size === before.keys && !w.s3.buckets.has(bucket), said(x));
    check("le nom du bucket porte le projet et le debut de son propre espace chez le fournisseur : aucun autre compte ne le prend", /^hv-backups-vitrine-[0-9a-f]{8}$/.test(bucket) && bucket.length <= 63);

    x = await attempt(() => pgModule.backupAccess(w.database));
    const made = x.r;
    if (made?.values?.secretKey) KEYS.push(made.values.secretKey);
    const bearer = w.bearerNamed(`hypervibe-${PROJECT}-backup`);
    const policy = w.policyNamed(`hypervibe-${PROJECT}-backup`);
    check("la cle est faite : un porteur a lui, sa cle, la date ou elle finit, et de quoi tout reprendre", made?.existing === false && typeof made.values?.accessKey === "string" && typeof made.values.secretKey === "string" && typeof made.expiresAt === "string" && typeof made.takeBack === "function" && Boolean(bearer) && w.keysOf(bearer).length === 1, said(x));
    check("... qui n'est ni le porteur de la cle du compte, ni celui de la connexion de la base", bearer?.id !== w.account.callerKey.principal && bearer?.id !== w.bearerNamed(`hypervibe-${PROJECT}-db`)?.id);
    check("... ses droits : lire les sauvegardes de la base et les objets, dans le Projet du projet et NULLE PART ailleurs", policy?.application_id === bearer?.id && policy.rules.length === 1 && JSON.stringify([...policy.rules[0].permission_set_names].sort()) === JSON.stringify(["ObjectStorageObjectsDelete", "ObjectStorageObjectsRead", "ObjectStorageObjectsWrite", "ServerlessSQLDatabaseReadOnly"]) && JSON.stringify(policy.rules[0].project_ids) === JSON.stringify([w.scope.id]), JSON.stringify(policy?.rules));
    check("... aucun droit qui permette de changer la base, ses tables, un bucket ou sa politique", !policy.rules[0].permission_set_names.some((s) => /FullAccess|ReadWrite|BucketPolicy|BucketsWrite|BucketsDelete|IAM|Project/.test(s)));
    check("... la cle a pour Projet celui du projet, et finit avant le plafond de l'organisation", w.keysOf(bearer)[0]?.default_project_id === w.scope.id && Date.parse(made.expiresAt) - Date.now() < 366 * 86_400_000 && Date.parse(made.expiresAt) > Date.now());
    check("le bucket est cree dans le Projet du projet, dans la region de la base", w.s3.buckets.has(bucket) && w.s3.projectOf.get(bucket) === w.scope.id && w.s3.locations.get(bucket) === REGION && made.place.exists === true);
    check("... par la cle du compte, dite pour CE Projet (« cle@projet »)", w.seen.s3.length > 0 && w.seen.s3.every((c) => c.credential === `${w.key.accessKeyId}@${w.scope.id}`), JSON.stringify(w.seen.s3.slice(0, 2)));
    const statements = JSON.parse(w.s3.policies.get(bucket) ?? "{}").Statement ?? [];
    check("la politique du bucket nomme deux porteurs, et personne d'autre : celui de la cle du compte pour tout, celui de la sauvegarde pour ses objets", statements.length === 2 && statements[0].Principal?.SCW === `application_id:${w.account.callerKey.principal}` && JSON.stringify(statements[0].Action) === JSON.stringify(["s3:*"]) && statements[1].Principal?.SCW === `application_id:${bearer.id}` && !statements[1].Action.some((a) => /Bucket(?!MultipartUploads)|Policy|\*/.test(a.replace("s3:ListBucket", ""))) && statements.every((s) => JSON.stringify(s.Resource) === JSON.stringify([bucket, `${bucket}/*`])), JSON.stringify(statements));

    // What the key can do, asked for real at the storage: its objects, and nothing of the bucket.
    const asBackup = { endpoint: w.s3.endpoint, region: REGION, forcePathStyle: true, accessKeyId: made.values.accessKey, secretAccessKey: made.values.secretKey };
    const put = await s3Raw(asBackup, "PUT", bucket, "bk-vitrine-r-2026-10-01.sql.gz", { body: "une copie" });
    const list = await s3Raw(asBackup, "GET", bucket, "", { query: { "list-type": "2" } });
    const drop = await s3Raw(asBackup, "DELETE", bucket, "");
    const repolicy = await s3Raw(asBackup, "PUT", bucket, "", { query: { policy: "" }, body: "{}" });
    check("avec cette cle : ecrire et lister les objets du bucket, oui ; supprimer le bucket ou changer sa politique, non", put.status === 200 && list.status === 200 && drop.status === 403 && repolicy.status === 403 && w.s3.buckets.has(bucket), `${put.status} ${list.status} ${drop.status} ${repolicy.status}`);

    const started = await s3Raw(asBackup, "POST", bucket, "bk-vitrine-r-2026-10-15.sql.gz", { query: { uploads: "" } });
    const uploadId = uploadIdOf(started.text);
    const pending = await s3Raw(asBackup, "GET", bucket, "", { query: { uploads: "" } });
    const parts = await s3Raw(asBackup, "GET", bucket, "bk-vitrine-r-2026-10-15.sql.gz", { query: { uploadId } });
    const aborted = await s3Raw(asBackup, "DELETE", bucket, "bk-vitrine-r-2026-10-15.sql.gz", { query: { uploadId } });
    check("... commencer un envoi en plusieurs parts, lister ceux du bucket et leurs parts, et l'ANNULER : sans ce droit, un envoi interrompu laisserait ses parts, facturees et invisibles", started.status === 200 && Boolean(uploadId) && pending.status === 200 && parts.status === 200 && aborted.status === 204 && w.s3.uploads.size === 0, `${started.status} ${pending.status} ${parts.status} ${aborted.status}`);

    // The site's own key: rights on the objects of the same scope, and kept out of this bucket.
    const site = await w.account.fetch("https://api.scaleway.com/iam/v1alpha1/applications", { method: "POST", headers: { "X-Auth-Token": w.key.secretKey }, body: JSON.stringify({ name: `hypervibe-${PROJECT}-site`, organization_id: w.account.organizationId }) }).then((r) => r.json());
    await w.account.fetch("https://api.scaleway.com/iam/v1alpha1/policies", { method: "POST", headers: { "X-Auth-Token": w.key.secretKey }, body: JSON.stringify({ name: `hypervibe-${PROJECT}-site`, organization_id: w.account.organizationId, application_id: site.id, rules: [{ permission_set_names: ["ObjectStorageObjectsRead", "ObjectStorageObjectsWrite", "ObjectStorageObjectsDelete"], project_ids: [w.scope.id] }] }) });
    const siteKey = await w.account.fetch("https://api.scaleway.com/iam/v1alpha1/api-keys", { method: "POST", headers: { "X-Auth-Token": w.key.secretKey }, body: JSON.stringify({ application_id: site.id, default_project_id: w.scope.id, expires_at: new Date(Date.now() + 86_400_000).toISOString() }) }).then((r) => r.json());
    const asSite = { endpoint: w.s3.endpoint, region: REGION, forcePathStyle: true, accessKeyId: siteKey.access_key, secretAccessKey: siteKey.secret_key };
    const tries = [await s3Raw(asSite, "GET", bucket, "", { query: { "list-type": "2" } }), await s3Raw(asSite, "GET", bucket, "bk-vitrine-r-2026-10-01.sql.gz"), await s3Raw(asSite, "PUT", bucket, "bk-vitrine-r-2026-10-01.sql.gz", { body: "ecrase" }), await s3Raw(asSite, "DELETE", bucket, "bk-vitrine-r-2026-10-01.sql.gz")];
    check("la cle du SITE, qui a pourtant les droits sur les objets du meme Projet, n'entre pas dans le bucket des sauvegardes : ni lire, ni lister, ni ecraser, ni supprimer", tries.every((t) => t.status === 403 && t.code === "AccessDenied") && w.s3.buckets.get(bucket).get("bk-vitrine-r-2026-10-01.sql.gz")?.toString("utf8") === "une copie", tries.map((t) => `${t.status} ${t.code}`).join(","));

    // The same call again: the key in place is only described.
    const keysBefore = w.account.keys.size;
    x = await attempt(() => pgModule.backupAccess(w.database));
    check("un second appel ne refait rien : la cle en place est dite, sans sa valeur (le fournisseur ne la montre qu'une fois)", x.r?.existing === true && x.r.previousKeys === 1 && Object.keys(x.r.values).length === 0 && x.r.expiresAt === made.expiresAt && w.account.keys.size === keysBefore, said(x));

    // A rotation: a new key NEXT TO the old one, which goes once the new one is filed.
    x = await attempt(() => pgModule.backupAccess(w.database, { rotate: true }));
    const fresh = x.r;
    if (fresh?.values?.secretKey) KEYS.push(fresh.values.secretKey);
    check("un renouvellement fait une cle neuve A COTE de l'ancienne : les deux marchent tant que la neuve n'est pas en place", fresh?.existing === false && fresh.previousKeys === 1 && fresh.values.accessKey !== made.values.accessKey && w.keysOf(bearer).length === 2, said(x));
    let r = await attempt(() => pgModule.removeBackupAccess(w.database, { oldKeysOnly: true }));
    check("... puis l'ancienne est retiree, et elle seule : la neuve reste, le porteur, ses droits et le bucket aussi", JSON.stringify(r.r?.removed) === JSON.stringify([made.values.accessKey]) && JSON.stringify(r.r.kept) === JSON.stringify([fresh.values.accessKey]) && w.keysOf(bearer).length === 1 && Boolean(w.policyNamed(`hypervibe-${PROJECT}-backup`)) && w.s3.buckets.has(bucket), said(r));
    const old = await s3Raw(asBackup, "GET", bucket, "", { query: { "list-type": "2" } });
    const next = await s3Raw({ ...asBackup, accessKeyId: fresh.values.accessKey, secretAccessKey: fresh.values.secretKey }, "GET", bucket, "", { query: { "list-type": "2" } });
    check("... l'ancienne ne lit plus rien, la neuve lit", old.status === 403 && next.status === 200, `${old.status} ${next.status}`);

    // What someone changed by hand is put back by the next call that makes a key.
    const right = w.s3.policies.get(bucket);
    const manage = JSON.parse(right).Statement[0];
    policy.rules = [{ permission_set_names: ["ObjectStorageFullAccess"], project_ids: [w.scope.id, w.account.organizationId] }];
    w.s3.policies.set(bucket, JSON.stringify({ Version: "2023-04-17", Statement: [manage, { Sid: "Ouvert", Effect: "Allow", Principal: "*", Action: ["s3:GetObject"], Resource: [`${bucket}/*`] }] }));
    x = await attempt(() => pgModule.backupAccess(w.database, { rotate: true }));
    if (x.r?.values?.secretKey) KEYS.push(x.r.values.secretKey);
    const again = JSON.parse(w.s3.policies.get(bucket)).Statement;
    check("des droits elargis a la main, une politique de bucket ouverte a tous : remis comme ils doivent etre au prochain renouvellement", x.r?.existing === false && JSON.stringify(policy.rules[0].project_ids) === JSON.stringify([w.scope.id]) && !policy.rules[0].permission_set_names.includes("ObjectStorageFullAccess") && again.length === 2 && !again.some((s) => s.Principal === "*") && w.s3.policies.get(bucket) === right, said(x));
    await pgModule.removeBackupAccess(w.database, { oldKeysOnly: true });
    // A policy that no longer names the bearer of the account's key keeps the harness itself out.
    w.s3.policies.set(bucket, JSON.stringify({ Version: "2023-04-17", Statement: [{ Sid: "Ouvert", Effect: "Allow", Principal: "*", Action: ["s3:GetObject"], Resource: [`${bucket}/*`] }] }));
    const keysThen = w.account.keys.size;
    x = await attempt(() => pgModule.backupAccess(w.database, { rotate: true }));
    check("une politique de bucket qui ne nomme plus le porteur de la cle du compte tient le harnais lui-meme dehors : dit pour ce que c'est, avec ou le reparer, et aucune cle n'est faite", /keeps the account's own key out/.test(x.e?.message ?? "") && /#backups$/.test(x.e?.procedure ?? "") && w.account.keys.size === keysThen, said(x));
    w.s3.policies.set(bucket, right);

    // The bearer deleted by hand leaves its rights without a bearer: they are given to the new one.
    await w.account.fetch(`https://api.scaleway.com/iam/v1alpha1/applications/${bearer.id}`, { method: "DELETE", headers: { "X-Auth-Token": w.key.secretKey } });
    x = await attempt(() => pgModule.backupAccess(w.database));
    if (x.r?.values?.secretKey) KEYS.push(x.r.values.secretKey);
    const reborn = w.bearerNamed(`hypervibe-${PROJECT}-backup`);
    const relinked = w.policyNamed(`hypervibe-${PROJECT}-backup`);
    check("un porteur supprime a la main laisse ses droits sans porteur : ils sont rattaches au nouveau, sans doublon, et le bucket le nomme", x.r?.existing === false && x.r.previousKeys === 0 && Boolean(reborn) && reborn.id !== bearer.id && relinked?.application_id === reborn.id && [...w.account.policies.values()].filter((p) => p.name === `hypervibe-${PROJECT}-backup`).length === 1 && JSON.parse(w.s3.policies.get(bucket)).Statement[1].Principal.SCW === `application_id:${reborn.id}`, said(x));

    // The bucket deleted by hand: made again, with a key the clock is handed.
    w.s3.buckets.get(bucket).clear();
    w.s3.buckets.delete(bucket);
    w.s3.policies.delete(bucket);
    w.s3.projectOf.delete(bucket);
    x = await attempt(() => pgModule.backupAccess(w.database));
    if (x.r?.values?.secretKey) KEYS.push(x.r.values.secretKey);
    check("un bucket supprime a la main est refait, avec sa politique, et une cle est remise (l'ancienne reste jusqu'a ce que la neuve soit en place)", x.r?.existing === false && x.r.previousKeys === 1 && typeof x.r.values?.secretKey === "string" && w.s3.buckets.has(bucket) && w.s3.projectOf.get(bucket) === w.scope.id && JSON.parse(w.s3.policies.get(bucket) ?? "{}").Statement?.length === 2, said(x));
    await pgModule.removeBackupAccess(w.database, { oldKeysOnly: true });

    // The facade: what a skill reads, and never a secret.
    const t = await w.cli(["backup-target", PROJECT]);
    check("la facade dit la cible telle que le module la donne, la place, l'etat de la cle et ce que le fournisseur garde, sans rien fabriquer", t.code === 0 && t.out.issued === true && JSON.stringify(t.out.target) === JSON.stringify({ databaseId: w.database.id, region: REGION, bucket }) && t.out.place?.exists === true && t.out.existing === true && t.out.previousKeys === 1 && Array.isArray(t.out.providerBackups) && t.out.values === undefined && t.out.takeBack === undefined, JSON.stringify(t.out));
    w.sql.addBackup(w.database.id, { daysAgo: 1 });
    const t2 = await w.cli(["backup-target", PROJECT]);
    check("... ce que le fournisseur garde lui-meme : la date et l'etat de ses sauvegardes, jamais un lien", t2.out.providerBackups?.length === 1 && t2.out.providerBackups[0].status === "ready" && !JSON.stringify(t2.out).includes("download"), JSON.stringify(t2.out.providerBackups));
    check("... aucune valeur de cle dans ce que dit la facade", KEYS.every((k) => !JSON.stringify([t.out, t2.out]).includes(k)));
  } finally {
    await w.close();
  }
}

// ── 3. End to end: the job, with the key the module made ────────────────────
console.log("\n── De bout en bout : le job, avec la cle et la cible que le module donne ──");
{
  const w = await world();
  try {
    const access = await pgModule.backupAccess(w.database);
    KEYS.push(access.values.secretKey);
    const declaration = pgModule.backupJob();
    const job = await import(pathToFileURL(join(MODULE_DIR, declaration.entry)).href);
    const now = new Date();
    const bytes = Buffer.from("l'export d'une base, copie par le job avec la cle du module");
    w.sql.addBackup(w.database.id, { at: new Date(now.getTime() - 3_600_000).toISOString(), bytes });
    // The secrets as a clock hands them: under the names the job declares, from the fields it names.
    const secrets = Object.fromEntries(Object.entries(declaration.secrets).map(([name, s]) => [name, access.values[s.from]]));
    const target = { name: PROJECT, task: "db-backup", ...access.target };
    const lines = [];
    const fetchJob = async (url, init = {}) => (w.sql.exports.has(String(url)) ? new Response(w.sql.exports.get(String(url)), { status: 200, headers: { "content-length": String(w.sql.exports.get(String(url)).length) } }) : w.fetchImpl(url, init));
    const run = await attempt(() => job.snapshot.run(target, { secrets, fetch: fetchJob, now, log: (m) => lines.push(m), warn: (m) => lines.push(m) }, { partBytes: 16, pollMs: 0 }));
    const stored = [...w.s3.buckets.get(access.place.bucket).entries()];
    check("le job copie l'export dans le bucket que le module a prepare, avec la cle que le module a faite, sous la cible que le module a dite", !run.e && stored.length === 1 && /^bk-vitrine-a-\d{4}-\d{2}-\d{2}\.sql\.gz$/.test(stored[0][0]) && Buffer.compare(stored[0][1], bytes) === 0, `${run.e?.message} ${stored.map((s) => s[0])}`);
    check("... chaque champ que la cible declare est donne par le module", declaration.targetShape.filter((f) => f !== "name").every((f) => typeof access.target[f] === "string" && access.target[f]));
    check("... et le journal du job ne dit rien de la cle", !lines.some((l) => KEYS.some((k) => l.includes(k))));
    // With the key removed, the same job is refused.
    await pgModule.removeBackupAccess(w.database);
    w.sql.addBackup(w.database.id, { at: new Date(now.getTime() + 86_400_000).toISOString(), bytes });
    const after = await attempt(() => job.snapshot.run(target, { secrets, fetch: fetchJob, now: new Date(now.getTime() + 2 * 86_400_000), log: () => {}, warn: () => {} }, { partBytes: 16, pollMs: 0 }));
    check("la cle retiree, le meme job est refuse, et la copie deja faite reste", after.e instanceof Error && w.s3.buckets.get(access.place.bucket).size === 1, after.e?.message);
  } finally {
    await w.close();
  }
}

// ── 4. Taking back, and what goes wrong ─────────────────────────────────────
console.log("\n── Reprendre ce qui a ete fait, et ce qui se passe mal ──");
{
  let w = await world();
  try {
    const bucket = bucketOf(w);
    const access = await pgModule.backupAccess(w.database);
    KEYS.push(access.values.secretKey);
    await access.takeBack();
    check("reprendre un premier appel defait tout ce qu'il a fait : la cle, le porteur, ses droits, le bucket vide", !w.bearerNamed(`hypervibe-${PROJECT}-backup`) && !w.policyNamed(`hypervibe-${PROJECT}-backup`) && !w.s3.buckets.has(bucket) && ![...w.account.keys.values()].some((k) => k.access_key === access.values.accessKey));
    const first = await pgModule.backupAccess(w.database);
    KEYS.push(first.values.secretKey);
    w.s3.buckets.get(bucket).set("bk-vitrine-a-2026-09-01.sql.gz", Buffer.from("une copie"));
    const second = await pgModule.backupAccess(w.database, { rotate: true });
    KEYS.push(second.values.secretKey);
    await second.takeBack();
    const bearer = w.bearerNamed(`hypervibe-${PROJECT}-backup`);
    check("reprendre un renouvellement ne retire que la cle neuve : l'ancienne, le porteur, le bucket et ses copies restent", Boolean(bearer) && JSON.stringify(w.keysOf(bearer).map((k) => k.access_key)) === JSON.stringify([first.values.accessKey]) && w.s3.buckets.get(bucket)?.size === 1);
  } finally {
    await w.close();
  }

  // The key cannot be made: everything this call made goes back.
  w = await world();
  try {
    w.account.failOn = "POST /iam/v1alpha1/api-keys#1";
    const x = await attempt(() => pgModule.backupAccess(w.database));
    check("la cle ne peut pas etre faite : une erreur, et rien ne reste de ce que l'appel avait commence (porteur, droits, bucket)", x.e instanceof Error && !w.bearerNamed(`hypervibe-${PROJECT}-backup`) && !w.policyNamed(`hypervibe-${PROJECT}-backup`) && !w.s3.buckets.has(bucketOf(w)), said(x));
  } finally {
    await w.close();
  }

  // The bucket's name is held by someone else. The name depends on the scope, made with the
  // world: the storage is started again, with that very name held by another customer.
  w = await world();
  try {
    await w.s3.close();
    const other = await startFakeS3({ accessKeyId: w.account.callerKey.accessKeyId, secretAccessKey: w.account.callerKey.secretAccessKey, region: REGION, allowList: { principal: w.account.callerKey.principal }, virtualHost: S3_HOST, taken: [bucketOf(w)] });
    try {
      const send = viaHost(other.port);
      const fetchImpl = async (url, init = {}) => (new URL(String(url)).host.endsWith(S3_HOST) ? send(String(url), init) : w.sql.fetch(url, init));
      pgModule.configure({ credential: () => w.key, options: { preset: "scaleway" }, fetchImpl });
      const x = await attempt(() => pgModule.backupAccess(w.database));
      check("un nom de bucket deja pris par un autre client du fournisseur : une erreur qui le dit, et rien ne reste (ni porteur, ni droits, ni cle)", /held by someone else/.test(x.e?.message ?? "") && !w.bearerNamed(`hypervibe-${PROJECT}-backup`) && !w.policyNamed(`hypervibe-${PROJECT}-backup`) && !other.buckets.has(bucketOf(w)), said(x));
    } finally {
      await other.close();
    }
  } finally {
    rmSync(w.dir, { recursive: true, force: true });
  }

  // The account's key has no right on the storage at all (read on a real account on 02/10/2026:
  // the bucket's check and the list of the scope's buckets are both answered 403 AccessDenied).
  w = await world({ storageRights: () => () => ({ sets: [], projects: [] }) });
  try {
    const x = await attempt(() => pgModule.backupAccess(w.database));
    check("une cle du compte sans aucun droit sur le stockage : dit pour ce que c'est, jamais comme la politique d'un bucket a reparer (il n'existe meme pas), avec la section de la fiche qui dit quels droits donner, et rien n'est fait", x.e?.code === EXIT.NOT_CONFIGURED && x.e.reason === "refused" && /no right on the storage/.test(x.e.message) && !/keeps the account's own key out/.test(x.e.message) && /#backup-rights$/.test(x.e.procedure ?? "") && !w.bearerNamed(`hypervibe-${PROJECT}-backup`) && !w.policyNamed(`hypervibe-${PROJECT}-backup`) && !w.s3.buckets.has(bucketOf(w)), said(x));
    const t = await w.cli(["backup-target", PROJECT]);
    check("... et la facade le dit de meme a une skill : non configure (7), la meme section, sans rien fabriquer", t.code === EXIT.NOT_CONFIGURED && /#backup-rights$/.test(t.out.procedure ?? "") && /no right on the storage/.test(t.out.error ?? ""), JSON.stringify(t.out));
    // The second read fails for another reason than a refusal (the storage is down): nothing is
    // concluded about the key's rights.
    const down = async (url, init = {}) => {
      const u = new URL(String(url));
      return u.host === S3_HOST && (init.method ?? "GET") === "GET" ? new Response("<Error><Code>InternalError</Code><Message>down</Message></Error>", { status: 500 }) : w.fetchImpl(url, init);
    };
    pgModule.configure({ credential: () => w.key, options: { preset: "scaleway" }, fetchImpl: down });
    const y = await attempt(() => pgModule.backupAccess(w.database));
    check("... la liste des buckets en panne (500), et non refusee : rien n'est conclu sur les droits de la cle, l'erreur dit seulement que le bucket n'a pas pu etre cherche", y.e?.code === EXIT.ERROR && /could not be looked for \(500 InternalError\)/.test(y.e.message) && !/no right on the storage/.test(y.e.message) && !w.bearerNamed(`hypervibe-${PROJECT}-backup`), said(y));
  } finally {
    await w.close();
  }

  // The same key with the two permission sets the sheet names, in every Project: enough for
  // everything the module does on the storage with the account's key.
  w = await world({ storageRights: (account) => () => ({ sets: STORAGE_SETS, projects: [...account.projects.values()].map((p) => p.id) }) });
  try {
    const bucket = bucketOf(w);
    const x = await attempt(() => pgModule.backupAccess(w.database));
    if (x.r?.values?.secretKey) KEYS.push(x.r.values.secretKey);
    check("avec les deux jeux de droits que dit la fiche, dans tous les projets : le bucket est fait dans le perimetre du projet, sa politique ecrite, la cle remise", x.r?.existing === false && typeof x.r.values?.secretKey === "string" && w.s3.projectOf.get(bucket) === w.scope.id && JSON.parse(w.s3.policies.get(bucket) ?? "{}").Statement?.length === 2, said(x));
    const y = await attempt(() => x.r.takeBack());
    check("... et reprendre ce qui vient d'etre fait passe aussi avec ces seuls droits : la cle, le porteur, le bucket vide", !y.e && !w.bearerNamed(`hypervibe-${PROJECT}-backup`) && !w.s3.buckets.has(bucket), said(y));
  } finally {
    await w.close();
  }

  // A bucket of that name outside the project's scope, which refuses the key: the name is held
  // elsewhere (bucket names are shared by all the provider's customers).
  w = await world();
  try {
    const bucket = bucketOf(w);
    w.s3.buckets.set(bucket, new Map());
    w.s3.projectOf.set(bucket, "le-projet-d-un-autre");
    w.s3.policies.set(bucket, JSON.stringify({ Version: "2023-04-17", Statement: [{ Sid: "Autre", Effect: "Allow", Principal: { SCW: "application_id:quelqu-un-d-autre" }, Action: ["s3:*"], Resource: [bucket, `${bucket}/*`] }] }));
    const x = await attempt(() => pgModule.backupAccess(w.database));
    check("un bucket de ce nom hors du perimetre du projet, qui refuse la cle : le nom est tenu ailleurs, dit tel (pas une politique a reparer, pas un manque de droits), et rien n'est fait", /held by someone else/.test(x.e?.message ?? "") && !/keeps the account's own key out|no right on the storage/.test(x.e?.message ?? "") && !w.bearerNamed(`hypervibe-${PROJECT}-backup`) && w.s3.projectOf.get(bucket) === "le-projet-d-un-autre", said(x));
  } finally {
    await w.close();
  }

  // The bucket's check fails for another reason than a refusal (the storage is down): said as
  // that, and no second read concludes anything.
  w = await world();
  try {
    const bucket = bucketOf(w);
    const down = async (url, init = {}) => (new URL(String(url)).host === `${bucket}.${S3_HOST}` && init.method === "HEAD" ? new Response(null, { status: 500 }) : w.fetchImpl(url, init));
    pgModule.configure({ credential: () => w.key, options: { preset: "scaleway" }, fetchImpl: down });
    const x = await attempt(() => pgModule.backupAccess(w.database));
    check("le stockage en panne quand le bucket est cherche (500) : dit tel, sans rien conclure d'une seconde lecture, et rien n'est fait", x.e?.code === EXIT.ERROR && /could not be looked for \(500\)/.test(x.e.message) && !/held by someone else|keeps the account's own key out|no right on the storage/.test(x.e.message) && !w.bearerNamed(`hypervibe-${PROJECT}-backup`) && !w.s3.buckets.has(bucket), said(x));
  } finally {
    await w.close();
  }

  // The account's key borne by a person: nothing is made, and the sheet says how the key is made.
  w = await world({ caller: { user: true } });
  try {
    const x = await attempt(() => pgModule.backupAccess(w.database));
    check("une cle du compte portee par une personne, pas par une application : refusee avec la fiche qui dit comment la faire, et rien n'est fait (un bucket qui nommerait un porteur inexistant fermerait sa porte au harnais)", x.e?.code === EXIT.NOT_CONFIGURED && /#scaleway$/.test(x.e?.procedure ?? "") && !w.bearerNamed(`hypervibe-${PROJECT}-backup`) && !w.s3.buckets.has(bucketOf(w)), said(x));
  } finally {
    await w.close();
  }

  // A bearer that would be the account's own: never touched.
  w = await world({ caller: { name: `hypervibe-${PROJECT}-backup` } });
  try {
    const keys = w.account.keys.size;
    let x = await attempt(() => pgModule.backupAccess(w.database));
    check("un porteur de ce nom qui serait celui de la cle du compte n'est jamais touche : refuse, aucune cle faite, aucun bucket", /bearer of the account's own key/.test(x.e?.message ?? "") && w.account.keys.size === keys && !w.s3.buckets.has(bucketOf(w)), said(x));
    x = await attempt(() => pgModule.removeBackupAccess(w.database));
    check("... et rien de lui n'est retire : la cle du compte est toujours la", /bearer of the account's own key/.test(x.e?.message ?? "") && w.account.keys.size === keys && w.account.keys.has(w.key.accessKeyId), said(x));
  } finally {
    await w.close();
  }

  // A database whose region the provider did not say.
  w = await world();
  try {
    const x = await attempt(() => pgModule.backupAccess({ ...w.database, residency: null }, { inspect: true }));
    check("une base dont la region n'est pas connue : rien n'est suppose (regle 1), rien n'est fait", /is not known/.test(x.e?.message ?? "") && !w.bearerNamed(`hypervibe-${PROJECT}-backup`), said(x));
    // The account's key may not make keys.
  } finally {
    await w.close();
  }
  w = await world();
  try {
    w.account.callerRights = ["projects"];
    const x = await attempt(() => pgModule.backupAccess(w.database));
    check("une cle du compte qui ne peut pas faire de cle : refusee, dit pour ce que c'est, rien de fait", x.e?.permission === true && !w.s3.buckets.has(bucketOf(w)), said(x));
  } finally {
    await w.close();
  }
}

// ── 5. Removing, and destroying the database ────────────────────────────────
console.log("\n── Retirer la cle, detruire la base : les copies restent ──");
{
  const w = await world();
  try {
    const bucket = bucketOf(w);
    const access = await pgModule.backupAccess(w.database);
    KEYS.push(access.values.secretKey);
    w.s3.buckets.get(bucket).set("bk-vitrine-a-2026-09-01.sql.gz", Buffer.from("une copie"));
    let r = await w.cli(["remove-backup-access", PROJECT]);
    check("retirer la cle demande le nom du projet repete", r.code === EXIT.ERROR && Boolean(w.bearerNamed(`hypervibe-${PROJECT}-backup`)), JSON.stringify(r.out));
    r = await w.cli(["remove-backup-access", PROJECT, "--confirm", PROJECT]);
    const left = JSON.parse(w.s3.policies.get(bucket)).Statement;
    check("retirer la cle : ses cles, son porteur et ses droits partent ; le bucket et ses copies RESTENT, et sa politique ne nomme plus que le porteur de la cle du compte", r.code === 0 && r.out.removed.includes(`hypervibe-${PROJECT}-backup`) && r.out.kept.includes(bucket) && !w.bearerNamed(`hypervibe-${PROJECT}-backup`) && !w.policyNamed(`hypervibe-${PROJECT}-backup`) && w.s3.buckets.get(bucket)?.size === 1 && left.length === 1 && left[0].Sid === "HypervibeManage", JSON.stringify(r.out));
    r = await w.cli(["remove-backup-access", PROJECT, "--confirm", PROJECT]);
    check("une seconde fois : rien a retirer, dit tel, sans erreur", r.code === 0 && r.out.removed.length === 0, JSON.stringify(r.out));

    // The key is that of THE database a job names by its identifier, whatever the project is called.
    const byId = await facade.backupAccessOf(w.db, "un-autre-nom", { id: w.database.id });
    KEYS.push(byId.values.secretKey);
    check("par l'identifiant de la base (un job la nomme ainsi) : la cle est faite pour CETTE base, que le projet porte son nom ou non", typeof byId.values?.secretKey === "string" && byId.target.databaseId === w.database.id && Boolean(w.bearerNamed(`hypervibe-${PROJECT}-backup`)));
    const seenById = await w.cli(["backup-target", "un-autre-nom", "--id", w.database.id]);
    check("... la facade dit sa cible et sa cle en place par ce meme identifiant", seenById.code === 0 && seenById.out.existing === true && seenById.out.target?.databaseId === w.database.id && seenById.out.target.bucket === bucket, JSON.stringify(seenById.out));
    const goneById = await facade.removeBackupAccessOf(w.db, "un-autre-nom", { id: w.database.id });
    check("... et la cle se retire de meme", goneById.removed.includes(`hypervibe-${PROJECT}-backup`) && !w.bearerNamed(`hypervibe-${PROJECT}-backup`));
    const lost = await attempt(() => facade.backupAccessOf(w.db, PROJECT, { id: "00000000-0000-4000-8000-000000000000" }));
    check("... un identifiant que le fournisseur ne montre pas : absent (4), aucune cle n'est faite pour la base qui porte seulement le nom du projet", lost.e?.code === EXIT.NOT_FOUND && !w.bearerNamed(`hypervibe-${PROJECT}-backup`), said(lost));

    // Destroying the database takes the backup's key with it, never the copies.
    const again = await pgModule.backupAccess(w.database);
    KEYS.push(again.values.secretKey);
    const d = await w.cli(["destroy", PROJECT, "--confirm", PROJECT, "--backed-up", "yes"]);
    check("detruire la base retire la cle de sa sauvegarde (plus rien a sauvegarder), et dit que les copies deja faites restent dans leur bucket", d.code === 0 && d.out.destroyed === true && d.out.backups?.bucket === bucket && d.out.backups.kept === true && !w.bearerNamed(`hypervibe-${PROJECT}-backup`) && w.s3.buckets.get(bucket)?.size === 1, JSON.stringify(d.out));
    check("... sans rien laisser derriere elle de ce qu'elle devait retirer", Array.isArray(d.out.left) && d.out.left.length === 0, JSON.stringify(d.out.left));

    // The database is gone. What was made for its backup and is still at the provider (a bearer
    // left behind by a database deleted by hand, in the console) is found by the project's name.
    const orphan = await w.account.fetch("https://api.scaleway.com/iam/v1alpha1/applications", { method: "POST", headers: { "X-Auth-Token": w.key.secretKey }, body: JSON.stringify({ name: `hypervibe-${PROJECT}-backup`, organization_id: w.account.organizationId }) }).then((x) => x.json());
    const swept = await attempt(() => facade.removeBackupAccessOf(w.db, PROJECT, { id: w.database.id }));
    check("la base n'est plus la : ce qui portait le nom de sa sauvegarde est retire quand meme, sans erreur, et le bucket des copies n'est pas touche", Boolean(orphan.id) && swept.r?.removed.includes(`hypervibe-${PROJECT}-backup`) && !w.bearerNamed(`hypervibe-${PROJECT}-backup`) && w.s3.buckets.get(bucket)?.size === 1, said(swept));
    r = await w.cli(["remove-backup-access", PROJECT, "--confirm", PROJECT]);
    check("... et une seconde fois, par la ligne de commande : rien a retirer, dit tel, jamais « base introuvable »", r.code === 0 && r.out.removed.length === 0, JSON.stringify(r.out));
  } finally {
    await w.close();
  }
}

// ── 6. Copies left by a backup switched off long ago ────────────────────────
console.log("\n── Des copies laissees par une sauvegarde arretee depuis longtemps ──");
{
  const w = await world();
  try {
    const bucket = bucketOf(w);
    const access = await pgModule.backupAccess(w.database);
    KEYS.push(access.values.secretKey);
    w.s3.buckets.get(bucket).set("bk-vitrine-a-2026-06-01.pg_dump", Buffer.from("une copie ancienne"));
    await pgModule.removeBackupAccess(w.database);
    const d = await w.cli(["destroy", PROJECT, "--confirm", PROJECT, "--backed-up", "refused"]);
    check("detruire une base dont la sauvegarde a ete arretee avant (plus aucune cle a retirer) : le bucket de ses copies est NOMME quand meme, et il reste", d.code === 0 && d.out.destroyed === true && d.out.backups?.bucket === bucket && d.out.backups.kept === true && w.s3.buckets.get(bucket)?.size === 1, JSON.stringify(d.out));
  } finally {
    await w.close();
  }
  // The storage rights taken back from the account's key after the copies were made: the bucket
  // can no longer be looked for, and that is never taken for "no bucket".
  const rights = { on: true };
  const blind = await world({ storageRights: (account) => () => (rights.on ? { sets: STORAGE_SETS, projects: [...account.projects.values()].map((p) => p.id) } : { sets: [], projects: [] }) });
  try {
    const bucket = bucketOf(blind);
    const access = await pgModule.backupAccess(blind.database);
    KEYS.push(access.values.secretKey);
    blind.s3.buckets.get(bucket).set("bk-vitrine-a-2026-06-01.pg_dump", Buffer.from("une copie"));
    rights.on = false;
    const d = await blind.cli(["destroy", PROJECT, "--confirm", PROJECT, "--backed-up", "refused"]);
    check("detruire une base quand la cle du compte ne peut plus regarder le stockage : le bucket des copies n'est pas dit absent, il est NOMME parmi ce qui reste, avec la raison, et ses copies sont toujours la", d.code === 0 && d.out.destroyed === true && d.out.backups === undefined && d.out.left.some((l) => l.includes(bucket) && /could not be looked for: 403/.test(l)) && blind.s3.buckets.get(bucket)?.size === 1, JSON.stringify(d.out));
  } finally {
    await blind.close();
  }
  const bare = await world();
  try {
    const d = await bare.cli(["destroy", PROJECT, "--confirm", PROJECT, "--backed-up", "refused"]);
    check("... et une base qui n'a jamais ete sauvegardee par l'horloge ne s'en voit attribuer aucun", d.code === 0 && d.out.destroyed === true && d.out.backups === undefined, JSON.stringify(d.out));
  } finally {
    await bare.close();
  }
}

// ── 7. With its backups (amendment of 21/11/2026, /delete-project) ──────────
// A real deletion on the European stack left the backups' bucket, and with it the project's
// Project, which the provider deletes only empty. Asked with `withBackups`, the copies go, then
// the scope once nothing is left in it; anything still there is said, never waited for in vain.
console.log("\n── Avec ses sauvegardes : le bucket des copies, puis le Project du projet une fois vide ──");
{
  const quick = (w) => pgModule.configure({ credential: () => w.key, options: { preset: "scaleway", pollSeconds: 0 }, fetchImpl: w.fetchImpl });
  const w = await world();
  try {
    const bucket = bucketOf(w);
    const access = await pgModule.backupAccess(w.database);
    KEYS.push(access.values.secretKey);
    w.s3.buckets.get(bucket).set("bk-vitrine-a-2026-11-01.pg_dump", Buffer.from("une copie"));
    w.s3.buckets.get(bucket).set("bk-vitrine-a-2026-11-15.pg_dump", Buffer.from("une autre copie"));
    quick(w);
    const seen = await pgModule.listBackups(w.database);
    check("l'inventaire lit ou sont les copies et combien il y en a, avant que la personne decide", seen.place?.bucket === bucket && seen.copies.length === 2, JSON.stringify(seen));
    const d = await attempt(() => pgModule.destroyDatabase(w.database, { confirm: PROJECT, backedUp: "refused", withBackups: true }));
    check("avec ses sauvegardes : les copies sont supprimees, puis leur bucket, et la reponse le dit avec leur nombre", d.r?.destroyed === true && d.r.backups?.bucket === bucket && d.r.backups.destroyed === true && d.r.backups.objectsDeleted === 2 && !w.s3.buckets.has(bucket), said(d));
    check("... puis le Project du projet, vide : supprime, et nomme dans la reponse", d.r?.scopeRemoved === `hypervibe-${PROJECT}` && ![...w.account.projects.values()].some((p) => p.name === `hypervibe-${PROJECT}`) && d.r.left.length === 0, said(d));
    check("... la cle de la sauvegarde part toujours avec la base", !w.bearerNamed(`hypervibe-${PROJECT}-backup`));
  } finally {
    await w.close();
  }

  // A bucket of the files that resisted is still in the Project: said at once, nothing waited for.
  const full = await world();
  try {
    const bucket = bucketOf(full);
    const access = await pgModule.backupAccess(full.database);
    KEYS.push(access.values.secretKey);
    full.s3.buckets.get(bucket).set("bk-vitrine-a-2026-11-01.pg_dump", Buffer.from("une copie"));
    full.s3.buckets.set("vitrine-assets", new Map([["photo.jpg", Buffer.from("x")]]));
    full.s3.projectOf.set("vitrine-assets", full.scope.id);
    quick(full);
    const d = await attempt(() => pgModule.destroyDatabase(full.database, { confirm: PROJECT, backedUp: "refused", withBackups: true }));
    check("un bucket des fichiers reste dans le Project : les copies partent, le Project RESTE, et ce qui le retient est nomme dans left", d.r?.backups?.destroyed === true && !full.s3.buckets.has(bucket) && full.s3.buckets.has("vitrine-assets") && d.r.scopeRemoved === undefined && [...full.account.projects.values()].some((p) => p.name === `hypervibe-${PROJECT}`) && d.r.left.some((l) => l.includes(`hypervibe-${PROJECT}`) && l.includes("vitrine-assets")), said(d));
  } finally {
    await full.close();
  }

  // Something that is not a bucket still holds the Project (a namespace that does not leave): the
  // wait is bounded, and the Project is said among what is left, with the console's gesture.
  const held = await world();
  try {
    quick(held);
    held.account.holds = () => true;
    const d = await attempt(() => pgModule.destroyDatabase(held.database, { confirm: PROJECT, backedUp: "refused", withBackups: true }));
    check("le Project retenu par autre chose qu'un bucket : attendu un temps borne, puis dit dans left, jamais tu", d.r?.destroyed === true && d.r.scopeRemoved === undefined && d.r.left.some((l) => l.includes(`hypervibe-${PROJECT}`) && /still held something/.test(l) && /Delete Project/.test(l)) && [...held.account.projects.values()].some((p) => p.name === `hypervibe-${PROJECT}`), said(d));
  } finally {
    await held.close();
  }

  // Without the option, nothing changes: the copies and the Project stay, as before.
  const plain = await world();
  try {
    const bucket = bucketOf(plain);
    const access = await pgModule.backupAccess(plain.database);
    KEYS.push(access.values.secretKey);
    plain.s3.buckets.get(bucket).set("bk-vitrine-a-2026-11-01.pg_dump", Buffer.from("une copie"));
    quick(plain);
    const d = await attempt(() => pgModule.destroyDatabase(plain.database, { confirm: PROJECT, backedUp: "refused" }));
    check("sans l'option : les copies restent dans leur bucket, et le Project aussi (rien ne change pour les autres appelants)", d.r?.backups?.kept === true && plain.s3.buckets.get(bucket)?.size === 1 && d.r.scopeRemoved === undefined && [...plain.account.projects.values()].some((p) => p.name === `hypervibe-${PROJECT}`), said(d));
  } finally {
    await plain.close();
  }
}

{
  const leaked = KEYS.filter((k) => SAID.some((s) => s.includes(k)));
  check("aucune reponse de la ligne de commande de la facade ne porte une cle : ni celle du compte, ni celles faites pour les sauvegardes", KEYS.length >= 6 && SAID.length >= 8 && leaked.length === 0, `${KEYS.length} cles, ${SAID.length} reponses, ${leaked.length} fuites`);
}
console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.error(`${failures} ECHEC(S)`);
  process.exitCode = 1;
}
