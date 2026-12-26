# OpenRouter, for the AI of a project

Read by the AI skills when `ai.mjs which` names the provider `openrouter`, or when an answer of the AI facade points at an anchor of this file (`procedure`). The skill that sent you here defines the facade's path; use it as it is. Speak to the person in their language, in plain words.

## Before you start {#prepare}

- **Account**: an OpenRouter account (free to create), ideally opened with an identity the person already has rather than a new password.
- **Payment**: credits bought in advance from the account. Without credits, the very first call fails, even on a free model.
- **Cost**: each call at the price of the model routed, read in the live catalogue at every estimate, never from memory (checked 2026-11-07, https://openrouter.ai/models). Ten dollars of credits is plenty to start.
- **Time**: five minutes, once: every later project gets its capped key with no manual step.

## What is particular to this provider

- **One management key, one key per project.** The management key never runs a model: it only creates, lists and revokes the projects' keys. Each project key carries its own spending cap, held by OpenRouter: a runaway loop hits a wall on the provider's side (HTTP 402), not on a counter of the project's code.
- **Where the data goes depends on the model routed.** OpenRouter sends each request to one of the providers that serve the model. Every request of the harness's brick refuses the providers that keep the right to train on what passes (`data_collection: "deny"`); it can also be restricted to named providers, at the price of availability.
- **The real cost of each call comes back in its answer**, and the brick logs it as it is.

## The management key {#key}

1. Create the account: https://openrouter.ai
2. Add a few credits (ten dollars is plenty, and it also raises the daily allowance of the free models).
3. Create the management key: https://openrouter.ai/settings/management-keys, **"+ New Key"**, named `claude code`.

Then open the masked window, so the value never passes through the conversation:

```bash
node "$PLUGIN_DIR/scripts/vault/launch.mjs" add --name OPENROUTER --service OpenRouter --fields "management_key:secret"
```

**If the person refuses the management key**, they create an ordinary key at https://openrouter.ai/settings/keys with **"+ New Key"**, set its credit limit **in that dialog** (the limit is the whole guardrail), and hand it over through `_collect-secret` under the project's key name, which writes it to the project and its host without showing it.

## The cap {#cap}

The cap of a project's key is set when the key is made, and resets every month (or every day, when asked). To raise or lower it, or to read what is left: https://openrouter.ai/settings/keys. The harness never raises a cap without being asked.

## Revoke a key that could not be written {#revoke}

When a key was made but could not be written into the project, revoke it at https://openrouter.ai/settings/keys and run the step again: never fetch its value by hand to paste it somewhere.

## In an organisation {#organisation}

In an organisation, the administrator holds the management key and makes each project's key (`/add-ai-to-project`); the collaborator receives it with the project's secrets. This harness has no organisation side for this provider.
