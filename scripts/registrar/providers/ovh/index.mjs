// index.mjs - The registrar module for OVH (scripts/registrar/contract.mjs): where an OVH domain
// points, read and changed through OVH's API v1.
//
// Every call is signed in THIS process, with the three keys the facade hands over (read where the
// harness keeps them: scripts/registrar/credentials.mjs): none ever goes on a command line. Until
// the corrective 3.4.11 the sub-skill gave the consumer key to curl as an argument, readable in the
// list of the machine's processes, and signed with `sha1sum`, which macOS does not ship (outside
// review of 3.4.10). The signature: "$1$" + sha1(secret+consumer+method+url+body+time), the time
// read from the API itself (/auth/time), as OVH documents it.
//
// OVH Europe only (decision of 14/10/2026): an account of OVHcloud Canada or United States has an
// API of its own, which this module does not reach, and says so.
//
// Recettes only: HYPERVIBE_OVH_API, a fake API on the loopback (anything else is ignored); with it,
// and only then, the keys may come from OVH_APP_KEY, OVH_APP_SECRET and OVH_CONSUMER_KEY.
//
// The zone OVH serves itself (decision of 20/11/2026: the European stack keeps a domain's zone at
// its registrar, and OVH is the most common French one). Its calls were read at the source on
// 20/11/2026, in OVH's public API schema (https://eu.api.ovh.com/1.0/domain.json, no key):
//   GET    /domain/zone/{zone}/record?fieldType=&subDomain=   the identifiers
//   GET    /domain/zone/{zone}/record/{id}                    {id, fieldType, subDomain, target, ttl}
//   POST   /domain/zone/{zone}/record                         {fieldType, subDomain, target, ttl}
//   DELETE /domain/zone/{zone}/record/{id}
//   POST   /domain/zone/{zone}/refresh                        what was changed is applied
//   GET    /domain/zone/{zone}/redirection, .../{id}          {id, subDomain, target, type}
//   POST   /domain/zone/{zone}/redirection                    {subDomain, target, type}
//   PUT    /domain/zone/{zone}/redirection/{id}               {target, type}
// The schema says the paths and the fields, not how a value is written. To read again on an
// account, marked in SETUP.md#records: a TXT's target between quotes, a CNAME's with its final
// dot, the bare domain as an empty subDomain, and what a redirection does to the addresses the bare
// domain already answers.

import { createHash } from "node:crypto";
import { EXIT, ProviderError } from "../../../stack/contract.mjs";
import { nameServerList, redirectTarget } from "../../contract.mjs";
import { ADDRESS_TYPES, asRecord, fqdn, planRecords, recordKey, txtText } from "../../../dns/contract.mjs";

const API = "https://eu.api.ovh.com/1.0";
const SETUP = "scripts/registrar/providers/ovh/SETUP.md";
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;
/** What putRecord writes. OVH files a domain's policies under types of its own (SPF, DKIM, DMARC),
 *  served as TXT: they are READ as TXT, so that a second one is never added beside the first. */
const WRITABLE = ["A", "AAAA", "CNAME", "TXT"];
const TXT_KINDS = ["TXT", "SPF", "DKIM", "DMARC"];

