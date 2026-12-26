// index.mjs - The AI module for Scaleway Generative APIs (scripts/ai/contract.mjs).
//
// Written on 22/11/2026 (lot B of the European agent, CONCEPTION-AGENT-EUROPEEN.md), from Scaleway's
// official sources read the same day (its site refuses automated reads): its documentation's own
// repository (scaleway/docs-content, pages generative-apis/*, iam/.../permission-sets),
// its command line's code (scaleway-cli, internal/namespaces/inference/v1, which lists the serverless
// models and their prices exactly as this module does), its SDKs, and its public price catalogue.
// Written against an in-memory copy of those APIs; not tried on a real account yet (to be done on
// the bench of lot B).
//
// What is particular here:
//   - the calls go to https://api.scaleway.ai/<project id>/v1, the OpenAI format: the use and the
//     free allowance are counted by Project, the harness's `hypervibe-<project>` (the site's, the
//     storage's and the database's own);
//   - a project's key is borne by an IAM application of its own, `hypervibe-<project>-ia` (an
//     agent's: `hypervibe-<project>-<agent>-ia`), whose ONE policy allows GenerativeApisModelAccess
//     on that Project alone: the key calls the models, and nothing else of the account;
//   - the cap: Scaleway keeps per-key budgets ("User budgets", by day or month), set in its console
//     only (generative-apis/reference-content/rate-limits.mdx, validated 23/10/2026; its changelog of
//     19/10/2026 says "console and APIs", but no API reference, SDK nor command line of Scaleway
//     carries them on 22/11/2026). The organisation-wide budget of its billing API alerts, it does
//     not stop a key. So the cap is set BY HAND (capped "by-hand"), with the procedure, before any
//     code of the project calls the key (rule 2);
//   - Scaleway reports the tokens of a call, never its price: the project's code computes the cost
//     from the catalogue's prices, read when the key was made and dated (rule 6);
//   - every Serverless model runs in Paris; requests are never used to train models, and their
//     content is kept only after an error 500 or an abuse, two weeks at most (rules 3 and 4).

import { EXIT, ProviderError, unsupported } from "../../../stack/contract.mjs";
import { HOLDER_SITE, PROFILES, estimateOf, money, suggestedCap } from "../../contract.mjs";
import { scalewayAccount } from "../../../storage/providers/s3/scaleway-account.mjs";
import { keyReadiness } from "../../../storage/providers/s3/scaleway-rights.mjs";
import { pushToSite, writeLocal } from "../../write-key.mjs";

const PROVIDER = "scaleway";
const SETUP = "scripts/ai/providers/scaleway/SETUP.md";
const ACCOUNT_API = "https://api.scaleway.com";
const AI_API = "https://api.scaleway.ai";
const CATALOGUE = "/product-catalog/v2alpha1/public-catalog/products";
const PROJECT_NAME = /^[a-z0-9][a-z0-9-]{1,39}$/;
const HOLDER_NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;
const KEY_ENV = "AI_API_KEY";
/** The permission set a project's key is given, on its Project alone. */
const MODEL_ACCESS = "GenerativeApisModelAccess";

/** What the ACCOUNT's key needs for the AI (SETUP.md#rights): listing the models, and making the
 *  projects' bearers and their policies. Said by requirements() for the one key the stack composes,
 *  checked by status() with a read (decision of 19/11/2026). */
export const KEY_RIGHTS = Object.freeze([
  { set: MODEL_ACCESS },
  { set: "ProjectManager" },
  { set: "IAMManager" },
]);

/** The tiers, in euros per MILLION tokens, and the families offered first in each (prefixes, as the
 *  default module's: a family's current member, whatever its version). Read on the catalogue of
 *  22/11/2026; the models themselves are read at each call. */
