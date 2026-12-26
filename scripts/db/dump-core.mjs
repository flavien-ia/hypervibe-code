// dump-core.mjs - The export of a PostgreSQL database's data, in the format of /save-project:
// schema.json (its tables and their columns), one JSON file per table (its rows), _summary.json.
//
// Shared by two callers: the export of /save-project on the person's machine
// (scripts/save-project/dump-db.mjs), and the weekly export a project's repository runs on its own
// (lot 7, step 6), which carries this file into the repository. Hence nothing here but Node: it
// reads through the EXECUTOR it is handed ({query(text): {rows}}), whatever opened it.
//
// What this export does NOT capture is said in its summary (`notCaptured`): indexes,
// constraints, sequences, extensions, views, functions. It saves the DATA; the schema comes back
// from the project itself.
//
// The status it returns:
//   "ok"       every table was read
//   "partial"  some tables could not be read: they are NAMED (failedTables)
//   "error"    nothing could be read, or no table at all was readable
// An export of a database nothing could be read from is not a backup, and never says "ok".
//
// Reading only what changed (decided on 10/12/2026). A database's provider counts what LEAVES it:
// an export that reads every row every week spends that allowance on tables nobody touched. A
// caller that hands over what its previous export held (`previous`: for each table, its
// fingerprint) gets every table's fingerprint COMPUTED IN THE DATABASE (one row comes back,
// whatever the table's size), and a table whose fingerprint has not moved is not read: it is said
// `unchanged`, and the caller carries its file over from the previous export. The fingerprint is
// the number of rows, two sums over the MD5 of each row's text (their order does not matter), and
// the table's columns: a row added, removed or changed, a column added, renamed or retyped, all
// move it. A fingerprint that cannot be computed decides nothing: the table is read.

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export const NOT_CAPTURED = Object.freeze(["indexes", "constraints", "sequences", "extensions", "views", "functions"]);

const quoted = (name) => `"${String(name).replace(/"/g, '""')}"`;

/** What computes a table's fingerprint where the table is: one row, three figures as text. */
export const fingerprintQuery = (schema, table) => `
  SELECT count(*)::text AS n,
         coalesce(sum(('x' || substr(h, 1, 16))::bit(64)::bigint::numeric), 0)::text AS a,
         coalesce(sum(('x' || substr(h, 17, 16))::bit(64)::bigint::numeric), 0)::text AS b
  FROM (SELECT md5(hv_export_row::text) AS h FROM ${quoted(schema)}.${quoted(table)} AS hv_export_row) AS hashed
`;

/** A table's fingerprint: its rows' figures and its columns', in one line. */
export function fingerprintOf(figures, columns) {
  const n = String(figures?.n ?? "");
  const a = String(figures?.a ?? "");
  const b = String(figures?.b ?? "");
  if (!/^\d+$/.test(n) || !/^\d+$/.test(a) || !/^\d+$/.test(b)) return null;
  const shape = createHash("sha256").update(columns.map((c) => `${c.column_name}:${c.data_type}`).join("\n")).digest("hex").slice(0, 16);
  return `v1:${n}:${a}:${b}:${shape}`;
}

/**
 * @param {{executor: {query(text: string): Promise<{rows: object[]}>}, outDir: string, via: string, previous?: Map<string, {fingerprint: string}>|null}} p
 *   `previous`: what the caller's previous export held, by table name ("schema.table"). Given (even
 *   empty), every table's fingerprint is computed and kept in the summary, and a table that has
 *   not moved is not read. Not given: every table is read, and no fingerprint is computed.
 * @returns {Promise<{status: "ok"|"partial"|"error", driver: string, tableCount: number, totalRows: number, notCaptured: string[], emptyDatabase?: true, failedTables?: string[], reason?: string, unchanged?: {name: string, file: string, rows: number}[], readBytes?: number}>}
 */
