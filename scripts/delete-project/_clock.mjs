// _clock.mjs - What /delete-project reads and removes on the project's clock: its backups, its
// scheduled routes, its reminders. Through the module the clock facade opened, never a file of
// the clock read by hand: a job is designated by its project and its task, and leaves with its
// project (rule 6 of scripts/clock/contract.mjs).
//
// Importable on its own, so that its recette runs in memory (tests/test-delete-clock.mjs):
// discover-resources.mjs and execute-deletions.mjs only open the clock and hand it over.

import { projectSecretName } from "../clock/contract.mjs";
import { EXIT } from "../stack/contract.mjs";
import { outcomeOf } from "./_outcome.mjs";

const lower = (s) => String(s ?? "").toLowerCase();
const failure = (e, max = 300) => String(e?.message || e).slice(0, max);

/** Whether a clock that could not be opened or read means "no clock here": only when it is not set
 *  up on this machine (7) and the project's own manifest chose none. A clock the project chose
 *  (its repository's own schedule, say) is the project's: unread, its tasks are unknown, never
 *  absent (rule 4), or a forge's command line signed out on this machine would hide tasks that go
 *  on running. Pure.
 *  @param {number|undefined} code   the exit code the clock failed with */
export function clockAbsent(code, { chosenByProject }) {
  return !chosenByProject && code === EXIT.NOT_CONFIGURED;
}

/** The jobs the project's sections are read from. `all`: the clock's jobs, asked without a
 *  project; `own`: the same clock asked by the project's name (the contract's inventory). A shared
 *  clock answers the same jobs both ways. A clock that is the project's own repository names its
 *  jobs after the repository when no project is asked, after the project when one is: the same
 *  tasks under another name, which are then the project's, and the repository's name is no other
 *  project (a sibling it would invent would keep this project's resources out of its deletion).
 *  Pure. */
export function projectJobs(all, own) {
  const key = (j) => `${j.kind}/${j.task}`;
  const renamed = own.length > 0 && own.length === all.length && own.every((j) => all.some((x) => key(x) === key(j) && lower(x.project) !== lower(j.project)));
  return renamed ? own : all;
}

/**
 * The three inventory sections of the clock, from the jobs it carries. Pure.
 * @param {object[]} jobs     the clock's jobs (the module's `jobs({})`)
 * @param {string} project    the project being deleted
 */
export function clockSections(jobs, project) {
  const mine = (j) => lower(j.project) === lower(project);
  const secretName = projectSecretName(lower(project));
  const backups = jobs.filter((j) => j.kind === "module" && j.module?.job === "snapshot");
  const backup = backups.find(mine);
  // A route written before jobs carried their project is known by the project's secret.
  const routes = jobs.filter((j) => j.kind === "route" && (mine(j) || (j.secrets ?? []).includes(secretName)));
  const reminders = jobs.filter((j) => j.kind === "expiry" && mine(j));
  // The secret the project's routes read there: its own name on a shared clock, the repository's
  // CRON_SECRET on the repository's own schedule. Several, or none: the project's name for it.
  const read = [...new Set(routes.map((j) => (j.secrets ?? [])[0]).filter(Boolean))];
  return {
    dbBackup: backup
      ? {
          isTarget: true,
          entry: { name: backup.project, task: backup.task, databaseId: backup.module.target?.databaseId ?? null, provider: backup.module.provider ?? null },
          totalTargets: backups.length,
          source: "clock",
        }
      : { isTarget: false, totalTargets: backups.length, source: "clock" },
    cronJobs: {
      found: routes.length > 0,
      // `name`: what the manifest of a project written before the seam may record
      // (`<project>-<task>`), for the sharing rules; the job itself is its project and its task.
      jobs: routes.map((j) => ({ name: `${j.project ?? lower(project)}-${j.task}`, project: j.project ?? null, task: j.task, cron: j.schedule, url: j.url, secretName: (j.secrets ?? [])[0] ?? null })),
      // The project's secret on the clock, removed once no scheduled route of it remains there.
      secretName: read.length === 1 ? read[0] : secretName,
      source: "clock",
    },
    reminders: {
      found: reminders.length > 0,
      jobs: reminders.map((j) => ({ project: j.project, task: j.task, what: j.what, expiresAt: j.expiresAt })),
      source: "clock",
    },
  };
}

/**
 * The backup section of the inventory, from what the clock said and from the standalone backup
 * worker of versions before 2.5. Pure.
 * @param {{sections?: object, absent?: boolean, error?: string}} c   the clock, as it was read
 * @param {object|null} legacy   that old worker's section; null when this machine holds no such folder
 * @param {{recorded?: boolean}} [project]   `recorded`: the project's manifest records a backup. A
 *   machine that holds no clock then knows nothing of it: the clock's error stays (the corrective
 *   3.4.17, reported in R7c), where without any record "no clock here" is a plain no.
 */
