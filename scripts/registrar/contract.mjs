// contract.mjs - The registrar capability: where a domain was bought, and which nameservers it
// points to.
//
// FROZEN on 20/10/2026 (lot 8 of docs/conception-stack-modulaire.md, step 8k), its detection having
// passed on the real registration data (step 3, 14/10/2026). Drafted on 14/10/2026 (step 1) from
// the eleven sub-skills `_dns-<registrar>` of the three harnesses, the reviews of the lot
// (_outils/lot8/ of the working copy) and the corrective 3.4.11 / 2.4.10 (a change at a registrar
// asks the guardrail; a registrar's calls signed in the plugin's process, its keys never on a
// command line; no key pasted in the conversation). Amended before it froze, each time with its
// modules and its recette: the guardrail's gestures (7b), where a person buys a domain (8a), what
// the drift watch probes (8j). Amended after it froze, on 21/10/2026, by decision 12 of the pass
// before lot 9 (_outils/revue-finale/ETAPES.md): the sentence on what a project owns at a
// registrar follows the final review 6.34 (the record written for a subdomain, D3, enters the
// project's manifest and leaves with it); no verb, rule or list moved. Amended on 20/11/2026 by a
// decision of the author (the European stack keeps a domain's zone at its registrar: no zone host, no
// nameserver switch): two optional verbs, `redirection` and `setRedirection` (the bare domain sent
// to its `www` by the registrar's own web redirection, since a registrar's zone cannot point a bare
// domain at a name), and `meta.writes`, the record types `putRecord` writes; every module and the
// recette moved in the same change.
//
// Frozen means: a verb, a rule or a list below changes here only by a decision written in the
// plan, with every module and the recette moved in the same change. The recette holds the frozen
// lists (test-registrar-contract.mjs, "the contract is the frozen one"): a verb added in passing
// makes it fail. A nameserver switch tried on a real domain (step 8l, with the author's word) changes
// it the same way. What a registrar cannot do is never a reason to change the contract: it answers
// "not supported", with its procedure (code 6), as every registrar without an API does (rule 6).
//
// A registrar is not chosen like the other capabilities: a domain is registered where the person
// bought it. So the capability is DETECTED, domain by domain (registrar.mjs detect, from the
// public registration data, RDAP), never resolved from a stack manifest. Each module says how it
// recognises its domains (meta.rdap).
//
// Where a stack has a zone host, a nameserver switch hands the whole domain to it
// (scripts/dns/contract.mjs). A registrar that serves the zone itself can also have records written
// there: ONE when a subdomain only is to point to a site and the domain stays where it is (lot 8,
// decision D3), and, in a stack WITHOUT a zone host (the dns module `registrar`, decision of
// 20/11/2026), everything a site and its sending need: the `www` name, the email service's
// records, the host's verification, and the bare domain redirected to `www`.
//
// Six rules every provider keeps, because they are what the harness promises.
//   1. Detected, never guessed. A domain's registrar is read in its public registration data; a
//      registrar the harness has no module for is said as such, with what the data says, and the
//      person is asked: never "probably".
//   2. A nameserver change sends at least two servers, then reads the list back; what the
//      registrar applies later (a task of its own, a registry's delay) is said as pending, never
//      as done. An empty or single list would take the domain offline: refused before anything
//      is sent.
//   3. Keys are read in the module's process, where the harness keeps them (the vault of the
//      machine or of the organisation): never on a command line, never asked in the conversation.
//      A procedure that makes a person create a key ends with "a window will open, paste it
//      there", never with "give it to me" (S17, A10).
//   4. "Absent" only after a read that succeeded: a key refused, a network failure, a closed
//      vault are each said as such (H2 of the administrator's review), never taken for keys to
//      make again, which would leave the old ones valid.
//   5. Every change is a gesture the guardrail sees: each module declares its hosts and what a
//      change looks like there (meta.guard), with calls the guardrail must ask before and reads it
//      must let by, and the guardrail asks before it (the corrective 3.4.11). The facade's own
//      gestures are said in FACADE_GESTURES; test-guard-coverage.mjs replays both (amended on
//      15/10/2026, lot 8 step 7b).
//   6. A registrar without an API is a module too: each of its verbs answers "not supported",
//      with its procedure, step by step, for the person to follow (code 6).
//
// Errors are thrown as ProviderError (scripts/stack/contract.mjs): 4 absent, 6 unsupported (with
// its manual procedure), 7 not set up, 1 anything else, 2 and 3 a closed vault.

import { EXIT, ProviderError } from "../stack/contract.mjs";

/** A domain name, as the dns capability takes it. */
export const DOMAIN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** The list of nameservers a change sends (rule 2): at least two, each a host name, none twice.
 *  Throws before anything is sent; returns the list in lower case, without final dots. */
