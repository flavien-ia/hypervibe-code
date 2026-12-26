#!/usr/bin/env node
// Check project dependencies (DB, email, auth, etc.) with robust heuristics.
//
// Usage:
//   node check-deps.mjs <check1> [<check2> ...] [--web-dir <dir>] [--include-host]
//
// With --include-host: reads the production
// variables at the project's host, through its facade (scripts/host/host.mjs), and merges them
// into the local env map (the host's values override local on conflict; a secret the host never
// gives back never hides a local value). Needs a site recorded for the project or linked in its
// folder. Slower (network call), so opt-in.
//
// Output:
//   JSON object on stdout, one key per check requested.
//   Exit code is always 0 - the result is in the JSON, not the exit code.
//
// Supported checks:
//   db           - is a real cloud DB wired up? (not a T3 placeholder / localhost default)
//   email        - which sender, its key in the project's environment, its code in place
//   auth         - is NextAuth installed & configured? (detects admin vs users mode)
//   host         - is a site recorded for the project, or linked in its folder? (no network)
//   repository   - is the project pushed to its forge? (the origin, at a host of the project's forge)
//   i18n         - is next-intl installed? (for localized page generation)
//   stripe       - is Stripe configured? (STRIPE_SECRET_KEY non-placeholder)
//   storage      - is object storage configured? (endpoint, bucket and S3 keys; residency)
//   analytics    - is Google Analytics (GA4) configured? (NEXT_PUBLIC_GA_ID)
//   tests        - is the project equipped by /add-test? (vitest + docs/recette.md + checker)
//   zone         - is the zone host's key in place and valid, with its rights? (read by its facade,
//                  the vault first; lot 8, step 5d)
//   dark-mode    - is next-themes installed AND ThemeProvider mounted in the root layout?
//
// Example:
//   node check-deps.mjs db email auth
//   → {"db":{"ok":true,...},"email":{"ok":false,...},"auth":{"ok":true,...}}

import { readFileSync, existsSync, unlinkSync } from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";
import { EXIT } from "./stack/contract.mjs";
import { appOf, openHost, readVars } from "./host/host.mjs";
import { readProjectEnv } from "./storage/project-env.mjs";
import { resolveConnection } from "./db/connection.mjs";

const args = process.argv.slice(2);
const checks = [];
let includeHost = false;
let webDir = ".";

for (let i = 0; i < args.length; i++) {
  if (args[i] === "--web-dir" && args[i + 1]) {
    webDir = args[++i];
  } else if (args[i] === "--include-host") {
    includeHost = true;
  } else if (args[i].startsWith("--")) {
    console.error(`Unknown flag: ${args[i]}`);
    process.exit(1);
  } else {
    checks.push(args[i]);
  }
}

if (checks.length === 0) {
  console.error("Usage: check-deps.mjs <check1> [<check2> ...] [--web-dir <dir>] [--include-host]");
  // Every key of the dispatchers table below, and this list is checked against it (R7, revue finale
  // 7.18: it said "db, email" while the script knew twelve).
  console.error("Supported checks: db, email, auth, host, repository, i18n, stripe, storage, analytics, zone, dark-mode, tests");
  process.exit(1);
}

// The project's environment files (DATABASE_URL apart: checkDb reads it in the database facade's own
// order, revue finale 2.8), read by the ONE reader of the harness
// (scripts/storage/project-env.mjs, lot 8, step 6d, C4): .env < .env.development <
// .env.development.local < .env.local, at the project's root then in apps/web/ (the monorepo
// layout, where the site lives and its .env.local is written), apps/web winning. Until then this
// file read the current folder alone, and a project whose site lives in apps/web was said to have
// no email, no database and no storage.
function readMergedEnv() {
  return readProjectEnv(resolve("."));
}

