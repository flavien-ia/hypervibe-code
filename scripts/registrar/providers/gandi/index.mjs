// index.mjs - The registrar module for Gandi (scripts/registrar/contract.mjs): where a Gandi domain
// points, read and changed through Gandi's API v5, and ONE record in its LiveDNS zone (decision D3).
//
// What the module knows of Gandi, read in its API reference and documentation, and in its answers
// to calls without a valid token, on 14/10/2026:
//   - a Personal Access Token (Bearer), made for ONE organisation, with a lifetime of 7 days to a
//     year; the older API key is deprecated and no longer issued;
//   - a token that is wrong, expired, revoked or short of a right gets the same 403: the refusal
//     says all four, never "make new keys" alone;
//   - a domain the account does not hold is told by the list of its domains (filtered by name):
//     an empty list after a read that worked, never a 403 or a 404 taken for it;
//   - a nameserver change answers 202 and is applied later: the list read back is said pending;
//   - LiveDNS records are sets of one name and one type ("rrsets", without identifiers), their
//     names relative, a TXT value quoted inside it, a TTL of 300 seconds at least.
//
// Recettes only: HYPERVIBE_GANDI_API, a fake API on the loopback (anything else is ignored); with
// it, and only then, the token may come from GANDI_API_TOKEN.

import { EXIT, ProviderError } from "../../../stack/contract.mjs";
import { nameServerList, redirectTarget, sameNameServers } from "../../contract.mjs";
import { ADDRESS_TYPES, asRecord, fqdn, planRecords, recordKey, txtText } from "../../../dns/contract.mjs";

const API = "https://api.gandi.net/v5";
const SETUP = "scripts/registrar/providers/gandi/SETUP.md";
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;
const WRITABLE = ["A", "AAAA", "CNAME", "TXT"];
const PAGE = 100;

export const meta = {
  capability: "registrar",
  provider: "gandi",
  displayName: "Gandi",
  /** Gandi SAS (IANA 81), as the IANA list and the registries name it (GANDI for a .fr). */
  rdap: { ianaIds: [81], names: [/\bgandi\b/i] },
  /** Gandi's own nameservers: ns-123-a.gandi.net (LiveDNS) and the other hosts of gandi.net. */
  servesZones: [/(^|\.)gandi\.net$/i],
  secret: { item: "GANDI", field: "api_token", label: "the Gandi personal access token" },
  keysPage: "https://admin.gandi.net/organizations/account/pat",
  /** The record types putRecord writes (contract, 20/11/2026). */
  writes: WRITABLE,
  /** What the guardrail asks before at Gandi (rule 5c of hooks/rules.mjs): any method but GET.
   *  Replayed by test-guard-coverage.mjs. */
  guard: [
    {
      host: "api.gandi.net",
      change: "a method other than GET: the domain's nameservers, or a record of the zone Gandi keeps for it",
      asks: [
        'curl -s -X PUT "https://api.gandi.net/v5/domain/domains/example.fr/nameservers" --data @-',
        'curl -s -X PUT "https://api.gandi.net/v5/livedns/domains/example.fr/records/www/CNAME" --data @-',
        'curl -s -X DELETE "https://api.gandi.net/v5/livedns/domains/example.fr/records/www/CNAME"',
        'curl -s -X POST "https://api.gandi.net/v5/domain/domains/example.fr/webredirs" --data @-',
        'curl -s "https://api.gandi.net/v5/livedns/domains/example.fr/records" --data @-',
      ],
      passes: [
        'curl -s "https://api.gandi.net/v5/organization/user-info"',
        'curl -s "https://api.gandi.net/v5/domain/domains/example.fr/nameservers"',
        'curl -s -G "https://api.gandi.net/v5/domain/domains" -d "per_page=100"',
      ],
    },
  ],
  /** What the drift watch probes (hypervibe-watch, outside the harness): the API, without a key. */
  drift: [{ id: "gandi", label: "Gandi API v5", url: "https://api.gandi.net/v5/organization/user-info", expect: [401] }],
  unsupported: {},
  notApplicable: ["inventory", "quotas", "snapshot", "remove", "rules", "subprocessor"],
};

let ctx = { credential: () => null, fetchImpl: fetch, base: API, loopback: false, envToken: null };

export function configure({ credential, fetchImpl, env = process.env } = {}) {
  const override = env.HYPERVIBE_GANDI_API;
  const loopback = Boolean(override && LOOPBACK.test(override));
  ctx = {
    credential: credential ?? (() => null),
    fetchImpl: fetchImpl ?? fetch,
    base: loopback ? `${override}/v5` : API,
    loopback,
    envToken: loopback ? env.GANDI_API_TOKEN || null : null,
  };
}

