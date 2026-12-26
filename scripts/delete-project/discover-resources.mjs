#!/usr/bin/env node
// discover-resources.mjs - Phase 1 of /delete-project, all 17 scans in parallel.
//
// Usage:
//   node discover-resources.mjs --project <name> [--cloudflare-account-id <id>]
//
// Outputs a single JSON object to stdout with the full inventory of every
// piece of cloud infrastructure tied to the project, plus a list of detected
// third-party services (Sentry, PostHog, etc.) that the user needs to clean
// manually. The LLM consumes this JSON directly to build the Phase 2
// presentation + scope question.
//
// Design:
// - Every scan is fault-tolerant: a single failing API call (a provider down,
//   Upstash CLI not installed, etc.) does NOT abort the discovery. The
//   corresponding section gets `{ error: "..." }` instead.
// - No mutations are ever performed here - this script is pure read-only.
// - All scans run via Promise.all so total wall time = max(individual scan).

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, unlinkSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { missingScript } from "../plugin-check.mjs";
import { getSecret, sessionStatus } from "../vault/vault.mjs";
import { runNode } from "../_spawn.mjs";
import { indexLinesFor } from "./_memory-index.mjs";
import { excludeShared, sharedIgnoredReason } from "./_shared-exclusion.mjs";
import { keepRules } from "./_keep-rules.mjs";
import { isInjectedVar } from "../host/contract.mjs";
import { cloudConnection, forgeKeyEntries, isSystemVar, isStripeVar, isUpstashVar, localGitState, noAccountHere, readProjectFacts, referencesUpstash, settleStripeWithoutKey, settleWithoutAccount, stripeSection } from "./_inventory-rules.mjs";
import { resolveConnection } from "../db/connection.mjs";
import { readProjectEnv } from "../storage/project-env.mjs";
import { storageFromEnv, ENV as STORAGE_ENV, ACCESS_ENV as STORAGE_ACCESS_ENV, LEGACY_ENV as STORAGE_LEGACY_ENV } from "../storage/contract.mjs";
import { openDb } from "../db/db.mjs";
import { KEPT_IN as FACADE_KEYS_IN } from "../db/credentials.mjs";
import { manifestApp, openHost, readVars } from "../host/host.mjs";
import { MANIFEST_KIND } from "../host/contract.mjs";
import { EXIT } from "../stack/contract.mjs";
import { resolveProvider } from "../stack/resolve.mjs";
import { pickTargets } from "./_site-targets.mjs";
import { tokenMatches, tokenMatchCount, moreSpecificOwner, normalizeName } from "../_match.mjs";
import { manifestExistant } from "../manifest/locate.mjs";
import { openClock } from "../clock/clock.mjs";
import { projectSecretName } from "../clock/contract.mjs";
import { backupSection, clockAbsent, clockSections, projectJobs } from "./_clock.mjs";
import { repositoryOf, settleRepositoryDeletion, withoutForge } from "./_repository.mjs";
import { backupsOf } from "./_db.mjs";
import { forgeKeys, openForge, remoteOf } from "../forge/forge.mjs";
import { emailSection, zoneSections } from "./_zone.mjs";
import { findFormerStack } from "./_former.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PLUGIN_ROOT = join(__dirname, "..", "..");
const TEMPLATES_DIR = join(PLUGIN_ROOT, "templates", "delete-project");

// ─── args ──────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
function arg(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
}
const PROJECT = arg("--project");
if (!PROJECT) {
  console.error("Usage: node discover-resources.mjs --project <name>");
  process.exit(1);
}
const PROJECT_LOWER = PROJECT.toLowerCase();
// Local project directory: passed by the skill (which detects it), else the
// current working directory. No hardcoded workspace root, so this works on any
// machine/OS (Mac, Windows, Linux).
// Absolute, always: the execution reads this inventory from another working directory, and a
// relative path would point it at another folder (another manifest, or none).
const PROJECT_DIR = resolvePath(arg("--project-dir") || process.cwd());
let CF_ACCOUNT_ID = arg("--cloudflare-account-id") || process.env.CLOUDFLARE_ACCOUNT_ID || "";

// ─── env helpers ───────────────────────────────────────────────────────────
function readUserEnvSync(name) {
  const helper = join(PLUGIN_ROOT, "scripts", "_read-user-env.mjs");
  // Missing, the plugin is damaged: never read as "no such key here" (a deletion would be skipped).
  { const damaged = missingScript(helper); if (damaged) throw new Error(damaged); }
  const r = runNode(helper, [name]);
  if (r.status !== 0) return process.env[name] || "";
  return (r.stdout || "").trim();
}
// "<KEY> missing" read as "the key is not there" when the vault was
// merely locked or expired: the key exists, the vault is asleep (reported on
// 3.1.5). Say which of the two it is, and what to do.
const VAULT_STATUS = (() => { try { return sessionStatus(); } catch { return "unknown"; } })();
function missingKey(name) {
  if (VAULT_STATUS === "unresponsive") {
    return `${name} not read: the vault's tool did not answer in time, the vault is not closed (try again in a moment)`;
  }
  if (VAULT_STATUS !== "unlocked") {
    return `${name} unavailable: the vault is ${VAULT_STATUS} (unlock it with _ensure-vault, then run the inventory again)`;
  }
  return `${name} missing`;
}

// An inventory is never built on a sleeping vault. The database, the storage
// and the clock read their key in the vault through their facade, where a
// closed vault is an answer of its own, never a reason to look elsewhere: with
// the vault locked or expired, each of those sections came back "unknown".
// Ten seconds of scan, a scope nobody could validate, a second scan after the
// unlock (seen on 29/09/2026). Refused at once instead, with the vault's own
// exit codes (2 locked, 3 expired) and nothing written on the standard output.
// A harness that keeps those keys elsewhere than in the vault scans as before.
if ((VAULT_STATUS === "locked" || VAULT_STATUS === "expired") && FACADE_KEYS_IN === "vault") {
  console.error(
    `Refused: the vault is ${VAULT_STATUS}, and the keys it keeps are needed to read what the project has. No inventory was written.\n` +
      "Unlock the vault (_ensure-vault), then run the inventory again.",
  );
  process.exit(VAULT_STATUS === "expired" ? 3 : 2);
}
// A tool that did not answer in time is no closed vault (contract.mjs, SessionStatus): no inventory
// either, since the keys cannot be read now, but a code of its own (9), and nothing to open again.
if (VAULT_STATUS === "unresponsive" && FACADE_KEYS_IN === "vault") {
  console.error(
    "Stopped: the vault's tool did not answer in time, so the keys needed to read what the project has could not be read. No inventory was written.\n" +
      "The vault is NOT closed: do not unlock it again. The computer may be too busy, or its network not there yet: close what weighs on it, then run the inventory again in a moment.",
  );
  process.exit(9);
}

// The keys this file reads itself, once the vault's state is known: read before it, each one made
// the person wait for a tool that does not answer, before the script said so (22/12/2026).
const CLOUDFLARE_API_TOKEN = (() => { try { return getSecret("CLOUDFLARE", "api_token"); } catch { return readUserEnvSync("CLOUDFLARE_API_TOKEN") || readUserEnvSync("CF_API_TOKEN") || process.env.CLOUDFLARE_API_TOKEN || ""; } })();
const STRIPE_SECRET_KEY = readUserEnvSync("STRIPE_SECRET_KEY") || process.env.STRIPE_SECRET_KEY || "";

