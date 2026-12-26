---
name: _check-deps
description: Internal helper to check project dependencies (DB, email, etc.) with robust heuristics that don't fall for T3 bootstrap placeholders or localhost defaults. Delegates to bundled scripts/check-deps.mjs. Returns JSON. Triggered by add-auth, add-backup-db, and any skill that needs to verify a real cloud dependency is wired up. Not meant to be invoked directly by users.
user-invocable: false
allowed-tools: Bash
compatibility: "Agent Skills standard (Claude Code or Codex). Requires Node.js; most workflows also use pnpm, git, and project CLIs (the forge's and the hosting provider's)."
---

# Check Deps - Internal helper

## Communication
- Detect the user's language from the conversation (the user's own messages, anywhere in the session - not just this invocation: a bare slash command like `/bootstrap` carries no language signal by itself). If nothing in the conversation gives a signal, fall back to the OS locale (`node -e "console.log(Intl.DateTimeFormat().resolvedOptions().locale)"`) before defaulting to English. ALWAYS reply in that language for every user-facing message: questions, progress, confirmations, summaries, errors - including any example text quoted in this skill, which is illustrative and must be translated, never sent verbatim.
- Use plain, non-technical business language. Never expose internal script names (*.mjs) or jargon; describe actions in human terms.
- When generating user-facing content for the scaffolded project (UI labels, emails, copy), write it in the user's language too.
- Show progress as a short natural-language checklist (in-progress and done states).

Check if a project has real cloud dependencies wired up (not just T3 defaults / placeholders). Delegates to a bundled Node script - never reimplement the checks inline.

## Env files read

The script reads the project's env files through the harness's one reader, with Next.js precedence (a later file overrides an earlier one):

1. `.env`
2. `.env.development`
3. `.env.development.local`
4. `.env.local`

At the project's root first, then in `apps/web/` (the monorepo layout, where the site lives and its `.env.local` is written): a value in `apps/web/` wins over the root's. So a var set in **any** of these files is detected, critical since some projects keep their keys in `.env.local` only.

`DATABASE_URL` apart: the `db` check reads it in the database facade's own order, the one every database command uses (the process environment, then `.env` before `.env.local` in the project's folder, then the same two in `apps/web/`, then in up to four parent folders; the first found wins). This check and the commands that reach the database never judge two different connections.

## Invocation

From the project root :

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/check-deps.mjs" <check1> [<check2> ...] [--web-dir <dir>] [--include-host]
```

Output : JSON on stdout. Exit code is always 0 - parse the JSON to get per-check `ok` + `reason`. Run with no check named, the script prints its usage, the list of the checks it supports, and exits 1.

### Flag `--web-dir <dir>`

The site's folder, when it is not the current one: the `email` check looks there (and in its `apps/web/`) for the project's sender and its mail layer. The other checks read from the current folder. Defaults to `.`.

### Flag `--include-host`

Opt-in : reads the `production` variables at the site's host, through its facade, and **merges them on top of the local vars** (the host wins on conflict; a secret the host never gives back never hides a local value). Useful for checks like "is production correctly configured?" (e.g., `/security`, `/clean`).

Prerequisites : a site recorded for the project in its manifest, or linked in its folder (the `host` check below says so), and a sign-in at the host (`node "${CLAUDE_SKILL_DIR}/../../scripts/host/host.mjs" status`).

Cost : ~2 seconds of network call. Only use it when the host's values matter.

If `--include-host` is passed, the JSON output includes a `_meta` key with :
- `sources: ["local", "host-production"]` if the read succeeded, otherwise `["local"]` only
- `hostPull` : `{ ok, reason, keys, unreadable }`, where `keys` lists the **names** of the vars read at the host (never the values - no secret leak in the output) and `unreadable` the names of the secrets the host never gives back

Whatever the checks requested, `_meta.sharedClock` is present when this machine holds a working copy of the shared clock. `stale: true` means that copy holds an older version of the clock's code than this plugin, which happens after a manual install of the plugin: say it once, in one sentence, with the remedy in `hint`. Never redeploy from here.

## Supported checks

### `db` - real cloud DB wired up

`ok: true` if and only if :
1. `DATABASE_URL` is found, in the database facade's order (see "Env files read"; with `--include-host`, the host's production value comes first when it was read)
2. Its value matches NONE of the disqualifying patterns (case-insensitive) :
   - `@localhost:` (points to local)
   - `@127.0.0.1:` (same)
   - `placeholder` (the word, wherever it is)
   - `//postgres:postgres@` (typical T3/Docker default pair)
   - `YOUR_DB` (marker from `.env.example`)
   - `^file:` (local SQLite, not a cloud DB)
