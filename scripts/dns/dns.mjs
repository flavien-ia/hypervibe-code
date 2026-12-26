#!/usr/bin/env node
// dns.mjs - The dns capability's facade: the zone that serves a domain, its records, the routing of
// its addresses (scripts/dns/contract.mjs). Skills and scripts call this, never a module: the
// module is the one the project's stack resolves (scripts/stack/resolve.mjs), configured here with
// the key where this harness keeps it (scripts/dns/credentials.mjs).
//
// What depends on no provider is carried here, on top of the module's verbs and public DNS
// (public.mjs): carrying what a domain already carries into its new zone before its nameservers
// move (the corrective 3.4.11: a zone the API creates starts empty), the zone a name falls under
// and who serves it (decision D3), the account the module acts on, recorded once (rule 2).
//
//   node dns.mjs providers
//   node dns.mjs requirements | status | quotas | rules | subprocessor [--project-dir <d>]
//   node dns.mjs subprocessor --apply --domain <d> [--project-dir <d>]
//                                              the zone host's entry in the project's privacy
//                                              registry, worded by its module, written only while
//                                              its routing carries the domain's mail (decision C20):
//                                              read at the zone host when the key allows, in public
//                                              DNS otherwise; else nothing is written, and it says why
//   node dns.mjs account [--set <id>]          the account the gestures are made on (rule 2)
//   node dns.mjs cut <name>                    public DNS: the zone a name falls under, its nameservers,
//                                              who serves it among the shipped modules, and whether
//                                              the registry signs it (dnssec: signed true, false, or
//                                              null with its error when it could not be read)
//   node dns.mjs apex-redirect <domain>        the web, without a key: whether the BARE domain sends its
//                                              visitors to https://www.<domain> (a stack that keeps the
//                                              zone at the registrar: the site answers `www`, the bare
//                                              domain is redirected there by the registrar)
//   node dns.mjs relay <domain>                public DNS: the domain's mail servers, and whether they
//                                              are a zone host's routing of addresses (relayed: its
//                                              addresses forward to another mailbox), read without a key
//   node dns.mjs zone <domain>                 the account's zone that serves the domain, or null
//   node dns.mjs zones                         every zone of the account
//   node dns.mjs create-zone <apex>            found or created; its nameservers
//   node dns.mjs delete-zone <apex> --confirm <apex>   on a named request only (rule 7, D2)
//   node dns.mjs records <domain> [--name <n>] [--type <t>]
//   node dns.mjs put <domain> [--replace] [--purpose <word>] [--project-dir <d>]
//                                              records as a JSON list on the standard input (rule 5);
//                                              those written are recorded in the project's manifest by
//                                              their identifier, those removed leave it (decision D2)
//   node dns.mjs delete-record <domain> <id>   (its manifest entry goes with it)
//   node dns.mjs carry <domain> [--copy]       what the domain carries now, and what its zone lacks;
//                                              with --copy, writes what it lacks, then reads again
//   node dns.mjs forwarding status|enable|rules <domain>
//   node dns.mjs forwarding add <domain> --from <address> --to <mailbox>
//   node dns.mjs forwarding catch-all <domain> --to <mailbox> | --off
//   node dns.mjs remove-route <domain> <id>    one routing rule, by its identifier (rule 7)
//   node dns.mjs destinations [--add <mailbox>]   the account's mailboxes the routing may forward to
//   node dns.mjs ai-crawlers <domain>          whether the zone host turns AI robots away (read only)
//   node dns.mjs inventory [--project-dir <d>] the zone, the records written for the project and the
//                                              routed addresses its manifest records
//   node dns.mjs snapshot <domain>             the zone's records, for /save-project
//
// One JSON object on stdout, never a key. Exit codes: those of scripts/stack/contract.mjs (EXIT):
// 0 done, 1 an error or a read that failed (never "nothing there"), 2 and 3 a closed vault, 4 absent,
// 6 not supported by the provider (with its procedure), 7 not set up. `carry` exits 1 while the zone
// still lacks something, saying what (`reason`: "missing", "unread", "no-zone").

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, ProviderError } from "../stack/contract.mjs";
import { applyEntry } from "../privacy/apply-entry.mjs";
import { loadModule, machineEntry, resolveProvider } from "../stack/resolve.mjs";
import { settledFor } from "../stack/settled.mjs";
import { everyModule } from "../stack/modules.mjs";
import * as credentials from "./credentials.mjs";
import { DOMAIN, MANIFEST_KINDS, fqdn, normaliseDomain, recordKey } from "./contract.mjs";
import { askEverywhere, delegationSigning, servedBy, survey, zoneCut } from "./public.mjs";
import { manifestExistant } from "../manifest/locate.mjs";

// What the drift watch probes for public DNS (lot 8 step 8j): hypervibe-watch reads it here.
export { DRIFT } from "./public.mjs";

