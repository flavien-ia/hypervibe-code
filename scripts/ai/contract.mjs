// contract.mjs - The AI capability: what a provider of language models must do for a project.
//
// Written on 22/11/2026 from CONCEPTION-AGENT-EUROPEEN.md of the working copy (section 1), which
// The author validated the same day ("le contrat de la capacité `ai` tel que proposé"). Drawn from two
// providers at once: the one every project used until then, whose module wraps the harness's own
// catalogue and key scripts unchanged (the two scripts beside this file, which the
// organisation's harnesses run as they are), and a European one, read in its official
// documentation and SDKs the same day. Not frozen yet: it freezes once both have passed on a real
// account, as the storage's did.
//
// Two planes, as the storage's contract splits them:
//   - the CALLS plane is the OpenAI format (chat completions with tools, embeddings, the list of
//     models), which every provider here serves. A project's code has ONE client, fed with an
//     address, a key, and the few fields a provider adds to each request (`extras`): the brick of
//     the site (templates/ai/ai.ts);
//   - the MANAGEMENT plane (the catalogue and its prices, the estimate, a project's key and its
//     cap, its revocation) is where providers differ. That is what a module implements.
//
// Six rules every module keeps, because they are what the harness promises:
//   1. No code before a validated budget, worked out from the provider's live catalogue (prices
//      read at the time, never copied), in the provider's currency.
//   2. No key without a cap held OUTSIDE the project's code: by the provider itself
//      (capped "provider"), or set by the person, with the module's procedure, before any code of
//      the project calls the key (capped "by-hand"). A module that cannot do either says so
//      (capped "none"), and the skill says it.
//   3. No training on the data that passes: the module says how it guarantees it (meta.training),
//      a field of each request or the provider's own data policy.
//   4. Where the data goes is said and kept (meta.residency): one place, or "depends on the model
//      routed", said as it is.
//   5. A secret never crosses the conversation: a project's key is written by the module into the
//      project's environment (and its host), in the same process, never printed, never on a
//      command line.
//   6. The cost of every call is logged: reported by the provider in its answer
//      (meta.costSource "provider"), or computed by the project's code from the prices read in
//      the catalogue when the key was made, and dated ("catalogue").
//
// Errors are thrown as ProviderError (scripts/stack/contract.mjs): 2 and 3 the vault, 4 absent,
// 6 unsupported (with its procedure), 7 a gesture this harness does not make (an organisation's
// administrator holds the key), 1 anything else. A module's error may carry `reason`, the word the
// skills branch on (REASONS).

/** The words a refusal carries (`reason`), the same for every module: the skills branch on them. */
export const REASONS = Object.freeze({
  vaultLocked: "vault-locked",
  keyAbsent: "key-absent",
  vaultUnreadable: "vault-unreadable",
  adminGesture: "admin-gesture",
  rights: "rights",
});

/** Who holds a project's key: the site, or one process beside it (its name). The site's key goes to its environment AND its host; a process's
 *  key to its own folder only, never pushed (the repository's manifest names the SITE's host). */
export const HOLDER_SITE = "site";

/** The kinds of model the harness asks for. */
export const KINDS = Object.freeze(["chat", "embedding"]);

/** The tiers a skill offers, from the cheapest. A module that has no free model answers an empty
 *  list for `free` (and says why in meta.tiers). */
export const TIERS = Object.freeze(["free", "eco", "quality"]);

/** The variables of a project created from this contract on. A module may keep the name its
 *  projects were made with (meta.keyEnv): a project made before the contract keeps its own, and is
 *  never renamed in place (its code and its host would have to move together). */
export const ENV = Object.freeze({ apiKey: "AI_API_KEY" });

/** The margin every estimate carries: real use always exceeds the profile. */
export const MARGIN = 1.3;

/** The usage profiles, so that an estimate speaks of concrete cases: ONE typical call each. */
export const PROFILES = Object.freeze({
  chat: Object.freeze({ libelle: "Une conversation (environ 6 échanges)", tokensEntree: 6000, tokensSortie: 1800 }),
  traitement: Object.freeze({ libelle: "Un document analysé ou classé", tokensEntree: 3000, tokensSortie: 400 }),
  generation: Object.freeze({ libelle: "Un texte rédigé (article, description)", tokensEntree: 1500, tokensSortie: 2500 }),
  qr: Object.freeze({ libelle: "Une question sur vos contenus", tokensEntree: 5000, tokensSortie: 600 }),
});

/** The token ceiling of a usage, by profile: sized on the profile rather than left wide. */
export const MAX_TOKENS = Object.freeze({ chat: 1200, traitement: 600, generation: 2000, qr: 400 });

/**
 * The cost of one profile on one model, in the currency of its prices.
 * @param {{input: number, output: number}} prices  per MILLION tokens
 * @param {{tokensEntree: number, tokensSortie: number}} profile
 * @param {number} perDay
 */
