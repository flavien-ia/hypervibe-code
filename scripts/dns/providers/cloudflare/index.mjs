// index.mjs - The dns module for Cloudflare (scripts/dns/contract.mjs): the zones of an account,
// their records, and Email Routing, which routes a domain's addresses to existing mailboxes.
//
// Through the Cloudflare REST API, with the account's token the facade hands over (the vault's for
// the person or the administrator): this module never looks for a secret itself, and has no
// command line. Every answer's body is read, never the status alone: Cloudflare can answer HTTP 200
// with `success: false`.
//
// What the module knows of Cloudflare, read in its documentation and tried on a real account
// (read only) on 14/10/2026:
//   - a zone the API creates starts EMPTY: the scan of what a domain already carries only runs in
//     the dashboard (carrying it is the facade's `carry`, the corrective 3.4.11);
//   - Email Routing takes the zone's MX for itself, and enabling it needs the right "Zone Settings:
//     Edit" (POST /zones/{id}/email/routing/dns; the older /enable is deprecated). A token without
//     that right is refused: said, with the dashboard's one-click procedure. Even READING the
//     routing's settings needs "Zone Settings" (a token without it is refused, code 10000): the
//     zone's mail servers then say whether the routing takes the mail, said as read there;
//   - the lists do not all page alike: routing rules and destination addresses serve 50 at most,
//     cut a larger page size down in silence, and give no number of pages (only a total);
//     accounts and zones are documented at 50; DNS records take far more.
//
// Recettes only: HYPERVIBE_CLOUDFLARE_API, a fake API on the loopback (anything else is ignored);
// with it, and only then, the token may come from CLOUDFLARE_API_TOKEN (it can reach nothing else).

import { EXIT, ProviderError } from "../../../stack/contract.mjs";
import { asRecord, fqdn, planRecords, policyLabel, recordKey, txtText } from "../../contract.mjs";

const API = "https://api.cloudflare.com/client/v4";
const SETUP = "scripts/dns/providers/cloudflare/SETUP.md";
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;
/** The page size asked of each list: never more than the documentation allows (above). */
const PAGE = { accounts: 50, zones: 50, records: 100, rules: 50, addresses: 50 };

