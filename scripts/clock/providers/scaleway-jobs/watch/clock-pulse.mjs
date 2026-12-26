// clock-pulse.mjs - What the clock's runs say, worked out from what the provider shows of them.
// Scaleway Serverless Jobs'.
//
// The ONE place where "does the clock run?" is decided: the module's lastRuns reads through it
// (index.mjs), and so does the watch that reads the clock from elsewhere (clock-watch.mjs), which
// ships this very file (the module's watch()). A watch is lastRuns played from another provider
// (rule 1 of scripts/clock/contract.mjs): it cannot say something else than the module does.
//
// No import, no network, no clock: the reads come through a `port` (five functions, the same
// whoever asks), the schedule reader and the present come as arguments.

export const SOURCE = "scaleway-jobs";
/** What the provider allows itself before it starts a scheduled run (its written commitment: a
 *  scheduled run starts within ten minutes). */
export const LATE_SECONDS = 600;
/** A schedule kept in a timezone moves by an hour twice a year. */
const ZONE_SECONDS = 3600;

/** How a run ended: null while it has not. "canceled" is not in the published list of states, and
 *  two of the provider's pages still name it: an ended run, and not a success. Any other word is a
 *  run still going, as far as this file knows. */
const ENDED_BADLY = new Set(["failed", "interrupted", "canceled", "cancelled"]);
export const outcome = (state) => (state === "succeeded" ? true : ENDED_BADLY.has(state) ? false : null);
/** The states the provider is asked for, to list the runs that ended badly: its published ones. */
export const BAD_STATES = Object.freeze(["failed", "interrupted"]);

const envOf = (d) => d?.environment_variables ?? {};
/** A definition this harness wrote: it says which job it is. Anything else in the Project is
 *  someone's own, and is never read as a job. */
export const isJob = (d) => typeof envOf(d).HV_PROJECT === "string" && typeof envOf(d).HV_TASK === "string";
/** A job's name for the person: its project and its task, as its definition says them. The
 *  account's own job (its watch) has no project. */
export const nameOf = (d) => `${envOf(d).HV_PROJECT || "(account)"}/${envOf(d).HV_TASK}`;
const awake = (d) => envOf(d).HV_ENABLED !== "false";
const when = (run) => run?.started_at ?? run?.created_at ?? null;

/** The first line a run of the clock's code prints when its job failed: its verdict
 *  (scripts/clock/runtime/run.mjs), which says the cause. The provider gives back the BEGINNING of
 *  what a run printed, two hundred characters of it, after a notice of its own when it cut the
 *  rest (seen for real on 02/10/2026): the verdict is read there, and nowhere else. A line that
 *  looks like one further down is the journal's, which repeats what a site or a provider said. */
const VERDICT = /^(?:\[TRUNCATED MESSAGE[^\]\n]{0,80}\]:? ?)?hv \S{1,60} failed(?: and mailed)?: ([^\n]{1,200})(?:\n|$)/;
/** The exit code of a run whose job mailed its failure to the clock's alert channel itself
 *  (scripts/clock/runtime/run.mjs, EXIT_MAILED: this file imports nothing, the recettes hold the
 *  two together). What a run printed may be cut; its exit code comes back as it is. */
export const EXIT_MAILED = 40;
/** Words that can be repeated to a person, a journal or a model: letters, digits and plain
 *  punctuation, one line, short. What a run printed is the run's, and through it a site's or a
 *  provider's: never repeated as it came. */
