#!/usr/bin/env node
// update-global-claude-md.mjs - Keep the Hypervibe rule block in ~/.claude/CLAUDE.md
// in step with the plugin.
//
// The block lives between:
//   <!-- hypervibe:rules -->
//   ...
//   <!-- /hypervibe:rules -->
//
// What it does now (and did not before): a rule the user has NOT edited is
// updated, or removed, when the plugin says so. A rule the user HAS edited is
// theirs and is kept byte for byte. The mechanism is a fingerprint of the
// delivered text carried by each marker; see scripts/rules/managed-block.mjs.
//
// Before that, this script was additive only and ran at /start-hypervibe-code alone: a rule
// shipped with a mistake stayed wrong on every machine forever, and even new
// rules never reached anyone who had already run /start-hypervibe-code. It is now also called
// by /update-hypervibe-code.
//
// Usage:
//   node scripts/update-global-claude-md.mjs [--with-gitleaks]
//                                            [--dry-run] [--home <dir>]
//
//   --with-gitleaks  assert the global gitleaks hook is installed. When the
//                    flag is absent the script detects it, so /start-hypervibe-code and
//                    /update-hypervibe-code reach the same result.
//   --dry-run        report what would change, write nothing
//   --reset <ids>    put these kept rules back to the plugin's wording (comma-separated ids)
//   --home <dir>     use <dir>/.claude/CLAUDE.md instead of the real home (tests)
//
// stdout: one JSON line
//   {"result":"created|upgraded|changed|no-change","added":[…],"updated":[…],
//    "retired":[…],"keptEdited":[…],"unknown":[…],"bytes":N,"file":"…"}

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { buildRuleSets, CATALOG } from "./rules/rules.mjs";
import { databaseRules } from "./db/project-rules.mjs";
import { vaultRules } from "./vault/vault-rules.mjs";
import { GLOBAL_BLOCK } from "./rules/blocks.mjs";
import { syncManagedBlock } from "./rules/managed-block.mjs";

const argv = process.argv.slice(2);
const args = new Set(argv);
const homeIdx = argv.indexOf("--home");
const home = homeIdx >= 0 ? argv[homeIdx + 1] : homedir();
// A rule kept as the person's that names an old copy of the plugin (the answer's `stalePaths`) is put
// back to the plugin's wording only when named here, on the person's yes.
const resetIdx = argv.indexOf("--reset");
const reset = resetIdx >= 0 ? String(argv[resetIdx + 1] ?? "").split(",").map((s) => s.trim()).filter(Boolean) : [];

/** The gitleaks rule describes a hook that either exists on this machine or
 *  does not. Detecting it (instead of trusting a flag the caller may forget)
 *  keeps every caller consistent. */
function gitleaksInstalled() {
  try {
    const hook = join(home, ".git-hooks", "pre-commit");
    if (!existsSync(hook)) return false;
    const configured = execFileSync("git", ["config", "--global", "core.hooksPath"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (!configured) return false;
    return configured.replace(/\\/g, "/").includes(".git-hooks");
  } catch {
    return false;
  }
}

// What the database module brings (its rules are project-scoped: here they are only known so that a
// copy left in the global block by an earlier version is recognised and moved out). The machine's
// module, never that of the project the command runs in (R7, revue finale 7.16).
const moduleRules = [...(await databaseRules(null)), ...(await vaultRules({ home }))];

const flags = new Set();
if (args.has("--with-gitleaks") || gitleaksInstalled()) flags.add("--with-gitleaks");

const file = join(home, ".claude", "CLAUDE.md");
const report = syncManagedBlock({
  file,
  ...GLOBAL_BLOCK,
  ...buildRuleSets("global", flags, moduleRules),
  dryRun: args.has("--dry-run"),
  reset,
});

// Une regle qui quitte le bloc global le quitte pour deux raisons opposees, et
// les confondre coute cher a l'utilisateur : soit elle n'est plus vraie et il
// n'a rien a faire, soit elle est descendue dans le bloc PROJET et elle ne
// s'applique alors PLUS NULLE PART tant qu'il n'a pas ecrit ce bloc dans ses
// projets existants. Remonte le 21/08/2026 par un utilisateur qui a vu sept
// regles disparaitre de son global sans savoir qu'il devait aller les chercher
// ailleurs. Le catalogue sait deja les distinguer : la liste est donc separee
// ici, pour que l'appelant puisse le dire au lieu de le deviner.
const parScope = new Map([...CATALOG, ...moduleRules].map((r) => [r.id, r]));
const deplacees = (report.retired ?? []).filter(
  (id) => parScope.get(id) && !parScope.get(id).retired && parScope.get(id).scope === "project",
);
const abandonnees = (report.retired ?? []).filter((id) => !deplacees.includes(id));

console.log(
  JSON.stringify({
    ...report,
    // `retired` reste la liste complete : un appelant ecrit avant cette
    // separation continue de fonctionner a l'identique.
    movedToProject: deplacees,
    droppedForGood: abandonnees,
    file,
  }),
);
