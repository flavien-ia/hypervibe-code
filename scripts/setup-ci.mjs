#!/usr/bin/env node
// setup-ci.mjs - The repository's automations deploy the site: the chain /add-collab puts in place
// the first time collaborators join a person's project (through its internal setup skill).
//
// Every push then deploys through the project's continuous integration, never by the host alone
// (rule 1 of scripts/host/contract.mjs): a working branch to its preview, main to production. The
// automations call the host's own script (CI_SCRIPT, shipped by the host module: pipeline()) with
// a key LIMITED TO THE SITE (rule 9): it deploys that site and nothing else of the account. The
// person's own key never enters the repository.
//
//   node setup-ci.mjs status [--project-dir <dir>]
//        What is in place, read without changing anything: the repository, the site, the
//        automations and the host's script in the folder (current, customised, older, absent),
//        the repository's secrets (names only) and what an earlier version left there; and, when
//        the site's key is filed and its host caps the life of its keys, the day it expires
//        (keyExpiresAt), so that a chain already in place still gets its reminder.
//   node setup-ci.mjs apply [--project-dir <dir>] [--key-file <.env.name>] [--rotate-key]
//                           [--replace-customised]
//        The chain, in an order that never leaves the repository without a working key: the
//        site's key first (made here, or the one typed by hand: --key-file), with the site's
//        identifiers; then the automations and the host's script written into the folder (to
//        commit and push), the runtime files merged (the host's own deployments off), the site
//        unlinked from its repository at the host (rule 1); what an earlier version left there
//        (its secrets, the person's own token among them) LAST.
//        Nothing changes when the key cannot be made here (a sign-in of the host's command line
//        never may, or the host's key lacks the right to make keys): the answer says
//        `key: "needed"`, with the procedure and the window to type it in (vault/launch.mjs
//        collect-env --file), and `rightsProcedure` when giving the key those rights is the other
//        way; `apply --key-file <that file>` then files it, and deletes the file once the forge
//        holds the key, read back (a refusal of the forge leaves it there, to file again).
//        The repository is the project's at its forge, designated by the forge's facade (its
//        manifest, else the one the folder pushes to: never guessed), and the automations
//        publish from its default branch, read there.
//        They act once they are ON that branch: from another one, where the chain is not in place
//        yet, nothing is changed and the answer says `branch` (24/12/2026: the site was unlinked at
//        once, and a push to production published nothing until the working branch was merged).
//        A workflow the person edited since the harness wrote it is kept, and named in
//        `customised`; --replace-customised replaces it, on their word only.
//
// One JSON object on stdout. Exit: 0 in place; 7 the key must be made by hand (the answer says
// how); 4 no repository, or no site recorded or linked; 2/3 the vault is closed (when the
// credential comes from it); 1 anything else. A value is never on a command line, never printed.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { EXIT, unsupported } from "./stack/contract.mjs";
import { CI_SCRIPT, CI_SECRETS } from "./host/contract.mjs";
import { appOf, manifestApp, openHost } from "./host/host.mjs";
import { applyNextConfig } from "./host/next-config.mjs";
import { pinPackageManager } from "./host/package-manager.mjs";
import { openForge, projectRepository, untouchedShipped } from "./forge/forge.mjs";

/** The file the window keeps a key made by hand in, in the project (git ignores it). */
const KEY_FILE = ".env.ci-key";

class Stop extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Stop(EXIT.ERROR, `Unexpected argument "${a}".`);
    const eq = a.indexOf("=");
    if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
    else if (a === "--rotate-key" || a === "--replace-customised") flags[a.slice(2)] = true;
    else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) flags[a.slice(2)] = argv[(i += 1)];
    else throw new Stop(EXIT.ERROR, `${a} takes a value.`);
  }
  return flags;
}

