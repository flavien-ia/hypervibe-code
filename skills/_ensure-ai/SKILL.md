---
name: _ensure-ai
description: "Internal - guarantees the project can call a model through its single AI brick (src/server/ai.ts), whichever provider its stack names: a validated budget, a spending cap held outside the project's code, and the provider's no-training guarantee. Not meant to be invoked directly by users."
user-invocable: false
allowed-tools: Bash, Read, Write, Edit, Glob, Grep, AskUserQuestion
compatibility: "Agent Skills standard (Claude Code or Codex). Requires Node.js 18+. Needs an account at the AI provider of the project's stack; its key is read from the vault when it is there, and its sheet says how to make it otherwise."
---

# Ensure AI - The single brick, and its three guardrails

You guarantee that the project can call a model **through one file and one key**,
and that the three guardrails hold. Every skill that needs intelligence calls
you first, so that no skill ever opens its own route to a provider.

You are **silent when there is nothing to do**. A project that already has its
brick gets no dialogue: you add the usage entry and hand back.

Every gesture below goes through the AI facade, which answers for the provider
the project's stack names (its module, behind `scripts/ai/ai.mjs`). Set it once
in every Bash block you run:

```bash
AI="${CLAUDE_SKILL_DIR}/../../scripts/ai/ai.mjs"
```

## Communication
- Detect the user's language from the conversation (the user's own messages, anywhere in the session - not just this invocation: a bare slash command like `/bootstrap` carries no language signal by itself). If nothing in the conversation gives a signal, fall back to the OS locale (`node -e "console.log(Intl.DateTimeFormat().resolvedOptions().locale)"`) before defaulting to English. ALWAYS reply in that language for every user-facing message: questions, progress, confirmations, summaries, errors - including any example text quoted in this skill, which is illustrative and must be translated, never sent verbatim.
- Use plain, non-technical business language. Never expose internal script names (*.mjs) or jargon; describe actions in human terms.
- When generating user-facing content for the scaffolded project (UI labels, emails, copy), write it in the user's language too.
- Show progress as a short natural-language checklist (in-progress and done states).

## The three guardrails, and where each one lives

They are not of the same nature, which is why they cannot all live in a script:

| Guardrail | Nature | Where it is applied |
|---|---|---|
| A budget the user validated | A conversation | Step 3 of this skill: an estimate from the provider's live catalogue, and the user says yes to a number |
| A key whose cap is held outside the project's code | Infrastructure | Step 4: the key is made with a cap the provider holds, or capped by hand at the provider, with its procedure, before any code calls it |
| No training on the data, cost log, token ceiling | Shipped code and the provider's policy | Step 5: the brick written from `templates/ai/ai.ts` by the facade |

The guarantee is **structural**: every skill goes through here, so no call can
escape them. It is never enforced by policing the user's code.

## The contract with the calling skill

**Input** the caller provides (it never asks the user for these again):

| Field | Values | Meaning |
|---|---|---|
| `USAGE` | identifier, e.g. `chat`, `enchainement_tri_tickets` | The `MODELES` entry to guarantee. One usage = one entry = one model + one token ceiling |
| `PROFIL` | `chat` / `traitement` / `generation` / `qr` | Shapes the estimate and the token ceiling |
| `PAR_JOUR` | a number | Expected calls per day, for the estimate |
| `DONNEES_PERSONNELLES` | `oui` / `non` | If `oui`, the free tier is off the table and the GDPR entry is mandatory |
| `CIBLE` | `app` (default) | Where the brick goes |

**Output** you hand back:

| Field | Values |
|---|---|
| `MODE` | `brique` (the project calls through `src/server/ai.ts`) or `direct` (the project deliberately calls a provider itself) |
| `FOURNISSEUR` | the provider `which` names, or the one chosen in the opt-out |
| `MODELE` | the model id bound to `USAGE` |
| `PLAFOND` | the cap on the key, with its currency (`DEVISE`), when there is one |

When `MODE` is `direct`, the caller writes its model call **following the
project's existing pattern**, and never proposes the brick again.

---

## Step 1 - Situate the project (silent)

1. Invoke **`_detect-project-root`** -> `PROJECT_NAME`, `WEB_DIR`, `IS_MONOREPO`, `IS_NEXTJS`.
2. Ask the facade which provider answers here, and what it promises:

```bash
node "$AI" which --project-dir "<project-root>"
```

Keep `provider` (`FOURNISSEUR`), `displayName`, `keyEnv` (the variable the key
lives in), `currency` (`DEVISE`), `capped` (`provider`: the provider holds the
cap; `by-hand`: the person sets it at the provider, Step 4), `costSource`,
`residency`, `training`, and `setup`, the provider's sheet: read its sections
when an answer below points at one (`procedure`).

