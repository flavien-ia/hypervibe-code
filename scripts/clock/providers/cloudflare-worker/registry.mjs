// registry.mjs - The clock's registry (jobs.js in its folder) and its translation into the jobs of
// the contract (scripts/clock/contract.mjs). Pure functions and file access: no network.
//
// The registry keeps the shape the deployed worker reads (worker.js): one entry per scheduled
// route (kind "ping"), and three entries that carry targets, one per project: the backups (kind
// "snapshot"), the reminders (kind "expiry"), and the account's watch (kind "quota"). A job of the
// contract is found in it by its project and its task (rule 6), never by an entry's name, which
// stays an internal label: a registry written before the contract keeps its names.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EXIT, ProviderError, unsupported } from "../../../stack/contract.mjs";
import { ROUTE_PREFIX, jobKey, projectSecretName } from "../../contract.mjs";

export const REGISTRY_FILE = "jobs.js";
export const SNAPSHOT = { kind: "snapshot", name: "db-backups", cron: "0 3 1,15 * *", task: "db-backup" };
export const QUOTA = { kind: "quota", name: "quota-monitor", cron: "0 6 * * *", task: "quotas" };
export const EXPIRY = { kind: "expiry", name: "expiries", cron: "0 7 * * *" };
/** The credentials whose end the clock knows how to tell (worker.js, EXPIRY_WHAT). */
export const EXPIRY_WHATS = ["db-connection", "storage-keys", "ci-key", "db-backup-key", "ai-key", "publish-key", "build-key", "email-key", "agent-ai-key", "wake-key", "account-key"];
/** Those a project holds one of per agent or per process: their task says whose
 *  ("expiry-wake-key-<name>"), and only the same task is the same credential. */
const PER_HOLDER = ["agent-ai-key", "wake-key"];
const PROVIDER = "cloudflare-worker";

const HEADER = `// jobs.js - Registry of the Hypervibe shared clock ("hypervibe-jobs").
// Managed by the Hypervibe skills through scripts/clock/clock.mjs.
// This file is a working copy: the registry the clock runs is the one its provider holds, and the
// harness reads it back there before each change. An edit made here by hand is never deployed (it
// stays in this folder's history). Strict JSON inside the object.
export default `;

/** The registry of a clock's folder: {state: "absent"} when there is none, else {state: "read",
 *  registry, hash}. An unreadable file is an error (1), never an empty registry (rule 4). */
export function readRegistry(dir) {
  const file = join(dir, REGISTRY_FILE);
  if (!existsSync(file)) return { state: "absent", registry: null, hash: null };
  const raw = readFileSync(file);
  return { state: "read", registry: parseRegistry(raw, file), hash: hashOf(raw) };
}

/** A registry from its bytes, wherever they were read (the folder, the provider that runs it).
 *  PARSED, never run: it is strict JSON inside its `export default`, and anything else is an
 *  error (1), never an empty registry (rule 4).
 *  @param {Buffer|string} raw  @param {string} where  what to name in the error */
export function parseRegistry(raw, where) {
  const m = /export default\s*([\s\S]*?);?\s*$/.exec(Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw));
  try {
    if (!m) throw new Error('no "export default"');
    const registry = JSON.parse(m[1]);
    if (!registry || !Array.isArray(registry.jobs)) throw new Error("jobs is not a list");
    return registry;
  } catch (e) {
    throw new ProviderError(EXIT.ERROR, `The clock's registry (${where}) cannot be read (${e.message}): nothing was changed. It must stay strict JSON inside its object.`);
  }
}

/** Writes the registry; returns the hash of what was written, the one the deployment carries. */
export function writeRegistry(dir, registry) {
  const text = `${HEADER}${JSON.stringify(registry, null, 2)};\n`;
  writeFileSync(join(dir, REGISTRY_FILE), text, "utf8");
  return hashOf(Buffer.from(text, "utf8"));
}

