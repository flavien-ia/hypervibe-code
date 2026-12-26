// index.mjs - The registrar module for LWS (scripts/registrar/contract.mjs): where an LWS domain
// points, read and changed through LWS's client API (api.lws.net/v1), and ONE record in the zone
// LWS serves itself (decision D3).
//
// What the module knows of LWS, read in its OpenAPI specification (09/09/2026) and help pages, and
// in its answers to unauthenticated calls, on 14/10/2026:
//   - two headers: X-Auth-Login (the account's LWS identifier, in digits) and X-Auth-Pass (the API
//     key); the key works only from the addresses its owner allowed (three at most, IPv4), and LWS's
//     answer does not tell a refused key from a refused address: both are said;
//   - every answer is an envelope {code, info, data}, and success is code 200 IN THE BODY, never
//     the HTTP status alone (201 is a soft failure, 314 "not your domain"); some come labelled
//     text/html: the body is read anyway;
//   - a nameserver change takes four servers (ns1 to ns4, duplicates ignored) and is processed in
//     the background: right after, the old list still reads back, said pending;
//   - a record written comes back without its identifier: the zone is read again to find it; a TTL
//     is one of seven values (900 to 86400).
//   - the same key can spend the account's credit, and the GET of a domain's transfer code mails it
//     to the owner: the module never calls either, and the guardrail asks before both.
//
// Recettes only: HYPERVIBE_LWS_API, a fake API on the loopback (anything else is ignored); with it,
// and only then, the keys may come from LWS_LOGIN and LWS_API_KEY.

import { EXIT, ProviderError } from "../../../stack/contract.mjs";
import { nameServerList, sameNameServers } from "../../contract.mjs";
import { asRecord, fqdn, planRecords, recordKey, txtText } from "../../../dns/contract.mjs";

const API = "https://api.lws.net/v1";
const SETUP = "scripts/registrar/providers/lws/SETUP.md";
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;
const WRITABLE = ["A", "AAAA", "CNAME", "TXT"];
/** The TTLs LWS takes. */
const TTLS = [900, 1800, 3600, 7200, 21600, 43200, 86400];

export const meta = {
  capability: "registrar",
  provider: "lws",
  displayName: "LWS",
  /** Ligne Web Services SAS dba LWS (IANA 1630), as the IANA list and the registries name it. */
  rdap: { ianaIds: [1630], names: [/ligne web services/i, /^lws$/i] },
  /** LWS's own nameservers: ns1.lwsdns.com and their siblings. */
  servesZones: [/(^|\.)lwsdns\.com$/i],
  secret: { item: "LWS", fields: { login: "login", key: "api_key" }, label: "the LWS API key" },
  keysPage: "https://panel.lws.fr/",
  /** The record types putRecord writes (contract, 20/11/2026). */
  writes: WRITABLE,
  /** What the guardrail asks before at LWS (rule 5c of hooks/rules.mjs): any method but GET, and
   *  one GET that acts. Replayed by test-guard-coverage.mjs. */
  guard: [
    {
      host: "api.lws.net",
      change: "a method other than GET, and the GET of a domain's transfer code (/authcode), which mails it to the owner",
      asks: [
        'curl -s -X PUT "https://api.lws.net/v1/domain/example.fr/dns" --data @-',
        'curl -s -X POST "https://api.lws.net/v1/domain/example.fr/zdns" --data @-',
        'curl -s -X DELETE "https://api.lws.net/v1/domain/example.fr/zdns" --data @-',
        'curl -s "https://api.lws.net/v1/domain/example.fr/authcode"',
      ],
      passes: [
        'curl -s "https://api.lws.net/v1/domain/example.fr"',
        'curl -s "https://api.lws.net/v1/domain/example.fr/zdns"',
        'curl -s "https://api.lws.net/v1/contact/0/credit"',
      ],
    },
  ],
  /** What the drift watch probes (hypervibe-watch, outside the harness): the API, without a key. */
  drift: [
    {
      id: "lws",
      label: "LWS API v1",
      url: "https://api.lws.net/v1/domain/example.fr",
      expect: [401],
      capture: [{ from: "json", path: "code", as: "code" }],
      note: "LWS answers its envelope even to a call without a key (labelled text/html): the code in the body is the one this module reads.",
    },
  ],
  unsupported: {
    redirection: `${SETUP}#redirect`,
    setRedirection: `${SETUP}#redirect`,
  },
  notApplicable: ["inventory", "quotas", "snapshot", "remove", "rules", "subprocessor"],
};

let ctx = { credential: () => null, fetchImpl: fetch, base: API, loopback: false, envKeys: null };

export function configure({ credential, fetchImpl, env = process.env } = {}) {
  const override = env.HYPERVIBE_LWS_API;
  const loopback = Boolean(override && LOOPBACK.test(override));
  ctx = {
    credential: credential ?? (() => null),
    fetchImpl: fetchImpl ?? fetch,
    base: loopback ? `${override}/v1` : API,
    loopback,
    envKeys: loopback && env.LWS_LOGIN && env.LWS_API_KEY ? { login: env.LWS_LOGIN, key: env.LWS_API_KEY } : null,
  };
}

