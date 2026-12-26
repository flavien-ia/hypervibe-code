// index.mjs - The clock on Scaleway Serverless Jobs: one job definition per scheduled task, with
// its own cron trigger (the "triggers" model of scripts/clock/contract.mjs), running the clock's
// own code under Node.
//
// Written on 01/10/2026 from Scaleway's documentation and API reference, against an in-memory copy
// of its APIs; tried on a real account on 02/10/2026 (a clock that called routes with a small
// script: 17 checks out of 17, and the watch with the key this module makes: 15 out of 15; then
// the clock's code under the official Node image, delivered in a definition; then this module as
// it is: 19 checks out of 19; then its alert channel, a real email received: 9 out of 9), and on
// 03/10/2026 a backup whose key its database's module issues (17 out of 17, the key renewed then
// removed).
//
// Where the clock lives:
//   - the clock is ONE Scaleway Project of the account, `clock-hypervibe`, in one region, written
//     in the Project's description so that every machine reads it there (rule 5). It is the
//     account's, never a project's (ownResources), and the smallest scope a key can be given.
//     Its name is outside the names a project's own Project can take (`hypervibe-<project>`, as
//     the site's, the storage's and the database's modules name them): no project shares it;
//   - a job is ONE job definition, with ONE cron trigger. What it is (its project, its task, its
//     kind, its schedule, and what its run reads as its registry) is written in the definition's
//     variables and read there: its name is a label for the person, never parsed (rule 6).
//     Nothing of the clock lives on a machine: the provider is the registry (rule 12), and any
//     machine that holds the key reads and changes it;
//   - a paused job keeps its definition and loses its trigger (a trigger has no state): the
//     definition says so, and keeps the schedule the trigger is made again from;
//   - a secret a job reads is a secret of Secret Manager in the clock's Project, referenced by
//     the definitions of the jobs that declare it and by no other (rule 3): a project's own
//     secret by its routes, a module's key by the jobs that module brings. A reference names ONE
//     version: a rotation writes the new version, points every reference at it, and only then
//     removes the old ones;
//   - the clock's alert channel (rule 9) is one of those secrets, and the key its emails are sent
//     with another: the clock's own, read by every job. A run mails its failure itself, and says
//     so in its exit code; the watch says the failures nobody was told of.
//
// What a run does: the code the harness ships for the clock (scripts/clock/runtime: worker.js and
// the job files the modules bring), the very code a dispatcher runs, under the official Node
// image named by its digest. The code travels in the definition itself (node-delivery.mjs), and
// which job a run does is written in its variables (run.mjs). A run says how it went in its exit
// code, and why in one short line, its verdict, the first thing it prints: the provider gives
// back the beginning of what a run printed, and its exit code as it is.
//
// Changing what the definitions run (their image, their code) is a named gesture (rule 10): each
// definition says which version of this module wrote it (HV_RUNNER) and which code it carries
// (HV_CODE, HV_CODE_VERSION); `update` rewrites the older ones, and registering a job never
// touches what another one runs, nor takes one backwards.
//
// One pass of ANOTHER image, outside the registry (runImage, 03/10/2026): a definition of its own
// that carries no job's mark, its secrets under a path of their own, removed once the pass has
// ended. What a module of another capability needs done once (a database put back from a copy,
// with PostgreSQL's own tool, on PostgreSQL's official image: tried on a real account the same day).

import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, ProviderError, unsupported } from "../../../stack/contract.mjs";
import { ALERT_LANGUAGES, NAME, SECRET_NAME, WATCH_ENV, WATCH_SCRIPT, issuedSecretName, needsUnmet, projectSecretName } from "../../contract.mjs";
import { scheduleGaps } from "../../cron.mjs";
import { scalewayAccount } from "../../../storage/providers/s3/scaleway-account.mjs";
import { keyReadiness } from "../../../storage/providers/s3/scaleway-rights.mjs";
import { scalewayJobsApi } from "./api.mjs";
// The email services the clock's code sends with: every shipped module that describes how
// (C1 of the email contract, 27/11/2026), and, for a channel of before the descriptions, the two
// services the clock's code still reads it with (EMAIL_KEYS). This module names none.
import { EMAIL_KEYS } from "../../runtime/worker.js";
import { alertKeyOf, alertSenders, boundedAlertKeyOf, withDelivery } from "../../alert-key.mjs";
import { backupsSheetOf, ownBackupsOf } from "../../runtime/job-modules.mjs";
import { sourceOf } from "../../../stack/kit.mjs";
// What the clock's runs say is worked out in ONE file, which the watch ships (watch()): the
// module and its watch cannot say two different things.
import { failure, isJob, nameOf, observe, outcome } from "./watch/clock-pulse.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROVIDER = "scaleway-jobs";
/** The module's own sheet, from the harness root: what every `procedure` points to. */
const SETUP = "scripts/clock/providers/scaleway-jobs/SETUP.md";
const CLOCK_PROJECT = "clock-hypervibe";
/** A trial's clock is named after the clock (clock-hypervibe-<suffix>), never otherwise: the
 *  option cannot point the clock at another Project of the account. */
const TRIAL_PROJECT = /^clock-hypervibe(?:-[a-z0-9]+)+$/;
/** Where the clock keeps the secrets its jobs read, in its own Project's Secret Manager. */
const SECRETS_PATH = "/hypervibe-clock";
/** Where Serverless Jobs and Secret Manager are both offered (API reference, 01/10/2026). */
const REGIONS = ["fr-par", "nl-ams", "pl-waw"];
const DEFAULT_REGION = "fr-par";
/** What a run may last. (What the provider allows itself before it starts one is in
 *  watch/clock-pulse.mjs, with everything else that says whether the clock runs.) */
const RUN_SECONDS = 900;
/** What one run may do (rule 8): no ceiling on calls nor on computing, fifteen minutes. A job
 *  that asks for more is refused when it is registered. */
const PER_RUN = Object.freeze({ calls: null, cpuMs: null, seconds: RUN_SECONDS });
/** How long a call a run makes may stay without an answer: Node gives up by itself (measured on
 *  02/10/2026: 304 s). A route that works longer answers at once and works on. */
const CALL_SECONDS = 300;
/** The bearer of the watch's key, and its policy: an IAM application of its own, which may only
 *  read the jobs of the clock's Project. A trial's clock has its own, named after its Project. */
const WATCH_BEARER = "hypervibe-clock-watch";
const WATCH_PERMISSIONS = Object.freeze(["ServerlessJobsReadOnly"]);
/** The credentials whose end the clock's code knows how to tell (worker.js, EXPIRY_WHAT). */
const EXPIRY_WHATS = Object.freeze(["db-connection", "storage-keys", "db-backup-key", "ci-key", "ai-key", "publish-key", "build-key", "email-key", "agent-ai-key", "wake-key", "account-key"]);
/** The clock's alert channel (rule 9): where its jobs mail their failures and the reminders. It
 *  is kept as a secret of the clock, under the name of the variable a run reads it in
 *  (scripts/clock/runtime/run.mjs): its addresses are handed to a run the way a key is, never
 *  written where whoever reads the clock's jobs (its watch) reads them. */
const ALERT_SECRET = "HV_ALERT";
/** The email services the clock's code sends with, and the name the key of each has on a clock:
 *  what each module declares (alert-key.mjs), the clock's own table for a service of before. */
const SENDERS = await alertSenders();
const EMAIL_PROVIDERS = Object.freeze([...new Set([...SENDERS.map((x) => x.provider), ...Object.keys(EMAIL_KEYS)])]);
const emailKeyName = (provider) => SENDERS.find((x) => x.provider === provider)?.name ?? EMAIL_KEYS[provider];
/** What every job reads once the clock holds it: the alert channel, and the key its emails are
 *  sent with. The clock's own, whatever the job (rule 9: every failure has one address). */
const CLOCK_SECRETS = Object.freeze([ALERT_SECRET, ...EMAIL_PROVIDERS.map(emailKeyName)]);

// ── what a definition runs ──────────────────────────────────────────────────
/** The version of what this module writes in a definition, the clock's code apart: its image, its
 *  size, the names of its variables and of its references. Raised with any of them; a definition
 *  says which one wrote it (HV_RUNNER), and `update` rewrites the older. (1: a small script that
 *  called a route with curl, tried for real and never published.) */
const RUNNER = 2;
/** The official Node image, by its digest (docker.io/library/node:24.21.0-alpine3.24, run on a
 *  real account on 02/10/2026): a name can be moved to another image, a digest cannot. */
const IMAGE = "docker.io/library/node@sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1";
/** What the provider accepted and ran with that image (same trial): 140 mvCPU, 256 MiB of
 *  memory, and 1000 MiB of ephemeral storage, the least it accepts. */
const SIZE = { cpu_limit: 140, memory_limit: 256, local_storage_capacity: 1000 };

export const meta = {
  capability: "clock",
  provider: PROVIDER,
  displayName: "Scaleway Serverless Jobs",
  /** The account's API key, the same vault item as the site's, the storage's and the database's
   *  (one item per account). */
  secret: {
    item: "SCALEWAY",
    fields: { accessKeyId: "access_key_id", secretKey: "secret_access_key" },
    env: { accessKeyId: ["SCW_ACCESS_KEY"], secretKey: ["SCW_SECRET_KEY"] },
    label: "the Scaleway API key (its access key and secret key)",
  },
  // Nothing of its own to keep: the provider is the registry, and the clock has no key of its own.
  keeps: null,
  model: "triggers",
  minIntervalSeconds: 60,
  timezones: true,
  // It runs the clock's code: a route's call, a module's job (a backup, the account's watch), a
  // reminder.
  runsCode: true,
  region: null,
  // What leaves the vault for the clock's sake is bounded to the clock: the watch's key can only
  // read the jobs of the clock's Project (watchAccess). A job reads the secrets it declares, and
  // no other: a route its project's own, a module's job the keys its module says it needs.
  narrowestAccess: "clock",
  implicit: {
    catchUp: "never: a run the provider did not start is not run later, the next scheduled one runs",
    retries: "no: a run that failed waits for its next schedule (the definitions ask for no retry: a run that failed has already called the site, or sent its email, once)",
    overlap: "alongside: a run still going when the next one is due does not stop it",
  },
  costs: {
    checked: "2026-10-02",
    source: "https://www.scaleway.com/en/pricing/serverless/",
    free: "Pay as you go: 200 000 vCPU-s and 400 000 GB-s free per account and per month, shared with what the account hosts at Scaleway. A run lasts a few seconds at 140 mvCPU and 256 MiB; the account needs a payment method",
    billedWhen: [
      "runs beyond the account's monthly allowance",
      "each secret the clock keeps in Secret Manager (a project's secret, a key a module's job reads, the clock's alert channel and the key its emails are sent with): one version kept, and one read per run for each secret the job reads",
    ],
    prices: [
      { item: "Job vCPU beyond 200 000 vCPU-s a month", amount: 0.00001, currency: "EUR", per: "vCPU-s", vatExcluded: true },
      { item: "Job memory beyond 400 000 GB-s a month", amount: 0.000002, currency: "EUR", per: "GB-s", vatExcluded: true },
      { item: "Secret Manager version kept", amount: 0.04, currency: "EUR", per: "version and month", vatExcluded: true, source: "https://www.scaleway.com/en/pricing/security-and-account/" },
      { item: "Secret Manager reads", amount: 0.03, currency: "EUR", per: "10 000 requests", vatExcluded: true, source: "https://www.scaleway.com/en/pricing/security-and-account/" },
    ],
    options: [],
  },
  unsupported: {
    migrate: "This clock has nothing of an earlier version to adopt.",
  },
  // Carried by the facade for every module.
  notApplicable: ["inventory", "snapshot", "remove"],
};

// ── configuration (set by the facade, in-process only) ─────────────────────
let ctx = { credential: () => null, credentialOf: null, accessOf: null, options: {}, fetchImpl: fetch, projectDir: process.cwd(), api: null, account: null, identity: undefined, code: null };

/** @param {{credential: Function, credentialOf?: Function|null, options?: {region?: string, pollSeconds?: number,
 *           pollTimes?: number, retryDelays?: number[], harnessCode?: object}, projectDir?: string, fetchImpl?: typeof fetch}} c
 *  credentialOf(secret): another module's credential, read the way this harness reads it (a
 *  database's key, for the job that module brings). accessOf(job, opts): the keys the job's module
 *  ISSUES for it (contract.mjs), asked in-process. options.region: where a clock is CREATED (a
 *  clock that exists says its own). options.project: the Project of a trial's clock, named after
 *  the clock's (trials only). pollSeconds, pollTimes, retryDelays, harnessCode: recettes only. */
export function configure({ credential, credentialOf = null, accessOf = null, options = {}, projectDir, fetchImpl } = {}) {
  ctx = { credential: credential ?? (() => null), credentialOf, accessOf, options: options ?? {}, fetchImpl: fetchImpl ?? fetch, projectDir: projectDir ?? process.cwd(), api: null, account: null, identity: undefined, code: null };
}

const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
/** The clock's Project: the account's one, or the one a trial names (options.project). */
function clockProject() {
  const name = ctx.options.project ?? CLOCK_PROJECT;
  if (name !== CLOCK_PROJECT && !TRIAL_PROJECT.test(String(name))) {
    throw new ProviderError(EXIT.ERROR, `"${name}" cannot be a clock's Project: a trial's is named ${CLOCK_PROJECT}-<suffix>. Nothing was done.`);
  }
  return name;
}
const where = (d) => `${d.project ?? "(account)"}/${d.task}`;

/** The pair the vault keeps, read when a verb first needs it. */
function key() {
  const v = ctx.credential();
  if (!v || typeof v !== "object" || !v.accessKeyId || !v.secretKey) {
    throw new ProviderError(EXIT.NOT_CONFIGURED, `${meta.secret.label} is not readable here: nothing was done.`, { reason: "no-key", procedure: `${SETUP}#key` });
  }
  return v;
}
const retries = () => (ctx.options.retryDelays ? { retryDelays: ctx.options.retryDelays } : {});
function api() {
  ctx.api ??= scalewayJobsApi({ secretKey: key().secretKey, fetchImpl: ctx.fetchImpl, ...retries() });
  return ctx.api;
}
function account() {
  const k = key();
  ctx.account ??= scalewayAccount({ accessKeyId: k.accessKeyId, secretAccessKey: k.secretKey, fetchImpl: ctx.fetchImpl, ...retries() });
  return ctx.account;
}

/** A refusal for lack of rights, turned into what it is: the sheet says which rights the key
 *  needs. Every other failure stays what it is. */
function said(e, nothing) {
  if (e instanceof ProviderError && e.permission) {
    const err = unsupported(PROVIDER, "this", `${SETUP}#key`);
    err.message = `${e.message} ${nothing} The sheet says which rights the key needs.`;
    err.reason = "rights";
    return err;
  }
  if (e instanceof ProviderError) {
    if (nothing && !e.message.includes(nothing)) e.message = `${e.message} ${nothing}`;
    return e;
  }
  return new ProviderError(EXIT.ERROR, `${e?.message || e} ${nothing}`, { state: "unknown" });
}
async function asked(fn, nothing) {
  try {
    return await fn();
  } catch (e) {
    throw said(e, nothing);
  }
}
/** A read that follows a write this very key has just made. The rights of a key reach a Project
 *  made a moment ago with a delay (seen on the bench, 08/11/2026: a job written, then its read
 *  refused "insufficient permissions" five seconds later, in a clock's Project made thirty
 *  seconds before): a refusal for lack of rights is then asked again for about a minute, and
 *  only then said as what it is. Every other failure is said at once. */
