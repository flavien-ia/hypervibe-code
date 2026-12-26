// watch.mjs - The watch of a clock: an automation on the forge that reads the clock from elsewhere
// (rule 1 of contract.mjs) with a key that can only read (rule 3), and whose failure the forge
// tells of by itself. Reached through the clock's facade:
//
//   node clock.mjs watch-status [--repo <owner/name>]
//        What watches the clock, read without changing anything: the repository, WHICH clock its
//        automation says it watches, its files against this harness, its key (names only), its
//        last runs, who the forge tells of a failure, and what is wrong (`problems`).
//   node clock.mjs watch-setup  [--dry-run] [--repo <owner/name>] [--schedule "<five fields>"]
//                               [--rotate-key] [--replace-customised] [--no-run]
//        Puts the watch in place, in an order that never leaves an automation without its key:
//        the repository (found, or created PRIVATE), the key (made by the clock's module, or the
//        one the person made and filed), then the scripts, then the automation, read back at the
//        forge; then one run by hand, followed to its end, which says what the watch sees.
//        --dry-run says what it would do and meets the refusals the real run would meet.
//   node clock.mjs watch-run    [--repo <owner/name>]      one watch now, followed to its end
//   node clock.mjs watch-notify [--repo <owner/name>]      the forge tells THIS person from now on
//
// What is the clock module's: what the watch runs (watch()), the key it reads with
// (watchAccess()). What is the forge's: the automation, the repository, its secret, its runs, who it
// tells of a failure and how: asked of the forge's MODULE (the verbs of the watch of
// scripts/forge/contract.mjs), opened by its facade with this harness's identity (the
// organisation's key for its administrator, the session of this machine for a person). This file
// ties them, and names neither a clock's provider nor a forge. One watch per repository: a second
// clock of the same account takes another repository.
//
// A watch is never removed from here: stopping one is the person's gesture (WATCH.md#stop). The
// harness deletes no repository, and no key it did not make in the same gesture.

import { EXIT, ProviderError, unsupported } from "../stack/contract.mjs";
import { WATCH_ENV, WATCH_SCRIPT } from "./contract.mjs";
import { scheduleGaps } from "./cron.mjs";
import { markShipped, parseRemote, untouchedShipped } from "../forge/contract.mjs";
import * as shipped from "../forge/forge.mjs";

/** The sheet of the watch, from the harness root: what every `procedure` of this file points to. */
const SHEET = "scripts/clock/WATCH.md";
/** A key that ends within this many days is said: the watch fails the day it ends. */
const KEY_WARNING_DAYS = 30;
const normal = (s) => String(s ?? "").replace(/\r\n/g, "\n");
const valueOf = (answer, name) => answer?.identifiers?.find((i) => i.name === name)?.value ?? null;
/** The vault's own answers: a closed vault is never taken for a forge that could not be read. */
const VAULT = [EXIT.LOCKED, EXIT.EXPIRED];

/** The verbs of the forge that only read: one that fails means nothing could be read ("unknown"). */
const READS = new Set(["status", "signedInAccount", "homeAccount", "repository", "readFile", "secretNames", "watchAutomation", "watchRuns", "waitRun", "mayWriteAutomations"]);

/** A refusal of the forge in this file's terms: the forge's own words kept, the sheet's section to
 *  read, "unknown" when it was a read. The vault's own answers, a key set up nowhere and a verb the
 *  forge does not have keep theirs. */
function fromForge(e, verb) {
  if (e instanceof ProviderError && [...VAULT, EXIT.NOT_CONFIGURED, EXIT.UNSUPPORTED].includes(e.code)) return e;
  return new ProviderError(EXIT.ERROR, e?.message || String(e), { ...(READS.has(verb) ? { state: "unknown" } : {}), procedure: `${SHEET}#forge`, fromForge: true });
}

/** The forge's module, each of its refusals in this file's terms (fromForge). */
function asked(mod) {
  return new Proxy(mod, {
    get(target, name) {
      const v = target[name];
      if (typeof v !== "function") return v;
      return (...args) => {
        let out;
        try {
          out = v.apply(target, args);
        } catch (e) {
          throw fromForge(e, name);
        }
        return out instanceof Promise ? out.catch((e) => Promise.reject(fromForge(e, name))) : out;
      };
    },
  });
}

/** The forge the account's watch lives at, opened with this harness's identity, and what its
 *  module says the watch is there (meta.watch) and its scheduler does (meta.scheduler). A forge
 *  whose module carries no watch: "not supported", with its own procedure. `forge`: a forge already
 *  opened (a recette's). */
