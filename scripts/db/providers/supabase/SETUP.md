# Supabase

The database module for Supabase: the PostgreSQL database of a Supabase project, created and managed through Supabase's Management API, reached through its pooler. Tried for real on 23/09/2026 on a Free organisation (20 checks out of 20): a project created in Paris in 7 s, reached through `aws-1-eu-west-3.pooler.supabase.com` (PostgreSQL 17.6), refused without Supabase's authority and accepted with it, a value with accents and an atomic batch through the transaction pooler, the session form on the same password, a new password accepted after 6 s and the old one refused after 1 s, found by its name and by its connection, measured, paused in 77 s, destroyed, the account counted the same before and after. The harness speaks to it through its own PostgreSQL client (nothing to install); a project speaks to it through the `pg` driver and the client files this module ships, which carry Supabase's certificate authority (`#tls`).

## What is particular to this provider

- **One database per Supabase project, two active projects per account on the Free plan.** Each project of the harness that keeps its database here uses one of them (`#free-plan`).
- **Paused after a week of low activity.** On the Free plan Supabase pauses a project that shows little activity for 7 days: the site then no longer reads its database until someone restores it (`#pause`).
- **No backup to restore on the Free plan** (`#backups`).
- **One password per database.** Issuing a connection sets a new password, and the one in service dies at once: the harness writes the new connection everywhere in the same gesture (`#renew`).
- **Its own certificate authority.** The pooler's certificate is signed by Supabase, not by a public authority: the harness and the project trust Supabase's, on top of the machine's (`#tls`).
- **No copies.** The four uses the harness builds on cheap copies fall back as for any provider without them (`#copies`).

## Choosing this provider {#choose}

Only when the person says so of their own accord: the default provider is the only one the harness proposes. Before choosing it, say the two things that weigh most on a site left alone: the pause after a week of low activity, and no restorable backup on the Free plan. Then, from the project's folder:

```bash
node "$DB" use supabase --project-dir "<PROJECT_ROOT>"
```

`use` writes the choice in the project's `.hypervibe/stack.json`, which travels with the repository. Then follow `#token`, and run `status` again.

## The access token {#token}

The harness manages the databases with an **access token** of the Supabase account, scoped to ONE organisation: it creates and deletes that organisation's projects and sets their passwords, so it is worth an administrator's key, and lives in the vault only. Walked for real on 23/09/2026, when Supabase had just moved to scoped tokens. Guide the person in their language: they sign in and click, and you never see the token.

1. `https://supabase.com/dashboard/account/tokens` (account menu, **Access Tokens**). Signing in is the person's gesture.
2. **Generate new token**, a panel:
   - **Name** `hypervibe`;
   - **Expires in**: 24 hours, 7 days (marked recommended), 30 days, 90 days or Custom. A scoped token always expires: when it does, the harness can no longer manage the databases (they keep working), and a new one is filed with the same window. Choose the longest the person accepts, and tell them the date;
   - **Resource access**: **Organization**, then the organisation that will hold the databases. The token then sees that one alone, so the harness never has to ask which (`#organisation-choice`);
   - **Permissions**: the **Full access** preset (it creates and deletes projects, sets passwords, reads the pooler);
   - **Review access**, then generate. The token (it starts with `sbp_`) is shown once: from then on you do not look at the screen.

   The panel also offers "Create legacy token": full access to every organisation, never expiring. Not recommended.
3. Before opening the vault's window, tell the person what it asks, and wait for their answer: the token, masked.

   ```bash
   node "$LAUNCH" add --lang <LANG> --name SUPABASE --service Supabase --fields "access_token:secret"
   ```

   `node "$DB" requirements` returns these arguments (`vaultWindow`). Check afterwards by exit codes only, never by reading a value.
4. `node "$DB" status` answers `signedIn: true` and the organisation.

## The key {#key}

