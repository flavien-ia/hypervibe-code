// project-rules.mjs - What the project's database module brings to the rules the harness
// writes into CLAUDE.md files, for the scripts that write those blocks.
//
// A rule about what a provider's plan allows (outgoing traffic, compute, when the database
// goes to sleep) is module data: its text comes from the module's rules(), built from its
// limits(), so no number and no provider name is typed in the harness's own catalogue
// (scripts/rules/rules.mjs). No credential is read here: rules() is pure.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadModule } from "../stack/resolve.mjs";
import { resolveConnection } from "./connection.mjs";

async function moduleOf(projectDir) {
  try {
    return (await loadModule("db", { projectDir })).module;
  } catch {
    return null;
  }
}

/** The entries the project's database module adds to the catalogue ({id, scope, text, ...}, or
 *  {id, retired, textShas} for a wording it retired). Nothing when no module resolves: an
 *  installed rule then reads as "unknown", which the engine keeps untouched. */
export async function databaseRules(projectDir = process.cwd()) {
  const mod = await moduleOf(projectDir);
  return typeof mod?.rules === "function" ? mod.rules() : [];
}

/** Whether a database is wired in this project: what turns the `--with-db` rules on. Detected
 *  from the project itself, so that /bootstrap, /add-db and /update-hypervibe-code agree without
 *  passing a flag around: a connection in its files, or a database package in its manifest. */
export async function databaseWired(projectDir) {
  try {
    if (resolveConnection({ projectDir, env: {} })) return true;
    const pkg = join(projectDir, "package.json");
    if (!existsSync(pkg)) return false;
    const json = JSON.parse(readFileSync(pkg, "utf8"));
    const deps = { ...json.dependencies, ...json.devDependencies };
    const mod = await moduleOf(projectDir);
    const packages = ["drizzle-orm", ...(typeof mod?.driver === "function" ? mod.driver().packages ?? [] : [])];
    return packages.some((name) => deps[name]);
  } catch {
    // A malformed package.json is not this script's problem: no database rule.
    return false;
  }
}
