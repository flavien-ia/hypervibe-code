// fake-s3.mjs - An S3-compatible server in memory, for the storage recettes.
//
// It answers the calls the harness's neutral client makes (path-style addressing only:
// a local server has no DNS for virtual hosts), and it checks what a real provider checks
// before answering: the Signature Version 4 recomputed from the request AS IT ARRIVED (the
// method, the raw path, the query, the signed headers), the payload hash against the body
// received, the Content-MD5 of a CORS configuration. A client that signs one thing and
// sends another is refused with SignatureDoesNotMatch, as it would be for real.
//
//   const s3 = await startFakeS3({ accessKeyId, secretAccessKey, pageSize: 2 });
//   s3.endpoint  -> "http://127.0.0.1:<port>"
//   s3.buckets   -> Map<bucket, Map<key, Buffer>>   (inspect or seed)
//   s3.cors      -> Map<bucket, string>             (the XML received)
//   s3.policies  -> Map<bucket, string>             (the access policy received)
//   s3.locations -> Map<bucket, string>             (the LocationConstraint of its creation)
//   s3.requests  -> [{method, path, query}]         (what reached the server)
//   taken: ["nom"] -> names held by another customer: creating one answers BucketAlreadyExists
//   locationRefused: ["nom"] -> asking where these live answers an error
//   bucketQuota: n        -> at most n buckets: one more answers TooManyBuckets (a new account's quota is 0)
//   allowList: {principal} -> bucket policies as Scaleway applies them: once a bucket has one,
//                             only what it allows to "*" or to application_id:<principal> passes
//   keys: [{accessKeyId, secretAccessKey, principal, objectsOnly, expired}] -> more keys, each
//                             with its principal. `objectsOnly`: IAM rights on objects, their
//                             listing and their multipart uploads only (a site's own key), never
//                             on buckets, their settings or the list of the account's buckets.
//                             `expired`: answers AccessDenied to everything, as Scaleway did
//                             for real on 20/09/2026 (not InvalidAccessKeyId). `buckets`: the
//                             only buckets it reaches, as an R2 account token applied to
//                             specific buckets: every other one answers AccessDenied
//   s3.addKey({accessKeyId, secretAccessKey, principal, project, rights, alive})  -> a key made
//                             while the server runs (by a fake of the provider's account API).
//                             `rights()` answers {sets, projects}: the permission sets its bearer
//                             holds NOW and the provider projects they cover, as Scaleway scopes
//                             them. Such a key creates its buckets in `project`, sees and reaches
//                             only the buckets of the projects its rights cover, and stops
//                             answering once `alive()` is false (deleted at the provider).
//   s3.projectOf -> Map<bucket, project>              which provider project holds each bucket
//   An access key written "KEY@project" acts in THAT provider project, whatever the key's own
//   (Scaleway's documented way to reach another Project than the key's preferred one): a bucket
//   it creates lands there, the buckets it lists are that project's, and a key bounded by its
//   bearer's rights must hold them there.
//   s3.uploads   -> Map<uploadId, {bucket, key, parts, initiated}>   multipart uploads started, not
//                             finished (start, send a part, list the parts, complete, abort, list
//                             a bucket's uploads, under a prefix). A part is named by its ETag, and
//                             completing puts the parts together into the object.
//   virtualHost: "s3.fr-par.scw.cloud" -> a request whose Host is <bucket>.<virtualHost> names its
//                             bucket there, as a provider's own hosts do (a recette sends it here
//                             with that Host: the signature is checked on what the client signed)
//   minPartBytes: n       -> a part smaller than that, the last one apart, makes the end of an
//                             upload answer EntityTooSmall (5 MiB at a real provider, the default)
//   s3.completeFails = "InternalError" -> the next end of an upload answers 200 with that error
//                             inside, as S3 may
//   A link signed in its query (X-Amz-Algorithm, X-Amz-Credential, X-Amz-Date, X-Amz-Expires,
//   X-Amz-SignedHeaders=host, X-Amz-Signature) reads ONE object, by GET only, with the rights of
//   its key, until it expires (403 AccessDenied "Request has expired" after): its signature is
//   recomputed from the request as it arrived, like a header's.
//   s3.now = () => ms         -> the server's present, for a link's expiry (a recette plays later)
//   A GET with a Range header (bytes=a-b) answers 206 and those bytes only.
//   s3.modified -> Map<"bucket/key", ISO date>  when each object was written (listed as LastModified;
//                             an object seeded directly into `buckets` is dated 2026-09-19)
//   await s3.close()

