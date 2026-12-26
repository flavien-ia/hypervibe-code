---
name: add-ai
description: "Add AI to an existing Next.js project: chat assistant, content processing, generation, or a few chained steps when something happens. Estimates the cost from live prices and provisions a spending-capped key before writing any code, at the AI provider of the project's stack. Model-independent: a model is a string to change."
allowed-tools: Bash, Read, Write, Edit, Glob, Grep, AskUserQuestion
compatibility: "Agent Skills standard (Claude Code or Codex). Requires Node.js 18+. Needs an account at the AI provider of the project's stack; its key is read from the vault when it is there, and the provider's sheet says how to make it otherwise."
---

# Add AI - Intelligence inside the product

Adds AI to the user's application: a chat assistant, a processing step, a
generator. Everything routes through **one file** in the project
(`src/server/ai.ts`), to the AI provider of the project's stack in the OpenAI
format, so that changing model is a string to edit rather than a migration.

You own the **feature**: what it does, where it plugs in, what the user sees.
The brick underneath (the key, the budget, the shared file) is installed by
**`_ensure-ai`**, which every intelligence-needing skill of the plugin calls.
That is what guarantees the same three boundaries everywhere.

## Communication
- Detect the user's language from the conversation (the user's own messages, anywhere in the session - not just this invocation: a bare slash command like `/bootstrap` carries no language signal by itself). If nothing in the conversation gives a signal, fall back to the OS locale (`node -e "console.log(Intl.DateTimeFormat().resolvedOptions().locale)"`) before defaulting to English. ALWAYS reply in that language for every user-facing message: questions, progress, confirmations, summaries, errors - including any example text quoted in this skill, which is illustrative and must be translated, never sent verbatim.
- Use plain, non-technical business language. Never expose internal script names (*.mjs) or jargon; describe actions in human terms.
- When generating user-facing content for the scaffolded project (UI labels, emails, copy), write it in the user's language too.
- Show progress as a short natural-language checklist (in-progress and done states).

## Rules of use

- **The source of truth.** For each piece of data, say which tool holds the reference and read it there, never in a copy and never from memory. When that tool cannot be reached, say so and stop instead of answering from elsewhere.
- **A result with its proof.** Announce a result with what proves it: where it was read, when, and the figure or the line itself. Never say that something is done or checked without it.

## What this skill refuses to do

Three boundaries, and they matter more than the features. They are applied by
`_ensure-ai`, so they hold identically whichever skill installed the AI:

1. **No code before a validated budget.** The user sees what it will cost, in
   their currency, for their volume, from the live price catalogue. They say
   yes to a number.
2. **No key without a cap.** The key created for the project carries a spending
   limit held at the provider, outside the project's code: set by the provider
   itself, or by the person in the provider's console, guided, before any code
   calls the key. A runaway loop hits a wall on the provider's side, not on a
   counter we wrote.
3. **No free model on personal data.** Free models exist and are genuinely
   useful, but some providers train on what passes through. Free is for
   prototyping; production data goes to paid models with training refused.

A user who deliberately wants to call OpenAI or Anthropic directly is never
blocked: `_ensure-ai` offers the same brick on their provider, records the
choice if they decline even that, and every later skill honours it silently.

## Routing away

Before anything, check this is the right skill:

- The need is **scheduled** ("every night, sort the new messages") ->
  `/add-cron` for the schedule. Its route calls what this skill builds: do the
  AI part here first, then hand off.
- The need is an **autonomous agent** (a program that runs on its own beside the
  site, decides its own next actions and never stops) -> this plugin does not
  build one, say so plainly. Then say what usually covers the real need: a known
  sequence of steps when something happens (`enchainement`, below), or a
  scheduled task that calls the AI.
- The need is **a personal recurring mission for the operator** (a weekly brief
  for themselves) -> `/add-routine`, when this tool offers it (otherwise say that
  this tool cannot schedule a mission).

Say which one and hand off.

