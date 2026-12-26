#!/usr/bin/env node
// setup-auth-users.mjs - Deterministic core for /add-auth in user-credentials mode.
//
// Real user accounts in DB. Signup + signin + delete account flows. Optional
// forgot-password / reset-password if email is configured (detected via
// check-deps.mjs).
//
// FRESH INSTALL ONLY: refuses if `src/server/auth.ts` already exists. The
// upgrade case (users already exists, user wants to add admin, or vice versa)
// is handled by Claude in the SKILL Step 0 - it reads the existing auth.ts and
// edits it contextually rather than re-running this script.
//
// Usage:
//   node setup-auth-users.mjs --name <project-name> [--web-dir .]
//
// stdout layout:
//   - Live logs: ▸ <step>, ✅ <result>, ⚠️ <warning>
//   - Handoff banner at the end
//   - Last line on success: JSON Claude can parse:
//       {"success":true,"authMode":"users","emailReset":bool,"emailProvider":"<the sender>|none","envVars":["AUTH_SECRET"]}

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { damagedFromOutput, missingScript } from "./plugin-check.mjs";
import { randomBytes } from "node:crypto";
import { render } from "./_render.mjs";
import { isI18nSetUp } from "./_i18n-detect.mjs";
import { pagesBase, takenRoutes } from "./_app-pages.mjs";
import { openEmail, templateFor } from "./email/email.mjs";
import { ensureSiteUrl, hostDeployment } from "./_site-url.mjs";
import { ensureAccountEmail } from "./_account-email.mjs";
import { ensureClientIp, hostClientAddress } from "./_client-ip.mjs";
import { ensureAuthUrl } from "./_auth-url.mjs";

import { ensureToolsInPath } from "./_ensure-tools-path.mjs";
import { pnpmEnv } from "./_pnpm-store.mjs";
import { checkBeforeForcePush } from "./db/schema-drift.mjs";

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

if (!name) fail("Usage: --name <project-name> is required");
if (!/^[a-z0-9][a-z0-9-]{0,48}[a-z0-9]$/.test(name)) {
  fail(`--name must be kebab-case (lowercase a-z, 0-9, -), 2-50 chars. Got: ${name}`);
}

const WEB_DIR = resolve(process.cwd(), webDir);

// ─── helpers ──────────────────────────────────────────────────────────
const STEPS = [
  "preflight",
  "detectEmail",
  "installDeps",
  "generateAuthSecret",
  "patchSchema",
  "pushSchema",
  "writePasswordTs",
  "writeAuthTs",
  "ensureRateLimitInfra",
  "addProtectedProcedure",
  "writeAuthRouter",
  "registerAuthRouter",
  "writeApiRoute",
  "writeAuthPages",
  "pushEnvVars",
  "giveSiteAddress",
];
const completed = [];
const warnings = [];
let current = null;
const state = {
  authSecret: null,
  emailOk: false,
  emailProvider: "none", // the sender's module (scripts/email/providers/<p>), or "none"
};

async function step(stepName, fn) {
  current = stepName;
  await fn();
  completed.push(stepName);
  current = null;
}

function log(msg) { console.log(`\n▸ ${msg}`); }
function ok(msg) { console.log(`  ✅ ${msg}`); }
function warn(msg) { console.warn(`  ⚠️  ${msg}`); warnings.push(msg); }