const EMAIL = /^[^\s@"'`$<>()]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

const HERE = dirname(fileURLToPath(import.meta.url));

/** The modules of a capability this harness ships: [{provider, capability, meta}]. */
async function shipped(capability) {
  return (await everyModule(capability)).map(({ provider, module }) => ({ provider, capability, meta: module.meta ?? {}, module }));
}

/** The zone hosts this harness ships. */
export const shippedProviders = () => shipped("dns");

/** The machine's entry for the zone host `provider` (the person's or the organisation's choice), in
 *  the stack in view when the machine carries several: read by the resolver's rule, never the file
 *  on its own (stack/resolve.mjs machineEntry). */
const machineDns = (provider, { projectDir, env = process.env } = {}) => machineEntry("dns", { projectDir, env, provider });

/** Opens the zone host of a project: its module, configured with the key where this harness keeps
 *  it and with the account recorded (rule 2). The account a machine recorded holds for every
 *  project that keeps the same provider, even when the project names the provider alone.
 *  `module`, `credential`, `fetchImpl`, `env`: recettes only. */
export async function openDns({ projectDir = process.cwd(), module, options, source, credential, fetchImpl, env = process.env } = {}) {
  const dir = resolvePath(projectDir);
  const resolved = module
    ? { provider: module.meta.provider, source: source ?? "injected", options: options ?? {}, module }
    : await loadModule("dns", { projectDir: dir, env });
  const mod = resolved.module;
  const opts = { ...(resolved.options ?? {}) };
  if (!opts.accountId) {
    const { entry } = machineDns(resolved.provider, { projectDir: dir, env });
    if (entry?.provider === resolved.provider && entry.accountId) opts.accountId = entry.accountId;
  }
  // A module that delegates to the domain's registrar holds no key of its own (meta.secret null).
  const read = credential ?? (mod.meta.secret ? credentials.managementCredential(mod.meta.secret) : () => null);
  if (typeof mod.configure === "function") mod.configure({ credential: read, options: opts, projectDir: dir, fetchImpl, env });
  return { provider: resolved.provider, displayName: mod.meta.displayName, source: resolved.source, module: mod, projectDir: dir, options: opts, credential: read, fetchImpl, env };
}

/** A domain as given on a command line: normalised, else refused before anything is asked. */
function domainArg(value, what = "domain") {
  const d = normaliseDomain(value);
  if (!d) throw new ProviderError(EXIT.ERROR, `Not a ${what}: "${value ?? ""}" (a name like monsite.fr, without https:// nor a path). Nothing was done.`);
  return d;
}

/** The zone that serves `domain` on the account, or a ProviderError 4 after a read that worked. */
async function zoneOrAbsent(dns, domain) {
  const zone = await dns.module.zoneOf(domain);
  if (!zone) throw new ProviderError(EXIT.NOT_FOUND, `No zone of the account serves ${domain}: connect the domain with /add-domain first.`);
  return zone;
}

/** The zone a name falls under in PUBLIC DNS, and who serves it among the zone hosts and the
 *  registrars this harness ships (decision D3): a subdomain is said as such, with its zone. */
export async function cut(name, { env = process.env } = {}) {
  const domain = domainArg(name, "name");
  const c = await zoneCut(domain, { env });
  if (!c.ok) throw new ProviderError(EXIT.ERROR, `${c.error} Nothing can be concluded about ${domain}.`);
  const by = servedBy(c.nameServers, [...(await shipped("dns")), ...(await shipped("registrar"))]);
  // DNSSEC at the registry: a signed delegation must be settled before the nameservers move. A read
  // that failed says so (signed: null), never "not signed".
  const signing = await delegationSigning(c.apex, { env });
  return {
    name: domain,
    apex: c.apex,
    subdomain: domain !== c.apex,
    nameServers: c.nameServers,
    servedBy: by ? { capability: by.capability, provider: by.provider, displayName: by.meta.displayName ?? by.provider } : null,
    dnssec: signing.ok ? { signed: signing.signed, ds: signing.ds } : { signed: null, error: signing.error },
  };
}

/** Whether the BARE domain sends its visitors to its `www`, read on the web itself, without a key
 *  (decision of 20/11/2026): in a stack that keeps a domain's zone at its registrar the site answers
 *  `www.<domain>`, and the registrar's web redirection sends the bare domain there. Asked in http
 *  (what a registrar's redirection answers everywhere), then in https, which a registrar may not
 *  serve for the bare domain: `https` says so (true, false, or null when it could not be asked),
 *  never taken for the redirection failing. {domain, redirects, status, to, permanent, https}; a
 *  read that failed is an error, never "no redirection". `fetchImpl`: recettes only. */
export async function apexRedirect(name, { fetchImpl = fetch } = {}) {
  const domain = domainArg(name, "domain");
  const wanted = `www.${domain}`;
  const ask = async (scheme) => {
    const res = await fetchImpl(`${scheme}://${domain}/`, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(15000) });
    let to = null;
    try {
      to = res.headers.get("location") ? new URL(res.headers.get("location"), `${scheme}://${domain}/`) : null;
    } catch {
      to = null;
    }
    const redirected = [301, 302, 303, 307, 308].includes(res.status) && to !== null;
    return { status: res.status, to: to ? to.href : null, redirects: redirected && to.protocol === "https:" && to.hostname.toLowerCase() === wanted, permanent: redirected ? [301, 308].includes(res.status) : null };
  };
  let plain;
  try {
    plain = await ask("http");
  } catch (e) {
    throw new ProviderError(EXIT.ERROR, `${domain} did not answer on the web (${e?.name === "TimeoutError" ? "timeout" : e?.cause?.code ?? e?.message ?? e}): nothing can be concluded about its redirection. A redirection just set takes from a few minutes to an hour to answer.`);
  }
  let https = null;
  try {
    https = (await ask("https")).redirects;
  } catch {
    // A registrar's redirection often answers in http only: said, never an error of its own.
    https = false;
  }
  return { domain, wanted: `https://${wanted}/`, redirects: plain.redirects, status: plain.status, to: plain.to, permanent: plain.permanent, https };
}

/** Whether a domain's addresses are only RELAYED by a zone host's routing of addresses, rather than
 *  kept in real mailboxes: its mail servers read in public DNS (no key at all, so that any harness
 *  can ask, the collaborator's included), each matched against the routing servers the shipped
 *  modules declare (meta.forwardingMx). A message sent to such an address goes on to another
 *  mailbox, which may file it as spam: a contact form never sends there by default (the corrective
 *  3.4.13). {domain, mx, relayed, by}; a read that failed is an error, never "not relayed". */
