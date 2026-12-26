// contract.mjs - The storage capability: what any object-storage provider must do.
//
// FROZEN on 20/09/2026. Lot 3 of docs/conception-stack-modulaire.md: written from the
// inventory of 18/09/2026 (what the harness does with today's object storage), reread with
// The author on 19/09/2026 (decisions at the end), then implemented by two providers that both
// passed on a real account: the default one (19/09/2026, 29 checks out of 29) and the S3
// module, for any provider that manages its buckets through the S3 API itself (19/09/2026,
// 29 out of 29, then a project's own key on 20/09/2026, 11 out of 11). That second provider
// is what the freeze waited for: a contract drawn from one implementation looks like it.
//
// Frozen means: a verb, a rule or a variable name changes here only by a decision written in
// the plan, with every module and the recette moved in the same change. The recette holds
// the frozen lists (test-storage-contract.mjs, "the contract is the frozen one"): a verb
// added in passing makes it fail. What a provider cannot do is never a reason to change the
// contract: it answers "not supported", with its procedure (code 6).
//
// Changed since the freeze, each time by a decision written in the plan:
//   - 20/09/2026, the author: an organisation's side for providers other than the default one.
//     Two optional verbs (projectAccess, removeProjectAccess) and one variable name
//     (ACCESS_ENV.sitePrincipal). Nothing required changed: every module still conforms.
//   - 12/10/2026, the plan (lot 7, step 6, decided on 23/09/2026: a database whose provider keeps
//     nothing that can be restored is exported every week by its project's repository): where
//     those exports go. Two optional verbs (exportPlace, removeExportPlace) and the name of that
//     bucket (exportBucket). Nothing required changed: every module still conforms.
//     Then, the same plan (6c): a provider whose keys only a person makes TAKES that key
//     (meta.exportKeyByHand, opts.key) rather than declaring exportPlace unsupported, since the
//     default provider is such a one; and every key of the exports, whoever made it, is checked
//     by its caller before it is filed (export-key.mjs). Nothing required changed.
//   - 22/10/2026, decision 17 of the pass before lot 9 (the final review, 2.19): the comment of
//     LEGACY_ENV back above its own constant, which ACCESS_ENV had come between, so that it no
//     longer reads as ACCESS_ENV's. A comment only: no verb, no rule, no name moved.
//
// Two planes, and the split is the whole point of this contract:
//   - the DATA plane (put, get, list, delete objects) is the S3 API. The code generated in
//     a project already speaks it, and so can the harness (snapshots, copies): one neutral
//     client, fed with the connection settings a module hands out, serves every provider
//     that is S3-compatible, today's included;
//   - the MANAGEMENT plane (create a bucket, choose where it lives, open it to the public,
//     set its CORS, measure it, destroy it) is where providers differ. That is what a
//     module implements.
//
// A BUCKET belongs to a project. Its default name is `<project>-assets`. Where it lives is
// its RESIDENCY: an explicit value (a jurisdiction for one provider, a region for another),
// carried by every call that creates, lists, copies or destroys a bucket, and recorded in
// the project's manifest. It is never inferred from the look of an endpoint.
//
// Five rules every provider keeps, because they are what the harness promises:
//   1. Residency is never lost. A module that cannot guarantee the residency asked for
//      refuses (code 6) rather than creating the bucket elsewhere.
//   2. A secret never transits through the conversation: S3 keys are typed in the window
//      (launch.mjs collect-env) or written by the module straight into the project's
//      environment, never returned to a command line. One answer carries secrets, an
//      organisation's projectAccess: it goes to a script that files them in the vault in
//      the same process (on the vault's standard input, never an argument), and the
//      facade has no command for it.
//   3. Destruction only touches what the project owns: a bucket named in the project's
//      manifest (or confirmed by its exact name), never one marked shared, and only after
//      a backup that contains its objects or the person's explicit refusal of one.
//   4. Data leaves only for what was asked: a snapshot reads the project's buckets (from
//      the manifest), says how many objects it got, and lists what it could not get.
//   5. "Absent" (4) is only ever answered when the lookup itself succeeded, as for the
//      vault: a false "absent" makes a skill create a twin of a bucket that exists.
//
// Errors are thrown as ProviderError (scripts/stack/contract.mjs): 4 absent, 6 unsupported
// (with its manual procedure), 1 anything else.

/** A bucket name as S3 accepts it everywhere: 3 to 63 characters, lowercase, digits, dashes. */
export const BUCKET_NAME = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

