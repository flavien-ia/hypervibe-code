---
name: _setup-ci-deploy
description: Internal helper invoked by /add-collab. Sets up the repository's automations to deploy the project's site, replacing the host's native Git integration. Files a key limited to the site and the repository's secrets, writes the deploy workflows, updates CLAUDE.md, and unlinks the site from its repository at the host. Not meant to be invoked directly by users.
user-invocable: false
allowed-tools: Bash
compatibility: "Agent Skills standard (Claude Code or Codex). Requires Node.js; most workflows also use pnpm, git, and project CLIs (the forge's and the hosting provider's)."
---

# Setup the repository's deployment - Internal helper

## Communication
- Detect the user's language from the conversation (the user's own messages, anywhere in the session - not just this invocation: a bare slash command like `/bootstrap` carries no language signal by itself). If nothing in the conversation gives a signal, fall back to the OS locale (`node -e "console.log(Intl.DateTimeFormat().resolvedOptions().locale)"`) before defaulting to English. ALWAYS reply in that language for every user-facing message: questions, progress, confirmations, summaries, errors - including any example text quoted in this skill, which is illustrative and must be translated, never sent verbatim.
- Use plain, non-technical business language. Never expose internal script names (*.mjs) or jargon; describe actions in human terms.
- When generating user-facing content for the scaffolded project (UI labels, emails, copy), write it in the user's language too.
- Show progress as a short natural-language checklist (in-progress and done states).

You set up the chain that lets any collaborator of the repository deploy the project's site just by pushing, without an account at its host: the repository's automations deploy it (a working branch to its preview, the repository's default branch to production), with a key **limited to this site** (it deploys this site and nothing else of the user's account).

What it replaces: the host's own integration with the repository, which deploys every push by itself and wants each person who deploys to be a member of the host's team. Once the chain is in place, the host no longer deploys the repository by itself: the automations are the only way to production.

This is a one-time setup per project. Once done, `/add-collab` skips directly to collaborator management.

The caller (`/add-collab`) has already seen that the setup is missing or older.

---

