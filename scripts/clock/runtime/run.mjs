// run.mjs - ONE job, once, under Node: what a clock that wakes a job per run executes.
//
// The dispatcher of worker.js ticks every minute and reads a registry. A clock "with triggers"
// (scripts/clock/contract.mjs, MODELS) starts a run for ONE job at its time: this file is what
// that run does. It reads the job in its environment, hands it to the very runners the
// dispatcher uses, and says how it went the way such a clock reads a run:
//   - its exit code, which is what DECIDES: 0, the job went well; EXIT_MAILED, it failed and
//     mailed its failure to the clock's alert channel itself; anything else, it failed and nobody
//     was told (a crash included). The provider gives a run's exit code back as it is;
//   - one SHORT line, its verdict, written FIRST: the provider gives back the first two hundred
//     characters of what a run printed, both outputs mixed, and cuts the rest (seen for real on
//     02/10/2026: a verdict written last was cut off by the journal before it). The job's journal
//     is therefore kept back while it runs (its two outputs, whoever writes on them), and written
//     after the verdict (journal(), below). The verdict says the cause to a person; it decides
//     nothing;
//   - an exit code that is SET, never forced: the process ends by itself once nothing is left to
//     do. Leaving right after a network call crashes Node on Windows, and anywhere it can cut a
//     line of the journal short.
//
// What it reads in its environment, and nothing else of the clock:
//   HV_REGISTRY  the registry of this run, {jobs: [the job]}: JSON, in base64 (jobs.js reads it)
//   HV_ALERT     the clock's alert channel, as JSON: {recipient, senderEmail, senderName?,
//                emailProvider?, lang?}. Apart from the registry: an address is handed over the way a
//                key is, never written where whoever reads the clock's jobs reads it
//   HV_JOB       the name of the job to run in it
//   (and the secrets the job declares, under their names: rule 3 of the clock's contract)
//
// A call that gets no answer is cut by Node itself after five minutes, and so is an answer whose
// body stops coming (measured on 02/10/2026 against a local server that says nothing: 304 s
// each, Node 24). The job then fails as it does for any site that does not answer: mailed, and
// the run ends in error. A route that works longer than that answers at once and works on.
//
// No side effect at import: node-delivery.mjs ships a short entry that keeps the journal, calls
// main() and writes the verdict, so that a recette can import this file and play it.

import registry from "./jobs.js";
import { cronMatches, inZone, runJob } from "./worker.js";

/** How far back the minute a run was scheduled for is looked for: a provider may start a run
 *  some minutes after its time (an image to fetch, a busy platform). */
export const LATE_MINUTES = 15;

/**
 * The minute this run was scheduled for: the latest one, up to LATE_MINUTES back, that the job's
 * schedule names in its timezone. The alert windows reason on that minute, which must not count
 * as an earlier run of itself (worker.js: isFirstRunOfWindow). A run started by hand matches
 * none: the present minute.
 */
export function scheduledMinute(job, now = new Date()) {
  const minute = Math.floor(now.getTime() / 60_000) * 60_000;
  for (let i = 0; i <= LATE_MINUTES; i += 1) {
    const at = new Date(minute - i * 60_000);
    try {
      if (cronMatches(job.cron, inZone(at, job.timezone))) return at;
    } catch {
      break; // a schedule or a timezone that cannot be read: the present minute
    }
  }
  return new Date(minute);
}

/** The exit code of a run whose job failed AND mailed its failure to the clock's alert channel
 *  (the runner's `told`). Whatever watches the clock reads it, and says only the failures nobody
 *  was told of. Outside the codes Node ends with by itself (1 to 13): a crash is never taken for
 *  a failure someone was told of. */
export const EXIT_MAILED = 40;

/** The exit code that says how a run went. */
export const exitCodeOf = (outcome) => (outcome?.ok === true ? 0 : outcome?.told === true ? EXIT_MAILED : 1);

/** How long a run's journal is kept back, waiting for its verdict: longer than the longest single
 *  call (Node cuts one after about five minutes, above), so that a job that makes one call says
 *  its verdict first even when what it called never answered. */
export const HOLD_SECONDS = 330;
/** How much of a journal is kept back, in characters. */
export const HOLD_CHARS = 200_000;