const TIERS = Object.freeze({
  eco: { label: "Éco", maxInput: 0.5, maxOutput: 2, families: ["mistral-small", "gpt-oss", "qwen3.6", "gemma"], usage: "Classification, extraction, résumé, gros volumes : la qualité suffit largement et le coût reste marginal." },
  quality: { label: "Qualité", minInput: 0.5, maxInput: 3, maxOutput: 10, families: ["mistral-medium", "qwen3-235b", "llama-3.3-70b"], usage: "Conversation exposée aux clients, rédaction qui porte la marque, raisonnement sur des cas complexes." },
});

const EU_REGIONS = new Set(["fr-par", "nl-ams", "pl-waw"]);

export const meta = {
  capability: "ai",
  provider: PROVIDER,
  displayName: "Scaleway Generative APIs",
  /** The account's API key, the same vault item as the site's and the storage's. */
  secret: {
    item: "SCALEWAY",
    fields: { accessKeyId: "access_key_id", secretKey: "secret_access_key" },
    env: { accessKeyId: ["SCW_ACCESS_KEY"], secretKey: ["SCW_SECRET_KEY"] },
    label: "the Scaleway API key (its access key and secret key)",
  },
  keyEnv: KEY_ENV,
  training: "Scaleway's data policy for Generative APIs: the requests are never used to train models, and their content is stored only after an error 500 or an abuse, two weeks at most",
  residency: "Paris, France: every Serverless model of Generative APIs runs in Scaleway's Paris data centre",
  costSource: "catalogue",
  currency: "EUR",
  capped: "by-hand",
  capPage: "https://console.scaleway.com/generative-api/rate-limits",
  /** Its rights live on the account's key /start-hypervibe-code makes: checked there, never asked at first use. */
  atFirstUse: false,
  registry: "module",
  /** Decision of the author, 22/11/2026: the economy tier's model, the quality tier's, and the vectors'
   *  (qwen3-embedding-8b takes 32 to 4 096 dimensions; 1 024 keeps the agents' schema and an index
   *  of pgvector possible). To check on the bench: the parameter's name, `dimensions` (OpenAI's). */
  defaults: {
    agent: "eco",
    eco: "mistral-small-3.2-24b-instruct-2506",
    quality: "mistral-medium-3.5-128b",
    embedding: { model: "qwen3-embedding-8b", dims: 1024, param: "dimensions" },
  },
  tiers: { free: "no free model: the account's first million tokens are offered, shared by its projects" },
  costs: {
    checked: "2026-11-22",
    source: "https://api.scaleway.com/product-catalog/v2alpha1/public-catalog/products",
    free: "Pay as you go, no subscription: 1 000 000 tokens offered per account (shared by its projects pro rata), then billed by slices of 1 000 tokens at the model's price, read in the public catalogue at every estimate. The account needs a payment method",
    billedWhen: ["the tokens a project's calls use beyond the account's free million"],
    prices: [
      { item: "mistral-small-3.2, input", amount: 0.15, currency: "EUR", per: "1M tokens", vatExcluded: true },
      { item: "mistral-small-3.2, output", amount: 0.35, currency: "EUR", per: "1M tokens", vatExcluded: true },
      { item: "mistral-medium-3.5, input", amount: 1.5, currency: "EUR", per: "1M tokens", vatExcluded: true },
      { item: "mistral-medium-3.5, output", amount: 7.5, currency: "EUR", per: "1M tokens", vatExcluded: true },
      { item: "qwen3-embedding-8b (vectors)", amount: 0.1, currency: "EUR", per: "1M tokens", vatExcluded: true },
    ],
    options: [],
  },
  unsupported: {
    usage: `${SETUP}#usage`,
    setCap: `${SETUP}#cap`,
    projectAccess: `${SETUP}#organisation`,
  },
  notApplicable: ["inventory", "snapshot", "remove"],
};

// ── configuration (set by the facade, in-process only) ─────────────────────
let ctx = null;

/** @param {{credential: Function, options?: {apiBase?: string, aiBase?: string, catalogueBase?: string,
 *           retryDelays?: number[]}, projectDir?: string, fetchImpl?: typeof fetch}} c
 *  apiBase, aiBase, catalogueBase, retryDelays: recettes only. */
