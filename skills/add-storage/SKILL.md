---
name: add-storage
description: Add file and image storage to an existing T3 project, in an S3-compatible bucket kept in the European Union by default. Asks upfront what will be stored to infer public/private, sets what browser uploads need, and proposes to build the user-facing layer at the end.
argument-hint: ""
compatibility: "Agent Skills standard (Claude Code or Codex). Requires Node.js; most workflows also use pnpm, git, and project CLIs (the forge's and the hosting provider's)."
---

# Add Storage - file storage for the project

## Communication
- Detect the user's language from the conversation (the user's own messages, anywhere in the session - not just this invocation: a bare slash command like `/bootstrap` carries no language signal by itself). If nothing in the conversation gives a signal, fall back to the OS locale (`node -e "console.log(Intl.DateTimeFormat().resolvedOptions().locale)"`) before defaulting to English. ALWAYS reply in that language for every user-facing message: questions, progress, confirmations, summaries, errors - including any example text quoted in this skill, which is illustrative and must be translated, never sent verbatim.
- Use plain, non-technical business language. Never expose internal script names (*.mjs) or jargon; describe actions in human terms.
- When generating user-facing content for the scaffolded project (UI labels, emails, copy), write it in the user's language too.
- Show progress as a short natural-language checklist (in-progress and done states).

Adds a storage bucket and an S3-compatible upload utility to the project, then proposes to build the user-facing layer (upload field, gallery, download link, etc.) adapted to what the user wants to store.

**Every operation on the storage goes through the storage facade** (`$STORAGE` below). It knows which provider keeps the project's files (today's default, unless the project or the machine chose another), and it carries each bucket's **residency**, where its files live. Never type a provider's own command-line tool in this skill. What belongs to the provider alone (enabling the service, creating the access keys, connecting a domain) is in its setup notes, whose path `status` returns as `setup`: when an answer names a `procedure` or a `productionProcedure`, read that section of the notes and guide the user through it in plain words.

**Another provider, only when the user says so.** Never offer one on your own: the default provider is the only one proposed. If the user says of their own accord that they keep their files elsewhere, `node "$STORAGE" providers` lists the storage modules this machine can use, with their presets. Read the `#choose` section of that module's setup notes (its `setup` in that answer), follow it with the user, then run `status` again. A service that list does not name can be added as a module of the person's own: `/add-module`.

```bash
STORAGE="${CLAUDE_SKILL_DIR}/../../scripts/storage/storage.mjs"
LAUNCH="${CLAUDE_SKILL_DIR}/../../scripts/vault/launch.mjs"
```

Every facade command prints one JSON object. Exit codes: `0` done; `2` or `3` the vault is closed (follow `_ensure-vault`, then run the same command again); `6` the provider cannot do this through the harness (the JSON carries the `procedure` to follow by hand); `7` something is not set up yet (same); `1` anything else (relay the `error`, translated).

---

## Rules of use

- **The source of truth.** For each piece of data, say which tool holds the reference and read it there, never in a copy and never from memory. When that tool cannot be reached, say so and stop instead of answering from elsewhere.
- **A result with its proof.** Announce a result with what proves it: where it was read, when, and the figure or the line itself. Never say that something is done or checked without it.

## Preflight - vault open

The storage is managed with the account key kept in the vault. First make sure the vault is unlocked: follow **`_ensure-vault`**.

---

## Step 0 - Preflight: storage already configured?

**First of all**, invoke `_check-deps storage` to detect whether storage is already in place:

```bash
result=$(node "${CLAUDE_SKILL_DIR}/../../scripts/check-deps.mjs" storage)
storage_ok=$(echo "$result" | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).storage.ok)")
storage_bucket=$(echo "$result" | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).storage.bucket || '(not set)')")
storage_residency=$(echo "$result" | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).storage.residency || 'unknown')")
storage_warning=$(echo "$result" | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).storage.residencyWarning || '')")
```

### If `storage_ok = true` → reconfiguration mode

