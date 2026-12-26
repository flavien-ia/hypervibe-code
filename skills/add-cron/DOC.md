# /add-cron

Adds a task that runs automatically at a fixed time in your project. Ideal for sending a newsletter every night, a weekly cleanup, or a monthly report.

## When to use it

- Send a **daily newsletter** at a fixed time
- **Clean up** the database at night (delete temporary files, expired sessions, etc.)
- **Sync** your data with an external API every hour
- Generate an automatic **weekly report**

## How it works

1. **Task description**: you describe in one sentence what the task should do (e.g.: *"send a weekly SEO report by email"*, *"reset user quotas at midnight"*).

2. **When to run it**: you specify the schedule in natural language (*"every day at 9am"*, *"every Monday morning"*, *"every hour"*). Hypervibe Code translates it for the clock, timezone included.

3. **Short name**: you give a short name for the task, in lowercase with dashes (`rapport-hebdo`, `sync-clients`, `nettoyage`).

4. **Automatic clock choice**: Hypervibe decides for itself which clock to use (you have no choice to make):
  - **Your shared clock** (the default, for virtually everything): a single mechanism that serves **all** your projects. Precise to the minute. On the default stack it costs nothing more, however many tasks you add; on a stack paid by use, count a few cents a month, and Hypervibe warns you before accepting a task that would keep your database awake. It is the same clock that already handles your database backups and your quota watch.
  - **The schedule of your project's own repository** (fallback): used only when no shared clock is set up on your computer. The forge that keeps your code (GitHub, by default) runs the task itself, from the project's repository. Free on a public repository; on a private one, each run counts at least one minute of the monthly automation allowance. A run can start **late at busy times** (up to an hour).

5. **Automatic configuration**: Hypervibe sets everything up, the protected address `/api/cron/<name>` on the Next.js side, the `CRON_SECRET` key (generated if missing), the registration of the schedule on the chosen clock (and, on the repository's schedule, the key put in the repository's secrets, then the task published). Before telling you the task is in place, Hypervibe runs it once and follows that run to its end.

6. **Recap**: Hypervibe explains in one sentence **which clock was chosen and why** (for example: *"I put it on your shared clock: precise to the minute, it serves all your projects"*).

7. **Up to you to code the logic**: the task is in place but does nothing yet. Hypervibe has prepared the file where you (or Claude) will write what it should run.

## What it creates for you

- A **protected route** `/api/cron/<name>` on the Next.js side (with `CRON_SECRET` verification)
- The task **registered on the right clock** (your shared clock by default; the schedule of the project's repository when no shared clock is set up)
- On the shared clock: the schedule kept by the clock itself, read back at its provider before the task is said registered
- The `CRON_SECRET` key in `.env` and on your hosting
- An update to `CLAUDE.md` with the task recap

## Prerequisites

- The project must be a Next.js app put online by Hypervibe (typically via `/bootstrap`)
- For the shared clock: your clock set up (`/start-hypervibe-code` handles it). Without one, Hypervibe automatically uses the schedule of the project's repository (the project must then be at its forge: `/bootstrap` handles it).

## Tips

{{callout:tip|You can drive it in natural language}}
Once the task is in place, simply tell Hypervibe:
- *"run the task right now to test it"*, manual trigger
- *"show me the latest triggers"*, history
- *"change the schedule to 10am"*, cron modification
- *"delete this task"*, full deletion
- *"move this task to my shared clock"*, once your clock is set up, for a task the project's repository runs

You have **nothing** to type in a terminal.
{{/callout}}

{{callout:info|One clock for everything}}
Behind the scenes, all your projects share **a single clock**, on the provider you chose for it. It handles your scheduled tasks, your database backups and your quota watch, whether you have 1 task or 50 spread across 10 projects. It keeps the list of its tasks itself, and Hypervibe reads it back at its provider before saying a task is registered.
{{/callout}}

{{callout:warning|Bad candidate for /add-cron}}
A scheduled task runs inside your site: it must finish within the time your host allows. Longer work gets cut: your app records what is to be done, and the task handles a few at each pass. A program that never stops (a permanent connection, 24/7) is not a scheduled task, and Hypervibe does not build one. If an event should start the work, rather than a time, run `/add-automation`.
{{/callout}}
