// legacy.mjs - The clocks an earlier version of the harness left on this provider (before 2.5):
// three separate workers, one for the databases' backups, one for the quota watch, one that
// called the sites' scheduled routes, each with its own folder and its own cron trigger. Read
// here, never changed nor deleted: their jobs are written into the shared clock's registry
// (migrate, in index.mjs), and the person retires the old workers once the shared clock is seen
// running them (SETUP.md#legacy). Pure file reading and registry writing: no network.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { QUOTA, SNAPSHOT } from "./registry.mjs";

/** The folders the three old workers lived in. */
export const LEGACY_DIRS = Object.freeze({ backups: ".db-backup-worker", watch: ".quota-monitor-worker", routes: ".cron-dispatcher" });
/** The names those workers were deployed under, unless their wrangler.toml says another. */
export const LEGACY_NAMES = Object.freeze({ backups: "db-backup", watch: "quota-monitor", routes: "cron-dispatcher" });

/** The names of the old workers this machine still holds a folder of, read in their own
 *  wrangler.toml (the default name when it says none). No network. */
export function legacyWorkerNames(dirs = {}) {
  const out = [];
  for (const k of Object.keys(LEGACY_DIRS)) {
    const file = join(dirs[k] ?? join(homedir(), LEGACY_DIRS[k]), "wrangler.toml");
    if (!existsSync(file)) continue;
    out.push(/^\s*name\s*=\s*"([^"]+)"/m.exec(readFileSync(file, "utf8"))?.[1] ?? LEGACY_NAMES[k]);
  }
  return out;
}
/** The email provider the old watch sent with: the only one it knew. */
const LEGACY_MAIL = "BREVO";

/** A JSON value the old wrangler.toml carried between single quotes. */
function singleQuotedJson(toml, name) {
  const m = new RegExp(`^${name}\\s*=\\s*'([\\s\\S]*?)'\\s*$`, "m").exec(toml);
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}

const firstCron = (toml) => /crons\s*=\s*\[\s*"([^"]+)"/.exec(toml)?.[1] ?? null;
const plainVar = (toml, name) => new RegExp(`^${name}\\s*=\\s*"([^"]*)"`, "m").exec(toml)?.[1] || null;

/** The project a route of the old dispatcher belonged to: its own field, else the one its
 *  secret's name says (CRON_SECRET_MY_APP is my-app's). Null when neither says it: a project is
 *  never invented, the route is then known by its secret. */
function projectOfTask(t) {
  if (typeof t.project === "string" && t.project) return t.project;
  const named = /^CRON_SECRET_([A-Z0-9_]+)$/.exec(String(t.secretName ?? ""))?.[1];
  return named ? named.toLowerCase().replace(/_/g, "-") : null;
}

/**
 * What the old workers hold, read from their folders.
 * @param {{backups?: string, watch?: string, routes?: string}} [dirs]  absolute folders (recettes)
 * @returns {{found: object[], skipped: {legacy: string, reason: string}[], present: {legacy: string, dir: string}[]}}
 *   `present`: the old workers this machine still holds a folder of, whatever they carry
 */
