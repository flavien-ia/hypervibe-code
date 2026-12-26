// legacy-ci.mjs - What a project's repository carried before the host's script, as the shipped host
// modules declare it (meta.legacyCi): the older workflows' file names, to recognise a project of an
// earlier version without naming its host. Read by check-deps and save-project.
//
//   import { legacyWorkflows } from "./host/legacy-ci.mjs";
//   await legacyWorkflows()  -> ["<older workflow>.yml", ...] (every shipped host module's)

import { everyModule } from "../stack/modules.mjs";

/** The older workflows every shipped host module declares, file names only. */
export async function legacyWorkflows() {
  const out = new Set();
  for (const { module: mod } of await everyModule("host")) {
    for (const w of mod.meta?.legacyCi?.workflows ?? []) out.add(w);
  }
  return [...out];
}