async function readBack(fn, nothing) {
  const waits = ctx.options.pollSeconds === undefined ? [2, 4, 8, 15, 30] : Array(ctx.options.pollTimes ?? 5).fill(ctx.options.pollSeconds);
  for (let i = 0; ; i += 1) {
    try {
      return await fn();
    } catch (e) {
      if (!(e instanceof ProviderError && e.permission) || i >= waits.length) throw said(e, nothing);
      await sleep(waits[i] * 1000);
    }
  }
}

// ── the clock's place: its Project, and the region written on it ────────────
const regionOf = (project) => /\bregion=([a-z]{2}-[a-z]{3})\b/.exec(String(project?.description ?? ""))?.[1] ?? null;
const describe = (region) => `The clock of the Hypervibe harness: the scheduled tasks of this account's projects. region=${region}. Managed by the harness, not by hand.`;

/** The organisation the key belongs to (a key belongs to exactly one), and the clock's Project
 *  there: null when a read that succeeded found none (rule 4). */
async function place() {
  ctx.identity ??= await account().identity();
  const organizationId = ctx.identity.organizationId;
  const project = await account().findProject(organizationId, clockProject());
  return { organizationId, project, region: project ? regionOf(project) : null };
}

async function placeOrFail(nothing) {
  const p = await asked(place, nothing);
  if (!p.project) {
    throw new ProviderError(EXIT.NOT_CONFIGURED, `No clock is set up on this account yet (it has no ${clockProject()} Project): set it up first (clock.mjs setup). ${nothing}`, { reason: "absent", procedure: `${SETUP}#setup` });
  }
  if (!p.region || !REGIONS.includes(p.region)) {
    throw new ProviderError(EXIT.NOT_CONFIGURED, `The clock's Project (${clockProject()}) does not say which region the clock lives in: its description was changed by hand, or this Project is not the clock's. ${nothing}`, { reason: "no-account", procedure: `${SETUP}#region` });
  }
  return { organizationId: p.organizationId, projectId: p.project.id, region: p.region };
}

// ── the code a definition carries ───────────────────────────────────────────
/** The code this harness ships for a clock that runs it under Node (scripts/clock/runtime): the
 *  command, its arguments, its fingerprint, and the version that says which of two codes is the
 *  newer. `options.harnessCode`: recettes (another version of the harness). */
async function harnessCode() {
  if (ctx.options.harnessCode) return ctx.options.harnessCode;
  if (!ctx.code) {
    const nd = await import("../../runtime/node-delivery.mjs");
    const cv = await import("../../runtime/code-version.mjs");
    const d = await nd.delivery();
    ctx.code = { command: d.command, args: d.args, sha256: d.sha256, version: cv.recordedCodeVersion().version };
  }
  return ctx.code;
}

const envOf = (d) => d?.environment_variables ?? {};
// (isJob: a definition this harness wrote says which job it is; anything else in the Project is
// someone's own, never read as a job nor touched. nameOf: a job's name for the person. Both are
// the watch's too: watch/clock-pulse.mjs.)
const runnerOf = (d) => Number(envOf(d).HV_RUNNER ?? 0) || 0;

/** What a definition says it runs, and whether it does: the code its image, its command and its
 *  arguments really carry is read back and compared with the fingerprint it declares. */
async function carried(d) {
  const env = envOf(d);
  const sha256 = typeof env.HV_CODE === "string" && env.HV_CODE ? env.HV_CODE : null;
  let intact = false;
  if (sha256) {
    try {
      const nd = await import("../../runtime/node-delivery.mjs");
      intact = d.image_uri === IMAGE && nd.deliveryFingerprint(nd.unpack(d.args ?? []), d.startup_command ?? []) === sha256;
    } catch {
      intact = false;
    }
  }
  return { runner: runnerOf(d), version: Number(env.HV_CODE_VERSION ?? 0) || 0, sha256, intact };
}

/** Where a definition stands against this harness: "current"; "behind", an earlier version of the
 *  harness wrote it; "altered", it no longer runs what the harness wrote in it (it was changed at
 *  the provider); "ahead", a NEWER harness wrote it, and it is left alone (rule 10). */
function standing(c, code) {
  if (c.runner > RUNNER || c.version > code.version) return "ahead";
  if (c.runner < RUNNER) return "behind";
  if (!c.intact) return "altered";
  return c.sha256 === code.sha256 ? "current" : "behind";
}

/** Each definition of a list with where it stands: [{d, c, state}]. */
async function stood(list, code) {
  const out = [];
  for (const d of list) {
    const c = await carried(d);
    out.push({ d, c, state: standing(c, code) });
  }
  return out;
}
const LATE = { behind: "runs what an earlier version of the harness wrote", altered: "no longer runs what the harness wrote in it (it was changed at the provider)" };
/** The jobs `update` would rewrite, in words (rule 10). */
const olderOnes = (states) => states.filter((x) => LATE[x.state]).map((x) => `${nameOf(x.d)} ${LATE[x.state]}`);

function aheadError(x, code, nothing) {
  return new ProviderError(
    EXIT.ERROR,
    `The job ${nameOf(x.d)} was written by a newer harness than this one (it carries version ${x.c.version} of the clock's code, written by version ${x.c.runner} of this module; this harness ships ${code.version} and ${RUNNER}): update this machine's harness first. ${nothing}`,
    { reason: "ahead", procedure: `${SETUP}#versions` },
  );
}

/** What a definition runs, as this harness writes it today. */
const runs = (code) => ({ image_uri: IMAGE, ...SIZE, startup_command: [...code.command], args: [...code.args], job_timeout: `${RUN_SECONDS}s`, retry_policy: { max_retries: 0 } });

// ── a job, as a definition ──────────────────────────────────────────────────
/** A label for the person, with a short digest of the job's identity: two jobs never share a
 *  name, however their project and task are cut (rule 6). Never read back. */
function definitionName(project, task) {
  const slug = `${project ?? "account"}-${task}`.slice(0, 34).replace(/-+$/, "");
  return `hv-${slug}-${createHash("sha256").update(`${project ?? "*"}/${task}`).digest("hex").slice(0, 8)}`;
}
const cronOf = (schedule) => String(schedule).trim().split(/\s+/).join(" ");
const zoneOf = (job) => job.timezone ?? "UTC";
const sameEnv = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
const find = (list, designated) => list.find((d) => (envOf(d).HV_PROJECT || null) === (designated.project ?? null) && envOf(d).HV_TASK === designated.task) ?? null;

async function definitions(at) {
  return (await api().listDefinitions(at.region, { projectId: at.projectId })).filter(isJob);
}

/** The database modules that bring jobs to a clock, and what each calls a backup's target.
 *  `options.jobModules`: recettes (other modules than the ones this harness ships). */
async function databases() {
  const jm = await import("../../runtime/job-modules.mjs");
  const shipped = (ctx.options.jobModules ?? (await jm.shippedJobModules())).filter((m) => m.capability === "db");
  const defaultProvider = (await jm.defaultProviders()).db ?? shipped[0]?.provider ?? null;
  const moduleOf = (provider) => shipped.find((m) => m.provider === (provider ?? defaultProvider)) ?? null;
  // What the account's watch reads: the database of this clock's stack only, so that no account
  // key of another provider is ever copied to this clock (jm.watchedDatabases). A recette that
  // brings its own modules says it with `options.watchedDatabases` (null: all of them).
  const names = ctx.options.watchedDatabases !== undefined ? ctx.options.watchedDatabases : ctx.options.jobModules ? null : await jm.watchedDatabases(PROVIDER);
  const watched = names ? shipped.filter((m) => names.includes(m.provider)) : shipped;
  return { shipped, watched, defaultProvider, moduleOf, targetIdOf: (provider) => moduleOf(provider)?.declaration?.targetId ?? null };
}

/** What a backup's target carries beyond its project's name and its database's identifier, as
 *  its module declares it (targetShape): a region, a bucket. The module's own facade says them. */
const targetFields = (mod) => (mod?.declaration?.targetShape ?? []).filter((f) => f !== "name" && f !== mod.declaration.targetId);

/** The module that brings a backup, or null for any other job. */
const bringerOf = (job, db) => (job?.kind === "module" && job.module?.job === "snapshot" ? db.moduleOf(job.module.provider ?? db.defaultProvider) : null);

/** What the module that brings a job answered when asked for its key, kept as that module said
 *  it. A lack of rights there is the lack of what ITS backups need, said by ITS sheet: never taken
 *  for a lack of rights of the clock's own key (the sheet of this module would name the wrong
 *  ones). */
async function ofModule(fn, mod) {
  try {
    return await fn();
  } catch (e) {
    if (!(e instanceof ProviderError)) throw e;
    const { permission, ...rest } = e;
    const sheet = backupsSheetOf(mod);
    throw new ProviderError(e.code, permission ? `${e.message} A right the backups need is missing: the sheet of the database's module says which.` : e.message, { ...rest, ...(rest.procedure || !sheet ? {} : { procedure: sheet }) });
  }
}

/** Why this clock cannot carry a job, as an error, or null when it can. */
async function refusal(job, db) {
  if (job.kind === "route") return null;
  if (job.kind === "expiry") {
    return EXPIRY_WHATS.includes(job.what) ? null : unsupported(PROVIDER, `a reminder for "${job.what}"`, `This clock tells the end of: ${EXPIRY_WHATS.join(", ")}.`);
  }
  if (job.kind === "module" && job.module?.job === "usage") {
    return job.project === null ? null : unsupported(PROVIDER, "a project's own usage watch", "This clock carries one watch, the account's: register it without a project.");
  }
  if (job.kind === "module" && job.module?.job === "snapshot") {
    if (job.module.capability !== "db") return unsupported(PROVIDER, `a backup of "${job.module.capability}"`, `${SETUP}#jobs`);
    const provider = job.module.provider ?? db.defaultProvider;
    if (!db.targetIdOf(provider)) {
      // A provider that backs its databases up by itself (or keeps none) brings no job: an
      // answer of its own (6), with what its module says of it.
      const own = await ownBackupsOf(provider);
      if (own) return unsupported(provider, "backupJob", own);
      return new ProviderError(EXIT.ERROR, `No database module of this harness brings a backup job for "${provider ?? "?"}": nothing was registered.`);
    }
    // A job that asks of a run more than this clock's runs give would fail at every run.
    const mod = db.moduleOf(provider);
    const unmet = needsUnmet(mod.declaration.needs, PER_RUN);
    if (unmet.length) {
      return new ProviderError(EXIT.UNSUPPORTED, `A run of this clock does not give what a backup of this database asks (${unmet.join(", ")}): it would fail at every run. Nothing was registered.`, { verb: "backupJob", procedure: backupsSheetOf(mod) ?? `${SETUP}#jobs` });
    }
    const databaseId = job.module.target?.databaseId;
    if (!(typeof databaseId === "string" && databaseId)) return new ProviderError(EXIT.ERROR, "A backup names its database: module.target.databaseId.");
    const lacking = targetFields(mod).filter((f) => !(typeof job.module.target[f] === "string" && job.module.target[f]));
    return lacking.length ? new ProviderError(EXIT.ERROR, `A backup of this provider's databases also names ${lacking.join(", ")} (module.target): the database's facade gives the target (db.mjs backup-target), piped as it is. Nothing was registered.`) : null;
  }
  return unsupported(PROVIDER, `a job of kind ${job.kind}/${job.module?.job ?? ""}`, `${SETUP}#jobs`);
}

/** What a run reads as its registry's one job (the shapes of scripts/clock/runtime/worker.js).
 *  Its name is the task's: a run carries one job, and an alert names it with its project. */
function entryOf(job, db) {
  const base = { name: job.task, cron: cronOf(job.schedule), ...(zoneOf(job) !== "UTC" ? { timezone: zoneOf(job) } : {}) };
  if (job.kind === "route") return { kind: "ping", ...base, project: job.project, task: job.task, url: job.url, secretName: projectSecretName(job.project) };
  if (job.kind === "expiry") {
    return { kind: "expiry", ...base, targets: [{ name: job.project, task: job.task, what: job.what, expiresAt: new Date(Date.parse(job.expiresAt)).toISOString() }] };
  }
  if (job.module.job === "snapshot") {
    // A target names its provider: the index a run carries has no machine's default to fall on.
    const provider = job.module.provider ?? db.defaultProvider;
    const more = Object.fromEntries(targetFields(db.moduleOf(provider)).map((f) => [f, job.module.target[f]]));
    return { kind: "snapshot", ...base, targets: [{ name: job.project, task: job.task, [db.targetIdOf(provider)]: job.module.target.databaseId, ...more, provider }] };
  }
  const t = job.module.target ?? {};
  return { kind: "quota", ...base, task: job.task, config: { dbThresholdPct: Number(t.dbThresholdPct ?? 60), ...(t.dbScope ? { dbScope: String(t.dbScope) } : {}) } };
}

/** The variables of a job's definition. The registry travels in base64: the provider rewrites
 *  `$(NAME)` in an argument (seen for real), and a registry carries values the harness does not
 *  write (a database's identifier). */
function wantedEnv(job, entry, code) {
  return {
    HV_PROJECT: job.project ?? "",
    HV_TASK: job.task,
    HV_KIND: job.kind,
    HV_SCHEDULE: cronOf(job.schedule),
    HV_TIMEZONE: zoneOf(job),
    HV_ENABLED: job.enabled === false ? "false" : "true",
    HV_RUNNER: String(RUNNER),
    HV_CODE: code.sha256,
    HV_CODE_VERSION: String(code.version),
    HV_JOB: entry.name,
    HV_REGISTRY: Buffer.from(JSON.stringify({ jobs: [entry] }), "utf8").toString("base64"),
  };
}

/** The one job a definition's run reads, or null when it cannot be read. */
function entryIn(d) {
  const raw = envOf(d).HV_REGISTRY;
  if (typeof raw !== "string" || !raw) return null;
  try {
    const entry = JSON.parse(Buffer.from(raw, "base64").toString("utf8"))?.jobs?.[0];
    return entry && typeof entry === "object" ? entry : null;
  } catch {
    return null;
  }
}

/** What a definition says its job is, in the contract's terms (its schedule and its state
 *  apart), or null when it can no longer be read. */
