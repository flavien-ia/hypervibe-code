// _zone.mjs - What a project leaves in its zone, in the routing of its addresses and at its email
// sender, for /delete-project (lot 8, decision D2). Read through the facades, never a provider's
// API: the zone host's (scripts/dns/dns.mjs) for the zone, the records written for the project and
// its routed addresses; the email sender's (scripts/email/email.mjs) for its sending domain and its
// own key.
//
// Each item is shown to the person one by one and KEPT unless named: removing a record or a rule can
// make the domain's mail bounce, and a domain often serves more than the project. What the manifest
// records is found by its identifier (`declared: true`, `via: "manifest"`); what an earlier version
// wrote without recording it is guessed from the project's name in every zone of the account (`via:
// "name"`) and said as a guess. A zone that could not be read is an error that names it, never
// "nothing left" (until 3.4.12 the zones past the first 50 were not read at all, S34); a closed
// vault says so (2, 3); a machine without the zone host's key, for a project whose manifest records
// nothing in a zone, is a section skipped, never an error.

import { ADDRESS_TYPES } from "../dns/contract.mjs";
import { forgetRecords, inventory as zoneManifest, openDns } from "../dns/dns.mjs";
import { inventory as emailManifest, openEmail, revokeRecordedDomain, revokeRecordedKey } from "../email/email.mjs";
import { zoneGesture as registrarGesture } from "../registrar/registrar.mjs";
import { tokenMatches } from "../_match.mjs";
import { outcomeOf } from "./_outcome.mjs";

/** The manifest's kinds this file reads. */
export const ZONE_KINDS = Object.freeze(["dns-zone", "dns-record", "email-route"]);
export const EMAIL_KINDS = Object.freeze(["email-domain", "email-key"]);

const closedVault = (e) => e?.code === 2 || e?.code === 3;
const said = (e) => String(e?.message ?? e).slice(0, 300);

/** The name a domain's catch-all is listed and named under: it has no rule, so no identifier. */
export const catchAllId = (zoneName) => `catch-all:${zoneName}`;

/** A manifest's entry for a record a registrar wrote (decision D3), its fields flattened. */
const atRegistrarEntry = (x) => x.kind === "dns-record" && Boolean(x.id) && String(x.at ?? "").startsWith("registrar:");
const flat = (x) => ({ ...x, ...(x.fields ?? {}) });

/** The records a registrar wrote for the project (decision D3: a subdomain pointed from the zone
 *  the registrar serves), each read at that registrar by its identifier, never at the zone host,
 *  which does not hold them: {records, missing, unread}. They need no zone host, and are read on a
 *  machine without one too (C2 of the corrections, 21/10/2026): D3 serves precisely whoever keeps
 *  the domain's DNS at its registrar. */
async function registrarRecords(resources, registrar) {
  const records = [];
  const missing = [];
  const unread = [];
  for (const r of resources.map(flat).filter(atRegistrarEntry)) {
    const provider = String(r.at).slice("registrar:".length);
    const zoneName = String(r.zone ?? "").trim().toLowerCase();
    try {
      const listed = await registrar("records", zoneName, { flags: { provider } });
      const hit = (listed.records ?? []).find((x) => String(x.id) === String(r.id));
      if (hit) records.push({ zoneId: null, zoneName, recordId: String(r.id), type: String(hit.type).toUpperCase(), name: String(hit.name ?? r.name).toLowerCase(), content: hit.content, at: r.at, declared: true, via: "manifest", ...(r.purpose ? { purpose: r.purpose } : {}), ...(r.shared ? { shared: true } : {}) });
      else missing.push({ kind: "dns-record", id: String(r.id), name: r.name, zone: zoneName, at: r.at });
    } catch (e) {
      unread.push(`the record ${r.name} at its registrar (${provider}): ${said(e)}`);
    }
  }
  return { records, missing, unread };
}

/** The `dns` and `emailRouting` sections of the inventory. `resources`: the manifest's entries
 *  (raw); `open`, `registrar`: recettes only. */
