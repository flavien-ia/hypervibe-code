---
name: _ensure-vault
description: Internal preflight - make sure the vault is unlocked before a skill reads any global key. Run at the start of every skill that will consume a vault secret (the zone host, the database provider, the email sender, a registrar, Anthropic…), so the unlock window pops once up-front instead of a key-read silently failing mid-flow. Not meant to be invoked directly by users.
user-invocable: false
compatibility: "Agent Skills standard (Claude Code or Codex). Requires Node.js; most workflows also use pnpm, git, and project CLIs (the forge's and the hosting provider's)."
---

# _ensure-vault - "the vault is open" preflight

## Communication
- Detect the user's language from the conversation (the user's own messages, anywhere in the session - not just this invocation: a bare slash command like `/bootstrap` carries no language signal by itself). If nothing in the conversation gives a signal, fall back to the OS locale (`node -e "console.log(Intl.DateTimeFormat().resolvedOptions().locale)"`) before defaulting to English. ALWAYS reply in that language for every user-facing message: questions, progress, confirmations, summaries, errors - including any example text quoted in this skill, which is illustrative and must be translated, never sent verbatim.
- Use plain, non-technical business language. Never expose internal script names (*.mjs) or jargon; describe actions in human terms.
- When generating user-facing content for the scaffolded project (UI labels, emails, copy), write it in the user's language too.
- Show progress as a short natural-language checklist (in-progress and done states).

To run **at the start** of any skill that will read a key from the vault. Goal: open the unlock window **once up-front** rather than letting a key-read silently fail later (notably the case of scripts that go through `readUserEnv`, which returns `null` without flagging "locked").

Since the vault stays open once unlocked (twelve hours with the default vault, which then locks itself for real; another vault says how long in its `SETUP.md`), this preflight only triggers a window when the vault is really closed, on first need.

## Snippet (run as-is)

```bash
VAULT="${CLAUDE_SKILL_DIR}/../../scripts/vault/vault.mjs"
ST=$(node "$VAULT" status 2>/dev/null)
echo "vault:$ST"
```

Depending on `ST`:

- **`unlocked`** → vault ready, continue the skill normally.
- **`locked` or `expired`** → first ask whether the vault is set up on this machine at all (no window, nothing unlocked):
  ```bash
  node "$VAULT" account
  ```
  `"signedIn": false` → no tool or no account here: the vault was never set up on this machine. Do **not** open the unlock window (it would install the tool, then stop on "no account connected", which reads like three wrong passwords): **delegate to `_add-keyring`** (installs the tool, creates the account, signs in, unlocks), then re-check. If the user declines to set up the vault, flag it and stop cleanly (the skill will not be able to retrieve its keys).

  `"signedIn": true` → the vault is set up, only closed: notify the user in the chat, then open the unlock window (blocking), then re-check:
  > "Your key vault is closed - a window will open for your master password."
  ```bash
  node "${CLAUDE_SKILL_DIR}/../../scripts/vault/launch.mjs" unlock --lang <LANG>
  node "$VAULT" status   # should return "unlocked"
  ```
  The window asks for the master password up to **3 times** before giving up, so a typo is fixed on the spot. **Exit 8 = no internet**: the vault's server did not answer, the password was not refused and no attempt was used. Say in one sentence that internet is needed to open the vault, then wait for the user to say they are connected again before opening the window once more. Never reopen it in a loop, and never speak of a wrong password. If it exits non-zero with any other code, the three attempts were wrong: say so in the chat and ask the user before opening another window. Never reopen one on your own - that is how a mistyped password turns into an endless chain of windows.
  Only one unlock window opens at a time on the machine: a call made while another is open waits for it, and exits 0 if the vault opened, 1 if not.
- **`unresponsive`** → the vault's tool did not answer in time: the vault is **not** closed, and there is nothing to unlock. Never open the unlock window, never speak of an expired session. Say in one sentence that the vault is still open but its tool is slow to answer, probably because the computer is very busy (or its network is not back yet), and offer to try again in a moment; then run the check above again. Still `unresponsive` after two more tries: say so, suggest closing what weighs on the computer, and wait for the user.
- **No answer, or an error** → the vault's own code could not answer (an unreadable stack manifest, a module that does not load: its message says which). Show that message; it is not a vault to set up, and there is nothing to unlock until it is fixed.

## When to use it

Any skill that, directly or via a script (`check-deps`, `setup-db`, `setup-email`, `quotas-fetch`, `clock`, `gsc-token`, `run-sql`…), will need a global key (the zone host, the database provider, a registrar, the email sender, Anthropic). Do it **before** the bulk of the work.

(Note: the read helpers stay non-interactive - they never open a window themselves. It is this preflight, orchestrated by Claude, that guarantees the vault is open at the right moment.)
