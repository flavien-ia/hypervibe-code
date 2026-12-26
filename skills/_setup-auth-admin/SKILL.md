---
name: _setup-auth-admin
description: Internal helper - sets up NextAuth in admin-credentials mode (fixed login via env vars, no DB, no OAuth). Invoked by add-auth when the user chose the "admin-only interface" option. Installs NextAuth core, configures the CredentialsProvider with a single hardcoded admin, sets the dev password hash, seals the production access until its owner chooses a password in the masked window, adds rate limiting on login, and pushes env vars. Not meant to be invoked directly by users.
user-invocable: false
allowed-tools: Bash, Read, Write, Edit, Glob, Grep
compatibility: "Agent Skills standard (Claude Code or Codex). Requires Node.js; most workflows also use pnpm, git, and project CLIs (the forge's and the hosting provider's)."
---

# Setup Auth - Admin-credentials mode

## Communication
- Detect the user's language from the conversation (the user's own messages, anywhere in the session - not just this invocation: a bare slash command like `/bootstrap` carries no language signal by itself). If nothing in the conversation gives a signal, fall back to the OS locale (`node -e "console.log(Intl.DateTimeFormat().resolvedOptions().locale)"`) before defaulting to English. ALWAYS reply in that language for every user-facing message: questions, progress, confirmations, summaries, errors - including any example text quoted in this skill, which is illustrative and must be translated, never sent verbatim.
- Use plain, non-technical business language. Never expose internal script names (*.mjs) or jargon; describe actions in human terms.
- When generating user-facing content for the scaffolded project (UI labels, emails, copy), write it in the user's language too.
- Show progress as a short natural-language checklist (in-progress and done states).

Installs NextAuth in **admin mode**: a single admin account whose credentials live in the env vars (no DB). Invoked by `add-auth` when the user chose "Just a protected admin interface".

The deterministic code (install, AUTH_SECRET generation, dev+prod hashes, scaffold `auth.ts` / `password.ts` / API route, scaffold pages `/admin/signin` + `/admin` (protected route group, every page checked by `requireAdmin()`), the middleware in front of the admin space, push env vars) lives in `scripts/setup-auth-admin.mjs`. This SKILL only handles the pre-flight (passed by `add-auth`), the script invocation, and the post-script communication (CLAUDE.md, then the production password its owner chooses in the masked window: never generated, never in a file, never in the conversation).

**Input variables** (passed by `add-auth`): `WEB_DIR`, `IS_MONOREPO`, `PROJECT_NAME`, and `FROM_BOOTSTRAP` when `add-auth` itself was called from `/bootstrap`.

⚠️ **Fresh install only** - the script refuses if `src/server/auth.ts` already exists. The "add admin on top of existing users-credentials" case is driven by Claude from `add-auth` Step 0, NOT by this skill.

---

## Step 1 - Run the script

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/setup-auth-admin.mjs" \
  --name "<PROJECT_NAME>" \
  --web-dir "<WEB_DIR>"
```

The script chains 12 sub-steps: preflight, install next-auth@beta, AUTH_SECRET generation, dev hash (`Admin1234!`) + a sealed production hash (one that no password opens: nobody has a production password until its owner chooses one, Step 3), write `src/lib/password.ts`, write `src/server/auth.ts` (marker `// hypervibe:auth-modes admin`; its `authorize()` limits sign-in attempts, 5 per address in 15 minutes, and a refusal reaches the form as `code: "too_many_attempts"`), write the API route (NextAuth's own handlers: a route that answered a refusal itself froze the sign-in form, 3.4.23), name the password window's file in `.gitignore` (`.env.admin-password`: the window of Step 3 opens after the site's last deployment, and the line must leave with the commit of the sign-in, never in a commit of its own afterwards), write admin pages (`src/server/require-admin.ts`, `src/app/admin/signin/page.tsx` + `src/app/admin/(protected)/{layout,page}.tsx` - on a multilingual site, all of them under `src/app/[locale]/admin/`, like the site's other pages; route group that isolates the check from the signin to avoid the redirect loop; the page calls `requireAdmin()` on its first line, the layout checks too), write the admin gate's middleware (`src/middleware.ts`, or `src/proxy.ts` from Next.js 16: a request for an admin page without a session cookie goes to the sign-in page before anything renders; never written over a middleware the project already has), push env vars (AUTH_SECRET, ADMIN_USERNAME, ADMIN_PASSWORD_HASH_DEV, ADMIN_PASSWORD_HASH_PROD, target=all), then give the sign-in the site's address where the site's host does not tell it by itself (`AUTH_URL` at the host, for production only, with the address read at the host: `scripts/_auth-url.mjs`; nothing is written on a host that does, the default stack among them).

