#!/usr/bin/env node
// setup-db.mjs - Deterministic core for /add-db (a PostgreSQL database + Drizzle, single-project mode).
//
// Creates the project's database through the database facade (scripts/db/db.mjs: whichever
// provider the project chose, in the EU by default, its residency recorded in the manifest),
// installs the driver that provider's module names, writes the client file it ships, pushes
// the schema, and delivers DATABASE_URL via push-env-vars.mjs. This script names no provider.
//
// MONOREPO is NOT supported in this v1 - the script refuses --monorepo with a clear
// message; Claude is expected to handle that case manually (it's rare and involves
// non-trivial code moves into packages/db/).
//
// Usage:
//   node setup-db.mjs --name <project-name> [--web-dir .] [--description "..."] [--monorepo] [--new]
//   node setup-db.mjs --name <project-name> --web-dir <monorepo-root> --provision-only
//
// --provision-only is what the monorepo path of /add-db runs: create the database (same EU
// region, same organisation handling), write DATABASE_URL into <web-dir>/.env and the hosting,
// record it in the manifest, and stop. No driver install, no client swap, no schema push:
// in a monorepo those belong to packages/db and stay Claude-piloted. It replaces a bare
// `curl POST /projects` that named NO region (so the database was created in the US) and
// whose response put the connection string, password included, in the conversation.
//
// Args:
//   --name        the database's name (the project's) + (informational) table prefix
//   --web-dir     Directory containing package.json + next dep (default: cwd)
//   --description Optional, currently unused
//   --monorepo    If passed, the script fails - monorepo handling is Claude-piloted in v1.
//   --provision-only  Create the database and deliver DATABASE_URL, nothing else (see above).
//   --replace     The project's DATABASE_URL points at ANOTHER provider's database and is to be
//                 replaced by the one this run creates (a change of provider, /add-db's menu or the
//                 sheet "Changing a provider"). Without it, such a project stops the run before
//                 anything is created: a run by mistake would cut the site from its data.
//   --new         A NEW database, never one found under that name: a database of that name stops
//                 the run before anything is created or issued (choice 2 of /add-db: where the
//                 archive kept its name, the archived database must never come back as the new one)
//
// stdout layout:
//   - Live logs: ▸ <step>, ✅ <result>, ⚠️ <warning>
//   - Handoff banner at the end (success OR failure)
//   - Last line on success: a single JSON object Claude can parse:
//       {"success": true, "projectId": "...", "host": "...", "region": "...", "projectName": "...", "connectionExpiresAt": null}
//     (`region`: what the provider answered; `connectionExpiresAt`: the day the connection stops
//     working by itself, null when it does not)
//
// Exit codes:
//   0 = success
//   1 = preflight failed (bad args, missing env, in monorepo)
//   2 = a step failed mid-pipeline; partial state on disk; handoff banner explains

import { spawnSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { basename, resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { missingScript } from "./plugin-check.mjs";
import { connectionsAfterCreate, create as createInFacade, expiryOf, openDb, wireClient } from "./db/db.mjs";
import { sheetOf } from "./stack/modules.mjs";
import { refuseStray } from "./stack/settled.mjs";
import { wiredElsewhere } from "./db/connection.mjs";

import { ensureToolsInPath } from "./_ensure-tools-path.mjs";
import { pnpmEnv } from "./_pnpm-store.mjs";
import { checkBeforeForcePush } from "./db/schema-drift.mjs";

// Prepend common CLI install dirs to process.env.PATH so subprocess invocations
// (pnpm, the forge's tool, the host's tool, git, node) find their binaries even if Claude Code
// inherited a stale PATH (typical when tools were just installed via /start-hypervibe-code).
ensureToolsInPath();

const __dirname = dirname(fileURLToPath(import.meta.url));

// ─── the run's state ──────────────────────────────────────────────────
// Declared before the arguments are read: a stop on a failure reads it, and a bad argument already stops.
const completed = [];
const warnings = [];
let current = null;
// State accumulated during the run; emitted as JSON on success.
const state = {
  projectName: null,
  projectId: null,
  host: null,
  region: null,
  connectionUri: null,
  directUri: null,
  // The day the connection stops working by itself (a provider whose passwords expire), or null.
  connectionExpiresAt: null,
};
// Whether DATABASE_URL was handed to the env helper (tried) and landed (delivered): keepIssued().
let deliveryTried = false;
let connectionDelivered = false;

// ─── args ─────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
let name = "";
let webDir = ".";
let description = "";
let monorepoFlag = false;
let provisionOnly = false;
let newOnly = false;
let replaceOther = false;

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--name" && args[i + 1]) name = args[++i];
  else if (a === "--web-dir" && args[i + 1]) webDir = args[++i];
  else if (a === "--description" && args[i + 1]) description = args[++i];
  else if (a === "--monorepo") monorepoFlag = true;
  else if (a === "--provision-only") provisionOnly = true;
  else if (a === "--new") newOnly = true;
  else if (a === "--replace") replaceOther = true;
  else fail(`Unknown arg: ${a}`);
}

if (!name) {
  fail('Usage: node setup-db.mjs --name NAME [--web-dir .] [--description "..."] [--monorepo]');
}
if (!/^[a-z0-9][a-z0-9-]{0,48}[a-z0-9]$/.test(name)) {
  fail(`--name must be kebab-case (lowercase a-z, 0-9, -), 2-50 chars. Got: ${name}`);
}

const WEB_DIR = resolve(process.cwd(), webDir);
state.projectName = name;

// ─── helpers ──────────────────────────────────────────────────────────
const STEPS = provisionOnly
  ? ["preflight", "listProjects", "createProject", "pushEnvVars"]
  : ["preflight", "listProjects", "createProject", "installDriver", "swapDriver", "pushSchema", "pushEnvVars"];


async function step(stepName, fn) {
  current = stepName;
  await fn();
  completed.push(stepName);
  current = null;
}

function log(msg) {
  console.log(`\n▸ ${msg}`);
}
function ok(msg) {
  console.log(`  ✅ ${msg}`);
}
function warn(msg) {
  console.warn(`  ⚠️  ${msg}`);
  warnings.push(msg);
}

function dumpHandoff(success) {
  const remaining = STEPS.filter((s) => !completed.includes(s) && s !== current);
  console.log("\n────────────────────────────────────────────────────────");
  console.log("setup-db handoff state");
  console.log("────────────────────────────────────────────────────────");
  console.log(`✅ Completed (${completed.length}/${STEPS.length}): ${completed.join(", ") || "none"}`);
  if (current) console.log(`❌ Failed at: ${current}`);
  if (remaining.length) console.log(`⏸  Not attempted: ${remaining.join(", ")}`);
  if (warnings.length) {
    console.log(`\n⚠️  ${warnings.length} warning(s) during the run:`);
    for (const w of warnings) console.log(`   - ${w}`);
  }
  if (!success) {
    console.log(
      "\nFor the agent picking this up:\n" +
        `  - Web dir: ${WEB_DIR}\n` +
        `  - Database (if created): ${state.projectId || "not created"}\n` +
        "  - Each step in this script maps 1:1 to a section of add-db SKILL.md.\n",
    );
  }
  console.log("────────────────────────────────────────────────────────");
}

// Stop the process with an exact exit code, even right after a network call.
// On Windows, process.exit() called within a few ms of the last HTTPS response crashes
// Node (libuv assertion "UV_HANDLE_CLOSING") and the process reports 127 - the caller then
// cannot tell 2 (partial, resume possible) from 1 (nothing done). Measured 2026-08-04:
// systematic under 10 ms, never above 50 ms. The pause below is SYNCHRONOUS on purpose:
// fail() must never return to its caller, so we cannot wait through the event loop.
// It only ever runs on a failure path.
function exitNow(code) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  process.exit(code);
}

function fail(msg) {
  console.error(`\n❌ ${msg}`);
  sayKept(keepIssued());
  if (completed.length || current) dumpHandoff(false);
  exitNow(completed.length || current ? 2 : 1);
}

process.on("uncaughtException", (e) => {
  console.error(`\n❌ Unhandled exception: ${e.message}`);
  if (e.stack) console.error(e.stack);
  sayKept(keepIssued());
  dumpHandoff(false);
  exitNow(2);
});

/** What became of a connection this run issued and had not delivered yet, when it stops (keepIssued). */
function sayKept(kept) {
  if (kept === true) console.error("   DATABASE_URL (issued by this run) was written into .env and the site's host before stopping: it is the connection in service now. The site online takes it at its next deployment.");
  if (kept === false) {
    console.error(
      `   DATABASE_URL (issued by this run) could NOT be written: deliver one with \`node scripts/db/db.mjs deliver ${name}\`, which writes it without ever showing it, then redeploy the site. Never print it, never paste it in the conversation.`,
    );
  }
}

