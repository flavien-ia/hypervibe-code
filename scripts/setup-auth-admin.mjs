#!/usr/bin/env node
// setup-auth-admin.mjs - Deterministic core for /add-auth in admin-credentials mode.
//
// Single hardcoded admin (login = ADMIN_USERNAME, password hash in env vars).
// No DB, no users table, no OAuth. Pure NextAuth + Credentials provider with a
// Drizzle-free authorize() callback.
//
// FRESH INSTALL ONLY: refuses if `src/server/auth.ts` already exists. The
// upgrade case (admin already exists, user wants to add user-credentials, or
// vice versa) is handled by Claude in the SKILL Step 0 - it reads the existing
// auth.ts and edits it contextually rather than re-running this script.
//
// Usage:
//   node setup-auth-admin.mjs --name <project-name> [--web-dir .]
//
// stdout layout:
//   - Live logs: ▸ <step>, ✅ <result>, ⚠️ <warning>
//   - Handoff banner at the end
//   - Last line on success: JSON Claude can parse:
//     {"success":true,"authMode":"admin","adminAccess":"sealed","signInAddress":"<status>","envVars":[...]}
//     There is no production password at this point (decision of 20/11/2026): the admin space is
//     born SEALED, with a hash no password opens (admin-password.mjs, sealedHash), and its owner
//     chooses the password afterwards in the masked window (admin-password.mjs choose). Nothing is
//     generated, nothing is written in a file for them to copy.
//
// Exit codes:
//   0 = success
//   1 = preflight failed (bad args, missing dep, auth.ts exists, in monorepo without --allow-monorepo)
//   2 = a step failed mid-pipeline; partial state on disk; handoff banner explains

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { missingScript } from "./plugin-check.mjs";
import { randomBytes } from "node:crypto";
import { render } from "./_render.mjs";
import { ensureClientIp, hostClientAddress } from "./_client-ip.mjs";
import { DEV_PASSWORD, ensureStageIgnored, publication, sealedHash } from "./admin-password.mjs";
import { ensureAuthUrl } from "./_auth-url.mjs";
import { BARRIER_REASONS, ensureAdminMiddleware } from "./admin-gate.mjs";
import { REQUIRE_ADMIN, takenAdminPages, writeAdminPages as writePages } from "./admin-pages.mjs";
import { isI18nSetUp } from "./_i18n-detect.mjs";

import { ensureToolsInPath } from "./_ensure-tools-path.mjs";
import { pnpmEnv } from "./_pnpm-store.mjs";

// Prepend common CLI install dirs to process.env.PATH so subprocess invocations
// (pnpm, the forge's tool, the host's tool, git, node) find their binaries even if Claude Code
// inherited a stale PATH (typical when tools were just installed via /start-hypervibe-code).
ensureToolsInPath();

const __dirname = dirname(fileURLToPath(import.meta.url));

// ─── args ─────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
let name = "";
let webDir = ".";

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--name" && args[i + 1]) name = args[++i];
  else if (a === "--web-dir" && args[i + 1]) webDir = args[++i];
  else fail(`Unknown arg: ${a}`);
}

if (!name) fail("Usage: --name <project-name> is required (used for the API-keys label)");
if (!/^[a-z0-9][a-z0-9-]{0,48}[a-z0-9]$/.test(name)) {
  fail(`--name must be kebab-case (lowercase a-z, 0-9, -), 2-50 chars. Got: ${name}`);
}

const WEB_DIR = resolve(process.cwd(), webDir);

// ─── helpers ──────────────────────────────────────────────────────────
const STEPS = [
  "preflight",
  "installNextAuth",
  "generateAuthSecret",
  "hashPasswords",
  "writePasswordTs",
  "writeAuthTs",
  "writeApiRoute",
  "ignorePasswordFile",
  "writeAdminPages",
  "writeAdminGate",
  "pushEnvVars",
  "giveSiteAddress",
];
const completed = [];
const warnings = [];
let current = null;
const state = {
  authSecret: null,
  devHash: null,
  prodHash: null,
  adminGate: null,
  signInAddress: null,
  pages: [],
};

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
  console.log("setup-auth-admin handoff state");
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
        "  - Each step in this script maps 1:1 to a section of _setup-auth-admin SKILL.md.\n",
    );
  }
  console.log("────────────────────────────────────────────────────────");
}

