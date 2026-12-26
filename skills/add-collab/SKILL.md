---
name: add-collab
description: Manage the collaborators of a project's repository, who deploy by pushing through its automations. Lists current collaborators, lets the user add or remove them, and explains how to do it by hand. On first use, it triggers the internal _setup-ci-deploy helper to put the deployment chain in place. The goal is to let any collaborator deploy without paying for a seat at the host.
compatibility: "Agent Skills standard (Claude Code or Codex). Requires Node.js; most workflows also use pnpm, git, and project CLIs (the forge's and the hosting provider's)."
---

# Add Collab - Manage the repository's collaborators

## Communication
- Detect the user's language from the conversation (the user's own messages, anywhere in the session - not just this invocation: a bare slash command like `/bootstrap` carries no language signal by itself). If nothing in the conversation gives a signal, fall back to the OS locale (`node -e "console.log(Intl.DateTimeFormat().resolvedOptions().locale)"`) before defaulting to English. ALWAYS reply in that language for every user-facing message: questions, progress, confirmations, summaries, errors - including any example text quoted in this skill, which is illustrative and must be translated, never sent verbatim.
- Use plain, non-technical business language. Never expose internal script names (*.mjs) or jargon; describe actions in human terms.
- When generating user-facing content for the scaffolded project (UI labels, emails, copy), write it in the user's language too.
- Show progress as a short natural-language checklist (in-progress and done states).

You manage the collaborators of the current project's repository, at its forge (`node "${CLAUDE_SKILL_DIR}/../../scripts/forge/forge.mjs" status` gives its name, `displayName`: the one to say).

This skill assumes the project's repository is at its forge and its site at its host (after `/bootstrap`). The first time it runs on a project, it puts in place the chain that deploys through the repository's automations (via the `_setup-ci-deploy` helper), with a key limited to the site. On subsequent runs, it skips straight to collaborator management.

---

## Rules of use

- **The source of truth.** For each piece of data, say which tool holds the reference and read it there, never in a copy and never from memory. When that tool cannot be reached, say so and stop instead of answering from elsewhere.
- **A result with its proof.** Announce a result with what proves it: where it was read, when, and the figure or the line itself. Never say that something is done or checked without it.

## Step 0 - A site built at its host, from this machine: say what collaborators can do

