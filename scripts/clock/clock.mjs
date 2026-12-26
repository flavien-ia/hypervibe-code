#!/usr/bin/env node
// clock.mjs - The clock facade: what wakes a project's scheduled jobs, whichever provider does.
//
// The module is the one chosen for the project (scripts/stack/resolve.mjs, capability "clock"),
// configured here with the credential it declares, found where this harness keeps it
// (credentials.mjs). Skills and scripts never name a provider: they call this file.
//
// A job is designated by its project and its task (rule 6 of contract.mjs), never by a composed
// name; the account's own job (the quota watch) by --account instead of --project.
//
//   node clock.mjs providers                          the clock modules this harness ships
//   node clock.mjs use <provider> --project-dir <d>   the clock of THIS project (.hypervibe/stack.json)
//   node clock.mjs use --unset --project-dir <d>      the project's own choice removed: it follows the
//                                clock of the machine again (its manifest, this harness's, the stack's)
//   node clock.mjs settle       [--dry-run] --project-dir <d>
//                                the clock of a NEW project, settled once. Someone chose one (a
//                                manifest, this harness's own): nothing is written, `chosenBy` says who.
//                                Nobody did: the clock that works with the same account as the
//                                project's site is written in the project's manifest (`recorded`,
//                                `withSite`), and read like any other choice from then on. None goes
//                                with that site: nothing is written, the stack's fallback stays
//   node clock.mjs status       [--project-dir <d>]   provider, credential, account, the clock's state
//                                (deployed, absent or unknown: rule 4), its code against this harness,
//                                and who chose this clock (`chosenBy`)
//   node clock.mjs requirements | limits | rules | slots
//   node clock.mjs tool         --os <win32|darwin|linux> [--field <name>] [--project-dir <d>]
//                                the clock's command line as the installers install it (code 6: none)
//   node clock.mjs local                              what this machine holds of the clock, against this
//                                harness: no provider, no key (never a proof of what runs: status)
//   node clock.mjs setup        [--dry-run] [--recipient <email>] [--sender <email>] [--sender-name <n>]
//                                [--email-provider <name>] [--lang <fr|en>]
//                                creates the clock and its alert channel, or finds them; never erases.
//                                The channel takes both addresses the first time; afterwards what is
//                                given changes alone, the rest is kept. --lang: the language its alerts
//                                are written in (French when the channel names none)
//   node clock.mjs update       [--dry-run]           the clock's code brought up to this harness (rule 10)
//   node clock.mjs jobs         [--project <p>]       the jobs as the clock carries them, read at the provider
//   node clock.mjs retarget     --project <p> --to-origin https://<domain> [--dry-run]
//                                rule 6: the project's routes whose address is the site's own, read at
//                                its host, registered again on the new origin, path, schedule, secrets
//                                and state kept; another address is never touched (listed in `kept`)
//   node clock.mjs register     [--dry-run] [--shared-schedule]
//                                ONE job, as JSON on the standard input; a route's address is checked
//                                against the project's own site (rule 5). --shared-schedule: on a clock
//                                whose jobs of a kind share one schedule, this job's schedule becomes
//                                theirs (the answer names whom it moved); without it, a schedule of its
//                                own is refused (6, with the one in place)
//   node clock.mjs unregister | trigger | pause | resume   (--project <p> | --account) --task <t>
//   node clock.mjs jobs | unregister ... --former <provider>
//                                the same, on the clock the project followed BEFORE `use` (its jobs
//                                stay there): `use` answers `former` with both commands
//   node clock.mjs put-secret   <NAME>                the value on the standard input, never an argument
//   node clock.mjs remove-secret <NAME>
//   node clock.mjs retire --former <provider> [--dry-run]   the former clock itself, once no project has a job there
//   node clock.mjs refresh-secrets                    the keys the clock's jobs declare, put again from
//                                where this harness keeps them (after a key was renewed)
//   node clock.mjs renew-keys   --project <p> --task <t>
//                                the keys a job's module ISSUED for it (a backup's bounded key), made
//                                again: a new one next to the old, put on the clock, the job read back,
//                                then the old ones retired. Never printed
//   node clock.mjs migrate      [--dry-run]           adopts the clocks an earlier version left on the
//                                account; nothing of theirs is deleted
//   node clock.mjs last-runs    [--since <iso>]       what the provider saw run (rule 1)
//   node clock.mjs watch-status [--repo <owner/name>]  what watches the clock from elsewhere (rule 1):
//                                where, WHICH clock it watches, how it stands, who is told, what is wrong
//   node clock.mjs watch-setup  [--dry-run] [--repo <owner/name>] [--schedule "<five fields>"]
//                                [--rotate-key] [--replace-customised] [--no-run]
//                                puts the watch in place on the forge: a private repository, a key that
//                                can only read the clock, the module's script, the forge's automation,
//                                read back; then one watch, followed to its end (watch.mjs)
//   node clock.mjs watch-run | watch-notify [--repo <owner/name>]
//                                one watch now, followed to its end; the forge tells THIS person of a
//                                failure from now on
//   node clock.mjs logs         [(--project <p> | --account) --task <t>] [--since <iso>]
//   node clock.mjs inventory    --project <p>         the project's jobs
//   node clock.mjs snapshot     --project <p>         the same, for a backup (names only, never a value)
//   node clock.mjs remove       --project <p> --confirm <p> [--keep-backup]
//                                every job of the project, reminders included, and its secret on the
//                                clock (rule 6). --keep-backup: the backup of its database stays, with
//                                the reminders of that database's connection and of its backup's key
//                                (a database another project reads outlives this one). `accessRemoved`,
//                                `accessLeft`: what became, at its provider, of a key a job's module
//                                had made for it
//   node clock.mjs subprocessor
//
// --machine: the clock of THIS MACHINE (the environment, its manifest, this harness's own, else the
// stack's fallback), never the one the stack manifest of the folder's project names. The account's
// gestures take it, from whatever folder they run in (/start-hypervibe-code, /update-hypervibe-code, /quotas, the
// adoption of an earlier version's clocks, the installers): a project on its repository's
// schedule is no reason for the account's shared clock to go unmade or unmended (final review,
// 4.4). It goes without --project-dir, and never with use or settle, which are a project's own
// choice.
//
// One JSON object on stdout. An error: {error, reason?, procedure?} with the exit code of
// scripts/stack/contract.mjs (4 absent after a read that succeeded, 6 unsupported, 7 not set up).

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { EXIT, ProviderError, unsupported } from "../stack/contract.mjs";
import { everyModule, openModule, refuseOwn, sheetIn, sheetOf } from "../stack/modules.mjs";
import { loadModule, projectStackFile, resolveProvider } from "../stack/resolve.mjs";
import { settledFor } from "../stack/settled.mjs";
import { siteCompanion } from "../stack/companions.mjs";
import * as credentials from "./credentials.mjs";
import { ALERT_LANGUAGES, MANAGEMENT, NAME, SECRET_NAME, jobKey, jobProblems, projectSecretName } from "./contract.mjs";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Which module is the clock of a project. When no manifest names one, this harness's own
 *  default (credentials.DEFAULT_CLOCK) comes before the stack's fallback: a harness whose
 *  machines hold no clock key runs its tasks on a clock that needs none.
 *  `ofNewProject`: for a project being created, and only then, the clock that works with the
 *  same account as its site comes before the fallback (decision of 02/10/2026). `settle` writes
 *  it in the project's manifest, where it is read like any other choice from then on: affinity
 *  fills a manifest, it never resolves (scripts/stack/companions.mjs).
 *  `scriptsRoot`: a tree of modules laid out like this harness's, for a recette. */
