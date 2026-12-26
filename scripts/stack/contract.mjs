// contract.mjs - What every capability and every provider module agree on.
//
// A CAPABILITY is a family of operations the harness needs from the outside
// world: a vault, a host, a database, a storage, a clock, the processes that run
// beside a site, a forge, a DNS zone, an email sender, a domain's registrar. A
// MODULE implements one capability for one provider, in one folder:
// scripts/<capability>/providers/<provider>/ (code, a SETUP.md the orchestrating
// skill reads on demand, a meta object).
//
// Skills and scripts never name a module. They call the capability's facade
// (scripts/vault/vault.mjs, ...), and the facade asks resolve.mjs which module
// answers on this machine, for this project.
//
// Nothing in this file knows a provider, but for the built-in fallback of each
// capability (CAPABILITIES below: today's stack, what answers when no manifest
// says anything), which the ratchet excuses by name. The day it has to name one
// for anything else, the seam has reopened.
//
// Amended on 19/11/2026 (decision of the author: /start-hypervibe-code orchestrates what is generic, and what is
// particular to a service lives with its module), two additions that remove nothing:
//   - `status()` of a module that works with an ACCOUNT's key says what that key may do, read at
//     the provider and never supposed: `missing` (the rights its gestures need and the key lacks,
//     in the provider's words), `untried` (what could not be read: said, never taken for granted)
//     and the `procedure` that adds them (`rightsProcedure` when `procedure` already says
//     something else). The zone's module has always answered so; every module that shares an
//     account key now does (stack/readiness.mjs reads them for the whole stack).
//   - a module's SETUP.md opens the same way for every provider: a section "Before you start"
//     (`{#prepare}`: the account, the payment, an order of magnitude of the cost, dated and
//     sourced, the time it takes), which /start-hypervibe-code says once for the whole stack before asking for
//     anything, and, when the module's key carries named rights, a section `{#rights}` that lists
//     them all (PREPARE_LINES and prepareProblems below; held by test-stack-readiness.mjs).

/** Exit codes, shared by every facade. 0 to 5 are the ones the vault has
 *  always used (every skill already branches on them); 6 and 7 are new. */
export const EXIT = Object.freeze({
  OK: 0,
  ERROR: 1,
  LOCKED: 2,
  EXPIRED: 3,
  NOT_FOUND: 4,
  FIELD_NOT_FOUND: 5,
  /** The provider cannot do this verb. The error carries the manual procedure. */
  UNSUPPORTED: 6,
  /** The chosen provider has no module in this harness, or is not set up. */
  NOT_CONFIGURED: 7,
});

/** The capabilities, who answers for them, and today's stack.
 *  scope "machine": a person or an organisation chooses once (~/.hypervibe/stack.json).
 *  scope "project": a project chooses (.hypervibe/stack.json next to resources.json),
 *  the machine manifest being the organisation's default.
 *  `fallback` is the provider used when no manifest says anything: an
 *  installation without a manifest behaves exactly as it did before the seam.
 *  `null` means the capability detects its provider itself (email does, from
 *  the project's environment variables). */
export const CAPABILITIES = Object.freeze({
  vault: { scope: "machine", fallback: "bitwarden" },
  host: { scope: "project", fallback: "vercel" },
  db: { scope: "project", fallback: "neon" },
  storage: { scope: "project", fallback: "r2" },
  clock: { scope: "project", fallback: "cloudflare-worker" },
  forge: { scope: "project", fallback: "github" },
  dns: { scope: "project", fallback: "cloudflare" },
  email: { scope: "project", fallback: null },
  // Where a domain was bought (lot 8): detected domain by domain from its public registration
  // data (scripts/registrar/registrar.mjs detect), never chosen in a manifest.
  registrar: { scope: "project", fallback: null },
  // The language models a project calls (22/11/2026, the European agent, lot A): its keys, their
  // caps, the catalogue and its prices. A harness that does not ship the default module skips it.
  ai: { scope: "project", fallback: "openrouter" },
});

/** Verbs every module answers, whatever its capability, so that the
 *  cross-cutting scripts (dependency check, quotas, inventory, backup,
 *  deletion, CLAUDE.md rules, privacy registry) become a loop over the
 *  resolved modules instead of a file that knows every provider.
 *  A verb that makes no sense for a module is listed in `meta.notApplicable`. */