export function configure({ credential, options = {}, projectDir = process.cwd(), fetchImpl } = {}) {
  ctx = { credential, options: options ?? {}, projectDir, fetchImpl: fetchImpl ?? fetch, account: null, identity: undefined, catalogue: null };
}

function need() {
  if (!ctx) throw new ProviderError(EXIT.NOT_CONFIGURED, "The Scaleway AI module was used before the facade configured it.");
  return ctx;
}

/** The pair the vault keeps, read when a verb first needs it. */
function key() {
  const c = need();
  const v = typeof c.credential === "function" ? c.credential() : c.credential;
  if (!v || typeof v !== "object" || !v.accessKeyId || !v.secretKey) {
    throw new ProviderError(EXIT.NOT_CONFIGURED, `${meta.secret.label} is not readable here: nothing was done.`, { procedure: `${SETUP}#key` });
  }
  return v;
}

function account() {
  const c = need();
  const k = key();
  c.account ??= scalewayAccount({ accessKeyId: k.accessKeyId, secretAccessKey: k.secretKey, fetchImpl: c.fetchImpl, apiBase: c.options.apiBase ?? ACCOUNT_API, ...(c.options.retryDelays ? { retryDelays: c.options.retryDelays } : {}) });
  return c.account;
}

async function who() {
  const c = need();
  c.identity ??= await account().identity();
  return c.identity;
}

function checkProject(project) {
  if (!PROJECT_NAME.test(String(project ?? ""))) throw new ProviderError(EXIT.ERROR, `Invalid project name: "${project}" (2 to 40 lowercase letters, digits and dashes).`);
  return String(project);
}
const scopeName = (project) => `hypervibe-${checkProject(project)}`;
/** The bearer of a key: the site's, or one process's. */
function bearerName(project, holder) {
  if (holder === HOLDER_SITE || !holder) return `hypervibe-${checkProject(project)}-ia`;
  if (!HOLDER_NAME.test(String(holder))) throw new ProviderError(EXIT.ERROR, `Invalid holder: "${holder}" (the site, or a process's name).`);
  return `hypervibe-${checkProject(project)}-${holder}-ia`;
}
/** A bearer this module made (its name says so): only those are ever removed with their last key. */
const ours = (name) => /^hypervibe-[a-z0-9][a-z0-9-]*-ia$/.test(String(name ?? ""));

/** A refusal for lack of rights, turned into what it is. */
function byHandIf(e, verb) {
  if (!e?.permission) return e;
  const err = unsupported(PROVIDER, verb, `${SETUP}#rights`);
  err.message = `${e.message} The procedure says which rights the key needs.`;
  err.reason = "rights";
  return err;
}

// ── the catalogue ───────────────────────────────────────────────────────────
/** A Money of Scaleway's APIs ({currency_code, units, nanos}) as a number. */
const amountOf = (m) => Number(m?.units ?? 0) + Number(m?.nanos ?? 0) / 1e9;

/** The catalogue's Generative APIs products, every page: one entry per model, its input and output
 *  prices per MILLION tokens (the catalogue gives them per thousand, as the official command line
 *  reads them), its tasks, its end of life. Read once per process, with no key. */