function described(d, db) {
  const env = envOf(d);
  const project = env.HV_PROJECT || null;
  const task = env.HV_TASK;
  const kind = env.HV_KIND ?? "route";
  const entry = entryIn(d);
  if (kind === "route") {
    // (HV_URL: where version 1 of this module wrote a route's address.)
    const url = entry?.url ?? env.HV_URL;
    return project && typeof url === "string" && url ? { project, task, kind, url } : null;
  }
  if (!entry) return null;
  const t = entry.targets?.[0] ?? null;
  if (kind === "expiry") return project && t ? { project, task, kind, expiresAt: t.expiresAt, what: t.what } : null;
  if (kind === "module" && entry.kind === "snapshot") {
    if (!project || !t) return null;
    const provider = t.provider ?? null;
    const id = db.targetIdOf(provider);
    const more = Object.fromEntries(targetFields(db.moduleOf(provider)).filter((f) => t[f] !== undefined).map((f) => [f, t[f]]));
    return { project, task, kind, module: { capability: "db", job: "snapshot", provider, target: { databaseId: id ? t[id] ?? null : null, ...more } } };
  }
  if (kind === "module" && entry.kind === "quota") {
    const c = entry.config ?? {};
    return { project: null, task, kind, module: { job: "usage", target: { dbThresholdPct: c.dbThresholdPct ?? null, ...(c.dbScope ? { dbScope: c.dbScope } : {}) } } };
  }
  return null;
}

// ── the secrets a job reads ─────────────────────────────────────────────────
/** The secrets a job's run reads, by name (rule 3): [{name, required, reaches?, from?, issued?,
 *  store?}]. A route reads its project's own secret, put by the project (put-secret). A module's
 *  job reads the keys its module declares: taken from that module's credential (`from`), or made
 *  by the module for the job's project (`issued`), and then kept under a name of the project's
 *  own (`store`) while the run still reads it under the name it declares. The account's watch
 *  reads every module's own keys, never a project's, and one that is missing only skips that
 *  part. A reminder reads none. */
function ownSecrets(job, db) {
  if (job.kind === "route") return [{ name: projectSecretName(job.project), required: true, reaches: "project" }];
  if (job.kind !== "module") return [];
  const backup = job.module.job === "snapshot";
  const modules = backup ? db.shipped.filter((m) => m.provider === (job.module.provider ?? db.defaultProvider)) : db.watched;
  const out = [];
  for (const mod of modules) {
    for (const [name, s] of Object.entries(mod.declaration?.secrets ?? {})) {
      // A key made for ONE project is its backup's own: the account's watch reads none of them.
      if (s.issued && !backup) continue;
      if (out.some((x) => x.name === name)) continue;
      if (s.issued) out.push({ name, store: issuedSecretName(name, job.project), required: s.required === true, reaches: "project", issued: { field: s.from } });
      else out.push({ name, required: backup && s.required === true, ...(s.reaches ? { reaches: s.reaches } : {}), from: { secret: mod.secret, field: s.from } });
    }
  }
  return out;
}

/** The name the clock keeps a secret under: the one the job declares, but for a key made for one
 *  project, kept under a name of that project's own. */
const storeOf = (s) => s.store ?? s.name;

/** Everything a job's run reads: its own secrets, and the clock's (`clock`), which every job
 *  reads once the clock holds them and which no job lacks when it does not. */
const declaredSecrets = (job, db) => [...ownSecrets(job, db), ...CLOCK_SECRETS.map((name) => ({ name, required: false, clock: true }))];

/** A secret the clock holds, by name: its identifier and its newest enabled version, or null. */
async function secretNamed(at, name) {
  const secret = await api().findSecret(at.region, { projectId: at.projectId, name, path: SECRETS_PATH });
  if (!secret) return null;
  const enabled = (await api().listVersions(at.region, secret.id)).filter((v) => v.status === "enabled").map((v) => Number(v.revision));
  return enabled.length ? { id: secret.id, revision: Math.max(...enabled) } : null;
}

/** What the clock holds of the secrets declared: Map of the name each is KEPT under (storeOf) ->
 *  {id, revision}|null. `cache`: the same map across the jobs of one reading. */
async function heldOf(at, declared, cache = new Map()) {
  for (const s of declared) if (!cache.has(storeOf(s))) cache.set(storeOf(s), await secretNamed(at, storeOf(s)));
  return cache;
}

/** Another module's credential, read the way this harness reads it. A closed vault is said,
 *  never taken for an absence. */
function readOther(secret, field) {
  if (!ctx.credentialOf || !secret) return { value: null, state: "not-here" };
  try {
    const v = ctx.credentialOf(secret)();
    const value = typeof v === "string" ? v : v?.[field] ?? null;
    return { value: typeof value === "string" && value ? value : null, state: value ? "read" : "missing" };
  } catch (e) {
    if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED) return { value: null, state: "vault-closed" };
    return { value: null, state: "missing" };
  }
}

/** A value written as the newest version of a secret of the clock, the previous ones left as they
 *  are: {id, revision, before, created}. The value never comes back. */
async function writeSecret(at, name, value) {
  let secret = await api().findSecret(at.region, { projectId: at.projectId, name, path: SECRETS_PATH });
  const before = secret ? await api().listVersions(at.region, secret.id) : [];
  const created = !secret;
  if (!secret) secret = await api().createSecret(at.region, { projectId: at.projectId, name, path: SECRETS_PATH, description: "A secret a scheduled task of the Hypervibe clock reads. Managed by the harness, not by hand." });
  const revision = await api().addVersion(at.region, secret.id, value);
  return { id: secret.id, revision, before, created };
}

/** The keys a module's job declares that the clock does not hold yet, put from where this
 *  harness keeps them: the names put, and whether the vault was closed. */
async function putModuleKeys(at, declared, held) {
  const put = [];
  let vaultClosed = false;
  for (const s of declared) {
    if (!s.from || held.get(storeOf(s))) continue;
    const r = readOther(s.from.secret, s.from.field);
    if (r.state === "vault-closed") vaultClosed = true;
    if (!r.value) continue;
    const w = await writeSecret(at, storeOf(s), r.value);
    held.set(storeOf(s), { id: w.id, revision: w.revision });
    put.push(s.name);
  }
  return { put, vaultClosed };
}

/** The definition's references, as wanted: each secret under its own name, at the version given.
 *  What is wanted is made or repointed FIRST; with `removeOthers`, a reference the job does not
 *  declare then goes (rule 3). `wanted`: [{name, id, revision}]. */
async function setReferences(at, definitionId, wanted, { removeOthers = true } = {}) {
  const refs = await api().listSecretRefs(at.region, definitionId);
  for (const w of wanted) {
    const [first, ...extra] = refs.filter((r) => r.env_var?.name === w.name);
    if (!first) await api().createSecretRef(at.region, definitionId, { secretId: w.id, revision: w.revision, envVar: w.name });
    else if (first.secret_manager_id !== w.id) {
      await api().deleteSecretRef(at.region, first.secret_id);
      await api().createSecretRef(at.region, definitionId, { secretId: w.id, revision: w.revision, envVar: w.name });
    } else if (String(first.secret_manager_version) !== String(w.revision)) await api().updateSecretRef(at.region, first.secret_id, { revision: w.revision, envVar: w.name });
    for (const r of extra) await api().deleteSecretRef(at.region, r.secret_id);
  }
  if (!removeOthers) return;
  for (const r of refs) if (!wanted.some((w) => w.name === r.env_var?.name)) await api().deleteSecretRef(at.region, r.secret_id);
}

/** The references a job is to have: the secrets it declares that the clock holds, each under the
 *  name the job reads it by. */
const wantedRefs = (declared, held) => declared.filter((s) => held.get(storeOf(s))).map((s) => ({ name: s.name, ...held.get(storeOf(s)) }));

/**
 * The keys a job's module ISSUES for it (rule 3), made and kept on the clock: asked of that module
 * (accessOf: a new key NEXT TO whatever is in service), each written as the newest version of a
 * secret of the project's own. A pair of keys is one thing: when one is missing, or when `all` is
 * asked (a renewal), every issued secret of the job is written from the new values.
 * @returns {Promise<{issued: string[], expiresAt: string|null, unavailable?: boolean,
 *                    written: {s: object, w: object}[], discard: () => Promise<void>}>}
 *   discard(): what was written here is removed and what the module made is taken back (the job
 *   could not be written): the versions and the key that were in service stay as they were.
 */
async function issueKeys(at, job, declared, held, { all = false, mod = null } = {}) {
  const issuedOnes = declared.filter((s) => s.issued);
  const nothing = { issued: [], expiresAt: null, written: [], discard: async () => {} };
  if (!issuedOnes.length || (!all && issuedOnes.every((s) => held.get(storeOf(s))))) return nothing;
  if (typeof ctx.accessOf !== "function") return { ...nothing, unavailable: true };
  const access = await ofModule(() => ctx.accessOf(job, { rotate: true }), mod);
  if (!access?.values) return { ...nothing, unavailable: true };
  const written = [];
  const discard = async () => {
    for (const { w } of written.splice(0).reverse()) {
      await (w.created ? api().deleteSecret(at.region, w.id) : api().deleteVersion(at.region, w.id, w.revision)).catch(() => {});
    }
    await access.takeBack?.().catch(() => {});
  };
  try {
    for (const s of issuedOnes) {
      const value = access.values[s.issued.field];
      if (typeof value !== "string" || !value) throw new ProviderError(EXIT.ERROR, `The module that brings this job issued nothing for ${s.name}. Nothing was kept.`);
      const w = await writeSecret(at, storeOf(s), value);
      written.push({ s, w });
      held.set(storeOf(s), { id: w.id, revision: w.revision });
    }
  } catch (e) {
    await discard();
    throw e;
  }
  return { issued: issuedOnes.map((s) => s.name), expiresAt: access.expiresAt ?? null, written, discard };
}

/** Whether a job's references name a version this call wrote. What could not be read counts as
 *  yes: a version a reference may still name is never deleted (the job would lose its key
 *  altogether, where it could have kept the one it read). */
async function namedByJob(at, definitionId, made) {
  if (!definitionId || !made.written.length) return false;
  try {
    const refs = await api().listSecretRefs(at.region, definitionId);
    return refs.some((r) => made.written.some(({ w }) => r.secret_manager_id === w.id && String(r.secret_manager_version) === String(w.revision)));
  } catch {
    return true;
  }
}

/** Once the job reads the keys just issued: the versions they replaced go, and the module retires
 *  the key that was in service before. Never before: a job is not left without a key. What could
 *  not be retired is said, never an error (the job reads the new key). */
async function settleIssued(at, job, made) {
  for (const { w } of made.written) {
    for (const v of w.before) if (!["deleted", "scheduled_for_deletion"].includes(v.status)) await api().deleteVersion(at.region, w.id, v.revision).catch(() => {});
  }
  try {
    const r = await ctx.accessOf(job, { retireOld: true });
    return { retired: (r?.removed ?? []).length };
  } catch (e) {
    return { retired: 0, retireLeft: `the key in service before was not retired at the provider (${e?.message || e}): renewing the job's keys again retires it` };
  }
}

/** The definition's one trigger, as wanted: made, changed, or removed (a paused job has none).
 *  It bears its job's own label: two jobs never ask for the same trigger name. */
async function setTrigger(at, definitionId, { name, schedule, timezone, enabled }) {
  const [first, ...extra] = await api().listTriggers(at.region, definitionId);
  for (const t of enabled ? extra : [first, ...extra].filter(Boolean)) await api().deleteTrigger(at.region, t.id);
  if (!enabled) return;
  const cron_config = { schedule, timezone };
  if (!first) await api().createTrigger(at.region, { job_definition_id: definitionId, name, cron_config });
  else if (first.cron_config?.schedule !== schedule || (first.cron_config?.timezone ?? "UTC") !== timezone) await api().updateTrigger(at.region, first.id, { cron_config });
}

/** What a job reads of the secrets it declares, against what the clock holds. Nothing to say when
 *  each one it declares and the clock holds is read at its current version; the names the job
 *  needs and the clock does not hold (`missingSecrets`); a `trouble` when the clock holds one and
 *  the job reads another version of it, or none (a renewal that did not reach it), when it reads a
 *  secret it does not declare, and when what it reads could not be read at all (never taken for
 *  "all is well", rule 4). `reading`: {held, references}, {unread: true}, or null (not asked). */
function secretsOfJob(d, declared, reading) {
  if (!reading) return {};
  if (reading.unread) return { trouble: "what it reads of its secrets could not be read at the provider: read the clock's jobs again" };
  // A definition an earlier version wrote landed its secret under another name: found by the
  // secret itself, and repaired by the gesture that rewrites it (a registration never does).
  const current = runnerOf(d) >= RUNNER;
  const fix = current ? "registering it again" : "bringing the clock up to date (clock.mjs update)";
  const missing = [];
  let trouble = null;
  for (const s of declared) {
    const holds = reading.held.get(storeOf(s)) ?? null;
    if (!holds) {
      if (s.required) missing.push(s.name);
      continue;
    }
    const ref = reading.references.find((r) => (current ? r.env_var?.name === s.name : r.secret_manager_id === holds.id)) ?? null;
    if (ref && ref.secret_manager_id === holds.id && String(ref.secret_manager_version) === String(holds.revision)) continue;
    // A route's secret is its project's own, checked by the site; a key a module issued is named.
    const ofSite = s.reaches === "project" && !s.issued;
    const which = ofSite ? "its project's secret" : s.name;
    trouble ??= ref
      ? `it reads an earlier value of ${which}${ofSite ? ", which the site may refuse" : ""}: ${fix} points it at the current one`
      : `it does not read ${which}, which the clock holds: ${fix} points it at it`;
  }
  if (current) {
    const undeclared = reading.references.find((r) => !declared.some((s) => s.name === r.env_var?.name));
    if (undeclared) trouble ??= "it reads a secret it does not declare: registering it again takes that away";
  }
  return { ...(missing.length ? { missingSecrets: missing } : {}), ...(trouble ? { trouble } : {}) };
}

/** A job of the contract, from what the provider shows of its definition. `reading`: what the
 *  clock holds of the secrets it declares and the job's references ({held, references}),
 *  {unread: true} when they could not be read, or null when they are not asked. */
function toJob(d, triggers, reading, db) {
  const env = envOf(d);
  const enabled = env.HV_ENABLED !== "false";
  const trigger = triggers[0] ?? null;
  const timezone = trigger?.cron_config?.timezone ?? env.HV_TIMEZONE ?? "UTC";
  const what = described(d, db);
  const declared = what ? declaredSecrets(what, db) : [];
  const read = what ? secretsOfJob(d, declared, reading) : {};
  // Awake with its one trigger, or asleep without any: the provider shows the job as it is.
  const whole = enabled ? triggers.length === 1 : triggers.length === 0;
  const broken = enabled ? (triggers.length ? "it has several triggers at the provider: registering it again leaves one" : "its trigger is missing at the provider: registering it again makes it") : "it is paused and still has a trigger at the provider: pausing it again removes it";
  // What its run reads as its schedule (the alert windows) is the one its trigger fires at.
  const entry = entryIn(d);
  const inStep = !enabled || !entry || !trigger || (trigger.cron_config?.schedule === entry.cron && (trigger.cron_config?.timezone ?? "UTC") === (entry.timezone ?? "UTC"));
  const why = !what
    ? "what it is can no longer be read at the provider: registering it again writes it"
    : !whole
      ? broken
      : !inStep
        ? "its schedule at the provider is not the one it was registered with: registering it again puts them back in step"
        : read.trouble ?? null;
  const holds = declared.filter((s) => s.reaches).map((s) => ({ secret: s.name, reaches: s.reaches }));
  const { project: _p, task: _t, kind: _k, ...rest } = what ?? {};
  return {
    project: env.HV_PROJECT || null,
    task: env.HV_TASK,
    kind: env.HV_KIND ?? "route",
    // What really runs is the trigger's schedule; a paused job keeps the one it will wake with.
    schedule: trigger?.cron_config?.schedule ?? env.HV_SCHEDULE,
    ...(timezone !== "UTC" ? { timezone } : {}),
    ...rest,
    // The names the job declares: nothing else reaches it (rule 3), but the clock's own alert
    // channel, which every job reads.
    secrets: declared.filter((s) => !s.clock).map((s) => s.name),
    ...(holds.length ? { holds } : {}),
    enabled,
    confirmed: !why,
    ...(why ? { why } : {}),
    ...(read.missingSecrets ? { missingSecrets: read.missingSecrets } : {}),
  };
}

