---
name: _pull-env-vars
description: Internal helper to pull environment variables from the site's hosting for a given target (production, preview, development) and return them as JSON or merge them into the local .env.local. Delegates to the bundled scripts/pull-env-vars.mjs. Used by skills that need to read the hosting's current state - rotate-secret (verify before rotation), debug flows ("why is this var weird in prod"), disaster recovery (restore .env.local from the hosting). Not meant to be invoked directly by users.
user-invocable: false
allowed-tools: Bash
compatibility: "Agent Skills standard (Claude Code or Codex). Requires Node.js; most workflows also use pnpm, git, and project CLIs (the forge's and the hosting provider's)."
---

# Pull Env Vars - Internal helper

## Communication
- Detect the user's language from the conversation (the user's own messages, anywhere in the session - not just this invocation: a bare slash command like `/bootstrap` carries no language signal by itself). If nothing in the conversation gives a signal, fall back to the OS locale (`node -e "console.log(Intl.DateTimeFormat().resolvedOptions().locale)"`) before defaulting to English. ALWAYS reply in that language for every user-facing message: questions, progress, confirmations, summaries, errors - including any example text quoted in this skill, which is illustrative and must be translated, never sent verbatim.
- Use plain, non-technical business language. Never expose internal script names (*.mjs) or jargon; describe actions in human terms.
- When generating user-facing content for the scaffolded project (UI labels, emails, copy), write it in the user's language too.
- Show progress as a short natural-language checklist (in-progress and done states).

Pull env vars FROM the site's hosting for inspection or restoration. Delegates to a bundled Node script - never reimplement the pull logic inline.

## Invocation

From the **project root** (the folder whose site is recorded in the project's manifest, or linked by the host's own tool: `node "${CLAUDE_SKILL_DIR}/../../scripts/check-deps.mjs" host` says so), call:

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/pull-env-vars.mjs" --target=<env> [--keys=KEY1,KEY2] [--write-to-local] [--json]
```

### Flags

- `--target=production|preview|development` - **required**. Which environment of the hosting to read from.
- `--keys=KEY1,KEY2,...` - optional. Filter the output to only these keys. If omitted, returns all env vars from that environment.
- `--write-to-local` - optional. Merge the pulled values into `.env.local` (preserves existing keys not in the pull, adds new ones, updates values for keys present in both). A secret the host never gives back (its tool returns an empty value for every secret) is never written: the local value, if any, is kept, and the report lists the key as not readable. The site's own addresses (`NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_BASE_URL`, `AUTH_URL`, `NEXTAUTH_URL`) are never merged either: this machine keeps its development address (Next reads `.env.local` before `.env`, and a production address there would send every local trial back to the site online), the report lists them as left out, and `--json` still gives them.
- `--json` - optional. Output machine-readable JSON `{KEY: value, ...}`. Only what is public by nature carries its value (`NEXT_PUBLIC_*`, the site's own addresses); every other variable is `null`, which means "present at the host, its value is not printed", whether the host gives it back or not. A key absent from the JSON is absent at the host. Default is human-readable text suitable for relay to the user (without showing the values for sensitive keys, only key names + presence).

### Output modes

**Default (text, safe to relay):**
```
1 variable pulled from production:
  - NEXT_PUBLIC_APP_URL (present)
2 not readable (a secret the host never gives back; the local value, if any, is kept):
  - DATABASE_URL
  - STRIPE_SECRET_KEY
```

**The variables the hosting sets itself never come back** (what the host's module declares, its deployment token among them, a real access token, and the build tools' `TURBO_*`, `NX_*`): never in the JSON, never in `.env.local`, only named on the error output (`Left out (set by the hosting itself ...)`). They are the host's, not the project's: never ask for their value, and never print one if a tool shows it.

A key listed as not readable is a secret: its production value is wherever the project keeps it (the vault, the service's dashboard), never in this pull.

**With `--json` (which keys are there; a secret's value never leaves):**
```json
{"NEXT_PUBLIC_APP_URL":"https://...","STRIPE_SECRET_KEY":null}
```

A `null` is enough to check that a key is in place. To restore a lost `.env.local`, use `--write-to-local`, which writes the values to the file and never prints them. Never look for another way to print a secret's value.

## Rules

- **Always** use this helper (never the host's own tool inline) so the merge logic and quoting are uniform.
- Requires a sign-in at the host (`node "${CLAUDE_SKILL_DIR}/../../scripts/host/host.mjs" status` answers `signedIn: true`). The script aborts cleanly if no site is recorded for the project nor linked in its folder.
- The `--write-to-local` merge **never deletes** keys that are present in `.env.local` but absent from the pull. Handle removals by hand if needed.
- If the script fails, relay the error message - do not try to reimplement it.

## Security

The pulled values are written only:
- To a temporary file (`os.tmpdir()`, deleted at the end) during processing
- To `.env.local` if `--write-to-local` (this file is `.gitignore`d by default)
- To stdout as JSON if `--json`, for what is public by nature only: a secret is `null` there

Never displayed in plain text on stderr or in the logs.
