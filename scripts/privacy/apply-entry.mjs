// apply-entry.mjs - A module's entry written into the project's privacy registry, by the registry's
// own script (update-privacy-policy.mjs --entry --from-module), which checks it field by field.
//
// One helper for every facade that writes such an entry with `subprocessor --apply` (the zone, the
// email sender, the database, the storage, the site's host): final review 6.44,
// 21/10/2026. A project marked as a private tool keeps no registry: the script says so and writes
// nothing, and the facade then answers `applied: false` with that reason, never "written".
//
//   import { applyEntry } from "../privacy/apply-entry.mjs";
//   const { applied, reason } = applyEntry(<the folder the registry lives under>, entry);
//
// Throws {code 1} when the registry's script refused the entry, with its words.

import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, ProviderError } from "../stack/contract.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "update-privacy-policy.mjs");

/** What a facade says when the project keeps no registry. */
export const PRIVATE_TOOL_REASON = "The project is marked as a private tool: it keeps no registry, and nothing was written.";

/** @param {string} cwd  where the registry's script runs (the project's site folder)
 *  @param {object} entry  the module's entry
 *  @returns {{applied: boolean, reason?: string}} */
export function applyEntry(cwd, entry) {
  const file = join(tmpdir(), `hypervibe-subprocessor-${process.pid}-${Date.now()}.json`);
  writeFileSync(file, JSON.stringify(entry, null, 2), "utf8");
  let r;
  try {
    r = spawnSync(process.execPath, [SCRIPT, "--entry", file, "--from-module"], { cwd, encoding: "utf8", windowsHide: true });
  } finally {
    rmSync(file, { force: true });
  }
  if (r.status !== 0) throw new ProviderError(EXIT.ERROR, `The privacy registry was not updated: ${String(r.stderr || r.stdout || "").trim().slice(0, 300)}`);
  // The registry's script said it wrote nothing: a project marked as a private tool.
  if (/private tool/.test(String(r.stdout))) return { applied: false, reason: PRIVATE_TOOL_REASON };
  return { applied: true };
}