// ── the verbs ───────────────────────────────────────────────────────────────
/** What this clock's management plane needs (scripts/clock/contract.mjs, amended on 17/10/2026,
 *  lot 8 step 8e): no command line, and the account's API key, the site's and the storage's too.
 *  The names of its rights are read in Scaleway's console, where the key's policy is edited, never
 *  guessed: they are said in plain words, and its sheet says where to find them (#key). */
export function requirements() {
  return {
    clis: [],
    secrets: [{ ...meta.secret, rights: KEY_RIGHTS.map((r) => r.set), procedure: `${SETUP}#rights` }],
  };
}

/** What the ACCOUNT's key needs for the clock (SETUP.md#rights), named so that the one key of the
 *  stack is made with them at once, and checked by status() with a read (decision of 19/11/2026;
 *  before, they were said in plain words and found missing at the first job). On every Project:
 *  the clock's own Project does not exist when the key is made. `ServerlessJobsFullAccess` follows
 *  the name of the set the watch's key is made with (WATCH_PERMISSIONS, tried on 02/10/2026): to
 *  read again on an account. IAMManager: the key of the watch and of a database's backup. */
export const KEY_RIGHTS = Object.freeze([
  { set: "ServerlessJobsFullAccess", everywhere: true },
  { set: "SecretManagerFullAccess", everywhere: true },
  { set: "ProjectManager" },
  { set: "IAMManager" },
]);

export async function status() {
  try {
    key();
  } catch (e) {
    // "No key" only when the key is not where this harness keeps it (7): a closed vault (2, 3), or
    // a vault that could not be read, is not an absence (rule 4), and goes up as it is. Taken for
    // "no key", it sent /add-cron to a project's repository's schedule, written for good (final
    // review, 4.6).
    if (e?.code === EXIT.NOT_CONFIGURED) return { connected: false, account: null, state: "unknown", upToDate: null, reason: "no-key", detail: e.message, procedure: `${SETUP}#key` };
    throw e;
  }
  let p;
  try {
    p = await place();
  } catch (e) {
    // `connected` says the key is readable here, as every clock module answers it: what the
    // provider made of it is the reason.
    const refused = e?.status === 401 || e?.permission;
    return { connected: true, account: null, state: "unknown", upToDate: null, reason: refused ? "refused" : "unreachable", detail: e?.message || String(e), ...(refused ? { procedure: `${SETUP}#key` } : {}) };
  }
  // What the key may do is read too, never supposed (19/11/2026): `missing` names the sets to add
  // to the key, with `rightsProcedure`, beside whatever the clock's own state says.
  const rights = await keyReadiness(account(), KEY_RIGHTS, `${SETUP}#rights`);
  const held = { missing: rights.missing, untried: rights.untried, rightsRead: rights.rightsRead, ...(rights.rightsNote ? { rightsNote: rights.rightsNote } : {}), ...(rights.missing.length ? { rightsProcedure: `${SETUP}#rights` } : {}) };
  // Rule 9: a clock that is not there mails nobody. Said, with what sets its channel.
  if (!p.project) return { connected: true, account: p.organizationId, state: "absent", upToDate: null, reason: "absent", procedure: `${SETUP}#setup`, alert: "missing", ...held };
  if (!p.region || !REGIONS.includes(p.region)) {
    return { connected: true, account: p.organizationId, state: "unknown", upToDate: null, reason: "no-account", detail: `The clock's Project (${clockProject()}) does not say which region the clock lives in.`, procedure: `${SETUP}#region` };
  }
  let states;
  const code = await harnessCode();
  try {
    states = await stood(await definitions({ region: p.region, projectId: p.project.id }), code);
  } catch (e) {
    const refused = e?.status === 401 || e?.permission;
    return { connected: true, account: p.organizationId, state: "unknown", upToDate: null, reason: refused ? "refused" : "unreachable", detail: e?.message || String(e), ...(refused ? { procedure: `${SETUP}#key` } : {}) };
  }
  const ahead = states.filter((x) => x.state === "ahead").map((x) => nameOf(x.d));
  const behind = olderOnes(states);
  return {
    connected: true,
    account: p.organizationId,
    state: "deployed",
    upToDate: ahead.length === 0 && behind.length === 0,
    ...(ahead.length ? { reason: "ahead", ahead, procedure: `${SETUP}#versions` } : behind.length ? { reason: "behind", behind } : {}),
    codeVersion: code.version,
    region: p.region,
    // Where the alerts go: addresses, never a key. Left out when it could not be read.
    ...(await alertStanding({ region: p.region, projectId: p.project.id })),
    ...held,
  };
}

export async function limits() {
  return {
    plan: "pay-as-you-go",
    checked: meta.costs.checked,
    model: "triggers",
    minIntervalSeconds: meta.minIntervalSeconds,
    perRun: { ...PER_RUN },
    // A route answers within this, or its run fails: a task that works longer answers at once.
    callSeconds: CALL_SECONDS,
    triggers: { max: 1000, perJob: true },
    monthly: "the account's monthly allowance (200 000 vCPU-s and 400 000 GB-s), shared with what the account hosts at Scaleway",
    delays: "a scheduled run starts within ten minutes of its time (the provider's written commitment)",
    sources: ["https://www.scaleway.com/en/docs/serverless-jobs/reference-content/jobs-limitations/", "https://www.scaleway.com/en/serverless-jobs/sla/", "https://www.scaleway.com/en/pricing/serverless/"],
  };
}

// ── the clock's alert channel (rule 9) ──────────────────────────────────────
/** The key an email service's alerts are sent with: its name on the clock and its value, read where
 *  this harness keeps it, as the service's module declares both (S29, alert-key.mjs). */
async function readEmailKey(provider) {
  const sender = await alertKeyOf(provider);
  if (!sender) return { name: emailKeyName(provider), value: null, state: "missing" };
  return { name: sender.name, ...readOther(sender.secret, sender.secret.field) };
}

/** The clock's alert channel, as the clock keeps it: {state: "missing"} when a read that
 *  succeeded found none; {state: "set", channel}; {state: "unread", why} when it is there and
 *  what it holds could not be read from here (a key that may not read a secret's value, or a
 *  content that is not a channel): never taken for "missing" (rule 4). */
async function channelNow(at) {
  const secret = await secretNamed(at, ALERT_SECRET);
  if (!secret) return { state: "missing" };
  let text;
  try {
    text = await api().readSecret(at.region, secret.id);
  } catch (e) {
    if (e?.permission) return { state: "unread", why: "the account's key may not read what a secret holds" };
    throw e;
  }
  let c = null;
  try {
    c = JSON.parse(text ?? "");
  } catch {
    c = null;
  }
  if (!c || typeof c !== "object" || typeof c.recipient !== "string" || !c.recipient || typeof c.senderEmail !== "string" || !c.senderEmail) {
    return { state: "unread", why: "what the clock keeps as its alert channel is not one" };
  }
  const fields = c.fields && typeof c.fields === "object" && !Array.isArray(c.fields) && Object.values(c.fields).every((v) => typeof v === "string") ? c.fields : null;
  const delivery = c.delivery && typeof c.delivery === "object" && !Array.isArray(c.delivery) ? c.delivery : null;
  return { state: "set", channel: { recipient: c.recipient, senderEmail: c.senderEmail, senderName: typeof c.senderName === "string" && c.senderName ? c.senderName : "Hypervibe", ...(typeof c.emailProvider === "string" && c.emailProvider ? { emailProvider: c.emailProvider } : {}), ...(ALERT_LANGUAGES.includes(c.lang) ? { lang: c.lang } : {}), ...(fields ? { fields } : {}), ...(delivery ? { delivery } : {}) } };
}

/** The channel as the clock keeps it: what was given, over what the clock already had. A channel
 *  takes both addresses the first time; afterwards one of them, the email service, or the
 *  language the alerts are written in (`lang`, amended on 23/10/2026), changes alone. A channel
 *  that names no language keeps naming none: its alerts are written in the contract's first. */
function alertOf(given, before) {
  const recipient = given.recipient ?? before?.recipient;
  const senderEmail = given.senderEmail ?? before?.senderEmail;
  if (!recipient || !senderEmail) {
    throw new ProviderError(EXIT.ERROR, "This clock has no alert channel yet: it takes both addresses, the one that receives the alerts and the one they are sent from. Nothing was set.", { procedure: `${SETUP}#alerts` });
  }
  if (given.lang !== undefined && !ALERT_LANGUAGES.includes(given.lang)) {
    throw new ProviderError(EXIT.ERROR, `The clock's alerts are written in ${ALERT_LANGUAGES.join(" or ")}, not "${given.lang}". Nothing was set.`, { procedure: `${SETUP}#alerts` });
  }
  const provider = given.emailProvider ?? before?.emailProvider;
  const lang = given.lang ?? before?.lang;
  // What the service asks for beyond the message (C1, 27/11/2026): given with the channel, kept
  // while the service stays the same one.
  const fields = given.fields ?? (given.emailProvider && given.emailProvider !== before?.emailProvider ? undefined : before?.fields);
  return { recipient, senderEmail, senderName: given.senderName ?? before?.senderName ?? "Hypervibe", ...(provider ? { emailProvider: provider } : {}), ...(lang ? { lang } : {}), ...(fields ? { fields } : {}), ...(before?.delivery && provider === before?.emailProvider ? { delivery: before.delivery } : {}) };
}

/** Whether the clock holds the key of ONE email service. */
const emailKeyHeld = async (at, provider) => Boolean(await secretNamed(at, emailKeyName(provider)));

/** The key the clock's emails leave with, for an answer: "present", the key of the service the
 *  channel names (or of any, when it names none); "other-service", the clock holds another
 *  service's key only, and its emails leave through that one for lack of the right one (the
 *  clock's code falls back rather than drop an alert); "missing", no email can leave. */
async function emailKeyStanding(at, provider) {
  if (provider && (await emailKeyHeld(at, provider))) return "present";
  for (const other of EMAIL_PROVIDERS) if (other !== provider && (await emailKeyHeld(at, other))) return provider ? "other-service" : "present";
  return "missing";
}

/** Where the clock's alerts stand, for an answer: the channel (addresses, never a key) when it
 *  can be read, and whether the clock holds the key its emails are sent with. Nothing at all
 *  when it could not be read: never "missing" (rule 4). */
async function alertStanding(at) {
  try {
    const now = await channelNow(at);
    if (now.state === "missing") return { alert: "missing" };
    const provider = now.state === "set" ? now.channel.emailProvider ?? null : null;
    const key = await emailKeyStanding(at, provider);
    return {
      alert: "set",
      // The language the alerts are written in, with the addresses: the contract's first when
      // the channel names none.
      ...(now.state === "set" ? { channel: { recipient: now.channel.recipient, senderEmail: now.channel.senderEmail, emailProvider: provider, lang: now.channel.lang ?? ALERT_LANGUAGES[0] } } : { channelUnread: now.why }),
      alertKey: key,
      ...(key === "present" ? {} : { alertKeyProcedure: `${SETUP}#alerts` }),
    };
  } catch {
    return {};
  }
}

/** The channel set, changed or kept, and the key its emails are sent with put on the clock from
 *  where this harness keeps it. Every job reads both: each definition is pointed at them. Read
 *  back (rule 7). `given`: what the person gave, or nothing (the channel is only looked at). */
async function settleChannel(at, given, dryRun) {
  const before = await asked(() => channelNow(at), "Nothing was set.");
  const base = before.state === "set" ? before.channel : null;
  if (!given) {
    if (before.state === "missing") return { alert: "missing", alertKey: "no-channel", reasons: [] };
    const key = await asked(() => emailKeyStanding(at, base?.emailProvider ?? null), "Nothing was set.");
    return { alert: "kept", alertKey: key, reasons: [], ...(key === "present" ? {} : { procedure: `${SETUP}#alerts` }) };
  }
  if (before.state === "unread" && !(given.recipient && given.senderEmail)) {
    throw new ProviderError(EXIT.ERROR, `The clock's alert channel is set, and could not be read back (${before.why}): give both addresses to set it again. Nothing was set.`, { procedure: `${SETUP}#alerts` });
  }
  // With the description of how its service sends (C1, 27/11/2026), its module's.
  const channel = await withDelivery(alertOf(given, base));
  const changes = !base || JSON.stringify(channel) !== JSON.stringify(base);
  const reasons = changes ? [base || before.state === "unread" ? "the alert channel changes" : "the alert channel is set"] : [];
  const provider = channel.emailProvider ?? null;
  // What the real run would find of the key, without writing: on the clock already, or in the vault.
  if (dryRun) {
    const key = !provider ? "provider-unknown" : (await asked(() => emailKeyHeld(at, provider), "Nothing was set.")) ? "present" : (await readEmailKey(provider)).value ? "would-put" : "missing";
    return { alert: changes ? "set" : "kept", alertKey: key, reasons };
  }
  if (changes) await store(at, ALERT_SECRET, JSON.stringify(channel));
  let alertKey = "provider-unknown";
  let alertKeyScope = null;
  if (provider) {
    if (await asked(() => emailKeyHeld(at, provider), "The alert channel is set; whether the clock holds the key its emails are sent with could not be read.")) alertKey = "present";
    else {
      // A key bounded to sending from the channel's Project, where the flag is on and the service
      // makes one (alert-key.mjs, OFF until the bench): put, then the service's older ones of that
      // kind revoked; one the clock could not hold is taken back at once.
      const narrow = await boundedAlertKeyOf(provider, channel);
      if (narrow) {
        try {
          await store(at, narrow.name, narrow.value);
        } catch (e) {
          await narrow.takeBack();
          throw e;
        }
        await narrow.retireOthers().catch(() => []);
        alertKey = "put";
        alertKeyScope = "sending";
      } else {
        const r = await readEmailKey(provider);
        if (r.value) {
          await store(at, r.name, r.value);
          alertKey = "put";
        } else alertKey = r.state === "vault-closed" ? "vault-closed" : "missing";
      }
    }
  }
  const back = await asked(() => channelNow(at), "The alert channel was written, and could not be read back.");
  if (back.state === "missing" || (back.state === "set" && JSON.stringify(back.channel) !== JSON.stringify(channel))) {
    throw new ProviderError(EXIT.ERROR, "Scaleway accepted the clock's alert channel and does not show it as it was set: nothing can be said of it. Read where the clock stands (clock.mjs status) before setting it again.", { state: "unknown" });
  }
  // The clock is there, but its alerts still need the person: the sheet says what.
  const needsThePerson = ["missing", "vault-closed", "provider-unknown"].includes(alertKey);
  return { alert: changes ? "set" : "kept", alertKey, ...(alertKeyScope ? { alertKeyScope } : {}), reasons, ...(needsThePerson ? { procedure: `${SETUP}#alerts` } : {}) };
}

