// index.mjs - The host module for Vercel (scripts/host/contract.mjs).
//
// The management plane is Vercel's REST API, with the token the facade hands over. In the
// person's harness that token is usually the sign-in the Vercel command line left on the
// machine (`localLogin`, below): the command line refreshes its session without always
// rewriting the file, so a refused token is refreshed ONCE, by asking the command line who is
// signed in, then read again.
//
// Extracted on 27/09/2026 from the harness's proven helpers (_vercel-auth.mjs,
// _vercel-projects.mjs, push-env-vars.mjs, vercel/check-deploy.mjs, and the administrator's
// vercel-team.mjs), with the defects the inventory of lot 5 found closed on the way:
//   - a list that fails is an error, never "no project" (rule 4); every list reads every page;
//   - a plan that cannot be read is "unknown", never the free one;
//   - a variable in conflict is updated in place or narrowed, never deleted then recreated
//     (a failed creation used to leave the project without it);
//   - an address is read at the host, never composed from the project's name (rule 5);
//   - a name that answers in several spaces of the account is never settled by picking one.
//
// Accounts (measured on 17/09/2026): a project name is unique inside ONE space (a team, or
// the personal space of older accounts), not across the account. On current accounts
// (`version: "northstar"`), a call without teamId answers for the DEFAULT TEAM, and there is
// no personal space. A project belongs to the account its own record names (`accountId`),
// never to the space that happened to list it.

import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, platform, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCli } from "../../../_spawn.mjs";
import { deploymentUrl, stripAnsi } from "./deploy-output.mjs";
import { EXIT, ProviderError, unsupported } from "../../../stack/contract.mjs";
import { CI_SCRIPT, CI_SECRETS, isPublicVar } from "../../contract.mjs";

/** Loopback only: an environment variable must never be able to send the token to another
 *  host. A recette that runs the harness's scripts as processes aims it at its fake API. */
const API = (() => {
  const override = process.env.HYPERVIBE_HOST_API;
  return override && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(override) ? override : "https://api.vercel.com";
})();
const SETUP = "scripts/host/providers/vercel/SETUP.md";
const PAGE = 100;
const MAX_PAGES = 30;
const DOMAIN = ".vercel.app";

export const meta = {
  capability: "host",
  provider: "vercel",
  displayName: "Vercel",
  build: "source",
  environments: ["production", "preview", "development"],
  previews: "native",
  /** What a viewer of the previews costs, said to the administrator who keeps them to the space
   *  (previewAccess, 2.5.16): Vercel's Pro plan has a free Viewer role (its documentation, read on
   *  02/12/2026, « Viewer Pro »). */
  previewViewers: "A viewer seat (Viewer Pro role) is free on Vercel's Pro plan.",
  /** The host's shared domain, where a site's default address, its previews and its deployments
   *  live: an address there is never a domain of the person's. */
  sharedDomain: DOMAIN,
  /** The variables Vercel sets itself in a deployment: never a third-party service's. */
  injectedEnv: ["VERCEL", "VERCEL_URL", "VERCEL_ENV", "VERCEL_REGION", "VERCEL_BRANCH_URL", "VERCEL_PROJECT_PRODUCTION_URL", "VERCEL_GIT_COMMIT_SHA", "VERCEL_GIT_COMMIT_REF"],
  /** And every one of its prefix: Vercel keeps adding its own (VERCEL_OIDC_TOKEN, the
   *  VERCEL_GIT_* of the commit's author...), which the exact list above would miss. */
  injectedEnvPrefixes: ["VERCEL_"],
  /** Where a request carries its visitor's address (scripts/host/contract.mjs, clientAddress):
   *  Vercel OVERWRITES x-forwarded-for with the public address of whoever reached it, and forwards
   *  no value sent from outside ("to prevent IP spoofing", its request headers reference, read
   *  on 19/11/2026): the header's first value is the visitor's. */
  clientAddress: { header: "x-forwarded-for", take: "first" },
  /** What a deployment reads of itself (scripts/host/contract.mjs, deploymentEnv): VERCEL_ENV says it
   *  runs in production, VERCEL_PROJECT_PRODUCTION_URL holds the production address without its
   *  https:// (the site's address of src/lib/site-url.ts, 3.4.12). */
  deploymentEnv: { production: { name: "VERCEL_ENV", value: "production" }, productionHost: "VERCEL_PROJECT_PRODUCTION_URL" },
  /** Vercel answers an address of the project with a redirect to another (a project domain's
   *  `redirect` and `redirectStatusCode`): attachDomain's redirectTo. */
  domainRedirect: true,
  /** What the site's Content-Security-Policy lets through for Vercel's toolbar, which Vercel shows on
   *  previews (vercel.com/docs/vercel-toolbar/managing-toolbar#using-a-content-security-policy, read on
   *  15/11/2026). Added at /bootstrap to the reported policy the harness keeps (scripts/host/csp.mjs):
   *  without it, every preview would report the toolbar. Vercel Analytics needs nothing: it is served
   *  from the site itself (/_vercel). */
  csp: {
    "script-src": ["https://vercel.live"],
    "connect-src": ["https://vercel.live", "wss://ws-us3.pusher.com"],
    "img-src": ["https://vercel.live", "https://vercel.com"],
    "frame-src": ["https://vercel.live"],
    "style-src": ["https://vercel.live"],
    "font-src": ["https://vercel.live", "https://assets.vercel.com"],
  },
  // Since 30/07/2026 a Vercel token can be limited to ONE project: a continuous integration gets
  // such a key, made by projectAccess() (rule 9). Only a classic token of the whole account can
  // make one: the organisation's key is that, and it stays in the administrator's vault.
  narrowestAccess: "project",
  /** What the person pays, said before a site is created (checked 2026-09-27). */
  freeTier: {
    summary: "Hobby plan: free, for personal and non-commercial use only; a site that sells or promotes an offer needs the Pro plan",
    url: "https://vercel.com/docs/plans/hobby",
    pricingUrl: "https://vercel.com/pricing",
    checked: "2026-09-27",
  },
  /** What Vercel costs (scripts/stack/contract.mjs, costProblems), read on its pricing page on
   *  30/09/2026. */
  costs: {
    checked: "2026-09-30",
    source: "https://vercel.com/pricing",
    free: "Hobby plan: free, for personal and non-commercial use only; a site that sells or promotes an offer needs the Pro plan",
    billedWhen: [
      "commercial use: the Pro plan, one paid seat per developer",
      "on Pro, the usage beyond what the plan includes (functions, data transfer, image optimisation, ISR reads)",
      "the host's web analytics beyond 50 000 events a month, when a project adds them",
    ],
    prices: [
      { item: "Pro plan", amount: 20, currency: "USD", per: "developer seat and month" },
      { item: "Functions beyond 1 million invocations a month (Pro)", amount: 0.6, currency: "USD", per: "million invocations, from" },
      { item: "Fast Data Transfer beyond 1 TB a month (Pro)", amount: 0.15, currency: "USD", per: "GB, from" },
      { item: "Image optimisation transformations", amount: 0.05, currency: "USD", per: "thousand transformations, from" },
      { item: "ISR reads beyond 1 million a month", amount: 0.4, currency: "USD", per: "million reads, from" },
      { item: "Web analytics events beyond 50 000 a month", amount: 3, currency: "USD", per: "100 000 events" },
    ],
    options: [],
  },
  /** The host's own products a project may add: how the privacy audit recognises them in a
   *  project (its signs, the shape of scripts/privacy/services.mjs), and their registry entry
   *  (read by scripts/rgpd-audit.mjs and scripts/update-privacy-policy.mjs, which name no host). */
  annexes: [
    {
      key: "vercel-analytics",
      label: "the host's web analytics",
      deps: ["@vercel/analytics"],
      entry: {
        name: "Vercel Inc. (Vercel Analytics)",
        address: "440 N Barranca Ave #4133, Covina, CA 91723, USA",
        country: "US",
        purpose: "Mesure d'audience anonyme, sans cookies",
        dataTypes: ["Pages visitées", "Pays (géolocalisation approximative)", "User-Agent"],
        retention: "Données agrégées, pas de données identifiantes stockées",
        legalBasis: "Intérêt légitime, mesure d'audience anonyme dispensée de consentement (recommandation CNIL)",
        isEUResident: false,
        transferMechanism: "Data Privacy Framework UE-États-Unis (entité certifiée). Clauses contractuelles types (CCT) en plus avec le DPA du fournisseur, réservé aux offres Pro et Enterprise",
        privacyUrl: "https://vercel.com/legal/privacy-policy",
        i18n: {
          en: {
            purpose: "Anonymous, cookieless audience measurement",
            dataTypes: ["Pages visited", "Country (approximate geolocation)", "User-Agent"],
            retention: "Aggregated data, no identifying data stored",
            legalBasis: "Legitimate interest, anonymous audience measurement exempt from consent (CNIL guidance)",
            transferMechanism: "EU-US Data Privacy Framework (certified entity). Standard Contractual Clauses (SCC) in addition through the provider's DPA, available on the Pro and Enterprise plans only",
          },
        },
      },
    },
    // Documentée le 23/09/2026 : la documentation officielle de Speed Insights (données collectées,
    // non rattachées à un visiteur ni à une adresse IP ; historique consultable), la notice de
    // confidentialité du 01/06/2026 et le DPA de l'hébergeur (DPF et CCT), fiche Data Privacy
    // Framework n° 6847. Ni la durée de conservation ni le lieu de stockage ne sont publiés : la fiche le dit.
    {
      key: "vercel-speed-insights",
      label: "the host's performance measurement",
      deps: ["@vercel/speed-insights"],
      entry: {
        name: "Vercel Inc. (Speed Insights)",
        address: "440 N Barranca Ave #4133, Covina, CA 91723, USA",
        country: "US",
        purpose: "Mesure anonyme des performances réelles du site (Core Web Vitals)",
        dataTypes: ["Page visitée (URL et route)", "Mesures de performance (Core Web Vitals)", "Navigateur, système et type d'appareil", "Type de connexion réseau", "Pays"],
        retention: "Durée non publiée par le fournisseur ; historique consultable 7 jours (offre gratuite), jusqu'à 30 ou 90 jours (Speed Insights Plus)",
        legalBasis: "Intérêt légitime (art. 6.1.f RGPD)",
        isEUResident: false,
        transferMechanism: "Data Privacy Framework UE-États-Unis (entité certifiée). Clauses contractuelles types (CCT) en plus avec le DPA du fournisseur, réservé aux offres Pro et Enterprise. Lieu de stockage non précisé par le fournisseur, traitement principal aux États-Unis",
        privacyUrl: "https://vercel.com/legal/privacy-policy",
        dpaUrl: "https://vercel.com/legal/dpa",
        i18n: {
          en: {
            purpose: "Anonymous real-user performance measurement (Core Web Vitals)",
            dataTypes: ["Page visited (URL and route)", "Performance metrics (Core Web Vitals)", "Browser, OS and device type", "Network connection type", "Country"],
            retention: "Not published by the provider; history viewable for 7 days (free tier), up to 30 or 90 days (Speed Insights Plus)",
            legalBasis: "Legitimate interest (Art. 6.1.f GDPR)",
            transferMechanism: "EU-US Data Privacy Framework (certified entity). Standard Contractual Clauses (SCC) in addition through the provider's DPA, available on the Pro and Enterprise plans only. Storage location not specified by the provider, primary processing in the US",
          },
        },
      },
    },
  ],
  /** The folder the host's tool keeps in a project: never the project's code (the audits skip it). */
  localFolders: [".vercel"],
  /** What Vercel does by itself (IMPLICIT of scripts/host/contract.mjs): its addresses are HTTPS,
   *  and its previews answer noindex without anything in the project. The sign-in library
   *  recognises Vercel by the variable VERCEL the platform sets in every deployment (@auth/core,
   *  setEnvDefaults: trustHost), and Next.js reads there the address a request was asked at
   *  (experimental.trustHostHeader, which Next.js switches on by itself on this platform): nothing
   *  is given to the site, and every preview signs in at its own address. Read in their code
   *  (@auth/core 0.41.3, next 15.5.28) on 20/11/2026. */
  implicit: { https: "host", previewsNoindex: "host", signInAddress: "host" },
  /** The management credential. The vault item is written by the administrator's setup and
   *  by the setup of a deployment from the forge; the person's harness usually signs in instead. */
  secret: { item: "VERCEL", field: "api_token", env: ["VERCEL_TOKEN"], label: "the Vercel token", spaceField: "team_id" },
  /** How the project's manifest recorded a site before the contract: kind `vercel-project`,
   *  `id` the project id, `orgId` the team (or a personal account's id). Read, never written. */
  manifest: {
    kinds: ["vercel-project"],
    appOf: (entry) => (entry.id ? { id: entry.id, name: entry.name ?? null, scope: teamIdFromOrgId(entry.orgId ?? entry.fields?.orgId) } : null),
  },
  unsupported: {
    logs: `${SETUP}#logs`,
    alwaysOn: `${SETUP}#always-on`,
    // A site here lives in no envelope of the project: its deletion leaves nothing to remove (3.5.0).
    removeEmptyScope: `${SETUP}#empty-scope`,
  },
  /** The procedures behind a project's continuous integration, for a refusal or a gesture by hand. */
  projectAccessProcedure: `${SETUP}#ci-access`,
  pipelineProcedure: `${SETUP}#pipeline`,
  /** Where a key is made, or revoked, by hand (the account's tokens). */
  keysPage: "https://vercel.com/account/tokens",
  /** The name a site's key made by hand should carry: the harness then recognises it as the
   *  site's (renewed, removed with the project), as it does the keys it makes. */
  siteKeyName: (app) => accessKeyPrefix(app),
  /** What an organisation's repository carried before the host's script (step 4 of lot 5): the
   *  migration removes it, the organisation's key first (provision-project.mjs migrate-ci). */
  legacyCi: {
    workflows: ["set-env-on-vercel.yml", "pull-env-from-vercel.yml"],
    secrets: ["VERCEL_TOKEN", "VERCEL_ORG_ID", "VERCEL_PROJECT_ID"],
    /** A person's repository held the person's OWN token there (an earlier /add-collab): removed
     *  from the repository, it still exists at the host until its owner revokes it. */
    keyProcedure: `${SETUP}#legacy-key`,
  },
  /** Procedures that are not verbs: an environment or a region this host does not have. */
  procedures: {
    environments: `${SETUP}#environments`,
    regions: `${SETUP}#regions`,
  },
  // Carried by the facade for every module.
  notApplicable: ["inventory", "snapshot", "remove"],
};

