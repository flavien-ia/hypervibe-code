// index.mjs - The registrar module for Hostinger (scripts/registrar/contract.mjs): where a Hostinger
// domain points, read and changed through Hostinger's API (developers.hostinger.com), and ONE record
// in the zone Hostinger serves itself (decision D3).
//
// What the module knows of Hostinger, read in its OpenAPI specification and support pages on
// 14/10/2026:
//   - one Bearer token, with the WHOLE account's power (no scopes): it can also buy a domain on the
//     card on file or reset a zone. The guardrail asks before any call that is not a read;
//   - no endpoint names the account: `check` proves the token by the list of its domains;
//   - a nameserver change takes ns1 to ns4 (four at most), answers "Request accepted", and is read
//     back: what is not there yet is said pending;
//   - its zone has NO record identifiers: records are sets of one name and one type, a write
//     replaces the whole set unless `overwrite` is false (its default is true, so it is always
//     sent), and a deletion takes a name and a type. A record is named here by type, name and value.
//
// The bare domain's web redirection (decision of 20/11/2026: the European stack keeps a domain's
// zone at its registrar) is NOT driven here, and that is proved. Its calls were read at the source
// on 21/11/2026 in Hostinger's OpenAPI specification 3.4.2
// (https://developers.hostinger.com/openapi/openapi.json, section "Forwarding" of the group Domains:
// GET, PUT and DELETE /api/domains/v1/forwarding/{domain}, and its creation in /api/domains/v1/forwarding
// with {domain, redirect_type, redirect_url}). The real proof of the same day, on cocoprompt.fr (a
// zone served by Hostinger, ns1 and ns2.dns-parking.com, no address at the bare domain, no
// redirection), was refused by Hostinger for the only redirection this stack needs, the bare domain
// to its own www: "[Domains:2047] Domain and redirect url cannot be the same.." for cocoprompt.fr to
// https://www.cocoprompt.fr. Nothing was written (read back: no redirection, nameservers unchanged).
// So both verbs are declared unsupported, with that reason (SETUP.md#redirect), and no dead write is
// kept. The specification also says a forwarding moves a domain on other nameservers to Hostinger's
// and replaces the bare domain's A and AAAA: to remember if Hostinger ever lifts the limit.
//
// Recettes only: HYPERVIBE_HOSTINGER_API, a fake API on the loopback (anything else is ignored);
// with it, and only then, the token may come from HOSTINGER_API_TOKEN.

import { EXIT, ProviderError } from "../../../stack/contract.mjs";
import { nameServerList, sameNameServers } from "../../contract.mjs";
import { asRecord, fqdn, planRecords, recordKey, txtText } from "../../../dns/contract.mjs";

const API = "https://developers.hostinger.com";
const SETUP = "scripts/registrar/providers/hostinger/SETUP.md";
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;
/** The records this module writes in the zone: what a site needs; the rest by hand (#records). */
const WRITABLE = ["A", "AAAA", "CNAME", "TXT"];

export const meta = {
  capability: "registrar",
  provider: "hostinger",
  displayName: "Hostinger",
  /** HOSTINGER operations, UAB (IANA 1636), as the IANA list and the registries name it. */
  rdap: { ianaIds: [1636], names: [/hostinger/i] },
  /** Hostinger's own nameservers: ns1.dns-parking.com and their siblings. */
  servesZones: [/(^|\.)dns-parking\.com$/i],
  secret: { item: "HOSTINGER", field: "api_token", label: "the Hostinger API token" },
  keysPage: "https://hpanel.hostinger.com/api",
  /** The record types putRecord writes (contract, 20/11/2026). */
  writes: WRITABLE,
  /** Proposed to whoever has no domain yet (/add-domain, step 2). */
  purchase: {
    proposed: "default",
    pages: { fr: "https://www.hostinger.fr/achat-nom-de-domaine" },
    why: "French UI, support and billing, .fr supported, and a registrar the harness drives through its API",
    prices: ".fr about 6 to 10 EUR a year, .com about 10 to 15 EUR a year",
  },
  /** What the guardrail asks before at Hostinger (rule 5c of hooks/rules.mjs): any method but GET.
   *  Replayed by test-guard-coverage.mjs. */
  guard: [
    {
      host: "developers.hostinger.com",
      change: "a method other than GET: the domain's nameservers, or the records of the zone Hostinger keeps for it (the token can also buy a domain or reset a zone)",
      asks: [
        'curl -s -X PUT "https://developers.hostinger.com/api/domains/v1/portfolio/example.fr/nameservers" --data @-',
        'curl -s -X PUT "https://developers.hostinger.com/api/dns/v1/zones/example.fr" --data @-',
        'curl -s -X DELETE "https://developers.hostinger.com/api/dns/v1/zones/example.fr" --data @-',
      ],
      passes: [
        'curl -s "https://developers.hostinger.com/api/domains/v1/portfolio"',
        'curl -s "https://developers.hostinger.com/api/dns/v1/zones/example.fr"',
      ],
    },
  ],
  /** What the drift watch probes (hypervibe-watch, outside the harness): the API, without a key. */
  drift: [{ id: "hostinger", label: "Hostinger API v1", url: "https://developers.hostinger.com/api/domains/v1/portfolio", expect: [401] }],
  unsupported: {
    redirection: `${SETUP}#redirect`,
    setRedirection: `${SETUP}#redirect`,
  },
  notApplicable: ["inventory", "quotas", "snapshot", "remove", "rules", "subprocessor"],
};

