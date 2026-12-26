#!/usr/bin/env node
// test-db-load.mjs - The load of an export back into a database (scripts/db/load-core.mjs, lot 7,
// step 6d-1), against databases kept in memory at the level of the executor
// (fixtures/pg-memory.mjs), the export itself made by dump-core.mjs from another one: the format
// both read is the one the weekly export writes.
//
// What it holds: what comes back is what was exported, table by table, a table whose name is not a
// file's included; the plan writes nothing and says what a load would do; the load is ONE
// transaction, and any failure leaves the database exactly as it was; the foreign keys are taken
// off and put back, so checked (a table that points at itself, two that point at each other, a
// table outside the export whose rows must still find theirs); the project's database is emptied
// table by table, never by CASCADE, and a new one's tables are found empty; generated columns are
// never written, identity ones are, sequences go past the highest value, the person's triggers do
// not fire; the values travel as parameters, by batches; a gap with the export is refused; and
// never a value on screen.
//
//   node tests/test-db-load.mjs

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts");
const imp = (...p) => import(pathToFileURL(join(SCRIPTS, ...p)).href);
const { dump } = await imp("db", "dump-core.mjs");
const { INTO, LoadError, fileOfTable, load, planLoad, readExport, scrub } = await imp("db", "load-core.mjs");
const { pgMemory } = await imp("..", "tests", "fixtures", "pg-memory.mjs");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 400)})` : ""}`);
}
const show = (v) => {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
};

const SECRET = "VALEUR-SECRETE";
const slugOf = (r) => (r.title === null || r.title === undefined ? null : String(r.title).toLowerCase());

// ── the schema, as the project's tool would have made it ────────────────────
const columns = {
  users: [
    { name: "id", type: "integer", serial: true, primary: true, nullable: false },
    { name: "email", nullable: false },
    { name: "role", default: "member", nullable: false },
    { name: "team_id", type: "integer" },
    { name: "referrer_id", type: "integer" },
  ],
  teams: [
    { name: "id", type: "integer", identity: "ALWAYS", primary: true, nullable: false },
    { name: "name", nullable: false },
    { name: "owner_id", type: "integer" },
  ],
  posts: [
    { name: "id", type: "integer", serial: true, primary: true, nullable: false },
    { name: "author_id", type: "integer", nullable: false },
    { name: "title", nullable: false },
    { name: "body" },
    { name: "notes" },
    { name: "slug", generated: slugOf },
  ],
  "ma table": [
    { name: "id", type: "integer" },
    { name: "label" },
  ],
  drafts: [
    { name: "id", type: "integer", serial: true, primary: true, nullable: false },
    { name: "text" },
  ],
};
const FOREIGN = [
  { name: "users_team_id_fkey", of: "public.users", columns: ["team_id"], to: "public.teams", refColumns: ["id"] },
  { name: "users_referrer_id_fkey", of: "public.users", columns: ["referrer_id"], to: "public.users", refColumns: ["id"] },
  { name: "teams_owner_id_fkey", of: "public.teams", columns: ["owner_id"], to: "public.users", refColumns: ["id"] },
  { name: "posts_author_id_fkey", of: "public.posts", columns: ["author_id"], to: "public.users", refColumns: ["id"] },
];
const LIKES_FK = { name: "likes_post_id_fkey", of: "public.likes", columns: ["post_id"], to: "public.posts", refColumns: ["id"] };

