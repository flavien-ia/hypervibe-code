#!/usr/bin/env node
// The schema drift check moved to scripts/db/schema-drift.mjs, where it serves every database
// provider (it reads the database through the executor of the project's module). This name
// is kept so that nothing written against it before breaks (a project's notes from an earlier
// version may name it; the recette imports it here, which keeps it working); the harness itself
// names scripts/db/schema-drift.mjs. It hands the same command line over.

export * from "../db/schema-drift.mjs";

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
  const { runCli } = await import("../db/schema-drift.mjs");
  await runCli(process.argv.slice(2));
}
