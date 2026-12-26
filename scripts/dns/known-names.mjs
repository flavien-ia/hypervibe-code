// known-names.mjs - The names public DNS is read under before a domain's nameservers move
// (scripts/dns/public.mjs, survey): data, no code, no call.
//
// A DKIM key cannot be listed: it lives under a selector its mail provider chose. The selectors
// below are those the main mailbox providers and senders sign under, as public DNS shows them; some
// carry a provider's name, which is how the provider names its own key, not an integration of it
// (the ratchet, tests/test-provider-seam.mjs, excuses this file for those names, with that
// reason).

/** The DKIM selectors of the main mailbox providers and senders, and the usual defaults. */
export const DKIM_SELECTORS = Object.freeze([
  "google", "selector1", "selector2", "default", "dkim", "mail", "k1", "k2", "k3", "s1", "s2", "smtp",
  "zoho", "zmail", "protonmail", "protonmail2", "protonmail3", "fm1", "fm2", "fm3", "sig1", "gm1",
  "gm2", "gm3", "s1-ionos", "s2-ionos", "mailjet", "brevo", "resend", "mandrill", "mx", "pic", "krs",
]);

/** Names mail clients look up, carried with the mail. */
export const MAIL_NAMES = Object.freeze(["autodiscover", "autoconfig"]);

/** Other common names, carried unless the domain answers any name (a wildcard). */
export const COMMON_NAMES = Object.freeze([
  "mail", "webmail", "smtp", "imap", "pop", "blog", "shop", "boutique", "store", "app", "api", "docs",
  "status", "cdn", "static", "media", "news", "newsletter", "email", "link", "click", "track", "go",
  "ftp", "cpanel", "admin", "portal", "help", "support", "booking",
]);
