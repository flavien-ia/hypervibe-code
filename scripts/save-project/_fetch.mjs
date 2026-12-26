// _fetch.mjs - The branches others pushed to the project's repository since this clone last
// fetched, brought in before the backup's bundle (lot 7, defect 26: the bundle held this clone's
// refs only, and a branch a collaborator pushed in the meantime was missing from the backup).
//
// A fetch never touches the working tree nor a local branch: it updates the remote-tracking refs,
// which `git bundle create --all` carries. It never prompts (there is no terminal to answer), and a
// fetch that fails (no network, no access) leaves the bundle with what the clone holds: the answer
// says so, and the backup reports it.

import { spawnSync } from "node:child_process";

/** @param {string} projectDir
 *  @param {{git?: (args: string[]) => {status: number|null, stdout?: string, stderr?: string, error?: Error}}} [inject]
 *         recettes only: the git command, given its arguments
 *  @returns {{fetched: boolean|null, remote?: string, why?: string}}  null: the clone has no remote
 *           to fetch from (a project kept on this machine only) */
export function fetchBeforeBundle(projectDir, { git } = {}) {
  const run =
    git ??
    ((args) =>
      spawnSync("git", ["-C", projectDir, ...args], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 120_000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
      }));
  const origin = run(["remote", "get-url", "origin"]);
  if (origin.status !== 0 || !String(origin.stdout ?? "").trim()) return { fetched: null };
  // Never --prune: a backup keeps every branch the clone had, those deleted on the repository since
  // included (revue finale, 2.10). A fetch only adds or moves remote-tracking refs.
  const r = run(["fetch", "--quiet", "origin"]);
  if (r.status === 0) return { fetched: true, remote: "origin" };
  const why = String(r.stderr || r.stdout || r.error?.message || "the fetch failed").trim().split("\n")[0].slice(0, 200);
  return { fetched: false, remote: "origin", why };
}