function dumpHandoff(success) {
  const remaining = STEPS.filter((s) => !completed.includes(s) && s !== current);
  console.log("\n────────────────────────────────────────────────────────");
  console.log("setup-auth-users handoff state");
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
        `  - Email status: emailOk=${state.emailOk} provider=${state.emailProvider}\n` +
        "  - Each step in this script maps 1:1 to a section of _setup-auth-users SKILL.md.\n",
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
    cwd, stdio: opts.capture ? "pipe" : "inherit", shell: true, encoding: "utf8", env: pnpmEnv(cmdStr, cwd),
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
    fail(`No package.json at ${WEB_DIR}. Pass --web-dir <path> if needed.`);
  }
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  if (!deps.next) fail(`${WEB_DIR} doesn't depend on Next.js.`);
  if (!deps["@trpc/server"]) fail(`${WEB_DIR} doesn't depend on @trpc/server.`);
  if (!deps["drizzle-orm"]) {
    fail(`${WEB_DIR} doesn't depend on drizzle-orm. Run /add-db before /add-auth in users mode.`);
  }

  // Refuse if any auth.ts exists (fresh install only).
  const authPath = join(WEB_DIR, "src/server/auth.ts");
  if (existsSync(authPath)) {
    fail(
      `${authPath} already exists. setup-auth-users only handles fresh installs. ` +
        "If you want to ADD users on top of an existing admin setup, Claude must edit " +
        "the existing auth.ts contextually - see add-auth SKILL Step 0.",
    );
  }

  // Block if dependent target files already exist (would clobber user data)
  const collisions = [
    "src/lib/password.ts",
    "src/server/api/routers/auth.ts",
    "src/app/api/auth/[...nextauth]/route.ts",
    // The pages, wherever one already answers their address: at the root of src/app, under
    // [locale], in a route group.
    ...takenRoutes(WEB_DIR, ["/signin", "/signup", "/dashboard", "/account"]).map((t) => t.file),
  ];
  for (const rel of collisions) {
    if (existsSync(join(WEB_DIR, rel))) {
      fail(
        `${rel} already exists. setup-auth-users only handles fresh installs. ` +
          "Delete this file manually if you really mean to regenerate it, then re-run.",
      );
    }
  }

  // Schema must exist with createTable already defined (T3 baseline).
  const schemaPath = join(WEB_DIR, "src/server/db/schema.ts");
  if (!existsSync(schemaPath)) {
    fail(`${schemaPath} not found - T3 db scaffold missing. Run /add-db first.`);
  }
  const schemaContent = readFileSync(schemaPath, "utf8");
  if (!/createTable\s*=\s*pgTableCreator/.test(schemaContent)) {
    fail(
      `createTable (pgTableCreator) not found in ${schemaPath}. T3 may have changed ` +
        "its db scaffold. The schema-additions template assumes createTable is in scope.",
    );
  }

  // rate-limit.ts is created by setup-security in bootstrap.
  if (!existsSync(join(WEB_DIR, "src/lib/rate-limit.ts"))) {
    warn(
      "src/lib/rate-limit.ts not found - bootstrap usually creates it via setup-security.mjs. " +
        "authorize() in the auth.ts template imports `checkRateLimit` from ~/lib/rate-limit, so the build " +
        "will fail until you create that utility.",
    );
  }

  // pnpm available?
  if (capture("pnpm --version", WEB_DIR).status !== 0) fail("pnpm CLI is missing.");

  ok(`Web dir OK: ${WEB_DIR}`);
}

// ─── Step 2: detect email config ──────────────────────────────────────
async function detectEmail() {
  log("Detecting email configuration (for forgot-password flow)");

  const checkDeps = join(__dirname, "check-deps.mjs");
  // A missing script of the plugin is a damaged installation, never a reduced mode: this used to
  // warn and go on without the forgot-password flow (beta 3.5.0, an antivirus had deleted it).
  { const damaged = missingScript(checkDeps); if (damaged) fail(damaged); }

  const res = capture(`node "${checkDeps}" email`, WEB_DIR);
  { const damaged = damagedFromOutput(`${res.stderr ?? ""}${res.stdout ?? ""}`); if (damaged) fail(damaged); }
  if (res.status !== 0) {
    warn(`check-deps email failed (exit ${res.status}). Forgot-password flow disabled.`);
    return;
  }

  try {
    const data = JSON.parse(res.stdout);
    // The reset router imports the sending code (src/server/mail.ts): a key alone is not enough.
    // In an organisation the project's key arrives with the project, before /add-email writes the code,
    // and the build broke on the missing module (C15, lot 8, step 6d).
    state.emailOk = !!data.email?.ok && data.email?.wired === true;
    state.emailProvider = data.email?.provider ?? "none";
    // Two more pages come with the sender: a page already there stops the run here, before
    // anything is installed or written.
    const taken = state.emailOk ? takenRoutes(WEB_DIR, ["/forgot-password", "/reset-password"]) : [];
    if (taken.length) {
      state.taken = taken.map((t) => t.file).join(", ");
    } else if (state.emailOk) {
      ok(`Email configured (${state.emailProvider}) - forgot-password flow enabled`);
    } else if (data.email?.ok) {
      ok("Email key present but the sending code is not in place yet - forgot-password flow disabled (run /add-email, then add it with /add-auth)");
    } else {
      ok("Email not configured - forgot-password flow disabled (run /add-email to enable)");
    }
  } catch (e) {
    warn(`Could not parse check-deps output: ${e.message}. Forgot-password flow disabled.`);
  }
  if (state.taken) {
    fail(
      `${state.taken} already exists. setup-auth-users only handles fresh installs. ` +
        "Nothing was installed nor written. Delete this file manually if you really mean to regenerate it, then re-run.",
    );
  }
}