// With --include-host, the production variables at the project's host, merged on top of the local
// env (they represent the "real" prod state). A secret the host never gives back is listed apart,
// never an empty value: it must not hide the local one (a database set up locally was reported
// missing).
async function readHostEnv() {
  try {
    const st = await openHost({ projectDir: process.cwd() });
    const { values, unreadable } = await readVars(st, "production");
    return { ok: true, reason: `variables de production lues chez ${st.displayName}`, vars: values, unreadable };
  } catch (e) {
    const reason = e?.code === EXIT.NOT_FOUND
      ? "aucun site inscrit au registre du projet ni relié dans son dossier"
      : `lecture chez l'hébergeur impossible: ${String(e?.message || e).slice(0, 200)}`;
    return { ok: false, reason, vars: {} };
  }
}

const localEnv = readMergedEnv();
let env = localEnv;
let hostEnvInfo = null;
if (includeHost) {
  hostEnvInfo = await readHostEnv();
  if (hostEnvInfo.ok) {
    env = { ...localEnv, ...hostEnvInfo.vars };
  }
  // If the read failed, we silently fall back to local-only - the caller can still see hostEnvInfo in the output.
}

// -----------------------------------------------------------------------------
// db check
// -----------------------------------------------------------------------------
function checkDb() {
  // DATABASE_URL in the database facade's ONE order (scripts/db/connection.mjs: the environment, .env
  // before .env.local, apps/web, the parents), never the merge of the files above, where .env.local
  // wins: /add-db judged the database by one connection while run-sql, check and schema-drift
  // reached another (revue finale, 2.8). The host's production value, when asked for, comes first.
  const url = (includeHost && hostEnvInfo?.ok ? hostEnvInfo.vars.DATABASE_URL : null) || resolveConnection({ projectDir: resolve(".") })?.url || "";
  if (!url || url.trim() === "") {
    return { ok: false, reason: "DATABASE_URL absent du .env" };
  }

  // Reject patterns that indicate a placeholder / local-only / default / non-cloud setup
  const disqualifyingPatterns = [
    { re: /@localhost:/i, label: "pointe sur localhost" },
    { re: /@127\.0\.0\.1:/i, label: "pointe sur 127.0.0.1" },
    { re: /placeholder/i, label: "contient le mot 'placeholder'" },
    { re: /\/\/postgres:postgres@/i, label: "utilise le duo postgres:postgres@ (default T3/Docker)" },
    { re: /YOUR_DB/i, label: "contient le marker 'YOUR_DB' d'un .env.example" },
    { re: /^file:/i, label: "pointe sur un fichier SQLite local (pas une DB cloud)" },
  ];

  for (const { re, label } of disqualifyingPatterns) {
    if (re.test(url)) {
      return { ok: false, reason: `DATABASE_URL ${label} → pas une vraie base cloud` };
    }
  }

  // Check a drizzle.config.ts (or .js) exists somewhere plausible
  const drizzleLocations = [
    "drizzle.config.ts",
    "drizzle.config.js",
    "apps/web/drizzle.config.ts",
    "apps/web/drizzle.config.js",
    "packages/db/drizzle.config.ts",
    "packages/db/drizzle.config.js",
  ];

  const foundDrizzle = drizzleLocations.find((p) => existsSync(resolve(p)));
  if (!foundDrizzle) {
    return { ok: false, reason: "DATABASE_URL a l'air vrai mais aucun drizzle.config.{ts,js} trouvé" };
  }

  // Extract host for a friendly reason line (everything after `@` up to the next `/` or `:`)
  const hostMatch = url.match(/@([^/:]+)/);
  const host = hostMatch ? hostMatch[1] : "inconnu";

  return {
    ok: true,
    reason: `DB cloud détectée (host: ${host}, config: ${foundDrizzle})`,
    host,
    drizzleConfig: foundDrizzle,
  };
}