/** The default bucket of a project. */
export const defaultBucket = (project) => `${project}-assets`;

/** The bucket a project's repository puts the weekly exports of its database in (exportPlace):
 *  apart from the site's, which the site's keys reach. */
export const exportBucket = (project) => `${project}-exports`;

/**
 * @typedef {{name: string, residency: string}} Bucket
 *   residency: the module's own value ("eu", "default", "gra", "fr-par"...). Its
 *   `residencies()` says which ones exist and which of them keep the data in the EU.
 *
 * @typedef {{
 *   endpoint: string, region: string, forcePathStyle: boolean,
 *   bucket: string, publicUrl: string|null, publicUrlKind: "custom"|"development"|"provider"|null
 * }} ConnectionSettings
 *   What a project (and the harness's neutral S3 client) needs, besides the two keys.
 *   Not secret: written into the project's environment as it is. `publicUrlKind` says
 *   whether the public address is a domain of the person's (production), the provider's
 *   development address (decision c below), or the provider's own address, which serves
 *   production as it is (a bucket's regional address at an S3 provider).
 */

/** The project-side management plane. Every provider implements all of it; a verb its
 *  provider cannot do throws `unsupported(...)` with the manual procedure. */
export const MANAGEMENT = Object.freeze({
  capability: "storage",
  required: [
    // residencies(): {id: string, label: string, eu: boolean, default?: boolean}[]
    //   Where this provider can keep a bucket. The harness offers an EU one by default.
    "residencies",

    // createBucket(bucket: Bucket, opts?: {twin: boolean}): {created: boolean}
    //   Idempotent: an existing bucket of the same name AND residency is "not created".
    //   Same name, other residency: an error, never a guess (rule 1), unless `twin` says
    //   it is asked for (a move to another residency). Public access is setPublicAccess.
    "createBucket",

    // listBuckets(opts?: {residency?: string}): Bucket[]
    //   Every page: a provider's first page is not the list.
    "listBuckets",

    // connectionSettings(bucket: Bucket, opts?: {visibility}): ConnectionSettings
    //   What the project's code needs to reach the bucket, except the keys.
    "connectionSettings",

    // setPublicAccess(bucket: Bucket, enabled: boolean): {publicUrl: string|null}
    //   A development URL where the provider has one; a custom domain is a procedure.
    "setPublicAccess",

    // setCors(bucket: Bucket, rule: {origins: string[], methods: string[]}): void
    //   What a browser upload to a signed URL needs (private mode): exact origins, never "*".
    "setCors",

    // provideCredentials(bucket: Bucket, project: {dir: string, names: {accessKeyId, secretAccessKey}}): {written: string[]}
    //   Bucket-scoped keys written straight into the project's environment, under the
    //   project's names (rule 2). A provider whose keys can only be created in its
    //   dashboard: unsupported, with the procedure (the keys are then typed in the window).
    "provideCredentials",

    // destroyBucket(bucket: Bucket, opts: {confirm: string, backedUp: boolean|"refused"}): {objectsDeleted: number}
    //   Empties then deletes, only if `confirm` is the exact name and rule 3 holds.
    "destroyBucket",
  ],
  optional: [
    // copyBucket(from: Bucket, to: Bucket): {copied: number, missing: string[]}
    //   A residency migration. Through the S3 data plane when both ends allow it.
    "copyBucket",

    // objectAccess(bucket: Bucket): {list(): {key, size}[], get(key): Buffer, put(key, bytes, contentType?): void, delete(key): void}
    //   The objects through the MANAGEMENT credential, for a machine that does not hold
    //   the project's S3 keys (a backup before a deletion, an administrator's purge, a
    //   restore). A
    //   provider whose management API cannot read objects declares it unsupported: its
    //   backups then need the project's keys, and say so.
    "objectAccess",

    // grantAccess(bucket: Bucket, principal: string): {granted: boolean}
    // revokeAccess(bucket: Bucket, principal: string): {revoked: boolean}
    //   Where the provider scopes a project's own key by the bucket's access policy (an
    //   allow-list, that keeps out every principal it does not name), name that key's bearer
    //   in the policy of ONE bucket: its objects (read, write, delete), their listing and
    //   the large uploads a site sends in parts (a key that may start one must be able to
    //   abort it, or an interrupted upload leaves its parts behind), nothing else. It takes
    //   effect at once, both ways. A provider whose project keys are scoped elsewhere (a
    //   token limited to the bucket, a user policy) declares them unsupported, with that
    //   procedure.
    "grantAccess",
    "revokeAccess",

    // projectAccess(project: string, opts?: {rotate?: boolean, inspect?: boolean}): ProjectAccess
    // removeProjectAccess(project: string, opts?: {oldKeysOnly?: boolean}): {removed: string[], kept: {what, why}[]}
    //   An organisation's side. Where the provider's own account API allows it, give ONE
    //   project a scope of the provider that holds only its buckets, and two key bearers: a
    //   MANAGEMENT access bounded to that scope, for the collaborator's harness, and the keys
    //   of the project's CODE, limited to objects. Find or create. Keys that exist are never
    //   read again (a secret is shown once): the answer says `existing`, unless `rotate` asks
    //   for new ones; `inspect` creates nothing. The answer carries secrets, under the names
    //   the project's space files them by (`variables`): it goes to a script that files them
    //   in the same process, never to a command line (rule 2), and its `takeBack()` deletes
    //   what the call created when they cannot be filed. A provider without such an API, or
    //   an organisation key that may not use it: unsupported, with the procedure by hand
    //   (meta.projectAccessProcedure).
    "projectAccess",
    "removeProjectAccess",

    // exportPlace(project: string, opts?: {residency?: string, rotate?: boolean, inspect?: boolean, key?: {accessKeyId, secretAccessKey}}): ExportPlace
    // removeExportPlace(project: string, opts?: {oldKeysOnly?: boolean}): {removed: string[], kept: string[]}
    //   Where a project's repository puts the weekly export of its database (lot 7, step 6): ONE
    //   bucket of the project kept for those exports (exportBucket, in the residency asked, the EU
    //   by default: rule 1), that the site's own keys never reach, and a pair of keys bounded to
    //   that bucket alone (its objects: read, write, list, delete), made for the export. Found or
    //   made; keys a provider shows once are never read again (`existing`, and no value) unless
    //   `rotate` asks for new ones next to them; `inspect` makes nothing (and says whether the
    //   bucket `exists`, `values` null). ExportPlace: {bucket:
    //   Bucket, created: boolean, existing: boolean, values: {endpoint, region, bucket,
    //   accessKeyId, secretAccessKey}, takeBack()}. The answer carries secrets: they go to the
    //   repository's secrets in the same process, never to a command line nor to the project's
    //   environment (rule 2), and takeBack() deletes what the call made when they cannot be
    //   filed. removeExportPlace takes the keys away, never the bucket nor an export in it: the
    //   exports outlive their keys (a bucket goes by destroyBucket, rule 3). A provider whose keys
    //   only a person makes, in its dashboard, says so (meta.exportKeyByHand: {procedure, page})
    //   and TAKES that key (`key`, read where the harness keeps it, never from a command line): it
    //   makes the bucket the key is limited to (it must exist before the key can be), answers
    //   code 7 with the procedure while no key is given, and declares removeExportPlace
    //   unsupported (the key is taken away where it was made). Whoever made the key, its caller
    //   checks it before filing it (export-key.mjs): it reaches the exports bucket, and nothing of
    //   the site's.
    "exportPlace",
    "removeExportPlace",
  ],
});

