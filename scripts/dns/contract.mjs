// contract.mjs - The dns capability: the zone that serves a domain, its records, and the routing of
// its addresses.
//
// FROZEN on 20/10/2026 (lot 8 of docs/conception-stack-modulaire.md, step 8k), today's provider
// having passed on a real account, in reading (step 2, 14/10/2026). Drafted on 14/10/2026 (step 1)
// from the inventories and the three reviews of the lot (_outils/lot8/ of the working copy) and
// from the corrective 3.4.11 / 2.4.10, which carried the gravest of their defects into the
// published versions: a zone created empty before a nameserver switch, Email Routing enabled over
// real mailboxes. Amended before it froze, each time with its module and its recette: the
// guardrail's gestures (7b), one signing key per selector (8d, the corrective 3.4.13), the privacy
// registry entry the module words and the facade writes while its routing carries the mail (8i,
// decision C20), what the drift watch probes (8j). Amended on 20/11/2026 by a decision of the author
// (the European stack has NO zone host: a domain's zone stays at its registrar): a module may
// DELEGATE to the domain's registrar (meta.delegates, the module `registrar`), holding no account,
// no key, no nameserver and no price of its own; the facade answers one verb more, `apex-redirect`
// (the bare domain's redirection to its `www`, read on the web without a key). No verb of the
// management plane, no rule and no list of record types moved.
//
// Frozen means: a verb, a rule or a list below changes here only by a decision written in the
// plan, with every module and the recette moved in the same change. The recette holds the frozen
// lists (test-dns-contract.mjs, "the contract is the frozen one"): a verb added in passing makes it
// fail. The writing trials on a real zone (step 8l, with the author's word) change it the same way.
// What a provider cannot do is never a reason to change the contract: it answers "not supported",
// with its procedure (code 6).
//
// The ZONE HOST is where a domain's records live once its nameservers point there: today's is the
// stack's default (scripts/stack/contract.mjs). It is not the REGISTRAR, where the domain was bought and whose nameservers say who
// serves it (scripts/registrar/contract.mjs), nor the email SENDER (scripts/email/contract.mjs),
// which asks for records and verifies a domain. A registrar may serve a zone too: what a person
// does there by hand, or what the registrar's own module writes (lot 8, decision D3).
//
// What depends on no provider lives in the facade (scripts/dns/dns.mjs) and in public.mjs: reading
// a domain's public DNS (what it carries before a switch, the zone cut a name belongs to, whether a
// change has propagated), and carrying what a domain carries into a new zone before its switch.
//
// Eight rules every provider keeps, because they are what the harness promises. Each one closes
// defects of the reviews (their numbers: S solo, A administrator, C collaborator).
//   1. "Absent" (code 4) only after a lookup that succeeded. A zone, a record, a routing setting
//      that could not be read is unknown, never "none": a false "no zone" makes a skill create a
//      twin of a zone, or send a person back to /add-domain for nothing (S6, A13).
//   2. The account is never guessed. The module acts on the account the stack manifest records
//      (its `accountId` option), else on the key's only account; a key that sees several accounts
//      and none recorded is refused, with the list (S5, A4, C7).
//   3. Every list is read page after page; a failed page fails the read, never a shorter list
//      (S10, S34, A17).
//   4. Every write is read back and compared. A record written and not read back as asked, a
//      routing setting that does not read as enabled: an error, never "done" (S10, A3, S25, A15).
//   5. Records are written as the site's host returns them: their type, their name, their value.
//      An apex that must be a CNAME is flattened by a zone host that can (meta.apexCname), refused
//      with its procedure by one that cannot (S9, A1, A2).
//   6. Nothing that carries a domain's mail or its verifications is lost or doubled. What conflicts
//      under the name written (an A, an AAAA, a CNAME) goes only when the caller asks for it; a
//      second SPF, a second DMARC, or a second DKIM key under one selector is never added beside
//      the first (S23; the DKIM key since the corrective 3.4.13); the routing of
//      addresses is never enabled over mail servers of another provider (the corrective, A15).
//   7. Destruction only on a named request: a zone, a record, a routing rule are removed by their
//      identifier, read back gone. Deleting a project shows what it leaves and keeps it unless the
//      person names it (lot 8, decision D2).
//   8. A secret never travels in clear: the key is read by the facade where the harness keeps it
//      (scripts/dns/credentials.mjs) and handed to the module in-process, never on a command line
//      nor in the conversation; a routing destination is an address, never a secret.
//
// Errors are thrown as ProviderError (scripts/stack/contract.mjs): 4 absent, 6 unsupported (with
// its manual procedure), 7 not set up, 1 anything else, 2 and 3 a closed vault.