async function catalogue() {
  const c = need();
  if (c.catalogue) return c.catalogue;
  const base = c.options.catalogueBase ?? ACCOUNT_API;
  const byModel = new Map();
  for (let page = 1; page < 50; page += 1) {
    let res;
    try {
      res = await c.fetchImpl(`${base}${CATALOGUE}?product_types=generative_apis&page_size=100&page=${page}`, { signal: AbortSignal.timeout(30000) });
    } catch (e) {
      throw new ProviderError(EXIT.ERROR, `Scaleway's price catalogue could not be reached (${e?.cause?.code ?? e?.message ?? "network"}): without it, no estimate is reliable. Try again later.`, { reason: "unreachable" });
    }
    if (!res.ok) throw new ProviderError(EXIT.ERROR, `Scaleway's price catalogue answered HTTP ${res.status}: without it, no estimate is reliable. Try again later.`, { reason: "unreachable" });
    const body = await res.json();
    const products = body?.products ?? [];
    for (const p of products) {
      const g = p?.properties?.generative_apis;
      if (!g || !p.product || !p.price?.retail_price) continue;
      // Real time only: the asynchronous batches are half price, and not what the brick calls.
      if (g.consumption_mode && g.consumption_mode !== "realtime") continue;
      const m = byModel.get(p.product) ?? { id: p.product, input: null, output: null, currency: null, tasks: new Set(), region: null, retiresOn: null, status: p.status ?? null };
      // Rounded to the billionth: a float's tail must not change a price shown or written in a brick.
      const perMillion = Math.round(amountOf(p.price.retail_price) * 1000 * 1e9) / 1e9;
      if (g.token_type === "input_token") m.input = perMillion;
      else if (g.token_type === "output_token") m.output = perMillion;
      m.currency ??= p.price.retail_price.currency_code ?? null;
      for (const t of g.tasks ?? []) m.tasks.add(String(t));
      m.region ??= p.locality?.region ?? null;
      m.retiresOn ??= p.end_of_life_at ?? null;
      byModel.set(p.product, m);
    }
    if (products.length < 100 || page * 100 >= Number(body?.total_count ?? Infinity)) break;
  }
  c.catalogue = [...byModel.values()];
  return c.catalogue;
}

/** The models the account's key may call, read at the provider (GET /v1/models). */
async function served() {
  const c = need();
  const k = key();
  const res = await c.fetchImpl(`${c.options.aiBase ?? AI_API}/v1/models`, { headers: { Authorization: `Bearer ${k.secretKey}` }, signal: AbortSignal.timeout(30000) });
  if (res.status === 401 || res.status === 403) {
    const err = new ProviderError(EXIT.ERROR, `Scaleway refused to list the models with the account's key (HTTP ${res.status}): it lacks ${MODEL_ACCESS}.`, { reason: "rights", procedure: `${SETUP}#rights` });
    throw err;
  }
  if (!res.ok) throw new ProviderError(EXIT.ERROR, `Scaleway's models list answered HTTP ${res.status}.`, { reason: "unreachable" });
  const body = await res.json();
  return new Set((body?.data ?? []).map((m) => String(m.id)));
}

const kindOf = (m) => (m.tasks.has("embeddings") ? "embedding" : m.tasks.has("chat") || m.tasks.size === 0 ? "chat" : null);

function modelFrom(m) {
  return {
    id: m.id,
    name: m.id,
    kind: kindOf(m),
    context: null,
    tools: null,
    dims: m.id === meta.defaults.embedding.model ? { min: 32, max: 4096 } : null,
    prices: { input: m.input ?? 0, output: m.output ?? 0, currency: m.currency ?? "EUR", per: "1M tokens" },
    free: false,
    region: m.region ?? "fr-par",
    eu: EU_REGIONS.has(m.region ?? "fr-par"),
    retiresOn: m.retiresOn,
  };
}

function inTier(m, tier) {
  const t = TIERS[tier];
  const i = m.prices.input;
  const o = m.prices.output;
  return i > (t.minInput ?? -1) && i <= t.maxInput && o <= t.maxOutput;
}

