// s3-web.js - A small S3 client in web-standard JavaScript, for a job the clock runs.
//
// The harness has an S3 client of its own (scripts/storage/s3.mjs), written for Node. A job of
// the clock runs WHERE THE CLOCK RUNS, and takes nothing from a host (scripts/clock/runtime/
// job-modules.mjs): this one is written with fetch and Web Crypto alone. It signs the way the
// other does (AWS Signature Version 4, the payload hashed), which a recette holds: the same
// request signed by both gives the same signature.
//
// Only what a backup needs: list a bucket's objects, read an object's size, delete an object,
// and send a file in several parts (a multipart upload: start, parts, complete, abort, and the
// uploads left unfinished). One bucket, addressed by its own host, as the provider's presets do.

const encoder = new TextEncoder();
const bytesOf = (data) => (typeof data === "string" ? encoder.encode(data) : data);
const hex = (buffer) => Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, "0")).join("");

export async function sha256Hex(data) {
  return hex(await crypto.subtle.digest("SHA-256", bytesOf(data)));
}

async function hmac(key, text) {
  const k = await crypto.subtle.importKey("raw", bytesOf(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, encoder.encode(text)));
}

/** RFC 3986 encoding, the one the signature signs: everything but A-Z a-z 0-9 - _ . ~ is
 *  escaped, and "/" too unless `keepSlash` (an object's key keeps its slashes in a path). */