export async function zoneSections({ project, projectDir, resources = [], open = openDns, registrar = registrarGesture } = {}) {
  const lowered = String(project ?? "").toLowerCase();
  // What lives in the zone host's zones: the registrar's records (D3) are not its.
  const recorded = new Set(resources.map(flat).filter((r) => !atRegistrarEntry(r)).map((r) => r.kind));
  let dns;
  try {
    dns = await open({ projectDir });
    // The key is read at the module's first call, never at the opening: that first call is made
    // here (the account, which every lookup asks first), so that what it answers (no key on this
    // machine, a closed vault) is told as the opening's and keeps its code. It came later, as a scan
    // that could not run, its code lost (final review, 20/10/2026). A key that sees several accounts
    // is no missing key: an error, never a section skipped.
    await dns.module.account();
  } catch (e) {
    // The zone host does not open: what a registrar holds for the project is read all the same,
    // listed, and can be named (C2).
    const reg = await registrarRecords(resources, registrar);
    const regSection = {
      found: reg.records.length > 0,
      keptUnlessNamed: true,
      zones: [],
      records: reg.records,
      ...(reg.missing.length ? { missing: reg.missing } : {}),
      zonesScanned: 0,
    };
    const regUnread = reg.unread.length ? `not read: ${reg.unread.join(" | ")}` : null;
    if (!closedVault(e) && (e?.code === 7 || e?.code === 4) && !e?.accounts && !ZONE_KINDS.some((k) => recorded.has(k))) {
      const skipped = `no zone host is set up on this machine (${said(e)}), and the project's manifest records nothing in a zone`;
      if (!reg.records.length && !reg.missing.length && !regUnread) return { dns: { found: false, skipped }, emailRouting: { found: false, skipped } };
      return { dns: { ...regSection, note: `no zone host is set up on this machine (${said(e)}): only what a registrar holds for the project was read`, ...(regUnread ? { error: regUnread } : {}) }, emailRouting: { found: false, skipped } };
    }
    const error = closedVault(e) ? "the zone host's key is unavailable: the vault is closed (unlock it with _ensure-vault, then run the inventory again)" : `the zone host could not be opened: ${said(e)}`;
    return { dns: { ...regSection, error: regUnread ? `${error} | ${regUnread}` : error, ...(e?.code ? { code: e.code } : {}) }, emailRouting: { found: false, error, ...(e?.code ? { code: e.code } : {}) } };
  }
  const head = { provider: dns.provider, displayName: dns.displayName };
  const unread = [];

  // 1. What the manifest records, each read by what identifies it.
  let declared = { zones: [], records: [], routes: [] };
  try {
    declared = await zoneManifest(dns);
  } catch (e) {
    unread.push(`the project's recorded zone, records and addresses: ${said(e)}`);
  }
  const zones = declared.zones.map((z) => ({ name: z.name, id: z.id ?? z.recordedId ?? null, found: z.found, declared: true, via: "manifest", ...(z.fallsUnder ? { fallsUnder: z.fallsUnder } : {}), ...(z.shared ? { shared: true } : {}) }));
  const records = declared.records
    .filter((r) => r.found)
    .map((r) => ({ zoneId: r.zoneId, zoneName: r.zone, recordId: r.id, type: r.type, name: r.name, content: r.content, declared: true, via: "manifest", ...(r.purpose ? { purpose: r.purpose } : {}), ...(r.shared ? { shared: true } : {}) }));
  // The domain's catch-all, when the manifest records one, is listed like a rule, under catchAllId.
  const rules = declared.routes
    .filter((r) => r.found)
    .map((r) => ({ zoneId: null, zoneName: r.zone, id: r.catchAll ? catchAllId(r.zone) : r.id, address: r.address, to: r.to, enabled: r.enabled, ...(r.catchAll ? { catchAll: true } : {}), declared: true, via: "manifest", ...(r.shared ? { shared: true } : {}) }));
  // A routed address that could not be read is neither listed nor said gone: a scan that could not
  // run, naming the address (rule 1).
  for (const r of declared.routes.filter((x) => x.found === null)) unread.push(`the routed address ${r.address}: ${r.reason ?? "not read"}`);
  const missing = [
    ...declared.zones.filter((z) => z.found === false && !z.fallsUnder).map((z) => ({ kind: "dns-zone", name: z.name })),
    ...declared.records.filter((r) => r.found === false).map((r) => ({ kind: "dns-record", id: r.id, name: r.name, zone: r.zone, ...(r.reason ? { reason: r.reason } : {}) })),
  ];
  const missingRoutes = declared.routes.filter((r) => r.found === false).map((r) => ({ kind: "email-route", name: r.address, zone: r.zone, ...(r.reason ? { reason: r.reason } : {}) }));

  // 1 bis. The records a registrar wrote for the project, read at that registrar; kept unless
  // named, like the others (final review, 20/10/2026).
  {
    const reg = await registrarRecords(resources, registrar);
    records.push(...reg.records);
    missing.push(...reg.missing);
    unread.push(...reg.unread);
  }

  // 2. What an earlier version wrote without recording it: guessed from the project's name, in every
  // zone of the account, every page (the module reads them all).
  let accountZones = [];
  let scanned = 0;
  if (typeof dns.module.zones === "function") {
    try {
      accountZones = await dns.module.zones();
    } catch (e) {
      unread.push(`the account's zones: ${said(e)}`);
    }
  }
  const knownRecords = new Set(records.map((r) => String(r.recordId)));
  const knownRules = new Set(rules.map((r) => String(r.id)));
  // A zone of the account this machine's key has no right to read: the harness writes with that
  // key, so it wrote nothing there, and the name guess has nothing to find. Said, never an error: a
  // key scoped to a few zones made every deletion of a project without a domain look like a failed
  // scan, which the deletion then refused to validate (bench of 04/11/2026). A zone the manifest
  // records is read in 1 above, where a refusal stays an error.
  const outOfReach = new Set();
  // Read from the manifest itself, not from what 1 managed to read: 1 may have failed whole.
  const recordedZones = new Set(resources.map(flat).map((r) => (r.kind === "dns-zone" ? r.name : r.zone)).filter(Boolean).map((n) => String(n).trim().toLowerCase().replace(/\.$/, "")));
  const refusedGuess = (e, zone) => e?.refused === true && !recordedZones.has(String(zone.name ?? "").toLowerCase());
  for (const zone of accountZones) {
    try {
      for (const r of await dns.module.records(zone)) {
        if (knownRecords.has(String(r.id))) {
          // A declared record: its zone's identifier, which the manifest's read did not carry.
          const own = records.find((x) => String(x.recordId) === String(r.id));
          if (own && !own.zoneId) own.zoneId = zone.id;
          continue;
        }
        // Only the address of a site is guessed (A, AAAA, CNAME: what /add-domain wrote before it
        // recorded anything). A domain named like the project ("atelier" and atelier.fr) carries its
        // mail under that very name: its MX, SPF, DKIM and DMARC matched the project's name, and
        // until lot 8 they left with the project unless the person kept the whole DNS.
        if (!ADDRESS_TYPES.includes(String(r.type).toUpperCase())) continue;
        if (tokenMatches(lowered, r.name) || tokenMatches(lowered, r.content ?? "")) {
          records.push({ zoneId: zone.id, zoneName: zone.name, recordId: r.id, type: String(r.type).toUpperCase(), name: r.name, content: r.content, declared: false, via: "name" });
        }
      }
      scanned += 1;
    } catch (e) {
      if (refusedGuess(e, zone)) outOfReach.add(zone.name);
      else unread.push(`the records of ${zone.name}: ${said(e)}`);
    }
    if (typeof dns.module.forwardingRules !== "function") continue;
    try {
      for (const r of await dns.module.forwardingRules(zone)) {
        if (knownRules.has(String(r.id))) {
          const own = rules.find((x) => String(x.id) === String(r.id));
          if (own) own.zoneId = zone.id;
          continue;
        }
        if (tokenMatches(lowered, r.from) || tokenMatches(lowered, r.to)) {
          rules.push({ zoneId: zone.id, zoneName: zone.name, id: r.id, address: r.from, to: r.to, enabled: r.enabled, declared: false, via: "name" });
        }
      }
    } catch (e) {
      if (refusedGuess(e, zone)) outOfReach.add(zone.name);
      else unread.push(`the routed addresses of ${zone.name}: ${said(e)}`);
    }
  }
  const error = unread.length ? `not read: ${unread.join(" | ")}` : null;
  const reach = outOfReach.size
    ? { outOfReach: [...outOfReach].sort(), outOfReachNote: `${outOfReach.size} zone(s) of the account this machine's key has no right to read: the harness writes with this key, so it left nothing there` }
    : {};
  return {
    dns: {
      ...head,
      found: zones.some((z) => z.found) || records.length > 0,
      // Kept unless the person names an item (decision D2): the deletion reads only what it is given.
      keptUnlessNamed: true,
      zones,
      records,
      ...(missing.length ? { missing } : {}),
      zonesScanned: scanned,
      ...reach,
      ...(error ? { error } : {}),
    },
    emailRouting: {
      ...head,
      found: rules.length > 0,
      keptUnlessNamed: true,
      rules,
      ...(missingRoutes.length ? { missing: missingRoutes } : {}),
      ...reach,
      ...(error ? { error } : {}),
    },
  };
}

