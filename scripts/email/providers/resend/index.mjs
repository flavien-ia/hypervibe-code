// index.mjs - The Resend module of the email capability (scripts/email/contract.mjs): an account's
// sending domains, the records each asks for, their verification, the keys of its projects
// (decision D1), and the code a project receives to send through Resend.
//
// What the module knows of Resend, read in its API reference and documentation on 14/10/2026:
//   - one REST API, `Authorization: Bearer`. The account's key has full access; a key limited to
//     sending is refused everything else (401 `restricted_api_key`), which is how the module tells
//     a project's key given by mistake from the account's;
//   - domains come in pages (`limit` at most 100, `after`, `has_more`), and only a domain read on its
//     own carries its records, named relative to the REGISTERED domain (`send`, `resend._domainkey`
//     for that domain; `send.updates`, `resend._domainkey.updates` for updates.example.fr: seen in a
//     real trial on 20/10/2026, where completing them with the sending domain wrote each name twice
//     and the domain never verified; scripts/email/record-names.mjs), a TXT value sometimes inside
//     quotes; a domain is created once, with its region (eu-west-1 here, so that the mails stay in
//     the European Union where Resend allows it);
//   - a project's key is made with `permission: "sending_access"` and `domain_id`: it can only send,
//     and only from that domain. The list of keys gives their id, name and dates, never their
//     permission nor their domain, and a key's value is in the creation's answer and nowhere else:
//     the harness files what it made with the project, and never takes another key for it;
//   - the plan is not readable through the API: what it allows is the module's, dated (meta.costs);
//     what was sent is counted from the list of emails;
//   - `onboarding@resend.dev` sends at once, but only to the account's owner.
//
// Recettes only: HYPERVIBE_RESEND_API, a fake API on the loopback (anything else is ignored); with
// it, and only then, the key may come from RESEND_API_KEY.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, ProviderError } from "../../../stack/contract.mjs";
import { fqdn, txtText } from "../../../dns/contract.mjs";
import { fullName, nameBase } from "../../record-names.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const API = "https://api.resend.com";
const SETUP = "scripts/email/providers/resend/SETUP.md";
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;
const REGION = "eu-west-1";
const PAGE = 100;
// The list of emails is read back to the first day of the month, never further than this.
const MAX_EMAIL_PAGES = 50;

export const meta = {
  capability: "email",
  provider: "resend",
  displayName: "Resend",
  secret: { item: "RESEND", field: "api_key", env: ["RESEND_API_KEY"], label: "The Resend account's key" },
  env: { key: "RESEND_API_KEY", sender: "RESEND_FROM_EMAIL", testSender: "onboarding@resend.dev" },
  detect: { env: ["RESEND_API_KEY"], packages: ["resend"] },
  projectKey: { level: "restricted", sending: true, domain: true, byApi: true, procedure: `${SETUP}#project-key`, prefix: "re_" },
  keysPage: "https://resend.com/api-keys",
  /** Offered second, for whoever prefers signing in with GitHub (decision of the author, 23/11/2026). */
  proposal: { rank: 2, note: "if you prefer signing in with GitHub" },
  /** What the guardrail asks before at Resend (rule 5b of hooks/rules.mjs): a DELETE; a GET reads, a
   *  POST creates a key or a domain, and they pass. Replayed by test-guard-coverage.mjs. */
  guard: [
    {
      host: "api.resend.com",
      change: "a DELETE: a key revoked (the project that holds it stops sending), a sending domain removed (its mail stops leaving)",
      asks: [
        'curl -s -X DELETE "https://api.resend.com/api-keys/k1"',
        'curl -s -X DELETE "https://api.resend.com/domains/d1"',
      ],
      passes: [
        'curl -s "https://api.resend.com/domains"',
        'curl -s "https://api.resend.com/api-keys"',
        'curl -s -X POST "https://api.resend.com/api-keys" --data @-',
      ],
    },
  ],
  /** What the drift watch probes (hypervibe-watch, outside the harness): the API, without a key. */
  drift: [{ id: "resend", label: "Resend API", url: "https://api.resend.com/domains", expect: [401] }],
  /** How the clock sends an alert through Resend, as data its program fills (C1 of the email
   *  contract, 27/11/2026): the account's key, under RESEND_API_KEY on the clock. */
  alertDelivery: {
    label: "Resend",
    url: "https://api.resend.com/emails",
    method: "POST",
    auth: { header: "Authorization", format: "Bearer {{key}}", secret: "RESEND_API_KEY" },
    body: { from: "{{fromName}} <{{from}}>", to: ["{{to}}"], subject: "{{subject}}", html: "{{html}}" },
  },
  // Resend asks for no DMARC record: the facade writes the observation one where the domain has none.
  dmarc: false,
  costs: {
    checked: "2026-10-14",
    source: "https://resend.com/pricing",
    free: "3,000 emails a month and 100 a day, 3 sending domains, 30 days of logs; the sending stops at the limit, with no overage on the free plan",
    billedWhen: ["a paid plan chosen in Resend's dashboard (Pro: 50,000 emails a month, no daily limit, 10 domains)"],
    prices: [
      { item: "Pro plan, 50,000 emails a month", amount: 20, currency: "USD", per: "month", source: "https://resend.com/pricing" },
      { item: "emails beyond a Pro plan's allowance", amount: 0.9, currency: "USD", per: "1,000 emails", source: "https://resend.com/pricing" },
    ],
    options: [],
  },
  /** The code a project receives (scripts/email/contract.mjs, `templates`): the file, its role, and
   *  where it goes in the project's web folder; the package at the major version it is written for
   *  (`@6`, any 6.x: written without a caret, which the Windows command prompt reads as an escape). */
  templates: {
    packages: ["resend@6"],
    files: [
      { role: "mail", file: "mail.ts", path: "src/server/mail.ts" },
      { role: "contact-router", file: "contact-router.ts", path: "src/server/api/routers/contact.ts" },
      { role: "auth-reset-router", file: "auth-router-with-reset.ts", path: "src/server/api/routers/auth.ts" },
    ],
  },
  // Resend validates a sender by its domain: there is no sender of its own to add.
  // renewProjectSecret (22/11/2026, D3): a Resend key cannot be renewed in place; a leaked one is
  // replaced by a new key (rotate-project-key), the old one revoked at once.
  unsupported: { senders: `${SETUP}#sender`, addSender: `${SETUP}#sender`, renewProjectSecret: `${SETUP}#project-key` },
  notApplicable: ["inventory", "snapshot", "remove"],
};

