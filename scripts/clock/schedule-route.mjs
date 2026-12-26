#!/usr/bin/env node
// schedule-route.mjs - A project's scheduled task, end to end, on the project's clock.
//
// The commonest gesture of a clock: the site answers /api/cron/<task>, protected by the project's
// CRON_SECRET, and the clock calls it on a schedule. One command does it through the clock facade:
//   - the route's address is read at the project's host, never written by hand nor composed from
//     a name (rule 5 of contract.mjs), and checked to be the project's own site;
//   - everything is tried at blank first: a refusal (a schedule the clock cannot read, an address
//     that is not the site's, no clock set up) leaves the project and the clock untouched;
//   - the route's file is created in the project when it is not there, never overwritten;
//   - the project's secret goes on the clock from the project's .env, by this process (rule 2:
//     never an argument, never printed), BEFORE the job, which would otherwise be called once
//     without it. A clock that reads the project's secret where someone else keeps it (a forge's
//     schedule in an organisation: the repository's secret is its administrator's) is put
//     nothing: the registration then names the secret when it lacks;
//   - the job is registered and read back at the provider (rule 7).
//
//   node schedule-route.mjs --web-dir <where src/app lives> --project <name> --task <name>
//                           --schedule "<five fields, UTC>" [--project-dir <the project's folder>]
//                           [--url <https://.../api/cron/<task>>] [--timezone <IANA name>] [--dry-run]
//   node schedule-route.mjs --web-dir <where src/app lives> --task <name> --route-only [--dry-run]
//
//   --project-dir  where the project's stack manifest lives (default: --web-dir): its clock and
//                  its host are the ones chosen there
//   --url          the route's address, when the site answers on a domain of its own; it is still
//                  checked against the project's site at its host
//   --timezone     the timezone the schedule is written in, on a clock that keeps one (its
//                  module says so; a clock that runs in UTC refuses it, with what to do)
//   --route-only   the route's file alone, from the one template: no clock is asked anything. For
//                  a task whose clock is not this machine's to set (an organisation's precise
//                  clock, registered by its administrator), or whose site is not online yet
//   --dry-run      says what would be done: creates nothing, writes no secret, registers nothing
//
// One JSON object on stdout, the exit codes of scripts/stack/contract.mjs.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { EXIT, ProviderError } from "../stack/contract.mjs";
import { envValue } from "../env-value.mjs";
import { NAME, ROUTE_PREFIX, SCHEDULE, projectSecretName } from "./contract.mjs";
import { openClock, registerJob } from "./clock.mjs";
import { refuseStray } from "../stack/settled.mjs";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATE = join(SCRIPTS, "..", "templates", "cron", "route.ts");
/** The variable of the project's .env that its scheduled routes check. */
const SITE_SECRET = "CRON_SECRET";

/** The production address of the project's site, read at its host by the host's facade, the way
 *  /host address reads it: with the host's key where this machine holds one, through the project's
 *  repository where it holds none (an organisation's collaborator). Opening the host's module here
 *  would ask the latter for a key it never has, and call any site "never put online". */
async function siteAddress(projectDir) {
  let r;
  try {
    const host = await import(pathToFileURL(join(SCRIPTS, "host", "host.mjs")).href);
    r = await host.runCli(["address", "--project-dir", projectDir]);
  } catch (e) {
    r = { code: EXIT.ERROR, out: { error: e?.message || String(e) } };
  }
  if (r.code === 0 && typeof r.out?.url === "string" && r.out.url) return r.out.url;
  throw new ProviderError(
    EXIT.NOT_CONFIGURED,
    `The site's address could not be read at its host (${r.out?.error || "the host gave no address for this site"}): put the site online first, or give the route's address with --url. Nothing was registered.`,
    { reason: "no-address" },
  );
}

/** Whether the route answers online, asked without its secret: a live route refuses (401), a route
 *  that is not deployed yet is not found (404). Beta 3.5.0 (16/11/2026): the task
 *  was registered and called a 404 for days, the route file never committed nor deployed.
 *  @returns {Promise<{live: boolean|null, status: number|null}>} null: the site could not tell */
async function routeProbe(url) {
  try {
    const res = await fetch(url, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(15000) });
    return { live: res.status === 401 ? true : res.status === 404 ? false : null, status: res.status };
  } catch {
    return { live: null, status: null };
  }
}

/** Whether the route's file is in the project's history: true (committed, unchanged), false (new
 *  or changed, not committed), null (no repository here). A file only on this machine is never
 *  online, whatever the clock carries. */