/** The `email` section: the project's sending domain (kept unless named, as the zone's records are;
 *  `revocable` when its sender's module says it serves this project alone) and its own
 *  key (revoked with the project: it serves no other, decision D1), as the manifest records them and
 *  each read at its sender. A project whose manifest records neither: nothing to say. */
export async function emailSection({ projectDir, resources = [], read = emailManifest } = {}) {
  if (!resources.some((r) => EMAIL_KINDS.includes(r.kind))) return { found: false, domains: [], keys: [] };
  try {
    const m = await read({ projectDir });
    const unreadItems = [...m.domains, ...m.keys].filter((x) => x.found === null);
    const unread = unreadItems.map((x) => `${x.name ?? x.id}: ${x.reason}`);
    // The sender's key is read at its first call: a closed vault then shows on an item, and keeps its
    // code here (final review, 20/10/2026).
    const closed = unreadItems.find(closedVault);
    return {
      found: m.domains.some((d) => d.found) || m.keys.some((k) => k.found),
      domains: m.domains,
      keys: m.keys,
      ...(closed ? { error: "the sender's key is unavailable: the vault is closed (unlock it with _ensure-vault, then run the inventory again)", code: closed.code } : unread.length ? { error: `not read at the sender: ${unread.join(" | ")}` } : {}),
    };
  } catch (e) {
    return { found: false, domains: [], keys: [], error: closedVault(e) ? "the sender's key is unavailable: the vault is closed (unlock it with _ensure-vault, then run the inventory again)" : said(e), ...(e?.code ? { code: e.code } : {}) };
  }
}

