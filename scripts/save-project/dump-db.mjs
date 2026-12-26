#!/usr/bin/env node
// dump-db.mjs - Dump a PostgreSQL database to JSON files (one per table) + schema.
//
// Usage:
//   DUMP_DB_CONN=<postgres-url> node dump-db.mjs --out-dir <dir> [--project-dir <path>]
//
// The connection string is a secret, whole: it comes through the DUMP_DB_CONN environment
// variable of this process (what build-snapshot.mjs sets), never through its arguments,
// which anything running on the machine can read in the process list. --conn-string is
// still accepted for a hand-run, with that warning.
//
// Writes:
//   <out-dir>/schema.json          - list of tables + columns + types
//   <out-dir>/<schema>.<table>.json - data rows for each user table
//   <out-dir>/_summary.json        - quick summary (table count, total rows)
//
// The database is read through the EXECUTOR of the project's database module
// (scripts/db/contract.mjs): SQL over HTTP where the provider answers it, the project's own
// PostgreSQL driver otherwise. Nothing to install, and no provider is named here.
//
// What this export does NOT capture is said in its summary (`notCaptured`): indexes,
// constraints, sequences, extensions, views, functions. It saves the DATA; the provider's
// own backups, named by its module, save the rest.
//
// Exits 0 on success, 1 on error. Final stdout line is a JSON status report:
//   "ok"       every table was read
//   "partial"  some tables could not be read: they are NAMED (failedTables), exit 0
//   "error"    nothing could be read, or no table at all was readable: exit 1
// An export of a database nothing could be read from is not a backup, and never says "ok".

import { fileURLToPath } from "node:url";
import { loadModule } from "../stack/resolve.mjs";
import { everyModule } from "../stack/modules.mjs";
import { hostOf } from "../db/connection.mjs";
// The export itself is scripts/db/dump-core.mjs, which a project's repository also carries for
// its weekly export (lot 7, step 6): this script only opens the project's database for it.
import { dump } from "../db/dump-core.mjs";

export { dump };

/**
 * The module that reads THIS connection (revue finale, 2.9): the project's choice. When nothing
 * chose (no stack manifest: the harness's default answers) and the default does not own the
 * connection's host, the project was wired by hand to another PostgreSQL, which the versions before
 * the seam saved through the project's own driver: it is read by the first module this harness ships
 * that owns that host, a module that reaches any PostgreSQL by its connection alone coming last, and
 * `readAs` says so (with the command that records the choice). `home`: recettes only (where the
 * machine's stack manifest is looked for).
 * @returns {Promise<{module: object, displayName: string, readAs: {provider: string, note: string}|null}>}
 */
export async function moduleFor(projectDir, conn, { home } = {}) {
  const resolved = await loadModule("db", { projectDir, ...(home ? { home } : {}) });
  const mine = resolved.module;
  const host = hostOf(conn);
  const owned = (mod, h) => {
    try {
      return mod.ownsHost(h) === true;
    } catch {
      return false;
    }
  };
  if (resolved.source !== "default" || !host || typeof mine.ownsHost !== "function" || owned(mine, host)) {
    return { module: mine, displayName: mine.meta.displayName, readAs: null };
  }
  const specific = [];
  const anyHost = [];
  for (const { provider, module: mod } of await everyModule("db")) {
    if (provider === resolved.provider) continue;
    if (typeof mod.ownsHost !== "function" || typeof mod.executor !== "function" || !owned(mod, host)) continue;
    // A module that owns a name nobody can have reaches any PostgreSQL: the last resort.
    (owned(mod, "hypervibe-no-such-host.invalid") ? anyHost : specific).push(mod);
  }
  const chosen = specific[0] ?? anyHost[0];
  if (!chosen) return { module: mine, displayName: mine.meta.displayName, readAs: null };
  const note = `read as ${chosen.meta.displayName}: no provider is recorded for this project, and ${mine.meta.displayName}, the default one, does not reach ${host}. \`node scripts/db/db.mjs use ${chosen.meta.provider}\` records the project's.`;
  return { module: chosen, displayName: chosen.meta.displayName, readAs: { provider: chosen.meta.provider, note } };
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
  const args = process.argv.slice(2);
  const arg = (name) => (args.indexOf(name) >= 0 ? args[args.indexOf(name) + 1] : null);
  const CONN = process.env.DUMP_DB_CONN || arg("--conn-string");
  const OUT = arg("--out-dir");
  const PROJECT_DIR = arg("--project-dir") || process.cwd();
  if (!CONN || !OUT) {
    console.error("Usage: DUMP_DB_CONN=<url> node dump-db.mjs --out-dir <dir> [--project-dir <path>]");
    process.exit(1);
  }
  if (!process.env.DUMP_DB_CONN) {
    console.error("[dump-db] --conn-string met l'URL de connexion dans la liste des processus et l'historique du shell : preferer la variable d'environnement DUMP_DB_CONN.");
  }
  let executor = null;
  try {
    const chosen = await moduleFor(PROJECT_DIR, CONN);
    executor = chosen.module.executor(CONN, { projectDir: PROJECT_DIR });
    const report = await dump({ executor, outDir: OUT, via: chosen.displayName });
    console.log(JSON.stringify(chosen.readAs ? { ...report, readAs: chosen.readAs } : report));
    if (report.status === "error") process.exitCode = 1;
  } catch (e) {
    // Never the connection string: a module's refusal names the host at most.
    console.log(JSON.stringify({ status: "error", reason: String(e.message).replaceAll(CONN, "[connection]") }));
    process.exitCode = 1;
  } finally {
    if (executor) await executor.close().catch(() => {});
  }
}
