#!/usr/bin/env node
// clock-watch.mjs - What a watch runs to read the clock from elsewhere. Cloudflare Workers'.
//
// Shipped by the clock module (scripts/clock/providers/cloudflare-worker/watch/, the module's
// watch()) and pushed into the watch's repository, where the forge keeps an automation's scripts,
// with the file it imports: clock-pulse.mjs (the module's own reading of the clock's runs: this
// watch says what the module's lastRuns says). It speaks to the run through the forge's
// ci-context.mjs, pushed next to it: it names no forge.
//
// It reads, and nothing else (WATCH_ENV of scripts/clock/contract.mjs):
//   CLOCK_TOKEN   a token that can only READ the account's analytics
//   CLOCK_SPACE   the account the clock lives on
//   CLOCK_ID      the clock's worker
// It takes no argument, changes nothing at the provider, and never prints the token.
//
// It ends 1, the reason said on one line, when the clock could not be read, when its last run is
// older than half an hour (the clock is woken every minute), and when it runs and every run of the
// last half hour failed (a clock that crashes at each minute can no longer send its own alerts).
// It ends 0 when the clock runs: a job that fails is told by the clock's own alert channel.
//
// Recettes only: HYPERVIBE_CLOCK_API (a fake API, on the loopback only, so that the token can
// never be sent anywhere else).

import * as ci from "./ci-context.mjs";
import { QUERY, WINDOW_SECONDS, invocationsOf, reading, runsOf, verdict } from "./clock-pulse.mjs";

const API = (() => {
  const override = process.env.HYPERVIBE_CLOCK_API;
  return override && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(override) ? `${override}/client/v4` : "https://api.cloudflare.com/client/v4";
})();
const ACCOUNT = /^[0-9a-f]{32}$/i;
const WORKER = /^[a-z0-9][a-z0-9_-]{0,62}$/i;

/** A refusal said to the person reading the run, as it is: never a stack. */
class WatchError extends Error {}

function clock() {
  const token = process.env.CLOCK_TOKEN?.trim();
  const space = process.env.CLOCK_SPACE?.trim();
  const id = process.env.CLOCK_ID?.trim();
  if (!token) throw new WatchError("The watch's repository has no CLOCK_TOKEN: the harness sets it (its clock facade: watch-setup). The clock was not read.");
  if (!ACCOUNT.test(space ?? "") || !WORKER.test(id ?? "")) throw new WatchError("This watch does not say which clock it watches (CLOCK_SPACE, CLOCK_ID): the harness writes them in the automation (watch-setup). The clock was not read.");
  ci.mask(token);
  return { token, account: space, worker: id };
}

const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

/** The clock's scheduled runs since a moment: {state: "read", runs} or {state: "unknown", error}.
 *  A busy or unreachable provider is asked again; a refusal is said as what it is. */
async function scheduledRuns(c, since) {
  let last = "no answer";
  for (const delay of [0, 2000, 5000]) {
    await sleep(process.env.HYPERVIBE_CLOCK_API ? 0 : delay);
    let res;
    try {
      res = await fetch(`${API}/graphql`, {
        method: "POST",
        headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ query: QUERY, variables: { accountTag: c.account, scriptName: c.worker, since } }),
        signal: AbortSignal.timeout(30000),
      });
    } catch (e) {
      last = `Cloudflare could not be reached (${String(e?.cause?.code ?? e?.message ?? e)})`;
      continue;
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    const said = (data?.errors ?? []).map((e) => e?.message).filter(Boolean).join("; ");
    if (res.status === 401 || res.status === 403 || /not authori[sz]ed|authentication/i.test(said)) {
      return { state: "unknown", error: `Cloudflare refused the watch's token${said ? ` (${said.slice(0, 200)})` : ""}: it may have been revoked or expired, or it may not read the account's analytics. A new one is made by hand and filed by the harness (its clock facade: watch-setup)` };
    }
    if (res.ok && !said) {
      const account = data?.data?.viewer?.accounts?.[0];
      const runs = runsOf(account);
      return runs ? { state: "read", runs, invocations: invocationsOf(account) } : { state: "unknown", error: "Cloudflare's answer carries no scheduled run of the account: its analytics may have changed, and nothing can be said of what ran" };
    }
    last = `Cloudflare answered ${res.status}${said ? ` (${said.slice(0, 200)})` : ""}`;
    if (![429, 500, 502, 503, 504].includes(res.status)) break;
  }
  return { state: "unknown", error: last };
}

async function main() {
  const now = Date.now();
  let seen;
  try {
    const c = clock();
    seen = await scheduledRuns(c, new Date(now - WINDOW_SECONDS * 1000).toISOString());
  } catch (e) {
    if (!(e instanceof WatchError)) throw e;
    seen = { state: "unknown", error: e.message };
  }
  const said = verdict(reading(seen, now), now);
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
