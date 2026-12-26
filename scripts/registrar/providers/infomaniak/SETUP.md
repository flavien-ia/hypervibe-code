# Infomaniak as the registrar

Read by the domain skills when `registrar.mjs detect` names the provider `infomaniak`, or when an answer of the registrar facade points at an anchor of this file (`procedure`). The skill that sent you here defines `$REGISTRAR` (the registrar facade); use it as it is. Speak to the person in their language, in plain words. The values between angle brackets come from that skill: the nameservers the zone host gave, the record to add.

## Why by hand {#why}

Infomaniak's API is clean, but it documents only the records of a zone, never the change of a domain's nameservers at the registrar. Its Manager does it in a few clicks: nothing is asked of the person but these clicks, and no key is filed. When Infomaniak publishes that endpoint, this module will make the change itself, under the same contract.

## The nameservers, by hand {#name-servers}

Show the person, in their language:

1. Sign in at **https://manager.infomaniak.com/v3/ng/products/web/domains**.
2. Click `<domain>` in the list of domains.
3. In the left menu, click **Serveurs DNS** (**DNS Servers** in English).
4. Click the button **Modifier les serveurs DNS** (**Modify DNS Servers**).
5. Choose **Serveurs DNS personnalisés** (**Custom Name Servers**).
6. Replace the values with the nameservers the zone host gave: `<ns1>`, `<ns2>` (and the others, if it gave more). Leave the fields it did not give empty.
7. Click **Enregistrer** (**Save**), and confirm the warning about propagation.

Then ask the person to say when it is done. The skill reads the domain's public nameservers to check it: Infomaniak announces up to 48 hours, in practice usually 15 minutes to 2 hours, sometimes up to a day for some national extensions (.ch, .swiss).

## A record in its zone {#records}

When only a subdomain is to point to a site and the domain keeps Infomaniak's nameservers (its mail and the rest stay as they are), the record is added by hand too: in the Manager, the domain's DNS zone, then add an entry with exactly the type, the name and the value the skill gives. An entry of the same name and type already there is replaced only if the person says so. Then ask the person to say when it is done: the site's host checks the name when the skill attaches it (its status, at the host).

## The bare domain sent to `www` {#redirect}

In a stack that keeps the domain's zone here (no zone host), the site answers `www.<domain>` and the bare domain (`<domain>`) is sent to it by this registrar's own web redirection: a zone served here cannot point a bare domain at a name. The harness does not drive that redirection at Infomaniak: the person sets it, in one step.

1. In Infomaniak's dashboard, open the domain, then its web redirection (often called "Redirection", "Forwarding" or "Web forwarding"). The exact name of that menu at Infomaniak was not read at the source: **to read again on an account**, and written here once seen.
2. Redirect `<domain>` (the bare domain, sometimes written `@`) to `https://www.<domain>`, as a **permanent** redirection (301), and save. Whatever answered the bare domain before (a parking page) is replaced: say so first.
3. Ask the person to say when it is done, then check it without any key: `node "$DNS" apex-redirect <domain>` answers `redirects: true` once the bare domain sends its visitors to `https://www.<domain>` (a few minutes to an hour).

If Infomaniak offers no web redirection for a domain without hosting there, say it plainly: the bare domain then answers nothing, and the site's address is `www.<domain>` alone.
