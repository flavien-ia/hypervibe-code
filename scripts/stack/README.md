# scripts/stack - the seam

The harness talks to the outside world through **capabilities**: a vault, a host, a database, a storage, a clock, a forge, a DNS zone, an email sender, a domain's registrar (detected domain by domain, never chosen in a manifest). Each capability has a **contract** (its verbs, their results, their exit codes), and each provider is a **module** that implements the contract, in one folder:

    scripts/<capability>/providers/<provider>/
      index.mjs    the verbs of the contract, and a `meta` object
      SETUP.md     what a person does once to use this provider, read on demand by the orchestrating skill
      ...          whatever else the module needs (CLI lookup, session handling)

Skills and scripts never name a module. They call the capability's **facade** (`scripts/vault/vault.mjs`, ...), which asks `resolve.mjs` which module answers here.

## Who chooses

`resolve.mjs` reads, first one that speaks wins: the `HYPERVIBE_STACK_<CAPABILITY>` environment variable (benches and recettes), the project's `.hypervibe/stack.json`, the machine's `~/.hypervibe/stack.json`, the harness's `stack.default.json`, then the built-in fallback of `contract.mjs`.

**No manifest anywhere means today's stack.** An installation that predates the seam does not notice it.

A manifest entry is a provider name, or an object with its options:

    { "vault": { "provider": "<a vault module>", "account": "<the account it opens>" }, "host": "<a host module>" }

A project manifest can arrive with a clone: it picks a module by name, among the ones this harness ships and the ones the person approved on this machine (below), never a path, and it cannot choose the vault.

### Several stacks on one machine

The first level of the machine's manifest IS a stack. The manifest may name it (`"stack": "<id>"`), and then carry the OTHER stacks set up on this machine under `stacks`, each the modules of its capabilities under its id:

    { "stack": "<id>", "host": "<a host module>", "stacks": { "<another id>": { "host": "<another host module>" } } }

Every stack is read and written in one place: the first level for the stack it names, `stacks[<id>]` for another. `stacks` never carries the first level's own stack.

- A manifest with neither `stack` nor `stacks` is a machine from before: it reads exactly as it always did, and nothing here applies.
- A manifest with `stack` alone is a machine with one stack, named.
- A manifest with `stacks` and no `stack`, a `stacks` that carries the first level's name, or an id that is not one (lowercase letters, digits and dashes): malformed, exit 1.

The machine's manifest then answers for ONE stack, the one in view, and the order of the sources stays the same:

1. `HYPERVIBE_STACK_<CAPABILITY>`, as before.
2. The project's `.hypervibe/stack.json`, for what it names itself. It may also say which stack the project lives on: `"stack": "<id>"` at its first level, an id and nothing else (it is no capability's entry, and carries no option).
3. The machine's manifest, in the stack in view: the one the project's manifest names; else the one `HYPERVIBE_STACK_ID` names in the environment (a command with no project; `readiness.mjs --stack <id>` sets it); else the machine's only stack. With a stack in view, that stack and no other: what it does not say goes on to the next source, and nothing is ever read, nor written, in another stack.
4. The harness's `stack.default.json`, then the built-in fallback.

What is refused, where it is read, rather than answered by the wrong provider:

- a stack named (by a project or by `HYPERVIBE_STACK_ID`) that the machine does not carry: exit 7, the stacks it carries listed, its first level's first;
- a stack named on a machine that names none (a machine from before, or one with no manifest: the message says which): exit 7. The harness's startup is to run again on that machine: it names its stack;
- a project's manifest and `HYPERVIBE_STACK_ID` that name two different stacks, a marker or a variable that is no id: exit 1.

These three hold everywhere, even beside `HYPERVIBE_STACK_<CAPABILITY>`.

**No stack in view on a machine that carries several: nothing is guessed.** What each stack WOULD answer for the capability is compared: its module, its preset and its options, the harness's `stack.default.json` and the fallback playing for a stack that says nothing. The same answer in each: the first level answers. Anything else is refused (exit 7, each stack with its answer): two modules, or the same module at two addresses. A stack that says nothing and falls, by the fallback, on the module the other one names with the same options raises no question.

