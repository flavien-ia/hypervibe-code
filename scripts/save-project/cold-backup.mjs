#!/usr/bin/env node
// cold-backup.mjs - The cold backup a person's own Claude takes of a project on a schedule
// (decided on 10/12/2026): a complete snapshot kept on this computer, and a light copy of it sent
// to the storage the project's backups go to. No question is asked: it is made to be run by a
// scheduled task, which starts from nothing and has nobody to answer.
//
// Why here and not in the project's repository: the copy a repository makes of its database needs
// a key made for it. This one runs on the person's computer, with what their Claude already holds
// (the vault, the project's folder): nothing to make, nothing to file.
//
//   node cold-backup.mjs run --project <name> [--project-dir <d>] [--out <dir>] [--keep <n>] [--no-storage]
//        The complete snapshot (scripts/save-project/build-snapshot.mjs) into <out> (by default a
//        folder of the person's own, coldFolder), the latest <n> kept there (4), then its light
//        copy (no value of the environment, no file of the storage) into the backups' storage
//        (scripts/storage/backups.mjs), under cold/ in the bucket kept for the project's exports,
//        the latest <n> kept there too. In both places the last complete backup is never removed,
//        however many partial ones came after it (_archive.mjs). Says in one JSON object what it
//        did, and notes the moment of a backup that went well.
//        Exit code 0: the snapshot is on this computer, and `storage` says what became of the
//        copy (a vault that is closed, a storage that refuses: said there, the snapshot stays);
//        `complete` is true only when both went well. 1: the snapshot could not be made.
//   node cold-backup.mjs register   --project <name> [--project-dir <d>] [--every-days <n>]
//        Notes that a scheduled task takes this project's cold backup (the session's notice
//        reads it). unregister forgets it. Neither touches a task: the skill creates and removes it.
//   node cold-backup.mjs status     [--project-dir <d>]      what is noted for this folder
//   node cold-backup.mjs notice     [--project-dir <d>]
//        For the start of a session: one line when a cold backup is scheduled for this folder and
//        the last one that went well is older than twice its period (or never happened). Nothing
//        otherwise. Never fails, never waits: it only reads a file of this computer.
//
// What it keeps, on this computer only, never versioned: ~/.hypervibe/cold-backups.json, one entry
// per project folder (its name, its period, the moment and the file of the last backup that went
// well). No secret, no value.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT } from "../stack/contract.mjs";
import { exportBucket } from "../storage/contract.mjs";
import { archiveState, toRemove } from "./_archive.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const KEEP = 4;
export const EVERY_DAYS = 7;
/** Where the light copies live in the bucket kept for the project's exports: beside the weekly
 *  exports (exports/), which never touch them. */
export const COLD_PREFIX = "cold/";
/** A light copy heavier than this stays on the computer: the storage's management API takes an
 *  object whole, in memory. */
export const LIGHT_MAX_BYTES = 200 * 1024 * 1024;
const VAULT = [EXIT.LOCKED, EXIT.EXPIRED];

const homeOf = (env = process.env) => env.HYPERVIBE_STACK_HOME ?? homedir();
const stateFile = (env) => join(homeOf(env), ".hypervibe", "cold-backups.json");
/** Two spellings of one folder are one entry (case aside on Windows). */
const keyOf = (dir) => {
  const abs = resolve(dir).split("\\").join("/").replace(/\/+$/, "");
  return process.platform === "win32" ? abs.toLowerCase() : abs;
};

