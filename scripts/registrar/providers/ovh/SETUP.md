# OVHcloud as the registrar

Read by the domain skills when `registrar.mjs detect` names the provider `ovh`, or when an answer of the registrar facade points at an anchor of this file (`procedure`). The skill that sent you here defines `$REGISTRAR` (the registrar facade) and `$LAUNCH` (the window launcher); use them as they are. Speak to the person in their language, in plain words.

## What is particular to this registrar

- **OVH Europe only.** The harness reaches OVHcloud's European API. An account of OVHcloud Canada or United States has an API of its own: say so, and use the procedure by hand (below).
- **Three keys, read in the plugin's own process.** Every call is signed there: no key ever goes on a command line, and nothing needs a tool macOS does not ship.
- **A change of nameservers is applied by OVH in a task of its own**, a few minutes later: the list read back right after may still be the old one (`pending: true`). That is expected.
- **OVH serves the zone of the domains it registers, and the harness writes there** (`#records`): the records a site and its sending need, and the bare domain sent to `www` (`#redirect`). A stack that keeps the zone at the registrar needs nothing else for an OVH domain.

## The keys {#keys}

OVH generates its three keys (Application Key, Application Secret, Consumer Key) on one page, with the rights pre-filled. Guide the person:

1. Open **https://api.ovh.com/createToken/?GET=/me&GET=/domain&GET=/domain/*&PUT=/domain/*&POST=/domain/*&DELETE=/domain/zone/*** (the parameters pre-fill the rights: read the account, read and change the domains, and remove a record of a domain's zone; never remove a domain)
2. Log in with the OVH account (its customer ID, like `aa12345-ovh`, and its password)
3. **Validity**: choose **"Unlimited"**
4. Click **"Create keys"**: the next page shows the three values **only once**. Keep it open.
5. A window opens on the computer: paste the three values in it, one per field. Never in the conversation.

```bash
node "$LAUNCH" add --lang <LANG> --name OVH --service OVH --fields "app_key:text,app_secret:secret,consumer_key:secret"
```

In an organisation, the administrator's harness files them in the organisation's space right after (the domain skill says how). Then check them:

```bash
node "$REGISTRAR" check --provider ovh
```

**If the person pastes a key in the conversation anyway**: do not reuse it, do not repeat it. Tell them it is now in this conversation's history and stays valid at OVH until deleted there, then have them make new keys (this section again).

## By hand {#by-hand}

If the person prefers not to make keys, or the account is not on OVH Europe:

> Go to **https://www.ovh.com/manager/** → **Web Cloud** → **Domain names** → your domain → **DNS servers** tab → **Modify DNS servers** → choose **"Custom"**, replace them with the two nameservers given, and confirm. Tell me when it is done.

Then read them back with public DNS (`dns.mjs cut <domain>`): the change takes from a few minutes to a few hours to show.

## A record in the zone OVH serves {#records}

The facade writes there (`registrar.mjs put-record`, and `dns.mjs put` in a stack that keeps the zone at the registrar): `A`, `AAAA`, `CNAME` and `TXT` records, each read back, then applied (OVH applies a change only once its zone is refreshed, which the module does). A record of another type (an `MX`, a `CAA`) is added by hand: OVH's dashboard, **Web Cloud**, **Domain names**, the domain, tab **DNS zone**, **Add an entry** (labels not read at the source: to read again on an account).

OVH files a domain's policies under types of its own (`SPF`, `DKIM`, `DMARC`), served as `TXT`: the module reads them as `TXT`, so a second SPF or DMARC is never added beside the first.

The keys need the right to remove a record of the zone (`DELETE /domain/zone/*`), which the page of `#keys` asks for since 20/11/2026. Keys made before lack it: a record that must replace another is then refused, and says so. Make new keys with that page.

The calls were read at the source on 20/11/2026, in OVH's public API schema (https://eu.api.ovh.com/1.0/domain.json). **To read again on an account**, since the schema says the fields and not how a value is written: a `TXT`'s value sent between quotes, a `CNAME`'s with its final dot, the bare domain as an empty `subDomain`, and whether OVH refuses a `CNAME` beside another record of the same name before or after the refresh.

## The bare domain sent to `www` {#redirect}

In a stack that keeps the domain's zone here (no zone host), the site answers `www.<domain>` and the bare domain is sent to it by OVH's own redirection: `node "$REGISTRAR" redirect <domain> --to https://www.<domain> --provider ovh` (the guardrail asks: it changes what the bare domain answers). OVH's "visible permanent" redirection (a 301), read back, then the zone refreshed.

- **Exit 1 with `conflicts`**: addresses already answer the bare domain (OVH's parking page as a rule, or an old site). Show them, and run it again with `--replace` only on the person's yes: they are removed, then the redirection written.
- **Exit 1 with `conflicts` of type `redirection`**: the bare domain is already redirected elsewhere (`redirection` says where). It is never replaced without the person's word (decision of 21/11/2026): show where it goes, ask, and run it again with `--replace` only on their yes.
- A refusal that says what was `removed`: the bare domain answers nothing until the redirection is written. Say it at once, fix what OVH's words say, run it again.
- Then check it without any key: `node "$DNS" apex-redirect <domain>`.

**To read again on an account**: whether OVH's redirection answers in https on the bare domain (a visitor who types `https://<domain>`), or in http only; whether OVH refuses a redirection while an address still answers the bare domain; the delay before it answers.

By hand: OVH's dashboard, **Web Cloud**, **Domain names**, the domain, tab **Redirection** (labels not read at the source: to read again on an account), a permanent visible redirection of the bare domain to `https://www.<domain>`.
