#!/usr/bin/env node
// build-snapshot.mjs - Build a complete snapshot ZIP of a Hypervibe project.
//
// Usage:
//   node build-snapshot.mjs --project <name> [--project-dir <path>] [--out <dir>]
//                           [--skip-storage] [--skip-memory] [--skip-db] [--light-copy]
//                           [--max-untracked-mb <n>]
//
// --max-untracked-mb: a file git does not follow above this size (50 by default) stays out of the
// archive and is named as missing. Raise it to take such a file along.
//
// --light-copy: on top of the complete zip, a second one made to be kept somewhere else than this
// computer (the scheduled cold backup, scripts/save-project/cold-backup.mjs): the same snapshot
// WITHOUT the values of the environment (env/, and any untracked .env file copied with the code:
// they live in the vault and at the host, and a copy that leaves the machine never carries them)
// and without the storage's files (they are the storage's already). Written in the system's
// temporary folder, named in the report (lightZipPath): its caller sends it and removes it.
//
// Produces <out>/<project>-snapshot-<YYYYMMDD-HHMMSS>.zip containing:
//   code/      - git bundle (--all) + package.json + CLAUDE.md + working-changes.patch (if dirty)
//                + untracked/ (the files git does not follow yet) + stashes.bundle (every stash)
//                + _MANQUANTS.txt when something of the code could not be saved (_code.mjs)
//   db/        - schema.json + per-table data .json
//   env/       - .env files read at the project's host, one per environment it keeps
//                (production, preview, development where the host keeps one)
//                + env/local/: the project's own .env files (the only source once
//                a project has left its host, and its development environment at a
//                host that keeps none)
//   storage/   - the project's buckets, one folder each, and _BUCKETS.json (provider,
//                residency) so that a restore keeps the files where they lived
//   memory/    - Claude memory files for this project
//   config/    - the site at its host (host-site.json), the project's jobs on its clock
//                (clock-jobs.json), a project's own worker
//                configuration when it has one, Stripe webhook metadata (no secrets)
//   MANIFEST.md - human-readable description + restore notes
//   SNAPSHOT.json - whether this archive is complete, for the rotation of the old ones (_archive.mjs)
//
// Final stdout = JSON report. Exit 0 on success, 1 on fatal error.

