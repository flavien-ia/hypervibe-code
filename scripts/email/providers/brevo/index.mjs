// index.mjs - The Brevo module of the email capability (scripts/email/contract.mjs): an account's
// sending domains, the records each asks for, their authentication, its senders, and the code a
// project receives to send through Brevo.
//
// What the module knows of Brevo, read in its API reference and help center on 14/10/2026:
//   - one REST API (v3), the key in an `api-key` header. An API key is made only in the dashboard,
//     behind a verification code, and may open the whole account. A project's key is therefore NOT
//     an API key since 22/11/2026 (the author's decisions D0 to D5, the email contract amended): it is
//     a private "machine to machine" application of the account (OAuth client_credentials), made
//     with the account's key and limited to `transactional.email:write`, whose client id and secret
//     the project holds (BREVO_CLIENT_ID, BREVO_CLIENT_SECRET). Its routes are those Brevo's own CLI
//     calls (@getbrevo/cli 2.6.1, MIT, read on 21/11/2026), not its published reference, tried on a
//     real account on 22/11/2026:
//       POST /v3/app-store/apps {name, distribution_type: "private", app_type: "oauth.m2m",
//         auth: {type: "m2m", scopes}} -> 201 {app_id, name, version, distribution_type,
//         auth: {client_id, client_secret (64 characters), scopes}}; a name of 48 characters at
//         most (letters, digits, space, . _ -, accented letters), and names are NOT unique: an
//         application is known by its app_id only;
//       GET /v3/app-store/apps[?type=m2m] and GET /v3/app-store/apps/{id}: the client_secret of
//         EVERY application, in clear, to the account's key (never relayed by this module);
//       DELETE /v3/app-store/apps/{id} -> 204, then 404;
//       POST /v3/app-store/apps/{id}/secret/rotate -> 200 {client_id, client_secret}: the old
//         secret is refused at once (no grace window, whatever Brevo's documentation says);
//       POST /realms/partner/oauth/token (form: grant_type=client_credentials, client_id,
//         client_secret, scope) -> {access_token, expires_in: 3600, scope}: no refresh token, and
//         the scope always named (without it the token carries every scope of the application).
//     A token already given keeps working for its hour after the application is deleted or its
//     secret renewed, and a client id serves one account only. The route may change without notice:
//     a refusal that is not the account's key's (401) nor a limit (429) is answered as "not
//     supported", with the procedure of a key a person makes (meta.projectKey.fallback): the
//     dedicated key of before, once the administrator relaxed the rule (decision D1 of 22/11/2026);
//   - a key is deactivated after 90 days without a successful call, even without an expiry date;
//     and Brevo blocks unknown addresses BY ITSELF, 30 days after the last new address that called
//     with a key: a call from an address it has not seen is then refused (401, the address named)
//     until the owner authorises it. Both are said, never taken for a wrong key;
//   - a sending domain is read by its NAME, its records in an object of named entries
//     (`dns_records`: `brevo_code`, `dkim_record`, `dmarc_record` in the documentation, other
//     entries on some accounts): every entry is read, none is assumed; host names come as Brevo
//     writes them ("" for the apex, "mail._domainkey." with its dot). Seen on 16/10/2026 (the
//     corrective 3.4.13): `dkim_record` now comes back null, and the signature goes through two
//     CNAMEs (`dkim1Record`, `dkim2Record`: brevo1._domainkey and brevo2._domainkey, pointing at
//     names Brevo gives, read from its answer and never built); an entry without a value is not a
//     record;
//   - Brevo asks for a DMARC record itself (meta.dmarc), and refuses to authenticate a domain
//     without one (400);
//   - Brevo may also sign with the ACCOUNT's own key, under the selector `mail`: a domain that does
//     not publish it gets a DKIM permerror for that signature (meta.accountSignature, 3.4.13);
//   - a sender is validated apart from its domain (an address on an authenticated domain is
//     active at once; another one waits for the code Brevo mails to it);
//   - the account tells its plan (`plan[]`), and the statistics what was sent today.
//
// Recettes only: HYPERVIBE_BREVO_API, a fake API on the loopback (anything else is ignored); with
// it, and only then, the key may come from BREVO_API_KEY.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, ProviderError } from "../../../stack/contract.mjs";
import { fqdn, txtText } from "../../../dns/contract.mjs";
import { fullName, nameBase } from "../../record-names.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = "https://api.brevo.com";
const API = `${ROOT}/v3`;
/** The one scope a project's application holds, and asks its tokens for. */
const SENDING_SCOPE = "transactional.email:write";
const CLIENT_ID = "BREVO_CLIENT_ID";
const CLIENT_SECRET = "BREVO_CLIENT_SECRET";
const SETUP = "scripts/email/providers/brevo/SETUP.md";
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;