// ── The execution: only what the person named ─────────────────────────────────

/** The items named for deletion that the inventory does not list (or keeps as shared), said in
 *  words: execute-deletions.mjs refuses the whole run on any of them, before the first deletion.
 *  `named`: {records: ids, zones: names, routes: ids, workers: names}. */
export function unlistedNamed(inventory, named) {
  return [
    ...(named.records ?? []).filter((id) => !(inventory.dns?.records ?? []).some((r) => String(r.recordId) === String(id))).map((id) => `record ${id}`),
    ...(named.zones ?? []).filter((n) => !(inventory.dns?.zones ?? []).some((z) => z.found && !z.shared && z.name === n)).map((n) => `zone ${n}`),
    ...(named.routes ?? []).filter((id) => !(inventory.emailRouting?.rules ?? []).some((r) => String(r.id) === String(id))).map((id) => `routed address ${id}`),
    ...(named.workers ?? []).filter((n) => !(inventory.workers?.workers ?? []).some((w) => String(w.id).toLowerCase() === n)).map((n) => `Worker ${n}`),
    // A sending domain only when the inventory read it as serving this project alone (revocable).
    ...(named.emailDomains ?? []).filter((n) => !(inventory.email?.domains ?? []).some((d) => d.found === true && d.revocable === true && !d.shared && String(d.name).toLowerCase() === n)).map((n) => `sending domain ${n}`),
  ];
}

/** The sending domains the person named (18/12/2026, European stack): each one the inventory read
 *  as serving this project alone (`revocable`, decided by its sender's module), revoked through the
 *  email facade, which revokes only a domain the manifest records and its module says is the
 *  project's own, then reads it back gone. Its mail no longer leaves; where the sender keeps it in
 *  the project's own scope at the provider, that scope no longer holds it and can go once empty. Nothing named: nothing asked, nothing opened.
 *  `open`, `revoke`: recettes only. */
export async function revokeNamedDomains(section, names = [], { projectDir, open = openEmail, revoke = revokeRecordedDomain } = {}) {
  const wanted = (section?.domains ?? []).filter((d) => d.found === true && d.revocable === true && !d.shared && names.includes(String(d.name).toLowerCase()));
  if (!wanted.length) return { status: "skipped", reason: "kept: no sending domain named" };
  const recorded = wanted.map((d) => ({ name: String(d.name).toLowerCase(), provider: d.provider ?? null }));
  const results = [];
  for (const d of wanted) {
    try {
      const out = await revoke(await open({ provider: d.provider, projectDir }), d.name, { recorded });
      results.push({ name: d.name, provider: d.provider, status: out.wasGone ? "already gone" : "deleted", ...(out.scope ? { scope: out.scope } : {}) });
    } catch (e) {
      results.push({ name: d.name, provider: d.provider, status: "failed", error: `${said(e)} The domain still sends: remove it in the sender's dashboard if you want to.` });
    }
  }
  return outcome(results);
}

