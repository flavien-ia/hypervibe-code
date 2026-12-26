# Cloudflare as the zone host

Read by the domain skills when `dns.mjs` names the provider `cloudflare`, or when an answer of the dns facade points at an anchor of this file (`procedure`). The skill that sent you here defines `$DNS` (the dns facade) and `$LAUNCH` (the window launcher); use them as they are. Speak to the person in their language, in plain words.

## What is particular to this zone host

- **A zone created through the API starts empty.** Cloudflare's scan of what a domain already carries (its mail servers, its verifications, its subdomains) only runs in the dashboard. Before a domain's nameservers move to the zone, `dns.mjs carry <domain>` reads what public DNS still answers for it and `--copy` writes what the zone lacks, then reads it back: the switch waits until nothing is missing.
- **Email Routing takes the domain's mail servers (MX) for itself**, and cannot share them with a mail provider. On a domain that already receives its mail elsewhere (Google Workspace, Microsoft 365, the registrar's own mail), `dns.mjs forwarding enable` refuses, and the address is created at that mail provider instead.
- **A Free zone holds 200 records** when it was created since 1 September 2024 (1,000 before), the records Email Routing adds included.

## The token {#token}

The zone host's key is the Cloudflare account token (vault item `CLOUDFLARE`, field `api_token`), the same one `/start-hypervibe-code` sets up for the other Cloudflare services. For the domains, it must be allowed:

- User · Memberships · Read (to list the accounts it reaches)
- Zone · Zone · Edit (to create a zone)
- Zone · DNS · Edit (to write its records)
- Zone · Zone Settings · Edit (to enable Email Routing)
- Zone · Email Routing Rules · Edit (to create the routing rules)
- Account · Email Routing Addresses · Edit (to add a destination mailbox)
- Zone · Bot Management · Read (to say whether Cloudflare turns AI robots away from a site; read only)

each line in the block of its scope (what precedes its first ` · `): an **Account policy** with **Include** · **All accounts** at its top, a **Zone policy** with **Include** · **All zones**, a **User policy**. `account-keys.mjs` gives the page that makes it with every line of the stack already ticked (`prefilled`: Cloudflare fills its token page from its address, `keyFill` in this module; sign in to Cloudflare first, the page drops what it was given when it asks for a sign-in): there the lines already sit in their blocks, **Zone policy**, **Account policy**, **User policy**, each summed up on one line, and **Continue to summary** → **Create Token** is all that is left. By hand, or when that page does not fill itself in, on **https://dash.cloudflare.com/profile/api-tokens**: **Create Token** opens the form, **Token name** `Claude Code`, then under **Policies** **Start from scratch (Custom)** and **Start with an Account policy**. In the block, leave **Include** · **All accounts** at its top, then for each of its lines type the permission's name in **Search for permission groups...** and tick its level on its row (**Read**, **Edit**, or **Purge** for Cache Purge). **+ Add new policy**, under the block, starts the next one: the **Zone policy** (**Include** · **All zones**), then the **User policy**, filled the same way. Then **Continue to summary** → **Create Token**: the value is shown once, and goes straight into the vault's window. The token is the storage's and the clock's too: it is made once with every line the modules declare (the harness's `scripts/stack/account-keys.mjs` lists them). A token that lacks one of them is refused by Cloudflare on that gesture only: the facade says which, with this anchor, and `node "$DNS" status` tries each right by a read and names those missing (`missing`). Reading the routing's settings needs "Zone Settings" too: without it, `forwarding status` reads the zone's mail servers instead and says so (`inferredFrom: "mx"`). To add a right, edit the token on **https://dash.cloudflare.com/profile/api-tokens** (its value does not change: open the block of the right's scope, find the permission with **Search for permission groups...**, tick its level), or make a new one and file it through the window. To renew it (a new value, the same lines): on that page, the token's line → **Roll**, then confirm: the new value is shown once, and goes through the same window:

```bash
node "$LAUNCH" add --lang <LANG> --name CLOUDFLARE --service Cloudflare --fields "api_token:secret"
```

Never ask for the token in the conversation.

## The account {#account}

The zone is created on ONE account, never the first one a list happens to show. When the token reaches several accounts (a person's own and a client's, for example), the facade refuses and lists them: ask the person which one holds the domains of this machine (or of the organisation), then record it:

```bash
node "$DNS" account --set <account-id>
```

It is read back before it is recorded (an account the token does not reach is refused), and it holds for every later gesture of this machine. A token that lists no account lacks "User · Memberships · Read": add it (above), or record the account the same way.

## AI robots {#ai-crawlers}

`node "$DNS" ai-crawlers <domain>` reads, and only reads, whether Cloudflare turns AI robots away from the site: the policy of each family (Search, Agent, Training), the older "Block AI bots" switch, and whether each of the site's names goes through Cloudflare (`proxied`). These settings act only on the traffic Cloudflare carries: a name that is "DNS only" sends visitors straight to the site's host, and none of them touches it (`carried: false`). A Block on Search also stops Google's, Bing's and Apple's search robots. The settings change in the dashboard, by the person, never through the harness: the domain → **Security** → **Settings**, filter on **Bot traffic**, **Configure AI bot policies**. Without the right "Zone · Bot Management · Read", the answer says `readable: false`, with that path.

## Email Routing, once by hand {#forwarding}

When Cloudflare refuses to enable Email Routing because the token lacks "Zone · Zone Settings · Edit", the person can enable it once in the dashboard, without changing the token: **https://dash.cloudflare.com/** → the domain → **Email** → **Email Routing**. Cloudflare shows the mail server and SPF records it adds, and asks to confirm. Then run `node "$DNS" forwarding status <domain>` again: `enabled` must read `true`.

Before that, the same refusal as the facade's applies: if the domain already receives its mail elsewhere, do not enable Email Routing in the dashboard either.

## The contact form's anti-robot check (Turnstile) {#turnstile}

On a stack where this account also keeps the site's files and runs its clock, the contact form gets Cloudflare Turnstile, verified on the server (`scripts/dns/human-check.mjs`; on a stack where Cloudflare only answers the domain's names, no check: it would add a subprocessor outside the EU). One widget per project, named `<project> contact form`, made through the API on the account, in the `managed` mode, for the site's domains only (fully qualified names; a domain covers its subdomains; never `localhost`, which a production key should not allow). Its two keys go to production: `NEXT_PUBLIC_TURNSTILE_SITE_KEY` (public) and `TURNSTILE_SECRET_KEY` (never shown). The site's local `.env` receives Cloudflare's published test keys instead (site key `1x00000000000000000000BB`, "always passes, invisible"; secret key `1x0000000000000000000000000000000AA`, "always passes"), which work on any address: the check runs for real on the person's machine. Previews keep no key. When the site's domain changes, `human-check.mjs ensure` is run again with every address: nothing does it on its own. The Free plan allows 20 widgets per account and 10 host names per widget.

The token needs one more line for it, in the **Account** part of its permissions: **Account · Turnstile · Edit** (the group "Turnstile Sites Write"; the summary shows it "Turnstile: Edit"). A token made before this check existed lacks it: `node "$DNS" status` names it among `missing` (`humanCheck.state: "refused"`), and `human-check.mjs ensure` is refused with this anchor. To add it, **never make a second token**: on **https://dash.cloudflare.com/profile/api-tokens**, the token's line (`Claude Code`) → **Edit**, then in its **Account policy** block type « Turnstile » in **Search for permission groups...** and tick **Edit** on the **Turnstile Sites** row, then **Continue to summary** and confirm. Its value does not change: nothing goes into the vault again. Then run the gesture that was refused again.

Until the line is there, the form works as before, without the check. To see or remove the widget by hand: the dashboard → **Turnstile** (in the account's menu).

## Before you start {#prepare}

What the person needs before the first use, said once, before anything is created (`/start-hypervibe-code` reads it for the stack's list).

- **Account**: a Cloudflare account (the free plan is enough). The person signs in to Cloudflare in the browser BEFORE the token's page opens (`#token`).
- **Payment**: none for the zones.
- **Cost** (checked 2026-10-14, https://developers.cloudflare.com/dns/manage-dns-records/): free: zones, DNS and Email Routing at no cost, 200 records per zone.
- **Time**: the token is two clicks on a page that opens with every line already ticked. A domain is connected later, project by project (`/add-domain`).