// ─── Step 3: install NextAuth + Drizzle adapter ───────────────────────
async function installDeps() {
  log("Installing next-auth@beta + @auth/drizzle-adapter");
  run("pnpm add next-auth@beta @auth/drizzle-adapter", WEB_DIR);
  ok("Deps installed");
}

// ─── Step 4: generate AUTH_SECRET ─────────────────────────────────────
async function generateAuthSecret() {
  log("Generating AUTH_SECRET (32 bytes base64url)");
  state.authSecret = randomBytes(32).toString("base64url");
  ok("AUTH_SECRET generated");
}

// ─── Step 5: patch schema.ts (imports + append tables) ────────────────
async function patchSchema() {
  log("Patching src/server/db/schema.ts (add imports + append NextAuth tables)");
  const schemaPath = join(WEB_DIR, "src/server/db/schema.ts");
  let schema = readFileSync(schemaPath, "utf8");

  // 1. Ensure imports are present.
  // T3 baseline (latest 7.x) imports: index, integer, pgTableCreator, primaryKey, text.
  // Our schema-additions also uses `timestamp` (drizzle-orm/pg-core) and `sql` (drizzle-orm).
  schema = ensureImport(schema, "drizzle-orm/pg-core", [
    "text",
    "integer",
    "primaryKey",
    "index",
    "timestamp",
  ]);
  schema = ensureImport(schema, "drizzle-orm", ["sql"]);
  schema = ensureImport(
    schema,
    "next-auth/adapters",
    ["AdapterAccount"],
    /* typeOnly */ true,
  );

  // 2. Idempotency: skip if `users` table already declared
  if (/export const users\s*=\s*createTable\("user"/.test(schema)) {
    warn("`users` table already declared in schema.ts - skipping schema patch.");
    writeFileSync(schemaPath, schema);
    return;
  }

  // 3. Append NextAuth tables (template body, no imports)
  const authTables = render("auth/users/schema-additions.ts", {});
  schema = schema.trimEnd() + "\n\n" + authTables;

  // 4. Conditionally append password_reset_tokens
  if (state.emailOk) {
    const resetTokens = render("auth/users/schema-additions-reset-tokens.ts", {});
    schema = schema.trimEnd() + "\n\n" + resetTokens;
  }

  writeFileSync(schemaPath, schema + "\n");
  ok(
    state.emailOk
      ? "Schema patched: imports + 4 NextAuth tables + password_reset_tokens"
      : "Schema patched: imports + 4 NextAuth tables (no reset tokens - email not configured)",
  );
}

/**
 * Ensure a named import is present in the file. If a `from "<module>"` import
 * already exists, augment it to include the missing names. Otherwise prepend
 * a new import statement after the last existing import.
 */
function ensureImport(content, module, names, typeOnly = false) {
  const reExisting = new RegExp(
    `import\\s+${typeOnly ? "type\\s+" : ""}\\{([^}]*)\\}\\s+from\\s+["']${escapeRe(module)}["'];?`,
  );
  const match = content.match(reExisting);
  if (match) {
    const existing = match[1].split(",").map((s) => s.trim()).filter(Boolean);
    const existingSet = new Set(existing);
    const toAdd = names.filter((n) => !existingSet.has(n));
    if (toAdd.length === 0) return content; // already complete
    const merged = [...existing, ...toAdd].sort();
    const newImport = `import ${typeOnly ? "type " : ""}{ ${merged.join(", ")} } from "${module}";`;
    return content.replace(reExisting, newImport);
  }
  // No existing import for this module → prepend after the last import line
  const newImport = `import ${typeOnly ? "type " : ""}{ ${names.join(", ")} } from "${module}";`;
  const lastImport = content.match(/^((?:import[^;]+;[\r\n]+)+)/);
  if (lastImport) {
    return content.replace(lastImport[0], lastImport[0] + newImport + "\n");
  }
  return newImport + "\n" + content;
}

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

// ─── Step 6: drizzle-kit push ─────────────────────────────────────────
async function pushSchema() {
  log("Pushing schema with drizzle-kit");
  const env = { ...process.env };
  // The users table may already hold accounts: say what the push would
  // destroy before letting --force through (scripts/db/schema-drift.mjs).
  const drift = await checkBeforeForcePush({ dir: WEB_DIR, env });
  if (drift.status !== "safe") console.log(drift.text);
  if (drift.block) {
    fail(
      "Schema patched on disk but NOT pushed: the live database holds data that schema.ts does not declare " +
        "(listed above), and the push would delete it. Show the list to the user, declare those tables/columns " +
        "in schema.ts or get an explicit go to drop them, then retry: `cd " + WEB_DIR + " && npx drizzle-kit push`",
    );
  }
  // drizzle-kit reads DATABASE_URL from the project's .env via the validator.
  const probe = spawnSync("npx drizzle-kit push --help", {
    cwd: WEB_DIR, stdio: "pipe", shell: true, encoding: "utf8", env,
  });
  const supportsForce = drift.allowForce && probe.stdout?.includes("--force");
  const cmd = supportsForce ? "npx drizzle-kit push --force" : "npx drizzle-kit push";
  const res = spawnSync(cmd, { cwd: WEB_DIR, stdio: "inherit", shell: true, env });
  if (res.status !== 0) {
    fail(
      `drizzle-kit push failed (exit ${res.status}). Schema patched on disk but not applied to DB. ` +
        "Retry manually: `cd " + WEB_DIR + " && npx drizzle-kit push`",
    );
  }
  ok("Schema pushed to DB");
}

// ─── Step 7: write src/lib/password.ts ────────────────────────────────
async function writePasswordTs() {
  log("Writing src/lib/password.ts");
  const dest = join(WEB_DIR, "src/lib/password.ts");
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, render("auth/users/password.ts", {}));
  ok("password.ts written");
}

