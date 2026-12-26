// restore-export.mjs - An export of a project's database put back (lot 7, step 6d): the other way
// of the weekly export (export.mjs), through the database's facade:
//
//   node db.mjs restore-export <project> [--project-dir <d>]
//        What can be put back, read without changing anything: the exports the bucket keeps, newest
//        first, each with its tables and its rows, and the copies kept before a restoration.
//   node db.mjs restore-export <project> --from <YYYY-MM-DD | before-restore/YYYY-MM-DD-HHMM[-n]>
//                             [--into-project --confirm <project>] [--residency <r>] [--dry-run]
//        That export put back. It is read from the bucket with the storage's management key (the
//        export's own never leaves the repository), into a temporary folder of this machine that
//        goes at the end whatever happens, then:
//        - into a NEW database, by default: made by the database's module under a name of its own
//          (the project's, a mark and the minute: restored.mjs), in the residency of the project's
//          database; its schema made by the project's own tool (`pnpm db:push`, the new
//          connection given to it in its environment, never in an argument nor on screen), then
//          the export loaded (load-core.mjs). A failure takes the new database back. Its connection
//          is kept where a restored copy's is (DATABASE_URL_RESTORED in the person's .env, the
//          administrators' space of the vault in an organisation), read with run-sql.mjs
//          --restored; the database is destroyed by its name;
//        - into the PROJECT's database (--into-project, its exact name repeated): a copy of it as
//          it is goes first into the exports' bucket (before-restore/<moment>/, the export's format,
//          read back; the weekly export never touches it), and nothing is overwritten unless that
//          copy is whole; then the export, in ONE transaction. The answer says where the copy is
//          and how to put it back. A copy kept is never written over: a minute that has one
//          already gives the next a number after it (-2, -3), so that two restorations in the
//          same minute, or one that puts back the copy of that very minute, each keep their own.
//        --dry-run says what would be done, and writes nothing.
//
// In an organisation the administrator restores: a collaborator's harness manages no database, and
// refuses (export.mjs, mayManage). The project's own connection is read where the SQL command reads
// it (connection.mjs: the environment, then the project's .env), and must designate the project's
// database.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../_spawn.mjs";
import { EXIT, ProviderError, unsupported } from "../stack/contract.mjs";
import { EXPORT } from "./contract.mjs";
import { hostOf, resolveConnection, userOf } from "./connection.mjs";
import { dump } from "./dump-core.mjs";
import { LoadError, load, planLoad, readExport } from "./load-core.mjs";
import { SHEET, mayManage, needed, residencyOf, storageOf } from "./export.mjs";
import { restoredNameOf } from "./restored.mjs";

/** Where the copies kept before a restoration live in the exports' bucket: beside the weekly
 *  exports (EXPORT.prefix), which never touch them. */
export const KEPT_PREFIX = "before-restore/";
const WEEKLY = /^\d{4}-\d{2}-\d{2}$/;
const KEPT = /^before-restore\/\d{4}-\d{2}-\d{2}-\d{4}(?:-\d+)?$/;
/** The files of an export: the summary, the schema, one file per table (dump-core.mjs). */
const FILE = /^[\w.-]+\.json$/;
/** What one statement of the load may last: a foreign key put back reads its whole table. */
const LOAD_TIMEOUT_MS = 600000;

const moment = (now) => now.toISOString().slice(0, 16).replace("T", "-").replace(":", "");
/** The name of the copy kept before a restoration: its minute, then a number when that minute has
 *  one already in the bucket (`taken`, read just before): a copy kept is never written over, the
 *  one being put back least of all. */
function keptName(now, taken) {
  const base = `${KEPT_PREFIX}${moment(now)}`;
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}
/** A connection never reaches the screen, whole or in any of its forms (pooled, session), nor its
 *  password alone: every URL of a database in the text is taken out, then the password of the one
 *  given, wherever it still sits. */
function unsaid(text, url) {
  let out = String(text ?? "").replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, "[connection]");
  if (!url) return out;
  try {
    const password = decodeURIComponent(new URL(url).password);
    if (password) out = out.replaceAll(password, "[password]");
  } catch {
    // Not a URL: nothing more to take out.
  }
  return out;
}

