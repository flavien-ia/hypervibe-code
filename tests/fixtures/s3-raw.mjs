// s3-raw.mjs - A signed S3 request the harness's neutral client has no verb for, for the
// recettes and the live trials. The harness never sends a file in parts, but a site's code
// does (any large upload), so what a site's own key may do with multipart uploads is checked
// through here. Same signature and same addressing rule as the client (scripts/storage/s3.mjs).
//
//   const r = await s3Raw(settings, "POST", bucket, "big.bin", { query: { uploads: "" } });
//   r -> { status, code, text }      code: the S3 error code, or null; never throws on a refusal
//   uploadIdOf(r.text)               the identifier a started multipart upload answers with

import { createHash } from "node:crypto";
import { canonicalQuery, signV4, uriEncode } from "../../scripts/storage/s3.mjs";

/** settings: {endpoint, region, forcePathStyle, accessKeyId, secretAccessKey, fetchImpl?} */
export async function s3Raw(settings, method, bucket, key = "", { query = {}, body = null } = {}) {
  const { endpoint, region = "auto", forcePathStyle = false, accessKeyId, secretAccessKey, fetchImpl = fetch } = settings;
  const base = new URL(endpoint);
  const encodedKey = key ? uriEncode(key, true) : "";
  const host = forcePathStyle ? base.host : `${bucket}.${base.host}`;
  const path = forcePathStyle ? `/${uriEncode(bucket)}${encodedKey ? `/${encodedKey}` : ""}` : `/${encodedKey}`;
  const payload = body === null ? Buffer.alloc(0) : Buffer.from(body);
  const payloadHash = createHash("sha256").update(payload).digest("hex");
  const signed = signV4({ method, host, path, query, headers: {}, payloadHash, region, accessKeyId, secretAccessKey });
  const { host: _host, ...headers } = signed; // fetch derives Host from the URL
  const qs = canonicalQuery(query);
  const res = await fetchImpl(`${base.protocol}//${host}${path}${qs ? `?${qs}` : ""}`, { method, headers, body: payload.length ? payload : undefined });
  const text = await res.text().catch(() => "");
  return { status: res.status, code: /<Code>([^<]+)<\/Code>/.exec(text)?.[1] ?? null, text };
}

export const uploadIdOf = (text) => /<UploadId>([^<]+)<\/UploadId>/.exec(String(text ?? ""))?.[1] ?? null;
