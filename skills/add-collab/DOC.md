# /add-collab

Invite or remove collaborators on your project without opening them an account at your host. Everything goes through the forge that keeps your code (GitHub, by default): its automations deploy the site on every push, with a key that can deploy this site and nothing else.

## When to use it

- You want to **invite a developer** to work on your project without paying for an extra seat at your host
- You want to **remove a collaborator** (an employee leaving, end of an engagement, etc.)
- You just want to see your current list of collaborators

## How it works

1. **Setup, the first time**: Hypervibe Code sees that the deployment chain through the **repository's automations** (for example GitHub Actions, at GitHub, the default forge) is not in place yet, and sets it up:
  - A **key limited to your site** is made: it deploys this site and nothing else of your account. When your sign-in at the host cannot make one (the usual case), Hypervibe guides you through making it yourself in a minute, and you paste it in a window that opens on your screen, never in the conversation.
  - That key and the site's identifiers are stored in the repository's secrets
  - Two automations are added to the project: every `git push` to the repository's main branch goes to production, every other branch gets a preview
  - The host stops deploying the repository by itself: no more double deployments, **nothing to set on your side**

   This setup happens only **once per project**: on subsequent runs, Hypervibe jumps straight to collaborator management. If an earlier version set the project up, storing your personal token in the repository, Hypervibe replaces it and tells you how to delete that old token.

2. **Current list**: Hypervibe displays the existing collaborators; on an organisation's repository, with their role (on your personal repository, they all have the same right, the right to push).

3. **Your actions**: you say in plain language what you want to do:
  - *"Add alice"*, an invitation is sent to the account `alice` at the forge: on your personal repository every collaborator gets the same right, the right to push (on an organisation's repository, a role can be chosen)
  - *"Remove bob"*, bob is removed from the collaborators immediately
  - *"Add charlie and remove dave"*, multiple actions in a single sentence
  - *"Add eve as admin"*, a specific role, on an organisation's repository (you can also ask for `pull`, `triage`, `push`, `maintain`)

4. **Verification + recap**: Hypervibe re-lists the collaborators after each action so you can see the up-to-date state. It says "removed" only once the forge confirms it: an invitation still pending is cancelled, and a list that could not be read is said to be so.

## What it creates for you

- On the first run: the complete **chain of the repository's automations** (two automations, the key limited to the site and its identifiers as repository secrets), which lets people deploy without an account at the host
- Over time: **invitations sent** to collaborators (they receive an email from the forge to accept)
- **Immediate removals** when you remove someone

## Prerequisites

- The project must have its **repository at the forge** (GitHub, by default), and its site online at your host (typically after `/bootstrap`)
- You must be the owner (or have admin rights) on the repo

## Tips

{{callout:tip|Why the repository's automations rather than the host's own integration}}
The host's native integration deploys every push, but it wants every person who deploys to be a member of its team, often a **paid seat** per person. With the repository's automations, **any collaborator of the repository** deploys just by pushing their code. You remain the only account holder at the host, and the key stored in the repository can only touch this site.
{{/callout}}

{{callout:warning|One push = one deploy}}
Once the chain is in place, **any push** to the repository's default branch (by any authorized collaborator) triggers a production deployment. Pushes to other branches create previews. If you want to prevent that for some contributors, protect the default branch in the repository's settings at the forge (a review required before merging).
{{/callout}}

{{callout:info|On a site built at its host}}
On the European stack, your site is put online by Hypervibe from your computer, with the key of your account at the host. Your collaborators do not hold that key: they can push code to your repository, and you publish. `/add-collab` explains it before changing anything. The project needs a repository at a forge for that: a project created without a forge has none, and `/add-collab` tells you at once.
{{/callout}}

{{callout:info|Removing a collaborator does not roll back their deployments}}
When you remove someone, **the deployments they already made stay online**: nothing is undone automatically. If you want to remove a specific deployment, do it from your site's page at the host.
{{/callout}}
