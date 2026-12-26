// contract.mjs - What a CLOCK is, whichever provider makes it tick.
//
// FROZEN on 04/10/2026 (lot 6 of docs/conception-stack-modulaire.md, step 7). Drafted on 30/09/2026
// from the inventory of the three harnesses and the reading of the other clocks (_outils/lot6/ of
// the couture), on the author's decisions of the same day (a second provider that runs one trigger per
// job, the forge's schedule as the collaborator's clock and as the watchdog, one clock per account
// that a project may override, the narrowest keys, a watchdog shipped with the clock on another
// provider). It froze once both ways of waking had passed on real accounts: today's dispatcher,
// its registry read back and taken over by another machine (01/10/2026); a provider that keeps one
// trigger per job, and the watchdog on the forge (02/10/2026); then the backups by export and the
// restoration of a copy by one pass of an image (02-03/10/2026, runImage). A contract drawn from
// one implementation looks like it.
//
// Frozen means: a verb, a rule or a list below changes here only by a decision written in the
// plan, with every module and the recette moved in the same change. The recette holds the frozen
// lists (test-clock-contract.mjs, "le contrat est fige"): a verb added in passing makes it fail.
// What a provider cannot do is never a reason to change the contract: it answers "not
// supported", with its procedure.
//
// AMENDED on 23/10/2026 (decision 4 of the pass before lot 9, final review 4.15 c): the alert
// channel carries the language its emails are written in (`lang`, one of ALERT_LANGUAGES; French
// when it names none, the language the alerts were always written in), set by setup with the
// rest of the channel and kept with it; status says it with the addresses. The clock's own words
// are written in it, accents included. What a module's job brings into an alert (a backup's
// diagnosis, a quota's hint) stays in that module's words: the form of a job file (lot 4) carries
// no language.
//
// A clock wakes the scheduled jobs of the projects of one account (a person, an organisation). It
// has two sides (the plan's schema couture-14). What MAKES IT TICK is this contract. The WORK it
// does comes from the modules of the other capabilities, as job files in the form written in lot 4
// (scripts/clock/runtime/job-modules.mjs): a job file receives only ctx = {secrets, fetch, now,
// log, warn}, and no job changes with the clock.
//
// Two ways to wake, and a module says which (meta.model):
//   "dispatcher"  one process woken every minute reads its registry and runs what is due. The
//                 registry ships with the code: registering writes the registry, then deploys.
//   "triggers"    the provider keeps one trigger per job and starts a run with its arguments.
//                 Registering creates the trigger; the jobs' code is published once.
// The facade speaks in jobs either way; the module translates.
//
// THE RULES. Each closes a defect of the inventory (_outils/lot6/INVENTAIRE.md, its numbers):
//   1. A run is seen from elsewhere. Every module says when its last REAL runs happened, read at
//      the provider (lastRuns), and after how long a silence is a failure. A watchdog reads it
//      from ANOTHER provider than the clock's: what it runs there is the module's own (watch()),
//      and the key it reads with can only read (watchAccess(), rule 3). (The six silent hours of
//      05/08/2026: no heartbeat, a probe that checked the worker existed, not that it ran.)
//   2. A value never travels in clear: the standard input only, never an argument, never printed,
//      never offered in a command to copy. The clock's own administration key lives in the vault.
//      (The token once printed by an agent's setup (1), ADMIN_TOKEN in the system's environment.)
//   3. A job receives only what it declares, and the clock holds the narrowest key its module can
//      make (meta.narrowestAccess says what that is, or that it cannot do narrower than the
//      account). What only reads is given a key that can only read: the watchdog (watchAccess()),
//      and a job of the clock that only reads (meta.readSecret). A module's job says what each of
//      its keys reaches (`reaches`, in its declaration), and the clock repeats it. A key its
//      module ISSUES (`issued`) is made for the job's project, bounded to it: the clock asks for
//      it when the job is registered (accessOf, below), keeps it under a name of the project's
//      own (issuedSecretName), hands it to that job alone, and it leaves with the job. (Every
//      secret handed to every module job (11), the full provider token for an analytics read, the
//      database account's key.)
//   4. "Absent" only after a read that succeeded. A failed probe is "unknown", never "no clock":
//      nothing is ever deployed over a clock that could not be read, and an unreadable list is not
//      an empty one. (The organisation's clock erased by a second machine (4), secrets taken for
//      absent when their list could not be read.)
//   5. Nothing is guessed. The clock's account is chosen and recorded; its address and its state
//      are read at the provider; a site's address comes from the host's facade, and the host's
//      ownsAddress checks it when a job is registered. (The first account of the list taken, the
//      clock's address composed, a site's address written by hand.)
//   6. A job belongs to a project, and leaves with it. It is designated by its project and its
//      task, never by a composed name; it is removed with the project, reminders included; its
//      addresses follow when the site's domain changes. (`a-b` + `c` overwriting `a` + `b-c`,
//      orphan reminders, /add-domain leaving the registry behind.)
//   7. Registered means confirmed at the provider. A registration is said done only once the
//      clock has been read back: the local registry is not a proof. (A commit before a deploy, a
//      grep of the local file taken for a registration.)
//   8. The ceilings are said in one place, dated (limits()): triggers, calls and CPU per run, the
//      smallest interval, how long a run may last, the monthly budget. And the module keeps to
//      them: a clock with one run per minute spreads its jobs rather than going over. (Backups
//      beyond the 50 calls of a run (5), five triggers written in the code.)
//   9. An alert always goes out, or says why it cannot. One alert channel, set once for the
//      clock, never borrowed from a job, receives every failure: a call refused, a target
//      skipped, a watch that could not read, an expiry. (A dead watch reporting "all fine" (8),
//      the address borrowed from the quota job.)
//  10. Changing the clock's code is a named gesture, and it asks for a confirmation, whatever the
//      script. Registering a job never brings the code up to date on the way, and nothing ever
//      takes it backwards: a clock says which version of its code it runs, and a harness that
//      ships an older one leaves it alone. (register.mjs copying worker.js and deploying without
//      a question, the security page promising more (7).)
//  11. Triggering and inspecting go through the module, by the provider's API, or "unsupported"
//      with the procedure; never through an HTTP address assumed open. (The control plane of a
//      new clock that never answered (3).)
//  12. The clock belongs to its account (in an organisation, to the organisation), not to a
//      machine. The provider is the truth: the registry is read back there (the deployed code
//      carries it) or in the organisation's space, and what a machine holds is a working copy.
//      Every change starts from the registry the clock RUNS, so another machine takes over, and
//      two machines change it in turn, without erasing anything; a copy changed by hand is
//      never deployed. (A registry on one disk, an administrator demoted, a takeover that
//      erases.)
//
// Errors are thrown as ProviderError (scripts/stack/contract.mjs): 4 absent (after a read that
// succeeded, rule 4), 6 unsupported (with its manual procedure), 7 not set up, 1 anything else.

