# Cloudflare R2 as the storage

Read by the storage skills when `storage.mjs status` names the provider `r2`, or when an answer of the storage facade points at an anchor of this file (`procedure`). The skill that sent you here defines `$STORAGE` (the storage facade) and `$LAUNCH` (the window launcher); use them as they are. Speak to the person in their language, in plain words.

## What is particular to this storage

- **Residency is a jurisdiction, and jurisdictions are separate namespaces.** `eu` keeps the files in the European Union, strictly; `global` lets Cloudflare place them anywhere, the United States included. The same bucket name can exist in both at once. The facade always passes the residency: never try to guess it from an address.
- **The management token is the Cloudflare account token.** It needs `Account: R2 Storage Edit`, and `Account Analytics Read` for the quotas. It is not the pair of keys the project's code uses (below).
- **The project's S3 keys are created in the dashboard, by a person.** The account token cannot mint them without the right to create API tokens, which the harness never asks for. So `storage.mjs credentials` answers "not supported" with this file's `#s3-keys` section: that is expected, not a failure.
- **The public address has two kinds.** The development address (`pub-<hash>.r2.dev`) works at once, is rate-limited and is meant for development. For production, a custom domain (`#custom-domain`).

## Enable R2 on the account {#enable-r2}

The facade answers code 7 with this anchor when R2 was never enabled on the account. It is free up to 10 GB, but Cloudflare asks for a payment card to open the service (nothing is charged within the free tier). Tell the person:

1. Go to **https://dash.cloudflare.com/**
2. In the left menu: **Storage & Databases** → **R2 Object Storage** → **Overview**
3. Click **"Add R2 subscription to my account"**, enter the card, confirm
4. Click **"Continue to R2"**

Then run `node "$STORAGE" status` again: `storageEnabled` must now be `true`.

## The account's token {#key}

The storage is managed with the Cloudflare account's token, the one the zone and the clock use too: one item in the vault, made once with every line the modules declare (the harness's `scripts/stack/account-keys.mjs` lists them; in an organisation, its administrator makes it). This module's lines, on Cloudflare's token page, each in the block of its scope (an **Account policy** with **Include** · **All accounts**, a **User policy**; the zone's sheet says how to fill a block, `scripts/dns/providers/cloudflare/SETUP.md#token`): **Account · Workers R2 Storage · Edit** (the buckets), **Account · Account Analytics · Read** (what the quotas read) and **User · Memberships · Read** (to list the accounts it reaches). A token that lacks one of them is refused by Cloudflare on that gesture only, in its words: add the missing line to the token in Cloudflare's dashboard (in the block of its scope), never make a second token.

Good to know, to say to the person before the lines: Cloudflare asks for a payment card the first time its file storage (R2) is turned on, even though nothing is charged within the free allowance (`#enable-r2`). That is expected.

## The account {#account}

A Cloudflare token can reach several accounts: a person's own, and an organisation's they were invited to. The harness never takes the first one of the list: when the token sees more than one and the project names none, it stops and lists them. Name the account in the project's environment, `CLOUDFLARE_ACCOUNT_ID=<its identifier>`: the identifier is the 32 characters that follow `dash.cloudflare.com/` in the dashboard's address once that account is open. In an organisation, a project's key is limited to the organisation's account, so it sees that one only.

## The project's S3 keys {#s3-keys}

The code of the project reaches its bucket with a pair of keys scoped to that bucket alone. **In an organisation's harness, the administrator creates them and files them in the project's space: a collaborator never does this section.** Elsewhere, guide the person:

1. Go to **https://dash.cloudflare.com/** → **Storage & Databases** → **R2 Object Storage** → **Overview**
2. In the **"Account details"** box, click **"{} Manage"** (API tokens)
3. Click **"Create account API token"**
4. Name it after the project, choose the permission **"Object Read & Write"**, then **"Apply to specific buckets only"** and select the project's bucket
5. Click **"Create Account API Token"**: Cloudflare shows THREE values, once. Only two go in the window: the **Access Key ID** and the **Secret Access Key**. The first one, the **Token value**, is a Cloudflare API token: it opens nothing on the objects, through S3 or otherwise. Never collect it.

**The two values are typed in the window, never in the conversation.** Ask the facade for the names this project uses (a project created before the storage contract keeps its older names):

```bash
node "$STORAGE" env-names --project-dir "<PROJECT_DIR>"
```

then open the window with the two names it returns under `keys`:

```bash
node "$LAUNCH" collect-env --lang <LANG> --project-dir "<PROJECT_DIR>" \
  --keys "<ACCESS_KEY_NAME>:secret,<SECRET_KEY_NAME>:secret" \
  --url "https://dash.cloudflare.com/?to=/:account/r2/api-tokens"
```

Finish with `node "$STORAGE" check --project-dir "<PROJECT_DIR>"`: code 0 means the keys reach the bucket.

**A key is scoped to a bucket's identity, not to its name.** After a move to another residency (the twin below carries the same name), the old key answers `AccessDenied`: create a new one on the new bucket.

## The key of the weekly exports {#export-key}

When the project's database keeps nothing that can be restored (Supabase's free plan, for one), an automation of the project's repository exports it every week into a bucket of its own, `<project>-exports`, with a key that reaches that bucket and nothing else: never the site's bucket, whose objects would otherwise be within reach of every run of the repository's automations. Cloudflare has no API the harness may use to make that key, so the person makes it, once, guided step by step. **In an organisation's harness, the administrator does it: a collaborator never does this section.**