export const meta = {
  capability: "email",
  provider: "brevo",
  displayName: "Brevo",
  secret: { item: "BREVO", field: "api_key", env: ["BREVO_API_KEY"], label: "The Brevo account's key" },
  // `key`: the account's key under this name (the clock's alerts) and a project's key of the
  // earlier kind; `projectKey`: where a project's sending application is filed (A1, 22/11/2026).
  env: { key: "BREVO_API_KEY", sender: "BREVO_SENDER_EMAIL", senderName: "BREVO_SENDER_NAME", projectKey: [CLIENT_ID, CLIENT_SECRET] },
  detect: { env: [CLIENT_ID, "BREVO_API_KEY"], packages: ["@getbrevo/brevo", "@sendinblue/client"] },
  projectKey: { level: "restricted", sending: true, domain: false, byApi: true, procedure: `${SETUP}#project-key`, fallback: `${SETUP}#project-key-manual` },
  keysPage: "https://app.brevo.com/settings/keys/api",
  /** Proposed first when nothing is chosen (decision of the author, 23/11/2026; email/contract.mjs,
   *  proposedSender). */
  proposal: { rank: 1, reason: "many people already have an account there, its interface speaks to people who are not developers, it is a European service, and each project gets a sending application of its own that can only send" },
  /** What the guardrail asks before at Brevo: a DELETE (rule 5b of hooks/rules.mjs), and ANY raw
   *  call to the applications' routes (rule 5d: their reads give every project's secret in clear,
   *  the others make, delete or renew a project's sending application); a GET elsewhere reads, a
   *  POST creates a sender or a domain, and they pass. Replayed by test-guard-coverage.mjs. */
  guard: [
    {
      host: "api.brevo.com",
      change: "a DELETE: a sender or a sending domain removed (the mail sent from them stops leaving); any call to /v3/app-store/apps: every project's sending secret read in clear, or a project's sending application made, deleted or renewed",
      asks: [
        'curl -s -X DELETE "https://api.brevo.com/v3/senders/1"',
        'curl -s -X DELETE "https://api.brevo.com/v3/senders/domains/example.fr"',
        'curl -s "https://api.brevo.com/v3/app-store/apps?type=m2m"',
        'curl -s "https://api.brevo.com/v3/app-store/apps/3f8c1a2e"',
        'curl -s -X POST "https://api.brevo.com/v3/app-store/apps" --data @-',
        'curl -s -X DELETE "https://api.brevo.com/v3/app-store/apps/3f8c1a2e"',
        'curl -s -X POST "https://api.brevo.com/v3/app-store/apps/3f8c1a2e/secret/rotate"',
      ],
      passes: [
        'curl -s "https://api.brevo.com/v3/account"',
        'curl -s "https://api.brevo.com/v3/senders"',
        'curl -s -X POST "https://api.brevo.com/v3/senders" --data @-',
      ],
    },
  ],
  /** What the drift watch probes (hypervibe-watch, outside the harness): the API, without a key. */
  drift: [
    { id: "brevo", label: "Brevo API v3", url: "https://api.brevo.com/v3/account", expect: [401] },
    { id: "brevo-apps", label: "Brevo applications (the route of a project's sending application)", url: "https://api.brevo.com/v3/app-store/apps", expect: [401], note: "not in Brevo's published reference: the route its CLI calls (22/11/2026)" },
  ],
  /** How the clock sends an alert through Brevo, as data its program fills (C1 of the email
   *  contract, 27/11/2026): the account's key, under BREVO_API_KEY on the clock. */
  alertDelivery: {
    label: "Brevo",
    url: "https://api.brevo.com/v3/smtp/email",
    method: "POST",
    auth: { header: "api-key", format: "{{key}}", secret: "BREVO_API_KEY" },
    headers: { Accept: "application/json" },
    body: { sender: { email: "{{from}}", name: "{{fromName}}" }, to: [{ email: "{{to}}" }], subject: "{{subject}}", htmlContent: "{{html}}" },
  },
  dmarc: true,
  /** The account's own key, under this selector, beside the domain's two CNAMEs (3.4.13). */
  accountSignature: { selector: "mail", procedure: `${SETUP}#account-key` },
  costs: {
    checked: "2026-10-14",
    source: "https://www.brevo.com/pricing/",
    free: "300 emails a day, transactional emails through the API included, once Brevo has approved the account for sending",
    billedWhen: ["a paid plan chosen in Brevo's dashboard (Starter: from 5,000 emails a month)", "prepaid email credits bought in the dashboard"],
    prices: [{ item: "Starter plan, from 5,000 emails a month", amount: 7, currency: "EUR", per: "month (monthly billing)", source: "https://www.brevo.com/pricing/" }],
    options: [],
  },
  /** The code a project receives (scripts/email/contract.mjs, `templates`): no package since
   *  22/11/2026 (decision D2): the mail layer asks its token and sends with fetch, the scope named
   *  and a 401 answered once, which Brevo's SDK (6.2.0) does not do. */
  templates: {
    packages: [],
    files: [
      { role: "mail", file: "mail.ts", path: "src/server/mail.ts" },
      { role: "contact-router", file: "contact-router.ts", path: "src/server/api/routers/contact.ts" },
      { role: "auth-reset-router", file: "auth-router-with-reset.ts", path: "src/server/api/routers/auth.ts" },
    ],
  },
  unsupported: {},
  notApplicable: ["inventory", "snapshot", "remove"],
};