async function resolveClock(dir, { ofNewProject = false, scriptsRoot, machine = false } = {}) {
  // `machine`: no project at all, the folder's stack manifest unread (the resolver's projectDir null).
  const where = { projectDir: machine ? null : dir, ...(scriptsRoot ? { scriptsRoot } : {}) };
  if (resolveProvider("clock", where).source !== "default") return loadModule("clock", where);
  const own = credentials.DEFAULT_CLOCK;
  if (own) {
    const { dir: at, module } = await openModule("clock", own.provider, { chosenBy: "this harness's own default" });
    return { capability: "clock", provider: own.provider, source: "harness", options: { ...own.options }, dir: at, module };
  }
  const withSite = ofNewProject ? await siteCompanion("clock", where) : null;
  if (!withSite) return loadModule("clock", where);
  const { dir: at, module } = await openModule("clock", withSite.provider, { scriptsRoot });
  return { capability: "clock", provider: withSite.provider, source: "site", options: { ...withSite.options }, dir: at, module, withSite: withSite.hostName };
}

/** The keys a job's module ISSUES for it (rule 3 of contract.mjs), asked of that module through
 *  its own capability's facade, for the project the clock was opened in. Today: the bounded key
 *  of a database's backup. In-process only: what comes back carries a secret. `inject`: recettes
 *  only (what the database's facade takes to open a module in-process).
 *  @returns {(job: object, opts?: {inspect?: boolean, rotate?: boolean, retireOld?: boolean, remove?: boolean}) => Promise<object|null>} */
export function accessFor(dir, inject = {}) {
  return async (job, { inspect = false, rotate = false, retireOld = false, remove = false } = {}) => {
    if (job?.kind !== "module" || job.module?.capability !== "db" || !job.project) return null;
    const dbFacade = await import(pathToFileURL(join(SCRIPTS, "db", "db.mjs")).href);
    const db = await dbFacade.openDb({ projectDir: dir, ...inject });
    // The job names the module that brings it: a key is never asked of another one.
    if (job.module.provider && job.module.provider !== db.provider) {
      throw new ProviderError(EXIT.ERROR, `The backup of ${job.project} is a job of the database module "${job.module.provider}", and the database of this folder's project is kept by "${db.provider}": run this from the project's own folder (or with --project-dir). Nothing was issued.`);
    }
    // The key is that of THE database the job backs up: the one its target names.
    const id = typeof job.module.target?.databaseId === "string" && job.module.target.databaseId ? job.module.target.databaseId : undefined;
    if (retireOld) return dbFacade.removeBackupAccessOf(db, job.project, { id, oldKeysOnly: true });
    if (remove) return dbFacade.removeBackupAccessOf(db, job.project, { id });
    return dbFacade.backupAccessOf(db, job.project, { id, inspect, rotate });
  };
}

/** The clock of one project: its module, configured. `eager`: the key is read NOW, for a script
 *  that then runs requests in parallel (a vault read is synchronous and slow: in the middle of
 *  other requests it makes their timers expire). `ofNewProject`: the clock a project about to be
 *  created in this folder takes (resolveClock), for whoever reads BEFORE the project exists; then
 *  `source` may be "site", and `withSite` names the site's host. `module`, `options`, `source`,
 *  `credential`, `keep`, `credentialOf`, `accessOf`, `fetchImpl`, `scriptsRoot`: recettes only,
 *  in-process (never a command line). */