let ctx = { credential: () => null, fetchImpl: fetch, base: API, loopback: false, envToken: null };

export function configure({ credential, fetchImpl, env = process.env } = {}) {
  const override = env.HYPERVIBE_HOSTINGER_API;
  const loopback = Boolean(override && LOOPBACK.test(override));
  ctx = {
    credential: credential ?? (() => null),
    fetchImpl: fetchImpl ?? fetch,
    base: loopback ? override : API,
    loopback,
    envToken: loopback ? env.HOSTINGER_API_TOKEN || null : null,
  };
}

/** The token: against a recette's loopback, from its environment; against Hostinger, where the
 *  harness keeps it (never the environment). */
function token() {
  const t = ctx.loopback ? ctx.envToken : ctx.credential();
  if (!t) throw new ProviderError(EXIT.NOT_CONFIGURED, "The Hostinger API token is not readable here.", { procedure: `${SETUP}#keys` });
  return t;
}

/** One call: {status, json}. A network failure throws: never "nothing there". */
async function call(method, path, payload) {
  const t = token();
  let res;
  try {
    res = await ctx.fetchImpl(`${ctx.base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${t}`, Accept: "application/json", ...(payload === undefined ? {} : { "Content-Type": "application/json" }) },
      body: payload === undefined ? undefined : JSON.stringify(payload),
      signal: AbortSignal.timeout(30000),
    });
  } catch (e) {
    throw new ProviderError(EXIT.ERROR, `Hostinger did not answer (${e.name === "TimeoutError" ? "timeout" : e.message}). Nothing can be concluded.`);
  }
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

/** Hostinger's own words for a refusal (they never carry the token). Always an error: "absent" is
 *  said only after the account's list of domains was read (rule 4), never from a 404 alone. A
 *  failure on Hostinger's side (5xx) is no refusal: said as such, nothing concluded, never the
 *  token's fault (its domains API answered 500 a whole morning while its DNS API worked, 20/10/2026). */
function refusal(step, r) {
  const said = r.json?.message ?? r.json?.error ?? `HTTP ${r.status}`;
  if (r.status >= 500) return new ProviderError(EXIT.ERROR, `Hostinger's API failed on its side (${step}, HTTP ${r.status}: ${said}). Nothing can be concluded, and the token is not in question: retry in a while.`, { step });
  const fields = r.json?.errors && typeof r.json.errors === "object" ? Object.values(r.json.errors).flat().join("; ") : "";
  const keys = r.status === 401;
  const busy = r.status === 429 ? " Hostinger limits the calls (90 a minute for the whole account): wait a minute, then retry." : "";
  return new ProviderError(EXIT.ERROR, `Hostinger refused (${step}): ${said}${fields ? ` (${fields})` : ""}.${keys ? " The token is refused (expired, revoked, or mistyped): make a new one." : ""}${busy}`, { step, ...(keys ? { procedure: `${SETUP}#keys` } : {}) });
}

/** The account's domains (the cheapest read there is, and the one that proves the token). */
async function portfolio() {
  const r = await call("GET", "/api/domains/v1/portfolio");
  if (r.status !== 200 || !Array.isArray(r.json)) throw refusal("check", r);
  return r.json;
}

export async function check() {
  const domains = await portfolio();
  // No endpoint names the account: the token's own, said as such.
  return { account: null, domains: domains.filter((d) => d?.domain).length };
}