import { manifestExistant } from "../manifest/locate.mjs";
import { resolveConnection } from "../db/connection.mjs";
import { spawnSpec } from "../_spawn.mjs";
import { zipDirectory } from "../_zip.mjs";
import { EXIT } from "../stack/contract.mjs";
import { ENVIRONMENTS } from "../host/contract.mjs";
import { appOf, manifestApp, openHost, readVars } from "../host/host.mjs";
import { openClock } from "../clock/clock.mjs";
import { openForge, snapshotOf } from "../forge/forge.mjs";
import { inventory as zoneInventory, openDns, snapshot as zoneSnapshot } from "../dns/dns.mjs";
import { fetchBeforeBundle } from "./_fetch.mjs";
import { MAX_UNTRACKED_BYTES, gitRepository, saveCode } from "./_code.mjs";
import { sessionFolders } from "./_sessions.mjs";
import { STATEMENT, statementOf } from "./_archive.mjs";
import { tokenMatches } from "../_match.mjs";
import {
  existsSync, mkdirSync, readFileSync, writeFileSync, rmSync,
  cpSync, statSync, readdirSync, unlinkSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { join, resolve, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = fileURLToPath(new URL(".", import.meta.url));

// --- Args ---
const args = process.argv.slice(2);
function arg(name, def = null) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
}
function flag(name) {
  return args.includes(name);
}

const PROJECT = arg("--project");
const PROJECT_DIR = resolve(arg("--project-dir") || process.cwd());
// Default output: the user's Downloads folder when it exists, a Dropbox
// download folder when that is what the machine has, the home folder
// otherwise. The old default (Dropbox/Download only) was the author's own
// setup and did not exist on other machines (reported on 3.1.5).
function defaultOutDir() {
  for (const c of [join(homedir(), "Downloads"), join(homedir(), "Dropbox", "Download")]) {
    if (existsSync(c)) return c;
  }
  return homedir();
}
const OUT_DIR = resolve(arg("--out") || defaultOutDir());
const SKIP_STORAGE = flag("--skip-storage");
const SKIP_MEMORY = flag("--skip-memory");
const SKIP_DB = flag("--skip-db");
const SKIP_ENV = flag("--skip-env");
const LIGHT_COPY = flag("--light-copy");
const MAX_UNTRACKED_MB = Number(arg("--max-untracked-mb"));

if (!PROJECT) {
  console.error("Usage: node build-snapshot.mjs --project <name> [--project-dir <path>] [--out <dir>] [--skip-storage] [--skip-memory] [--skip-db] [--skip-env] [--max-untracked-mb <n>]");
  process.exit(1);
}

if (!existsSync(PROJECT_DIR)) {
  console.error(`Project dir not found: ${PROJECT_DIR}`);
  process.exit(1);
}

const NOW = new Date();
const TS = `${NOW.getFullYear()}${String(NOW.getMonth() + 1).padStart(2, "0")}${String(NOW.getDate()).padStart(2, "0")}-${String(NOW.getHours()).padStart(2, "0")}${String(NOW.getMinutes()).padStart(2, "0")}${String(NOW.getSeconds()).padStart(2, "0")}`;
const SNAP_NAME = `${PROJECT}-snapshot-${TS}`;
const WORK_DIR = join(tmpdir(), `hypervibe-snapshot-${Date.now()}`);
const SNAP_DIR = join(WORK_DIR, SNAP_NAME);

mkdirSync(SNAP_DIR, { recursive: true });

const steps = {};
function logStep(name, status, extra = {}) {
  steps[name] = { status, ...extra };
  process.stderr.write(`[${name}] ${status}${extra.error ? " - " + extra.error : ""}\n`);
}

// The final status is READ from the steps, never assumed. A snapshot whose
// storage came back `partial`, or whose DB dump errored, still produces a
// zip: the run did not crash, so the catch block at the bottom never fires.
// Announcing `ok` there hands the caller a full-success flag for an archive
// with holes, which is the one thing a backup must never do (seen in prod on
// 2026-09-08: `[r2-download] partial` next to `"status": "ok"`).
// `skipped` is deliberate (--skip-* or nothing to back up) and stays `ok`.
// `unverified` is not: the storage could not be checked, the archive may lack files.
function overallStatus() {
  const incomplete = Object.entries(steps)
    .filter(([, s]) => s.status === "partial" || s.status === "error" || s.status === "unverified")
    .map(([step, s]) => ({
      step,
      status: s.status,
      ...(s.error ? { error: s.error } : {}),
      ...(s.missingObjects ? { missingObjects: s.missingObjects } : {}),
      ...(s.missing ? { missing: s.missing, missingCount: s.missingCount } : {}),
    }));
  return { status: incomplete.length > 0 ? "partial" : "ok", incomplete };
}

// Never `shell: true` with an argument array: the shell cuts a path at its
// first space, and the plugin's own scripts (dump-db.mjs) failed on a Windows
// profile like C:\Users\First Last (reported on 3.1.5). _spawn.mjs decides.
// Never Node's default size of an answer either: beyond 1 MB the command is killed, its answer cut.
function run(cmd, argv, opts = {}) {
  const spec = spawnSpec(cmd, argv);
  return spawnSync(spec.file, spec.args, { encoding: "utf8", maxBuffer: 512 * 1024 * 1024, ...opts, shell: spec.shell });
}

function dirSize(p) {
  if (!existsSync(p)) return 0;
  let total = 0;
  for (const entry of readdirSync(p, { withFileTypes: true })) {
    const sub = join(p, entry.name);
    if (entry.isDirectory()) total += dirSize(sub);
    else { try { total += statSync(sub).size; } catch {} }
  }
  return total;
}

function humanSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

// ============================================================
// Step 1: git bundle (code + history + working changes)
// ============================================================
/** How many of the missing things the report names; code/_MANQUANTS.txt names them all. */
const MISSING_SHOWN = 50;

function stepGitBundle() {
  const codeDir = join(SNAP_DIR, "code");
  mkdirSync(codeDir, { recursive: true });

  // The code is saved through git: without a repository none of it is in the archive, which is the
  // largest hole there is, never a part skipped on purpose.
  const { repo, why } = gitRepository(PROJECT_DIR);
  if (!repo) {
    logStep("git-bundle", "error", { error: repo === false ? "not a git repository: the project's code is not in this archive" : `git could not read the project's folder (${why}): its code is not in this archive` });
    return;
  }

  // The branches others pushed since this clone last fetched go into the bundle too (lot 7,
  // defect 26): fetched first, never prompting. A failed fetch is said in the step's report.
  const fromRemote = fetchBeforeBundle(PROJECT_DIR);
  const { bundle, dirty, untracked, stashes, missing } = saveCode({
    projectDir: PROJECT_DIR,
    codeDir,
    workDir: WORK_DIR,
    maxUntrackedBytes: MAX_UNTRACKED_MB > 0 ? MAX_UNTRACKED_MB * 1024 * 1024 : MAX_UNTRACKED_BYTES,
  });

  // Copy a few top-level reference files
  for (const f of ["package.json", "CLAUDE.md", "README.md", ".gitignore"]) {
    const src = join(PROJECT_DIR, f);
    if (existsSync(src)) {
      try { cpSync(src, join(codeDir, f)); } catch {}
    }
  }

  // Something of the code that is not in the archive is a hole: `partial`, each thing named.
  const named = missing.slice(0, 10).map((m) => `${m.what} (${m.reason})`).join("; ");
  const holes = missing.length ? `not saved: ${named}${missing.length > 10 ? `; and ${missing.length - 10} more, listed in code/_MANQUANTS.txt` : ""}` : null;
  const error = [bundle.ok ? null : `the history could not be saved: ${bundle.why}`, holes].filter(Boolean).join("; ");
  logStep("git-bundle", !bundle.ok ? "error" : missing.length ? "partial" : "ok", {
    bundleBytes: bundle.bytes,
    dirty,
    ...(stashes ? { stashes } : {}),
    ...(fromRemote.fetched === true ? { fetched: "the remote's branches fetched first" } : {}),
    ...(fromRemote.fetched === false ? { fetched: false, warning: `the remote could not be fetched (${fromRemote.why}): branches pushed by others since this clone last fetched may be missing from the bundle` } : {}),
    ...(untracked ? { untracked } : {}),
    ...(missing.length ? { missing: missing.slice(0, MISSING_SHOWN), missingCount: missing.length, missingList: "code/_MANQUANTS.txt" } : {}),
    ...(error ? { error } : {}),
  });
}

// ============================================================
// Step 2: env vars (the host's environments, through its facade)
// ============================================================
async function stepEnvVars() {
  if (SKIP_ENV) { logStep("env-vars", "skipped", { reason: "--skip-env" }); return; }

  const envDir = join(SNAP_DIR, "env");
  mkdirSync(envDir, { recursive: true });

  // The host first (each of its environments), through its facade, when a site is recorded for
  // the project or linked in its folder. Then the local .env files, ALWAYS: a project already
  // removed from its host has nothing left there while its .env holds every variable, and a
  // snapshot that said "ok" without them was a trap (reported on 3.1.5).
  const results = [];
  let st = null;
  try {
    st = await openHost({ projectDir: PROJECT_DIR });
    await appOf(st);
  } catch (e) {
    // No site recorded nor linked: nothing to read at a host (`none`), which is no hole.
    results.push(e?.code === EXIT.NOT_FOUND
      ? { source: "host", ok: false, none: true, error: "no site recorded for this project nor linked in its folder" }
      : { source: "host", ok: false, error: String(e?.message || e).slice(0, 200) });
    st = null;
  }
  for (const env of st ? ENVIRONMENTS.filter((e) => (st.module.meta.environments ?? ENVIRONMENTS).includes(e)) : []) {
    const outPath = join(envDir, `${env}.env`);
    try {
      // A secret is never given back by the host: it is not a variable of the backup (copied as a
      // .env it would set the secret empty). Its name is written at the top of the file and in
      // the report, never an empty line.
      const { values, unreadable } = await readVars(st, env);
      const note = unreadable.length
        ? [`# Not given back by the host (secrets it never returns): ${unreadable.join(", ")}`, "# Their value is where the project keeps them: env/local/ for this machine's, the vault or the service's dashboard for production's.", ""]
        : [];
      const lines = Object.entries(values).map(([k, v]) => `${k}="${v}"`);
      writeFileSync(outPath, [...note, ...lines, ""].join("\n"), "utf8");
      results.push({ source: "host", host: st.provider, env, ok: true, vars: lines.length, ...(unreadable.length ? { unreadable } : {}) });
    } catch (e) {
      // An environment the host refuses as one it does not keep (6, UNSUPPORTED) is no failure of
      // the backup: the module's meta.environments already leaves it out, and should a host refuse
      // one anyway, the project's local .env (copied below) is that environment. Said, never ok:false.
      if (e?.code === EXIT.UNSUPPORTED) {
        results.push({ source: "host", host: st.provider, env, kept: false, note: "the host keeps no such environment: the project's local .env is it" });
        continue;
      }
      results.push({ source: "host", env, ok: false, error: String(e?.message || e).slice(0, 200) });
    }
  }

  const localDir = join(envDir, "local");
  for (const dir of [PROJECT_DIR, join(PROJECT_DIR, "apps", "web")]) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!/^\.env(\..+)?$/.test(name) || name.endsWith(".example") || name.endsWith(".sample")) continue;
      const rel = relative(PROJECT_DIR, join(dir, name)).split("\\").join("/") || name;
      const dest = join(localDir, rel);
      try {
        mkdirSync(dirname(dest), { recursive: true });
        cpSync(join(dir, name), dest);
        const lines = readFileSync(dest, "utf8").split("\n").filter((l) => l.trim() && !l.startsWith("#")).length;
        results.push({ source: "local", file: rel, ok: true, vars: lines });
      } catch (e) {
        results.push({ source: "local", file: rel, ok: false, error: String(e).slice(0, 200) });
      }
    }
  }

  // One source that answered does not make up for one that exists and was not read: with the local
  // .env alone, the production's own variables are NOT in the zip, and /delete-project is about to
  // erase them (22/12/2026). No site at all (`none`) is nothing to read, never a hole.
  const anyOk = results.some((r) => r.ok);
  const unread = results.filter((r) => r.ok === false && !r.none);
  logStep("env-vars", !anyOk ? "error" : unread.length ? "partial" : "ok", {
    sources: results,
    ...(!anyOk
      ? { error: "no variables from the host nor from a local .env file" }
      : unread.length
        ? { error: `not read: ${unread.map((r) => `${r.source === "local" ? r.file : `the host's ${r.env ?? "variables"}`} (${r.error})`).join("; ")}` }
        : {}),
  });
}

