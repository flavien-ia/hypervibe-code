# The forge's scheduler as the clock

Read by the clock skills when `clock.mjs status` names the provider `forge`, or when an answer of the clock facade points at an anchor of this file (`procedure`). The skill that sent you here defines `$CLOCK` (the clock facade); use it as it is. Speak to the person in their language, in plain words. `node "$CLOCK" status` gives the scheduler's name (`displayName`): say that name, never one learnt elsewhere.

## What is particular to this clock

- **The clock is the project's repository.** There is no account to set up and no key to hold: the person is already signed in to the forge. Each scheduled task is one automation of the repository (one file per task), which calls the site's `/api/cron/<task>` route with the repository's secret.
- **When it is the clock.** In an organisation, a collaborator's projects run their tasks here. On your own, a project runs them here when no shared clock is set up on your machine: the project's clock is then this one, written in its stack manifest (`node "$CLOCK" use forge`, to commit with the project), until you move it (`#move`).
- **A task runs from the default branch only.** Registering writes the automation in the project's folder. The answer then says `registered: false` with `pending: "publication"`: the task is written, it does not run yet. Once the file is on the repository's default branch (the change is published), `node "$CLOCK" jobs` shows the task `confirmed: true`. Never say a task is in place before that.
- **Where the forge keeps the schedule apart from the file** (an object of its own, beside the file), registering also makes it at the forge, in the name of the account the harness acts with (`armed: true`, and `nextRunAt`, when the forge says the task runs next): until the file is published, its runs find nothing to start. Registering also writes the one file such a forge reads to find its automations, when it is missing (`rootFile`: publish it with the task). A published task whose schedule is gone shows `enabled: false`, with why: registering it again makes its schedule. Removing a task removes its schedule first, which stops it at once.
- **The forge's own shortest step, and possibly late.** Each forge says how often it can run a task at the most: five minutes on the default forge, and `node "$CLOCK" limits` gives the project's (`minIntervalSeconds`). Under load, the forge can start a run late (up to an hour) and can drop one it kept waiting too long; on the default forge mostly at the start of an hour, so schedule off the hour there (a quarter past rather than on the hour). A forge that keeps the schedule apart may also run a task once an hour at the most, on the hour, on its free plan: `limits` says it. Write a task so that the next run catches up on a missed one. A task that needs the minute belongs on a clock that keeps it (`#interval`).
- **A timezone can be named, where the forge holds one.** A job's `timezone` (an IANA name, such as `Europe/Paris`) is written with its schedule: nine in the morning stays nine in the morning when the clocks change. Without one, the schedule is in UTC. A forge that holds no timezone refuses one, and says it runs in UTC: write the schedule in UTC then.
- **The forge tells of a failure itself.** A run that fails is notified by email to the person the forge names (`notifies`): on the default forge, whoever last changed the task's schedule; where the schedule lives apart, its owner (`#alerts`).
- **Each run may count.** On the default forge, a private repository's runs count at least one minute each of the account's monthly automation minutes, shared with the deployments; on a forge that counts every project's runs, the seconds of each job, a public project's too. The registration's answer says it (`minutesPerMonth`, the runs a month): say it when the task runs more than a few times a day. On the default forge a public repository's runs are free, and the forge puts scheduled tasks to sleep after 60 days without any activity in the repository (`sleepsWhenIdle`): `jobs` then shows the task asleep, and `node "$CLOCK" resume --project <project> --task <task>` wakes it. When the forge does not say whether the repository is private (`visibility: "unknown"`), both may apply: say both, never one guessed.
- **An automation changed by hand is the person's.** The harness reads it (`jobs` shows it), and never replaces it: `register` answers `reason: "edited"`. A task an earlier version of the harness wrote without its mark is shown and runs as it is: to bring it to the harness's form, remove it (`unregister`), then register it again.

## The forge is not ready {#forge}

The forge's command line is not installed, or not signed in (`reason: "no-key"`). `/start-hypervibe-code` installs it and signs the person in; `node "$CLOCK" requirements` names it (`cli`). Never ask the person for a token in the conversation: the sign-in happens in their browser.

- **The sign-in may not write automations** (`reason: "no-write-right"`). The default forge keeps the right to push an automation's file apart from the right to push code: without it, a task's file would stay written in the folder and never run, so nothing was registered. `/start-hypervibe-code` renews the sign-in with that right. When the forge does not say what the sign-in may do, the task is written and the answer says it (`mayWriteAutomations: null`): if the publication is then refused, it is that right, or, on a forge that keeps no such right apart, the protection of the default branch.
- **The forge does not make the schedule for this account** (`reason: "no-schedule-right"`, exit code 7). Where the schedule lives apart, only whoever may push or merge into the default branch makes one: in an organisation's project, its administrator. The task's file is written in the folder; the section the answer names (`procedure`) says who makes the schedule.
- **The forge could not be reached** (`reason: "unreachable"`, `state: "unknown"`). Nothing is known of the sign-in, and there is nothing to renew: retry in a moment.

## A folder that belongs to no repository {#repository}

A scheduled task lives in the project's repository, and the forge runs it from there. The folder the command was run from belongs to no repository, or to one that has no address at the forge (`state: "absent"`). Run the command from the project's folder; a project that is not at the forge yet is put there first (`/bootstrap`, or in an organisation its administrator, who creates its repository).

## Who is told when a task fails {#alerts}

