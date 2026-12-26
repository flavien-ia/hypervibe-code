// export.mjs - The weekly export of a project's database by the project's own repository (lot 7,
// step 6): the one backup where the database's provider keeps nothing that can be restored, a copy
// kept OUTSIDE the provider where it keeps copies of its own inside itself (decided on 09/12/2026:
// an account that is closed, or a provider that is down, takes those with the database). Reached
// through the database's facade:
//
//   node db.mjs export-status <project> [--project-dir <d>]
//        What is in place, read without changing anything: whether the database needs it (and when
//        not, where its backups are), the repository, its automation and schedule, the six secrets
//        by their names, the files of the project's folder against this harness's, the last runs,
//        the exports' bucket and the exports it keeps, and what is wrong (`problems`).
//   node db.mjs export-setup <project> [--dry-run] [--schedule "<five fields>"] [--rotate-key]
//                                      [--replace-customised] [--no-run] [--project-dir <d>]
//                                      [--storage <storage module> [--storage-preset <p>] [--storage-residency <r>]]
//        Puts the export in place, in an order that never leaves an automation without its keys:
//        the exports' bucket and its key (checked before anything is filed), the database's
//        read-only key, the six secrets of the repository, read back by their names; then the files
//        written into the project's folder (the script and what it carries, the automation after
//        them). The harness does not publish: the person commits, pushes and publishes as usual.
//        Once the automation is on the default branch as written, the same command arms its
//        schedule where the forge keeps one apart, and one export by hand, followed to its end,
//        proves it. --dry-run says what it would do and meets the refusals the real run would meet.
//   node db.mjs export-run <project> [--project-dir <d>]     one export now, followed to its end
//
// What is the database module's: whether the project needs it, the key the export reads with and
// its certificate authority (exportAccess). The storage module's: the bucket of the exports and the
// key bounded to it (exportPlace), checked here (export-key.mjs). WHICH storage: the project's own,
// unless the project chose another for its backups (scripts/storage/backups.mjs; --storage records
// that choice in the project's stack manifest). The forge module's: the
// automation, the secrets, the schedule, the runs (the verbs of the export, scripts/forge/
// contract.mjs). This file ties them, and names no provider. In an organisation, the administrator
// sets it up: a collaborator's harness manages no database (MANAGES_DATABASES), and refuses.
//
// An export is never removed from here: stopping one is the person's gesture (EXPORT.md#stop). Its
// bucket and the exports in it outlive its keys.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { EXIT, ProviderError, unsupported } from "../stack/contract.mjs";
import { resolveConnection } from "./connection.mjs";
import { EXPORT } from "./contract.mjs";
import { MANAGES_DATABASES } from "./credentials.mjs";
import { exportFiles } from "./export/bundle.mjs";
import { defaultBucket, exportBucket } from "../storage/contract.mjs";
import { EXPORT_KEY_FIELDS, exportKeyOf } from "../storage/credentials.mjs";
import { checkExportKey } from "../storage/export-key.mjs";
import { manifestBuckets } from "../storage/storage.mjs";
import { openBackupsStorage, recordBackupsDestination } from "../storage/backups.mjs";
import { markShipped, untouchedShipped } from "../forge/contract.mjs";
import { openForge, projectRepository } from "../forge/forge.mjs";

/** The sheet of the export, from the harness root: what every `procedure` of this file points to. */
export const SHEET = "scripts/db/EXPORT.md";
/** The repository's secrets the export reads, in EXPORT's order. */
const SECRET_NAMES = Object.values(EXPORT.env);
/** The five of them that are the storage's: the place, and the key bounded to it. */
const STORAGE_SECRETS = [EXPORT.env.endpoint, EXPORT.env.region, EXPORT.env.bucket, EXPORT.env.accessKeyId, EXPORT.env.secretAccessKey];
/** A week, and what a forge allows itself beyond a run's schedule: a scheduled export older than
 *  this has not run when it should. */
const WEEK_SECONDS = 7 * 86400;
const SLACK_SECONDS = 86400;
const normal = (s) => String(s ?? "").replace(/\r\n/g, "\n");
/** The vault's own answers: a closed vault is never taken for a forge that could not be read. */
const VAULT = [EXIT.LOCKED, EXIT.EXPIRED];

/** A collaborator's harness manages no database: the administrator sets the export up. */
export function mayManage() {
  if (MANAGES_DATABASES === true) return;
  throw new ProviderError(EXIT.UNSUPPORTED, "In an organisation, the administrator sets up and reads the weekly export of a project's database, from their harness: a collaborator's manages no database. Nothing was done.", { procedure: `${SHEET}#organisation` });
}

/** The database's side. A module that carries exportAccess can be exported: `only` when its
 *  provider keeps nothing that can be restored (the export is then the one backup), false when it
 *  keeps copies of its own inside itself (`meta.ownBackups`: the export is a copy kept OUTSIDE the
 *  provider on top of them, and `backups` says where the provider's are). A module that does not
 *  carry it, or not for the database at hand (`meta.exportable()`), says where its backups are. */
