---
name: _update-privacy-policy
description: Internal helper to add or remove subprocessors in the project's RGPD privacy policy registry idempotently. Delegates to the bundled scripts/update-privacy-policy.mjs. Triggered by every add-* skill that introduces a third-party data processor (add-db, add-auth, add-google-auth, add-github-auth, add-stripe, add-email, add-storage, add-analytics, _ensure-ai). Not meant to be invoked directly by users.
user-invocable: false
allowed-tools: Bash
compatibility: "Agent Skills standard (Claude Code or Codex). Requires Node.js; most workflows also use pnpm, git, and project CLIs (the forge's and the hosting provider's)."
---

# Update Privacy Policy - Internal helper

## Communication
- Detect the user's language from the conversation (the user's own messages, anywhere in the session - not just this invocation: a bare slash command like `/bootstrap` carries no language signal by itself). If nothing in the conversation gives a signal, fall back to the OS locale (`node -e "console.log(Intl.DateTimeFormat().resolvedOptions().locale)"`) before defaulting to English. ALWAYS reply in that language for every user-facing message: questions, progress, confirmations, summaries, errors - including any example text quoted in this skill, which is illustrative and must be translated, never sent verbatim.
- Use plain, non-technical business language. Never expose internal script names (*.mjs) or jargon; describe actions in human terms.
- When generating user-facing content for the scaffolded project (UI labels, emails, copy), write it in the user's language too.
- Show progress as a short natural-language checklist (in-progress and done states).

Add or remove subprocessors in the project's RGPD privacy policy registry. Delegates to a bundled Node script - never reimplement the registry edit logic inline.

## Architecture

The helper edits `subprocessors.json` in the `lib/` folder next to the application Next.js serves: `<web-root>/src/lib/` in a project with `src/`, `<web-root>/lib/` in a project whose `app/` sits at its root (a flat array of subprocessor entries). A thin TS wrapper next to it (`subprocessors.ts`) re-exports the JSON with a typed signature. The privacy policy page (`src/app/.../politique-de-confidentialite/page.tsx`) is generated once by `/bootstrap` as a pure renderer over the registry - it is never modified by the helper. Only the data file changes when subprocessors are added or removed.

This keeps the page text stable (the user can customize wording) while automating the legally-relevant subprocessor list.

`<web-root>` is auto-detected: `apps/web/` for monorepos, project root otherwise.

## Invocation

From the **project root**, call:

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/update-privacy-policy.mjs" --add <key>
```

Multiple keys can be added in one call:

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/update-privacy-policy.mjs" --add stripe --add google-analytics
```

## Known keys (catalog)