// -----------------------------------------------------------------------------
// email check
// -----------------------------------------------------------------------------
// Which sender the project uses, read by the email facade (`which`: the key's variable or the
// package in the project, else the organisation's choice; several and nothing to choose between
// them is said, never one taken in silence, C27); whether its key is in the project's environment
// (`ok`: a real value, not a placeholder); and whether the sending code is in place (`wired`:
// src/server/mail.ts in the site's folder). In an organisation the administrator delivers the project's key
// before anyone writes the code, so a key present does not say the code is there (C15).
const PLACEHOLDER = [/^$/, /placeholder/i, /^your[-_]?api[-_]?key/i, /^x{3,}/i, /^[a-z]+[-_]your/i, /^changeme$/i, /^todo$/i];
function looksReal(value) {
  const v = String(value ?? "").trim();
  return v !== "" && !PLACEHOLDER.some((re) => re.test(v));
}

async function checkEmail() {
  const site = resolve(webDir);
  const wired = ["", join("apps", "web")].some((sub) => existsSync(join(site, sub, "src", "server", "mail.ts")));
  let facade;
  let w;
  try {
    facade = await import("./email/email.mjs");
    w = await facade.which({ projectDir: site });
  } catch (e) {
    return { ok: false, provider: null, wired, reason: `expéditeur illisible : ${e?.message ?? e}` };
  }
  if (w.ambiguous) {
    return { ok: false, provider: null, how: null, ambiguous: true, candidates: w.candidates, wired, reason: `le projet porte plusieurs expéditeurs (${w.candidates.join(", ")}) : à choisir, jamais en silence` };
  }
  if (!w.provider) {
    return { ok: false, provider: null, how: null, ambiguous: false, candidates: [], wired, ...(w.proposed ? { proposed: w.proposed } : {}), reason: "aucun expéditeur dans ce projet, ni choisi pour l'organisation" };
  }
  let names = [];
  let own = [];
  try {
    const { module: mod } = await facade.openEmail({ provider: w.provider, projectDir: site, credential: () => null });
    names = mod.meta?.secret?.env ?? [];
    // A project's key of several variables (A1 of the email contract, 22/11/2026: a sending
    // application of the sender): held only when every one of them is there.
    own = Array.isArray(mod.meta?.env?.projectKey) ? mod.meta.env.projectKey : [];
  } catch (e) {
    return { ok: false, provider: w.provider, how: w.how, ambiguous: false, candidates: w.candidates, wired, reason: `module d'envoi illisible : ${e?.message ?? e}` };
  }
  const keyed = (own.length > 0 && own.every((name) => looksReal(env[name]))) || names.some((name) => looksReal(env[name]));
  return {
    ok: keyed,
    provider: w.provider,
    how: w.how,
    ambiguous: false,
    candidates: w.candidates,
    wired,
    reason: keyed
      ? `${w.provider} : sa clé est dans l'environnement du projet`
      : `${w.provider} (${w.how === "project" ? "son code est dans le projet" : "le choix de l'organisation"}) : sa clé n'est pas dans l'environnement du projet`,
  };
}

