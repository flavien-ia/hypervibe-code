// glab.mjs - GitLab's command line (glab), run from this machine for the forge's module (index.mjs),
// its only caller: asynchronously, a value only ever on its standard input, the key it acts with (if
// any) only in its environment, never in an argument (rules 2 and 3 of scripts/forge/contract.mjs).
//
// Recettes only: HYPERVIBE_GLAB_BIN, a stand-in for the command line (a .mjs run by node).

import { spawn } from "node:child_process";
import { toolEnv } from "../../tool-path.mjs";
import { requirements } from "./sheet.mjs";

const GLAB_STANDIN = () => ((process.env.HYPERVIBE_GLAB_BIN ?? "").endsWith(".mjs") ? process.env.HYPERVIBE_GLAB_BIN : null);
/** The command line as the sheet declares it: where it lands goes in front of its PATH. */
const CLI = requirements().clis[0];

/** What glab would add by itself to the harness's calls: its daily look for a newer version, and
 *  its notices of its own skills' updates (words on its error output, and a call of its own). */
const QUIET = Object.freeze({ GLAB_CHECK_UPDATE: "false", GLAB_NOTIFY_SKILL_UPDATES: "false" });

/** The forge's command line, asynchronously, a value only ever on its standard input. `token`: the
 *  key it acts with, handed in its environment (GITLAB_TOKEN, which glab reads before any other way
 *  of signing in), never in an argument; without one, the session of this machine. What it prints
 *  is kept as bytes until it ends (`bytes`: a file it hands, as it is), then read as text: a
 *  character cut between two chunks is never broken. */
export function glab(args, { input = null, token = null } = {}) {
  return new Promise((resolve) => {
    const standIn = GLAB_STANDIN();
    const child = spawn(standIn ? process.execPath : "glab", standIn ? [standIn, ...args] : args, {
      stdio: [input !== null ? "pipe" : "ignore", "pipe", "pipe"],
      env: toolEnv({ ...process.env, ...QUIET, ...(token ? { GITLAB_TOKEN: token } : {}) }, CLI, { home: !standIn }),
      shell: false,
      windowsHide: true,
    });
    const out = [];
    const err = [];
    child.stdout.on("data", (d) => out.push(d));
    child.stderr.on("data", (d) => err.push(d));
    const ended = (code, extra = "") => {
      const bytes = Buffer.concat(out);
      resolve({ code, stdout: bytes.toString("utf8"), bytes, stderr: `${Buffer.concat(err).toString("utf8")}${extra}` });
    };
    child.on("close", (code) => ended(code));
    child.on("error", (e) => ended(-1, e.message));
    if (input !== null) {
      child.stdin.write(input);
      child.stdin.end();
    }
  });
}