// ── configuration (set by the facade, in-process only) ─────────────────────
let ctx = null;

/** @param {{credential: Function, options?: {scope?: string, pollSeconds?: number, retryDelays?: number[], noLocalCli?: boolean},
 *           projectDir?: string, fetchImpl?: typeof fetch}} c
 *  options.scope: the team the manifest chose. options.defaultScope: a function the harness gives,
 *  the space it acts in when the manifest names none (the organisation's, for its administrator),
 *  named by options.defaultScopeSource. pollSeconds, retryDelays, noLocalCli, runCli:
 *  recettes only (noLocalCli: never read nor run the command line of the machine the recette
 *  runs on; runCli: the command line the module runs, replaced). */
export function configure({ credential, options = {}, projectDir = process.cwd(), fetchImpl } = {}) {
  ctx = {
    credential,
    options,
    projectDir,
    fetchImpl: fetchImpl ?? fetch,
    refreshed: false,
    user: undefined,
    teams: undefined,
  };
}

function need() {
  if (!ctx) throw new ProviderError(EXIT.NOT_CONFIGURED, "The Vercel module was used before the facade configured it.");
  return ctx;
}

function token() {
  const c = need();
  const value = typeof c.credential === "function" ? c.credential() : c.credential;
  if (!value) throw new ProviderError(EXIT.NOT_CONFIGURED, "No Vercel token here: nothing was checked.", { procedure: `${SETUP}#sign-in` });
  return value;
}

const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

// ── the sign-in the Vercel command line keeps on this machine ─────────────
// Its data folder varies by OS AND by version: older versions nested it under `Data/`, then
// moved it, and v59 (2026-08) moved it again to an XDG-style folder, on Windows too. A move
// leaves the old files behind, frozen: every reader lists all the known folders and keeps the
// most recently written file (seen on 2026-08-17 and 2026-09-17).
function cliDataDirs() {
  const os = platform();
  if (os === "win32") {
    const appData = process.env.APPDATA || join(homedir(), "AppData", "Roaming");
    return [join(appData, "xdg.data", "com.vercel.cli"), join(appData, "com.vercel.cli", "Data"), join(appData, "com.vercel.cli")];
  }
  if (os === "darwin") {
    const base = join(homedir(), "Library", "Application Support", "com.vercel.cli");
    return [join(homedir(), ".local", "share", "com.vercel.cli"), join(base, "Data"), base];
  }
  const xdg = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
  return [join(xdg, "com.vercel.cli", "Data"), join(xdg, "com.vercel.cli")];
}

function freshestJson(file, accept) {
  let best = null;
  for (const dir of cliDataDirs()) {
    const p = join(dir, file);
    try {
      if (!existsSync(p)) continue;
      const data = JSON.parse(readFileSync(p, "utf8"));
      if (!data || typeof data !== "object" || !accept(data)) continue;
      const mtime = statSync(p).mtimeMs;
      if (!best || mtime > best.mtime) best = { data, mtime };
    } catch {
      // An unreadable candidate is skipped: the next one may be the live file.
    }
  }
  return best?.data ?? null;
}

/** The token the command line's sign-in left on this machine, or null. Never checked for
 *  expiry here: the API says so, and the refresh below repairs the common case. */
export function localLogin() {
  return freshestJson("auth.json", (d) => Boolean(d.token))?.token ?? null;
}

/** The team the command line acts on without --scope, or null (the personal space). The
 *  freshest config file decides, including when it names none. */
function cliCurrentTeam() {
  if (ctx?.options?.noLocalCli) return null;
  const team = freshestJson("config.json", () => true)?.currentTeam;
  return typeof team === "string" && team ? team : null;
}

/** A link's orgId is a team id (`team_...`) or the id of a personal account. */
export function teamIdFromOrgId(orgId) {
  return typeof orgId === "string" && orgId.startsWith("team_") ? orgId : null;
}

/** The last lines a command line said, for an error message. */
function tail(text, n = 2) {
  return stripAnsi(String(text ?? "")).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-n).join(" / ").slice(0, 300);
}

/** The site the host's own tool linked this folder to (`.vercel/project.json`), or null. */
export function localLink(projectDir) {
  const p = join(projectDir, ".vercel", "project.json");
  if (!existsSync(p)) return null;
  try {
    const link = JSON.parse(readFileSync(p, "utf8"));
    if (!link.projectId) return null;
    return { id: link.projectId, name: typeof link.projectName === "string" ? link.projectName : null, scope: teamIdFromOrgId(link.orgId) };
  } catch {
    return null;
  }
}

/** Once per process: the command line refreshes its session when asked who is signed in, and
 *  rewrites its file. Only when the token in use IS that sign-in, and never in a recette. */
function refreshLocalLogin() {
  const c = need();
  if (c.refreshed || c.options.noLocalCli || typeof c.credential?.reset !== "function") return false;
  c.refreshed = true;
  const before = localLogin();
  if (!before || before !== token()) return false;
  const r = runCli("vercel", ["whoami"], { input: "", timeout: 30000 });
  if (r.status !== 0) return false;
  c.credential.reset();
  return token() !== before;
}

// ── transport ───────────────────────────────────────────────────────────────
/** { ok, status, data, message }: status 0 when no answer came back. Transient answers (a
 *  project just created, a rate limit, the host's own hiccup) are retried with a pause; a
 *  refused token is refreshed once. */
