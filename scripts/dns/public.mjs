// public.mjs - What a domain's PUBLIC DNS says, read through public resolvers (DNS over HTTPS):
// what the domain carries before its nameservers move (the corrective 3.4.11), the zone a name
// belongs to and who serves it (lot 8, decision D3), whether a record written has propagated.
// Nothing here knows a zone host nor holds a key: the dns facade and the modules build on it.
//
// Two resolvers, the second a fallback: Google's and NextDNS's, which answer the same JSON. A
// recette points them to a fake on the loopback (HYPERVIBE_DOH_URL); anything else is ignored.
// A question no resolver answered is UNREAD, never "nothing there" (rule 1 of the contract):
// NXDOMAIN is an answer (the name does not exist), a timeout is not.

import { randomBytes } from "node:crypto";
import { fqdn, recordKey, txtText } from "./contract.mjs";
import { COMMON_NAMES, DKIM_SELECTORS, MAIL_NAMES } from "./known-names.mjs";

export { COMMON_NAMES, DKIM_SELECTORS, MAIL_NAMES };

const RESOLVERS = Object.freeze(["https://dns.google/resolve", "https://dns.nextdns.io/dns-query"]);
/** What the drift watch probes for public DNS (hypervibe-watch, outside the harness; lot 8 step
 *  8j): each resolver, asked as ask() asks, about a name that does not move. */
export const DRIFT = Object.freeze(
  [
    ["doh-google", "Public DNS (Google)", RESOLVERS[0]],
    ["doh-nextdns", "Public DNS (NextDNS)", RESOLVERS[1]],
  ].map(([id, label, base]) =>
    Object.freeze({
      id,
      label,
      url: `${base}?name=example.com&type=NS`,
      headers: { accept: "application/dns-json" },
      expect: [200],
      capture: [{ from: "json", path: "Status", as: "dnsStatus" }],
    }),
  ),
);
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;
const TYPES = Object.freeze({ 1: "A", 2: "NS", 5: "CNAME", 6: "SOA", 15: "MX", 16: "TXT", 28: "AAAA", 43: "DS", 257: "CAA" });

/** Where DNS is read: the public resolvers, or a recette's fake on the loopback. */
export function resolvers(env = process.env) {
  return env.HYPERVIBE_DOH_URL && LOOPBACK.test(env.HYPERVIBE_DOH_URL) ? [`${env.HYPERVIBE_DOH_URL}/resolve`] : [...RESOLVERS];
}

/** One answer line as a record. */
function asRecord(a, name) {
  const type = TYPES[a.type] ?? String(a.type);
  const data = String(a.data ?? "").trim();
  if (type === "MX") {
    const [priority, ...target] = data.split(/\s+/);
    return { name: fqdn(name), type, priority: Number(priority), content: fqdn(target.join(" ")), ttl: a.TTL };
  }
  if (type === "TXT") return { name: fqdn(name), type, content: txtText(data), ttl: a.TTL };
  if (type === "CNAME" || type === "NS") return { name: fqdn(name), type, content: fqdn(data), ttl: a.TTL };
  return { name: fqdn(name), type, content: data, ttl: a.TTL };
}

/** Whether `owner` is `name` itself or one of its parents: the only zones a name can fall under. */
function above(owner, name) {
  const o = fqdn(owner);
  const n = fqdn(name);
  return o !== "" && (o === n || n.endsWith(`.${o}`));
}

/** One question to ONE resolver: {ok, status, records, authority}, or {ok: false} when it did not
 *  answer. `records` are those of the name asked (a CNAME at that name kept as the CNAME);
 *  `authority` the zone the resolver says the name falls under (its SOA's owner), when said, and
 *  only when that owner is the name or one of its parents: asked about a name that is an alias, a
 *  resolver follows the alias and gives the SOA of its TARGET's zone (www.monsite.fr, an alias of a
 *  host's name, was taken for a name of the host's zone: final review, 20/10/2026). NXDOMAIN
 *  (status 3) is an answer: no records. `cd`: DNSSEC checking disabled (cd=1), for the reads that
 *  locate a zone and its signing, which a domain whose DNSSEC is broken must still answer (a
 *  resolver that validates answers it SERVFAIL, and nothing could be diagnosed nor repaired). */
