// index.mjs - The registrar module for Porkbun (scripts/registrar/contract.mjs): where a Porkbun
// domain points, read and changed through Porkbun's JSON API v3, and ONE record in the zone
// Porkbun serves itself (decision D3).
//
// What the module knows of Porkbun, read in its API specification (3.62) and help pages on
// 14/10/2026:
//   - two keys (the API key and its secret), sent in the body of every call, a POST, reads
//     included: they never travel in a URL;
//   - a domain answers the API only once its owner turned "API Access" on for it (or for every
//     domain of the account): otherwise API_ACCESS_DISABLED, said with that procedure;
//   - a key carries rights of its own (read, domains, dns...): a key without one is refused with
//     INSUFFICIENT_SCOPE, said with the right missing;
//   - errors carry a stable code, read rather than the message; nameservers are a set, read back.
//
// The bare domain's URL forwarding (decision of 20/11/2026: the European stack keeps a domain's
// zone at its registrar), read at the source on 21/11/2026 in Porkbun's API reference v3.109
// (https://porkbun.com/llms-full.txt, and its specification https://porkbun.com/api/json/v3/spec):
//   POST /domain/getUrlForwarding/{domain}        {forwards: [{id, subdomain ("" for the bare
//                                                 domain), location, type: permanent|temporary|
//                                                 masked, redirectType: 301|302|307|masked,
//                                                 includePath, wildcard}]}          right: read
//   POST /domain/addUrlForward/{domain}           {subdomain, location, type, redirectType?,
//                                                 includePath: yes|no, wildcard: yes|no}  right: dns
//   POST /domain/deleteUrlForward/{domain}/{id}                                    right: dns
// No call changes a forward: one is replaced by deleting it, then adding the new one. `wildcard`
// is always "no" here: "yes" on the bare domain would forward every name under it, `www`
// included, back to itself. `includePath` is "yes" and the address sent without its final slash,
// so that `<domain>/page` lands on `https://www.<domain>/page`. Porkbun's help page (How to Set Up
// URL Forwarding, updated 29/07/2026, https://kb.porkbun.com/article/39-how-to-set-up-url-forwarding)
// says a forward is refused while records of the name could conflict with it, as a rule Porkbun's
// own parking (pixie.porkbun.com, an ALIAS at the bare domain and a CNAME `*`): those of the bare
// domain are named here (A, AAAA, CNAME, ALIAS) and removed only when the caller says so. Porkbun's
// announcement of its forwarder (09/07/2019, https://porkbun.com/blog/announcing-porkbuns-https-url-forwarder/)
// says it answers in https, without saying more of the certificate: to read again on an account
// (SETUP.md#redirect). The reference says nothing of a forward to a name of the same domain: NOT
// PROVED on an account, and another registrar refuses the very same gesture (21/11/2026, see the
// registrar SETUP.md#redirect: "Domain and redirect url cannot be the same").
//
// Recettes only: HYPERVIBE_PORKBUN_API, a fake API on the loopback (anything else is ignored); with
// it, and only then, the keys may come from PORKBUN_API_KEY and PORKBUN_SECRET_KEY.

import { EXIT, ProviderError } from "../../../stack/contract.mjs";
import { nameServerList, redirectTarget, sameNameServers } from "../../contract.mjs";
import { ADDRESS_TYPES, asRecord, fqdn, planRecords, recordKey, txtText } from "../../../dns/contract.mjs";

const API = "https://api.porkbun.com/api/json/v3";
const SETUP = "scripts/registrar/providers/porkbun/SETUP.md";
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;
const WRITABLE = ["A", "AAAA", "CNAME", "TXT"];
/** What answers the bare domain as an address at Porkbun: the usual three, and the ALIAS its own
 *  parking puts there. */
const APEX_ADDRESSES = [...ADDRESS_TYPES, "ALIAS"];

