#!/usr/bin/env node
// wait-deploy.mjs - Wait for THIS deployment of the project's site to settle, then report,
// whichever host runs the site (host.mjs).
//
// Replaces the hand-rolled polling loops (`for i in $(seq 1 20); do ... ls; sleep 10; done`)
// that die on the 2-minute Bash timeout, and the `sleep N &&` chains the harness blocks: all
// the waiting happens INSIDE this process, so the caller runs a single command
// (run_in_background for a long build).
//
//   node wait-deploy.mjs                                  # the deployment of HEAD, production
//   node wait-deploy.mjs --project-dir C:/DEV/app --timeout 600
//   node wait-deploy.mjs --sha $(git rev-parse HEAD)      # THIS commit (the default)
//   node wait-deploy.mjs --id <deployment>                # THIS deployment (a rebuild of a commit)
//   node wait-deploy.mjs --target preview
//
// Rule 7 of the host contract: the deployment waited for is THIS one, never "the latest one",
// which may be an older commit's, still ready while the new one fails. Without --sha nor --id,
// it is the deployment of the commit checked out in the project (HEAD). A commit that no remote
// branch holds will never be built: that is said at once, rather than after the whole timeout.
//
// Output (stdout): ONE JSON object
//   { status: "ready" | "failed" | "canceled" | "timeout" | "not-found" | "not-configured" | "error",
//     host, waitedSeconds, deployment: { state, uid, url, target, commitSha, inspectorUrl }, reason?,
//     signIn? }
// signIn (20/11/2026): for a project that has a sign-in, once production is ready, the sign-in is
// READ online (scripts/_auth-url.mjs, checkSignIn): { ok: true }, or what it answered and the
// gesture that follows. A site online whose sign-in refuses its configuration was said "ready"
// and nothing read it (first real /bootstrap on a host that runs a container). The exit code is
// the deployment's, as before: whoever called reads `signIn` before saying anyone can sign in.
// A preview too (21/11/2026), at its own address, where the host's module says the project gives
// the site its address (signInAddress "project"): its deployment gives each preview its own. A
// platform that knows its previews' addresses by itself (and may close them to strangers) is
// never read for a preview.
// Not on a machine that reaches the host through the project's repository (the read of the
// site's address is a run of its automations there).
// Exit codes: 0 = ready, 1 = failed, canceled, not found or error, 2 = timeout, 3 = not configured.
// --interval and --force-cli are accepted from older callers and change nothing: the host's
// module paces its own reads, and refreshes by itself a sign-in the host's tool holds.
//
// On a machine that holds no key of the host (an organisation's collaborator: credentials.mjs,
// REACHES_HOST "forge"), the deployment of the commit is the run of the repository's deploy
// workflow (preview workflow for --target preview) for that commit, followed through the forge,
// its address read in the run's annotations. --id has no meaning there.
//
// The same holds on the owner's machine when the site is deployed by its repository's
// automation only (setup-ci, an organisation's project: the deploy workflow calls the host's
// script): the deployment of a commit is that run. Followed at the host alone, a run that failed
// before reaching the host was only said at the timeout (group 7, 28/09/2026: 600 s of waiting
// for a run that had failed after 40). Without the forge's tool, the host is followed as before.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve as resolvePath } from "node:path";
import { EXIT } from "../stack/contract.mjs";
import { CI_SCRIPT } from "./contract.mjs";
import * as credentials from "./credentials.mjs";
import { appOf, openHost, reachesHostFor } from "./host.mjs";

const CODE = { ready: 0, failed: 1, canceled: 1, "not-found": 1, error: 1, timeout: 2, "not-configured": 3 };
const STATE_WORD = { ready: "READY", failed: "ERROR", canceled: "CANCELED" };

function git(dir, args) {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", windowsHide: true, timeout: 30000 });
  return r.status === 0 ? String(r.stdout).trim() : null;
}

/** Said at once rather than after the timeout: a commit of this repository that no remote
 *  branch holds, in a repository that has a remote, is never built by the host. */
function unpushed(dir, sha) {
  if (git(dir, ["cat-file", "-e", `${sha}^{commit}`]) === null) return false;
  if (!git(dir, ["remote"])) return false;
  const holders = git(dir, ["branch", "-r", "--contains", sha]);
  return holders !== null && holders === "";
}

/** The site is deployed by its repository's automation: the checkout carries the forge's deploy
 *  automation for this target, where its module says it lives, and that automation calls the
 *  host's script (CI_SCRIPT). */