export async function relay(name, { env = process.env } = {}) {
  const domain = domainArg(name, "domain");
  // Every resolver is asked (askEverywhere): one resolver's absence is not the domain's, and a relay
  // read absent leaves the zone host out of the privacy registry (C20; final review, 20/10/2026).
  const r = await askEverywhere(domain, "MX", { env });
  if (!r.ok) throw new ProviderError(EXIT.ERROR, `The mail servers of ${domain} could not be read in public DNS: nothing can be concluded.`);
  const mx = r.records.filter((x) => x.type === "MX").sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0)).map((x) => fqdn(x.content));
  const routing = (await shipped("dns")).filter((m) => Array.isArray(m.meta.forwardingMx) && m.meta.forwardingMx.length);
  const by = mx.length ? routing.find((m) => mx.every((host) => m.meta.forwardingMx.some((re) => re.test(host)))) ?? null : null;
  return { domain, mx, relayed: Boolean(by), by: by ? { provider: by.provider, displayName: by.meta.displayName ?? by.provider } : null };
}

/** Whether the mail of the domain a site's address falls under goes through a zone host's routing:
 *  the zone apex of the name, then its mail servers (relay), both in public DNS, without a key. For
 *  the privacy audit, which starts from the site's own addresses (www.monsite.fr) (lot 8, step 8i).
 *  {name, apex, mx, relayed, by, key}: `key`, the registry entry of the zone host whose routing
 *  carries that mail (its module's subprocessor). A read that failed is an error, never "not
 *  relayed". */
export async function siteRelay(name, { env = process.env } = {}) {
  const domain = domainArg(name, "name");
  const c = await zoneCut(domain, { env });
  if (!c.ok) throw new ProviderError(EXIT.ERROR, `${c.error} Nothing can be concluded about ${domain}.`);
  const r = await relay(c.apex, { env });
  const mod = r.by ? (await shipped("dns")).find((m) => m.provider === r.by.provider)?.module : null;
  const key = typeof mod?.subprocessor === "function" ? ((await mod.subprocessor({}))?.key ?? null) : null;
  return { name: domain, apex: c.apex, mx: r.mx, relayed: r.relayed, by: r.by, key };
}

/** Whether the zone host carries the mail sent to the domain's addresses: its routing as the zone
 *  host reads it, when the key allows; otherwise the domain's mail servers in public DNS, the
 *  routing's own (relay), so that a harness without the key, the collaborator's, can tell too.
 *  {routed, read: "zone host"|"public DNS", reason}. A read that failed is an error, never "not
 *  routed" (decision C20 of 16/10/2026). */
export async function routesMail(dns, domain, { env = dns.env ?? process.env } = {}) {
  const mod = dns.module;
  if (typeof mod.forwarding === "function") {
    try {
      const zone = await mod.zoneOf(domain);
      if (zone) {
        const state = await mod.forwarding(zone);
        const routed = state?.enabled === true;
        return { routed, read: "zone host", reason: routed ? null : `${dns.displayName} does not route the mail of ${domain}.` };
      }
    } catch (e) {
      // No key here, or the vault closed: public DNS tells it as well. "No key here" is a 7, on a
      // machine that could hold one as in a harness that never holds one (the collaborator's): a 6
      // there once sent the only gesture the collaborator's audit gives (subprocessor --apply) to an
      // error every time (final review, 20/10/2026; one code for it since 1.14).
      if (!(e instanceof ProviderError) || ![EXIT.NOT_CONFIGURED, EXIT.LOCKED, EXIT.EXPIRED].includes(e.code)) throw e;
    }
  }
  const r = await relay(domain, { env });
  const routed = r.by?.provider === dns.provider;
  const reason = routed ? null : r.by ? `The mail of ${domain} goes through ${r.by.displayName}, not ${dns.displayName}.` : `The mail of ${domain} does not go through ${dns.displayName}'s routing.`;
  return { routed, read: "public DNS", reason };
}

/** The site's own folder in a project: apps/web in a monorepo, the root otherwise. */
function webDirOf(projectDir) {
  const root = resolvePath(projectDir);
  return existsSync(join(root, "apps", "web", "package.json")) ? join(root, "apps", "web") : root;
}

/** The zone host's entry in the project's privacy registry, worded by its module and written by the
 *  registry's own script, which checks it field by field; only while the zone host's routing carries
 *  the domain's mail (decision C20 of 16/10/2026). Otherwise nothing is written, and the answer says
 *  why (lot 8, step 8i). */
export async function declareSubprocessor(dns, domain, { projectDir = dns.projectDir, env = dns.env ?? process.env } = {}) {
  const sub = typeof dns.module.subprocessor === "function" ? await dns.module.subprocessor({}) : null;
  if (!sub?.entry) throw new ProviderError(EXIT.UNSUPPORTED, `${dns.displayName} gives no registry entry of its own.`);
  const routing = await routesMail(dns, domain, { env });
  if (!routing.routed) {
    return { key: sub.key, domain, routed: false, read: routing.read, applied: false, reason: `${routing.reason} It is no subprocessor of the project for this domain: nothing was written.` };
  }
  // A project marked as a private tool keeps no registry: the script says so, and writes nothing
  // (the helper every facade shares since 6.44).
  return { key: sub.key, domain, routed: true, read: routing.read, ...applyEntry(webDirOf(projectDir), sub.entry) };
}

/** What the domain's current DNS carries, and what its zone lacks; with `copy`, writes what it lacks
 *  (record by record, each through the module's putRecords: rule 6 holds), then reads the zone again.
 *  The zone must be the domain's own (a domain whose nameservers are about to move to it). */
