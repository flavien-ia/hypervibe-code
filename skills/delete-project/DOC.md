# /delete-project

Cleanly and permanently deletes a Hypervibe Code project and all of its associated cloud infrastructure. Before any action, a big warning and a double confirmation, because the operation is **irreversible** (database, hosting, stored files, backups, payment webhooks, cloud services). What it leaves in the DNS and the email is shown one by one and kept, unless you name it.

## When to use it

- You are abandoning a project (test, prototype, obsolete app) and you want to **clean everything up** so you don't leave cloud infrastructure lying around
- You want to **avoid paying** for services that stayed active (a continuous process, Stripe live, Neon beyond the free tier, etc.)
- You want to **free up quotas** on your free plans (storage, database, hosting) for your next projects
- You want to **decommission** an app that will no longer be used (end of a mission, a client leaving, a complete redesign)
- You want to clear away an old folder or a mock-up **without any cloud infrastructure**: nothing is deleted for you, but Hypervibe tells you whether its code would be lost (never committed, never pushed, put aside with git stash, no repository at all), whether it can go without loss (the online repository, asked directly, holds all of it), or that it cannot tell (the online repository no longer answers), offers a backup first, finds the notes and skills that still name it, and gives you the folder to delete

## How it works

The deletion happens in **4 phases**, with an explicit validation point at each critical step.

**Phase 1: Identification + big warning**

1. Hypervibe finds which project you mean: the name you gave, or the project of the folder you are in. It asks only when it cannot tell, and lists the projects to choose from when several match.
2. A full-screen warning is displayed, listing everything that will be deleted: data, backups, the live site, stored files, any paid subscriptions.
3. **First confirmation**: Hypervibe offers you 3 options:
  - Yes, I confirm the permanent deletion
  - No, just pause it (pause the site at its host, put the database to sleep, without deleting anything)
  - No, I cancel
4. **Second confirmation**: Hypervibe asks you to **retype the exact name** of the project (case-sensitive) to validate. If the string does not match, the skill stops.

**Phase 2: Complete inventory**

Hypervibe runs a parallel scan over **17 surfaces** to identify everything that belongs to the project:
- Hosting (Vercel by default)
- Database (Neon by default)
- File storage (Cloudflare R2 by default, in every residency)
- The domain's zone, the records written for the project and email forwarding (at the zone host, Cloudflare by default)
- The sending domain and the project's own sending key (at the email sender)
- The Workers an earlier version created for the project (Cloudflare)
- Automatic backups (the project's backup task on your shared clock, and the copies it made, kept apart at the database's provider: shown with their number before you choose, they go with the database, and the project's own space at that provider goes last, once empty)
- Scheduled tasks (the project's tasks on your shared clock, which would otherwise keep calling a dead address; on its own repository's schedule, they are paused, and leave with the repository)
- Payments (Stripe webhooks)
- Caches and queues (Upstash)
- Local environment variables and those at the host
- Local code folder + dependencies
- The project's Claude memory
- Code repository (at the forge, GitHub by default; a project without a forge, as on the European stack, hears nothing about one): deleted by the skill when `/bootstrap` created it for this project and the forge lets the harness's key delete a repository (a forge on an instance of your own leaves that gesture to you: you get its address and the steps)

On the **European stack** (everything at one European provider), the same pass covers, brick by brick:
- The site and its image registry at the host
- The Postgres database, with the copies its backup kept apart, the key of its weekly export and the bucket of those exports
- The S3 file storage, and its keys
- The project's tasks on the clock
- The project's own keys (the site's, the database's, the backup's, the sending key)
- The project's own space at the provider itself, removed last once it is empty
- The DNS at the registrar: kept, unless you name a record
- The sending domain at the email sender: kept unless you name it; when it serves this project alone, naming it revokes it, and the project's space then leaves with the rest. Kept, it holds that space, which stays with it

The scan also detects **third-party services** plugged in outside the Hypervibe stack (Sentry, OpenAI, Mapbox, Notion, etc.) by analyzing your environment variables.

Matching is precise to the word: each resource is attributed to the most specific project (deleting `bistro` touches nothing that belongs to `bistro-chic`), and the shared clock that runs your backups and scheduled tasks is never listed.

At the host, the site is looked for in **all your spaces** (at Vercel: the free team it creates for everyone, your company's, a client's), and designated by its id and its space, not only by its name. If two of your sites bear the same name in two different spaces, Hypervibe asks you which one to delete instead of picking for you.

**Phase 3: Scope selection**

Hypervibe presents you with a clear recap in 5 sections:

- **🔵 Hypervibe infrastructure** that the skill can delete automatically
- **🟠 Detected third-party services** for you to delete yourself (Hypervibe gives you the exact URL and the click-by-click steps for each one)
- **🟡 Mandatory manual actions** (deletion of the local folder, of a code repository `/bootstrap` did not create, the Google/GitHub OAuth clients) that the skill cannot do for you
- **🟣 What the project leaves in the DNS and the email**: the domain's zone, the records written for the project, the forwarded addresses, the sending domain (which you can name only when it serves this project alone, as on the European stack), the Workers of an earlier version. Everything is **kept by default**: removing a record or a forwarding rule can make the domain's mail bounce, and a domain often serves more than the project.
- **⚪ Deliberately left untouched** (the email sender's account and its account key, Stripe products)

You choose: delete everything, or keep certain pieces (the database, the code repository). Then, if you want, you name what should go from the 🟣 section, one item at a time: a zone is confirmed apart, by its exact name, since it takes all of the domain's mail with it. The skill launches nothing until these choices are validated.

**Phase 4: Execution + report**

Hypervibe chains the deletions in parallel where possible (the site, the storage, the Stripe webhooks, Upstash, the project's sending key, and what you named of the DNS and the email) then serially where there are dependencies (the database, then the project's backup and scheduled tasks on the shared clock, then Claude memory, and the code repository last). If the database cannot be deleted, its backup and its reminders stay with it, and the report says so.

If your vault has closed in the meantime (its session lasts twelve hours, and confirming can take an evening), nothing is deleted at all, the site included: Hypervibe asks you to open the vault again, then resumes with the same inventory. A project is never left half deleted for a key that could not be read.

At the end, a report shows you:
- ✅ What was deleted automatically
- 🟡 The manual actions you still have to do (local folder, code repository, OAuth, detected third-party services), with the exact path and the clicks to make for each
- ℹ️ What was deliberately left in place

## What it does for you

- Deletes **all the automatable Hypervibe infrastructure** of the project in a single pass
- **Proactively detects the third-party services** you plugged in along the way and that could keep billing
- Gives you, for each remaining action, **the exact URL and the click-by-click instructions**
- Preserves **shared services** (the email sender's account, what the project leaves in the DNS and the email unless you named it, automatic backups of other projects) without touching anything on them
- Leaves **no orphaned resource** of the project in your cloud accounts other than what it shows you: what you chose to keep, what it cannot delete for you (each one in the report, with the gesture that removes it), and what holds what you kept (on the European stack, the project's space at the provider stays as long as a kept sending domain or stored files live in it)

## What it creates for you

Nothing in your project: this command removes. Here is what it leaves in your hands:

- **A complete backup, if you say yes**: before the double confirmation, Hypervibe offers to make one right away (a zip with the code and its history, the database, the environment variables, the stored files, the Claude memory and the configs), and gives you its path and its size
- **The complete inventory**, shown before anything is deleted: what will go, what stays, what is yours to do, and what could not be checked
- **A verdict on the code in your folder**: deletable without loss, code lost if deleted, or unknown, with the reasons
- **The final report**: what was deleted, the manual actions in the order to follow (each with its address and its clicks), and what was deliberately left in place
- **What you chose to keep** (the database, the code repository), and your local folder, which Hypervibe never deletes

The backup zip holds secrets in plain text: treat it as a confidential document. If you asked for it and it fails, the deletion stops there; if it comes back incomplete, Hypervibe names what is missing (files of your code included) and waits for your answer.

## Prerequisites

- The project must be a Hypervibe project (created via `/bootstrap`)
- You must be connected to the relevant services (`/start-hypervibe-code` handles this for the forge, the site's host, the zone host and the database)
- You must have administrator rights on the project (typically the case if you created it)

## Tips

{{callout:info|Protect the accounts shared between your projects}}
If several of your projects use the same personal account (an API key, a CRM), list it once in `~/.hypervibe/delete-project-keep.json` on your computer: `/delete-project` will then always keep it, whichever project you delete. Claude can write the rule for you. If this file becomes unreadable, the deletion says so before proposing anything.
{{/callout}}

{{callout:warning|The operation is strictly irreversible}}
Once the deletion is launched, **no data can be recovered**. If your project contains important information (real orders, user accounts, photos uploaded by clients...), first take a backup (`/save-project` does it in one go: code, database, stored files, the domain's zone) before launching the skill. The double confirmation exists precisely for that.
{{/callout}}

{{callout:tip|You can just pause it}}
If you are hesitant about permanently deleting, choose the "just pause it" option at the first confirmation. Hypervibe suspends the site at its host and puts the database to sleep: no spending, no traffic, but nothing is lost. You can reactivate later if needed, or re-run `/delete-project` to delete it for good.
{{/callout}}

{{callout:info|Stay in control of what gets deleted}}
At Phase 3, you are not required to delete everything in one block. For example, you can keep the database (to recover the data later) while deleting the hosting. The DNS and the email stay in place as long as you don't name what should go: the domain can serve a new project. Hypervibe offers you each option à la carte.
{{/callout}}

{{callout:info|The code repository: only the one /bootstrap created}}
Hypervibe deletes one repository, and only that one: the repository `/bootstrap` created for this project, which the project's folder pushes to. The inventory says it plainly before you choose, and you can keep it. Any other repository (created by hand, adopted, or found only by its name) stays yours to delete: you receive its address at the forge at the end, with the gesture that deletes it (at GitHub, the default forge: in Settings, Danger Zone). Some forges ask for one more permission before Claude can delete a repository (at GitHub, deleting repositories): Hypervibe asks you before anything is deleted, and you paste a short code on the forge's page. Say no, and the repository simply becomes a manual step. Once the repository is gone, Hypervibe offers to give that permission back, with the same short code: the forge would otherwise keep it. Some forges also keep a deleted repository for a while, which its owner can still restore, before it goes for good: the report tells you until when.
{{/callout}}

{{callout:info|The local folder remains your responsibility}}
For security reasons, Hypervibe never deletes the code folder on your computer. At the end of the process, you receive the exact path to open in Windows Explorer to delete it. It is a conscious step to avoid losing code by mistake: until you delete it, the code still sits there, even once the repository is gone.
{{/callout}}
