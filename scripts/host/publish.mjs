#!/usr/bin/env node
// publish.mjs - Put online what just changed in the project, the way THIS project goes online.
//
// A skill that changed the site (a route, a page, a variable the site reads at build) used to
// write "push, then wait": true where a push deploys (the host linked to the repository, or the
// repository's own automation), false where the site is built AT its host by a task started from
// this machine (a host module that declares `selfBuild`, in a person's harness): there a push
// publishes nothing. This script is the one place that knows which it is, so that no skill has
// to (decision of 20/11/2026).
//
//   node publish.mjs --check [--project-dir <d>]
//       Read only, no key needed, nothing asked of the person: how the project goes online.
//       { how: "repository" }  a push deploys it: the skill goes on as it is written
//       { how: "host", do, estimate, cost }  the host builds it from this machine: `do` says, in
//                                            one passage, what the skill does instead of its push
//   node publish.mjs [--project-dir <d>] [--environment production|preview] [--timeout <seconds>]
//       how "host": deploys the commit at HEAD (never the working tree), follows THAT deployment
//       to the site that serves it, and answers once. A publication when it goes to production:
//       the guardrail asks the person first, as for a push. how "repository": does nothing and
//       says so (exit 0, published: false): the skill's own push is the publication there.
//   node publish.mjs --id <id> [--project-dir <d>] [--timeout <seconds>]
//       Keeps following a deployment this script started (after a timeout): never a second one.
//
// Output (stdout): ONE JSON object. Progress (the build's steps as they end): the error output.
//   { how, published, status: "ready" | "failed" | "canceled" | "timeout" | ..., id, sha, environment, url,
//     first, warning?, steps?, attempts?, resized?, siteSize?, siteResized?, reason?, step?,
//     output?, next?, waitedSeconds, signInAddress?, signIn? }
//   siteResized ({from, to, note}): the site's container was at a size nobody chose and this
//   deployment brought it to the harness's, once. To be told to the person, in their words.
//
// A project that has a sign-in, published to production (20/11/2026). Before the deployment, the
// site is given its address where its host does not tell the sign-in by itself
// (scripts/_auth-url.mjs: `signInAddress`, when something was written or could not be). After it,
// the sign-in is READ online (`signIn`: ok, or what it answered and the gesture that follows): the
// first real /bootstrap on a host that runs a container ended "ready" with every route of the
// sign-in answering 500, and nothing read it. The publication's own answer does not change: the
// site is online either way, and whoever called reads `signIn` before saying anyone can sign in.
// A preview of such a project (21/11/2026): its deployment gives it its own address (the host's
// module, `signInAddress` in its answer when it was just given), and its sign-in is read the same
// way, at the preview's address.
// Exit codes: 0 = online (or nothing to do: --check, how "repository"), 1 = failed, or canceled (a later deployment took its place),
//             2 = timeout (follow it again with --id), 3 = not configured.

import { resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { runCli } from "./host.mjs";
import { publishedBy, waitDeploy } from "./wait-deploy.mjs";

const SELF = fileURLToPath(import.meta.url).split("\\").join("/");

/** The sign-in's own script, in a harness that installs one (an administrator's ships none): what a
 *  publication to production does for a project that has a sign-in. */
async function signInScript() {
  try {
    return await import("../_auth-url.mjs");
  } catch {
    return null;
  }
}

/** What a skill does where the host builds the site itself: ONE passage, the same for every skill. */
function passage(dir, selfBuild, folder = false) {
  const minutes = selfBuild?.estimate?.minutes;
  const lasts = Array.isArray(minutes) ? `about ${minutes[0]} to ${minutes[1]} minutes` : "a few minutes";
  return [
    folder
      ? "This project has no repository: its FOLDER is sent to its host from this machine, and a push publishes nothing here."
      : "This site is built AT its host, from this machine: a push publishes nothing here, and nothing is deployed by a commit alone.",
    folder
      ? "1. Commit what changed, by name, as usual (the folder as it is on disk is what goes online, so commit first: what is online is then what the history says)."
      : "1. Commit what changed, by name (what is not committed does not go online; a push is not needed, and is only the code's backup where the project has a repository).",
    `2. Tell the person it takes ${lasts} and that this computer has to stay on and awake until then (the site is built at its host, but this machine waits for it and hands the site its new version at the end; one that went to sleep meanwhile: the same command with --id <the id it gave> picks that deployment up), then put it online: node "${SELF}" --project-dir "${dir}" (a publication: the guardrail asks the person, as it does for a push; a standing agreement stated in chat counts). Add --environment preview for a preview of the current branch (not asked). The command waits inside itself for the whole deployment: run it in the background (run_in_background) and read its answer when it ends, never with a short timeout and never in a hand-rolled polling loop; the build's steps come on its error output as they end.`,
    "3. Read its ONE answer. status \"ready\": online at `url`, this commit is the one served. When it carries `signIn` with ok false, nobody can sign in on the site online, whatever the password: do what its `next` says before telling the person the sign-in works (`signInAddress` says whether the site was just given its address, which a deployment made before does not read). \"failed\": relay `reason`, the `step`, the end of `output` and `next` (the version online before still serves); fix, commit, run it again. \"timeout\": run it again with --id <the id it gave> to keep following, never a second deployment. \"canceled\": a later deployment of the same site took this one's place, and the site was not touched: nothing is to repair, never deploy again for it; say so, and follow the later one if it is not online yet (`next` names it).",
    "4. Skip the push and the wait-deploy written in the skill for this step: they are for a project a push deploys.",
  ].join("\n");
}

const VALUED = ["--project-dir", "--environment", "--target", "--timeout", "--id"];

/** Why this command line is not understood, or null. Without any flag the script puts the site
 *  online: a word it does not know (`--help`, a typing mistake) or a flag whose value is missing
 *  (`--id` alone) must never be read as that (24/12/2026: `--help` had published). */
function misread(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--check") continue;
    if (!VALUED.includes(argv[i])) return `"${argv[i]}" is not an option of this command.`;
    if (!argv[i + 1] || argv[i + 1].startsWith("--")) return `${argv[i]} takes a value.`;
    i += 1;
  }
  return null;
}

