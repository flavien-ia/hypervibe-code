# Squarespace as the registrar

Read by the domain skills when `registrar.mjs detect` names the provider `squarespace`, or when an answer of the registrar facade points at an anchor of this file (`procedure`). The skill that sent you here defines `$REGISTRAR` (the registrar facade); use it as it is. Speak to the person in their language, in plain words. The values between angle brackets come from that skill: the nameservers the zone host gave, the record to add.

## Why by hand {#why}

Squarespace took over Google Domains in 2023 and did not keep a public API: no way to change a domain from outside its dashboard. Nothing is asked of the person but a few clicks, and no key is filed. A domain at Squarespace very often comes from Google Domains. If the person wants these gestures automated one day (renewals at Squarespace are also among the dearest), a transfer to a registrar that has an API does it (the list: `node "$REGISTRAR" providers`, those without `manual`); a transfer usually costs a year of renewal, which the new registrar adds to the domain.

## The nameservers, by hand {#name-servers}

Show the person, in their language:

1. Sign in at **https://account.squarespace.com/domains** (or from the Squarespace dashboard, **Domains**).
2. Click `<domain>` in the list.
3. In the left menu: **DNS**, then **Domain Nameservers**.
4. Switch from **Use Squarespace nameservers** to **Use custom nameservers**.
5. If nameservers are already listed, delete them (the bin icon).
6. Click **ADD NAMESERVER** and add the nameservers the zone host gave: `<ns1>`, `<ns2>` (and the others, if it gave more).
7. Click **Save**. Squarespace asks for the account's password, or the second factor when it is on: the person enters it there, never in the conversation.

Then ask the person to say when it is done. The skill reads the domain's public nameservers to check it: Squarespace announces 24 to 72 hours, in practice usually 30 minutes to 4 hours.

## A record in its zone {#records}

When only a subdomain is to point to a site and the domain keeps the nameservers it has (its mail and the rest stay as they are), the record is added by hand too: in the Squarespace dashboard, the domain's **DNS** settings, then add a custom record with exactly the type, the name and the value the skill gives. A record of the same name and type already there is replaced only if the person says so. Then ask the person to say when it is done: the site's host checks the name when the skill attaches it (its status, at the host).

## The bare domain sent to `www` {#redirect}

In a stack that keeps the domain's zone here (no zone host), the site answers `www.<domain>` and the bare domain (`<domain>`) is sent to it by this registrar's own web redirection: a zone served here cannot point a bare domain at a name. The harness does not drive that redirection at Squarespace: the person sets it, in one step.

1. In Squarespace's dashboard, open the domain, then its web redirection (often called "Redirection", "Forwarding" or "Web forwarding"). The exact name of that menu at Squarespace was not read at the source: **to read again on an account**, and written here once seen.
2. Redirect `<domain>` (the bare domain, sometimes written `@`) to `https://www.<domain>`, as a **permanent** redirection (301), and save. Whatever answered the bare domain before (a parking page) is replaced: say so first.
3. Ask the person to say when it is done, then check it without any key: `node "$DNS" apex-redirect <domain>` answers `redirects: true` once the bare domain sends its visitors to `https://www.<domain>` (a few minutes to an hour).

If Squarespace offers no web redirection for a domain without hosting there, say it plainly: the bare domain then answers nothing, and the site's address is `www.<domain>` alone.