Before anything, ask how this project goes online: `node "${CLAUDE_SKILL_DIR}/../../scripts/host/publish.mjs" --check --project-dir "<project-root>"`. `how: "repository"`: go to Step 1. `how: "host"`: the site is built at its host by a task started from THIS machine, with the key of the person's own account. A collaborator holds no such key and must never be given it: they cannot put the site online that way. Say it plainly, in the person's language, before changing anything, then read the forge (`node "${CLAUDE_SKILL_DIR}/../../scripts/forge/forge.mjs" status --project-dir "<project-root>"`, and the project's repository: `node "${CLAUDE_SKILL_DIR}/../../scripts/forge/forge.mjs" repository --project-dir "<project-root>"`):

- **No forge connected, or no repository for this project** (it was created without one, which this stack allows): collaborators need the project's code at a forge, and this project has none. Nothing here moves an existing project to a forge yet: say so, change nothing, and stop. Never start the chain's setup to "see what happens": it would fail further on.
- **A repository exists.** Two ways, the person chooses (`AskUserQuestion`):
  1. **Collaborators work on the code, the person keeps publishing** (recommended on this stack): they are added to the repository (Steps 2 to 5 as written), they push their branches, and the person puts online from this machine as today. Skip the chain's setup entirely (never invoke `_setup-ci-deploy`), and in the final summary say exactly that: they can push code, they cannot publish, publishing stays a gesture of the person's Hypervibe.
  2. **Collaborators publish by pushing**: the repository's automations become the only way to production, for the person too, and they must be able to build the site's image, which asks the forge for a machine that takes its jobs with Docker (the forge's answer says it: `automations.ready`, `automations.builds`, and `automations.procedure` for what it needs). `automations.ready: false`: say that this forge cannot do it today and what it would need, change nothing, and offer way 1. Otherwise go to Step 1, which puts the chain in place; from then on `publish.mjs --check` answers `"repository"` for this project, and every skill follows.

## Step 1 - Detect whether the deployment chain is already in place

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/setup-ci.mjs" status --project-dir "<project-root>"
```

It reads, without changing anything, the workflows in the project, the repository's secrets (their names, never a value) and what an earlier version left there. The setup is **complete** when `ready` is true: the two workflows call the host's script, the repository holds the site's key and its identifiers, and nothing of an earlier version is left.

If `ready` is false (a first run, or `older` true: an earlier version of this setup, which stored the user's own token of the whole account in the repository), invoke the **`_setup-ci-deploy`** internal skill, wait for it to complete, then continue to Step 2.

If everything is in place, tell the user:
> ✅ Collaborative deployment is already configured on this project. I'll go straight to managing the collaborators.

Then continue to Step 2.

---

## Step 2 - List current collaborators

Everything about access goes through the forge's facade. It acts on the project's repository (the one its manifest records, else the one its folder pushes to: never one guessed from a name), reads every page, and lists the invitations not accepted yet:
```bash
FORGE="${CLAUDE_SKILL_DIR}/../../scripts/forge/forge.mjs"
node "$FORGE" collaborators --project-dir "<project-root>"
```

The answer is one JSON object: `displayName` (the forge, to name it to the user), `repo`, `me` (the account signed in here), `roles` (the roles a collaborator can be given on this repository, or `null` when the forge gives everyone the same right there) and `collaborators` (`login`, `role`, and `pending: true` for an invitation not accepted yet). A non-zero exit says why in `error`: an unread list is not an empty one, so say it, and add or remove nothing until it reads.

Display the list to the user. Format example:
> ## 👥 Current collaborators on `{repo}`
>
> 1. **you** - admin (owner)
> 2. **alice** - write (can commit, push, open pull requests)
> 3. **bob** - invitation sent, not accepted yet
>
> _Total: 3_

If there's only the owner (you), tell the user:
> ## 👥 Current collaborators
>
> You are the only collaborator on `{repo}` for now.

---

## Step 3 - Ask what the user wants to do

Tell the user:
> What would you like to do?
>
> - **Add a collaborator** - give me their **username** at {displayName} (e.g. `alice`).
> - **Remove a collaborator** - give me their **username** or their number in the list above.
> - You can do both in a single sentence, for example: *"Add charlie and remove bob"*.
> - Or reply **nothing** / **skip** to exit without changing anything.

Add how to do it by hand, from the forge module's own sheet: `node "$FORGE" requirements` gives its path in `setup`; read its section `#collaborators` and say it in plain words (where to add someone, where to remove them).

Wait for the user's response.

---

## Step 4 - Process the user's request

Parse the user's natural-language response. Identify each requested action (additions and removals can be combined in one message).

### For each ADD action

Before the first invitation of this run, say once, in plain words: whoever can push code to this repository can deploy code that reads **every** variable of this site, secret ones included (the site's key only reaches this site, but the site itself reads its secrets). So only invite people you would trust with this project's secrets. Never claim a variable marked secret at the host is out of a collaborator's reach.

```bash
node "$FORGE" invite --login "<username>" --project-dir "<project-root>"
```

The forge sends an invitation, and the facade reads the list again before saying it is sent. Add `--role "<role>"` only when the user asks for one, and only a role from the `roles` of Step 2: when `roles` is `null`, the forge gives every collaborator the same right on this repository (they can commit, push, open pull requests and trigger the deployment), so there is no role to choose; say so if the user asked for one. When `roles` is a list, the default is the one that writes without administering (the answer's `role` says which was given); describe each role from the sheet's `#collaborators` section if the user hesitates.

After each successful add (exit 0), confirm with the answer's `role`:
> ✅ Invitation sent to **{username}** ({role}). They'll receive an email from {displayName} to accept before they get access.

If it fails (unknown account, refused), report the `error` and continue with the other actions.

### For each REMOVE action

If the user gave a number from the list, resolve it to a username first.

```bash
node "$FORGE" remove --login "<username>" --project-dir "<project-root>"
```

It removes the access, or cancels the invitation not accepted yet, then reads the list again, pending invitations included: `state: "removed"` only once the forge no longer lists the person. A non-zero exit means the access may still be there: say so with the `error`, never "removed". The account signed in here is refused (a person never removes their own access); to hand the repository over, the sheet's `#transfer` section says how.

After each verified remove, confirm:
> ✅ **{username}** has been removed from the collaborators.
>
> ⚠️ Important: they can no longer push or trigger a deploy. **But the deployments they already triggered stay online** - nothing is rolled back automatically. If you want to remove a specific deployment, do it manually from the site's page at the host (`node "${CLAUDE_SKILL_DIR}/../../scripts/host/host.mjs" dashboard --project-dir "<project-root>"` gives its address).

---

## Step 5 - Loop or finish

After processing all the user's actions, ask:
> Would you like to do anything else? (add / remove / skip)

If yes → return to Step 2 (re-list to show the updated state).
If no → continue to Step 6.

---

## Step 6 - Final summary

Show the updated collaborator list one last time (re-run Step 2's command), then:

> ## ✅ Done
>
> Here's how to manage your collaborators going forward:
>
> - **With me**: just run `/add-collab` again any time.
> - **Manually on {displayName}**: (the sheet's `#collaborators` section, in plain words: where to add someone, where to remove them)
>
> *(Only when the deployment chain is in place. In the code-only way of Step 0, say instead, in the person's language: "The collaborators you added can push code to the repository. They cannot put the site online: that stays a gesture of your own Hypervibe, from this computer.")*
>
> All the collaborators you added can now deploy without an account at the host: on every push to a branch, the repository's automations build a preview; on every push to its main branch, they deploy to production. Whoever may push or merge into the main branch publishes: where the forge protects it (some forges do, for free: the sheet's `#barrier` section), only a maintainer, a developer's changes waiting for a merge request that a maintainer merges.