Storage is already in place (bucket: `$storage_bucket`, residency: `$storage_residency`). Do NOT recreate the S3 client, nor rewrite the upload utility.

**If `$storage_warning` is not empty**, show it first, before the menu, in plain words: the files of this bucket may be stored outside the European Union (or where they live is not recorded), which is not optimal from a GDPR standpoint, and a move to the EU residency is recommended (option 5 below).

Then show the menu:

> ## 📦 File storage is already in place on your project (bucket: **$storage_bucket**)
>
> What do you want to do?
>
> 1. **Switch bucket** (e.g. go from a private bucket to a public bucket with a public address)
> 2. **Regenerate the access keys** (security rotation, or if you fear a leak)
> 3. **Use your own domain for the files** (after connecting it to the bucket)
> 4. **Start over from scratch** (only useful if the storage configuration is broken)
> 5. **Move the files to the European Union** (recommended if not done yet)
> 6. **Something else** - tell me what you want

Wait for the answer, then:

| Choice | Action |
|---|---|
| 1 (switch bucket) | Ask for the new bucket name and public/private. Create it like Step 4 (`create`, then `public` or `cors`), in the default residency. Push the variables `env` gives for it, then the `csp` command (Step 6). Remind that the files of the old bucket are not moved automatically. |
| 2 (key rotation) | `node "$STORAGE" credentials "$storage_bucket" --residency $storage_residency --project-dir "<PROJECT_ROOT>" --rotate`, then read the answer as in Step 8. **Exit `0`**: a new key was made beside the old one, which keeps working (`previousKeys` says how many), so the site online is never cut: push the new values to the hosting (`_push-env-vars`), have the site redeployed (how the project goes online is asked first, `node "${CLAUDE_SKILL_DIR}/../../scripts/host/publish.mjs" --check --project-dir "<PROJECT_ROOT>"`: at `how: "host"` follow its `do`, a push publishes nothing there), check it reads its files, and only then run the same command with `--retire-old` in place of `--rotate` (`retired` says how many old keys were deleted; they are refused from that moment). When `keyExpiresAt` is a date, register the reminder of Step 8 again: it replaces the old date. If the person fears a leak, say that the old key works until `--retire-old`, and do the steps without waiting. **Exit `6`**: the key is made by a person: revoke the old key where it was created, create a new one on the same bucket, type both values in the masked window (Step 8, exit `6`). |
| 3 (own domain) | Guide the user through the `#custom-domain` section of the setup notes, then `node "$STORAGE" env "$storage_bucket" --residency $storage_residency --project-dir "<PROJECT_ROOT>"`: when `publicUrlKind` is `custom`, push the public address variable it gives (`_push-env-vars`), then `node "$STORAGE" csp --project-dir "<PROJECT_ROOT>" --web-dir "<WEB_DIR>"` (Step 6). |
| 4 (start over) | Abort: ask the user to remove the storage variables from the local `.env` (their names: `node "$STORAGE" env-names --project-dir "<PROJECT_ROOT>"`), then re-run. |
| 5 (move to the EU) | Follow the `#copy-between-residencies` section of the setup notes, step by step, with the user. The old bucket is only destroyed at the very end, after a backup, with `destroy` (the facade asks for the exact name and the backup). |
| 6 (something else) | Ask for clarification. Do not run the full flow by default. |

**At the end**, jump directly to the **final summary**.

### If `storage_ok = false` (not configured yet)

Continue normally to Step 1. This is the initial installation flow.

---

## Step 1 - Check prerequisites

Invoke the `_detect-project-root` internal skill to get `PROJECT_NAME`, `WEB_DIR`, `IS_NEXTJS`, and the project root (`PROJECT_ROOT`, where `.hypervibe/` and the `.env` live). Abort if `IS_NEXTJS=no`.

Then ask the storage where it stands:

```bash
node "$STORAGE" status --project-dir "<PROJECT_ROOT>"
```