**Why every page checks for itself**: Next.js renders a layout and its page at the same time. When the layout alone checked, its redirect of a visitor without a session (307) left with the page's content already rendered, readable with a plain `curl` (found on 26/10/2026 in production, on sites built with this skill). The middleware is a first barrier, never the only one: a cookie is not a proof, it only lets the request through to `requireAdmin()`.

### During execution

The script prints live:
- `▸ <step>` when it starts each sub-step
- `✅ <result>` at the end
- `⚠️ <warning>` (notably if `src/lib/rate-limit.ts` is absent - bootstrap is supposed to create it; the warning is non-blocking but the TS build will fail as long as `rate-limit.ts` does not exist)
- At the end, a structured **handoff banner**
- On the last line on success, a parseable JSON object:
  ```json
  {"success":true,"authMode":"admin","adminAccess":"sealed","signInAddress":"not-needed","adminGate":{"status":"written","file":"src/middleware.ts","next":15},"pages":["src/server/require-admin.ts","src/app/admin/signin/page.tsx","..."],"envVars":["AUTH_SECRET","ADMIN_USERNAME","ADMIN_PASSWORD_HASH_DEV","ADMIN_PASSWORD_HASH_PROD"]}
  ```

There is no production password at this point (`adminAccess: "sealed"`): the script generates none and writes none anywhere. The admin space online answers "wrong password" to everything until its owner chooses a password in the masked window (Step 3).

### On success

Mark the step ✅, capture `adminGate` and `signInAddress` from the JSON, and move on to Step 2.

**`signInAddress`** says whether the sign-in will know the site's address online. Without it, the sign-in library answers an error 500 to every sign-in in production: the site is online and nobody can sign in. `not-needed`: the site's host tells the sign-in by itself, nothing was written. `written` or `present`: `AUTH_URL` is at the host for production, and the next deployment reads it. `no-address`: the site was never put online, so it has no address to be given yet; where the harness's own command puts the site online (`publish.mjs`), it gives the address by itself before the next publication; where a push deploys, run `node "${CLAUDE_SKILL_DIR}/../../scripts/_auth-url.mjs" --write --project-dir "<WEB_DIR>"` after the first deployment, then deploy again. `unknown-host` or `failed`: the warning above gives the gesture, to do before the site goes online. **Never write `AUTH_URL` in `.env`** (in development the library trusts the request, and the variable would send every local sign-in to the site online), and never set `AUTH_TRUST_HOST` nor `trustHost`: the address is the one read at the host, never one a request's headers say.

**`adminGate.status` is `existing`**: the project already had a middleware (next-intl, routing by host name...), named in `adminGate.file`, and the script left it as it was. Read it. When the gate fits in without changing what it already does (the cookie check of `${CLAUDE_SKILL_DIR}/../../templates/auth/admin/middleware.ts` first, for the admin paths only, then the existing logic, and its `matcher` extended to `/admin` and `/admin/((?!signin).*)`), merge it in. On a multilingual site the check covers `/admin/...` and `/<locale>/admin/...` alike, the sign-in page excepted in both, and runs before the languages' own routing, whose `matcher` already takes those paths. Otherwise leave the file untouched and tell the person, in one plain sentence, that the first barrier is missing and what to add, the pages being protected by `requireAdmin()` all the same. Never replace their file. With `present`, the gate was already there; with `written`, nothing to do. **`adminGate.status` is `skipped`**: no middleware was written, and `adminGate.reason` says why: `next-auth-4` (a next-auth older than 5) or `custom-cookie` (a configuration that renames the session cookie). The barrier looks for the session cookie of Auth.js 5: there, it would send the administrator back to sign-in forever. Say it in one plain sentence; the pages are protected by `requireAdmin()` all the same.

### On failure

