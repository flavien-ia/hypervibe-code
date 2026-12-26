#!/usr/bin/env node
// run-all.mjs - Every recette of the plugin, in one command.
//
//   node tests/run-all.mjs
//
// Run this before a release. None of these touch the network, a real project or
// a real database: they work on temporary fixtures and on the plugin's own
// sources, so they are safe to run anywhere, any number of times.

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { existsSync as guardExists, readFileSync as guardRead } from "node:fs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const SUITES = [
  ["managed rule blocks", join(ROOT, "tests", "test-managed-block.mjs")],
  ["the rule « Lectures en base »: findFirst, the read cached rather than the page, both plans", join(ROOT, "tests", "test-db-reads-rule.mjs")],
  ["/quotas: a Neon database's size read on its branches, 1 GB each and 20 GB in all, never a green 0 %", join(ROOT, "tests", "test-quotas-neon-storage.mjs")],
  ["/quotas: the size of each bucket, and the month's cost (measured, estimated, free or unavailable)", join(ROOT, "tests", "test-quotas-buckets-cost.mjs")],
  ["global block size", join(ROOT, "scripts", "rules", "measure.mjs")],
  ["bash guardrails", join(ROOT, "tests", "test-hooks.mjs")],
  ["where the assistant opens no confirmation (Codex), a question of the guard is put in the conversation, and the command passes only after the person has written again (25/12/2026)", join(ROOT, "tests", "test-ask-in-chat.mjs")],
  ["no skill tells Claude to run a command its guard refuses", join(ROOT, "tests", "test-skills-guard.mjs")],
  ["the guardrail asks what each module and each facade says changes something (lot 8)", join(ROOT, "tests", "test-guard-coverage.mjs")],
  ["the plugin's paths and the organisation's name are set by the skill that uses them", join(ROOT, "tests", "test-skill-variables.mjs")],
  ["git hooks chain (a clone never runs its hooks)", join(ROOT, "tests", "test-hooks-chain.mjs")],
  ["gitleaks hook (a scanner the terminal sees, no commit without it)", join(ROOT, "tests", "test-gitleaks-hook.mjs")],
  ["embedded Geist font (no build depends on Google)", join(ROOT, "tests", "test-bootstrap-font.mjs")],
  ["child processes and paths with spaces", join(ROOT, "tests", "test-spawn-paths.mjs")],
  ["gh's sign-in asked of the active account", join(ROOT, "tests", "test-gh-signin.mjs")],
  ["zip writer", join(ROOT, "tests", "test-zip.mjs")],
  ["memory index trimming", join(ROOT, "tests", "test-memory-index.mjs")],
  ["shared resources never deleted with a project", join(ROOT, "tests", "test-shared-exclusion.mjs")],
  ["the repository /delete-project lists: the manifest's, else the folder's, through the forge's facade (none looked for when the project has no forge)", join(ROOT, "tests", "test-delete-repository.mjs")],
  ["what a skill does on the forge, it says only once the forge confirms it", join(ROOT, "tests", "test-forge-gestures.mjs")],
  ["a project's own registration on the shared clock is never recorded shared", join(ROOT, "tests", "test-manifest-shared.mjs")],
  ["a value of the .env for a shell variable, its prefix for a check", join(ROOT, "tests", "test-env-value.mjs")],
  ["SECURITY.md claims", join(ROOT, "tests", "test-security-claims.mjs")],
  ["rate limiter: the in-memory copies agree, and the shared counter keeps the contract", join(ROOT, "tests", "test-rate-limit.mjs")],
  ["the visitor's address: read where the project's host gives it, never a header's first value by habit", join(ROOT, "tests", "test-client-ip.mjs")],
  ["the sign-in knows the site's address at every host, and something reads that it answers online", join(ROOT, "tests", "test-auth-url.mjs")],
  ["privacy audit: every service the project is connected to, known or not", join(ROOT, "tests", "test-rgpd-audit.mjs")],
  ["a deployment read through a pipeline (no skill reads a success on the status of tail)", join(ROOT, "tests", "test-skill-pipelines.mjs")],
  ["OVH's calls signed in the registrar module's own process, the keys never on a command line (3.4.11)", join(ROOT, "tests", "test-registrar-ovh.mjs")],
  ["the zone host: a domain's mail and names carried into its zone before the switch, never on a failed read; Email Routing never over real mailboxes, read back (3.4.11)", join(ROOT, "tests", "test-dns-cloudflare.mjs")],
  ["a missing file of the plugin (an antivirus deleted it) stops the run as a damaged installation, never a reduced mode; /start-hypervibe-code and the update check every file (beta 3.5.0)", join(ROOT, "tests", "test-plugin-check.mjs")],
  ["a pnpm command of the plugin uses the store the project was installed from, never pnpm's fallback at the root of the drive (beta 3.5.0)", join(ROOT, "tests", "test-pnpm-store.mjs")],
  ["/delete-project keeps a person's shared accounts without shipping them", join(ROOT, "tests", "test-delete-keep.mjs")],
  ["/delete-project reads and deletes what a former stack left, with the module of its own provider", join(ROOT, "tests", "test-delete-former-stack.mjs")],
  ["skill descriptions", join(ROOT, "tests", "test-skill-descriptions.mjs")],
  ["a script launched through a link still runs", join(ROOT, "tests", "test-entry-point.mjs")],
  ["no skill page tells the person to paste a value into the chat", join(ROOT, "tests", "test-doc-secrets.mjs")],
  ["skill commands and texts per host", join(ROOT, "tests", "test-skill-commands.mjs")],
  ["AI model selection", join(ROOT, "tests", "test-ai-models.mjs")],
  ["AI secret containment", join(ROOT, "tests", "test-ai-secret.mjs")],
  ["the chain of steps /add-ai lays in an app: what is tried again, its trace, an event received twice", join(ROOT, "tests", "test-ai-enchainement.mjs")],
  ["the cap of a project's AI key resets every month (or every day on request), never a cap for life", join(ROOT, "tests", "test-ai-cap.mjs")],
  ["AI contract, its modules and its facade: a key of the default stack written as it always was (the European agent, lot A)", join(ROOT, "tests", "test-ai-contract.mjs")],
  ["the host module reads the output of a folder's deployment", join(ROOT, "tests", "test-vercel-deploy-output.mjs")],
  ["pnpm workspace overrides", join(ROOT, "tests", "test-pnpm-workspace.mjs")],
  ["the code check of a project made before 3.4.5: ESLint's plugins back at the root, diagnosed without writing, repaired on a yes, the lockfile untouched", join(ROOT, "tests", "test-repair-lint.mjs")],
  ["map versions and worker", join(ROOT, "tests", "test-map-pins.mjs")],
  ["the shared clock: its jobs, spread backups, a watch that says what it could not read", join(ROOT, "tests", "worker.test.mjs")],
  ["schema drift before db:push", join(ROOT, "tests", "test-schema-drift.mjs")],
  ["SQL helper: what it refuses, where it sends", join(ROOT, "tests", "test-run-sql.mjs")],
  ["database export never calls a holed backup ok", join(ROOT, "tests", "test-dump-db.mjs")],
  ["/save-project keeps ALL the code, proven by a restore: accented names, binary changes, large outputs, every stash, what is missing named and the backup said partial; the memory by the exact path (22/12/2026)", join(ROOT, "tests", "test-save-code.mjs")],
  ["/save-project on the European stack, end to end against doubled modules: every part in the zip, no false failure of development, a process or a clock that could not be read said apart, neither Vercel nor Wrangler named for a project that has neither (18/12/2026)", join(ROOT, "tests", "test-save-euro.mjs")],
  ["a connection string never sits in an argument", join(ROOT, "tests", "test-push-env-stdin.mjs")],
  ["a .env line read and written as the site's loader reads it: quotes taken off, a # kept between quotes, the window and the helper agree", join(ROOT, "tests", "test-env-line.mjs")],
  ["a variable taken out with the tool, and what only counts at the next deployment", join(ROOT, "tests", "test-push-env-remove.mjs")],
  ["/delete-project with the vault closed: never half a deletion; a service this machine has no account at is no error when nothing of the project points to it, in its folder or its workspaces (D5, the corrective 3.4.17)", join(ROOT, "tests", "test-delete-vault.mjs")],
  ["/delete-project on a folder without infrastructure: whether its code would be lost", join(ROOT, "tests", "test-delete-local-git.mjs")],
  ["what the templates let through of an address that came from elsewhere", join(ROOT, "tests", "test-template-guards.mjs")],
  ["the sign-in a project receives: lint-clean, its reads column-limited, a session that ends with its account, a deletion that asks for the password, the admin sign-out, the 2FA that never rewrites a combined sign-in (report, 12/11/2026)", join(ROOT, "tests", "test-auth-templates.mjs")],
  ["the pages of the sign-in, the admin space, the two-step sign-in, the agents and the users go where a multilingual site keeps its pages, never beside one that already answers the address; the admin login added to users' accounts has its page and its field (22/12/2026)", join(ROOT, "tests", "test-locale-pages.mjs")],
  ["/add-role: the roles are read again at every read of the session, the accounts that existed before get the role chosen for them, on the project's own table (22/12/2026)", join(ROOT, "tests", "test-role-setup.mjs")],
  ["the address of an account: kept in lower case, found however it is typed, the accounts that existed neither changed nor merged (22/12/2026)", join(ROOT, "tests", "test-account-email.mjs")],
  ["/add-i18n: the middleware leaves the images the code generates alone (22/12/2026)", join(ROOT, "tests", "test-i18n-matcher.mjs")],
  ["push notifications: each device of a person is turned on by its own button, those already recorded kept (22/12/2026)", join(ROOT, "tests", "test-push-devices.mjs")],
  ["the admin space's gate: requireAdmin() on the first line of every page, the middleware under the name each Next.js reads and never over an existing one, the rule said to Claude (the corrective 3.4.17)", join(ROOT, "tests", "test-admin-gate.mjs")],
  ["the admin space's gate on a real Next.js 15 and 16: without a session, no page leaves with a redirect (the corrective 3.4.17; skipped without HV_RECETTE_NEXT=1, played before every release)", join(ROOT, "tests", "test-admin-gate-next.mjs")],
  ["the admin space of a project built before 3.4.17, closed on a yes: each page diagnosed, requireAdmin() first and nothing else, never over a middleware, the old rule of the CLAUDE.md replaced in its place, the projects of the machine found without walking the disk (the corrective 3.4.18)", join(ROOT, "tests", "test-repair-admin-gate.mjs")],
  ["the sender a project already has is kept by /add-email (3.4.11)", join(ROOT, "tests", "test-email-sender.mjs")],
  ["the email templates, shipped by each sender's module: every client built at the first send, a reset request that never tells (3.4.11, lot 8)", join(ROOT, "tests", "test-email-templates.mjs")],
  ["the project's environment read by one reader (root and apps/web), the email check by the email facade: the sender, its key, its code, two senders said (lot 8, 6d)", join(ROOT, "tests", "test-check-deps-env.mjs")],
  ["what a machine runs and what /start-hypervibe-code asks of it: wrangler never signed in, the zone's key validated by its facade, no wrangler on a collaborator's machine (lot 8, 6e)", join(ROOT, "tests", "test-machine-tools.mjs")],
  ["where a command line keeps its sign-in: a folder of the harness outside AppData, an earlier sign-in taken over once by a copy, never during a recette (lot 8, 6f)", join(ROOT, "tests", "test-tool-home.mjs")],
  ["accessibility: what shuts someone out is reported, its accessible counterpart is not", join(ROOT, "tests", "test-a11y-audit.mjs")],
  ["the PWA icons: a missing icon.svg is said, or drawn from the initials and palette, never assumed", join(ROOT, "tests", "test-pwa-icons.mjs")],
  ["a secret the host never gives back never erases the project's", join(ROOT, "tests", "test-pull-sensitive-empty.mjs")],
  ["stack resolver (who answers for a capability)", join(ROOT, "tests", "test-stack-resolve.mjs")],
  ["a person's own modules: nothing runs without a yes to its exact content, never from a project, the contract kept or refused by name (25/12/2026)", join(ROOT, "tests", "test-own-modules.mjs")],
  ["stack presets (Global and Euro, written in the machine's manifest)", join(ROOT, "tests", "test-stack-preset.mjs")],
  ["nothing is created for a project that visibly lives on another stack: the person is asked, the answer written in the project; a new, pinned or mixed project is never stopped (22/12/2026)", join(ROOT, "tests", "test-stack-settled.mjs")],
  ["/start-hypervibe-code as an orchestrator: what to prepare, where the stack stands, a key's rights read (19/11/2026)", join(ROOT, "tests", "test-stack-readiness.mjs")],
  ["the keys a stack's modules share, each made once with every line they declare (8e)", join(ROOT, "tests", "test-account-keys.mjs")],
  ["vault contract, same suite on every provider", join(ROOT, "tests", "test-vault-contract.mjs")],
  ["the vault's window: each field asked under a label a person reads, filed under its own name (19/11/2026)", join(ROOT, "tests", "test-vault-field-labels.mjs")],
  ["storage: the neutral S3 client (published signature vectors, signed wire)", join(ROOT, "tests", "test-s3-client.mjs")],
  ["storage contract, facade and this harness's credentials", join(ROOT, "tests", "test-storage-contract.mjs")],
  ["storage: the exports' key reaches its bucket and nothing else, checked before it is handed over", join(ROOT, "tests", "test-storage-export-key.mjs")],
  ["storage: where a project's backups go (its own storage unless its stack manifest names another), the entry checked as a clone's, the destination opened as a module of its own (10/12/2026)", join(ROOT, "tests", "test-storage-backups.mjs")],
  ["the scheduled cold backup: the complete snapshot kept on the computer, its light copy (no value of the environment, no stored file) sent to the backups' storage, the latest four kept in both and always the last complete one, a refusal that never loses the snapshot, the notice of a session's start (10/12/2026)", join(ROOT, "tests", "test-cold-backup.mjs")],
  ["storage: the site's own key made by the harness, bounded to its bucket, taken back when it fails (19/11/2026)", join(ROOT, "tests", "test-storage-site-key.mjs")],
  ["database contract, facade and every module shipped", join(ROOT, "tests", "test-db-contract.mjs")],
  ["the forge as a clock: every value checked before it lands in a file the forge runs, an unreadable repository never taken for an empty one", join(ROOT, "tests", "test-forge-schedule.mjs")],
  ["the forge as a watch's home: a private repository or none, a file written in one call with its body on the standard input, every value checked before it lands in the automation, the key handed to one step only", join(ROOT, "tests", "test-forge-watch.mjs")],
  ["the forge as the home of a database's weekly export: every value checked before it lands in the automation, its secrets named and no other, read back, its state, its runs, THIS run by hand", join(ROOT, "tests", "test-forge-export.mjs")],
  ["the repository's weekly export of its database, played for real against a database and a storage in memory: everything it imports carried with it, the folder of the day whole or absent, the latest eight kept and nothing else of the place touched, every refusal said in one line and told to the forge, never a secret", join(ROOT, "tests", "test-db-export.mjs")],
  ["the weekly export put in place by the database's facade: the keys before any file, the exports' key checked before it is filed, the files in the project's folder, published by the person, then armed and proved by one export", join(ROOT, "tests", "test-db-export-setup.mjs")],
  ["the load of an export back into a database: what comes back is what was exported, the plan writes nothing, ONE transaction that any failure undoes, the foreign keys taken off and put back so checked, never CASCADE, generated columns never written, sequences past the highest value, the person's triggers silent, never a value on screen", join(ROOT, "tests", "test-db-load.mjs")],
  ["an export put back through the database's facade: the list reads and changes nothing, refused before anything is made, a NEW database made where the project's lives, its schema by the project's own tool pointed at it, loaded and kept, taken back on any failure; the project's database overwritten only on its name, a whole copy of it kept first, which puts it back; never a connection on screen", join(ROOT, "tests", "test-db-export-restore.mjs")],
  ["what the harness reads and writes of a project's automations, wherever its forge keeps them: an organisation's project told without opening the forge, the recette's automation through each forge's module, never over what the person edited, the keys of every forge for the last scan and for /delete-project, and a forge acted on through its facade only", join(ROOT, "tests", "test-forge-project-files.mjs")],
  ["clock contract, facade and every module shipped", join(ROOT, "tests", "test-clock-contract.mjs")],
  ["the forge's schedule as a project's clock: a task registered only once the forge shows it on the default branch, an automation changed by hand never replaced, the repository's secret put by the person, the project's own choice written and taken out", join(ROOT, "tests", "test-clock-forge.mjs")],
  ["the clock's watch: nothing made before the person's word, the key filed before the automation, another clock's watch never replaced, in place means read back at the forge, a forge that could not be read never taken for no watch", join(ROOT, "tests", "test-clock-watch.mjs")],
  ["the clock on its provider: never deployed over an unread clock, registered once read back, code changed only by update and never backwards, read and changed from any machine without erasing anything", join(ROOT, "tests", "test-clock-cloudflare-worker.mjs")],
  ["the clock on a provider that keeps one trigger per job: read back at the provider, a project's secret renewed without a job left on the old value, a silence told from nothing due, the clock's own code carried by each job (a route, a backup, the account's watch, a reminder), each job reading the secrets it declares and no other, and a job's definition played for real", join(ROOT, "tests", "test-clock-scaleway-jobs.mjs")],
  ["the clock's code has a version, and a clock says which one it runs: changing the code, its entry under Node or the command that unpacks it without raising the version fails", join(ROOT, "tests", "test-clock-code-version.mjs")],
  ["the clock's code under Node: its delivery packed in the arguments of a command, the decoder played, one job per run played for real, its exit code and its last line", join(ROOT, "tests", "test-clock-node-run.mjs")],
  ["what the skills make Claude type about the clock: verbs and flags the facade has, nothing of the clock by hand", join(ROOT, "tests", "test-clock-skills.mjs")],
  ["host contract (the site), facade and this harness's credential", join(ROOT, "tests", "test-host-contract.mjs")],
  ["the site at Scaleway: its module, its continuous integration's script, a key that is a pair", join(ROOT, "tests", "test-host-scaleway.mjs")],
  ["a person's site built at Scaleway from the person's machine: the commit's archive, the build task and its own key, the image assembled without Docker, the wait step by step", join(ROOT, "tests", "test-host-scaleway-build.mjs")],
  ["what a host asks of the Next.js configuration (an image's standalone output)", join(ROOT, "tests", "test-next-config.mjs")],
  ["the site's Content-Security-Policy: an enforced base that blocks nothing, a script policy reported only that each block adds to, never over the person's own, never a nonce (15/11/2026)", join(ROOT, "tests", "test-csp.mjs")],
  ["commands run through a shell work in Windows' shell too", join(ROOT, "tests", "test-shell-portable.mjs")],
  ["the folder /bootstrap creates a project in", join(ROOT, "tests", "test-detect-projects-dir.mjs")],
  ["the waiter of a deployment: THIS one, never the latest", join(ROOT, "tests", "test-wait-deploy.mjs")],
  ["values written and read sealed through the repository: every way the forge is not ready, every refusal of a run (lot 7, 5b)", join(ROOT, "tests", "test-sealed.mjs")],
  ["/delete-project aims at THE site, by identifier and space, through the host facade", join(ROOT, "tests", "test-delete-host.mjs")],
  ["/delete-project takes the project's backup, scheduled tasks and reminders off its clock, and nothing of a neighbour", join(ROOT, "tests", "test-delete-clock.mjs")],
  ["/delete-project when a deletion fails: a database still there keeps its backup, its exports and its reminders, and a category where everything failed is failed, never partial (22/12/2026)", join(ROOT, "tests", "test-delete-partial.mjs")],
  ["/delete-project destroys a database where it lives, with the backup copies kept apart (shown first), then the project's space at the provider once empty", join(ROOT, "tests", "test-delete-db.mjs")],
  ["/delete-project on the European stack without a forge: the export's key goes with the database, the sending domain kept unless named and revoked when named, the project's space removed once empty, no contradicting line, nothing said of a repository (18/12/2026)", join(ROOT, "tests", "test-delete-euro.mjs")],
  ["/add-collab's chain: a key limited to the site, the site unlinked, older secrets removed last", join(ROOT, "tests", "test-setup-ci.mjs")],
  ["what a database module brings to the clock", join(ROOT, "tests", "test-db-clock-job.mjs")],
  ["the harness's own PostgreSQL client (RFC 7677 vector, TLS kept, secrets never said)", join(ROOT, "tests", "test-pg-wire.mjs")],
  ["database module: PostgreSQL reached by its connection, and the Scaleway preset", join(ROOT, "tests", "test-db-postgres.mjs")],
  ["database module: Supabase (one password per database, its own certificate authority, the Free plan)", join(ROOT, "tests", "test-db-supabase.mjs")],
  ["the backup by export a database module brings to the clock, its job: the provider's latest backup exported and copied whole into a bucket, one file per run, the copies kept and the ones that go, a run that says what it could not do", join(ROOT, "tests", "test-db-postgres-clock-job.mjs")],
  ["the backup by export, its module: the place of the copies, a bearer and a key bounded to the project, a bucket whose policy names who gets in, a renewal next to the key in service, the copies kept unless the database goes with its backups, then its Project once empty", join(ROOT, "tests", "test-db-postgres-backup.mjs")],
  ["a copy of the backup put back into a NEW database: one pass of the clock on PostgreSQL's image, a link that reads that copy only, a database in a scope of its own whose key reaches nothing else, the project's database never touched, nothing made for a pass that cannot run and all taken back when it wrote nothing", join(ROOT, "tests", "test-db-restore.mjs")],
  ["the backup by export, end to end: the target from the database's facade, the key issued when the clock registers the job, the definition played for real against the provider in memory, a renewal, a dead key mailed with what repairs it, the job removed and its copies kept", join(ROOT, "tests", "test-clock-backup-export.mjs")],
  ["provider seam (a ratchet: mentions only go down)", join(ROOT, "tests", "test-provider-seam.mjs")],
  ["forge contract, facade and every module shipped (a dot kept in a repository's name)", join(ROOT, "tests", "test-forge-contract.mjs")],
  ["dns contract, facade, public DNS and this harness's key (lot 8)", join(ROOT, "tests", "test-dns-contract.mjs")],
  ["dns without a zone host: the domain's zone stays at its registrar, the site on www, the bare domain redirected (20/11/2026)", join(ROOT, "tests", "test-dns-registrar.mjs")],
  ["registrar contract, detection by registration data, facade and this harness's keys (lot 8)", join(ROOT, "tests", "test-registrar-contract.mjs")],
  ["the registrars without an API: each verb by hand, with its procedure, nothing sent (lot 8)", join(ROOT, "tests", "test-registrar-manual.mjs")],
  ["Hostinger's module: its token in its process, four nameservers at most, one record in its zone without touching the others (lot 8)", join(ROOT, "tests", "test-registrar-hostinger.mjs")],
  ["Porkbun's module: its keys in the body, API access domain by domain, one record in its zone (lot 8)", join(ROOT, "tests", "test-registrar-porkbun.mjs")],
  ["LWS's module: success read in its envelope, the key or the address refused, a change processed in the background (lot 8)", join(ROOT, "tests", "test-registrar-lws.mjs")],
  ["Gandi's module: a refused token said with all its causes, a domain held read in its list, one record in its LiveDNS zone (lot 8)", join(ROOT, "tests", "test-registrar-gandi.mjs")],
  ["Namecheap's module: its key in a POST form with this machine's IPv4, the domain split from the account's list, the zone read and never rewritten (lot 8)", join(ROOT, "tests", "test-registrar-namecheap.mjs")],
  ["email contract, the project's sender, the project's key (D1) and this harness's key (lot 8)", join(ROOT, "tests", "test-email-contract.mjs")],
  ["a project that still holds the email account's key is told and offered its own (decision 21, the corrective 3.4.16)", join(ROOT, "tests", "test-email-key.mjs")],
  ["the sender's rules in a project's rule block, the project's own sender only (8g)", join(ROOT, "tests", "test-email-project-rules.mjs")],
  ["email module Resend: domains read on their own, a project's key limited to sending and to its domain, filed and never printed, the records published without a second DMARC (lot 8)", join(ROOT, "tests", "test-email-resend.mjs")],
  ["email module Brevo: every entry of a domain's records, senders, the plan as the account tells it, a project's sending application made, listed without its secret, revoked and renewed, the fallback when its route refuses (lot 8, 22/11/2026)", join(ROOT, "tests", "test-email-brevo.mjs")],
  ["the mail layer a project receives for Brevo, run: a token for many sends, its scope named, asked again before it expires and once on a 401, the key a person made only without the application, no secret ever in an error (22/11/2026)", join(ROOT, "tests", "test-email-brevo-mail.mjs")],
  ["email module Scaleway Transactional Email, the European stack's sender for a project with a domain: its Project's plan chosen once and never changed, a domain read back until it is served, a project's key that only sends (26/11/2026; declared on 02/12/2026, it ran in no chain before)", join(ROOT, "tests", "test-email-scaleway-tem.mjs")],
  ["the admin's production password: chosen by its owner in the masked window, a site born sealed, never generated nor in a file, and only by who may publish (20/11/2026)", join(ROOT, "tests", "test-admin-password.mjs")],
  ["what some skills and setup sheets promise in their own text (3.4.13)", join(ROOT, "tests", "test-skill-texts.mjs")],
  ["what the skills do with the answers fixed after the 3.5.0 beta (16/11/2026)", join(ROOT, "tests", "test-retours-beta-1.mjs")],
  ["the installers of /start-hypervibe-code: the forge's command line from its module (forge.mjs tool), never one written in them; written at blank, nothing launched (lot 7, 7b)", join(ROOT, "tests", "test-setup-clis.mjs")],
  ["the key of a person's own account: the few gestures it makes on their own accounts, and nothing else (an instance of the module of its own)", join(ROOT, "tests", "test-own-account.mjs")],
  ["a project's repository in its registry and its dependency check: the forge contract's neutral kind, at a host of the project's forge (lot 7, 3a, ported to the Enterprise harnesses in 4e-2)", join(ROOT, "tests", "test-repository-kind.mjs")],
  ["the documentation pages name the default services as examples, never as the only ones (decision of 08/10/2026)", join(ROOT, "tests", "test-doc-default-services.mjs")],
  ["forge module GitHub: every verb against a stand-in of its command line, both identities, its shipped automations' rights and duration", join(ROOT, "tests", "test-forge-github.mjs")],
  ["forge module GitLab: every verb against a stand-in of its command line, both identities, the one file GitLab reads that includes the harness's automations, a run started by its inputs, a secret masked and hidden", join(ROOT, "tests", "test-forge-gitlab.mjs")],
  ["forge in the person's harness: /start-hypervibe-code's audit, /bootstrap's repository, the name guard, the manifest (lot 7, step 3)", join(ROOT, "tests", "test-forge-solo.mjs")],
  ["git identity: checked and repaired, never shown", join(ROOT, "tests", "test-git-identity.mjs")],
  ["the vault's sign-in: one folder for every program on Windows, taken over by a copy", join(ROOT, "tests", "test-bw-home.mjs")],
  ["the vault's unlock: one window at a time, none when the vault is already open", join(ROOT, "tests", "test-vault-unlock.mjs")],
  ["the vault's session: 12 hours, then really locked (at the read, scheduled at the unlock, at the start of a session)", join(ROOT, "tests", "test-vault-session.mjs")],
  ["a local payment test run by Claude: a test price checked, both started in the background, never a command to type", join(ROOT, "tests", "test-stripe-local-test.mjs")],
  ["the SEO a project receives: the site's address in one place, robots.txt with its sitemap, a share image drawn by next/og, earlier lines brought up to date (3.4.12)", join(ROOT, "tests", "test-seo-setup.mjs")],
  ["/seo's live checks, and the scores of /seo and /geo on a fixed grid kept in the project (3.4.12)", join(ROOT, "tests", "test-seo-tools.mjs")],
  ["the placeholder images of a fresh project come out of the image optimizer: remotePatterns written, checked on the live home (13/11/2026)", join(ROOT, "tests", "test-image-placeholders.mjs")],
  ["Search Console's opportunities, read once for /gsc and /seo (3.4.12)", join(ROOT, "tests", "test-gsc-opportunities.mjs")],
  ["/delete-project: what the project leaves in its zone, its routed addresses and at its sender, recorded by identifier, shown one by one, deleted only when named (lot 8, D2)", join(ROOT, "tests", "test-delete-zone.mjs")],
  ["/geo: the dated list of AI robots, the robots.txt rules built from it, a page as AI robots receive it, a skill that names no robot (3.4.12)", join(ROOT, "tests", "test-geo.mjs")],
  ["Hypervibe Enterprise: the former name of the offer is gone, outside a short and justified list (the report of 3.4.19 and 2.5.0)", join(ROOT, "tests", "test-enterprise-name.mjs")],
  ["a site still linked to its repository is read, never cut, by the host's facade: what the link does, and nothing to do for a host that links none (the report of 2.5.0)", join(ROOT, "tests", "test-repository-links.mjs")],
  ["an address from outside still read by a pattern on its raw text, or followed as it came, found in a project for /security, and repaired on a yes (the report of 3.4.19)", join(ROOT, "tests", "test-redirect-filter.mjs")],
  ["the update says where the plugin lives: no backup promised in Claude Desktop's registry, /reload-plugins, the version that runs (the report of 3.4.21)", join(ROOT, "tests", "test-update-place.mjs")],
  ["the update installs only an archive signed by the author, checked with the key the running copy carries (18/12/2026)", join(ROOT, "tests", "test-update-signature.mjs")],
  ["the updates that install themselves: only with the person's yes, only signed, only over an uploaded archive, never waited for", join(ROOT, "tests", "test-auto-update.mjs")],
  ["the update refuses a step back unless asked, takes --plugin-dir only for the recettes, and verify says what changed since the installation (21/12/2026)", join(ROOT, "tests", "test-update-guards.mjs")],
  ["the plugin under its new name: the update installs only an archive of its own name, the manifests declare the rename (3.5.0), and the decision of the last version before it (3.4.39)", join(ROOT, "tests", "test-update-manual.mjs")],
  ["how this copy was installed (cache/<marketplace>/<plugin>/<version> included), and the plugin of the former name still installed next to it (22/12/2026)", join(ROOT, "tests", "test-update-install-mode.mjs")],
  ["the limit on sign-in attempts in authorize(), never in the API route: a refusal reaches the form, the button always comes back, two steps never counted twice; the projects of 3.4.22 repaired where their files are the templates' own, word for word (the report of 3.4.23)", join(ROOT, "tests", "test-login-limit.mjs")],
  ["the scripts the published update skill calls still exist (relays to this version)", join(ROOT, "tests", "test-update-relays.mjs")],
  ["the page of a key: its whole address reaches the browser (never cut by cmd), and the screenshot to send when it looks different (report of the 3.4.29 / 2.5.8 corrective)", join(ROOT, "tests", "test-key-pages.mjs")],
  ["the account key's page with every line already ticked, composed from the modules only when every line has its key (report of the 3.4.29 / 2.5.8 corrective)", join(ROOT, "tests", "test-key-page-fill.mjs")],
  ["/delete-project takes the project's entry out of the workspace's preview configuration, and only it (B5, 06/11/2026)", join(ROOT, "tests", "test-delete-preview-entry.mjs")],
  ["/start-hypervibe-code tells the training space that the installation succeeded, with its code only and only when the check is ready; Brevo the email service proposed first (3.4.35)", join(ROOT, "tests", "test-start-report-install.mjs")],
  ["the account key a provider makes itself once the person signs in (make-key.mjs; declared on 30/11/2026, it ran in no chain before)", join(ROOT, "tests", "test-scaleway-make-key.mjs")],
  ["a clock's alert key bounded to sending, behind a flag that is off until the bench (lot B1 Enterprise)", join(ROOT, "tests", "test-alert-key-bounded.mjs")],
  ["the Forgejo module of the forge, verb by verb against a stand-in for an instance (declared on 03/12/2026: it ran in no chain)", join(ROOT, "tests", "test-forge-forgejo.mjs")],
  ["the contact form's anti-robot check: the server's verification and each sender's router, with fakes only (declared on 03/12/2026: it ran in no chain)", join(ROOT, "tests", "test-human-check.mjs")],
  ["without internet, the vault's window says so and never counts a try (declared on 03/12/2026: it ran in no chain)", join(ROOT, "tests", "test-vault-offline.mjs")],
  ["a key granted since the last sync is found: an absent key, the list of the keys and every unlock sync the vault's local copy first", join(ROOT, "tests", "test-vault-sync.mjs")],
];

