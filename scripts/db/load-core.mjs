// load-core.mjs - Puts an export back into a PostgreSQL database: the reverse of dump-core.mjs, whose
// format it reads (schema.json, one JSON file per table, _summary.json), the format of /save-project
// and of the weekly export a project's repository makes (lot 7, step 6).
//
// The tables must exist already: the schema comes from the project itself (its own tool, `pnpm
// db:push`), the data from the export, which captures no constraint, no index, no sequence. Nothing
// here but Node: it works through the EXECUTOR it is handed, which must hold ONE connection
// (pg-wire's, query(text, params)), since the whole load is ONE transaction.
//
// Two steps, the first writing nothing:
//   planLoad()  reads the export and the database (its tables, their columns, their foreign keys,
//               their triggers, their rows today) and says what a load would do: the tables loaded,
//               those it cannot load (absent from the database), the columns lost (in the export,
//               no longer in the table), those left to their default, those never written
//               (generated: the database computes them), and what stops it (a required column the
//               export does not hold, a new database's table that is not empty).
//   load()      does it, in ONE transaction: the person's triggers suspended; every foreign key
//               that touches a loaded table (its own, or the one it points at) taken off, and put
//               back at the end, so CHECKED, those of the tables outside the export included, whose
//               rows must still find theirs; the loaded tables emptied ("replace", never CASCADE)
//               or found empty ("empty", a new database); the rows inserted by batches, with
//               parameters (never interpolated: the values go as the server gave them, as text);
//               the sequences set past the highest value; every table counted against the export.
//               Any gap, any error: everything is rolled back, and nothing was written.
//
// Never a row on screen: the database's own messages can quote a value ("invalid input syntax for
// type uuid: ..."), so a failure says its step, its table and the database's message with every
// quoted fragment that is not a name of the database replaced; its DETAIL, where a key's values
// sit, is never read.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Where a load goes: a NEW database, whose tables are found empty, or the project's own, whose
 *  loaded tables are emptied first. */
export const INTO = Object.freeze(["empty", "replace"]);

/** The file dump-core.mjs writes a table's rows into. */
export const fileOfTable = (fullName) => `${String(fullName).replace(/[^\w.-]/g, "_")}.json`;

/** A load that did not happen, or did not end: nothing was written. */
export class LoadError extends Error {
  constructor(message, { step = null, table = null, sqlstate = null, plan = null } = {}) {
    super(message);
    this.name = "LoadError";
    this.step = step;
    this.table = table;
    this.sqlstate = sqlstate;
    this.plan = plan;
  }
}

const SYSTEM = "table_schema NOT IN ('pg_catalog', 'information_schema')";
const qi = (name) => `"${String(name).replace(/"/g, '""')}"`;
const qualified = (t) => `${qi(t.schema)}.${qi(t.table)}`;
const keyOf = (schema, table) => `${schema}.${table}`;

/**
 * What the export holds: its tables (with their schema and name apart), their rows, the columns it
 * read of each. An export that could not read every table when it was made is never loaded, nor one
 * whose files are not all there.
 * @returns {{tables: {name: string, schema: string, table: string, rows: number, columns: string[]}[], totalRows: number}}
 */
export function readExport(inDir) {
  const json = (file) => {
    const path = join(inDir, file);
    if (!existsSync(path)) throw new LoadError(`The export has no ${file}: it is not an export, or it is not whole.`, { step: "export" });
    try {
      return JSON.parse(readFileSync(path, "utf8"));
    } catch {
      throw new LoadError(`The export's ${file} cannot be read.`, { step: "export" });
    }
  };
  const summary = json("_summary.json");
  const schema = json("schema.json");
  const listed = Array.isArray(summary?.tables) ? summary.tables : null;
  if (!listed || !Array.isArray(schema?.columns)) throw new LoadError("The export's description is not the one an export writes.", { step: "export" });
  const failed = listed.filter((t) => t?.error).map((t) => t.name);
  if (failed.length) throw new LoadError(`The export is partial (${failed.join(", ")} could not be read when it was made): a partial export is never loaded.`, { step: "export" });
  const byName = new Map();
  for (const c of schema.columns) {
    const name = keyOf(c.table_schema, c.table_name);
    if (!byName.has(name)) byName.set(name, { schema: c.table_schema, table: c.table_name, columns: [] });
    byName.get(name).columns.push({ column: c.column_name, at: Number(c.ordinal_position ?? 0) });
  }
  const tables = [];
  for (const t of listed) {
    const known = byName.get(t.name);
    if (!known) throw new LoadError(`The export lists ${t.name} without its columns.`, { step: "export" });
    if (!existsSync(join(inDir, fileOfTable(t.name)))) throw new LoadError(`The export has no file for ${t.name}: it is not whole.`, { step: "export", table: t.name });
    const rows = Number(t.rows);
    if (!Number.isInteger(rows) || rows < 0) throw new LoadError(`The export does not say how many rows ${t.name} holds.`, { step: "export", table: t.name });
    tables.push({ name: t.name, schema: known.schema, table: known.table, rows, columns: known.columns.sort((a, b) => a.at - b.at).map((c) => c.column) });
  }
  return { tables, totalRows: tables.reduce((n, t) => n + t.rows, 0) };
}