// ─── Step 8: write src/server/auth.ts ─────────────────────────────────
async function writeAuthTs() {
  log("Writing src/server/auth.ts");
  const dest = join(WEB_DIR, "src/server/auth.ts");
  writeFileSync(dest, render("auth/users/auth.ts", {}));
  ok("auth.ts written (mode: users)");
}

// ─── Step 8b: ensure rate-limit infrastructure (rate-limit.ts + rateLimitedProcedure) ───
//
// Bootstrap's setup-security.mjs creates these. If we're running standalone
// (without bootstrap), they may be missing. The auth-router templates use
// rateLimitedProcedure for signup/forgot/reset routes, so we ensure both pieces
// exist before writing the router. Idempotent - no-op if already present.
async function ensureRateLimitInfra() {
  log("Ensuring rate-limit infrastructure (rate-limit.ts + rateLimitedProcedure)");

  const rateLimitPath = join(WEB_DIR, "src/lib/rate-limit.ts");
  if (!existsSync(rateLimitPath)) {
    mkdirSync(dirname(rateLimitPath), { recursive: true });
    writeFileSync(
      rateLimitPath,
      `// In-memory rate limiter, on purpose. Every running copy of the server keeps
// its own count and a restart resets it: under a real attack, a limit of 5 can
// let a few more attempts through. At this site's scale that still makes
// guessing a password or a code impractical, with no service, key or account
// to add. The security audit reports it as a known limit, not as a flaw. If a
// real attack ever shows up, its "Shared counter" moves the count into this
// project's own database: no new service.
const WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_ATTEMPTS = 5;

const attempts = new Map<string, { count: number; firstAttempt: number }>();

// Auto-cleanup expired entries every 5 minutes
const cleanup = setInterval(() => {
  const now = Date.now();
  for (const [key, value] of attempts) {
    if (now - value.firstAttempt > WINDOW_MS) attempts.delete(key);
  }
}, 5 * 60 * 1000);
cleanup.unref(); // Don't prevent serverless process from exiting

export function checkRateLimit(ip: string): { allowed: boolean; retryAfterMs?: number } {
  const now = Date.now();
  const entry = attempts.get(ip);

  if (!entry || now - entry.firstAttempt > WINDOW_MS) {
    attempts.set(ip, { count: 1, firstAttempt: now });
    return { allowed: true };
  }

  if (entry.count >= MAX_ATTEMPTS) {
    const retryAfterMs = WINDOW_MS - (now - entry.firstAttempt);
    return { allowed: false, retryAfterMs };
  }

  entry.count++;
  return { allowed: true };
}
`,
    );
    ok("Created src/lib/rate-limit.ts");
  } else {
    ok("rate-limit.ts already present");
  }
  // The visitor's address, read where the project's host gives it (scripts/_client-ip.mjs):
  // authorize() and the rate-limited procedure read it in src/lib/client-ip.ts.
  ok(`src/lib/client-ip.ts: ${ensureClientIp(WEB_DIR, { clientAddress: await hostClientAddress(WEB_DIR) })}`);
  // An account found by its address, however it is typed: the sign-in and the router import it.
  ok(`src/server/account-email.ts: ${ensureAccountEmail(WEB_DIR)}`);

  // Patch trpc.ts - add rateLimitedProcedure if missing.
  const trpcPath = join(WEB_DIR, "src/server/api/trpc.ts");
  if (!existsSync(trpcPath)) fail(`${trpcPath} not found.`);
  let trpc = readFileSync(trpcPath, "utf8");

  if (trpc.includes("rateLimitedProcedure")) {
    ok("rateLimitedProcedure already in trpc.ts");
    return;
  }

  // Ensure TRPCError import (T3 may not have it imported)
  if (!/import\s+\{[^}]*\bTRPCError\b[^}]*\}\s+from\s+["']@trpc\/server["']/.test(trpc)) {
    const trpcServerImport = trpc.match(/import\s+\{([^}]*)\}\s+from\s+["']@trpc\/server["'];?/);
    if (trpcServerImport) {
      const names = trpcServerImport[1].split(",").map((s) => s.trim()).filter(Boolean);
      if (!names.includes("TRPCError")) names.push("TRPCError");
      trpc = trpc.replace(
        trpcServerImport[0],
        `import { ${names.sort().join(", ")} } from "@trpc/server";`,
      );
    } else {
      // Prepend
      trpc = `import { TRPCError } from "@trpc/server";\n${trpc}`;
    }
  }

  // Ensure checkRateLimit import, and the visitor's address beside it (each when it is missing)
  for (const [from, insertion] of [
    [`from "~/lib/rate-limit"`, `import { checkRateLimit } from "~/lib/rate-limit";\n`],
    [`from "~/lib/client-ip"`, `import { addressKey } from "~/lib/client-ip";\n`],
  ]) {
    if (trpc.includes(from)) continue;
    const lastImport = trpc.match(/^((?:import[^;]+;[\r\n]+)+)/);
    trpc = lastImport ? trpc.replace(lastImport[0], lastImport[0] + insertion) : insertion + trpc;
  }

  // Append rateLimitedProcedure at end of file
  const block = `
export const rateLimitedProcedure = publicProcedure.use(async ({ ctx, next }) => {
  // One count per visitor address, read where this project's host gives it (~/lib/client-ip):
  // never the first value of a header the visitor can write.
  const { allowed, retryAfterMs } = checkRateLimit(addressKey(ctx.headers));
  if (!allowed) {
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: \`Trop de tentatives. Réessaie dans \${Math.ceil((retryAfterMs ?? 0) / 1000 / 60)} minutes.\`,
    });
  }
  return next();
});
`;
  trpc = trpc.trimEnd() + "\n" + block;
  writeFileSync(trpcPath, trpc);
  ok("Added rateLimitedProcedure to trpc.ts");
}