async function call(method, path, { query = {}, body, scope, timeoutMs = 30000, retry = true } = {}) {
  const c = need();
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...query, teamId: scope ?? query.teamId })) {
    if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
  }
  const qs = params.toString();
  const url = `${API}${path}${qs ? `?${qs}` : ""}`;
  const delays = retry ? c.options.retryDelays ?? [0, 2000, 4000, 8000] : [0];
  // The key is read before any request, outside the try that turns a failed request into "no
  // answer": a closed vault (2, 3) or no key here (7, with its procedure) is the answer itself, and
  // reaches the skill that opens the vault's window. Read inside it, it was retried four times, then
  // said "Vercel did not answer as expected" (final review, D1).
  const bearer = token();
  let last = null;
  for (const delay of delays) {
    await sleep(delay);
    let res;
    try {
      res = await c.fetchImpl(url, {
        method,
        headers: { Authorization: `Bearer ${bearer}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      last = { ok: false, status: 0, data: null, message: e?.name === "TimeoutError" ? "no answer (timeout)" : String(e?.message || e) };
      continue;
    }
    const text = await res.text().catch(() => "");
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    // `text`: the answer as it came, for the one route that answers JSON lines (the billing).
    last = { ok: res.ok, status: res.status, data, text, message: data?.error?.message ?? null, code: data?.error?.code ?? null };
    if ((res.status === 401 || res.status === 403) && refreshLocalLogin()) return call(method, path, { query, body, scope, timeoutMs, retry });
    if (![408, 429, 502, 503, 504].includes(res.status)) return last;
  }
  return last;
}

const describe = (r) => (r.status === 0 ? r.message ?? "no answer" : `HTTP ${r.status}${r.message ? ` (${r.message})` : ""}`);

function failure(r, what) {
  if (r.status === 401 || r.status === 403) {
    return new ProviderError(EXIT.NOT_CONFIGURED, `Vercel refused the token (${what}): sign in again, or give a valid token.`, { procedure: `${SETUP}#sign-in`, reason: describe(r) });
  }
  return new ProviderError(EXIT.ERROR, `Vercel did not answer as expected (${what}): ${describe(r)}.`, { reason: describe(r) });
}

// ── the account, and its spaces ─────────────────────────────────────────────
async function user() {
  const c = need();
  if (c.user) return c.user;
  const r = await call("GET", "/v2/user");
  if (!r.ok || !r.data?.user) throw failure(r, "who is signed in");
  const u = r.data.user;
  c.user = { id: u.id ?? null, username: u.username ?? null, northstar: u.version === "northstar", defaultTeamId: u.defaultTeamId ?? null, plan: u.billing?.plan ?? null };
  return c.user;
}

/** Every team of the account, every page. A failure is an error, never "no team". */
async function teams() {
  const c = need();
  if (c.teams) return c.teams;
  const found = [];
  let until = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const r = await call("GET", "/v2/teams", { query: { limit: PAGE, until } });
    if (!r.ok || !r.data) throw failure(r, "the account's teams");
    for (const t of r.data.teams ?? []) if (t.id) found.push({ id: t.id, slug: t.slug ?? null, name: t.name ?? t.slug ?? null, plan: t.billing?.plan ?? null });
    const next = r.data.pagination?.next;
    if (!next || next === until) break;
    until = next;
  }
  c.teams = found;
  return found;
}

/** Every space a project can live in: the teams, and the personal space of older accounts
 *  (id null). */
async function spaces() {
  const [u, t] = [await user(), await teams()];
  return [...(u.northstar ? [] : [{ id: null, slug: u.username, name: u.username, personal: true }]), ...t.map((x) => ({ ...x, personal: false }))];
}

/** The space this harness acts in when it creates (rule 5): the one the manifest chose, else
 *  the one the harness gives (the organisation's), else the one the command line is set to, else
 *  the only one there is. Otherwise undecided, with the candidates, and a creation is refused. */
export async function scope() {
  const c = need();
  const all = await spaces();
  const candidates = all.map((s) => ({ id: s.id, name: s.name, slug: s.slug }));
  const pick = (id, source) => {
    const s = all.find((x) => x.id === id);
    return s ? { id: s.id, name: s.name, chosen: true, source, candidates } : null;
  };
  if (c.options.scope) {
    const chosen = pick(c.options.scope, "manifest");
    if (chosen) return chosen;
    throw new ProviderError(EXIT.ERROR, `The space the manifest names (${c.options.scope}) is not one this token sees. It sees: ${candidates.map((x) => x.name ?? x.id).join(", ") || "none"}.`);
  }
  const given = typeof c.options.defaultScope === "function" ? c.options.defaultScope() : null;
  if (given) {
    const source = c.options.defaultScopeSource ?? "the harness";
    const chosen = pick(given, source);
    if (chosen) return chosen;
    throw new ProviderError(EXIT.ERROR, `The space ${source} names (${given}) is not one this token sees. It sees: ${candidates.map((x) => x.name ?? x.id).join(", ") || "none"}.`);
  }
  const current = cliCurrentTeam();
  if (current) {
    const chosen = pick(current, "command line");
    if (chosen) return chosen;
  }
  if (all.length === 1) return { id: all[0].id, name: all[0].name, chosen: true, source: "the only space", candidates };
  return { id: null, name: null, chosen: false, source: null, candidates };
}

// ── sites ───────────────────────────────────────────────────────────────────
function appFrom(p) {
  return {
    id: p.id,
    name: p.name,
    scope: teamIdFromOrgId(p.accountId),
    region: p.serverlessFunctionRegion ?? null,
    link: p.link?.type ? { type: p.link.type, repoId: p.link.repoId ?? null, org: p.link.org ?? null, repo: p.link.repo ?? null } : null,
    paused: p.paused === true,
    productionAliases: [...(p.targets?.production?.alias ?? [])],
  };
}

/** One project, in one space: {found} | {missing} | {error}. */
async function getProject(idOrName, space) {
  const r = await call("GET", `/v9/projects/${encodeURIComponent(idOrName)}`, { scope: space });
  if (r.ok && r.data?.id) return { found: appFrom(r.data) };
  if (r.status === 404) return { missing: true };
  return { error: r };
}

export async function findApp({ id, name, scope: space } = {}) {
  const key = id ?? name;
  if (!key) throw new ProviderError(EXIT.ERROR, "A site is found by its identifier or its exact name.");
  // A known space: one question, one answer.
  if (space !== undefined && space !== null) {
    const g = await getProject(key, space);
    if (g.found) return g.found;
    if (g.missing) throw new ProviderError(EXIT.NOT_FOUND, `No Vercel project ${id ? "with this identifier" : `named "${name}"`} in this space.`);
    throw failure(g.error, "looking the site up");
  }
  // Otherwise every space is asked, and "absent" needs every one of them to have answered.
  const hits = [];
  const failed = [];
  for (const s of await spaces()) {
    const g = await getProject(key, s.id);
    if (g.found && !hits.some((h) => h.id === g.found.id)) hits.push(g.found);
    else if (g.error) failed.push(`${s.name ?? s.id}: ${describe(g.error)}`);
  }
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) {
    throw new ProviderError(EXIT.ERROR, `Several Vercel projects answer to "${key}", in different spaces: nothing is picked. Record the right one in the project's manifest.`, { candidates: hits.map((h) => ({ id: h.id, name: h.name, scope: h.scope })) });
  }
  if (failed.length) throw new ProviderError(EXIT.ERROR, `The site could not be looked up everywhere (${failed.join("; ")}): its absence is not established.`);
  throw new ProviderError(EXIT.NOT_FOUND, `No Vercel project ${id ? "with this identifier" : `named "${name}"`} in any space of this account.`);
}

export async function listApps() {
  const all = [];
  const every = await spaces();
  for (const s of every) {
    let until = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const r = await call("GET", "/v9/projects", { query: { limit: PAGE, until }, scope: s.id });
      if (!r.ok || !r.data) throw failure(r, `the projects of ${s.name ?? s.id}`);
      for (const p of r.data.projects ?? []) if (p.id && !all.some((a) => a.id === p.id)) all.push(appFrom(p));
      const next = r.data.pagination?.next;
      if (!next || next === until) break;
      until = next;
    }
  }
  // The space a site belongs to is the one its own record names, never the listing that
  // returned it: its name is said with it, for the person to recognise it.
  return all.map(({ id, name, scope: sc }) => ({ id, name, scope: sc, space: every.find((x) => x.id === (sc ?? null))?.name ?? null }));
}

/** Vercel runs a site's functions in one region; the harness keeps them in the EU (rule 10).
 *  Vercel's own default is Washington (iad1): the region is always set at creation. Source:
 *  https://vercel.com/docs/regions (list updated 2026-08-11). */
const REGIONS = [
  ["fra1", "Frankfurt, Germany", true, true],
  ["cdg1", "Paris, France", true],
  ["arn1", "Stockholm, Sweden", true],
  ["dub1", "Dublin, Ireland", true],
  ["lhr1", "London, United Kingdom", false],
  ["iad1", "Washington, D.C., USA", false],
  ["cle1", "Cleveland, USA", false],
  ["pdx1", "Portland, USA", false],
  ["sfo1", "San Francisco, USA", false],
  ["yul1", "Montréal, Canada", false],
  ["gru1", "São Paulo, Brazil", false],
  ["cpt1", "Cape Town, South Africa", false],
  ["bom1", "Mumbai, India", false],
  ["sin1", "Singapore", false],
  ["hkg1", "Hong Kong", false],
  ["hnd1", "Tokyo, Japan", false],
  ["kix1", "Osaka, Japan", false],
  ["icn1", "Seoul, South Korea", false],
  ["syd1", "Sydney, Australia", false],
];
export function regions() {
  return REGIONS.map(([id, label, eu, isDefault]) => ({ id, label, eu, ...(isDefault ? { default: true } : {}) }));
}

export async function createApp({ name, region }) {
  const s = await scope();
  if (!s.chosen) {
    throw new ProviderError(EXIT.ERROR, `This account has several spaces and none is chosen for new sites: ${s.candidates.map((x) => x.name ?? x.id).join(", ")}.`, { procedure: `${SETUP}#space`, candidates: s.candidates });
  }
  // Found first, in THAT space; created only after a lookup that answered "absent" (rule 4).
  const g = await getProject(name, s.id);
  if (g.found) return { app: g.found, created: false, region: g.found.region };
  if (g.error) throw failure(g.error, "checking the name before creating");
  const body = { name, framework: "nextjs", ...(region ? { serverlessFunctionRegion: region } : {}) };
  const r = await call("POST", "/v11/projects", { body, scope: s.id, retry: false });
  if (r.ok && r.data?.id) {
    const app = appFrom(r.data);
    return { app, created: true, region: app.region ?? region ?? null };
  }
  if (r.status === 409 || /already exist/i.test(r.message ?? "")) {
    const again = await getProject(name, s.id);
    if (again.found) return { app: again.found, created: false, region: again.found.region };
  }
  throw failure(r, "creating the site");
}

// ── variables ───────────────────────────────────────────────────────────────
async function envEntries(app) {
  const entries = [];
  let until = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    let r = await call("GET", `/v10/projects/${encodeURIComponent(app.id)}/env`, { query: { until }, scope: app.scope });
    // A site created moments ago may still answer "absent" here (seen right after a link): the
    // site was found an instant before, so this is the host catching up, waited for a moment.
    for (const delay of r.status === 404 ? need().options.retryDelays ?? [2000, 4000, 8000] : []) {
      await sleep(delay);
      r = await call("GET", `/v10/projects/${encodeURIComponent(app.id)}/env`, { query: { until }, scope: app.scope });
      if (r.status !== 404) break;
    }
    if (!r.ok || !r.data) throw failure(r, "listing the site's variables");
    entries.push(...(r.data.envs ?? []));
    const next = r.data.pagination?.next;
    if (!next || next === until) break;
    until = next;
  }
  return entries.map((e) => ({ id: e.id, key: e.key, type: e.type, targets: Array.isArray(e.target) ? e.target : [e.target].filter(Boolean), branch: e.gitBranch ?? null }));
}

/** How a value is kept (rule 2): a public variable is readable by design; every other one is
 *  a secret, except in development, where Vercel refuses a secret ("You cannot set a Sensitive
 *  Environment Variable's target to development"): there it stays readable, and says so. */
function groupsFor(name, environments) {
  if (isPublicVar(name)) return [{ targets: environments, type: "encrypted", readable: false }];
  return [
    { targets: environments.filter((e) => e !== "development"), type: "sensitive", readable: false },
    { targets: environments.filter((e) => e === "development"), type: "encrypted", readable: true },
  ].filter((g) => g.targets.length);
}

async function patchEntry(app, entry, body, what) {
  const r = await call("PATCH", `/v9/projects/${encodeURIComponent(app.id)}/env/${encodeURIComponent(entry.id)}`, { body, scope: app.scope });
  if (!r.ok) throw failure(r, what);
}

/** One key, one group of environments. Entries are never deleted: one that covers exactly
 *  these environments is updated in place; one inside them is updated too; one that spills
 *  over them is narrowed to its other environments, then the value is created where nothing
 *  holds it. A creation that fails puts the narrowed entries back as they were. */
