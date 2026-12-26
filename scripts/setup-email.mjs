#!/usr/bin/env node
// setup-email.mjs - Deterministic core for /add-email, whichever sender the project uses.
//
// Every sender goes through the same flow (install its package, write mail.ts, write the contact
// tRPC router, register it in root.ts, push its sender's variables). What differs is its module's:
// its packages and its code (meta.templates), its variables and whether it keeps a test address
// (meta.env). The script names no sender (lot 8, step 8b).
//
// MONOREPO is NOT supported in this v1 - Claude is expected to handle that case
// manually following the SKILL.md.
//
// Usage:
//   node setup-email.mjs --provider <p> --name <project-name> [--web-dir .] [--no-contact-router]
//   node setup-email.mjs --provider <p> --name <project-name> [--web-dir .] --contact-router-only
//   A sender without a test address, when the project has no sender yet, also takes
//   --sender <verified-email> [--sender-name <name>].
//
// Args:
//   --provider <p>                required: a sender the harness ships (email.mjs providers)
//   --name <project-name>         required (the sender's name by default, where it keeps one)
//   --web-dir <path>              default: cwd
//   --sender <email>              required for a sender without a test address, when the project
//                                 has none yet
//   --sender-name <name>          optional, default = project-name
//   --no-contact-router           the sending is not for a contact form: its router is not written
//   --contact-router-only         the contact form's router alone, for a project whose sending is set
//                                 up already (the contact page asks it): nothing installed nor pushed
//
// The contact form's router is written only where the project's tRPC has its rate-limited procedure
// (the router uses it, and would break the build without it): contactRouterPlan of the email
// contract decides, once (the corrective 3.4.13). With it come the two files of the form's
// anti-robot check (src/server/human-check.ts, src/components/human-check.tsx), the router and the
// page importing them: the check of the zone's account when the stack uses it, the neutral pair
// otherwise (scripts/dns/human-check.mjs install, 13/11/2026). A file the person changed is kept.
//
// No key is read nor written here (decision D1, lot 8 step 5c): the project never receives the
// sender ACCOUNT's key, which opens the whole account and would cut every project when revoked.
// The project's own key is made right after, by the email facade (`email.mjs project-key`), or by a
// person for a sender that cannot limit a key (/add-email, Step 3b); in a collaborator's harness,
// by the administrator, and it comes with the project. The last line says which.
//
// Prerequisites assumed by the script:
//   - The project has a working T3 scaffold (Next.js + tRPC + setup-security from /bootstrap,
//     because the contact router uses rateLimitedProcedure).
//
// stdout layout:
//   - Live logs: ▸ <step>, ✅ <result>, ⚠️ <warning>
//   - Handoff banner at the end (success OR failure)
//   - Last line on success: a single JSON object Claude can parse:
//       {"success": true, "provider": "<p>", "envVars": [...keys pushed...],
//        "projectKey": "by-facade" | "by-person" | "from-administrator",  (what the project's own key needs next)
//        "contactRouter": "written" | "skipped:asked" | "skipped:no-rate-limit" | "skipped:no-trpc"}
//     With --contact-router-only: {"success": true, "provider": "<p>", "contactRouter": "written"}
//
// Exit codes:
//   0 = success
//   1 = preflight failed (bad args, missing env, in monorepo)
//   2 = a step failed mid-pipeline; partial state on disk; handoff banner explains

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { missingScript } from "./plugin-check.mjs";
import { envValue } from "./env-value.mjs";
import { contactRouterPlan, senderPlan } from "./email/contract.mjs";
import { openEmail, templateFor } from "./email/email.mjs";
import { ensureClientIp, hostClientAddress } from "./_client-ip.mjs";
import { MAKES_PROJECT_KEYS } from "./email/credentials.mjs";
import { install as installHumanCheck } from "./dns/human-check.mjs";

import { ensureToolsInPath } from "./_ensure-tools-path.mjs";
import { pnpmEnv } from "./_pnpm-store.mjs";