export function needed(db) {
  const own = db.module.meta?.ownBackups ?? null;
  // A module that carries the verb for some of its databases only (a preset that manages them)
  // says so (`meta.exportable()`): the others have no export, and their backups are said.
  const carried = typeof db.module.exportAccess === "function" && (typeof db.module.meta?.exportable !== "function" || db.module.meta.exportable() === true);
  if (!carried) return { needed: false, procedure: db.module.meta?.unsupported?.exportAccess ?? own?.procedure ?? null };
  return own ? { needed: true, only: false, backups: own.procedure ?? null } : { needed: true, only: true };
}

/** What the export is to its database, in the answers: its one backup, or a copy kept outside its
 *  provider on top of the provider's own. */
const servesOf = (side) => ({ serves: side.only ? "only-backup" : "outside-copy", ...(side.backups ? { backups: side.backups } : {}) });

/** How long between two runs of a schedule: a month for one that names a day of the month and no
 *  day of the week, a week otherwise (what this harness writes). */
function periodOf(schedule) {
  const f = String(schedule ?? "").trim().split(/\s+/);
  const monthly = f.length === 5 && /^\d+$/.test(f[2]) && f[4] === "*";
  return monthly ? { seconds: 31 * 86400, said: "a month" } : { seconds: WEEK_SECONDS, said: "a week" };
}

/**
 * What an export may make leave the database in a month, against what its plan lets out (rule 6:
 * the figure is limits()'s, the weight is read where the database is, nothing is guessed). The
 * worst case is counted: every table read at every run (a table that has not moved is not read
 * again, which only lowers it). null when the plan has no such ceiling, or the weight is not said.
 * @returns {Promise<{sizeBytes: number, share: number, monthly: boolean}|null>}
 */
async function volumeOf(db, database) {
  const cap = Number(db.module.limits?.()?.perDatabase?.egressGB);
  if (!Number.isFinite(cap) || cap <= 0) return null;
  let bytes = null;
  try {
    bytes = (await db.module.exportAccess(database, { inspect: true })).sizeBytes ?? null;
  } catch (e) {
    if (VAULT.includes(e?.code)) throw e;
    return null;
  }
  if (bytes === null || !Number.isFinite(bytes)) return null;
  const share = (bytes * 52) / 12 / (cap * 1073741824);
  return { sizeBytes: bytes, share: Math.round(share * 1000) / 1000, monthly: share > EXPORT.egressShare };
}

/** The forge of the project, opened with this harness's identity, and the export's verbs of its
 *  module; a module without them: "not supported", with its own procedure. `given`: a recette's. */
async function forgeOf(projectDir, given) {
  const fg = given ?? (await openForge({ projectDir }));
  const mod = fg.module;
  for (const verb of ["exportPath", "exportText", "readExport", "exportAutomation", "exportRuns", "runExport", "exportPage", "ciFiles", "setSecret", "secretNames", "waitRun"]) {
    if (typeof mod[verb] !== "function") throw unsupported(fg.provider ?? mod.meta?.provider, "the weekly export of a database", mod.meta?.unsupported?.[verb] ?? `${SHEET}#forge`);
  }
  return { ...fg, layout: mod.meta.ciLayout, S: mod.meta.scheduler ?? {} };
}

/** The storage the project's backups go to (scripts/storage/backups.mjs: the project's own unless
 *  its stack manifest names another), opened with this harness's identity, and its exportPlace; a
 *  module without it: "not supported", with its own procedure. `given`: a recette's.
 *  `destination`: one that is not recorded yet ({provider, residency}), for the call that asks. */
export async function storageOf(projectDir, given, destination = null) {
  const st = given ?? (await openBackupsStorage({ projectDir, ...(destination ? { entry: destination } : {}) }));
  if (typeof st.module.exportPlace !== "function") throw unsupported(st.provider ?? st.module.meta?.provider, "the bucket of the weekly exports", st.module.meta?.unsupported?.exportPlace ?? `${SHEET}#storage`);
  return st;
}

/** The forge can be used from here, or the person is told what to do (7). A closed vault keeps its
 *  own code; a forge that could not be reached is said to retry, never "not signed in". */
async function forgeReady(fg, nothing) {
  let reach;
  try {
    reach = await fg.module.status();
  } catch (e) {
    if (VAULT.includes(e?.code)) throw e;
    reach = { signedIn: false, reason: "unreachable", detail: e?.message || String(e) };
  }
  if (reach?.signedIn) return;
  if (reach?.reason === "vault-closed") throw new ProviderError(EXIT.LOCKED, `${reach.detail ?? "The vault is closed: open it, then retry."} ${nothing}`);
  if (reach?.reason === "unreachable") {
    throw new ProviderError(EXIT.ERROR, `The forge could not be reached (${reach.detail ?? "no answer"}). ${nothing} Retry in a moment.`, { reason: "unreachable", state: "unknown", procedure: `${SHEET}#forge` });
  }
  throw new ProviderError(EXIT.NOT_CONFIGURED, `The forge cannot be used from here (${reach?.detail ?? reach?.reason ?? "nobody is signed in"}). ${nothing}`, { reason: "forge-not-ready", procedure: `${SHEET}#forge` });
}