// ============================================================
// Step 3: DB dump
// ============================================================
function stepDbDump() {
  if (SKIP_DB) { logStep("db-dump", "skipped", { reason: "--skip-db" }); return; }

  const dbDir = join(SNAP_DIR, "db");
  mkdirSync(dbDir, { recursive: true });

  // Find DATABASE_URL in the database facade's ONE order (scripts/db/connection.mjs: .env before
  // .env.local, apps/web, the parents), then in the env file just pulled from the host. This step
  // read .env.local first, under a comment that said the opposite, and could back up another
  // database than the one run-sql and check reach (revue finale, 2.8).
  let connString = resolveConnection({ projectDir: PROJECT_DIR, env: {} })?.url ?? null;
  const pulled = join(SNAP_DIR, "env/production.env");
  if (!connString && existsSync(pulled)) {
    const m = readFileSync(pulled, "utf8").match(/^DATABASE_URL\s*=\s*"?(postgres[^"\r\n]+)"?/m);
    if (m) connString = m[1].replace(/["']$/, "");
  }
  if (!connString) {
    logStep("db-dump", "skipped", { reason: "DATABASE_URL not found in .env / .env.local / env/production.env" });
    return;
  }

  // The connection string reaches the child through its environment, never its arguments:
  // a process list is readable by anything running on the machine.
  const r = run(
    "node",
    [join(SCRIPT_DIR, "dump-db.mjs"), "--out-dir", dbDir, "--project-dir", PROJECT_DIR],
    { env: { ...process.env, DUMP_DB_CONN: connString } },
  );
  let payload = {};
  try {
    const lastLine = (r.stdout || "").trim().split("\n").pop();
    payload = JSON.parse(lastLine);
  } catch {
    payload = { status: "error", reason: "could not parse dump-db output" };
  }
  if (r.status !== 0 || payload.status === "error") {
    logStep("db-dump", "error", { error: payload.reason || (r.stderr || "").slice(0, 200) });
    return;
  }
  // A database that holds no table yet (its /add-db created it and nothing else) has nothing to
  // back up: a deliberate skip, which the run reports as such. The export tells it from tables its
  // role cannot see by the catalog (dump-core.mjs, emptyDatabase), never by the count alone.
  if ((payload.tableCount ?? 0) === 0 && payload.emptyDatabase === true) {
    logStep("db-dump", "skipped", { reason: "the database is reachable and holds no table yet: nothing to back up" });
    return;
  }
  // Loud failure: a DATABASE_URL was found, so finding no table means the dump
  // silently produced nothing. Never report that as a success.
  if ((payload.tableCount ?? 0) === 0) {
    logStep("db-dump", "error", {
      error: "database reachable but 0 table found - the snapshot would contain no data",
    });
    return;
  }
  // "partial" = some tables could not be read. Say it here, or the report calls a backup
  // with holes a success (same rule as the storage download below).
  if (payload.status === "partial") {
    logStep("db-dump", "partial", {
      driver: payload.driver,
      tableCount: payload.tableCount,
      totalRows: payload.totalRows,
      failedTables: payload.failedTables,
      error: payload.reason,
    });
    return;
  }
  logStep("db-dump", "ok", { driver: payload.driver, tableCount: payload.tableCount, totalRows: payload.totalRows });
}

// ============================================================
// Step 4: storage
// ============================================================
// Through the storage facade (scripts/storage/storage.mjs snapshot): the project's own
// S3 keys when its environment holds them, the management plane for the other buckets of
// the project (its manifest, the name /add-storage gives). `unverified` is not `skipped`:
// the storage could not be checked (a closed vault, a missing token), and nothing proves
// the project has no files. It counts as a hole in the final status.
function stepStorage() {
  if (SKIP_STORAGE) { logStep("storage", "skipped", { reason: "--skip-storage" }); return; }

  const storageDir = join(SNAP_DIR, "storage");
  mkdirSync(storageDir, { recursive: true });
  const r = run("node", [
    join(SCRIPT_DIR, "..", "storage", "storage.mjs"), "snapshot",
    "--project", PROJECT,
    "--out-dir", storageDir,
    "--project-dir", PROJECT_DIR,
  ]);
  let payload = {};
  try {
    const lastLine = (r.stdout || "").trim().split("\n").pop();
    payload = JSON.parse(lastLine);
  } catch {
    payload = { status: "error", reason: "could not parse the storage facade's output" };
  }
  // Buckets whose name only resembles the project's are left out on purpose: said.
  const leftOut = Array.isArray(payload.similar) && payload.similar.length ? { similarNotIncluded: payload.similar } : {};
  if (payload.status === "skipped") {
    logStep("storage", "skipped", { reason: payload.reason, ...leftOut });
    return;
  }
  if (payload.status === "unverified") {
    logStep("storage", "unverified", { error: payload.reason, ...(payload.code ? { code: payload.code } : {}) });
    return;
  }
  if (payload.error || payload.status === "error" || !payload.status) {
    logStep("storage", "error", { error: payload.reason || payload.error || (r.stderr || "").slice(0, 200) });
    return;
  }
  // « partial » = des objets manquent. Le dire ici, sinon le compte rendu
  // final annonce un succes complet pour une archive trouee.
  logStep("storage", payload.status === "partial" ? "partial" : "ok", {
    provider: payload.displayName,
    bucketsScanned: payload.bucketsScanned,
    totalObjects: payload.totalObjects,
    totalSize: humanSize(payload.totalBytes || 0),
    ...leftOut,
    ...(payload.status === "partial"
      ? {
          missingObjects: payload.missingObjects,
          ...(payload.missingList ? { missingList: "storage/_MANQUANTS.txt" } : {}),
          errors: (payload.errors || []).slice(0, 5),
        }
      : {}),
  });
}

// ============================================================
// Step 5: Memory files
// ============================================================
function stepMemory() {
  if (SKIP_MEMORY) { logStep("memory", "skipped", { reason: "--skip-memory" }); return; }

  const memoryDir = join(SNAP_DIR, "memory");
  mkdirSync(memoryDir, { recursive: true });

  const claudeProjects = join(homedir(), ".claude", "projects");
  if (!existsSync(claudeProjects)) {
    logStep("memory", "skipped", { reason: "~/.claude/projects not found" });
    return;
  }

  // The folders of the project's own path, of its worktrees and of the folders inside them, by
  // their exact names (_sessions.mjs), never those of a project whose name only resembles this one.
  // Each is copied whole: the transcripts and the session metadata live in it, beside its memory.
  const dirs = readdirSync(claudeProjects);
  const { own, similar } = sessionFolders({ claudeProjects, projectDir: PROJECT_DIR, project: PROJECT });
  const matches = own.map((d) => ({ projectDir: d, srcDir: join(claudeProjects, d) }));
  const leftOut = similar.length ? { similarNotIncluded: similar } : {};
  for (const m of matches) {
    const dest = join(memoryDir, m.projectDir);
    try { cpSync(m.srcDir, dest, { recursive: true }); } catch (e) {
      logStep("memory", "error", { error: e.message });
      return;
    }
  }

  // Also the memory files of OTHER Claude project dirs that mention this
  // project by name: a session opened on the parent folder (C:\dev) keeps
  // its memory there, and a snapshot that only looked at the project's own
  // dir missed it (reported on 3.1.5). Word-boundary match, the same rule
  // as the deletion inventory.
  const mentions = [];
  for (const d of dirs) {
    if (matches.some((m) => m.projectDir === d)) continue;
    const memDir = join(claudeProjects, d, "memory");
    if (!existsSync(memDir)) continue;
    let names = [];
    try { names = readdirSync(memDir); } catch { continue; }
    for (const f of names) {
      if (!f.endsWith(".md")) continue;
      const src = join(memDir, f);
      let text = "";
      try { text = readFileSync(src, "utf8"); } catch { continue; }
      if (!tokenMatches(PROJECT, f) && !tokenMatches(PROJECT, text)) continue;
      const dest = join(memoryDir, "_mentions", d, f);
      try {
        mkdirSync(dirname(dest), { recursive: true });
        cpSync(src, dest);
        mentions.push(`${d}/${f}`);
      } catch {}
    }
  }

  if (matches.length === 0 && mentions.length === 0) {
    logStep("memory", "skipped", { reason: `no Claude folder for this project's path, and no memory file elsewhere mentions "${PROJECT}"`, ...leftOut });
    return;
  }
  logStep("memory", "ok", { matchedDirs: matches.length, mentions: mentions.length, ...(mentions.length ? { mentionFiles: mentions } : {}), ...leftOut });
}

// ============================================================
// Step 6: Configs (the site at its host, the clock, the forge, the zone, a
// project's own worker configuration when it has one, Stripe webhooks metadata)
// ============================================================
async function stepConfigs() {
  const configDir = join(SNAP_DIR, "config");
  mkdirSync(configDir, { recursive: true });
  const captured = {};

  // Resource manifest: the declared identities of everything the project owns
  // in the cloud. Already inside the git bundle, but a restore starts by
  // reading config/ - it belongs here in the clear.
  const manifestFile = manifestExistant(PROJECT_DIR);
  if (manifestFile && existsSync(manifestFile)) {
    cpSync(manifestFile, join(configDir, "resources.json"));
    captured.resourceManifest = true;
  }
  // What the project says it has, by kind: a service this machine holds no key of is "nothing to
  // record" for a project that declares nothing there, and a hole for one that does.
  const declares = (...kinds) => {
    try {
      return (JSON.parse(readFileSync(manifestFile, "utf8")).resources ?? []).some((r) => kinds.includes(r.kind));
    } catch {
      return false;
    }
  };

  // The site at its host, as the host facade designates it (the manifest, else the host tool's
  // link in the folder): what a restore needs to find it again, or to record it anew.
  try {
    const st = await openHost({ projectDir: PROJECT_DIR });
    const recorded = manifestApp(st);
    const site = recorded.app ?? (typeof st.module.localLink === "function" ? st.module.localLink(PROJECT_DIR) : null);
    if (site?.id) {
      const from = recorded.app ? "manifest" : "local link";
      writeFileSync(join(configDir, "host-site.json"), `${JSON.stringify({ provider: st.provider, displayName: st.displayName, site, from }, null, 2)}\n`);
      captured.hostSite = true;
    }
  } catch {
    // No host module resolves here: the resource manifest above still carries the site.
  }

  // The project's jobs on its clock, as the clock carries them (its scheduled tasks, its backup,
  // its reminders): what a restore registers again. Names and schedules, never a value: the
  // project's secret on the clock is put again from its .env.
  try {
    const st = await openClock({ projectDir: PROJECT_DIR });
    const jobs = await st.module.jobs({ project: PROJECT });
    if (jobs.length) {
      writeFileSync(join(configDir, "clock-jobs.json"), `${JSON.stringify({ provider: st.provider, displayName: st.displayName, project: PROJECT, jobs }, null, 2)}\n`);
      captured.clockJobs = jobs.length;
    }
  } catch (e) {
    // No clock set up: nothing to record. That is "not configured" (7) with no reason (no module
    // chosen), `no-key` (no key of the clock on this machine) or `absent` (no clock on the account
    // yet). Any other refusal, "not configured" included (a clock whose region cannot be read, a key
    // that lists no account), is a clock that exists and could not be read: said. The resource
    // manifest above still names the project's scheduled tasks and its backup.
    // Without a key here, a project that declares scheduled tasks or a backup on it has them there.
    const notHere = e?.code === EXIT.NOT_CONFIGURED && (e.reason === undefined || e.reason === "no-key") && !declares("cron-job", "db-backup");
    const nothingSetUp = notHere || (e?.code === EXIT.NOT_CONFIGURED && e.reason === "absent");
    if (!nothingSetUp) captured.clockJobsUnread = String(e?.message || e).slice(0, 200);
  }

  // What the forge keeps of the project (lot 7, 3e): its repository, the NAMES of its secrets, its
  // collaborators, its automations and their state, read through the forge's facade. Never a value:
  // a restore puts the secrets again from the project's .env files.
  try {
    const fg = await openForge({ projectDir: PROJECT_DIR });
    const kept = await snapshotOf(fg);
    writeFileSync(join(configDir, "forge.json"), `${JSON.stringify(kept, null, 2)}\n`);
    captured.forge = {
      secrets: kept.secrets?.length ?? null,
      collaborators: kept.collaborators?.length ?? null,
      automations: kept.automations?.length ?? null,
      ...(kept.unread ? { unread: Object.keys(kept.unread) } : {}),
    };
  } catch (e) {
    // No repository designated (4): a project kept on this machine only, nothing to record. Anything
    // else is said: the git bundle above still carries the code and its automations' files.
    if (e?.code !== EXIT.NOT_FOUND) captured.forgeUnread = String(e?.message || e).slice(0, 200);
  }

  // The project's zone (lot 8, step 5f), when its manifest records one: each zone through the zone
  // host's facade, its records as the host holds them (enough to write them again if the zone is
  // lost, never a secret), and the addresses its routing forwards. A project that records no zone
  // opens nothing; one that does, on a machine that cannot read it, says so in the report.
  if (manifestFile && existsSync(manifestFile)) {
    let declared = [];
    try {
      declared = (JSON.parse(readFileSync(manifestFile, "utf8")).resources ?? []).filter((r) => r.kind === "dns-zone" || r.kind === "email-route");
    } catch {
      // Unreadable: copied above as it is, nothing more to read here.
    }
    if (declared.length) {
      try {
        const dns = await openDns({ projectDir: PROJECT_DIR });
        const recorded = await zoneInventory(dns);
        const zones = [];
        for (const z of recorded.zones.filter((x) => x.found)) {
          const snap = await zoneSnapshot(dns, z.name);
          writeFileSync(join(configDir, `dns-${z.name}.json`), `${JSON.stringify({ provider: dns.provider, displayName: dns.displayName, ...snap }, null, 2)}\n`);
          zones.push(z.name);
        }
        if (zones.length) captured.dnsZones = zones;
        if (recorded.routes.length) {
          const routes = recorded.routes.map(({ address, zone, to, enabled, found, catchAll }) => ({ address, zone, to: to ?? null, enabled: enabled ?? null, found, ...(catchAll ? { catchAll: true } : {}) }));
          writeFileSync(join(configDir, "email-routes.json"), `${JSON.stringify({ provider: dns.provider, routes }, null, 2)}\n`);
          captured.emailRoutes = routes.length;
        }
      } catch (e) {
        captured.dnsUnread = String(e?.message || e).slice(0, 200);
      }
    }
  }

  // The configuration of a worker of the project's own (an older project's), copied as it is when
  // the project has one, and nothing said when it has none: no stack expects it.
  for (const candidate of ["wrangler.toml", "apps/worker/wrangler.toml", "wrangler.jsonc"]) {
    const src = join(PROJECT_DIR, candidate);
    if (existsSync(src)) {
      const destName = candidate.replace(/\//g, "_");
      cpSync(src, join(configDir, destName));
      captured.workerConfig = (captured.workerConfig || []).concat(candidate);
    }
  }

  // Stripe webhooks (URLs + events only - NO secrets)
  const stripeCheck = run("stripe", ["--version"]);
  if (stripeCheck.status === 0) {
    const r = run("stripe", ["webhook_endpoints", "list", "--limit", "100"]);
    if (r.status === 0) {
      // The CLI outputs JSON when stdout is piped
      try {
        const out = r.stdout || "";
        // Some versions wrap output. Try parse line by line if not direct JSON.
        let endpoints = [];
        try {
          const parsed = JSON.parse(out);
          endpoints = parsed.data || parsed;
        } catch {
          // ignore
        }
        const sanitized = (Array.isArray(endpoints) ? endpoints : []).map(e => ({
          id: e.id,
          url: e.url,
          enabled_events: e.enabled_events,
          status: e.status,
          description: e.description,
          metadata: e.metadata,
        }));
        writeFileSync(join(configDir, "stripe-webhooks.json"), JSON.stringify(sanitized, null, 2));
        captured.stripeWebhooks = sanitized.length;
      } catch {}
    }
  }

  // Something that exists and could not be read is a hole in the backup: the step is `partial`, so
  // that whoever reads the status alone (/delete-project, which stops on it) sees it (22/12/2026).
  // What does not exist wrote none of these fields.
  const unread = [
    captured.clockJobsUnread && `the clock (${captured.clockJobsUnread})`,
    captured.forgeUnread && `the forge (${captured.forgeUnread})`,
    captured.forge?.unread?.length && `the forge's ${captured.forge.unread.join(", ")}`,
    captured.dnsUnread && `the domain's zone (${captured.dnsUnread})`,
  ].filter(Boolean);
  logStep("configs", unread.length ? "partial" : "ok", { ...captured, ...(unread.length ? { error: `not read: ${unread.join("; ")}` } : {}) });
}

// ============================================================
// Step 7: Write MANIFEST.md
// ============================================================
function writeManifest() {
  const sizes = {};
  for (const sub of ["code", "db", "env", "storage", "memory", "config"]) {
    sizes[sub] = humanSize(dirSize(join(SNAP_DIR, sub)));
  }

  // What config/ holds is said from what the step captured: a part the project does not have (a
  // worker of its own, Stripe) is not named, as if every project were expected to carry it.
  const configs = steps.configs ?? {};
  const optional = [
    ...(configs.workerConfig ? [`la configuration du worker propre au projet (${configs.workerConfig.map((f) => `\`${f.replace(/\//g, "_")}\``).join(", ")})`] : []),
    ...(configs.stripeWebhooks !== undefined ? ["les webhooks Stripe (\`stripe-webhooks.json\` : adresses et événements, les secrets des webhooks NE sont PAS inclus)"] : []),
  ];
  const configRow = `Le site chez son hébergeur (\`host-site.json\`), le dépôt du projet chez sa forge (\`forge.json\` : sa branche principale, les noms de ses secrets, ses collaborateurs, ses automatismes et leur état, aucune valeur), les tâches planifiées du projet sur son horloge (\`clock-jobs.json\` : horaires et adresses, aucune valeur), la zone du domaine (\`dns-<zone>.json\` : ses enregistrements tels que l'hébergeur de zone les tient, aucun secret) et les adresses que son routage fait suivre (\`email-routes.json\`), chacun quand le projet en a un${optional.length ? `, et ${optional.join(", ")}` : ""}`;

  // What this snapshot lacks, said in the archive itself: whoever restores it reads this first.
  const missing = [];
  // The configs step says each of its holes on a line of its own, below.
  for (const { step, status, error } of overallStatus().incomplete.filter((s) => s.step !== "configs")) missing.push(`L'étape \`${step}\` est \`${status}\`${error ? ` : ${error}` : ""}.`);
  if (configs.clockJobsUnread) missing.push(`L'horloge n'a pas pu être lue (${configs.clockJobsUnread}) : les tâches planifiées du projet ne sont pas dans \`config/\`, le manifeste des ressources les nomme.`);
  if (configs.forgeUnread) missing.push(`La forge n'a pas pu être lue (${configs.forgeUnread}).`);
  for (const part of configs.forge?.unread ?? []) missing.push(`La partie \`${part}\` du dépôt n'a pas pu être lue chez la forge.`);
  if (configs.dnsUnread) missing.push(`La zone du domaine n'a pas pu être lue (${configs.dnsUnread}).`);
  const missingSection = missing.length ? `\n## Ce qui manque à cette sauvegarde\n\n${missing.map((m) => `- ${m}`).join("\n")}\n` : "";

  const md = `# Snapshot - ${PROJECT}

**Date** : ${new Date().toISOString()}
**Source** : ${PROJECT_DIR}
**Outil** : Hypervibe / save-project

## Contenu

| Sous-dossier | Taille | Description |
|---|---|---|
| \`code/\` | ${sizes.code} | Git bundle complet (tout l'historique) + package.json + working-changes.patch si modifs non commitées + \`untracked/\` (les fichiers non suivis par git, copiés) + \`stashes.bundle\` (chaque stash, \`stashes.txt\` en donne la liste) |
| \`db/\` | ${sizes.db} | Schema (\`schema.json\`) + données JSON par table |
| \`env/\` | ${sizes.env} | Variables d'environnement lues chez l'hébergeur, un fichier par environnement qu'il garde (\`production.env\`, \`preview.env\`, et \`development.env\` chez un hébergeur qui en garde un), et copie des fichiers \`.env\` locaux du projet (\`local/\`, qui tiennent aussi l'environnement de développement) |
| \`storage/\` | ${sizes.storage} | Les fichiers stockés en ligne, un dossier par bucket. \`_BUCKETS.json\` donne pour chacun son fournisseur et sa résidence (dans l'UE ou non) |
| \`memory/\` | ${sizes.memory} | Fichiers mémoire Claude du projet, et ceux d'autres dossiers Claude qui le mentionnent (\`_mentions/\`) |
| \`config/\` | ${sizes.config} | ${configRow} |
${missingSection}
## Rapport d'exécution

\`\`\`json
${JSON.stringify(steps, null, 2)}
\`\`\`

## ⚠️ Sécurité

Ce snapshot contient des **secrets en clair** (clés API dans les fichiers \`env/*.env\`).
À traiter comme un fichier sensible :
- Pas de partage sur un canal non chiffré
- Pas de stockage sur un service public
- À déchiffrer / supprimer dès qu'il n'est plus utile

## Restauration

La restauration n'est pas automatisée. Pour reconstruire le projet manuellement :

1. **Code** : \`git clone code/repo.bundle <new-dir>\` puis \`pnpm install\`. Si \`working-changes.patch\` est présent, \`cd <new-dir> && git apply --whitespace=nowarn ../code/working-changes.patch\`. Recopier ensuite dans \`<new-dir>\` le contenu de \`code/untracked/\` (\`code/untracked-links.txt\`, quand il est là, liste les liens à recréer, avec leur cible). Si \`stashes.bundle\` est présent : \`git fetch ../code/stashes.bundle "refs/stashes/*:refs/stashes/*"\` dans \`<new-dir>\`, puis, de la dernière ligne de \`stashes.txt\` à la première, \`git stash store -m "<message>" refs/stashes/<numéro>\` : \`git stash list\` les montre de nouveau, dans leur ordre.
2. **Variables d'env** : \`cp env/production.env <new-dir>/.env\` (ou \`env/local/.env\` si l'hébergeur n'a rien rendu). ⚠️ L'hébergeur ne rend jamais la valeur d'un secret : leurs noms sont en tête de chaque \`env/<environnement>.env\`, sans valeur. Celle du poste est dans \`env/local/\`, celle de production là où le projet la garde (coffre, tableau de bord du service). Pour les renvoyer chez l'hébergeur : la skill \`/_push-env-vars\` d'Hypervibe.
3. **DB** : créer une nouvelle base (\`/add-db\`), puis demander à Claude Code de générer un script de restauration qui lit \`db/schema.json\` et insère depuis les fichiers \`*.json\`.
4. **Stockage** : recréer chaque bucket listé dans \`storage/_BUCKETS.json\` chez le même fournisseur **et dans la même résidence** (une résidence \`eu\` garde les fichiers dans l'Union européenne : c'est souvent un engagement pris auprès des utilisateurs, il ne doit pas se perdre à la restauration), avec \`/add-storage\` d'Hypervibe, puis y renvoyer les fichiers de son dossier. Les clés que le disque ne pouvait pas porter telles quelles sont dans \`storage/_RENAMED.json\`, les fichiers qui manquaient dans \`storage/_MANQUANTS.txt\`.
5. **Webhooks Stripe** : \`config/stripe-webhooks.json\`, quand il est là ; recréer chaque webhook qu'il liste via le dashboard Stripe (les secrets \`whsec_...\` sont nécessairement régénérés à la création).
6. **Tâches planifiées** : \`config/clock-jobs.json\`, quand il est là, liste ce que l'horloge portait pour le projet (tâches planifiées avec leur horaire, sauvegarde de la base, rappels d'échéance). Les réinscrire avec \`/add-cron\` (une tâche à la fois, avec son horaire) et \`/add-backup-db\` d'Hypervibe, une fois le site en ligne : l'horloge appelle l'adresse du site restauré, pas l'ancienne.
7. **Dépôt** : \`config/forge.json\`, quand il est là, dit ce que la forge gardait du projet. Recréer le dépôt (\`/bootstrap\`, ou y pousser le bundle), y remettre chaque secret qu'il nomme (sa valeur vient du \`.env\` du projet, ou de là où le projet la garde), réinviter les collaborateurs (\`/add-collab\`), et remettre en marche les automatismes qui l'étaient.
8. **Zone du domaine** : \`config/dns-<zone>.json\`, quand il est là, garde les enregistrements de la zone au moment de la sauvegarde. Si la zone est perdue, la recréer avec \`/add-domain\` d'Hypervibe, puis demander à Claude Code d'y réécrire ce qui manque depuis ce fichier (par la façade de la zone). \`config/email-routes.json\` liste les adresses que le routage faisait suivre : les recréer avec \`/new-email-address\`.

En cas de doute, ouvrir Claude Code dans le dossier du snapshot et demander :
> *"Voici un snapshot Hypervibe d'un projet à restaurer. Lis le MANIFEST.md et guide-moi pas à pas."*
`;

  writeFileSync(join(SNAP_DIR, "MANIFEST.md"), md);
  writeFileSync(join(SNAP_DIR, STATEMENT), `${JSON.stringify(statementOf({ project: PROJECT, timestamp: TS, status: overallStatus().status, steps }), null, 2)}\n`);
}

// ============================================================
// Step 8: Zip
// ============================================================
async function buildZip() {
  mkdirSync(OUT_DIR, { recursive: true });
  const zipPath = join(OUT_DIR, `${SNAP_NAME}.zip`);
  // Plain Node (scripts/_zip.mjs): no python, no tar. On many Windows machines
  // `python` is only the Microsoft Store stub, and the snapshot used to fail
  // at this very last step (reported on 3.1.5).
  const info = await zipDirectory(SNAP_DIR, zipPath);
  return { zipPath, size: info.bytes, entries: info.entries };
}

/** The copy made to leave this computer (--light-copy): the snapshot without the environment's
 *  values and without the storage's files, with a note that says so. */
async function buildLightZip() {
  const name = `${SNAP_NAME}-light`;
  const lightDir = join(WORK_DIR, "light", name);
  const left = (src) => {
    const rel = relative(SNAP_DIR, src).split("\\").join("/");
    if (rel === "env" || rel.startsWith("env/") || rel === "storage" || rel.startsWith("storage/")) return false;
    // An untracked file of the project that holds values (.env, .env.local...) was copied with the code.
    if (rel.startsWith("code/untracked/") && /^\.env(\.|$)/.test(rel.split("/").pop())) return false;
    return true;
  };
  cpSync(SNAP_DIR, lightDir, { recursive: true, filter: left });
  writeFileSync(join(lightDir, "LIGHT-COPY.md"), [
    "# A light copy",
    "",
    "This archive was made to be kept somewhere else than the computer that made it. It holds the code and its history, the database's data, the project's configuration and its memory.",
    "",
    "It does NOT hold:",
    "- the values of the environment (`env/`): they live in the vault and at the site's host;",
    "- the storage's files (`storage/`): they live in the project's storage.",
    "",
    "The complete snapshot of the same moment is on the computer that made this one. MANIFEST.md describes it: what it says of `env/` and `storage/` applies to that complete snapshot.",
    "",
  ].join("\n"));
  const lightZipPath = join(tmpdir(), `${name}.zip`);
  const info = await zipDirectory(lightDir, lightZipPath);
  return { lightZipPath, lightSize: info.bytes };
}

// ============================================================
// Main
// ============================================================
try {
  stepGitBundle();
  await stepEnvVars();
  stepDbDump();
  stepStorage();
  stepMemory();
  await stepConfigs();
  writeManifest();

  const zipInfo = await buildZip();
  const light = LIGHT_COPY ? await buildLightZip() : null;

  // Cleanup work dir
  try { rmSync(WORK_DIR, { recursive: true, force: true }); } catch {}

  const { status, incomplete } = overallStatus();

  console.log(JSON.stringify({
    status,
    project: PROJECT,
    zipPath: zipInfo.zipPath,
    zipSize: humanSize(zipInfo.size),
    ...(light ? { lightZipPath: light.lightZipPath, lightZipBytes: light.lightSize } : {}),
    timestamp: TS,
    ...(incomplete.length > 0 ? { incompleteSteps: incomplete } : {}),
    steps,
  }, null, 2));
} catch (e) {
  console.error(JSON.stringify({
    status: "error",
    reason: e.message,
    workDir: WORK_DIR,
    steps,
  }, null, 2));
  process.exit(1);
}
