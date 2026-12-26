// index.mjs - The dns module for a stack WITHOUT a zone host: each domain's zone stays where it
// is, at its registrar (decision of the author, 20/11/2026).
//
// The European stack named the default stack's zone host for its domain names, an American
// company, for the DNS records alone. Moving a zone to a European host costs about 61 EUR a year
// and per domain at the one studied (NOTE-DNS-EURO, 19/11/2026), and takes a nameserver switch.
// The author's question was whether the zone could simply stay at the registrar. It can: this module
// serves no zone itself. Every verb finds the domain's registrar (its public registration data,
// scripts/registrar/registrar.mjs detect), opens that registrar's module with its keys, and has IT
// read and write the zone it already serves. Nothing switches: no nameserver to change, no record
// to carry, no DNSSEC to turn off, nothing to pay.
//
// What a registrar's zone cannot do shapes the rest:
//   - it cannot point a BARE domain at a name (no alias there, meta.apexCname "unsupported"). So a
//     site lives on `www.<domain>`, which is a plain CNAME, and the bare domain is sent to it by the
//     registrar's own web redirection (the registrar contract's `setRedirection`). A CNAME asked at
//     the apex is refused here, with the section that says so;
//   - it routes no address to a mailbox, puts no proxy in front of a site and offers no robot
//     check: those verbs answer "not supported", each with what to do instead (meta.unsupported);
//   - a registrar's module writes the types it says (meta.writes: A, AAAA, CNAME, TXT today), one
//     record a call. A list that holds another type is refused BEFORE anything is written;
//   - a registrar without an API, one this harness ships no module for, or keys not filed yet: the
//     records are written by hand. The refusal then carries the whole list (`byHand`), ready to
//     copy, and the caller checks them in public DNS.
//
// A zone is named by where it is: {id: "<registrar>:<apex>", name: <apex>, account: <registrar>}.
// The registrar is detected once for a domain, then read from the zone's identifier.
//
// Where a European zone host would plug in later (not written: NOTE-DNS-EURO): a module of its own
// beside this one (scripts/dns/providers/<host>/), chosen in the machine's manifest instead of
// `registrar`. Nothing here would change.

import { EXIT, ProviderError } from "../../../stack/contract.mjs";
import { ADDRESS_TYPES, DOMAIN, asRecord, fqdn, planRecords, recordKey } from "../../contract.mjs";

const SETUP = "scripts/dns/providers/registrar/SETUP.md";

export const meta = {
  capability: "dns",
  provider: "registrar",
  displayName: "the domain's registrar",
  /** This module serves no zone: it has the domain's registrar do it (dns contract, 20/11/2026).
   *  A module that delegates holds no account, no key, no nameserver, no API of its own. */
  delegates: "registrar",
  secret: null,
  keyRights: [],
  servesZones: [],
  /** No alias at a registrar: a bare domain cannot point at a name (rule 5). */
  apexCname: "unsupported",
  /** A site's main address in such a stack: `www.<domain>`, the bare domain redirected to it. */
  siteName: "www",
  forwardingMx: [],
  guard: [],
  drift: [],
  /** Nothing of its own: the zone comes with the domain, at its registrar's price. */
  costs: null,
  unsupported: {
    forwarding: `${SETUP}#mail`,
    enableForwarding: `${SETUP}#mail`,
    destinations: `${SETUP}#mail`,
    addDestination: `${SETUP}#mail`,
    forwardingRules: `${SETUP}#mail`,
    addForwardingRule: `${SETUP}#mail`,
    removeForwardingRule: `${SETUP}#mail`,
    catchAll: `${SETUP}#mail`,
    deleteZone: `${SETUP}#zones`,
    zones: `${SETUP}#zones`,
    aiCrawlers: `${SETUP}#ai-crawlers`,
  },
  notApplicable: ["inventory", "snapshot", "remove"],
};

let ctx = { env: process.env, fetchImpl: undefined, registrar: null };

/** `registrar`: recettes only, {detect, openRegistrar} in place of the registrar facade's. */
export function configure({ fetchImpl, env = process.env, registrar = null } = {}) {
  ctx = { env, fetchImpl, registrar };
}

async function facade() {
  return ctx.registrar ?? (await import("../../../registrar/registrar.mjs"));
}

/** The list a person copies when the registrar is not driven: type, name, value, as written. */
const byHandList = (records) => (records ?? []).map(asRecord).map((r) => ({ type: r.type, name: r.name, content: r.content, ...(r.priority !== undefined ? { priority: r.priority } : {}) }));

