// index.mjs - The forge's own scheduler as a clock: one trigger per task (the "triggers" model of
// scripts/clock/contract.mjs). A scheduled task is the project's repository's own, which calls the
// site's /api/cron/<task> route with the repository's secret. There is no account to set up and no
// key to hold: the person is already signed in to the forge, and the clock is the project's
// repository.
//
// Everything of the forge is asked of the project's forge MODULE, opened by its facade
// (scripts/forge/forge.mjs) with this harness's identity, through the verbs of a scheduled task of
// the forge's contract (lot 7, 5c): this module names no provider. What the forge's scheduler is and
// does (its smallest step, its delays, what it costs, who it tells of a failure) is the project's
// forge's to say (`meta.scheduler` of its module), and repeated here. This module's own sheet
// (`meta`, fixed: the clock's contract is frozen) is the scheduler of the harness's default forge.
//
// A task runs from the repository's DEFAULT BRANCH only. Registering writes the task's file in the
// project's folder; the task is `registered` once the forge shows that very file on the default
// branch (rule 7). Until it is published there, the answer says it is written and not running yet.
// A task's file someone changed by hand is theirs: it is read, never replaced. Where the forge keeps
// a task's schedule apart from its file (lot 7, 5f-4: its module's armSchedule), registering also
// makes that schedule, in this harness's identity, and removing the task removes it first.

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { EXIT, ProviderError, unsupported } from "../../../stack/contract.mjs";
import { scheduleGaps } from "../../cron.mjs";
import * as shipped from "../../../forge/forge.mjs";

const PROVIDER = "forge";
/** The module's own sheet, from the harness root: what every `procedure` points to. */
const SETUP = "scripts/clock/providers/forge/SETUP.md";
/** The forge this harness uses where no project says otherwise (lot 7, 5e): its scheduler is this
 *  module's fixed sheet, its tool the one this module needs. Every verb reads the scheduler of the
 *  project's own forge (`schedulerOf`). */
const DEFAULT_FORGE = (await shipped.defaultForge()).module;
const S = DEFAULT_FORGE.meta.scheduler;

export const meta = {
  capability: "clock",
  provider: PROVIDER,
  displayName: S.displayName,
  // No key of its own: it goes through the forge, with the harness's identity.
  secret: null,
  keeps: null,
  model: "triggers",
  minIntervalSeconds: S.minIntervalSeconds,
  timezones: S.timezones,
  // It calls routes. A module's job (a backup, a watch) is run by a clock that runs code.
  runsCode: false,
  region: S.region,
  // The clock holds nothing but the project's own secret, in the project's repository.
  narrowestAccess: "clock",
  implicit: { ...S.implicit },
  costs: S.costs,
  unsupported: {
    // Its tasks live in each project's repository: they go with the project, there is no clock of
    // its own to retire.
    retire: "The forge's schedule has no clock of its own to retire: each task lives in its project's repository, and goes with it.",
    removeSecret: `${SETUP}#secret`,
    refreshSecrets: `${SETUP}#secret`,
    renewKeys: `${SETUP}#secret`,
    // This clock's tasks call a site's routes, never a pass of an image for another capability:
    // putting a copy back is the gesture of a clock that runs code.
    runImage: "The forge's schedule runs no image: putting a database back from a copy is done on a clock that runs code (on your own, your shared clock; in an organisation, its administrator's).",
    migrate: "This clock has nothing of an earlier version to adopt: a task's automation already lives in the project's repository.",
    // Rule 1 asks for a watch on ANOTHER provider than the clock's. This clock IS the forge:
    // watched from the forge, it would not be seen from elsewhere. The sheet says what tells of a
    // failure here, what does not tell of a silence, and where a task that must not be missed goes.
    watch: `${SETUP}#watch`,
    watchAccess: `${SETUP}#watch`,
    removeWatchAccess: `${SETUP}#watch`,
  },
  notApplicable: ["inventory", "snapshot", "remove"],
};

let ctx = { options: {}, projectDir: process.cwd() };
let opened = null;

export function configure({ options = {}, projectDir } = {}) {
  ctx = { options: options ?? {}, projectDir: projectDir ?? process.cwd() };
  opened = null;
}

// ── the clock's world: the project's forge, and its repository ──────────────
/** The project's forge, opened with this harness's identity. `options.forge`: recettes, a forge
 *  already opened (a forge kept in memory). */
async function forge() {
  if (ctx.options.forge) return ctx.options.forge;
  opened ??= await shipped.openForge({ projectDir: ctx.projectDir });
  return opened;
}
const normal = (text) => String(text ?? "").replace(/\r\n/g, "\n");
const where = (d) => `${d.project ?? "(account)"}/${d.task}`;