function run(cmd, cwd, opts = {}) {
  const cmdStr = Array.isArray(cmd) ? cmd.join(" ") : cmd;
  const res = spawnSync(cmdStr, {
    cwd,
    stdio: opts.capture ? "pipe" : "inherit",
    shell: true,
    encoding: "utf8",
    env: pnpmEnv(cmdStr, cwd),
  });
  if (res.status !== 0 && !opts.allowFail) {
    if (opts.capture) {
      if (res.stdout) process.stderr.write(res.stdout);
      if (res.stderr) process.stderr.write(res.stderr);
    }
    fail(`Command failed (exit ${res.status}): ${cmdStr}`);
  }
  return res;
}

function capture(cmd, cwd) {
  return run(cmd, cwd, { capture: true, allowFail: true });
}

// The project's database, opened once: the module the project chose, configured with the
// credential this harness keeps in the vault. A closed vault and a missing key are said as
// what they are (codes 2, 3 and 7 of scripts/stack/contract.mjs), never confused.
let db = null;
async function database() {
  if (db) return db;
  // Nothing is created for a project that visibly lives on another stack (stack/settled.mjs).
  try {
    await refuseStray({ capability: "db", projectDir: WEB_DIR });
  } catch (e) {
    fail(`STACK_UNSETTLED: ${e.message}`);
  }
  try {
    db = await openDb({ projectDir: WEB_DIR });
    // Reads the credential now, so that a closed vault stops the run at the preflight.
    await db.module.status().then((st) => {
      if (st.signedIn === false) fail(`DB_ACCOUNT_UNREACHABLE: ${db.displayName} did not accept the key (${st.detail ?? "no detail"}).`);
    });
  } catch (e) {
    if (e?.code === 2 || e?.code === 3) {
      fail(
        "VAULT_LOCKED: the vault is locked or its session expired, so the database provider's key could not be read.\n" +
          "Nothing is missing: open the vault (node scripts/vault/launch.mjs unlock), then re-run this script.\n" +
          "Do NOT create a new key.",
      );
    }
    // A module of the person's own that cannot be used says why itself: no key is missing.
    if (String(e?.reason ?? "").startsWith("own-module-")) fail(`DB_MODULE_UNUSABLE: ${e.message}`);
    if (e?.code === 7) {
      fail(
        `DB_KEY_MISSING: ${e.message}\n` +
          `The module's sheet (${(db && sheetOf("db", db.provider)) ?? "its SETUP.md"}#key) says where to create the key; store it in the vault with\n` +
          "  node scripts/vault/launch.mjs add ... (if the vault is not set up, run the _add-keyring skill first). Then re-run this script.",
      );
    }
    throw e;
  }
  return db;
}

// ─── Step 1: preflight ────────────────────────────────────────────────
async function preflight() {
  log("Preflight");

  if (monorepoFlag && !provisionOnly) {
    fail(
      "MONOREPO_NOT_SUPPORTED_IN_V1: setup-db.mjs only handles single-project setups. " +
        "For monorepos (apps/web + packages/db pattern), Claude must scaffold the shared " +
        "packages/db package manually following the add-db SKILL.md instructions.",
    );
  }

  const opened = await database();

  // A database already wired, at ANOTHER provider: replacing it is a decision, never a side effect
  // (26/11/2026: the run created the new database and overwrote DATABASE_URL in
  // .env and at the host without a word). Only the host is read, never the rest of the URL.
  const currentHost = wiredElsewhere(WEB_DIR, opened.module);
  if (currentHost && !replaceOther) {
    fail(
      `DB_ALREADY_WIRED: this project's DATABASE_URL points at a database that is not ${opened.displayName}'s (${currentHost}). ` +
        "Running this would create a new database and replace that connection in .env and at the site's host, cutting the site from its current data. " +
        "Nothing was created. If replacing it is the intent (a change of provider, its data copied over or given up), run this again with --replace.",
    );
  }

  const pkgPath = join(WEB_DIR, "package.json");
  if (!existsSync(pkgPath)) {
    fail(`No package.json at ${WEB_DIR}. Pass --web-dir <path-to-nextjs-app> if needed.`);
  }
  if (provisionOnly) {
    // The database and its DATABASE_URL only: nothing is installed or rewritten, so the
    // folder does not have to be a Next.js app (it is the root of a monorepo).
    ok(`Provision only, DATABASE_URL will be written in: ${WEB_DIR}`);
    return;
  }
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  if (!deps.next) fail(`${WEB_DIR} doesn't depend on Next.js - add-db requires a Next.js project.`);
  if (!deps["drizzle-orm"]) {
    fail(
      `${WEB_DIR} doesn't depend on drizzle-orm - this script assumes a T3 scaffold has run first. ` +
        "Run /bootstrap before /add-db, or install Drizzle manually.",
    );
  }

  // pnpm available?
  const pnpm = capture("pnpm --version", WEB_DIR);
  if (pnpm.status !== 0) fail("pnpm CLI is missing or broken.");

  ok(`Web dir OK: ${WEB_DIR}`);
}