function fail(msg) {
  console.error(`\n❌ ${msg}`);
  if (completed.length || current) dumpHandoff(false);
  process.exit(completed.length || current ? 2 : 1);
}

process.on("uncaughtException", (e) => {
  console.error(`\n❌ Unhandled exception: ${e.message}`);
  if (e.stack) console.error(e.stack);
  dumpHandoff(false);
  process.exit(2);
});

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

// ─── Step 1: preflight ────────────────────────────────────────────────
async function preflight() {
  log("Preflight");

  const pkgPath = join(WEB_DIR, "package.json");
  if (!existsSync(pkgPath)) {
    fail(`No package.json at ${WEB_DIR}. Pass --web-dir <path-to-nextjs-app> if needed.`);
  }
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  if (!deps.next) fail(`${WEB_DIR} doesn't depend on Next.js - add-auth requires a Next.js project.`);

  // The production password is for whoever may publish (admin-password.mjs, publication): where
  // the hosting is reached through the project's repository, that right is read here, before
  // anything is installed or written, rather than met as a refused push at the last step.
  const right = publication(WEB_DIR);
  if (!right.may) {
    fail(`The admin login's production password is set by whoever may publish, and ${right.reason}. Nothing was installed nor written: your administrator sets the admin login up, or gives you that right.`);
  }

  // Refuse if any auth.ts exists (fresh install only - upgrade is Claude's job).
  const authPath = join(WEB_DIR, "src/server/auth.ts");
  if (existsSync(authPath)) {
    fail(
      `${authPath} already exists. setup-auth-admin only handles fresh installs. ` +
        "If you want to ADD admin auth on top of an existing user-credentials setup, " +
        "Claude must edit the existing auth.ts contextually - see add-auth SKILL Step 0.",
    );
  }

  // Refuse if any of the admin pages we'll scaffold already exist (avoid clobbering
  // user customizations on a re-run), at the root of src/app or under [locale]: a page left on
  // the other side would answer in place of the new one.
  const pageCollisions = [...takenAdminPages(WEB_DIR).map((t) => t.file), REQUIRE_ADMIN[0]];
  for (const rel of pageCollisions) {
    if (existsSync(join(WEB_DIR, rel))) {
      fail(
        `${rel} already exists. setup-auth-admin only handles fresh installs. ` +
          "Delete this file manually if you really mean to regenerate it, then re-run.",
      );
    }
  }

  // rate-limit.ts is created by setup-security.mjs in bootstrap. If absent (standalone
  // /add-auth), warn - authorize() in the auth.ts template imports from ~/lib/rate-limit (the
  // limit on sign-in attempts lives there since 3.4.23) and won't compile.
  const rateLimitPath = join(WEB_DIR, "src/lib/rate-limit.ts");
  if (!existsSync(rateLimitPath)) {
    warn(
      "src/lib/rate-limit.ts not found - bootstrap usually creates it via setup-security.mjs. " +
        "The generated src/server/auth.ts imports `checkRateLimit` from " +
        "~/lib/rate-limit, so the build will fail until you create that utility (see " +
        "scripts/setup-security.mjs for reference).",
    );
  }

  // pnpm available?
  const pnpm = capture("pnpm --version", WEB_DIR);
  if (pnpm.status !== 0) fail("pnpm CLI is missing or broken.");

  ok(`Web dir OK: ${WEB_DIR}`);
}

// ─── Step 2: install NextAuth ─────────────────────────────────────────
async function installNextAuth() {
  log("Installing next-auth@beta");
  run("pnpm add next-auth@beta", WEB_DIR);
  ok("next-auth installed");
}