async function writeOne(app, entries, name, value, group) {
  const wanted = new Set(group.targets);
  const same = entries.filter((e) => e.key === name && !e.branch);
  const exact = same.find((e) => e.targets.length === wanted.size && e.targets.every((t) => wanted.has(t)));
  if (exact) {
    await patchEntry(app, exact, { value, type: group.type, target: [...wanted] }, `updating ${name}`);
    return;
  }
  const remaining = new Set(wanted);
  for (const e of same) {
    if (e.targets.length && e.targets.every((t) => wanted.has(t))) {
      await patchEntry(app, e, { value, type: group.type }, `updating ${name}`);
      for (const t of e.targets) remaining.delete(t);
    }
  }
  const narrowed = [];
  for (const e of same) {
    const overlap = e.targets.filter((t) => wanted.has(t));
    const outside = e.targets.filter((t) => !wanted.has(t));
    if (!overlap.length || !outside.length) continue;
    await patchEntry(app, e, { target: outside }, `making room for ${name}`);
    narrowed.push(e);
  }
  if (!remaining.size) return;
  const r = await call("POST", `/v10/projects/${encodeURIComponent(app.id)}/env`, {
    body: { key: name, value, type: group.type, target: [...remaining], gitBranch: null },
    scope: app.scope,
  });
  const refused = r.ok ? r.data?.failed ?? [] : [];
  if (!r.ok || refused.length) {
    for (const e of narrowed) {
      try {
        await patchEntry(app, e, { target: e.targets }, `restoring ${name}`);
      } catch {
        // Said below: the variable's older value may be missing where it was narrowed.
      }
    }
    const why = refused.length ? refused.map((f) => f.error?.message ?? f.error?.code).join("; ") : describe(r);
    throw new ProviderError(EXIT.ERROR, `Vercel did not write ${name} (${why}). Where an older entry was narrowed to make room, it was put back.`);
  }
}

export async function setVars(app, vars, { environments }) {
  const written = {};
  const readable = {};
  for (const [name, value] of Object.entries(vars)) {
    for (const group of groupsFor(name, environments)) {
      // Read again before each write: the previous one may have narrowed an entry this one
      // would otherwise see with its old environments.
      await writeOne(app, await envEntries(app), name, value, group);
      for (const t of group.targets) {
        (written[t] ??= []).push(name);
        if (group.readable) (readable[t] ??= []).push(name);
      }
    }
  }
  return { written, readable };
}

export async function listVars(app) {
  return (await envEntries(app)).map((e) => ({ name: e.key, environments: e.targets, secret: e.type === "sensitive", ...(e.branch ? { branch: e.branch } : {}) }));
}

export async function removeVars(app, names, { environments }) {
  const drop = new Set(environments);
  const removed = {};
  for (const e of await envEntries(app)) {
    if (!names.includes(e.key) || e.branch) continue;
    const overlap = e.targets.filter((t) => drop.has(t));
    if (!overlap.length) continue;
    const outside = e.targets.filter((t) => !drop.has(t));
    if (outside.length) await patchEntry(app, e, { target: outside }, `removing ${e.key}`);
    else {
      const r = await call("DELETE", `/v9/projects/${encodeURIComponent(app.id)}/env/${encodeURIComponent(e.id)}`, { scope: app.scope });
      if (!r.ok && r.status !== 404) throw failure(r, `removing ${e.key}`);
    }
    for (const t of overlap) (removed[t] ??= []).push(e.key);
  }
  return { removed };
}

/** A backup's read (rule 2: the caller writes the values to a file, never to the screen).
 *  Vercel's API does not decrypt the variables stored before secrets existed ("encrypted"): it
 *  returns their ciphertext (measured on 2026-05-09). Its command line decrypts them, so the read
 *  goes through it, in a temporary folder linked to this site, the token in its environment
 *  (VERCEL_TOKEN), never in an argument. A secret comes back as KEY="": listed, never a value. */
export async function readVars(app, environment) {
  const c = need();
  const owner = app.scope ?? (await user()).id;
  const dir = mkdtempSync(join(tmpdir(), "hv-host-read-"));
  try {
    mkdirSync(join(dir, ".vercel"), { recursive: true });
    writeFileSync(join(dir, ".vercel", "project.json"), JSON.stringify({ projectId: app.id, orgId: owner }));
    const file = join(dir, "pulled.env");
    const run = c.options.runCli ?? runCli;
    const r = run("vercel", ["env", "pull", file, `--environment=${environment}`, "--yes"], {
      cwd: dir,
      input: "",
      timeout: 120000,
      env: { ...process.env, VERCEL_TOKEN: token() },
    });
    if (r.status !== 0 || !existsSync(file)) {
      const said = `${r.stderr || ""}\n${r.stdout || ""}`.split("\n").map((l) => l.trim()).filter(Boolean).slice(-2).join(" / ").slice(0, 300);
      throw new ProviderError(EXIT.ERROR, `Vercel's command line could not read the ${environment} variables${said ? ` (${said})` : ""}.`, { procedure: `${SETUP}#sign-in` });
    }
    const values = {};
    const unreadable = [];
    const text = readFileSync(file, "utf8");
    // The pulled file holds the values: it goes at once, before anything else can fail.
    rmSync(file, { force: true });
    for (const line of text.split(/\r?\n/)) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line.trim());
      if (!m) continue;
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      if (v === "") unreadable.push(m[1]);
      else values[m[1]] = v;
    }
    return { values, unreadable };
  } finally {
    // On Windows the folder stays locked for a moment after the command line has run (the real
    // bootstrap of 27/09/2026: EPERM, then removable a minute later). What is left in it is the
    // link, two identifiers and no value: a folder that will not go never fails the read.
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    } catch {
      rmSync(join(dir, "pulled.env"), { force: true });
    }
  }
}

// ── deployments ─────────────────────────────────────────────────────────────
const STATE = { READY: "ready", ERROR: "failed", CANCELED: "canceled" };
/** A deployment's commit and branch, whichever integration wrote them: Vercel names the field
 *  after the forge (<forge>CommitSha), the organisation's CI writes commitSha. */
const metaEnding = (d, suffix) => Object.entries(d.meta ?? {}).find(([k, v]) => k.toLowerCase().endsWith(suffix) && v)?.[1] ?? null;
const commitOf = (d) => metaEnding(d, "commitsha");
const refOf = (d) => metaEnding(d, "commitref");
const sameCommit = (a, b) => Boolean(a && b) && (a === b || a.startsWith(b) || b.startsWith(a));

export async function deploy(app, { environment, ref, folder } = {}) {
  if (ref && /^[0-9a-f]{40}$/i.test(ref)) throw new ProviderError(EXIT.ERROR, "deploy takes a branch name: Vercel builds the latest commit of a branch of the linked repository.");
  const fresh = await findApp({ id: app.id, scope: app.scope });
  // A folder, asked for without a branch, is deployed as it is, repository or not (the person's
  // choice, as the host's own tool allows); a branch needs the repository.
  if (folder && !ref) return deployFolder(fresh, folder, environment);
  if (!fresh.link?.repoId) throw unsupported(meta.provider, "deploy", `${SETUP}#deploy-without-repository`);
  if (!ref) throw new ProviderError(EXIT.ERROR, "deploy needs the branch to build (--ref): this site is linked to its repository.");
  const body = {
    name: fresh.name,
    project: fresh.id,
    ...(environment === "production" ? { target: "production" } : {}),
    gitSource: { type: fresh.link.type, repoId: fresh.link.repoId, ref },
  };
  const r = await call("POST", "/v13/deployments", { body, scope: app.scope, retry: false });
  if (!r.ok || !r.data?.id) throw failure(r, "starting the deployment");
  return { id: r.data.id, url: r.data.url ? `https://${r.data.url}` : null };
}

/** A site with no repository deploys from its folder, through Vercel's command line (the folder
 *  linked to THIS site, the token in its environment, never in an argument). The deployment is
 *  then read at the host by its address, for its identifier: the caller waits for THAT one. */
async function deployFolder(app, folder, environment) {
  const c = need();
  if (localLink(folder)?.id !== app.id) {
    throw new ProviderError(EXIT.ERROR, "The folder is not linked to this site: link it first (node scripts/host/host.mjs link), or the command line would deploy another one.");
  }
  const run = c.options.runCli ?? runCli;
  const args = ["deploy", "--yes", ...(environment === "production" ? ["--prod"] : [])];
  const r = run("vercel", args, { cwd: folder, input: "", timeout: 900000, env: { ...process.env, VERCEL_TOKEN: token() } });
  const out = `${r.stdout || ""}\n${r.stderr || ""}`;
  if (r.status !== 0) {
    throw new ProviderError(EXIT.ERROR, `Vercel's command line could not deploy the folder${tail(out) ? ` (${tail(out)})` : ""}.`, { procedure: `${SETUP}#deploy-without-repository` });
  }
  const url = deploymentUrl(r.stdout, r.stderr);
  if (!url) throw new ProviderError(EXIT.ERROR, "Vercel's command line deployed, but printed no deployment address: follow it in the dashboard.");
  const d = await call("GET", `/v13/deployments/${encodeURIComponent(new URL(url).hostname)}`, { scope: app.scope });
  if (!d.ok || !(d.data?.id ?? d.data?.uid)) throw failure(d, "reading the deployment just made");
  return { id: d.data.id ?? d.data.uid, url: d.data.url ? `https://${d.data.url}` : url };
}

function summary(d) {
  const state = d.readyState ?? d.state ?? "UNKNOWN";
  return {
    id: d.uid ?? d.id,
    raw: state,
    url: d.url ? `https://${d.url}` : null,
    sha: commitOf(d),
    target: d.target ?? null,
    logUrl: d.inspectorUrl ?? null,
    created: d.createdAt ?? d.created ?? 0,
  };
}

async function probe(app, { sha, id, environment }) {
  if (id) {
    const r = await call("GET", `/v13/deployments/${encodeURIComponent(id)}`, { scope: app.scope });
    if (r.status === 404) return { missing: true };
    if (!r.ok || !r.data) return { error: r };
    return { deployment: summary(r.data) };
  }
  const base = { projectId: app.id, limit: 20, ...(environment === "production" ? { target: "production" } : {}) };
  // The host's filter first; when it finds nothing (a shortened commit), the latest deployments,
  // compared here by prefix. Either way the commit is checked again on this side.
  for (const query of [{ ...base, sha }, base]) {
    const r = await call("GET", "/v7/deployments", { query, scope: app.scope });
    if (!r.ok || !r.data) return { error: r };
    const mine = (r.data.deployments ?? []).map(summary).filter((d) => sameCommit(d.sha, sha) && (environment !== "preview" || d.target !== "production"));
    mine.sort((a, b) => b.created - a.created);
    if (mine.length) return { deployment: mine[0] };
  }
  return { missing: true };
}

export async function waitFor(app, { sha, id, environment, timeoutSeconds }) {
  if (!sha && !id) throw new ProviderError(EXIT.ERROR, "THIS deployment: its commit or its identifier (rule 7).");
  const c = need();
  const every = (c.options.pollSeconds ?? 5) * 1000;
  const deadline = Date.now() + timeoutSeconds * 1000;
  let failures = 0;
  let seen = null;
  for (;;) {
    const p = await probe(app, { sha, id, environment });
    if (p.error) {
      failures += 1;
      if (failures >= 3) throw failure(p.error, "following the deployment");
    } else {
      failures = 0;
      if (p.deployment) {
        seen = p.deployment;
        const state = STATE[p.deployment.raw];
        if (state) return { state, id: seen.id, url: seen.url, sha: seen.sha, logUrl: seen.logUrl };
      }
    }
    if (Date.now() >= deadline) {
      return seen
        ? { state: "timeout", id: seen.id, url: seen.url, sha: seen.sha, logUrl: seen.logUrl, reason: `still ${seen.raw.toLowerCase()} after ${timeoutSeconds} s` }
        : { state: "timeout", reason: `no deployment of ${sha ?? id} appeared in ${timeoutSeconds} s` };
    }
    await sleep(every);
  }
}