/** What the project's forge says of its scheduler, or this clock is not one it carries: its module
 *  says how to reach another clock (6). */
function schedulerOf(fg, nothing = "") {
  const sched = fg.module.meta?.scheduler;
  if (sched && typeof fg.module.scheduledTasks === "function" && typeof fg.module.taskText === "function") return sched;
  throw unsupported(PROVIDER, `scheduled tasks on ${fg.displayName}${nothing ? ` (${nothing})` : ""}`, fg.module.meta?.unsupported?.scheduledTasks ?? `${SETUP}#forge`);
}

/** The project's repository: its folder on this machine (git's own root), and its name at the
 *  forge (the one the project records or pushes to, scripts/forge/forge.mjs). */
function place(fg) {
  const root = shipped.repositoryRoot(ctx.projectDir);
  if (!root) return { root: null, repo: null, why: null };
  try {
    return { root, repo: shipped.projectRepository(fg).repo, why: null };
  } catch (e) {
    return { root, repo: null, why: e?.message ?? String(e) };
  }
}

function placeOrFail(fg, nothing) {
  const p = place(fg);
  if (p.root && p.repo) return p;
  throw new ProviderError(
    EXIT.NOT_CONFIGURED,
    `This folder (${ctx.projectDir}) belongs to no repository at the forge${p.why ? ` (${p.why.replace(/\s*Nothing was done\.$/, "")})` : ""}: a scheduled task lives in the project's repository, and is run from there. ${nothing}`,
    { reason: "absent", procedure: `${SETUP}#repository` },
  );
}

/** What the forge says of this machine's access to it: a status that throws is a forge that could
 *  not be reached, never a machine signed out (rule 4). */
const reachOf = (fg) => fg.module.status().catch((e) => ({ signedIn: false, reason: "unreachable", detail: e?.message || String(e) }));

/** The forge can be used from this machine, or the person is told what to do (7). A forge that
 *  could not be reached is said to retry, never "not signed in" (rule 4); a closed vault is its
 *  own answer (2). */
async function readyOrFail(fg, nothing) {
  const reach = await reachOf(fg);
  if (reach?.signedIn) return;
  if (reach?.reason === "unreachable") throw new ProviderError(EXIT.ERROR, `The forge could not be reached (${reach.detail ?? "no answer"}). ${nothing} Retry in a moment.`, { state: "unknown" });
  if (reach?.reason === "vault-closed") throw new ProviderError(EXIT.LOCKED, `${reach.detail ?? "The vault is closed."} ${nothing}`);
  throw new ProviderError(EXIT.NOT_CONFIGURED, `The forge cannot be used from this machine (${reach?.detail ?? reach?.reason ?? "not signed in"}). ${nothing}`, { reason: "no-key", procedure: `${SETUP}#forge` });
}

/** What was asked of the forge, or an error that says nothing could be read: never taken for an
 *  absence (rule 4). */
async function asked(fn, nothing) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ProviderError && e.code !== EXIT.ERROR && e.code !== EXIT.NOT_FOUND) throw e;
    throw new ProviderError(EXIT.ERROR, `${e?.message || e} ${nothing} Retry in a moment.`, { state: "unknown" });
  }
}

/** The scheduled tasks this folder holds: task -> the text of its file. */
function localTasks(fg, root) {
  const out = new Map();
  const dir = join(root, dirname(fg.module.taskPath("x")));
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    const task = fg.module.taskOf(name);
    if (task && fg.module.taskPath(task).split("/").pop() === name) out.set(task, readFileSync(join(dir, name), "utf8"));
  }
  return out;
}

/** The file the harness writes for a job, marked as its own. */
function wantedText(fg, { task, schedule, timezone, url }) {
  try {
    return shipped.markShipped(fg.module.taskText({ task, schedule, timezone: timezone ?? null, url }));
  } catch (e) {
    throw new ProviderError(EXIT.ERROR, e?.message || String(e));
  }
}

/** The ONE file a forge reads to find its automations, where it reads only one (its module's ciRoot,
 *  lot 7, 5f-3): a task's file runs only once that file includes the harness's folder. What to do
 *  with it in this folder, as setup-ci.mjs does: written when absent, or when it is an untouched
 *  copy of an earlier version; a person's own that includes the folder is kept; one that does not
 *  is never replaced without their word (nothing is written, and what to add is said). null: the
 *  forge reads every file of the folder. */