The database facade's `export-setup` makes the bucket first (the key is limited to it, so it must exist), then answers code 7 with this anchor, the bucket's name (`bucket`) and the vault item the key goes to (`window.item`). Guide the person:

1. Go to **https://dash.cloudflare.com/** → **Storage & Databases** → **R2 Object Storage** → **Overview**
2. In the **"Account details"** box, click **"{} Manage"** (API tokens)
3. Click **"Create account API token"**
4. Name it after the project's exports (`<project> exports`), choose the permission **"Object Read & Write"**, then **"Apply to specific buckets only"** and select the bucket `<project>-exports`, and that one alone
5. Click **"Create Account API Token"**: Cloudflare shows THREE values, once. Only two go in the window: the **Access Key ID** and the **Secret Access Key**. The **Token value** is never collected.

Into the vault, through the masked window, under the item `export-setup` named: the values never go through the conversation.

```bash
node "$LAUNCH" add --lang <LANG> --name "<window.item>" --service "Cloudflare R2 (<project>, exports)" --fields "access_key_id:secret,secret_access_key:secret"
```

In an organisation's harness, the administrator then hands it to the project's space of the organisation's vault (`window.space`), where every administrator finds it, through the pipe, and takes the copy in their own vault away once it is filed there (the organisation's vault may be another vault than this machine's):

```bash
node "$PLUGIN_DIR/scripts/secret-pipe.mjs" --json --vault "<window.item>" --fields "access_key_id:secret,secret_access_key:secret" | node "$PLUGIN_DIR/scripts/vault/org.mjs" put-secret "<window.space>" "<window.item>" --stdin && node "$PLUGIN_DIR/scripts/vault/vault.mjs" delete "<window.item>"
```

Then `export-setup` again. It reads the key back and checks it before anything else: it writes, reads back, lists and removes a probe object in the exports bucket, and the site's bucket must refuse it. A key that reaches the site's bucket is never filed in the repository: make it again, limited to the exports bucket alone.

