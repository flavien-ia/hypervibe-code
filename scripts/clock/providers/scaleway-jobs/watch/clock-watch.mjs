#!/usr/bin/env node
// clock-watch.mjs - What a watch runs to read the clock from elsewhere. Scaleway Serverless Jobs'.
//
// Shipped by the clock module (scripts/clock/providers/scaleway-jobs/watch/, the module's watch())
// and pushed into the watch's repository, where the forge keeps an automation's scripts, with the
// two files it imports: clock-pulse.mjs (the module's own reading of the clock's runs: this watch
// says what the module's lastRuns says) and clock-cron.mjs (the harness's schedule reader). It
// speaks to the run through the forge's ci-context.mjs, pushed next to it: it names no forge.
//
// It reads, and nothing else (WATCH_ENV of scripts/clock/contract.mjs):
//   CLOCK_TOKEN        the secret key of a key that can only READ the jobs of the clock's Project
//   CLOCK_SPACE        that Project's identifier
//   CLOCK_ID           the region the clock lives in
//   CLOCK_WATCH_SINCE  when the previous watch started (empty: one interval back)
//   CLOCK_WATCH_EVERY  the seconds between two watches
// It takes no argument, changes nothing at the provider, and never prints the key.
//
// It ends 1, each reason said on a line of its own, when the clock could not be read, when a job
// awake is late (its last run, or its first, is overdue), when a job awake has lost its trigger,
// and when a job failed since the previous watch: the clock mails its own failures once it has an
// alert channel (its sheet, #alerts), and the forge's notice of this run's failure says it again,
// the only alert of a clock that has none. It ends 0 when the clock runs, or when nothing was due.
//
// Recettes only: HYPERVIBE_CLOCK_API (a fake API, on the loopback only, so that the key can never
// be sent anywhere else).

import * as ci from "./ci-context.mjs";
import { scheduleGaps } from "./clock-cron.mjs";
import { BAD_STATES, observe, verdict } from "./clock-pulse.mjs";

const API = (() => {
  const override = process.env.HYPERVIBE_CLOCK_API;
  return override && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(override) ? override : "https://api.scaleway.com";
})();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REGION = /^[a-z]{2}-[a-z]{3}$/;
/** How far back a watch looks without the previous one's time: its interval, and what the forge
 *  allows itself before it starts a scheduled run. */
const FORGE_LATE_SECONDS = 3600;
const DEFAULT_EVERY_SECONDS = 10800;
/** The most a watch reads of the runs that failed, per state: beyond, it says there were more. */
const FAILED_PAGES = 5;

/** A refusal said to the person reading the run, as it is: never a stack. */
class WatchError extends Error {}

function clock() {
  const token = process.env.CLOCK_TOKEN?.trim();
  const space = process.env.CLOCK_SPACE?.trim();
  const id = process.env.CLOCK_ID?.trim();
  if (!token) throw new WatchError("The watch's repository has no CLOCK_TOKEN: the harness sets it (its clock facade: watch-setup). The clock was not read.");
  if (!UUID.test(space ?? "") || !REGION.test(id ?? "")) throw new WatchError("This watch does not say which clock it watches (CLOCK_SPACE, CLOCK_ID): the harness writes them in the automation (watch-setup). The clock was not read.");
  ci.mask(token);
  return { token, project: space, region: id };
}

const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

/** One read. A busy or unreachable API is tried again; a refusal is said as what it is. */
async function get(c, path, query = {}) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
  const url = `${API}/serverless-jobs/v1alpha2/regions/${c.region}${path}${params.size ? `?${params}` : ""}`;
  let last = null;
  for (const delay of [0, 2000, 5000]) {
    await sleep(process.env.HYPERVIBE_CLOCK_API ? 0 : delay);
    let res;
    try {
      res = await fetch(url, { headers: { "X-Auth-Token": c.token }, signal: AbortSignal.timeout(30000) });
    } catch (e) {
      last = new WatchError(`Scaleway could not be reached (${String(e?.cause?.code ?? e?.message ?? e)})`);
      continue;
    }
    const text = await res.text().catch(() => "");
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (res.ok) return data ?? {};
    if (res.status === 401 || res.status === 403) {
      throw new WatchError(`Scaleway refused the watch's key (GET ${path}): it may have expired, or been revoked. The harness makes a new one (its clock facade: watch-setup --rotate-key)`);
    }
    last = new WatchError(`Scaleway answered ${res.status}${data?.message ? ` (${String(data.message).slice(0, 200)})` : ""} (GET ${path})`);
    if (![429, 502, 503, 504].includes(res.status)) throw last;
  }
  throw last;
}