/** The ways a clock wakes (meta.model, above). */
export const MODELS = Object.freeze(["dispatcher", "triggers"]);

/** The kinds of job, the same whatever the clock. */
export const JOB_KINDS = Object.freeze({
  route: "calls the /api/cron/<task> route of the project's site, with the project's secret",
  module: "runs a job a module of another capability brings (a database's backup, a provider's consumption)",
  expiry: "reminds, by email, that a credential of the project stops working on a date",
});

/** What a job of kind "module" runs, in the job file of its module (job-modules.mjs). */
export const MODULE_JOBS = Object.freeze(["snapshot", "usage"]);

/** Where a site answers its scheduled tasks. The path is the task's, under this prefix. */
export const ROUTE_PREFIX = "/api/cron/";

/** A project's or a task's name: kebab-case ASCII, as the harness names everything. */
export const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The secret a project's site checks on its scheduled routes, as the clock holds it: one per
 *  project (its CRON_SECRET), under a name of its own on the clock. */
export const projectSecretName = (project) => `CRON_SECRET_${String(project).toUpperCase().replace(/-/g, "_")}`;

/** A secret's name on a clock. */
export const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,127}$/;

/** The name a clock keeps a key under when its module issued it for ONE project (rule 3): the
 *  name the job declares, and the project. The job still reads it under the name it declares. */
export const issuedSecretName = (name, project) => `${name}_${String(project).toUpperCase().replace(/-/g, "_")}`;

/** What a module's job asks of a run (the `needs` of its declaration: seconds, calls, cpuMs)
 *  that a clock's runs cannot give (the `perRun` of its limits()): the names, empty when the job
 *  fits. A ceiling the clock does not have (null) fits anything. A clock that cannot give what a
 *  job asks refuses to register it (6), and says so: it would fail at every run otherwise. */
export function needsUnmet(needs, perRun) {
  const out = [];
  for (const [what, wanted] of Object.entries(needs ?? {})) {
    const ceiling = perRun?.[what];
    if (typeof ceiling === "number" && Number.isFinite(wanted) && ceiling < wanted) out.push(what);
  }
  return out;
}

/** What a probe of the clock found (rule 4): "unknown" is never read as "absent". */
export const STATES = Object.freeze(["deployed", "absent", "unknown"]);

/** What a reading of the clock's runs found (lastRuns().state). "idle" is read, and nothing was
 *  due: never taken for "silent", nor "unknown" for either. */
export const RUN_STATES = Object.freeze(["running", "silent", "idle", "unknown"]);

/** What a key the clock holds for a job can reach (rule 3): "project", the project the job is for
 *  and nothing else; "account", the provider's whole account. A module's job says it for each of
 *  its keys, in its declaration (`reaches`); the clock repeats it, job by job (jobs(): `holds`).
 *  A key that reaches more than it serves is then a fact anyone can read, not a surprise. */
export const REACHES = Object.freeze(["project", "account"]);

/** The languages the clock's alerts are written in (rule 9, amended on 23/10/2026): the alert
 *  channel names one (`lang`), and a channel that names none is written in the first, the
 *  language the alerts were always written in. The clock's own code holds the words of each
 *  (scripts/clock/runtime/worker.js, whose recette compares its languages with this list). */
export const ALERT_LANGUAGES = Object.freeze(["fr", "en"]);