A project that names its module keeps the machine's settings for that module (the address of a forge, which a project's manifest may not carry). With a stack in view they are read in that stack, never in another. **A module names no stack**: with none in view on a machine that carries several, what each stack would GIVE that module is compared by the same rule (its settings where it answers with that module, none elsewhere). The same in each, and they come along; anything else is refused (exit 7). So the settings of the one stack that carries a module (a second forge's address, a zone's account) are never given to a project that did not name that stack: the project says which stack it lives on (`"stack"`), and reads them there.

**Nothing is written without a stack in view** on a machine that carries several: a place to write is designated by the stack in view, or by the machine's only stack, and by nothing else (`dns.mjs account --set` then refuses, exit 7, and asks for the stack; nothing is recorded).

The vault is the machine's, never a stack's: none of this touches it, and `resolve.mjs vault` answers whatever the stacks say.

On a machine that names its stacks, every answer says the stack it was read in (`stack`, in `--json` and `--all`). `resolve.mjs --all` with stacks left to name prints what resolves, marks each capability that waits for a stack (`unresolved`), names them in its message and exits 7. `readiness.mjs plan|check` stops before anything else is read when the stack named (by `--stack <id>`, by the environment, or by the manifest of the project of `--project-dir`) is not one of the machine's (`{error, stacks}`, exit 7 or 1).

