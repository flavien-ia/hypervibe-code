#!/usr/bin/env node
// test-delete-partial.mjs - What /delete-project does when a deletion fails (22/12/2026):
// scripts/delete-project/execute-deletions.mjs played for real, with doubled modules for the
// database, the storage and the clock, and a doubled network for the services it calls itself.
//
// What it holds: as long as the database is there, its backup, its reminders and the automation of
// its weekly export stay; a category where everything failed is `failed`, never `partial` (which the
// report files among what was deleted), for every category that deletes several things; one that
// failed in part is still `partial`; the whole gone, everything leaves as before.
//
// No network, no account, no vault: a copy of the scripts, a home folder of its own.

import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WORK = mkdtempSync(join(tmpdir(), "hv-delete-partial-"));
const SCRIPTS = join(WORK, "harnais", "scripts");
const LOG = join(WORK, "appels.jsonl");
const SCENARIO = join(WORK, "scenario.json");
const HOME = join(WORK, "maison");
const PROJECT = "vitrine";

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 500)})`}`);
}

cpSync(join(ROOT, "scripts"), SCRIPTS, { recursive: true, filter: (src) => !/[\\/]node_modules([\\/]|$)/.test(src) });
const lit = JSON.stringify;
const prelude = `import { appendFileSync, readFileSync } from "node:fs";
const refuses = (name) => { if (JSON.parse(readFileSync(${lit(SCENARIO)}, "utf8")).refused.includes(name)) throw new Error("the provider refuses " + name); };
const log = (verb, name) => appendFileSync(${lit(LOG)}, JSON.stringify([verb, name]) + "\\n");
export function configure() {}
`;
const DOUBLES = {
  "db/providers/postgres": `${prelude}
export const meta = { capability: "db", provider: "postgres", displayName: "PostgreSQL" };
export function ownsHost() { return true; }
export async function destroyDatabase(ref, { confirm }) { log("destroyDatabase", confirm); refuses(confirm); return { destroyed: true, copiesDestroyed: 0 }; }
`,
  "storage/providers/s3": `${prelude}
export const meta = { capability: "storage", provider: "s3", displayName: "Stockage", secret: { item: "RECETTE", label: "recette", fields: { access_key: "access_key" } } };
export async function listBuckets() { return ["vitrine-assets", "vitrine-films", "vitrine-exports"].map((name) => ({ name, residency: "eu" })); }
export async function destroyBucket(bucket) { log("destroyBucket", bucket.name); refuses(bucket.name); return { objectsDeleted: 1 }; }
export function objectAccess() { return { async list() { return []; }, async delete() {} }; }
`,
  "clock/providers/scaleway-jobs": `${prelude}
export const meta = { capability: "clock", provider: "scaleway-jobs", displayName: "Horloge" };
export async function unregister({ task }) { log("unregister", task); refuses(task); return { removed: true, confirmed: true }; }
export async function jobs() { return []; }
`,
};
for (const [dir, source] of Object.entries(DOUBLES)) {
  const at = join(SCRIPTS, ...dir.split("/"));
  rmSync(at, { recursive: true, force: true });
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, "index.mjs"), source);
}
// An open vault that holds a value for every key.
renameSync(join(SCRIPTS, "vault", "vault.mjs"), join(SCRIPTS, "vault", "_the-real-one.mjs"));
writeFileSync(join(SCRIPTS, "vault", "vault.mjs"), `export * from "./_the-real-one.mjs";\nexport const sessionStatus = () => "open";\nexport const getSecret = () => "valeur-de-recette";\n`);
// The services this script calls itself: the last part of the address is what is deleted.
const NETWORK = join(WORK, "reseau.mjs");
writeFileSync(NETWORK, `import { appendFileSync, readFileSync } from "node:fs";
globalThis.fetch = async (url, { method = "GET" } = {}) => {
  const name = String(url).split("/").pop();
  appendFileSync(${lit(LOG)}, JSON.stringify([method, name]) + "\\n");
  const refused = JSON.parse(readFileSync(${lit(SCENARIO)}, "utf8")).refused.includes(name);
  return new Response(refused ? "refused" : "{}", { status: refused ? 403 : 200 });
};
`);