let ctx = { credential: () => null, fetchImpl: fetch, base: API, loopback: false, envKey: null };

export function configure({ credential, fetchImpl, env = process.env } = {}) {
  const override = env.HYPERVIBE_RESEND_API;
  const loopback = Boolean(override && LOOPBACK.test(override));
  ctx = {
    credential: credential ?? (() => null),
    fetchImpl: fetchImpl ?? fetch,
    base: loopback ? override : API,
    loopback,
    envKey: loopback ? env.RESEND_API_KEY || null : null,
  };
}

function key() {
  const k = ctx.loopback && ctx.envKey ? ctx.envKey : ctx.credential();
  if (!k) throw new ProviderError(EXIT.NOT_CONFIGURED, "The Resend account's key is not readable here.", { procedure: `${SETUP}#keys` });
  return k;
}

/** Before a call, the event loop runs what it held back: a connection the service closed while this
 *  process was busy in a long synchronous step (a child process waited for, such as the manifest's)
 *  is then seen closed, and the call opens a new one. Without it the request leaves on that dead
 *  connection and comes back "fetch failed", nothing concluded: a key made and never filed, or one
 *  not made at all (seen in a recette on a loaded machine, two blocking steps in a row, more than
 *  five seconds, the time a server keeps an idle connection open). */
const settled = () => new Promise((ok) => setTimeout(ok, 0)).then(() => new Promise((ok) => setImmediate(ok)));

/** One call: {status, json, retryAfter}. A network failure throws: never "nothing there". */
async function call(method, path, payload) {
  const k = key();
  await settled();
  let res;
  try {
    res = await ctx.fetchImpl(`${ctx.base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${k}`, Accept: "application/json", ...(payload === undefined ? {} : { "Content-Type": "application/json" }) },
      body: payload === undefined ? undefined : JSON.stringify(payload),
      signal: AbortSignal.timeout(30000),
    });
  } catch (e) {
    throw new ProviderError(EXIT.ERROR, `Resend did not answer (${e.name === "TimeoutError" ? "timeout" : e.message}). Nothing can be concluded.`);
  }
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, retryAfter: res.headers?.get?.("retry-after") ?? null };
}

