// forge.mjs - The forge the organisation's projects live on, as the harness reaches it.
//
// Lot 7 of docs/conception-stack-modulaire.md makes the forge a capability like the others: its
// contract (scripts/forge/contract.mjs), its module chosen by the project's stack manifest
// (capability "forge", scripts/stack/resolve.mjs), the identity this harness acts with
// (scripts/forge/credentials.mjs). openForge() opens that module; remoteOf() reads a folder's
// repository with the contract's ONE analysis (rule 1).
//
// It names no forge, and reads no provider's file: every gesture is the opened module's (lot 7,
// 5e: the last verbs written before the contract left with the file they were read from).
//
//   openForge({projectDir})              the project's forge: its module, configured with this
//                                        harness's identity (rule 3)
//   remoteOf(dir)                        {host, path, owner, name} of the repository a folder pushes
//                                        to, by the contract's analysis (a dot kept in a name), or null
//   projectRepository(st)                the repository a gesture of the project acts on: the manifest's,
//                                        else the folder's at this forge, never guessed (rule 1)
//   snapshotOf(st, {repo?})              what the forge keeps of the project (or of the repository
//                                        named), for a backup or before a transfer: its
//                                        repository, the NAMES of its secrets, its collaborators, its
//                                        automations and their state (the common verb `snapshot`)
//   runCli(argv)                         the command line below: the project's repository, its people,
//                                        its secrets, its branches and requests, its runs; the
//                                        organisation's people for the administrator
//   isOwnerPath(text), isRepositoryPath(text)
//                                        an owner, a repository's path in full: an owner may be a
//                                        path of groups where a forge nests them
//   harnessRepositories(module)          the repositories the harness keeps for itself in an account
//                                        at that forge (its clock's watch): never a project
//   defaultForge()                       the forge this harness uses where no project says otherwise:
//                                        its module, asked nothing, for what depends on no project
//   automationsOf(projectDir)            where the forge of a folder keeps the automations the harness
//                                        writes there (meta.ciLayout), never a forge's folder by hand
//   automationsReport(projectDir)        which of them are there, from the folder's files alone: the
//                                        command line's `automations`, what a skill reads to know
//                                        an organisation's project (lot 7, step 7a)
//   writeTestsAutomation(projectDir, o)  /add-test's automation written into the project's folder,
//                                        the forge's root file with it where it reads one (7a)
//   tokenShapes()                        what the keys of every forge shipped look like, for a
//                                        last-resort scan (meta.secret.shapes, 7a)
//   forgeKeys()                          the names of every forge's key and the page where it is
//                                        revoked, for /delete-project (meta.secret, 7c)
//
//   markShipped / untouchedShipped       the harness's mark on an automation it writes, and whether a
//                                        copy was left untouched (an edited one is never replaced)
//   repositoryRoot(dir)                  the root of the repository a folder belongs to (git's own):
//                                        where a project's files are, no forge asked
//
// No longer here (lot 7, 5b): the values of a project's site, sealed through the repository's
// automations, are scripts/host/sealed.mjs over the module's verbs; THE deployment of a commit and
// the right to publish are the module's waitDeployment and mayPublish.
//
// No longer here (lot 7, 5d): the clock's watch (scripts/clock/watch.mjs) goes through the verbs
// of the watch of the opened module (scripts/forge/contract.mjs), and the account the harness's
// own repositories live in is the module's homeAccount (an organisation's administrator's harness
// hands it the organisation's account, scripts/forge/credentials.mjs).
//
// No longer here (lot 7, 5e): what the forge puts next to a repository's scripts and the
// automations that deploy a person's project are the module's ciFiles and deployAutomations; the
// forge's tool, a repository's secrets, the account signed in and the page of an application's
// installation are the module's own verbs; the fixed sheet of the clock that goes through the
// forge is the default forge's (defaultForge).

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve as resolvePath } from "node:path";
import { EXIT, ProviderError, unsupported } from "../stack/contract.mjs";
import { loadModule } from "../stack/resolve.mjs";
import { homeEnv } from "./tool-path.mjs";
import { manifestExistant } from "../manifest/locate.mjs";
import { MANIFEST_KIND, markShipped, parseRemote, sameRepository, untouchedShipped } from "./contract.mjs";
import * as credentials from "./credentials.mjs";
import { OWN_ACCOUNT_INSTANCE, OWN_ACCOUNT_VERBS, restrictTo } from "../stack/own-account.mjs";
import { everyModule } from "../stack/modules.mjs";

// The harness's mark on an automation, defined by the contract (rule 10), for the callers that
// write one through this facade (the CI's set-up).
export { markShipped, untouchedShipped };

/** The project's forge: its module (the one its stack manifest chooses, today's by default),
 *  configured with the identity this harness acts with (rule 3). `module`, `options`, `source`,
 *  `credential`, `fetchImpl`: recettes only, in-process (never a command line). */
export async function openForge({ projectDir = process.cwd(), module, options, source, credential, fetchImpl, identity, ownAccount = false } = {}) {
  // `projectDir: null`: no project at all, the machine's forge (a script about a repository named on
  // its command line, never the folder it runs in, R7).
  const dir = projectDir === null ? null : resolvePath(projectDir);
  // `ownAccount`: the person signed in on this machine, for the one gesture made on a repository of
  // their own account (moving it into the organisation), where this harness says it makes it: in an
  // instance of the module of its own, seen through that gesture's verbs (stack/own-account.mjs),
  // never with the organisation's key (A24).
  if (ownAccount && typeof credentials.ownAccountCredential !== "function") {
    throw new ProviderError(EXIT.ERROR, "This harness makes no gesture on a person's own account at the forge: it already acts as the person signed in on this machine. Nothing was done.");
  }
  const resolved = module
    ? { provider: module.meta.provider, source: source ?? "injected", options: options ?? {}, module }
    : await loadModule("forge", { projectDir: dir, ...(ownAccount ? { instance: OWN_ACCOUNT_INSTANCE } : {}) });
  const mod = resolved.module;
  const read = credential ?? (ownAccount ? credentials.ownAccountCredential(mod.meta.secret) : credentials.managementCredential(mod.meta.secret));
  // The organisation's account stays known whatever acts (one side of a transfer is it).
  const harness = !credential && typeof credentials.forgeOptions === "function" ? credentials.forgeOptions(mod.meta.secret) : {};
  // `identity`: a recette's, to try a rule that depends on who acts.
  const who = identity ?? (ownAccount ? "session" : credential ? "injected" : credentials.IDENTITY);
  if (typeof mod.configure === "function") {
    mod.configure({ credential: read, identity: who, options: { ...harness, ...(resolved.options ?? {}) }, source: resolved.source, projectDir: dir, fetchImpl });
  }
  const seen = ownAccount ? restrictTo(mod, OWN_ACCOUNT_VERBS.forge, { label: mod.meta.displayName }) : mod;
  return { provider: resolved.provider, displayName: mod.meta.displayName, source: resolved.source, module: seen, projectDir: dir, identity: who, ownAccount };
}

/** The forge this harness uses where no project says otherwise (the machine's choice, the
 *  harness's, else the default): its module, configured by nothing here and asked nothing, for
 *  what depends on no project: the fixed sheet of the clock that goes through the forge, the name
 *  of the forge's tool (lot 7, 5e). */
export async function defaultForge() {
  const resolved = await loadModule("forge", { projectDir: null });
  return { provider: resolved.provider, displayName: resolved.module.meta.displayName, source: resolved.source, module: resolved.module };
}

/** Where the forge of a folder keeps the automations the harness writes there, as its module says
 *  it (meta.ciLayout), never a forge's folder written by hand (C17): absolute paths, `dir` the
 *  folder of the automations, `production` the one that publishes, `read` the one that reads the
 *  site's values. The folder's forge is its manifest's, else the harness's. */
export async function automationsOf(projectDir) {
  const { module: mod } = await loadModule("forge", { projectDir });
  const layout = mod.meta.ciLayout;
  if (!layout?.workflows || !layout?.files?.production) throw new ProviderError(EXIT.ERROR, `The forge's module does not say where a repository's automations live (meta.ciLayout).`);
  const dir = join(resolvePath(projectDir), layout.workflows);
  return { dir, production: join(dir, layout.files.production), read: layout.files.read ? join(dir, layout.files.read) : null };
}

/** Where the project's forge keeps the automations the harness writes, and which are there, from
 *  the folder's files alone (no forge asked, no key): what a skill reads to know whether a folder is
 *  an organisation's project (`organisation`), or whether its automation that reads the host's
 *  values is there (`read`). Paths from the repository's root.
 *
 *  An organisation's project is a git repository that carries one of two marks, as it goes online
 *  (decision of 30/11/2026, `publishes`):
 *    "repository": its deployment automation, wherever its forge keeps it;
 *    "computer":   the project's manifest the administrator's /new-project wrote there, when its
 *                  host builds the site itself and the collaborator's computer puts it online. Such
 *                  a repository carries no deployment automation: it only keeps and shares the code.
 *  Up to 11/12/2026 only the first mark was read, and a collaborator of an organisation that
 *  publishes from the computers could not run /bootstrap (bench of the European stack). */
export async function automationsReport(projectDir) {
  const root = repositoryRoot(projectDir);
  const base = root ?? resolvePath(projectDir);
  const at = await automationsOf(base);
  const rel = (p) => relative(base, p).replace(/\\/g, "/");
  const production = existsSync(at.production);
  const manifest = MANIFEST_MARKS.some((p) => existsSync(join(base, p)));
  const publishes = production ? "repository" : manifest && (await builtByItsHost(base)) ? "computer" : null;
  return {
    root,
    production: { path: rel(at.production), present: production },
    read: at.read ? { path: rel(at.read), present: existsSync(at.read) } : null,
    manifest: { present: manifest },
    publishes,
    organisation: Boolean(root) && publishes !== null,
  };
}

/** The files the administrator's /new-project writes in a project's repository. */
const MANIFEST_MARKS = [".hypervibe/resources.json", ".hypervibe/stack.json"];

