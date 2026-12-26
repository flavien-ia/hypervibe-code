// index.mjs - The storage module for S3-compatible providers managed through the S3 API
// itself (scripts/storage/contract.mjs): OVHcloud Object Storage, Scaleway Object Storage,
// MinIO, and any provider that creates, lists and deletes buckets with the S3 calls.
//
// The management credential is an account-level S3 key pair (not a project's bucket-scoped
// pair): the facade hands it over, this module never looks for a secret itself.
//
// Which provider, and where: a PRESET names a known provider (its endpoints, its regions,
// which of them are in the EU, its registry entry); a machine manifest may instead describe
// a provider by its endpoint. A project manifest can arrive with a clone, so it may only
// name a preset: an endpoint written there is refused, or a repository could send the
// organisation's signed requests wherever it likes.
//
// Residency is a region of the provider. Each region has its own endpoint, and a bucket is
// listed, created and destroyed at the endpoint of its region: never inferred, always said.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dotenvLine } from "../../../_env-line.mjs";
import { EXIT, ProviderError, unsupported } from "../../../stack/contract.mjs";
import { ACCESS_ENV, BUCKET_NAME, ENV, exportBucket } from "../../contract.mjs";
import { s3Client } from "../../s3.mjs";
import { scalewayAccount } from "./scaleway-account.mjs";
import { keyReadiness } from "./scaleway-rights.mjs";

const SETUP = "scripts/storage/providers/s3/SETUP.md";

/** Known providers. Endpoints and regions checked against each provider's documentation on
 *  19/09/2026 (OVHcloud: docs.ovhcloud.com, "Object Storage - Endpoints and locations";
 *  Scaleway: its Object Storage concepts page). */
const PRESETS = Object.freeze({
  ovh: {
    displayName: "OVHcloud Object Storage",
    endpoint: (region) => `https://s3.${region}.io.cloud.ovh.net`,
    publicUrl: (bucket, region) => `https://${bucket}.s3.${region}.io.cloud.ovh.net`,
    pathStyle: false,
    // The S3 user of a Public Cloud project. Other OVHcloud accesses (its own API) will be
    // other fields of the same item: one item per account.
    secret: {
      item: "OVHCLOUD",
      fields: { accessKeyId: "s3_access_key_id", secretAccessKey: "s3_secret_access_key" },
      label: "the S3 user keys of the OVHcloud Public Cloud project",
    },
    residencies: [
      { id: "gra", label: "Gravelines, France", eu: true, default: true },
      { id: "rbx", label: "Roubaix, France", eu: true },
      { id: "sbg", label: "Strasbourg, France", eu: true },
      { id: "eu-west-par", label: "Paris, France", eu: true },
      { id: "eu-south-mil", label: "Milan, Italy", eu: true },
      { id: "de", label: "Frankfurt, Germany", eu: true },
      { id: "waw", label: "Warsaw, Poland", eu: true },
      { id: "uk", label: "London, United Kingdom", eu: false },
      { id: "bhs", label: "Beauharnois, Canada", eu: false },
      { id: "ca-east-tor", label: "Toronto, Canada", eu: false },
      { id: "sgp", label: "Singapore", eu: false },
      { id: "ap-southeast-syd", label: "Sydney, Australia", eu: false },
      { id: "ap-south-mum", label: "Mumbai, India", eu: false },
    ],
    registry: {
      key: "ovhcloud-object-storage",
      name: "OVH SAS",
      address: "2 rue Kellermann, 59100 Roubaix, France",
      country: "FR",
      privacyUrl: "https://www.ovhcloud.com/fr/terms-and-conditions/privacy-policy/",
    },
  },
  scaleway: {
    displayName: "Scaleway Object Storage",
    endpoint: (region) => `https://s3.${region}.scw.cloud`,
    publicUrl: (bucket, region) => `https://${bucket}.s3.${region}.scw.cloud`,
    pathStyle: false,
    // Its bucket policies are an allow-list: see DIALECTS.
    policyDialect: "scaleway",
    // Its key, screen by screen, as walked for real: SETUP.md#scaleway.
    keysProcedure: "scaleway",
    // Its own account API gives each project of an organisation a scope and its key bearers.
    account: "scaleway",
    // A Scaleway API key is itself an access key and a secret key, the S3 pair included. The
    // ID of the application that bears it names it in bucket policies (not a secret).
    secret: {
      item: "SCALEWAY",
      fields: { accessKeyId: "access_key_id", secretAccessKey: "secret_access_key", principal: "application_id" },
      env: { accessKeyId: ["S3_ADMIN_ACCESS_KEY_ID"], secretAccessKey: ["S3_ADMIN_SECRET_ACCESS_KEY"], principal: ["S3_ADMIN_PRINCIPAL"] },
      optional: ["principal"],
      label: "the Scaleway API key (its access key and secret key)",
    },
    residencies: [
      { id: "fr-par", label: "Paris, France", eu: true, default: true },
      { id: "nl-ams", label: "Amsterdam, Netherlands", eu: true },
      { id: "pl-waw", label: "Warsaw, Poland", eu: true },
      { id: "it-mil", label: "Milan, Italy", eu: true },
    ],
    // What it costs (stack/contract.mjs, costProblems), the same figures and the same day as the
    // sheet's "Before you start" and its #scaleway, step 1: one place for the stack's list and for
    // the configurator. The price is the provider's own unit (a gigabyte kept an hour).
    costs: {
      checked: "2026-09-19",
      source: "https://www.scaleway.com/en/pricing/",
      free: "No free plan, billed by use: requests and incoming traffic are included, and 75 GB of outgoing traffic are free each month. The account needs a payment method, and nothing is prepaid",
      billedWhen: ["every gigabyte kept, by the hour (a started hour is due)", "outgoing traffic beyond 75 GB a month"],
      prices: [{ item: "Object kept, per gigabyte and per hour (about 0.015 EUR per gigabyte and per month)", amount: 0.00002, currency: "EUR", per: "GB-hour, about" }],
    },
    registry: {
      key: "scaleway-object-storage",
      name: "Scaleway SAS",
      address: "8 rue de la Ville l'Évêque, 75008 Paris, France",
      country: "FR",
      privacyUrl: "https://www.scaleway.com/en/privacy-policy/",
    },
  },
});

// ── configuration (set by the facade, in-process only) ─────────────────────
let ctx = { credential: null, fetchImpl: null, provider: null, residencies: [], problem: null };

export const meta = {
  capability: "storage",
  provider: "s3",
  get displayName() {
    return ctx.provider?.displayName ?? "S3-compatible storage";
  },
  /** An account-level S3 key pair: two values, hence two fields. This one serves a provider
   *  described by its endpoint; a preset names its own item (`secretFor`). */
  secret: {
    item: "S3_STORAGE",
    fields: { accessKeyId: "access_key_id", secretAccessKey: "secret_access_key" },
    env: { accessKeyId: ["S3_ADMIN_ACCESS_KEY_ID"], secretAccessKey: ["S3_ADMIN_SECRET_ACCESS_KEY"] },
    label: "the S3 account keys of the storage provider",
  },
  presets: Object.keys(PRESETS),
  /** What the conformance recette configures the module with before asking for its residencies. */
  exampleOptions: { preset: "scaleway" },
  get freeTier() {
    return null;
  },
  /** What the provider set here costs, when its preset says it (dated, sourced): null for a
   *  provider described by its endpoint, or a preset whose prices were not read on a public page. */
  get costs() {
    return ctx.provider?.costs ?? null;
  },
  unsupported: {
    copyBucket: `${SETUP}#copy-between-residencies`,
    // The export's key is taken away where the person made it, in the provider's console.
    removeExportPlace: `${SETUP}#export-key`,
  },
  /** The exports' key is made by the person in the provider's console, like a project's own key
   *  (exportPlace takes it, made and filed). Under an allow-list (Scaleway), with the ID of its
   *  application, which this module names in the policy of the exports bucket alone. */
  exportKeyByHand: {
    procedure: `${SETUP}#export-key`,
    page: null,
    get principal() {
      return Boolean(dialect().manager);
    },
  },
  /** Where an organisation learns to give a project its accesses by hand, when the provider
   *  has no account API or the organisation's key may not use it. */
  projectAccessProcedure: `${SETUP}#organisation-project-access`,
  // Carried by the facade for every module, from the verbs below and the S3 data plane.
  notApplicable: ["inventory", "snapshot", "remove"],
};