/** Resend's own words for a refusal (they never carry the key). */
function refusal(step, r) {
  const name = String(r.json?.name ?? "");
  const said = String(r.json?.message ?? `HTTP ${r.status}`).replace(/\.$/, "");
  if (name === "restricted_api_key") {
    return new ProviderError(EXIT.ERROR, `Resend refused (${step}): the key read here can only send. The account's key, with full access, is the one that manages domains and keys: check what the vault holds under ${meta.secret.item}.`, { step, apiCode: name, procedure: `${SETUP}#keys` });
  }
  if (r.status === 401 || (r.status === 403 && /api_key/.test(name))) {
    return new ProviderError(EXIT.ERROR, `Resend refused the account's key (${step}): ${said}. It is wrong or was revoked: make a new one.`, { step, apiCode: name || null, procedure: `${SETUP}#keys` });
  }
  if (r.status === 429) {
    return new ProviderError(EXIT.ERROR, `Resend limits the calls (${step}): ${said}. Wait ${r.retryAfter ? `${r.retryAfter} s` : "a moment"}, then retry.`, { step, apiCode: name || null });
  }
  return new ProviderError(EXIT.ERROR, `Resend refused (${step}): ${said}.`, { step, apiCode: name || null });
}

/** Every element of a list Resend serves in pages (`limit`, `after`, `has_more`). */
async function listAll(path, step) {
  const out = [];
  let after = null;
  for (let page = 0; page < 1000; page += 1) {
    const r = await call("GET", `${path}?limit=${PAGE}${after ? `&after=${encodeURIComponent(after)}` : ""}`);
    if (r.status !== 200 || !Array.isArray(r.json?.data)) throw refusal(step, r);
    out.push(...r.json.data);
    if (!r.json.has_more || !r.json.data.length) return out;
    after = r.json.data[r.json.data.length - 1].id;
  }
  throw new ProviderError(EXIT.ERROR, `Resend kept announcing more pages (${step}): the list was not read to its end.`);
}

const nameOf = (d) => String(d?.name ?? "").toLowerCase();

/** The domain as the account lists it, or null after a read that worked (rule 4). */
async function find(name) {
  const wanted = String(name ?? "").toLowerCase().replace(/\.$/, "");
  return (await listAll("/domains", "domains")).find((d) => nameOf(d) === wanted) ?? null;
}

const PURPOSE = { DKIM: "dkim", DMARC: "dmarc", Tracking: "tracking", Receiving: "receiving" };

/** A record Resend asks for, in the zone's terms: its full name (completed against `base`, the
 *  domain Resend names against), its content without the quotes a TXT value may carry, and what it
 *  is for, said to the person. */
function asked(r, domain, base = domain) {
  const name = fullName(r?.name, domain, base);
  const type = String(r?.type ?? "").toUpperCase();
  const purpose = r?.record === "SPF" ? (type === "MX" ? "return-path" : "spf") : PURPOSE[r?.record] ?? String(r?.record ?? "").toLowerCase();
  return {
    type,
    name: fqdn(name),
    content: type === "TXT" ? txtText(String(r?.value ?? "")) : String(r?.value ?? "").trim().replace(/\.$/, ""),
    ...(r?.priority !== undefined && r?.priority !== null ? { priority: Number(r.priority) } : {}),
    purpose,
    status: String(r?.status ?? "unknown"),
  };
}

export async function domains() {
  return (await listAll("/domains", "domains")).map((d) => ({ name: nameOf(d), status: String(d.status ?? "unknown") }));
}

/** A domain and its records, read on its own (S24); null after a read that worked (rule 4). */
export async function domain(name) {
  const found = await find(name);
  if (!found) return null;
  const r = await call("GET", `/domains/${encodeURIComponent(found.id)}`);
  if (r.status !== 200 || !r.json) throw refusal("domain", r);
  const n = nameOf(r.json);
  const base = nameBase((r.json.records ?? []).map((x) => x?.name), n);
  return { name: n, status: String(r.json.status ?? "unknown"), region: r.json.region ?? null, records: (r.json.records ?? []).map((x) => asked(x, n, base)) };
}

/** Found first (rule 3): a domain the account knows is never created twice. */
export async function addDomain(name) {
  const wanted = String(name ?? "").toLowerCase().replace(/\.$/, "");
  const known = await domain(wanted);
  if (known) return { domain: { name: known.name, status: known.status }, records: known.records, created: false };
  const r = await call("POST", "/domains", { name: wanted, region: REGION });
  if (r.status !== 200 && r.status !== 201) {
    if (/registered already|already exists/i.test(String(r.json?.message ?? ""))) {
      throw new ProviderError(EXIT.ERROR, `Resend says ${wanted} is registered already, yet this account does not list it: another Resend account holds it. Remove it there, or send from that account.`, { step: "create", apiCode: r.json?.name ?? null });
    }
    throw refusal("create", r);
  }
  const made = await domain(wanted);
  if (!made) throw new ProviderError(EXIT.ERROR, `Resend accepted ${wanted}, but does not list it when read back. Nothing more was done.`);
  return { domain: { name: made.name, status: made.status }, records: made.records, created: true };
}

