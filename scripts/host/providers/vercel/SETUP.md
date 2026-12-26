# Vercel as the host of the site

Read by the host skills when `host.mjs status` names the provider `vercel`, or when an answer of the host facade points at an anchor of this file (`procedure`). The skill that sent you here defines `$HOST` (the host facade); use it as it is. Speak to the person in their language, in plain words.

## What is particular to this host

- **It builds from the code.** Vercel builds the site itself, from the linked repository (every push deploys) or from a folder sent by its command line. Nothing is built on the person's machine for it.
- **A project name is unique inside ONE space of the account** (a team), not across the account. The harness designates a site by its identifier and its space, as the project's manifest records them, never by a name that answers in several spaces.
- **Vercel runs the functions in Washington by default.** The harness always sets the region at creation, in the EU (Frankfurt) unless asked otherwise, and records it.
- **A key can be limited to one site** (since 30 July 2026, "project-scoped" tokens). In an organisation, each project's continuous integration holds such a key, made by the administrator's harness (`#ci-access`), never the organisation's key. Making keys takes a classic token of the whole account ("Full Account"): the organisation's key is one, and it stays in the administrator's vault.
- **The free plan (Hobby) is for personal, non-commercial use.** A site that sells or promotes an offer needs the Pro plan, and only Pro and Enterprise have a data processing agreement. `$HOST limits` says which plan a space is on.

## Sign in {#sign-in}

In the person's harness, the usual way: the Vercel command line, signed in once in a browser.

```bash
npm i -g vercel
vercel login
```

The command line keeps its session on the machine, and the harness reads it from there. When Vercel refuses it (a session that expired), the harness asks the command line who is signed in, which refreshes it, then tries once more. If it is still refused, run `vercel login` again.

A token instead of the sign-in (a machine where the person cannot open a browser): create it at https://vercel.com/account/tokens (**Create Token**, scope: the team the sites live in, an expiry), then store it through the window, never in the conversation:

```bash
node "$PLUGIN_DIR/scripts/vault/launch.mjs" add --lang <LANG> --name VERCEL --service Vercel --fields "api_token:secret"
```

## The organisation's key {#organisation-key}

In an organisation, the administrator's harness never uses a sign-in on the machine, and needs no Vercel command line: it holds the organisation's token, kept in the vault by `/start-hypervibe-code`. Create it at https://vercel.com/account/tokens: **Create Token**, named `Hypervibe Code Enterprise`, with these two choices:

- **Scope: Full Account.** Only a token of the whole account can make other tokens, and the harness makes one per project, limited to that project's site, for its continuous integration (`#ci-access`). A token limited to a team, or to a project, is refused there by Vercel. The organisation's key itself never leaves the administrator's vault: no repository holds it. Since it sees every team its owner belongs to, the organisation's space is chosen once, with `$HOST scope --sites` and `$HOST scope --set <id>`.
- **Expiration**: none. The keys of the projects are separate keys: renewing or losing the organisation's key does not stop them, but an expired organisation key stops the administrator's gestures (new projects, variables, renewals) on a date nobody watches. The administrator's `/manage-infra` says when it is more than six months old, and `/rotate-tokens` renews it.

Then store it through the window, with the arguments `$HOST requirements` returns in `vaultWindow`, never in the conversation.

A sign-in of Vercel's command line (`vercel login`) cannot make keys either: its session is refused the same way.

## Choose the space of new sites {#space}

An account with several teams needs to be told where new sites go: the harness never picks the first one. `$HOST scope` lists the spaces this token sees. Either set the Vercel command line on the right team (`vercel switch <team>`), or write the choice in the project's stack manifest:

```json
{ "host": { "provider": "vercel", "scope": "team_..." } }
```

## Environments {#environments}

Vercel keeps three environments: production, preview (every branch), development (read by `vercel dev` only; a project run locally reads its own `.env`). A secret cannot be stored as secret in development: there it stays readable in the dashboard, and the harness says so in its answer.