- Exit `2`/`3` → the vault is closed: `_ensure-vault`, then run it again.
- **`signedIn: false` with a `procedure`** → read that section of the setup notes (`setup`) and guide the user through it (keys always go in through the window, never the conversation), then run `status` again.
- **`signedIn: false` without one** → the storage provider's account is not connected on this computer. Route to `/start-hypervibe-code` (same pattern as `/add-domain`):
  > Storage goes through <displayName>, and your account is not connected to your computer yet. Run **`/start-hypervibe-code`**: it connects it in two guided minutes. Then re-run `/add-storage` and I will pick up here.
  Do not continue until it is done.
- **`storageEnabled: false`** → the service was never enabled on the account. Read the section `procedure` names in the setup notes (`setup`), guide the user through it, wait for their confirmation, then run `status` again.
- **`storageEnabled: true`** → continue. Keep `displayName`, `freeTier` and `setup` for what follows.

## Step 2 - Context: what will be stored?

Before touching the code, understand what the user wants to store. This determines:
- The bucket visibility (public or private) → inferred by Claude
- The generated code (direct URLs vs signed URLs)
- The UI proposed at the end

Ask in natural language:

> Before configuring storage, tell me what your users will be able to add on your site:
>
> A few examples:
> - profile photos
> - product photos
> - PDF documents (contracts, invoices, quotes...)
> - Excel files or reports
> - something else?
>
> You can list several. If you do not know yet, say so, we will configure the essentials and you can enrich it later.

**Internal inference** (DO NOT show to the user) - Claude classifies based on the answers:

| Type provided by the user | Technical visibility | DB tracking | Typical UI to propose |
|---|---|---|---|
| profile photos / avatars | Public (direct URL) | `avatarUrl` field on user | "add a photo" field + preview |
| product photos | Public | table with a list of images per product | multi upload + admin mini-gallery |
| PDF documents, contracts, invoices | **Private** (signed URLs) | table with owner + access check | upload + personal downloadable list |
| generated CSV / Excel / reports exports | **Private** (signed URLs, short expiry) | optional (single-use link) | "Export" button + download link |
| mixed public + private | **Private by default** + signed URLs everywhere (safer) | mandatory | depends on the types |
| to be defined | **Private** by default (safer) | optional | generic upload |

Store `<storage_context>` = `{types, visibility, db_tracking}` for the following Steps.

## Step 3 - Existing buckets and pricing

```bash
node "$STORAGE" list --project-dir "<PROJECT_ROOT>"
```

Count the `buckets` (every residency). Then say what the storage costs, **before** the bucket is created, translated into their language:

- **`freeTier` is set** (Step 1) → its free plan:

  > You currently have X storage bucket(s) with <displayName>. Its free plan: <freeTier.summary>. Details: <freeTier.url>

- **`freeTier` is `null`** → this provider has no free plan: never write "Its free plan: ..." with nothing behind it, and never a figure from memory. Read the "Before you start" section of its setup sheet (`setup` from Step 1, section `#prepare`: its **Cost** line, with the day and the page it was read on) and say it as an order of magnitude, dated:

  > You currently have X storage bucket(s) with <displayName>. It has no free plan: <the Cost line of its sheet, in plain words, with its date>. Shall I create the bucket?

  Wait for the yes: nothing that is billed is created before the person has heard what it costs.

## Step 4 - Create the bucket

**Where the files will live.** `node "$STORAGE" residencies` lists them: use the one marked `default` (the European Union, where the files never leave the Union), unless the user explicitly asks for another. If they do, say plainly that their files may then be stored outside the EU, and keep that choice for the CLAUDE.md of Step 7. Call the chosen id `<RESIDENCY>`, and always pass it: the facade never guesses it.

```bash
node "$STORAGE" create "<PROJECT_NAME>-assets" --residency <RESIDENCY> --project-dir "<PROJECT_ROOT>"
```

`created: true` (or `false`: it already existed there, which is fine). `manifest: "recorded"` means the bucket and its residency are now in the project's manifest, which `/save-project` and `/delete-project` read first. If it says `not recorded`, relay why.

