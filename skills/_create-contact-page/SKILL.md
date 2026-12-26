---
name: _create-contact-page
description: Internal helper - creates a functional /contact page with a secured form (honeypot anti-spam, rate limiting delegated to the tRPC procedure, an anti-robot check verified on the server when the stack offers one, HTML injection protection). Detects i18n, the project's email sender, and shadcn/ui + react-hook-form deps. Invoked by /add-email or any future skill that needs to add a contact UI. Not meant to be called directly by users.
user-invocable: false
allowed-tools: Bash, Read, Write, Edit, Glob, Grep
compatibility: "Agent Skills standard (Claude Code or Codex). Requires Node.js; most workflows also use pnpm, git, and project CLIs (the forge's and the hosting provider's)."
---

# Create Contact Page - Internal helper

## Communication
- Detect the user's language from the conversation (the user's own messages, anywhere in the session - not just this invocation: a bare slash command like `/bootstrap` carries no language signal by itself). If nothing in the conversation gives a signal, fall back to the OS locale (`node -e "console.log(Intl.DateTimeFormat().resolvedOptions().locale)"`) before defaulting to English. ALWAYS reply in that language for every user-facing message: questions, progress, confirmations, summaries, errors - including any example text quoted in this skill, which is illustrative and must be translated, never sent verbatim.
- Use plain, non-technical business language. Never expose internal script names (*.mjs) or jargon; describe actions in human terms.
- When generating user-facing content for the scaffolded project (UI labels, emails, copy), write it in the user's language too.
- Show progress as a short natural-language checklist (in-progress and done states).