/** The script a watchdog runs (watch()), in the folder where the forge keeps its automations'
 *  scripts: the forge's automation calls it by this name whatever the clock, so that changing
 *  clock changes this file, never the automation. */
export const WATCH_SCRIPT = "clock-watch.mjs";

/** What that script reads in its environment, and nothing else of the clock.
 *    token   the key that can only READ the clock (watchAccess()): a secret of the watch's
 *            repository
 *    space, id   where the clock lives at its provider: the account's space, and the clock in
 *            it. Not secrets: the automation itself carries them, and any machine reads back
 *            there WHICH clock a watch watches (rule 7)
 *    since   when the previous watch started (an ISO date), as the forge's automation read it;
 *            empty when it could not
 *    every   the seconds between two watches: what bounds the window without `since` */
export const WATCH_ENV = Object.freeze({ token: "CLOCK_TOKEN", space: "CLOCK_SPACE", id: "CLOCK_ID", since: "CLOCK_WATCH_SINCE", every: "CLOCK_WATCH_EVERY" });

/** What makes a watchdog alert, from what lastRuns() answers: the reasons, empty when it does
 *  not. "silent" and "unknown" always; a job that is late (a clock with triggers); never "idle".
 *  A module's watch adds its own (a job that failed, on a clock with no alert channel). */
export function alarms(answer) {
  const out = [];
  if (answer?.state === "silent") out.push("silent");
  if (answer?.state === "unknown") out.push("unknown");
  if (!RUN_STATES.includes(answer?.state)) out.push("unknown");
  if (Array.isArray(answer?.late) && answer.late.length) out.push("late");
  return [...new Set(out)];
}

/** Why a clock cannot be used as it is, in one word (status().reason). */
export const STATUS_REASONS = Object.freeze([
  "no-key", //      the credential the module declares is not readable here
  "refused", //     the provider refused the credential
  "unreachable", // the provider did not answer, or answered in error: nothing is known
  "no-account", //  the clock's account is not chosen (several, or none listed): recorded, never guessed
  "absent", //      read, and there is no clock on this account (setup creates it)
  "behind", //      the clock runs code older than this harness (update, a named gesture)
  "ahead", //       the clock runs code NEWER than this harness: this machine's harness is updated first
  "held-elsewhere", // it runs, and keeps its registry on the machine that set it up (deployed before
  //                  rule 12): nothing of it is read nor changed from here until that machine updates it
]);

/** A five-field schedule (minute hour day-of-month month day-of-week), UTC unless the job names a
 *  timezone its clock keeps. Checked for its shape; each module refuses what its provider cannot
 *  run (a step smaller than meta.minIntervalSeconds, a field it does not read). */
export const SCHEDULE = /^\s*\S+\s+\S+\s+\S+\s+\S+\s+\S+\s*$/;

/** What a provider does by itself, that a job relies on without asking. Each module says, for each
 *  (meta.implicit), what its provider does. */
export const IMPLICIT = Object.freeze({
  catchUp: "a run missed while the clock was down is run later, or never",
  retries: "a run that failed is started again by the provider, or not",
  overlap: "a run still going when the next one is due is skipped, queued, or run alongside",
});

/** A job's identity: its project and its task (rule 6). An account's own job (the quota watch)
 *  has no project. */
export const jobKey = (job) => `${job?.project ?? "*"}/${job?.task ?? ""}`;

/**
 * @typedef {{
 *   project: string|null,
 *   task: string,
 *   kind: "route"|"module"|"expiry",
 *   schedule: string,
 *   timezone?: string,
 *   url?: string,
 *   module?: {capability: string, job: "snapshot"|"usage", provider?: string|null, target?: object},
 *   expiresAt?: string,
 *   what?: string,
 *   secrets?: string[],
 *   enabled?: boolean,
 * }} Job
 *   project  the project it belongs to (null: the account's own job, such as the quota watch)
 *   url      kind "route": the site's own address and the route, read at the host (rule 5)
 *   module   kind "module": the capability whose module brings the job, which job, the provider
 *            (null: the project's default), and its target ({databaseId} for a backup, and
 *            whatever else its module's declaration lists in `targetShape`: the module's facade
 *            says it, a skill pipes it as it is). The
 *            account's own watch (project null, job "usage") names no capability: it runs the
 *            usage job of every module the clock carries, with its thresholds as its target
 *   expiresAt, what   kind "expiry": the date (ISO) and what stops working then
 *   secrets  the names the job declares (rule 3): nothing else of the clock reaches it
 *   enabled  false: kept, not run (pause, resume)
 */

