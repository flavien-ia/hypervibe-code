#!/usr/bin/env node
// test-pull-sensitive-empty.mjs - A secret the host never gives back must never erase the one
// the project still holds.
//
// Vercel never returns the value of a "sensitive" variable: its command line writes KEY=""
// for it in the file `vercel env pull` produces (measured on 2026-05-09, and written in the
// organisation's pull workflow; the documentation says such a value cannot be read back).
// Three places read that file as if the empty string were the value (found by the inventory of
// lot 5, 27/09/2026):
//   - pull-env-vars.mjs --write-to-local wrote KEY= over the local value of every secret, the
//     very gesture its skill offers to restore a lost .env.local, and announced it "present";
//   - check-deps.mjs --include-vercel let the empty value hide the local one: a project whose
//     database is set up was reported without one;
//   - the snapshot of /save-project counted the empty lines as variables, and its restore notes
//     said to copy the production file as the project's .env, secrets empty.
// Everything here runs against a fake Vercel command line placed first in the PATH: no account,
// no network.

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
// A harness that reaches the host through the forge (an organisation's collaborator) never uses
// the host's command line: outside a project of the organisation it reads nothing at the host, and
// says why (the sealed read of an organisation's project is test-forge-transport's).
const THROUGH_FORGE = (await import(pathToFileURL(join(SCRIPTS, "host", "credentials.mjs")).href)).REACHES_HOST === "forge";
const WORK = mkdtempSync(join(tmpdir(), "hv-pull-sensitive-"));

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

// ── the fake command line ────────────────────────────────────────────────────
const bin = join(WORK, "bin");
mkdirSync(bin, { recursive: true });
const fakeCli = join(WORK, "fake-vercel.mjs");
writeFileSync(
  fakeCli,
  `import { writeFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("Vercel CLI 99.0.0"); process.exit(0); }
if (args[0] === "env" && args[1] === "pull") {
  const env = (args.find((a) => a.startsWith("--environment=")) || "--environment=development").split("=")[1];
  // What the real command line writes: a sensitive variable comes back as KEY="".
  const files = {
    production: 'SECRET_KEY=""\\nDATABASE_URL=""\\nNEXT_PUBLIC_URL="https://prod.example"\\nPLAIN_FLAG="on"\\nDOLLAR="pa$$w0rd"\\nMULTI="l1\\\\nl2"\\nCITE="dit "oui""\\n',
    preview: 'SECRET_KEY=""\\nNEXT_PUBLIC_URL="https://preview.example"\\nNEXT_PUBLIC_APP_URL="https://preview.example"\\nAUTH_URL="https://preview.example"\\nVERCEL_OIDC_TOKEN="' + ["ey", "JhbGciOiJSUz", "I1NiJ9.eyJzd", "WIiOiJvd25lc", "jpyZWNldHRlI", "n0.jeton-oid", "c-de-recette", "-tres-long"].join("") + '"\\nTURBO_TEAM="equipe"\\nNX_DAEMON="false"\\nVERCEL="1"\\n',
    development: 'NEXT_PUBLIC_URL="http://localhost:3000"\\n',
  };
  writeFileSync(args[2], "# Created by Vercel CLI\\n" + files[env]);
  process.exit(0);
}
console.error("fake vercel: unknown command " + args.join(" "));
process.exit(1);
`,
);
if (process.platform === "win32") {
  writeFileSync(join(bin, "vercel.cmd"), `@echo off\r\n"${process.execPath}" "${fakeCli}" %*\r\n`);
} else {
  writeFileSync(join(bin, "vercel"), `#!/bin/sh\nexec "${process.execPath}" "${fakeCli}" "$@"\n`);
  chmodSync(join(bin, "vercel"), 0o755);
}
const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") || "PATH";
// A home folder of its own: the vault of the machine the recette runs on is never reached (a
// project's backup reads a key there for the clock, with the session of the day).
const MAISON = join(WORK, "maison");
mkdirSync(MAISON, { recursive: true });
const OWN_HOME = { HOME: MAISON, USERPROFILE: MAISON, APPDATA: join(MAISON, "appdata"), LOCALAPPDATA: join(MAISON, "localappdata") };
// A token of the recette: the host's facade takes the first credential it finds, and it must
// never reach the sign-in of the machine the recette runs on, nor the vault. Under both names: the
// person's harness reads the module's own (VERCEL_TOKEN), the administrator's only the one the
// dashboard hands down (HV_VERCEL_TOKEN, decision 7 of the final review).
const ENV = { ...process.env, ...OWN_HOME, [pathKey]: `${bin}${process.platform === "win32" ? ";" : ":"}${process.env[pathKey] ?? ""}`, VERCEL_TOKEN: "jeton-de-recette", HV_VERCEL_TOKEN: "jeton-de-recette" };

