// index.mjs - The storage module for Cloudflare R2 (scripts/storage/contract.mjs).
//
// The management plane goes through the Cloudflare REST API, with the account token the
// facade hands over (the vault's for the person or the administrator, the project's for a
// collaborator): this module never looks for a secret itself. No CLI: wrangler cannot list
// objects, and it reads its token from an environment the vault migration emptied.
//
// Residency is R2's jurisdiction. "eu" is the strict EU jurisdiction (objects never leave
// the Union), "global" lets Cloudflare place the bucket. They are separate namespaces: the
// same name can exist in both, and a call that forgets the jurisdiction sees the other one.
// So the jurisdiction travels on every call (header `cf-r2-jurisdiction`) and in the S3
// endpoint (`<account>.eu.r2.cloudflarestorage.com`), and it is never inferred.
//
// Careful with the objects endpoints: a failed delete can answer HTTP 200 with
// `success: false`. Every response body is read, never the status alone.

import { EXIT, ProviderError, unsupported } from "../../../stack/contract.mjs";
import { BUCKET_NAME, exportBucket } from "../../contract.mjs";

const API = "https://api.cloudflare.com/client/v4";
const SETUP = "scripts/storage/providers/r2/SETUP.md";

export const meta = {
  capability: "storage",
  provider: "r2",
  displayName: "Cloudflare R2",
  /** What the person pays, said before a bucket is created (checked 2026-05-08). */
  freeTier: {
    summary: "10 GB stored, 1 million writes and 10 million reads per month, downloads free of charge; beyond that, about $0.015 per GB stored and per month",
    url: "https://developers.cloudflare.com/r2/pricing/",
    checked: "2026-05-08",
  },
  /** What the provider costs (stack/contract.mjs, costProblems), the same figures and the same
   *  day as `freeTier` and as the sheet's "Before you start": one place for the stack's list and
   *  for the configurator. */
  costs: {
    checked: "2026-05-08",
    source: "https://developers.cloudflare.com/r2/pricing/",
    free: "10 GB stored, 1 million writes and 10 million reads a month, downloads free of charge; a payment card is asked the first time the storage is turned on, and nothing is charged within the allowance",
    billedWhen: ["storage or operations beyond the monthly free allowance"],
    prices: [{ item: "Storage beyond 10 GB", amount: 0.015, currency: "USD", per: "GB and month, about" }],
  },
  /** The management credential, and where each harness finds it: the vault item for the
   *  person or the administrator, the project's environment for a collaborator. */
  secret: { item: "CLOUDFLARE", field: "api_token", env: ["CLOUDFLARE_API_TOKEN", "CF_API_TOKEN"], label: "the Cloudflare API token" },
  /** How the project's manifest records an R2 bucket (kind and residency field), since
   *  before the contract. Kept as it is: a manifest is read by every version of the
   *  harness in an organisation, older ones included. */
  manifest: {
    kinds: ["r2-bucket"],
    residencyOf: (entry) => (entry.jurisdiction === "eu" ? "eu" : "global"),
    record: (bucket) => ({ kind: "r2-bucket", fields: { jurisdiction: bucket.residency } }),
  },
  /** For a diagnostic only, when the manifest does not record a bucket: the jurisdiction
   *  the endpoint's host suggests. Never used to create, list, copy or destroy (rule 1). */
  residencyHint: (settings) => {
    const host = (() => {
      try {
        return new URL(String(settings?.endpoint ?? "")).host;
      } catch {
        return "";
      }
    })();
    if (/\.eu\.r2\.cloudflarestorage\.com$/i.test(host)) return "eu";
    if (/\.r2\.cloudflarestorage\.com$/i.test(host)) return "global";
    return null;
  },
  unsupported: {
    copyBucket: `${SETUP}#copy-between-residencies`,
    // A project's key is an API token limited to its bucket, made in the dashboard.
    projectAccess: `${SETUP}#organisation-project-access`,
    removeProjectAccess: `${SETUP}#organisation-project-access`,
    grantAccess: `${SETUP}#s3-keys`,
    revokeAccess: `${SETUP}#s3-keys`,
    // The export's key is revoked where the person made it, in the dashboard.
    removeExportPlace: `${SETUP}#export-key`,
  },
  /** The exports' key is an API token limited to their bucket, made by the person in the
   *  dashboard (the harness never asks for the right to make tokens): exportPlace takes it, made
   *  and filed, and makes the bucket it is limited to. */
  exportKeyByHand: { procedure: `${SETUP}#export-key`, page: "https://dash.cloudflare.com/?to=/:account/r2/api-tokens" },
  // Carried by the facade for every module, from the verbs below and the S3 data plane.
  notApplicable: ["inventory", "snapshot", "remove"],
};

