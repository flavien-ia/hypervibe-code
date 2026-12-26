# Gandi as the registrar

Read by the domain skills when `registrar.mjs detect` names the provider `gandi`, or when an answer of the registrar facade points at an anchor of this file (`procedure`). The skill that sent you here defines `$REGISTRAR` (the registrar facade) and `$LAUNCH` (the window launcher); use them as they are. Speak to the person in their language, in plain words.

## What is particular to this registrar

- **A personal access token, made for one organisation.** A domain held by another organisation of the same person needs a token of its own. Gandi's older API keys are deprecated and no longer issued.
- **A token has a lifetime** (7 days to a year). When it ends, Gandi refuses it exactly as it refuses a wrong token or one short of a right: the refusal names all these causes.
- **A change of nameservers is applied by Gandi a little later**: the list read right after may still be the old one (`pending: true`). That is expected.
- **Before leaving Gandi's DNS**, a domain signed with DNSSEC must have it handled first, or the domain stops answering: the skill that changes the nameservers checks it.

## The token {#keys}

The token is filed once in the vault, item `GANDI`, field `api_token`. Show the person:

1. Go to **https://admin.gandi.net/organizations/account/pat**, and click **Create a token** (**Créer un jeton** in French).
2. Choose the **organisation** that holds the domain.
3. Give it a name (for example `Claude Code`) and a lifetime (**Expires in**: a year at most).
4. Choose what it reaches, and say the consequence: **the whole organisation** covers the domains it holds now and later; **some products only** (the domain alone) is narrower, but a domain added later will need a new token. Ask the person which they prefer.
5. Tick at least **Manage domain name technical configurations** (it changes the nameservers and the records), with the reading of the domain names it includes.
6. Click **Create**, and copy the token: Gandi shows it only once.
7. A window is going to open: paste the token there (the input is masked; it never appears in the conversation).

```bash
node "$LAUNCH" add --lang <LANG> --name GANDI --service Gandi --fields "api_token:secret"
```

A token refused later (expired, revoked, short of a right) is made again the same way: the window replaces the old value.

## By hand {#by-hand}

If the person prefers: in **https://admin.gandi.net/**, the **Domain** menu, the domain, its **Nameservers** tab, then **Change**, choose **External**, and enter the nameservers the zone host gave (`<ns1>`, `<ns2>`, and the others if it gave more), then save. Then ask the person to say when it is done: the skill reads the domain's public nameservers to check it (Gandi announces up to 12 to 24 hours, usually much less).

## A record in its LiveDNS zone {#records}

The module writes an A, AAAA, CNAME or TXT record itself, when only a subdomain is to point to a site and the domain keeps Gandi's nameservers; its TTL is 300 seconds at least. Any other type is added by hand: in Gandi's admin, the domain's **DNS Records** tab, then add a record with exactly the type, the name and the value the skill gives.

## The bare domain sent to `www` {#redirect}

In a stack that keeps the domain's zone here (no zone host), the site answers `www.<domain>` and the bare domain is sent to it by Gandi's web redirection: `node "$REGISTRAR" redirect <domain> --to https://www.<domain> --provider gandi` (the guardrail asks: it changes what the bare domain answers). A permanent redirection (301), answered in http and https, read back.

- **Exit 1 with `conflicts`**: addresses already answer the bare domain (a parking page, an old site). Show them, and run it again with `--replace` only on the person's yes: Gandi then writes the record of its redirection over them.
- **Exit 1 with `conflicts` of type `redirection`**: the bare domain is already redirected elsewhere (`redirection` says where). It is never replaced without the person's word (decision of 21/11/2026): show where it goes, ask, and run it again with `--replace` only on their yes.
- Then check it without any key: `node "$DNS" apex-redirect <domain>`.

The calls were read at the source on 20/11/2026 (https://api.gandi.net/docs/domains/, "Web redirections"). **To read again on an account**: what the protocol `https` serves on the bare domain while its certificate is being made (`cert_status`), and how long that takes.

By hand: Gandi's dashboard, the domain, tab **Web Forwarding** (name not read at the source: to read again on an account), a permanent redirection of the bare domain to `https://www.<domain>`.