/** The problems of a job's shape, empty when it can be handed to a module. */
export function jobProblems(job) {
  const problems = [];
  if (!job || typeof job !== "object") return ["a job is an object"];
  if (job.project !== null && !(typeof job.project === "string" && NAME.test(job.project))) {
    problems.push("project: a kebab-case name, or null for the account's own job");
  }
  if (!(typeof job.task === "string" && NAME.test(job.task))) problems.push("task: a kebab-case name");
  if (!Object.hasOwn(JOB_KINDS, job.kind)) problems.push(`kind: one of ${Object.keys(JOB_KINDS).join(", ")}`);
  if (!(typeof job.schedule === "string" && SCHEDULE.test(job.schedule))) problems.push("schedule: five fields");
  if (job.timezone !== undefined && !(typeof job.timezone === "string" && /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(job.timezone))) {
    problems.push("timezone: an IANA name");
  }
  if (job.kind === "route") {
    if (!job.project) problems.push("a route belongs to a project");
    let url = null;
    try {
      url = new URL(String(job.url ?? ""));
    } catch {
      url = null;
    }
    if (!url || url.protocol !== "https:") problems.push("url: the site's https address, read at the host (rule 5)");
    else if (url.pathname !== `${ROUTE_PREFIX}${job.task}`) problems.push(`url: the route of the task, ${ROUTE_PREFIX}${job.task}`);
    else if (url.username || url.password || url.search) problems.push("url: an address, with nothing of a credential in it (rule 2)");
  }
  if (job.kind === "module") {
    const m = job.module;
    // The account's own watch (no project, job "usage") runs the usage job of every module the
    // clock carries: it names no capability.
    const accountWatch = job.project === null && m?.job === "usage";
    if (!m || typeof m !== "object") problems.push("module: {capability, job, provider?, target?}");
    else {
      if (!accountWatch && !(typeof m.capability === "string" && NAME.test(m.capability))) problems.push("module.capability: a capability's name");
      if (accountWatch && m.capability !== undefined) problems.push("module.capability: none for the account's watch, which runs every module's usage job");
      if (!MODULE_JOBS.includes(m.job)) problems.push(`module.job: one of ${MODULE_JOBS.join(", ")}`);
      if (m.provider !== undefined && m.provider !== null && !(typeof m.provider === "string" && NAME.test(m.provider))) {
        problems.push("module.provider: a provider's name, or null for the project's default");
      }
    }
  }
  if (job.kind === "expiry") {
    if (!job.project) problems.push("a reminder belongs to a project");
    if (!Number.isFinite(Date.parse(String(job.expiresAt ?? "")))) problems.push("expiresAt: a date");
    if (!(typeof job.what === "string" && NAME.test(job.what))) problems.push("what: what stops working, a kebab-case name");
  }
  if (job.secrets !== undefined) {
    if (!Array.isArray(job.secrets) || job.secrets.some((s) => typeof s !== "string" || !SECRET_NAME.test(s))) {
      problems.push("secrets: the NAMES the job declares");
    }
  }
  if (job.enabled !== undefined && typeof job.enabled !== "boolean") problems.push("enabled: true or false");
  return problems;
}

/**
 * @typedef {{at: string, ok: boolean|null, job?: string}} Run
 *   at: when the provider says the run started (ISO); ok: its outcome when the provider says it
 *
 * @typedef {{plan: string, checked: string, model: "dispatcher"|"triggers", minIntervalSeconds: number,
 *            perRun: {calls: number|null, cpuMs: number|null, seconds: number|null}|null,
 *            triggers: {max: number|null, perJob: boolean}|null, monthly: string|null,
 *            sources: string[]}} Limits
 */

/** The management plane of the clock. Every provider implements all of it; a verb its provider
 *  cannot do throws `unsupported(...)` with the manual procedure. */