/** The account keys for these options: each preset keeps its account under its own vault
 *  item, so that two accounts (a provider for one project, another for the next) never
 *  overwrite each other. The facade asks it before configuring the module. */
export function secretFor(options = {}) {
  const preset = PRESETS[options?.preset];
  return preset?.secret ? { ...meta.secret, ...preset.secret } : meta.secret;
}

/** @param {{credential, options?: object, source?: string, fetchImpl?: typeof fetch}} c */
export function configure({ credential, options = {}, source = "default", fetchImpl } = {}) {
  ctx = { credential, fetchImpl: fetchImpl ?? fetch, provider: null, residencies: [], problem: null };
  const custom = options.endpoint !== undefined || options.residencies !== undefined || options.accountApi !== undefined;
  if (custom && source === "project") {
    ctx.problem = new ProviderError(EXIT.ERROR, "A project's stack manifest may only name a storage preset, never an endpoint: an endpoint belongs in the machine's manifest (~/.hypervibe/stack.json).", { procedure: `${SETUP}#choose` });
    return;
  }
  if (options.preset !== undefined) {
    const preset = PRESETS[options.preset];
    if (!preset) {
      ctx.problem = new ProviderError(EXIT.ERROR, `Unknown storage preset "${options.preset}" (known: ${Object.keys(PRESETS).join(", ")}).`, { procedure: `${SETUP}#choose` });
      return;
    }
    const wanted = Array.isArray(options.regions) ? options.regions.map(String) : null;
    const unknown = (wanted ?? []).filter((id) => !preset.residencies.some((r) => r.id === id));
    if (wanted && (unknown.length || !wanted.length)) {
      ctx.problem = new ProviderError(EXIT.ERROR, `${unknown.length ? `Unknown region(s) for the preset "${options.preset}": ${unknown.join(", ")}` : "An empty list of regions"} (known: ${preset.residencies.map((r) => r.id).join(", ")}).`, { procedure: `${SETUP}#choose` });
      return;
    }
    // Every region of the provider, even those an organisation left out: a bucket kept in
    // one of them is not in the regions it uses, and must not be listed as if it were.
    ctx.provider = { ...preset, preset: options.preset, registry: preset.registry, allRegions: preset.residencies.map((r) => r.id) };
    ctx.residencies = preset.residencies
      .filter((r) => !wanted || wanted.includes(r.id))
      .map((r) => ({ ...r, region: r.id, endpoint: preset.endpoint(r.id) }));
    if (wanted && !ctx.residencies.some((r) => r.default)) {
      // The regions an organisation uses: the first EU one becomes the default.
      const first = ctx.residencies.find((r) => r.eu) ?? ctx.residencies[0];
      if (first) ctx.residencies = ctx.residencies.map((r) => ({ ...r, default: r === first }));
    }
    return;
  }
  if (custom) {
    const residencies = Array.isArray(options.residencies) && options.residencies.length
      ? options.residencies
      : [{ id: options.region ?? "default", label: options.label ?? "The provider's region", eu: Boolean(options.eu), default: true }];
    ctx.provider = {
      displayName: options.displayName ?? "S3-compatible storage",
      pathStyle: options.pathStyle !== false,
      policyDialect: options.policyDialect === "scaleway" ? "scaleway" : "aws",
      account: options.account === "scaleway" ? "scaleway" : null,
      accountApi: typeof options.accountApi === "string" ? options.accountApi : null,
      // How long a key just made is given to reach its bucket (recettes shorten it).
      settleWaits: Array.isArray(options.settleWaits) && options.settleWaits.every((w) => Number.isFinite(w) && w >= 0) ? options.settleWaits : null,
      publicUrl: null,
      registry: null,
    };
    ctx.residencies = residencies.map((r, i) => ({
      id: String(r.id),
      label: String(r.label ?? r.id),
      eu: Boolean(r.eu),
      default: r.default === true || (i === 0 && !residencies.some((x) => x.default === true)),
      region: String(r.region ?? options.region ?? "us-east-1"),
      endpoint: String(r.endpoint ?? options.endpoint ?? ""),
    }));
    const bad = ctx.residencies.filter((r) => !/^https?:\/\/[^/\s]+\/?$/.test(r.endpoint));
    if (bad.length) ctx.problem = new ProviderError(EXIT.ERROR, `Invalid S3 endpoint for ${bad.map((r) => r.id).join(", ")}: a scheme and a host, nothing else.`, { procedure: `${SETUP}#choose` });
    return;
  }
  ctx.problem = new ProviderError(EXIT.NOT_CONFIGURED, "The S3 storage has no provider set: name a preset (or, in the machine's manifest, an endpoint).", { procedure: `${SETUP}#choose` });
}

function ready() {
  if (ctx.problem) throw ctx.problem;
  if (!ctx.provider) throw new ProviderError(EXIT.NOT_CONFIGURED, "The S3 storage is not configured.", { procedure: `${SETUP}#choose` });
}

/** Where the person learns to create and file this account's keys: the provider's own
 *  section when it has one, the general one otherwise. */
const keysProcedure = () => (ctx.provider?.keysProcedure === "scaleway" ? `${SETUP}#scaleway` : `${SETUP}#s3-keys`);

function keys() {
  let value;
  try {
    value = typeof ctx.credential === "function" ? ctx.credential() : ctx.credential;
  } catch (e) {
    // Not where this harness keeps them: the procedure says how to file them there.
    if (e?.code === EXIT.NOT_CONFIGURED && !e.procedure) e.procedure = keysProcedure();
    throw e;
  }
  if (!value?.accessKeyId || !value?.secretAccessKey) {
    throw new ProviderError(EXIT.NOT_CONFIGURED, "The S3 account keys are not readable here: nothing was checked.", { procedure: keysProcedure() });
  }
  return value;
}

function residencyOf(id) {
  ready();
  const r = ctx.residencies.find((x) => x.id === id);
  if (!r) {
    throw new ProviderError(EXIT.ERROR, `Unknown residency "${id}" for ${ctx.provider.displayName} (${ctx.residencies.map((x) => x.id).join(", ")}): it is always said, never guessed.`);
  }
  return r;
}

function client(residency) {
  const r = residencyOf(residency);
  return s3Client({ endpoint: r.endpoint, region: r.region, forcePathStyle: ctx.provider.pathStyle, ...keys(), fetchImpl: ctx.fetchImpl });
}

function checkBucket(bucket) {
  const name = String(bucket?.name ?? "");
  if (!BUCKET_NAME.test(name)) throw new ProviderError(EXIT.ERROR, `Invalid bucket name: "${name}" (3 to 63 lowercase letters, digits and dashes).`);
  residencyOf(bucket?.residency);
  return { name, residency: bucket.residency };
}

/** An S3 error, said for the person; a refused signature or key is not an absence. */
function explain(e, what) {
  const refused = /InvalidAccessKeyId|SignatureDoesNotMatch|AccessDenied/.test(e?.s3Code ?? "");
  return new ProviderError(EXIT.ERROR, `${what} failed (${e?.status ?? e?.message ?? "?"}${e?.s3Code ? ` ${e.s3Code}` : ""})${refused ? ": the S3 account keys are refused (expired, revoked, or without the right)" : ""}.`, {
    s3Code: e?.s3Code ?? null,
    ...(refused ? { procedure: keysProcedure() } : {}),
  });
}

// ── management plane ────────────────────────────────────────────────────────
export function residencies() {
  ready();
  return ctx.residencies.map(({ id, label, eu, default: d }) => ({ id, label, eu, ...(d ? { default: true } : {}) }));
}

/** Where a bucket says it lives, asked at a region's endpoint: a lowercase region, or null
 *  when the answer is empty or unreadable (unknown, never a guess). */
async function locationOf(name, residency) {
  try {
    const where = String((await client(residency).bucketLocation(name)) ?? "").trim().toLowerCase();
    return where || null;
  } catch {
    return null;
  }
}