const plain = (text) => String(text ?? "").replace(/[^A-Za-z0-9 ,.:;()'/_+-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);

/** A run the provider ended without ever starting it (seen for real on 02/10/2026: "interrupted",
 *  the reason "technical_error", no start, no exit code): nothing of the job ran. */
export const neverStarted = (run) => outcome(run?.state) === false && !run?.started_at;

/** What a run that ended badly said in its first line: its cause, in the job's own few words,
 *  or null when it left no verdict there (it stopped before saying, or it lasted long enough for
 *  its journal to be written before its verdict). */
function causeOf(run) {
  const m = VERDICT.exec(String(run?.error_message ?? ""));
  return m ? plain(m[1]) : null;
}

/** A failure the clock told its alert channel of by itself: a watch has nothing to add. Read in
 *  the run's exit code, never in what it printed. */
export const mailed = (run) => outcome(run?.state) === false && !neverStarted(run) && Number(run?.exit_code) === EXIT_MAILED;

/** Why a run did not end well: the provider could not start it; else the job's own verdict, in
 *  its few plain words; else what the provider says of it, and where the rest is read. */
export function failure(run) {
  const by = run?.reason && run.reason !== "unknown_reason" ? ` (${plain(run.reason)})` : "";
  if (neverStarted(run)) return `the provider could not start this run${by}: nothing of the job ran`;
  const told = mailed(run) ? " (it mailed this failure to the clock's alert channel)" : "";
  const cause = causeOf(run);
  if (cause) return `the job said: ${cause}${told}`;
  return `the run ended ${plain(run?.state) || "badly"}${by} without saying why: what it printed is read at the provider${told}`;
}

/** The jobs awake whose schedule can be read, the most frequent first: [{d, every, late}]. */
function paced(definitions, scheduleGaps) {
  const out = [];
  for (const d of definitions) {
    if (!awake(d)) continue;
    const gaps = scheduleGaps(envOf(d).HV_SCHEDULE ?? "");
    if (gaps.max === null) continue;
    out.push({ d, every: gaps.max, late: LATE_SECONDS + ((envOf(d).HV_TIMEZONE ?? "UTC") === "UTC" ? 0 : ZONE_SECONDS) });
  }
  return out.sort((a, b) => a.every - b.every);
}

/** The latest runs, as lastRuns shows them: the clock's own jobs', twenty at most. */
function shown(runs, definitions, since) {
  const byId = new Map(definitions.map((d) => [d.id, d]));
  return runs
    .filter((r) => byId.has(r.job_definition_id) && (since === null || Date.parse(when(r)) >= since))
    .slice(0, 20)
    .map((r) => ({ at: when(r), ok: outcome(r.state), job: nameOf(byId.get(r.job_definition_id)), state: r.state }));
}

const said = (e) => e?.message || String(e);

/**
 * Reads the clock through `port` and says what its runs say.
 *
 * @param {{definitions: () => Promise<object[]>, latestRuns: () => Promise<object[]>,
 *          lastRunOf: (definitionId: string) => Promise<object|null>,
 *          triggersOf: (definitionId: string) => Promise<object[]>,
 *          failedSince?: (since: number) => Promise<{runs: object[], more: boolean}>}} port
 *   definitions   the job definitions of the clock's Project
 *   latestRuns    the Project's latest runs, newest first
 *   lastRunOf     ONE job's own last run (among the latest runs of a busy clock it may not show)
 *   triggersOf    one job's triggers
 *   failedSince   the runs that ended badly since a moment, newest first (a watch only)
 * @param {{scheduleGaps: Function, now: number, since?: number|null, failuresSince?: number|null}} o
 *   since: only the runs since then are shown; failuresSince: asks `port.failedSince`
 * @returns {Promise<{reading: object, broken: {job: string, why: string}[],
 *                    failed: {job: string, at: string|null, why: string}[],
 *                    mailed: {job: string, at: string|null, why: string}[], more: boolean, error?: unknown}>}
 *   `reading`: the answer of lastRuns (contract.mjs). A read that failed is "unknown", with what
 *   was known before it; `error` carries what failed, for a caller that tells a refusal apart.
 *   `broken`: the jobs awake that the provider shows without their one trigger. `failed`: the
 *   clock's own runs that ended badly since `failuresSince` and that nobody was told of (a run
 *   the provider could not start, a job that stopped before its verdict, a failure the clock
 *   could not mail or kept quiet); `mailed`: those the clock mailed to its alert channel itself;
 *   `more`: there were more than read.
 */
export async function observe(port, { scheduleGaps, now, since = null, failuresSince = null }) {
  const none = { runs: [], everySeconds: null, alertAfterSeconds: null, source: SOURCE };
  const nothing = { broken: [], failed: [], mailed: [], more: false };
  let definitions;
  let runs;
  try {
    definitions = (await port.definitions()).filter(isJob);
    runs = shown(await port.latestRuns(), definitions, since);
  } catch (e) {
    return { reading: { ...none, state: "unknown", reason: said(e) }, ...nothing, error: e };
  }
  const jobs = paced(definitions, scheduleGaps);
  const pulse = jobs[0] ?? null;
  const head = pulse ? { runs, everySeconds: pulse.every, alertAfterSeconds: pulse.every + pulse.late, source: SOURCE, watched: nameOf(pulse.d) } : { ...none, runs };

  // Each job awake, for itself: its own last run, and its triggers. A trigger fires or is lost by
  // itself: the most frequent job says nothing of the others.
  const own = new Map();
  let failedRuns = { runs: [], more: false };
  try {
    for (const d of definitions) {
      if (!awake(d)) continue;
      own.set(d.id, { last: await port.lastRunOf(d.id), triggers: await port.triggersOf(d.id) });
    }
    if (failuresSince !== null && typeof port.failedSince === "function") failedRuns = await port.failedSince(failuresSince);
  } catch (e) {
    return { reading: { ...head, state: "unknown", reason: said(e) }, ...nothing, error: e };
  }

  const byId = new Map(definitions.map((d) => [d.id, d]));
  const bad = failedRuns.runs.filter((r) => byId.has(r.job_definition_id) && outcome(r.state) === false);
  const told = (r) => ({ job: nameOf(byId.get(r.job_definition_id)), at: when(r), why: failure(r) });
  // The failures nobody was told of are the watch's to say. Those the clock mailed itself (the
  // run's exit code says so) are only counted: one failure, one alert.
  const failed = bad.filter((r) => !mailed(r)).map(told);
  const mailedByClock = bad.filter(mailed).map(told);
  const broken = [];
  for (const d of definitions) {
    if (!awake(d)) continue;
    const n = own.get(d.id).triggers.length;
    if (n === 0) broken.push({ job: nameOf(d), why: "its trigger is missing at the provider: it will not run until it is registered again" });
    else if (n > 1) broken.push({ job: nameOf(d), why: "it has several triggers at the provider: registering it again leaves one" });
  }
  const extra = { broken, failed, mailed: mailedByClock, more: failedRuns.more === true };
  if (!pulse) return { reading: { ...head, state: "idle", reason: "the clock carries no job awake that runs often enough to tell: nothing is due", late: [] }, ...extra };

  // How each job stands: its last run, or, without any, the moment its schedule was last written.
  // A job that has never run is late once its first run is overdue, never "not yet" for ever.
  const standing = (j) => {
    const mine = own.get(j.d.id);
    const last = mine.last ? when(mine.last) : null;
    const trigger = mine.triggers[0] ?? null;
    const written = last ? null : trigger ? trigger.updated_at ?? trigger.created_at : j.d.updated_at ?? j.d.created_at;
    const t = Date.parse(String(last ?? written ?? ""));
    if (!Number.isFinite(t)) return { last, age: null };
    return { last, age: now - t, overdue: now - t > (j.every + j.late) * 1000 };
  };
  const late = [];
  for (const j of jobs) {
    const s = standing(j);
    if (s.overdue) late.push({ job: nameOf(j.d), lastAt: s.last, everySeconds: j.every, ...(s.last ? {} : { never: true }) });
  }
  const mine = standing(pulse);
  if (mine.age === null) return { reading: { ...head, state: "unknown", reason: "the provider shows no run of this job, and does not say when it was written", late }, ...extra };
  if (mine.last) return { reading: { ...head, state: mine.overdue ? "silent" : "running", late }, ...extra };
  if (!mine.overdue) return { reading: { ...head, state: "idle", reason: "this job was written too recently to have run: nothing was due yet", late }, ...extra };
  return { reading: { ...head, state: "silent", reason: "this job has never run, and its first run is overdue", late }, ...extra };
}

const span = (seconds) => (seconds % 86400 === 0 ? `${seconds / 86400} day(s)` : seconds % 3600 === 0 ? `${seconds / 3600} hour(s)` : `${Math.round(seconds / 60)} minute(s)`);

/**
 * What a watch says of what it observed: one line per reason, and whether it alerts.
 * A failure the clock mailed to its alert channel itself is said in a line that does not alert:
 * the person was told of it once already. Every other failure is the watch's to say (rule 9): a
 * run the provider could not start, a job that stopped before its verdict, a failure the clock
 * could not mail (no channel, an email refused) or kept quiet (its alert window).
 * @param {{reading: object, broken: object[], failed: object[], mailed?: object[], more: boolean}} seen  observe()'s answer
 * @returns {{alert: boolean, lines: {level: "error"|"notice", text: string}[]}}
 */
export function verdict({ reading, broken = [], failed = [], mailed: byClock = [], more = false }) {
  const lines = [];
  const error = (text) => lines.push({ level: "error", text });
  if (reading.state === "unknown") {
    error(`The clock could not be read at its provider (${reading.reason ?? "no reason given"}): nothing can be said of it.`);
    return { alert: true, lines };
  }
  for (const l of reading.late ?? []) {
    error(l.never ? `${l.job} has never run, and its first run is overdue (it is due every ${span(l.everySeconds)}).` : `${l.job} is late: its last run started at ${l.lastAt}, and it is due every ${span(l.everySeconds)}.`);
  }
  if (reading.state === "silent" && !(reading.late ?? []).length) error(`The clock is silent: ${reading.watched} should have run by now.`);
  for (const b of broken) error(`${b.job}: ${b.why}.`);
  const perJob = (list) => {
    const byJob = new Map();
    for (const f of list) byJob.set(f.job, [...(byJob.get(f.job) ?? []), f]);
    return [...byJob];
  };
  const times = (list) => (list.length === 1 ? "once" : `${list.length} times`);
  for (const [job, list] of perJob(failed)) error(`${job} failed ${times(list)} since the previous watch, last at ${list[0].at}: ${list[0].why}.`);
  if (more) error("More runs failed than a watch reads: the provider's console shows them all.");
  const alert = lines.length > 0;
  if (!alert) {
    lines.push({
      level: "notice",
      text:
        reading.state === "idle"
          ? `Nothing was due: ${reading.reason ?? "the clock carries no job awake"}.`
          : `The clock runs: ${reading.watched} is its most frequent job (every ${span(reading.everySeconds)}), and no job is late${byClock.length ? "" : " nor failed since the previous watch"}.`,
    });
  }
  for (const [job, list] of perJob(byClock)) {
    lines.push({ level: "notice", text: `${job} failed ${times(list)} since the previous watch, last at ${list[0].at}, and the clock mailed it to its alert channel itself.` });
  }
  return { alert, lines };
}
