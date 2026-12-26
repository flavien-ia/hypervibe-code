# /add-backup-db

Enables **automatic backups** of your project's database. A new backup every 2 weeks, kept intelligently over time, on the shared clock that runs all your scheduled jobs.

## When to use it

{{callout:info|You probably do not need to run this command}}
`/add-backup-db` is run **automatically** at the end of `/add-db`, in the normal flow. You have nothing to do. You should only need to run it directly if the backup was skipped for a technical reason (your clock, or your database provider's key, was not set up at the time of `/add-db`).
{{/callout}}

- You added a database via `/add-db` and you want to make sure it is backed up (it is actually **enabled automatically** by `/add-db`)
- You want to set the backup up again on a project where it is broken (a missing key, a clock not set up at the time of `/add-db`, etc.)
- You want to change how often the backups run

## How it works

1. **Checks**: Hypervibe Code verifies that a database is wired into your project, that your shared clock is in place (`/start-hypervibe-code` sets it up), and that your database provider's key is in your vault.

2. **Your shared clock**: a single clock serves all your projects (scheduled tasks, database backups, quota watch), on the provider you chose for it. Hypervibe never edits its files by hand: everything goes through the clock, which is read back at its provider before a task is said registered.

3. **Registering the project**: the backup of your project's database becomes one more task on the clock. By default, on the 1st and the 15th of the month at 3am UTC, it makes a dated copy of your database and cleans up the old ones.

4. **What a copy is** depends on your database's provider: a copy the provider keeps of the database, or, for a provider that keeps none you can reach, an export written into a storage space of the project, with a key made for the backup alone.

5. **Retention policy**: for each project, the backup keeps an intelligent mix of copies:
  - **Rolling** (the last 2): created on each run, the 2 most recent are always kept
  - **Aging** (up to 3 history points): a new checkpoint roughly every 3 months, kept for 9 months max
  - **Total**: 5 copies max per project

## What it creates for you

- The **backup task** of your project on your shared clock
- From now on, your database is backed up every 2 weeks, with no intervention
- One clock for all your projects, however many there are

## Prerequisites

- A database in place (via `/add-db`)
- Your shared clock in place and your database provider's key saved (both via `/start-hypervibe-code`)

## Tips

{{callout:tip|One clock for all your projects}}
The backups have no machinery of their own: they are one task among others on your **shared clock**, which also runs your scheduled tasks and your quota watch. Before registering anything, Hypervibe reads what the clock allows and what your account has left: it never guesses.
{{/callout}}

{{callout:warning|To get data back from a backup}}
Never copy a backup over your production database by hand. Where your database's provider keeps the copies itself, each one has its own connection: open it to read what you need, production is not touched. Where the backup is an export, Hypervibe puts the copy you choose back into a **new** database, by one pass of your clock, and tells you how to read it: your production database is never written to. Bringing data back into production is a deliberate step, done with Claude.
{{/callout}}

{{callout:info|A copy outside your database's provider}}
These backups live at your database's provider, in the same account as the database. If that account is closed or that provider is down, they go with it. Hypervibe Code therefore offers to keep a copy somewhere else: a complete backup of the project every week, taken by your Claude on this computer and copied to your storage, with nothing to create. Your code repository can also copy the data every week, with your computer off: you then create a key for it. Either way, only the tables that changed are read again.
{{/callout}}