export async function dump({ executor, outDir, via, previous = null }) {
  mkdirSync(outDir, { recursive: true });
  const rowsOf = async (text) => (await executor.query(text)).rows;

  const tables = await rowsOf(`
    SELECT table_schema, table_name
    FROM information_schema.tables
    WHERE table_type = 'BASE TABLE'
      AND table_schema NOT IN ('pg_catalog', 'information_schema')
    ORDER BY table_schema, table_name
  `);
  // No table listed. information_schema only lists the tables the role holds a right on, so the
  // catalog says which it is: a database that holds no table yet (a project whose /add-db created
  // the database and nothing else, bench of 04/11/2026), or tables this role cannot read, which is
  // no backup at all. A catalog that cannot be read decides nothing: the caller keeps its own rule.
  let emptyDatabase = false;
  if (tables.length === 0) {
    let inCatalog = null;
    try {
      const [row] = await rowsOf(`
        SELECT count(*)::int AS n
        FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace s ON s.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p')
          AND s.nspname NOT IN ('pg_catalog', 'information_schema') AND s.nspname NOT LIKE 'pg_toast%'
      `);
      inCatalog = Number(row?.n);
    } catch {
      inCatalog = null;
    }
    if (inCatalog > 0) {
      return { status: "error", driver: via, tableCount: 0, totalRows: 0, notCaptured: NOT_CAPTURED, reason: `${inCatalog} table(s) exist in the database, but the role this connection uses can read none of them` };
    }
    emptyDatabase = inCatalog === 0;
  }
  const columns = await rowsOf(`
    SELECT table_schema, table_name, column_name, data_type, is_nullable, column_default, ordinal_position
    FROM information_schema.columns
    WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
    ORDER BY table_schema, table_name, ordinal_position
  `);
  writeFileSync(
    resolve(outDir, "schema.json"),
    JSON.stringify({ driver: via, dumpedAt: new Date().toISOString(), tables: tables.map((t) => `${t.table_schema}.${t.table_name}`), columns, notCaptured: NOT_CAPTURED }, null, 2),
  );

  const tablesDumped = [];
  const unchanged = [];
  let totalRows = 0;
  let readBytes = 0;
  for (const t of tables) {
    const fullName = `${t.table_schema}.${t.table_name}`;
    const safeName = fullName.replace(/[^\w.-]/g, "_");
    const file = `${safeName}.json`;
    // Where the table is: one row comes back. A fingerprint that could not be computed (a right
    // the role lacks, a type without a text form) decides nothing, and the table is read.
    let fingerprint = null;
    if (previous) {
      try {
        const [figures] = await rowsOf(fingerprintQuery(t.table_schema, t.table_name));
        fingerprint = fingerprintOf(figures, columns.filter((c) => c.table_schema === t.table_schema && c.table_name === t.table_name));
      } catch {
        fingerprint = null;
      }
      if (fingerprint && previous.get(fullName)?.fingerprint === fingerprint) {
        const count = Number(fingerprint.split(":")[1]);
        tablesDumped.push({ name: fullName, rows: count, fingerprint, unchanged: true });
        unchanged.push({ name: fullName, file, rows: count });
        totalRows += count;
        continue;
      }
    }
    let rows;
    try {
      rows = await rowsOf(`SELECT * FROM ${quoted(t.table_schema)}.${quoted(t.table_name)}`);
    } catch (e) {
      tablesDumped.push({ name: fullName, error: e.message });
      continue;
    }
    const text = JSON.stringify(rows, null, 2);
    writeFileSync(resolve(outDir, file), text);
    const bytes = Buffer.byteLength(text);
    // A fingerprint is kept only when it tells of the rows just read: a table written to between
    // the two reads keeps none, and is read again next time.
    const told = fingerprint && Number(fingerprint.split(":")[1]) === rows.length ? fingerprint : null;
    tablesDumped.push({ name: fullName, rows: rows.length, bytes, ...(told ? { fingerprint: told } : {}) });
    totalRows += rows.length;
    readBytes += bytes;
  }
  writeFileSync(resolve(outDir, "_summary.json"), JSON.stringify({ driver: via, tableCount: tables.length, totalRows, tables: tablesDumped, notCaptured: NOT_CAPTURED }, null, 2));

  // A table that could not be read (permissions, suspended compute, exhausted quota) used
  // to vanish into _summary.json while the run reported "ok" with totalRows: 0.
  const failed = tablesDumped.filter((t) => t.error).map((t) => t.name);
  const status = failed.length === 0 ? "ok" : failed.length === tables.length ? "error" : "partial";
  return {
    status,
    driver: via,
    tableCount: tables.length,
    totalRows,
    notCaptured: NOT_CAPTURED,
    ...(emptyDatabase ? { emptyDatabase: true } : {}),
    ...(previous ? { unchanged, readBytes } : {}),
    ...(failed.length ? { failedTables: failed, reason: `${failed.length} of ${tables.length} table(s) could not be read (details in _summary.json)` } : {}),
  };
}
