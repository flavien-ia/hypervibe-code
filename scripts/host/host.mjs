#!/usr/bin/env node
// host.mjs - The host facade: where a project's SITE runs, whichever provider runs it.
//
// The module is the one chosen for the project (scripts/stack/resolve.mjs, capability
// "host"), configured here with the credential it declares, found where this harness keeps
// it (credentials.mjs). Skills and scripts never name a provider: they call this file.
//
// The site is designated as rule 5 of the contract says: by what the project's manifest
// recorded (its identifier and its space), else by the link the host's own tool left in the
// project folder (the module's `localLink`), else by an exact name given with --name, and
// then only to FIND it. Never by a name that merely resembles the project's. A site the caller
// found just before (`sites`) is designated by its identifier, --site <id> [--space <space>], on
// any command that acts on a site, whatever the folder's manifest records: an administrator acts
// on the organisation's sites from anywhere.
//
//   node host.mjs providers                         the host modules this harness ships
//   node host.mjs use <provider> --project-dir <d>  the host of THIS project (.hypervibe/stack.json)
//   node host.mjs status   [--project-dir <d>]      provider, signed in or not, account, space
//   node host.mjs requirements                      what the provider needs: the module's setup sheet
//                             (its procedures, by anchor), its command line, the credential, the free
//                             plan's terms, its shared domain (where default addresses live), and the
//                             variables it sets itself in a deployment
//   node host.mjs tool     --os <win32|darwin|linux> [--field <name>]   the host's command line as
//                             /start-hypervibe-code's installers install it, read in its module, no key involved
//   node host.mjs regions | runtime | rules
//   node host.mjs limits   [--project-dir <d>]      the plan and what it allows: the project's site's
//                             own space when it has a site, else the space chosen for new sites
//   node host.mjs scope    [--sites] [--set <space>] the account's space the key acts in; --sites
//                             counts the sites of each space it sees (the organisation's is the one
//                             that holds them); --set records the organisation's space, once checked
//                             against those, where this harness keeps it (6 where each project's
//                             manifest keeps it)
//   node host.mjs sites    [--name <n>[,<variant>]]  the sites the key sees, in the chosen space
//                             (every space while none is): by exact name, the first one that exists
//   node host.mjs find     [--name <n>] [--project-dir <d>]            the project's site
//   node host.mjs create   --name <n> [--region <r>] [--project-dir <d>]
//                             find or create, recorded in the project's manifest with its region
//   node host.mjs record   [--name <n>] [--project-dir <d>]
//                             an EXISTING site recorded in the manifest. Never creates (4 if absent).
//                             create and record also link the folder for the host's own tool (`link`)
//   node host.mjs link     [--name <n> | --site <id>] [--project-dir <d>]
//                             the project's folder linked to its site, for the host's own tool
//   node host.mjs vars list    [--project-dir <d>]  names, environments, secret or not: never a value
//   node host.mjs vars set     [--environments production,preview] [--project-dir <d>]
//                             KEY=VALUE lines on the STANDARD INPUT, never as arguments (rule 2)
//   node host.mjs vars remove  NAME... [--environments ...] [--project-dir <d>]
//   node host.mjs deploy   (--ref <branch> | --folder <dir>) [--environment production|preview] [--project-dir <d>]
//                             a branch of the linked repository, or, for a site without one, its folder
//   node host.mjs deploy   [--ref <commit|branch>] [--environment production|preview] [--renew-build-key]
//                             at a host that builds the site itself (status says `selfBuild`): ONE
//                             commit of this folder's repository (HEAD by default), built at the host
//                             by a task started from this machine; then `wait --id <the id it gives>`
//   node host.mjs wait     (--sha <sha> | --id <id>) [--environment <e>] [--timeout <seconds>]
//   node host.mjs address  [--environment <e>]      the site's real address, read at the host
//   node host.mjs dashboard                         the site's page in the host's dashboard
//   node host.mjs owns     <url>                    is this address the site's own?
//   node host.mjs retarget --to-origin https://<domain> [--project-dir <d>]
//                             a TEXT on the standard input (a config file, lines of webhooks...):
//                             the site's own addresses on the host's shared domain, read at the
//                             host, repointed to the domain, paths kept. Another site's address is
//                             listed in `others`, never touched
//   node host.mjs connect  [--project-dir <d>]      the site linked to the project's repository (every
//                             push deploys), read back at the host; the procedure when it cannot
//   node host.mjs disconnect [--project-dir <d>]    the site's link to a repository taken off (rule 1:
//                             the CI stays the only path), read back at the host
//   node host.mjs repository-app [--account <a>]    the host's application on the forge, through which
//                             a repository is linked to its site: installed, restricted or missing
//   node host.mjs repository-links [--account <a>]  read only: the sites of the chosen space still linked
//                             to a repository, and what that link does (a host that links none: an empty
//                             list, nothing to do)
//   node host.mjs previews | delete-preview <id>
//   node host.mjs ai-crawlers                   read only: whether the host's own firewall turns AI robots
//                             away from the site (a host with no such rule: not supported, its sheet)
//   node host.mjs domain   attach|status <domain>   the DNS records the host asks for
//   node host.mjs domain   detach <domain>          the domain taken off the site (another site will
//                             carry it), read back at the host; the DNS records are not touched
//   node host.mjs status | sites | find | domain detach ... --own-account
//                             with the key of a person's OWN account (a collaborator's harness: their
//                             former site, before the organisation's carries its address), directly,
//                             never through the forge; nothing else is made with it (not even a
//                             domain's status, which may complete an attachment: decision 2)
//   node host.mjs always-on [--on | --off]           for a site that sleeps when nobody visits it:
//                             one instance of production kept running (--on, billed every month), or
//                             asleep again (--off); read only without either
//   node host.mjs suspend  --confirm <site name>
//   node host.mjs destroy  --confirm <site name>
//   node host.mjs inventory                         the project's site, from its manifest and the host
//   node host.mjs subprocessor [--region <r>] [--apply] [--project-dir <d>]
//                             the privacy registry entry, for the region the manifest recorded
//                             (or --region, for a site about to be created); --apply writes it
//                             into the project's registry, through the registry's own script
//
// Every command prints ONE JSON object on stdout. Exit codes: scripts/stack/contract.mjs
// (0 ok, 1 error, 2 vault closed, 3 session expired, 4 absent, 6 not supported by this
// provider, with its `procedure`, 7 not set up).

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve as resolvePath, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { EXIT, ProviderError, unsupported } from "../stack/contract.mjs";
import { applyEntry } from "../privacy/apply-entry.mjs";
import { loadModule, projectStackFile } from "../stack/resolve.mjs";
import { settledFor } from "../stack/settled.mjs";
import { ENVIRONMENTS, MANAGEMENT, MANIFEST_KIND, VAR_NAME } from "./contract.mjs";
import * as credentials from "./credentials.mjs";
import { manifestExistant } from "../manifest/locate.mjs";
import { parseRemote } from "../forge/contract.mjs";
import { OWN_ACCOUNT_INSTANCE, OWN_ACCOUNT_VERBS, restrictTo } from "../stack/own-account.mjs";
import { everyModule, refuseOwn, sheetIn, sheetOf } from "../stack/modules.mjs";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..");

/** How THIS machine reaches the host for ONE project (decision of the author, 30/11/2026): the
 *  harness says it per project where its credentials.mjs knows how (`reachesHost(dir)`: an
 *  organisation's collaborator who holds, for that project, the key its administrator served), else
 *  once for every project (`REACHES_HOST`), as it always did. "direct" or "forge". */
export const reachesHostFor = (dir = process.cwd()) => (typeof credentials.reachesHost === "function" ? credentials.reachesHost(resolvePath(dir)) : credentials.REACHES_HOST);