export const meta = {
  capability: "dns",
  provider: "cloudflare",
  displayName: "Cloudflare",
  /** Paths Cloudflare answers on every proxied site, never pages of the site: its email protection
   *  writes each mailto: link as /cdn-cgi/l/email-protection#..., which answers 404 outside a browser
   *  running its script. A site check skips them (scripts/seo/live-check.mjs, 16/11/2026). */
  ownPaths: ["/cdn-cgi/"],
  /** The account's token, and where each harness finds it (scripts/dns/credentials.mjs). */
  secret: { item: "CLOUDFLARE", field: "api_token", env: ["CLOUDFLARE_API_TOKEN", "CF_API_TOKEN"], label: "the Cloudflare API token" },
  /** What the token must be allowed for this capability, in the dashboard's words (one description,
   *  read by /start-hypervibe-code and by status: S38). */
  keyRights: [
    "User · Memberships · Read",
    "Zone · Zone · Edit",
    "Zone · DNS · Edit",
    "Zone · Zone Settings · Edit",
    "Zone · Email Routing Rules · Edit",
    "Account · Email Routing Addresses · Edit",
    // Read only: whether Cloudflare turns AI robots away from the site (aiCrawlers).
    "Zone · Bot Management · Read",
  ],
  keysPage: "https://dash.cloudflare.com/profile/api-tokens",
  /** How Cloudflare's token page fills itself from its address, every line already ticked
   *  (developers.cloudflare.com/fundamentals/api/how-to/account-owned-token-template/): a JSON list
   *  of {key, type} in `permissionGroupKeys`, all accounts and all zones. A key the page does not know
   *  is DROPPED SILENTLY: each one below was read at the source, in the permission groups the
   *  dashboard loads (GET /user/tokens/permission_groups, 11/11/2026), whose `label` is the key
   *  followed by its level ("dns_write" is dns / edit, "cache_purge" cache / purge). The page was
   *  opened down to its summary with the whole stack's lines: every line ticked, at its level. */
  keyFill: { page: "https://dash.cloudflare.com/profile/api-tokens", list: "permissionGroupKeys", params: { accountId: "*", zoneId: "all" }, name: "name", keys: {
    "User · Memberships · Read": { key: "memberships", type: "read" },
    "Zone · Zone · Edit": { key: "zone", type: "edit" },
    "Zone · DNS · Edit": { key: "dns", type: "edit" },
    "Zone · Zone Settings · Edit": { key: "zone_settings", type: "edit" },
    "Zone · Email Routing Rules · Edit": { key: "email_routing_rule", type: "edit" },
    "Account · Email Routing Addresses · Edit": { key: "email_routing_address", type: "edit" },
    "Zone · Bot Management · Read": { key: "bot_management", type: "read" },
  } },
  /** The anti-robot check of contact forms this zone host's account offers: Cloudflare Turnstile,
   *  a widget of the ACCOUNT (not of a zone), made through the API with the account's token
   *  (human-check/index.mjs, beside this file, read by the facade scripts/dns/human-check.mjs).
   *  Its line joins the account's token only when that token serves the stack beyond its zone
   *  (`alongside` in requirements(), composed by scripts/stack/account-keys.mjs): on a stack where
   *  Cloudflare only answers the domain's names, the check would add a subprocessor outside the EU
   *  that the person chose to avoid (decision of the author, 13/11/2026). The permission group, read
   *  at the source on 13/11/2026: "Turnstile Sites Write", label `challenge_widgets_write`, scope
   *  account, category App Security; the dashboard's summary shows it "Turnstile: Edit". */
  humanCheck: {
    sidecar: "human-check/index.mjs",
    rights: ["Account · Turnstile · Edit"],
    fillKeys: { "Account · Turnstile · Edit": { key: "challenge_widgets", type: "edit" } },
    for: "the anti-robot check of the contact forms (one widget per project, made at the first contact page)",
  },
  /** The nameservers Cloudflare assigns a zone: ana.ns.cloudflare.com and the like. */
  servesZones: [/\.ns\.cloudflare\.com$/i],
  /** Cloudflare flattens a CNAME at a zone's apex: it answers it as an address. */
  apexCname: "flattened",
  /** Email Routing's own mail servers: route1.mx.cloudflare.net and its siblings. */
  forwardingMx: [/^route\d+\.mx\.cloudflare\.net$/i],
  /** What the guardrail asks before at Cloudflare (rule 5b of hooks/rules.mjs): a DELETE, a PUT or a
   *  PATCH, which remove or rewrite; a GET reads and a POST creates, and both pass. Replayed by
   *  test-guard-coverage.mjs. */
  guard: [
    {
      host: "api.cloudflare.com",
      change: "a DELETE, a PUT or a PATCH: a record, a routing rule or a zone removed, a record or the catch-all rewritten (a GET reads and a POST creates: they pass)",
      asks: [
        'curl -s -X DELETE "https://api.cloudflare.com/client/v4/zones/z1/dns_records/r1"',
        'curl -s -X PUT "https://api.cloudflare.com/client/v4/zones/z1/dns_records/r1" --data @-',
        'curl -s -X PATCH "https://api.cloudflare.com/client/v4/zones/z1/dns_records/r1" --data @-',
        'curl -s -X PUT "https://api.cloudflare.com/client/v4/zones/z1/email/routing/rules/catch_all" --data @-',
        'curl -s -X DELETE "https://api.cloudflare.com/client/v4/zones/z1/email/routing/rules/rule1"',
        'curl -s -X DELETE "https://api.cloudflare.com/client/v4/zones/z1"',
      ],
      passes: [
        'curl -s "https://api.cloudflare.com/client/v4/zones?name=example.fr"',
        'curl -s "https://api.cloudflare.com/client/v4/zones/z1/dns_records?per_page=100"',
        'curl -s -X POST "https://api.cloudflare.com/client/v4/zones/z1/dns_records" --data @-',
      ],
    },
  ],
  /** What the drift watch probes (hypervibe-watch, outside the harness): the API, without a key. */
  drift: [{ id: "cloudflare", label: "Cloudflare API v4", url: "https://api.cloudflare.com/client/v4/user/tokens/verify", expect: [400, 401] }],
  costs: {
    checked: "2026-10-14",
    source: "https://developers.cloudflare.com/dns/manage-dns-records/",
    free: "the Free plan: zones, DNS and Email Routing at no cost; 200 records per zone created since 1 September 2024 (1,000 before), the records Email Routing adds included",
    billedWhen: ["a zone moved to a paid plan, by its owner (Pro and Business: 3,500 records per zone)"],
    prices: [],
    options: [],
  },
  unsupported: {},
  // Carried by the facade, from the manifest and the verbs below.
  notApplicable: ["inventory", "snapshot", "remove"],
};

// ── configuration (set by the facade, in-process only) ─────────────────────
let ctx = { credential: () => null, options: {}, fetchImpl: fetch, base: API, loopback: false, envToken: null, account: null };

/** @param {{credential: () => string, options?: {accountId?: string}, fetchImpl?: typeof fetch, env?: object}} c */
export function configure({ credential, options = {}, fetchImpl, env = process.env } = {}) {
  const override = env.HYPERVIBE_CLOUDFLARE_API;
  const loopback = Boolean(override && LOOPBACK.test(override));
  ctx = {
    credential: credential ?? (() => null),
    options: options ?? {},
    fetchImpl: fetchImpl ?? fetch,
    base: loopback ? `${override}/client/v4` : API,
    loopback,
    envToken: loopback ? env.CLOUDFLARE_API_TOKEN ?? null : null,
    account: null,
  };
}

/** The token: against a recette's loopback, from its environment and never the vault (nothing a
 *  recette does reaches the person's vault); against Cloudflare, the one the facade hands over. */
function token() {
  const value = ctx.loopback ? ctx.envToken : typeof ctx.credential === "function" ? ctx.credential() : ctx.credential;
  if (!value) throw new ProviderError(EXIT.NOT_CONFIGURED, "The Cloudflare API token is not readable here: nothing was asked.", { procedure: `${SETUP}#token` });
  return value;
}

/** One call: {ok, status, json, errors}. A network failure throws: never "nothing there". A read
 *  that gets no answer (a timeout, a dropped connection) is asked again twice: Cloudflare left two
 *  reads of /accounts unanswered for 30 s on the bench (08/11/2026), and the zone went unread. A
 *  write is never asked again: nothing says it did not take place. */