/** The keys; the login as LWS takes it, its digits (a person often copies it as "LWS-123456"). */
function keys() {
  const k = ctx.loopback ? ctx.envKeys : ctx.credential();
  if (!k?.login || !k?.key) throw new ProviderError(EXIT.NOT_CONFIGURED, "The LWS API key is not readable here.", { procedure: `${SETUP}#keys` });
  return { login: String(k.login).trim().replace(/^lws-?/i, ""), key: k.key };
}

/** One call: {status, json, ok}. A network failure, or an answer that is not LWS's envelope, throws:
 *  never "nothing there". */
async function call(method, path, payload) {
  const k = keys();
  let res;
  try {
    res = await ctx.fetchImpl(`${ctx.base}${path}`, {
      method,
      headers: { "X-Auth-Login": k.login, "X-Auth-Pass": k.key, Accept: "application/json", ...(payload === undefined ? {} : { "Content-Type": "application/json" }) },
      body: payload === undefined ? undefined : JSON.stringify(payload),
      signal: AbortSignal.timeout(30000),
    });
  } catch (e) {
    throw new ProviderError(EXIT.ERROR, `LWS did not answer (${e.name === "TimeoutError" ? "timeout" : e.message}). Nothing can be concluded.`);
  }
  let json = null;
  try {
    json = JSON.parse(await res.text());
  } catch {
    json = null;
  }
  if (!json || typeof json !== "object" || !("code" in json)) throw new ProviderError(EXIT.ERROR, `LWS answered something that is not its API's answer (HTTP ${res.status}). Nothing can be concluded.`);
  return { status: res.status, json, ok: Number(json.code) === 200 };
}

/** LWS's own words for a refusal (they never carry a key). */
function refusal(step, r) {
  const code = Number(r.json?.code);
  const said = [r.json?.info, Array.isArray(r.json?.data) ? r.json.data.join("; ") : typeof r.json?.data === "string" ? r.json.data : null].filter(Boolean).join(" ").replace(/\.$/, "");
  if (code === 401 || r.status === 401) {
    // The address first: a key just made works from no address until one is allowed, the cause of
    // nearly every first refusal; the section then sends to the key when the address is there
    // (final review, 20/10/2026: the procedure sent to the key alone, and the key was made again).
    return new ProviderError(EXIT.ERROR, `LWS refused (${step}): ${said || "unauthorized"}. Either this machine's address is not among those the key allows, or the key is wrong: LWS does not say which, check both.`, { step, procedure: `${SETUP}#address` });
  }
  const busy = code === 429 || r.status === 429 ? " LWS limits the calls: wait a little, then retry." : "";
  // The provider's code goes in `apiCode`: `code` is the exit code (ProviderError).
  return new ProviderError(EXIT.ERROR, `LWS refused (${step}): ${said || `code ${code}`}.${busy}`, { step, apiCode: code });
}

export async function check() {
  const k = keys();
  const r = await call("GET", "/contact/0/credit");
  if (!r.ok) throw refusal("check", r);
  // No call names the account: the login is the account.
  return { account: k.login };
}

async function readNameServers(domain) {
  const r = await call("GET", `/domain/${encodeURIComponent(domain)}`);
  if (Number(r.json?.code) === 314) throw new ProviderError(EXIT.NOT_FOUND, `The LWS account does not hold ${domain}.`);
  if (!r.ok || !r.json?.data || typeof r.json.data !== "object") throw refusal("read", r);
  const list = [];
  for (const k of ["dns1", "dns2", "dns3", "dns4"]) {
    const h = String(r.json.data[k] ?? "").trim().toLowerCase().replace(/\.$/, "");
    if (h && !list.includes(h)) list.push(h);
  }
  return list;
}

export async function nameServers(domain) {
  const list = await readNameServers(domain);
  const ours = list.filter((h) => meta.servesZones.some((re) => re.test(h)));
  return { nameServers: list, own: list.length && ours.length === list.length ? true : ours.length === 0 ? false : null };
}

/** LWS wants its four fields filled: the list is sent as given, then repeated in the fields it does
 *  not fill (LWS drops duplicates). More than four is refused before anything is sent. */
export async function setNameServers(domain, servers) {
  const list = nameServerList(servers);
  if (list.length > 4) throw new ProviderError(EXIT.ERROR, `LWS takes four nameservers at most, ${list.length} were given. Nothing was sent.`);
  const body = Object.fromEntries([0, 1, 2, 3].map((i) => [`ns${i + 1}`, list[i] ?? list[i % list.length]]));
  const r = await call("PUT", `/domain/${encodeURIComponent(domain)}/dns`, body);
  if (Number(r.json?.code) === 314) throw new ProviderError(EXIT.NOT_FOUND, `The LWS account does not hold ${domain}.`);
  if (!r.ok) throw refusal("update", r);
  const now = await readNameServers(domain);
  return { sent: list, nameServers: now, pending: !sameNameServers(now, list) };
}

