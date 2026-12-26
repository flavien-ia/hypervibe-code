#!/usr/bin/env node
// update-project-claude-md.mjs - Keep the Hypervibe rule block in a project's
// own CLAUDE.md in step with the plugin.
//
// These are the rules that only mean something inside a T3/Next project and its database:
// typing, JSX, responsive, slugs, database reads, the pre-production audit.
// They used to live in the global block, which is read at the start of every
// session in every folder, including the ones that have nothing to do with a
// web app. Here they are loaded where the code they govern is.
//
// Second benefit: a project CLAUDE.md is versioned, so the rules travel with
// the repository to whoever clones it.
//
// The block is inserted under "## Conventions" when that section exists (the
// structure /bootstrap writes), at the end of the file otherwise. Free-form
// lines added by the add-* skills through _update-claude-md live OUTSIDE the
// block and are never touched.
//
// Usage:
//   node scripts/rules/update-project-claude-md.mjs [--dir <project>]
//                                                   [--with-db] [--dry-run] [--reset <ids>]
//
// stdout: one JSON line, same shape as the global script.

import { join, resolve } from "node:path";
import { databaseRules, databaseWired } from "../db/project-rules.mjs";
import { emailRules } from "../email/project-rules.mjs";
import { vaultRules } from "../vault/vault-rules.mjs";
import { buildRuleSets } from "./rules.mjs";
import { PROJECT_BLOCK } from "./blocks.mjs";
import { syncManagedBlock } from "./managed-block.mjs";

const argv = process.argv.slice(2);
const args = new Set(argv);
const dirIdx = argv.indexOf("--dir");
const dir = resolve(dirIdx >= 0 ? argv[dirIdx + 1] : process.cwd());
// A rule kept as the person's that names an old copy of the plugin (the answer's `stalePaths`) is put
// back to the plugin's wording only when named here, on the person's yes.
const resetIdx = argv.indexOf("--reset");
const reset = resetIdx >= 0 ? String(argv[resetIdx + 1] ?? "").split(",").map((s) => s.trim()).filter(Boolean) : [];

// The database rules are only true where a database is actually wired (databaseWired), and
// the ones that depend on the provider come from the project's database module. The sender's
// quirks come from the module of the sender the project holds (scripts/email/project-rules.mjs, lot
// 8, step 8g): none for a project that sends no mail, and another sender's taken away untouched.
const flags = new Set();
if (args.has("--with-db") || (await databaseWired(dir))) flags.add("--with-db");

const file = join(dir, "CLAUDE.md");
const report = syncManagedBlock({
  file,
  ...PROJECT_BLOCK,
  ...buildRuleSets("project", flags, [...(await databaseRules(dir)), ...(await emailRules(dir)), ...(await vaultRules())]),
  dryRun: args.has("--dry-run"),
  reset,
});

console.log(JSON.stringify({ ...report, file }));