// ─── Step 8c: ensure protectedProcedure exists in trpc.ts ─────────────
//
// T3 only generates protectedProcedure when the user opts into NextAuth at
// scaffold time. We bypass --nextAuth at bootstrap (NextAuth is added later by
// /add-auth), so we have to inject protectedProcedure ourselves now.
async function addProtectedProcedure() {
  log("Adding protectedProcedure to trpc.ts");

  const trpcPath = join(WEB_DIR, "src/server/api/trpc.ts");
  let trpc = readFileSync(trpcPath, "utf8");

  if (trpc.includes("protectedProcedure")) {
    ok("protectedProcedure already in trpc.ts");
    return;
  }

  // Ensure auth import
  if (!/import\s+\{[^}]*\bauth\b[^}]*\}\s+from\s+["']~\/server\/auth["']/.test(trpc)) {
    const lastImport = trpc.match(/^((?:import[^;]+;[\r\n]+)+)/);
    const insertion = `import { auth } from "~/server/auth";\n`;
    trpc = lastImport ? trpc.replace(lastImport[0], lastImport[0] + insertion) : insertion + trpc;
  }

  // Ensure TRPCError import (might already be there from rateLimitedProcedure)
  if (!/import\s+\{[^}]*\bTRPCError\b[^}]*\}\s+from\s+["']@trpc\/server["']/.test(trpc)) {
    const trpcServerImport = trpc.match(/import\s+\{([^}]*)\}\s+from\s+["']@trpc\/server["'];?/);
    if (trpcServerImport) {
      const names = trpcServerImport[1].split(",").map((s) => s.trim()).filter(Boolean);
      if (!names.includes("TRPCError")) names.push("TRPCError");
      trpc = trpc.replace(
        trpcServerImport[0],
        `import { ${names.sort().join(", ")} } from "@trpc/server";`,
      );
    } else {
      trpc = `import { TRPCError } from "@trpc/server";\n${trpc}`;
    }
  }

  const block = `
export const protectedProcedure = publicProcedure.use(async ({ ctx, next }) => {
  const session = await auth();
  if (!session?.user) {
    throw new TRPCError({ code: "UNAUTHORIZED" });
  }
  return next({
    ctx: {
      ...ctx,
      session: { ...session, user: session.user },
    },
  });
});
`;
  trpc = trpc.trimEnd() + "\n" + block;
  writeFileSync(trpcPath, trpc);
  ok("Added protectedProcedure to trpc.ts");
}