function token() {
  const t = ctx.loopback ? ctx.envToken : ctx.credential();
  if (!t) throw new ProviderError(EXIT.NOT_CONFIGURED, "The Gandi personal access token is not readable here.", { procedure: `${SETUP}#keys` });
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
    throw new ProviderError(EXIT.ERROR, `Gandi did not answer (${e.name === "TimeoutError" ? "timeout" : e.message}). Nothing can be concluded.`);
  }
  let json = null;
  const text = await res.text();
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

/** Gandi's own words for a refusal (they never carry the token). */
function refusal(step, r) {
  const said = String(r.json?.message ?? r.json?.cause ?? `HTTP ${r.status}`).replace(/\.$/, "");
  const detail = Array.isArray(r.json?.errors) ? r.json.errors.map((e) => `${e.name ?? ""} ${e.description ?? ""}`.trim()).join("; ") : "";
  if (r.status === 401 || r.status === 403) {
    return new ProviderError(EXIT.ERROR, `Gandi refused (${step}): ${said}. Gandi answers the same for a token that is wrong, expired, revoked, or short of the right to manage the domain's technical configuration: check its expiry and its rights, or make a new one.`, { step, procedure: `${SETUP}#keys` });
  }
  const busy = r.status === 429 ? " Gandi limits the calls (1,000 a minute from one address): wait a minute, then retry." : "";
  return new ProviderError(EXIT.ERROR, `Gandi refused (${step}): ${said}${detail ? ` (${detail})` : ""}.${busy}`, { step });
}

export async function check() {
  const me = await call("GET", "/organization/user-info");
  if (me.status === 200 && me.json?.username) return { account: me.json.username };
  // A token limited to some products may not read the user: the list of domains proves it too.
  const list = await call("GET", "/domain/domains?per_page=1");
  if (list.status !== 200 || !Array.isArray(list.json)) throw refusal("check", list.status === 200 ? me : list);
  return { account: null };
}

/** The account holds the domain: read in its list, filtered by name (rule 4). */
async function held(domain) {
  const r = await call("GET", `/domain/domains?fqdn=${encodeURIComponent(domain)}`);
  if (r.status !== 200 || !Array.isArray(r.json)) throw refusal("read", r);
  return r.json.some((d) => String(d?.fqdn ?? "").toLowerCase() === domain);
}

async function readNameServers(domain) {
  const r = await call("GET", `/domain/domains/${encodeURIComponent(domain)}/nameservers`);
  if (r.status !== 200 || !Array.isArray(r.json)) {
    if (!(await held(domain))) throw new ProviderError(EXIT.NOT_FOUND, `The Gandi account (the token's organisation) does not hold ${domain}.`);
    throw refusal("read", r);
  }
  return r.json.map((h) => String(h).trim().toLowerCase().replace(/\.$/, "")).filter(Boolean);
}

export async function nameServers(domain) {
  const list = await readNameServers(domain);
  // Whether Gandi serves the zone, in its own words: "livedns", "classic" or "premium_dns", else
  // "other" (nameservers elsewhere).
  const l = await call("GET", `/domain/domains/${encodeURIComponent(domain)}/livedns`);
  const current = l.status === 200 ? l.json?.current ?? null : null;
  const ours = list.filter((h) => meta.servesZones.some((re) => re.test(h)));
  const own = current === "other" ? false : current ? true : list.length && ours.length === list.length ? true : ours.length === 0 ? false : null;
  return { nameServers: list, own, ...(current ? { dns: current } : {}) };
}

export async function setNameServers(domain, servers) {
  const list = nameServerList(servers);
  const r = await call("PUT", `/domain/domains/${encodeURIComponent(domain)}/nameservers`, { nameservers: list });
  if (r.status !== 202 && r.status !== 200) {
    if ((r.status === 403 || r.status === 404) && !(await held(domain))) throw new ProviderError(EXIT.NOT_FOUND, `The Gandi account (the token's organisation) does not hold ${domain}.`);
    throw refusal("update", r);
  }
  const now = await readNameServers(domain);
  return { sent: list, nameServers: now, pending: !sameNameServers(now, list) };
}

// ── The LiveDNS zone (decision D3) ──────────────────────────────────────────────
const relative = (name, domain) => {
  const n = fqdn(name);
  if (n === domain) return "@";
  if (!n.endsWith(`.${domain}`)) throw new ProviderError(EXIT.ERROR, `${n} is not a name of ${domain}. Nothing was sent.`);
  return n.slice(0, -(domain.length + 1));
};
const absolute = (name, domain) => (name === "@" || name === "" ? domain : `${fqdn(name)}.${domain}`);
const idOf = (r) => `${r.type}:${r.name}:${r.content}`;
const valueOf = (r) => (r.type === "TXT" ? `"${txtText(r.content).replace(/(["\\])/g, "\\$1")}"` : r.type === "CNAME" ? `${fqdn(r.content)}.` : r.content);
const fromValue = (type, v) => (type === "TXT" ? txtText(v) : type === "CNAME" ? fqdn(v) : String(v ?? "").trim());