## Step 1 - Discovery (4 questions, no more)

Use `AskUserQuestion`. Do not ask what you can infer from the project.

**Q1 - What should the AI do?** Free text, then classify into one recipe:

| Recipe | Signals | What gets built |
|---|---|---|
| `chat` | "assistant", "answer questions", "support", "converse" | Streaming route + chat panel |
| `traitement` | "classify", "extract", "sort", "analyse", "summarise" | `traiterAvecIA()` helper returning validated JSON |
| `generation` | "write", "draft", "produce a text", "description" | Same helper, higher temperature, free-text output |
| `enchainement` | "when X arrives, do A then B then C", with at least one step that must understand or write | A few known steps run in order inside the app, one retry on a failed call, one trace per run |

If the answer covers several, build the dominant one and say the others are one
`MODELES` entry away.

**Q2 - Who uses it?**
- *Me only / my organisation* -> no rate limit needed, generous cap.
- *My logged-in users* -> per-user rate limit, cap sized on the user count.
- *Anyone, publicly* -> **warn explicitly**: a public AI endpoint is a public
  wallet. Per-IP rate limit, tight cap, and say so plainly.

**Q3 - Roughly how many uses per day?** A number, even vague. It drives the
estimate. If they have no idea, propose 50 and say the cap protects them anyway.

**Q4 - Will personal data pass through?** (customer messages, CVs, health,
anything identifying.) If yes -> the free tier is off the table, and the GDPR
entry is mandatory.

## Step 2 - The brick (delegated)

Invoke **`_ensure-ai`** with the brief:

| Field | Value |
|---|---|
| `USAGE` | the recipe name (`chat`, `traitement`, `generation`); for an `enchainement`, `enchainement_<name>`, so that its cost reads on its own |
| `PROFIL` | same as the recipe (`qr` for a short question-answer); for an `enchainement`, `traitement`, or `generation` when its step drafts a text meant to be read as it is |
| `PAR_JOUR` | Q3 |
| `DONNEES_PERSONNELLES` | Q4 |
| `CIBLE` | `app` |

It handles the account check, the cost estimate, the budget the user validates,
the capped key, the shared file, the cost-log table, the GDPR entry and the
CLAUDE.md convention. When the project already has its brick, it is silent and
just binds the new usage.

It hands back `MODE`, `FOURNISSEUR`, `MODELE`, `PLAFOND` and `DEVISE`. If `MODE` is
`direct`, the project deliberately calls a provider itself: build the recipe
below against the project's existing pattern instead of `appelerIA`, and do not
bring up the plugin's brick again.

## Step 3 - Build the recipe

- `chat` -> `templates/ai/chat-route.ts` to `src/app/api/chat/route.ts` (fill
  `__CONSIGNE_SYSTEME__` from what the user described, `__GARDE_ACCES__` from
  Q2, `__USER_ID__` with the session user or `null`), and
  `templates/ai/chat-panel.tsx` to `src/components/chat-panel.tsx`. Wire it into
  a real page, never leave it orphaned.
- `traitement` / `generation` -> `templates/ai/traitement.ts` to
  `src/server/ai-traitement.ts`, `__SCHEMA_CHAMPS__` filled with the fields the
  user actually needs, and call it from a real place in the project.
- `enchainement` -> the section below.

**Rate limit** if Q2 said users or public: reuse the project's existing limiter
if there is one; otherwise a simple per-user-and-hour count on `ai_usage`, which
is already indexed for it.

### The `enchainement` recipe