// ─── Step 9: write tRPC auth router ───────────────────────────────────
async function writeAuthRouter() {
  log("Writing src/server/api/routers/auth.ts");
  const dest = join(WEB_DIR, "src/server/api/routers/auth.ts");
  mkdirSync(dirname(dest), { recursive: true });

  // With email, the reset router is the sender's: its module ships it (the facade, by role).
  const content = state.emailOk && state.emailProvider !== "none"
    ? (await templateFor(await openEmail({ provider: state.emailProvider, projectDir: WEB_DIR, credential: () => null }), "auth-reset-router")).content
    : render("auth/users/auth-router.ts", {});

  // The reset link reads the site's address (src/lib/site-url.ts): its own, else the production
  // address its host publishes, never localhost on a first deployment (C17, lot 8, step 6d).
  if (content.includes('from "~/lib/site-url"')) {
    const made = ensureSiteUrl(WEB_DIR, { deploymentEnv: await hostDeployment(WEB_DIR) });
    if (made === "created") ok("src/lib/site-url.ts written (the site's address, read by the reset link)");
  }
  writeFileSync(dest, content);
  ok(
    `auth router written (${state.emailOk ? `with reset, ${state.emailProvider}` : "no reset"})`,
  );
}

// ─── Step 10: register authRouter in root.ts ──────────────────────────
async function registerAuthRouter() {
  log("Registering authRouter in src/server/api/root.ts");
  const rootPath = join(WEB_DIR, "src/server/api/root.ts");
  if (!existsSync(rootPath)) {
    fail(`${rootPath} not found - register authRouter manually.`);
  }
  let root = readFileSync(rootPath, "utf8");

  if (root.includes("authRouter")) {
    ok("authRouter already registered (no-op)");
    return;
  }

  const importLine = `import { authRouter } from "~/server/api/routers/auth";\n`;
  const lastImport = root.match(/^((?:import[^;]+;[\r\n]+)+)/);
  if (lastImport) {
    root = root.replace(lastImport[0], lastImport[0] + importLine);
  } else {
    root = importLine + root;
  }

  const replaced = root.replace(
    /createTRPCRouter\(\s*\{/,
    `createTRPCRouter({\n  auth: authRouter,`,
  );
  if (replaced === root) {
    fail(
      "Could not find createTRPCRouter({...}) in root.ts. Register authRouter manually: " +
        "add `auth: authRouter,` inside the router object.",
    );
  }
  writeFileSync(rootPath, replaced);
  ok("authRouter registered");
}

// ─── Step 11: write API route ─────────────────────────────────────────
async function writeApiRoute() {
  log("Writing src/app/api/auth/[...nextauth]/route.ts");
  const dest = join(WEB_DIR, "src/app/api/auth/[...nextauth]/route.ts");
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, render("auth/users/route.ts", {}));
  ok("NextAuth API route written");
}

// ─── Step 12: write 4 (or 6) auth pages ───────────────────────────────
async function writeAuthPages() {
  log("Writing auth pages");

  // Detect i18n state once. If true, we use the i18n.tsx templates AND merge
  // each feature's messages into messages/<locale>.json afterwards.
  const i18nActive = isI18nSetUp(WEB_DIR);
  const variant = i18nActive ? "i18n" : "plain";

  // signin: the "Forgot password?" link in the form footer is conditional on
  // whether email is configured. The plain and i18n templates expect different
  // substituted values for the {{FORGOT_PASSWORD_LINK}} placeholder.
  const forgotLink = state.emailOk
    ? i18nActive
      ? '<Link href="/forgot-password" className="text-muted-foreground hover:text-foreground hover:underline">{t("forgotPasswordLink")}</Link>'
      : '<Link href="/forgot-password" className="text-muted-foreground hover:text-foreground hover:underline">Mot de passe oublié ?</Link>'
    : "<span></span>";

  // Feature manifest: each entry maps a feature folder to its destination path.
  // The variant (plain or i18n) is the same for all features in a single run.
  // On a multilingual site every page lives under src/app/[locale]/: at the root it answers 404.
  const base = pagesBase(WEB_DIR);
  const features = [
    { id: "auth-signin", route: "/signin", vars: { FORGOT_PASSWORD_LINK: forgotLink } },
    { id: "auth-signup", route: "/signup", vars: {} },
    { id: "auth-dashboard", route: "/dashboard", vars: {} },
    { id: "auth-account", route: "/account", vars: {} },
  ];
  if (state.emailOk) {
    features.push({ id: "auth-forgot-password", route: "/forgot-password", vars: {} });
    features.push({ id: "auth-reset-password", route: "/reset-password", vars: {} });
  }

  for (const f of features) {
    writeFile(`${base}${f.route}/page.tsx`, render(`${f.id}/${variant}.tsx`, f.vars));
  }

  ok(`Pages written (${variant} variant): ${features.map((f) => f.route).join(", ")}`);
  ok(`Pages folder: ${base}`);

  // If i18n is active, merge each feature's messages into the project's
  // per-locale messages files. _i18n-merge-messages.mjs handles fallback to
  // English for locales we don't ship a translation for.
  if (i18nActive) {
    const mergeScript = join(__dirname, "_i18n-merge-messages.mjs");
    { const damaged = missingScript(mergeScript); if (damaged) fail(damaged); }
    {
      for (const f of features) {
        const res = spawnSync(
          "node",
          [mergeScript, "--web-dir", WEB_DIR, "--feature", f.id],
          { stdio: "pipe", encoding: "utf8" },
        );
        if (res.status !== 0) {
          warn(
            `i18n message merge failed for ${f.id}: ${(res.stderr || res.stdout || "").trim()}`,
          );
        }
      }
      ok(`i18n messages merged for ${features.length} feature(s)`);
    }
  }

  function writeFile(rel, content) {
    const dest = join(WEB_DIR, rel);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, content);
  }
}