// ── addresses ───────────────────────────────────────────────────────────────
export async function address(app, { environment = "production" } = {}) {
  if (environment !== "production") {
    throw new ProviderError(EXIT.ERROR, "A preview has one address per deployment: the previews list gives them.");
  }
  const fresh = await findApp({ id: app.id, scope: app.scope });
  const aliases = fresh.productionAliases;
  if (!aliases.length) throw new ProviderError(EXIT.NOT_FOUND, "This site has no production address yet: it was never deployed to production.");
  // A domain of the person's wins over the host's own address, unless it only sends to another one
  // (`site.fr` to `www.site.fr`): that one is not where the site answers, and a webhook or a
  // sign-in declared on it would meet a redirect. The aliases do not say it, the domains do.
  let theirs = aliases.filter((a) => !a.endsWith(DOMAIN));
  if (theirs.length) {
    const r = await call("GET", `/v9/projects/${encodeURIComponent(app.id)}/domains`, { query: { limit: 100 }, scope: app.scope });
    if (!r.ok || !Array.isArray(r.data?.domains)) throw failure(r, "reading the site's domains");
    const redirects = new Set(r.data.domains.filter((d) => d.redirect).map((d) => String(d.name).toLowerCase()));
    theirs = theirs.filter((a) => !redirects.has(a.toLowerCase()));
  }
  const own = theirs[0] ?? aliases.find((a) => a.endsWith(DOMAIN));
  return { url: `https://${own ?? aliases[0]}`, aliases: aliases.map((a) => `https://${a}`) };
}

function hostOf(url) {
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Read, never matched by pattern alone (rule 5): the site's production aliases, then what
 *  Vercel says of an address on its own domain (an alias of a branch, or a deployment's own
 *  address). Another site's address is never this one's. */
export async function ownsAddress(app, url) {
  const host = hostOf(url);
  if (!host) throw new ProviderError(EXIT.ERROR, `"${url}" is not an address.`);
  // On Vercel's own domain: the site's default address, a preview, a deployment. A domain of the
  // person's, even one attached to the site, is not (a new domain never repoints it).
  const onHostDomain = host.endsWith(DOMAIN);
  const fresh = await findApp({ id: app.id, scope: app.scope });
  if (fresh.productionAliases.map((a) => a.toLowerCase()).includes(host)) return { owned: true, kind: "production", onHostDomain };
  if (!onHostDomain) return { owned: false, kind: null, onHostDomain };
  const alias = await call("GET", `/v4/aliases/${encodeURIComponent(host)}`, { scope: app.scope });
  if (alias.ok && alias.data) {
    const projectId = alias.data.projectId ?? alias.data.alias?.projectId ?? null;
    return projectId === app.id ? { owned: true, kind: "preview", onHostDomain } : { owned: false, kind: null, onHostDomain };
  }
  if (alias.status !== 404) throw failure(alias, "reading an address");
  const d = await call("GET", `/v13/deployments/${encodeURIComponent(host)}`, { scope: app.scope });
  if (d.ok && d.data) return d.data.projectId === app.id ? { owned: true, kind: "deployment", onHostDomain } : { owned: false, kind: null, onHostDomain };
  if (d.status === 404) return { owned: false, kind: null, onHostDomain };
  throw failure(d, "reading an address");
}

// ── previews ────────────────────────────────────────────────────────────────
// The fixed address of a branch's preview (Enterprise 2.5.16): the same rule as ci/host-ci.mjs
// (which travels alone into the repository, hence written twice; the recette
// test-preview-fixed-address.mjs holds the two to the same cases).
const slugPart = (text) => String(text ?? "").normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const shortDigest = (text) => createHash("sha256").update(String(text)).digest("hex").slice(0, 6);
const fitLabel = (label) => (label.length <= 63 ? label : `${label.slice(0, 56).replace(/-+$/, "")}-${shortDigest(label)}`);
export function previewAliasNames(project, branch, siteId = "") {
  const p = slugPart(project);
  const b = slugPart(branch);
  if (!p || !b) return [];
  const names = [`${fitLabel(`${p}-${b}`)}${DOMAIN}`];
  if (siteId) names.push(`${fitLabel(`${p}-${b}-${shortDigest(siteId)}`)}${DOMAIN}`);
  return names;
}

/** The site's aliases on Vercel's own domain: Map<alias, {uid, deploymentId}>. Throws on a list that
 *  failed: never read as « no fixed address ». */
async function siteAliases(app) {
  const out = new Map();
  let until = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const r = await call("GET", "/v4/aliases", { query: { projectId: app.id, limit: PAGE, until }, scope: app.scope });
    if (!r.ok || !Array.isArray(r.data?.aliases)) throw failure(r, "listing the site's addresses");
    for (const a of r.data.aliases) if (a?.alias) out.set(a.alias, { uid: a.uid ?? null, deploymentId: a.deploymentId ?? null });
    const next = r.data.pagination?.next;
    if (!next || next === until) break;
    until = next;
  }
  return out;
}
/** A preview's state in the contract's words (null: one this module does not know, never guessed). */
const previewState = (d) => {
  const raw = d.readyState ?? d.state;
  return STATE[raw] ?? (["BUILDING", "QUEUED", "INITIALIZING"].includes(raw) ? "building" : null);
};

export async function listPreviews(app) {
  // The fixed addresses (2.5.16): read once. A list that failed leaves `stableUrl` out, never null.
  let aliases = null;
  try {
    aliases = await siteAliases(app);
  } catch {
    aliases = null;
  }
  const out = [];
  let until = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const r = await call("GET", "/v7/deployments", { query: { projectId: app.id, limit: PAGE, until }, scope: app.scope });
    if (!r.ok || !r.data) throw failure(r, "listing the previews");
    for (const d of r.data.deployments ?? []) {
      if (d.target === "production") continue;
      const id = d.uid ?? d.id;
      const branch = refOf(d);
      const fixed = aliases && branch ? previewAliasNames(app.name, branch, app.id).find((n) => aliases.get(n)?.deploymentId === id) ?? null : null;
      out.push({ id, branch, url: d.url ? `https://${d.url}` : null, createdAt: new Date(d.createdAt ?? d.created ?? 0).toISOString(), state: previewState(d), ...(aliases ? { stableUrl: fixed ? `https://${fixed}` : null } : {}) });
    }
    const next = r.data.pagination?.next;
    if (!next || next === until) break;
    until = next;
  }
  return out;
}

export async function deletePreview(app, id) {
  const g = await call("GET", `/v13/deployments/${encodeURIComponent(id)}`, { scope: app.scope });
  if (g.status === 404) return { deleted: false, absent: true };
  if (!g.ok || !g.data) throw failure(g, "reading the preview before deleting it");
  if (g.data.projectId !== app.id) throw new ProviderError(EXIT.ERROR, "This deployment belongs to another site: nothing was deleted.");
  if (g.data.target === "production") throw new ProviderError(EXIT.ERROR, "This deployment is a production one, not a preview: nothing was deleted.");
  // Its branch's fixed address first (2.5.16), when it points to THIS deployment: it stops
  // serving at once. Only a name of the branch's, held by this site, read in the site's own list.
  const fixedRemoved = [];
  const fixedKept = [];
  const branch = refOf(g.data);
  if (branch) {
    let aliases = null;
    try {
      aliases = await siteAliases(app);
    } catch (e) {
      fixedKept.push(`the site's addresses could not be read (${e.message})`);
    }
    for (const name of aliases ? previewAliasNames(app.name, branch, app.id) : []) {
      const held = aliases.get(name);
      if (!held || held.deploymentId !== id) continue;
      const del = await call("DELETE", `/v2/aliases/${encodeURIComponent(held.uid ?? name)}`, { scope: app.scope, retry: false });
      if (del.ok || del.status === 404) fixedRemoved.push(name);
      else fixedKept.push(`${name} (${describe(del)})`);
    }
  }
  const r = await call("DELETE", `/v13/deployments/${encodeURIComponent(id)}`, { scope: app.scope, retry: false });
  if (!r.ok && r.status !== 404) throw failure(r, "deleting the preview");
  return { deleted: true, ...(fixedRemoved.length ? { fixedRemoved } : {}), ...(fixedKept.length ? { fixedKept } : {}) };
}

// ── who may open the previews (2.5.16) ───────────────────────────────────────
/** The protection a site's previews get back when they are restricted again: Vercel's Standard
 *  Protection, what a new project is born with (its documentation, read on 02/12/2026, marks the
 *  value "preview" as legacy). Production domains stay public with it. */
const RESTRICTED_PROTECTION = "all_except_custom_domains";
const accessOf = (p) => {
  if (!p || typeof p !== "object" || !("ssoProtection" in p)) return { access: "unknown", production: false };
  if (!p.ssoProtection) return { access: p.passwordProtection ? "password" : "open", production: false };
  return { access: "restricted", production: p.ssoProtection.deploymentType === "all" };
};

/** Read, or set with `open` (true: anyone who has the address; false: the members of the space,
 *  signed in, with Vercel Authentication). The site is read first: a setting already in place is
 *  not written again; a site protected on production too is never lowered by open: false; a
 *  password (a paid option set by hand) is not this verb's to change. */
export async function previewAccess(app, { open } = {}) {
  const g = await call("GET", `/v9/projects/${encodeURIComponent(app.id)}`, { scope: app.scope });
  if (!g.ok || !g.data) throw failure(g, "reading who may open the previews");
  const before = accessOf(g.data);
  if (open === undefined) return { ...before, changed: false };
  if (before.access === "password") throw new ProviderError(EXIT.ERROR, "The previews are protected by a password set by hand in Vercel's dashboard: it changes there, nothing was changed here.");
  const wanted = open ? "open" : "restricted";
  if (before.access === wanted) return { ...before, changed: false };
  const r = await call("PATCH", `/v9/projects/${encodeURIComponent(app.id)}`, { scope: app.scope, body: { ssoProtection: open ? null : { deploymentType: RESTRICTED_PROTECTION } } });
  if (!r.ok) throw failure(r, "changing who may open the previews");
  const after = accessOf(r.data ?? {});
  return { access: after.access === "unknown" ? wanted : after.access, production: after.production, changed: true, openedProduction: open === true && before.production === true };
}

// ── the firewall's rule on AI robots ───────────────────────────────────────
const TURNS_AWAY = new Set(["deny", "challenge"]);

/** Every setting found under `ai_bots`: the ruleset itself, then its categories where the space has
 *  some. The API reference gives `managedRules.ai_bots` as {active, action}; the shape of the
 *  per-category setting is not in it, so every object under it that carries an `active` or an
 *  `action` is read as one setting, whatever its depth. */