export const meta = {
  capability: "registrar",
  provider: "porkbun",
  displayName: "Porkbun",
  /** Porkbun LLC (IANA 1861), as the IANA list and the registries name it. */
  rdap: { ianaIds: [1861], names: [/porkbun/i] },
  /** Porkbun's own nameservers: curitiba.ns.porkbun.com and their siblings. */
  servesZones: [/(^|\.)ns\.porkbun\.com$/i],
  secret: { item: "PORKBUN", fields: { key: "api_key", secret: "secret_key" }, label: "the Porkbun API keys" },
  keysPage: "https://porkbun.com/account/api",
  /** The record types putRecord writes (contract, 20/11/2026). */
  writes: WRITABLE,
  /** What the guardrail asks before at Porkbun (rule 5c of hooks/rules.mjs): the verb its address
   *  names, every call being a POST. Replayed by test-guard-coverage.mjs. */
  guard: [
    {
      host: "api.porkbun.com",
      change: "a call to a verb that changes (domain/updateNs, dns/create, dns/edit, dns/delete, domain/addUrlForward, domain/deleteUrlForward): every call is a POST, reads included",
      asks: [
        'curl -s -X POST "https://api.porkbun.com/api/json/v3/domain/updateNs/example.fr" --data @-',
        'curl -s -X POST "https://api.porkbun.com/api/json/v3/dns/create/example.fr" --data @-',
        'curl -s -X POST "https://api.porkbun.com/api/json/v3/dns/delete/example.fr/123" --data @-',
        'curl -s -X POST "https://api.porkbun.com/api/json/v3/domain/addUrlForward/example.fr" --data @-',
        'curl -s -X POST "https://api.porkbun.com/api/json/v3/domain/deleteUrlForward/example.fr/123" --data @-',
        'curl -s -X POST "https://api.porkbun.com/api/json/v3/$EP" --data @-',
      ],
      passes: [
        'curl -s -X POST "https://api.porkbun.com/api/json/v3/ping" --data @-',
        'curl -s -X POST "https://api.porkbun.com/api/json/v3/domain/getNs/example.fr" --data @-',
        'curl -s -X POST "https://api.porkbun.com/api/json/v3/dns/retrieve/example.fr" --data @-',
        'curl -s -X POST "https://api.porkbun.com/api/json/v3/domain/getUrlForwarding/example.fr" --data @-',
      ],
    },
  ],
  /** What the drift watch probes (hypervibe-watch, outside the harness): the API, without a key. */
  drift: [
    {
      id: "porkbun",
      label: "Porkbun API v3",
      url: "https://api.porkbun.com/api/json/v3/ping",
      expect: [200],
      note: "No capture of its x-api-version header: Porkbun answers from several minor versions depending on the node, a change every week.",
    },
  ],
  unsupported: {},
  notApplicable: ["inventory", "quotas", "snapshot", "remove", "rules", "subprocessor"],
};

let ctx = { credential: () => null, fetchImpl: fetch, base: API, loopback: false, envKeys: null };

export function configure({ credential, fetchImpl, env = process.env } = {}) {
  const override = env.HYPERVIBE_PORKBUN_API;
  const loopback = Boolean(override && LOOPBACK.test(override));
  ctx = {
    credential: credential ?? (() => null),
    fetchImpl: fetchImpl ?? fetch,
    base: loopback ? `${override}/api/json/v3` : API,
    loopback,
    envKeys: loopback && env.PORKBUN_API_KEY && env.PORKBUN_SECRET_KEY ? { key: env.PORKBUN_API_KEY, secret: env.PORKBUN_SECRET_KEY } : null,
  };
}

function keys() {
  const k = ctx.loopback ? ctx.envKeys : ctx.credential();
  if (!k?.key || !k?.secret) throw new ProviderError(EXIT.NOT_CONFIGURED, "The Porkbun API keys are not readable here.", { procedure: `${SETUP}#keys` });
  return k;
}