// ─── shared HTTP helper ────────────────────────────────────────────────────
async function httpJson(url, opts = {}) {
  const res = await fetch(url, opts);
  if (!res.ok) {
    return { __error: `HTTP ${res.status}`, body: await res.text().catch(() => "") };
  }
  return res.json();
}

// ─── 1. The site, at its host (through the host facade) ─────────────────────
// Every site of the account, in every space, every page: a listing that FAILED is an error,
// never "no site" (rule 4 of the host contract). The site the project's manifest records, or
// the one its folder is linked to, is checked at the host by its identifier and its space: it
// is THE site, whatever its name (a deletion once ran on a bare name, in whatever space the
// host's tool was set to, and missed a site living in the account's other space, 2026-09-17).
// Several sites answering to the name are a choice for the person (`ambiguous`), never for this
// script (_site-targets.mjs). The facade is opened once, before the scans: the scan of the
// variables reads through it too.
let hostSt = null;
let hostOpenError = null;
let hostKinds = new Set([MANIFEST_KIND]);
const hostError = (e) => {
  if (e?.code === 2 || e?.code === 3) return `host key unavailable: the vault is ${VAULT_STATUS} (sign in to the host, or unlock the vault with _ensure-vault, then run the inventory again)`;
  return `${e?.message || String(e)}${e?.procedure ? ` (procedure: ${e.procedure})` : ""}`;
};
async function scanHost() {
  if (!hostSt) return { found: false, names: [], projects: [], error: hostError(hostOpenError), ...(noAccountHere(hostOpenError) ? { noAccount: true } : {}) };
  const head = { provider: hostSt.provider, displayName: hostSt.displayName };
  // What designates the site: the manifest, else the folder's link (read here, checked below).
  let pointer = null;
  let from = null;
  let warning = null;
  const recorded = manifestApp(hostSt);
  if (recorded.state === "unreadable") warning = `the project's manifest is unreadable (${recorded.file}): the folder's link alone designates the site`;
  if (recorded.app) {
    pointer = recorded.app;
    from = "manifest";
  } else {
    const link = typeof hostSt.module.localLink === "function" ? hostSt.module.localLink(PROJECT_DIR) : null;
    if (link) {
      pointer = link;
      from = "link";
    }
  }
  let apps;
  try {
    apps = await hostSt.module.listApps();
  } catch (e) {
    return { ...head, found: false, names: [], projects: [], error: hostError(e), ...(pointer ? { designated: { id: pointer.id, from, status: "unknown" } } : {}), ...(noAccountHere(e) ? { noAccount: true } : {}) };
  }
  let designated = null;
  if (pointer?.id) {
    const listed = apps.find((a) => a.id === pointer.id);
    if (listed) designated = { id: pointer.id, from, status: "found", app: listed };
    else {
      try {
        const app = await hostSt.module.findApp({ id: pointer.id, scope: pointer.scope ?? null });
        designated = { id: pointer.id, from, status: "found", app: { id: app.id, name: app.name, scope: app.scope ?? null, space: null } };
      } catch (e) {
        designated = e?.code === EXIT.NOT_FOUND ? { id: pointer.id, from, status: "missing" } : { id: pointer.id, from, status: "unknown", reason: hostError(e) };
      }
    }
  }
  const pick = pickTargets({ name: PROJECT_LOWER, designated, apps });
  return {
    ...head,
    found: pick.targets.length > 0,
    projects: pick.targets,
    ambiguous: pick.ambiguous,
    ...(pick.nameMismatch ? { nameMismatch: true } : {}),
    ...(pick.homonyms.length ? { homonyms: pick.homonyms } : {}),
    ...(designated
      ? { designated: { id: designated.id, from: designated.from, status: designated.status, ...(designated.app ? { name: designated.app.name } : {}), ...(designated.reason ? { reason: designated.reason } : {}) } }
      : {}),
    // Every site name of the account: the ownership pass reads them.
    names: [...new Set(apps.map((a) => normalizeName(a.name)))],
    ...(warning ? { warning } : {}),
  };
}

// ─── 2. The project's database (through the database facade) ────────────────
// Every database of the account is read, by the module the project chose: `allNames`
// feeds the ownership post-pass with ALL the names (a search by name only returned the
// look-alikes, so a sibling project with an unrelated name never protected its resources),
// and `all` lets the manifest pass find a declared database by its id without another call.
// A lookup that FAILED is an error, never "nothing to delete" (rule 5 of the contract).
let dbKinds = new Set(["db-database"]);
async function scanDatabase() {
  try {
    const db = await openDb({ projectDir: PROJECT_DIR });
    dbKinds = new Set(["db-database", ...(db.module.meta.manifest?.kinds ?? [])]);
    const { databases, organisation } = await db.module.listDatabases();
    const all = databases.map((d) => ({ id: d.id, name: d.name, region: d.residency, createdAt: d.createdAt ?? null }));
    const projects = all.filter((p) => tokenMatches(PROJECT_LOWER, p.name));
    const allNames = all.map((p) => p.name);
    if (projects.length === 0) return { found: false, provider: db.provider, allNames, all, organisation };
    // The copies its backup keeps apart from it go with it (decision of 21/11/2026): each one's
    // place and volume, shown to the person before the scope is chosen (_db.mjs).
    for (const p of projects) Object.assign(p, await backupsOf(db.module, p));
    return { found: true, provider: db.provider, allNames, all, organisation, projects };
  } catch (e) {
    if (e?.code === 2 || e?.code === 3) return { found: false, error: `database key unavailable: the vault is ${VAULT_STATUS} (unlock it with _ensure-vault, then run the inventory again)` };
    if (e?.code === 7) return { found: false, error: `database key missing (${e.message})`, ...(noAccountHere(e) ? { noAccount: true } : {}) };
    return { found: false, error: e?.message || String(e) };
  }
}

// ─── 3. Cloudflare Workers an earlier version left ─────────────────────────
// Before the shared clock (2.5), /add-cron and the Cloudflare variant of /add-automation made a
// Worker per project. No module owns them any more: they are read on the account by their name,
// shown one by one, and kept unless the person names them (lot 8, decision D2).
async function scanWorkers() {
  if (!CLOUDFLARE_API_TOKEN) {
    return MANIFEST_RESOURCES.some((r) => r.kind === "cf-worker")
      ? { found: false, error: missingKey("CLOUDFLARE_API_TOKEN") }
      : { found: false, skipped: "no Cloudflare key on this machine, and the project's manifest records no Worker" };
  }
  if (!CF_ACCOUNT_ID) return { found: false, error: CF_ACCOUNT_UNCHOSEN ?? "the Cloudflare account could not be determined" };
  try {
    const data = await httpJson(
      `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/workers/scripts`,
      { headers: { Authorization: `Bearer ${CLOUDFLARE_API_TOKEN}` } },
    );
    if (data.__error) return { found: false, error: data.__error };
    const workers = (data.result || []).filter((s) => tokenMatches(PROJECT_LOWER, s.id));
    return { found: workers.length > 0, keptUnlessNamed: true, workers: workers.map((w) => ({ id: w.id, modifiedOn: w.modified_on })) };
  } catch (e) {
    return { found: false, error: String(e) };
  }
}