async function forgeOf(st, given) {
  // The clock of the MACHINE (--machine) is watched from the machine's forge, whatever folder the
  // command runs in: read from a project's folder it took that project's forge (
  // 29/11/2026: forge-not-ready from a project on another forge, "no watch" from the home folder).
  const fg = given ?? (await shipped.openForge({ projectDir: st.machine ? null : st.projectDir ?? process.cwd() }));
  const mod = fg.module;
  if (!mod.meta?.watch || !mod.meta?.scheduler || typeof mod.watchText !== "function" || typeof mod.ciFiles !== "function") {
    throw unsupported(fg.provider ?? mod.meta?.provider, "a watch", mod.meta?.unsupported?.watchText ?? `${SHEET}#forge`);
  }
  return { ...fg, f: asked(mod), raw: mod, W: mod.meta.watch, S: mod.meta.scheduler, layout: mod.meta.ciLayout };
}

/** What the forge refused, said with what was or was not done. */
async function guarded(nothing, fn) {
  try {
    return await fn();
  } catch (e) {
    if (!e?.fromForge) throw e;
    throw new ProviderError(e.code, `${e.message}${e.message.includes(nothing) ? "" : ` ${nothing}`}`, { ...(e.state ? { state: e.state } : {}), procedure: e.procedure });
  }
}

/** A repository as the forge shows it, or null when it shows none of that name: said only after a
 *  read that succeeded (rule 4). */
async function findRepository(fg, repository) {
  try {
    return await fg.raw.repository(repository);
  } catch (e) {
    if (e?.code === EXIT.NOT_FOUND) return null;
    throw fromForge(e, "repository");
  }
}

/** Whether a name is a repository's at this forge: owner/name, read as the forge's contract reads a
 *  repository's path (a dot or an underscore in a name; a path of accounts where the forge nests
 *  them, meta.nestedOwners), and nothing a command could read as anything else (lot 7, 5f-4b). */
function isRepositoryName(fg, name) {
  const n = String(name ?? "");
  if (!/^[A-Za-z0-9._/-]{3,255}$/.test(n)) return false;
  const p = parseRemote(`https://forge.invalid/${n}`);
  return Boolean(p) && p.path === n && /^[A-Za-z0-9]/.test(n) && (fg.raw.meta?.nestedOwners === true || !p.owner.includes("/"));
}

/** The account this harness acts as at the forge: its login, or null when the forge says none. */
const whoAmI = async (fg) => (await fg.f.signedInAccount())?.login ?? null;

/** What the clock's module ships for a watch, or "not supported" with the module's own sheet. */
function bundleOf(st) {
  const mod = st.module;
  if (typeof mod.watch !== "function" || typeof mod.watchAccess !== "function") {
    throw unsupported(st.provider, "watch", mod.meta?.unsupported?.watch ?? mod.meta?.unsupported?.watchAccess ?? null);
  }
  const bundle = mod.watch();
  if (!bundle.files.some((f) => f.path === WATCH_SCRIPT)) throw new ProviderError(EXIT.ERROR, `The clock's module ships no ${WATCH_SCRIPT}: nothing was done.`);
  return bundle;
}

/** The forge can be used from here, or the person is told what to do (7). A closed vault keeps its
 *  own code; a forge that could not be reached is said to retry, never "not signed in" (rule 4). */
async function forgeReady(fg, nothing) {
  let reach;
  try {
    reach = await fg.raw.status();
  } catch (e) {
    if (VAULT.includes(e?.code)) throw e;
    reach = { signedIn: false, reason: "unreachable", detail: e?.message || String(e) };
  }
  if (reach?.signedIn) return;
  if (reach?.reason === "vault-closed") throw new ProviderError(EXIT.LOCKED, `${reach.detail ?? "The vault is closed: open it, then retry."} ${nothing}`);
  if (reach?.reason === "unreachable") {
    throw new ProviderError(EXIT.ERROR, `The forge could not be reached (${reach.detail ?? "no answer"}). ${nothing} Retry in a moment.`, { reason: "unreachable", state: "unknown", procedure: `${SHEET}#forge` });
  }
  throw new ProviderError(EXIT.NOT_CONFIGURED, `The forge cannot be used from here (${reach?.detail ?? reach?.reason ?? "nobody is signed in"}). ${nothing}`, { reason: "forge-not-ready", procedure: `${SHEET}#forge` });
}

/** The repository a watch lives in: the one asked for, else the one the clock's entry of the
 *  stack manifest names, else the usual name in the forge account this harness knows as its own
 *  (an organisation's), else in the account signed in. Never guessed further. */