// ─── Step 13: push env vars ───────────────────────────────────────────
async function pushEnvVars() {
  log("Pushing AUTH_SECRET");
  const helper = join(__dirname, "push-env-vars.mjs");
  { const damaged = missingScript(helper); if (damaged) fail(damaged); }

  // On the helper's standard input, never as arguments: an argument can be read in the process
  // list by anything running on the machine (3.3.4). The helper writes .env first, so a push that
  // failed can be run again from it without the values being typed or shown.
  const res = spawnSync("node", [helper, "--target=all", "--stdin"], {
    cwd: WEB_DIR,
    input: `AUTH_SECRET=${state.authSecret}\n`,
    stdio: ["pipe", "inherit", "inherit"],
    shell: false,
  });
  if (res.status !== 0) {
    fail(
      "push-env-vars.mjs failed. Code is in place but AUTH_SECRET didn't land. Push it again from .env, without showing it: " +
        "grep '^AUTH_SECRET=' .env | node " + helper + " --target=all --stdin",
    );
  }
  ok("AUTH_SECRET pushed");
}

// ─── MAIN ─────────────────────────────────────────────────────────────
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
  else warn(`setup-auth-users: AUTH_URL was not written (${s.status}${s.reason ? `: ${s.reason}` : ""}). ${s.next ?? ""}`);
}

