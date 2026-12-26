# Scaleway Generative APIs, for the AI of a project

Read by the AI skills when `ai.mjs which` names the provider `scaleway`, or when an answer of the AI facade points at an anchor of this file (`procedure`). The skill that sent you here defines the facade's path; use it as it is. Speak to the person in their language, in plain words.

## Before you start {#prepare}

- **Account**: the Scaleway account of the European stack, the one /start-hypervibe-code set up (its API key is in the vault). Nothing else to open.
- **Payment**: the account's payment method, already there for the site. The first million tokens of the account are offered, shared by its projects.
- **Cost**: per million tokens, before tax: 0.15 EUR in and 0.35 EUR out for the economy model (mistral-small-3.2), 1.50 EUR in and 7.50 EUR out for the quality model (mistral-medium-3.5), 0.10 EUR for vectors (checked 2026-11-22, https://api.scaleway.com/product-catalog/v2alpha1/public-catalog/products). Every estimate reads the catalogue again.
- **Time**: two minutes per key, the budget set by hand in the console included.

## What is particular to this provider

- **Everything runs in Paris.** Every Serverless model of Generative APIs runs in Scaleway's Paris data centre. The requests are never used to train a model; their content is kept only after an error or an abuse, two weeks at most.
- **One key per project, bounded to its Project.** The harness makes, for each project, an IAM application `hypervibe-<project>-ia` (an agent's: `hypervibe-<project>-<agent>-ia`) whose only right is `GenerativeApisModelAccess` on the project's Scaleway Project `hypervibe-<project>`. The key calls the models, and nothing else of the account. Its calls go to `https://api.scaleway.ai/<project id>/v1`, so that the use is counted by project.
- **The budget is set by hand.** Scaleway keeps a budget per key (a day's or a month's), set in its console only: no API of Scaleway sets it today (its documentation and its SDKs, read on 22/11/2026). The harness makes the key, then gives the procedure below, and no code calls the key before the person said the budget is set.
- **Scaleway reports tokens, not prices.** The project's brick computes the cost of each call from the catalogue's prices it was written with, dated, and logs it in euros.

## The rights of the account's key {#rights}

The account's key (vault item `SCALEWAY`) needs, besides what the site, the storage and the processes already ask:

- `GenerativeApisModelAccess`: to list the models it may call, and to check that a key answers;
- `ProjectManager` and `IAMManager`, on the organisation: to find the project's Scaleway Project and make the key's IAM application and its policy (already asked by the other modules).

Add a missing set to the policy of the key's application in the console (IAM > Applications > the key's application > Policies), then run `ai.mjs status` again: it reads the rights, it never supposes them.

## The account's key {#key}

It is the key /start-hypervibe-code made for the European stack (`scripts/stack/START.md#key`): the AI needs no key of its own at the account. When `ai.mjs status` says it is missing, follow /start-hypervibe-code.

## Set the key's budget {#cap}

Right after the key is made, and before any code calls it:

1. Open https://console.scaleway.com/generative-api/rate-limits (AI > Generative APIs, tab **Rate limit**), in the project's Scaleway Project (`hypervibe-<project>`).
2. For each model the project calls, click **Edit limits**, then **User monthly budget** (or **User daily budget** for a daily cap).
3. Set the amount the person validated (in euros, or the matching number of tokens), and confirm with **Edit usage limit**.

The budget holds at Scaleway: past it, the calls are refused, and the brick says so. To raise or lower it later, the same page; the harness never changes it without being asked. To check on the bench of lot B: which identity the console's « user » budget targets for a key borne by an application.

## What the project spent {#usage}

Scaleway's API gives no figure per key: the month's spending of the project is read in the console (Billing > Consumption), and every call is also logged with its cost in the project's own table (`ai_usage`).

## In an organisation {#organisation}

This harness has no organisation side for this provider: in an organisation, the administrator makes the project's key with the organisation's account, and the collaborator receives it with the project's secrets.

## Revoke a key {#revoke}

`ai.mjs revoke --id <access key> --provider scaleway` deletes the key, then the application and its policy once it holds no other key. A key that could not be written into the project is deleted at once by the module itself.
