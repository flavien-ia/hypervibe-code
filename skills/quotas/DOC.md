# /quotas

Shows where your usage stands on each service against the free-plan caps. Handy for anticipating an overage without opening each service's dashboard (the database, the storage, the hosting, the clock, the email sender: Neon, Cloudflare, Vercel, Resend or Brevo by default).

## When to use it

- You want to **anticipate a quota overage** and switch to a paid plan in time
- You want to **understand** where your free plans stand (without having to open 6 separate dashboards)
- You want to check, after a spike in load (e.g. a product launch), that no service is hitting its limit

## How it works

1. **Running the script**: Hypervibe Code queries each service of your stack in parallel, through its facade. It takes a few seconds.

2. **Fetching the data**: for each service, Hypervibe reads:
  - **The database** (Neon, for example): its projects, the storage and compute of each, against its plan's ceilings, read and dated (the storage read where the provider measures it, on each project's branches for Neon)
  - **The file storage** (Cloudflare R2, for example): the volume stored and the operations, and the size of each bucket
  - **The clock of the scheduled jobs**: its calls and its slots
  - **The email sender** (Resend or Brevo, for example): emails sent today and this month, against its plan's ceilings, read and dated
  - **The site's host** (Vercel, for example): the month's deployments and the sites; traffic and compute are on its usage page, given as a link

3. **Table display**: each metric has:
  - **Usage** vs **cap** (e.g. *"0.247 GB / 1 GB (24.7%)"*)
  - **Emoji verdict**: ✅ (under 70%), ⚠️ (70-90%), 🔴 (90%+), and ❓ for a figure that could not be read: never a green 0 %
  - **Projection** when applicable (e.g. *"At the current pace, you will reach the cap in 18 days"*)

4. **Detailed breakdown**: for Neon (which has **per-project** quotas), Hypervibe also shows the detail per project, to identify exactly which one is consuming the most. For the file storage, when it gets close to its cap, it names your three largest buckets, with their size and their number of files (read only: nothing is deleted).

5. **Advice**: for each ⚠️ or 🔴 verdict, Hypervibe proposes concrete actions (lighten the project, move to a higher plan, etc.).

6. **The month's cost, if you ask**: ask how much it costs you and Hypervibe adds an estimate limited to what it can read or compute for sure: the host's own billing on a paid plan (with the month at this pace), the file storage beyond its free tier, the database's free plan at 0 $. It names what it does not count (the clock's subscription, the email senders' plans). An estimate, never the bill.

7. **Daily watch (checked in passing)**: while it is at it, Hypervibe makes sure your daily quota watch is in place: a small job on your **shared clock** (the one that also runs your scheduled tasks and database backups) checks your file storage and your database once a day and emails you when you near what your free plans allow. No standalone machinery.

8. **The clock's own watch**: Hypervibe also checks that something watches your clock: an automation in a private repository of its own on your account at the forge (GitHub, by default), which reads the clock with a key that can only read it, so that the forge warns you if the clock falls silent. If the watch is alerting, or if there is none, the report says so, and Hypervibe offers to set it up (never without your word).

## What it creates for you

- A **table report** with your current usage on the 6 main services
- A **per-project** view when relevant (Neon in particular)
- **Recommendations** to anticipate an overage
- No change to your accounts or plans: the report is read-only. The only thing `/quotas` may set up (the first time) is the **daily watch job** on your shared clock, so you get warned by email between two reports

## Prerequisites

- The relevant services must be connected to your machine (via `/start-hypervibe-code` or via the user-scope API keys)
- You can run `/quotas` from any folder, it is an **account-wide** view, not project-specific

## Tips

{{callout:tip|Run it every month}}
A regular glance (at the start of each month) saves you the unpleasant surprise of an overage. It is especially useful for the database (its ceilings are often per project) and for sending email (the monthly quota goes fast with several apps). And between two reports, the daily watch on your shared clock keeps an eye on your storage for you.
{{/callout}}

{{callout:info|Free plans = genuinely comfortable}}
For the vast majority of personal or small-business projects, you will stay well below the free caps. Hypervibe says so in the report when a service is *very* far from the limit (e.g. *"you are using 2% of Cloudflare R2, you are fine for years"*).
{{/callout}}

{{callout:warning|Neon = per-project caps}}
Neon specificity: the 1 GB of storage and 100h of compute are **per project**, not per account, and the storage also has a cap on the whole account: 20 GB across all projects. **Each project** must not exceed 1 GB. Hypervibe shows the per-project breakdown to identify the one that is filling up.
{{/callout}}