export const COMMON_VERBS = Object.freeze([
  "requirements", // CLIs and sign-ins the module needs        -> check-deps, audit-clis
  "status", //       signed in or not, under which account     -> start, _check-deps
  "inventory", //    the resources of a project                 -> manifest, discover-resources
  "quotas", //       consumption and ceilings                   -> quotas-fetch, the clock's alert job
  "snapshot", //     a backup of what the provider holds        -> save-project
  "remove", //       the deletion of one resource               -> delete-project
  "rules", //        the rules to write into CLAUDE.md          -> scripts/rules
  "subprocessor", // the entry of the privacy registry          -> rgpd-audit
]);

/** What a PROJECT's manifest may carry beside a provider's name, whatever the module. A project's
 *  manifest is versioned and arrives with a clone: it may say where the project lives at its
 *  provider (an account, a space, a region, a preset), never where the harness runs code from,
 *  which address receives a key, or what a recette injects (the folder a clock deploys from, the
 *  code it is compared to, an API base, an endpoint, a forge's address). Anything else in a
 *  project's entry is refused by name (resolve.mjs), never passed to the module. The machine's
 *  manifest and the harness's own are not filtered: they are the person's, or the organisation's.
 *  The 3.5.0 beta (09/11/2026). */
export const PROJECT_OPTIONS = Object.freeze([
  // Where the project lives at its provider: identifiers, never an address, a path or code.
  "account", "accountId", "orgId", "project", "scope", "region", "regions",
  // A name among the module's own presets (or, for the forge's clock, among the forges), which
  // the module checks.
  "preset", "forge",
]);

/** The options of a project's entry this harness keeps, and the ones it sets aside. */
export function projectOptions(capability, provider, options) {
  const allowed = new Set(PROJECT_OPTIONS);
  const kept = {};
  const ignored = [];
  for (const [key, value] of Object.entries(options ?? {})) {
    if (allowed.has(key) && (typeof value === "string" || typeof value === "number" || (Array.isArray(value) && value.every((v) => typeof v === "string")))) kept[key] = value;
    else ignored.push(key);
  }
  return { kept, ignored };
}

/** One section of a setup sheet, by its anchor (`## Title {#anchor}`): its text up to the next
 *  section, without its title. Empty when the sheet has no such section. */
export function sectionOf(sheet, anchor) {
  const lines = String(sheet ?? "").split(/\r?\n/);
  const at = lines.findIndex((l) => /^##\s/.test(l) && l.includes(`{#${anchor}}`));
  if (at < 0) return "";
  const end = lines.findIndex((l, i) => i > at && /^##\s/.test(l));
  return lines.slice(at + 1, end < 0 ? lines.length : end).join("\n").trim();
}

/** What the "Before you start" section of every setup sheet says, one line each (amendment of
 *  19/11/2026): who must have what before anything is asked, and what it costs. */
export const PREPARE_LINES = Object.freeze(["Account", "Payment", "Cost", "Time"]);

/** Checks a sheet's `{#prepare}` section. The cost is an order of magnitude, never a promise: it
 *  says the day it was read and the page it was read on, or says that it is to read again there.
 *  Returns the problems, empty when the section is complete. */
export function prepareProblems(sheet) {
  const text = sectionOf(sheet, "prepare");
  if (!text) return ["no section {#prepare} (Before you start): the account, the payment, the cost, the time"];
  const problems = [];
  for (const label of PREPARE_LINES) {
    if (!new RegExp(`^- \\*\\*${label}\\*\\*`, "m").test(text)) problems.push(`{#prepare} has no line "- **${label}**"`);
  }
  const cost = text.split(/\r?\n/).find((l) => l.startsWith("- **Cost**")) ?? "";
  if (cost && !/\((?:checked \d{4}-\d{2}-\d{2}, https:\/\/\S+|to read again on https:\/\/\S+)[^)]*\)/.test(cost)) {
    problems.push("{#prepare}: the cost says neither the day and the page it was read on, nor that it is to read again on a page");
  }
  return problems;
}

/** A provider name is a folder name chosen by a manifest, and a manifest can
 *  come with a clone: it never carries a path. */
export const PROVIDER_NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;

/** The one error shape of the seam: a message for the person, an exit code for
 *  the caller. Same convention the vault has always thrown (`e.code`). */
export class ProviderError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "ProviderError";
    this.code = code;
    Object.assign(this, extra);
  }
}

/** What a module throws for a verb its provider cannot do. `procedure` tells
 *  the person how to do it by hand (a paragraph, or an anchor in the module's
 *  SETUP.md): "not supported" is a legitimate answer, never a dead end. */
export function unsupported(provider, verb, procedure) {
  return new ProviderError(
    EXIT.UNSUPPORTED,
    `${provider} cannot do "${verb}" through the harness.`,
    { verb, procedure },
  );
}