function rootFileFor(fg, root) {
  const r = typeof fg.module.ciRoot === "function" ? fg.module.ciRoot() : null;
  if (!r) return null;
  const abs = join(root, r.path);
  const now = existsSync(abs) ? readFileSync(abs, "utf8") : null;
  if (now !== null && normal(now) === normal(r.content)) return { path: r.path, write: false };
  if (now === null || shipped.untouchedShipped(now)) return { path: r.path, content: r.content, write: true };
  if (r.keeps(normal(now))) return { path: r.path, write: false };
  throw new ProviderError(
    EXIT.ERROR,
    `${r.path} is the project's own, and does not include the folder of its automations: a task written there would never run. Add its include line (${r.procedure}), then register the task again. Nothing was changed.`,
    { reason: "root-not-including", file: r.path, procedure: r.procedure },
  );
}

/** The task files of this folder the harness wrote, that nobody changed, and that it would now
 *  write otherwise: [{task, path, wanted}]. */
function staleFiles(fg, root) {
  const out = [];
  for (const [task, text] of localTasks(fg, root)) {
    if (!shipped.untouchedShipped(text)) continue;
    const said = fg.module.readTask(text);
    if (!said?.url) continue;
    let wanted;
    try {
      wanted = wantedText(fg, { task, schedule: said.schedule, timezone: said.timezone, url: said.url });
    } catch {
      continue;
    }
    if (normal(wanted) !== normal(text)) out.push({ task, path: fg.module.taskPath(task), wanted });
  }
  return out;
}

/** Why the forge does not run a task that is on the default branch. */
function asleep(t, sched) {
  if (t.state === "asleep") return `the forge put it to sleep by itself (${sched.sleeps}): clock.mjs resume wakes it`;
  if (t.state === "paused") return "it is paused: clock.mjs resume wakes it";
  // A forge that keeps a schedule apart from the file (lot 7, 5f-4).
  if (t.state === "unarmed") return "its file is published, and the forge keeps no schedule to run it: registering it again (clock.mjs register) makes its schedule";
  if (t.state === "unknown" && (t.detail === null || t.detail === undefined)) return "the forge does not know this task's automation yet";
  return `the forge shows it "${t.detail ?? t.state}"`;
}

/** Whether the repository holds the secret its scheduled tasks read. A list that could not be
 *  read is said, never taken for an empty one (rule 4). */
async function secretsOf(fg, repo, sched) {
  try {
    const names = await fg.module.secretNames(repo);
    return { secretsChecked: true, missingSecrets: names.has(sched.secretName) ? [] : [sched.secretName] };
  } catch {
    return { secretsChecked: false };
  }
}

/** A job of the contract, from what a task's file says. */
function toJob(project, task, said, extra, sched) {
  return {
    project,
    task,
    kind: "route",
    schedule: said.schedule,
    ...(said.timezone ? { timezone: said.timezone } : {}),
    url: said.url,
    secrets: [sched.secretName],
    // The one key a task reads: the repository's own secret, which is the project's (rule 3).
    holds: [{ secret: sched.secretName, reaches: "project" }],
    enabled: true,
    ...extra,
  };
}

// ── the verbs ───────────────────────────────────────────────────────────────
/** What this clock needs on a machine (scripts/clock/contract.mjs, amended on 17/10/2026, lot 8 step
 *  8e): the forge's command line, installed and signed in by /start-hypervibe-code as its module declares it, and
 *  no key of its own. */
export function requirements() {
  return { clis: DEFAULT_FORGE.requirements().clis ?? [], secrets: [] };
}

export async function status() {
  let fg;
  try {
    fg = await forge();
  } catch (e) {
    return { connected: false, account: null, state: "unknown", upToDate: null, reason: "no-key", detail: e?.message || String(e), procedure: `${SETUP}#forge` };
  }
  const reach = await reachOf(fg);
  if (reach?.reason === "unreachable") return { connected: null, account: null, state: "unknown", upToDate: null, reason: "unreachable", detail: reach.detail ?? "no answer" };
  if (!reach?.signedIn) {
    return { connected: false, account: null, state: "unknown", upToDate: null, reason: "no-key", detail: reach?.detail ?? reach?.reason ?? "not signed in", procedure: `${SETUP}#forge` };
  }
  const { root, repo, why } = place(fg);
  if (!root || !repo) {
    return {
      connected: true,
      account: null,
      state: "absent",
      upToDate: null,
      reason: "absent",
      detail: `This folder belongs to no repository at the forge${why ? ` (${why.replace(/\s*Nothing was done\.$/, "")})` : ""}: a scheduled task lives in the project's repository.`,
      procedure: `${SETUP}#repository`,
    };
  }
  let sched;
  try {
    sched = schedulerOf(fg);
  } catch (e) {
    return { connected: true, account: repo, state: "unknown", upToDate: null, reason: "unsupported", detail: e?.message || String(e), procedure: e?.procedure ?? `${SETUP}#forge` };
  }
  let info;
  try {
    info = await fg.module.repository(repo);
  } catch (e) {
    return { connected: true, account: repo, state: "unknown", upToDate: null, reason: "unreachable", detail: e?.message || String(e) };
  }
  const behind = staleFiles(fg, root).map((s) => `${s.path} was written by an earlier version of the harness`);
  return {
    connected: true,
    account: repo,
    state: "deployed",
    upToDate: behind.length === 0,
    ...(behind.length ? { reason: "behind", behind } : {}),
    defaultBranch: info.defaultBranch,
    private: info.private,
    // Rule 9: a failure does reach someone, by the forge's own notification.
    alert: "set",
    notifies: sched.notifies,
  };
}

