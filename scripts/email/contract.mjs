// contract.mjs - The email capability: how a project sends mail, from which domain, with which key.
//
// FROZEN on 20/10/2026 (lot 8 of docs/conception-stack-modulaire.md, step 8k), its two providers
// having passed on their real accounts, in reading (step 4, 14/10/2026). Drafted on 14/10/2026
// (step 1) from the inventories and the three reviews of the lot (_outils/lot8/ of the working
// copy), the corrective 3.4.11 / 2.4.10 (a sender already set is kept; the client of a provider is
// built at the first send) and the author's decision D1 of the same day (a key per project, limited to
// sending). Amended before it froze, each time with its modules and its recette: the guardrail's
// gestures (7b), how a project's key begins (8b), the corrective 3.4.13 (8d: a DMARC record at
// observation, the account's own signature, the contact router only where the project's tRPC has
// its procedure), the clock's alert key (8e, S29), the rules a project's block carries (8g,
// decision 3), what the drift watch probes (8j).
//
// Frozen means: a verb, a rule or a list below changes here only by a decision written in the
// plan, with every module and the recette moved in the same change. The recette holds the frozen
// lists (test-email-contract.mjs, "the contract is the frozen one"): a verb added in passing makes
// it fail. The trials on a real sending domain (step 8l, with the author's word) change it the same
// way. What a provider cannot do is never a reason to change the contract: it answers "not
// supported", with its procedure (code 6).
//
// AMENDED on 24/10/2026, by decision 21 of the pass before lot 9 (the project's own sending key,
// in the line of D1, from a user's mail of 21/10/2026; the corrective 3.4.16 reported in
// the couture by R5c): the facade gains the gesture `held-key` (FACADE_GESTURES), which says
// whether a project still holds the account's own key, the two compared in the facade's process,
// never printed, so that such a project is offered a key of its own (rule 2). No module moved:
// the facade reads the variable a module names for a project's key (meta.env.key) and the
// account's key through the harness's credentials.mjs. Its recettes: test-email-key.mjs (the
// person's harness), test-email-contract.mjs, test-guard-coverage.mjs.
//
// AMENDED on 22/11/2026, by the author's decisions D0 to D5 of the same day (a sender's sending
// applications, the plan of that day in the working copy, tried on his account the same day): a
// sender may make, through its API and with the account's key, an application of the project
// limited to sending, whose client id and secret the project holds. Hence:
//   A1. a project's key may hold several variables: meta.env.projectKey names them (by default
//       [meta.env.key]), and projectKey() then gives its `value` as {VARIABLE: value}; the facade
//       files them in one gesture, and takes them all back when one fails. meta.env.key keeps its
//       meaning for the clock (the account's key under that name) and for a key of the earlier kind;
//   A2. held-key answers "legacy" (with `legacyVariable`) when a project still holds meta.env.key
//       while its module files a project's key under other variables: a key made by a person, or
//       the account's own ("account", compared in the facade's process as before), both of which
//       open the whole account. "own" asks for the variables of meta.env.projectKey and a key the
//       project's manifest records;
//   A3. such a sender's level is "restricted" (sending: true, byApi: true); a module may name in
//       meta.projectKey.fallback the procedure a person follows when its provider's API refuses to
//       make the key (a route the provider does not publish: decision D1, the key made by a person,
//       as before), said by projectKey() with `fallback` on its refusal (6); the relaxation of D1
//       is then that fallback's condition;
//   D3. an optional verb, renewProjectSecret(id): a project's key renewed in place, its old value
//       refused at once, for a key that leaked; the facade's gesture renew-project-secret, which
//       asks. A rotation stays the two gestures of rotate-project-key (a new key, the older one
//       revoked once the site runs with it).
// Its recettes: test-email-contract.mjs, the recettes of that sender's module and of the mail layer
// it ships, test-email-key.mjs, test-guard-coverage.mjs.
//
// AMENDED on 26/11/2026, by the author's decision of the same day (a second sender on the European
// stack, for the 3.5.0 final; consigne TEM of the working copy): a sender whose account is the
// stack's own, and that sends only from a verified domain. Hence:
//   B1. the organisation's email entry may name, beside its sender, the one PROPOSED first for a
//       project that has a domain of its own (`withDomain`: a stack's preset writes it); `which`
//       then proposes that one, with its reason, the organisation's sender as the other choice,
//       and never takes either in silence (proposalForDomain). Without a domain, the
//       organisation's sender, as before;
//   B2. a module whose `proposal.only` says when it is offered ("with-domain") is never the
//       general proposal of proposedSender, nor an option of /start-hypervibe-code's question;
//   B3. a record a sender asks for may be `onlyIfNone`: written only where its name holds no
//       record of its type (an MX that would take a domain's mail away from its mailboxes);
//   B4. a module's account key may be a pair (`secret.fields`), read by the harness's
//       credentials.mjs in the vault alone.
// Its recettes: test-email-contract.mjs, the recette of that sender's module, test-stack-preset.mjs,
// test-guard-coverage.mjs.
//
// AMENDED on 27/11/2026, by the author's decision of the same day (the clock sewn for its alerts,
// consigne of the working copy's coordinator): the clock's program knows no email service. Hence:
//   C1. a module whose sender carries the clock's alerts describes, as DATA, how one is sent
//       (meta.alertDelivery, ALERT_DELIVERY below): the clock's module writes it with the clock's
//       alert channel, the key under the name it gives, and the clock's program fills its
//       template and sends, without knowing the service; alertChannel() stays the proposal made to
//       the person, never taken in silence, and may give the cases a service asks for beyond the
//       message (`fields`, by sending address);
//   C2. a module that carries no alerts declares alertChannel unsupported, and has no description.
// Its recettes: test-email-contract.mjs, test-clock-contract.mjs, scripts/clock/runtime/worker.test.mjs,
// the recette of each sender's module.
//
// Unlike the other capabilities, a project's sender is DETECTED from what the project holds (its
// key's variable, its package), never resolved from a stack manifest: the resolver's fallback for
// "email" is null. When nothing tells, the organisation's choice decides; when two keys say two
// things and nothing was chosen, the person is asked (S28, A25, C27).
//
// Seven rules every provider keeps, because they are what the harness promises.
//   1. A sender already set is kept. The variables a project holds (the sender's address and
//      name) are read before anything is pushed, and only what is missing is pushed: never a test
//      address over a verified one (the corrective, C11).
//   2. A project holds a key of its own, never the account's (decision D1), at the narrowest level
//      its provider allows (PROJECT_KEY_LEVELS, declared in meta.projectKey): a key limited to
//      sending (and to the project's domain where it can), made through the API with the account's
//      key; else a container of the project (a server, a sub-account) made the same way, a whole key
//      inside it; else, only once the administrator has relaxed the rule in writing for that
//      provider (EMAIL_RELAXATION), a key dedicated to the project, with the account's full access,
//      made by a person in the provider's dashboard and typed in the masked window. Each one is
//      filed with its project, and revoked when the project goes or a person who held it leaves
//      (research of 14/10/2026, _outils/lot8/RECHERCHE-cles-envoi.md of the working copy).
//   3. A sending domain is looked up before it is created, its records read in detail; a record
//      the provider asks for is written by the dns capability, which never doubles an SPF or a
//      DMARC under one name (S23, S24, A6).
//   4. "Absent" only after a read that succeeded: a key refused or a closed vault is never "no
//      sending set up" (S32, A13).
//   5. A secret never travels in clear: keys are read and filed in-process, never on a command
//      line nor in the conversation; a project key's value is shown once, by the provider, and
//      goes straight to where the project keeps it.
//   6. What a plan allows is said with its date, and read from the account where the provider
//      shows it (S39, C30): never the free plan's figures given as the organisation's.
//   7. A project's code never breaks for want of a key: its client is built at the first send,
//      and a missing key is said by that send, not by the whole server (the corrective, C10).
//
// Errors are thrown as ProviderError (scripts/stack/contract.mjs): 4 absent, 6 unsupported (with
// its manual procedure), 7 not set up, 1 anything else, 2 and 3 a closed vault.

