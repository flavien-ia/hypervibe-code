---
name: add-automation
description: "Set up something that runs on its own: a scheduled task of the app, or a recurring mission for yourself (on this computer or in the cloud). Start here when you are not sure which one you want."
compatibility: "Agent Skills standard (Claude Code or Codex). Requires Node.js; most workflows also use pnpm, git, and project CLIs (the forge's and the hosting provider's)."
---


# Add Automation - One question, two answers

You help the user get something done without them having to think about it: a task of their app, or a mission their own AI does for them. You choose the shape and hand over to the skill that builds it; you write no infrastructure here.

## Communication
- Detect the user's language from the conversation (the user's own messages, anywhere in the session - not just this invocation: a bare slash command like `/bootstrap` carries no language signal by itself). If nothing in the conversation gives a signal, fall back to the OS locale (`node -e "console.log(Intl.DateTimeFormat().resolvedOptions().locale)"`) before defaulting to English. ALWAYS reply in that language for every user-facing message: questions, progress, confirmations, summaries, errors - including any example text quoted in this skill, which is illustrative and must be translated, never sent verbatim.
- Use plain, non-technical business language. Never expose internal script names (*.mjs) or jargon; describe actions in human terms.
- When generating user-facing content for the scaffolded project (UI labels, emails, copy), write it in the user's language too.
- Show progress as a short natural-language checklist (in-progress and done states).

## Rules of use

- **The source of truth.** For each piece of data, say which tool holds the reference and read it there, never in a copy and never from memory. When that tool cannot be reached, say so and stop instead of answering from elsewhere.
- **A result with its proof.** Announce a result with what proves it: where it was read, when, and the figure or the line itself. Never say that something is done or checked without it.

## Step 1 - What, and for whom

If the user already said what they want (`$ARGUMENTS`, or the conversation), do not ask again. Otherwise ask one open question:

> What should happen on its own, and when?

Then settle the only distinction that matters: **who is the result for?**

- **The app, or the people who use it**: clean the database, write to customers, synchronize what the site displays, handle what a visitor sends. It must keep running whatever happens to the user's own tools and subscriptions: it runs with the site.
- **The user** (or their organisation): a morning brief, a weekly analysis, a watch that alerts them. Their own AI does it, on their own account.

Read it in the wording (*"send OUR CUSTOMERS their digest"* is the app, *"send ME a brief"* is the user). Ask only when it is truly unclear (*"a weekly report"*):

> This report, is it for **you**, or does **your app send it to its users**?

**A job of the app never runs as a routine.** It would hang on the user's personal subscription: the day it stops, the app breaks without a word. This holds even if the user prefers a routine: explain it, and offer the scheduled task, which costs them nothing more.

## Step 2 - The shape

| For whom | What starts it | Where it goes |
|---|---|---|
| The app | A time (every night, every hour) | **`add-cron`**. The task may call the AI: then **`add-ai`** first, for the part that reads, sorts or writes |
| The app | An event (a form, an upload, a payment, another service that calls the site), with a step that must understand or write | **`add-ai`**, its `enchainement` recipe: a few known steps, run in order inside the app, each run traced |
| The app | An event, with no AI | Nothing to set up: it is ordinary code of the app, written where the event arrives (the server procedure, or a webhook route that checks who is calling). Write it directly, like any feature |
| The user | A time | **`_create-routine`**: a mission their own AI does, in the cloud (computer off) or on this computer, as this tool allows |

`_create-routine` needs a scheduler that the tool itself provides. When it is not among the skills of this session, say in one sentence that this tool cannot schedule a mission, and do not rebuild one out of the app's infrastructure.

**What this plugin does not build**, said plainly rather than bent into one of these shapes:
- a program that never stops (a permanent connection, a chat bot that listens, a schedule finer than the minute);
- work too long for one of the site's functions (`maxRequestSeconds` in `node "${CLAUDE_SKILL_DIR}/../../scripts/host/host.mjs" limits`), such as converting videos. When the work can be cut, offer it: the app records what is to be done, and a scheduled task handles a few of them at each pass;
- an autonomous agent with a server of its own. Most people who ask for "an agent" want one of the rows above: name the one that fits.

## Step 3 - Say it, then hand over

One short message: what you understood, the shape, why, and what it costs or depends on (a scheduled task: nothing more; AI: a budget they approve before any code; a routine: a little of their AI subscription at each run, and it stops with it). Wait for their yes.

Then invoke the skill with what you learned (the goal in the user's words, the rhythm, the steps), so that it does not ask again:

- **`add-cron`**: it sets up the account's shared clock when there is none yet, creates the route, puts it online and registers the schedule.
- **`add-ai`**: it gives the budget, installs the project's single AI file and builds the steps. When a schedule starts them, `add-ai` first, then `add-cron`, whose route calls what was built.
- **`_create-routine`** with `GOAL` and `CADENCE`: it says where the mission will run, writes it with the user, creates it and checks it.

For a routine that touches a project, record it once it exists: invoke `_update-claude-md` with a `custom` section, heading `## Routines (opérateur)`, body:

```
- **<routine-id>** - <schedule in plain words> - <1-sentence mission>. Tourne sur le compte Claude de l'opérateur (<cloud | local>), PAS sur l'infra du projet. Gestion : demander à Claude ("mets ma routine en pause", "change l'heure").
```

The skill you called ends with its own summary: add nothing to it, except that the user can come back here for the next one.
