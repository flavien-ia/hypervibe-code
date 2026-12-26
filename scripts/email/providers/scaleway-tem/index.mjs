// index.mjs - The Scaleway Transactional Email module of the email capability
// (scripts/email/contract.mjs): an account's sending domains, the records each asks for, their
// verification, the keys of its projects (decision D1), and the code a project receives to send
// through Scaleway. Added on 26/11/2026 (the author's decision of that day, for the 3.5.0 final): the
// European stack's second sender, on the same account as the rest of that stack.
//
// What the module knows of Scaleway Transactional Email, read on 26/11/2026 in the API's generated
// SDKs (scaleway/scaleway-sdk-js, packages_generated/tem/src/v1alpha1: api.gen.ts, types.gen.ts,
// marshalling.gen.ts; scaleway/scaleway-sdk-go, api/tem/v1alpha1), in its Terraform provider
// (scaleway/terraform-provider-scaleway, docs/resources/tem_domain.md, internal/services/tem) and in
// the text of its documentation (scaleway/docs-content: transactional-email/how-to, concepts, faq,
// reference-content/tem-capabilities-and-limits, iam/policies-permissions/permission-sets), the
// pages of scaleway.com itself answering 403 to a reader that is not a browser:
//   - one REST API, `X-Auth-Token: <secret key>` (the account API's own header), at
//     https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par: the service lives in
//     the fr-par region only, every piece of data in the European Union;
//   - a sending domain belongs to a Scaleway Project. It is created once (POST /domains
//     {domain_name, project_id, autoconfig}), listed in pages (`page`, `page_size` up to 1000,
//     `name`, `project_id`; {total_count, domains}), and read on its own (GET /domains/{id}), its
//     records in `records`: {spf, dkim, dmarc, mx}, each {name, value}, an MX value written
//     "PRIORITY EXCHANGE" (the blackhole the service gives a domain that receives no mail of its
//     own); older fields (`spf_config`, the include alone; `dkim_config`, the public key alone) are
//     not records and are not read. Its status: unknown, checked (verified), unchecked, invalid,
//     locked, revoked, pending, autoconfiguring. A check is asked (POST /domains/{id}/check), runs
//     later, and the domain is read back; GET /domains/{id}/verification says each record's state.
//     A domain is never deleted: it is REVOKED (POST /domains/{id}/revoke), a POST that the
//     guardrail asks before (rule 5e of hooks/rules.mjs); revokeDomain does it for a domain of the
//     project's own Project only, when /delete-project is told to (18/12/2026). The service's own configuration of the
//     records (`autoconfig`) serves a domain whose DNS is Scaleway's only: never asked here, the
//     records go where the domain's zone lives, through the dns capability;
//   - a message: POST /emails {from: {email, name}, to: [{email, name}], subject, text, html,
//     project_id}, answered {emails: [...]} (one per recipient, each with its message_id). The
//     service refuses a subject, a text or an HTML shorter than 10 characters (Anymail's notes on
//     the service, read the same day), 10 recipients and 2 MB per message by default;
//   - the keys: Scaleway's IAM. Seventeen permission sets, all scoped by Project; the one that only
//     sends is `TransactionalEmailEmailApiCreate`. A project's key is an IAM application of its own,
//     a policy that gives it that set on the project's Project alone, and an API key of that
//     application: it can send, from the domains of that Project, and nothing else. The account's
//     key (the stack's, vault item SCALEWAY) needs `TransactionalEmailFullAccess` on every Project,
//     which joins the stack's key through scripts/stack/account-keys.mjs (a key that the other
//     modules of the stack compose). A key made before that line existed lacks it: status() reads
//     the key's rights and says it missing, with the procedure (SETUP.md#rights);
//   - an API key cannot be renewed in place: a leaked one is replaced (rotate-project-key), and it
//     expires where the organisation caps the life of its keys (a year by default);
//   - the clock's alerts (27/11/2026): described as data (meta.alertDelivery), with the account's
//     secret key under SCALEWAY_TEM_ALERT_KEY on the clock and the sending domain's Project;
//   - the plans are a Project's ("Plans are scoped to Projects", how-to/manage-tem-plans):
//     Essential (pay as you go, no commitment) and Scale (100,000 emails, a dedicated address, a
//     30-day commitment); what a Project subscribed and sent this month is read (GET
//     /offer-subscriptions, GET /project-consumption). A Project's Essential subscription says 300
//     emails a month included (`included_monthly_emails`, read on a real account on 02/12/2026);
//     whether the bill counts them Project by Project or once for the organisation is not
//     established, and nothing here says either;
//   - a Project that never set a sending domain up holds NO plan (seen the same day): GET
//     /offer-subscriptions?project_id= answers {total_count: 0, offer_subscriptions: []}, and POST
//     /domains answers 403, "No active offer subscription". The key has the right: a plan is what
//     the Project lacks. Scaleway's console makes the person choose one at a Project's first
//     domain; through the API it is chosen by PATCH /offer-subscriptions {project_id, name}
//     (UpdateOfferSubscription of the SDKs: no call creates a subscription apart), answered with
//     the subscription. addDomain chooses Essential for a Project that has none, once, and says so
//     (`offer`); a plan in place, whichever it is, is never changed;
//   - a domain just created in a new Project is not served at once: GET /domains/{id} answered 404
//     for a few seconds (same day). addDomain reads it back a few times before it concludes.
//
// Recettes only: HYPERVIBE_SCALEWAY_TEM_API, a fake API on the loopback (anything else is ignored),
// that answers for the transactional email API and the account's API alike (one host at
// Scaleway); with it, and only then, the key may come from SCW_ACCESS_KEY and SCW_SECRET_KEY.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, ProviderError } from "../../../stack/contract.mjs";
import { fqdn, txtText } from "../../../dns/contract.mjs";
import { manifestExistant } from "../../../manifest/locate.mjs";
import { scalewayAccount } from "../../../storage/providers/s3/scaleway-account.mjs";
import { keyReadiness } from "../../../storage/providers/s3/scaleway-rights.mjs";
import { fullName, nameBase } from "../../record-names.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = "https://api.scaleway.com";
const REGION = "fr-par";
const TEM = `/transactional-email/v1alpha1/regions/${REGION}`;
const SETUP = "scripts/email/providers/scaleway-tem/SETUP.md";
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;
const PAGE = 100;
/** The plan the harness chooses for a Project that has none, at its first sending domain: pay as
 *  you go, no commitment. Never the other one (a fixed price, 30 days of commitment). */