/**
 * Whether the folder the export works in is the named project's (revue finale, 2.5). The export
 * takes its database by its name and its repository from the folder, and nothing compared the two:
 * run from the clone of another project, it filed the key to this project's database among THAT
 * repository's secrets, and its status read that repository's export as this one's. The folder
 * designates its database by its manifest (an identifier), else by its own connection (the database
 * answering on its host), else by a host its manifest recorded; a folder that designates none is not
 * taken for the project's either.
 * @returns {Promise<{ok: true}|{ok: false, reason: "another-project"|"not-the-project", detail: string}>}
 */
export async function folderDesignates(db, projectDir, database) {
  // db.mjs imports this file: what it carries is reached when the check runs, never at load.
  const { adoptionOf, manifestDatabases } = await import("./db.mjs");
  const opened = { ...db, projectDir };
  const declared = manifestDatabases(opened).databases;
  const other = (what) => ({ ok: false, reason: "another-project", detail: `The folder ${projectDir} is another project's: ${what}, not the database ${database.name} (${database.id}).` });
  const withId = declared.filter((d) => d.id);
  if (withId.length) return withId.some((d) => d.id === database.id) ? { ok: true } : other(`its manifest declares ${withId.map((d) => d.name ?? d.id).join(", ")}`);
  const own = resolveConnection({ projectDir, env: {} });
  if (own) {
    const adopted = await adoptionOf(opened, own.url).catch(() => null);
    if (adopted?.resolved) return adopted.entry?.id === database.id ? { ok: true } : other("its own connection reaches another database");
    if (adopted?.ours === false) return other("its own connection reaches another provider's database");
    if (adopted?.host && database.host && adopted.host === database.host) return { ok: true };
  }
  if (database.host && declared.some((d) => d.host && d.host === database.host)) return { ok: true };
  return { ok: false, reason: "not-the-project", detail: `The folder ${projectDir} names no database of ${database.name} (none in its manifest, no connection of its own): run it from the project's own folder or a clone of its repository (--project-dir).` };
}

/** The buckets the exports' key must never reach: the site's, and every other the project's
 *  manifest declares. */
function othersOf(st, project) {
  const declared = manifestBuckets(st).buckets.map((b) => b.name);
  return [...new Set([defaultBucket(project), ...declared])].filter((name) => name !== exportBucket(project));
}

/** Where the exports live: the residency of the project's own bucket, the EU when the manifest
 *  says nothing (rule 1 of the storage contract). In another storage than the project's own, a
 *  residency of the project's bucket means nothing: the one the destination was given, else the EU. */
export function residencyOf(st) {
  if (st.backups && st.backups.own === false) return st.backups.residency ?? "eu";
  return manifestBuckets(st).buckets.find((b) => !b.shared && b.residency)?.residency ?? "eu";
}

/** Where the backups go, in the answers: the project's own storage, or another one, and who said
 *  so. Nothing for a storage a recette handed over. */
const destinationOf = (st) => (st.backups ? { destination: { storage: st.provider, own: st.backups.own, source: st.backups.source } } : {});

/** The schedule an export runs on: the one asked for, else the one in place, else EXPORT's. */
const scheduleOf = (asked, inPlace) => String(asked ?? inPlace ?? EXPORT.schedule).trim().split(/\s+/).join(" ");

/** The files of the export in the project's folder: the script and what it carries, the forge's
 *  context beside them, the automation, then the one file a forge reads to find its automations,
 *  where it reads one (ciRoot). Paths from the repository's root. */
function wantedFiles(fg, { authority, schedule }) {
  const scripts = [...exportFiles({ authority }), ...fg.module.ciFiles()].map((f) => ({ path: `${fg.layout.scripts}/${f.path}`, content: f.content, kind: "script" }));
  const automation = { path: fg.module.exportPath(), content: markShipped(fg.module.exportText({ schedule, timezone: null, script: EXPORT.script, env: SECRET_NAMES })), kind: "workflow" };
  const r = typeof fg.module.ciRoot === "function" ? fg.module.ciRoot() : null;
  const roots = r ? [{ path: r.path, content: r.content, kind: "root", keeps: r.keeps, procedure: r.procedure ?? null }] : [];
  return [...scripts, automation, ...roots];
}

/** current (as this harness writes it), absent, older (a script that differs, or an automation the
 *  harness wrote that nobody edited: replaced), customised (an automation someone edited, that
 *  still runs the export: kept unless the person says to replace it; the forge's root file of the
 *  person's own that includes the automations: always kept), review (a root file of the person's
 *  own that does not include them: never replaced). */