Supabase's key is the account's access token: [The access token](#token) says where it is made, and how it goes into the vault.

## Which organisation {#organisation-choice}

A project is created in an organisation of the account. With a single organisation, nothing to do. With several, the harness never picks one: `node "$DB" scope` lists them, the person says which one holds their databases, and

```bash
node "$DB" scope --set <organisation identifier>
```

records it next to the token (an identifier is not a secret: no window opens). An identifier the account does not show is refused.

## Residencies {#residencies}

The harness offers the regions of the European Union: `eu-west-3` (Paris, the default), `eu-central-1` (Frankfurt), `eu-west-1` (Dublin), `eu-north-1` (Stockholm). Supabase has London and Zurich too, outside the Union: not offered. Supabase Pte. Ltd is a Singapore company (`#privacy`).

## The Free plan {#free-plan}

Read on 23/09/2026 (supabase.com/pricing and Supabase's documentation):

- **two active projects** across every organisation where the person is owner or administrator; a paused project does not count. A third creation is refused: pause or delete one, or keep this database elsewhere;
- **500 MB of database**, read-only beyond; **5 GB of outgoing traffic**;
- **paused after a week of low activity** (`#pause`);
- **no backup** to restore or download (`#backups`).

`node "$DB" limits` carries these numbers, dated. The Pro plan (paid) lifts the pause and keeps daily backups: a decision for the person, made in the Supabase console.

## The pause {#pause}

Supabase pauses a Free project that shows little activity for 7 days. A paused project answers nothing: the site shows its errors until someone restores the project, from the Supabase console (the project's page, **Restore**), which takes a few minutes. A project paused for more than a year can no longer be restored, only downloaded. `node "$DB" quotas` says which projects are paused.

Tell the person before they choose this provider, and again when a project is meant to stay online unattended: the harness's default provider has no such pause (its database sleeps when idle and wakes by itself at the next query). The rule the harness writes into the project's CLAUDE.md says the same.

## Backups {#backups}

Supabase keeps no backup the person can restore or download on the Free plan (its documentation, 23/09/2026: backups are "not included"; daily backups start with the Pro plan). The clock cannot make one either: a free clock has 10 ms of CPU and 50 requests a run, far too little to carry a database's data. So the project's repository exports it every week (`/add-backup-db` offers it; the database facade's `export-setup` puts it in place): a scheduled automation of the forge reads the database and puts the export, in the format of `/save-project`, in the project's bucket of exports, where the latest eight stay. Until it is set up for a project, the only copy of the data is `/save-project`, which writes a dated copy wherever the person keeps it. Say it plainly when the database is created.

The export reads with a role of its own, `hv_export`, that the harness makes through Supabase's SQL endpoint: it may log in, its transactions are read-only by default, and it may see the schema `public` and read its tables, those of today and those the site creates later (the default privileges of `postgres`, the role the site creates its tables with). Its password is drawn by the harness and handed to the repository once: the statement that makes the role carries only what PostgreSQL keeps of it (its SCRAM verifier), never the password, which a log of the database's statements could otherwise keep. The repository reaches it through the pooler, in session mode, as `hv_export.<project reference>`, trusting Supabase's authority (`#tls`). A new key is another role next to it (`hv_export_2`...), and the older ones go once the new one is filed.

## Getting data back {#restore}

On the Free plan, from the weekly export: `restore-export` (which `/add-backup-db` offers) puts one back into a new Supabase project by default, or into this database on the person's word, a copy of it as it is kept first (`scripts/db/EXPORT.md#restore`). The Free plan allows two active projects: when the account has no room for a third, pause another project first, or put the export back into this one. An export holds the project's own tables, those `hv_export` reads in the schema `public`: never Supabase's own, so the accounts of Supabase Auth, if the project used it, are not in it. On a paid plan, the Supabase console's **Database** → **Backups** restores a daily backup; that is the person's gesture, and it puts the whole database back to that day.

## When a password changes {#renew}

A Supabase database has one password. Issuing a connection (`deliver`) or renewing it (`renew-password`) sets a new one, and every place that holds the old one loses its database at once. So the harness always writes the new connection everywhere in the same gesture:

- alone: `node "$DB" renew-password <project>` (or `deliver`) writes the project's `.env` and every environment of its hosting; `--targets` is refused. In an organisation's harness both refuse BEFORE setting a new password: they write nothing there. The site online keeps the connection it was deployed with, now dead, until its next deployment: redeploy it right after (both answer `redeploy: "now"`);
- in an organisation: the administrator's delivery puts it in the project's space of the vault, the repository and the hosting in ONE call, then production is redeployed (`#organisation`).

The password never expires by itself: nothing to remind. A new password reaches the pooler a few seconds after it is set (6 s measured on 23/09/2026): a check made at once may be refused, and passes when run again.

## Renewing a password by hand {#password}

Never needed: the harness sets the new password and writes the new connection everywhere in the same gesture, alone with `renew-password`, in an organisation by the administrator's delivery ([When a password changes](#renew)). A password changed in Supabase's dashboard instead leaves the old one in every place that holds it, and each loses its database at once: renew it again through the harness, which writes it everywhere.

## The certificate {#tls}

The pooler presents `*.pooler.supabase.com`, signed by **Supabase Intermediate 2021 CA**, signed by **Supabase Root 2021 CA** (probed on 23/09/2026: the machine's authorities refuse it, `SELF_SIGNED_CERT_IN_CHAIN`; with Supabase's root on top of them, it is accepted). The root is public: Supabase publishes it. The harness ships it (`ca.mjs`, SHA-256 `80:70:25:AD:...:E6:CA:FA`), and `setup-db` writes into the project (on a project whose database exists, a collaborator's included, `node "$DB" wire-client` writes the same, with no key):

- `src/server/db/supabase-tls.ts`: the authority, and the TLS settings;
- `src/server/db/index.ts`: the app's client, which uses them;
- `drizzle.config.ts`: its credentials come from `pgCredentials(env.DATABASE_URL)`, so that `pnpm db:push` checks the server too. When the file does not have the shape `setup-db` expects, it says so (`wire-client`: in `left`): then push with `NODE_EXTRA_CA_CERTS` pointing at a file holding the certificate.

**The root expires on 26/04/2031.** Before that, Supabase will publish another: update `ca.mjs` and the client files together (`_outils/supabase-ca-gen.mjs` of the couture), and the projects with the next `/add-db`.

## No copies {#copies}

As for any provider without cheap copies (decided on 20/09/2026): backups are the export (`#backups`); a collaborator's own database is an empty database of their own, its schema pushed from the repository; a schema change is tried by the drift check before any forced push; a cleaning tried aside is not supported (restore an export into a new database, try it there, then decide).

## An organisation {#organisation}

The administrator creates the project's database and delivers its connection in ONE call (`provision-project.mjs deliver-database-url <project> --space <space> --repo <org>/<repo> --hosting`): a delivery to fewer places would kill the connection the others hold, and the script refuses it. On a database already in service, that delivery kills the connection the site online holds: production is redeployed right after (the administrator's `/add-db` says so before delivering, then does it).

Continuous integration works without copies: the repository's pipeline applies the schema when it publishes, and stops before a change that would remove data (applied by hand, then published again). Two things rest on what Supabase does not give, and the harness does not make them here: a collaborator's own database (`provision-project.mjs ensure-db-copy` answers code 4 with `#copies`; it would be a Supabase project of its own, counting among the two active projects of the Free plan), so a collaborator's machine reads production and its schema pushes are refused, a schema change going through the repository; and a key bounded to one project (`db.mjs access` answers code 6 with this section, `provision-project.mjs mint-db-project-key` code 4).

## A database handed over to an organisation {#transfer}

The harness has no command for it here: Supabase does not move a project by a request that the receiving side accepts, but by a person who belongs to both organisations. As Supabase documents it (read on 08/10/2026), the person who brings the project must own the organisation it is in, and be at least a member of the organisation that receives it; the project must have no active GitHub integration, no role scoped to the project (Team and Enterprise plans) and no log drain. Then:

1. the organisation's administrator invites the person into the organisation's Supabase organisation, as a member;
2. the person opens the project's general settings, and chooses **Transfer Project**, towards that organisation;
3. the administrator finds it there (`node "$DB" find <project>`) and records it in the project's manifest (`node "$DB" record <project> --project-dir <project folder>`), then checks that the site still reads its database.

## Privacy registry {#privacy}

`node "$DB" subprocessor --residency <region> --apply` writes Supabase's entry: Supabase Pte. Ltd, 65 Chulia Street #38-02/03, OCBC Centre, Singapore 049513; the data hosted in the region chosen, in the Union; the transfers covered by the standard contractual clauses of Supabase's data processing addendum (read on 23/09/2026).
