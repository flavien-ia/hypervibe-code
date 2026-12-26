// job-modules.mjs - The jobs the harness's modules bring to the clock.
//
// The clock has two sides (docs: the stack plan, lot 6). WHO RUNS IT is this folder's business.
// WHAT IT RUNS is not: backing a database up, reading its consumption, are the business of the
// module that knows the provider. A module brings its jobs as FILES (its backupJob() verb
// names them), in the form checked below; this file ships them next to the clock's own code
// and writes the index the clock imports. The clock names no provider: the index is
// generated, in the clock's folder, from the modules the harness ships.
//
// THE FORM OF A JOB FILE (assertJobModule): web-standard JavaScript, importing only files
// shipped next to it, exporting
//   provider: string, displayName: string
//   secrets: { [NAME]: { from: string, required: boolean, reaches?: "project"|"account", issued?: boolean } }
//            what the clock must hold for it, and from which field of its module's credential.
//            `issued`: the key is not a field of the account's key: its module MAKES it for the
//            job's project, bounded to it (`reaches: "project"`), and `from` names the field of
//            what the module returns
//   needs?:  { seconds?: number, calls?: number, cpuMs?: number }   what a run must be allowed
//            for the job; a clock whose runs cannot give it refuses the job
//   snapshot?: { targetId: string, run(target, ctx): Promise<void>, diagnose(target, message): {cause, impact, prompt} }
//   usage?:    { check(config, ctx): Promise<Alert[]> }
// and taking everything from ctx = { secrets, fetch, now, log, warn }: what ANY clock can hand
// over. The day the clock runs elsewhere than today, no job changes.

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, ProviderError } from "../../stack/contract.mjs";
import { everyModule, hasModule, openModule, ownModule, sheetNamed, shippedNames, whyNot } from "../../stack/modules.mjs";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The capabilities whose modules may bring jobs, and the verb that declares them. */
const BRINGERS = [{ capability: "db", verb: "backupJob" }];

export const INDEX_FILE = "modules.js";
export const MODULES_DIR = "modules";

/** Throws when a job file does not have the form the clock relies on. */
export function assertJobModule(mod, where = "job module") {
  const problems = [];
  if (typeof mod?.provider !== "string" || !mod.provider) problems.push("provider");
  if (typeof mod?.displayName !== "string" || !mod.displayName) problems.push("displayName");
  if (!mod?.secrets || typeof mod.secrets !== "object") problems.push("secrets");
  else {
    for (const [name, s] of Object.entries(mod.secrets)) {
      if (typeof s?.from !== "string" || typeof s?.required !== "boolean") problems.push(`secrets.${name}`);
      else if (s.reaches !== undefined && !["project", "account"].includes(s.reaches)) problems.push(`secrets.${name}.reaches`);
      else if (s.issued !== undefined && typeof s.issued !== "boolean") problems.push(`secrets.${name}.issued`);
      // A key made for one project is bounded to it, and says so.
      else if (s.issued === true && s.reaches !== "project") problems.push(`secrets.${name}: an issued key reaches its project only`);
    }
  }
  if (mod?.needs !== undefined) {
    const ok = mod.needs && typeof mod.needs === "object" && Object.entries(mod.needs).every(([k, v]) => ["seconds", "calls", "cpuMs"].includes(k) && Number.isFinite(v) && v > 0);
    if (!ok) problems.push("needs {seconds?, calls?, cpuMs?}");
  }
  if (!mod?.snapshot && !mod?.usage) problems.push("snapshot or usage");
  if (mod?.snapshot && (typeof mod.snapshot.run !== "function" || typeof mod.snapshot.diagnose !== "function" || typeof mod.snapshot.targetId !== "string")) problems.push("snapshot {targetId, run, diagnose}");
  if (mod?.usage && typeof mod.usage.check !== "function") problems.push("usage {check}");
  if (problems.length) throw new Error(`${where}: not in the form of a clock job (${problems.join(", ")}).`);
  return mod;
}