async function call(path, { method = "GET", body } = {}) {
  let res;
  const waits = method === "GET" ? (ctx.loopback ? [0, 0] : [2, 5]) : [];
  // The key is read once, outside the attempts: an unreadable key is said at once, never asked again.
  const headers = { Authorization: `Bearer ${token()}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) };
  for (let attempt = 0; ; attempt += 1) {
    try {
      res = await ctx.fetchImpl(`${ctx.base}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
      break;
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      if (attempt < waits.length) {
        await new Promise((done) => setTimeout(done, waits[attempt] * 1000));
        continue;
      }
      throw new ProviderError(EXIT.ERROR, `Cloudflare did not answer (${e.name === "TimeoutError" ? "timeout" : e.message}). Nothing can be concluded.`);
    }
  }
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { ok: res.ok && json?.success === true, status: res.status, json, errors: json?.errors ?? [] };
}

/** One call of the account's API, for the sidecar of this module (human-check/index.mjs): the
 *  same token, base, retries and reading of the answer as the verbs above. Not a verb of the
 *  contract. */
export const request = (path, opts) => call(path, opts);
export const refusedAnswer = (r) => refused(r);
export const saidOf = (r) => said(r);

const said = (r) => {
  const e = r.errors[0];
  return e ? `${e.message ?? ""}${e.code ? ` (code ${e.code})` : ""}`.trim() : `HTTP ${r.status}`;
};
const refused = (r) => r.status === 401 || r.status === 403 || r.errors.some((e) => e.code === 10000 || e.code === 9109);
const enc = encodeURIComponent;

/** Every page of a list (rule 3): a page that fails fails the read. The number of pages is the
 *  one Cloudflare gives; where it gives none (routing rules, destinations), the total divided by the
 *  size it actually served (it may cut the size asked down); failing both, a full page asks for the
 *  next one. Never one page taken for the whole list. */
async function all(path, what, size) {
  const out = [];
  for (let page = 1; page <= 200; page += 1) {
    const sep = path.includes("?") ? "&" : "?";
    const r = await call(`${path}${sep}per_page=${size}&page=${page}`);
    if (!r.ok) {
      throw new ProviderError(EXIT.ERROR, `${what} could not be read at Cloudflare: ${said(r)}. Nothing can be concluded.`, refused(r) ? { procedure: `${SETUP}#token`, refused: true } : {});
    }
    const items = r.json.result ?? [];
    out.push(...items);
    const info = r.json.result_info ?? {};
    const served = Number(info.per_page) > 0 ? Number(info.per_page) : size;
    const total = info.total_count === undefined || info.total_count === null ? null : Number(info.total_count);
    const pages = Number(info.total_pages) > 0 ? Number(info.total_pages) : total !== null && Number.isFinite(total) ? Math.max(1, Math.ceil(total / served)) : null;
    if (!items.length || (pages !== null ? page >= pages : items.length < served)) return out;
  }
  throw new ProviderError(EXIT.ERROR, `${what}: more pages than this module reads.`);
}

// ── the account (rule 2) ────────────────────────────────────────────────────
export async function account() {
  if (ctx.account) return ctx.account;
  const accounts = await all("/accounts", "The token's accounts", PAGE.accounts);
  const wanted = ctx.options.accountId ? String(ctx.options.accountId).trim() : null;
  if (wanted) {
    const a = accounts.find((x) => x.id === wanted);
    if (!a) throw new ProviderError(EXIT.ERROR, `The Cloudflare token does not reach the account recorded (${wanted}).`, { procedure: `${SETUP}#account` });
    ctx.account = { id: a.id, name: a.name ?? null };
    return ctx.account;
  }
  if (accounts.length === 1) {
    ctx.account = { id: accounts[0].id, name: accounts[0].name ?? null };
    return ctx.account;
  }
  if (!accounts.length) {
    throw new ProviderError(EXIT.NOT_CONFIGURED, "The Cloudflare token lists no account (it lacks \"User · Memberships · Read\"): the account is to be recorded (dns.mjs account --set <id>), never guessed.", { procedure: `${SETUP}#account` });
  }
  throw new ProviderError(
    EXIT.NOT_CONFIGURED,
    `The Cloudflare token sees ${accounts.length} accounts (${accounts.map((a) => `${a.name} [${a.id}]`).join(", ")}): the account is chosen (dns.mjs account --set <id>), never guessed.`,
    { procedure: `${SETUP}#account`, accounts: accounts.map((a) => ({ id: a.id, name: a.name ?? null })) },
  );
}

// ── zones ───────────────────────────────────────────────────────────────────
const view = (z) => ({ id: z.id, name: fqdn(z.name), status: z.status ?? null, nameServers: [...(z.name_servers ?? [])], account: z.account?.id ?? null });

async function zoneNamed(name, acc) {
  const r = await call(`/zones?name=${enc(name)}&account.id=${enc(acc.id)}`);
  if (!r.ok) throw new ProviderError(EXIT.ERROR, `The zone ${name} could not be read at Cloudflare: ${said(r)}. Nothing can be concluded.`, refused(r) ? { procedure: `${SETUP}#token`, refused: true } : {});
  const zones = r.json.result ?? [];
  if (zones.length > 1) throw new ProviderError(EXIT.ERROR, `Several Cloudflare zones are named ${name} on the account: say which one. Nothing was done.`);
  return zones[0] ? view(zones[0]) : null;
}

export async function zoneOf(domain) {
  const acc = await account();
  const labels = fqdn(domain).split(".");
  for (let i = 0; i < labels.length - 1; i += 1) {
    const z = await zoneNamed(labels.slice(i).join("."), acc);
    if (z) return z;
  }
  return null;
}

