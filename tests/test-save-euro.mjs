#!/usr/bin/env node
// test-save-euro.mjs - /save-project on a project of the European stack (scripts/stack/preset.mjs,
// preset `euro`), from end to end: scripts/save-project/build-snapshot.mjs played for real, as the
// skill launches it, on a copy of the plugin's scripts whose provider modules are doubles (the site
// at Scaleway, PostgreSQL with Scaleway's preset, S3 storage with Scaleway's preset, the clock
// scaleway-jobs, a GitHub forge the project does not use). The facades,
// the dump of the database, the storage's snapshot and the zip are the plugin's own.
//
// No network, no account, no vault: the doubles answer from memory, a project without a remote
// fetches nothing, and a `stripe` command that fails stands first on the PATH (the real one would
// list the account's webhooks).
//
// What it holds: every part of the project is in the zip (code, the host's environments, the
// database, the stored files with their residency, the site, the clock's jobs, the processes); the
// host is never asked for an environment it does not keep, and no false failure of `development`
// is written; a process its service could not read is counted apart, never as saved, and said in
// the report and in the zip's MANIFEST.md; a clock whose region cannot be read is said, a clock
// that is not set up is not; the zip names neither Vercel nor Wrangler for a project that has
// neither, and a project's own worker configuration is kept only when it has one.
//
//   node tests/test-save-euro.mjs

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inflateRawSync } from "node:zlib";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WORK = mkdtempSync(join(tmpdir(), "hv-save-euro-"));
const HARNESS = join(WORK, "harnais");
const SCRIPTS = join(HARNESS, "scripts");
const LOG = join(WORK, "appels.jsonl");
const SCENARIO = join(WORK, "scenario.json");
const PROJECT = "vitrine";

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 500)})`}`);
}