/** A domain name as the harness takes it: lower case, labels of letters, digits and dashes,
 *  a final dot dropped, never a scheme, a path nor "www." added by habit. */
export const DOMAIN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** What the harness writes or reads as records. */
export const RECORD_TYPES = Object.freeze(["A", "AAAA", "CNAME", "MX", "TXT", "CAA", "SRV", "NS"]);

/** The types that cannot share a name with a CNAME, and that one name holds only once as the
 *  address of a site (rule 6): a site's records replace these when the caller asks for it. */
export const ADDRESS_TYPES = Object.freeze(["A", "AAAA", "CNAME"]);

/** The manifest kinds of what the dns capability writes for a project: its zone, the records it
 *  wrote (by identifier, lot 8 D2: shown by /delete-project, kept unless named), a routing rule. */
export const MANIFEST_KINDS = Object.freeze({ zone: "dns-zone", record: "dns-record", route: "email-route" });

/** A name as written in a zone: lower case, no final dot. */
export const fqdn = (name) => String(name ?? "").trim().toLowerCase().replace(/\.$/, "");

/** A domain typed by a person, as the harness takes it: the scheme, a path, a port and a final dot
 *  dropped, lower case. `www.` is KEPT: whether it is the name meant or a habit is the caller's
 *  question (S8), never decided here. null when what is left is not a domain name. */
export function normaliseDomain(typed) {
  let s = String(typed ?? "").trim().toLowerCase();
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "").replace(/\.$/, "");
  return DOMAIN.test(s) ? s : null;
}

/** The value of a TXT record as text: its quoted strings joined (a long DKIM key comes in several),
 *  or as given. */
export function txtText(data) {
  const s = String(data ?? "").trim();
  if (!s.startsWith('"')) return s;
  const parts = [...s.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\(.)/g, "$1"));
  return parts.length ? parts.join("") : s;
}

/** One record as compared between two readings (public DNS, a zone): type, name, priority for an
 *  MX, and the value as text. */
export function recordKey(r) {
  const type = String(r?.type ?? "").toUpperCase();
  const content = type === "TXT" ? txtText(r.content) : type === "MX" || type === "CNAME" || type === "NS" ? fqdn(r.content) : String(r?.content ?? "").trim().toLowerCase();
  return `${type} ${fqdn(r?.name)} ${type === "MX" ? `${Number(r.priority)} ` : ""}${content}`;
}

/** What a policy record is, by its value: "spf", "dmarc", or "dkim" (a signing key under its
 *  selector, `<selector>._domainkey.<domain>`), else null. A name holds one of each at most (rule
 *  6): a second DKIM key of another value under one selector leaves the signature to chance (the
 *  corrective 3.4.13; amended on 17/10/2026, lot 8 step 8d). */
export function policyOf(r) {
  if (String(r?.type ?? "").toUpperCase() !== "TXT") return null;
  const text = txtText(r.content);
  if (/^v=spf1\b/i.test(text)) return "spf";
  if (/^v=DMARC1\b/i.test(text)) return "dmarc";
  if (/\._domainkey\./i.test(fqdn(r?.name)) && /(^|;)\s*(?:v=DKIM1|k=[a-z0-9]+|p=)/i.test(text)) return "dkim";
  return null;
}

/** How a policy record is named to a person. */
export const policyLabel = (r) => ({ spf: "an SPF record", dmarc: "a DMARC record", dkim: "a DKIM key" })[policyOf(r)] ?? "a record";

/** A record as compared and written: its type in capitals, its name as written in a zone. */
export const asRecord = (r) => ({ ...r, type: String(r?.type ?? "").toUpperCase(), name: fqdn(r?.name), content: String(r?.content ?? "").trim() });