// The common verbs of scripts/stack/contract.mjs, as storage answers them:
//   requirements  CLIs and tokens the management plane needs: {clis, secrets}. Each entry of
//                 `secrets` is the module's credential (its vault item and field, its label) with
//                 what it must be allowed: `rights`, the lines a person ticks where the key is
//                 made, in the provider's own words, when the provider makes keys from such lines
//                 (read in its console or its API, never guessed), else `need`, what the key must
//                 be able to do in plain words; with `procedure` (a section of the module's sheet)
//                 and `page` where the provider has one page for it. A key that several modules
//                 share (one vault item, as an account's token) is made ONCE with the rights every
//                 one of them declares (scripts/stack/account-keys.mjs). Amended on 17/10/2026
//                 (lot 8, step 8e, the author's decision of 16/10/2026: the rights were written by
//                 hand in /start-hypervibe-code)
//   status        signed in or not, which account, storage enabled on it or not
//   quotas        stored bytes and operations, against the plan's limits
//   rules         lines for the CLAUDE.md of a project that stores files
//   subprocessor  the privacy registry entry, which depends on the residency chosen
// and three the FACADE carries for every module (a module lists them in
// meta.notApplicable), from the verbs above, the manifest and the S3 data plane:
//   inventory     the project's buckets, with their residency and object count
//   snapshot      the objects of the project's buckets (rule 4)
//   remove        destroyBucket, after the manifest's shared check (rule 3)
//
// A module also carries, in its meta: `secret` (the management credential, as a vault
// item and field, or its fields when the credential is a pair of keys, and as environment
// names; each harness reads it where it keeps it; a module whose account depends on its
// options, one per preset, also exports `secretFor(options)`, which the facade asks before
// configuring it, so that two accounts never share a vault item; `optional` lists the fields
// that may be missing, the harness then leaves them out), `manifest` (how the project's manifest
// records its buckets, when not the neutral `storage-bucket` kind with `provider` and
// `residency`) and, for a module that needs options before it can answer (a provider
// named by a preset or an endpoint), `exampleOptions`: what the conformance recette
// configures it with. Options read from a project's own manifest arrive with a clone:
// they may name a preset, never an endpoint (the module refuses it).