export const meta = {
  capability: "registrar",
  provider: "ovh",
  displayName: "OVHcloud",
  /** OVH SAS, IANA 433, as its domains' registration data names it. */
  rdap: { ianaIds: [433], names: [/\bovh\b/i] },
  /** OVH's own nameservers (dns13.ovh.net, ns13.ovh.net and their siblings). */
  servesZones: [/(^|\.)ovh\.net$/i],
  secret: { item: "OVH", fields: { app: "app_key", secret: "app_secret", consumer: "consumer_key" }, label: "the OVH API keys" },
  // DELETE on the zone only (a record, a redirection): never on the domain itself.
  keysPage: "https://api.ovh.com/createToken/?GET=/me&GET=/domain&GET=/domain/*&PUT=/domain/*&POST=/domain/*&DELETE=/domain/zone/*",
  regions: ["eu"],
  writes: WRITABLE,
  /** What the guardrail asks before at OVH (rule 5c of hooks/rules.mjs): any method but GET. The
   *  other OVH addresses the rule keeps are no module's (their reasons in hooks/rules.mjs). Replayed
   *  by test-guard-coverage.mjs. */
  guard: [
    {
      host: "eu.api.ovh.com",
      change: "a signed call whose method is not GET: the domain's nameservers, its type made external then the list updated; a record of the zone OVH serves, or the bare domain's redirection (in this module's process: the facade's set-name-servers, put-record, delete-record, redirect)",
      asks: [
        'curl -s -X PUT "https://eu.api.ovh.com/1.0/domain/example.fr" --data @-',
        'curl -s -X POST "https://eu.api.ovh.com/1.0/domain/example.fr/nameServers/update" --data @-',
        'curl -s -X DELETE "https://eu.api.ovh.com/1.0/domain/zone/example.fr/record/1"',
        'curl -s -X POST "https://eu.api.ovh.com/1.0/domain/zone/example.fr/record" --data @-',
        'curl -s -X POST "https://eu.api.ovh.com/1.0/domain/zone/example.fr/redirection" --data @-',
        'curl -s -X POST "https://eu.api.ovh.com/1.0/domain/zone/example.fr/refresh"',
      ],
      passes: [
        'curl -s "https://eu.api.ovh.com/1.0/auth/time"',
        'curl -s "https://eu.api.ovh.com/1.0/me"',
        'curl -s "https://eu.api.ovh.com/1.0/domain/example.fr/nameServer"',
      ],
    },
  ],
  /** What the drift watch probes (hypervibe-watch, outside the harness): the API, without a key. */
  drift: [{ id: "ovh", label: "OVH API 1.0", url: "https://eu.api.ovh.com/1.0/auth/time", expect: [200] }],
  unsupported: {},
  notApplicable: ["inventory", "quotas", "snapshot", "remove", "rules", "subprocessor"],
};

let ctx = { credential: () => null, fetchImpl: fetch, base: API, loopback: false, envKeys: null };

export function configure({ credential, fetchImpl, env = process.env } = {}) {
  const override = env.HYPERVIBE_OVH_API;
  const loopback = Boolean(override && LOOPBACK.test(override));
  ctx = {
    credential: credential ?? (() => null),
    fetchImpl: fetchImpl ?? fetch,
    base: loopback ? `${override}/1.0` : API,
    loopback,
    envKeys: loopback && env.OVH_APP_KEY && env.OVH_APP_SECRET && env.OVH_CONSUMER_KEY ? { app: env.OVH_APP_KEY, secret: env.OVH_APP_SECRET, consumer: env.OVH_CONSUMER_KEY } : null,
  };
}

/** The keys: against a recette's loopback, from its environment and never the vault (nothing a
 *  recette does reaches the person's vault); against OVH, where the harness keeps them. */
function keys() {
  const k = ctx.loopback ? ctx.envKeys : ctx.credential();
  if (!k?.app || !k?.secret || !k?.consumer) throw new ProviderError(EXIT.NOT_CONFIGURED, "The OVH keys are not readable here.", { procedure: `${SETUP}#keys` });
  return k;
}

/** OVH's signature of one call. */
export function signature({ secret, consumer }, method, url, body, time) {
  return `$1$${createHash("sha1").update(`${secret}+${consumer}+${method}+${url}+${body}+${time}`).digest("hex")}`;
}

/** One signed call: {status, json, text}. A network failure throws: never "nothing there". */
async function call(method, path, payload) {
  const k = keys();
  const url = `${ctx.base}${path}`;
  const body = payload === undefined ? "" : JSON.stringify(payload);
  try {
    const timeRes = await ctx.fetchImpl(`${ctx.base}/auth/time`, { signal: AbortSignal.timeout(20000) });
    const time = String(await timeRes.text()).trim();
    if (!timeRes.ok || !/^\d+$/.test(time)) throw new Error(`OVH's clock could not be read (${timeRes.status})`);
    const headers = { "X-Ovh-Application": k.app, "X-Ovh-Consumer": k.consumer, "X-Ovh-Timestamp": time, "X-Ovh-Signature": signature(k, method, url, body, time), Accept: "application/json" };
    if (body) headers["Content-Type"] = "application/json";
    const res = await ctx.fetchImpl(url, { method, headers, body: body || undefined, signal: AbortSignal.timeout(30000) });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, json, text };
  } catch (e) {
    throw new ProviderError(EXIT.ERROR, `OVH did not answer (${e.message}). Nothing can be concluded.`);
  }
}

/** OVH's own words for a refusal (its messages never carry a key). */
function refusal(step, r) {
  const said = r.json?.message ?? String(r.text ?? "").slice(0, 300);
  const keysProblem = r.status === 401 || r.status === 403;
  return new ProviderError(r.status === 404 ? EXIT.NOT_FOUND : EXIT.ERROR, `OVH refused (${step}): ${said || `HTTP ${r.status}`}${keysProblem ? ". The keys are refused, or lack a right: make new ones." : ""}`, { step, ...(keysProblem ? { procedure: `${SETUP}#keys` } : {}) });
}

