#!/usr/bin/env node
// after-update.mjs - What goes with a new version of the plugin and needs nobody's agreement, run
// by scripts/auto-update.mjs once a version has installed itself, from the files of that version:
//   - the plugin's own block of rules in ~/.claude/CLAUDE.md (a rule the person edited is kept);
//   - the machine-wide git hooks that hand over to each repository's own.
// Both are the scripts /update-hypervibe-code runs at its Steps 3b and 3c, idempotent.
//
// The rest of that skill needs the person (the shared clock is redeployed on their account, their
// projects are repaired with their yes): `follow: true` has it offered to them, once.
//
// It stands in the person's home, never in a project: nothing here touches a repository.
//
// Output: { ok, rules, hooks, follow }. Always exit code 0: a step that did not go through is
// for the skill to look at, the version is installed all the same.

import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPTS = fileURLToPath(new URL("..", import.meta.url));
const ran = (script) => spawnSync(process.execPath, [join(SCRIPTS, script)], { cwd: homedir(), stdio: "ignore", timeout: 60_000, windowsHide: true }).status === 0;

const rules = ran("update-global-claude-md.mjs");
const hooks = ran("ensure-hooks-chain.mjs");
process.stdout.write(`${JSON.stringify({ ok: rules && hooks, rules, hooks, follow: true })}\n`);
