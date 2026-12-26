// index.mjs - The registrar module for Namecheap (scripts/registrar/contract.mjs): where a Namecheap
// domain points, read and changed through Namecheap's XML API, and the records of the zone it serves
// READ (decision D3); a record is written there by hand.
//
// What the module knows of Namecheap, read in its API documentation, its knowledge base and its
// official Go SDK on 14/10/2026:
//   - every call carries the account (ApiUser, UserName), its API key, and ClientIp: this machine's
//     public IPv4, which must be on the key's list of allowed addresses (IPv4 only). Calls are sent
//     as a form in a POST, the key never in an address;
//   - API access is granted to accounts with 20 domains, or a balance of 50 dollars, or 50 dollars
//     spent in two years: otherwise it is asked of Namecheap's support;
//   - answers are XML, Status="OK" or "ERROR" with numbered errors (1011102: a wrong key or access not
//     enabled; 1011150: this machine's address not allowed; 2019166 and 2016166: a domain the
//     account does not hold);
//   - a domain is named by its SLD and its TLD as Namecheap splits them (example + co.uk): the
//     account's own list of domains gives the split, and proves the domain is held;
//   - writing a record goes through setHosts, which REPLACES THE WHOLE ZONE (a record not sent is
//     deleted, and the mail setting not resent drops the MX records while the call says success):
//     the module reads the zone, never writes it; the record is added by hand (SETUP.md#records).
//
// Recettes only: HYPERVIBE_NAMECHEAP_API, a fake API on the loopback (anything else is ignored); with
// it, and only then, the keys may come from NAMECHEAP_USER and NAMECHEAP_API_KEY, and this machine's
// address from HYPERVIBE_NAMECHEAP_CLIENT_IP.

import { EXIT, ProviderError } from "../../../stack/contract.mjs";
import { nameServerList, sameNameServers } from "../../contract.mjs";
import { fqdn, txtText } from "../../../dns/contract.mjs";

const API = "https://api.namecheap.com/xml.response";
const IPV4_ECHO = "https://api.ipify.org";
const SETUP = "scripts/registrar/providers/namecheap/SETUP.md";
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

export const meta = {
  capability: "registrar",
  provider: "namecheap",
  displayName: "Namecheap",
  /** NameCheap, Inc. (IANA 1068), as the IANA list and the registries name it. */
  rdap: { ianaIds: [1068], names: [/namecheap/i] },
  /** Namecheap's own nameservers: dns1.registrar-servers.com (BasicDNS, PremiumDNS, FreeDNS) and
   *  dns1.namecheaphosting.com (its web hosting). */
  servesZones: [/(^|\.)registrar-servers\.com$/i, /(^|\.)namecheaphosting\.com$/i],
  secret: { item: "NAMECHEAP", fields: { user: "user", key: "api_key" }, label: "the Namecheap API key" },
  keysPage: "https://www.namecheap.com/support/api/intro/",
  /** What the guardrail asks before at Namecheap (rule 5c of hooks/rules.mjs): a Command that
   *  changes, whatever the method. Replayed by test-guard-coverage.mjs. */
  guard: [
    {
      host: "api.namecheap.com",
      change: "a Command that sets, creates, updates, deletes, renews, reactivates or transfers (this module's: namecheap.domains.dns.setCustom), whatever the method: every call goes to one address",
      asks: [
        'curl -s -G "https://api.namecheap.com/xml.response" --data-urlencode "Command=namecheap.domains.dns.setCustom" --data-urlencode "Nameservers=a.ns.example.net,b.ns.example.net"',
        'curl -s -X POST "https://api.namecheap.com/xml.response" --data-urlencode "Command=namecheap.domains.dns.setHosts"',
        'curl -s -G "https://api.namecheap.com/xml.response" --data-urlencode "Command=$CMD"',
      ],
      passes: [
        'curl -s -G "https://api.namecheap.com/xml.response" --data-urlencode "Command=namecheap.domains.getList"',
        'curl -s -G "https://api.namecheap.com/xml.response" --data-urlencode "Command=namecheap.domains.dns.getHosts"',
        'curl -s -G "https://api.namecheap.com/xml.response" --data-urlencode "Command=namecheap.users.getBalances"',
      ],
    },
  ],
  /** What the drift watch probes (hypervibe-watch, outside the harness): the API, without a key. */
  drift: [
    {
      id: "namecheap",
      label: "Namecheap API",
      url: "https://api.namecheap.com/xml.response",
      expect: [200, 400, 401, 403],
      note: "Namecheap answers in XML even on an error: what is watched is the address disappearing (404, 410).",
    },
  ],
  unsupported: {
    redirection: `${SETUP}#redirect`,
    setRedirection: `${SETUP}#redirect`,
    putRecord: `${SETUP}#records`,
    deleteRecord: `${SETUP}#records`,
  },
  notApplicable: ["inventory", "quotas", "snapshot", "remove", "rules", "subprocessor"],
};