function deploysThroughCi(dir, target, forge) {
  const layout = forge.module.meta.ciLayout ?? {};
  const name = layout.files?.[target];
  const folder = layout.workflows;
  if (!name || !folder) return false;
  const file = join(dir, folder, name);
  try {
    return existsSync(file) && readFileSync(file, "utf8").includes(CI_SCRIPT);
  } catch {
    return false;
  }
}

/** The forge, its module opened with this harness's identity (on the administrator's machine, the
 *  organisation's key: never the machine's own sign-in). `inject.forgeModule`: recettes only, a
 *  forge kept in memory. */
/** Whether the project has a repository somewhere a push reaches: one recorded in its manifest,
 *  or a remote in its git. Read without any key. */
function hasRepository(dir) {
  try {
    const m = JSON.parse(readFileSync(join(dir, ".hypervibe", "resources.json"), "utf8"));
    if ((m?.resources ?? []).some((r) => r?.kind === "repository")) return true;
  } catch {
    // no manifest: the git is asked
  }
  return Boolean(git(dir, ["remote"]));
}

async function theForge(dir, inject) {
  const { openForge } = await import("../forge/forge.mjs");
  return openForge({ projectDir: dir, ...(inject.forgeModule ? { module: inject.forgeModule, credential: () => null } : {}) });
}

/** The forge's answer about THIS deployment, in this script's words: a run that succeeded is a
 *  ready deployment; the site's address is what the run printed for its reader (its notes), the
 *  run's own page the place to look. */
function fromRun(d, target, sha) {
  const state = d.state === "success" ? "ready" : d.state;
  const notes = d.notes ?? {};
  return {
    state,
    deployment: { state: STATE_WORD[state] ?? "UNKNOWN", uid: null, url: notes.Deployment ?? null, target, commitSha: sha, inspectorUrl: d.url ?? null, ...(notes["Site address"] ? { address: notes["Site address"] } : {}), ...(notes["Fixed address"] ? { fixedAddress: notes["Fixed address"] } : {}) },
  };
}

/**
 * How THIS project's site is put online, read without any key (scripts/host/publish.mjs asks):
 * "host" when its host builds the site itself, started from this machine (a module that declares
 * `selfBuild`, in a person's harness), and no automation of its repository deploys it: there a
 * push publishes nothing. "repository" everywhere else: a push deploys it (the host linked to
 * the repository, or the repository's own automation), and on a machine that holds no key of the
 * host. "unknown" when the project's host cannot even be named.
 * @param {{projectDir?: string, target?: string, inject?: object}} o
 * @returns {Promise<{how: "host"|"repository"|"unknown", host?: string, selfBuild?: object, why?: string, reason?: string}>}
 */
export async function publishedBy({ projectDir = process.cwd(), target = "production", inject = {} } = {}) {
  const dir = resolvePath(projectDir);
  if (reachesHostFor(dir) === "forge" && !inject.module) return { how: "repository", why: "this machine holds no key of the host: the project's repository deploys it" };
  let st;
  try {
    st = await openHost({ projectDir: dir, ...inject });
  } catch (e) {
    return { how: "unknown", reason: `${e?.message ?? e}${e?.procedure ? ` (procedure: ${e.procedure})` : ""}` };
  }
  if (st.selfBuilds !== true) {
    // A host a repository usually deploys, for a project WITHOUT a forge (born on a stack without
    // one, then moved to this host): a push publishes nothing, the folder is sent from this machine
    // (26/11/2026: "repository" was answered for such a site without a forge).
    if (!hasRepository(dir) && typeof st.module.deploy === "function") return { how: "host", host: st.displayName, folder: true, selfBuild: null, why: "this project has no repository: its folder is sent to the host from this machine" };
    return { how: "repository", host: st.displayName };
  }
  let forge = null;
  try {
    forge = await theForge(dir, inject);
  } catch {
    forge = null; // no forge on this project: nothing of a repository deploys it
  }
  if (forge && deploysThroughCi(dir, target, forge)) return { how: "repository", host: st.displayName, why: "the project's repository carries its deploy automation: its pushes deploy it" };
  return { how: "host", host: st.displayName, selfBuild: st.module.meta.selfBuild ?? null };
}

/** @param {{projectDir?: string, target?: string, sha?: string|null, id?: string|null,
 *           timeoutSeconds?: number, inject?: object}} o  `inject`: recettes only (openHost's,
 *           and `forgeModule`, a forge kept in memory) */