/** Creates the clock's Project and its alert channel, or finds them. Never erases anything. */
export async function setup({ dryRun = false, alert } = {}) {
  if (alert?.emailProvider !== undefined && !EMAIL_PROVIDERS.includes(alert.emailProvider)) {
    throw unsupported(PROVIDER, `the email service "${alert.emailProvider}"`, `${SETUP}#alerts`);
  }
  const p = await asked(place, "Nothing was set up.");
  let at;
  let state = "existing";
  const reasons = [];
  if (p.project) {
    if (!p.region || !REGIONS.includes(p.region)) {
      throw new ProviderError(EXIT.NOT_CONFIGURED, `The clock's Project (${clockProject()}) does not say which region the clock lives in: its description was changed by hand, or this Project is not the clock's. Nothing was set up.`, { reason: "no-account", procedure: `${SETUP}#region` });
    }
    at = { organizationId: p.organizationId, projectId: p.project.id, region: p.region };
  } else {
    const region = ctx.options.region ?? DEFAULT_REGION;
    if (!REGIONS.includes(region)) throw new ProviderError(EXIT.ERROR, `"${region}" is not a region this clock can live in (${REGIONS.join(", ")}). Nothing was set up.`, { procedure: `${SETUP}#region` });
    reasons.push(`the account has no ${clockProject()} Project yet`);
    // A channel takes both addresses the first time: refused before anything is made.
    if (alert) alertOf(alert, null);
    // The key must be able to run Serverless Jobs BEFORE a Project is made for them: made by a
    // key that cannot put a job in it, the Project would be left behind for nothing, and the
    // refusal would come one gesture too late (same trial). Asked on a blank run too, which says
    // what the real one would do.
    await asked(() => api().countDefinitions(region, { organizationId: p.organizationId }), "Nothing was set up.");
    if (dryRun) {
      return { state: "would-create", deployed: false, reasons: [...reasons, ...(alert ? ["the alert channel is set"] : [])], alert: alert ? "set" : "missing", region };
    }
    await asked(() => account().createProject(p.organizationId, clockProject(), describe(region)), "Nothing was set up.");
    // Read back (rule 7): the clock is there once the provider shows its Project, with its region.
    // A provider may take a moment to show what it has just made: looked at a few times.
    let back = null;
    for (let i = 0; i < 4 && !(back?.project && back.region === region); i += 1) {
      if (i) await sleep((ctx.options.pollSeconds ?? 2) * 1000);
      back = await asked(place, "The clock's Project was asked for, and could not be read back.");
    }
    if (!back.project || back.region !== region) {
      throw new ProviderError(EXIT.ERROR, `Scaleway accepted the clock's Project (${clockProject()}) and does not show it as it was asked for: nothing can be said of the clock. Read where it stands (clock.mjs status) before setting it up again.`, { state: "unknown" });
    }
    at = { organizationId: back.organizationId, projectId: back.project.id, region };
    state = "created";
  }
  const channel = await settleChannel(at, alert, dryRun);
  return {
    state: dryRun && channel.reasons.length ? "would-repair" : state,
    deployed: state === "created",
    ...(state === "created" ? { confirmed: true } : {}),
    reasons: [...reasons, ...channel.reasons],
    alert: channel.alert,
    alertKey: channel.alertKey,
    ...(channel.alertKeyScope ? { alertKeyScope: channel.alertKeyScope } : {}),
    ...(channel.procedure ? { procedure: channel.procedure } : {}),
    region: at.region,
  };
}

/** One definition rewritten as this harness writes it today: what it runs, its variables, and its
 *  references under the names its new code reads. The job is the one the definition says it is,
 *  at the schedule its trigger fires at. */
async function rewrite(at, d, what, code, db) {
  const env = envOf(d);
  const [trigger] = await api().listTriggers(at.region, d.id);
  const job = { ...what, schedule: trigger?.cron_config?.schedule ?? env.HV_SCHEDULE, timezone: trigger?.cron_config?.timezone ?? env.HV_TIMEZONE ?? "UTC", enabled: env.HV_ENABLED !== "false" };
  const declared = declaredSecrets(job, db);
  const wanted = wantedRefs(declared, await heldOf(at, declared));
  // The secrets first, under the names the new code reads, next to the ones the old code reads:
  // a run that starts between two of these writes finds its own.
  await setReferences(at, d.id, wanted, { removeOthers: false });
  await api().updateDefinition(at.region, d.id, { ...runs(code), environment_variables: wantedEnv(job, entryOf(job, db), code) });
  await setReferences(at, d.id, wanted);
}

/** What the definitions run (their image, their code, their variables), rewritten as this harness
 *  writes it today: a named gesture (rule 10). Never backwards: a definition a newer harness
 *  wrote is left alone, and said. */
export async function update({ dryRun = false } = {}) {
  const at = await placeOrFail("Nothing was changed.");
  const code = await harnessCode();
  const states = await asked(async () => stood(await definitions(at), code), "Nothing was changed.");
  const older = states.filter((x) => LATE[x.state]);
  const ahead = states.filter((x) => x.state === "ahead").map((x) => nameOf(x.d));
  const reasons = olderOnes(states);
  const leftAlone = ahead.length ? { ahead } : {};
  if (dryRun || !older.length) return { behind: older.length > 0, updated: false, reasons, ...leftAlone };
  const db = await databases();
  // A definition that no longer says what its job is cannot be written again from itself: said,
  // and left as it is (registering the job again writes it).
  const unreadable = [];
  for (const x of older) {
    const what = described(x.d, db);
    if (!what || (await refusal(what, db))) {
      unreadable.push(nameOf(x.d));
      continue;
    }
    await asked(() => rewrite(at, x.d, what, code, db), "The definitions before this one were updated, the others were not.");
  }
  // A channel of before the descriptions (C1, 27/11/2026) is converted on the way: its module's
  // description of how its service sends is written with it. The clock's code still reads such a
  // channel; this only spares it the old way.
  let channelDescribed = false;
  const kept = await channelNow(at).catch(() => null);
  if (kept?.state === "set" && kept.channel.emailProvider && !kept.channel.delivery) {
    const described = await withDelivery(kept.channel);
    if (described.delivery) {
      await asked(() => store(at, ALERT_SECRET, JSON.stringify(described)), "The definitions were rewritten; the alert channel was not described.");
      channelDescribed = true;
    }
  }
  const back = await asked(async () => stood(await definitions(at), code), "The definitions were rewritten, and could not be read back.");
  const still = back.filter((x) => LATE[x.state]).map((x) => nameOf(x.d));
  const unshown = still.filter((name) => !unreadable.includes(name));
  return {
    behind: true,
    updated: still.length < older.length,
    confirmed: still.length === 0,
    reasons,
    ...(channelDescribed ? { channelDescribed: true } : {}),
    ...(unshown.length ? { reason: `the provider still shows the earlier version on ${unshown.join(", ")}` } : {}),
    // Left as they are: the sheet says the way out (remove, then register again).
    ...(unreadable.length ? { unreadable, procedure: `${SETUP}#versions` } : {}),
    ...leftAlone,
  };
}

export async function jobs({ project } = {}) {
  const at = await placeOrFail("Nothing was read.");
  const list = (await asked(() => definitions(at), "Nothing was read.")).filter((d) => !project || envOf(d).HV_PROJECT === project);
  const db = await databases();
  const code = await harnessCode();
  const out = [];
  // What the clock holds of each secret, read once per secret.
  const held = new Map();
  for (const d of list) {
    const triggers = await asked(() => api().listTriggers(at.region, d.id), "Nothing was read.");
    // What a job reads of the secrets it declares. What could not be read is said so, never
    // taken for "nothing is missing" (rule 4).
    const what = described(d, db);
    let reading;
    try {
      reading = { held: await heldOf(at, what ? declaredSecrets(what, db) : [], held), references: await api().listSecretRefs(at.region, d.id) };
    } catch {
      reading = { unread: true };
    }
    const job = toJob(d, triggers, reading, db);
    // A job whose definition was changed at the provider no longer runs what the harness wrote:
    // never said confirmed (rule 12: nothing changed by hand is what the clock is said to run).
    const altered = job.confirmed && standing(await carried(d), code) === "altered";
    out.push(altered ? { ...job, confirmed: false, why: "what it runs was changed at the provider, outside the harness: clock.mjs update writes it again" } : job);
  }
  return out;
}

export async function register(job, { dryRun = false } = {}) {
  const gaps = scheduleGaps(job.schedule);
  if (gaps.problem) throw new ProviderError(EXIT.ERROR, `This schedule cannot be read (${gaps.problem}): nothing was registered, a task the clock cannot read would never run.`);
  if (gaps.min !== null && gaps.min < meta.minIntervalSeconds) throw unsupported(PROVIDER, "a step shorter than a minute", `${SETUP}#interval`);
  const db = await databases();
  const refused = await refusal(job, db);
  if (refused) throw refused;
  const at = await placeOrFail("Nothing was registered.");
  const code = await harnessCode();
  const states = await asked(async () => stood(await definitions(at), code), "Nothing was registered.");
  const list = states.map((x) => x.d);
  const existing = find(list, job);
  const mine = existing ? states.find((x) => x.d === existing) : null;
  if (mine?.state === "ahead") throw aheadError(mine, code, "Nothing was registered.");
  if (existing && (envOf(existing).HV_KIND ?? "route") !== job.kind) {
    throw new ProviderError(EXIT.ERROR, `The project ${job.project ?? "(account)"} already has a job named ${job.task} of another kind: choose another task name. Nothing was registered.`);
  }
  const entry = entryOf(job, db);
  const env = wantedEnv(job, entry, code);
  const enabled = job.enabled !== false;
  const declared = declaredSecrets(job, db);
  const held = await asked(() => heldOf(at, declared), "Nothing was registered.");
  // What the vault can give of a module's keys counts as held at blank: the real run puts it.
  // And a key its module issues, when this harness can ask for it.
  const reachable = (s) => Boolean(held.get(storeOf(s))) || (dryRun && ((Boolean(s.from) && Boolean(readOther(s.from.secret, s.from.field).value)) || (Boolean(s.issued) && typeof ctx.accessOf === "function")));
  // What the person should hear with a registration: the clock's jobs that run what an earlier
  // version of the harness wrote (this registration changes nothing of what they run).
  const behind = olderOnes(states);
  // Rule 9: whether a failure of this job has an address to go to, and a key to be sent with.
  const alertSaid = () => {
    if (!held.get(ALERT_SECRET)) return { alert: "missing" };
    return EMAIL_PROVIDERS.some((p) => held.get(emailKeyName(p))) ? { alert: "set" } : { alert: "set", alertKey: "missing", alertKeyProcedure: `${SETUP}#alerts` };
  };
  const extra = () => ({ ...alertSaid(), missingSecrets: declared.filter((s) => s.required && !reachable(s)).map((s) => s.name), ...(behind.length ? { behind } : {}) });
  const sameTrigger = (fired) => !enabled || (fired[0]?.cron_config?.schedule === env.HV_SCHEDULE && (fired[0]?.cron_config?.timezone ?? "UTC") === env.HV_TIMEZONE);
  let triggers = null;
  let references = null;
  const unchanged = { registered: true, confirmed: true, unchanged: true, job, replaced: true };
  /** As it is wanted already: its one trigger at this schedule, and each secret it declares read
   *  at the version the clock holds now. */
  const settled = () => toJob(existing, triggers, { held, references }, db).confirmed && sameTrigger(triggers);
  if (existing) {
    triggers = await asked(() => api().listTriggers(at.region, existing.id), "Nothing was registered.");
    references = await asked(() => api().listSecretRefs(at.region, existing.id), "Nothing was registered.");
    // A job that runs what an earlier version wrote is changed by `update` first (rule 10: a
    // registration never brings what a job runs up to date on the way, and never writes over it).
    // The very same job registered again changes nothing, as on any clock: `behind` says the rest.
    if (mine.state !== "current") {
      const was = described(existing, db);
      // One that no longer says what it is cannot be written again from itself either: the way
      // out is to remove it, then register it.
      if (!was || (await refusal(was, db))) {
        throw new ProviderError(EXIT.ERROR, `The job ${where(job)} ${LATE[mine.state]}, and no longer says what it is: remove it (clock.mjs unregister), then register it again. Nothing was registered.`, { reason: "unreadable", procedure: `${SETUP}#versions` });
      }
      const its = envOf(existing);
      const as = { ...was, schedule: triggers[0]?.cron_config?.schedule ?? its.HV_SCHEDULE, timezone: triggers[0]?.cron_config?.timezone ?? its.HV_TIMEZONE ?? "UTC", enabled: its.HV_ENABLED !== "false" };
      if (mine.state === "behind" && settled() && JSON.stringify(entryOf(as, db)) === JSON.stringify(entry) && as.enabled === enabled) return { ...unchanged, ...extra() };
      throw new ProviderError(
        EXIT.ERROR,
        `The job ${where(job)} ${LATE[mine.state]}: bring the clock up to date first (clock.mjs update, a gesture you confirm), then register it again. Nothing was registered.`,
        { reason: "behind", procedure: `${SETUP}#versions` },
      );
    }
  }
  // The keys a module's job needs and the clock does not hold, from where this harness keeps
  // them: once every refusal is behind, never at blank, and before the job is said unchanged (a
  // job registered while the vault was closed gets its key at the next registration).
  const keys = dryRun ? { put: [], vaultClosed: false } : await asked(() => putModuleKeys(at, declared, held), "Nothing was registered.");
  const vault = keys.vaultClosed ? { vault: "closed" } : {};
  // The keys the job's module issues for it and the clock does not hold: made now, under the
  // same conditions (never at blank), and taken back if the job cannot be written.
  const bringer = bringerOf(job, db);
  const toIssue = typeof ctx.accessOf === "function" ? declared.filter((s) => s.issued && !held.get(storeOf(s))).map((s) => s.name) : [];
  // At blank nothing is made: the module is asked what is there, and a refusal of its own is
  // heard now rather than at the real run.
  if (dryRun && toIssue.length) await asked(() => ofModule(() => ctx.accessOf(job, { inspect: true }), bringer), "Nothing was registered.");
  const made = dryRun ? { issued: [], expiresAt: null, written: [], discard: async () => {} } : await asked(() => issueKeys(at, job, declared, held, { mod: bringer }), "Nothing was registered.");
  const issuedSaid = { ...(made.issued.length ? { issued: made.issued, keysExpireAt: made.expiresAt } : {}), ...(made.unavailable ? { issuer: "unavailable" } : {}) };
  if (existing && settled() && sameEnv(envOf(existing), env)) return { ...unchanged, ...extra(), ...vault, ...issuedSaid };
  if (dryRun) return { registered: false, confirmed: false, dryRun: true, job, replaced: Boolean(existing), ...extra(), ...(toIssue.length ? { wouldIssue: toIssue } : {}) };

  const nothing = "The job may be half written at the provider: register it again.";
  let id = existing?.id ?? null;
  try {
    if (existing) await asked(() => api().updateDefinition(at.region, id, { environment_variables: env }), "Nothing was registered.");
    else {
      const created = await asked(
        () => api().createDefinition(at.region, { name: definitionName(job.project, job.task), project_id: at.projectId, description: `Scheduled task ${where(job)} of the Hypervibe harness. Managed by the harness, not by hand.`, ...runs(code), environment_variables: env }),
        "Nothing was registered.",
      );
      id = created?.id ?? null;
      if (!id) throw new ProviderError(EXIT.ERROR, "Scaleway accepted the job and named none: whether it exists is not known. Read the clock's jobs (clock.mjs jobs) before registering it again.", { state: "unknown" });
    }
    // The secrets before the trigger: a job is never started once without what it reads.
    await asked(() => setReferences(at, id, wantedRefs(declared, held)), nothing);
    await asked(() => setTrigger(at, id, { name: definitionName(job.project, job.task), schedule: env.HV_SCHEDULE, timezone: env.HV_TIMEZONE, enabled }), nothing);
  } catch (e) {
    // A key made for a job that could not be written is not left behind, at the provider nor
    // here; unless the job already reads it: it then stays, and the next registration finds it.
    if (!(await namedByJob(at, id, made))) await made.discard();
    throw e;
  }

  // Read back (rule 7): registered once the provider shows this very job, with its trigger, and
  // reading each secret it declares that the clock holds.
  const unread = "The job was written, and could not be read back.";
  const back = await readBack(() => api().getDefinition(at.region, id), unread);
  const firing = back ? await readBack(() => api().listTriggers(at.region, id), unread) : [];
  const reading = back ? await readBack(() => api().listSecretRefs(at.region, id), unread) : [];
  const shown = back ? toJob(back, firing, { held, references: reading }, db) : null;
  const confirmed = Boolean(shown) && sameEnv(envOf(back), env) && shown.confirmed && sameTrigger(firing);
  // The account's watch reads what each database module reads of its own consumption, with the
  // keys the clock holds: said, so that a watch with nothing to read is never taken for one.
  // A module whose keys are all made for one project gives the account's watch nothing to read with.
  const readable = (m) => {
    const all = Object.entries(m.declaration?.secrets ?? {});
    const own = all.filter(([, s]) => !s.issued);
    return (own.length > 0 || all.length === 0) && own.every(([n, s]) => !s.required || held.get(n));
  };
  const watched = job.kind === "module" && job.module.job === "usage" ? { reads: db.watched.filter(readable).map((m) => m.displayName) } : {};
  // The job reads the keys just issued: what they replaced goes, at the clock and at the provider.
  const settledKeys = confirmed && made.issued.length ? await settleIssued(at, job, made) : {};
  return {
    registered: confirmed,
    confirmed,
    job,
    replaced: Boolean(existing),
    ...(confirmed ? {} : { reason: "the provider does not show the job as it was written: read the clock's jobs (clock.mjs jobs), and register it again" }),
    ...extra(),
    secretsChecked: true,
    ...(keys.put.length ? { secretsPut: keys.put } : {}),
    ...(keys.vaultClosed ? { vault: "closed" } : {}),
    ...issuedSaid,
    ...(settledKeys.retireLeft ? { retireLeft: settledKeys.retireLeft } : {}),
    ...watched,
  };
}

