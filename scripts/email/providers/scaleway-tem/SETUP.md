# Scaleway Transactional Email: setting it up

What a person does by hand at Scaleway, step by step, when the module needs it. Each section is
named by an anchor the module's answers point to (`procedure`). Say the steps to the person in
their language; the names of Scaleway's menus and buttons stay as Scaleway writes them.

## What is particular to this provider

- It is the **European stack's own account**: the key the harness already holds for the site, the
  database and the storage (vault item `SCALEWAY`) is the one that manages the sending domains and
  makes the projects' keys. No other account, no other key to file, and no postal address to give
  beyond the one the account already has for its billing.
- It **sends only from a verified domain** (SPF and DKIM in place): there is no test address. A
  project without a domain of its own sends through another service.
- Everything lives in the **Paris region** (`fr-par`), the only one the service has; the data is
  hosted and processed in the European Union.
- A **project's key** is an application of the project's own, allowed to send and nothing else, on
  the project's own Scaleway Project (`#project-key`).
- A **plan is a Project's**, and a Project needs one before its first sending domain. The harness
  chooses the pay-as-you-go one, Essential, for a project's own Project that has none, and says so;
  it never changes a plan in place (`#offer`).
- A Scaleway key **cannot be renewed in place**: a key that leaked is replaced by a new one, and the
  older one revoked as soon as the site runs with it.
- A sending domain is never deleted, it is **revoked**, in the console or by the API: its mail stops
  leaving at once. The harness never does it without the person's word (`/delete-project` keeps it).

## The account's key {#keys}

The account's key is the stack's own: `/start-hypervibe-code` makes it once, with every line the stack's modules
need, this one's included (`scripts/host/providers/scaleway/make-key.mjs`, or the recipe by hand of
the host's sheet, `scripts/host/providers/scaleway/SETUP.md#key`). Nothing more is filed for email.
A key Scaleway refuses (expired, deleted) is made again by the same script with `--renew`, which
tries it first and keeps the vault's until the new one works
(`scripts/host/providers/scaleway/SETUP.md#key-renew`): without `--renew` it stops on a vault that
holds a key already.

## The line the key needs {#rights}