// What the source holds: a user referred by one who comes after him, two tables that point at each
// other, a value that must not reach the screen, quotes, a backslash, a line break, nulls.
const SOURCE_ROWS = {
  users: [
    { id: "1", email: "a@exemple.fr", role: "admin", team_id: "10", referrer_id: "3" },
    { id: "2", email: "b@exemple.fr", role: "member", team_id: null, referrer_id: null },
    { id: "3", email: "c@exemple.fr", role: "member", team_id: "11", referrer_id: null },
  ],
  teams: [
    { id: "10", name: "Rouge", owner_id: "1" },
    { id: "11", name: "Vert", owner_id: "3" },
  ],
  posts: [
    { id: "100", author_id: "1", title: "Bonjour", body: '{"a": 1}', notes: `l'apostrophe, "guillemets", \\antislash\net un retour`, slug: "bonjour", legacy: "vieux" },
    { id: "101", author_id: "2", title: `${SECRET}-1`, body: null, notes: null, slug: `${SECRET.toLowerCase()}-1`, legacy: null },
  ],
  "ma table": [{ id: "1", label: "x" }],
  drafts: [],
  archive: [{ id: "1" }, { id: "2" }],
};

/** The source: the schema of the export's day, a column the project has dropped since (legacy),
 *  and a table it has removed since (archive). */
function source(rows = SOURCE_ROWS) {
  return pgMemory({
    tables: [
      { table: "users", columns: columns.users, rows: rows.users },
      { table: "teams", columns: columns.teams, rows: rows.teams },
      { table: "posts", columns: [...columns.posts, { name: "legacy" }], rows: rows.posts },
      { table: "ma table", columns: columns["ma table"], rows: rows["ma table"] },
      { table: "drafts", columns: columns.drafts, rows: rows.drafts },
      { table: "archive", columns: [{ name: "id", type: "integer" }], rows: rows.archive },
    ],
    foreign: FOREIGN,
  });
}

/** A database with the project's schema of today: a column added since (created_at, with a
 *  default), a table added since (likes, which points at posts), a trigger of the person on posts. */
function target({ rows = {}, extraColumns = {}, likes = [], ...opts } = {}) {
  return pgMemory({
    tables: [
      { table: "users", columns: [...columns.users, { name: "created_at", default: "aujourd-hui", nullable: false }, ...(extraColumns.users ?? [])], rows: rows.users ?? [] },
      { table: "teams", columns: columns.teams, rows: rows.teams ?? [] },
      { table: "posts", columns: [...columns.posts, ...(extraColumns.posts ?? [])], rows: rows.posts ?? [] },
      { table: "ma table", columns: columns["ma table"], rows: rows["ma table"] ?? [] },
      { table: "drafts", columns: columns.drafts, rows: rows.drafts ?? [] },
      { table: "likes", columns: [{ name: "id", type: "integer" }, { name: "post_id", type: "integer" }], rows: likes },
    ],
    foreign: [...FOREIGN, LIKES_FK],
    triggers: ["public.posts"],
    ...opts,
  });
}

const work = mkdtempSync(join(tmpdir(), "hv-load-"));
let n = 0;
/** An export of `db`, made by dump-core.mjs itself, in a folder of its own. */
async function exportOf(db) {
  const outDir = join(work, `export-${(n += 1)}`);
  const report = await dump({ executor: db.executor, outDir, via: "pg-wire" });
  if (report.status !== "ok") throw new Error(`the recette's export failed: ${show(report)}`);
  return outDir;
}
const sorted = (rows) => (rows ?? []).map((r) => JSON.stringify(Object.keys(r).sort().map((k) => [k, r[k]]))).sort();
const without = (rows, drop) => (rows ?? []).map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !drop.includes(k))));
const writes = (log) => log.statements.filter((s) => !/^(SELECT (?!setval)|BEGIN$|COMMIT$|ROLLBACK$|SET LOCAL)/i.test(s));
async function failure(p) {
  try {
    await p;
    return null;
  } catch (e) {
    return e;
  }
}
/** A load that must go through: its success is a named check, and what follows reads the
 *  database whatever happened, so that a load which fails is said, never a crash. */
async function loads(name, p) {
  try {
    const r = await p;
    check(name, true);
    return r;
  } catch (e) {
    check(name, false, e?.message ?? e);
    return null;
  }
}