export async function carry(dns, domain, { copy = false, env = process.env } = {}) {
  const found = await survey(domain, { env });
  const base = { domain, found: { mail: found.mail, names: found.names }, wildcard: found.wildcard, dkimFound: found.dkimFound, unread: found.unread };
  const zone = await dns.module.zoneOf(domain);
  if (!zone) return { ok: false, reason: "no-zone", ...base, error: `No zone of the account serves ${domain}: create it first (/add-domain).` };
  if (fqdn(zone.name) !== domain) {
    return { ok: false, reason: "not-apex", ...base, zone: zone.name, error: `${domain} falls under the zone ${zone.name}: its nameservers do not move, nothing is to be carried.` };
  }
  const lacking = async () => {
    const have = new Set((await dns.module.records(zone)).map(recordKey));
    return [...found.mail, ...found.names].filter((r) => !have.has(recordKey(r)));
  };
  let missing = await lacking();
  const copied = [];
  const failed = [];
  if (copy && found.ok) {
    for (const r of missing) {
      try {
        const w = await dns.module.putRecords(zone, [{ type: r.type, name: r.name, content: r.content, ...(r.type === "MX" ? { priority: r.priority } : {}) }], { replace: false });
        if (w.written.length || w.unchanged.length) copied.push(r);
        else failed.push({ record: r, error: "not written" });
      } catch (e) {
        failed.push({ record: r, error: e.message });
      }
    }
    missing = await lacking();
  }
  const receivesMail = found.mail.some((r) => r.type === "MX");
  const sends = found.mail.some((r) => r.type === "TXT" && r.name === domain && /^v=spf1\b/i.test(r.content));
  const out = {
    ...base,
    ok: found.ok && missing.length === 0,
    receivesMail,
    missing,
    copied,
    failed,
    dkimUnknown: (receivesMail || sends) && found.dkimFound.length === 0,
    notes: [
      "Read through public DNS: a DKIM key under a selector of its own, SRV records and names outside the surveyed list are not seen.",
      ...(found.wildcard ? ["The domain answers any name (a wildcard, usually the registrar's parking): the common names it answers are not carried."] : []),
      ...(copy && !found.ok ? ["Some names could not be read: nothing was written, read again before switching."] : []),
    ],
  };
  if (!found.ok) return { ...out, ok: false, reason: "unread", error: "Some names could not be read: nothing can be concluded about them." };
  return missing.length ? { ...out, reason: "missing" } : out;
}

/** What the project's manifest records of its zone, of the records written for it and of its
 *  routed addresses (MANIFEST_KINDS), each read at the zone host by what identifies it: a zone by
 *  its name, its identifier compared with the one recorded; a record by its identifier in its zone;
 *  an address by its rule in its zone. Never a record the manifest does not name, and a zone that
 *  could not be read is an error, never "gone" (rule 1). */
export async function inventory(dns) {
  const file = manifestExistant(dns.projectDir);
  if (!file) return { manifest: "absent", zones: [], records: [], routes: [] };
  let m;
  try {
    m = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { manifest: "unreadable", file, zones: [], records: [], routes: [] };
  }
  const resources = (Array.isArray(m?.resources) ? m.resources : []).map((r) => ({ ...r, ...(r.fields ?? {}) }));
  const zones = [];
  for (const r of resources.filter((x) => x.kind === MANIFEST_KINDS.zone)) {
    const name = fqdn(r.name);
    const z = await dns.module.zoneOf(name);
    const own = z && fqdn(z.name) === name ? z : null;
    const recordedId = r.id ?? null;
    // A name that is no zone of its own (a subdomain) is said under the zone it falls under, never
    // taken for that zone.
    zones.push({ name, recordedId, found: Boolean(own), ...(own ? { id: own.id, status: own.status, sameId: recordedId === null || recordedId === own.id } : z ? { fallsUnder: z.name } : {}), ...(r.shared ? { shared: true } : {}) });
  }
  const routes = [];
  const rulesOf = new Map();
  for (const r of resources.filter((x) => x.kind === MANIFEST_KINDS.route)) {
    const address = String(r.name ?? "").trim().toLowerCase();
    const domain = fqdn(r.zone ?? address.split("@")[1] ?? "");
    const zone = DOMAIN.test(domain) ? await dns.module.zoneOf(domain) : null;
    if (!zone) {
      routes.push({ address, zone: domain || null, found: false, reason: "no-zone" });
      continue;
    }
    // The catch-all has no rule of its own: it is read on its own entry (forwarding's catchAll),
    // never looked for among the rules, where it was always "missing" while it still took every
    // unnamed address of the domain (final review, 20/10/2026). A read that failed is unknown.
    if (r.catchAll === true || r.catchAll === "true") {
      if (typeof dns.module.forwarding !== "function") {
        routes.push({ address, zone: zone.name, catchAll: true, found: null, reason: "unsupported" });
        continue;
      }
      const state = await dns.module.forwarding(zone);
      if (state.catchAllUnread !== undefined) routes.push({ address, zone: zone.name, catchAll: true, found: null, reason: `unread: ${state.catchAllUnread}` });
      else routes.push({ address, zone: zone.name, catchAll: true, found: Boolean(state.catchAll), ...(state.catchAll ? { to: state.catchAll, enabled: true } : {}), ...(r.shared ? { shared: true } : {}) });
      continue;
    }
    if (typeof dns.module.forwardingRules !== "function") {
      routes.push({ address, zone: zone.name, found: null, reason: "unsupported" });
      continue;
    }
    if (!rulesOf.has(zone.id)) rulesOf.set(zone.id, await dns.module.forwardingRules(zone));
    const rule = rulesOf.get(zone.id).find((x) => x.from === address);
    routes.push({ address, zone: zone.name, found: Boolean(rule), ...(rule ? { id: rule.id, to: rule.to, enabled: rule.enabled } : {}), ...(r.shared ? { shared: true } : {}) });
  }
  // The records the facade wrote for the project (recordWritten), each read by its identifier in
  // its zone: still there with its value, or gone.
  const records = [];
  const live = new Map();
  // A record a registrar wrote for the project (`at`: registrar:<provider>, decision D3) is in no zone
  // of the zone host: /delete-project reads it at that registrar (scripts/delete-project/_zone.mjs).
  for (const r of resources.filter((x) => x.kind === MANIFEST_KINDS.record && x.id && !String(x.at ?? "").startsWith("registrar:"))) {
    const id = String(r.id);
    const zoneName = fqdn(r.zone ?? "");
    const zone = DOMAIN.test(zoneName) ? await dns.module.zoneOf(zoneName) : null;
    const said = { id, name: fqdn(r.name), type: r.type ?? null, ...(r.purpose ? { purpose: r.purpose } : {}), ...(r.shared ? { shared: true } : {}) };
    if (!zone) {
      records.push({ ...said, zone: zoneName || null, found: false, reason: "no-zone" });
      continue;
    }
    if (!live.has(zone.id)) live.set(zone.id, await dns.module.records(zone));
    const hit = live.get(zone.id).find((x) => String(x.id) === id);
    records.push({ ...said, zone: zone.name, zoneId: zone.id, found: Boolean(hit), ...(hit ? { type: String(hit.type).toUpperCase(), content: hit.content } : {}) });
  }
  return { manifest: "read", file, zones, records, routes };
}