/** What putRecords does, decided here once for every provider (rules 5 and 6), from the records the
 *  zone holds and the records wanted:
 *    write      wanted, and not there yet
 *    unchanged  wanted, and already there with that value
 *    remove     what else answers a name written as an address (ADDRESS_TYPES), or what shares a
 *               name with a CNAME written, when `replace` asks for it. A CNAME at the zone's apex
 *               (`apex`) is served flattened, as an address (rule 5): it shares the apex with the
 *               zone's mail and verifications, and clashes only with the apex's other addresses
 *    conflicts  the same, when `replace` does not: the call is then refused, naming them
 *    policies   a wanted SPF, DMARC or DKIM key whose name already holds one of another value:
 *               always refused (S23), whatever `replace` says; merging two policies, or choosing
 *               between two keys, is the person's call
 *  A module executes the plan (remove, then write), then reads the zone back (rule 4).
 *  @param {DnsRecord[]} existing  @param {DnsRecord[]} wanted  @param {{replace?: boolean, apex?: string}} [opts] */
export function planRecords(existing, wanted, { replace = false, apex = null } = {}) {
  const have = (existing ?? []).map(asRecord);
  const want = (wanted ?? []).map(asRecord);
  const wantedKeys = new Set(want.map(recordKey));
  const haveKeys = new Set(have.map(recordKey));
  const write = [];
  const unchanged = [];
  for (const r of want) (haveKeys.has(recordKey(r)) ? unchanged : write).push(r);
  const addressNames = new Set(want.filter((r) => ADDRESS_TYPES.includes(r.type)).map((r) => r.name));
  const top = apex ? fqdn(apex) : null;
  const cnameNames = new Set(want.filter((r) => r.type === "CNAME" && r.name !== top).map((r) => r.name));
  const clash = have.filter((x) => !wantedKeys.has(recordKey(x)) && ((addressNames.has(x.name) && ADDRESS_TYPES.includes(x.type)) || cnameNames.has(x.name)));
  const policies = [];
  for (const r of write) {
    const kind = policyOf(r);
    if (!kind) continue;
    const first = have.find((x) => x.name === r.name && policyOf(x) === kind) ?? want.find((x) => x !== r && x.name === r.name && policyOf(x) === kind && recordKey(x) !== recordKey(r));
    if (first) policies.push({ record: r, existing: first });
  }
  return { write, unchanged, remove: replace ? clash : [], conflicts: replace ? [] : clash, policies };
}

/**
 * @typedef {{id: string, name: string, status: string, nameServers: string[], account?: string|null}} Zone
 *   name: the zone's apex; status: "active" once the domain's nameservers point to it, "pending"
 *   before, as the provider says it otherwise; nameServers: the ones the provider assigned, READ.
 * @typedef {{id?: string, type: string, name: string, content: string, ttl?: number,
 *   priority?: number, proxied?: boolean}} DnsRecord
 *   name: the full name (fqdn above); content: the value as the provider takes it.
 * @typedef {{enabled: boolean, status: string|null, mx: string[], foreignMx: string[], inferredFrom?: string, catchAll?: string|null, catchAllUnread?: string}} Forwarding
 *   mx: the zone's mail servers; foreignMx: those that are not the routing's own (rule 6);
 *   inferredFrom: "mx" when the key may not read the routing's settings and `enabled` is read in
 *   the zone's mail servers instead (status then null), said with the procedure;
 *   catchAll: the mailbox the domain's catch-all forwards to, null when it is off, read on its own
 *   entry; catchAllUnread instead when that read failed, never taken for "off" (rule 4): a person
 *   who leaves may still receive all the domain's unnamed mail (H4).
 * @typedef {{readable: boolean, proxied: Object<string, boolean>, carried: boolean,
 *   policies: Object<string, string|boolean|null>|null, findings: {family: string, severity: string,
 *   what: string}[], procedure: string}} AiCrawlers
 *   proxied: each of the site's names that has an address in the zone, and whether its traffic goes
 *   through the zone host; carried: at least one does (only then do the host's settings act on the
 *   site); policies: the host's own settings, in its words; readable false (policies null) when the
 *   key may not read them, never a guess.
 */

/** The management plane of a zone host. Every provider implements all of `required`; an optional
 *  verb its provider cannot do is declared in meta.unsupported with its manual procedure. */