// ── configuration (set by the facade, in-process only) ─────────────────────
let ctx = { credential: null, accountId: null, fetchImpl: null, account: null };

/** @param {{credential: () => string, options?: {accountId?: string}, projectEnv?: object, fetchImpl?: typeof fetch}} c */
export function configure({ credential, options = {}, projectEnv = {}, fetchImpl } = {}) {
  const wanted = options.accountId ?? projectEnv.CLOUDFLARE_ACCOUNT_ID ?? null;
  ctx = {
    credential,
    accountId: wanted && /^[0-9a-f]{32}$/.test(String(wanted).trim()) ? String(wanted).trim() : null,
    fetchImpl: fetchImpl ?? fetch,
    account: null,
    // How long a request may take, its answer read whole (recettes only).
    timeoutMs: Number.isFinite(options.timeoutMs) ? options.timeoutMs : null,
  };
}

function token() {
  const value = typeof ctx.credential === "function" ? ctx.credential() : ctx.credential;
  if (!value) throw new ProviderError(EXIT.NOT_CONFIGURED, "The Cloudflare API token is not readable here: nothing was checked.");
  return value;
}

async function call(path, { method = "GET", residency, body, bytes, contentType, raw = false, timeoutMs = ctx.timeoutMs ?? 30000 } = {}) {
  const headers = { Authorization: `Bearer ${token()}` };
  if (residency === "eu") headers["cf-r2-jurisdiction"] = "eu";
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (bytes !== undefined) headers["Content-Type"] = contentType || "application/octet-stream";
  let res;
  try {
    res = await ctx.fetchImpl(`${API}${path}`, {
      method,
      headers,
      body: bytes !== undefined ? bytes : body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new ProviderError(EXIT.ERROR, `Cloudflare did not answer (${e.name === "TimeoutError" ? "timeout" : e.message}).`);
  }
  if (raw) return res;
  // The answer is read under the same delay: one cut by it, or cut by the network, is a failure
  // that says so, never an empty answer (C4 of the final review: a list read whole as "nothing").
  const where = `${method} ${path.split("?")[0]}`;
  const text = await res.text().catch((e) => {
    if (e?.name === "TimeoutError" || e?.name === "AbortError") throw new ProviderError(EXIT.ERROR, `Cloudflare did not answer in time (timeout, ${where}).`);
    throw new ProviderError(EXIT.ERROR, `Cloudflare's answer was cut before its end (${e?.message ?? "network"}, ${where}).`);
  });
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { ok: res.ok && json?.success !== false, status: res.status, json, errors: json?.errors ?? [] };
}

const describe = (r) => {
  const e = r.errors[0];
  return e ? `HTTP ${r.status}, ${e.code ?? ""} ${e.message ?? ""}`.trim() : `HTTP ${r.status}`;
};
const notEnabled = (r) => r.errors.some((e) => e.code === 10042 || /enable R2|not enabled|purchase R2|subscription|sign up for R2/i.test(String(e.message)));
const enc = encodeURIComponent;
/** An object key in a URL path. A "." or ".." segment would be rewritten by the URL parser
 *  before the request leaves ("a/../b" reaches "b": a delete would hit another object), so
 *  such a key is refused, never sent. */
function encodeKey(key) {
  const segments = String(key).split("/");
  if (segments.some((s) => s === "." || s === "..")) {
    throw new ProviderError(EXIT.ERROR, `The key "${key}" has a "." or ".." segment: it cannot be addressed through the API unchanged. Handle it in the dashboard.`, { reason: "unaddressable-key" });
  }
  return segments.map(encodeURIComponent).join("/");
}

function checkBucket(bucket) {
  const name = String(bucket?.name ?? "");
  if (!BUCKET_NAME.test(name)) throw new ProviderError(EXIT.ERROR, `Invalid bucket name: "${name}" (3 to 63 lowercase letters, digits and dashes).`);
  checkResidency(bucket?.residency);
  return { name, residency: bucket.residency };
}
function checkResidency(residency) {
  if (!RESIDENCIES.some((r) => r.id === residency)) {
    throw new ProviderError(EXIT.ERROR, `Unknown residency "${residency}" for Cloudflare R2 (${RESIDENCIES.map((r) => r.id).join(", ")}): it is always said, never guessed.`);
  }
}

async function account() {
  if (ctx.account) return ctx.account;
  const r = await call("/accounts?per_page=50");
  if (!r.ok) throw new ProviderError(EXIT.ERROR, `The Cloudflare token was refused (${describe(r)}): expired, revoked, or without access to an account. Nothing was checked.`);
  const accounts = Array.isArray(r.json?.result) ? r.json.result : [];
  // Several accounts and none named: the first of a list is never taken (C7, lot 8, step 6e). A
  // token can reach a person's own account and an organisation's: a bucket made in the wrong one
  // is a project's files in someone else's account.
  if (!ctx.accountId && accounts.length > 1) {
    throw new ProviderError(
      EXIT.NOT_CONFIGURED,
      `The Cloudflare token sees ${accounts.length} accounts (${accounts.map((a) => `${a.name ?? "?"} [${a.id}]`).join(", ")}): the account is chosen, never guessed. Name it in the project's environment (CLOUDFLARE_ACCOUNT_ID). Nothing was done.`,
      { procedure: `${SETUP}#account`, accounts: accounts.map((a) => ({ id: a.id, name: a.name ?? null })) },
    );
  }
  const found = ctx.accountId ? accounts.find((a) => a.id === ctx.accountId) : accounts[0];
  if (!found) {
    throw new ProviderError(EXIT.ERROR, ctx.accountId
      ? `The Cloudflare token does not reach the account this project names (${ctx.accountId}).`
      : "The Cloudflare token sees no account.");
  }
  ctx.account = { id: found.id, name: found.name ?? null };
  return ctx.account;
}

// ── management plane ────────────────────────────────────────────────────────
const RESIDENCIES = Object.freeze([
  { id: "eu", label: "European Union, strict jurisdiction: the files never leave the EU", eu: true, default: true },
  { id: "global", label: "Automatic location chosen by Cloudflare, anywhere in the world", eu: false },
]);

export function residencies() {
  return RESIDENCIES.map((r) => ({ ...r }));
}

export async function listBuckets({ residency } = {}) {
  const acc = await account();
  const out = [];
  for (const res of residency ? [residency] : RESIDENCIES.map((r) => r.id)) {
    checkResidency(res);
    let cursor = null;
    for (let page = 0; page < 100; page += 1) {
      const q = new URLSearchParams({ per_page: "1000", ...(cursor ? { cursor } : {}) });
      const r = await call(`/accounts/${acc.id}/r2/buckets?${q}`, { residency: res });
      if (!r.ok) {
        if (notEnabled(r)) {
          throw new ProviderError(EXIT.NOT_CONFIGURED, "R2 is not enabled on this Cloudflare account.", { verb: "listBuckets", procedure: `${SETUP}#enable-r2` });
        }
        throw new ProviderError(EXIT.ERROR, `Listing the buckets failed (${describe(r)}): nothing can be concluded about what exists.`);
      }
      const buckets = r.json?.result?.buckets ?? [];
      for (const b of buckets) out.push({ name: b.name, residency: res, createdAt: b.creation_date ?? null });
      const next = r.json?.result_info?.cursor;
      if (!next || !buckets.length || next === cursor) break;
      cursor = next;
    }
  }
  return out;
}

export async function createBucket(bucket, { twin = false } = {}) {
  const { name, residency } = checkBucket(bucket);
  const existing = await listBuckets();
  if (existing.some((b) => b.name === name && b.residency === residency)) return { created: false };
  const other = existing.find((b) => b.name === name);
  if (other && !twin) {
    throw new ProviderError(EXIT.ERROR, `A bucket named "${name}" already exists in the ${other.residency} residency. Creating its twin in ${residency} is a migration: ask for it explicitly (twin), never by accident.`, { existing: other });
  }
  const acc = await account();
  const r = await call(`/accounts/${acc.id}/r2/buckets`, { method: "POST", residency, body: { name } });
  if (!r.ok) {
    if (r.status === 409) return { created: false };
    throw new ProviderError(EXIT.ERROR, `Creating the bucket "${name}" failed (${describe(r)}).`);
  }
  const answered = r.json?.result?.jurisdiction;
  if (residency === "eu" && answered && answered !== "eu") {
    throw new ProviderError(EXIT.ERROR, `Cloudflare created "${name}" outside the EU jurisdiction (${answered}): delete it, the residency asked for was not kept.`);
  }
  return { created: true };
}

async function publicUrlOf(acc, name, residency) {
  const custom = await call(`/accounts/${acc.id}/r2/buckets/${enc(name)}/domains/custom`, { residency });
  if (custom.ok) {
    const list = custom.json?.result?.domains ?? (Array.isArray(custom.json?.result) ? custom.json.result : []);
    const live = list.find((d) => d.enabled);
    if (live?.domain) return { publicUrl: `https://${live.domain}`, publicUrlKind: "custom" };
  }
  const managed = await call(`/accounts/${acc.id}/r2/buckets/${enc(name)}/domains/managed`, { residency });
  if (managed.ok && managed.json?.result?.enabled && managed.json.result.domain) {
    return { publicUrl: `https://${managed.json.result.domain}`, publicUrlKind: "development" };
  }
  return { publicUrl: null, publicUrlKind: null };
}

/** The S3 endpoint of a jurisdiction of the account. */
const endpointOf = (acc, residency) => `https://${acc.id}.${residency === "eu" ? "eu." : ""}r2.cloudflarestorage.com`;

export async function connectionSettings(bucket) {
  const { name, residency } = checkBucket(bucket);
  const acc = await account();
  return {
    endpoint: endpointOf(acc, residency),
    region: "auto",
    // Path-style works at every jurisdiction's endpoint; a virtual host under the EU one
    // is not certain to carry a certificate.
    forcePathStyle: true,
    bucket: name,
    ...(await publicUrlOf(acc, name, residency)),
  };
}

export async function setPublicAccess(bucket, enabled) {
  const { name, residency } = checkBucket(bucket);
  const acc = await account();
  const r = await call(`/accounts/${acc.id}/r2/buckets/${enc(name)}/domains/managed`, { method: "PUT", residency, body: { enabled: Boolean(enabled) } });
  if (!r.ok) throw new ProviderError(EXIT.ERROR, `Changing the public access of "${name}" failed (${describe(r)}).`);
  const domain = r.json?.result?.domain;
  return enabled
    ? { publicUrl: domain ? `https://${domain}` : null, publicUrlKind: "development", productionProcedure: `${SETUP}#custom-domain` }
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
  const acc = await account();
  const r = await call(`/accounts/${acc.id}/r2/buckets/${enc(name)}/cors`, {
    method: "PUT",
    residency,
    body: { rules: [{ allowed: { origins, methods, headers: ["*"] }, exposeHeaders: ["ETag"], maxAgeSeconds: 3600 }] },
  });
  if (!r.ok) throw new ProviderError(EXIT.ERROR, `Setting the CORS of "${name}" failed (${describe(r)}).`);
  return { origins, methods };
}

export function provideCredentials() {
  // The account token cannot mint an R2 key unless it may create API tokens, which the
  // harness never asks for. The person creates it in the dashboard, and types it in the
  // window: it never goes through the conversation.
  throw unsupported("r2", "provideCredentials", `${SETUP}#s3-keys`);
}

// ── the place of a project's weekly exports (lot 7, step 6c) ────────────────
const PROJECT_NAME = /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/;
const noTakeBack = async () => {};

/**
 * The bucket of a project's exports, made if it is not there (in the residency asked, the EU by
 * default), and the values of the key the person made for it, limited to it alone
 * (meta.exportKeyByHand): the harness cannot make one, nor a second one (`rotate`). The bucket
 * stays whatever follows: the person's key is limited to it, by its identity. The values are
 * checked by the caller before they are filed (scripts/storage/export-key.mjs), whoever made
 * the key.
 * @param {string} project
 * @param {{residency?: string, rotate?: boolean, inspect?: boolean,
 *          key?: {accessKeyId: string, secretAccessKey: string}|null}} [o]
 */
export async function exportPlace(project, { residency = "eu", rotate = false, inspect = false, key = null } = {}) {
  const name = String(project ?? "");
  if (!PROJECT_NAME.test(name)) throw new ProviderError(EXIT.ERROR, `Invalid project name: "${name}" (2 to 40 lowercase letters, digits and dashes).`);
  const bucket = { name: exportBucket(name), residency };
  checkBucket(bucket);
  const there = (await listBuckets({ residency })).some((b) => b.name === bucket.name);
  if (inspect) return { bucket, created: false, exists: there, existing: Boolean(key), values: null, takeBack: noTakeBack };
  const byHand = (why) => new ProviderError(EXIT.NOT_CONFIGURED, why, { reason: "made-by-hand", procedure: meta.exportKeyByHand.procedure, page: meta.exportKeyByHand.page, bucket: bucket.name });
  if (rotate) {
    throw byHand(`The exports' key of ${name} is made by the person, in the Cloudflare dashboard: to renew it, make a new one limited to ${bucket.name}, file it in place of the old one, revoke the old one there, then run this again without asking for a new key. Nothing was changed.`);
  }
  let created = false;
  if (!there) created = (await createBucket(bucket)).created;
  if (!key?.accessKeyId || !key?.secretAccessKey) {
    throw byHand(`The exports' key of ${name} is made by the person, in the Cloudflare dashboard, limited to the bucket ${bucket.name}${created ? ", made just now" : ""}; then it is filed, and this is run again.`);
  }
  const acc = await account();
  return {
    bucket,
    created,
    existing: true,
    values: { endpoint: endpointOf(acc, residency), region: "auto", bucket: bucket.name, accessKeyId: key.accessKeyId, secretAccessKey: key.secretAccessKey },
    takeBack: noTakeBack,
  };
}

/** Objects through the management credential, for a machine that does not hold the
 *  project's S3 keys (a backup before a deletion, an administrator's purge, a restore). */
export function objectAccess(bucket) {
  const { name, residency } = checkBucket(bucket);
  return {
    async list() {
      const acc = await account();
      const objects = [];
      let cursor = null;
      for (let page = 0; page < 10000; page += 1) {
        const q = new URLSearchParams({ per_page: "1000", ...(cursor ? { cursor } : {}) });
        const r = await call(`/accounts/${acc.id}/r2/buckets/${enc(name)}/objects?${q}`, { residency });
        if (!r.ok) throw new ProviderError(r.status === 404 ? EXIT.NOT_FOUND : EXIT.ERROR, `Listing the objects of "${name}" failed (${describe(r)}).`);
        for (const o of r.json?.result ?? []) objects.push({ key: o.key, size: Number(o.size ?? 0) });
        if (!r.json?.result_info?.is_truncated) break;
        cursor = r.json.result_info.cursor;
        if (!cursor) break;
      }
      return objects;
    },
    async get(key) {
      const acc = await account();
      const res = await call(`/accounts/${acc.id}/r2/buckets/${enc(name)}/objects/${encodeKey(key)}`, { residency, raw: true, timeoutMs: 300000 });
      if (!res.ok) throw new ProviderError(res.status === 404 ? EXIT.NOT_FOUND : EXIT.ERROR, `Reading "${key}" failed (HTTP ${res.status}).`);
      return Buffer.from(await res.arrayBuffer());
    },
    async put(key, bytes, contentType = "application/octet-stream") {
      const acc = await account();
      const r = await call(`/accounts/${acc.id}/r2/buckets/${enc(name)}/objects/${encodeKey(key)}`, {
        method: "PUT", residency, bytes: Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes), contentType, timeoutMs: 300000,
      });
      if (!r.ok) throw new ProviderError(EXIT.ERROR, `Writing "${key}" failed (${describe(r)}).`);
    },
    async delete(key) {
      const acc = await account();
      const r = await call(`/accounts/${acc.id}/r2/buckets/${enc(name)}/objects/${encodeKey(key)}`, { method: "DELETE", residency });
      if (!r.ok) throw new ProviderError(EXIT.ERROR, `Deleting "${key}" failed (${describe(r)}${r.json?.success === false && r.status === 200 ? ", answered 200 with success:false" : ""}).`);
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
  const acc = await account();
  const r = await call(`/accounts/${acc.id}/r2/buckets/${enc(name)}`, { method: "DELETE", residency });
  if (!r.ok) throw new ProviderError(EXIT.ERROR, `The objects are deleted, but not the bucket "${name}" (${describe(r)}).`, { reason: "bucket-delete-failed", objectsDeleted: deleted });
  return { objectsDeleted: deleted };
}

// ── common verbs ────────────────────────────────────────────────────────────
/** The account token's lines this module needs, as Cloudflare's token page names them (its sheet,
 *  #key): its buckets, the analytics its quotas read, and the accounts the token reaches, listed
 *  as the zone's sheet says. The token is the zone's and the clock's too: /start-hypervibe-code makes it once
 *  with every module's lines (scripts/stack/account-keys.mjs). */
/** How Cloudflare's token page fills itself from its address, every line already ticked
 *  (developers.cloudflare.com/fundamentals/api/how-to/account-owned-token-template/): a JSON list
 *  of {key, type} in `permissionGroupKeys`, all accounts and all zones. A key the page does not know
 *  is DROPPED SILENTLY: each one below was read at the source, in the permission groups the
 *  dashboard loads (GET /user/tokens/permission_groups, 11/11/2026), whose `label` is the key
 *  followed by its level ("dns_write" is dns / edit, "cache_purge" cache / purge). The page was
 *  opened down to its summary with the whole stack's lines: every line ticked, at its level. */
const KEY_FILL = Object.freeze({ page: "https://dash.cloudflare.com/profile/api-tokens", list: "permissionGroupKeys", params: { accountId: "*", zoneId: "all" }, name: "name", keys: {
  "Account · Workers R2 Storage · Edit": { key: "workers_r2", type: "edit" },
  "Account · Account Analytics · Read": { key: "account_analytics", type: "read" },
  "User · Memberships · Read": { key: "memberships", type: "read" },
} });
export function requirements() {
  return {
    clis: [],
    secrets: [{ ...meta.secret, rights: ["Account · Workers R2 Storage · Edit", "Account · Account Analytics · Read", "User · Memberships · Read"], page: "https://dash.cloudflare.com/profile/api-tokens", fill: KEY_FILL, procedure: `${SETUP}#key` }],
  };
}

export async function status() {
  let acc;
  try {
    acc = await account();
  } catch (e) {
    if (e.code === EXIT.LOCKED || e.code === EXIT.EXPIRED) throw e;
    return { signedIn: false, account: null, storageEnabled: null, detail: e.message };
  }
  try {
    await listBuckets({ residency: "global" });
    return { signedIn: true, account: acc.name ?? acc.id, storageEnabled: true };
  } catch (e) {
    if (e.code === EXIT.NOT_CONFIGURED) return { signedIn: true, account: acc.name ?? acc.id, storageEnabled: false, procedure: e.procedure };
    return { signedIn: true, account: acc.name ?? acc.id, storageEnabled: null, detail: e.message };
  }
}

/** The free tier, as published (checked 2026-05-08, https://developers.cloudflare.com/r2/pricing/). */
const FREE_TIER = { storageGB: 10, classAOps: 1000000, classBOps: 10000000 };
/** Standard storage beyond the free tier, per GB-month (the same page, read on 23/10/2026). */
const STANDARD_USD_PER_GB_MONTH = 0.015;
const GB = 1073741824;
const CLASS_A = new Set(["ListBuckets", "PutBucket", "ListObjects", "PutObject", "CopyObject", "CompleteMultipartUpload", "CreateMultipartUpload", "LifecycleStorageTierTransition", "ListMultipartUploads", "UploadPart", "UploadPartCopy", "ListParts", "PutBucketEncryption", "PutBucketCors", "PutBucketLifecycleConfiguration"]);
const FREE_OPS = new Set(["DeleteObject", "DeleteBucket", "AbortMultipartUpload"]);

/** The account's storage for this month, against the free tier. Storage is the LATEST
 *  sample of each bucket, summed (a `max` over the account returned the largest bucket
 *  alone: 8.5 GB reported for 10.2 GB stored, 13/09/2026). A bucket whose latest sample
 *  lags the newest by more than 3 hours has been deleted. Each bucket comes back with its own
 *  size and number of objects, the largest first, and the storage beyond the free tier with its
 *  cost for the month (the corrective 3.4.16 / 2.4.15, reported in R5c). */
export async function quotas({ now = new Date() } = {}) {
  const acc = await account();
  const buckets = await listBuckets();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const r = await call("/graphql", {
    method: "POST",
    body: {
      query: `query R2Usage($accountTag: String!, $storageStart: String!, $start: String!, $end: String!) {
        viewer { accounts(filter: { accountTag: $accountTag }) {
          r2StorageAdaptiveGroups(limit: 10000, filter: { datetime_geq: $storageStart, datetime_leq: $end }, orderBy: [datetime_DESC]) {
            max { payloadSize metadataSize objectCount } dimensions { bucketName datetime } }
          r2OperationsAdaptiveGroups(limit: 100, filter: { datetime_geq: $start, datetime_leq: $end }) {
            sum { requests } dimensions { actionType } }
        } } }`,
      variables: {
        accountTag: acc.id,
        storageStart: new Date(now.getTime() - 6 * 3600 * 1000).toISOString(),
        start: monthStart.toISOString(),
        end: now.toISOString(),
      },
    },
  });
  const data = r.status === 200 ? r.json?.data?.viewer?.accounts?.[0] : null;
  const metrics = [];
  let note = null;
  // Each bucket counted ({name, bytes, objects}), the largest first; null when nothing was measured.
  let perBucket = [];
  let bytes = null;
  if (data) {
    const latest = new Map();
    for (const row of data.r2StorageAdaptiveGroups ?? []) {
      const b = row?.dimensions?.bucketName;
      const at = Date.parse(row?.dimensions?.datetime ?? "");
      if (!b || Number.isNaN(at)) continue;
      if (!latest.has(b) || at > latest.get(b).at) latest.set(b, { at, bytes: (row.max?.payloadSize || 0) + (row.max?.metadataSize || 0), objects: Number.isFinite(row.max?.objectCount) ? row.max.objectCount : null });
    }
    const newest = Math.max(0, ...[...latest.values()].map((v) => v.at));
    perBucket = [...latest].filter(([, v]) => newest - v.at <= 3 * 3600 * 1000).map(([name, v]) => ({ name, bytes: v.bytes, objects: v.objects })).sort((a, b) => b.bytes - a.bytes);
    if (latest.size) bytes = perBucket.reduce((s, v) => s + v.bytes, 0);
    let classA = 0;
    let classB = 0;
    for (const row of data.r2OperationsAdaptiveGroups ?? []) {
      const action = row.dimensions?.actionType;
      const n = row.sum?.requests || 0;
      if (CLASS_A.has(action)) classA += n;
      else if (!FREE_OPS.has(action)) classB += n;
    }
    if (latest.size) metrics.push({ name: "storage", used: bytes / GB, limit: FREE_TIER.storageGB, unit: "GB", scope: "account-month" });
    else note = "no storage sample yet (new account, or too little use)";
    metrics.push({ name: "writes (class A operations)", used: classA, limit: FREE_TIER.classAOps, unit: "ops", scope: "account-month" });
    metrics.push({ name: "reads (class B operations)", used: classB, limit: FREE_TIER.classBOps, unit: "ops", scope: "account-month" });
  } else {
    note = `usage analytics unavailable (${describe(r)})`;
  }
  metrics.push({ name: "buckets", used: buckets.length, limit: null, unit: "buckets", scope: "account" });
  // Each bucket with its size and its number of objects, the largest first: the account's sum said
  // that storage was filling up, never which bucket. The analytics name a bucket without its
  // residency: a name kept in both gets the size the analytics give that name. A bucket the
  // analytics do not measure yet (created in the last hours) has no size, rather than 0; one
  // measured but missing from the list comes without a residency. Read only: nothing here deletes.
  const measured = new Map(perBucket.map((b) => [b.name, b]));
  const listed = new Set(buckets.map((b) => b.name));
  const rows = [
    ...buckets.map((b) => ({ name: b.name, residency: b.residency, createdAt: b.createdAt ?? null, size: measured.get(b.name) ?? null })),
    ...perBucket.filter((b) => !listed.has(b.name)).map((b) => ({ name: b.name, residency: null, createdAt: null, size: b })),
  ];
  const breakdown = rows
    .map((b) => ({
      label: b.residency === "eu" ? `${b.name} (EU)` : b.name,
      bucket: b.name,
      residency: b.residency,
      storageGB: b.size ? Math.round((b.size.bytes / GB) * 1000) / 1000 : null,
      objects: b.size ? b.size.objects : null,
      createdAt: b.createdAt,
    }))
    .sort((a, b) => (b.storageGB ?? -1) - (a.storageGB ?? -1));
  // The storage beyond the free tier at Standard storage's published price, if the size stays the
  // same all month (R2 bills GB-months); the operations are not counted here.
  const overGB = bytes === null ? null : Math.max(0, bytes / GB - FREE_TIER.storageGB);
  const cost = overGB === null
    ? { status: "unavailable", note: "R2's size is not measured: no estimate." }
    : {
        status: "estimated",
        currency: "USD",
        projected: Math.round(overGB * STANDARD_USD_PER_GB_MONTH * 100) / 100,
        note: overGB > 0
          ? `${Math.round(overGB * 100) / 100} GB beyond the free ${FREE_TIER.storageGB} GB, at $${STANDARD_USD_PER_GB_MONTH} per GB-month, if the size stays the same all month (operations not counted).`
          : `Under the free ${FREE_TIER.storageGB} GB: $0 for the storage (operations not counted).`,
      };
  return { available: true, metrics, note, breakdown, cost };
}

/** Lines for the CLAUDE.md of a project that stores its files here. */
export function rules({ residency } = {}) {
  // Written into a project's CLAUDE.md, hence in French, like the rules of the database and of the
  // sending (revue finale, 2.16).
  const lines = [
    "Stockage : toute opération sur le compartiment (création, liste, ouverture au public, CORS, suppression) passe par la façade du stockage du harnais, qui porte la résidence. Jamais une commande `wrangler r2` tapée à la main.",
  ];
  if (residency === "eu") {
    lines.push("R2 dans la juridiction UE stricte : une commande `wrangler r2` sur ce compartiment sans `-J eu` cherche dans l'autre juridiction et répond « bucket not found ». Son point d'accès S3 porte `.eu.`.");
  }
  return lines;
}

/** The entry of the privacy registry, worded for the residency chosen. The legal entity
 *  stays American whatever the residency (hence `isEUResident: false`); what the EU
 *  jurisdiction changes is where the files are stored, and that is what the entry says.
 *  French at the root, as every entry of the registry, with its English translation. */
export function subprocessor({ residency } = {}) {
  const eu = residency === "eu";
  const entry = {
    key: "cloudflare-r2",
    name: "Cloudflare, Inc.",
    address: "101 Townsend Street, San Francisco, CA 94107, USA",
    country: "US",
    purpose: eu
      ? "Stockage et distribution de fichiers (objets binaires uploadés), dans la juridiction européenne de R2 : les fichiers ne quittent pas l'Union européenne"
      : "Stockage et distribution de fichiers (objets binaires uploadés)",
    dataTypes: ["Fichiers uploadés par les utilisateurs", "Métadonnées (nom, type MIME, taille)"],
    retention: "Durée de vie du compte (suppression sur demande)",
    legalBasis: "Exécution du contrat (art. 6.1.b RGPD)",
    isEUResident: false,
    transferMechanism: eu
      ? "Fichiers stockés dans l'Union européenne (juridiction européenne de R2). Entité juridique américaine : clauses contractuelles types (CCT)"
      : "Clauses contractuelles types (CCT)",
    privacyUrl: "https://www.cloudflare.com/privacypolicy/",
    i18n: {
      en: {
        purpose: eu
          ? "File storage and distribution (uploaded binary objects), in the European jurisdiction of R2: the files do not leave the European Union"
          : "File storage and distribution (uploaded binary objects)",
        dataTypes: ["User-uploaded files", "Metadata (name, MIME type, size)"],
        retention: "Account lifetime (deletion on request)",
        legalBasis: "Contract performance (Art. 6.1.b GDPR)",
        transferMechanism: eu
          ? "Files stored in the European Union (European jurisdiction of R2). American legal entity: Standard Contractual Clauses (SCC)"
          : "Standard Contractual Clauses (SCC)",
      },
    },
  };
  return {
    key: entry.key,
    residency: residency ?? null,
    euResident: eu,
    note: eu ? "Strict EU jurisdiction of R2: the stored files never leave the European Union." : null,
    entry,
  };
}
