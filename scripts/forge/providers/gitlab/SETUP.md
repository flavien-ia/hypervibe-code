# GitLab as the forge of the projects

Read by the skills when the forge facade (`scripts/forge/forge.mjs`) names the provider `gitlab`, or when one of its answers points at an anchor of this file (`procedure`). Speak to the person in their language, in plain words.

GitLab is chosen as the forge by a project's, a machine's or an organisation's manifest (`stack.json`, capability `forge`); without one, the harness's default forge is used.

## What is particular to this forge

- **A repository is a GitLab project**, named by its full path (`group/subgroup/name`). Every project the harness creates is private.
- **The default branch publishes.** Whatever reaches it goes to production through the deployment's automation. The harness reads which branch it is on the project, and never takes it for `main`.
- **GitLab reads ONE file of automations**, `.gitlab-ci.yml` at the root of the project. The harness keeps each of its automations in a file of its own under `.gitlab/ci`, and writes a `.gitlab-ci.yml` that includes them (`#automations`).
- **The automations run on GitLab's runners**, counted in compute minutes: 400 a month on the Free plan for a top-level group or a personal namespace, 10,000 on Premium, counted again from zero on the first day of each month. Extra minutes are bought ahead, 10 USD per 1,000. Once the month's minutes are spent, GitLab's runners stop taking the namespace's new jobs, the deployments included. Read on GitLab's pricing page on 2026-10-06 and in its documentation on 2026-10-10.
- **A real barrier against a publication comes with every plan** (`#barrier`): the default branch protected, its merges reserved to the Maintainers.
- **The Free plan counts the people of a private group**: 5 at most per private top-level group. Personal namespaces and public groups are not limited.
- **GitLab.com is hosted in the United States** (Google Cloud), by GitLab Inc., which transfers the data there under the EU-US Data Privacy Framework, the standard contractual clauses as a fallback.

## Install its command line {#install}

GitLab's command line is `glab` (https://docs.gitlab.com/cli/).

- **Windows**: `winget install --id GLab.GLab --exact` (winget's package is the community's, not GitLab's; the installer asks for an administrator's rights). It lands in `%LOCALAPPDATA%\Programs\glab`: in Git Bash, `export PATH="$LOCALAPPDATA/Programs/glab:$PATH"` lets the current terminal see it right away (the harness finds it there by itself: its module declares that folder). Installed so on 2026-10-13.
- **macOS**: `brew install glab`, the way GitLab supports.
- **Linux**: Homebrew, the way GitLab supports, or the distribution's packages (https://gitlab.com/gitlab-org/cli/-/blob/main/docs/installation_options.md).

Read in glab's README and installation options on 2026-10-13. `/start-hypervibe-code` installs it from the same declaration (`forge.mjs tool`). Then sign in (`#sign-in`).

## Sign in {#sign-in}

The person's harness and the collaborator's act as the person signed in to GitLab's command line on this machine:

```bash
glab auth login
```

Choose gitlab.com, then Web (the browser), then HTTPS; let it authenticate Git as it proposes: it adds nothing to git's general configuration, and touches no other forge's sign-in (seen on 2026-10-13). The Token path stops on a question about the domains of the container registry: keep the value it proposes. To check: `glab api user --hostname gitlab.com` prints the account (its `username`).

**On Windows, the harness keeps glab's sign-in in a folder of its own**, `%USERPROFILE%\.hypervibe\glab-cli` (glab's `GLAB_CONFIG_DIR` points it there), the same for Claude and for an ordinary terminal: Claude Desktop installed from the Microsoft Store keeps what a program it starts writes under AppData in its private folder, which a terminal outside Claude never sees. `/start-hypervibe-code` signs in with that variable set (`forge.mjs tool` gives the command, `signInShell`); in a terminal of your own, set it first (PowerShell: `$env:GLAB_CONFIG_DIR = "$env:USERPROFILE\.hypervibe\glab-cli"`). A sign-in made before the harness used that folder is copied there once, never moved.

## Verify the account's identity {#identity}