// ─── Step 2: list databases ───────────────────────────────────────────
// Surfaces an early warning when the account approaches the number of databases its plan
// allows. The ceiling comes from the module's limits(), never from a number typed here.
async function listProjects() {
  const { module: mod, displayName } = await database();
  log(`Listing the existing ${displayName} databases`);
  const { databases, organisation } = await mod.listDatabases();
  // Say WHERE that count comes from. "0 existing" on an account full of databases is the
  // exact reading that used to send people looking in the wrong place.
  ok(`${databases.length} existing database(s) on the account. ${organisation ?? ""}`.trim());
  const max = mod.limits().perAccount?.databases;
  if (max && databases.length >= max - 5) {
    warn(`DB_QUOTA_NEAR_LIMIT: ${databases.length}/${max} databases used on this plan. Creating a new one may fail. Consider archiving an unused one first.`);
  }
  if (databases.some((d) => d.name === name)) {
    if (newOnly) fail(takenMessage(displayName));
    warn(
      `DB_ALREADY_EXISTS: a database named "${name}" already exists. It is REUSED, never created twice. ` +
        "To start from a new one under this name, the current one must first leave the name: choice 2 of /add-db says how (archiving frees it only where `db.mjs archive` answers a `renamedTo`).",
    );
  }
}

/** --new, and a database of that name is there: nothing is created nor issued (revue finale, 2.3). */
function takenMessage(displayName) {
  return (
    `DB_NAME_TAKEN: --new asks for a NEW database, and "${name}" already exists at ${displayName}: it is never reused here ` +
    "(it may be the one just archived, which keeps its name at this provider). Nothing was created nor issued."
  );
}

// ─── Step 3: create the database ──────────────────────────────────────
async function createProject() {
  const opened = await database();
  const mod = opened.module;
  // In the EU by default, the same region as the hosting (set at the site's creation by
  // bootstrap): the project's privacy policy promises it, and a database next to its
  // functions answers faster. The module says which residency that is.
  const wanted = mod.residencies().find((r) => r.default);
  log(`Creating the database "${name}" at ${opened.displayName}, in ${wanted.id} (${wanted.label})`);
  const made = await createInFacade(opened, name, { residency: wanted.id });
  // --new and a database found under that name (one the list above missed): stop before anything
  // is issued, so that the archived database never comes back as the new one.
  if (newOnly && !made.created) fail(takenMessage(opened.displayName));
  state.projectId = made.database.id;
  // Where the database REALLY is: what the provider answers, never what was asked.
  state.region = made.database.residency;
  if (!made.residencyOk) {
    warn(
      `DB_REGION_MISMATCH: asked for ${wanted.id}, the database is in ${state.region || "an unknown region"}. ` +
        "Tell the user before going further: the project's privacy policy promises where the data lives.",
    );
  }
  if (!/^recorded/.test(made.manifest)) warn(`Could not record in the resource manifest: ${made.manifest}`);

  // The connection URL, obtained IN-PROCESS and never printed (the facade's connectionsAfterCreate):
  // the application gets the pooled one (what a serverless host opens by the hundred), the schema
  // tool the direct one. A provider that shows a connection once handed it at creation; one that
  // ISSUES a secret at each request is asked once, the same connection serving both. An EXISTING
  // database at a provider whose new connection replaces the one in service is refused there,
  // nothing issued: the site online would lose its database until its next deployment.
  let urls;
  try {
    urls = await connectionsAfterCreate(opened, made);
  } catch (e) {
    if (e?.reason === "connection-in-service") fail(`DB_CONNECTION_IN_SERVICE: ${e.message}`);
    throw e;
  }
  state.connectionUri = urls.pooled;
  state.directUri = urls.direct;
  try {
    state.host = new URL(state.connectionUri).host;
  } catch {
    state.host = "(parse failed)";
  }
  state.connectionExpiresAt = (await expiryOf(opened, made.database)).expiresAt;
  ok(`Database ${state.projectId} ${made.created ? "created" : "found (reused)"} · host: ${state.host}`);
  if (state.connectionExpiresAt) warn(`DB_CONNECTION_EXPIRES: the connection stops working by itself on ${state.connectionExpiresAt.slice(0, 10)} (the provider's account caps the life of its keys). Register the date on the clock so that it reminds it.`);
}