function aiBotSettings(node, name, out = []) {
  if (!node || typeof node !== "object" || Array.isArray(node)) return out;
  if (typeof node.active === "boolean" || typeof node.action === "string") {
    out.push({ name, active: node.active === true, action: typeof node.action === "string" ? node.action.toLowerCase() : null });
  }
  for (const [key, value] of Object.entries(node)) aiBotSettings(value, key, out);
  return out;
}

/** Whether Vercel's firewall turns AI robots away from the site: read only (contract: aiCrawlers).
 *  Its documentation and API reference, read on 05/12/2026: the firewall has an "AI Bots" managed
 *  ruleset, inactive by default (the dashboard calls that Allow), which a project sets to Log
 *  (records, blocks nothing) or Deny, for all AI robots or per category. The listing of a
 *  project's firewall configurations answers {active, draft, versions}; `active` is null for a
 *  firewall never configured (read that day on a real project). */
export async function aiCrawlers(app) {
  const r = await call("GET", "/v1/security/firewall/config", { query: { projectId: app.id }, scope: app.scope });
  if (!r.ok || !r.data) throw failure(r, "reading the firewall's rule on AI robots");
  if (typeof r.data !== "object" || !("active" in r.data)) throw new ProviderError(EXIT.ERROR, "Vercel's answer on the site's firewall does not have the documented shape: nothing can be said of it.");
  const procedure = `${SETUP}#ai-robots`;
  const draft = r.data.draft != null;
  const active = r.data.active;
  if (active == null) {
    return { configured: false, firewallEnabled: null, settings: [], turnsAway: false, draft, findings: ["The site's firewall was never configured: its rule against AI robots is at its default (Allow), nothing turns them away there."], procedure };
  }
  const firewallEnabled = active.firewallEnabled !== false;
  const settings = aiBotSettings(active.managedRules?.ai_bots, "ai_bots");
  const denying = settings.filter((s) => s.active && TURNS_AWAY.has(s.action));
  const turnsAway = firewallEnabled && denying.length > 0;
  const findings = [];
  if (!settings.length || settings.every((s) => !s.active)) findings.push("The rule against AI robots is inactive (Allow): the firewall turns no AI robot away.");
  else if (turnsAway) findings.push(`The rule against AI robots turns them away (${denying.map((s) => `${s.name}: ${s.action}`).join(", ")}): they are refused at the host, whatever robots.txt and the zone's host say.`);
  else if (!firewallEnabled) findings.push("The rule against AI robots is set, but the site's firewall is disabled: nothing is turned away while it stays so.");
  else findings.push("The rule against AI robots only records (Log): it blocks nothing.");
  if (draft) findings.push("Changes to the firewall are waiting, not published: they do nothing until the person publishes them in the dashboard.");
  return { configured: true, firewallEnabled, settings, turnsAway, draft, findings, procedure };
}

// ── domains ─────────────────────────────────────────────────────────────────
async function domainConfig(app, domain) {
  const r = await call("GET", `/v6/domains/${encodeURIComponent(domain)}/config`, { query: { projectIdOrName: app.id }, scope: app.scope });
  // A read that failed is never "no record" (rule 4): /add-domain would wait for records that
  // never come, with nothing to tell (final review, 3.6).
  if (!r.ok || !r.data) throw failure(r, `reading the records Vercel asks for ${domain}`);
  const rank1 = (list) => [...(list ?? [])].sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99))[0];
  // Whether the domain is the apex of its zone is the DNS side's knowledge (a public suffix
  // list): both answers are given, each saying what it is for.
  const records = [];
  const ip = rank1(r.data.recommendedIPv4);
  const cname = rank1(r.data.recommendedCNAME);
  for (const v of [].concat(ip?.value ?? [])) records.push({ type: "A", name: domain, value: v, for: "apex" });
  if (cname?.value) records.push({ type: "CNAME", name: domain, value: String(cname.value).replace(/\.$/, ""), for: "subdomain" });
  return { records, misconfigured: r.data.misconfigured ?? null };
}

function verificationRecords(list) {
  return (list ?? []).map((v) => ({ type: v.type, name: v.domain, value: v.value, for: "verification" }));
}

export async function attachDomain(app, domain, { redirectTo = null } = {}) {
  // A permanent redirect when asked (308: the method and the body kept, taken as permanent).
  const redirect = redirectTo ? { redirect: redirectTo, redirectStatusCode: 308 } : {};
  const r = await call("POST", `/v10/projects/${encodeURIComponent(app.id)}/domains`, { body: { name: domain, ...redirect }, scope: app.scope, retry: false });
  if (r.status === 409) throw new ProviderError(EXIT.ERROR, `${domain} is attached to another Vercel project: nothing was changed.`);
  const already = !r.ok && r.status === 400 && /already/i.test(r.message ?? "");
  if (!r.ok && !already) throw failure(r, `attaching ${domain}`);
  // Already on the site: its redirect set in place.
  if (already && redirectTo) {
    const p = await call("PATCH", `/v9/projects/${encodeURIComponent(app.id)}/domains/${encodeURIComponent(domain)}`, { body: redirect, scope: app.scope, retry: false });
    if (!p.ok) throw failure(p, `redirecting ${domain} to ${redirectTo}`);
  }
  const status = await domainStatus(app, domain);
  if (redirectTo && !(status.redirect?.to === redirectTo && status.redirect.status === 308)) {
    throw new ProviderError(EXIT.ERROR, `Vercel accepted redirecting ${domain} to ${redirectTo}, and does not read it back so: not said redirected.`);
  }
  return status;
}

export async function domainStatus(app, domain) {
  const r = await call("GET", `/v9/projects/${encodeURIComponent(app.id)}/domains/${encodeURIComponent(domain)}`, { scope: app.scope });
  if (r.status === 404) throw new ProviderError(EXIT.NOT_FOUND, `${domain} is not attached to this site.`);
  if (!r.ok || !r.data) throw failure(r, `reading ${domain}`);
  const config = await domainConfig(app, domain);
  const verified = r.data.verified === true;
  return {
    verified,
    records: [...config.records, ...(verified ? [] : verificationRecords(r.data.verification))],
    // misconfigured false: the records are right AND Vercel can issue the certificate.
    certificate: config.misconfigured === null ? null : config.misconfigured ? "pending" : "ready",
    redirect: r.data.redirect ? { to: String(r.data.redirect).toLowerCase(), status: r.data.redirectStatusCode ?? null } : null,
  };
}

/** An address taken off the site (contract: detachDomain), read back: still shown, never said
 *  detached. An address the site does not carry is said so, nothing removed. */
export async function detachDomain(app, domain) {
  const path = `/v9/projects/${encodeURIComponent(app.id)}/domains/${encodeURIComponent(domain)}`;
  const before = await call("GET", path, { scope: app.scope });
  if (before.status === 404) return { detached: false, wasAttached: false };
  if (!before.ok) throw failure(before, `reading ${domain}`);
  const r = await call("DELETE", path, { scope: app.scope, retry: false });
  if (!r.ok && r.status !== 404) throw failure(r, `taking ${domain} off the site`);
  const after = await call("GET", path, { scope: app.scope });
  if (after.ok) throw new ProviderError(EXIT.ERROR, `Vercel accepted taking ${domain} off the site and still shows it there: not said detached.`);
  if (after.status !== 404) throw failure(after, `reading ${domain} again`);
  return { detached: true, wasAttached: true };
}

// ── suspend, destroy ────────────────────────────────────────────────────────
export async function suspendApp(app) {
  const r = await call("POST", `/v1/projects/${encodeURIComponent(app.id)}/pause`, { scope: app.scope, retry: false });
  if (!r.ok) throw failure(r, "suspending the site");
  const after = await findApp({ id: app.id, scope: app.scope });
  return { suspended: after.paused === true, verified: after.paused === true };
}

export async function destroyApp(app, { confirm }) {
  if (confirm !== app.name) throw new ProviderError(EXIT.ERROR, `The site's exact name must be repeated (${app.name}): nothing was destroyed.`);
  const r = await call("DELETE", `/v9/projects/${encodeURIComponent(app.id)}`, { scope: app.scope, retry: false });
  if (r.status === 404) return { destroyed: false, absent: true };
  if (!r.ok) throw failure(r, "destroying the site");
  const check = await getProject(app.id, app.scope);
  if (check.missing) return { destroyed: true, verified: true };
  if (check.found) throw new ProviderError(EXIT.ERROR, "Vercel accepted the deletion, yet the site is still there.");
  return { destroyed: true, verified: false, reason: `the deletion could not be checked: ${describe(check.error)}` };
}

// ── what the plan allows (rule 8) ───────────────────────────────────────────
/** Dated, with its sources. Only what the harness uses; the ceilings of the free plan are on
 *  its page, linked. */
const PLAN_FACTS = {
  checked: "2026-09-27",
  sources: [
    "https://vercel.com/docs/plans/hobby",
    "https://vercel.com/docs/functions/limitations",
    "https://vercel.com/legal/dpa",
    "https://vercel.com/docs/regions",
  ],
  // Fluid compute (the default for new projects): Hobby 300 s default and maximum; Pro and
  // Enterprise 300 s default, 800 s maximum (page updated 2026-08-24).
  maxRequestSeconds: { hobby: 300, pro: 800, enterprise: 800 },
};

/** A plan's name as Vercel writes it, for what /quotas shows (D3 of the pass before lot 9): the
 *  identifier the API gives (`hobby`) is not a name. An identifier not listed here has none (null),
 *  and the identifier is shown. */
const PLAN_NAMES = { hobby: "Hobby", pro: "Pro", enterprise: "Enterprise" };
const planNameOf = (plan) => PLAN_NAMES[plan] ?? null;

/** `app`: the project's site, whose OWN space answers (a site of a Pro team is on Pro, whatever
 *  space the account would pick for a new one). Without it, the space chosen for new sites. */
export async function limits({ app } = {}) {
  let plan = "unknown";
  let reason = null;
  try {
    const s = app ? { id: app.scope ?? null, chosen: true } : await scope();
    if (s.id) {
      const r = await call("GET", `/v2/teams/${encodeURIComponent(s.id)}`);
      if (r.ok && r.data?.billing?.plan) plan = r.data.billing.plan;
      else reason = `the organisation's plan could not be read (${describe(r)})`;
    } else if (s.chosen) {
      const u = await user();
      if (u.plan) plan = u.plan;
      else reason = "the account's plan could not be read";
    } else {
      reason = "no space is chosen: the plan depends on it";
    }
  } catch (e) {
    reason = e.message;
  }
  const known = ["hobby", "pro", "enterprise"].includes(plan);
  return {
    plan,
    checked: PLAN_FACTS.checked,
    // Hobby is for personal, non-commercial use: promoting an offer is enough to leave it.
    commercialUse: known ? plan !== "hobby" : null,
    // The data processing agreement is for Pro and Enterprise only.
    dpa: known ? plan !== "hobby" : null,
    scaleToZero: true,
    maxRequestSeconds: known ? PLAN_FACTS.maxRequestSeconds[plan] : null,
    cacheSurvives: "yes: the rendered pages and the data cache live at Vercel, not in the function",
    ceilings: { url: "https://vercel.com/docs/limits" },
    sources: PLAN_FACTS.sources,
    ...(reason ? { reason } : {}),
  };
}

