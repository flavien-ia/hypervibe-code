// index.mjs - The host module for Scaleway Serverless Containers (scripts/host/contract.mjs).
//
// Written on 29/09/2026 from Scaleway's documentation and API reference, against an in-memory copy
// of its APIs, then tried on a real account on 30/09/2026: a person's site (25 steps out of 25) and
// an organisation's whole path.
//
// Where a site lives:
//   - its space is the Scaleway Project of its harness project, `hypervibe-<project>`, the one the
//     storage and the database of the same project use (one scope per project). The account's
//     space, for the contract, is the key's organisation: a Scaleway key belongs to exactly one;
//   - the site is a Serverless Containers namespace named like the project, tagged as the
//     harness's; its identifier for the harness is `<region>/<namespace id>`, so that nothing is
//     looked for region by region;
//   - production is the container `web`; a preview is a container per branch, `pv-...`, made by
//     the forge's continuous integration (meta.previews "per-branch"). There is no "development"
//     at Scaleway: the project's local .env is it;
//   - its images live in a private registry of its own, whose name is unique across the whole
//     region (hence a suffix), recorded in the namespace's tags: never found by resemblance.
//
// The values: Scaleway replaces a container's whole secrets dictionary at each update, and never
// gives a secret back. The values therefore live in Scaleway's Secret Manager, in the site's
// project: one secret per environment (`/hypervibe/<project>/production`, `.../preview`, type
// key_value). setVars, listVars, removeVars and readVars read and write it; at each deployment the
// continuous integration reads the whole environment, gives it to the build (the NEXT_PUBLIC_
// values are written into the code sent to browsers, and pages rendered at build may read the
// database), and writes it onto the container in ONE update, with the new image: one redeployment.
// As at any host, a changed value takes effect at the next deployment.
//
// Building: never on the person's machine, which has no Docker. Two ways, and the harness says
// which (the option `ownMachine` the facade sets: the person's own harness, or an organisation's):
//   - a person's project (decision of the author, 20/11/2026): the host builds the image ITSELF, in a
//     task it runs (a Serverless Job), which `deploy` starts from the person's machine with the
//     commit's archive, and `waitFor` follows to the container that serves it (build/builder.mjs).
//     No forge automation, no Docker anywhere: the forge is a plain repository, or absent;
//   - an organisation's project: the forge's continuous integration builds it (ci/host-ci.mjs),
//     as before. This management plane does not deploy then: `deploy` says so, with the procedure;
//   - an organisation's project on the European stack, published from a collaborator's computer
//     (decision of the author, 30/11/2026): the same build task as a person's, with the PROJECT's
//     publishing key the administrator served (option `projectKey`, set by the harness): a key
//     bounded to the project's Project, which reads nothing of the account's IAM. The build task and
//     its key are then prepared by the administrator (projectPublishing); this module never makes
//     them with that key, and says so (exit 7, the administrator's gesture).
//
// Asleep by default (the author's decision, 29/09/2026): a site stops after 15 minutes without a
// visit, free within the account's monthly allowance, and starts again at the next one. Scaleway
// has no free or paid account to read (every account pays for what it uses): keeping one instance
// running is the project's choice, `alwaysOn`, recorded on the site.

import { lookup } from "node:dns/promises";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, ProviderError, unsupported } from "../../../stack/contract.mjs";
import { CI_SCRIPT, CI_SECRETS, isPublicVar } from "../../contract.mjs";
import { scalewayAccount } from "../../../storage/providers/s3/scaleway-account.mjs";
import { keyReadiness } from "../../../storage/providers/s3/scaleway-rights.mjs";
import { API, scalewayHostApi } from "./api.mjs";
import { BUILD_FACTS, BUILD_PERMISSIONS, buildRun, followDeployment, prepareBuild, removeBuild, SITE_SIZE, SIZE_TAG, sizeOf, startDeployment } from "./build/builder.mjs";

const SETUP = "scripts/host/providers/scaleway/SETUP.md";
const HERE = dirname(fileURLToPath(import.meta.url));
/** Where every container's default address lives (`….functions.fnc.<region>.scw.cloud`). */
const DOMAIN = ".scw.cloud";
const SITE_TAG = "hypervibe-site";
const REGISTRY_TAG = "hypervibe-registry:";
const BRANCH_TAG = "hypervibe-branch:";
const PRODUCTION = "web";
const PREVIEW_PREFIX = "pv-";
/** On the site's namespace: one instance of production always runs (alwaysOn). The continuous
 *  integration reads it at each production deployment. */
const ALWAYS_ON_TAG = "hypervibe-always-on";
/** What an instance running all month costs, beyond the free allowance (29/09/2026 prices): the
 *  size RESERVED for 2 592 000 s, less 200 000 vCPU-s and 400 000 GB-s, at 0.00001 and 0.000002 EUR.
 *  Scaleway bills the size, so the figure follows it: about 7 EUR at the size a site is created at
 *  (SITE_SIZE of build/builder.mjs: 0.28 vCPU, 512 MB), about 34 EUR at Scaleway's own default
 *  (1 vCPU, 2048 MB), where a site made before 13/12/2026 may still be. The allowance is the
 *  account's: its other sites and processes draw on it too. */
function alwaysOnCostOf(size) {
  const MONTH = 2592000;
  const vcpu = size.mvcpu / 1000;
  const eur = Math.max(0, vcpu * MONTH - 200000) * 0.00001 + Math.max(0, (size.memoryMB / 1000) * MONTH - 400000) * 0.000002;
  return { amount: Math.round(eur), text: `about ${Math.round(eur)} EUR excl. VAT a month (${vcpu} vCPU, ${size.memoryMB} MB)` };
}
/** The size a site is created at, and what keeping it awake costs at that size. */
const CREATED_SIZE = sizeOf(SITE_SIZE);
const ALWAYS_ON_COST = alwaysOnCostOf(CREATED_SIZE).text;
/** Set by the site's Dockerfile for its build: Next.js builds its standalone output then, and only then. */
const STANDALONE_ENV = "HYPERVIBE_STANDALONE";
/** Set by the continuous integration for a preview's build (ci/host-ci.mjs): Scaleway does not keep
 *  previews out of search engines, so the project answers X-Robots-Tag: noindex then. */
const PREVIEW_ENV = "HYPERVIBE_PREVIEW";
const PROJECT_NAME = /^[a-z0-9][a-z0-9-]{1,39}$/;
const SITE_ID = /^([a-z]{2}-[a-z]{3})\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const ENVIRONMENTS = ["production", "preview"];
/** What a continuous integration's key may do, on its site's project only (rule 9): update the
 *  containers, push images, read the environments and write a new version of them (a collaborator's
 *  variable, the address after a first deployment), and prune the versions and images it replaces. */
export const CI_PERMISSIONS = Object.freeze([
  "ContainersFullAccess",
  "ContainerRegistryFullAccess",
  "SecretManagerReadOnly",
  "SecretManagerSecretAccess",
  "SecretManagerSecretCreate",
  "SecretManagerSecretDelete",
]);
/** What the ACCOUNT's key needs for a site (SETUP.md#rights): on every Project, since each site
 *  gets a Project of its own, the containers, their registry and the values; on the organisation,
 *  the Project found or made, and the key of the site's continuous integration. Said by
 *  requirements() for the one key the stack composes, and checked by status() with a read
 *  (decision of 19/11/2026). */
export const KEY_RIGHTS = Object.freeze([
  { set: "ContainersFullAccess", everywhere: true },
  { set: "ContainerRegistryFullAccess", everywhere: true },
  { set: "SecretManagerFullAccess", everywhere: true },
  { set: "ProjectManager" },
  { set: "IAMManager" },
]);
/** What the account's key needs MORE where the harness builds from the person's machine
 *  (meta.selfBuild): the site's build task, a Serverless Job of the site's own Project. */
export const BUILD_KEY_RIGHTS = Object.freeze([{ set: "ServerlessJobsFullAccess", everywhere: true }]);
/** What the build task's own key may do, on its site's project only (rule 9). */
export { BUILD_PERMISSIONS };
/** What a project's PUBLISHING key may do, on its site's project only (SETUP.md#project-publishing,
 *  decision of the author, 30/11/2026): a collaborator's computer pushes the commit's archive to the
 *  site's registry, starts the build task the administrator prepared and follows it, reads the
 *  environments' values and gives the container its new image; and, as the continuous integration's
 *  key (CI_PERMISSIONS), writes a new version of those values and prunes the ones it replaces: the
 *  site's address after a first publication, a variable a collaborator sets (decision of the author,
 *  01/12/2026). Read in Scaleway's documentation of its permission sets, not tried on a real account yet. */
export const PUBLISH_PERMISSIONS = Object.freeze([
  "ContainersFullAccess",
  "ContainerRegistryFullAccess",
  "ServerlessJobsFullAccess",
  "SecretManagerReadOnly",
  "SecretManagerSecretAccess",
  "SecretManagerSecretCreate",
  "SecretManagerSecretDelete",
]);

/** Where Serverless Containers, its registry and Secret Manager are all offered (API reference,
 *  29/09/2026). All three are in the EU; Paris by default (rule 10). */
const REGIONS = [
  ["fr-par", "Paris, France", true, true],
  ["nl-ams", "Amsterdam, Netherlands", true],
  ["pl-waw", "Warsaw, Poland", true],
];