export const MANAGEMENT = Object.freeze({
  capability: "dns",
  required: [
    // account(): {id: string, name: string|null}
    //   The account the gestures are made on (rule 2), read once.
    "account",

    // zoneOf(domain: string): Zone|null
    //   The zone of the account that serves `domain`: the zone named like it, else the one named
    //   like its longest parent (a subdomain's zone is its parent's). null only after a lookup that
    //   succeeded (rule 1); several zones of that name on the account: an error, never a choice.
    "zoneOf",

    // createZone(apex: string): {zone: Zone, created: boolean}
    //   Found or created on the account, its nameservers read. A zone the API creates starts
    //   EMPTY (no scan of what the domain carries): carrying the existing records is the facade's
    //   (dns.mjs carry), before any switch.
    "createZone",

    // records(zone: Zone, filter?: {name?: string, type?: string}): DnsRecord[]
    //   Every page (rule 3).
    "records",

    // putRecords(zone: Zone, records: DnsRecord[], opts?: {replace?: boolean}): {written: DnsRecord[],
    //   removed: DnsRecord[], unchanged: DnsRecord[]}
    //   Each record as given (rule 5). A record already there, same value: unchanged. Under a name
    //   written as an address (ADDRESS_TYPES), what else answers that name as an address is
    //   removed first when `replace` says so, else the call is refused, naming it (rule 6). A
    //   second SPF or DMARC under one name: refused, naming the first (rule 6). Everything read
    //   back after the writes (rule 4).
    "putRecords",

    // deleteRecord(zone: Zone, id: string): {deleted: boolean}
    //   One record, by its identifier, read back gone (rule 7). One already gone: deleted false.
    "deleteRecord",
  ],
  optional: [
    // The routing of a domain's addresses to existing mailboxes (Email Routing today):
    // forwarding(zone): Forwarding
    // enableForwarding(zone): {enabled: true, already: boolean}
    //   Refused, nothing changed, while the zone has mail servers that are not the routing's own
    //   (rule 6: they would be taken over); read back enabled (rule 4).
    // destinations(): {email: string, verified: boolean}[]   the account's verified mailboxes
    // addDestination(email): {email, verified: boolean}      the provider writes to it to verify it
    // forwardingRules(zone): {id, from, to, enabled}[]       every page (rule 3)
    // addForwardingRule(zone, {from, to}): {id, from, to}    refused while `to` is not read back
    //   verified (S25, A16); read back
    // removeForwardingRule(zone, id): {removed: boolean}     by its identifier (rule 7)
    // catchAll(zone, {to}|null): {to: string|null}           the address that takes what no rule
    //   names, through the provider's own entry for it (S26, A17); null turns it off
    "forwarding",
    "enableForwarding",
    "destinations",
    "addDestination",
    "forwardingRules",
    "addForwardingRule",
    "removeForwardingRule",
    "catchAll",

    // deleteZone(zone: Zone, opts: {confirm: string}): {deleted: boolean}
    //   Only on a named request (rule 7): `confirm` is the zone's exact name. A zone carries a
    //   domain's mail as much as its site: /delete-project never removes one by itself (D2).
    "deleteZone",

    // zones(): Zone[]
    //   Every zone of the account, every page (rule 3): what a project's deletion looks through for
    //   the records that point at the project and the rules that forward to it.
    "zones",

    // aiCrawlers(zone: Zone, opts?: {names?: string[]}): AiCrawlers
    //   Whether the zone host's own firewall turns AI robots away from the site, READ ONLY: the
    //   setting changes in the host's dashboard, by the person, never through the harness. `names`:
    //   the site's names (the apex and www by default). A zone host without such a setting declares
    //   it in meta.unsupported, with what to check instead.
    "aiCrawlers",
  ],
});