export async function waitDeploy({ projectDir = process.cwd(), target = "production", sha = null, id = null, timeoutSeconds = 300, inject = {} } = {}) {
  const dir = resolvePath(projectDir);
  const startedAt = Date.now();
  let host = null;
  const answer = (status, extra = {}) => ({
    code: CODE[status],
    out: { status, host, waitedSeconds: Math.round((Date.now() - startedAt) / 1000), ...extra },
  });

  if (!["production", "preview"].includes(target)) return answer("error", { reason: `--target is production or preview, not "${target}".` });
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds < 0) return answer("error", { reason: "--timeout <seconds>: a positive number." });

  if (!sha && !id) {
    sha = git(dir, ["rev-parse", "HEAD"]);
    if (!sha) {
      return answer("not-configured", { reason: `No commit to wait for: ${dir} is not a git repository with a commit. Give --sha <commit> or --id <deployment> (THIS deployment, never the latest one).` });
    }
  }
  // A host that builds the site itself, started from this machine (meta.selfBuild): what builds a
  // commit there is the harness's own command, never a push. A commit no remote holds is built all
  // the same, and a project without a forge has no remote at all.
  let builtHere = false;
  try {
    builtHere = (await openHost({ projectDir: dir, ...inject })).selfBuilds === true;
  } catch {
    builtHere = false; // said below, when the host is opened to wait at it
  }
  if (sha && !builtHere && unpushed(dir, sha)) {
    return answer("not-found", { reason: `Commit ${sha.slice(0, 8)} is on no remote branch: nothing will build it. Push it first, then wait for it.` });
  }

  // Through the forge: always on a machine that holds no key of the host, and on the owner's when
  // the site is deployed by its repository's automation only (see the header).
  const collaborator = reachesHostFor(dir) === "forge" && !inject.module;
  if (collaborator && !sha) return answer("not-configured", { reason: "Through the forge, a deployment is followed by its commit (--sha), never by an identifier." });
  let forge = null;
  if (collaborator || (sha && !id)) {
    try {
      forge = await theForge(dir, inject);
    } catch (e) {
      if (collaborator) return answer("not-configured", { reason: e?.message ?? String(e) });
    }
  }
  const byCi = !collaborator && forge ? deploysThroughCi(dir, target, forge) : false;
  // A project its repository's automation deploys keeps the answer it always had, at any host: a
  // commit on no remote branch will not be built by a push that never happened.
  if (byCi && builtHere && sha && unpushed(dir, sha)) {
    return answer("not-found", { reason: `Commit ${sha.slice(0, 8)} is on no remote branch: nothing will build it. Push it first, then wait for it.` });
  }
  if (collaborator || byCi) {
    const { projectRepository } = await import("../forge/forge.mjs");
    let repo = null;
    try {
      ({ repo } = projectRepository(forge));
    } catch (e) {
      if (collaborator) return answer("not-configured", { reason: e?.message ?? String(e) });
    }
    if (repo) {
      // A forge this machine cannot reach (its tool signed out, a key refused) is said by the
      // forge itself, before anything is followed: on the owner's machine the host is then
      // followed, as before; on a collaborator's, it is said.
      const reach = await forge.module.status().catch((e) => ({ signedIn: false, detail: e?.message ?? String(e) }));
      if (reach.signedIn === false) {
        if (collaborator) return answer("not-configured", { reason: reach.detail ?? reach.reason ?? "The forge cannot be reached from this machine." });
      } else {
        try {
          const d = await forge.module.waitDeployment(repo, { sha, environment: target, timeoutSeconds });
          const { state, deployment } = fromRun(d, target, sha);
          if (state === "timeout") return answer("timeout", { reason: `No settled deployment of commit ${sha.slice(0, 8)} after ${timeoutSeconds} s (${d.reason}).`, deployment });
          return answer(state in CODE ? state : "error", { deployment, ...(d.reason ? { reason: d.reason } : {}) });
        } catch (e) {
          // A read that failed is never a deployment that did not happen (rule 4): said.
          return answer("error", { reason: e?.message ?? String(e) });
        }
      }
    }
  }

  let st;
  let app;
  try {
    st = await openHost({ projectDir: dir, ...inject });
    host = st.displayName;
    ({ app } = await appOf(st));
  } catch (e) {
    const reason = `${e?.message ?? e}${e?.procedure ? ` (procedure: ${e.procedure})` : ""}`;
    if (e?.code === EXIT.NOT_FOUND) return answer("not-configured", { reason: `No site is recorded for this project nor linked in ${dir}.` });
    return answer([EXIT.NOT_CONFIGURED, EXIT.LOCKED, EXIT.EXPIRED].includes(e?.code) ? "not-configured" : "error", { reason });
  }

  try {
    // A deployment built at the host says its steps as they end, on the error output (the answer
  // stays ONE JSON object on the standard output).
    const d = await st.module.waitFor(app, { sha, id, environment: target, timeoutSeconds, onProgress: inject.onProgress ?? ((line) => process.stderr.write(`${line}\n`)) });
    const deployment = d.id
      ? { state: STATE_WORD[d.state] ?? "UNKNOWN", uid: d.id, url: d.url ?? null, target, commitSha: d.sha ?? null, inspectorUrl: d.logUrl ?? null, ...(d.signInAddress ? { signInAddress: d.signInAddress } : {}) }
      : null;
    if (d.state === "timeout") {
      const what = sha ? `commit ${sha.slice(0, 8)}` : `deployment ${id}`;
      return answer("timeout", { reason: `No settled deployment of ${what} after ${timeoutSeconds} s (${d.reason}).`, deployment });
    }
    // What a host that builds the site itself says of a failure: why, at which step, the end of
    // what the failing command printed, and the gesture that follows.
    const why = d.state === "ready" ? {} : { ...(d.reason ? { reason: d.reason } : {}), ...(d.step ? { step: d.step } : {}), ...(d.output ? { output: d.output } : {}), ...(d.next ? { next: d.next } : {}) };
    return answer(d.state in CODE ? d.state : "error", { deployment, ...(d.steps ? { steps: d.steps } : {}), ...(d.resized ? { resized: d.resized } : {}), ...(d.siteSize ? { siteSize: d.siteSize } : {}), ...(d.siteResized ? { siteResized: d.siteResized } : {}), ...(d.attempts ? { attempts: d.attempts } : {}), ...(d.state in CODE ? why : { reason: `unexpected state "${d.state}"` }) });
  } catch (e) {
    const reason = `${e?.message ?? e}${e?.procedure ? ` (procedure: ${e.procedure})` : ""}`;
    return answer([EXIT.NOT_CONFIGURED, EXIT.LOCKED, EXIT.EXPIRED].includes(e?.code) ? "not-configured" : "error", { reason });
  }
}