/** Every zone of the account (rule 3). */
export async function zones() {
  const acc = await account();
  return (await all(`/zones?account.id=${enc(acc.id)}`, "The account's zones", PAGE.zones)).map(view);
}

export async function createZone(apex) {
  const acc = await account();
  const name = fqdn(apex);
  const there = await zoneNamed(name, acc);
  if (there) return { zone: there, created: false };
  const r = await call("/zones", { method: "POST", body: { name, account: { id: acc.id }, type: "full" } });
  if (!r.ok) {
    if (r.errors.some((e) => e.code === 1061)) throw new ProviderError(EXIT.ERROR, `The zone ${name} already exists at Cloudflare, on an account this token does not see: it cannot be created twice. Nothing was done.`);
    throw new ProviderError(EXIT.ERROR, `Cloudflare refused to create the zone ${name}: ${said(r)}.`, refused(r) ? { procedure: `${SETUP}#token` } : {});
  }
  const back = await zoneNamed(name, acc);
  if (!back) throw new ProviderError(EXIT.ERROR, `Cloudflare answered, but the zone ${name} does not read back. Nothing can be concluded.`);
  return { zone: back, created: true };
}

/** Only on a named request (rule 7): `confirm` is the zone's exact name. */
export async function deleteZone(zone, { confirm } = {}) {
  if (confirm !== zone?.name) throw new ProviderError(EXIT.ERROR, `Deleting a zone is confirmed by its exact name (${zone?.name}). Nothing was deleted.`);
  const r = await call(`/zones/${enc(zone.id)}`, { method: "DELETE" });
  if (!r.ok && r.status !== 404) throw new ProviderError(EXIT.ERROR, `Cloudflare refused to delete the zone ${zone.name}: ${said(r)}.`);
  const back = await call(`/zones/${enc(zone.id)}`);
  if (back.ok) throw new ProviderError(EXIT.ERROR, `Cloudflare answered, but the zone ${zone.name} still reads back.`);
  return { deleted: r.ok };
}

// ── records ─────────────────────────────────────────────────────────────────
const asOurs = (r) => ({
  id: r.id,
  type: r.type,
  name: fqdn(r.name),
  content: r.type === "TXT" ? txtText(r.content) : r.type === "MX" || r.type === "CNAME" || r.type === "NS" ? fqdn(r.content) : String(r.content ?? ""),
  ...(r.priority !== undefined ? { priority: r.priority } : {}),
  ttl: r.ttl,
  ...(r.proxied !== undefined ? { proxied: r.proxied } : {}),
});

/** A record as Cloudflare takes it: a TXT quoted, cut in strings of 255 characters at most; an
 *  address never proxied unless asked; the automatic TTL unless one is given. */
export function asCloudflare(record) {
  const r = asRecord(record);
  const body = { type: r.type, name: r.name, ttl: Number(record.ttl) > 0 ? Number(record.ttl) : 1 };
  if (r.type === "MX") return { ...body, content: fqdn(r.content), priority: Number(record.priority ?? 10) };
  if (r.type === "TXT") {
    const text = txtText(r.content);
    const chunks = [];
    for (let i = 0; i < text.length; i += 255) chunks.push(text.slice(i, i + 255));
    return { ...body, content: chunks.map((c) => `"${c.replace(/["\\]/g, (m) => `\\${m}`)}"`).join(" ") };
  }
  if (["A", "AAAA", "CNAME"].includes(r.type)) return { ...body, content: r.type === "CNAME" ? fqdn(r.content) : r.content, proxied: record.proxied === true };
  return { ...body, content: r.content };
}

export async function records(zone, filter = {}) {
  const q = [filter.name ? `name=${enc(fqdn(filter.name))}` : null, filter.type ? `type=${enc(String(filter.type).toUpperCase())}` : null].filter(Boolean).join("&");
  const list = await all(`/zones/${enc(zone.id)}/dns_records${q ? `?${q}` : ""}`, `The records of ${zone.name}`, PAGE.records);
  return list.map(asOurs);
}

export async function putRecords(zone, wanted, { replace = false } = {}) {
  const plan = planRecords(await records(zone), wanted, { replace, apex: zone.name });
  if (plan.policies.length) {
    throw new ProviderError(EXIT.ERROR, `The zone ${zone.name} already holds ${plan.policies.map((p) => `${policyLabel(p.existing)} under ${p.existing.name} ("${txtText(p.existing.content).slice(0, 80)}")`).join(", ")}: a second one would make both invalid. Nothing was written; merge them, or keep the one that is right, then retry.`, { policies: plan.policies });
  }
  if (plan.conflicts.length) {
    throw new ProviderError(EXIT.ERROR, `Records already answer these names in ${zone.name}: ${plan.conflicts.map((r) => `${r.type} ${r.name} ${r.content}`).join("; ")}. Nothing was written (replace them only if they are the old site's).`, { conflicts: plan.conflicts });
  }
  const removed = [];
  for (const r of plan.remove) {
    const d = await call(`/zones/${enc(zone.id)}/dns_records/${enc(r.id)}`, { method: "DELETE" });
    if (!d.ok && d.status !== 404) throw new ProviderError(EXIT.ERROR, `Cloudflare refused to remove ${r.type} ${r.name}: ${said(d)}. Removed so far: ${removed.length}.`, { removed });
    removed.push(r);
  }
  // A refusal half-way says what is already done: what was removed (the name may answer nothing
  // until the write goes through) and what was written before it, for the facade to keep the
  // project's manifest true (final review, 20/10/2026).
  const posted = [];
  for (const r of plan.write) {
    const w = await call(`/zones/${enc(zone.id)}/dns_records`, { method: "POST", body: asCloudflare(r) });
    // An identical record already there (81057, 81058) is no failure: the read-back decides.
    if (!w.ok && !w.errors.some((e) => e.code === 81057 || e.code === 81058)) {
      throw new ProviderError(EXIT.ERROR, `Cloudflare refused ${r.type} ${r.name}: ${said(w)}.${removed.length ? ` Already removed: ${removed.map((x) => `${x.type} ${x.name}`).join(", ")}.` : ""}`, { removed, record: r, written: posted });
    }
    posted.push(r);
  }
  const after = new Set((await records(zone)).map(recordKey));
  const lost = [...plan.write, ...plan.unchanged].filter((r) => !after.has(recordKey(r)));
  if (lost.length) throw new ProviderError(EXIT.ERROR, `Written, but not read back in ${zone.name}: ${lost.map((r) => `${r.type} ${r.name}`).join("; ")}.`, { lost });
  return { written: plan.write, removed, unchanged: plan.unchanged };
}

