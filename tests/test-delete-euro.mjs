#!/usr/bin/env node
// test-delete-euro.mjs - /delete-project on the European stack (18/12/2026): a project at Scaleway
// (its site, a Postgres database with a weekly export, its sending domain at Scaleway Transactional
// Email), without a forge. An inventory, then an execution in the order execute-deletions.mjs
// follows, with the real modules of the database and of the sender against Scaleway's fakes.
//
// What a real deletion on that stack did wrong, and must not do again:
//   - the export's read-only key (`hypervibe-<project>-export`) outlived the database;
//   - the sending domain stayed in the project's Project with no way to revoke it, so the Project
//     could never leave (`holdsOther`);
//   - with an export, the database's module wrote "delete the Project in the console" because the
//     exports' bucket was still there, then the end of the run removed that very Project;
//   - nothing of a repository may be asked or said for a project that has no forge.
//
// No network, no vault, no account: the account, Serverless SQL and Transactional Email live in
// memory, the storage on the loopback (fixtures).
//
//   node tests/test-delete-euro.mjs

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = join(ROOT, "scripts");
const load = (...p) => import(pathToFileURL(join(ROOT, ...p)).href);
const dbFacade = await load("scripts", "db", "db.mjs");
const pgModule = await load("scripts", "db", "providers", "postgres", "index.mjs");
const email = await load("scripts", "email", "email.mjs");
const temModule = await load("scripts", "email", "providers", "scaleway-tem", "index.mjs");
const zone = await load("scripts", "delete-project", "_zone.mjs");
const dbSide = await load("scripts", "delete-project", "_db.mjs");
const { withoutForge } = await load("scripts", "delete-project", "_repository.mjs");
const { fakeScalewayAccount } = await load("tests", "fixtures", "fake-scaleway-account.mjs");
const { fakeScalewaySql } = await load("tests", "fixtures", "fake-scaleway-sql.mjs");
const { fakeScalewayTem } = await load("tests", "fixtures", "fake-scaleway-tem.mjs");
const { startFakeS3 } = await load("tests", "fixtures", "fake-s3.mjs");
const { viaHost } = await load("tests", "fixtures", "s3-via-host.mjs");

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 500)})`}`);
}

const REGION = "fr-par";
const S3_HOST = `s3.${REGION}.scw.cloud`;
const PROJECT = "vitrine";
const SCOPE = `hypervibe-${PROJECT}`;
const WORK = mkdtempSync(join(tmpdir(), "hv-delete-euro-"));
process.env.HYPERVIBE_STACK_HOME = join(WORK, "home");

/** A project's folder, its manifest at its root, no git remote. */
function folder(name, resources = []) {
  const dir = join(WORK, `${name}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(join(dir, ".hypervibe"), { recursive: true });
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name })}\n`);
  writeFileSync(join(dir, ".hypervibe", "resources.json"), `${JSON.stringify({ version: 1, project: name, resources }, null, 2)}\n`);
  return dir;
}
const manifestOf = (dir) => JSON.parse(readFileSync(join(dir, ".hypervibe", "resources.json"), "utf8")).resources;

/** Scaleway in memory for one project: the account, its databases, its sending domains, its
 *  storage on the loopback. A Project holds what is still in it (a bucket, a domain not revoked):
 *  the account refuses to delete it then, as Scaleway does. */
