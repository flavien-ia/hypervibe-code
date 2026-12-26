// index.mjs - The anti-robot check of contact forms that the zone host's account offers: Cloudflare
// Turnstile (decision of the author, 13/11/2026, after the spam of a site whose hidden field and
// browser-side sum robots passed). A sidecar of the zone's module, never a verb of the dns contract
// (frozen on 20/10/2026, and Turnstile is no DNS): the facade scripts/dns/human-check.mjs finds it
// through the module's `meta.humanCheck.sidecar`, so that nothing outside this folder names the
// provider. Its account's token, base and retries are the zone module's own (`request`), configured
// by the facade with the key where the harness keeps it.
//
// What the module knows of Turnstile, read in Cloudflare's documentation on 13/11/2026 (the Free
// plan: up to 20 widgets per account, 10 host names per widget, unlimited challenges; the Turnstile
// addendum of its privacy policy: IP address, TLS fingerprint, User-Agent, site key and origin)
// (developers.cloudflare.com/api/resources/turnstile/, /turnstile/get-started/server-side-validation/):
//   - a widget belongs to the ACCOUNT: POST /accounts/{account_id}/challenges/widgets, body {name
//     (1 to 254 characters, not unique), domains (10 at most, fully qualified host names: no
//     scheme, port nor path; a name covers its subdomains), mode: managed | non-interactive |
//     invisible}, the three required (fields confirmed in the API reference on 13/11/2026); its
//     answer carries `sitekey` (public) and `secret`;
//   - GET /accounts/{id}/challenges/widgets lists them WITHOUT their secret (filter=name:<text>,
//     a case-insensitive substring; per_page 5 to 1000); GET .../widgets/{sitekey} gives one with
//     its secret; PUT .../widgets/{sitekey} takes the same required fields as the creation;
//   - every one of those needs "Turnstile Sites Write" (reading: Sites Read is enough);
//   - siteverify (POST https://challenges.cloudflare.com/turnstile/v0/siteverify, form or JSON,
//     secret + response [+ remoteip]) answers {success, "error-codes", hostname, challenge_ts}; a
//     token is at most 2048 characters, valid 300 s, and redeemed once.
//
// Recettes only: the zone module's HYPERVIBE_CLOUDFLARE_API, a fake API on the loopback.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, ProviderError } from "../../../../stack/contract.mjs";
import { account, meta as zoneMeta, refusedAnswer, request, saidOf } from "../index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SETUP = "scripts/dns/providers/cloudflare/SETUP.md";
const enc = encodeURIComponent;

export const meta = {
  displayName: "Cloudflare Turnstile",
  /** The two variables the project reads: the widget's public key (the page), its secret (the
   *  server). Pushed by the facade through push-env-vars, the secret on the standard input. */
  env: { siteKey: "NEXT_PUBLIC_TURNSTILE_SITE_KEY", secret: "TURNSTILE_SECRET_KEY" },
  /** The test keys Cloudflare publishes (developers.cloudflare.com/turnstile/troubleshooting/
   *  testing/, read on 13/11/2026): they work on any address, localhost included, where a widget's
   *  own keys never should (its host names are fully qualified names). The site key "always
   *  passes, invisible", the secret key "always passes"; the dummy token the first one gives,
   *  XXXX.DUMMY.TOKEN.XXXX, is accepted by a test secret alone. Written in the local .env only. */
  testKeys: { siteKey: "1x00000000000000000000BB", secret: "1x0000000000000000000000000000000AA" },
  /** The host the visitor's browser and the project's server reach. */
  hosts: ["challenges.cloudflare.com"],
  /** What the site's Content-Security-Policy must let through for the widget: its script and its
   *  frame (developers.cloudflare.com/turnstile/reference/content-security-policy/, read on
   *  15/11/2026; connect-src 'self' only for pre-clearance, which this check does not use). Added
   *  by the facade (install) to the policy the harness keeps (scripts/host/csp.mjs). */
  csp: { "script-src": ["https://challenges.cloudflare.com"], "frame-src": ["https://challenges.cloudflare.com"] },
  /** The line the account's token needs, as the zone module declares it. */
  rights: zoneMeta.humanCheck.rights,
  mode: "managed",
  procedure: `${SETUP}#turnstile`,
  /** The files a project receives, by role: the server's verification, the page's widget. The
   *  neutral pair (templates/human-check/) has the same exports, so the contact router and page
   *  are the same on every stack. */
  files: [
    { role: "server", file: "server.ts", path: "src/server/human-check.ts" },
    { role: "widget", file: "widget.tsx", path: "src/components/human-check.tsx" },
  ],
  costs: {
    checked: "2026-11-13",
    source: "https://developers.cloudflare.com/turnstile/plans/",
    free: "the Free plan: unlimited challenges, up to 20 widgets per account, 10 host names per widget (one widget per project)",
    billedWhen: ["an Enterprise plan, chosen by the account's owner (more widgets, more host names)"],
    prices: [],
    options: [],
  },
};

