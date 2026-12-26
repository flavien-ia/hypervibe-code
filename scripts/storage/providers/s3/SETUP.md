# S3-compatible storage (OVHcloud, Scaleway, MinIO…)

Read by the storage skills when `storage.mjs status` names the provider `s3`, or when an answer of the storage facade points at an anchor of this file (`procedure`). The skill that sent you here defines `$STORAGE` (the storage facade) and `$LAUNCH` (the window launcher); use them as they are. Speak to the person in their language, in plain words.

## What is particular to this storage

- **One module, several providers.** Everything goes through the S3 API itself: creating, listing and deleting buckets, their CORS, their access policy, their objects. A **preset** names a known provider (`ovh`, `scaleway`), with its endpoints and its regions; a machine can also describe another provider (MinIO, a provider without a preset) by its endpoint.
- **Residency is a region.** Each region has its own endpoint (`https://s3.gra.io.cloud.ovh.net`, `https://s3.fr-par.scw.cloud`…), and every call signs for that region. The facade always passes the residency: never guess it from an address.
- **The management credential is a pair of account keys** (an access key id and a secret), with the right to create and delete buckets. It is not the pair the project's code uses, which is scoped to its bucket (`#s3-keys`). It lives in the vault under the item of its provider, one item per account, so that two accounts never overwrite each other: `SCALEWAY` (fields `access_key_id`, `secret_access_key`, and `application_id`, the ID of the application that bears the key, which is not a secret), `OVHCLOUD` (fields `s3_access_key_id` and `s3_secret_access_key`; other OVHcloud accesses join the same item as fields of their own), or `S3_STORAGE` for a provider described by its endpoint (fields `access_key_id` and `secret_access_key`).
- **Bucket names are shared by all the provider's customers.** A name already taken by someone else is refused: choose another one.
- **Usage and limits are not published through the S3 API**: the quotas only count the buckets; the storage used is in the provider's console.

## Before you start {#prepare}