export function uriEncode(value, keepSlash = false) {
  let out = "";
  for (const byte of encoder.encode(String(value))) {
    const ch = String.fromCharCode(byte);
    out += /[A-Za-z0-9\-_.~]/.test(ch) || (keepSlash && ch === "/") ? ch : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

/** The canonical query string: names and values encoded, then sorted. */
export function canonicalQuery(query = {}) {
  return Object.entries(query)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => [uriEncode(k), uriEncode(v)])
    .sort(([a, va], [b, vb]) => (a < b ? -1 : a > b ? 1 : va < vb ? -1 : va > vb ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
}

/**
 * Signs a request (AWS Signature Version 4) and returns every header to send, `host` included.
 * `path` is already encoded. The payload's hash is always sent: a provider checks the body
 * against it.
 * @param {{method: string, host: string, path: string, query?: object, headers?: object,
 *          payloadHash: string, region: string, accessKeyId: string, secretAccessKey: string, date: Date}} req
 */
export async function signV4(req) {
  const amzDate = req.date.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = amzDate.slice(0, 8);
  const headers = { host: req.host, "x-amz-date": amzDate, "x-amz-content-sha256": req.payloadHash };
  for (const [k, v] of Object.entries(req.headers ?? {})) headers[k.toLowerCase()] = String(v);
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((k) => `${k}:${String(headers[k]).trim().replace(/\s+/g, " ")}\n`).join("");
  const signedHeaders = names.join(";");
  const canonicalRequest = [req.method, req.path, canonicalQuery(req.query), canonicalHeaders, signedHeaders, req.payloadHash].join("\n");
  const scope = `${day}/${req.region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonicalRequest)].join("\n");
  let key = await hmac(`AWS4${req.secretAccessKey}`, day);
  for (const part of [req.region, "s3", "aws4_request"]) key = await hmac(key, part);
  const signature = hex(await hmac(key, stringToSign));
  return { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${req.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}` };
}

const unescapeXml = (s) =>
  String(s)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");
const escapeXml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const tag = (xml, name) => {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? unescapeXml(m[1]) : null;
};

/** An error of the S3 API: its status and its code (NoSuchBucket, AccessDenied...). Its message
 *  carries the provider's words, cut short: what reads it treats them as data. */
export class S3Error extends Error {
  constructor(what, status, code, message) {
    super(`S3 ${what} -> ${status}${code ? ` ${code}` : ""}${message ? `: ${String(message).slice(0, 200)}` : ""}`);
    this.name = "S3Error";
    this.status = status;
    this.s3Code = code ?? null;
  }
}

/**
 * A client for ONE bucket.
 * @param {{endpoint: string, region: string, bucket: string, accessKeyId: string, secretAccessKey: string,
 *          fetch: typeof fetch, date: () => Date}} o
 *   date: the present moment, for the signature (a provider refuses a request signed for another time)
 */
export function s3Web({ endpoint, region, bucket, accessKeyId, secretAccessKey, fetch: send, date }) {
  if (!endpoint || !region || !bucket || !accessKeyId || !secretAccessKey) throw new Error("s3Web needs an endpoint, a region, a bucket and a pair of keys");
  const base = new URL(endpoint);
  const host = `${bucket}.${base.host}`;

  function pathOf(key) {
    if (key === undefined) return "/";
    // A "." or ".." segment is rewritten by every URL parser before the request leaves: such a
    // key is refused, never sent.
    if (String(key).split("/").some((seg) => seg === "." || seg === "..")) throw new S3Error("key", 400, "UnaddressableKey", "a key with a . or .. segment cannot be sent unchanged");
    return `/${uriEncode(key, true)}`;
  }

  async function call(method, key, { query = {}, body = null, headers = {} } = {}) {
    const path = pathOf(key);
    const payload = body === null ? new Uint8Array(0) : bytesOf(body);
    const signed = await signV4({ method, host, path, query, headers, payloadHash: await sha256Hex(payload), region, accessKeyId, secretAccessKey, date: date() });
    const { host: _host, ...toSend } = signed; // fetch derives Host from the URL, which carries the same value
    const qs = canonicalQuery(query);
    const res = await send(`${base.protocol}//${host}${path}${qs ? `?${qs}` : ""}`, { method, headers: toSend, body: payload.length ? payload : undefined });
    if (!res.ok) {
      const text = method === "HEAD" ? "" : await res.text().catch(() => "");
      throw new S3Error(`${method} ${key === undefined ? "the bucket" : "an object"}`, res.status, tag(text, "Code"), tag(text, "Message"));
    }
    return res;
  }

  return {
    /** Every object under a prefix (all the pages): [{key, size}]. */
    async list(prefix) {
      const objects = [];
      let token = null;
      for (let page = 0; page < 10000; page += 1) {
        const query = { "list-type": "2", ...(prefix ? { prefix } : {}), ...(token ? { "continuation-token": token } : {}) };
        const xml = await (await call("GET", undefined, { query })).text();
        for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) objects.push({ key: tag(m[1], "Key"), size: Number(tag(m[1], "Size") ?? 0) });
        if (tag(xml, "IsTruncated") !== "true") break;
        token = tag(xml, "NextContinuationToken");
        if (!token) break;
      }
      return objects;
    },
    /** An object's size, or null when the bucket holds no such object. */
    async sizeOf(key) {
      try {
        const res = await call("HEAD", key);
        const n = Number(res.headers.get("content-length"));
        return Number.isFinite(n) ? n : null;
      } catch (e) {
        if (e?.status === 404) return null;
        throw e;
      }
    },
    async remove(key) {
      await call("DELETE", key);
    },
    /** A file sent in several parts: its identifier. */
    async begin(key, contentType = "application/octet-stream") {
      const xml = await (await call("POST", key, { query: { uploads: "" }, headers: { "content-type": contentType } })).text();
      const id = tag(xml, "UploadId");
      if (!id) throw new S3Error("POST an upload", 200, "NoUploadId", "the provider started an upload without naming it");
      return id;
    },
    /** One part (the first is number 1): what the provider answers to name it at the end. */
    async part(key, uploadId, number, bytes) {
      const res = await call("PUT", key, { query: { partNumber: String(number), uploadId }, body: bytes });
      const etag = res.headers.get("etag");
      if (!etag) throw new S3Error("PUT a part", 200, "NoETag", "the provider took a part without naming it");
      return { number, etag };
    },
    /** The parts put together into the object. A provider may answer 200 and an error inside. */
    async complete(key, uploadId, parts) {
      const body = `<CompleteMultipartUpload>${parts.map((p) => `<Part><PartNumber>${p.number}</PartNumber><ETag>${escapeXml(p.etag)}</ETag></Part>`).join("")}</CompleteMultipartUpload>`;
      const xml = await (await call("POST", key, { query: { uploadId }, body, headers: { "content-type": "application/xml" } })).text();
      if (/<Error>/.test(xml)) throw new S3Error("POST the end of an upload", 200, tag(xml, "Code"), tag(xml, "Message"));
    },
    async abort(key, uploadId) {
      await call("DELETE", key, { query: { uploadId } });
    },
    /** The uploads started and never finished, under a prefix: [{key, uploadId, initiated}]. */
    async unfinished(prefix) {
      const xml = await (await call("GET", undefined, { query: { uploads: "", ...(prefix ? { prefix } : {}) } })).text();
      return [...xml.matchAll(/<Upload>([\s\S]*?)<\/Upload>/g)].map((m) => ({ key: tag(m[1], "Key"), uploadId: tag(m[1], "UploadId"), initiated: tag(m[1], "Initiated") }));
    },
  };
}