export async function deleteRecord(zone, id) {
  const r = await call(`/zones/${enc(zone.id)}/dns_records/${enc(id)}`, { method: "DELETE" });
  if (!r.ok) {
    if (r.status === 404 || r.errors.some((e) => e.code === 81044)) return { deleted: false };
    throw new ProviderError(EXIT.ERROR, `Cloudflare refused to delete the record ${id}: ${said(r)}.`);
  }
  const back = await call(`/zones/${enc(zone.id)}/dns_records/${enc(id)}`);
  if (back.ok) throw new ProviderError(EXIT.ERROR, `Cloudflare answered, but the record ${id} still reads back.`);
  return { deleted: true };
}

// ── Email Routing ───────────────────────────────────────────────────────────
const isRoutingMx = (host) => meta.forwardingMx.some((re) => re.test(String(host ?? "").replace(/\.$/, "")));

export async function forwarding(zone) {
  // Only the apex's mail servers say where the domain's mail is received. An MX under a name of the
  // zone (send.<domain>, a sender's return path) receives nothing for the domain's addresses: read
  // as a mail provider, it refused Email Routing to every project that sent from its domain first
  // (beta 3.5.0, 13/11/2026).
  const apex = fqdn(zone.name);
  const mx = (await records(zone, { type: "MX" })).filter((r) => fqdn(r.name) === apex).map((r) => r.content);
  const foreignMx = mx.filter((h) => !isRoutingMx(h));
  const caught = await catchAllNow(zone);
  const s = await call(`/zones/${enc(zone.id)}/email/routing`);
  if (s.ok) return { enabled: s.json.result?.enabled === true, status: s.json.result?.status ?? null, mx, foreignMx, ...caught };
  // A key without "Zone Settings" may not read the settings: the zone's mail servers say whether
  // the routing takes the mail (its own servers, and only them), and the answer says so.
  if (refused(s)) return { enabled: mx.length > 0 && !foreignMx.length, status: null, mx, foreignMx, inferredFrom: "mx", procedure: `${SETUP}#token`, ...caught };
  throw new ProviderError(EXIT.ERROR, `The Email Routing settings of ${zone.name} could not be read: ${said(s)}. Nothing can be concluded.`);
}

export async function enableForwarding(zone) {
  const state = await forwarding(zone);
  if (state.foreignMx.length) {
    throw new ProviderError(EXIT.ERROR, `${zone.name} receives its mail elsewhere (${state.foreignMx.join(", ")}): Email Routing would take its mail servers over. Nothing was changed; the address is created at that mail provider.`, { foreignMx: state.foreignMx, reason: "elsewhere" });
  }
  if (state.enabled) return { enabled: true, already: true, status: state.status };
  const on = await call(`/zones/${enc(zone.id)}/email/routing/dns`, { method: "POST", body: {} });
  if (!on.ok) {
    throw new ProviderError(EXIT.ERROR, `Cloudflare refused to enable Email Routing on ${zone.name}: ${said(on)}.${refused(on) ? " The token lacks \"Zone · Zone Settings · Edit\": enable it once in the dashboard, or add that right to the token." : ""}`, { procedure: `${SETUP}#forwarding` });
  }
  const after = await forwarding(zone);
  if (!after.enabled) throw new ProviderError(EXIT.ERROR, `Cloudflare answered, but Email Routing does not read back as enabled on ${zone.name}.`);
  return { enabled: true, already: false, status: after.status };
}

export async function destinations() {
  const acc = await account();
  const list = await all(`/accounts/${enc(acc.id)}/email/routing/addresses`, "The account's destination addresses", PAGE.addresses);
  return list.map((d) => ({ email: String(d.email ?? "").toLowerCase(), verified: Boolean(d.verified) }));
}

export async function addDestination(email) {
  const acc = await account();
  const address = String(email ?? "").trim().toLowerCase();
  const there = (await destinations()).find((d) => d.email === address);
  if (there) return there;
  const r = await call(`/accounts/${enc(acc.id)}/email/routing/addresses`, { method: "POST", body: { email: address } });
  if (!r.ok) throw new ProviderError(EXIT.ERROR, `Cloudflare refused the destination ${address}: ${said(r)}.`);
  const back = (await destinations()).find((d) => d.email === address);
  if (!back) throw new ProviderError(EXIT.ERROR, `Cloudflare answered, but ${address} does not read back among the destinations.`);
  return back;
}