/** Writes a registry read elsewhere, byte for byte: the folder then holds exactly what the
 *  provider runs, fingerprint included. */
export function writeRegistryBytes(dir, bytes) {
  writeFileSync(join(dir, REGISTRY_FILE), bytes);
  return hashOf(bytes);
}

export const hashOf = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** A route's task, from its address (the entry's own field when it has one). */
function taskOfPing(e) {
  if (typeof e.task === "string" && e.task) return e.task;
  try {
    const path = new URL(e.url).pathname;
    if (path.startsWith(ROUTE_PREFIX)) return path.slice(ROUTE_PREFIX.length);
  } catch {
    // An address that does not parse keeps the entry's name as its task.
  }
  return e.name;
}

const byKind = (registry, kind) => registry.jobs.find((j) => j.kind === kind) ?? null;

/**
 * The contract's jobs, as this registry carries them.
 * @param {{jobs: object[]}} registry
 * @param {{targetIdOf: (provider: string|null) => string|null, defaultProvider?: string|null}} db
 *        what the database modules call a target's identifier (their backupJob declaration)
 */
export function toJobs(registry, { targetIdOf, defaultProvider = null } = {}) {
  const out = [];
  for (const e of registry.jobs) {
    const enabled = e.enabled !== false;
    if (e.kind === "ping") {
      out.push({ project: e.project ?? null, task: taskOfPing(e), kind: "route", schedule: e.cron, url: e.url, secrets: e.secretName ? [e.secretName] : [], enabled });
    } else if (e.kind === "snapshot") {
      for (const t of e.targets ?? []) {
        const provider = t.provider ?? defaultProvider ?? null;
        const key = targetIdOf ? targetIdOf(provider) : null;
        out.push({
          project: t.name,
          task: t.task ?? SNAPSHOT.task,
          kind: "module",
          schedule: e.cron,
          module: { capability: "db", job: "snapshot", provider, target: { databaseId: key ? t[key] ?? null : null } },
          enabled: enabled && t.enabled !== false,
        });
      }
    } else if (e.kind === "expiry") {
      for (const t of e.targets ?? []) {
        out.push({ project: t.name, task: t.task ?? `expiry-${t.what}`, kind: "expiry", schedule: e.cron, expiresAt: t.expiresAt, what: t.what, enabled: enabled && t.enabled !== false });
      }
    } else if (e.kind === "quota") {
      const c = e.config ?? {};
      out.push({
        project: null,
        task: e.task ?? QUOTA.task,
        kind: "module",
        schedule: e.cron,
        // `storageThresholdGb`: the registry keeps it under the name the worker reads. A registry
        // written before the seam carries `neonThresholdPct`, and a 3.4.8 one `neonOrgId` (the
        // organisation its watch reads, recorded when certain): the database module reads both
        // names, so the listing says them too, never a watch without the organisation it has.
        module: { job: "usage", target: { storageThresholdGb: c.r2ThresholdGb ?? null, dbThresholdPct: c.dbThresholdPct ?? c.neonThresholdPct ?? null, ...(c.dbScope || c.neonOrgId ? { dbScope: c.dbScope || c.neonOrgId } : {}) } },
        enabled,
      });
    }
  }
  return out;
}

/** Where a job of the contract lives in the registry: {entry, target} or null. */
export function locate(registry, { project, task }) {
  for (const e of registry.jobs) {
    if (e.kind === "ping" && (e.project ?? null) === project && taskOfPing(e) === task) return { entry: e, target: null };
    if (e.kind === "quota" && project === null && (e.task ?? QUOTA.task) === task) return { entry: e, target: null };
    if (e.kind === "snapshot" || e.kind === "expiry") {
      const fallback = (t) => (e.kind === "snapshot" ? SNAPSHOT.task : `expiry-${t.what}`);
      const t = (e.targets ?? []).find((x) => x.name === project && (x.task ?? fallback(x)) === task);
      if (t) return { entry: e, target: t };
    }
  }
  return null;
}

