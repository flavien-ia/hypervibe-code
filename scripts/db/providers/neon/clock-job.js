// clock-job.js - What the Neon database module brings to the clock: the backup of a database
// (kind "snapshot") and the database part of the quota watch (kind "quota").
//
// THE FORM OF A JOB (scripts/clock/runtime/job-modules.mjs checks it): ONE self-contained file of
// web-standard JavaScript (fetch, URL, Date, JSON), importing only files shipped next to it. It
// runs WHERE THE CLOCK RUNS, which is not where the harness runs: no Node module, no global of
// a clock's host, no `env`. Everything a job needs comes in `ctx`, which ANY clock can hand over:
//
//   ctx = { secrets, fetch, now, log, warn }
//     secrets  the named secrets the clock holds (the names this file declares below)
//     fetch    the standard fetch
//     now      a Date: the moment the job runs (never `new Date()` in here: a job is replayable)
//     log/warn one line to the clock's journal
//
// The day the clock runs somewhere else (the forge's scheduler, a server's cron), this file
// does not change. The day a project's database lives at another provider, that provider's
// module brings its own file of the same form (a dated export to the project's storage, where
// the provider has no cheap copies).

import { PLAN } from "./plan.js";

export const provider = "neon";
export const displayName = "Neon";

/** The secrets the clock must hold for these jobs, and the field of the module's management
 *  credential (meta.secret of index.mjs) each one is filled from. */
export const secrets = Object.freeze({
  NEON_API_KEY: { from: "apiKey", required: true },
  NEON_ORG_ID: { from: "orgId", required: false },
});

const API = "https://console.neon.tech/api/v2";
const GB = 1073741824;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

