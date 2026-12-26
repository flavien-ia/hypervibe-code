---
name: _add-keyring
description: "Internal. Sets up the access-key vault on the machine: installs the tool, connects the account, opens the vault's session. Invoked by /start-hypervibe-code (its vault step) and by skills that discover a missing vault (_ensure-vault, _get-secret...). Not meant to be invoked directly by users."
user-invocable: false
compatibility: "Agent Skills standard (Claude Code or Codex). Requires Node.js; most workflows also use pnpm, git, and project CLIs (the forge's and the hosting provider's)."
---

# _add-keyring - The vault for your access keys

## Communication
- Detect the user's language from the conversation (the user's own messages, anywhere in the session - not just this invocation: a bare slash command like `/bootstrap` carries no language signal by itself). If nothing in the conversation gives a signal, fall back to the OS locale (`node -e "console.log(Intl.DateTimeFormat().resolvedOptions().locale)"`) before defaulting to English. ALWAYS reply in that language for every user-facing message: questions, progress, confirmations, summaries, errors - including any example text quoted in this skill, which is illustrative and must be translated, never sent verbatim.
- Use plain, non-technical business language. Never expose internal script names (*.mjs) or jargon; describe actions in human terms.
- When generating user-facing content for the scaffolded project (UI labels, emails, copy), write it in the user's language too.
- Show progress as a short natural-language checklist (in-progress and done states).

You set up an encrypted vault where the user's **global keys** (the zone host, the database provider, email, etc.) will live - the ones they reuse across all their projects. Instead of sitting in plain text in system variables, they are encrypted and you read them on demand once the vault is unlocked (twelve hours at a time with the default vault).

> **Script vocabulary** (internal): `VAULT="${CLAUDE_SKILL_DIR}/../../scripts/vault/vault.mjs"`, `LAUNCH="${CLAUDE_SKILL_DIR}/../../scripts/vault/launch.mjs"`.

---

## Before Step 1 - Only if the user says they keep their keys elsewhere

The harness has a vault of its own choice: it is free, and the steps below set it up. **Never bring up the choice of a vault yourself**, and never present a list of vaults: someone who has no opinion gets the default one, without a question.

ONLY when the user says, on their own, that they already use another password manager and want their keys to live there:

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/vault/vault.mjs" providers
```
It answers `{"current": "...", "available": [{"provider": "...", "displayName": "..."}]}`.

- Theirs is in `available`: if keys are already stored in the vault in use (`current`), say first that switching **does not move them**. Then record the choice, and carry on with Step 1, which installs the tool of THAT vault:
  ```bash
  node "${CLAUDE_SKILL_DIR}/../../scripts/vault/vault.mjs" use <provider>
  ```
- Theirs is not in the list: say plainly that it is not supported yet, and offer to continue with the default vault.
- The command answers that this vault cannot be used here (exit 6): say so, and continue with the vault in use.

---

## Step 1 - OS detection + tool installation

Detect the OS silently:
```bash
uname -s 2>/dev/null || echo "Windows"
```
`Darwin`→mac, `MINGW`/`MSYS`/`Windows`→windows, `Linux`→linux.

Install the vault's tool (idempotent, does nothing if it is already there):
```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/vault/vault.mjs" install
```
- `OK` → already present, say nothing.
- `INSTALLED...` → say *"I installed the vault tool."* Where it went depends on the vault, and the answer says it: when it names a folder (`PATH refresh needed: <folder>`), the current terminal does not see it yet, so for the rest of THIS session `export PATH="$PATH:<that folder>"` (in Git Bash on Windows, the same folder written `/c/Users/...`); when it says to open a new terminal, tell the person the tool will be found in the next terminal they open.
- `ERROR: ...` → report it to the user and offer the official manual install named at the end of the vault's setup procedure (Step 3), non-blocking. **NEVER improvise a download of the tool yourself** (ad-hoc PowerShell `Invoke-WebRequest`, direct `curl`, etc.): running an unscripted external binary triggers an authorization prompt and is not reliable. If you think the install failed for a transient reason (network), re-run **the same** command once; otherwise, route to the official manual install.

---

## Step 2 - Is the vault already open?

`node "$VAULT" status` is **the ONLY source of truth for knowing whether the vault is OPEN** (`unlocked` / `locked` / `expired` / `unresponsive`). This is what matters for reading/writing keys. Check it FIRST (the most frequent case during the day):
```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/vault/vault.mjs" status 2>/dev/null
```
- `unlocked` → **the vault is already open, it is ready**: go directly to **Step 4** (offer NEITHER sign-in NOR unlock).
- `locked` or `expired` → the vault is not open: continue with Step 3.
- `unresponsive` → the vault's tool did not answer in time (a very busy computer): the vault is not closed. Unlock nothing: say it, wait a moment, and run this check again.

---

## Step 3 - Follow the setup procedure of THIS vault

Which vault this machine uses is not yours to guess. Ask the facade:
```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/vault/vault.mjs" status --json
```
It answers `{"status": "...", "provider": "<provider>", "displayName": "<the name to say to the user>"}`.

Then **read and follow** the procedure that ships with that vault, from its first step to its last:
```
${CLAUDE_SKILL_DIR}/../../scripts/vault/providers/<provider>/SETUP.md
```
It tells you how to find out whether an account is already connected on this machine, how to create one when there is none, how to sign in, and how to open the vault, always in a dedicated window so that nothing the user types ever reaches you. It uses `$VAULT` and `$LAUNCH` as defined above. When you name the vault to the user, use the `displayName`.

Come back here once `node "$VAULT" status` answers `unlocked`. If the procedure ends on a failure, stop and say so: do not improvise another way in.

---

## Step 4 - Conclusion

> ✅ **Your vault is ready!**
>
> From now on, your important access keys (domains, database, email...) will be stored there securely. When I need them, I read them directly - you have nothing to copy over. Just one thing: **when the vault is closed, I will ask you for your master password** (a small window will open). With the default vault it stays open twelve hours, then it locks itself again, for your safety.

That last sentence depends on the vault: if its `SETUP.md` has a section "What to say at the end", say that one instead.

If `_add-keyring` was called by `/start-hypervibe-code`, hand control back to `/start-hypervibe-code`. Otherwise, it is done.

---

## Technical notes (for Claude, not for the user)

- The vault stores **only the global keys** (reused across projects). The secrets specific to ONE project (`DATABASE_URL`, `AUTH_SECRET`...) stay in the `.env` + the site's hosting - do not put them here.
- To READ a key afterwards: follow the pattern of the `_get-secret` skill (read into a shell variable + auto-unlock, never display the value).
- To ADD a key: `node "$LAUNCH" add --name <ITEM> --service <S> --fields "f1:secret,f2:text"` (entry in the window, never via Claude).
- What belongs to the vault in use (where its session lives and how long it lasts, its manual install) is written at the end of its `SETUP.md`.