export const OFFER = "essential";
/** What Scaleway says of a Project without a plan (a 403 that is not a matter of rights). */
const NO_OFFER = /offer[ _-]?subscription/i;
/** How long a domain just created is waited for when read back, in milliseconds between two
 *  reads: Scaleway took a few seconds to serve the first domain of a new Project. */
const READ_BACK = Object.freeze([2000, 3000, 5000, 10000]);
/** The one permission set a project's key holds: sending through the API, nothing else. */
export const SENDING_SET = "TransactionalEmailEmailApiCreate";
/** What the account's key needs for this module (status() reads it, account-keys.mjs composes it). */
export const ACCOUNT_NEEDS = Object.freeze([
  { set: "TransactionalEmailFullAccess", everywhere: true },
  { set: "IAMManager" },
  { set: "ProjectManager" },
]);
const SECRET_VAR = "SCALEWAY_TEM_SECRET_KEY";
const PROJECT_VAR = "SCALEWAY_TEM_PROJECT_ID";
/** The names a project's things live under at Scaleway: the Project the host, the database and the
 *  storage already give a project, and the sending application of its own. */
const scopeOf = (project) => `hypervibe-${project}`;
const appOf = (project) => `hypervibe-${project}-mail`;
const APP_NAME = /^hypervibe-([a-z0-9][a-z0-9-]*)-mail$/;

export const meta = {
  capability: "email",
  provider: "scaleway-tem",
  displayName: "Scaleway Transactional Email",
  // The stack's key, the same vault item as the host's, the database's and the storage's (one item
  // per account): a pair, read in the vault only (nothing of it predates the vault).
  secret: { item: "SCALEWAY", fields: { accessKeyId: "access_key_id", secretKey: "secret_access_key" }, env: [], label: "the Scaleway API key (its access key and secret key)" },
  // `key`: the project key's secret, among the variables a project's key is filed under (A1).
  env: { key: SECRET_VAR, sender: "SCALEWAY_TEM_FROM_EMAIL", senderName: "SCALEWAY_TEM_FROM_NAME", projectKey: [SECRET_VAR, PROJECT_VAR] },
  detect: { env: [SECRET_VAR], packages: [] },
  projectKey: { level: "restricted", sending: true, domain: true, byApi: true, procedure: `${SETUP}#project-key` },
  keysPage: "https://console.scaleway.com/iam/api-keys",
  /** Proposed first for a project that has a domain of its own, where the stack says so (the email
   *  entry's `withDomain`, decision of the author of 26/11/2026), never otherwise: it sends from a
   *  verified domain only, and it is not offered where the stack's account is not Scaleway's
   *  (`only`, read by proposedSender and by /start-hypervibe-code). */
  proposal: {
    rank: 3,
    only: "with-domain",
    reason: "the project has a domain of its own, and this service is on the same account as the rest of the stack: no other account to open, no postal address to give, its data kept in Paris, and each project gets a key of its own that can only send, from its own domains",
    note: "for a project with a domain of its own",
  },
  /** What the guardrail asks before at Scaleway (hooks/rules.mjs): a DELETE (rule 5b: a key or an
   *  application revoked, the project stops sending) and a domain's revocation, a POST (rule 5e:
   *  its mail stops leaving); a GET reads, a POST creates a domain or asks for its check, and they
   *  pass. Replayed by test-guard-coverage.mjs. */
  guard: [
    {
      host: "api.scaleway.com",
      change: "a DELETE: a project's sending key or its application removed (the project stops sending); a POST to a domain's revoke: the sending domain removed (its mail stops leaving)",
      asks: [
        'curl -s -X POST "https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/domains/d1/revoke"',
        'curl -s -X DELETE "https://api.scaleway.com/iam/v1alpha1/api-keys/SCWABCDEFGHIJKLMNOPQ"',
        'curl -s -X DELETE "https://api.scaleway.com/iam/v1alpha1/applications/3f8c1a2e-0000-4000-8000-000000000001"',
      ],
      passes: [
        'curl -s "https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/domains"',
        'curl -s -X POST "https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/domains" --data @-',
        'curl -s -X POST "https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/domains/d1/check"',
      ],
    },
  ],
  /** What the drift watch probes (hypervibe-watch, outside the harness): the API, without a key. */
  drift: [{ id: "scaleway-tem", label: "Scaleway Transactional Email API (v1alpha1, fr-par)", url: "https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/domains", expect: [401, 403], note: "an alpha version of the API: a v1beta1 or v1 appearing is worth reading" }],
  /** How the clock sends an alert through Scaleway, as data its program fills (C1 of the email
   *  contract, 27/11/2026): the secret key of the stack's account (the vault's secret_access_key),
   *  under SCALEWAY_TEM_ALERT_KEY on the clock, and the Project of the sending domain, which
   *  alertChannel() gives for each address it proposes. */
  alertDelivery: {
    label: "Scaleway Transactional Email",
    url: "https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/emails",
    method: "POST",
    auth: { header: "X-Auth-Token", format: "{{key}}", secret: "SCALEWAY_TEM_ALERT_KEY" },
    key: { field: "secret_access_key" },
    headers: { Accept: "application/json" },
    body: { from: { email: "{{from}}", name: "{{fromName}}" }, to: [{ email: "{{to}}" }], subject: "{{subject}}", text: "{{text}}", html: "{{html}}", project_id: "{{projectId}}" },
    fields: { projectId: "the Scaleway Project of the sending domain (alert-channel gives it, for each address it proposes)" },
  },
  // The service gives a DMARC record with the domain's records: written at p=none (dmarcAtNone).
  dmarc: true,
  costs: {
    checked: "2026-11-26",
    source: "https://www.scaleway.com/en/pricing/managed-services/",
    free: "Essential plan (pay as you go, no commitment), which the harness chooses for a project's own Scaleway Project at its first sending domain: 300 emails a month included in that Project's subscription, then 0.25 EUR per 1,000; a sending domain needs SPF and DKIM before anything leaves; the account needs a payment method",
    billedWhen: ["emails beyond the 300 a Project's Essential subscription includes each month", "the Scale plan, chosen in Scaleway's console for a Project, never by the harness (100,000 emails included, a dedicated address, a 30-day commitment)"],
    prices: [
      { item: "emails beyond the free allowance, Essential plan", amount: 0.25, currency: "EUR", per: "1,000 emails", vatExcluded: true, source: "https://www.scaleway.com/en/docs/transactional-email/concepts/" },
      { item: "emails beyond the 100,000 of the Scale plan", amount: 0.2, currency: "EUR", per: "1,000 emails", vatExcluded: true, source: "https://www.scaleway.com/en/docs/transactional-email/concepts/" },
    ],
    options: [],
  },
  /** The code a project receives: no package, the mail layer sends with fetch. */
  templates: {
    packages: [],
    files: [
      { role: "mail", file: "mail.ts", path: "src/server/mail.ts" },
      { role: "contact-router", file: "contact-router.ts", path: "src/server/api/routers/contact.ts" },
      { role: "auth-reset-router", file: "auth-router-with-reset.ts", path: "src/server/api/routers/auth.ts" },
    ],
  },
  // Scaleway validates a sender by its domain; a key cannot be renewed in place.
  unsupported: { senders: `${SETUP}#sender`, addSender: `${SETUP}#sender`, renewProjectSecret: `${SETUP}#project-key` },
  notApplicable: ["inventory", "snapshot", "remove"],
};

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
let ctx = { credential: () => null, fetchImpl: fetch, base: ROOT, loopback: false, envKey: null, projectDir: process.cwd(), account: null, who: null, pause: sleep };

