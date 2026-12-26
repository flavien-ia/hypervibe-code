// index.mjs - The AI module for OpenRouter (scripts/ai/contract.mjs).
//
// Written on 22/11/2026 (lot A of the European agent, CONCEPTION-AGENT-EUROPEEN.md): nothing
// changes for anyone. The module wraps what the harness has done with OpenRouter since its first
// AI skill, unchanged:
//   - the catalogue, its tiers and its estimate are scripts/ai/openrouter.mjs, imported as it is;
//   - a project's key is made, listed and revoked by scripts/ai/ai-setup.mjs, LAUNCHED as it is,
//     in a process of its own: that script reads the management key in the vault, makes the key
//     with its cap, writes it into the project and its host itself, masks any key in what it
//     prints, and refuses in an organisation's collaborator harness the gestures of the
//     administrator (exit 7). The value never comes back here (rule 5).
// Both files stay where they are: the organisation's harnesses run them byte for byte, the
// administrator's own provisioning script imports the catalogue, and the guardrail and the
// recettes read them by their path. The module is the door; they remain the house.
//
// OpenRouter routes each request to one of the providers that serve the model: where the data is
// processed depends on that provider (rule 4, said as it is). Training is refused by a field of
// every request (provider.data_collection "deny", rule 3), and the real cost of each call comes
// back in its answer (rule 6).

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, ProviderError } from "../../../stack/contract.mjs";
import { REASONS, HOLDER_SITE, suggestedCap } from "../../contract.mjs";
import { candidats, catalogueModeles, GAMMES, PROFILS, tableauEstimation } from "../../openrouter.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SETUP_SCRIPT = join(HERE, "..", "..", "ai-setup.mjs");
const SETUP = "scripts/ai/providers/openrouter/SETUP.md";
const API = "https://openrouter.ai/api/v1";

/** The contract's tiers, in the words of openrouter.mjs. */
const TIER_OF = Object.freeze({ free: "gratuit", eco: "eco", quality: "qualite" });

export const meta = {
  capability: "ai",
  provider: "openrouter",
  displayName: "OpenRouter",
  /** The management key: it creates, lists and revokes the projects' keys, and runs no model. */
  secret: { item: "OPENROUTER", field: "management_key", env: [], label: "the OpenRouter management key" },
  /** The name every project made with this provider uses, kept (ENV of the contract, a). */
  keyEnv: "OPENROUTER_API_KEY",
  training: "every request carries provider.data_collection \"deny\": no provider that keeps the right to train on what passes is routed to",
  residency: "depends on the provider OpenRouter routes the request to (it can be restricted to named providers, at the price of availability)",
  costSource: "provider",
  currency: "USD",
  capped: "provider",
  capPage: "https://openrouter.ai/settings/keys",
  /** Its key is asked by the skill that first needs a model (_ensure-ai), never by /start-hypervibe-code. */
  atFirstUse: true,
  /** Its privacy entry is the registry catalogue's own (update-privacy-policy.mjs --add openrouter). */
  registry: "catalogue",
  tiers: { free: "free models exist; some of their providers train on what passes: prototyping and non-personal data only" },
  costs: {
    checked: "2026-11-07",
    source: "https://openrouter.ai/models",
    free: "No subscription: credits bought in advance, spent call by call at the price of the model routed (read in the live catalogue at each estimate). Free models exist, with a daily allowance of requests that a first purchase of credits raises",
    billedWhen: ["credits are bought, in advance, from the account"],
    prices: [],
    options: [],
  },
  unsupported: {
    usage: `${SETUP}#cap`,
    setCap: `${SETUP}#cap`,
    projectAccess: `${SETUP}#organisation`,
  },
  // Carried by the facade, from the project's manifest.
  notApplicable: ["inventory", "snapshot", "remove"],
};

let ctx = { options: {}, projectDir: process.cwd() };

/** @param {{options?: object, projectDir?: string}} c  Nothing to read here: ai-setup.mjs reads the
 *  management key itself, in its own process. */
export function configure({ options = {}, projectDir = process.cwd() } = {}) {
  ctx = { options: options ?? {}, projectDir };
}