/** @param {string[]} argv  @param {object} [inject] recettes only (openHost's, and `forgeModule`) */
export async function publish(argv, inject = {}) {
  const wrong = misread(argv);
  if (wrong) {
    const usage = "publish.mjs --check | [--environment production|preview] [--timeout <seconds>] | --id <id>, each with [--project-dir <folder>]";
    return argv.some((a) => a === "--help" || a === "-h") ? { code: 0, out: { published: false, usage } } : { code: 1, out: { status: "error", published: false, reason: `${wrong} Nothing was put online.`, usage } };
  }
  const value = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : null;
  };
  const dir = resolvePath(value("--project-dir") ?? process.cwd());
  const environment = value("--environment") ?? value("--target") ?? "production";
  const timeoutSeconds = Number(value("--timeout") ?? 900);
  const check = argv.includes("--check");
  const id = value("--id");
  if (!["production", "preview"].includes(environment)) return { code: 1, out: { status: "error", reason: `--environment is production or preview, not "${environment}".` } };
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) return { code: 1, out: { status: "error", reason: "--timeout is a number of seconds." } };

  const by = await publishedBy({ projectDir: dir, target: environment, inject });
  if (by.how === "unknown") return { code: 3, out: { how: "unknown", status: "not-configured", reason: by.reason } };
  if (by.how !== "host") {
    const out = { how: "repository", ...(by.host ? { host: by.host } : {}), ...(by.why ? { why: by.why } : {}) };
    if (check) return { code: 0, out };
    return { code: 0, out: { ...out, published: false, do: "Nothing was done: this project is put online by its pushes. Go on as the skill is written (push with the person's yes, then wait for THAT commit with wait-deploy.mjs)." } };
  }
  if (check) return { code: 0, out: { how: "host", host: by.host, ...(by.folder ? { folder: true, why: by.why } : {}), estimate: by.selfBuild?.estimate ?? null, cost: by.selfBuild?.cost ?? null, do: passage(dir, by.selfBuild, by.folder === true) } };

  // A project that has a sign-in: going to production, its address first (see the header); a
  // preview receives its own from its deployment, and is read online the same way afterwards.
  const signIn = await (inject.signInScript ?? signInScript)();
  const withSignIn = Boolean(signIn?.hasSignIn(dir));
  const facade = (args, stdin) => runCli(args, stdin === undefined ? inject : { ...inject, stdin });
  const declaration = withSignIn && inject.module?.meta ? { needs: signIn.signInAddressOf(inject.module.meta), host: inject.module.meta.displayName ?? null } : null;
  const asked = { projectDir: dir, run: facade, ...(declaration ? { declaration } : {}) };
  let given = withSignIn && !id && environment === "production" ? await signIn.ensureAuthUrl(asked) : null;

  let started = null;
  if (!id) {
    const d = await runCli(["deploy", "--environment", environment, "--project-dir", dir, ...(by.folder ? ["--folder", dir] : [])], inject);
    if (d.code !== 0) return { code: d.code === 3 ? 3 : 1, out: { how: "host", published: false, status: d.code === 3 ? "not-configured" : "failed", step: "start", reason: d.out?.error ?? "the deployment could not be started", ...(d.out?.procedure ? { procedure: d.out.procedure } : {}), next: "nothing was deployed: read the reason, then run this again" } };
    started = d.out;
  }
  const w = await waitDeploy({ projectDir: dir, target: environment, id: id ?? started.id, timeoutSeconds, inject });
  const dep = w.out.deployment ?? null;
  let online = null;
  if (withSignIn && w.out.status === "ready" && environment === "production") {
    // A first publication had no address to give before it: it has one now, for the next one.
    if (given?.status === "no-address") given = await signIn.ensureAuthUrl(asked);
    online = await signIn.checkSignIn({ ...asked, ...(inject.signInCheck ?? {}) });
  } else if (withSignIn && w.out.status === "ready" && dep?.url) {
    // A preview: read at its own address, the one its deployment gave it (dep.signInAddress).
    online = await signIn.checkSignIn({ ...asked, url: dep.url, environment: "preview", ...(inject.signInCheck ?? {}) });
  }
  const told = given && !["not-needed", "present", "no-sign-in"].includes(given.status) ? given : dep?.signInAddress ? { status: "written", ...dep.signInAddress, activeAfter: "this-deployment" } : null;
  return {
    code: w.code,
    out: {
      how: "host",
      published: w.out.status === "ready",
      status: w.out.status,
      id: id ?? started.id,
      sha: started?.sha ?? dep?.commitSha ?? null,
      environment,
      url: dep?.url ?? null,
      ...(started ? { first: started.first === true, ...(started.warning ? { warning: started.warning } : {}) } : {}),
      ...(w.out.steps ? { steps: w.out.steps } : {}),
      ...(w.out.attempts ? { attempts: w.out.attempts } : {}),
      ...(w.out.resized ? { resized: w.out.resized } : {}),
      ...(w.out.siteSize ? { siteSize: w.out.siteSize } : {}),
      ...(w.out.siteResized ? { siteResized: w.out.siteResized } : {}),
      ...(w.out.reason ? { reason: w.out.reason } : {}),
      ...(w.out.step ? { step: w.out.step } : {}),
      ...(w.out.output ? { output: w.out.output } : {}),
      ...(w.out.next ? { next: w.out.status === "timeout" ? `run this again with --id ${id ?? started.id} to keep following it: never a second deployment` : w.out.next } : w.out.status === "timeout" ? { next: `run this again with --id ${id ?? started.id} to keep following it: never a second deployment` } : {}),
      waitedSeconds: w.out.waitedSeconds,
      ...(told ? { signInAddress: told } : {}),
      ...(online ? { signIn: online } : {}),
    },
  };
}

async function main() {
  let result;
  try {
    result = await publish(process.argv.slice(2));
  } catch (e) {
    result = { code: 1, out: { status: "error", reason: e?.message ?? String(e) } };
  }
  process.stdout.write(`${JSON.stringify(result.out, null, 2)}\n`);
  // exitCode, never exit(): on Windows, exiting within milliseconds of an HTTPS answer trips a
  // libuv assertion, and the process reports 127 instead of its real code.
  process.exitCode = result.code;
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
