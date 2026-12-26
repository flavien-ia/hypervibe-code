# The weekly export of a project's database

Some database providers keep nothing that can be restored on their free plan: for such a database, the export is its one backup. Others keep copies of their own, inside themselves: an account that is closed, or a provider that is down, takes those with the database, and the export is then a copy kept OUTSIDE the provider, on top of them (the person's choice: `export-status` says which of the two it is, `serves`). Either way, the project's own repository exports the database every week: an automation of the repository runs a script carried in it, which reads the database with a read-only key, writes an export in the format of `/save-project` into a bucket kept for the exports alone, keeps the last eight (two months), and says in one line what it did. The forge tells the person when an export fails, as it does for any automation.

## What an export reads {#reads}

What leaves a database is counted by its provider, and a free plan caps it. An export therefore reads only what changed: each export keeps, in its summary, a fingerprint of every table, computed in the database itself (the number of rows, two sums over each row, the table's columns: one row comes back, whatever the table's size). The next export computes them again; a table whose fingerprint has not moved is not read, and its file is carried over from the latest export, inside the bucket. The file carried over is checked first (the table's rows, as many as the database counts today): one that is cut short or gone makes the whole export be read again, once. Each folder of the day therefore holds every table, and is put back like any other. A fingerprint that cannot be computed decides nothing: the table is read.

The worst case stays a database whose every table changes every week. `export-setup` measures it where it can (the database's weight, against what its plan lets out in a month): when a weekly export could make more than a fifth of that allowance leave, the export is set once a month instead (the first, 3:00 UTC), and the answer says so (`volume`). `--schedule` chooses otherwise, on the person's word.

Everything goes through the database's facade (`scripts/db/db.mjs`): `export-status` reads, `export-setup` puts in place, `export-run` runs one export now, `restore-export` puts one back. Each answers one JSON object; this sheet is where its `procedure` points.

## Setting it up {#setup}

`export-setup <project>` does it in an order that never leaves an automation without its keys:

1. The exports' bucket (`<project>-exports`, in the residency of the project's own bucket, the EU by default) and a key that reaches it and nothing else. Whoever made the key, it is checked before anything is filed: it writes, reads back, lists and removes a probe object in the exports' bucket, and the site's buckets must refuse it.
2. A read-only key to the database, made for the export alone, never the site's.
3. The six secrets of the repository, set by the forge's API and read back by their names. Their values never go through the conversation nor a command line.
4. The files, written into the project's folder: the export's script and what it carries, the forge's context beside them, then the automation. An automation the person edited is kept, and said; `--replace-customised` replaces it on their word only.

The harness does not publish. The person commits and pushes the files, and publishes them on the repository's default branch as usual (a pull request where the branch is protected). Then `export-setup` again: it sees the automation published as written, arms its schedule where the forge keeps one apart from the file, and runs one export by hand, followed to its end. Its answer (`firstRun`) is the proof that the export works.

`--dry-run` says what would be done, and meets the refusals the real run would meet. `--schedule "<five fields>"` chooses another schedule than Monday, 3:00 UTC. `--rotate-key` makes new keys next to the old ones, files them, then takes the old ones away. Where the database's provider caps the life of its keys, the answer says the day the export's key ends (`keyExpiresAt`): renew it before, or the exports fail from that day on.

## The exports' key {#key}

Where the storage provider lets the harness make keys, the key is made and checked in the same gesture. Where only a person can make it (in the provider's dashboard), `export-setup` makes the bucket first, then answers code 7 with the storage's own procedure, the bucket's name, and the vault item the key goes to (`window`): the person makes it, limited to that bucket alone, and files it through the masked window. Then `export-setup` again. A key that reaches the site's bucket is never filed: make it again, limited to the exports' bucket.

## Where the exports go {#destination}

By default, the project's own storage: a bucket of it kept for the exports alone, which the site's keys never reach. A backup is worth more when it does not live where what it backs up lives, and the person may choose ANOTHER storage for it, among the storage modules this harness ships: `export-setup <project> --storage <module>` (with `--storage-preset <preset>` for a module that serves several providers, and `--storage-residency <one of that storage's residencies>`, the EU otherwise; `node scripts/storage/storage.mjs providers` lists the modules and their presets). The choice is recorded in the project's stack manifest (`.hypervibe/stack.json`, the entry `backups`), which is versioned with the code: commit it with the export's files. `export-status`, `export-run` and `restore-export` read it from there, and `destination` says in every answer where the exports go and who said so.

The harness reaches that storage with the key it already holds for that provider (the vault's): none filed, the setup stops and says which. Changing the destination later is the same command with another `--storage`: a new bucket and a new key are made there, the repository's secrets are replaced, and the exports already made stay where they are, in the earlier storage, until the person deletes them. A key of the exports made by hand for the earlier storage does not open the new one: make one there, and file it again. `--storage` with the project's own storage takes the entry away.

## The forge {#forge}

The forge must be usable from this machine (signed in, with the right to set the repository's secrets). A forge that could not be reached is said as such, never taken for "not signed in": retry in a moment. A forge whose module carries no export says so, with its own procedure.

## The storage {#storage}

The storage provider must carry a bucket for the exports (exportPlace). One that does not says so, with its own procedure: the project then keeps its data with `/save-project`, by hand.

## The repository {#repository}

The export lives in the project's own repository: the one its manifest records, else the one its folder pushes to. A project with no repository at its forge has no export; `/bootstrap` creates one.

## An automation written by hand {#edited}

The file of the export's automation is the harness's: one written by hand, or by something else, is never replaced in silence. `export-setup` says so and stops; move the person's file aside first, or keep it and run the export by hand from the forge's page.

## The runs {#runs}

Each export is a run of the repository's automation: the forge keeps what it printed, on the export's page (`page`). `export-status` reads the last runs, says when the export is silent (its last scheduled run is older than its schedule's period, a week or a month) or failing, and counts the exports the bucket keeps. `export-run` runs one now.

## Putting an export back {#restore}

`restore-export <project>` lists what can be put back, newest first: the weekly exports the bucket keeps, each with its tables and its rows, and the copies kept before a restoration. It reads the bucket with the storage's management key (the export's own never leaves the repository), and changes nothing. A storage whose module cannot read its objects says so: the exports are then read in its own console.

`restore-export <project> --from <day>` puts that export back:

- **Into a new database**, by default. The database's provider makes it under a name of its own (the project's, then `-r` and the minute), where the project's database lives (`--residency` when that one is gone). Its schema comes from the project's own tool, `pnpm db:push`, pointed at the new database through `DATABASE_URL` in its environment: a project without it, or whose `drizzle.config` reads its connection elsewhere, is refused before anything is made, since the tool would push where its configuration says. Then the export is loaded, in one transaction. Any failure takes the new database back. Its connection is kept where a restored copy's is: `DATABASE_URL_RESTORED` in the project's `.env` (in an organisation, the administrators' space of the vault), read with `run-sql.mjs --restored`. Compare with the person, copy back only what they decide, then destroy the new database by its name. Where the provider's free plan allows few databases (some allow two active projects), it may refuse to make one: pause another project, or put the export back into the project's database.
- **Into the project's database**, with `--into-project --confirm <project>`, on the person's word only, knowing what is lost: everything written since that export, in the tables it holds. The project's connection is read where the SQL command reads it (`DATABASE_URL` in the environment, else the project's `.env`), and must designate the project's database. First, a copy of the database as it is goes into the exports' bucket (`before-restore/<moment>`, in the export's format, read back; the weekly export never touches it), and nothing is overwritten unless that copy is whole. A copy kept is never written over: a minute that has one already gives the next a number after it (`-2`), so that two restorations in the same minute each keep their own, even when the second puts back the copy the first made. Then the export goes in, in one transaction: the tables it holds are emptied and loaded, the others stay as they are, and the site waits while it happens. The answer says where the copy is, and the command that puts it back (`--from before-restore/<moment>`).

`--dry-run` says what would be done and writes nothing: for the project's database, each table's rows today and in the export. The load says what it cannot keep: the export's columns a table no longer has (their values are lost), and a column the table must fill that the export does not hold stops it before anything is written. A row of a table outside the export that would point at a row the export does not have makes the whole load fail, and nothing is written. An export holds the data of the tables its key could read, the project's own: never its provider's (sign-in accounts, for instance).

## In an organisation {#organisation}

The administrator sets up the export of a project, and puts one back, from their harness: the keys are the organisation's. A collaborator's harness manages no database, and refuses; the forge tells whoever it tells of a failed run.

## Stopping it {#stop}

The person's gesture, never the harness's: remove the automation's file from the repository (or disable the automation at the forge), then delete the export's secrets of the repository, then take the two keys away where they were made (the storage's key, and the database's read-only role, at their providers). The bucket and the exports in it stay: they outlive their keys, until the person deletes them, or `/delete-project` destroys them with the database.