export const MANAGEMENT = Object.freeze({
  capability: "clock",
  required: [
    // limits(): Limits
    //   Rule 8. `plan` is "unknown" when it could not be read, never a guess. `perRun`: what one
    //   run may do (a dispatcher's jobs share it); `triggers`: how many the account may keep.
    "limits",

    // setup(opts: {dryRun?: boolean, alert?: {recipient?: string, senderEmail?: string, senderName?: string,
    //   emailProvider?: string, lang?: string}}):
    //   {state: "created"|"existing"|"taken-over"|"would-create"|"would-repair"|"would-take-over",
    //    deployed: boolean, reasons: string[], alert: "set"|"kept"|"missing", procedure?: string}
    //   Creates the clock and its alert channel, or finds them. NEVER erases (rule 4): over a clock
    //   whose state is "unknown", it refuses (1), and over one another machine keeps, it takes
    //   over by reading its registry at the provider, never by replacing it (rule 12):
    //   "taken-over" says this machine made its working copy, and nothing was deployed for that.
    //   A clock that runs another code than this harness is not taken over (1, "ahead" or
    //   "behind"), nor one whose registry cannot be read back ("held-elsewhere"). `dryRun`
    //   says what it would do and changes nothing. The alert channel is the clock's own (rule 9),
    //   and so is the key it sends with: setup says whether the clock holds it. That key's name on
    //   the clock, and where the harness keeps it, are what the email service's MODULE declares
    //   (S29, amended on 17/10/2026, lot 8 step 8e: scripts/clock/alert-key.mjs), never composed
    //   from the service's name; a service without a module here leaves `alertKey`
    //   "provider-unknown". What `alert` gives
    //   goes over what the clock already has: both addresses the first time (one alone is refused,
    //   nothing set), then what is given changes alone. Its `lang`, one of ALERT_LANGUAGES, is the
    //   language the alerts are written in (amended on 23/10/2026). `procedure`: the clock is
    //   there, and something of it still needs the person (a key the vault did not give).
    "setup",

    // update(opts: {dryRun?: boolean}): {behind: boolean, updated: boolean, reasons: string[],
    //   workingCopy?: "refreshed"}
    //   Brings the jobs' code (the clock's own, the modules' job files) up to this harness: a
    //   named gesture, asked for (rule 10). Registering never does it on the way. Never
    //   backwards: a clock that runs a newer code than this harness is refused (1, "ahead").
    //   What an earlier version of the harness left its own way (where the alert address is
    //   kept, where the clock's own key is kept, a registry only one machine could read) is
    //   settled by the same gesture, since it deploys anyway. With nothing to deploy, a working
    //   copy that still holds an older code is brought in step (`workingCopy`), at blank too:
    //   files of this machine only, nothing of the clock changes.
    "update",

    // jobs(opts?: {project?: string}): (Job & {confirmed: boolean, why?: string, missingSecrets?: string[],
    //   holds?: {secret: string, reaches: "project"|"account"}[]})[]
    //   As the clock RUNS them (rules 7 and 12), from any machine. The secrets' NAMES only.
    //   `confirmed`: the provider shows it (`why`, when it does not). A clock with triggers reads
    //   them at the provider; a dispatcher reads the registry its deployed code carries, and a
    //   machine's working copy only when the provider's cannot be read. `missingSecrets`: the
    //   names a job reads and the clock does not hold, when their list could be read. `holds`:
    //   the keys the job reads on the clock whose reach is declared (REACHES, rule 3): a route's
    //   own secret reaches its project; a module job's keys, what their module says.
    "jobs",

    // register(job: Job, opts?: {dryRun?: boolean, sharedSchedule?: boolean}): {registered: boolean, job: Job,
    //   replaced: boolean, alert: "set"|"borrowed"|"missing", missingSecrets?: string[], unchanged?: boolean,
    //   moved?: string[], tookOver?: boolean, synced?: boolean}
    //   Creates or replaces THIS job (its project and task, rule 6), in the registry the clock
    //   runs (rule 12: `tookOver`, this machine made its working copy of it; `synced`, its copy was
    //   brought in step with what another machine changed), then reads the clock back:
    //   `registered` only when the provider shows it (rule 7). A schedule, a timezone or a step
    //   the provider cannot run is refused before anything changes (6, with the procedure). A job
    //   a module does not bring (a database its provider backs up by itself) is that module's
    //   answer (6, its procedure), and so is a job that asks of a run more than this clock's runs
    //   give (needsUnmet). `alert`: whether a failure of this job has an address to go to
    //   (rule 9); `missingSecrets`: the names the job needs that the clock does not hold yet.
    //   A key the job's module issues is made at the registration (never at blank): `issued`
    //   names what was made, `keysExpireAt` the day it ends when it does (a reminder is then the
    //   caller's to register), and what was made is taken back when the job cannot be written.
    //   The same job registered twice changes nothing the second time (`unchanged`).
    //   `sharedSchedule`: on a clock whose jobs of a kind share ONE schedule (rule 8: a dispatcher
    //   whose backups share a run's budget), the job's schedule becomes the one they all share,
    //   and `moved` names the other projects it moved. Without it, a schedule of its own is
    //   refused (6) and the error carries `schedule`, the one in place.
    "register",

    // unregister(job: {project: string|null, task: string}): {removed: boolean}
    //   `removed: false` when the clock did not carry it (after a read that succeeded, rule 4).
    //   The keys it removed with the job (`keysRemoved`) may come with `valuesErased`, `valuesLeft`
    //   and `namesKeptUntil`, as removeSecret says them (optional).
    "unregister",

    // putSecret(name: string, value: string): {put: boolean, replaced: boolean}
    //   The value comes from the calling process, never from an argument (rule 2): the facade
    //   reads it on its standard input. A secret already on the clock is replaced: a rotation
    //   reaches the clock (defect 2).
    "putSecret",

    // lastRuns(opts?: {since?: string}): {runs: Run[], everySeconds: number|null, alertAfterSeconds: number|null,
    //   source: string, state: "running"|"silent"|"idle"|"unknown", watched?: string, reason?: string,
    //   late?: {job: string, lastAt: string|null, everySeconds: number, never?: boolean}[]}
    //   Rule 1. What the PROVIDER saw run, never what the clock wrote about itself. `state`
    //   (RUN_STATES): "silent" when the last run is older than alertAfterSeconds, and when a job
    //   that has never run is overdue for its first; "idle" when it was read and nothing was due
    //   (a clock with triggers that carries no job awake, or whose most frequent job was written
    //   too recently to have run: a dispatcher ticks whatever it carries, and is never idle);
    //   "unknown" when it could not be read. A watchdog alerts on "silent" and on "unknown",
    //   never on "idle" (alarms(), above). `watched`: the job whose runs give the pulse, on a
    //   clock with triggers; `everySeconds` and `alertAfterSeconds` are null when there is none.
    //   `late`, on a clock with triggers: EVERY job awake whose own last run, or first (`never`),
    //   is overdue. Each trigger fires or is lost by itself, and the pulse of the most frequent
    //   job says nothing of the others; the watched job is among them when the clock is
    //   "silent". A dispatcher has one pulse, and no `late`.
    "lastRuns",
  ],
  optional: [
    // trigger(job: {project: string|null, task: string}): {started: boolean, at: string, ok?: boolean|null,
    //   reason?: string}
    //   One run now, through the provider's API (rule 11). A clock that can follow the run to its
    //   end says how it went (`ok`; null: not ended yet; `reason` when it did not go well).
    "trigger",

    // runImage(run: {image: string, command: string[], secrets: {[NAME]: string}, seconds: number,
    //   label: string}): {ran: boolean, ok: boolean|null, exitCode: number|null, seconds: number|null,
    //   reason?: string, left?: string[]}
    //   ONE pass of an image, now, outside the registry (added on 03/10/2026, lot 6, step 5 bis.6):
    //   not a job, never scheduled, seen by nothing that reads the clock's jobs (jobs(), lastRuns(),
    //   the watch), and nothing of it stays on the clock once it has ended: what it was handed goes,
    //   its secrets first, whatever the outcome (`left`: what could not be removed, by name). For
    //   what a module of another capability needs done once, with a tool the person's machine does
    //   not have (a database put back from a copy). The image is designated by its digest; the
    //   secrets travel the way a job's do (rule 2), and the pass reads those and no other, not even
    //   the clock's own (rule 3). The pass is followed to its end (rule 11): `ok` says how it ended
    //   (null when it had not by the time it was allowed), `reason` why it did not end well, in
    //   plain words (the verdict it printed first, or what the provider says). A clock that runs no
    //   image answers unsupported (6), with its procedure.
    "runImage",

    // retire({dryRun?: boolean}): {retired: boolean, absent?: true, dryRun?: true, removes: {jobs:
    //   string[], secrets: string[], watchKey: boolean, project: string}, valuesErased?, valuesLeft?,
    //   namesKeptUntil?, left?: string[]}
    //   The WHOLE clock leaves the account (added on 29/11/2026): the
    //   account's own jobs, every secret, the watch's key, then its place at the provider. Only for
    //   a FORMER clock (the facade passes it with --former alone): refused (1, reason "in-use",
    //   `projects`) while a project still has a job there. `dryRun`: what would go, nothing
    //   removed. `left`: what could not go, by name; the place stays then. A clock that cannot
    //   answers unsupported (6).
    "retire",

    // logs(opts?: {job?: {project, task}, since?: string}): {lines: string[]}|{procedure: string}
    //   Where to read what the jobs printed. A clock whose provider keeps nothing of it gives what
    //   it does keep (lines: how the runs ended, for instance), and `why`: what cannot be read from
    //   here, and why, in plain words. Never a bare pointer when something can be said.
    "logs",

    // slots(): {used: number|null, max: number|null, left: number|null, what: string,
    //   holders?: {name: string, triggers: number}[]}
    //   What the account has left for more jobs: triggers, or the one run's budget. `left: null`
    //   when it could not be read: never "none left", never "all free" (rule 4). `holders`: who
    //   holds what is used, for the person to free one.
    "slots",

    // pause(job) / resume(job): {enabled: boolean}
    //   Kept on the clock, not run. Read back like a registration (rule 7).
    "pause",
    "resume",

    // removeSecret(name: string): {removed: boolean}
    //   A project's secret leaves the clock with the project (rule 6). `removed: false` when the
    //   clock did not hold it, after a read that succeeded (rule 4).
    //   A provider that keeps a deleted secret for a while says it (added on 29/11/2026, a beta
    //   tester's report): `valueErased` (its values are gone for good) and `nameKeptUntil` (the
    //   date, YYYY-MM-DD, until which its name stays at the provider, restorable). Both optional.
    "removeSecret",

    // refreshSecrets(): {put: string[], missing: string[]}
    //   The keys the clock's jobs declare (a module's, the account's watch's, the alert
    //   channel's), put AGAIN from where this harness keeps them: a key renewed in the vault
    //   reaches the clock (defect 2). A project's route secret is its own: putSecret. A key a
    //   module issues is not in the vault: renewKeys.
    "refreshSecrets",

    // renewKeys(job: {project: string, task: string}): {renewed: string[], keysExpireAt: string|null,
    //   retired: number, confirmed: boolean}
    //   The keys the job's module ISSUES for it, made again (rule 3): a new one NEXT TO the one
    //   in service, put on the clock, the job read back reading it (rule 7), and only then the
    //   old ones retired at the provider. Never the other way round: a job is not left without a
    //   key. A job with no issued key is refused (6).
    "renewKeys",

    // local(): {heldHere: boolean, behind: boolean|null, reasons: string[]}
    //   What THIS MACHINE holds of the clock (its working copy, rule 12), compared with this
    //   harness, without the provider and without the key: a line every dependency check can say
    //   for free. `behind: null` when this machine holds nothing of the clock. Never a proof of
    //   what runs (status, rule 4): a copy another machine's update left behind says `behind`
    //   until update looks, finds the clock in step, and refreshes it.
    "local",

    // ownResources(): {kind: string, name: string}[]
    //   What the clock itself is made of at its provider, by kind and name. It is the account's,
    //   never a project's (rule 6): whoever lists a project's resources to delete them leaves
    //   these out, whatever their name looks like. No key, no network.
    "ownResources",

    // migrate(opts?: {dryRun?: boolean}): {migrated: object[], skipped: object[], retire: object[], procedure,
    //   unchanged?: boolean, empty?: object[], nothing?: boolean}
    //   Adopts the clocks an earlier version of the harness left on this provider: their jobs
    //   join this clock, read back like a registration (rule 7). Nothing of theirs is deleted:
    //   the person retires them once this clock is seen running their jobs (the procedure). It
    //   is run again as long as they are there: what this clock already carries keeps its values
    //   (the person may have changed it since), and `unchanged` says nothing joined, only the
    //   retiring remains. `empty`: an old clock still there with nothing to adopt. At blank it
    //   answers on any machine, a clock set up or not: `needsSetup` says this one comes first.
    "migrate",

    // watch(): {files: {path: string, content: string}[], env: string[], alertsOn: string[]}
    //   Rule 1: what a watchdog runs to read this clock from elsewhere. `path`: relative to the
    //   folder where the forge keeps its automations' scripts; the entry is WATCH_SCRIPT. It
    //   reads WATCH_ENV (`env`, by name) and nothing else of the clock, takes no argument, and
    //   never prints the key. It speaks to the run through the forge's ci-context.mjs, pushed
    //   next to it, and names no forge. It computes what lastRuns computes, from the same file
    //   (shipped in `files`), and ends 0 when the clock runs or nothing was due, 1 otherwise,
    //   each reason said in one line. `alertsOn`: what makes it fail, in words, for the person:
    //   alarms(), and on a clock that has no alert channel of its own, a job that failed since
    //   the previous watch (rule 9: the watch is then that channel).
    "watch",

    // watchAccess(opts?: {rotate?: boolean, inspect?: boolean}): WatchAccess
    // removeWatchAccess(opts?: {oldKeysOnly?: boolean}): {removed: string[], kept: string[]}
    //   The key a watchdog reads the clock with, bounded to READING it (rule 3), with the shape
    //   and the guarantees of a site's projectAccess (scripts/host/contract.mjs): found or made;
    //   a key in place that its provider shows once is never read again (`existing`, and no
    //   value in `variables`), unless `rotate` asks for a new one NEXT TO it (the old ones go
    //   once the new one is filed: oldKeysOnly); `inspect` makes nothing. WatchAccess: {scope,
    //   existing, expiresAt, previousKeys, identifiers: {name, value}[], variables: {name, value,
    //   secret}[], takeBack()}, under the names of WATCH_ENV. `identifiers` (the clock's space
    //   and the clock in it) come in EVERY answer, `inspect` included. The answer carries a
    //   secret: it goes to a script that files it in the same process, never to a command line,
    //   and takeBack() deletes what the call made when it cannot be filed. Where the harness
    //   cannot make such a key (its management key may not make keys, and is never asked to), the
    //   person makes it, and it is kept where the module declares (meta.readSecret): the module
    //   then hands it over only once it has checked that it reads the clock AND that it is
    //   refused where the management key is not (`reason: "not-bounded"` otherwise); without it,
    //   7 with the procedure.
    "watchAccess",
    "removeWatchAccess",
  ],
});

