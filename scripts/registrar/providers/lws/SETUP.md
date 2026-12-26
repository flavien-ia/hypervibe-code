# LWS as the registrar

Read by the domain skills when `registrar.mjs detect` names the provider `lws`, or when an answer of the registrar facade points at an anchor of this file (`procedure`). The skill that sent you here defines `$REGISTRAR` (the registrar facade) and `$LAUNCH` (the window launcher); use them as they are. Speak to the person in their language, in plain words.

## What is particular to this registrar

- **An identifier and a key**: the account's LWS identifier (the digits of its LWS number) and an API key generated in the LWS Panel.
- **The key works only from the addresses its owner allowed** (three at most, per mode). When LWS refuses, it does not say whether the key or the address is at fault: check both.
- **A change of nameservers is processed by LWS in the background**: right after, the old list still reads back (`pending: true`). That is expected; it usually takes a few minutes.
- **The same key can spend the account's credit**, and reading a domain's transfer code mails it to the owner: the harness never does either, and asks before any change.

## The key {#keys}

The identifier and the key are filed once in the vault, item `LWS`, fields `login` and `api_key`. Show the person:

1. Log in to the **LWS Panel** (**https://panel.lws.fr/**), then at the top right, click the **LWS number** (`LWS-` followed by digits): it opens the **Api LWS** page.
2. On the line **API key in PRODUCTION mode**, click **view**, then generate the key in the window that opens; keep the page open, the key is shown there.
3. A window is going to open: type the LWS identifier (the digits of the LWS number), then paste the key (the input is masked; it never appears in the conversation).

```bash
node "$LAUNCH" add --lang <LANG> --name LWS --service LWS --fields "login:text,api_key:secret"
```

4. Then, before any call, allow this machine's address on the same **Api LWS** page (the next section, `#address`): LWS refuses the key from an address it does not allow, and does not say whether the key or the address is at fault.

The labels come from LWS's help article, written in English; the French panel may word them a little differently. If the person does not find them, ask for a screenshot of the page.

## This machine's address {#address}

LWS accepts the key only from the addresses allowed on the same **Api LWS** page. Read the address this machine goes out with (LWS's API answers in IPv4 only, and so is this address):

```bash
curl -s https://api.ipify.org
```

Then show the person: on the **Api LWS** page, click **Add an IP address**, choose **Production**, and enter that address. Up to three addresses can be allowed; working from another place (another network, a VPN) needs its own. Then retry: a refusal right after means the key or the address, LWS does not say which. When the address shown here is already allowed, the key itself is the one to make again (the previous section, `#keys`).

## By hand {#by-hand}

If the person prefers: in the **LWS Panel**, open the domain, then the section that manages its **DNS servers** (nameservers). Choose to use other servers than LWS's own, and enter the nameservers the zone host gave (`<ns1>`, `<ns2>`, and the others if it gave more); if the page asks for four, enter each one twice. Then ask the person to say when it is done (and for a screenshot if a screen does not look like this): the skill reads the domain's public nameservers to check it.

## A record in the zone LWS serves {#records}

The module writes an A, AAAA, CNAME or TXT record itself, when only a subdomain is to point to a site and the domain keeps LWS's nameservers; its TTL is one LWS takes (900 seconds to a day). Any other type is added by hand: in the LWS Panel, the domain's DNS zone, then add an entry with exactly the type, the name and the value the skill gives.

## The bare domain sent to `www` {#redirect}

In a stack that keeps the domain's zone here (no zone host), the site answers `www.<domain>` and the bare domain (`<domain>`) is sent to it by this registrar's own web redirection: a zone served here cannot point a bare domain at a name. The harness does not drive that redirection at LWS: no public page of LWS found on 21/11/2026 describes a call of its API for it (its help pages describe the client API only as a whole). The person sets it, in one step.

1. In LWS's dashboard, open the domain, then its web redirection (often called "Redirection", "Forwarding" or "Web forwarding"). The exact name of that menu at LWS was not read at the source: **to read again on an account**, and written here once seen.
2. Redirect `<domain>` (the bare domain, sometimes written `@`) to `https://www.<domain>`, as a **permanent** redirection (301), and save. Whatever answered the bare domain before (a parking page) is replaced: say so first.
3. Ask the person to say when it is done, then check it without any key: `node "$DNS" apex-redirect <domain>` answers `redirects: true` once the bare domain sends its visitors to `https://www.<domain>` (a few minutes to an hour).

If LWS offers no web redirection for a domain without hosting there, say it plainly: the bare domain then answers nothing, and the site's address is `www.<domain>` alone.