function committed(web, file) {
  const git = (args) => spawnSync("git", ["-C", web, ...args], { encoding: "utf8", windowsHide: true });
  if (git(["rev-parse", "--is-inside-work-tree"]).status !== 0) return null;
  if (git(["ls-files", "--error-unmatch", file]).status !== 0) return false;
  const changed = git(["status", "--porcelain", "--", file]);
  return changed.status === 0 ? changed.stdout.trim() === "" : null;
}

/** What remains to do for the task to work, said in plain lines, when its route is not online. */
function publishSteps(file, isCommitted) {
  return [
    ...(isCommitted === true ? [] : [`Commit the route file (${file}) with the task.`]),
    "Push it to the repository: ask the person first, a push needs their explicit agreement.",
    "Wait for THAT deployment (by its commit), then check the route online: without the secret it must answer 401, never 404.",
  ];
}

/**
 * @param {{webDir: string, projectDir?: string, project: string, task: string, schedule: string, url?: string, timezone?: string, dryRun?: boolean}} what
 * @param {{clock?: object, address?: (projectDir: string) => Promise<string>, checkAddress?: Function}} [inject]
 *        recettes only: the options of openClock (a module, its credential...), the site's address,
 *        the address check
 */
export async function scheduleRoute({ webDir, projectDir = webDir, project, task, schedule, url, timezone, routeOnly = false, dryRun = false }, inject = {}) {
  const refuse = (message) => new ProviderError(EXIT.ERROR, `${message} Nothing was changed.`);
  if (!(typeof webDir === "string" && existsSync(webDir))) throw refuse("--web-dir <where src/app lives>: an existing folder.");
  if (!(typeof task === "string" && NAME.test(task))) throw refuse("--task <the task's name>: a kebab-case name.");
  const web = resolvePath(webDir);
  const home = resolvePath(projectDir);
  if (routeOnly) {
    // The route alone, from the one template: the task's clock is set elsewhere, or later.
    const file = join(web, "src", "app", "api", "cron", task, "route.ts");
    const there = existsSync(file);
    if (dryRun) return { routeOnly: true, dryRun: true, route: { file, wouldCreate: !there } };
    if (!there) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, readFileSync(TEMPLATE, "utf8").replaceAll("{{TASK_NAME}}", task), "utf8");
    }
    return { routeOnly: true, route: { file, created: !there } };
  }
  if (!(typeof project === "string" && NAME.test(project))) throw refuse("--project <the project's name>: a kebab-case name.");
  if (!(typeof schedule === "string" && SCHEDULE.test(schedule))) throw refuse('--schedule "<minute hour day month weekday>": five fields.');

  // Nothing is created for a project that visibly lives on another stack (stack/settled.mjs).
  if (!inject.clock) await refuseStray({ capability: "clock", projectDir: home });
  const value = envValue(web, SITE_SECRET) ?? (home !== web ? envValue(home, SITE_SECRET) : null);
  if (!value) {
    throw new ProviderError(EXIT.NOT_FOUND, `${SITE_SECRET} is not in the project's .env: generate it first, or the route would refuse its own clock. Nothing was changed.`, { reason: "no-site-secret" });
  }
  const origin = url ? null : await (inject.address ?? siteAddress)(home);
  const job = { project, task, kind: "route", schedule, ...(timezone ? { timezone } : {}), url: url ?? `${origin.replace(/\/+$/, "")}${ROUTE_PREFIX}${task}` };
  const routeFile = join(web, "src", "app", "api", "cron", task, "route.ts");
  const routeThere = existsSync(routeFile);
  const secretName = projectSecretName(project);
  const check = inject.checkAddress ? { checkAddress: inject.checkAddress } : {};

  // At blank first: the job's shape, its address, what its clock accepts. A refusal stops here.
  const st = await openClock({ projectDir: home, ...(inject.clock ?? {}) });
  const blank = await registerJob(st, job, { dryRun: true, ...check });
  if (dryRun) {
    return {
      dryRun: true,
      provider: st.provider,
      route: { file: routeFile, wouldCreate: !routeThere },
      url: job.url,
      secret: { name: secretName },
      replaced: blank.replaced ?? false,
      ...(blank.address ? { address: blank.address } : {}),
      // What the person should hear before the job exists: a clock behind its harness, a clock
      // whose failures have no address to go to, or an address and no key to mail it with.
      ...(blank.behind ? { behind: blank.behind } : {}),
      ...(blank.alert ? { alert: blank.alert } : {}),
      ...(blank.alertProcedure ? { alertProcedure: blank.alertProcedure } : {}),
      ...(blank.alertKey ? { alertKey: blank.alertKey } : {}),
      ...(blank.alertKeyProcedure ? { alertKeyProcedure: blank.alertKeyProcedure } : {}),
      // What a clock says the task will cost or risk, and what it could not tell (lot 7, 5c): the
      // skills read them at blank, before anything is written.
      ...Object.fromEntries(["runsPerMonth", "minutesPerMonth", "sleepsWhenIdle", "visibility", "mayWriteAutomations", "secretsChecked", "missingSecrets", "notifies"].filter((k) => blank[k] !== undefined).map((k) => [k, blank[k]])),
      // A route that is not online yet: every run would fail. Said before anything exists.
      ...(!routeThere ? { publish: { needed: true, steps: publishSteps(routeFile, false), why: "The route file does not exist yet: once created it lives only on this machine, and the clock would call an address that answers 404 until it is committed, pushed and deployed." } } : {}),
    };
  }

  if (!routeThere) {
    mkdirSync(dirname(routeFile), { recursive: true });
    writeFileSync(routeFile, readFileSync(TEMPLATE, "utf8").replaceAll("{{TASK_NAME}}", task), "utf8");
  }
  // A clock that reads the project's secret where someone else keeps it answers "not
  // supported", with what to do: nothing is put, and the registration names the secret when
  // it lacks.
  let put;
  try {
    put = await st.module.putSecret(secretName, value);
  } catch (e) {
    if (e?.code !== EXIT.UNSUPPORTED) throw e;
    put = { put: false, procedure: e.procedure ?? null };
  }
  const r = await registerJob(st, job, check);
  // Is the route online? Asked once the task exists, and said plainly when it is not: the clock
  // calls it from now on. A recette injects its own answer (inject.probe); any other injection
  // means a recette too, which never reaches a real site.
  const probe = inject.probe ?? (Object.keys(inject).length ? null : routeProbe);
  const seen = probe ? await probe(job.url) : { live: null, status: null };
  const isCommitted = committed(web, routeFile);
  const notOnline = seen.live !== true;
  return {
    provider: st.provider,
    route: { file: routeFile, created: !routeThere, committed: isCommitted, live: seen.live, status: seen.status },
    url: job.url,
    secret: { name: put.name ?? secretName, put: put.put === true, replaced: put.replaced === true, ...(put.procedure ? { procedure: put.procedure } : {}) },
    ...r,
    missingSecrets: (r.missingSecrets ?? []).filter((n) => n !== secretName),
    ...(notOnline
      ? {
          // needed: true when the route is known not to be online; null when nothing could tell.
          publish: { needed: seen.live === false || isCommitted === false ? true : null, steps: publishSteps(routeFile, isCommitted) },
          ...(seen.live === false || isCommitted === false
            ? { warning: `The task is on the clock, but its route is not online${seen.live === false ? ` (${job.url} answers 404)` : ""}${isCommitted === false ? ": the route file is not committed" : ""}. Every run of the task fails until the route is committed, pushed with the person's agreement, and deployed.` }
            : {}),
        }
      : {}),
  };
}

