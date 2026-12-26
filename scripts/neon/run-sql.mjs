#!/usr/bin/env node
// The SQL command moved to scripts/db/run-sql.mjs, where it serves every database provider
// (scripts/db/contract.mjs). This name is kept so that nothing written against it breaks:
// the rules already written into projects, the skills, the Bash guardrail all name it. It
// hands the same command line over, and keeps the exports a recette imported from here.


export { splitStatements, statementsDestructrices } from "../db/sql-guard.mjs";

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
  const { run } = await import("../db/run-sql.mjs");
  const { code, stdout, stderr } = await run(process.argv.slice(2));
  if (stderr) process.stderr.write(`${stderr}\n`);
  if (stdout) process.stdout.write(stdout);
  process.exitCode = code;
}