// -----------------------------------------------------------------------------
// auth check
// -----------------------------------------------------------------------------
function checkAuth() {
  // Search a broad set of locations - projects use different conventions (T3, Next.js app router, better-auth, etc.)
  const basePaths = [
    "src/server/auth.ts",
    "src/server/auth/index.ts",
    "src/server/auth.config.ts",
    "src/lib/auth.ts",
    "src/lib/auth/index.ts",
    "src/auth.ts",
    "src/auth/index.ts",
    "src/app/auth.ts",
    "auth.ts",
    "auth.config.ts",
  ];
  // Also try each path prefixed with apps/web/ (monorepo case)
  const authLocations = [...basePaths, ...basePaths.map((p) => `apps/web/${p}`)];
  const authFile = authLocations.find((p) => existsSync(resolve(p)));
  if (!authFile) {
    return { ok: false, reason: "fichier auth.ts introuvable" };
  }

  // Accept AUTH_SECRET (NextAuth v5, hypervibe standard) or NEXTAUTH_SECRET (NextAuth v4 legacy)
  const secret = env.AUTH_SECRET || env.NEXTAUTH_SECRET;
  const secretVar = env.AUTH_SECRET ? "AUTH_SECRET" : env.NEXTAUTH_SECRET ? "NEXTAUTH_SECRET" : null;
  if (!secret || secret.trim() === "") {
    return { ok: false, reason: `${authFile} trouvé mais aucun secret auth dans l'env (AUTH_SECRET ou NEXTAUTH_SECRET)` };
  }
  if (/placeholder|your_/i.test(secret)) {
    return { ok: false, reason: `${authFile} trouvé mais ${secretVar} ressemble à un placeholder` };
  }

  // Infer mode from env: ADMIN_PASSWORD_HASH_* → admin mode, otherwise assume users mode
  const isAdmin = !!env.ADMIN_PASSWORD_HASH_DEV || !!env.ADMIN_PASSWORD_HASH_PROD;
  const mode = isAdmin ? "admin-credentials" : "user-credentials";

  return {
    ok: true,
    reason: `${authFile} + ${secretVar} configurés (mode détecté: ${mode})`,
    authFile,
    secretVar,
    mode,
  };
}

// -----------------------------------------------------------------------------
// host check: the project's site, as the host's facade designates it (no network)
// -----------------------------------------------------------------------------
async function checkHost() {
  try {
    const st = await openHost({ projectDir: process.cwd() });
    const { app, from } = await appOf(st);
    const where = from === "manifest" ? "inscrit au registre du projet" : "relié dans son dossier";
    return { ok: true, reason: `site ${app.name ?? app.id} chez ${st.displayName} (${where})`, host: st.provider, app: { id: app.id, name: app.name ?? null, scope: app.scope ?? null }, from };
  } catch (e) {
    if (e?.code === EXIT.NOT_FOUND) return { ok: false, reason: "aucun site inscrit au registre du projet ni relié dans son dossier" };
    return { ok: false, reason: String(e?.message || e).slice(0, 200) };
  }
}

// -----------------------------------------------------------------------------
// repository check
// -----------------------------------------------------------------------------
function findGitConfigWalkUp() {
  // Walk up from cwd until we find .git/config or hit the filesystem root.
  // This is useful for monorepo sub-apps (e.g. books/apps/orion) where .git lives at the monorepo root.
  let dir = resolve(".");
  while (true) {
    const candidate = join(dir, ".git", "config");
    if (existsSync(candidate)) return { path: candidate, root: dir };
    const parent = join(dir, "..");
    // Reached filesystem root when parent === dir (resolve stabilizes)
    const parentResolved = resolve(parent);
    if (parentResolved === dir) return null;
    dir = parentResolved;
  }
}

/** Is the project pushed to its forge? The ORIGIN of its repository, read by the forge contract's
 *  one analysis (a dot kept in a name), and its host one of the project's forge (its module says
 *  which). No network call. */
async function checkRepository() {
  const found = findGitConfigWalkUp();
  if (!found) {
    return { ok: false, reason: "pas un repo git (aucun .git/config trouvé en remontant l'arborescence)" };
  }
  const { openForge, remoteOf } = await import("./forge/forge.mjs");
  const origin = remoteOf(found.root);
  if (!origin) return { ok: false, reason: "repo git sans remote origin vers un dépôt" };
  let forge;
  try {
    forge = await openForge({ projectDir: found.root });
  } catch (e) {
    return { ok: false, reason: `la forge du projet n'a pas pu être ouverte (${String(e?.message ?? e).slice(0, 160)})` };
  }
  if (!(forge.module.meta.hosts ?? []).includes(origin.host)) {
    return { ok: false, reason: `origin pousse vers ${origin.host}, pas vers ${forge.displayName}, la forge du projet` };
  }
  const walkedUp = found.root !== resolve(".");
  return {
    ok: true,
    reason: walkedUp ? `dépôt ${origin.path} chez ${forge.displayName} (repo racine: ${found.root.replace(/\\/g, "/")})` : `dépôt ${origin.path} chez ${forge.displayName}`,
    provider: forge.provider,
    repository: origin.path,
    owner: origin.owner,
    repo: origin.name,
    nameWithOwner: origin.path,
    repoRoot: found.root.replace(/\\/g, "/"),
  };
}