/** An email address as the harness takes it (a sender, a recipient of the alerts). */
export const ADDRESS = /^[^\s@<>()",;:]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

/** How narrow a project's key can be at a provider (rule 2), from the narrowest:
 *    restricted  a key limited to sending (meta.projectKey.domain: and to one domain), made by API
 *    container   a container of the project (a server, a sub-account) made by API, a whole key in it
 *    dedicated   a key of the project with the account's full access, made by a person in the
 *                provider's dashboard: only once the administrator has relaxed the rule */
export const PROJECT_KEY_LEVELS = Object.freeze(["restricted", "container", "dedicated"]);

/** The administrator's written relaxation of rule 2, for a provider whose narrowest level is
 *  "dedicated": kept in the stack manifest of the machine (the organisation's), BESIDE the email
 *  entry and not in it, as { "emailRelaxation": { "dedicatedKeys": true, "provider": "<module>",
 *  "by": "<who>", "at": "<YYYY-MM-DD>" } }: relaxing a provider never chooses it for the
 *  organisation (the email entry is the organisation's choice, and the stack's resolver reads it).
 *  What it accepts, said when it is written: each project of that provider holds a key that opens
 *  the whole account. Read by the facade; never the account's own key in a project, relaxation or
 *  not. */
export const EMAIL_RELAXATION = Object.freeze({ key: "emailRelaxation", field: "dedicatedKeys" });

/** The observation DMARC policy written when a sending domain has none (decision of 14/10/2026,
 *  A19): it changes nothing to delivery and lets reports come. */
export const OBSERVATION_DMARC = "v=DMARC1; p=none";

/** A DMARC record the harness writes asks for observation only, whatever policy a provider
 *  suggests: a stricter one (quarantine, reject) is for after a test message has passed, and the
 *  person's choice (the corrective 3.4.13, amended on 17/10/2026, lot 8 step 8d). The rest of the
 *  record (its reports' addresses) is kept as the provider wrote it.
 *  @param {string} content a DMARC record's text, unquoted */
export const dmarcAtNone = (content) => String(content).replace(/\bp\s*=\s*(?:quarantine|reject)\b/i, "p=none");

/** What the project's manifest records of its sending (scripts/manifest/manifest.mjs): its sending
 *  domain (name, provider) and the key made for it (name, id at the provider, provider, domain),
 *  never a key's value. What a key's revocation and /delete-project read. */
export const MANIFEST_KINDS = Object.freeze({ domain: "email-domain", key: "email-key" });

/** The variables a project's key is filed under (A1, 22/11/2026): meta.env.projectKey, else the one
 *  variable meta.env.key names. */
export function projectKeyVariables(meta) {
  const named = Array.isArray(meta?.env?.projectKey) ? meta.env.projectKey.filter((v) => typeof v === "string" && v) : [];
  if (named.length) return named;
  return meta?.env?.key ? [meta.env.key] : [];
}

/** A project's key value as {VARIABLE: value} (A1): an object as the module gave it, or the one value
 *  under the one variable. Anything else, or a variable left empty, is not a value. */
export function projectKeyValues(meta, value) {
  const names = projectKeyVariables(meta);
  const out = typeof value === "string" ? (names.length === 1 ? { [names[0]]: value } : null) : value && typeof value === "object" ? value : null;
  if (!out || !names.length || !names.every((n) => typeof out[n] === "string" && out[n].trim())) return null;
  return Object.fromEntries(names.map((n) => [n, out[n].trim()]));
}

/** The code a project receives from its sender's module (`templates`), by role: the mail layer, the
 *  contact form's router, the password reset router. A consumer asks for a role, never a file of a
 *  named provider. */
export const TEMPLATE_ROLES = Object.freeze(["mail", "contact-router", "auth-reset-router"]);

/** Whether a project receives the contact form's router (the role "contact-router"): only when its
 *  sending is meant for a contact form (`skip` says it is not, unless `only` asks for the router
 *  alone, as the contact page does), and only when its tRPC has the rate-limited procedure the
 *  router is written with: without it, the router would break the build. {write, reason}, reason
 *  "asked", "no-trpc" or "no-rate-limit" when it is not written (the corrective 3.4.13; amended on
 *  17/10/2026, lot 8 step 8d).
 *  @param {{skip?: boolean, only?: boolean, trpc: string|null}} what  trpc: the project's
 *    src/server/api/trpc.ts, null when it has none */
export function contactRouterPlan({ skip = false, only = false, trpc = null } = {}) {
  if (skip && !only) return { write: false, reason: "asked" };
  if (trpc === null) return { write: false, reason: "no-trpc" };
  if (!trpc.includes("rateLimitedProcedure")) return { write: false, reason: "no-rate-limit" };
  return { write: true, reason: null };
}

/** The one rule of choice between senders (S28, A25, C27), when the project holds nothing and the
 *  organisation chose nothing: the shipped module whose project keys are the narrowest
 *  (PROJECT_KEY_LEVELS), ties by name. It is PROPOSED, said with its reason, never taken in
 *  silence: the person may name another.
 *  @param {{provider: string, meta: {displayName?: string, projectKey?: {level: string}}}[]} modules
 *  @returns {{provider: string, reason: string}|null} */
export function proposedSender(modules) {
  const rank = (m) => {
    const i = PROJECT_KEY_LEVELS.indexOf(m.meta?.projectKey?.level);
    return i < 0 ? PROJECT_KEY_LEVELS.length : i;
  };
  // Between senders as narrow as each other, the one a module says to propose first (`proposal.rank`,
  // smaller first, decision of 23/11/2026), then by name: the order is said, never left to the
  // alphabet.
  const first = (m) => (Number.isFinite(m.meta?.proposal?.rank) ? m.meta.proposal.rank : Number.MAX_SAFE_INTEGER);
  // A module offered only in a case of its own (`proposal.only`, B2 of 26/11/2026) is never the
  // general proposal: it is proposed where that case is told (proposalForDomain).
  const best = [...modules].filter((m) => !m.meta?.proposal?.only).sort((a, b) => rank(a) - rank(b) || first(a) - first(b) || a.provider.localeCompare(b.provider))[0];
  if (!best) return null;
  const level = best.meta?.projectKey?.level;
  if (best.meta?.proposal?.reason) return { provider: best.provider, reason: best.meta.proposal.reason };
  const reason = level === "restricted"
    ? `each project gets a key of its own that can only send (decision D1), with nothing to relax`
    : level === "container"
      ? `each project gets a container of its own at the provider (decision D1)`
      : `no shipped sender can limit a project's key: a dedicated key, once the rule is relaxed (decision D1)`;
  return { provider: best.provider, reason };
}

/** The sender proposed first for a project that has a domain of its own (B1, 26/11/2026): the one
 *  the organisation's email entry names under `withDomain`, when this harness ships it and it is
 *  not the organisation's sender itself. PROPOSED with its module's reason, the organisation's
 *  sender kept as the other choice (`instead`); null without a domain, or without such an entry.
 *  @param {{entry: {provider?: string, withDomain?: string}|null, domain: string|null,
 *    modules: {provider: string, meta: object}[]}} what
 *  @returns {{provider: string, reason: string, domain: string, instead: string|null}|null} */
export function proposalForDomain({ entry, domain, modules }) {
  const name = typeof entry?.withDomain === "string" ? entry.withDomain : null;
  if (!name || !domain || name === entry?.provider) return null;
  const m = modules.find((x) => x.provider === name);
  if (!m) return null;
  const reason = m.meta?.proposal?.reason ?? `the stack proposes it for a project that has a domain of its own`;
  return { provider: name, reason, domain: String(domain).toLowerCase(), instead: entry?.provider ?? null };
}

/** What a project's sender is, from what the project holds: the modules whose variables or
 *  packages are found, in their order. Two or more is ambiguous, and asked (S28, A25, C27).
 *  @param {{env: Record<string, string>, packages?: string[]}} project
 *  @param {{provider: string, meta: {detect: {env: string[], packages: string[]}}}[]} modules
 *  @returns {{providers: string[], ambiguous: boolean}} */
export function detectSender({ env = {}, packages = [] }, modules) {
  const providers = modules
    .filter(({ meta }) => (meta?.detect?.env ?? []).some((n) => String(env[n] ?? "").trim()) || (meta?.detect?.packages ?? []).some((p) => packages.includes(p)))
    .map((m) => m.provider);
  return { providers, ambiguous: providers.length > 1 };
}

/** The sender variables to push for a project (rule 1): those it lacks, never those it has.
 *  @param {{sender: {address: string, name?: string}, inPlace: Record<string, string|null>}} what
 *  @param {{env: {sender: string, senderName?: string}}} meta  the module's declaration
 *  @returns {{kept: string[], pushed: string[]}} names kept, and KEY=value lines to push */
export function senderPlan({ sender, inPlace = {} }, meta) {
  const wanted = [[meta.env.sender, sender?.address]];
  if (meta.env.senderName) wanted.push([meta.env.senderName, sender?.name]);
  return {
    kept: wanted.filter(([key]) => inPlace[key]).map(([key]) => key),
    pushed: wanted.filter(([key, value]) => !inPlace[key] && value).map(([key, value]) => `${key}=${value}`),
  };
}

/**
 * @typedef {{name: string, status: "verified"|"pending"|"failed"|string}} SendingDomain
 * @typedef {{type: string, name: string, content: string, priority?: number, purpose: string, onlyIfNone?: boolean}} AskedRecord
 *   purpose: "verification", "dkim", "spf", "dmarc", "return-path", "tracking", "mx": what the
 *   provider asks it for, said to the person. onlyIfNone (B3, 26/11/2026): written only where its
 *   name holds no record of its type.
 * @typedef {{id: string, name: string, restricted: {sending: boolean, domain: string|null}, createdAt?: string}} ProjectKey
 */

/** The management plane of a sender. Every provider implements all of `required`; an optional verb
 *  its provider cannot do is declared in meta.unsupported with its manual procedure. */
export const MANAGEMENT = Object.freeze({
  capability: "email",
  required: [
    // domains(): SendingDomain[]     every page
    // domain(name): {name, status, records: AskedRecord[]}|null
    //   The records read in detail, never from the list (S24). null only after a read that
    //   succeeded (rule 4).
    // addDomain(name): {domain: SendingDomain, records: AskedRecord[], created: boolean, offer?}
    //   Found first (rule 3): a domain already known is not created twice. `offer` ({name, chosen,
    //   includedMonthlyEmails}): from a provider that keeps a plan for each project and refuses a
    //   first domain without one; `chosen: true` when this call chose it, which the skill says to
    //   the person, `false` when a plan was in place and left as it is (02/12/2026).
    // verifyDomain(name): {status}   asks the provider to check the records again, then reads
    "domains",
    "domain",
    "addDomain",
    "verifyDomain",
  ],
  optional: [
    // The key a project holds (decision D1, rule 2), where the module's level is "restricted" or
    // "container" (a "dedicated" key is made by a person: the module declares these verbs
    // unsupported, with that procedure):
    // projectKey(project, {domain}): {key: ProjectKey, value: string, created: boolean}
    //   Made through the API with the account's key: limited to sending (and to `domain` where
    //   the provider can), or the whole key of the project's container. `value` is a secret: it
    //   goes to the caller's process, which files it where the project keeps it, never to a
    //   command line; a key the provider shows once is never read again.
    // projectKeys(): ProjectKey[]                   names and limits, never values
    // revokeProjectKey(id): {revoked: boolean}      read back gone
    // renewProjectSecret(id): {key: ProjectKey, value}  the same key, a new value, the old one
    //   refused at once: for a key that leaked (amended on 22/11/2026, decision D3). The value is a
    //   secret, filed like projectKey's.
    "projectKey",
    "projectKeys",
    "revokeProjectKey",
    "renewProjectSecret",

    // Where the provider validates each sender apart from its domain:
    // senders(): {address, name, verified}[] ; addSender({address, name}): {address, verified}
    "senders",
    "addSender",

    // alertChannel(): {from: string[], to: string[]}
    //   What the account offers as the sender and the recipient of the clock's alerts: proposed,
    //   never taken (S27, A24): /start-hypervibe-code makes the person confirm both.
    "alertChannel",

    // templates(): {path: string, content: string}[]
    //   The code a project receives to send through this provider (its client built at the first
    //   send, rule 7), paths relative to the project's server folder.
    "templates",

    // sendTest({from, to, subject, text, name}): {messageId}
    //   One message sent with the account's key, from an address at the domain being set up, to an
    //   inbox the person names: the only proof that the domain signs its mail as its records say
    //   (the person reads its Authentication-Results). Never to anyone else (the corrective 3.4.13;
    //   amended on 17/10/2026, lot 8 step 8d).
    "sendTest",
  ],
});

// The common verbs of scripts/stack/contract.mjs, as a sender answers them:
//   requirements  the account's key, and where a person makes it (one description: S38)
//   status        the key answers or not, for which account
//   quotas        what the plan allows (dated, rule 6), and what was sent, where readable
//   rules         {rules: [{id, scope: "project", text}]}: the entries a project that sends mail
//                 through this provider needs in its rule block (scripts/rules/, the block the
//                 plugin keeps in the project's CLAUDE.md, written in French like the block): its
//                 quirks, each with an id that begins with `email-<provider>-`; a wording it
//                 retired is {id, scope, retired: true, textShas}. scripts/email/project-rules.mjs
//                 hands them to the block when the project sends through it. Amended on
//                 18/10/2026 (lot 8, step 8g, the author's decision 3 of 16/10/2026: /add-email
//                 wrote a section of each provider by hand)
//   subprocessor  the privacy registry entry: the provider carries the mails and their recipients
// and three the FACADE carries for every module (a module lists them in meta.notApplicable):
//   inventory     the project's sending domain and key, from the manifest
//   snapshot      the names of the project's sender variables, never a key
//   remove        revokeProjectKey, and a sending domain on a named request only
//
// A module also carries, in its meta:
//   secret        the account's key: a vault item and its field, environment names
//   env           the project's variable names: {key, sender, senderName?, testSender?, projectKey?}.
//                 `projectKey`: the variables a project's key is filed under, [key] when it is
//                 absent (amended on 22/11/2026, A1). `key` is
//                 also the name a clock keeps the account's key under to send its alerts, and
//                 `secret` where the harness reads it (S29, amended on 17/10/2026, lot 8 step 8e:
//                 scripts/clock/alert-key.mjs reads both, the clock's modules compose neither)
//   detect        {env: string[], packages: string[]}: what tells a project uses it (C19)
//   projectKey    {level, sending: boolean, domain: boolean, byApi: boolean, procedure, prefix?}:
//                 the narrowest key a project can hold there (PROJECT_KEY_LEVELS), what it is
//                 limited to, whether the harness makes it, the procedure (decision D1), and how
//                 such a key begins where it always does (a light check of a key delivered with a
//                 project; amended on 15/10/2026, lot 8 step 8b); `fallback?`, the procedure a
//                 person follows when the provider's API refuses to make it (amended on 22/11/2026,
//                 A3)
//   keysPage      where a person makes the account's key (one page: S38)
//   guard         [{host, change, asks, passes}]: its API's host, what destroys there in words (a key
//                 revoked, a domain or a sender removed: the guardrail asks before a DELETE, rule
//                 5b), raw calls the guardrail must ask before and reads it must let by, replayed by
//                 test-guard-coverage.mjs with the facade's gestures (FACADE_GESTURES; amended on
//                 15/10/2026, lot 8 step 7b)
//   drift         what the drift watch probes (hypervibe-watch, the maintainer's weekly watch of
//                 what the harness depends on, outside it): [{id, label, url, expect, note?,
//                 headers?, capture?}], each one call WITHOUT a key to the API the module drives (a
//                 host of its guard) and the HTTP statuses that prove the address still answers (a
//                 401 where the API wants a key); `capture`, a field of the answer worth watching
//                 ({from: "json", path, as} or {from: "header", name, as}). An id appears once
//                 across the dns, registrar and email modules and their facades: the watch keeps
//                 its baseline under it (tests/fixtures/drift.mjs checks a list). Required of a
//                 module with an API. Amended on 20/10/2026, lot 8 step 8j (the author's decision of
//                 16/10/2026: the watch probes the capabilities of lot 8 alone)
//   dmarc         true where the provider asks for a DMARC record itself; false: the facade writes
//                 OBSERVATION_DMARC when the domain has none. Either way, what is written asks for
//                 observation only (dmarcAtNone)
//   alertDelivery {label, url, method, auth: {header, format, secret}, key?: {field}, headers?, body,
//                 fields?}: how the clock sends an alert through this sender, as data (C1,
//                 27/11/2026; ALERT_DELIVERY, alertDeliveryProblems)
//   accountSignature  {selector, procedure}: where the provider also signs a domain's mail with
//                 the ACCOUNT's own key, under one selector, which the domain must then publish: the
//                 facade reads that key on the account's other verified domains, in public DNS, and
//                 writes it in the domain's zone on request (`account-key`; amended on 17/10/2026,
//                 lot 8 step 8d)
//   costs         (scripts/stack/contract.mjs), the free plan's limits dated
//   unsupported   {verb: procedure} for each optional verb it cannot do
//   notApplicable the common verbs the facade carries for it

/** How the clock sends an alert through a sender (C1, 27/11/2026), as DATA its program fills: the
 *  deployed program imports none of the harness's modules. A description says:
 *    label    the service's name, for the clock's errors
 *    url      the API's address (https), method POST (or PUT)
 *    auth     the header that carries the key ({header, format, secret}): `format` holds "{{key}}",
 *             `secret` is the name the key has among the clock's secrets
 *    key      {field} where the vault keeps that key, when it is not meta.secret.field (a pair)
 *    headers  more headers, words only
 *    body     the message as a JSON template: strings may hold cases, "{{from}}", "{{fromName}}",
 *             "{{to}}", "{{subject}}", "{{text}}", "{{html}}", and the names of `fields`
 *    fields   {name: what it is}: what a service asks for beyond the message, given by its
 *             alertChannel() for the address chosen, written with the channel
 *  The clock's program sets each value as a JSON value, never spliced into JSON text. */
export const ALERT_DELIVERY = Object.freeze({
  cases: Object.freeze(["from", "fromName", "to", "subject", "text", "html"]),
  required: Object.freeze(["from", "to", "subject"]),
});

/** What is wrong with a description, [] when nothing. */
export function alertDeliveryProblems(d) {
  if (!d || typeof d !== "object" || Array.isArray(d)) return ["no description"];
  const out = [];
  if (typeof d.label !== "string" || !d.label.trim()) out.push("a label (the service's name)");
  if (!/^https:\/\/[a-z0-9.-]+\//i.test(String(d.url ?? ""))) out.push("an https address");
  if (d.method !== undefined && !["POST", "PUT"].includes(d.method)) out.push("a method POST or PUT");
  const a = d.auth ?? {};
  if (typeof a.header !== "string" || !/^[A-Za-z][A-Za-z0-9-]*$/.test(a.header)) out.push("the header that carries the key");
  if (typeof a.format !== "string" || !a.format.includes("{{key}}")) out.push("the key's format, with {{key}}");
  if (typeof a.secret !== "string" || !/^[A-Z][A-Z0-9_]*$/.test(a.secret)) out.push("the name of the key's secret on the clock");
  if (d.key !== undefined && (typeof d.key?.field !== "string" || !d.key.field)) out.push("key.field, where the vault keeps the key");
  if (d.headers !== undefined && (typeof d.headers !== "object" || Object.values(d.headers).some((v) => typeof v !== "string"))) out.push("headers in words");
  const fields = d.fields && typeof d.fields === "object" ? Object.keys(d.fields) : [];
  if (d.fields !== undefined && (typeof d.fields !== "object" || Object.values(d.fields).some((v) => typeof v !== "string" || !v.trim()))) out.push("fields, each said in words");
  if (!d.body || typeof d.body !== "object") return [...out, "a body"];
  const text = JSON.stringify(d.body);
  const used = [...text.matchAll(/\{\{([A-Za-z][A-Za-z0-9]*)\}\}/g)].map((m) => m[1]);
  for (const c of used) if (!ALERT_DELIVERY.cases.includes(c) && !fields.includes(c)) out.push(`a case it does not know: {{${c}}}`);
  for (const c of ALERT_DELIVERY.required) if (!used.includes(c)) out.push(`the case {{${c}}}`);
  if (!used.includes("html") && !used.includes("text")) out.push("the case {{html}} or {{text}}");
  if (/\{\{key\}\}/.test(text) || /\{\{key\}\}/.test(String(d.url))) out.push("the key in the body or the address");
  return out;
}

/** The facade's gestures, as the guardrail answers them (hooks/rules.mjs, rule 9 quinquies):
 *  revoking a project's key or rotating it (the older keys are revoked once the new one is filed),
 *  and relaxing decision D1 for a provider, ask, and so does a verb the command line does not show.
 *  Every other verb reads, adds a domain or a sender, publishes records, or makes a project's key
 *  and files it, and passes. Every verb email.mjs answers is written here at least once, with its
 *  words: test-guard-coverage.mjs replays each one through the guardrail, and test-skills-guard.mjs
 *  each one a skill writes (amended on 15/10/2026, lot 8 step 7b). */
export const FACADE_GESTURES = Object.freeze({
  facade: "email.mjs",
  asks: Object.freeze([
    "rotate-project-key boutique --domain example.fr",
    "revoke-project-key key-1",
    "renew-project-secret boutique",
    "relax --provider p1 --by moi@example.fr",
  ]),
  passes: Object.freeze([
    "providers",
    "which",
    "which --domain example.fr",
    "requirements",
    "status",
    "quotas",
    "rules",
    "subprocessor",
    "domains",
    "domain example.fr",
    "add-domain example.fr",
    "verify-domain example.fr",
    "verify-domain example.fr --wait",
    "records example.fr",
    "publish-records example.fr",
    "test example.fr --from contact@example.fr --to moi@example.net",
    "account-key example.fr",
    "account-key example.fr --publish",
    "senders",
    "add-sender --address contact@example.fr --name Boutique",
    "alert-channel",
    "templates",
    "template mail --write --replace",
    "sender-plan --provider p1",
    "project-key boutique --domain example.fr",
    "project-keys",
    "held-key",
    "relaxation",
    "inventory",
    "snapshot",
  ]),
});