async function repositoryOf(st, fg, asked, nothing) {
  const named = asked ?? st.options?.watchRepository ?? null;
  if (named !== null) {
    if (!isRepositoryName(fg, named)) throw new ProviderError(EXIT.ERROR, `"${named}" is not a repository's name at the forge (owner/name). ${nothing}`);
    return String(named);
  }
  let owner = null;
  try {
    owner = (typeof fg.raw.homeAccount === "function" ? await fg.raw.homeAccount() : null) ?? (await fg.raw.signedInAccount())?.login ?? null;
  } catch (e) {
    if (VAULT.includes(e?.code)) throw new ProviderError(e.code, `The vault is closed: open it, then retry. ${nothing}`);
    throw new ProviderError(EXIT.NOT_CONFIGURED, `The forge account the watch lives in could not be read (${e?.message || e}). ${nothing}`, { reason: "forge-not-ready", procedure: `${SHEET}#forge` });
  }
  if (!owner) throw new ProviderError(EXIT.NOT_CONFIGURED, `The forge does not say which account is signed in. ${nothing}`, { reason: "forge-not-ready", procedure: `${SHEET}#forge` });
  const repository = `${owner}/${fg.W.repository}`;
  if (!isRepositoryName(fg, repository)) throw new ProviderError(EXIT.ERROR, `"${owner}" is not an account's name at the forge. ${nothing}`);
  return repository;
}

/** The files of a watch, where the forge keeps them: the scripts first, then the automation, then
 *  the ONE file a forge reads to find its automations, where it reads one (its module's ciRoot, lot
 *  7, 5f-4b): nothing runs before everything it calls is there. */
function wantedFiles(fg, bundle, automation) {
  // The clock's script speaks to the forge's automation through the forge's own context.
  const scripts = [...bundle.files, ...fg.f.ciFiles()].map((f) => ({ path: `${fg.layout.scripts}/${f.path}`, content: f.content, kind: "script" }));
  const r = typeof fg.raw.ciRoot === "function" ? fg.f.ciRoot() : null;
  const roots = r ? [{ path: r.path, content: r.content, kind: "root", keeps: r.keeps, procedure: r.procedure ?? null }] : [];
  return [...scripts, { path: fg.f.watchPath(), content: markShipped(fg.f.watchText(automation)), kind: "workflow" }, ...roots];
}

/** current (as this harness writes it), absent, older (a script that differs, or an automation
 *  the harness wrote that nobody edited: replaced), customised (an automation someone edited: kept
 *  unless the person says to replace it; the forge's root file of the person's own that includes
 *  the automations: always kept), review (a root file of the person's own that does not include
 *  them: never replaced). `sha`: what the forge needs to replace the file. */
async function stateOf(fg, repo, file) {
  const there = await fg.f.readFile(repo, file.path);
  if (!there) return { state: "absent", sha: null };
  if (normal(there.content) === normal(file.content)) return { state: "current", sha: there.sha };
  if (file.kind === "root") {
    if (untouchedShipped(there.content)) return { state: "older", sha: there.sha };
    return { state: file.keeps?.(normal(there.content)) ? "customised" : "review", sha: there.sha };
  }
  if (file.kind !== "workflow" || untouchedShipped(there.content)) return { state: "older", sha: there.sha };
  return { state: "customised", sha: there.sha };
}

/** What the automation of a watch would say, for this clock: its schedule (the one asked for,
 *  else the one in place, else the forge's usual one), and who the forge tells of a failure: the
 *  person in place while the schedule stays as it is, this person as soon as they set it. */
function automationOf(st, fg, { identifiers, schedule, inPlace, me }) {
  const wanted = String(schedule ?? inPlace?.schedule ?? fg.W.schedule).trim().split(/\s+/).join(" ");
  const gaps = scheduleGaps(wanted);
  if (gaps.problem || gaps.max === null) throw new ProviderError(EXIT.ERROR, `This schedule cannot be read (${gaps.problem ?? "it never runs twice"}): a watch that never runs watches nothing. Nothing was changed.`);
  if (gaps.min !== null && gaps.min < fg.S.minIntervalSeconds) {
    throw new ProviderError(EXIT.ERROR, `A watch runs every ${fg.S.minIntervalSeconds / 60} minutes at the shortest: the forge runs nothing more often. Nothing was changed.`);
  }
  const sameSchedule = inPlace?.schedule === wanted;
  return {
    schedule: wanted,
    provider: st.provider,
    space: valueOf(identifiers, WATCH_ENV.space),
    id: valueOf(identifiers, WATCH_ENV.id),
    everySeconds: gaps.max,
    notifies: sameSchedule && inPlace?.notifies ? inPlace.notifies : me,
  };
}

/** An automation the forge does not know yet (its file just written): no state of its own. */
const unknownToTheForge = (a) => !a || (a.state === "unknown" && (a.detail === null || a.detail === undefined));

/** How the watch itself stands, from its own runs: "running", "silent" (its last scheduled run is
 *  older than its interval and what the forge allows itself), "idle" (set too recently to have
 *  run), "asleep" (the forge does not run it), "unknown". A watch nobody watches is said here. */