export function readState(env = process.env) {
  try {
    const parsed = JSON.parse(readFileSync(stateFile(env), "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
function writeState(state, env = process.env) {
  const file = stateFile(env);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

/** The folder the complete snapshots go to when none is named: the person's documents when the
 *  computer has such a folder, their home otherwise. */
export function coldFolder(project, env = process.env) {
  const home = homeOf(env);
  const documents = join(home, "Documents");
  return join(existsSync(documents) ? documents : home, "Hypervibe backups", project);
}

/** The snapshots of a project in a list of names, newest first: only those this harness writes. */
export function snapshotsIn(names, project, { light = false } = {}) {
  const escaped = project.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const own = new RegExp(`^${escaped}-snapshot-\\d{8}-\\d{6}${light ? "-light" : ""}\\.zip$`);
  return names.filter((n) => own.test(n)).sort().reverse();
}

/**
 * What the start of a session says, or null. `now`: a recette's.
 * @returns {string|null}
 */
export function noticeOf(projectDir, { env = process.env, now = Date.now() } = {}) {
  const entry = readState(env)[keyOf(projectDir)];
  if (!entry || entry.scheduled !== true) return null;
  const every = Number(entry.everyDays) > 0 ? Number(entry.everyDays) : EVERY_DAYS;
  const last = Date.parse(String(entry.lastOk ?? ""));
  const since = Date.parse(String(entry.registeredAt ?? ""));
  const late = every * 2 * 86400 * 1000;
  if (Number.isFinite(last)) {
    if (now - last <= late) return null;
    const days = Math.floor((now - last) / 86400000);
    return `[Hypervibe] The scheduled backup of ${entry.project} last went well ${days} days ago (it is set every ${every} days). Tell the person in one sentence, and offer to take one now (/save-project) and to look at the scheduled task.`;
  }
  if (Number.isFinite(since) && now - since <= late) return null;
  return `[Hypervibe] The scheduled backup of ${entry.project} has never run to its end since it was set. Tell the person in one sentence, and offer to take one now (/save-project) and to look at the scheduled task.`;
}

/** The light copy, sent to the backups' storage: {sent, ...}. Never throws for the storage's own
 *  refusals (the snapshot is on the computer already): a closed vault alone goes up. */
async function sendLight({ project, projectDir, zip, keep, open, whole, folder }) {
  const { openBackupsStorage } = await import("../storage/backups.mjs");
  const { residencyOf } = await import("../db/export.mjs");
  let st;
  try {
    st = await (open ?? openBackupsStorage)({ projectDir });
    const mod = st.module;
    if (typeof mod.objectAccess !== "function" || typeof mod.exportPlace !== "function") {
      return { sent: false, reason: "unsupported", detail: `${st.displayName} cannot take a copy from here.`, procedure: mod.meta?.unsupported?.objectAccess ?? mod.meta?.unsupported?.exportPlace ?? null };
    }
    const size = statSync(zip).size;
    if (size > LIGHT_MAX_BYTES) return { sent: false, reason: "too-large", detail: `The light copy weighs ${Math.round(size / 1048576)} MB: it stays on this computer.` };
    const residency = residencyOf(st);
    const place = await mod.exportPlace(project, { residency, inspect: true });
    const bucket = place.bucket ?? { name: exportBucket(project), residency };
    if (!place.exists) await mod.createBucket(bucket);
    const objects = mod.objectAccess(bucket);
    const key = `${COLD_PREFIX}${basename(zip)}`;
    await objects.put(key, readFileSync(zip), "application/zip");
    const there = (await objects.list()).map((o) => String(o.key ?? ""));
    if (!there.includes(key)) return { sent: false, reason: "not-read-back", detail: `${st.displayName} took the copy and does not list it.`, storage: st.displayName, bucket: bucket.name };
    const cold = snapshotsIn(there.filter((k) => k.startsWith(COLD_PREFIX)).map((k) => k.slice(COLD_PREFIX.length)), project, { light: true });
    // The copy just sent is worth what its snapshot is. An older one is read in the complete
    // snapshot of the same moment while this computer still has it, else in the copy itself.
    const { remove, held } = await toRemove(cold, keep, async (name) => {
      if (name === basename(zip)) return whole ? "complete" : "incomplete";
      const twin = join(folder, name.replace(/-light\.zip$/, ".zip"));
      const state = existsSync(twin) ? archiveState(twin) : "unread";
      if (state !== "unread") return state;
      try {
        return archiveState(await objects.get(`${COLD_PREFIX}${name}`));
      } catch {
        return "unread";
      }
    });
    for (const old of remove) await objects.delete(`${COLD_PREFIX}${old}`);
    return { sent: true, storage: st.displayName, own: st.backups?.own !== false, bucket: bucket.name, key, bytes: size, kept: cold.length - remove.length, removed: remove.length, ...(held.length ? { keptBeyond: held } : {}) };
  } catch (e) {
    if (VAULT.includes(e?.code)) throw e;
    return { sent: false, reason: "refused", detail: String(e?.message ?? e).slice(0, 300), ...(st ? { storage: st.displayName } : {}), ...(e?.procedure ? { procedure: e.procedure } : {}) };
  }
}

/**
 * One cold backup. `snapshot`, `open`: a recette's (what builds the snapshot, what opens the storage).
 * @returns {Promise<{code: number, out: object}>}
 */
export async function run({ project, projectDir = process.cwd(), out = null, keep = KEEP, storage = true, env = process.env, now = new Date(), snapshot = buildSnapshot, open = null } = {}) {
  const dir = resolve(projectDir);
  const folder = resolve(out ?? coldFolder(project, env));
  mkdirSync(folder, { recursive: true });
  const built = snapshot({ project, projectDir: dir, out: folder, light: storage });
  if (VAULT.includes(built.code)) return { code: built.code, out: { ok: false, reason: "vault-closed", detail: "The vault is closed: nothing was made. Open it, then run this again." } };
  if (!built.report?.zipPath || !existsSync(built.report.zipPath)) {
    return { code: EXIT.ERROR, out: { ok: false, reason: "snapshot-failed", detail: String(built.report?.reason ?? built.error ?? "the snapshot could not be made").slice(0, 400) } };
  }
  const report = built.report;
  const whole = report.status === "ok";
  // The latest `keep` on this computer, and nothing else of the folder: only the snapshots of this
  // project, as this harness names them. Partial ones never push out the last complete one.
  const local = snapshotsIn(readdirSync(folder), project);
  const made = basename(report.zipPath);
  const { remove, held } = await toRemove(local, keep, (name) => (name === made ? (whole ? "complete" : "incomplete") : archiveState(join(folder, name))));
  let sent = { sent: false, reason: "not-asked" };
  if (storage) {
    try {
      sent = report.lightZipPath && existsSync(report.lightZipPath)
        ? await sendLight({ project, projectDir: dir, zip: report.lightZipPath, keep, open, whole, folder })
        : { sent: false, reason: "no-light-copy", detail: "The snapshot made no light copy." };
    } catch (e) {
      // A vault that closed between the two: the snapshot is on the computer, the copy is not sent.
      sent = { sent: false, reason: "vault-closed", detail: "The vault is closed: the copy was not sent to the storage." };
    } finally {
      if (report.lightZipPath && existsSync(report.lightZipPath)) {
        try {
          unlinkSync(report.lightZipPath);
        } catch {
          // a temporary file the system clears
        }
      }
    }
  }
  // Only now: the rotation of the copies, above, reads them.
  for (const old of remove) unlinkSync(join(folder, old));
  const well = whole && (!storage || sent.sent === true);
  const state = readState(env);
  const key = keyOf(dir);
  state[key] = {
    ...(state[key] ?? {}),
    project,
    lastRun: now.toISOString(),
    ...(well ? { lastOk: now.toISOString(), lastZip: report.zipPath } : {}),
  };
  writeState(state, env);
  return {
    code: EXIT.OK,
    out: {
      ok: true,
      complete: well,
      project,
      snapshot: { status: report.status, zip: report.zipPath, size: report.zipSize, ...(report.incompleteSteps ? { incompleteSteps: report.incompleteSteps } : {}) },
      folder,
      kept: local.length - remove.length,
      removed: remove.length,
      ...(held.length ? { keptBeyond: held } : {}),
      storage: sent,
    },
  };
}

/** The complete snapshot, by the script /save-project runs: its report, and its exit code. */
function buildSnapshot({ project, projectDir, out, light }) {
  const r = spawnSync(process.execPath, [join(HERE, "build-snapshot.mjs"), "--project", project, "--project-dir", projectDir, "--out", out, ...(light ? ["--light-copy"] : [])], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  let report = null;
  for (const text of [r.stdout, r.stderr]) {
    const start = String(text ?? "").lastIndexOf("\n{\n") >= 0 ? String(text).lastIndexOf("\n{\n") + 1 : String(text ?? "").indexOf("{");
    if (start < 0) continue;
    try {
      report = JSON.parse(String(text).slice(start));
      break;
    } catch {
      report = null;
    }
  }
  return { code: r.status ?? EXIT.ERROR, report, error: (r.stderr || "").slice(-400) };
}

export function register({ project, projectDir = process.cwd(), everyDays = EVERY_DAYS, env = process.env, now = new Date() } = {}) {
  const state = readState(env);
  const key = keyOf(projectDir);
  const days = Number(everyDays) > 0 ? Math.floor(Number(everyDays)) : EVERY_DAYS;
  state[key] = { ...(state[key] ?? {}), project, scheduled: true, everyDays: days, registeredAt: now.toISOString() };
  writeState(state, env);
  return { registered: true, project, everyDays: days, folder: resolve(projectDir) };
}

export function unregister({ projectDir = process.cwd(), env = process.env } = {}) {
  const state = readState(env);
  const key = keyOf(projectDir);
  const was = Boolean(state[key]?.scheduled);
  if (state[key]) {
    state[key] = { ...state[key], scheduled: false };
    writeState(state, env);
  }
  return { unregistered: was };
}

export function status({ projectDir = process.cwd(), env = process.env } = {}) {
  const entry = readState(env)[keyOf(projectDir)] ?? null;
  return { scheduled: entry?.scheduled === true, ...(entry ? { project: entry.project, everyDays: entry.everyDays ?? null, lastRun: entry.lastRun ?? null, lastOk: entry.lastOk ?? null, lastZip: entry.lastZip ?? null } : {}) };
}

// ─── Launched as a script, or imported ────────────────────────────────────────
// Node gives a module its real path and keeps in argv[1] the path as it was typed. Compared as
// they come, the two differ as soon as the plugin is reached through a symbolic link (macOS's
// temporary folder, a ~/.claude kept by a configuration repository): the script then did
// nothing and exited 0, "I could not" read as "nothing to report" (3.3.9).
// Both are read to their real path. The same block in every script, held by
// tests/test-entry-point.mjs.
import { realpathSync as realPathOf } from "node:fs";
import { fileURLToPath as pathOfUrl } from "node:url";
function launchedDirectly() {
  try {
    if (!process.argv[1]) return false;
    const self = realPathOf(pathOfUrl(import.meta.url));
    const launched = realPathOf(process.argv[1]);
    return process.platform === "win32" ? self.toLowerCase() === launched.toLowerCase() : self === launched;
  } catch {
    return false;
  }
}

const isMain = launchedDirectly();
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  const arg = (name) => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const projectDir = arg("--project-dir") ?? process.cwd();
  if (cmd === "notice") {
    // The start of a session: one line or nothing, and never an error.
    try {
      const line = noticeOf(projectDir);
      if (line) console.log(line);
    } catch {
      // nothing to say
    }
    process.exit(0);
  }
  try {
    const project = arg("--project");
    if (["run", "register"].includes(cmd) && !project) throw Object.assign(new Error(`Usage: cold-backup.mjs ${cmd} --project <name> [--project-dir <d>]`), { code: EXIT.ERROR });
    if (cmd === "run") {
      const keep = Number(arg("--keep"));
      const r = await run({ project, projectDir, out: arg("--out") ?? null, keep: Number.isInteger(keep) && keep > 0 ? keep : KEEP, storage: !rest.includes("--no-storage") });
      console.log(JSON.stringify(r.out, null, 2));
      process.exit(r.code);
    }
    if (cmd === "register") console.log(JSON.stringify(register({ project, projectDir, everyDays: arg("--every-days") }), null, 2));
    else if (cmd === "unregister") console.log(JSON.stringify(unregister({ projectDir }), null, 2));
    else if (cmd === "status") console.log(JSON.stringify(status({ projectDir }), null, 2));
    else throw Object.assign(new Error("Usage: cold-backup.mjs <run|register|unregister|status|notice> [--project <name>] [--project-dir <d>]"), { code: EXIT.ERROR });
  } catch (e) {
    console.error(JSON.stringify({ ok: false, error: e?.message ?? String(e) }));
    process.exit(e?.code || EXIT.ERROR);
  }
}