function stateOf(projectDir, file) {
  const abs = join(projectDir, file.path);
  if (!existsSync(abs)) return "absent";
  const now = normal(readFileSync(abs, "utf8"));
  if (now === normal(file.content)) return "current";
  if (file.kind === "root") {
    if (untouchedShipped(now)) return "older";
    return file.keeps?.(now) ? "customised" : "review";
  }
  if (file.kind !== "workflow" || untouchedShipped(now)) return "older";
  return now.includes(EXPORT.script) ? "customised" : "older";
}

/** An automation the forge does not know yet (its file just published): no state of its own. */
const unknownToTheForge = (a) => !a || (a.state === "unknown" && (a.detail === null || a.detail === undefined));

/** How the export itself stands, from its runs: "running", "silent" (its last scheduled run is
 *  older than its schedule's period, a week or a month, and what the forge allows itself), "idle" (set too recently to have run),
 *  "asleep" (the forge does not run it), "unknown". */
function standing(info, scheduled, schedule) {
  if (unknownToTheForge(info)) return "unknown";
  if (info.state !== "active") return "asleep";
  const last = scheduled[0]?.at ?? null;
  const t = Date.parse(String(last ?? info.updatedAt ?? info.createdAt ?? ""));
  if (!Number.isFinite(t)) return "unknown";
  const overdue = Date.now() - t > (periodOf(schedule).seconds + SLACK_SECONDS) * 1000;
  return last ? (overdue ? "silent" : "running") : overdue ? "silent" : "idle";
}

/** The exports the bucket keeps, newest first, read with the storage's management key where its
 *  module lists objects (objectAccess): the export's own key never leaves the repository. */
async function exportsIn(st, bucket) {
  if (typeof st.module.objectAccess !== "function") return null;
  const objects = await st.module.objectAccess(bucket).list();
  const days = new Set();
  for (const o of objects) {
    const m = /^exports\/(\d{4}-\d{2}-\d{2})\//.exec(String(o.key ?? ""));
    if (m) days.add(m[1]);
  }
  const sorted = [...days].sort().reverse();
  return { count: sorted.length, newest: sorted[0] ?? null };
}

/**
 * What exports the project's database, read without changing anything.
 * @returns {Promise<object>} `export`: "set", "absent", "not-needed" (its provider keeps backups of
 *   its own: `procedure` says where), "unsupported" (this forge, or this storage, carries no export)
 *   or "unknown" (it could not be read, which is never "absent")
 */
export async function exportStatus(db, project, opts = {}) {
  mayManage();
  const side = needed(db);
  if (!side.needed) return { export: "not-needed", database: db.displayName, procedure: side.procedure };
  if (side.only) return readStatus(db, project, side, opts);
  // A copy kept outside a provider that keeps its own: the database is backed up by other means,
  // and whatever keeps this export from being read (a forge that is not set up, a manifest that
  // cannot be read) is an export that is not known, never a stop. A closed vault stays its own answer.
  try {
    return await readStatus(db, project, side, opts);
  } catch (e) {
    if (VAULT.includes(e?.code)) throw e;
    return { ...servesOf(side), export: "unknown", reason: "unreadable", detail: e?.message || String(e), ...(e?.procedure ? { procedure: e.procedure } : {}) };
  }
}