/** Every module this machine can open that brings jobs: [{capability, provider, dir, declaration}]. */
export async function shippedJobModules(scriptsDir = SCRIPTS) {
  const found = [];
  for (const { capability, verb } of BRINGERS) {
    for (const { dir, module: mod } of await everyModule(capability, { scriptsRoot: scriptsDir })) {
      if (typeof mod[verb] !== "function") continue;
      const declaration = mod[verb]();
      if (!declaration?.entry || !Array.isArray(declaration.files)) continue;
      found.push({ capability, provider: mod.meta.provider, displayName: mod.meta.displayName, secret: mod.meta.secret ?? null, dir, declaration });
    }
  }
  return found;
}

/** Where the module that brings a job says what its backups need: its own sheet. null for a module
 *  that has no folder (a recette's). */
export function backupsSheetOf(mod) {
  return mod?.dir ? `${sheetNamed(mod.dir)}#backups` : null;
}

/** What a database module that brings NO backup job says of its own backups (its
 *  meta.unsupported.backupJob: the provider keeps them itself, or keeps none), or null. */
export async function ownBackupsOf(provider) {
  if (!hasModule("db", provider)) return null;
  const { meta } = (await openModule("db", provider)).module;
  return typeof meta?.unsupported?.backupJob === "string" ? meta.unsupported.backupJob : null;
}

const folderOf = (m) => `${m.capability}-${m.provider}`;

/** Throws when a registry holds the backup of a database whose module brings no program here: a
 *  module of the person's own this computer does not have, or cannot use today. A deployment made
 *  from here would send the clock without it, and those backups would stop. `carries`: whether the
 *  program of a provider is there. What the harness ships is never refused: an update writes it. */
export function refuseWithoutBackups(registry, carries) {
  const named = new Set((registry?.jobs ?? []).filter((j) => j?.kind === "snapshot").flatMap((j) => j.targets ?? []).map((t) => t?.provider).filter(Boolean));
  for (const provider of named) {
    if (shippedNames("db").includes(provider) || carries(provider)) continue;
    const own = ownModule("db", provider);
    const why = own && own.state !== "approved" ? whyNot(own).message : `This computer has no database module named "${provider}" that backs up: it is someone's own, added on another computer.`;
    throw new ProviderError(EXIT.ERROR, `The clock backs up databases kept by "${provider}", and what does it is not here: a deployment made now would stop those backups. ${why} Work on the clock from the computer that has that module, or bring it here. Nothing was deployed.`, { reason: "backup-module-missing", provider });
  }
}
/** Whether a clock's folder holds the program that backs a provider's databases up. */
export const folderCarries = (dir) => (provider) => existsSync(join(dir, MODULES_DIR, folderOf({ capability: "db", provider })));

/** The files the clock's folder must hold for these modules: [{rel, content}], index included.
 *  `defaults`: which provider answers for a target that names none ({db: "<provider>"}): a
 *  target registered before the seam carries no provider. */
export function expectedFiles(modules, defaults = {}) {
  const files = [];
  const imports = [];
  const byCapability = {};
  modules.forEach((m, n) => {
    for (const f of m.declaration.files) files.push({ rel: `${MODULES_DIR}/${folderOf(m)}/${f}`, content: readFileSync(join(m.dir, f), "utf8") });
    imports.push(`import * as m${n} from "./${MODULES_DIR}/${folderOf(m)}/${m.declaration.entry}";`);
    (byCapability[m.capability] ??= []).push(`${JSON.stringify(m.provider)}: m${n}`);
  });
  const db = byCapability.db ?? [];
  const fallback = defaults.db && modules.some((m) => m.capability === "db" && m.provider === defaults.db) ? defaults.db : modules.find((m) => m.capability === "db")?.provider ?? null;
  const index = [
    "// modules.js - GENERATED at each deployment of the clock (scripts/clock/runtime/job-modules.mjs",
    "// of the Hypervibe harness), from the modules the harness ships. Do not edit: it is rewritten.",
    ...imports,
    "",
    `export const DB_JOBS = { ${db.join(", ")} };`,
    "/** Which module answers for a target that names no provider (registered before the seam). */",
    `export const DB_DEFAULT = ${JSON.stringify(fallback)};`,
    "",
  ].join("\n");
  files.push({ rel: INDEX_FILE, content: index });
  return files;
}

