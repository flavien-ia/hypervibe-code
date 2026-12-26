#!/usr/bin/env node
// stack/forge-choice.mjs - Whether a person's code also lives at the forge, where the forge is optional.
//
// On the European stack the site is built at its host, from this computer (selfBuild): no forge
// is on the way of a deployment. Since 18/12/2026 (decision of the author) the stack's forge is
// OPTIONAL: /start-hypervibe-code says what it is for (the code's history kept away from this computer, working
// with others), that only the code goes there (never a key, the .env nor a visitor's data), and
// what the forge's own sheet says of it (section #optional), then asks once. The answer is written
// in the machine's manifest, on the forge's entry:
//   { "provider": "<forge>", "optional": true }               not asked yet       -> "ask"
//   { "provider": "<forge>", "optional": true, "use": true }  the code goes there -> "use"
//   { "provider": "<forge>", "optional": true, "use": false } it stays here       -> "none"
// An entry that is not optional (the default stack, an organisation's choice) answers null: the
// forge is then what it always was. The deployment never goes through the forge on this stack,
// whatever the answer: the repository only keeps and shares the code (no key of the host leaves
// for the forge, no build runs there).
//
// Usage:
//   node forge-choice.mjs [status]        -> {"choice": "ask"|"use"|"none"|null, "provider": ...}
//   node forge-choice.mjs use | none      -> writes the answer, then the same JSON
// Exit codes: 0 ok, 1 error (no optional forge on this machine, an unreadable manifest).

import { readFileSync, writeFileSync } from "node:fs";
import { machineEntry } from "./resolve.mjs";

/** The person's answer about the optional forge: "ask", "use", "none", or null when the forge of
 *  this machine is not optional. Never throws: an unreadable manifest answers null. */
export function forgeChoice(opts = {}) {
  try {
    const { entry } = machineEntry("forge", { projectDir: null, ...opts });
    if (!entry || entry.optional !== true) return null;
    return entry.use === true ? "use" : entry.use === false ? "none" : "ask";
  } catch {
    return null;
  }
}

/** Writes the person's answer ("use" or "none") on the machine's optional forge entry. */
export function writeForgeChoice(answer, opts = {}) {
  if (answer !== "use" && answer !== "none") throw new Error(`"${answer}" is no answer: use or none.`);
  const read = machineEntry("forge", { projectDir: null, ...opts });
  if (!read.entry || read.entry.optional !== true) throw new Error("The forge of this machine is not optional: nothing to choose here.");
  if (!read.modules) throw new Error("Several stacks on this machine and none in view: say which one before choosing.");
  read.modules.forge = { ...read.entry, use: answer === "use" };
  const raw = JSON.parse(readFileSync(read.file, "utf8"));
  // The modules object is the manifest itself, or one of its stacks: write the manifest whole.
  const manifest = read.modules === read.manifest ? read.modules : mergeStack(raw, read);
  writeFileSync(read.file, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return forgeChoice(opts);
}

/** The manifest with the forge entry written in the stack it was read in. */
function mergeStack(raw, read) {
  if (read.stack && raw.stacks && raw.stacks[read.stack]) {
    raw.stacks[read.stack] = { ...raw.stacks[read.stack], forge: read.modules.forge };
    return raw;
  }
  return { ...raw, forge: read.modules.forge };
}

function main(argv) {
  const [cmd = "status"] = argv;
  if (cmd === "use" || cmd === "none") writeForgeChoice(cmd);
  else if (cmd !== "status") throw new Error(`Unknown command "${cmd}": status, use or none.`);
  const { entry } = machineEntry("forge", { projectDir: null });
  return { choice: forgeChoice(), provider: entry?.provider ?? null };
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

if (launchedDirectly()) {
  try {
    console.log(JSON.stringify(main(process.argv.slice(2))));
  } catch (e) {
    console.error(e?.message ?? String(e));
    process.exit(1);
  }
}
