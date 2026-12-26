// _no-real-vault.mjs - Loaded into every Node process of a recette by run-all.mjs (NODE_OPTIONS
// --import): the vaults' own tools (`bw` for the default vault, `op` for the 1Password module) never
// run during a recette. A launch is refused, without reaching anything, and written down; run-all.mjs
// then fails the suite that did it, naming it. `op` joined `bw` in R7 (revue finale 7.13): the
// 1Password module finds its tool by absolute paths, and this guard knew `bw` alone.
//
// Why: a recette never opens the vault (the promise of SECURITY.md and of the Enterprise READMEs). Two
// recettes did, unseen, until 04/10/2026: they ran a script with the machine's own home folder, and
// that script read a key in the vault with the session of the day. It showed when the vault's tool
// started keeping its sign-in in one folder on Windows (scripts/vault/bw-home.mjs): the first run of
// the recettes took over the machine's sign-in. A recette that needs the vault plays a fake one.
import childProcess from "node:child_process";
import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const LOG = process.env.HV_RECETTE_VAULT_LOG;
// Nor does a recette take over a command line's sign-in (scripts/forge/tool-path.mjs, lot 8, 6f):
// the folder of the harness and the copy made there are the machine's business, not a recette's.
process.env.HYPERVIBE_TOOL_HOMES ??= "off";
// Nor does it read the modules of the person's own (scripts/stack/modules.mjs): a recette answers the
// same on every machine. The one that is about them turns them on, in a folder of its own.
process.env.HYPERVIBE_OWN_MODULES ??= "off";
const isBw = (command) => /(^|[\\/])(?:bw|op)(\.exe)?$/i.test(String(command ?? "").trim());
/** Where the launch came from: the first frame of the call stack outside this guard and Node. */
const caller = () =>
  (new Error().stack ?? "")
    .split("\n")
    .slice(1)
    .map((line) => line.trim())
    .find((line) => line.startsWith("at ") && !line.includes("_no-real-vault.mjs") && !line.includes("node:")) ?? "unknown";
const refused = (command, args) => {
  if (LOG) {
    try {
      appendFileSync(LOG, `${JSON.stringify({ script: caller(), verb: (args ?? []).slice(0, 2) })}\n`);
    } catch {
      // The suite fails all the same: the refused launch answers as a failure.
    }
  }
  return { status: 1, signal: null, pid: 0, output: [null, "", ""], stdout: "", stderr: "refused: a recette never runs the vault's tool" };
};

const { spawnSync, execFileSync } = childProcess;
childProcess.spawnSync = function (command, args, options) {
  return isBw(command) ? refused(command, Array.isArray(args) ? args : []) : spawnSync.apply(this, arguments);
};
childProcess.execFileSync = function (command, args) {
  if (isBw(command)) {
    refused(command, Array.isArray(args) ? args : []);
    throw Object.assign(new Error("refused: a recette never runs the vault's tool"), { status: 1 });
  }
  return execFileSync.apply(this, arguments);
};
syncBuiltinESMExports();