const isRegion = (where, r) => where === String(r.region).toLowerCase() || where === String(r.id).toLowerCase();

/** The regions this provider is known to have: the ones configured, and all of a preset's. */
function knownRegions() {
  const all = new Set();
  for (const r of ctx.residencies) {
    all.add(String(r.region).toLowerCase());
    all.add(String(r.id).toLowerCase());
  }
  for (const id of ctx.provider.allRegions ?? []) all.add(String(id).toLowerCase());
  return all;
}

/** `fn` over `items`, at most `limit` at a time, results in order. */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Every bucket, each in the region it really lives in. A region's listing is no proof:
 *  some providers list every bucket at every regional endpoint. Each entry is asked, at its
 *  own region's endpoint, where it lives, and dropped only when the answer names ANOTHER
 *  region this provider has. An empty, unknown or unreadable answer keeps it: dropping it
 *  would answer "absent" without a lookup (rule 5). */
export async function listBuckets({ residency } = {}) {
  ready();
  const regions = residency ? [residencyOf(residency)] : ctx.residencies;
  const listed = await Promise.all(regions.map(async (r) => {
    try {
      return (await client(r.id).listBuckets()).map((b) => ({ name: b.name, residency: r.id, createdAt: b.createdAt ?? null }));
    } catch (e) {
      throw explain(e, `Listing the buckets of ${r.label} (${r.id})`);
    }
  }));
  const out = listed.flat();
  const known = knownRegions();
  const elsewhere = await mapLimit(out, 8, async (b) => {
    const where = await locationOf(b.name, b.residency);
    return Boolean(where) && !isRegion(where, residencyOf(b.residency)) && known.has(where);
  });
  return out.filter((_, i) => !elsewhere[i]);
}

export async function createBucket(bucket, { twin = false } = {}) {
  const { name, residency } = checkBucket(bucket);
  const existing = await listBuckets();
  if (existing.some((b) => b.name === name && b.residency === residency)) return { created: false };
  const other = existing.find((b) => b.name === name);
  if (other && !twin) {
    throw new ProviderError(EXIT.ERROR, `A bucket named "${name}" already exists in the ${other.residency} residency. Creating its twin in ${residency} is a migration: ask for it explicitly (twin), never by accident.`, { existing: other });
  }
  const r = residencyOf(residency);
  if (dialect().manager) await manager(); // under an allow-list, nothing is created without it
  try {
    await client(residency).createBucket(name, { locationConstraint: r.region === "us-east-1" || r.region === "auto" ? undefined : r.region });
  } catch (e) {
    // Already ours: only "not created" if it really lives in this region. A provider that
    // shares names across its regions answers the same for a bucket kept elsewhere, and
    // the facade would then record a residency the bucket does not have (rule 1).
    if (e?.s3Code === "BucketAlreadyOwnedByYou") {
      const where = await locationOf(name, residency);
      if (where && isRegion(where, r)) return { created: false };
      throw new ProviderError(EXIT.ERROR, where
        ? `The bucket "${name}" is already yours at this provider, in the region ${where}, and its bucket names hold across all its regions: a bucket in ${residency} needs another name.`
        : `The bucket "${name}" is already yours at this provider, and where it lives could not be checked: it is not recorded in ${residency}. Try again, or choose another name.`);
    }
    // Seen for real on a new Scaleway account (19/09/2026): no payment method, a quota of zero.
    if (e?.s3Code === "TooManyBuckets") {
      throw new ProviderError(EXIT.NOT_CONFIGURED, `The provider refuses a new bucket (TooManyBuckets): the account has reached its bucket quota, or has none yet. A new account usually needs a payment method before its first bucket. Nothing was created.`, { procedure: `${SETUP}#account-ready` });
    }
    if (e?.s3Code === "BucketAlreadyExists") throw new ProviderError(EXIT.ERROR, `The name "${name}" is taken at this provider by someone else: bucket names are shared by all its customers. Choose another one.`);
    throw explain(e, `Creating the bucket "${name}"`);
  }
  // Under an allow-list, a bucket without a policy is open to every key of the provider's
  // project: it gets one at once, naming only the application that manages the storage.
  if (dialect().manager) await writePolicy(client(residency), name, { current: null, others: [], publicRead: false });
  return { created: true };
}

/** How a provider writes bucket policies. AWS's dialect, the S3 default, adds to what the
 *  account's keys may do. Scaleway's is an allow-list: once a bucket has a policy, only the
 *  principals it names keep access, whatever their IAM rights. The application that manages
 *  the storage must then be named in every policy the harness writes, or opening a bucket
 *  to the public would lock it out of that bucket (its objects, its policy, its deletion). */
const DIALECTS = {
  aws: {
    version: "2012-10-17",
    bucket: (name) => `arn:aws:s3:::${name}`,
    objects: (name) => `arn:aws:s3:::${name}/*`,
    manager: null,
  },
  scaleway: {
    version: "2023-04-17",
    bucket: (name) => name,
    objects: (name) => `${name}/*`,
    manager: (principal) => ({ SCW: `application_id:${principal}` }),
  },
};
const dialect = () => DIALECTS[ctx.provider?.policyDialect] ?? DIALECTS.aws;
const OURS = new Set(["HypervibePublicRead", "HypervibeManage"]);

const isPublic = (policy, name) => {
  const objects = [dialect().objects(name), DIALECTS.aws.objects(name)];
  try {
    return (JSON.parse(policy).Statement ?? []).some((s) => s.Effect === "Allow" && (s.Principal === "*" || s.Principal?.AWS === "*") && [].concat(s.Action).includes("s3:GetObject") && [].concat(s.Resource).some((r) => objects.includes(r)));
  } catch {
    return false;
  }
};

/** The application that bears the account key, as the provider's own account API names it
 *  (Scaleway: the application of the API key). Read once per configuration. Null when the
 *  provider has no account API, when the key is a person's, or when the key may not read who
 *  bears it: the ID filed with the keys stays the other way. */
async function bearerApplication() {
  if (ctx.bearerApplication !== undefined) return ctx.bearerApplication;
  let found = null;
  try {
    const who = await accountApi()?.identity();
    if (who?.bearer?.type === "application") found = who.bearer.id;
  } catch {
    // Not readable here: nothing is guessed.
  }
  ctx.bearerApplication = found;
  return found;
}

/** The managing application's ID, which an allow-list policy must name: the one filed with the
 *  account keys when there is one, otherwise the one the provider gives for the key itself, so
 *  that nobody has to copy an identifier the key already carries. */
async function manager() {
  const principal = keys().principal || (await bearerApplication());
  if (!principal) {
    throw new ProviderError(EXIT.NOT_CONFIGURED, "This provider keeps out of a bucket every principal its policy does not name: the ID of the application that manages the storage is needed first, or opening the bucket would lock the harness out of it. Nothing was written.", { procedure: keysProcedure() });
  }
  return dialect().manager(principal);
}

/** The bucket's current policy: its statements other than the harness's own management and
 *  public reading (grants to a project's key are kept among them), and whether it is public. */
async function readPolicy(c, name) {
  const d = dialect();
  let current;
  try {
    current = await c.getBucketPolicy(name);
  } catch (e) {
    if (d.manager && /AccessDenied/.test(e?.s3Code ?? "")) {
      throw new ProviderError(EXIT.ERROR, `The access policy of "${name}" does not name the application that manages the storage, so the provider keeps it out of the bucket. Add it to the policy in the provider's console (the organisation's owner can always edit it), then retry.`);
    }
    throw e;
  }
  if (!current) return { current: null, others: [], publicRead: false };
  let statements;
  try {
    statements = JSON.parse(current).Statement ?? [];
  } catch {
    throw new ProviderError(EXIT.ERROR, `The access policy of "${name}" cannot be read here: change it in the provider's console.`);
  }
  return { current, others: statements.filter((s) => !OURS.has(s.Sid)), publicRead: isPublic(current, name) };
}

/** Writes the policy from its parts. Under an allow-list the managing application is always
 *  named and the policy is never deleted: without one, every key of the provider's project
 *  would reach the bucket, a project's own key included. Elsewhere an empty policy goes. */