The account's key needs, beside the lines of the stack, the permission set
**`TransactionalEmailFullAccess`** on all the Projects of the organisation, beside the two it
already holds for the site's host on the organisation, **`IAMManager`** (to make each project's
sending application, its policy and its key) and **`ProjectManager`** (to find or make the
project's own Project, where its sending domain lives). A key made by `/start-hypervibe-code`
from the 3.5.0 final on has it. A key made before does not, and `email.mjs status --provider
scaleway-tem` says it in `missing`, with `refresh`: the harness adds it, the person signing in as
at the start (the key never gives itself rights, decision of the author of 27/11/2026):

```bash
node "<the plugin's root>/scripts/host/providers/scaleway/make-key.mjs" --refresh-rules
```

Scaleway's sign-in opens in the browser; once the person is signed in, the policies of the key the
vault holds are given the stack's lines of today, no key is made, nothing changes in the vault, and
the sign-in's own key is deleted. Exit 0: done, `email.mjs status --provider scaleway-tem` again.
Exit 4: the vault holds no Scaleway key (make it with `/start-hypervibe-code`). Exit 1: its `reason` says why, and
the recipe by hand below remains. By hand, adding it changes nothing of the key's value either, and
nothing goes into the vault again:

1. Open **https://console.scaleway.com/iam/policies** (IAM, Policies) and open the policy
   `hypervibe-ressources` (the one `/start-hypervibe-code` made, attached to the application `hypervibe`).
2. Edit its rule on **All Projects** (the rule whose scope is the organisation's Projects):
   **Edit permission sets**, then, under **Transactional Email**, tick
   **TransactionalEmailFullAccess**.
3. **Validate**, then **Save**.

A key made by hand for a person rather than an application carries that person's rights: the
harness cannot read them, and the line is checked at the first gesture that needs it (a refusal
names this section).

## A project's key {#project-key}

The harness makes it through Scaleway's API (`email.mjs project-key`), with the account's key, in
three pieces named after the project:

- an application `hypervibe-<project>-mail`;
- a policy of the same name, which gives that application **`TransactionalEmailEmailApiCreate`**
  (sending through the API) on the project's own Project (`hypervibe-<project>`) and nowhere else;
- an API key of that application. The project holds its secret and the Project's identifier
  (`SCALEWAY_TEM_SECRET_KEY`, `SCALEWAY_TEM_PROJECT_ID`, in `.env` and at the site's host); Scaleway
  shows the secret once, and it goes straight there.

What it cannot do, said to the person in plain words: read or change the domains, the other
Projects, the site, the database, the storage or the account. A leak of the project's environment
lets someone send mail from the project's own domains, and nothing more.

The key expires where the organisation caps the life of its keys (a year for a new organisation:
Settings, Organization security). Before that day, `/rotate-secret` gives the project a new key.

To see it at Scaleway: **https://console.scaleway.com/iam/applications**, the application
`hypervibe-<project>-mail`, its **API keys** tab. Revoking it by hand (only when the harness cannot):
the key's menu, **Delete**; the application and its policy can then be deleted too. The project
cannot send until it receives a new key. A Scaleway key cannot be renewed in place: a key that
leaked is replaced (`rotate-project-key`), then the older one is revoked.

## The plan of a Project {#offer}

At Scaleway a Transactional Email plan belongs to a **Project**, not to the account, and the harness
gives each project a Scaleway Project of its own (`hypervibe-<project>`). A Project that never set a
sending domain up has **no plan**: Scaleway then refuses to create a domain in it (a 403 whose
message says "No active offer subscription"). The account's key has its rights: a plan is what is
missing, and `#rights` is not the section to follow.

What the harness does, at a project's first sending domain (`email.mjs add-domain`), before it
creates the domain:

- it reads the Project's plan. One in place, **Essential** or **Scale**, is left exactly as it is;
- a Project that has none is given **Essential**, once, through Scaleway's API, and the answer says
  it (`offer`: its `name`, `chosen: true`, and `includedMonthlyEmails`). Say it to the person in one
  plain line: the email service is turned on for this project, on the pay-as-you-go plan, with 300
  emails a month included.

What Essential is, as Scaleway's API and documentation told it on 02/12/2026: pay as you go, **no
commitment** (it can be left the day it is taken), 300 emails a month included in the Project's
subscription, then 0.25 EUR per 1,000 (before tax), up to 5 sending domains in the Project. The
harness never chooses Scale (a fixed monthly price and a 30-day commitment): that is the person's
decision, in the console (**Transactional Email**, the **Plans** tab, **Manage your plan**,
**Select plan**).

When Scaleway does not let the harness choose the plan (the answer's `reason` is `offer`, and it
points here), the person chooses it once, by hand:

1. Open **https://console.scaleway.com/transactional-email/domains** and select the project's
   Project, `hypervibe-<project>`, in the Project selector at the top of the console.
2. Click **Select a plan**, select **Essential**, then **Choose a plan and add a domain**.
3. The console goes on to the domain: **Add a domain external to Scaleway**, enter the project's
   sending domain, **Validate domain name**. Stop there: the harness writes the records.
4. Run `email.mjs add-domain <domain>` again: the harness finds the domain (it is never created
   twice) and goes on with its records.

## A sending domain {#domain}

The harness adds the domain through the API, in the project's own Project (given its plan first when
it has none, `#offer`), writes the records Scaleway asks for where the domain's zone lives (at its
registrar on the European stack), and asks Scaleway to check them. A domain just created can take a
few seconds to be listed: the harness reads it back several times before it says anything, and an
answer saying it is still not listed only asks to run the same command again a moment later.
Scaleway asks for:

- an `SPF` record, a `TXT` at the domain (`v=spf1 include:_spf.scw-tem.cloud -all` when read on
  26/11/2026). A domain that already has an SPF keeps ONE: the two are merged, never written side by
  side (and Scaleway does not follow an include inside an include);
- a `DKIM` record, a `TXT` under `<an identifier>._domainkey.<domain>`, its value given by Scaleway;
- a `DMARC` record under `_dmarc.<domain>`, written at `p=none` whatever Scaleway suggests, until a
  test message has passed;
- an `MX` record pointing at Scaleway's blackhole, for a domain that receives no mail of its own.
  The harness writes it only where the name holds no MX: a domain that receives mail (a mailbox at
  its registrar, for instance) keeps its own, untouched.

Never write these records by hand when the harness can, never build a value yourself. By hand, when
the domain's zone is not one the harness writes: **https://console.scaleway.com/transactional-email/domains**,
the domain, its **DNS verification** tab: copy each record exactly as Scaleway shows it, then click
**Check DNS records** (or `email.mjs verify-domain <domain> --wait`). A zone can take a few minutes,
sometimes an hour, to publish; Scaleway mails the result of a check.

The automatic configuration Scaleway offers serves a domain whose DNS is at Scaleway only: the
harness does not use it.

## When the project is deleted {#delete}

`/delete-project` revokes the project's sending key, and with its last key the application
`hypervibe-<project>-mail` and its policy. The sending domain stays, as every sender's does
(decision D2): revoking it stops every mail sent from it, so it is the person's gesture, in the
console (**https://console.scaleway.com/transactional-email/domains**, the domain, **Revoke**).
While the domain is there, the project's Scaleway Project `hypervibe-<project>` holds it, and the
other modules leave that Project in place, saying so.

## The sender {#sender}

Scaleway validates a sender by its domain: any address on a checked domain can send. There is
nothing more to validate per address, and no test address.

## The clock's alerts {#alerts}

The shared clock can send its alerts through this service (27/11/2026). `email.mjs alert-channel
--provider scaleway-tem` proposes an address on each checked domain, with the Project it sends from
(`fields`); the person confirms the address and the recipient, and the clock keeps them with the
description of how to send. The clock then holds the stack account's secret key, under
`SCALEWAY_TEM_ALERT_KEY`, put there from the vault by the clock's setup, as it holds another
service's account key: a key that opens the whole Scaleway account, kept among the clock's secrets.
A domain must be checked first: without one, the alerts go through another service.

## Before you start {#prepare}

What the person needs before the first use, said once, before anything is created (`/start-hypervibe-code` reads it for the stack's list).

- **Account**: the Scaleway account of the stack, and its key, already in the vault (`#keys`). Nothing more to open.
- **Payment**: the payment method the Scaleway account already has; nothing more.
- **Cost** (checked 2026-11-26, https://www.scaleway.com/en/pricing/managed-services/): the Essential plan, which the harness chooses for a project's own Scaleway Project at its first sending domain (`#offer`): pay as you go, no commitment, 300 emails a month included in that Project's subscription (as Scaleway's API answered on 2026-12-02), then 0.25 EUR per 1,000 (before tax). The Scale plan, chosen in the console for a Project, never by the harness: 100,000 emails included, a dedicated address, a 30-day commitment.
- **Time**: nothing for the account. For each project: its domain added and its records written by the harness, then the zone's publication, a few minutes to an hour.