// -----------------------------------------------------------------------------
// i18n check
// -----------------------------------------------------------------------------
function checkI18n() {
  const pkgLocations = ["package.json", "apps/web/package.json"];
  for (const p of pkgLocations) {
    const path = resolve(p);
    if (!existsSync(path)) continue;
    try {
      const pkg = JSON.parse(readFileSync(path, "utf8"));
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      if (deps["next-intl"]) {
        // Try to find locales directory
        const messagesLocations = [
          "messages",
          "apps/web/messages",
          "src/messages",
          "apps/web/src/messages",
        ];
        const messagesDir = messagesLocations.find((m) => existsSync(resolve(m)));
        return {
          ok: true,
          reason: `next-intl installé (${p}${messagesDir ? `, messages: ${messagesDir}` : ""})`,
          packageJson: p,
          messagesDir: messagesDir ?? null,
        };
      }
    } catch {
      // ignore malformed package.json, try next location
    }
  }
  return { ok: false, reason: "next-intl pas installé" };
}

// -----------------------------------------------------------------------------
// stripe check
// -----------------------------------------------------------------------------
function checkStripe() {
  const key = env.STRIPE_SECRET_KEY;
  if (!key || key.trim() === "") {
    return { ok: false, reason: "STRIPE_SECRET_KEY absente" };
  }
  if (/placeholder|your_/i.test(key)) {
    return { ok: false, reason: "STRIPE_SECRET_KEY ressemble à un placeholder" };
  }
  if (!key.startsWith("sk_")) {
    return { ok: false, reason: "STRIPE_SECRET_KEY n'a pas le préfixe Stripe attendu (sk_...)" };
  }
  const mode = key.startsWith("sk_test_") ? "test" : key.startsWith("sk_live_") ? "live" : "unknown";
  return { ok: true, reason: `Stripe configuré (mode: ${mode})`, mode };
}

// -----------------------------------------------------------------------------
// storage check, through the storage contract (scripts/storage/): the neutral S3_*
// names of the projects created since the contract, or the older ones. Where the
// bucket lives comes from the project's manifest, which records it at creation; for
// a bucket it does not record, the module gives a hint from the endpoint, said as a
// hint (`residencySource: "endpoint"`).
// -----------------------------------------------------------------------------
async function checkStorage() {
  const { storageFromEnv, ENV, LEGACY_ENV } = await import("./storage/contract.mjs");
  const conf = storageFromEnv(env);
  if (!conf.naming) return { ok: false, reason: "aucune variable de stockage dans l'environnement du projet" };
  const names = conf.naming === "legacy" ? LEGACY_ENV : ENV;
  const missing = ["endpoint", "bucket", "accessKeyId", "secretAccessKey"]
    .map((k) => names[k])
    .filter((n) => !String(env[n] ?? "").trim());
  if (missing.length > 0) return { ok: false, reason: `absent(e)s: ${missing.join(", ")}`, naming: conf.naming };
  if (!conf.hasKeys) return { ok: false, reason: "une des clés du stockage ressemble à un placeholder", naming: conf.naming };

  let provider = null;
  let residency = null;
  let residencySource = null;
  let inEu = null;
  try {
    const storage = await import("./storage/storage.mjs");
    const st = await storage.openStorage({ projectDir: process.cwd() });
    provider = st.provider;
    const declared = storage.manifestBuckets(st).buckets.find((b) => b.name === conf.settings.bucket && b.residency);
    if (declared) {
      residency = declared.residency;
      residencySource = "manifest";
    } else if (typeof st.module.meta.residencyHint === "function") {
      residency = st.module.meta.residencyHint(conf.settings);
      residencySource = residency ? "endpoint" : null;
    }
    if (residency) inEu = Boolean(st.module.residencies().find((r) => r.id === residency)?.eu);
  } catch {
    // An unreadable stack manifest: the residency stays unknown, and is said so below.
  }
  const residencyWarning = !residency
    ? "résidence du bucket inconnue : elle n'est pas inscrite au manifeste du projet"
    : inEu === false
      ? `le bucket n'est pas dans une résidence européenne (${residency}) : migration vers l'UE recommandée`
      : null;

  return {
    ok: true,
    reason: "stockage configuré",
    provider,
    naming: conf.naming,
    bucket: conf.settings.bucket,
    publicUrl: conf.settings.publicUrl,
    residency,
    residencySource,
    residencyWarning,
  };
}