async function writePolicy(c, name, { current, others, publicRead }) {
  const d = dialect();
  const owner = d.manager ? await manager() : null;
  const managed = owner ? [{ Sid: "HypervibeManage", Effect: "Allow", Principal: owner, Action: ["s3:*"], Resource: [d.bucket(name), d.objects(name)] }] : [];
  const open = publicRead ? [{ Sid: "HypervibePublicRead", Effect: "Allow", Principal: "*", Action: ["s3:GetObject"], Resource: [d.objects(name)] }] : [];
  if (!d.manager && !others.length && !open.length) {
    if (current) await c.deleteBucketPolicy(name);
    return;
  }
  await c.putBucketPolicy(name, { Version: d.version, Statement: [...others, ...managed, ...open] });
}

/** What a site's own key may do in its bucket: its objects (read, write, delete) and their
 *  listing, and what a large file sent in parts needs. Without the right to abort, an
 *  interrupted upload leaves its parts behind, billed and invisible: the key could start one
 *  (`s3:PutObject`) and was refused the abort (seen for real at Scaleway on 20/09/2026). */
const SITE_ACTIONS = Object.freeze([
  "s3:ListBucket", "s3:GetObject", "s3:PutObject", "s3:DeleteObject",
  "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts", "s3:ListBucketMultipartUploads",
]);

/** A project key's bearer, as a policy names it: an application's ID, nothing else. */
const grantSid = (principal) => `HypervibeApp${principal.replace(/[^A-Za-z0-9]/g, "").slice(0, 32)}`;
function checkPrincipal(principal) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(principal ?? ""))) {
    throw new ProviderError(EXIT.ERROR, `"${principal}" is not an application ID (the console shows it on the application's page, as 8-4-4-4-12 characters). Nothing was written.`);
  }
  return String(principal).toLowerCase();
}

export async function grantAccess(bucket, principal) {
  const { name, residency } = checkBucket(bucket);
  const d = dialect();
  if (!d.manager) throw unsupported("s3", "grantAccess", `${SETUP}#s3-keys`);
  const who = checkPrincipal(principal);
  await manager(); // the managing application's ID first: nothing is written without it
  const c = client(residency);
  const policy = await readPolicy(c, name);
  const sid = grantSid(who);
  const others = policy.others.filter((s) => s.Sid !== sid);
  others.push({ Sid: sid, Effect: "Allow", Principal: d.manager(who), Action: [...SITE_ACTIONS], Resource: [d.bucket(name), d.objects(name)] });
  await writePolicy(c, name, { ...policy, others });
  return { granted: true, principal: who };
}

export async function revokeAccess(bucket, principal) {
  const { name, residency } = checkBucket(bucket);
  const d = dialect();
  if (!d.manager) throw unsupported("s3", "revokeAccess", `${SETUP}#s3-keys`);
  const who = checkPrincipal(principal);
  await manager();
  const c = client(residency);
  const policy = await readPolicy(c, name);
  const sid = grantSid(who);
  const others = policy.others.filter((s) => s.Sid !== sid);
  if (others.length === policy.others.length) return { revoked: false, principal: who };
  await writePolicy(c, name, { ...policy, others });
  return { revoked: true, principal: who };
}
// ── an organisation's projects: a scope of the provider and two key bearers each ─────────
// Enterprise. Where the provider's own account API allows it, each project of an organisation gets
// a scope that holds only its buckets, a MANAGEMENT bearer bounded to that scope (for the
// collaborator's harness) and the bearer of the project's CODE, limited to objects. Rights
// then keep one project's keys out of another's buckets, before any bucket policy.
const ACCESS_ROLES = Object.freeze({
  manage: { suffix: "manage", sets: ["ObjectStorageFullAccess", "ObjectStorageBucketPolicyFullAccess"] },
  site: { suffix: "site", sets: ["ObjectStorageObjectsRead", "ObjectStorageObjectsWrite", "ObjectStorageObjectsDelete"] },
});
// The life of the keys made here is the organisation's business: none when it sets no cap,
// a little less than its cap otherwise (the account client's keyExpiry).
const PROJECT_NAME = /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/;

function accessNames(project) {
  const name = String(project ?? "");
  if (!PROJECT_NAME.test(name)) throw new ProviderError(EXIT.ERROR, `Invalid project name: "${name}" (2 to 40 lowercase letters, digits and dashes).`);
  return { project: name, scope: `hypervibe-${name}`, manage: `hypervibe-${name}-${ACCESS_ROLES.manage.suffix}`, site: `hypervibe-${name}-${ACCESS_ROLES.site.suffix}` };
}

function accountApi() {
  ready();
  if (ctx.provider.account !== "scaleway") return null;
  const k = keys();
  return scalewayAccount({ accessKeyId: k.accessKeyId, secretAccessKey: k.secretAccessKey, fetchImpl: ctx.fetchImpl, ...(ctx.provider.accountApi ? { apiBase: ctx.provider.accountApi } : {}) });
}

/** The organisation's key may not use the account API: a legitimate answer, with the way to
 *  do it by hand or to widen that key's rights. Every other failure stays what it is. */
function byHandIf(e, verb) {
  if (!e?.permission) return e;
  const err = unsupported("s3", verb, `${SETUP}#organisation-project-access`);
  err.message = `${e.message} The procedure says how to give that key the rights, or how to do this by hand.`;
  err.reason = "account-rights";
  return err;
}

const sameRules = (current, wanted) => current.length === wanted.length && wanted.every((w, i) => {
  const c = current[i] ?? {};
  const set = (a) => JSON.stringify([...(a ?? [])].sort());
  return set(c.permission_set_names) === set(w.permission_set_names) && set(c.project_ids) === set(w.project_ids);
});

/** What exists for this project, without a secret: a key's secret is shown once, at creation. */
async function accessState(api, names) {
  const who = await api.identity();
  const org = who.organizationId;
  const scope = await api.findProject(org, names.scope);
  const found = {};
  for (const role of Object.keys(ACCESS_ROLES)) {
    const app = await api.findApplication(org, names[role]);
    if (app && app.id === who.bearer.id) throw new ProviderError(EXIT.ERROR, `"${names[role]}" is the bearer of the organisation's own key: a project's accesses never touch it.`);
    found[role] = { app, held: app ? await api.keysOf(org, app.id) : [] };
  }
  return { who, org, scope, found };
}

const stateOf = ({ scope, found }) => ({
  scope: scope ? { id: scope.id, name: scope.name, created: false } : null,
  bearers: Object.fromEntries(Object.entries(found).map(([role, f]) => [role, f.app ? { id: f.app.id, name: f.app.name, created: false, keys: f.held.length } : null])),
});

/**
 * The scope and the two accesses of a project. Find or create the scope, the bearers and
 * their rights; a fresh pair of keys for each bearer. The answer carries secrets: it goes to
 * a script that files them in the same process, never to a command line (rule 2).
 *
 * @param {string} project
 * @param {{rotate?: boolean, inspect?: boolean}} [opts]
 *   inspect: what exists, nothing created. rotate: new keys although some exist (the older
 *   ones stay valid until removeProjectAccess(project, {oldKeysOnly: true})).
 */