let ctx = { credential: () => null, fetchImpl: fetch, base: API, root: ROOT, loopback: false, envKey: null, pause: (ms) => new Promise((ok) => setTimeout(ok, ms)) };

export function configure({ credential, fetchImpl, env = process.env, pause } = {}) {
  const override = env.HYPERVIBE_BREVO_API;
  const loopback = Boolean(override && LOOPBACK.test(override));
  ctx = {
    credential: credential ?? (() => null),
    fetchImpl: fetchImpl ?? fetch,
    base: loopback ? `${override}/v3` : API,
    root: loopback ? override : ROOT,
    loopback,
    envKey: loopback ? env.BREVO_API_KEY || null : null,
    pause: pause ?? ((ms) => new Promise((ok) => setTimeout(ok, ms))),
  };
}

function key() {
  const k = ctx.loopback && ctx.envKey ? ctx.envKey : ctx.credential();
  if (!k) throw new ProviderError(EXIT.NOT_CONFIGURED, "The Brevo account's key is not readable here.", { procedure: `${SETUP}#keys` });
  return k;
}

/** A read or a deletion that does not arrive is asked again, after each of these pauses: both are
 *  safe to repeat (a deletion already done answers 404, which every caller accepts). A creation is
 *  never repeated: a second POST would make a second application. Brevo's list of applications
 *  went unanswered twice in a row from a test machine on 22/11/2026, while it answered from
 *  another machine minutes later: one slow answer must not stand for "Brevo does not answer". */
const REPEATABLE = new Set(["GET", "DELETE"]);
export const RETRY_PAUSES_MS = Object.freeze([2000, 5000]);

/** One call: {status, json}. A network failure throws: never "nothing there". */
async function call(method, path, payload) {
  const k = key();
  let res;
  let text;
  for (let attempt = 0; ; attempt += 1) {
    try {
      res = await ctx.fetchImpl(`${ctx.base}${path}`, {
        method,
        headers: { "api-key": k, Accept: "application/json", ...(payload === undefined ? {} : { "Content-Type": "application/json" }) },
        body: payload === undefined ? undefined : JSON.stringify(payload),
        signal: AbortSignal.timeout(30000),
      });
      text = await res.text();
      break;
    } catch (e) {
      if (REPEATABLE.has(method) && attempt < RETRY_PAUSES_MS.length) {
        await ctx.pause(RETRY_PAUSES_MS[attempt]);
        continue;
      }
      const tries = attempt + 1;
      throw new ProviderError(EXIT.ERROR, `Brevo did not answer (${e.name === "TimeoutError" ? "timeout" : e.message}${tries > 1 ? `, ${tries} tries` : ""}). Nothing can be concluded.`);
    }
  }
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

/** Brevo's own words for a refusal (they never carry the key). */
function refusal(step, r) {
  const said = String(r.json?.message ?? `HTTP ${r.status}`).replace(/\.$/, "");
  const code = r.json?.code ?? null;
  if (r.status === 401 && /unrecogni[sz]ed IP|IP address/i.test(said)) {
    const ip = said.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b|\b(?:[0-9a-f]{0,4}:){2,}[0-9a-f]{0,4}\b/i)?.[0] ?? null;
    return new ProviderError(EXIT.ERROR, `Brevo refused a call from an address it does not know yet${ip ? ` (${ip})` : ""} (${step}): the account blocks unknown addresses. Brevo has mailed the account's owner to confirm it, or it can be authorised in Brevo's security settings; then retry.`, { step, apiCode: code, procedure: `${SETUP}#address` });
  }
  if (r.status === 401) {
    return new ProviderError(EXIT.ERROR, `Brevo refused the account's key (${step}): ${said}. Either it is wrong, or Brevo deactivated it (after 90 days without a call, even without an expiry date), or it was deleted: make a new one.`, { step, apiCode: code, procedure: `${SETUP}#keys` });
  }
  if (r.status === 429) return new ProviderError(EXIT.ERROR, `Brevo limits the calls (${step}): ${said}. Wait a moment, then retry.`, { step, apiCode: code });
  return new ProviderError(EXIT.ERROR, `Brevo refused (${step}): ${said}.`, { step, apiCode: code });
}

