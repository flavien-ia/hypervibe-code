# Namecheap as the registrar

Read by the domain skills when `registrar.mjs detect` names the provider `namecheap`, or when an answer of the registrar facade points at an anchor of this file (`procedure`). The skill that sent you here defines `$REGISTRAR` (the registrar facade) and `$LAUNCH` (the window launcher); use them as they are. Speak to the person in their language, in plain words.

## What is particular to this registrar

- **API access is not open to every account.** Namecheap grants it to accounts with at least 20 domains, or a balance of 50 dollars, or 50 dollars spent in the last two years; otherwise it is asked of Namecheap's support. Without it, the nameservers are changed by hand (below), which takes two minutes.
- **The key works only from the addresses its owner allowed**, in IPv4. Namecheap says which address it refused.
- **A record is written by hand.** Namecheap's API writes records only by rewriting the whole zone at once, and a setting forgotten in that rewrite deletes the domain's mail servers while saying it worked. The harness reads the zone, and leaves the writing to the dashboard.

## The key {#keys}

The account's username and its API key are filed once in the vault, item `NAMECHEAP`, fields `user` and `api_key`. Ask first whether the account may use the API at all: Namecheap opens it to accounts with at least 20 domains, or a balance of 50 dollars, or 50 dollars spent in the last two years, and to others only through its support. An account that may not: the nameservers are changed by hand (`#by-hand`), which takes two minutes. Otherwise, show the person:

1. Sign in to Namecheap, then **Profile**, **Tools**, and in **Business & Dev Tools**, **MANAGE** next to **Namecheap API Access**.
2. Turn the access **ON**, read and accept the terms, and confirm with the account's password, typed there, never in the conversation.
3. Namecheap shows the API key; the account's username is the API user.
4. Allow this machine's address (next section) on the same page.
5. A window is going to open: type the username, then paste the key (the input is masked; it never appears in the conversation).

```bash
node "$LAUNCH" add --lang <LANG> --name NAMECHEAP --service Namecheap --fields "user:text,api_key:secret"
```

A new key (**Reset**, which asks for the password) ends the old one at once: file the new one the same way.

## This machine's address {#address}

Namecheap accepts the key only from the addresses allowed on the API page, in IPv4 (a machine that has both shows its IPv6 to many tools: this one forces IPv4):

```bash
curl -s https://api.ipify.org
```

Then show the person: on the **Namecheap API Access** page, **Whitelisted IPs**, **Edit**, **Add IP**, enter that address, then **Save Changes**. Working from another place (another network, a VPN) needs its address too.

## By hand {#by-hand}

If API access is not open to the account, or the person prefers: in Namecheap's **Domain List**, **Manage** next to the domain, the **Domain** tab, the **Nameservers** section: choose **Custom DNS**, enter the nameservers the zone host gave (`<ns1>`, `<ns2>`, and the others if it gave more), then save with the green tick. Then ask the person to say when it is done: the skill reads the domain's public nameservers to check it.

## A record in the zone Namecheap serves {#records}

When only a subdomain is to point to a site and the domain keeps Namecheap's nameservers: in the **Domain List**, **Manage** next to the domain, the **Advanced DNS** tab, **Add New Record**, with exactly the type, the name (the part before the domain, `@` for the domain itself) and the value the skill gives, then save. The other records of the zone stay as they are. Then ask the person to say when it is done: the site's host checks the name when the skill attaches it (its status, at the host).

## The bare domain sent to `www` {#redirect}

In a stack that keeps the domain's zone here (no zone host), the site answers `www.<domain>` and the bare domain (`<domain>`) is sent to it by this registrar's own web redirection: a zone served here cannot point a bare domain at a name. The harness does not drive that redirection at Namecheap: the person sets it, in one step.

1. In Namecheap's dashboard, open the domain, then its web redirection (often called "Redirection", "Forwarding" or "Web forwarding"). The exact name of that menu at Namecheap was not read at the source: **to read again on an account**, and written here once seen.
2. Redirect `<domain>` (the bare domain, sometimes written `@`) to `https://www.<domain>`, as a **permanent** redirection (301), and save. Whatever answered the bare domain before (a parking page) is replaced: say so first.
3. Ask the person to say when it is done, then check it without any key: `node "$DNS" apex-redirect <domain>` answers `redirects: true` once the bare domain sends its visitors to `https://www.<domain>` (a few minutes to an hour).

If Namecheap offers no web redirection for a domain without hosting there, say it plainly: the bare domain then answers nothing, and the site's address is `www.<domain>` alone.