/** `pause`: what waits between two reads of a domain just created (a recette hands one that does
 *  not sleep). */
export function configure({ credential, fetchImpl, env = process.env, projectDir = process.cwd(), pause } = {}) {
  const override = env.HYPERVIBE_SCALEWAY_TEM_API;
  const loopback = Boolean(override && LOOPBACK.test(override));
  ctx = {
    credential: credential ?? (() => null),
    fetchImpl: fetchImpl ?? fetch,
    base: loopback ? override : ROOT,
    loopback,
    envKey: loopback && env.SCW_ACCESS_KEY && env.SCW_SECRET_KEY ? { accessKeyId: env.SCW_ACCESS_KEY, secretKey: env.SCW_SECRET_KEY } : null,
    projectDir,
    account: null,
    who: null,
    pause: typeof pause === "function" ? pause : loopback ? async () => {} : sleep,
  };
}

/** The pair the vault keeps, read when a verb first needs it. */
function key() {
  const k = ctx.loopback && ctx.envKey ? ctx.envKey : ctx.credential();
  if (!k || typeof k !== "object" || !k.accessKeyId || !k.secretKey) {
    throw new ProviderError(EXIT.NOT_CONFIGURED, `${meta.secret.label} is not readable here.`, { procedure: `${SETUP}#keys` });
  }
  return k;
}

function account() {
  const k = key();
  ctx.account ??= scalewayAccount({ accessKeyId: k.accessKeyId, secretAccessKey: k.secretKey, fetchImpl: ctx.fetchImpl, apiBase: ctx.base, retryDelays: ctx.loopback ? [0] : [0, 2000, 5000] });
  return ctx.account;
}

/** Who bears the account's key, and its organisation (asked once). */
async function who() {
  ctx.who ??= await account().identity();
  return ctx.who;
}

/** One call to the transactional email API: {status, json}. A network failure throws: never
 *  "nothing there". */