// ─── 4. Storage, through the storage facade ─────────────────────────────────
// scripts/storage/storage.mjs lists the account's buckets in every residency and keeps as
// the project's only those its manifest declares, its environment names, or that carry
// the name /add-storage gives. A bucket whose name only RESEMBLES the project's is set
// apart in `similar`, never on the deletion list: deleting "bistro" once listed
// "bistro-chic-assets" (storage lot, 18/09/2026). A bucket the manifest declares shared
// lands in `excluded`. The bucket of the database's weekly exports is the project's, said apart in
// `exports`, with the key they are written with (revue finale, 2.4): it is not on the deletion list
// of the files; it goes with the database, under the database's backup answer (decision 19 of the
// pass before lot 9). A lookup that fails is an `error`, never an empty result.
let storageKinds = ["storage-bucket"];
async function scanStorage() {
  try {
    const storageFacade = await import("../storage/storage.mjs");
    const st = await storageFacade.openStorage({ projectDir: PROJECT_DIR });
    storageKinds = ["storage-bucket", ...(st.module.meta.manifest?.kinds ?? [])];
    const inv = await storageFacade.inventory(st, { project: PROJECT });
    return {
      found: inv.buckets.length > 0,
      provider: st.provider,
      displayName: st.displayName,
      projectDir: PROJECT_DIR,
      kinds: storageKinds,
      manifest: inv.manifest,
      buckets: inv.buckets.map((b) => ({
        name: b.name,
        residency: b.residency,
        why: b.why,
        objectCount: b.objectCount ?? null,
        sizeBytes: b.bytes ?? null,
        ...(b.countError ? { countError: b.countError } : {}),
      })),
      similar: inv.similar.map((b) => ({ name: b.name, residency: b.residency })),
      excluded: inv.excluded.map((b) => ({ name: b.name, residency: b.residency, excludedReason: b.why })),
      missing: inv.missing,
      exports: (inv.exports ?? []).map((b) => ({
        name: b.name,
        residency: b.residency,
        why: b.why,
        objectCount: b.objectCount ?? null,
        sizeBytes: b.bytes ?? null,
        ...(b.key ? { key: b.key } : {}),
      })),
    };
  } catch (e) {
    return { found: false, buckets: [], error: e.message, ...(e.code ? { code: e.code } : {}), ...(noAccountHere(e) ? { noAccount: true } : {}) };
  }
}

// ─── 5. The zone, the routing of addresses and the email sender (_zone.mjs) ───────
// Through their facades (lot 8, decision D2): what the manifest records, by identifier, and what an
// earlier version left unrecorded, guessed from the project's name in every zone of the account.
// Shown one by one, kept unless the person names it. The manifest's entries are read once, here.
function manifestResources() {
  try {
    const file = manifestExistant(PROJECT_DIR);
    return file ? (JSON.parse(readFileSync(file, "utf8")).resources ?? []) : [];
  } catch {
    return [];
  }
}
const MANIFEST_RESOURCES = manifestResources();

// ─── 6. The project's jobs on the clock (clock facade), with the legacy db-backup worker ───
// The project's backups, scheduled routes and reminders, as its clock carries them (rule 6 of
// scripts/clock/contract.mjs: they leave with the project), read ONCE through the facade and
// sorted by _clock.mjs for the three scans below. The facade is opened before the parallel
// batch with its key read at once (eager): a vault read is synchronous and slow, and in the
// middle of the other requests it makes their timers expire. The standalone backup worker of
// versions before 2.5 is still looked at, by its own file.
let clockSt = null;
let clockOpenError = null;
let clockRead = null;

// Whether the project's own manifest chooses its clock (_clock.mjs, clockAbsent).
const CLOCK_CHOSEN = (() => {
  try {
    return resolveProvider("clock", { projectDir: PROJECT_DIR }).source === "project";
  } catch {
    return true;
  }
})();

function readClockJobs() {
  clockRead ??= (async () => {
    if (!clockSt) return { error: clockOpenError?.message ?? "no clock", absent: clockAbsent(clockOpenError?.code ?? EXIT.NOT_CONFIGURED, { chosenByProject: CLOCK_CHOSEN }) };
    try {
      // Read whole, then asked again by the project's name (_clock.mjs, projectJobs).
      const jobs = projectJobs(await clockSt.module.jobs({}), await clockSt.module.jobs({ project: PROJECT_LOWER }));
      return { jobs, sections: clockSections(jobs, PROJECT_LOWER) };
    } catch (e) {
      return { error: e?.message || String(e), absent: clockAbsent(e?.code, { chosenByProject: CLOCK_CHOSEN }) };
    }
  })();
  return clockRead;
}

/** A section the clock could not be read for: nothing found, and why when it is not simply
 *  that this machine holds no clock. */
const unread = (c, extra = {}) => ({ found: false, ...(c.absent ? {} : { error: c.error }), ...extra, source: "clock" });

/** The standalone backup worker of versions before 2.5, when this machine still holds its folder.
 *  Null when it does not, which is the case of nearly every machine: that is not a failed scan. */
function scanDbBackupLegacy() {
  const wranglerToml = join(homedir(), ".db-backup-worker", "wrangler.toml");
  if (!existsSync(wranglerToml)) return null;
  try {
    const content = readFileSync(wranglerToml, "utf8");
    // Extract BACKUP_TARGETS JSON and find this project
    const targetsMatch = content.match(/BACKUP_TARGETS\s*=\s*'(\[[^']+\])'/);
    if (!targetsMatch) return { isTarget: false, error: "BACKUP_TARGETS not parseable", source: "db-backup-worker" };
    const targets = JSON.parse(targetsMatch[1]);
    const entry = targets.find((t) => t.name.toLowerCase() === PROJECT_LOWER);
    return entry
      ? { isTarget: true, entry, totalTargets: targets.length, source: "db-backup-worker" }
      : { isTarget: false, totalTargets: targets.length, source: "db-backup-worker" };
  } catch (e) {
    return { isTarget: false, error: String(e), source: "db-backup-worker" };
  }
}

async function scanDbBackup() {
  // A backup the project's manifest records is known to the project, clock or not: on a machine
  // without a clock it stays unknown, never "no backup" (the corrective 3.4.17, reported in R7c).
  return backupSection(await readClockJobs(), scanDbBackupLegacy(), { recorded: MANIFEST_RESOURCES.some((r) => r.kind === "db-backup") });
}

// ─── 6b. Scheduled routes on the clock ─────────────────────────────────────
async function scanCronPings() {
  const c = await readClockJobs();
  return c.sections?.cronJobs ?? unread(c, { secretName: projectSecretName(PROJECT_LOWER) });
}

// ─── 6c. Reminders on the clock ────────────────────────────────────────────
// The dates the clock reminds of for this project (a database's connection, the storage
// keys): each goes with the credential it is about.
async function scanReminders() {
  const c = await readClockJobs();
  return c.sections?.reminders ?? unread(c);
}

