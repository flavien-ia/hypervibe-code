---
name: new-email-address
description: "Create a new receiving address on a domain already connected via /add-domain (e.g. support@mydomain.com), forwarded by the zone host's mail routing to an existing mailbox. Takes the destination as an argument when /add-domain calls it."
compatibility: "Agent Skills standard (Claude Code or Codex). Requires Node.js; most workflows also use pnpm, git, and project CLIs (the forge's and the hosting provider's)."
---

# New Email Address - Create a receiving address

You add a receiving email address (for example `support@mydomain.com`) on a domain already connected via `/add-domain`. The zone host's mail routing forwards its messages to an existing mailbox (Gmail, Outlook, etc.): no real mailbox is created, just transparent forwarding. Everything goes through the zone's facade, which reads its key from the vault itself and reads back what it changes.

## Communication
- Detect the user's language from the conversation (the user's own messages, anywhere in the session - not just this invocation: a bare slash command like `/bootstrap` carries no language signal by itself). If nothing in the conversation gives a signal, fall back to the OS locale (`node -e "console.log(Intl.DateTimeFormat().resolvedOptions().locale)"`) before defaulting to English. ALWAYS reply in that language for every user-facing message: questions, progress, confirmations, summaries, errors - including any example text quoted in this skill, which is illustrative and must be translated, never sent verbatim.
- Use plain, non-technical business language. Never expose internal script names (*.mjs) or jargon; describe actions in human terms.
- When generating user-facing content for the scaffolded project (UI labels, emails, copy), write it in the user's language too.
- Show progress as a short natural-language checklist (in-progress and done states).

**Optional argument**: you may receive a destination address as an argument (e.g. `you@example.com`), typically when the skill is called from `/add-domain`. In that case, do not ask for the destination again.

---

## Rules of use

- **The source of truth.** For each piece of data, say which tool holds the reference and read it there, never in a copy and never from memory. When that tool cannot be reached, say so and stop instead of answering from elsewhere.
- **A result with its proof.** Announce a result with what proves it: where it was read, when, and the figure or the line itself. Never say that something is done or checked without it.

## Step 1 - Preflight