async function world() {
  const account = fakeScalewayAccount({ passthrough: async () => new Response("no network in a recette", { status: 599 }) });
  const callerApp = [...account.applications.values()][0];
  account.policies.set("p-tem", { id: "p-tem", name: "hypervibe-ressources", organization_id: account.organizationId, application_id: callerApp.id, rules: [{ permission_set_names: ["TransactionalEmailFullAccess", "IAMManager", "ProjectManager"], organization_id: account.organizationId }] });
  const sql = fakeScalewaySql({ account });
  sql.readyAfter = 1;
  const tem = fakeScalewayTem({ account });
  const s3 = await startFakeS3({ accessKeyId: account.callerKey.accessKeyId, secretAccessKey: account.callerKey.secretAccessKey, region: REGION, allowList: { principal: account.callerKey.principal }, virtualHost: S3_HOST, minPartBytes: 8 });
  account.onKey = (k) => s3.addKey(k);
  const holds = (projectId) => [...s3.projectOf.values()].includes(projectId) || [...tem.domains.values()].some((d) => d.project_id === projectId && d.status !== "revoked");
  account.holds = holds;
  const send = viaHost(s3.port);
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    if (u.host === S3_HOST || u.host.endsWith(`.${S3_HOST}`)) return send(String(url), init);
    if (u.pathname.startsWith("/transactional-email/")) return tem.fetch(url, init);
    return sql.fetch(url, init);
  };
  const key = { accessKeyId: account.callerKey.accessKeyId, secretKey: account.callerKey.secretAccessKey };
  const dir = folder(PROJECT);
  const db = await dbFacade.openDb({ projectDir: dir, module: pgModule, options: { preset: "scaleway", pollSeconds: 0 }, credential: () => key, fetchImpl });
  const made = await dbFacade.create(db, PROJECT, { residency: REGION, record: false });
  const scope = [...account.projects.values()].find((p) => p.name === SCOPE);
  // The weekly export: its read-only key at the account, its bucket in the project's Project.
  await pgModule.exportAccess(made.database);
  s3.buckets.set(`${PROJECT}-exports`, new Map([["export-2026-12-14.sql.gz", Buffer.from("une copie")]]));
  s3.projectOf.set(`${PROJECT}-exports`, scope.id);
  // The sending domain, added through the email facade (it records it in the manifest), in the
  // project's own Project; and a domain of another project's, recorded here as well.
  const openTem = ({ projectDir }) => email.openEmail({ module: temModule, credential: () => key, fetchImpl, projectDir, env: {} });
  await email.addDomain(await openTem({ projectDir: dir }), "vitrine.fr");
  const other = folder("autre");
  await email.addDomain(await openTem({ projectDir: other }), "commun.fr");
  const entries = manifestOf(dir);
  writeFileSync(join(dir, ".hypervibe", "resources.json"), `${JSON.stringify({ version: 1, project: PROJECT, resources: [...entries, { kind: "email-domain", name: "commun.fr", fields: { provider: "scaleway-tem" }, provider: "scaleway-tem" }] }, null, 2)}\n`);
  // The sender's module is configured for this folder again (the other project's addDomain moved it).
  await openTem({ projectDir: dir });
  const bearer = (name) => [...account.applications.values()].find((a) => a.name === name) ?? null;
  const domainState = (name) => [...tem.domains.values()].find((d) => d.name === name)?.status ?? null;
  const close = async () => {
    await s3.close();
  };
  return { account, holds, sql, tem, s3, db, database: made.database, scope, dir, key, fetchImpl, openTem, bearer, domainState, close };
}

/** The inventory's sections this recette reads, built as discover-resources.mjs builds them. */
async function inventoryOf(w) {
  const resources = manifestOf(w.dir);
  const emailSection = await zone.emailSection({ projectDir: w.dir, resources, read: (o) => email.inventory({ ...o, open: ({ projectDir }) => w.openTem({ projectDir }) }) });
  return {
    project: PROJECT,
    localDir: { exists: true, path: w.dir },
    host: { found: true, provider: "scaleway", projects: [{ id: "ns-1", name: PROJECT, scope: SCOPE, via: "manifest", declared: true }] },
    db: { found: true, provider: "postgres", projects: [{ id: w.database.id, name: PROJECT, region: REGION }] },
    storage: { found: false, buckets: [], exports: [{ name: `${PROJECT}-exports`, residency: REGION, objectCount: 1 }] },
    email: emailSection,
    repository: withoutForge({ selfBuilds: true, declared: resources, remotes: [] }),
  };
}

/** The execution, in the order of execute-deletions.mjs: the site (its result as Scaleway's host
 *  module gives it, the project's Project in `remains`), the named sending domains with the
 *  parallel batch, the database, the exports' bucket, then the project's Project, then the
 *  database's line settled. `removeEmptyScope` stands in for the host's: it asks the account, which
 *  refuses a Project that holds something. */
