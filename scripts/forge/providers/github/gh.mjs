// gh.mjs - GitHub's command line (gh), run from this machine for the forge's module (index.mjs), its
// only caller: asynchronously, a value only ever on its standard input, the key it acts with (if
// any) only in its environment, never in an argument (rules 2 and 3 of scripts/forge/contract.mjs).
//
// Recettes only: HYPERVIBE_GH_BIN, a stand-in for the command line (a .mjs run by node).

import { spawn } from "node:child_process";
import { toolEnv } from "../../tool-path.mjs";
import { requirements } from "./sheet.mjs";

const GH_STANDIN = () => ((process.env.HYPERVIBE_GH_BIN ?? "").endsWith(".mjs") ? process.env.HYPERVIBE_GH_BIN : null);
/** The command line as the sheet declares it: where it lands goes in front of its PATH. */
const CLI = requirements().clis[0];

/** The forge's command line, asynchronously, a value only ever on its standard input. `token`:
 *  the key it acts with, handed in its environment (GH_TOKEN), never in an argument; without one,
 *  the session of this machine. */
export function gh(args, { input = null, token = null } = {}) {
  return new Promise((resolve) => {
    const standIn = GH_STANDIN();
    const child = spawn(standIn ? process.execPath : "gh", standIn ? [standIn, ...args] : args, {
      stdio: [input !== null ? "pipe" : "ignore", "pipe", "pipe"],
      env: toolEnv(token ? { ...process.env, GH_TOKEN: token } : process.env, CLI),
      shell: false,
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.on("error", (err) => resolve({ code: -1, stdout, stderr: err.message }));
    if (input !== null) {
      child.stdin.write(input);
      child.stdin.end();
    }
  });
}