function standing(fg, { info, scheduled, everySeconds }) {
  if (unknownToTheForge(info)) return "unknown";
  if (info.state !== "active") return "asleep";
  const last = scheduled[0]?.at ?? null;
  const t = Date.parse(String(last ?? info.updatedAt ?? info.createdAt ?? ""));
  if (!Number.isFinite(t) || !everySeconds) return "unknown";
  const overdue = Date.now() - t > (everySeconds + fg.S.lateSeconds) * 1000;
  return last ? (overdue ? "silent" : "running") : overdue ? "silent" : "idle";
}

/**
 * What watches the clock, read without changing anything.
 * @returns {Promise<object>} `watch`: "set", "absent", "other-clock" (the repository's watch
 *   watches another clock), "unsupported" (this clock, or this forge, carries no watch) or
 *   "unknown" (it could not be read, which is never "absent": rule 4)
 */
export const watchStatus = (st, o = {}) => guarded("Nothing was read.", () => status(st, o));

async function status(st, { repo: asked, forge: given } = {}) {
  let bundle;
  let fg;
  try {
    bundle = bundleOf(st);
    fg = await forgeOf(st, given);
  } catch (e) {
    if (e?.code !== EXIT.UNSUPPORTED) throw e;
    return { watch: "unsupported", reason: e.message, ...(e.procedure ? { procedure: e.procedure } : {}) };
  }
  try {
    await forgeReady(fg, "Nothing was read.");
  } catch (e) {
    if (VAULT.includes(e?.code)) throw e;
    return { watch: "unknown", reason: e.reason, detail: e.message, procedure: e.procedure };
  }
  const repository = await repositoryOf(st, fg, asked, "Nothing was read.");
  const unknown = (e) => ({ watch: "unknown", repository, reason: "unreachable", detail: e?.message || String(e) });
  let found;
  let info;
  try {
    found = await findRepository(fg, repository);
    info = found ? await fg.f.watchAutomation(repository) : null;
  } catch (e) {
    return unknown(e);
  }
  const head = { repository, ...(found ? { private: found.private } : {}), alertsOn: bundle.alertsOn };
  if (!found || info === null) return { watch: "absent", ...head, procedure: `${SHEET}#setup` };
  const said = fg.f.readWatch(info.text);
  if (!said) return { watch: "unknown", ...head, reason: "not-a-watch", detail: `${fg.f.watchPath()} of ${repository} is not a watch's automation: it was written by hand, or by something else.`, procedure: `${SHEET}#other-clock` };

  // WHICH clock it watches, against this one, read at the clock's provider.
  let mine = null;
  let unread = null;
  try {
    mine = await st.module.watchAccess({ inspect: true });
  } catch (e) {
    unread = e?.message || String(e);
  }
  const same = mine ? said.provider === st.provider && said.space === valueOf(mine, WATCH_ENV.space) && said.id === valueOf(mine, WATCH_ENV.id) : null;
  const watches = { provider: said.provider, space: said.space, id: said.id };
  if (same === false) return { watch: "other-clock", ...head, watches, procedure: `${SHEET}#other-clock` };

  const problems = [];
  let files = null;
  let secret = "unknown";
  let scheduled = [];
  let last = null;
  let me = null;
  try {
    me = await whoAmI(fg);
    // Without anyone to name (an automation edited by hand, a forge that does not say who is
    // signed in), the files cannot be compared: said unknown, never an error.
    const who = said.notifies ?? me;
    const automation = mine && who ? automationOf(st, fg, { identifiers: mine, inPlace: said, me: who }) : null;
    if (automation) {
      files = [];
      for (const f of wantedFiles(fg, bundle, automation)) files.push({ path: f.path, state: (await stateOf(fg, repository, f)).state });
    }
    secret = (await fg.f.secretNames(repository)).has(fg.W.secret) ? "present" : "missing";
    // A watch the forge does not know yet has no runs to read.
    if (!unknownToTheForge(info)) {
      scheduled = await fg.f.watchRuns(repository, { limit: 3 });
      last = (await fg.f.watchRuns(repository, { limit: 1, anyStart: true }))[0] ?? null;
    }
  } catch (e) {
    return { ...unknown(e), watches };
  }
  const state = standing(fg, { info, scheduled, everySeconds: said.everySeconds });
  if (same === null) problems.push(`the clock could not be read at its provider (${unread}): whether this watch watches THIS clock is not known`);
  if (found.private === null) problems.push("the forge does not say whether the watch's repository is private: what it watches, and what its runs print, may be read by others; look at it");
  else if (found.private !== true) problems.push("the watch's repository is not private: what it watches, and what its runs print, can be read by others");
  if (secret === "missing") problems.push("the watch's repository does not hold its key: every watch fails until it is set (watch-setup)");
  if (state === "asleep") problems.push(info.state === "unarmed" ? "the forge keeps no schedule to run this watch: nothing watches the clock (watch-setup makes it)" : `the forge does not run this watch (${info.state}${info.detail ? `: ${info.detail}` : ""}): nothing watches the clock`);
  if (files?.some((f) => f.state === "review")) problems.push("the repository's own root file does not include the watch's automation: the forge never runs it");
  if (state === "silent") problems.push("the watch itself is silent: its last scheduled run is overdue");
  if (last?.ok === false) problems.push("the last watch FAILED: the clock is silent, late, failing or unreadable (watch-run says which)");
  if (files?.some((f) => f.state === "older" || f.state === "absent")) problems.push("what the watch runs is not what this harness ships (watch-setup brings it up to date)");
  if (me && said.notifies && said.notifies !== me) problems.push(`the forge tells ${said.notifies} of a failure, not the person signed in here (watch-notify changes it)`);
  const ends = Date.parse(String(mine?.expiresAt ?? ""));
  if (Number.isFinite(ends) && ends - Date.now() < KEY_WARNING_DAYS * 86400 * 1000) problems.push(`the watch's key ends on ${mine.expiresAt}: the watch fails from that day (watch-setup --rotate-key makes a new one)`);
  return {
    watch: "set",
    ...head,
    watches,
    schedule: said.schedule,
    everySeconds: said.everySeconds,
    automation: info.state,
    state,
    lastRun: last ? { at: last.at, ok: last.ok } : null,
    files,
    secret,
    key: mine ? { existing: mine.existing, expiresAt: mine.expiresAt ?? null } : null,
    notifies: said.notifies,
    notifiesYou: me && said.notifies ? said.notifies === me : null,
    notifications: fg.W.notifies,
    problems,
  };
}