// ── the plugin's scripts, with doubles in place of the euro stack's modules ──
cpSync(join(ROOT, "scripts"), SCRIPTS, { recursive: true, filter: (src) => !/[\\/]node_modules([\\/]|$)/.test(src) });
const lit = (v) => JSON.stringify(v);
const prelude = `import { appendFileSync, readFileSync } from "node:fs";
import { EXIT, ProviderError } from "../../../stack/contract.mjs";
const scenario = () => JSON.parse(readFileSync(${lit(SCENARIO)}, "utf8"));
const log = (capability, verb, extra = {}) => appendFileSync(${lit(LOG)}, JSON.stringify({ capability, verb, ...extra }) + "\\n");
export function configure() {}
`;
const DOUBLES = {
  // The site at Scaleway: its environments are the real module's (meta.environments), and it
  // refuses development as the real module does (checkEnvironments: unsupported, 6).
  "host/providers/scaleway": `${prelude}
import { meta as real } from ${lit(pathToFileURL(join(ROOT, "scripts", "host", "providers", "scaleway", "index.mjs")).href)};
export const meta = { ...real, environments: scenario().declareDevelopment ? ["production", "preview", "development"] : real.environments };
export async function findApp(app) { return app; }
export async function readVars(app, environment) {
  log("host", "readVars", { environment });
  if ((scenario().hostUnread ?? []).includes(environment)) throw new Error("the provider did not answer (503)");
  if (environment === "development") throw new ProviderError(EXIT.UNSUPPORTED, 'scaleway cannot do "environment development" through the harness.', { procedure: "scripts/host/providers/scaleway/SETUP.md#environments" });
  const values = environment === "production" ? { NEXT_PUBLIC_APP_URL: "https://www.vitrine.fr", APP_MODE: "valeur-de-production" } : { NEXT_PUBLIC_APP_URL: "https://pv-main.vitrine.fr" };
  return { values, unreadable: [] };
}
`,
  // PostgreSQL with Scaleway's preset: an executor that answers from memory.
  "db/providers/postgres": `${prelude}
export const meta = { capability: "db", provider: "postgres", displayName: "PostgreSQL (Scaleway)" };
export function ownsHost() { return true; }
export function executor() {
  log("db", "executor");
  const tables = ["clients", "commandes"];
  return {
    async query(text) {
      if (/information_schema\\.tables/.test(text)) return { rows: tables.map((t) => ({ table_schema: "public", table_name: t })), rowCount: tables.length, command: "SELECT" };
      if (/information_schema\\.columns/.test(text)) return { rows: [], rowCount: 0, command: "SELECT" };
      return { rows: [{ id: 1 }, { id: 2 }], rowCount: 2, command: "SELECT" };
    },
    async close() {},
  };
}
`,
  // S3 storage with Scaleway's preset: one bucket of the project, in the EU, one file.
  "storage/providers/s3": `${prelude}
export const meta = { capability: "storage", provider: "s3", displayName: "Scaleway Object Storage", secret: { item: "RECETTE_STOCKAGE", label: "the recette's storage key", fields: { access_key: "access_key" } } };
export async function listBuckets() { log("storage", "listBuckets"); return [{ name: "vitrine-assets", residency: "eu" }]; }
export function objectAccess(bucket) {
  return {
    async list() { return [{ key: "images/logo.png", size: 5 }]; },
    async get(key) { log("storage", "get", { bucket: bucket.name, key }); return Buffer.from("logo!"); },
  };
}
`,
  // The clock scaleway-jobs: its jobs, or the refusals the real module gives (placeOrFail).
  "clock/providers/scaleway-jobs": `${prelude}
export const meta = { capability: "clock", provider: "scaleway-jobs", displayName: "Scaleway Serverless Jobs" };
export async function jobs({ project } = {}) {
  log("clock", "jobs", { project });
  const s = scenario();
  if (s.clock === "no-key") throw new ProviderError(EXIT.NOT_CONFIGURED, "The clock's key is not in the vault of this machine.", { reason: "no-key" });
  if (s.clock === "absent") throw new ProviderError(EXIT.NOT_CONFIGURED, "No clock is set up on this account yet (it has no hypervibe-clock Project): set it up first (clock.mjs setup). Nothing was read.", { reason: "absent", procedure: "SETUP.md#setup" });
  if (s.clock === "no-region") throw new ProviderError(EXIT.NOT_CONFIGURED, "The clock's Project (hypervibe-clock) does not say which region the clock lives in: its description was changed by hand, or this Project is not the clock's. Nothing was read.", { reason: "no-account", procedure: "SETUP.md#region" });
  return [
    { name: "relances-hebdo", schedule: "0 9 * * 1", confirmed: true },
    { name: "sauvegarde-base", schedule: "0 3 * * *", confirmed: true },
  ];
}
`,
  // GitHub, optional on this stack: the project pushes to no repository.
  "forge/providers/github": `${prelude}
export const meta = { capability: "forge", provider: "github", displayName: "GitHub", hosts: ["github.com"] };
export async function repository() { log("forge", "repository"); throw new Error("never asked: the project has no repository"); }
`,
};
for (const [dir, source] of Object.entries(DOUBLES)) {
  const at = join(SCRIPTS, ...dir.split("/"));
  rmSync(at, { recursive: true, force: true });
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, "index.mjs"), source);
}

// ── a `stripe` that fails, first on the PATH ────────────────────────────────
const BIN = join(WORK, "bin");
mkdirSync(BIN, { recursive: true });
writeFileSync(join(BIN, "stripe.cmd"), "@exit /b 1\r\n");
writeFileSync(join(BIN, "stripe"), "#!/bin/sh\nexit 1\n");
try {
  chmodSync(join(BIN, "stripe"), 0o755);
} catch {
  // Windows: the .cmd answers.
}
const HOME = join(WORK, "home");
mkdirSync(HOME, { recursive: true });
const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
const ENV = { ...process.env, [pathKey]: `${BIN}${delimiter}${process.env[pathKey] ?? ""}`, HYPERVIBE_STACK_HOME: HOME };