export function estimateOf(prices, profile, perDay, margin = MARGIN) {
  const perCall = ((profile.tokensEntree * prices.input + profile.tokensSortie * prices.output) / 1_000_000) * margin;
  return { perCall, perDay: perCall * perDay, perMonth: perCall * perDay * 30 };
}

/** The cap suggested for a monthly estimate: room for a normal month, a wall for an abnormal one. */
export const suggestedCap = (worstMonthly) => Math.max(5, Math.ceil((Math.max(0, worstMonthly) * 2) / 5) * 5);

/** An amount as the skills show it, in its currency. */
export function money(n, currency) {
  const sign = currency === "EUR" ? "€" : currency === "USD" ? "$" : currency;
  const v = n >= 1 ? n.toFixed(2) : n >= 0.01 ? n.toFixed(3) : n.toFixed(5);
  return `${currency === "EUR" ? v.replace(".", ",") : v} ${sign}`;
}

/**
 * The cost of one call from the prices read in the catalogue (rule 6, costSource "catalogue"), the
 * same arithmetic as the projects' code (templates/ai/ai.ts).
 * @param {{input: number, output: number}} prices  per MILLION tokens
 */
export const costOfCall = (prices, tokensIn, tokensOut) => (tokensIn * prices.input + tokensOut * prices.output) / 1_000_000;

/** The management plane. Every module implements the required verbs; an optional one its provider
 *  cannot do is declared in meta.unsupported with its procedure. */
export const MANAGEMENT = Object.freeze({
  capability: "ai",
  required: [
    // models({kind?, tier?, limit?}): Model[]
    //   {id, name, kind, context, tools: boolean|null, dims: {min, max}|null, prices: {input,
    //   output, currency, per: "1M tokens"}, free, region, eu, retiresOn}. Read at the provider (its
    //   models) and in its catalogue (its prices) at call time, never copied. `tier` filters and
    //   orders by the module's own preferences for that tier.
    "models",

    // estimate({profile, perDay, tier, models?}): {tier, tierLabel, profile, profileLabel, perDay,
    //   currency, lines: [{id, name, free, perCall, perMonth, perMonthNum}], suggestedCap, checked}
    //   The table the person validates (rule 1), in the provider's currency.
    "estimate",

    // endpoint(project): {baseUrl, compat: "openai", extras: object, keyEnv, costSource, currency,
    //   capPage, request?: {maxTokens?, temperature?}}. Not secret: written into the project's brick
    //   when it is installed. `request`, only for a provider that departs from the format's first
    //   version: the field that bounds the tokens of an answer ("max_tokens" when nothing is said,
    //   or "max_completion_tokens"), and `temperature: false` when its models refuse one.
    "endpoint",

    // createKey(project, {cap, period: "monthly"|"daily", holder, name, dir}): {id, name, capped:
    //   "provider"|"by-hand"|"none", cap, currency, period, procedure?, env: string[], journal:
    //   string[], expiresAt?}. Writes the key itself (rule 5): into `dir`'s .env and the site's host
    //   for the site, into `dir`'s .env alone for a process. Never returns it.
    "createKey",

    // listKeys(project?): [{id, name, cap, remaining, disabled, holder}] identifiers only
    "listKeys",

    // revokeKey(id): {revoked: true}  the key stops at once; what only bore it goes with it
    "revokeKey",
  ],
  optional: [
    // usage(project, {since}): {spent, currency, since}  what the project's keys cost this month
    "usage",
    // setCap(id, cap): {cap}  raises or lowers a cap the provider holds (never without being asked)
    "setCap",
    // projectAccess(project): an organisation's side, as the storage's contract describes it
    "projectAccess",
  ],
});

// The common verbs of scripts/stack/contract.mjs, as this capability answers them:
//   requirements  the management credential the module needs ({clis, secrets}), with its rights
//                 when it is an account's key shared with other modules (account-keys.mjs composes it)
//   status        signed in or not, and, for an account's key, what it may do (missing, untried)
//   quotas        what the account allows and has spent, where the provider says it
//   rules         lines for the CLAUDE.md of a project that calls a model
//   subprocessor  the privacy registry entry, when the module words it (meta.registry "module");
//                 a provider the registry's catalogue already knows answers its catalogue key
// and three the FACADE carries for every module, from the project's manifest (kind "ai-key"):
//   inventory     the project's keys, with their provider and holder
//   snapshot      nothing to save: a key is shown once, and is made again rather than restored
//   remove        revokeKey on each key the manifest records
//
// A module's meta also says: `secret` (its management credential), `keyEnv` (the variable it
// writes the key under), `training`, `residency`, `costSource`, `currency`, `capped` (what its
// createKey answers), `atFirstUse` (true when its key is asked by the skill that first needs it,
// never by /start-hypervibe-code), `defaults` (its preferred models per tier, and its embedding model), and
// `costs` (scripts/stack/contract.mjs, costProblems).

/** The fields of an ai-key entry of a project's manifest (scripts/manifest/manifest.mjs). */
export const MANIFEST_KIND = "ai-key";