let ctx = { credential: () => null, fetchImpl: fetch, base: API, loopback: false, envKeys: null, envIp: null, ip: null };

export function configure({ credential, fetchImpl, env = process.env } = {}) {
  const override = env.HYPERVIBE_NAMECHEAP_API;
  const loopback = Boolean(override && LOOPBACK.test(override));
  ctx = {
    credential: credential ?? (() => null),
    fetchImpl: fetchImpl ?? fetch,
    base: loopback ? `${override}/xml.response` : API,
    loopback,
    envKeys: loopback && env.NAMECHEAP_USER && env.NAMECHEAP_API_KEY ? { user: env.NAMECHEAP_USER, key: env.NAMECHEAP_API_KEY } : null,
    envIp: loopback ? env.HYPERVIBE_NAMECHEAP_CLIENT_IP || null : null,
    ip: null,
  };
}

function keys() {
  const k = ctx.loopback ? ctx.envKeys : ctx.credential();
  if (!k?.user || !k?.key) throw new ProviderError(EXIT.NOT_CONFIGURED, "The Namecheap API key is not readable here.", { procedure: `${SETUP}#keys` });
  return k;
}

/** This machine's public IPv4, which Namecheap wants with every call (and checks against the key's
 *  allowed addresses). Read once per process. */
async function clientIp() {
  if (ctx.ip) return ctx.ip;
  if (ctx.loopback) {
    if (!ctx.envIp) throw new ProviderError(EXIT.ERROR, "This machine's address (IPv4) could not be read: Namecheap needs it with every call. Nothing was sent.");
    ctx.ip = ctx.envIp;
    return ctx.ip;
  }
  let text = "";
  try {
    const res = await ctx.fetchImpl(IPV4_ECHO, { signal: AbortSignal.timeout(15000) });
    text = String(await res.text()).trim();
  } catch {
    text = "";
  }
  if (!IPV4.test(text)) throw new ProviderError(EXIT.ERROR, "This machine's address (IPv4) could not be read: Namecheap needs it with every call. Nothing was sent.", { procedure: `${SETUP}#address` });
  ctx.ip = text;
  return ctx.ip;
}

const decode = (s) => String(s ?? "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const attr = (tag, name) => {
  const m = new RegExp(`\\b${name}="([^"]*)"`, "i").exec(tag);
  return m ? decode(m[1]) : null;
};
const tags = (xml, name) => [...String(xml).matchAll(new RegExp(`<${name}\\b[^>]*>`, "gi"))].map((m) => m[0]);

/** One call, as a form in a POST: {status, errors: [{number, text}], xml}. A network failure, or an
 *  answer that is not Namecheap's, throws: never "nothing there". */
async function call(command, params = {}) {
  const k = keys();
  const form = new URLSearchParams({ ApiUser: k.user, ApiKey: k.key, UserName: k.user, ClientIp: await clientIp(), Command: command, ...params });
  let res;
  let xml = "";
  try {
    res = await ctx.fetchImpl(ctx.base, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form.toString(), signal: AbortSignal.timeout(30000) });
    xml = await res.text();
  } catch (e) {
    throw new ProviderError(EXIT.ERROR, `Namecheap did not answer (${e.name === "TimeoutError" ? "timeout" : e.message}). Nothing can be concluded.`);
  }
  if (res.status === 405) throw new ProviderError(EXIT.ERROR, "Namecheap limits the calls (50 a minute, 700 an hour): wait, then retry. Nothing can be concluded.");
  const status = /<ApiResponse\b[^>]*\bStatus="([^"]+)"/i.exec(xml)?.[1] ?? null;
  if (!status) throw new ProviderError(EXIT.ERROR, `Namecheap answered something that is not its API's answer (HTTP ${res.status}). Nothing can be concluded.`);
  const errors = [...xml.matchAll(/<Error\b[^>]*\bNumber="(\d+)"[^>]*>([\s\S]*?)<\/Error>/gi)].map((m) => ({ number: m[1], text: decode(m[2]).trim() }));
  return { status: status.toUpperCase(), errors, xml };
}

