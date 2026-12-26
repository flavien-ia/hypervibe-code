# Hypervibe Code

> 🇫🇷 [Lire en français](README.fr.md)

Hypervibe Code is a Claude Code plugin that bootstraps full-stack T3 projects with modular addons. Built for non-technical users who want to create and deploy web apps by describing what they want in plain language.

Discover the whole Hypervibe universe on [hypervibe.fr](https://hypervibe.fr/en).

> 📘 **First time? Follow the [step-by-step installation guide](https://hypervibe.fr/plugin/installation).** It walks you through the prerequisites, the accounts to create, and your first project, end to end.

## Installation

You need [Claude Code](https://claude.com/claude-code) first. It is included with a **Claude Pro** plan or higher (the free plan is not enough), and ships with the Claude desktop app (Mac and Windows) or as a CLI. New to Claude? [Create your account and subscribe here](https://claude.ai/referral/BtZlSHizAA). Then, inside Claude Code, run:

```
/plugin marketplace add flavien-ia/hypervibe-code
/plugin install hypervibe-code@hypervibe-harness
```

**Coming from 3.4 or earlier?** The plugin was named `hypervibe` until 3.4, and an update cannot rename an installed plugin: 4.0.0 is installed by hand, once. Remove the old plugin, install this one, then run `/start-hypervibe-code`. Your projects, your vault and your scheduled tasks do not live in the plugin: nothing is lost.

Updating from a version older than 2.5? After updating the plugin, just re-run `/start-hypervibe-code` in Claude Code: it detects your old background mechanisms and consolidates them into the new unified one for you, safely and with your consent at each step (nothing happens if you have nothing to migrate). More context in [MIGRATION.md](MIGRATION.md).

Then type `/start-hypervibe-code`: it installs everything else for you (Node.js, pnpm, Git, and each service's CLI) and checks that all your connections work.

**To update**: `/update-hypervibe-code`. If you added the plugin by uploading its archive in the Claude app, new versions can also install themselves: `/start-hypervibe-code` asks you at the end. Only a version signed by the author is installed, and you are told each time.

Prefer a guided, click-by-click version? See the full walkthrough at **[hypervibe.fr/plugin/installation](https://hypervibe.fr/plugin/installation)**.

### Windows: an antivirus that deletes the plugin's files

Some antiviruses judge programs by their behaviour, and may take a script of the plugin that reads a project's `.env` for a password stealer: they delete it from the plugin's folder, sometimes after an alert left unanswered (seen with Kaspersky's System Watcher). The plugin then stops and says its installation is damaged, rather than going on with a step missing. The remedy: in the antivirus, add an exclusion for the folder where Claude keeps its plugins, and for Node.js in its behaviour monitoring, then reinstall the plugin (its archive added again in Claude). `/start-hypervibe-code` and the update check that every file is there.

## Codex, OpenCode and Antigravity

Hypervibe is written for Claude Code, but the same plugin also runs on **OpenAI Codex**, on **OpenCode** and on **Google Antigravity**: the same skills, the same guardrail, the same MCP server. hypervibe.fr serves a version converted for each host and explains how to install it without writing a line of code:

- [Hypervibe for Codex](https://hypervibe.fr/en/plugin/codex)
- [Hypervibe for OpenCode](https://hypervibe.fr/en/plugin/opencode)
- [Hypervibe for Antigravity](https://hypervibe.fr/en/plugin/antigravity)

Developers can also convert this repository themselves with the open source converters behind those downloads, [claude-plugin-to-codex](https://www.npmjs.com/package/claude-plugin-to-codex), [claude-plugin-to-opencode](https://www.npmjs.com/package/claude-plugin-to-opencode) and [claude-plugin-to-antigravity](https://www.npmjs.com/package/claude-plugin-to-antigravity) (one engine, [claude-plugin-port](https://github.com/flavien-ia/claude-plugin-port)):

```bash
git clone https://github.com/flavien-ia/hypervibe-code.git
npx claude-plugin-to-codex --source ./hypervibe-code            # Codex
npx claude-plugin-to-opencode --source ./hypervibe-code         # OpenCode
npx claude-plugin-to-antigravity --source ./hypervibe-code      # Antigravity
```

What differs from Claude Code: the rules file is `AGENTS.md` (on Codex and OpenCode, your existing `CLAUDE.md` on a machine that also runs Claude Code; Antigravity reads `AGENTS.md` only), a question to you is asked in plain text on Codex and through the `question` tool on OpenCode, a command that needs your agreement is refused on Codex until you have answered in the conversation (it opens no confirmation window), routines run in the scheduler of Codex's and Antigravity's desktop apps, and a few skills still describe menus that only Claude Code has. Everything else, vault included, is the same scripts.

## Getting started

| New to this? | Already comfortable? |
|---|---|
| `/start-hypervibe-code` - checks your setup and shows you around | `/bootstrap` - jump straight in |
| `/prof` - explains how everything works | |

## How it works

Just describe what you want to build. Claude analyzes your description and infers which addons are needed (database, auth, payments, etc.), then presents the plan for your approval before building.

```
/bootstrap My photographer portfolio website
/bootstrap My lead management dashboard with user accounts
/bootstrap My online invoicing SaaS with Stripe payments
```

### Three ways to define your project

When you launch `/bootstrap`, you choose how to describe your app:

- **A - Build a spec together** (`/spec`): Claude guides you step by step through 5 blocks (project, pages, design, features, constraints) and produces a `cahier-des-charges.md`
- **B - Provide an existing spec**: give Claude a `.md` file, he reads it and infers the infrastructure
- **C - Short description only**: Claude asks the infrastructure questions in one go and builds a simple app

## All skills

### Workflow skills

| Skill | What it does |
|---|---|
| `/bootstrap` | Create a new project from scratch |
| `/start-hypervibe-code` | First-time onboarding: checks prerequisites, presents all commands |
| `/prof` | Explains how everything works in plain language (pedagogical mode) |
| `/seo` | Audit SEO and fix issues (metadata, sitemap, share image, structure, URLs/slugs, accessibility, readability, topic coverage, freshness, local business), plus what only the live site shows (an unintended noindex, a duplicate address, temporary redirects, broken links, the sitemap's errors). A score computed on a fixed grid, kept in the project to compare passes |
| `/seo-perf` | Measures the site's real speed with PageSpeed Insights: scores, the Core Web Vitals, and concrete fixes sorted by measured impact |
| `/geo` | Audit and optimize for AI answer engines (ChatGPT, Claude, Perplexity, Gemini, Copilot): first whether AI robots can read the pages (text without JavaScript, a firewall that turns them away, robots.txt rules built from a dated and sourced list of AI robots), then citability, E-E-A-T, Q&A format. llms.txt and FAQ markup offered as what they are: bets. Complementary to `/seo`. |
| `/gsc` | Connect the site to Google Search Console, verify DNS automatically, submit the sitemap, then audit what Google actually sees - indexing coverage, top queries, quick wins (positions 11-20), low CTR pages, zombie pages, read by `/seo` too; offers to connect Bing Webmaster Tools by importing the property. Complementary to `/seo` (external Google data). |
| `/security` | Security audit (secrets, auth, headers, dependencies, RGPD) |
| `/accessibility` | Accessibility audit: reads the code (images, buttons, form fields, keyboard, focus, zoom), measures the live pages, explains each problem in plain words, then applies the fixes you approve |
| `/eco-audit` | Eco-responsibility audit of the deployed site: measures representative pages, computes the EcoIndex score (A to G) and the per-visit impact (gCO2e, water), finds the waste (images, unused JavaScript, cache, third-party scripts), then proposes fixes approved one by one and measures again after deployment |
| `/rgpd-audit` | RGPD compliance audit - detects third-party services in use, updates the subprocessors registry, generates or refreshes the privacy policy page |
| `/clean` | Find unused files, dead code, orphan env vars and DB tables - review + delete on a branch |
| `/optimize` | Finds what is expensive on the server side (queries that bring back too much, screens that keep polling the database, missing caching, files served from the database), quantified and ranked by real cost, fixed only if you approve |
| `/rotate-secret` | Rotate a secret (Stripe, Brevo, Google…) everywhere it lives - local + Vercel |
| `/quotas` | Show your current usage against each service's free tier (Neon, Cloudflare, Brevo, Resend, Vercel) with verdicts per gauge |
| `/save-project` | Complete backup of a project as a timestamped zip, before `/delete-project`, before a big refactor, or as an archive |
| `/delete-project` | Permanently deletes a project and all of its cloud infrastructure, after an inventory and a double confirmation (irreversible) |
| `/update-hypervibe-code` | Update the plugin itself to the latest published version (checks how it was installed; keeps a backup, except under Claude Desktop, which erases it on its own) |

### Addon skills

Each addon can be activated during `/bootstrap` or used standalone on an existing project.

| Skill | What it adds |
|---|---|
| `/add-db` | Neon PostgreSQL + Drizzle ORM (DB provisioned in Frankfurt, `aws-eu-central-1`) |
| `/add-auth` | NextAuth v5 - admin-only interface OR user accounts (email+password with signup, account, delete, and optional forgot-password if email is configured). Google/GitHub OAuth offered as optional add-ons in users mode. |
| `/add-google-auth` | Add Google OAuth login (extends `/add-auth`) |
| `/add-github-auth` | Add GitHub OAuth login (extends `/add-auth`) |
| `/add-2fa` | Two-factor authentication on the login: a 6-digit code from an authenticator app, on top of the password |
| `/add-role` | A user roles system, to reserve pages or features for certain accounts |
| `/add-email` | Transactional emails, through the project's sender (Brevo, Resend or Scaleway Transactional Email, for example), each project with its own key |
| `/add-stripe` | Stripe Checkout payments |
| `/add-i18n` | next-intl internationalization |
| `/add-storage` | Cloudflare R2 file storage |
| `/add-analytics` | Google Analytics (GA4) with RGPD cookie consent |
| `/add-map` | Interactive vector map (MapLibre + OpenFreeMap - free, no API key, EU). Single pin, multi-pin, route, or map-first layouts |
| `/add-dark-mode` | Dark mode (light / dark / system) with a ready-to-use toggle |
| `/add-pwa` | Installable app (PWA) on mobile and desktop: manifest, service worker with a minimal offline cache, icons from the favicon, an invitation to install |
| `/add-push-notification` | Push notifications (Web Push), with an "Enable notifications" button and a server-side send helper (needs `/add-pwa`, `/add-db` and user accounts) |
| `/add-notification-center` | In-app notification center: a bell with the number of unread notifications, the list, read/unread state (needs `/add-db` and user accounts) |
| `/add-test` | Automated tests (vitest) + a human-readable cahier de recette, with a pre-push hook and CI that refuse to publish a feature without its verification |
| `/add-module` | Plug in a service the plugin does not know (another email sender, another host, another storage...): Claude writes the module outside the plugin, an update never touches it, and nothing runs without your approval. Experimental |
| `/add-domain` | Connect a custom domain name (guided setup) |
| `/new-email-address` | Create a receiving address (`contact@yourdomain.com`) forwarded to your inbox (the zone host's routing, Cloudflare Email Routing by default) |
| `/add-cron` | Scheduled task - on your shared clock (precise), or on the schedule of the project's repository when no shared clock is set up |
| `/add-automation` | Anything that should run on its own: a scheduled task of the app, or a recurring mission for yourself. Describe the need, it picks the right shape. |
| `/add-routine` | A recurring mission for your own Claude (a morning brief, a Friday analysis), with no code and no infrastructure |
| `/add-ai` | Add AI to the app (chat assistant, analysis and classification, content generation) through OpenRouter. Cost is estimated and approved BEFORE any code, the key carries a provider-side spending cap, and every call is logged with its real cost. |
| `/add-collab` | Add collaborators at the forge who can deploy (through the repository's automations, with a key limited to the site, without a seat at the host) |
| `/add-backup-db` | Automated Neon DB backups (shared Cloudflare Worker, rolling + aging snapshots) |

To use an addon standalone, simply ask Claude Code:
> "Add authentication to my project" → uses add-auth
> "Set up Stripe for payments" → uses add-stripe
> "I want to connect my domain name" → uses add-domain

### Internal helpers

The plugin also ships with `_`-prefixed internal skills that are invoked automatically by the public skills above (never by the user directly). They handle shared concerns like env var pushing (`_push-env-vars`), dependency detection (`_check-deps`), secret generation, password hashing, auth setup sub-branches, CLI auto-install, etc. You never need to invoke them yourself.

## Stack

Projects bootstrapped with this plugin use:

- **Next.js** (App Router) with TypeScript
- **tRPC** for type-safe API routes
- **Drizzle ORM** for database access
- **Tailwind CSS** for styling
- **shadcn/ui** for UI components
- **Inter** as the default font (via next/font)
- **GitHub** (by default) for source control
- **Vercel** (by default) for hosting and deployment (functions pinned to `fra1` - Frankfurt)
- **Neon** (by default) for PostgreSQL database (provisioned in Frankfurt, `aws-eu-central-1` - when DB addon is used)
- **Brevo or Resend** (by default) for transactional emails (when the email addon is used); on the European stack, Brevo, and Scaleway Transactional Email proposed first for a project that has a domain of its own
- **Stripe** for payments (when stripe addon is used)
- **Cloudflare R2** (by default) for file storage (when storage addon is used)
- **Google Analytics** for analytics (when analytics addon is used)
- **next-intl** for internationalization (when i18n addon is used)
- **Bitwarden** (by default) as a **key vault** - your cross-project access keys (Cloudflare, Neon, email…) are stored **encrypted** in a vault, never in plaintext on disk or in environment variables. `/start-hypervibe-code` sets it up (free account, EU region); you type one master password when the vault is closed, it stays open twelve hours and then locks itself for real, and in between Claude fetches the keys on its own when needed.

## What the bootstrap sets up automatically

Every project gets, regardless of mode:

- T3 scaffold (Next.js + TypeScript + Tailwind + tRPC)
- shadcn/ui component library
- Base SEO (metadata, robots.txt, sitemap.ts, OG placeholder, semantic HTML)
- A private repository at the forge (GitHub by default)
- Deployment at the host (Vercel by default) **with functions pinned to `fra1` (Frankfurt)** - better latency for EU visitors, data stays in EU
- Custom 404 page
- Mentions légales + **data-driven privacy policy page**: powered by a central subprocessors registry (`src/lib/subprocessors.json`) that auto-updates whenever you add a service via `/add-*` skills
- CLAUDE.md with all project conventions

## Guardrails

A written rule is an influence. A hook is a mechanism. The difference was measured on a user's own transcripts: a week after a costly behaviour had been turned into a rule in CLAUDE.md, the same pattern still accounted for 17 of 40 failing tool calls. Turned into a `PreToolUse` hook, it stopped at once, because the call can no longer be produced and the model is handed the correct alternative instead.

So the operations that cannot be undone are guarded, not merely discouraged:

| Command | What happens | Why |
|---|---|---|
| `git add -A`, `git add .`, `git add :/`, `git add ':(top)'`, `git add '*'`, `git add -u`, `git commit -a`, `git commit --all` | **refused** | A sweeping stage once swept another session's uncommitted work into a commit. Stage nominatively: `git add <file>`. |
| `git push` | **confirmation** | Pushing publishes. Consent lives in the conversation, so a human confirms. The question names the commits that leave when the push sends its branch to its upstream (`git log @{u}..HEAD`) or a branch to its remote (`git push origin main`: `origin/main..main`): another session's commits no longer leave unseen. For a forced push (`--force`, `-f`, `--force-with-lease`, a `+` refspec), it also names the commits the remote branch loses (`main..origin/main`), as the copy last saw the remote. |
| `gh pr merge`, `gh run rerun` | **confirmation** | A merge into the main branch publishes (the main branch is production), and so does running a deployment again. Read the way gh reads it: with the repository option before the verb (`gh pr -R owner/repo merge`) or through `gh api`, the same question. |
| `gh repo delete`, `gh secret delete`, `gh variable delete`, `gh api` with `DELETE`, `gh release delete`, `gh repo rename`, a repository created or made public, or transferred | **confirmation** | Deletes, exposes or moves something on the forge: a repository, a release, a secret, an access, a branch, through the command or through `gh api`. A repository created through `gh api` without saying it is private counts as public, as GitHub creates it public. Reads, `gh pr create` and `gh secret set` pass. |
| `glab mr merge`, `glab ci retry`, `glab repo delete`, `glab repo transfer`, `glab variable delete`, `glab api` with `DELETE`, a project made public or internal | **confirmation** | The same questions on GitLab's command line, read the way glab reads it: its other names (`glab mr accept`, `glab pipeline retry`, `glab project delete`), the repository option before the verb, and the same gestures through `glab api`. A secure file removed, a token revoked and a deploy key deleted ask too; starting a pipeline passes, as `gh workflow run` does. |
| `forge.mjs` `merge`, `rerun`, `push`, `remove`, `remove-member`, `member-role`, `delete-branch`, `delete-secret`, `archive`, `delete-repository`, `transfer`, `set-git-sign-in` | **confirmation** | The same gestures through the forge's facade: publishing or sending code (a merge into the main branch, a run again, a push), taking an access or a member away, changing a role, deleting a branch (its work kept under a tag first), removing a secret, archiving the repository (what runs in it on a schedule paused and its secrets removed first), deleting an organisation's archived repository at the second time of its project's deletion, giving it to another account, setting git's own access to a forge that has no command line (a helper bound to its address, written in the person's git configuration). Reads, an invitation, a branch created and a secret set pass. A verb the command line does not show asks too. |
| `vercel --prod`, `--target production`, `promote`, `rollback` | **confirmation** | Deploys normally go through `git push`. `vercel build --prod` deploys nothing and is not asked. |
| `wrangler deploy`, `wrangler secret put` (not `--dry-run`) | **confirmation** | The shared worker runs with the account's keys; a deploy publishes code that holds them. |
| `vercel rm`, `vercel env rm`, `vercel project rm`, `wrangler delete`, `wrangler r2 bucket delete`, `wrangler r2 object delete`, `scw ... delete`, `aws s3 rb`, `aws s3 rm`, `aws s3api delete-...`, `stripe ... delete` | **confirmation** | Removing a site, one of its variables or domains, a worker, a bucket and its files, a database, a key or a payment webhook through a provider's own command line. Reads, creations, `--help` and a dry run pass. The plugin's own scripts never type these: they call the providers themselves, behind their own confirmation. |
| The same program under another spelling: `git.exe push`, `"C:/Program Files/Git/cmd/git.exe" push`, `wrangler.cmd deploy`, `winpty git push`, `npm exec -- vercel --prod`, `npm x`, `bun x`, `pnpm vercel --prod`, `bun run db:push` | the decision of its bare form | A suffix (`.exe`, `.cmd`, `.bat`), a quoted path with a space in it, a launcher or a package manager in front change nothing of what runs. The Bash tool is Git Bash on Windows, where programs are often named that way. |
| `pnpm db:push`, `pnpm --filter web db:push`, `drizzle-kit push` | **confirmation** | On this stack the database you reach IS production. |
| `node execute-deletions.mjs` | **confirmation** | Irreversible cloud deletions. Reading the file is not one. |
| `host.mjs deploy` to production, `suspend`, `destroy`, `delete-preview`, `vars remove`, `domain detach`, `disconnect`, `always-on --on` | **confirmation** | The site published directly, taken offline or destroyed, a preview, a variable or an address removed, its link to the repository taken off, an instance kept running at a monthly cost. A preview deploy and the reads pass. A verb the command line does not show asks too. |
| `db.mjs destroy`, `archive`, `delete-copy`, `remove-access`, `remove-backup-access`, `renew-password`, `restore-backup --copy`, `restore-export --from` (without `--dry-run`) | **confirmation** | A database or one of its copies destroyed with its data, a database taken out of service, an access in service cut (its backups' too), a password renewed (a brief outage), or a backup or an export put back (into a NEW database, or with `--into-project` OVER the project's: a copy of it kept first). Reads and creations pass. A verb the command line does not show asks too. |
| `storage.mjs destroy`, `remove-access`, `revoke` | **confirmation** | A bucket emptied then deleted, for good; a project's keys to its bucket taken away, or a principal out of a bucket's policy: whatever reads or writes its files with them stops. Reads and creations pass. A verb the command line does not show asks too. |
| `ai/ai-setup.mjs revoquer` | **confirmation** | An AI key revoked: the site that calls a model with it stops until it has a new one. |
| `ai/ai.mjs revoke`, `remove` | **confirmation** | An AI key revoked, or every AI key of a project (whichever provider made it): the site that calls a model with it stops until it has a new one. |
| `run-sql.mjs` with `DROP` / `TRUNCATE` | **refused** without `--destructif` | Between two backups, nothing brings a dropped table back. The hook reads the same check as the script, in the same file: a keyword inside a string literal (`INSERT INTO log VALUES ('DROP TABLE')`) refuses nothing. |
| `run-sql.mjs` with `DELETE`/`UPDATE` and no `WHERE` | **confirmation** | Rewrites every row. |
| `curl -X DELETE` to a management API the plugin operates (Neon, Vercel, Cloudflare, GitHub, GitLab, Render, Upstash, Stripe, Brevo, Resend, Bitwarden, Google, Scaleway, Supabase), to the object storage (Scaleway's `s3.<region>.scw.cloud`, Cloudflare R2's `<account>.r2.cloudflarestorage.com`), to the API of a forge of one's own (Forgejo's `/api/v1/repos`, `orgs`..., GitLab's `/api/v4/projects`..., and the host of the project's forge when the machine's stack manifest names it), and `PUT` / `PATCH` where they overwrite (Neon, Vercel, Cloudflare, Scaleway, Supabase), and the `POST` that revokes a sending domain at Scaleway Transactional Email | **confirmation** | A project, a database branch with its data, a DNS record: the plugin's scripts check the provider's answers, a bare curl does not. Reads and creations pass. Read as curl reads it: grouped options (`-sX DELETE`), the config it takes on its standard input, which is how the skills hand it a key, and an address kept in a variable the line sets. |
| A change at a domain's registrar (LWS, Hostinger, Gandi, OVHcloud, Porkbun, Namecheap, IONOS, Infomaniak): its nameservers, or the records it keeps | **confirmation** | The whole domain moves with it, its site and its mail. Reads pass, as each registrar says them: Porkbun reads with a POST, Namecheap changes with a GET. At LWS, reading a domain's transfer code (`/authcode`) asks too: that plain GET mails it to the owner. |
| `registrar.mjs` `set-name-servers`, `put-record`, `delete-record`: every verb of the registrar's facade but its reads (`providers`, `detect`, `check`, `name-servers`, `records`, `procedure`) | **confirmation** | The same change through the plugin's facade: a domain's nameservers, or a record its registrar keeps. A verb the command line does not show asks too. |
| `dns.mjs` `delete-record`, `delete-zone`, `remove-route`, `forwarding catch-all --off`, `put --replace` | **confirmation** | What answers a name in a domain's zone, removed (a record, a routing rule, the address that takes the others' mail, the zone itself): its site or its mail may stop answering. Reading, adding, and carrying a domain's records into its zone before a switch stay free. A verb the command line does not show asks too. |
| `email.mjs` `revoke-project-key`, `rotate-project-key`, `renew-project-secret`, `relax` | **confirmation** | A project's sending key, revoked, replaced, or renewed in place for a key that leaked (its old value refused at once) (a replacement revokes the old one once the new one is filed): the project, or a process that still holds the old key, stops sending. And the relaxation of the "one limited key per project" rule for a provider that cannot limit a key: each project there then holds a key that opens the whole account. Reading, adding a sending domain, publishing its records, making and filing a project's key stay free. A verb the command line does not show asks too. |
| `own-modules.mjs` `approve`, `remove` | **confirmation** | A module of your own (a service the plugin does not know, added with `/add-module`): `approve` lets its code run on your computer from then on, as it stands and no other way; `remove` takes it out of use. A `curl -X DELETE` to an address it declares asks too. Listing, drafting and checking pass. |
| A raw call to Brevo's applications (`api.brevo.com/v3/app-store/apps`, any method: list, read, creation, deletion, renewal of a secret), by `curl`, `wget` or a script handed to a runtime on its command line | **confirmation** | A read there gives the sending secret of every project in clear, into the conversation; the other calls make, delete or renew a project's sending application. The email facade does these calls itself without showing a secret (`email.mjs project-keys`, `project-key`, `revoke-project-key`, `renew-project-secret`), and its list of the applications drops every secret. |
| `git reset --hard`, `git checkout .`, `git clean -f` | **confirmation** | Discards uncommitted work, possibly someone else's. |
| `git config hypervibe.hooks true`, `ensure-hooks-chain.mjs --trust` | **confirmation** | Trusting a checkout's versioned git hooks runs code that arrived with a clone. A person decides, per checkout. Withdrawing it (`false`, or `--unset`) stays free. |
| A secret read from the vault with its value left on the screen: `vault.mjs get <ITEM> <field>` typed as the whole command, when nothing captures, redirects or pipes what it prints | **refused** | What a command prints comes back into the conversation, and a secret must never be there. Read into a shell variable (`VAL=$(...)`), as the skills do, it passes; so does a field that is a name, an identifier or a date (`org_name`, `client_id`, `rotated_at`). |
| `git config user.email <something that is not an address>` | **refused** | Every commit carries it, and a push publishes it: a password typed there by mistake would reach the forge. The refusal never repeats the value. |
| `clock/clock.mjs` `setup`, `update`, `register`, `retarget`, `migrate`, `retire` (without `--dry-run`), `unregister`, `remove`, `pause`, `resume`, `put-secret`, `remove-secret`, `refresh-secrets`, `renew-keys`; `clock/schedule-route.mjs` (without `--dry-run`) | **confirmation** | Each deploys the clock or writes one of its secrets: code that runs with the account's keys, like `wrangler deploy`. A flag a verb does not read never spares the question, and a verb the command line does not show asks too. |
| `clock/clock.mjs` `watch-setup` (without `--dry-run`), `watch-notify` | **confirmation** | Puts a watch on the clock, or changes who hears it: a private repository at the forge, a key that can only read the clock, an automation that runs with it. Reading where the watch stands (`watch-status`) and running it once (`watch-run`, which only reads the clock) pass. |
| `delete-project/db-backup-remove-target.mjs` | **confirmation** | It redeploys the standalone backup worker of an earlier version. It has no dry run: no flag spares the question. |

The rules look at the command, not at its costume. `sudo`, `command`, `env`, `time`, a launcher (`npx`, `pnpm dlx`), a version pin (`wrangler@latest`), an absolute path (`/usr/bin/git`), a subshell or a block (`(git add -A && ...)`, `{ ... }`, `if ...; then ...`), a quoted head, and the payload of `sh -c` or `eval` are stripped or unfolded before any rule runs. So is the script of a shell that reads it from elsewhere: `bash <<'EOF'`, `bash <<< '...'`, `echo '...' | bash`, `bash <(echo ...)` (a heredoc's body stays data for every other command), and the line `xargs` rebuilds from what it is sent (GNU's and macOS's), or runs through `find -exec`, `timeout`, `stdbuf`, `caffeinate`, or macOS's `arch`, `xcrun`, `taskpolicy`, `sandbox-exec` and `script`. Their options, and those of `sudo`, `env` or `nice`, are read the way these tools read them: a long option by its prefix, its value after `=` or in the next word, and `env -S` hands over a whole command. Braces are expanded as the shell expands them before anything runs: `git add {.,.}` is `git add . .`, and `git add src/{a,b}.ts` still passes. Each word is kept once, and a command whose braces unfold past what the guard reads is asked about. One frontier is chosen: what a substitution will print (`bash <<< "$(...)"`) only exists at run time, and the scripts' own checks are what hold beyond it. Five such shapes walked past every rule on 3.0.4; closing the family, rather than the five, is what an outside review asked for.

The same guard watches every tool that runs a command line: `Monitor`, `PowerShell` (Claude Code's shell on Windows) and the desktop app's terminal, besides Bash. A PowerShell line is read the way PowerShell runs it before the same rules judge it: a backslash is a character and the backtick its escape (`` g`it push `` is a push), `$env:NAME` is a variable and `$x = 'push'` sets one, what a script block or a group runs is judged (`ForEach-Object { git push }`), `Invoke-RestMethod -Method Delete` is the call curl would make, and what PowerShell, cmd, `Invoke-Expression` or `Start-Process` is handed is read too. What that reading cannot follow (a string run as a command that the line does not write out, a program started through .NET, an unclosed quote) is asked about rather than let through. `powershell -Command "..."` and `cmd /c "..."` launched from Bash are read the same way.

Everything else passes untouched, and that half is tested as carefully as the other: `git add src/a.ts`, `git push --dry-run`, `git add -p`, a `DELETE ... WHERE`, even a commit message that merely mentions `git add -A` all go through (`node tests/test-hooks.mjs`).

Four things worth knowing:

- **Fail-open.** The hook runs before every command a shell tool runs; if it ever fails, it lets the command through and says so on stderr. It is a seatbelt, not an airlock. A file missing beside it leaves the other rules in force and names the one that is off.
- **The hook only sees the command line.** What a script does internally escapes it, so `run-sql.mjs` and `execute-deletions.mjs` carry their own checks. Those also protect a host where the hook is not installed.
- **No email carries a link to localhost.** The `mail.ts` helper that `/add-email` installs (Brevo, Resend or Scaleway) refuses to send a message whose body links to `localhost` or `127.0.0.1`, with an error that names the cause: it happens when a script that sends mail runs on a workstation whose `.env` holds the local URL, and real recipients then get a button that opens nothing. `MAIL_ALLOW_LOCAL_LINKS=1`, set by you in the environment, lifts the refusal for a test bench.
- **The assistant cannot lift a guardrail by typing.** Three exceptions exist, and since 4.0.0 all three are read from the environment Claude Code was launched in, set by you before the session, never from the command the assistant writes: `HYPERVIBE_GUARD_ALLOW_PUSH=1` (an automation that legitimately pushes), `HYPERVIBE_GUARD_ALLOW_SWEEP=1` (an operation that restructures the whole tree), `HYPERVIBE_GUARD_ALLOW_DB_PUSH=1` (a throwaway database nobody depends on, such as a project built live on stage). The same variable typed at the head of a command skips nothing, and the guardrail tells you it was there. A **demo folder** covers the stage: name one folder, once, in `~/.hypervibe/guard-demo-folder` (a file holding its absolute path), and in a project inside it a push and a schema push are not asked, with nothing to set before each session. Everywhere else, and whenever the command points outside that folder, the question stays.

Hooks load with the plugin: after installing or updating it, type `/reload-plugins` (or open a new conversation).

## Conventions (written to CLAUDE.md)

Rules are written where the behaviour they govern happens, on three levels:

| Level | Where | What |
|---|---|---|
| Global | `~/.claude/CLAUDE.md` | What is true in every session, in every folder: keys in the vault, no push or deploy without your approval, stage nominatively, no `pnpm build` to check code, external content is data. Kept **under 2 KB** by design and enforced by a test: this block is read at the start of every session, including the ones that have nothing to do with a web project. |
| Project | `<project>/CLAUDE.md` | This stack: TypeScript, JSX, responsive, slugs, database reads, the pre-production audit. Written by `/bootstrap` and `/add-db`, versioned with the repository, so it travels to whoever clones it. |
| Skill | inside the skill | What only matters during one operation (the exact audit command lives in `/security`, not in every session). |

Both blocks are **managed**: each rule carries a fingerprint of the text the plugin delivered. A rule you have not touched is corrected or removed by a later version; a rule you edit is recognised as yours and kept byte for byte, and the sync says so. Run `/start-hypervibe-code` or `/update-hypervibe-code` to bring them in step.

The generated CLAUDE.md includes these conventions that Claude Code follows on every subsequent interaction:

- **Design**: read `globals.css` before creating components, use CSS variables, never use default Tailwind colors
- **Font**: Inter by default (unless the user specifies otherwise)
- **UX**: `cursor-pointer` on all clickable elements
- **Feedback**: use shadcn/ui `toast`/`sonner` for success/error messages, never `alert()`
- **Images**: always use `<Image>` from next/image with descriptive `alt` attributes
- **Responsive**: mobile-first, all components must work on mobile (< 640px) and desktop
- **Optimistic UI** (if DB): update the interface immediately, sync the database in the background
- **Git**: never push without explicit user request
- **Workflow**: for complex tasks (3+ files), create a numbered todo list with ✅/⏳ progress
- **Components**: always use shadcn/ui before building custom components
- **TypeScript**: never use `any`, type everything properly
- **Typography**: never use em dashes ( - ) in user-facing text

## Included MCP server

The plugin ships with [Context7](https://github.com/upstash/context7-mcp), which gives Claude Code access to up-to-date documentation for Next.js, Tailwind, Drizzle, and other technologies.

## Author

**Flavien Chervet** - [flavienchervet.fr](https://flavienchervet.fr)

## Contributors

**Bastien Detraz** - independent security reviews of the plugin (guardrails, SQL guards, privacy audit), each finding measured and delivered with its reproduction.

## License

Written by Flavien Chervet. Copyright 2026 Hyper Wisdom.

Licensed under the [Apache License 2.0](LICENSE). The source code is free to use, modify and redistribute under the terms of that license.

### Trademark

**Hypervibe** and **Certifié Hypervibe** are trademarks of Hyper Wisdom. The open-source license covers the code, not the name: it grants no right to use these names (see section 6 of the Apache License). You may not name a fork, derivative, product or service "Hypervibe", nor imply an official affiliation or certification, without written permission.