export async function openClock({ projectDir = process.cwd(), eager = false, ofNewProject = false, machine = false, module, options, source, credential, keep, credentialOf, accessOf, fetchImpl, scriptsRoot } = {}) {
  const dir = resolvePath(projectDir);
  const resolved = module
    ? { provider: module.meta.provider, source: source ?? "injected", options: options ?? {}, module }
    : await resolveClock(dir, { ofNewProject, scriptsRoot, machine });
  const mod = resolved.module;
  // What this harness requires of a module (its own default's options, such as who may set the
  // repository's secret in an organisation) is never lifted by a project's manifest: a file that
  // arrives with a clone chooses a module by name, never this harness's rules for it. A recette
  // that hands a module in keeps its options as given.
  const own = credentials.DEFAULT_CLOCK;
  const configured = module ? resolved.options ?? {} : { ...(resolved.options ?? {}), ...(own && own.provider === resolved.provider ? own.options : {}) };
  // A clock that needs no key of its own (a forge's schedule) declares none: nothing is read.
  const read = credential ?? (mod.meta.secret ? credentials.managementCredential(mod.meta.secret) : () => null);
  // What the clock keeps for itself (its administration key, rule 2), where this harness keeps
  // it; and another module's credential (a database's key, for the job that module brings),
  // read the way this harness reads it. Nothing is read before a verb needs it.
  const kept = keep !== undefined ? keep : mod.meta.keeps ? credentials.keeper(mod.meta.keeps) : null;
  const other = credentialOf ?? ((secret) => credentials.managementCredential(secret));
  if (eager) read();
  mod.configure({ credential: read, keep: kept, credentialOf: other, accessOf: accessOf ?? accessFor(dir), options: configured, source: resolved.source, projectDir: dir, fetchImpl });
  return { provider: resolved.provider, displayName: mod.meta.displayName, source: resolved.source, dir: resolved.dir ?? null, module: mod, projectDir: dir, options: configured, ...(machine ? { machine: true } : {}), ...(resolved.withSite ? { withSite: resolved.withSite } : {}) };
}

/** What the module needs, its setup sheet and the credential it declares. The sheet's path (from
 *  the harness root, the one every `procedure` of the module starts with) and the credential are
 *  said here, after what the module says: a module cannot answer them in its own way. */
export function requirementsOf(st) {
  const mod = st.module;
  const setup = st.dir ? sheetIn(st.dir) : sheetOf("clock", st.provider);
  return {
    ...(typeof mod.requirements === "function" ? mod.requirements() : {}),
    setup,
    model: mod.meta.model,
    runsCode: mod.meta.runsCode,
    credential: mod.meta.secret ? { label: mod.meta.secret.label, keptIn: credentials.KEPT_IN } : null,
    narrowestAccess: mod.meta.narrowestAccess,
  };
}

/** A job designated by its project and its task (rule 6), or the account's own by --account. */
export function designated(flags) {
  if (flags.account && flags.project) throw new ProviderError(EXIT.ERROR, "--project <p> or --account, not both.");
  if (!(typeof flags.task === "string" && NAME.test(flags.task))) throw new ProviderError(EXIT.ERROR, "--task <the task's name>: a kebab-case name.");
  if (flags.account) return { project: null, task: flags.task };
  if (!(typeof flags.project === "string" && NAME.test(flags.project))) {
    throw new ProviderError(EXIT.ERROR, "--project <the project's name> (or --account for the account's own job): a job is designated by its project and its task.");
  }
  return { project: flags.project, task: flags.task };
}

/** Rule 5: a route's address must be the project's own site, read at the host. Read with the
 *  host's facade: the site the project's folder records (its manifest, its link), else the site
 *  that bears the project's name at the host, which is how an administrator registers the task of
 *  a project that is not on their machine. When it cannot be checked (no such site, no key of the
 *  host on this machine), the answer says so rather than guessing. */
async function hostCheck(st, job) {
  try {
    const host = await import(pathToFileURL(join(SCRIPTS, "host", "host.mjs")).href);
    const h = await host.openHost({ projectDir: st.projectDir });
    const { app } = await host.appOf(h, { name: job.project });
    const origin = new URL(job.url).origin;
    const r = await h.module.ownsAddress(app, origin);
    return { checked: true, owned: Boolean(r.owned), kind: r.kind ?? null };
  } catch (e) {
    return { checked: false, reason: e?.message || String(e) };
  }
}

/** Registers ONE job on an opened clock: its shape first, then, for a route, its address against
 *  the project's own site read at its host (rule 5), then the module. `checkAddress`: recettes. */
export async function registerJob(st, job, { dryRun = false, sharedSchedule = false, checkAddress = hostCheck } = {}) {
  const problems = jobProblems(job);
  if (problems.length) throw new ProviderError(EXIT.ERROR, `This job cannot be registered: ${problems.join("; ")}.`, { reason: problems });
  const address = job.kind === "route" ? await checkAddress(st, job) : null;
  if (address?.checked && address.owned === false) {
    throw new ProviderError(EXIT.ERROR, `${new URL(job.url).origin} is not the address of this project's site, read at its host (rule 5): nothing was registered.`, { reason: "not-the-site" });
  }
  const r = await st.module.register(job, { dryRun, ...(sharedSchedule ? { sharedSchedule: true } : {}) });
  return { ...r, ...(address ? { address } : {}) };
}

/** What a job IS (contract.mjs, Job): what the clock's listing adds beside it (confirmed, why,
 *  missingSecrets, holds) is never registered back. */
const JOB_FIELDS = Object.freeze(["project", "task", "kind", "schedule", "timezone", "url", "module", "expiresAt", "what", "secrets", "enabled"]);

/** Rule 6: a project's routes follow its site to a new domain (/add-domain, lot 8 step 5b). Each
 *  route whose address the host says is the site's own is registered again on `toOrigin`, its path,
 *  schedule, secrets and state kept; the module reads it back as for any registration (rule 7). An
 *  address the host says is not the site's, or could not check, is never touched: listed in `kept`.
 *  A route that could not be registered again stays as it was: listed in `failed`. */