/** Namecheap's own words for a refusal, by its error number (they never carry the key). */
function refusal(step, r) {
  const first = r.errors[0] ?? { number: "", text: "an error without a number" };
  const said = `${first.text.replace(/\.$/, "")}${first.number ? ` (${first.number})` : ""}`;
  if (["1011102", "1010102", "1011101", "1010101"].includes(first.number)) {
    return new ProviderError(EXIT.ERROR, `Namecheap refused (${step}): ${said}. The key is wrong, or API access is not enabled on the account.`, { step, apiCode: first.number, procedure: `${SETUP}#keys` });
  }
  if (first.number === "1011150") {
    return new ProviderError(EXIT.ERROR, `Namecheap refused (${step}): ${said}. This machine's address is not among those the key allows: add it.`, { step, apiCode: first.number, procedure: `${SETUP}#address` });
  }
  if (/^10171\d\d$/.test(first.number) || first.number === "1017411") {
    return new ProviderError(EXIT.ERROR, `Namecheap refused (${step}): ${said}. Namecheap locked the access after too many attempts: wait, then retry.`, { step, apiCode: first.number });
  }
  const busy = first.number === "500000" ? " Namecheap limits the calls: wait, then retry." : "";
  return new ProviderError(EXIT.ERROR, `Namecheap refused (${step}): ${said}.${busy}`, { step, ...(first.number ? { apiCode: first.number } : {}) });
}
const NOT_HELD = ["2019166", "2016166"];

export async function check() {
  const k = keys();
  const r = await call("namecheap.users.getBalances");
  if (r.status !== "OK") throw refusal("check", r);
  // No call names the account: the API user is the account.
  return { account: k.user };
}

/** The domain as Namecheap splits it (SLD + TLD), read in the account's list: it proves the account
 *  holds it (rule 4) and splits a co.uk as Namecheap does. */
async function split(domain) {
  const r = await call("namecheap.domains.getList", { SearchTerm: domain, PageSize: "100" });
  if (r.status !== "OK") throw refusal("read", r);
  const name = tags(r.xml, "Domain").map((t) => String(attr(t, "Name") ?? "").toLowerCase()).find((n) => n === domain);
  if (!name) throw new ProviderError(EXIT.NOT_FOUND, `The Namecheap account does not hold ${domain}.`);
  const [sld, ...rest] = name.split(".");
  return { SLD: sld, TLD: rest.join(".") };
}

async function readNameServers(domain, parts) {
  const r = await call("namecheap.domains.dns.getList", parts);
  if (r.status !== "OK") {
    if (NOT_HELD.includes(r.errors[0]?.number)) throw new ProviderError(EXIT.NOT_FOUND, `The Namecheap account does not hold ${domain}.`);
    throw refusal("read", r);
  }
  const result = tags(r.xml, "DomainDNSGetListResult")[0] ?? "";
  const list = [...r.xml.matchAll(/<Nameserver>([^<]*)<\/Nameserver>/gi)].map((m) => decode(m[1]).trim().toLowerCase().replace(/\.$/, "")).filter(Boolean);
  return { list, ours: String(attr(result, "IsUsingOurDNS") ?? "").toLowerCase() === "true" };
}

export async function nameServers(domain) {
  const parts = await split(domain);
  const { list, ours } = await readNameServers(domain, parts);
  return { nameServers: list, own: ours };
}

export async function setNameServers(domain, servers) {
  const list = nameServerList(servers);
  const parts = await split(domain);
  const r = await call("namecheap.domains.dns.setCustom", { ...parts, Nameservers: list.join(",") });
  if (r.status !== "OK" || !/\bUpdated="true"/i.test(r.xml)) throw r.status === "OK" ? new ProviderError(EXIT.ERROR, `Namecheap answered without saying the nameservers of ${domain} were updated. Nothing can be concluded.`, { step: "update" }) : refusal("update", r);
  const now = (await readNameServers(domain, parts)).list;
  return { sent: list, nameServers: now, pending: !sameNameServers(now, list) };
}

/** The records of the zone Namecheap serves (BasicDNS), read only. */
export async function records(domain, filter = {}) {
  const parts = await split(domain);
  const r = await call("namecheap.domains.dns.getHosts", parts);
  if (r.status !== "OK") {
    if (r.errors[0]?.number === "2030288") throw new ProviderError(EXIT.ERROR, `${domain} does not use Namecheap's DNS: its records live where its nameservers point.`, { apiCode: "2030288" });
    throw refusal("zone", r);
  }
  const out = tags(r.xml, "host").map((t) => {
    const type = String(attr(t, "Type") ?? "").toUpperCase();
    const host = String(attr(t, "Name") ?? "@");
    const name = host === "@" || host === "" ? domain : `${fqdn(host)}.${domain}`;
    const address = attr(t, "Address") ?? "";
    return {
      id: String(attr(t, "HostId") ?? ""),
      type,
      name,
      content: type === "TXT" ? txtText(address) : type === "CNAME" || type === "MX" ? fqdn(address) : address.trim(),
      ...(Number(attr(t, "TTL")) > 0 ? { ttl: Number(attr(t, "TTL")) } : {}),
      ...(type === "MX" && attr(t, "MXPref") !== null ? { priority: Number(attr(t, "MXPref")) } : {}),
    };
  });
  return out.filter((x) => (!filter.name || x.name === fqdn(filter.name)) && (!filter.type || x.type === String(filter.type).toUpperCase()));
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
