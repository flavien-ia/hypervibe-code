# GitHub as the forge of the projects

Read by the skills when the forge facade (`scripts/forge/forge.mjs`) names the provider `github`, or when one of its answers points at an anchor of this file (`procedure`). Speak to the person in their language, in plain words.

## What is particular to this forge

- **Every repository the harness creates is private.** GitHub's free plan has as many private repositories as needed.
- **The default branch publishes.** Whatever reaches it goes to production through the deployment's automation. The harness reads which branch it is on the repository, and never takes it for `main`.
- **The automations run on GitHub Actions**, counted in minutes. For private repositories the Free plan includes 2,000 minutes a month, shared by all of them (3,000 on Pro and Team, 50,000 on Enterprise); public repositories run free. Once the month's minutes are spent, an account without a payment method has its automations stopped until the next month, deployments included; with one, a Linux minute beyond costs 0.006 USD. Read on GitHub's billing page on 2026-10-06.
- **A real barrier against a publication needs a paid plan, and an organisation** (`#barrier`). On the Free plan the deployment's lock reads the list of who may publish: it stops a mistake, not someone who can rewrite the automation.
- **GitHub is hosted in the United States** (GitHub, Inc.), under the standard contractual clauses.

## Install its command line {#install}

GitHub's command line is `gh` (https://cli.github.com).

- **Windows**:

  ```bash
  winget install --id GitHub.cli --source winget --accept-package-agreements --accept-source-agreements 2>&1
  export PATH="/c/Program Files/GitHub CLI:$PATH"
  ```

  The second line lets the current terminal see it right away (the harness finds it there by itself: its module declares that folder).
- **macOS**: `brew install gh`
- **Linux**: through the distribution's packages, as GitHub's page says (https://github.com/cli/cli/blob/trunk/docs/install_linux.md).

Read in GitHub's documentation on 2026-10-13. `/start-hypervibe-code` installs it from the same declaration (`forge.mjs tool`). Then sign in (`#sign-in`).

## Sign in {#sign-in}

The person's harness and the collaborator's act as the person signed in to GitHub's command line on this machine:

```bash
gh auth login
```

Choose GitHub.com, HTTPS, and the browser. To check: `gh api user --jq .login` prints the account.

Writing an automation (a file under `.github/workflows`) takes one more right, which the first sign-in does not always grant. When GitHub refuses one, the harness says so; then:

```bash
gh auth refresh -h github.com -s workflow
```

When the command line knows several accounts, the one in use is the active one: `gh auth status` lists them, `gh auth switch` changes it.

## The organisation's key {#organisation-key}

The administrator's harness only. It never uses the sign-in of the machine for the organisation's gestures: an administrator signed in with a personal account would otherwise create, or read, the organisation's repositories in that account.

The organisation itself comes first, when the team has none yet: https://github.com/account/organizations/new (the Free plan is enough). Its exact name, as GitHub shows it, is filed with the key.

The key is a classic token of GitHub, created at https://github.com/settings/tokens/new by an owner of the organisation: note `Hypervibe Code Enterprise`, expiration none (it is renewed on purpose, through `/rotate-tokens`, never on a date nobody watches), and three rights: **repo**, **workflow**, **admin:org**. `/start-hypervibe-code` keeps it in the vault with the organisation's exact name on GitHub: item `GITHUB`, fields `org_pat` (the key, hidden) and `org_name` (the name).

A classic token opens every repository its holder reaches: it never leaves the administrator's vault, and no repository holds it.

## The barrier against a publication {#barrier}

- **Free plan:** the deployment's lock. The automation that deploys reads the list of who may publish (the repository's `PROD_ALLOWLIST` variable, written by the harness) and stops for anyone else. Anyone who can write to the repository can also rewrite that automation: the lock stops a mistake, never someone determined.
- **An organisation on the Team plan** (4 USD per person and per month, pricing page read on 2026-10-06): the default branch can be reserved. In the repository's Settings, Branches, a rule on the default branch that requires a pull request and restricts who can push to it. The harness does not set this rule (no gesture of it does yet): the person sets it there, and the deployment's lock stays in place alongside it.
- **A person's own account on the Pro plan** can require a pull request on a private repository, not restrict who merges it: no real barrier there.

## The month's minutes {#usage}

On GitHub: the account's Settings, Billing and licensing, Usage (for an organisation: the organisation's Settings, same place). The harness reads the usage report itself only with a key allowed to: the organisation's key, held by an owner, or a session granted the account's `user` right, which the harness never asks for.

## A run's log {#logs}

The forge's facade gives a run's end and, when it failed, its own words (`reason`, the last error it wrote); it does not read the whole log. The run's page (`url`, or a deployment's `inspectorUrl`) shows it, step by step. From this machine, the failed steps only, the run's number being the last segment of its page's address:

```bash
gh run view <run> --log-failed
```

The whole log: `gh run view <run> --log`. Both need the right to read the repository; a run's log is kept 90 days by default.

## Collaborators {#collaborators}

Access to a repository is given by an invitation: GitHub emails the person, who accepts it, and until then the invitation is listed as pending. The harness reads the list again after every change, pending invitations included.