async function call(method, path, payload) {
  const k = key();
  let res;
  try {
    res = await ctx.fetchImpl(`${ctx.base}${TEM}${path}`, {
      method,
      headers: { "X-Auth-Token": k.secretKey, Accept: "application/json", ...(payload === undefined ? {} : { "Content-Type": "application/json" }) },
      body: payload === undefined ? undefined : JSON.stringify(payload),
      signal: AbortSignal.timeout(30000),
    });
  } catch (e) {
    throw new ProviderError(EXIT.ERROR, `Scaleway did not answer (${e?.name === "TimeoutError" ? "timeout" : e?.message ?? e}). Nothing can be concluded.`);
  }
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

/** Scaleway's own words for a refusal (they never carry the key). */
function refusal(step, r) {
  const said = String(r.json?.message ?? `HTTP ${r.status}`).replace(/\.$/, "");
  const type = r.json?.type ?? null;
  if (r.status === 401) {
    return new ProviderError(EXIT.ERROR, `Scaleway refused the account's key (${step}): ${said}. It is wrong, expired or revoked: make it again.`, { step, apiCode: type, procedure: `${SETUP}#keys` });
  }
  // A Project without a plan: a 403 too, and not a matter of rights (02/12/2026). Read before the
  // rights, so that the key is never said to lack one it holds.
  if (r.status === 403 && NO_OFFER.test(said)) {
    return new ProviderError(EXIT.ERROR, `Scaleway refused (${step}): ${said}. The Scaleway Project has no Transactional Email plan: a plan is what is missing, the account's key has its rights. The procedure says how to choose one for the Project.`, { step, apiCode: type, procedure: `${SETUP}#offer`, reason: "offer" });
  }
  if (r.status === 403) {
    return new ProviderError(EXIT.ERROR, `Scaleway refused (${step}): ${said}. The account's key lacks a right for Transactional Email: the procedure adds it to the key.`, { step, apiCode: type, procedure: `${SETUP}#rights`, reason: "rights" });
  }
  if (r.status === 429) return new ProviderError(EXIT.ERROR, `Scaleway limits the calls (${step}): ${said}. Wait a moment, then retry.`, { step, apiCode: type });
  return new ProviderError(EXIT.ERROR, `Scaleway refused (${step}): ${said}.`, { step, apiCode: type });
}

const lower = (s) => String(s ?? "").trim().toLowerCase().replace(/\.$/, "");

/** Every domain of the account, every page. */
async function listDomains(query = "") {
  const out = [];
  for (let page = 1; page < 200; page += 1) {
    const r = await call("GET", `/domains?page=${page}&page_size=${PAGE}${query}`);
    if (r.status !== 200 || !Array.isArray(r.json?.domains)) throw refusal("domains", r);
    out.push(...r.json.domains);
    if (!r.json.domains.length || out.length >= Number(r.json.total_count ?? out.length)) return out;
  }
  throw new ProviderError(EXIT.ERROR, "Scaleway kept announcing more domains: the list was not read to its end.");
}

/** The domain as the account lists it, a revoked one aside (it no longer sends), or null after a
 *  read that worked (rule 4). */
async function find(name) {
  const wanted = lower(name);
  return (await listDomains(`&name=${encodeURIComponent(wanted)}`)).find((d) => lower(d.name) === wanted && d.status !== "revoked") ?? null;
}

/** Scaleway's status, in the contract's words. */
export function statusOf(s) {
  const v = String(s ?? "unknown");
  if (v === "checked") return "verified";
  if (["pending", "unchecked", "autoconfiguring"].includes(v)) return "pending";
  if (v === "invalid") return "failed";
  return v;
}

const PURPOSE = { spf: "spf", dkim: "dkim", dmarc: "dmarc", mx: "mx" };
const TYPE = { spf: "TXT", dkim: "TXT", dmarc: "TXT", mx: "MX" };

/** The records a domain asks for, in the zone's terms: each full name, completed against the domain
 *  Scaleway names against (read in its DKIM key's name), its content without quotes, the MX split
 *  into its priority and its exchange. The MX is the blackhole Scaleway gives a domain that receives
 *  no mail of its own: written only where its name holds no MX (`onlyIfNone`), never beside the
 *  mailboxes of a domain that receives mail. */
export function recordsOf(records, domain) {
  const entries = Object.entries(records ?? {}).filter(([k, v]) => PURPOSE[k] && v && typeof v === "object" && String(v.value ?? "").trim());
  const base = nameBase(entries.map(([, v]) => v.name), domain);
  return entries.map(([k, v]) => {
    const type = TYPE[k];
    const name = fqdn(fullName(v.name, domain, base));
    if (type === "MX") {
      const m = /^\s*(\d+)\s+(\S+)\s*$/.exec(String(v.value));
      return { type, name, content: lower(m ? m[2] : v.value), priority: m ? Number(m[1]) : 10, purpose: PURPOSE[k], onlyIfNone: true };
    }
    return { type, name, content: txtText(String(v.value)), purpose: PURPOSE[k] };
  });
}

export async function domains() {
  return (await listDomains()).filter((d) => d.status !== "revoked").map((d) => ({ name: lower(d.name), status: statusOf(d.status) }));
}

/** A domain read on its own, in the contract's words (`found`: the same domain as the list has it). */
function detailOf(json, found) {
  const n = lower(json.name ?? found.name);
  return { name: n, status: statusOf(json.status), project: json.project_id ?? found.project_id ?? null, records: recordsOf(json.records, n) };
}

/** A domain and its records, read on its own (S24); null after a read that worked (rule 4). */
export async function domain(name) {
  const found = await find(name);
  if (!found) return null;
  const r = await call("GET", `/domains/${encodeURIComponent(found.id)}`);
  if (r.status !== 200 || !r.json) throw refusal("domain", r);
  return detailOf(r.json, found);
}

/** A domain just created, read back before it is said made: listed, then read on its own. Scaleway
 *  takes a few seconds to serve the first domain of a new Project (its own read answered 404
 *  meanwhile, 02/12/2026, and the list may not hold it yet): read again after each pause of
 *  READ_BACK, then null (still not there, which the caller says). Any other answer is a refusal.
 *  `listed`: the domain as a list just gave it, which spares the first read of the list. */
async function readBack(wanted, listed = null) {
  for (let i = 0; ; i += 1) {
    const found = i === 0 && listed ? listed : await find(wanted);
    if (found) {
      const r = await call("GET", `/domains/${encodeURIComponent(found.id)}`);
      if (r.status === 200 && r.json) return detailOf(r.json, found);
      if (r.status !== 404) throw refusal("domain", r);
    }
    if (i >= READ_BACK.length) return null;
    await ctx.pause(READ_BACK[i]);
  }
}

/** What a subscription says, in this module's words: its plan, whether this call chose it, and the
 *  emails it includes each month where Scaleway tells them. */
const offerOf = (sub, chosen) => ({
  name: sub?.offer_name ? String(sub.offer_name) : chosen ? OFFER : null,
  chosen,
  includedMonthlyEmails: typeof sub?.included_monthly_emails === "number" ? sub.included_monthly_emails : null,
});

/** The plan of a Project, before its first sending domain: read, and left as it is when the Project
 *  has one, whichever it is; chosen once (OFFER, pay as you go, no commitment) when it has none,
 *  which Scaleway's console asks of a person at that moment and its API refuses a domain without
 *  (403, "No active offer subscription"). A choice Scaleway refuses is said for what it is: a plan
 *  is missing, with the gesture of the console (SETUP.md#offer); never a right the key would lack. */
async function ensureOffer(projectId) {
  const s = await call("GET", `/offer-subscriptions?project_id=${encodeURIComponent(projectId)}`);
  if (s.status !== 200 || !Array.isArray(s.json?.offer_subscriptions)) throw refusal("offer", s);
  const held = s.json.offer_subscriptions[0] ?? null;
  if (held) return offerOf(held, false);
  const r = await call("PATCH", "/offer-subscriptions", { project_id: projectId, name: OFFER });
  if (r.status === 401 || r.status === 429) throw refusal("offer", r);
  if (r.status !== 200 || !r.json) {
    const said = String(r.json?.message ?? `HTTP ${r.status}`).replace(/\.$/, "");
    throw new ProviderError(
      EXIT.ERROR,
      `The project's Scaleway Project has no Transactional Email plan yet, and Scaleway did not let the harness choose the ${OFFER} one for it (${said}). A plan is what is missing: choose it once in Scaleway's console, for that Project (Transactional Email, Select a plan, Essential), then run this again. Nothing was created.`,
      { step: "offer", apiCode: r.json?.type ?? null, procedure: `${SETUP}#offer`, reason: "offer" },
    );
  }
  return offerOf(r.json, true);
}

/** The project this harness works for, from its own files: its manifest's name, else its package's.
 *  The name Scaleway's Project is given after (scopeOf). */
export function projectNameOf(projectDir = ctx.projectDir) {
  const tidy = (s) => String(s ?? "").toLowerCase().replace(/^@[^/]+\//, "").replace(/[^a-z0-9-]+/g, "-").replace(/-{2,}/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  const file = manifestExistant(projectDir);
  if (file && file !== "none") {
    try {
      const m = JSON.parse(readFileSync(file, "utf8"));
      if (tidy(m?.project)) return tidy(m.project);
    } catch {
      // An unreadable manifest names nothing: the package may.
    }
  }
  for (const rel of ["package.json", join("apps", "web", "package.json")]) {
    const f = join(projectDir ?? "", rel);
    if (!existsSync(f)) continue;
    try {
      const name = tidy(JSON.parse(readFileSync(f, "utf8"))?.name);
      if (name && name !== "web") return name;
    } catch {
      // Read the next one.
    }
  }
  return null;
}

/** The project's Scaleway Project, found by its name, made when `make` (twice is once). */
async function projectScope(project, { make = true } = {}) {
  const name = String(project ?? "").trim();
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) throw new ProviderError(EXIT.ERROR, `Not a project's name this harness can give a Scaleway Project: "${project}".`);
  const { organizationId } = await who();
  let scope = await account().findProject(organizationId, scopeOf(name));
  if (!scope && make) scope = await account().createProject(organizationId, scopeOf(name), `Hypervibe: the project ${name}`);
  return scope;
}

/** Found first (rule 3): a domain the account knows is never created twice. Created in the
 *  project's own Scaleway Project, so that its key, limited to that Project, sends from it alone;
 *  that Project given the pay-as-you-go plan first when it has none (ensureOffer), which the answer
 *  says in `offer` ({name, chosen, includedMonthlyEmails}) for the skill to tell the person. An
 *  error met after the plan was chosen carries `offer` too: the choice stays made. */
export async function addDomain(name) {
  const wanted = lower(name);
  // A domain the account lists already (a run again after a late answer, for one): read with the
  // patience a new one is read with, its own read may still answer 404.
  const listed = await find(wanted);
  if (listed) {
    const known = await readBack(wanted, listed);
    if (!known) throw new ProviderError(EXIT.ERROR, `Scaleway lists ${wanted}, but does not serve it yet when read on its own, ${READ_BACK.length + 1} times over. It may only be late: run this again in a moment. Nothing was created.`, { step: "read back" });
    return { domain: { name: known.name, status: known.status }, records: known.records, created: false };
  }
  const project = projectNameOf();
  if (!project) throw new ProviderError(EXIT.ERROR, "The project's name could not be read (its manifest, its package.json): the domain's Scaleway Project cannot be told. Nothing was created.");
  const scope = await projectScope(project);
  const offer = await ensureOffer(scope.id);
  // What went wrong after the plan was chosen says the choice too, in its own sentence.
  const after = (e) => (offer.chosen ? Object.assign(e, { message: `${e.message} The ${offer.name} plan chosen for the Project just before stays in place.`, offer }) : e);
  const r = await call("POST", "/domains", { domain_name: wanted, project_id: scope.id, autoconfig: false });
  if (r.status !== 200 && r.status !== 201) {
    if (/already/i.test(String(r.json?.message ?? ""))) {
      throw after(new ProviderError(EXIT.ERROR, `Scaleway says ${wanted} is registered already, yet this account does not list it: another Scaleway account holds it. Revoke it there, or send from that account.`, { step: "create", apiCode: r.json?.type ?? null }));
    }
    throw after(refusal("create", r));
  }
  const made = await readBack(wanted);
  if (!made) {
    throw after(
      new ProviderError(
        EXIT.ERROR,
        `Scaleway accepted ${wanted}, but does not list it when read back, ${READ_BACK.length + 1} times over. It may only be late: run this again in a moment (a domain the account lists is found, never created twice). Nothing more was done.`,
        { step: "read back" },
      ),
    );
  }
  return { domain: { name: made.name, status: made.status }, records: made.records, created: true, project: scope.name ?? scopeOf(project), offer };
}

/** Asks Scaleway to check the records again, then reads the domain and the state of each record.
 *  Scaleway checks later: a domain still pending is said so, with what it has not seen yet. A
 *  refusal of the check is the "not seen yet" verifyWaiting tries again (step "verify"). */
export async function verifyDomain(name) {
  const found = await find(name);
  if (!found) throw new ProviderError(EXIT.NOT_FOUND, `The Scaleway account has no domain ${name}: add it first.`);
  const r = await call("POST", `/domains/${encodeURIComponent(found.id)}/check`, {});
  if (r.status !== 200 && r.status !== 202) {
    if (r.status === 401 || r.status === 403 || r.status === 429) throw refusal("check", r);
    throw new ProviderError(EXIT.ERROR, `Scaleway could not check ${lower(name)} yet: ${String(r.json?.message ?? `HTTP ${r.status}`).replace(/\.$/, "")}. A zone can take a few minutes to publish: retry later.`, { step: "verify", apiCode: r.json?.type ?? null });
  }
  const now = await domain(name);
  const v = await call("GET", `/domains/${encodeURIComponent(found.id)}/verification`);
  const checks = v.status === 200 && v.json ? Object.fromEntries(["spf_record", "dkim_record", "dmarc_record", "mx_record"].filter((k) => v.json[k]).map((k) => [k.replace("_record", ""), { status: v.json[k].status ?? null, ...(v.json[k].error ? { error: String(v.json[k].error).slice(0, 200) } : {}) }])) : null;
  return { status: now?.status ?? "unknown", records: now?.records ?? [], ...(checks ? { checks } : {}) };
}

// ── A sending domain that serves one project only (18/12/2026) ──────────────
/** Whose a sending domain is: `own` when it lives in the project's own Scaleway Project
 *  (`hypervibe-<project>`, where addDomain creates it), the one Project a project's key sends from;
 *  then it serves that project alone. A domain in any other Project (made by hand, or by another
 *  project first) is never the project's own. null after a read that worked and found no domain.
 *  `project`: the project's name, else the one its files give (projectNameOf).
 *  @returns {Promise<{own: boolean, scope: string|null}|null>} */
export async function domainOwner(name, { project = null } = {}) {
  const found = await find(name);
  if (!found) return null;
  const who = String(project ?? projectNameOf() ?? "").trim();
  const scope = who ? await projectScope(who, { make: false }) : null;
  return { own: Boolean(scope?.id) && found.project_id === scope.id, scope: scope?.name ?? (who ? scopeOf(who) : null) };
}

/** A sending domain revoked (Scaleway never deletes one: POST /domains/{id}/revoke), read back gone
 *  from the domains that send. Only a domain of the project's own Project (domainOwner): one that
 *  lives anywhere else may serve more than this project, and is refused, nothing revoked. Once
 *  revoked, its mail no longer leaves, and the Project no longer holds it, which lets it go when it
 *  holds nothing else. Already gone (or revoked): said, no error.
 *  @returns {Promise<{revoked: true, wasGone?: true, scope?: string}>} */
export async function revokeDomain(name, { project = null } = {}) {
  const wanted = lower(name);
  const found = await find(wanted);
  if (!found) return { revoked: true, wasGone: true };
  const owner = await domainOwner(wanted, { project });
  if (!owner?.own) {
    throw new ProviderError(EXIT.ERROR, `The sending domain ${wanted} does not live in the project's own Scaleway Project (${owner?.scope ?? "unknown"}): it may serve more than this project. Nothing was revoked.`, { step: "revoke" });
  }
  const r = await call("POST", `/domains/${encodeURIComponent(found.id)}/revoke`, {});
  if (r.status !== 200 && r.status !== 202 && r.status !== 204) throw refusal("revoke", r);
  if (await find(wanted)) throw new ProviderError(EXIT.ERROR, `Scaleway still lists ${wanted} as a sending domain after revoking it: it is not revoked.`, { step: "revoke" });
  return { revoked: true, scope: owner.scope };
}

// ── A project's key (decision D1) ───────────────────────────────────────────
/** The project's sending key: an application of its own, a policy that gives it the sending set
 *  on the project's Scaleway Project only, a key of that application. Its secret and the Project's
 *  id go to the caller's process only (rule 5): never printed. Made, then read back in the
 *  application's keys before it is said made; a key made and not read back carries its id
 *  (keyId), for the facade to revoke it. */
export async function projectKey(project, { domain: sendingDomain = null } = {}) {
  const name = String(project ?? "").trim();
  if (!name) throw new ProviderError(EXIT.ERROR, "A project's key needs the project's name.");
  const { organizationId } = await who();
  let scopeId;
  if (sendingDomain) {
    const found = await find(sendingDomain);
    if (!found) throw new ProviderError(EXIT.NOT_FOUND, `The Scaleway account has no domain ${sendingDomain}: a key limited to it cannot be made yet. Add the domain first.`);
    scopeId = found.project_id;
  } else {
    scopeId = (await projectScope(name)).id;
  }
  if (!scopeId) throw new ProviderError(EXIT.ERROR, "The project's Scaleway Project could not be told: no key was made.");
  const acct = account();
  let app = await acct.findApplication(organizationId, appOf(name));
  app ??= await acct.createApplication(organizationId, appOf(name), `Hypervibe: the sending key of the project ${name} (made by /add-email)`);
  const rules = [{ permission_set_names: [SENDING_SET], project_ids: [scopeId] }];
  const policy = await acct.findPolicy(organizationId, appOf(name));
  if (policy) {
    if (policy.application_id !== app.id) await acct.attachPolicy(policy.id, app.id);
    await acct.setRules(policy.id, rules);
  } else {
    await acct.createPolicy({ organizationId, name: appOf(name), description: `Hypervibe: ${name} sends email, from its own Project only`, applicationId: app.id, rules });
  }
  const made = await acct.createKey({ applicationId: app.id, description: `Hypervibe: sending key of ${name}`, expiresAt: await acct.keyExpiry(organizationId), defaultProjectId: scopeId });
  let listed;
  try {
    listed = (await acct.keysOf(organizationId, app.id)).find((k) => k.accessKey === made.accessKey);
  } catch (e) {
    throw new ProviderError(typeof e?.code === "number" ? e.code : EXIT.ERROR, `Scaleway made the key ${made.accessKey}, but it could not be read back (${e?.message ?? e}): it was not filed.`, { keyId: made.accessKey });
  }
  if (!listed) throw new ProviderError(EXIT.ERROR, "Scaleway answered with a key, but does not list it when read back: it was not filed.", { keyId: made.accessKey });
  return {
    key: { id: made.accessKey, name: appOf(name), restricted: { sending: true, domain: sendingDomain ? lower(sendingDomain) : null, project: scopeId }, createdAt: listed.createdAt ?? null, expiresAt: made.expiresAt ?? null },
    value: { [SECRET_VAR]: made.secretKey, [PROJECT_VAR]: scopeId },
    created: true,
  };
}

/** The projects' sending keys of the account: those of the applications this module makes, by
 *  access key, never a secret (Scaleway shows a secret once, at creation). */
export async function projectKeys() {
  const { organizationId } = await who();
  const apps = (await account().listApplications(organizationId)).filter((a) => APP_NAME.test(String(a?.name ?? "")));
  const out = [];
  for (const a of apps) {
    for (const k of await account().keysOf(organizationId, a.id)) out.push({ id: k.accessKey, name: a.name, restricted: { sending: true, domain: null }, createdAt: k.createdAt, expiresAt: k.expiresAt });
  }
  return out;
}

/** A key revoked, read back gone; its application and its policy taken away with it once the
 *  application holds no other key (a rotation's older key is revoked while the new one serves).
 *  Only a key of an application this module makes is revoked here. */
export async function revokeProjectKey(id) {
  const { organizationId } = await who();
  const acct = account();
  const keys = await acct.listKeys(organizationId);
  const k = keys.find((x) => x.access_key === String(id));
  if (!k) return { revoked: true, wasGone: true };
  const app = k.application_id ? (await acct.listApplications(organizationId)).find((a) => a.id === k.application_id) : null;
  if (!app || !APP_NAME.test(String(app.name ?? ""))) throw new ProviderError(EXIT.ERROR, `The key ${id} is not a project's sending key made by this harness (its bearer is ${app?.name ?? "a person or another application"}): nothing was revoked.`);
  await acct.deleteKey(String(id));
  const left = await acct.keysOf(organizationId, app.id);
  if (left.some((x) => x.accessKey === String(id))) throw new ProviderError(EXIT.ERROR, `Scaleway still lists the key ${id} after revoking it: it is not revoked.`, { keyId: String(id) });
  let tidied = null;
  if (!left.length) {
    const policy = await acct.findPolicy(organizationId, app.name);
    if (policy) await acct.deletePolicy(policy.id);
    await acct.deleteApplication(app.id);
    tidied = app.name;
  }
  return { revoked: true, ...(tidied ? { application: `${tidied} removed with its last key` } : {}) };
}

// ── A clock's alert key, bounded to sending (decision of the author, 01/12/2026) ───────────
/** The application a clock's bounded alert key belongs to: never a project's (APP_NAME). */
export const ALERT_APP = "hypervibe-clock-alerts";
const PROJECT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A key that may only SEND, from ONE Project (the sending domain's: `projectId`, the case the
 * clock's channel keeps in its `fields`), for a clock's alerts, in place of the account's secret
 * key the alert description names (meta.alertDelivery.key). An application of its own
 * (ALERT_APP), a policy that gives it the sending set on that Project only (a later call for
 * another Project rewrites it), a key of that application, as long as the organisation lets a key
 * live. Its secret goes to the caller's process only, never printed: `takeBack()` revokes it when
 * the clock could not hold it, `retireOthers()` revokes the application's older keys once it does.
 * Called by the clock (scripts/clock/alert-key.mjs, boundedAlertKeyOf) behind a flag that is OFF:
 * not tried on a real account yet.
 * @param {{projectId: string}} o
 * @returns {Promise<{key: {id: string, name: string, restricted: {sending: true, project: string}, expiresAt: string|null}, value: string, takeBack: () => Promise<void>, retireOthers: () => Promise<string[]>}>}
 */
export async function alertKey({ projectId } = {}) {
  if (!PROJECT_ID.test(String(projectId ?? ""))) throw new ProviderError(EXIT.ERROR, "A clock's alert key is bounded to the Project of its sending domain: that Project's identifier is needed (the alert channel's `projectId`). No key was made.");
  const { organizationId } = await who();
  const acct = account();
  let app = await acct.findApplication(organizationId, ALERT_APP);
  app ??= await acct.createApplication(organizationId, ALERT_APP, "Hypervibe: the alerts of the clock, sent from one Project only");
  const rules = [{ permission_set_names: [SENDING_SET], project_ids: [String(projectId)] }];
  const policy = await acct.findPolicy(organizationId, ALERT_APP);
  if (policy) {
    if (policy.application_id !== app.id) await acct.attachPolicy(policy.id, app.id);
    await acct.setRules(policy.id, rules);
  } else {
    await acct.createPolicy({ organizationId, name: ALERT_APP, description: "Hypervibe: the clock sends its alerts, from one Project only", applicationId: app.id, rules });
  }
  const made = await acct.createKey({ applicationId: app.id, description: "Hypervibe: the clock's alerts, sending only", expiresAt: await acct.keyExpiry(organizationId), defaultProjectId: String(projectId) });
  return {
    key: { id: made.accessKey, name: ALERT_APP, restricted: { sending: true, project: String(projectId) }, expiresAt: made.expiresAt ?? null },
    value: made.secretKey,
    takeBack: async () => {
      await acct.deleteKey(made.accessKey).catch(() => {});
    },
    retireOthers: async () => {
      const others = (await acct.keysOf(organizationId, app.id)).filter((k) => k.accessKey !== made.accessKey);
      for (const k of others) await acct.deleteKey(k.accessKey);
      return others.map((k) => k.accessKey);
    },
  };
}

/** What the account offers for the clock's alerts (C1, 27/11/2026): an address on each checked
 *  domain, proposed, never taken (S27, A24), with the Project each one sends from (`fields`, the
 *  case its description asks for). Scaleway does not tell the owner's address: the recipient is
 *  asked. */
export async function alertChannel() {
  const all = (await listDomains()).filter((d) => d.status === "checked");
  const from = all.map((d) => `alerts@${lower(d.name)}`);
  return { from, to: [], fields: Object.fromEntries(all.map((d) => [`alerts@${lower(d.name)}`, { projectId: d.project_id }])) };
}

/** One test message (3.4.13), from the domain's own Project: {messageId}. Scaleway refuses an
 *  address of a domain it has not checked, in its words. */
export async function sendTest({ from, to, subject, text, name } = {}) {
  const at = lower(String(from ?? "").split("@")[1] ?? "");
  const found = await find(at);
  if (!found) throw new ProviderError(EXIT.NOT_FOUND, `The Scaleway account has no domain ${at}: add it first.`);
  const html = `<p>${String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</p>`;
  const r = await call("POST", "/emails", { from: { email: lower(from), ...(name ? { name: String(name) } : {}) }, to: [{ email: String(to) }], subject: String(subject), text: String(text), html, project_id: found.project_id });
  if (r.status !== 200 && r.status !== 201) throw refusal("test message", r);
  return { messageId: r.json?.emails?.[0]?.message_id ?? r.json?.emails?.[0]?.id ?? null };
}

/** The code a project receives, read from this module's folder. */
export async function templates() {
  return meta.templates.files.map((f) => ({ role: f.role, path: f.path, content: readFileSync(join(HERE, "templates", f.file), "utf8"), packages: meta.templates.packages }));
}

export async function requirements() {
  return { clis: [], secrets: [{ ...meta.secret, rights: ACCOUNT_NEEDS.map((n) => n.set), procedure: `${SETUP}#rights` }] };
}

/** The key answers, and has what this module needs: its rights read, never supposed. A key made
 *  before the line of this service joined the stack's key lacks it: said in `missing`. */
export async function status() {
  try {
    const w = await who();
    const rights = await keyReadiness(account(), ACCOUNT_NEEDS, `${SETUP}#rights`);
    let list = null;
    try {
      list = await domains();
    } catch (e) {
      if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED) throw e;
      list = null;
    }
    // A key made before this service's line (27/11/2026): the stack's key is given its missing
    // lines by the person's sign-in, never by the key itself (the host's `refresh`, the same
    // script that made it). Proposed, with what it does; nothing runs from here.
    let refresh = null;
    if (rights.missing?.length) {
      try {
        const host = await import("../../../host/providers/scaleway/index.mjs");
        const r = host.meta?.secret?.refresh;
        if (r?.script) refresh = { script: r.script, args: r.args ?? [], says: r.says ?? null };
      } catch {
        refresh = null;
      }
    }
    return { signedIn: true, account: w.organizationId, ...(list ? { domains: list.length, verified: list.filter((d) => d.status === "verified").length } : {}), ...rights, ...(refresh ? { refresh } : {}) };
  } catch (e) {
    // A closed vault says nothing of the key (rule 4, A13): it rises, never "not signed in".
    if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED) throw e;
    return { signedIn: false, reason: e.message, procedure: e?.procedure ?? `${SETUP}#keys` };
  }
}