3. A `drizzle.config.ts` or `.js` exists at the root, in `apps/web/`, or in `packages/db/`

Fields returned : `{ ok, reason, host?, drizzleConfig? }`.

### `email` - the project's sender, and its mail layer

Asks the email facade which sender the project uses (`email.mjs which`: its key's variable or its package, at the root or in `apps/web`), then whether that sender's key (the variable its module names) is in the project's environment and is not a placeholder (empty, `placeholder`, `your_api_key`, `xxx...`, a prefix followed by `your`), and whether the project's mail layer is written (`src/server/mail.ts`). `ok` says the key, `wired` the code: a key with no mail layer is not a project that sends. Two senders and nothing chosen: `ambiguous`, never a choice made in silence.

Fields returned : `{ ok, provider, how, ambiguous, candidates, wired, reason }` (`proposed` too, when the project has no sender yet).

### `auth` - NextAuth / auth lib installed & configured

`ok: true` if :
1. An auth file exists at one of these locations (at the root level OR prefixed by `apps/web/`) : `src/server/auth.ts`, `src/server/auth/index.ts`, `src/server/auth.config.ts`, `src/lib/auth.ts`, `src/lib/auth/index.ts`, `src/auth.ts`, `src/auth/index.ts`, `src/app/auth.ts`, `auth.ts`, `auth.config.ts`
2. A secret is present in the env : `AUTH_SECRET` OR `NEXTAUTH_SECRET` OR `BETTER_AUTH_SECRET`, and non-placeholder

The check also tries to **infer the mode** from the env : presence of `ADMIN_PASSWORD_HASH_DEV` or `_PROD` → `admin-credentials`, otherwise `user-credentials`.

Fields returned : `{ ok, reason, authFile?, secretVar?, mode?: "admin-credentials"|"user-credentials" }`.

### `host` - the project's site at its host

`ok: true` if a site is recorded for the project in its manifest, or linked in its folder by the host's own tool. No network call.

Fields returned : `{ ok, reason, host?, app?: { id, name, scope }, from?: "manifest"|"local link" }`.

### `repository` - project pushed to its forge

`ok: true` if the repository's `origin` (found by walking up to the repository's root) points to a host of the project's forge, as the forge's module declares its hosts. The address is read by the forge contract's one analysis (HTTPS or SSH, a dot kept in a name). No network call.

Fields returned : `{ ok, reason, provider?, repository?, owner?, repo?, nameWithOwner?, repoRoot? }`.

### `i18n` - next-intl installed

`ok: true` if `next-intl` is listed in the dependencies of `package.json` (root) or `apps/web/package.json`. Also tries to locate the `messages/` folder for the translations.

Fields returned : `{ ok, reason, packageJson?, messagesDir?: string|null }`.

### `stripe` - Stripe configured

`ok: true` if `STRIPE_SECRET_KEY` is present, non-placeholder, and starts with `sk_`. Automatically detects the mode (`test` or `live`).

Fields returned : `{ ok, reason, mode?: "test"|"live"|"unknown" }`.

### `storage` - file storage configured

Read through the storage contract: the neutral names of the projects created since it (`S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, plus `S3_REGION`, `S3_FORCE_PATH_STYLE`, `S3_PUBLIC_URL`), or the older names of a project created before (`R2_ENDPOINT`, `R2_BUCKET_NAME`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_PUBLIC_URL`). `ok: true` when the endpoint, the bucket and both keys are present and are not placeholders.

**Where the bucket lives** (`residency`) comes from the project's manifest, which records it when the bucket is created (`residencySource: "manifest"`). For a bucket the manifest does not record, the storage module gives a hint from the endpoint (`residencySource: "endpoint"`): a hint for a diagnostic, never a basis for creating or destroying anything. When the residency is unknown, or not in the EU, `residencyWarning` says so with a recommendation; `ok` stays `true`, and it is up to the consuming skill to surface the warning (e.g. the Step 0 menu of `add-storage`).