// ─── 8. Stripe webhooks + products ─────────────────────────────────────────
async function scanStripe() {
  if (!STRIPE_SECRET_KEY) return { found: false, error: "STRIPE_SECRET_KEY missing" };
  const auth = Buffer.from(`${STRIPE_SECRET_KEY}:`).toString("base64");
  const headers = { Authorization: `Basic ${auth}` };
  try {
    const [webhooks, products] = await Promise.all([
      httpJson("https://api.stripe.com/v1/webhook_endpoints?limit=100", { headers }),
      httpJson("https://api.stripe.com/v1/products?limit=100", { headers }),
    ]);
    return stripeSection(webhooks, products, (text) => tokenMatches(PROJECT_LOWER, text));
  } catch (e) {
    return { webhooksFound: false, productsFound: false, error: String(e) };
  }
}

// ─── 9. Upstash (read ~/.upstash.json for creds) ───────────────────────────
async function scanUpstash() {
  const credsPath = join(homedir(), ".upstash.json");
  // No account on this machine: said as such (`noAccount`), and settled once the project's
  // references are read (D5 of the pass before lot 9, _inventory-rules.mjs).
  if (!existsSync(credsPath)) return { found: false, error: "~/.upstash.json missing", noAccount: true };
  try {
    const creds = JSON.parse(readFileSync(credsPath, "utf8"));
    if (!creds.email || !creds.apiKey) return { found: false, error: "invalid creds file" };
    const auth = Buffer.from(`${creds.email}:${creds.apiKey}`).toString("base64");
    const data = await httpJson("https://api.upstash.com/v2/redis/databases", {
      headers: { Authorization: `Basic ${auth}` },
    });
    if (data.__error) return { found: false, error: data.__error };
    const dbs = (Array.isArray(data) ? data : []).filter((d) => tokenMatches(PROJECT_LOWER, d.database_name || ""));
    return { found: dbs.length > 0, databases: dbs.map((d) => ({ id: d.database_id, name: d.database_name })) };
  } catch (e) {
    return { found: false, error: String(e) };
  }
}

// ─── 11. Env vars scan (the host + local .env) + third-party detection ─────
// The names (never the values) of the variables the site's production gave: what points to a
// service, for the settling at the end (the corrective 3.4.17, reported in R7c).
const PRODUCTION_VAR_NAMES = new Set();
async function scanEnvVars(localDirPath) {
  const knownVarsPath = join(TEMPLATES_DIR, "known-env-vars.json");
  const servicesPath = join(TEMPLATES_DIR, "third-party-services.json");
  // The variables the site's host sets itself are declared by its module, never third parties. The
  // email senders' variables are named by their modules (S33: the list kept here named a sender's
  // address variable that nothing writes, and missed the one /add-email writes).
  const { shippedProviders: senders } = await import("../email/email.mjs");
  const senderVars = (await senders()).flatMap(({ meta }) => [meta.env?.key, ...(Array.isArray(meta.env?.projectKey) ? meta.env.projectKey : []), meta.env?.sender, meta.env?.senderName, ...(meta.detect?.env ?? [])]).filter(Boolean);
  // The storage's variables are named by its contract (12/2026: the six S3_* that /add-storage
  // writes were listed as a possible third-party service, the list kept here naming only the
  // older R2_* ones).
  const storageVars = [STORAGE_ENV, STORAGE_ACCESS_ENV, STORAGE_LEGACY_ENV].flatMap((names) => Object.values(names)).filter(Boolean);
  const knownVars = [...JSON.parse(readFileSync(knownVarsPath, "utf8")).vars, ...(hostSt?.module.meta.injectedEnv ?? []), ...storageVars, ...senderVars];
  const knownSet = new Set(knownVars);
  // The person's own shared accounts first (~/.hypervibe/delete-project-keep.json): their
  // choice to keep one wins over the generic entry of the same service. Then the key of each
  // forge the harness ships, drawn from its module (lot 7, 7c), then the catalogue.
  const catalogue = JSON.parse(readFileSync(servicesPath, "utf8"));
  const servicesList = [...keepRules(), ...forgeKeyEntries(await forgeKeys(), catalogue.forgeKey), ...catalogue.services];

  // The names of the production variables at the site's host, through its facade (the values
  // are read by the host's own tool in a temporary folder outside the project, never kept).
  let envVarNames = new Set();
  const sources = [];
  if (localDirPath && existsSync(localDirPath)) {
    if (hostSt) {
      try {
        const { values, unreadable } = await readVars(hostSt, "production");
        for (const k of [...Object.keys(values), ...unreadable]) {
          envVarNames.add(k);
          PRODUCTION_VAR_NAMES.add(k);
        }
        sources.push("host-production");
      } catch {
        // Fall back to the local .env only.
      }
    }
    // Also parse local .env if present (might have what the host does not)
    const localEnv = join(localDirPath, ".env");
    if (existsSync(localEnv)) {
      const content = readFileSync(localEnv, "utf8");
      for (const line of content.split("\n")) {
        const m = line.match(/^([A-Z_][A-Z0-9_]*)\s*=/);
        if (m) envVarNames.add(m[1]);
      }
      sources.push("local-.env");
    }
  }

  // Variables the host and the build tools inject by themselves are never a
  // service the project is connected to: set aside before the diff, by prefix
  // (the rule is in _inventory-rules.mjs).
  // Diff with whitelist
  const allVars = [...envVarNames].filter((v) => !isSystemVar(v)).sort();
  const unknown = allVars.filter((v) => !knownSet.has(v) && !isInjectedVar(hostSt?.module.meta, v));

  // Match unknown vars against third-party services lookup
  const thirdParty = [];
  const matched = new Set();
  for (const svc of servicesList) {
    const re = new RegExp(svc.pattern);
    for (const v of unknown) {
      if (re.test(v) && !matched.has(v)) {
        matched.add(v);
        thirdParty.push({ envVar: v, ...svc });
      }
    }
  }
  // Anything left in unknown that didn't match a known service pattern
  const trulyUnknown = unknown.filter((v) => !matched.has(v));

  return {
    sources,
    allVarsCount: allVars.length,
    hypervibeStackCount: allVars.filter((v) => knownSet.has(v)).length,
    thirdPartyDetected: thirdParty,
    unknownUnclassified: trulyUnknown,
    // Special signal: AUTH_GOOGLE_ID present = OAuth Google client to clean manually
    hasGoogleOAuth: envVarNames.has("AUTH_GOOGLE_ID"),
    hasGitHubOAuth: envVarNames.has("AUTH_GITHUB_ID"),
    // The project references Stripe: read by the Stripe section below, to tell
    // "no Stripe here" from "its webhooks could not be listed".
    hasStripe: [...envVarNames].some(isStripeVar),
    // The same for Upstash, read by its section (D5).
    hasUpstash: [...envVarNames].some(isUpstashVar),
  };
}

