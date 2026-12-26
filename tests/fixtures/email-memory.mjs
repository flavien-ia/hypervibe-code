// email-memory.mjs - A sender in memory, for the email recettes: a module of the email contract
// (scripts/email/contract.mjs) that keeps its domains and keys in Maps and follows its rules, and
// lets a recette break it where a real sender breaks: keys refused (`refuse`), keys that cannot be
// limited (`restricted: false`, decision D1).
//
//   const m = memoryEmail({ domains: { "monsite.fr": "verified" } });
//   m.module      -> hand to openEmail({ module: m.module })
//   m.keys        -> the project keys made: Map<id, {name, domain, value, revoked}>
//   m.calls       -> [verb, ...]

import { EXIT, ProviderError } from "../../scripts/stack/contract.mjs";

export function memoryEmail({ provider = "memory", domains = {}, refuse = false, restricted = true, env = { key: "MEMORY_API_KEY", sender: "MEMORY_FROM_EMAIL", testSender: "test@memory-sender.test" }, detect = { env: ["MEMORY_API_KEY"], packages: ["memory-sender"] } } = {}) {
  const store = new Map(Object.entries(domains).map(([name, status]) => [name, { status, records: [
    { type: "TXT", name: `mem._domainkey.${name}`, content: "p=KEY", purpose: "dkim" },
    { type: "MX", name: `send.${name}`, content: "feedback.memory-sender.test", priority: 10, purpose: "return-path" },
  ] }]));
  const keys = new Map();
  const calls = [];
  let n = 0;
  let ctx = { credential: () => "account-key" };
  const account = () => {
    ctx.credential();
    if (refuse) throw new ProviderError(EXIT.ERROR, "The sender refused the account's key (invalid, or revoked).");
  };
  const procedure = `scripts/email/providers/${provider}/SETUP.md#project-key`;

  const module = {
    meta: {
      capability: "email",
      provider,
      displayName: `Envoi en mémoire (${provider})`,
      secret: { item: provider.toUpperCase(), field: "api_key", env: [env.key], label: `the ${provider} account's key` },
      env,
      detect,
      projectKey: restricted ? { level: "restricted", sending: true, domain: true, byApi: true, procedure } : { level: "dedicated", sending: false, domain: false, byApi: false, procedure },
      keysPage: "https://memory-sender.test/keys",
      dmarc: false,
      unsupported: { senders: procedure, addSender: procedure, alertChannel: procedure, templates: procedure, sendTest: procedure, renewProjectSecret: procedure, ...(restricted ? {} : { projectKey: procedure, projectKeys: procedure, revokeProjectKey: procedure }) },
      notApplicable: ["inventory", "snapshot", "remove"],
      costs: { checked: "2026-10-14", source: "https://memory-sender.test/pricing", free: "100 mails a day", billedWhen: ["beyond 100 mails a day"], prices: [], options: [] },
    },
    configure({ credential } = {}) {
      ctx = { credential: credential ?? (() => "account-key") };
    },
    async domains() {
      calls.push("domains");
      account();
      return [...store].map(([name, d]) => ({ name, status: d.status }));
    },
    async domain(name) {
      calls.push("domain");
      account();
      const d = store.get(name);
      return d ? { name, status: d.status, records: d.records.map((r) => ({ ...r })) } : null;
    },
    async addDomain(name) {
      account();
      const there = store.get(name);
      if (there) return { domain: { name, status: there.status }, records: there.records, created: false };
      calls.push("addDomain");
      store.set(name, { status: "pending", records: [{ type: "TXT", name: `mem._domainkey.${name}`, content: "p=KEY", purpose: "dkim" }] });
      return { domain: { name, status: "pending" }, records: store.get(name).records, created: true };
    },
    async verifyDomain(name) {
      calls.push("verifyDomain");
      account();
      const d = store.get(name);
      if (!d) throw new ProviderError(EXIT.NOT_FOUND, `${name} is not a sending domain of this account.`);
      return { status: d.status };
    },
    async requirements() {
      return { secrets: [module.meta.secret], keysPage: module.meta.keysPage };
    },
    async status() {
      try {
        account();
        return { signedIn: true };
      } catch (e) {
        return { signedIn: false, reason: e.message };
      }
    },
    async quotas() {
      return { plan: "free", perDay: 100, checked: "2026-10-14" };
    },
    async rules() {
      return { rules: [] };
    },
    async subprocessor() {
      return { key: provider, entry: { name: module.meta.displayName, purpose: "transactional email" } };
    },
  };
  if (restricted) {
    Object.assign(module, {
      async projectKey(project, { domain = null } = {}) {
        account();
        calls.push("projectKey");
        const id = `key-${(n += 1)}`;
        const value = `mem_${project}_${n}`;
        keys.set(id, { name: project, domain, value, revoked: false });
        return { key: { id, name: project, restricted: { sending: true, domain } }, value, created: true };
      },
      async projectKeys() {
        account();
        return [...keys].filter(([, k]) => !k.revoked).map(([id, k]) => ({ id, name: k.name, restricted: { sending: true, domain: k.domain } }));
      },
      async revokeProjectKey(id) {
        account();
        calls.push("revokeProjectKey");
        const k = keys.get(id);
        if (!k || k.revoked) return { revoked: false };
        k.revoked = true;
        return { revoked: true };
      },
    });
  }
  return { module, keys, calls, domain: (name) => store.get(name) };
}