/** Why the clock's folder is behind the harness on the jobs side (empty: in step). */
export function jobModulesBehind(dir, files) {
  const reasons = [];
  for (const f of files) {
    const at = join(dir, f.rel);
    if (!existsSync(at)) reasons.push(`${f.rel} is missing`);
    else if (readFileSync(at, "utf8") !== f.content) reasons.push(`${f.rel} is behind the plugin`);
  }
  return reasons;
}

/** Writes what is missing or behind, and removes a module folder the harness no longer ships.
 *  @returns {string[]} what changed (empty: nothing) */
export function syncJobModules(dir, files) {
  const changed = [];
  for (const f of files) {
    const at = join(dir, f.rel);
    if (existsSync(at) && readFileSync(at, "utf8") === f.content) continue;
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, f.content, "utf8");
    changed.push(f.rel);
  }
  const root = join(dir, MODULES_DIR);
  const kept = new Set(files.filter((f) => f.rel.startsWith(`${MODULES_DIR}/`)).map((f) => f.rel.split("/")[1]));
  for (const name of existsSync(root) ? readdirSync(root) : []) {
    if (kept.has(name)) continue;
    rmSync(join(root, name), { recursive: true, force: true });
    changed.push(`${MODULES_DIR}/${name} (removed)`);
  }
  return changed;
}

/** Which database provider answers for a backup's target that names none: a target registered
 *  before targets named their provider, when the harness knew one database provider, the one the
 *  stack's contract keeps as the capability's fallback. Never what the folder the clock is handled
 *  from, nor this machine, resolves today: the update names such a target once and for good, and
 *  it named it after the project of whatever folder it ran from (final review, 4.7). */
export async function defaultProviders() {
  try {
    const { CAPABILITIES } = await import("../../stack/contract.mjs");
    return { db: CAPABILITIES.db?.fallback ?? null };
  } catch {
    return {};
  }
}

/** The databases an ACCOUNT's watch on the clock `clockProvider` reads: the database of the stack
 *  that clock belongs to, never another provider's (3.5.0 beta, 30/11/2026: a clock set up on a
 *  machine that had used another stack watched that stack's database too, and had its account
 *  key copied to the new clock's provider). That stack is the machine's when the machine's
 *  clock is this one, and the stacks this harness ships that pair this clock with a database
 *  (a clock kept after the machine changed stack). An array of database providers, or null when
 *  nothing can tell (every module the harness ships, as before). `home`: recettes. */
export async function watchedDatabases(clockProvider, { home } = {}) {
  const out = new Set();
  try {
    const { resolveProvider } = await import("../../stack/resolve.mjs");
    if (resolveProvider("clock", { projectDir: null, home }).provider === clockProvider) {
      const db = resolveProvider("db", { projectDir: null, home }).provider;
      if (db) out.add(db);
    }
  } catch {}
  try {
    const { PRESETS } = await import("../../stack/preset.mjs");
    for (const preset of Object.values(PRESETS)) {
      const clock = preset.modules?.clock;
      const db = preset.modules?.db;
      // An entry is a provider name, or an object carrying it (with the provider's own options).
      if ((typeof clock === "string" ? clock : clock?.provider) !== clockProvider || !db) continue;
      out.add(typeof db === "string" ? db : db.provider);
    }
  } catch {}
  return out.size ? [...out] : null;
}

/** One call for the scripts of this folder: what the clock's folder must hold, for this machine. */
export async function jobFilesForThisMachine() {
  const modules = await shippedJobModules();
  return { modules, files: expectedFiles(modules, await defaultProviders()) };
}