/** Whether a site whose host builds it itself is built and deployed from THIS machine for ONE
 *  project (the same decision): per project where credentials.mjs says it (`localSignIn(dir)`),
 *  else once (`LOCAL_SIGN_IN`, the person's own harness). */
export const buildsHereFor = (dir = process.cwd()) => (typeof credentials.localSignIn === "function" ? credentials.localSignIn(resolvePath(dir)) === true : credentials.LOCAL_SIGN_IN === true);

/** The host of one project: its module, configured. `module`, `options`, `source`,
 *  `credential`, `fetchImpl`: recettes only, in-process (never a command line). */
export async function openHost({ projectDir = process.cwd(), module, options, source, credential, fetchImpl, eager = false, ownAccount = false, ownMachine = buildsHereFor(projectDir) } = {}) {
  const dir = resolvePath(projectDir);
  // `ownAccount`: the key of the person's OWN account, for the one gesture made on their former site
  // (an address taken off it), where this harness says where that key is: in an instance of the
  // module of its own, seen through that gesture's verbs (stack/own-account.mjs). Never the sign-in
  // of the host's command line.
  if (ownAccount && typeof credentials.ownAccountCredential !== "function") {
    throw new ProviderError(EXIT.ERROR, "This harness makes no gesture with the key of a person's own account at the host (an organisation's collaborator does, for /transfer-project). Nothing was done.");
  }
  const resolved = module
    ? { provider: module.meta.provider, source: source ?? "injected", options: options ?? {}, module }
    : await loadModule("host", { projectDir: dir, ...(ownAccount ? { instance: OWN_ACCOUNT_INSTANCE } : {}) });
  const mod = resolved.module;
  const read =
    credential ??
    (ownAccount
      ? credentials.ownAccountCredential(mod.meta.secret)
      : credentials.managementCredential(mod.meta.secret, {
          projectDir: dir,
          localLogin: typeof mod.localLogin === "function" ? () => mod.localLogin() : null,
        }));
  // `eager`: read the credential NOW (a synchronous vault read stops the whole process, and a
  // script that sends requests in parallel must not start any before it).
  if (eager) read();
  // What the harness adds under the project's own options (the administrator's: never the
  // machine's command line, the organisation's space by default). A caller that brings its own
  // credential brings its own world: the harness adds nothing, and never opens the vault.
  // Never the organisation's options (its space) for a person's own key: their own space answers.
  const harness = !credential && !ownAccount && typeof credentials.hostOptions === "function" ? credentials.hostOptions(mod.meta.secret, { projectDir: dir }) : {};
  // `eager` reads the harness's default space now too: it may come from the vault as well.
  if (eager && typeof harness.defaultScope === "function") {
    try {
      harness.defaultScope();
    } catch {
      // Said by the verb that needs it, in its own words.
    }
  }
  // `ownMachine`: this is the person's OWN harness (the one that signs in on its machine), as
  // opposed to an organisation's. A host that builds a site by itself (meta.selfBuild) deploys it
  // from this machine only then: an organisation's project deploys through its forge's CI (rule 1),
  // and the module answers there as it always did.
  const fromHere = ownMachine === true && !ownAccount;
  mod.configure({ credential: read, options: { ...harness, ...(resolved.options ?? {}), ownMachine: fromHere }, source: resolved.source, projectDir: dir, fetchImpl });
  const seen = ownAccount ? restrictTo(mod, OWN_ACCOUNT_VERBS.host, { label: mod.meta.displayName }) : mod;
  return { provider: resolved.provider, displayName: mod.meta.displayName, source: resolved.source, dir: resolved.dir ?? null, module: seen, projectDir: dir, ownAccount, selfBuilds: fromHere && Boolean(mod.meta.selfBuild) };
}

// ── the project's manifest ──────────────────────────────────────────────────
/** The site the project's manifest records. `state`: read, absent, unreadable. A site of
 *  another provider is not this one's: a project that moves host keeps both entries until
 *  the old site is destroyed. */
export function manifestApp(st, file = manifestExistant(st.projectDir)) {
  if (!file) return { state: "absent", app: null };
  let m;
  try {
    m = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { state: "unreadable", app: null, file };
  }
  const own = st.module.meta.manifest ?? {};
  for (const r of m.resources || []) {
    if (r.kind === MANIFEST_KIND && (r.provider ?? r.fields?.provider) === st.provider) {
      const f = { ...r, ...(r.fields ?? {}) };
      return { state: "read", file, app: { id: f.id ?? null, name: r.name, scope: f.scope ?? null, region: f.region ?? null }, shared: Boolean(r.shared) };
    }
    if ((own.kinds ?? []).includes(r.kind) && typeof own.appOf === "function") {
      const app = own.appOf(r);
      if (app) return { state: "read", file, app, shared: Boolean(r.shared), legacy: r.kind };
    }
  }
  return { state: "read", file, app: null };
}

/** Records a site in the manifest of `st.projectDir` (kind host-app, its identifier, provider,
 *  space and region), by the manifest's own script. "recorded", or why not. */
export function recordInManifest(st, app, region) {
  const args = [join(SCRIPTS, "manifest", "manifest.mjs"), "add", "--project-dir", st.projectDir, "--kind", MANIFEST_KIND, "--name", app.name, "--added-by", "host"];
  if (app.id) args.push("--id", app.id);
  for (const [k, v] of Object.entries({ provider: st.provider, scope: app.scope, region })) if (v) args.push("--field", `${k}=${v}`);
  const r = spawnSync(process.execPath, args, { encoding: "utf8", windowsHide: true });
  return r.status === 0 ? "recorded" : `not recorded (${(r.stdout || r.stderr || "").trim().slice(0, 200)})`;
}

/** From a git worktree, the same folder in the main checkout, or null anywhere else. The link a
 *  host's own tool writes in a folder is not versioned: a worktree does not carry it, and a
 *  deployment could not be followed from one (a session that works beside another one, 27/09/2026).
 *  `--git-common-dir` names the main repository's .git folder from any worktree, its parent is the
 *  main checkout, and `--show-prefix` says where this folder sits inside the tree (the application
 *  of a monorepo keeps its own link, at the same place in the main checkout). */
export function mainCheckoutOf(dir) {
  const git = (...a) => {
    const r = spawnSync("git", ["rev-parse", ...a], { cwd: dir, encoding: "utf8", timeout: 10000, windowsHide: true });
    return r.error || r.status !== 0 ? null : r.stdout.trim();
  };
  const common = git("--git-common-dir");
  if (!common) return null;
  const main = join(dirname(resolvePath(dir, common)), git("--show-prefix") || "");
  return resolvePath(main) === resolvePath(dir) ? null : main;
}

/**
 * What a deployment of a branch of the repository would serve, against what this machine holds
 * (16/11/2026: two "direct deployments" answered 0 and a valid
 * address while they served the first scaffold of the project, five local commits never pushed).
 * The host builds the branch as the REMOTE has it: the commits of this machine not pushed yet, and
 * the changes not committed, are not online after it. Read with git only, never written: the
 * remote's tip by `ls-remote` (nothing fetched, nothing changed here).
 * @returns {{state: "read", ref: string, remote: string, remoteSha: string, localTip: string|null, head: string|null, branch: string|null, unpushed: string[]|null, uncommitted: number}
 *   | {state: "no-repository"|"unknown"|"not-on-remote", why: string, ref: string, head?: string|null, branch?: string|null}}
 *   `unpushed`: the commits of the local branch the remote does not have, "<short sha> <subject>",
 *   newest first; null when the remote holds commits this machine has not fetched (nothing can be
 *   compared without fetching).
 */