/** The site's page in Vercel's dashboard: its space's slug, then its name. */
export async function dashboard(app) {
  const site = app.name ? app : await findApp({ id: app.id, scope: app.scope });
  const space = (await spaces()).find((s) => s.id === (site.scope ?? null));
  return { url: space?.slug ? `https://vercel.com/${space.slug}/${encodeURIComponent(site.name)}` : "https://vercel.com/dashboard" };
}

// ── a project's folder, and its repository ─────────────────────────────────
/** The link file Vercel's command line reads in a folder: it then acts on THIS site, in its space
 *  (its own `link` guessed the space, and refused to pick one on an account with several). Not a
 *  secret (the site's identifier and its space's); kept out of the repository by .gitignore. */
export async function linkFolder(app, dir) {
  const owner = app.scope ?? (await user()).id;
  mkdirSync(join(dir, ".vercel"), { recursive: true });
  writeFileSync(join(dir, ".vercel", "project.json"), `${JSON.stringify({ projectId: app.id, orgId: owner, ...(app.name ? { projectName: app.name } : {}) })}\n`);
  const ignore = join(dir, ".gitignore");
  const current = existsSync(ignore) ? readFileSync(ignore, "utf8") : "";
  if (!current.split(/\r?\n/).some((l) => [".vercel", ".vercel/", "/.vercel"].includes(l.trim()))) {
    writeFileSync(ignore, `${current}${current && !current.endsWith("\n") ? "\n" : ""}.vercel\n`);
  }
  return { linked: true, file: ".vercel/project.json" };
}

/** Vercel's own import screen (its documentation names it for a repository that does not show, read
 *  on 13/12/2026): the page of Vercel where a forge's account is connected and its repositories
 *  chosen. A page of Vercel's own dashboard, never a listing of its marketplace. */
const IMPORT_SCREEN = "https://vercel.com/new";

/** Every push deploys: the native integration. Through Vercel's command line, in the project's
 *  folder linked to THIS site (its API documents the link at a site's creation only), then read
 *  at the host: the site's record must name a repository, or it is not linked. */
export async function connectRepository(app) {
  const c = need();
  const dir = c.projectDir;
  if (localLink(dir)?.id !== app.id) throw new ProviderError(EXIT.ERROR, "The project's folder is not linked to this site: link it first (node scripts/host/host.mjs link).");
  const run = c.options.runCli ?? runCli;
  const r = run("vercel", ["git", "connect", "--yes"], { cwd: dir, input: "", timeout: 120000, env: { ...process.env, VERCEL_TOKEN: token() } });
  const fresh = await findApp({ id: app.id, scope: app.scope });
  if (fresh.link?.repoId) return { connected: true, repo: fresh.link.org && fresh.link.repo ? `${fresh.link.org}/${fresh.link.repo}` : null };
  const said = tail(`${r.stderr || ""}\n${r.stdout || ""}`);
  throw new ProviderError(EXIT.ERROR, `The site is not linked to its repository${said ? ` (${said})` : ""}: Vercel's application on the forge is probably not installed, or not given this repository.`, { procedure: `${SETUP}#connect-repository` });
}

/** Vercel's application on the forge, through which connectRepository links a repository (read on
 *  30/09/2026, GET /v1/integrations/git-namespaces?provider=<the forge>: one entry per account where
 *  it is installed, {slug, ownerType "user" | "team", installationId, isAccessRestricted,
 *  requireReauth}). The page where the installation is set is the forge's to give (the facade);
 *  where the forge has none, Vercel's own import screen (IMPORT_SCREEN), where a forge's account
 *  is connected. NEVER vercel.com/integrations/<the forge>: that address is a marketplace listing
 *  anybody can publish under the forge's name. Seen on 13/12/2026: it showed a third party's
 *  integration named after the default forge, marked by Vercel as an unreviewed community integration, which
 *  asked for access to the account's environment variables and sent the person to its own site.
 *  The account's: Vercel refuses a teamId there. isAccessRestricted is true for an installation
 *  limited to some repositories, and for one Vercel can no longer use (a known case of its forum):
 *  the same remedy, All repositories on the installation's page. */
export async function repositoryApp({ provider = null, account = null } = {}) {
  // Vercel's own page, kept where the forge gives none; the application's name on the forge, with
  // which the facade asks the forge for its own page that installs it.
  const installUrl = IMPORT_SCREEN;
  const appName = "vercel";
  const procedure = `${SETUP}#repository-app`;
  if (!provider) return { state: "unknown", account, reason: "The forge was not named: nothing was asked.", installUrl: null, procedure };
  if (!account) return { state: "unknown", account: null, reason: "The forge's account is not known (its command line is not signed in).", installUrl, appName, procedure };
  let r;
  try {
    r = await call("GET", "/v1/integrations/git-namespaces", { query: { provider }, retry: false });
  } catch (e) {
    if (e instanceof ProviderError && e.code === EXIT.NOT_CONFIGURED) return { state: "unknown", account, reason: e.message, installUrl, appName, procedure };
    throw e;
  }
  if (!r.ok) {
    const why = r.status === 401 || r.status === 403 ? `Vercel refused the key (HTTP ${r.status})` : r.status ? `Vercel answered HTTP ${r.status}` : `Vercel did not answer (${r.message})`;
    return { state: "unknown", account, reason: `${why}.`, installUrl, appName, procedure };
  }
  if (!Array.isArray(r.data)) return { state: "unknown", account, reason: "Vercel's answer is not a list of accounts.", installUrl, appName, procedure };
  const ns = r.data.find((n) => (n?.provider ?? provider) === provider && String(n?.slug ?? "").toLowerCase() === String(account).toLowerCase());
  // The application's name on the forge: the facade asks the forge for its own page that installs
  // it, and keeps this one where the forge has none.
  if (!ns) return { state: "missing", account, installUrl, appName, procedure };
  if (ns.isAccessRestricted === true || ns.requireReauth === true) {
    return { state: "restricted", account: ns.slug, ownerType: ns.ownerType ?? null, installationId: ns.installationId ?? null, procedure };
  }
  return { state: "installed", account: ns.slug, ownerType: ns.ownerType ?? null, installationId: ns.installationId ?? null, installUrl, appName, procedure };
}

/** One deployment path (rule 1): a site an earlier version linked to its repository deploys every
 *  push by itself, beside the continuous integration and without its checks. The link is removed,
 *  then read at the host: a site whose record still names a repository is not unlinked. */
export async function disconnectRepository(app) {
  const before = await findApp({ id: app.id, scope: app.scope });
  if (!before.link?.repoId && !before.link?.type) return { disconnected: false, wasLinked: false };
  const r = await call("DELETE", `/v9/projects/${encodeURIComponent(app.id)}/link`, { scope: app.scope, retry: false });
  if (!r.ok && r.status !== 404) throw failure(r, "unlinking the site from its repository");
  const after = await findApp({ id: app.id, scope: app.scope });
  if (after.link?.repoId || after.link?.type) throw new ProviderError(EXIT.ERROR, "Vercel accepted the unlinking, yet the site still names its repository.", { procedure: `${SETUP}#one-path` });
  return { disconnected: true, wasLinked: true };
}

// ── an organisation's side: a key limited to ONE site (rule 9) ─────────────
/** The keys made for a site's continuous integration carry its identifier: a site renamed keeps
 *  them, and two sites never share one. */
const accessKeyPrefix = (app) => `hvci-${app.id}`;

/** Every token of the account whose name says it is this site's, oldest first. The list is the
 *  account's (a token belongs to the person who made it, not to a team): a failure is an error,
 *  never "no key" (rule 4). */
async function keysOf(app) {
  const found = [];
  let until = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const r = await call("GET", "/v6/user/tokens", { query: { limit: PAGE, until } });
    if (!r.ok || !r.data) throw failure(r, "listing the account's keys");
    found.push(...(r.data.tokens ?? []));
    const next = r.data.pagination?.next;
    if (!next || next === until) break;
    until = next;
  }
  const prefix = accessKeyPrefix(app);
  return found
    .filter((t) => t.id && (t.name === prefix || String(t.name ?? "").startsWith(`${prefix}-`)))
    .sort((a, b) => Number(a.createdAt ?? 0) - Number(b.createdAt ?? 0));
}

/** A refusal to make a key, said for what it is: only a classic token of the whole account may
 *  make one (Vercel answers 403 to a sign-in of its command line, and to a token limited to a
 *  team or a project). */
function mintRefused(r) {
  const message = String(r.message ?? "");
  // A key limited to a project exists only inside a team (measured on 28/09/2026): a site in a
  // personal space cannot have one.
  if (r.status === 400 && /within a team scope/i.test(message)) {
    return new ProviderError(EXIT.NOT_CONFIGURED, `Vercel makes a key limited to one site only inside a team, and this site is not in one (${message.slice(0, 160)}): move the site to a team at Vercel, then run this again.`, { procedure: `${SETUP}#ci-access` });
  }
  // "Cannot create tokens for this app": the sign-in of Vercel's command line (its OAuth
  // application may not make tokens; measured on 28/09/2026). The two others: a token limited to
  // a team or a project.
  if (r.status === 403 && /user authentication tokens|authenticated to scope|cannot create tokens for this app/i.test(message)) {
    return new ProviderError(EXIT.NOT_CONFIGURED, `Vercel refused to make the site's key: only a token of the whole account ("Full Account") can make keys, and this one cannot, a sign-in of Vercel's command line included (${message.slice(0, 160)}).`, { procedure: `${SETUP}#organisation-key` });
  }
  return failure(r, "making the site's key");
}

/**
 * A key limited to ONE site, for its continuous integration. The host never shows a key twice, so
 * an access already in place is only described (`inspect`), and `rotate` makes a NEW key next to
 * the one in service: the old ones are removed afterwards (removeProjectAccess with oldKeysOnly),
 * once the new one is filed. The answer carries the key under the neutral names the workflows
 * read (CI_SECRETS): it goes to a script that files it in the same process, never to a command
 * line, and `takeBack()` deletes it when it cannot be filed.
 * @returns {Promise<{scope: string, bearers: string[], inPlace: boolean, existing: boolean,
 *   expiresAt: null, previousKeys: number, variables: {name: string, value: string, secret: boolean}[],
 *   identifiers: {name: string, value: string, secret: false}[], takeBack: () => Promise<void>}>}
 */