/** The sign-in's own script, in a harness that installs one (an administrator's ships none). */
async function signInScript() {
  try {
    return await import("../_auth-url.mjs");
  } catch {
    return null;
  }
}

/** What the command answers: the wait, then, for a project that has a sign-in and whose production
 *  is ready, the read of the sign-in online. @param {object} [inject] recettes only */
export async function answerOf(argv, inject = {}) {
  const arg = (name, fallback = null) => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
  };
  const projectDir = arg("--project-dir", process.cwd());
  const target = arg("--target", "production");
  const { code, out } = await (inject.waitDeploy ?? waitDeploy)({
    projectDir,
    target,
    sha: arg("--sha"),
    id: arg("--id"),
    timeoutSeconds: Number(arg("--timeout", "300")),
  });
  if (out?.status === "ready" && target === "production" && (inject.reaches ?? reachesHostFor(projectDir)) !== "forge") {
    const signIn = await (inject.signInScript ?? signInScript)();
    if (signIn?.hasSignIn(projectDir)) out.signIn = await signIn.checkSignIn({ projectDir, ...(inject.signInCheck ?? {}) });
  } else if (out?.status === "ready" && target === "preview" && out.deployment?.url && (inject.reaches ?? reachesHostFor(projectDir)) !== "forge") {
    // A preview, where the project gives it its own address (its host says "project": a platform
    // that does it itself, and that may close its previews to strangers, is never read here).
    const signIn = await (inject.signInScript ?? signInScript)();
    if (signIn?.hasSignIn(projectDir) && (inject.signInDeclaration ?? (await signIn.hostSignInAddress(projectDir))).needs === "project") {
      out.signIn = await signIn.checkSignIn({ projectDir, url: out.deployment.url, environment: "preview", ...(inject.signInCheck ?? {}) });
    }
  }
  return { code, out };
}

export async function main(argv = process.argv.slice(2)) {
  const { code, out } = await answerOf(argv);
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  // exitCode, never exit(): on Windows, exiting within milliseconds of an HTTPS answer trips a
  // libuv assertion, and the process reports 127 instead of its real code.
  process.exitCode = code;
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

const invoked = launchedDirectly();
if (invoked) await main();
