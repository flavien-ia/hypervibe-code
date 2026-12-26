#!/usr/bin/env node
// test-plugin-check.mjs - Recette: a missing file of the plugin stops the run, said as a damaged
// installation (scripts/plugin-check.mjs).
//
// Beta 3.5.0, 11/11/2026: an antivirus deleted scripts/manifest/manifest.mjs and
// scripts/check-deps.mjs from the plugin's folder. setup-auth-users.mjs printed "check-deps.mjs
// not found" and went on without the forgot-password flow; nothing said the installation was
// damaged. This recette holds:
//   1. the check of /start-hypervibe-code and /update-hypervibe-code: the plugin as shipped is intact; a copy without
//      those two scripts is not, both named, and the remedy given (reinstall, antivirus);
//   2. the library: missingScript, damagedFromOutput, rethrowIfDamaged;
//   3. a real load in the damaged copy (the database facade without its env helper) stops with
//      that message, instead of reading "this harness does not deliver";
//   4. the sources: no script of the plugin tests a sibling script with existsSync to go on
//      without it, setup-auth-users.mjs first.
//
// Nothing here reaches the network, a vault or a project: the plugin is copied to a temporary
// folder, and only that copy loses files.
//
//   node tests/test-plugin-check.mjs

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { damagedFromOutput, missingScript, rethrowIfDamaged } = await import(pathToFileURL(join(ROOT, "scripts", "plugin-check.mjs")).href);

let checks = 0;
let failures = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` : ${detail}` : ""}`);
}
const cli = (root) => {
  const r = spawnSync(process.execPath, [join(ROOT, "scripts", "plugin-check.mjs"), "--root", root], { encoding: "utf8" });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    json = null;
  }
  return { code: r.status, json, out: `${r.stdout}${r.stderr}`.slice(0, 600) };
};

// ── 1. The check of /start-hypervibe-code and /update-hypervibe-code ─────────────────────────────
let r = cli(ROOT);
check("the plugin as shipped: intact, exit 0, nothing missing", r.code === 0 && r.json?.intact === true && r.json.missing.length === 0 && r.json.checked > 20, r.out);

const work = mkdtempSync(join(tmpdir(), "hv-plugin-check-"));
const copy = join(work, "plugin");
try {
  for (const part of ["skills", "scripts", "hooks", "templates", ".claude-plugin"]) {
    if (existsSync(join(ROOT, part))) cpSync(join(ROOT, part), join(copy, part), { recursive: true, filter: (p) => !/[\\/]node_modules([\\/]|$)/.test(p) });
  }
  r = cli(copy);
  check("an exact copy is intact too", r.code === 0 && r.json?.intact === true, r.out);

  const gone = ["scripts/manifest/manifest.mjs", "scripts/check-deps.mjs"];
  for (const g of gone) rmSync(join(copy, g));
  r = cli(copy);
  const named = (r.json?.missing ?? []).map((m) => m.file);
  check("the two scripts an antivirus deleted: damaged, exit 1, both named", r.code === 1 && r.json?.intact === false && gone.every((g) => named.includes(g)), r.out);
  check("... and the message says to reinstall, and why on Windows", /PLUGIN_DAMAGED/.test(r.json?.message ?? "") && /reinstall the plugin/.test(r.json?.message ?? "") && /antivirus/.test(r.json?.message ?? "") && /reduced mode/.test(r.json?.message ?? ""), r.out);

  // ── 3. A real load in the damaged copy ─────────────────────────────────────
  // An organisation's harness never delivers a connection itself, and reads no helper for it.
  const organisation = /^hypervibe-(?:code-enterprise|enterprise)-/.test(JSON.parse(readFileSync(join(ROOT, ".claude-plugin", "plugin.json"), "utf8")).name ?? "");
  if (!organisation) {
    rmSync(join(copy, "scripts", "push-env-vars.mjs"));
    const load = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(join(copy, "scripts", "db", "db.mjs")).href)});`], { encoding: "utf8" });
    check("the database facade without its env helper: stops, said as a damaged installation", load.status !== 0 && /PLUGIN_DAMAGED/.test(load.stderr) && /push-env-vars\.mjs/.test(load.stderr), load.stderr.slice(-400));
  }

  // ── 2. The library ──────────────────────────────────────────────────────────
  check("missingScript: a file that is there, null", missingScript(join(ROOT, "scripts", "plugin-check.mjs")) === null);
  const m = missingScript(join(copy, "scripts", "check-deps.mjs"), { root: copy });
  check("missingScript: a file that is gone, the message, with its path in the plugin", /PLUGIN_DAMAGED/.test(m ?? "") && /scripts\/check-deps\.mjs/.test(m ?? ""), m);
  const out = `node:internal/modules/esm/resolve\nError [ERR_MODULE_NOT_FOUND]: Cannot find module '${join(copy, "scripts", "manifest", "manifest.mjs")}' imported from x`;
  check("damagedFromOutput: a child that died on a missing module of the plugin", /scripts\/manifest\/manifest\.mjs/.test(damagedFromOutput(out, { root: copy }) ?? ""));
  check("damagedFromOutput: a missing module of the PROJECT is not the plugin's to judge", damagedFromOutput(`Cannot find module '${join(work, "project", "node_modules", "x", "index.js")}'`, { root: copy }) === null);
  check("damagedFromOutput: an ordinary failure, null", damagedFromOutput("Error: the vault is locked", { root: copy }) === null);
  let thrown = null;
  try {
    const e = new Error(`Cannot find module '${join(copy, "scripts", "check-deps.mjs")}' imported from y`);
    e.code = "ERR_MODULE_NOT_FOUND";
    rethrowIfDamaged(e, { root: copy });
  } catch (e) {
    thrown = e;
  }
  check("rethrowIfDamaged: a missing module of the plugin becomes the damaged installation", thrown?.code === "PLUGIN_DAMAGED" && /check-deps\.mjs/.test(thrown.message));
  const other = new Error("something else");
  thrown = null;
  try {
    rethrowIfDamaged(other, { root: copy });
  } catch (e) {
    thrown = e;
  }
  check("rethrowIfDamaged: any other error is thrown again as it is, never swallowed", thrown === other);
} finally {
  rmSync(work, { recursive: true, force: true });
}