// Prepend common CLI install dirs to process.env.PATH so subprocess invocations
// (pnpm, the forge's tool, the host's tool, git, node) find their binaries even if Claude Code
// inherited a stale PATH (typical when tools were just installed via /start-hypervibe-code).
ensureToolsInPath();

const __dirname = dirname(fileURLToPath(import.meta.url));

// ─── args ─────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
let provider = "";
let name = "";
let webDir = ".";
let senderAddress = "";
let senderName = "";
let noContactRouter = false;
let contactRouterOnly = false;

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--provider" && args[i + 1]) provider = args[++i];
  else if (a === "--name" && args[i + 1]) name = args[++i];
  else if (a === "--web-dir" && args[i + 1]) webDir = args[++i];
  else if (a === "--sender" && args[i + 1]) senderAddress = args[++i];
  else if (a === "--sender-name" && args[i + 1]) senderName = args[++i];
  else if (a === "--no-contact-router") noContactRouter = true;
  else if (a === "--contact-router-only") contactRouterOnly = true;
  else fail(`Unknown arg: ${a}`);
}
if (noContactRouter && contactRouterOnly) fail("--no-contact-router and --contact-router-only cannot go together.");

if (!provider || !/^[a-z0-9][a-z0-9-]*$/.test(provider)) {
  fail("Usage: --provider <p> is required: a sender the harness ships (email.mjs providers)");
}
if (!name) fail("--name <project-name> is required");
if (!/^[a-z0-9][a-z0-9-]{0,48}[a-z0-9]$/.test(name)) {
  fail(`--name must be kebab-case (lowercase a-z, 0-9, -), 2-50 chars. Got: ${name}`);
}
const WEB_DIR = resolve(process.cwd(), webDir);

/** The sender's variables, and whether it keeps a test address, read in its module (meta.env)
 *  before the first step: the script names no sender (lot 8, step 8b). */
let SENDER = null;
let SENDER_ENV = null;
let senderInPlace = {};

// The sender the project already has (set by an earlier setup, by the domain's own sub-skill, or
// by the organisation's administrator) is kept: a sender is pushed only where none is set
// (Hypervibe 3.4.11: a verified sender was replaced by a provider's test address, which only
// delivers to the account's owner, or by the one typed here).
async function readSender() {
  let opened;
  try {
    opened = await senderModule();
  } catch (e) {
    fail(`--provider ${provider}: ${e?.message ?? e}`);
  }
  SENDER = opened.module.meta;
  SENDER_ENV = { sender: SENDER.env.sender, ...(SENDER.env.senderName ? { senderName: SENDER.env.senderName } : {}) };
  senderInPlace = Object.fromEntries(Object.values(SENDER_ENV).map((n) => [n, envValue(WEB_DIR, n)]));
  // A sender without a test address needs the person's address, unless the project holds one (or
  // only the contact form's router is asked for: it sends through what the project already has).
  if (!SENDER.env.testSender && !senderInPlace[SENDER_ENV.sender] && !contactRouterOnly) {
    if (!senderAddress) fail("--sender <email> is required for this sender when the project has no sender yet");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(senderAddress)) fail(`--sender must be a valid email. Got: ${senderAddress}`);
  }
  if (SENDER_ENV.senderName && !senderName) senderName = name;
}

/** The sender variables to push: those the project lacks. The others are kept, and said. A
 *  provider's test sender works at once, but only towards the account's owner. */
function senderPairs() {
  const sender = SENDER.env.testSender ? { address: SENDER.env.testSender } : { address: senderAddress, name: senderName };
  return senderPlan({ sender, inPlace: senderInPlace }, { env: SENDER_ENV });
}

// Whether the contact form's router is written: decided once, from the flags and the project's tRPC.
const TRPC_PATH = join(WEB_DIR, "src/server/api/trpc.ts");
const ROUTER = contactRouterPlan({
  skip: noContactRouter,
  only: contactRouterOnly,
  trpc: existsSync(TRPC_PATH) ? readFileSync(TRPC_PATH, "utf8") : null,
});