export const meta = {
  capability: "host",
  provider: "scaleway",
  displayName: "Scaleway Serverless Containers",
  build: "image",
  /** The host builds the image itself, in a task `deploy` starts from the person's machine
   *  (scripts/host/contract.mjs, selfBuild: amended 20/11/2026). An organisation's project keeps
   *  the forge's continuous integration (`pipeline`). */
  selfBuild: { by: "task", estimate: BUILD_FACTS.estimate, cost: BUILD_FACTS.cost, checked: BUILD_FACTS.checked },
  environments: ENVIRONMENTS,
  previews: "per-branch",
  sharedDomain: DOMAIN,
  /** What Scaleway sets itself in a container (SCW_* is reserved too). */
  injectedEnv: ["PORT"],
  /** Where a request carries its visitor's address (scripts/host/contract.mjs, clientAddress).
   *  Scaleway's gateway (Envoy) ADDS the address it saw after whatever x-forwarded-for the visitor
   *  sent: the header's LAST value is the gateway's, every one before it is the visitor's to write
   *  (its documentation says the header "can be tampered by the client", read on 19/11/2026).
   *  Not tried on a real account yet: a request sent with a forged header to a container that
   *  prints what it receives settles it; were the last value a gateway's own (a private address),
   *  the project's file reads it as "no address", never as one visitor. */
  clientAddress: { header: "x-forwarded-for", take: "last" },
  narrowestAccess: "project",
  freeTier: {
    summary: "Pay as you go, commercial use allowed: 400 000 GB-s and 200 000 vCPU-s free per account and per month, then 0.000002 EUR per GB-s and 0.00001 EUR per vCPU-s; the account needs a payment method",
    url: "https://www.scaleway.com/en/pricing/serverless/",
    pricingUrl: "https://www.scaleway.com/en/pricing/serverless/",
    checked: "2026-09-29",
  },
  /** What a site at Scaleway costs (scripts/stack/contract.mjs, costProblems), read on its pricing
   *  pages on 30/09/2026; prices before tax. */
  costs: {
    checked: "2026-09-30",
    source: "https://www.scaleway.com/en/pricing/serverless/",
    free: "Pay as you go, commercial use allowed: 400 000 GB-s and 200 000 vCPU-s of containers free per account and per month, requests and traffic not charged; the account needs a payment method",
    billedWhen: [
      "containers running beyond the monthly allowance, billed for the size reserved (0.28 vCPU and 512 MB for a site this harness creates) whatever the site uses of it; a site asleep when idle usually stays within the allowance, but one that robots (search engines, scanners) visit every few minutes hardly sleeps",
      "the site's values in Secret Manager: each version kept (two per environment) and each read, about 0.16 EUR a month per site",
      "the site's images in its private registry (a few cents a month)",
      "one instance of production always running, when it is switched on",
      "each deployment builds an image: in a task of the host for a person's project (about 0.01 EUR a build beyond the monthly allowance, read on 19/11/2026), on the forge's automations for an organisation's (they count their own minutes)",
    ],
    prices: [
      { item: "Container memory beyond 400 000 GB-s a month", amount: 0.000002, currency: "EUR", per: "GB-s", vatExcluded: true },
      { item: "Container vCPU beyond 200 000 vCPU-s a month", amount: 0.00001, currency: "EUR", per: "vCPU-s", vatExcluded: true },
      { item: "Secret Manager version kept", amount: 0.04, currency: "EUR", per: "version and month", vatExcluded: true, source: "https://www.scaleway.com/en/pricing/security-and-account/" },
      { item: "Secret Manager reads", amount: 0.03, currency: "EUR", per: "10 000 requests", vatExcluded: true, source: "https://www.scaleway.com/en/pricing/security-and-account/" },
      { item: "Private registry storage", amount: 0.027, currency: "EUR", per: "GB and month", vatExcluded: true, source: "https://www.scaleway.com/en/pricing/containers/" },
    ],
    options: [
      { name: `One instance of production always running (${CREATED_SIZE.mvcpu / 1000} vCPU, ${CREATED_SIZE.memoryMB} MB)`, amount: alwaysOnCostOf(CREATED_SIZE).amount, currency: "EUR", per: "month, about", verb: "alwaysOn", vatExcluded: true },
    ],
  },
  /** What Scaleway does by itself (IMPLICIT of scripts/host/contract.mjs): its addresses are
   *  HTTPS; it serves every container as it is, so the project keeps its previews out of search
   *  engines (runtime().nextConfig.noindexWhenEnv, the build of a preview). And it sets nothing
   *  the sign-in library recognises: in the container, the site's own Next.js server reads every
   *  request as asked at the address it listens on (0.0.0.0:8080, runtime/Dockerfile), so the
   *  site is given its address (signInAddress "project": AUTH_URL, scripts/_auth-url.mjs). Found
   *  by the first real /bootstrap on this host (20/11/2026): every route of the sign-in answered
   *  500. A preview has one address per branch and one set of values for all: its deployment gives
   *  each preview's container its own address (21/11/2026: build/builder.mjs from the person's
   *  machine, ci/host-ci.mjs in an organisation's continuous integration). */
  implicit: { https: "host", previewsNoindex: "project", signInAddress: "project" },
  /** The account's API key, the same vault item as the storage's and the database's (one item per
   *  account): the access key identifies its bearer and organisation, the secret key
   *  authenticates every call. */
  secret: {
    item: "SCALEWAY",
    fields: { accessKeyId: "access_key_id", secretKey: "secret_access_key" },
    env: { accessKeyId: ["SCW_ACCESS_KEY"], secretKey: ["SCW_SECRET_KEY"] },
    label: "the Scaleway API key (its access key and secret key)",
    /** The harness makes this key itself (23/11/2026): Scaleway's command line signs the person in
     *  in the browser, and its short-lived key makes the application, its policies and its key,
     *  then is deleted (make-key.mjs). The recipe by hand stays, SETUP.md#key. */
    make: {
      script: "scripts/host/providers/scaleway/make-key.mjs",
      says: "installs Scaleway's command line (a pinned version, its SHA-256 checked), opens Scaleway's sign-in in the browser, then makes the key with every line, files it in the vault and deletes the sign-in's own key",
    },
    /** The key the vault holds, refused by Scaleway (its year ended, it was deleted), made again by
     *  the same script: only on Scaleway's own refusal, the vault keeping the old values until the
     *  new key is made and tried. */
    renew: {
      script: "scripts/host/providers/scaleway/make-key.mjs",
      args: ["--renew"],
      says: "checks that Scaleway refuses the key you have, opens Scaleway's sign-in in the browser, then makes a new key for the same application, tries it, puts it in the vault in place of the old one and deletes the sign-in's own key",
    },
    /** The key the vault holds already, given the lines a module of the stack has needed since
     *  (27/11/2026, decision of the author: no key gives itself rights): the same script, the person
     *  signs in, the missing lines join the rules of the key's policies; nothing is made nor filed. */
    refresh: {
      script: "scripts/host/providers/scaleway/make-key.mjs",
      args: ["--refresh-rules"],
      says: "opens Scaleway's sign-in in the browser, then adds the missing lines to the policies of the key you already have (no new key, nothing changes in your vault), and deletes the sign-in's own key",
    },
  },
  unsupported: {
    logs: `${SETUP}#logs`,
    // A container per branch, public at its own address: no sign-in to put in front of it (2.5.16).
    previewAccess: `${SETUP}#preview-access`,
    // No firewall of the host stands in front of a site the harness puts here (3.4.38).
    aiCrawlers: `${SETUP}#ai-robots`,
    connectRepository: `${SETUP}#one-path`,
    repositoryApp: `${SETUP}#one-path`,
    linkFolder: `${SETUP}#one-path`,
  },
  projectAccessProcedure: `${SETUP}#ci-access`,
  pipelineProcedure: `${SETUP}#pipeline`,
  keysPage: "https://console.scaleway.com/iam/api-keys",
  /** A key made by hand for a site belongs to this IAM application, with the site's policy. */
  siteKeyName: (app) => ciNames(app).bearer,
  procedures: {
    environments: `${SETUP}#environments`,
    regions: `${SETUP}#regions`,
  },
  // Carried by the facade for every module.
  notApplicable: ["inventory", "snapshot", "remove"],
};

// ── configuration (set by the facade, in-process only) ─────────────────────
let ctx = null;

/** @param {{credential: Function, options?: {scope?: string, pollSeconds?: number, retryDelays?: number[],
 *           apiBase?: string, resolve?: (host: string) => Promise<string[]>}}, projectDir?: string,
 *           fetchImpl?: typeof fetch}} c
 *  options.scope: the organisation the manifest recorded. pollSeconds, retryDelays, apiBase,
 *  resolve (the addresses a name resolves to), callTimeoutMs, refusedDelays: recettes only. */
export function configure({ credential, options = {}, projectDir = process.cwd(), fetchImpl } = {}) {
  ctx = { credential, options, projectDir, fetchImpl: fetchImpl ?? fetch, api: null, account: null, identity: undefined };
}

function need() {
  if (!ctx) throw new ProviderError(EXIT.NOT_CONFIGURED, "The Scaleway module was used before the facade configured it.");
  return ctx;
}

/** The pair the vault keeps, read when a verb first needs it. */
function key() {
  const c = need();
  const v = c.credential();
  if (!v || typeof v !== "object" || !v.accessKeyId || !v.secretKey) {
    throw new ProviderError(EXIT.NOT_CONFIGURED, `${meta.secret.label} is not readable here: nothing was done.`, { procedure: `${SETUP}#key` });
  }
  return v;
}

function api() {
  const c = need();
  c.api ??= scalewayHostApi({ secretKey: key().secretKey, fetchImpl: c.fetchImpl, apiBase: c.options.apiBase ?? API, ...(c.options.retryDelays ? { retryDelays: c.options.retryDelays } : {}), ...(c.options.callTimeoutMs ? { callTimeoutMs: c.options.callTimeoutMs } : {}), ...(c.options.refusedDelays ? { refusedDelays: c.options.refusedDelays } : {}) });
  return c.api;
}

function account() {
  const c = need();
  const k = key();
  c.account ??= scalewayAccount({ accessKeyId: k.accessKeyId, secretAccessKey: k.secretKey, fetchImpl: c.fetchImpl, apiBase: c.options.apiBase ?? API, ...(c.options.retryDelays ? { retryDelays: c.options.retryDelays } : {}) });
  return c.account;
}

/** Who bears the key, and its organisation (asked once). */
async function who() {
  const c = need();
  // A project's publishing key reads nothing of the account's IAM (not even itself): its
  // organisation comes with it, from the harness that keeps it.
  if (c.options.projectKey === true) {
    if (!c.options.organizationId) throw new ProviderError(EXIT.NOT_CONFIGURED, "The project's publishing key came without its organisation: the administrator serves both (/share-project). Nothing was done.", { procedure: `${SETUP}#project-publishing` });
    c.identity ??= { organizationId: String(c.options.organizationId), bearer: null };
    return c.identity;
  }
  c.identity ??= await account().identity();
  return c.identity;
}

/** A refusal for lack of rights, turned into what it is: the procedure says which rights the key
 *  needs. Every other failure stays what it is. */
