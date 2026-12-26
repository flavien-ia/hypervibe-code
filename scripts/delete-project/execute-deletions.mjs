#!/usr/bin/env node
// execute-deletions.mjs - Phase 3 of /delete-project, all deletions in
// parallel where safe.
//
// Usage:
//   node execute-deletions.mjs --inventory <path.json> --scope <json-array>
//                              --confirm <project-name>
//
// Where:
//   --inventory  : path to the JSON file produced by discover-resources.mjs
//   --confirm    : the project name, typed again, and matched against the
//                  inventory. Nothing here can be undone: the database, its
//                  backups and the stored files all go at once. Naming the target is the cheapest possible proof that
//                  this run is the one the user asked for, and it is what
//                  stops a stale command line from deleting the wrong project.
//                  /delete-project passes it after its own double confirmation.
//   --scope      : JSON array of categories to delete. Subset of:
//                  ["host","db","storage","workers","dns","db-backup",
//                   "cron-jobs","stripe-webhooks","upstash",
//                   "email-routing","email-keys","email-domains","memory","repository","former-stack"]
//                  "former-stack" destroys what the manifest declares at a provider the
//                  project no longer uses (a former stack, read at the inventory by the
//                  module of its own provider, _former.mjs), under the same --db-backup and
//                  --storage-backup answers as the project's own database and storage.
//                  Pass ["all"] as a shortcut to delete everything, except what
//                  the project leaves in the DNS and the routing of its
//                  addresses, its sending domain, and the Workers of an earlier
//                  version (lot 8, decision D2): "dns", "email-routing",
//                  "email-domains" and "workers" delete only what is NAMED
//                  below, and naming an item puts its category in the scope.
//                  "email-keys" revokes the project's own key at its sender
//                  (decision D1), and only a key its manifest records as the
//                  project's. A project without a forge (`repository.none`)
//                  has no "repository" category: it leaves the scope.
//   --dns-records, --zones, --routes, --workers, --email-domains : optional,
//                  comma-separated: the records (their id), the zones (their
//                  name), the routed addresses (their rule's id), the Workers
//                  (their name) and the sending domains (their name; only one
//                  the inventory says `revocable`, serving this project alone,
//                  18/12/2026) the person named, as the inventory lists them.
//                  Anything else is refused before the first deletion.
//                  "repository" deletes the repository /bootstrap created
//                  for this project and declared in its manifest, and no
//                  other (rule 13 of the forge contract, _repository.mjs):
//                  any other repository stays a manual step, whatever the
//                  scope says.
//   --storage-backup : yes | refused. Required when the scope holds "storage": the
//                  files of a bucket are in no other backup, so a bucket is only
//                  destroyed once /save-project has copied it (yes) or the person
//                  has explicitly refused a copy (refused). Through the storage
//                  facade, which also refuses a bucket the manifest declares shared.
//   --db-backup : yes | refused. Required when the scope holds "db": a database is only
//                  destroyed after a backup of its data or the person's explicit
//                  refusal of one. The bucket of its weekly exports (copies of the
//                  database, made by the repository) goes with it, under the same
//                  answer (decision 19 of the pass before lot 9), and so do the copies
//                  its backup on the clock kept apart from it, then the project's scope
//                  at the provider once empty (decision of 21/11/2026, _db.mjs).
//   --host-site : optional, comma-separated site ids. Required when the
//                  inventory flags `host.ambiguous` (several sites answer to
//                  the name, in different spaces of the host's account): the
//                  ids the user picked among those candidates. Sites designated
//                  by the folder's link or by the manifest are always kept.
//
// Outputs a JSON report to stdout:
//   {
//     deleted: { host: {...}, db: {...}, ... },
//     failed:  { ... },
//     skipped: { ... }
//   }
//
// Design:
// - Parallel where safe (3.1-3.5 + 3.7-3.10 all independent).
// - Sequential where needed: db-backup AFTER db (since the db-backup
//   removal references the database's id), cron-jobs and the reminders AFTER
//   db-backup (each change deploys the same clock, through its facade, never
//   two at once), memory, then the repository AT THE END: everything else is
//   gone or reported before the code is.
// - The project's scope at the host, when a site's deletion says it stays (`remains`
//   with a `scope`), is removed by the host's module at the very end, after everything
//   that may live in it, with or without a database in the scope (08/12/2026): the
//   script waits for the host to empty it, a few minutes at most, and says so on the
//   error output.
// - Each operation is fault-tolerant: one failure doesn't abort the whole
//   batch. The user can re-run with a narrower scope to retry. A category
//   where everything failed is `failed`, never `partial` (_outcome.mjs).
// - A database that is still there keeps its backup, its weekly export and
//   the reminders about them; so does any credential whose deletion failed.
// - NEVER touches the local project dir (sandbox blocks it). The LLM
//   reports the path in the final summary instead.