mkdirSync(HOME, { recursive: true });
writeFileSync(join(HOME, ".upstash.json"), JSON.stringify({ email: "a@example.com", apiKey: "cle-de-recette" }));
const DIR = join(WORK, "projet");
mkdirSync(join(DIR, ".hypervibe"), { recursive: true });
writeFileSync(join(DIR, ".hypervibe", "stack.json"), JSON.stringify({ db: "postgres", storage: "s3", clock: "scaleway-jobs" }));
const ENV = {
  ...process.env,
  HOME,
  USERPROFILE: HOME,
  HYPERVIBE_STACK_HOME: HOME,
  STRIPE_SECRET_KEY: "cle-de-recette",
  NODE_OPTIONS: [new URL("./_no-real-vault.mjs", import.meta.url).href, pathToFileURL(NETWORK).href].map((x) => `--import ${x}`).join(" "),
};

const INVENTORY = {
  project: PROJECT,
  localDir: { exists: true, path: DIR },
  cloudflareAccountId: "compte",
  db: { found: true, provider: "postgres", projects: [{ id: "db1", name: "vitrine" }, { id: "db2", name: "vitrine-essai" }] },
  dbBackup: { isTarget: true, source: "clock", entry: { name: PROJECT, task: "sauvegarde" } },
  reminders: { found: true, jobs: [{ project: PROJECT, task: "rappel-base", what: "db-connection" }, { project: PROJECT, task: "rappel-cle", what: "db-backup-key" }, { project: PROJECT, task: "rappel-stockage", what: "storage-keys" }] },
  storage: { found: true, projectDir: DIR, buckets: [{ name: "vitrine-assets", residency: "eu" }, { name: "vitrine-films", residency: "eu" }], exports: [{ name: "vitrine-exports", residency: "eu" }] },
  stripe: { webhooksFound: true, webhooks: [{ id: "we_1", url: "https://a" }, { id: "we_2", url: "https://b" }] },
  upstash: { found: true, databases: [{ id: "up_1", name: "vitrine" }] },
  workers: { found: true, workers: [{ id: "vitrine-cron" }] },
  repository: { exists: false },
  manifest: { resources: [] },
};
const SCOPE = ["db", "db-backup", "storage", "stripe-webhooks", "upstash"];
function run(refused, { scope = SCOPE, inventory = INVENTORY } = {}) {
  writeFileSync(SCENARIO, JSON.stringify({ refused }));
  writeFileSync(LOG, "");
  const file = join(WORK, "inventaire.json");
  writeFileSync(file, JSON.stringify(inventory));
  const r = spawnSync(process.execPath, [join(SCRIPTS, "delete-project", "execute-deletions.mjs"), "--inventory", file, "--scope", JSON.stringify(scope), "--confirm", PROJECT, "--db-backup", "yes", "--storage-backup", "yes", "--workers", "vitrine-cron"], { cwd: DIR, env: ENV, encoding: "utf8", windowsHide: true, timeout: 120000 });
  let report = null;
  try {
    report = JSON.parse(r.stdout);
  } catch {
    report = { deleted: {}, failed: {}, skipped: {} };
  }
  const calls = readFileSync(LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { report, asked: (name) => calls.some((c) => c[1] === name), stderr: r.stderr };
}

try {
  console.log("── Tout part ──");
  {
    const { report, asked, stderr } = run([]);
    check("chaque catégorie est « deleted », la sauvegarde et les rappels compris", ["db", "db-backup", "storage", "stripe-webhooks", "upstash", "workers", "reminders"].every((c) => report.deleted[c]?.status === "deleted"), `${JSON.stringify(report)} ${stderr.slice(-300)}`);
    check("... les trois rappels et les exports de la base aussi", ["rappel-base", "rappel-cle", "rappel-stockage"].every(asked) && report.exports?.buckets?.[0]?.status === "deleted", JSON.stringify(report.exports));
  }

  console.log("\n── La base résiste ──");
  for (const [label, refused, where, status] of [
    ["une base sur deux", ["vitrine-essai"], "deleted", "partial"],
    ["toutes les bases", ["vitrine", "vitrine-essai"], "failed", "failed"],
  ]) {
    const { report, asked } = run(refused);
    check(`${label} : la base est « ${status} », rangée dans report.${where}`, report[where].db?.status === status && report.failed.db?.status !== "partial", JSON.stringify(report.failed.db ?? report.deleted.db));
    check("... sa sauvegarde reste sur l'horloge, et le rapport dit pourquoi", !asked("sauvegarde") && report.skipped["db-backup"]?.kept === true && /database/.test(report.skipped["db-backup"].reason), JSON.stringify(report.skipped["db-backup"] ?? report.deleted["db-backup"]));
    check("... les rappels de la base et de sa sauvegarde restent, celui du stockage supprimé part", !asked("rappel-base") && !asked("rappel-cle") && asked("rappel-stockage"));
    check("... ses exports restent et sont dits gardés", !asked("vitrine-exports") && report.exports?.buckets?.[0]?.kept === true, JSON.stringify(report.exports));
  }
  {
    const { report, asked } = run([], { inventory: { ...INVENTORY, db: { found: false, error: "the provider did not answer" } } });
    check("une base que l'inventaire n'a pas pu lire : sa sauvegarde et ses rappels restent", !asked("sauvegarde") && !asked("rappel-base") && report.skipped["db-backup"]?.kept === true, JSON.stringify(report.skipped));
    const gone = run([], { inventory: { ...INVENTORY, db: { found: false } } });
    check("une base déjà partie : sa sauvegarde et ses rappels partent", gone.asked("sauvegarde") && gone.asked("rappel-base"));
    const alone = run([], { scope: ["db-backup"] });
    check("la sauvegarde seule demandée, la base gardée par choix : elle part, comme demandé", alone.asked("sauvegarde") && alone.report.deleted["db-backup"]?.status === "deleted");
  }

  console.log("\n── Tout a échoué : « failed », jamais « partial » ──");
  {
    const { report, asked } = run(["vitrine-assets", "vitrine-films", "we_1", "we_2", "up_1", "vitrine-cron"]);
    for (const c of ["storage", "stripe-webhooks", "upstash", "workers"]) check(`${c} : « failed »`, report.failed[c]?.status === "failed" && report.deleted[c] === undefined && report.failed[c].results?.every((r) => r.error), JSON.stringify(report.deleted[c] ?? report.failed[c]));
    check("... le rappel des clés du stockage reste avec lui", !asked("rappel-stockage") && asked("rappel-base"));
    const half = run(["vitrine-films", "we_2"]).report;
    check("un échec sur deux : « partial », comme avant", half.deleted.storage?.status === "partial" && half.deleted["stripe-webhooks"]?.status === "partial");
  }
  {
    // A memory file that cannot be removed (it is a folder), beside one that is only kept.
    const dir = join(WORK, "notes");
    mkdirSync(join(dir, "vitrine.md"), { recursive: true });
    writeFileSync(join(dir, "autre.md"), "cite vitrine");
    const memory = { files: [{ dir, filename: "vitrine.md", isProjectSpecific: true }, { dir, filename: "autre.md", isProjectSpecific: false }] };
    const { report } = run([], { scope: ["memory"], inventory: { ...INVENTORY, memory } });
    check("memory : « failed »", report.failed.memory?.status === "failed", JSON.stringify(report.deleted.memory ?? report.failed.memory));
  }
  {
    const { removeNamedRecords, removeNamedRoutes } = await import("../scripts/delete-project/_zone.mjs");
    const broken = async () => ({ displayName: "Zone", module: { meta: {}, async deleteRecord() { throw new Error("non"); }, async removeForwardingRule() { throw new Error("non"); } } });
    const dns = await removeNamedRecords(broken, { records: [{ recordId: "r1", type: "A", name: "vitrine.fr", zoneId: "z", zoneName: "vitrine.fr" }] }, { records: ["r1"] });
    const routes = await removeNamedRoutes(broken, { rules: [{ id: "x1", address: "a@vitrine.fr", zoneId: "z", zoneName: "vitrine.fr" }] }, ["x1"]);
    check("dns et email-routing : « failed »", dns.status === "failed" && routes.status === "failed", JSON.stringify([dns, routes]));
  }

  console.log("\n── Ce que la skill en dit ──");
  {
    const skill = readFileSync(join(ROOT, "skills", "delete-project", "SKILL.md"), "utf8");
    check("« partial » et « failed » sont expliqués, la sauvegarde et les rappels gardés aussi", /`failed`, nothing of it went\. Never present a `partial` or a `failed` one as cleaned up/.test(skill) && /`db-backup` under `skipped` with `kept: true`/.test(skill) && /wholly or in part, the reminder stays/.test(skill));
  }
} catch (e) {
  check("la recette va jusqu'au bout", false, e?.stack ?? e);
} finally {
  rmSync(WORK, { recursive: true, force: true, maxRetries: 5 });
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.error(`${failures} ECHEC(S)`);
  process.exit(1);
}