function byHandIf(e, verb) {
  if (!e?.permission) return e;
  const err = unsupported(meta.provider, verb, `${SETUP}#key`);
  err.message = `${e.message} The procedure says which rights the key needs.`;
  err.reason = "rights";
  return err;
}

const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

// ── names ───────────────────────────────────────────────────────────────────
function checkName(name) {
  if (!PROJECT_NAME.test(String(name ?? ""))) throw new ProviderError(EXIT.ERROR, `Invalid site name: "${name}" (2 to 40 lowercase letters, digits and dashes).`);
  return String(name);
}

/** The names a site's things live under at Scaleway. The project is the storage's and the
 *  database's scope for the same project. */
function ciNames(app) {
  const project = checkName(app.name);
  return { project, scope: `hypervibe-${project}`, bearer: `hypervibe-${project}-ci`, policy: `hypervibe-${project}-ci`, buildBearer: `hypervibe-${project}-build`, publishBearer: `hypervibe-${project}-publish`, secretsPath: `/hypervibe/${project}` };
}

/** Does THIS harness build and deploy from the person's machine? The module can (meta.selfBuild),
 *  and the facade says whose harness it is (`ownMachine`: true in the person's own, never in an
 *  organisation's, whose projects deploy through the forge's continuous integration, rule 1).
 *  Unsaid (a module asked without its facade), it answers as an organisation's does: as it did
 *  before the build task existed. */
const fromMachine = () => Boolean(meta.selfBuild) && ctx?.options?.ownMachine === true;

/** `pv-` and the branch, readable, then a short digest of the whole branch: two branches never
 *  share a preview, however their names are cut. */
export function previewName(branch) {
  const slug = String(branch ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 20).replace(/-+$/, "");
  let h = 2166136261;
  for (const ch of String(branch ?? "")) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0;
  return `${PREVIEW_PREFIX}${slug || "branche"}-${h.toString(16).padStart(8, "0").slice(0, 6)}`;
}

// ── the account's space: the key's organisation ────────────────────────────
/** A Scaleway key belongs to exactly one organisation: that is the space, designated by the key,
 *  never chosen among several (rule 5). A manifest that records another one is refused. */
export async function scope() {
  const c = need();
  const w = await who();
  const org = w.organizationId;
  const candidates = [{ id: org, name: null }];
  if (c.options.scope && c.options.scope !== org) {
    throw new ProviderError(EXIT.ERROR, `The organisation the manifest names (${c.options.scope}) is not this key's (${org}): the site is at another account, or the key is not the right one.`);
  }
  return { id: org, name: null, chosen: true, source: c.options.scope ? "manifest" : "the key", candidates };
}

// ── sites ───────────────────────────────────────────────────────────────────
const tagValue = (tags, prefix) => (tags ?? []).map(String).find((t) => t.startsWith(prefix))?.slice(prefix.length) ?? null;

/** A namespace, as the harness designates the site: `<region>/<id>`, its organisation, its
 *  project, its region, its registry. */
function appFrom(ns, org) {
  return {
    id: `${ns.region}/${ns.id}`,
    name: ns.name,
    scope: org,
    region: ns.region,
    project: ns.project_id ?? null,
    registry: tagValue(ns.tags, REGISTRY_TAG),
    status: ns.status ?? null,
  };
}

function splitId(id) {
  const m = SITE_ID.exec(String(id ?? ""));
  if (!m) throw new ProviderError(EXIT.ERROR, `Not a site of this host: "${id}" (expected <region>/<namespace id>).`);
  return { region: m[1], nsId: m[2] };
}

const ours = (ns) => (ns.tags ?? []).includes(SITE_TAG);

export function regions() {
  return REGIONS.map(([id, label, eu, isDefault]) => ({ id, label, eu, ...(isDefault ? { default: true } : {}) }));
}

/** By its identifier (its region inside), else by its exact name in every region: "absent"
 *  only after every region answered (rule 4), and a name that answers twice is never settled. */
export async function findApp({ id, name } = {}) {
  const w = await who();
  if (id) {
    const { region, nsId } = splitId(id);
    const ns = await api().getNamespace(region, nsId);
    if (!ns || ns.status === "deleting") throw new ProviderError(EXIT.NOT_FOUND, `No site with this identifier at Scaleway (${id}).`);
    return appFrom({ region, ...ns }, w.organizationId);
  }
  if (!name) throw new ProviderError(EXIT.ERROR, "A site is found by its identifier or its exact name.");
  const hits = [];
  for (const [region] of REGIONS) {
    for (const ns of await api().listNamespaces(region, { name })) {
      if (ns.name === name && ours(ns) && ns.status !== "deleting") hits.push(appFrom({ region, ...ns }, w.organizationId));
    }
  }
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) {
    throw new ProviderError(EXIT.ERROR, `Several sites answer to "${name}" at Scaleway: nothing is picked. Record the right one in the project's manifest.`, { candidates: hits.map((h) => ({ id: h.id, name: h.name, region: h.region })) });
  }
  throw new ProviderError(EXIT.NOT_FOUND, `No site named "${name}" at Scaleway, in any region.`);
}

/** The harness's sites of the organisation, every region, every page. */
export async function listApps() {
  const w = await who();
  const out = [];
  for (const [region] of REGIONS) {
    for (const ns of await api().listNamespaces(region)) {
      if (ours(ns) && ns.status !== "deleting") {
        const a = appFrom({ region, ...ns }, w.organizationId);
        out.push({ id: a.id, name: a.name, scope: a.scope, region: a.region, project: a.project });
      }
    }
  }
  return out;
}

/** Found first, every region; created only after that answered "absent" (rule 4): the project
 *  (the storage's and the database's too), the site's private registry, then the namespace that
 *  records it. A step that fails takes back what this call made. */
export async function createApp({ name, region }) {
  checkName(name);
  const where = region ?? REGIONS.find((r) => r[3])[0];
  if (!REGIONS.some(([id]) => id === where)) throw unsupported(meta.provider, `region ${where}`, `${SETUP}#regions`);
  try {
    try {
      const found = await findApp({ name });
      return { app: found, created: false, region: found.region };
    } catch (e) {
      if (e?.code !== EXIT.NOT_FOUND) throw e;
    }
    const w = await who();
    const names = ciNames({ name });
    const undo = [];
    try {
      let project = await account().findProject(w.organizationId, names.scope);
      if (!project) {
        project = await account().createProject(w.organizationId, names.scope, `Hypervibe: the project ${name}`);
        undo.push(() => account().deleteProject(project.id));
      }
      // A registry's name is unique across the region, every organisation included: a suffix,
      // tried again once if another account holds it.
      let registry = null;
      for (let attempt = 0; attempt < 3 && !registry; attempt += 1) {
        const regName = `hv-${name}-${randomBytes(3).toString("hex")}`;
        try {
          registry = await api().createRegistry(where, { name: regName, projectId: project.id, description: `Hypervibe: the images of the site ${name}` });
        } catch (e) {
          if (e?.status !== 409 && !/already|exist|taken/i.test(e?.message ?? "")) throw e;
        }
      }
      if (!registry) throw new ProviderError(EXIT.ERROR, "Scaleway refused three names for the site's image registry: try again in a moment.");
      undo.push(() => api().deleteRegistry(where, registry.id));
      const ns = await api().createNamespace(where, {
        name,
        projectId: project.id,
        description: `Hypervibe: the site of the project ${name}`,
        tags: [SITE_TAG, `${REGISTRY_TAG}${registry.id}`],
      });
      return { app: appFrom({ region: where, ...ns }, w.organizationId), created: true, region: where };
    } catch (e) {
      for (const step of undo.reverse()) await step().catch(() => {});
      throw e;
    }
  } catch (e) {
    throw byHandIf(e, "createApp");
  }
}

// ── the environments' values, in Secret Manager ─────────────────────────────
/** The site with everything a verb needs: its project and region are in its record. */
async function full(app) {
  if (app.project && app.region && SITE_ID.test(app.id ?? "")) return app;
  return findApp({ id: app.id, name: app.id ? undefined : app.name });
}

function checkEnvironments(environments) {
  const envs = [...new Set(environments ?? [])];
  for (const e of envs) {
    if (e === "development") throw unsupported(meta.provider, "environment development", `${SETUP}#environments`);
    if (!ENVIRONMENTS.includes(e)) throw new ProviderError(EXIT.ERROR, `Unknown environment "${e}" (${ENVIRONMENTS.join(", ")}).`);
  }
  if (!envs.length) throw new ProviderError(EXIT.ERROR, "No environment given.");
  return envs;
}

async function envSecret(site, environment) {
  return api().findSecret(site.region, { projectId: site.project, name: environment, path: ciNames(site).secretsPath });
}

/** An environment's values: {} when it has none yet. A version that is not a flat object of
 *  strings is an error, never read as empty. */
async function readEnv(site, environment) {
  const s = await envSecret(site, environment);
  if (!s) return { secret: null, values: {}, revision: null };
  const read = await api().readLatestVersion(site.region, s.id);
  if (read === null) return { secret: s, values: {}, revision: null };
  const { text, revision } = read;
  let values;
  try {
    values = JSON.parse(text);
  } catch {
    values = null;
  }
  if (!values || typeof values !== "object" || Array.isArray(values) || Object.values(values).some((v) => typeof v !== "string")) {
    throw new ProviderError(EXIT.ERROR, `The ${environment} values of the site are not readable at Scaleway (the secret ${ciNames(site).secretsPath}/${environment} holds something else): nothing was changed.`);
  }
  return { secret: s, values, revision };
}

/** A new version holding the whole environment, the previous one disabled (a step back), the
 *  older ones deleted: each version is billed. An environment is written whole from what was read
 *  a moment before: `readRevision` is the version these values were built from, and a version
 *  another writer added in between (a second command, a deployment that writes the site's address)
 *  was replaced by this one without being read. That is said, never left silent (review of
 *  19/11/2026); their version is the one kept beside this one. */