/** The database as the load needs it: its tables, their columns, the foreign keys, the tables
 *  carrying the person's triggers, the sequences behind columns. Read, never written. */
async function readDatabase(executor) {
  const rows = async (text) => (await executor.query(text)).rows;
  const tables = await rows(`SELECT table_schema, table_name FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND ${SYSTEM} ORDER BY 1, 2`);
  const columns = await rows(`SELECT table_schema, table_name, column_name, is_nullable, column_default, is_generated, is_identity FROM information_schema.columns WHERE ${SYSTEM} ORDER BY table_schema, table_name, ordinal_position`);
  const foreign = await rows(
    "SELECT c.conname AS name, n.nspname AS table_schema, t.relname AS table_name, rn.nspname AS ref_schema, rt.relname AS ref_table, pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace JOIN pg_class rt ON rt.oid = c.confrelid JOIN pg_namespace rn ON rn.oid = rt.relnamespace WHERE c.contype = 'f' ORDER BY 2, 3, 1",
  );
  const triggers = await rows("SELECT n.nspname AS table_schema, c.relname AS table_name FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE NOT g.tgisinternal GROUP BY 1, 2");
  const sequences = await rows(
    `SELECT table_schema, table_name, column_name, pg_get_serial_sequence(format('%I.%I', table_schema, table_name), column_name) AS sequence FROM information_schema.columns WHERE ${SYSTEM} AND (column_default LIKE 'nextval(%' OR is_identity = 'YES')`,
  );
  // The names a refusal of the database may quote (a unique key, an index, a check): kept on
  // screen, where any other quoted fragment, a value, is not.
  const named = await rows("SELECT conname AS name FROM pg_constraint UNION SELECT indexname AS name FROM pg_indexes");
  const cols = new Map();
  for (const c of columns) {
    const k = keyOf(c.table_schema, c.table_name);
    if (!cols.has(k)) cols.set(k, []);
    cols.get(k).push(c);
  }
  return {
    tables: new Map(tables.map((t) => [keyOf(t.table_schema, t.table_name), { schema: t.table_schema, table: t.table_name, columns: cols.get(keyOf(t.table_schema, t.table_name)) ?? [] }])),
    foreign: foreign.map((f) => ({ name: f.name, schema: f.table_schema, table: f.table_name, of: keyOf(f.table_schema, f.table_name), to: keyOf(f.ref_schema, f.ref_table), definition: f.definition })),
    triggered: new Set(triggers.map((t) => keyOf(t.table_schema, t.table_name))),
    sequences: sequences.filter((s) => s.sequence).map((s) => ({ of: keyOf(s.table_schema, s.table_name), column: s.column_name, sequence: s.sequence })),
    names: named.map((r) => r.name).filter(Boolean),
  };
}

const countOf = async (executor, t) => Number((await executor.query(`SELECT count(*) AS n FROM ${qualified(t)}`)).rows[0]?.n);

/**
 * What a load would do, read without writing anything.
 * @param {{executor: {query(text: string, params?: unknown[]): Promise<{rows: object[]}>}, inDir: string, into: "empty"|"replace"}} p
 */