/** Asks Resend to check the records again, then reads the domain (one read: the check runs later at
 *  Resend, and a domain still "pending" is said so). */
export async function verifyDomain(name) {
  const found = await find(name);
  if (!found) throw new ProviderError(EXIT.NOT_FOUND, `The Resend account has no domain ${name}: add it first.`);
  const r = await call("POST", `/domains/${encodeURIComponent(found.id)}/verify`);
  if (r.status !== 200 && r.status !== 202) throw refusal("verify", r);
  const now = await domain(name);
  return { status: now?.status ?? "unknown", records: now?.records ?? [] };
}

/** A project's key (decision D1): it can only send, and only from `domain` when one is given. Its
 *  value is returned to the caller's process, which files it where the project keeps it: never on
 *  a command line, never printed. Read back in the account's list before it is said made. */
export async function projectKey(project, { domain: sendingDomain = null } = {}) {
  const name = String(project ?? "").trim();
  if (!name) throw new ProviderError(EXIT.ERROR, "A project's key needs the project's name.");
  let domainId = null;
  if (sendingDomain) {
    const found = await find(sendingDomain);
    if (!found) throw new ProviderError(EXIT.NOT_FOUND, `The Resend account has no domain ${sendingDomain}: a key limited to it cannot be made yet. Add the domain first.`);
    domainId = found.id;
  }
  const r = await call("POST", "/api-keys", { name: name.slice(0, 50), permission: "sending_access", ...(domainId ? { domain_id: domainId } : {}) });
  if ((r.status !== 200 && r.status !== 201) || !r.json?.id || !r.json?.token) throw refusal("project key", r);
  let listed;
  try {
    listed = (await listAll("/api-keys", "project keys")).find((k) => k.id === r.json.id);
  } catch (e) {
    // Made, then not read back (a limit, the network): the key exists at Resend. Its id goes with the
    // error, for the facade to revoke it (it was never filed), never left open to no one's knowledge
    // (final review, 20/10/2026).
    throw new ProviderError(typeof e?.code === "number" ? e.code : EXIT.ERROR, `Resend made the key ${r.json.id}, but it could not be read back (${e?.message ?? e}): it was not filed.`, { keyId: r.json.id });
  }
  if (!listed) throw new ProviderError(EXIT.ERROR, "Resend answered with a key, but does not list it when read back: it was not filed. Look at the account's keys before trying again.", { keyId: r.json.id });
  return {
    key: { id: r.json.id, name: listed.name, restricted: { sending: true, domain: sendingDomain ? String(sendingDomain).toLowerCase() : null }, createdAt: listed.created_at ?? null },
    value: r.json.token,
    created: true,
  };
}

/** The account's keys, names and dates only: Resend says neither their permission nor their domain
 *  (`restricted: null`), and never their value. */
export async function projectKeys() {
  return (await listAll("/api-keys", "project keys")).map((k) => ({ id: k.id, name: k.name, restricted: null, createdAt: k.created_at ?? null, lastUsedAt: k.last_used_at ?? null }));
}

/** Revoked, then read back gone. A key already gone is said so, after the list was read. */
export async function revokeProjectKey(id) {
  const r = await call("DELETE", `/api-keys/${encodeURIComponent(id)}`);
  if (r.status !== 200 && r.status !== 204 && r.status !== 404) throw refusal("revoke", r);
  const still = (await listAll("/api-keys", "project keys")).some((k) => k.id === id);
  if (still) throw new ProviderError(EXIT.ERROR, `Resend still lists the key ${id} after revoking it: it is not revoked.`, { keyId: id });
  return { revoked: true, ...(r.status === 404 ? { wasGone: true } : {}) };
}

/** What the account offers for the clock's alerts: an address on each verified domain, proposed,
 *  never taken (S27, A24). Resend does not tell the owner's address: the recipient is asked. */
export async function alertChannel() {
  const verified = (await domains()).filter((d) => d.status === "verified").map((d) => d.name);
  return { from: verified.map((d) => `alerts@${d}`), to: [] };
}

/** One test message (3.4.13): {messageId}. Resend refuses an address of a domain it has not
 *  verified, in its words. */
export async function sendTest({ from, to, subject, text, name } = {}) {
  const r = await call("POST", "/emails", { from: name ? `${name} <${from}>` : String(from), to: [String(to)], subject: String(subject), text: String(text) });
  if (r.status !== 200 && r.status !== 202) throw refusal("test message", r);
  return { messageId: r.json?.id ?? null };
}