export async function limits() {
  // The project's forge when it opens, the default forge's otherwise: what this sheet says.
  const fg = await forge().catch(() => null);
  const sched = fg?.module.meta?.scheduler ?? S;
  return {
    plan: "unknown",
    checked: sched.checked,
    model: "triggers",
    minIntervalSeconds: sched.minIntervalSeconds,
    perRun: { calls: null, cpuMs: null, seconds: sched.perRunSeconds },
    triggers: { max: null, perJob: true },
    monthly: sched.monthly,
    delays: sched.delays,
    sleeps: sched.sleeps,
    sources: [...sched.sources],
  };
}

/** Nothing to create: the clock is the project's repository at the forge. */
export async function setup({ alert } = {}) {
  if (alert) throw unsupported(PROVIDER, "setup (an alert channel)", `${SETUP}#alerts`);
  const fg = await forge();
  await readyOrFail(fg, "Nothing was set up.");
  const { repo } = placeOrFail(fg, "Nothing was set up.");
  schedulerOf(fg, "nothing was set up");
  await asked(() => fg.module.repository(repo), "Nothing was set up.");
  return { state: "existing", deployed: true, reasons: [], alert: "kept" };
}

/** The task files the harness wrote, rewritten as it writes them today (rule 10: a named
 *  gesture). They run in their new form once published, like a registration. */
export async function update({ dryRun = false } = {}) {
  const fg = await forge();
  const { root } = placeOrFail(fg, "Nothing was changed.");
  schedulerOf(fg, "nothing was changed");
  const stale = staleFiles(fg, root);
  const reasons = stale.map((s) => `${s.path} was written by an earlier version of the harness`);
  if (dryRun || !stale.length) return { behind: stale.length > 0, updated: false, reasons };
  for (const s of stale) writeFileSync(join(root, s.path), s.wanted, "utf8");
  return {
    behind: true,
    updated: true,
    reasons,
    confirmed: false,
    files: stale.map((s) => s.path),
    pending: "publication",
    reason: "the tasks' files are rewritten in the project: the forge runs them in their new form once they are on the repository's default branch",
  };
}

export async function jobs({ project } = {}) {
  const fg = await forge();
  await readyOrFail(fg, "Nothing was read.");
  const { root, repo } = placeOrFail(fg, "Nothing was read.");
  const sched = schedulerOf(fg, "nothing was read");
  // The clock is the project's repository: its jobs are this project's, under the name asked for.
  const name = project ?? repo.split("/").pop();
  const local = localTasks(fg, root);
  const unpublished = "written in this folder, not on the repository's default branch yet: the forge runs it once it is published there";
  let remote;
  try {
    remote = await fg.module.scheduledTasks(repo);
  } catch (e) {
    // The forge could not be read: what this folder holds is shown, and said unconfirmed (rule 7).
    const why = `the forge could not be read (${e?.message || e})`;
    return [...local].map(([task, text]) => [task, fg.module.readTask(text)]).filter(([, said]) => said).map(([task, said]) => toJob(name, task, said, { confirmed: false, why }, sched));
  }
  const secrets = await secretsOf(fg, repo, sched);
  const lacking = secrets.secretsChecked && secrets.missingSecrets.length ? { missingSecrets: secrets.missingSecrets } : {};
  const out = [];
  const shown = new Set();
  for (const t of remote) {
    const said = fg.module.readTask(t.text);
    // On the default branch, and not scheduled: not a job of the clock.
    if (!said) continue;
    shown.add(t.task);
    const here = local.get(t.task);
    // What this folder would change once published: the task removed, or its file changed.
    const pending = here === undefined ? "removed" : normal(here) !== normal(t.text) ? "changed" : null;
    out.push(toJob(name, t.task, said, { enabled: t.state === "active", confirmed: true, ...(t.state !== "active" ? { why: asleep(t, sched) } : {}), ...(pending ? { pending } : {}), ...lacking }, sched));
  }
  for (const [task, text] of local) {
    if (shown.has(task)) continue;
    const said = fg.module.readTask(text);
    if (said) out.push(toJob(name, task, said, { confirmed: false, why: unpublished, pending: "publication", ...lacking }, sched));
  }
  return out;
}

