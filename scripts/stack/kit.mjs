// kit.mjs - What the harness lends to a module that lives outside it (modules.mjs), and the two
// helpers such a module needs because it does: where its own files are, and the text of a file of
// the harness it hands over to something else (a clock that embeds the reader of schedules).
//
// A module of the harness may use the helpers too: it can then be copied under another name.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The files lent, imported as `hypervibe/<file>`, the path under scripts/. This list is a surface
 *  other people's code relies on: a file leaves it, or loses an export, only with an entry of the
 *  changelog. Never the vault: a module is handed its own key by its facade (configure), and no
 *  other. Nor a file of one of the harness's modules: a copy brings along what it shares with its
 *  neighbours (own-modules.mjs copy). */
export const KIT = Object.freeze([
  "stack/contract.mjs", "stack/kit.mjs",
  "ai/contract.mjs", "clock/contract.mjs", "db/contract.mjs", "dns/contract.mjs",
  "email/contract.mjs", "forge/contract.mjs", "host/contract.mjs", "storage/contract.mjs",
  "_env-line.mjs", "_spawn.mjs",
  "ai/write-key.mjs",
  "clock/alert-key.mjs", "clock/cron.mjs", "clock/runtime/code-version.mjs", "clock/runtime/job-modules.mjs", "clock/runtime/node-delivery.mjs", "clock/runtime/worker.js",
  "db/pg-wire.mjs", "db/restored.mjs",
  "email/record-names.mjs",
  "forge/tool-path.mjs",
  "manifest/locate.mjs",
  "storage/s3.mjs",
]);

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The whole path of a file of the module that asks, with forward slashes: pathIn(import.meta.url,
 *  "SETUP.md#key"). What the harness names from its own root, a module outside it names so. */
export const pathIn = (url, file) => join(dirname(fileURLToPath(url)), file).split("\\").join("/");

/** The text of a file the harness lends, to be written or sent elsewhere as it is. */
export function sourceOf(file) {
  if (!KIT.includes(file)) throw new Error(`${file} is not lent to modules (scripts/stack/kit.mjs)`);
  return readFileSync(join(SCRIPTS, file), "utf8");
}