// DECISIONS of the reread (the author, 19/09/2026):
//   a. New projects get the neutral names below; projects created until now keep theirs
//      (LEGACY_ENV), and the harness reads both. Renaming inside a live project would mean
//      migrating its code and its host.
//   b. In the Enterprise harnesses, the administrator creates a project's S3 keys (bucket-scoped)
//      and files them in the project's space of the organisation's vault; the collaborator
//      never creates keys.
//   c. A provider's development URL is for development: for production, the harness
//      recommends a custom domain, with the provider's procedure.

/** The project's storage variables, for projects created from this contract on. */
export const ENV = Object.freeze({
  endpoint: "S3_ENDPOINT",
  region: "S3_REGION",
  forcePathStyle: "S3_FORCE_PATH_STYLE",
  bucket: "S3_BUCKET",
  publicUrl: "S3_PUBLIC_URL",
  accessKeyId: "S3_ACCESS_KEY_ID",
  secretAccessKey: "S3_SECRET_ACCESS_KEY",
});

/** What a project's environment carries besides ENV where its code's keys are scoped by the
 *  bucket's access policy: the bearer of those keys, which the facade names in the policy of
 *  every bucket it creates for the project. Not a secret, and of no use to the deployed code:
 *  it is never pushed to the hosting. */
export const ACCESS_ENV = Object.freeze({ sitePrincipal: "S3_SITE_PRINCIPAL" });

/** The names projects created before the contract use. Read, never written. Those projects
 *  are addressed path-style: their provider accepts it at every residency's endpoint,
 *  where a virtual host is not certain to carry a certificate. */
export const LEGACY_ENV = Object.freeze({
  endpoint: "R2_ENDPOINT",
  region: null,
  forcePathStyle: null,
  bucket: "R2_BUCKET_NAME",
  publicUrl: "R2_PUBLIC_URL",
  accessKeyId: "R2_ACCESS_KEY_ID",
  secretAccessKey: "R2_SECRET_ACCESS_KEY",
});

/** What a project's environment says about its storage, whichever names it uses.
 *  @param {Record<string, string|undefined>} env
 *  @returns {{naming: "neutral"|"legacy"|null, settings: {endpoint, region, forcePathStyle, bucket, publicUrl}|null,
 *             hasKeys: boolean, keys: {accessKeyId, secretAccessKey}|null}} */
export function storageFromEnv(env) {
  const read = (names) => {
    const get = (key) => (names[key] ? String(env[names[key]] ?? "").trim() : "");
    const settings = {
      endpoint: get("endpoint"),
      region: get("region") || "auto",
      forcePathStyle: names === LEGACY_ENV || /^(1|true|yes)$/i.test(get("forcePathStyle")),
      bucket: get("bucket"),
      publicUrl: get("publicUrl") || null,
    };
    const keys = { accessKeyId: get("accessKeyId"), secretAccessKey: get("secretAccessKey") };
    return { settings, keys };
  };
  for (const [naming, names] of [["neutral", ENV], ["legacy", LEGACY_ENV]]) {
    const { settings, keys } = read(names);
    if (!settings.endpoint && !settings.bucket && !keys.accessKeyId) continue;
    const hasKeys = Boolean(keys.accessKeyId && keys.secretAccessKey && !/^(x+|changeme|todo|placeholder)$/i.test(keys.secretAccessKey));
    return { naming, settings, hasKeys, keys: hasKeys ? keys : null };
  }
  return { naming: null, settings: null, hasKeys: false, keys: null };
}