/** One page of a list. An answer without the list's own field could not be read: an API that
 *  renamed it must never make a clock look empty. */
async function page(c, path, key, query, n, size = 100) {
  const r = await get(c, path, { ...query, page: n, page_size: size });
  if (!Array.isArray(r?.[key])) throw new WatchError(`Scaleway's answer carries no \`${key}\` (GET ${path}): its API may have changed, and nothing can be said of what it holds`);
  return { items: r[key], total: Number(r.total_count ?? NaN) };
}

async function all(c, path, key, query = {}) {
  const out = [];
  for (let n = 1; n < 200; n += 1) {
    const p = await page(c, path, key, query, n);
    out.push(...p.items);
    if (!p.items.length || out.length >= (Number.isFinite(p.total) ? p.total : out.length)) break;
  }
  return out;
}

/** The clock, as clock-pulse.mjs reads it: the same five reads as the module makes. */
function portOf(c) {
  const newest = { order_by: "created_at_desc" };
  return {
    definitions: () => all(c, "/job-definitions", "job_definitions", { project_id: c.project }),
    latestRuns: async () => (await page(c, "/job-runs", "job_runs", { project_id: c.project, ...newest }, 1)).items,
    lastRunOf: async (definitionId) => (await page(c, "/job-runs", "job_runs", { job_definition_id: definitionId, ...newest }, 1, 1)).items[0] ?? null,
    triggersOf: (definitionId) => all(c, "/triggers", "triggers", { job_definition_id: definitionId }),
    async failedSince(since) {
      const runs = [];
      let more = false;
      for (const state of BAD_STATES) {
        for (let n = 1; ; n += 1) {
          const p = await page(c, "/job-runs", "job_runs", { project_id: c.project, state, ...newest }, n);
          const fresh = p.items.filter((r) => Date.parse(r.started_at ?? r.created_at) >= since);
          runs.push(...fresh);
          // Newest first: the first run from before the window ends the reading.
          if (fresh.length < p.items.length || !p.items.length) break;
          if (n >= FAILED_PAGES) {
            // Every run read so far is in the window, and the provider holds more of them.
            if (!(Number.isFinite(p.total) && n * 100 >= p.total)) more = true;
            break;
          }
        }
      }
      runs.sort((a, b) => Date.parse(b.started_at ?? b.created_at) - Date.parse(a.started_at ?? a.created_at));
      return { runs, more };
    },
  };
}

/** Since when a watch looks for the runs that failed: the start of the watch before it, as the
 *  forge's automation read it; without it, one interval back. */
function windowStart(now) {
  const said = Date.parse(String(process.env.CLOCK_WATCH_SINCE ?? "").trim());
  if (Number.isFinite(said) && said < now) return said;
  const every = Number(process.env.CLOCK_WATCH_EVERY);
  return now - ((Number.isInteger(every) && every > 0 ? every : DEFAULT_EVERY_SECONDS) + FORGE_LATE_SECONDS) * 1000;
}

async function main() {
  const now = Date.now();
  let seen;
  try {
    seen = await observe(portOf(clock()), { scheduleGaps, now, failuresSince: windowStart(now) });
  } catch (e) {
    if (!(e instanceof WatchError)) throw e;
    seen = { reading: { state: "unknown", reason: e.message }, broken: [], failed: [], more: false };
  }
  const said = verdict(seen);
  for (const l of said.lines) (l.level === "error" ? ci.error : (text) => ci.notice("Clock watch", text))(l.text);
  ci.summary(["### Clock watch", "", ...said.lines.map((l) => `- ${l.level === "error" ? "**Alert**: " : ""}${l.text}`)]);
  return said.alert ? 1 : 0;
}

try {
  process.exitCode = await main();
} catch (e) {
  // Anything unexpected is an alert too: a watch that cannot say is never taken for "all is well".
  ci.error(`The watch itself failed before it could finish (${String(e?.message ?? e)}).`);
  process.exitCode = 1;
}