export async function planLoad({ executor, inDir, into }) {
  if (!INTO.includes(into)) throw new LoadError(`Where to load: ${INTO.join(" or ")}, not "${into}".`, { step: "plan" });
  const exported = readExport(inDir);
  const db = await readDatabase(executor);
  const tables = [];
  const notLoaded = [];
  const blocking = [];
  for (const t of exported.tables) {
    const there = db.tables.get(t.name);
    if (!there) {
      notLoaded.push({ name: t.name, rows: t.rows, reason: "absent from the database" });
      continue;
    }
    const inExport = new Set(t.columns);
    const generated = there.columns.filter((c) => c.is_generated === "ALWAYS").map((c) => c.column_name);
    const written = there.columns.filter((c) => c.is_generated !== "ALWAYS" && inExport.has(c.column_name)).map((c) => c.column_name);
    const inTable = new Set(there.columns.map((c) => c.column_name));
    const lost = t.columns.filter((c) => !inTable.has(c));
    const defaulted = there.columns.filter((c) => c.is_generated !== "ALWAYS" && !inExport.has(c.column_name));
    const required = defaulted.filter((c) => c.is_nullable === "NO" && c.column_default == null && c.is_identity !== "YES").map((c) => c.column_name);
    const identity = there.columns.some((c) => c.is_identity === "YES" && written.includes(c.column_name));
    const now = await countOf(executor, t);
    if (required.length && t.rows > 0) blocking.push(`${t.name}: ${required.join(", ")} must hold a value, has no default, and the export does not hold it`);
    if (!written.length && t.rows > 0) blocking.push(`${t.name}: none of the export's columns can be written into it`);
    if (into === "empty" && now > 0) blocking.push(`${t.name} is not empty (${now} row(s)): a new database's tables are loaded empty`);
    tables.push({
      name: t.name,
      schema: t.schema,
      table: t.table,
      rows: t.rows,
      now,
      columns: written,
      lost,
      defaulted: defaulted.map((c) => c.column_name),
      generated: generated.filter((c) => inExport.has(c)),
      identity,
    });
  }
  if (!tables.length) blocking.push("none of the export's tables exists in the database: its schema is not the project's (run its schema tool first)");
  const loading = new Set(tables.map((t) => t.name));
  const foreign = db.foreign.filter((f) => loading.has(f.of) || loading.has(f.to));
  // The tables the load leaves as they are, in the schemas the export holds: the others are the
  // provider's own (a hosted database carries dozens), never the export's business.
  const schemas = new Set(exported.tables.map((t) => t.schema));
  return {
    into,
    tables,
    notLoaded,
    untouched: [...db.tables.values()].filter((t) => schemas.has(t.schema) && !exported.tables.some((e) => e.name === keyOf(t.schema, t.table))).map((t) => keyOf(t.schema, t.table)),
    foreignKeys: foreign,
    fromOutside: foreign.filter((f) => !loading.has(f.of)).map((f) => ({ name: f.name, of: f.of, to: f.to })),
    triggered: tables.filter((t) => db.triggered.has(t.name)).map((t) => t.name),
    sequences: db.sequences.filter((s) => loading.has(s.of)),
    rows: tables.reduce((n, t) => n + t.rows, 0),
    blocking,
    names: db.names,
  };
}

/** The database's message, every quoted fragment that is not one of its names replaced: a value
 *  never reaches the screen. */
export function scrub(message, names) {
  return String(message ?? "").replace(/"((?:[^"]|"")*)"/g, (whole, inner) => (names.has(inner.replace(/""/g, '"')) ? whole : '"…"'));
}

/**
 * Puts the export in, in ONE transaction. @returns {Promise<object>} what was loaded, and said
 * Throws a LoadError when nothing was written (the plan's `blocking`, or any failure on the way).
 * @param {{executor: object, inDir: string, into: "empty"|"replace", maxParams?: number, maxBytes?: number}} p
 */
