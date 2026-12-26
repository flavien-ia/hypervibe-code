# The watch of a clock

Read by the clock skills when an answer of the clock facade points at an anchor of this file (`procedure`), and before they put in place or read a watch. The skill that sent you here defines `$CLOCK` (the clock facade); use it as it is. Speak to the person in their language, in plain words, and never name a provider or a forge you were not given: the facade's answers carry the names to say.

## What a watch is

A clock can stop without telling anyone: its provider stops waking it, and from the inside nothing looks wrong (it happened for real, six hours, found by chance). A watch reads the clock **from elsewhere**: an automation on the forge, on a schedule, asks the clock's provider when the clock last ran, with a key that **can only read**. When the clock is silent, cannot be read, or carries a task that is late, the automation fails, and the forge tells of a failed automation by itself. That notice is the alert.

- **One watch per clock, one repository per watch.** The watch lives in a private repository of its own, in the account of the forge (the person's, or the organisation's), never in a project's repository: the clock is the account's, and whoever may write in a project's repository could read its secrets through an automation.
- **What it runs is the clock module's own** (`node "$CLOCK" watch-status` lists what makes it fail, in `alertsOn`): it says what `node "$CLOCK" last-runs` says, read from another place.
- **Every three hours by default.** Each run may count against the account's monthly automation minutes: on the default forge, a private repository's runs, one minute each at least (about 240 a month at that pace); on a forge that counts every project's runs, the seconds of each. `--schedule "<five fields>"` changes it; the forge runs nothing more often than its own shortest step, and may start a run late.
- **A clock that has no alert channel of its own** (its `status` says `alert: "missing"`) is also told of each task that failed since the previous watch: for that clock the watch IS the alert channel, a few hours late at most.

A watch is part of the clock (decision of 05/12/2026): the clock's step of the first setup puts it in place without a question of its own, with the accounts the stack already has. It creates a repository and a key, so the guardrail asks at that moment, as it does for the clock: that question is the person's word, and a no is respected.

## Reading where the watch stands {#setup}

```bash
node "$CLOCK" watch-status
```

- `watch: "absent"`: nothing watches this clock. Put the watch in place (below).
- `watch: "set"`: say what `problems` lists, each in plain words; an empty list is "the clock is watched". `state` is the watch's own pulse: `running`, `idle` (set too recently to have run), `silent` (its last scheduled run is overdue), `asleep` (the forge does not run it). `lastRun.ok === false` means **the watch is alerting right now**: `node "$CLOCK" watch-run` says why, in the watch's own words.
- `watch: "other-clock"`: `#other-clock`.
- `watch: "unsupported"`: this clock, or the forge it would live at, carries no watch; `procedure` is the section of that one's own sheet, which says what stands in its place.
- `watch: "unknown"`: the forge could not be read (`reason`, `detail`). Never say "no watch": retry, or `#forge`.

Putting it in place (the guardrail's question is the person's word):

```bash
node "$CLOCK" watch-setup --dry-run     # what it would do, and the refusals it would meet
node "$CLOCK" watch-setup               # the guard asks: say first what is about to be created
```

In order: the private repository (found, or created), the key (below), the scripts, then the automation, each read back at the forge; then one watch, followed to its end. Read the answer:

- `confirmed: true`: in place. `firstRun.ok: true` means the watch read the clock and found it running (or with nothing due). `firstRun.ok: false` means the watch works **and the clock has a problem**: `firstRun.reason` says which, in the watch's words. Say it as it is.
- `firstRun.ok: null`: the watch is in place, and its first run could not be started or followed (`firstRun.reason`): `node "$CLOCK" watch-run` runs it again, a moment later.
- `confirmed: false` with `reason`: the forge does not show the watch as it was written yet. Run the same command again: it resumes, and changes nothing that is already right.
- `key: "needed"` (exit code 7): the key must come from the person first. `why` says it; `procedure` is the section of the clock's own sheet to follow; `window`, when present, is what the vault's window is opened with (never ask for the key in the conversation). `changed` lists what was already done, which stays. Then run `watch-setup` again.
- `customised`: the automation was edited by hand and was kept as it is. `--replace-customised` replaces it, on the person's word only.

After the first setup, **always** say what `#notifications` says, in one line: a watch nobody hears is no watch. Checking the forge's own setting is the one thing left to the person.

## The key {#key}

The watch's key can only read the clock. Where it comes from depends on the clock, and the facade says it:

- `key: "made"` or `"rotated"`: the clock's module made it, limited to reading the clock; it went straight into the repository's secrets and was shown to nobody. `keyExpiresAt`, when present, is the day it ends: the watch fails from that day, and `watch-status` says so a month ahead. `node "$CLOCK" watch-setup --rotate-key` makes a new one next to it, files it, then removes the old one.
- `key: "filed"`: the person made it at the provider (the harness cannot, on that provider), it is kept in the vault, and the module checked it before handing it over: that it reads the clock, and that the provider refuses it what a broader key is given. To renew it, the person makes a new one, files it in the vault in place of the old one, and `watch-setup` files it in the repository.
- `key: "kept"`: the repository already holds it; nothing was made.

## The forge is not ready {#forge}

`reason: "forge-not-ready"`: the forge cannot be used from here yet. Its tool is not installed or not signed in, or, on the machine of an organisation's administrator, the organisation's key is missing or was refused; or the sign-in may not write automations yet. `/start-hypervibe-code` sets each of these up. When the answer carries `writeRight`, it says how this forge gives that right: go through it with the person (at some forges a command opens their browser), then try again. Never ask for a token in the conversation.

`reason: "unreachable"`, or any answer with `state: "unknown"`, means the forge answered in error or could not be reached: nothing is known, nothing was assumed, nothing was created over what could not be read. Retry in a moment. A closed vault is said apart (exit code 2): open it, then retry.

## The repository {#repository}

The watch's repository is private, and holds nothing else. By default it bears the same name in every account; `--repo <owner/name>` names another one, each time (or `watchRepository` in the clock's entry of the stack manifest).

- `reason: "not-private"`: a repository of that name exists and is not private. A watch says which clock it watches and prints what it sees: it is never put there. The person makes that repository private, or names another one.
- `reason: "not-ours"`: a repository of the usual name exists, carries no watch, and was not created by the harness (it does not bear the description the harness gives the repository of a watch). It may be someone's own: nothing is written into it. If it is meant for the watch, name it (`--repo <owner/name>`); otherwise name another one.
- In an organisation, the watch's repository is the organisation's. Whoever may write in it could change what the watch does with its key: keep it to the administrators. The key can only read, which bounds what a mistake there costs.

## A repository that watches another clock {#other-clock}

One watch per repository. `watch: "other-clock"` (or `reason: "other-clock"` at setup): the repository's automation says it watches another clock than this project's (`watches`). Nothing is replaced. Either that is the account's usual clock and this project runs on another one (name another repository for this one with `--repo`), or the watch is left from a clock that no longer exists (`#stop`, then set it up again).

`reason: "not-a-watch"`: a file bears the watch's name in that repository and was not written by the harness. It is the person's: nothing is replaced.

## Who hears the watch {#notifications}

The answers carry what to say: `notifies` (the forge account that is told), `notifiesYou`, `notifications` (the forge's rule, in words), and at setup `notificationsPage` and `notificationsSetting`.

- **The forge tells ONE person, by its own rule**: `notifications` says which. `notifiesYou: false` means it is someone else. `node "$CLOCK" watch-notify` makes it the person signed in here, in the forge's own way (the guard asks first).
- **And only if that person's own account asks for it.** Give them `notificationsPage` and the setting named in `notificationsSetting`, to check once. Nothing can read that setting from here: never say it is set.
- In an organisation, say who that person is, and that the watch must be taken over (`watch-notify`) when they leave.
- **Nobody watches the watch.** If the forge stops running it, nothing tells of it: `watch-status` reads it (`state`), and the quota skill looks at it each time it runs. Where the forge keeps the watch's schedule apart from its file, `watch-status` also says when it keeps none (`automation: "unarmed"`): `watch-setup` makes it again.
- **`watch-notify` asks the forge in its own way**: at some forges that way goes through putting the watch to sleep and waking it again, at others through taking its schedule over (and waking it, if it was switched off). What the forge shows afterwards is read back. When the forge refuses before anything changed, the answer says the watch still runs. When the watch is left asleep (the forge refused to wake it, or does not show it awake again), the answer says so: nothing watches the clock. Wake it in the repository's automations page (`automationsPage`, in the answers of `watch-setup` and `watch-run`), then read `watch-status`: its `state` must no longer be `asleep`.

## Stopping a watch {#stop}

The harness never removes a watch: it deletes no repository, and no key it did not make in the same gesture. To stop one, the person puts the automation to sleep in the repository's automations page (the answers of `watch-setup` and `watch-run` give it, `automationsPage`), or archives the repository. The key is then revoked where it was made: the clock's own sheet says how.
