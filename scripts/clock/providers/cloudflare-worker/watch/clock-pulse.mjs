// clock-pulse.mjs - What the clock's runs say, worked out from what the provider shows of them.
// Cloudflare Workers'.
//
// The ONE place where "does the clock run?" is decided: the module's lastRuns reads through it
// (index.mjs, api.mjs), and so does the watch that reads the clock from elsewhere
// (clock-watch.mjs), which ships this very file (the module's watch()). A watch is lastRuns
// played from another provider (rule 1 of scripts/clock/contract.mjs): it cannot say something
// else than the module does.
//
// No import, no network, no clock: what the provider answered and the present come as arguments.

export const SOURCE = "cloudflare-analytics";
/** The clock is woken every minute; half an hour without a run is a failure. */
export const EVERY_SECONDS = 60;
export const ALERT_AFTER_SECONDS = 1800;
/** Distinct minutes of invocations, within ALERT_AFTER_SECONDS, that keep the clock read as running when the scheduled runs are empty. */
export const MIN_INVOCATION_MINUTES = 10;
/** How far back a reading looks when it is not told. */
export const WINDOW_SECONDS = 7200;

/** The worker's scheduled runs as the provider recorded them, newest first (its analytics), and,
 *  in the same question, every invocation of the worker over the same span. The scheduled dataset
 *  has been seen EMPTY for days on an account whose clock ran every minute (16/11/2026: 1 413
 *  invocations in 24 hours in workersInvocationsAdaptive, none in workersInvocationsScheduled):
 *  the invocations are what keeps an empty dataset from being read as a clock that stopped. */
export const QUERY = `query ($accountTag: String!, $scriptName: String!, $since: String!) {
  viewer { accounts(filter: {accountTag: $accountTag}) {
    workersInvocationsScheduled(limit: 50, filter: {scriptName: $scriptName, datetime_geq: $since}, orderBy: [datetime_DESC]) {
      datetime cron status
    }
    workersInvocationsAdaptive(limit: 50, filter: {scriptName: $scriptName, datetime_geq: $since}, orderBy: [datetime_DESC]) {
      sum { requests errors }
      dimensions { datetime status }
    }
  } }
}`;

/** The runs an answer carries: [{at, ok, cron}], `ok` null when the provider does not say how the
 *  run ended. null when the answer does not carry them at all: it could not be read, which is
 *  never "no run". */
export function runsOf(account) {
  const rows = account?.workersInvocationsScheduled;
  if (!Array.isArray(rows)) return null;
  return rows.map((x) => ({ at: x.datetime, ok: x.status == null ? null : x.status === "success", cron: x.cron ?? null }));
}

/** Every invocation of the worker the answer carries, scheduled or not: [{at, ok, count}], newest
 *  first. null when the answer does not carry them (an older question, a changed dataset): the
 *  reading then rests on the scheduled runs alone, as it did before. */
export function invocationsOf(account) {
  const rows = account?.workersInvocationsAdaptive;
  if (!Array.isArray(rows)) return null;
  return rows
    .filter((x) => typeof x?.dimensions?.datetime === "string")
    .map((x) => ({ at: x.dimensions.datetime, ok: x.dimensions.status == null ? null : x.dimensions.status === "success", count: x.sum?.requests ?? null }))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/**
 * The answer of lastRuns (contract.mjs), from what was read. The scheduled runs speak first; when
 * they show none in the last half hour, the worker's invocations are read before anything is said:
 * a clock Cloudflare saw invoked in that half hour is never "silent", even when the scheduled
 * dataset stays empty. `basis` says which of the two the answer rests on.
 * @param {{state: "read"|"unknown", runs?: {at: string, ok: boolean|null}[], invocations?: {at: string, ok: boolean|null, count: number|null}[]|null, error?: string}} seen
 * @param {number} now
 */
export function reading(seen, now) {
  const head = { everySeconds: EVERY_SECONDS, alertAfterSeconds: ALERT_AFTER_SECONDS, source: SOURCE };
  if (seen?.state !== "read") return { runs: [], ...head, state: "unknown", reason: seen?.error };
  const recent = (list) => {
    const newest = list?.[0]?.at ? Date.parse(list[0].at) : null;
    return Boolean(newest && now - newest <= ALERT_AFTER_SECONDS * 1000);
  };
  if (recent(seen.runs)) return { runs: seen.runs, ...head, state: "running", basis: "scheduled" };
  const inv = Array.isArray(seen.invocations) ? seen.invocations : [];
  // A clock that ticks every minute shows about thirty distinct minutes in the half hour; a few
  // calls to its control plane (which this dataset counts too) show one to three. So invocations
  // keep the clock "running" only when they span MIN_INVOCATION_MINUTES distinct minutes of the
  // window: a look at /status can never hide a clock that stopped (decision of the author, 18/11/2026).
  const minutes = new Set(inv.filter((x) => now - Date.parse(x.at) <= ALERT_AFTER_SECONDS * 1000).map((x) => Math.floor(Date.parse(x.at) / 60_000)));
  if (recent(inv) && minutes.size >= MIN_INVOCATION_MINUTES) {
    return {
      runs: inv.map((x) => ({ at: x.at, ok: x.ok, cron: null, ...(x.count != null ? { count: x.count } : {}) })),
      ...head,
      state: "running",
      basis: "invocations",
      note: "Cloudflare's record of scheduled runs shows none in the last half hour, but it saw the worker invoked: the clock is read from its invocations, which a call to its control plane counts too.",
    };
  }
  return { runs: seen.runs, ...head, state: "silent", basis: "scheduled", ...(inv.length ? { lastInvocationAt: inv[0].at } : {}) };
}

/**
 * What a watch says of a reading: one line per reason, and whether it alerts. This clock sends
 * its own alerts when a job fails: the watch says what the clock cannot say of itself, that it no
 * longer runs, or that it runs and every run fails.
 * @returns {{alert: boolean, lines: {level: "error"|"notice", text: string}[]}}
 */
export function verdict(r, now) {
  const error = (text) => ({ alert: true, lines: [{ level: "error", text }] });
  if (r.state === "unknown") return error(`The clock could not be read at its provider (${r.reason ?? "no reason given"}): nothing can be said of it.`);
  if (r.state !== "running") {
    if (r.runs[0]?.at) return error(`The clock is silent: its last run started at ${r.runs[0].at}, and it runs every minute.`);
    if (r.lastInvocationAt) return error(`The clock is silent: the provider shows no scheduled run of it in the last two hours, and its last invocation of any kind was at ${r.lastInvocationAt}; it runs every minute.`);
    return error("The clock is silent: the provider shows no run of it in the last two hours, and it runs every minute.");
  }
  const recent = r.runs.filter((x) => now - Date.parse(x.at) <= ALERT_AFTER_SECONDS * 1000);
  const bad = recent.filter((x) => x.ok === false);
  if (recent.length && bad.length === recent.length) {
    return error(`The clock runs and none of its ${recent.length} runs of the last half hour ended well: it can no longer send its own alerts.`);
  }
  const some = bad.length ? ` ${bad.length} of its ${recent.length} runs of the last half hour did not end well: the clock's own alerts tell of what failed.` : "";
  const basis = r.basis === "invocations" ? " (read from its invocations: Cloudflare's record of scheduled runs is empty)" : "";
  return { alert: false, lines: [{ level: "notice", text: `The clock runs: its last run started at ${r.runs[0].at}${basis}.${some}` }] };
}