/**
 * Keeps back what the run writes, so that its verdict is written FIRST (what the provider gives
 * back of a run is the beginning of what it printed, both outputs mixed). It is the two outputs
 * themselves that are kept, not the console: whatever writes during the run is kept, by whatever
 * way (the console, a console method someone kept a reference to, a direct write, a warning of
 * Node). The verdict and what was kept then leave in ONE write, on the error output: nothing can
 * come between them, nor before them.
 *
 * A run is never kept silent for long: past HOLD_SECONDS, or past HOLD_CHARS, what was kept is
 * written and the rest goes out as it comes, so that a run that hangs, or that its clock stops,
 * still leaves its journal; its verdict then comes last, and its exit code still says how it went.
 * A run that ends before its verdict (a job that leaves by itself, a crash outside the job)
 * writes what it kept on its way out. In each of those cases the first line is still the run's
 * own, never a line of the journal: a line that looks like a verdict, at the start of what a run
 * printed, is always the run's word (a journal repeats what a site or a provider answered).
 *
 * @param {string} name  the job's name, for the line written first when no verdict came
 * @param {{holdMs?: number, holdChars?: number, outputs?: {write: Function}[], to?: {write: Function}}} [o]
 *   recettes only: other outputs to keep back, and where the journal is written
 * @returns {{release: (verdict: string) => void}}
 */
export function journal(name, { holdMs = HOLD_SECONDS * 1000, holdChars = HOLD_CHARS, outputs = [process.stdout, process.stderr], to = process.stderr } = {}) {
  const label = String(name ?? "").slice(0, 60);
  // An output's own `write`, when it has one: most inherit it, and get it back by losing ours.
  const own = outputs.map((o) => (Object.hasOwn(o, "write") ? o.write : null));
  const kept = [];
  let size = 0;
  let holding = true;
  let timer = null;
  const early = () => flush(`hv ${label} ended before saying how it went: what it printed follows`);
  /** The first line, then what was kept. False when it was written already. */
  function flush(first) {
    if (!holding) return false;
    holding = false;
    clearTimeout(timer);
    process.off("exit", early);
    outputs.forEach((o, i) => {
      if (own[i]) o.write = own[i];
      else delete o.write;
    });
    to.write(`${first}\n${kept.splice(0).join("")}`);
    return true;
  }
  /** What an output's `write` is while the journal is kept back: (chunk, encoding?, callback?). */
  function keep(chunk, encoding, callback) {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    kept.push(text);
    size += text.length;
    // Whoever waits for its write to be done is told so, the way a stream tells it.
    const done = typeof encoding === "function" ? encoding : callback;
    if (typeof done === "function") queueMicrotask(() => done(null));
    if (size > holdChars) flush(`hv ${label} printed more than a run keeps back: its journal follows, its verdict comes last`);
    return true;
  }
  for (const o of outputs) o.write = keep;
  timer = setTimeout(() => flush(`hv ${label} still running after ${Math.round(holdMs / 1000)} s: its journal follows, its verdict comes last`), holdMs);
  timer.unref?.();
  process.once("exit", early);
  return {
    /** The verdict first, then the journal; or, when the journal went out already, the verdict last. */
    release(line) {
      if (!flush(line)) to.write(`${line}\n`);
    },
  };
}

/** The run's verdict: one line, short enough to come back whole. It carries what the runner
 *  said in a few plain words, never what a site or a provider answered. "failed and mailed":
 *  this run mailed its failure to the clock's alert channel (the runner's `told`). */
export function verdict(name, outcome) {
  const failed = outcome?.told === true ? "failed and mailed" : "failed";
  const said = outcome?.ok === true ? "ok" : `${failed}: ${String(outcome?.cause ?? "no cause given").replace(/\s+/g, " ")}`;
  return `hv ${String(name).slice(0, 60)} ${said}`.slice(0, 200);
}

/** Runs the job this run was given. Never throws: a job that crashes is a run that failed.
 *  `seam`: recettes only (another registry, another runner). */
export async function main(env = process.env, now = new Date(), seam = {}) {
  const name = String(env.HV_JOB ?? "");
  const from = seam.registry ?? registry;
  if (from?.unreadable) return { name, outcome: { ok: false, cause: "what this run was given could not be read" } };
  const jobs = Array.isArray(from?.jobs) ? from.jobs : [];
  const job = jobs.find((j) => j?.name === name) ?? null;
  if (!job) return { name, outcome: { ok: false, cause: "this run was given no job of that name" } };
  try {
    const outcome = await (seam.runJob ?? runJob)(job, env, scheduledMinute(job, now));
    if (outcome && typeof outcome.ok === "boolean") return { name, outcome };
    return { name, outcome: { ok: false, cause: "the job did not say how it went" } };
  } catch (e) {
    console.error(`[${name}] crashed: ${e?.message || e}`);
    return { name, outcome: { ok: false, cause: "the job crashed" } };
  }
}