// ─── 12. Local dir + package.json deps ─────────────────────────────────────
function scanLocalDir() {
  const path = PROJECT_DIR;
  if (!existsSync(path)) return { exists: false, path };
  const pkgJsonPath = join(path, "package.json");
  let deps = [];
  if (existsSync(pkgJsonPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
      deps = [
        ...Object.keys(pkg.dependencies || {}),
        ...Object.keys(pkg.devDependencies || {}),
      ];
    } catch {}
  }
  // Where its code stands in git: what a deletion of the folder would take with it (the corrective
  // 3.4.16, reported in R5c).
  let git;
  try {
    git = localGitState(path, spawnSync);
  } catch (e) {
    git = { repo: null, error: String(e?.message ?? e) };
  }
  return { exists: true, path, dependencies: deps, git };
}

// ─── 13. Memory files (Claude project memory) ──────────────────────────────
function scanMemory() {
  // Scan every Claude project memory dir (~/.claude/projects/*/memory) instead
  // of assuming a fixed workspace slug, so this works on any machine/OS. Each
  // match stores its full path so execute-deletions acts without re-deriving it.
  const projectsRoot = join(homedir(), ".claude", "projects");
  if (!existsSync(projectsRoot)) return { files: [], scanned: 0 };
  const matches = [];
  let scanned = 0;
  try {
    for (const slug of readdirSync(projectsRoot)) {
      const memDir = join(projectsRoot, slug, "memory");
      if (!existsSync(memDir)) continue;
      let mdFiles;
      try { mdFiles = readdirSync(memDir).filter((f) => f.endsWith(".md")); } catch { continue; }
      for (const f of mdFiles) {
        scanned++;
        let content = "";
        try { content = readFileSync(join(memDir, f), "utf8"); } catch { continue; }
        // Word-boundary matching with _ normalized to -, so the memory slug
        // convention (project_bistro_chic.md) matches the project bistro-chic
        // without "bistro" claiming it.
        const fileMatch = tokenMatches(PROJECT_LOWER, f);
        const contentMentions = tokenMatchCount(PROJECT_LOWER, content);
        if (fileMatch || contentMentions > 0) {
          matches.push({
            filename: f,
            dir: memDir,
            path: join(memDir, f),
            isProjectSpecific: fileMatch,
            mentionsCount: contentMentions,
          });
        }
      }
    }
  } catch (e) {
    return { files: [], error: String(e) };
  }
  return { files: matches, scanned };
}

// ─── 14. The repository, at the project's forge ───────────────────────────
// The one the manifest declares, else the one the folder pushes to, through the forge's facade; a
// read that failed said as such, never "no repository" (_repository.mjs). The forge's kinds (the
// neutral one and those its module wrote before the seam) protect it when declared shared.
let repositoryKinds = new Set();
let repositoryForge = null;
async function scanRepository() {
  let declared = [];
  let manifestRead = true;
  try {
    const fichier = manifestExistant(PROJECT_DIR);
    if (fichier) declared = JSON.parse(readFileSync(fichier, "utf8")).resources ?? [];
  } catch {
    /* unreadable: nothing declared, the folder designates it */
    manifestRead = false;
  }
  // A project that has no forge (its host builds the site from this machine, nothing declared, no
  // remote): no forge is opened, nothing is looked for, nothing is asked (decision of 21/11/2026).
  const git = local.exists ? local.git : null;
  const none = manifestRead ? withoutForge({ selfBuilds: hostSt?.selfBuilds === true, declared, remotes: git?.repo === false ? [] : git?.remotes ?? null }) : null;
  if (none) return none;
  let forge;
  try {
    forge = await openForge({ projectDir: PROJECT_DIR });
  } catch (e) {
    return { exists: false, error: `the project's forge could not be opened: ${String(e?.message ?? e).slice(0, 200)}` };
  }
  repositoryForge = forge;
  repositoryKinds = new Set(["repository", ...(forge.module.meta.manifest?.kinds ?? [])]);
  return repositoryOf({ project: PROJECT, forge, declared, origin: remoteOf(PROJECT_DIR) });
}

// ─── orchestrator ──────────────────────────────────────────────────────────
const startedAt = Date.now();
const local = scanLocalDir();
const memory = scanMemory();

// Cloudflare account id, for the Workers an earlier version left (section 3): --cloudflare-account-id
// or CLOUDFLARE_ACCOUNT_ID, else the account the zone host's facade acts on when that host is
// Cloudflare (the one recorded for this machine, rule 2 of the dns contract), else the token's only
// account. Never the first of several (S5): the Workers scan then says it cannot choose, and how to
// name the account.
let CF_ACCOUNT_UNCHOSEN = null;
async function resolveCfAccountId() {
  if (CF_ACCOUNT_ID || !CLOUDFLARE_API_TOKEN) return;
  try {
    const { account, openDns } = await import("../dns/dns.mjs");
    const zoneHost = await openDns({ projectDir: PROJECT_DIR });
    if (zoneHost.provider === "cloudflare") {
      CF_ACCOUNT_ID = (await account(zoneHost)).account?.id ?? "";
      return;
    }
  } catch (e) {
    if (Array.isArray(e?.accounts)) {
      CF_ACCOUNT_UNCHOSEN = `${e.message} Or name it here: --cloudflare-account-id <id>.`;
      return;
    }
    // The zone host could not tell: the token's own list decides below.
  }
  const data = await httpJson("https://api.cloudflare.com/client/v4/accounts?per_page=50", {
    headers: { Authorization: `Bearer ${CLOUDFLARE_API_TOKEN}` },
  });
  const list = Array.isArray(data?.result) ? data.result : [];
  if (list.length === 1) CF_ACCOUNT_ID = list[0].id;
  else if (list.length > 1) CF_ACCOUNT_UNCHOSEN = `the Cloudflare token sees ${list.length} accounts (${list.map((a) => `${a.name} [${a.id}]`).join(", ")}): name the one to read with --cloudflare-account-id <id>, never guessed`;
}
await resolveCfAccountId();

// The clock's key is read here, before the parallel batch (eager).
try {
  clockSt = await openClock({ projectDir: PROJECT_DIR, eager: true });
} catch (e) {
  clockOpenError = e;
}

try {
  hostSt = await openHost({ projectDir: PROJECT_DIR });
  hostKinds = new Set([MANIFEST_KIND, ...(hostSt.module.meta.manifest?.kinds ?? [])]);
} catch (e) {
  hostOpenError = e;
}

// The zone's two sections come from one reading of the zone host (_zone.mjs).
const zoneScan = zoneSections({ project: PROJECT, projectDir: PROJECT_DIR, resources: MANIFEST_RESOURCES });

const [
  host,
  dbScan,
  workers,
  storage,
  dns,
  dbBackup,
  cronJobs,
  reminders,
  stripe,
  upstash,
  emailRouting,
  email,
  envVars,
  repository,
] = await Promise.all([
  scanHost(),
  scanDatabase(),
  scanWorkers(),
  scanStorage(),
  zoneScan.then((z) => z.dns),
  scanDbBackup(),
  scanCronPings(),
  scanReminders(),
  scanStripe(),
  scanUpstash(),
  zoneScan.then((z) => z.emailRouting),
  emailSection({ projectDir: PROJECT_DIR, resources: MANIFEST_RESOURCES }),
  scanEnvVars(local.exists ? local.path : null),
  scanRepository(),
]);