**To renew it**: make a new one the same way, file it under the same item (the window replaces the old values; in an organisation's harness, through the pipe again), run `export-setup` again, which files the new one in the repository, then delete the old one in the dashboard (**Manage API tokens**, its line, **Delete**). **To take it away**: delete it in the dashboard; the next export fails, and the forge says so. The bucket and its exports stay: they outlive their key.

## An organisation's project: no management access of its own {#organisation-project-access}

At Cloudflare, a token that manages the storage cannot be limited to one project's bucket. Its documentation says so (https://developers.cloudflare.com/r2/api/tokens/, read on 19/11/2026): the permission `Workers R2 Storage Write` is granted on the **account** and "can create, delete, and list buckets, edit bucket configuration, and read, write, and list objects"; only the two object permissions ("Object Read & Write", "Object Read only") can be scoped "to a set of buckets". A management token handed to one project therefore opens **every** bucket of the organisation's account: the other projects' files, and the weekly copies of their databases.

So a collaborator's machine never holds one (decision of 19/11/2026). In an organisation whose files are kept here:

- **the administrator creates the project's bucket and sets it**, with the organisation's own token, from their harness (`/add-storage <project>`: the bucket, its public address or what browser uploads need, its settings filed in the project's space);
- **the project receives its two S3 keys only**, limited to its bucket (`#s3-keys`), and its non-secret settings; `/pull-project-secrets` brings them to the collaborator, whose `/add-storage` then writes the code and connects the keys to the hosting.

Earlier versions had the administrator create a token "Account · Workers R2 Storage · Edit" for each project and file it in the project's space as `CLOUDFLARE_API_TOKEN`, from where it reached each collaborator's `.env`. **To take it back, project by project** (`/add-storage <project>` does it, and the administrator's update of their harness lists the projects concerned):

1. `node "$PLUGIN_DIR/scripts/storage-access.mjs" handed-out "<project>"`: `held` names what the project's space still holds.
2. `node "$PLUGIN_DIR/scripts/storage-access.mjs" take-back "<project>" --confirm "<project>"`: it leaves the project's space (`removed`), read back.
3. **Revoke the token itself, by hand**: it stays valid at Cloudflare until then, and each collaborator's machine may still hold a copy. Open the page, find the token named after the project (the earlier steps named it so), then its menu, **Delete**:

   ```bash
   node "$PLUGIN_DIR/scripts/open-url.mjs" "https://dash.cloudflare.com/profile/api-tokens"
   ```

4. Each collaborator of the project updates their harness (the update skill of the collaborator's harness), then runs `/pull-project-secrets` in the project: the line is taken out of their local files. Nothing else changes for them: the site's two keys, limited to the bucket, are untouched.

A project whose bucket does not exist yet loses nothing: `/add-storage <project>` creates it when the collaborator asks.

## A custom domain for production {#custom-domain}

The development address is rate-limited and Cloudflare advises against it in production. For a site in production, connect a domain (its DNS zone must be on the same Cloudflare account):

1. **https://dash.cloudflare.com/** → **R2 Object Storage** → the bucket → **Settings** → **Custom Domains** → **Connect Domain**
2. Enter a subdomain, for example `files.<the site's domain>`, and confirm the DNS record Cloudflare proposes
3. Wait for the status **Active**, then run `node "$STORAGE" settings <bucket> --residency <residency>`: `publicUrl` now carries the domain and `publicUrlKind` says `custom`. Push that address as the project's public address (the `publicUrl` name that `env-names` returns).

Once the domain answers, the development address can be switched off: `node "$STORAGE" public <bucket> --residency <residency> --off`. Before that, look for the old address in the code **and in the database** (`pub-`): a stored absolute address would break.

## Moving a bucket to another residency {#copy-between-residencies}

Not automated yet (`copyBucket`, code 6). The steps, for a move to `eu`:

1. Create the twin under the same name: `node "$STORAGE" create <bucket> --residency eu --twin --project-dir "<PROJECT_DIR>"`. The old bucket keeps serving.
2. Copy the objects once, old to new, with two S3 clients (source endpoint `https://<account>.r2.cloudflarestorage.com`, destination `https://<account>.eu.r2.cloudflarestorage.com`), with keys valid on both buckets.
3. If the bucket was public: `node "$STORAGE" public <bucket> --residency eu --on`. The development address changes (its hash comes from the bucket's identity): rewrite every stored occurrence of the old one, code and database.
4. New S3 keys on the new bucket (`#s3-keys`), then push the new endpoint and public address.
5. Check that the site reads AND writes on the new bucket. Only then destroy the old one, after a backup: `node "$STORAGE" destroy <bucket> --residency global --confirm <bucket> --backed-up yes --project-dir "<PROJECT_DIR>"`.

## Before you start {#prepare}

What the person needs before the first use, said once, before anything is created (`/start-hypervibe-code` reads it for the stack's list).

- **Account**: the same Cloudflare account as the zone's and the clock's, and the storage service turned on once (`#enable-r2`). Its rights join the account's one token (`#key`).
- **Payment**: Cloudflare asks for a payment card the first time the storage is turned on; nothing is charged within the free allowance.
- **Cost** (checked 2026-05-08, https://developers.cloudflare.com/r2/pricing/): free: 10 GB stored, 1 million writes and 10 million reads a month, downloads free of charge. Beyond that, about 0.015 USD per GB stored and per month.
- **Time**: two minutes to turn the service on. Each project then gets a key of its own, limited to its bucket, made by the person in a guided step (`#s3-keys`).
