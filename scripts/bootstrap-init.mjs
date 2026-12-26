#!/usr/bin/env node
// bootstrap-init.mjs - Deterministic early-phase bootstrap for a new T3 project.
//
// Runs all mechanical steps of /bootstrap without LLM involvement, from empty
// directory to the site's first deployment at its host (scripts/host/host.mjs,
// whichever provider the harness resolves: no step here names one).
//
// Sequence (all idempotency caveats below):
//   1. Preflight: required CLIs present + authenticated, cwd not inside a git repo.
//   2. npx create-t3-app@latest <name> --CI --noInstall --noGit ... then
//      pnpm install (we control the package manager and git entirely).
//      Right before that install, pnpm-workspace.yaml receives the security
//      overrides (PNPM_OVERRIDES in _pnpm-workspace.mjs), so the very first
//      lockfile already records them.
//   3. Bump drizzle-orm + drizzle-kit to latest (CVE-2025-XXXX, fixed in 0.45.2), and zod to 4
//      with @t3-oss/env-nextjs 0.13 (SCAFFOLD_PINS: the scaffold still ships zod 3).
//   4. Cleanup T3 demo: delete src/server/api/routers/post.ts, strip postRouter
//      from root.ts, replace src/app/page.tsx with a minimal placeholder.
//   4b. Normalize lint scripts to the ESLint CLI: `next lint` is deprecated since
//      Next 15.5 and removed in Next 16. If the scaffolder emitted `next lint`,
//      rewrite to `eslint .` / `eslint . --fix`, and ensure a flat config +
//      eslint deps exist (no-op when the scaffolder already did the right thing).
//   5. Inject src/server/api/routers/healthcheck.ts + register in root.ts so
//      appRouter is never empty (avoids TS2314 at build time).
//   6. shadcn/ui init (via npx - pnpm dlx breaks with ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND),
//      add base components, create src/components/ui/link-button.tsx
//      (wraps next/link with buttonVariants - shadcn v4 has no asChild).
//   7. Run setup-security.mjs (headers + remotePatterns + rate limiter + rateLimitedProcedure).
//   8. Run setup-seo.mjs (metadata + sitemap + robots + JSON-LD).
//   9. notFoundPage: write a polished src/app/not-found.tsx (server component, shadcn Button).
//  10. claudeMdCore: write the project's initial CLAUDE.md with the unconditional
//      T3-specific conventions. Addons (add-db, add-email, ...) extend it later
//      via _update-claude-md, and the bootstrap SKILL adds CDC-related lines after
//      the user-facing CDC step.
//  10b. hostRuntime: write the files the host module says a project carries to run
//      there, for the region chosen here (the host's EU default unless --region):
//      lower latency for EU visitors + EU data residency.
//  10b'. launchJsonConfig: write .claude/launch.json so the Claude Preview
//      MCP can launch `pnpm dev` instantly at the end of bootstrap (when the
//      user accepts the preview prompt). Without it, the MCP probes for
//      ~30s trying to find a runnable config → bad UX.
//  10c. privacyPolicy: write a data-driven RGPD privacy policy page
//      (src/app/politique-de-confidentialite/page.tsx) that renders from a
//      subprocessors registry (src/lib/subprocessors.ts). Seed the registry
//      with the site's host, its entry written by the host module for the region
//      chosen (host.mjs subprocessor --apply). Each /add-* skill that introduces a
//      third-party data processor adds itself to the registry.
//  11. One commit capturing the whole scaffolded state.
//  12. createRepo: the repository, created EMPTY through the forge facade in the account signed
//      in, this folder pushed to the address the forge gives, read back, recorded in the manifest.
//  13. createSite: the site, created through the host facade in the space settled here
//      (--scope, the facade's own choice, or the neighbouring projects'), with its region,
//      recorded in the project's manifest; the folder is then linked to THAT site.
//  13b. connectRepo: every push deploys (the host's native integration), read at the host.
//  14. push-env-vars.mjs with DATABASE_URL placeholder (syntactically-valid postgres URL,
//      passes T3's z.string().url() Zod validation without making any real connection)
//      and NEXT_PUBLIC_APP_URL for development (localhost). Production and preview get the
//      site's address once the host has given it (step 18), never one composed from a name.
//      Note: NextAuth is NOT scaffolded by T3 unless --nextAuth is passed (which we don't),
//      so AUTH_SECRET / AUTH_DISCORD_* placeholders are not needed. /add-auth handles them
//      later if the user opts into auth.
//  15. pnpm build locally. This is the gate before the real deploy.
//  16. If build OK → deploySite: the first production deployment (from the repository when
//      it is linked, else from the folder), followed by its identifier until it is ready,
//      then the site's address, read at the host.
//      If build KO → exit non-zero with a clear message, Claude takes over to fix.
//  17. smokeTest: curl the site's address with retry, verify 200 + project name appears
//      in the rendered HTML. Catches "deploy succeeded but the live page is broken".
//  18. fixAppUrl: push NEXT_PUBLIC_APP_URL (production + preview) with the address the host
//      gave, so the NEXT deployment (triggered by step 19's empty commit + push) bakes it
//      into the client bundle. Until then the app's own fallback (localhost) is used. To the
//      host only (--no-local): the local .env keeps the development address of step 14, and the
//      skills read the production address at the host (host.mjs address), never in the .env.
//  19. verifyAutoDeploy: empty commit + git push, then the host is asked for a deployment
//      of THAT commit. NON-BLOCKING - if none comes, a warning in the handoff banner so
//      Claude can guide the user to link the repository.
//
// After a successful run, control returns to the caller (typically Claude via
// /bootstrap) for the cahier-des-charges conversation, addon invocations (add-db,
// add-auth, ...), and the application build.
//
// Usage:
//   node bootstrap-init.mjs --name my-project \
//     --description "Short SEO description, ~150 chars" \
//     [--locale fr_FR] [--private|--public] [--skip-deploy] [--scope SPACE] [--region REGION]
//
// Run this from the directory WHERE the project folder should be created
// (e.g. C:/DEV or ~/dev). The script creates <cwd>/<name>/ and cd's into it.
//
// Idempotency: NOT idempotent. It's a one-shot from empty to deployed. If any
// step fails, the partial state is left on disk for inspection; fix the cause
// and either nuke the folder + retry, or have Claude continue from where it died.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, readdirSync, rmdirSync } from "node:fs";
import { resolve, dirname, join, basename, relative } from "node:path";
import { homedir, platform } from "node:os";
import { fileURLToPath } from "node:url";
import { readIdentity, shapeOf } from "./git-identity.mjs";
import { parseRemote } from "./forge/contract.mjs";
import { render } from "./_render.mjs";
import { deploySection } from "./host/deploy-section.mjs";
import { embedGeistInLayout } from "./bootstrap-font.mjs";
import { ensureToolsInPath } from "./_ensure-tools-path.mjs";
import { ensurePnpm, majorOf, pnpmAdvice } from "./_pnpm-current.mjs";
import { pnpmEnv } from "./_pnpm-store.mjs";
import { buildRuleSets } from "./rules/rules.mjs";
import { databaseRules } from "./db/project-rules.mjs";
import { PROJECT_BLOCK } from "./rules/blocks.mjs";
import { syncManagedBlock } from "./rules/managed-block.mjs";
import { NPMRC_PUBLIC_HOIST, PNPM_ALLOW_BUILDS, PNPM_OVERRIDES, PNPM_PUBLIC_HOIST, addLines, pnpmReadsHoist, setWorkspaceBlock } from "./_pnpm-workspace.mjs";
import { openHost, runCli as hostCli } from "./host/host.mjs";
import { openForge } from "./forge/forge.mjs";
import { toolEnv } from "./forge/tool-path.mjs";
import { runCli as clockCli } from "./clock/clock.mjs";
import { applyNextConfig } from "./host/next-config.mjs";
import { addCspSources } from "./host/csp.mjs";
import { pinPackageManager } from "./host/package-manager.mjs";
import { waitDeploy } from "./host/wait-deploy.mjs";
import { EXIT } from "./stack/contract.mjs";
import { forgeChoice } from "./stack/forge-choice.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));

// Prepend common CLI install dirs to process.env.PATH so the preflight subprocess
// invocations (`pnpm`, the forge's and the host's tools, `git`, `node`) find their binaries even if
// the parent Claude Code session inherited a stale PATH (typical when /start-hypervibe-code has
// just installed tools but Claude was launched before the install).
ensureToolsInPath();

// ─── args ─────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
let name = "";
let description = "";
let locale = "fr_FR";
let visibility = "private";
let skipDeploy = false;
// Stage/demo mode: skip the local `pnpm build` gate. The first deploy builds on
// the host's own servers anyway, and the local build is the only step that fetches
// the Google font (next/font) over the user's network: on a flaky venue or train
// connection it was measured at 17 minutes of retries (2026-09-10).
let skipLocalBuild = false;
// The host's space (its name, slug or id). Only needed on an account with several
// spaces when createSite() cannot settle it on its own.
let scopeArg = "";
// The host's region for the site's functions: its EU default unless the user chose.
let regionArg = "";

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--name" && args[i + 1]) name = args[++i];
  else if (a === "--description" && args[i + 1]) description = args[++i];
  else if (a === "--locale" && args[i + 1]) locale = args[++i];
  else if (a === "--private") visibility = "private";
  else if (a === "--public") visibility = "public";
  else if (a === "--skip-deploy") skipDeploy = true;
  else if (a === "--skip-local-build") skipLocalBuild = true;
  else if (a === "--scope" && args[i + 1]) scopeArg = args[++i];
  else if (a === "--region" && args[i + 1]) regionArg = args[++i];
  else fail(`Unknown arg: ${a}`);
}

if (!name || !description) {
  fail(
    'Usage: node bootstrap-init.mjs --name NAME --description "DESC" ' +
      "[--locale fr_FR] [--private|--public] [--skip-deploy] [--skip-local-build] [--scope SPACE] [--region REGION]",
  );
}
if (!/^[a-z0-9][a-z0-9-]{0,48}[a-z0-9]$/.test(name)) {
  fail(`--name must be kebab-case (lowercase a-z, 0-9, -), 2-50 chars. Got: ${name}`);
}

const CWD = process.cwd();
const PROJECT_DIR = resolve(CWD, name);

// ─── the site's host ──────────────────────────────────────────────────
// One facade for the whole run (scripts/host/host.mjs): the module the harness resolves,
// with the credential it finds (a token in the environment, the host tool's sign-in, then the
// vault). `hostApp`: the site once created; `hostRegion`: decided at preflight.
let hostSt = null;
let hostApp = null;
let hostRegion = null;
async function host() {
  if (!hostSt) hostSt = await openHost({ projectDir: PROJECT_DIR });
  return hostSt;
}
/** The host deploys only through the repository's automation (it runs an image that the forge's
 *  CI builds, meta.build "image"): the first deployment goes through that chain, never from this
 *  machine, which has no Docker. Never where the host builds the image ITSELF (selfBuilds, below). */
async function throughChain() {
  const st = await host();
  if (st.selfBuilds) return false;
  return st.module.meta.build === "image" || st.module.runtime({ region: hostRegion }).pipelineRequired === true;
}
/** The host builds the site itself, in a task of its own that this script starts from this machine
 *  (meta.selfBuild, read through the facade, which knows whose harness this is): no automation of
 *  the forge is on the way, and the forge is a plain repository, or absent (decision of 20/11/2026). */
async function selfBuilds() {
  return (await host()).selfBuilds === true;
}
/** Why this project has no repository at a forge, when it has none: said at the preflight, and
 *  only where the host builds by itself. The project then lives in this machine's git, and each
 *  deployment leaves the archive of its commit at the host. */
let noForge = null;
const said = (e) => `${e?.message ?? e}${e?.procedure ? ` (procedure: ${e.procedure})` : ""}`;

// ─── the forge the code is pushed to ──────────────────────────────────
// Its facade (scripts/forge/forge.mjs), the module the stack resolves, acting as the person signed
// in on this machine. `forgeAccount`: that account, read at preflight; `repository`: the
// repository once created, as the forge describes it (its addresses read, never composed).
let forgeSt = null;
let forgeAccount = null;
let repository = null;
async function forge() {
  if (!forgeSt) forgeSt = await openForge({ projectDir: CWD });
  return forgeSt;
}

// ─── helpers ──────────────────────────────────────────────────────────
// Step tracking - used to print a structured handoff if/when we fail, so a
// downstream agent (Claude Code) can pick up cleanly without re-reading the
// whole log. `STEPS` is the full ordered pipeline; `current` is what's running.
const STEPS = [
  "preflight",
  "scaffoldT3",
  "gitattributes",
  "bumpDrizzle",
  "cleanupDemo",
  "eslintCli",
  "healthcheck",
  "shadcn",
  "security",
  "seo",
  "notFoundPage",
  "claudeMdCore",
  "hostRuntime",
  "launchJsonConfig",
  "privacyPolicy",
  "commit",
  "createRepo",
  "createSite",
  "connectRepo",
  "pushEnvVars",
  "localBuild",
  "deploySite",
  "smokeTest",
  "fixAppUrl",
  "verifyAutoDeploy",
];
const completed = [];
const warnings = [];
let current = null;