On the Free plan, GitLab.com runs no automation on its own runners for an account that has not verified its identity: "Identity verification is required in order to run CI jobs". It asks it of new accounts, to keep its free minutes from being abused. Until then, every automation the harness starts is refused (the weekly export, the clock's watch, the deployments by the repository), and the harness says so with this section.

Once is enough: in GitLab, select **Verify my account** in the alert banner, then follow the prompts. Depending on the account, GitLab asks to confirm the email address or a phone number, or to add a payment method, which it does not charge. Then start the automation again. Read in GitLab's documentation on 2026-10-13; met on a new account the same day, whose first pipeline ran right after the verification.

## The organisation's key {#organisation-key}

The administrator's harness acts with the organisation's key, kept in the vault (item `GITLAB`: the key in `org_token`, the organisation's group in `org_group`), never with the session of the machine. `/start-hypervibe-code` sets it up.

The group is filed by its **full path**: what follows `gitlab.com/` in the group's address (`https://gitlab.com/acme` gives `acme`, a subgroup `acme/web`), never its display name nor its number. `/start-hypervibe-code` checks it with the key (`forge.mjs home`): it reads the top-level groups whose Owner the key's account is, and says the one to file when there is a single one, as for a service account, which is Owner of its own group only.

The key is a personal access token with the `api` scope, of an account that holds the **Owner** role in the organisation's group: deleting or moving a project, and managing its people, take it. Two kinds of account can hold it (read in GitLab's documentation on 2026-10-12):

- **A service account of the group**, the better choice. Free on GitLab.com since GitLab 18.11 (100 per top-level group), it uses no seat, and it stays when people leave. Only an Owner of the top-level group makes one, in the group's **Settings, Service accounts** (GitLab.com asks them to verify their identity first): give it the Owner role in the group, then a personal access token with the `api` scope, which is enough for git too. Where the group's page of members does not offer to give it that role, GitLab's API does: `POST /groups/<group>/members` with the account's `user_id` and `access_level` 50, by an Owner of the group. Verified on 2026-10-13: the group's billable members did not count it, and a clone and a push went through with its key alone. GitLab sends a service account no email unless it has an address of its own: give it one the administrator reads, or nobody hears of a scheduled task that fails (GitLab tells the owner of a schedule, and the harness makes them in the organisation's name).
- **The administrator's own account**, the simplest, but tied to that person: when they leave the group, the key stops working, and GitLab switches off every schedule made in its name.

GitLab's group and project access tokens need the Premium plan on GitLab.com: the harness does not use them. Every token has an expiry date (365 days at most on GitLab.com): `/rotate-tokens` replaces it before then.

## The barrier against a publication {#barrier}

On every plan, GitLab reserves the merge into a protected branch to some roles. The default branch of a project is protected when GitLab creates it; check it in the project's **Settings, Repository, Protected branches**:

- **Allowed to merge**: Maintainers.
- **Allowed to push and merge**: No one (or Maintainers).

The organisation's collaborators join its group as **Reporters** (they read its projects) and become **Developers** of each project opened to them: they push their own branches and open merge requests, and only a Maintainer merges them, which publishes.

The harness does not set this rule (no gesture of it does yet): it reads, for an account, whether it may merge into the default branch (a Developer reads "no", and their merge request goes to whoever may publish). When the rule is missing, or lets Developers (or people named one by one) merge, set it back on that page: change its levels in place rather than removing it first, so that the branch is never left unprotected in between.

Approvals required before a merge, and environments that only some people may deploy to, need the Premium plan (29 USD per user and per month, billed yearly; read on 2026-10-06).

## The automations {#automations}