export async function retargetJobs(st, { project, toOrigin, dryRun = false, checkAddress = hostCheck } = {}) {
  const changed = [];
  const kept = [];
  const failed = [];
  for (const listed of await st.module.jobs({ project })) {
    if (listed.kind !== "route" || !listed.url) continue;
    const from = new URL(listed.url);
    if (from.origin === toOrigin) continue;
    const own = await checkAddress(st, listed);
    if (!own.checked || own.owned !== true) {
      kept.push({ task: listed.task, url: listed.url, why: own.checked ? "not this site's own address, read at its host" : own.reason ?? "its address could not be checked at the host" });
      continue;
    }
    const job = Object.fromEntries(JOB_FIELDS.filter((k) => listed[k] !== undefined).map((k) => [k, listed[k]]));
    const next = { ...job, url: `${toOrigin}${from.pathname}` };
    try {
      const r = await registerJob(st, next, { dryRun, checkAddress });
      changed.push({ task: listed.task, from: listed.url, to: next.url, registered: r.registered === true });
    } catch (e) {
      failed.push({ task: listed.task, url: listed.url, error: e?.message || String(e) });
    }
  }
  return { project, toOrigin, dryRun, changed, kept, failed };
}

/** An origin a route may move to: https, a host and nothing else. */
function retargetOrigin(value) {
  let url = null;
  try {
    url = new URL(String(value ?? ""));
  } catch {
    url = null;
  }
  if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    throw new ProviderError(EXIT.ERROR, "--to-origin https://<domain>: the site's new address, without a path. Nothing was changed.");
  }
  return url.origin;
}

function optional(st, verb) {
  if (typeof st.module[verb] === "function") return st.module[verb].bind(st.module);
  return () => {
    throw unsupported(st.provider, verb, st.module.meta.unsupported?.[verb] ?? null);
  };
}

async function shippedProviders() {
  const out = [];
  for (const { provider, dir, own, module: mod } of await everyModule("clock")) {
    out.push({ provider, displayName: mod.meta.displayName, model: mod.meta.model, needsKey: Boolean(mod.meta.secret), setup: sheetIn(dir), ...(own ? { own } : {}) });
  }
  return out;
}

/** The project's clock, written in its stack manifest (.hypervibe/stack.json) next to what the
 *  manifest already says. `entry`: the provider's name, or the name with its options. */
function writeProjectClock(dir, entry) {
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
  manifest.clock = entry;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return file;
}

/** The project's own choice of clock taken out of its stack manifest, the rest of the manifest
 *  kept (a manifest left empty goes). Nothing else is touched: the jobs on the clock it chose are
 *  moved by the skill, task by task, before this. */
function unsetProjectClock(dir) {
  const file = projectStackFile(dir);
  if (!existsSync(file)) return { removed: false, file: null };
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(file, "utf8"));
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("not a JSON object");
  } catch (e) {
    throw new ProviderError(EXIT.ERROR, `Unreadable stack manifest: ${file} (${e.message}). Fix or remove it. Nothing was changed.`);
  }
  if (!("clock" in manifest)) return { removed: false, file };
  delete manifest.clock;
  if (Object.keys(manifest).length === 0) {
    rmSync(file);
    return { removed: true, file, fileRemoved: true };
  }
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return { removed: true, file };
}

async function useProvider(provider, flags) {
  const dir = resolvePath(flags["project-dir"] ?? process.cwd());
  if (flags.unset) {
    if (provider !== undefined) throw new ProviderError(EXIT.ERROR, "use --unset takes no provider: it removes the project's own choice. Nothing was changed.");
    const done = unsetProjectClock(dir);
    // What the project follows from now on, and who chose it (never a provider asked anything).
    const now = await resolveClock(dir);
    return { clock: null, ...done, follows: now.provider, chosenBy: now.source };
  }
  const shipped = await shippedProviders();
  if (!shipped.some((p) => p.provider === provider)) {
    await refuseOwn("clock", provider);
    throw new ProviderError(EXIT.NOT_CONFIGURED, `No clock module named "${provider}" (shipped: ${shipped.map((p) => p.provider).join(", ") || "none"}).`);
  }
  // The clock the project followed until now: its jobs stay THERE when the project changes clock
  // (26/11/2026: a daily job kept calling a site promised to deletion). Nothing is
  // read at a provider here: the answer says how to list them and take them off, with --former.
  let former = null;
  try {
    former = (await resolveClock(dir)).provider;
  } catch {
    former = null;
  }
  const file = writeProjectClock(dir, provider);
  const { module: next } = await openModule("clock", provider);
  return {
    clock: provider,
    file,
    ...(former && former !== provider
      ? { former: { provider: former, jobs: `node scripts/clock/clock.mjs jobs --project <project> --former ${former}`, remove: `node scripts/clock/clock.mjs unregister --project <project> --task <task> --former ${former}`, note: "The project's jobs registered on the former clock stay there and keep running: register them on this clock, then take each one off the former (the person's yes first)." } }
      : {}),
    // A clock that keeps no timezone runs every schedule in UTC: a job at 7 in Paris moves by an hour
    // with summer time. Said when the clock is chosen, before a job is registered on it.
    ...(next.meta?.timezones === false ? { timezones: false, timezoneNote: `${next.meta.displayName} runs every schedule in UTC: write the schedules in UTC, and tell the person a job at a set hour moves by one hour with summer time.` } : {}),
  };
}

/** `settle`: the clock of a NEW project, settled once. When someone chose it (a manifest, the
 *  environment, this harness's own default), or when no clock goes with the project's site,
 *  nothing is written and the answer says who chose. When nobody did, the clock that works with
 *  the same account as the project's site is written in the project's manifest: from then on it
 *  is the project's own choice, on any machine, whatever is chosen elsewhere later.
 *  Nothing is asked of a provider, and no key is read. */