export async function models({ kind = "chat", tier, limit = 8 } = {}) {
  // A chat model has both prices; a model of vectors only its input's.
  const all = (await catalogue()).filter((m) => (m.input !== null && m.output !== null) || (kindOf(m) === "embedding" && m.input !== null));
  // The list the key may call, when the key is here; the catalogue alone otherwise (an estimate is
  // worth making before the key exists).
  let callable = null;
  try {
    callable = await served();
  } catch (e) {
    if (e?.reason === "rights") throw e;
    callable = null;
  }
  const list = all.filter((m) => kindOf(m) === kind && (!callable || callable.has(m.id))).map(modelFrom);
  if (!tier) return list;
  if (tier === "free") return [];
  const t = TIERS[tier];
  if (!t) throw new ProviderError(EXIT.ERROR, `Unknown tier: ${tier} (eco, quality).`);
  const eligible = list.filter((m) => inTier(m, tier) && !(m.retiresOn && Date.parse(m.retiresOn) < Date.now()));
  const out = [];
  const take = (m) => {
    if (m && !out.some((x) => x.id === m.id) && out.length < (Number(limit) || 8)) out.push(m);
  };
  const cost = (m) => m.prices.input + m.prices.output;
  take(eligible.find((m) => m.id === meta.defaults[tier]));
  for (const family of t.families) take(eligible.filter((m) => m.id.startsWith(family)).sort((a, b) => cost(a) - cost(b))[0]);
  for (const m of [...eligible].sort((a, b) => cost(a) - cost(b))) take(m);
  return out;
}

export async function estimate({ profile, perDay, tier } = {}) {
  const p = PROFILES[profile];
  if (!p) throw new ProviderError(EXIT.ERROR, `Unknown profile: ${profile} (${Object.keys(PROFILES).join(", ")}).`);
  if (tier === "free") return { tier, tierLabel: "Gratuit", profile, profileLabel: p.libelle, perDay: Number(perDay), currency: "EUR", lines: [], note: meta.tiers.free, suggestedCap: 5, checked: new Date().toISOString().slice(0, 10) };
  const t = TIERS[tier];
  if (!t) throw new ProviderError(EXIT.ERROR, `Unknown tier: ${tier} (eco, quality).`);
  const picked = await models({ kind: "chat", tier, limit: 3 });
  const lines = picked.map((m) => {
    const e = estimateOf(m.prices, p, Number(perDay));
    return { id: m.id, name: m.name, free: false, perCall: money(e.perCall, "EUR"), perMonth: money(e.perMonth, "EUR"), perMonthNum: e.perMonth };
  });
  return {
    tier,
    tierLabel: t.label,
    usage: t.usage,
    profile,
    profileLabel: p.libelle,
    perDay: Number(perDay),
    currency: "EUR",
    lines,
    ...(lines.length ? {} : { note: `Aucun modèle ne correspond à la gamme « ${t.label} » dans le catalogue du jour.` }),
    suggestedCap: suggestedCap(Math.max(0, ...lines.map((l) => l.perMonthNum))),
    checked: new Date().toISOString().slice(0, 10),
  };
}

/** The project's Scaleway Project, found (or made, `create`). */
async function scopeOf(project, { create = false } = {}) {
  const w = await who();
  const name = scopeName(project);
  let p = await account().findProject(w.organizationId, name);
  if (!p && create) p = await account().createProject(w.organizationId, name, `Hypervibe project ${project}`);
  if (!p) throw new ProviderError(EXIT.NOT_FOUND, `The project's Scaleway Project (${name}) does not exist yet: its site is made first, or its key, which makes it.`);
  return { organizationId: w.organizationId, project: p };
}

export async function endpoint({ project } = {}) {
  const { project: p } = await scopeOf(project);
  return {
    baseUrl: `${need().options.aiBase ?? AI_API}/${p.id}/v1`,
    compat: "openai",
    extras: {},
    keyEnv: KEY_ENV,
    costSource: meta.costSource,
    currency: meta.currency,
    capPage: meta.capPage,
    headers: {},
  };
}

// ── keys ────────────────────────────────────────────────────────────────────
/** The steps that cap a key by hand, for the models the project uses (SETUP.md#cap). */
export function capSteps({ cap, period = "monthly", models: used = [] } = {}) {
  return [
    `Open ${meta.capPage} (AI > Generative APIs, tab "Rate limit"), in the project's Scaleway Project.`,
    `For each model the project calls (${used.length ? used.join(", ") : "every model of its brick"}), click "Edit limits", then "User ${period === "daily" ? "daily" : "monthly"} budget".`,
    `Set ${cap} EUR (or the matching number of tokens), and confirm with "Edit usage limit".`,
  ];
}

