---
name: _track-resource
description: Internal helper - records a cloud resource in the project's resource manifest (`.hypervibe/resources.json`), right after a skill creates or adopts it. The manifest is what /save-project and /delete-project read first, instead of guessing resources by name similarity. Triggered by every provisioning skill (add-db, add-storage, add-domain, add-cron, add-backup-db, add-stripe, bootstrap...). Not meant to be invoked directly by users.
user-invocable: false
allowed-tools: Bash Read
compatibility: "Agent Skills standard (Claude Code or Codex). Requires Node.js; most workflows also use pnpm, git, and project CLIs (the forge's and the hosting provider's)."
---

# Track resource - Internal helper

You record a cloud resource in the project's **resource manifest**: `.hypervibe/resources.json`, at the project root, versioned with the code. You work silently - no user-facing message for a successful recording.

## Why this matters

Backups and deletion used to rediscover resources by matching their names against the project name. That inference fails silently both ways: a bucket named differently from the project is missed (a backup ships without a single file), and a similarly-named resource of another project can be swept in. At the moment a resource is **created**, its identity is known with certainty - the manifest keeps that certainty. A resource that is not recorded is invisible to `/save-project` and `/delete-project` until their name-guessing fallback happens to find it.

## The command

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/manifest/manifest.mjs" add \
  --project-dir "<project-root>" \
  --kind <kind> --name "<name>" \
  [--id "<stable-id>"] [--field k=v ...] \
  --added-by <calling-skill> [--shared] [--note "<short human note>"]
```

- **`--project-dir` can be any folder inside the project**: the tool anchors the manifest at the **repository root** on its own (nearest `.git` upward), and readers walk up the same way. One manifest per repository: a **monorepo** with several apps has a single manifest at its root, listing every app's resources (two sites deployed from one repo are two `host-app` entries in the same file); in an **umbrella folder** holding several repositories, each sub-repository has its own, and the umbrella never has one.
- **Idempotent**: re-running updates the entry in place (`action: "unchanged"` or `"updated"`). Call it unconditionally after the resource exists - including when the resource already existed and the skill merely connected it to the project.
- **`--id` whenever a stable id exists** (the site's id at its host, the database's id at its provider, Stripe webhook id...). Ids survive renames; names do not.
- **`--shared` for mutualized infrastructure** (e.g. a database two projects read, a DNS zone several sites use). A shared resource is listed so backups know it exists, and deletion knows to NEVER remove it. **Never on the project's own registrations on the account's shared clock**: a `cron-job` calls this project's route and a `db-backup` is this project's database's (shared only if the database itself is declared shared). Marked shared, they would outlive the project; `manifest.mjs add` refuses it. The shared clock itself is not recorded at all: it is the account's, and deletion leaves it alone by itself.
- The script prints one JSON line. `ok: false` means the write was refused - read `reason` and fix the call; do not silence it.

## Kinds and their fields

| Kind | `--name` | `--id` | Typical `--field` |
|---|---|---|---|
| `host-app` (or the kind an older project's site entry already carries) | site name | the site's id at its host | recorded by the host's facade itself when it creates the site (`host.mjs create --project-dir`, as `/bootstrap` does; `host.mjs record` for a site that already exists), with its space and region: never by hand |
| `db-database` (or the kind the project's database module already wrote before it) | database name | the database's id at its provider | recorded by the database facade itself (`db.mjs create`, which `/add-db` runs; `db.mjs record <project>` for a database that already exists), with its residency: never by hand |
| `storage-bucket` (or the kind a storage module declares for an earlier version, its `meta.manifest.kinds`) | bucket name | - | recorded by the storage facade itself (`storage.mjs create`), with its residency: never by hand |
| `cf-worker` | worker name | - | - |
| `dns-zone` | apex domain (`example.com`) | the zone's id at the zone host | - |
| `dns-record` | the record's full name (`www.example.com`) | the record's id at the zone host (or at the registrar that serves the zone) | recorded by the zone's facade itself when it writes the record (`dns.mjs put --project-dir`), or by the registrar's (`registrar.mjs put-record --project-dir`, with `at`), with `zone`, `type` and `purpose`, and removed with it: never by hand |
| `stripe-webhook` | endpoint URL | `we_...` | - |
| `upstash-db` | database name or REST host | - | - |
| `cron-job` | job name | - | `clock=shared` (the shared clock) or `clock=repository` (the project repository's own schedule), `schedule=0 3 * * *` |
| `db-backup` | backup target name | - | - |
| `email-route` | address (`contact@example.com`) | - | `zone=example.com` |
| `email-domain` | the sending domain (`example.com`) | - | recorded by the email facade itself when it adds the domain at the sender (`email.mjs add-domain --project-dir`), with `provider`: never by hand |
| `email-key` | the key's name at the sender | the key's id | recorded by the email facade itself when it makes the project's key (`email.mjs project-key --project-dir`), with `provider` and `domain`, and removed when it revokes it: never by hand. An identifier, never the key |
| `ai-key` | the project's name | - | `provider=<the AI provider>`, `hash=<the key's identifier>` (never the key) and `holder` (`site`), recorded by the AI facade itself (`ai.mjs create-key --record-in`, which `_ensure-ai` runs); or `provider=<anthropic\|openai>` and `mode=direct` for a direct provider the person chose (`_ensure-ai`) |
| `repository` (or the kind an older project's repository carries, which the forge's module declares) | the repository's path at its forge (`owner/name`) | - | `provider=<the forge module>`; recorded by `/bootstrap` itself once its first push is read back, and by `manifest.mjs adopt` for a folder that pushes to the project's forge |

## Hard rules

1. **Identifiers only, never secrets.** No tokens, keys, passwords, connection strings. The script refuses field names and values that look like credentials - if it refuses, the fix is to drop that field, never to rename it around the guard.
2. **`.hypervibe/` is committed.** Never add it to `.gitignore`; the manifest documents the project's infrastructure for humans too. (Secrets never being in it is what makes this safe.)
3. **Record after the resource exists**, not before: a failed provisioning must not leave a phantom entry. If a skill deletes or replaces a resource, also run `remove` for the old one (a bucket is the exception: the storage facade removes its entry when it destroys it):

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/manifest/manifest.mjs" remove \
  --project-dir "<project-root>" --kind <kind> --name "<old-name>"
```

4. **The manifest is declarative, not authoritative.** Consumers (`/save-project`, `/delete-project`) still scan the real accounts and surface differences; recording here does not replace their checks, it feeds them.