/** What each Project that sends subscribed, and what it sent this month, read at Scaleway (S39,
 *  C30); the allowance of a plan where Scaleway gives it. */
export async function quotas() {
  const projects = [...new Set((await listDomains()).filter((d) => d.status !== "revoked").map((d) => d.project_id).filter(Boolean))];
  const plan = [];
  for (const p of projects) {
    const s = await call("GET", `/offer-subscriptions?project_id=${encodeURIComponent(p)}`);
    const c = await call("GET", `/project-consumption?project_id=${encodeURIComponent(p)}`);
    if (s.status !== 200) throw refusal("quotas", s);
    if (c.status !== 200) throw refusal("quotas", c);
    const sub = (s.json?.offer_subscriptions ?? [])[0] ?? null;
    plan.push({ project: p, offer: sub?.offer_name ?? null, includedMonthlyEmails: typeof sub?.included_monthly_emails === "number" ? sub.included_monthly_emails : null, sentThisMonth: typeof c.json?.monthly_emails_count === "number" ? c.json.monthly_emails_count : null, domains: typeof c.json?.domains_count === "number" ? c.json.domains_count : null });
  }
  return {
    plan,
    planSaid: projects.length ? "as Scaleway tells it, Project by Project (a plan is a Project's)" : "no sending domain yet: nothing is subscribed",
    allowance: { emailsPerMonthFree: 300, note: "the emails a Project's Essential subscription includes each month, as Scaleway's API tells it (included_monthly_emails); whether the bill counts them Project by Project or once for the organisation is not established here" },
    checked: meta.costs.checked,
    source: meta.costs.source,
  };
}