// ─── ownership post-pass (precision guard) ─────────────────────────────────
// Word-boundary matching alone still confuses sibling projects sharing a
// prefix: deleting "bistro" must not sweep up "bistro-chic-db". Build the set
// of OTHER known project names (the clock's registry, sibling directories,
// database and site lists) and re-attribute every matched resource to the
// most specific owner. Claimed items move to a per-section `excluded` array
// (reported to the user, never deleted). The shared background workers are
// excluded by name whatever the project is called.
function collectSiblingDirs() {
  const out = [];
  try {
    const parent = dirname(PROJECT_DIR);
    if (!parent || parent === PROJECT_DIR) return out;
    for (const e of readdirSync(parent, { withFileTypes: true })) {
      if (out.length >= 300) break;
      if (!e.isDirectory()) continue;
      const n = normalizeName(e.name);
      if (n === PROJECT_LOWER || !/^[a-z0-9][a-z0-9-]*$/.test(n)) continue;
      out.push(n);
    }
  } catch {}
  return out;
}

/** The other projects the clock carries jobs for (read once, by the scans above). */
async function collectRegistryProjects() {
  const c = await readClockJobs();
  return (c.jobs ?? []).map((j) => j.project).filter(Boolean);
}

/** The workers the plugin itself keeps on the account (the clock's own, and the standalone ones
 *  an earlier version left): never part of a project's inventory. Named by the clock's module
 *  (ownResources: no key, no network, so a closed vault does not hide them); the names every
 *  version used stay as a floor when the clock cannot be opened at all. */
async function sharedWorkerNames() {
  const names = new Set(["hypervibe-jobs", "db-backup", "db-backup-worker", "quota-monitor", "cron-dispatcher"]);
  try {
    const st = clockSt ?? (await openClock({ projectDir: PROJECT_DIR }));
    for (const r of st.module.ownResources?.() ?? []) if (r.kind === "cf-worker") names.add(String(r.name).toLowerCase());
  } catch {
    // The floor above holds.
  }
  return names;
}

const ownerCandidates = [...new Set(
  [...(await collectRegistryProjects()), ...collectSiblingDirs(), ...(dbScan.allNames || []), ...(host.names || [])]
    .map(normalizeName)
    .filter((n) => n && n !== PROJECT_LOWER),
)];

function partitionOwned(items, stringsOf) {
  const kept = [];
  const excluded = [];
  for (const it of items || []) {
    const matched = stringsOf(it).filter((s) => s && tokenMatches(PROJECT_LOWER, s));
    // Keep when at least one matching string is NOT claimed by a more
    // specific project (a resource genuinely derived from this project).
    const unclaimed = matched.length === 0 || matched.some((s) => !moreSpecificOwner(PROJECT_LOWER, s, ownerCandidates));
    if (unclaimed) {
      kept.push(it);
    } else {
      excluded.push({ ...it, excludedReason: `belongs to project "${moreSpecificOwner(PROJECT_LOWER, matched[0], ownerCandidates)}"` });
    }
  }
  return { kept, excluded };
}

function applyOwnership(section, listKey, stringsOf, foundKey = "found") {
  if (!section || !Array.isArray(section[listKey])) return;
  const { kept, excluded } = partitionOwned(section[listKey], stringsOf);
  section[listKey] = kept;
  if (excluded.length) section.excluded = [...(section.excluded || []), ...excluded];
  section[foundKey] = kept.length > 0;
}

// Shared background workers are NEVER part of a project inventory, even when
// the project name overlaps ("hypervibe" vs "hypervibe-jobs").
if (workers && Array.isArray(workers.workers)) {
  const shared = await sharedWorkerNames();
  const kept = [];
  for (const w of workers.workers) {
    if (shared.has((w.id || "").toLowerCase())) {
      workers.excluded = [...(workers.excluded || []), { ...w, excludedReason: "shared Hypervibe infrastructure (never deleted here)" }];
    } else {
      kept.push(w);
    }
  }
  workers.workers = kept;
  workers.found = kept.length > 0;
}

applyOwnership(dbScan, "projects", (p) => [p.name]);
applyOwnership(workers, "workers", (w) => [w.id]);
// A record or an address the manifest records is the project's, whatever a sibling project's name says.
applyOwnership(dns, "records", (r) => (r.declared ? [] : [r.name, r.content]));
if (dns && Array.isArray(dns.zones)) dns.found = dns.zones.some((z) => z.found) || (dns.records ?? []).length > 0;
applyOwnership(emailRouting, "rules", (r) => (r.declared ? [] : [r.address, r.to]));
applyOwnership(stripe, "webhooks", (w) => [w.url], "webhooksFound");
applyOwnership(stripe, "products", (p) => [p.name], "productsFound");
applyOwnership(upstash, "databases", (d) => [d.name]);

// Memory: a file whose name matches a MORE specific project is not ours.
if (memory && Array.isArray(memory.files)) {
  for (const f of memory.files) {
    const owner = f.isProjectSpecific ? moreSpecificOwner(PROJECT_LOWER, f.filename, ownerCandidates) : null;
    if (owner) {
      f.isProjectSpecific = false;
      f.note = `filename matches project "${owner}" better - left for review`;
    }
  }
  // The index lines the deletion will remove: those whose link points to a
  // file that will be deleted, and only those. Listed here so that the user
  // sees them before confirming, with everything else (3.1.7).
  memory.indexLines = [];
  const byDir = new Map();
  for (const f of memory.files) {
    if (!f.isProjectSpecific || !f.dir) continue;
    if (!byDir.has(f.dir)) byDir.set(f.dir, []);
    byDir.get(f.dir).push(f.filename);
  }
  for (const [dir, names] of byDir) {
    const idx = join(dir, "MEMORY.md");
    if (!existsSync(idx)) continue;
    try {
      for (const line of indexLinesFor(readFileSync(idx, "utf8").split("\n"), names)) memory.indexLines.push({ dir, line });
    } catch {}
  }
}

