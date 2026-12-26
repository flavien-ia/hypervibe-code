// clock-job.js - What the PostgreSQL module brings to the clock for its `scaleway` preset
// (Scaleway Serverless SQL Database): the backup of a database (kind "snapshot").
//
// THE FORM OF A JOB is the one scripts/clock/runtime/job-modules.mjs checks: web-standard
// JavaScript, importing only files shipped next to it, taking everything from
//   ctx = { secrets, fetch, now, log, warn }
// which ANY clock can hand over: the secrets this file declares, the standard fetch, the moment
// the job runs (never `new Date()` in here: a job is replayable), one line to the clock's
// journal. No Node module, no global of a clock's host, no `env`.
//
// This provider has no cheap copies: it keeps its own backups, one a day, for 7 days. A backup
// here is therefore AN EXPORT: the job asks the provider for the export of its latest backup and
// copies the file into a bucket kept for that, at the same provider, in the same region. The data
// goes from the provider to the provider; the run only carries it, sixteen megabytes at a time.
//
// The key it works with is not the account's: it is made for this job and this project (the
// module's backupAccess), and can only read the project's backups and write in that one bucket.
//
// ONE FILE PER RUN, and the cover of the harness's other backups (the two latest, a checkpoint
// each quarter kept nine months):
//   bk-<project>-a-<date>.<ext>  when a checkpoint is due (none yet, or the latest is more than
//                                 90 days old)
//   bk-<project>-r-<date>.<ext>  otherwise
// <date> is the day of the PROVIDER's backup the file holds (what moment of the data it is), so
// that a run started twice copies once. Kept: the two latest files, whatever their letter, and
// every checkpoint until it is 270 days old. Five files at most in the steady state.

import { s3Web } from "./s3-web.js";

export const provider = "postgres";
export const displayName = "Scaleway Serverless SQL Database";

/** The secrets the clock must hold for this job. `issued`: not a field of the account's key read
 *  in the vault, but a key the module MAKES for the job's project (its backupAccess), which the
 *  clock keeps under a name of the project's own. `reaches`: what such a key can reach. */
export const secrets = Object.freeze({
  SCW_BACKUP_ACCESS_KEY: { from: "accessKey", required: true, issued: true, reaches: "project" },
  SCW_BACKUP_SECRET_KEY: { from: "secretKey", required: true, issued: true, reaches: "project" },
});

/** What a run must be allowed for this job to be worth registering: minutes, and no small
 *  ceiling on calls nor on computing (a file is hashed and sent part by part). A clock whose
 *  runs are shorter than that refuses the job, and says so. */
export const needs = Object.freeze({ seconds: 600, calls: 1000, cpuMs: 60_000 });

const API = "https://api.scaleway.com/serverless-sqldb/v1alpha1/regions";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REGION = /^[a-z]{2}-[a-z]{3}$/;
const BUCKET = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DAY = 86_400_000;
const MIB = 1024 * 1024;

/** What a recette may change of the job's pace (the third argument of run): never a target's. */
export const PACE = Object.freeze({
  partBytes: 16 * MIB, // a part of a file sent in several (the provider takes 5 MiB at least, the last apart)
  maxParts: 9000, // the parts a file of a known size is cut into, at the most
  providerParts: 10_000, // the parts the provider takes for one file
  maxPartBytes: 64 * MIB, // what a run's memory carries at once, at the most
  pollMs: 5000, // between two looks at an export being prepared
  pollTimes: 60, // five minutes
  youngDays: 2, // a database that young may have no backup at its provider yet
  staleUploadHours: 24, // an upload left unfinished for that long is a dead run's
});

export const snapshot = Object.freeze({
  /** A target is { name, databaseId, region, bucket }: the project, its database at the provider,
   *  where it lives, and the bucket its backups go to. */
  targetId: "databaseId",
  copiesKept: 5,
  schedule: "le 1er et le 15 du mois",
  run: backupTarget,
  diagnose,
});

function checked(target) {
  const t = target ?? {};
  if (!NAME.test(String(t.name ?? ""))) throw new Error("the target carries no project name");
  if (!UUID.test(String(t.databaseId ?? ""))) throw new Error(`the target "${t.name}" carries no database id`);
  if (!REGION.test(String(t.region ?? ""))) throw new Error(`the target "${t.name}" carries no region`);
  if (!BUCKET.test(String(t.bucket ?? ""))) throw new Error(`the target "${t.name}" carries no bucket for its backups`);
  return { name: t.name, databaseId: String(t.databaseId).toLowerCase(), region: t.region, bucket: t.bucket };
}