/** A domain's nameservers as Hostinger holds them; 4 only once the account's list says it does
 *  not hold the domain (rule 4: a 404 alone could be a refusal). */
async function readNameServers(domain) {
  const r = await call("GET", `/api/domains/v1/portfolio/${encodeURIComponent(domain)}`);
  if (r.status === 404) {
    const held = (await portfolio()).some((d) => String(d?.domain ?? "").toLowerCase() === domain);
    if (!held) throw new ProviderError(EXIT.NOT_FOUND, `The Hostinger account does not hold ${domain}.`);
  }
  if (r.status !== 200 || !r.json || typeof r.json !== "object") throw refusal("read", r);
  const ns = r.json.name_servers && typeof r.json.name_servers === "object" ? r.json.name_servers : {};
  return Object.keys(ns)
    .filter((k) => /^ns\d+$/.test(k))
    .sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)))
    .map((k) => String(ns[k] ?? "").trim().toLowerCase().replace(/\.$/, ""))
    .filter(Boolean);
}

export async function nameServers(domain) {
  const list = await readNameServers(domain);
  const ours = list.filter((h) => meta.servesZones.some((re) => re.test(h)));
  return { nameServers: list, own: list.length && ours.length === list.length ? true : ours.length === 0 ? false : null };
}

/** Four nameservers at most at Hostinger (ns1 to ns4): more is refused before anything is sent. */
export async function setNameServers(domain, servers) {
  const list = nameServerList(servers);
  if (list.length > 4) throw new ProviderError(EXIT.ERROR, `Hostinger takes four nameservers at most, ${list.length} were given. Nothing was sent.`);
  const body = Object.fromEntries(list.map((host, i) => [`ns${i + 1}`, host]));
  const r = await call("PUT", `/api/domains/v1/portfolio/${encodeURIComponent(domain)}/nameservers`, body);
  if (r.status !== 200) throw refusal("update", r);
  const now = await readNameServers(domain);
  return { sent: list, nameServers: now, pending: !sameNameServers(now, list) };
}

// ── The zone Hostinger serves itself (decision D3) ─────────────────────────────
const relative = (name, domain) => {
  const n = fqdn(name);
  if (n === domain) return "@";
  if (!n.endsWith(`.${domain}`)) throw new ProviderError(EXIT.ERROR, `${n} is not a name of ${domain}. Nothing was sent.`);
  return n.slice(0, -(domain.length + 1));
};
const absolute = (name, domain) => (name === "@" || name === "" ? domain : `${fqdn(name)}.${domain}`);
/** A record's identifier where the zone gives none: type, name and value. */
const idOf = (r) => `${r.type}:${r.name}:${r.content}`;

async function zone(domain) {
  const r = await call("GET", `/api/dns/v1/zones/${encodeURIComponent(domain)}`);
  if (r.status !== 200 || !Array.isArray(r.json)) throw refusal("zone", r);
  const out = [];
  for (const set of r.json) {
    const type = String(set?.type ?? "").toUpperCase();
    const name = absolute(String(set?.name ?? "@"), domain);
    for (const one of set?.records ?? []) {
      const content = type === "TXT" ? txtText(one?.content) : type === "CNAME" ? fqdn(one?.content) : String(one?.content ?? "").trim();
      out.push({ id: idOf({ type, name, content }), type, name, content, ttl: set?.ttl, ...(one?.is_disabled ? { disabled: true } : {}) });
    }
  }
  return out;
}

export async function records(domain, filter = {}) {
  const all = await zone(domain);
  return all.filter((r) => (!filter.name || r.name === fqdn(filter.name)) && (!filter.type || r.type === String(filter.type).toUpperCase()));
}

/** One record, in Hostinger's form: a relative name, a CNAME's target with its final dot, a TXT as
 *  text (Hostinger quotes it itself). */
function asHostinger(r, domain) {
  return { name: relative(r.name, domain), type: r.type, ...(Number(r.ttl) > 0 ? { ttl: Number(r.ttl) } : {}), records: [{ content: r.type === "CNAME" ? `${fqdn(r.content)}.` : r.content }] };
}