// -----------------------------------------------------------------------------
// zone check - the zone host's key, through its facade (lot 8, step 5d)
// -----------------------------------------------------------------------------
/** The zone host's key, read by its facade (scripts/dns/dns.mjs) where this harness keeps it: the
 *  vault first, never an older environment variable (S3); ok only when the key answers and has
 *  the rights the domain skills use (S2). A command line's own session is not read:
 *  the skills never use it (S4). Lot 8, step 5d. */
async function checkZone() {
  try {
    const { openDns } = await import("./dns/dns.mjs");
    const dns = await openDns({ projectDir: process.cwd() });
    const s = await dns.module.status();
    const missing = s.missing ?? [];
    // Rights on a zone an account without any zone could not try: the key is there, they are tried
    // at the first domain, never said held (final review, 20/10/2026).
    const untried = s.untried ?? [];
    const ok = s.signedIn === true && missing.length === 0;
    return {
      ok,
      provider: dns.provider,
      displayName: dns.displayName,
      // In French, like every other reason of this script (R7, revue finale 7.18: these five were the
      // only English ones). The skill says them in the person's language.
      reason: ok
        ? untried.length
          ? `${dns.displayName} : la clé répond ; ses droits sur une zone (${untried.join(", ")}) s'essaient au premier domaine, le compte n'ayant pas encore de zone`
          : `${dns.displayName} : la clé répond, avec les droits dont se servent les skills du domaine`
        : s.signedIn === true
          ? `${dns.displayName} : il manque à la clé ${missing.join(", ")}`
          : `${dns.displayName} : ${s.reason ?? "la clé ne répond pas"} - lancer /start-hypervibe-code pour la mettre en place`,
      ...(missing.length ? { missing } : {}),
      ...(untried.length ? { untried } : {}),
      ...(s.procedure ? { procedure: s.procedure } : {}),
    };
  } catch (e) {
    return { ok: false, reason: `l'hébergeur de zone n'a pas pu être lu : ${String(e?.message || e).slice(0, 200)}`, ...(e?.code ? { code: e.code } : {}) };
  }
}

// -----------------------------------------------------------------------------
// analytics (GA4) check
// -----------------------------------------------------------------------------
function checkAnalytics() {
  // Check both common variable names: NEXT_PUBLIC_GA_MEASUREMENT_ID (official Google convention)
  // and NEXT_PUBLIC_GA_ID (shorter shorthand).
  const gaId = env.NEXT_PUBLIC_GA_MEASUREMENT_ID || env.NEXT_PUBLIC_GA_ID;
  const varName = env.NEXT_PUBLIC_GA_MEASUREMENT_ID ? "NEXT_PUBLIC_GA_MEASUREMENT_ID" : "NEXT_PUBLIC_GA_ID";

  if (!gaId || gaId.trim() === "") {
    return { ok: false, reason: "NEXT_PUBLIC_GA_MEASUREMENT_ID (ou NEXT_PUBLIC_GA_ID) absente" };
  }
  if (/placeholder|your_/i.test(gaId)) {
    return { ok: false, reason: `${varName} ressemble à un placeholder` };
  }
  if (!gaId.startsWith("G-")) {
    return { ok: false, reason: `${varName} ne ressemble pas à un vrai ID GA4 (attendu : G-XXXXX...)` };
  }
  return { ok: true, reason: `GA4 configuré (${gaId})`, gaId, varName };
}