export function nameServerList(servers) {
  const list = (Array.isArray(servers) ? servers : []).map((s) => String(s ?? "").trim().toLowerCase().replace(/\.$/, ""));
  if (list.length < 2) throw new ProviderError(EXIT.ERROR, "Give at least two nameservers: an empty or single list would take the domain offline. Nothing was sent.");
  const bad = list.find((s) => !DOMAIN.test(s));
  if (bad !== undefined) throw new ProviderError(EXIT.ERROR, `Not a nameserver: "${bad}". Nothing was sent.`);
  if (new Set(list).size !== list.length) throw new ProviderError(EXIT.ERROR, "The same nameserver is given twice. Nothing was sent.");
  return list;
}

/** Two lists of nameservers name the same servers, whatever their order and case. */
export function sameNameServers(a, b) {
  const norm = (l) => [...new Set((l ?? []).map((s) => String(s).trim().toLowerCase().replace(/\.$/, "")))].sort().join(" ");
  return norm(a) === norm(b) && norm(a) !== "";
}

/**
 * @typedef {{nameServers: string[], own: boolean|null}} NameServers
 *   own: the registrar's own nameservers (it serves the zone itself), false when they point
 *   elsewhere, null when the registrar does not say.
 * @typedef {{type: string, name: string, content: string, ttl?: number, priority?: number, id?: string}} RegistrarRecord
 */

/** The management plane of a registrar. Every provider implements all of `required` (a registrar
 *  without an API by throwing `unsupported` with its procedure, rule 6); an optional verb its
 *  provider cannot do is declared in meta.unsupported with its manual procedure. */
export const MANAGEMENT = Object.freeze({
  capability: "registrar",
  required: [
    // check(): {account: string|null}
    //   The keys answer, and for which account. A refusal says so (rule 4).
    "check",

    // nameServers(domain): NameServers
    //   As the registrar holds them now. 4 when the account does not hold the domain, only after
    //   a read that succeeded.
    "nameServers",

    // setNameServers(domain, servers: string[]): {sent: string[], nameServers: string[], pending: boolean}
    //   Sends the list (nameServerList, rule 2), then reads it back: `pending` when the list read
    //   back is not yet the one sent (the registrar applies it in a task of its own).
    "setNameServers",
  ],
  optional: [
    // The zone a registrar serves itself, for ONE record when a subdomain only points to a site
    // (decision D3): the domain keeps its nameservers, its mail and the rest.
    // records(domain, filter?: {name?, type?}): RegistrarRecord[]   every page
    // putRecord(domain, record): {written: RegistrarRecord, replaced: RegistrarRecord[]}
    //   What answers the same name as an address (A, AAAA, CNAME) is named, and replaced only when
    //   the caller says so; read back.
    // deleteRecord(domain, id): {deleted: boolean}
    "records",
    "putRecord",
    "deleteRecord",

    // The registrar's own WEB redirection of the bare domain (decision of 20/11/2026). A zone a
    // registrar serves cannot point a bare domain at a NAME (no alias there), so a site lives on
    // `www.<domain>` and the bare domain is sent to it by the registrar's redirection service.
    // redirection(domain): Redirection|null
    //   The redirection of the BARE domain as the registrar holds it: {to, permanent, id}; null
    //   after a read that succeeded and found none.
    // setRedirection(domain, {to, replace?}): {redirection: Redirection, replaced: RegistrarRecord[],
    //   created: boolean, unchanged?: true}
    //   `to` is an https address of a name of the same domain (redirectTarget below). Permanent.
    //   What already answers the bare domain as an address (A, AAAA, CNAME) is named, and removed
    //   only when the caller says so; read back.
    "redirection",
    "setRedirection",
  ],
});

/** Where a bare domain may be redirected: an https address whose host is a name UNDER that domain
 *  (its `www`, as a rule), never another domain's and never itself. Throws before anything is sent;
 *  returns the address with its final slash. */
export function redirectTarget(domain, to) {
  let url;
  try {
    url = new URL(String(to ?? ""));
  } catch {
    throw new ProviderError(EXIT.ERROR, `Not an address to redirect ${domain} to: "${to ?? ""}" (https://www.${domain} is the usual one). Nothing was sent.`);
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || !host.endsWith(`.${domain}`) || url.username || url.password || url.port || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    throw new ProviderError(EXIT.ERROR, `${domain} is redirected to an https address of one of its own names, without a path (https://www.${domain}): "${to}" is not one. Nothing was sent.`);
  }
  return `https://${host}/`;
}