/**
 * The keys a job's module issued for it, made again (rule 3): a new key next to the one in
 * service, written on the clock, the job pointed at it and read back (rule 7), and only then the
 * versions it replaced and the key it replaces go. When the job cannot be pointed at the new key,
 * everything is put back as it was, and the new key is taken back.
 */
export async function renewKeys(designated) {
  const at = await placeOrFail("Nothing was changed.");
  const code = await harnessCode();
  const db = await databases();
  const d = find(await asked(() => definitions(at), "Nothing was changed."), designated);
  if (!d) throw new ProviderError(EXIT.NOT_FOUND, `The clock carries no job ${where(designated)}. Nothing was changed.`);
  const what = described(d, db);
  const declared = what ? declaredSecrets(what, db) : [];
  if (!declared.some((s) => s.issued)) throw unsupported(PROVIDER, "renewKeys (this job reads no key its module issues)", `${SETUP}#secret`);
  // A job an earlier version wrote reads its secrets under other names: brought up to date first.
  const state = standing(await carried(d), code);
  if (state !== "current") throw new ProviderError(EXIT.ERROR, `The job ${where(designated)} ${LATE[state] ?? "runs what a newer harness wrote"}: bring the clock up to date first (clock.mjs update), then renew its keys. Nothing was changed.`, { reason: state === "ahead" ? "ahead" : "behind", procedure: `${SETUP}#versions` });
  if (typeof ctx.accessOf !== "function") throw new ProviderError(EXIT.NOT_CONFIGURED, "This harness has no way to ask the job's module for a key: nothing was changed.");
  const before = await asked(() => heldOf(at, declared), "Nothing was changed.");
  const held = new Map(before);
  const made = await asked(() => issueKeys(at, what, declared, held, { all: true, mod: bringerOf(what, db) }), "Nothing was changed.");
  if (made.unavailable) throw new ProviderError(EXIT.ERROR, "The module that brings this job issued no key: nothing was changed.");
  try {
    await asked(() => setReferences(at, d.id, wantedRefs(declared, held)), "");
  } catch (e) {
    // Back to what the job read: its references first. What this call wrote goes, and the new key
    // is taken back, only once no reference names it.
    await setReferences(at, d.id, wantedRefs(declared, before)).catch(() => {});
    const half = await namedByJob(at, d.id, made);
    if (!half) await made.discard();
    e.message = `${String(e.message).trim()} ${half ? "The job could not be pointed at its new key, nor back at the one it read: it may read half of each. Both keys were left in place: renew its keys again (clock.mjs renew-keys)." : "The job reads the key it read before, and the new one was taken back: nothing was changed."}`;
    throw e;
  }
  const unread = "The job was pointed at its new key, and could not be read back.";
  const back = await readBack(() => api().getDefinition(at.region, d.id), unread);
  const triggers = back ? await readBack(() => api().listTriggers(at.region, d.id), unread) : [];
  const references = back ? await readBack(() => api().listSecretRefs(at.region, d.id), unread) : [];
  const confirmed = Boolean(back) && toJob(back, triggers, { held, references }, db).confirmed;
  // Only a job seen reading its new key lets the old one go.
  const settledKeys = confirmed ? await settleIssued(at, what, made) : { retired: 0 };
  return {
    renewed: made.issued,
    keysExpireAt: made.expiresAt,
    retired: settledKeys.retired,
    confirmed,
    ...(confirmed ? {} : { reason: "the provider does not show the job reading its new key: read the clock's jobs (clock.mjs jobs); the key in service before was left in place" }),
    ...(settledKeys.retireLeft ? { retireLeft: settledKeys.retireLeft } : {}),
  };
}

export async function unregister(designated) {
  const at = await placeOrFail("Nothing was removed.");
  const d = find(await asked(() => definitions(at), "Nothing was removed."), designated);
  if (!d) return { removed: false };
  const db = await databases();
  const what = described(d, db);
  const nothing = "The job may be half removed at the provider: remove it again.";
  // Its trigger first: a job being taken apart must not start.
  for (const t of await asked(() => api().listTriggers(at.region, d.id), "Nothing was removed.")) await asked(() => api().deleteTrigger(at.region, t.id), nothing);
  for (const r of await asked(() => api().listSecretRefs(at.region, d.id), nothing)) await asked(() => api().deleteSecretRef(at.region, r.secret_id), nothing);
  await asked(() => api().deleteDefinition(at.region, d.id), nothing);
  let back;
  try {
    back = await api().getDefinition(at.region, d.id);
  } catch (e) {
    return { removed: true, confirmed: false, reason: `the job was removed, and the provider could not be read back (${e?.message || e})` };
  }
  if (back !== null) return { removed: true, confirmed: false, reason: "the provider still shows the job: remove it again" };
  // A module's key that no job reads any more leaves the clock with the last job that read it
  // (rule 3: the clock holds no key it has no use for). A project's own secret is the facade's
  // to remove, with the project's last route.
  const keys = what ? declaredSecrets(what, db).filter((s) => s.from || s.issued) : [];
  const keysRemoved = [];
  const valuesLeft = [];
  let nameKeptUntil = null;
  let issuedGone = false;
  if (keys.length) {
    try {
      const left = (await definitions(at)).map((x) => described(x, db)).filter(Boolean);
      for (const s of keys) {
        if (left.some((j) => declaredSecrets(j, db).some((o) => storeOf(o) === storeOf(s)))) continue;
        if (s.issued) issuedGone = true;
        const secret = await api().findSecret(at.region, { projectId: at.projectId, name: storeOf(s), path: SECRETS_PATH });
        if (!secret) continue;
        const erased = await eraseSecret(at, secret.id);
        if (!erased.valueErased) valuesLeft.push(s.name);
        nameKeptUntil = erased.nameKeptUntil;
        keysRemoved.push(s.name);
      }
    } catch (e) {
      return { removed: true, confirmed: true, keysLeft: keys.map((s) => s.name).filter((n) => !keysRemoved.includes(n)), reason: `the job is removed; whether a key it read still serves another job could not be read (${e?.message || e})` };
    }
  }
  // A key its module issued for this job serves nothing any more: the module removes it, with its
  // bearer (what the job wrote with it stays where it is). Said when it could not: the job is gone.
  let access = {};
  if (issuedGone && typeof ctx.accessOf === "function") {
    try {
      await ctx.accessOf(what, { remove: true });
      access = { accessRemoved: true };
    } catch (e) {
      access = { accessRemoved: false, accessLeft: `the key its module issued for it was not removed at the provider (${e?.message || e})` };
    }
  }
  const erasure = keysRemoved.length ? { valuesErased: valuesLeft.length === 0, ...(valuesLeft.length ? { valuesLeft } : {}), namesKeptUntil: nameKeptUntil } : {};
  return { removed: true, confirmed: true, ...(keysRemoved.length ? { keysRemoved } : {}), ...erasure, ...access };
}

/** Whether a name is one this clock keeps a secret under: a project's own (rule 6), or a key a
 *  module's job declares. */
async function keptName(name) {
  if (/^CRON_SECRET_[A-Z0-9_]+$/.test(String(name ?? ""))) return true;
  // The key the clock's emails are sent with: put by setup from the vault, or by hand.
  if (EMAIL_PROVIDERS.map(emailKeyName).includes(String(name))) return true;
  // A key a module declares and takes from its own credential. One it ISSUES is never put by hand.
  return (await databases()).shipped.some((m) => Object.entries(m.declaration?.secrets ?? {}).some(([n, s]) => n === String(name) && !s.issued));
}

/** A value put as a secret's newest version, and every reference to that secret pointed at it:
 *  only then do the old versions go. Returns how many definitions now read it. */
async function rotate(at, name, value, list) {
  const w = await asked(() => writeSecret(at, name, value), "Nothing was written.");
  let references = 0;
  for (const d of list) {
    const refs = await asked(() => api().listSecretRefs(at.region, d.id), "The new value is written, and some jobs still read the previous one: put the secret again.");
    for (const r of refs.filter((x) => x.secret_manager_id === w.id)) {
      if (String(r.secret_manager_version) !== String(w.revision)) {
        await asked(() => api().updateSecretRef(at.region, r.secret_id, { revision: w.revision, envVar: r.env_var?.name }), "The new value is written, and some jobs still read the previous one: put the secret again.");
      }
      references += 1;
    }
  }
  // The old versions go last: until every job reads the new one, they are what the jobs read.
  for (const v of w.before) if (!["deleted", "scheduled_for_deletion"].includes(v.status)) await asked(() => api().deleteVersion(at.region, w.id, v.revision), "The new value is in place; a previous version could not be removed.");
  return { id: w.id, revision: w.revision, replaced: w.before.some((v) => v.status === "enabled"), references };
}

/** A value kept as a secret of the clock and read by every job that declares it. A rotation
 *  reaches every job that reads it: the new version is written, every reference is pointed at
 *  it, and only then do the old versions go. A job that declares it and did not read it yet (the
 *  secret arrived after the job) is pointed at it too. {replaced, references}. */
async function store(at, name, value) {
  const list = await asked(() => definitions(at), "Nothing was written.");
  const db = await databases();
  const r = await rotate(at, name, value, list);
  // The jobs that declare this secret and had no reference to it yet.
  let references = r.references;
  for (const d of list) {
    const what = described(d, db);
    if (!what || runnerOf(d) < RUNNER || !declaredSecrets(what, db).some((s) => s.name === name)) continue;
    const refs = await asked(() => api().listSecretRefs(at.region, d.id), "The new value is written, and some jobs do not read it yet: put the secret again.");
    if (refs.some((x) => x.secret_manager_id === r.id)) continue;
    await asked(() => api().createSecretRef(at.region, d.id, { secretId: r.id, revision: r.revision, envVar: name }), "The new value is written, and some jobs do not read it yet: put the secret again.");
    references += 1;
  }
  return { replaced: r.replaced, references };
}

/** A secret of the clock, in its own Project. The value comes from the calling process (rule 2).
 *  The alert channel is not put this way: it is set, whole, by setup. */
export async function putSecret(name, value) {
  if (name === ALERT_SECRET) throw unsupported(PROVIDER, "putSecret (the alert channel)", `${SETUP}#alerts`);
  if (!(await keptName(name))) throw unsupported(PROVIDER, `putSecret (${name})`, `${SETUP}#secret`);
  // An empty value would be kept as the secret, and every run that reads it would stop on it.
  if (typeof value !== "string" || !value) throw new ProviderError(EXIT.ERROR, `No value was given for ${name}: nothing was written.`);
  const at = await placeOrFail("Nothing was written.");
  const r = await store(at, name, value);
  return { put: true, replaced: r.replaced, name, references: r.references };
}

/** How long the provider keeps a deleted secret's NAME, restorable (its values are gone for good). */
const SECRET_NAME_KEPT_DAYS = 7;

/** A secret leaves for good: its versions first, whose deletion is final (the value is erased),
 *  then the secret, which the provider keeps a week under its name, restorable but empty. Said in
 *  the answer, never "removed" alone: 8 secrets were seen "scheduled for deletion" and
 *  restorable after a removal that answered removed: true (29/11/2026). */
async function eraseSecret(at, secretId) {
  let valueErased = true;
  try {
    for (const v of await api().listVersions(at.region, secretId)) await api().deleteVersion(at.region, secretId, v.revision);
  } catch {
    valueErased = false;
  }
  await api().deleteSecret(at.region, secretId);
  return { valueErased, nameKeptUntil: new Date(Date.now() + SECRET_NAME_KEPT_DAYS * 86_400_000).toISOString().slice(0, 10) };
}