// ─── Resource manifest reconciliation ──────────────────────────────────────
// `.hypervibe/resources.json` is written by the add-* skills at provisioning
// time: the DECLARED identities of what this project owns. The scans above
// filter by NAME similarity, so a declared resource named nothing like the
// project never even enters the inventory - it must be verified by its exact
// identifier and INJECTED. Conversely, a declared `shared` resource must
// never be offered for deletion, whatever its name matches.
async function existsHttp(url, headers) {
  try {
    const res = await fetch(url, { headers });
    return { ok: res.ok, status: res.status };
  } catch (e) {
    return { ok: false, status: 0, error: String(e) };
  }
}
async function reconcileManifest() {
  let manifest = null;
  try {
    // Walk-up lookup, same rule as the writers: one manifest per repository,
    // at its root - being aimed one level below must not hide it.
    const fichier = manifestExistant(PROJECT_DIR);
    if (fichier) manifest = JSON.parse(readFileSync(fichier, "utf8"));
  } catch {
    /* unreadable: nothing declared */
  }
  if (!manifest || !Array.isArray(manifest.resources) || manifest.resources.length === 0) {
    return { found: false };
  }
  const out = {
    found: true,
    file: ".hypervibe/resources.json",
    // What each declared resource became: "seen-in-scan", "injected" (verified
    // by id and added to the inventory), "missing" (verified gone), "shared"
    // (excluded from deletion), "unverified" (no way to check - present the
    // declaration itself to the human).
    resources: [],
  };
  const mark = (arr, pred) => {
    const hit = (arr || []).find(pred);
    if (hit) {
      hit.declared = true;
      return true;
    }
    return false;
  };
  const cfHeaders = { Authorization: `Bearer ${CLOUDFLARE_API_TOKEN}` };
  for (const r of manifest.resources) {
    const entry = { ...r };
    // A project's own registration on the shared clock marked shared by mistake stays in the
    // deletion (sharedIgnoredReason): the clock would otherwise keep working for a gone project.
    const ignored = sharedIgnoredReason(r, manifest.resources, { dbKinds });
    if (ignored) entry.sharedIgnored = ignored;
    if (r.shared && !ignored) {
      entry.status = "shared";
      // A declared shared resource found by a name scan leaves the deletion
      // inventory, whatever its kind (only workers until 18/09/2026, five kinds
      // of thirteen until 3.2.6). A shared bucket never enters it: the storage
      // facade sets it apart itself. Every section a sharing rule reads is handed
      // over: test-security-claims.mjs checks it against the rules themselves.
      excludeShared({ host, db: dbScan, workers, dns, dbBackup, cronJobs, stripe, upstash, emailRouting, email, repository }, r, { dbKinds, hostKinds, repositoryKinds, project: PROJECT_LOWER });
      out.resources.push(entry);
      continue;
    }
    let status = null;
    try {
      if (dbKinds.has(r.kind)) {
        if (mark(dbScan && dbScan.projects, (p) => (r.id && p.id === r.id) || (r.name && p.name === r.name))) {
          status = "seen-in-scan";
        } else if (r.id && Array.isArray(dbScan?.all)) {
          // Declared in the manifest but not matched by name (renamed since): found by its id
          // in the list the scan already read.
          const d = dbScan.all.find((p) => p.id === r.id);
          if (d) {
            (dbScan.projects ||= []).push({ ...d, declared: true, foundVia: "manifest" });
            dbScan.found = true;
            status = "injected";
          } else if (!dbScan.error) {
            // The list was read and does not hold it: gone, never "unverified" (29/11/2026:
            // this branch read a property of nothing and fell in the catch).
            status = "missing";
          }
        }
      } else if (storage && Array.isArray(storage.kinds) && storage.kinds.includes(r.kind)) {
        // The storage facade has already read the manifest: a declared bucket is in its
        // list, or said missing from the account. A failed lookup leaves it unverified.
        if (!storage.error) {
          if ((storage.buckets || []).some((b) => b.name === r.name)) {
            const hit = storage.buckets.find((b) => b.name === r.name);
            hit.declared = true;
            status = "seen-in-scan";
          } else if ((storage.missing || []).some((m) => m.name === r.name)) {
            status = "missing";
          }
        }
      } else if (r.kind === "cf-worker") {
        if (mark(workers && workers.workers, (w) => (w.id || "").toLowerCase() === String(r.name || "").toLowerCase())) {
          status = "seen-in-scan";
        } else if (r.name && CLOUDFLARE_API_TOKEN && CF_ACCOUNT_ID) {
          const probe = await existsHttp(
            `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/workers/services/${encodeURIComponent(r.name)}`,
            cfHeaders,
          );
          if (probe.ok) {
            (workers.workers ||= []).push({ id: r.name, declared: true, foundVia: "manifest" });
            workers.found = true;
            status = "injected";
          } else if (probe.status === 404) {
            status = "missing";
          }
        }
      } else if (r.kind === "dns-zone") {
        // Read by the zone host's facade (_zone.mjs): there, or said gone after a read that worked.
        const z = (dns?.zones ?? []).find((x) => x.declared && x.name === String(r.name ?? "").trim().toLowerCase().replace(/\.$/, ""));
        if (z?.found) status = "seen-in-scan";
        else if (z && z.found === false && !z.fallsUnder) status = "missing";
      } else if (r.kind === "dns-record") {
        if (mark(dns && dns.records, (x) => x.declared && String(x.recordId) === String(r.id))) status = "seen-in-scan";
        else if ((dns?.missing ?? []).some((m) => m.kind === "dns-record" && String(m.id) === String(r.id))) status = "missing";
      } else if (r.kind === "email-route") {
        const address = String(r.name ?? "").trim().toLowerCase();
        if (mark(emailRouting && emailRouting.rules, (x) => x.declared && x.address === address)) status = "seen-in-scan";
        else if ((emailRouting?.missing ?? []).some((m) => m.name === address)) status = "missing";
      } else if (r.kind === "email-domain" || r.kind === "email-key") {
        // Read at the sender by the email facade (_zone.mjs, emailSection).
        const hit = r.kind === "email-domain"
          ? (email?.domains ?? []).find((x) => x.name === String(r.name ?? "").trim().toLowerCase())
          : (email?.keys ?? []).find((x) => String(x.id) === String(r.id));
        if (hit?.found === true) status = "seen-in-scan";
        else if (hit?.found === false) status = "missing";
      } else if (r.kind === "stripe-webhook") {
        if (mark(stripe && stripe.webhooks, (w) => (r.id && w.id === r.id) || (r.name && w.url === r.name))) {
          status = "seen-in-scan";
        } else if (r.id && STRIPE_SECRET_KEY) {
          const d = await httpJson(`https://api.stripe.com/v1/webhook_endpoints/${r.id}`, {
            headers: { Authorization: `Bearer ${STRIPE_SECRET_KEY}` },
          });
          if (!d.__error && d.id) {
            (stripe.webhooks ||= []).push({ id: d.id, url: d.url, declared: true, foundVia: "manifest" });
            stripe.webhooksFound = true;
            status = "injected";
          } else if (String(d.__error || "").includes("404")) {
            status = "missing";
          }
        }
      } else if (r.kind === "upstash-db") {
        if (mark(upstash && upstash.databases, (d) => (r.id && d.id === r.id) || (r.name && d.name === r.name))) {
          status = "seen-in-scan";
        }
      } else if (hostKinds.has(r.kind) && (r.kind !== MANIFEST_KIND || (r.provider ?? r.fields?.provider) === hostSt?.provider)) {
        // Declared by id and space: the identity that survives a folder without its link (a
        // fresh clone) and a monorepo whose apps are each linked. A kind written before the
        // seam is read by the host module that wrote it.
        const pointer = r.kind === MANIFEST_KIND
          ? { id: r.id ?? r.fields?.id ?? null, scope: r.scope ?? r.fields?.scope ?? null }
          : hostSt?.module.meta.manifest?.appOf?.(r) ?? null;
        if (mark(host && host.projects, (p) => pointer?.id && p.id === pointer.id)) {
          status = "seen-in-scan";
        } else if (pointer?.id && hostSt && host && !host.error) {
          try {
            const app = await hostSt.module.findApp({ id: pointer.id, scope: pointer.scope ?? null });
            (host.projects ||= []).push({ id: app.id, name: app.name, scope: app.scope ?? null, space: null, via: "manifest", declared: true, foundVia: "manifest" });
            host.found = true;
            status = "injected";
          } catch (e) {
            if (e?.code === EXIT.NOT_FOUND) status = "missing";
          }
        }
      } else if (repositoryKinds.has(r.kind)) {
        // The repository the inventory designated, when the manifest names it: declared AND seen.
        if (repository?.exists && typeof r.name === "string" && r.name.toLowerCase() === String(repository.repo ?? "").toLowerCase()) {
          repository.declared = true;
          status = "seen-in-scan";
        }
      }
    } catch (e) {
      entry.reconcileError = String(e);
    }
    entry.status = status || "unverified";
    out.resources.push(entry);
  }
  return out;
}
const manifestReport = await reconcileManifest();