/** Every rrset of the zone, page after page (rule 3: a page past the end is empty). */
async function rrsets(domain) {
  const out = [];
  for (let page = 1; page <= 100; page += 1) {
    const r = await call("GET", `/livedns/domains/${encodeURIComponent(domain)}/records?per_page=${PAGE}&page=${page}`);
    if (r.status !== 200 || !Array.isArray(r.json)) throw refusal("zone", r);
    out.push(...r.json);
    if (r.json.length < PAGE) return out;
  }
  throw new ProviderError(EXIT.ERROR, `The zone of ${domain}: more pages than this module reads.`);
}

async function zone(domain) {
  const out = [];
  for (const s of await rrsets(domain)) {
    const type = String(s?.rrset_type ?? "").toUpperCase();
    const name = absolute(String(s?.rrset_name ?? "@"), domain);
    for (const v of s?.rrset_values ?? []) {
      const content = fromValue(type, v);
      out.push({ id: idOf({ type, name, content }), type, name, content, ...(Number(s.rrset_ttl) > 0 ? { ttl: Number(s.rrset_ttl) } : {}) });
    }
  }
  return out;
}

export async function records(domain, filter = {}) {
  const all = await zone(domain);
  return all.filter((r) => (!filter.name || r.name === fqdn(filter.name)) && (!filter.type || r.type === String(filter.type).toUpperCase()));
}

/** Writes an rrset's values as they must now be (PUT replaces it), or removes it when none remain. */
async function writeSet(domain, name, type, values, ttl) {
  const path = `/livedns/domains/${encodeURIComponent(domain)}/records/${encodeURIComponent(relative(name, domain))}/${type}`;
  const r = values.length ? await call("PUT", path, { rrset_values: values, rrset_ttl: Math.max(300, Number(ttl) || 10800) }) : await call("DELETE", path);
  if (![200, 201, 204].includes(r.status)) throw refusal(values.length ? "write" : "remove", r);
}

export async function putRecord(domain, record, { replace = false } = {}) {
  const wanted = asRecord(record);
  if (!WRITABLE.includes(wanted.type)) throw new ProviderError(EXIT.UNSUPPORTED, `A ${wanted.type} record is added by hand at Gandi (this module writes ${WRITABLE.join(", ")}). Nothing was sent.`, { procedure: `${SETUP}#records` });
  relative(wanted.name, domain);
  const have = await zone(domain);
  const plan = planRecords(have, [wanted], { replace });
  if (plan.policies.length) throw new ProviderError(EXIT.ERROR, `${domain} already holds a policy under ${plan.policies[0].existing.name} ("${plan.policies[0].existing.content}"): a second one would make both invalid. Nothing was sent.`, { policies: plan.policies });
  if (plan.conflicts.length) throw new ProviderError(EXIT.ERROR, `Records already answer ${wanted.name}: ${plan.conflicts.map((r) => `${r.type} ${r.content}`).join("; ")}. Nothing was sent (replace them only if they are the old site's).`, { conflicts: plan.conflicts });
  if (!plan.write.length && !plan.remove.length) return { written: { ...wanted, id: idOf(wanted) }, replaced: [], unchanged: true };
  // Each rrset touched is written once, as it must now be: what is replaced leaves, the record joins
  // its own set, the other values of a set stay.
  const removeKeys = new Set(plan.remove.map(recordKey));
  const sets = new Map();
  for (const r of [...plan.remove, wanted]) sets.set(`${r.type} ${r.name}`, { type: r.type, name: r.name });
  for (const { type, name } of sets.values()) {
    const current = have.filter((x) => x.type === type && x.name === name);
    const kept = current.filter((x) => !removeKeys.has(recordKey(x)));
    const values = [...kept, ...(type === wanted.type && name === wanted.name && !kept.some((x) => recordKey(x) === recordKey(wanted)) ? [wanted] : [])];
    await writeSet(domain, name, type, values.map((x) => valueOf({ type, content: x.content })), current[0]?.ttl ?? wanted.ttl);
  }
  const after = await zone(domain);
  const keys = new Set(after.map(recordKey));
  if (!keys.has(recordKey(wanted))) throw new ProviderError(EXIT.ERROR, `Gandi answered, but ${wanted.type} ${wanted.name} does not read back.`);
  const stayed = plan.remove.filter((r) => keys.has(recordKey(r)));
  if (stayed.length) throw new ProviderError(EXIT.ERROR, `Gandi answered, but what was to be replaced still reads back: ${stayed.map((r) => `${r.type} ${r.content}`).join("; ")}.`);
  return { written: { ...wanted, id: idOf(wanted) }, replaced: plan.remove };
}