1. Read the error just above the handoff banner.
2. Identify the failed step (`❌ Failed at: <step>`). The name maps 1:1 to a function in the script - open `setup-auth-admin.mjs` and look at the function.
3. Diagnose:
   - `preflight` failed → usually `src/server/auth.ts` already exists (re-config), or a page already answers `/admin/signin` or `/admin` (under `src/app/` or `src/app/[locale]/`, a route group included; the message names it), or `src/server/require-admin.ts` already exists → go back to the Step 0 menu of `add-auth`. Or `package.json` missing / no Next.js.
   - `installNextAuth` failed → pnpm / network error → retry manually.
   - `hashPasswords` failed → often `hash-password.mjs` not found (sibling script absent) or Node too old. Diagnose with `node "${CLAUDE_SKILL_DIR}/../../scripts/hash-password.mjs" --help`.
   - `writeAuthTs` / `writePasswordTs` / `writeApiRoute` / `writeAdminPages` / `writeAdminGate` failed → filesystem permission (rare) or missing template.
   - `pushEnvVars` failed → all the code is in place, only the env vars did not land → run the command the error message gives: it pushes them again from `.env` without showing them. Their values are in no output, so never look for them there.
4. Continue the remaining steps manually.

---

## Step 2 - Update CLAUDE.md

Invoke `_update-claude-md` with:

- `stack`: `- **Auth**: NextAuth v5 (admin mode - single account via env vars)`
- `conventions`:
  - `- Auth admin: \`await isAdmin()\` from \`~/server/auth\` to check access. Session via \`await auth()\`.`
  - `- **Admin structure**: the pages to protect live in the route group \`src/app/admin/(protected)/\`, and every \`page.tsx\` there starts with \`await requireAdmin()\` (from \`~/server/require-admin\`) before reading any data: the check of the group's \`layout.tsx\` is not enough (the layout's redirect carries the page's content, Next.js rendering both at the same time). A page that needs interactivity stays a server page that calls \`requireAdmin()\` and renders a client component kept in its own file. Every \`"use server"\` action starts with \`if (!(await isAdmin())) return;\` (the sign-in action alone excepted: it is public by nature, and limited in attempts). The middleware (\`src/middleware.ts\`, \`src/proxy.ts\` from Next.js 16) sends a visitor without a session cookie to the sign-in page: a first barrier, never the only one. \`src/app/admin/signin/page.tsx\` stays outside the group to avoid the redirect loop. NEVER add a check in \`app/admin/layout.tsx\` (this layout also wraps signin → infinite loop).`
  - only on a multilingual site (`src/app/[locale]/` exists): `- **Admin pages and languages**: the admin space lives under \`src/app/[locale]/admin/\` (read every \`src/app/admin/\` above as that folder), its texts stay in one language, and only \`src/app/api/\` stays at the root.`
