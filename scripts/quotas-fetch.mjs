#!/usr/bin/env node
// quotas-fetch.mjs - Deterministic core for /quotas.
//
// Fetches free-tier usage in parallel from the services below, outputs a single
// JSON document on stdout. Claude (in skills/quotas/SKILL.md) renders the
// human-friendly table + verdicts.
//
// Services covered:
//   - the project's database      via the database facade (scripts/db/db.mjs)
//   - the file storage           via the storage facade (scripts/storage/storage.mjs)
//   - the clock of the scheduled jobs  via the clock facade (scripts/clock/clock.mjs)
//   - the forge's automation minutes  via the forge facade (scripts/forge/forge.mjs), where its
//                                key may read the month's usage report
//   - the email senders         via the email facade (scripts/email/email.mjs): every sender
//                                this harness ships whose account key is in the vault, its
//                                module's quotas() (sent today and this month, the plan's
//                                allowance dated in the module)
//   - the site's host            via the host facade (scripts/host/host.mjs) - partial
//                                (deployments and sites; traffic and compute are not
//                                given by the host's API: its usage page is linked)
//
// Each service runs against a budget (BUDGET_MS, and LONG_BUDGET_MS for the database, which reads
// each database's counters): past it, it is reported « délai dépassé » and the report goes out
// with the others, never held up by one service (revue finale, 2.17). Each request of a provider
// is bounded in its own module too. One service down doesn't kill the run - Promise.allSettled
// ensures every result is collected.
//
// Usage:
//   node quotas-fetch.mjs
//
// Output (stdout): one JSON document, {fetchedAt, billingCycle, services}.
// Exit code: always 0 unless a fatal setup error occurs (then 1 with a JSON
// {"_error": "..."} on stderr).

import { openDb } from "./db/db.mjs";
import { openHost } from "./host/host.mjs";
import { openClock } from "./clock/clock.mjs";
import { openForge } from "./forge/forge.mjs";

// ─── Time helpers ─────────────────────────────────────────────────────
const NOW = new Date();
const MONTH_START = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), 1));
const MONTH_END = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth() + 1, 1));
const DAY_START = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), NOW.getUTCDate()));

const billingCycle = {
  monthStart: MONTH_START.toISOString(),
  monthEnd: MONTH_END.toISOString(),
  dayStart: DAY_START.toISOString(),
  daysElapsedInMonth: Math.floor((NOW - MONTH_START) / 86400000),
  daysRemainingInMonth: Math.ceil((MONTH_END - NOW) / 86400000),
};

function asMetric(name, used, limit, unit, scope = "account-month") {
  return {
    name,
    used: Math.round(used * 1000) / 1000,
    limit,
    unit,
    pctUsed: limit ? Math.round((used / limit) * 1000) / 10 : null,
    scope,
  };
}

// ─── Keys: every one read BEFORE the first request leaves ────────────────────
//
// Reading the vault is synchronous and slow (about four seconds a field, measured on
// 20/09/2026), and a synchronous read stops the whole process: the timers of the requests
// already in flight keep running, and expire during it. A service then comes out "too slow"
// when its answer had arrived. So main() reads every key first (readEveryKey), each one ONCE,
// and a service takes its key from KEYS or from an opened facade: NOTHING in a service reads
// the vault, the registry or a file by itself. The recette holds this (test-db-contract.mjs):
// outside this block, no reader is called.

// A key is named after what it serves in the report (the clock of the scheduled jobs, the
// email, the hosting), like the capabilities of the stack: never after who provides it.

/** The four facades, opened with their credential read (`eager`), or the error that says why.
 *  The host's credential is the one its facade finds (a token in the environment, the sign-in of
 *  the host's own tool on this machine, then the vault), read like every other script. */
const settle = (p) => p.then((value) => ({ value }), (error) => ({ error }));
let databaseOpened = null;
let storageOpened = null;
let hostOpened = null;
let clockOpened = null;
let forgeOpened = null;