/** The export a `--from` names: a day of the weekly export, or a copy kept before a restoration. */
function prefixOf(from) {
  const f = String(from ?? "").trim().replace(/\/+$/, "");
  if (WEEKLY.test(f)) return `${EXPORT.prefix}${f}/`;
  if (KEPT.test(f)) return `${f}/`;
  throw new ProviderError(EXIT.ERROR, `--from takes the day of an export (YYYY-MM-DD) or a copy kept before a restoration (before-restore/YYYY-MM-DD-HHMM, a number after it when a minute kept several), as the list gives them: not "${from}". Nothing was done.`);
}

/** The exports' bucket and the means to read it with the storage's management key. */
async function placeOf(project, projectDir, given) {
  const st = await storageOf(projectDir, given);
  if (typeof st.module.objectAccess !== "function") throw unsupported(st.provider ?? st.module.meta?.provider, "reading the weekly exports", st.module.meta?.unsupported?.objectAccess ?? `${SHEET}#restore`);
  const place = await st.module.exportPlace(project, { residency: residencyOf(st), inspect: true });
  if (!place.exists) throw new ProviderError(EXIT.NOT_FOUND, `The exports' bucket of ${project} does not exist: no export was ever made (export-setup puts it in place). Nothing was done.`, { procedure: `${SHEET}#setup` });
  return { st, bucket: place.bucket, objects: st.module.objectAccess(place.bucket) };
}

/**
 * What can be put back, read without changing anything.
 * @returns {Promise<object>} `exports`: the weekly ones, newest first; `kept`: the copies kept
 *   before a restoration; each {from, tables, rows, whole}
 */
export async function exportsKept(db, project, { projectDir = db.projectDir, storage: given } = {}) {
  mayManage();
  const side = needed(db);
  if (!side.needed) return { restore: "not-needed", database: db.displayName, procedure: side.procedure };
  const { bucket, objects } = await placeOf(project, projectDir, given);
  const listed = await objects.list();
  const groups = new Map();
  for (const o of listed) {
    const key = String(o.key ?? "");
    const m = /^(exports\/\d{4}-\d{2}-\d{2}|before-restore\/\d{4}-\d{2}-\d{2}-\d{4}(?:-\d+)?)\/([^/]+)$/.exec(key);
    if (!m) continue;
    if (!groups.has(m[1])) groups.set(m[1], new Set());
    groups.get(m[1]).add(m[2]);
  }
  const described = [];
  for (const [prefix, files] of groups) {
    const from = prefix.startsWith(EXPORT.prefix) ? prefix.slice(EXPORT.prefix.length) : prefix;
    const whole = files.has("_summary.json") && files.has("schema.json");
    let tables = null;
    let rows = null;
    if (whole) {
      try {
        const summary = JSON.parse((await objects.get(`${prefix}/_summary.json`)).toString("utf8"));
        tables = Number(summary.tableCount ?? summary.tables?.length ?? 0);
        rows = Number(summary.totalRows ?? 0);
      } catch {
        // Unreadable: said as not whole, never guessed.
      }
    }
    described.push({ from, kind: prefix.startsWith(KEPT_PREFIX) ? "kept" : "weekly", tables, rows, whole: whole && tables !== null });
  }
  // Numbers read as numbers: the tenth copy of a minute comes after its ninth.
  const newest = (a, b) => b.from.localeCompare(a.from, "en", { numeric: true });
  return {
    bucket: bucket.name,
    exports: described.filter((d) => d.kind === "weekly").sort(newest).map(({ kind, ...d }) => d),
    kept: described.filter((d) => d.kind === "kept").sort(newest).map(({ kind, ...d }) => d),
    restoreWith: `restore-export ${project} --from <from>`,
  };
}

/** The export, downloaded into a folder of this machine, every file of it and nothing else. */
async function download(objects, prefix, dir) {
  const keys = (await objects.list()).map((o) => String(o.key ?? "")).filter((k) => k.startsWith(prefix));
  const names = keys.map((k) => k.slice(prefix.length));
  if (!names.includes("_summary.json") || !names.includes("schema.json")) {
    throw new ProviderError(EXIT.NOT_FOUND, `${prefix} is not a whole export in the bucket (its summary or its schema is missing): the list says which can be put back. Nothing was done.`, { procedure: `${SHEET}#restore` });
  }
  for (const name of names) {
    if (!FILE.test(name)) continue;
    writeFileSync(join(dir, name), await objects.get(`${prefix}${name}`));
  }
}