async function readStatus(db, project, side, { projectDir = db.projectDir, forge: givenForge, storage: givenStorage } = {}) {
  let fg;
  let st;
  try {
    fg = await forgeOf(projectDir, givenForge);
    st = await storageOf(projectDir, givenStorage);
  } catch (e) {
    if (e?.code !== EXIT.UNSUPPORTED) throw e;
    return { ...servesOf(side), export: "unsupported", reason: e.message, ...(e.procedure ? { procedure: e.procedure } : {}) };
  }
  try {
    await forgeReady(fg, "Nothing was read.");
  } catch (e) {
    if (VAULT.includes(e?.code)) throw e;
    return { ...servesOf(side), export: "unknown", reason: e.reason, detail: e.message, procedure: e.procedure };
  }
  let repository;
  try {
    repository = projectRepository(fg).repo;
  } catch (e) {
    if (e?.code !== EXIT.NOT_FOUND) throw e;
    // A repository that could not be designated is not one without an export (rule 5).
    return { ...servesOf(side), export: "unknown", reason: "no-repository", detail: e.message, procedure: `${SHEET}#repository` };
  }
  // The folder's repository is read as the export of THIS project's database only when the folder
  // is that project's (revue finale, 2.5).
  let database;
  try {
    database = await db.module.findDatabase(project);
  } catch (e) {
    if (VAULT.includes(e?.code)) throw e;
    return { ...servesOf(side), export: "unknown", repository, reason: e?.code === EXIT.NOT_FOUND ? "no-database" : "unreachable", detail: e?.message || String(e) };
  }
  const where = await folderDesignates(db, projectDir, database);
  if (!where.ok) return { ...servesOf(side), export: "unknown", repository, reason: where.reason, detail: where.detail, procedure: `${SHEET}#repository` };
  const head = { repository, forge: fg.displayName, storage: st.displayName, ...destinationOf(st), database: db.displayName, ...servesOf(side) };
  let info;
  try {
    info = await fg.module.exportAutomation(repository);
  } catch (e) {
    return { ...servesOf(side), export: "unknown", ...head, reason: "unreachable", detail: e?.message || String(e) };
  }
  // The files of the project's folder, against what this harness writes for the schedule in place.
  const said = info ? fg.module.readExport(info.text) : null;
  if (info && !said) return { ...servesOf(side), export: "unknown", ...head, reason: "not-an-export", detail: `${fg.module.exportPath()} of ${repository} is not an export's automation: it was written by hand, or by something else.`, procedure: `${SHEET}#edited` };
  if (!info) return { ...servesOf(side), export: "absent", ...head, procedure: `${SHEET}#setup` };

  const problems = [];
  let names;
  let scheduled = [];
  let last = null;
  let place = null;
  let exports = null;
  try {
    names = await fg.module.secretNames(repository);
    if (!unknownToTheForge(info)) {
      scheduled = await fg.module.exportRuns(repository, { limit: 3 });
      last = (await fg.module.exportRuns(repository, { limit: 1, anyStart: true }))[0] ?? null;
    }
  } catch (e) {
    return { ...servesOf(side), export: "unknown", ...head, reason: "unreachable", detail: e?.message || String(e) };
  }
  try {
    place = await st.module.exportPlace(project, { residency: residencyOf(st), inspect: true });
    if (place.exists) exports = await exportsIn(st, place.bucket);
  } catch (e) {
    if (VAULT.includes(e?.code)) throw e;
    problems.push(`the exports' bucket could not be read (${e?.message || e}): whether the exports are there is not known`);
  }
  // The automation as this harness writes it; the database's authority is not read here (it would
  // ask the provider for its export key's state): a script that differs only by it is said older.
  let files = null;
  try {
    files = wantedFiles(fg, { authority: null, schedule: said.schedule }).map((f) => ({ path: f.path, state: stateOf(projectDir, f) }));
  } catch (e) {
    problems.push(`the export's files could not be compared (${e?.message || e})`);
  }
  const missing = SECRET_NAMES.filter((n) => !names.has(n));
  const state = standing(info, scheduled, said.schedule);
  if (missing.length) problems.push(`the repository does not hold ${missing.join(", ")}: every export fails until they are set (export-setup)`);
  if (state === "asleep") problems.push(info.state === "unarmed" ? "the forge keeps no schedule to run the export: nothing exports the database (export-setup arms it)" : `the forge does not run the export (${info.state}${info.detail ? `: ${info.detail}` : ""}): nothing exports the database`);
  if (state === "silent") problems.push(`the export is silent: its last scheduled run is more than ${periodOf(said.schedule).said} old`);
  if (last?.ok === false) problems.push("the last export FAILED: what its run printed says why (the export's page)");
  if (place && !place.exists) problems.push(`the exports' bucket ${place.bucket?.name ?? exportBucket(project)} does not exist: every export fails (export-setup makes it)`);
  if (files?.some((f) => f.state === "review")) problems.push("the repository's own root file does not include the export's automation: the forge never runs it");
  if (files?.some((f) => f.state === "older" || f.state === "absent")) problems.push("what the export runs is not what this harness ships (export-setup brings it up to date, then publish)");
  return {
    export: "set",
    ...head,
    schedule: said.schedule,
    automation: info.state,
    state,
    lastRun: last ? { at: last.at, ok: last.ok } : null,
    secrets: { present: SECRET_NAMES.filter((n) => names.has(n)), missing },
    files,
    bucket: place ? { name: place.bucket?.name ?? exportBucket(project), exists: Boolean(place.exists) } : null,
    exports,
    problems,
    page: fg.module.exportPage(repository),
  };
}

/** One export now: THIS run, started at the forge by the identifier it gives for it, followed to
 *  its end. */
async function runNow(fg, repository) {
  const started = await fg.module.runExport(repository);
  const end = await fg.module.waitRun(repository, started.id, { timeoutSeconds: (fg.S.perRunSeconds ?? 900) + 120 });
  return { ok: end.state === "success", conclusion: end.state, ...(end.reason ? { reason: end.reason } : {}) };
}

/**
 * Puts the export in place. @returns {Promise<{code: number, out: object}>}
 * Code 0: in place (or said, at blank); 7: the exports' key must be made and filed by the person
 * first (the answer says how), or the forge is not ready; 6: the database needs none (its backups
 * are elsewhere), or this forge, or this storage, carries no export; 1: anything else.
 */