// ─── Step 3: generate AUTH_SECRET ─────────────────────────────────────
async function generateAuthSecret() {
  log("Generating AUTH_SECRET (32 bytes base64url)");
  state.authSecret = randomBytes(32).toString("base64url");
  ok("AUTH_SECRET generated");
}

// ─── Step 4: hash dev + prod passwords ────────────────────────────────
async function hashPasswords() {
  log("Hashing admin passwords (dev + prod)");

  const hashScript = join(__dirname, "hash-password.mjs");
  { const damaged = missingScript(hashScript); if (damaged) fail(damaged); }

  // Dev: the fixed development password (DEV_PASSWORD), piped via stdin
  const devRes = spawnSync("node", [hashScript], {
    cwd: WEB_DIR,
    input: DEV_PASSWORD,
    stdio: ["pipe", "pipe", "pipe"],
    encoding: "utf8",
  });
  if (devRes.status !== 0) {
    if (devRes.stderr) process.stderr.write(devRes.stderr);
    fail(`hash-password.mjs (dev) failed with exit ${devRes.status}`);
  }
  state.devHash = devRes.stdout.trim();
  if (!/^[0-9a-f]+:[0-9a-f]+$/.test(state.devHash)) {
    fail(`Unexpected dev hash format: ${state.devHash.slice(0, 50)}`);
  }
  ok("Dev hash ready");

  // Prod: no password at all. The admin space is born sealed, with a hash no password opens, and
  // its owner chooses the password afterwards in the masked window (admin-password.mjs choose).
  // This script often runs with nobody at the keyboard (/bootstrap's autonomous phase): a
  // password generated here had to be written somewhere readable for its owner to find.
  state.prodHash = sealedHash();
  ok("Prod: the admin space is sealed (no password exists yet; its owner chooses one in the masked window)");
}

// ─── Step 5: write src/lib/password.ts ────────────────────────────────
async function writePasswordTs() {
  log("Writing src/lib/password.ts");
  const dest = join(WEB_DIR, "src/lib/password.ts");
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, render("auth/admin/password.ts", {}));
  ok("password.ts written");
}

// ─── Step 6: write src/server/auth.ts ─────────────────────────────────
async function writeAuthTs() {
  log("Writing src/server/auth.ts");
  const dest = join(WEB_DIR, "src/server/auth.ts");
  writeFileSync(dest, render("auth/admin/auth.ts", {}));
  // authorize() reads the visitor's address where the project's host gives it (scripts/_client-ip.mjs).
  const address = ensureClientIp(WEB_DIR, { clientAddress: await hostClientAddress(WEB_DIR) });
  ok(`auth.ts written (mode: admin); src/lib/client-ip.ts: ${address}`);
}

// ─── Step 7: write API route (NextAuth's handlers; the limit is in authorize()) ───
async function writeApiRoute() {
  log("Writing src/app/api/auth/[...nextauth]/route.ts");
  const dest = join(WEB_DIR, "src/app/api/auth/[...nextauth]/route.ts");
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, render("auth/admin/route.ts", {}));
  ok("NextAuth API route written");
}

// ─── Step 8: write admin pages (signin + protected route group) ───────
// Scaffolds a minimal but functional admin space using the route group pattern
// so the layout's check doesn't catch /admin/signin (which would cause an infinite
// redirect loop). Claude restyles afterwards based on the project's design.
// Every page of the group calls requireAdmin() on its first line (3.4.17): the
// layout's check alone let the page's content leave in the body of its redirect.
// On a multilingual site they go under src/app/[locale]/, like every page (admin-pages.mjs).
async function writeAdminPages() {
  log("Writing admin pages (signin + protected route group + requireAdmin)");
  state.pages = writePages(WEB_DIR);
  ok(`Pages written: /admin/signin (signin form), /admin (protected dashboard placeholder): ${state.pages.join(", ")}`);
}