// -----------------------------------------------------------------------------
// dark-mode check - is next-themes installed AND wired up in the root layout?
// -----------------------------------------------------------------------------
function checkDarkMode() {
  const pkgLocations = ["package.json", "apps/web/package.json"];
  let pkgFound = null;
  let nextThemesInstalled = false;
  for (const p of pkgLocations) {
    const path = resolve(p);
    if (!existsSync(path)) continue;
    try {
      const pkg = JSON.parse(readFileSync(path, "utf8"));
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      if (deps["next-themes"]) {
        nextThemesInstalled = true;
        pkgFound = p;
        break;
      }
    } catch {
      // ignore malformed package.json
    }
  }

  if (!nextThemesInstalled) {
    return { ok: false, reason: "next-themes pas installé" };
  }

  // Check that ThemeProvider is actually mounted in a root layout.
  // Without this, the package is installed but inert.
  const layoutLocations = [
    "src/app/layout.tsx",
    "app/layout.tsx",
    "apps/web/src/app/layout.tsx",
    "apps/web/app/layout.tsx",
    // i18n layouts (next-intl with [locale] segment)
    "src/app/[locale]/layout.tsx",
    "app/[locale]/layout.tsx",
    "apps/web/src/app/[locale]/layout.tsx",
    "apps/web/app/[locale]/layout.tsx",
  ];

  let providerMounted = false;
  let layoutFile = null;
  for (const loc of layoutLocations) {
    const lp = resolve(loc);
    if (!existsSync(lp)) continue;
    const c = readFileSync(lp, "utf8");
    if (c.includes("next-themes") || /ThemeProvider/.test(c)) {
      providerMounted = true;
      layoutFile = loc;
      break;
    }
  }

  // Detect Tailwind v4 dark variant in globals.css (best-effort, not blocking)
  const cssLocations = [
    "src/app/globals.css",
    "src/styles/globals.css",
    "app/globals.css",
    "apps/web/src/app/globals.css",
    "apps/web/src/styles/globals.css",
    "apps/web/app/globals.css",
  ];
  let darkVariantConfigured = false;
  let cssFile = null;
  for (const loc of cssLocations) {
    const cp = resolve(loc);
    if (!existsSync(cp)) continue;
    const c = readFileSync(cp, "utf8");
    cssFile = loc;
    if (/@custom-variant\s+dark/.test(c)) {
      darkVariantConfigured = true;
    }
    break;
  }

  if (!providerMounted) {
    return {
      ok: false,
      reason: `next-themes installé (${pkgFound}) mais ThemeProvider absent du root layout - installation incomplète`,
      packageJson: pkgFound,
      cssFile,
      darkVariantConfigured,
    };
  }

  return {
    ok: true,
    reason: `next-themes installé + ThemeProvider monté dans ${layoutFile}${darkVariantConfigured ? "" : " (⚠️ @custom-variant dark absent du CSS)"}`,
    packageJson: pkgFound,
    layoutFile,
    cssFile,
    darkVariantConfigured,
  };
}