/** The email senders: each shipped one, its account key read here (a closed vault said, never
 *  "not configured", S32), its module opened with that key; or the error that says why. */
let emailOpened = [];

async function readEveryKey() {
  const email = await import("./email/email.mjs");
  const { managementCredential } = await import("./email/credentials.mjs");
  emailOpened = [];
  for (const { provider, meta } of await email.shippedProviders()) {
    let key;
    try {
      key = managementCredential(meta.secret)();
    } catch (error) {
      emailOpened.push({ provider, meta, error });
      continue;
    }
    emailOpened.push({ provider, meta, ...(await settle(email.openEmail({ provider, projectDir: process.cwd(), credential: () => key }))) });
  }
  const { openStorage } = await import("./storage/storage.mjs");
  databaseOpened = await settle(openDb({ projectDir: process.cwd(), eager: true }));
  storageOpened = await settle(openStorage({ projectDir: process.cwd(), eager: true }));
  hostOpened = await settle(openHost({ projectDir: process.cwd(), eager: true }));
  clockOpened = await settle(openClock({ projectDir: process.cwd(), eager: true }));
  forgeOpened = await settle(openForge({ projectDir: process.cwd() }));
}
// ─── End of the keys ─────────────────────────────────────────────────

// ─── Service: the database ────────────────────────────────────────────────────
//
// Limits: the database module's limits(), in ONE dated place (scripts/db/contract.mjs, rule 6).
//
// IMPORTANT: BOTH storage and compute are per-project on Free Plan (not
// account-wide!). Summing across projects and comparing to a single budget
// is doubly wrong. We surface the heaviest project for each metric (the one
// closest to its own per-project cap), plus list any project that's already
// over its limit.
export async function fetchDatabase(opened = databaseOpened) {
  // The database side comes from the project's database module, through the facade
  // (scripts/db/db.mjs): its consumption per database, and its ceilings from limits(), in
  // ONE dated place. No provider is named here, and no number is typed here.
  // Opened by readEveryKey(), its key already read: nothing blocks from here on.
  if (opened.error) {
    const e = opened.error;
    if (e?.code === 2 || e?.code === 3) return svc("db", "Base de données", false, [], "Coffre-fort verrouillé : la clé de la base n'a pas pu être lue. Déverrouille-le puis réessaie (rien n'est à reconfigurer).");
    if (e?.code === 7) return svc("db", "Base de données", false, [], `Clé de la base non configurée (coffre-fort). \`/start-hypervibe-code\` la met en place. ${String(e.message || "").slice(0, 160)}`);
    return svc("db", "Base de données", false, [], e?.message || String(e));
  }
  const db = opened.value;
  const label = `${db.displayName} (Postgres)`;
  let q;
  try {
    // The module reads each database's counters, eight at a time: the whole block has the
    // long budget of safeRun, not the default one.
    q = await db.module.quotas();
  } catch (e) {
    // Un coffre verrouillé (2) ou une session expirée (3) n'est pas une clé absente : le dire,
    // sinon la personne part créer une seconde clé pour un service déjà configuré.
    if (e?.code === 2 || e?.code === 3) return svc(db.provider, label, false, [], "Coffre-fort verrouillé : la clé de la base n'a pas pu être lue. Déverrouille-le puis réessaie (rien n'est à reconfigurer).");
    if (e?.code === 7) return svc(db.provider, label, false, [], `Clé de ${db.displayName} non configurée (coffre-fort). \`/start-hypervibe-code\` la met en place.`);
    return svc(db.provider, label, false, [], e?.message || String(e));
  }

  const L = q.ceilings;
  // Only what the provider gave: a counter it does not return is not a zero.
  const said = (v) => typeof v === "number" && Number.isFinite(v);
  const view = q.databases.filter((d) => !d.unread).map((d) => ({ name: d.name, storageGB: d.storageGB, storageFrom: d.storageFrom ?? null, computeH: d.computeHours, egressGB: d.egressGB }));
  // Sorted on a counter, those the provider did not give last: a null is never a zero.
  const by = (k) => [...view].sort((a, b) => (said(b[k]) ? b[k] : -1) - (said(a[k]) ? a[k] : -1));
  const heaviestStorage = by("storageGB")[0] || { name: "-", storageGB: 0 };
  const heaviestCompute = by("computeH")[0] || { name: "-", computeH: 0 };
  const heaviestEgress = by("egressGB")[0] || { name: "-", egressGB: 0 };
  const overStorageLimit = view.filter((p) => said(p.storageGB) && p.storageGB > L.storageGB);
  const overComputeLimit = view.filter((p) => p.computeH > L.computeHours);
  const overEgressLimit = view.filter((p) => p.egressGB > L.egressGB);

  // The ceilings only bind the free plan: a paid plan sees its consumption without a bar.
  const isFree = q.ceilingsApply === true;
  // Never a green 0 % on a size nobody read (the corrective 3.4.16 / 2.4.15, reported in R5c): no
  // database's size could be read, or every one weighs 0 while some of them compute or send data
  // (an empty database still weighs a few megabytes). The storage is then "unavailable", with why,
  // and no figure. A size read on the database's own counter, or not at all, is said in the note.
  const sizeUnread = view.filter((p) => !said(p.storageGB)).map((p) => p.name);
  const sizeFromCounter = view.filter((p) => p.storageFrom === "project").map((p) => p.name);
  const storageBlind = view.length > 0 && (sizeUnread.length === view.length || (view.every((p) => !said(p.storageGB) || p.storageGB === 0) && view.some((p) => (p.computeH ?? 0) > 0 || (p.egressGB ?? 0) > 0)));
  const storageBlindReason = !storageBlind
    ? null
    : sizeUnread.length === view.length
      ? `${db.displayName} n'a donné la taille d'aucune base.`
      : `${db.displayName} donne 0 octet pour chaque base alors que du calcul ou du trafic sortant est compté : la taille n'est pas lisible ici.`;
  const totalStorageGB = view.reduce((n, p) => n + (said(p.storageGB) ? p.storageGB : 0), 0);
  const metrics = [
    storageBlind
      ? { name: "Storage projet le + gros", used: null, limit: isFree && said(L.storageGB) ? L.storageGB : null, unit: "GB", pctUsed: null, scope: "per-project-month", unavailable: `${storageBlindReason} À vérifier dans la console de ${db.displayName}.` }
      : said(heaviestStorage.storageGB) ? asMetric(`Storage projet le + gros (${heaviestStorage.name})`, heaviestStorage.storageGB, isFree ? L.storageGB : null, "GB", "per-project-month") : null,
    // The free plan may cap the storage of all the databases together too, apart from the cap of
    // each one (the module says it in account.storageGBMax).
    isFree && said(q.account?.storageGBMax) && !storageBlind ? asMetric(`Storage total (${view.length} projets)`, totalStorageGB, q.account.storageGBMax, "GB", "account") : null,
    said(heaviestCompute.computeH) ? asMetric(`Compute projet le + actif (${heaviestCompute.name})`, heaviestCompute.computeH, isFree ? L.computeHours : null, "h", "per-project-month") : null,
    said(heaviestEgress.egressGB) ? asMetric(`Egress projet le + gourmand (${heaviestEgress.name})`, heaviestEgress.egressGB, isFree ? L.egressGB : null, "GB", "per-project-month") : null,
    asMetric("Projets actifs", q.account.databases, isFree ? q.account.databasesMax : null, "projets", "account"),
  ].filter(Boolean);
  const unsaid = view.length > 0 && [heaviestStorage.storageGB, heaviestCompute.computeH, heaviestEgress.egressGB].some((v) => !said(v));

  const overParts = [];
  if (overStorageLimit.length) overParts.push(`storage > ${L.storageGB} GB sur ${overStorageLimit.length} projet(s) : ${overStorageLimit.map((p) => p.name).join(", ")}`);
  if (overComputeLimit.length) overParts.push(`compute > ${L.computeHours} h sur ${overComputeLimit.length} projet(s) : ${overComputeLimit.map((p) => p.name).join(", ")}`);
  if (overEgressLimit.length) overParts.push(`egress > ${L.egressGB} GB sur ${overEgressLimit.length} projet(s) : ${overEgressLimit.map((p) => p.name).join(", ")}`);
  const unread = q.databases.filter((d) => d.unread).map((d) => d.name);
  const sizeNote = storageBlind
    ? ` ⚠️ Stockage indisponible : ${storageBlindReason}`
    : (sizeFromCounter.length ? ` Taille de ${sizeFromCounter.length} base(s) (${sizeFromCounter.join(", ")}) lue sur le compteur de la base : le détail n'a pas répondu.` : "") +
      (sizeUnread.length ? ` ⚠️ Taille illisible pour ${sizeUnread.length} base(s) (${sizeUnread.join(", ")}) : laissée de côté, à vérifier dans la console de ${db.displayName}.` : "");

  const note = (isFree
    ? `${q.plan === "unknown" ? "Plan non déterminé : plafonds du plan gratuit affichés par prudence" : "Plan Free détecté"} (plafonds relus le ${q.checkedOn}). Limites par projet : ${ceilingsSaid(L) || "aucune donnée par le fournisseur"}.${said(q.account.storageGBMax) ? ` Stockage de toutes les bases ensemble : ${q.account.storageGBMax} GB au plus.` : ""}${said(q.account.databasesMax) ? ` Account : ${q.account.databasesMax} projets max.` : ""}${overParts.length ? " ⚠️ " + overParts.join(" ; ") : ""}`
    : `Plan ${q.planName ?? q.plan} détecté. Pas de plafond dur (facturation à l'usage). Les chiffres ci-dessus reflètent ta consommation ce mois.${unsaid ? " Le fournisseur ne rend pas tous les compteurs : seuls ceux qu'il donne sont montrés." : ""}${q.price ? ` Une heure d'éveil coûte au moins ${Number(q.price.perAwakeHour).toFixed(2).replace(".", ",")} ${q.price.currency === "EUR" ? "€" : q.price.currency} : une base sollicitée plus souvent que son délai de veille reste éveillée en continu.` : ""}`)
    + sizeNote
    + (unread.length ? ` Non lus : ${unread.join(", ")}.` : "")
    // What the module says of its own plan (a pause, a plan read or not), relayed (revue finale, 2.12).
    + (q.note ? ` ${q.note}` : "")
    + (q.organisation ? ` ${q.organisation}` : "");

  const breakdown = view.length > 1 ? by("storageGB").map((p) => ({
    label: p.name,
    // A size nobody read stays absent, never a zero (the corrective 3.4.16, reported in R5c).
    storageGB: said(p.storageGB) && !storageBlind ? Math.round(p.storageGB * 1000) / 1000 : null,
    ...(!said(p.storageGB) || storageBlind ? { storageUnread: true } : {}),
    // A counter the provider does not give stays absent, never a zero (revue finale, 2.12).
    computeH: said(p.computeH) ? Math.round(p.computeH * 100) / 100 : null,
    egressGB: said(p.egressGB) ? Math.round(p.egressGB * 1000) / 1000 : null,
    overStorage: said(p.storageGB) && p.storageGB > L.storageGB,
    overCompute: p.computeH > L.computeHours,
    overEgress: p.egressGB > L.egressGB,
  })) : null;

  // The month's cost as the module says it (free, or not estimated), gathered by main().
  return svc(db.provider, label, true, metrics, note, breakdown, q.cost ? { cost: { service: db.provider, label: db.displayName, ...q.cost } } : null);
}

/** The ceilings a database's plan gives, only those it gives: a ceiling the provider does not have
 *  (no compute hours, say) is left out, never written "null" (revue finale, 2.12). */
function ceilingsSaid(L) {
  const n = (v) => typeof v === "number" && Number.isFinite(v);
  return [n(L.storageGB) ? `${L.storageGB} GB storage` : null, n(L.computeHours) ? `${L.computeHours} h compute` : null, n(L.egressGB) ? `${L.egressGB} GB egress par mois` : null].filter(Boolean).join(" · ");
}

// ─── Service: the clock of the scheduled jobs, through the clock facade ─────
// Its consumption and its ceilings come from the clock module chosen for this machine
// (scripts/clock/): this file does not know which provider makes the clock tick.
async function fetchClock() {
  // Opened by readEveryKey(), its key already read: nothing blocks from here on.
  const said = (e) =>
    e?.code === 2 || e?.code === 3
      ? "Coffre fermé : ouvre-le, puis relance /quotas."
      : e?.code === 7
        ? `Horloge des tâches planifiées pas encore en place sur ce compte (\`/start-hypervibe-code\` la met en place) : ${String(e.message || "").slice(0, 160)}`
        : `Horloge : ${String(e?.message || e).slice(0, 200)}`;
  if (clockOpened.error) return svc("clock", "Tâches planifiées", false, [], said(clockOpened.error));
  const st = clockOpened.value;
  const label = `${st.displayName} (tâches planifiées)`;
  try {
    const q = await st.module.quotas({ now: NOW });
    const metrics = (q.metrics || []).map((m) => asMetric(m.name, m.used, m.limit, m.unit, m.scope));
    return svc("clock", label, Boolean(q.available) && metrics.length > 0, metrics, q.note || null);
  } catch (e) {
    return svc("clock", label, false, [], said(e));
  }
}

// ─── Service: the forge's automation minutes, through the forge facade ─────
// The deployments, the previews and the scheduled tasks of the repositories all run on the
// account's monthly automation minutes, and once they are spent the deployments stop too (lot 7,
// defect 20). What was used comes from the forge's module (scripts/forge/): this file does not know
// which forge keeps the code. A report the key may not read is said, with where to read it.
async function fetchForge() {
  const said = (e) => `Forge : ${String(e?.message || e).slice(0, 200)}`;
  if (forgeOpened.error) return svc("forge", "Automatismes du dépôt", false, [], said(forgeOpened.error));
  const st = forgeOpened.value;
  const label = `${st.displayName} (minutes d'automatismes)`;
  try {
    const q = await st.module.quotas();
    const metrics = (q.metrics || []).filter((m) => Number.isFinite(Number(m.used))).map((m) => asMetric("Minutes d'automatismes ce mois", Number(m.used), Number.isFinite(Number(m.included)) ? Number(m.included) : null, "min", "account-month"));
    const billed = (q.metrics || []).reduce((n, m) => n + (Number.isFinite(Number(m.billed)) ? Number(m.billed) : 0), 0);
    const note = [q.note || null, billed > 0 ? `${billed} minute(s) facturée(s) au-delà de ce que la formule inclut.` : null].filter(Boolean).join(" ") || null;
    return svc("forge", label, Boolean(q.available) && metrics.length > 0, metrics, note);
  } catch (e) {
    return svc("forge", label, false, [], said(e));
  }
}

// ─── Service: file storage, through the storage facade ──────────────
// The usage and the free-tier ceilings come from the storage module chosen for this
// machine (scripts/storage/): this file does not know which provider keeps the files.
export async function fetchStorage(opened = storageOpened) {
  // Opened by readEveryKey(), its key already read: nothing blocks from here on. (`opened`:
  // recettes only, a facade opened on a stand-in.)
  if (opened.error) {
    const e = opened.error;
    const why = e?.code === 2 || e?.code === 3
      ? "Coffre fermé : ouvre-le, puis relance /quotas."
      : e?.code === 7
        ? `Stockage pas encore en place sur ce compte (lance \`/add-storage\`) : ${String(e.message || "").slice(0, 160)}`
        : `Stockage : ${String(e?.message || e).slice(0, 200)}`;
    return svc("storage", "Stockage de fichiers", false, [], why);
  }
  const st = opened.value;
  const label = `${st.displayName} (stockage)`;
  try {
    const q = await st.module.quotas({ now: NOW });
    const metrics = (q.metrics || []).map((m) => asMetric(m.name, m.used, m.limit, m.unit, m.scope));
    // Each bucket with its size where the module measures it (the corrective 3.4.16, reported in
    // R5c), and the month's cost of the storage where the module estimates it, gathered by main().
    return svc("storage", label, Boolean(q.available) && metrics.length > 0, metrics, q.note || null, q.breakdown?.length ? q.breakdown : null, q.cost ? { cost: { service: "storage", label: st.displayName, ...q.cost } } : null);
  } catch (e) {
    const note = e.code === 2 || e.code === 3
      ? "Coffre fermé : ouvre-le, puis relance /quotas."
      : e.code === 7
        ? `Stockage pas encore en place sur ce compte (lance \`/add-storage\`) : ${String(e.message || "").slice(0, 160)}`
        : `Stockage : ${String(e.message || e).slice(0, 200)}`;
    return svc("storage", label, false, [], note);
  }
}

// ─── Service: the email senders, through their facade (lot 8, step 5d) ────────
//
// Each shipped sender, its key read in the keys block: its module's quotas() says what was sent
// today and this month, and its plan's allowance, dated where the module read it (a sender that does
// not tell its plan through its API gives its free plan's figures; one that does, its own).
async function fetchEmailSenders() {
  return Promise.all(
    emailOpened.map(async ({ provider, meta, value, error }) => {
      const label = `${meta.displayName ?? provider} (email)`;
      if (error) {
        const locked = error.code === 2 || error.code === 3;
        const absent = error.code === 4 || error.code === 5 || error.code === 7;
        return svc(provider, label, false, [], locked ? "Coffre-fort verrouillé - déverrouille-le puis réessaie." : absent ? `Pas de clé ${meta.displayName ?? provider} au coffre (item ${meta.secret?.item ?? "?"}).` : `Clé non lue : ${String(error.message || error).slice(0, 200)}`);
      }
      // One sender that fails never hides the others: its own line, with its reason. A single
      // Promise.all let one refusal (a key disabled after 90 days, a 429) take every sender's
      // figures with it, under a line named "email" (final review, 20/10/2026).
      let q;
      try {
        q = await value.module.quotas();
      } catch (e) {
        const aborted = e?.name === "AbortError" || /aborted/i.test(e?.message || "");
        const note = e?.code === 2 || e?.code === 3
          ? "Coffre-fort verrouillé - déverrouille-le puis réessaie."
          : aborted
            ? "Service trop lent à répondre (délai dépassé) : relance /quotas."
            : `${meta.displayName ?? provider} : ${String(e?.message || e).slice(0, 200)}`;
        return svc(provider, label, false, [], note);
      }
      const a = q.allowance ?? {};
      const metrics = [];
      if (q.sent?.today !== null && q.sent?.today !== undefined) metrics.push(asMetric("Emails aujourd'hui", q.sent.today, a.emailsPerDay ?? null, "emails", "account-day"));
      if (q.sent?.month !== null && q.sent?.month !== undefined) metrics.push(asMetric("Emails ce mois", q.sent.month, a.emailsPerMonth ?? null, "emails", "account-month"));
      const note = [q.planSaid ?? null, q.sent?.complete === false ? "Envois du mois lus en partie (usage très élevé ?)" : null, q.checked ? `plafonds relevés le ${q.checked}` : null].filter(Boolean).join(" ; ") || null;
      return svc(provider, label, true, metrics, note);
    }),
  );
}

// ─── Service: the site's host (plan-aware - partial) ─────────────────
//
// Through the host's facade: its module reads the plan of the space the account creates its sites
// in, the deployments of the month and the number of sites (every page), and says where the usage
// page is. Traffic and compute are not given by the host's API: that page is linked, and no figure
// is written here (rule 8 of the host contract: what a plan allows is dated, in the module).
export async function fetchHost(opened = hostOpened) {
  // (`opened`: recettes only, a facade opened on a stand-in.)
  if (opened?.error) {
    const e = opened.error;
    // A closed vault is an answer of its own, never a host out of reach (final review, 3.19).
    if (e?.code === 2 || e?.code === 3) return svc("host", "Hébergement", false, [], "Coffre-fort verrouillé : la clé de l'hébergement n'a pas pu être lue. Déverrouille-le puis réessaie.");
    return svc("host", "Hébergement", false, [], `Hébergeur non joignable : ${String(e?.message || e).slice(0, 200)}`);
  }
  const st = opened.value;
  const label = `${st.displayName} (hébergement)`;
  const q = await st.module.quotas();
  // The plan as the module names it: this script knows no host's plans (final review, 3.19).
  const plan = q.planName ?? q.plan;
  // The month's cost where the module reads it (the corrective 3.4.16, reported in R5c), gathered
  // by main().
  const cost = q.cost ? { cost: { service: "host", label: st.displayName, ...q.cost } } : null;
  if (!q.measured) return svc(st.provider, label, false, [], `Plan ${plan}. Consommation non lue : ${q.reason ?? "raison inconnue"}.`, null, cost);
  const usage = q.dashboard ?? q.ceilings?.url;
  return svc(
    st.provider,
    label,
    "partial",
    [
      asMetric("Déploiements ce mois", q.measured.deploymentsThisMonth, null, "deploys", "account-month"),
      ...(Number.isInteger(q.measured.sites) ? [asMetric("Projets", q.measured.sites, null, "projets", "account")] : []),
    ],
    `Plan ${plan} détecté. Le trafic et le calcul ne sont pas donnés par l'API de l'hébergeur : voir ${usage}${q.ceilings?.url && q.ceilings.url !== usage ? ` (plafonds du plan : ${q.ceilings.url})` : ""}.`,
    null,
    cost,
  );
}

// ─── The month's cost (the corrective 3.4.16 / 2.4.15, reported in R5c) ──────
// Only what a module reads or computes for sure: the host's own billing on a paid plan, the
// storage beyond its free tier at its published price, a database on its free plan. Nothing is
// guessed: what a module could not read is "unavailable", never $0, and a service that says
// nothing of its cost is named in `notCounted`. The skill shows it only when the person asks about
// cost. Each service carries its item as `cost`; it leaves the service for the report's `cost`.
export function gatherCost(services) {
  const items = [];
  const notCounted = [];
  for (const s of services) {
    if (s.cost) items.push(s.cost);
    else if (s.available !== false) notCounted.push(s.label);
    delete s.cost;
  }
  const counted = items.filter((c) => typeof c.projected === "number" && c.currency === "USD");
  return {
    currency: "USD",
    items,
    projectedTotal: Math.round(counted.reduce((n, c) => n + c.projected, 0) * 100) / 100,
    complete: items.length > 0 && items.every((c) => counted.includes(c)) && notCounted.length === 0,
    notCounted,
  };
}

// ─── Service struct helper ───────────────────────────────────────────
function svc(service, label, available, metrics, note = null, breakdown = null, extras = null) {
  return { service, label, available, metrics, note, breakdown, ...(extras || {}) };
}

// ─── Main ────────────────────────────────────────────────────────────
async function main() {
  // Every synchronous read first (see KEYS), THEN the services in parallel, errors isolated.
  await readEveryKey();
  const fetcherPromises = [
    safeRun("db", fetchDatabase, LONG_BUDGET_MS),
    safeRun("clock", fetchClock),
    safeRun("forge", fetchForge),
    safeRun("storage", fetchStorage),
    safeRun("email", fetchEmailSenders),
    safeRun("host", fetchHost),
  ];

  const settled = await Promise.allSettled(fetcherPromises);

  const services = [];
  for (const res of settled) {
    if (res.status !== "fulfilled") continue;
    const v = res.value;
    if (Array.isArray(v)) services.push(...v);
    else services.push(v);
  }

  const out = {
    fetchedAt: NOW.toISOString(),
    billingCycle,
    services,
    cost: gatherCost(services),
  };

  // A service past its budget may still have a request in flight, bounded by its module: the
  // report is out, nothing waits for it (revue finale, 2.17).
  process.stdout.write(JSON.stringify(out, null, 2) + "\n", () => {
    if (overBudget.size) setTimeout(() => process.exit(0), 1000).unref();
  });
}

// ─── Budgets: no service holds the report up (revue finale, 2.17) ───────────
// Every service races a timer. Both budgets keep the whole run under the two minutes a command
// is given before it is cut off, the keys read first (a few seconds each) included: the report is
// written in one go at the end, and a run cut off says nothing at all.
export const BUDGET_MS = 30_000;
export const LONG_BUDGET_MS = 60_000;
const overBudget = new Set();

// The budget counts the time the process was free to receive an answer, never the time a
// synchronous read held the whole process: a key that a module reads on its first use (the vault
// answers in seven to twelve seconds the first time, a tool of a provider asked synchronously) stops
// every timer's world while their clocks keep running. Counted on the wall clock, those seconds were
// charged to every service at once: on the first run of a machine, five services out of six came out
// « délai dépassé » when their answers had arrived (16/11/2026). So the
// budget advances by small ticks, and a tick that comes late (the loop was held) counts as two ticks
// at most.
export function budgetTick(budgetMs) {
  return Math.max(10, Math.min(250, Math.floor(budgetMs / 10)));
}

export async function safeRun(name, fn, budgetMs = BUDGET_MS) {
  let timer = null;
  const tick = budgetTick(budgetMs);
  const late = new Promise((_, reject) => {
    let spent = 0;
    let last = Date.now();
    timer = setInterval(() => {
      const now = Date.now();
      spent += Math.min(now - last, tick * 2);
      last = now;
      if (spent < budgetMs) return;
      clearInterval(timer);
      overBudget.add(name);
      reject(Object.assign(new Error(`no answer within ${Math.round(budgetMs / 1000)} s`), { name: "TimeoutError", budget: true }));
    }, tick);
  });
  try {
    return await Promise.race([Promise.resolve().then(fn), late]);
  } catch (e) {
    // A delay, the budget's or a request's, is not an outage. The raw message ("This operation
    // was aborted") reads like the service is down and sends the reader chasing a non-existent
    // API problem, so name the real cause.
    const timedOut = e?.name === "AbortError" || e?.name === "TimeoutError" || /aborted/i.test(e?.message || "");
    if (process.env.QUOTAS_DEBUG) console.error("[debug " + name + "]", e?.name, e?.message, e?.stack?.slice(0, 900));
    const note = timedOut
      ? `Délai dépassé : ${e?.budget ? `pas de réponse complète en ${Math.round(budgetMs / 1000)} s` : "le service n'a pas répondu à temps"}. Le compte et la clé sont probablement bons : relance /quotas, et si ça persiste, le service met trop longtemps à lister tes ressources.`
      : `Erreur: ${e.message?.slice(0, 200)}`;
    return svc(name, name, false, [], note);
  } finally {
    clearInterval(timer);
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

if (launchedDirectly()) {
  main().catch((e) => {
    process.stderr.write(JSON.stringify({ _error: e.message }) + "\n");
    process.exit(1);
  });
}