/** Whether the folder's host builds the site itself (meta.selfBuild), read in its module, from the
 *  folder's files alone. A host that cannot be read counts as one that does not. */
async function builtByItsHost(projectDir) {
  try {
    return Boolean((await loadModule("host", { projectDir })).module?.meta?.selfBuild);
  } catch {
    return false;
  }
}

/** The repository a folder pushes to, by the contract's ONE analysis (rule 1): {host, path,
 *  owner, name}, or null when the folder has no origin or it is no repository's address. */
export function remoteOf(dir = process.cwd()) {
  const r = spawnSync("git", ["remote", "get-url", "origin"], { cwd: dir, encoding: "utf8", windowsHide: true });
  return r.status === 0 ? parseRemote(r.stdout) : null;
}

/**
 * /add-test's automation written into the project's folder (lot 7, step 7a), with the ONE file the
 * forge reads to find its automations where it reads one (ciRoot): never a forge's folder written
 * by hand. Each file is "written" when absent, "replaced" when it is a copy the harness wrote that
 * nobody edited (an older one included), "current" when it is already what the harness writes; an
 * automation the person edited is "customised", kept, and replaced only on their word
 * (`replaceCustomised`); a root file of the person's own is "kept" when it includes the harness's
 * automations, and "review" when it does not (the recette would never run there: `procedure` says
 * what to add). The harness does not publish: the person commits and pushes these files as usual.
 * No forge is asked, no key. `module`: a recette's.
 * @returns {Promise<{files: {path: string, state: string}[], procedure?: string}>}
 */
export async function writeTestsAutomation(projectDir, { workingDir, replaceCustomised = false, module: given } = {}) {
  const mod = given ?? (await loadModule("forge", { projectDir })).module;
  if (typeof mod.testsAutomation !== "function") throw unsupported(mod.meta?.provider ?? "this forge", "the automation of a project's recette", mod.meta?.unsupported?.testsAutomation ?? null);
  const base = repositoryRoot(projectDir) ?? resolvePath(projectDir);
  const tests = mod.testsAutomation({ workingDir });
  const lf = (s) => String(s).replace(/\r\n/g, "\n");
  const wanted = [{ path: tests.path, content: markShipped(tests.content), unmarked: lf(tests.content), kind: "automation" }];
  const r = typeof mod.ciRoot === "function" ? mod.ciRoot() : null;
  if (r) wanted.push({ path: r.path, content: r.content, kind: "root", keeps: r.keeps, procedure: r.procedure });
  const files = [];
  let procedure = null;
  for (const f of wanted) {
    const abs = join(base, f.path);
    const now = existsSync(abs) ? lf(readFileSync(abs, "utf8")) : null;
    let state;
    if (now === null) state = "written";
    else if (now === lf(f.content)) state = "current";
    else if (untouchedShipped(now) || (f.kind === "automation" && now === f.unmarked)) state = "replaced";
    else if (f.kind === "root") state = f.keeps(now) ? "kept" : "review";
    else state = replaceCustomised ? "replaced" : "customised";
    if (state === "written" || state === "replaced") {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, f.content);
    }
    if (state === "review") procedure = f.procedure ?? null;
    files.push({ path: f.path, state });
  }
  return { files, ...(procedure ? { procedure } : {}) };
}

/** The module of every forge this machine can use (stack/modules.mjs), opened for its meta
 *  alone: nothing is asked of any forge. */
async function shippedModules() {
  return (await everyModule("forge")).map(({ module }) => module);
}

/** What the keys of every forge this harness ships look like (their modules' meta.secret.shapes,
 *  regular expressions as text): for a last-resort scan that must catch one whichever forge an
 *  organisation chose (lot 7, step 7a). Nothing is asked of any forge. @returns {Promise<string[]>} */
export async function tokenShapes() {
  const out = [];
  for (const mod of await shippedModules()) {
    for (const s of mod.meta?.secret?.shapes ?? []) if (typeof s === "string" && s) out.push(s);
  }
  return out;
}

/** The key of every forge this harness ships, as a project's environment may hold one: the names
 *  its module reads a key under (meta.secret.env) and the page where a person revokes theirs
 *  (meta.secret.keysPage). /delete-project flags such a variable before a project goes, whichever
 *  forge it was made for (lot 7, step 7c). A module without both is left out. Nothing is asked of
 *  any forge. @returns {Promise<{provider: string, displayName: string, names: string[], keysPage: string}[]>} */
export async function forgeKeys() {
  const out = [];
  for (const mod of await shippedModules()) {
    const secret = mod.meta?.secret;
    const names = (Array.isArray(secret?.env) ? secret.env : []).filter((n) => typeof n === "string" && /^[A-Z_][A-Z0-9_]*$/.test(n));
    if (!names.length || typeof secret?.keysPage !== "string" || !/^https:\/\/[^\s]+$/.test(secret.keysPage)) continue;
    out.push({ provider: mod.meta.provider, displayName: mod.meta.displayName ?? mod.meta.provider, names, keysPage: secret.keysPage });
  }
  return out;
}

