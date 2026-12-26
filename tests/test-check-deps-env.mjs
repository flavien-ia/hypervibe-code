#!/usr/bin/env node
// test-check-deps-env.mjs - The project's environment read by ONE reader, and the email check through
// the email facade (lot 8, step 6d), the same in the three harnesses:
//   - check-deps reads the project's root AND apps/web (the monorepo layout, where the site lives and
//     where its .env.local is written): it used to read the current folder alone (C4);
//   - the email check names the sender, says whether its key is in the project's environment (a real
//     value) and whether the sending code is in place, and says two senders are there instead of
//     taking one in silence (C15, C27);
//   - setup-auth-users offers the password reset only with the sending code in place, and writes the
//     site's address the reset link reads (C15, C17);
//   - list-rotatable-secrets reads apps/web too (C4);
//   - the checks the script knows, its usage message, its header and its skill page name the same
//     checks, and none of them promises an older name the script refuses (R7, revue finale 7.18).
// Temporary projects only, no network, the machine's stack manifest out of reach (an empty
// HYPERVIBE_STACK_HOME: an organisation's choice of sender on this machine changes nothing here).
//
//   node tests/test-check-deps-env.mjs

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = join(ROOT, "scripts");

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${detail})`}`);
}

const made = [];
const STACK = mkdtempSync(join(tmpdir(), "hv-stack-"));
made.push(STACK);
function project(files) {
  const dir = mkdtempSync(join(tmpdir(), "hv-env-"));
  made.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  return dir;
}
const ENV = { ...process.env, HYPERVIBE_STACK_HOME: STACK };
function deps(dir, args) {
  const r = spawnSync(process.execPath, [join(SCRIPTS, "check-deps.mjs"), ...args], { cwd: dir, encoding: "utf8", env: ENV });
  try {
    return JSON.parse(String(r.stdout).trim().split("\n").pop());
  } catch {
    return { error: `${r.stdout}${r.stderr}`.slice(0, 300) };
  }
}
const MAIL = "export async function sendMail() {}\n";
// Values that only look like keys to the check under test, assembled when the recette runs: a
// secret scanner reads the source, and a literal shaped like a key would stop the commit there.
const KEY = (...parts) => parts.join("");
const RESEND = `RESEND_API_KEY=${KEY("re", "_", "Abc123", "Def456")}\n`;
const BREVO = `BREVO_API_KEY=${KEY("xkeysib", "-", "0123456789", "abcdef")}\n`;
const STRIPE = `STRIPE_SECRET_KEY=${KEY("sk", "_test_", "51AbcDef", "GhiJklMno")}\n`;