export async function forwardingRules(zone) {
  const list = await all(`/zones/${enc(zone.id)}/email/routing/rules`, `The routing rules of ${zone.name}`, PAGE.rules);
  return list
    .filter((r) => (r.matchers ?? []).some((m) => m.type === "literal" && m.field === "to"))
    .map((r) => ({
      id: r.id,
      from: String((r.matchers ?? []).find((m) => m.type === "literal" && m.field === "to")?.value ?? "").toLowerCase(),
      to: String((r.actions ?? []).find((a) => a.type === "forward")?.value?.[0] ?? "").toLowerCase(),
      enabled: r.enabled !== false,
    }));
}

export async function addForwardingRule(zone, { from, to }) {
  const source = String(from ?? "").trim().toLowerCase();
  const target = String(to ?? "").trim().toLowerCase();
  const dest = (await destinations()).find((d) => d.email === target);
  if (!dest?.verified) {
    throw new ProviderError(EXIT.ERROR, `${target} is not verified yet at Cloudflare (the link in the email it received has not been clicked): the rule would not forward. Nothing was created.`, { reason: "unverified" });
  }
  const there = (await forwardingRules(zone)).find((r) => r.from === source);
  if (there && there.to === target) return there;
  if (there) throw new ProviderError(EXIT.ERROR, `${source} already forwards to ${there.to}. Nothing was changed.`, { rule: there });
  const r = await call(`/zones/${enc(zone.id)}/email/routing/rules`, {
    method: "POST",
    body: { name: `${source} -> ${target}`, enabled: true, matchers: [{ type: "literal", field: "to", value: source }], actions: [{ type: "forward", value: [target] }] },
  });
  if (!r.ok) throw new ProviderError(EXIT.ERROR, `Cloudflare refused the rule for ${source}: ${said(r)}.`);
  const back = (await forwardingRules(zone)).find((x) => x.from === source && x.to === target);
  if (!back) throw new ProviderError(EXIT.ERROR, `Cloudflare answered, but the rule for ${source} does not read back.`);
  return back;
}

export async function removeForwardingRule(zone, id) {
  const r = await call(`/zones/${enc(zone.id)}/email/routing/rules/${enc(id)}`, { method: "DELETE" });
  if (!r.ok) {
    if (r.status === 404) return { removed: false };
    throw new ProviderError(EXIT.ERROR, `Cloudflare refused to remove the rule ${id}: ${said(r)}.`);
  }
  if ((await forwardingRules(zone)).some((x) => x.id === id)) throw new ProviderError(EXIT.ERROR, `Cloudflare answered, but the rule ${id} still reads back.`);
  return { removed: true };
}

/** Where the zone's catch-all forwards, read on its own entry: {catchAll} (null: off), or
 *  {catchAllUnread} when it could not be read, never taken for "off" (rule 4). */
async function catchAllNow(zone) {
  const r = await call(`/zones/${enc(zone.id)}/email/routing/rules/catch_all`);
  if (!r.ok) return { catchAllUnread: said(r) };
  const rule = r.json.result;
  return { catchAll: rule?.enabled === true ? String(rule.actions?.find((a) => a.type === "forward")?.value?.[0] ?? "").toLowerCase() || null : null };
}

/** The address that takes what no rule names, through Cloudflare's own entry for it (S26, A17). */
export async function catchAll(zone, target) {
  const to = target?.to ? String(target.to).trim().toLowerCase() : null;
  if (to) {
    const dest = (await destinations()).find((d) => d.email === to);
    if (!dest?.verified) throw new ProviderError(EXIT.ERROR, `${to} is not verified yet at Cloudflare: the catch-all would not forward. Nothing was changed.`, { reason: "unverified" });
  }
  const body = to
    ? { enabled: true, matchers: [{ type: "all" }], actions: [{ type: "forward", value: [to] }] }
    : { enabled: false, matchers: [{ type: "all" }], actions: [{ type: "drop" }] };
  const r = await call(`/zones/${enc(zone.id)}/email/routing/rules/catch_all`, { method: "PUT", body });
  if (!r.ok) throw new ProviderError(EXIT.ERROR, `Cloudflare refused the catch-all of ${zone.name}: ${said(r)}.`);
  const back = await call(`/zones/${enc(zone.id)}/email/routing/rules/catch_all`);
  const now = back.ok && back.json.result?.enabled === true ? String(back.json.result?.actions?.find((a) => a.type === "forward")?.value?.[0] ?? "").toLowerCase() || null : null;
  if (now !== to) throw new ProviderError(EXIT.ERROR, `Cloudflare answered, but the catch-all of ${zone.name} does not read back as asked.`);
  return { to: now };
}

// ── AI robots, read only ────────────────────────────────────────────────────
// What Cloudflare says (its documentation, its blog and its API reference, read on 14/10/2026):
// since July 2025 a new domain is asked at sign-up whether to let AI crawlers in; since 15 September
// 2026 the setting is "Configure AI bot policies", one policy per family of robots (Search, Agent,
// Training), each Allow, Block on pages with ads or Block, Training also Disallow (a robots.txt rule
// kept in step by Bot Preference Sync). A Block on Search also stops Google's, Bing's and Apple's
// search robots. The older "Block AI bots" switch is being retired. All of it acts only on the
// traffic Cloudflare carries: a name that is "DNS only" (not proxied, the usual case when another
// host serves the site) sends visitors straight to that host, and none of these settings touches
// it. Read by
// GET /zones/{id}/bot_management, with the right "Zone · Bot Management · Read".
const AI_PROCEDURE =
  "In the Cloudflare dashboard, open the domain, then Security > Settings, filter on Bot traffic, and select Configure AI bot policies: Search, Agent and Training each show their policy (Allow, Block on pages with ads, Block; Training also Disallow AI Training). AI Crawl Control lists the robots one by one. Reading it from here needs the token's right Zone · Bot Management · Read.";

