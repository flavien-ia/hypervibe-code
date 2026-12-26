# /add-db

Adds a **database** to your project so you can store information that lasts over time. Hypervibe Code creates a PostgreSQL database hosted in Europe, connects it to your code, and makes sure it is backed up.

## When to use it

- When your app needs to store information: users, orders, articles, customer records, bookings, editorial content, etc.
- Often called automatically by `/bootstrap` when the project is created. You can also run it later to add a database to an existing project.

## How it works

1. **Check**: Hypervibe looks at whether a database is already connected to this project.
  - If so, a small menu offers you: send the latest structure of your tables, move to a new database, empty the tables, or reconnect the code. No risk of duplicates.
  - Otherwise, it moves on.
2. **Your access key**: the database is created with the key of your database provider (Neon, by default), kept in your vault. Hypervibe checks that the key really allows creating a database, and guides you to complete it if a right is missing.
3. **The cost said first**: with the default provider, a free plan is enough for most projects. With a provider that has no free plan (the European stack's, for instance), Hypervibe tells you what the database costs, with the day the price was read, and waits for your yes before creating anything.
4. **Creation**: the database is created under your account, in Europe.
5. **Connection to your code**: Hypervibe installs what your project needs to talk to the database, and configures Drizzle, the tool that sits between your code and the database.
6. **Your tables**: the structure of your tables is sent to the database. From then on, your code can read from and write to it.
7. **The connection saved for you**: the database's address and password are written in your project's local file and at your host (Vercel, by default). You have nothing to copy and paste, and they never appear in the conversation.
8. **Backups**: Hypervibe sets up the backups your provider allows, and tells you which ones you have (see below).

## What it creates for you

- A **database** in your name, ready to receive data
- The **file that describes your tables** (`src/server/db/schema.ts`), where you (or Hypervibe) will define them
- The connection configured in `src/server/db/index.ts`
- The handy commands: `pnpm db:push` (to send a change of your tables) and `pnpm db:studio` (to browse your data in a visual interface)
- **Backups**, as your provider allows them

## Prerequisites

- The project must be a Next.js project (typically created by `/bootstrap`)
- The key of your database provider in your vault. `/start-hypervibe-code` files it; if it is missing, Hypervibe guides you to make it

## Tips

{{callout:tip|Free or paid by use}}
With the default provider (Neon), the free plan is enough for the vast majority of projects: its ceilings are given to you at the end of the command, with the day they were read. With the European stack's database, there is no free plan: you pay only while the database is awake, and it goes to sleep after five minutes without activity. A small site costs a few euros a month; a database that something queries all day and all night can cost about a hundred. Hypervibe tells you before creating it, and warns you before adding a task that would keep it awake.
{{/callout}}

{{callout:info|Backups with nothing to set up}}
With the default provider, Hypervibe adds your database's backup to the clock shared by all your projects, which makes a copy every 2 weeks (the 2 latest and 3 older ones are kept, over 9 months). With a provider that keeps its own daily backups, Hypervibe tells you for how many days, and adds its own copies beyond that when the stack allows it.
{{/callout}}

{{callout:warning|Data in Europe}}
The database is deliberately created in Europe, to keep your data under European rules. You have nothing to do for that.
{{/callout}}