function parse(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new ProviderError(EXIT.ERROR, `Unexpected argument "${a}": every value comes after its flag. Nothing was changed.`);
    const key = a.slice(2);
    if (key === "dry-run") flags.dryRun = true;
    else if (key === "route-only") flags["route-only"] = true;
    else {
      // A flag and its value are two words, and a flag is never another flag's value: read as
      // they were, `--dry-run=false` and `--url --dry-run` both meant "no blank run", and the run
      // was real (the guard lets a blank run through on the flag). Refused, with nothing done.
      const eq = key.indexOf("=");
      if (eq >= 0) throw new ProviderError(EXIT.ERROR, ["dry-run", "route-only"].includes(key.slice(0, eq)) ? `--${key.slice(0, eq)} takes no value. Nothing was changed.` : `Write "--${key.slice(0, eq)} <value>": a flag and its value are two words. Nothing was changed.`);
      if (typeof argv[i + 1] === "string" && argv[i + 1].startsWith("--")) throw new ProviderError(EXIT.ERROR, `--${key} takes a value, and "${argv[i + 1]}" is a flag. Nothing was changed.`);
      flags[key] = argv[i + 1];
      i += 1;
    }
  }
  return flags;
}

/** @param {string[]} argv  @param {object} [inject]  recettes only */
export async function runCli(argv, inject = {}) {
  try {
    const f = parse(argv);
    const out = await scheduleRoute({ webDir: f["web-dir"], projectDir: f["project-dir"] ?? f["web-dir"], project: f.project, task: f.task, schedule: f.schedule, url: f.url, timezone: f.timezone, routeOnly: Boolean(f["route-only"]), dryRun: Boolean(f.dryRun) }, inject);
    return { code: 0, out };
  } catch (e) {
    const extra = {};
    for (const k of ["reason", "verb", "procedure", "state"]) if (e?.[k] !== undefined) extra[k] = e[k];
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
  process.stdout.write(`${JSON.stringify(out)}\n`);
  // exitCode, not exit(): see clock.mjs.
  process.exitCode = code;
}
