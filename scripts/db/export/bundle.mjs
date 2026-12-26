// bundle.mjs - What a project's repository carries for its weekly export (lot 7, step 6): the
// script and what it imports, flat, in the repository's scripts folder. Each of them imports
// nothing but Node and its neighbours (test-db-export.mjs holds it). The forge adds its own context
// (ciFiles: ci-context.mjs), and the database's module its certificate authority when it has one.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXPORT } from "../contract.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "..");

/** The repository's file name of each, and where the harness keeps it. */
const SOURCES = Object.freeze([
  [EXPORT.script, join(HERE, "db-export.mjs")],
  ["pg-wire.mjs", join(SCRIPTS, "db", "pg-wire.mjs")],
  ["dump-core.mjs", join(SCRIPTS, "db", "dump-core.mjs")],
  ["s3.mjs", join(SCRIPTS, "storage", "s3.mjs")],
]);

/**
 * @param {{authority?: string|null}} [o]  the database's certificate authority, in PEM, or nothing
 * @returns {{path: string, content: string}[]}  paths relative to the repository's scripts folder
 */
export function exportFiles({ authority = null } = {}) {
  const files = SOURCES.map(([path, from]) => ({ path, content: readFileSync(from, "utf8") }));
  if (authority) files.push({ path: EXPORT.authorityFile, content: authority });
  return files;
}
