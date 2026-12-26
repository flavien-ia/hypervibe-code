---
name: add-auth
description: Add NextAuth (Auth.js) authentication to an existing T3 project. One structured question decides the mode - admin (fixed login in env vars) or users (DB-backed email+password with signup, signin, account page, delete account, and optional forgot-password if email is configured). OAuth providers (Google, GitHub) are offered as optional add-ons AFTER the user-credentials baseline, never as a replacement. This skill is an orchestrator - it delegates the actual implementation to `_setup-auth-admin` or `_setup-auth-users` depending on the chosen mode.
argument-hint: "[mode: admin | users]"
compatibility: "Agent Skills standard (Claude Code or Codex). Requires Node.js; most workflows also use pnpm, git, and project CLIs (the forge's and the hosting provider's)."
---

# Add Auth - Orchestrator

## Communication
- Detect the user's language from the conversation (the user's own messages, anywhere in the session - not just this invocation: a bare slash command like `/bootstrap` carries no language signal by itself). If nothing in the conversation gives a signal, fall back to the OS locale (`node -e "console.log(Intl.DateTimeFormat().resolvedOptions().locale)"`) before defaulting to English. ALWAYS reply in that language for every user-facing message: questions, progress, confirmations, summaries, errors - including any example text quoted in this skill, which is illustrative and must be translated, never sent verbatim.
- Use plain, non-technical business language. Never expose internal script names (*.mjs) or jargon; describe actions in human terms.
- When generating user-facing content for the scaffolded project (UI labels, emails, copy), write it in the user's language too.
- Show progress as a short natural-language checklist (in-progress and done states).

Lightweight orchestrator. Detects the current state via the `// hypervibe:auth-modes <list>` marker at the top of `src/server/auth.ts`, proposes a contextual menu based on what is already installed, and delegates to the right sub-skill (`_setup-auth-admin` / `_setup-auth-users`) for fresh installs. For UPGRADES (adding the second mode when one already exists), Claude drives the contextual editing of `auth.ts` itself - see the UPGRADE Section.

---

## Rules of use

- **The source of truth.** For each piece of data, say which tool holds the reference and read it there, never in a copy and never from memory. When that tool cannot be reached, say so and stop instead of answering from elsewhere.
- **A result with its proof.** Announce a result with what proves it: where it was read, when, and the figure or the line itself. Never say that something is done or checked without it.

## Step 0 - Detect the current state and contextual menu

Read the marker in `src/server/auth.ts`:

```bash
if [ -f "<WEB_DIR>/src/server/auth.ts" ]; then
  grep -E "^// hypervibe:auth-modes" "<WEB_DIR>/src/server/auth.ts" | head -1
fi
```

Parse:
- No file OR no marker → `existing_modes = []`
- `// hypervibe:auth-modes admin` → `["admin"]`
- `// hypervibe:auth-modes users` → `["users"]`
- `// hypervibe:auth-modes admin, users` → `["admin","users"]`
- `auth.ts` present WITHOUT marker → `["unknown"]`

### Case `[]` → fresh install

No menu. Skip to **Step 1**.

### Case `["admin"]` → menu

> ## 🔐 The admin login is already in place
> *(when `node "${CLAUDE_SKILL_DIR}/../../scripts/admin-password.mjs" status --project-dir "<WEB_DIR>"` answers `access: "sealed"`, say first: "nobody has chosen its password for the live site yet: its admin space online is closed to everyone until you do", and word choice 2 "Choose the admin password")*
> 1. **Also add a signup system for my users** (both coexist)
> 2. **Change the admin password**
> 3. **Start over from scratch** (deletes auth.ts/password.ts/route.ts + AUTH_SECRET/ADMIN_* first)
> 4. **Something else**

| Choice | Action |
|---|---|
| 1 | UPGRADE Section - Case A. |
| 2 | The gesture of `_setup-auth-admin`, Step 3: the person chooses the new password themselves, in the masked window (`node "${CLAUDE_SKILL_DIR}/../../scripts/admin-password.mjs" choose --project-dir "<WEB_DIR>" --lang <LANG>`), typed twice, hidden. Only its hash is pushed (`ADMIN_PASSWORD_HASH_PROD`): nothing is generated, nothing is written in a file. Say what the window is for and wait for their yes, read the answer as that step says; the new password works once the site is deployed again. |
| 3 | List the files to delete manually, then ask to re-run. |
| 4 | Ask for clarification. |