export async function check() {
  const me = await call("GET", "/me");
  if (me.status !== 200) throw refusal("check", me);
  return { account: me.json?.nichandle ?? null };
}

async function readNameServers(domain) {
  const ids = await call("GET", `/domain/${domain}/nameServer`);
  if (ids.status !== 200 || !Array.isArray(ids.json)) throw refusal("read", ids);
  const out = [];
  for (const id of ids.json) {
    const one = await call("GET", `/domain/${domain}/nameServer/${encodeURIComponent(id)}`);
    if (one.status !== 200 || typeof one.json?.host !== "string") throw refusal("read", one);
    out.push(one.json.host.toLowerCase().replace(/\.$/, ""));
  }
  return out;
}

export async function nameServers(domain) {
  const d = await call("GET", `/domain/${domain}`);
  if (d.status !== 200) throw refusal("read", d);
  const list = await readNameServers(domain);
  const type = d.json?.nameServerType ?? null;
  return { nameServers: list, own: type === "hosted" ? true : type === "external" ? false : null };
}

/** OVH refuses a new list while the domain is on its own ("hosted") nameservers, hence the switch
 *  to "external" first, then the list; then it is read back (rule 2). */
export async function setNameServers(domain, servers) {
  const list = nameServerList(servers);
  const external = await call("PUT", `/domain/${domain}`, { nameServerType: "external" });
  if (external.status !== 200) throw refusal("external", external);
  const update = await call("POST", `/domain/${domain}/nameServers/update`, { nameServers: list.map((host) => ({ host })) });
  if (update.status !== 200) throw refusal("update", update);
  const task = update.json && typeof update.json === "object" ? { id: update.json.id ?? null, status: update.json.status ?? null } : null;
  const now = await readNameServers(domain);
  const pending = [...now].sort().join(" ") !== [...list].sort().join(" ");
  return { sent: list, nameServers: now, pending, task };
}

// ── The zone OVH serves itself (decision D3, then the decision of 20/11/2026) ───────────────
/** A name of the domain as OVH files it: the part before the domain, empty for the domain itself. */
const subOf = (name, domain) => {
  const n = fqdn(name);
  if (n === domain) return "";
  if (!n.endsWith(`.${domain}`)) throw new ProviderError(EXIT.ERROR, `${n} is not a name of ${domain}. Nothing was sent.`);
  return n.slice(0, -(domain.length + 1));
};
const nameOf = (sub, domain) => (sub ? `${fqdn(sub)}.${domain}` : domain);
/** A value as OVH takes it: a TXT between quotes, a CNAME with its final dot (a target without one
 *  is read as a name of the zone). To read again on an account (SETUP.md#records). */
const toTarget = (r) => (r.type === "TXT" ? `"${txtText(r.content).replace(/(["\\])/g, "\\$1")}"` : r.type === "CNAME" ? `${fqdn(r.content)}.` : r.content);
const fromTarget = (type, t) => (type === "TXT" ? txtText(t) : type === "CNAME" ? fqdn(t) : String(t ?? "").trim());

/** OVH's rights say a DELETE apart: keys made before 20/11/2026 lack it on the zone. */
function refusalOf(step, r) {
  const e = refusal(step, r);
  if (r.status === 403 && step === "remove") e.message += " Keys made before 20/11/2026 may not remove a record of the zone: make new ones with the page of the procedure.";
  return e;
}

/** The records of the zone, each read by its identifier (rule 4: one that cannot be read fails the
 *  read, never a shorter list). `sub`: only those of one name (undefined: every record). */
async function zoneRecords(domain, sub) {
  const query = sub === undefined ? "" : `?subDomain=${encodeURIComponent(sub)}`;
  const ids = await call("GET", `/domain/zone/${domain}/record${query}`);
  if (ids.status !== 200 || !Array.isArray(ids.json)) throw refusalOf("zone", ids);
  const out = [];
  for (const id of ids.json) {
    const one = await call("GET", `/domain/zone/${domain}/record/${encodeURIComponent(id)}`);
    if (one.status !== 200 || typeof one.json?.fieldType !== "string") throw refusalOf("zone", one);
    const filed = one.json.fieldType.toUpperCase();
    const type = TXT_KINDS.includes(filed) ? "TXT" : filed;
    const name = nameOf(one.json.subDomain ?? "", domain);
    // Asked for one name, OVH is trusted for nothing: a record of another name is left out.
    if (sub !== undefined && name !== nameOf(sub, domain)) continue;
    out.push({ id: String(one.json.id), type, name, content: fromTarget(type, one.json.target), ...(Number(one.json.ttl) > 0 ? { ttl: Number(one.json.ttl) } : {}), ...(filed !== type ? { filedAs: filed } : {}) });
  }
  return out;
}