Invoke the internal skill `_detect-project-root` to retrieve `PROJECT_NAME`, `WEB_DIR`. No need to check `IS_NEXTJS` - this skill can run independently of the framework (it does not touch the code, only the domain's mail routing).

```bash
DNS="${CLAUDE_SKILL_DIR}/../../scripts/dns/dns.mjs"
node "$DNS" status
```

- **`delegates: "registrar"`** -> this stack has no zone host, so nothing here can route an address to a mailbox. **Stop here, and say why at once**, never after the next questions:

  > On your stack, your domain's DNS stays at your registrar, and nothing in it forwards an address to a mailbox. To receive mail at `contact@<your domain>`, you open a mailbox at a mail provider: your registrar's own mail offer as a rule (many include one with the domain, or sell one), or a European mailbox provider. Many registrars also offer a simple mail redirection, in the domain's settings. Tell me which you choose and I guide you; sending from your site is not concerned (`/add-email` handles it).

  The `#mail` section of the sheet `status` names in `setup` says the same, with the records a mailbox asks for (they are added by hand at the registrar). Do none of the steps below.
- `signedIn: true` and `missing` empty -> go on. Keep `displayName` (the zone host's name, for the messages).
- `signedIn: true` with rights in `missing` -> the key lacks them: follow its `procedure` (a section of the zone host's setup sheet) with the user, then run it again.
- `signedIn: false` -> read its `reason`: a closed vault, open it (`_ensure-vault`) and run it again; no key, route to `/start-hypervibe-code`:

  > I need your <zone host> account connected to your computer to manage email addresses. That is not done yet.
  >
  > Run **`/start-hypervibe-code`** - it connects it in 2 guided minutes. Then run `/new-email-address` again and I will pick up here.

---

## Step 2 - Identify the domain

Look in `<WEB_DIR>/CLAUDE.md` (and at the project root) for the "Custom domain" section that contains `The production domain is \`<domain>\``. Store it in `<domain>`.

**If not found**:

> On which domain do you want to add a new email address? (e.g. `mydomain.com`)

Wait for the answer.

---

## Step 3 - Check the domain's zone

```bash
DNS="${CLAUDE_SKILL_DIR}/../../scripts/dns/dns.mjs"
node "$DNS" zone <domain>
```

**If `zone` is `null`** -> clear error:

> I cannot find `<domain>` among the zones of your <zone host> account. You first need to connect it with `/add-domain` (which moves its nameservers and creates its zone). Once that is done, run `/new-email-address` again.

Abort. An exit other than 0 is a read that failed: say it (its `error`), never "no zone", and stop.

**If `zone.name` is not `<domain>` itself** (a name under another domain, `app.mydomain.com` under `mydomain.com`: the domain a site at a subdomain records in its CLAUDE.md): that name has no mail routing of its own, and every gesture below would change the routing of `<zone.name>`, for every address there. Say it, and offer the address at `<zone.name>` instead; without the user's yes to that, stop. (The zone's facade refuses those gestures on such a name anyway.)

---

## Step 4 - Make sure the mail routing is enabled

The routing takes the domain's mail servers (MX) for itself: it cannot share them with a mail provider (the zone host's documentation says so). On a domain that already receives its mail elsewhere (Google Workspace, Microsoft 365, the registrar's own mail...), enabling it would cut those mailboxes off. The dns facade checks the zone's mail servers first, enables only when none belongs to another provider, and reads the settings back:

```bash
DNS="${CLAUDE_SKILL_DIR}/../../scripts/dns/dns.mjs"
node "$DNS" forwarding enable <domain>
```

- **Exit 0** (`enabled: true`): the routing is on (`already: true` if it was). On a first activation the zone host adds its own MX and SPF records. Go on.
- **Exit 1 with `reason: "elsewhere"`** (`foreignMx`): the domain receives its mail at another provider. **Stop here**: tell the user, in plain words, that their mailboxes there would stop receiving, and that the address is better created with that provider (most of them offer aliases). Replacing those mailboxes with forwarding is a change of mail provider, not this skill's to make.
- **Exit 1** otherwise: the zone host refused, or the settings do not read back as enabled (`error`, in its own words): say it, and stop. Never announce an activation that did not read back. When the answer names a `procedure` (the key may not enable it by itself), read that section of the plugin's file to the user: a one-time activation by hand, then run this step again.
- **Exit 2 / 3**: open the vault (`_ensure-vault`). **Exit 7**: the zone host's key is not set up: run `/start-hypervibe-code`.

---

## Step 5 - Ask for the alias prefix

> Which address do you want to create? Just give the **prefix** (the part before the `@`), I will complete it with `@<domain>`.
>
> Examples: `support`, `hello`, `info`, `contact`, `hi`, `me`

Wait for the answer, store it in `<prefix>`. Validate basically (letters, digits, hyphens, underscore, dot - no space or special character).

**Special case: catch-all.** If the user answers `*` or "all", the address becomes the domain's catch-all: it forwards `anything@<domain>` that no other address names to the destination (Step 8). Propose it if the user mentions "all emails" or "catch-all".

---

## Step 6 - Determine the destination address

### 6.a - If an argument was passed (call from /add-domain)

Use the argument directly as `<dest>` and move on to Step 7.

### 6.b - Otherwise: list the account's destinations

```bash
DNS="${CLAUDE_SKILL_DIR}/../../scripts/dns/dns.mjs"
node "$DNS" destinations
```

`destinations` lists each mailbox the routing may forward to, with `verified` (its owner clicked the link the zone host sent).

- **No verified destination** -> ask:
  > Which mailbox do you want to forward `<prefix>@<domain>` to? (e.g. `youremail@gmail.com`)

- **A single verified destination** -> propose:
  > I see you already have `<email>` configured as a destination. Shall I forward `<prefix>@<domain>` to it?
  >
  > (or give me another address if you prefer)

- **Several verified destinations** -> menu:
  > You already have several destinations configured. Which one should `<prefix>@<domain>` forward to?
  >
  > 1. `<email1>`
  > 2. `<email2>`
  > …
  > N. A new address

Store it in `<dest>`.

---

## Step 7 - Make sure the destination is verified

```bash
DNS="${CLAUDE_SKILL_DIR}/../../scripts/dns/dns.mjs"
node "$DNS" destinations --add <dest>
```

It finds the destination, or adds it, and reads it back: `destination.verified`.

**If `verified: true`** -> move on to Step 8.

**Otherwise (a new destination, or one never confirmed)**: the zone host has just sent it a verification email.

> 📬 <zone host> has just sent a verification email to `<dest>`. Go click the link in that email (remember to check the spam folder), then tell me "done" so I can continue.

**Wait for the user's explicit confirmation**, then read it again (`node "$DNS" destinations`): only `verified: true` lets you go on. Still unverified: say so (the link may not have been clicked, or the email went to spam), and wait again. A rule toward an unverified destination would forward nothing: the facade refuses it anyway.

---

## Step 8 - Create the forwarding rule

### An address (exact prefix)

```bash
DNS="${CLAUDE_SKILL_DIR}/../../scripts/dns/dns.mjs"
node "$DNS" forwarding add <domain> --from <prefix>@<domain> --to <dest>
```

It creates the rule, or finds it already there, and reads it back (`rule`, with its `id`). Exit 1 with an `error`: the address already forwards elsewhere (`rule` names where: ask the user whether to change it, and if so remove that rule first with `node "$DNS" remove-route <domain> <its id>`, a confirmed gesture), or the destination is not verified (back to Step 7), or the zone host refused (its words). Never announce a rule that did not read back.

### The catch-all (if the user asked for `*`)

```bash
DNS="${CLAUDE_SKILL_DIR}/../../scripts/dns/dns.mjs"
node "$DNS" forwarding catch-all <domain> --to <dest>
```

Read back: `catchAll.to` is `<dest>`. An error says why, in the zone host's words.

---

## Step 8 (bis) - Declare the email relay

Every message sent to this address travels through the zone host before reaching the destination mailbox. Content, sender, recipient: that is a processing of personal data, and no other step declares it. The zone host's module words its entry in the registry of subprocessors, and the facade writes it only while the zone host's routing carries the domain's mail, which this address has just set up:

```bash
DNS="${CLAUDE_SKILL_DIR}/../../scripts/dns/dns.mjs"
node "$DNS" subprocessor --apply --domain <domain>
```

Read back: `applied: true`. `applied: false` comes with its `reason` (the domain's mail does not go through the zone host's routing): say it, nothing was written.

Run it from the project root when this address belongs to a project that has a privacy policy. If you are not in that project right now, do not go hunting for it: `/rgpd-audit` sees the relay on its own and updates the page. The zone host's entry is flagged `manuallyDeclared`: DNS and mail routing leave no trace in the repository, so the RGPD audit never suggests removing the entry.

## Step 9 - Confirm + test

> ✅ **Address created!** Emails sent to **`<prefix>@<domain>`** will be forwarded to **`<dest>`**.
>
> **Test it right now:** send an email (from an address other than `<dest>`) to `<prefix>@<domain>`. You should receive it in the `<dest>` mailbox within a few seconds.
>
> **If nothing arrives after a few minutes**: check your spam folder, then tell me: I read the domain's rules again (`node "$DNS" forwarding rules <domain>`) to see whether this one is enabled.

**If the user wants to add another address right away**, propose:

> Do you want to create another address on `<domain>`? Just tell me the prefix and I will start over (I keep `<dest>` as the default destination).

If yes -> loop back to Step 5 (we skip steps 1-4 which are already OK).


---

## Resource manifest (always)

Every cloud resource this skill creates or adopts is recorded in the project resource manifest (`.hypervibe/resources.json`, versioned with the code) - it is what `/save-project` and `/delete-project` read first, instead of guessing resources by name. Run the recording right after the resource exists; it is idempotent, silent on success, and stores identifiers only (never secrets). Full reference: the `_track-resource` skill.

Record the routing rule (its `id` is in the answer of Step 8):

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/manifest/manifest.mjs" add --project-dir "<project-root>" \
  --kind email-route --name "<address@domain>" --id "<the rule's id>" --field zone=<apex-domain> --added-by new-email-address
```

The catch-all has no rule, so no `id`: record it as the catch-all, which `/delete-project` and `/save-project` then read on its own entry (recorded by its address alone, it was looked for among the rules and always said gone, while it still took every unnamed address of the domain):

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/manifest/manifest.mjs" add --project-dir "<project-root>" \
  --kind email-route --name "*@<domain>" --field zone=<domain> --field catchAll=true --added-by new-email-address
```