/** The code a project receives, read from this module's folder. */
export async function templates() {
  return meta.templates.files.map((f) => ({ role: f.role, path: f.path, content: readFileSync(join(HERE, "templates", f.file), "utf8"), packages: meta.templates.packages }));
}

export async function requirements() {
  return { clis: [], secrets: [{ ...meta.secret, rights: "full access", page: meta.keysPage, procedure: `${SETUP}#keys` }] };
}

/** The key answers, with the rights to manage: listing the domains needs full access. */
export async function status() {
  try {
    const list = await domains();
    return { signedIn: true, account: null, domains: list.length, verified: list.filter((d) => d.status === "verified").length };
  } catch (e) {
    // A closed vault says nothing of the key (rule 4, A13): it rises, never "not signed in".
    if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED) throw e;
    return { signedIn: false, reason: e.message, ...(e.procedure ? { procedure: e.procedure } : {}) };
  }
}

/** What the plan allows (the module's figures, dated: Resend does not tell the plan) and what was
 *  sent this month and today, counted from the list of emails (S39, C30). */
export async function quotas({ now = new Date() } = {}) {
  const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  let month = 0;
  let today = 0;
  let after = null;
  let complete = false;
  for (let page = 0; page < MAX_EMAIL_PAGES; page += 1) {
    const r = await call("GET", `/emails?limit=${PAGE}${after ? `&after=${encodeURIComponent(after)}` : ""}`);
    if (r.status !== 200 || !Array.isArray(r.json?.data)) throw refusal("quotas", r);
    let older = false;
    for (const m of r.json.data) {
      const at = Date.parse(String(m.created_at ?? "").replace(" ", "T").replace(/\+00(:00)?$/, "Z"));
      if (!Number.isFinite(at)) continue;
      if (at < monthStart) {
        older = true;
        break;
      }
      month += 1;
      if (at >= dayStart) today += 1;
    }
    if (older || !r.json.has_more || !r.json.data.length) {
      complete = true;
      break;
    }
    after = r.json.data[r.json.data.length - 1].id;
  }
  return {
    plan: null,
    planSaid: "Resend does not tell the plan through its API: the figures are the free plan's, read on its pricing page",
    allowance: { emailsPerMonth: 3000, emailsPerDay: 100, domains: 3 },
    sent: { month, today, complete },
    checked: meta.costs.checked,
    source: meta.costs.source,
  };
}

/** The entries this sender adds to the rule block of a project that sends mail through it (the email
 *  contract's `rules`, amended on 18/10/2026, lot 8 step 8g, decision 3): in French, each with its id. */
export async function rules() {
  return {
    rules: [
      {
        id: "email-resend-project-key",
        scope: "project",
        text: "Email (Resend) : la clé du projet ne sait qu'envoyer, et seulement depuis le domaine du projet ; les domaines et les clés se gèrent avec la clé du compte, jamais depuis le projet.",
      },
      {
        id: "email-resend-test-sender",
        scope: "project",
        text: "Email (Resend) : `onboarding@resend.dev` ne livre qu'au propriétaire du compte Resend : un vrai expéditeur est sur un domaine vérifié.",
      },
    ],
  };
}

/** The privacy registry's entry, worded by the module (lot 8, step 7c: no longer the catalogue's).
 *  The provider carries the mails and their recipients, outside the EU (SCC). Written into a project's registry by `email.mjs subprocessor --provider resend --apply`,
 *  through the registry's own script, which checks it. */
export async function subprocessor() {
  return {
    key: "resend",
    entry: {
      key: "resend",
      name: "Resend Inc.",
      address: "2261 Market Street #4667, San Francisco, CA 94114, USA",
      country: "US",
      purpose: "Envoi d'emails transactionnels",
      dataTypes: ["Email destinataire", "Contenu des emails envoyés"],
      retention: "30 jours pour les logs d'envoi",
      legalBasis: "Exécution du contrat / intérêt légitime",
      isEUResident: false,
      transferMechanism: "Clauses contractuelles types (CCT)",
      privacyUrl: "https://resend.com/legal/privacy-policy",
      dpaUrl: "https://resend.com/legal/dpa",
      i18n: {
        en: {
          purpose: "Transactional email delivery",
          dataTypes: ["Recipient email", "Content of sent emails"],
          retention: "30 days for delivery logs",
          legalBasis: "Contract performance / legitimate interest",
          transferMechanism: "Standard Contractual Clauses (SCC)",
        },
      },
    },
  };
}