/** The entries this sender adds to the rule block of a project that sends mail through it (the
 *  email contract's `rules`): in French, each with its id. */
export async function rules() {
  return {
    rules: [
      {
        id: "email-scaleway-tem-project-key",
        scope: "project",
        text: "Email (Scaleway Transactional Email) : la clé du projet (`SCALEWAY_TEM_SECRET_KEY`, avec `SCALEWAY_TEM_PROJECT_ID`) ne sait qu'envoyer, et seulement depuis les domaines du Project Scaleway du projet ; elle expire là où l'organisation plafonne la durée de ses clés (un an par défaut) : `/rotate-secret` en donne une nouvelle avant l'échéance. Les domaines et les clés se gèrent avec la clé du compte, jamais depuis le projet.",
      },
      {
        id: "email-scaleway-tem-verified-domain",
        scope: "project",
        text: "Email (Scaleway Transactional Email) : un message ne part que d'une adresse d'un domaine vérifié chez Scaleway (SPF et DKIM en place) ; il n'y a pas d'adresse d'essai. Scaleway refuse un objet, un texte ou un HTML de moins de 10 caractères, plus de 10 destinataires et plus de 2 Mo par message.",
      },
    ],
  };
}

/** The privacy registry's entry, worded by the module: the provider carries the mails and their
 *  recipients, in the EU (fr-par). Written into a project's registry by `email.mjs subprocessor
 *  --provider scaleway-tem --apply`, through the registry's own script, which checks it. */