async function step(name, fn) {
  current = name;
  await fn();
  completed.push(name);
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
// Retract previously-emitted warning(s) when a later step proves they were a
// false alarm - e.g. the repository link errored cosmetically but pushes are
// actually deployed (verifyAutoDeploy sees the host pick up the push).
// Returns the number of warnings removed.
function unwarn(prefix) {
  let removed = 0;
  for (let i = warnings.length - 1; i >= 0; i--) {
    if (warnings[i].startsWith(prefix)) {
      warnings.splice(i, 1);
      removed++;
    }
  }
  return removed;
}

// Sanity check after a regex-based file modification. Prints a warning if the
// edit didn't actually take effect - typically because T3 changed the file
// structure since this script was written. Doesn't abort: the build gate at
// the end will catch any real breakage.
function expect(file, predicate, label) {
  try {
    const content = readFileSync(file, "utf8");
    if (!predicate(content)) {
      warn(`Sanity check failed in ${file}: ${label}. T3 scaffold may have drifted - verify manually after the run.`);
    }
  } catch (e) {
    warn(`Could not read ${file} for sanity check (${label}): ${e.message}`);
  }
}

function dumpHandoff(success) {
  const remaining = STEPS.filter((s) => !completed.includes(s) && s !== current);
  console.log("\n────────────────────────────────────────────────────────");
  console.log("Bootstrap-init handoff state");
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
        `  - Project dir on disk: ${PROJECT_DIR}\n` +
        "  - The failure is above the handoff banner. Read the actual error there.\n" +
        "  - Re-run THIS script in a fresh dir if T3 itself failed,\n" +
        "    OR continue manually from the failing step using the SKILL.md as reference.\n" +
        "  - Each step in this script maps 1:1 to a section of the bootstrap SKILL.md.\n",
    );
  }
  console.log("────────────────────────────────────────────────────────");
}

function fail(msg) {
  console.error(`\n❌ ${msg}`);
  dumpHandoff(false);
  process.exit(1);
}

// Catch unhandled exceptions so they ALSO produce the handoff banner.
process.on("uncaughtException", (e) => {
  console.error(`\n❌ Unhandled exception: ${e.message}`);
  if (e.stack) console.error(e.stack);
  dumpHandoff(false);
  process.exit(1);
});

// Build-approval flags - version-aware.
//
// pnpm 10: `onlyBuiltDependencies` is honored (written to pnpm-workspace.yaml, never to
//   package.json since 3.5.0). Passing --config.dangerously-allow-all-builds=true alongside it
//   causes ERR_PNPM_CONFIG_CONFLICT_BUILT_DEPENDENCIES ("Cannot have both
//   neverBuiltDependencies and onlyBuiltDependencies") because pnpm 10
//   internally maps that flag to a neverBuiltDependencies override. No extra
//   CLI flags needed - the list (PNPM_ALLOW_BUILDS) is sufficient.
//
// pnpm 11: the `pnpm` field of package.json is not read at all, and onlyBuiltDependencies
//   is gone (replaced by allowBuilds in pnpm-workspace.yaml). strictDepBuilds
//   defaults to true → any unapproved postinstall → ERR_PNPM_IGNORED_BUILDS.
//   CLI flags are the only reliable fix. Both flags are required:
//     --config.strict-dep-builds=false  → downgrade error to warning
//     --config.dangerously-allow-all-builds=true → actually run native builds
//   NPM_CONFIG_* env vars are NOT honored by pnpm 11 for these settings.
//
// PNPM_BUILD_FLAGS is set to the right value at the end of preflight(), once
// we know the actual pnpm major version.
let PNPM_BUILD_FLAGS = "";

// git never opens a window from this script (its pushes, a clone of the template): an access it
// does not have fails the step and says so, instead of waiting on the system's credential window,
// which a session without a screen never shows (bench of 07/11/2026, U-2: the first push to a
// forge with no command line waited an hour). The forge's own sign-in for git is set by /start-hypervibe-code.
process.env.GIT_TERMINAL_PROMPT = "0";
process.env.GCM_INTERACTIVE = "never";