async function execute(w, inventory, { emailDomains = [] } = {}) {
  const report = { project: PROJECT, deleted: {}, failed: {}, skipped: {} };
  const record = (cat, r) => {
    if (r.status === "deleted" || r.status === "partial") report.deleted[cat] = r;
    else if (r.status === "failed") report.failed[cat] = r;
    else report.skipped[cat] = r;
  };
  record("host", { status: "deleted", results: [{ id: "ns-1", name: PROJECT, space: SCOPE, status: "deleted", verified: true, remains: [{ what: `the Scaleway Project "${SCOPE}"`, why: "the envelope the site lived in at the account", cost: "nothing", remove: "Scaleway's console, Delete Project", scope: SCOPE }] }] });
  record("email-domains", await zone.revokeNamedDomains(inventory.email, emailDomains, { projectDir: w.dir, open: ({ projectDir }) => w.openTem({ projectDir }) }));
  pgModule.configure({ credential: () => w.key, options: { preset: "scaleway", pollSeconds: 0 }, fetchImpl: w.fetchImpl });
  const results = [];
  for (const p of inventory.db.projects) {
    const r = await pgModule.destroyDatabase(dbSide.toDestroy(p), { confirm: p.name, backedUp: "refused", ...dbSide.DESTROY_OPTIONS });
    results.push(dbSide.destroyedEntry(p, r));
  }
  record("db", { status: "deleted", results });
  dbSide.settleRemains(report);
  const gone = async (bucket) => {
    const objects = w.s3.buckets.get(bucket.name);
    const n = objects?.size ?? 0;
    w.s3.buckets.delete(bucket.name);
    w.s3.projectOf.delete(bucket.name);
    return { objectsDeleted: n };
  };
  report.exports = { buckets: await dbSide.destroyExports(gone, inventory.storage.exports, "refused") };
  const removeEmptyScope = async ({ scope }) => {
    const p = [...w.account.projects.values()].find((x) => x.name === scope);
    if (!p) return { removed: true, absent: true };
    if (w.holds(p.id)) return { removed: false, holdsOther: true, why: "nothing of the site is left in it and Scaleway still refuses to delete it: it holds something else (this project's file storage, database or email sending domain at this provider, or something made by hand)" };
    w.account.projects.delete(p.id);
    return { removed: true, waitedSeconds: 0 };
  };
  await dbSide.removeEmptyScopes(report, removeEmptyScope);
  dbSide.settleExportsLeft(report);
  return report;
}

/** What the report says that contradicts itself: a Project said removed and also to delete. */
function contradictions(report) {
  const removed = new Set([...(report.deleted.host?.results ?? []).map((s) => s.scopeRemoved), ...(report.deleted.db?.results ?? []).map((r) => r.scopeRemoved)].filter(Boolean));
  const kept = new Set((report.deleted.host?.results ?? []).flatMap((s) => s.remains ?? []).map((x) => x.scope).filter(Boolean));
  const out = [];
  for (const r of report.deleted.db?.results ?? []) {
    for (const line of r.left ?? []) {
      if ([...removed].some((s) => line.includes(s))) out.push(`said removed and left: ${line}`);
      if ([...kept].some((s) => line.includes(s))) out.push(`said twice (remains and left): ${line}`);
      if (/still holds the bucket/.test(line) && (report.exports?.buckets ?? []).some((b) => b.status === "deleted" && line.includes(b.name))) out.push(`a bucket said gone and holding: ${line}`);
    }
  }
  return out;
}