await step("preflight", preflight);
await step("detectEmail", detectEmail);
await step("installDeps", installDeps);
await step("generateAuthSecret", generateAuthSecret);
await step("patchSchema", patchSchema);
await step("pushSchema", pushSchema);
await step("writePasswordTs", writePasswordTs);
await step("writeAuthTs", writeAuthTs);
await step("ensureRateLimitInfra", ensureRateLimitInfra);
await step("addProtectedProcedure", addProtectedProcedure);
await step("writeAuthRouter", writeAuthRouter);
await step("registerAuthRouter", registerAuthRouter);
await step("writeApiRoute", writeApiRoute);
await step("writeAuthPages", writeAuthPages);
await step("pushEnvVars", pushEnvVars);
await step("giveSiteAddress", giveSiteAddress);

dumpHandoff(true);

const pageList = state.emailOk
  ? "/signin, /signup, /dashboard, /account, /forgot-password, /reset-password"
  : "/signin, /signup, /dashboard, /account";

console.log(`
🎉 setup-auth-users complete.

   Mode:           users (real accounts in DB, signup/signin/account flows)
   Email reset:    ${state.emailOk ? `enabled (${state.emailProvider})` : "disabled (run /add-email then /add-auth re-config to enable)"}
   auth.ts:        src/server/auth.ts (with marker // hypervibe:auth-modes users)
   password.ts:    src/lib/password.ts
   tRPC router:    src/server/api/routers/auth.ts (registered as 'auth' in root.ts)
   API route:      src/app/api/auth/[...nextauth]/route.ts (NextAuth's handlers)
   Sign-in limit:  5 attempts per address in 15 minutes, in authorize() (src/server/auth.ts)
   Pages:          ${pageList}
   DB tables:      users, accounts, sessions, verificationTokens${state.emailOk ? ", password_reset_tokens" : ""}
   Env vars:       AUTH_SECRET

Next: Claude takes over for the CLAUDE.md update (via _update-claude-md), the user-menu
integration in layout.tsx (must be done contextually since the user's layout structure
varies), and the user-facing summary.
`);

console.log(
  JSON.stringify({
    success: true,
    authMode: "users",
    emailReset: state.emailOk,
    emailProvider: state.emailProvider,
    signInAddress: state.signInAddress?.status ?? null,
    envVars: ["AUTH_SECRET"],
  }),
);