// ── 4. The sources ────────────────────────────────────────────────────────────
const src = (f) => readFileSync(join(ROOT, "scripts", f), "utf8");
if (existsSync(join(ROOT, "scripts", "setup-auth-users.mjs"))) {
  const s = src("setup-auth-users.mjs");
  check("setup-auth-users: check-deps missing is no longer a warning that disables the forgot-password flow", !/check-deps\.mjs not found/.test(s) && /missingScript\(checkDeps\);\s*if \(damaged\) fail\(damaged\)/.test(s));
  check("setup-auth-users: a check-deps that died on a missing module stops too", /damagedFromOutput\(/.test(s));
  check("setup-auth-users: the messages merge missing stops, never skipped", !/_i18n-merge-messages\.mjs missing/.test(s));
}

// A sibling script named by a variable (const x = join(<the plugin's folder>, ..., "y.mjs")) and
// then tested with existsSync(x): the form that went on without it. Each exception says why.
const ALLOWED = [
  // A provider's module asked by its name: a harness that does not ship that provider has none.
  ["clock/providers/cloudflare-worker/index.mjs", "if (!existsSync(index)) return null;"],
  ["clock/providers/scaleway-jobs/index.mjs", "if (!existsSync(index)) return null;"],
  // A harness that does not carry the pipeline says so, with its procedure.
  ["host/providers/scaleway/index.mjs", "if (!existsSync(file)) throw unsupported("],
  // The rescue of a connection on an exit path: it says the connection was not written, and how.
  ["setup-db.mjs", "if (!existsSync(helper)) return { ok: false, helper };"],
];
function files(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "tests") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) files(full, out);
    else if (name.endsWith(".mjs") && !name.endsWith(".test.mjs")) out.push(full);
  }
  return out;
}
const offenders = [];
const ASSIGN = /const (\w+) = (?:path\.)?join\((?:__dirname|HERE|SCRIPTS|PLUGIN_ROOT|SCRIPT_DIR|ICI|here|ici)\b[^)]*\.mjs["']\)/g;
for (const f of files(join(ROOT, "scripts"))) {
  const text = readFileSync(f, "utf8");
  const name = relative(join(ROOT, "scripts"), f).split("\\").join("/");
  for (const [, v] of text.matchAll(ASSIGN)) {
    for (const line of text.split("\n").filter((l) => l.includes(`existsSync(${v})`))) {
      if (!ALLOWED.some(([file, snippet]) => file === name && line.includes(snippet))) offenders.push(`${name}: ${line.trim()}`);
    }
  }
}
check("no script tests a sibling script with existsSync to go on without it (missingScript instead)", offenders.length === 0, offenders.join(" | "));

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures) process.exit(1);