A facade that reads the machine's manifest itself (the zone account recorded for this machine, the organisation's sender) asks `machineEntry(capability, { projectDir, env })` of `resolve.mjs`: the machine's entry in the stack in view, by the same rule and with the same refusals, and the place to write it back (`modules`, null when none is designated). With several stacks and none in view it answers what they would all answer, or refuses; what a project's manifest names for the capability designates no stack there either (the organisation's sender is not told to a project that names neither its stack nor a sender the machine knows). On a machine that names no stack it answers the first level's entry exactly as those facades always read it.

One limit is inherited, and stays: `dns.mjs account --set` records the account in the dns entry of the stack in view (or of the machine's only stack), and REPLACES that entry when it names another zone host than the one the command works with (it always did so at the first level).

`preset.mjs apply <preset> --replace` moves the first level to another stack: on a manifest that names its first level, the name follows (`named` in its answer), and the move is refused when the machine already carries that stack among its others. A manifest that names no stack is never given a name there, and `pin` never writes a project's `"stack"`.

## What goes with what

`companions.mjs` says which modules work with the SAME ACCOUNT as another one: those whose account key is kept under the same name (`meta.secret.item`, or what `secretFor(options)` names for a preset). One item per account, whatever the capability, so nothing there names a provider.

It serves when something is being CHOSEN, never to resolve: `resolve.mjs` reads what was chosen and nothing else. First use: when nobody chose the clock of a project being created, the clock facade writes in the project's manifest the one that works with the same account as the project's site (`clock.mjs settle`), and it is read like any other choice from then on. Several modules for one account: nothing is taken without being named.

`account-keys.mjs` says, for the stack resolved here, which key each module works with and what that key must be allowed (each module's `requirements().secrets`: the lines a person ticks where the key is made, `rights`, or plain words, `need`), grouped by vault item: a key that several modules share is made ONCE, with every module's lines, and no right is written anywhere but in the module that needs it (lot 8, step 8e). What is not a capability's module and works with such a key declares its own lines next to its code (`DECLARATIONS`); they join a key the modules compose, and never make one.

## Is the stack ready?

`readiness.mjs` answers for the whole stack, whatever its providers (19/11/2026: `/start-hypervibe-code` is an orchestrator of what is generic). `plan` says what to prepare before anything is asked: for each capability, its module, its tools, its keys, and the "Before you start" section of its sheet (`{#prepare}`: the account, the payment, a cost with the day and the page it was read on, the time). `check` asks each facade where it stands and answers, capability by capability, `ready` or the named list of what is missing, each with the section of a sheet to follow. A capability is ready when its facade is signed in AND every right its gestures need was read at the provider (`missing` empty in its status): a key in the vault proves nothing. A key several modules share is one line of `keys`, made or completed in one visit.

What `/start-hypervibe-code` does for a capability, whatever its provider, lives in that capability's own sheet (`scripts/<capability>/START.md`, and `scripts/stack/START.md` for the keys and the tools); what is particular to a service lives in its module's `SETUP.md`. A new module needs nothing in `/start-hypervibe-code`: its sheet opens with `{#prepare}`, its `status()` says `missing` when its key's rights can be read, and `test-stack-readiness.mjs` holds both.

## Two kinds of verbs

- The capability's own verbs (read a secret, provision a database, deploy), described in `scripts/<capability>/contract.mjs`.
- The **common verbs** every module answers (`requirements`, `status`, `inventory`, `quotas`, `snapshot`, `remove`, `rules`, `subprocessor`), so the cross-cutting scripts loop over the resolved modules instead of knowing every provider. A verb that makes no sense for a module goes in `meta.notApplicable`.

"Not supported" is a legitimate answer: a module throws `unsupported(provider, verb, procedure)` (exit code 6) and the procedure tells the person how to do it by hand.

## Adding a provider

1. Create `scripts/<capability>/providers/<name>/index.mjs` and `SETUP.md`.
2. Add the module as a subject of the capability's conformance recette (`tests/test-<capability>-contract.mjs`). The provider is done when the same suite passes on it.
3. Declare it where the seam and the guardrail look for it: its words and its folder in `PROVIDERS` of `tests/test-provider-seam.mjs` (a module folder no provider declares fails that recette), and its management API's host in the guardrail (`MANAGED_API_HOSTS` or `REGISTRAR_APIS` of `hooks/rules.mjs`, with its lines in the solo's OpenCode table, `hooks/opencode.permission.json`; a registrar or a sender module says its host in `meta.guard`).
4. Nothing else changes: no skill, no other script. If one has to, the contract is missing a verb.

## The person's own modules

A module may also live outside the harness, in `~/.hypervibe/modules/<capability>/<name>/` (25/12/2026, experimental): a service this harness does not ship, that an update never touches. Four files hold it, and nothing else knows about it:

- `modules.mjs`: the ONE place where a module is found, the harness's or the person's. Nothing else builds the path of a `providers` folder (a recette holds it). It also keeps the approvals (`approved.json`: the digest of the content, the print of the contract, the hosts, the vault items) and says why a module cannot be used.
- `conformance.mjs`: what a module must be. The recette plays it on every module shipped here, `own-modules.mjs` on the person's: a rule added there is a rule for both.
- `kit.mjs`: what the harness lends, imported as `hypervibe/<file>`. **It is a public surface**: a file leaves it, or loses an export, only with an entry of the changelog. So do the contracts, once someone has written a module.
- `own-modules.mjs`: the commands (`list`, `copy`, `check`, `approve`, `use`, `remove`, `review`), driven by `/add-module`.

The rules: nothing of one runs without a yes to its exact content; a project may name one, never bring one; it never takes the name of a shipped module; one that no longer keeps its contract is refused by its name (exit 1, never 7: a deletion reads 7 as "nothing here"), and no other provider answers in its place (a project's sender included, when its module was removed, or never came to this computer); the clock is never deployed without the program of a backup it holds; the vault and the registrar are closed. `HYPERVIBE_OWN_MODULES=off` turns them all off. `tests/test-own-modules.mjs` holds all of it.

## What keeps the seam closed

`tests/test-provider-seam.mjs` counts how often each provider is named outside its module. The count can only go down, and is zero once a capability is sealed.

A provider that serves several capabilities cannot be sealed while some of them are not sewn yet. A capability can be, as such: the clock is. The words of today's clock (its worker's name, its administration key, the domain its address lives on) are counted outside `scripts/clock/`, and that count is zero: nothing outside the clock's own folder says which clock runs.