/** The project's own schema tool: `pnpm db:push`, pointed at a database by DATABASE_URL in its
 *  environment. Usable only when the project declares it and its configuration reads its
 *  connection from that variable: otherwise it would push where its configuration says, perhaps
 *  the project's own database. */
export const projectSchemaTool = {
  check(projectDir) {
    let scripts = null;
    try {
      scripts = JSON.parse(readFileSync(join(projectDir, "package.json"), "utf8")).scripts ?? {};
    } catch {
      return "the project has no package.json to read its schema tool from";
    }
    if (!scripts["db:push"]) return "the project's package.json declares no db:push";
    const config = ["drizzle.config.ts", "drizzle.config.mjs", "drizzle.config.js"].map((f) => join(projectDir, f)).find((f) => existsSync(f));
    if (!config) return "the project has no drizzle.config to point at a new database";
    if (!/DATABASE_URL/.test(readFileSync(config, "utf8"))) return "the project's drizzle.config does not read its connection from DATABASE_URL: it cannot be pointed at a new database";
    return null;
  },
  run({ projectDir, url }) {
    const r = runCli("pnpm", ["db:push"], { cwd: projectDir, env: { ...process.env, DATABASE_URL: url }, input: "", timeout: 600000, windowsHide: true });
    const said = unsaid(`${r.stdout ?? ""}\n${r.stderr ?? ""}`, url).trim();
    return { ok: r.status === 0, detail: said.slice(-600) };
  },
};

/** The executor, as dump-core.mjs reads it, narrowed to some tables: the copy kept before a
 *  restoration holds what the export is about to overwrite, and nothing else. The project's own
 *  connection also sees its provider's tables (sign-in accounts, for instance), which have no
 *  place in the bucket, and could not be put back. */
function onlyTables(executor, wanted) {
  return {
    async query(text, params) {
      const r = await executor.query(text, params);
      if (!/information_schema\.(?:tables|columns)/i.test(text)) return r;
      return { ...r, rows: r.rows.filter((row) => wanted.has(`${row.table_schema}.${row.table_name}`)) };
    },
  };
}

/** The executor of a database the load writes through: its module's, in the session form of its
 *  connection where the module has one (a pooler in transaction mode keeps no transaction). */
function executorOf(db, url) {
  const direct = typeof db.module.directOf === "function" ? db.module.directOf(url) : url;
  return db.module.executor(direct, { projectDir: db.projectDir, fetchImpl: db.fetchImpl, queryTimeoutMs: LOAD_TIMEOUT_MS });
}

const asProvider = (e, url) => (e instanceof ProviderError ? e : new ProviderError(EXIT.ERROR, unsaid(e?.message ?? e, url), e instanceof LoadError ? { step: e.step } : {}));

/**
 * The export `from` put back. @returns {Promise<object>}
 * @param {object} db the database opened by the facade
 * @param {string} project
 * @param {{from: string, intoProject?: boolean, confirm?: string, residency?: string, dryRun?: boolean,
 *   projectDir?: string, storage?: object, schemaTool?: {check(dir): string|null, run({projectDir, url}): {ok: boolean, detail: string}},
 *   keeper?: {ready(): void, keep(job: {database: {name: string}, connection: string}): object}, env?: object, now?: Date}} o
 */