// ─── Step 4: install the driver the module names ──────────────────────
async function installDriver() {
  const { packages = [], devPackages = [] } = (await database()).module.driver();
  log(`Installing ${packages.join(" ")}`);
  if (packages.length) run(`pnpm add ${packages.join(" ")}`, WEB_DIR);
  if (devPackages.length) run(`pnpm add -D ${devPackages.join(" ")}`, WEB_DIR);
  // T3 (postgres dbProvider) installs the `postgres` package as the driver. It may not be
  // needed any more, but uninstalling can break user code that imported it elsewhere.
  // Safer to leave it as an unused dep; the user can `pnpm remove postgres` later.
  ok(`${packages.join(" ")} installed`);
}

// ─── Step 5: write the client file the module ships ───────────────────
// By the facade's wire-client, the gesture a collaborator's /add-db makes too (revue finale, 2.2):
// the client the module ships over the T3 default (user edits are not kept: at /add-db time it is
// the T3 default), the files it imports beside it (a provider's certificate authority, say), and
// drizzle.config.ts's credentials when the module says they go through those files, so that a
// schema push checks the server the way the app does. Only the T3 shape is rewritten; any other is
// left untouched, and said.
async function swapDriver() {
  const opened = await database();
  const driver = opened.module.driver();
  log(`Writing the database client (${driver.orm})`);
  let wired;
  try {
    wired = wireClient(opened);
  } catch (e) {
    fail(`${e.message} Locate the db client manually and replace it with the module's own (${driver.clientFile}).`);
  }
  ok(`src/server/db/index.ts rewritten (${driver.orm})${wired.support.length ? `, with ${wired.support.map((f) => basename(f)).join(", ")}` : ""}`);
  if (wired.config?.changed) ok("drizzle.config.ts: its credentials check the server's certificate");
  for (const said of wired.left) warn(`DB_SCHEMA_TOOL_TLS: ${said}`);
}

// ─── Step 6: push schema ──────────────────────────────────────────────
async function pushSchema() {
  log("Pushing schema with drizzle-kit");
  // Use --force (drizzle-kit 0.30+) to skip the interactive "ALTER vs DROP+CREATE"
  // prompt on a fresh empty DB. If --force is rejected on older versions, retry without.
  // The schema tool connects over the PostgreSQL protocol: the direct connection.
  const env = { ...process.env, DATABASE_URL: state.directUri ?? state.connectionUri };
  // --force also accepts data-loss statements. On a fresh database there is
  // nothing to lose, but the database may already hold tables: say what the
  // push would destroy before letting --force through (scripts/db/schema-drift.mjs).
  const drift = await checkBeforeForcePush({ dir: WEB_DIR, env });
  if (drift.status !== "safe") console.log(drift.text);
  if (drift.block) {
    keepConnection();
    fail(
      "Schema NOT pushed: the live database holds data that schema.ts does not declare (listed above), " +
        "and the push would delete it. Show the list to the user, declare those tables/columns in schema.ts " +
        "or get an explicit go to drop them, then push by hand.",
    );
  }
  const probe = spawnSync("npx drizzle-kit push --help", {
    cwd: WEB_DIR,
    stdio: "pipe",
    shell: true,
    encoding: "utf8",
    env,
  });
  const supportsForce = drift.allowForce && probe.stdout?.includes("--force");
  const cmd = supportsForce ? "npx drizzle-kit push --force" : "npx drizzle-kit push";

  const res = spawnSync(cmd, {
    cwd: WEB_DIR,
    stdio: "inherit",
    shell: true,
    env,
  });
  if (res.status !== 0) {
    const kept = keepConnection();
    fail(
      `drizzle-kit push failed (exit ${res.status}). ` +
        "The database IS created, but the schema didn't push. " +
        (kept
          ? "DATABASE_URL is already written in .env and on the hosting: fix the schema, then retry with `cd " +
            WEB_DIR +
            " && pnpm db:push`. The connection string never has to be typed or shown."
          : "DATABASE_URL could NOT be written either: deliver one with `node scripts/db/db.mjs deliver " +
            name +
            "`, which writes it without ever showing it (at a provider that issues connections, a new one: the site online then needs a redeploy)."),
    );
  }
  ok("Schema pushed");
}