export async function createKey(project, { cap, period = "monthly", holder = HOLDER_SITE, name, dir = need().projectDir, models: used = [] } = {}) {
  if (!(Number(cap) > 0)) throw new ProviderError(EXIT.ERROR, "A strictly positive cap is required: a key without a limit is exactly what this capability exists to avoid.");
  const bearer = bearerName(project, holder);
  const acc = account();
  let made = null;
  try {
    const { organizationId, project: scope } = await scopeOf(project, { create: true });
    const app = (await acc.findApplication(organizationId, bearer)) ?? (await acc.createApplication(organizationId, bearer, `The AI key of ${holder === HOLDER_SITE ? "the site" : holder} of the Hypervibe project ${project}`));
    const rules = [{ permission_set_names: [MODEL_ACCESS], project_ids: [scope.id] }];
    const policy = await acc.findPolicy(organizationId, bearer);
    if (!policy) await acc.createPolicy({ organizationId, name: bearer, description: `Generative APIs models, on ${scopeName(project)} only`, applicationId: app.id, rules });
    else {
      if (policy.application_id !== app.id) await acc.attachPolicy(policy.id, app.id);
      await acc.setRules(policy.id, rules);
    }
    const expiresAt = await acc.keyExpiry(organizationId);
    made = await acc.createKey({ applicationId: app.id, description: `${name ?? bearer} (Hypervibe)`, expiresAt, defaultProjectId: scope.id });
    // Written here, in this process (rule 5): the site's into its .env and its host, a process's into
    // its own folder only.
    const w = holder === HOLDER_SITE ? pushToSite(dir, KEY_ENV, made.secretKey) : writeLocal(dir, KEY_ENV, made.secretKey);
    if (!w.ok) {
      await acc.deleteKey(made.accessKey).catch(() => {});
      throw new ProviderError(EXIT.ERROR, "The key was made but could not be written into the project: it was deleted at once, nothing is left at Scaleway. Run the step again.", { written: false });
    }
    return {
      id: made.accessKey,
      name: bearer,
      capped: "by-hand",
      cap: Number(cap),
      currency: "EUR",
      period,
      holder,
      procedure: `${SETUP}#cap`,
      capSteps: capSteps({ cap, period, models: used }),
      env: [KEY_ENV],
      journal: w.journal,
      expiresAt: made.expiresAt ?? expiresAt ?? null,
      scope: scope.id,
    };
  } catch (e) {
    throw byHandIf(e, "createKey");
  }
}

export async function listKeys(project) {
  const acc = account();
  const w = await who();
  const prefix = project ? `${scopeName(project)}-` : "hypervibe-";
  const apps = (await acc.listApplications(w.organizationId)).filter((a) => ours(a.name) && String(a.name).startsWith(prefix));
  const out = [];
  for (const a of apps) {
    for (const k of await acc.keysOf(w.organizationId, a.id)) out.push({ id: k.accessKey, name: a.name, cap: null, remaining: null, disabled: false, currency: "EUR", expiresAt: k.expiresAt });
  }
  return out;
}

export async function revokeKey(id) {
  if (!/^SCW[A-Z0-9]{17}$/.test(String(id ?? ""))) throw new ProviderError(EXIT.ERROR, `"${id}" is not a Scaleway access key.`);
  const acc = account();
  const w = await who();
  const all = await acc.listKeys(w.organizationId);
  const found = all.find((k) => k.access_key === id);
  // Absent only after a lookup that succeeded (rule 5 of the storage's contract, the harness's rule).
  if (!found) throw new ProviderError(EXIT.NOT_FOUND, `No key ${id} in this organisation: it was revoked already, or belongs to another account.`);
  await acc.deleteKey(id);
  const removed = [];
  const appId = found.application_id ?? null;
  if (appId && !all.some((k) => k.access_key !== id && k.application_id === appId)) {
    const app = (await acc.listApplications(w.organizationId)).find((a) => a.id === appId);
    if (app && ours(app.name)) {
      const policy = await acc.findPolicy(w.organizationId, app.name);
      if (policy) {
        await acc.deletePolicy(policy.id);
        removed.push(`policy ${app.name}`);
      }
      await acc.deleteApplication(app.id);
      removed.push(`application ${app.name}`);
    }
  }
  return { revoked: true, id, removed };
}