/** ai-setup.mjs launched as it is, with this process's own Node options (a recette's boundaries
 *  follow it there), its JSON answer and its exit code. */
function setup(args, { cwd = ctx.projectDir } = {}) {
  const r = spawnSync(process.execPath, [...process.execArgv, SETUP_SCRIPT, ...args], { cwd, encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  let out = null;
  try {
    out = JSON.parse(String(r.stdout ?? ""));
  } catch {
    out = null;
  }
  return { code: r.status ?? EXIT.ERROR, out: out ?? {}, raw: String(r.stderr ?? "").slice(0, 300) };
}

/** A refusal of ai-setup.mjs, in the contract's words: its exit code kept, its reason translated. */
function refusal(r, verb) {
  const word = { "coffre-verrouille": REASONS.vaultLocked, "cle-absente": REASONS.keyAbsent, "coffre-illisible": REASONS.vaultUnreadable, "geste-administrateur": REASONS.adminGesture }[r.out.raison];
  const message = r.out.message ?? (r.raw || `OpenRouter's key script ended with code ${r.code} (${verb}).`);
  return new ProviderError(r.code === 3 ? EXIT.ERROR : r.code, message, {
    ...(word ? { reason: word } : r.code === 3 ? { reason: "unreachable" } : {}),
    ...(word === REASONS.keyAbsent ? { procedure: `${SETUP}#key` } : {}),
  });
}

// ── the catalogue ───────────────────────────────────────────────────────────
const perMillion = (perToken) => Math.round(perToken * 1_000_000 * 1e6) / 1e6;

function modelFrom(m) {
  return {
    id: m.id,
    name: m.nom,
    kind: "chat",
    context: m.contexte,
    tools: null,
    dims: null,
    prices: { input: perMillion(m.prixEntree), output: perMillion(m.prixSortie), currency: "USD", per: "1M tokens" },
    free: Boolean(m.gratuit),
    region: null,
    eu: false,
    retiresOn: null,
  };
}

export async function models({ kind = "chat", tier, limit = 8 } = {}) {
  // The catalogue's embedding models are not offered here: the harness computes no vectors through
  // this provider.
  if (kind !== "chat") return [];
  if (tier) {
    const gamme = TIER_OF[tier];
    if (!gamme || !GAMMES[gamme]) throw new ProviderError(EXIT.ERROR, `Unknown tier: ${tier} (free, eco, quality).`);
    return (await candidats(gamme, { limite: Number(limit) || 8 })).map(modelFrom);
  }
  return (await catalogueModeles()).map(modelFrom);
}

export async function estimate({ profile, perDay, tier } = {}) {
  const gamme = TIER_OF[tier];
  if (!gamme) throw new ProviderError(EXIT.ERROR, `Unknown tier: ${tier} (free, eco, quality).`);
  if (!PROFILS[profile]) throw new ProviderError(EXIT.ERROR, `Unknown profile: ${profile} (${Object.keys(PROFILS).join(", ")}).`);
  const t = await tableauEstimation({ gamme, profil: profile, appelsParJour: Number(perDay) });
  const lines = (t.lignes ?? []).map((l) => ({ id: l.id, name: l.nom, free: l.gratuit, perCall: l.parAppel, perMonth: l.parMois, perMonthNum: l.parMoisNum }));
  return {
    tier,
    tierLabel: t.gammeLibelle ?? GAMMES[gamme].libelle,
    usage: GAMMES[gamme].usage,
    profile,
    profileLabel: t.profilLibelle ?? PROFILS[profile].libelle,
    perDay: Number(perDay),
    currency: "USD",
    lines,
    ...(t.note ? { note: t.note } : {}),
    suggestedCap: suggestedCap(Math.max(0, ...lines.map((l) => l.perMonthNum))),
    checked: new Date().toISOString().slice(0, 10),
  };
}

export function endpoint({ only = [] } = {}) {
  const provider = { data_collection: "deny", ...(only.length ? { only } : {}) };
  return {
    baseUrl: API,
    compat: "openai",
    // provider: the no-training routing (rule 3); usage: the real cost in every answer (rule 6).
    extras: { provider, usage: { include: true } },
    keyEnv: meta.keyEnv,
    costSource: meta.costSource,
    currency: meta.currency,
    capPage: meta.capPage,
    // Read by OpenRouter's own statistics: which application consumes what.
    headers: { "X-Title": true },
  };
}

// ── keys ────────────────────────────────────────────────────────────────────
export async function createKey(_project, { cap, period = "monthly", holder = HOLDER_SITE, name, dir = ctx.projectDir } = {}) {
  if (!(Number(cap) > 0)) throw new ProviderError(EXIT.ERROR, "A strictly positive cap is required: a key without a limit is exactly what this capability exists to avoid.");
  if (!name) throw new ProviderError(EXIT.ERROR, "createKey needs the key's name.");
  const args = ["cle", "--nom", String(name), "--plafond", String(cap), "--projet", dir, ...(period === "daily" ? ["--reset-quotidien"] : []), ...(holder === HOLDER_SITE ? [] : ["--local"])];
  const r = setup(args, { cwd: dir });
  if (r.code !== 0) throw refusal(r, "createKey");
  if (r.out.ok !== true) {
    // The key exists at OpenRouter but could not be written: revoked rather than fetched by hand.
    throw new ProviderError(EXIT.ERROR, r.out.message ?? "The key was created but could not be written into the project.", { id: r.out.hash ?? null, written: false, procedure: `${SETUP}#revoke` });
  }
  return {
    id: r.out.hash ?? null,
    name: r.out.nom ?? name,
    capped: "provider",
    cap: r.out.plafondUsd ?? Number(cap),
    currency: "USD",
    period,
    holder,
    env: [meta.keyEnv],
    journal: r.out.journal ?? [],
  };
}

export async function listKeys() {
  const r = setup(["cles"]);
  if (r.code !== 0) throw refusal(r, "listKeys");
  return (r.out.cles ?? []).map((k) => ({ id: k.hash, name: k.nom, cap: k.plafond ?? null, remaining: k.restant ?? null, disabled: Boolean(k.desactivee), currency: "USD" }));
}

export async function revokeKey(id) {
  if (!id) throw new ProviderError(EXIT.ERROR, "revokeKey needs the key's identifier (its hash).");
  const r = setup(["revoquer", "--hash", String(id)]);
  if (r.code !== 0) throw refusal(r, "revokeKey");
  return { revoked: true, id };
}

// ── the common verbs ────────────────────────────────────────────────────────
export function requirements() {
  return { clis: [], secrets: [{ ...meta.secret, need: "create, list and revoke the projects' keys, each with its own spending cap (a management key: it runs no model)", procedure: `${SETUP}#key` }] };
}

export async function status() {
  const r = setup(["cles"]);
  const base = { provider: meta.provider, displayName: meta.displayName, atFirstUse: true };
  if (r.code === 0) return { ...base, signedIn: true, keys: (r.out.cles ?? []).length };
  const e = refusal(r, "status");
  if (e.reason === REASONS.vaultLocked) return { ...base, signedIn: false, reason: "vault-closed", detail: e.message };
  if (e.reason === REASONS.keyAbsent) return { ...base, signedIn: false, reason: "no-key", detail: e.message, procedure: `${SETUP}#key` };
  if (e.reason === REASONS.adminGesture) return { ...base, signedIn: false, reason: "unmanaged", detail: e.message };
  return { ...base, signedIn: false, reason: "unreachable", detail: e.message };
}

export async function quotas() {
  const keys = await listKeys();
  return { provider: meta.provider, currency: "USD", keys: keys.map((k) => ({ name: k.name, cap: k.cap, remaining: k.remaining, disabled: k.disabled })) };
}

export function rules() {
  return [
    "AI: every model call goes through `src/server/ai.ts` (OpenRouter). Adding an intelligent feature means adding an entry to `MODELES`, never opening another route to the provider: that file is what guarantees the token cap, the cost log and the no-training routing. The key is capped on OpenRouter's side; raise the cap at openrouter.ai/settings/keys.",
  ];
}

export function subprocessor() {
  return { key: "openrouter", catalogue: true };
}