import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { querySignature, signV4 } from "../../scripts/storage/s3.mjs";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const xmlEscape = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function parseAmzDate(s) {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(String(s || ""));
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])) : null;
}

function errorXml(code, message) {
  return `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${xmlEscape(message)}</Message></Error>`;
}

export async function startFakeS3({ accessKeyId, secretAccessKey, region = "auto", pageSize = 1000, policies: acceptsPolicies = true, taken = [], locationRefused = [], allowList = null, bucketQuota = Infinity, keys = [], virtualHost = null, minPartBytes = 5 * 1024 * 1024 } = {}) {
  const known = [{ accessKeyId, secretAccessKey, principal: allowList?.principal ?? null, objectsOnly: false }, ...keys];
  const buckets = new Map();
  const cors = new Map();
  const policies = new Map();
  const locations = new Map();
  const projectOf = new Map();
  const uploads = new Map();
  const requests = [];
  const modified = new Map();
  const state = { completeFails: null, now: () => Date.now() };
  const etagOf = (body) => `"${createHash("md5").update(body).digest("hex")}"`;
  const SEEDED = "2026-09-19T10:00:00.000Z";
  const written = (bucket, key) => modified.set(`${bucket}/${key}`, new Date(state.now()).toISOString());

  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const send = (status, text = "", type = "application/xml") => {
        res.writeHead(status, text ? { "content-type": type } : {});
        res.end(req.method === "HEAD" ? undefined : text);
      };
      const fail = (status, code, message) => send(status, errorXml(code, message));

      const [rawPath, rawQuery = ""] = String(req.url).split("?");
      const query = Object.fromEntries(new URLSearchParams(rawQuery));
      requests.push({ method: req.method, path: rawPath, query });

      // ── authentication, as a provider does it: a signed header, or a link signed in its query ──
      const auth = String(req.headers.authorization || "");
      const linked = !auth && query["X-Amz-Algorithm"] === "AWS4-HMAC-SHA256";
      let target = null;
      let caller = null;
      if (linked) {
        const c = /^([^/]+)\/(\d{8})\/([^/]+)\/([^/]+)\/aws4_request$/.exec(String(query["X-Amz-Credential"] ?? ""));
        if (!c) return fail(403, "AccessDenied", "malformed link credential");
        const [keyId, project = null] = c[1].split("@");
        target = project;
        const found = known.find((k) => k.accessKeyId === keyId);
        if (!found) return fail(403, "InvalidAccessKeyId", "unknown access key");
        caller = target ? { ...found, project: target } : found;
        const date = parseAmzDate(query["X-Amz-Date"]);
        const seconds = Number(query["X-Amz-Expires"]);
        if (!date || !(Number.isInteger(seconds) && seconds >= 1 && seconds <= 604800)) return fail(403, "AccessDenied", "malformed link");
        if (req.method !== "GET" || query["X-Amz-SignedHeaders"] !== "host") return fail(403, "AccessDenied", "a link reads an object, by GET");
        const { "X-Amz-Signature": given, ...signed } = query;
        const expected = querySignature({ method: req.method, host: req.headers.host, path: rawPath, query: signed, region: c[3], service: c[4], secretAccessKey: caller.secretAccessKey, amzDate: query["X-Amz-Date"] });
        if ((region !== "*" && c[3] !== region) || expected !== given) return fail(403, "SignatureDoesNotMatch", "the link signature does not match");
        if (state.now() > date.getTime() + seconds * 1000) return fail(403, "AccessDenied", "Request has expired");
      } else {
        const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/([^/]+)\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(auth);
        if (!m) return fail(403, "AccessDenied", "missing or malformed authorization");
        // "KEY@project": the key, and the provider project it acts in for this request.
        const [keyId, project = null] = m[1].split("@");
        target = project;
        const found = known.find((k) => k.accessKeyId === keyId);
        if (!found) return fail(403, "InvalidAccessKeyId", "unknown access key");
        caller = target ? { ...found, project: target } : found;
        const date = parseAmzDate(req.headers["x-amz-date"]);
        if (!date) return fail(403, "AccessDenied", "missing x-amz-date");
        const payloadHash = String(req.headers["x-amz-content-sha256"] || "");
        if (payloadHash !== sha256(body)) return fail(400, "XAmzContentSHA256Mismatch", "the payload hash does not match the body");
        const signedNames = m[5].split(";");
        const headers = {};
        for (const name of signedNames) {
          if (["host", "x-amz-date", "x-amz-content-sha256"].includes(name)) continue;
          if (req.headers[name] === undefined) return fail(403, "SignatureDoesNotMatch", `signed header ${name} not sent`);
          headers[name] = req.headers[name];
        }
        const expected = signV4({
          method: req.method, host: req.headers.host, path: rawPath, query, headers, payloadHash,
          region: m[3], service: m[4], accessKeyId: m[1], secretAccessKey: caller.secretAccessKey, date,
        });
        // region "*": a provider that accepts every signing region at this endpoint.
        if ((region !== "*" && m[3] !== region) || expected.authorization !== auth) return fail(403, "SignatureDoesNotMatch", "the request signature does not match");
      }
      if (caller.expired || (typeof caller.alive === "function" && !caller.alive())) return fail(403, "AccessDenied", "Access Denied");

      // ── routing: path-style, or the bucket in the Host when it is one of the provider's own ──
      const parts = rawPath.split("/").slice(1);
      const hosted = virtualHost && String(req.headers.host || "").endsWith(`.${virtualHost}`) ? String(req.headers.host).slice(0, -virtualHost.length - 1) : null;
      const bucket = hosted ?? decodeURIComponent(parts.shift() || "");
      const key = hosted ? (parts.join("/") ? decodeURIComponent(parts.join("/")) : null) : parts.length ? decodeURIComponent(parts.join("/")) : null;
      // ── what is asked, and the key's own rights (IAM), before any bucket policy ──
      const onBucket = key === null || key === "";
      if (linked && (!bucket || onBucket)) return fail(403, "AccessDenied", "a link reads an object");
      const action = !bucket ? "s3:ListAllMyBuckets" : onBucket
          ? ("cors" in query ? "s3:PutBucketCORS"
            : "policy" in query ? { PUT: "s3:PutBucketPolicy", DELETE: "s3:DeleteBucketPolicy" }[req.method] ?? "s3:GetBucketPolicy"
            : "location" in query ? "s3:GetBucketLocation"
            : "uploads" in query ? "s3:ListBucketMultipartUploads"
            : req.method === "DELETE" ? "s3:DeleteBucket"
            : req.method === "PUT" ? "s3:CreateBucket"
            : "s3:ListBucket")
          : "uploadId" in query ? { GET: "s3:ListMultipartUploadParts", DELETE: "s3:AbortMultipartUpload" }[req.method] ?? "s3:PutObject"
          : { PUT: "s3:PutObject", POST: "s3:PutObject", DELETE: "s3:DeleteObject" }[req.method] ?? "s3:GetObject";
      const OBJECT_RIGHTS = ["s3:ListBucket", "s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts", "s3:ListBucketMultipartUploads"];
      if (caller.objectsOnly && !OBJECT_RIGHTS.includes(action)) {
        return fail(403, "AccessDenied", `this key has no right to ${action}`);
      }
      if (Array.isArray(caller.buckets) && !(bucket && caller.buckets.includes(bucket))) {
        return fail(403, "AccessDenied", "this key is applied to other buckets");
      }
      if (typeof caller.rights === "function") {
        const { sets = [], projects: covered = [] } = caller.rights();
        const POLICY_ACTIONS = ["s3:PutBucketPolicy", "s3:GetBucketPolicy", "s3:DeleteBucketPolicy"];
        const granted = new Set([
          ...(sets.includes("ObjectStorageFullAccess") ? ["s3:ListAllMyBuckets", "s3:CreateBucket", "s3:DeleteBucket", "s3:GetBucketLocation", "s3:PutBucketCORS", ...OBJECT_RIGHTS] : []),
          ...(sets.includes("ObjectStorageBucketPolicyFullAccess") ? POLICY_ACTIONS : []),
          ...(sets.includes("ObjectStorageObjectsRead") ? ["s3:ListBucket", "s3:GetObject", "s3:ListMultipartUploadParts", "s3:ListBucketMultipartUploads"] : []),
          ...(sets.includes("ObjectStorageObjectsWrite") ? ["s3:PutObject"] : []),
          ...(sets.includes("ObjectStorageObjectsDelete") ? ["s3:DeleteObject", "s3:AbortMultipartUpload"] : []),
        ]);
        if (!granted.has(action)) return fail(403, "AccessDenied", `this key's bearer has no right to ${action}`);
        // Rights go by provider project: the bucket's one, or the key's own for a creation.
        const where = bucket && buckets.has(bucket) ? projectOf.get(bucket) : caller.project;
        if (bucket && !covered.includes(where)) return fail(403, "AccessDenied", "this key's bearer has no right in that project");
      }
      if (!bucket) {
        if (req.method !== "GET") return fail(400, "InvalidRequest", "no bucket");
        return send(200, `<?xml version="1.0" encoding="UTF-8"?><ListAllMyBucketsResult><Buckets>${
          [...buckets.keys()].filter((b) => (typeof caller.rights !== "function" && !target) || projectOf.get(b) === caller.project).sort().map((b) => `<Bucket><Name>${xmlEscape(b)}</Name><CreationDate>2026-09-19T10:00:00.000Z</CreationDate></Bucket>`).join("")
        }</Buckets></ListAllMyBucketsResult>`);
      }
      const objects = buckets.get(bucket);

      // ── an allow-list policy, as Scaleway applies it: once a bucket has a policy, the key's
      //    principal passes only for what a statement allows to it (or to everyone) ──
      if (allowList && bucket && policies.has(bucket)) {
        const resource = onBucket ? bucket : `${bucket}/${key}`;
        let statements = [];
        try {
          statements = JSON.parse(policies.get(bucket)).Statement ?? [];
        } catch {
          statements = [];
        }
        const allowed = statements.some((s) => s.Effect === "Allow"
          && (s.Principal === "*" || (caller.principal && [].concat(s.Principal?.SCW ?? []).includes(`application_id:${caller.principal}`)))
          && [].concat(s.Action).some((a) => a === "*" || a === "s3:*" || a === action)
          && [].concat(s.Resource).some((r) => r === resource || (r.endsWith("/*") && resource.startsWith(r.slice(0, -1)))));
        if (!allowed) return fail(403, "AccessDenied", `the bucket policy does not allow ${action} here`);
      }

      if (key === null || key === "") {
        if (req.method === "PUT" && "cors" in query) {
          if (!objects) return fail(404, "NoSuchBucket", bucket);
          const md5 = createHash("md5").update(body).digest("base64");
          if (req.headers["content-md5"] !== md5) return fail(400, "InvalidDigest", "Content-MD5 does not match");
          cors.set(bucket, body.toString("utf8"));
          return send(200);
        }
        if ("policy" in query) {
          if (!objects) return fail(404, "NoSuchBucket", bucket);
          if (!acceptsPolicies) return fail(501, "NotImplemented", "bucket policies are not supported here");
          if (req.method === "PUT") {
            try {
              JSON.parse(body.toString("utf8"));
            } catch {
              return fail(400, "MalformedPolicy", "not JSON");
            }
            policies.set(bucket, body.toString("utf8"));
            return send(204);
          }
          if (req.method === "DELETE") {
            policies.delete(bucket);
            return send(204);
          }
          if (!policies.has(bucket)) return fail(404, "NoSuchBucketPolicy", bucket);
          return send(200, policies.get(bucket), "application/json");
        }
        if ("uploads" in query && req.method === "GET") {
          if (!objects) return fail(404, "NoSuchBucket", bucket);
          return send(200, `<?xml version="1.0" encoding="UTF-8"?><ListMultipartUploadsResult>${
            [...uploads].filter(([, u]) => u.bucket === bucket && (!query.prefix || u.key.startsWith(query.prefix))).map(([id, u]) => `<Upload><Key>${xmlEscape(u.key)}</Key><UploadId>${id}</UploadId><Initiated>${u.initiated}</Initiated></Upload>`).join("")
          }</ListMultipartUploadsResult>`);
        }
        if ("location" in query && req.method === "GET") {
          if (!objects) return fail(404, "NoSuchBucket", bucket);
          if (locationRefused.includes(bucket)) return fail(501, "NotImplemented", "bucket location is not available here");
          return send(200, `<?xml version="1.0" encoding="UTF-8"?><LocationConstraint>${xmlEscape(locations.get(bucket) ?? "")}</LocationConstraint>`);
        }
        if (req.method === "PUT") {
          if (taken.includes(bucket)) return fail(409, "BucketAlreadyExists", bucket);
          if (objects) return fail(409, "BucketAlreadyOwnedByYou", bucket);
          if (buckets.size >= bucketQuota) return fail(400, "TooManyBuckets", "you have attempted to create more buckets than allowed");
          buckets.set(bucket, new Map());
          if (caller.project) projectOf.set(bucket, caller.project);
          const where = /<LocationConstraint>([^<]*)<\/LocationConstraint>/.exec(body.toString("utf8"));
          if (where) locations.set(bucket, where[1]);
          return send(200);
        }
        if (req.method === "HEAD") return send(objects ? 200 : 404);
        if (req.method === "DELETE") {
          if (!objects) return fail(404, "NoSuchBucket", bucket);
          if (objects.size) return fail(409, "BucketNotEmpty", bucket);
          buckets.delete(bucket);
          policies.delete(bucket);
          locations.delete(bucket);
          projectOf.delete(bucket);
          // An unfinished multipart upload does not hold a bucket back: it goes with it
          // (seen for real at Scaleway on 20/09/2026).
          for (const [id, u] of uploads) if (u.bucket === bucket) uploads.delete(id);
          return send(204);
        }
        if (req.method === "GET" && query["list-type"] === "2") {
          if (!objects) return fail(404, "NoSuchBucket", bucket);
          const keys = [...objects.keys()].filter((k) => !query.prefix || k.startsWith(query.prefix)).sort();
          const start = query["continuation-token"] ? Number(Buffer.from(query["continuation-token"], "base64").toString("utf8")) : 0;
          const size = Math.min(pageSize, Number(query["max-keys"] || pageSize));
          const page = keys.slice(start, start + size);
          const truncated = start + size < keys.length;
          const next = truncated ? Buffer.from(String(start + size)).toString("base64") : null;
          return send(200, `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${xmlEscape(bucket)}</Name><KeyCount>${page.length}</KeyCount>${
            page.map((k) => `<Contents><Key>${xmlEscape(k)}</Key><LastModified>${modified.get(`${bucket}/${k}`) ?? SEEDED}</LastModified><Size>${objects.get(k).length}</Size></Contents>`).join("")
          }<IsTruncated>${truncated}</IsTruncated>${next ? `<NextContinuationToken>${next}</NextContinuationToken>` : ""}</ListBucketResult>`);
        }
        return fail(400, "InvalidRequest", "unsupported bucket operation");
      }

      if (!objects) return fail(404, "NoSuchBucket", bucket);
      if (req.method === "POST" && "uploads" in query) {
        const id = `upload-${uploads.size + 1}-${sha256(`${bucket}/${key}/${requests.length}`).slice(0, 12)}`;
        uploads.set(id, { bucket, key, parts: new Map(), initiated: new Date().toISOString() });
        return send(200, `<?xml version="1.0" encoding="UTF-8"?><InitiateMultipartUploadResult><Bucket>${xmlEscape(bucket)}</Bucket><Key>${xmlEscape(key)}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
      }
      if ("uploadId" in query) {
        const upload = uploads.get(query.uploadId);
        if (!upload || upload.bucket !== bucket || upload.key !== key) return fail(404, "NoSuchUpload", query.uploadId);
        if (req.method === "PUT") {
          const n = Number(query.partNumber);
          if (!Number.isInteger(n) || n < 1 || n > 10000) return fail(400, "InvalidArgument", "part number must be an integer between 1 and 10000");
          upload.parts.set(n, body);
          res.writeHead(200, { etag: etagOf(body) });
          return res.end();
        }
        if (req.method === "POST") {
          // The end of an upload: the parts named, each by its ETag, in order, put together.
          if (state.completeFails) {
            const code = state.completeFails;
            state.completeFails = null;
            return send(200, errorXml(code, "we encountered an internal error, please try again"));
          }
          const named = [...body.toString("utf8").matchAll(/<Part>\s*<PartNumber>(\d+)<\/PartNumber>\s*<ETag>([\s\S]*?)<\/ETag>\s*<\/Part>/g)].map((m) => ({ n: Number(m[1]), etag: m[2].replace(/&quot;/g, '"') }));
          if (!named.length) return fail(400, "MalformedXML", "the end of an upload names its parts");
          if (named.some((p, i) => i > 0 && p.n <= named[i - 1].n)) return fail(400, "InvalidPartOrder", "the parts are named in ascending order");
          for (const p of named) {
            const held = upload.parts.get(p.n);
            if (!held || etagOf(held) !== p.etag) return fail(400, "InvalidPart", `part ${p.n} was not found, or its ETag does not match`);
          }
          if (named.slice(0, -1).some((p) => upload.parts.get(p.n).length < minPartBytes)) return fail(400, "EntityTooSmall", "a part other than the last is smaller than the minimum allowed");
          objects.set(key, Buffer.concat(named.map((p) => upload.parts.get(p.n))));
          written(bucket, key);
          uploads.delete(query.uploadId);
          return send(200, `<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUploadResult><Bucket>${xmlEscape(bucket)}</Bucket><Key>${xmlEscape(key)}</Key></CompleteMultipartUploadResult>`);
        }
        if (req.method === "GET") {
          return send(200, `<?xml version="1.0" encoding="UTF-8"?><ListPartsResult>${
            [...upload.parts].map(([n, b]) => `<Part><PartNumber>${n}</PartNumber><Size>${b.length}</Size></Part>`).join("")
          }</ListPartsResult>`);
        }
        if (req.method === "DELETE") {
          uploads.delete(query.uploadId);
          return send(204);
        }
        return fail(400, "InvalidRequest", "unsupported multipart operation");
      }
      if (req.method === "PUT") {
        objects.set(key, body);
        written(bucket, key);
        return send(200);
      }
      if (req.method === "HEAD") {
        if (!objects.has(key)) return send(404);
        res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(objects.get(key).length) });
        return res.end();
      }
      if (req.method === "GET") {
        if (!objects.has(key)) return fail(404, "NoSuchKey", key);
        const whole = objects.get(key);
        const range = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range ?? ""));
        if (range) {
          const from = Number(range[1]);
          if (from >= whole.length) return fail(416, "InvalidRange", "the requested range is not satisfiable");
          const to = range[2] === "" ? whole.length - 1 : Math.min(Number(range[2]), whole.length - 1);
          res.writeHead(206, { "content-type": "application/octet-stream", "content-range": `bytes ${from}-${to}/${whole.length}` });
          return res.end(whole.subarray(from, to + 1));
        }
        res.writeHead(200, { "content-type": "application/octet-stream" });
        return res.end(whole);
      }
      if (req.method === "DELETE") {
        objects.delete(key);
        modified.delete(`${bucket}/${key}`);
        return send(204);
      }
      return fail(400, "InvalidRequest", "unsupported object operation");
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    endpoint: `http://127.0.0.1:${port}`,
    buckets,
    cors,
    policies,
    locations,
    projectOf,
    uploads,
    requests,
    modified,
    /** The server's present, for a link's expiry. */
    set now(fn) {
      state.now = fn;
    },
    addKey: (key) => known.push({ objectsOnly: false, ...key }),
    /** The next end of an upload answers 200 with this error inside (null: it goes through). */
    set completeFails(code) {
      state.completeFails = code;
    },
    port,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