/** A refusal that sends the records to the person's hands: code 6, the section, the list. */
function byHand(message, procedure, extra = {}) {
  return new ProviderError(EXIT.UNSUPPORTED, message, { procedure, byHand: true, ...extra });
}

/** The registrar's module for a zone identifier ("<registrar>:<apex>"). */
async function opened(zone) {
  const [provider, apex] = String(zone?.id ?? "").split(":");
  if (!provider || !DOMAIN.test(apex ?? "")) throw new ProviderError(EXIT.ERROR, `Not a zone of this stack: "${zone?.id ?? ""}" (a domain's zone is named by its registrar and its domain).`);
  const f = await facade();
  const r = await f.openRegistrar({ provider, env: ctx.env, ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}) });
  return { apex, provider: r.provider, displayName: r.displayName, module: r.module };
}

/** No account of its own: each domain is at its registrar (rule 2 has nothing to guess here). */
export async function account() {
  return { id: "registrar", name: null };
}

/** The zone of `domain`, at its registrar. null never: a domain that is registered has a zone
 *  somewhere; what cannot be driven is refused with what to do by hand (code 6), what cannot be
 *  read is an error (rule 1). */
export async function zoneOf(domain) {
  const name = fqdn(domain);
  const f = await facade();
  const found = await f.detect(name, { env: ctx.env });
  if (!found.provider) {
    throw byHand(`${found.registered} is registered at ${found.registrar?.name ?? "a registrar its registration data does not name"}, which this harness does not drive: its records are written by hand, in that registrar's dashboard.`, `${SETUP}#by-hand`, { registrar: found.registrar, apex: found.registered });
  }
  const r = await f.openRegistrar({ provider: found.provider, env: ctx.env, ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}) });
  if (typeof r.module.records !== "function" || typeof r.module.putRecord !== "function") {
    throw byHand(`${r.displayName} does not let the harness write in the zone it serves: its records are written by hand, in its dashboard.`, r.module.meta.unsupported?.putRecord ?? `${SETUP}#by-hand`, { registrar: { name: r.displayName }, apex: found.registered });
  }
  let ns;
  try {
    ns = await r.module.nameServers(found.registered);
  } catch (e) {
    // Keys not filed yet (7): the same list by hand is offered beside the way to file them.
    if (e instanceof ProviderError && e.code === EXIT.NOT_CONFIGURED) e.apex = found.registered;
    throw e;
  }
  if (ns.own === false) {
    throw new ProviderError(EXIT.ERROR, `The nameservers of ${found.registered} are not ${r.displayName}'s (${ns.nameServers.join(", ")}): its zone is served elsewhere, and a record written at ${r.displayName} would answer nothing. Nothing was written.`, { procedure: `${SETUP}#served-elsewhere`, nameServers: ns.nameServers });
  }
  return { id: `${r.provider}:${found.registered}`, name: found.registered, status: "active", nameServers: ns.nameServers, account: r.provider };
}

/** Never created: the zone of a registered domain exists, at its registrar. */
export async function createZone(apex) {
  const zone = await zoneOf(apex);
  if (zone.name !== fqdn(apex)) throw new ProviderError(EXIT.ERROR, `${fqdn(apex)} is a name of ${zone.name}: its zone is that domain's, at its registrar.`);
  return { zone, created: false };
}

export async function records(zone, filter = {}) {
  const z = await opened(zone);
  return z.module.records(z.apex, filter);
}

