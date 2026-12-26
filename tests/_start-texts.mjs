// _start-texts.mjs - The text of /start-hypervibe-code, as Claude reads it.
//
// Since 19/11/2026 the person's /start-hypervibe-code is an orchestrator: it keeps what is the same on every
// machine, and what it does for a capability (the keys the modules share, the tools, the clock,
// the forge without a command line, the host's application, the database's key, the email
// service) lives in that capability's own sheet, which the skill sends Claude to. A recette that
// holds a promise of /start-hypervibe-code reads the skill AND those sheets: the promise is kept wherever the
// sentence now lives. A harness whose /start-hypervibe-code still carries everything has no such sheet, and the
// same call reads its skill alone.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The sheets /start-hypervibe-code sends Claude to, from the harness's root. */
export const START_SHEETS = Object.freeze([
  "scripts/stack/START.md",
  "scripts/clock/START.md",
  "scripts/forge/START.md",
  "scripts/host/START.md",
  "scripts/db/START.md",
  "scripts/email/START.md",
]);

/** The folder of the skill that sets a machine up, in the harness that runs: it bears the plugin's
 *  name where the harness gave it one (`start-` then the name its plugin.json says), and is `start`
 *  otherwise. Read in the harness, never written here: the three harnesses carry this same file. */
export function startSkillDir(root) {
  let plugin = "";
  try {
    plugin = String(JSON.parse(readFileSync(join(root, ".claude-plugin", "plugin.json"), "utf8")).name ?? "");
  } catch {
    plugin = "";
  }
  const named = join(root, "skills", `start-${plugin}`);
  return plugin && existsSync(join(named, "SKILL.md")) ? named : join(root, "skills", "start");
}

/** The skill, then each sheet this harness ships. Empty when the harness has no /start-hypervibe-code. */
export function startText(root) {
  const skill = join(startSkillDir(root), "SKILL.md");
  if (!existsSync(skill)) return "";
  return [skill, ...START_SHEETS.map((rel) => join(root, rel)).filter((f) => existsSync(f))].map((f) => readFileSync(f, "utf8")).join("\n");
}
