# Resend: setting it up

What a person does by hand at Resend, step by step, when the module needs it. Each section is
named by an anchor the module's answers point to (`procedure`). Say the steps to the person in
their language; the names of Resend's buttons stay as Resend writes them.

## What is particular to this provider

- The **account's key** has full access: it manages the domains and makes the projects' keys. It
  stays in the vault, never in a project.
- A **project's key** is made by the harness through Resend's API: it can only send, and only from
  the project's domain (decision D1). Its value is shown once, and goes straight into the
  project's environment.
- `onboarding@resend.dev` sends at once, but only to the Resend account's owner: real mail leaves
  from an address on a verified domain.
- Resend keeps the mails in the region chosen when the domain is added: the harness asks for
  `eu-west-1` (Ireland).

## The account's key {#keys}

The key is filed once in the vault, item `RESEND`, field `api_key`. Show the person:

1. Go to **https://resend.com/api-keys** and click **Create API Key**.
2. Name it (for example `Claude Code`).
3. Choose **Full access** for the permission: this key manages domains and makes the projects'
   keys. A key with "Sending access" cannot.
4. Click **Add**, and copy the key: Resend shows it only once.
5. A window is going to open: paste the key there (the input is masked; it never appears in the
   conversation).

```bash
node "$LAUNCH" add --lang <LANG> --name RESEND --service Resend --fields "api_key:secret"
```

A key refused later (wrong, or deleted at Resend) is made again the same way: the window replaces
the old value.

## A project's key {#project-key}

The harness makes it through the API (`email.mjs project-key`), with the account's key: a key
named after the project, with "Sending access", limited to the project's domain once that domain
is at Resend. Nothing to do by hand.

To see a project's key at Resend: **https://resend.com/api-keys** lists it under the project's
name. Resend shows neither its permission nor its domain in its API; the dashboard does.

Revoking it by hand (only when the harness cannot): on the same page, the key's menu, **Delete**.
The project then cannot send until it receives a new key.

## A sending domain {#domain}

The harness adds the domain through the API, writes the records Resend asks for into the domain's
zone, and asks Resend to check them. Resend asks for:

- under `send.<domain>`, an `MX` record (the return path of bounced mails) and a `TXT` record (SPF);
- under `resend._domainkey.<domain>`, a `TXT` record (DKIM).

By hand, when the domain's zone is not one the harness writes: **https://resend.com/domains**, the
domain, and copy each record into the zone exactly as Resend shows it. Then click **Verify DNS
Records**. A zone can take a few minutes, sometimes an hour, to publish.

## The sender {#sender}

Resend validates a sender by its domain: any address on a verified domain can send. There is
nothing more to validate per address.

## Before you start {#prepare}

What the person needs before the first use, said once, before anything is created (`/start-hypervibe-code` reads it for the stack's list).

- **Account**: a Resend account (the free plan is enough), and one API key of it, filed once in the vault (`#keys`).
- **Payment**: none.
- **Cost** (checked 2026-10-14, https://resend.com/pricing): free: 3,000 emails a month and 100 a day, 3 sending domains; the sending stops at the limit. The Pro plan: 20 USD a month.
- **Time**: about a minute for the key. Each project then gets a key of its own, made by the harness and limited to sending (`#project-key`).