/** The zone an inventory item lives in, as the module takes it: its identifier when the inventory
 *  read it, else found again by its name (and never the parent a name falls under). */
async function zoneOfItem(dns, item) {
  if (item.zoneId) return { id: item.zoneId, name: item.zoneName };
  const zone = await dns.module.zoneOf(item.zoneName);
  if (!zone || zone.name !== item.zoneName) throw new Error(`the zone ${item.zoneName} is no longer on the account`);
  return zone;
}

const outcome = (results) => ({ status: outcomeOf(results), results });

/** The records and the zones the person named, through the zone host's facade, each read back gone
 *  by the module; a record gone leaves the manifest with it. Nothing else of the zone is touched. A
 *  record a registrar wrote is removed at that registrar (registrar.mjs, which also takes it out of
 *  the manifest). `open`: opens the zone host, called only when something is named; `registrar`:
 *  recettes only. */
export async function removeNamedRecords(open, section, { records = [], zones = [], registrar = registrarGesture, projectDir = null } = {}) {
  const recs = (section?.records ?? []).filter((r) => records.includes(String(r.recordId)));
  const whole = (section?.zones ?? []).filter((z) => z.found && !z.shared && zones.includes(z.name));
  if (!recs.length && !whole.length) return { status: "skipped", reason: "kept: nothing of the zone named" };
  // The zone host is opened for what it holds, once, and only then: a record a registrar wrote
  // (D3) goes at that registrar, on a machine without the zone host's key too (C2). An opening
  // that fails fails what needed it, never the registrar's records.
  let dns = null;
  let refused = null;
  const host = async () => {
    if (refused) throw refused;
    if (!dns) {
      try {
        dns = await open();
      } catch (e) {
        refused = e;
        throw e;
      }
    }
    return dns;
  };
  const results = [];
  for (const rec of recs) {
    try {
      if (String(rec.at ?? "").startsWith("registrar:")) {
        const gone = await registrar("delete-record", rec.zoneName, { flags: { provider: rec.at.slice("registrar:".length) }, id: String(rec.recordId), projectDir: projectDir ?? (await host()).projectDir });
        results.push({ recordId: rec.recordId, type: rec.type, name: rec.name, at: rec.at, status: gone.deleted === false ? "already gone" : "deleted" });
        continue;
      }
      const zh = await host();
      const out = await zh.module.deleteRecord(await zoneOfItem(zh, rec), String(rec.recordId));
      await forgetRecords(zh, [String(rec.recordId)]);
      results.push({ recordId: rec.recordId, type: rec.type, name: rec.name, status: out.deleted === false ? "already gone" : "deleted" });
    } catch (e) {
      results.push({ recordId: rec.recordId, type: rec.type, name: rec.name, status: "failed", error: said(e) });
    }
  }
  if (whole.length) {
    try {
      await host();
    } catch (e) {
      for (const z of whole) results.push({ zone: z.name, status: "failed", error: said(e) });
      return outcome(results);
    }
  }
  for (const z of whole) {
    if (typeof dns.module.deleteZone !== "function") {
      results.push({ zone: z.name, status: "failed", error: `${dns.displayName} cannot delete a zone through the harness`, procedure: dns.module.meta.unsupported?.deleteZone ?? null });
      continue;
    }
    try {
      const zone = await dns.module.zoneOf(z.name);
      if (!zone || zone.name !== z.name) {
        results.push({ zone: z.name, status: "already gone" });
        continue;
      }
      await dns.module.deleteZone(zone, { confirm: z.name });
      results.push({ zone: z.name, status: "deleted" });
    } catch (e) {
      results.push({ zone: z.name, status: "failed", error: said(e) });
    }
  }
  return outcome(results);
}

/** The routed addresses the person named, through the zone host's facade, each read back gone; the
 *  domain's catch-all, which has no rule, turned off on its own entry and read back off. */