/** The root of the repository a folder belongs to (git's own), or null: no forge is asked. */
export function repositoryRoot(dir = process.cwd()) {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8", windowsHide: true });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

/** The repositories the harness keeps for itself in an account at the forge of `mod` (its clock's
 *  watch): never a project, wherever an account's repositories are listed as its projects (lot 7,
 *  A10). Each forge names its own (meta.watch). */
export const harnessRepositories = (mod) => [mod?.meta?.watch?.repository].filter(Boolean);

// ─── git, with this harness's identity (lot 7, 4c-bis) ───────────────────────────
/** One git command as the facade runs it: the arguments as given, the module's access in the
 *  ENVIRONMENT only (rule 2: a command line is read by every program of the machine, a key there
 *  would be too). Exported for the recette that holds exactly that. */
//  Never a window: git asked for an access it does not have fails, instead of waiting on the
//  system's credential window that a session without a screen never shows (bench of 07/11/2026).
export function gitInvocation(args, access = { env: {} }) {
  return { file: "git", args: [...args], env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", ...(access?.env ?? {}) } };
}

/** @returns {{code: number, out: string, err: string}} */
function git(args, { cwd, access } = {}) {
  const inv = gitInvocation(args, access);
  const r = spawnSync(inv.file, inv.args, { cwd, env: inv.env, encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status ?? 1, out: String(r.stdout ?? ""), err: String(r.stderr || r.error?.message || "") };
}

/** The first line git wrote that says something (its "hint:" lines say nothing of what failed). */
const gitSaid = (text) => String(text).split(/\r?\n/).map((l) => l.trim()).find((l) => l && !/^hint:/i.test(l))?.slice(0, 200) ?? "no answer";

// ─── The project's repository, designated (rule 1) ──────────────────────────────
/** The resources the project's manifest declares, or none (an unreadable manifest declares none). */
function declaredResources(projectDir) {
  try {
    const file = manifestExistant(projectDir);
    return file ? JSON.parse(readFileSync(file, "utf8")).resources ?? [] : [];
  } catch {
    return [];
  }
}

/** The repository a gesture of the project acts on: the one its manifest declares (the neutral
 *  kind, or a kind the module wrote before its seam), else the one its folder pushes to when that
 *  is at this forge. Never guessed: a gesture with no repository designated is refused (4).
 *  @returns {{repo: string, foundVia: "manifest"|"origin"}} */
export function projectRepository(st) {
  const kinds = new Set([MANIFEST_KIND, ...(st.module.meta.manifest?.kinds ?? [])]);
  const declared = declaredResources(st.projectDir).find((r) => kinds.has(r?.kind) && typeof r.name === "string" && r.name.includes("/"));
  if (declared) return { repo: declared.name, foundVia: "manifest" };
  const origin = remoteOf(st.projectDir);
  if (origin && (st.module.meta.hosts ?? []).includes(origin.host)) return { repo: origin.path, foundVia: "origin" };
  if (origin) throw new ProviderError(EXIT.NOT_FOUND, `This folder pushes to ${origin.host}, not to ${st.displayName}, the project's forge: nothing was done.`);
  throw new ProviderError(EXIT.NOT_FOUND, "This folder pushes to no repository, and the project's manifest records none: /bootstrap creates it. Nothing was done.");
}

/** The repository a gesture of the project acts on, under the name the forge gives it today (revue
 *  finale 5.2). A manifest written before the repository moved (a project made with the person's
 *  edition, then transferred into the organisation) still declares its former name, while the
 *  folder pushes to the new one. When the two differ, the forge is asked what the declared name is
 *  now: the very repository the folder pushes to, then the gesture acts on it under that name
 *  (the request of a branch is looked for under its new owner, never the former one); anything
 *  else (another repository, a read that fails), the declared name, as before. Never a guess: the
 *  forge must say that the two names are one repository.
 *  @returns {Promise<{repo: string, foundVia: string, formerly?: string}>} */
async function currentRepository(st, designated) {
  if (designated.foundVia !== "manifest") return designated;
  const origin = remoteOf(st.projectDir);
  if (!origin || !(st.module.meta.hosts ?? []).includes(origin.host)) return designated;
  if (origin.path.toLowerCase() === designated.repo.toLowerCase()) return designated;
  let now = null;
  try {
    now = (await st.module.repository(designated.repo))?.repo ?? null;
  } catch {
    return designated;
  }
  return typeof now === "string" && now.toLowerCase() === origin.path.toLowerCase() ? { repo: now, foundVia: "manifest", formerly: designated.repo } : designated;
}

/** What the forge keeps of the project, for a backup: the common verb `snapshot`, which this
 *  facade carries for every module. Its repository as the forge shows it, the NAMES of its secrets
 *  (never a value: rule 2, a restore puts them again from the project's own files), its
 *  collaborators with their invitations, its automations with their state. Each part is read on
 *  its own: one that could not be read is said in `unread`, never written as an empty list
 *  (rule 4). A module that cannot list its automations says so (`automations: null`). */
export async function snapshotOf(st, { repo: named = null } = {}) {
  // A repository named by the caller (a project brought into the organisation, read before or
  // after its transfer: lot 7, 4d), else the project's own.
  const { repo, foundVia } = named ? { repo: named, foundVia: "named" } : projectRepository(st);
  const mod = st.module;
  const out = { provider: st.provider, displayName: st.displayName, repo, foundVia };
  const unread = {};
  const part = async (key, read) => {
    try {
      out[key] = await read();
    } catch (e) {
      unread[key] = String(e?.message || e).slice(0, 300);
    }
  };
  await part("repository", async () => {
    const r = await mod.repository(repo);
    return { defaultBranch: r.defaultBranch, private: r.private, url: r.url ?? null };
  });
  await part("secrets", async () => [...(await mod.secretNames(repo))].sort());
  await part("collaborators", async () => (await mod.collaborators(repo)).map(({ login, role, pending }) => ({ login, role, pending })));
  if (typeof mod.automations === "function") await part("automations", () => mod.automations(repo));
  else out.automations = null;
  return Object.keys(unread).length ? { ...out, unread } : out;
}

// ─── command line ─────────────────────────────────────────────────────────────
//   node forge.mjs automations   [--project-dir <dir>]   where the project's forge keeps the
//                                automations the harness writes, and which are there (`production`,
//                                `read`), and `organisation`: a git repository whose deployment
//                                automation is there. Read in the folder's files: no forge asked,
//                                no key, nothing written
//   node forge.mjs tests-automation --web-dir <dir> [--replace-customised] [--project-dir <dir>]
//                                /add-test's automation written into the project's folder, and the
//                                file the forge reads to find it where it reads one: each file's
//                                `state` (writeTestsAutomation). No forge asked, no key; the person
//                                commits and pushes the files
//   node forge.mjs status        [--project-dir <dir>]   signed in or not, as which account
//   node forge.mjs requirements                          the command line the gestures need, the sheet
//   node forge.mjs tool          [--os win32|darwin|linux] [--field <name>]
//                                the forge's command line, as /start-hypervibe-code installs it and its audit finds
//                                it: its name, how it installs on that system (a command, or the page
//                                that says how), the folder it lands in, how it signs in and what to
//                                choose there; --field prints one of them as text, for the shell
//   node forge.mjs home                                  the organisation's account as filed (`filed`),
//                                what the key holds at the forge (`owned`, where its module reads it),
//                                whether it is one of them (`ok`), and, when it is not or is missing,
//                                the one to file if the key holds exactly one (`suggest`); `accountHelp`
//                                says what that account is
//   node forge.mjs repository    [--project-dir <dir>] [--same-as <address> | --named <name>]
//                                the project's repository, read at the forge; `sameAs` says whether it
//                                is the one an address designates (the contract's one analysis),
//                                `named` whether its name is that one (a project known by its name
//                                only: in the organisation's own space, where the harness knows it);
//                                both false for a folder that pushes elsewhere (`pushesTo`)
//   node forge.mjs collaborators [--project-dir <dir>]   who has access, every page, invitations included
//   node forge.mjs invite --login <l> [--role <r>] [--project-dir <dir>]   read back before it is said sent
//   node forge.mjs remove --login <l> [--project-dir <dir>]               read back before it is said done
//   node forge.mjs limits | quotas                       what the plan includes, what the month used
//   node forge.mjs secrets       [--project-dir <dir>]   the names of the repository's secrets (never a value)
//   node forge.mjs set-secret --name <NAME> [--project-dir <dir>]
//                                the value on the standard input, never an argument; read back by name
//   node forge.mjs delete-secret --name <NAME> [--project-dir <dir>]
//                                a secret removed from the repository and read back gone (a key of a
//                                person's account that came with a transferred project); the guard asks
//   node forge.mjs snapshot      [--project-dir <dir>]   what the forge keeps of the project (names only)
//   node forge.mjs branch        [--name <b>] [--project-dir <dir>]
//                                a branch's last commit, the default branch's when no name is given
//   node forge.mjs merge-request --head <b> [--title <t>] [--body <text>] [--project-dir <dir>]
//                                the open request to merge <b> into the default branch: found, else
//                                opened (with its title); `created` says which
//   node forge.mjs merge         --head <b> [--project-dir <dir>]   that request merged: its commit
//   node forge.mjs may-publish   [--project-dir <dir>]   whether the account signed in may publish
//   node forge.mjs deployment    --sha <commit> [--environment production|preview] [--timeout <s>]
//                                [--markers <A,B>] [--project-dir <dir>]
//                                THE deployment of that commit, followed to its end (rule 6), with the
//                                markers its run printed when asked
//   node forge.mjs rerun         --id <run> [--project-dir <dir>]   THAT run started again; `attempt`:
//                                the new attempt's number, when the forge numbers them
//   node forge.mjs wait-run      --id <run> [--attempt <n>] [--timeout <s>] [--project-dir <dir>]
//                                THAT run followed to its end; with --attempt, THAT attempt's end,
//                                never the one of the attempt a relaunch replaced
//   node forge.mjs merge         --id <request> ...     a request named by its number instead (one
//                                that merges into the default branch)
//   node forge.mjs merge-requests [--project-dir <dir>]  the open requests into the default branch
//   node forge.mjs create-branch --name <b> [--from <base>] [--project-dir <dir>]
//                                from the default branch read at the forge unless --from says
//   node forge.mjs delete-branch --name <b> [--keep-as <tag>] [--project-dir <dir>]
//                                a branch ahead of the default branch goes only once its work is kept
//                                under that tag, set and read back (rule 7); the default one, never
//   node forge.mjs archive       [--project-dir <dir>]   the repository archived, never deleted: its
//                                automations on a schedule paused first (pausedAutomations, null when
//                                the forge cannot list them here), then its secrets removed (they
//                                would stay valid), each read back
//   node forge.mjs clone         --to <empty folder> [--depth <n>] [--project-dir <dir>]
//                                a working copy, cloned with this harness's identity (gitAccess: the
//                                organisation's key in git's environment, never an argument)
//   node forge.mjs git-sign-in   [--project-dir <dir>]   whether git reaches the forge as the person
//                                (ready / missing / other / not-applicable): reads only
//   node forge.mjs set-git-sign-in [--project-dir <dir>] git's access to the forge set for the person,
//                                where the forge's own tool does not: a helper bound to the forge's
//                                address that reads the key in the vault when git asks (it writes the
//                                person's git configuration: the guard asks)
//   node forge.mjs push          --dir <working copy> [--branch <b>] [--project-dir <dir>]
//                                what the copy holds, sent with the same identity to the default branch
//                                read at the forge unless --branch says (it publishes: the guard asks);
//                                a branch that moved is caught up first, colliding changes said and
//                                nothing sent; read back: the forge shows THIS commit
//   node forge.mjs transfer      --from <account>/<name> --to <account>
//                                a repository moved to another account (rule 12: a project that enters
//                                the organisation, or leaves it), read back under its new name
//                                (`transferred`), or waiting for the new owner's acceptance toward a
//                                person's account (`requested`); one that already answers there is said
//                                so (`already-there`), nothing moved; one of that name already there,
//                                another project, is refused. Never a repository the harness
//                                keeps for itself; where the harness knows its organisation's account,
//                                one side of the move is it. Who owns the project changes: the guard asks
//   node forge.mjs status | repository | transfer ... --own-account
//                                as the person signed in on this machine instead of the organisation's
//                                key (an administrator's harness): a repository of their own account,
//                                read, and moved into the organisation. The organisation's key never
//                                moves a person's repository in (A24), and the move says whether it
//                                reads it yet (`organisationSees`: a forge may give the organisation
//                                its rights a moment later; false comes with a note, never an absence)
//
// The administrator's (a harness that knows its organisation's account, rule 12):
//   --repo <name>                in place of --project-dir: the project of that name, in the
//                                organisation's own space (a person's harness designates a project by
//                                its folder only, rule 1)
//   node forge.mjs repositories                          the organisation's projects (else the account's),
//                                                        every page, archived ones and the harness's own out
//   node forge.mjs members                               the organisation's members and the invitations
//                                                        still waiting, every page
//   node forge.mjs invite-member --login <l> | --email <e> [--role member|admin]
//                                someone already a member, or already invited, is not invited twice
//   node forge.mjs remove-member --login <l>             read back; never the account the key acts as
//   node forge.mjs member-role   --login <l> --role admin|member
//                                read back; never the key's own account, never the last administrator
//   node forge.mjs delete-repository --repo <account>/<name> --confirm <name>
//                                the SECOND time of an organisation's project's deletion (rule 13,
//                                amendment of 30/11/2026, wired on 01/12/2026): ONE repository of the
//                                organisation's own space, designated by the full name the forge gave
//                                it (read at the archiving, never composed), already archived, its
//                                name repeated; the right to delete read first and never given in the
//                                administrator's place (`right`: what gives it, the command, the
//                                gesture that takes it back); deleted, read back, said as the forge
//                                did it (deleted, or kept a while: `until`). The guard asks. A person's
//                                harness, which knows no organisation's account, refuses it: a
//                                person's repository is deleted by /delete-project, from its manifest
// One JSON object on stdout; exit 0, 4 (absent, or no repository designated), 6 (the forge cannot,
// with its procedure), 7 (not set up), 2/3 (the vault is closed), 1 (anything else).

/** Flags that take no value: the person signed in on this machine instead of the harness's key. */
const BOOLEAN_FLAGS = ["own-account", "replace-customised"];

function parse(argv) {
  const [cmd, ...rest] = argv;
  const flags = {};
  let refusal = null;
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (!a.startsWith("--")) {
      refusal ??= `Unexpected argument "${a}". Nothing was changed.`;
      continue;
    }
    const key = a.slice(2);
    const bare = key.includes("=") ? key.slice(0, key.indexOf("=")) : key;
    if (BOOLEAN_FLAGS.includes(bare)) {
      if (bare !== key) refusal ??= `--${bare} takes no value. Nothing was changed.`;
      flags[bare] = true;
      continue;
    }
    if (key.includes("=")) refusal ??= `Write "--${key.slice(0, key.indexOf("="))} <value>": a flag and its value are two words. Nothing was changed.`;
    else if (typeof rest[i + 1] !== "string" || rest[i + 1].startsWith("--")) refusal ??= `--${key} takes a value. Nothing was changed.`;
    flags[key] = rest[i + 1];
    i += 1;
  }
  return { cmd, flags, refusal };
}

/** An account's name at a forge: no space, no slash, never a flag (the widest of the forges' rules:
 *  one allows dots and underscores, another a longer name; each module checks its own). */
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;
/** A branch's name, as git takes it (no space, no control character, no "..", not a flag). */
const BRANCH = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;
/** A commit, written in full: never a short one the forge would have to guess. */
const COMMIT = /^[0-9a-f]{40}$/;
/** A run's identifier at the forge. */
const RUN_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** The number of one of a run's attempts. */
const ATTEMPT = /^[1-9][0-9]{0,3}$/;
/** A secret's name, as the repository's automations read it. */
const SECRET = /^[A-Z][A-Z0-9_]*$/;
/** A repository's name in an account (a dot kept: a project named after its domain). */
const REPO_NAME = /^(?!\.+$)[A-Za-z0-9._-]{1,100}$/;

/** Whether a text is an owner at a forge: an account's name, or, where a forge nests its groups (a
 *  subgroup acme/web, meta.nestedOwners), a path of names. The forge itself refuses a path where
 *  it nests nothing. (revue finale 5.3: the scripts that read an owner as one segment refused an
 *  organisation that is a subgroup, or took the subgroup for the project.) */
export function isOwnerPath(text) {
  const parts = String(text ?? "").split("/");
  return parts.every((s) => LOGIN.test(s));
}

/** Whether a text is a repository's path in full: its owner (isOwnerPath), then its name. A script
 *  that takes a project's repository as `<organisation>/<project>` reads it by this, and the
 *  project's name as the path's last segment, never as its second. */
export function isRepositoryPath(text) {
  const m = /^(.+)\/([^/\s]+)$/.exec(String(text ?? ""));
  return Boolean(m) && isOwnerPath(m[1]) && REPO_NAME.test(m[2]);
}
/** A request's number at the forge. */
const REQUEST_ID = /^[A-Za-z0-9_-]{1,40}$/;
/** An address an invitation goes to. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The repository a command acts on: `--repo <name>`, the administrator's way to name a project of
 *  the organisation (the repository of that name in the organisation's own space, rule 12), else
 *  the project's own (projectRepository). A harness that knows no organisation's account designates
 *  a project by its folder only: never "the account signed in + a name" (rule 1). */
async function targetRepository(st, flags) {
  if (flags.repo === undefined) return currentRepository(st, projectRepository(st));
  const name = String(flags.repo);
  if (!REPO_NAME.test(name)) throw new ProviderError(EXIT.ERROR, "--repo takes a repository's name (letters, digits, dots, dashes, underscores). Nothing was done.");
  const home = typeof st.module.homeAccount === "function" ? await st.module.homeAccount() : null;
  if (!home) throw new ProviderError(EXIT.ERROR, "--repo names a project of an organisation, in its own space: this harness knows no organisation's account, and designates a project by its folder (--project-dir). Nothing was done.");
  return { repo: `${home}/${name}`, foundVia: "organisation" };
}

/** The value of a secret, from the standard input (a recette hands it), the one line end a pipe
 *  adds taken off. Never an argument: a command line is read by every program of the machine. */
function valueIn(inject) {
  if (typeof inject.stdin === "string") return inject.stdin.replace(/\r?\n$/, "");
  if (process.stdin.isTTY) throw new ProviderError(EXIT.ERROR, "The value comes on the standard input, never as an argument. Nothing was changed.");
  return readFileSync(0, "utf8").replace(/\r?\n$/, "");
}

/** The markers a run's scripts print ("<NAME> <value>"), asked by name: uppercase names only. */
function markerNames(raw) {
  if (raw === undefined) return [];
  const names = String(raw).split(",").map((s) => s.trim()).filter(Boolean);
  if (!names.length || names.some((n) => !/^[A-Z][A-Z0-9_]{0,63}$/.test(n))) throw new ProviderError(EXIT.ERROR, "--markers takes uppercase names, separated by commas.");
  return names;
}

/** Whether the organisation's key reads a repository a person just moved into the organisation.
 *  A forge may give the organisation its rights on it a moment after the move: one computes them
 *  in the background, and answered 404 then the project, on 2026-10-13. Read again until the
 *  key reads it (true), for as long as a new repository is given to appear
 *  (HYPERVIBE_FORGE_APPEAR_MS); false when it still does not, null when that key could not be
 *  read or the forge answered anything but "absent" (never taken for an absence, rule 4). */
async function organisationSees(repo, projectDir) {
  const every = Number(process.env.HYPERVIBE_FORGE_POLL_MS ?? 3000);
  const deadline = Date.now() + Number(process.env.HYPERVIBE_FORGE_APPEAR_MS ?? 45000);
  let org;
  try {
    org = await openForge({ projectDir });
  } catch {
    return null;
  }
  for (;;) {
    try {
      await org.module.repository(repo);
      return true;
    } catch (e) {
      if (e?.code !== EXIT.NOT_FOUND) return null;
    }
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, every));
  }
}