export async function load({ executor, inDir, into, maxParams = 30000, maxBytes = 2000000 }) {
  const plan = await planLoad({ executor, inDir, into });
  if (plan.blocking.length) throw new LoadError(`Nothing was written: ${plan.blocking.join("; ")}.`, { step: "plan", plan });
  const q = (text, params) => executor.query(text, params);
  const names = new Set();
  for (const t of plan.tables) for (const n of [t.schema, t.table, t.name, ...t.columns, ...t.lost, ...t.defaulted, ...t.generated]) names.add(n);
  for (const f of plan.foreignKeys) for (const n of [f.name, f.schema, f.table, f.of, f.to]) names.add(n);
  for (const t of plan.untouched) names.add(t);
  for (const name of plan.names) names.add(name);
  let step = "begin";
  let current = null;
  await q("BEGIN");
  try {
    step = "settings";
    await q("SET LOCAL statement_timeout = 0");
    step = "triggers";
    for (const name of plan.triggered) {
      current = name;
      await q(`ALTER TABLE ${qualified(plan.tables.find((t) => t.name === name))} DISABLE TRIGGER USER`);
    }
    step = "foreign keys";
    for (const f of plan.foreignKeys) {
      current = f.of;
      await q(`ALTER TABLE ${qualified(f)} DROP CONSTRAINT ${qi(f.name)}`);
    }
    current = null;
    if (into === "replace") {
      step = "empty";
      await q(`TRUNCATE ${plan.tables.map(qualified).join(", ")}`);
    } else {
      step = "empty";
      for (const t of plan.tables) {
        current = t.name;
        const n = await countOf(executor, t);
        if (n !== 0) throw new LoadError(`${t.name} is not empty (${n} row(s))`, { step, table: t.name });
      }
    }
    step = "rows";
    for (const t of plan.tables) {
      current = t.name;
      let rows;
      try {
        rows = JSON.parse(readFileSync(join(inDir, fileOfTable(t.name)), "utf8"));
      } catch {
        throw new LoadError(`the export's file of ${t.name} cannot be read`, { step, table: t.name });
      }
      if (!Array.isArray(rows) || rows.length !== t.rows) throw new LoadError(`the export's file of ${t.name} does not hold the ${t.rows} row(s) its summary says`, { step, table: t.name });
      await insertRows(q, t, rows, { maxParams, maxBytes });
    }
    step = "sequences";
    for (const s of plan.sequences) {
      current = s.of;
      const t = plan.tables.find((x) => x.name === s.of);
      await q(`SELECT setval($1::regclass, COALESCE(max(${qi(s.column)}), 1), max(${qi(s.column)}) IS NOT NULL) FROM ${qualified(t)}`, [s.sequence]);
    }
    step = "foreign keys back";
    for (const f of plan.foreignKeys) {
      current = f.of;
      await q(`ALTER TABLE ${qualified(f)} ADD CONSTRAINT ${qi(f.name)} ${f.definition}`);
    }
    step = "triggers back";
    for (const name of plan.triggered) {
      current = name;
      await q(`ALTER TABLE ${qualified(plan.tables.find((t) => t.name === name))} ENABLE TRIGGER USER`);
    }
    step = "count";
    for (const t of plan.tables) {
      current = t.name;
      const n = await countOf(executor, t);
      if (n !== t.rows) throw new LoadError(`${t.name} holds ${n} row(s) once loaded, and the export ${t.rows}`, { step, table: t.name });
    }
    step = "commit";
    current = null;
    await q("COMMIT");
  } catch (e) {
    await q("ROLLBACK").catch(() => {});
    const said = e instanceof LoadError ? e.message : scrub(e?.message ?? e, names);
    throw new LoadError(`Nothing was written (${step}${current ? `, ${current}` : ""}): ${said}`, { step, table: current, sqlstate: e?.sqlstate ?? null, plan });
  }
  return {
    loaded: plan.tables.map((t) => ({ name: t.name, rows: t.rows })),
    rows: plan.rows,
    notLoaded: plan.notLoaded,
    lost: plan.tables.filter((t) => t.lost.length).map((t) => ({ name: t.name, columns: t.lost })),
    untouched: plan.untouched,
    foreignKeys: plan.foreignKeys.length,
    triggers: plan.triggered.length,
    sequences: plan.sequences.length,
  };
}

/** The rows of one table, by batches that stay under the protocol's parameters and a size. */
async function insertRows(q, t, rows, { maxParams, maxBytes }) {
  if (!rows.length) return;
  const head = `INSERT INTO ${qualified(t)} (${t.columns.map(qi).join(", ")})${t.identity ? " OVERRIDING SYSTEM VALUE" : ""} VALUES `;
  const perRow = t.columns.length;
  const most = Math.max(1, Math.floor(maxParams / perRow));
  let values = [];
  let groups = [];
  let bytes = 0;
  const flush = async () => {
    if (!groups.length) return;
    await q(head + groups.join(", "), values);
    values = [];
    groups = [];
    bytes = 0;
  };
  for (const row of rows) {
    const these = t.columns.map((c) => (row?.[c] === undefined ? null : row[c]));
    const size = these.reduce((n, v) => n + (v === null ? 0 : String(typeof v === "object" ? JSON.stringify(v) : v).length), 0);
    if (groups.length && (groups.length >= most || bytes + size > maxBytes)) await flush();
    const at = values.length;
    groups.push(`(${these.map((_, i) => `$${at + i + 1}`).join(", ")})`);
    values.push(...these);
    bytes += size;
  }
  await flush();
}