// ─── Step 8b: the first barrier, a middleware (3.4.17) ────────────────
// src/middleware.ts (src/proxy.ts from Next.js 16) sends a request for an admin
// page without a session cookie to the sign-in page before anything renders. A
// first barrier, never the only one. A middleware the project already has is never
// replaced: the warning names it, and Claude merges by hand or tells the person.
async function writeAdminGate() {
  log("Writing the admin gate's middleware (never over an existing one)");
  state.adminGate = ensureAdminMiddleware(WEB_DIR);
  const { status, file, next } = state.adminGate;
  if (status === "written") ok(`Middleware written: ${file} (Next.js ${next ?? "version unknown"})`);
  else if (status === "present") ok(`Admin gate already in place: ${file}`);
  else if (status === "skipped") {
    // The corrective 3.4.18 (reported in R7e): a next-auth older than 5, or a renamed session cookie.
    warn(`No middleware written (${state.adminGate.reason}): ${BARRIER_REASONS[state.adminGate.reason]}. The pages stay protected by requireAdmin().`);
  } else {
    warn(
      `The project already has a middleware (${file}): left as it is. The admin gate is not in it yet: ` +
        "merge templates/auth/admin/middleware.ts into it by hand when that is safe, or tell the person what to add. " +
        (isI18nSetUp(WEB_DIR) ? "The site is multilingual: the check must cover /admin and /<locale>/admin, the sign-in page excepted, before the languages' own routing. " : "") +
        "The pages stay protected by requireAdmin() either way.",
    );
  }
}

// ─── Step 7b: the masked window's file, ignored by git from now on ────
// The window where the owner chooses the production password keeps the entry in
// .env.admin-password for the seconds it takes to hash it. It opens at the very end of /bootstrap:
// written here, the line of .gitignore leaves with the commit of the sign-in, and the repository's
// last commit stays the one online (scripts/admin-password.mjs, ensureStageIgnored).
async function ignorePasswordFile() {
  log("Keeping the password window's file out of git (.gitignore)");
  const r = ensureStageIgnored(WEB_DIR);
  if (r.failed) warn(`.gitignore could not be written: the window adds ${r.file} itself when it opens, in a commit of its own.`);
  else ok(r.added ? `.gitignore: ${r.file} added` : `.gitignore already names ${r.file}`);
}

// ─── Step 9: push env vars ────────────────────────────────────────────
async function pushEnvVars() {
  log("Pushing AUTH_SECRET + ADMIN_USERNAME + ADMIN_PASSWORD_HASH_DEV + ADMIN_PASSWORD_HASH_PROD");
  const helper = join(__dirname, "push-env-vars.mjs");
  { const damaged = missingScript(helper); if (damaged) fail(damaged); }

  const kvs = [
    `AUTH_SECRET=${state.authSecret}`,
    `ADMIN_USERNAME=admin`,
    `ADMIN_PASSWORD_HASH_DEV=${state.devHash}`,
    `ADMIN_PASSWORD_HASH_PROD=${state.prodHash}`,
  ];

  // ADMIN_PASSWORD_HASH_DEV must reach development (we want the dev login working
  // locally too); --target=all forces all 3 environments regardless of NEXT_PUBLIC_ prefix.
  // On the helper's standard input, never as arguments: an argument can be read in the process
  // list by anything running on the machine (3.3.4). The helper writes .env first, so a push that
  // failed can be run again from it without the values being typed or shown.
  const res = spawnSync("node", [helper, "--target=all", "--stdin"], {
    cwd: WEB_DIR,
    input: kvs.join("\n") + "\n",
    stdio: ["pipe", "inherit", "inherit"],
    shell: false,
  });
  if (res.status !== 0) {
    fail(
      "push-env-vars.mjs failed. The code is in place but env vars didn't land. Push them again from .env, without showing them: " +
        "grep -E '^(AUTH_SECRET|ADMIN_USERNAME|ADMIN_PASSWORD_HASH_DEV|ADMIN_PASSWORD_HASH_PROD)=' .env | node " + helper + " --target=all --stdin",
    );
  }
  ok("Env vars pushed");
}