/** A name for a new route's entry: the historical `<project>-<task>` (or the task when both are
 *  the same), unless another job already carries it, which happened (`a-b` + `c` against
 *  `a` + `b-c`): then `<project>--<task>`, which no kebab name can compose. */
function pingName(registry, project, task) {
  const legacy = project === task ? task : `${project}-${task}`;
  return registry.jobs.some((e) => e.name === legacy) ? `${project}--${task}` : legacy;
}

/**
 * Writes one job of the contract into the registry (in place).
 * `sharedSchedule`: the schedule of this job is meant for every job that shares one with it (the
 * backups, on this clock): they all move to it. Without it, a schedule of its own is refused.
 * @returns {{replaced: boolean, entry: string, moved?: string[]}} `moved`: the other projects whose
 *          job changed schedule with this one
 */
export function applyJob(registry, job, { targetIdOf, defaultProvider = null, accountId = null, sharedSchedule = false } = {}) {
  const found = locate(registry, job);
  const kindOf = (f) => (f.entry.kind === "ping" ? "route" : f.entry.kind === "expiry" ? "expiry" : "module");
  if (found && kindOf(found) !== job.kind) {
    throw new ProviderError(EXIT.ERROR, `The project ${job.project ?? "(account)"} already has a job named ${job.task} of another kind: choose another task name.`);
  }
  const off = job.enabled === false ? { enabled: false } : {};

  if (job.kind === "route") {
    const entry = { kind: "ping", name: found?.entry.name ?? pingName(registry, job.project, job.task), project: job.project, task: job.task, cron: job.schedule, url: job.url, secretName: projectSecretName(job.project), ...off };
    if (found) registry.jobs[registry.jobs.indexOf(found.entry)] = entry;
    else registry.jobs.push(entry);
    return { replaced: Boolean(found), entry: entry.name };
  }

  if (job.kind === "module" && job.module.job === "snapshot") {
    const provider = job.module.provider ?? defaultProvider;
    const key = targetIdOf ? targetIdOf(provider) : null;
    if (!key) {
      throw new ProviderError(EXIT.ERROR, `No database module of this harness brings a backup job for "${provider ?? "?"}": nothing was registered.`);
    }
    const databaseId = job.module.target?.databaseId;
    if (!(typeof databaseId === "string" && databaseId)) throw new ProviderError(EXIT.ERROR, "A backup names its database: module.target.databaseId.");
    let entry = byKind(registry, "snapshot");
    let moved = [];
    if (!entry) {
      entry = { kind: "snapshot", name: SNAPSHOT.name, cron: job.schedule, targets: [] };
      registry.jobs.push(entry);
    } else if (entry.cron !== job.schedule && (entry.targets ?? []).some((t) => t.name !== job.project)) {
      // Rule 8: one run shares the calls of the free plan, so every backup runs in the same
      // hour, each database in a minute of its own. A database cannot have its own schedule:
      // the schedule changes for all of them, when that is what was asked, or not at all.
      if (!sharedSchedule) {
        throw Object.assign(
          unsupported(
            PROVIDER,
            "a backup schedule of its own",
            `On this clock the databases share one backup schedule (${entry.cron}), each backed up in a minute of its own within that hour. Register the backup with that schedule, or change it for all of them at once (register --shared-schedule).`,
          ),
          { schedule: entry.cron },
        );
      }
      moved = entry.targets.filter((t) => t.name !== job.project).map((t) => t.name);
      entry.cron = job.schedule;
    } else entry.cron = job.schedule;
    entry.targets = entry.targets ?? [];
    const target = { name: job.project, task: job.task, [key]: databaseId, provider, ...off };
    const at = entry.targets.findIndex((t) => t.name === job.project);
    if (at >= 0) entry.targets[at] = target;
    else entry.targets.push(target);
    return { replaced: at >= 0, entry: entry.name, ...(moved.length ? { moved } : {}) };
  }

  if (job.kind === "module" && job.module.job === "usage") {
    if (job.project !== null) throw unsupported(PROVIDER, "a project's own usage watch", "This clock carries one watch, the account's: register it without a project.");
    const t = job.module.target ?? {};
    const before = byKind(registry, "quota");
    const entry = {
      kind: "quota",
      name: before?.name ?? QUOTA.name,
      task: job.task,
      cron: job.schedule,
      config: {
        ...(before?.config ?? {}),
        ...(accountId ? { cloudflareAccountId: accountId } : {}),
        r2ThresholdGb: Number(t.storageThresholdGb ?? t.r2ThresholdGb ?? before?.config?.r2ThresholdGb ?? 9),
        dbThresholdPct: Number(t.dbThresholdPct ?? before?.config?.dbThresholdPct ?? 60),
        ...(t.dbScope ? { dbScope: t.dbScope } : {}),
      },
      ...off,
    };
    if (before) registry.jobs[registry.jobs.indexOf(before)] = entry;
    else registry.jobs.push(entry);
    return { replaced: Boolean(before), entry: entry.name };
  }

  if (job.kind === "expiry") {
    if (!EXPIRY_WHATS.includes(job.what)) {
      throw unsupported(PROVIDER, `a reminder for "${job.what}"`, `This clock tells the end of: ${EXPIRY_WHATS.join(", ")}.`);
    }
    let entry = byKind(registry, "expiry");
    if (!entry) {
      entry = { kind: "expiry", name: EXPIRY.name, cron: job.schedule, targets: [] };
      registry.jobs.push(entry);
    } else entry.cron = job.schedule;
    entry.targets = entry.targets ?? [];
    const target = { name: job.project, task: job.task, what: job.what, expiresAt: new Date(Date.parse(job.expiresAt)).toISOString(), ...off };
    // ONE reminder per project and per credential: a new date for the same credential replaces
    // the reminder already there, whatever task name it was registered under.
    const sameCredential = PER_HOLDER.includes(job.what) ? -1 : entry.targets.findIndex((t) => t.name === job.project && t.what === job.what);
    const at = sameCredential >= 0 ? sameCredential : entry.targets.findIndex((t) => t.name === job.project && (t.task ?? `expiry-${t.what}`) === job.task);
    if (at >= 0) entry.targets[at] = target;
    else entry.targets.push(target);
    return { replaced: at >= 0, entry: entry.name };
  }

  throw unsupported(PROVIDER, `a job of kind ${job.kind}/${job.module?.job ?? ""}`, "This clock runs routes, backups, the account's watch and reminders.");
}

/** Removes one job of the contract (in place): false when the registry did not carry it. */
export function removeJob(registry, designated) {
  const found = locate(registry, designated);
  if (!found) return false;
  if (found.target) {
    found.entry.targets = found.entry.targets.filter((t) => t !== found.target);
    // An entry left without targets goes too: the worker has nothing to run for it.
    if (!found.entry.targets.length) registry.jobs = registry.jobs.filter((e) => e !== found.entry);
  } else registry.jobs = registry.jobs.filter((e) => e !== found.entry);
  return true;
}

/** Every job of a project (rule 6), reminders included: the keys removed. */
export function removeProject(registry, project, db) {
  const keys = toJobs(registry, db).filter((j) => j.project === project).map((j) => ({ project: j.project, task: j.task }));
  for (const k of keys) removeJob(registry, k);
  return keys.map(jobKey);
}

/** Pause or resume one job (in place): false when the registry did not carry it. */
export function setEnabled(registry, designated, enabled) {
  const found = locate(registry, designated);
  if (!found) return false;
  const holder = found.target ?? found.entry;
  if (enabled) delete holder.enabled;
  else holder.enabled = false;
  return true;
}