3. Read what the project's manifest already records:

```bash
node "$AI" inventory --project-dir "<project-root>"
```

Four outcomes, and only the last opens a dialogue:

- A key with `mode: "direct"` -> **the user has already chosen a provider in
  the past.** Hand back `MODE=direct` with its provider. Say nothing: the
  decision was made, re-litigating it at every skill would be nagging.
- `<WEB_DIR>/src/server/ai.ts` exists and the site's key is at the provider
  `which` names -> go to **Step 6** (add the usage).
- `<WEB_DIR>/src/server/ai.ts` exists and the site's key is at **another**
  provider -> the project changed stack: see **When the stack changed**, below.
- None of these -> check for a legacy setup before continuing to Step 2.

### The legacy case (a project from before the brick)

Some projects were wired with a provider key in their `.env` and calls written
inline, because that is what an older version of this plugin did:

```bash
grep -lE "^(ANTHROPIC|OPENAI)_API_KEY=" "<project-root>/.env" 2>/dev/null
```

If a key is there and there is no `src/server/ai.ts`, do not silently install a
second route to a model beside the first. Offer, once:

> This project already calls <provider> directly, from an earlier setup. I can
> **bring those calls into a single file** with a spending cap, a cost log per
> feature, and one place to change model later. Nothing changes for your users.
> Or I keep your current setup and add to it. Which do you prefer?

- They accept -> continue at Step 2, and once the brick is installed, move the
  existing calls onto `appelerIA` (same behaviour, one route) rather than
  leaving two.
- They decline -> record the choice as in **Step 7** and hand back `MODE=direct`.
  Never ask again.

### When the stack changed

The models of one provider are not another's: their identifiers differ, and so
do their prices. Never switch in silence. Say it once:

> This project's AI was set up with <old provider>, and its stack now names
> <new provider>. Moving means a new key there, new models for each feature
> (<the MODELES entries>), and the old key revoked once the new one works.
> Shall I move it, or keep it as it is?

- They accept -> Steps 2 to 5 with the new provider (Step 5 with `--force`, the
  `MODELES` entries set again with the new provider's models, one per usage,
  shown to them), then revoke the old key (`node "$AI" revoke --id <id> --provider <old provider>`,
  which asks for confirmation), only once a first call through the new brick
  answered.
- They decline -> hand back `MODE=brique` with the old provider, and change
  nothing.

## Step 2 - The account, said early (does NOT block)

```bash
node "$AI" status --project-dir "<project-root>"
```

- `signedIn: true` and nothing `missing` -> say nothing, proceed.
- `reason: "vault-closed"` -> follow **`_ensure-vault`**, then retry.
- `reason: "unreachable"` with a vault that answered neither the key nor its
  absence -> say its `detail` in plain words and stop here: never the one-time
  setup of the provider's sheet, which would file a second key over the first.
- `reason: "no-key"` -> no key yet. Say it NOW, in one sentence, from the
  section `#prepare` of the provider's sheet, rather than at the end once the
  budget is agreed:

  > Heads up before we start: an **<the provider's account>** will be needed.
  > I will ask for it once we know what to build and what it costs.

- `missing` lists rights -> the account's key lacks what the AI needs: say so,
  and follow the section its `procedure` points at (it is the key /start-hypervibe-code made:
  one right to tick there).

Why here and not later: discovering at the moment of installing that an account
must be created, once the model is chosen and the budget agreed, is the kind of
surprise that makes people abandon halfway. The estimate that follows is worth
running either way, so this check never blocks.

## Step 3 - The budget, before a single line of code

```bash
node "$AI" estimate --tier eco --profile <PROFIL> --per-day <PAR_JOUR> --project-dir "<project-root>"
node "$AI" estimate --tier quality --profile <PROFIL> --per-day <PAR_JOUR> --project-dir "<project-root>"
```

and `--tier free` only when `DONNEES_PERSONNELLES=non` (a provider without free
models answers no line, with a `note`: say it in one sentence). Then show a real
comparison, in the answer's `currency`:

> For about 50 uses a day, here is what it costs per month:
>
> | Tier | Model | Per use | Per month |
> |---|---|---|---|
> | Éco | <lines[0].id> | <lines[0].perCall> | **<lines[0].perMonth>** |
> | Qualité | <lines[0].id> | <lines[0].perCall> | **<lines[0].perMonth>** |
>
> Éco is the right default for classifying, extracting, summarising. Qualité
> earns its price when the answer is read by a customer.
>
> I suggest a **cap of <suggestedCap> <currency> per month**: enough for a
> normal month, and it stops an abnormal one dead.