// The common verbs of scripts/stack/contract.mjs, as the clock answers them:
//   requirements  what the management plane needs, as every capability says it: {clis, secrets}.
//                 `clis`, the command lines it runs, each with its name, how it is installed, the
//                 command that prints its version and, for one that signs in, the one that says
//                 who is signed in (audit-clis.mjs and /start-hypervibe-code read them); `secrets`, its management
//                 key, with what it must be allowed: `rights`, the lines a person ticks where the
//                 key is made, in the provider's own words, when the provider makes keys from such
//                 lines (read in its console or its API, never guessed), else `need`, in plain
//                 words; with `procedure` (a section of the module's sheet) and `page` where the
//                 provider has one page for it. A key several modules share (one vault item, as an
//                 account's token) is made once with the rights every one of them declares
//                 (scripts/stack/account-keys.mjs). A key that a gesture of its own has made (the
//                 watch's read key, meta.readSecret) is not one of them. Amended on 17/10/2026
//                 (lot 8, step 8e, the author's decision of 16/10/2026: the rights were written by
//                 hand in /start-hypervibe-code)
//   status        {connected, account, state, upToDate, reason}: the credential, the account, the
//                 clock's state (STATES, rule 4), the code it RUNS against this harness (null when
//                 that cannot be read from here), STATUS_REASONS; `procedure` when the person can do
//                 something about it; `alert` and `channel` (where the alerts go: addresses, never a
//                 key, and `lang`, the language they are written in: amended on 23/10/2026) when
//                 the registry can be read from this machine; `alertProcedure`, on a
//                 clock that has no alert channel to set: the section of its sheet that says who
//                 is told of a failure (rule 9). The facade adds what the module is (`model`,
//                 `narrowestAccess`, `runsCode`). A module whose clock has
//                 working copies also says `heldHere` (this machine has one) and `carriesRegistry`
//                 (any machine can make one): only "held-elsewhere" closes the clock to a machine
//   quotas        the clock's own consumption against limits()
//   rules         lines for the CLAUDE.md of a project whose tasks run on this clock
//   subprocessor  the privacy registry entry
// and three the FACADE carries for every module (a module lists them in meta.notApplicable):
//   inventory     the project's jobs, from jobs({project})
//   snapshot      the project's jobs as the clock carries them, for /save-project (no value)
//   remove        unregister every job of the project, reminders included (rule 6), and its secret;
//                 read back like any change (rule 7): `confirmed: false` with `reason` when the
//                 provider does not show the clock without the project yet. With keepBackup, the
//                 backup of its database and the reminder of that database's connection stay
//                 (`kept`): a database another project reads outlives this one
// The facade also takes a project's secret off the clock when its last route is unregistered.
//
// The facade configures a module with configure({credential, keep, credentialOf, options, source,
// projectDir, fetchImpl}): its own credential, read when a verb needs it; `keep`, where it keeps
// what it makes for itself ({read(field), write(field, value)}, null when this harness keeps
// nothing, a collaborator's); `credentialOf(secret)`, another module's credential read the way
// this harness reads it (a database's key, for the backup job its module brings);
// `accessOf(job, opts)`, the keys the job's module ISSUES for it, asked through that module's own
// facade and returned in-process (never printed): opts {inspect} what exists, nothing made;
// {rotate} a new key next to the one in service ({values: {[field]: string}, expiresAt,
// takeBack()}); {retireOld} the older keys removed; {remove} all of them, with their bearer.
// null when the job's module issues nothing, or when this harness has no facade to ask.
//
// A module also carries, in its meta:
//   secret           the management credential: a vault item and field, and environment names
//                    (each harness reads it where it keeps it, scripts/clock/credentials.mjs);
//                    null for a clock that needs no key of its own (the forge's schedule)
//   keeps            {item, label}: the vault item where the clock keeps what it makes for itself,
//                    its administration key (rule 2), or null when it makes nothing
//   readSecret       a key that can only READ at the provider, made by the person where the
//                    harness cannot make one: a vault item and field, like `secret`. The watchdog
//                    reads the clock with it (watchAccess), and a job of the clock that only
//                    reads is given it rather than the management key (rule 3). Absent on a
//                    module that makes its read-only keys itself
//   model            "dispatcher" or "triggers" (MODELS)
//   minIntervalSeconds  the smallest step between two runs of one job
//   timezones        whether a job may name a timezone (else UTC)
//   runsCode         whether the clock runs the modules' job files (else it only calls routes)
//   region           where the jobs run, or null when the provider does not say
//   narrowestAccess  "clock" (a key for the clock alone), "account" (the provider cannot make
//                    narrower), with narrowestAccessProcedure (rule 3)
//   costs            what it costs (scripts/stack/contract.mjs, costProblems)
//   implicit         {catchUp, retries, overlap}: what the provider does by itself (IMPLICIT)
//   unsupported      {verb: procedure} for each optional verb it cannot do
//   notApplicable    the common verbs the facade carries for it