Creates a functional `/contact` page with a secured form (invisible honeypot anti-spam, server-side rate limiting, an anti-robot check verified on the server when the stack offers one, the sender's escaping on every user field). Invoked by `/add-email` after the user has accepted the offer to create it.

**Expected prerequisites** (normally guaranteed by the calling skill):
- The tRPC procedure `contact.send` exists (created by `add-email`, or put in place at Step 1 below when the email was set up without it)
- The `mail.ts` utility exports `sendMail` + the escape function of its sender (written with it from the sender's module)
- shadcn/ui is installed (via `/bootstrap`)

---

## Step 1 - Detect the project context

Invoke `_detect-project-root` to retrieve `PROJECT_NAME`, `WEB_DIR`, `IS_MONOREPO`, `IS_NEXTJS`.

Everything below is read in `<WEB_DIR>`, the site's folder, whatever folder the session stands in (S46: a site in `apps/web` read from the root looked like a project without email). The project's sender, through the email facade, and whether the site is localized:

```bash
EMAIL="${CLAUDE_SKILL_DIR}/../../scripts/email/email.mjs"
node "$EMAIL" which --project-dir "<WEB_DIR>"
i18n_ok=$(cd "<WEB_DIR>" && node "${CLAUDE_SKILL_DIR}/../../scripts/check-deps.mjs" i18n | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).i18n.ok)")
```

### Consequences of the detected sender

**If `which` names no `provider` and is not `ambiguous`** -> abort: the contact page depends on a functional email backend. Inform the calling skill and create nothing.

Otherwise -> continue. The React client page is **identical whatever the sender** (the escaping happens server-side in `contact.send`, not in the page). A project that holds two senders (`ambiguous`) gets the page too; only Step 2's default changes (none is proposed).

**The contact router may be missing**: `/add-email` does not write it when the email was wanted for something else, nor when the project had no rate limiting yet. When `<WEB_DIR>/src/server/api/routers/contact.ts` is not there, put it in place first, with the sender `which` named:

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/setup-email.mjs" --provider <the provider> --name "<PROJECT_NAME>" --web-dir "<WEB_DIR>" --contact-router-only
```

It writes the router and registers it in `root.ts`, nothing else. If it refuses because `rateLimitedProcedure` is missing from the project's tRPC, stop here and say so plainly: the form needs the rate limiting that `/bootstrap`'s security setup adds, and a page without its back-end would break the build.

Also read the current sender address in the site's environment (useful for Step 2): the sender's variable and its test address are in `node "$EMAIL" providers` (`senderVariable`, `testSender`, for the `provider` above):

```bash
SENDER_EMAIL_VAR="<the sender's senderVariable>"
CURRENT_SENDER=$(grep -E "^${SENDER_EMAIL_VAR}=" "<WEB_DIR>/.env" 2>/dev/null | head -1 | sed -E "s/^${SENDER_EMAIL_VAR}=//" | tr -d '"' | tr -d "'")
```

### Determine a functional default for receiving

The goal: a default that **actually works** for receiving the emails. The sender is not always a good choice (e.g. a sender's test address, its `testSender`, is NOT an inbox - emails sent there disappear silently).

The sender's account address is not always exposed -> we **ask the user directly** for the receiving address (better UX: explicit rather than guessed). A sender address that is a real inbox remains a reasonable default to propose; the sender's test address (`testSender`) never is.

---

## Step 2 - Ask for the receiving email address

**First, does the sender's domain only relay its addresses?** When a domain's mail goes through a zone host's routing of addresses, its addresses are not mailboxes: the routing forwards what they receive to another inbox. A notification sent to an address of the sending domain then goes out and comes back through that relay, which can break its DKIM signature, and the message ends up in spam. Read it for the sender's domain (`CURRENT_SENDER` after its `@`):

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/dns/dns.mjs" relay <sender's domain>
```

It reads the domain's mail servers in public DNS: no key, no vault.

- `relayed: true` -> **no default on that domain**, the sender included. Ask for the final inbox (the one the relay forwards to, often a Gmail or Outlook address), and say why in one sentence, for example: *"Your addresses at <domain> are forwarded to another inbox: sending the form's messages there through that relay can land them in spam, so tell me the inbox they finally arrive in."* If the user still gives an address of that domain, say it once more, then respect their choice.
- `relayed: false` -> the defaults below apply.
- Exit `1` (the DNS could not be read) -> ask for the receiving address with no default.

Proposed default: `$CURRENT_SENDER` when it is defined and is not the sender's test address (`testSender`); otherwise no guessed default, ask for the address.

If the current sender is the sender's test address, warn the user that receiving will not work there until they provide a real address.

Ask the user (plain language, no jargon):

> ## 📬 Which address do you want to receive the form messages at?
>
> When someone fills out your contact form, their message is sent to you by email. Tell me where you want to receive them:
>
> - **By default**: at `<DEFAULT_RECIPIENT>` (<explanation: "the sending address you just configured">)
> - **Another address**: give me another address (e.g. your personal Gmail `me@gmail.com`)
>
> Tell me *"leave the default"* or type the address you want.

### Depending on the answer

Whatever the choice, **always push** `CONTACT_RECIPIENT_EMAIL` via `_push-env-vars`: without it the form answers an error and sends nothing (the tRPC procedure never falls back on the sending address, which is not always a mailbox someone reads):

**If "leave the default"** -> `RECIPIENT = $DEFAULT_RECIPIENT`.

**If the user gives a different address** -> `RECIPIENT = <provided address>`. Quickly validate that it looks like an email (contains `@` and at least one `.` after it). If invalid, ask again.

Then in both cases:

```bash
cd "<WEB_DIR>" && node "${CLAUDE_SKILL_DIR}/../../scripts/push-env-vars.mjs" "CONTACT_RECIPIENT_EMAIL=$RECIPIENT"
```

The helper updates the local `.env` AND the site's hosting (production and preview) in a single idempotent operation. The tRPC procedure `contact.send` reads `process.env.CONTACT_RECIPIENT_EMAIL`.

**⚠️ A wrong recipient fails in silence**: senders do not validate the recipient (unlike the sender's own address, which some of them verify). No blocking, but if the address is wrong, the email disappears without an error on the site's side.

---

## Step 3 - Install the missing deps

### 3.a - react-hook-form + zod

Check in `<WEB_DIR>/package.json` which of the three is missing:

```bash
for p in react-hook-form @hookform/resolvers zod; do
  grep -q "\"$p\"" "<WEB_DIR>/package.json" || echo "MISSING $p"
done
```

Install only the missing ones, with their major pinned (this skill writes the code that calls them, `zodResolver` and the schemas). Never reinstall one that is already there: the project's own zod stays as it is.

```bash
cd <WEB_DIR> && pnpm add react-hook-form "@hookform/resolvers@^7"   # the missing ones among these two
cd <WEB_DIR> && pnpm add "zod@^4.6.7"                               # only when zod itself is missing
```

> **One zod major per project.** `/bootstrap` moves the scaffold to `zod@^4.6.7` with `@t3-oss/env-nextjs@^0.13.11` (create-t3-app still ships zod 3, which `pnpm audit --prod` reports as a high advisory). `@hookform/resolvers` 7 accepts `zod ^3.25.0 || ^4.0.0`, and the template's schemas run on both, so a project born on zod 3 keeps working: its move to zod 4 is `/security`'s business (the audit names it), never this skill's. Installing zod 3 here would bring a zod-4 project back to the vulnerable major, and a bare `pnpm add zod` on a zod-3 project would break `@t3-oss/env-nextjs` 0.12, whose peer range stops at zod 3.

### 3.b - Required shadcn/ui components

The page needs: `card`, `input`, `textarea`, `button`, `label`, `alert`. Check that each is present in `<WEB_DIR>/src/components/ui/`:

```bash
for c in card input textarea button label alert; do
  [ -f "<WEB_DIR>/src/components/ui/$c.tsx" ] || MISSING="$MISSING $c"
done
```

If `MISSING` is non-empty, install:

```bash
cd <WEB_DIR> && pnpm dlx shadcn@latest add$MISSING
```

---

## Step 4 - Copy the template (standard i18n-aware pattern)

The contact page follows the plugin's standard i18n-aware feature pattern. All the files (plain.tsx, i18n.tsx, messages-fr.json, messages-en.json) are in `templates/contact-page/` at the plugin root.

### 4.a - Choose the variant and the path

```bash
PLUGIN_ROOT="${CLAUDE_SKILL_DIR}/../.."
if [ "$i18n_ok" = "true" ]; then
  VARIANT="i18n"
  DEST="<WEB_DIR>/src/app/[locale]/contact/page.tsx"
else
  VARIANT="plain"
  DEST="<WEB_DIR>/src/app/contact/page.tsx"
fi
```

### 4.b - Copy the right template

```bash
mkdir -p "$(dirname "$DEST")"
cp "$PLUGIN_ROOT/templates/contact-page/$VARIANT.tsx" "$DEST"
```

### 4.c - If i18n is active, merge the messages

```bash
if [ "$i18n_ok" = "true" ]; then
  node "$PLUGIN_ROOT/scripts/_i18n-merge-messages.mjs" --web-dir "<WEB_DIR>" --feature contact-page
fi
```

The helper merges the `contact.*` keys into every `messages/<locale>.json` in the project. EN fallback for the locales the template does not ship (the helper warns about those locales). If other languages are present (e.g. `es.json`, `de.json`), warn the user that the translations must be completed manually.

### 4.d - The form's anti-robot check

A hidden field stops the simplest robots only, and a check made in the browser none of those that call the site's route directly. The router and the page therefore import an anti-robot check verified ON THE SERVER: `src/server/human-check.ts` and `src/components/human-check.tsx`. Which one depends on the project's stack, never on a choice made here: the check of the zone host's account when that account already serves the stack beyond its zone (it keeps the site's files, runs its clock), none otherwise (a stack chosen to keep its data in Europe would get a subprocessor outside the EU). Without a check, the form keeps its hidden field and the route its limit per address, on every stack.

Put the two files in place (the router's setup writes them too; this covers a router made earlier), and read the answer. A project whose contact page was made before this check existed gets it this way only: nothing else adds it (an update of the harness does not), so this step is also what to run again for such a project.

```bash
HC="${CLAUDE_SKILL_DIR}/../../scripts/dns/human-check.mjs"
node "$HC" install --web-dir "<WEB_DIR>"
```

- `csp` (only with a check of the stack): the check's script and frame let through the site's Content-Security-Policy. `csp.state` `written` or `current` → nothing to say; `own` → the project sets a policy of its own, never touched: pass on `csp.reason` (what to add by hand) in one sentence; `review` → pass on its `reason`.
- A file `"state": "kept"` → the person changed it by hand: it is left as it is. Say so in one sentence (it must still export `verifyHuman` and `HumanCheck`, or the build breaks).
- `offered: false` → nothing more to do here. Keep its `reason` for the final summary, in plain words (for example: *"No anti-robot check from your provider on this stack: the form keeps its invisible trap and a limit of attempts per visitor."*).
- `offered: true` → make the check at the account, for the site's addresses. The site's domain is its production address: `node "${CLAUDE_SKILL_DIR}/../../scripts/host/host.mjs" address --environment production --project-dir "<WEB_DIR>"`, plus the project's own domain when it has one (`NEXT_PUBLIC_APP_URL` or `NEXT_PUBLIC_SITE_URL` in `<WEB_DIR>/.env`, never a `localhost` address). Each address is passed WITHOUT `https://` nor a path; a domain covers its subdomains. No address at all yet (the site was never deployed) → skip this, say the check will be made at the next contact page or by running this step again once the site is online: the form works meanwhile.

```bash
node "$HC" ensure --web-dir "<WEB_DIR>" --name "<PROJECT_NAME>" --domain <the site's domain> [--domain <another one>]
```

It finds the project's check at the account, or makes it (one per project, never two), for the site's addresses only, pushes its two keys to production (the secret never shown), writes in the local `.env` the provider's published test keys instead (they pass on any address, this computer included, and the check really runs against the provider there), and writes the check's entry in the privacy registry. Read the answer by its exit code:

- `0` → ✅ the check is in place (`created` or found again; `updated` when an address was added). It works in production from the NEXT deployment, and on this computer, with the test keys, at the next start of the dev server. Previews keep no key: the check skips itself there instead of refusing anyone. **Nothing follows the site's addresses for it**: when the site's domain changes (a domain connected later, for instance), run this `ensure` again with every address of the site, or the check refuses the visitors of the new one. Say so in one sentence in the summary.
- `1` with a `procedure` → the account's key may not make the check yet (a key made before this check existed lacks one line). Read that section of the sheet at `${CLAUDE_SKILL_DIR}/../../<procedure>` and guide the person in their language: they edit the key in the provider's dashboard and add the line, its value does not change. Then run `ensure` again. Never make a second key for it. Meanwhile the form works without the check.
- `2` or `3` → the vault is closed: open it (`_ensure-vault`), then run `ensure` again.
- Any other answer → say it in plain words: the form works without the check, which can be made later by running this step again.

The check never blocks the form: without its secret it skips itself, and when its provider cannot be reached the message goes through (logged on the server). A post it refuses gets *"the anti-robot check did not pass, try again"*.

---

## Step 5 - Return to the calling skill

Do not display a clean summary (the calling skill produces its own final summary). Just confirm the path of the created page:

```
CONTACT_PAGE_CREATED: <DEST>
```

The calling skill will integrate this info into its user-facing summary.