async function sql(ctx, region, method, path) {
  const res = await ctx.fetch(`${API}/${region}${path}`, { method, headers: { "X-Auth-Token": ctx.secrets.SCW_BACKUP_SECRET_KEY, ...(method === "POST" ? { "Content-Type": "application/json" } : {}) }, body: method === "POST" ? "{}" : undefined });
  if (!res.ok) throw new Error(`${method} ${path.split("?")[0]} -> ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);
  return res.json();
}

const pause = (ms) => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve());
const dayOf = (iso) => new Date(iso).toISOString().slice(0, 10);
const ageInDays = (day, now) => Math.floor((now.getTime() - new Date(`${day}T00:00:00Z`).getTime()) / DAY);

/** The files of a project in its bucket: those that are backups, newest first, and the others
 *  that carry the prefix (left alone, and said). */
function sorted(objects, name) {
  const shape = new RegExp(`^bk-${name}-([ra])-(\\d{4}-\\d{2}-\\d{2})\\.[a-z0-9._]{1,20}$`);
  const backups = [];
  const others = [];
  for (const o of objects) {
    const m = shape.exec(o.key);
    if (m && !Number.isNaN(new Date(`${m[2]}T00:00:00Z`).getTime())) backups.push({ key: o.key, size: o.size, kind: m[1], day: m[2] });
    else others.push(o.key);
  }
  backups.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : a.key < b.key ? 1 : -1));
  return { backups, others };
}

/** The extension of the exported file, read in its address: what says how it is read back (the
 *  provider's console names its exports ".pg_dump"). */
function extensionOf(url) {
  const last = new URL(url).pathname.split("/").pop() ?? "";
  const m = /\.([A-Za-z0-9_]{1,10}(?:\.[A-Za-z0-9_]{1,8})?)$/.exec(last);
  return m ? m[1].toLowerCase() : "export";
}

async function backupTarget(target, ctx, pace = PACE) {
  const t = checked(target);
  const p = { ...PACE, ...pace };
  // The signature of a request carries the present moment; a job never reads the clock of its
  // host, so the present is the moment the run started plus what has passed since.
  const started = performance.now();
  const present = () => new Date(ctx.now.getTime() + (performance.now() - started));
  const s3 = s3Web({ endpoint: `https://s3.${t.region}.scw.cloud`, region: t.region, bucket: t.bucket, accessKeyId: ctx.secrets.SCW_BACKUP_ACCESS_KEY, secretAccessKey: ctx.secrets.SCW_BACKUP_SECRET_KEY, fetch: ctx.fetch, date: present });
  const prefix = `bk-${t.name}-`;

  // An upload a dead run left unfinished is billed and shows nowhere: it goes first.
  for (const u of await s3.unfinished(prefix)) {
    const age = u.initiated ? (ctx.now.getTime() - Date.parse(u.initiated)) / 3_600_000 : Infinity;
    if (!(age < p.staleUploadHours)) {
      await s3.abort(u.key, u.uploadId);
      ctx.log(`[${t.name}] an unfinished upload of an earlier run was removed (${u.key})`);
    }
  }

  // The provider's latest backup that is ready.
  const { backups: held = [] } = await sql(ctx, t.region, "GET", `/backups?database_id=${t.databaseId}&order_by=created_at_desc&page_size=100`);
  const ready = held.filter((b) => b?.status === "ready" && b.created_at).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  let backup = ready[0] ?? null;
  if (!backup) {
    const database = await sql(ctx, t.region, "GET", `/databases/${t.databaseId}`);
    const age = (ctx.now.getTime() - Date.parse(database?.created_at ?? "")) / DAY;
    if (age < p.youngDays) {
      ctx.log(`[${t.name}] the provider has no backup of this database yet (it is less than ${p.youngDays} days old): nothing to copy this time`);
      return;
    }
    throw new Error("the provider keeps no backup of this database that is ready");
  }
  const day = dayOf(backup.created_at);

  const { backups: before, others } = sorted(await s3.list(prefix), t.name);
  for (const key of others) ctx.warn(`[${t.name}] "${key}" carries a backup prefix and is not a backup of this job: left alone, never rotated.`);

  if (before.some((b) => b.day === day)) {
    ctx.log(`[${t.name}] the provider's backup of ${day} is already in the bucket: nothing to copy`);
  } else {
    // A checkpoint is due when there is none, or when the latest is more than 90 days old.
    const latestCheckpoint = before.find((b) => b.kind === "a");
    const kind = !latestCheckpoint || ageInDays(latestCheckpoint.day, ctx.now) > 90 ? "a" : "r";

    // The export: its address, asked for when the provider does not already give one that lasts.
    const lasts = (b) => typeof b?.download_url === "string" && b.download_url && (!b.download_url_expires_at || Date.parse(b.download_url_expires_at) - present().getTime() > 15 * 60_000);
    if (!lasts(backup)) {
      backup = await sql(ctx, t.region, "POST", `/backups/${backup.id}/export`);
      for (let i = 0; i < p.pollTimes && !lasts(backup); i += 1) {
        if (backup?.status === "error") throw new Error("the provider could not export its backup (status error)");
        await pause(p.pollMs);
        backup = await sql(ctx, t.region, "GET", `/backups/${backup.id}`);
      }
      if (!lasts(backup)) throw new Error(`the export was not ready after ${Math.round((p.pollTimes * p.pollMs) / 1000)} s`);
    }
    const from = new URL(backup.download_url);
    if (from.protocol !== "https:") throw new Error("the export's address is not an https address");
    const key = `${prefix}${kind}-${day}.${extensionOf(backup.download_url)}`;

    // The file, from the provider to the bucket, a part at a time.
    const res = await ctx.fetch(backup.download_url);
    if (!res.ok || !res.body) throw new Error(`GET the export -> ${res.status}`);
    // The length said, when it is the length of what will be read: a content the transport
    // decodes on the way (an encoding) is read at another length than the one it announces.
    const encoded = (res.headers.get("content-encoding") || "identity").toLowerCase() !== "identity";
    const length = encoded ? 0 : Number(res.headers.get("content-length"));
    const partBytes = Number.isFinite(length) && length > p.partBytes * p.maxParts ? Math.ceil(length / p.maxParts) : p.partBytes;
    const reader = res.body.getReader();
    if (partBytes > p.maxPartBytes) {
      await reader.cancel().catch(() => {});
      throw new Error("the export is too large for one run to carry");
    }
    const uploadId = await s3.begin(key, res.headers.get("content-type") || "application/octet-stream");
    let total = 0;
    try {
      const parts = [];
      const buffer = new Uint8Array(partBytes);
      let filled = 0;
      const flush = async () => {
        if (parts.length >= p.providerParts) throw new Error("the export is too large for one run to carry");
        parts.push(await s3.part(key, uploadId, parts.length + 1, buffer.subarray(0, filled)));
        total += filled;
        filled = 0;
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        let offset = 0;
        while (offset < value.length) {
          const take = Math.min(partBytes - filled, value.length - offset);
          buffer.set(value.subarray(offset, offset + take), filled);
          filled += take;
          offset += take;
          if (filled === partBytes) await flush();
        }
      }
      if (filled > 0) await flush();
      if (total === 0) throw new Error("the export is empty");
      if (Number.isFinite(length) && length > 0 && total !== length) throw new Error(`the export stopped short: ${total} bytes of ${length}`);
      await s3.complete(key, uploadId, parts);
    } catch (e) {
      await reader.cancel().catch(() => {});
      await s3.abort(key, uploadId).catch(() => {});
      throw e;
    }
    // Read back: a copy is only said done once the bucket shows it, whole. One that is not is
    // removed: left there, the next run would take it for this day's backup.
    const kept = await s3.sizeOf(key);
    if (kept !== total) {
      if (kept !== null) await s3.remove(key).catch(() => {});
      throw new Error(`the copy in the bucket is not the size of the export (${kept ?? "absent"} for ${total})`);
    }
    ctx.log(`[${t.name}] +${kind === "a" ? "checkpoint" : "backup"} ${key} (${total} bytes, the provider's backup of ${day})`);
  }

  // The rotation, on what the bucket holds NOW: the two latest stay, and every checkpoint until
  // it is 270 days old.
  const { backups: after } = sorted(await s3.list(prefix), t.name);
  const latest = new Set(after.slice(0, 2).map((b) => b.key));
  for (const b of after) {
    if (latest.has(b.key)) continue;
    if (b.kind === "a" && ageInDays(b.day, ctx.now) <= 270) continue;
    await s3.remove(b.key);
    ctx.log(`[${t.name}] -${b.kind === "a" ? "checkpoint" : "backup"} ${b.key}`);
  }
  ctx.log(`[${t.name}] backup cycle complete`);
}

/** A raw error turned into plain words plus a ready-to-paste prompt for Claude Code (the rules
 *  are those of every module's job file: each prompt stands alone, sends to the harness's own
 *  commands, proposes and never dictates; the provider's own words are appended by the clock,
 *  fenced as data, never from here). */
function diagnose(target, message) {
  const from = "Depuis le dossier du plugin Hypervibe";
  // A key the provider refuses, at its database API or at its storage: 401 or 403 either way.
  const refused = /-> 40[13]\b/.test(message);
  const gone = /^GET \/databases\/\S* -> 404/.test(message) || /^GET \/backups -> 404/.test(message);
  const noBucket = /NoSuchBucket/.test(message);
  const noBackup = /keeps no backup of this database/.test(message);
  const exportFailed = /could not export|was not ready after|GET the export|stopped short|export is empty|not the size of the export/.test(message);
  const task = target.task ?? "db-backup";

  if (noBucket) {
    return {
      cause: "Le bucket où vont les sauvegardes de cette base n'existe plus chez le fournisseur.",
      impact: "Aucune copie n'a pu être écrite. Les sauvegardes que le fournisseur garde lui-même (7 jours) continuent.",
      prompt: `La sauvegarde automatique de la base du projet "${target.name}" échoue : le bucket de ses sauvegardes (${target.bucket}) n'existe plus chez le fournisseur. ${from}, regarde ce que le fournisseur montre de cette sauvegarde (node scripts/db/db.mjs backup-target ${target.name}, qui dit le bucket, l'état de la clé et ce que le fournisseur garde lui-même), dis-moi ce que tu trouves, et propose-moi de remettre la sauvegarde en place. Ne crée ni ne supprime rien sans mon accord.`,
    };
  }
  if (refused) {
    return {
      cause: `Le fournisseur a refusé la clé de cette sauvegarde (expirée, retirée, ou sans le droit qu'il faut).`,
      impact: "Cette base n'a pas été copiée. Les sauvegardes que le fournisseur garde lui-même (7 jours) continuent.",
      prompt: `La sauvegarde automatique de la base du projet "${target.name}" échoue : le fournisseur refuse la clé de cette sauvegarde. Cette clé est faite pour ce seul job et peut avoir expiré. ${from}, regarde ce que l'horloge porte pour ce projet (node scripts/clock/clock.mjs jobs --project ${target.name}), puis propose-moi de refaire la clé de la sauvegarde (node scripts/clock/clock.mjs renew-keys --project ${target.name} --task ${task}, qui en fait une neuve, la remet à l'horloge sans jamais l'afficher, puis retire l'ancienne) et attends mon accord.`,
    };
  }
  if (gone) {
    return {
      cause: "Le fournisseur ne trouve plus cette base (404) : elle a sans doute été supprimée.",
      impact: "Cette sauvegarde échouera à chaque passage tant qu'elle reste inscrite. Les copies déjà dans le bucket ne sont pas touchées.",
      prompt: `La sauvegarde automatique de la base du projet "${target.name}" (identifiant ${target.databaseId}) échoue parce que le fournisseur répond 404 : la base n'existe plus sous cet identifiant. ${from}, liste mes bases (node scripts/db/db.mjs list) pour vérifier. Si elle a bien été supprimée, propose-moi de retirer sa sauvegarde de l'horloge (node scripts/clock/clock.mjs unregister --project ${target.name} --task ${task}) et attends mon accord : les copies déjà faites restent dans leur bucket.`,
    };
  }
  if (noBackup) {
    return {
      cause: "Le fournisseur ne garde aucune sauvegarde prête de cette base : il n'y a rien à copier.",
      impact: "Cette base n'a pas été copiée lors de ce passage.",
      prompt: `La sauvegarde automatique de la base du projet "${target.name}" n'a rien trouvé à copier : le fournisseur ne montre aucune sauvegarde prête de cette base, alors qu'il en fait une par jour. ${from}, regarde l'état de la base (node scripts/db/db.mjs find ${target.name}) et ce que le fournisseur garde (node scripts/db/db.mjs backup-target ${target.name}), puis dis-moi ce que tu constates. Ne modifie rien avant mon accord.`,
    };
  }
  if (exportFailed) {
    return {
      cause: "L'export de la sauvegarde du fournisseur n'a pas abouti, ou n'est pas arrivé entier.",
      impact: "Cette base n'a pas été copiée lors de ce passage : rien d'incomplet n'a été gardé. Le prochain passage réessaiera.",
      prompt: `La sauvegarde automatique de la base du projet "${target.name}" a échoué pendant l'export ou sa copie. ${from}, relance-la une fois (node scripts/clock/clock.mjs trigger --project ${target.name} --task ${task}) et dis-moi ce que cela donne. Si elle échoue encore, regarde l'état de la base (node scripts/db/db.mjs find ${target.name}) et propose-moi quoi faire, sans rien modifier avant mon accord.`,
    };
  }
  return {
    cause: `Erreur inattendue pendant la sauvegarde (${displayName}).`,
    impact: "Cette base n'a pas été copiée lors de ce passage.",
    prompt: `La sauvegarde automatique de la base du projet "${target.name}" (identifiant ${target.databaseId}) a échoué. ${from}, vérifie l'état du compte et de la base (node scripts/db/db.mjs status, puis node scripts/db/db.mjs find ${target.name}). Les jobs de l'horloge se lisent avec node scripts/clock/clock.mjs jobs. Diagnostique la cause et propose-moi un correctif, sans rien modifier ni relancer avant mon accord.`,
  };
}
