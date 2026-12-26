# Moving a project to another provider

Read when a person wants an EXISTING project to change provider for one capability or several: its site's host, its database, its file storage, its clock (a stack applied with `/start-hypervibe-code pile=<preset>` changes the machine's choice, never a project made before it: that project's own `.hypervibe/stack.json` says what it uses). There is no single command for it: each facade changes its own part, in the order below, and some gestures are the person's, said as such. Nothing here names a provider. A provider this harness does not ship can be one too, once it is a module of the person's own (`/add-module`): the order below is the same. `${CLAUDE_SKILL_DIR}/../../` is the plugin's root. Speak to the person in their language, in plain words.

Written from a real round trip (beta 2 of 3.5.0, 26/11/2026: a project moved from one stack to another and back, done by hand facade by facade).

## Before anything {#before}

1. **A backup first**: `/save-project`. A move copies data from one provider to another, and a wrong step can leave the site with an empty database.
2. **Say the order of magnitude**: the site will be offline, or read its former data, for the time of the move (a few minutes to an hour, depending on the data). Ask the person's yes for the whole move, then still ask at each gesture the guardrail stops.
3. **Say what the harness does not do** (below, "What stays yours"), so the person knows from the start what they will copy by hand.

## The order {#order}

Each step reads its facade's answer before the next one. Each `use` writes the project's choice in its stack manifest, nothing else.

1. **The site's host**: `node scripts/host/host.mjs use <provider> --project-dir <dir>`, then `create --name <name> --project-dir <dir>` (it records the site and links the folder for the host's own tool, `link` in its answer; `node scripts/host/host.mjs link --project-dir <dir>` does it again for a site that already exists). The answer of `use` carries `clientIp` when the project has `src/lib/client-ip.ts`: the file is rewritten for the new host (where it carries the visitor's address), which the limits per address of the sign-in and the sign-up depend on. `written: "kept"` means the person edited it: say so, and check it by hand.
2. **The database**: `node scripts/db/db.mjs use <provider> --project-dir <dir>`, then `node scripts/setup-db.mjs --name <name> --replace`. Without `--replace`, `setup-db.mjs` refuses (`DB_ALREADY_WIRED`) when the project's `DATABASE_URL` points at another provider's database: it would create the new one and overwrite the connection, cutting the site from its data. Then the **data**: they are not moved by the harness (below).
3. **The file storage**: `node scripts/storage/storage.mjs use <provider> --project-dir <dir>`, create the bucket as `/add-storage` does, then `credentials <bucket> --residency <r> --project-dir <dir>`. A key of the former provider left in `.env` under the same names is not taken for the new one: a new key is made. Then the **files** (below).
4. **The clock**: `node scripts/clock/clock.mjs use <provider> --project-dir <dir>`. Its answer says:
   - `former`: the project's jobs stay on the former clock and keep running there. Register them on the new clock (as the skills that made them do: `/add-cron`, the reminders, the backups), then list and remove each one from the former with `jobs --project <name> --former <former>` and `unregister --project <name> --task <task> --former <former>` (the person's yes first). A forgotten job keeps calling the former site every day. Once no project of the account has a job there any more, the former clock itself goes: `retire --former <former> --dry-run` says what would go (the account's own jobs, its secrets, the watch's key, its place at the provider), then `retire --former <former>` removes it (the person's yes first; it refuses, naming them, while a project still has a job there). A provider that keeps a deleted secret's name for a while says until when (`namesKeptUntil`): its value is already erased.
   - `timezones: false`: this clock runs every schedule in UTC. Say it BEFORE registering a job at a set hour: a mail at 7 in Paris becomes a schedule in UTC, and moves by one hour with summer time.
5. **The privacy policy**: `subprocessor --apply --project-dir <dir>` on each of the host, database and storage facades that changed (`db.mjs` and `storage.mjs` with `--residency <r>`, the residency chosen above): the list of subprocessors follows. The former provider's entry is removed with the registry's own script, as `/rgpd-audit` says.
6. **Publish**: `node scripts/host/publish.mjs --check --project-dir <dir>` says how the project now goes online. A project without a repository answers `how: "host"` with `folder: true`: its folder is sent from this machine, a push publishes nothing. Follow its `do`.
7. **Check online**: the site answers, the sign-in works, a file is served from the new storage, a scheduled route answers (`clock.mjs trigger` says `started`; a call of the route itself proves it), a mail arrives.

## What stays yours {#yours}

The harness changes providers; it does not move what they hold.

- **The database's rows.** Copy them from the former database to the new one with a script of the project (the `pg` package reads one and writes the other), the site stopped or in maintenance, then compare the counts table by table. On a way back to a database that still exists, copy only the rows written in the meantime.
- **The stored files.** Copy them bucket to bucket with a script (the `@aws-sdk/client-s3` package reads one and writes the other), then check that a file is served from the new storage.
- **The former resources.** The former site, database, bucket and their keys stay where they are, and may still be billed: list them for the person, and remove them only once the new site works, each with its own facade (`/delete-project` removes a whole project, not one former provider).

## Left behind, said by the facades {#left}

- **An older connection to the database** (`db.mjs deliver`, on a way back to a database that still exists): `olderConnections` says how many still work, and how to retire them once the site reads the new one. When the connection has an end date, register the reminder again with the new date.
- **The former driver** (`db.mjs wire-client`): `formerDrivers` lists the packages of another database module still in `package.json` that no file imports. Removing them is the person's choice: `pnpm remove <package>`.

## A project that names no stack, on a machine that changed stack {#unsettled}

A command that creates something (a database, a bucket, a scheduled task, a key, a site) may stop with `reason: "stack-unsettled"`: the project's own files say its site is at another host than the stack of this machine, and the project names no stack. Nothing was created. This is a question for the person, never a failure and never yours to answer: say in plain words where the site is and which stack the machine is on, and ask which stack the project lives on. Then write the answer in the project, and run the same command again:

```bash
node scripts/stack/preset.mjs pin --project-dir <dir> --as <stack>
```

The file it writes (`.hypervibe/stack.json`) goes with the project's next commit, and the question is not asked again. A project that mixes providers on purpose names each one with its facade's `use <provider>` instead. Reading, saving and removing a project never ask this. Moving the project to the machine's stack for good is the order above, not this answer alone: it says where the project lives, it moves nothing.

## Renaming a project {#rename}

Read when a person wants to rename an existing project ("I named it badly at the start"). There is no command for it, and none is planned (decision of 29/11/2026): renaming a project that is online is rare, and every provider renames its own part in its own way.

The project's name is a technical key: the harness finds each of the project's resources by it (the site at its host, the database, the bucket, the repository, the clock's jobs, the backups), and `/delete-project` and `/save-project` find them the same way. Renaming one side and not the others breaks that matching, quietly.

- **What changes without risk**: what visitors and the person see. The site's title and texts, the name shown in the app, the `name` of `package.json`, and the address: a domain of its own with `/add-domain` replaces the provider's default address for everyone.
- **What is better left as it is**: the project's folder name, and the name of each resource at the providers (host, database, bucket, repository, clock's jobs). Nobody sees them once the site has its own domain.
- **When the technical name really has to change**: make a new project under the new name, move it as this page says (same order, same data to copy), then retire the former with `/delete-project` once the new site works. Say it plainly to the person: it is a move, not a rename.