/** What was changed in the zone is applied only once OVH is told to. */
async function applyZone(domain) {
  const r = await call("POST", `/domain/zone/${domain}/refresh`);
  if (![200, 204].includes(r.status)) throw refusalOf("refresh", r);
}

export async function records(domain, filter = {}) {
  const all = await zoneRecords(domain, filter.name ? subOf(filter.name, domain) : undefined);
  return all.filter((r) => !filter.type || r.type === String(filter.type).toUpperCase());
}

export async function putRecord(domain, record, { replace = false } = {}) {
  const wanted = asRecord(record);
  if (!WRITABLE.includes(wanted.type)) throw new ProviderError(EXIT.UNSUPPORTED, `A ${wanted.type} record is added by hand at OVH (this module writes ${WRITABLE.join(", ")}). Nothing was sent.`, { procedure: `${SETUP}#records` });
  const sub = subOf(wanted.name, domain);
  const have = await zoneRecords(domain, sub);
  const plan = planRecords(have, [wanted], { replace, apex: domain });
  if (plan.policies.length) throw new ProviderError(EXIT.ERROR, `${domain} already holds a policy under ${plan.policies[0].existing.name} ("${plan.policies[0].existing.content}"): a second one would make both invalid. Nothing was sent.`, { policies: plan.policies });
  if (plan.conflicts.length) throw new ProviderError(EXIT.ERROR, `Records already answer ${wanted.name}: ${plan.conflicts.map((r) => `${r.type} ${r.content}`).join("; ")}. Nothing was sent (replace them only if they are the old site's).`, { conflicts: plan.conflicts });
  if (!plan.write.length && !plan.remove.length) {
    const there = have.find((x) => recordKey(x) === recordKey(wanted));
    return { written: { ...wanted, id: there?.id ?? null }, replaced: [], unchanged: true };
  }
  // What is replaced goes first: OVH refuses a CNAME beside another record of the same name.
  for (const r of plan.remove) {
    const gone = await call("DELETE", `/domain/zone/${domain}/record/${encodeURIComponent(r.id)}`);
    if (![200, 204].includes(gone.status)) throw refusalOf("remove", gone);
  }
  const made = await call("POST", `/domain/zone/${domain}/record`, { fieldType: wanted.type, subDomain: sub, target: toTarget(wanted), ttl: Number(wanted.ttl) > 0 ? Number(wanted.ttl) : 3600 });
  if (made.status !== 200 && made.status !== 201) {
    // What was removed is gone: said, so that nobody believes the name still answers.
    const e = refusalOf("write", made);
    if (plan.remove.length) {
      await applyZone(domain).catch(() => {});
      e.removed = plan.remove;
      e.message += ` What answered ${wanted.name} before was already removed: the name answers nothing until this record is written.`;
    }
    throw e;
  }
  await applyZone(domain);
  const after = await zoneRecords(domain, sub);
  const back = after.find((x) => recordKey(x) === recordKey(wanted));
  if (!back) throw new ProviderError(EXIT.ERROR, `OVH answered, but ${wanted.type} ${wanted.name} does not read back.`);
  const stayed = plan.remove.filter((r) => after.some((x) => x.id === r.id));
  if (stayed.length) throw new ProviderError(EXIT.ERROR, `OVH answered, but what was to be replaced still reads back: ${stayed.map((r) => `${r.type} ${r.content}`).join("; ")}.`);
  return { written: { ...wanted, id: back.id }, replaced: plan.remove };
}

export async function deleteRecord(domain, id) {
  if (!/^\d+$/.test(String(id))) throw new ProviderError(EXIT.ERROR, `Not a record's identifier at OVH: "${id}" (a number, as registrar.mjs records shows it). Nothing was sent.`);
  const one = await call("GET", `/domain/zone/${domain}/record/${id}`);
  if (one.status === 404) return { deleted: false };
  if (one.status !== 200) throw refusalOf("read", one);
  const gone = await call("DELETE", `/domain/zone/${domain}/record/${id}`);
  if (![200, 204].includes(gone.status)) throw refusalOf("remove", gone);
  await applyZone(domain);
  const after = await call("GET", `/domain/zone/${domain}/record/${id}`);
  if (after.status !== 404) throw new ProviderError(EXIT.ERROR, `OVH answered, but the record ${id} still reads back.`);
  return { deleted: true };
}