- **A person's own repository** has no roles: every collaborator may push, and wherever a push deploys, deploy. Only the owner changes its settings or deletes it.
- **An organisation's repository** gives a role: `pull` (read), `triage` (issues and pull requests, no writing), `push` (the default: write, open pull requests, start the automations), `maintain` (push, plus some settings), `admin` (everything, deleting the repository included).

By hand: the repository's **Settings**, **Collaborators** (for an organisation, **Collaborators and teams**), **Add people** to invite someone; to take an access away, the person's line, **Remove**. A pending invitation is cancelled the same way.

## Delete a repository {#delete-repository}

The harness deletes one repository itself: the one `/bootstrap` created for a person's project, when `/delete-project` deletes that project and the person confirmed it (rule 13 of the forge contract). GitHub deletes a repository for an administrator of it (its owner, or an owner of its organisation), with a key that holds the right to delete repositories (`delete_repo`), which `gh` does not ask for when it signs in. The inventory reads it without changing anything; when it is missing, `/delete-project` offers to ask GitHub for it: it runs `gh auth refresh -h github.com -s delete_repo`, which prints a one-time code and the page `https://github.com/login/device`, and the person pastes the code there and authorises. When `gh` uses a key an environment variable gives (`GH_TOKEN`, `GITHUB_TOKEN`), no command changes it: that key is replaced, or the repository is deleted by hand. GitHub deletes at once: the harness reads the repository back gone before it says so.

Any other repository is deleted by the person, on the address the inventory read at GitHub: **Settings**, **General**, at the very bottom of the page (**Danger Zone**), **Delete this repository**, then type the repository's name to confirm. Deleting it removes its code, its issues and its automations' history for good; a repository that should be kept without being used is **archived** instead, on the same page.

## Archive a repository {#archive}

In an organisation, `/delete-project` archives the project's repository rather than deleting it: `$FORGE archive`. An archived repository is read-only for everyone, and GitHub's documentation does not say that it stops the automations that run on a schedule (read on 09/10/2026: its list of what becomes read-only does not name them). So the archive pauses them first, each one read back, then removes the repository's secrets (they would stay valid where they were issued), then archives, read back. Its answer names what it paused (`pausedAutomations`) and the secrets it removed (`removedSecrets`, names only, never a value).

To bring the project back: on the repository's page, **Settings**, **General**, at the bottom of the page, **Unarchive this repository**. Then, in its **Actions** tab, each automation the archive paused, **Enable workflow**: unarchiving resumes none of them. The secrets it removed were kept nowhere: the gestures that set them up put new ones.

## Move a repository {#transfer}

A project that enters an organisation, or leaves it, moves with its repository: Settings, General, at the bottom of the page, **Transfer ownership**. Toward an organisation, the person who transfers must be allowed to create repositories in it, and the move is immediate. Toward a person's account, that person receives an email and accepts it first. GitHub sends visitors of the old address to the new one, and the folders that push to it keep working. The project's manifest still names the old address until the harness writes the new one there (`/adopt-project`, for a project that enters an organisation); until then, a gesture made from a folder that pushes to the new address acts on the repository under the name GitHub gives it.

`$FORGE transfer --from <account>/<name> --to <account>` makes the same move, and reads it back: the repository must answer under its new name before it is said transferred. Asked again once it moved, it says so and moves nothing.

What a transfer carries (GitHub's documentation, read on 09/10/2026): the history, the issues and requests, and also the repository's secrets, webhooks and deploy keys, which stay attached to it; its collaborators keep their access, and the former owner becomes one. The pages it published are not redirected. Before a project made on a person's account enters an organisation, its secrets are read by name (`$FORGE snapshot`), and a key of the person's account among them is removed (`$FORGE delete-secret --name <NAME>`, read back gone); its webhooks and deploy keys are reviewed by hand, in the repository's settings.

## Before you start {#prepare}

What the person needs before the first use, said once, before anything is created (`/start-hypervibe-code` reads it for the stack's list).

- **Account**: a GitHub account (the free plan is enough). Its command line is installed and signed in by `/start-hypervibe-code`, in a browser (`#install`, `#sign-in`).
- **Payment**: none.
- **Cost** (checked 2026-10-06, https://docs.github.com/en/billing/concepts/product-billing/github-actions): free: unlimited private repositories, and 2,000 automation minutes a month for the private ones. Beyond that allowance, about 0.006 USD a minute once a payment method is set; without one, the automations stop until the next month.
- **Time**: about two minutes, the sign-in included.

## When this forge is optional {#optional}

On a stack whose site is built at its host from the person's computer (the European stack), this forge is optional (decision of the author, 18/12/2026): `/start-hypervibe-code` asks once whether the code also goes here, following `scripts/stack/START.md#forge-choice`. What is particular to this forge, to say in that question:

- **Who runs it**: GitHub, an American company (Microsoft). Only the code goes there: never a key, never the `.env`, never a visitor's data, which stay with the stack's European providers.
- **Why no European forge is offered instead**: none is simple and free for a private project. Codeberg and the forges of free software (Framagit and the like) refuse this kind of project, and a forge of one's own (Forgejo, GitLab) is a machine to pay for and to keep. Checked on 21/11/2026.
- **What it costs**: nothing for private repositories on the free plan; the site never deploys through it here, so its automation minutes are not used.