export async function exportSetup(db, project, { projectDir = db.projectDir, dryRun = false, schedule: asked, rotateKey = false, replaceCustomised = false, run = true, destination = null, forge: givenForge, storage: givenStorage, exportKey: givenKey, fetchImpl } = {}) {
  const nothing = "Nothing was changed.";
  mayManage();
  const side = needed(db);
  if (!side.needed) {
    throw new ProviderError(EXIT.UNSUPPORTED, `${db.displayName} keeps backups of its own: the database of ${project} needs no weekly export. ${nothing}`, { procedure: side.procedure });
  }
  const fg = await forgeOf(projectDir, givenForge);
  const st = await storageOf(projectDir, givenStorage, destination);
  await forgeReady(fg, nothing);
  const { repo } = projectRepository(fg);
  const database = await db.module.findDatabase(project);
  // Never another project's repository for this database (revue finale, 2.5): refused before
  // anything is made, filed or written.
  const where = await folderDesignates(db, projectDir, database);
  if (!where.ok) throw new ProviderError(EXIT.ERROR, `${where.detail} ${nothing}`, { reason: where.reason, procedure: `${SHEET}#repository` });
  // The destination the person just chose is recorded before anything is made there: a setup that
  // stops halfway (a key to make by hand) resumes at the same place. The project's own storage,
  // named, takes the entry away. A blank run records nothing.
  let recorded = null;
  if (destination && !dryRun && !givenStorage) {
    recorded = recordBackupsDestination(projectDir, st.backups?.own ? { provider: null } : destination);
  }

  // What the forge holds, and the automation in place on the default branch.
  const names = await fg.module.secretNames(repo);
  const holds = (list) => list.every((n) => names.has(n));
  const auto = await fg.module.exportAutomation(repo);
  const inPlace = auto ? fg.module.readExport(auto.text) : null;
  if (auto && !inPlace) {
    throw new ProviderError(EXIT.ERROR, `${fg.module.exportPath()} of ${repo} is not an export's automation: it was written by hand, or by something else. ${nothing}`, { reason: "not-an-export", procedure: `${SHEET}#edited` });
  }
  // A schedule nobody chose: once a week, or once a month where a week would let too much leave
  // the database (EXPORT.egressShare of what its plan lets out).
  const volume = asked || inPlace ? null : await volumeOf(db, database);
  const schedule = scheduleOf(asked, inPlace?.schedule ?? (volume?.monthly ? EXPORT.monthlySchedule : null));

  // The exports' key a person makes by hand is read where this harness keeps it, never typed.
  const byHand = st.module.meta?.exportKeyByHand ?? null;
  const keyRef = byHand ? (givenKey ?? exportKeyOf(project)) : null;
  const principal = Boolean(byHand?.principal);
  const key = keyRef ? keyRef.read({ principal }) : null;
  const residency = residencyOf(st);
  const window = keyRef
    ? {
      item: keyRef.item,
      ...(keyRef.space ? { space: keyRef.space } : {}),
      service: `${st.displayName} (${project}, exports)`,
      fields: [`${EXPORT_KEY_FIELDS.accessKeyId}:secret`, `${EXPORT_KEY_FIELDS.secretAccessKey}:secret`, ...(principal ? [`${EXPORT_KEY_FIELDS.principal}:text`] : [])].join(","),
    }
    : null;
  const keyNeeded = (e, changed) => ({
    code: EXIT.NOT_CONFIGURED,
    out: { ok: false, key: "needed", repository: repo, bucket: e.bucket ?? exportBucket(project), why: e.message, procedure: e.procedure ?? byHand?.procedure ?? null, page: e.page ?? byHand?.page ?? null, window, changed, then: `db.mjs export-setup ${project}` },
  });

  const files = (authority) => wantedFiles(fg, { authority, schedule });
  if (dryRun) {
    // A key the PERSON makes is only read and checked, which a blank run may do: it then meets the
    // refusal the real run would meet. Nothing is made, nothing is filed, nothing is written.
    const place = await st.module.exportPlace(project, { residency, inspect: true });
    const bucket = place.bucket?.name ?? exportBucket(project);
    if (byHand && !key) {
      const refused = keyNeeded({ message: `The exports' key of ${project} is not filed yet: the person makes it, limited to the bucket ${bucket}, and files it.`, bucket }, []);
      return { code: refused.code, out: { ...refused.out, dryRun: true, bucketExists: Boolean(place.exists) } };
    }
    if (byHand && place.exists) {
      // The bucket exists: handing the module the key the person filed makes nothing, and gives
      // the values the repository would hold, which the check needs.
      const filed = await st.module.exportPlace(project, { residency, key });
      const checked = await checkExportKey(filed.values, { others: othersOf(st, project), fetchImpl });
      if (!checked.ok) return { code: EXIT.ERROR, out: { ok: false, dryRun: true, repository: repo, bucket, key: "refused", reason: checked.reason, why: checked.detail, procedure: byHand.procedure ?? null } };
    }
    const access = await db.module.exportAccess(database, { inspect: true });
    const would = [];
    if (!place.exists) would.push(`make the exports' bucket ${place.bucket?.name ?? exportBucket(project)} (${residency})`);
    if (byHand) would.push("check the exports' key the vault holds, then file it in the repository");
    else if (!holds(STORAGE_SECRETS) || rotateKey) would.push("make a key bounded to the exports' bucket, check it, and file it in the repository");
    if (!names.has(EXPORT.env.url) || rotateKey || !access.existing) would.push("make the database's read-only key for the export, and file it in the repository");
    const states = files(access.authority ?? null).map((f) => ({ path: f.path, was: stateOf(projectDir, f) }));
    for (const f of states) if (f.was !== "current" && !(f.was === "customised" && !replaceCustomised) && f.was !== "review") would.push(`write ${f.path} in the project's folder`);
    would.push("then the person commits, pushes and publishes; export-setup again arms the schedule and runs one export");
    return { code: EXIT.OK, out: { ok: true, dryRun: true, repository: repo, ...servesOf(side), ...destinationOf(st), schedule, ...(volume ? { volume } : {}), bucket, bucketExists: Boolean(place.exists), files: states, would } };
  }

  // 1. The bucket and its key, checked before anything is filed: a key that reaches the site's
  //    objects never reaches the repository. The bucket a key made by hand is limited to is made
  //    first (it must exist before the key can be), and said made even when the key is missing.
  const changed = [];
  const before = byHand && !key ? await st.module.exportPlace(project, { residency, inspect: true }) : null;
  let place;
  try {
    place = await st.module.exportPlace(project, { residency, rotate: rotateKey && !byHand, key });
  } catch (e) {
    if (e?.code === EXIT.NOT_CONFIGURED && (e?.reason === "made-by-hand" || byHand)) {
      if (before && !before.exists) changed.push(`the exports' bucket ${e.bucket ?? exportBucket(project)}`);
      return keyNeeded(e, changed);
    }
    throw e;
  }
  if (place.created) changed.push(`the exports' bucket ${place.bucket.name}`);
  let storageRenewed = rotateKey && !byHand;
  if (!place.values && !holds(STORAGE_SECRETS)) {
    // A key in place its provider shows only once, and a repository that does not hold it: a new
    // one, next to it; the old ones go once the new one is filed.
    place = await st.module.exportPlace(project, { residency, rotate: true });
    storageRenewed = true;
    if (!place.values) throw new ProviderError(EXIT.ERROR, `${st.displayName} made a key for the exports and handed none over: nothing was filed. Look at its keys.`, { state: "unknown" });
  }
  if (place.values) {
    const checked = await checkExportKey(place.values, { others: othersOf(st, project), fetchImpl });
    if (!checked.ok) {
      await place.takeBack();
      const why = checked.reason === "not-bounded"
        ? `it reaches a bucket of the site (${checked.detail}): make it again, limited to ${place.bucket.name} alone`
        : checked.reason === "refused"
          ? `it cannot do what an export needs in ${place.bucket.name} (${checked.detail})`
          : `it could not be checked (${checked.detail}): retry in a moment`;
      throw new ProviderError(EXIT.ERROR, `The exports' key was not filed: ${why}. ${nothing}`, { reason: checked.reason, procedure: byHand?.procedure ?? `${SHEET}#key` });
    }
  }

  // 2. The database's read-only key: found or made; one shown once that the repository does not
  //    hold: a new one next to it.
  let access;
  let databaseRenewed = rotateKey;
  try {
    access = await db.module.exportAccess(database, { rotate: rotateKey });
    if (!access.values?.url && !names.has(EXPORT.env.url)) {
      access = await db.module.exportAccess(database, { rotate: true });
      databaseRenewed = true;
    }
  } catch (e) {
    await place.takeBack();
    throw e;
  }
  if (!access.values?.url && !names.has(EXPORT.env.url)) {
    await place.takeBack();
    throw new ProviderError(EXIT.ERROR, `${db.displayName} made a read-only key for the export and handed none over: nothing was filed. Look at the database's roles.`, { state: "unknown" });
  }

  // 3. The secrets of the repository, before any file: an automation is never left without what
  //    it reads with. A refusal takes back what this call made.
  const values = {
    ...(place.values ? { [EXPORT.env.endpoint]: place.values.endpoint, [EXPORT.env.region]: place.values.region ?? "auto", [EXPORT.env.bucket]: place.values.bucket, [EXPORT.env.accessKeyId]: place.values.accessKeyId, [EXPORT.env.secretAccessKey]: place.values.secretAccessKey } : {}),
    ...(access.values?.url ? { [EXPORT.env.url]: access.values.url } : {}),
  };
  try {
    for (const [name, value] of Object.entries(values)) await fg.module.setSecret(repo, name, value);
  } catch (e) {
    await access.takeBack();
    await place.takeBack();
    throw e;
  }
  const back = await fg.module.secretNames(repo);
  const missing = SECRET_NAMES.filter((n) => !back.has(n));
  if (missing.length) {
    throw new ProviderError(EXIT.ERROR, `The forge does not show ${missing.join(", ")} in ${repo} after they were set: run this again.`, { state: "unknown", procedure: `${SHEET}#forge` });
  }
  const storageKey = byHand ? "filed" : place.values ? (storageRenewed ? "rotated" : place.existing ? "filed" : "made") : "kept";
  const databaseKey = access.values?.url ? (databaseRenewed && (access.previousKeys ?? 0) > 0 ? "rotated" : access.existing ? "filed" : "made") : "kept";
  if (Object.keys(values).length) changed.push(`the repository's secrets (${Object.keys(values).join(", ")})`);

  // 4. The files, written into the project's folder: they act once published. An automation the
  //    person edited is kept, and said: replaced only on their word (--replace-customised).
  const written = [];
  for (const f of files(access.authority ?? null)) {
    const was = stateOf(projectDir, f);
    if (f.kind === "root" && (was === "customised" || was === "review")) {
      written.push({ path: f.path, was, now: was, ...(was === "review" && f.procedure ? { procedure: f.procedure } : {}) });
      continue;
    }
    const kept = was === "customised" && !replaceCustomised;
    if (was !== "current" && !kept) {
      mkdirSync(dirname(join(projectDir, f.path)), { recursive: true });
      writeFileSync(join(projectDir, f.path), f.content, "utf8");
    }
    written.push({ path: f.path, was, now: kept ? "customised" : "current" });
  }

  // 5. The old keys, once the new ones are filed and read back by their names.
  const keysRemoved = [];
  if (databaseKey === "rotated" && typeof db.module.removeExportAccess === "function") keysRemoved.push(...(await db.module.removeExportAccess(database, { oldKeysOnly: true })).removed);
  if (storageKey === "rotated" && typeof st.module.removeExportPlace === "function") keysRemoved.push(...(await st.module.removeExportPlace(project, { oldKeysOnly: true })).removed);

  // 6. Published as the folder now holds it (the harness's, or the person's own kept): its schedule
  //    armed where the forge keeps it apart, one export now. Otherwise the person publishes first.
  const inFolder = normal(readFileSync(join(projectDir, fg.module.exportPath()), "utf8"));
  const published = auto !== null && normal(auto.text) === inFolder;
  let armed = null;
  let firstRun = null;
  if (published) {
    armed = typeof fg.module.armSchedule === "function" ? await fg.module.armSchedule(repo, fg.module.exportPath(), { schedule, timezone: null, label: "database export" }) : null;
    if (run) {
      try {
        firstRun = await runNow(fg, repo);
      } catch (e) {
        firstRun = { ok: null, reason: e?.message || String(e) };
      }
    }
  }
  const commit = written.filter((f) => f.was !== "current" && f.now === "current").map((f) => f.path);
  // The project's stack manifest is versioned with its code: a destination just recorded goes
  // with the same commit.
  if (recorded?.changed) commit.push(relative(projectDir, recorded.file).split(sep).join("/"));
  return {
    code: EXIT.OK,
    out: {
      ok: true,
      repository: repo,
      forge: fg.displayName,
      storage: st.displayName,
      ...destinationOf(st),
      database: db.displayName,
      ...servesOf(side),
      schedule,
      ...(volume ? { volume } : {}),
      bucket: place.bucket.name,
      storageKey,
      databaseKey,
      ...(access.expiresAt ? { keyExpiresAt: access.expiresAt } : {}),
      files: written,
      commit,
      customised: written.filter((f) => f.now === "customised").map((f) => f.path),
      review: written.filter((f) => f.now === "review").map((f) => f.path),
      changed,
      keysRemoved,
      published,
      ...(published ? {} : { then: "commit and push these files, publish them on the repository's default branch, then run export-setup again: it arms the schedule where the forge keeps one apart, and runs one export" }),
      ...(armed?.armed ? { armed: true, nextRunAt: armed.nextRunAt ?? null } : {}),
      ...(firstRun ? { firstRun } : {}),
      page: fg.module.exportPage(repo),
      procedure: `${SHEET}#runs`,
    },
  };
}

/** One export now, followed to its end: what its run says, in the forge's words. */
export async function exportRun(db, project, { projectDir = db.projectDir, forge: givenForge } = {}) {
  const nothing = "Nothing was started.";
  mayManage();
  const side = needed(db);
  if (!side.needed) throw new ProviderError(EXIT.UNSUPPORTED, `${db.displayName} keeps backups of its own: the database of ${project} has no weekly export. ${nothing}`, { procedure: side.procedure });
  const fg = await forgeOf(projectDir, givenForge);
  await forgeReady(fg, nothing);
  const { repo } = projectRepository(fg);
  const where = await folderDesignates(db, projectDir, await db.module.findDatabase(project));
  if (!where.ok) throw new ProviderError(EXIT.ERROR, `${where.detail} ${nothing}`, { reason: where.reason, procedure: `${SHEET}#repository` });
  if ((await fg.module.exportAutomation(repo)) === null) {
    throw new ProviderError(EXIT.NOT_FOUND, `${repo} carries no export on its default branch: set it up first (db.mjs export-setup ${project}), then publish. ${nothing}`, { reason: "absent", procedure: `${SHEET}#setup` });
  }
  return { repository: repo, started: true, ...(await runNow(fg, repo)), page: fg.module.exportPage(repo) };
}