// ── The bare domain sent to its `www` (decision of 20/11/2026) ─────────────────────────────
/** Every redirection of the zone, each read by its identifier. */
async function redirections(domain) {
  const ids = await call("GET", `/domain/zone/${domain}/redirection`);
  if (ids.status !== 200 || !Array.isArray(ids.json)) throw refusalOf("redirection", ids);
  const out = [];
  for (const id of ids.json) {
    const one = await call("GET", `/domain/zone/${domain}/redirection/${encodeURIComponent(id)}`);
    if (one.status !== 200 || typeof one.json?.target !== "string") throw refusalOf("redirection", one);
    out.push({ id: String(one.json.id), sub: fqdn(one.json.subDomain ?? ""), to: one.json.target, type: one.json.type ?? null });
  }
  return out;
}
const said = (r) => ({ id: r.id, to: r.to, permanent: r.type === "visiblePermanent" });
const sameAddress = (a, b) => String(a ?? "").replace(/\/+$/, "").toLowerCase() === String(b ?? "").replace(/\/+$/, "").toLowerCase();

export async function redirection(domain) {
  const bare = (await redirections(domain)).find((r) => r.sub === "");
  return bare ? said(bare) : null;
}

/** OVH's "visible permanent" redirection (a 301) of the bare domain. */
export async function setRedirection(domain, { to, replace = false } = {}) {
  const target = redirectTarget(domain, to);
  const bare = (await redirections(domain)).find((r) => r.sub === "");
  if (bare && bare.type === "visiblePermanent" && sameAddress(bare.to, target)) return { redirection: said(bare), replaced: [], created: false, unchanged: true };
  // A redirection of the bare domain that goes elsewhere is never replaced without the caller's
  // word (decision of the author, 21/11/2026): named, like a parking page.
  const elsewhere = bare && !sameAddress(bare.to, target) ? said(bare) : null;
  if (elsewhere && !replace) throw new ProviderError(EXIT.ERROR, `${domain} is already redirected to ${elsewhere.to}. Nothing was sent (replace it only if the person says so).`, { conflicts: [{ type: "redirection", name: domain, content: elsewhere.to, id: elsewhere.id }], redirection: elsewhere, procedure: `${SETUP}#redirect` });
  // What answers the bare domain as an address today (a parking page, or a site): named, and
  // removed only when the caller says so. OVH's redirection brings the addresses of its own.
  const addresses = bare ? [] : (await zoneRecords(domain, "")).filter((r) => ADDRESS_TYPES.includes(r.type));
  if (addresses.length && !replace) throw new ProviderError(EXIT.ERROR, `${domain} already answers as an address: ${addresses.map((r) => `${r.type} ${r.content}`).join("; ")}. Nothing was sent (replace them only if they are a parking page or the old site's).`, { conflicts: addresses, procedure: `${SETUP}#redirect` });
  for (const r of addresses) {
    const gone = await call("DELETE", `/domain/zone/${domain}/record/${encodeURIComponent(r.id)}`);
    if (![200, 204].includes(gone.status)) throw refusalOf("remove", gone);
  }
  const sent = bare
    ? await call("PUT", `/domain/zone/${domain}/redirection/${encodeURIComponent(bare.id)}`, { target, type: "visiblePermanent" })
    : await call("POST", `/domain/zone/${domain}/redirection`, { subDomain: "", target, type: "visiblePermanent" });
  if (![200, 201, 204].includes(sent.status)) {
    const e = refusalOf("redirection", sent);
    if (addresses.length) {
      await applyZone(domain).catch(() => {});
      e.removed = addresses;
      e.message += ` What answered ${domain} before was already removed: the bare domain answers nothing until its redirection is written.`;
    }
    throw e;
  }
  await applyZone(domain);
  const now = (await redirections(domain)).find((r) => r.sub === "");
  if (!now || now.type !== "visiblePermanent" || !sameAddress(now.to, target)) throw new ProviderError(EXIT.ERROR, `OVH answered, but the redirection of ${domain} to ${target} does not read back.`);
  return { redirection: said(now), replaced: addresses, created: !bare, ...(elsewhere ? { replacedRedirection: elsewhere } : {}) };
}

export async function requirements() {
  return { clis: [], secrets: [{ ...meta.secret, page: meta.keysPage, procedure: `${SETUP}#keys` }], regions: meta.regions };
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