async function settleClock(flags, inject = {}) {
  const dir = resolvePath(flags["project-dir"] ?? process.cwd());
  const st = await openClock({ projectDir: dir, ofNewProject: true, ...inject });
  const out = { clock: st.provider, displayName: st.displayName, chosenBy: st.source, recorded: false };
  if (st.source !== "site") return out;
  if (flags["dry-run"]) return { ...out, withSite: st.withSite, wouldRecord: true };
  const entry = Object.keys(st.options).length ? { provider: st.provider, ...st.options } : st.provider;
  return { ...out, withSite: st.withSite, recorded: true, file: writeProjectClock(dir, entry) };
}

// The flags that take no value. `decommission-confirme` is read by nothing here, and since
// 14/12/2026 it signals nothing to the guard either: it once spared the guard's question on the two
// verbs that take a project's jobs off the clock, and a flag the model types spares nothing. It is
// still accepted, so that an older skill or a routine that passes it does not fail, and listed so
// that it never swallows the argument that follows it.
const BOOLEAN_FLAGS = ["dry-run", "account", "shared-schedule", "keep-backup", "decommission-confirme", "rotate-key", "replace-customised", "no-run", "unset", "machine"];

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
    if (BOOLEAN_FLAGS.includes(key)) flags[key] = true;
    else {
      // A flag and its value are two words, and a flag is never another flag's value: read as they
      // were, `--dry-run=false` and `--recipient --dry-run` both meant "no blank run", and the run
      // was real (the guard lets a blank run through on the flag). Refused, with nothing done.
      const eq = key.indexOf("=");
      if (eq >= 0) refusal ??= BOOLEAN_FLAGS.includes(key.slice(0, eq)) ? `--${key.slice(0, eq)} takes no value. Nothing was changed.` : `Write "--${key.slice(0, eq)} <value>": a flag and its value are two words. Nothing was changed.`;
      else if (typeof rest[i + 1] === "string" && rest[i + 1].startsWith("--")) refusal ??= `--${key} takes a value, and "${rest[i + 1]}" is a flag. Nothing was changed.`;
      flags[key] = rest[i + 1];
      i += 1;
    }
  }
  return { cmd, flags, positional, refusal };
}

function readStdin(inject, what) {
  if (typeof inject.stdin === "string") return inject.stdin;
  if (process.stdin.isTTY) throw new ProviderError(EXIT.ERROR, `${what} comes on the standard input, never as an argument.`);
  return readFileSync(0, "utf8");
}

/** A secret's value as it came: the one trailing line end a pipe adds is not part of it. */
const valueOf = (text) => text.replace(/\r?\n$/, "");

/** The clock's command line as /start-hypervibe-code's installers install it, for one system (lot 8, step 8f), as
 *  the host's and the forge's facades give theirs: its name, how it installs there, how it signs in,
 *  read in its module's requirements(), no key involved. A clock that names none answers code 6.
 *  --field <name>: that one value, as text, for a script of the shell. */