const lower = (s) => String(s ?? "").trim().toLowerCase().replace(/\.$/, "");

/** What each entry of `dns_records` is for, from its name (none is assumed). */
function purposeOf(entry) {
  if (/code|verif/i.test(entry)) return "verification";
  if (/dkim/i.test(entry)) return "dkim";
  if (/dmarc/i.test(entry)) return "dmarc";
  if (/spf/i.test(entry)) return "spf";
  return entry;
}

/** A record Brevo asks for, in the zone's terms: its full name, its content without quotes. The
 *  name is completed against `base`: the sending domain while Brevo names against it, as it does for
 *  every domain of the account (no subdomain there yet); the registered domain if its DKIM key's
 *  name says Brevo names a subdomain's records against it, as another sender does (lot 8, step
 *  8l). */
function asked(entry, r, domain, base = domain) {
  const name = fullName(r?.host_name, domain, base);
  const type = String(r?.type ?? "TXT").toUpperCase();
  return {
    type,
    name: fqdn(name),
    content: type === "TXT" ? txtText(String(r?.value ?? "")) : lower(r?.value),
    purpose: purposeOf(entry),
    status: r?.status === true ? "verified" : r?.status === false ? "not_found" : "unknown",
  };
}

const statusOf = (d) => (d?.authenticated ? "verified" : d?.verified ? "pending" : "not_started");

export async function domains() {
  const r = await call("GET", "/senders/domains");
  if (r.status !== 200 || !Array.isArray(r.json?.domains)) throw refusal("domains", r);
  return r.json.domains.map((d) => ({ name: lower(d.domain_name), status: statusOf(d) }));
}

/** A domain and its records, read on its own (S24); null after a read that worked (rule 4). */
export async function domain(name) {
  const wanted = lower(name);
  const r = await call("GET", `/senders/domains/${encodeURIComponent(wanted)}`);
  if (r.status === 404) {
    // A 404 says "not here" only when the list agrees: anything else is not a reading.
    if ((await domains()).some((d) => d.name === wanted)) throw refusal("domain", r);
    return null;
  }
  if (r.status !== 200 || !r.json) throw refusal("domain", r);
  const n = lower(r.json.domain ?? wanted);
  // An entry Brevo leaves null, or without a value (`dkim_record` since its new format), is no record.
  const entries = Object.entries(r.json.dns_records ?? {}).filter(([, v]) => v && typeof v === "object" && String(v.value ?? "").trim());
  const base = nameBase(entries.map(([, v]) => v?.host_name), n);
  return { name: n, status: statusOf(r.json), records: entries.map(([entry, v]) => asked(entry, v, n, base)) };
}

/** Found first (rule 3): a domain the account knows is never created twice. */
export async function addDomain(name) {
  const wanted = lower(name);
  const known = await domain(wanted);
  if (known) return { domain: { name: known.name, status: known.status }, records: known.records, created: false };
  const r = await call("POST", "/senders/domains", { name: wanted });
  if (r.status !== 200 && r.status !== 201) throw refusal("create", r);
  const made = await domain(wanted);
  if (!made) throw new ProviderError(EXIT.ERROR, `Brevo accepted ${wanted}, but does not show it when read back. Nothing more was done.`);
  return { domain: { name: made.name, status: made.status }, records: made.records, created: true };
}