**If `<storage_context>.visibility = "public"`**, open the bucket to direct addresses:

```bash
node "$STORAGE" public "<PROJECT_NAME>-assets" --residency <RESIDENCY> --on
```

It returns `publicUrl`, a `publicUrlKind` and a `productionProcedure`:

- **`development`**: the provider's **development** address. Say it plainly: this address works at once, but it is limited and meant for development. **Before the site goes to production**, the files should be served from the user's own domain (e.g. `files.<their-domain>`): offer to do it now or later, following the section `productionProcedure` names in the setup notes, then option 3 of the menu above.
- **`provider`**: the provider's own address, which serves production as it is. Say where the files will be served from. A domain of their own stays possible later (the section `productionProcedure` names), never required.

**If `<storage_context>.visibility = "private"`**, do NOT open it: every download goes through a signed address generated server-side. But the browser **uploads straight to the bucket** through a signed address, and the bucket must accept the site's origin for that (CORS), or every upload fails in the browser. Set it now, with the production address and the local one:

```bash
node "$STORAGE" cors "<PROJECT_NAME>-assets" --residency <RESIDENCY> \
  --origins "<PRODUCTION_URL>,http://localhost:3000" --methods GET,PUT
```

`<PRODUCTION_URL>`: the site's production address, **read** at its host: `url` in the answer of `node "${CLAUDE_SKILL_DIR}/../../scripts/host/host.mjs" address --project-dir "<PROJECT_ROOT>"`. Never composed from the project's name, never taken from the local `.env` (locally, it holds the development address). Scheme and host only. Exit code 4: the site was never put into production; set the local origin alone for now, and run the same command again with the production origin once the site is online. Exact origins only, never a wildcard (the facade refuses one). When the site later gets another domain, run the same command again with the new origin added.

## Step 5 - Install S3 client and create upload utility

The variable names the project uses:

```bash
node "$STORAGE" env-names --project-dir "<PROJECT_ROOT>"
```