Prices come from the provider's catalogue at that moment: never quote one from
memory, it will be wrong. The estimate already carries a 30 % margin. Say where
the data goes (`residency`) and how training is refused (`training`) in one
sentence each, in plain words.

**Wait for the user to pick a tier and a cap.** This is the one blocking
decision, and it is the first guardrail.

If the user answers that they would rather call a provider directly (they
already have an OpenAI or Anthropic account, an internal policy imposes one,
they simply prefer it), go to **Step 7**. Never insist, and never block.

## Step 4 - The capped key

```bash
node "$AI" create-key --name "<PROJECT_NAME>" --cap <amount> --models "<model id>" \
  --project-dir "<project-root>" --record-in "<project-root>"
```

The facade's module creates the key, writes it into the project's `.env` and
pushes it to the site's hosting **itself**, then records it in the project's
manifest (`--record-in`: kind `ai-key`, its identifier and its provider, never
the key). It never returns the value, to anyone: the secret does not cross the
process boundary, so nothing downstream can print it, not even by crashing.
Report `id`, `cap`, `currency` and the `journal` lines, nothing else.

- Exit 0, `capped: "provider"` -> the provider holds the cap: move on.
- Exit 0, `capped: "by-hand"` -> the key exists, and **its cap is the person's
  gesture at the provider, now, before any code calls it**. Walk them through
  `capSteps` (the section `procedure` points at says the same, with the page),
  with the cap they validated, and **wait until they say it is set**. Only then
  go to Step 5. If they cannot do it now, stop here and say the key stays unused
  until then: never install the brick on a key without its cap.
- `expiresAt` is a date (exit 0) -> the provider's account caps the life of its
  keys, and the site's AI features stop that day unless the key is renewed
  before. Put the date on the clock, which emails a reminder 30, 14, 7, 3 and 1
  day(s) before (the guardrail asks: say first what is about to happen):

  ```bash
  CLOCK="${CLAUDE_SKILL_DIR}/../../scripts/clock/clock.mjs"
  printf '%s' '{"project":"<PROJECT_NAME>","task":"expiry-ai-key","kind":"expiry","schedule":"0 7 * * *","expiresAt":"<expiresAt>","what":"ai-key"}' | node "$CLOCK" register --project-dir "<project-root>"
  ```

  `registered: true` → say in one line that an email will come 30 days before the date (plus "no address receives the clock's emails yet: `/quotas` sets one" when `alert` is `missing`). `registered: false`, or a non-zero exit → say plainly that the project's AI key expires on <date> and that nothing will remind them. No date in the answer: the key does not expire, nothing to do.
- Exit 1 with `written: false` -> the key could not be written. Follow the
  section its `procedure` points at (revoke it and rerun, or nothing to do when
  the module deleted it itself): never go fetch the value by hand to paste it
  somewhere.
- Exit 2, `reason: "vault-locked"` -> follow **`_ensure-vault`**, retry.
- Exit 2, `reason: "vault-unreadable"` -> the vault could not be read, which is
  not an absent key: say its `error` and stop. Never the one-time setup.
- Exit 2, `reason: "key-absent"` -> the one-time setup of the provider's sheet
  (its section `procedure` points at): walk the user through it step by step,
  the value typed in the masked window it gives, never in the conversation, then
  rerun this command. Only then: the vault said the item or its field is not
  there.
- `reason: "rights"` -> the account's key may not make it: the section its
  `procedure` points at says which right to add.
- Exit 7, `reason: "admin-gesture"` -> this harness does not make keys: say the
  `error` and stop.

## Step 5 - Install the brick

1. Write the brick from its template, with what the provider says (its address,
   the fields it adds to each request, the key's variable, its currency, and the
   prices of the model when the provider reports only tokens):

   ```bash
   node "$AI" brick --out "<WEB_DIR>/src/server/ai.ts" --app "<PROJECT_NAME>" --models "<model id>" \
     --project-dir "<project-root>"
   ```

   Add `--only <provider ids>` only when the user states a residency or provider
   requirement and the provider routes between several (its sheet says so): the
   list restricts routing, at the cost of availability. Then replace the line
   `// __MODELES__` with the entry of Step 6.
2. **The cost log.** Append `templates/ai/schema-snippet.ts` to
   `<WEB_DIR>/src/server/db/schema.ts`, then `pnpm db:push`. If the project has
   no database, say the cost log needs one and offer `/add-db`; the AI works
   without it, blind.
