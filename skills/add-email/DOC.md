# /add-email

Enables **sending transactional emails** from your app, through a sender such as Brevo, Resend or Scaleway Transactional Email. When none is chosen yet, Hypervibe Code offers Brevo first; Resend stays available, for those who prefer signing in with GitHub. On the European stack, a project that has a domain of its own is offered Scaleway's sending first, Brevo staying available. For contact forms, confirmations, notifications, welcome emails, etc.

## When to use it

- You want to add a **contact form** to your site
- You want to send automatic emails to your users (sign-up confirmation, forgotten password, event notification)
- You want to send emails from your own domain (`contact@mysite.com`) rather than from a test address

## Which sender?

The skill first looks at what the project already uses, and never switches senders in silence:

- **The project already sends** (its key or its package is there): it keeps it, and the skill offers to set the sending address, the recipient or the contact page.
- **Your organisation chose a sender**: that one, and the skill says so.
- **On the European stack, a project with a domain of its own** (an address such as `contact@mysite.com`): the skill **proposes** Scaleway Transactional Email first, on the Scaleway account the stack already uses (no other account to open, no postal address to give), and Brevo for whoever prefers it. A project without a domain sends through Brevo, as before: Scaleway sends only from a verified domain. When the project's domain is added, the service is turned on for the project on Scaleway's pay-as-you-go plan (Essential): 300 emails a month are included, with no commitment, and the skill tells you so.
- **Nothing is chosen yet**: the skill **proposes** a sender with its reason (for example: each project gets a key of its own there, one that can only send), and you confirm or choose another.
- **The project holds the keys of two senders** and nothing settles between them: you are asked.

{{callout:info|A key of its own for each project}}
A project never receives your sending account's key: it would open the whole account to anyone who reads the project's environment, and revoking it would cut all your projects at once. Each project gets **its own key**. At a sender that can limit a key to sending (Resend, for example), Hypervibe makes it and files it without ever showing it. At Brevo, that key is a sending application of the project, made by Hypervibe, which can only send: it opens neither the contacts nor the campaigns nor the account. At Scaleway, it is an application of the project's own, allowed to send from the project's own Scaleway Project and nothing else. A project set up with an earlier version, which still holds a Brevo API key, is offered the move at the next `/add-email`, without a break in its mail. If Brevo ever refuses to make the application, the key is made by you in its dashboard, once the person who manages the account has accepted it in writing, and pasted in a masked window.
{{/callout}}

## How it works

1. **The sender**: as above. If the project already sends, a menu offers to change the sending address, the recipient, create a `/contact` page, or redo everything, without switching senders.

2. **The sender's account**: its account key, kept in your vault, serves Hypervibe (making the project's key, reading your quotas) and never goes into a project. If it is missing, the skill guides you to create it and file it.

3. **The code**: the sender's SDK when its code needs one (Brevo's needs none), a `src/server/mail.ts` file with a `sendMail()` function and its safeguards (including the escaping Brevo requires, since it silently interprets any `{{` in an email), and, when the email is meant for a contact form and the project already has its rate limiting, a `contact` tRPC router for the form (anti-spam, rate limiting, field sanitisation); otherwise the contact page adds it later.

4. **The project's own key**: made by Hypervibe, or created by you depending on the sender (see the box above), filed in the project's environment (`.env` and the site's host), never shown.

5. **The privacy policy**: the sender joins your site's list of processors.

6. **An address at your domain (optional)**: Hypervibe declares your domain at the sender, publishes in its zone the records the sender asks for (never a second SPF, a second DMARC nor a second DKIM key, which would make both invalid; an observation DMARC when the domain has none, and the one the sender asks for set at observation too, `p=none`), waits until the sender says the domain is verified (never before), sets the sending address, sends you a test message to check how it is signed, then limits the project's key to that domain. If the domain's DNS is managed elsewhere, the records are given to you, one by one, to add by hand.

7. **Contact page (optional)**: a complete `/contact` form (Name, Email, Message, react-hook-form + zod, responsive). It asks where the messages should arrive, preferably a real inbox rather than an address your domain only forwards elsewhere (that relay can send them to spam): if you insist on such an address, it says so once more, then keeps it.

## What it creates for you

- **The project's own sending key** (never your account's), in `.env` and at the site's host
- The sender's SDK, `src/server/mail.ts` with `sendMail()` and its escaping, a `contact` tRPC router (for a contact form)
- The sending variables the sender declares (`RESEND_FROM_EMAIL` at Resend, `BREVO_SENDER_EMAIL` and `BREVO_SENDER_NAME` at Brevo, `SCALEWAY_TEM_FROM_EMAIL` and `SCALEWAY_TEM_FROM_NAME` at Scaleway)
- The sending service's own rules (at Brevo, the silent templating trap), in the rule block the plugin keeps in your project's `CLAUDE.md`, and keeps up to date
- If you want: your **domain verified at the sender**, its records in the zone, recorded in the project's manifest
- If you want: a complete, working **`/contact` page**

## Prerequisites

- The project must be Next.js with tRPC (typically initialised by `/bootstrap`)
- An account at the sender, its key kept in the **vault** (`/add-email` guides you if it is missing)
- For an address at your own domain: the domain connected (`/add-domain`), or its DNS managed elsewhere (the records are then given to you)

## Tips

{{callout:warning|Resend - test address = only you receive the emails}}
As long as no domain is verified, the sending address is Resend's test address (`onboarding@resend.dev`). With it, **emails can only go to YOUR own address** (the one of your Resend account). Perfect to check that everything works, not to write to your users: for that, an address at your domain (Hypervibe offers it at the end of the skill).
{{/callout}}

{{callout:warning|Brevo - an active sender}}
At Brevo, the sending address (`BREVO_SENDER_EMAIL`) must be an **active sender**. Hypervibe creates it through Brevo's API when your account does not have it, and reads its state: on a domain Brevo has authenticated, it is active right away; otherwise Brevo sends a confirmation message to that address, to open once. Without an active sender, emails fail silently: Brevo accepts the request but does not deliver.
{{/callout}}

{{callout:warning|Scaleway sends only from a verified domain}}
Scaleway Transactional Email has no test address: the project sends from an address at its domain once Scaleway has checked its records (SPF, DKIM). Hypervibe writes them where the domain's DNS lives, and never adds Scaleway's MX beside the domain's own when it already receives mail.
{{/callout}}

{{callout:tip|Free plans}}
As read on 14 October 2026: on Resend's free plan, 3,000 emails a month and 100 a day; on Brevo's, 300 emails a day. As read on 26 November 2026: on Scaleway's Essential plan, 300 emails a month free, then 0.25 EUR per 1,000. More than enough to start with. Plans change: `/add-email` gives a sender's current figures, dated, and `/quotas` tells you where you stand.
{{/callout}}

{{callout:warning|Projects set up before version 3.4.16}}
They may hold your sending account's key itself. Re-run `/add-email` in each of them: it notices it and gives the project its own key. Once every project has its own, renew your account's key in the sender's dashboard and store the new one in your vault: Hypervibe also puts it back on the shared clock, which keeps a copy of the account's key to send your quota alerts. The old copies of the account's key (in `.env` files, at the host, in recordings) then stop working.
{{/callout}}

{{callout:info|Switching senders}}
To move from one sender to the other: delete `src/server/mail.ts` and `src/server/api/routers/contact.ts`, run `/add-email` again and choose the other one. The project gets a key of its own there; the one it had at the former sender is revoked afterwards (Claude does it through the email facade, and only for a key the project's manifest attributes to it).
{{/callout}}