GitLab runs what `.gitlab-ci.yml` says, and nothing else. The harness keeps its automations in `.gitlab/ci`, one file each, and its `.gitlab-ci.yml` includes them. A pipeline the harness starts says which of its automations runs (its file's name) and its inputs, as the **inputs of the pipeline**: GitLab recommends them over the variables of a pipeline, which it refuses by default on the new projects of a namespace made on GitLab.com since its version 17.7 (December 2024). The file declares those inputs and hands them to the jobs:

```yaml
spec:
  inputs:
    hv_automation:
      default: ""
    hv_inputs:
      default: ""
---
workflow:
  name: "$HV_AUTOMATION"

variables:
  HV_AUTOMATION: "$[[ inputs.hv_automation ]]"
  HV_INPUTS: "$[[ inputs.hv_inputs ]]"

include:
  - local: ".gitlab/ci/*.yml"
```

The harness writes this file with its first automation: into the project's folder when it puts the deployments in place (to commit and push with them), or at GitLab with an automation it writes there. A project that has its own `.gitlab-ci.yml` keeps it: the harness never replaces it. When it already includes `.gitlab/ci` and hands on the two inputs, nothing is to do. Otherwise, add these lines to it (the `spec` header at its very top, before a line `---`), then ask the harness again. Until then, the harness writes no automation there (they would never run). The `workflow` lines name each pipeline after the automation it runs, which the list of the runs under way shows; a file without them works all the same.

An automation is put to sleep by a variable of the project (`HV_PAUSED_<NAME>`, the file's name in capitals): its jobs no longer run while it is there.

## Secrets and variables {#secrets}

A secret is a CI/CD variable of the project, **masked and hidden**: its value is masked in the logs and never shown again, in the page as in the API. A variable is one that is neither. Both are in the project's **Settings, CI/CD, Variables**.

The harness writes every value **raw** (a `$` in it is never read as a variable to expand), and GitLab masks a raw value of one line, with no space, of 8 characters at least: an address with `?`, `&` or `=` is masked as well. A value GitLab refuses to mask (a key spread over several lines, a sentence) is not written, and the harness says so: such a value is set by hand, encoded on one line (base64), or kept out of the forge.

## Collaborators {#collaborators}

A collaborator is a member of the project, with a role: Guest, Planner, Reporter, Developer, Maintainer. The harness gives **Developer** unless told otherwise. A member of the project's group reaches it through the group, as a Reporter: reading only; writing comes with the project's own membership, which `/share-project` gives. Removing them from the group is the group's gesture (`#people`).

A private top-level group on the Free plan has five people at most: GitLab refuses a sixth, and the harness says so. Free a place (the group's **Manage, Members**), or move to a paid plan. On a paid plan whose places are all taken, GitLab holds a new member back ("awaiting") until one is free: the harness says the person invited, waiting.

## The organisation's people {#people}

The organisation is a GitLab group (its subgroups included). The harness lists its members and the invitations still waiting, adds at once someone who has a GitLab account (an Owner of the group for an administrator, a Reporter otherwise: they read every project of the group, and write only to those opened to them one by one, where they are Developers, as an organisation's base permission does at other forges), invites by email an address that has none, changes a role and removes a member, and reads the group again after each gesture. GitLab never removes nor demotes the group's last Owner. By hand: the group's **Manage, Members**.

## Move a project {#transfer}

A project enters or leaves the organisation by a transfer. GitLab makes it in the background: the harness waits until the project shows in its new group, and says when it does not in time. It gives the group's people their rights on it in the background too: right after a person moved their project into the organisation, the organisation's key was told it did not exist, then read it a moment later (met on 2026-10-13). The harness therefore reads it again with that key before saying the move done (`organisationSees`), and says so when it still cannot. It takes an Owner of the project, and a Maintainer of the group it goes to. On GitLab.com, a project whose container registry holds images only moves inside its top-level group; a move GitLab could not make is told in the to-do list of the person who asked. By hand: the project's **Settings, General, Advanced, Transfer project**.

## Delete a project {#delete-repository}

The harness deletes one project itself: the one `/bootstrap` created for a person's project, when `/delete-project` deletes that project and the person confirmed it (rule 13 of the forge contract). GitLab lets only an Owner of the project delete it: the person whose namespace holds it, or an Owner of its group (an administrator of the instance too). The inventory asks GitLab whether this account may, without changing anything.

GitLab.com does not delete a project at once (on every plan since GitLab 18.0, read in its documentation on 2026-10-10): it schedules its deletion, renames it `<name>-deletion_scheduled-<number>`, keeps it read-only for **30 days**, then deletes it. Its former address is free at once for a new project. The harness reads the project back scheduled, and says the day it goes. Until then, an Owner restores it: the project's **Settings, General, Advanced, Restore project**. An Owner may also delete it for good before the 30 days, from the same page, where GitLab's documentation describes it (read on 2026-10-10): the harness never does.

Any other project is deleted by the person, on the address the inventory read at GitLab: the project's **Settings, General, Advanced, Delete project**, then type the project's path to confirm. A project that should be kept without being used is **archived** instead, on the same page.

## Git with the organisation's key {#git-access}

The administrator's harness hands the organisation's key to git in its environment, for GitLab's address only, never in a command nor in a repository's configuration. A person's harness and a collaborator's use the sign-in of the machine.

## The automations that deploy {#ci}

When a project's deployments go through its repository (`/add-collab`), the harness writes two automations into `.gitlab/ci` (to commit and push), with the host's script and the context it reads in `.gitlab/scripts`:

- **`deploy.yml`**: on a push to the default branch (GitLab names it: no branch is written in the file), it deploys the site to production at its host. GitLab records the deployment (the environment `production`), one at a time, never cut halfway.
- **`preview.yml`**: on a push to any other branch, a preview, one per branch.

Each runs in Node 22 (GitLab's own image, when a job names none, is Ruby's). A host that builds an image during the run (a `Dockerfile` among its files) gets Docker: GitLab's Docker service, reached over TLS, and Docker's command line installed in the job. The site's key and identifiers are CI/CD variables of the project: `HOST_TOKEN` masked and hidden, never protected, since the previews of the other branches need it too. The run's own key is not left in the copy, and the log's lines carry no time before them.

What GitLab does differently, to know (read in its documentation on 2026-10-11):

- **GitLab cannot hide a value during a run.** It masks only the variables saved masked (`[MASKED]` in the log): a value a script reads elsewhere and prints would show. The harness's scripts never print a value.
- **A collaborator (a Developer) cannot start a pipeline on the protected default branch**, through the API or the page: only those who may merge into it can. A push of theirs to their own branch starts its preview.
- **The compute minutes** of the Free plan (400 a month) are counted for public projects too, by the second. A job stops at 3 hours on GitLab's runners. On the Free plan, GitLab may ask for a verification (a phone or a card) before the first job runs.
- A run's report (the site's address, read back by the harness) can be read by whoever reads the pipeline: no secret ever goes into it.

By hand: the project's **Build, Pipelines** (the runs), **Operate, Environments** (the deployments).

## An organisation's automations {#organisation}

In an organisation (Hypervibe Code Enterprise), the administrator's harness writes four automations into `.gitlab/ci` of each project, with the file GitLab reads:

- **`deploy.yml`**: to production, on a push to the default branch. Three gates first: who may publish (the variable of the project `PROD_ALLOWLIST`, against the account that started the run; GitLab's real barrier stays the protected default branch, merged by its Maintainers), the project's recette when it has one, and the database's schema (an addition is applied by itself; a change that removes something is first tried on a throwaway copy of the database, where its module makes one, and a loss of data waits for a person, `/confirm-db-change`). Then the host's own script.
- **`preview.yml`**: a preview per branch, backed by the branch's own copy of the database where its module makes one; the copy's address reaches the deployment in its environment only, never in the log nor in a report.
- **`set-env.yml`** and **`pull-env.yml`**: the site's variables, written and read SEALED for a machine that holds no key of the host. The harness starts them on any branch: GitLab starts no run on the protected default branch for a Developer, and a collaborator starts them on their own working branch.

A collaborator seals what they write for the project's transport key, a public key. GitLab shows a project's variables to its Maintainers only, and a collaborator is a Developer of the projects opened to them: the administrator's harness therefore posts that key in a file of the default branch, `.gitlab/shared/TRANSPORT_PUBLIC_KEY`, which every Developer reads and only those who may publish change, in a commit that starts no pipeline (`[skip ci]`). It is no secret; its private half is a secret of the project. Leave the file as it is: `/rotate-tokens` posts a new one with a new pair.

What the database module needs (its key limited to the project, the production database for the schema step) is a variable of the project, like the site's key; none is protected, since the previews and the sealed runs of the other branches need them. A database module without a throwaway copy never applies by itself a change of its schema that removes something: the run stops, and says to apply it by hand on the production database, then to publish again.

## A run's log {#logs}

The forge's facade gives a run's end and, when it failed, its own words (`reason`, the last error it wrote); it does not read the whole log. The pipeline's page (`url`) shows each job's log, step by step. From this machine, in the project's folder, one job's whole log, its number being the last segment of the job's page's address:

```bash
glab ci trace <job>
```

It needs the right to read the project.

## What a run left behind {#artifacts}

The harness reads a file a run left behind in the jobs of THAT pipeline, under `hv-artifacts/`, one file at a time. GitLab keeps a job's files 30 days by default, and those of the latest pipeline of each branch longer. By hand: the job's page, **Job artifacts, Browse**.

## Another service's application on GitLab {#application}

GitLab has no installation of an application: a host that deploys from GitLab holds the person's own grant (the `api` scope), given from the host's dashboard (its Git integration), and needs the **Maintainer** role on the project, and on its group for a group's project. What was granted is seen, and taken back, on https://gitlab.com/-/user_settings/applications (**Authorized applications**).

## What the dashboard shows of a project {#dashboard}

The harness reads a project's branches, its latest commits (GitLab ties a commit to no account of its own: the dashboard shows the name written in it), its open merge requests, its automations (the files of `.gitlab/ci`, each paused while its variable says so), the runs under way, and its latest deployment to production (GitLab's own record of it, from the default branch). By hand: the project's **Build, Pipelines** and **Operate, Environments**.

## Archive a project {#archive}

GitLab stops what an archived project runs on a schedule, and resumes it once the project is unarchived: nothing is paused first. The harness removes the project's CI/CD secrets before archiving (an archived project is read-only), each removal read back, then archives, read back. By hand: the project's **Settings, General, Advanced, Archive project**.

## Scheduled tasks {#scheduled-tasks}

A scheduled task calls one of the site's routes (`/api/cron/<task>`) with the project's `CRON_SECRET`, on a schedule. On GitLab it is two things, and the harness writes both:

- its automation, `.gitlab/ci/cron-<task>.yml`, which the root file includes: it runs only when its schedule or the harness starts it, never on a push, and copies nothing of the repository;
- its **pipeline schedule**, an object GitLab keeps beside the file (the project's **Build, Pipeline schedules**): publishing the file makes none, and removing the file stops none. The harness makes it when it registers the task, on the default branch, and removes it first when the task is removed, which stops the task at once.

The account that makes a schedule owns it: GitLab runs its pipelines with that account's rights, and tells that account alone, by email, when one fails. GitLab lets only the owner change it: the harness takes a schedule over (a Maintainer's gesture) before it changes or pauses it, and whoever takes it over is told from then on.

Who makes one: whoever may push or merge into the default branch. In an organisation's project a collaborator is a Developer (of the projects opened to them), and makes none: the administrator does, from the collaborator's request (`/register-cron`), once the task's file is published: the address the task calls is checked against the project's site first, and the schedule is made in the organisation's name, which GitLab then tells of a failed run.

On the Free plan a schedule runs at most once an hour, on the hour (GitLab slows a quicker one, without refusing it), and a project holds 10 schedules; a paid plan runs one every 5 minutes at most, and holds 50. The harness keeps to the hour. Each run counts the seconds of its job against the namespace's compute minutes. GitLab puts no schedule to sleep for want of activity: it switches off a schedule whose owner can no longer run pipelines in the project (removed from it, demoted below Developer, blocked), and the harness says so. Read in GitLab's documentation and code on 2026-10-11.

## What the paid plans add {#paid-plans}

The harness works on GitLab's Free plan, and supposes no paid plan. What the Premium plan (29 USD per user and per month, billed yearly; read on 2026-10-06) changes for it, in one place:

- **Compute minutes**: 10,000 a month instead of 400, for a top-level group or a personal namespace.
- **People**: a private group holds more than five people.
- **The barrier**: approvals required before a merge, and environments that only some people may deploy to, on top of the protected branch every plan has (`#barrier`).
- **Schedules**: one run every 5 minutes at most instead of once an hour, and 50 schedules per project instead of 10 (`#scheduled-tasks`).
- **Keys**: group and project access tokens (`#organisation-key`).

## The clock's watch {#watch}

The watch of a clock lives in a private project of its own (`hypervibe-clock-watch` in the account the harness acts with, unless another is named): the clock module's script, the forge's context next to it, one automation, `.gitlab/ci/clock-watch.yml`, and the file GitLab reads. The automation runs only when its schedule or the harness starts it, in Node, with the clock's read-only key from the project's CI/CD variable `CLOCK_TOKEN` (masked and hidden). Like a scheduled task, its schedule is a pipeline schedule the harness makes beside the file, every three hours, on the hour.

A run's own key at GitLab cannot list the runs before it: each watch looks back over one interval, so nothing that failed between two watches is missed.

GitLab tells one account of a watch that fails: the owner of its schedule, by email, if that account's notification settings ask for it (**Preferences, Notifications**: Participate, the default, or Watch; or Custom, with Failed pipeline ticked). `watch-notify` takes the schedule over for the person signed in (a Maintainer's gesture), and wakes it if it was switched off. GitLab switches off a schedule whose owner can no longer run pipelines in the project: the watch then says it is not run, and `watch-notify` sets it going again, in the name of the person who runs it.