function run(cmd, cwd, opts = {}) {
  const cmdStr = Array.isArray(cmd) ? cmd.join(" ") : cmd;
  const res = spawnSync(cmdStr, {
    cwd,
    stdio: opts.capture ? "pipe" : "inherit",
    shell: true,
    encoding: "utf8",
    env: pnpmEnv(cmdStr, cwd, opts.env ?? process.env),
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

/** The identity the first commit will carry, checked by shape, never shown (git-identity.mjs):
 *  a user.email that is not an address would be published with every commit. On 22/09/2026 a
 *  machine had an address in user.name and what looked like a password in user.email. */
function checkGitIdentity({ effective = false } = {}) {
  let shape;
  try {
    shape = shapeOf(readIdentity({ effective, cwd: CWD }));
  } catch {
    fail("git is not installed. Run /start-hypervibe-code.");
  }
  const where = effective ? "git config" : "git config --global";
  if (shape.swapped) {
    fail(
      `${where} user.name looks like an email address and user.email is not one: the two were probably swapped. ` +
        "The value is not shown here; if a password was typed into user.email by mistake, change that password. " +
        "Run /start-hypervibe-code, which repairs it, then retry.",
    );
  }
  if (shape.email === "invalid") {
    fail(
      `${where} user.email is not an email address (its value is not shown here; if a password was typed into it by mistake, change that password). ` +
        "Every commit carries it, and a push publishes it. Run /start-hypervibe-code, which repairs it, then retry.",
    );
  }
  if (shape.name === "missing" || shape.email === "missing") {
    fail(`${where} ${shape.name === "missing" ? "user.name" : "user.email"} is not set. Run /start-hypervibe-code, which sets it, then retry.`);
  }
}

function capture(cmd, cwd, opts = {}) {
  return run(cmd, cwd, { capture: true, allowFail: true, ...opts });
}

// ─── Step 1: preflight ────────────────────────────────────────────────
async function preflight() {
  log("Preflight");

  if (existsSync(PROJECT_DIR)) {
    fail(`${PROJECT_DIR} already exists. Pick a different --name or remove it first.`);
  }

  const inRepo = capture("git rev-parse --is-inside-work-tree", CWD);
  if (inRepo.status === 0 && inRepo.stdout.trim() === "true") {
    fail(
      `${CWD} is inside a git repo. Run from a plain directory like C:/DEV or ~/dev so ` +
        `the new project gets its own repo.`,
    );
  }

  // The host's own tools, as its module declares them (its command line, when it has one).
  let st;
  try {
    st = await host();
  } catch (e) {
    fail(`The site's host could not be opened: ${said(e)}`);
  }
  const hostTools = typeof st.module.requirements === "function" ? st.module.requirements().clis ?? [] : [];
  let fg = null;
  try {
    fg = await forge();
  } catch (e) {
    if (!st.selfBuilds) fail(`The forge could not be opened: ${said(e)}`);
    noForge = `the forge could not be opened (${said(e)})`;
  }
  // An OPTIONAL forge (the European stack, 18/12/2026, stack/forge-choice.mjs): the code goes there
  // only once the person said yes at /start-hypervibe-code. A no, or no answer yet, keeps the project in this
  // machine's git, without opening the forge (a forge signed in for other work is never used here).
  if (st.selfBuilds && !noForge) {
    const choice = forgeChoice({ projectDir: null });
    if (choice === "none") noForge = "the person chose to keep the code on this computer, without a forge";
    else if (choice === "ask") noForge = "whether the code also lives at the forge has not been answered yet (/start-hypervibe-code asks it)";
    if (choice === "none" || choice === "ask") fg = null;
  }
  const forgeTools = fg && typeof fg.module.requirements === "function" ? fg.module.requirements().clis ?? [] : [];
  for (const tool of ["pnpm", "git", "node", "npx"]) {
    const c = capture(`${tool} --version`, CWD);
    if (c.status !== 0) fail(`TOOL_MISSING: ${tool} is not installed, or does not answer, on this machine. Run /start-hypervibe-code: it installs it, then retry.`);
  }
  // The tools the forge's and the host's modules declare, each looked for where its module says it
  // lands (scripts/forge/tool-path.mjs), as /start-hypervibe-code's audit does: a command line /start-hypervibe-code installed
  // minutes earlier, in a session whose PATH does not know it yet, is found, never "missing".
  for (const cli of [...forgeTools, ...hostTools]) {
    const c = capture(cli.version ?? `${cli.name} --version`, CWD, { env: toolEnv(process.env, cli) });
    if (c.status === 0) continue;
    // A forge's own tool that is missing only takes the forge away where the host builds by itself.
    if (st.selfBuilds && forgeTools.includes(cli) && !hostTools.includes(cli)) {
      noForge ??= `${cli.name}, the forge's tool, is not installed on this machine`;
      continue;
    }
    fail(`TOOL_MISSING: ${cli.name} is not installed, or does not answer, on this machine. Run /start-hypervibe-code: it installs and connects it, then retry.`);
  }
  // The region of the site's functions: the one asked for, else the host's default (in the EU).
  const regions = st.module.regions();
  hostRegion = regionArg || regions.find((r) => r.default)?.id || null;
  if (regionArg && !regions.some((r) => r.id === regionArg)) {
    fail(`HOST_REGION_UNKNOWN: ${st.displayName} has no region "${regionArg}". Available: ${regions.map((r) => `${r.id} (${r.label})`).join(", ")}`);
  }

  // Signed in to the forge: its module asks the forge itself which account this machine acts as.
  // A real call, and the account in use only: a local status check fails as soon as ANY account
  // the command line knows is stale, and its answer was flaky on Windows (keyring races).
  let signedInForge = null;
  if (fg && !noForge) {
    try {
      signedInForge = await fg.module.status();
    } catch (e) {
      if (!st.selfBuilds) throw e;
      noForge = `${fg.displayName} could not be asked (${said(e)})`;
    }
    if (signedInForge && (!signedInForge.signedIn || !signedInForge.account)) {
      if (!st.selfBuilds) fail(`${fg.displayName}: this machine is not signed in (${signedInForge.detail ?? signedInForge.reason}).${signedInForge.procedure ? ` How to sign in: ${signedInForge.procedure}.` : ""} Then retry.`);
      noForge = `${fg.displayName} is not connected on this machine (${signedInForge.detail ?? signedInForge.reason ?? "no key filed"})`;
    }
    if (!noForge) forgeAccount = signedInForge.account;
  }
  // A host that builds the site itself needs no forge: said now, never a refusal. With a forge
  // connected the repository is created and pushed as before, a plain repository.
  if (noForge) console.log(`  ℹ️  NO_FORGE: ${noForge}. ${st.displayName} builds the site itself, so this project needs none: it lives in this machine's git, and each deployment leaves the archive of its commit at the host. A forge can be connected later (/start-hypervibe-code), then the project pushed to it.`);
  else if (st.selfBuilds) console.log(`  ℹ️  ${st.displayName} builds the site itself, from this machine: the repository at ${fg.displayName} is a plain repository (no automation, no runner needed).`);

  let signedIn;
  try {
    signedIn = await st.module.status();
  } catch (e) {
    fail(`${st.displayName}: ${said(e)}`);
  }
  if (!signedIn.signedIn) {
    fail(`${st.displayName} is not signed in on this machine: ${signedIn.detail ?? signedIn.reason ?? ""}${signedIn.procedure ? ` (procedure: ${signedIn.procedure})` : ""}`);
  }
  // What the host's key may do is checked NOW, before anything is created (19/11/2026): a right
  // found missing at the site's creation left a repository behind, its name taken, and a script
  // that cannot be run again in the same folder. A module that reads its key's rights says them in
  // its status (`missing`); one that cannot says nothing, and is found out at its first gesture.
  if (Array.isArray(signedIn.missing) && signedIn.missing.length) {
    fail(`HOST_KEY_RIGHTS: the key of ${st.displayName} lacks what a site needs: ${signedIn.missing.join(", ")}. Nothing was created.${signedIn.procedure ? ` How to add them to the key: ${signedIn.procedure}.` : ""} Then retry (or run /start-hypervibe-code, which checks every key of the stack).`);
  }
  // A host that deploys only through the repository's automation needs a forge where one can run
  // NOW: without it the script would create the repository and the site, then wait 25 minutes
  // for a run nothing takes. Read where the forge says it; what it cannot say of itself (whether
  // its automations can build an image) is said before the first deployment, never supposed.
  if (await throughChain()) {
    const a = signedInForge.automations ?? null;
    if (a?.ready === false) {
      fail(`FORGE_AUTOMATIONS_NOT_READY: ${st.displayName} deploys a site only through the repository's automation, and no automation can run at ${fg.displayName} now (${a.reason ?? "nothing takes its jobs"}). Nothing was created.${a.procedure ? ` What the forge needs: ${a.procedure}.` : ""} Then retry.`);
    }
    if (a?.ready === null) warn(`FORGE_AUTOMATIONS_UNKNOWN: whether an automation can run at ${fg.displayName} could not be read (${a.reason ?? "unknown"}): the first deployment goes through one${a.procedure ? ` (${a.procedure})` : ""}.`);
    if (a?.builds === "unverified") console.log(`  ℹ️  ${st.displayName} runs an image that the repository's automation builds: ${fg.displayName} must give Docker to its automations' jobs${a.procedure ? ` (${a.procedure})` : ""}. Nothing read here says it does: the first deployment will tell.`);
  }

  checkGitIdentity();

  // Detect pnpm major version and set build flags accordingly (see comment above).
  // pnpm 11+ is required by the bootstrap for two reasons:
  //   - the final dependency audit (SKILL Étape 8a) runs `pnpm audit`, which only
  //     works on pnpm 11+; pnpm 10 hits the deprecated /audits/quick endpoint (410)
  //   - the CLI build flags below (strict-dep-builds / dangerously-allow-all-builds)
  //     exist on pnpm 11+.
  // An older one is brought up to date where it is (_pnpm-current.mjs), without stopping the
  // bootstrap: a machine can hold two pnpm, and only the first of the PATH counts.
  const pnpm = ensurePnpm({
    capture: (cmd) => capture(cmd, CWD),
    run: (cmd) => {
      console.log(`  → pnpm is older than 11: ${cmd}`);
      run(cmd, CWD, { allowFail: true });
    },
  });
  const pnpmVersion = pnpm.version ?? "unknown";
  const pnpmMajor = majorOf(pnpm.version);
  if (!pnpm.ok) warn(`PNPM_TOO_OLD: pnpm is ${pnpmVersion}, and the check of the dependencies needs 11 or later. ${pnpmAdvice(pnpm)}`);
  if (pnpmMajor >= 11) {
    PNPM_BUILD_FLAGS = "--config.strict-dep-builds=false --config.dangerously-allow-all-builds=true";
    console.log(`  → pnpm ${pnpmVersion} (≥11): using CLI build flags`);
  } else {
    PNPM_BUILD_FLAGS = "";
    console.log(`  → pnpm ${pnpmVersion} (<11): onlyBuiltDependencies in pnpm-workspace.yaml is sufficient`);
  }

  ok("All prerequisites OK");
}

// ─── Step 2: scaffold T3 ──────────────────────────────────────────────
// We go through `npx create-t3-app` rather than `pnpm create t3-app` because
// pnpm 10 is strict: `pnpm create/dlx/exec` errors out with
// ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND when cwd has no package.json - which
// is always the case right before scaffolding a brand-new project.
// npx has no such constraint. After scaffold, we wipe the npm-generated
// lockfile + node_modules and re-install with pnpm so the rest of the
// pipeline (shadcn, drizzle, etc.) runs on a clean pnpm install.
function scaffoldT3() {
  // We pass `--noInstall --noGit` to create-t3-app so it just writes the files:
  // no `npm install` (we'll do pnpm install ourselves), no `git init + git add`
  // (we'll init git ourselves with .gitattributes already in place). This
  // avoids the fragile npm→pnpm conversion + git index reconciliation dance
  // that previously lived in scaffoldT3 + gitattributes.
  log("Scaffolding T3 app via npx (--noInstall --noGit)");
  run(
    `npx --yes create-t3-app@latest ${name} --CI --noInstall --noGit --tailwind --trpc --drizzle --appRouter --eslint --dbProvider postgres`,
    CWD,
  );
  if (!existsSync(PROJECT_DIR)) fail("T3 scaffold did not create the expected directory.");

  // Patch package.json to make pnpm happy from the start:
  //   1. Strip `"packageManager": "npm@..."` so pnpm refuses to use npm.
  //   2. No `pnpm` field: pnpm 11 no longer reads it at all, and warns at every install when it
  //      is there (13/11/2026: `pnpm.onlyBuiltDependencies`, written
  //      here until 3.5.0). A list the scaffold would seed there is taken off too. The packages
  //      allowed to run their install script go to pnpm-workspace.yaml (allowBuilds, just below),
  //      where pnpm 11 reads them; a pnpm older than 11 on this machine (its self-update failed,
  //      the preflight has warned) reads the same names there as onlyBuiltDependencies.
  log("Patching package.json for pnpm (strip packageManager, no pnpm field)");
  const pkgPath = join(PROJECT_DIR, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  if (pkg.packageManager && pkg.packageManager.startsWith("npm")) {
    delete pkg.packageManager;
  }
  if (pkg.pnpm) {
    delete pkg.pnpm.onlyBuiltDependencies;
    if (Object.keys(pkg.pnpm).length === 0) delete pkg.pnpm;
  }
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");

  // pnpm 11 changed the build-script approval mechanism in two breaking ways:
  //   a) `pnpm.onlyBuiltDependencies` in package.json is silently IGNORED
  //      (replaced by `allowBuilds:` in pnpm-workspace.yaml).
  //   b) `strictDepBuilds` defaults to `true`, so any unapproved postinstall
  //      script → ERR_PNPM_IGNORED_BUILDS → exit 1.
  // `pnpm install` adds to allowBuilds, with a placeholder value, any package it meets that
  // the list below does not name: normalized to true after the install.
  // PNPM_BUILD_FLAGS is already set by preflight() based on pnpm major version.
  // pnpm ≥11: CLI flags needed. pnpm ≤10: empty (onlyBuiltDependencies in pnpm-workspace.yaml
  // is sufficient; the CLI flags would conflict with it and cause
  // ERR_PNPM_CONFIG_CONFLICT_BUILT_DEPENDENCIES).
  // Security overrides go into pnpm-workspace.yaml BEFORE the first install,
  // so the very first lockfile records them. Never into package.json: the host's
  // build image, still on pnpm 10, would then stop on ERR_PNPM_LOCKFILE_CONFIG_MISMATCH (see
  // PNPM_OVERRIDES in _pnpm-workspace.mjs).
  setWorkspaceBlock(join(PROJECT_DIR, "pnpm-workspace.yaml"), "overrides", PNPM_OVERRIDES);
  // The install scripts allowed by name, before the first install (pnpm 11 reads allowBuilds;
  // a pnpm older than 11 reads onlyBuiltDependencies in this file).
  setWorkspaceBlock(join(PROJECT_DIR, "pnpm-workspace.yaml"), "allowBuilds", Object.fromEntries(PNPM_ALLOW_BUILDS.map((p) => [p, true])));
  if (!PNPM_BUILD_FLAGS) setWorkspaceBlock(join(PROJECT_DIR, "pnpm-workspace.yaml"), "onlyBuiltDependencies", PNPM_ALLOW_BUILDS);
  // ESLint's plugins reachable from the project's root, or `pnpm lint` stops on "couldn't find
  // the plugin" (PNPM_PUBLIC_HOIST in _pnpm-workspace.mjs). Before the first install, which lays
  // out node_modules accordingly.
  setWorkspaceBlock(join(PROJECT_DIR, "pnpm-workspace.yaml"), "publicHoistPattern", PNPM_PUBLIC_HOIST);
  // An older pnpm 10 reads it only in .npmrc (10.4.1 and 10.5.2, tried on 2026-10-06): pnpm itself
  // is asked, in the project, and the same patterns go to .npmrc where it does not read the block.
  const npmrcHoist = pnpmReadsHoist(PROJECT_DIR) !== true;
  if (npmrcHoist) addLines(join(PROJECT_DIR, ".npmrc"), NPMRC_PUBLIC_HOIST);
  const installLabel = PNPM_BUILD_FLAGS ? `with flags: ${PNPM_BUILD_FLAGS}` : "no extra flags (pnpm ≤10, onlyBuiltDependencies in pnpm-workspace.yaml)";
  log(`Installing with pnpm (${installLabel})`);
  run(`pnpm install${PNPM_BUILD_FLAGS ? ` ${PNPM_BUILD_FLAGS}` : ""}`, PROJECT_DIR);

  // Write a project-local `.npmrc` so the USER's future `pnpm install` /
  // `pnpm add` commands (run without our CLI flags) don't fail. The
  // `strict-dep-builds=false` setting IS honored via .npmrc on pnpm 11 (it
  // downgrades ignored-builds from error to warning). `dangerously-allow-all-builds`
  // is NOT honored via .npmrc on pnpm 11 (empirically tested) but
  // `strict-dep-builds=false` alone is enough to prevent install failure.
  const npmrcPath = join(PROJECT_DIR, ".npmrc");
  writeFileSync(
    npmrcPath,
    "# pnpm 11 defaulted strictDepBuilds to true, which fails install when any\n" +
      "# postinstall script is unapproved. Setting this to false downgrades it to\n" +
      "# a warning so `pnpm add foo` won't break in the middle of development.\n" +
      "strict-dep-builds=false\n",
  );
  // The writer above replaces the file: the hoisting lines go back where they were needed.
  if (npmrcHoist) addLines(npmrcPath, NPMRC_PUBLIC_HOIST);

  // Normalize any pnpm-workspace.yaml that pnpm install may have generated
  // (replace placeholder `set this to true or false` with `true`).
  const wsPath = join(PROJECT_DIR, "pnpm-workspace.yaml");
  if (existsSync(wsPath)) {
    const ws = readFileSync(wsPath, "utf8");
    const fixed = ws.replace(/:\s*set this to true or false/g, ": true");
    if (fixed !== ws) {
      writeFileSync(wsPath, fixed);
      console.log("  → Normalized pnpm-workspace.yaml allowBuilds (placeholders → true)");
    }
  }

  ok(`T3 scaffold written to ${PROJECT_DIR} (pnpm-managed, native builds approved)`);
}

// ─── Step 2.5: init git with .gitattributes already in place ─────────
// Since scaffoldT3 uses --noGit, we control git init entirely. We write
// .gitattributes FIRST (so its rules apply to the very first `git add`),
// then init git, then stage everything. Zero reconciliation, zero friction.
function gitattributes() {
  log("Writing .gitattributes");
  const content = [
    "# Normalize line endings across OSes - force LF everywhere except Windows scripts.",
    "* text=auto eol=lf",
    "*.{cmd,bat,ps1} text eol=crlf",
    "",
  ].join("\n");
  writeFileSync(join(PROJECT_DIR, ".gitattributes"), content);

  log("git init + initial stage (attrs applied from the start)");
  run("git init -b main", PROJECT_DIR);
  run("git add -A", PROJECT_DIR);
  ok("Git repo initialized with .gitattributes in effect");
}

// ─── Step 3: bump drizzle ─────────────────────────────────────────────
// The versions the scaffold is moved to, the same in every template that installs one of them
// (_create-contact-page installs zod only when it is missing, with this range).
const SCAFFOLD_PINS = ["zod@^4.6.7", "@t3-oss/env-nextjs@^0.13.11"];

function bumpDrizzle() {
  log("Bumping drizzle-orm + drizzle-kit (SQL injection patch)");
  run(`pnpm add drizzle-orm@latest ${PNPM_BUILD_FLAGS}`, PROJECT_DIR);
  run(`pnpm add -D drizzle-kit@latest ${PNPM_BUILD_FLAGS}`, PROJECT_DIR);
  ok("drizzle upgraded");
  // create-t3-app still scaffolds zod 3 with @t3-oss/env-nextjs 0.12, whose peer range stops at
  // zod 3: `pnpm audit --prod` then reports a high advisory on every new project (zod < 4.6.6,
  // memory exhaustion; 13/11/2026). env-nextjs 0.13 accepts zod 4, and
  // the scaffold's own code (src/env.js, the tRPC error formatter) compiles unchanged. Every
  // template of this harness is written for zod 4 (tests/test-pnpm-workspace.mjs).
  log(`Pinning ${SCAFFOLD_PINS.join(" + ")} (security floor)`);
  run(`pnpm add ${SCAFFOLD_PINS.map((p) => `"${p}"`).join(" ")} ${PNPM_BUILD_FLAGS}`, PROJECT_DIR);
  ok("zod 4 + env-nextjs 0.13");
}

// ─── Step 4: cleanup demo ─────────────────────────────────────────────
function cleanupDemo() {
  log("Cleaning up T3 demo files");

  const postRouter = join(PROJECT_DIR, "src/server/api/routers/post.ts");
  if (existsSync(postRouter)) rmSync(postRouter);

  // T3 scaffolds a React component src/app/_components/post.tsx that imports
  // api.post - if left behind, `next build` fails type-check even though the
  // file isn't rendered (the _ prefix only blocks routing, not compilation).
  const postComponent = join(PROJECT_DIR, "src/app/_components/post.tsx");
  if (existsSync(postComponent)) rmSync(postComponent);
  const componentsDir = join(PROJECT_DIR, "src/app/_components");
  if (existsSync(componentsDir) && readdirSync(componentsDir).length === 0) {
    rmdirSync(componentsDir);
  }

  const rootPath = join(PROJECT_DIR, "src/server/api/root.ts");
  if (existsSync(rootPath)) {
    let root = readFileSync(rootPath, "utf8");
    root = root.replace(
      /import\s+\{\s*postRouter\s*\}\s+from\s+["']~\/server\/api\/routers\/post["'];?\s*\r?\n/g,
      "",
    );
    root = root.replace(/\s*post:\s*postRouter,?\s*\r?\n/g, "\n");
    writeFileSync(rootPath, root);
    // If T3 ever renames `postRouter` (e.g. to `demoRouter`), the regexes above
    // silently miss and root.ts keeps a broken import → build failure later.
    // Catch that drift here so the handoff banner flags it.
    expect(
      rootPath,
      (c) => !c.includes("postRouter"),
      "postRouter should be fully stripped from root.ts",
    );
  } else {
    warn(`${rootPath} not found - T3 may have moved the appRouter. Verify manually.`);
  }

  // Replace the T3 demo homepage with a minimal placeholder (template).
  const pagePath = join(PROJECT_DIR, "src/app/page.tsx");
  if (!existsSync(pagePath)) {
    warn(`${pagePath} not found - T3 may have moved the homepage. Skipping placeholder.`);
  } else {
    writeFileSync(pagePath, render("bootstrap/home-page.tsx", { PROJECT_NAME: name }));
  }

  // Remove .env.example. It duplicates what's in src/env.js (zod schema = source
  // of truth) and the CLAUDE.md "Variables d'env requises" section, and drifts
  // out of sync the moment addons add new vars. We don't maintain it - we delete it.
  const envExample = join(PROJECT_DIR, ".env.example");
  if (existsSync(envExample)) rmSync(envExample);

  // Reset src/server/db/schema.ts to a bare-bones helper-only file. T3 scaffolds
  // a demo `posts` table that setup-db.mjs would otherwise push to the database. Later,
  // when Claude (or the user) replaces that table with the real app schema,
  // drizzle-kit detects "table dropped + table added" and triggers a TTY
  // interactive prompt ("is `contacts` a rename of `posts`?") - which crashes
  // in Claude Code's non-TTY environment. By clearing schema.ts here, the
  // initial setup-db push creates zero tables, and subsequent pushes only see
  // additions (no rename detection ever fires).
  const schemaPath = join(PROJECT_DIR, "src/server/db/schema.ts");
  if (existsSync(schemaPath)) {
    // String-concat to avoid escaping nested template literals: the script's
    // `name` is the project name (e.g. "crm-perso"), and the literal `${name}`
    // in the output is the runtime callback param (the table name).
    const schemaSrc =
      'import { pgTableCreator } from "drizzle-orm/pg-core";\n\n' +
      "/**\n" +
      " * Multi-project schema prefix - every table name is automatically prefixed\n" +
      " * with the project name to allow sharing a database across projects.\n" +
      " * @see https://orm.drizzle.team/docs/goodies#multi-project-schema\n" +
      " */\n" +
      "export const createTable = pgTableCreator((name) => `" + name + "_${name}`);\n";
    writeFileSync(schemaPath, schemaSrc);
  } else {
    warn(`${schemaPath} not found - T3 may have moved the schema file. Skipping reset.`);
  }

  ok("Demo router + component + homepage + .env.example removed, schema.ts reset to empty");
}

// ─── Step 4b: lint scripts → ESLint CLI ───────────────────────────────
// `next lint` is deprecated since Next 15.5 and removed in Next 16, and in
// Next 16 `next build` no longer runs ESLint either - the standalone lint
// script becomes the only lint gate, so it must work. create-next-app ≥15.5
// already emits `eslint`, but create-t3-app may still emit `next lint`.
function eslintCli() {
  log("Normalizing lint scripts to the ESLint CLI (next lint is deprecated)");

  const pkgPath = join(PROJECT_DIR, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  let migrated = 0;
  for (const [key, val] of Object.entries(pkg.scripts ?? {})) {
    if (typeof val === "string" && val.includes("next lint")) {
      pkg.scripts[key] = val
        .replace(/next lint --fix/g, "eslint . --fix")
        .replace(/next lint/g, "eslint .");
      migrated++;
    }
  }
  if (migrated > 0) writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");

  // The ESLint CLI needs an explicit flat config - unlike `next lint`, it has
  // no implicit Next.js default. Scaffolders normally generate one; this only
  // fires if a future scaffolder version stops doing so.
  const hasFlatConfig = ["eslint.config.js", "eslint.config.mjs", "eslint.config.cjs", "eslint.config.ts"]
    .some((f) => existsSync(join(PROJECT_DIR, f)));
  if (!hasFlatConfig) {
    writeFileSync(
      join(PROJECT_DIR, "eslint.config.mjs"),
      [
        'import { dirname } from "path";',
        'import { fileURLToPath } from "url";',
        'import { FlatCompat } from "@eslint/eslintrc";',
        "",
        "const __filename = fileURLToPath(import.meta.url);",
        "const __dirname = dirname(__filename);",
        "",
        "const compat = new FlatCompat({",
        "  baseDirectory: __dirname,",
        "});",
        "",
        "const eslintConfig = [",
        '  ...compat.extends("next/core-web-vitals"),',
        "  {",
        "    ignores: [",
        '      "node_modules/**",',
        '      ".next/**",',
        '      "out/**",',
        '      "build/**",',
        '      "next-env.d.ts",',
        "    ],",
        "  },",
        "];",
        "",
        "export default eslintConfig;",
        "",
      ].join("\n"),
    );
    const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    const missing = ["eslint", "eslint-config-next", "@eslint/eslintrc"].filter((d) => !allDeps[d]);
    if (missing.length > 0) {
      run(`pnpm add -D ${missing.join(" ")} ${PNPM_BUILD_FLAGS}`, PROJECT_DIR);
    }
    warn("No flat ESLint config found - wrote eslint.config.mjs (next/core-web-vitals). Verify the scaffolder output.");
  } else {
    // The scaffolder shipped a flat config (T3 ships eslint.config.js with
    // `ignores: ['.next']`). Ensure `next-env.d.ts` is also ignored: Next
    // regenerates that file with a `/// <reference ... />` line that the
    // @typescript-eslint/triple-slash-reference rule flags as an ERROR, so
    // `eslint .` (and our `pnpm lint` convention) fails on a file nobody edits.
    const cfgFile = ["eslint.config.js", "eslint.config.mjs", "eslint.config.cjs", "eslint.config.ts"]
      .map((f) => join(PROJECT_DIR, f))
      .find((p) => existsSync(p));
    if (cfgFile) {
      const cfg = readFileSync(cfgFile, "utf8");
      if (!cfg.includes("next-env.d.ts")) {
        // Inject into the first `ignores: [ ... ]` array (the global ignores).
        const patched = cfg.replace(/ignores:\s*\[([^\]]*)\]/, (_m, inner) => {
          const trimmed = inner.trim().replace(/,\s*$/, "");
          return `ignores: [${trimmed ? trimmed + ", " : ""}'next-env.d.ts']`;
        });
        if (patched !== cfg) {
          writeFileSync(cfgFile, patched);
          ok("Added 'next-env.d.ts' to the ESLint ignores (auto-generated file)");
        } else {
          warn(
            "Could not auto-add 'next-env.d.ts' to the ESLint ignores array - " +
              "no `ignores: [...]` found to patch. Add it manually so `pnpm lint` " +
              "doesn't error on the generated file.",
          );
        }
      }
    }
  }

  ok(
    migrated > 0
      ? `${migrated} script(s) migrated from next lint to the ESLint CLI`
      : "lint scripts already on the ESLint CLI - nothing to do",
  );
}

// ─── Step 5: healthcheck router ───────────────────────────────────────
function healthcheck() {
  log("Injecting healthcheck router");

  const routerDir = join(PROJECT_DIR, "src/server/api/routers");
  mkdirSync(routerDir, { recursive: true });

  writeFileSync(
    join(routerDir, "healthcheck.ts"),
    `import { createTRPCRouter, publicProcedure } from "~/server/api/trpc";

export const healthcheckRouter = createTRPCRouter({
  ping: publicProcedure.query(() => ({
    status: "ok",
    timestamp: new Date().toISOString(),
  })),
});
`,
  );

  const rootPath = join(PROJECT_DIR, "src/server/api/root.ts");
  let root = readFileSync(rootPath, "utf8");

  if (!root.includes("healthcheckRouter")) {
    const importLine = `import { healthcheckRouter } from "~/server/api/routers/healthcheck";\n`;
    const lastImport = root.match(/^((?:import[^;]+;[\r\n]+)+)/);
    if (lastImport) {
      root = root.replace(lastImport[0], lastImport[0] + importLine);
    } else {
      root = importLine + root;
    }
    root = root.replace(
      /createTRPCRouter\(\s*\{/,
      `createTRPCRouter({\n  healthcheck: healthcheckRouter,`,
    );
    writeFileSync(rootPath, root);
  }

  // T3 ships a JSDoc block at the bottom of root.ts that references
  // `trpc.post.all()` - a method we just removed along with the demo router.
  // Strip the misleading example so new Claude sessions don't start from broken docs.
  {
    let updated = readFileSync(rootPath, "utf8");
    updated = updated.replace(
      /\/\*\*\n(?:\s*\*.*\n)*?\s*\*\s*const res = await trpc\.post\.all\(\);[\s\S]*?\*\/\n/,
      "/**\n * Create a server-side caller for the tRPC API.\n */\n",
    );
    writeFileSync(rootPath, updated);
  }

  ok("Healthcheck wired into appRouter + stale JSDoc stripped");
}

// ─── Step 6: shadcn + LinkButton ──────────────────────────────────────
// Run an `npx shadcn` command. shadcn invokes `pnpm add` internally to install
// the packages it needs; on pnpm 11 this can hit ERR_PNPM_IGNORED_BUILDS if a
// new transitive dep brings a postinstall script (e.g. msw via @base-ui/react).
// The error creates a `pnpm-workspace.yaml` with placeholder values. We
// normalize the file (placeholders → true) and retry once. The retry succeeds
// because pnpm 11 reads the explicit `allowBuilds:` entries.
function runShadcn(cmd) {
  const result = capture(cmd, PROJECT_DIR);
  // Surface output regardless of exit (matches `inherit` stdio semantics).
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status === 0) return;

  const wsPath = join(PROJECT_DIR, "pnpm-workspace.yaml");
  if (!existsSync(wsPath)) fail(`Command failed (exit ${result.status}): ${cmd}`);
  const ws = readFileSync(wsPath, "utf8");
  const fixed = ws.replace(/:\s*set this to true or false/g, ": true");
  if (fixed === ws) fail(`Command failed (exit ${result.status}): ${cmd}`);
  writeFileSync(wsPath, fixed);
  console.log("  → Normalized pnpm-workspace.yaml (placeholders → true), retrying shadcn");
  run(cmd, PROJECT_DIR);
}

/** Moves a package of the project from dependencies to devDependencies, its range kept, then one
 *  install so that the lockfile says the same. Nothing when it is not in dependencies. */
function moveToDevDependencies(dep) {
  const pkgPath = join(PROJECT_DIR, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const range = pkg.dependencies?.[dep];
  if (!range) return;
  delete pkg.dependencies[dep];
  pkg.devDependencies = { ...(pkg.devDependencies ?? {}), [dep]: pkg.devDependencies?.[dep] ?? range };
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
  log(`Moving ${dep} to devDependencies`);
  run(`pnpm install${PNPM_BUILD_FLAGS ? ` ${PNPM_BUILD_FLAGS}` : ""}`, PROJECT_DIR);
}

function shadcn() {
  log("Installing shadcn/ui");

  // Pre-create pnpm-workspace.yaml with known build-script-using packages
  // approved. This prevents shadcn's internal `pnpm add` (which pulls in msw via
  // @base-ui/react transitive deps) from creating a placeholder yaml + exiting
  // 1 on its FIRST run. If we let that happen, the retry can write the
  // components but skips `src/lib/utils.ts` (because shadcn init treats
  // components.json already existing as a "do you want to overwrite?" prompt
  // that --yes does not auto-accept).
  const wsPath = join(PROJECT_DIR, "pnpm-workspace.yaml");
  // unrs-resolver is a transitive native dep of eslint-config-next (via
  // eslint-plugin-import-x → @rspack/binding-resolver). It MUST be approved or
  // any future `pnpm install` (e.g. when the user adds a package) exits with
  // ERR_PNPM_IGNORED_BUILDS even when `strict-dep-builds=false` is in .npmrc.
  const knownBuildPkgs = PNPM_ALLOW_BUILDS;
  // Only the allowBuilds block is rewritten. The overrides block written
  // before the first install must survive: dropping it here would make the
  // next `pnpm add` quietly write a lockfile without the security floors.
  if (setWorkspaceBlock(wsPath, "allowBuilds", Object.fromEntries(knownBuildPkgs.map((p) => [p, true])))) {
    console.log("  → Pre-wrote pnpm-workspace.yaml with known build-script packages approved");
  }

  // npx is required - pnpm dlx fails with ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND
  // because shadcn's CLI probes its cwd via the package-manager context and
  // pnpm's dlx sandbox confuses that detection.
  runShadcn("npx shadcn@latest init --defaults --yes");

  // Belt-and-suspenders: write src/lib/utils.ts if shadcn didn't (can happen if
  // init was retried after components.json existed and the overwrite prompt
  // blocked even with --yes). The standard shadcn utils.ts is stable.
  const utilsPath = join(PROJECT_DIR, "src/lib/utils.ts");
  if (!existsSync(utilsPath)) {
    writeFileSync(
      utilsPath,
      `import { clsx, type ClassValue } from "clsx";\nimport { twMerge } from "tailwind-merge";\n\nexport function cn(...inputs: ClassValue[]) {\n  return twMerge(clsx(inputs));\n}\n`,
    );
    console.log("  → Wrote missing src/lib/utils.ts fallback");
  }

  log("Adding base components");
  runShadcn(
    "npx shadcn@latest add button card input label dialog sheet dropdown-menu select separator badge sonner --yes",
  );

  // shadcn init lists the shadcn package in dependencies (globals.css imports shadcn/tailwind.css).
  // It is a development tool: in dependencies, `pnpm audit --prod` reports the advisories of its own
  // dependencies (minimatch, deepmerge), which never reach production. The import is resolved at
  // build, where devDependencies are installed (checked on 13/11/2026). Moved in
  // package.json, then one install, so that the lockfile records it there too.
  moveToDevDependencies("shadcn");

  log("Writing LinkButton (shadcn v4 has no asChild)");
  writeFileSync(
    join(PROJECT_DIR, "src/components/ui/link-button.tsx"),
    `import Link, { type LinkProps } from "next/link";
import { type VariantProps } from "class-variance-authority";
import { buttonVariants } from "~/components/ui/button";
import { cn } from "~/lib/utils";

type LinkButtonProps = LinkProps &
  VariantProps<typeof buttonVariants> & {
    className?: string;
    children: React.ReactNode;
  };

export function LinkButton({ className, variant, size, ...props }: LinkButtonProps) {
  return <Link className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
`,
  );

  // shadcn v4 init injects a `@theme inline { --font-sans: var(--font-sans); }`
  // block into globals.css that clobbers T3's Geist wiring (`@theme { --font-sans:
  // var(--font-geist-sans), ... }`). The self-referential declaration makes
  // `var(--font-sans)` resolve to itself → browser falls back to Times New Roman.
  // Fix: drop that one line. The outer @theme block then becomes the source of
  // truth for --font-sans.
  log("Patching globals.css (Geist clobber fix)");
  const globalsPath = join(PROJECT_DIR, "src/styles/globals.css");
  if (existsSync(globalsPath)) {
    const before = readFileSync(globalsPath, "utf8");
    const after = before.replace(/^\s*--font-sans:\s*var\(--font-sans\)\s*;\s*\r?\n/m, "");
    if (before !== after) {
      writeFileSync(globalsPath, after);
      ok("Stripped self-referential --font-sans from globals.css");
    } else {
      warn(
        "globals.css did not contain the expected `--font-sans: var(--font-sans);` line - " +
          "shadcn may have changed its output. If fonts render as Times New Roman, inspect " +
          "globals.css manually and ensure --font-sans resolves to var(--font-geist-sans).",
      );
    }
  } else {
    warn(`${globalsPath} not found - cannot patch Geist wiring.`);
  }

  embedGeist();

  ok("shadcn + LinkButton + Geist fix ready");
}

// The font is embedded rather than fetched from Google at every build (bootstrap-font.mjs).
function embedGeist() {
  const layoutPath = join(PROJECT_DIR, "src/app/layout.tsx");
  const before = existsSync(layoutPath) ? readFileSync(layoutPath, "utf8") : "";
  const after = embedGeistInLayout(before);
  if (!after) {
    warn("src/app/layout.tsx does not load Geist from next/font/google as expected: the font was left as the scaffold wrote it (a build will fetch it from Google).");
    return;
  }
  log("Embedding the Geist font (no call to Google at build)");
  run(`pnpm add geist ${PNPM_BUILD_FLAGS}`, PROJECT_DIR);
  writeFileSync(layoutPath, after);
  ok("Geist embedded (package geist)");
}

// ─── Step 7 + 8: sibling scripts ──────────────────────────────────────
function runSibling(script, extraArgs = []) {
  const p = join(__dirname, script);
  if (!existsSync(p)) fail(`Sibling script missing: ${p}`);
  run(["node", `"${p}"`, ...extraArgs].join(" "), PROJECT_DIR);
}

function security() {
  log("Applying security hardening");
  runSibling("setup-security.mjs");
  ok("Security done");
}

function seo() {
  log("Applying base SEO");
  // Quote args that may contain spaces / special chars. Node's cmdline parsing
  // on Windows keeps these as single argv entries when wrapped in double quotes.
  runSibling("setup-seo.mjs", [
    "--name",
    `"${name.replace(/"/g, '\\"')}"`,
    "--description",
    `"${description.replace(/"/g, '\\"')}"`,
    "--locale",
    locale,
  ]);
  ok("SEO done");
}

// ─── Step 9: 404 page ─────────────────────────────────────────────────
// Polished server-component 404 with the shadcn Button. Generated as part of
// the initial scaffold so every project ships with one out of the box. If
// /add-i18n is invoked later, that addon moves this file under [locale]/ and
// rewires it to use translations.
function notFoundPage() {
  log("Writing src/app/not-found.tsx");
  // Template: templates/not-found/plain.tsx (no vars to substitute - purely static).
  // Uses LinkButton (created in shadcn()) because shadcn v4 has no asChild on Button.
  // The i18n variant lives at templates/not-found/i18n.tsx and is swapped in by
  // /add-i18n via _i18n-upgrade.mjs when the feature manifest is detected.
  writeFileSync(join(PROJECT_DIR, "src/app/not-found.tsx"), render("not-found/plain.tsx", {}));
  ok("404 page written");
}

// ─── Step 10: CLAUDE.md core ──────────────────────────────────────────
// Writes the project's initial CLAUDE.md: the unconditional T3 conventions from
// the template, then the managed block of Hypervibe project rules (TypeScript,
// JSX, responsive, slugs, database reads, pre-production audit).
//
// Those rules used to sit in the user's global ~/.claude/CLAUDE.md, which is
// read at the start of EVERY session in EVERY folder: a rule about the database's outgoing traffic
// was being loaded to write a slide deck. They belong here, next to the code
// they govern, and they travel with the repository to whoever clones it. The
// global block now holds only what is true everywhere.
//
// Addons (add-db, add-email, ...) keep extending this file through
// _update-claude-md; their free-form lines live outside the managed block and
// are never touched by it.
async function claudeMdCore() {
  log("Writing CLAUDE.md (project-level core)");
  // Template: templates/bootstrap/claude-md-core.md
  // Substitutes PROJECT_NAME, DESCRIPTION and the name of the site's host, which the project's
  // own documentation may name (its host module says it). Conventions are static.
  const st = await host();
  writeFileSync(
    join(PROJECT_DIR, "CLAUDE.md"),
    render("bootstrap/claude-md-core.md", {
      PROJECT_NAME: name,
      DESCRIPTION: description,
      HOST_NAME: st.displayName,
      // How the project goes online: a push, or publish.mjs where the host builds from here.
      DEPLOY: deploySection(st),
    }),
  );
  // A T3 scaffold always ships Drizzle and gets its database from /add-db, so the
  // database rule applies from the start.
  const rapport = syncManagedBlock({
    file: join(PROJECT_DIR, "CLAUDE.md"),
    ...PROJECT_BLOCK,
    ...buildRuleSets("project", new Set(["--with-db"]), await databaseRules(PROJECT_DIR)),
  });
  ok(`CLAUDE.md core written (+ ${rapport.added.length} project rules)`);
}

// ─── Step 10b: the files the host asks the project to carry ──────────
// Written from the host module (runtime()), for the region decided at preflight: the
// functions run there rather than in the host's own default region, which may sit outside
// the EU. Edge functions, middleware and the static CDN are unaffected: they still run on
// the edge network closest to the visitor.
async function hostRuntime() {
  const st = await host();
  const rt = st.module.runtime({ region: hostRegion });
  const files = rt.files ?? [];
  log(`Writing the files ${st.displayName} reads (region ${hostRegion})`);
  for (const f of files) {
    mkdirSync(dirname(join(PROJECT_DIR, f.path)), { recursive: true });
    writeFileSync(join(PROJECT_DIR, f.path), f.content);
  }
  ok(`${files.map((f) => f.path).join(", ") || "Nothing"} written (region ${hostRegion})`);
  // What the host asks of the Next.js configuration (an image's standalone output), written
  // inside the existing config object; what cannot be written is said, never a failure.
  const nc = applyNextConfig(PROJECT_DIR, rt.nextConfig);
  if (nc.state === "written" || nc.state === "current") ok(`${nc.file}: the build ${st.displayName} asks for is set`);
  else if (nc.state === "review") warn(`HOST_NEXT_CONFIG_REVIEW: ${nc.reason}`);
  // What the host itself loads on the site (the host's toolbar on previews), in the reported part of
  // the site's Content-Security-Policy, which setup-security.mjs has just written.
  if (st.module.meta?.csp) {
    const csp = addCspSources(PROJECT_DIR, `host-${st.provider}`, st.module.meta.csp);
    if (csp.state === "written" || csp.state === "current") ok(`${csp.file}: the Content-Security-Policy lets ${st.displayName}'s own scripts through`);
    else warn(`CSP_REVIEW: ${csp.reason ?? csp.state}`);
  }
  // The pnpm the host's image installs the project with: this machine's, which made the lockfile.
  if (rt.pinPackageManager) {
    const pm = pinPackageManager(PROJECT_DIR);
    if (pm.state === "written" || pm.state === "current") ok(`package.json: the image installs with ${pm.value}, the version that made the lockfile`);
    else warn(`HOST_PACKAGE_MANAGER_REVIEW: ${pm.reason}`);
  }
}

// ─── workspace-root/.claude/launch.json (Claude Preview MCP) ─────────
// Pre-registers this project in the Claude Preview MCP launch config so
// the "Tu veux que je lance l'aperçu ?" prompt at the end of bootstrap
// works immediately, without the MCP probing for ~30s.
//
// ⚠️ CRITICAL: the MCP reads launch.json from the WORKSPACE ROOT (where
// Claude Code was launched), NOT from the individual project subfolder.
// On the user's machine, projects live in C:\DEV\<name>\ and Claude Code
// is launched from C:\DEV\ → the canonical launch.json is at
// C:\DEV\.claude\launch.json (not C:\DEV\<name>\.claude\launch.json,
// which would be invisible to the MCP).
//
// This function:
//   1. Resolves the workspace root by walking UP from PROJECT_DIR looking
//      for an existing .claude/launch.json. If found, that's the workspace.
//      If not, fall back to dirname(PROJECT_DIR) and create one there.
//   2. Reads the existing config (or initializes a new one).
//   3. Adds/updates an entry for this project, using:
//        - cwd: relative path from workspace root (required by recent MCP)
//        - runtimeExecutable: "cmd" on Windows (+ /c pnpm dev), "pnpm" elsewhere
//        - autoPort: true (graceful fallback if 3000 is busy)
//   4. Preserves all other projects' entries (append-only behavior).
function launchJsonConfig() {
  // Walk up from PROJECT_DIR looking for an existing workspace launch.json
  let workspaceRoot = dirname(PROJECT_DIR);
  let probe = workspaceRoot;
  const home = homedir();
  for (let depth = 0; depth < 6; depth++) {
    const candidate = join(probe, ".claude", "launch.json");
    if (existsSync(candidate)) {
      workspaceRoot = probe;
      break;
    }
    if (probe === home || dirname(probe) === probe) break; // hit home or fs root
    probe = dirname(probe);
  }

  const launchPath = join(workspaceRoot, ".claude", "launch.json");
  const projectName = basename(PROJECT_DIR);
  const cwdRelative = relative(workspaceRoot, PROJECT_DIR).split("\\").join("/");

  log(`Registering project in ${launchPath} (cwd: ${cwdRelative})`);

  // Read existing or initialize
  let config = { version: "0.0.1", configurations: [] };
  if (existsSync(launchPath)) {
    try {
      const parsed = JSON.parse(readFileSync(launchPath, "utf8"));
      if (parsed && typeof parsed === "object") {
        config = {
          version: parsed.version || "0.0.1",
          configurations: Array.isArray(parsed.configurations) ? parsed.configurations : [],
        };
      }
    } catch (e) {
      warn(`Existing launch.json is corrupted (${e.message}). Backing up to launch.json.bak and starting fresh.`);
      writeFileSync(launchPath + ".bak", readFileSync(launchPath, "utf8"));
    }
  } else {
    mkdirSync(dirname(launchPath), { recursive: true });
  }

  // Build the entry for this project (platform-aware runtime)
  const isWindows = platform() === "win32";
  const entry = {
    name: projectName,
    runtimeExecutable: isWindows ? "cmd" : "pnpm",
    runtimeArgs: isWindows ? ["/c", "pnpm dev"] : ["dev"],
    cwd: cwdRelative,
    port: 3000,
    autoPort: true,
  };

  // Replace existing entry with the same name, OR append
  const idx = config.configurations.findIndex((c) => c.name === projectName);
  if (idx >= 0) {
    config.configurations[idx] = entry;
  } else {
    config.configurations.push(entry);
  }

  writeFileSync(launchPath, JSON.stringify(config, null, 2) + "\n");
  ok(`Project '${projectName}' registered in workspace launch.json`);

  // Also write a project-local launch.json so the preview works when the
  // user launches Claude Code directly from the project dir (instead of
  // from the workspace root). The two files never conflict - the MCP only
  // reads one based on where Claude Code was started.
  //
  // Project-local entry uses cwd: "." since the workspace root IS the
  // project itself in that case.
  const projectLocalPath = join(PROJECT_DIR, ".claude", "launch.json");
  mkdirSync(dirname(projectLocalPath), { recursive: true });
  const projectLocalConfig = {
    version: "0.0.1",
    configurations: [
      {
        name: projectName,
        runtimeExecutable: isWindows ? "cmd" : "pnpm",
        runtimeArgs: isWindows ? ["/c", "pnpm dev"] : ["dev"],
        cwd: ".",
        port: 3000,
        autoPort: true,
      },
    ],
  };
  writeFileSync(projectLocalPath, JSON.stringify(projectLocalConfig, null, 2) + "\n");
  ok(`Project-local launch.json also written (for direct project launches)`);
}

// ─── Step 10c: privacy policy page + seed subprocessors registry ──────
// Writes a data-driven privacy policy page that renders from
// src/lib/subprocessors.ts. Then seeds that registry with the site's host - always
// present - its entry written by the host module for the region decided at preflight. As /add-* skills introduce new
// third-party data processors, each one calls _update-privacy-policy to
// add itself to the registry. The page picks up changes automatically,
// no template re-rendering needed.
//
// If /add-i18n is invoked later, the page must be moved under [locale]/
// alongside page/layout/not-found (add-i18n's SKILL.md handles this).
async function privacyPolicy() {
  log("Writing privacy policy page + seeding subprocessors registry");

  const pageDir = join(PROJECT_DIR, "src/app/politique-de-confidentialite");
  mkdirSync(pageDir, { recursive: true });
  const today = new Date().toISOString().slice(0, 10);
  writeFileSync(
    join(pageDir, "page.tsx"),
    render("privacy-policy/plain.tsx", {
      PROJECT_NAME: name,
      LAST_UPDATED: today,
      // Filled at /bootstrap's "Legal pages" step (7b.3) with the publisher and the contact address
      // the person gives; until then, the project's name and the example address (/rgpd-audit flags it).
      CONTROLLER: name,
      CONTACT_EMAIL: "contact@example.com",
    }),
  );

  // Seed the registry with the host, through its facade (the registry's own script writes it,
  // and also creates src/lib/subprocessors.json and the typed TS wrapper).
  const st = await host();
  const r = await hostCli(["subprocessor", "--region", hostRegion, "--apply", "--project-dir", PROJECT_DIR]);
  if (r.code !== 0) fail(`The privacy registry could not be seeded with ${st.displayName}: ${r.out.error}`);

  ok(`Privacy policy page + ${st.displayName} subprocessor written (region ${hostRegion})`);
}

// ─── Step 11: initial commit ──────────────────────────────────────────
function commit() {
  log("Creating initial commit");
  run("git add -A", PROJECT_DIR);
  // If there's nothing to commit (T3's initial commit already captured everything,
  // unlikely given we changed a lot), git commit exits 1. Allow that.
  const res = capture("git diff --cached --quiet", PROJECT_DIR);
  if (res.status === 0) {
    ok("Nothing to commit (already clean)");
    return;
  }
  run(
    ["git", "commit", "-m", '"chore: initial scaffold + security + SEO"'].join(" "),
    PROJECT_DIR,
  );
  ok("Commit done");
}

// ─── Step 10: the repository, at the forge, and the first push ────────
// Created EMPTY through the forge's facade, in the account signed in (a person's own), private
// unless --public, to receive this folder's history; pushed to the address the forge gives
// (never composed), then read back: the default branch must be at the commit just pushed.
// Recorded in the project's manifest under the contract's neutral kind.
async function createRepo() {
  if (noForge) {
    log(`No repository at a forge (${noForge}): the project lives in this machine's git`);
    return;
  }
  const fg = await forge();
  log(`Creating the repository at ${fg.displayName} (${visibility})`);
  let made;
  try {
    made = await fg.module.createRepository({ owner: forgeAccount, name, private: visibility !== "public", description: "", empty: true });
  } catch (e) {
    fail(`The repository could not be created at ${fg.displayName}: ${said(e)}`);
  }
  if (!made.created) {
    fail(`REPO_EXISTS: ${made.repo.repo} already exists at ${fg.displayName}; nothing was pushed to it. Pick another --name (the name guard of Step 1b lists the account's repositories), or remove that repository by hand first.`);
  }
  repository = made.repo;
  if (!repository.remote) fail(`${fg.displayName} gave no push address for ${repository.repo}: nothing was pushed.`);
  run(["git", "remote", "add", "origin", repository.remote].join(" "), PROJECT_DIR);
  run("git push -u origin HEAD", PROJECT_DIR);
  const pushed = capture("git rev-parse HEAD", PROJECT_DIR).stdout.trim();
  const branchName = capture("git rev-parse --abbrev-ref HEAD", PROJECT_DIR).stdout.trim();
  // A forge can show a push a moment after it accepted it (bench of 08/11/2026, a self-hosted forge: the
  // branch read right after the push was not at the commit yet, and was a few seconds later). It is
  // read again for about half a minute before the push is said not done.
  let back = null;
  let unread = null;
  for (const wait of [0, 2, 4, 8, 15]) {
    if (wait) await new Promise((done) => setTimeout(done, wait * 1000));
    try {
      back = await fg.module.branch(repository.repo, branchName);
      unread = null;
    } catch (e) {
      unread = e;
    }
    if (back?.sha === pushed) break;
  }
  if (unread && back?.sha !== pushed) fail(`The push to ${repository.repo} could not be read back at ${fg.displayName}: ${said(unread)}`);
  if (back?.sha !== pushed) fail(`${branchName} of ${repository.repo} was not read back at the commit just pushed (${pushed.slice(0, 8)}): the push is not said done.`);
  const recorded = spawnSync(process.execPath, [join(__dirname, "manifest", "manifest.mjs"), "add", "--project-dir", PROJECT_DIR, "--kind", "repository", "--name", repository.repo, "--field", `provider=${fg.provider}`, "--field", `url=${repository.url}`, "--added-by", "bootstrap"], { encoding: "utf8", windowsHide: true });
  if (recorded.status !== 0) warn(`The repository is not recorded in the project's manifest (${String(recorded.stdout || recorded.stderr).trim().slice(0, 200)}): /delete-project will find it from the folder.`);
  ok(`Repository created, first push read back: ${repository.url}`);
}

// ─── Step 11: the site, created at its host ──────────────────────────
// Created through the host facade (host.mjs create), in the space settled here, with the
// region decided at preflight, and recorded in the project's manifest (rule 10). Then the
// folder is linked to THAT site, so that the host's own tool acts on it (and on no other).
//
// The space, most explicit first: the --scope the caller passed (the SKILL, after asking the
// user), then the one the facade settles on its own (the space the project's stack names, the
// host tool's current one, or the only one there is), then the one shared by the neighbouring
// projects' links. Picking between a personal space and a company's is the user's call: the
// script does not guess, it stops with HOST_SPACE_AMBIGUOUS and the list.

/** The space the already-linked projects next to this one share, if they agree (80%). */
function siblingSpace(st) {
  if (typeof st.module.localLink !== "function") return null;
  let entries;
  try {
    entries = readdirSync(CWD, { withFileTypes: true });
  } catch {
    return null;
  }
  const counts = new Map();
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === name) continue;
    const link = st.module.localLink(join(CWD, entry.name));
    if (link?.scope) counts.set(link.scope, (counts.get(link.scope) ?? 0) + 1);
  }
  // A dominant majority is a real signal (a user who keeps one project in a side space has not
  // changed where the rest of their work lives), but a split neighbourhood is exactly the
  // ambiguity to hand back rather than settle here.
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  if (total === 0) return null;
  if (total < 3) return counts.size === 1 ? [...counts.keys()][0] : null;
  const [topId, topCount] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return topCount / total >= 0.8 ? topId : null;
}

/** The project's stack names the space its site lives in: the facade then creates there. */
function recordSpace(provider, space) {
  const file = join(PROJECT_DIR, ".hypervibe", "stack.json");
  let stack = {};
  try {
    if (existsSync(file)) stack = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    stack = {};
  }
  const current = typeof stack.host === "object" && stack.host ? stack.host : {};
  stack.host = { ...current, provider, scope: space };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(stack, null, 2)}\n`);
}

async function createSite() {
  let st = await host();
  log(`Creating the site at ${st.displayName}`);
  let s;
  try {
    s = await st.module.scope();
  } catch (e) {
    fail(`The spaces of the ${st.displayName} account could not be read: ${said(e)}`);
  }
  const label = (c) => c.name ?? c.slug ?? c.id ?? "personal space";
  const available = s.candidates.map((c) => `${label(c)} (${c.id ?? "personal"})`).join(", ");
  let picked = null;
  let source = null;
  if (scopeArg) {
    picked = s.candidates.find((c) => [c.id, c.name, c.slug].includes(scopeArg)) ?? null;
    if (!picked) fail(`HOST_SPACE_UNKNOWN: "${scopeArg}" is not a space of this ${st.displayName} account. Available: ${available}`);
    source = "the caller";
  } else if (s.chosen) {
    picked = s;
    source = s.source;
  } else {
    const shared = siblingSpace(st);
    picked = shared ? s.candidates.find((c) => c.id === shared) ?? null : null;
    source = "the neighbouring projects";
  }
  if (!picked) {
    fail(
      `HOST_SPACE_AMBIGUOUS: this ${st.displayName} account has several spaces and none of them could be ` +
        `settled automatically. Re-run this script from a fresh folder with --scope <name> once the user ` +
        `has picked one. Available: ${available}`,
    );
  }
  if (picked.id === null && !(s.chosen && s.id === null)) {
    fail(`HOST_SPACE_PERSONAL: the personal space can only be picked when it is the host tool's current one. Available: ${available}`);
  }
  if (picked.id) {
    recordSpace(st.provider, picked.id);
    hostSt = null;
    st = await host();
  }
  log(`  space: ${label(picked)} (from ${source}), region ${hostRegion}`);

  const created = await hostCli(["create", "--name", name, "--region", hostRegion, "--project-dir", PROJECT_DIR]);
  if (created.code !== 0) fail(`The site could not be created at ${st.displayName}: ${created.out.error}${created.out.procedure ? ` (procedure: ${created.out.procedure})` : ""}`);
  if (!created.out.created) {
    fail(
      `HOST_SITE_EXISTS: a site named "${name}" already exists in the space ${label(picked)} at ${st.displayName}: ` +
        "nothing was linked to it. Pick another name, or delete that site first.",
    );
  }
  hostApp = created.out.app;
  // The link the host's own tool reads in the folder, for a host that has one: the manifest is
  // enough for the others (their tool never acts on a folder).
  const linkable = typeof st.module.linkFolder === "function";
  if (linkable) {
    try {
      await st.module.linkFolder(hostApp, PROJECT_DIR);
    } catch (e) {
      fail(`The site was created, but the folder could not be linked to it: ${said(e)}`);
    }
  }
  ok(`Site created at ${st.displayName} (space ${label(picked)}, region ${created.out.region ?? hostRegion}), recorded in the manifest (${created.out.manifest})${linkable ? ", folder linked" : ""}`);
  await settleClock();
}

// The clock the project's scheduled tasks and backups run on. When nobody chose one, the clock
// that works with the same account as the site just created is written in the project's manifest
// (clock.mjs settle): it is the project's own choice from then on, whatever is chosen elsewhere
// later. Nothing is asked of a provider. Never fatal: without it the project runs on the clock
// chosen elsewhere, or on the stack's fallback.
let clockTaken = null;

async function settleClock() {
  const r = await clockCli(["settle", "--project-dir", PROJECT_DIR]);
  if (r.code !== 0) {
    warn(
      `CLOCK_NOT_SETTLED: the clock this project's scheduled tasks and backups run on could not be settled (${r.out.error}). ` +
        "Nothing was written. Claude: follow the CLOCK_NOT_SETTLED procedure in the bootstrap SKILL (Step 3) before any skill registers a task or a backup.",
    );
    return;
  }
  if (!r.out.recorded) return;
  clockTaken = r.out;
  ok(`Scheduled tasks and backups: at ${r.out.displayName}, the same account as the site (recorded in the project's stack)`);
}

// ─── Step 11b: the repository, linked to the site (auto-deploy wiring) ──
// Creating the site does not link the forge's repository: without it, pushes do not deploy.
// Linking explicitly here surfaces a missing integration (the host's application absent from
// the user's forge account, or given selected repositories only) in seconds instead of after a
// long poll at the very end, and verifyAutoDeploy() then merely confirms it. The link is read
// back at the host: one the host does not show is not made.
let gitConnectOk = false;

async function connectRepo() {
  const st = await host();
  if (await throughChain()) {
    // Nothing to link: the repository's automation is this host's only way to deploy, and it is
    // put in place with the first deployment (deploySite), once the values are there.
    log(`${st.displayName} deploys only through the repository's automation: it is put in place with the first deployment`);
    return;
  }
  if (st.selfBuilds) {
    // Nothing to link either: a deployment is a command of the harness, never a push.
    log(`${st.displayName} builds the site itself, started from this machine: nothing to link, a push does not deploy`);
    return;
  }
  log(`Linking the repository to the site at ${st.displayName} (auto-deploy)`);
  if (typeof st.module.connectRepository !== "function") {
    warn(`HOST_REPO_CONNECT_UNSUPPORTED: ${st.displayName} deploys from the forge's CI, not from its own integration: nothing to link here.`);
    return;
  }
  // The forge contract's ONE analysis of the address (a dot kept in a name: a project named after
  // its domain was linked to nothing).
  const m = parseRemote(capture("git remote get-url origin", PROJECT_DIR).stdout?.trim() || "");
  try {
    const r = await st.module.connectRepository(hostApp, m ? { owner: m.owner, name: m.name } : {});
    gitConnectOk = r.connected === true;
    ok(`Repository linked${r.repo ? ` (${r.repo})` : ""} - pushes will deploy`);
  } catch (e) {
    // Non-fatal: the first deploy goes from the folder. Claude handles the integration with the
    // user at SKILL Step 3, then links again.
    warn(
      `HOST_REPO_CONNECT_FAILED: the repository could not be linked to the site at ${st.displayName} (${said(e)}). ` +
        "Typical causes: the host's application is not installed on the user's forge account, or it is " +
        "restricted to selected repositories that do not include this brand-new repo. The bootstrap continues " +
        "(the first deploy goes from the folder), but future `git push` will NOT deploy until this is fixed. " +
        "Claude: follow the HOST_AUTODEPLOY_MISSING procedure in the bootstrap SKILL (Step 3).",
    );
  }
}

// ─── Step 14: push placeholder env vars ───────────────────────────────
function pushEnvVars() {
  log("Generating env vars + pushing to .env and the site's host");
  // T3 with `--trpc --drizzle --appRouter --dbProvider postgres` (no --nextAuth)
  // only requires DATABASE_URL in src/env.js. NextAuth-related vars (AUTH_SECRET,
  // AUTH_DISCORD_*) are not scaffolded - /add-auth pushes real ones later when the
  // user opts into auth. Keeping the placeholder set minimal:
  //   - DATABASE_URL: syntactically-valid postgres URL so Drizzle's z.string().url()
  //     validation passes at build time without ever opening a connection.
  //   - NEXT_PUBLIC_APP_URL: localhost for development. Production and preview get the
  //     site's address once the host has given it (fixAppUrl, after the first deployment):
  //     an address composed from the project's name may be another site's. Until then the
  //     app's own fallback (localhost) is used, and nothing fails without the variable.
  const dbPlaceholder = "postgresql://placeholder:placeholder@localhost:5432/placeholder";
  const localUrl = "http://localhost:3000";

  // DATABASE_URL: no NEXT_PUBLIC_ prefix → push-env-vars defaults to production+preview
  // (dev untouched, replaced later by /add-db with the real connection).
  runSibling("push-env-vars.mjs", [`"DATABASE_URL=${dbPlaceholder}"`]);
  runSibling("push-env-vars.mjs", [
    "--target=development",
    `"NEXT_PUBLIC_APP_URL=${localUrl}"`,
  ]);

  ok("Env vars written locally + pushed to the site's host (DATABASE_URL, NEXT_PUBLIC_APP_URL for development)");
}

// ─── Step 13: local build (gate) ──────────────────────────────────────
function localBuild() {
  if (skipLocalBuild) {
    log("Local build skipped (--skip-local-build): the host builds the first deploy remotely");
    return;
  }
  log("Local build (pnpm build) - gate before deploy");
  const res = run("pnpm build", PROJECT_DIR, { allowFail: true });
  if (res.status !== 0) {
    // Through fail(), like every other step: the handoff banner says "Failed at: localBuild", which
    // the skill's watcher waits for (final review, 3.16: it ran until its own timeout).
    fail(
      `Local build failed: read the error above. The partial state is on disk at ${PROJECT_DIR}. ` +
        "Deployment NOT attempted. Fix the issue, then either re-run this script in a fresh directory, or let Claude take over from here manually.",
    );
  }
  ok("Local build passed");
}

// ─── Step 16: the first production deployment ────────────────────────
// From the repository when it is linked (the pushed commit), else from the folder, through
// the host facade; then THAT deployment is followed by its identifier until it is ready (rule 7),
// and the site's address is read at the host (rule 5): never composed from the project's name,
// which may be another site's when the host suffixes a name already taken.
let deployedUrl = null;

async function deploySite() {
  if (skipDeploy) {
    log("--skip-deploy was passed; stopping before the first deployment.");
    return;
  }
  const st = await host();
  if (await throughChain()) return deployThroughChain(st);
  if (st.selfBuilds) {
    deployedUrl = await deployFromHere(st, "the first deployment");
    ok(`Deployed to production, built at ${st.displayName}: ${deployedUrl ?? "(address unknown)"}`);
    return;
  }
  log(`Deploying to ${st.displayName} production`);
  const branch = capture("git rev-parse --abbrev-ref HEAD", PROJECT_DIR).stdout?.trim() || "main";
  let d;
  try {
    d = await st.module.deploy(hostApp, { environment: "production", ref: gitConnectOk ? branch : undefined, folder: PROJECT_DIR });
  } catch (e) {
    fail(`The first deployment could not start: ${said(e)}`);
  }
  let w;
  try {
    w = await st.module.waitFor(hostApp, { id: d.id, environment: "production", timeoutSeconds: 900 });
  } catch (e) {
    fail(`The first deployment could not be followed: ${said(e)}`);
  }
  if (w.state !== "ready") {
    fail(`The first deployment ended ${w.state}${w.reason ? ` (${w.reason})` : ""}${w.logUrl ? `: ${w.logUrl}` : ""}`);
  }
  try {
    deployedUrl = (await st.module.address(hostApp, { environment: "production" })).url;
  } catch (e) {
    deployedUrl = w.url ?? d.url ?? null;
    warn(`The site's production address could not be read at the host (${said(e)}): the deployment's own address is used for the smoke test.`);
  }
  ok(`Deployed to production: ${deployedUrl ?? "(address unknown)"}`);
}

// The first deployment of a host that deploys only through the repository's automation (an image
// the forge's CI builds): the chain put in place by setup-ci.mjs (a key limited to the site in the
// repository's secrets, the workflows and the host's script in the folder, the Next.js
// configuration the image needs), committed and pushed, then THIS commit followed through the
// forge (rule 7: wait-deploy.mjs, which says at once a run that failed), and the address read at
// the host (rule 5). The values are already at the host (pushEnvVars): the CI reads them there.
// Two builds follow each other (this one, then verifyAutoDeploy's): each takes a few minutes.
const CHAIN_DEPLOY_SECONDS = 1500;

// A deployment built at the host by a task started from this machine (meta.selfBuild): the commit
// at HEAD is sent as its archive (never the working tree), the task installs, builds and pushes
// the image, the site receives it. What it costs and how long it takes are said BEFORE it starts
// (the module's own words, dated), each step is said as it ends, and a failure comes with the end
// of what the failing command printed and the gesture that follows.
async function deployFromHere(st, what) {
  const facts = st.module.meta.selfBuild ?? {};
  log(`Building the site at ${st.displayName}, from this machine (${what})`);
  if (facts.estimate?.minutes) console.log(`  ⏱  expect ${facts.estimate.minutes[0]} to ${facts.estimate.minutes[1]} minutes (${facts.estimate.measured})`);
  if (facts.cost?.perBuild) console.log(`  💶 ${facts.cost.perBuild}`);
  let d;
  try {
    d = await st.module.deploy(hostApp, { environment: "production", folder: PROJECT_DIR });
  } catch (e) {
    fail(`${what} could not start: ${said(e)}`);
  }
  let w;
  try {
    w = await st.module.waitFor(hostApp, { id: d.id, environment: "production", timeoutSeconds: CHAIN_DEPLOY_SECONDS, onProgress: (line) => console.log(`  · ${line}`) });
  } catch (e) {
    fail(`${what} could not be followed: ${said(e)}`);
  }
  if (w.state !== "ready") {
    fail(
      `HOST_BUILD_FAILED: ${what} ended ${w.state}${w.step ? ` at the step "${w.step}"` : ""}${w.reason ? `: ${w.reason}` : ""}.` +
        `${w.output ? `\nThe end of what it printed:\n${w.output}\n` : " "}` +
        `${w.next ? `What to do: ${w.next}.` : ""} To deploy again: host.mjs deploy, then host.mjs wait --id <the id it gives> (the site, its values and its repository are in place).`,
    );
  }
  if (w.resized) warn(`HOST_BUILD_RESIZED: the build lacked memory at ${w.resized.from} MB and was started again with ${w.resized.to} MB: this site's later deployments start at that size (they cost about twice as much per minute).`);
  try {
    return (await st.module.address(hostApp, { environment: "production" })).url;
  } catch (e) {
    warn(`The site's production address could not be read at the host (${said(e)}): the deployment's own address is used for the smoke test.`);
    return w.url ?? null;
  }
}

async function deployThroughChain(st) {
  log(`Putting in place the repository's automation, the only way ${st.displayName} deploys`);
  const res = capture(`node "${join(__dirname, "setup-ci.mjs")}" apply --project-dir "${PROJECT_DIR}"`, PROJECT_DIR);
  let out = null;
  try {
    out = JSON.parse(res.stdout || "null");
  } catch {
    out = null;
  }
  if (res.status === EXIT.NOT_CONFIGURED && out?.key === "needed") {
    const file = out.window?.file ?? ".env.ci-key";
    fail(
      `HOST_CI_KEY_NEEDED: the key of ${st.displayName} on this machine cannot make the site's own key (${out.why}). Nothing was changed. ` +
        (out.rightsProcedure ? `Either give that key the rights it lacks (${out.rightsProcedure}) and run setup-ci.mjs apply again, or make` : "The person makes") +
        ` the site's key by hand (${out.procedure ?? "the host's setup sheet"}${out.keyName ? `, named ${out.keyName}` : ""}${out.keysPage ? `, at ${out.keysPage}` : ""}) ` +
        `and types it in the masked window (collect-env --keys "${out.window?.keys ?? "HOST_TOKEN:secret"}" --file ${file}), then ` +
        `setup-ci.mjs apply --key-file ${file}. Then a commit and a push of what it wrote, and the deployment followed (wait-deploy.mjs). ` +
        "Claude: follow the HOST_CI_KEY_NEEDED procedure of the bootstrap SKILL.",
    );
  }
  if (res.status !== 0 || !out?.ok) {
    fail(`The repository's automation could not be put in place: ${out?.error ?? String(res.stderr || "no answer").trim()}${out?.procedure ? ` (procedure: ${out.procedure})` : ""}`);
  }
  if (out.review?.length) {
    warn(`HOST_CHAIN_REVIEW: ${out.review.join(", ")} not written by the harness (see \`setup-ci.mjs status\` in the project): the image may not build until it is.`);
  }
  const files = out.commit ?? [];
  ok(`Automation in place (the site's own key: ${out.key}${files.length ? `; ${files.join(", ")}` : ""})`);
  // A host that caps the life of its keys: the day the site's key expires goes on the clock, as
  // _setup-ci-deploy does it (its Step 3b). Without it, every deployment through the repository
  // stops that day without a word (final review, 3.3). Said for the skill, which registers it.
  if (out.keyExpiresAt) {
    warn(`HOST_CI_KEY_EXPIRES: ${out.keyExpiresAt}: the site's key the repository deploys with expires that day (${st.displayName} caps the life of its keys). Claude: put the reminder on the clock (bootstrap SKILL, HOST_CI_KEY_EXPIRES).`);
  }
  if (files.length) {
    run(["git", "add", "--", ...files.map((f) => `"${f}"`)].join(" "), PROJECT_DIR);
    run(["git", "commit", "-m", '"chore: deploy through the repository automation"'].join(" "), PROJECT_DIR);
  } else {
    run(["git", "commit", "--allow-empty", "-m", '"chore: first deployment"'].join(" "), PROJECT_DIR);
  }
  run("git push", PROJECT_DIR);
  const sha = capture("git rev-parse HEAD", PROJECT_DIR).stdout?.trim() || "";
  log(`Following the first deployment (commit ${sha.slice(0, 8)}): the repository's automation builds the image, then ${st.displayName} runs it`);
  const w = await waitDeploy({ projectDir: PROJECT_DIR, target: "production", sha, timeoutSeconds: CHAIN_DEPLOY_SECONDS });
  if (w.out.status !== "ready") {
    fail(`The first deployment ended ${w.out.status}${w.out.reason ? ` (${w.out.reason})` : ""}${w.out.deployment?.inspectorUrl ? `: ${w.out.deployment.inspectorUrl}` : ""}`);
  }
  try {
    deployedUrl = (await st.module.address(hostApp, { environment: "production" })).url;
  } catch (e) {
    deployedUrl = w.out.deployment?.url ?? null;
    warn(`The site's production address could not be read at the host (${said(e)}): the run's own address is used for the smoke test.`);
  }
  ok(`Deployed to production through the repository's automation: ${deployedUrl ?? "(address unknown)"}`);
}

// ─── Step 17: smoke test the live deployment ──────────────────────────
// Curl the site's address with retry (a host can take 30-90s to serve the first
// deploy of a fresh site), check HTTP 200 and that the project name appears in
// the rendered HTML - proves the page rendered our code, not the host's default
// landing page.
async function smokeTest() {
  if (skipDeploy) {
    log("--skip-deploy was passed; skipping smoke test too.");
    return;
  }
  if (!deployedUrl) {
    warn("Smoke test skipped: the site's address is unknown (see the deployment step).");
    return;
  }
  const url = deployedUrl;
  log(`Smoke-testing ${url}`);

  const MAX_ATTEMPTS = 8;
  const DELAY_MS = 8000;
  let lastStatus = null;
  let lastBody = "";

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(url, { redirect: "follow" });
      lastStatus = res.status;
      if (res.status === 200) {
        lastBody = await res.text();
        if (lastBody.includes(name)) {
          ok(`HTTP 200 + project name "${name}" present in HTML (attempt ${attempt}/${MAX_ATTEMPTS})`);
          return;
        }
        lastStatus = `200 but body missing "${name}" (likely the host's propagation page)`;
      }
    } catch (e) {
      lastStatus = `network error: ${e.message}`;
    }

    if (attempt < MAX_ATTEMPTS) {
      log(`  attempt ${attempt}/${MAX_ATTEMPTS}: ${lastStatus} - waiting ${DELAY_MS / 1000}s`);
      await new Promise((r) => setTimeout(r, DELAY_MS));
    }
  }

  // Never converged - non-blocking warn, the deploy itself succeeded.
  warn(
    `Smoke test inconclusive after ${MAX_ATTEMPTS} attempts: last status was ${lastStatus}. ` +
      `The deploy command succeeded but ${url} isn't serving the expected content. ` +
      "Claude should investigate (DNS propagation, build error post-deploy, wrong project URL).",
  );
}

// ─── Step 18: NEXT_PUBLIC_APP_URL, the address the host gave ─────────
// Pushed for production + preview now that the host has given the site's address:
// verifyAutoDeploy's empty commit + push then triggers the NEXT deployment, which bakes it
// into the client bundle (NEXT_PUBLIC_* is bundled at build time). The first deployment used
// the app's own fallback in the meantime. The local .env is left as it is (--no-local): it keeps
// the development address (step 14), so that a test run on this machine (a test payment, a reset
// link) comes back to this machine, never to the site online (decision 3 of the pass before lot 9).
function fixAppUrl() {
  if (skipDeploy) {
    log("--skip-deploy was passed; skipping NEXT_PUBLIC_APP_URL.");
    return;
  }
  if (!deployedUrl) {
    warn("NEXT_PUBLIC_APP_URL not set for production: the site's address is unknown. Set it once the address is known (_push-env-vars).");
    return;
  }
  log(`Setting NEXT_PUBLIC_APP_URL to the site's address: ${deployedUrl}`);
  runSibling("push-env-vars.mjs", [
    "--target=production,preview",
    "--no-local",
    `"NEXT_PUBLIC_APP_URL=${deployedUrl}"`,
  ]);
  ok(`NEXT_PUBLIC_APP_URL set to ${deployedUrl} (baked into the next build)`);
}

// ─── Step 19: does a push deploy? ────────────────────────────────────
// Push an empty commit and ask the host for a deployment of THAT commit (rule 7). If none comes,
// the integration between the forge and the host is missing and the user will need to authorize
// it. Non-blocking: adds a structured warning to the handoff banner so Claude can guide the user.
async function verifyAutoDeploy() {
  if (skipDeploy) {
    log("--skip-deploy was passed; skipping auto-deploy verification.");
    return;
  }
  const st = await host();
  if (await throughChain()) {
    // The first deployment was already a push through the repository's automation: this second
    // one builds the site's address (NEXT_PUBLIC_APP_URL, fixAppUrl) into the pages it serves.
    log(`Redeploying through the repository's automation, so that the site's address is built into its pages`);
    run(["git", "commit", "--allow-empty", "-m", '"chore: build the site address into its pages"'].join(" "), PROJECT_DIR);
    run("git push", PROJECT_DIR);
    const sha = capture("git rev-parse HEAD", PROJECT_DIR).stdout?.trim() || "";
    const w = await waitDeploy({ projectDir: PROJECT_DIR, target: "production", sha, timeoutSeconds: CHAIN_DEPLOY_SECONDS });
    if (w.out.status === "ready") {
      ok(`Redeployed (commit ${sha.slice(0, 8)}): every push to main deploys through the repository's automation`);
    } else {
      warn(
        `HOST_REDEPLOY_FAILED: the redeployment of commit ${sha.slice(0, 8)} ended ${w.out.status}${w.out.reason ? ` (${w.out.reason})` : ""}` +
          `${w.out.deployment?.inspectorUrl ? `: ${w.out.deployment.inspectorUrl}` : ""}. The first deployment keeps serving; Claude should read the run.`,
      );
    }
    return;
  }
  if (st.selfBuilds) {
    // No push deploys here: the second deployment is the harness's own command again, so that the
    // site's address (NEXT_PUBLIC_APP_URL, fixAppUrl) is built into the pages it serves. With a
    // forge, the commit goes there too: a plain copy of the code.
    run(["git", "commit", "--allow-empty", "-m", '"chore: build the site address into its pages"'].join(" "), PROJECT_DIR);
    if (!noForge) run("git push", PROJECT_DIR);
    await deployFromHere(st, "the redeployment that builds the site's address into its pages");
    ok(`Redeployed: a deployment is a command of the harness (host.mjs deploy), never a push`);
    return;
  }
  log(`Verifying that a push deploys at ${st.displayName}`);

  // Empty commit + push to trigger the integration (if linked).
  run(
    ["git", "commit", "--allow-empty", "-m", '"chore: verify auto-deploy"'].join(" "),
    PROJECT_DIR,
  );
  run("git push", PROJECT_DIR);
  const sha = capture("git rev-parse HEAD", PROJECT_DIR).stdout?.trim() || "";

  // The host's webhook can take 30-120s on the FIRST push to a freshly linked site (cold start,
  // the forge application's propagation, a build queue under load): a wide window avoids a false
  // alarm, and even an unconfirmed link gets a real chance (it often works anyway).
  const seconds = gitConnectOk ? 150 : 100;
  let w;
  try {
    w = await st.module.waitFor(hostApp, { sha, environment: "production", timeoutSeconds: seconds });
  } catch (e) {
    warn(`The deployment of the push could not be followed (${said(e)}): Claude should check it in the final summary.`);
    return;
  }
  if (w.id) {
    ok(`${st.displayName} picked up the push - every push deploys (deployment ${w.state})`);
    if (w.state === "failed") warn(`The deployment of the push FAILED: ${w.logUrl ?? "see the host's dashboard"}`);
    // The push is proven to deploy, so an earlier link failure was cosmetic: retract it so the
    // handoff banner does not scare the user with a contradicted alarm.
    if (unwarn("HOST_REPO_CONNECT_FAILED") > 0) ok("Earlier repository link warning retracted - pushes are proven to deploy.");
    return;
  }
  warn(
    `HOST_AUTODEPLOY_MISSING: a \`git push\` did not trigger a deployment at ${st.displayName} within ~${seconds}s. ` +
      "The first deployment succeeded, but future pushes won't deploy until the user authorizes the host's " +
      "application on the forge. Claude should walk the user through this in the bootstrap SKILL flow. " +
      "False positives are possible if the webhook is just slow: Claude's retry in Step 3 waits again " +
      "before declaring the integration broken.",
  );
}

// ─── The site's space for the final summary ─────────────────────────
async function detectIdentities() {
  let space = "<your-space>";
  let hostName = "the host";
  try {
    const st = await host();
    hostName = st.displayName;
    const s = await st.module.scope();
    const c = s.candidates.find((x) => x.id === (hostApp?.scope ?? null));
    if (c) space = c.name ?? c.slug ?? c.id ?? space;
  } catch {/* keep the placeholder - the run still succeeded, only the hint is approximate */}
  return { space, hostName };
}

// ─── MAIN ─────────────────────────────────────────────────────────────
await step("preflight", preflight);
await step("scaffoldT3", scaffoldT3);
await step("gitattributes", gitattributes);
await step("bumpDrizzle", bumpDrizzle);
await step("cleanupDemo", cleanupDemo);
await step("eslintCli", eslintCli);
await step("healthcheck", healthcheck);
await step("shadcn", shadcn);
await step("security", security);
await step("seo", seo);
await step("notFoundPage", notFoundPage);
await step("claudeMdCore", claudeMdCore);
await step("hostRuntime", hostRuntime);
await step("launchJsonConfig", launchJsonConfig);
await step("privacyPolicy", privacyPolicy);
await step("commit", commit);
await step("createRepo", createRepo);
await step("createSite", createSite);
await step("connectRepo", connectRepo);
await step("pushEnvVars", pushEnvVars);
await step("localBuild", localBuild);
await step("deploySite", deploySite);
await step("smokeTest", smokeTest);
await step("fixAppUrl", fixAppUrl);
await step("verifyAutoDeploy", verifyAutoDeploy);

const { space, hostName } = await detectIdentities();

// A site that sleeps when nobody visits it (the default where the host bills running instances):
// said, with what keeping it awake costs, so that nobody takes a slow first visit for a failure.
async function sleepNote() {
  try {
    const st = await host();
    if (typeof st.module.alwaysOn !== "function" || !hostApp) return "";
    const s = (await st.module.limits()).sleep;
    const a = await st.module.alwaysOn(hostApp);
    if (!s || a.on) return "";
    const wake = Number.isFinite(s.wakeSeconds) ? `about ${s.wakeSeconds} s` : "a few seconds";
    return `\n   Asleep:   after ${s.afterMinutes} min without a visit (free within the host's monthly allowance), the next visitor waits ${wake} while it wakes;` +
      `\n             one instance always on: host.mjs always-on --on (${a.cost ?? s.alwaysOnCost})`;
  } catch {
    return "";
  }
}
const asleep = await sleepNote();
// Said only when the clock was taken with the site: otherwise it is the one chosen elsewhere, or
// today's, and there is nothing new to tell.
const clockNote = clockTaken ? `\n   Clock:    ${clockTaken.displayName}, taken with the site (the same account as ${clockTaken.withSite}): scheduled tasks and backups run there` : "";

console.log(`
🎉 bootstrap-init complete.

   Project:  ${PROJECT_DIR}
   Code:     ${repository?.url ?? (noForge ? "this machine's git only (no forge connected: NO_FORGE above); each deployment keeps the archive of its commit at the host" : "(UNRESOLVED - the repository's address was not read)")}
   Host:     ${hostName}, space ${space}, site ${name}
   Live:     ${deployedUrl ?? "(UNRESOLVED - the site's address was not read)"}${asleep}${clockNote}

Next: Claude takes over for the cahier-des-charges step, addon invocations
(add-db to replace the DATABASE_URL placeholder, add-auth, add-email,
add-stripe, ...), the application build, and the legal pages.
`);

dumpHandoff(true);