/** @param {string[]} argv
 *  @param {{module?: object, credential?: Function, stdin?: string}} [inject]  recettes only */
export async function runCli(argv, inject = {}) {
  const { cmd, flags, refusal } = parse(argv);
  const { stdin, ...openOpts } = inject;
  try {
    if (refusal) throw new ProviderError(EXIT.ERROR, refusal);
    // As the person signed in on this machine instead of the harness's key (--own-account): only what
    // reads a repository of their own account and moves it into the organisation.
    const ownAccount = flags["own-account"] === true;
    if (ownAccount && !["status", "repository", "transfer"].includes(cmd)) {
      throw new ProviderError(EXIT.ERROR, `--own-account reads a repository of the person's own account and moves it into the organisation (status, repository, transfer): "${cmd}" is never made with it. Nothing was done.`);
    }
    // The folder's files alone: asked before the forge is opened, so that no identity, no vault and
    // no network is ever needed to know where a project's automations are.
    if (cmd === "automations") return { code: 0, out: await automationsReport(flags["project-dir"] ?? process.cwd()) };
    if (cmd === "tests-automation") return { code: 0, out: await writeTestsAutomation(flags["project-dir"] ?? process.cwd(), { workingDir: flags["web-dir"], replaceCustomised: flags["replace-customised"] === true }) };
    const st = await openForge({ projectDir: flags["project-dir"] ?? process.cwd(), ...openOpts, ...(ownAccount ? { ownAccount: true } : {}) });
    const mod = st.module;
    const head = { provider: st.provider, displayName: st.displayName };
    const login = () => {
      if (!LOGIN.test(String(flags.login ?? ""))) throw new ProviderError(EXIT.ERROR, `--login takes an account's name at ${st.displayName}. Nothing was changed.`);
      return flags.login;
    };
    /** The organisation's account, where this harness knows one (the administrator's): its people
     *  are its own. A person's own account has none (rule 12). */
    const organisation = async () => {
      const home = typeof mod.homeAccount === "function" ? await mod.homeAccount() : null;
      if (!home) throw new ProviderError(EXIT.ERROR, `${cmd} acts on an organisation's people: this harness knows no organisation's account. Nothing was done.`);
      if (typeof mod.members !== "function") throw new ProviderError(EXIT.UNSUPPORTED, `${st.displayName} keeps no organisation's people here.`);
      return home;
    };
    switch (cmd) {
      case "status":
        return { code: 0, out: { ...head, ...(await mod.status()) } };
      case "git-sign-in":
      case "set-git-sign-in": {
        // git's own access to the forge, for this machine (07/11/2026): a forge whose command line
        // signs git in at its own sign-in has nothing to set here (the module has no such verb);
        // one without a command line gives git a helper bound to its address. set-git-sign-in writes the
        // person's git configuration: the guard asks.
        const verb = cmd === "git-sign-in" ? "gitSignIn" : "setGitSignIn";
        if (typeof mod[verb] !== "function") return { code: 0, out: { ...head, state: "not-applicable", reason: `${st.displayName}'s command line gives git its sign-in when it signs in (/start-hypervibe-code)` } };
        return { code: 0, out: { ...head, ...(await mod[verb]()) } };
      }
      case "requirements": {
        // Where the organisation's key is kept, and the vault window that files it: the
        // administrator's harness only (a person's acts with the machine's sign-in, and keeps no
        // key). `renewalWindow`: the key alone, the organisation's account left as it is filed.
        const secret = mod.meta.secret;
        const org = credentials.IDENTITY === "organisation" && Boolean(secret?.item && secret?.field);
        const window = (renewal) => ["--name", secret.item, "--service", st.displayName, "--fields", [`${secret.field}:secret`, ...(secret.accountField && !renewal ? [`${secret.accountField}:text`] : [])].join(",")];
        return {
          code: 0,
          out: {
            ...head,
            ...mod.requirements(),
            credential: org ? { label: secret.label, item: secret.item, field: secret.field, accountField: secret.accountField ?? null, accountHelp: secret.accountHelp ?? null } : null,
            vaultWindow: org ? window(false) : null,
            renewalWindow: org ? window(true) : null,
            // Every field of that vault item, as secret-pipe.mjs --fields takes them: what files
            // the item in the organisation's vault (/start-hypervibe-code 8.b, decision 14 of the pass before lot 9).
            // The address of a forge that lives on an instance of the organisation's own
            // (meta.secret.urlField) is one of them: a text field, filed when the vault holds it.
            // Left out up to 12/12/2026, it went with the personal copy once the key was filed, and
            // the forge had no address any more (bench of the European stack, /start-hypervibe-code).
            itemFields: org ? [window(false).at(-1), ...(secret.urlField ? [`${secret.urlField}:text`] : [])].join(",") : null,
          },
        };
      }
      case "tool": {
        // The forge's command line as /start-hypervibe-code installs it and its audit finds it, for one system
        // (--os, this machine's by default): its name, how it installs there (a command, or the
        // page that says how), the folder it lands in, how it signs in and what to choose there.
        // --field <name>: that one value, as text, for a script of the shell.
        const os = String(flags.os ?? process.platform);
        if (!["win32", "darwin", "linux"].includes(os)) throw new ProviderError(EXIT.ERROR, `--os takes win32, darwin or linux: not "${os}".`);
        const cli = (typeof mod.requirements === "function" ? mod.requirements().clis ?? [] : [])[0];
        if (!cli) throw new ProviderError(EXIT.UNSUPPORTED, `${st.displayName} names no command line here.`);
        const how = cli.installs?.[os] ?? {};
        // Where it keeps its sign-in, on this machine's system only: the folder made ready (an
        // earlier sign-in taken over once), its variable, and the form the module declares, which an
        // installer writes for the command interpreter to expand (lot 8, step 6f).
        const home = os === process.platform ? homeEnv(cli, { platform: os }) : {};
        const homeVariable = Object.keys(home)[0] ?? "";
        const quoted = (v) => `'${String(v).replace(/'/g, "'\\''")}'`;
        const tool = {
          name: cli.name,
          label: cli.label ?? cli.name,
          check: cli.version ?? `${cli.name} --version`,
          login: cli.login ?? null,
          installCommand: how.command ?? null,
          installDir: how.dir ?? null,
          installPage: how.page ?? cli.install ?? null,
          signInCommand: cli.signIn?.command ?? null,
          choices: (cli.signIn?.choices ?? []).join(", "),
          homeVariable,
          homeDir: homeVariable ? home[homeVariable] : "",
          homeDeclared: homeVariable ? String(cli.home?.[os]?.dir ?? "") : "",
          signInShell: cli.signIn?.command ? `${homeVariable ? `${homeVariable}=${quoted(home[homeVariable])} ` : ""}${cli.signIn.command}` : "",
        };
        if (flags.field !== undefined) {
          if (!Object.hasOwn(tool, String(flags.field))) throw new ProviderError(EXIT.ERROR, `--field takes one of ${Object.keys(tool).join(", ")}.`);
          return { code: 0, out: String(tool[flags.field] ?? "") };
        }
        return { code: 0, out: { ...head, os, ...tool } };
      }
      case "home": {
        // The organisation's account as filed, against what the key holds at the forge (rule 5):
        // `ok` when the key holds it (or a group under it, where accounts nest); otherwise what to
        // file, said (`suggest`) only when the key holds exactly one, never chosen among several.
        let filed = null;
        try {
          filed = typeof mod.homeAccount === "function" ? await mod.homeAccount() : null;
        } catch (e) {
          if (e?.code !== EXIT.NOT_CONFIGURED) throw e;
        }
        // What the key holds, where its module reads it; a list the forge would not give is said
        // unread, never taken for an empty one (rule 4), and checks nothing.
        let owned = null;
        let unread = null;
        if (typeof mod.ownedAccounts === "function") {
          try {
            owned = await mod.ownedAccounts();
          } catch (e) {
            if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED) throw e;
            unread = e?.message ?? String(e);
          }
        }
        const nests = mod.meta?.nestedOwners === true;
        const low = (s) => String(s).toLowerCase();
        const holds = (a) => owned.some((o) => low(a) === low(o) || (nests && low(a).startsWith(`${low(o)}/`)));
        const ok = filed && owned ? holds(filed) : null;
        const suggest = ok !== true && owned?.length === 1 ? owned[0] : null;
        const field = mod.meta.secret?.accountField ?? null;
        return { code: 0, out: { ...head, filed, owned, ok, ...(suggest ? { suggest } : {}), ...(unread ? { unread } : {}), field, accountHelp: mod.meta.secret?.accountHelp ?? null } };
      }
      case "limits":
        return { code: 0, out: { ...head, ...(await mod.limits()) } };
      case "quotas":
        return { code: 0, out: { ...head, ...(await mod.quotas()) } };
      case "repository": {
        if (flags.repo !== undefined) {
          if (flags["same-as"] !== undefined || flags.named !== undefined) throw new ProviderError(EXIT.ERROR, "--same-as and --named compare a folder with a project: they go with --project-dir, not --repo. Nothing was read.");
          const named = await targetRepository(st, flags);
          return { code: 0, out: { ...head, foundVia: named.foundVia, ...(await mod.repository(named.repo)) } };
        }
        const { repo, foundVia } = projectRepository(st);
        const read = await mod.repository(repo);
        if (flags["same-as"] === undefined && flags.named === undefined) return { code: 0, out: { ...head, foundVia, ...read } };
        if (flags["same-as"] !== undefined && flags.named !== undefined) throw new ProviderError(EXIT.ERROR, "--same-as or --named, not both. Nothing was read.");
        // Another record of the project (an organisation's vault): its repository's address, compared
        // by the one analysis of an address (the same host and path, whatever the form and the case),
        // or only its name when nothing records more. The folder answers for all it says: the
        // repository its manifest declares AND the one it pushes to, when it has an origin. A folder
        // that pushes elsewhere is not that project's, whatever its manifest declares: its code, its
        // schema, are the other repository's.
        // The project's repository under the name the forge gives it today (revue finale 5.2): a
        // manifest written before the repository moved names its former one, which the forge still
        // answers under. A folder that pushes to a repository with no link to it stays refused: the
        // forge gives the declared repository's own name.
        const current = typeof read?.repo === "string" && read.repo.includes("/") ? read.repo : repo;
        const origin = remoteOf(st.projectDir);
        const host = (foundVia === "origin" ? origin?.host : null) ?? (mod.meta.hosts ?? [])[0] ?? null;
        const own = host ? { host, path: current } : null;
        const consistent = Boolean(own) && (!origin || sameRepository(origin, own));
        const pushesTo = origin ? `${origin.host}/${origin.path}` : null;
        if (flags.named !== undefined) {
          // Where the harness knows the organisation's account, its projects live in its own space
          // (rule 12): a name designates the repository of that name there, and nowhere else.
          const home = typeof mod.homeAccount === "function" ? await mod.homeAccount() : null;
          const owner = current.split("/").slice(0, -1).join("/");
          const inHome = !home || owner.toLowerCase() === String(home).toLowerCase();
          const named = consistent && inHome && current.split("/").pop().toLowerCase() === String(flags.named).toLowerCase();
          return { code: 0, out: { ...head, foundVia, ...read, named, pushesTo } };
        }
        const sameAs = consistent && sameRepository(String(flags["same-as"]), own);
        return { code: 0, out: { ...head, foundVia, ...read, sameAs, pushesTo } };
      }
      case "collaborators": {
        const { repo } = await targetRepository(st, flags);
        const [people, me, roles] = await Promise.all([mod.collaborators(repo), mod.signedInAccount(), typeof mod.roles === "function" ? mod.roles(repo) : null]);
        // roles: null when the forge gives every collaborator the same right on this repository.
        return { code: 0, out: { ...head, repo, me: me.login, roles, collaborators: people } };
      }
      case "invite": {
        const who = login();
        const { repo } = await targetRepository(st, flags);
        return { code: 0, out: { ...head, repo, login: who, ...(await mod.addCollaborator(repo, who, flags.role ? { role: flags.role } : {})) } };
      }
      case "remove": {
        const who = login();
        const { repo } = await targetRepository(st, flags);
        const me = (await mod.signedInAccount()).login;
        if (me && me.toLowerCase() === who.toLowerCase()) throw new ProviderError(EXIT.ERROR, `${who} is the account signed in here: a person never removes their own access. Nothing was changed.`);
        return { code: 0, out: { ...head, repo, login: who, ...(await mod.removeCollaborator(repo, who)) } };
      }
      case "secrets": {
        // Names only (rule 2): a value never comes back from the forge. A list that could not be
        // read is an error, never an empty one (rule 4).
        const { repo } = await targetRepository(st, flags);
        return { code: 0, out: { ...head, repo, names: [...(await mod.secretNames(repo))].sort() } };
      }
      case "snapshot":
        return { code: 0, out: { ...head, ...(await snapshotOf(st)) } };
      case "branch": {
        const { repo } = await targetRepository(st, flags);
        const name = flags.name ?? (await mod.repository(repo)).defaultBranch;
        if (!BRANCH.test(String(name))) throw new ProviderError(EXIT.ERROR, "--name takes a branch's name. Nothing was read.");
        const b = await mod.branch(repo, name);
        if (!b) throw new ProviderError(EXIT.NOT_FOUND, `${repo} has no branch ${name}.`);
        return { code: 0, out: { ...head, repo, branch: name, default: flags.name === undefined, sha: b.sha } };
      }
      case "merge-request": {
        const headBranch = String(flags.head ?? "");
        if (!BRANCH.test(headBranch)) throw new ProviderError(EXIT.ERROR, "merge-request --head <the branch to merge>. Nothing was changed.");
        const { repo } = await targetRepository(st, flags);
        const base = (await mod.repository(repo)).defaultBranch;
        if (headBranch === base) throw new ProviderError(EXIT.ERROR, `${headBranch} is the default branch itself: there is nothing to merge into it. Nothing was changed.`);
        const found = await mod.findMergeRequest(repo, { head: headBranch, base });
        if (found) return { code: 0, out: { ...head, repo, base, head: headBranch, created: false, ...found } };
        if (!flags.title) throw new ProviderError(EXIT.ERROR, `No open request merges ${headBranch} into ${base}: give it a --title to open one. Nothing was changed.`);
        const opened = await mod.openMergeRequest(repo, { head: headBranch, base, title: String(flags.title), body: String(flags.body ?? "") });
        return { code: 0, out: { ...head, repo, base, head: headBranch, created: true, ...opened } };
      }
      case "merge": {
        // The request named by its branch, or by its number (the one a list showed): either way one
        // that merges into the default branch, read at the forge.
        if ((flags.head === undefined) === (flags.id === undefined)) throw new ProviderError(EXIT.ERROR, "merge --head <the branch whose request is merged> or --id <its number>, one of them. Nothing was changed.");
        const headBranch = flags.head === undefined ? null : String(flags.head);
        if (headBranch !== null && !BRANCH.test(headBranch)) throw new ProviderError(EXIT.ERROR, "merge --head <the branch whose request is merged>. Nothing was changed.");
        const id = flags.id === undefined ? null : String(flags.id);
        if (id !== null && !REQUEST_ID.test(id)) throw new ProviderError(EXIT.ERROR, "merge --id <the request's number>. Nothing was changed.");
        const { repo } = await targetRepository(st, flags);
        const base = (await mod.repository(repo)).defaultBranch;
        let found;
        if (id !== null) {
          if (typeof mod.mergeRequests !== "function") throw new ProviderError(EXIT.UNSUPPORTED, `${st.displayName} cannot list its requests here: name the request by its branch (--head). Nothing was merged.`);
          found = (await mod.mergeRequests(repo, { base })).find((m) => m.id === id) ?? null;
          if (!found) throw new ProviderError(EXIT.NOT_FOUND, `No open request ${id} merges into ${base}. Nothing was merged.`);
        } else {
          found = await mod.findMergeRequest(repo, { head: headBranch, base });
          if (!found) throw new ProviderError(EXIT.NOT_FOUND, `No open request merges ${headBranch} into ${base}. Nothing was merged.`);
        }
        // The merge commit is what production builds: THE deployment that follows is that commit's.
        const merged = await mod.mergeMergeRequest(repo, found.id);
        return { code: 0, out: { ...head, repo, base, head: headBranch ?? found.head ?? null, id: found.id, url: found.url, sha: merged.sha } };
      }
      case "repositories": {
        // The projects of the organisation (the administrator's harness), else of the account signed
        // in: every page, an archived repository and the harness's own (its clock's watch) left out.
        // A listing that failed is an error, never "no project" (rule 4).
        const home = typeof mod.homeAccount === "function" ? await mod.homeAccount() : null;
        const owner = home ?? (await mod.signedInAccount()).login;
        if (!owner) throw new ProviderError(EXIT.NOT_CONFIGURED, `No account is signed in to ${st.displayName} on this machine: nothing to list.`);
        const own = new Set(harnessRepositories(mod).map((n) => n.toLowerCase()));
        const listed = (await mod.listRepositories(owner)).filter((r) => !r.archived && !own.has(String(r.repo).split("/").pop().toLowerCase()));
        return { code: 0, out: { ...head, owner, repositories: listed.map((r) => ({ name: String(r.repo).split("/").pop(), repo: r.repo, defaultBranch: r.defaultBranch, private: r.private })) } };
      }
      case "clone": {
        // A working copy of the repository, cloned with this harness's identity (gitAccess: the
        // organisation's key in git's environment for the administrator, the machine's own sign-in
        // otherwise), from the address the forge gives (rule 5), into an empty folder.
        const to = String(flags.to ?? "");
        if (!to) throw new ProviderError(EXIT.ERROR, "clone --to <an empty folder>. Nothing was cloned.");
        if (existsSync(to) && readdirSync(to).length) throw new ProviderError(EXIT.ERROR, `${to} is not empty: a clone goes into an empty folder. Nothing was cloned.`);
        const depth = flags.depth === undefined ? null : Number(flags.depth);
        if (depth !== null && (!Number.isInteger(depth) || depth < 1 || depth > 100000)) throw new ProviderError(EXIT.ERROR, "--depth takes a number of commits. Nothing was cloned.");
        const { repo } = await targetRepository(st, flags);
        const read = await mod.repository(repo);
        if (!read.remote) throw new ProviderError(EXIT.ERROR, `${st.displayName} gave no address to clone ${repo} from. Nothing was cloned.`);
        const access = typeof mod.gitAccess === "function" ? await mod.gitAccess() : { env: {} };
        const done = git(["clone", ...(depth ? ["--depth", String(depth)] : []), "--", read.remote, to], { access });
        if (done.code !== 0) throw new ProviderError(EXIT.ERROR, `${repo} could not be cloned (${gitSaid(done.err)}). Nothing was kept.`);
        const at = git(["rev-parse", "HEAD"], { cwd: to }).out.trim();
        return { code: 0, out: { ...head, repo, dir: resolvePath(to), defaultBranch: read.defaultBranch, sha: COMMIT.test(at) ? at : null } };
      }
      case "push": {
        // What a working copy holds, sent to the repository with this harness's identity: to its
        // default branch read at the forge unless --branch says (pushing to the default branch
        // publishes: the guard asks). A branch that moved meanwhile is caught up first (rebased);
        // changes that collide are said, nothing is pushed. Read back: the forge shows THIS commit.
        const dir = String(flags.dir ?? "");
        if (!dir || !existsSync(dir)) throw new ProviderError(EXIT.ERROR, "push --dir <the working copy to send>. Nothing was pushed.");
        const { repo } = await targetRepository(st, flags);
        const read = await mod.repository(repo);
        const branch = flags.branch === undefined ? read.defaultBranch : String(flags.branch);
        if (!BRANCH.test(String(branch))) throw new ProviderError(EXIT.ERROR, "--branch takes a branch's name. Nothing was pushed.");
        // The folder pushes to THAT repository (rule 1): the address the forge gave, or the same
        // repository by the contract's one analysis.
        const origin = git(["remote", "get-url", "origin"], { cwd: dir }).out.trim();
        const host = (mod.meta.hosts ?? [])[0] ?? null;
        if (!origin || !(origin === read.remote || (host && sameRepository(origin, { host, path: repo })))) {
          throw new ProviderError(EXIT.ERROR, `${dir} does not push to ${repo} (its origin: ${origin || "none"}). Nothing was pushed.`);
        }
        if (!COMMIT.test(git(["rev-parse", "HEAD"], { cwd: dir }).out.trim())) throw new ProviderError(EXIT.ERROR, `${dir} holds no commit to send. Nothing was pushed.`);
        const access = typeof mod.gitAccess === "function" ? await mod.gitAccess() : { env: {} };
        const send = () => git(["push", "origin", `HEAD:refs/heads/${branch}`], { cwd: dir, access });
        let sent = send();
        let rebased = false;
        if (sent.code !== 0 && /\b(rejected|fetch first|non-fast-forward)\b/i.test(sent.err)) {
          // The branch moved since the clone (someone published): catch up, then send again, once.
          const caught = git(["pull", "--rebase", "origin", branch], { cwd: dir, access });
          if (caught.code !== 0) {
            const collide = git(["diff", "--name-only", "--diff-filter=U"], { cwd: dir }).out.split(/\r?\n/).filter(Boolean);
            git(["rebase", "--abort"], { cwd: dir });
            throw new ProviderError(EXIT.ERROR, `${branch} moved on ${repo} since the clone, and the changes collide${collide.length ? ` (${collide.join(", ")})` : ""} (${gitSaid(caught.err)}). Nothing was pushed; the working copy is as it was.`);
          }
          rebased = true;
          sent = send();
        }
        if (sent.code !== 0) throw new ProviderError(EXIT.ERROR, `${repo} refused the push (${gitSaid(sent.err)}). Nothing was pushed.`);
        const local = git(["rev-parse", "HEAD"], { cwd: dir }).out.trim();
        const shown = await mod.branch(repo, branch);
        if (shown?.sha !== local) throw new ProviderError(EXIT.ERROR, `The push was accepted, and ${repo} does not show ${local.slice(0, 7)} on ${branch}: not said pushed.`);
        return { code: 0, out: { ...head, repo, branch, default: branch === read.defaultBranch, sha: local, rebased } };
      }
      case "archive": {
        const { repo } = await targetRepository(st, flags);
        const now = await mod.repository(repo);
        if (now.archived) return { code: 0, out: { ...head, repo, archived: true, already: true, removedSecrets: [], pausedAutomations: [] } };
        // What runs by itself in a repository nobody pushes to any more: its automations on a
        // schedule. The forge's documentation does not say that an archive stops them (read on
        // 09/10/2026), and an archived repository is read-only: they are paused first, each read
        // back, and named, for a reactivation to resume them. Without their secrets, removed next,
        // each run would fail and write to whoever set it up.
        // null: this forge cannot list them here, said with its procedure, never "none" (rule 4).
        // A forge whose archive stops them by itself (and whose unarchive resumes them) has nothing
        // to pause first: said so (`schedulesStopped`).
        let paused = null;
        if (mod.meta.archiveStopsSchedules === true) paused = [];
        else if (typeof mod.scheduledAutomations === "function") {
          paused = [];
          for (const a of await mod.scheduledAutomations(repo)) {
            if (a.state !== "active") continue;
            const back = await mod.setAutomationEnabled(repo, a.path, false);
            if (back?.enabled !== false) throw new ProviderError(EXIT.ERROR, `${a.path} still runs on ${repo}: it was not archived. Retry: what is paused stays paused.`);
            paused.push(a.path);
          }
        }
        // A21: the secrets of an archived repository stay valid wherever they were issued, and
        // nothing reads them any more. They go first (an archived repository is read-only), each
        // removal read back: a secret still listed stops the archive, retried as it is.
        const names = [...(await mod.secretNames(repo))].sort();
        for (const name of names) await mod.deleteSecret(repo, name);
        const left = [...(await mod.secretNames(repo))];
        if (left.length) throw new ProviderError(EXIT.ERROR, `${left.join(", ")} still on ${repo}: it was not archived. Retry: what is gone stays gone.`);
        // Archived, never deleted (the repository's history is the organisation's): read back by the module.
        return { code: 0, out: { ...head, repo, ...(await mod.archiveRepository(repo)), removedSecrets: names, pausedAutomations: paused, ...(mod.meta.archiveStopsSchedules === true ? { schedulesStopped: "by-archive" } : {}), ...(paused === null ? { automationsProcedure: mod.meta.unsupported?.scheduledAutomations ?? null } : {}) } };
      }
      case "transfer": {
        // Rule 12: a project that enters the organisation, or leaves it. Named in full, never taken
        // from a folder: the repository may be a person's own, outside any project's manifest. An
        // account is one name, or, at a forge whose accounts nest (meta.nestedOwners: a group's
        // subgroups), a path of names.
        const nests = mod.meta?.nestedOwners === true;
        const ownerOk = (path) => {
          const parts = String(path).split("/");
          return (nests || parts.length === 1) && parts.every((s) => LOGIN.test(s));
        };
        const m = /^(.+)\/([^/\s]+)$/.exec(String(flags.from ?? ""));
        if (!m || !ownerOk(m[1]) || !REPO_NAME.test(m[2])) throw new ProviderError(EXIT.ERROR, "--from takes a repository named in full: <account>/<name>. Nothing was moved.");
        const to = String(flags.to ?? "");
        if (!ownerOk(to)) throw new ProviderError(EXIT.ERROR, `--to takes the account the repository goes to, at ${st.displayName}. Nothing was moved.`);
        if (typeof mod.transferRepository !== "function") throw unsupported(st.provider, "transferRepository", mod.meta.unsupported?.transferRepository ?? null);
        const from = `${m[1]}/${m[2]}`;
        const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
        if (harnessRepositories(mod).some((n) => same(n, m[2]))) throw new ProviderError(EXIT.ERROR, `${m[2]} is a repository the harness keeps for itself (its clock's watch), never a project. Nothing was moved.`);
        const home = typeof mod.homeAccount === "function" ? await mod.homeAccount() : null;
        // Inside the organisation: its own account, or, where accounts nest, one of its groups.
        const within = (path) => same(path, home) || (nests && String(path).toLowerCase().startsWith(`${String(home).toLowerCase()}/`));
        if (home && !within(to) && !within(m[1])) throw new ProviderError(EXIT.ERROR, `A transfer moves a project into the organisation (${home}) or out of it: ${from} to ${to} does neither. Nothing was moved.`);
        // A24: a repository of a person's account enters the organisation moved by that person,
        // signed in on this machine (--own-account), never with the organisation's key: that key is
        // an administrator's, not necessarily the person's the repository belongs to.
        if (st.identity === "organisation" && home && within(to) && !within(m[1])) {
          throw new ProviderError(EXIT.ERROR, `${from} belongs to a person's account: it enters the organisation moved by that person, signed in on this machine (--own-account), never with the organisation's key. Nothing was moved.`);
        }
        // Read first: a repository already moved answers under its new owner (a transfer asked again).
        // An absence is said (4), never taken for a transfer already made: the receiving account may
        // hold another repository of that name.
        const now = await mod.repository(from);
        // Its owner read in full: a group's subgroup is not the group.
        if (same(now.repo.split("/").slice(0, -1).join("/"), to)) return { code: 0, out: { ...head, from, to, repo: now.repo, state: "already-there", url: now.url ?? null, remote: now.remote ?? null } };
        // A repository of that name already in the receiving account is another project: the forge
        // would refuse the move, said here in clear words before anything is asked. The old name of
        // THIS repository (moved away earlier, coming back) answers with this repository itself:
        // that one is no other project.
        const target = `${to}/${now.repo.split("/").pop()}`;
        let taken = null;
        try {
          taken = await mod.repository(target);
        } catch (e) {
          if (e?.code !== EXIT.NOT_FOUND) throw e;
        }
        if (taken && !same(taken.repo, now.repo)) throw new ProviderError(EXIT.ERROR, `${taken.repo} already exists, distinct from ${now.repo}: a repository cannot take its place. Nothing was moved: tell the organisation's administrator.`);
        const moved = await mod.transferRepository(now.repo, { to });
        // Where the folders that push to it now point: read at the forge, never composed (the
        // forge redirects the old address; the harness rewrites it anyway). A read that fails
        // after the move leaves them unknown, the move stands.
        const there = moved.state === "transferred" ? await mod.repository(moved.repo).catch(() => null) : null;
        // Moved in by the person: the organisation's key, which the next gestures act with, reads it.
        const seen = ownAccount && moved.state === "transferred" && home && within(to) ? await organisationSees(moved.repo, flags["project-dir"] ?? process.cwd()) : undefined;
        const late = seen === false ? { note: `The organisation's key does not read ${moved.repo} yet: the forge is still giving the organisation its rights on it. Wait a minute before the next step, which reads it with that key; until then, an "absent" is no absence.` } : {};
        return { code: 0, out: { ...head, from, to, ...moved, url: there?.url ?? null, remote: there?.remote ?? null, ...(seen === undefined ? {} : { organisationSees: seen }), ...late } };
      }
      case "merge-requests": {
        if (typeof mod.mergeRequests !== "function") throw new ProviderError(EXIT.UNSUPPORTED, `${st.displayName} cannot list its requests here.`);
        const { repo } = await targetRepository(st, flags);
        const base = (await mod.repository(repo)).defaultBranch;
        return { code: 0, out: { ...head, repo, base, requests: await mod.mergeRequests(repo, { base }) } };
      }
      case "create-branch": {
        const name = String(flags.name ?? "");
        if (!BRANCH.test(name)) throw new ProviderError(EXIT.ERROR, "create-branch --name <the branch>. Nothing was created.");
        const { repo } = await targetRepository(st, flags);
        // From the default branch the forge names (rule 5), unless the person names another.
        const from = flags.from === undefined ? (await mod.repository(repo)).defaultBranch : String(flags.from);
        if (!BRANCH.test(from) || from === name) throw new ProviderError(EXIT.ERROR, "--from takes the branch the new one starts from, another one. Nothing was created.");
        return { code: 0, out: { ...head, repo, branch: name, from, ...(await mod.createBranch(repo, name, { from })) } };
      }
      case "delete-branch": {
        const name = String(flags.name ?? "");
        if (!BRANCH.test(name)) throw new ProviderError(EXIT.ERROR, "delete-branch --name <the branch>. Nothing was deleted.");
        const keepAs = flags["keep-as"] === undefined ? null : String(flags["keep-as"]);
        if (keepAs !== null && !BRANCH.test(keepAs)) throw new ProviderError(EXIT.ERROR, "--keep-as takes a tag's name. Nothing was deleted.");
        const { repo } = await targetRepository(st, flags);
        const main = (await mod.repository(repo)).defaultBranch;
        if (name === main) throw new ProviderError(EXIT.ERROR, `${name} is the default branch of ${repo}: never deleted.`);
        const at = await mod.branch(repo, name);
        if (!at) return { code: 0, out: { ...head, repo, branch: name, deleted: false, absent: true } };
        // A comparison that failed throws: never "nothing ahead" (rule 4).
        const { ahead } = await mod.compareBranches(repo, main, name);
        let kept = null;
        if (ahead > 0) {
          if (keepAs === null) throw new ProviderError(EXIT.ERROR, `${name} holds ${ahead} commit(s) ${main} does not: give it --keep-as <tag> to keep them before it goes (rule 7). Nothing was deleted.`);
          // Set and read back at the branch's last commit; the module refuses the deletion otherwise.
          await mod.tag(repo, keepAs, at.sha);
          kept = keepAs;
        }
        return { code: 0, out: { ...head, repo, branch: name, sha: at.sha, ahead, kept, ...(await mod.deleteBranch(repo, name, { keptAs: kept })) } };
      }
      case "members": {
        const owner = await organisation();
        const everyone = await mod.members(owner);
        return {
          code: 0,
          out: {
            ...head,
            owner,
            members: everyone.filter((m) => !m.pending).map(({ login: l, role }) => ({ login: l, role })),
            invitations: everyone.filter((m) => m.pending).map((m) => ({ id: m.invitation ?? null, login: m.login ?? null, email: m.email ?? null, role: m.role })),
          },
        };
      }
      case "invite-member": {
        if ((flags.login === undefined) === (flags.email === undefined)) throw new ProviderError(EXIT.ERROR, "invite-member --login <account> or --email <address>, one of them. Nothing was sent.");
        const role = String(flags.role ?? "member");
        if (!["member", "admin"].includes(role)) throw new ProviderError(EXIT.ERROR, "--role takes member or admin. Nothing was sent.");
        const email = flags.email === undefined ? null : String(flags.email);
        if (email !== null && !EMAIL.test(email)) throw new ProviderError(EXIT.ERROR, "--email takes an address. Nothing was sent.");
        const who = email === null ? login() : null;
        const owner = await organisation();
        // Read first: someone already there, or already waited for, is not invited twice.
        const everyone = await mod.members(owner);
        const same = (m) => (who ? String(m.login ?? "").toLowerCase() === who.toLowerCase() : String(m.email ?? "").toLowerCase() === email.toLowerCase());
        const there = everyone.find(same);
        const named = who ? { login: who } : { email };
        if (there && !there.pending) return { code: 0, out: { ...head, owner, ...named, state: "member", role: there.role } };
        if (there) return { code: 0, out: { ...head, owner, ...named, state: "invited", id: there.invitation ?? null, already: true } };
        // An address the forge lists no member by (its members carry none): the module says a
        // person already there (`member`), or an account that joined at once (`added`) (revue
        // finale 5.7).
        const sent = await mod.inviteMember(owner, { ...named, role });
        return { code: 0, out: { ...head, owner, ...named, role, ...sent, already: sent.state === "member" } };
      }
      case "remove-member": {
        const who = login();
        const owner = await organisation();
        const me = (await mod.signedInAccount()).login;
        if (me && me.toLowerCase() === who.toLowerCase()) throw new ProviderError(EXIT.ERROR, `${who} is the account the organisation's key acts as: without it, the harness can no longer reach the organisation. Nothing was changed.`);
        const everyone = await mod.members(owner);
        const there = everyone.find((m) => !m.pending && String(m.login ?? "").toLowerCase() === who.toLowerCase());
        if (!there) {
          const waited = everyone.some((m) => m.pending && String(m.login ?? "").toLowerCase() === who.toLowerCase());
          throw new ProviderError(EXIT.NOT_FOUND, `${who} is no member of ${owner}${waited ? " (an invitation waits for them: cancel it instead)" : ""}. Nothing was changed.`);
        }
        return { code: 0, out: { ...head, owner, login: there.login, ...(await mod.removeMember(owner, there.login)) } };
      }
      case "member-role": {
        const who = login();
        const role = String(flags.role ?? "");
        if (!["admin", "member"].includes(role)) throw new ProviderError(EXIT.ERROR, "member-role --login <account> --role admin|member. Nothing was changed.");
        const owner = await organisation();
        const everyone = await mod.members(owner);
        const there = everyone.find((m) => !m.pending && String(m.login ?? "").toLowerCase() === who.toLowerCase());
        if (!there) throw new ProviderError(EXIT.NOT_FOUND, `${who} is no member of ${owner}: a role is given to a member. Nothing was changed.`);
        if (there.role === role) return { code: 0, out: { ...head, owner, login: there.login, role, changed: false } };
        if (role === "member") {
          const me = (await mod.signedInAccount()).login;
          if (me && me.toLowerCase() === who.toLowerCase()) throw new ProviderError(EXIT.ERROR, `${who} is the account the organisation's key acts as: it stays an administrator, or the harness can no longer manage the organisation. Nothing was changed.`);
          if (everyone.filter((m) => !m.pending && m.role === "admin").length <= 1) throw new ProviderError(EXIT.ERROR, `${who} is the last administrator of ${owner}. Nothing was changed.`);
        }
        return { code: 0, out: { ...head, owner, login: there.login, ...(await mod.setMemberRole(owner, there.login, role)), changed: true } };
      }
      case "may-publish": {
        const { repo } = await targetRepository(st, flags);
        // `may: null`: it could not be read; the deployment's own gate decides then (rule 8).
        return { code: 0, out: { ...head, repo, ...(await mod.mayPublish(repo)) } };
      }
      case "deployment": {
        const sha = String(flags.sha ?? "");
        if (!COMMIT.test(sha)) throw new ProviderError(EXIT.ERROR, "deployment --sha <the commit, in full>: THIS deployment is a commit's, never the latest one.");
        const environment = flags.environment ?? "production";
        if (!["production", "preview"].includes(environment)) throw new ProviderError(EXIT.ERROR, "--environment takes production or preview.");
        const timeoutSeconds = flags.timeout === undefined ? 900 : Number(flags.timeout);
        if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 0 || timeoutSeconds > 3600) throw new ProviderError(EXIT.ERROR, "--timeout takes a number of seconds, 0 to 3600.");
        const markers = markerNames(flags.markers);
        const { repo } = await targetRepository(st, flags);
        const end = await mod.waitDeployment(repo, { sha, environment, timeoutSeconds });
        // A run that ended, read again for what its scripts printed when asked.
        const withMarkers = markers.length && end.id && end.state !== "timeout" ? await mod.runResult(repo, end.id, { markers }) : end;
        return { code: 0, out: { ...head, repo, environment, ...withMarkers } };
      }
      case "rerun": {
        const id = String(flags.id ?? "");
        if (!RUN_ID.test(id)) throw new ProviderError(EXIT.ERROR, "rerun --id <the run>: THAT run, never the latest. Nothing was started.");
        const { repo } = await targetRepository(st, flags);
        return { code: 0, out: { ...head, repo, ...(await mod.rerun(repo, id)) } };
      }
      case "wait-run": {
        const id = String(flags.id ?? "");
        if (!RUN_ID.test(id)) throw new ProviderError(EXIT.ERROR, "wait-run --id <the run>: THAT run, never the latest.");
        const timeoutSeconds = flags.timeout === undefined ? 900 : Number(flags.timeout);
        if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 0 || timeoutSeconds > 3600) throw new ProviderError(EXIT.ERROR, "--timeout takes a number of seconds, 0 to 3600.");
        // The attempt a relaunch gave back: its end, never the end of the attempt it replaced.
        if (flags.attempt !== undefined && !ATTEMPT.test(String(flags.attempt))) throw new ProviderError(EXIT.ERROR, "--attempt takes the number rerun gave back.");
        const attempt = flags.attempt === undefined ? undefined : Number(flags.attempt);
        const { repo } = await targetRepository(st, flags);
        return { code: 0, out: { ...head, repo, ...(await mod.waitRun(repo, id, { timeoutSeconds, ...(attempt === undefined ? {} : { attempt }) })) } };
      }
      case "set-secret": {
        const name = String(flags.name ?? "");
        if (!SECRET.test(name)) throw new ProviderError(EXIT.ERROR, "set-secret --name <NAME>: an uppercase name (letters, digits, _), the value on the standard input. Nothing was changed.");
        const value = valueIn({ stdin });
        if (!value.trim()) throw new ProviderError(EXIT.ERROR, `No value on the standard input: ${name} was not written.`);
        const { repo } = await targetRepository(st, flags);
        // Read first: a list that cannot be read stops everything, nothing is written blind.
        const before = await mod.secretNames(repo);
        // The module reads the name back once written: an accepted write that is not listed throws.
        await mod.setSecret(repo, name, value);
        return { code: 0, out: { ...head, repo, name, set: true, replaced: before.has(name) } };
      }
      case "delete-secret": {
        // A secret a repository carries from before: a transfer keeps a repository's secrets (lot 7,
        // 4d, C13), a key of a person's account among them. Removed, then read back gone.
        const name = String(flags.name ?? "");
        if (!SECRET.test(name)) throw new ProviderError(EXIT.ERROR, "delete-secret --name <NAME>: an uppercase name (letters, digits, _). Nothing was removed.");
        const { repo } = await targetRepository(st, flags);
        // Read first: a list that cannot be read stops everything, nothing is removed blind (rule 4).
        const before = await mod.secretNames(repo);
        if (!before.has(name)) return { code: 0, out: { ...head, repo, name, removed: false, absent: true } };
        await mod.deleteSecret(repo, name);
        if ((await mod.secretNames(repo)).has(name)) {
          throw new ProviderError(EXIT.ERROR, `${name} is still listed on ${repo} after its removal was accepted: not said removed. Run the same command again.`);
        }
        return { code: 0, out: { ...head, repo, name, removed: true } };
      }
      case "delete-repository": {
        // Rule 13 of the forge's contract, the second time of an organisation's project's deletion
        // (amendment of 30/11/2026; the verb, decision of the author of 01/12/2026). The skill asks
        // the second yes and its own double confirmation; here, everything that can be read is.
        const full = String(flags.repo ?? "");
        if (!isRepositoryPath(full)) throw new ProviderError(EXIT.ERROR, "delete-repository --repo <account>/<name>: the repository's full name, as the forge gave it at the archiving, read and never composed. Nothing was deleted.");
        const name = full.slice(full.lastIndexOf("/") + 1);
        const owner = full.slice(0, full.lastIndexOf("/"));
        if (flags.confirm !== name) throw new ProviderError(EXIT.ERROR, `The repository's exact name must be repeated (--confirm ${name}): nothing was deleted.`);
        const home = typeof mod.homeAccount === "function" ? await mod.homeAccount() : null;
        if (!home) throw new ProviderError(EXIT.ERROR, "delete-repository deletes a repository of an organisation, at the second time of its project's deletion: this harness knows no organisation's account. A person's repository is deleted by /delete-project, designated by the project's manifest. Nothing was deleted.");
        if (owner.toLowerCase() !== String(home).toLowerCase()) throw new ProviderError(EXIT.ERROR, `${full} is not in the organisation's own space (${home}): the harness deletes none other. Nothing was deleted.`);
        if (typeof mod.deletionRight !== "function" || typeof mod.deleteRepository !== "function") {
          throw unsupported(st.provider, "deleteRepository", mod.meta.unsupported?.deleteRepository ?? null);
        }
        const now = await mod.repository(full);
        if (now?.pendingDeletion) return { code: 0, out: { ...head, repo: now.repo ?? full, deleted: false, pending: true, ...(now.pendingDeletion.until ? { until: now.pendingDeletion.until } : {}) } };
        if (typeof now?.repo === "string" && now.repo.toLowerCase() !== full.toLowerCase()) throw new ProviderError(EXIT.ERROR, `The forge names it ${now.repo}: not the repository designated. Nothing was deleted.`);
        if (now?.archived !== true) throw new ProviderError(EXIT.ERROR, `${full} is not archived: an organisation's repository is archived first (archive), and deleted only at the second time of its project's deletion. Nothing was deleted.`);
        let right;
        try {
          right = (await mod.deletionRight(full)) ?? { ok: null, reason: "the forge's module said nothing" };
        } catch (e) {
          right = { ok: null, reason: String(e?.message ?? e).slice(0, 300) };
        }
        if (right.ok !== true) {
          return { code: EXIT.ERROR, out: { ok: false, ...head, repo: full, deleted: false, right, error: `${right.reason ?? (right.ok === false ? "no right to delete it" : "the right to delete it could not be read")}: nothing was asked of ${st.displayName}.` } };
        }
        const done = await mod.deleteRepository(full);
        return { code: 0, out: { ...head, repo: done?.repo ?? full, deleted: true, state: done?.state ?? "deleted", ...(done?.until ? { until: done.until } : {}), ...(right.giveBack ? { giveBack: right.giveBack } : {}) } };
      }
      default:
        throw new ProviderError(EXIT.ERROR, "Usage: forge.mjs automations|tests-automation|status|git-sign-in|set-git-sign-in|requirements|tool|home|repository|collaborators|invite|remove|limits|quotas|secrets|set-secret|delete-secret|snapshot|branch|merge-request|merge|merge-requests|create-branch|delete-branch|archive|transfer|clone|push|repositories|may-publish|deployment|rerun|wait-run [--project-dir <dir> | --repo <name>], or members|invite-member|remove-member|member-role|delete-repository (each verb's own flags: see the head of this file)");
    }
  } catch (e) {
    const code = typeof e?.code === "number" ? e.code : EXIT.ERROR;
    return { code, out: { ok: false, error: String(e?.message ?? e), ...(e?.procedure ? { procedure: e.procedure } : {}) } };
  }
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

const isMain = launchedDirectly();
if (isMain) {
  const { code, out } = await runCli(process.argv.slice(2));
  // One value asked for a script of the shell (tool --field) goes out as text; the rest as JSON.
  process.stdout.write(`${typeof out === "string" ? out : JSON.stringify(out)}\n`);
  // exitCode, not exit(): on Windows, exiting within milliseconds of an HTTPS response trips
  // a libuv assertion and the process reports 127 instead of its real code.
  process.exitCode = code;
}