export async function register(job, { dryRun = false } = {}) {
  const fg = await forge();
  const sched = schedulerOf(fg, "nothing was registered");
  if (job.kind !== "route") throw unsupported(PROVIDER, `a job of kind "${job.kind}"`, `${SETUP}#jobs`);
  if (job.timezone && !sched.timezones) throw unsupported(PROVIDER, "a timezone", `${sched.displayName} runs in UTC: write the schedule in UTC.`);
  const gaps = scheduleGaps(job.schedule);
  if (gaps.problem) throw new ProviderError(EXIT.ERROR, `This schedule cannot be read (${gaps.problem}): nothing was registered, a task the clock cannot read would never run.`);
  if (gaps.min !== null && gaps.min < sched.minIntervalSeconds) {
    throw Object.assign(unsupported(PROVIDER, `a step shorter than ${sched.minIntervalSeconds / 60} minutes`, `${SETUP}#interval`), { minIntervalSeconds: sched.minIntervalSeconds });
  }
  await readyOrFail(fg, "Nothing was registered.");
  const { root, repo } = placeOrFail(fg, "Nothing was registered.");
  const info = await asked(() => fg.module.repository(repo), "Nothing was registered.");
  const path = fg.module.taskPath(job.task);
  const file = join(root, path);
  const wanted = wantedText(fg, job);
  const local = existsSync(file) ? readFileSync(file, "utf8") : null;
  const sameHere = local !== null && normal(local) === normal(wanted);
  if (local !== null && !sameHere && !shipped.untouchedShipped(local)) {
    throw new ProviderError(
      EXIT.ERROR,
      `${path} was written or changed by hand: the harness never replaces a task's file it did not write as it stands. Change its schedule in the file itself, or remove the task (clock.mjs unregister) and register it again. Nothing was changed.`,
      { reason: "edited", file: path },
    );
  }
  // The one file the forge reads, where it reads only one: refused before anything is written.
  const rootFile = rootFileFor(fg, root);
  // What the forge shows on the default branch (rule 7).
  const remote = await asked(() => fg.module.task(repo, job.task), "Nothing was registered.");
  const running = remote !== null && normal(remote.text) === normal(wanted);
  // The file must reach the forge to run: whether this machine may push an automation's file is
  // read first (C11), never found out from a push that is refused. A blank run refuses as the real
  // one does: what tries a task at blank first (schedule-route.mjs) then leaves nothing behind.
  const may = running ? true : await fg.module.mayWriteAutomations().catch(() => null);
  if (may === false) {
    throw new ProviderError(
      EXIT.NOT_CONFIGURED,
      `This machine's sign-in at the forge may not push an automation's file: ${path} would stay written in the folder and never run. /start-hypervibe-code renews the sign-in with the right to write automations. Nothing was registered.`,
      { reason: "no-write-right", procedure: `${SETUP}#forge` },
    );
  }
  // What the person should hear whatever happens next: who is told of a failure, what the task
  // costs on a private repository, that a public one puts its tasks to sleep, a secret that lacks.
  // A visibility the forge does not say is said unknown, never guessed (C19).
  const perMonth = Math.round((gaps.runs / 1461) * 30.4375);
  const visibility = info.private === true ? "private" : info.private === false ? "public" : "unknown";
  const extra = {
    alert: "set",
    notifies: sched.notifies,
    runsPerMonth: perMonth,
    visibility,
    // What the project's forge says of a repository like this one (its scheduler's sheet, lot 7,
    // 5f-4): whether its runs count, whether its tasks sleep when it is idle.
    ...(visibility !== "public" || sched.billsPublic === true ? { minutesPerMonth: perMonth } : {}),
    ...(visibility !== "private" && sched.sleepsWhenIdle === "public" ? { sleepsWhenIdle: true } : {}),
    ...(may === null ? { mayWriteAutomations: null } : {}),
    ...(await secretsOf(fg, repo, sched)),
  };
  const replaced = local !== null || remote !== null;
  if (dryRun) return { registered: false, confirmed: false, job, replaced, dryRun: true, file: path, ...extra };
  if (!sameHere) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, wanted, "utf8");
  }
  if (rootFile?.write) {
    mkdirSync(dirname(join(root, rootFile.path)), { recursive: true });
    writeFileSync(join(root, rootFile.path), rootFile.content, "utf8");
  }
  const rootOut = rootFile?.write ? { rootFile: rootFile.path } : {};
  // Where the forge keeps a task's schedule apart from its file (lot 7, 5f-4): made now, in this
  // identity's name. Until the file is published, its runs find no task to start and the forge
  // makes nothing of them. Elsewhere nothing is sent.
  const arm = await asked(
    () => fg.module.armSchedule(repo, path, { schedule: job.schedule, timezone: job.timezone ?? null, label: job.task }),
    `The task's file is written in the project (${path}), and its schedule could not be made at the forge: register it again.`,
  );
  const armed = arm?.armed ? { armed: true, ...(arm.nextRunAt !== undefined ? { nextRunAt: arm.nextRunAt } : {}), ...(arm.owner ? { scheduleOwner: arm.owner } : {}) } : {};
  if (running) {
    // The forge shows this very file on the default branch: the task is on the clock, awake or
    // asleep (where the schedule lives apart, as it stands once armed).
    const now = arm?.armed ? { ...remote, state: arm.state ?? remote.state } : remote;
    return { registered: true, confirmed: true, ...(sameHere && !rootFile?.write ? { unchanged: true } : {}), job, replaced, file: path, ...rootOut, enabled: now.state === "active", ...(now.state !== "active" ? { why: asleep(now, sched) } : {}), ...armed, ...extra };
  }
  return {
    registered: false,
    confirmed: false,
    job,
    replaced,
    file: path,
    written: !sameHere,
    ...rootOut,
    pending: "publication",
    reason: `the task's file is written in the project (${path}): the forge runs it once it is on the repository's default branch (${info.defaultBranch})`,
    ...armed,
    ...extra,
  };
}