const DB_URL = "postgresql://owner:" + ["mo", "t-de-passe"].join("") + "@ep-exemple.eu-central-1.aws.neon.tech/app?sslmode=require";
let n = 0;
function project() {
  n += 1;
  const dir = join(WORK, `projet-${n}`);
  mkdirSync(join(dir, ".vercel"), { recursive: true });
  writeFileSync(join(dir, ".vercel", "project.json"), JSON.stringify({ projectId: "prj_recette", orgId: "team_recette" }));
  writeFileSync(join(dir, ".env.local"), "SECRET_KEY=valeur-locale-a-garder\nNEXT_PUBLIC_URL=ancienne\n");
  writeFileSync(join(dir, ".env"), `DATABASE_URL=${DB_URL}\n`);
  writeFileSync(join(dir, "drizzle.config.ts"), "export default {};\n");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: `projet-${n}`, private: true }));
  return dir;
}
const node = (script, args, cwd) => spawnSync(process.execPath, [join(SCRIPTS, script), ...args], { cwd, env: ENV, encoding: "utf8", windowsHide: true, timeout: 120000 });
// What this harness has: the restore through the host's command line is the person's harness
// only (an organisation's collaborator pulls through the forge's workflow, which has always set
// secrets apart); the backup is not in the administrator's.
// The person's harness reads through the host's facade (readVars), and before it through the
// host's command line directly: both land on the fake above.
const PULLS_WITH_CLI = /env", "pull"|readVars\(st\b/.test(readFileSync(join(SCRIPTS, "pull-env-vars.mjs"), "utf8"));
const HAS_SNAPSHOT = existsSync(join(SCRIPTS, "save-project", "build-snapshot.mjs"));

