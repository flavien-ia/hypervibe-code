#!/usr/bin/env node
// run-sql.mjs - Run SQL against the project's database, whoever the provider is.
//
// The statement goes through the guards common to every provider (sql-guard.mjs), then to
// the executor of the project's database module (scripts/db/contract.mjs): SQL over HTTP
// where the provider answers it, the project's own PostgreSQL driver otherwise. Nothing to
// install either way, and never a command-line client the person would have to set up.
//
//   node run-sql.mjs "SELECT count(*) FROM users"          # the project's DATABASE_URL
//   node run-sql.mjs "ALTER TABLE t ADD COLUMN a int; ALTER TABLE t ADD COLUMN b int"
//   node run-sql.mjs --restored "SELECT count(*) FROM users"   # the database a copy was put back
//                                                   into (db.mjs restore-backup), never production
//
// The connection is found in ONE order (connection.mjs): the environment, the project's
// .env, its .env.local. `--conn <url>` is still accepted for one version with a warning: an
// argument is visible in the process list and the shell history, the variable is not.
//
// MULTI-STATEMENT: the input is split on top-level semicolons and sent as ONE batch, which
// is ATOMIC: a half-applied schema migration is impossible by default.
//   --no-tx  run the statements one by one instead, for commands that cannot run inside a
//            transaction block (CREATE INDEX CONCURRENTLY, VACUUM, ...).
//
// DESTRUCTIVE STATEMENTS (any DROP, TRUNCATE, DELETE/UPDATE without a real WHERE, a DO
// block running dynamic SQL) are refused unless --destructif is passed: exit 6, BEFORE any
// connection. The check lives here and not only in the Bash guardrail, because a hook only
// sees the command line, and hosts without hooks have no guardrail at all.
//
// Output (stdout): JSON. One statement → { rows, rowCount, command }. Several →
// { statements: [{ statement, command, rowCount, rows }], statementCount, atomic }.
// Exit 0 ok, 1 error, 6 destructive statement refused.

import { loadModule } from "../stack/resolve.mjs";
import { RESTORED_ENV, resolveConnection } from "./connection.mjs";
import { splitStatements, statementsDestructrices } from "./sql-guard.mjs";

/** @returns {Promise<{code: number, stdout: string, stderr: string}>} */
export async function run(argv, { module, fetchImpl, env = process.env, cwd = process.cwd() } = {}) {
  const err = [];
  let conn = null;
  let query = null;
  let noTx = false;
  let destructifOk = false;
  let restored = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--conn") {
      conn = argv[++i];
      err.push("[run-sql] --conn met l'URL de connexion dans la liste des processus et l'historique du shell : preferer la variable d'environnement DATABASE_URL.");
    } else if (argv[i] === "--no-tx") noTx = true;
    else if (argv[i] === "--destructif" || argv[i] === "--destructive") destructifOk = true;
    else if (argv[i] === "--restored") restored = true;
    else if (query === null) query = argv[i];
  }
  const out = (code, stdout = "") => ({ code, stdout, stderr: err.join("\n") });
  if (!query) {
    err.push('Usage: run-sql.mjs [--no-tx] [--destructif] [--restored] "<SQL>"');
    return out(1);
  }

  const danger = statementsDestructrices(query);
  if (danger.length > 0 && !destructifOk) {
    err.push(
      `Refuse : instruction destructrice (${danger.join(", ")}).\n` +
        "La base atteinte par DATABASE_URL peut etre la production, et rien de cela ne se rattrape entre deux sauvegardes.\n" +
        "Si c'est bien voulu, relancer la meme commande avec le drapeau --destructif (une confirmation sera demandee).\n" +
        "Pour un DELETE ou un UPDATE, ajouter une clause WHERE suffit le plus souvent.",
    );
    return out(6);
  }

  // --restored: the database a copy was put back into (db.mjs restore-backup), whose connection
  // the person's harness keeps under a name of its own; never the project's own by mistake.
  if (!conn) conn = resolveConnection({ projectDir: cwd, env, ...(restored ? { name: RESTORED_ENV } : {}) })?.url ?? null;
  if (!conn) {
    err.push(restored ? `No ${RESTORED_ENV} in the environment nor in the project's .env files: no copy was put back from this project's folder (db.mjs restore-backup), or its database was destroyed since.` : "No connection string. Set DATABASE_URL, or run from a project with DATABASE_URL in .env.");
    return out(1);
  }

  let executor;
  try {
    const mod = module ?? (await loadModule("db", { projectDir: cwd })).module;
    executor = mod.executor(conn, { projectDir: cwd, fetchImpl });
  } catch (e) {
    // Never the connection string: a module's refusal names the host at most.
    err.push(String(e.message).replaceAll(conn, "[connection]"));
    return out(1);
  }

  const statements = splitStatements(query);
  try {
    if (statements.length <= 1) {
      const r = await executor.query(statements[0] ?? query);
      return out(0, JSON.stringify({ rows: r.rows, rowCount: r.rowCount, command: r.command }));
    }
    const results = await executor.batch(statements, { atomic: !noTx });
    const shaped = results.map((r, i) => ({ statement: statements[i].slice(0, 120), command: r.command, rowCount: r.rowCount, rows: r.rows }));
    return out(0, JSON.stringify({ statements: shaped, statementCount: shaped.length, atomic: !noTx }));
  } catch (e) {
    const message = String(e.message).replaceAll(conn, "[connection]");
    if (statements.length > 1 && !noTx) err.push(`${message} (in a ${statements.length}-statement atomic batch: nothing was applied)`);
    else if (statements.length > 1) err.push(`${message}\nStatements 1..${e.applied ?? "?"} were already applied and are NOT rolled back (--no-tx).`);
    else err.push(message);
    return out(1);
  } finally {
    await executor.close().catch(() => {});
  }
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
  const { code, stdout, stderr } = await run(process.argv.slice(2));
  if (stderr) process.stderr.write(`${stderr}\n`);
  if (stdout) process.stdout.write(stdout);
  process.exitCode = code;
}