export async function removeNamedRoutes(open, section, ids = []) {
  const rules = (section?.rules ?? []).filter((r) => ids.includes(String(r.id)));
  if (!rules.length) return { status: "skipped", reason: "kept: no routed address named" };
  let dns;
  try {
    dns = await open();
  } catch (e) {
    return { status: "failed", error: said(e) };
  }
  if (rules.some((r) => !r.catchAll) && typeof dns.module.removeForwardingRule !== "function") {
    return { status: "failed", error: `${dns.displayName} cannot remove a routed address through the harness`, procedure: dns.module.meta.unsupported?.removeForwardingRule ?? null };
  }
  const results = [];
  for (const rule of rules) {
    try {
      if (rule.catchAll) {
        if (typeof dns.module.catchAll !== "function") throw new Error(`${dns.displayName} cannot turn a catch-all off through the harness`);
        const off = await dns.module.catchAll(await zoneOfItem(dns, rule), null);
        results.push({ id: rule.id, address: rule.address, ...(off?.to ? { status: "failed", error: `the catch-all still forwards to ${off.to}` } : { status: "deleted" }) });
        continue;
      }
      const out = await dns.module.removeForwardingRule(await zoneOfItem(dns, rule), String(rule.id));
      results.push({ id: rule.id, address: rule.address, status: out.removed === false ? "already gone" : "deleted" });
    } catch (e) {
      results.push({ id: rule.id, address: rule.address, status: "failed", error: said(e) });
    }
  }
  return outcome(results);
}

/** The project's own key at its sender (decision D1: it serves no other project), revoked through
 *  the email facade, which revokes only a key the manifest records as the project's and reads it
 *  back gone. Its sending domain stays, unless the person names it (revokeNamedDomains).
 *  `open`, `revoke`: recettes only. */
export async function revokeOwnKeys(section, { projectDir, open = openEmail, revoke = revokeRecordedKey } = {}) {
  const keys = (section?.keys ?? []).filter((k) => k.found === true);
  // A key the sender could not be read for at the inventory is never taken for absent (it was
  // "no key of the project's own": final review, 20/10/2026), and it is still deleted: the
  // manifest gives its id, and the deletion reads it back gone by that id, without the list that
  // did not answer. On 22/11/2026, a sender's list of keys went unanswered twice at the inventory and the key
  // of a test project was left active, though deleting it by its id answered at once. Only a
  // deletion that fails too leaves it to be revoked by hand.
  const unread = (section?.keys ?? []).filter((k) => k.found === null);
  if (!keys.length && !unread.length) return { status: "skipped", reason: "no key of the project's own at its sender" };
  // The keys as the inventory read them in the project's manifest, by id and sender: the facade
  // revokes by the same criterion the inventory listed them by.
  const recorded = [...keys, ...unread].map((k) => ({ id: String(k.id), name: k.name ?? null, provider: k.provider ?? null }));
  const results = [];
  for (const k of [...keys, ...unread]) {
    const wasUnread = k.found === null;
    try {
      const out = await revoke(await open({ provider: k.provider, projectDir }), k.id, { recorded });
      results.push({ id: k.id, name: k.name ?? null, provider: k.provider, status: out.revoked === false ? "already gone" : "deleted", ...(wasUnread ? { unreadAtInventory: k.reason ?? "unknown" } : {}) });
    } catch (e) {
      results.push(
        wasUnread
          ? { id: k.id, name: k.name ?? null, provider: k.provider, status: "failed", stillActive: null, error: `not read at its sender at the inventory (${k.reason ?? "unknown"}), and its deletion by its id failed too (${said(e)}): it may still be active, revoke it by hand in the sender's dashboard` }
          : { id: k.id, name: k.name ?? null, provider: k.provider, status: "failed", stillActive: true, error: `${said(e)} The key is STILL ACTIVE at its sender: revoke it by hand in the sender's dashboard.` },
      );
    }
  }
  // Every key failed: the category failed, never "partial", which the report files with what was
  // deleted (the key left active was read there as cleaned up).
  const out = outcome(results);
  // Said at the top of the answer, never only inside a result: a key left active opens the
  // sending account to whoever holds the project's old environment.
  const active = results.filter((r) => r.status === "failed");
  return active.length ? { ...out, stillActive: active.map((r) => ({ id: r.id, name: r.name, provider: r.provider, certain: r.stillActive === true })) } : out;
}