// ─── helpers ──────────────────────────────────────────────────────────
const STEPS = contactRouterOnly
  ? ["preflight", "writeContactRouter", "registerRouter"]
  : ["preflight", "installSdk", "writeMailTs", ...(ROUTER.write ? ["writeContactRouter", "registerRouter"] : []), "pushEnvVars"];
const completed = [];
const warnings = [];
let current = null;
const state = {
  provider,
  envVarsPushed: [],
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
  console.log(`setup-email handoff state (provider: ${provider})`);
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
        "  - Each step in this script maps 1:1 to a section of add-email SKILL.md.\n",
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
  if (!deps.next) fail(`${WEB_DIR} doesn't depend on Next.js - add-email requires a Next.js project.`);
  if (!deps["@trpc/server"]) {
    fail(`${WEB_DIR} doesn't depend on @trpc/server - the contact router requires tRPC.`);
  }

  // The contact router uses rateLimitedProcedure (created by setup-security.mjs in /bootstrap):
  // without it, the router is not written (it would break the build), and that is said.
  if (!ROUTER.write) {
    if (contactRouterOnly) {
      fail(
        ROUTER.reason === "no-trpc"
          ? `${TRPC_PATH} not found - T3 may have moved its tRPC config: the contact router cannot be wired.`
          : "rateLimitedProcedure not found in src/server/api/trpc.ts: the contact router needs it for its " +
              "rate limiting. Run the security setup of /bootstrap first, then ask again.",
      );
    }
    if (ROUTER.reason === "no-rate-limit") {
      warn(
        "rateLimitedProcedure not found in src/server/api/trpc.ts: the contact router (which needs it) " +
          "was NOT written, so the build stays green. Everything else is set up. For a contact form " +
          "later: the security setup of /bootstrap, then /add-email's contact page.",
      );
    } else if (ROUTER.reason === "no-trpc") {
      warn(`${TRPC_PATH} not found - T3 may have moved its tRPC config: the contact router was not written.`);
    }
  }

  // Block accidental overwrites: refuse if mail.ts or contact router already exists.
  // Re-config flow is handled by Claude in SKILL Step 0 - by the time we're here, this
  // should be a fresh install. The contact router alone needs the mail layer it calls.
  const mailPath = join(WEB_DIR, "src/server/mail.ts");
  if (contactRouterOnly) {
    if (!existsSync(mailPath)) fail(`${mailPath} not found: the contact router sends through it. Run /add-email first.`);
  } else if (existsSync(mailPath)) {
    fail(
      `${mailPath} already exists. If you meant to re-configure email, use the /add-email ` +
        "re-configuration menu (Step 0 of the SKILL). To force a fresh install, delete the " +
        "file manually first.",
    );
  }
  const contactRouterPath = join(WEB_DIR, "src/server/api/routers/contact.ts");
  if (ROUTER.write && existsSync(contactRouterPath)) {
    if (contactRouterOnly) {
      ok("The contact router is already there (no-op)");
    } else {
      fail(
        `${contactRouterPath} already exists. If you meant to re-configure email, use the ` +
          "/add-email re-configuration menu. To force a fresh install, delete the file manually first.",
      );
    }
  }

  // pnpm available? (The contact router alone installs nothing.)
  if (!contactRouterOnly) {
    const pnpm = capture("pnpm --version", WEB_DIR);
    if (pnpm.status !== 0) fail("pnpm CLI is missing or broken.");
  }

  ok(`Web dir OK: ${WEB_DIR}`);
}

// ─── Step 3: install SDK ──────────────────────────────────────────────
/** The sender's module, opened for what it ships (its code, its packages): no key is read. */
async function senderModule() {
  return openEmail({ provider, projectDir: WEB_DIR, credential: () => null });
}