- `custom`:
  - heading: `## Changing the admin password in production`
  - body:
    ```
    Admin auth uses `ADMIN_PASSWORD_HASH_DEV` (dev) and `ADMIN_PASSWORD_HASH_PROD` (prod), selected via NODE_ENV.
    The production password is chosen by its owner, in the masked window, never in the conversation and never generated: `node "<path>/scripts/admin-password.mjs" choose --project-dir <app folder> --lang <the user's language>`. The window asks for it twice, hidden (at least 12 characters); the script pushes only its hash and leaves nothing readable on the computer. It works once the site is deployed again. Say what the window is for before opening it, and wait for the user's yes.
    `node "<path>/scripts/admin-password.mjs" status --project-dir <app folder>` tells where the access stands: `sealed` (nobody has a password yet: the admin space online is closed to everyone until one is chosen), `chosen`, or `unknown` (this computer's `.env` holds no hash).
    If the password may have leaked while its owner is away: `node "<path>/scripts/admin-password.mjs" seal --project-dir <app folder>` closes the admin space until they choose a new one.
    ```
- `env-vars`:
  - `- \`AUTH_SECRET\` - NextAuth session secret`
  - `- \`ADMIN_USERNAME\` - admin login name (default: admin)`
  - `- \`ADMIN_PASSWORD_HASH_DEV\` - scrypt hash of the dev admin password (Admin1234!)`
  - `- \`ADMIN_PASSWORD_HASH_PROD\` - scrypt hash of the prod admin password its owner chose (a sealed hash, which no password opens, until they have)`
  - only when `signInAddress` is `written` or `present`: `- \`AUTH_URL\` - the site's address, for the sign-in: at the host only, for production only, never in .env. Without it every sign-in online answers an error 500. /add-domain keeps it in step with the site's address; \`node "<path>/scripts/_auth-url.mjs" --check --project-dir <app folder>\` reads whether the sign-in answers online`

---

## Step 3 - The production password, chosen by its owner

The site's admin space online is **sealed**: nobody has a password for it, not even you. Its owner chooses one in the masked window, where they type it twice, hidden; only its hash goes to the project and its hosting, and nothing readable stays on the computer. No password is ever generated for them, and none is written in a file.

**Called from `/bootstrap`** (`FROM_BOOTSTRAP`): do nothing here and skip to Step 4. The site is being built without anyone at the keyboard; `/bootstrap` runs this same gesture at its very end, in "Actions that only the user can do".

**Otherwise** (the person is here):

1. Say what is about to happen, in their language, and wait for their yes:

   > One last thing only you can do: **choose your admin password for the live site**. A small window will open; you type the password you want (at least 12 characters), twice, hidden. I never see it. Have your password manager open: the password is stored nowhere else. Ready?

2. Open the window. The command waits for as long as the window is open: give it a long timeout (ten minutes), never run it in the background.

   ```bash
   node "${CLAUDE_SKILL_DIR}/../../scripts/admin-password.mjs" choose --project-dir "<WEB_DIR>" --lang <LANG>
   ```

3. Read its answer (one JSON object, never the password nor its hash):
   - **Exit `0`, `access: "chosen"`**: the hash is in the project and at its hosting. `activeAfter: "next-deployment"`: the site online reads it when it is next deployed. A site that is not online yet needs nothing more. A site already online: say so, and offer to put it online again now, the way `/rotate-secret` does at its Step 7 (how the project goes online is asked first, `publish.mjs --check`: that script itself where the host builds the site, which waits too; the host's facade where the site is linked to its repository; an empty commit pushed where the repository's automation deploys it; the guardrail asks, then `wait-deploy.mjs` where the script did not already wait). `signin`, when present, is the sign-in page to give.

     Once the site is online again, **read that the sign-in answers before saying it works** (the script that put it online already did where its answer carries `signIn`; otherwise):

     ```bash
     node "${CLAUDE_SKILL_DIR}/../../scripts/_auth-url.mjs" --check --project-dir "<WEB_DIR>"
     ```

     `ok: true`: the sign-in answers online. `ok: false`: nobody can sign in on the site online, whatever the password (`reason: "configuration"` is the sign-in refusing what the host gives it, `"other-address"` is it sending people back to another address than the site's): do what `next` says, then check again. Never tell the person their password works while this read fails.
   - **`reason: "closed"`**: the window was closed without a password, and nothing was changed. With `access: "sealed"`, say it plainly, never as an error: *"Your admin space online stays closed to everyone, you included, until you choose a password. Whenever you are ready, tell me 'I choose my admin password' and I open the window again."* With `access: "chosen"`, the password they already had still works.
   - **`reason: "may-not-publish"`**: this person may not publish to production on this project: their administrator chooses the password, or gives them that right.
   - **`reason: "too-short"`**: open the window again (it refuses a short password itself).
   - **`reason: "push-failed"`**: run the command the `error` gives, which pushes the hash again from `.env` without showing it.
   - **`reason: "stage-left"`**: a file could not be removed; `error` names it. Ask the person to delete it by hand, then open the window again.

**Never ask for the production password, never offer to generate one, never type one in a command.** If the person writes it in the conversation anyway, say so plainly and have them choose another in the window: a password written in a conversation is kept in its history.

---

## Step 4 - Summary for the user

Display (adapted to what Step 3 did):

> ## ✅ Your admin interface is ready
>
> You are the only one who can sign in.
>
> **Locally (on your computer during development)**:
> - Username: `admin`
> - Password: `Admin1234!`
>
> **In production (on your live site)**: username `admin`, and the password you chose in the window. *(or, when none was chosen yet: "no password yet: the admin space online stays closed to everyone until you choose one. Tell me 'I choose my admin password' whenever you want.")*
>
> **Two passwords, one per place**: `Admin1234!` opens the site on your computer only, the one you chose opens the site online only.
>
> **How to use it**: go to `/admin/signin` and sign in. You will be redirected to `/admin`, your admin space (which for now just contains a welcome message and a sign-out button). Ask me whenever you want *"add an admin page to manage X"* - I will create the pages directly in the right folder (`src/app/admin/(protected)/...`), each one checking on its own that it is you before showing anything.

Called from `/bootstrap`, leave the production lines out: `/bootstrap` says them at its end.

If the script reported warnings (e.g. `rate-limit.ts` absent), mention it here.
