# Hostinger as the registrar

Read by the domain skills when `registrar.mjs detect` names the provider `hostinger`, or when an answer of the registrar facade points at an anchor of this file (`procedure`). The skill that sent you here defines `$REGISTRAR` (the registrar facade) and `$LAUNCH` (the window launcher); use them as they are. Speak to the person in their language, in plain words.

## What is particular to this registrar

- **One token, with the whole account's power.** Hostinger's tokens have no limited rights: the same token can also buy a domain on the card on file, or reset a zone. That is why every call that is not a read asks the person first, and why the token should be given an expiry date.
- **No read names the account.** The check proves the token by the list of its domains, and says how many it holds.
- **Four nameservers at most.** A list of more is refused before anything is sent.
- **The records of its zone have no identifier.** A record is named by its type, its name and its value; a record written is added to those of the same name and type, never in their place unless the skill asks for it.
- **No redirection of the bare domain to its own `www`** through its API (proved on 21/11/2026, `#redirect`).

## The token {#keys}

The token is filed once in the vault, item `HOSTINGER`, field `api_token`. Show the person:

1. Go to **https://hpanel.hostinger.com/api** (in hPanel, the API page of the account).
2. Create a new token, give it a name (for example `Claude Code`) and an expiry date, then copy it: Hostinger shows it only once.
3. A window is going to open: paste the token there (the input is masked; it never appears in the conversation).

```bash
node "$LAUNCH" add --lang <LANG> --name HOSTINGER --service Hostinger --fields "api_token:secret"
```

A token refused later (expired, revoked) is made again the same way: the window replaces the old value.

## By hand {#by-hand}

If the person prefers, or the token cannot be made: in **hPanel**, **Domains**, the domain, then its nameservers, and **Change nameservers**: replace them with the nameservers the zone host gave (`<ns1>`, `<ns2>`, and the others if it gave more), then save. Then ask the person to say when it is done: the skill reads the domain's public nameservers to check it (usually within 30 minutes, up to 24 hours).

## A record in the zone Hostinger serves {#records}

The module writes an A, AAAA, CNAME or TXT record itself, when only a subdomain is to point to a site and the domain keeps Hostinger's nameservers. Any other type is added by hand: in hPanel, the domain's **DNS / Nameservers** page, its records, then add one with exactly the type, the name and the value the skill gives.

## The bare domain sent to `www` {#redirect}

In a stack that keeps the domain's zone here (no zone host), the site answers `www.<domain>`, and the bare domain (`<domain>`) would be sent to it by Hostinger's own forwarding: a zone served here cannot point a bare domain at a name. **Hostinger refuses that redirection through its API, and the harness does not set it.** Proved on 21/11/2026 on `cocoprompt.fr` (a zone served by Hostinger, no address at the bare domain, no redirection before): Hostinger answered `[Domains:2047] Domain and redirect url cannot be the same..` for `cocoprompt.fr` to `https://www.cocoprompt.fr`, and wrote nothing. The facade's `redirect` answers exit 6 with this section.

What to say to the person, plainly, once:

1. **The site answers `https://www.<domain>`**, and that is its address: links, search engines and the site's own settings use it.
2. **The bare domain (`<domain>`, without `www`) does not answer for now**: someone who types it gets an error from the browser. Nothing is broken on the site; the harness has no other way to send it to `www` at Hostinger yet.
3. **Not by hand either.** Hostinger's dashboard has the same form, in **hPanel**, **Domains**, **Manage** next to the domain, **DNS / Nameservers**, tab **Redirects** (labels of Hostinger's help page "How to redirect a domain without a hosting plan", modified on 04/11/2026, https://www.hostinger.com/support/3212384-how-to-redirect-a-domain-without-a-hosting-plan/), and it refuses the domain's own `www` the same way: **refused on an account** on 30/11/2026, with "Vous ne pouvez pas rediriger votre nom de domaine vers lui-même" (you cannot redirect your domain name to itself). Do not send the person there. As long as the domain's zone is served by Hostinger, the bare domain does not answer; what would change it is a host for the zone that can point a bare domain at a name (a change of stack for that domain, not a setting), or a site hosted at Hostinger (next paragraph), which this stack does not have. It can be checked at any time without a key: `node "$DNS" apex-redirect <domain>` answers `redirects: true` once the bare domain sends its visitors to `https://www.<domain>`.

Hostinger's own advice for sending a bare domain to its `www` is a rule in the site's `.htaccess` on Hostinger's web hosting (https://www.hostinger.com/tutorials/how-to-redirect-non-www-urls-to-www): it needs a site hosted at Hostinger, which this stack does not have.