What the person needs before the first bucket, said once, before anything is created (`/start-hypervibe-code` reads it for the stack's list).

- **Account**: at Scaleway, an account at `console.scaleway.com` (sign-up creates an organisation and a first Project); at OVHcloud, a customer account with a Public Cloud project. The same account as the stack's other services at that provider, when it has some.
- **Payment**: Scaleway refuses every bucket until a payment method is registered (**Add billing information**, a step for the person alone); nothing to prepay. OVHcloud makes a new customer buy a starting credit of 100 EUR excluding VAT with the first Public Cloud project (`#account-ready`).
- **Cost** (checked 2026-09-19, https://www.scaleway.com/en/pricing/): at Scaleway, no free plan, billed by use: about 0.015 EUR per gigabyte and per month (0.00002 EUR per gigabyte-hour, a started hour is due), requests and incoming traffic included, 75 GB of outgoing traffic free each month. A site's files usually cost a few cents a month. To read again on the provider's page before a large volume.
- **Time**: the account's key is made once for everything the stack does at that provider, about ten minutes in its console (`#rights`). Each project then gets a key of its own, limited to its bucket: in a person's harness the harness makes it, with nothing to click (`#scaleway-project-key`).

## The account's key and every right it needs, at once {#rights}

The key is made ONCE, for everything the stack does with this account: `node "$PLUGIN_DIR/scripts/stack/account-keys.mjs" --no-project --item SCALEWAY` (or `--item` the item `requirements` names) lists every permission set, each module's together (`rights`), and who needs which (`from`). Never make the key with one module's sets only: the next module would send the person back to the console. `status` of each facade then READS what the key may do at the provider: `missing` names the sets to add, `untried` what could not be read.

At Scaleway (the console's labels are those of `#scaleway`, walked for real on 19 and 23/09/2026; the sets of the site and the processes were read in Scaleway's API on 30/09/2026; the product **Serverless Jobs** and its set `ServerlessJobsFullAccess`: to read again on an account):

1. **The account and its application**: `#scaleway`, steps 1 and 2 (a payment method registered, an application named `hypervibe`, its **ID** kept).
2. **Its rights on the resources.** IAM, tab **Policies** → **+ Create policy**: **Name** `hypervibe-ressources`, a description; **Assign policy to principal**: **Principal type** **Applications**, then `hypervibe`; **Rule #1**, step **Select permission sets**: category **Resource management**, then for each product tick the sets of the list that belong to it: **Object Storage** (`ObjectStorageFullAccess`, `ObjectStorageBucketPolicyFullAccess`), **Serverless SQL** (`ServerlessSQLDatabaseFullAccess`), **Serverless Containers** (`ContainersFullAccess`), **Container Registry** (`ContainerRegistryFullAccess`), **Secret Manager** (`SecretManagerFullAccess`), **Serverless Jobs** (`ServerlessJobsFullAccess`), **Generative APIs** (`GenerativeApisModelAccess`: the AI of the site and of its agents), **Messaging and Queuing** (`MessagingAndQueuingFullAccess`: the queue that wakes an agent on call) → **Next**; step **Select scope**: **All Projects** (the harness gives each project a Scaleway Project of its own, which does not exist yet) → **Next**; no condition → **Confirm rule** → **Create Policy**. Only the sets the list names: a stack that keeps only its files here has the two of Object Storage, and **Specific Projects** (the Project of the buckets) is then enough.
3. **Its rights on the organisation**, only when the list names `IAMManager` or `ProjectManager`. **+ Create policy**: **Name** `hypervibe-organisation`; principal **Applications** → `hypervibe`; **Rule #1**: category **Organization management**, product **IAM** → tick **IAMManager**, product **Project** → tick **ProjectManager** → **Next**; the only scope offered is **Organization-level** → **Next** → no condition → **Confirm rule** → **Create Policy**. Say it plainly to the person: `IAMManager` lets this key make keys for any application of the organisation, so it is worth an administrator's key; it lives in their vault and nowhere else.
4. **The key and the vault**: `#scaleway`, steps 4 and 5 (bearer **An application**, `hypervibe`; **Yes, set up preferred Project**; the three values through the window). The window asks, in this order: the access key (it starts with `SCW`), the secret key, both masked, then the application's ID, in clear, which the person may leave empty (Enter): the harness then reads it from the key at Scaleway.
5. **The check**: run the gesture's `status` again (`missing` and `untried` empty). A set added later to an existing policy applies at once: nothing changes in the vault.

A key that already exists gains a missing set the same way: IAM, tab **Policies**, the policy, its rule, the set ticked. Policies made earlier for one module (`hypervibe-stockage`, `hypervibe-bases`, `hypervibe-sauvegardes`) stay valid: add what is missing, never replace one.

At OVHcloud and at a provider described by its endpoint: `#s3-keys`.

## Choosing this provider {#choose}

Only when the person says they use this provider, or when the stack this machine chose names it (`/start-hypervibe-code`): never offer it on your own.

What it takes to start, as seen on 19/09/2026: at **Scaleway**, a payment method and nothing to prepay (`#scaleway`, step 1); at **OVHcloud**, a person without a Public Cloud project yet must buy a starting credit of 100 EUR excluding VAT (`#account-ready`). Tell the person before they open an account.

**For a project** (a preset only), the facade writes the choice into the project's `.hypervibe/stack.json`:

```bash
node "$STORAGE" use s3 --preset ovh --project-dir "<PROJECT_ROOT>"
node "$STORAGE" use s3 --preset scaleway --project-dir "<PROJECT_ROOT>"
```

**For a provider without a preset** (MinIO, a private cloud), the endpoint goes in the **machine's** manifest, `~/.hypervibe/stack.json`, never in a project's: a project's manifest arrives with a clone, and an endpoint written there would send the organisation's signed requests wherever the repository says. The person (or the organisation's administrator) adds, by hand:

```json
{ "storage": { "provider": "s3", "displayName": "MinIO", "endpoint": "https://minio.example.eu", "region": "eu-west-1", "eu": true, "pathStyle": true } }
```

or, with several regions, a `residencies` list of `{ "id", "label", "eu", "region", "endpoint" }`.

**Only some regions of a preset.** Listing asks every region of the preset. When the account uses only some of them (a region the provider opens on request, or one the keys are refused in), say which: for a project, `node "$STORAGE" use s3 --preset ovh --regions gra,sbg --project-dir "<PROJECT_ROOT>"`; for the whole machine, `"regions": ["gra", "sbg"]` next to the preset in `~/.hypervibe/stack.json`. Listing then stays within them, a bucket kept in a region left out is not taken for one of theirs, and an unknown region is refused.

## Before the first bucket {#account-ready}

A new account can refuse its first bucket with `TooManyBuckets`: its bucket quota stays at zero until it may order resources. The facade then answers "not set up yet" (code 7) with this section, and nothing was created.

- **Scaleway** (seen for real on a new account, 19/09/2026): register a payment method (**Add billing information**, the banner at the top of the console, a step for the person alone), as in `#scaleway`, step 1. The organisation dashboard lists what else is pending (an identity check, a second factor); the quotas are under **Management & Governance** → **Quotas**.
- **OVHcloud** (seen for real on a new account, 19/09/2026): Object Storage lives in a **Public Cloud** project, and a new account cannot create its first project without buying a starting credit, even with a bank card registered. The creation form (**Public Cloud** → **Créer un projet Public Cloud**) ends on a third step, "Confirmation de votre moyen de paiement", whose only way on is **Créditer et créer mon projet**: an order of 100 EUR excluding VAT of "Cloud Credit Provisionning", in credits that cannot be refunded and are lost after 13 months. Say so to the person before they start, and let them decide: never click it for them, and an unpaid order simply expires.

  The API says the same (checked the same day with a key that has no right to pay, by pricing a temporary cart without ordering: `GET /order/cart/{id}/checkout`): the standard plan `project.2018` costs 0 EUR, but OVHcloud adds the 100 EUR HT of credit to the cart by itself. The way around it that OVHcloud documents is its **discovery mode**: a first project created WITHOUT a payment method is born in discovery mode (products can be browsed, no resource created), and activating it later ("Activate project" on its page, which registers a payment method) gives a free trial credit, valid a month, to a customer who never had a Public Cloud project. The API lists the plan `project.discovery` at 0 EUR, but refuses it to an account that "already has project", which a pending order counts as. Such an order cannot be cancelled from the interface (its menu only offers to follow it, show it, or show its invoice), and OVHcloud's help centre answers that an unpaid order simply expires by itself, two weeks after it was placed. **Not walked through for real yet**: so advise a new OVHcloud customer to create their first Public Cloud project BEFORE registering any payment method.

Then run the same command again.

## Scaleway, step by step {#scaleway}

Walked through for real on 19/09/2026, screen by screen, then checked by a full live test on the account it produced (29 checks out of 29: a bucket created in Paris, its CORS, objects written and read back, public reading through the access policy below, a backup, the destruction). Guide the person in their language: they click, and you never see a key.

**1. The account.** Sign-up at `console.scaleway.com` creates an organisation and a first project, which the person names (the project shares the organisation's ID). Until a payment method is registered, the console shows "Register a payment method to order resources" and every bucket is refused (`TooManyBuckets`, `#account-ready`): **Add billing information** is a step for the person alone, never typed by you. The organisation's dashboard also lists an identity check and a second factor: recommend both. What it costs, as published on 19/09/2026: storage by the gigabyte-hour, and a started hour is due (a few kilobytes kept a minute cost one gigabyte-hour, about 0.00002 EUR); requests and incoming traffic included; 75 GB of outgoing traffic free each month.

**2. An application of its own.** The key goes to an application, not to the person: a person's key carries all of that person's rights. Left menu **Management & Governance** → **IAM**, tab **Applications** → **+ Create an application**:
- **Name**: `hypervibe` (the console suggests a random name: replace it);
- **Description**: what it is for, for instance "Hypervibe harness: object storage";
- **Attach a policy (optional)**: leave it empty, the policy comes next;
- **Create application**.

Open the application: its page has three tabs (**Overview**, **Groups & Policies**, **API keys**), and **Overview** shows its **ID** under "Application information", with a copy button. Deleting an application deletes its keys with it and leaves its policy without a principal (seen for real on 20/09/2026: `status` then answers `signedIn: false`, every region refusing the key). To repair: create the application again with the policy of step 3 chosen under **Attach a policy** (the console offers the orphaned one), generate a key (step 4) and file the three values again (step 5): a new application has a new ID. The person keeps it for step 5. Scaleway lets into a bucket that has an access policy only the principals the policy names, so the harness names this application in every policy it writes (`#public-access`).

**3. Its rights.** When the key serves more than the storage (the stack's site, its database or its clock live at this provider too), make the two policies of `#rights` instead of this one: every right at once, on **All Projects**. For the storage alone: IAM, tab **Policies** → **+ Create policy**:
- **Name** `hypervibe-stockage`, and a description;
- **Assign policy to principal**: principal type **Applications**, then the application `hypervibe`;
- **Rule #1**, step **Select permission sets**: category **Resource management**, product **Object Storage**, tick **ObjectStorageFullAccess** and **ObjectStorageBucketPolicyFullAccess** (bucket policies are a permission set of their own, and the harness writes one to open a bucket to the public) → **Next**;
- step **Select scope**: **Specific Projects**, the project that will hold the buckets → **Next**;
- step **Add conditions (optional)**: none → **Confirm rule**;
- **Create Policy**.

**4. The key.** IAM, tab **API keys** → **+ Generate an API key**. The dialog has two steps, **Generate Key** then **Credentials Usage**:
- **Select API key bearer**: **An application** (not "Myself (IAM user)", the default), then `hypervibe`;
- **API key description**: for instance "Hypervibe - storage";
- **API key expiration**: the longest the organisation allows, **1 year** on a new one, so the key will have to be renewed (step 7); no expiry when its owner removed the cap (`#key-life`);
- **Will this API key be used for Object Storage?**: **Yes, set up preferred Project** (the default is "No, skip for now"), then the project of step 3: buckets are created in it;
- **Generate API key**: the person clicks it themselves, and you do not look at the screen from then on. **Credentials Usage** shows the access key (it starts with `SCW`) and the secret key, the secret only this once: the page stays open until step 5 is done.

**5. Into the vault.** Before opening the window, tell the person what it will ask, in this order, and wait for their answer: the access key and the secret key, both masked, then the application's ID (step 2), in clear, which they may leave empty (Enter): the harness then reads it from the key at Scaleway. Then:

```bash
node "$LAUNCH" add --lang <LANG> --name SCALEWAY --service Scaleway \
  --fields "access_key_id:secret,secret_access_key:secret,application_id:text?"
```

The window files them without them going through the conversation. Check afterwards by exit codes only (`vault.mjs get SCALEWAY <field>`, its output thrown away), never by reading a value.

**6. The check.** `node "$STORAGE" status --project-dir "<PROJECT_ROOT>"` answers `signedIn: true`. A first bucket refused with `TooManyBuckets` means the payment method is missing (`#account-ready`).

**7. When the key expires** (an organisation that caps the life of its keys, `#key-life`). Generate a new one for the same application as in step 4, file only its two values with the window (the vault keeps the application's ID):

```bash
node "$LAUNCH" add --lang <LANG> --name SCALEWAY --service Scaleway \
  --fields "access_key_id:secret,secret_access_key:secret"
```

check with `status`, then delete the old key in IAM, tab **API keys**.

## Scaleway: how long a key lives {#key-life}

An organisation may cap the life of its API keys: its security settings, `max_api_key_expiration_duration`. **A new organisation has a cap of a year** (seen on 23/09/2026 on an organisation created four days before, whose owner had set nothing), and then refuses any key asked without an expiry, or beyond the cap. The keys the harness makes itself (`#scaleway-project-key`, `#organisation-project-access`) follow that setting, read each time: a day under the cap, or no expiry without one. Their date goes on the clock, which emails a reminder 30, 14, 7, 3 and 1 day(s) before; on that day, whatever uses the key stops (a site no longer reads its files).

The owner can remove the cap: Settings, **Organization security**, section **Credential limitations**, **Set up API keys duration**, remove the limitation. It is a security setting of their account, for every future key of the organisation, theirs included: their decision, never the harness's. Keys that exist keep their date.

## Scaleway: a project's own key {#scaleway-project-key}

The key the site's code uses, limited to the project's bucket.

**In a person's harness, the harness makes it** (decided on 19/11/2026): `node "$STORAGE" credentials <bucket> --residency <residency> --project-dir "<PROJECT_ROOT>"` does, through the provider's account API, what the six steps below do by hand, and the person clicks nothing. It makes an application named `hypervibe-<bucket>-site`, gives it the three sets on objects of step 2 on the Project that holds the bucket (the one the account's key prefers), makes its key (the longest life the organisation allows, `#key-life`), names the application in the policy of its bucket and of no other, tries the key on the bucket, and only then writes its two values into the project's `.env`. They are never shown nor returned. What it answers:

- **Code 0**: `written` (the names), `keyExpiresAt` (the day the key ends, or `null`), `existing: true` when the project already held its key (nothing made). `--rotate` makes a new key beside the old one, which keeps working; `--retire-old`, once the site online reads the new one, deletes the older ones.
- **Code 1, `reason: "not-bounded"`**: nothing was made. Another bucket of the same Project (`buckets`) has no access policy, and a bucket without one lets in any key with rights on its Project, this new one included: "limited to its bucket" would be false. Each bucket named gets a policy with `node "$STORAGE" public <that bucket> --residency <its residency> --off --project-dir "<PROJECT_ROOT>"`, which writes the allow-list naming only the application that manages the storage. **Say first what it changes, and let the person decide**: from that moment, whatever else read that bucket on the strength of its rights on the Project alone is refused, until its application is named there with `grant`. A bucket the person does not know is not theirs to close: they ask whoever made it. Then run `credentials` again.
- **Code 1, `reason: "not-reaching"`**: the key made did not reach its bucket (it may live in another Project than the one the account's key prefers); everything made for it was taken back. Make the key by hand, below, with the Project that really holds the bucket.
- **Code 6, `reason: "account-rights"`**: the account's key may not make an application and its key. It takes the set **IAMManager** (`#rights`, step 3), which the key of a whole stack at this provider already has for its site and its database; a stack that keeps only its files here either adds it, or makes the site's key by hand, below. **Code 6 without a reason**: an organisation's harness, where a project's keys come with a scope of their own (`#organisation-project-access`).

Destroying the bucket (`destroy`) removes that application, its keys and its rights with it (`siteKeyRemoved`; `siteKeyLeft` names what could not be, to delete in IAM).

Held by a recette against stand-ins of the provider (`test-storage-site-key.mjs`); **to read again on an account**, not proved for real yet: that a bucket made by the account's key lives in the Project that key prefers; how long a new application's rights take to reach the storage (the key is tried at once, then after 2, 5 and 10 seconds); that a bucket without a policy is reached by a key with rights on its Project (the premise of `not-bounded`); the order of the removal (keys, application, policy).

**By hand** (the six steps, when the harness cannot). Walked through for real on 20/09/2026, then checked on the account it produced (11 checks out of 11): after `grant` the site's key writes, reads back, lists and deletes in its bucket, sends a large file in parts and aborts that upload; the neighbouring bucket refuses it listing, reading and writing; it can neither rewrite its bucket's policy, nor delete its bucket, nor create one, nor list the account's buckets; opening then closing public reading keeps its access; `revoke` cuts it. `grant` and `revoke` take effect at once (0 second measured, both ways).

Scaleway asks for two things, and neither is enough alone: **rights of its own** (IAM, which here only go by project: its conditions do not cover Object Storage, so a key cannot be limited to one bucket that way), **and its name in the bucket's access policy**, which is an allow-list. So every bucket the harness creates there carries a policy from the start, naming only the application that manages the storage, and this procedure names the project's own application in the policy of its bucket, and of no other. Guide the person through it; they click, you never see a key.

1. **Its application.** IAM, tab **Applications** → **+ Create an application**: name `hypervibe-<project>`, a description, **Attach a policy** left empty → **Create application**. Open it: its **Overview** tab shows its **ID**, which the person keeps for step 5.
2. **Its rights, on objects only.** IAM, tab **Policies** → **+ Create policy**: name `hypervibe-<project>`; **Assign policy to principal**: principal type **Applications**, the application of step 1; **Rule #1**: type `Object Storage` in the search box and pick the product, then tick exactly three permission sets, **ObjectStorageObjectsRead**, **ObjectStorageObjectsWrite** and **ObjectStorageObjectsDelete** → **Next**; scope **Specific Projects**, the project that holds the bucket → **Next** → no condition → **Confirm rule** → **Create Policy**. Listing a bucket's objects is part of `ObjectStorageObjectsRead`: never add `ObjectStorageBucketsRead` "for listing" (it shows the names and the settings of every bucket of the project, which a site has no use for), and never a set that manages buckets or their policies.
3. **Its key.** IAM, tab **API keys** → **+ Generate API key**: bearer **An application**, the one of step 1; a description; expiration the longest the organisation allows, **1 year** on a new one, none without a cap (`#key-life`; a shorter one only if the person will renew it: an expired key answers `AccessDenied`, exactly as a key without rights does, and the site stops reading its files that day); "Will this API key be used for Object Storage?" → **Yes, set up preferred Project**, the same project → **Generate API key**, clicked by the person, and you do not look at the screen from then on.
4. **Into the project.** Before opening the window, tell the person what it asks, and wait for their answer: the access key (it starts with `SCW`), then the secret key, both masked. It writes them into the project's `.env` and the hosting, under the names `env-names` returns under `keys`:

   ```bash
   node "$LAUNCH" collect-env --lang <LANG> --project-dir "<PROJECT_ROOT>" \
     --keys "<ACCESS_KEY_NAME>:secret,<SECRET_KEY_NAME>:secret"
   ```
5. **Named in its bucket's policy.** With the application's ID from step 1 (not a secret):

   ```bash
   node "$STORAGE" grant <bucket> --residency <residency> --principal <application ID> --project-dir "<PROJECT_ROOT>"
   ```

   The policy then lets this application read, write, delete and list the objects of this bucket, send a large file in parts and abort such an upload (without that right, an interrupted upload leaves its parts behind, billed and invisible), and nothing else; every other bucket the harness created keeps it out.
6. **The check.** `node "$STORAGE" check --project-dir "<PROJECT_ROOT>"` answers code 0: the key reaches the bucket. A refusal does not say why: an expired key, an application without the rights of step 2 and an application the policy does not name all answer `AccessDenied`. Look at them in that order (IAM, tab **API keys**, shows "Expired"; the application's **Overview** lists its permission sets; `grant` again is harmless).

To withdraw it: `node "$STORAGE" revoke <bucket> --residency <residency> --principal <application ID> --project-dir "<PROJECT_ROOT>"`, which cuts the key at once. Then, in IAM, delete the application (**Overview**, at the bottom, **Delete application**): its keys go with it, and its policy of step 2 is left without a principal, to delete in the tab **Policies** (menu **⋯** of its line → **Delete**).

## The key of the weekly exports {#export-key}

When the project's database keeps nothing that can be restored (Supabase's free plan, for one), an automation of the project's repository exports it every week into a bucket of its own, `<project>-exports`, with a key that reaches that bucket and nothing else: never the site's bucket, whose objects would otherwise be within reach of every run of the repository's automations. The person makes that key in the provider's console, guided step by step. **In an organisation's harness, the administrator does it: a collaborator never does this section.**

The database facade's `export-setup` makes the bucket first, then answers code 7 with this anchor, the bucket's name (`bucket`), whether the application's ID is needed (`principal`) and the vault item the key goes to (`window.item`).

- **Scaleway**: `#scaleway-project-key` steps 1 to 3, with the name `hypervibe-<project>-export`, the same rights on objects only, scoped to the Project that holds the exports bucket, and its key's preferred Project that one. Keep the application's ID (its **Overview** tab): this module names it in the policy of the exports bucket, and of no other, when the key is filed. Every other bucket the harness made keeps it out.
- **OVHcloud**: an S3 user of its own, with a policy that allows it only the exports bucket (console, **S3 users** → the user → **Import policy**). No application ID.
- **A provider described by its endpoint** (MinIO, a private cloud): a key pair limited to the exports bucket by the provider's own means.

Into the vault, through the masked window, under the item `export-setup` named (the access key and the secret key masked, then, at Scaleway only, the application's ID in clear):

```bash
node "$LAUNCH" add --lang <LANG> --name "<window.item>" --service "Storage (<project>, exports)" \
  --fields "access_key_id:secret,secret_access_key:secret,principal:text"
```

(Drop `,principal:text` where `principal` is false.) In an organisation's harness, the administrator then hands it to the project's space of the organisation's vault (`window.space`) through the pipe, and takes the copy in their own vault away once it is filed there (the organisation's vault may be another vault than this machine's): `node "$PLUGIN_DIR/scripts/secret-pipe.mjs" --json --vault "<window.item>" --fields "<window.fields>" | node "$ORG" put-secret "<window.space>" "<window.item>" --stdin && node "$PLUGIN_DIR/scripts/vault/vault.mjs" delete "<window.item>"`.

Then `export-setup` again. It reads the key back and checks it before anything else: it writes, reads back, lists and removes a probe object in the exports bucket, and the site's bucket must refuse it. A key that reaches the site's bucket is never filed in the repository.

**To renew it**: a new key for the same application (or a new user's), filed under the same item in place of the old one (in an organisation's harness, through the pipe again), `export-setup` again, then delete the old key in the console. **To take it away**: at Scaleway, `node "$STORAGE" revoke <project>-exports --residency <residency> --principal <application ID> --project-dir "<PROJECT_ROOT>"` cuts it at once, then delete the application in IAM; elsewhere, delete the key or the user in the console. The next export then fails, and the forge says so. The bucket and its exports stay: they outlive their key.

## An organisation's projects: a scope and two accesses each {#organisation-project-access}

Walked through for real on 20/09/2026 on a Scaleway organisation (22 checks out of 22): two projects given their accesses by the harness, a bucket created with a project's own access, the code's keys reading it without going back to the administrator, the other project's access neither seeing, reading nor destroying it, the organisation's own key kept out of it as well, a rotation, the removal, and the account counted the same before and after (Projects, applications, policies, keys). New accesses answered at once, a removed key was cut within seconds.

In an organisation, each project gets at the provider **a scope of its own**, which holds only its buckets, and **two key bearers**: a MANAGEMENT access bounded to that scope, which the collaborator's harness uses (create the bucket, set it, back it up), and the keys of the project's CODE, limited to objects. One project's keys cannot reach another project's buckets, whatever happens to a collaborator's machine. The administrator asks for them with the harness's own command (`/add-storage`, and the creation of a project); the six values go into the project's space of the organisation's vault, where installing the project picks them up.

**Scaleway: the harness does it**, through Scaleway's account API (`projectAccess`): a Project named `hypervibe-<project>`, two IAM applications, `hypervibe-<project>-manage` (`ObjectStorageFullAccess` and `ObjectStorageBucketPolicyFullAccess`) and `hypervibe-<project>-site` (`ObjectStorageObjectsRead`, `ObjectStorageObjectsWrite`, `ObjectStorageObjectsDelete`), their policies scoped to that Project alone, and a key for each, whose preferred Project is that one: it expires a day before the organisation's cap, a year on a new organisation, and never when its owner removed the cap (`#key-life`). The date comes back as `expiresAt`, and `/add-storage` puts it on the clock, which reminds it. No key is ever shown: the script files them itself. Keys that exist are never read again (a secret is shown once): asking again answers "already in place", and a rotation makes new ones, the older ones staying valid until they are removed. When the collaborator then creates the project's bucket, the facade names the code's bearer in its access policy by itself (`#scaleway-project-key` says why both are needed).

For that, **the organisation's key needs two more permission sets, at the scope of the ORGANISATION**: `IAMManager` (applications, policies and keys) and `ProjectManager` (Projects). A key that can create keys can give itself any right: it is an administrator's key, kept in the administrator's vault only, never on a collaborator's machine, as the organisation's other keys are. To widen it, in the console (the organisation's owner, or a member who manages IAM): IAM, tab **Policies** → **+ Create policy**: name `hypervibe-organisation`, a description; **Assign policy to principal**: principal type **Applications**, the application that bears the organisation's key (`hypervibe`, `#scaleway` step 2); **Rule #1**: category **Organization management** (not "Resource management": a rule holds one category, which is why these rights get a policy of their own), product **IAM** → tick **IAMManager**, product **Project** → tick **ProjectManager** → **Next**; the scope offered is **Organization-level**, the only one for these sets → **Next** → no condition → **Confirm rule** → **Create Policy** (the button stays dimmed while the name is empty). Nothing to file again: the key is the same, its bearer has more rights, at once. An organisation that stops using this can delete that policy: the key is narrow again. `node "$STORAGE" access <project>` then answers with what exists for a project instead of code 6.

**Without that (code 6, `reason: "account-rights"`), or at a provider without such an API: by hand**, once per project, guided in the console. (1) A Project `hypervibe-<project>` (Organization Dashboard, tab **Projects** → **Create Project**). (2) Its management bearer: `#scaleway` steps 2 to 4 with the name `hypervibe-<project>-manage`, the policy scoped to that Project, the key's preferred Project that one. (3) The code's bearer: `#scaleway-project-key` steps 1 to 3 with the name `hypervibe-<project>-site`, same Project. (4) One window for the six values, then into the project's space; tell the person what it asks before opening it, in this order: the management access key and secret key (masked), the management application's ID (clear), the code's access key and secret key (masked), the code's application's ID (clear):

```bash
ITEM=$(node "$PLUGIN_DIR/scripts/secret-pipe.mjs" item-name STORAGE_ACCESS "<project>")
node "$LAUNCH" add --lang <LANG> --name "$ITEM" --service "Storage (<project>)" \
  --fields "S3_ADMIN_ACCESS_KEY_ID:secret,S3_ADMIN_SECRET_ACCESS_KEY:secret,S3_ADMIN_PRINCIPAL:text,S3_ACCESS_KEY_ID:secret,S3_SECRET_ACCESS_KEY:secret,S3_SITE_PRINCIPAL:text"
node "$PLUGIN_DIR/scripts/secret-pipe.mjs" --json --vault "$ITEM" S3_ADMIN_ACCESS_KEY_ID S3_ADMIN_SECRET_ACCESS_KEY S3_ADMIN_PRINCIPAL:text S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY S3_SITE_PRINCIPAL:text \
  | node "$PLUGIN_DIR/scripts/vault/org.mjs" put-secret "Projet - <project>" STORAGE_ACCESS --stdin
node "$PLUGIN_DIR/scripts/vault/vault.mjs" delete "$ITEM"
```

The window files the six values under a name of the project's own, which `item-name` computes (a vault item's name takes letters, digits and `_` only, and a project's name has hyphens, which the window refuses); the pipe then files them in the project's space under `STORAGE_ACCESS`, the item the administrator's harness reads there, and the personal item is removed. Never `move-secret` with `STORAGE_ACCESS` itself: every project's space holds an item of that name, and another project's would be taken for this one.

OVHcloud and a provider described by its endpoint have no scope per project here: the organisation's keys stay with the administrator, who creates the bucket and the project's keys (`#s3-keys`, point 2).

**At the end of a project**: its buckets first (`destroy`, after a backup), then `node "$STORAGE" remove-access <project> --confirm <project>`: its keys, its bearers, their rights, and its Project, which Scaleway only deletes empty (the answer says what was kept, and why). **After a rotation**, once the site runs with the new keys: `remove-access <project> --confirm <project> --old-keys` removes every key but each bearer's newest.

## The account keys {#s3-keys}

Two different pairs, never mixed:

1. **The account keys**: they create, list and delete buckets. Created once, in the provider's console, then filed in the vault by the window, under the provider's item, without going through the conversation:
   - **Scaleway**: follow `#scaleway`, steps 2 to 6, screen by screen (walked through for real).
   - **OVHcloud**: in the **Public Cloud** project, **Object Storage** → **S3 users** → add a user whose role allows Object Storage (`ObjectStore operator`), then generate its S3 credentials and copy them.

     ```bash
     node "$LAUNCH" add --lang <LANG> --name OVHCLOUD --service OVHcloud \
       --fields "s3_access_key_id:secret,s3_secret_access_key:secret"
     ```
   - **A provider described by its endpoint** (MinIO, a private cloud): a key pair with the right to create and delete buckets.

     ```bash
     node "$LAUNCH" add --lang <LANG> --name S3_STORAGE --service "S3 storage" \
       --fields "access_key_id:secret,secret_access_key:secret"
     ```

   `status` then answers `signedIn: true`. A key refused later (expired, revoked, or without the right) answers `signedIn: false` with this section. An expired key is not told apart from the others: the provider answers `AccessDenied` to all three (seen for real at Scaleway on 20/09/2026), so look at the key's expiration first (IAM, tab **API keys**, "Expired").

2. **The project's keys**, used by the site's code (the names `env-names` returns under `keys`): **limited to the project's bucket**.
   - **OVHcloud**: an S3 user of its own, with a policy that allows it only this bucket (console, **S3 users** → the user → **Import policy**, or the read/write access on the bucket's page).
   - **Scaleway**: follow `#scaleway-project-key` (an application of its own, rights on objects only, and `grant` to name it in the policy of its bucket).
   
   Then the window, which writes them into the project's `.env` and the hosting:
   
   ```bash
   node "$LAUNCH" collect-env --lang <LANG> --project-dir "<PROJECT_ROOT>" \
     --keys "<ACCESS_KEY_NAME>:secret,<SECRET_KEY_NAME>:secret"
   ```

Finish with `node "$STORAGE" check --project-dir "<PROJECT_ROOT>"`: code 0 means the keys reach the bucket.

## Opening a bucket to the public {#public-access}

The facade sets an access policy that lets anyone **read** the bucket's objects (never list them, never write). When the provider refuses bucket policies, it answers "not supported" with this section:

- **OVHcloud** makes objects public one by one, with the `public-read` access right: the project's code then sends `ACL: "public-read"` with each upload that must be public (`PutObjectCommand`), or the bucket is made public from the console.
- **Scaleway** accepts bucket policies (checked on a real account, 19/09/2026: an object is then served at `https://<bucket>.s3.<region>.scw.cloud/<key>`, and the managing application keeps its access), but as an allow-list: once a bucket has one, only the principals it names keep access, whatever their rights elsewhere. The harness therefore names the application that manages the storage in every policy it writes (the `application_id` field of the item `SCALEWAY`), keeps the statements someone else wrote, and refuses to open a bucket without that ID rather than lock itself out. A policy written in the console that forgets the application keeps the harness out of the bucket: the organisation's owner can always edit it, in the bucket's settings. The project's own application is named in it by `grant` (`#scaleway-project-key`), and opening or closing the bucket keeps it named. Under this allow-list the harness never deletes a bucket's policy: without one, every key of the provider's project would reach the bucket.

## A domain for production {#custom-domain}

The provider's address (`https://<bucket>.s3.<region>...`) works in production. To serve the files from a domain of the site (`files.<domain>`), put a CDN or a reverse proxy in front of the bucket, following the provider's guide, then push that address as the project's public address.

## Moving a bucket to another residency {#copy-between-residencies}

Not automated yet (`copyBucket`, code 6). The steps: create the twin in the new region (`node "$STORAGE" create <bucket> --residency <region> --twin`, which fails if the name is taken, bucket names being shared: then choose a new one), copy the objects once with two S3 clients, point the project at the new endpoint and region (the `env` verb gives them), check reads and writes, and only then destroy the old bucket after a backup (`destroy`, which asks for the exact name and the backup).