Fields returned: `{ ok, reason, provider?: string, naming?: "neutral"|"legacy", bucket?: string|null, publicUrl?: string|null, residency?: string|null, residencySource?: "manifest"|"endpoint"|null, residencyWarning?: string|null }`.

### `analytics` - Google Analytics (GA4) configured

`ok: true` if `NEXT_PUBLIC_GA_MEASUREMENT_ID` (the name `/add-analytics` writes; the older `NEXT_PUBLIC_GA_ID` is still accepted) is present, non-placeholder, and starts with `G-` (GA4 format).

Fields returned : `{ ok, reason, gaId? }`.

### `zone` - The zone host's key configured AND valid

Reads the zone host's key through its facade (`scripts/dns/dns.mjs`), where this harness keeps it: the vault first, never an older environment variable that could name another account. A command line's own session is not read: the skills never use it.

`ok: true` if and only if the key answers AND has the rights the domain skills use (`missing` empty). Otherwise `reason` says why: no key (run /start-hypervibe-code to set it up), a closed vault, or the rights it lacks, with the `procedure` (a section of the zone host's setup sheet) to follow.

Fields returned : `{ ok, reason, provider, displayName, missing?, procedure? }`.

### `tests` - the project equipped by `/add-test`

Looks at the project's root, then in `apps/web/`, for the three pieces `/add-test` installs together: `vitest` in the dependencies, the cahier de recette (`docs/recette.md`) and its checker (`scripts/check-recette.mjs`); plus the guard that runs them before a push (`.hooks/pre-push`, at the root) and, when it is there, this clone's opt-in to it (`git config --local hypervibe.hooks true`, which a person sets, never a skill). `ok: true` when everything is in place. One piece without the others is a half-installation: `ok: false`, and `manque` lists what is missing, so the skill knows what to complete.

Fields returned : `{ ok, reason, webDir?, manque? }`.

### `dark-mode` - next-themes installed AND mounted

`ok: true` if `next-themes` is in the dependencies of `package.json` (root) or `apps/web/package.json`, AND a root layout mounts it (`src/app/layout.tsx` or `app/layout.tsx`, their `[locale]/` variants for next-intl, at the root or in `apps/web/`): the package installed without its `ThemeProvider` is inert, and is reported as an incomplete installation. Also says whether the Tailwind v4 dark variant (`@custom-variant dark`) is declared in the global CSS (`darkVariantConfigured`, never blocking).

Fields returned : `{ ok, reason, packageJson?, layoutFile?, cssFile?, darkVariantConfigured? }`.

## Typical usage

```bash
result=$(node "${CLAUDE_SKILL_DIR}/../../scripts/check-deps.mjs" db email)
# Parse with node -e (jq is not installed on the target machine)
db_ok=$(echo "$result" | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).db.ok)")
email_ok=$(echo "$result" | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).email.ok)")
email_provider=$(echo "$result" | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).email.provider || 'none')")
```

## Rules

- **Always** use this helper when a skill's next step depends on a dependency being real (never `grep DATABASE_URL .env` inline - T3 placeholders systematically cause false positives).
- If a check returns `ok: false`, relay the `reason` to the user in plain language (translate from technical to non-tech - ex: *"DATABASE_URL points to localhost"* → *"your database points to your own computer, you need one reachable from the internet"*). Then offer to invoke the corresponding `add-*` skill via a natural-language prompt.
- Exit code is always 0 - the script never fails just because a check is negative. Only a malformed invocation (an unknown flag, no check named) exits non-zero; an unknown check is answered in the JSON (`ok: false`, with the list of the supported ones).

## Extending

To add a new check (say `pwa`), add a function in `scripts/check-deps.mjs`, wire it into its `dispatchers` table and name it in the script's usage message and header. Document the new check here in the "Supported checks" section: the recipe (`test-check-deps-env.mjs`) checks that the table, the usage, the header and this page name the same checks. Keep heuristics encapsulated - never require callers to reimplement them.