export function localAgainstRemote(projectDir, ref) {
  const git = (...a) => {
    // Never a question in the console: a remote that wants a password answers "unknown" instead.
    const r = spawnSync("git", a, { cwd: projectDir, encoding: "utf8", timeout: 30000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
    return { ok: !r.error && r.status === 0, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
  };
  if (!git("rev-parse", "--is-inside-work-tree").ok) return { state: "no-repository", ref, why: "the project's folder is not a git repository: nothing to compare" };
  const head = git("rev-parse", "HEAD").out || null;
  const branch = git("rev-parse", "--abbrev-ref", "HEAD").out || null;
  const remote = git("config", `branch.${ref}.remote`).out || "origin";
  const ls = git("ls-remote", "--heads", remote, `refs/heads/${ref}`);
  if (!ls.ok) return { state: "unknown", ref, head, branch, why: `the repository's remote (${remote}) could not be read${ls.err ? ` (${ls.err.split("\n")[0].slice(0, 200)})` : ""}` };
  const remoteSha = ls.out.split(/\s+/)[0] || null;
  if (!remoteSha) return { state: "not-on-remote", ref, head, branch, why: `the branch ${ref} is not on the repository's remote (${remote}): nothing of it can be deployed from there` };
  const localTip = branch === ref ? head : git("rev-parse", "--verify", "--quiet", `refs/heads/${ref}`).out || null;
  const known = git("cat-file", "-e", `${remoteSha}^{commit}`).ok;
  let unpushed = [];
  if (localTip && known) unpushed = git("log", "--format=%h %s", `${remoteSha}..${localTip}`).out.split("\n").filter(Boolean);
  else if (localTip && !known) unpushed = null;
  const uncommitted = branch === ref ? git("status", "--porcelain", "--untracked-files=no").out.split("\n").filter(Boolean).length : 0;
  return { state: "read", ref, remote, remoteSha, localTip, head, branch, unpushed, uncommitted };
}

/** The project's site (rule 5). `name`: an exact name, only to find a site nothing records.
 *  A site the manifest or the folder's link designates by its identifier is not read again at
 *  the host (`verify` asks for it): the verb that follows speaks to it by that identifier, and
 *  fails on its own if the site is gone. Found by name, it is always looked up. */
export async function appOf(st, { name, verify = false } = {}) {
  const recorded = manifestApp(st);
  if (recorded.state === "unreadable") {
    throw new ProviderError(EXIT.ERROR, `The project's manifest is unreadable (${recorded.file}): fix it before acting on the site, or the wrong one could answer.`);
  }
  const known = (app, from) => (app.id && !verify ? { app, from } : st.module.findApp(app).then((found) => ({ app: found, from })));
  if (recorded.app) return known(recorded.app, "manifest");
  const localLink = typeof st.module.localLink === "function" ? st.module.localLink : null;
  const linked = localLink ? localLink(st.projectDir) : null;
  if (linked) return known(linked, "local link");
  // A worktree does not carry the folder's link: the one of the main checkout is the project's.
  const main = localLink ? mainCheckoutOf(st.projectDir) : null;
  const linkedThere = main ? localLink(main) : null;
  if (linkedThere) return { ...(await known(linkedThere, "local link")), mainCheckout: main };
  if (name) return { app: await st.module.findApp({ name }), from: "name" };
  throw new ProviderError(EXIT.NOT_FOUND, "No site is recorded for this project (manifest) nor linked in its folder: give its exact name with --name.");
}

/** The site whose identifier the caller holds, read at the host (in the space given, if any). */
async function byId(st, flags) {
  return { app: await st.module.findApp({ id: flags.site, ...(flags.space ? { scope: flags.space } : {}) }), from: "id" };
}

// ── values: from the standard input only (rule 2) ───────────────────────────
/** KEY=VALUE lines, as push-env-vars.mjs --stdin reads them. Blank lines and comments are
 *  skipped; a line that is not KEY=VALUE is refused WITHOUT being repeated (it may be a
 *  value). */
export function parseVars(text) {
  const vars = {};
  const lines = String(text ?? "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const at = line.indexOf("=");
    const name = at > 0 ? line.slice(0, at).trim() : "";
    if (!VAR_NAME.test(name)) throw new ProviderError(EXIT.ERROR, `Line ${i + 1} of the standard input is not NAME=VALUE: nothing was written.`);
    vars[name] = line.slice(at + 1);
  }
  return vars;
}

function environmentsOf(flag, st) {
  const kept = st.module.meta.environments ?? ENVIRONMENTS;
  const wanted = flag ? String(flag).split(",").map((e) => e.trim()).filter(Boolean) : ["production", "preview"].filter((e) => kept.includes(e));
  for (const e of wanted) {
    if (!ENVIRONMENTS.includes(e)) throw new ProviderError(EXIT.ERROR, `Unknown environment "${e}" (${ENVIRONMENTS.join(", ")}).`);
    if (!kept.includes(e)) throw unsupported(st.provider, `environment ${e}`, st.module.meta.procedures?.environments ?? null);
  }
  return wanted;
}

/** What the provider needs, said by its module: the skills read this rather than name it. */
export function requirementsOf(st) {
  const meta = st.module.meta;
  const base = typeof st.module.requirements === "function" ? st.module.requirements() : { clis: [], secrets: [] };
  const secret = meta.secret ?? null;
  return {
    clis: base.clis ?? [],
    freeTier: meta.freeTier ?? null,
    sharedDomain: meta.sharedDomain ?? null,
    // The variables the host sets itself in a deployment: never a leftover, never a third party.
    injectedEnv: meta.injectedEnv ?? [],
    injectedEnvPrefixes: meta.injectedEnvPrefixes ?? [],
    // What a deployment reads of itself (deploymentEnv): the site's address of a project's code.
    deploymentEnv: meta.deploymentEnv ?? null,
    setup: sheetOf("host", st.provider),
    // A key that is a pair (an access key and its secret) names its fields; a token, its field.
    credential: secret ? { label: secret.label, keptIn: credentials.KEPT_IN, item: secret.item, ...(secret.fields ? { fields: Object.values(secret.fields) } : { field: secret.field }), env: secret.env ?? [] } : null,
    // node scripts/vault/launch.mjs add <these>: the values are typed in the window, never here.
    vaultWindow: secret && credentials.KEPT_IN === "vault" ? ["--name", secret.item, "--service", st.displayName, "--fields", (secret.fields ? Object.values(secret.fields) : [secret.field]).map((f) => `${f}:secret`).join(",")] : null,
    // Every field of that vault item, as secret-pipe.mjs --fields takes them: the window's, then
    // the space the facade records next to the key (scope --set), an identifier. What files the
    // item in the organisation's vault without losing a field (/start-hypervibe-code 8.b, decision 14 of the
    // pass before lot 9).
    itemFields: secret && credentials.KEPT_IN === "vault" ? [...(secret.fields ? Object.values(secret.fields) : [secret.field]).map((f) => `${f}:secret`), ...(secret.spaceField ? [`${secret.spaceField}:text`] : [])].join(",") : null,
  };
}

/** The verbs other scripts call in-process (push-env-vars, pull-env-vars, add-domain...). */
export async function setVars(st, vars, { environments, name, app: given } = {}) {
  const names = Object.keys(vars);
  if (!names.length) throw new ProviderError(EXIT.ERROR, "No variable to write.");
  for (const n of names) if (!VAR_NAME.test(n)) throw new ProviderError(EXIT.ERROR, `"${n}" is not a variable name.`);
  // `app`: the site the caller already designated (a project that is not the current folder).
  const app = given ?? (await appOf(st, { name })).app;
  return { app: publicApp(app), ...(await st.module.setVars(app, vars, { environments: environmentsOf(environments, st) })) };
}

const publicApp = (app) => ({ id: app.id, name: app.name, scope: app.scope ?? null });

// ── a new domain: the site's own addresses, read at the host (rule 5) ───────
const ORIGIN = /\bhttps?:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?/gi;
const TO_ORIGIN = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

/** The addresses of `text` (scheme and host, whole: never a prefix of a longer host) that are
 *  the site's own on the host's shared domain (`own`), and those on that domain that belong to
 *  another site (`others`). Each is read at the host, never matched by a pattern. */
export async function ownOrigins(st, text, { name, app: given, except = [] } = {}) {
  // `app`: the site the caller already designated (--site); otherwise the project's own.
  const app = given ?? (await appOf(st, { name })).app;
  const skip = new Set(except.map((o) => o.toLowerCase()));
  const own = [];
  const others = [];
  for (const origin of new Set(String(text ?? "").match(ORIGIN) ?? [])) {
    if (skip.has(origin.toLowerCase())) continue;
    const r = await st.module.ownsAddress(app, origin);
    if (r.owned && r.onHostDomain) own.push(origin);
    else if (r.onHostDomain) others.push(origin);
  }
  return { app: publicApp(app), own, others };
}

/** `text` with each of `own` replaced by `toOrigin`, paths kept. */
export function repoint(text, own, toOrigin) {
  const mine = new Set(own);
  return String(text ?? "").replace(ORIGIN, (o) => (mine.has(o) ? toOrigin : o));
}

/** The origin a new domain gives: https, a domain, nothing after it. */
export function checkedOrigin(toOrigin) {
  if (!TO_ORIGIN.test(toOrigin ?? "")) throw new ProviderError(EXIT.ERROR, "--to-origin must be https://<domain>, nothing after the domain: nothing was changed.");
  return toOrigin;
}

/** The values an environment holds at the host, for a backup or a lost local file (rule 2: the
 *  caller writes them to a file; they are never printed). A secret the host never gives back is
 *  in `unreadable`, never a value. */
export async function readVars(st, environment, { name } = {}) {
  if (!ENVIRONMENTS.includes(environment)) throw new ProviderError(EXIT.ERROR, `Unknown environment "${environment}" (${ENVIRONMENTS.join(", ")}).`);
  const { app } = await appOf(st, { name });
  return { app: publicApp(app), ...(await optional(st, "readVars")(app, environment)) };
}

/** A privacy registry entry written into the project's registry, by the registry's own script,
 *  which checks it: {applied}, false with its reason for a project marked as a private tool, which
 *  keeps none (6.44). */
export function applySubprocessor(projectDir, entry) {
  return applyEntry(projectDir, entry);
}

/** A site the project's manifest declares shared is never changed from here: suspended,
 *  destroyed, unlinked from its repository, an address taken off. */
function refuseShared(st, app) {
  const recorded = manifestApp(st);
  const same = recorded.app && (recorded.app.id ? recorded.app.id === app.id : recorded.app.name === app.name);
  if (recorded.shared && same) throw new ProviderError(EXIT.ERROR, "This site is declared shared in the project's manifest: it is never touched from here.");
}

function optional(st, verb) {
  if (typeof st.module[verb] === "function") return st.module[verb].bind(st.module);
  return () => {
    throw unsupported(st.provider, verb, st.module.meta.unsupported?.[verb] ?? null);
  };
}

async function shippedProviders() {
  const out = [];
  for (const { provider, dir, own, module: mod } of await everyModule("host")) {
    out.push({ provider, displayName: mod.meta.displayName, build: mod.meta.build, previews: mod.meta.previews, setup: sheetIn(dir), ...(own ? { own } : {}) });
  }
  return out;
}

async function useProvider(provider, flags) {
  const dir = resolvePath(flags["project-dir"] ?? process.cwd());
  const shipped = await shippedProviders();
  if (!shipped.some((p) => p.provider === provider)) {
    await refuseOwn("host", provider);
    throw new ProviderError(EXIT.NOT_CONFIGURED, `No host module named "${provider}" (shipped: ${shipped.map((p) => p.provider).join(", ")}).`);
  }
  const file = projectStackFile(dir);
  let manifest = {};
  if (existsSync(file)) {
    try {
      manifest = JSON.parse(readFileSync(file, "utf8"));
      if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("not a JSON object");
    } catch (e) {
      throw new ProviderError(EXIT.ERROR, `Unreadable stack manifest: ${file} (${e.message}). Fix or remove it, then choose again.`);
    }
  }
  // The same provider chosen again keeps what was chosen with it (its space, as /bootstrap records
  // it); another starts afresh, as the processes' facade does (final review, 3.20).
  const before = manifest.host;
  manifest.host = before && typeof before === "object" && before.provider === provider ? before : provider;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  // The visitor's address is read where THIS host gives it: a project that already has its file
  // gets it rewritten for the new host, now (26/11/2026: nothing did, and the
  // limits per address of the sign-in and the sign-up counted the wrong value on the new host). A file
  // the person edited is kept, and said.
  const clientIp = await rewriteClientIp(dir);
  return { host: provider, file, ...(clientIp.length ? { clientIp } : {}) };
}

/** The project's src/lib/client-ip.ts, where it exists (the project, or its web app in a monorepo),
 *  rewritten for the host now chosen. A harness without the script: nothing. */
async function rewriteClientIp(dir) {
  let ip;
  try {
    ip = await import("../_client-ip.mjs");
  } catch {
    return [];
  }
  const said = [];
  const clientAddress = await ip.hostClientAddress(dir);
  for (const webDir of [dir, join(dir, "apps", "web")]) {
    if (!existsSync(join(webDir, ip.CLIENT_IP_FILE))) continue;
    said.push({ file: relative(dir, join(webDir, ip.CLIENT_IP_FILE)).split(sep).join("/"), written: ip.ensureClientIp(webDir, { clientAddress }) });
  }
  return said;
}

/** The flags that take no value. */
const BOOLEAN_FLAGS = ["apply", "sites", "on", "off", "own-account", "remote-state", "renew-build-key"];

function parse(argv) {
  const [cmd, ...rest] = argv;
  const flags = {};
  const positional = [];
  let refusal = null;
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const key = a.slice(2);
    // Asking for help is never the verb itself: `deploy --help` deployed to production.
    if (key === "help") refusal ??= "Nothing was changed: --help is not a verb here, the commands are at the top of scripts/host/host.mjs.";
    else if (BOOLEAN_FLAGS.includes(key)) flags[key] = true;
    else {
      // A flag and its value are two words, and a flag is never another flag's value: read as they
      // were, `--environment=preview` and `--ref --environment preview` both deployed to production (the
      // guard lets a preview through on the flag). Refused, with nothing done.
      const eq = key.indexOf("=");
      if (eq >= 0) refusal ??= BOOLEAN_FLAGS.includes(key.slice(0, eq)) ? `--${key.slice(0, eq)} takes no value. Nothing was changed.` : `Write "--${key.slice(0, eq)} <value>": a flag and its value are two words. Nothing was changed.`;
      else if (typeof rest[i + 1] === "string" && rest[i + 1].startsWith("--")) refusal ??= `--${key} takes a value, and "${rest[i + 1]}" is a flag. Nothing was changed.`;
      flags[key] = rest[i + 1];
      i += 1;
    }
  }
  return { cmd, flags, positional, refusal };
}

function readStdin(inject) {
  if (typeof inject.stdin === "string") return inject.stdin;
  if (process.stdin.isTTY) throw new ProviderError(EXIT.ERROR, "The values come on the standard input (KEY=VALUE lines), never as arguments.");
  return readFileSync(0, "utf8");
}

/** The site host's command line as /start-hypervibe-code's installers install it, for one system (lot 8, step
 *  7a): its name, how it installs there, how it signs in, read in its module's requirements(), no
 *  key involved. A host that names none answers code 6. --field <name>: that one value, as text,
 *  for a script of the shell. */
async function toolOf(flags, { module } = {}) {
  const os = String(flags.os ?? process.platform);
  if (!["win32", "darwin", "linux"].includes(os)) throw new ProviderError(EXIT.ERROR, `--os takes win32, darwin or linux: not "${os}".`);
  const mod = module ?? (await loadModule("host", { projectDir: flags["project-dir"] ?? process.cwd() })).module;
  const name = mod?.meta?.displayName ?? mod?.meta?.provider ?? "The site's host";
  const cli = (typeof mod?.requirements === "function" ? mod.requirements().clis ?? [] : [])[0];
  if (!cli) throw new ProviderError(EXIT.UNSUPPORTED, `${name} names no command line to install on this machine.`);
  const how = cli.installs?.[os] ?? {};
  const tool = {
    name: cli.name,
    label: cli.label ?? cli.name,
    check: cli.version ?? `${cli.name} --version`,
    login: cli.login ?? "",
    installCommand: how.command ?? cli.install ?? "",
    installDir: how.dir ?? "",
    installPage: how.page ?? "",
    signInCommand: cli.signIn?.command ?? "",
    choices: (cli.signIn?.choices ?? []).join(", "),
  };
  if (flags.field !== undefined) {
    if (!Object.hasOwn(tool, String(flags.field))) throw new ProviderError(EXIT.ERROR, `--field takes one of ${Object.keys(tool).join(", ")}.`);
    return { code: 0, out: String(tool[flags.field] ?? "") };
  }
  return { code: 0, out: { provider: mod?.meta?.provider ?? null, displayName: name, os, ...tool } };
}

/** @param {string[]} argv
 *  @param {{stdin?: string, module?: object, options?: object, credential?: Function, fetchImpl?: Function}} [inject]  recettes only */
export async function runCli(argv, inject = {}) {
  const { cmd, flags, positional, refusal } = parse(argv);
  const { stdin: _stdin, writeVault, forge: injectedForge, localAgainstRemote: _compare, ...openOpts } = inject;
  try {
    if (refusal) throw new ProviderError(EXIT.ERROR, refusal);
    if (cmd === "providers") return { code: 0, out: { available: await shippedProviders() } };
    if (cmd === "use") return { code: 0, out: await useProvider(positional[0], flags) };
    // The host's command line as /start-hypervibe-code installs it: read in its module, no key, no site.
    if (cmd === "tool") return await toolOf(flags, openOpts);
    // A machine that holds no key of the host (an organisation's collaborator) reaches the site
    // through the project's repository. A recette that injects a module tests the module itself.
    // With the key of a person's own account (--own-account), only what finds their former site and
    // takes an address off it, directly: their own site is no project of the organisation's.
    const ownAccount = flags["own-account"] === true;
    if (ownAccount && !(["status", "sites", "find"].includes(cmd) || (cmd === "domain" && positional[0] === "detach"))) {
      throw new ProviderError(EXIT.ERROR, `--own-account finds a person's former site and takes an address off it (status, sites, find, domain detach): "${[cmd, ...positional.slice(0, 1)].join(" ")}" is never made with it. Nothing was done.`);
    }
    if (reachesHostFor(flags["project-dir"] ?? process.cwd()) === "forge" && !openOpts.module && !ownAccount) {
      const { throughForge } = await import("./through-forge.mjs");
      return await throughForge({ cmd, flags, positional, stdin: () => readStdin(inject) });
    }
    // A project whose site is at another host than the stack it would resolve to: nothing is created
    // before the person said where it lives (stack/settled.mjs).
    if (!openOpts.module) await settledFor("host", cmd, flags["project-dir"] ?? process.cwd());
    const st = await openHost({ projectDir: flags["project-dir"] ?? process.cwd(), ...openOpts, ...(ownAccount ? { ownAccount: true } : {}) });
    const mod = st.module;
    const head = { provider: st.provider, displayName: st.displayName };
    const site = () => (flags.site ? byId(st, flags) : appOf(st, { name: flags.name }));
    // The folder linked for the host's own tool, when its module has such a link (rule: a host
    // without one answers `linked: false`, nothing written).
    const linkHere = async (app) => (typeof mod.linkFolder === "function" ? await mod.linkFolder(app, st.projectDir) : { linked: false, file: null });
    switch (cmd) {
      case "status": {
        const setup = sheetIn(st.dir);
        // `selfBuild`: the host builds the site itself, started from this machine (what a first
        // project and /start-hypervibe-code read to know that no forge automation is on the way), with what a
        // person is told of it: how long, and what it costs.
        return { code: 0, out: { ...head, setup, build: mod.meta.build, ...(st.selfBuilds ? { selfBuild: mod.meta.selfBuild } : {}), previews: mod.meta.previews, narrowestAccess: mod.meta.narrowestAccess ?? null, ...(await mod.status()) } };
      }
      case "requirements":
        return { code: 0, out: { ...head, ...requirementsOf(st) } };
      case "regions":
        return { code: 0, out: { ...head, regions: mod.regions() } };
      case "limits": {
        // The project's site when there is one: its own space answers, not the account's choice.
        let app = null;
        try {
          ({ app } = await site());
        } catch (e) {
          if (e?.code !== EXIT.NOT_FOUND) throw e;
        }
        return { code: 0, out: { ...head, for: app ? "site" : "account", ...(app ? { app: publicApp(app) } : {}), ...(await mod.limits(app ? { app } : {})) } };
      }
      case "runtime":
        // With what the host itself loads on the site (its toolbar on previews), for the site's
        // Content-Security-Policy (scripts/host/csp.mjs): a harness without the host's key reads it here.
        return { code: 0, out: { ...head, ...mod.runtime(), ...(mod.meta?.csp ? { csp: mod.meta.csp } : {}) } };
      case "rules":
        // The lines a module gives, under their own key, as the database's facade gives them: spread,
        // a list became the keys "0", "1" of the answer (final review, 3.21).
        return { code: 0, out: { ...head, rules: mod.rules() } };
      case "scope": {
        const read = optional(st, "scope");
        if (flags.set) {
          // Only a space the key sees, read at the host: never a value recorded blind.
          const now = await read();
          const chosen = (now.candidates ?? []).find((c) => c.id === flags.set);
          if (!chosen) {
            throw new ProviderError(EXIT.ERROR, `${flags.set} is not a space this key sees (${(now.candidates ?? []).map((c) => `${c.name ?? c.id} [${c.id}]`).join(", ") || "none"}): nothing was recorded.`);
          }
          if (typeof credentials.recordSpace !== "function") {
            throw new ProviderError(EXIT.UNSUPPORTED, "This harness keeps a site's space in its project's manifest, not next to the key: nothing was recorded.");
          }
          const recorded = credentials.recordSpace(mod.meta.secret, chosen.id, { service: st.displayName, ...(writeVault ? { writeVault } : {}) });
          return { code: 0, out: { ...head, recorded, id: chosen.id, name: chosen.name ?? null } };
        }
        const s = await read();
        if (!flags.sites) return { code: 0, out: { ...head, ...s } };
        // Each space with the number of its sites: the one that holds the organisation's is its own.
        const all = await mod.listApps();
        const candidates = (s.candidates ?? []).map((c) => ({ ...c, sites: all.filter((a) => (a.scope ?? null) === (c.id ?? null)).length }));
        return { code: 0, out: { ...head, ...s, candidates } };
      }
      case "sites": {
        // Never designated by the folder: the sites the key sees, in the chosen space (every space
        // while none is, and the spaces are said). A host without spaces has one: everything.
        const s = typeof mod.scope === "function" ? await mod.scope() : { id: null, name: null, chosen: true };
        const all = await mod.listApps();
        const inSpace = s.chosen ? all.filter((a) => (a.scope ?? null) === (s.id ?? null)) : all;
        let sites = inSpace;
        if (flags.name) {
          sites = [];
          for (const n of String(flags.name).split(",").map((x) => x.trim()).filter(Boolean)) {
            sites = inSpace.filter((a) => a.name === n);
            if (sites.length) break;
          }
        }
        return { code: 0, out: { ...head, searched: s.chosen ? "space" : "every space", space: s.chosen ? { id: s.id ?? null, name: s.name ?? null } : null, ...(s.chosen ? {} : { candidates: s.candidates ?? [] }), sites } };
      }
      case "find": {
        const { app, from } = flags.site ? await byId(st, flags) : await appOf(st, { name: flags.name, verify: true });
        return { code: 0, out: { ...head, app: publicApp(app), from } };
      }
      case "create": {
        if (!flags.name) throw new ProviderError(EXIT.ERROR, "create --name <the site's name>: the name is required.");
        const regions = mod.regions();
        const region = flags.region ?? regions.find((r) => r.default)?.id ?? null;
        if (region && !regions.some((r) => r.id === region)) throw unsupported(st.provider, `region ${region}`, mod.meta.procedures?.regions ?? null);
        const r = await mod.createApp({ name: flags.name, region });
        // With the project's folder, the folder is linked too: a site created for an existing project
        // was refused by `deploy --folder` until then ("link it first"), and no command of the
        // facade could link it (26/11/2026).
        const linked = flags["project-dir"] ? await linkHere(r.app) : null;
        return { code: 0, out: { ...head, app: publicApp(r.app), created: r.created, region: r.region, manifest: flags["project-dir"] ? recordInManifest(st, r.app, r.region) : "no --project-dir: not recorded", ...(linked ? { link: linked } : {}) } };
      }
      case "record": {
        // The site read at the host, its region with it (rule 10): one designated by its folder's link
        // carried none, and was recorded without (final review, 3.7).
        const { app } = flags.site ? await byId(st, flags) : await appOf(st, { name: flags.name, verify: true });
        const region = app.region ?? null;
        return { code: 0, out: { ...head, app: publicApp(app), region, manifest: recordInManifest(st, app, region), link: await linkHere(app) } };
      }
      case "link": {
        // The project's folder linked to its site, for the host's own tool (a host without such a
        // link: `linked: false` and nothing written).
        const { app } = flags.site ? await byId(st, flags) : await appOf(st, { name: flags.name, verify: true });
        return { code: 0, out: { ...head, app: publicApp(app), link: await linkHere(app) } };
      }
      case "vars": {
        const [sub, ...names] = positional;
        const { app } = await site();
        if (sub === "list") return { code: 0, out: { ...head, app: publicApp(app), vars: await mod.listVars(app) } };
        if (sub === "set") {
          if (names.length) throw new ProviderError(EXIT.ERROR, "vars set takes its KEY=VALUE lines on the standard input, never as arguments: nothing was written.");
          const vars = parseVars(readStdin(inject));
          if (!Object.keys(vars).length) throw new ProviderError(EXIT.ERROR, "No KEY=VALUE line on the standard input: nothing was written.");
          return { code: 0, out: { ...head, app: publicApp(app), ...(await mod.setVars(app, vars, { environments: environmentsOf(flags.environments, st) })) } };
        }
        if (sub === "remove") {
          if (!names.length) throw new ProviderError(EXIT.ERROR, "vars remove NAME...: at least one name.");
          for (const n of names) if (!VAR_NAME.test(n)) throw new ProviderError(EXIT.ERROR, `"${n}" is not a variable name.`);
          return { code: 0, out: { ...head, app: publicApp(app), ...(await mod.removeVars(app, names, { environments: environmentsOf(flags.environments, st) })) } };
        }
        throw new ProviderError(EXIT.ERROR, "vars list | vars set | vars remove NAME...");
      }
      case "deploy": {
        // A host that builds the site itself, from this machine (meta.selfBuild): what is deployed
        // is ONE commit of this folder's repository (HEAD unless --ref names another), sent as its
        // archive. Nothing is compared with a remote: the forge is a plain repository there, or
        // absent. What is not committed is not online afterwards, and that is said.
        if (st.selfBuilds) {
          const { app } = await site();
          const started = await mod.deploy(app, { environment: flags.environment ?? "production", ref: flags.ref, folder: flags.folder ? resolvePath(flags.folder) : st.projectDir, renewBuildKey: flags["renew-build-key"] === true });
          const warning = started.uncommitted ? `${started.uncommitted} changed file(s) of this machine are not committed: they are not online after this deployment (it serves the commit ${String(started.sha).slice(0, 7)}).` : null;
          return { code: 0, out: { ...head, app: publicApp(app), ...started, wait: `wait --id ${started.id} --timeout 900`, ...(warning ? { warning } : {}) } };
        }
        if (!flags.ref && !flags.folder) throw new ProviderError(EXIT.ERROR, "deploy --ref <branch> | --folder <dir>: what to deploy is required.");
        const { app } = await site();
        const folder = flags.folder ? resolvePath(flags.folder) : undefined;
        // A branch is built as the repository's remote has it, never as this machine does: what
        // is not pushed is not online after the deployment. Said BEFORE, and the deployment
        // refused while local commits are not pushed, unless the person chose to deploy the
        // remote's state as it is (--remote-state).
        // A site designated by its id (an organisation's administrator redeploying a project he
        // has no copy of) has no local state to compare: the remote's is the one meant.
        const seen = flags.ref && !flags.site ? (inject.localAgainstRemote ?? localAgainstRemote)(st.projectDir, flags.ref) : null;
        if (seen?.state === "read" && seen.unpushed?.length && !flags["remote-state"]) {
          throw new ProviderError(
            EXIT.ERROR,
            `This machine holds ${seen.unpushed.length} commit(s) of ${flags.ref} that the repository's remote does not have (${seen.unpushed.join("; ")}). A deployment builds the remote's state: it would serve ${seen.remoteSha.slice(0, 7)}, without them, and look like a success. Push them first (a push needs the person's explicit agreement), then deploy; or, to deploy the remote's state as it is, knowingly, run again with --remote-state. Nothing was deployed.`,
            { reason: "unpushed", unpushed: seen.unpushed, remoteSha: seen.remoteSha, localHead: seen.localTip },
          );
        }
        if (seen?.state === "not-on-remote") throw new ProviderError(EXIT.ERROR, `${seen.why}: push it first (with the person's explicit agreement). Nothing was deployed.`, { reason: "not-on-remote" });
        const started = await mod.deploy(app, { environment: flags.environment ?? "production", ref: flags.ref, folder });
        const warnings = [];
        let source = null;
        if (seen?.state === "read") {
          const matchesLocal = seen.localTip === seen.remoteSha;
          source = { ref: seen.ref, deployedSha: seen.remoteSha, localHead: seen.localTip, matchesLocal, ...(seen.unpushed?.length ? { unpushed: seen.unpushed } : {}) };
          if (seen.unpushed === null) warnings.push(`The repository's remote holds commits of ${seen.ref} this machine has not fetched: the deployment serves ${seen.remoteSha.slice(0, 7)}, not this machine's ${String(seen.localTip).slice(0, 7)}.`);
          else if (seen.unpushed.length) warnings.push(`Deployed the remote's state (${seen.remoteSha.slice(0, 7)}), as asked: the ${seen.unpushed.length} commit(s) of this machine not pushed are NOT online.`);
          if (seen.uncommitted) warnings.push(`${seen.uncommitted} changed file(s) of this machine are not committed: they are not online after this deployment.`);
        } else if (flags.ref && flags.site) {
          source = { ref: flags.ref, checked: false, why: "the site is designated by its id: the repository's remote state of the branch is deployed, with no local copy to compare" };
        } else if (seen) {
          source = { ref: flags.ref, checked: false, why: seen.why };
          warnings.push(`What this machine holds could not be compared with what is deployed (${seen.why}): the deployment serves the repository's remote state of ${flags.ref}.`);
        }
        return { code: 0, out: { ...head, app: publicApp(app), ...started, ...(source ? { source } : {}), ...(warnings.length ? { warning: warnings.join(" ") } : {}) } };
      }
      case "wait": {
        if (!flags.sha && !flags.id) throw new ProviderError(EXIT.ERROR, "wait --sha <commit> | --id <deployment>: THIS deployment, never the latest one (rule 7).");
        const timeoutSeconds = Number(flags.timeout ?? 600);
        if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) throw new ProviderError(EXIT.ERROR, "--timeout <seconds>: a positive number.");
        const { app } = await site();
        // A deployment built at the host says where it is, a line per step, on the error output
        // (the answer stays ONE JSON object on the standard output).
        const onProgress = inject.onProgress ?? ((line) => process.stderr.write(`${line}\n`));
        const d = await mod.waitFor(app, { sha: flags.sha, id: flags.id, environment: flags.environment, timeoutSeconds, onProgress });
        // Ready is 0; failed, canceled and timed out each say so, and are not a success.
        return { code: d.state === "ready" ? 0 : EXIT.ERROR, out: { ...head, app: publicApp(app), ...d } };
      }
      case "address": {
        const { app } = await site();
        return { code: 0, out: { ...head, app: publicApp(app), ...(await mod.address(app, { environment: flags.environment ?? "production" })) } };
      }
      case "dashboard": {
        const { app } = await site();
        return { code: 0, out: { ...head, app: publicApp(app), ...(await optional(st, "dashboard")(app)) } };
      }
      case "owns": {
        if (!positional[0]) throw new ProviderError(EXIT.ERROR, "owns <url>: the address is required.");
        const { app } = await site();
        return { code: 0, out: { ...head, app: publicApp(app), url: positional[0], ...(await mod.ownsAddress(app, positional[0])) } };
      }
      case "retarget": {
        const to = checkedOrigin(flags["to-origin"]);
        const text = readStdin(inject);
        const { app, own, others } = await ownOrigins(st, text, { ...(flags.site ? { app: (await site()).app } : { name: flags.name }), except: [to] });
        const out = repoint(text, own, to);
        const before = text.split(/\r?\n/);
        const after = out.split(/\r?\n/);
        const changes = before.map((line, i) => ({ line: i + 1, before: line, after: after[i] })).filter((c) => c.before !== c.after);
        return { code: 0, out: { ...head, app, toOrigin: to, text: out, replaced: own.map((from) => ({ from, to })), others, changes } };
      }
      case "connect": {
        const { app } = await site();
        // The repository the project's folder pushes to, when its remote names one: the forge
        // contract's ONE analysis (a dot kept in a name).
        const remote = spawnSync("git", ["remote", "get-url", "origin"], { cwd: st.projectDir, encoding: "utf8", windowsHide: true });
        const m = remote.status === 0 ? parseRemote(remote.stdout) : null;
        return { code: 0, out: { ...head, app: publicApp(app), ...(await optional(st, "connectRepository")(app, m ? { owner: m.owner, name: m.name } : {})) } };
      }
      case "disconnect": {
        // Rule 1 for a site an earlier version linked to its repository (a project made by a person,
        // taken in by the organisation): the host's own deployments stop, the CI stays the only path.
        const { app } = await site();
        refuseShared(st, app);
        return { code: 0, out: { ...head, app: publicApp(app), ...(await optional(st, "disconnectRepository")(app)) } };
      }
      case "repository-app": {
        // The host's application on the forge, through which a repository is linked to its site
        // (connectRepository): the account's, no site needed, asked by /start-hypervibe-code before any project. A
        // host that links no repository says so (not supported) before the forge is even asked.
        if (typeof mod.repositoryApp !== "function") optional(st, "repositoryApp")();
        // The forge of the project (else the harness's), as its module says it (lot 7, 5e).
        const { openForge } = await import(pathToFileURL(join(SCRIPTS, "forge", "forge.mjs")).href);
        const fg = injectedForge ?? (await openForge({ projectDir: st.projectDir }));
        const given = typeof flags.account === "string" ? flags.account.trim() : undefined;
        // The account the harness holds for its own (an organisation's), else the one signed in.
        const account = given !== undefined ? given || null : ((typeof fg.module.homeAccount === "function" ? await fg.module.homeAccount() : null) ?? (await fg.module.signedInAccount())?.login ?? null);
        const answer = await mod.repositoryApp({ provider: fg.provider, account });
        // Where an installation is set (to widen it when restricted, to remove it when nothing uses it
        // any more): the forge's page, never composed by the host.
        if (answer.state === "restricted" || answer.state === "installed") {
          if (typeof fg.module.appInstallationPage !== "function") throw unsupported(fg.provider, "appInstallationPage", fg.module.meta.unsupported?.appInstallationPage ?? null);
          answer.configureUrl = fg.module.appInstallationPage({ account: answer.account, ownerType: answer.ownerType, installationId: answer.installationId });
        }
        // Not installed, or not known to be: the forge's own page that installs the host's
        // application, when it has one (the host's own page stays otherwise). In every state, so
        // that a person is never sent to a page the host composed from the forge's name.
        if (answer.state !== "restricted" && answer.appName && typeof fg.module.appInstallationPage === "function") {
          const page = fg.module.appInstallationPage({ account: answer.account, app: answer.appName });
          if (typeof page === "string" && page) answer.installUrl = page;
        }
        return { code: 0, out: { ...head, ...answer } };
      }
      case "repository-links": {
        // READ ONLY, nothing is written at the host or at the forge. A site linked to its repository is
        // built by the host at every push, beside the forge's CI and without its checks (rule 1). Each
        // site still linked says what that link does:
        //   bypass     linked to a repository of the account that holds the harness's deployment
        //              automation: every push is published twice, once outside its checks.
        //   git-only   the repository has no such automation: the link IS how the site is published.
        //   elsewhere  linked outside the account, or at another forge: not ours to judge.
        //   unread     the site or the repository could not be read: never taken for a state.
        const space = typeof mod.scope === "function" ? await mod.scope() : { id: null, chosen: true };
        if (!space.chosen) return { code: 0, out: { ...head, status: "undecided", reason: "This key sees several spaces and none is chosen.", candidates: space.candidates ?? [], sites: [], counts: {} } };
        const { openForge } = await import(pathToFileURL(join(SCRIPTS, "forge", "forge.mjs")).href);
        const fg = injectedForge ?? (await openForge({ projectDir: st.projectDir }));
        const given = typeof flags.account === "string" ? flags.account.trim() : "";
        const account = given || ((typeof fg.module.homeAccount === "function" ? await fg.module.homeAccount() : null) ?? (await fg.module.signedInAccount())?.login ?? null);
        const layout = fg.module.meta.ciLayout;
        const deployFile = layout?.workflows && layout?.files?.production ? `${layout.workflows}/${layout.files.production}` : null;
        const sites = [];
        for (const a of (await mod.listApps()).filter((x) => (x.scope ?? null) === (space.id ?? null))) {
          const entry = { id: a.id, name: a.name };
          let record;
          try {
            record = await mod.findApp({ id: a.id, ...(a.scope ? { scope: a.scope } : {}) });
          } catch (e) {
            sites.push({ ...entry, linked: null, state: "unread", reason: String(e?.message ?? e).split("\n")[0].slice(0, 200) });
            continue;
          }
          const link = record.link;
          if (!link || (!link.repo && !link.repoId && !link.type)) continue;
          const linked = link.org && link.repo ? `${link.org}/${link.repo}` : null;
          if (!linked || (link.type && link.type !== fg.provider) || !account || String(link.org).toLowerCase() !== String(account).toLowerCase()) {
            sites.push({ ...entry, linked, state: "elsewhere" });
            continue;
          }
          try {
            const file = deployFile ? await fg.module.readFile(linked, deployFile) : null;
            sites.push({ ...entry, linked, state: file ? "bypass" : "git-only" });
          } catch (e) {
            sites.push({ ...entry, linked, state: "unread", reason: String(e?.message ?? e).split("\n")[0].slice(0, 200) });
          }
        }
        const counts = {};
        for (const s of sites) counts[s.state] = (counts[s.state] ?? 0) + 1;
        return { code: 0, out: { ...head, status: "ok", account, sites, counts } };
      }
      case "previews": {
        const { app } = await site();
        return { code: 0, out: { ...head, app: publicApp(app), previews: await optional(st, "listPreviews")(app) } };
      }
      case "ai-crawlers": {
        const { app } = await site();
        return { code: 0, out: { ...head, app: publicApp(app), ...(await optional(st, "aiCrawlers")(app)) } };
      }
      case "delete-preview": {
        if (!positional[0]) throw new ProviderError(EXIT.ERROR, "delete-preview <id>: the preview's identifier is required.");
        const { app } = await site();
        return { code: 0, out: { ...head, app: publicApp(app), id: positional[0], ...(await optional(st, "deletePreview")(app, positional[0])) } };
      }
      case "domain": {
        const [sub, domain] = positional;
        const verbs = { attach: "attachDomain", status: "domainStatus", detach: "detachDomain" };
        if (!domain || !Object.hasOwn(verbs, sub)) throw new ProviderError(EXIT.ERROR, "domain attach|status|detach <domain>");
        // --redirect-to <domain>: the address answers a permanent redirect to that domain (`www` to
        // the site's domain), at the host when it keeps redirects, else in the project's code.
        const redirectTo = flags["redirect-to"] === undefined ? null : String(flags["redirect-to"]).trim().toLowerCase().replace(/\.$/, "");
        if (redirectTo !== null && sub !== "attach") throw new ProviderError(EXIT.ERROR, "--redirect-to goes with domain attach. Nothing was done.");
        if (redirectTo !== null && !/^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(redirectTo)) throw new ProviderError(EXIT.ERROR, `--redirect-to takes a domain name, not "${flags["redirect-to"]}". Nothing was done.`);
        if (redirectTo !== null && redirectTo === String(domain).toLowerCase()) throw new ProviderError(EXIT.ERROR, "An address cannot redirect to itself. Nothing was done.");
        const { app } = await site();
        // Taking an address off changes the site: never one the manifest declares shared.
        if (sub === "detach") refuseShared(st, app);
        if (sub === "attach" && redirectTo !== null) {
          const keeps = st.module.meta.domainRedirect === true;
          const r = await optional(st, verbs.attach)(app, domain, keeps ? { redirectTo } : {});
          return { code: 0, out: { ...head, app: publicApp(app), domain, ...r, ...(keeps ? {} : { redirect: null, redirectIn: "code" }) } };
        }
        return { code: 0, out: { ...head, app: publicApp(app), domain, ...(await optional(st, verbs[sub])(app, domain)) } };
      }
      case "always-on": {
        if (flags.on && flags.off) throw new ProviderError(EXIT.ERROR, "always-on: --on or --off, not both.");
        const { app } = await site();
        const opts = flags.on ? { on: true } : flags.off ? { on: false } : {};
        return { code: 0, out: { ...head, app: publicApp(app), ...(await optional(st, "alwaysOn")(app, opts)) } };
      }
      case "suspend":
      case "destroy": {
        const { app } = await site();
        refuseShared(st, app);
        if (flags.confirm !== app.name) throw new ProviderError(EXIT.ERROR, `--confirm must repeat the site's exact name (${app.name}): nothing was done.`);
        const r = cmd === "suspend" ? await mod.suspendApp(app) : await mod.destroyApp(app, { confirm: flags.confirm });
        return { code: 0, out: { ...head, app: publicApp(app), ...r } };
      }
      case "inventory": {
        const recorded = manifestApp(st);
        let found = null;
        let reason = null;
        try {
          found = (await appOf(st, { name: flags.name })).app;
        } catch (e) {
          if (e?.code !== EXIT.NOT_FOUND) throw e;
          reason = e.message;
        }
        return { code: 0, out: { ...head, manifest: recorded.state, recorded: recorded.app, app: found ? publicApp(found) : null, ...(reason ? { reason } : {}) } };
      }
      case "subprocessor": {
        // The region never assumed (rule 10): --region for a site about to be created in that region
        // (and only one the host has), else the one the manifest recorded, else the one the host
        // answers for the site (a site born before the seam was said to run in Frankfurt: final
        // review, 3.7). Unread, the module's entry says it is not recorded, and claims neither the EU
        // nor elsewhere; why it is unread is said. A closed vault stays an answer of its own.
        const recorded = manifestApp(st);
        if (flags.region && !mod.regions().some((r) => r.id === flags.region)) throw unsupported(st.provider, `region ${flags.region}`, mod.meta.procedures?.regions ?? null);
        let region = flags.region ?? recorded.app?.region ?? null;
        let regionSource = flags.region ? "given" : region ? "manifest" : null;
        let regionUnread = null;
        if (!region) {
          try {
            region = (await appOf(st, { name: flags.name, verify: true })).app?.region ?? null;
            if (region) regionSource = "host";
          } catch (e) {
            if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED) throw e;
            regionUnread = String(e?.message ?? e);
          }
        }
        const sub = await mod.subprocessor({ region: region ?? undefined });
        const where = { region, regionSource, ...(regionUnread ? { regionUnread } : {}) };
        if (!flags.apply) return { code: 0, out: { ...head, ...where, ...sub } };
        return { code: 0, out: { ...head, ...where, key: sub.key, ...applySubprocessor(st.projectDir, sub.entry) } };
      }
      default:
        throw new ProviderError(EXIT.ERROR, `Usage: host.mjs <providers|use|tool|status|requirements|regions|limits|runtime|rules|scope|sites|find|create|record|link|vars|deploy|wait|address|dashboard|owns|retarget|connect|disconnect|repository-app|repository-links|previews|delete-preview|ai-crawlers|domain|always-on|suspend|destroy|inventory|subprocessor> (see the header of this file; ${MANAGEMENT.required.length} required verbs in the contract)`);
    }
  } catch (e) {
    // What the person and the skill need, never the stack trace.
    const extra = {};
    for (const k of ["reason", "verb", "procedure", "failed", "state", "unpushed", "remoteSha", "localHead"]) if (e?.[k] !== undefined) extra[k] = e[k];
    const code = Number.isInteger(e?.code) && e.code > 0 ? e.code : EXIT.ERROR;
    return { code, out: { error: e?.message || String(e), ...extra } };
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
  // Never awaited at the top of the module: through-forge.mjs (a collaborator's machine) imports
  // this module, and a top-level await kept it from ever finishing its evaluation, so that import
  // waited forever and Node exited with code 13 and nothing written (Enterprise bench, 06/11/2026:
  // every host.mjs command of a collaborator; /add-auth read it as "whether you may publish could
  // not be read").
  runCli(process.argv.slice(2)).then(({ code, out }) => {
    // One value asked for a script of the shell (tool --field) goes out as text; the rest as JSON.
    process.stdout.write(`${typeof out === "string" ? out : JSON.stringify(out)}\n`);
    // exitCode, not exit(): on Windows, exiting within milliseconds of an HTTPS response trips
    // a libuv assertion and the process reports 127 instead of its real code.
    process.exitCode = code;
  });
}