/** One entry of the project's manifest added or removed through its own script (never written here
 *  by hand): null when done, else what the script answered. Asynchronous: a blocking child process
 *  froze the event loop of the process the facade runs in (5f's recette lost its loopback fake). */
function manifestCall(projectDir, args) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [join(HERE, "..", "manifest", "manifest.mjs"), ...args, "--project-dir", projectDir], { windowsHide: true });
    let said = "";
    child.stdout.on("data", (d) => (said += d));
    child.stderr.on("data", (d) => (said += d));
    child.on("error", (e) => done(String(e?.message ?? e).slice(0, 200)));
    child.on("close", (code) => done(code === 0 ? null : (said || `exit ${code}`).trim().slice(0, 200)));
  });
}

/** The records the harness has just written for a project, recorded in its manifest by their
 *  identifier (MANIFEST_KINDS.record, decision D2): /delete-project then shows them one by one,
 *  and keeps them unless the person names them. The zone is read back once to learn each
 *  identifier. What is recorded: the record's type, name and zone, and what it is for (`purpose`),
 *  never its value. A project without a manifest records nothing, and says so; a record that could
 *  not be recorded is said, never taken for recorded. */
export async function recordWritten(dns, zone, written, { purpose = null } = {}) {
  if (!written?.length) return { manifest: "nothing written", recorded: [] };
  if (!dns.projectDir || !manifestExistant(dns.projectDir)) return { manifest: "absent", recorded: [] };
  const live = await dns.module.records(zone);
  const recorded = [];
  const notRecorded = [];
  for (const w of written) {
    const hit = live.find((r) => recordKey(r) === recordKey(w));
    if (!hit?.id) {
      notRecorded.push({ type: w.type, name: fqdn(w.name), why: "not read back with an identifier" });
      continue;
    }
    const entry = { type: String(hit.type).toUpperCase(), name: fqdn(hit.name), id: String(hit.id) };
    const failed = await manifestCall(dns.projectDir, ["add", "--kind", MANIFEST_KINDS.record, "--name", entry.name, "--id", entry.id, "--field", `zone=${fqdn(zone.name)}`, "--field", `type=${entry.type}`, ...(purpose ? ["--field", `purpose=${purpose}`] : []), "--added-by", "dns"]);
    if (failed) notRecorded.push({ ...entry, why: failed });
    else recorded.push(entry);
  }
  return { manifest: "read", recorded, ...(notRecorded.length ? { notRecorded } : {}) };
}

/** The manifest's entries of records the facade has just removed from the zone (`put --replace`,
 *  `delete-record`): a record gone is no longer the project's to show. Only entries the manifest
 *  holds; nothing else of the manifest is touched. */
export async function forgetRecords(dns, ids) {
  const file = dns.projectDir ? manifestExistant(dns.projectDir) : null;
  if (!file || !ids?.length) return [];
  let held;
  try {
    held = new Set((JSON.parse(readFileSync(file, "utf8")).resources ?? []).filter((r) => r.kind === MANIFEST_KINDS.record && r.id).map((r) => String(r.id)));
  } catch {
    return [];
  }
  const forgotten = [];
  for (const id of ids.map(String).filter((x) => held.has(x))) if (!(await manifestCall(dns.projectDir, ["remove", "--kind", MANIFEST_KINDS.record, "--id", id]))) forgotten.push(id);
  return forgotten;
}

/** The records of a domain's zone as the zone host holds them, for /save-project: enough to write
 *  them again elsewhere (type, name, value, priority, TTL, proxied), never a secret. */
export async function snapshot(dns, domain) {
  const zone = await zoneOrAbsent(dns, domain);
  const records = await dns.module.records(zone);
  return { zone: zone.name, takenAt: new Date().toISOString(), count: records.length, records: records.map(({ id, ...r }) => r) };
}

/** The address of a domain a rule routes: a valid address of that very domain, else refused before
 *  anything is asked. */
function routedAddress(value, domain) {
  const address = String(value ?? "").trim().toLowerCase();
  if (!EMAIL.test(address) || address.split("@")[1] !== domain) throw new ProviderError(EXIT.ERROR, `--from takes an address of ${domain} (like contact@${domain}). Nothing was done.`);
  return address;
}

/** A mailbox the routing forwards to: an address, never a secret (contract, rule 8). */
function mailbox(value, what = "--to") {
  const address = String(value ?? "").trim().toLowerCase();
  if (!EMAIL.test(address)) throw new ProviderError(EXIT.ERROR, `${what} takes the address of an existing mailbox. Nothing was done.`);
  return address;
}

/** The account the gestures are made on (rule 2), and, with `set`, the one recorded for this
 *  machine: only one the key reaches, read at the provider, never a value recorded blind. */