// The common verbs of scripts/stack/contract.mjs, as a registrar answers them:
//   requirements  the keys the gestures need, and where a person makes them (meta.keysPage)
//   status        the keys answer or not, for which account
// The others make no sense for a registrar and are listed in meta.notApplicable: the registrar
// carries no rule for a project's CLAUDE.md, it handles no data of the site's visitors, and a
// project owns there nothing the module would inventory, back up or remove on its own (inventory,
// quotas, snapshot, remove, rules, subprocessor). What a project does own there is the record a
// registrar writes for a subdomain (decision D3): it enters the project's manifest when written
// (registrar.mjs put-record), /delete-project lists it and removes it when the person names it,
// through the verbs `records` and `deleteRecord` above (final review 6.34; decision 12, 21/10/2026).
//
// A module also carries, in its meta:
//   rdap          how its domains are recognised in their public registration data: {ianaIds:
//                 number[], names: RegExp[]} (rule 1)
//   servesZones   patterns of its own nameserver hosts (`own` above, and the dns facade's
//                 `serves`, decision D3)
//   writes        the record types its `putRecord` writes, for a caller that has several records to
//                 write to refuse the list before the first one is sent (the dns module `registrar`);
//                 absent or empty for a registrar that writes none (20/11/2026)
//   secret        its keys: a vault item and its fields (each harness reads it where it keeps it,
//                 scripts/registrar/credentials.mjs); absent for a registrar without an API
//   keysPage      where a person makes the keys, and the procedure (SETUP.md#keys)
//   regions       where its API answers, when it answers per region: the regions it serves, said as
//                 such to the person (decision of 14/10/2026: Europe only, where that is the case)
//   guard         [{host, change, asks, passes}]: its API's host, what a change looks like there in
//                 words, raw calls the guardrail must ask before and reads it must let by (rule 5);
//                 none for a registrar without an API
//   drift         what the drift watch probes (hypervibe-watch, the maintainer's weekly watch of
//                 what the harness depends on, outside it): [{id, label, url, expect, note?,
//                 headers?, capture?}], each one call WITHOUT a key to the API the module drives (a
//                 host of its guard) and the HTTP statuses that prove the address still answers (a
//                 401 where the API wants a key); `capture`, a field of the answer worth watching
//                 ({from: "json", path, as} or {from: "header", name, as}). An id appears once
//                 across the dns, registrar and email modules and their facades: the watch keeps
//                 its baseline under it (tests/fixtures/drift.mjs checks a list). Required of a
//                 registrar with an API, none for one without; registration data, which the
//                 facade reads itself, is probed through registrar.mjs (DRIFT). Amended on
//                 20/10/2026, lot 8 step 8j (the author's decision of 16/10/2026: the watch probes the
//                 capabilities of lot 8 alone)
//   purchase      where a person buys a domain there, when the harness proposes one (/add-domain):
//                 {proposed: "default"|"swiss", pages: {<lang>: url}, why, prices?, handwork?};
//                 "default" is proposed to anyone without a domain (one module at most), "swiss"
//                 the alternative offered beside it when Switzerland is in the picture (one at
//                 most); `prices` only where indicative and safe to say, `handwork` a step done by
//                 hand there (amended on 15/10/2026, lot 8 step 8a: no registrar named in a skill)
//   manual        true for a registrar without an API (rule 6)
//   dashboard     a registrar without an API: the page of its dashboard where the person acts by
//                 hand (it has no keysPage, having no keys)
//   unsupported   {verb: procedure} for each optional verb it cannot do
//   notApplicable the common verbs that make no sense for a registrar

/** The facade's gestures, as the guardrail answers them (hooks/rules.mjs, rule 9 quater): at the
 *  registrar a change moves the whole domain, its site and its mail, so every verb asks but those
 *  that only read, and so does a verb the command line does not show. Every verb registrar.mjs
 *  answers is written here at least once, with its words: test-guard-coverage.mjs replays each one
 *  through the guardrail, and test-skills-guard.mjs each one a skill writes (amended on 15/10/2026,
 *  lot 8 step 7b). */
export const FACADE_GESTURES = Object.freeze({
  facade: "registrar.mjs",
  asks: Object.freeze([
    "set-name-servers example.fr a.ns.example.net b.ns.example.net",
    "put-record example.fr --provider p1",
    "put-record example.fr --replace",
    "delete-record example.fr r1",
    "redirect example.fr --to https://www.example.fr",
    "redirect example.fr --to https://www.example.fr --replace",
  ]),
  passes: Object.freeze([
    "providers",
    "detect app.example.fr",
    "procedure p1 keys",
    "check --provider p1",
    "name-servers example.fr",
    "records example.fr",
  ]),
});