`names` gives them. A new project gets the neutral ones (`S3_ENDPOINT`, `S3_REGION`, `S3_FORCE_PATH_STYLE`, `S3_BUCKET`, `S3_PUBLIC_URL`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`); a project created before keeps its older names. Write the code with **exactly these names**.

```bash
pnpm add @aws-sdk/client-s3
```

(If visibility = private, also add `pnpm add @aws-sdk/s3-request-presigner` for the signed URLs.)

Declare the variables in the project's env validation (`src/env.js`, server side), then create `<WEB_DIR>/src/server/storage.ts` with the S3 client built from them:

```ts
const s3 = new S3Client({
  region: env.<REGION name> ?? "auto",
  endpoint: env.<ENDPOINT name>,
  forcePathStyle: env.<FORCE_PATH_STYLE name> === "true",
  credentials: { accessKeyId: env.<ACCESS_KEY_ID name>, secretAccessKey: env.<SECRET_ACCESS_KEY name> },
});
```

(A project with the older names has no region or path-style variable: use `"auto"` and `forcePathStyle: true`.) Then the helpers:
- `uploadObject(key, body, contentType)` - upload from the server (common to both modes)
- `deleteObject(key)` - deletion (common)
- **If public**: `getPublicUrl(key)` - returns `<public address>/<key>` directly
- **If private**: `getSignedUploadUrl(key, contentType, expiresIn=3600)` - for direct uploads from the browser, AND `getSignedDownloadUrl(key, expiresIn=3600)` - for temporary downloads

## Step 6 - Push the non-secret variables

```bash
node "$STORAGE" env "<PROJECT_NAME>-assets" --residency <RESIDENCY> --project-dir "<PROJECT_ROOT>"
```

Invoke `_push-env-vars` with every pair of `vars` (endpoint, region, path style, bucket, and the public address when the bucket is public). None of them is secret. **Never the two keys here**: they come in Step 8.

Then let the addresses of the files through the site's Content-Security-Policy (images, media and uploads from the browser, in its reported part, which only watches). They are read from the variables just written, whatever the provider:

```bash
node "$STORAGE" csp --project-dir "<PROJECT_ROOT>" --web-dir "<WEB_DIR>"
```

`csp.state` `written` or `current` → nothing to say. `own` → the project sets a policy of its own, never touched: pass on `csp.reason` (the addresses to add by hand). `review` → pass on its `reason`. Run it again whenever the bucket or its public address changes: it replaces what the storage had asked for before.

## Step 7 - Update CLAUDE.md

```bash
node "$STORAGE" rules --residency <RESIDENCY>
```

Invoke `_update-claude-md` with:
- `stack`: `- **Storage**: <displayName> ([public|private] depending on context, residency <RESIDENCY>: <its label>, util in \`<WEB_DIR>/src/server/storage.ts\`)`
- `conventions`:
  - `- Storage: when deleting a record (or a field) that references an uploaded file, **always** also delete the corresponding stored object via \`deleteObject(key)\` (from \`~/server/storage\`) in the same operation. Never delete only the database row: that leaves orphaned files in the bucket (storage cost that grows + data that survives its deletion, a GDPR problem). Same for a file replacement: delete the old object after uploading the new one. For a multiple deletion (e.g. deleting a product with 5 photos), delete all the associated keys.`
  - each line of `rules`, as it comes
- `env-vars`: one line per name of `env-names`, the two keys marked "created by hand, typed in the masked window, never pasted in a conversation"
- `custom`:
  - heading: `## File storage - context`
  - body: content based on `<storage_context>` from Step 2. Format:
    ```
    Bucket: <PROJECT_NAME>-assets ([public | private with signed URLs]), residency <RESIDENCY> (<its label>)

    Every operation on the bucket goes through the harness's storage facade, with this residency.

    Types of files stored:
    - <type 1 provided by the user>
    - <type 2>
    ...

    DB tracking: [yes (table to create) | no (just a url field)]

    UI: [in place | to build]
    ```

## Step 8 - The two access keys

The project's code reaches its bucket with a pair of keys scoped to that bucket alone:

```bash
node "$STORAGE" credentials "<PROJECT_NAME>-assets" --residency <RESIDENCY> --project-dir "<PROJECT_ROOT>"
```

- **Exit `0`**: the key was made for the person, with nothing to click: a key of the bucket's own, limited to its objects, tried on the bucket before being written into the project's `.env` (the names are in `written`; the values are never in the answer). Say it in one line ("↳ Your site has its own key, limited to this storage space ✅"), then push them to the hosting with `_push-env-vars`, reading the values from the `.env` without ever displaying them.
  - `existing: true` with an empty `written` → the project already holds its key: nothing was made, nothing to push.
  - `keyExpiresAt` is a date → the provider's account caps the life of its keys: the site stops reading its files that day unless the key is renewed before. Put the date on the clock, which emails a reminder 30, 14, 7, 3 and 1 day(s) before (the guardrail asks: say first what is about to happen):
    ```bash
    CLOCK="${CLAUDE_SKILL_DIR}/../../scripts/clock/clock.mjs"
    printf '%s' '{"project":"<PROJECT_NAME>","task":"expiry-storage-keys","kind":"expiry","schedule":"0 7 * * *","expiresAt":"<keyExpiresAt>","what":"storage-keys"}' | node "$CLOCK" register
    ```
    `registered: true` → add to the summary "⏰ Your site's storage key expires on <date>: you'll get an email 30 days before" (plus "no address receives the clock's emails yet: `/quotas` sets one" when `alert` is `missing`). `registered: false`, or a non-zero exit → "⚠️ Your site's storage key expires on <date>, and nothing will remind you: before that day, ask Claude to renew the storage keys". To renew it then: option 2 of the menu above.
- **Exit `1` with `reason: "not-bounded"`**: nothing was made, on purpose. Other storage spaces of the same account (`buckets`) have no access rule of their own, so the site's key would reach them too, and "limited to this storage space" would be false. Say it in plain words, naming them, and read the section `procedure` names: it says how each one gets its access rule, and what that changes for whoever reads it today (the person decides: they may be someone else's). Then run the command again. Never go on with a key that reaches more than its bucket.
- **Exit `1` with `reason: "not-reaching"`**: the key made did not reach the bucket, and everything made for it was taken back. Relay the message, then make the key by hand as for exit `6` (the `procedure` it names).
- **Exit `6`**: this provider's keys are created by a person (or, with `reason: "account-rights"`, the account's key may not make keys: say so, the same section says which right it lacks). Read the section `procedure` names in the setup notes and guide the user through it in plain words (it opens the right page of their dashboard), **down to its last step**: with some providers the section ends with a facade command that names the new key in its bucket's access policy, and without it the key is refused. The two values go in through the masked window, **once**: where the section already has that step, that is the moment, and the window is not opened a second time. It takes the two names `env-names` gave under `keys`:

  ```bash
  node "$LAUNCH" collect-env --lang <LANG> --project-dir "<PROJECT_ROOT>" \
    --keys "<ACCESS_KEY_NAME>:secret,<SECRET_KEY_NAME>:secret"
  ```

  The window writes them to the project's `.env` and to the hosting. **Never ask the user to paste a key in the conversation.** If they do anyway, say so plainly and advise revoking that key and creating another one: a key written in a conversation is kept in its history.

