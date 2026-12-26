# No zone host: the domain's zone stays at its registrar

Read by the domain skills when `dns.mjs status` names the provider `registrar` (it answers `delegates: "registrar"`), or when an answer of the dns facade points at an anchor of this file (`procedure`). The skill that sent you here defines `$DNS` (the dns facade) and `$REGISTRAR` (the registrar facade); use them as they are. Speak to the person in their language, in plain words.

## What is particular to this stack

- **Nothing moves.** A domain keeps its nameservers, its mail and everything it already carries. There is no zone to create, nothing to carry over, no DNSSEC to turn off, no nameserver to change, and nothing to pay beyond the domain itself.
- **The records are written at the registrar**, by the registrar's own module, with the registrar's key: `dns.mjs put` finds the registrar by itself (the domain's public registration data). Where the registrar is not driven by the harness (no API, no module, a type its module does not write), the records are written by hand: `#by-hand`.
- **The site answers `www.<domain>`**, and the bare domain is redirected to it: `#bare-domain`.
- **No routing of addresses, no proxy, no robot check** come with this stack: `#mail`, `#ai-crawlers`.

## Before you start {#prepare}

What the person needs before a domain is connected, said once (`/start-hypervibe-code` reads it for the stack's list).

- **Account**: none to open. The domain's registrar, where the domain was bought, is the only account involved, and the person already has it.
- **Payment**: nothing.
- **Cost** (to read again on https://www.ovhcloud.com/fr/domains/ for a domain at OVHcloud, on its own registrar's page otherwise): nothing beyond the domain itself, which the person already pays each year. The zone a registrar serves for a domain it registers, and its web redirection, come with the domain at the registrars this harness drives.
- **Time**: nothing at `/start-hypervibe-code`. At `/add-domain`, five minutes when the harness drives the registrar (its key is made then, once, in a guided step), ten when the records are copied by hand.

## The site on `www`, the bare domain redirected {#bare-domain}

A zone a registrar serves cannot point a bare domain (`<domain>`, without `www`) at a name: only at fixed addresses, and a site's host gives a name. So, in this stack:

1. **The site's address is `https://www.<domain>`.** Its `www` name is a plain `CNAME` to the site's host, which every registrar accepts. `/add-domain` attaches `www.<domain>` to the site and writes that record.
2. **The bare domain is redirected to it**, permanently, by the registrar's own web redirection: `node "$REGISTRAR" redirect <domain> --to https://www.<domain>` where the registrar's module drives it, the registrar's `redirect` section by hand otherwise (`node "$REGISTRAR" procedure <provider> redirect`). Some registrars refuse a redirection to the domain's own `www`, by their API and by hand alike (Hostinger, refused on an account on 30/11/2026): the bare domain then does not answer, and the site stays on `www`. Say it as it is, never as a step that will come.
3. **Checked on the web, without a key**: `node "$DNS" apex-redirect <domain>` answers `redirects: true` once a visitor who types `<domain>` lands on `https://www.<domain>`. `https: false` means the registrar answers the bare domain in http only: a visitor who types `https://<domain>` by hand then gets an error from the browser. Say it as it is; links and search engines use the `www` address, which is the site's.

A `CNAME` asked for the bare domain is refused by the facade with this section: never try an `A` record with the host's current address in its place, which changes without notice.

A name under the domain alone (`app.<domain>`) needs none of this: one `CNAME`, as always.

## The records by hand {#by-hand}

When the facade answers code 6 with `byHand: true` (the registrar has no API, the harness ships no module for it, or its module does not write that type), or code 7 (its keys are not filed, and the person prefers not to make any):

1. Give the person **one list**, ready to copy, of everything to create: each record's type, its name and its value, exactly as returned (the site's host for the site, the email service for the sending). Say where: the registrar's dashboard, the domain, its DNS zone.
2. Remind them of the two rules that break a domain when ignored: one SPF and one DMARC per name (merge, never add a second), and never a `CNAME` on the bare domain.
3. Wait for "done", then check without a key: the site's host checks its own records (`host.mjs domain status <name>`), the email service checks its own (`email.mjs`), and `node "$DNS" apex-redirect <domain>` checks the redirection. A record takes from a few minutes to a few hours to show.

## The zone is served elsewhere {#served-elsewhere}

The domain's nameservers are not its registrar's: someone moved its zone (to a zone host, an agency, a former provider). A record written at the registrar would answer nothing. Run `node "$DNS" cut <domain>`: `servedBy` says who serves it.

- A zone host this harness drives, on an account the person holds: this project can use that zone host instead (`node "$DNS" providers`, then the project's own choice), or the records are copied there by hand (`#by-hand`).
- Anyone else: the records are copied by hand where the zone is managed (`#by-hand`), or the person brings the nameservers back to the registrar's own (its dashboard: "default nameservers"), which is their decision: whatever the current zone holds must be copied first.

## Addresses at the domain {#mail}

This stack routes no address to a mailbox: there is no zone host to do it. Say it at once, never after three steps:

- To **receive** mail at the domain (`contact@<domain>`), the person opens a mailbox at a mail provider: their registrar's own mail offer as a rule (most include one or sell one with the domain), or a European mailbox provider. The provider gives the `MX` records, which the person adds in the registrar's dashboard (`#by-hand`: a registrar's module does not write an `MX`).
- To **send** from the domain (the site's emails), nothing changes: `/add-email` verifies the domain at the email service and writes its records at the registrar.
- A redirection of mail offered by the registrar itself (many have one, in the domain's settings) does the same job as a routed address: it is set in the registrar's dashboard, not through the harness.

## Zones {#zones}

A registrar's zones are neither listed, created nor deleted from here: each domain has its zone at its registrar, and the harness reaches it one domain at a time (`node "$DNS" zone <domain>`). `/delete-project` removes the records it wrote, by their identifier, and leaves the zone.

## AI robots {#ai-crawlers}

No proxy stands in front of the site in this stack, so nothing at the DNS side turns AI robots away or lets them in: what they may read is what the site's own `robots.txt` says, and what its host serves. `/geo` reads those.

## Where a European zone host would plug in

Not written. A zone host with an alias at the bare domain (Scaleway Domains and DNS was studied on 19/11/2026: about 61 EUR a year and per domain bought elsewhere, a nameserver switch) would be a module of its own beside this one, chosen in the machine's manifest in place of `registrar`. The default stack's zone host stays a choice a person can make on this stack too: `node "$DNS" providers`.