import { existsSync, readFileSync, writeFileSync, unlinkSync, statSync, readdirSync, rmSync, rmdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { missingScript } from "../plugin-check.mjs";
import { isGone, outcomeOf } from "./_outcome.mjs";
import { openDb } from "../db/db.mjs";
import { openClock } from "../clock/clock.mjs";
import { REMINDER_FOLLOWS, removeBackup, removeReminders, removeRoutes } from "./_clock.mjs";
import { DESTROY_OPTIONS, dbFolderOf, destroyExports, destroyedEntry, providerChanged, removeEmptyScopes, settleExportsLeft, settleRemains, toDestroy } from "./_db.mjs";
import { getSecret, sessionStatus } from "../vault/vault.mjs";
import { KEPT_IN as FACADE_KEYS_IN } from "../db/credentials.mjs";
import { KEPT_IN as CLOCK_KEYS_IN } from "../clock/credentials.mjs";
import { tokenMatches, moreSpecificOwner } from "../_match.mjs";
import { spawnSpec } from "../_spawn.mjs";
import { openHost } from "../host/host.mjs";
import { openForge } from "../forge/forge.mjs";
import { trimIndex } from "./_memory-index.mjs";
import { deleteProjectRepository, pauseExportAutomation } from "./_repository.mjs";
import { openDns } from "../dns/dns.mjs";
import { KEPT_IN as DNS_KEYS_IN } from "../dns/credentials.mjs";
import { KEPT_IN as EMAIL_KEYS_IN } from "../email/credentials.mjs";
import { removeNamedRecords, removeNamedRoutes, revokeNamedDomains, revokeOwnKeys, unlistedNamed } from "./_zone.mjs";
import { destroyFormerStack } from "./_former.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PLUGIN_ROOT = join(__dirname, "..", "..");

// ─── args ──────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
function arg(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
}
const INVENTORY_PATH = arg("--inventory");
const SCOPE_JSON = arg("--scope");
const CONFIRM = arg("--confirm");
const STORAGE_BACKUP = arg("--storage-backup");
const DB_BACKUP = arg("--db-backup");
const HOST_CHOICE = (arg("--host-site") || "").split(",").map((s) => s.trim()).filter(Boolean);
const listArg = (name) => (arg(name) || "").split(",").map((s) => s.trim()).filter(Boolean);
// What the project leaves in the DNS and the routing of its addresses, and the Workers of an
// earlier version, go only when named (decision D2), each by what the inventory calls it.
const NAMED = {
  records: listArg("--dns-records"),
  zones: listArg("--zones").map((z) => z.toLowerCase().replace(/\.$/, "")),
  routes: listArg("--routes"),
  workers: listArg("--workers").map((w) => w.toLowerCase()),
  emailDomains: listArg("--email-domains").map((d) => d.toLowerCase().replace(/\.$/, "")),
};
if (!INVENTORY_PATH || !SCOPE_JSON) {
  console.error("Usage: node execute-deletions.mjs --inventory <path.json> --scope <json-array> --confirm <project-name>");
  process.exit(1);
}
if (!existsSync(INVENTORY_PATH)) {
  console.error(`Inventory file not found: ${INVENTORY_PATH}`);
  process.exit(1);
}
// An inventory that does not parse, or does not say which project it describes, is refused
// before anything else: on 25/09/2026 two deletions running at once wrote the same file, and
// one inventory ended with a fragment of the other project's. Nothing here is guessed.
let inventory;
try {
  inventory = JSON.parse(readFileSync(INVENTORY_PATH, "utf8"));
} catch (e) {
  console.error(
    `Refused: the inventory ${INVENTORY_PATH} cannot be read (${e.message}). Nothing was deleted.\n` +
      "Run the inventory phase again, then this command with the path it prints.",
  );
  process.exit(7);
}
if (!inventory || typeof inventory !== "object" || typeof inventory.project !== "string" || !inventory.project.trim()) {
  console.error(`Refused: the inventory ${INVENTORY_PATH} does not say which project it describes. Nothing was deleted.`);
  process.exit(7);
}
let scope;
try {
  scope = JSON.parse(SCOPE_JSON);
} catch {
  console.error(`Invalid --scope JSON: ${SCOPE_JSON}`);
  process.exit(1);
}
const ALL_CATEGORIES = ["host", "db", "storage", "workers", "dns", "db-backup", "cron-jobs", "stripe-webhooks", "upstash", "email-routing", "email-keys", "email-domains", "memory", "repository", "former-stack"];
// Kept unless named (decision D2): "all" leaves them out, and naming an item puts its category in.
const NAMED_ONLY = ["dns", "email-routing", "email-domains", "workers"];
// A project without a forge (the European stack needs none: its host builds the site from this
// machine) has no repository: the category is not part of its deletion, and nothing is said of it.
const NO_FORGE = inventory.repository?.none === true;
if (scope.length === 1 && scope[0] === "all") scope = ALL_CATEGORIES.filter((c) => !NAMED_ONLY.includes(c));
if (NAMED.records.length || NAMED.zones.length) scope = [...new Set([...scope, "dns"])];
if (NAMED.routes.length) scope = [...new Set([...scope, "email-routing"])];
if (NAMED.workers.length) scope = [...new Set([...scope, "workers"])];
if (NAMED.emailDomains.length) scope = [...new Set([...scope, "email-domains"])];
if (NO_FORGE) scope = scope.filter((c) => c !== "repository");
const scopeSet = new Set(scope);

const PROJECT = inventory.project;
// The confirmation is checked against the inventory, once it is loaded and the
// real target is known.
if (!CONFIRM || CONFIRM.trim().toLowerCase() !== String(PROJECT).trim().toLowerCase()) {
  console.error(
    `Refused: these deletions cannot be undone, and they aim at the project "${PROJECT}".\n` +
      "Run again with --confirm \"" + PROJECT + "\" to confirm the target.",
  );
  process.exit(7);
}
// A category nobody knows deletes nothing, silently: refused instead, before anything leaves.
const unknownCategories = [...scopeSet].filter((c) => !ALL_CATEGORIES.includes(c));
if (unknownCategories.length) {
  console.error(`Invalid --scope: unknown categor${unknownCategories.length > 1 ? "ies" : "y"} ${unknownCategories.join(", ")} (known: ${ALL_CATEGORIES.join(", ")}). Nothing was deleted.`);
  process.exit(1);
}
// An inventory written before the host's facade names its site section otherwise: the site would
// be skipped as "not found". Refused, with the remedy.
if (scopeSet.has("host") && !("host" in inventory)) {
  console.error("Refused: this inventory comes from an earlier version (it has no host section for the site). Run the inventory phase again. Nothing was deleted.");
  process.exit(7);
}
// A named item the inventory does not list is refused before anything is deleted: an identifier
// typed by hand, or taken from another project's inventory, never reaches the zone.
const unlisted = unlistedNamed(inventory, NAMED);
if (unlisted.length) {
  console.error(`Refused: ${unlisted.join(", ")}: not in this project's inventory, or kept as shared. Nothing was deleted.`);
  process.exit(7);
}
const CF_ACCOUNT_ID = inventory.cloudflareAccountId;
// Sibling project names computed at discovery time (disambiguation of shared
// prefixes, e.g. "bistro" vs "bistro-chic").
const OWNER_CANDIDATES = Array.isArray(inventory.ownerCandidates) ? inventory.ownerCandidates : [];

// ─── env ───────────────────────────────────────────────────────────────────
function readUserEnvSync(name) {
  const helper = join(PLUGIN_ROOT, "scripts", "_read-user-env.mjs");
  // Missing, the plugin is damaged: never read as "no such key here" (a deletion would be skipped).
  { const damaged = missingScript(helper); if (damaged) throw new Error(damaged); }
  const r = spawnSync("node", [helper, name], { encoding: "utf8" });
  if (r.status !== 0) return process.env[name] || "";
  return (r.stdout || "").trim();
}
// What in the inventory says a category has something to delete. A key is read
// only for a category that is in scope AND has something: a run limited to the
// site, or a project that only has a site, never touches the vault itself (the
// host's facade reads its own credential), which also lets the recette drive it.
const HAS = {
  db: () => inventory.db?.found === true,
  storage: () => inventory.storage?.found === true,
  workers: () => NAMED.workers.length > 0,
  dns: () => NAMED.records.length > 0 || NAMED.zones.length > 0,
  "db-backup": () => inventory.dbBackup?.isTarget === true,
  "cron-jobs": () => inventory.cronJobs?.found === true,
  "email-routing": () => NAMED.routes.length > 0,
  // A key not read at the inventory (found: null) is deleted by its id too (_zone.mjs, 22/11/2026).
  "email-keys": () => (inventory.email?.keys ?? []).some((k) => k.found === true || k.found === null),
  "email-domains": () => NAMED.emailDomains.length > 0,
  "stripe-webhooks": () => inventory.stripe?.webhooksFound === true,
  "former-stack": () => inventory.formerStack?.found === true,
};
const toDelete = (...categories) => categories.filter((c) => scopeSet.has(c) && HAS[c]?.() === true);
const needs = (...categories) => toDelete(...categories).length > 0;
// The keys this file reads itself (every other one is read by a facade), each with the
// categories that wait for it: read only when one of them has something to delete.
const directKeys = [];
function directKey(categories, read) {
  const value = needs(...categories) ? read() : "";
  directKeys.push({ categories, value });
  return value;
}
const CLOUDFLARE_API_TOKEN = directKey(["workers"], () => { try { return getSecret("CLOUDFLARE", "api_token"); } catch { return readUserEnvSync("CLOUDFLARE_API_TOKEN") || readUserEnvSync("CF_API_TOKEN") || process.env.CLOUDFLARE_API_TOKEN || ""; } });
const STRIPE_SECRET_KEY = !needs("stripe-webhooks") ? "" : readUserEnvSync("STRIPE_SECRET_KEY") || process.env.STRIPE_SECRET_KEY || "";

// ─── the vault, before anything is deleted ─────────────────────────────────
// With the vault locked or expired, this run used to delete what needs nothing
// from it (the site, at a host that keeps its own sign-in), then fail on the
// rest behind a closed vault: half a deletion, and a message that sends the
// person looking for a key that exists (seen on 25/09/2026 and 29/09/2026: the
// vault had expired between the scope's validation and the execution). Refused
// as a whole instead, before the first deletion, with the vault's own exit
// codes (2 locked, 3 expired): open it, then run the same command again.
// The database, the storage and the clock read their key through their facade,
// where a closed vault is never a reason to look elsewhere. The keys read
// above keep their fallback on the environment: they only count when they
// could not be read. A key truly absent from an OPEN vault is another matter:
// that category fails by itself, with its message, and the others go on.
const NEED_THE_VAULT = [
  ...(FACADE_KEYS_IN === "vault" ? toDelete("db", "storage", "former-stack") : []),
  ...(CLOCK_KEYS_IN === "vault" ? toDelete("db-backup", "cron-jobs") : []),
  ...(DNS_KEYS_IN === "vault" ? toDelete("dns", "email-routing") : []),
  ...(EMAIL_KEYS_IN === "vault" ? toDelete("email-keys", "email-domains") : []),
  ...directKeys.filter((k) => !k.value).flatMap((k) => toDelete(...k.categories)),
];
if (NEED_THE_VAULT.length > 0) {
  const vault = (() => { try { return sessionStatus(); } catch { return "unknown"; } })();
  if (vault === "locked" || vault === "expired") {
    console.error(
      `Refused: the vault is ${vault === "expired" ? "expired" : "locked"}, and ${NEED_THE_VAULT.join(", ")} ` +
        "cannot be deleted without the keys it keeps. NOTHING was deleted, the site included.\n" +
        "Open the vault (_ensure-vault), then run this command again as it is: the inventory stays valid.",
    );
    process.exit(vault === "expired" ? 3 : 2);
  }
  // A tool that did not answer in time: the vault is not closed, and nothing starts all the same,
  // since a deletion that cannot read its keys would stop halfway. A code of its own (9).
  if (vault === "unresponsive") {
    console.error(
      `Stopped: the vault's tool did not answer in time, and ${NEED_THE_VAULT.join(", ")} cannot be deleted without the keys the vault keeps. NOTHING was deleted, the site included.\n` +
        "The vault is NOT closed: do not unlock it again. The computer may be too busy, or its network not there yet: run this command again as it is in a moment, the inventory stays valid.",
    );
    process.exit(9);
  }
}

// ─── helpers ───────────────────────────────────────────────────────────────
async function httpDelete(url, headers = {}) {
  try {
    const res = await fetch(url, { method: "DELETE", headers });
    const text = await res.text().catch(() => "");
    return { ok: res.ok, status: res.status, body: text };
  } catch (e) {
    return { ok: false, status: -1, body: String(e) };
  }
}

// Never `shell: true` with an argument array: the shell cuts a path at its
// first space (C:\Users\First Last\...), which is how the db-backup step
// failed for a user of 3.1.5. _spawn.mjs decides: the plugin's own scripts go
// through the running Node binary with no shell, a CLI gets one quoted line
// on Windows (its .cmd shims need a shell) and a plain array elsewhere.
function runCmdSync(cmd, args, opts = {}) {
  const spec = spawnSpec(cmd, args);
  const r = spawnSync(spec.file, spec.args, { encoding: "utf8", ...opts, shell: spec.shell });
  return { code: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
}

// ─── deletion functions ────────────────────────────────────────────────────

// By identifier and space, through the host's facade, never by a bare name: a name designates a
// site inside ONE space of the host's account, and a deletion aimed by name once missed a site
// living in the account's other space (2026-09-17). Sites designated by the folder's link or by
// the manifest are always deleted; candidates found by their name alone only when there is no
// doubt, or when the user picked them (--host-site). Each deletion is checked at the host.
const isTrusted = (p) => p.via !== "name" || p.declared === true;

/** The host's module the sites were deleted with, kept for what is asked of it once everything
 *  else of the project is gone (the project's empty scope, below). */
let hostModule = null;

async function deleteHost() {
  const h = inventory.host;
  if (!h?.found) return { status: "skipped", reason: "not found in inventory" };
  if (!Array.isArray(h.projects) || h.projects.length === 0 || h.projects.some((p) => !p.id)) {
    return { status: "failed", error: "this inventory does not list each site with its identifier (older version): run the inventory again" };
  }
  const trusted = h.projects.filter(isTrusted);
  const guesses = h.projects.filter((p) => !isTrusted(p));
  let chosen = guesses;
  if (HOST_CHOICE.length) {
    const unknown = HOST_CHOICE.filter((id) => !h.projects.some((p) => p.id === id));
    if (unknown.length) {
      return { status: "failed", error: `--host-site names sites the inventory does not list: ${unknown.join(", ")}` };
    }
    chosen = guesses.filter((p) => HOST_CHOICE.includes(p.id));
  } else if (h.ambiguous) {
    return {
      status: "failed",
      needsChoice: true,
      error: "several sites answer to this name: nothing deleted until the user picks (--host-site <id>)",
      choices: guesses.map(({ id, name, scope, space }) => ({ id, name, scope: scope ?? null, space: space ?? null })),
    };
  }
  const targets = [...trusted, ...chosen];
  if (targets.length === 0) return { status: "skipped", reason: "no site picked" };

  let st;
  try {
    st = await openHost({ projectDir: inventory.localDir?.exists && inventory.localDir.path ? inventory.localDir.path : process.cwd() });
  } catch (e) {
    return { status: "failed", error: `the host could not be reached: ${e?.message || e}${e?.procedure ? ` (procedure: ${e.procedure})` : ""}` };
  }
  if (h.provider && h.provider !== st.provider) {
    return { status: "failed", error: `the inventory was made with the host ${h.provider}, this project now resolves ${st.provider}: run the inventory again` };
  }
  hostModule = st.module;
  const results = [];
  for (const t of targets) {
    const space = t.space || t.scope || "personal space";
    try {
      const r = await st.module.destroyApp({ id: t.id, name: t.name, scope: t.scope ?? null }, { confirm: t.name });
      // The keys limited to this site, made for its continuous integration (/add-collab), are the
      // account's: they would outlive the site in its list of keys. Removed once the site is gone,
      // best effort (a refusal is said, the deletion stands).
      let keys = {};
      if (typeof st.module.removeProjectAccess === "function") {
        try {
          const removed = (await st.module.removeProjectAccess({ id: t.id, name: t.name, scope: t.scope ?? null })).removed;
          if (removed.length) keys = { keysRemoved: removed };
        } catch (e) {
          keys = { keysNote: `the site's keys could not be removed: ${String(e?.message || e).slice(0, 200)}${e?.procedure ? ` (procedure: ${e.procedure})` : ""}` };
        }
      }
      results.push({ id: t.id, name: t.name, space, status: r.absent ? "absent" : "deleted", verified: r.absent ? true : r.verified, ...(r.reason ? { note: r.reason } : {}), ...(Array.isArray(r.remains) && r.remains.length ? { remains: r.remains } : {}), ...keys });
    } catch (e) {
      results.push({ id: t.id, name: t.name, space, status: "failed", error: `${e?.message || e}${e?.procedure ? ` (procedure: ${e.procedure})` : ""}` });
    }
  }
  const failures = results.filter((r) => r.status === "failed");
  if (failures.length === results.length) {
    return { status: "failed", results, error: failures.map((r) => `${r.name} (${r.space}): ${r.error}`).join(" | ") };
  }
  return { status: failures.length ? "partial" : "deleted", results };
}

async function deleteDatabase() {
  const section = inventory.db;
  if (!section?.found) return { status: "skipped", reason: "not found in inventory" };
  // Rule 3 of scripts/db/contract.mjs: a database is only destroyed after a backup of its
  // data, or the person's explicit refusal of one. The stored files had this gate, the
  // database (the one resource whose loss is total, its backups included) had none.
  if (DB_BACKUP !== "yes" && DB_BACKUP !== "refused") {
    return { status: "failed", error: "--db-backup yes|refused is required: destroying the database destroys its automatic backups with it" };
  }
  let db;
  try {
    // The project's folder, as the inventory read it (revue finale, 2.6), and the same provider.
    db = await openDb({ projectDir: dbFolderOf(inventory, process.cwd()) });
  } catch (e) {
    return { status: "failed", error: e?.message || String(e) };
  }
  const changed = providerChanged(section, db.provider);
  if (changed) return { status: "failed", error: changed };
  const results = [];
  for (const p of section.projects) {
    try {
      const r = await db.module.destroyDatabase(toDestroy(p), { confirm: p.name, backedUp: DB_BACKUP === "yes" ? true : "refused", ...DESTROY_OPTIONS });
      results.push(destroyedEntry(p, r));
    } catch (e) {
      results.push({ id: p.id, name: p.name, status: "failed", error: e?.message || String(e) });
    }
  }
  return { status: outcomeOf(results), results };
}

function cfErrorMessage(body, fallback) {
  try {
    const msgs = (JSON.parse(body).errors || []).map((e) => e.message).filter(Boolean);
    if (msgs.length) return msgs.join("; ");
  } catch {}
  return (body || "").slice(0, 300) || fallback;
}

// The storage, through the storage facade (scripts/storage/storage.mjs): each bucket of
// the inventory is emptied then destroyed, with its residency, only after a backup or
// the person's explicit refusal of one, and never when the manifest declares it shared.
async function deleteStorage() {
  if (!inventory.storage?.found) return { status: "skipped", reason: "not found in inventory" };
  if (STORAGE_BACKUP !== "yes" && STORAGE_BACKUP !== "refused") {
    return { status: "failed", error: "--storage-backup yes|refused is required: the stored files are in no other backup" };
  }
  const storageFacade = await import("../storage/storage.mjs");
  const st = await storageFacade.openStorage({ projectDir: inventory.storage.projectDir || process.cwd() });
  const results = [];
  for (const bucket of inventory.storage.buckets) {
    try {
      const r = await storageFacade.destroy(st, { name: bucket.name, residency: bucket.residency }, {
        confirm: bucket.name,
        backedUp: STORAGE_BACKUP === "yes" ? true : "refused",
      });
      // The site's own key the harness made for the bucket goes with it; what could not be removed is said.
      results.push({ ...bucket, status: "deleted", objectsDeleted: r.objectsDeleted, ...(r.siteKeyRemoved ? { siteKeyRemoved: r.siteKeyRemoved } : {}), ...(r.siteKeyLeft ? { siteKeyLeft: r.siteKeyLeft } : {}) });
    } catch (e) {
      results.push({ ...bucket, status: "failed", error: e.message, ...(e.objectsDeleted ? { objectsDeleted: e.objectsDeleted } : {}) });
    }
  }
  return { status: outcomeOf(results), results };
}

// What the manifest declares at a provider the project no longer uses, with the module of its
// own provider (_former.mjs). A database and stored files there wait for the same answers about
// a backup as the project's own: without them, they are not touched.
async function deleteFormerStack() {
  if (!inventory.formerStack?.found) return { status: "skipped", reason: "nothing of a former stack in the inventory" };
  const storageFacade = await import("../storage/storage.mjs");
  const answer = (a) => (a === "yes" ? true : a === "refused" ? "refused" : null);
  return destroyFormerStack(inventory.formerStack, {
    projectDir: inventory.localDir?.exists && inventory.localDir.path ? inventory.localDir.path : process.cwd(),
    backups: { db: answer(DB_BACKUP), storage: answer(STORAGE_BACKUP) },
    open: { openHost, openDb, openStorage: storageFacade.openStorage, storageDestroy: storageFacade.destroy },
  });
}

// The Workers an earlier version left, those the person named and only them (decision D2).
async function deleteWorkers() {
  const named = (inventory.workers?.workers ?? []).filter((w) => NAMED.workers.includes(String(w.id).toLowerCase()));
  if (!named.length) return { status: "skipped", reason: "kept: no Worker named" };
  if (!CLOUDFLARE_API_TOKEN) return { status: "failed", error: "CLOUDFLARE_API_TOKEN missing" };
  const results = [];
  for (const w of named) {
    const r = await httpDelete(
      `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/workers/scripts/${w.id}`,
      { Authorization: `Bearer ${CLOUDFLARE_API_TOKEN}` },
    );
    results.push({ id: w.id, status: r.ok ? "deleted" : "failed", ...(r.ok ? {} : { error: r.body.slice(0, 300) }) });
  }
  return { status: outcomeOf(results), results };
}

// The zone host, opened once (its key read then) for what the person named in the zone and in the
// routing of its addresses (_zone.mjs: only those, each read back gone).
let zoneHost = null;
const theZoneHost = () => (zoneHost ??= openDns({ projectDir: inventory.localDir?.path || process.cwd() }));
// A record a registrar wrote (D3) needs no zone host: it is removed at its registrar, the project's
// folder given for its manifest (C2).
const deleteDns = () => removeNamedRecords(theZoneHost, inventory.dns, { ...NAMED, projectDir: inventory.localDir?.path || process.cwd() });

// ─── the clock: backups, scheduled routes, reminders ───────────────────────
// Through the clock facade, one change at a time (each one deploys the clock), after the
// database. What is removed, and how, lives in _clock.mjs (its recette runs in memory); here the
// clock is opened once, its key read at that moment, after the parallel batch.
let clockSt = null;
async function theClock() {
  clockSt ??= await openClock({ projectDir: inventory.localDir?.path || process.cwd(), eager: true });
  return clockSt.module;
}

/** Runs one of _clock.mjs's removals on the opened clock; a clock that cannot be opened (no key,
 *  a closed vault) is a failure of that step, never a crash of the others. */
async function onClock(run) {
  let clock;
  try {
    clock = await theClock();
  } catch (e) {
    return { status: "failed", error: String(e?.message || e).slice(0, 500) };
  }
  return run(clock);
}

async function deleteDbBackup() {
  const b = inventory.dbBackup;
  if (!b?.isTarget) return { status: "skipped", reason: "not a backup target" };
  if (b.source === "clock") return onClock((clock) => removeBackup(clock, b));
  // The standalone backup worker of versions before 2.5: its own script.
  const r = runCmdSync("node", [
    join(__dirname, "db-backup-remove-target.mjs"),
    "--project",
    PROJECT,
  ]);
  if (r.code !== 0) {
    return { status: "failed", error: (r.stderr || r.stdout).slice(0, 500) };
  }
  try {
    return { status: "deleted", ...JSON.parse(r.stdout) };
  } catch {
    return { status: "deleted", raw: r.stdout.slice(0, 500) };
  }
}

async function deleteCronJobs() {
  const c = inventory.cronJobs;
  if (!c?.found) return { status: "skipped", reason: "no scheduled task on the clock" };
  return onClock((clock) => removeRoutes(clock, c, PROJECT));
}

async function deleteReminders() {
  const rem = inventory.reminders;
  if (!rem?.found) return { status: "skipped", reason: "no reminder on the clock" };
  // Only the credentials that are really gone: one whose deletion failed still expires one day.
  const gone = new Set([...scopeSet].filter((c) => isGone(c, report, inventory)));
  if (!rem.jobs.some((j) => gone.has(REMINDER_FOLLOWS[j.what]))) return { status: "skipped", reason: "the credentials they are about are kept" };
  return onClock((clock) => removeReminders(clock, rem, PROJECT, gone));
}

async function deleteStripeWebhooks() {
  if (!inventory.stripe?.webhooksFound) return { status: "skipped", reason: "no webhooks found" };
  if (!STRIPE_SECRET_KEY) return { status: "failed", error: "STRIPE_SECRET_KEY missing" };
  const auth = Buffer.from(`${STRIPE_SECRET_KEY}:`).toString("base64");
  const results = [];
  for (const w of inventory.stripe.webhooks) {
    const r = await httpDelete(`https://api.stripe.com/v1/webhook_endpoints/${w.id}`, {
      Authorization: `Basic ${auth}`,
    });
    results.push({ id: w.id, url: w.url, status: r.ok ? "deleted" : "failed", ...(r.ok ? {} : { error: r.body.slice(0, 300) }) });
  }
  return { status: outcomeOf(results), results };
}

async function deleteUpstash() {
  if (!inventory.upstash?.found) return { status: "skipped", reason: "not found in inventory" };
  const credsPath = join(homedir(), ".upstash.json");
  if (!existsSync(credsPath)) return { status: "failed", error: "~/.upstash.json missing" };
  let creds;
  try {
    creds = JSON.parse(readFileSync(credsPath, "utf8"));
  } catch (e) {
    return { status: "failed", error: `~/.upstash.json invalid: ${e.message}` };
  }
  const auth = Buffer.from(`${creds.email}:${creds.apiKey}`).toString("base64");
  const results = [];
  for (const db of inventory.upstash.databases) {
    const r = await httpDelete(`https://api.upstash.com/v2/redis/database/${db.id}`, {
      Authorization: `Basic ${auth}`,
    });
    results.push({ id: db.id, name: db.name, status: r.ok ? "deleted" : "failed", ...(r.ok ? {} : { error: r.body.slice(0, 300) }) });
  }
  return { status: outcomeOf(results), results };
}

const deleteEmailRouting = () => removeNamedRoutes(theZoneHost, inventory.emailRouting, NAMED.routes);
const deleteEmailKeys = () => revokeOwnKeys(inventory.email, { projectDir: inventory.localDir?.path || process.cwd() });
// The sending domains the person named, each one the inventory read as serving this project alone
// (_zone.mjs): in the parallel batch, before the project's scope at the host is asked to leave.
const deleteEmailDomains = () => revokeNamedDomains(inventory.email, NAMED.emailDomains, { projectDir: inventory.localDir?.path || process.cwd() });

async function deleteMemory() {
  if (!inventory.memory?.files || inventory.memory.files.length === 0) {
    return { status: "skipped", reason: "no memory files found" };
  }
  const results = [];
  const dirs = new Set();
  // Delete project-specific files only (those whose filename contains the project).
  // Paths come from the inventory (discover-resources scans every project memory
  // dir), so no hardcoded workspace slug and fully cross-platform.
  const deletedByDir = new Map();
  for (const f of inventory.memory.files) {
    const fpath = f.path || (f.dir ? join(f.dir, f.filename) : null);
    if (f.dir) dirs.add(f.dir);
    if (f.isProjectSpecific && fpath) {
      try {
        rmSync(fpath);
        if (!deletedByDir.has(f.dir)) deletedByDir.set(f.dir, []);
        deletedByDir.get(f.dir).push(f.filename);
        results.push({ file: f.filename, status: "deleted" });
      } catch (e) {
        results.push({ file: f.filename, status: "failed", error: String(e) });
      }
    } else {
      // File mentions project but isn't named after it - flag for LLM review
      results.push({ file: f.filename, status: "kept", reason: "not project-specific, references may be incidental - LLM should review" });
    }
  }
  // Trim each MEMORY.md index by the FILES deleted above, and only by them:
  // a line goes when its link points to a file that is now gone. Matching the
  // project's name on the line removed lines of other subjects that cited it
  // in passing, and left files kept for review without their line (outside
  // review, 3.1.7). The removed lines come back in the report.
  for (const dir of dirs) {
    const indexPath = join(dir, "MEMORY.md");
    if (!existsSync(indexPath)) continue;
    const gone = deletedByDir.get(dir) ?? [];
    if (gone.length === 0) continue;
    try {
      const original = readFileSync(indexPath, "utf8");
      const { text, removed } = trimIndex(original, gone);
      if (removed.length > 0) {
        writeFileSync(indexPath, text);
        results.push({ file: "MEMORY.md (index)", status: "trimmed", linesRemoved: removed.length, lines: removed });
      }
    } catch (e) {
      results.push({ file: "MEMORY.md (index)", status: "failed", error: String(e) });
    }
  }
  const status = outcomeOf(results);
  // Nothing deleted and nothing failed: every file that mentions the project was
  // kept for review. "deleted" for a run that deleted nothing read as a memory
  // that had been cleaned; the report says what really happened.
  if (status === "deleted" && !results.some((r) => r.status === "deleted")) {
    const kept = results.filter((r) => r.status === "kept").length;
    return { status: "skipped", reason: `${kept} file(s) mention the project and were kept for review`, results };
  }
  return { status, results };
}

// The repository /bootstrap created for this project, and only that one (rule 13 of the forge
// contract): decided again here from the inventory's facts and the manifest, at the project's
// forge, the right read again; any other stays a manual step, with the module's procedure
// (_repository.mjs).
async function deleteRepository() {
  if (!inventory.repository?.exists) return { status: "skipped", reason: "no repository in the inventory" };
  let forge;
  try {
    forge = await openForge({ projectDir: inventory.localDir?.exists && inventory.localDir.path ? inventory.localDir.path : process.cwd() });
  } catch (e) {
    return { status: "failed", manual: true, repository: inventory.repository.repo, url: inventory.repository.url ?? null, error: `the project's forge could not be opened: ${String(e?.message ?? e).slice(0, 200)}` };
  }
  return deleteProjectRepository({ section: inventory.repository, declared: inventory.manifest?.resources ?? [], forge });
}

// The weekly export of the database, once the database is destroyed (revue finale 2.4, then
// decision 19 of the pass before lot 9): its bucket holds copies of the database, which the backup
// asked for at the start of the deletion covers too. It goes with the database, under the same
// answer (--db-backup), through the storage facade, and only once every database of the inventory
// is destroyed: a database still there keeps its copies. The key the copies were written with,
// made by hand at the provider, is taken away there by the person: the report keeps where. Its
// automation, in a repository the person keeps, is paused at the forge and read back, so that it
// does not fail every week against a database and a bucket that are gone.
async function exportsAfterTheDatabase(repositoryGoes, dbWhole) {
  const listed = inventory.storage?.exports ?? [];
  const kept = (reason) => listed.map((b) => ({ name: b.name, residency: b.residency ?? null, objectCount: b.objectCount ?? null, sizeBytes: b.sizeBytes ?? null, kept: true, reason, ...(b.key ? { key: b.key } : {}) }));
  let buckets = [];
  if (listed.length && !dbWhole) buckets = kept("a database of the project was not destroyed: its copies stay with it");
  else if (listed.length) {
    try {
      const storageFacade = await import("../storage/storage.mjs");
      const st = await storageFacade.openStorage({ projectDir: inventory.storage?.projectDir || process.cwd() });
      buckets = await destroyExports((bucket, opts) => storageFacade.destroy(st, bucket, opts), listed, DB_BACKUP === "yes" ? true : "refused");
    } catch (e) {
      buckets = listed.map((b) => ({ name: b.name, residency: b.residency ?? null, status: "failed", error: `the storage could not be opened: ${String(e?.message ?? e).slice(0, 200)}`, ...(b.key ? { key: b.key } : {}) }));
    }
  }
  // No forge, no repository: nothing runs the export there, and nothing is said of one.
  if (NO_FORGE) return { buckets };
  if (repositoryGoes) return { buckets, automation: { status: "skipped", reason: "the repository is deleted with the rest" } };
  if (!inventory.repository?.exists) return { buckets, automation: { status: "skipped", reason: "no repository in the inventory" } };
  // The database is still there: its export goes on.
  if (!dbWhole) return { buckets, automation: { status: "skipped", reason: "a database of the project was not destroyed: its export goes on" } };
  let forge;
  try {
    forge = await openForge({ projectDir: inventory.localDir?.exists && inventory.localDir.path ? inventory.localDir.path : process.cwd() });
  } catch (e) {
    return { buckets, automation: { status: "failed", error: `the project's forge could not be opened: ${String(e?.message ?? e).slice(0, 200)}` } };
  }
  return { buckets, automation: await pauseExportAutomation({ forge, repo: inventory.repository.repo }) };
}

// ─── orchestration ─────────────────────────────────────────────────────────
// Parallel batch 1: independent operations (host, storage, workers, dns,
// stripe-webhooks, upstash, email-routing, email-keys).
// Sequential after: db, then what the project has on its clock, one change at
// a time (its backup, its scheduled tasks, the reminders of the accesses that
// just went), then memory.

const startedAt = Date.now();
const report = {
  project: PROJECT,
  startedAt: new Date().toISOString(),
  scope,
  deleted: {},
  failed: {},
  skipped: {},
};

function record(category, result) {
  if (result.status === "deleted" || result.status === "partial") {
    report.deleted[category] = result;
  } else if (result.status === "failed") {
    report.failed[category] = result;
  } else {
    report.skipped[category] = result;
  }
}

// Parallel batch
const parallelTasks = [];
if (scopeSet.has("host")) parallelTasks.push(deleteHost().then((r) => ["host", r]));
if (scopeSet.has("storage")) parallelTasks.push(deleteStorage().then((r) => ["storage", r]));
if (scopeSet.has("workers")) parallelTasks.push(deleteWorkers().then((r) => ["workers", r]));
if (scopeSet.has("dns")) parallelTasks.push(deleteDns().then((r) => ["dns", r]));
if (scopeSet.has("stripe-webhooks")) parallelTasks.push(deleteStripeWebhooks().then((r) => ["stripe-webhooks", r]));
if (scopeSet.has("upstash")) parallelTasks.push(deleteUpstash().then((r) => ["upstash", r]));
if (scopeSet.has("email-routing")) parallelTasks.push(deleteEmailRouting().then((r) => ["email-routing", r]));
if (scopeSet.has("email-keys")) parallelTasks.push(deleteEmailKeys().then((r) => ["email-keys", r]));
if (scopeSet.has("email-domains")) parallelTasks.push(deleteEmailDomains().then((r) => ["email-domains", r]));

const parallelResults = await Promise.all(parallelTasks);
for (const [cat, res] of parallelResults) record(cat, res);

// Sequential: db → db-backup → cron-jobs → reminders → memory
if (scopeSet.has("db")) {
  const r = await deleteDatabase();
  record("db", r);
  // The project's scope at the provider, removed with the database's backups: the site's line no
  // longer says it stays (_db.mjs).
  settleRemains(report);
}
if (scopeSet.has("former-stack")) {
  // Sequential: its modules are opened one after the other, never beside the project's own.
  record("former-stack", await deleteFormerStack());
}
if (scopeSet.has("db-backup")) {
  // A database that is still there keeps its backup: the person asked for both to go, never for a
  // database left without one. Asked for alone (the database kept by choice), it goes.
  const kept = scopeSet.has("db") && !isGone("db", report, inventory) && inventory.dbBackup?.isTarget;
  record("db-backup", kept ? { status: "skipped", kept: true, reason: "the project's database was not destroyed: its backup stays with it" } : await deleteDbBackup());
}
if (scopeSet.has("cron-jobs")) {
  // After db-backup: each change deploys the same clock, never two at once.
  const r = await deleteCronJobs();
  record("cron-jobs", r);
}
if (Object.values(REMINDER_FOLLOWS).some((category) => scopeSet.has(category))) {
  // The reminders of the credentials that just went, on the same clock, after the rest.
  record("reminders", await deleteReminders());
}
if (scopeSet.has("memory")) {
  const r = await deleteMemory();
  record("memory", r);
}
if (scopeSet.has("repository")) {
  // Last: everything else is gone or reported before the code is.
  record("repository", await deleteRepository());
}
if (scopeSet.has("db") && (report.deleted.db || report.failed.db)) {
  // Not a category: the weekly export of the database, its bucket destroyed with it when every
  // database of the inventory went (decision 19), its automation paused; kept, and said, otherwise.
  report.exports = await exportsAfterTheDatabase(scopeSet.has("repository"), report.deleted.db?.status === "deleted");
}

// The project's scope at the host that a site's line still says stays: with or without a database
// in this deletion, the host's own module removes it once the host has emptied it (decision of the
// author, 08/12/2026: without a database nobody did, and the person was sent to the provider's
// console). After the database's own step, and LAST: everything that may live in that scope (the
// storage, the database, a former stack's, the bucket of the weekly exports) has been asked to
// leave, the host has had the time of the other steps to let go of the site's things, and a wait
// cut short loses nothing but this. One that holds something else stays, and its line says why
// (_db.mjs).
await removeEmptyScopes(report, hostModule?.removeEmptyScope, {
  say: (name) => process.stderr.write(`[delete-project] Waiting for the host to finish emptying the project's space there (${name}), then removing it: a few minutes at most.\n`),
});
// The database's module said the project's scope still held the weekly exports' bucket, which went
// after it: that line is taken back, the scope's fate said once, where it is (_db.mjs).
settleExportsLeft(report);

// Categories explicitly skipped because not in scope
for (const cat of ALL_CATEGORIES) {
  if (NO_FORGE && cat === "repository") continue;
  if (!scopeSet.has(cat) && !report.deleted[cat] && !report.failed[cat] && !report.skipped[cat]) {
    report.skipped[cat] = { status: "skipped", reason: NAMED_ONLY.includes(cat) ? "kept: nothing named" : "not in scope" };
  }
}

report.completedAt = new Date().toISOString();
report.durationMs = Date.now() - startedAt;

console.log(JSON.stringify(report, null, 2));