export function backupSection(c, legacy, { recorded = false } = {}) {
  if (c.sections?.dbBackup.isTarget) return c.sections.dbBackup;
  // Not on the clock: a setup never migrated may still hold it in the old worker.
  if (legacy?.isTarget) return legacy;
  // Nothing found. What could not be read is said, each by its own field: the clock
  // (clockError), the old worker's file (error). A machine that holds neither says neither:
  // "no backup here" is then a plain no, not an unknown; unless the project's manifest records a
  // backup, which some clock may still run.
  const none = c.sections?.dbBackup ?? { isTarget: false, source: "clock" };
  const unknown = !c.sections && (!c.absent || recorded);
  return {
    ...none,
    ...(legacy?.error ? { error: legacy.error, source: legacy.source } : {}),
    ...(unknown ? { clockError: c.absent ? `no clock is set up on this machine, and the project's manifest records a backup: whether a clock still runs it could not be read (${c.error})` : c.error } : {}),
  };
}

/** The project's backup leaves the clock. `clock`: an opened clock's module. */
export async function removeBackup(clock, section) {
  try {
    const r = await clock.unregister({ project: section.entry.name, task: section.entry.task });
    if (r.removed === false) return { status: "deleted", note: "already absent from the clock" };
    // Removed from the registry, but the clock was not read back yet (rule 7): said, not hidden.
    return r.confirmed === false ? { status: "partial", ...r } : { status: "deleted", ...r };
  } catch (e) {
    return { status: "failed", error: failure(e, 500) };
  }
}

/** A task whose removal only acts once the project publishes it (the repository's own schedule:
 *  `pending: "publication"`). A project being deleted publishes nothing any more: its folder goes,
 *  and the task would go on calling a site that is gone, at every run, until its repository goes
 *  too. It is paused where it runs, read back, and leaves with that repository. */
async function pauseWhereItRuns(clock, designated, removal) {
  const still = `it still runs: ${removal.reason ?? "its removal only acts once it is published"}`;
  if (typeof clock.pause !== "function") return { status: "failed", error: `${still}, and this clock cannot pause it through the harness` };
  try {
    const p = await clock.pause(designated);
    if (p?.enabled !== false) return { status: "failed", error: `${still}: its pause was not read back` };
    return { status: "paused", ...(removal.file ? { file: removal.file } : {}) };
  } catch (e) {
    return { status: "failed", error: `${still}: its pause failed (${failure(e, 200)})` };
  }
}

/** The project's scheduled routes leave the clock, then its secret there once none remains,
 *  read again at the clock: a removal that failed, or a registration in the meantime, keeps it.
 *  A route whose removal waits for a publication is paused where it runs instead (`paused`). */
export async function removeRoutes(clock, section, project) {
  const results = [];
  for (const job of section.jobs) {
    const designated = { project: job.project ?? null, task: job.task };
    try {
      const r = await clock.unregister(designated);
      if (r.pending === "publication") results.push({ task: job.task, url: job.url, ...(await pauseWhereItRuns(clock, designated, r)) });
      else results.push({ task: job.task, url: job.url, status: "deleted", ...(r.removed === false ? { note: "already absent from the clock" } : { confirmed: r.confirmed ?? null }) });
    } catch (e) {
      results.push({ task: job.task, url: job.url, status: "failed", error: failure(e) });
    }
  }
  let secret = null;
  if (section.secretName && typeof clock.removeSecret !== "function") {
    // Where such a clock keeps it, and what becomes of it, is its sheet's to say (on the
    // repository's own schedule: the repository's secret, which leaves with the repository).
    const procedure = clock.meta?.unsupported?.removeSecret;
    secret = { name: section.secretName, status: "kept", reason: "this clock does not remove a secret through the harness", ...(procedure ? { procedure } : {}) };
  } else if (section.secretName) {
    try {
      const left = await clock.jobs({});
      const stillUsed = left.some((j) => j.kind === "route" && (lower(j.project) === lower(project) || (j.secrets ?? []).includes(section.secretName)));
      if (stillUsed) secret = { name: section.secretName, status: "kept", reason: "still used by a scheduled task of the clock" };
      else secret = { name: section.secretName, status: (await clock.removeSecret(section.secretName)).removed ? "deleted" : "absent" };
    } catch (e) {
      secret = { name: section.secretName, status: "kept", reason: `not verified: ${failure(e, 200)}` };
    }
  }
  return { status: outcomeOf(results), results, secret };
}

/** A reminder goes with the credential it is about: a database's connection with the database,
 *  the storage keys with the storage, the key a backup works with with that backup, the keys the
 *  site is built and deployed with with the site, the sending key with the project's keys at its
 *  sender. Kept when that credential is kept. The AI
 *  keys (`ai-key`) are in no category: the skill revokes them one by one, and
 *  removes each one's reminder itself. */
export const REMINDER_FOLLOWS = Object.freeze({ "db-connection": "db", "storage-keys": "storage", "db-backup-key": "db-backup", "ci-key": "host", "publish-key": "host", "build-key": "host", "email-key": "email-keys" });

/** @param {Set<string>} scope  the categories being deleted */
export async function removeReminders(clock, section, project, scope) {
  const due = section.jobs.filter((j) => scope.has(REMINDER_FOLLOWS[j.what]));
  if (!due.length) return { status: "skipped", reason: "the credentials they are about are kept" };
  const results = [];
  for (const job of due) {
    try {
      const r = await clock.unregister({ project: job.project ?? project, task: job.task });
      results.push({ task: job.task, what: job.what, status: "deleted", ...(r.removed === false ? { note: "already absent from the clock" } : {}) });
    } catch (e) {
      results.push({ task: job.task, what: job.what, status: "failed", error: failure(e) });
    }
  }
  return { status: outcomeOf(results), results };
}