try {
  console.log("── L'inventaire d'un projet europeen sans forge ──");
  const w1 = await world();
  let inv1;
  try {
    inv1 = await inventoryOf(w1);
    const own = inv1.email.domains.find((d) => d.name === "vitrine.fr");
    const shared = inv1.email.domains.find((d) => d.name === "commun.fr");
    check("le domaine d'envoi du projet, dans son propre Project : lu, et dit revocable (il ne sert qu'a ce projet)", own?.found === true && own.revocable === true && own.scope === SCOPE, JSON.stringify(own));
    check("... un domaine qui vit dans le Project d'un autre projet : lu, jamais revocable ici", shared?.found === true && shared.revocable === false, JSON.stringify(shared));
    check("aucune forge : le depot n'est ni cherche ni dit (repository.none)", inv1.repository?.none === true && inv1.repository.exists === false, JSON.stringify(inv1.repository));
    check("on ne peut nommer que le domaine revocable : l'autre est refuse avant toute suppression", zone.unlistedNamed(inv1, { emailDomains: ["vitrine.fr"] }).length === 0 && zone.unlistedNamed(inv1, { emailDomains: ["commun.fr", "ailleurs.fr"] }).join(" | ") === "sending domain commun.fr | sending domain ailleurs.fr");

    console.log("\n── L'execution, sans nommer le domaine d'envoi ──");
    const report = await execute(w1, inv1);
    const site = report.deleted.host.results[0];
    const dbLine = report.deleted.db.results[0];
    check("la cle de l'export (lecture seule) part avec la base : plus de porteur hypervibe-vitrine-export, et le rapport le dit", !w1.bearer(`${SCOPE}-export`) && (dbLine.exportAccessRemoved ?? []).some((x) => /hypervibe-vitrine-export/.test(x)), JSON.stringify(dbLine));
    check("le domaine d'envoi non nomme est garde : rien demande a l'expediteur, le domaine envoie toujours", report.skipped["email-domains"]?.reason === "kept: no sending domain named" && w1.domainState("vitrine.fr") !== "revoked");
    check("le bucket des exports part apres la base", report.exports.buckets[0]?.status === "deleted" && !w1.s3.buckets.has(`${PROJECT}-exports`), JSON.stringify(report.exports));
    check("le Project reste, retenu par le domaine d'envoi garde : dit une fois, sur la ligne du site (holdsOther, le domaine d'envoi cite)", [...w1.account.projects.values()].some((p) => p.name === SCOPE) && site.remains?.[0]?.holdsOther === true && /email sending domain/.test(site.remains[0].why) && !site.scopeRemoved, JSON.stringify(site));
    check("aucun left contradictoire : la ligne « il contient encore le bucket des exports » est reprise, rien n'est dit deux fois", contradictions(report).length === 0 && !(dbLine.left ?? []).length && !("scopeHeld" in dbLine), JSON.stringify({ c: contradictions(report), left: dbLine.left }));
  } finally {
    await w1.close();
  }

  console.log("\n── L'execution, le domaine d'envoi nomme ──");
  const w2 = await world();
  try {
    const inv2 = await inventoryOf(w2);
    const report = await execute(w2, inv2, { emailDomains: ["vitrine.fr"] });
    const site = report.deleted.host.results[0];
    const dbLine = report.deleted.db.results[0];
    const revoked = report.deleted["email-domains"];
    check("le domaine nomme est revoque chez Scaleway, relu parti, et quitte le manifeste", revoked?.status === "deleted" && revoked.results[0]?.name === "vitrine.fr" && w2.domainState("vitrine.fr") === "revoked" && !manifestOf(w2.dir).some((r) => r.kind === "email-domain" && r.name === "vitrine.fr"), JSON.stringify(revoked));
    check("... et lui seul : le domaine de l'autre projet envoie toujours, et reste au manifeste", w2.domainState("commun.fr") !== "revoked" && manifestOf(w2.dir).some((r) => r.kind === "email-domain" && r.name === "commun.fr"));
    check("le Project, vide, est retire a la fin, et dit retire sur la ligne du site", ![...w2.account.projects.values()].some((p) => p.name === SCOPE) && site.scopeRemoved === SCOPE && !site.remains, JSON.stringify(site));
    check("aucun left contradictoire : rien ne dit de supprimer a la main le Project que l'execution a retire", contradictions(report).length === 0 && !(dbLine.left ?? []).length, JSON.stringify({ c: contradictions(report), left: dbLine.left }));
    check("la cle de l'export est partie la aussi", !w2.bearer(`${SCOPE}-export`));
    const again = await zone.revokeNamedDomains(inv2.email, ["vitrine.fr"], { projectDir: w2.dir, open: ({ projectDir }) => w2.openTem({ projectDir }) });
    check("le nommer une seconde fois : deja parti, sans erreur", again.status === "deleted" && again.results[0]?.status === "already gone", JSON.stringify(again));
    const refused = await temModule.revokeDomain("commun.fr").then(() => "revoked", (e) => e.message);
    check("le module refuse de revoquer un domaine qui vit dans un autre Project, meme appele directement", /does not live in the project's own Scaleway Project/.test(refused) && w2.domainState("commun.fr") !== "revoked", refused);
  } finally {
    await w2.close();
  }

  console.log("\n── Le Project retenu par autre chose, sans site pour le dire ──");
  {
    // The exports' bucket went, the database's module had said the Project held it, and no site's
    // line names the Project: said once, as an empty Project to delete by hand.
    const held = { scope: SCOPE, buckets: [`${PROJECT}-exports`], line: `the project ${SCOPE} of the account: it still holds the bucket ${PROJECT}-exports; once it is gone, delete it in the console, Settings, Delete Project` };
    const report = { deleted: { db: { results: [{ id: "d", left: [held.line, "autre chose"], scopeHeld: held }] } }, exports: { buckets: [{ name: `${PROJECT}-exports`, status: "deleted" }] } };
    dbSide.settleExportsLeft(report);
    const left = report.deleted.db.results[0].left;
    check("sans site : la ligne fausse part, le Project est dit une fois (ses exports partis), le reste garde", left.length === 2 && left[0] === "autre chose" && /went with the weekly exports/.test(left[1]) && !left.includes(held.line), JSON.stringify(left));
    const resisted = { deleted: { db: { results: [{ id: "d", left: [held.line], scopeHeld: held }] } }, exports: { buckets: [{ name: `${PROJECT}-exports`, status: "failed" }] } };
    dbSide.settleExportsLeft(resisted);
    check("... un bucket des exports qui a resiste : la ligne reste telle quelle", resisted.deleted.db.results[0].left.length === 1 && resisted.deleted.db.results[0].left[0] === held.line);
  }

  console.log("\n── execute-deletions.mjs, lance pour de vrai sur un inventaire europeen sans forge ──");
  {
    const dir = folder(PROJECT);
    const inventory = {
      project: PROJECT,
      localDir: { exists: true, path: dir },
      host: { found: false },
      db: { found: false },
      storage: { found: false, buckets: [] },
      email: { found: true, domains: [{ name: "vitrine.fr", provider: "scaleway-tem", found: true, status: "verified", revocable: true, scope: SCOPE }, { name: "commun.fr", provider: "scaleway-tem", found: true, status: "verified", revocable: false }], keys: [] },
      repository: { exists: false, none: true, reason: "no forge" },
    };
    const run = (args) =>
      new Promise((done) => {
        const file = join(WORK, `inventaire-${Math.random().toString(36).slice(2)}.json`);
        writeFileSync(file, JSON.stringify(inventory));
        const home = mkdtempSync(join(WORK, "maison-"));
        const p = spawn(process.execPath, [join(SCRIPTS, "delete-project", "execute-deletions.mjs"), "--inventory", file, "--confirm", PROJECT, ...args], { env: { ...process.env, HOME: home, USERPROFILE: home }, windowsHide: true });
        let stdout = "";
        let stderr = "";
        p.stdout.on("data", (d) => (stdout += d));
        p.stderr.on("data", (d) => (stderr += d));
        p.on("close", (code) => {
          let report = null;
          try {
            report = JSON.parse(stdout);
          } catch {
            // said by the checks
          }
          done({ code, report, stderr });
        });
      });
    const all = await run(["--scope", JSON.stringify(["all"])]);
    const said = JSON.stringify(all.report ?? {});
    check("\"all\" : le domaine d'envoi reste hors du perimetre (rien de nomme), rien n'echoue", all.code === 0 && all.report?.skipped?.["email-domains"]?.reason === "kept: nothing named" && !Object.keys(all.report?.failed ?? {}).length, all.stderr || said);
    check("... et pas une ligne sur un depot : ni dans le perimetre, ni dans le rapport", !all.report?.scope?.includes("repository") && !("repository" in (all.report?.skipped ?? {})) && !("repository" in (all.report?.deleted ?? {})) && !("repository" in (all.report?.failed ?? {})) && !/repositor|forge/i.test(said), said);
    const refused = await run(["--scope", JSON.stringify(["all"]), "--email-domains", "commun.fr"]);
    check("un domaine d'envoi qui n'est pas revocable, nomme : tout est refuse avant la premiere suppression", refused.code === 7 && /sending domain commun\.fr/.test(refused.stderr), refused.stderr);
    const execute = readFileSync(join(SCRIPTS, "delete-project", "execute-deletions.mjs"), "utf8").replace(/\r\n/g, "\n");
    check("execute-deletions.mjs : les exports sans automatisation de depot quand il n'y a pas de forge, et la ligne de la base reglee apres le Project", /if \(NO_FORGE\) return \{ buckets \};/.test(execute) && execute.search(/\nsettleExportsLeft\(report\);/) > execute.search(/\nawait removeEmptyScopes\(report, hostModule/) && execute.search(/\nsettleExportsLeft\(report\);/) < execute.search(/\nconsole\.log\(JSON\.stringify\(report, null, 2\)\);/));
  }

  console.log("\n── La skill et sa documentation le disent ──");
  {
    const skill = readFileSync(join(ROOT, "skills", "delete-project", "SKILL.md"), "utf8");
    const doc = readFileSync(join(ROOT, "skills", "delete-project", "DOC.md"), "utf8");
    const docFr = readFileSync(join(ROOT, "skills", "delete-project", "DOC.fr.md"), "utf8");
    check("la skill : le domaine revocable se nomme (--email-domains), et holdsOther cite le domaine d'envoi", /`revocable: true`/.test(skill) && /--email-domains <domain name,\.\.\.>/.test(skill) && /`holdsOther: true`[^\n]*sending domain/.test(skill));
    check("la documentation nomme ce qui part sur la pile europeenne, brique par brique, et ne promet plus « aucune ressource orpheline » sans reserve", /European stack/.test(doc) && /pile européenne/.test(docFr) && /sending domain at the email sender/.test(doc) && /domaine d'envoi chez l'expéditeur d'emails/.test(docFr) && !/Scaleway/.test(doc + docFr + skill) && !/Guarantees that \*\*no orphaned resource/.test(doc) && !/Garantit qu'\*\*aucune ressource orpheline/.test(docFr));
  }
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.error(`${failures} ECHEC(S)`);
  process.exitCode = 1;
}