### Case `["users"]` → menu

> ## 🔐 User signup is already in place
> 1. **Also add a separate admin login**
> 2. **Add a Google sign-in**
> 3. **Add a GitHub sign-in**
> 4. **Enable password reset** (forgot-password - only if email is configured)
> 5. **Start over from scratch**
> 6. **Something else**

| Choice | Action |
|---|---|
| 1 | UPGRADE Section - Case B. |
| 2 | Invoke `add-google-auth`. |
| 3 | Invoke `add-github-auth`. |
| 4 | `_check-deps email` ; `ok` AND `wired` (the sender's key AND its code, `src/server/mail.ts`, both in place): UPGRADE Section - Case C. `ok` without `wired` (the key came with the project, the code not yet: the reset router would import a `~/server/mail` that does not exist, and the build would break): `/add-email` first, then come back. Otherwise point to `/add-email`. |
| 5 | List the files to delete (auth.ts, password.ts, auth router, /signin /signup /dashboard /account pages, NextAuth tables in the DB). |
| 6 | Ask for clarification. |

### Case `["admin","users"]` → menu

> ## 🔐 You have BOTH modes (admin + users)
> 1. **Change the admin password** (same as admin case choice 2)
> 2. **Add Google** (same as users case choice 2)
> 3. **Add GitHub** (same as users case choice 3)
> 4. **Enable password reset** (same as users case choice 4)
> 5. **Uninstall a mode** - destructive, ask for explicit confirmation and guide manually
> 6. **Something else**

### Case `["unknown"]` → pre-existing auth not recognized

> ⚠️ You already have a `src/server/auth.ts` but I do not recognize its origin (no hypervibe marker). Three options: (1) you tell me what you want to do and I guide you manually; (2) you confirm that I can overwrite and start over; (3) we stop.

---

## Step 1 - Choose the mode (fresh install only)

If called from `/bootstrap`, the mode is already chosen → skip to Step 2. If standalone with an explicit arg (`admin` / `users`), use it. Otherwise AskUserQuestion:

> **What type of authentication does your project need?**
> - **Just a protected admin interface** (only you log in - content management, site admin)
> - **A system for your users** (visitors create an account and sign in)

→ `auth_mode = admin-credentials` or `user-credentials`.

**Why is email+pwd the baseline when there are users?** It is the only 0-config system that works everywhere. OAuth (Google, GitHub) is a convenience added on top, never a replacement.

---

## Step 2 - Prerequisites (fresh install only)

Invoke `_detect-project-root` → `PROJECT_NAME`, `WEB_DIR`, `IS_MONOREPO`, `IS_NEXTJS`. Abort if not Next.js.

If `auth_mode = user-credentials`: `_check-deps db` → if `db_ok = false`, propose `/add-db` then re-check.

---

## Step 3 - Delegate to the sub-skill (fresh install)

- `auth_mode = admin-credentials` → invoke `_setup-auth-admin` with `WEB_DIR`, `IS_MONOREPO`, `PROJECT_NAME`, and `FROM_BOOTSTRAP` when this skill was called from `/bootstrap` (the production password is then chosen at the very end of `/bootstrap`, with the person back at the keyboard).
- `auth_mode = user-credentials` → invoke `_setup-auth-users`.

The sub-skill handles the script + UserMenu (users mode) + CLAUDE.md + summary. When it hands control back, you are done - the orchestrator has nothing to add.

---

## UPGRADE Section - Add a mode (Claude drives, no script)

No script - the risk of corrupting the existing `auth.ts` is too high. Claude reads the existing file, reads the reference templates in `${CLAUDE_SKILL_DIR}/../../templates/auth/`, and patches contextually. Check `pnpm tsc --noEmit` at the end to validate.

**Where the pages go**: under `src/app/`, or under `src/app/[locale]/` when that folder exists (a multilingual site, `/add-i18n`): at the root they would answer 404 there. The API route `src/app/api/auth/[...nextauth]/route.ts` always stays at the root. Before creating a page, look for one that already answers its address, on either side and inside the route groups (`(name)/`); if there is one, stop and ask, never write a second.

> **Template paths in this section are relative to the PLUGIN ROOT, not to this skill's folder.** Always resolve them through `${CLAUDE_SKILL_DIR}/../../templates/…`, exactly as written below. Dropping that prefix makes the path resolve inside `skills/add-auth/`, where no `templates/` folder exists, and the read fails with "No such file or directory".

### Case A - Add `users` on top of an existing `admin`

Reference templates: `${CLAUDE_SKILL_DIR}/../../templates/auth/users/{auth.ts, password.ts, schema-additions.ts, schema-additions-reset-tokens.ts, auth-router*.ts, route.ts}`.

Steps (all driven by Claude):

1. `_check-deps db` (DB required) ; `_check-deps email` (optional for reset: the reset only when it answers `ok` AND `wired`; `ok` without `wired`, no reset now, and `/add-email` first if the user wants one).
2. **Build the hybrid `auth.ts`**: marker → `// hypervibe:auth-modes admin, users`. Import `DrizzleAdapter`, schema tables, `eq`, `db`. Module augmentation `Session.user.id`. The provider and its hybrid `authorize()`: the ones written below, "The hybrid `authorize()`", whole (the limit on sign-in attempts FIRST, before both paths: the `TooManyAttempts` class and its two lines, as both templates write them, never in the API route, whose 429 freezes the sign-in form). Import `accountKey` with `clientIp` from `~/lib/client-ip`. `pages: { signIn: "/signin" }`: a visitor sent to sign in is a user, the admin space sends its own to `/admin/signin`. Keep `isAdmin()`. Add jwt/session callbacks: the users template's ones, with its account check (the session ends when the account is gone or its password changed after sign-in), the admin let through before that read (`if (token.id === "admin") return token;`: the admin has no row in the database, and the check would end its session at once).
3. **Extend `password.ts`**: add `hashPassword()` (from the users template). Keep `getAdminPasswordHash` + `verifyPassword`.
4. **Patch schema.ts** - like `setup-auth-users.mjs` does in the `patchSchema` step: add the missing imports (`text, integer, primaryKey, index, timestamp` pg-core, `sql` drizzle-orm, `AdapterAccount` type next-auth/adapters), append the 4 NextAuth tables (+ `password_reset_tokens` if the email check said `ok` and `wired`).
5. **`pnpm db:push`**, after `node "${CLAUDE_SKILL_DIR}/../../scripts/db/schema-drift.mjs"` from `<WEB_DIR>` (read-only): `--force` only on exit `0`; on exit `3` stop and show the user what the push would delete.
6. **Patch trpc.ts** - add `protectedProcedure` (and `rateLimitedProcedure` if missing). Take inspiration from the `setup-auth-users.mjs` `addProtectedProcedure` step.
7. **Create `src/server/api/routers/auth.ts`**: without email (or `ok` without `wired`), from `auth-router.ts`; with email (`ok` and `wired`), the reset router the project's sender ships (its module, by role): `node "${CLAUDE_SKILL_DIR}/../../scripts/email/email.mjs" template auth-reset-router --project-dir <WEB_DIR> --write`. Its email (the subject and the two bodies, marked in the file) is written in French: when the project's pages are in another language, translate those three strings into it, the link variables left as they are.
8. **Register in `root.ts`**: import + `auth: authRouter,`.
9. **Create `src/app/api/auth/[...nextauth]/route.ts`** from the template (admin and users are identical).
10. **Create the 4 users pages**, in the folder said above: signin (with `FORGOT_PASSWORD_LINK` substituted), signup, dashboard, account (+ forgot/reset if email_ok), each from `${CLAUDE_SKILL_DIR}/../../templates/auth-<signin|signup|dashboard|account|forgot-password|reset-password>/plain.tsx`. On a multilingual site, from `i18n.tsx` in the same folder and under `src/app/[locale]/`, then its texts added to each language, page by page: `node "${CLAUDE_SKILL_DIR}/../../scripts/_i18n-merge-messages.mjs" --web-dir <WEB_DIR> --feature auth-<name>`.
11. **Patch `layout.tsx`** for the user-menu (best-effort, like `_setup-auth-users` Step 2).
12. **Update CLAUDE.md** - add the users sections in addition to the admin sections already present.
13. **`pnpm tsc --noEmit`** - check that it compiles.
14. **Summary**: "User signup has been added on top of the admin login. The admin login keeps working and has priority in the authorize callback."

### Case B - Add `admin` on top of an existing `users`

Reference templates: `${CLAUDE_SKILL_DIR}/../../templates/auth/admin/{auth.ts, password.ts}` (for the snippets to integrate), and `templates/auth/admin/pages/` (written by the script of step 4c).

1. **Hash the DEV password and push it**: `H=$(printf '%s' "Admin1234!" | node "<path>/hash-password.mjs") && [ -n "$H" ] && printf 'ADMIN_USERNAME=admin\nADMIN_PASSWORD_HASH_DEV=%s\n' "$H" | node "<path>/push-env-vars.mjs" --target=all --stdin`.
2. **The PROD access: sealed first, then chosen by its owner**: `node "<path>/admin-password.mjs" seal --project-dir <app folder>` pushes `ADMIN_PASSWORD_HASH_PROD` as a hash that no password opens, so the admin path exists online and nobody can use it yet. Once the steps below are done, run the gesture of `_setup-auth-admin`, Step 3 (`admin-password.mjs choose`): the person chooses the password in the masked window, typed twice, hidden. Nothing is generated, nothing is written in a file. Never `hash-password.mjs --generate` here: it prints the password where you read it.
3. **Extend `password.ts`** - add `getAdminPasswordHash()` from the admin template. Keep `hashPassword` + `verifyPassword`.
4. **Patch `auth.ts`**: marker → `// hypervibe:auth-modes admin, users`. Import `getAdminPasswordHash` from `~/lib/password`. In `authorize()`, after the limit on sign-in attempts (its first lines, kept as they are) and BEFORE the DB lookup, add the admin path, and a `username` field to the provider's `credentials`: the result is "The hybrid `authorize()`" below. The admin's sign-in page sends `username`, the users' one sends `email`: an `authorize()` that reads `email` alone never lets the administrator in. Keep what the project added to its own (a second factor, a check of the account). Add `export async function isAdmin() { return (await auth())?.user?.id === "admin"; }`. In the `jwt` callback, let the admin through before the account check of the users template (`if (token.id === "admin") return token;` right after the sign-in branch): the admin has no row in the database, and the check would end its session at once.
4b. **The admin gate**: `node "${CLAUDE_SKILL_DIR}/../../scripts/admin-gate.mjs" --web-dir <WEB_DIR>`. It writes `src/server/require-admin.ts`, the check every admin page calls on its first line, and the middleware in front of `/admin` (`src/middleware.ts`, or `src/proxy.ts` from Next.js 16), never over a middleware the project already has: with `"status":"existing"` in its last line, merge by hand when that is safe or tell the person, as `_setup-auth-admin` says; with `"status":"skipped"`, no middleware was written, and its `reason` (`next-auth-4`, `custom-cookie`) says why, in one sentence, as `_setup-auth-admin` says too. Every admin page created later starts with `await requireAdmin()`: a check in a layout alone lets the page's content leave with its redirect.
4c. **The admin pages**: nothing else creates them, and without `/admin/signin` nobody can enter the admin space. Run `node "${CLAUDE_SKILL_DIR}/../../scripts/admin-pages.mjs" --web-dir <WEB_DIR>`: it writes `admin/signin`, the `admin/(protected)/` group with its first page and its sign-out button, in the folder said above, never over a page that exists. Exit `1` with `taken`: a page already answers `/admin` or `/admin/signin` (each `file` is named), nothing was written; show it to the person, then create only what is missing, from the same templates.
5. **Update CLAUDE.md** - add the admin section (the conventions of `_setup-auth-admin` Step 2, its "Admin structure" line included) in addition to the users sections.
6. **`pnpm tsc --noEmit`** - check.
7. **Summary**: the admin signs in at `/admin/signin` with the username `admin`, the users at `/signin` with their email. On this computer the admin password is `Admin1234!`. For the live site, the one its owner chose in the masked window (or, when none was chosen yet: the admin space online stays closed to everyone until they say "I choose my admin password"). Never the password itself, and no file holds it.

### The hybrid `authorize()` (cases A and B)

The `credentials` of the provider name the three fields: `username` (`type: "text"`), `email` (`type: "email"`), `password` (`type: "password"`). `import { findAccountByEmail } from "~/server/account-email";`: it finds the account however its address is typed; when the project has no such file, `node "${CLAUDE_SKILL_DIR}/../../scripts/_account-email.mjs" --web-dir <WEB_DIR>` writes it.

```ts
      async authorize(credentials, request) {
        const ip = clientIp(request.headers);
        if (ip && !checkRateLimit(`login:${ip}`).allowed) throw new TooManyAttempts();

        // The admin's page sends `username`, the users' page sends `email`.
        const username = credentials?.username as string | undefined;
        const email = credentials?.email as string | undefined;
        const password = credentials?.password as string | undefined;
        const login = username ?? email;
        if (!login || !password) return null;
        const adminName = process.env.ADMIN_USERNAME ?? "admin";
        const asAdmin = login === adminName;
        // The account's own count, whatever address asks.
        if (!checkRateLimit(accountKey(request.headers, "login:account:", asAdmin ? "admin" : login)).allowed) throw new TooManyAttempts();

        if (asAdmin) {
          const ok = await verifyPassword(password, getAdminPasswordHash());
          return ok ? { id: "admin", name: "Admin" } : null;
        }
        // A name typed on the admin's page never opens a user's account.
        if (!email) return null;

        const user = await findAccountByEmail(email);
        if (!user?.passwordHash) return null;
        const ok = await verifyPassword(password, user.passwordHash);
        return ok ? { id: user.id, email: user.email, name: user.name, image: user.image } : null;
      },
```

### Case C - Enable password reset on an existing `users` (email already OK: `ok` and `wired`)

1. **The `passwordChangedAt` column**: if the `users` table of schema.ts has none (a project made before this version), add it from `${CLAUDE_SKILL_DIR}/../../templates/auth/users/schema-additions.ts` (the reset router writes it, and the build fails without it), and the account check of the `jwt` callback from `${CLAUDE_SKILL_DIR}/../../templates/auth/users/auth.ts` if `src/server/auth.ts` lacks it.
1b. **Append `password_reset_tokens`** to schema.ts from `${CLAUDE_SKILL_DIR}/../../templates/auth/users/schema-additions-reset-tokens.ts`.
2. **`pnpm db:push`**.
3. **Replace `src/server/api/routers/auth.ts`** with the reset router the project's sender ships: `node "${CLAUDE_SKILL_DIR}/../../scripts/email/email.mjs" template auth-reset-router --project-dir <WEB_DIR> --write --replace` (the sender is the project's, read by the facade). Its email is in French: translate it as in point 7 of Case A when the project's pages are in another language.
3b. **The account found by its address**: the new router keeps the addresses in lower case, so a sign-in that still compares them to the letter would refuse someone who types a capital. In `src/server/auth.ts`, `authorize()` reads the account with `findAccountByEmail(email)` (`~/server/account-email`, written with the router) instead of its own search on `users.email`, and the adapter's `getUserByEmail` is that function, as in the users template. The accounts already there are neither renamed nor merged: that function finds them.
4. **Create `/forgot-password/page.tsx` and `/reset-password/page.tsx`** from the templates, as in point 10 of Case A (under `src/app/[locale]/`, with their texts merged, on a multilingual site).
5. **Patch signin.tsx**: replace `<span></span>` (placeholder for `FORGOT_PASSWORD_LINK`) with the `<Link href="/forgot-password" ...>Forgot password?</Link>`.
6. **Update CLAUDE.md** - add the reset mention.
7. **`pnpm tsc --noEmit`** + summary.