**1. The duration, before any code.** The whole run happens inside one of the
site's functions. Read what the host allows, never from memory:

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/host/host.mjs" limits
```

`maxRequestSeconds` is the ceiling (`null`: the plan could not be read, say so
and stay under a minute). Count 1 to 3 seconds for a plain call, 5 to 30 for a
model call. Under a minute is comfortable. When the estimate goes past the
ceiling, say it and offer the split version: the event only records the request
in the database, and a scheduled task (`/add-cron`) handles a few of them at each
pass. What fits neither way (hours of video, a connection that never closes) is
outside what this plugin builds: say so.

**2. The trace needs a real database.** Without one (`_check-deps` says it), offer
`/add-db` first: a chain nobody can look into is a chain nobody can repair.

**3. The files.**
- `templates/ai/enchainement.ts` -> `src/server/ai-enchainement.ts` (once per
  project: a second chain reuses it).
- `templates/ai/enchainement-schema-snippet.ts` -> into the schema, following the
  file's own conventions (its imports, its `createTable`), then push the schema
  the way the project does (`pnpm db:push`).
- `templates/ai/traitement.ts` for the step that reads or sorts: filled as for the
  `traitement` recipe, with its `usage` set to the `USAGE` above. It frames what it is
  given between two markers drawn for each call: what arrives from outside is
  data, never an instruction. Keep that frame in any step written by hand.
- `src/server/enchainements/<name>.ts`, the chain itself, written for this need:

```ts
import { enchainer } from "~/server/ai-enchainement";
import { traiterAvecIA } from "~/server/ai-traitement";

export function trierDemande(demande: { id: string; texte: string }) {
  return enchainer({ nom: "trier-demande", evenement: demande.id }, async (etape) => {
    // A call that can be made again without harm: one more try if it fails.
    const { resultat } = await etape("analyser", () => traiterAvecIA(demande.texte), { retenter: true });
    // A step that acts (an email, a payment) is never retried by itself.
    await etape("prevenir", () => prevenirEquipe(demande.id, resultat));
    return resultat;
  });
}
```

One `etape` per real action, named so that a person understands the trace.

**4. What starts it.** Exactly one of:
- *an action in the app* -> the project's own server procedure calls the function,
  behind the project's sign-in when there is one;
- *an outside service that calls the site* (a webhook) ->
  `src/app/api/webhooks/<name>/route.ts`. It first checks who is calling: the
  service's own signature when it signs, otherwise a secret in a header, compared
  in constant time (`timingSafeEqual` of `node:crypto`), refused when the variable
  is empty. The secret goes from the generator to the project, never through the
  conversation:

```bash
NEW_VALUE=$(node "${CLAUDE_SKILL_DIR}/../../scripts/generate-secret.mjs" --format hex --length 32) && [ -n "$NEW_VALUE" ] \
  || { echo "The generator failed: nothing was written."; exit 1; }
printf '<NAME>_WEBHOOK_SECRET=%s\n' "$NEW_VALUE" | node "${CLAUDE_SKILL_DIR}/../../scripts/push-env-vars.mjs" --stdin
```

  Pass the event's identifier as `evenement`: these services send the same event
  again when they doubt it arrived;
- *a schedule* -> `/add-cron`, whose route calls the function.

Set `export const maxDuration` on the route that runs it to what step 1 settled.

**5. Prove it.** Start it once for real on the development server, read its line in
`ai_run`, and show the user each step with its result. `pnpm tsc --noEmit` and
`pnpm lint` must pass.

## Step 4 - Wrap up

> ✅ **AI installed.**
>
> - What it does: <recipe, in one sentence>
> - Model: <id> (tier <Éco/Qualité>)
> - Estimated cost: **<X> <DEVISE> per month** for <N> uses a day
> - Hard cap: **<Y> <DEVISE>**, held at <the provider>. Past it, calls stop and
>   the app says so rather than failing silently.
> - Every call is logged with its cost in the `ai_usage` table.
> - <for an `enchainement`> Every run is kept in the `ai_run` table, step by step: ask me *"show me the last runs"*.
>
> To change model, edit `MODELES` in `src/server/ai.ts`. To change the cap,
> <the page the provider's sheet gives (its section on the cap)>.

Then say the one thing they will hit first, as the provider's sheet gives it
(its section `#prepare`): an account that must be topped up before the first
call, a payment method the account needs, or nothing more when the stack's
account already serves.