async function writeEnv(site, environment, values, secret, readRevision = null) {
  let s = secret;
  if (!s) {
    s = await api().createSecret(site.region, {
      projectId: site.project,
      name: environment,
      path: ciNames(site).secretsPath,
      description: `Hypervibe: the ${environment} values of the site ${site.name}`,
      tags: [SITE_TAG],
    });
  }
  const sorted = Object.fromEntries(Object.keys(values).sort().map((k) => [k, values[k]]));
  const made = await api().addVersion(site.region, s.id, JSON.stringify(sorted));
  const mine = Number(made?.revision ?? 0);
  const keep = mine - 1;
  let crossed = false;
  for (const v of await api().listVersions(site.region, s.id)) {
    const revision = Number(v.revision);
    if (!Number.isFinite(revision)) continue;
    // Read in the list itself, never deduced from the numbers alone: a version between the one
    // read and the one written is someone else's.
    if (readRevision !== null && revision > readRevision && revision < mine) crossed = true;
    if (revision < keep && !["deleted", "scheduled_for_deletion"].includes(v.status)) {
      await api().deleteVersion(site.region, s.id, revision).catch(() => {});
    }
  }
  if (crossed) {
    throw new ProviderError(EXIT.ERROR, `The ${environment} values of the site were also changed by someone else at the same moment (another command, or a deployment): this write went through and replaced theirs, without having read it. List the site's variables, and write again what is missing.`, { reason: "crossed-write" });
  }
}

export async function setVars(app, vars, { environments }) {
  const envs = checkEnvironments(environments);
  const site = await full(app);
  const written = {};
  for (const environment of envs) {
    const { secret, values, revision } = await readEnv(site, environment);
    await writeEnv(site, environment, { ...values, ...Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])) }, secret, revision);
    written[environment] = Object.keys(vars);
  }
  // Every value is kept as a secret at Scaleway; a NEXT_PUBLIC_ one is public by construction.
  return { written, readable: {} };
}