export async function projectAccess(project, { rotate = false, inspect = false } = {}) {
  const api = accountApi();
  if (!api) throw unsupported("s3", "projectAccess", `${SETUP}#organisation-project-access`);
  const names = accessNames(project);
  const secret = secretFor({ preset: "scaleway" });
  try {
    const seen = await accessState(api, names);
    const state = stateOf(seen);
    const inPlace = Boolean(seen.scope) && Object.values(seen.found).every((f) => f.app && f.held.length);
    if (inspect) return { ...state, inPlace };
    // Keys that exist cannot be read again: they are where they were filed.
    if (Object.values(seen.found).some((f) => f.held.length) && !rotate) return { ...state, inPlace, existing: true, variables: [] };

    const undo = []; // what THIS call created, to take back if a later step fails
    const takeBack = async () => {
      for (const step of undo.splice(0).reverse()) await step().catch(() => {}); // once: a second call finds nothing
    };
    try {
      let scope = seen.scope;
      if (!scope) {
        scope = await api.createProject(seen.org, names.scope, `Hypervibe: storage of the project ${names.project}`);
        undo.push(() => api.deleteProject(scope.id));
        state.scope = { id: scope.id, name: scope.name, created: true };
      }
      // null when the organisation lets keys live until they are renewed.
      const expiresAt = await api.keyExpiry(seen.org);
      const minted = {};
      for (const [role, spec] of Object.entries(ACCESS_ROLES)) {
        let app = seen.found[role].app;
        if (!app) {
          const made = await api.createApplication(seen.org, names[role], `Hypervibe: ${role === "manage" ? "manages the storage" : "the code"} of the project ${names.project}`);
          app = made;
          undo.push(() => api.deleteApplication(made.id));
          state.bearers[role] = { id: made.id, name: made.name, created: true, keys: 0 };
        }
        const rules = [{ permission_set_names: spec.sets, project_ids: [scope.id] }];
        const policy = await api.findPolicy(seen.org, names[role]);
        if (!policy) {
          const made = await api.createPolicy({ organizationId: seen.org, name: names[role], description: `Hypervibe: rights of ${names[role]}, on its project's scope only`, applicationId: app.id, rules });
          undo.push(() => api.deletePolicy(made.id));
        } else {
          // Found again: attached to this bearer, with exactly these rights on this scope.
          if (policy.application_id !== app.id) await api.attachPolicy(policy.id, app.id);
          if (!sameRules(await api.rulesOf(policy.id), rules)) await api.setRules(policy.id, rules);
        }
        const key = await api.createKey({ applicationId: app.id, description: `Hypervibe: ${role} of ${names.project}`, expiresAt, defaultProjectId: scope.id });
        undo.push(() => api.deleteKey(key.accessKey));
        minted[role] = key;
        state.bearers[role].keys += 1;
      }
      return {
        ...state,
        inPlace: true,
        existing: false,
        expiresAt,
        previousKeys: Object.fromEntries(Object.entries(seen.found).map(([role, f]) => [role, f.held.length])),
        // What the project's space carries, under the names each side reads them by.
        variables: [
          { name: secret.env.accessKeyId[0], value: minted.manage.accessKey, secret: true },
          { name: secret.env.secretAccessKey[0], value: minted.manage.secretKey, secret: true },
          { name: secret.env.principal[0], value: state.bearers.manage.id, secret: false },
          { name: ENV.accessKeyId, value: minted.site.accessKey, secret: true },
          { name: ENV.secretAccessKey, value: minted.site.secretKey, secret: true },
          { name: ACCESS_ENV.sitePrincipal, value: state.bearers.site.id, secret: false },
        ],
        /** The keys of this call cannot be filed: take them (and what came with them) back. */
        takeBack,
      };
    } catch (e) {
      await takeBack();
      throw e;
    }
  } catch (e) {
    throw byHandIf(e, "projectAccess");
  }
}

/**
 * Removes a project's accesses: its keys, its bearers, their rights, then its scope, which the
 * provider only deletes empty (its buckets are destroyed first, by `destroy`).
 * @param {string} project
 * @param {{oldKeysOnly?: boolean}} [opts]  after a rotation: every key but each bearer's newest
 * @returns {Promise<{removed: string[], kept: {what: string, why: string}[]}>}
 */
export async function removeProjectAccess(project, { oldKeysOnly = false } = {}) {
  const api = accountApi();
  if (!api) throw unsupported("s3", "removeProjectAccess", `${SETUP}#organisation-project-access`);
  const names = accessNames(project);
  try {
    const seen = await accessState(api, names);
    const removed = [];
    const kept = [];
    for (const role of Object.keys(ACCESS_ROLES)) {
      const { app, held } = seen.found[role];
      const newestFirst = [...held].sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
      for (const k of oldKeysOnly ? newestFirst.slice(1) : newestFirst) {
        await api.deleteKey(k.accessKey);
        removed.push(`a key of ${names[role]}`);
      }
      if (oldKeysOnly) continue;
      if (app) {
        await api.deleteApplication(app.id);
        removed.push(`the bearer ${names[role]}`);
      }
      // Deleting a bearer leaves its rights without a principal: they go too.
      const policy = await api.findPolicy(seen.org, names[role]);
      if (policy) {
        await api.deletePolicy(policy.id);
        removed.push(`the rights ${names[role]}`);
      }
    }
    if (!oldKeysOnly && seen.scope) {
      try {
        await api.deleteProject(seen.scope.id);
        removed.push(`the scope ${names.scope}`);
      } catch (e) {
        if (e?.permission) throw e;
        kept.push({ what: `the scope ${names.scope}`, why: e.message });
      }
    }
    return { removed, kept };
  } catch (e) {
    throw byHandIf(e, "removeProjectAccess");
  }
}

// ── the place of a project's weekly exports (lot 7, step 6c) ────────────────
const noTakeBack = async () => {};

/**
 * The bucket of a project's exports, made if it is not there (in the residency asked, the
 * preset's default otherwise), and the values of the key the person made for it
 * (meta.exportKeyByHand). Under an allow-list (Scaleway), that key's application has rights on
 * objects only, and this module names it in the policy of the exports bucket alone: every other
 * bucket the harness made keeps it out. Elsewhere, the key is limited by the provider's own
 * means. The bucket stays whatever follows. The caller checks the values before filing them
 * (scripts/storage/export-key.mjs), whoever made the key.
 * @param {string} project
 * @param {{residency?: string, rotate?: boolean, inspect?: boolean,
 *          key?: {accessKeyId: string, secretAccessKey: string, principal?: string}|null}} [o]
 */
export async function exportPlace(project, { residency, rotate = false, inspect = false, key = null } = {}) {
  ready();
  const name = String(project ?? "");
  if (!PROJECT_NAME.test(name)) throw new ProviderError(EXIT.ERROR, `Invalid project name: "${name}" (2 to 40 lowercase letters, digits and dashes).`);
  const where = residency ?? ctx.residencies.find((r) => r.default)?.id;
  const bucket = { name: exportBucket(name), residency: where };
  checkBucket(bucket);
  const there = (await listBuckets({ residency: where })).some((b) => b.name === bucket.name);
  if (inspect) return { bucket, created: false, exists: there, existing: Boolean(key), values: null, takeBack: noTakeBack };
  const allowList = Boolean(dialect().manager);
  const byHand = (why) => new ProviderError(EXIT.NOT_CONFIGURED, why, { reason: "made-by-hand", procedure: meta.exportKeyByHand.procedure, bucket: bucket.name, principal: allowList });
  if (rotate) {
    throw byHand(`The exports' key of ${name} is made by the person, at ${ctx.provider.displayName}: to renew it, make a new one, file it in place of the old one, delete the old one there, then run this again without asking for a new key. Nothing was changed.`);
  }
  let created = false;
  if (!there) created = (await createBucket(bucket)).created;
  const what = allowList ? "an application with rights on objects only, and its key" : `a key limited to the bucket ${bucket.name}`;
  if (!key?.accessKeyId || !key?.secretAccessKey) {
    throw byHand(`The exports' key of ${name} is made by the person, at ${ctx.provider.displayName} (${what}), for the bucket ${bucket.name}${created ? ", made just now" : ""}; then it is filed, and this is run again.`);
  }
  if (allowList) {
    if (!key.principal) throw byHand(`The exports' key of ${name} is filed without the ID of its application: this provider lets a key into a bucket only when the bucket's policy names its application. File the ID with the key, then run this again.`);
    // Named in the policy of the exports bucket, and of no other.
    await grantAccess(bucket, key.principal);
  }
  const r = residencyOf(where);
  return {
    bucket,
    created,
    existing: true,
    values: { endpoint: r.endpoint, region: r.region, bucket: bucket.name, accessKeyId: key.accessKeyId, secretAccessKey: key.secretAccessKey },
    takeBack: noTakeBack,
  };
}

const addressOf = (name, r) => (ctx.provider.publicUrl ? ctx.provider.publicUrl(name, r.region) : `${r.endpoint.replace(/\/$/, "")}/${name}`);