// -----------------------------------------------------------------------------
// tests check - is the project equipped by /add-test? Three things must exist
// together: vitest in the dev dependencies, the cahier de recette, and the
// checker script. One without the others is a half-installation, reported as
// such so the skill knows what to complete.
// -----------------------------------------------------------------------------
function checkTests() {
  const webDirs = [".", "apps/web"];
  for (const dir of webDirs) {
    const pkgPath = resolve(dir, "package.json");
    if (!existsSync(pkgPath)) continue;
    let vitest = false;
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      vitest = Boolean({ ...pkg.dependencies, ...pkg.devDependencies }.vitest);
    } catch {
      // ignore malformed package.json
    }
    const recette = existsSync(resolve(dir, "docs/recette.md"));
    const checker = existsSync(resolve(dir, "scripts/check-recette.mjs"));
    const hook = existsSync(resolve(".hooks/pre-push"));
    // The hook only runs in a checkout that opted in (local git config, never
    // cloned): a clone with the recette but without the opt-in is complete for
    // git and inert for the guard. Say so; never opt in on the user's behalf.
    let trusted = true;
    if (hook) {
      try {
        trusted =
          execSync("git config --local --bool --get hypervibe.hooks", {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
          }).trim() === "true";
      } catch {
        trusted = false;
      }
    }
    if (!vitest && !recette && !checker) continue;
    const manque = [
      !vitest && "vitest",
      !recette && "docs/recette.md",
      !checker && "scripts/check-recette.mjs",
      !hook && ".hooks/pre-push",
      hook && !trusted && "accord des hooks sur ce clone (une personne l'active, voir /add-test)",
    ].filter(Boolean);
    if (manque.length > 0) {
      return { ok: false, reason: `installation incomplète (manque : ${manque.join(", ")})`, webDir: dir, manque };
    }
    return { ok: true, reason: `tests et cahier de recette en place (${dir})`, webDir: dir };
  }
  return { ok: false, reason: "pas de tests (vitest absent, pas de docs/recette.md)" };
}

// -----------------------------------------------------------------------------
// dispatch
// -----------------------------------------------------------------------------
const dispatchers = {
  db: checkDb,
  email: checkEmail,
  auth: checkAuth,
  host: checkHost,
  repository: checkRepository,
  i18n: checkI18n,
  stripe: checkStripe,
  storage: checkStorage,
  analytics: checkAnalytics,
  zone: checkZone,
  "dark-mode": checkDarkMode,
  tests: checkTests,
};

const result = {};
for (const check of checks) {
  const fn = dispatchers[check];
  if (fn) {
    result[check] = await fn();
  } else {
    result[check] = { ok: false, reason: `check inconnu: ${check} (supportés: ${Object.keys(dispatchers).join(", ")})` };
  }
}

// When the host was requested, say where the values came from: local only, or local + the host.
// IMPORTANT: never a value - only the NAMES of the variables read at the host.
if (includeHost) {
  const pullSummary = hostEnvInfo
    ? (({ ok, reason, vars, unreadable }) => ({ ok, reason, keys: Object.keys(vars || {}), unreadable: unreadable || [] }))(hostEnvInfo)
    : null;
  result._meta = {
    sources: hostEnvInfo?.ok ? ["local", "host-production"] : ["local"],
    hostPull: pullSummary,
  };
}

// The shared clock keeps the code of the day it was last brought up to date, and
// a plugin installed by hand (an upload in Claude Desktop) never brings it in
// step: a user found his worker three weeks behind, by chance (reported on
// 3.1.7). Local comparison, no network, no deploy: a line worth saying in every
// skill that runs this check. What is compared is this machine's working copy of
// the clock: /update-hypervibe-code then looks at the clock itself.
// Asked of the clock's module through its facade (`local`: what this machine holds of the clock,
// no provider, no key read), never read in the clock's folder from here.
try {
  const { openClock } = await import("./clock/clock.mjs");
  const st = await openClock({ projectDir: process.cwd() });
  const held = typeof st.module.local === "function" ? await st.module.local() : null;
  if (held?.heldHere) {
    result._meta = {
      ...(result._meta || {}),
      sharedClock: held.behind
        ? { stale: true, hint: "this machine's copy of the shared clock holds an older version of its code than this plugin (a manual install of the plugin never updates the clock): /update-hypervibe-code checks the clock and brings it up to date when it needs it, asking before redeploying" }
        : { stale: false },
    };
  }
} catch {
  // No clock module for this project, or nothing readable here: no line, never a failure.
}

process.stdout.write(JSON.stringify(result));