export async function account(dns, { set = null } = {}) {
  if (set === null) return { account: await dns.module.account() };
  const wanted = String(set).trim();
  dns.module.configure({ credential: dns.credential, options: { ...dns.options, accountId: wanted }, projectDir: dns.projectDir, fetchImpl: dns.fetchImpl, env: dns.env });
  const seen = await dns.module.account();
  if (seen.id !== wanted) throw new ProviderError(EXIT.ERROR, `The key does not reach the account ${wanted}. Nothing was recorded.`);
  // Written back where it was read (`modules`): the manifest's first level, or, on a machine that
  // names its stacks, the stack in view (its only one, when it carries one) and no other. An entry
  // there that names another zone host is replaced, as it always was.
  const { file, manifest, modules, stacks, entry: before } = machineDns(dns.provider, { projectDir: dns.projectDir, env: dns.env });
  // Several stacks on this machine and none in view: no place is designated, and none is guessed.
  if (!modules) {
    throw new ProviderError(
      EXIT.NOT_CONFIGURED,
      `This machine carries several stacks (${stacks.join(", ")}) and none is in view: nothing says which one the account ${wanted} is recorded for. Name the stack ("stack": "<id>" in the project's .hypervibe/stack.json, or HYPERVIBE_STACK_ID=<id> where there is no project), then run this again. Nothing was recorded.`,
      { reason: "stack-unnamed", stacks },
    );
  }
  const entry = before?.provider === dns.provider ? { ...before } : { provider: dns.provider };
  modules.dns = { ...entry, accountId: wanted };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return { account: seen, recorded: file };
}

// ─── CLI ─────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--copy" || a === "--replace" || a === "--off" || a === "--apply") flags[a.slice(2)] = true;
    else if (a.startsWith("--")) {
      flags[a.slice(2)] = argv[i + 1];
      i += 1;
    } else positional.push(a);
  }
  return { flags, positional };
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
}

const USAGE = "Usage: dns.mjs providers | requirements | status | quotas | rules | subprocessor [--apply --domain <d>] | account [--set <id>] | cut <name> | apex-redirect <domain> | relay <domain> | zone <domain> | zones | create-zone <apex> | delete-zone <apex> --confirm <apex> | records <domain> | put <domain> [--replace] [--purpose <word>] | delete-record <domain> <id> | carry <domain> [--copy] | forwarding status|enable|rules <domain> | forwarding add <domain> --from <address> --to <mailbox> | forwarding catch-all <domain> --to <mailbox>|--off | remove-route <domain> <id> | destinations [--add <mailbox>] | ai-crawlers <domain> | inventory | snapshot <domain>";
const VERBS = new Set(["providers", "cut", "apex-redirect", "relay", "requirements", "status", "quotas", "rules", "subprocessor", "account", "zone", "zones", "create-zone", "delete-zone", "records", "put", "delete-record", "carry", "forwarding", "remove-route", "destinations", "ai-crawlers", "inventory", "snapshot"]);

/** What `status` adds when the stack uses the zone account's anti-robot check (scripts/dns/
 *  human-check.mjs): the check's line among `missing` when the key may not read the account's
 *  widgets, with the section of the module's sheet that adds it (kept as the procedure when no
 *  other line is missing), so that /start-hypervibe-code asks for it with the other lines. A check that could not
 *  be read is said (`humanCheck.state: "unknown"`), never a reason to fail the zone's status. */
export async function withHumanCheck(dns, s) {
  let hc;
  try {
    const { status: humanCheckStatus } = await import("./human-check.mjs");
    hc = await humanCheckStatus({ projectDir: dns.projectDir, env: dns.env, open: async () => dns });
  } catch (e) {
    if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED) throw e;
    return { humanCheck: { needed: null, state: "unknown", reason: e?.message ?? String(e) } };
  }
  if (!hc.needed) return { humanCheck: { needed: false, reason: hc.reason } };
  const missing = [...(s.missing ?? []), ...hc.missing.filter((r) => !(s.missing ?? []).includes(r))];
  return {
    humanCheck: { needed: true, right: hc.right, state: hc.state, ...(hc.procedure ? { procedure: hc.procedure } : {}) },
    missing,
    ...(hc.missing.length && !s.procedure ? { procedure: hc.procedure } : {}),
  };
}

/** An optional verb of the contract, or the module's procedure for it when it cannot (code 6). */
function optional(dns, verb, what) {
  if (typeof dns.module[verb] === "function") return dns.module[verb].bind(dns.module);
  throw new ProviderError(EXIT.UNSUPPORTED, `${dns.displayName} cannot ${what} through the harness.`, { procedure: dns.module.meta.unsupported?.[verb] ?? null });
}