async function installSdk() {
  // The packages at the major version the module's code is written for (meta.templates).
  const { packages } = await templateFor(await senderModule(), "mail");
  // A mail layer that needs no package (fetch alone, decision D2 of 22/11/2026): nothing to install,
  // and never an empty `pnpm add`.
  if (!packages?.length) {
    ok("no package to install: the mail layer sends with fetch");
    return;
  }
  log(`Installing ${packages.join(" ")}`);
  run(`pnpm add ${packages.join(" ")}`, WEB_DIR);
  ok(`${packages.join(" ")} installed`);
}

// ─── Step 4: write src/server/mail.ts ─────────────────────────────────
async function writeMailTs() {
  log("Writing src/server/mail.ts");
  // The sender's mail layer, shipped by its module (no vars to substitute).
  const t = await templateFor(await senderModule(), "mail");
  const dest = join(WEB_DIR, t.path);
  writeFileSync(dest, t.content);
  ok(`${dest} written`);
  await writeHumanCheck();
}

/** The two files the router and the page import: the anti-robot check of the stack, or none. */
async function writeHumanCheck() {
  // A site in apps/web: the project's manifest (its stack) is two folders up, which install reads.
  const r = await installHumanCheck({ webDir: WEB_DIR });
  for (const f of r.files) {
    if (f.state === "kept") warn(`${f.path} kept as it is (changed by hand): check that it still exports verifyHuman / HumanCheck`);
    else ok(`${f.path} ${f.state === "same" ? "already in place" : f.state}`);
  }
  ok(r.offered ? `Anti-robot check: ${r.displayName}, active once its keys are set` : `No anti-robot check on this stack: ${r.reason}`);
}

// ─── Step 5: write contact tRPC router ────────────────────────────────
async function writeContactRouter() {
  log("Writing src/server/api/routers/contact.ts");
  // The sender's contact router, shipped by its module (no vars).
  const t = await templateFor(await senderModule(), "contact-router");
  const dest = join(WEB_DIR, t.path);
  if (contactRouterOnly && existsSync(dest)) {
    ok(`${dest} kept as it is`);
    await writeHumanCheck();
    return;
  }
  writeFileSync(dest, t.content);
  // The router counts by the visitor's address, read where the project's host gives it.
  const address = t.content.includes('from "~/lib/client-ip"') ? ensureClientIp(WEB_DIR, { clientAddress: await hostClientAddress(WEB_DIR) }) : null;
  ok(`${dest} written${address ? `; src/lib/client-ip.ts: ${address}` : ""}`);
}