// ── a project of the euro stack, kept on this computer only ─────────────────
function project({ worker = false, site = true, task = false } = {}) {
  const dir = mkdtempSync(join(WORK, "projet-"));
  const git = (...a) => spawnSync("git", ["-c", "user.name=Recette", "-c", "user.email=recette@example.com", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...a], { cwd: dir, encoding: "utf8", windowsHide: true });
  git("init", "-q");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: PROJECT, private: true, dependencies: { next: "15.0.0" } }, null, 2));
  writeFileSync(join(dir, ".gitignore"), ".env*\nnode_modules\n");
  mkdirSync(join(dir, ".hypervibe"), { recursive: true });
  writeFileSync(join(dir, ".hypervibe", "stack.json"), JSON.stringify({
    host: "scaleway",
    db: { provider: "postgres", preset: "scaleway" },
    storage: { provider: "s3", preset: "scaleway" },
    clock: "scaleway-jobs",
    // `optional` is the machine's word for this forge (scripts/stack/preset.mjs): a project's own
    // manifest may not set it, and names the module only.
    forge: "github",
    dns: "registrar",
  }, null, 2));
  writeFileSync(join(dir, ".hypervibe", "resources.json"), JSON.stringify({
    resources: [
      ...(site ? [{ kind: "host-app", name: PROJECT, id: "fr-par/11111111-2222-3333-4444-555555555555", provider: "scaleway", region: "fr-par" }] : []),
      ...(task ? [{ kind: "cron-job", name: "relances-hebdo", provider: "scaleway-jobs" }] : []),
      { kind: "storage-bucket", name: "vitrine-assets", provider: "s3", residency: "eu" },
    ],
  }, null, 2));
  // A connection without a password: the doubled database reads no credential.
  writeFileSync(join(dir, ".env"), "DATABASE_URL=postgres://app@db.fr-par.scw.cloud:5432/vitrine\nNEXT_PUBLIC_APP_URL=http://localhost:3000\n");
  const tracked = ["package.json", ".gitignore", ".hypervibe/stack.json", ".hypervibe/resources.json"];
  if (worker) {
    writeFileSync(join(dir, "wrangler.toml"), 'name = "vitrine-worker"\n');
    tracked.push("wrangler.toml");
  }
  git("add", ...tracked);
  git("commit", "-q", "-m", "recette");
  return dir;
}