async function call(ctx, method, path, body) {
  const res = await ctx.fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${ctx.secrets.NEON_API_KEY}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${await res.text()}`);
  return method === "DELETE" ? null : res.json();
}

const ageInDays = (day, now) => Math.floor((now.getTime() - new Date(`${day}T00:00:00Z`).getTime()) / 86_400_000);

// ── kind "snapshot": the backup of ONE database ─────────────────────────────
//
// A backup is a COPY of the database at a point in time (a Neon branch), named
// bk-<target>-r-<date> (rolling) or bk-<target>-a-<date> (aging).
//   Rolling : the two latest, rotated at every run
//   Aging   : a new one when the newest is more than 90 days old, deleted after 270 days
//   Steady state per database: 2 rolling + 3 aging = 5 copies (copiesKept)
//
// The new copy is created BEFORE the old ones are pruned: a database stuck at its plan's copy
// ceiling therefore loses its backups AND its rotation, which is why a failure is always
// surfaced (diagnose below), never swallowed.

export const snapshot = Object.freeze({
  /** A target is { name, projectId }: the project's name, and the id of its database here. */
  targetId: "projectId",
  copiesKept: 5,
  schedule: "le 1er et le 15 du mois",
  run: backupTarget,
  diagnose,
});

async function backupTarget(target, ctx) {
  const { name, projectId } = target;
  if (!projectId) throw new Error(`the target "${name}" carries no database id`);
  const today = ctx.now.toISOString().slice(0, 10);
  const R = `bk-${name}-r-`;
  const A = `bk-${name}-a-`;

  const { branches } = await call(ctx, "GET", `/projects/${projectId}/branches`);
  const main = branches.find((b) => b.default);
  if (!main) throw new Error("no default branch found");

  // Only a copy whose name ends with a DATE takes part in the rotation. One that carries the
  // prefix and something else (renamed by hand) used to freeze the aging cycle in silence: its
  // age read as "not a number", so nothing was ever old enough, and no new one was ever due.
  const dated = (prefix) =>
    branches
      .filter((b) => b.name.startsWith(prefix) && DATE.test(b.name.slice(prefix.length)))
      .sort((a, b) => b.name.localeCompare(a.name)); // newest first
  for (const b of branches) {
    const prefix = [R, A].find((p) => b.name.startsWith(p));
    if (prefix && !DATE.test(b.name.slice(prefix.length))) ctx.warn(`[${name}] "${b.name}" carries a backup prefix but no date: left alone, never rotated.`);
  }
  const rolling = dated(R);
  const aging = dated(A);

  const newR = `${R}${today}`;
  if (!rolling.find((b) => b.name === newR)) {
    await call(ctx, "POST", `/projects/${projectId}/branches`, { branch: { name: newR, parent_id: main.id } });
    ctx.log(`[${name}] +rolling ${newR}`);
  }
  const allR = [newR, ...rolling.map((b) => b.name).filter((n) => n !== newR)];
  for (const old of allR.slice(2)) {
    const b = branches.find((x) => x.name === old);
    if (b) {
      await call(ctx, "DELETE", `/projects/${projectId}/branches/${b.id}`);
      ctx.log(`[${name}] -rolling ${old}`);
    }
  }

  const newest = aging[0];
  if (!newest || ageInDays(newest.name.slice(A.length), ctx.now) > 90) {
    const newA = `${A}${today}`;
    if (!aging.find((b) => b.name === newA)) {
      await call(ctx, "POST", `/projects/${projectId}/branches`, { branch: { name: newA, parent_id: main.id } });
      ctx.log(`[${name}] +aging ${newA}`);
    }
  }
  for (const old of aging) {
    if (ageInDays(old.name.slice(A.length), ctx.now) > 270) {
      await call(ctx, "DELETE", `/projects/${projectId}/branches/${old.id}`);
      ctx.log(`[${name}] -aging ${old.name}`);
    }
  }
  ctx.log(`[${name}] snapshot cycle complete`);
}

/** A raw error turned into plain words plus a ready-to-paste prompt for Claude Code. Each
 *  prompt must stand alone: whoever pastes it has only the email in front of them. It sends
 *  them to the harness's own commands (the database facade), never to a raw API call, and a
 *  command that writes (a key put back on the clock, a target removed) is PROPOSED, never
 *  dictated. The provider's own words never go into a prompt from here: the clock appends
 *  them, fenced as data (worker.js, asData), since an email is a channel nobody
 *  authenticates (3.2.4). */
function diagnose(target, message) {
  // Classify on the response body only: the request path always contains "/branches", which
  // would otherwise make every error look copy-related.
  const detail = message.replace(/^[A-Z]+ \/\S* -> \d+:\s*/, "");
  const authFailed = /-> 40[13]:/.test(message);
  // A database deleted at the provider but still registered answers 404 on its first call.
  const gone = /-> 404:/.test(message);
  const storageCapped = /storage/i.test(detail) && /(limit|exceed|quota)/i.test(detail);
  const copiesCapped = !storageCapped && /branch/i.test(detail) && /(limit|exceed|maximum|quota|allow)/i.test(detail);
  const from = "Depuis le dossier du plugin Hypervibe";

  if (copiesCapped) {
    return {
      cause: `La base a atteint le plafond de copies de son plan chez ${displayName} (${PLAN.perDatabase.copies} sur le plan gratuit, la copie principale comprise).`,
      impact: "Aucune sauvegarde n'a été créée, et la rotation des anciennes n'a pas eu lieu non plus (l'horloge crée avant de purger). La base reste bloquée tant que des copies ne sont pas supprimées.",
      prompt: `La sauvegarde automatique de la base "${target.name}" échoue parce qu'elle a atteint le plafond de copies de son plan. ${from}, liste ses copies (node scripts/db/db.mjs copies ${target.name}) et classe-les : la copie principale, les sauvegardes automatiques (bk-${target.name}-r-<date> = récentes, bk-${target.name}-a-<date> = anciennes) et tout le reste (copies manuelles, bases d'essai). Propose-moi lesquelles supprimer pour redescendre à 6 copies au plus, en gardant la principale et les sauvegardes automatiques les plus récentes. Ne supprime rien sans mon accord explicite (la commande est node scripts/db/db.mjs delete-copy ${target.name} <copie>).`,
    };
  }
  if (authFailed) {
    return {
      cause: `${displayName} a refusé la clé de l'horloge (401 ou 403).`,
      impact: "Aucune base n'a pu être sauvegardée tant que la clé n'est pas rétablie.",
      prompt: `L'horloge des tâches planifiées n'arrive plus à appeler ${displayName}, qui répond 401 ou 403. ${from}, vérifie que la clé rangée au coffre est toujours valide (node scripts/db/db.mjs status). Si elle l'est, propose-moi de la remettre sur l'horloge (node scripts/clock/clock.mjs refresh-secrets, qui l'y écrit sans jamais l'afficher) et attends mon accord : n'écris aucun secret et ne redéploie rien sans lui. Sinon, dis-moi d'en créer une nouvelle chez ${displayName} et de la ranger au coffre, puis propose-moi cette même commande.`,
    };
  }
  if (gone) {
    return {
      cause: `${displayName} ne trouve plus cette base (404) : elle a sans doute été supprimée, ou déplacée dans une autre organisation.`,
      impact: "Cette cible échouera à chaque passage tant qu'elle reste inscrite. Les autres bases, elles, sont bien sauvegardées.",
      prompt: `La sauvegarde automatique de la base "${target.name}" (identifiant ${target.projectId}) échoue parce que ${displayName} répond 404 : la base n'existe plus sous cet identifiant. ${from}, liste mes bases (node scripts/db/db.mjs list) pour vérifier si elle a été supprimée ou si elle a changé d'identifiant. Si elle a bien été supprimée, propose-moi de retirer sa sauvegarde de l'horloge (node scripts/clock/clock.mjs unregister --project ${target.name} --task ${target.task ?? "db-backup"}, qui redéploie l'horloge) et attends mon accord. Si elle existe sous un autre identifiant, dis-le-moi avant de toucher à quoi que ce soit.`,
    };
  }
  if (storageCapped) {
    return {
      cause: `La base a atteint le plafond de stockage de son plan chez ${displayName} (${PLAN.perDatabase.storageGB} Go sur le plan gratuit).`,
      impact: "La création d'une copie échoue, et les écritures en base sont probablement bloquées elles aussi.",
      prompt: `La base "${target.name}" a atteint le plafond de stockage de son plan, ce qui bloque la sauvegarde automatique et probablement les écritures en base. ${from}, regarde sa consommation (node scripts/db/db.mjs quotas) et la taille de ses tables (node scripts/db/run-sql.mjs avec une requête sur pg_total_relation_size, depuis le dossier du projet), puis propose-moi quoi purger ou archiver. Ne supprime aucune donnée sans mon accord explicite.`,
    };
  }
  return {
    cause: `Erreur inattendue de ${displayName}.`,
    impact: "Cette base n'a pas été sauvegardée lors de ce passage.",
    prompt: `La sauvegarde automatique de la base "${target.name}" (identifiant ${target.projectId}) a échoué. ${from}, vérifie l'état du compte et de la base (node scripts/db/db.mjs status, puis node scripts/db/db.mjs find ${target.name}). Les jobs de l'horloge se lisent avec node scripts/clock/clock.mjs jobs. Diagnostique la cause et propose-moi un correctif, sans rien modifier ni redéployer avant mon accord.`,
  };
}

