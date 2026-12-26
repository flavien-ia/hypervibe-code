// dns-memory.mjs - A zone host in memory, for the dns recettes: a module of the dns contract
// (scripts/dns/contract.mjs) that keeps its zones in a Map and follows the eight rules, so that the
// facade can be run end to end without any account. It also lets a recette break it where a real
// provider breaks: a read that fails (`failReads`), a write that does not stay (`loseWrites`).
//
//   const m = memoryDns({ accounts: [{ id, name }], zones: [{ name, records }] });
//   m.module      -> hand to openDns({ module: m.module })
//   m.zone(name)  -> the stored zone (records, forwarding)
//   m.calls       -> [verb, ...]

import { EXIT, ProviderError } from "../../scripts/stack/contract.mjs";
import { asRecord, fqdn, planRecords, recordKey } from "../../scripts/dns/contract.mjs";

export function memoryDns({ accounts = [{ id: "acc-1", name: "Compte de recette" }], zones = [], destinations = [], failReads = false, loseWrites = false } = {}) {
  const store = new Map();
  const dests = new Map(destinations.map((d) => [d.email, d.verified === true]));
  const calls = [];
  let n = 0;
  let ctx = { options: {}, credential: () => "memory-key" };
  const nextId = (p) => `${p}-${(n += 1)}`;

  for (const z of zones) {
    store.set(fqdn(z.name), {
      id: nextId("zone"),
      name: fqdn(z.name),
      status: z.status ?? "active",
      nameServers: z.nameServers ?? ["ana.ns.memory.test", "bob.ns.memory.test"],
      account: z.account ?? accounts[0]?.id ?? null,
      records: (z.records ?? []).map((r) => ({ id: nextId("rec"), ...asRecord(r) })),
      forwarding: { enabled: false, status: null, rules: [], catchAll: null },
    });
  }

  const read = (verb) => {
    calls.push(verb);
    if (failReads) throw new ProviderError(EXIT.ERROR, `The memory zone host could not be read (${verb}).`);
  };
  const zoneById = (zone) => {
    const z = [...store.values()].find((x) => x.id === zone?.id);
    if (!z) throw new ProviderError(EXIT.NOT_FOUND, `No zone ${zone?.name ?? zone?.id}.`);
    return z;
  };
  const view = (z) => ({ id: z.id, name: z.name, status: z.status, nameServers: [...z.nameServers], account: z.account });

  const module = {
    meta: {
      capability: "dns",
      provider: "memory",
      displayName: "Zones en mémoire",
      secret: { item: "MEMORY_DNS", field: "key", env: [], label: "the memory zone host's key" },
      keyRights: ["Zone: read", "DNS: edit"],
      servesZones: [/\.ns\.memory\.test$/],
      apexCname: "flattened",
      forwardingMx: [/^route\d\.mx\.memory\.test$/],
      guard: [{ host: "api.memory.test", change: "any method but GET" }],
      // A zone host without a firewall of its own: the facade says so, with what to check instead.
      unsupported: { aiCrawlers: "The memory zone host carries no traffic and has no firewall: whether AI robots are turned away is read at the site's host." },
      notApplicable: ["inventory", "snapshot", "remove"],
      costs: { checked: "2026-10-14", source: "https://memory.test/pricing", free: "everything, in memory", billedWhen: ["never"], prices: [], options: [] },
    },
    configure({ credential, options = {} } = {}) {
      ctx = { credential: credential ?? (() => "memory-key"), options: options ?? {} };
    },
    async account() {
      read("account");
      ctx.credential();
      if (ctx.options.accountId) {
        const a = accounts.find((x) => x.id === ctx.options.accountId);
        if (!a) throw new ProviderError(EXIT.ERROR, `The key does not reach the account ${ctx.options.accountId}.`);
        return { id: a.id, name: a.name };
      }
      if (accounts.length === 1) return { id: accounts[0].id, name: accounts[0].name };
      throw new ProviderError(EXIT.NOT_CONFIGURED, `The key sees ${accounts.length} accounts (${accounts.map((a) => a.id).join(", ")}): the account is chosen, never guessed.`, { accounts });
    },
    async zoneOf(domain) {
      const acc = await module.account();
      read("zoneOf");
      const labels = fqdn(domain).split(".");
      for (let i = 0; i < labels.length - 1; i += 1) {
        const z = store.get(labels.slice(i).join("."));
        if (z && z.account === acc.id) return view(z);
      }
      return null;
    },
    async zones() {
      const acc = await module.account();
      read("zones");
      return [...store.values()].filter((z) => z.account === acc.id).map(view);
    },
    async createZone(apex) {
      const acc = await module.account();
      read("createZone");
      const name = fqdn(apex);
      const there = store.get(name);
      if (there) {
        if (there.account !== acc.id) throw new ProviderError(EXIT.ERROR, `The zone ${name} exists on another account.`);
        return { zone: view(there), created: false };
      }
      const z = { id: nextId("zone"), name, status: "pending", nameServers: ["ana.ns.memory.test", "bob.ns.memory.test"], account: acc.id, records: [], forwarding: { enabled: false, status: null, rules: [], catchAll: null } };
      store.set(name, z);
      return { zone: view(z), created: true };
    },
    async records(zone, filter = {}) {
      read("records");
      const z = zoneById(zone);
      return z.records.filter((r) => (!filter.name || r.name === fqdn(filter.name)) && (!filter.type || r.type === String(filter.type).toUpperCase())).map((r) => ({ ...r }));
    },
    async putRecords(zone, wanted, { replace = false } = {}) {
      const z = zoneById(zone);
      const plan = planRecords(await module.records(zone), wanted, { replace });
      if (plan.policies.length) {
        throw new ProviderError(EXIT.ERROR, `The zone already holds a policy under that name: ${plan.policies.map((p) => `${p.existing.name} ${p.existing.content}`).join("; ")}. Nothing was written.`, { policies: plan.policies });
      }
      if (plan.conflicts.length) {
        throw new ProviderError(EXIT.ERROR, `Records already answer these names: ${plan.conflicts.map(recordKey).join("; ")}. Nothing was written.`, { conflicts: plan.conflicts });
      }
      calls.push("putRecords");
      for (const r of plan.remove) z.records = z.records.filter((x) => x.id !== r.id);
      for (const r of plan.write) if (!loseWrites) z.records.push({ id: nextId("rec"), ...r });
      const after = new Set((await module.records(zone)).map(recordKey));
      const lost = [...plan.write, ...plan.unchanged].filter((r) => !after.has(recordKey(r)));
      if (lost.length) throw new ProviderError(EXIT.ERROR, `Written, but not read back: ${lost.map(recordKey).join("; ")}.`, { lost });
      return { written: plan.write, removed: plan.remove, unchanged: plan.unchanged };
    },
    async deleteRecord(zone, id) {
      const z = zoneById(zone);
      calls.push("deleteRecord");
      const before = z.records.length;
      z.records = z.records.filter((r) => r.id !== id);
      return { deleted: z.records.length < before };
    },
    async forwarding(zone) {
      read("forwarding");
      const z = zoneById(zone);
      const mx = z.records.filter((r) => r.type === "MX").map((r) => r.content);
      return { enabled: z.forwarding.enabled, status: z.forwarding.status, mx, foreignMx: mx.filter((h) => !module.meta.forwardingMx.some((re) => re.test(h))), catchAll: z.forwarding.catchAll ?? null };
    },
    async enableForwarding(zone) {
      const state = await module.forwarding(zone);
      if (state.foreignMx.length) throw new ProviderError(EXIT.ERROR, `This domain receives its mail elsewhere (${state.foreignMx.join(", ")}): nothing was changed.`, { foreignMx: state.foreignMx });
      if (state.enabled) return { enabled: true, already: true };
      const z = zoneById(zone);
      calls.push("enableForwarding");
      z.forwarding.enabled = true;
      z.forwarding.status = "ready";
      z.records.push({ id: nextId("rec"), type: "MX", name: z.name, content: "route1.mx.memory.test", priority: 10 });
      return { enabled: (await module.forwarding(zone)).enabled, already: false };
    },
    async destinations() {
      read("destinations");
      return [...dests].map(([email, verified]) => ({ email, verified }));
    },
    async addDestination(email) {
      calls.push("addDestination");
      if (!dests.has(email)) dests.set(email, false);
      return { email, verified: dests.get(email) };
    },
    async forwardingRules(zone) {
      read("forwardingRules");
      return zoneById(zone).forwarding.rules.map((r) => ({ ...r }));
    },
    async addForwardingRule(zone, { from, to }) {
      if ((await module.destinations()).find((d) => d.email === to)?.verified !== true) {
        throw new ProviderError(EXIT.ERROR, `${to} is not verified yet: the rule would not forward. Nothing was created.`);
      }
      const z = zoneById(zone);
      calls.push("addForwardingRule");
      const rule = { id: nextId("rule"), from, to, enabled: true };
      z.forwarding.rules.push(rule);
      return { ...rule };
    },
    async removeForwardingRule(zone, id) {
      const z = zoneById(zone);
      calls.push("removeForwardingRule");
      const before = z.forwarding.rules.length;
      z.forwarding.rules = z.forwarding.rules.filter((r) => r.id !== id);
      return { removed: z.forwarding.rules.length < before };
    },
    async catchAll(zone, target) {
      const z = zoneById(zone);
      calls.push("catchAll");
      z.forwarding.catchAll = target?.to ?? null;
      return { to: z.forwarding.catchAll };
    },
    async deleteZone(zone, { confirm } = {}) {
      const z = zoneById(zone);
      if (confirm !== z.name) throw new ProviderError(EXIT.ERROR, `Deleting a zone is confirmed by its exact name (${z.name}). Nothing was deleted.`);
      calls.push("deleteZone");
      store.delete(z.name);
      return { deleted: true };
    },
    async requirements() {
      return { clis: [], secrets: [module.meta.secret] };
    },
    async status() {
      try {
        const a = await module.account();
        return { signedIn: true, account: a };
      } catch (e) {
        return { signedIn: false, reason: e.message };
      }
    },
    async quotas() {
      return { zones: store.size };
    },
    async rules() {
      return { rules: [] };
    },
    async subprocessor() {
      return { key: "memory-dns", entry: { name: "Zones en mémoire", purpose: "DNS", location: "nowhere" } };
    },
  };
  return { module, zone: (name) => store.get(fqdn(name)), calls, destinations: dests };
}