// The common verbs of scripts/stack/contract.mjs, as a zone host answers them:
//   requirements  the key the gestures need, and what it must be allowed (zones, records, routing)
//   status        the key answers or not, on which account, and what its trial reads reached
//                 (a key that only says it is active proves nothing of its permissions: A38)
//   quotas        what the account's plan allows (zones, records per zone), dated
//   rules         lines for the CLAUDE.md of a project with a domain
//   subprocessor  {key, entry, routedOnly}: the privacy registry entry, worded whole by the module
//                 (lot 8, step 8i). The zone host answers the site's visitors' DNS queries and,
//                 while its routing is on, carries the mail sent to the domain's addresses: it is a
//                 subprocessor only while it carries that mail (decision C20 of 16/10/2026), and the
//                 facade writes its entry for such a domain alone (dns.mjs subprocessor --apply
//                 --domain <d>), read at the zone host when the key allows, in public DNS otherwise
// and three the FACADE carries for every module (a module lists them in meta.notApplicable):
//   inventory     the project's zone, the records it wrote and its routing rules, from the
//                 manifest (MANIFEST_KINDS), each read by its identifier
//   snapshot      the records of the project's zone, for /save-project
//   remove        deleteRecord, removeForwardingRule, deleteZone: on a named request only (rule 7)
//
// A module also carries, in its meta:
//   secret        the account's key: a vault item and its field, environment names (each harness
//                 reads it where it keeps it, scripts/dns/credentials.mjs)
//   keyRights     what the key must be allowed, in the provider's own words, for /start-hypervibe-code's
//                 procedure and for status() to check (S38: one description, held by the module)
//   servesZones   patterns of the nameserver hosts it assigns: who serves a domain, read in its
//                 public NS (the facade's `serves`)
//   apexCname     "flattened" where it serves a CNAME at the apex as an address, "unsupported"
//                 otherwise (rule 5)
//   forwardingMx  patterns of its routing's own mail servers (rule 6)
//   guard         its API's host and what the guardrail asks before there (hooks/rules.mjs, rule
//                 5b): [{host, change, asks, passes}], the change said in words, raw calls the
//                 guardrail must ask before and reads it must let by, replayed by
//                 test-guard-coverage.mjs (amended on 15/10/2026, lot 8 step 7b)
//   drift         what the drift watch probes (hypervibe-watch, the maintainer's weekly watch of
//                 what the harness depends on, outside it): [{id, label, url, expect, note?,
//                 headers?, capture?}], each one call WITHOUT a key to the API the module drives (a
//                 host of its guard) and the HTTP statuses that prove the address still answers (a
//                 401 where the API wants a key); `capture`, a field of the answer worth watching
//                 ({from: "json", path, as} or {from: "header", name, as}). An id appears once
//                 across the dns, registrar and email modules and their facades: the watch keeps
//                 its baseline under it (tests/fixtures/drift.mjs checks a list). Required of a
//                 module with an API; the public resolvers the facade reads itself are probed
//                 through public.mjs (DRIFT). Amended on 20/10/2026, lot 8 step 8j (the author's
//                 decision of 16/10/2026: the watch probes the capabilities of lot 8 alone)
//   costs         (scripts/stack/contract.mjs)
//   delegates     "registrar" for a module that serves no zone itself and has each domain's
//                 registrar do it (20/11/2026): its `secret` and `costs` are null, its `keyRights`,
//                 `servesZones`, `guard` and `drift` empty (the registrar's module carries its own),
//                 its `apexCname` "unsupported", and its `siteName` says where a site lives then
//                 ("www": the bare domain is redirected to it by the registrar). A zone there is
//                 {id: "<registrar>:<apex>"}; what the registrar cannot be driven to write is
//                 refused with the list to copy by hand (`byHand`, code 6)
//   unsupported   {verb: procedure} for each optional verb it cannot do
//   notApplicable the common verbs the facade carries for it

/** The facade's gestures, as the guardrail answers them (hooks/rules.mjs, rule 9 quater). What
 *  removes what answers a name asks: a record, a routing rule, the zone, a put that replaces, the
 *  catch-all turned off (the mail of every address no rule names then bounces); so does a verb the
 *  command line does not show. Every other verb reads, adds or keeps what is there, and passes.
 *  Every verb dns.mjs answers is written here at least once, with its words: test-guard-coverage.mjs
 *  replays each one through the guardrail, and test-skills-guard.mjs each one a skill writes
 *  (amended on 15/10/2026, lot 8 step 7b). */
export const FACADE_GESTURES = Object.freeze({
  facade: "dns.mjs",
  asks: Object.freeze([
    "delete-record example.fr r1",
    "delete-zone example.fr --confirm example.fr",
    "remove-route example.fr r1",
    "put example.fr --replace",
    "forwarding catch-all example.fr --off",
  ]),
  passes: Object.freeze([
    "providers",
    "requirements",
    "status",
    "quotas",
    "rules",
    "subprocessor",
    "subprocessor --apply --domain example.fr",
    "account",
    "account --set acc1",
    "cut app.example.fr",
    "apex-redirect example.fr",
    "relay example.fr",
    "zone example.fr",
    "zones",
    "create-zone example.fr",
    "records example.fr",
    "put example.fr",
    "carry example.fr --copy",
    "forwarding status example.fr",
    "forwarding enable example.fr",
    "forwarding rules example.fr",
    "forwarding add example.fr --from contact@example.fr --to moi@example.net",
    "forwarding catch-all example.fr --to moi@example.net",
    "destinations",
    "destinations --add moi@example.net",
    "ai-crawlers example.fr",
    "inventory",
    "snapshot example.fr",
  ]),
});