3. Add the key's variable (`keyEnv` of Step 1) to `src/env.js` (server section),
   following the file's existing pattern.
4. GDPR and documentation:
   - `node "$AI" subprocessor --apply --project-dir "<WEB_DIR>"` (the provider's
     entry in the privacy registry, as its module words it).
   - `node "$AI" rules --project-dir "<project-root>"`, and invoke
     **`_update-claude-md`** with its line as a **Conventions** entry.
   - The key was recorded in the manifest by Step 4 (`--record-in`): nothing more
     for **`_track-resource`**.

## Step 6 - Bind the usage

Every intelligent feature is **one entry** in `MODELES`, and that is what keeps
the token ceiling and the cost log per-feature rather than global:

```ts
<USAGE>: { modele: "<model id>", maxTokens: <ceiling> },
```

Token ceiling by profile: `chat` 1200, `traitement` 600, `generation` 2000,
`qr` 400. Size it on the profile rather than leaving it wide: a provider that
checks the remaining budget against the maximum POSSIBLE output can refuse,
near the cap, a call that would have been cheap.

When the brick computes costs from prices (`const PRIX` is not `null`), a new
model needs its price there too:

```bash
node "$AI" prices --models "<model id>" --project-dir "<project-root>"
```

and add its line to `PRIX` (`entree` = `input`, `sortie` = `output`), with the
date of the answer in the comment above it.

**When the brick already existed** (you arrived here from Step 1), also check
that the cap absorbs the added volume: with `capped: "provider"`, read what is
left (`node "$AI" keys --project-dir "<project-root>"`); with `capped: "by-hand"`,
compare the cap the person set with the monthly estimate. If the new usage
clearly does not fit, say so in one sentence and offer to raise the cap where the
provider's sheet says. Never raise it silently: the cap is the user's decision,
and a cap raised behind their back is not a guardrail any more.

And check its streaming: when `diffuserIA` in `<WEB_DIR>/src/server/ai.ts` has no
`while (!donne)` in its `pull`, the brick dates from before the fix, and a streamed
answer can stop before its first word or never end. Replace that `pull` with the
one of `templates/ai/ai.ts`, adapting nothing else, run the project's type check,
and say it in one sentence. A `diffuserIA` the project has rewritten its own way:
show the difference and ask first.

Hand back `MODE=brique`, `FOURNISSEUR`, `MODELE`, `PLAFOND` and `DEVISE`.

## Step 7 - When the user wants a provider directly

Their project, their call. You never block, and you never make them feel
audited. Offer, in this order:

**First, the same brick with their transport.** They keep everything that
matters, only the destination changes:

> I can set it up on your <OpenAI | Anthropic> account. I would keep the same
> single file, `src/server/ai.ts`, so you still get the cost log, the token
> ceiling per feature, and one place to change your mind. Only the destination
> changes. Want me to do it that way?

If they accept, write `src/server/ai.ts` against their provider, keeping the
contract identical (`appelerIA`, the `MODELES` map, the `ai_usage` log with its
currency, the per-usage token ceiling, a clear message when the provider says the
quota is exhausted). The template is a model, not a straitjacket: what must
survive is the contract, not the fetch. Mention in one sentence that a spending
cap exists on their side too (project limits at OpenAI, workspace spend limits
at Anthropic), then drop it. Hand back `MODE=brique` with their `FOURNISSEUR`.

**If they refuse the brick as well**, record it and step back. Two writes, so
that no future skill re-opens the question:

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/manifest/manifest.mjs" add \
  --project-dir "<project-root>" --kind ai-key --name "<PROJECT_NAME>" \
  --field provider=<anthropic|openai> --field mode=direct \
  --added-by _ensure-ai --note "direct provider, chosen by the user"
```

and a **Conventions** entry through **`_update-claude-md`**:

> AI: this project calls the <provider> API directly, by explicit choice
> (<date>). The plugin's skills follow that choice and do not propose the
> plugin's AI brick.

Then hand back `MODE=direct` with the provider. The calling skill writes its
model call following the project's own pattern. Do not lecture, do not add a
warning: the choice is recorded, that is enough.

## What you never do

- Never write a model call yourself: you install and bind, the caller builds
  the feature.
- Never make a key without a cap, never install the brick on a key whose cap is
  still to set by hand, and never raise a cap without being asked.
- Never re-open a recorded decision.
- Never let a secret cross the conversation: keys go through the masked window
  or through the facade, which writes them itself.
- Never name a model from memory: the facade's answers are the list of the day.