export async function connectionSettings(bucket) {
  const { name, residency } = checkBucket(bucket);
  const r = residencyOf(residency);
  let policy = null;
  try {
    policy = await client(residency).getBucketPolicy(name);
  } catch {
    policy = null; // a provider without policies: the address stays unknown, not public
  }
  const open = policy ? isPublic(policy, name) : false;
  return {
    endpoint: r.endpoint,
    region: r.region,
    forcePathStyle: ctx.provider.pathStyle,
    bucket: name,
    publicUrl: open ? addressOf(name, r) : null,
    publicUrlKind: open ? "provider" : null,
  };
}

export async function setPublicAccess(bucket, enabled) {
  const { name, residency } = checkBucket(bucket);
  const c = client(residency);
  try {
    await writePolicy(c, name, { ...(await readPolicy(c, name)), publicRead: enabled });
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    if (/NotImplemented|MalformedPolicy|InvalidPolicyDocument|AccessDenied/.test(e?.s3Code ?? "") || e?.status === 501) {
      throw unsupported("s3", "setPublicAccess", `${SETUP}#public-access`);
    }
    throw explain(e, `Changing the public access of "${name}"`);
  }
  return enabled
    ? { publicUrl: addressOf(name, residencyOf(residency)), publicUrlKind: "provider", productionProcedure: `${SETUP}#custom-domain` }
    : { publicUrl: null, publicUrlKind: null };
}

const CORS_METHODS = ["GET", "PUT", "POST", "HEAD", "DELETE"];
export async function setCors(bucket, { origins = [], methods = ["GET", "PUT"] } = {}) {
  const { name, residency } = checkBucket(bucket);
  const bad = origins.filter((o) => !/^https?:\/\/[^/\s*]+$/.test(String(o)));
  if (!origins.length || bad.length) {
    throw new ProviderError(EXIT.ERROR, `CORS needs the exact origins of the site (https://example.com, http://localhost:3000), never a wildcard or a path${bad.length ? `: ${bad.join(", ")}` : ""}.`);
  }
  const wrong = methods.filter((m) => !CORS_METHODS.includes(m));
  if (wrong.length) throw new ProviderError(EXIT.ERROR, `Unknown CORS method: ${wrong.join(", ")}.`);
  try {
    await client(residency).putBucketCors(name, [{ origins, methods, headers: ["*"], exposeHeaders: ["ETag"], maxAgeSeconds: 3600 }]);
  } catch (e) {
    throw explain(e, `Setting the CORS of "${name}"`);
  }
  return { origins, methods };
}

// ── a site's own key, made by the harness (decided on 19/11/2026) ───────────
// Where the provider's account API makes bearers and keys (the Scaleway preset), the key the
// site's code reaches its bucket with is made here, as the harness already makes the key a
// repository deploys with and the bearer of a database's connection. Until then a person made
// it by hand, in six steps of the provider's console (SETUP.md#scaleway-project-key, kept as the
// way by hand when the account's key may not make keys).
//
// What bounds it to the project's bucket, and to nothing else:
//   - its bearer is the bucket's own (`hypervibe-<bucket>-site`), with rights on OBJECTS only
//     (never on buckets, their settings or their policies), on the provider Project that holds
//     the bucket, which is the one the account's key prefers (where `create` made the bucket);
//   - the bucket's access policy, an allow-list, names that bearer (grantAccess), and every other
//     bucket the harness made names only who manages it: the key is refused there;
//   - a bucket of that Project that has NO access policy would let in any key with rights on the
//     Project, this one included. Such a bucket is not the harness's: nothing is made while one
//     exists, and they are named (`reason: "not-bounded"`), since "limited to its bucket" would
//     then be false.
// The key is tried on its bucket before anything is written (a read), and everything this call
// made is taken back when it does not reach it, or when the project's .env cannot be written.
//
// To prove on a real account (nothing here could, the recette runs against stand-ins): that a
// bucket made by the account's key lives in the Project that key prefers (`default_project_id`);
// how long a new bearer's rights take to reach the storage (the waits below); that a bucket
// without a policy is reached by a key with rights on its Project (the premise of the refusal).

/** The bearer of a site's key, named after its bucket: one bearer per bucket. */
export const siteBearerName = (bucket) => `hypervibe-${bucket}-site`;
/** How long a new key is given to reach its bucket: tried at once, then after these waits (ms). */
const SETTLE_WAITS = [0, 2000, 5000, 10000];

/** The project's .env, as lines; a variable's line replaced in place, or added at the end. */
function writeProjectEnv(dir, values) {
  const file = join(dir, ".env");
  const raw = existsSync(file) ? readFileSync(file, "utf8") : "";
  const nl = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw === "" ? [] : raw.replace(/\r?\n$/, "").split(/\r?\n/);
  for (const [key, value] of Object.entries(values)) {
    const line = dotenvLine(key, value);
    const at = lines.findIndex((l) => l.startsWith(`${key}=`));
    if (at >= 0) lines[at] = line;
    else lines.push(line);
  }
  writeFileSync(file, `${lines.join(nl)}${nl}`, { encoding: "utf8", mode: 0o600 });
}