## Step 9 - Propose to build the user-facing layer

Storage is wired up on the server side ✅. But for your users to actually be able to add and view files, you now need the UI. Adapt the proposal to `<storage_context>` from Step 2 - describe to the user **what they will get** (in plain language), not how it is built.

**Examples of proposals by type** (Claude adapts to the actual types provided):

| Type | Proposal to the user (no jargon) |
|---|---|
| profile photos | "a field to add a profile photo (with preview before confirming) and the display of the photo throughout the app" |
| product photos | "an admin page to add / remove photos on each product, with the display of the galleries on the visitor side" |
| PDF documents / contracts | "a place to add a document, and a personal page where each user finds their own files and can download them (secure: no one else can access them)" |
| CSV/Excel exports | "an 'Export' button that generates the file and offers the download (link valid for a few minutes)" |

User prompt format (to adapt):

> Storage is in place on the server side ✅. For your users to actually be able to add and view their `<type provided>`, the visible part is missing - typically:
> - <bullet 1 adapted to the type>
> - <bullet 2>
> - …
>
> I can build all of this for you now, or do you prefer to do it yourself later?

**If yes**:
- Read `<storage_context>` (and the "File storage - context" section of the CLAUDE.md)
- Check whether add-db is in place - if so and `db_tracking = true`, create the appropriate table (e.g. `documents` with `owner_id`, `storage_key`, `name`, `mime_type`, `size`, `created_at`)
- **Detect whether i18n is active**: check the existence of `src/i18n/routing.ts`. If so, generate all the displayed text of the components via `useTranslations("storage")` (or another logical namespace) and add the FR + EN keys to each `messages/<locale>.json` as you go. Example keys: `"Choose a file"`, `"Drag and drop here"`, `"Uploading…"`, `"Error during upload"`, `"Delete"`, etc. Without active i18n, keep hard-coded strings in the user's language. The goal: prevent `/add-i18n` from having to retro-extract these strings later.
- Build the UI components with the project's style (read `globals.css` + available shadcn components in `~/components/ui/`):
  - **Upload component**: drag-drop or file picker, preview for images, progress bar, size/type validation
  - **tRPC procedure**: for private uploads, return a signed URL for direct upload to the bucket; for public ones, upload via the server then return the public URL
  - **Display**: Next.js `<Image>` for public images, `<a>` link or download button for private ones (with on-the-fly signed URL generation)
  - **Deletion (CRITICAL)**: if the UI allows **deleting** a file (a "Delete" button on a photo, removing a product, replacing an avatar…), the deletion tRPC procedure **must call `deleteObject(key)`**, not just remove the database row. Pattern: delete the stored object first (or in parallel), then the DB record; in case of a storage failure, log without blocking the DB deletion (but never skip the `deleteObject` call). For a cascade deletion (e.g. deleting a product = deleting its N photos), iterate `deleteObject` over all the keys. For a file **replacement**: upload the new one, update the reference, then `deleteObject` on the old key. Goal: zero orphaned object in the bucket (cost + GDPR).
  - **Security (private)**: auth check in the tRPC procedure (the user must be the owner or have the rights)