/** Asks Brevo to authenticate the domain against its records, then reads it. Records Brevo does not
 *  find yet are a refusal of Brevo's, said with the records' state: the zone may still be
 *  publishing them, and the call can be made again. */
export async function verifyDomain(name) {
  const wanted = lower(name);
  const r = await call("PUT", `/senders/domains/${encodeURIComponent(wanted)}/authenticate`);
  if (r.status === 404) throw new ProviderError(EXIT.NOT_FOUND, `The Brevo account has no domain ${wanted}: add it first.`);
  const now = await domain(wanted);
  if (r.status !== 200 && r.status !== 204) {
    const pending = (now?.records ?? []).filter((x) => x.status !== "verified").map((x) => `${x.type} ${x.name}`);
    throw new ProviderError(EXIT.ERROR, `Brevo could not authenticate ${wanted} yet: ${String(r.json?.message ?? `HTTP ${r.status}`).replace(/\.$/, "")}.${pending.length ? ` Not found by Brevo yet: ${pending.join(", ")}.` : ""} A zone can take a few minutes to publish: retry later.`, { step: "verify", apiCode: r.json?.code ?? null, records: now?.records ?? [] });
  }
  return { status: now?.status ?? "unknown", records: now?.records ?? [] };
}

/** The account's senders, as Brevo shows them: an active one can send. */
export async function senders() {
  const r = await call("GET", "/senders");
  if (r.status !== 200 || !Array.isArray(r.json?.senders)) throw refusal("senders", r);
  return r.json.senders.map((s) => ({ address: lower(s.email), name: s.name ?? null, verified: s.active === true }));
}

/** A sender added, then read back. One already there is said, never added twice. An address on an
 *  authenticated domain is active at once; another one waits for the code Brevo mails to it. */
export async function addSender({ address, name } = {}) {
  const email = lower(address);
  if (!email || !String(name ?? "").trim()) throw new ProviderError(EXIT.ERROR, "A Brevo sender needs an address and a name (Brevo refuses an empty name).");
  const before = (await senders()).find((s) => s.address === email);
  if (before) return { address: email, verified: before.verified, created: false };
  const r = await call("POST", "/senders", { name: String(name).trim(), email });
  if (r.status !== 200 && r.status !== 201) throw refusal("add sender", r);
  const after = (await senders()).find((s) => s.address === email);
  if (!after) throw new ProviderError(EXIT.ERROR, `Brevo accepted the sender ${email}, but does not list it when read back.`);
  return { address: email, verified: after.verified, created: true, ...(after.verified ? {} : { procedure: `${SETUP}#sender` }) };
}

/** One test message, through the transactional API (3.4.13): {messageId}. A sender Brevo has not
 *  validated is refused in its words. */
export async function sendTest({ from, to, subject, text, name } = {}) {
  const r = await call("POST", "/smtp/email", { sender: { email: lower(from), name: String(name ?? from) }, to: [{ email: String(to) }], subject: String(subject), textContent: String(text) });
  if (r.status !== 201 && r.status !== 200) throw refusal("test message", r);
  return { messageId: r.json?.messageId ?? null };
}

// ── A project's sending application (22/11/2026, the email contract amended: A1 to A3, D3) ──
/** The name Brevo accepts for an application, from the project's: its letters, digits, spaces and
 *  `. _ -` (accented letters kept), 48 characters at most. */
export function applicationName(project) {
  const kept = String(project ?? "").normalize("NFC").replace(/[^\p{L}\p{N} ._-]+/gu, "-").replace(/-{2,}/g, "-").replace(/^[-. ]+|[-. ]+$/g, "");
  return kept.slice(0, 48).replace(/[-. ]+$/, "") || "hypervibe-project";
}

/** Not a refusal of the account's key nor a limit: the applications' route does not answer as it
 *  did (it is not in Brevo's published reference). "Not supported", with the procedure of a key a
 *  person makes (A3), and the id of an application made all the same, for the facade to delete. */
function routeRefused(step, r, extra = {}) {
  const said = r ? String(r.json?.message ?? r.json?.error ?? `HTTP ${r.status}`).replace(/\.$/, "") : "an answer of an unexpected shape";
  return new ProviderError(EXIT.UNSUPPORTED, `Brevo did not make the project's sending application (${step}: ${said}). Its route is not in Brevo's published reference and may have changed: the project's key is then made by a person, in Brevo's dashboard.`, { step, procedure: meta.projectKey.fallback, fallback: "dashboard-key", ...extra });
}

