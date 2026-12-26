# /add-automation

Makes something run on its own: a **task of your app** at a set time, or a **recurring mission for you**, done by your own Claude. You describe what you want, Hypervibe Code picks the right shape and tells you why.

## When to use it

- Your app has to do something **regularly**: clean the database every night, send a letter every Monday, synchronize data every hour
- Something must happen **when an event arrives**: a form is sent, a document is uploaded, a payment comes in
- You want a **mission for yourself**: a morning brief, a Friday analysis, a watch that alerts you

Already know what you want? `/add-cron` (a scheduled task of the app), `/add-routine` (a mission for you) and `/add-ai` (AI inside the app) can also be run directly.

## How it works

1. **One open question**: what should happen on its own, and when.

2. **For your app, or for you?** It is the only distinction that matters. Hypervibe reads it in your sentence and only asks when it is truly unclear.

3. **The right shape**, explained before anything starts:
  - **Your app, at a set time** → a scheduled task (`/add-cron`). It may call the AI.
  - **Your app, when an event arrives, with AI** → a few steps chained inside your app (`/add-ai`): read, sort, tell the right person. A failed call is tried again, and every run leaves a trace.
  - **Your app, when an event arrives, without AI** → it is ordinary code: Hypervibe writes it directly, with nothing to install.
  - **You** → a routine: your own Claude does the mission, in the cloud (even with your computer off) or on this computer while the app is open, depending on your setup.

4. **Your agreement, then the setup** by the command concerned, without asking you the same questions again.

## What it creates for you

- **A scheduled task**: a protected address of your site, called at the right time by your shared clock
- **A chain**: its steps inside your app, and the trace of every run in your database
- **A routine**: a mission on your own account. No code, no infrastructure

## Prerequisites

- For your app: a Next.js project (typically started by `/bootstrap`)
- For a personal mission: your Claude subscription, nothing else

## Tips

{{callout:info|Your app or you?}}
What your **app** needs runs with your site, and goes on even if you change tools or subscriptions. What is for **you** can be a routine: each run uses a little of your Claude subscription, and the routine stops with it. That is why a job of your app never goes on a routine.
{{/callout}}

{{callout:tip|"I want an agent"}}
Behind that word there is almost always one of these shapes: known steps that run when something happens, or a mission that comes back every week. Describe the result you expect, not the technique.
{{/callout}}

{{callout:warning|What this command does not build}}
A program that never stops (a permanent connection, a chat bot that listens), an autonomous agent with a server of its own, or processing too long for your site, such as converting videos. When the work can be split, Hypervibe offers it: your app records what is to be done, and a scheduled task handles a few at each pass.
{{/callout}}
