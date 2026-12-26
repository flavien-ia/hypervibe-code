> This file is kept by the AI. Do not edit it by hand: ask Claude for the change inside the harness.

# Harness manifest

What this harness is, the tools it touches with the rights it gives itself, and what it never does. Headings and columns are fixed: the harness controls read them, and a hand edit is reported.

## Identity

The identifier is also the plugin name.

| Field | Value |
|---|---|
| Identifier | hypervibe-code |
| Name | Hypervibe Code |
| Language | en |

## Tools

The tools the harness touches, the right it gives itself on each and the way it goes through. A read-only tool is never written: guarded hosts and commands are what the ceiling guard watches. An access through the vault names its item, never its value.

| Tool | Right | Way | Access | Vault item | Guarded hosts | Guarded commands |
|---|---|---|---|---|---|---|
| 1password | ecriture | cli | compte | - | - | op |
| bitwarden | ecriture | cli | compte | - | - | bw |
| brevo | ecriture | api | coffre | BREVO | api.brevo.com | - |
| cloudflare | ecriture | api | coffre | CLOUDFLARE | api.cloudflare.com | - |
| forgejo | ecriture | api | coffre | FORGEJO | - | - |
| gandi | ecriture | api | coffre | GANDI | api.gandi.net | - |
| github | ecriture | cli | compte | - | - | gh |
| gitlab | ecriture | cli | compte | - | - | glab |
| google-search-console | ecriture | api | coffre | GSC_SERVICE_ACCOUNT | www.googleapis.com | - |
| hostinger | ecriture | api | coffre | HOSTINGER | developers.hostinger.com | - |
| lws | ecriture | api | coffre | LWS | api.lws.net | - |
| namecheap | ecriture | api | coffre | NAMECHEAP | api.namecheap.com | - |
| neon | ecriture | api | coffre | NEON | console.neon.tech | - |
| openrouter | ecriture | api | coffre | OPENROUTER | openrouter.ai | - |
| ovh | ecriture | api | coffre | OVH | eu.api.ovh.com, api.ovh.com | - |
| ovhcloud | ecriture | api | coffre | OVHCLOUD | *.io.cloud.ovh.net | - |
| pagespeed | lecture | api | coffre | PAGESPEED | www.googleapis.com | - |
| porkbun | ecriture | api | coffre | PORKBUN | api.porkbun.com | - |
| project-database | ecriture | sql | projet | - | - | run-sql.mjs |
| resend | ecriture | api | coffre | RESEND | api.resend.com | - |
| scaleway | ecriture | api | coffre | SCALEWAY | api.scaleway.com, api.scaleway.ai | - |
| stripe | ecriture | cli | compte | - | - | stripe |
| supabase | ecriture | api | coffre | SUPABASE | api.supabase.com | - |
| vercel | ecriture | api | compte | - | api.vercel.com | vercel |

## Forbidden

What the harness never does, even if an access allowed it. Each row has its guard.

| Forbidden | Hook | Target | Pattern | Response |
|---|---|---|---|---|
| Stage every file at once (git add -A, git add .) | guard-bash | commande | - | bloquer |
| Read a secret of the vault so that its value stays on the screen | guard-bash | commande | - | bloquer |
| Push to a remote repository | guard-bash | commande | - | demander |
| Deploy a site straight to production | guard-bash | commande | - | demander |
| Deploy a worker, also through one of the plugin's own scripts | guard-bash | commande | - | demander |
| Push a database schema | guard-bash | commande | - | demander |
| Delete something at a provider (a site, a database, a bucket, a worker, a sending key), by its command line or a direct call | guard-bash | commande | - | demander |
| Change a domain at its registrar (its nameservers or its records) | guard-bash | commande | - | demander |
| Reset a repository hard (git reset --hard) | guard-bash | commande | - | demander |
| Let a checkout's versioned git hooks run | guard-bash | commande | - | demander |
| Merge into the main branch or run a deployment again on the forge | guard-bash | commande | - | demander |
| Delete, rename, create, publish or transfer a repository, or remove a release, a secret or an access on the forge | guard-bash | commande | - | demander |
| Run a command line the guard cannot read to the end | guard-bash | commande | - | demander |
| Run destructive SQL on a database (DROP, TRUNCATE) | guard-bash | commande | - | bloquer |
| Push past the checks that run before a push (skipping them, or changing the folder of git hooks for that push) | guard-bash | commande | - | bloquer |
| Set git's author address to something that is not an email address | guard-bash | commande | - | bloquer |
| Overwrite something at a provider by a direct call (a project's settings, a DNS record, a key in service) | guard-bash | commande | - | demander |
| Call Brevo's sending applications directly (a read there shows every project's sending secret) | guard-bash | commande | - | demander |
| Revoke a sending domain at the email provider (every mail from that domain stops) | guard-bash | commande | - | demander |
| Accept that a project holds a sending key that opens the email provider's whole account | guard-bash | commande | - | demander |
| Remove a domain's DNS records, its zone or a rule that routes its mail | guard-bash | commande | - | demander |
| Put a database's backup or export back (into a new database billed at the provider, or over the project's database) | guard-bash | commande | - | demander |
| Take a site or a database out of service, renew a database's password, or unlink a site from its repository | guard-bash | commande | - | demander |
| Keep a site running all the time at a monthly cost | guard-bash | commande | - | demander |
| Archive a repository, delete one of its branches, or change a person's role on the forge | guard-bash | commande | - | demander |
| Let git sign in to the forge with the key of the person's account in the vault | guard-bash | commande | - | demander |
| Change what a project's clock runs (a task added, removed, paused or woken, or the secret its tasks present) | guard-bash | commande | - | demander |
| Let a module of the person's own run on this computer, or take that approval back | guard-bash | commande | - | demander |
| Put a watch on the clock, or change who hears it (a repository, a key that reads the clock, an automation) | guard-bash | commande | - | demander |