export async function putRecord(domain, record, { replace = false } = {}) {
  const wanted = asRecord(record);
  if (!WRITABLE.includes(wanted.type)) throw new ProviderError(EXIT.UNSUPPORTED, `A ${wanted.type} record is added by hand at Hostinger (this module writes ${WRITABLE.join(", ")}). Nothing was sent.`, { procedure: `${SETUP}#records` });
  relative(wanted.name, domain);
  const plan = planRecords(await zone(domain), [wanted], { replace });
  if (plan.policies.length) throw new ProviderError(EXIT.ERROR, `${domain} already holds a ${plan.policies[0].existing.type} policy under ${plan.policies[0].existing.name} ("${plan.policies[0].existing.content}"): a second one would make both invalid. Nothing was sent.`, { policies: plan.policies });
  if (plan.conflicts.length) throw new ProviderError(EXIT.ERROR, `Records already answer ${wanted.name}: ${plan.conflicts.map((r) => `${r.type} ${r.content}`).join("; ")}. Nothing was sent (replace them only if they are the old site's).`, { conflicts: plan.conflicts });
  if (!plan.write.length && !plan.remove.length) return { written: { ...wanted, id: idOf(wanted) }, replaced: [], unchanged: true };
  // What else answers the name as an address goes first: every record of its name and type (the
  // zone deletes no less).
  const sets = [...new Map(plan.remove.map((r) => [`${r.type} ${r.name}`, r])).values()];
  for (const r of sets) {
    const d = await call("DELETE", `/api/dns/v1/zones/${encodeURIComponent(domain)}`, { filters: [{ name: relative(r.name, domain), type: r.type }] });
    if (d.status !== 200) throw refusal("remove", d);
  }
  // Then the record, appended to its set (overwrite false: the other values of the same name and
  // type stay), unless it is still there: already present and its set untouched.
  const still = !plan.write.length && !sets.some((s) => s.type === wanted.type && s.name === wanted.name);
  if (!still) {
    const w = await call("PUT", `/api/dns/v1/zones/${encodeURIComponent(domain)}`, { overwrite: false, zone: [asHostinger(wanted, domain)] });
    if (w.status !== 200) throw refusal("write", w);
  }
  const after = await zone(domain);
  const keys = new Set(after.map(recordKey));
  if (!keys.has(recordKey(wanted))) throw new ProviderError(EXIT.ERROR, `Hostinger answered, but ${wanted.type} ${wanted.name} does not read back.`);
  const stayed = plan.remove.filter((r) => keys.has(recordKey(r)));
  if (stayed.length) throw new ProviderError(EXIT.ERROR, `Hostinger answered, but what was to be replaced still reads back: ${stayed.map((r) => `${r.type} ${r.content}`).join("; ")}.`);
  return { written: { ...wanted, id: idOf(wanted) }, replaced: plan.remove };
}

/** One record, by the identifier `records` gave (type:name:value): the other values of its set are
 *  written back as they were, then the zone is read again. */
export async function deleteRecord(domain, id) {
  const all = await zone(domain);
  const target = all.find((r) => r.id === id);
  if (!target) return { deleted: false };
  const rest = all.filter((r) => r.type === target.type && r.name === target.name && r.id !== id);
  const path = `/api/dns/v1/zones/${encodeURIComponent(domain)}`;
  const r = rest.length
    ? await call("PUT", path, { overwrite: true, zone: [{ name: relative(target.name, domain), type: target.type, ...(Number(target.ttl) > 0 ? { ttl: Number(target.ttl) } : {}), records: rest.map((x) => ({ content: x.type === "CNAME" ? `${x.content}.` : x.content })) }] })
    : await call("DELETE", path, { filters: [{ name: relative(target.name, domain), type: target.type }] });
  if (r.status !== 200) throw refusal("remove", r);
  const after = await zone(domain);
  if (after.some((x) => x.id === id)) throw new ProviderError(EXIT.ERROR, `Hostinger answered, but the record ${id} still reads back.`);
  const lost = rest.filter((x) => !after.some((y) => y.id === x.id));
  if (lost.length) throw new ProviderError(EXIT.ERROR, `Hostinger answered, but values of the same name no longer read back: ${lost.map((x) => x.content).join("; ")}.`);
  return { deleted: true };
}

export async function requirements() {
  return { clis: [], secrets: [{ ...meta.secret, page: meta.keysPage, procedure: `${SETUP}#keys` }] };
}

export async function status() {
  try {
    return { signedIn: true, ...(await check()) };
  } catch (e) {
    // A closed vault says nothing of the key (rule 4, A13): it rises, never "not signed in".
    if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED) throw e;
    return { signedIn: false, reason: e.message, ...(e.procedure ? { procedure: e.procedure } : {}) };
  }
}