## Step 1 - What is in place

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/setup-ci.mjs" status --project-dir "<project-root>"
```

One JSON object, read without changing anything:
- `repo` null: the project is on no repository yet. Tell the user to run `/bootstrap` (or push the project), and stop.
- `site` null: no site is recorded for the project nor linked in its folder. Same answer: `/bootstrap`, and stop.
- `secrets.unread`: the forge could not be read (its command line not installed or not signed in, or a refusal of the forge: the text says which). Relay it; for a sign-in, the forge's own sheet says how (`node "${CLAUDE_SKILL_DIR}/../../scripts/forge/forge.mjs" requirements` gives its path in `setup`, section `#sign-in`), and stop.
- `ready` true: everything is already in place. When `keyExpiresAt` is a date (the host caps the life of its keys, and a chain put in place by `/bootstrap` may have no reminder yet), do Step 3b with that date (its line goes to the caller's summary), then return to the caller. `keyExpiryUnread`: the day could not be read: say so in one sentence, and return.
- `older` true: an earlier version of this setup is there (older workflow, and the user's OWN token of the whole account stored in the repository). This run replaces it: say so in one sentence.

### The branch it is put in place from

The automations publish the site only once they are on the repository's default branch, and from Step 2 on the host no longer publishes it by itself. Put in place from a working branch, the site would receive nothing more until that branch is merged. So, when `currentBranch` is not null and differs from `defaultBranch`:

1. `git status --porcelain`. Anything listed is work in progress: ask the user whether to commit it on their branch first, and go on only once the folder is clean. Never set it aside without a word.
2. Say in one sentence that the setup is done on the site's main branch, and that their current work is not put online by it. Then `git switch <defaultBranch>` and `git pull --ff-only`.
3. Do Steps 2 to 6 there.
4. Come back to their work, with the automations in it: `git switch <currentBranch>`, then `git merge <defaultBranch>`. On a conflict: `git merge --abort`, and say that their branch will receive the automations when it is next brought up to date.

`apply` refuses, with nothing changed, when this was skipped (exit `1`, with `branch` in the answer).

## Step 2 - Put the chain in place

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/setup-ci.mjs" apply --project-dir "<project-root>"
```

It makes the site's key and files it in the repository with the site's identifiers, writes the two workflows and the host's script into the project, turns the host's own deployments off in the project's runtime file, unlinks the site from its repository at the host, and removes what an earlier version left in the repository, **last**, once the new key is filed. It never prints a key.

Exit codes:
- `0`: in place. Go to Step 3b.
- `7`: the key must be made by hand. This is the usual case when the user is signed in to the host's command line: a sign-in may not make keys. **Nothing was changed.** Go to Step 3.
- `4`: no repository, or no site (the `error` field says which): relay it and stop.
- `2` or `3`: the vault is closed: follow **`_ensure-vault`**, then run Step 2 again.
- `1` with `branch` in the answer: the folder is on a working branch, nothing was changed: do "The branch it is put in place from" (Step 1), then run this again.
- `1` otherwise: relay the `error`, and stop.

## Step 3 - A key made by hand (exit 7 only)

The answer gives `keyName`, `keysPage`, `site` and `procedure` (a section of the host's setup sheet: read it, it has the exact screens, which differ from one host to another), and sometimes `rightsProcedure`.

**When `rightsProcedure` is there**, the host's key lacks the right to make keys, and there are two ways out: give it those rights (a gesture of the user's in the host's console, the screens in that section of the sheet), then run Step 2 again, which then makes the site's key itself; or make the site's key by hand, below. Offer both, in plain words: giving the rights is usually simpler when the user will open other projects to collaborators.

To make it by hand, tell the user, in their language and plain words, the screens of `procedure`, with what matters whatever the host:

> To let the repository deploy your site, it needs a key that can deploy **this site and nothing else** of your account. The host only lets you make it yourself, in a minute:
> - where: <keysPage>, then the screens of the procedure;
> - its name: `<keyName>` (so that I recognise it later);
> - what it may reach: the site **<site.name>** only;
> - no expiry, where the host allows it;
> - then copy it. A window will open on your screen: paste it there, never in our conversation.

Wait for the user to say the key is made, then open the window. It keeps the key aside in the project, in a file git ignores:

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/vault/launch.mjs" collect-env --lang <LANG> --keys "HOST_TOKEN:secret" --project-dir "<project-root>" --file .env.ci-key --url "<keysPage>"
```

Then file it (the script deletes that file once the forge holds the key, read back; if the forge refuses it, the file stays, and the same command files it again):

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/setup-ci.mjs" apply --project-dir "<project-root>" --key-file .env.ci-key
```

Same exit codes as Step 2. On `1` with an empty key, open the window again. On an error that says the key is still in `.env.ci-key`: the forge refused it, and the file is kept; once the forge answers again, run the same command (never open the window for a new key).

## Step 3b - The day the key expires (only when it does)

Some hosts cap the life of their keys: the site's key then stops by itself on a date, and with it every deployment through the repository (the site already online stays as it is). The answer of `apply` (Step 2, or Step 3), or of `status` for a chain already in place (Step 1), says it: `keyExpiresAt`. When it is `null`, nothing to do. Otherwise, put the date on the clock, which emails a reminder 30, 14, 7, 3 and 1 day(s) before, with the one sentence to give Claude to renew the key. The reminder is a job of the account's shared clock, handed to the clock facade as JSON on the standard input; `<PROJECT_NAME>` is the project's name, the one `_detect-project-root` gives. Say in one sentence what is about to happen; the guardrail asks for confirmation at that moment, and that question is the user's yes:

```bash
CLOCK="${CLAUDE_SKILL_DIR}/../../scripts/clock/clock.mjs"
printf '%s' '{"project":"<PROJECT_NAME>","task":"expiry-ci-key","kind":"expiry","schedule":"0 7 * * *","expiresAt":"<keyExpiresAt>","what":"ci-key"}' | node "$CLOCK" register
```

The answer is one JSON object. `registered: true`: the clock, read back at its provider, carries the reminder. `registered: false`: it is NOT registered, whatever the rest says (`reason` says why). `alert` says whether a reminder can be mailed at all: `set` or `borrowed`, an address receives the clock's emails; `missing`, the clock has no alert channel yet, and no reminder can be sent to anyone until one is set.

| Answer | What to add to Step 7 |
|---|---|
| `registered: true`, and `alert` is `set` or `borrowed` | "⏰ The key the repository deploys your site with expires on <date> (your host caps the life of its keys): you'll get an email 30 days before, with the one sentence to give Claude to renew it" |
| `registered: true`, and `alert` is `missing` | Same line, plus: "no address receives the clock's emails yet: `/quotas` sets one" |
| `registered: false`, or a non-zero exit code (`7`: the clock is not set up on this machine) | "⚠️ The key the repository deploys your site with expires on <date>, and nothing will remind you: note it, and before that day ask Claude to renew it (`/rotate-secret`)" |

When the answer carries `behind`, add one more line: the shared clock runs an older version of its code, and `/update-hypervibe-code` brings it up to date (until then, this reminder reaches the user in general terms).

Never block the setup on it: the chain works until that date.

## Step 4 - Commit and push

The answer's `commit` lists the files written: the two workflows, the host's script and what the forge needs beside it, the runtime file. `review`: a runtime file that could not be merged automatically: show it to the user and merge it by hand before committing. `customised`: a workflow the user edited since the harness wrote it. It was kept as it is (it is not in `commit`): say so in one sentence. If the user wants the harness's version instead (their edits then live only in the repository's history), run the same `apply` again with `--replace-customised`.

Commit those files by name, never `git add -A`, with `.gitignore` when the window of Step 3 added the key's file to it (`git status` shows it):

```bash
cd "<project-root>" && git add <each path listed in commit> && git commit -m "ci: the repository deploys the site, with a key limited to it" && git push
```

If `commit` is empty, there is nothing to push.

If the push is refused because the forge's sign-in may not write automations yet, the forge's sheet says how to give it that right (`node "${CLAUDE_SKILL_DIR}/../../scripts/forge/forge.mjs" requirements` gives its path in `setup`, section `#sign-in`); then push again.

This push deploys, through the new workflows: a working branch to its preview, the repository's default branch (`defaultBranch` in the answer of `apply`) to production. Follow **this** deployment, by its commit (never "the latest one"):

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/host/wait-deploy.mjs" --project-dir "<project-root>" --sha $(git rev-parse HEAD) --target <production if the branch is the default one, otherwise preview> --timeout 600
```

Exit codes: `0` ready, `1` failed (the host's page of that deployment is in `deployment.inspectorUrl`: relay the `reason`), `2` timeout (still running: say where to follow it, the repository's automations at the forge), `3` not configured. Use `run_in_background` for a long deploy. **Never hand-roll a polling loop**: it dies on the 2-minute `Bash` timeout without proving anything.

## Step 5 - The user's own token, if an earlier version stored it

When the answer has `legacyRemoved` with a key in it and a `legacyKeyProcedure`: the repository no longer holds the user's own token, but the token itself still exists at the host until they revoke it. Tell them, from the procedure:

> An earlier version stored your personal host token (valid for your whole account) in the repository. I removed it from there; to be complete, delete it at the host too: <keysPage>, find the token you made for this project back then, and **Delete** it. Your site keeps deploying: it now uses its own key.

## Step 6 - Update CLAUDE.md

Add (or update) a line in the **Stack** section of `CLAUDE.md`:
> Deploy mode: the repository's automations (every push deploys: a working branch to its preview, the default branch to production), with a key limited to the site. The host no longer deploys the repository by itself.

Commit it with the rest if Step 4 has not pushed yet, otherwise in its own commit (`git add CLAUDE.md`).

## Step 7 - Done

Tell the user:
> ✅ Your collaborators can now deploy by pushing to the repository, without an account at the host. Nothing to do on your side: the host no longer deploys the repository by itself, so no double deployment.

Add the line of Step 3b when the key expires.

Return control to the calling skill (typically `/add-collab`).

---

## Resource manifest (always)

Every cloud resource this skill creates or adopts is recorded in the project resource manifest (`.hypervibe/resources.json`, versioned with the code) - it is what `/save-project` and `/delete-project` read first, instead of guessing resources by name. Run the recording right after the resource exists; it is idempotent, silent on success, and stores identifiers only (never secrets). Full reference: the `_track-resource` skill.

Record the repository, as the forge's facade designates it (its `repo` and `provider`):

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/forge/forge.mjs" repository --project-dir "<project-root>"
node "${CLAUDE_SKILL_DIR}/../../scripts/manifest/manifest.mjs" add --project-dir "<project-root>" \
  --kind repository --name "<repo>" --field provider=<provider> --added-by <calling-skill>
```