/** What a provider costs, declared by its module (`meta.costs`) for the configurator that totals
 *  a stack before the person chooses it (decision of 30/09/2026: every cost of every service the
 *  harness weaves in). The stack the harness starts with costs nothing (its providers' free
 *  plans); another one may. Every figure says where it was read and when:
 *    checked     the day the prices were read (YYYY-MM-DD)
 *    source      the provider's pricing page
 *    free        what is free, in words: the allowance and its conditions
 *    billedWhen  what makes a bill start, in words, one entry per cause
 *    prices      [{item, amount, currency, per, source?, vatExcluded?}] the unit prices that apply
 *                beyond the allowance (none for a provider that is free as the harness uses it)
 *    options     [{name, amount, currency, per, verb?, source?, vatExcluded?}] what the harness can
 *                switch on that costs; `verb`, the module's verb that does it
 *  A price changes: the configurator shows it with its date, never as a promise. Returns the
 *  problems, empty when the declaration is complete. */
export function costProblems(costs) {
  if (!costs || typeof costs !== "object") return ["meta.costs is missing: what the provider costs, dated and sourced"];
  const problems = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(costs.checked ?? ""))) problems.push("meta.costs.checked must be the day the prices were read (YYYY-MM-DD)");
  if (!/^https:\/\//.test(String(costs.source ?? ""))) problems.push("meta.costs.source must be the provider's pricing page (https)");
  if (typeof costs.free !== "string" || !costs.free.trim()) problems.push("meta.costs.free must say what is free, in words");
  if (!Array.isArray(costs.billedWhen) || !costs.billedWhen.length || costs.billedWhen.some((b) => typeof b !== "string" || !b.trim())) {
    problems.push("meta.costs.billedWhen must list what makes a bill start");
  }
  for (const key of ["prices", "options"]) {
    const list = costs[key] ?? [];
    if (!Array.isArray(list)) {
      problems.push(`meta.costs.${key} must be a list`);
      continue;
    }
    list.forEach((f, i) => {
      const at = `meta.costs.${key}[${i}]`;
      const label = key === "prices" ? f?.item : f?.name;
      if (typeof label !== "string" || !label.trim()) problems.push(`${at} has no ${key === "prices" ? "item" : "name"}`);
      if (typeof f?.amount !== "number" || !(f.amount >= 0)) problems.push(`${at}.amount must be a number`);
      if (!/^[A-Z]{3}$/.test(String(f?.currency ?? ""))) problems.push(`${at}.currency must be a currency code`);
      if (typeof f?.per !== "string" || !f.per.trim()) problems.push(`${at}.per must say per what`);
      if (f?.source !== undefined && !/^https:\/\//.test(String(f.source))) problems.push(`${at}.source must be a page (https)`);
    });
  }
  return problems;
}

/** Checks a module against a capability's contract. Returns the list of
 *  problems, empty when the module conforms. Used by the conformance recettes:
 *  the same suite runs on every module of a capability.
 *  @param {object} mod   the imported module (index.mjs)
 *  @param {{capability: string, required: string[], optional?: string[]}} spec */
export function assertModule(mod, spec) {
  const problems = [];
  const meta = mod?.meta;
  if (!meta || typeof meta !== "object") return ["the module exports no `meta` object"];
  if (meta.capability !== spec.capability) {
    problems.push(`meta.capability is "${meta.capability}", expected "${spec.capability}"`);
  }
  if (typeof meta.provider !== "string" || !PROVIDER_NAME.test(meta.provider)) {
    problems.push("meta.provider must be a lowercase folder name");
  }
  if (typeof meta.displayName !== "string" || !meta.displayName) {
    problems.push("meta.displayName is missing (the name shown to the person)");
  }
  const declared = meta.unsupported && typeof meta.unsupported === "object" ? meta.unsupported : {};
  const notApplicable = Array.isArray(meta.notApplicable) ? meta.notApplicable : [];

  for (const verb of spec.required) {
    if (typeof mod[verb] !== "function") problems.push(`required verb "${verb}" is not implemented`);
  }
  for (const verb of spec.optional ?? []) {
    if (typeof mod[verb] === "function") continue;
    if (typeof declared[verb] === "string" && declared[verb]) continue;
    problems.push(`optional verb "${verb}" is neither implemented nor declared in meta.unsupported with its manual procedure`);
  }
  for (const verb of COMMON_VERBS) {
    if (typeof mod[verb] === "function" || notApplicable.includes(verb)) continue;
    problems.push(`common verb "${verb}" is neither implemented nor listed in meta.notApplicable`);
  }
  for (const verb of Object.keys(declared)) {
    if (typeof mod[verb] === "function") problems.push(`"${verb}" is both implemented and declared unsupported`);
  }
  return problems;
}