export async function projectAccess(app, { rotate = false, inspect = false } = {}) {
  const site = await findApp({ id: app.id, scope: app.scope });
  const existing = await keysOf(site);
  // The space the command line of the CI designates the site in: its team, or the account of a
  // personal space. Not secret, and given with every answer: a key made by hand needs them too.
  const space = site.scope ?? (await user()).id;
  const identifiers = [
    { name: CI_SECRETS.space, value: space, secret: false },
    { name: CI_SECRETS.site, value: site.id, secret: false },
  ];
  const describe = { scope: site.id, bearers: existing.map((k) => k.name), inPlace: existing.length > 0, identifiers };
  if (inspect || (existing.length > 0 && !rotate)) {
    return { ...describe, existing: true, expiresAt: null, previousKeys: existing.length, variables: [], takeBack: async () => {} };
  }
  const name = `${accessKeyPrefix(site)}-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${randomUUID().slice(0, 6)}`;
  // No expiry: a key that stops on a date nobody watches stops every deployment of the project
  // without a clear message. It is renewed by /rotate-tokens, and removed with the project.
  // Asked in the site's team: Vercel makes a key limited to a project only "within a team scope",
  // and refuses it otherwise (400, measured on 28/09/2026 with a Full Account key).
  const r = await call("POST", "/v3/user/tokens", { body: { name, projectId: site.id }, scope: site.scope, retry: false });
  if (!r.ok || !r.data?.bearerToken) throw mintRefused(r);
  const id = r.data.token?.id ?? null;
  return {
    scope: site.id,
    bearers: [...existing.map((k) => k.name), name],
    inPlace: true,
    existing: false,
    expiresAt: null,
    previousKeys: existing.length,
    identifiers,
    variables: [{ name: CI_SECRETS.token, value: r.data.bearerToken, secret: true }, ...identifiers],
    /** When the key could not be filed: the key just made is deleted. */
    takeBack: async () => {
      if (id) await call("DELETE", `/v3/user/tokens/${encodeURIComponent(id)}`, { retry: false });
    },
  };
}

/** The site's keys, or all but the newest (`oldKeysOnly`: after a rotation, once the new one is
 *  filed). A key already gone is not an error. */
export async function removeProjectAccess(app, { oldKeysOnly = false } = {}) {
  const keys = await keysOf(app);
  const doomed = oldKeysOnly ? keys.slice(0, -1) : keys;
  const removed = [];
  for (const k of doomed) {
    const r = await call("DELETE", `/v3/user/tokens/${encodeURIComponent(k.id)}`, { retry: false });
    if (!r.ok && r.status !== 404) throw failure(r, `removing the key "${k.name}"`);
    removed.push(k.name);
  }
  return { removed, kept: keys.filter((k) => !doomed.includes(k)).map((k) => k.name) };
}

/** The script a project's continuous integration calls (CI_SCRIPT), whatever the host: deploy,
 *  write and read the variables, read the address. Carried next to this module (ci/), by every
 *  harness: the administrator's pushes it into the organisation's projects, the person's into a
 *  project collaborators join (/add-collab). */
export function pipeline() {
  const file = join(dirname(fileURLToPath(import.meta.url)), "ci", "host-ci.mjs");
  if (!existsSync(file)) throw unsupported(meta.provider, "pipeline (this harness does not carry the continuous integration's script)", `${SETUP}#pipeline`);
  return { files: [{ path: CI_SCRIPT, content: readFileSync(file, "utf8") }], env: Object.values(CI_SECRETS) };
}

// ── what a project carries to run there ─────────────────────────────────────
/** `region`: the one chosen at the site's creation; else the configured one, else Frankfurt.
 *  `pipeline`: the forge's continuous integration deploys the site (an organisation's project):
 *  Vercel's own deployments from the repository are then turned off in the file too (rule 1),
 *  should the site ever be linked to it again. */
export function runtime({ region: chosen, pipeline: ciDeploys = false } = {}) {
  const region = chosen ?? need().options.region ?? "fra1";
  return {
    files: [{ path: "vercel.json", content: `${JSON.stringify({ regions: [region], ...(ciDeploys ? { git: { deploymentEnabled: false } } : {}) }, null, 2)}\n` }],
    maxRequestSeconds: null,
    maxRequestSecondsBy: "limits(): 300 s on Hobby, 800 s on Pro",
    cacheSurvives: "yes",
    nativeCron: false,
  };
}

// ── common verbs ────────────────────────────────────────────────────────────
export function requirements() {
  return {
    clis: [{
      name: "vercel",
      label: "Vercel CLI",
      install: "npm i -g vercel",
      // The same on every system: npm ships with Node, which /start-hypervibe-code installs first.
      installs: { win32: { command: "npm install -g vercel" }, darwin: { command: "npm install -g vercel" }, linux: { command: "npm install -g vercel" } },
      version: "vercel --version",
      login: "vercel whoami",
      signIn: { command: "vercel login", choices: [] },
      why: "the person signs in once (vercel login); a folder without a repository deploys with it",
    }],
    secrets: [meta.secret],
  };
}

export async function status() {
  try {
    const u = await user();
    let space = null;
    try {
      space = await scope();
    } catch (e) {
      space = { chosen: false, reason: e.message };
    }
    return { signedIn: true, account: u.username, northstar: u.northstar, space: { id: space.id ?? null, name: space.name ?? null, chosen: space.chosen, source: space.source ?? null } };
  } catch (e) {
    if (e?.code === EXIT.NOT_CONFIGURED) return { signedIn: false, reason: e.message, procedure: `${SETUP}#sign-in` };
    throw e;
  }
}

/** This month's deployments of the chosen space and its number of sites, against the plan, with
 *  the usage page: traffic and compute are not given by the API on any plan. */
/** The month's cost of the space (the corrective 3.4.16 / 2.4.15, reported in R5c): Hobby is free,
 *  without a call; otherwise Vercel's own billing, GET /v1/billing/charges (FOCUS 1.3, one JSON
 *  object per line; `from` included and `to` excluded, ISO 8601; read in Vercel's reference on
 *  23/10/2026), from the first of the month to now: what is billed so far, and the month at this
 *  pace, usage charges projected over the month, the rest (the plan's seats, taxes, credits)
 *  counted once. What cannot be read is "unavailable", never $0. `now`: recettes only. */
async function monthCost(plan, scopeId, now = new Date()) {
  if (plan === "hobby") return { status: "free", currency: "USD", monthToDate: 0, projected: 0, note: "Hobby plan: free." };
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const r = await call("GET", "/v1/billing/charges", { query: { from: start.toISOString(), to: now.toISOString() }, scope: scopeId, retry: false });
  if (!r?.ok) {
    return { status: "unavailable", note: r?.status === 403 ? "Vercel refuses to read the billing with this key (a role that sees the organisation's billing is needed)." : `Vercel's billing could not be read (${describe(r ?? { status: 0 })}).` };
  }
  let usage = 0;
  let other = 0;
  const currencies = new Set();
  for (const line of String(r.text ?? "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    let c;
    try {
      c = JSON.parse(line);
    } catch {
      return { status: "unavailable", note: "Vercel's billing answered in a form not understood here." };
    }
    const billed = Number(c?.BilledCost);
    if (!Number.isFinite(billed)) continue;
    if (c.BillingCurrency) currencies.add(String(c.BillingCurrency));
    if (c.ChargeCategory === "Usage") usage += billed;
    else other += billed;
  }
  const currency = currencies.size === 1 ? [...currencies][0] : currencies.size === 0 ? "USD" : null;
  const round = (n) => Math.round(n * 100) / 100;
  const fraction = (now - start) / (end - start);
  const early = fraction < 1 / 31;
  return {
    status: currency ? "measured" : "unavailable",
    ...(currency ? { currency, monthToDate: round(usage + other), projected: early ? null : round(other + usage / fraction) } : {}),
    note: !currency
      ? "Vercel bills in several currencies here: not added up."
      : early
        ? "The month began less than a day ago: no projection yet."
        : "Billed since the first of the month; the usage is projected at its current pace, the plan counted once.",
  };
}

export async function quotas() {
  const cap = await limits();
  const s = await scope();
  if (!s.chosen) return { plan: cap.plan, planName: planNameOf(cap.plan), measured: null, reason: "no space is chosen", ceilings: cap.ceilings, checked: cap.checked };
  const cost = await monthCost(cap.plan, s.id);
  const team = s.id ? (await teams()).find((t) => t.id === s.id) : null;
  const dashboard = team?.slug ? `https://vercel.com/${team.slug}/~/usage` : "https://vercel.com/dashboard/usage";
  const since = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1);
  let count = 0;
  let until = null;
  for (let page = 0; page < 50; page += 1) {
    const r = await call("GET", "/v7/deployments", { query: { since, limit: PAGE, until }, scope: s.id });
    if (!r.ok || !r.data) return { plan: cap.plan, planName: planNameOf(cap.plan), measured: null, reason: `the month's deployments could not be counted (${describe(r)})`, dashboard, ceilings: cap.ceilings, checked: cap.checked, cost };
    count += (r.data.deployments ?? []).length;
    const next = r.data.pagination?.next;
    if (!next || next === until) break;
    until = next;
  }
  // The sites of that space, every page; unread is null, never zero.
  let sites = 0;
  until = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const r = await call("GET", "/v9/projects", { query: { limit: PAGE, until }, scope: s.id });
    if (!r.ok || !r.data) {
      sites = null;
      break;
    }
    sites += (r.data.projects ?? []).length;
    const next = r.data.pagination?.next;
    if (!next || next === until) break;
    until = next;
  }
  return { plan: cap.plan, planName: planNameOf(cap.plan), space: { id: s.id, name: s.name }, measured: { deploymentsThisMonth: count, sites }, dashboard, ceilings: cap.ceilings, checked: cap.checked, cost };
}

/** The host's lines for a project's CLAUDE.md (the contract's `rules`): none, the CLAUDE.md a project
 *  receives naming its host through this module already (meta.displayName). */
export function rules() {
  return [];
}

export function subprocessor({ region } = {}) {
  // The region the facade read (given, recorded, or answered by the host), never assumed (rule 10):
  // unknown, the entry says so, and claims neither the EU nor elsewhere (final review, 3.7).
  const r = region ? REGIONS.find(([id]) => id === region) : null;
  const where = r ? `${r[1].split(",")[0]} - ${r[0]}` : null;
  const runs = !r ? "Région d'exécution des fonctions non consignée" : `${r[2] ? "Fonctions exécutées en UE" : "Fonctions exécutées hors de l'UE"} (${where})`;
  const runsEn = !r ? "Region where the functions run not recorded" : `${r[2] ? "Functions run in the EU" : "Functions run outside the EU"} (${where})`;
  return {
    key: "vercel",
    entry: {
      key: "vercel",
      name: "Vercel Inc.",
      address: "440 N Barranca Ave #4133, Covina, CA 91723, USA",
      country: "US",
      purpose: `Hébergement du site et exécution des fonctions serveur (${where ? `région ${where}` : "région non consignée"})`,
      dataTypes: ["Adresses IP", "Logs serveur", "Cookies de session"],
      retention: "30 jours pour les logs",
      legalBasis: "Intérêt légitime (art. 6.1.f RGPD)",
      isEUResident: false,
      transferMechanism: `Data Privacy Framework UE-États-Unis (entité certifiée). Clauses contractuelles types (CCT) en plus avec le DPA du fournisseur, réservé aux offres Pro et Enterprise. ${runs}, entité juridique américaine`,
      privacyUrl: "https://vercel.com/legal/privacy-policy",
      dpaUrl: "https://vercel.com/legal/dpa",
      i18n: {
        en: {
          purpose: `Hosting and serverless function execution (${where ? `${where} region` : "region not recorded"})`,
          dataTypes: ["IP addresses", "Server logs", "Session cookies"],
          retention: "30 days for logs",
          legalBasis: "Legitimate interest (Art. 6.1.f GDPR)",
          transferMechanism: `EU-US Data Privacy Framework (certified entity). Standard Contractual Clauses (SCC) in addition through the provider's DPA, available on the Pro and Enterprise plans only. ${runsEn}, legal entity is US-based`,
        },
      },
    },
  };
}