export async function subprocessor() {
  return {
    key: "scaleway-tem",
    entry: {
      key: "scaleway-tem",
      name: "Scaleway SAS (Transactional Email)",
      address: "8 rue de la Ville l'Évêque, 75008 Paris, France",
      country: "FR",
      purpose: "Envoi d'emails transactionnels (région Paris - fr-par)",
      dataTypes: ["Email destinataire", "Nom (si fourni)", "Contenu des emails envoyés"],
      retention: "Selon la politique de Scaleway pour l'historique des envois (consultable dans la console)",
      legalBasis: "Exécution du contrat / intérêt légitime",
      isEUResident: true,
      transferMechanism: "Aucun transfert hors de l'UE : entité française, données hébergées et traitées dans l'UE",
      privacyUrl: "https://www.scaleway.com/en/privacy-policy/",
      dpaUrl: "https://www.scaleway.com/en/contracts/",
      i18n: {
        en: {
          purpose: "Transactional email delivery (Paris region - fr-par)",
          dataTypes: ["Recipient email", "Name (if provided)", "Content of sent emails"],
          retention: "Per Scaleway's policy for the sending history (shown in its console)",
          legalBasis: "Contract performance / legitimate interest",
          transferMechanism: "No transfer outside the EU: French entity, data hosted and processed in the EU",
        },
      },
    },
  };
}