async function askAt(base, name, type, timeoutMs, cd = false) {
  try {
    const res = await fetch(`${base}?name=${encodeURIComponent(name)}&type=${type}${cd ? "&cd=1" : ""}`, { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { ok: false };
    const json = await res.json();
    if (json.Status !== 0 && json.Status !== 3) return { ok: false };
    const answers = (json.Answer ?? []).filter((a) => fqdn(a.name) === fqdn(name));
    const cname = type !== "CNAME" ? answers.find((a) => a.type === 5) : null;
    const pick = cname ? [cname] : answers.filter((a) => (TYPES[a.type] ?? "") === type);
    const soa = [...(json.Answer ?? []), ...(json.Authority ?? [])].find((a) => a.type === 6 && above(a.name, name));
    return {
      ok: true,
      status: json.Status,
      records: pick.map((a) => asRecord(a, name)).filter((r) => r.content !== ""),
      authority: soa ? fqdn(soa.name) : null,
    };
  } catch {
    return { ok: false };
  }
}

/** One public DNS question, to the first resolver that answers: {ok, status, records, authority} or
 *  {ok: false} when none did. `cd`: see askAt. */
export async function ask(name, type, { env = process.env, timeoutMs = 15000, cd = false } = {}) {
  for (const base of resolvers(env)) {
    const r = await askAt(base, name, type, timeoutMs, cd);
    if (r.ok) return r;
  }
  return { ok: false };
}

/** The same question to EVERY resolver, where an absence counts only once all of them say it: a
 *  record any of them answers is the name's. A resolver may keep a name's absence in its cache for
 *  the zone's negative TTL after the name was made: on 20/10/2026 (lot 8, step 8l), one of Google's
 *  caches answered NXDOMAIN, survey after survey, for a record its other caches and NextDNS already
 *  served, and what the survey misses is lost when the nameservers move. {ok: false} when no
 *  resolver answered, and when one did not while none of the others found anything: the silent one
 *  may hold what they lack, and an absence said by fewer than all of them is no absence (final
 *  review, 20/10/2026: one resolver's absence decided as soon as the other failed). */
export async function askEverywhere(name, type, { env = process.env, timeoutMs = 15000, cd = false } = {}) {
  const answers = await Promise.all(resolvers(env).map((base) => askAt(base, name, type, timeoutMs, cd)));
  const read = answers.filter((a) => a.ok);
  if (!read.length) return { ok: false };
  const found = read.filter((a) => a.records.length);
  if (!found.length) return read.length === answers.length ? read[0] : { ok: false };
  return { ...found[0], records: [...new Map(found.flatMap((a) => a.records).map((r) => [recordKey(r), r])).values()] };
}

/** The zone a name belongs to, and the nameservers that serve it: {ok, apex, nameServers} or
 *  {ok: false, error}. Read from the SOA public DNS gives for the name (the zone cut), then the
 *  apex's NS. A subdomain answers its parent's zone, unless it is delegated apart. A name that is
 *  an alias (a CNAME) is never a zone's apex, and the SOA a resolver gives for it is its target's
 *  zone (askAt leaves that one out): its zone is read at its parent. Both reads with DNSSEC checking
 *  disabled (cd), so that a domain whose DNSSEC is broken can still be located. */
export async function zoneCut(name, { env = process.env } = {}) {
  const asked = fqdn(name);
  const soa = await ask(asked, "SOA", { env, cd: true });
  if (!soa.ok) return { ok: false, error: `Public DNS could not be read for ${name}.` };
  if (!soa.authority && soa.records.some((r) => r.type === "CNAME")) {
    const parent = asked.split(".").slice(1).join(".");
    if (parent.includes(".")) return zoneCut(parent, { env });
  }
  const apex = soa.authority ?? (soa.records.some((r) => r.type === "SOA") ? asked : null);
  if (!apex) return { ok: false, error: `Public DNS names no zone for ${name}: the domain may not be registered, or its nameservers do not answer.` };
  const ns = await ask(apex, "NS", { env, cd: true });
  if (!ns.ok) return { ok: false, error: `The nameservers of ${apex} could not be read.` };
  return { ok: true, apex, nameServers: ns.records.filter((r) => r.type === "NS").map((r) => r.content).sort() };
}

/** Whether the registry signs a registered domain's delegation (DNSSEC): {ok, signed, ds} or
 *  {ok: false, error}. Its DS records live at the parent zone and stay there when the nameservers
 *  move: a domain switched to a zone that does not hold the matching key stops answering every
 *  resolver that validates (lot 8, step 5b). Unread is never "not signed". Asked of EVERY resolver
 *  (askEverywhere), DNSSEC checking disabled: a DS one of them still sees is the delegation's (a
 *  resolver may keep the absence of a DS just made, or the DS of a signing just turned off, and
 *  "not signed" let the nameservers move: final review, 20/10/2026). */
export async function delegationSigning(apex, { env = process.env } = {}) {
  const r = await askEverywhere(apex, "DS", { env, cd: true });
  if (!r.ok) return { ok: false, error: `Whether ${apex} is signed (DNSSEC) could not be read in public DNS.` };
  const ds = r.records.filter((x) => x.type === "DS").map((x) => x.content);
  return { ok: true, signed: ds.length > 0, ds };
}

/** Who serves a zone, among modules that declare the nameserver hosts they assign
 *  (meta.servesZones): the first whose patterns match every nameserver, else null.
 *  @param {string[]} nameServers
 *  @param {{provider: string, capability: string, meta: {servesZones?: RegExp[]}}[]} candidates */
export function servedBy(nameServers, candidates) {
  if (!nameServers?.length) return null;
  return candidates.find(({ meta }) => (meta?.servesZones ?? []).length && nameServers.every((ns) => meta.servesZones.some((re) => re.test(ns)))) ?? null;
}

/** `fn` over `items`, `limit` at a time, the results in the items' order. */
async function inBatches(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** What the domain's current DNS carries: {ok, wildcard, mail, names, dkimFound, unread}.
 *  - mail: the MX, every TXT of the domain itself (SPF, verifications), the DMARC record, the
 *    DKIM keys under the selectors above, and the names mail clients look up;
 *  - names: the other common names (www excepted: the site's own records come from the host),
 *    left out when they only answer what any name answers (a wildcard, usually a parking).
 *  A null MX (`0 .`, "this domain takes no mail") is not a mail server. Each question goes to every
 *  resolver (askEverywhere): one resolver's absence is not the name's. */
export async function survey(domain, { env = process.env } = {}) {
  const unread = [];
  const mail = [];
  const names = [];
  const asked = async ([name, type]) => {
    const r = await askEverywhere(name, type, { env });
    if (!r.ok) unread.push(`${type} ${name}`);
    return r.ok ? r.records : null;
  };
  const head = await inBatches([[domain, "MX"], [domain, "TXT"], [`_dmarc.${domain}`, "TXT"]], 3, asked);
  for (const records of head) mail.push(...(records ?? []));
  const dkim = await inBatches(DKIM_SELECTORS.map((s) => [`${s}._domainkey.${domain}`, "TXT"]), 8, asked);
  const dkimFound = DKIM_SELECTORS.filter((_, i) => dkim[i]?.length);
  for (const records of dkim) mail.push(...(records ?? []));
  const probe = await ask(`hv-${randomBytes(6).toString("hex")}.${domain}`, "A", { env });
  if (!probe.ok) unread.push(`A *.${domain}`);
  const wildcard = Boolean(probe.ok && probe.records.length);
  const all = [...MAIL_NAMES, ...COMMON_NAMES];
  const v4 = await inBatches(all.map((n) => [`${n}.${domain}`, "A"]), 8, asked);
  // A name that is a CNAME has no AAAA of its own: asked only for the others.
  const v6 = await inBatches(all.map((n, i) => (v4[i] && !v4[i].some((x) => x.type === "CNAME") ? [`${n}.${domain}`, "AAAA"] : null)), 8, (q) => (q ? asked(q) : []));
  all.forEach((n, i) => (MAIL_NAMES.includes(n) ? mail : names).push(...(v4[i] ?? []), ...(v6[i] ?? [])));
  // Under a wildcard, a name that answers like any other name is the wildcard: not the domain's own.
  const fromWildcard = (r) => wildcard && probe.records.some((p) => p.type === r.type && p.content === r.content);
  const dedupe = (list) => [...new Map(list.map((r) => [recordKey(r), r])).values()];
  return {
    ok: unread.length === 0,
    wildcard,
    mail: dedupe(mail.filter((r) => !(MAIL_NAMES.some((n) => r.name === `${n}.${domain}`) && fromWildcard(r)))),
    names: dedupe(names.filter((r) => !fromWildcard(r))),
    dkimFound,
    unread,
  };
}

/** Does public DNS answer this record yet? {ok, seen, answers} or {ok: false}: `seen` when one of
 *  the answers for its name and type is the record (recordKey), what the resolver answered beside. */
export async function propagated(record, { env = process.env } = {}) {
  const r = await ask(record.name, String(record.type).toUpperCase(), { env });
  if (!r.ok) return { ok: false };
  const want = recordKey(record);
  return { ok: true, seen: r.records.some((x) => recordKey(x) === want), answers: r.records };
}