/** The entries of a zip the plugin wrote (scripts/_zip.mjs), read from its central directory. */
function readZip(file) {
  const buf = readFileSync(file);
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip");
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let n = 0; n < count; n += 1) {
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString("utf8");
    const dataAt = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(dataAt, dataAt + size);
    if (!name.endsWith("/")) out.set(name.split("/").slice(1).join("/"), method === 8 ? inflateRawSync(raw) : Buffer.from(raw));
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function save(scenario, opts = {}) {
  writeFileSync(SCENARIO, JSON.stringify(scenario));
  writeFileSync(LOG, "");
  const dir = project(opts);
  const out = mkdtempSync(join(WORK, "sortie-"));
  const r = spawnSync(process.execPath, [join(SCRIPTS, "save-project", "build-snapshot.mjs"), "--project", PROJECT, "--project-dir", dir, "--out", out, "--skip-memory"], { cwd: dir, env: ENV, encoding: "utf8", windowsHide: true, timeout: 180000 });
  let report = null;
  try {
    report = JSON.parse(r.stdout);
  } catch {
    report = null;
  }
  const zip = report?.zipPath && existsSync(report.zipPath) ? readZip(report.zipPath) : new Map();
  const calls = readFileSync(LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const text = (name) => zip.get(name)?.toString("utf8") ?? null;
  return { r, report, zip, calls, text, stderr: (r.stderr || "").slice(-600) };
}

try {
  console.log("── The real module of the site at Scaleway keeps two environments ──");
  {
    const { meta } = await import(pathToFileURL(join(ROOT, "scripts", "host", "providers", "scaleway", "index.mjs")).href);
    check("meta.environments of the Scaleway host says production and preview, never development (the source the backup reads)", JSON.stringify(meta.environments) === JSON.stringify(["production", "preview"]), JSON.stringify(meta.environments));
  }

  console.log("\n── A project of the euro stack, backed up whole ──");
  {
    const s = save({});
    const { report, zip, calls, text } = s;
    const steps = report?.steps ?? {};
    check("the snapshot is made, whole: nothing said missing", Boolean(report?.zipPath) && zip.size > 0 && report.status !== "partial" && !report.incompleteSteps?.length, `${JSON.stringify(report?.incompleteSteps ?? null)} ${s.stderr}`);
    check("the code: a git bundle of a project kept on this computer only, nothing fetched, nothing said missing", steps["git-bundle"]?.status === "ok" && steps["git-bundle"].fetched === undefined && !steps["git-bundle"].warning && zip.has("code/repo.bundle"), JSON.stringify(steps["git-bundle"]));
    const sources = steps["env-vars"]?.sources ?? [];
    const host = sources.filter((x) => x.source === "host");
    check("the host's environments: production and preview, read at Scaleway", host.length === 2 && host.every((x) => x.ok === true && x.host === "scaleway") && host.map((x) => x.env).join() === "production,preview", JSON.stringify(sources));
    check("... no false failure of development: the host is never asked for it, no line ok:false", !calls.some((c) => c.capability === "host" && c.environment === "development") && !sources.some((x) => x.ok === false), JSON.stringify(sources));
    check("... and the zip holds production.env and preview.env, no development.env, and the local .env beside them", /APP_MODE="valeur-de-production"/.test(text("env/production.env") ?? "") && zip.has("env/preview.env") && !zip.has("env/development.env") && /localhost:3000/.test(text("env/local/.env") ?? ""), [...zip.keys()].filter((k) => k.startsWith("env/")).join(", "));
    check("the database: read by the postgres module of the stack, each table in the zip", steps["db-dump"]?.status === "ok" && steps["db-dump"].tableCount === 2 && zip.has("db/schema.json") && zip.has("db/public.clients.json") && zip.has("db/public.commandes.json"), JSON.stringify(steps["db-dump"]));
    const buckets = JSON.parse(text("storage/_BUCKETS.json") ?? "{}");
    check("the stored files: the project's bucket at the s3 module, its file in the zip, its residency kept (eu)", steps.storage?.status === "ok" && steps.storage.bucketsScanned === 1 && text("storage/vitrine-assets/images/logo.png") === "logo!" && buckets.provider === "s3" && buckets.buckets?.[0]?.residency === "eu", `${JSON.stringify(steps.storage)} ${JSON.stringify(buckets)}`);
    const cfg = steps.configs ?? {};
    const site = JSON.parse(text("config/host-site.json") ?? "{}");
    check("the site at its host: Scaleway's, from the manifest", cfg.hostSite === true && site.provider === "scaleway" && site.from === "manifest" && site.site?.region === "fr-par", JSON.stringify(site));
    const clock = JSON.parse(text("config/clock-jobs.json") ?? "{}");
    check("the clock: the project's jobs at scaleway-jobs", cfg.clockJobs === 2 && clock.provider === "scaleway-jobs" && clock.jobs?.length === 2 && !cfg.clockJobsUnread, JSON.stringify(cfg));
    const manifest = text("MANIFEST.md") ?? "";
    check("no repository: the forge is asked nothing, and nothing is said missing", !calls.some((c) => c.capability === "forge") && !zip.has("config/forge.json") && cfg.forge === undefined && cfg.forgeUnread === undefined, JSON.stringify(cfg));
    const named = [...zip.entries()].filter(([k]) => !k.endsWith(".bundle")).filter(([, v]) => /vercel|wrangler/i.test(v.toString("utf8"))).map(([k]) => k);
    check("the zip names neither Vercel nor Wrangler, for a project that has neither", named.length === 0 && cfg.workerConfig === undefined, named.join(", "));
    check("... and says its environments as the host keeps them, never three by default", /un fichier par environnement qu'il garde/.test(manifest) && !/production \/ preview \/ development/.test(manifest));
    check("Stripe, which the project does not use, is not named in config/", !/webhooks Stripe \(`stripe-webhooks\.json`/.test(manifest) && !zip.has("config/stripe-webhooks.json"));
  }

  console.log("\n── A host that declares development and refuses it ──");
  {
    const { report, calls } = save({ declareDevelopment: true });
    const sources = report?.steps?.["env-vars"]?.sources ?? [];
    const dev = sources.find((x) => x.source === "host" && x.env === "development");
    check("the refusal (6) is an environment the host does not keep, said kept:false, never ok:false", calls.some((c) => c.environment === "development") && dev?.kept === false && dev.ok === undefined && !sources.some((x) => x.ok === false), JSON.stringify(sources));
    check("... and the backup stays ok", report?.status === "ok" && report.steps["env-vars"].status === "ok", JSON.stringify(report?.incompleteSteps ?? null));
  }

  console.log("\n── A clock whose region cannot be read ──");
  {
    const { report, text } = save({ clock: "no-region" });
    const cfg = report?.steps?.configs ?? {};
    check("said (clockJobsUnread), never taken for a project without a clock", /does not say which region/.test(cfg.clockJobsUnread ?? "") && cfg.clockJobs === undefined, JSON.stringify(cfg));
    check("... and in the zip's MANIFEST.md, once", (text("MANIFEST.md") ?? "").split("L'horloge n'a pas pu être lue").length === 2 && !/L'étape `configs`/.test(text("MANIFEST.md") ?? ""));
    check("... and the backup is `partial`, never `ok`", report?.status === "partial" && report.incompleteSteps?.some((s) => s.step === "configs" && /the clock/.test(s.error ?? "")), JSON.stringify(report?.incompleteSteps ?? null));
  }

  console.log("\n── No clock on the account, and a worker of the project's own ──");
  {
    const { report, zip, text } = save({ clock: "absent" }, { worker: true });
    const cfg = report?.steps?.configs ?? {};
    check("a clock not set up: nothing to record, nothing said", cfg.clockJobsUnread === undefined && cfg.clockJobs === undefined && !zip.has("config/clock-jobs.json"), JSON.stringify(cfg));
    check("the project's own worker configuration: kept, and named, because the project has one", JSON.stringify(cfg.workerConfig) === JSON.stringify(["wrangler.toml"]) && zip.has("config/wrangler.toml") && /la configuration du worker propre au projet \(`wrangler\.toml`\)/.test(text("MANIFEST.md") ?? ""), JSON.stringify(cfg));
    check("... and the backup is `ok`: what does not exist is no hole", report?.status === "ok" && report.incompleteSteps === undefined, JSON.stringify(report?.incompleteSteps ?? null));
    check("... and no section of what is missing when nothing is", !/Ce qui manque à cette sauvegarde/.test(text("MANIFEST.md") ?? ""));
  }

  console.log("\n── A host that did not give its variables, the local .env in the zip ──");
  {
    const { report, text } = save({ hostUnread: ["production"] });
    const env = report?.steps?.["env-vars"] ?? {};
    check("the local .env does not make up for production's variables: env-vars is `partial`, the backup too", env.status === "partial" && report.status === "partial" && /the host's production/.test(env.error ?? "") && env.sources.some((s) => s.source === "local" && s.ok), JSON.stringify(env));
    check("... and the zip's MANIFEST.md says it", /L'étape `env-vars` est `partial` : not read: the host's production/.test(text("MANIFEST.md") ?? ""));
  }

  console.log("\n── No site recorded, the local .env alone ──");
  {
    const { report } = save({}, { site: false });
    const env = report?.steps?.["env-vars"] ?? {};
    check("no site to read is no hole: env-vars stays `ok`, the backup too", env.status === "ok" && report.status === "ok" && env.sources.some((s) => s.source === "host" && s.none === true), JSON.stringify({ env, incomplete: report?.incompleteSteps }));
  }

  console.log("\n── No key of the clock on this machine ──");
  {
    const without = save({ clock: "no-key" });
    check("a project that declares no scheduled task: nothing to record, the backup `ok`", without.report?.status === "ok" && without.report.steps.configs.clockJobsUnread === undefined, JSON.stringify(without.report?.incompleteSteps ?? null));
    const withTask = save({ clock: "no-key" }, { task: true });
    check("... one that declares one: it is there and was not read, the backup `partial`", withTask.report?.status === "partial" && /not in the vault/.test(withTask.report.steps.configs.clockJobsUnread ?? ""), JSON.stringify(withTask.report?.steps?.configs ?? null));
  }
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks`);
process.exitCode = failures ? 1 : 0;