// ── kind "quota": the database part of the quota watch ──────────────────────
//
// Watches the three ceilings of the free plan, each of them PER DATABASE (plan.js). Outgoing
// traffic is the headline: it scales with how OFTEN the data is read, not with how big the
// database is, so the smallest project can be the one that reaches its ceiling.

export const usage = Object.freeze({ check: checkUsage });

/** What the watch says when Neon wants to know which organisation to read (after the clock's
 *  "Neon: " prefix): where the identifier is, what records it (the database facade), and what
 *  puts it on the watch. */
const ORG_REQUIRED =
  "il faut lui dire quelle organisation lire (« org_id is required »), et la veille ne la connaît pas : elle ne voit aucune de tes bases, ni leurs dépassements. " +
  "Relève l'identifiant de ton organisation dans la console Neon (Organization settings, il commence par org-), demande à Claude Code de le ranger comme organisation de ta base " +
  "(node scripts/db/db.mjs scope --set <identifiant>), puis relance /quotas : il remet la veille à jour.";

async function checkUsage(config, ctx) {
  // `neonThresholdPct` and `neonOrgId`: the names a registry written before the seam carries.
  const pct = parseFloat(config.dbThresholdPct ?? config.neonThresholdPct ?? 60);
  if (!Number.isFinite(pct) || pct <= 0) return [];

  // The listing is scoped to ONE organisation, and silently answers for the account's default
  // one when none is named. A watch pointed at the wrong organisation reports nothing for
  // ever, which reads exactly like "everything is fine".
  // The watch is the ACCOUNT's, and its dbScope is what the database facade settled on this
  // machine: on another stack, another provider's part of the account (another organisation's
  // UUID). Taken for Neon's, the listing answered 404 every morning and no database was watched
  // (26/11/2026). Only a value of Neon's own shape (org-...) is Neon's.
  const ofNeon = (v) => (/^org-[A-Za-z0-9-]+$/.test(String(v ?? "")) ? String(v) : "");
  const orgId = ofNeon(config.dbScope) || ofNeon(config.neonOrgId) || ofNeon(ctx.secrets.NEON_ORG_ID) || "";
  const scope = orgId ? `&org_id=${encodeURIComponent(orgId)}` : "";
  let listing;
  try {
    listing = await call(ctx, "GET", `/projects?limit=400${scope}`);
  } catch (e) {
    // Named nowhere, some accounts get an outright refusal instead of the default organisation's
    // answer: 400 "org_id is required" (a participant's clock, 08/10/2026, fixed in 3.4.8). The
    // watch then reads no database at all. Neon's words say neither where the identifier is nor
    // what records it: the email says both, and never repeats Neon's reply (a person reads it).
    if (!orgId && /-> 4\d\d:/.test(String(e?.message)) && /org_id is required/i.test(String(e?.message))) throw new Error(ORG_REQUIRED);
    throw e;
  }
  const { projects } = listing;
  if (!projects?.length) return [];

  // The list carries the storage but NOT the consumption counters: each database is read.
  const details = (
    await Promise.all(
      projects.map((p) =>
        call(ctx, "GET", `/projects/${p.id}`)
          .then((d) => d.project)
          .catch((e) => {
            ctx.warn(`[${provider}] ${p.name}: ${e.message}`);
            return null;
          }),
      ),
    )
  ).filter(Boolean);

  const cap = PLAN.perDatabase;
  const alert = (p, metric, used, unit, ceiling, digits, hint) => ({
    service: `${displayName} / ${p.name}`,
    metric,
    used: `${used.toFixed(digits)} ${unit}`,
    threshold: `${pct} % du plafond`,
    limit: `${ceiling} ${unit} (par projet)`,
    pctOfLimit: `${((used / ceiling) * 100).toFixed(1)} %`,
    hint,
  });
  const alerts = [];
  let top = { name: "-", gb: 0 };
  for (const p of details) {
    const egressGB = (p.data_transfer_bytes || 0) / GB;
    if (egressGB > top.gb) top = { name: p.name, gb: egressGB };
    if (egressGB >= (cap.egressGB * pct) / 100) {
      alerts.push(alert(p, "Egress du mois", egressGB, "GB", cap.egressGB, 3, "Cherche ce qui LIT en boucle, pas ce qui est gros : polling à intervalle court, requête sans pagination, ou fonction serverless qui refait la même requête sans cache. C'est le profil type d'une synchro temps réel ou d'un polling agressif."));
    }
    const computeH = (p.compute_time_seconds || 0) / 3600;
    if (computeH >= (cap.computeHours * pct) / 100) {
      alerts.push(alert(p, "Compute du mois", computeH, "CU-h", cap.computeHours, 1, "Une requête lourde, ou une base qui ne se rendort plus. Regarde si quelque chose l'interroge en permanence (polling, tâche planifiée trop fréquente, page sans cache)."));
    }
    const storageGB = (p.synthetic_storage_size || 0) / GB;
    if (storageGB >= (cap.storageGB * pct) / 100) {
      alerts.push(alert(p, "Stockage", storageGB, "GB", cap.storageGB, 3, "Au plafond, les écritures échouent. Purge les vieilles lignes, ou supprime des copies de sauvegarde qui divergent beaucoup de la copie principale."));
    }
  }
  if (!alerts.some((a) => a.metric === "Egress du mois")) {
    ctx.log(`${displayName} egress OK: top project ${top.name} at ${top.gb.toFixed(3)} GB / ${cap.egressGB} GB per project (${pct} % threshold).`);
  }
  return alerts;
}