export async function listVars(app) {
  const site = await full(app);
  const byName = new Map();
  for (const environment of ENVIRONMENTS) {
    for (const name of Object.keys((await readEnv(site, environment)).values)) {
      if (!byName.has(name)) byName.set(name, { name, environments: [], secret: !isPublicVar(name) });
      byName.get(name).environments.push(environment);
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function removeVars(app, names, { environments }) {
  const envs = checkEnvironments(environments);
  const site = await full(app);
  const removed = {};
  for (const environment of envs) {
    const { secret, values, revision } = await readEnv(site, environment);
    const gone = names.filter((n) => Object.hasOwn(values, n));
    if (!gone.length) continue;
    for (const n of gone) delete values[n];
    await writeEnv(site, environment, values, secret, revision);
    removed[environment] = gone;
  }
  return { removed };
}

/** A backup's read (rule 2: the caller writes the values to a file; they are never printed).
 *  Everything is given back: the values live in Secret Manager, readable by this key. */
export async function readVars(app, environment) {
  const [env] = checkEnvironments([environment]);
  const site = await full(app);
  return { values: (await readEnv(site, env)).values, unreadable: [] };
}

// ── the containers ─────────────────────────────────────────────────────────
function nsOf(site) {
  return splitId(site.id);
}

async function containersOf(site) {
  const { region, nsId } = nsOf(site);
  return (await api().listContainers(region, { namespaceId: nsId })).filter((c) => c.namespace_id === nsId || c.namespace_id === undefined);
}

const productionOf = (list) => list.find((c) => c.name === PRODUCTION) ?? null;
const previewsOf = (list) => list.filter((c) => String(c.name ?? "").startsWith(PREVIEW_PREFIX));
const endpointUrl = (c) => (c?.public_endpoint ? `https://${String(c.public_endpoint).replace(/^https?:\/\//, "").replace(/\/+$/, "")}` : null);
/** The commit a container runs, from its image's tag (`<environment>-<commit>`). */
const commitOfImage = (image) => /:(?:production|preview)-([0-9a-f]{7,40})$/i.exec(String(image ?? ""))?.[1] ?? null;
const sameCommit = (a, b) => Boolean(a && b) && (a === b || a.startsWith(b) || b.startsWith(a));

/** What the build needs of this module, handed to build/builder.mjs: the site as the provider
 *  shows it now (its tags say its registry, its sleep, the size of its builds), and this module's
 *  own readers. */
async function buildKit(app) {
  const c = need();
  const found = await full(app);
  const { region, nsId } = nsOf(found);
  const ns = await api().getNamespace(region, nsId);
  if (!ns || ns.status === "deleting") throw new ProviderError(EXIT.NOT_FOUND, `No site with this identifier at Scaleway (${found.id}).`);
  const w = await who();
  const kit = kitOf({ hostApi: api(), hostAccount: account(), identity: w, ns: { region, ...ns }, secretKey: key().secretKey, fetchImpl: c.fetchImpl, options: c.options, projectDir: c.projectDir });
  const { site } = kit;
  return {
    ...kit,
    readEnv: (environment) => readEnv(site, environment),
    setVars: (vars, opts) => setVars(site, vars, opts),
    containers: () => containersOf(site),
    address: () => address(site),
  };
}

/** What every build of a site's task needs, from the clients its caller holds: the site as the
 *  provider shows it now (its tags say its registry, its sleep, the size of its builds), its names
 *  and this module's own readers that need no configuration. */
function kitOf({ hostApi, hostAccount, identity, ns, secretKey, fetchImpl, options = {}, projectDir }) {
  const site = { ...appFrom(ns, identity.organizationId), tags: (ns.tags ?? []).map(String) };
  return {
    api: hostApi,
    account: hostAccount,
    org: identity.organizationId,
    callerId: identity.bearer?.id ?? null,
    site,
    region: ns.region,
    nsId: ns.id,
    names: ciNames(site),
    secretKey,
    fetchImpl: fetchImpl ?? fetch,
    options,
    apiBase: options.apiBase ?? API,
    projectDir,
    siteTag: SITE_TAG,
    branchTag: BRANCH_TAG,
    alwaysOnTag: ALWAYS_ON_TAG,
    productionName: PRODUCTION,
    previewName,
    isPublicVar,
    endpointUrl,
    /** The size the site's builds start at, recorded on its namespace (a build lacked memory). */
    recordSize: async (index) => {
      site.tags = [...site.tags.filter((t) => !t.startsWith(SIZE_TAG)), `${SIZE_TAG}${index}`];
      await hostApi.updateNamespace(ns.region, ns.id, { tags: site.tags });
    },
  };
}

/**
 * The site's build task, lent to ANOTHER image of the same project: a process beside the site,
 * built without a forge as the site is (scripts/process/providers/scaleway/, decision of the author,
 * 21/11/2026). The same definition, the same key bounded to the site's Project, the same registry
 * and archive of the commit: nothing is made twice. Given its caller's own clients (this module's
 * configuration is never read nor touched), and the site found by its exact name and tag in the
 * project's Project, never by resemblance.
 * @param {{project: string, hostApi: object, hostAccount: object, identity: {organizationId: string,
 *   bearer?: {id: string}}, secretKey: string, fetchImpl?: Function, options?: object, projectDir: string,
 *   containers: () => Promise<object[]>}} o  `containers`: the containers whose images a pruning keeps
 * @returns {Promise<object|null>} the kit, or null when the project has no site at Scaleway
 */
export async function siteBuildKit({ project, hostApi, hostAccount, identity, secretKey, fetchImpl, options = {}, projectDir, containers }) {
  checkName(project);
  const scope = await hostAccount.findProject(identity.organizationId, ciNames({ name: project }).scope);
  if (!scope) return null;
  for (const [region] of REGIONS) {
    for (const ns of await hostApi.listNamespaces(region, { projectId: scope.id, name: project })) {
      if (ns.name !== project || !ours(ns) || ns.status === "deleting" || (ns.project_id && ns.project_id !== scope.id)) continue;
      return { ...kitOf({ hostApi, hostAccount, identity, ns: { region, ...ns }, secretKey, fetchImpl, options, projectDir }), containers };
    }
  }
  return null;
}

/** A person's project: the commit's archive is sent to the host, which builds the image in a task
 *  of its own and starts it now (build/builder.mjs); waitFor follows it. `ref`: a commit or a
 *  branch of the folder's repository (HEAD by default), never the working tree. In an
 *  organisation's harness the image is built by the project's continuous integration: nothing
 *  here builds. */
/** Does the repository's continuous integration hold a key of its own on this site (a project made
 *  before the build task existed, or one collaborators joined: its bearer is `<site>-ci`)? Then a
 *  push may still deploy it, and a commit nothing started here is waited for, as before. */
async function ciHoldsKey(site) {
  // A project's publishing key reads no application: the site deploys from this computer only.
  if (need().options.projectKey === true) return false;
  const w = await who();
  return Boolean(await account().findApplication(w.organizationId, ciNames(site).bearer));
}

export async function deploy(app, { environment = "production", ref, folder, renewBuildKey = false } = {}) {
  if (!fromMachine()) throw unsupported(meta.provider, "deploy (the site's image is built by the project's continuous integration: push to the branch)", `${SETUP}#deploy`);
  const [env] = checkEnvironments([environment]);
  try {
    const kit = await buildKit(app);
    const first = !(await containersOf(kit.site)).some((x) => (env === "production" ? x.name === PRODUCTION : String(x.name ?? "").startsWith(PREVIEW_PREFIX)));
    return { ...(await startDeployment(kit, { environment: env, ref, folder, renewKey: renewBuildKey })), first };
  } catch (e) {
    throw byHandIf(e, "deploy");
  }
}

/** THIS deployment (rule 7). A deployment the harness started from this machine: its build task
 *  followed, step by step (`onProgress`), then its container (build/builder.mjs). Otherwise the
 *  container of the environment whose image carries the commit, ready or in error, said as such:
 *  until the continuous integration has pushed the image, the container still runs the previous
 *  one, and the wait goes on. */
export async function waitFor(app, { sha, id, environment, timeoutSeconds, onProgress }) {
  if (!sha && !id) throw new ProviderError(EXIT.ERROR, "THIS deployment: its commit or its container's identifier (rule 7).");
  const c = need();
  if (fromMachine()) {
    const kit = await buildKit(app);
    const run = await buildRun(kit, { id, sha, environment });
    if (run) return followDeployment(kit, { run, timeoutSeconds, onProgress });
    // No build of this commit was ever started, and no container serves it: at this host nothing
    // will build it by itself. Said at once, never after the whole timeout.
    if (sha && !id) {
      const list = await containersOf(kit.site);
      const pool = environment === "preview" ? previewsOf(list) : environment === "production" ? [productionOf(list)].filter(Boolean) : list;
      if (!pool.some((x) => sameCommit(commitOfImage(x.image), sha)) && !(await ciHoldsKey(kit.site))) {
        return {
          state: "failed",
          sha,
          notStarted: true,
          reason: `no deployment of commit ${String(sha).slice(0, 8)} was started: at this host a deployment is a command of the harness (deploy), never a push`,
          next: "start it (host.mjs deploy: a publication, with the person's word), then wait for the identifier it gives",
        };
      }
    }
  }
  const site = await full(app);
  const { region } = nsOf(site);
  const every = (c.options.pollSeconds ?? 5) * 1000;
  const deadline = Date.now() + timeoutSeconds * 1000;
  let seen = null;
  for (;;) {
    let target = null;
    if (id) {
      target = await api().getContainer(region, id);
      if (target && target.namespace_id && target.namespace_id !== nsOf(site).nsId) throw new ProviderError(EXIT.ERROR, "This container belongs to another site.");
    } else {
      const list = await containersOf(site);
      const pool = environment === "preview" ? previewsOf(list) : environment === "production" ? [productionOf(list)].filter(Boolean) : list;
      target = pool.find((x) => sameCommit(commitOfImage(x.image), sha)) ?? null;
    }
    if (target && (!sha || sameCommit(commitOfImage(target.image), sha))) {
      seen = target;
      const out = { id: target.id, url: endpointUrl(target), sha: commitOfImage(target.image) };
      if (target.status === "ready") return { state: "ready", ...out };
      if (target.status === "error" || target.status === "locked") return { state: "failed", ...out, reason: target.error_message ?? target.status };
    }
    if (Date.now() >= deadline) {
      return seen
        ? { state: "timeout", id: seen.id, url: endpointUrl(seen), sha: commitOfImage(seen.image), reason: `still ${seen.status} after ${timeoutSeconds} s` }
        : { state: "timeout", reason: `no container runs ${sha ?? id} after ${timeoutSeconds} s: the continuous integration may still be building its image` };
    }
    await sleep(every);
  }
}

// ── addresses ───────────────────────────────────────────────────────────────
function hostOf(url) {
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** The production address, read (rule 5): a ready domain of the person's wins over Scaleway's. */
export async function address(app, { environment = "production" } = {}) {
  if (environment !== "production") throw new ProviderError(EXIT.ERROR, "A preview has one address per branch: the previews list gives them.");
  const site = await full(app);
  const prod = productionOf(await containersOf(site));
  const own = endpointUrl(prod);
  if (!prod || !own) throw new ProviderError(EXIT.NOT_FOUND, "This site has no production address yet: it was never deployed to production.");
  const domains = (await api().listDomains(nsOf(site).region, { containerId: prod.id })).filter((d) => d.container_id === prod.id);
  const ready = domains.filter((d) => d.status === "ready").map((d) => `https://${d.hostname}`);
  return { url: ready[0] ?? own, aliases: [...ready, own] };
}

/** Read, never matched by pattern alone (rule 5): the addresses of the site's own containers and
 *  domains. Another site's container at Scaleway is never this one's. */
export async function ownsAddress(app, url) {
  const host = hostOf(url);
  if (!host) throw new ProviderError(EXIT.ERROR, `"${url}" is not an address.`);
  const onHostDomain = host.endsWith(DOMAIN);
  const site = await full(app);
  const list = await containersOf(site);
  for (const c of list) {
    if (hostOf(endpointUrl(c) ?? "") === host) return { owned: true, kind: c.name === PRODUCTION ? "production" : "preview", onHostDomain };
  }
  const prod = productionOf(list);
  if (prod) {
    const domains = await api().listDomains(nsOf(site).region, { containerId: prod.id });
    if (domains.some((d) => d.container_id === prod.id && String(d.hostname).toLowerCase() === host)) return { owned: true, kind: "production", onHostDomain };
  }
  return { owned: false, kind: null, onHostDomain };
}

// ── previews: a container per branch ────────────────────────────────────────
const containerState = (status) => ({ ready: "ready", error: "failed", locked: "failed", creating: "building", updating: "building", upgrading: "building" })[status] ?? null;

export async function listPreviews(app) {
  const site = await full(app);
  return previewsOf(await containersOf(site)).map((c) => ({
    id: c.id,
    branch: tagValue(c.tags, BRANCH_TAG),
    url: endpointUrl(c),
    // A container per branch: its address is already the same at every push (2.5.16).
    stableUrl: endpointUrl(c),
    createdAt: c.created_at ?? null,
    state: containerState(c.status),
  }));
}

export async function deletePreview(app, id) {
  const site = await full(app);
  const { region, nsId } = nsOf(site);
  const c = await api().getContainer(region, id);
  if (!c) return { deleted: false, absent: true };
  if (c.namespace_id !== nsId) throw new ProviderError(EXIT.ERROR, "This container belongs to another site: nothing was deleted.");
  if (!String(c.name ?? "").startsWith(PREVIEW_PREFIX)) throw new ProviderError(EXIT.ERROR, "This container is the site's production, not a preview: nothing was deleted.");
  await api().deleteContainer(region, id);
  return { deleted: true };
}

// ── domains ─────────────────────────────────────────────────────────────────
/** The records a domain needs, both answers given, each saying what it is for (whether the domain
 *  is the apex of its zone is the DNS side's knowledge): a CNAME to the container's own address,
 *  flattened at the apex (or an ALIAS where the DNS host has no flattening). */
function recordsFor(domain, endpointHost) {
  return [
    { type: "CNAME", name: domain, value: endpointHost, for: "subdomain" },
    { type: "CNAME", name: domain, value: endpointHost, for: "apex", flattening: true },
  ];
}

/** Does the domain already lead to the container? Compared by the addresses both resolve to: a
 *  flattened apex shows no CNAME. */
async function pointsTo(domain, endpointHost) {
  const c = need();
  const resolve = c.options.resolve ?? (async (h) => (await lookup(h, { all: true })).map((a) => a.address));
  try {
    const [mine, theirs] = await Promise.all([resolve(domain), resolve(endpointHost)]);
    return mine.length > 0 && mine.some((a) => theirs.includes(a));
  } catch {
    return false;
  }
}

/** Scaleway adds a domain only once its record leads to the container (it checks it at once, and
 *  puts the domain in error after 3 minutes otherwise). Until then the records are returned, and
 *  the domain waits for the DNS; a later status completes the attachment. */
async function attachOrWait(app, domain, { create }) {
  const site = await full(app);
  const { region } = nsOf(site);
  const prod = productionOf(await containersOf(site));
  if (!prod || !prod.public_endpoint) throw new ProviderError(EXIT.NOT_FOUND, "The site was never deployed to production: a domain is attached to its production.");
  const endpointHost = hostOf(prod.public_endpoint);
  const records = recordsFor(domain, endpointHost);
  const find = async () => (await api().listDomains(region, { containerId: prod.id })).find((d) => d.container_id === prod.id && String(d.hostname).toLowerCase() === domain.toLowerCase()) ?? null;
  let d = await find();
  if (!d && create && (await pointsTo(domain, endpointHost))) {
    try {
      d = await api().createDomain(region, { containerId: prod.id, hostname: domain });
    } catch (e) {
      if (!/already|exist/i.test(e?.message ?? "")) throw e;
      d = await find();
    }
  }
  if (!d) return { verified: false, records, certificate: null, waiting: "dns" };
  const certificate = d.status === "ready" ? "ready" : d.status === "error" ? "error" : "pending";
  return { verified: d.status === "ready", records, certificate, ...(d.error_message ? { reason: d.error_message } : {}) };
}

export async function attachDomain(app, domain) {
  return attachOrWait(app, domain, { create: true });
}

export async function domainStatus(app, domain) {
  return attachOrWait(app, domain, { create: true });
}

/** An address taken off the site (contract: detachDomain): deleted from every container of the
 *  site that carries it, then the lists read again: still shown, never said detached. The record
 *  at the DNS host is not touched (the next site gives its own). */
export async function detachDomain(app, domain) {
  const site = await full(app);
  const { region } = nsOf(site);
  const wanted = String(domain).toLowerCase();
  const carried = async () => {
    const found = [];
    for (const c of await containersOf(site)) {
      for (const d of await api().listDomains(region, { containerId: c.id })) if (d.container_id === c.id && String(d.hostname).toLowerCase() === wanted) found.push(d);
    }
    return found;
  };
  const before = await carried();
  if (!before.length) return { detached: false, wasAttached: false };
  for (const d of before) await api().deleteDomain(region, d.id);
  if ((await carried()).length) throw new ProviderError(EXIT.ERROR, `Scaleway accepted taking ${domain} off the site and still shows it there: not said detached.`);
  return { detached: true, wasAttached: true };
}

// ── suspend, destroy ────────────────────────────────────────────────────────
/** Every container made private: it answers no one without a token, and nothing is destroyed.
 *  (Each update redeploys the container, as every update does.) */
export async function suspendApp(app) {
  const site = await full(app);
  const { region } = nsOf(site);
  const list = await containersOf(site);
  for (const c of list) if (c.privacy !== "private") await api().updateContainer(region, c.id, { privacy: "private" });
  const after = await containersOf(site);
  const all = after.every((c) => c.privacy === "private");
  return { suspended: all, verified: all, containers: after.length };
}

/** The values, the containers, the registry, then the namespace. The Project stays here: it may
 *  hold the project's storage and database, which their own capabilities remove, and Scaleway
 *  deletes it only once what the site had in it is gone, some minutes later. The caller that
 *  deletes the whole project asks for it afterwards (removeEmptyScope, below). */
export async function destroyApp(app, { confirm }) {
  if (confirm !== app.name) throw new ProviderError(EXIT.ERROR, `The site's exact name must be repeated (${app.name}): nothing was destroyed.`);
  let site;
  try {
    site = await full(app);
  } catch (e) {
    if (e?.code === EXIT.NOT_FOUND) return { destroyed: false, absent: true };
    throw e;
  }
  const { region, nsId } = nsOf(site);
  // The namespace goes LAST: it is the site's only record (its registry's identifier lives in its
  // tags, and a site whose namespace is gone is "absent" for every later command). Removed first,
  // a step that failed after it left the site's values (every production secret) and its registry
  // at the account, with nothing left to find them by, and the next run answered "absent"
  // (review of 19/11/2026). In this order a run that stops half-way is taken up again by the next.
  for (const environment of ENVIRONMENTS) {
    const s = await envSecret(site, environment);
    if (s) await api().deleteSecret(region, s.id);
  }
  for (const c of await containersOf(site)) await api().deleteContainer(region, c.id);
  // The site's build task, its key and its bearer (a person's project): before the registry and
  // the namespace, by which they are found.
  if (fromMachine()) {
    const w = await who();
    await removeBuild({ api: api(), account: account(), org: w.organizationId, callerId: w.bearer.id, names: ciNames(site), region, nsId, site });
  }
  if (site.registry) await api().deleteRegistry(region, site.registry);
  await api().deleteNamespace(region, nsId);
  const after = await api().getNamespace(region, nsId);
  const gone = !after || after.status === "deleting";
  // What stays, said: the Project that held the site. It is also where this project's file
  // storage and database live at this provider, so destroying the site never deletes it for them,
  // and the provider deletes a Project only once everything in it is gone, which takes it some
  // minutes.
  const remains = [
    {
      what: `the Scaleway Project "${ciNames(site).scope}"`,
      why: "the envelope the site lived in at the account: this project's file storage and database live in it too at this provider, and the provider deletes a Project only once everything in it is gone (a registry and a namespace take some minutes to leave)",
      cost: "nothing: a Project is not billed, only what it holds",
      remove: "Scaleway's console, the Project's Settings, Delete Project, once it shows no resource",
      // Named, so that a caller who removes it afterwards (/delete-project: the database's module
      // once its backups and everything else are gone, or removeEmptyScope below) no longer says
      // it stays.
      scope: ciNames(site).scope,
    },
  ];
  return { destroyed: true, verified: gone, remains };
}

/** Does Scaleway refuse to delete this Project because it still holds something? HTTP 412, type
 *  `precondition_failed`, "precondition is not respected" (measured on 08/12/2026); the same test
 *  as the database's module (removeScope). */
const stillHolds = (e) => e?.httpStatus === 412 || e?.status === 412 || e?.apiType === "precondition_failed" || /not empty|still in use|precondition/i.test(String(e?.message ?? ""));

/** What a destroyed site still has in its Project while Scaleway takes it away: its image
 *  registries (a process's images live in the site's registry, never in one of their own) and its
 *  namespace of containers, or any namespace on its way out (the processes' own, deleted beside
 *  the site by the same /delete-project). Every region of the module is asked. A namespace of
 *  another capability that stays is not the site's: it is "something else". */
async function leavingIn(projectId) {
  const left = [];
  for (const [region] of REGIONS) {
    for (const r of await api().listRegistries(region, { projectId })) if (r.project_id === projectId || r.project_id === undefined) left.push(`the registry ${r.name}`);
    for (const ns of await api().listNamespaces(region, { projectId })) {
      if ((ns.project_id === projectId || ns.project_id === undefined) && (ours(ns) || ns.status === "deleting")) left.push(`the namespace ${ns.name}`);
    }
  }
  return left;
}

/** How many refusals in a row, with nothing of the site left in the Project, are waited through
 *  before it is said to hold something else: about thirty seconds at the default pace. */
const GRACE_TRIES = 6;

/** The Project a destroyed site lived in, removed once it is empty (contract: removeEmptyScope,
 *  amended 08/12/2026). Found by a real /delete-project of a project without a database
 *  (07/12/2026): the site's deletion left the Project, only the database's module removed it
 *  afterwards, so without a database it stayed, empty, and the person was sent to the console.
 *
 *  Scaleway deletes a Project only when it holds nothing (412 otherwise), and what the site had
 *  in it takes a moment to leave: an empty registry 2 to 9 seconds, one that carried images a few
 *  minutes (measured on 08/12/2026). So: ask; while Scaleway refuses, look at what of the site is
 *  still there; while there is some, wait and ask again (5 minutes at most, every 5 seconds).
 *  When NOTHING of the site is left and it still refuses for about thirty seconds, the Project
 *  holds something else (the project's files, database or sending domain at this provider, which
 *  the person chose to keep, or that failed to leave): said at once (`holdsOther`), without
 *  waiting five minutes for nothing. Never forced: Scaleway's own refusal is what keeps a Project
 *  that holds something. Every other failure, a look that fails included, stops there with its
 *  reason.
 *  @param {{scope: string}} o  the Project's exact name, as destroyApp's `remains` gives it
 *  @param {{tries?: number, every?: number}} [wait]  how many asks, and the pause between two (ms)
 *  @returns {Promise<{removed: boolean, absent?: boolean, waitedSeconds?: number, why?: string, holdsOther?: boolean}>} */
export async function removeEmptyScope({ scope: name } = {}, { tries = 60, every = (need().options.pollSeconds ?? 5) * 1000 } = {}) {
  if (typeof name !== "string" || !name) throw new ProviderError(EXIT.ERROR, "removeEmptyScope needs the scope's exact name: nothing was removed.");
  const started = Date.now();
  const waited = () => Math.round((Date.now() - started) / 1000);
  const said = (e) => String(e?.message ?? e).slice(0, 200);
  let project;
  try {
    const w = await who();
    project = await account().findProject(w.organizationId, name);
  } catch (e) {
    return { removed: false, why: said(e) };
  }
  if (!project) return { removed: true, absent: true };
  let alone = 0;
  let left = [];
  for (let i = 0; i < tries; i += 1) {
    try {
      await account().deleteProject(project.id);
      return { removed: true, waitedSeconds: waited() };
    } catch (e) {
      if (!stillHolds(e)) return { removed: false, why: said(e) };
    }
    try {
      left = await leavingIn(project.id);
    } catch (e) {
      return { removed: false, why: `Scaleway still refuses to delete it, and what it holds could not be read (${said(e)})` };
    }
    alone = left.length ? 0 : alone + 1;
    if (alone >= GRACE_TRIES) {
      return { removed: false, holdsOther: true, waitedSeconds: waited(), why: "nothing of the site is left in it and Scaleway still refuses to delete it: it holds something else (this project's file storage, database or email sending domain at this provider, or something made by hand)" };
    }
    if (i < tries - 1) await sleep(every);
  }
  const span = Math.round((tries * every) / 1000);
  return { removed: false, waitedSeconds: waited(), why: `Scaleway was still emptying it after ${span >= 120 ? `${Math.round(span / 60)} minutes` : `${span} s`}${left.length ? ` (${left.slice(0, 4).join(", ")})` : ""}` };
}

// ── asleep or always on ─────────────────────────────────────────────────────
/** By default the site sleeps after 15 minutes without a visit: free within the account's monthly
 *  allowance, and the next visit starts it again. `on: true` keeps one instance of production
 *  running (billed for the size its container reserves: `cost`, with that `size`), `on: false`
 *  lets it sleep again. The choice is recorded on
 *  the site (a tag of its namespace), which the continuous integration reads at each production
 *  deployment; the production container, when it exists, follows at once (the update redeploys
 *  it, without downtime). Previews always sleep. Without `on`: read only. */
export async function alwaysOn(app, { on } = {}) {
  const site = await full(app);
  const { region, nsId } = nsOf(site);
  const read = async () => {
    const ns = await api().getNamespace(region, nsId);
    if (!ns || ns.status === "deleting") throw new ProviderError(EXIT.NOT_FOUND, `No site with this identifier at Scaleway (${site.id}).`);
    const production = productionOf(await containersOf(site));
    const tags = (ns.tags ?? []).map(String);
    return { tags, on: tags.includes(ALWAYS_ON_TAG), production };
  };
  const answer = (s) => {
    // The cost of THIS site's container, at the size it really has (a size chosen by hand, or
    // Scaleway's default on a site not deployed since 13/12/2026); the size a site is created at
    // while production does not exist yet.
    const size = sizeOf(s.production);
    return {
      on: s.on,
      production: s.production ? { running: Number(s.production.min_scale ?? 0) > 0 } : null,
      cost: alwaysOnCostOf(size ?? CREATED_SIZE).text,
      ...(size ? { size } : {}),
      sleepsAfterMinutes: 15,
    };
  };
  const before = await read();
  if (on === undefined) return answer(before);
  if (typeof on !== "boolean") throw new ProviderError(EXIT.ERROR, "alwaysOn: `on` is true or false.");
  try {
    if (before.on !== on) {
      await api().updateNamespace(region, nsId, { tags: on ? [...before.tags, ALWAYS_ON_TAG] : before.tags.filter((t) => t !== ALWAYS_ON_TAG) });
    }
    const want = on ? 1 : 0;
    if (before.production && Number(before.production.min_scale ?? 0) !== want) {
      await api().updateContainer(region, before.production.id, { min_scale: want });
    }
  } catch (e) {
    throw byHandIf(e, "alwaysOn");
  }
  const after = await read();
  const production = after.production ? Number(after.production.min_scale ?? 0) > 0 : null;
  return { ...answer(after), verified: after.on === on && (production === null || production === on) };
}

// ── what the plan allows (rule 8) ───────────────────────────────────────────
/** Dated, with their sources: Scaleway's serverless offer has no plan tiers, it is pay as you go
 *  (checked on 29/09/2026). */
const PLAN_FACTS = {
  checked: "2026-09-29",
  sources: [
    "https://www.scaleway.com/en/pricing/serverless/",
    "https://www.scaleway.com/en/docs/serverless-containers/reference-content/containers-limitations/",
    "https://www.scaleway.com/en/docs/serverless-containers/reference-content/containers-autoscaling/",
    "https://www.scaleway.com/en/contracts/",
  ],
};

export async function limits() {
  return {
    plan: "pay-as-you-go",
    checked: PLAN_FACTS.checked,
    commercialUse: true,
    // A data processing agreement is among Scaleway's contracts, not tied to an offer.
    dpa: true,
    scaleToZero: true,
    // The site sleeps when nobody visits it, unless one instance is kept running (alwaysOn).
    // wakeSeconds: at the size a site is created at. Reported on 13/12/2026 from a site in use, at
    // 0.25 vCPU and 512 MB: the first visit after a sleep took 24.6 s, the next one 0.5 s. At
    // Scaleway's default size, 1 vCPU and 2 GB, a new Next.js site took 16 s on 30/09/2026 (the first
    // visit after 24 minutes without one, the next one 0.1 s). One measure each, on two different
    // sites: an order of magnitude, not a promise; a smaller container wakes more slowly.
    sleep: { afterMinutes: 15, byDefault: true, wakeSeconds: 25, alwaysOnCost: ALWAYS_ON_COST },
    // A request may run from 10 s to 60 min, as the container's timeout says (beyond: Serverless Jobs).
    maxRequestSeconds: 3600,
    cacheSurvives: "per instance only: lost when the site scales to zero (after 15 minutes without a visit), unless one instance always runs (about 7 EUR excl. VAT a month at 0.28 vCPU and 512 MB)",
    ceilings: {
      freeTierPerMonth: { gbSeconds: 400000, vcpuSeconds: 200000, scope: "per account" },
      price: { perGbSecond: 0.000002, perVcpuSecond: 0.00001, currency: "EUR" },
      requestSeconds: { min: 10, max: 3600 },
      namespacesPerProject: 100,
      containersPerOrganisation: 1000,
      domainsPerContainer: 50,
      variables: 200,
      secretVariables: 200,
      imageGB: 1,
      url: "https://www.scaleway.com/en/docs/serverless-containers/reference-content/containers-limitations/",
    },
    sources: PLAN_FACTS.sources,
  };
}

/** The site's namespace in Scaleway's console, for the person (what the harness does not read). */
export async function dashboard(app) {
  const { region, nsId } = splitId(app.id);
  return { url: `https://console.scaleway.com/containers/namespaces/${region}/${nsId}/containers` };
}

/** One deployment path (rule 1) holds by construction: Scaleway has no integration with a
 *  repository, the continuous integration is the only path. Nothing to cut. */
export async function disconnectRepository() {
  return { disconnected: false, wasLinked: false };
}

// ── a continuous integration's key, limited to the site's project (rule 9) ─
const sameRules = (current, wanted) => current.length === wanted.length && wanted.every((w, i) => {
  const c = current[i] ?? {};
  const set = (a) => JSON.stringify([...(a ?? [])].sort());
  return set(c.permission_set_names) === set(w.permission_set_names) && set(c.project_ids) === set(w.project_ids);
});

/**
 * A key limited to the site's project, for its continuous integration: an IAM application of its
 * own, a policy bounded to the project, a key. A key's secret is shown once: a key in place is
 * only described, unless `rotate` asks for a new one NEXT TO it (the old ones go once the new one
 * is filed: removeProjectAccess with oldKeysOnly). The answer carries the key under the neutral
 * names the workflows read: it goes to a script that files it in the same process, never to a
 * command line, and `takeBack()` deletes what the call made when it cannot be filed.
 */
export async function projectAccess(app, { rotate = false, inspect = false } = {}) {
  try {
    const site = await full(app);
    const names = ciNames(site);
    const w = await who();
    const org = w.organizationId;
    const identifiers = [
      { name: CI_SECRETS.space, value: site.project, secret: false },
      { name: CI_SECRETS.site, value: site.id, secret: false },
    ];
    let bearer;
    let held;
    try {
      bearer = await account().findApplication(org, names.bearer);
      if (bearer && bearer.id === w.bearer.id) throw new ProviderError(EXIT.ERROR, `"${names.bearer}" is the bearer of the account's own key: a site's access never touches it.`);
      held = bearer ? await account().keysOf(org, bearer.id) : [];
    } catch (e) {
      // Reading a site's access asks no more than reading the site: a key that may not read the
      // organisation's keys still gets the identifiers that a key made by hand needs beside it.
      if (inspect && e?.permission) {
        return { scope: site.project, bearers: null, inPlace: null, existing: null, expiresAt: null, previousKeys: null, identifiers, variables: [], takeBack: async () => {} };
      }
      throw e;
    }
    const describe = { scope: site.project, bearers: bearer ? [bearer.name] : [], inPlace: held.length > 0, identifiers };
    if (inspect || (held.length > 0 && !rotate)) {
      return { ...describe, existing: true, expiresAt: held.at(-1)?.expiresAt ?? null, previousKeys: held.length, variables: [], takeBack: async () => {} };
    }
    const undo = [];
    const takeBack = async () => {
      for (const step of undo.splice(0).reverse()) await step().catch(() => {});
    };
    try {
      if (!bearer) {
        bearer = await account().createApplication(org, names.bearer, `Hypervibe: the continuous integration of the site ${site.name}`);
        undo.push(() => account().deleteApplication(bearer.id));
      }
      const rules = [{ permission_set_names: [...CI_PERMISSIONS], project_ids: [site.project] }];
      const policy = await account().findPolicy(org, names.policy);
      if (!policy) {
        const made = await account().createPolicy({ organizationId: org, name: names.policy, description: `Hypervibe: rights of ${names.bearer}, on its site's project only`, applicationId: bearer.id, rules });
        undo.push(() => account().deletePolicy(made.id));
      } else {
        if (policy.application_id !== bearer.id) await account().attachPolicy(policy.id, bearer.id);
        if (!sameRules(await account().rulesOf(policy.id), rules)) await account().setRules(policy.id, rules);
      }
      const expiresAt = await account().keyExpiry(org);
      const k = await account().createKey({ applicationId: bearer.id, description: `Hypervibe: continuous integration of ${site.name}`, expiresAt, defaultProjectId: site.project });
      undo.push(() => account().deleteKey(k.accessKey));
      return {
        scope: site.project,
        bearers: [bearer.name],
        inPlace: true,
        existing: false,
        expiresAt: k.expiresAt ?? expiresAt,
        previousKeys: held.length,
        identifiers,
        variables: [{ name: CI_SECRETS.token, value: k.secretKey, secret: true }, ...identifiers],
        takeBack,
      };
    } catch (e) {
      await takeBack();
      throw e;
    }
  } catch (e) {
    throw byHandIf(e, "projectAccess");
  }
}

/** The site's keys, or all but the newest (`oldKeysOnly`, after a rotation, once the new one is
 *  filed). Everything removed: the keys, then the bearer and its policy. */
export async function removeProjectAccess(app, { oldKeysOnly = false } = {}) {
  const names = ciNames(app);
  const w = await who();
  const org = w.organizationId;
  const bearer = await account().findApplication(org, names.bearer);
  if (!bearer) return { removed: [], kept: [] };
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
}

// ── a project published from a collaborator's computer (the administrator's gesture) ──
/**
 * What an organisation's administrator prepares, with the organisation's key, so that a
 * collaborator publishes the project from their computer (decision of the author, 30/11/2026,
 * SETUP.md#project-publishing): the site's build task and its key (build/builder.mjs, prepareBuild),
 * then the project's PUBLISHING key, an application of its own (`hypervibe-<project>-publish`)
 * whose policy is bounded to the site's project (PUBLISH_PERMISSIONS), its key valid as long as the
 * organisation lets a key live. Not a verb of the host contract: this module's own, which the
 * administrator's harness looks for (as a process reads siteBuildKit).
 *
 * As projectAccess: a key in place is only described (a secret is shown once), unless `rotate` asks
 * for a new one NEXT TO it (the old ones go once the new one is filed: removeProjectPublishing with
 * oldKeysOnly); `inspect` makes nothing. The answer carries the key ONCE, to a script that files it
 * in the same process (`key.id`, `key.secret`, and `space`, the organisation it belongs to, which
 * the key cannot read for itself); `takeBack()` deletes what the call made when it cannot be filed.
 * The build task is prepared first: a key is never handed out for a task that is not there.
 * @param {object} app
 * @param {{rotate?: boolean, inspect?: boolean, renewBuildKey?: boolean}} [o]
 */
export async function projectPublishing(app, { rotate = false, inspect = false, renewBuildKey = false } = {}) {
  if (need().options.projectKey === true) {
    throw new ProviderError(EXIT.NOT_CONFIGURED, "A project's publishing key makes no key and prepares nothing: the administrator does, with the organisation's key. Nothing was done.", { reason: "admin-gesture", procedure: `${SETUP}#project-publishing` });
  }
  try {
    const kit = await buildKit(app);
    const { site, org } = kit;
    const names = ciNames(site);
    const w = await who();
    let bearer = await account().findApplication(org, names.publishBearer);
    if (bearer && bearer.id === w.bearer?.id) throw new ProviderError(EXIT.ERROR, `"${names.publishBearer}" is the bearer of the account's own key: a project's publishing never touches it.`);
    const held = bearer ? await account().keysOf(org, bearer.id) : [];
    const describe = { scope: site.project, space: org, bearer: names.publishBearer, inPlace: held.length > 0, permissions: [...PUBLISH_PERMISSIONS] };
    if (inspect) {
      return { ...describe, existing: held.length > 0, expiresAt: held.at(-1)?.expiresAt ?? null, previousKeys: held.length, build: await prepareBuild(kit, { inspect: true }), key: null, takeBack: async () => {} };
    }
    const build = await prepareBuild(kit, { renew: renewBuildKey });
    if (held.length > 0 && !rotate) {
      return { ...describe, existing: true, expiresAt: held.at(-1)?.expiresAt ?? null, previousKeys: held.length, build, key: null, takeBack: async () => {} };
    }
    const undo = [];
    const takeBack = async () => {
      for (const step of undo.splice(0).reverse()) await step().catch(() => {});
    };
    try {
      if (!bearer) {
        bearer = await account().createApplication(org, names.publishBearer, `Hypervibe: the publication of the site ${site.name} from a collaborator's computer`);
        undo.push(() => account().deleteApplication(bearer.id));
      }
      const rules = [{ permission_set_names: [...PUBLISH_PERMISSIONS], project_ids: [site.project] }];
      const policy = await account().findPolicy(org, names.publishBearer);
      if (!policy) {
        const made = await account().createPolicy({ organizationId: org, name: names.publishBearer, description: `Hypervibe: rights of ${names.publishBearer}, on its site's project only`, applicationId: bearer.id, rules });
        undo.push(() => account().deletePolicy(made.id));
      } else {
        if (policy.application_id !== bearer.id) await account().attachPolicy(policy.id, bearer.id);
        if (!sameRules(await account().rulesOf(policy.id), rules)) await account().setRules(policy.id, rules);
      }
      const expiresAt = await account().keyExpiry(org);
      const k = await account().createKey({ applicationId: bearer.id, description: `Hypervibe: publication of ${site.name} from a collaborator's computer`, expiresAt, defaultProjectId: site.project });
      undo.push(() => account().deleteKey(k.accessKey));
      return { ...describe, inPlace: true, existing: false, expiresAt: k.expiresAt ?? expiresAt ?? null, previousKeys: held.length, build, key: { id: k.accessKey, secret: k.secretKey }, takeBack };
    } catch (e) {
      await takeBack();
      throw e;
    }
  } catch (e) {
    throw byHandIf(e, "projectPublishing");
  }
}

/** The project's publishing keys, or all but the newest (`oldKeysOnly`, after a rotation, once the
 *  new one is filed). Otherwise the keys, the application and its policy; then, unless `keepBuild`,
 *  the build task the administrator prepared (its definition, its key's secret, its own
 *  application), found through the site, so BEFORE the site is destroyed. `keepBuild`: the first
 *  time of an organisation's /delete-project (the archiving, decision of the author, 01/12/2026):
 *  nobody publishes an archived project, and the task, which nobody can start without that key,
 *  waits for a restoration or for the second time. Returns what it removed, names only. */
export async function removeProjectPublishing(app, { oldKeysOnly = false, keepBuild = false } = {}) {
  if (need().options.projectKey === true) {
    throw new ProviderError(EXIT.NOT_CONFIGURED, "A project's publishing key removes nothing: the administrator does, with the organisation's key. Nothing was done.", { reason: "admin-gesture" });
  }
  const site = await full(app);
  const names = ciNames(site);
  const w = await who();
  const org = w.organizationId;
  const removed = [];
  const bearer = await account().findApplication(org, names.publishBearer);
  const held = bearer ? [...(await account().keysOf(org, bearer.id))].sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? ""))) : [];
  const doomed = oldKeysOnly ? held.slice(0, -1) : held;
  for (const k of doomed) {
    await account().deleteKey(k.accessKey);
    removed.push(k.accessKey);
  }
  if (oldKeysOnly) return { removed, kept: held.filter((k) => !doomed.includes(k)).map((k) => k.accessKey) };
  const policy = await account().findPolicy(org, names.publishBearer);
  if (policy) await account().deletePolicy(policy.id);
  if (bearer) {
    await account().deleteApplication(bearer.id);
    removed.push(names.publishBearer);
  }
  if (keepBuild) return { removed, kept: [], buildKept: true };
  const { region, nsId } = nsOf(site);
  removed.push(...(await removeBuild({ api: api(), account: account(), org, callerId: w.bearer?.id ?? null, names, region, nsId, site })));
  return { removed, kept: [] };
}

// ── what a project's continuous integration runs, and what a project carries ─
/** The script a project's continuous integration calls (CI_SCRIPT): build the image, push it,
 *  deploy it, write and read the environments. Carried next to this module (ci/). */
export function pipeline() {
  const file = join(HERE, "ci", "host-ci.mjs");
  if (!existsSync(file)) throw unsupported(meta.provider, "pipeline (this harness does not carry the continuous integration's script)", `${SETUP}#pipeline`);
  return { files: [{ path: CI_SCRIPT, content: readFileSync(file, "utf8") }], env: Object.values(CI_SECRETS) };
}

/** The Dockerfile the image is built with, and the list of what never goes into it (the project's
 *  .env files first). Next.js must build its standalone output for the image, and only there:
 *  `nextConfig` says it (scripts/host/next-config.mjs writes it into the project's configuration),
 *  when STANDALONE_ENV is set, which the Dockerfile does; the build stops, saying so, without it.
 *  And a preview answers X-Robots-Tag: noindex, when PREVIEW_ENV is set, which the continuous
 *  integration does for a preview's build: Scaleway serves every container as it is, and keeps no
 *  preview out of search engines by itself. */
export function runtime({ pipeline = false } = {}) {
  const read = (name) => readFileSync(join(HERE, "runtime", name), "utf8");
  // A person's project is built by the host's own task, which needs no Dockerfile: the recipe is
  // delivered only where the forge's continuous integration builds the image (an organisation's
  // project, or a person's once collaborators join it: `pipeline`).
  const byTask = fromMachine() && !pipeline;
  return {
    files: byTask
      ? []
      : [
          { path: "Dockerfile", content: read("Dockerfile") },
          { path: ".dockerignore", content: read("dockerignore") },
        ],
    nextConfig: { output: "standalone", whenEnv: STANDALONE_ENV, noindexWhenEnv: PREVIEW_ENV },
    // The image installs the project with corepack: its pnpm must be the one that made the
    // lockfile, recorded in package.json (scripts/host/package-manager.mjs), never "the latest".
    pinPackageManager: true,
    pipelineRequired: !byTask,
    maxRequestSeconds: 300,
    maxRequestSecondsBy: "the container's timeout, 300 s as the continuous integration creates it, up to 3600 s",
    cacheSurvives: "per instance only: lost when the site scales to zero, unless one instance always runs",
    nativeCron: true,
  };
}

// ── common verbs ────────────────────────────────────────────────────────────
/** The rights the account's key needs in THIS harness: the build task's too where it builds. */
const keyNeeds = () => (fromMachine() ? [...KEY_RIGHTS, ...BUILD_KEY_RIGHTS] : KEY_RIGHTS);

export function requirements() {
  // Nothing on the person's machine: the image is built at the host (a task of its own), or by
  // the continuous integration, which has Docker.
  return { clis: [], secrets: [{ ...meta.secret, rights: keyNeeds().map((r) => r.set), procedure: `${SETUP}#rights` }] };
}

export async function status() {
  try {
    const w = await who();
    // The key opens the account; what it may do there is read too, never supposed: a site's first
    // creation used to find a missing right after the repository was made (19/11/2026).
    const rights = await keyReadiness(account(), keyNeeds(), `${SETUP}#rights`);
    return { signedIn: true, account: w.organizationId, bearer: { type: w.bearer.type, name: w.bearer.name ?? null }, keyExpiresAt: w.keyExpiresAt ?? null, space: { id: w.organizationId, name: null, chosen: true, source: "the key" }, ...rights };
  } catch (e) {
    if (e?.code === EXIT.NOT_CONFIGURED) return { signedIn: false, reason: e.message, procedure: `${SETUP}#key` };
    // Scaleway's own refusal of the key, and only that, is said as one (`keyRefused`): the key is then
    // to make again. A network or a server in trouble goes on as an error: nothing is known of the key.
    if (e?.status === 401) return { signedIn: false, keyRefused: true, reason: e.message, procedure: `${SETUP}#key-renew` };
    // A key that opens the account and may not even read itself: rights to add, not a key to make.
    if (e?.permission) return { signedIn: false, reason: "rights", detail: e.message, missing: ["IAMManager (on the organisation)"], procedure: `${SETUP}#rights` };
    throw e;
  }
}

/** Scaleway gives the month's consumption in its console, not to a key of this kind: the ceilings
 *  are said, the measure is where the person reads it. */
export async function quotas() {
  const cap = await limits();
  return { plan: cap.plan, planName: "Pay-as-you-go", measured: null, reason: "Scaleway shows the month's consumption in its console (Billing)", dashboard: "https://console.scaleway.com/billing/consumption", ceilings: cap.ceilings, checked: cap.checked };
}

/** The host's lines for a project's CLAUDE.md (the contract's `rules`): none, the CLAUDE.md a project
 *  receives naming its host through this module already (meta.displayName). */
export function rules() {
  // A project that carries the image's recipe (the Dockerfile, delivered only where the forge's
  // continuous integration builds: made before the build task, or joined by collaborators) is
  // deployed by its pushes too: its rules stay what they were.
  if (!fromMachine() || existsSync(join(need().projectDir, "Dockerfile"))) return [];
  // A person's project, built at the host from this machine: what a later session must know, and
  // nothing in the code says (a push deploys nothing here).
  return [
    "Deployment: this site is built AT its host and put online by a command of the harness, never by a push: `node <plugin>/scripts/host/host.mjs deploy` (production: a publication, ask first), then `node <plugin>/scripts/host/host.mjs wait --id <the id it gives> --timeout 900`. It sends the commit at HEAD (commit first: what is not committed is not online), and takes a few minutes. `deploy --environment preview` on a branch makes that branch's preview.",
    "A build that fails says its step and the end of what it printed: fix it here (`pnpm lint`, `pnpm tsc --noEmit`), commit, deploy again. Its values are the host's (push them with the harness before deploying).",
  ];
}

export function subprocessor({ region } = {}) {
  // The region the facade read, never assumed (rule 10): unknown, its city is not said (final review,
  // 3.7). Every region of this host is in the EU, so the EU stays true whichever it is.
  const r = region ? REGIONS.find(([id]) => id === region) : null;
  const where = r ? `${r[1].split(",")[0]} - ${r[0]}` : "région non consignée";
  const whereEn = r ? `${r[1].split(",")[0]} - ${r[0]}` : "region not recorded";
  return {
    key: "scaleway-serverless-containers",
    entry: {
      key: "scaleway-serverless-containers",
      name: "Scaleway SAS",
      address: "8 rue de la Ville l'Évêque, 75008 Paris, France",
      country: "FR",
      purpose: `Hébergement du site et exécution de son code (${r ? `région ${where}` : where})`,
      dataTypes: ["Adresses IP", "Logs serveur", "Cookies de session"],
      retention: "7 jours pour les journaux (Cockpit, offre gratuite)",
      legalBasis: "Intérêt légitime (art. 6.1.f RGPD)",
      isEUResident: true,
      transferMechanism: `Aucun transfert hors de l'UE : entité française, site exécuté en UE (${where})`,
      privacyUrl: "https://www.scaleway.com/en/privacy-policy/",
      dpaUrl: "https://www.scaleway.com/en/contracts/",
      i18n: {
        en: {
          purpose: `Hosting the site and running its code (${r ? `${whereEn} region` : whereEn})`,
          dataTypes: ["IP addresses", "Server logs", "Session cookies"],
          retention: "7 days for logs (Cockpit, free tier)",
          legalBasis: "Legitimate interest (Art. 6.1.f GDPR)",
          transferMechanism: `No transfer outside the EU: French entity, site run in the EU (${whereEn})`,
        },
      },
    },
  };
}