- Update the "## File storage - context" section of the CLAUDE.md with "UI: in place ✅"

**If no / later**:
- Mention it explicitly in the Step 10 Summary as a remaining manual action
- Do not mark "UI: in place" in the CLAUDE.md

## GDPR - Privacy policy

Add the storage provider to the project's GDPR subprocessor registry, with the entry its module words for the residency chosen:

```bash
node "$STORAGE" subprocessor --residency <RESIDENCY> --apply --project-dir "<PROJECT_ROOT>"
```

Idempotent: the entry replaces the provider's previous one. With the EU residency, the privacy page says that the stored files never leave the European Union (and, when the provider's legal entity is outside the EU, the entry says that too). If the `politique-de-confidentialite/page.tsx` page exists (created by `/bootstrap`), it updates automatically. Otherwise, only the registry is created - `/rgpd-audit` can generate the page later.

## Step 9.bis - Verify the bucket really answers

Do not claim the storage works without checking it:

```bash
node "$STORAGE" check --project-dir "<PROJECT_ROOT>"
```

It reads the project's storage variables from its env files and lists a few objects with its own keys, straight from the harness: nothing to install in the project for it. Exit `0`: the bucket answers. Exit `7` with `reason: "keys-missing"`: the keys of Step 8 are not there yet. Exit `1`: its `error` names what to fix (a refused key, a bucket missing at that address, an endpoint out of reach).

If Step 8 was skipped (the user has not created the keys yet), skip this step too and say so in the summary rather than running a check that cannot pass.

## Step 10 - Summary

Present to the user:

> ✅ **File storage configured** (<displayName>).
>
> **Bucket**: `<PROJECT_NAME>-assets` ([public - direct address available | private - access via signed URLs]), files kept <in the European Union | where the chosen residency says>
> **Free tier**: <freeTier.summary>

The "Free tier" line only when `freeTier` is set (Step 1): where it is `null`, write in its place the order of magnitude said before the bucket was created, with its day ("**Cost**: about ..., read on <date>"), never an empty line.

If the key was made for the person in Step 8 (exit `0`):
> - 🔑 Your site has its own key, limited to this storage space. Nothing to keep: it is in the project and on the hosting.

and, when it has an end date, the ⏰ or ⚠️ line Step 8 worded.

If public, and the address is still the development one:
> - 🌐 **Before going to production**: serve the files from your own domain (I can guide you, it takes a few minutes).

If UI built in Step 9:
> - 🎨 The interface to add and view your `<types>` is in place. You can test it on the relevant pages.

If UI skipped:
> - 🎨 **User interface not created** - when you are ready to add it, tell me *"add the upload feature"* and I will build the pages with the right design (the context is already noted in `CLAUDE.md` → "File storage - context").

If the user has not yet created the keys (Step 8):
> - 🔑 **Remaining manual step**: create the 2 access keys (instructions given above), then type them in the window. Without these keys, no upload can work.

---

## Resource manifest (always)

Every cloud resource this skill creates or adopts is recorded in the project resource manifest (`.hypervibe/resources.json`, versioned with the code) - it is what `/save-project` and `/delete-project` read first, instead of guessing resources by name. For the bucket, `create` records it itself, with its residency (the same name can exist in two residencies). Full reference: the `_track-resource` skill.

When the skill switches buckets (option 1) or moves the files to another residency (option 5), the entry of a bucket the project no longer uses leaves the manifest when that bucket is destroyed with `destroy`. If the old bucket is kept for a while, leave its entry: it is still the project's.