try {
  console.log("── Un seul lecteur de l'environnement du projet (C4) ──");
  let dir = project({ "package.json": "{}", "apps/web/.env.local": RESEND + STRIPE, "apps/web/src/server/mail.ts": MAIL });
  let e = deps(dir, ["email"]).email;
  check("une clé rangée dans apps/web se lit depuis la racine du projet", e?.ok === true && e.provider === "resend", JSON.stringify(e));
  check("... et le code d'envoi d'apps/web est vu", e?.wired === true, JSON.stringify(e));
  e = deps(dir, ["email", "--web-dir", "apps/web"]).email;
  check("--web-dir désigne le dossier du site", e?.ok === true && e.wired === true, JSON.stringify(e));
  const stripe = deps(dir, ["stripe"]).stripe;
  check("les autres contrôles lisent apps/web aussi (le paiement, par exemple)", stripe?.ok === true, JSON.stringify(stripe));

  console.log("\n── Le contrôle email, par la façade d'envoi ──");
  dir = project({ ".env": BREVO });
  e = deps(dir, ["email"]).email;
  check("la clé sans le code : ok, wired faux (le cas normal en équipe)", e?.ok === true && e.provider === "brevo" && e.wired === false && e.how === "project", JSON.stringify(e));
  dir = project({ ".env": RESEND + BREVO });
  e = deps(dir, ["email"]).email;
  check("deux expéditeurs : à choisir, jamais l'un pris en silence (C27)", e?.ambiguous === true && e.ok === false && e.provider === null && e.candidates?.length === 2, JSON.stringify(e));
  dir = project({ ".env": `RESEND_API_KEY=${KEY("re", "_your_api_key")}\n` });
  e = deps(dir, ["email"]).email;
  check("une clé d'exemple n'est pas une clé", e?.ok === false, JSON.stringify(e));
  dir = project({ "package.json": JSON.stringify({ dependencies: { resend: "^6.0.0" } }), ".env": "AUTRE=1\n" });
  e = deps(dir, ["email"]).email;
  check("le paquet d'un expéditeur sans sa clé : nommé, pas ok", e?.ok === false && e.provider === "resend" && e.how === "project", JSON.stringify(e));
  dir = project({ ".env": "AUTRE=1\n" });
  e = deps(dir, ["email"]).email;
  check("rien : aucun expéditeur, dit, jamais deviné", e?.ok === false && e.provider === null && e.ambiguous === false && typeof e.reason === "string", JSON.stringify(e));

  console.log("\n── Mot de passe oublié : avec le code d'envoi seulement, et l'adresse du site (C15, C17) ──");
  const auth = join(SCRIPTS, "setup-auth-users.mjs");
  if (existsSync(auth)) {
    const sa = readFileSync(auth, "utf8");
    check("la réinitialisation exige le code d'envoi, pas seulement une clé", /state\.emailOk = !!data\.email\?\.ok && data\.email\?\.wired === true;/.test(sa));
    check("le fichier de l'adresse du site est posé avant le routeur de réinitialisation", sa.indexOf("ensureSiteUrl(WEB_DIR") > 0 && sa.indexOf("ensureSiteUrl(WEB_DIR") < sa.indexOf("writeFileSync(dest, content);", sa.indexOf("async function writeAuthRouter")));
  }

  console.log("\n── /add-email, là où il pose le code (C16, C28) ──");
  const addEmail = join(ROOT, "skills", "add-email", "SKILL.md");
  if (existsSync(join(SCRIPTS, "setup-email.mjs")) && existsSync(addEmail)) {
    const text = readFileSync(addEmail, "utf8");
    check("/add-email compile le projet après le câblage, une erreur se voit avant le déploiement", text.includes("pnpm tsc --noEmit"));
    check("... et ne promet jamais un repli du formulaire sur l'adresse d'expédition", !/falls back to|fallback sur/.test(text));
  }

  console.log("\n── Les secrets à renouveler, lus dans apps/web aussi (C4) ──");
  const list = join(SCRIPTS, "list-rotatable-secrets.mjs");
  if (existsSync(list)) {
    dir = project({ "apps/web/.env": STRIPE });
    const r = spawnSync(process.execPath, [list, "--json"], { cwd: dir, encoding: "utf8", env: ENV });
    let keys = [];
    try {
      keys = JSON.parse(String(r.stdout).trim()).map((x) => x.key);
    } catch {
      keys = [];
    }
    check("une clé d'apps/web est proposée au renouvellement", keys.includes("STRIPE_SECRET_KEY"), `${r.stdout}${r.stderr}`.slice(0, 200));
    dir = project({ "package.json": "{}" });
    const none = spawnSync(process.execPath, [list, "--json"], { cwd: dir, encoding: "utf8", env: ENV });
    check("... et aucun fichier d'environnement : une liste vide, sans erreur", none.status === 0 && String(none.stdout).trim() === "[]", `${none.stdout}${none.stderr}`.slice(0, 200));
  }

  console.log("\n── Revue finale 2.8 : DATABASE_URL dans l'ordre unique de la façade de la base ──");
  {
    // Assembled when the recette runs: a connection written whole would look like a secret to a scanner.
    const url = (host) => ["postgresql://", "lecteur", ":", "mdp-de-recette", "@", host, ":5432/app"].join("");
    dir = project({ "package.json": "{}", "drizzle.config.ts": "export default {};\n", ".env": `DATABASE_URL=${url("base-du-env.example")}\n`, ".env.local": `DATABASE_URL=${url("base-du-local.example")}\n` });
    const d = deps(dir, ["db"]).db;
    const { resolveConnection, hostOf } = await import(pathToFileURL(join(SCRIPTS, "db", "connection.mjs")).href);
    check("check-deps juge la base que lisent run-sql, check et schema-drift : .env avant .env.local", d?.ok === true && d.host === "base-du-env.example" && hostOf(resolveConnection({ projectDir: dir, env: {} })?.url) === "base-du-env.example", JSON.stringify(d));
    const snap = join(SCRIPTS, "save-project", "build-snapshot.mjs");
    if (existsSync(snap)) {
      const text = readFileSync(snap, "utf8");
      check("/save-project cherche la connexion par la même façade, plus .env.local d'abord", /resolveConnection\(\{ projectDir: PROJECT_DIR, env: \{\} \}\)/.test(text) && !/\["\.env\.local", "\.env", "env\/production\.env"\]/.test(text));
    }
  }

  console.log("\n── Revue finale 7.18 : les contrôles du script, son usage, son en-tête et sa page disent les mêmes ──");
  {
    const source = readFileSync(join(SCRIPTS, "check-deps.mjs"), "utf8").replace(/\r\n/g, "\n");
    const page = readFileSync(join(ROOT, "skills", "_check-deps", "SKILL.md"), "utf8").replace(/\r\n/g, "\n");
    const same = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
    const table = /^const dispatchers = \{\n([\s\S]*?)\n\};/m.exec(source)?.[1] ?? "";
    const known = [...table.matchAll(/^\s*"?([a-z][a-z0-9-]*)"?:/gm)].map((m) => m[1]);
    const usage = /Supported checks: ([^"]*)"/.exec(source)?.[1].split(/,\s*/) ?? [];
    check("le message d'usage nomme chaque contrôle que le script connaît, et aucun autre", known.length > 5 && same(known, usage), `connus : ${known.join(", ")} ; usage : ${usage.join(", ")}`);
    const header = /^\/\/ Supported checks:\n([\s\S]*?)\n\/\/\n/m.exec(source)?.[1] ?? "";
    const listed = [...header.matchAll(/^\/\/ {3}(\S+)\s+- /gm)].map((m) => m[1]);
    check("l'en-tête du script nomme chaque contrôle, et aucun autre", same(known, listed), `en-tête : ${listed.join(", ")}`);
    const flags = [...source.matchAll(/args\[i\] === "(--[a-z-]+)"/g)].map((m) => m[1]);
    const usageLine = /console\.error\("Usage: ([^"]*)"\)/.exec(source)?.[1] ?? "";
    check("l'usage montre chaque option que le script lit", flags.length >= 2 && flags.every((f) => usageLine.includes(f)), `options : ${flags.join(", ")} ; usage : ${usageLine}`);
    const bare = spawnSync(process.execPath, [join(SCRIPTS, "check-deps.mjs")], { cwd: STACK, encoding: "utf8", env: ENV });
    check("... et lancé sans contrôle, il les énumère tous et sort en erreur", bare.status === 1 && known.every((k) => String(bare.stderr).includes(k)), String(bare.stderr).slice(0, 300));
    const other = spawnSync(process.execPath, [join(SCRIPTS, "check-deps.mjs"), "db", "--include-site"], { cwd: STACK, encoding: "utf8", env: ENV });
    check("une autre option que les siennes est refusée : aucun ancien nom de --include-host n'est lu", other.status === 1 && /Unknown flag/.test(String(other.stderr)), `${other.status} ${String(other.stderr).slice(0, 200)}`);
    const older = /older name[^.\n]*(?:still accepted|still answers)|ancien nom[^.\n]*(?:reste accepté|répond encore)/i;
    check("ni le script ni sa page ne promettent un ancien nom qu'il refuse", !older.test(source) && !older.test(page), (older.exec(source) ?? older.exec(page))?.[0]);
    const supported = /^## Supported checks\n([\s\S]*?)\n## /m.exec(page)?.[1] ?? "";
    const documented = [...supported.matchAll(/^### `([a-z][a-z0-9-]*)`/gm)].map((m) => m[1]);
    check("la page de la skill documente chaque contrôle du script, et aucun autre", same(known, documented), `page : ${documented.join(", ")}`);
    const read = /^## Env files read\n([\s\S]*?)\n## /m.exec(page)?.[1] ?? "";
    check("la page dit où le script lit l'environnement : la racine puis apps/web, et DATABASE_URL dans l'ordre de la façade de la base", /apps\/web/.test(read) && /DATABASE_URL/.test(read) && !/found at the cwd/.test(read), read.slice(0, 160));
    check("la page montre --web-dir, que lit le contrôle de l'envoi", /check-deps\.mjs" <check1> \[<check2> \.\.\.\] \[--web-dir <dir>\]/.test(page) && /^### Flag `--web-dir/m.test(page));
    if (/sharedClock:/.test(source)) check("la page nomme la clé que le script écrit pour l'horloge partagée (_meta.sharedClock)", page.includes("_meta.sharedClock") && !page.includes("sharedWorker"));
  }
} finally {
  for (const d of made) rmSync(d, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks`);
process.exitCode = failures ? 1 : 0;