async function main(argv) {
  const { flags, positional } = parseArgs(argv);
  const [verb, ...rest] = positional;
  // An unknown verb is said before any module is opened (nothing asked anywhere).
  if (!VERBS.has(verb)) throw new ProviderError(EXIT.ERROR, USAGE);
  const projectDir = flags["project-dir"] ?? process.cwd();
  switch (verb) {
    case "providers":
      return { providers: (await shippedProviders()).map(({ provider, meta }) => ({ provider, displayName: meta.displayName ?? provider })), current: resolveProvider("dns", { projectDir }) };
    case "cut":
      return cut(rest[0]);
    case "apex-redirect":
      return apexRedirect(rest[0]);
    case "relay":
      return relay(rest[0]);
    default:
      break;
  }
  // Nothing is created for a project that visibly lives on another stack (stack/settled.mjs).
  await settledFor("dns", verb, projectDir);
  const dns = await openDns({ projectDir });
  const mod = dns.module;
  const head = { provider: dns.provider, displayName: dns.displayName };
  switch (verb) {
    case "status": {
      if (typeof mod.status !== "function") throw new ProviderError(EXIT.UNSUPPORTED, `${dns.displayName} does not answer "status".`);
      const s = await mod.status({});
      return { ...head, ...s, ...(s.signedIn ? await withHumanCheck(dns, s) : {}) };
    }
    case "requirements":
    case "quotas":
    case "rules":
      if (typeof mod[verb] !== "function") throw new ProviderError(EXIT.UNSUPPORTED, `${dns.displayName} does not answer "${verb}".`);
      return { ...head, ...(await mod[verb]({})) };
    case "subprocessor":
      // The entry as the module words it; with --apply, written for a domain whose mail the zone host
      // carries, and for that domain alone (decision C20 of 16/10/2026).
      if (typeof mod.subprocessor !== "function") throw new ProviderError(EXIT.UNSUPPORTED, `${dns.displayName} does not answer "subprocessor".`);
      if (flags.apply !== true) return { ...head, ...(await mod.subprocessor({})) };
      if (flags.domain === undefined || flags.domain === true) {
        throw new ProviderError(EXIT.ERROR, `subprocessor --apply takes --domain <the domain whose mail ${dns.displayName} would carry>: the zone host is a subprocessor only while it carries that mail (decision C20). Nothing was written.`);
      }
      return { ...head, ...(await declareSubprocessor(dns, domainArg(flags.domain), { projectDir })) };
    case "account":
      return { ...head, ...(await account(dns, { set: flags.set ?? null })) };
    case "zone": {
      const domain = domainArg(rest[0]);
      return { ...head, domain, zone: await mod.zoneOf(domain) };
    }
    case "create-zone":
      return { ...head, ...(await mod.createZone(domainArg(rest[0], "zone apex"))) };
    case "records": {
      const zone = await zoneOrAbsent(dns, domainArg(rest[0]));
      return { ...head, zone: zone.name, records: await mod.records(zone, { name: flags.name ? fqdn(flags.name) : undefined, type: flags.type ? String(flags.type).toUpperCase() : undefined }) };
    }
    case "put": {
      const zone = await zoneOrAbsent(dns, domainArg(rest[0]));
      let records;
      try {
        records = JSON.parse(await readStdin());
      } catch (e) {
        throw new ProviderError(EXIT.ERROR, `The records to write are a JSON list on the standard input (${e.message}). Nothing was written.`);
      }
      if (!Array.isArray(records) || !records.length) throw new ProviderError(EXIT.ERROR, "The records to write are a non-empty JSON list. Nothing was written.");
      if (flags.purpose !== undefined && !/^[a-z0-9][a-z0-9:-]{0,40}$/.test(String(flags.purpose))) throw new ProviderError(EXIT.ERROR, "--purpose takes one short word (site, email:<provider>, verification...). Nothing was written.");
      let done;
      try {
        done = await mod.putRecords(zone, records, { replace: flags.replace === true });
      } catch (e) {
        // A refusal half-way (put --replace: the old addresses removed, then a write refused): what
        // was removed is gone from the zone and leaves the manifest, what was written before the
        // refusal enters it, and the answer says both (`removed`, `written`, `record`, `manifest`),
        // never hidden behind the refusal (final review, 20/10/2026).
        if (e instanceof ProviderError && (e.removed?.length || e.written?.length)) {
          const forgotten = await forgetRecords(dns, (e.removed ?? []).map((r) => r.id).filter(Boolean));
          let recorded = { manifest: "nothing written", recorded: [] };
          try {
            recorded = await recordWritten(dns, zone, e.written ?? [], { purpose: flags.purpose ?? null });
          } catch (err) {
            recorded = { manifest: "unread", recorded: [], error: String(err?.message ?? err).slice(0, 200) };
          }
          e.manifest = { ...recorded, ...(forgotten.length ? { forgotten } : {}) };
        }
        throw e;
      }
      // What was removed leaves the manifest, what was written enters it (decision D2). With a
      // --purpose, so does a record already in the zone with the value asked for: a run interrupted
      // after writing it, run again, found it there, wrote nothing and recorded nothing, and
      // /delete-project never saw it (Enterprise bench, 06/11/2026: /add-domain's CNAME; the same
      // rule as /add-email's, 04/11/2026). Recording one already recorded only updates it.
      const forgotten = await forgetRecords(dns, (done.removed ?? []).map((r) => r.id).filter(Boolean));
      const aInscrire = flags.purpose ? [...(done.written ?? []), ...(done.unchanged ?? [])] : done.written;
      const manifest = await recordWritten(dns, zone, aInscrire, { purpose: flags.purpose ?? null });
      return { ...head, zone: zone.name, ...done, manifest: { ...manifest, ...(forgotten.length ? { forgotten } : {}) } };
    }
    case "delete-record": {
      const zone = await zoneOrAbsent(dns, domainArg(rest[0]));
      if (!rest[1]) throw new ProviderError(EXIT.ERROR, "Name the record by its identifier (dns.mjs records shows them). Nothing was deleted.");
      const done = await mod.deleteRecord(zone, String(rest[1]));
      return { ...head, zone: zone.name, ...done, ...(done.deleted ? { forgotten: await forgetRecords(dns, [String(rest[1])]) } : {}) };
    }
    case "carry": {
      const domain = domainArg(rest[0]);
      if (!DOMAIN.test(domain)) throw new ProviderError(EXIT.ERROR, `Not a domain: ${domain}.`);
      const out = await carry(dns, domain, { copy: flags.copy === true });
      if (!out.ok) throw Object.assign(new ProviderError(EXIT.ERROR, out.error ?? (out.reason === "missing" ? `The zone still lacks ${out.missing.length} record(s) the domain carries: they are listed in "missing".` : "The zone lacks records.")), { out: { ...head, ...out } });
      return { ...head, ...out };
    }
    case "forwarding": {
      const [action, name] = rest;
      const FORWARDING = { status: "forwarding", enable: "enableForwarding", rules: "forwardingRules", add: "addForwardingRule", "catch-all": "catchAll" };
      if (!FORWARDING[action]) throw new ProviderError(EXIT.ERROR, "Usage: dns.mjs forwarding status|enable|rules <domain> | forwarding add <domain> --from <address> --to <mailbox> | forwarding catch-all <domain> --to <mailbox>|--off");
      const domain = domainArg(name);
      // What the command line carries is checked before anything is asked of the provider.
      if (action === "catch-all" && Boolean(flags.off) === (flags.to !== undefined)) throw new ProviderError(EXIT.ERROR, "forwarding catch-all takes --to <mailbox> or --off, one of the two. Nothing was changed.");
      const from = action === "add" ? routedAddress(flags.from, domain) : null;
      const to = action === "add" || (action === "catch-all" && !flags.off) ? mailbox(flags.to) : null;
      const fn = optional(dns, FORWARDING[action], "route a domain's addresses");
      const zone = await zoneOrAbsent(dns, domain);
      // A name under another zone has no routing of its own: enabling it, or a rule or a catch-all on
      // it, would change the PARENT zone's mail, every address there (final review, 20/10/2026: the
      // zone was looked up by the longest suffix, where the published version asked for the exact
      // name and stopped). Refused like delete-zone; the reads pass.
      if (["enable", "add", "catch-all"].includes(action) && fqdn(zone.name) !== domain) {
        throw new ProviderError(EXIT.ERROR, `${domain} has no zone of its own: it falls under ${zone.name}, whose mail this would change for every address there. Nothing was changed.`, { zone: zone.name });
      }
      if (action === "rules") return { ...head, domain, zone: zone.name, rules: await fn(zone) };
      if (action === "add") return { ...head, domain, zone: zone.name, rule: await fn(zone, { from, to }) };
      if (action === "catch-all") return { ...head, domain, zone: zone.name, catchAll: await fn(zone, to ? { to } : null) };
      return { ...head, domain: zone.name, ...(await fn(zone)) };
    }
    case "remove-route": {
      const domain = domainArg(rest[0]);
      if (!rest[1]) throw new ProviderError(EXIT.ERROR, "Name the rule by its identifier (dns.mjs forwarding rules shows them). Nothing was removed.");
      const fn = optional(dns, "removeForwardingRule", "route a domain's addresses");
      const zone = await zoneOrAbsent(dns, domain);
      return { ...head, domain, zone: zone.name, id: String(rest[1]), ...(await fn(zone, String(rest[1]))) };
    }
    case "destinations": {
      if (flags.add !== undefined) return { ...head, destination: await optional(dns, "addDestination", "route a domain's addresses")(mailbox(flags.add, "--add")) };
      return { ...head, destinations: await optional(dns, "destinations", "route a domain's addresses")() };
    }
    case "zones":
      return { ...head, zones: await optional(dns, "zones", "list the account's zones")() };
    case "delete-zone": {
      const apex = domainArg(rest[0], "zone apex");
      if (flags.confirm !== apex) throw new ProviderError(EXIT.ERROR, `--confirm must repeat the zone's exact name (${apex}): nothing was deleted.`);
      const fn = optional(dns, "deleteZone", "delete a zone");
      const zone = await zoneOrAbsent(dns, apex);
      // The zone of that very name, never the parent a subdomain falls under.
      if (fqdn(zone.name) !== apex) throw new ProviderError(EXIT.ERROR, `${apex} has no zone of its own: it falls under ${zone.name}, which this does not delete. Nothing was deleted.`);
      return { ...head, zone: zone.name, ...(await fn(zone, { confirm: flags.confirm })) };
    }
    case "ai-crawlers": {
      const domain = domainArg(rest[0]);
      const fn = optional(dns, "aiCrawlers", "say whether it turns AI robots away");
      const zone = await zoneOrAbsent(dns, domain);
      // A site at the apex answers there and at www; a subdomain, under its own name.
      const names = fqdn(zone.name) === domain ? [domain, `www.${domain}`] : [domain];
      return { ...head, domain, zone: zone.name, ...(await fn(zone, { names })) };
    }
    case "inventory":
      return { ...head, ...(await inventory(dns)) };
    case "snapshot":
      return { ...head, ...(await snapshot(dns, domainArg(rest[0]))) };
    default:
      throw new ProviderError(EXIT.ERROR, USAGE);
  }
}