export async function putRecords(zone, wanted, { replace = false } = {}) {
  const z = await opened(zone);
  const want = (wanted ?? []).map(asRecord);
  for (const r of want) {
    if (r.name !== z.apex && !r.name.endsWith(`.${z.apex}`)) throw new ProviderError(EXIT.ERROR, `${r.name} is not a name of ${z.apex}. Nothing was written.`);
  }
  // Rule 5: a bare domain cannot be a CNAME at a registrar. Said with what to do instead.
  const apexCname = want.find((r) => r.type === "CNAME" && r.name === z.apex);
  if (apexCname) {
    throw new ProviderError(EXIT.UNSUPPORTED, `${z.apex} itself cannot point at a name (${apexCname.content}) in a zone a registrar serves. In this stack the site answers www.${z.apex}, and the bare domain is redirected to it. Nothing was written.`, { procedure: `${SETUP}#bare-domain`, record: apexCname });
  }
  // What the registrar's module does not write is refused BEFORE the first record is sent.
  const writes = z.module.meta.writes ?? [];
  const foreign = want.filter((r) => !writes.includes(r.type));
  if (foreign.length) {
    throw byHand(`${z.displayName}'s module writes ${writes.join(", ") || "no record"}: ${[...new Set(foreign.map((r) => r.type))].join(", ")} ${foreign.length > 1 ? "records are" : "record is"} added by hand, in its dashboard. Nothing was written.`, z.module.meta.unsupported?.putRecord ?? `scripts/registrar/providers/${z.provider}/SETUP.md#records`, { records: byHandList(foreign), apex: z.apex });
  }
  // The whole plan first (rule 6), on one reading of the zone: nothing is written while a record
  // conflicts or would double a policy.
  const have = (await z.module.records(z.apex)).map(asRecord);
  const plan = planRecords(have, want, { replace });
  if (plan.policies.length) {
    throw new ProviderError(EXIT.ERROR, `${plan.policies[0].existing.name} already holds a policy ("${plan.policies[0].existing.content}"): a second one would make both invalid. Nothing was written.`, { policies: plan.policies });
  }
  if (plan.conflicts.length) {
    throw new ProviderError(EXIT.ERROR, `Records already answer the names written: ${plan.conflicts.map((r) => `${r.type} ${r.name} ${r.content}`).join("; ")}. Nothing was written (replace them only if they are the old site's).`, { conflicts: plan.conflicts });
  }
  const written = [];
  const removed = [];
  for (const r of plan.write) {
    try {
      const out = await z.module.putRecord(z.apex, r, { replace });
      removed.push(...(out.replaced ?? []));
      written.push({ ...r, ...(out.written?.id ? { id: String(out.written.id) } : {}) });
    } catch (e) {
      // Half-way: what was written and removed before the refusal is said with it (rule 4).
      if (e instanceof ProviderError) Object.assign(e, { record: r, written, removed: [...removed, ...(e.removed ?? [])] });
      throw e;
    }
  }
  // Read back, whole (rule 4).
  const after = new Set((await z.module.records(z.apex)).map(recordKey));
  const lost = want.filter((r) => !after.has(recordKey(r)));
  if (lost.length) throw new ProviderError(EXIT.ERROR, `${z.displayName} answered, but these do not read back: ${lost.map((r) => `${r.type} ${r.name}`).join("; ")}.`, { lost, written, removed });
  const unchanged = plan.unchanged.map((r) => ({ ...r, id: have.find((x) => recordKey(x) === recordKey(r))?.id }));
  return { written, removed, unchanged };
}

export async function deleteRecord(zone, id) {
  const z = await opened(zone);
  if (typeof z.module.deleteRecord !== "function") throw byHand(`${z.displayName} does not let the harness remove a record of its zone: by hand, in its dashboard.`, z.module.meta.unsupported?.deleteRecord ?? `${SETUP}#by-hand`);
  return z.module.deleteRecord(z.apex, String(id));
}

// ── common verbs ─────────────────────────────────────────────────────────────
/** Nothing to prepare before a domain is connected: the registrar's key is asked then, for the
 *  registrar that domain is at (/add-domain), never at /start-hypervibe-code. */
export async function requirements() {
  return { clis: [], secrets: [], delegates: "registrar", note: "No zone host in this stack: a domain's records are written at its registrar, whose key is asked when the domain is connected.", setup: SETUP };
}

export async function status() {
  return { signedIn: true, account: null, delegates: "registrar", missing: [], untried: [], note: "No zone host in this stack: each domain's zone stays at its registrar. Nothing to sign in to here." };
}

export async function quotas() {
  return { delegates: "registrar", limits: [], note: "A registrar's own limits apply to its zone (its dashboard says them)." };
}

export async function rules() {
  return {
    lines: [
      "- **DNS**: this project's stack has no zone host. The domain's zone stays at its registrar: nothing is switched, and the records are written there (`scripts/dns/dns.mjs put`, which finds the registrar by itself).",
      "- **The site answers `www.<domain>`**, and the bare domain is redirected to it by the registrar's web redirection (`scripts/registrar/registrar.mjs redirect`) where the registrar allows it (some refuse it: the bare domain then does not answer): a registrar's zone cannot point a bare domain at a name. Never write a CNAME at the bare domain.",
      "- **No routing of addresses, no proxy, no robot check** from the DNS side in this stack: a mailbox at the domain is opened at a mail provider (the registrar's, as a rule).",
    ],
  };
}

/** No entry: a registrar that only answers DNS queries for a domain is no subprocessor of the
 *  project's own (decision C20), and this module routes nobody's mail. */
export async function subprocessor() {
  return { key: null, entry: null, routedOnly: true };
}

/** What a person needs beside a refusal `byHand`: the list, ready to copy. */
export const copyList = byHandList;
/** The address types, for callers that tell a site's records from the rest. */
export const SITE_TYPES = ADDRESS_TYPES;