/** The project's files, as they are shipped: [{role, path, content}]. */
export function templates() {
  return meta.files.map((f) => ({ role: f.role, path: f.path, content: readFileSync(join(HERE, f.file), "utf8") }));
}

const refusedHere = (r, what) =>
  new ProviderError(EXIT.ERROR, `${what} was refused by Cloudflare: ${saidOf(r)}.${refusedAnswer(r) ? ' The token lacks "Account · Turnstile · Edit": add that line to it (its value does not change).' : ""}`, refusedAnswer(r) ? { procedure: meta.procedure, refused: true } : {});

/** The account's widgets whose name is exactly `name` (the list filters by substring). */
async function widgetsNamed(accountId, name) {
  const r = await request(`/accounts/${enc(accountId)}/challenges/widgets?per_page=1000&filter=${enc(`name:${name}`)}`);
  if (!r.ok) throw refusedHere(r, "Reading the account's anti-robot widgets");
  return (r.json.result ?? []).filter((w) => w?.name === name);
}

/** Whether the token may make the check: a read of the account's widgets (a read proves the right
 *  to read; the Write line shows at the first creation, refused there with this procedure).
 *  {right, state: "read"|"refused"|"unknown", account, procedure?} */
export async function status() {
  const acc = await account();
  const r = await request(`/accounts/${enc(acc.id)}/challenges/widgets?per_page=5`);
  const state = r.ok ? "read" : refusedAnswer(r) ? "refused" : "unknown";
  return { right: meta.rights[0], state, account: { id: acc.id, name: acc.name ?? null }, ...(state === "read" ? {} : { procedure: meta.procedure, said: saidOf(r) }) };
}

/** The project's widget, found by its name or made: its domains completed when some are missing.
 *  Every write is read back (the dns contract's rule 4, kept here too). Returns {created, updated,
 *  siteKey, secret, domains, accountId}: the secret goes to the facade, which pushes it on the
 *  standard input and never prints it. */
