# /save-project

Creates a **complete backup** of a Hypervibe Code project as a timestamped zip. Useful before `/delete-project`, before a big refactor, at the end of a mission, or for a personal archive.

## When to use it

- Before running **`/delete-project`** on a project: belt and braces, just in case
- Before a **big refactor**: a clear point to return to if the refactor goes sideways
- At the **end of a mission**: deliver a complete dump to the client, or keep it for yourself as an archive
- **Before a risky experiment**: changing the DB, migrating the stack, reworking auth...
- As a **yearly archive**: a snapshot stored offline, disconnected from the cloud services

## How it works

1. **Preflight**: Hypervibe detects the project (from the current folder or the argument), verifies that it really is a Hypervibe project (a site recorded at its host, a git repository, Next.js), and presents a recap of what will be included.

2. **Questions**:
   - **Include the stored files?** If the project stores files (uploaded images, videos, documents), Hypervibe asks whether you want them in the zip. They are read in the project's storage, the one its stack chose, whatever the stack. If there is a lot of content, it can take a while.
   - **Where to save the zip?** By default your Downloads folder, otherwise the current folder or a path of your choosing.

3. **Execution**: Hypervibe runs in sequence:
   - **The code**: a complete git bundle (the whole history), the uncommitted changes captured as a patch, the files git does not track copied beside it, and everything you put aside with git stash. A file too large (above 50 MB) or impossible to read is named in the report, never left out in silence. A project without an online repository is backed up the same way: the code lives on your computer, and that is what the bundle carries.
   - **The environment variables**: read at the site's host, one file per environment it keeps (production and preview; development too at a host that keeps one, while at a host that keeps none, as on the European stack, the project's local `.env` is the development environment), plus a copy of the project's local `.env` files. A host never gives back a secret's value: its name is noted at the top of the file.
   - **The database**: the schema and one JSON file per table, read by the database module the project's stack chose
   - **The stored files** (if chosen): each bucket of the project, in a folder of its own, with its residency (in the EU or not) so that a restore puts them back in the same place
   - **The Claude memory** of the project
   - **The configurations**: the site at its host, the project's scheduled tasks on its clock, the repository at its forge when it has one, the domain's zone, each when the project has one. Added, only for a project that has them: the configuration of a worker of the project's own, the description file an older project kept for its processes, and the Stripe webhooks (URLs and events, **without the `whsec_...` secrets**)

4. **Final zip**: everything is compressed into `<project>-snapshot-<TS>.zip` with a `MANIFEST.md` at the root that describes the content, what could be missing, and the restoration procedure.

What could not be read is said, never counted as saved: an unreadable clock, a database table that was refused, a file of the code that could not be taken show up in the report and in the zip's `MANIFEST.md`.

## What it creates for you

A zip with this structure:

```
<project>-snapshot-YYYYMMDD-HHMMSS/
├── MANIFEST.md           ← date, content, what is missing, restoration procedure
├── code/                 ← git bundle + package.json + working-changes.patch + untracked files + stashes
├── db/                   ← schema.json + one JSON per table
├── env/                  ← one .env per environment the host keeps + local/ (your .env files)
├── storage/              ← the stored files (if included)
├── memory/               ← Claude memory files for the project
└── config/               ← the site at its host, the clock, the repository, the domain's zone (no secret)
```

## Prerequisites

- The project must have a local folder on the machine (at minimum a `package.json`)
- The project's services connected to your computer (`/start-hypervibe-code` takes care of it): the skill skips what it cannot read, and says so, without crashing

## Tips

{{callout:warning|The zip contains plaintext secrets}}
The `env/` folder holds the project's environment variables, so your API keys in plaintext (DATABASE_URL, your email provider's key, Stripe's, etc.). Keep the zip somewhere safe, as a confidential document: no unencrypted email sharing, no public storage, delete it as soon as it is no longer useful.
{{/callout}}

{{callout:info|No automatic restoration}}
The skill does not offer a `/restore-project`. This is intentional: restoring a complete environment (the database, the stored files, the site at its host, the clock, the domain, the webhooks) is a sensitive operation that deserves human eyes at every step. The `MANIFEST.md` inside the zip describes the procedure step by step, and you can always reopen Claude Code in the extracted folder to be guided.
{{/callout}}

{{callout:tip|The safety net before /delete-project}}
The reflex: before permanently deleting a project with `/delete-project`, run `/save-project` first. You have your backup zip, then you can delete with peace of mind.
{{/callout}}

{{callout:warning|Many stored files take time}}
If your buckets contain many large files (videos, high-resolution images), the download can take several minutes or even hours. If you are in a hurry or do not need the content, choose not to include the stored files: the snapshot will still include everything else.
{{/callout}}

{{callout:tip|A backup every week without thinking about it}}
Say "schedule my backups": your Claude then takes a complete backup of the project every week on this computer (the latest four are kept, and always the last complete one, even when the following ones have holes) and sends a lighter copy to your storage, without your secret settings nor your stored files. It runs while the Claude app is open, and uses a little of your Claude subscription at each run. If it stops running, Hypervibe Code tells you when a session opens. "Stop my scheduled backup" removes it, and leaves the backups already taken where they are.
{{/callout}}