## Regions {#regions}

The regions Vercel runs functions in are listed by `$HOST regions`, with those in the EU marked. Only one region per site on the Hobby plan. A region outside that list does not exist at Vercel: choose one of them.

## Deploy a folder that has no repository {#deploy-without-repository}

A site that is not linked to a repository deploys from its folder, with the command line signed in:

```bash
vercel deploy --prod
```

Then follow that deployment with `$HOST wait --id <the identifier the command printed>`. To link the site to its repository instead (every push then deploys), see `#connect-repository`.

A site that its repository's automations deploy (a site of an organisation, or one whose chain is in place: `setup-ci.mjs status` says `ready`) is unlinked from its repository on purpose, and is never deployed from a folder: that would bypass the only way to its production (`#one-path`). Push a commit on the repository's default branch instead (an empty one to deploy the same code again), and follow that run.

## Vercel's application on the forge {#repository-app}

/start-hypervibe-code checks it before any project, read only:

```bash
$HOST repository-app
```

The link between a repository and its site (next section) goes through **Vercel's application for the project's forge** (for example its GitHub application), on the forge's account the repositories are created in. The answer's `state`: `installed`; `missing` (open `installUrl`: the forge's own page that installs Vercel's application when it has one, Vercel's page for that forge otherwise; then the guide below); `restricted` (installed, but Vercel says its access is restricted; open `configureUrl`, the forge's own page for what the account granted Vercel, and let it reach every repository, then save); `unknown` (not verifiable: `reason` says why; never taken for installed). A `restricted` that stays once every repository is granted is stuck on Vercel's side.

An organisation's sites are published by their repositories' automations, without this application: once no site of the organisation is linked (`$HOST repository-links`), it can go, so that it no longer keeps a read access to every repository. By hand, on GitHub: the organisation's **Settings**, **Third-party Access**, **GitHub Apps**, **Configure** next to Vercel, then **Uninstall** (or **Suspend**, to only block its access); the answer's `configureUrl` opens that page. Nothing changes for the sites, and it can be installed again at any time from the `installUrl` that `$HOST repository-app` gives.

## Link the site to its repository {#connect-repository}

The harness links it itself, and reads the link back at Vercel:

```bash
$HOST connect --project-dir <project folder>
```

Vercel then deploys every push: production for the main branch, a preview for the others. In an organisation, the continuous integration deploys instead, and this link must NOT be set (one deployment path per site).

When the link fails, the cause is almost always **Vercel's application** on the person's account at the forge, in one of two cases:

- **The application is not installed at all.** Typical of a Vercel account created by email. Signing in to Vercel "with" the forge's account is NOT enough: that is a login, not the installation of the application.
- **The application is installed, but does not reach this repository.** A repository created a minute ago is not in a selection made before it, so Vercel cannot attach to it. The sneakiest case: the person "already connected" the forge and does not see why it does not work.

It is an authorization **in a browser**: nothing can do it for the person. `$HOST repository-app` gives the two pages to open (`installUrl`, `configureUrl`). Tell them, in their language and in plain words, what each forge asks:

**Never send a person to `vercel.com/integrations/github`** (or the same address with another forge's name), and never let them follow it from memory: that address is a listing of Vercel's marketplace, which anybody can publish under a forge's name. On 13/12/2026 it showed a third party's integration called "github", marked by Vercel "Unreviewed community integration", which asked for access to the account's environment variables and sent the person to its own site. `installUrl` is the forge's own page, or Vercel's import screen (`vercel.com/new`) where the forge has none. Someone who installed that integration removes it in Vercel's dashboard: **Integrations** in the sidebar, then **Manage** next to the integration (the two labels of Vercel's documentation, read on 13/12/2026; the label of the removal itself was not read there).

> **At GitHub** (the default forge): if Vercel was never connected, open the first page (`installUrl`, GitHub's page that installs Vercel's application), choose the account the repositories are created in, select **All repositories** (recommended: you will never have to come back to this; **Only select repositories** works too, and then each new repository has to be added), then **Install**. If Vercel is already linked to the GitHub account (signing in to Vercel with GitHub, for example), the list of authorized repositories probably does not contain the new one: open the second page (`configureUrl`), and on the **Vercel** row choose **Configure**, then **Repository access**: **All repositories** (recommended), or add this repository to the list; **Save**.
>
> **At GitLab**: Vercel asks for the "api" scope, and the Maintainer role on the project (and on its group, for a group's project); GitLab has no selection of repositories to make. Open the first page (`installUrl`) and authorize Vercel; what the account granted is listed on the second page (`configureUrl`), where it can be taken back.

Once they say it is done, run `$HOST connect` again. The harness runs `vercel git connect --yes` in the project's folder, linked to the site, then checks that Vercel shows the link.

## Attach a domain {#domains}

`$HOST domain attach <domain>` attaches the domain to the site and returns the DNS records Vercel asks for (`records`, each with `for: apex | subdomain | verification`): write THOSE at the DNS provider, never records remembered from elsewhere. `$HOST domain status <domain>` then says whether Vercel sees them: `verified` (the domain is proven to be the person's), `certificate` (`ready` once the records resolve and the HTTPS certificate is issued, `pending` before), and `records` (what is still asked).

Certificates: Vercel issues the HTTPS certificate itself once the records resolve; a record proxied by a CDN in front of Vercel (the orange cloud of Cloudflare, for example) prevents it, so the records stay "DNS only".

When the attach is refused (a domain already used by another Vercel account, a verification required), the answer says why. The same gesture by hand: the site's page on https://vercel.com, **Settings**, **Domains**, **Add Domain**.

`$HOST domain detach <domain>` takes a domain off the site, to give it to another one: Vercel removes it, and the harness reads the site again before saying it is detached. The records at the DNS provider are not touched: the next site gives its own. By hand, from the same **Domains** page.

## Change the plan {#plan}

A plan is the organisation's, not the site's: on https://vercel.com, open the team the site lives in (`$HOST dashboard` gives the site's page, the team is the first part of its address), **Settings**, **Billing**, and choose the plan. Current prices: https://vercel.com/pricing. `$HOST limits` then reads the new plan, and says whether it allows commercial use (`commercialUse`).

## Pause a site {#suspend}

`$HOST suspend --confirm <site name>` pauses the site: its public address stops answering, while its deployments, variables and domains stay, and the pause is lifted from the site's page. An accepted pause that the answer cannot read back says `suspended: false`: look at the site's page. By hand: the site's page on https://vercel.com (`$HOST dashboard` gives its address), **Settings**, **Pause Project**.

## A site that never sleeps {#always-on}

A Vercel site does not sleep: each request starts what it needs, there is no instance to keep running, and nothing to pay for that. `$HOST always-on` answers "not supported" here, and there is nothing to do.

## Nothing left once a site is deleted {#empty-scope}

A Vercel site lives directly in its space (the account, or a team): it has no envelope of its own that could outlive it. Once `$HOST destroy` has deleted the site, nothing of it stays at Vercel, so there is nothing to remove afterwards and nothing to do by hand. `/delete-project` asks nothing more of this host.

## The dashboard {#dashboard}

What the harness does not read, the person reads in Vercel's dashboard, on the site's page (`$HOST dashboard` gives its address, in the team the site lives in):

- **Deployments**: every deployment, its state and its build logs.
- **Settings, Environment Variables**: the variables of each environment. A secret is never shown again once saved: the harness keeps its value where the project keeps it.
- **Settings, Domains**: the domains attached, and what each still needs.
- **Settings, Deployment Protection**: who may open a preview. A preview protected by Vercel's login refuses a visitor that is not signed in, including a service calling back (an OAuth provider, a webhook): test those on production, or on a preview left open on purpose.
- **Usage** (the organisation's page): traffic and compute of the month, which the API does not give.

## Build logs {#logs}

The harness does not read build logs yet. Open the address the wait gives under `logUrl` (the deployment's page on Vercel), or run `vercel inspect --logs <deployment address>` with the command line signed in.

## Request logs {#request-logs}

What `/optimize` crosses with a database's wakes: one line per request that reached the site. With the command line 64 or later: `vercel logs requests --json --since <start> --until <end> --limit <n>`, one JSON line per request (its time, path, status and `cacheResult`), then a last summary line that is not a request: leave it aside, and when the window holds more requests, run the same command with `--next <the summary's next value>`. Plain `vercel logs` now gives the functions' runtime logs, not the requests, and both are served only for projects owned by an organisation: a project of a personal account gets no logs this way, say so. Below 64 (`vercel --version`), the requests come from `vercel logs --json --since <start> --until <end> --limit <n>`, walked backwards with `--until`.

## A key limited to one site, for a continuous integration {#ci-access}

Wherever a project's continuous integration deploys its site (an organisation's projects, and a person's project once collaborators join it with `/add-collab`), it holds a key limited to that site: Vercel lets a token be limited to one project (since 30 July 2026). It reads and writes that site only (its deployments, its variables), and nothing else of the account: no other site, no team setting, no other key. The harness makes it with a token of the whole account (the administrator's harness with the organisation's key, `provision-project.mjs mint-site-key`; the person's harness, `setup-ci.mjs apply`), posts it as secrets of the project's repository (`HOST_TOKEN` the key, `HOST_SPACE` the team or the personal account, `HOST_SITE` the site), and never shows it. A renewal makes a new key next to the one in service, posts it, then removes the old one: a deployment never finds the repository without a key.

The keys are named `hvci-<the site's identifier>-<date>-<suffix>` in the token list of the account that made them (https://vercel.com/account/tokens), where they can also be revoked by hand. They belong to that account: a key made by an administrator who has since left is removed from their account, or by Vercel's support.

**A sign-in cannot make one.** Vercel lets only a token of the whole account make keys: the sign-in of Vercel's command line (`vercel login`, the person's usual way) is refused, as is a token limited to a team. The person's harness then says so, and the key is made by hand:

1. On https://vercel.com/account/tokens, **Create Token**: named `hvci-<the site's identifier>` (the harness then recognises it as the site's key), Scope: the space the site lives in (the team, or the personal account), then the project; Expiration: none.
2. Copy it, and type it in the window the harness opens, never in the conversation. The window keeps it aside in the project, in a file git ignores; the harness posts it as the repository's `HOST_TOKEN`, then deletes that file. It sets `HOST_SPACE` and `HOST_SITE` itself.

Entirely by hand, when the harness cannot: the same key, then the three repository secrets above (the organisation's and the site's identifiers are on the site's **Settings**, **General** page).

## The script a continuous integration calls {#pipeline}

The project's automations call `host-ci.mjs` in the forge's folder of scripts (`.github/scripts` at GitHub, the default forge), which this module ships (`pipeline()`, from its `ci/` folder), in an organisation's projects as in a person's project that collaborators joined: it deploys the checked-out code (production, or a preview), writes the variables and reads them back (through the neutral `transport.mjs`, which opens and seals them: an organisation's projects only), and reads the site's address. It reads the three secrets of `#ci-access`, and never takes a value as an argument. What it does at Vercel:

- It designates the site through `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID` in the environment of Vercel's command line, never with `vercel link`, which a key limited to a project cannot use. The command line must be 56.3.1 or later, the first to deploy with such a key, and it only deploys: `vercel pull` and `vercel env pull` read the account first, which such a key may not read (they fail with "Could not retrieve Project Settings": [vercel/vercel#17506](https://github.com/vercel/vercel/issues/17506), measured on 28/09/2026 with 60.1.3). The script reads the site and its variables through the API instead, a variable at a time (the list gives ciphertext; the read of one variable decrypts it, a secret excepted).
- It lets Vercel build (no `--prebuilt`): a build on the runner would not see the secret variables.
- It removes the repository's git metadata before sending the code: Vercel refuses a deployment whose commit author is not a member of its team, and collaborators are not (an organisation's, or a person's). The commit, the branch and the author go in the deployment's metadata instead.
- A preview's own database address passes in the environment of the deployment, named (`--env NAME --build-env NAME`), never on the command line.
- After a production deployment, it writes `NEXT_PUBLIC_APP_URL` where it is missing (production and preview) with the address Vercel gave, read and never composed from the project's name. The first build used the app's own fallback; the next one carries the address. A value already there (a domain set by `/add-domain`) is never replaced.

## One deployment path {#one-path}

Wherever the continuous integration deploys the site, it is the only way to production, with its checks (in an organisation: who may publish, the recette, the database's schema). The site is therefore never linked to its repository at Vercel: linked, Vercel would deploy every push by itself, beside the continuous integration and without its checks. A site linked earlier (by an earlier version, or by `/bootstrap` before collaborators joined) is unlinked when the chain is set up (`provision-project.mjs migrate-ci` in an organisation, `setup-ci.mjs apply` for a person), and the harness reads the link back to be sure; the project's `vercel.json` also turns Vercel's own deployments off (`"git": {"deploymentEnabled": false}`), should the site be linked again by hand.

By hand: the site's page on https://vercel.com, **Settings**, **Git**, **Disconnect**. Vercel's application on GitHub need not be suspended any more (an earlier version of `/add-collab` asked for it): it can stay as it is.

## The token an earlier version put in the repository {#legacy-key}

Before this chain, `/add-collab` put the person's OWN Vercel token in the repository (`VERCEL_TOKEN`, with `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`): a token of the whole account, which any workflow a collaborator could write was able to read. `setup-ci.mjs apply` removes these secrets once the site's own key is in place. The token itself still exists at Vercel until its owner revokes it: on https://vercel.com/account/tokens, find the token made for that project (its name is the one chosen then) and **Delete** it. The harness cannot tell which one it was.

## AI robots {#ai-robots}

Vercel's firewall has a managed rule against AI robots, the **AI Bots Managed Ruleset**, off by default. When it is on with **Deny**, it turns AI robots away from the site whatever the zone's host says (/geo, 1a-ii). The harness reads it by itself (`host.mjs ai-crawlers`, one reading of the site's published firewall configuration, nothing written). When that reading fails, read it with the person: the site's page on https://vercel.com, **Firewall**, then **Rules**, the **Bot Management** section, the **AI Bots Ruleset** row (**Log** only records, **Deny** refuses). Changing it is the person's call, in that page: never from the harness.

## Redirects {#redirects}

A site with its own domain keeps its address on Vercel's shared domain (`<project>.vercel.app`), which serves the same pages. To send it to the domain for good, the project's code is the place: `redirects()` in `next.config`, scoped to that host and `permanent: true` (308), or the same redirect in `vercel.json` (`has: [{ "type": "host", "value": "<project>.vercel.app" }]`, `"permanent": true`). A redirect made in Vercel's dashboard is temporary, 307, by default: make it permanent there (301 or 308).

## Before you start {#prepare}

What the person needs before the first use, said once, before anything is created (`/start-hypervibe-code` reads it for the stack's list).

- **Account**: a Vercel account (the Hobby plan), its command line installed and signed in by `/start-hypervibe-code` (`#sign-in`), and its application authorised on the forge for **All repositories** (`#repository-app`), an authorisation the person gives in the browser.
- **Payment**: none on the Hobby plan.
- **Cost** (checked 2026-09-30, https://vercel.com/pricing): the Hobby plan is free, for personal and non-commercial use only. A site that sells or promotes an offer needs the Pro plan: 20 USD per developer seat and per month, plus the usage beyond what the plan includes.
- **Time**: about two minutes to sign in; a site's first deployment takes one to two minutes.