/** One call, its keys in the body: {status, json}. A network failure throws: never "nothing there". */
async function call(path, payload = {}) {
  const k = keys();
  let res;
  try {
    res = await ctx.fetchImpl(`${ctx.base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ apikey: k.key, secretapikey: k.secret, ...payload }),
      signal: AbortSignal.timeout(30000),
    });
  } catch (e) {
    throw new ProviderError(EXIT.ERROR, `Porkbun did not answer (${e.name === "TimeoutError" ? "timeout" : e.message}). Nothing can be concluded.`);
  }
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json, ok: json?.status === "SUCCESS" };
}

const KEY_CODES = /^(?:API_KEY_REQUIRED|MISSING_SECRETAPIKEY|INVALID_API_KEYS_\d+|INVALID_USER|INSUFFICIENT_SCOPE|IP_NOT_ALLOWED|DOMAIN_NOT_ALLOWED)$/;

/** Porkbun's own words for a refusal, by its stable code (they never carry a key). */
function refusal(step, r) {
  const code = String(r.json?.code ?? "");
  const said = String(r.json?.message ?? `HTTP ${r.status}`).replace(/\.$/, "");
  // The provider's code goes in `apiCode`: `code` is the exit code (ProviderError).
  if (code === "API_ACCESS_DISABLED") return new ProviderError(EXIT.ERROR, `Porkbun refused (${step}): ${said}. The domain's owner turns "API Access" on for it, in Porkbun's dashboard.`, { step, apiCode: code, procedure: `${SETUP}#api-access` });
  if (KEY_CODES.test(code)) {
    const scope = code === "INSUFFICIENT_SCOPE" && r.json?.requiredScope ? ` (the key lacks the right "${r.json.requiredScope}")` : "";
    return new ProviderError(EXIT.ERROR, `Porkbun refused (${step}): ${said}${scope}. Make keys with the rights the procedure names.`, { step, apiCode: code, procedure: `${SETUP}#keys` });
  }
  const busy = code === "RATE_LIMIT_EXCEEDED" || r.status === 429 ? " Porkbun limits the calls: wait a little, then retry." : "";
  return new ProviderError(EXIT.ERROR, `Porkbun refused (${step}): ${said}${code ? ` (${code})` : ""}.${busy}`, { step, ...(code ? { apiCode: code } : {}) });
}

export async function check() {
  const r = await call("/ping");
  // Without valid keys, ping still answers with the caller's address: only credentialsValid says.
  if (!r.ok || r.json?.credentialsValid !== true) throw r.ok ? new ProviderError(EXIT.ERROR, "Porkbun refused (check): the keys are not valid. Make new ones.", { step: "check", procedure: `${SETUP}#keys` }) : refusal("check", r);
  return { account: r.json?.account ?? null, scopes: Array.isArray(r.json?.scopes) ? r.json.scopes : null };
}

async function readNameServers(domain) {
  const r = await call(`/domain/getNs/${encodeURIComponent(domain)}`);
  if (!r.ok) {
    // The one code that says the account does not hold the domain, after a read that worked.
    if (r.json?.code === "DOMAIN_NOT_FOUND") throw new ProviderError(EXIT.NOT_FOUND, `The Porkbun account does not hold ${domain}.`);
    throw refusal("read", r);
  }
  if (!Array.isArray(r.json?.ns)) throw new ProviderError(EXIT.ERROR, `Porkbun answered without a list of nameservers for ${domain}. Nothing can be concluded.`);
  return r.json.ns.map((h) => String(h).trim().toLowerCase().replace(/\.$/, "")).filter(Boolean);
}

export async function nameServers(domain) {
  const list = await readNameServers(domain);
  const ours = list.filter((h) => meta.servesZones.some((re) => re.test(h)));
  return { nameServers: list, own: list.length && ours.length === list.length ? true : ours.length === 0 ? false : null };
}

export async function setNameServers(domain, servers) {
  const list = nameServerList(servers);
  const r = await call(`/domain/updateNs/${encodeURIComponent(domain)}`, { ns: list });
  if (!r.ok) throw refusal("update", r);
  const now = await readNameServers(domain);
  return { sent: list, nameServers: now, pending: !sameNameServers(now, list), ...(Array.isArray(r.json?.warnings) && r.json.warnings.length ? { warnings: r.json.warnings } : {}) };
}

// ── The zone Porkbun serves itself (decision D3) ───────────────────────────────
/** A name as Porkbun's writes take it: relative, the apex blank. */
const relative = (name, domain) => {
  const n = fqdn(name);
  if (n === domain) return "";
  if (!n.endsWith(`.${domain}`)) throw new ProviderError(EXIT.ERROR, `${n} is not a name of ${domain}. Nothing was sent.`);
  return n.slice(0, -(domain.length + 1));
};

async function zone(domain) {
  const r = await call(`/dns/retrieve/${encodeURIComponent(domain)}`);
  if (!r.ok || !Array.isArray(r.json?.records)) throw r.ok ? new ProviderError(EXIT.ERROR, `Porkbun answered without the records of ${domain}. Nothing can be concluded.`) : refusal("zone", r);
  // Porkbun reads a name back in full (www.example.com), and its numbers as text.
  return r.json.records.map((x) => {
    const type = String(x.type ?? "").toUpperCase();
    return {
      id: String(x.id),
      type,
      name: fqdn(x.name),
      content: type === "TXT" ? txtText(x.content) : type === "CNAME" || type === "MX" ? fqdn(x.content) : String(x.content ?? "").trim(),
      ...(Number(x.ttl) > 0 ? { ttl: Number(x.ttl) } : {}),
      ...(x.prio !== undefined && x.prio !== null && x.prio !== "" && type === "MX" ? { priority: Number(x.prio) } : {}),
    };
  });
}

export async function records(domain, filter = {}) {
  const all = await zone(domain);
  return all.filter((r) => (!filter.name || r.name === fqdn(filter.name)) && (!filter.type || r.type === String(filter.type).toUpperCase()));
}

export async function putRecord(domain, record, { replace = false } = {}) {
  const wanted = asRecord(record);
  if (!WRITABLE.includes(wanted.type)) throw new ProviderError(EXIT.UNSUPPORTED, `A ${wanted.type} record is added by hand at Porkbun (this module writes ${WRITABLE.join(", ")}). Nothing was sent.`, { procedure: `${SETUP}#records` });
  const name = relative(wanted.name, domain);
  const plan = planRecords(await zone(domain), [wanted], { replace });
  if (plan.policies.length) throw new ProviderError(EXIT.ERROR, `${domain} already holds a policy under ${plan.policies[0].existing.name} ("${plan.policies[0].existing.content}"): a second one would make both invalid. Nothing was sent.`, { policies: plan.policies });
  if (plan.conflicts.length) throw new ProviderError(EXIT.ERROR, `Records already answer ${wanted.name}: ${plan.conflicts.map((r) => `${r.type} ${r.content}`).join("; ")}. Nothing was sent (replace them only if they are the old site's).`, { conflicts: plan.conflicts });
  if (!plan.write.length && !plan.remove.length) return { written: plan.unchanged[0] ?? wanted, replaced: [], unchanged: true };
  for (const r of plan.remove) {
    const d = await call(`/dns/delete/${encodeURIComponent(domain)}/${encodeURIComponent(r.id)}`);
    if (!d.ok) throw refusal("remove", d);
  }
  let warnings = [];
  if (plan.write.length) {
    // Porkbun's TTL floor is the account's (600 as a rule): a lower one is left to it.
    const ttl = Number(wanted.ttl) >= 600 ? String(Number(wanted.ttl)) : undefined;
    const w = await call(`/dns/create/${encodeURIComponent(domain)}`, { name, type: wanted.type, content: wanted.type === "CNAME" ? fqdn(wanted.content) : wanted.content, ...(ttl ? { ttl } : {}) });
    if (!w.ok) throw refusal("write", w);
    if (Array.isArray(w.json?.warnings)) warnings = w.json.warnings;
  }
  const after = await zone(domain);
  const keys = new Set(after.map(recordKey));
  if (!keys.has(recordKey(wanted))) throw new ProviderError(EXIT.ERROR, `Porkbun answered, but ${wanted.type} ${wanted.name} does not read back.`);
  const stayed = plan.remove.filter((r) => after.some((x) => x.id === r.id));
  if (stayed.length) throw new ProviderError(EXIT.ERROR, `Porkbun answered, but what was to be replaced still reads back: ${stayed.map((r) => `${r.type} ${r.content}`).join("; ")}.`);
  const written = after.find((x) => recordKey(x) === recordKey(wanted));
  // A domain on other nameservers: written, but answering nowhere; Porkbun says it, so does this.
  return { written, replaced: plan.remove, ...(warnings.length ? { warnings } : {}) };
}

export async function deleteRecord(domain, id) {
  const before = await zone(domain);
  if (!before.some((x) => x.id === String(id))) return { deleted: false };
  const r = await call(`/dns/delete/${encodeURIComponent(domain)}/${encodeURIComponent(String(id))}`);
  if (!r.ok) throw refusal("remove", r);
  const after = await zone(domain);
  if (after.some((x) => x.id === String(id))) throw new ProviderError(EXIT.ERROR, `Porkbun answered, but the record ${id} still reads back.`);
  return { deleted: true };
}

// ── The bare domain sent to its `www` (decision of 20/11/2026) ─────────────────────────────
const sameAddress = (a, b) => String(a ?? "").replace(/\/+$/, "").toLowerCase() === String(b ?? "").replace(/\/+$/, "").toLowerCase();
const permanentOf = (f) => String(f?.redirectType ?? "") === "301" || (!f?.redirectType && f?.type === "permanent");
const said = (f) => ({ id: String(f.id), to: f.location, permanent: permanentOf(f) });

/** The forwards of the bare domain (subdomain ""), as Porkbun holds them. */
async function bareForwards(domain) {
  const r = await call(`/domain/getUrlForwarding/${encodeURIComponent(domain)}`);
  if (!r.ok) {
    if (r.json?.code === "DOMAIN_NOT_FOUND") throw new ProviderError(EXIT.NOT_FOUND, `The Porkbun account does not hold ${domain}.`);
    throw refusal("redirection", r);
  }
  if (!Array.isArray(r.json?.forwards)) throw new ProviderError(EXIT.ERROR, `Porkbun answered without the URL forwards of ${domain}. Nothing can be concluded.`);
  return r.json.forwards.filter((f) => String(f?.subdomain ?? "") === "");
}

export async function redirection(domain) {
  const [bare] = await bareForwards(domain);
  return bare ? said(bare) : null;
}

/** Porkbun's permanent URL forward (301) of the bare domain, the path kept, no wildcard. */
export async function setRedirection(domain, { to, replace = false } = {}) {
  const target = redirectTarget(domain, to);
  const forwards = await bareForwards(domain);
  const good = forwards.find((f) => permanentOf(f) && sameAddress(f.location, target) && f.wildcard !== "yes");
  if (good && forwards.length === 1) return { redirection: said(good), replaced: [], created: false, unchanged: true };
  // A forward of the bare domain that goes elsewhere is never replaced without the caller's word
  // (decision of the author, 21/11/2026): named, like a parking page. One to the same address, only
  // temporary or with a wildcard, is put right without asking.
  const elsewhere = forwards.filter((f) => !sameAddress(f.location, target)).map(said);
  if (elsewhere.length && !replace) throw new ProviderError(EXIT.ERROR, `${domain} is already redirected to ${elsewhere.map((f) => f.to).join(", ")}. Nothing was sent (replace it only if the person says so).`, { conflicts: elsewhere.map((f) => ({ type: "redirection", name: domain, content: f.to, id: f.id })), redirection: elsewhere[0], procedure: `${SETUP}#redirect` });
  // What answers the bare domain as an address today (Porkbun's parking ALIAS, or a site): named,
  // and removed only when the caller says so, since Porkbun refuses a forward beside it.
  const addresses = forwards.length ? [] : (await zone(domain)).filter((r) => r.name === domain && APEX_ADDRESSES.includes(r.type));
  if (addresses.length && !replace) throw new ProviderError(EXIT.ERROR, `${domain} already answers as an address: ${addresses.map((r) => `${r.type} ${r.content}`).join("; ")}. Nothing was sent (replace them only if they are a parking page or the old site's).`, { conflicts: addresses, procedure: `${SETUP}#redirect` });
  for (const r of addresses) {
    const d = await call(`/dns/delete/${encodeURIComponent(domain)}/${encodeURIComponent(r.id)}`);
    if (!d.ok) throw refusal("remove", d);
  }
  // Every forward of the bare domain is replaced (the caller said so for those that go elsewhere):
  // Porkbun changes none in place.
  for (const f of forwards) {
    const d = await call(`/domain/deleteUrlForward/${encodeURIComponent(domain)}/${encodeURIComponent(String(f.id))}`);
    if (!d.ok) throw refusal("redirection", d);
  }
  const sent = await call(`/domain/addUrlForward/${encodeURIComponent(domain)}`, { subdomain: "", location: target.replace(/\/$/, ""), type: "permanent", redirectType: "301", includePath: "yes", wildcard: "no" });
  if (!sent.ok) {
    const e = refusal("redirection", sent);
    const gone = [...addresses, ...forwards.map((f) => ({ type: "forward", name: domain, content: f.location, id: String(f.id) }))];
    if (gone.length) {
      e.removed = gone;
      e.message += ` What answered ${domain} before was already removed: the bare domain answers nothing until its redirection is written.`;
    }
    throw e;
  }
  const now = await bareForwards(domain);
  const back = now.find((f) => permanentOf(f) && sameAddress(f.location, target));
  if (!back) throw new ProviderError(EXIT.ERROR, `Porkbun answered, but the redirection of ${domain} to ${target} does not read back.`);
  return { redirection: said(back), replaced: addresses, created: forwards.length === 0, ...(elsewhere.length ? { replacedRedirection: elsewhere[0] } : {}), ...(Array.isArray(sent.json?.warnings) && sent.json.warnings.length ? { warnings: sent.json.warnings } : {}) };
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