const normalise = (s) => String(s).split("\r\n").join("\n");
const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const jsonObject = (text) => {
  try {
    const v = JSON.parse(text);
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
};
const publicApp = (app) => ({ id: app.id, name: app.name ?? null, scope: app.scope ?? null });

// ── the files of the chain ───────────────────────────────────────────────────
/** Whether the host's script builds an image during the run: the project's runtime files, as the
 *  host gives them, hold a Dockerfile. The forge's automations then give it Docker. */
function buildsImage(st) {
  const region = manifestApp(st).app?.region ?? undefined;
  return st.module.runtime({ region, pipeline: true }).files.some((f) => String(f.path).split("/").pop() === "Dockerfile");
}

/** The automations and the scripts they call, where the forge keeps them, and the one file the
 *  forge reads where it reads only one (lot 7, 5f-3). The automations publish from the repository's
 *  default branch: without it (not read), their state cannot be told. */
function chainFiles(st, fg, branch) {
  const layout = fg.module.meta.ciLayout;
  // What the forge's automations import next to the host's script, and the automations
  // themselves: the forge's module's own (lot 7, 5e), never one forge's written here.
  for (const verb of ["ciFiles", "deployAutomations"]) {
    if (typeof fg.module[verb] !== "function") throw unsupported(fg.provider, verb, fg.module.meta.unsupported?.[verb] ?? null);
  }
  const scripts = [...st.module.pipeline().files, ...fg.module.ciFiles()].map((f) => ({ path: `${layout.scripts}/${f.path}`, content: f.content, kind: "script" }));
  const workflows = branch
    ? fg.module.deployAutomations({ branch, container: buildsImage(st) }).map((f) => ({ path: `${layout.workflows}/${f.path}`, content: f.content, kind: "workflow" }))
    : [layout.files.production, layout.files.preview].map((name) => ({ path: `${layout.workflows}/${name}`, content: null, kind: "workflow" }));
  const root = typeof fg.module.ciRoot === "function" ? fg.module.ciRoot() : null;
  const roots = root ? [{ path: root.path, content: root.content, kind: "root", keeps: root.keeps, procedure: root.procedure ?? null }] : [];
  return [...roots, ...workflows, ...scripts];
}

/** current (as shipped), customised (a workflow that calls the host's script and was edited, or a
 *  root file of the person's own that already includes the automations: kept), older (an untouched
 *  workflow or root file of an earlier version, one of the earlier chain, or a script that differs:
 *  replaced), review (a root file of the person's own that does not include them: never replaced
 *  without their word), absent. The harness's mark tells an untouched file from an edited one. */
function stateOf(projectDir, file) {
  const abs = join(projectDir, file.path);
  if (!existsSync(abs)) return "absent";
  if (file.content === null) return "unknown";
  const now = normalise(readFileSync(abs, "utf8"));
  if (now === normalise(file.content)) return "current";
  if (file.kind === "root") {
    if (untouchedShipped(now)) return "older";
    return file.keeps?.(now) ? "customised" : "review";
  }
  if (file.kind !== "workflow" || untouchedShipped(now)) return "older";
  return now.includes(CI_SCRIPT) ? "customised" : "older";
}

/** The leaves the pipeline asks of a runtime file (what differs from the same file without it). */
function pipelineLeaves(withPipe, without, prefix = []) {
  const out = [];
  for (const [k, v] of Object.entries(withPipe)) {
    const w = isObject(without) ? without[k] : undefined;
    if (isObject(v)) out.push(...pipelineLeaves(v, isObject(w) ? w : {}, [...prefix, k]));
    else if (JSON.stringify(v) !== JSON.stringify(w)) out.push({ path: [...prefix, k], value: v });
  }
  return out;
}
/** Adds what `from` has and `into` lacks; nothing of `into` changes. */
function fill(into, from) {
  for (const [k, v] of Object.entries(from)) {
    if (!(k in into)) into[k] = structuredClone(v);
    else if (isObject(into[k]) && isObject(v)) fill(into[k], v);
  }
  return into;
}
function setAt(obj, path, value) {
  let o = obj;
  for (const k of path.slice(0, -1)) {
    if (!isObject(o[k])) o[k] = {};
    o = o[k];
  }
  o[path[path.length - 1]] = value;
}

/** The runtime files of a project the CI deploys: written when absent; when present, what the
 *  pipeline asks is set (the host's own deployments off) and the rest only filled in, so that a
 *  region or a setting already there never changes. A file that is not JSON is left for review. */
function runtimeFiles(st, projectDir) {
  const region = manifestApp(st).app?.region ?? undefined;
  const plain = st.module.runtime({ region }).files;
  return st.module.runtime({ region, pipeline: true }).files.map((f) => {
    const abs = join(projectDir, f.path);
    if (!existsSync(abs)) return { path: f.path, content: f.content, state: "absent" };
    const current = readFileSync(abs, "utf8");
    const existing = jsonObject(current);
    const target = jsonObject(f.content);
    if (!existing || !target) return { path: f.path, content: null, state: normalise(current) === normalise(f.content) ? "current" : "review" };
    const merged = fill(structuredClone(existing), target);
    const without = jsonObject(plain.find((p) => p.path === f.path)?.content ?? "{}") ?? {};
    for (const leaf of pipelineLeaves(target, without)) setAt(merged, leaf.path, leaf.value);
    const same = JSON.stringify(merged) === JSON.stringify(existing);
    return { path: f.path, content: same ? null : `${JSON.stringify(merged, null, 2)}\n`, state: same ? "current" : "merged" };
  });
}

/** What the host asks of the project's Next.js configuration (runtime().nextConfig: the
 *  standalone output of an image), read (`write: false`) or written inside the config object. */
function nextConfigOf(st, projectDir, { write }) {
  const region = manifestApp(st).app?.region ?? undefined;
  return applyNextConfig(projectDir, st.module.runtime({ region, pipeline: true }).nextConfig, { write });
}

/** The pnpm the host's image installs the project with (runtime().pinPackageManager): recorded in
 *  package.json, this machine's, which made the lockfile. `none` for a host that does not ask. */
function packageManagerOf(st, projectDir, { write }) {
  const region = manifestApp(st).app?.region ?? undefined;
  if (!st.module.runtime({ region, pipeline: true }).pinPackageManager) return { state: "none" };
  return pinPackageManager(projectDir, { write });
}

// ── the project, its repository, its site ────────────────────────────────────
/** The project's forge, its repository (designated by the facade, never guessed), signed in, and
 *  its default branch read there. */
async function forgeOf(projectDir) {
  const fg = await openForge({ projectDir });
  let repo;
  try {
    ({ repo } = projectRepository(fg));
  } catch (e) {
    if (e?.code === EXIT.NOT_FOUND) throw new Stop(EXIT.NOT_FOUND, e.message);
    throw e;
  }
  const signed = await fg.module.status();
  if (!signed.signedIn) throw new Stop(EXIT.ERROR, `${fg.displayName}: this machine is not signed in (${signed.detail ?? signed.reason}).${signed.procedure ? ` How to sign in: ${signed.procedure}.` : ""}`);
  const { defaultBranch } = await fg.module.repository(repo);
  return { fg, repo, branch: defaultBranch };
}

/** The branch the folder is on, or null (no commit to be on, a detached one, no git). */
function currentBranch(projectDir) {
  try {
    return execFileSync("git", ["branch", "--show-current"], { cwd: projectDir, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}

async function context(projectDir) {
  const { fg, repo, branch } = await forgeOf(projectDir);
  const st = await openHost({ projectDir });
  let app;
  try {
    ({ app } = await appOf(st));
  } catch (e) {
    if (e?.code === EXIT.NOT_FOUND) throw new Stop(EXIT.NOT_FOUND, "No site is recorded for this project nor linked in its folder: /bootstrap creates it, then run this again.");
    throw e;
  }
  return { repo, fg, branch, st, app };
}

/** The key made by hand, typed in the window: KEY=value lines in a file of the project (git ignores
 *  it). An unusable file is deleted at once; a usable one stays until the forge holds the key, read
 *  back (the caller deletes it then): deleted first, a refusal of the forge lost a key the host
 *  shows only once (lot 7, defect 13). */
function readKeyFile(file) {
  if (!existsSync(file)) throw new Stop(EXIT.ERROR, `${file} does not exist: type the key in the window first (the answer of \`apply\` gives its command).`);
  const line = normalise(readFileSync(file, "utf8")).split("\n").find((l) => l.startsWith(`${CI_SECRETS.token}=`));
  const value = line ? line.slice(CI_SECRETS.token.length + 1).trim().replace(/^"(.*)"$/, "$1") : "";
  if (!value) {
    rmSync(file, { force: true });
    throw new Stop(EXIT.ERROR, `No ${CI_SECRETS.token} in ${file}, or an empty one: nothing was sent. Type the key again in the window.`);
  }
  return value;
}

// ── status ───────────────────────────────────────────────────────────────────
async function status(projectDir) {
  const fg = await openForge({ projectDir });
  let repo = null;
  try {
    ({ repo } = projectRepository(fg));
  } catch (e) {
    if (e?.code !== EXIT.NOT_FOUND) throw e;
  }
  const st = await openHost({ projectDir });
  let site = null;
  let app = null;
  try {
    app = (await appOf(st)).app;
    site = publicApp(app);
  } catch (e) {
    if (e?.code !== EXIT.NOT_FOUND) throw e;
  }
  // The forge read first: the automations' state needs the default branch they publish from.
  let names = null;
  let branch = null;
  let secretsUnread = null;
  if (repo) {
    try {
      const signed = await fg.module.status();
      if (!signed.signedIn) throw new Error(`${fg.displayName}: this machine is not signed in (${signed.detail ?? signed.reason})`);
      branch = (await fg.module.repository(repo)).defaultBranch;
      names = await fg.module.secretNames(repo);
    } catch (e) {
      if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED) throw e;
      secretsUnread = e.message;
    }
  }
  const files = chainFiles(st, fg, branch).map((f) => {
    const state = stateOf(projectDir, f);
    return { path: f.path, kind: f.kind, state, ...(f.kind === "root" && state === "review" && f.procedure ? { procedure: f.procedure } : {}) };
  });
  const runtime = runtimeFiles(st, projectDir).map(({ path, state }) => ({ path, state }));
  const nc = nextConfigOf(st, projectDir, { write: false });
  if (nc.state !== "none") runtime.push({ path: nc.file ?? "next.config", state: nc.state, ...(nc.reason ? { reason: nc.reason } : {}) });
  const pm = packageManagerOf(st, projectDir, { write: false });
  if (pm.state !== "none") runtime.push({ path: "package.json", state: pm.state, ...(pm.reason ? { reason: pm.reason } : {}) });
  const needed = Object.values(CI_SECRETS);
  const legacy = names ? (st.module.meta.legacyCi?.secrets ?? []).filter((n) => names.has(n)) : [];
  const ready = Boolean(repo && site && names) && files.every((f) => f.state === "current" || f.state === "customised") && runtime.every((f) => f.state === "current") && needed.every((n) => names.has(n)) && legacy.length === 0;
  // The day the site's key expires, read as apply reads it, once the key is filed: a chain put in
  // place without its reminder (by /bootstrap before it put one) can still have it (final review,
  // 3.3). A read that fails leaves the day unknown, said, and never stops the status.
  let keyExpiresAt = null;
  let keyExpiryUnread = null;
  if (app && names?.has(CI_SECRETS.token) && typeof st.module.projectAccess === "function") {
    try {
      keyExpiresAt = (await st.module.projectAccess(app, { inspect: true })).expiresAt ?? null;
    } catch (e) {
      if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED) throw e;
      keyExpiryUnread = String(e?.message ?? e);
    }
  }
  return {
    code: EXIT.OK,
    out: {
      repo,
      forge: fg.displayName,
      defaultBranch: branch,
      currentBranch: currentBranch(projectDir),
      site,
      host: st.displayName,
      files,
      runtime,
      secrets: { needed, present: names ? needed.filter((n) => names.has(n)) : null, legacy, ...(secretsUnread ? { unread: secretsUnread } : {}) },
      older: files.some((f) => f.state === "older") || legacy.length > 0,
      ready,
      keyExpiresAt,
      ...(keyExpiryUnread ? { keyExpiryUnread } : {}),
    },
  };
}

// ── apply ────────────────────────────────────────────────────────────────────
async function apply(projectDir, flags) {
  const { repo, fg, branch, st, app } = await context(projectDir);
  const here = currentBranch(projectDir);
  if (here && branch && here !== branch && !flags["rotate-key"] && chainFiles(st, fg, branch).some((f) => !["current", "customised", "review"].includes(stateOf(projectDir, f)))) {
    return {
      code: EXIT.ERROR,
      out: {
        ok: false,
        branch: { current: here, default: branch },
        changed: [],
        error: `The folder is on the branch ${here}, and the automations only publish the site once they are on ${branch}: nothing was changed. Put the chain in place from ${branch}, then bring it into ${here}.`,
      },
    };
  }
  const names = await fg.module.secretNames(repo);
  const token = CI_SECRETS.token;
  const keyFile = typeof flags["key-file"] === "string" ? resolve(projectDir, flags["key-file"]) : null;

  // 1. The site's key and its identifiers: the repository is never left without a working key.
  //    When the host caps the life of its keys, the day it expires is said (keyExpiresAt): the
  //    clock reminds it (lot 7, defect 5: the deployments stopped with no warning).
  let key;
  let access = null;
  let expiresAt = null;
  if (keyFile) {
    // The site first: a failure there leaves the file for a retry, nothing to type again.
    const described = await st.module.projectAccess(app, { inspect: true });
    expiresAt = described.expiresAt ?? null;
    const typed = readKeyFile(keyFile);
    try {
      await fg.module.setSecret(repo, token, typed);
    } catch (e) {
      throw new Stop(typeof e?.code === "number" ? e.code : EXIT.ERROR, `${e?.message ?? e} The key is still in ${flags["key-file"]} (git ignores it): run apply --key-file ${flags["key-file"]} again once ${fg.displayName} answers.`);
    }
    // Filed and read back by the module: the file has nothing left to keep.
    rmSync(keyFile, { force: true });
    for (const v of described.identifiers) await fg.module.setSecret(repo, v.name, v.value);
    key = "filed";
  } else if (names.has(token) && !flags["rotate-key"]) {
    const described = await st.module.projectAccess(app, { inspect: true });
    expiresAt = described.expiresAt ?? null;
    for (const v of described.identifiers) await fg.module.setSecret(repo, v.name, v.value);
    key = "kept";
  } else {
    try {
      access = await st.module.projectAccess(app, { rotate: true });
    } catch (e) {
      // The key cannot be made here: a sign-in of the host's command line never may (7), or the
      // host's key lacks the right to make keys (6, "rights": the module says which rights).
      const rights = e?.code === EXIT.UNSUPPORTED && e?.reason === "rights";
      if (e?.code !== EXIT.NOT_CONFIGURED && !rights) throw e;
      // Nothing changed: the person makes the key by hand, then files it (--key-file); or, for
      // the rights, gives them to the host's key and runs this again.
      const meta = st.module.meta;
      return {
        code: EXIT.NOT_CONFIGURED,
        out: {
          ok: false,
          key: "needed",
          repo,
          site: publicApp(app),
          host: st.displayName,
          why: e.message,
          procedure: meta.projectAccessProcedure ?? null,
          ...(rights ? { rightsProcedure: e.procedure ?? null } : {}),
          keyName: typeof meta.siteKeyName === "function" ? meta.siteKeyName(app) : null,
          keysPage: meta.keysPage ?? null,
          window: { command: "collect-env", keys: `${token}:secret`, file: KEY_FILE, url: meta.keysPage ?? null },
          then: `node setup-ci.mjs apply --key-file ${KEY_FILE}`,
          changed: [],
        },
      };
    }
    try {
      for (const v of access.variables) await fg.module.setSecret(repo, v.name, v.value);
    } catch (e) {
      await access.takeBack();
      throw e;
    }
    key = access.previousKeys > 0 ? "rotated" : "made";
    expiresAt = access.expiresAt ?? null;
  }

  // 2. The automations and the host's script, written into the folder: they act once pushed.
  //    A workflow the person edited is kept, and said (`customised`): replaced only on their word
  //    (--replace-customised), their version staying in the repository's history.
  const files = [];
  for (const f of chainFiles(st, fg, branch)) {
    const state = stateOf(projectDir, f);
    // A root file of the person's own is never replaced here, even on --replace-customised: it holds
    // their own jobs. One that does not include the automations is said, with what to add to it.
    if (f.kind === "root" && (state === "customised" || state === "review")) {
      files.push({ path: f.path, was: state, now: state, ...(state === "review" && f.procedure ? { procedure: f.procedure } : {}) });
      continue;
    }
    const kept = state === "customised" && !flags["replace-customised"];
    if (state !== "current" && !kept) {
      mkdirSync(dirname(join(projectDir, f.path)), { recursive: true });
      writeFileSync(join(projectDir, f.path), f.content, "utf8");
    }
    files.push({ path: f.path, was: state, now: kept ? "customised" : "current" });
  }
  for (const f of runtimeFiles(st, projectDir)) {
    if (f.content !== null) writeFileSync(join(projectDir, f.path), f.content, "utf8");
    files.push({ path: f.path, was: f.state, now: f.state === "review" ? "review" : "current" });
  }
  // The Next.js configuration the host asks for (an image's standalone output), written inside the
  // existing config object; what cannot be written is said (`review`, with its reason).
  const nc = nextConfigOf(st, projectDir, { write: true });
  if (nc.state !== "none") {
    files.push({ path: nc.file ?? "next.config", was: nc.state === "written" ? "missing" : nc.state, now: nc.state === "review" ? "review" : "current", ...(nc.reason ? { reason: nc.reason } : {}) });
  }
  // The pnpm the image installs with, recorded in package.json (the host asks for it, or nothing).
  const pm = packageManagerOf(st, projectDir, { write: true });
  if (pm.state !== "none") {
    files.push({ path: "package.json", was: pm.state === "written" ? "missing" : pm.state, now: pm.state === "review" ? "review" : "current", ...(pm.reason ? { reason: pm.reason } : {}) });
  }

  // 3. The host deploys the repository by itself no more (rule 1): read back at the host.
  const link = typeof st.module.disconnectRepository === "function" ? await st.module.disconnectRepository(app) : { disconnected: false, wasLinked: null, notApplicable: true };

  // 4. LAST, once the new key is filed: the site's older keys, then what an earlier version left.
  let keysRemoved = [];
  if (key === "rotated") keysRemoved = (await st.module.removeProjectAccess(app, { oldKeysOnly: true })).removed;
  const legacy = (st.module.meta.legacyCi?.secrets ?? []).filter((n) => names.has(n));
  for (const n of legacy) await fg.module.deleteSecret(repo, n);

  return {
    code: EXIT.OK,
    out: {
      ok: true,
      repo,
      forge: fg.displayName,
      defaultBranch: branch,
      site: publicApp(app),
      host: st.displayName,
      key,
      keyExpiresAt: expiresAt,
      files,
      commit: files.filter((f) => f.was !== "current" && f.now === "current").map((f) => f.path),
      review: files.filter((f) => f.now === "review").map((f) => f.path),
      customised: files.filter((f) => f.now === "customised").map((f) => f.path),
      link,
      keysRemoved,
      legacyRemoved: legacy,
      ...(legacy.length ? { legacyKeyProcedure: st.module.meta.legacyCi?.keyProcedure ?? null } : {}),
    },
  };
}

// ── command line ─────────────────────────────────────────────────────────────
const [cmd, ...rest] = process.argv.slice(2);
let result;
try {
  const flags = parseFlags(rest);
  const projectDir = resolve(typeof flags["project-dir"] === "string" ? flags["project-dir"] : process.cwd());
  if (cmd === "status") result = await status(projectDir);
  else if (cmd === "apply") result = await apply(projectDir, flags);
  else throw new Stop(EXIT.ERROR, "Usage: setup-ci.mjs status|apply [--project-dir <dir>] [--key-file <file>] [--rotate-key] [--replace-customised]");
} catch (e) {
  const code = typeof e?.code === "number" ? e.code : EXIT.ERROR;
  result = { code, out: { ok: false, error: String(e?.message ?? e), ...(e?.procedure ? { procedure: e.procedure } : {}) } };
}
process.stdout.write(`${JSON.stringify(result.out, null, 2)}\n`);
// exitCode, never exit(): the process closes its own handles (a libuv assertion on Windows).
process.exitCode = result.code;