// ─── Launched as a script, or imported ────────────────────────────────────────
// Node gives a module its real path and keeps in argv[1] the path as it was typed. Compared as
// they come, the two differ as soon as the plugin is reached through a symbolic link (macOS's
// temporary folder, a ~/.claude kept by a configuration repository): the script then did
// nothing and exited 0, "I could not" read as "nothing to report" (3.3.9).
// Both are read to their real path. The same block in every script, held by
// tests/test-entry-point.mjs.
import { realpathSync as realPathOf } from "node:fs";
import { fileURLToPath as pathOfUrl } from "node:url";
function launchedDirectly() {
  try {
    if (!process.argv[1]) return false;
    const self = realPathOf(pathOfUrl(import.meta.url));
    const launched = realPathOf(process.argv[1]);
    return process.platform === "win32" ? self.toLowerCase() === launched.toLowerCase() : self === launched;
  } catch {
    return false;
  }
}

/** What an error carries beside its message, said on the command line for the skill to branch on
 *  (never a key: the modules put none in their errors). */
const EXTRAS = ["reason", "procedure", "foreignMx", "accounts", "conflicts", "policies", "lost", "rule", "removed", "written", "record", "manifest"];

if (launchedDirectly()) {
  try {
    const out = await main(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify({ ok: true, ...out })}\n`);
  } catch (e) {
    const extras = Object.fromEntries(EXTRAS.filter((k) => e[k] !== undefined).map((k) => [k, e[k]]));
    process.stdout.write(`${JSON.stringify({ ok: false, error: e.message || String(e), ...extras, ...(e.out ?? {}) })}\n`);
    process.exitCode = typeof e.code === "number" ? e.code : EXIT.ERROR;
  }
}