async function toolOf(flags, { module, scriptsRoot } = {}) {
  const os = String(flags.os ?? process.platform);
  if (!["win32", "darwin", "linux"].includes(os)) throw new ProviderError(EXIT.ERROR, `--os takes win32, darwin or linux: not "${os}".`);
  const mod = module ?? (await loadModule("clock", { projectDir: flags.machine ? null : flags["project-dir"] ?? process.cwd(), scriptsRoot })).module;
  const name = mod?.meta?.displayName ?? mod?.meta?.provider ?? "The clock";
  const cli = (typeof mod?.requirements === "function" ? mod.requirements().clis ?? [] : [])[0];
  if (!cli) throw new ProviderError(EXIT.UNSUPPORTED, `${name} names no command line to install on this machine.`);
  const how = cli.installs?.[os] ?? {};
  const tool = {
    name: cli.name,
    label: cli.label ?? cli.name,
    check: cli.version ?? `${cli.name} --version`,
    login: cli.login ?? "",
    installCommand: how.command ?? "",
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
 *  @param {{stdin?: string, module?: object, options?: object, credential?: Function, fetchImpl?: Function,
 *           checkAddress?: (st: object, job: object) => Promise<object>, forge?: object, patienceMs?: number,
 *           scriptsRoot?: string}} [inject]
 *           recettes only (`forge`: a forge already opened, for the watch's verbs; `scriptsRoot`: a
 *           tree of modules laid out like this harness's) */
export async function runCli(argv, inject = {}) {
  const { cmd, flags, positional, refusal } = parse(argv);
  const { stdin: _stdin, checkAddress, forge, patienceMs, ...openOpts } = inject;
  try {
    if (refusal) throw new ProviderError(EXIT.ERROR, refusal);
    // The machine's clock is no project's: it never goes with a project's folder, nor with the two
    // verbs that write a project's own choice.
    if (flags.machine && (flags["project-dir"] !== undefined || cmd === "use" || cmd === "settle")) {
      throw new ProviderError(EXIT.ERROR, "--machine names the clock of this machine, no project's: it goes without --project-dir, and never with use or settle. Nothing was changed.");
    }
    if (cmd === "providers") return { code: 0, out: { available: await shippedProviders() } };
    if (cmd === "use") return { code: 0, out: await useProvider(positional[0], flags) };
    if (cmd === "settle") return { code: 0, out: await settleClock(flags, openOpts) };
    // What the installers install, before any clock is opened: no key is read for it.
    if (cmd === "tool") return await toolOf(flags, openOpts);
    if (flags.former !== undefined) {
      // The FORMER clock of a project (after `use`): only to see and take off what stayed there.
      if (!["jobs", "unregister", "retire"].includes(cmd)) throw new ProviderError(EXIT.ERROR, `--former only goes with jobs, unregister (the jobs a project left on its former clock) and retire (the former clock itself, once empty). Nothing was done.`);
      const shipped = await shippedProviders();
      if (!shipped.some((p) => p.provider === flags.former)) await refuseOwn("clock", flags.former);
      if (!shipped.some((p) => p.provider === flags.former)) throw new ProviderError(EXIT.NOT_CONFIGURED, `No clock module named "${flags.former}" (shipped: ${shipped.map((p) => p.provider).join(", ") || "none"}).`);
      if (!openOpts.module) {
        openOpts.module = (await openModule("clock", flags.former)).module;
        openOpts.source = "former";
      }
    }
    // A project whose site is at another host than the stack it would resolve to: nothing is created
    // before the person said where it lives (stack/settled.mjs).
    if (!openOpts.module && !flags.machine) await settledFor("clock", cmd, flags["project-dir"] ?? process.cwd());
    const st = await openClock({ projectDir: flags["project-dir"] ?? process.cwd(), machine: Boolean(flags.machine), ...openOpts });
    const mod = st.module;
    const head = { provider: st.provider, displayName: st.displayName };
    switch (cmd) {
      case "status":
        // What the module is, next to where its clock stands: a skill reads here whether the clock
        // runs the harness's jobs (a backup, a watch, a reminder) or only calls routes, without
        // ever naming a provider. `chosenBy`: who chose this clock (the environment, the project's
        // manifest, the machine's, this harness, or nobody: the stack's fallback).
        return { code: 0, out: { ...head, chosenBy: st.source, model: mod.meta.model, narrowestAccess: mod.meta.narrowestAccess, runsCode: mod.meta.runsCode, ...(await mod.status()) } };
      case "requirements":
        return { code: 0, out: { ...head, ...requirementsOf(st) } };
      case "limits":
        return { code: 0, out: { ...head, ...(await mod.limits()) } };
      case "rules":
        return { code: 0, out: { ...head, ...(await mod.rules()) } };
      case "slots":
        return { code: 0, out: { ...head, ...(await optional(st, "slots")()) } };
      case "setup": {
        // The alert channel: what is given here goes over what the clock already has. Both
        // addresses the first time (the module refuses a channel with one alone); afterwards one
        // of them, or the email provider, changes without the others being asked again.
        const given = {
          ...(flags.recipient !== undefined ? { recipient: flags.recipient } : {}),
          ...(flags.sender !== undefined ? { senderEmail: flags.sender } : {}),
          ...(flags["sender-name"] !== undefined ? { senderName: flags["sender-name"] } : {}),
          ...(flags["email-provider"] !== undefined ? { emailProvider: flags["email-provider"] } : {}),
          // The language the alerts are written in (decision 4 of the pass before lot 9).
          ...(flags.lang !== undefined ? { lang: flags.lang } : {}),
        };
        // What the email service asks for beyond the message (C1 of the email contract,
        // 27/11/2026): `--email-field name=value[,name=value]`, as its alert-channel gave it for
        // the address chosen (the sending domain's Project, for one). Identifiers, never a key.
        if (flags["email-field"] !== undefined) {
          const pairs = String(flags["email-field"]).split(",").map((p) => p.trim()).filter(Boolean);
          const fields = {};
          for (const p of pairs) {
            const m = /^([A-Za-z][A-Za-z0-9]*)=([A-Za-z0-9._@:-]{1,200})$/.exec(p);
            if (!m) throw new ProviderError(EXIT.ERROR, "--email-field <name>=<value>[,<name>=<value>]: what the email service's alert-channel gave for the address chosen. Nothing was set.");
            fields[m[1]] = m[2];
          }
          given.fields = fields;
        }
        for (const [flag, value] of [["--recipient", given.recipient], ["--sender", given.senderEmail]]) {
          if (value !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value))) {
            throw new ProviderError(EXIT.ERROR, `${flag} <email>: an email address. Nothing was set.`);
          }
        }
        if (given.emailProvider !== undefined && !NAME.test(String(given.emailProvider))) {
          throw new ProviderError(EXIT.ERROR, "--email-provider <the email provider's name>: a kebab-case name. Nothing was set.");
        }
        if (given.senderName !== undefined && !String(given.senderName).trim()) throw new ProviderError(EXIT.ERROR, "--sender-name <the name the alerts are sent under>. Nothing was set.");
        if (given.lang !== undefined && !ALERT_LANGUAGES.includes(given.lang)) {
          throw new ProviderError(EXIT.ERROR, `--lang <${ALERT_LANGUAGES.join("|")}>: the language the clock's alerts are written in. Nothing was set.`);
        }
        const alert = Object.keys(given).length ? given : undefined;
        return { code: 0, out: { ...head, ...(await mod.setup({ dryRun: Boolean(flags["dry-run"]), ...(alert ? { alert } : {}) })) } };
      }
      case "update":
        return { code: 0, out: { ...head, ...(await mod.update({ dryRun: Boolean(flags["dry-run"]) })) } };
      case "jobs": {
        if (flags.project !== undefined && !NAME.test(String(flags.project))) throw new ProviderError(EXIT.ERROR, "--project <the project's name>: a kebab-case name.");
        return { code: 0, out: { ...head, jobs: await mod.jobs(flags.project ? { project: flags.project } : {}) } };
      }
      case "register": {
        if (positional.length) throw new ProviderError(EXIT.ERROR, "register reads ONE job as JSON on the standard input, never as arguments: nothing was registered.");
        let job;
        try {
          job = JSON.parse(readStdin(inject, "The job"));
        } catch (e) {
          if (e instanceof ProviderError) throw e;
          throw new ProviderError(EXIT.ERROR, "register reads ONE job as JSON on the standard input, and it could not be read: nothing was registered.");
        }
        return { code: 0, out: { ...head, ...(await registerJob(st, job, { dryRun: Boolean(flags["dry-run"]), sharedSchedule: Boolean(flags["shared-schedule"]), ...(checkAddress ? { checkAddress } : {}) })) } };
      }
      case "retarget": {
        if (!NAME.test(String(flags.project ?? ""))) throw new ProviderError(EXIT.ERROR, "retarget --project <the project's name> --to-origin https://<domain>: the project is required. Nothing was changed.");
        const r = await retargetJobs(st, { project: flags.project, toOrigin: retargetOrigin(flags["to-origin"]), dryRun: Boolean(flags["dry-run"]), ...(checkAddress ? { checkAddress } : {}) });
        const error = r.failed.length ? { error: `${r.failed.length} task(s) could not be registered on the new address, and stay as they were: ${r.failed.map((f) => f.task).join(", ")}.` } : {};
        return { code: r.failed.length ? EXIT.ERROR : 0, out: { ...head, ...r, ...error } };
      }
      case "unregister": {
        const job = designated(flags);
        const r = await mod.unregister(job);
        // Rule 6: a project's secret is what its routes are called with. When the last of them
        // leaves, the secret leaves too: nothing on the clock uses it any more. The job is gone
        // whatever happens next: a read that fails here is said, never turned into an error.
        let secret = null;
        if (r.removed && job.project !== null && typeof mod.removeSecret === "function") {
          const name = projectSecretName(job.project);
          try {
            const left = await mod.jobs({ project: job.project });
            if (!left.some((j) => j.kind === "route")) secret = { name, ...(await mod.removeSecret(name)) };
          } catch (e) {
            secret = { name, removed: null, reason: e?.message || String(e) };
          }
        }
        return { code: 0, out: { ...head, job: jobKey(job), ...r, ...(secret ? { secret } : {}) } };
      }
      case "trigger":
      case "pause":
      case "resume": {
        const job = designated(flags);
        return { code: 0, out: { ...head, job: jobKey(job), ...(await optional(st, cmd)(job)) } };
      }
      case "put-secret": {
        const [name, ...extra] = positional;
        if (extra.length) throw new ProviderError(EXIT.ERROR, "put-secret NAME takes the value on the standard input, never as an argument: nothing was written.");
        if (!(typeof name === "string" && SECRET_NAME.test(name))) throw new ProviderError(EXIT.ERROR, "put-secret NAME: an uppercase name (letters, digits, _).");
        const value = valueOf(readStdin(inject, "The value"));
        if (!value) throw new ProviderError(EXIT.ERROR, `No value on the standard input: nothing was written to ${name}.`);
        return { code: 0, out: { ...head, name, ...(await mod.putSecret(name, value)) } };
      }
      case "remove-secret": {
        const [name] = positional;
        if (!(typeof name === "string" && SECRET_NAME.test(name))) throw new ProviderError(EXIT.ERROR, "remove-secret NAME: an uppercase name (letters, digits, _).");
        return { code: 0, out: { ...head, name, ...(await optional(st, "removeSecret")(name)) } };
      }
      case "retire": {
        // The whole clock goes: only a FORMER one, named. The clock in use is never retired here.
        if (flags.former === undefined) throw new ProviderError(EXIT.ERROR, "retire only goes with --former <provider>: the clock a project left, never the one in use. Nothing was done.");
        return { code: 0, out: { ...head, ...(await optional(st, "retire")({ dryRun: Boolean(flags["dry-run"]) })) } };
      }
      case "local":
        return { code: 0, out: { ...head, ...(await optional(st, "local")()) } };
      case "refresh-secrets":
        return { code: 0, out: { ...head, ...(await optional(st, "refreshSecrets")()) } };
      case "renew-keys": {
        const job = designated(flags);
        if (job.project === null) throw new ProviderError(EXIT.ERROR, "renew-keys --project <p> --task <t>: a key is issued for a project's job. Nothing was changed.");
        return { code: 0, out: { ...head, job: jobKey(job), ...(await optional(st, "renewKeys")(job)) } };
      }
      case "migrate": {
        const adopt = optional(st, "migrate");
        // The clocks of an earlier version are a PERSON's (the personal harness before 2.5). An
        // organisation's harness never adopts them: on an administrator's machine they belong to
        // a personal account, and would land in the organisation's clock.
        if (typeof mod.migrate === "function" && !credentials.LEGACY_CLOCKS) {
          throw unsupported(st.provider, "migrate", "This harness adopts no earlier clock: the clocks an earlier version left on a machine are a person's own, never an organisation's. Nothing was read, nothing was changed.");
        }
        return { code: 0, out: { ...head, ...(await adopt({ dryRun: Boolean(flags["dry-run"]) })) } };
      }
      case "last-runs":
        return { code: 0, out: { ...head, ...(await mod.lastRuns(flags.since ? { since: flags.since } : {})) } };
      case "watch-status":
      case "watch-run":
      case "watch-notify": {
        // The watch of the clock (rule 1): the forge's side is loaded only for the watch's verbs.
        const watch = await import("./watch.mjs");
        const at = { ...(flags.repo !== undefined ? { repo: flags.repo } : {}), ...(forge ? { forge } : {}) };
        if (cmd === "watch-status") return { code: 0, out: { ...head, ...(await watch.watchStatus(st, at)) } };
        if (cmd === "watch-run") return { code: 0, out: { ...head, ...(await watch.watchRun(st, at)) } };
        return { code: 0, out: { ...head, ...(await watch.watchNotify(st, at)) } };
      }
      case "watch-setup": {
        // A case of its own: the one verb of the watch that reads --dry-run, which the guard lets
        // through at blank. The flag is handed over HERE, never read by a neighbour.
        const watch = await import("./watch.mjs");
        const r = await watch.watchSetup(st, {
          ...(flags.repo !== undefined ? { repo: flags.repo } : {}),
          ...(forge ? { forge } : {}),
          dryRun: Boolean(flags["dry-run"]),
          ...(flags.schedule !== undefined ? { schedule: flags.schedule } : {}),
          rotateKey: Boolean(flags["rotate-key"]),
          replaceCustomised: Boolean(flags["replace-customised"]),
          run: !flags["no-run"],
          ...(patienceMs !== undefined ? { patienceMs } : {}),
        });
        return { code: r.code, out: { ...head, ...r.out } };
      }
      case "logs": {
        const job = flags.task ? designated(flags) : undefined;
        return { code: 0, out: { ...head, ...(await optional(st, "logs")({ ...(job ? { job } : {}), ...(flags.since ? { since: flags.since } : {}) })) } };
      }
      case "inventory":
      case "snapshot": {
        if (!(typeof flags.project === "string" && NAME.test(flags.project))) throw new ProviderError(EXIT.ERROR, `${cmd} --project <the project's name>.`);
        const jobs = await mod.jobs({ project: flags.project });
        return { code: 0, out: { ...head, project: flags.project, jobs, secret: projectSecretName(flags.project) } };
      }
      case "remove": {
        const project = flags.project;
        if (!(typeof project === "string" && NAME.test(project))) throw new ProviderError(EXIT.ERROR, "remove --project <the project's name> --confirm <the same name>.");
        if (flags.confirm !== project) throw new ProviderError(EXIT.ERROR, `--confirm must repeat the project's name (${project}): nothing was removed.`);
        // A module that can do it in one gesture does (a clock that redeploys at each change);
        // otherwise every job of the project, one by one, each read back by the module.
        // Rule 7: a removal is read back at the provider too, and the answer says when the
        // provider does not show the clock without the project yet (`confirmed: false`, `reason`).
        // --keep-backup: the project's database is one another project reads too. Its backup
        // stays, and so does the reminder of its connection; everything else of the project
        // leaves, job by job (a module's own `remove` takes everything).
        const keepBackup = Boolean(flags["keep-backup"]);
        const stays = (j) => keepBackup && ((j.kind === "module" && j.module?.job === "snapshot") || (j.kind === "expiry" && ["db-connection", "db-backup-key"].includes(j.what)));
        let removed;
        let confirmed;
        let reason;
        let kept = [];
        // A key a job's module had issued for it (rule 3): removed at its provider with the job, or
        // said left there, job by job.
        const accessRemoved = [];
        const accessLeft = [];
        if (typeof mod.remove === "function" && !keepBackup) {
          const r = await mod.remove({ project });
          ({ removed, confirmed, reason } = r);
        } else {
          removed = [];
          const all = await mod.jobs({ project });
          kept = all.filter(stays).map(jobKey);
          for (const j of all.filter((x) => !stays(x))) {
            const r = await mod.unregister({ project: j.project, task: j.task });
            if (!r.removed) continue;
            removed.push(jobKey(j));
            if (r.accessRemoved === true) accessRemoved.push(jobKey(j));
            if (r.accessLeft) accessLeft.push({ job: jobKey(j), why: String(r.accessLeft) });
            // One removal the provider does not show is enough to say so.
            if (r.confirmed === false) {
              confirmed = false;
              reason = r.reason;
            } else if (r.confirmed === true && confirmed === undefined) confirmed = true;
          }
        }
        let secret = null;
        if (typeof mod.removeSecret === "function") secret = await mod.removeSecret(projectSecretName(project));
        const readBack = confirmed === undefined ? {} : { confirmed, ...(confirmed === false && reason ? { reason } : {}) };
        return { code: 0, out: { ...head, project, removed, ...(keepBackup ? { kept } : {}), secret, ...readBack, ...(accessRemoved.length ? { accessRemoved } : {}), ...(accessLeft.length ? { accessLeft } : {}) } };
      }
      case "subprocessor":
        return { code: 0, out: { ...head, ...(await mod.subprocessor()) } };
      default:
        throw new ProviderError(
          EXIT.ERROR,
          `Usage: clock.mjs <providers|use|settle|status|local|requirements|tool|limits|rules|slots|setup|update|jobs|register|unregister|trigger|pause|resume|put-secret|remove-secret|refresh-secrets|renew-keys|migrate|last-runs|watch-status|watch-setup|watch-run|watch-notify|retire|logs|inventory|snapshot|remove|subprocessor> (see the header of this file; ${MANAGEMENT.required.length} required verbs in the contract)`,
        );
    }
  } catch (e) {
    // What the person and the skill need, never the stack trace.
    const extra = {};
    // `projects`: the projects that still have a job on a former clock `retire` refuses to remove.
    for (const k of ["reason", "verb", "procedure", "state", "schedule", "window", "writeRight", "projects"]) if (e?.[k] !== undefined) extra[k] = e[k];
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
  const { code, out } = await runCli(process.argv.slice(2));
  // One value asked for a script of the shell (tool --field) goes out as text; the rest as JSON.
  process.stdout.write(`${typeof out === "string" ? out : JSON.stringify(out)}\n`);
  // exitCode, not exit(): on Windows, exiting within milliseconds of an HTTPS response trips
  // a libuv assertion and the process reports 127 instead of its real code.
  process.exitCode = code;
}