// The connection string exists in ONE place, this process. When a later step fails it must
// still land where the project reads it: a created database whose connection string was
// dropped on the floor left the agent reading it again from the API and pasting it in clear.
function deliverDatabaseUrl() {
  const helper = join(__dirname, "push-env-vars.mjs");
  deliveryTried = true;
  if (!existsSync(helper)) return { ok: false, helper };
  // The connection string is a secret, whole: it goes to the helper on its standard
  // input. As an argument it was readable in the process list.
  const res = spawnSync("node", [helper, "--stdin"], {
    cwd: WEB_DIR,
    input: `DATABASE_URL=${state.connectionUri}\n`,
    stdio: ["pipe", "inherit", "inherit"],
    shell: false,
  });
  connectionDelivered = res.status === 0;
  return { ok: connectionDelivered, helper };
}
function keepConnection() {
  if (!state.connectionUri || connectionDelivered) return connectionDelivered;
  log("Keeping DATABASE_URL (the database exists, its connection string must not be lost)");
  return deliverDatabaseUrl().ok;
}
/** On ANY stop after a connection was issued and before it was handed to the env helper (a driver
 *  that would not install, a client file not found): delivered first (revue finale, 2.1). At a
 *  provider that issues connections the one in service may already be this one: losing it would
 *  leave the project with none. null: nothing was issued, or its delivery was already tried. */
function keepIssued() {
  if (!state.connectionUri || deliveryTried) return null;
  return keepConnection();
}

// ─── Step 7: push DATABASE_URL via the env helper ─────────────────────
async function pushEnvVars() {
  log("Pushing DATABASE_URL to .env and the site's host");
  const helper = join(__dirname, "push-env-vars.mjs");
  { const damaged = missingScript(helper); if (damaged) fail(damaged); }
  // On failure this script used to PRINT the connection string, password included, straight
  // into the conversation. It is never printed any more (see deliverDatabaseUrl).
  const res = { status: deliverDatabaseUrl().ok ? 0 : 1 };
  if (res.status !== 0) {
    fail(
      "push-env-vars.mjs failed to push DATABASE_URL. " +
        "The database IS created and the schema IS pushed; only the env var didn't land everywhere. " +
        "The helper writes the project's .env FIRST, so the value is normally already there. " +
        "Retry without ever showing it: `cd " +
        WEB_DIR +
        " && grep '^DATABASE_URL=' .env | node " +
        helper +
        " --stdin`. If .env does not hold it, `node scripts/db/db.mjs deliver " +
        name +
        "` writes one (at a provider that issues connections, a new one: the site online then needs a redeploy). Never print it, never paste it in the conversation.",
    );
  }
  ok("DATABASE_URL written locally + pushed to the site's host");
}

// ─── MAIN ─────────────────────────────────────────────────────────────
await step("preflight", preflight);
await step("listProjects", listProjects);
await step("createProject", createProject);
if (!provisionOnly) {
  await step("installDriver", installDriver);
  await step("swapDriver", swapDriver);
  await step("pushSchema", pushSchema);
}
await step("pushEnvVars", pushEnvVars);

dumpHandoff(true);

// The database was recorded in the project's resource manifest, with its residency, by the
// facade (db.mjs create): that is what lets /save-project and /delete-project find it with
// certainty instead of guessing by name.

console.log(`

   Database:     ${state.projectName} (${state.projectId})
   Host:         ${state.host}
   Region:       ${state.region || "unknown (the provider did not say)"}
   Schema:       ${provisionOnly ? "NOT pushed (provision only: push it from the package that holds drizzle.config)" : "pushed"}
   Env vars:     DATABASE_URL written to .env + the site's host

Next: Claude takes over for the CLAUDE.md update (via _update-claude-md) and the user-facing summary.
`);

// Last line: structured JSON for Claude to parse.
console.log(
  JSON.stringify({
    success: true,
    projectId: state.projectId,
    host: state.host,
    region: state.region,
    projectName: state.projectName,
    connectionExpiresAt: state.connectionExpiresAt,
  }),
);