/** A secret leaves the clock: a project's with the project (rule 6). */
export async function removeSecret(name) {
  const at = await placeOrFail("Nothing was removed.");
  const secret = await asked(() => api().findSecret(at.region, { projectId: at.projectId, name, path: SECRETS_PATH }), "Nothing was removed.");
  if (!secret) return { removed: false };
  for (const d of await asked(() => definitions(at), "Nothing was removed.")) {
    for (const r of await asked(() => api().listSecretRefs(at.region, d.id), "Nothing was removed.")) {
      if (r.secret_manager_id === secret.id) await asked(() => api().deleteSecretRef(at.region, r.secret_id), "Nothing more was removed.");
    }
  }
  const erased = await asked(() => eraseSecret(at, secret.id), "The jobs no longer read the secret, which is still there: remove it again.");
  return { removed: true, ...erased };
}

/** The whole clock leaves this account (optional verb, added on 29/11/2026: a clock left for another one
 *  kept in its Project the account's own jobs, its secrets and the watch's
 *  key, with no command to take them away). Refused while a project still has a job here, named:
 *  those move first (clock.mjs jobs / unregister --former). `dryRun`: what would go, nothing removed.
 *  The values of the secrets are erased for good; their names stay a week at the provider. */
export async function retire({ dryRun = false } = {}) {
  const nothing = "Nothing was removed.";
  let at;
  try {
    at = await placeOrFail(nothing);
  } catch (e) {
    if (e?.reason === "absent") return { retired: false, absent: true };
    throw e;
  }
  const defs = await asked(() => api().listDefinitions(at.region, { projectId: at.projectId }), nothing);
  const projects = [...new Set(defs.map((d) => envOf(d).HV_PROJECT).filter((p) => typeof p === "string" && p))].sort();
  if (projects.length) {
    throw new ProviderError(EXIT.ERROR, `This clock still runs jobs of ${projects.length > 1 ? "the projects" : "the project"} ${projects.join(", ")}: register them on the new clock, then remove them from this one (clock.mjs jobs / unregister --former), before the clock itself goes. ${nothing}`, { reason: "in-use", projects });
  }
  const secrets = await asked(() => api().listSecrets(at.region, { projectId: at.projectId }), nothing);
  const removes = { jobs: defs.map((d) => d.name).sort(), secrets: secrets.map((s) => s.name).sort(), watchKey: true, project: clockProject() };
  // The account's watch goes with the clock: what it watched is said, before and after, so that
  // nobody loses the alert on a quota without knowing it (decision of 01/12/2026).
  const db = await databases();
  const watching = defs.map((d) => described(d, db)).some((j) => j?.kind === "module" && j.module?.job === "usage");
  const watchGone = watching
    ? { watchGone: { databases: db.watched.map((m) => m.displayName), say: "The account's quota watch goes with this clock: what it watched is no longer watched, unless the clock in use carries its own watch (clock.mjs status says it; /quotas registers it)." } }
    : {};
  if (dryRun) return { retired: false, dryRun: true, removes, ...watchGone };
  const left = [];
  for (const d of defs) {
    try {
      for (const tr of await api().listTriggers(at.region, d.id)) await api().deleteTrigger(at.region, tr.id);
      for (const r of await api().listSecretRefs(at.region, d.id)) await api().deleteSecretRef(at.region, r.secret_id);
      await api().deleteDefinition(at.region, d.id);
    } catch (e) {
      left.push(`the job ${d.name} (${e?.message || e})`);
    }
  }
  const valuesLeft = [];
  let namesKeptUntil = null;
  for (const s of secrets) {
    try {
      const erased = await eraseSecret(at, s.id);
      if (!erased.valueErased) valuesLeft.push(s.name);
      namesKeptUntil = erased.nameKeptUntil;
    } catch (e) {
      left.push(`the secret ${s.name} (${e?.message || e})`);
    }
  }
  try {
    await removeWatchAccess();
  } catch (e) {
    left.push(`the watch's key (${e?.message || e})`);
  }
  let projectRemoved = false;
  if (!left.length) {
    try {
      await account().deleteProject(at.projectId);
      projectRemoved = true;
    } catch (e) {
      left.push(`the Project ${clockProject()} (${e?.message || e}): remove it in the console, once empty`);
    }
  }
  return {
    retired: projectRemoved,
    removes,
    ...watchGone,
    ...(secrets.length ? { valuesErased: valuesLeft.length === 0, ...(valuesLeft.length ? { valuesLeft } : {}), namesKeptUntil } : {}),
    ...(left.length ? { left } : {}),
  };
}

/** The keys the clock's jobs declare that come from a module's credential, and the key the
 *  clock's alerts are sent with, put AGAIN from where this harness keeps them: a key renewed in
 *  the vault reaches the clock, and every job that reads it. A project's own secret is the
 *  project's: putSecret. */
export async function refreshSecrets() {
  const at = await placeOrFail("Nothing was written.");
  const list = await asked(() => definitions(at), "Nothing was written.");
  const db = await databases();
  const wanted = new Map();
  for (const d of list) {
    const what = described(d, db);
    for (const s of what ? declaredSecrets(what, db) : []) if (s.from && !wanted.has(s.name)) wanted.set(s.name, s);
  }
  // The key of the alert channel's email service, when the channel names one.
  const channel = await asked(() => channelNow(at), "Nothing was written.");
  const provider = channel.state === "set" ? channel.channel.emailProvider ?? null : null;
  // Its name and where this harness keeps it, as the service's module declares them (S29).
  const sender = provider && EMAIL_PROVIDERS.includes(provider) ? await alertKeyOf(provider) : null;
  if (sender) wanted.set(sender.name, { name: sender.name, required: true, from: { secret: sender.secret, field: sender.secret.field } });
  const put = [];
  const missing = [];
  let vaultClosed = false;
  for (const s of wanted.values()) {
    const r = readOther(s.from.secret, s.from.field);
    if (r.state === "vault-closed") vaultClosed = true;
    if (!r.value) {
      if (s.required) missing.push(s.name);
      continue;
    }
    await putSecret(s.name, r.value);
    put.push(s.name);
  }
  return { put, missing, ...(vaultClosed ? { vault: "closed" } : {}) };
}

/** The clock, as watch/clock-pulse.mjs reads it: its definitions, its latest runs, and for each
 *  job its own last run and its triggers. The watch makes the same reads, with its own key. */
function portOf(at) {
  return {
    definitions: () => api().listDefinitions(at.region, { projectId: at.projectId }),
    latestRuns: () => api().listRuns(at.region, { projectId: at.projectId, limit: 100 }),
    lastRunOf: async (definitionId) => (await api().listRuns(at.region, { definitionId, limit: 1 }))[0] ?? null,
    triggersOf: (definitionId) => api().listTriggers(at.region, definitionId),
  };
}

/** Rule 1: the runs the provider started, read at the provider. The clock's pulse is its most
 *  frequent job's: "silent" when that job should have run and did not, within its longest gap plus
 *  what the provider allows itself; "idle" when nothing was due yet (no job awake, or the most
 *  frequent one written too recently to have run); "unknown" when it could not be read. `late`:
 *  every job awake whose own last run, or first, is overdue (each trigger fires or is lost by
 *  itself). A run does not say what started it: one started by hand counts as a run of its job.
 *  Worked out in watch/clock-pulse.mjs, which the watch ships: both say the same. */
export async function lastRuns({ since } = {}) {
  const from = since === undefined ? null : Date.parse(String(since));
  if (from !== null && !Number.isFinite(from)) throw new ProviderError(EXIT.ERROR, `"${since}" is not a date (since: an ISO date). Nothing was read.`);
  let at;
  try {
    at = await placeOrFail("Nothing was read.");
  } catch (e) {
    if (e?.code === EXIT.NOT_CONFIGURED) throw e;
    return { runs: [], everySeconds: null, alertAfterSeconds: null, source: PROVIDER, state: "unknown", reason: e?.message || String(e) };
  }
  return (await observe(portOf(at), { scheduleGaps, now: Date.now(), since: from })).reading;
}

/** One run now, started by the provider's API and followed to its end (rule 11): the answer says
 *  how the job went, in the job's own few words (its verdict), never in what a site or a provider
 *  answered it; a run the provider could not start is said as such. */
export async function trigger(designated) {
  const at = await placeOrFail("Nothing was started.");
  const d = find(await asked(() => definitions(at), "Nothing was started."), designated);
  if (!d) throw new ProviderError(EXIT.NOT_FOUND, `The clock carries no job ${where(designated)}. Nothing was started.`);
  const [started] = await asked(() => api().start(at.region, d.id), "");
  const startedAt = started.created_at ?? new Date().toISOString();
  let run = started;
  const times = ctx.options.pollTimes ?? 120;
  for (let i = 0; i < times && outcome(run?.state) === null; i += 1) {
    await sleep((ctx.options.pollSeconds ?? 5) * 1000);
    run = (await asked(() => api().getRun(at.region, started.id), "The run was started; its end could not be read.")) ?? run;
  }
  const ok = outcome(run?.state);
  return {
    started: true,
    at: startedAt,
    ok,
    state: run?.state ?? null,
    ...(run?.exit_code !== undefined && run?.exit_code !== null ? { exitCode: run.exit_code } : {}),
    ...(ok === true ? {} : { reason: ok === null ? "the run has not finished yet: its end is read in the clock's last runs (clock.mjs last-runs)" : failure(run) }),
  };
}

// ── one pass of an image, outside the registry (runImage) ───────────────────
/** Where the clock keeps what a pass of an image reads while it runs: apart from the secrets of
 *  its jobs, under a path of its own, each removed when the pass ends. */
const ONCE_PATH = "/hypervibe-clock/once";
/** What a pass may be asked to last: the provider allows longer, the harness has no reason to. */
const ONCE_SECONDS_MAX = 6 * 3600;
/** What a pass the harness asks for leaves behind if this machine stops in the middle of it (a
 *  closed terminal): swept by the next pass once it is older than any pass can last. */
const ONCE_STALE_MS = 2 * ONCE_SECONDS_MAX * 1000;
/** An image designated by its digest: a registry, its path, and the digest (a name can be moved to
 *  another image, a digest cannot). */
const IMAGE_BY_DIGEST = /^[a-z0-9.-]+(?::\d+)?(?:\/[a-z0-9._-]+)+@sha256:[0-9a-f]{64}$/;
/** The seconds a run lasted, as the provider writes them ("3s", "12.5s"), or null. */
const durationOf = (run) => {
  const s = Number.parseFloat(String(run?.run_duration ?? ""));
  return Number.isFinite(s) ? s : null;
};

/** What an interrupted pass left on the clock, removed: a definition that says it is a pass, and a
 *  secret under the passes' path, once older than any pass can last. Never a job (they carry no
 *  such mark), never what another machine's pass still runs. Best effort: a pass never fails here. */
async function sweepPasses(at) {
  const old = (d) => Date.now() - Date.parse(String(d?.created_at ?? "")) > ONCE_STALE_MS;
  try {
    for (const d of await api().listDefinitions(at.region, { projectId: at.projectId })) {
      if (typeof envOf(d).HV_ONCE === "string" && !isJob(d) && old(d)) await api().deleteDefinition(at.region, d.id).catch(() => {});
    }
    for (const s of await api().listSecrets(at.region, { projectId: at.projectId, path: ONCE_PATH })) {
      if (s.path !== ONCE_PATH || !old(s)) continue;
      // Its versions first: their deletion is final, the secret's waits a week at the provider.
      for (const v of await api().listVersions(at.region, s.id).catch(() => [])) await api().deleteVersion(at.region, s.id, v.revision).catch(() => {});
      await api().deleteSecret(at.region, s.id).catch(() => {});
    }
  } catch {
    // What could not be read is swept by a later pass.
  }
}

/**
 * ONE pass of an image, now, outside the registry: a definition made for it alone, which carries no
 * job's mark (nothing that reads the clock's jobs sees it), its secrets in Secret Manager under a
 * path of their own and referenced by it alone, started once, followed to its end, then removed,
 * definition first and secrets after (each version, whose deletion is final, then the secret). A
 * secret never goes in the definition's variables: whoever may read the clock's jobs (its watch)
 * reads those. Only what fails before the pass starts is thrown; once it has started, the answer
 * says how it ended, and what could not be removed (`left`).
 */
export async function runImage({ image, command, secrets = {}, seconds, label } = {}) {
  if (!IMAGE_BY_DIGEST.test(String(image ?? ""))) throw new ProviderError(EXIT.ERROR, "An image is designated by its digest (<registry>/<path>@sha256:<64 hexadecimal digits>): a name can be moved to another image. Nothing was started.");
  if (!Array.isArray(command) || !command.length || command.some((c) => typeof c !== "string")) throw new ProviderError(EXIT.ERROR, "What the pass runs is a list of strings (command). Nothing was started.");
  // The provider rewrites $(NAME) in what a run is given (seen for real): a pass never depends on it.
  if (command.some((c) => c.includes("$("))) throw new ProviderError(EXIT.ERROR, 'What a pass runs may not hold "$(": the provider rewrites $(NAME) in it. Nothing was started.');
  const names = Object.keys(secrets ?? {});
  if (names.some((n) => !SECRET_NAME.test(n) || typeof secrets[n] !== "string" || !secrets[n])) throw new ProviderError(EXIT.ERROR, "The secrets of a pass are values under names in capitals (A-Z, 0-9, _). Nothing was started.");
  // A definition takes twenty references at most.
  if (names.length > 20) throw new ProviderError(EXIT.ERROR, "A pass reads twenty secrets at most. Nothing was started.");
  const limit = Math.floor(Number(seconds));
  if (!(limit >= 60 && limit <= ONCE_SECONDS_MAX)) throw new ProviderError(EXIT.ERROR, `A pass lasts one minute to ${ONCE_SECONDS_MAX / 3600} hours (seconds). Nothing was started.`);
  if (!NAME.test(String(label ?? "")) || String(label).length > 20) throw new ProviderError(EXIT.ERROR, "A pass is named for the person (label): a short kebab-case word. Nothing was started.");
  const at = await placeOrFail("Nothing was started.");
  await sweepPasses(at);
  const tag = randomBytes(4).toString("hex");
  const made = { definition: null, secrets: [] };
  const left = [];
  const removeAll = async () => {
    if (made.definition) await api().deleteDefinition(at.region, made.definition).catch((e) => left.push(`the definition of the pass (${e?.message || e})`));
    for (const s of made.secrets.splice(0)) {
      await api().deleteVersion(at.region, s.id, s.revision).catch(() => {});
      await api().deleteSecret(at.region, s.id).catch((e) => left.push(`its secret ${s.name} (${e?.message || e})`));
    }
    made.definition = null;
  };
  let started;
  try {
    for (const name of names) {
      const secret = await api().createSecret(at.region, { projectId: at.projectId, name: `${name}_${tag.toUpperCase()}`, path: ONCE_PATH, description: `What one pass (${label}) of the Hypervibe harness reads, removed when it ends. Managed by the harness, not by hand.` });
      made.secrets.push({ id: secret.id, revision: null, name });
      made.secrets.at(-1).revision = await api().addVersion(at.region, secret.id, secrets[name]);
    }
    const created = await api().createDefinition(at.region, {
      name: `hv-once-${label}-${tag}`,
      project_id: at.projectId,
      description: `One pass (${label}) of the Hypervibe harness, removed when it ends. Managed by the harness, not by hand.`,
      image_uri: image,
      ...SIZE,
      startup_command: [...command],
      args: [],
      job_timeout: `${limit}s`,
      retry_policy: { max_retries: 0 },
      // The mark of a pass, and nothing else: no job's mark (HV_PROJECT, HV_TASK), never a secret.
      environment_variables: { HV_ONCE: label },
    });
    made.definition = created?.id ?? null;
    if (!made.definition) throw new ProviderError(EXIT.ERROR, "Scaleway accepted the pass and named none: whether it exists is not known.", { state: "unknown" });
    for (const s of made.secrets) await api().createSecretRef(at.region, made.definition, { secretId: s.id, revision: s.revision, envVar: s.name });
    [started] = await api().start(at.region, made.definition);
  } catch (e) {
    await removeAll();
    throw said(e, `Nothing was started${left.length ? `, and some of what was made for it is still on the clock: ${left.join("; ")}` : ", and what was made for it was removed"}.`);
  }
  // Followed to its end: the time it was allowed, and the ten minutes the provider may take to
  // start a run.
  let run = started;
  let unread = null;
  const pause = (ctx.options.pollSeconds ?? 5) * 1000;
  const times = ctx.options.pollTimes ?? Math.ceil((limit + 600) / (ctx.options.pollSeconds ?? 5));
  for (let i = 0; i < times && outcome(run?.state) === null; i += 1) {
    await sleep(pause);
    try {
      run = (await api().getRun(at.region, started.id)) ?? run;
      unread = null;
    } catch (e) {
      unread = e;
    }
  }
  const ok = outcome(run?.state);
  await removeAll();
  return {
    ran: true,
    ok,
    exitCode: run?.exit_code ?? null,
    seconds: durationOf(run),
    ...(ok === true ? {} : { reason: ok === null ? (unread ? `its end could not be read at the provider (${unread.message ?? unread})` : "it had not ended in the time it was allowed") : failure(run).replace(/^the job said: /, "the pass said: ") }),
    ...(left.length ? { left } : {}),
  };
}

