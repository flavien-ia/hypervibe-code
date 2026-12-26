// registrar-memory.mjs - A registrar in memory, for the registrar recettes: a module of the registrar
// contract (scripts/registrar/contract.mjs) that keeps its domains in a Map and follows its rules,
// and lets a recette break it where a real registrar breaks: keys refused (`refuse`), a change
// applied later in a task of its own (`delayed`), a zone it serves itself (`servesZone`).
//
//   const m = memoryRegistrar({ domains: { "monsite.fr": { nameServers: [...], own: true } } });
//   m.module           -> hand to openRegistrar({ module: m.module })
//   m.domain(name)     -> the stored domain
//   m.calls            -> [verb, ...]

import { EXIT, ProviderError } from "../../scripts/stack/contract.mjs";
import { nameServerList, redirectTarget } from "../../scripts/registrar/contract.mjs";

export function memoryRegistrar({ domains = {}, refuse = false, delayed = false, servesZone = true, manual = false, redirects = true, writes = ["A", "AAAA", "CNAME", "TXT"], ianaIds = [9999], names = [/memoire/i] } = {}) {
  const store = new Map(Object.entries(domains).map(([name, d]) => [name, { nameServers: [...(d.nameServers ?? ["ns1.memory-registrar.test", "ns2.memory-registrar.test"])], own: d.own ?? true, records: [...(d.records ?? [])], pending: null, redirection: d.redirection ?? null }]));
  const redirectByHand = "scripts/registrar/providers/memory/SETUP.md#redirect";
  const calls = [];
  let ctx = { credential: () => ({ key: "k" }) };
  const keys = () => {
    const k = ctx.credential();
    if (refuse) throw new ProviderError(EXIT.ERROR, "The registrar refused the keys (invalid, or revoked). Nothing was changed.");
    return k;
  };
  const domainOf = (name) => {
    const d = store.get(name);
    if (!d) throw new ProviderError(EXIT.NOT_FOUND, `${name} is not held by this account.`);
    return d;
  };
  const procedure = "scripts/registrar/providers/memory/SETUP.md#by-hand";
  const byHand = (verb) => async () => {
    throw Object.assign(new ProviderError(EXIT.UNSUPPORTED, `The memory registrar cannot do "${verb}" through the harness.`), { verb, procedure });
  };

  const module = {
    meta: {
      capability: "registrar",
      provider: "memory",
      displayName: "Registraire en mémoire",
      rdap: { ianaIds, names },
      servesZones: [/\.memory-registrar\.test$/],
      ...(manual ? { manual: true } : { secret: { item: "MEMORY_REGISTRAR", fields: { key: "api_key" }, label: "the memory registrar's keys" } }),
      keysPage: "https://memory-registrar.test/keys",
      guard: [{ host: "api.memory-registrar.test", change: "any method but GET" }],
      ...(manual || !servesZone ? {} : { writes }),
      unsupported: manual || !servesZone ? { records: procedure, putRecord: procedure, deleteRecord: procedure, redirection: redirectByHand, setRedirection: redirectByHand } : redirects ? {} : { redirection: redirectByHand, setRedirection: redirectByHand },
      notApplicable: ["inventory", "quotas", "snapshot", "remove", "rules", "subprocessor"],
    },
    configure({ credential } = {}) {
      ctx = { credential: credential ?? (() => ({ key: "k" })) };
    },
    async requirements() {
      return { secrets: module.meta.secret ? [module.meta.secret] : [], keysPage: module.meta.keysPage };
    },
    async status() {
      try {
        return { signedIn: true, ...(await module.check()) };
      } catch (e) {
        return { signedIn: false, reason: e.message };
      }
    },
  };
  if (manual) {
    Object.assign(module, { check: byHand("check"), nameServers: byHand("nameServers"), setNameServers: byHand("setNameServers") });
    return { module, domain: (n) => store.get(n), calls };
  }
  Object.assign(module, {
    async check() {
      calls.push("check");
      keys();
      return { account: "compte-memoire" };
    },
    async nameServers(domain) {
      calls.push("nameServers");
      keys();
      const d = domainOf(domain);
      return { nameServers: [...d.nameServers], own: d.own };
    },
    async setNameServers(domain, servers) {
      const list = nameServerList(servers);
      keys();
      const d = domainOf(domain);
      calls.push("setNameServers");
      if (delayed) d.pending = list;
      else {
        d.nameServers = list;
        d.own = false;
      }
      const now = await module.nameServers(domain);
      const pending = now.nameServers.join(" ") !== list.join(" ");
      return { sent: list, nameServers: now.nameServers, pending };
    },
  });
  if (servesZone) {
    Object.assign(module, {
      async records(domain) {
        calls.push("records");
        keys();
        return domainOf(domain).records.map((r) => ({ ...r }));
      },
      async putRecord(domain, record, { replace = false } = {}) {
        keys();
        const d = domainOf(domain);
        if (!writes.includes(record.type)) throw Object.assign(new ProviderError(EXIT.UNSUPPORTED, `A ${record.type} record is added by hand at the memory registrar. Nothing was sent.`), { procedure });
        if (d.records.some((x) => x.type === record.type && x.name === record.name && x.content === record.content)) return { written: d.records.find((x) => x.type === record.type && x.name === record.name && x.content === record.content), replaced: [], unchanged: true };
        const clash = d.records.filter((x) => x.name === record.name && ["A", "AAAA", "CNAME"].includes(x.type) && !(x.type === record.type && x.content === record.content));
        if (clash.length && !replace) throw new ProviderError(EXIT.ERROR, `Records already answer ${record.name}: nothing was written.`, { conflicts: clash });
        calls.push("putRecord");
        d.records = d.records.filter((x) => !clash.includes(x));
        const written = { id: `r${d.records.length + 1}`, ...record };
        d.records.push(written);
        return { written, replaced: clash };
      },
      async deleteRecord(domain, id) {
        keys();
        const d = domainOf(domain);
        calls.push("deleteRecord");
        const before = d.records.length;
        d.records = d.records.filter((r) => r.id !== id);
        return { deleted: d.records.length < before };
      },
    });
    if (redirects) {
      Object.assign(module, {
        async redirection(domain) {
          calls.push("redirection");
          keys();
          const r = domainOf(domain).redirection;
          return r ? { ...r } : null;
        },
        async setRedirection(domain, { to, replace = false } = {}) {
          keys();
          const d = domainOf(domain);
          const target = redirectTarget(domain, to);
          if (d.redirection?.to === target) return { redirection: { ...d.redirection }, replaced: [], created: false, unchanged: true };
          const clash = d.redirection ? [] : d.records.filter((x) => x.name === domain && ["A", "AAAA", "CNAME"].includes(x.type));
          if (clash.length && !replace) throw new ProviderError(EXIT.ERROR, `${domain} already answers as an address: nothing was sent.`, { conflicts: clash });
          calls.push("setRedirection");
          d.records = d.records.filter((x) => !clash.includes(x));
          const created = !d.redirection;
          d.redirection = { id: "redir1", to: target, permanent: true };
          return { redirection: { ...d.redirection }, replaced: clash, created };
        },
      });
    }
  }
  return { module, domain: (n) => store.get(n), calls };
}