/** The problems of a module's meta beyond assertModule's, empty when it conforms. */
export function metaProblems(meta) {
  const problems = [];
  if (!meta || typeof meta !== "object") return ["the module exports no `meta` object"];
  if (!MODELS.includes(meta.model)) problems.push(`meta.model: one of ${MODELS.join(", ")}`);
  if (!(Number.isInteger(meta.minIntervalSeconds) && meta.minIntervalSeconds > 0)) problems.push("meta.minIntervalSeconds: a number of seconds");
  if (typeof meta.timezones !== "boolean") problems.push("meta.timezones: true or false");
  if (typeof meta.runsCode !== "boolean") problems.push("meta.runsCode: true or false");
  if (meta.region !== null && typeof meta.region !== "string") problems.push("meta.region: where the jobs run, or null");
  if (!["clock", "account"].includes(meta.narrowestAccess)) problems.push('meta.narrowestAccess: "clock" or "account" (rule 3)');
  if (meta.narrowestAccess === "account" && !(typeof meta.narrowestAccessProcedure === "string" && meta.narrowestAccessProcedure)) {
    problems.push("meta.narrowestAccessProcedure: what the person can do, when the provider cannot make a key narrower than the account");
  }
  if (meta.secret !== null && !(meta.secret && typeof meta.secret.item === "string" && typeof meta.secret.label === "string")) {
    problems.push("meta.secret: the management credential (item, field or fields, env, label), or null");
  }
  if (meta.keeps !== undefined && meta.keeps !== null && !(typeof meta.keeps?.item === "string" && typeof meta.keeps?.label === "string")) {
    problems.push("meta.keeps: {item, label}, the vault item where the clock keeps its own key, or null");
  }
  if (meta.readSecret !== undefined && !(meta.readSecret && typeof meta.readSecret.item === "string" && typeof meta.readSecret.field === "string" && typeof meta.readSecret.label === "string")) {
    problems.push("meta.readSecret: the key that can only read (item, field, env, label), when the person makes it");
  }
  const implicit = meta.implicit ?? {};
  for (const key of Object.keys(IMPLICIT)) {
    if (!(typeof implicit[key] === "string" && implicit[key])) problems.push(`meta.implicit.${key}: what the provider does (${IMPLICIT[key]})`);
  }
  return problems;
}