try {
  const exported = await exportOf(source());

  // ── 1. what comes back is what was exported ────────────────────────────────
  console.log("\n=== what comes back is what was exported, table by table ===\n");
  {
    const t = target();
    const r = (await loads("un export entier se charge dans une base neuve", load({ executor: t.executor, inDir: exported, into: "empty" }))) ?? { loaded: [], notLoaded: [], lost: [] };
    for (const name of ["users", "teams", "posts", "ma table", "drafts"]) {
      const back = without(t.rows(`public.${name}`), ["created_at"]);
      const sent = without(SOURCE_ROWS[name], ["legacy"]);
      check(`la table ${name} revient telle qu'exportee`, show(sorted(back)) === show(sorted(sent)), `${show(back)} / ${show(sent)}`);
    }
    check("une table dont le nom n'est pas celui d'un fichier revient de son fichier (le nom de dump-core.mjs)", fileOfTable("public.ma table") === "public.ma_table.json" && t.rows("public.ma table").length === 1, fileOfTable("public.ma table"));
    check("une colonne ajoutee depuis prend sa valeur par defaut", t.rows("public.users").every((u) => u.created_at === "aujourd-hui"), show(t.rows("public.users")));
    check("guillemets, apostrophe, antislash et retour a la ligne reviennent intacts", t.rows("public.posts").find((p) => p.id === "100")?.notes === SOURCE_ROWS.posts[0].notes, t.rows("public.posts").find((p) => p.id === "100")?.notes);
    check("la reponse dit les tables chargees et leurs lignes", show(r.loaded.map((x) => [x.name, x.rows]).sort()) === show([["public.drafts", 0], ["public.ma table", 1], ["public.posts", 2], ["public.teams", 2], ["public.users", 3]]) && r.rows === 8, show(r.loaded));
    check("... celles qu'il n'a pas pu charger, absentes de la base, avec leurs lignes", r.notLoaded.length === 1 && r.notLoaded[0].name === "public.archive" && r.notLoaded[0].rows === 2, show(r.notLoaded));
    check("... et les colonnes perdues, que la table n'a plus", show(r.lost) === show([{ name: "public.posts", columns: ["legacy"] }]), show(r.lost));
    check("une seule transaction, ouverte et validee une fois", t.log.begun === 1 && t.log.committed === 1 && t.log.rolledBack === 0, show(t.log));
    check("rien n'est ecrit hors de la transaction", t.log.writesOutside.length === 0, show(t.log.writesOutside));
    check("aucune valeur dans le texte d'une instruction : elles partent en parametres", !t.log.statements.some((s) => s.includes(SECRET) || s.includes("exemple.fr") || s.includes("Bonjour")), t.log.statements.find((s) => s.includes(SECRET) || s.includes("exemple.fr")));
    check("... et elles y partent bien", t.log.params.some((p) => p.includes(`${SECRET}-1`)), show(t.log.params.filter((p) => p.length)));
  }

  // ── 2. the plan writes nothing, and says what a load would do ──────────────
  console.log("\n=== the plan writes nothing, and says what a load would do ===\n");
  {
    const t = target();
    const before = t.snapshot();
    const p = await planLoad({ executor: t.executor, inDir: exported, into: "empty" });
    check("le plan n'ecrit rien : il ne fait que lire", writes(t.log).length === 0 && t.log.begun === 0 && t.snapshot() === before, show(writes(t.log)));
    check("il dit les tables chargees, et leurs lignes dans l'export et aujourd'hui", show(p.tables.map((x) => [x.name, x.rows, x.now])) === show([["public.drafts", 0, 0], ["public.ma table", 1, 0], ["public.posts", 2, 0], ["public.teams", 2, 0], ["public.users", 3, 0]]), show(p.tables.map((x) => [x.name, x.rows, x.now])));
    const posts = p.tables.find((x) => x.name === "public.posts");
    const users = p.tables.find((x) => x.name === "public.users");
    check("une colonne generee n'est jamais ecrite, et elle est dite", posts && !posts.columns.includes("slug") && show(posts.generated) === show(["slug"]), show(posts));
    check("les colonnes que la table a en plus sont laissees a leur valeur par defaut, et dites", users && show(users.defaulted) === show(["created_at"]), show(users));
    check("une colonne d'identite est ecrite telle quelle", p.tables.find((x) => x.name === "public.teams")?.identity === true && users?.identity === false, show(p.tables.map((x) => [x.name, x.identity])));
    check("les tables de la base hors de l'export sont dites intactes", show(p.untouched) === show(["public.likes"]), show(p.untouched));
    const hosted = pgMemory({
      tables: [
        { table: "users", columns: [...columns.users, { name: "created_at", default: "aujourd-hui", nullable: false }] },
        { table: "teams", columns: columns.teams },
        { table: "posts", columns: columns.posts },
        { table: "ma table", columns: columns["ma table"] },
        { table: "drafts", columns: columns.drafts },
        { schema: "auth", table: "users", columns: [{ name: "id", type: "integer" }] },
        { schema: "storage", table: "objects", columns: [{ name: "id", type: "integer" }] },
      ],
      foreign: FOREIGN,
    });
    const ph = await planLoad({ executor: hosted.executor, inDir: exported, into: "empty" });
    check("les tables du fournisseur, hors des schemas de l'export, ne sont jamais listees", ph.untouched.length === 0 && ph.blocking.length === 0, show(ph.untouched));
    check("la cle d'une table hors de l'export qui designe une table chargee est dite", show(p.fromOutside) === show([{ name: "likes_post_id_fkey", of: "public.likes", to: "public.posts" }]), show(p.fromOutside));
    check("rien ne bloque un chargement possible", p.blocking.length === 0, show(p.blocking));

    const required = target({ extraColumns: { posts: [{ name: "summary", nullable: false }] } });
    const pr = await planLoad({ executor: required.executor, inDir: exported, into: "empty" });
    check("une colonne obligatoire, sans valeur par defaut, que l'export ne tient pas, bloque, et est nommee", pr.blocking.some((b) => /public\.posts: summary must hold a value/.test(b)), show(pr.blocking));
    const er = await failure(load({ executor: required.executor, inDir: exported, into: "empty" }));
    check("... et le chargement n'ouvre rien : rien n'est ecrit", er instanceof LoadError && /^Nothing was written/.test(er.message) && required.log.begun === 0 && writes(required.log).length === 0, er?.message);

    const full = target({ rows: { drafts: [{ id: "7", text: "brouillon" }] } });
    const pf = await planLoad({ executor: full.executor, inDir: exported, into: "empty" });
    check("une base neuve dont une table n'est pas vide bloque, et la table est nommee", pf.blocking.some((b) => /public\.drafts is not empty \(1 row/.test(b)), show(pf.blocking));
    const ef = await failure(load({ executor: full.executor, inDir: exported, into: "empty" }));
    check("... et rien n'est ecrit", ef instanceof LoadError && full.log.begun === 0 && full.rows("public.drafts").length === 1, ef?.message);

    const eInto = await failure(planLoad({ executor: target().executor, inDir: exported, into: "partout" }));
    check("un endroit inconnu est refuse", eInto instanceof LoadError && INTO.every((w) => eInto.message.includes(w)), eInto?.message);

    const partial = join(work, "partiel");
    mkdirSync(partial, { recursive: true });
    for (const f of ["schema.json", fileOfTable("public.users")]) writeFileSync(join(partial, f), readFileSync(join(exported, f)));
    const summary = JSON.parse(readFileSync(join(exported, "_summary.json"), "utf8"));
    writeFileSync(join(partial, "_summary.json"), JSON.stringify({ ...summary, tables: [{ name: "public.users", rows: 3 }, { name: "public.teams", error: "permission denied" }] }));
    const ep = await failure(planLoad({ executor: target().executor, inDir: partial, into: "empty" }));
    check("un export partiel n'est jamais charge, et sa table illisible est nommee", ep instanceof LoadError && /partial/.test(ep.message) && /public\.teams/.test(ep.message), ep?.message);

    const holed = join(work, "troue");
    mkdirSync(holed, { recursive: true });
    for (const f of ["schema.json", "_summary.json"]) writeFileSync(join(holed, f), readFileSync(join(exported, f)));
    const eh = await failure((async () => readExport(holed))());
    check("un export dont un fichier manque n'est jamais charge", eh instanceof LoadError && /not whole/.test(eh.message), eh?.message);
  }

  // ── 3. one transaction: a failure leaves everything as it was ──────────────
  console.log("\n=== one transaction: any failure leaves the database exactly as it was ===\n");
  {
    for (const [what, at] of [
      ["au deuxieme lot", (s, p) => /^INSERT INTO "public"\."users"/.test(s) && p.includes("c@exemple.fr")],
      ["a la remise d'une cle", (s) => /ADD CONSTRAINT "posts_author_id_fkey"/.test(s)],
      ["au recalage d'une sequence", (s) => /^SELECT setval/.test(s)],
    ]) {
      const t = target({ failOn: at });
      const before = t.snapshot();
      const e = await failure(load({ executor: t.executor, inDir: exported, into: "empty", maxParams: 10 }));
      check(`un echec ${what} annule tout : la base est exactement comme avant`, e instanceof LoadError && /^Nothing was written/.test(e.message) && t.snapshot() === before && t.log.rolledBack === 1 && t.log.committed === 0, e?.message);
    }
  }

  // ── 4. the foreign keys: off, then back, so checked ────────────────────────
  console.log("\n=== the foreign keys: taken off, put back, so checked ===\n");
  {
    const t = target();
    await loads("... (les cles)", load({ executor: t.executor, inDir: exported, into: "empty" }));
    const firstInsert = t.log.statements.findIndex((s) => /^INSERT/i.test(s));
    const dropped = [...FOREIGN, LIKES_FK].map((f) => t.log.statements.findIndex((s) => s.endsWith(`DROP CONSTRAINT "${f.name}"`)));
    check("chaque cle qui touche une table chargee est retiree avant la premiere ligne, celle d'une table hors de l'export comprise", firstInsert > 0 && dropped.every((i) => i >= 0 && i < firstInsert), show({ dropped, firstInsert }));
    check("toutes les cles sont remises, celle de la table hors de l'export comprise", show(t.foreignKeys()) === show([...FOREIGN, LIKES_FK].map((f) => f.name).sort()), show(t.foreignKeys()));
    check("une table qui se designe elle-meme, et deux qui se designent l'une l'autre, se chargent", t.rows("public.users").length === 3 && t.rows("public.teams").length === 2, show(t.rows("public.users")));

    const broken = await exportOf(source({ ...SOURCE_ROWS, posts: [...SOURCE_ROWS.posts, { id: "102", author_id: "99", title: "Orphelin", body: null, notes: null, slug: "orphelin", legacy: null }] }));
    const b = target();
    const before = b.snapshot();
    const e = await failure(load({ executor: b.executor, inDir: broken, into: "empty" }));
    check("une ligne qui viole une cle fait tout echouer, et la cle est nommee", e instanceof LoadError && /posts_author_id_fkey/.test(e.message) && /foreign keys back/.test(e.message), e?.message);
    check("... et rien n'est ecrit", b.snapshot() === before && b.log.committed === 0, b.log.committed);

    const keep = target({ rows: { users: [{ id: "1", email: "x", role: "member", team_id: null, referrer_id: null, created_at: "hier" }], posts: [{ id: "100", author_id: "1", title: "Ancien", body: null, notes: null, slug: "ancien" }] }, likes: [{ id: "1", post_id: "100" }] });
    await loads("... (une table hors de l'export dont les lignes trouvent encore la leur)", load({ executor: keep.executor, inDir: exported, into: "replace" }));
    check("les lignes d'une table hors de l'export qui trouvent encore la leur restent, et sa cle est remise", keep.rows("public.likes").length === 1 && keep.foreignKeys().includes("likes_post_id_fkey"), show(keep.rows("public.likes")));

    const lost = target({ rows: { users: [{ id: "1", email: "x", role: "member", team_id: null, referrer_id: null, created_at: "hier" }], posts: [{ id: "500", author_id: "1", title: "Neuf", body: null, notes: null, slug: "neuf" }] }, likes: [{ id: "1", post_id: "500" }] });
    const lostBefore = lost.snapshot();
    const el = await failure(load({ executor: lost.executor, inDir: exported, into: "replace" }));
    check("une ligne hors de l'export qui ne trouverait plus la sienne fait tout echouer, sa cle nommee", el instanceof LoadError && /likes_post_id_fkey/.test(el.message), el?.message);
    check("... et rien n'est ecrit", lost.snapshot() === lostBefore, "la base a change");
  }

  // ── 5. the project's database, emptied table by table ──────────────────────
  console.log("\n=== the project's database: the export's tables emptied, never by CASCADE, the others untouched ===\n");
  {
    const t = target({
      rows: {
        users: [{ id: "1", email: "ancien@exemple.fr", role: "member", team_id: null, referrer_id: null, created_at: "hier" }, { id: "9", email: "z@exemple.fr", role: "member", team_id: null, referrer_id: null, created_at: "hier" }],
        drafts: [{ id: "5", text: "un brouillon d'aujourd'hui" }],
      },
    });
    const p = await planLoad({ executor: t.executor, inDir: exported, into: "replace" });
    check("le plan dit, pour chaque table, ses lignes d'aujourd'hui et celles de l'export", show(p.tables.filter((x) => ["public.users", "public.drafts"].includes(x.name)).map((x) => [x.name, x.now, x.rows])) === show([["public.drafts", 1, 0], ["public.users", 2, 3]]), show(p.tables.map((x) => [x.name, x.now, x.rows])));
    await loads("un export se charge dans la base du projet", load({ executor: t.executor, inDir: exported, into: "replace" }));
    check("les tables de l'export ne tiennent plus que l'export", show(sorted(without(t.rows("public.users"), ["created_at"]))) === show(sorted(SOURCE_ROWS.users)) && t.rows("public.drafts").length === 0, show(t.rows("public.users")));
    const truncates = t.log.statements.filter((s) => /^TRUNCATE/i.test(s));
    check("une seule instruction les vide toutes, sans CASCADE", truncates.length === 1 && !/CASCADE/i.test(truncates[0]) && ["users", "teams", "posts", "ma table", "drafts"].every((x) => truncates[0].includes(`"${x}"`)), show(truncates));
    check("une table hors de l'export n'est jamais videe", !truncates.some((s) => s.includes('"likes"')), show(truncates));
  }

  // ── 6. generated, identity, sequences ──────────────────────────────────────
  console.log("\n=== generated columns never written, identity ones written, sequences past the highest value ===\n");
  {
    const t = target();
    await loads("... (colonnes generees, identite, sequences)", load({ executor: t.executor, inDir: exported, into: "empty" }));
    const inserts = t.log.statements.filter((s) => /^INSERT/i.test(s));
    check("aucune insertion n'ecrit la colonne generee : la base la recalcule", !inserts.some((s) => s.includes('"slug"')) && t.rows("public.posts").every((p) => p.slug === slugOf(p)), show(inserts.filter((s) => s.includes('"slug"'))));
    check("une colonne d'identite s'ecrit avec OVERRIDING SYSTEM VALUE, et seulement la", inserts.filter((s) => /"teams"/.test(s)).every((s) => /OVERRIDING SYSTEM VALUE/.test(s)) && inserts.filter((s) => !/"teams"/.test(s)).every((s) => !/OVERRIDING/.test(s)), show(inserts));
    check("le prochain numero d'une table suit le plus haut", t.nextval("public.users_id_seq") === 4 && t.nextval("public.posts_id_seq") === 102, `${t.sequence("public.users_id_seq")?.value} ${t.sequence("public.posts_id_seq")?.value}`);
    check("... celui d'une colonne d'identite aussi", t.nextval("public.teams_id_seq") === 12, show(t.sequence("public.teams_id_seq")));
    check("... et une table vide repart de 1", t.nextval("public.drafts_id_seq") === 1, show(t.sequence("public.drafts_id_seq")));
  }

  // ── 7. the person's triggers ───────────────────────────────────────────────
  console.log("\n=== the person's triggers: suspended during the load, back after ===\n");
  {
    const t = target();
    await loads("... (un declencheur de la personne)", load({ executor: t.executor, inDir: exported, into: "empty" }));
    check("un declencheur de la personne ne se declenche pas pendant le chargement", t.log.fired.length === 0, show(t.log.fired));
    check("... et il est remis en service a la fin", t.triggerEnabled("public.posts") === true, t.triggerEnabled("public.posts"));
    check("seules les tables qui en portent sont touchees", t.log.statements.filter((s) => /TRIGGER USER$/.test(s)).every((s) => s.includes('"posts"')), show(t.log.statements.filter((s) => /TRIGGER USER$/.test(s))));
  }

  // ── 8. batches ─────────────────────────────────────────────────────────────
  console.log("\n=== the values go by batches, under the parameters and a size ===\n");
  {
    const t = target();
    await loads("... (par lots de dix parametres)", load({ executor: t.executor, inDir: exported, into: "empty", maxParams: 10 }));
    const userInserts = t.log.statements.filter((s) => /^INSERT INTO "public"\."users"/.test(s));
    check("sous le plafond des parametres, une table part en plusieurs lots", userInserts.length === 2 && t.rows("public.users").length === 3, show(userInserts));
    check("... et aucun lot ne le depasse", t.log.params.every((p) => p.length <= 10), show(t.log.params.map((p) => p.length)));
    const s = target();
    await loads("... (par lots de vingt caracteres)", load({ executor: s.executor, inDir: exported, into: "empty", maxBytes: 20 }));
    check("au-dela d'une taille, un lot de plus", s.log.statements.filter((x) => /^INSERT INTO "public"\."posts"/.test(x)).length === 2 && s.rows("public.posts").length === 2, show(s.log.statements.filter((x) => /^INSERT/.test(x))));
  }

  // ── 9. never a value on screen ─────────────────────────────────────────────
  console.log("\n=== never a value on screen ===\n");
  {
    const bad = await exportOf(source({ ...SOURCE_ROWS, posts: [{ ...SOURCE_ROWS.posts[0], author_id: `${SECRET}-9` }] }));
    const t = target();
    const e = await failure(load({ executor: t.executor, inDir: bad, into: "empty" }));
    check("une valeur que la base refuse ne parait pas dans l'erreur", e instanceof LoadError && !e.message.includes(SECRET) && /invalid input syntax for type integer/.test(e.message), e?.message);
    check("... qui dit l'etape et la table", /\(rows, public\.posts\)/.test(e?.message ?? ""), e?.message);

    const twice = await exportOf(source({ ...SOURCE_ROWS, users: [...SOURCE_ROWS.users, { ...SOURCE_ROWS.users[0], email: `${SECRET}@exemple.fr` }] }));
    const d = target();
    const ed = await failure(load({ executor: d.executor, inDir: twice, into: "empty" }));
    check("une cle en double : la contrainte nommee, jamais le detail ni ses valeurs", ed instanceof LoadError && /"users_pkey"/.test(ed.message) && !/already exists|Key \(/.test(ed.message) && !ed.message.includes(SECRET), ed?.message);
    check("les noms de la base restent, une valeur citee devient des points de suspension", scrub('ERROR: invalid input syntax for type uuid: "s3cr3t" (22P02) on "posts"', new Set(["posts"])) === 'ERROR: invalid input syntax for type uuid: "…" (22P02) on "posts"', scrub('ERROR: invalid input syntax for type uuid: "s3cr3t" (22P02) on "posts"', new Set(["posts"])));
  }

  // ── 10. counted against the export ─────────────────────────────────────────
  console.log("\n=== every table counted against the export ===\n");
  {
    const shifted = join(work, "decale");
    mkdirSync(shifted, { recursive: true });
    for (const f of ["schema.json", ...["users", "teams", "posts", "ma table", "drafts", "archive"].map((x) => fileOfTable(`public.${x}`))]) writeFileSync(join(shifted, f), readFileSync(join(exported, f)));
    const summary = JSON.parse(readFileSync(join(exported, "_summary.json"), "utf8"));
    writeFileSync(join(shifted, "_summary.json"), JSON.stringify({ ...summary, tables: summary.tables.map((x) => (x.name === "public.users" ? { ...x, rows: 4 } : x)) }));
    const t = target();
    const before = t.snapshot();
    const e = await failure(load({ executor: t.executor, inDir: shifted, into: "empty" }));
    check("un fichier qui ne tient pas les lignes que son resume annonce est refuse", e instanceof LoadError && /does not hold the 4 row/.test(e.message), e?.message);
    check("... et rien n'est ecrit", t.snapshot() === before, "la base a change");

    const swallow = target({ swallowInto: "public.drafts" });
    const sw = await exportOf(source({ ...SOURCE_ROWS, drafts: [{ id: "1", text: "a" }] }));
    const before2 = swallow.snapshot();
    const es = await failure(load({ executor: swallow.executor, inDir: sw, into: "empty" }));
    check("une table qui, chargee, ne tient pas les lignes de l'export fait tout annuler", es instanceof LoadError && /\(count, public\.drafts\)/.test(es.message) && swallow.snapshot() === before2, es?.message);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

// ── Une base sans table, et des tables que le rôle ne voit pas (banc solo du 04/11/2026) ──
// information_schema ne liste que ce que le rôle peut lire : le catalogue départage une base qui ne
// contient encore rien (une sauvegarde sans données, normale après /add-db) de tables invisibles
// (aucune sauvegarde), et un catalogue illisible ne décide rien.
{
  const executeur = (catalogue) => ({
    async query(text) {
      if (/pg_catalog\.pg_class/.test(text)) {
        if (catalogue === null) throw new Error("catalogue illisible");
        return { rows: [{ n: catalogue }] };
      }
      return { rows: [] };
    },
  });
  const dossier = mkdtempSync(join(tmpdir(), "hv-vide-"));
  try {
    const vide = await dump({ executor: executeur(0), outDir: join(dossier, "a"), via: "essai" });
    check("base sans aucune table : statut ok, marquée emptyDatabase", vide.status === "ok" && vide.tableCount === 0 && vide.emptyDatabase === true, JSON.stringify(vide));
    const cachees = await dump({ executor: executeur(3), outDir: join(dossier, "b"), via: "essai" });
    check("tables invisibles au rôle : erreur qui le dit, jamais emptyDatabase", cachees.status === "error" && !cachees.emptyDatabase && /3 table\(s\) exist/.test(cachees.reason ?? ""), JSON.stringify(cachees));
    const muet = await dump({ executor: executeur(null), outDir: join(dossier, "c"), via: "essai" });
    check("catalogue illisible : rien n'est conclu (pas d'emptyDatabase)", muet.status === "ok" && muet.tableCount === 0 && !muet.emptyDatabase, JSON.stringify(muet));
  } finally {
    rmSync(dossier, { recursive: true, force: true });
  }
}
for (const h of ["hypervibe", "hypervibe-enterprise-collab"]) {
  const p = join(SCRIPTS, "..", "..", h, "scripts", "save-project", "build-snapshot.mjs");
  let t = "";
  try { t = readFileSync(p, "utf8"); } catch { continue; }
  check(`${h} : /save-project ne passe une base vide en « skipped » que sur emptyDatabase`, /tableCount \?\? 0\) === 0 && payload\.emptyDatabase === true\)\s*\{\s*logStep\("db-dump", "skipped"/.test(t));
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.log(`${failures} ECHEC(S)`);
  process.exit(1);
}
