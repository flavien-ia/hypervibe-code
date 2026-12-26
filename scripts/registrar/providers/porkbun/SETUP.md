# Porkbun as the registrar

Read by the domain skills when `registrar.mjs detect` names the provider `porkbun`, or when an answer of the registrar facade points at an anchor of this file (`procedure`). The skill that sent you here defines `$REGISTRAR` (the registrar facade) and `$LAUNCH` (the window launcher); use them as they are. Speak to the person in their language, in plain words.

## What is particular to this registrar

- **Two keys** (the API key and its secret key), sent in the body of every call, never in an address.
- **API access is turned on domain by domain.** A domain answers the API only once its owner allowed it (see below): otherwise Porkbun refuses with `API_ACCESS_DISABLED`.
- **A key carries rights of its own.** A key made read-only cannot change nameservers: Porkbun refuses with `INSUFFICIENT_SCOPE` and names the right missing.

## The keys {#keys}

The keys are filed once in the vault, item `PORKBUN`, fields `api_key` and `secret_key`. Show the person:

1. Go to **https://porkbun.com/account/api** (in Porkbun, **ACCOUNT** at the top right, then **API Access**).
2. Give the key a title (for example `Claude Code`).
3. For its permissions, choose **Manage, but no purchases** (or at least reading, domains and DNS): a read-only key cannot change nameservers, and nothing here ever buys.
4. Click **Create API Key**. Porkbun shows the API key and the secret key; the secret is shown only once.
5. A window is going to open: paste both there (the input is masked; they never appear in the conversation).

```bash
node "$LAUNCH" add --lang <LANG> --name PORKBUN --service Porkbun --fields "api_key:secret,secret_key:secret"
```

6. Then, before any call, turn API access on for the domain (the next section, `#api-access`): Porkbun answers for a domain only once its owner allowed it, and refuses the keys for any other with `API_ACCESS_DISABLED`.

## API access for the domain {#api-access}

Porkbun answers for a domain only once its owner allowed it. Show the person:

1. In Porkbun, **ACCOUNT** at the top right, then **Domain Management**.
2. On the domain's line, **Details** (at the far right), then the **API Access** option: turn it on.

To allow every domain of the account at once (those to come included), the API page (**https://porkbun.com/account/api**) has an option to opt all domains in. Then retry.

## By hand {#by-hand}

If the person prefers: in **Domain Management**, the domain's **Details**, its **Nameservers** (the edit icon), then replace them with the nameservers the zone host gave (`<ns1>`, `<ns2>`, and the others if it gave more) and save. Then ask the person to say when it is done: the skill reads the domain's public nameservers to check it (Porkbun announces up to 48 hours, usually much less).

## A record in the zone Porkbun serves {#records}

The module writes an A, AAAA, CNAME or TXT record itself, when only a subdomain is to point to a site and the domain keeps Porkbun's nameservers. Any other type is added by hand: in the domain's **Details**, its DNS records, then add one with exactly the type, the name and the value the skill gives.

## The bare domain sent to `www` {#redirect}

In a stack that keeps the domain's zone here (no zone host), the site answers `www.<domain>` and the bare domain (`<domain>`) is sent to it by Porkbun's own URL forwarding: a zone served here cannot point a bare domain at a name. The facade sets it: `node "$REGISTRAR" redirect <domain> --to https://www.<domain> --provider porkbun` (the guardrail asks: it changes what the bare domain answers). A permanent forward (301) of the bare domain alone (never a wildcard, which would send `www` back to itself), the path kept (`<domain>/page` lands on `https://www.<domain>/page`), read back. The key needs the right **dns** (the keys of `#keys` have it).

- **Exit 1 with `conflicts`**: records already answer the bare domain (Porkbun's parking page as a rule: an `ALIAS` to `pixie.porkbun.com`, or an old site). Porkbun refuses a forward beside them. Show them, and run it again with `--replace` only on the person's yes: they are removed, then the forward written.
- A refusal that says what was `removed`: the bare domain answers nothing until the forward is written. Say it at once, fix what Porkbun's words say, run it again.
- **Exit 1 with `conflicts` of type `redirection`**: the bare domain is already redirected elsewhere (`redirection` says where). It is never replaced without the person's word (decision of 21/11/2026): show where it goes, ask, and run it again with `--replace` only on their yes. Porkbun changes none in place: with `--replace`, the old forward is removed, then the new one added. A forward to the same address that is only temporary, or has a wildcard, is put right without asking.
- `warnings` in the answer are Porkbun's own (a domain on other nameservers, where the forward answers nothing): show them as written.
- Then check it without any key: `node "$DNS" apex-redirect <domain>` answers `redirects: true` once the bare domain sends its visitors to `https://www.<domain>` (a few minutes to an hour).

The calls were read at the source on 21/11/2026, in Porkbun's API reference v3.109 (https://porkbun.com/llms-full.txt). That reference says nothing of a forward to a name of the same domain (its `www`): **not proved on an account**, and Hostinger refuses the very same gesture through its API (code 2047, 21/11/2026, on cocoprompt.fr). If Porkbun refuses it too, its words come back as they are: say them, and say what the person sees (the site on `https://www.<domain>`, the bare domain without an answer). **To read again on an account**: whether a visitor who types `https://<domain>` is answered (Porkbun announces its forwarder in https, without saying more of the certificate), the delay before it answers, and the dashboard's labels below.

By hand, if the person prefers: in **Domain Management**, the domain's **Details**, its URL forwarding (label not read at the source: to read again on an account), a **permanent** forward of the bare domain (host left blank) to `https://www.<domain>`, without wildcard. Porkbun's help page (https://kb.porkbun.com/article/39-how-to-set-up-url-forwarding) says to delete first the records that would conflict with it, as a rule its default `pixie.porkbun.com` ones.