try {
  // ── 1. Restoring a .env.local from the host ─────────────────────────────
  if (PULLS_WITH_CLI) {
    const dir = project();
    const r = node("pull-env-vars.mjs", ["--target=production", "--write-to-local"], dir);
    const local = readFileSync(join(dir, ".env.local"), "utf8");
    check("the pull itself succeeds", r.status === 0, r.stderr.trim().slice(0, 200));
    check("a secret the host never gives back does not erase the local one", /^SECRET_KEY=valeur-locale-a-garder$/m.test(local), local.replace(/\n/g, " | "));
    check("... nor is it added as an empty line where the project had none", !/^DATABASE_URL=/m.test(local));
    check("a readable value is still brought back", /^NEXT_PUBLIC_URL=https:\/\/prod\.example$/m.test(local) && /^PLAIN_FLAG=on$/m.test(local));
    check("a $ is written \\$, which Next reads back $ (bare or between double quotes, Next expanded it)", /^DOLLAR=pa\\\$\\\$w0rd$/m.test(local), local.replace(/\n/g, " | "));
    check("a line break the host wrote as \\n stays one, a double quote inside the value keeps no backslash", /^MULTI="l1\\nl2"$/m.test(local) && /^CITE=dit "oui"$/m.test(local), local.replace(/\n/g, " | "));
    check("the report says the secret could not be read, never that it is present", /SECRET_KEY/.test(r.stdout) && !/SECRET_KEY \(present\)/.test(r.stdout) && /not readable|unreadable|illisible|never given back/i.test(r.stdout), r.stdout.trim().replace(/\n/g, " | "));
  }
  // ── 1a. A .gitignore that already ignores .env.local is left as it is ───────
  // Bench of 08-09/11/2026 (E-13): the T3 template writes ".env*.local"; the pull added
  // ".env.local" again, and a step that must change nothing left the file modified.
  check("whether .env.local is already ignored is asked of git (check-ignore), the template's patterns read as a fallback", /check-ignore/.test(readFileSync(join(SCRIPTS, "pull-env-vars.mjs"), "utf8")) && /localIgnored\(/.test(readFileSync(join(SCRIPTS, "pull-env-vars.mjs"), "utf8")) && !/l\.trim\(\) === "\.env\.\*\.local"\)\)/.test(readFileSync(join(SCRIPTS, "pull-env-vars.mjs"), "utf8")));
  if (PULLS_WITH_CLI) {
    const dir = project();
    spawnSync("git", ["init", "-q"], { cwd: dir, windowsHide: true });
    const before = "node_modules\n.env\n.env*.local\n";
    writeFileSync(join(dir, ".gitignore"), before);
    const r = node("pull-env-vars.mjs", ["--target=production", "--write-to-local"], dir);
    check("a .gitignore that ignores .env*.local is left untouched by the pull", r.status === 0 && readFileSync(join(dir, ".gitignore"), "utf8") === before, readFileSync(join(dir, ".gitignore"), "utf8").replace(/\n/g, " | "));
  }
  // ── 1b. A temporary folder with a space in its path ──────────────────────
  // The pulled file goes to the temporary folder, which carries the user's folder on Windows
  // ("C:\\Users\\First Last\\..."). Handed to a shell unquoted, that path was cut in two.
  if (PULLS_WITH_CLI) {
    const dir = project();
    const spaced = join(WORK, "dossier avec espace");
    mkdirSync(spaced, { recursive: true });
    const r = spawnSync(process.execPath, [join(SCRIPTS, "pull-env-vars.mjs"), "--target=preview", "--write-to-local"], {
      cwd: dir,
      env: { ...ENV, TEMP: spaced, TMP: spaced, TMPDIR: spaced },
      encoding: "utf8",
      windowsHide: true,
      timeout: 120000,
    });
    const local = readFileSync(join(dir, ".env.local"), "utf8");
    check("a temporary folder whose path holds a space does not break the pull", r.status === 0 && /^NEXT_PUBLIC_URL=https:\/\/preview\.example$/m.test(local), (r.stderr || "").trim().slice(0, 200));
  }
  // ── 1c. The site's own address stays the machine's (decisions 3 and 23) ───
  // Next reads .env.local before .env: an online address merged there sent every trial on the
  // machine (its links, its sign-in and payment returns) back to the site online.
  if (PULLS_WITH_CLI) {
    const dir = project();
    writeFileSync(join(dir, ".env.local"), "SECRET_KEY=valeur-locale-a-garder\nNEXT_PUBLIC_APP_URL=http://localhost:3000\n");
    const r = node("pull-env-vars.mjs", ["--target=preview", "--write-to-local"], dir);
    const local = readFileSync(join(dir, ".env.local"), "utf8");
    check("the site's own address is never merged into .env.local: the local one is kept, none is added (decisions 3 and 23)", r.status === 0 && /^NEXT_PUBLIC_APP_URL=http:\/\/localhost:3000$/m.test(local) && !/^AUTH_URL=/m.test(local) && /^NEXT_PUBLIC_URL=https:\/\/preview\.example$/m.test(local), local.replace(/\n/g, " | "));
    check("... and the report says it was left out, by its name", /left out of \.env\.local/.test(r.stdout) && /- AUTH_URL\n/.test(r.stdout.replace(/\r/g, "")) && /- NEXT_PUBLIC_APP_URL\n/.test(r.stdout.replace(/\r/g, "")), r.stdout.trim().replace(/\n/g, " | "));
    const j = node("pull-env-vars.mjs", ["--target=preview", "--json"], dir);
    let out = null;
    try {
      out = JSON.parse(j.stdout);
    } catch {
      out = null;
    }
    check("... while the JSON still gives it, for the skills that read it", out?.NEXT_PUBLIC_APP_URL === "https://preview.example" && out?.AUTH_URL === "https://preview.example", j.stdout.slice(0, 200));
    // Bêta 3.5.0 (16/11/2026) : VERCEL_OIDC_TOKEN revenait en clair (1 403 caracteres).
    check("the variables the host sets itself never come back: no VERCEL_OIDC_TOKEN, no TURBO_*, no NX_* in the JSON, the token nowhere on the output", out && !("VERCEL_OIDC_TOKEN" in out) && !("TURBO_TEAM" in out) && !("NX_DAEMON" in out) && !("VERCEL" in out) && !j.stdout.includes("jeton-oidc-de-recette"), j.stdout.slice(0, 300));
    check("... named, never their value, on the error output", /Left out \(set by the hosting itself/.test(j.stderr) && /VERCEL_OIDC_TOKEN/.test(j.stderr) && !j.stderr.includes("jeton-oidc-de-recette"), j.stderr.slice(0, 300));
    const merged = readFileSync(join(dir, ".env.local"), "utf8");
    check("... and never written to .env.local", !/VERCEL_OIDC_TOKEN|TURBO_TEAM|NX_DAEMON/.test(merged), merged.replace(/\n/g, " | "));
  }
  {
    const sys = await import(pathToFileURL(join(SCRIPTS, "_env-system.mjs")).href);
    const split = sys.setApartSystem({ VERCEL_OIDC_TOKEN: "x", TURBO_TOKEN: "y", NX_CLOUD_ACCESS_TOKEN: "z", VERCEL: "1", DATABASE_URL: "d", NEXT_PUBLIC_VERCEL_URL_LIKE: "n", PORT: "3000" }, { injected: ["PORT", "VERCEL"], prefixes: ["VERCEL_"] });
    check("the hosting's own variables are set apart by name (what the host's module declares, and the build tools' TURBO_*, NX_*), the project's kept", split.system.join() === "NX_CLOUD_ACCESS_TOKEN,PORT,TURBO_TOKEN,VERCEL,VERCEL_OIDC_TOKEN" && Object.keys(split.kept).join() === "DATABASE_URL,NEXT_PUBLIC_VERCEL_URL_LIKE", JSON.stringify(split));
    const text = readFileSync(join(SCRIPTS, "pull-env-vars.mjs"), "utf8");
    check("pull-env-vars.mjs reads through it, for the JSON and for .env.local alike", /setApartSystem\(read\.values, sysOpts\)/.test(text) && /isSystemVar\(k, sysOpts\)/.test(text) && /systemOf\(/.test(text) && /systemNotice\(leftOut\)/.test(text));
  }
  // ── 2. The machine-readable answer ───────────────────────────────────────
  if (PULLS_WITH_CLI) {
    const dir = project();
    const r = node("pull-env-vars.mjs", ["--target=production", "--json"], dir);
    let out = null;
    try {
      out = JSON.parse(r.stdout);
    } catch {
      out = null;
    }
    check("in JSON, a secret the host never gives back is null, never an empty value", out && out.SECRET_KEY === null && out.DATABASE_URL === null, r.stdout.slice(0, 200));
    // Banc Euro du 25/12/2026 : l'hébergeur rendait la valeur, et la clé renouvelée s'est écrite dans
    // la conversation. Un nom que rien ne dit public est tenu pour un secret.
    check("in JSON, a value the host DOES give back is null too unless it is public by nature: nothing of it on any output", out && out.PLAIN_FLAG === null && out.DOLLAR === null && out.NEXT_PUBLIC_URL === "https://prod.example" && !/w0rd/.test(r.stdout + r.stderr), r.stdout.slice(0, 200));
  }
  // ── 3. The dependency check that also reads production ───────────────────
  {
    const dir = project();
    // The person's harness names the flag after the host's facade; the older name is the
    // organisation's, and stays accepted everywhere.
    const flag = /--include-host/.test(readFileSync(join(SCRIPTS, "check-deps.mjs"), "utf8")) ? "--include-host" : "--include-vercel";
    const r = node("check-deps.mjs", ["db", flag], dir);
    let out = null;
    try {
      out = JSON.parse(r.stdout);
    } catch {
      out = null;
    }
    check("a database set up locally is not reported missing because production hides its value", out?.db?.ok === true, JSON.stringify(out?.db ?? r.stdout.slice(0, 200)));
    const pull = out?._meta?.hostPull ?? out?._meta?.vercelPull;
    if (THROUGH_FORGE) {
      check("... and outside a project of the organisation, nothing is read at the host, and the check says why", pull?.ok === false && (pull?.keys ?? []).length === 0 && /pas un projet de l'organisation/.test(pull?.reason ?? ""), JSON.stringify(pull ?? null));
    } else {
      check("... and the check says which values the host would not give back", (pull?.unreadable ?? []).includes("DATABASE_URL") && !(pull?.keys ?? []).includes("DATABASE_URL"), JSON.stringify(pull ?? null));
    }
  }
  // ── 3b. Where the site is: the host's facade, no lookup ──────────────────
  if (/checkHost/.test(readFileSync(join(SCRIPTS, "check-deps.mjs"), "utf8"))) {
    const dir = project();
    const r = node("check-deps.mjs", ["host"], dir);
    let out = null;
    try {
      out = JSON.parse(r.stdout);
    } catch {
      out = null;
    }
    check("the host check finds the site this folder is linked to", out?.host?.ok === true && out.host.app?.id === "prj_recette" && out.host.from === "local link", JSON.stringify(out?.host ?? r.stdout.slice(0, 200)));
    const bare = join(WORK, "sans-site");
    mkdirSync(bare, { recursive: true });
    writeFileSync(join(bare, "package.json"), "{}");
    const none = node("check-deps.mjs", ["host"], bare);
    let o2 = null;
    try {
      o2 = JSON.parse(none.stdout);
    } catch {
      o2 = null;
    }
    check("... and says so when there is none", o2?.host?.ok === false && /aucun site/.test(o2.host.reason ?? ""), JSON.stringify(o2?.host ?? none.stdout.slice(0, 200)));
  }
  // ── 4. The snapshot of /save-project ─────────────────────────────────────
  if (HAS_SNAPSHOT) {
    const dir = project();
    const git = (...a) => spawnSync("git", ["-c", "user.name=Recette", "-c", "user.email=recette@example.com", "-c", "core.hooksPath=/dev/null", ...a], { cwd: dir, encoding: "utf8", windowsHide: true });
    git("init", "-q");
    writeFileSync(join(dir, ".gitignore"), ".env*\n.vercel\n");
    git("add", "package.json", ".gitignore", "drizzle.config.ts");
    git("commit", "-q", "-m", "recette");
    const out = join(WORK, "sorties");
    mkdirSync(out, { recursive: true });
    const r = node("save-project/build-snapshot.mjs", ["--project", `projet-${n}`, "--project-dir", dir, "--out", out, "--skip-db", "--skip-storage", "--skip-memory"], dir);
    let report = null;
    try {
      report = JSON.parse(r.stdout);
    } catch {
      report = null;
    }
    const sources = report?.steps?.["env-vars"]?.sources ?? [];
    const prod = sources.find((s) => (s.source === "host" || s.source === "vercel") && s.env === "production");
    check("the snapshot is made", Boolean(report?.zipPath) && existsSync(report.zipPath), (r.stderr || "").trim().slice(-300));
    if (THROUGH_FORGE) {
      const host = sources.find((s) => s.source === "host");
      check("outside a project of the organisation, the backup reads nothing at the host, and says why", host?.ok === false && /not a project of the organisation/.test(host?.error ?? "") && !sources.some((s) => s.source === "vercel"), JSON.stringify(sources));
    } else {
      check("the production pull counts only the values it could read", prod?.vars === 5, JSON.stringify(prod));
      check("... and names the secrets the host never gives back", Array.isArray(prod?.unreadable) && prod.unreadable.includes("SECRET_KEY") && prod.unreadable.includes("DATABASE_URL"), JSON.stringify(prod));
    }
    const local = sources.find((s) => s.source === "local" && s.file === ".env.local");
    check("the project's own files are saved beside it, with their values", local?.ok === true && local.vars === 2, JSON.stringify(local));
  }
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks`);
process.exitCode = failures ? 1 : 0;