| Key | Trigger skill | Notes |
|---|---|---|
| (the site's host) | `/bootstrap` | **Not a catalog key**: its entry is supplied by the host's module, worded for the region the site really runs in: `node "${CLAUDE_SKILL_DIR}/../../scripts/host/host.mjs" subprocessor --apply` (the region the project's resource manifest recorded, or `--region <r>`; `--add` refuses it). Always present - added by bootstrap, never by add-* |
| (the database provider) | `/add-db` | **Not a catalog key**: its entry is supplied by the project's database module, worded for where the database really lives: `node "${CLAUDE_SKILL_DIR}/../../scripts/db/db.mjs" subprocessor --residency <r> --apply` (`--add` refuses it) |
| `stripe` | `/add-stripe` | |
| `google-oauth` | `/add-google-auth` | |
| `github-oauth` | `/add-github-auth` | |
| (the email sender) | `/add-email` | Not a `--add` key: the entry comes from the sender's module, written by `email.mjs subprocessor --provider <p> --apply` |
| (the file storage's provider) | `/add-storage` | Not a `--add` key: the entry comes from the storage's module, worded for the residency its bucket was created in (`storage.mjs subprocessor --residency <r> --apply`); a catalog entry would replace it and lose that residency |
| (the host's own audience measurement) | `/add-analytics` (no-cookie variant) | A catalog key named after the host: `--catalog` lists it |
| `google-analytics` | `/add-analytics` (cookie variant) | Marks `requiresConsent: true` |
| `openrouter` | `_ensure-ai`, and therefore every skill that adds intelligence (`add-ai`) | Added by `_ensure-ai` itself; the calling skill has nothing to do |
| (the AI provider of another stack) | `_ensure-ai` | **Not a catalog key**: its entry is supplied by the AI module, worded by it: `node "${CLAUDE_SKILL_DIR}/../../scripts/ai/ai.mjs" subprocessor --apply` (`--add` refuses it). `/rgpd-audit` prints that command ready-made in `moduleSupplied` |
| `anthropic` | a project that deliberately calls Anthropic directly | |
| `openfreemap` | `/add-map` | The visitor's own browser fetches the tiles, so a third party gets their IP on every page carrying a map |
| (the zone host, while it routes the domain's mail) | `/new-email-address`, and `/rgpd-audit` sees it | **Not a catalog key**: its entry is supplied by the zone host's module, and written only while its routing carries the domain's mail (decision C20): `node "${CLAUDE_SKILL_DIR}/../../scripts/dns/dns.mjs" subprocessor --apply --domain <d>` (`--add` refuses it). The messages sent to the domain's addresses pass through it. Distinct from the file storage's entry, even at the same company: a different processing. Flagged `manuallyDeclared` |
| `web-push` | `/add-push-notification` | The browser vendor's push service carries the payload. Encrypted (VAPID), so it cannot read it |
| `sentry` | none: `/rgpd-audit` finds it | Error monitoring, when a project adds it on its own. Its DPA applies only once accepted in the Sentry organisation's settings (Legal & Compliance), and its storage region is final once the organisation exists (the EU one has to be picked at creation): tell the person |
| `upstash` | none: `/rgpd-audit` finds it | Serverless Redis (rate limiting, cache), often installed from the host's marketplace |
| (the host's own performance measurement) | none: `/rgpd-audit` finds it | Performance measured in the visitors' browsers. A catalog key named after the host: `--catalog` lists it |

A service outside this table is documented for one project with `--entry <file.json>`: a full entry, researched from the provider's official pages and validated by the person (`/rgpd-audit`, Step 4b).

### `manuallyDeclared` - the subprocessors the audit cannot see

Most entries are detectable: a package in `package.json`, an env var, a pattern in the source. Some are not, because they live on a provider's dashboard and leave **nothing in the repository** - DNS, email routing. `/rgpd-audit` would then list them as `stale` and offer to delete them, and a policy "corrected" that way ends up lying.

Entries carrying `manuallyDeclared: true` are therefore excluded from `stale`. Set the flag on a new entry only when it has no code footprint at all: an entry that *could* be detected but is not is a detection rule to write, not a flag to set.

To list the full catalog with all the legal data:

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/update-privacy-policy.mjs" --catalog
```

## Rules

- **Always** delegate to this helper - never edit `subprocessors.json` inline. The catalog data (legal name, address, transfer mechanism, etc.) is curated and shouldn't be reinvented.
- The helper is **idempotent**: re-adding an existing key replaces the entry (so catalog updates propagate). Adding then removing is safe.
- If the `subprocessors.json` file doesn't exist yet, the helper creates it (along with the TS wrapper). This means `/add-*` skills can call it even on projects that pre-date this system - but those projects won't have the rendering page until `/rgpd-audit` is run.
- If the script exits non-zero, relay the failure message to the caller - don't retry inline.
- Calling with an **unknown key** is a hard error (exit 2) - pass an existing catalog key, or document the service with `--entry <file.json>` (`/rgpd-audit`, Step 4b).

## Other operations

```bash
# List currently registered subprocessors (read-only)
node "${CLAUDE_SKILL_DIR}/../../scripts/update-privacy-policy.mjs" --list

# Remove a subprocessor (e.g., when a service is retired from the project)
node "${CLAUDE_SKILL_DIR}/../../scripts/update-privacy-policy.mjs" --remove google-analytics
```

Removals are typically triggered by `/clean` or by manual cleanup, not by add-* skills.
