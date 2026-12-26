// s3.mjs - The data plane: a small S3 client that speaks to any S3-compatible provider.
//
// Dependency-free (Node's crypto and fetch): the harness has no node_modules of its own,
// and the project's SDK is not always installed where the harness runs (a snapshot, a copy
// between two providers). Requests are signed with AWS Signature Version 4, the scheme
// every S3-compatible provider accepts; URLs are path-style or virtual-hosted, as the
// connection settings say.
//
// Only what the harness needs: list a bucket (every page), read, write and delete an
// object, create and delete a bucket, set its CORS; and, for a provider managed through
// the S3 API itself, list the account's buckets, read a bucket's location, set or remove
// its access policy. The keys come in the options, read by the caller from the project's
// environment or the vault: they never sit in an argument list.

import { createHash, createHmac } from "node:crypto";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();
export const EMPTY_PAYLOAD_HASH = sha256("");

/** RFC 3986 encoding, the one SigV4 signs: everything but A-Z a-z 0-9 - _ . ~ is escaped,
 *  and "/" too unless `keepSlash` (an object key keeps its slashes in a path). */
export function uriEncode(value, keepSlash = false) {
  let out = "";
  for (const byte of Buffer.from(String(value), "utf8")) {
    const ch = String.fromCharCode(byte);
    if (/[A-Za-z0-9\-_.~]/.test(ch) || (keepSlash && ch === "/")) out += ch;
    else out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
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

/** Signs a request with AWS Signature Version 4, and returns every header to send.
 *  `path` is already encoded (the caller built it from uriEncode). `payloadHash`, when
 *  given, is also sent as x-amz-content-sha256, as S3 wants it.
 *  @param {{method: string, host: string, path: string, query?: object, headers?: object,
 *           payloadHash?: string, region: string, service?: string,
 *           accessKeyId: string, secretAccessKey: string, date?: Date}} req */
export function signV4(req) {
  const amzDate = (req.date ?? new Date()).toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = amzDate.slice(0, 8);
  const service = req.service ?? "s3";
  const headers = { host: req.host, "x-amz-date": amzDate };
  for (const [k, v] of Object.entries(req.headers ?? {})) headers[k.toLowerCase()] = String(v);
  if (req.payloadHash) headers["x-amz-content-sha256"] = req.payloadHash;
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((k) => `${k}:${String(headers[k]).trim().replace(/\s+/g, " ")}\n`).join("");
  const signedHeaders = names.join(";");
  const canonicalRequest = [req.method, req.path, canonicalQuery(req.query), canonicalHeaders, signedHeaders, req.payloadHash ?? EMPTY_PAYLOAD_HASH].join("\n");
  const scope = `${day}/${req.region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonicalRequest)].join("\n");
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${req.secretAccessKey}`, day), req.region), service), "aws4_request");
  const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");
  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${req.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

/** The signature of a link signed in its query (Signature Version 4, "query string
 *  authentication"): only the host is signed, and the payload is not (UNSIGNED-PAYLOAD), as S3
 *  wants it for a link. `query`: the X-Amz-* parameters of the link, X-Amz-Signature apart.
 *  @param {{method: string, host: string, path: string, query: object, region: string,
 *           service?: string, secretAccessKey: string, amzDate: string}} req */
export function querySignature(req) {
  const day = req.amzDate.slice(0, 8);
  const service = req.service ?? "s3";
  const scope = `${day}/${req.region}/${service}/aws4_request`;
  const canonicalRequest = [req.method, req.path, canonicalQuery(req.query), `host:${req.host}\n`, "host", "UNSIGNED-PAYLOAD"].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", req.amzDate, scope, sha256(canonicalRequest)].join("\n");
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${req.secretAccessKey}`, day), req.region), service), "aws4_request");
  return createHmac("sha256", signingKey).update(stringToSign).digest("hex");
}

/** The longest a link signed in its query may live, as S3 allows it: seven days. */
export const LINK_SECONDS_MAX = 604800;

const unescapeXml = (s) => String(s)
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&amp;/g, "&");
const escapeXml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const tag = (xml, name) => {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? unescapeXml(m[1]) : null;
};

/** An error of the S3 API, with the HTTP status and the S3 code (NoSuchKey, NoSuchBucket...). */
export class S3Error extends Error {
  constructor(status, code, message) {
    super(`S3 ${status}${code ? ` ${code}` : ""}${message ? `: ${message}` : ""}`);
    this.name = "S3Error";
    this.status = status;
    this.s3Code = code;
  }
}

/** A client for one endpoint and one pair of keys.
 *  timeoutMs: how long a request that sends no body may wait for its answer to start, 30 s by
 *  default: past it, it fails as such and never holds a run up (revue finale, 2.17). An upload is
 *  not bounded (its time grows with its size), nor a download once its answer has started.
 *  @param {{endpoint: string, region?: string, forcePathStyle?: boolean,
 *           accessKeyId: string, secretAccessKey: string, fetchImpl?: typeof fetch, timeoutMs?: number}} options */
export function s3Client({ endpoint, region = "auto", forcePathStyle = false, accessKeyId, secretAccessKey, fetchImpl = fetch, timeoutMs = 30000 }) {
  if (!endpoint || !accessKeyId || !secretAccessKey) throw new Error("s3Client needs an endpoint and a pair of keys");
  const base = new URL(endpoint);

  function where(bucket, key) {
    // A "." or ".." segment is rewritten by every URL parser before the request leaves:
    // "a/../b" would read, or DELETE, the object "b". Such a key is refused, never sent.
    if (key !== undefined && String(key).split("/").some((seg) => seg === "." || seg === "..")) {
      throw new S3Error(400, "UnaddressableKey", `the key "${key}" has a "." or ".." segment: it cannot be sent over HTTP unchanged`);
    }
    const encodedKey = key === undefined ? null : uriEncode(key, true);
    if (!bucket) return { host: base.host, path: "/" };
    if (forcePathStyle) return { host: base.host, path: `/${uriEncode(bucket)}${encodedKey === null ? "" : `/${encodedKey}`}` };
    return { host: `${bucket}.${base.host}`, path: `/${encodedKey ?? ""}` };
  }

  async function send(method, bucket, key, { query = {}, body = null, headers = {} } = {}) {
    const { host, path } = where(bucket, key);
    const payload = body === null ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(body);
    const signed = signV4({ method, host, path, query, headers, payloadHash: sha256(payload), region, accessKeyId, secretAccessKey });
    const { host: _host, ...toSend } = signed; // fetch derives Host from the URL, which carries the same value
    const qs = canonicalQuery(query);
    const bounded = payload.length === 0 ? new AbortController() : null;
    const timer = bounded ? setTimeout(() => bounded.abort(), timeoutMs) : null;
    let res;
    try {
      res = await fetchImpl(`${base.protocol}//${host}${path}${qs ? `?${qs}` : ""}`, {
        method,
        headers: toSend,
        body: payload.length ? payload : undefined,
        ...(bounded ? { signal: bounded.signal } : {}),
      });
    } catch (e) {
      if (bounded?.signal.aborted) throw Object.assign(new Error(`the S3 endpoint did not answer in time (timeout, ${method} ${host})`), { name: "TimeoutError" });
      throw e;
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      const text = method === "HEAD" ? "" : await res.text().catch(() => "");
      throw new S3Error(res.status, tag(text, "Code"), tag(text, "Message"));
    }
    return res;
  }

  return {
    /** Every object of a bucket (all the pages), as {key, size}; `max` stops early. */
    async listObjects(bucket, { prefix, max } = {}) {
      const objects = [];
      let token = null;
      for (let page = 0; page < 100000; page += 1) {
        const query = {
          "list-type": "2",
          ...(prefix ? { prefix } : {}),
          ...(max ? { "max-keys": String(Math.min(1000, max - objects.length)) } : {}),
          ...(token ? { "continuation-token": token } : {}),
        };
        const xml = await (await send("GET", bucket, undefined, { query })).text();
        for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          objects.push({ key: tag(m[1], "Key"), size: Number(tag(m[1], "Size") ?? 0), lastModified: tag(m[1], "LastModified") });
        }
        if (max && objects.length >= max) return objects.slice(0, max);
        if (tag(xml, "IsTruncated") !== "true") break;
        token = tag(xml, "NextContinuationToken");
        if (!token) break;
      }
      return objects;
    },
    /** `bytes`: only the start of the object, that many bytes at most (a file's header, read
     *  without fetching the whole file). */
    async getObject(bucket, key, { bytes } = {}) {
      const head = Number.isInteger(bytes) && bytes > 0 ? { headers: { range: `bytes=0-${bytes - 1}` } } : {};
      return Buffer.from(await (await send("GET", bucket, key, head)).arrayBuffer());
    },
    /** A link that reads ONE object, signed in its query, for `expiresSeconds` (1 second to 7
     *  days): whoever holds it reads that object and nothing else, without any key. A secret for
     *  as long as it lives: it goes to whoever needs it in-process, never to a command line. The
     *  link is only checked by the provider when it is used. */
    presignGet(bucket, key, { expiresSeconds = 900, date = new Date() } = {}) {
      const seconds = Math.floor(Number(expiresSeconds));
      if (!(seconds >= 1 && seconds <= LINK_SECONDS_MAX)) throw new Error(`a signed link lives 1 to ${LINK_SECONDS_MAX} seconds`);
      const { host, path } = where(bucket, key);
      const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
      const query = {
        "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
        "X-Amz-Credential": `${accessKeyId}/${amzDate.slice(0, 8)}/${region}/s3/aws4_request`,
        "X-Amz-Date": amzDate,
        "X-Amz-Expires": String(seconds),
        "X-Amz-SignedHeaders": "host",
      };
      const signature = querySignature({ method: "GET", host, path, query, region, secretAccessKey, amzDate });
      return `${base.protocol}//${host}${path}?${canonicalQuery(query)}&X-Amz-Signature=${signature}`;
    },
    async putObject(bucket, key, body, contentType = "application/octet-stream") {
      await send("PUT", bucket, key, { body, headers: { "content-type": contentType } });
    },
    async deleteObject(bucket, key) {
      await send("DELETE", bucket, key);
    },
    async bucketExists(bucket) {
      try {
        await send("HEAD", bucket, undefined);
        return true;
      } catch (e) {
        if (e.status === 404) return false;
        throw e;
      }
    },
    /** `locationConstraint`: the region, said in the request body, as S3 wants it outside
     *  its first region; a provider whose endpoint is already regional accepts it too. */
    async createBucket(bucket, { locationConstraint } = {}) {
      const body = locationConstraint
        ? `<CreateBucketConfiguration><LocationConstraint>${escapeXml(locationConstraint)}</LocationConstraint></CreateBucketConfiguration>`
        : null;
      await send("PUT", bucket, undefined, body ? { body, headers: { "content-type": "application/xml" } } : {});
    },
    /** The buckets these keys can see at this endpoint, as {name, createdAt}. */
    async listBuckets() {
      const xml = await (await send("GET", undefined, undefined)).text();
      return [...xml.matchAll(/<Bucket>([\s\S]*?)<\/Bucket>/g)].map((m) => ({ name: tag(m[1], "Name"), createdAt: tag(m[1], "CreationDate") }));
    },
    /** The region a bucket lives in, as the provider names it. "" or null says nothing
     *  certain (AWS answers it for its first region, others for their default one). */
    async bucketLocation(bucket) {
      const xml = await (await send("GET", bucket, undefined, { query: { location: "" } })).text();
      const m = /<LocationConstraint[^>]*>([\s\S]*?)<\/LocationConstraint>/.exec(xml);
      return m ? unescapeXml(m[1]) : null;
    },
    /** The bucket's access policy (a JSON text), or null when it has none. */
    async getBucketPolicy(bucket) {
      try {
        return await (await send("GET", bucket, undefined, { query: { policy: "" } })).text();
      } catch (e) {
        if (e.status === 404) return null;
        throw e;
      }
    },
    async putBucketPolicy(bucket, policy) {
      await send("PUT", bucket, undefined, { query: { policy: "" }, body: typeof policy === "string" ? policy : JSON.stringify(policy), headers: { "content-type": "application/json" } });
    },
    async deleteBucketPolicy(bucket) {
      await send("DELETE", bucket, undefined, { query: { policy: "" } });
    },
    async deleteBucket(bucket) {
      await send("DELETE", bucket, undefined);
    },
    /** rules: [{origins: string[], methods: string[], headers?: string[], exposeHeaders?: string[], maxAgeSeconds?: number}] */
    async putBucketCors(bucket, rules) {
      const xml = `<CORSConfiguration>${rules.map((r) => `<CORSRule>${
        r.origins.map((o) => `<AllowedOrigin>${escapeXml(o)}</AllowedOrigin>`).join("")}${
        r.methods.map((m) => `<AllowedMethod>${escapeXml(m)}</AllowedMethod>`).join("")}${
        (r.headers ?? []).map((h) => `<AllowedHeader>${escapeXml(h)}</AllowedHeader>`).join("")}${
        (r.exposeHeaders ?? []).map((h) => `<ExposeHeader>${escapeXml(h)}</ExposeHeader>`).join("")}${
        r.maxAgeSeconds ? `<MaxAgeSeconds>${Number(r.maxAgeSeconds)}</MaxAgeSeconds>` : ""}</CORSRule>`).join("")}</CORSConfiguration>`;
      const md5 = createHash("md5").update(xml).digest("base64");
      await send("PUT", bucket, undefined, { query: { cors: "" }, body: xml, headers: { "content-md5": md5, "content-type": "application/xml" } });
    },
  };
}