async function toggle(designated, enabled) {
  const at = await placeOrFail("Nothing was changed.");
  const code = await harnessCode();
  const d = find(await asked(() => definitions(at), "Nothing was changed."), designated);
  if (!d) throw new ProviderError(EXIT.NOT_FOUND, `The clock carries no job ${where(designated)}. Nothing was changed.`);
  const c = await carried(d);
  if (standing(c, code) === "ahead") throw aheadError({ d, c }, code, "Nothing was changed.");
  const env = { ...envOf(d), HV_ENABLED: enabled ? "true" : "false" };
  const nothing = "The job may be half changed at the provider: do it again.";
  // Asleep: the definition says so BEFORE its trigger goes, so that a job without a trigger is
  // never taken for a broken one. Awake: the trigger first, so that it is never said awake without.
  if (!enabled) await asked(() => api().updateDefinition(at.region, d.id, { environment_variables: env }), "Nothing was changed.");
  await asked(() => setTrigger(at, d.id, { name: definitionName(env.HV_PROJECT || null, env.HV_TASK), schedule: env.HV_SCHEDULE, timezone: env.HV_TIMEZONE ?? "UTC", enabled }), nothing);
  if (enabled) await asked(() => api().updateDefinition(at.region, d.id, { environment_variables: env }), nothing);
  // Read back like a registration (rule 7).
  const back = await asked(() => api().getDefinition(at.region, d.id), "");
  const triggers = await asked(() => api().listTriggers(at.region, d.id), "");
  // Awake: the definition says so and has its one trigger. Asleep: it says so and has none.
  const awake = Boolean(back) && envOf(back).HV_ENABLED !== "false" && triggers.length === 1;
  const asleep = Boolean(back) && envOf(back).HV_ENABLED === "false" && triggers.length === 0;
  return { enabled: awake, confirmed: enabled ? awake : asleep };
}

export const pause = (designated) => toggle(designated, false);
export const resume = (designated) => toggle(designated, true);

/** Where the runs and what they printed are read: at the provider, in its console. */
export function logs() {
  return { procedure: `${SETUP}#logs` };
}

/** What the account has left for more jobs: the provider's ceiling on job definitions, against
 *  those the key sees in the organisation, in every region a clock can live in. It needs no clock:
 *  it is asked before one is set up. `left` is at most that: a key that does not see every Project
 *  counts fewer. */
export async function slots() {
  const max = 1000;
  const what = "job definitions the key sees in the organisation, every Project and region included (the provider allows 1 000 for an organisation; the clock takes one per scheduled task)";
  try {
    ctx.identity ??= await account().identity();
    let used = 0;
    for (const region of REGIONS) used += await api().countDefinitions(region, { organizationId: ctx.identity.organizationId });
    return { used, max, left: Math.max(0, max - used), what };
  } catch (e) {
    if (e?.code === EXIT.NOT_CONFIGURED) throw e;
    // It could not be read: never "none left", never "all free" (rule 4). Why is said: a key
    // that may not read Serverless Jobs is a key the clock cannot use, and nothing told the
    // person so (real trial, read-only phase, 01/10/2026: the account's key had every right
    // of the site and none of the clock's).
    const reason = e?.permission ? "rights" : e?.status === 401 ? "refused" : "unreachable";
    return { used: null, max, left: null, what, reason, detail: e?.message || String(e), ...(reason === "unreachable" ? {} : { procedure: `${SETUP}#key` }) };
  }
}

// ── the watch: the clock read from elsewhere (rule 1), with a key that can only read (rule 3) ─
/** What a watch runs: this module's own reading of the clock's runs, the harness's schedule
 *  reader, and the script that makes the reads with the watch's key. Carried next to this module
 *  (watch/). */
export function watch() {
  const read = (...parts) => readFileSync(join(HERE, ...parts), "utf8");
  return {
    files: [
      { path: WATCH_SCRIPT, content: read("watch", "clock-watch.mjs") },
      { path: "clock-pulse.mjs", content: read("watch", "clock-pulse.mjs") },
      { path: "clock-cron.mjs", content: sourceOf("clock/cron.mjs") },
    ],
    env: Object.values(WATCH_ENV),
    alertsOn: [
      "the clock could not be read at the provider",
      "a job awake is late: its last run, or its first, is overdue",
      "a job awake has lost its trigger at the provider",
      "a job failed since the previous watch and nobody was told: a run the provider could not start, a job that stopped before saying why, a failure the clock could not mail (no alert channel, an email refused) or kept quiet (the clock mails a job's first failure of each six hours). A failure the clock mailed itself is noted, and does not alert twice",
    ],
  };
}

/** The names of the watch's bearer and of its rights: the clock's own, or a trial's. */
function watchNames() {
  const name = clockProject() === CLOCK_PROJECT ? WATCH_BEARER : `${clockProject()}-watch`;
  return { bearer: name, policy: name };
}

const sameRules = (current, wanted) => current.length === wanted.length && wanted.every((w, i) => {
  const c = current[i] ?? {};
  const set = (a) => JSON.stringify([...(a ?? [])].sort());
  return set(c.permission_set_names) === set(w.permission_set_names) && set(c.project_ids) === set(w.project_ids);
});

/**
 * The key a watch reads the clock with: an IAM application of its own, a policy that lets it READ
 * the jobs of the clock's Project and nothing else, a key. A key's secret is shown once: a key in
 * place is only described, unless `rotate` asks for a new one NEXT TO it (the old ones go once the
 * new one is filed: removeWatchAccess with oldKeysOnly). The answer carries the key under the
 * names a watch reads (WATCH_ENV): it goes to a script that files it in the same process, never
 * to a command line, and `takeBack()` deletes what the call made when it cannot be filed.
 */
export async function watchAccess({ rotate: renew = false, inspect = false } = {}) {
  const at = await placeOrFail("No key was made.");
  const identifiers = [
    { name: WATCH_ENV.space, value: at.projectId, secret: false },
    { name: WATCH_ENV.id, value: at.region, secret: false },
  ];
  const names = watchNames();
  try {
    const org = at.organizationId;
    let bearer;
    let held;
    try {
      bearer = await account().findApplication(org, names.bearer);
      if (bearer && bearer.id === ctx.identity?.bearer?.id) throw new ProviderError(EXIT.ERROR, `"${names.bearer}" is the bearer of the account's own key: a watch's access never touches it.`);
      held = bearer ? await account().keysOf(org, bearer.id) : [];
    } catch (e) {
      // Describing the watch's access asks no more than reading the clock: a key that may not
      // read the organisation's keys still gets the identifiers a watch's automation carries.
      if (inspect && e?.permission) return { scope: at.projectId, existing: null, expiresAt: null, previousKeys: null, identifiers, variables: [], takeBack: async () => {} };
      throw e;
    }
    if (inspect || (held.length > 0 && !renew)) {
      return { scope: at.projectId, existing: held.length > 0, expiresAt: held.at(-1)?.expiresAt ?? null, previousKeys: held.length, identifiers, variables: [], takeBack: async () => {} };
    }
    const undo = [];
    const takeBack = async () => {
      for (const step of undo.splice(0).reverse()) await step().catch(() => {});
    };
    try {
      if (!bearer) {
        bearer = await account().createApplication(org, names.bearer, "Hypervibe: the watch of this account's clock (it can only read the clock's jobs)");
        undo.push(() => account().deleteApplication(bearer.id));
      }
      const rules = [{ permission_set_names: [...WATCH_PERMISSIONS], project_ids: [at.projectId] }];
      const policy = await account().findPolicy(org, names.policy);
      if (!policy) {
        const made = await account().createPolicy({ organizationId: org, name: names.policy, description: `Hypervibe: rights of ${names.bearer}, to read the jobs of the clock's Project only`, applicationId: bearer.id, rules });
        undo.push(() => account().deletePolicy(made.id));
      } else {
        if (policy.application_id !== bearer.id) await account().attachPolicy(policy.id, bearer.id);
        if (!sameRules(await account().rulesOf(policy.id), rules)) await account().setRules(policy.id, rules);
      }
      const expiresAt = await account().keyExpiry(org);
      const k = await account().createKey({ applicationId: bearer.id, description: "Hypervibe: the watch of this account's clock", expiresAt, defaultProjectId: at.projectId });
      undo.push(() => account().deleteKey(k.accessKey));
      return {
        scope: at.projectId,
        existing: false,
        expiresAt: k.expiresAt ?? expiresAt,
        previousKeys: held.length,
        identifiers,
        variables: [{ name: WATCH_ENV.token, value: k.secretKey, secret: true }, ...identifiers],
        takeBack,
      };
    } catch (e) {
      await takeBack();
      throw e;
    }
  } catch (e) {
    // Making a key asks more of the account's key than running the clock does: said for what it
    // is, with the sheet that names those rights and the way to make the key by hand.
    if (e instanceof ProviderError && e.permission) {
      const err = unsupported(PROVIDER, "watchAccess", `${SETUP}#watch-key`);
      err.message = `${e.message} No key was made. The sheet says which rights the account's key needs to make a watch's key.`;
      err.reason = "rights";
      throw err;
    }
    throw said(e, "No key was made.");
  }
}

/** The watch's keys, or all but the newest (`oldKeysOnly`, after a rotation, once the new one is
 *  filed). Everything removed: the keys, then the bearer and its policy. */
export async function removeWatchAccess({ oldKeysOnly = false } = {}) {
  const names = watchNames();
  try {
    ctx.identity ??= await account().identity();
    const org = ctx.identity.organizationId;
    const bearer = await account().findApplication(org, names.bearer);
    if (!bearer) return { removed: [], kept: [] };
    if (bearer.id === ctx.identity.bearer?.id) throw new ProviderError(EXIT.ERROR, `"${names.bearer}" is the bearer of the account's own key: nothing was removed.`);
    const held = [...(await account().keysOf(org, bearer.id))].sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")));
    const doomed = oldKeysOnly ? held.slice(0, -1) : held;
    const removed = [];
    for (const k of doomed) {
      await account().deleteKey(k.accessKey);
      removed.push(k.accessKey);
    }
    if (!oldKeysOnly) {
      const policy = await account().findPolicy(org, names.policy);
      if (policy) await account().deletePolicy(policy.id);
      await account().deleteApplication(bearer.id);
      removed.push(names.bearer);
    }
    return { removed, kept: held.filter((k) => !doomed.includes(k)).map((k) => k.accessKey) };
  } catch (e) {
    throw said(e, "");
  }
}

/** Nothing of the clock lives on a machine: the provider is the registry (rule 12). */
export async function local() {
  return { heldHere: false, behind: null, reasons: [] };
}

/** What the clock itself is made of at its provider: the account's, never a project's (rule 6). */
export function ownResources() {
  return [{ kind: "scaleway-project", name: clockProject() }];
}

export async function quotas() {
  return {
    available: false,
    metrics: [],
    note: "Scaleway facture à l'usage et ne donne pas, par cette API, ce que les tâches ont consommé de la franchise mensuelle du compte : il se lit dans sa console.",
    checked: meta.costs.checked,
  };
}

export async function rules() {
  return {
    lines: [
      "Scheduled tasks run on the account's clock (Scaleway Serverless Jobs: one job per task, a minute at the shortest, started within ten minutes of its time): each calls the site's /api/cron/<task> route with the project's CRON_SECRET, and the route answers within five minutes (a task that works longer answers at once and works on).",
      "Register, change or remove a task through the harness (/add-cron, clock.mjs), never in the provider's console by hand: the harness reads a job in what it wrote there.",
    ],
  };
}

export async function subprocessor() {
  let region = null;
  try {
    region = (await place()).region;
  } catch {
    region = null;
  }
  const whereFr = region ?? "région non consignée";
  const whereEn = region ?? "region not recorded";
  return {
    key: "scaleway-serverless-jobs",
    entry: {
      key: "scaleway-serverless-jobs",
      name: "Scaleway SAS",
      address: "8 rue de la Ville l'Évêque, 75008 Paris, France",
      country: "FR",
      purpose: `Exécution des tâches planifiées du site (horloge du compte, ${whereFr}) : appel des routes planifiées, sauvegardes, veille et rappels d'échéance`,
      dataTypes: ["Adresses des routes planifiées", "Journaux d'exécution des tâches", "Clés d'accès que les tâches lisent, gardées dans le gestionnaire de secrets du fournisseur"],
      retention: "Historique des exécutions gardé 60 jours ; journaux 7 jours (Cockpit, offre gratuite)",
      legalBasis: "Exécution du contrat (art. 6.1.b RGPD)",
      isEUResident: true,
      transferMechanism: `Aucun transfert hors de l'UE : entité française, tâches exécutées en UE (${whereFr})`,
      privacyUrl: "https://www.scaleway.com/en/privacy-policy/",
      dpaUrl: "https://www.scaleway.com/en/contracts/",
      i18n: {
        en: {
          purpose: `Running the site's scheduled tasks (the account's clock, ${whereEn}): scheduled routes, backups, the watch and the reminders of a credential's end`,
          dataTypes: ["Addresses of the scheduled routes", "Execution logs of the tasks", "The keys the tasks read, kept in the provider's secret manager"],
          retention: "Run history kept 60 days; logs 7 days (Cockpit, free offer)",
          legalBasis: "Contract performance (Art. 6.1.b GDPR)",
          transferMechanism: `No transfer outside the EU: a French entity, tasks run in the EU (${whereEn})`,
        },
      },
    },
  };
}