/** A refusal of the account's key (401) or a limit (429), said as for every other call; anything
 *  else at the applications' route is the route refusing. */
function appStoreRefusal(step, r, extra = {}) {
  if (r.status === 401 || r.status === 429) return Object.assign(refusal(step, r), extra);
  return routeRefused(step, r, extra);
}

/** A token for the application, its scope named: {token, scope, expiresIn}, or null when Brevo
 *  refuses the client. The token stays in this process: proof that the application works. */
async function tokenFor(clientId, clientSecret) {
  let res;
  try {
    res = await ctx.fetchImpl(`${ctx.root}/realms/partner/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: clientId, client_secret: clientSecret, scope: SENDING_SCOPE }).toString(),
      signal: AbortSignal.timeout(30000),
    });
  } catch (e) {
    throw new ProviderError(EXIT.ERROR, `Brevo did not answer for a token (${e.name === "TimeoutError" ? "timeout" : e.message}). Nothing can be concluded.`);
  }
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  if (res.status !== 200 || typeof json?.access_token !== "string" || !json.access_token) return null;
  return { scope: String(json.scope ?? "").trim(), expiresIn: Number(json.expires_in) || null };
}

/** The application's credentials as the project files them (A1). */
const asValue = (clientId, clientSecret) => ({ [CLIENT_ID]: clientId, [CLIENT_SECRET]: clientSecret });

/** Whether a client works and holds the sending scope alone: a token asked twice at most (an
 *  application just made may take a moment to answer). */
async function provenSending(clientId, clientSecret) {
  for (let i = 0; i < 2; i += 1) {
    const t = await tokenFor(clientId, clientSecret);
    if (t) return t.scope === SENDING_SCOPE ? { ok: true } : { ok: false, why: `its token carries "${t.scope}", not "${SENDING_SCOPE}" alone` };
    if (i === 0) await ctx.pause(1500);
  }
  return { ok: false, why: "Brevo refused it a token" };
}

/** The project's sending application, made with the account's key (A3): limited to sending, its
 *  token tried before the credentials leave this function. The secret goes to the caller's process
 *  only (rule 5). One that does not prove itself is handed back with its id (keyId), for the facade
 *  to delete. */
export async function projectKey(project) {
  const name = applicationName(project);
  const r = await call("POST", "/app-store/apps", { name, distribution_type: "private", app_type: "oauth.m2m", auth: { type: "m2m", scopes: [SENDING_SCOPE] } });
  const id = typeof r.json?.app_id === "string" && r.json.app_id ? r.json.app_id : null;
  if (r.status !== 201 && r.status !== 200) throw appStoreRefusal("create", r, id ? { keyId: id } : {});
  const auth = r.json?.auth ?? {};
  const clientId = String(auth.client_id ?? r.json?.client_id ?? "");
  const clientSecret = String(auth.client_secret ?? r.json?.client_secret ?? "");
  const scopes = Array.isArray(auth.scopes ?? r.json?.scopes) ? (auth.scopes ?? r.json.scopes) : null;
  if (!id) throw routeRefused("create", null);
  if (!clientId || clientSecret.length < 32) throw routeRefused("create", null, { keyId: id });
  if (scopes && (scopes.length !== 1 || scopes[0] !== SENDING_SCOPE)) {
    throw routeRefused("create", { status: r.status, json: { message: `the application holds ${JSON.stringify(scopes)}, not "${SENDING_SCOPE}" alone` } }, { keyId: id });
  }
  const proof = await provenSending(clientId, clientSecret);
  if (!proof.ok) throw routeRefused("token", { status: 0, json: { message: proof.why } }, { keyId: id });
  return { key: { id, name: String(r.json?.name ?? name), restricted: { sending: true, domain: null }, scope: SENDING_SCOPE }, value: asValue(clientId, clientSecret), created: true };
}

/** The account's machine-to-machine applications: names and limits, NEVER a secret (Brevo's list
 *  gives every one in clear: only the fields below leave this function). */
export async function projectKeys() {
  const r = await call("GET", "/app-store/apps?type=m2m");
  if (r.status !== 200 || !Array.isArray(r.json)) throw appStoreRefusal("project keys", r);
  return r.json
    .filter((a) => a && typeof a.app_id === "string")
    .map((a) => {
      const scopes = Array.isArray(a.scopes) ? a.scopes.map(String) : [];
      return { id: a.app_id, name: a.name ?? null, restricted: { sending: scopes.length === 1 && scopes[0] === SENDING_SCOPE, domain: null }, scopes };
    });
}

/** One application deleted, then read back gone (its own read answers 404). A token it gave keeps
 *  working for its hour: said. */
export async function revokeProjectKey(id) {
  const path = `/app-store/apps/${encodeURIComponent(String(id))}`;
  const d = await call("DELETE", path);
  if (d.status !== 204 && d.status !== 200 && d.status !== 404) throw appStoreRefusal("revoke", d);
  const g = await call("GET", path);
  if (g.status === 200) throw new ProviderError(EXIT.ERROR, `Brevo still shows the application ${id} after its deletion: it may still send. Retry, or delete it in Brevo's dashboard.`, { step: "revoke" });
  if (g.status !== 404) throw appStoreRefusal("revoke", g);
  return { revoked: true, ...(d.status === 404 ? { wasGone: true } : {}), lingering: "a token the application gave keeps working until it expires, an hour at most" };
}

/** The application's secret renewed in place, for a secret that leaked (D3): the old one is
 *  refused at once, the new one tried before it leaves this function. */
export async function renewProjectSecret(id) {
  const r = await call("POST", `/app-store/apps/${encodeURIComponent(String(id))}/secret/rotate`);
  if (r.status !== 200 && r.status !== 201) throw appStoreRefusal("renew", r);
  const clientId = String(r.json?.client_id ?? r.json?.auth?.client_id ?? "");
  const clientSecret = String(r.json?.client_secret ?? r.json?.auth?.client_secret ?? "");
  if (!clientId || clientSecret.length < 32) throw new ProviderError(EXIT.ERROR, `Brevo renewed the secret of the application ${id} but gave it back in a shape this harness does not read: the old secret is refused already. Renew it again.`, { step: "renew" });
  const proof = await provenSending(clientId, clientSecret);
  if (!proof.ok) throw new ProviderError(EXIT.ERROR, `Brevo renewed the secret of the application ${id}, but the new one does not work (${proof.why}): the old one is refused already. Renew it again, or make the project a new application (rotate-project-key).`, { step: "renew" });
  return { key: { id: String(id), name: null, restricted: { sending: true, domain: null }, scope: SENDING_SCOPE }, value: asValue(clientId, clientSecret) };
}

/** What the account offers for the clock's alerts, proposed, never taken (S27, A24): its active
 *  senders, and the account's own address as the recipient. */
export async function alertChannel() {
  const from = (await senders()).filter((s) => s.verified).map((s) => s.address);
  const r = await call("GET", "/account");
  if (r.status !== 200 || !r.json) throw refusal("account", r);
  return { from, to: r.json.email ? [lower(r.json.email)] : [] };
}

/** The code a project receives, read from this module's folder. */
export async function templates() {
  return meta.templates.files.map((f) => ({ role: f.role, path: f.path, content: readFileSync(join(HERE, "templates", f.file), "utf8"), packages: meta.templates.packages }));
}

export async function requirements() {
  return { clis: [], secrets: [{ ...meta.secret, rights: "the whole account: it makes each project's sending application, and never goes into a project", page: meta.keysPage, procedure: `${SETUP}#keys` }] };
}

/** The key answers, for which account. */
export async function status() {
  const r = await call("GET", "/account");
  if (r.status !== 200 || !r.json) {
    const e = refusal("status", r);
    return { signedIn: false, reason: e.message, ...(e.procedure ? { procedure: e.procedure } : {}) };
  }
  return { signedIn: true, account: r.json.companyName ?? null, owner: r.json.email ? lower(r.json.email) : null };
}

const day = (d) => d.toISOString().slice(0, 10);

/** What the plan allows, as the account tells it (S39, C30), and what was sent today. */
export async function quotas({ now = new Date() } = {}) {
  const a = await call("GET", "/account");
  if (a.status !== 200 || !a.json) throw refusal("quotas", a);
  const plan = (Array.isArray(a.json.plan) ? a.json.plan : []).map((p) => ({ type: p.type ?? null, credits: typeof p.credits === "number" ? p.credits : null, creditsType: p.creditsType ?? null }));
  const s = await call("GET", `/smtp/statistics/aggregatedReport?startDate=${day(now)}&endDate=${day(now)}`);
  if (s.status !== 200 || !s.json) throw refusal("quotas", s);
  return {
    plan,
    planSaid: "as Brevo's account tells it (`credits` are Brevo's own count for each line of the plan)",
    allowance: plan.some((p) => p.type === "free") ? { emailsPerDay: 300 } : null,
    sent: { today: typeof s.json.requests === "number" ? s.json.requests : null },
    checked: meta.costs.checked,
    source: meta.costs.source,
  };
}

/** The entries this sender adds to the rule block of a project that sends mail through it (the email
 *  contract's `rules`, amended on 18/10/2026, lot 8 step 8g, decision 3): written into the project's
 *  CLAUDE.md like the database's, hence in French, each with its id; the engine updates an untouched
 *  copy and keeps an edited one. */
export async function rules() {
  return {
    rules: [
      {
        id: "email-brevo-template-braces",
        scope: "project",
        text: "Email (Brevo) : Brevo lit `{{` dans le corps d'un message comme son propre langage de gabarit, et jette le message en silence après avoir répondu 201, sans que le `try/catch` ne voie rien : toute valeur insérée dans `htmlContent` passe par `escapeForBrevo()` (`src/server/mail.ts`), et un `textContent` sépare au moins chaque paire d'accolades (`.replace(/\\{(?=\\{)/g, \"{ \")`, qui rend `{{{` en `{ { {` : séparer `{{` seul laissait `{ {{`). `await sendMail(...)` veut dire « envoi tenté », pas « envoyé » : un envoi critique (réinitialisation de mot de passe, paiement) se fait suivre par un webhook de Brevo.",
      },
      {
        id: "email-brevo-active-sender",
        scope: "project",
        text: "Email (Brevo) : un expéditeur doit être actif chez Brevo (une adresse du domaine authentifié, ou validée par le code que Brevo envoie), sinon les messages ne partent pas.",
      },
      {
        id: "email-brevo-sending-app",
        scope: "project",
        text: "Email (Brevo) : le projet envoie par une application Brevo qui ne sait qu'envoyer (`BREVO_CLIENT_ID`, `BREVO_CLIENT_SECRET`, jamais une clé d'API du compte) : `sendMail()` demande un jeton d'une heure, toujours avec la portée `transactional.email:write`, le garde en mémoire et le redemande seul (à l'échéance, ou une fois sur un 401). Le jeton ni le secret ne se journalisent jamais. Un jeton déjà délivré reste valable jusqu'à une heure après la suppression de l'application ou le renouvellement de son secret, et un identifiant ne vaut que pour un compte Brevo.",
      },
      {
        id: "email-brevo-idle-key",
        scope: "project",
        text: "Email (Brevo) : une clé sans appel réussi pendant 90 jours est désactivée par Brevo, même sans date d'expiration.",
      },
      {
        id: "email-brevo-unknown-addresses",
        scope: "project",
        text: "Email (Brevo) : 30 jours après la dernière adresse nouvelle, Brevo refuse les appels venus d'adresses qu'il n'a jamais vues ; un site qui envoie depuis des fonctions serverless (dont l'adresse change) peut être refusé : le propriétaire autorise l'adresse, ou lève ce blocage pour les clés d'API (Settings, Security, Authorized IPs).",
      },
    ],
  };
}

/** The privacy registry's entry, worded by the module (lot 8, step 7c: no longer the catalogue's).
 *  The provider carries the mails and their recipients, in the EU. Written into a project's registry by `email.mjs subprocessor --provider brevo --apply`,
 *  through the registry's own script, which checks it. */
export async function subprocessor() {
  return {
    key: "brevo",
    entry: {
      key: "brevo",
      name: "Sendinblue SAS (Brevo)",
      address: "17 rue Salneuve, 75017 Paris, France",
      country: "FR",
      purpose: "Envoi d'emails transactionnels et campagnes",
      dataTypes: ["Email destinataire", "Nom (si fourni)", "Contenu des emails envoyés"],
      retention: "6 mois pour les logs d'envoi",
      legalBasis: "Exécution du contrat / intérêt légitime",
      isEUResident: true,
      transferMechanism: null,
      privacyUrl: "https://www.brevo.com/legal/privacypolicy/",
      dpaUrl: "https://www.brevo.com/legal/data-processing-agreement/",
      i18n: {
        en: {
          purpose: "Transactional email and campaign delivery",
          dataTypes: ["Recipient email", "Name (if provided)", "Content of sent emails"],
          retention: "6 months for delivery logs",
          legalBasis: "Contract performance / legitimate interest",
        },
      },
    },
  };
}