/** What the zone's policies mean for a site that wants to be cited. */
export function aiFindings(p) {
  const out = [];
  const blocks = (v) => v === "block" || v === "only_on_ad_pages";
  if (blocks(p.search)) out.push({ family: "search", severity: "high", what: `AI search robots are blocked (${p.search})${p.search === "block" ? "; since 15 September 2026 a Block also stops Google's, Bing's and Apple's search robots: the site leaves those search engines too" : " on pages with ads"}.` });
  if (blocks(p.agent)) out.push({ family: "agent", severity: "medium", what: `Robots fetching for someone (agents, chats) are blocked (${p.agent}).` });
  if (blocks(p.training)) out.push({ family: "training", severity: "low", what: `Training robots are blocked at the firewall (${p.training}): consistent with "cited, not trained", finer through robots.txt ("Disallow AI Training").` });
  if (p.training === "disallow") out.push({ family: "training", severity: "info", what: "Training is refused by the robots.txt rules Cloudflare adds (Disallow AI Training), not at the firewall: robots that keep to robots.txt stay out of training." });
  // The older switch: Cloudflare's API keeps answering it (`ai_bots_protection`) after the policies by
  // family have replaced it, and its dashboard no longer shows it. Where those policies are set, they
  // are what applies: the old value is said for information only, never as an alert (seen on
  // 2026-11-10: Search and Agents on Allow, Training on Disallow, robots that cite let in, and the
  // API still answering "block").
  const byFamily = [p.search, p.agent, p.training].some((v) => v !== null && v !== undefined);
  if (blocks(p.legacy) && byFamily) out.push({ family: "legacy", severity: "info", what: `The older "Block AI bots" switch still reads ${p.legacy} in Cloudflare's API, but the policies by family (Search, Agent, Training) replace it on this zone: they are what applies, and the dashboard no longer shows the old switch.` });
  else if (blocks(p.legacy)) out.push({ family: "legacy", severity: "high", what: `The older "Block AI bots" switch is on (${p.legacy}): it turns away AI robots, those that cite included.` });
  if (p.labyrinth === "enabled") out.push({ family: "labyrinth", severity: "info", what: "AI Labyrinth is on: robots that ignore no-crawl directives are led through generated pages; those that keep to the site's rules are not." });
  if (p.managedRobotsTxt || p.preferenceSync) out.push({ family: "robots.txt", severity: "info", what: "Cloudflare adds its own rules to the robots.txt it serves (Bot Preference Sync, formerly managed robots.txt): read the live robots.txt, not only the project's." });
  return out;
}

/** Whether Cloudflare turns AI robots away from the site's names: read only (contract: aiCrawlers). */
export async function aiCrawlers(zone, { names } = {}) {
  const wanted = (Array.isArray(names) && names.length ? names : [zone.name, `www.${zone.name}`]).map(fqdn);
  const proxied = {};
  for (const name of wanted) {
    const web = (await records(zone, { name })).filter((r) => ["A", "AAAA", "CNAME"].includes(r.type));
    if (web.length) proxied[name] = web.some((r) => r.proxied === true);
  }
  const carried = Object.values(proxied).some(Boolean);
  const bm = await call(`/zones/${enc(zone.id)}/bot_management`);
  if (!bm.ok && !refused(bm)) throw new ProviderError(EXIT.ERROR, `The bot settings of ${zone.name} could not be read at Cloudflare: ${said(bm)}. Nothing can be concluded.`);
  const head = { proxied, carried, procedure: AI_PROCEDURE };
  if (!bm.ok) return { ...head, readable: false, policies: null, findings: [] };
  const r = bm.json.result ?? {};
  const policies = {
    search: r.ai_search ?? null,
    agent: r.ai_user ?? null,
    training: r.ai_training ?? null,
    legacy: r.ai_bots_protection ?? null,
    labyrinth: r.crawler_protection ?? null,
    preferenceSync: r.bot_preference_sync_enabled ?? null,
    managedRobotsTxt: r.is_robots_txt_managed ?? null,
  };
  return { ...head, readable: true, policies, findings: aiFindings(policies) };
}

// ── common verbs ────────────────────────────────────────────────────────────
export async function requirements() {
  return {
    clis: [],
    secrets: [{
      ...meta.secret,
      rights: meta.keyRights,
      page: meta.keysPage,
      fill: meta.keyFill,
      procedure: `${SETUP}#token`,
      // Lines that join this key only when another capability's module composes it too (the account
      // serves the stack beyond its zone): the anti-robot check of contact forms (meta.humanCheck).
      alongside: [{ rights: meta.humanCheck.rights, fillKeys: meta.humanCheck.fillKeys, for: meta.humanCheck.for, procedure: `${SETUP}#turnstile`, check: "scripts/dns/human-check.mjs status" }],
    }],
  };
}

/** Signed in or not, on which account, and what a trial read reached for each right the gestures
 *  need (a token's own "active" says nothing of its rights: A38). A read proves the right to read
 *  only: an Edit right shows at its first write. The zone tried is the account's first. */