// ─── Step 6: register contactRouter in root.ts ────────────────────────
async function registerRouter() {
  log("Registering contactRouter in src/server/api/root.ts");
  const rootPath = join(WEB_DIR, "src/server/api/root.ts");
  if (!existsSync(rootPath)) {
    fail(`${rootPath} not found - T3 may have moved the appRouter. Register contactRouter manually.`);
  }
  let root = readFileSync(rootPath, "utf8");

  if (root.includes("contactRouter")) {
    ok("contactRouter already registered (no-op)");
    return;
  }

  const importLine = `import { contactRouter } from "~/server/api/routers/contact";\n`;
  const lastImport = root.match(/^((?:import[^;]+;[\r\n]+)+)/);
  if (lastImport) {
    root = root.replace(lastImport[0], lastImport[0] + importLine);
  } else {
    root = importLine + root;
  }

  // Inject `contact: contactRouter,` inside createTRPCRouter({ ... }).
  // We insert right after the opening brace, on a new line, with consistent indentation.
  const replaced = root.replace(
    /createTRPCRouter\(\s*\{/,
    `createTRPCRouter({\n  contact: contactRouter,`,
  );
  if (replaced === root) {
    fail(
      "Could not find createTRPCRouter({ ... }) in root.ts. " +
        "Register contactRouter manually: add `contact: contactRouter,` inside the router object.",
    );
  }
  writeFileSync(rootPath, replaced);
  ok("contactRouter registered");
}

// ─── Step 7: push env vars ────────────────────────────────────────────
async function pushEnvVars() {
  log("Pushing env vars to .env and the site's host");
  const helper = join(__dirname, "push-env-vars.mjs");
  { const damaged = missingScript(helper); if (damaged) fail(damaged); }

  const { kept, pushed } = senderPairs();
  // The sender's variables only: the project's own key is made after this script (D1).
  const kvs = pushed;
  state.envVarsPushed = kvs.map((kv) => kv.slice(0, kv.indexOf("=")));
  state.senderKept = kept;
  if (kept.length) ok(`Sender already set for the project, kept: ${kept.join(", ")}`);
  if (!kvs.length) {
    ok("Nothing to push: the project already holds its sender's variables");
    return;
  }

  // On the helper's standard input, never as arguments: an argument can be read in the process
  // list by anything running on the machine (3.3.4). The helper writes .env first, so a push that
  // failed can be run again from it without the values being typed or shown.
  const res = spawnSync("node", [helper, "--stdin"], {
    cwd: WEB_DIR,
    input: kvs.join("\n") + "\n",
    stdio: ["pipe", "inherit", "inherit"],
    shell: false,
  });
  if (res.status !== 0) {
    fail(
      "push-env-vars.mjs failed. SDK is installed and code is in place, only the env vars didn't land. Push them again from .env, without showing them: " +
        `grep -E '^(${state.envVarsPushed.join("|")})=' .env | node ${helper} --stdin`,
    );
  }
  ok(`Env vars pushed: ${state.envVarsPushed.join(", ")}`);
}

// What the project's own key needs next (D1): made by the facade where the sender's keys can be
// limited to sending, else made by a person once the rule is relaxed for that sender; in a
// collaborator's harness, made by the administrator and delivered with the project.
async function projectKeyNeeds() {
  if (MAKES_PROJECT_KEYS === false) {
    state.keyMadeBy = "from-administrator";
    return;
  }
  const { module: mod } = await senderModule();
  state.keyMadeBy = mod.meta.projectKey?.byApi === true ? "by-facade" : "by-person";
}

// ─── MAIN ─────────────────────────────────────────────────────────────
await readSender();
await step("preflight", preflight);
if (contactRouterOnly) {
  await step("writeContactRouter", writeContactRouter);
  await step("registerRouter", registerRouter);
  dumpHandoff(true);
  console.log(`\n🎉 Contact router in place (${provider}): src/server/api/routers/contact.ts, registered as \`contact\` in root.ts.`);
  console.log(JSON.stringify({ success: true, provider, contactRouter: "written" }));
  process.exit(0);
}
await step("installSdk", installSdk);
await step("writeMailTs", writeMailTs);
if (ROUTER.write) {
  await step("writeContactRouter", writeContactRouter);
  await step("registerRouter", registerRouter);
}
await step("pushEnvVars", pushEnvVars);
await projectKeyNeeds();

dumpHandoff(true);

console.log(`
🎉 setup-email complete (${provider}).

   Provider:      ${provider}
   mail.ts:       src/server/mail.ts
   Contact route: ${ROUTER.write ? "src/server/api/routers/contact.ts (registered as `contact` in root.ts)" : `not written (${ROUTER.reason === "asked" ? "not asked for" : "the project's tRPC has no rateLimitedProcedure"})`}
   Env vars:      ${state.envVarsPushed.join(", ")}

${state.keyMadeBy === "from-administrator"
  ? `Next: the project's OWN key comes from the administrator, with the project (never the account's);
then the CLAUDE.md update (via _update-claude-md), the sending address, the optional contact-page
creation (via _create-contact-page), and the user-facing summary.`
  : `Next: the project's OWN key (never the account's), made by the email facade or by a person for
a sender that cannot limit a key; then the CLAUDE.md update (via _update-claude-md), the optional
address at a domain, the optional contact-page creation (via _create-contact-page), and the
user-facing summary.`}
`);

// Last line: structured JSON for Claude to parse.
console.log(
  JSON.stringify({
    success: true,
    provider,
    envVars: state.envVarsPushed,
    projectKey: state.keyMadeBy,
    contactRouter: ROUTER.write ? "written" : `skipped:${ROUTER.reason}`,
  }),
);