export async function restoreExport(db, project, { from, intoProject = false, confirm, residency: askedResidency, dryRun = false, projectDir = db.projectDir, storage: given, schemaTool = projectSchemaTool, keeper, env = process.env, now = new Date() } = {}) {
  mayManage();
  const side = needed(db);
  if (!side.needed) throw new ProviderError(EXIT.UNSUPPORTED, `${db.displayName} keeps backups of its own: nothing was ever exported to put back. Its own sheet says how its backups come back.`, { procedure: side.procedure });
  const prefix = prefixOf(from);
  if (intoProject && !dryRun && confirm !== project) {
    throw new ProviderError(EXIT.ERROR, `Refused: overwriting the database of "${project}" needs its exact name repeated (--confirm ${project}). Nothing was done.`);
  }
  // What the target needs is checked BEFORE anything is read or made.
  let own = null;
  if (intoProject) {
    own = resolveConnection({ projectDir, env });
    if (!own) throw new ProviderError(EXIT.NOT_CONFIGURED, "The project's connection is not where the harness reads it (DATABASE_URL in the environment, or in the project's .env). Nothing was done.", { procedure: `${SHEET}#restore` });
  } else {
    const refused = schemaTool.check(projectDir);
    if (refused) throw new ProviderError(EXIT.UNSUPPORTED, `A new database's schema comes from the project's own tool, and ${refused}. Nothing was done: put the export back into the project's database (--into-project), or make the schema by hand (the sheet says how).`, { procedure: `${SHEET}#restore` });
    keeper?.ready?.();
  }
  const { objects } = await placeOf(project, projectDir, given);
  const work = mkdtempSync(join(tmpdir(), "hv-restore-"));
  try {
    const inDir = join(work, "export");
    mkdirSync(inDir);
    await download(objects, prefix, inDir);
    let exported;
    try {
      exported = readExport(inDir);
    } catch (e) {
      throw asProvider(e);
    }
    const shown = { from: String(from).replace(/\/+$/, ""), tables: exported.tables.length, rows: exported.totalRows };
    return intoProject
      ? await intoTheProject(db, project, { own, inDir, work, objects, shown, dryRun, now })
      : await intoANewOne(db, project, { inDir, shown, dryRun, askedResidency, schemaTool, keeper, projectDir, now });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** The export into a NEW database: made, its schema pushed, loaded, kept; taken back on a failure. */
async function intoANewOne(db, project, { inDir, shown, dryRun, askedResidency, schemaTool, keeper, projectDir, now }) {
  let residency = askedResidency ?? null;
  if (!residency) {
    try {
      residency = (await db.module.findDatabase(project)).residency ?? null;
    } catch (e) {
      if (e?.code !== EXIT.NOT_FOUND) throw e;
    }
  }
  if (!residency) throw new ProviderError(EXIT.NOT_CONFIGURED, `The database of ${project} is not there to say where the new one lives: say it (--residency <r>, from db.mjs residencies). Nothing was done.`);
  const name = restoredNameOf(project, now);
  if (dryRun) {
    return { dryRun: true, into: "new", export: shown, database: { name, residency }, schema: "the project's own tool (pnpm db:push)", then: "the export loaded in one transaction; its connection kept under DATABASE_URL_RESTORED" };
  }
  const made = await db.module.createDatabase(name, { residency });
  if (!made.created) throw new ProviderError(EXIT.ERROR, `A database named ${name} exists already: nothing was put into it. Retry in a minute.`);
  const url = made.connection;
  const takeBack = async () => {
    try {
      await db.module.destroyDatabase(made.database, { confirm: name, backedUp: "refused" });
      return "the new database was taken back";
    } catch (e) {
      return `the new database could NOT be taken back (${unsaid(e?.message ?? e, url).slice(0, 200)}): destroy ${name} by its name`;
    }
  };
  const schema = await Promise.resolve(schemaTool.run({ projectDir, url: typeof db.module.directOf === "function" ? db.module.directOf(url) : url }));
  if (!schema.ok) {
    const back = await takeBack();
    throw new ProviderError(EXIT.ERROR, `The project's schema tool failed on the new database: ${unsaid(schema.detail, url).slice(-400)}. Nothing was loaded, and ${back}.`);
  }
  const ex = executorOf(db, url);
  let loaded;
  try {
    loaded = await load({ executor: ex, inDir, into: "empty" });
  } catch (e) {
    await ex.close?.().catch(() => {});
    const back = await takeBack();
    throw new ProviderError(EXIT.ERROR, `${unsaid(e?.message ?? e, url)} And ${back}.`, e instanceof LoadError ? { step: e.step } : {});
  }
  await ex.close?.().catch(() => {});
  const kept = keeper ? keeper.keep({ database: { name }, connection: url }) : { written: null };
  return {
    restored: true,
    into: "new",
    export: shown,
    database: { name, id: made.database.id ?? null, residency },
    ...loaded,
    connection: kept,
    then: `compare with the person, copy back only what they decide, then destroy ${name} by its own name`,
  };
}

/** The export into the project's database: the connection must designate it, a copy of it as it
 *  is goes first into the bucket, read back, then the export in one transaction. */
async function intoTheProject(db, project, { own, inDir, work, objects, shown, dryRun, now }) {
  const database = await db.module.findDatabase(project);
  if (typeof db.module.findDatabaseByHost === "function") {
    const designated = await db.module.findDatabaseByHost(hostOf(own.url), { user: userOf(own.url) });
    if (!designated || designated.id !== database.id) {
      throw new ProviderError(EXIT.ERROR, `The project's connection (${own.source === "environment" ? "the environment" : ".env"}) does not designate the database of ${project}: nothing was overwritten. Look at which database it reaches before anything else.`);
    }
  }
  const ex = executorOf(db, own.url);
  try {
    let plan;
    try {
      plan = await planLoad({ executor: ex, inDir, into: "replace" });
    } catch (e) {
      throw asProvider(e, own.url);
    }
    const said = {
      tables: plan.tables.map((t) => ({ name: t.name, now: t.now, export: t.rows })),
      notLoaded: plan.notLoaded,
      untouched: plan.untouched,
      lost: plan.tables.filter((t) => t.lost.length).map((t) => ({ name: t.name, columns: t.lost })),
    };
    if (plan.blocking.length) throw new ProviderError(EXIT.ERROR, `Nothing was overwritten: ${plan.blocking.join("; ")}.`);
    const taken = new Set((await objects.list()).map((o) => /^(before-restore\/[^/]+)\//.exec(String(o.key ?? ""))?.[1]).filter(Boolean));
    const keptAs = keptName(now, taken);
    if (dryRun) return { dryRun: true, into: "project", export: shown, database: { name: database.name }, ...said, keptFirst: keptAs };
    // The database as it is, kept whole before anything is overwritten.
    const copyDir = join(work, "kept");
    const copy = await dump({ executor: onlyTables(ex, new Set(plan.tables.map((t) => t.name))), outDir: copyDir, via: db.provider ?? "pg-wire" });
    if (copy.status !== "ok") throw new ProviderError(EXIT.ERROR, `The database as it is could not be read whole (${copy.reason ?? copy.status}): nothing is overwritten without its copy.`);
    const files = readdirSync(copyDir).filter((f) => FILE.test(f));
    const uploaded = [];
    try {
      for (const f of files) {
        await objects.put(`${keptAs}/${f}`, readFileSync(join(copyDir, f)), "application/json");
        uploaded.push(`${keptAs}/${f}`);
      }
      const back = new Map((await objects.list()).filter((o) => String(o.key).startsWith(`${keptAs}/`)).map((o) => [String(o.key), Number(o.size)]));
      const short = files.filter((f) => back.get(`${keptAs}/${f}`) !== statSync(join(copyDir, f)).size);
      if (short.length) throw new ProviderError(EXIT.ERROR, `The copy of the database as it is did not read back whole (${short.join(", ")}): nothing was overwritten.`);
    } catch (e) {
      for (const k of uploaded) await objects.delete(k).catch(() => {});
      throw asProvider(e, own.url);
    }
    let loaded;
    try {
      loaded = await load({ executor: ex, inDir, into: "replace" });
    } catch (e) {
      throw new ProviderError(EXIT.ERROR, `${unsaid(e?.message ?? e, own.url)} The copy taken before stays in the exports' bucket (${keptAs}).`, e instanceof LoadError ? { step: e.step } : {});
    }
    return {
      restored: true,
      into: "project",
      export: shown,
      database: { name: database.name },
      ...loaded,
      keptBefore: { from: keptAs, tables: copy.tableCount, rows: copy.totalRows },
      putBackWith: `restore-export ${project} --from ${keptAs} --into-project --confirm ${project}`,
    };
  } finally {
    await ex.close?.().catch(() => {});
  }
}