export async function ensureWidget({ name, domains }) {
  if (typeof name !== "string" || !name.trim() || name.length > 254) throw new ProviderError(EXIT.ERROR, "The widget needs a name of 1 to 254 characters.");
  const wanted = [...new Set(domains)];
  if (!wanted.length || wanted.length > 10) throw new ProviderError(EXIT.ERROR, `A widget takes 1 to 10 host names (${wanted.length} given).`);
  const acc = await account();
  const base = `/accounts/${enc(acc.id)}/challenges/widgets`;
  const found = await widgetsNamed(acc.id, name);
  if (found.length > 1) throw new ProviderError(EXIT.ERROR, `The account holds ${found.length} anti-robot widgets named "${name}": nothing is chosen for you. Remove the extra ones in the dashboard (Turnstile), then retry.`, { procedure: meta.procedure });
  let widget;
  let created = false;
  let updated = false;
  if (!found.length) {
    const r = await request(base, { method: "POST", body: { name, domains: wanted, mode: meta.mode } });
    if (!r.ok) throw refusedHere(r, "Creating the anti-robot widget");
    widget = r.json.result;
    created = true;
  } else {
    const r = await request(`${base}/${enc(found[0].sitekey)}`);
    if (!r.ok) throw refusedHere(r, "Reading the anti-robot widget");
    widget = r.json.result;
    const has = new Set(widget?.domains ?? []);
    const all = [...has, ...wanted.filter((d) => !has.has(d))];
    if (all.length !== has.size) {
      if (all.length > 10) throw new ProviderError(EXIT.ERROR, `The widget "${name}" would carry ${all.length} host names: Cloudflare takes 10 at most. Remove the ones it no longer needs in the dashboard (Turnstile), then retry.`, { procedure: meta.procedure });
      const u = await request(`${base}/${enc(widget.sitekey)}`, { method: "PUT", body: { name, domains: all, mode: widget.mode ?? meta.mode } });
      if (!u.ok) throw refusedHere(u, "Adding a host name to the anti-robot widget");
      widget = { ...u.json.result, secret: u.json.result?.secret ?? widget.secret };
      updated = true;
    }
  }
  if (typeof widget?.sitekey !== "string" || !widget.sitekey || typeof widget.secret !== "string" || !widget.secret) {
    throw new ProviderError(EXIT.ERROR, "Cloudflare answered without the widget's keys: nothing can be concluded, nothing was pushed.");
  }
  // Read back (rule 4): the widget as Cloudflare keeps it now, with every host name asked.
  const back = await request(`${base}/${enc(widget.sitekey)}`);
  if (!back.ok) throw refusedHere(back, "Reading the anti-robot widget back");
  const kept = new Set(back.json.result?.domains ?? []);
  const lost = wanted.filter((d) => !kept.has(d));
  if (lost.length) throw new ProviderError(EXIT.ERROR, `The anti-robot widget does not read back with ${lost.join(", ")}: nothing was pushed.`);
  return { created, updated, siteKey: widget.sitekey, secret: back.json.result?.secret ?? widget.secret, domains: [...kept], accountId: acc.id };
}

/** The privacy registry's entry, worded here: written by the facade only for a project that holds
 *  the check's keys (scripts/dns/human-check.mjs subprocessor --apply). `detect` carries its
 *  variables and its host, so that the audit keeps it alive and never offers to remove it while
 *  they are there. */
export function subprocessor() {
  return {
    key: "cloudflare-turnstile",
    entry: {
      key: "cloudflare-turnstile",
      name: "Cloudflare, Inc. (Turnstile)",
      address: "101 Townsend Street, San Francisco, CA 94107, USA",
      country: "US",
      purpose: "Vérification anti-robot du formulaire de contact (Cloudflare Turnstile)",
      dataTypes: ["Adresse IP", "Empreinte TLS et en-tête User-Agent du navigateur", "Clé du site et page d'origine de la vérification"],
      retention: "Le temps de la vérification, et de l'amélioration de la détection des robots par Cloudflare (addendum Turnstile de sa politique de confidentialité)",
      legalBasis: "Intérêt légitime : protéger le formulaire contre les envois automatisés (art. 6.1.f RGPD)",
      isEUResident: false,
      transferMechanism: "Clauses contractuelles types (CCT)",
      privacyUrl: "https://www.cloudflare.com/turnstile-privacy-policy/",
      dpaUrl: "https://www.cloudflare.com/cloudflare-customer-dpa/",
      detect: { env: [meta.env.siteKey, meta.env.secret], hosts: [...meta.hosts] },
      i18n: {
        en: {
          purpose: "Anti-robot check of the contact form (Cloudflare Turnstile)",
          dataTypes: ["IP address", "TLS fingerprint and the browser's User-Agent header", "The site's key and the page the check comes from"],
          retention: "For the time of the check, and of Cloudflare's improvement of its bot detection (the Turnstile addendum of its privacy policy)",
          legalBasis: "Legitimate interest: protecting the form against automated submissions (Art. 6.1.f GDPR)",
          transferMechanism: "Standard Contractual Clauses (SCC)",
        },
      },
    },
  };
}
