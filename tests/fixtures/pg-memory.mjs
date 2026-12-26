// pg-memory.mjs - A PostgreSQL database that lives in memory, at the level of the harness's EXECUTOR
// (query(text, params)), for the recettes of the export and of its load (scripts/db/dump-core.mjs,
// scripts/db/load-core.mjs).
//
// It holds tables (their columns: nullable or not, a default, generated, identity, serial, a
// primary key, an integer type that refuses what is not one), their rows as TEXT (what pg-wire
// gives back), foreign keys (checked at the end of every statement, as PostgreSQL checks the ones
// that are not deferred, and when one is put back), the person's triggers (each firing is noted),
// sequences, and transactions that a ROLLBACK undoes entirely. It understands the statements those
// two files send, and nothing else: anything else is a syntax error, so that a statement nobody
// planned is seen. Everything it received is kept, parameters apart from the text.
//
// A failure is shaped as pg-wire shapes one: its message ("ERROR: ... (SQLSTATE)") and, apart, a
// DETAIL that holds a key's values, as PostgreSQL's does.

const clone = (v) => JSON.parse(JSON.stringify(v));
const pgError = (code, message, detail = null) => Object.assign(new Error(`ERROR: ${message} (${code})`), { name: "PgError", sqlstate: code, detail });
const norm = (text) => String(text).trim().replace(/\s+/g, " ").replace(/;$/, "");
const unquote = (s) => s.replace(/^"|"$/g, "").replace(/""/g, '"');
const IDENT = String.raw`"(?:[^"]|"")*"`;
const QUALIFIED = new RegExp(`^(${IDENT})\\.(${IDENT})$`);
const nameOf = (q) => {
  const m = QUALIFIED.exec(q.trim());
  if (!m) throw pgError("42601", `syntax error at or near "${q.trim().split(" ")[0]}"`);
  return `${unquote(m[1])}.${unquote(m[2])}`;
};

/**
 * @param {{tables: {schema?: string, table: string, columns: object[], rows?: object[]}[], foreign?: {name: string, of: string, columns: string[], to: string, refColumns: string[]}[], triggers?: string[], failOn?: (text: string, params: unknown[]) => boolean, swallowInto?: string}} spec
 *   A column: {name, type?: "integer"|"text", nullable?: boolean (true), default?: string (a literal),
 *   generated?: (row) => string, identity?: "ALWAYS"|"BY DEFAULT", serial?: boolean, primary?: boolean}.
 *   `swallowInto`: a table whose inserted rows vanish without a word (what a rule DO INSTEAD
 *   NOTHING does), so that a load which never counts is seen.
 */