// ── the common verbs ───────────────────────────────────────────────────────
export function requirements() {
  return { clis: [], secrets: [{ ...meta.secret, rights: KEY_RIGHTS.map((r) => r.set), procedure: `${SETUP}#rights` }] };
}

export async function status() {
  try {
    key();
  } catch (e) {
    if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED) return { connected: false, reason: "vault-closed", detail: e.message };
    return { connected: false, reason: "no-key", detail: e?.message ?? String(e), procedure: `${SETUP}#key` };
  }
  try {
    const w = await who();
    const rights = await keyReadiness(account(), KEY_RIGHTS, `${SETUP}#rights`);
    return { connected: true, signedIn: true, space: { id: w.organizationId }, atFirstUse: false, ...rights };
  } catch (e) {
    const refused = e?.status === 401 || e?.permission;
    return { connected: true, reason: refused ? "refused" : "unreachable", detail: e?.message ?? String(e), ...(refused ? { procedure: `${SETUP}#key` } : {}) };
  }
}

export async function quotas() {
  return {
    provider: PROVIDER,
    plan: "pay as you go",
    currency: "EUR",
    free: "1 000 000 tokens offered per account, shared by its projects",
    rate: "per organisation and per model: 200 000 tokens and 300 requests a minute with a payment method, more once the identity is verified",
    spent: null,
    note: "What a project has spent is read in the console (Billing), Scaleway's API giving no figure per key; every call is also logged with its cost in the project's own table.",
    checked: meta.costs.checked,
  };
}

export function rules() {
  return [
    "AI: every model call goes through `src/server/ai.ts` (Scaleway Generative APIs, in Paris). Adding an intelligent feature means adding an entry to `MODELES`, never opening another route to the provider: that file is what guarantees the token cap and the cost log. Scaleway reports tokens, not prices: the file computes each call's cost from the catalogue prices it was written with (dated); update them when the catalogue changes. The key's budget is set by hand in Scaleway's console (AI > Generative APIs > Rate limit > User monthly budget).",
  ];
}

export async function subprocessor() {
  return {
    key: "scaleway-generative-apis",
    entry: {
      key: "scaleway-generative-apis",
      name: "Scaleway SAS",
      address: "8 rue de la Ville l'Évêque, 75008 Paris, France",
      country: "FR",
      purpose: "Modèles de langage (assistant, traitement et rédaction de contenus), centre de données de Paris",
      dataTypes: ["Contenus soumis au modèle (questions, textes à traiter)", "Réponses générées"],
      retention: "Aucune conservation des requêtes, sauf en cas d'erreur ou d'abus (deux semaines au plus) ; jamais utilisées pour entraîner un modèle",
      legalBasis: "Exécution du contrat (art. 6.1.b RGPD)",
      isEUResident: true,
      transferMechanism: null,
      privacyUrl: "https://www.scaleway.com/en/privacy-policy/",
      i18n: {
        en: {
          purpose: "Language models (assistant, processing and drafting of content), Paris data centre",
          dataTypes: ["Content submitted to the model (questions, texts to process)", "Generated answers"],
          retention: "Requests are not kept, except after an error or an abuse (two weeks at most); never used to train a model",
          legalBasis: "Performance of the contract (GDPR art. 6.1.b)",
        },
      },
    },
    // What betrays it in a project, for the privacy audit.
    signs: { env: [KEY_ENV], hosts: ["api.scaleway.ai"] },
  };
}