export function readLegacy(dirs = {}) {
  const at = (k) => dirs[k] ?? join(homedir(), LEGACY_DIRS[k]);
  const found = [];
  const skipped = [];
  const present = [];
  const read = (k) => {
    const file = join(at(k), "wrangler.toml");
    if (!existsSync(file)) {
      skipped.push({ legacy: k, reason: `${file} not found` });
      return null;
    }
    present.push({ legacy: k, dir: at(k) });
    return readFileSync(file, "utf8");
  };

  const backups = read("backups");
  if (backups !== null) {
    const targets = singleQuotedJson(backups, "BACKUP_TARGETS");
    if (!Array.isArray(targets) || !targets.length) skipped.push({ legacy: "backups", reason: "no BACKUP_TARGETS in its wrangler.toml" });
    else found.push({ legacy: "backups", dir: at("backups"), cron: firstCron(backups) ?? SNAPSHOT.cron, targets: targets.filter((t) => t?.name && t?.projectId).map((t) => ({ name: t.name, projectId: t.projectId })) });
  }

  const watch = read("watch");
  if (watch !== null) {
    const accountId = plainVar(watch, "CLOUDFLARE_ACCOUNT_ID");
    const recipient = plainVar(watch, "ALERT_RECIPIENT");
    const senderEmail = plainVar(watch, `${LEGACY_MAIL}_SENDER_EMAIL`);
    if (!accountId || !recipient || !senderEmail) skipped.push({ legacy: "watch", reason: "incomplete vars in its wrangler.toml" });
    else {
      found.push({
        legacy: "watch",
        dir: at("watch"),
        cron: firstCron(watch) ?? QUOTA.cron,
        accountId,
        alert: { recipient, senderEmail, senderName: plainVar(watch, `${LEGACY_MAIL}_SENDER_NAME`) || "Hypervibe", emailProvider: LEGACY_MAIL.toLowerCase() },
        r2ThresholdGb: Number(plainVar(watch, "R2_THRESHOLD_GB") || 9),
      });
    }
  }

  const routes = read("routes");
  if (routes !== null) {
    const tasks = singleQuotedJson(routes, "TASKS");
    if (!Array.isArray(tasks) || !tasks.length) skipped.push({ legacy: "routes", reason: "no TASKS in its wrangler.toml" });
    else {
      const complete = tasks.filter((t) => t?.name && t?.cron && t?.url && t?.secretName);
      for (const t of tasks.filter((x) => !complete.includes(x))) skipped.push({ legacy: "routes", reason: `incomplete task: ${JSON.stringify(t).slice(0, 120)}` });
      if (complete.length) found.push({ legacy: "routes", dir: at("routes"), tasks: complete.map((t) => ({ name: t.name, project: projectOfTask(t), cron: t.cron, url: t.url, secretName: t.secretName })) });
    }
  }
  return { found, skipped, present };
}

/**
 * Writes what the old workers held into the registry (in place). What the shared clock ALREADY
 * carries keeps its values, always: the old workers' folders stay on the machine until the person
 * retires them, so this runs again, and the person may have changed a job through the harness in
 * the meantime (a schedule, a threshold, a pause). Only what the clock does not know joins it, and
 * a second run changes nothing. Each `detail.joined` says how much joined.
 *   - the backup job is a SINGLETON found by its kind: it keeps its name, its cadence and its
 *     targets, the old targets it does not know join it;
 *   - the watch keeps its cadence and its thresholds; the old watch's address becomes the clock's
 *     alert channel only when the clock has none, its own or borrowed from a job (rule 9);
 *   - a route already there, by its name or by its address, is left as it is.
 * @returns {{legacy: string, detail: object}[]} what was read, and what joined
 */
export function applyLegacy(registry, found, { accountId }) {
  const migrated = [];
  for (const src of found) {
    if (src.legacy === "backups") {
      let entry = registry.jobs.find((j) => j.kind === "snapshot");
      if (!entry) {
        entry = { kind: "snapshot", name: SNAPSHOT.name, cron: src.cron, targets: [] };
        registry.jobs.push(entry);
      }
      entry.targets = entry.targets ?? [];
      const known = new Set(entry.targets.map((t) => t.name));
      // The old worker only ever backed up databases of the default module: its targets keep
      // their shape, which that module's job reads (a target with no provider is its own).
      const joining = src.targets.filter((t) => !known.has(t.name));
      entry.targets.push(...joining);
      migrated.push({ legacy: "backups", detail: { job: entry.name, cron: entry.cron, targets: src.targets.length, joined: joining.length } });
    } else if (src.legacy === "watch") {
      const before = registry.jobs.find((j) => j.kind === "quota");
      const entry = before ?? { kind: "quota", name: QUOTA.name, task: QUOTA.task, cron: src.cron, config: {} };
      if (!before) registry.jobs.push(entry);
      entry.config = entry.config ?? {};
      entry.config.cloudflareAccountId ??= accountId ?? src.accountId;
      entry.config.r2ThresholdGb ??= src.r2ThresholdGb;
      const borrowed = registry.jobs.some((j) => j?.config?.recipient && j?.config?.senderEmail);
      const channel = !registry.alert && !borrowed;
      if (channel) registry.alert = src.alert;
      migrated.push({ legacy: "watch", detail: { job: entry.name, cron: entry.cron, joined: before ? 0 : 1, channel } });
    } else if (src.legacy === "routes") {
      let joined = 0;
      for (const t of src.tasks) {
        if (registry.jobs.some((j) => j.kind === "ping" && (j.name === t.name || j.url === t.url))) continue;
        const { project, ...rest } = t;
        registry.jobs.push({ kind: "ping", ...rest, ...(project ? { project } : {}) });
        joined += 1;
      }
      migrated.push({ legacy: "routes", detail: { tasks: src.tasks.length, joined } });
    }
  }
  return migrated;
}