/** One watch now: THIS run, started at the forge by the identifier it gives for it (C8), and
 *  followed to its end. */
async function runNow(fg, repository) {
  const started = await fg.f.runWatch(repository);
  const end = await fg.f.waitRun(repository, started.id, { timeoutSeconds: (fg.S.perRunSeconds ?? 900) + 120 });
  return { ok: end.state === "success", conclusion: end.state, ...(end.reason ? { reason: end.reason } : {}) };
}

/**
 * Puts the watch in place. @returns {Promise<{code: number, out: object}>}
 * Code 0: in place (or said, at blank); 7: the key must be made or filed by the person first (the
 * answer says how), or the forge is not ready; 6: this clock, or this forge, carries no watch;
 * 1: anything else.
 */
export const watchSetup = (st, o = {}) => guarded("What was changed before this stays as it is: run this again.", () => setup(st, o));

async function setup(st, { repo: asked, dryRun = false, schedule, rotateKey = false, replaceCustomised = false, run = true, forge: given, patienceMs = 20000 } = {}) {
  const nothing = "Nothing was changed.";
  const bundle = bundleOf(st);
  const fg = await forgeOf(st, given);
  await forgeReady(fg, nothing);
  const repository = await repositoryOf(st, fg, asked, nothing);
  const me = await whoAmI(fg);
  if (!me) throw new ProviderError(EXIT.NOT_CONFIGURED, `The forge does not say which account is signed in. ${nothing}`, { reason: "forge-not-ready", procedure: `${SHEET}#forge` });

  // The clock, read at its provider: there is nothing to watch before it exists.
  const described = await st.module.watchAccess({ inspect: true });

  // The repository: private, and not another clock's watch. A visibility the forge does not say
  // is not taken for private (C19): said as such.
  const found = await guarded(`${nothing} Retry in a moment.`, () => findRepository(fg, repository));
  if (found && found.private !== true) {
    const why = found.private === null ? "the forge does not say whether it is private" : "it is not a private repository";
    throw new ProviderError(EXIT.ERROR, `${repository}: ${why}. A watch says which clock it watches and prints what it sees, and lives in a private one. ${nothing}`, { reason: "not-private", procedure: `${SHEET}#repository` });
  }
  const auto = found ? await fg.f.watchAutomation(repository) : null;
  const inPlace = auto === null ? null : fg.f.readWatch(auto.text);
  if (auto !== null && !inPlace) {
    throw new ProviderError(EXIT.ERROR, `${fg.f.watchPath()} of ${repository} is not a watch's automation: it was written by hand, or by something else. ${nothing}`, { reason: "not-a-watch", procedure: `${SHEET}#other-clock` });
  }
  // A repository of the usual name that carries no watch, and that the harness did not create (it
  // does not bear the description the harness gives), is someone's own: nothing is written into it
  // unless the person names it.
  const namedByThePerson = (asked ?? st.options?.watchRepository ?? null) !== null;
  if (found && auto === null && !namedByThePerson && found.description !== fg.W.description) {
    throw new ProviderError(EXIT.ERROR, `${repository} exists, carries no watch, and was not created by the harness: nothing is written into a repository that may be someone's own. Name the repository the watch lives in (--repo <owner/name>): this one, if it is meant for the watch. ${nothing}`, { reason: "not-ours", procedure: `${SHEET}#repository` });
  }
  if (inPlace && (inPlace.provider !== st.provider || inPlace.space !== valueOf(described, WATCH_ENV.space) || inPlace.id !== valueOf(described, WATCH_ENV.id))) {
    throw new ProviderError(EXIT.ERROR, `${repository} already watches another clock (${inPlace.provider}, ${inPlace.id}): one watch per repository. Name another repository for this one (--repo <owner/name>). ${nothing}`, { reason: "other-clock", procedure: `${SHEET}#other-clock` });
  }
  const automation = automationOf(st, fg, { identifiers: described, schedule, inPlace, me });
  const files = wantedFiles(fg, bundle, automation);
  const states = [];
  for (const f of files) states.push(found ? await stateOf(fg, repository, f) : { state: "absent", sha: null });
  const kept = (i) => states[i].state === "customised" && (!replaceCustomised || files[i].kind === "root");
  const blocking = files.find((_, i) => states[i].state === "review");
  if (blocking) {
    throw new ProviderError(EXIT.ERROR, `${blocking.path} of ${repository} is the repository's own, and does not include the folder of its automations: the watch would never run. Add its include line (${blocking.procedure}), then run this again. ${nothing}`, { reason: "root-not-including", procedure: blocking.procedure });
  }
  const names = found ? await fg.f.secretNames(repository) : new Set();
  const holdsKey = names.has(fg.W.secret);
  const mayWrite = await fg.f.mayWriteAutomations();
  const said = {
    repository,
    watches: { provider: automation.provider, space: automation.space, id: automation.id },
    schedule: automation.schedule,
    everySeconds: automation.everySeconds,
    notifies: automation.notifies,
    notifiesYou: automation.notifies === me,
    notifications: fg.W.notifies,
    notificationsPage: fg.W.notificationsPage,
    notificationsSetting: fg.W.notificationsSetting,
    alertsOn: bundle.alertsOn,
  };
  const fileList = (after) => files.map((f, i) => ({ path: f.path, was: states[i].state, now: after(i) }));

  const needsThePerson = (e, changed) => ({
    code: EXIT.NOT_CONFIGURED,
    // Where a key made by hand goes when the module cannot be handed it: the repository's own
    // secret, set by the person on the forge's page, never through the conversation.
    out: { ok: false, key: "needed", ...said, why: e.message, procedure: e.procedure ?? null, ...(e.window ? { window: e.window } : {}), secretName: fg.W.secret, secretsPage: fg.f.secretsPage(repository), changed, then: "clock.mjs watch-setup" },
  });
  const byThePerson = (e) => e?.code === EXIT.NOT_CONFIGURED || (e?.code === EXIT.UNSUPPORTED && e?.reason === "rights");

  if (dryRun) {
    // A key the PERSON makes is only read and checked by its module, which a blank run may do: it
    // then meets the refusal the real run would meet (no key filed, a key that is not bounded). A
    // key the module makes is never made at blank.
    const handMade = Boolean(st.module.meta?.readSecret);
    if (handMade) {
      try {
        await st.module.watchAccess({ rotate: rotateKey });
      } catch (e) {
        if (!byThePerson(e)) throw e;
        const refused = needsThePerson(e, []);
        return { code: refused.code, out: { ...refused.out, dryRun: true } };
      }
    }
    const would = [];
    if (!found) would.push(`create the private repository ${repository}`);
    if (handMade) would.push("file the clock's read-only key, which the vault holds, in the repository");
    else if (!holdsKey || rotateKey) would.push("make a key that can only read the clock, and file it in the repository");
    for (const [i, f] of files.entries()) if (states[i].state !== "current" && !kept(i)) would.push(`write ${f.path}`);
    if (run) would.push("run the watch once, to see what it says");
    return {
      code: EXIT.OK,
      out: {
        ok: true,
        dryRun: true,
        ...said,
        repositoryExists: Boolean(found),
        key: st.module.meta?.readSecret ? "to-file" : holdsKey && !rotateKey ? "kept" : "to-make",
        files: fileList((i) => (kept(i) ? "customised" : "current")),
        would,
        // The forge keeps the right to write automations apart: said before anything is tried.
        ...(mayWrite === false ? { mayWriteAutomations: false, writeRight: fg.W.writeRight, procedure: `${SHEET}#forge` } : {}),
      },
    };
  }
  if (mayWrite === false) {
    throw new ProviderError(EXIT.NOT_CONFIGURED, `The forge's sign-in may not write automations on this machine yet. ${nothing}`, { reason: "forge-not-ready", procedure: `${SHEET}#forge`, writeRight: fg.W.writeRight });
  }

  // 1. The repository.
  const changed = [];
  if (!found) {
    const [owner, name] = repository.split("/");
    const made = await fg.f.createRepository({ owner, name, private: true, description: fg.W.description });
    if (made.repo?.private !== true) throw new ProviderError(EXIT.ERROR, `${repository} was created, and the forge does not show it private: nothing more was done. Look at it before going on.`, { reason: "not-private", procedure: `${SHEET}#repository` });
    if (made.created) changed.push(`the private repository ${repository}`);
  }

  // 2. The key, before any file: an automation is never left without what it reads with.
  //    A repository that already holds its key, when no new one is asked for, keeps it: nothing
  //    is made, and a key the person filed there by hand is found. A module whose key the PERSON
  //    makes is asked all the same: it checks the key the vault holds and hands it over, so that
  //    a renewed one reaches the repository.
  let access = null;
  let key;
  let token = null;
  let renewed = rotateKey;
  if (!holdsKey || rotateKey || st.module.meta?.readSecret) {
    try {
      access = await st.module.watchAccess({ rotate: rotateKey });
    } catch (e) {
      if (byThePerson(e)) return needsThePerson(e, changed);
      throw e;
    }
    token = access.variables.find((v) => v.name === WATCH_ENV.token) ?? null;
  }
  if (access && !token && !holdsKey) {
    // A key in place that its provider shows only once, and a repository that does not hold it: a
    // new one, next to it; the old ones go once the new one is filed.
    try {
      access = await st.module.watchAccess({ rotate: true });
    } catch (e) {
      if (byThePerson(e)) return needsThePerson(e, changed);
      throw e;
    }
    token = access.variables.find((v) => v.name === WATCH_ENV.token) ?? null;
    renewed = true;
    if (!token) throw new ProviderError(EXIT.ERROR, "The clock's module made a key and handed none over: nothing was filed. Look at the clock's keys at its provider.", { state: "unknown" });
  }
  if (token) {
    try {
      await fg.f.setSecret(repository, fg.W.secret, token.value);
    } catch (e) {
      await access.takeBack();
      throw e;
    }
    key = access.existing ? "filed" : renewed && (access.previousKeys ?? 0) > 0 ? "rotated" : "made";
    changed.push("the watch's key, in the repository's secrets");
  } else key = "kept";

  // 3. The scripts, then the automation: it runs only once everything it calls is there.
  for (const [i, f] of files.entries()) {
    if (states[i].state === "current" || kept(i)) continue;
    await fg.f.putFile(repository, f.path, f.content, { message: `clock watch: ${f.kind === "workflow" ? "the automation" : f.path.split("/").pop()}`, sha: states[i].sha });
    changed.push(f.path);
  }

  // 3b. Where the forge keeps an automation's schedule apart from its file (lot 7, 5f-4b): made
  //     now, or brought in line, in this identity's name, which the forge then tells of a failure.
  //     Nothing elsewhere.
  const arm = await fg.f.armSchedule(repository, fg.f.watchPath(), { schedule: automation.schedule, timezone: null, label: "clock watch" });
  // Said changed when there was none before (a schedule in place is only brought in line).
  if (arm?.armed && (auto === null || auto.state === "unarmed")) changed.push("the watch's schedule, at the forge");

  // 4. Read back at the forge (rule 7): the files as written, the key by its name, the automation
  //    awake. The forge may take a moment to know an automation it has just been given.
  const back = [];
  for (const f of files) back.push((await stateOf(fg, repository, f)).state);
  const secretThere = (await fg.f.secretNames(repository)).has(fg.W.secret);
  let info = null;
  for (const until = Date.now() + patienceMs; ; ) {
    info = await fg.f.watchAutomation(repository);
    if (!unknownToTheForge(info) || Date.now() >= until) break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  const filesOk = back.every((s, i) => s === "current" || (s === "customised" && kept(i)));
  const confirmed = filesOk && secretThere && info?.state === "active";

  // 5. The old keys, once the new one is filed and read back by its name.
  let keysRemoved = [];
  if (key === "rotated" && secretThere && typeof st.module.removeWatchAccess === "function") keysRemoved = (await st.module.removeWatchAccess({ oldKeysOnly: true })).removed;

  // 6. One watch now: what it says of the clock is the proof that it reads it.
  let firstRun = null;
  if (run && confirmed) {
    try {
      firstRun = await runNow(fg, repository);
    } catch (e) {
      firstRun = { ok: null, reason: e?.message || String(e) };
    }
  }
  return {
    code: EXIT.OK,
    out: {
      ok: true,
      confirmed,
      ...(confirmed ? {} : { reason: !filesOk ? "the forge does not show the watch's files as they were written: run this again" : !secretThere ? "the forge does not show the watch's key in the repository: run this again" : `the forge does not run the automation yet (${unknownToTheForge(info) ? "it does not know it" : info.state}): look at the repository's automations` }),
      ...said,
      key,
      ...((access ?? described).expiresAt ? { keyExpiresAt: (access ?? described).expiresAt } : {}),
      ...(arm?.armed ? { armed: true, nextRunAt: arm.nextRunAt ?? null } : {}),
      files: fileList((i) => back[i]),
      customised: files.filter((_, i) => back[i] === "customised").map((f) => f.path),
      changed,
      keysRemoved,
      ...(firstRun ? { firstRun } : {}),
      automationsPage: fg.f.watchPage(repository),
      procedure: `${SHEET}#notifications`,
    },
  };
}

/** One watch now, followed to its end: what it says of the clock, in its own words. */
export const watchRun = (st, o = {}) => guarded("Nothing was started.", () => runOnce(st, o));

async function runOnce(st, { repo: asked, forge: given } = {}) {
  bundleOf(st);
  const fg = await forgeOf(st, given);
  await forgeReady(fg, "Nothing was started.");
  const repository = await repositoryOf(st, fg, asked, "Nothing was started.");
  if ((await fg.f.watchAutomation(repository)) === null) {
    throw new ProviderError(EXIT.NOT_FOUND, `${repository} carries no watch: set it up first (clock.mjs watch-setup). Nothing was started.`, { reason: "absent", procedure: `${SHEET}#setup` });
  }
  return { repository, started: true, ...(await runNow(fg, repository)), automationsPage: fg.f.watchPage(repository) };
}

/** The forge tells THIS person of a failure from now on, in its own way (its module's notifyMe,
 *  read back), then the watch's automation says so itself. */
export const watchNotify = (st, o = {}) => guarded("Read where the watch stands (clock.mjs watch-status) before doing it again.", () => notify(st, o));

async function notify(st, { repo: asked, forge: given } = {}) {
  const nothing = "Nothing was changed.";
  bundleOf(st);
  const fg = await forgeOf(st, given);
  await forgeReady(fg, nothing);
  const repository = await repositoryOf(st, fg, asked, nothing);
  const me = await whoAmI(fg);
  if (!me) throw new ProviderError(EXIT.NOT_CONFIGURED, `The forge does not say which account is signed in. ${nothing}`, { reason: "forge-not-ready", procedure: `${SHEET}#forge` });
  const file = fg.f.watchPath();
  const there = await fg.f.readFile(repository, file);
  const said = there ? fg.f.readWatch(there.content) : null;
  if (!said) throw new ProviderError(EXIT.NOT_FOUND, `${repository} carries no watch: set it up first (clock.mjs watch-setup). ${nothing}`, { reason: "absent", procedure: `${SHEET}#setup` });
  if (!untouchedShipped(there.content)) {
    throw new ProviderError(EXIT.ERROR, `${file} of ${repository} was changed by hand: the harness never rewrites an automation it did not write as it stands. Ask the forge yourself, in the repository's automations, to tell you of its failures. ${fg.W.notifies} ${nothing}`, { reason: "edited", procedure: `${SHEET}#notifications` });
  }
  const before = said.notifies;
  // The forge's own way of telling this person (at some forges, the watch put to sleep and woken
  // by them). Whatever stops it, what the forge shows is read back: a watch that still runs is
  // said unchanged, a watch left asleep is said, with where to wake it.
  let told = null;
  let refused = null;
  try {
    told = await fg.raw.notifyMe(repository);
  } catch (e) {
    if (VAULT.includes(e?.code)) throw e;
    refused = e?.message || String(e);
  }
  if (!told?.awake) {
    let now = null;
    try {
      now = await fg.raw.watchAutomation(repository);
    } catch {
      now = null;
    }
    if (refused !== null && now?.state === "active") {
      throw new ProviderError(EXIT.ERROR, `The forge refused (${refused}). The watch still runs, and the forge still tells ${before ?? "the person it told"}. ${nothing}`, { procedure: `${SHEET}#notifications` });
    }
    const why = refused === null ? `the forge does not show it awake again (${told?.state ?? "unknown"})` : `it could not be woken (${refused})`;
    throw new ProviderError(EXIT.ERROR, `The watch is left asleep: ${why}. Wake it in the repository's automations. Nothing watches the clock until then.`, { state: "unknown", procedure: `${SHEET}#notifications` });
  }
  let written = before === me;
  if (!written) {
    const next = markShipped(fg.f.watchText({ schedule: said.schedule, provider: said.provider, space: said.space, id: said.id, everySeconds: said.everySeconds, notifies: me }));
    await fg.f.putFile(repository, file, next, { message: "clock watch: who the forge tells of a failure", sha: there.sha });
    written = fg.f.readWatch((await fg.f.readFile(repository, file))?.content)?.notifies === me;
  }
  return { repository, notifies: me, was: before, confirmed: written, notifications: fg.W.notifies, notificationsPage: fg.W.notificationsPage, notificationsSetting: fg.W.notificationsSetting, procedure: `${SHEET}#notifications` };
}