export function pgMemory({ tables = [], foreign = [], triggers = [], failOn = null, swallowInto = null } = {}) {
  let state = {
    tables: Object.fromEntries(
      tables.map((t) => {
        const schema = t.schema ?? "public";
        return [`${schema}.${t.table}`, { schema, table: t.table, columns: t.columns.map((c) => ({ nullable: true, type: "text", ...c })), rows: (t.rows ?? []).map((r) => ({ ...r })) }];
      }),
    ),
    foreign: foreign.map((f) => ({ ...f })),
    triggers: Object.fromEntries(triggers.map((t) => [t, true])),
    sequences: {},
  };
  const generators = {};
  for (const t of tables) for (const c of t.columns) if (c.generated) generators[`${t.schema ?? "public"}.${t.table}.${c.name}`] = c.generated;
  for (const [k, t] of Object.entries(state.tables)) {
    for (const c of t.columns) {
      if (c.serial || c.identity) {
        const seq = `${t.schema}.${t.table}_${c.name}_seq`;
        // A fresh sequence gives 1 first; one behind rows gives the next after the highest.
        const top = Math.max(0, ...t.rows.map((r) => Number(r[c.name] ?? 0)));
        state.sequences[seq] = { value: top > 0 ? top : 1, called: top > 0, of: k, column: c.name };
      }
    }
  }
  const log = { statements: [], params: [], writesOutside: [], fired: [], begun: 0, committed: 0, rolledBack: 0 };
  let saved = null;
  const inTx = () => saved !== null;
  const write = (text) => {
    if (!inTx()) log.writesOutside.push(text);
  };
  const seqOf = (key, column) => Object.entries(state.sequences).find(([, s]) => s.of === key && s.column === column)?.[0] ?? null;
  const nextval = (seq) => {
    const s = state.sequences[seq];
    s.value = s.called ? s.value + 1 : s.value;
    s.called = true;
    return s.value;
  };
  const table = (key) => {
    const t = state.tables[key];
    if (!t) throw pgError("42P01", `relation "${key}" does not exist`);
    return t;
  };
  const defaultOf = (c) => (c.serial ? `nextval('${c.serialSeq}'::regclass)` : c.default !== undefined ? `'${c.default}'::text` : null);

  /** Every foreign key, checked: a child row whose key is not null must find its parent. */
  function checkForeign(onlyName = null) {
    for (const f of state.foreign) {
      if (onlyName && f.name !== onlyName) continue;
      const child = state.tables[f.of];
      const parent = state.tables[f.to];
      if (!child || !parent) continue;
      for (const r of child.rows) {
        const vals = f.columns.map((c) => r[c]);
        if (vals.some((v) => v === null || v === undefined)) continue;
        const found = parent.rows.some((p) => f.refColumns.every((c, i) => String(p[c]) === String(vals[i])));
        if (!found) throw pgError("23503", `insert or update on table "${child.table}" violates foreign key constraint "${f.name}"`, `Key (${f.columns.join(", ")})=(${vals.join(", ")}) is not present in table "${parent.table}".`);
      }
    }
  }

  function insert(key, cols, overriding, tuples) {
    const t = table(key);
    for (const values of tuples) {
      const row = {};
      for (const c of t.columns) {
        const i = cols.indexOf(c.name);
        if (i >= 0) {
          if (c.generated) throw pgError("428C9", `cannot insert a non-DEFAULT value into column "${c.name}"`, `Column "${c.name}" is a generated column.`);
          if (c.identity === "ALWAYS" && !overriding) throw pgError("428C9", `cannot insert a non-DEFAULT value into column "${c.name}"`, `Column "${c.name}" is an identity column defined as GENERATED ALWAYS.`);
          const v = values[i];
          if (v !== null && c.type === "integer" && !/^-?\d+$/.test(String(v))) throw pgError("22P02", `invalid input syntax for type integer: "${v}"`);
          row[c.name] = v === null ? null : String(v);
        } else if (c.serial || c.identity) {
          row[c.name] = String(nextval(seqOf(key, c.name)));
        } else if (c.default !== undefined) {
          row[c.name] = String(c.default);
        } else {
          row[c.name] = null;
        }
      }
      for (const c of t.columns) if (c.generated) row[c.name] = generators[`${key}.${c.name}`](row);
      for (const c of t.columns) {
        if (!c.nullable && row[c.name] === null) throw pgError("23502", `null value in column "${c.name}" of relation "${t.table}" violates not-null constraint`, `Failing row contains (${Object.values(row).join(", ")}).`);
      }
      const primary = t.columns.filter((c) => c.primary).map((c) => c.name);
      if (primary.length && t.rows.some((r) => primary.every((p) => String(r[p]) === String(row[p])))) {
        throw pgError("23505", `duplicate key value violates unique constraint "${t.table}_pkey"`, `Key (${primary.join(", ")})=(${primary.map((p) => row[p]).join(", ")}) already exists.`);
      }
      if (key !== swallowInto) t.rows.push(row);
      if (state.triggers[key] === true) log.fired.push(key);
    }
    checkForeign();
    return { rows: [], rowCount: tuples.length, command: "INSERT" };
  }

  const answers = [
    [/^BEGIN$/i, () => {
      if (inTx()) throw pgError("25001", "there is already a transaction in progress");
      saved = clone(state);
      log.begun += 1;
      return { rows: [] };
    }],
    [/^COMMIT$/i, () => {
      saved = null;
      log.committed += 1;
      return { rows: [] };
    }],
    [/^ROLLBACK$/i, () => {
      if (saved) state = saved;
      saved = null;
      log.rolledBack += 1;
      return { rows: [] };
    }],
    [/^SET LOCAL statement_timeout = 0$/i, () => ({ rows: [] })],
    [/^SELECT table_schema, table_name FROM information_schema\.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN \('pg_catalog', 'information_schema'\) ORDER BY/i, () => ({
      rows: Object.values(state.tables)
        .map((t) => ({ table_schema: t.schema, table_name: t.table }))
        .sort((a, b) => `${a.table_schema}.${a.table_name}`.localeCompare(`${b.table_schema}.${b.table_name}`)),
    })],
    [/^SELECT table_schema, table_name, column_name, data_type, is_nullable, column_default, ordinal_position FROM information_schema\.columns/i, () => ({
      rows: Object.values(state.tables).flatMap((t) => t.columns.map((c, i) => ({ table_schema: t.schema, table_name: t.table, column_name: c.name, data_type: c.type, is_nullable: c.nullable ? "YES" : "NO", column_default: defaultOf({ ...c, serialSeq: `${t.schema}.${t.table}_${c.name}_seq` }), ordinal_position: String(i + 1) }))),
    })],
    [/^SELECT table_schema, table_name, column_name, is_nullable, column_default, is_generated, is_identity FROM information_schema\.columns/i, () => ({
      rows: Object.values(state.tables).flatMap((t) => t.columns.map((c) => ({ table_schema: t.schema, table_name: t.table, column_name: c.name, is_nullable: c.nullable ? "YES" : "NO", column_default: defaultOf({ ...c, serialSeq: `${t.schema}.${t.table}_${c.name}_seq` }), is_generated: c.generated ? "ALWAYS" : "NEVER", is_identity: c.identity ? "YES" : "NO" }))),
    })],
    [/^SELECT c\.conname AS name, n\.nspname AS table_schema, t\.relname AS table_name, rn\.nspname AS ref_schema, rt\.relname AS ref_table, pg_get_constraintdef\(c\.oid\) AS definition FROM pg_constraint/i, () => ({
      rows: state.foreign.map((f) => {
        const [s, t] = f.of.split(".");
        const [rs, rt] = f.to.split(".");
        return { name: f.name, table_schema: s, table_name: t, ref_schema: rs, ref_table: rt, definition: `FOREIGN KEY (${f.columns.join(", ")}) REFERENCES ${rs}.${rt}(${f.refColumns.join(", ")})` };
      }),
    })],
    [/^SELECT n\.nspname AS table_schema, c\.relname AS table_name FROM pg_trigger/i, () => ({
      rows: Object.keys(state.triggers).map((k) => ({ table_schema: k.split(".")[0], table_name: k.split(".").slice(1).join(".") })),
    })],
    [/^SELECT conname AS name FROM pg_constraint UNION SELECT indexname AS name FROM pg_indexes$/i, () => ({
      rows: [
        ...state.foreign.map((f) => ({ name: f.name })),
        ...Object.values(state.tables).filter((t) => t.columns.some((c) => c.primary)).map((t) => ({ name: `${t.table}_pkey` })),
      ],
    })],
    [/^SELECT table_schema, table_name, column_name, pg_get_serial_sequence\(/i, () => ({
      rows: Object.entries(state.sequences).map(([seq, s]) => ({ table_schema: s.of.split(".")[0], table_name: s.of.split(".").slice(1).join("."), column_name: s.column, sequence: seq })),
    })],
    [new RegExp(`^SELECT count\\(\\*\\) AS n FROM (${IDENT}\\.${IDENT})$`, "i"), (m) => ({ rows: [{ n: String(table(nameOf(m[1])).rows.length) }] })],
    [new RegExp(`^SELECT \\* FROM (${IDENT}\\.${IDENT})$`, "i"), (m) => ({ rows: clone(table(nameOf(m[1])).rows) })],
    [new RegExp(`^ALTER TABLE (${IDENT}\\.${IDENT}) (DISABLE|ENABLE) TRIGGER USER$`, "i"), (m, text) => {
      write(text);
      const key = nameOf(m[1]);
      table(key);
      if (key in state.triggers) state.triggers[key] = m[2].toUpperCase() === "ENABLE";
      return { rows: [] };
    }],
    [new RegExp(`^ALTER TABLE (${IDENT}\\.${IDENT}) DROP CONSTRAINT (${IDENT})$`, "i"), (m, text) => {
      write(text);
      const key = nameOf(m[1]);
      const name = unquote(m[2]);
      const at = state.foreign.findIndex((f) => f.of === key && f.name === name);
      if (at < 0) throw pgError("42704", `constraint "${name}" of relation "${table(key).table}" does not exist`);
      state.foreign.splice(at, 1);
      return { rows: [] };
    }],
    [new RegExp(`^ALTER TABLE (${IDENT}\\.${IDENT}) ADD CONSTRAINT (${IDENT}) FOREIGN KEY \\(([^)]*)\\) REFERENCES ([\\w.]+)\\(([^)]*)\\)$`, "i"), (m, text) => {
      write(text);
      const key = nameOf(m[1]);
      table(key);
      const name = unquote(m[2]);
      if (state.foreign.some((f) => f.of === key && f.name === name)) throw pgError("42710", `constraint "${name}" for relation "${state.tables[key].table}" already exists`);
      state.foreign.push({ name, of: key, columns: m[3].split(",").map((s) => s.trim()), to: m[4], refColumns: m[5].split(",").map((s) => s.trim()) });
      checkForeign(name);
      return { rows: [] };
    }],
    [/^TRUNCATE (.+)$/i, (m, text) => {
      write(text);
      if (/\bCASCADE\b/i.test(m[1])) throw pgError("0A000", "the recette's database refuses CASCADE: it would empty tables nobody named");
      const keys = m[1].split(/,\s*(?=")/).map(nameOf);
      for (const k of keys) table(k);
      const outside = state.foreign.find((f) => keys.includes(f.to) && !keys.includes(f.of));
      if (outside) throw pgError("0A000", `cannot truncate a table referenced in a foreign key constraint`, `Table "${state.tables[outside.of].table}" references "${state.tables[outside.to].table}".`);
      for (const k of keys) {
        state.tables[k].rows = [];
        if (state.triggers[k] === true) log.fired.push(k);
      }
      return { rows: [] };
    }],
    [new RegExp(`^INSERT INTO (${IDENT}\\.${IDENT}) \\(([^)]*)\\)( OVERRIDING SYSTEM VALUE)? VALUES (.+)$`, "i"), (m, text, params) => {
      write(text);
      const key = nameOf(m[1]);
      const cols = m[2].split(",").map((s) => unquote(s.trim()));
      const groups = [...m[4].matchAll(/\(([^)]*)\)/g)].map((g) => g[1].split(",").map((p) => {
        const n = /^\$(\d+)$/.exec(p.trim());
        if (!n) throw pgError("42601", "the recette's database takes values as parameters only");
        return params[Number(n[1]) - 1];
      }));
      return insert(key, cols, Boolean(m[3]), groups);
    }],
    [new RegExp(`^SELECT setval\\(\\$1::regclass, COALESCE\\(max\\((${IDENT})\\), 1\\), max\\((${IDENT})\\) IS NOT NULL\\) FROM (${IDENT}\\.${IDENT})$`, "i"), (m, text, params) => {
      write(text);
      const key = nameOf(m[3]);
      const column = unquote(m[1]);
      const seq = state.sequences[params[0]];
      if (!seq) throw pgError("42P01", `relation "${params[0]}" does not exist`);
      const values = table(key).rows.map((r) => Number(r[column])).filter((n) => Number.isFinite(n));
      seq.value = values.length ? Math.max(...values) : 1;
      seq.called = values.length > 0;
      return { rows: [{ setval: String(seq.value) }] };
    }],
  ];

  const executor = {
    async query(text, params = []) {
      const n = norm(text);
      log.statements.push(n);
      log.params.push(params);
      if (failOn?.(n, params)) throw pgError("57014", "canceling statement due to the recette's request");
      for (const [re, answer] of answers) {
        const m = re.exec(n);
        if (m) return answer(m, n, params);
      }
      throw pgError("42601", `syntax error at or near "${n.split(" ")[0]}"`);
    },
    async close() {},
  };
  return {
    executor,
    log,
    rows: (key) => clone(state.tables[key]?.rows ?? null),
    foreignKeys: () => state.foreign.map((f) => f.name).sort(),
    sequence: (seq) => (state.sequences[seq] ? { ...state.sequences[seq] } : null),
    nextval: (seq) => nextval(seq),
    triggerEnabled: (key) => state.triggers[key],
    snapshot: () => JSON.stringify(state),
  };
}
