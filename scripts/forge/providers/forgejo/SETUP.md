# Forgejo as the forge of the projects

Read by the skills when the forge facade (`scripts/forge/forge.mjs`) names the provider `forgejo`, or when one of its answers points at an anchor of this file (`procedure`). Speak to the person in their language, in plain words.

Forgejo is chosen as the forge by a project's, a machine's or an organisation's manifest (`stack.json`, capability `forge`), with the address of its instance beside it (`#instance`); without one, the harness's default forge is used.

The harness speaks to a Forgejo instance through its REST API (`https://<instance>/api/v1`), with Node's own `fetch`. What this sheet says was read in the descriptions of the API published with Forgejo's code (branches `v15.0/forgejo`, `v16.0/forgejo`, `v17.0/forgejo`, `templates/swagger/v1_json.tmpl`), in its code and in its documentation (branch `v16.0`), on 2026-11-07 (steps F1 and F2), and the offers on 2026-10-06. The names of buttons and pages are those of Forgejo's English interface, as steps F1 and F2 read them; a name no source gave is marked "(to read on an instance)", and so is anything else no source said.

## What is particular to this forge

- **There is no Forgejo of the world: there are instances.** Each is a server of its own, run by someone (`#choose`), at its own address, which the harness never assumes (`#instance`).
- **Every repository the harness creates is private.** An instance may force more; it never counts private repositories.
- **The default branch publishes.** Whatever reaches it goes to production through the deployment's automation. The harness reads which branch it is on the repository, and never takes it for `main`.
- **The automations run only on a runner registered on the instance** (`#runner`), in `.forgejo/workflows`. Forgejo counts no minutes: the runner's machine is the cost. **A person's site whose host builds it itself needs none** (the host's status says `selfBuild`): the repository is then a plain repository, and the forge itself is optional (`#without-runner`).
- **A real barrier against a publication comes free on every instance** (`#barrier`): the default branch protected, its pushes and merges reserved to listed people.
- **Nothing to install on the machine** (`#install`): no command line, the harness speaks to the API. Its address and a key are filed in the vault once.
- **The people are the instance's accounts** (`#people`): Forgejo adds an account that exists, and invites no address.
- **Where the data lives is the instance's host** (`#privacy`): the organisation's own machine, or the offer chosen.

## Before you start {#prepare}

What the person needs before the first project, said once, before anything is asked (`/start-hypervibe-code` reads it for the stack's list). **A person's site whose host builds it itself needs no forge at all** (the host's status says `selfBuild`, decision of 20/11/2026): an instance is then optional, a plain repository, and no runner is needed (`#without-runner`). **An organisation's projects always need an instance: its repository is where its people share the code and where the administrator approves what goes online. Where the sites go online from its people's computers (the host builds them itself), the instance is enough and no runner is needed** (`#without-runner`). **Where a host builds through the repository's automation, the person brings the instance, and it takes two things, an instance AND a machine with Docker for its runner: no managed offer found gives both** (`#choose`).

- **Account**: a Forgejo instance (version 15 or later, in `https`) and an account on it; and, unless the site's host builds the site itself (`#without-runner`), a runner registered on it, on a machine that has Docker. No instance yet: `#choose` says the ways to have one; `/start-hypervibe-code` explains them and waits, it never stops there.
- **Payment**: none to Forgejo itself, which is free software. A managed instance is paid to its offer, and the runner's machine to whoever rents it; an instance of one's own costs its machine and that of its runner.
- **Cost** (checked 2026-11-19, https://dinao.com/en/conteneur/forgejo): a managed instance from 19.90 EUR excluding VAT a month (DINAO, Standard; Codey, in Switzerland: 39 CHF a month), **plus** a machine with Docker for the runner, which no managed offer includes (a small cloud machine, from about 11 EUR excluding VAT a month at DINAO), so count about 30 EUR excluding VAT a month; or the price of one or two small cloud machines for an instance of one's own: on a machine of the European stack's account, in Paris, a DEV1-S (2 vCPU, 2 GB) costs 0.008976 EUR excluding VAT an hour, about 6.55 EUR a month, and a DEV1-M (3 vCPU, 4 GB, room for the instance and its runner with Docker on one machine) 0.020196 EUR an hour, about 14.74 EUR a month, their disk and a public IPv4 address billed apart (Scaleway's public price catalogue, zone fr-par-1, read on 2026-11-30: https://api.scaleway.com/product-catalog/v2alpha1/public-catalog/products?product_types=instance). Nothing is counted per person, per repository or per minute. To read again on the offers' pages before choosing.
- **Time**: with an instance and its runner in hand, filing the address and a key takes five minutes. Opening an instance, and installing a runner on a machine with Docker, is the person's own time (or that of someone who does it for them), before `/start-hypervibe-code` goes on: count it in hours, not in minutes.
- **Good to know**: the automations run on a runner registered on the instance (`#runner`). A site whose host deploys only through the repository's automation needs a runner ONLINE whose jobs can build an image with Docker: `/start-hypervibe-code` and `/bootstrap` check what can be read and say what cannot. Where the host builds the site itself, from the person's machine, none of this is on the way of a site: `/start-hypervibe-code` says the forge optional there, and `/bootstrap` creates the project without a repository when no instance is connected.

## The key's rights, at once {#rights}

One key of the person's account on the instance, made once (`#sign-in`): **All (public, private, and limited)** repositories, and the scopes **repository: Read and write**, **user: Read**, **organization: Read**. `forge.mjs status` says whether the instance takes the key (`signedIn`), and a gesture the key's scopes do not allow is refused by the instance with the scope it lacks, relayed with this section. Forgejo says no key's scopes through its API: they cannot be read ahead, only tried.

## Without a runner, or without a forge {#without-runner}

Where the site's host builds the site itself, from the person's machine (`node "$HOST" status` says `selfBuild`; decision of 20/11/2026), nothing of a site's deployment goes through the forge:

- **With an instance and no runner**: the project's repository is created and pushed there as before, a plain repository. No machine with Docker is needed, and `forge.mjs status` saying that no runner is online is a note, never a blocker. What still needs a runner is what a project asks of the forge itself: a scheduled task run by the forge (`#clock`), the clock's watch (`#watch`), the weekly export of a database (`#export`), and the continuous integration a project gets when collaborators join it.
- **An organisation whose sites go online from its people's computers**: the same, for every project. The administrator's `/start-hypervibe-code` asks for the instance and its key, counts the instance alone, without the machine of a runner, and never waits for a runner; each project's repository keeps and shares the code, and the collaborators put the site online themselves with the project's publication key.
- **Without any instance**: `/start-hypervibe-code` does not ask for one, and a first project is created without a repository: it lives in the machine's own git, and each deployment leaves the archive of its commit at the host. An instance can be connected later (`#sign-in`), then the project pushed to it (`git remote add origin <address>`, `git push -u origin HEAD`).

## Choose an instance {#choose}

**When the person has no instance yet**, say this section in plain words, with its prices and their date, and let them choose: nothing is created for them, and `/start-hypervibe-code` goes on once they come back with an address (running `/start-hypervibe-code` again picks up there, nothing asked twice).

Forgejo is free software. Three ways to have an instance, and the module is the same for all three. **Unless the site's host builds the site itself (`#without-runner`: then a managed instance alone is enough, and so is no instance at all), say this first, plainly: a managed instance alone is not enough today.** The stack's site is then built by the repository's automation, which runs on a runner with Docker (`#runner`), and no European offer was found that gives a managed Forgejo AND a runner able to build an image (offers read on their pages on 2026-11-19). Whichever way is chosen, someone installs a runner on a machine that has Docker, and keeps it up to date.

- **An instance of one's own**, on a machine of the organisation or on a cloud machine it rents (one in Paris, for instance): it costs only the machine that carries it, and that of its runner, whatever the number of people, repositories or automation minutes (on the European stack's account, in Paris: from about 6.55 EUR excluding VAT a month for a DEV1-S, about 14.74 EUR for a DEV1-M that carries both, disk and public IPv4 apart, read on 2026-11-30 in Scaleway's public price catalogue, the source given in `#prepare`). Whoever runs it keeps it up to date (a major version each quarter, `#versions`), backs it up, and registers its runner.
- **An offer that hosts the instance**, billed by the month whatever the number of people, **with the runner on another machine**. Read on the offers' pages on 2026-11-19 (look at the offer's page before choosing):
  - DINAO (France), a managed instance: 19.90 EUR excluding VAT a month for the Standard offer (2 vCPU, 4 GB, 40 GB), the first one offered for Forgejo (the smaller one, at 9.90, is not offered for it), 39.90 for Performance, 79.90 for Intensive. **No runner**: its managed containers have no access to Docker. The runner goes on another machine, for instance its Docker VPS (from 11 EUR excluding VAT a month, to install oneself or on a quote) (https://dinao.com/en/conteneur/forgejo).
  - Codey (Switzerland), a dedicated instance: 39 CHF a month for Mini (2 people recommended, 10 GiB), 79 for Small, 148 for Medium. **No managed runner**: bring your own (https://www.codey.ch/).
- **Another instance** already run by someone the organisation trusts: the same three questions are to ask of it (the version it serves, a runner for the organisation's automations, and who hosts it, for the privacy registry).

Not a way for a private site: Codeberg (Germany) keeps its hosted runners for public projects under a free licence (https://codeberg.org/actions/meta, read on 2026-11-19).

What to check, whichever it is: it serves Forgejo 15 or later (`/api/v1/version`), it answers in `https`, and a runner with the label `docker` takes the organisation's jobs. When the stack's host deploys a site only through the repository's automation (it runs an image the automation builds), ask one thing more of the offer or of whoever runs the instance: **the runner's jobs can run Docker** (`docker buildx build`), `#runner`.

## The instance's address {#instance}

**Asked for an address the person may not have**: ask first, in one question, whether they already have a Forgejo instance. No: `#choose`, then come back here. Yes: its address and their key are filed together (`#sign-in`). The key is made on the instance itself: there is no page to open before the person gives the address.

The module never assumes an instance: its address is a setting. It is read, in this order:

1. in the stack manifest that chooses Forgejo, beside the provider: `{"forge": {"provider": "forgejo", "url": "https://forge.example"}}` (the project's `.hypervibe/stack.json`, the machine's `~/.hypervibe/stack.json`, or an organisation's harness);
2. else in the vault, item `FORGEJO`, field `url` (text).

The person sets it once, when `/start-hypervibe-code` files the key (`#sign-in`): the vault's window asks for the address and the key together. A project that lives on another instance than the machine's names it in its own manifest.

It is an `https` address, with no query, no key and no slash at its end (`https://forge.example`, or `https://example.org/forge` when the instance lives under a path). An address that is not one is refused before anything is asked of it. The module answers for the folders whose git remote is on that host only; while no address is set, it answers for none.

## Nothing to install {#install}

Forgejo has no official command line, and the harness needs none: its module speaks to the API itself, and runs no program but git, for git's own configuration (`#git-sign-in`). `forge.mjs tool` says so (code 6, "names no command line"), the installers of `/start-hypervibe-code` install nothing for it and say so, and the audit of the machine's tools shows no row for it. The forge is ready once its address and a key are filed and the instance answers to that key: `forge.mjs status` says `signedIn: true`, with the account, the version the instance serves, and the runners the key can see. Until then it says why (`not-configured`: the address or the key is missing; `not-signed-in`: the instance refused the key; `unreachable`: no answer).

## Your key (the person's harness) {#sign-in}

1. On the instance, open your account's **Settings**, **Applications**, **Manage access tokens**, and make a key named after this machine.
2. Choose **All (public, private, and limited)** repositories, and these scopes: **repository: Read and write**, **user: Read**, **organization: Read** (Read and write for an organisation's administrator). A key limited to **specific repositories** holds no gesture of administration: the secrets of a repository need its owner's rights. These are the narrowest scopes the harness's gestures need (F1); the exact narrowest one for writing a secret and starting a run is to try on an instance.
3. File it in the vault with the address, never in the chat. Say first what the window asks, in this order, in the words it shows (a label in the person's language, never the field's raw name): the instance's address ("Address (https://...)", "Adresse (https://...)" in French), typed in clear (`https://forge.example`, no slash at its end); then the key just made ("Access key (token)", "Cle d'acces (token)"), masked.

```bash
node "$HYPERVIBE/scripts/vault/launch.mjs" add --lang <LANG> --name FORGEJO --service Forgejo --fields "url:text,token:secret"
```

Forgejo gives a key no expiry date: revoke it on the same page when the machine leaves you. The collaborator's harness acts with this key too: it is the person's "session", there being no sign-in on the machine.

## Git's own access to the instance (the person's harness) {#git-sign-in}

A forge's own command line gives git its access when it signs in; Forgejo has none, so nothing does it, and a push to the instance then falls to the system's credential window, which a session without a screen never shows: the push waits for ever (bench of 07/11/2026). `/start-hypervibe-code` sets it once, after the key is filed:

```bash
node "$HYPERVIBE/scripts/forge/forge.mjs" git-sign-in        # reads: ready, missing, other
node "$HYPERVIBE/scripts/forge/forge.mjs" set-git-sign-in    # writes git's configuration: the guard asks
```

It adds two lines to the person's git configuration, for the instance's address alone (`credential.<instance>.helper`): an empty one, which keeps the system's window out for that address, then the harness's helper (`scripts/forge/providers/forgejo/git-credential.mjs`). When git pushes or fetches there, the helper reads the key in the vault and hands it to git with the account it opens: the key is never written on the disk. With the vault closed, the helper says so and git fails the push at once; open the vault, then push again. What git uses for any other address is not touched. Something else already set for the instance's address is said (`other`) and replaced only by `set-git-sign-in`. To take it away: `git config --global --unset-all credential.<instance>.helper`.

## The organisation's key (the administrator's harness) {#organisation-key}

Forgejo has no key of an organisation: the organisation's key is that of a **dedicated account**, one of the organisation's **Owners** (a repository's secrets and variables are its owner's alone: `reqOwner` on the whole `/actions` group of a repository).

1. The instance's administrator creates the account (**Site administration**, **User accounts**, **Create user account**), with an address the organisation's administrator reads: Forgejo tells this account of the failures of what runs in the organisation's name.
2. An Owner of the organisation adds it to the organisation's **Owners** group, on the organisation's page of groups (its labels to read on an instance).
3. Signed in as that account, make its key (`#sign-in`, step 1) with the scopes **repository: Read and write**, **organization: Read and write**, **user: Read**.
4. `/start-hypervibe-code` files it in the vault, item `FORGEJO`, fields `org_token` (secret) and `org_account` (the organisation's name on the instance: what follows the instance's address in the organisation's page, `https://forge.example/acme` gives `acme`), beside `url`.

The key reaches every repository of the account: it never leaves the administrator's vault, and no repository holds it.

## A runner on the instance {#runner}

Forgejo runs no automation by itself: a **runner** (`forgejo-runner`) must be registered on the instance, for the repository, its owner, or the whole instance, with the label `docker` that the harness's automations ask for (`runs-on: docker`). What it needs: a machine that runs containers, the registration token of the **Actions** settings of the instance, the organisation or the repository (the page's labels to read on an instance), and an image under the label `docker` with Node and curl, which the harness's scripts use (to try on an instance: the default image of the label).

**A site built as an image needs Docker in the runner's jobs.** When the stack's host deploys only through the repository's automation, that automation builds the site's image (`docker buildx build`, then a push to the host's registry): a runner whose jobs run in a plain container (the label's default image) has no Docker, and the first deployment fails there. The runner's operator gives it (the jobs run on a host that has Docker, or the runner's configuration hands Docker to its containers). Nothing the API answers says it: `forge.mjs status` reports `automations.builds: "unverified"`, `/start-hypervibe-code` says it to the person before the first project, and they confirm with whoever runs the instance. (A build made at the host, without a runner, is under study: until then this section holds.)

**Checked before a first deployment**: `forge.mjs status` answers `automations.ready`: `false` when no runner the key can see is online (a first deployment through an automation is then refused before anything is created, `/bootstrap`), `null` when the runners could not be read (said, never taken for ready).

Neither managed offer of `#choose` provides one (read on 2026-11-19): the runner is installed on a machine of its own. Without one, a run waits for ever. The harness says so, never supposes it: `forge.mjs status` counts the runners the key can see, those of the instance included, warns when none of them is online, and says it unknown when the list cannot be read; a run that waits until its delay is said not taken by any runner.

## What each version allows {#versions}

Forgejo publishes a major version each quarter, and its API is guaranteed only within a major version. The module reads the version the instance serves (`/api/v1/version`) and speaks to v15 (the LTS of 2026-04-16, supported until 2027-07-15) and later:

| Gesture | v15 | v16 | v17 |
|---|---|---|---|
| start an automation and get THIS run's identifier (`return_run_info`) | yes | yes | yes |
| follow a run | yes | yes | yes |
| a run's jobs and their logs (why a run failed, what it said) | no | yes | yes |
| what a run left behind (artifacts) | no | yes | yes |
| start a finished run again | no | no | yes |

What the version does not allow is said "not supported" (code 6): do it on the run's page.

## The barrier before production {#barrier}

On every instance, at no cost, Forgejo protects a branch: **Settings**, **Branches**, a rule for the default branch, pushing and merging allowed to listed people or groups only, approvals required before a merge. The harness does not set this rule: the person sets it there. The module carries the gesture (`protectBranch`: pushing and merging reserved to the organisation's **Owners**, a person's own repository to its owner, read back, a rule already there brought in line), and no command of the harness calls it yet; one that does will ask the person's word first. The harness reads, as the signed-in account, whether that account may push or merge on the default branch; when the rule does not settle it, it reads the list of who may publish (the repository's variable `PROD_ALLOWLIST`), which a collaborator cannot read: their right to publish is then said unknown. There are no environments at Forgejo: nothing reserves a secret to the protected branch.

## The automations {#automations}

Forgejo reads every file of `.forgejo/workflows` on a repository (and another forge's folder only when that one is absent): no root file, nothing to include. The harness writes its automations there, and the scripts they call in `.forgejo/scripts`. Each runs on the label `docker`, 30 minutes at most (20 for the recette), and leaves the run's own key out of the copy. An automation someone edited by hand is kept as it is: the harness never replaces it.

A value every collaborator must read (the project's transport key, for instance) is a file of the default branch, `.forgejo/shared/<NAME>`, posted in a commit that starts no automation (`[skip ci]`): the repository's variables are its owner's alone, and a collaborator who writes reads none of them.

## Secrets and variables {#secrets}

A secret is one of the repository's **Actions** secrets, a variable one of its **Actions** variables, both in the repository's **Settings** (the page's labels to read on an instance). Both are the repository's owner's alone: the person's key manages those of their own repositories, the organisation's key those of the organisation's. The harness reads a secret back by its name after writing it, never its value. Nothing in the sources says that Forgejo hides a secret in a run's log (the documentation says it of the run's own key only): the harness's scripts never print a value.

## Collaborators {#collaborators}

A collaborator is an account of the instance given a right on one repository: `read`, `write` (the default: push their branches, open pull requests, start the automations) or `admin`. Forgejo adds the account at once: no invitation waits, and an address is never invited (`#people`). The harness reads each right back after every change. By hand: the repository's **Settings**, its page of collaborators (its labels to read on an instance).

## The organisation's people {#people}

Forgejo keeps an organisation's people in its groups: its **Owners** (the group Forgejo makes with the organisation, its administrators), and, for a member who is not an administrator, a group the harness makes the first time it is needed, **Members**, with the right to read and no repository of its own (each repository is opened to a person as a collaborator, `#collaborators`).

- **Add someone**: Forgejo adds an account that exists on the instance, and invites no address. The instance's administrator creates the account first (**Site administration**, **User accounts**, **Create user account**), then the person is added by their login. Given an address, the harness changes nothing and says this (code 6).
- **Nothing is ever pending**, and there is no invitation to cancel: to take someone back, remove them from the organisation.
- **Change a role**: a member joins the harness's group before leaving the Owners, so that they never leave the organisation in between. Forgejo never lets the last of the Owners go.

By hand: the organisation's page of groups, the group, then add the member or remove them (the labels to read on an instance).

## Git with the organisation's key {#git-access}

The administrator's harness hands the organisation's key to git in its environment, as the password of the organisation's account, for the instance's address only, never in a command nor in a repository's configuration. A person's harness and a collaborator's give git nothing in its environment: git uses the person's own access, which `#git-sign-in` sets (Forgejo takes a key as the password of its account).

## A run's log {#logs}

From v16, the harness reads a run's jobs and their logs through the API (`/actions/runs/{id}/jobs`, `/actions/jobs/{id}/logs`): why a run failed (the last line its scripts printed as `HV-ERROR`), and what it said for the harness (`HV-NOTICE`). On v15, the log is read on the run's page only: the repository's **Actions** tab, the run, then its job. Either way it needs the right to read the repository.

## What a run left behind {#artifacts}

From v16, the harness reads what a run left behind (an artifact) through the API: the list of THAT run's artifacts (`/actions/runs/{id}/artifacts`), then its archive (`/actions/artifacts/{id}/zip`), read in memory, its checksum verified. An artifact of another run is never taken for it, even when the instance mixes them in its answer; one that expired is said so; none at all is said none. On v15, download it from the run's page: the repository's **Actions** tab, then the run (where its artifacts show: to read on an instance). How long the instance keeps them is its administrator's setting (90 days by default); whether an instance's store takes the upload action the other forges use is to try (`#organisation-ci`).

## Pausing an automation {#pause}

Forgejo's API has no gesture that puts one automation to sleep. The harness's automations read a variable of the repository, `HV_PAUSED_<NAME>` (`HV_PAUSED_DEPLOY` for `deploy.yml`, `HV_PAUSED_CRON_DIGEST` for the task `digest`): set to `1`, their jobs are skipped. An automation a person wrote does not read it: the harness then says it cannot pause it, and changes nothing. By hand: add to each of its jobs the condition `if: ${{ vars.HV_PAUSED_<NAME> != '1' }}`, or remove its file. The variables of a repository are its owner's: a collaborator's harness reads no pause, and says the state unknown.

## Archive a repository {#archive}

In an organisation, `/delete-project` archives the project's repository rather than deleting it: `$FORGE archive`. An archived repository is read-only, and the sources do not say that it stops what runs on a schedule. So the archive first pauses each automation that runs on a schedule (its variable, `#pause`), read back; then removes the repository's secrets (they would stay valid where they were issued), each removal read back; then archives, read back. An automation on a schedule that does not read its pause (one a person wrote) stops the archive before anything is removed, said: pause it by hand first (`#pause`), then ask again. Its answer names what it paused and the secrets it removed (names only). By hand: the repository's **Settings**, **Danger zone** (the archive's own label to read on an instance); to bring it back, unarchive it on the same page, then set the pause variables back to `0`, and the secrets again through the gestures that set them up.

## Move a repository {#transfer}

The harness moves a repository toward the organisation or out of it (`transfer`). Toward an organisation the key owns, Forgejo moves it at once, and the harness reads it there before saying it moved. Toward a person's account, Forgejo waits for that person to accept it (the repository's page shows the transfer waiting): the harness says it requested only when it reads it waiting. By hand: the repository's **Settings**, **Danger zone**, **Transfer ownership**; the person who receives it accepts it on the repository's page.

## Delete a repository {#delete-repository}

Forgejo deletes a repository **at once**, with no delay to restore it, for its owner only (the account it belongs to, or one of the Owners of its organisation, or the instance's administrator), and only with a key that holds **user: Read and write** (a person's repository) or **organization: Read and write** (an organisation's). Forgejo says no key's scopes, and the person's key holds **user: Read** (`#sign-in`): the harness reads who owns the repository, never guesses the key's scope, says the deletion's right unknown, and leaves the deletion to the person. A non-owner is told so before anything is asked.

By hand: the repository's **Settings**, **Danger zone**, **Delete this repository**, its name typed to confirm. It removes the code, the automations' history and the secrets for good; a repository to keep without using it is archived instead (`#archive`).

## The forge as a clock {#clock}

A scheduled task is a workflow of the project's repository, `.forgejo/workflows/cron-<task>.yml`, which carries its own schedule (`on.schedule`, a `timezone` under it) and calls the site's route with the repository's secret `CRON_SECRET`. Forgejo runs a schedule from the default branch only, on a runner of the instance: once the file is published there, nothing more is made, and nothing is armed or disarmed beside it. Whoever may push to the default branch writes one; in an organisation, it is published by whoever may publish.

- **Its floors are the harness's own**: Forgejo's documentation says neither the shortest step its scheduler keeps nor how late a run may start. The harness asks a task no more often than every **5 minutes**, and a watch worries after **an hour** without a run, as it does at the other forges (to read again on an instance).
- **The change of daylight saving time**: runs due when the clock jumps forward are skipped, and those due when it moves back may run twice (Forgejo's documentation): avoid that hour.
- **A run that fails is told by email** to the repository's owner (an organisation: the contact address of its settings), because the file asks it (`enable-email-notifications: true`), unless that account turned email notifications off.
- Forgejo counts no minutes; a run waits for a free runner of the instance. A task is paused by its variable (`#pause`).

## The clock's watch {#watch}

The watch is one workflow, `.forgejo/workflows/clock-watch.yml`, in a private repository of its own (`hypervibe-clock-watch`), every three hours, that reads the clock with a key that can only read (the repository's secret `CLOCK_TOKEN`) and fails when the clock is silent.

A scheduled run is no one's: Forgejo tells its failure to the **owner of the watch's repository**, and to no other account. So:

- **The watch lives in the repository of whoever is to be told.** `watch-notify` checks that the account it acts as is that owner and that the file asks to tell it, then wakes it; any other account is refused (code 6), with nothing changed.
- **A watch set in the organisation's space**, with the organisation's key, tells the organisation's account: the contact address of the organisation's settings, never a person. Give it an address the administrator reads, or set the watch in the person's own space.
- **The account must not have turned its email notifications off**: its **Settings**, **Account** (`/user/settings/account`), the preference of email notifications (its exact label to read again on an instance).

## The weekly export of a database {#export}

The export is one workflow of the project's repository, `.forgejo/workflows/db-export.yml`, on its schedule and by hand, which runs the harness's script next to it (`.forgejo/scripts`) with the repository's secrets it names (never one under the forge's own prefix). It runs on the instance's runner like a task, is paused like a task (`#pause`), and its failure is told like a task's (`#clock`).

## An organisation's continuous integration {#organisation-ci}

Not carried by the Forgejo module yet. At the other forges, an organisation's project gets four automations: the deployment with the lock of who may publish and the database's schema step, the preview with the branch's copy of the database, and the sealed write and read of the site's variables for a machine that holds no key of the host. At Forgejo:

- the sealed read leaves its message as what a run left behind (`#artifacts`), and the action that uploads it on the other forges (`upload-artifact`, on Node 24) is to try against an instance's own store first;
- the lock of who may publish and the schema's guard are to try on an instance too.

Meanwhile, the organisation's administrator sets the project's variables on the host's own pages, and the project deploys with the automations of a person's project (`deploy.yml`, `preview.yml`). The harness says "not supported" (code 6) with this section when it is asked for them.

## The privacy registry {#privacy}

Who keeps the code, the logs and the secrets is the instance's host: the machine that carries it (the organisation itself, or the company that rents that machine), or the offer chosen. The harness never guesses it, and never deduces it from the address. Name it in the stack manifest that chooses Forgejo, beside the address:

```json
{
  "forge": {
    "provider": "forgejo",
    "url": "https://forge.example",
    "host": {
      "name": "the legal name of the host",
      "address": "its postal address",
      "country": "FR",
      "isEUResident": true,
      "privacyUrl": "https://its-privacy-page.example",
      "transferMechanism": "only when isEUResident is false: how the data leaves the European Union"
    }
  }
}
```

Each value comes from the host's own pages (its legal notice, its privacy policy, its data processing agreement), read for this instance, never from memory. For an instance of one's own on the organisation's machines, the host is the organisation itself; on a rented machine, the company that rents it.

With every value there, the module's entries are complete: the forge's (`forgejo`: the code, the automations' secrets and logs) and, when the forge is the clock, the scheduler's (`forgejo-actions`: the scheduled routes and their logs). Until then they stay to complete: their answer says `toComplete`, the values still `missing`, and this section, and the registry's script refuses them as they are, since a half-filled entry is never published as a legal statement.

## Not carried yet {#not-yet}

- An organisation's continuous integration (`#organisation-ci`).
- An invitation by address, and its cancellation: Forgejo keeps none (`#people`).
- A host's application on the forge: no host's application links a Forgejo repository; the host's script deploys from the automations (`#automations`).