export async function status() {
  let acc;
  try {
    acc = await account();
  } catch (e) {
    // A closed vault says nothing of the key (rule 4, A13): it rises, never "not signed in".
    if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED) throw e;
    return { signedIn: false, reason: e.message, ...(e.procedure ? { procedure: e.procedure } : {}) };
  }
  const verdict = (r) => (r.ok ? "read" : refused(r) ? "refused" : "unknown");
  // Cloudflare refuses a read now and then that the same key makes a moment later (bench of
  // 08/11/2026: /bot_management refused once, read three times right after, and /start-hypervibe-code stopped
  // on a right the key had). A refusal is asked again twice before it names a right missing.
  const waits = ctx.loopback ? [0, 0] : [2, 5];
  const tried = async (path) => {
    let r = await call(path);
    for (const s of waits) {
      if (r.ok || !refused(r)) return r;
      await new Promise((done) => setTimeout(done, s * 1000));
      r = await call(path);
    }
    return r;
  };
  // Listing the accounts is what account() just did.
  const reads = { "User · Memberships": "read" };
  const listed = await call(`/zones?account.id=${enc(acc.id)}&per_page=50`);
  reads["Zone · Zone"] = verdict(listed);
  // A key often holds its zone rights on one zone only, the project's, as SETUP.md advises: the
  // rights are tried on the first zone whose records the key may read, the account's first zone
  // otherwise. Trying the first zone alone said "missing" of a key scoped to another (bench of the
  // solo harness, 04/11/2026: rights on theintelligenceexplosion.com, tried on example-blog.com).
  const candidates = listed.ok ? listed.json.result ?? [] : [];
  let first = candidates[0] ?? null;
  for (const z of candidates) {
    const r = await call(`/zones/${enc(z.id)}/dns_records?per_page=1`);
    if (r.ok) {
      first = z;
      break;
    }
    if (!refused(r)) break;
  }
  const onZone = [
    ["Zone · DNS", "/dns_records?per_page=5"],
    ["Zone · Zone Settings", "/email/routing"],
    ["Zone · Email Routing Rules", "/email/routing/rules?per_page=5"],
    ["Zone · Bot Management", "/bot_management"],
  ];
  for (const [right, path] of onZone) reads[right] = first ? verdict(await tried(`/zones/${enc(first.id)}${path}`)) : "no zone to try";
  reads["Account · Email Routing Addresses"] = verdict(await tried(`/accounts/${enc(acc.id)}/email/routing/addresses?per_page=5`));
  const missing = meta.keyRights.filter((right) => reads[right.replace(/ · (?:Edit|Read)$/, "")] === "refused");
  // A right on a zone, on an account that has none yet, could not be tried: said apart, never taken
  // for a right the key has (final review, 20/10/2026: a first /start-hypervibe-code declared the key ready "with
  // its rights", and a missing one showed at the first domain).
  const untried = meta.keyRights.filter((right) => reads[right.replace(/ · (?:Edit|Read)$/, "")] === "no zone to try");
  return { signedIn: true, account: acc, triedOn: first ? fqdn(first.name) : null, reads, missing, untried, ...(missing.length ? { procedure: `${SETUP}#token` } : {}) };
}

export async function quotas() {
  return { plan: "free", recordsPerZone: { createdSince20240901: 200, before: 1000 }, checked: meta.costs.checked, source: meta.costs.source };
}

export async function rules() {
  return { rules: [] };
}

/** The privacy registry's entry, worded here (lot 8, step 8i; until then the registry's catalogue
 *  held it). Cloudflare answers the DNS queries of the site's visitors and, while Email Routing is
 *  on, carries the mail sent to the domain's addresses on to their mailbox: it is a subprocessor
 *  only while it carries that mail (decision C20 of 16/10/2026), and the facade writes this entry
 *  for such a domain alone (dns.mjs subprocessor --apply --domain <d>). DNS and routing leave
 *  nothing in a repository: the entry is manuallyDeclared, the audit never offers to remove it. */
export async function subprocessor() {
  return {
    key: "cloudflare",
    routedOnly: true,
    entry: {
      key: "cloudflare",
      name: "Cloudflare, Inc.",
      address: "101 Townsend Street, San Francisco, CA 94107, USA",
      country: "US",
      purpose:
        "Gestion du nom de domaine (DNS) et acheminement des emails reçus sur ce domaine vers la boîte de destination (Email Routing)",
      dataTypes: [
        "Requêtes DNS",
        "Adresses de l'expéditeur et du destinataire",
        "Contenu des messages acheminés",
      ],
      retention: "Le temps de l'acheminement vers la boîte de destination",
      legalBasis: "Exécution du contrat (art. 6.1.b RGPD)",
      isEUResident: false,
      transferMechanism: "Clauses contractuelles types (CCT)",
      privacyUrl: "https://www.cloudflare.com/privacypolicy/",
      dpaUrl: "https://www.cloudflare.com/cloudflare-customer-dpa/",
      manuallyDeclared: true,
      i18n: {
        en: {
          purpose:
            "Domain name management (DNS) and forwarding of emails received on that domain to the destination mailbox (Email Routing)",
          dataTypes: [
            "DNS queries",
            "Sender and recipient addresses",
            "Content of forwarded messages",
          ],
          retention: "For the time it takes to forward the message to its destination",
          legalBasis: "Contract performance (Art. 6.1.b GDPR)",
          transferMechanism: "Standard Contractual Clauses (SCC)",
        },
      },
    },
  };
}