/** The value the project's .env holds under this name, or null. */
function envValue(dir, name) {
  const file = join(dir, ".env");
  if (!existsSync(file)) return null;
  const line = readFileSync(file, "utf8").split(/\r?\n/).find((l) => l.startsWith(`${name}=`));
  const v = line ? line.slice(name.length + 1).trim().replace(/^(["'])(.*)\1$/, "$2") : "";
  return v || null;
}

/** Whether the project's .env already holds a value under each of these names. */
function envHolds(dir, names) {
  const file = join(dir, ".env");
  if (!existsSync(file)) return false;
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  return names.every((n) => lines.some((l) => l.startsWith(`${n}=`) && l.slice(n.length + 1).trim() !== ""));
}

/**
 * The site's own key for one bucket, written straight into the project's .env under the
 * project's names (rule 2): never returned, never printed.
 * @param {{name: string, residency: string}} bucket
 * @param {{dir: string, names: {accessKeyId: string, secretAccessKey: string}, rotate?: boolean, retireOld?: boolean}} project
 *   rotate: a new key although the project already holds one (the older ones keep working until
 *   retired). retireOld: every key of the bearer but its newest is deleted (once the site online
 *   reads the new one), nothing else is made.
 * @returns {Promise<{written: string[], existing: boolean, bearer: object, keyExpiresAt: string|null, previousKeys: number, retired: number}>}
 */
export async function provideCredentials(bucket, { dir, names, makeKey = false, rotate = false, retireOld = false } = {}) {
  ready();
  // A project's own key is made in the provider's console wherever this module has no account
  // API to make it with, and wherever the harness does not ask for it (`makeKey`: a person's
  // harness does; an organisation's projects get their keys through projectAccess, with a scope
  // of their own): the procedure says how.
  const byHand = ctx.provider?.keysProcedure === "scaleway" ? `${SETUP}#scaleway-project-key` : `${SETUP}#s3-keys`;
  if (!makeKey || ctx.provider?.account !== "scaleway") throw unsupported("s3", "provideCredentials", byHand);
  const { name, residency } = checkBucket(bucket);
  const api = accountApi();
  if (!dir || !names?.accessKeyId || !names?.secretAccessKey) throw new ProviderError(EXIT.ERROR, "The project's folder and the two names its code reads the key under are required: nothing was made.");
  await manager(); // the ID of who manages the storage first: no policy is written without it
  const undo = []; // what THIS call made, taken back when a later step fails
  const takeBack = async () => {
    for (const step of undo.splice(0).reverse()) await step().catch(() => {});
  };
  try {
    const who = await api.identity();
    const org = who.organizationId;
    const projectId = who.defaultProjectId;
    if (!projectId) {
      throw Object.assign(unsupported("s3", "provideCredentials", byHand), { message: "The account's key names no preferred Project, so the Project that holds the bucket is not known: the site's key cannot be bounded to it from here. The procedure says how to make it by hand.", reason: "no-project" });
    }
    const all = await listBuckets();
    if (!all.some((b) => b.name === name && b.residency === residency)) {
      throw new ProviderError(EXIT.NOT_FOUND, `No bucket "${name}" in ${residency} for this account: the site's key is made for a bucket that exists. Nothing was made.`);
    }
    const bearer = siteBearerName(name);
    let app = await api.findApplication(org, bearer);
    if (app && app.id === who.bearer.id) throw new ProviderError(EXIT.ERROR, `"${bearer}" is the bearer of the account's own key: a site's key never touches it.`);
    const held = app ? await api.keysOf(org, app.id) : [];
    const report = () => ({ id: app.id, name: bearer });

    // After a rotation, once the site online reads the new key: the older ones go.
    if (retireOld) {
      if (!app || held.length < 2) return { written: [], existing: Boolean(held.length), bearer: app ? report() : null, keyExpiresAt: null, previousKeys: held.length, retired: 0 };
      const newestFirst = [...held].sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
      for (const k of newestFirst.slice(1)) await api.deleteKey(k.accessKey);
      return { written: [], existing: true, bearer: report(), keyExpiresAt: newestFirst[0].expiresAt ?? null, previousKeys: held.length, retired: held.length - 1 };
    }
    // Already there: a key that exists cannot be read again, it is where it was written. The
    // names alone prove nothing: after a change of provider the .env still carries the previous
    // provider's key under them, and the facade answered "existing" while the bucket refused it
    // (26/11/2026). The access key there must be one of this bearer's.
    const inEnv = envValue(dir, names.accessKeyId);
    if (held.length && inEnv && held.some((k) => k.accessKey === inEnv) && envHolds(dir, [names.secretAccessKey]) && !rotate) {
      await grantAccess({ name, residency }, app.id);
      return { written: [], existing: true, bearer: report(), keyExpiresAt: [...held].map((k) => k.expiresAt).filter(Boolean).sort().at(-1) ?? null, previousKeys: held.length, retired: 0 };
    }

    // Nothing is made while a bucket of the same Project would let the new key in.
    const open = [];
    const unread = [];
    for (const other of all) {
      if (other.name === name && other.residency === residency) continue;
      try {
        if (!(await client(other.residency).getBucketPolicy(other.name))) open.push(other);
      } catch (e) {
        // A policy that keeps even who manages the storage out is a policy: the key stays out too.
        if (!/AccessDenied/.test(e?.s3Code ?? "")) unread.push(other);
      }
    }
    if (open.length || unread.length) {
      const said = (list) => list.map((b) => `${b.name} (${b.residency})`).join(", ");
      throw new ProviderError(
        EXIT.ERROR,
        `The site's key of "${name}" would not be limited to it: ${open.length ? `${said(open)} ${open.length > 1 ? "have" : "has"} no access policy, and a key with rights on the provider Project reaches such a bucket` : ""}${open.length && unread.length ? "; " : ""}${unread.length ? `the access policy of ${said(unread)} could not be read` : ""}. Nothing was made. Give each of them an access policy (the procedure says how, and what it changes for whoever reads them today), then run this again.`,
        { reason: "not-bounded", buckets: [...open, ...unread].map((b) => ({ name: b.name, residency: b.residency })), procedure: byHand },
      );
    }

    let created = false;
    if (!app) {
      app = await api.createApplication(org, bearer, `Hypervibe: the site's own key for the bucket ${name}`);
      created = true;
      const made = app;
      undo.push(() => api.deleteApplication(made.id));
    }
    // Rights on objects only, on the Project that holds the bucket.
    const rules = [{ permission_set_names: [...ACCESS_ROLES.site.sets], project_ids: [projectId] }];
    const policy = await api.findPolicy(org, bearer);
    if (!policy) {
      const made = await api.createPolicy({ organizationId: org, name: bearer, description: `Hypervibe: rights of ${bearer}, on objects only`, applicationId: app.id, rules });
      undo.push(() => api.deletePolicy(made.id));
    } else {
      if (policy.application_id !== app.id) await api.attachPolicy(policy.id, app.id);
      if (!sameRules(await api.rulesOf(policy.id), rules)) await api.setRules(policy.id, rules);
    }
    // null when the organisation lets keys live until they are renewed.
    const expiresAt = await api.keyExpiry(org);
    const key = await api.createKey({ applicationId: app.id, description: `Hypervibe: the site's key for ${name}`, expiresAt, defaultProjectId: projectId });
    undo.push(() => api.deleteKey(key.accessKey));
    // Named in the policy of its bucket, and of no other.
    await grantAccess({ name, residency }, app.id);
    if (created) undo.push(() => revokeAccess({ name, residency }, app.id));

    // Tried before anything is written: the key lists its bucket (a read).
    const r = residencyOf(residency);
    const probe = s3Client({ endpoint: r.endpoint, region: r.region, forcePathStyle: ctx.provider.pathStyle, accessKeyId: key.accessKey, secretAccessKey: key.secretKey, fetchImpl: ctx.fetchImpl });
    let reached = false;
    let last = null;
    for (const wait of ctx.provider.settleWaits ?? SETTLE_WAITS) {
      if (wait > 0) await new Promise((done) => setTimeout(done, wait));
      try {
        await probe.listObjects(name, { max: 1 });
        reached = true;
        break;
      } catch (e) {
        last = e;
      }
    }
    if (!reached) {
      await takeBack();
      throw new ProviderError(EXIT.ERROR, `The key made for "${name}" does not reach it (${last?.status ?? "?"}${last?.s3Code ? ` ${last.s3Code}` : ""}): the bucket may live in another provider Project than the one the account's key prefers. Everything made for it was taken back. The procedure says how to make the key by hand.`, { reason: "not-reaching", procedure: byHand });
    }
    try {
      writeProjectEnv(dir, { [names.accessKeyId]: key.accessKey, [names.secretAccessKey]: key.secretKey });
    } catch (e) {
      await takeBack();
      throw new ProviderError(EXIT.ERROR, `The site's key of "${name}" could not be written in the project's .env (${e?.message ?? e}): everything made for it was taken back.`);
    }
    return {
      written: [names.accessKeyId, names.secretAccessKey],
      existing: false,
      bearer: { ...report(), created },
      // The day the key ends, where the organisation caps the life of its keys: the site stops
      // reading its files that day, so the skill puts it on the clock.
      keyExpiresAt: key.expiresAt ?? expiresAt ?? null,
      // Keys made before this one keep working until they are retired (retireOld).
      previousKeys: held.length,
      retired: 0,
    };
  } catch (e) {
    await takeBack();
    if (e?.permission) {
      const err = unsupported("s3", "provideCredentials", byHand);
      err.message = `${e.message} The account's key may not make a bearer and its key here: the procedure says how to make the site's key by hand, or which right to add to the account's key.`;
      err.reason = "account-rights";
      throw err;
    }
    throw e;
  }
}

/** What goes with a bucket that is destroyed: the bearer of its site's key, that bearer's keys and
 *  its rights. Never throws: what could not be removed is said. */
async function removeSiteBearer(name) {
  if (ctx.provider?.account !== "scaleway") return null;
  const removed = [];
  try {
    const api = accountApi();
    const who = await api.identity();
    const bearer = siteBearerName(name);
    const app = await api.findApplication(who.organizationId, bearer);
    const policy = await api.findPolicy(who.organizationId, bearer);
    if (!app && !policy) return null;
    if (app && app.id === who.bearer.id) return null;
    if (app) {
      for (const k of await api.keysOf(who.organizationId, app.id)) {
        await api.deleteKey(k.accessKey);
        removed.push("a key");
      }
      await api.deleteApplication(app.id);
      removed.push(`the bearer ${bearer}`);
    }
    // Deleting a bearer leaves its rights without a principal: they go too.
    if (policy) {
      await api.deletePolicy(policy.id);
      removed.push(`the rights ${bearer}`);
    }
    return { removed, left: null };
  } catch (e) {
    // An account's key that may not read bearers never made one here: nothing to say. Anything
    // else, or a removal that stopped midway, is said.
    if (e?.permission && !removed.length) return null;
    if (e?.code === EXIT.NOT_CONFIGURED && !removed.length) return null;
    return { removed, left: `the bearer ${siteBearerName(name)} of the site's key, its keys or its rights could not be removed (${e?.message ?? e}): delete them in the provider's console (the keys reach nothing any more, and stay listed there)` };
  }
}

/** Objects through the management keys, which are S3 keys here. */
export function objectAccess(bucket) {
  const { name, residency } = checkBucket(bucket);
  const c = () => client(residency);
  return {
    async list() {
      try {
        return await c().listObjects(name);
      } catch (e) {
        throw explain(e, `Listing the objects of "${name}"`);
      }
    },
    async get(key) {
      try {
        return await c().getObject(name, key);
      } catch (e) {
        if (e?.s3Code === "UnaddressableKey") throw new ProviderError(EXIT.ERROR, e.message, { reason: "unaddressable-key" });
        throw Object.assign(explain(e, `Reading "${key}"`), { status: e?.status });
      }
    },
    async put(key, bytes, contentType = "application/octet-stream") {
      try {
        await c().putObject(name, key, Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes), contentType);
      } catch (e) {
        if (e?.s3Code === "UnaddressableKey") throw new ProviderError(EXIT.ERROR, e.message, { reason: "unaddressable-key" });
        throw explain(e, `Writing "${key}"`);
      }
    },
    async delete(key) {
      try {
        await c().deleteObject(name, key);
      } catch (e) {
        if (e?.s3Code === "UnaddressableKey") throw new ProviderError(EXIT.ERROR, e.message, { reason: "unaddressable-key" });
        throw explain(e, `Deleting "${key}"`);
      }
    },
  };
}

export async function destroyBucket(bucket, { confirm, backedUp } = {}) {
  const { name, residency } = checkBucket(bucket);
  if (String(confirm ?? "").trim() !== name) {
    throw new ProviderError(EXIT.ERROR, `Destroying "${name}" (${residency}) and everything in it cannot be undone: the exact name must be repeated to confirm.`, { reason: "confirmation-required" });
  }
  if (backedUp !== true && backedUp !== "refused") {
    throw new ProviderError(EXIT.ERROR, `No backup covers "${name}": back it up first, or record the person's explicit refusal of one.`, { reason: "backup-required" });
  }
  const objects = objectAccess({ name, residency });
  const listed = await objects.list();
  let deleted = 0;
  const failed = [];
  for (const o of listed) {
    try {
      await objects.delete(o.key);
      deleted += 1;
    } catch (e) {
      failed.push({ key: o.key, error: e.message });
    }
  }
  if (failed.length) {
    throw new ProviderError(EXIT.ERROR, `${failed.length} object(s) of "${name}" could not be deleted: the bucket is kept.`, { reason: "objects-remaining", objectsDeleted: deleted, failed: failed.slice(0, 20) });
  }
  try {
    await client(residency).deleteBucket(name);
  } catch (e) {
    throw Object.assign(explain(e, `Deleting the emptied bucket "${name}"`), { reason: "bucket-delete-failed", objectsDeleted: deleted });
  }
  // The bearer of the site's key the harness made for this bucket goes with it (its keys, its
  // rights): nothing of a destroyed bucket stays listed at the provider. Said, never fatal.
  const access = await removeSiteBearer(name);
  return { objectsDeleted: deleted, ...(access ? { siteKeyRemoved: access.removed, ...(access.left ? { siteKeyLeft: access.left } : {}) } : {}) };
}

// ── common verbs ────────────────────────────────────────────────────────────
/** What the account keys must be allowed, in the provider's own words where its console names it
 *  (its sheet: #scaleway, #s3-keys), else in plain words. */
const NEEDS = "create, list and delete buckets; read, write and delete objects; set bucket policies and CORS";
const RIGHTS = Object.freeze({
  scaleway: { rights: ["ObjectStorageFullAccess", "ObjectStorageBucketPolicyFullAccess"], procedure: `${SETUP}#rights` },
  ovh: { rights: ["ObjectStore operator"], procedure: `${SETUP}#s3-keys` },
});

export function requirements() {
  const secret = ctx.provider?.secret ? { ...meta.secret, ...ctx.provider.secret } : meta.secret;
  const known = RIGHTS[ctx.provider?.preset] ?? null;
  return { clis: [], secrets: [{ ...secret, ...(known ?? { need: NEEDS, procedure: `${SETUP}#s3-keys` }) }] };
}

export async function status() {
  try {
    ready();
  } catch (e) {
    return { signedIn: false, account: null, storageEnabled: null, detail: e.message, procedure: e.procedure };
  }
  const first = ctx.residencies.find((r) => r.default) ?? ctx.residencies[0];
  try {
    await client(first.id).listBuckets();
    // Where the provider's account API says what a key may do, its rights are read too, never
    // supposed (19/11/2026): the sets a bucket and its access policy need, on the key's Project.
    const account = accountApi();
    const known = RIGHTS[ctx.provider?.preset] ?? null;
    const rights = account && known ? await keyReadiness(account, known.rights.map((set) => ({ set })), known.procedure) : {};
    return { signedIn: true, account: `${ctx.provider.displayName} (${first.id})`, storageEnabled: true, ...rights };
  } catch (e) {
    if (e.code === EXIT.LOCKED || e.code === EXIT.EXPIRED || e.code === EXIT.NOT_CONFIGURED) throw e;
    const why = explain(e, "Reaching the provider");
    // Keys refused: not signed in, and the procedure says how to file working ones. A
    // provider that cannot be reached is an error, not a sign-in state.
    if (why.procedure) return { signedIn: false, account: null, storageEnabled: null, detail: why.message, procedure: why.procedure };
    throw why;
  }
}

export async function quotas() {
  const buckets = await listBuckets();
  return {
    available: true,
    metrics: [{ name: "buckets", used: buckets.length, limit: null, unit: "buckets", scope: "account" }],
    note: "the storage used and its limits are not published through the S3 API: see the provider's console",
    breakdown: buckets.map((b) => ({ label: `${b.name} (${b.residency})`, createdAt: b.createdAt })),
  };
}

export function rules({ residency } = {}) {
  // Written into a project's CLAUDE.md, hence in French, like the rules of the database and of the
  // sending (revue finale, 2.16).
  const lines = [
    "Stockage : toute opération sur le compartiment (création, liste, ouverture au public, CORS, suppression) passe par la façade du stockage du harnais, qui porte la résidence. Jamais une commande propre au fournisseur tapée à la main.",
  ];
  const r = residency && ctx.provider ? ctx.residencies.find((x) => x.id === residency) : null;
  if (r) lines.push(`Le compartiment vit à ${r.label} (région \`${r.region}\`) : son point d'accès S3 est \`${r.endpoint}\`, et chaque appel signe pour cette région.`);
  return lines;
}

/** The provider's registry entry, worded for the residency. A provider described only by
 *  its endpoint has none: it is declared by hand. */
export function subprocessor({ residency } = {}) {
  ready();
  const reg = ctx.provider.registry;
  const r = residency ? ctx.residencies.find((x) => x.id === residency) : null;
  if (!reg) return { key: null, residency: residency ?? null, euResident: Boolean(r?.eu), note: "a provider described by its endpoint has no registry entry of its own: declare it by hand", entry: null };
  const eu = r ? r.eu : true;
  const whereFr = r ? `région ${r.label}` : "dans l'Union européenne";
  const whereEn = r ? `region ${r.label}` : "in the European Union";
  const entry = {
    key: reg.key,
    name: reg.name,
    address: reg.address,
    country: reg.country,
    purpose: `Stockage et distribution de fichiers (objets binaires uploadés), ${whereFr}`,
    dataTypes: ["Fichiers uploadés par les utilisateurs", "Métadonnées (nom, type MIME, taille)"],
    retention: "Durée de vie du compte (suppression sur demande)",
    legalBasis: "Exécution du contrat (art. 6.1.b RGPD)",
    isEUResident: eu,
    transferMechanism: eu ? null : `Fichiers stockés hors de l'Union européenne (${r.label})`,
    privacyUrl: reg.privacyUrl,
    i18n: {
      en: {
        purpose: `File storage and distribution (uploaded binary objects), ${whereEn}`,
        dataTypes: ["User-uploaded files", "Metadata (name, MIME type, size)"],
        retention: "Account lifetime (deletion on request)",
        legalBasis: "Contract performance (Art. 6.1.b GDPR)",
        ...(eu ? {} : { transferMechanism: `Files stored outside the European Union (${r.label})` }),
      },
    },
  };
  return { key: reg.key, residency: residency ?? null, euResident: eu, note: eu ? "European provider, files kept in the European Union." : null, entry };
}
