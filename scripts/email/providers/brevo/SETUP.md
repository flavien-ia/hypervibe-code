# Brevo: setting it up

What a person does by hand at Brevo, step by step, when the module needs it. Each section is named
by an anchor the module's answers point to (`procedure`). Say the steps to the person in their
language; the names of Brevo's menus and buttons stay as Brevo writes them.

## What is particular to this provider

- **A Brevo API key may open the whole account** (contacts, campaigns, other keys' settings) unless
  the person who makes it limits it: Brevo's dashboard can make a key **Restricted** to the
  resources chosen for it, one level each (Brevo's help center, "About API key permissions", read on
  13/11/2026), and a key made before those permissions existed keeps full access. Brevo makes keys
  only in its dashboard, behind a verification code sent to the account owner's device, and the
  harness can neither make one nor read what one may reach: it treats every Brevo key as one that
  may open the account. A project therefore holds no API key: a sending application of its own
  (`#project-key`).
- A key is **deactivated after 90 days without a successful call**, even with no expiry date: a
  project that sends rarely can lose its key. Brevo mails a reminder 7 days before.
- Brevo **blocks unknown addresses by itself**: during the first days it authorises every address
  that calls with a key, then, 30 days after the last new one, it refuses calls from any address it
  has not seen (help center, read on 14/10/2026). A site whose functions call from changing
  addresses (a serverless host) can then see its sends refused: see the section on addresses.
- Brevo **reads `{{` in a message's body** as its own template language, and drops the message
  silently after answering 201: the project's mail layer escapes every value it inserts.
- Brevo asks for its own **DMARC** record when a domain is added.

## The account's key {#keys}

The key is filed once in the vault, item `BREVO`, field `api_key`. Show the person:

0. No Brevo account yet (the email service proposed first, 23/11/2026): create one for free on
   **https://www.brevo.com** (**Sign up free**), and confirm the email address Brevo writes to.
1. In Brevo, open the account menu (top right), then **Settings**, **SMTP & API**, **API Keys &
   MCP** (direct page: **https://app.brevo.com/settings/keys/api**).
2. Click **Generate a new API key**, and type the verification code Brevo sends to the device.
3. Name it (for example `Claude Code`), choose its expiry (up to a year, or none: a key unused for
   90 days is deactivated anyway). Under **Access**, choose **Full** (**Complet** on a page shown in
   French), not **Restricted**, then **Generate**. This key is the account's, kept in the vault and
   never given to a project, and the harness calls with it more than sending: the account
   (`GET /account`), its senders (`GET` and `POST /senders`), its sending domains (`GET` and `POST
   /senders/domains`, `PUT /senders/domains/{domain}/authenticate`), the shared clock's alerts and
   the day's statistics (`POST /smtp/email`, `GET /smtp/statistics/aggregatedReport`), and each
   project's sending application (`/app-store/apps`, a route outside Brevo's published reference).
   The resources Brevo lets a restricted key reach are sending channels (**Transactional email**,
   **Transactional SMS**, **Transactional WhatsApp**, **Email campaigns**, each at **None**,
   **Read** or **All**); senders and domains are not among them, nor the applications' route
   (checked 22/12/2026, Brevo's help center, "About API key permissions", through a search engine's
   reading of it: the page itself refuses automated reading, check it again in a browser). A
   restricted key may then be refused at the first sender, domain or application (Brevo answers
   "Access denied for resource"); the harness has never been tried with one. What keeps a leak
   small is elsewhere: no project ever holds this key (`#project-key`).
4. Copy the key: Brevo shows it only once. Leave the "MCP server" option off.
5. A window is going to open: paste the key there (the input is masked; it never appears in the
   conversation).

```bash
node "$LAUNCH" add --lang <LANG> --name BREVO --service Brevo --fields "api_key:secret"
```

A key refused later (wrong, deactivated after 90 days, or deleted) is made again the same way: the
window replaces the old value.

Two things Brevo may bring up at this point, to say to the person:

- **An address to verify as a sender**, for the alert emails of the shared clock: their own
  address, one confirmation click in their inbox (the sender section below). The clock's step
  checks it; it blocks nothing today.
- **A domain to authenticate** (records to add where the domain is registered): leave it for now. A
  domain is connected later, by `/add-domain` then `/add-email`, which write those records, or give
  them, record by record, to add by hand where the domain's DNS is kept elsewhere. An account that
  already existed sent a tester into their registrar's DNS settings during the setup, for nothing yet
  (08/10/2026, at LWS).

## A project's key {#project-key}

The harness gives each project a key of its own, never the account's (decision D1). At Brevo, since
22/11/2026, that key is **a sending application**: a private "machine to machine" application of the
account, made by the harness through Brevo's API with the account's key, named after the project, and
limited to sending transactional email (`transactional.email:write`). The project holds its client id
and its secret (`BREVO_CLIENT_ID`, `BREVO_CLIENT_SECRET`, in `.env` and at the site's host), and its
`src/server/mail.ts` asks Brevo for a token of an hour with them. Nothing to do in Brevo's dashboard.

What it cannot do, said to the person in plain words: read or change the contacts, the campaigns, the
account or its other keys. Brevo refuses those calls to its token (403), so a leak of the project's
environment lets someone send mail from the account, and nothing more.

Two limits Brevo sets, worth saying once:

- a token already given keeps working for its hour after the application is deleted or its secret
  renewed: what a deletion or a renewal cuts, it cuts within the hour;
- a client id serves one Brevo account only.

The application is found again by its id, recorded in the project's manifest (Brevo accepts two
applications of the same name). `/delete-project` deletes it, `/rotate-secret` gives the project a
new one and deletes the older one once the site runs with it.

The route that makes these applications is the one Brevo's own command-line tool calls; it is not in
Brevo's published reference, and may change. When Brevo refuses to make one (anything but a refusal
of the account's key or a limit), the harness says so and the project's key is made by a person
instead: next section.

## A key a person makes, when the application cannot be made {#project-key-manual}

The fallback of the section above. The key a person makes in Brevo's dashboard is an API key, and an
API key may open the whole account: the harness gives one to a project only once the person who
manages the organisation has accepted it, in writing, for Brevo (`email.mjs relax --provider brevo`,
which says what is accepted before writing it). Without that, the project sends through another
provider, or not at all. The project's `mail.ts` uses this key only when it holds no application.

Once it is accepted, the key of a project is made by a person, one per project:

1. Same page as the account's key: **Settings**, **SMTP & API**, **API Keys & MCP**, **Generate a
   new API key**, the verification code.
2. Name it after the project, exactly (for example `mon-projet`): it is how the key is found again
   when the project is deleted, or when a person who worked on it leaves.
3. Limit it to what the project calls. Under **Access**, choose **Restricted**; in the permissions,
   give **Transactional email** its full level and leave every other resource at **None**: the code
   the harness writes only sends (`src/server/mail.ts`). A project whose own code calls Brevo for
   something else (contacts, lists...: look for Brevo's calls in `src/`) gets that resource too, at
   the lowest level that does it, and nothing more. The names are Brevo's, as its page shows them; a
   page that offers no **Access** choice makes a key that opens the whole account, say so.
4. Copy it: a window opens to receive it, and files it in the project's environment only. A window
   that closes without the key (closed early, the key not made yet) is not a refusal: wait for the
   person to say the key is ready, and open the same window again.

Revoking it: same page, the key, **Delete API key**. The project then cannot send until it receives
a new one. A later `/add-email` offers the project its sending application in its place (next
section).

## A project that holds an API key {#migration}

A project set up before 3.5.0 holds `BREVO_API_KEY`: the account's own key (before 3.4.16), or a key a
person made for it, both of which may open the whole account. `/add-email` offers to move it to a
sending application, and does it in this order, so that the site never stops sending:

1. the application made, its client id and secret filed (`.env` and the site's host), the API key left
   where it is;
2. `src/server/mail.ts` replaced by the one that asks for a token (shown first when the project's
   copy was edited);
3. the site deployed, and the deployment followed to its end;
4. `BREVO_API_KEY` taken out of `.env` and of the site's host;
5. then the person's gesture: a key made for the project is deleted in Brevo's dashboard (page above,
   **Delete API key**); the account's own key is renewed there, filed again in the vault, and put
   back on the shared clock, which sends its alerts with it.

## A secret that leaked {#leak}

`email.mjs renew-project-secret <project>` renews the secret of the project's application at once,
and files the new one: the old one is refused by Brevo from that moment. The live site keeps sending
with the token it holds, an hour at most, and cannot ask for a new one until it is deployed with the
new secret: deploy it right away. Outside a leak, `/rotate-secret` gives the project a new application
instead, without a break.

## An address Brevo does not know yet {#address}

Once Brevo blocks unknown addresses, it refuses the first call from a new address and mails the
account's owner, naming the address. The owner authorises it from that mail, or in Brevo: the
account menu, **Settings**, **Security**, **Authorized IPs**, then retries.

For a site that sends from a serverless host, the addresses change and cannot all be listed: the
owner can turn the blocking off for API keys on the same page (**Blocking unauthorized IP
addresses**, the **API keys** row, **Deactivate**). Say what it costs before they do: any address
can then use a key that leaks.

## A sending domain {#domain}

The harness adds the domain through the API, writes the records Brevo asks for into the domain's
zone, and asks Brevo to authenticate it. Brevo asks for a `TXT` record at the domain itself (its
verification code), DKIM, and a DMARC record, **without which it refuses to authenticate the
domain** (a 400). DKIM, as Brevo handed it out when read on 16/10/2026: **two `CNAME` records**
(`brevo1._domainkey` and `brevo2._domainkey`, pointing at names Brevo gives, such as
`b1.<domain with dashes>.dkim.brevo.com`), the old entry (a `TXT` record under `mail._domainkey`)
coming back empty; older accounts still get that `TXT`. Each record is written with its own type,
as Brevo returns it: never write these records by hand, never build a target name yourself. A
DMARC record already in the zone is kept (there is only one per name), and the one the harness
writes stays at `p=none`, whatever Brevo suggests, until a test message has passed.

The zone can take a few minutes to publish: `email.mjs verify-domain <domain> --wait` asks Brevo
again, about half a minute apart, before saying it is not seen yet.

By hand, when the domain's zone is not one the harness writes: the account menu, **Settings**,
**Senders, Domains, IPs**, **Domains**, then **Authenticate** next to the domain, and **Authenticate
the domain yourself** (the automatic way replaces a DMARC record already there): copy each record
into the zone exactly as Brevo shows it, then click **Authenticate this email domain**. Brevo says
the records can take up to 48 hours to be seen: the same button can be clicked again.

## The account's own signature {#account-key}

Brevo may also sign a domain's mail with the ACCOUNT's own key, under the selector `mail`, beside
the domain's two `CNAME` records. A domain that does not publish that key then shows, in the
test message's `Authentication-Results`, a `dkim=permerror` with `header.s=mail`. The key is the
same on every domain of the account: `email.mjs account-key <domain>` reads it in public DNS on
the account's other verified domains, and `--publish` writes it under `mail._domainkey` of the
domain, never over another record of that name. When none of the account's other domains shows
it, the mail still passes DMARC as long as a `brevo1` or `brevo2` signature passes aligned on the
domain; Brevo's support can give the account's key.

## The sender {#sender}

A sender is an address Brevo allows to send. An address on the authenticated domain is active at
once. Another one receives a code from Brevo: the person opens that mail and confirms. Until then,
the mails from that address do not leave.

## Before you start {#prepare}

What the person needs before the first use, said once, before anything is created (`/start-hypervibe-code` reads it for the stack's list).

- **Account**: a Brevo account, approved by Brevo for sending, and one API key of it, filed once in the vault (`#keys`). Brevo sends a verification code to the account owner's device each time a key is made.
- **Payment**: none on the free plan.
- **Cost** (checked 2026-10-14, https://www.brevo.com/pricing/): free: 300 emails a day, transactional emails through the API included. The Starter plan: from 7 EUR a month.
- **Time**: about two minutes for the account's key, and one click in the person's inbox to verify their address as a sender (`#sender`). Each project then gets a sending application of its own, made by the harness and limited to sending (`#project-key`): nothing to do per project.
- **Good to know**: a key unused for 90 days is deactivated by Brevo, which mails a reminder 7 days before.