// ─── The site's address, for the sign-in, where its host does not say it ───
// The sign-in library answers 500 to every one of its routes in production unless it is told the
// site's address or runs on a platform it recognises (scripts/_auth-url.mjs). Where the host's
// module says the project must, AUTH_URL is written at the host, for production, with the address
// read there. Never fails the installation: a site that has no address yet gets it before its
// next publication (scripts/host/publish.mjs), and the handoff says what is left.
async function giveSiteAddress() {
  log("Giving the sign-in the site's address, where the site's host does not say it");
  state.signInAddress = await ensureAuthUrl({ projectDir: WEB_DIR, webDir: WEB_DIR });
  const s = state.signInAddress;
  if (s.status === "not-needed") ok(`Nothing to give: ${s.host ?? "the site's host"} tells the sign-in the site's address itself`);
  else if (s.status === "written" || s.status === "replaced") ok(`AUTH_URL written at the host for production: ${s.url} (read by the next deployment)`);
  else if (s.status === "present") ok("AUTH_URL is already at the host for production");
  else if (s.status === "no-address") console.log(`  ℹ️  ${s.next}`);
  else warn(`setup-auth-admin: AUTH_URL was not written (${s.status}${s.reason ? `: ${s.reason}` : ""}). ${s.next ?? ""}`);
}

// ─── MAIN ─────────────────────────────────────────────────────────────
await step("preflight", preflight);
await step("installNextAuth", installNextAuth);
await step("generateAuthSecret", generateAuthSecret);
await step("hashPasswords", hashPasswords);
await step("writePasswordTs", writePasswordTs);
await step("writeAuthTs", writeAuthTs);
await step("writeApiRoute", writeApiRoute);
await step("ignorePasswordFile", ignorePasswordFile);
await step("writeAdminPages", writeAdminPages);
await step("writeAdminGate", writeAdminGate);
await step("pushEnvVars", pushEnvVars);
await step("giveSiteAddress", giveSiteAddress);

dumpHandoff(true);

console.log(`
🎉 setup-auth-admin complete.

   Mode:           admin (single hardcoded admin via env vars, no DB)
   auth.ts:        src/server/auth.ts
   password.ts:    src/lib/password.ts
   API route:      src/app/api/auth/[...nextauth]/route.ts (NextAuth's handlers)
   Sign-in limit:  5 attempts per address in 15 minutes, in authorize() (src/server/auth.ts)
   Pages:          /admin/signin (signin form) + /admin (protected dashboard placeholder)
                   Route group (protected) isolates the gate from the signin page (no redirect loop)
                   Every page of the group starts with await requireAdmin() (src/server/require-admin.ts)
   Middleware:     ${state.adminGate?.status === "existing" ? `none added, the project already has ${state.adminGate.file}` : state.adminGate?.status === "skipped" ? `none added (${state.adminGate.reason})` : state.adminGate?.file ?? "none"}
   Env vars:       AUTH_SECRET, ADMIN_USERNAME, ADMIN_PASSWORD_HASH_DEV, ADMIN_PASSWORD_HASH_PROD${state.signInAddress?.url ? `\n                   AUTH_URL at the host, production only: ${state.signInAddress.url}` : ""}

Dev login:    admin / Admin1234!
Prod login:   admin / no password yet: the admin space online is sealed until its owner chooses
              one in the masked window (node admin-password.mjs choose --project-dir <app folder>)

Next: Claude takes over for the CLAUDE.md update (via _update-claude-md) and the user-facing
summary, and has the person choose the production password in the masked window.
`);

// Last line: structured JSON. No password exists at this point: `adminAccess` says so.
console.log(
  JSON.stringify({
    success: true,
    authMode: "admin",
    adminAccess: "sealed",
    signInAddress: state.signInAddress?.status ?? null,
    adminGate: state.adminGate,
    pages: state.pages,
    envVars: ["AUTH_SECRET", "ADMIN_USERNAME", "ADMIN_PASSWORD_HASH_DEV", "ADMIN_PASSWORD_HASH_PROD"],
  }),
);