This clock has no alert address to set: the forge sends the email itself, to the person it names (`notifies`): on the default forge, whoever last changed the task's schedule in the repository; where the schedule lives apart, its owner, the account that registered it last. `node "$CLOCK" setup --recipient ...` is refused for that reason. Say it to the person when a task is registered (the answer's `notifies`), so that they know the email is theirs. When someone else should be told, that person registers the task's schedule again from their own machine; a task whose failures must reach a shared address belongs on a clock that has an alert channel.

## Only routes {#jobs}

This clock calls a site's scheduled routes, and nothing else. A database's backup, the account's watch and the reminders of a credential's end are run by a clock that runs code. In an organisation, it is the administrator's precise clock (backups are registered with `/add-backup-db` on their side). On your own, it is your shared clock (`/start-hypervibe-code` sets it up): a project whose tasks run here keeps its other jobs off this clock, so once the shared clock is there, move the project to it (`#move`), then register the backup or the reminder again. Nothing was registered.

## A step shorter than the forge's {#interval}

The forge runs nothing more often than its shortest step (five minutes on the default forge; the refusal's `minIntervalSeconds` gives the project's), and may be late. A task that needs a shorter step, or the exact minute, belongs on a clock that keeps it: in an organisation, the administrator's precise clock (the person sends them the request the skill prepares, and they register it with `/register-cron`); on your own, your shared clock (`#move`). Nothing was registered.

## The repository's secret {#secret}

A task's automation reads `CRON_SECRET` in the repository's secrets, and the site checks the same value: both must be the project's. `missingSecrets: ["CRON_SECRET"]` in an answer means the repository does not hold it: every run would fail until it does.

- **On your own**, the scheduled-task skill puts it in the repository when it registers a task, from the project's `.env` (`put-secret`, the value on the standard input, never an argument), and `/rotate-secret` puts it there again after a renewal.
- **In an organisation**, the secret is the administrator's to set: they generate it at the project's creation and put it in the vault, in the repository and at the host. `put-secret` is refused from a collaborator's machine on purpose (a value kept on one machine never replaces the project's). Give the person the request to send their administrator: *add a CRON_SECRET to the project <name>* (their `/register-cron` handles it).
- Nothing is to be removed with a task: the secret belongs to the repository, not to the clock (`refresh-secrets` and `remove-secret` have nothing to do here). When the project is deleted, it leaves with the repository (`#delete`). No task of this clock reads a key made for one project either: `renew-keys` has nothing to renew (code 6). A database's backup and its key are the business of a clock that runs code.

## Running a task now {#trigger}

`node "$CLOCK" trigger --project <project> --task <task>` starts the task's automation at the forge and waits for its end: `ok: true` means the site answered well; `ok: false` comes with the run's own words in `reason`.

- `reason: "not-published"` (exit code 4): the automation is not on the repository's default branch yet. It can be started once it is published.
- *The site answered HTTP 401*: the repository's `CRON_SECRET` and the site's differ, or the site does not hold it yet (`#secret`).
- *The site answered HTTP 404*: the route is not in production yet: publish the project first.
- *This repository has no CRON_SECRET*: `#secret`.
- "Not supported" with this anchor: the automation was written by hand without a way to start it by hand. Call the route directly instead, or let it run at its next due time.

## Reading what a run printed {#logs}

The runs of a task and what they printed are read at the forge: `node "$CLOCK" logs --project <project> --task <task>` gives the page (`page`) to open. What the forge saw run, and whether it went well, is `node "$CLOCK" last-runs`.

## A watch for this clock {#watch}

A watch reads a clock from ANOTHER provider than the one that makes it tick, so that a clock that stops is seen from elsewhere. This clock is the forge itself: a watch placed on the forge would not see it from elsewhere, and the harness sets none (the watch verbs of the facade answer "not supported" with this anchor). What stands in its place, said as it is:

- **A run that fails is told** by the forge itself, by email (`#alerts`).
- **A run that never starts is told by nobody.** Under load the forge can start a run late, or drop it. `node "$CLOCK" last-runs` reads it on demand: `late` names every task awake whose last run, or first, is overdue (a task that has never run is counted from the day its automation was published), and `state: "silent"` says the most frequent one is among them. Say it to the person whenever the clock is read.
- **A task that must not be missed goes on a clock that is watched.** In an organisation, the administrator's precise clock has a watch of its own: the person sends them the request the scheduled-task skill prepares. On your own, it is your shared clock (`#move`).

## Moving a project to another clock {#move}

On your own, once a shared clock is set up on your machine, a project whose tasks run here can move to it, task by task:

1. Each task is removed here: `node "$CLOCK" unregister --project <project> --task <task>`. The removal is written in the project's folder and is effective once published, like a registration: commit it and push it to the default branch first, or both clocks would call the route. Where the schedule lives apart (`disarmed: true`), the task stops at once; publish the removal of its file all the same.
2. The project's own choice is removed from its stack manifest: `node "$CLOCK" use --unset` (from the project's folder). The project then follows your shared clock, like any project that never chose one.
3. Each task is registered on the shared clock by the scheduled-task skill (the same name, the same schedule).

The repository keeps its `CRON_SECRET`: a task an earlier version wrote by hand may still read it, and removing it is your decision.

## Deleting a project whose tasks run here {#delete}

A project being deleted publishes nothing any more: a task removed from its folder would go on running from the default branch, and call a site that is gone at every run, with a failure email each time. So `/delete-project` pauses each published task at the forge, read back (`paused` in its report); a task written in the folder and never published only leaves the folder. The automations stay in the repository, paused, with its `CRON_SECRET`, and leave with it: on your own, you delete the repository by hand (the last steps of `/delete-project` say how); in an organisation, the administrator archives it, which pauses what runs on a schedule and removes its secrets first.