export async function unregister(designated) {
  const fg = await forge();
  await readyOrFail(fg, "Nothing was removed.");
  const { root, repo } = placeOrFail(fg, "Nothing was removed.");
  schedulerOf(fg, "nothing was removed");
  const path = fg.module.taskPath(designated.task);
  const file = join(root, path);
  const here = existsSync(file);
  // Where the forge keeps the task's schedule apart from its file (lot 7, 5f-4): removed first, so
  // that the task stops at once. Nothing is sent elsewhere.
  const disarm = await asked(() => fg.module.disarmSchedule(repo, path), "Nothing was removed.");
  // `disarmed`: a schedule was removed now; `apart`: the forge keeps the schedule apart from the
  // file, so whatever the file, the task no longer runs.
  const removedNow = disarm?.disarmed === true;
  const stopped = disarm?.apart === true;
  const told = removedNow ? { disarmed: true } : {};
  let remote;
  try {
    remote = await fg.module.task(repo, designated.task);
  } catch (e) {
    // Without this folder's file there is nothing to do here, and whether the clock carries the
    // task is not known: said, never "it did not carry it" (rule 4).
    if (!here && !removedNow) throw new ProviderError(EXIT.ERROR, `${e?.message || e} Nothing was removed. Retry in a moment.`, { state: "unknown" });
    if (here) rmSync(file);
    return { removed: true, confirmed: stopped, file: path, ...told, reason: `${here ? `the task's file is removed from the project (${path}); ` : ""}${stopped ? "the forge keeps no schedule to run it any more; " : ""}the forge could not be read${stopped ? " further" : ", so whether it still runs there is not known"}` };
  }
  if (!here && remote === null) return removedNow ? { removed: true, confirmed: true, file: path, ...told } : { removed: false };
  if (here) rmSync(file);
  if (remote === null) return { removed: true, confirmed: true, file: path, ...told };
  if (stopped) {
    return {
      removed: true,
      confirmed: true,
      ...told,
      file: path,
      pending: "publication",
      reason: `the forge keeps no schedule to run it any more, so it no longer runs; the task's file is removed from the project (${path}), and leaves the repository once the removal is on its default branch`,
    };
  }
  return {
    removed: true,
    confirmed: false,
    file: path,
    pending: "publication",
    reason: `the task's file is removed from the project (${path}): the forge stops running it once the removal is on the repository's default branch`,
  };
}

/** The repository's secret its scheduled tasks read, put by the person whose project it is (their
 *  scheduled-task skill, /rotate-secret). In an organisation it is the
 *  administrator's to set (the clock's `secretSetBy` option): a value kept on a collaborator's
 *  machine never replaces it. */
export async function putSecret(name, value) {
  if (ctx.options.secretSetBy === "administrator") throw unsupported(PROVIDER, "putSecret", `${SETUP}#secret`);
  if (!/^CRON_SECRET(?:_[A-Z0-9_]+)?$/.test(String(name ?? ""))) {
    throw unsupported(PROVIDER, `putSecret (${name})`, `${SETUP}#secret`);
  }
  const fg = await forge();
  await readyOrFail(fg, "Nothing was written.");
  const { repo } = placeOrFail(fg, "Nothing was written.");
  const sched = schedulerOf(fg, "nothing was written");
  let names;
  try {
    names = await fg.module.secretNames(repo);
  } catch {
    throw new ProviderError(EXIT.ERROR, `The repository's secrets could not be read at the forge: ${sched.secretName} was not written.`, { state: "unknown" });
  }
  await asked(() => fg.module.setSecret(repo, sched.secretName, value), "Nothing was written.");
  return { put: true, replaced: names.has(sched.secretName), name: sched.secretName };
}

/** A schedule kept in a timezone moves by an hour twice a year. */
const ZONE_SECONDS = 3600;

/** Rule 1: the runs the forge started by itself, task by task. The clock's pulse is its most
 *  frequent task's: silent when that task's last run is older than its longest gap plus the delay
 *  the forge allows itself. `late`: every task awake whose own last run, or first, is overdue: the
 *  forge runs or drops each task's runs by itself. A task that has never run is counted from the
 *  day the forge last saw its automation change: late once its first run is overdue, never "not
 *  yet" for ever. A task the person put to sleep is not due; one the forge put to sleep by itself
 *  is, and shows as late. */
export async function lastRuns() {
  const fg = await forge();
  await readyOrFail(fg, "Nothing was read.");
  const { repo } = placeOrFail(fg, "Nothing was read.");
  const sched = schedulerOf(fg, "nothing was read");
  const name = repo.split("/").pop();
  const unknown = (reason) => ({ runs: [], everySeconds: null, alertAfterSeconds: null, source: PROVIDER, state: "unknown", reason });
  try {
    const runs = [];
    const paced = [];
    for (const t of await fg.module.scheduledTasks(repo)) {
      const said = fg.module.readTask(t.text);
      if (!said) continue;
      const seen = await fg.module.taskRuns(repo, t.task, { limit: 5 });
      for (const r of seen) runs.push({ at: r.at, ok: r.ok, job: `${name}/${t.task}` });
      if (t.state === "paused") continue;
      const gaps = scheduleGaps(said.schedule);
      if (gaps.max === null) continue;
      paced.push({ task: t.task, every: gaps.max, late: sched.lateSeconds + (said.timezone ? ZONE_SECONDS : 0), last: seen[0]?.at ?? null, written: t.updatedAt ?? t.createdAt ?? null });
    }
    runs.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    const pulse = paced.sort((a, b) => a.every - b.every)[0] ?? null;
    // Read, and nothing to watch: "idle", never "unknown" (what a watchdog alerts on).
    if (!pulse) return { ...unknown("the clock carries no task awake that runs often enough to tell: nothing is due"), state: "idle", runs: runs.slice(0, 20), late: [] };
    const head = { runs: runs.slice(0, 20), everySeconds: pulse.every, alertAfterSeconds: pulse.every + pulse.late, source: PROVIDER, watched: `${name}/${pulse.task}` };
    // How a task stands: its last run, or, without any, the day its automation was last seen to change.
    const standing = (p) => {
      const t = Date.parse(String(p.last ?? p.written ?? ""));
      return Number.isFinite(t) ? { age: Date.now() - t, overdue: Date.now() - t > (p.every + p.late) * 1000 } : { age: null, overdue: false };
    };
    const late = paced.filter((p) => standing(p).overdue).map((p) => ({ job: `${name}/${p.task}`, lastAt: p.last, everySeconds: p.every, ...(p.last ? {} : { never: true }) }));
    const mine = standing(pulse);
    if (mine.age === null) return { ...head, state: "unknown", reason: "the forge shows no scheduled run of this task, and does not say when its automation was written", late };
    if (pulse.last) return { ...head, state: mine.overdue ? "silent" : "running", late };
    if (!mine.overdue) return { ...head, state: "idle", reason: "this task was published too recently to have run: nothing was due yet", late };
    return { ...head, state: "silent", reason: "this task has never run, and its first run is overdue", late };
  } catch (e) {
    return unknown(e?.message || String(e));
  }
}

/** One run now, started at the forge and followed to its end (rule 11): THIS run, by the identifier
 *  the forge gives for it (C8). The answer says how the call to the site went, which a schedule's
 *  own run only says by mail. */
export async function trigger(designated) {
  const fg = await forge();
  await readyOrFail(fg, "Nothing was started.");
  const { repo } = placeOrFail(fg, "Nothing was started.");
  const sched = schedulerOf(fg, "nothing was started");
  const t = await asked(() => fg.module.task(repo, designated.task), "Nothing was started.");
  if (t === null) {
    throw new ProviderError(EXIT.NOT_FOUND, `The clock carries no job ${where(designated)}: its file is not on the repository's default branch (it runs, and can be started, once it is published there). Nothing was started.`, { reason: "not-published" });
  }
  if (!fg.module.readTask(t.text)?.byHand) throw unsupported(PROVIDER, "trigger (this task takes no run by hand)", `${SETUP}#trigger`);
  const at = new Date().toISOString();
  const started = await asked(() => fg.module.runTask(repo, designated.task), "Nothing was started.");
  const end = await asked(() => fg.module.waitRun(repo, started.id, { timeoutSeconds: (sched.perRunSeconds ?? 900) + 120 }), "");
  return { started: true, at, ok: end.state === "success", conclusion: end.state, ...(end.reason ? { reason: end.reason } : {}), ...(end.url ? { page: end.url } : {}) };
}

async function toggle(designated, enabled) {
  const fg = await forge();
  await readyOrFail(fg, "Nothing was changed.");
  const { repo } = placeOrFail(fg, "Nothing was changed.");
  schedulerOf(fg, "nothing was changed");
  const before = await asked(() => fg.module.task(repo, designated.task), "Nothing was changed.");
  if (before === null) throw new ProviderError(EXIT.NOT_FOUND, `The clock carries no job ${where(designated)}: its file is not on the repository's default branch. Nothing was changed.`, { reason: "not-published" });
  // What the forge shows once asked, never the request echoed (rule 7).
  const back = await asked(() => fg.module.setTaskEnabled(repo, designated.task, enabled), "Nothing was changed.");
  return { enabled: back.enabled === true, confirmed: back.enabled === Boolean(enabled) };
}

export const pause = (designated) => toggle(designated, false);
export const resume = (designated) => toggle(designated, true);

/** Where the runs and what they printed are read: at the forge, on the repository's own page. */
export async function logs({ job } = {}) {
  const fg = await forge().catch(() => null);
  const repo = fg ? place(fg).repo : null;
  const page = repo && typeof fg.module.tasksPage === "function" ? fg.module.tasksPage(repo, job?.task ?? null) : null;
  return { procedure: `${SETUP}#logs`, ...(page ? { page } : {}) };
}

/** What is left for more tasks: the account's monthly minutes, which this machine cannot read. */
export async function slots() {
  const fg = await forge().catch(() => null);
  return { used: null, max: null, left: null, what: (fg?.module.meta?.scheduler ?? S).monthly };
}

/** What this folder holds of the clock, against this harness, without the forge. */
export async function local() {
  const fg = await forge().catch(() => null);
  const root = shipped.repositoryRoot(ctx.projectDir);
  if (!root || !fg?.module.meta?.scheduler) return { heldHere: false, behind: null, reasons: [] };
  if (!localTasks(fg, root).size) return { heldHere: false, behind: null, reasons: [] };
  const reasons = staleFiles(fg, root).map((s) => `${s.path} was written by an earlier version of the harness`);
  return { heldHere: true, behind: reasons.length > 0, reasons };
}

/** Nothing of its own at a provider: a task's automation is the project's, in its repository. */
export function ownResources() {
  return [];
}

export async function quotas() {
  const fg = await forge().catch(() => null);
  return {
    available: false,
    metrics: [],
    note: "Les minutes d'automatisation consommées ne se lisent pas depuis ce poste : c'est le compte de la forge qui les compte.",
    checked: (fg?.module.meta?.scheduler ?? S).checked,
  };
}

export async function rules() {
  const fg = await forge().catch(() => null);
  const sched = fg?.module.meta?.scheduler ?? S;
  return {
    lines: [
      `Scheduled tasks run on the schedule of the project's repository (${sched.displayName}: ${sched.minIntervalSeconds / 60} minutes at the shortest, possibly late under load, from the default branch only): each calls the site's /api/cron/<task> route with the repository's ${sched.secretName}.`,
      "Register, change or remove a task through the harness (its scheduled-task skill, clock.mjs), never by editing its file by hand: a file changed by hand is no longer replaced by the harness.",
    ],
  };
}

export async function subprocessor() {
  const fg = await forge().catch(() => null);
  return (fg?.module.meta?.scheduler ?? S).subprocessor;
}