export async function deleteRecord(domain, id) {
  const all = await zone(domain);
  const target = all.find((r) => r.id === id);
  if (!target) return { deleted: false };
  const rest = all.filter((r) => r.type === target.type && r.name === target.name && r.id !== id);
  await writeSet(domain, target.name, target.type, rest.map((x) => valueOf(x)), target.ttl);
  const after = await zone(domain);
  if (after.some((x) => x.id === id)) throw new ProviderError(EXIT.ERROR, `Gandi answered, but the record ${id} still reads back.`);
  const lost = rest.filter((x) => !after.some((y) => y.id === x.id));
  if (lost.length) throw new ProviderError(EXIT.ERROR, `Gandi answered, but values of the same name no longer read back: ${lost.map((x) => x.content).join("; ")}.`);
  return { deleted: true };
}

// ── The bare domain sent to its `www` (decision of 20/11/2026) ─────────────────────────────
// Gandi's web redirections, read at the source on 20/11/2026 (https://api.gandi.net/docs/domains/,
// "Web redirections"): GET and POST /domain/domains/{domain}/webredirs, GET, PATCH and DELETE
// /domain/domains/{domain}/webredirs/{host}; a redirection is {host, type: "http301" | "http302" |
// "cloak", url, protocol: "http" | "https" | "httpsonly"}, and `override: true` lets Gandi replace
// the DNS record the host already has. To read again on an account (SETUP.md#redirect): what
// "https" serves on the bare domain, and how long its certificate takes.
const sameAddress = (a, b) => String(a ?? "").replace(/\/+$/, "").toLowerCase() === String(b ?? "").replace(/\/+$/, "").toLowerCase();

async function readRedirection(domain) {
  const r = await call("GET", `/domain/domains/${encodeURIComponent(domain)}/webredirs/${encodeURIComponent(domain)}`);
  if (r.status === 404) return null;
  if (r.status !== 200 || typeof r.json?.url !== "string") throw refusal("redirection", r);
  return { id: String(r.json.host ?? domain), to: r.json.url, permanent: r.json.type === "http301", protocol: r.json.protocol ?? null };
}

export async function redirection(domain) {
  const now = await readRedirection(domain);
  return now ? { id: now.id, to: now.to, permanent: now.permanent } : null;
}

/** A permanent redirection (301) of the bare domain, answered in http and https. */
export async function setRedirection(domain, { to, replace = false } = {}) {
  const target = redirectTarget(domain, to);
  const bare = await readRedirection(domain);
  if (bare && bare.permanent && sameAddress(bare.to, target)) return { redirection: { id: bare.id, to: bare.to, permanent: true }, replaced: [], created: false, unchanged: true };
  // A redirection of the bare domain that goes elsewhere is never replaced without the caller's
  // word (decision of the author, 21/11/2026): named, like a parking page.
  const elsewhere = bare && !sameAddress(bare.to, target) ? { id: bare.id, to: bare.to, permanent: bare.permanent } : null;
  if (elsewhere && !replace) throw new ProviderError(EXIT.ERROR, `${domain} is already redirected to ${elsewhere.to}. Nothing was sent (replace it only if the person says so).`, { conflicts: [{ type: "redirection", name: domain, content: elsewhere.to, id: elsewhere.id }], redirection: elsewhere, procedure: `${SETUP}#redirect` });
  // What answers the bare domain as an address today: named, and replaced only when the caller
  // says so (Gandi then writes the record of its own redirection over it: `override`).
  const addresses = bare ? [] : (await zone(domain)).filter((r) => r.name === domain && ADDRESS_TYPES.includes(r.type));
  if (addresses.length && !replace) throw new ProviderError(EXIT.ERROR, `${domain} already answers as an address: ${addresses.map((r) => `${r.type} ${r.content}`).join("; ")}. Nothing was sent (replace them only if they are a parking page or the old site's).`, { conflicts: addresses, procedure: `${SETUP}#redirect` });
  const body = { type: "http301", url: target, protocol: "https", override: addresses.length > 0 };
  const sent = bare
    ? await call("PATCH", `/domain/domains/${encodeURIComponent(domain)}/webredirs/${encodeURIComponent(domain)}`, body)
    : await call("POST", `/domain/domains/${encodeURIComponent(domain)}/webredirs`, { host: domain, ...body });
  if (![200, 201, 202].includes(sent.status)) throw refusal("redirection", sent);
  const now = await readRedirection(domain);
  if (!now || !now.permanent || !sameAddress(now.to, target)) throw new ProviderError(EXIT.ERROR, `Gandi answered, but the redirection of ${domain} to ${target} does not read back.`);
  return { redirection: { id: now.id, to: now.to, permanent: true }, replaced: addresses, created: !bare, ...(elsewhere ? { replacedRedirection: elsewhere } : {}) };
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