// What the manifest still declares at a provider the project no longer uses (a site, a database
// or storage of a former stack, after a move): read with the module of ITS provider, by its
// identifier, present or gone (report, 29/11/2026: they stayed "unverified" and
// the execution never touched them). Deleted only by the "former-stack" category (_former.mjs).
let formerStack = { found: false, groups: [] };
if (manifestReport?.resources?.length) {
  try {
    const storageFacade = await import("../storage/storage.mjs");
    formerStack = await findFormerStack({
      entries: manifestReport.resources.filter((r) => r.status === "unverified"),
      active: { host: hostSt?.provider ?? null, db: dbScan?.provider ?? null, storage: storage?.provider ?? null },
      projectDir: PROJECT_DIR,
      project: PROJECT,
      open: { openHost, openDb, openStorage: storageFacade.openStorage, storageInventory: storageFacade.inventory },
    });
    for (const g of formerStack.groups) {
      for (const item of g.items) {
        const entry = manifestReport.resources.find((r) => r.status === "unverified" && r.kind === item.kind && ((item.id && (r.id ?? r.fields?.id) === item.id) || (!r.id && r.name === item.name) || r.name === item.name));
        if (!entry) continue;
        if (item.status === "present") entry.status = "former-stack";
        else if (item.status === "missing") entry.status = "missing";
        entry.formerProvider = g.provider;
      }
    }
  } catch (e) {
    formerStack = { found: false, groups: [], error: String(e?.message ?? e).slice(0, 300) };
  }
}

// The ONE repository /delete-project deletes itself (rule 13 of the forge contract): the one
// /bootstrap created for this project and declared, which the folder pushes to; and whether this
// identity may delete it, read now so that the person is asked before the execution
// (_repository.mjs).
if (repositoryForge) await settleRepositoryDeletion(repository, manifestReport?.resources ?? [], repositoryForge);

// What, in the project, points to a service: the names of its variables (`.env`, `.env.local`, and
// those the site's production gave, never their values), its packages, a service's files, in its
// folder AND its workspaces (apps/*, packages/*: a monorepo keeps them there), read once for the
// rules below (the corrective 3.4.17, reported in R7c; readProjectFacts in _inventory-rules.mjs). Facts that cannot be read point everywhere: no section is settled on them.
let projectFacts;
try {
  projectFacts = readProjectFacts(PROJECT_DIR);
} catch (e) {
  projectFacts = { varNames: [], dependencies: [], files: [], cloudDatabase: false, unreadable: [`the project's folder (${String(e?.message ?? e).slice(0, 120)})`], roots: [PROJECT_DIR] };
}
const factVars = [...new Set([...projectFacts.varNames, ...PRODUCTION_VAR_NAMES])];
const factDeps = [...new Set([...(local.dependencies ?? []), ...projectFacts.dependencies])];
const factsUnknown = projectFacts.unreadable.length > 0;

// A project that has no Stripe is not a scan that failed: without a key, or with one Stripe refuses, the
// section's `error` stays only when the project references Stripe (the rule,
// and why, in _inventory-rules.mjs), in its folder or one of its workspaces.
if (stripe?.error) {
  settleStripeWithoutKey(stripe, {
    hasStripeVar: envVars?.hasStripe === true || factVars.some(isStripeVar),
    dependencies: factDeps,
    manifestKinds: (manifestReport?.resources ?? []).map((r) => r.kind),
  });
}

// A service with no account on this machine, that the project references in no way, is not a scan
// that failed either (D5 of the pass before lot 9; the rule, and why, in _inventory-rules.mjs): the
// error stays whenever something of the project points to it.
{
  const kinds = (MANIFEST_RESOURCES ?? []).map((r) => r.kind);
  const recorded = (set) => kinds.some((k) => set.has(k));
  const safely = (read) => {
    try {
      return read();
    } catch {
      // A reference that cannot be read is a reference: the error stays.
      return true;
    }
  };
  // Read in the folder and its workspaces (the corrective 3.4.17, reported in R7c).
  const roots = projectFacts.roots ?? [PROJECT_DIR];
  settleWithoutAccount(upstash, {
    references: factsUnknown || referencesUpstash({ hasUpstashVar: envVars?.hasUpstash === true || factVars.some(isUpstashVar), dependencies: factDeps, manifestKinds: kinds }),
    skipped: "no Upstash account on this machine, and the project references nothing at Upstash",
  });
  settleWithoutAccount(dbScan, {
    references: factsUnknown || recorded(dbKinds) || projectFacts.cloudDatabase || safely(() => cloudConnection(resolveConnection({ projectDir: PROJECT_DIR })?.url)),
    skipped: "no database key on this machine, and the project references no database",
  });
  settleWithoutAccount(host, {
    references: factsUnknown || recorded(hostKinds) || safely(() => roots.some((dir) => Boolean(hostSt?.module.localLink?.(dir)))),
    skipped: "no host key on this machine, and the project designates no site",
  });
  settleWithoutAccount(storage, {
    references: factsUnknown || recorded(new Set(storageKinds)) || safely(() => roots.some((dir) => storageFromEnv(readProjectEnv(dir)).naming !== null)),
    skipped: "no storage key on this machine, and the project references no bucket",
  });
}

// Sites the manifest declares are this project's sites: a candidate found by its name alone
// is then a homonym (another space, a leftover), listed for the person and kept out of the
// deletion.
if (host && Array.isArray(host.projects) && host.projects.some((p) => p.declared)) {
  const trusted = (p) => p.declared || p.via !== "name";
  const guesses = host.projects.filter((p) => !trusted(p));
  if (guesses.length) host.homonyms = [...(host.homonyms || []), ...guesses];
  host.projects = host.projects.filter(trusted);
  host.ambiguous = false;
  host.found = host.projects.length > 0;
}

const elapsedMs = Date.now() - startedAt;

const report = {
  project: PROJECT,
  scannedAt: new Date().toISOString(),
  scanDurationMs: elapsedMs,
  cloudflareAccountId: CF_ACCOUNT_ID,
  // Sibling project names used for disambiguation; execute-deletions reuses
  // them when trimming MEMORY.md index lines.
  ownerCandidates,
  host,
  db: dbScan,
  workers,
  storage,
  dns,
  dbBackup,
  cronJobs,
  reminders,
  stripe,
  upstash,
  emailRouting,
  email,
  envVars,
  localDir: local,
  memory,
  repository,
  manifest: manifestReport,
  formerStack,
};

console.log(JSON.stringify(report, null, 2));