// ── The zone LWS serves itself (decision D3) ──────────────────────────────────
const relative = (name, domain) => {
  const n = fqdn(name);
  if (n === domain) return "@";
  if (!n.endsWith(`.${domain}`)) throw new ProviderError(EXIT.ERROR, `${n} is not a name of ${domain}. Nothing was sent.`);
  return n.slice(0, -(domain.length + 1));
};
const absolute = (name, domain) => {
  const n = fqdn(name);
  return n === "@" || n === "" || n === domain ? domain : n.endsWith(`.${domain}`) ? n : `${n}.${domain}`;
};

async function zone(domain) {
  const r = await call("GET", `/domain/${encodeURIComponent(domain)}/zdns`);
  if (Number(r.json?.code) === 314) throw new ProviderError(EXIT.NOT_FOUND, `The LWS account does not hold ${domain}.`);
  if (!r.ok || !Array.isArray(r.json?.data)) throw refusal("zone", r);
  return r.json.data.map((x) => {
    const type = String(x.type ?? "").toUpperCase();
    return {
      id: String(x.id),
      type,
      name: absolute(x.name, domain),
      content: type === "TXT" ? txtText(x.value) : type === "CNAME" ? fqdn(x.value) : String(x.value ?? "").trim(),
      ...(Number(x.ttl) > 0 ? { ttl: Number(x.ttl) } : {}),
    };
  });
}

export async function records(domain, filter = {}) {
  const all = await zone(domain);
  return all.filter((r) => (!filter.name || r.name === fqdn(filter.name)) && (!filter.type || r.type === String(filter.type).toUpperCase()));
}

/** A TTL LWS takes: the one given when it is one of LWS's, else the nearest above it, else an hour. */
const ttlOf = (ttl) => (Number(ttl) > 0 ? TTLS.find((t) => t >= Number(ttl)) ?? TTLS[TTLS.length - 1] : 3600);

export async function putRecord(domain, record, { replace = false } = {}) {
  const wanted = asRecord(record);
  if (!WRITABLE.includes(wanted.type)) throw new ProviderError(EXIT.UNSUPPORTED, `A ${wanted.type} record is added by hand at LWS (this module writes ${WRITABLE.join(", ")}). Nothing was sent.`, { procedure: `${SETUP}#records` });
  const name = relative(wanted.name, domain);
  const plan = planRecords(await zone(domain), [wanted], { replace });
  if (plan.policies.length) throw new ProviderError(EXIT.ERROR, `${domain} already holds a policy under ${plan.policies[0].existing.name} ("${plan.policies[0].existing.content}"): a second one would make both invalid. Nothing was sent.`, { policies: plan.policies });
  if (plan.conflicts.length) throw new ProviderError(EXIT.ERROR, `Records already answer ${wanted.name}: ${plan.conflicts.map((r) => `${r.type} ${r.content}`).join("; ")}. Nothing was sent (replace them only if they are the old site's).`, { conflicts: plan.conflicts });
  if (!plan.write.length && !plan.remove.length) return { written: plan.unchanged[0] ?? wanted, replaced: [], unchanged: true };
  for (const r of plan.remove) {
    const d = await call("DELETE", `/domain/${encodeURIComponent(domain)}/zdns`, { id: Number(r.id) });
    if (!d.ok) throw refusal("remove", d);
  }
  if (plan.write.length) {
    const w = await call("POST", `/domain/${encodeURIComponent(domain)}/zdns`, { type: wanted.type, name, value: wanted.type === "CNAME" ? fqdn(wanted.content) : wanted.content, ttl: ttlOf(wanted.ttl) });
    if (!w.ok) throw refusal("write", w);
  }
  // LWS gives no identifier back: the record is found again in the zone.
  const after = await zone(domain);
  const written = after.find((x) => recordKey(x) === recordKey(wanted));
  if (!written) throw new ProviderError(EXIT.ERROR, `LWS answered, but ${wanted.type} ${wanted.name} does not read back.`);
  const stayed = plan.remove.filter((r) => after.some((x) => x.id === r.id));
  if (stayed.length) throw new ProviderError(EXIT.ERROR, `LWS answered, but what was to be replaced still reads back: ${stayed.map((r) => `${r.type} ${r.content}`).join("; ")}.`);
  return { written, replaced: plan.remove };
}

export async function deleteRecord(domain, id) {
  if (!/^\d+$/.test(String(id))) throw new ProviderError(EXIT.ERROR, `"${id}" is not an LWS record's identifier (registrar.mjs records shows them). Nothing was sent.`);
  const r = await call("DELETE", `/domain/${encodeURIComponent(domain)}/zdns`, { id: Number(id) });
  // 201: "does not exist or has already been deleted".
  if (Number(r.json?.code) === 201) return { deleted: false };
  if (!r.ok) throw refusal("remove", r);
  const after = await zone(domain);
  if (after.some((x) => x.id === String(id))) throw new ProviderError(EXIT.ERROR, `LWS answered, but the record ${id} still reads back.`);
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