/** One suite, in a temporary folder of its own that goes when the suite ends: what the recettes
 *  write (fixtures, fake projects, fake homes) never piles up on the machine, run after run. A
 *  folder the system still holds is left where it is: never a suite's failure. */
// The vault's tool never runs during a recette (_no-real-vault.mjs): every Node process of a suite
// loads the guard, which refuses a launch of `bw` without reaching anything and writes it down, and
// the suite that tried fails, named. (Node 20 and later: before, --import in NODE_OPTIONS is unknown.)
const GUARD = Number(process.versions.node.split(".")[0]) >= 20 ? pathToFileURL(join(ROOT, "tests", "_no-real-vault.mjs")).href : null;
const guardEnv = (log) => (GUARD ? { NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${GUARD}`].filter(Boolean).join(" "), HV_RECETTE_VAULT_LOG: log } : {});
/** What a suite's guard wrote down, said as a failure, or null. */
function vaultNote(log) {
  if (!guardExists(log)) return null;
  const who = [...new Set(guardRead(log, "utf8").trim().split("\n").map((l) => JSON.parse(l).script))].join(", ");
  return `\nECHEC : cette recette a lance l'outil d'un coffre (bw, op), refuse sans rien atteindre : ${who}. Une recette ne l'ouvre jamais : lui donner un dossier personnel a elle, ou un faux coffre.\n`;
}

function runSuite(script) {
  const work = mkdtempSync(join(tmpdir(), "hv-recette-"));
  const log = join(work, "bw.log");
  let out;
  let error = null;
  try {
    // HYPERVIBE_STACK_HOME too (R7, revue finale 7.13): a suite that resolves a capability without its
    // own never reads the machine's manifest (~/.hypervibe/stack.json), which could choose a real vault.
    out = execFileSync(process.execPath, [script], { encoding: "utf8", env: { ...process.env, TEMP: work, TMP: work, TMPDIR: work, HYPERVIBE_STACK_HOME: work, ...guardEnv(log) } });
  } catch (e) {
    error = e;
  }
  try {
    const note = vaultNote(log);
    if (note && error) error.stdout = `${error.stdout ?? ""}${note}`;
    if (note && !error) error = Object.assign(new Error("vault"), { stdout: `${out}${note}`, stderr: "" });
    if (error) throw error;
    return out;
  } finally {
    try {
      rmSync(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    } catch {
      // Left where it is.
    }
  }
}

let failed = 0;
for (const [nom, script] of SUITES) {
  process.stdout.write(`\n=== ${nom} ===\n`);
  try {
    const out = runSuite(script);
    // Only the tail matters when everything passes.
    const lignes = out.trimEnd().split("\n");
    process.stdout.write(lignes.slice(-2).join("\n") + "\n");
  } catch (e) {
    failed += 1;
    process.stdout.write((e.stdout ?? "") + (e.stderr ?? "") + "\n");
  }
}

if (failed) {
  console.error(`\n${failed} suite(s) en echec`);
  process.exit(1);
}
console.log("\nToutes les recettes passent.");
