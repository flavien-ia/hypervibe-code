#!/usr/bin/env node
// test-s3-client.mjs - The neutral S3 client of the storage capability.
//
// Two layers. The signature first, against the published examples of Signature
// Version 4 (the "get-vanilla" case of the AWS test suite, and the examples of the S3
// documentation): a signature that is off by one character is refused by every provider,
// and nothing but a published vector proves it right. Then the wire, against a local S3
// server that recomputes each signature from the request as it arrived: what is signed
// must be what is sent (path encoding, query, headers), pages must all be read, errors
// must come back with their S3 code.

import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const { signV4, s3Client, uriEncode, canonicalQuery, EMPTY_PAYLOAD_HASH, S3Error } = await import(pathToFileURL(join(HERE, "..", "scripts", "storage", "s3.mjs")).href);
const { startFakeS3 } = await import(pathToFileURL(join(HERE, "fixtures", "fake-s3.mjs")).href);

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}
async function rejects(promise) {
  try {
    await promise;
    return null;
  } catch (e) {
    return e;
  }
}

// ── 1. Signature Version 4, published vectors ──
{
  // aws-sig-v4-test-suite, get-vanilla.
  const h = signV4({
    method: "GET", host: "example.amazonaws.com", path: "/", region: "us-east-1", service: "service",
    accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
    date: new Date("2015-08-30T12:36:00Z"),
  });
  check("get-vanilla of the AWS test suite", h.authorization === "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31");
}
const S3_DOC = {
  host: "examplebucket.s3.amazonaws.com", region: "us-east-1",
  accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  date: new Date("2013-05-24T00:00:00Z"),
};
{
  // S3 documentation, "Example: GET Object" (with a Range header).
  const h = signV4({ ...S3_DOC, method: "GET", path: "/test.txt", headers: { Range: "bytes=0-9" }, payloadHash: EMPTY_PAYLOAD_HASH });
  check("S3 documentation, GET Object", /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/.test(h.authorization), h.authorization.slice(-20));
  check("the signed headers are sorted and lowercased", /SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,/.test(h.authorization));
}
{
  // S3 documentation, "Example: GET Bucket (List Objects)", query in the signature.
  const h = signV4({ ...S3_DOC, method: "GET", path: "/", query: { prefix: "J", "max-keys": "2" }, payloadHash: EMPTY_PAYLOAD_HASH });
  check("S3 documentation, list with a query", /Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7$/.test(h.authorization), h.authorization.slice(-20));
}
{
  // S3 documentation, "Authenticating Requests: Using Query Parameters", the example of a link
  // that reads test.txt for a day: the whole link, signature included.
  const doc = s3Client({ endpoint: "https://s3.amazonaws.com", region: "us-east-1", accessKeyId: S3_DOC.accessKeyId, secretAccessKey: S3_DOC.secretAccessKey });
  const link = doc.presignGet("examplebucket", "test.txt", { expiresSeconds: 86400, date: S3_DOC.date });
  check("S3 documentation, a link signed in its query", link === "https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404", link.slice(-24));
  const bounds = [0, 604801].map((s) => {
    try {
      doc.presignGet("examplebucket", "test.txt", { expiresSeconds: s });
      return false;
    } catch {
      return true;
    }
  });
  check("a link lives one second to seven days, never more (S3's own bounds)", bounds.every(Boolean));
}
check("RFC 3986 encoding: unreserved kept, the rest escaped", uriEncode("a b+c*é~_.-") === "a%20b%2Bc%2A%C3%A9~_.-");
check("an object key keeps its slashes, a query value does not", uriEncode("dir/sub/f.txt", true) === "dir/sub/f.txt" && uriEncode("dir/f") === "dir%2Ff");
check("the canonical query is sorted and encoded, an empty value kept", canonicalQuery({ prefix: "a b", cors: "", "list-type": "2" }) === "cors=&list-type=2&prefix=a%20b");

// ── 2. The wire, against a server that checks what arrives ──
const keys = { accessKeyId: "AKIDFAKE", secretAccessKey: "fake/secret+key" };
const s3 = await startFakeS3({ ...keys, pageSize: 2 });
try {
  const client = s3Client({ endpoint: s3.endpoint, forcePathStyle: true, ...keys });
  await client.createBucket("projet-assets");
  check("a bucket is created", s3.buckets.has("projet-assets"));
  check("an existing bucket is seen, a missing one is not", (await client.bucketExists("projet-assets")) && !(await client.bucketExists("absent-assets")));

  const odd = ["photos/été 2026/plage (1).jpg", "a&b<c>.txt", "notes/x+y=z.md", "racine.txt", "vide/"];
  for (const k of odd) await client.putObject("projet-assets", k, Buffer.from(`contenu de ${k}`), "text/plain");
  check("keys with spaces, accents, parentheses, ampersands and plus signs are signed as sent", s3.buckets.get("projet-assets").size === odd.length);

  const listed = await client.listObjects("projet-assets");
  check("every page is read (5 objects, pages of 2)", listed.length === 5 && s3.requests.filter((r) => r.query["list-type"] === "2").length === 3);
  check("keys come back unescaped from the XML", listed.map((o) => o.key).sort().join("|") === [...odd].sort().join("|"));
  check("sizes come back", listed.find((o) => o.key === "racine.txt")?.size === Buffer.byteLength("contenu de racine.txt"));
  check("a prefix narrows the list", (await client.listObjects("projet-assets", { prefix: "photos/" })).length === 1);

  const got = await client.getObject("projet-assets", "photos/été 2026/plage (1).jpg");
  check("an object is read back byte for byte", got.toString("utf8") === "contenu de photos/été 2026/plage (1).jpg");
  const start = await client.getObject("projet-assets", "racine.txt", { bytes: 7 });
  check("only the start of an object, when asked (a file's header, without the whole file)", start.toString("utf8") === "contenu");
  check("the date each object was written comes back with the list", listed.every((o) => Number.isFinite(Date.parse(o.lastModified ?? ""))));

  // A link signed in its query: it reads ONE object, without any key, until it expires.
  const link = client.presignGet("projet-assets", "photos/été 2026/plage (1).jpg", { expiresSeconds: 60 });
  const read = await fetch(link);
  check("a signed link reads its object, with no key sent", read.status === 200 && (await read.text()) === "contenu de photos/été 2026/plage (1).jpg");
  check("... and the link carries no secret key, only the access key's name", !link.includes(encodeURIComponent(keys.secretAccessKey)) && !link.includes(keys.secretAccessKey));
  const other = link.replace("plage%20%281%29.jpg", "racine.txt").replace(`/photos/${encodeURI("été 2026")}/`, "/");
  check("... the same link pointed at another object is refused", other.includes("/projet-assets/racine.txt?") && (await fetch(other)).status === 403);
  const longer = link.replace("X-Amz-Expires=60", "X-Amz-Expires=604800");
  check("... a link whose life was lengthened is refused", (await fetch(longer)).status === 403);
  check("... a link writes nothing (a PUT through it is refused)", (await fetch(link, { method: "PUT", body: "remplacé" })).status === 403 && s3.buckets.get("projet-assets").get("photos/été 2026/plage (1).jpg").toString("utf8") === "contenu de photos/été 2026/plage (1).jpg");
  s3.now = () => Date.now() + 120_000;
  check("... and a link that has expired reads nothing", (await fetch(link)).status === 403);
  s3.now = () => Date.now();

  const dotted = await rejects(client.deleteObject("projet-assets", "photos/../racine.txt"));
  check("a key with a '..' segment is refused before sending (it would reach another object)", dotted?.s3Code === "UnaddressableKey" && s3.buckets.get("projet-assets").has("racine.txt"));

  const missing = await rejects(client.getObject("projet-assets", "absent.txt"));
  check("a missing object is an S3Error with its code", missing instanceof S3Error && missing.status === 404 && missing.s3Code === "NoSuchKey");

  await client.putBucketCors("projet-assets", [{ origins: ["https://exemple.fr", "http://localhost:3000"], methods: ["GET", "PUT"], headers: ["*"], exposeHeaders: ["ETag"], maxAgeSeconds: 3600 }]);
  const corsXml = s3.cors.get("projet-assets") || "";
  check("the CORS configuration arrives with a valid Content-MD5", /<AllowedOrigin>https:\/\/exemple\.fr<\/AllowedOrigin>/.test(corsXml) && /<AllowedMethod>PUT<\/AllowedMethod>/.test(corsXml) && /<MaxAgeSeconds>3600<\/MaxAgeSeconds>/.test(corsXml));

  const notEmpty = await rejects(client.deleteBucket("projet-assets"));
  check("a bucket that still holds objects is not deleted", notEmpty?.s3Code === "BucketNotEmpty");
  for (const o of listed) await client.deleteObject("projet-assets", o.key);
  await client.deleteBucket("projet-assets");
  check("emptied, then deleted", !s3.buckets.has("projet-assets"));

  const wrong = s3Client({ endpoint: s3.endpoint, forcePathStyle: true, accessKeyId: keys.accessKeyId, secretAccessKey: "not-the-secret" });
  const refused = await rejects(wrong.listObjects("projet-assets"));
  check("a wrong secret is refused by the server", refused?.status === 403 && refused?.s3Code === "SignatureDoesNotMatch");
  check("the error message never carries a key", refused && !String(refused.message).includes("not-the-secret") && !String(refused.message).includes(keys.accessKeyId));
} catch (e) {
  check("the wire section runs to its end", false, e.message);
} finally {
  await s3.close();
}

// ── 3. Virtual-hosted addressing, observed without a network ──
{
  const seen = [];
  const client = s3Client({
    endpoint: "https://acc.stockage.example", ...keys,
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      return new Response("", { status: 200 });
    },
  });
  await client.putObject("projet-assets", "dossier/a b.txt", Buffer.from("x"));
  const [call] = seen;
  check("virtual-hosted: the bucket goes in the host, the key in the path", call?.url === "https://projet-assets.acc.stockage.example/dossier/a%20b.txt");
  check("the Host header is left to the URL, the signature covers it", call && !("host" in call.init.headers) && /SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date,/.test(call.init.headers.authorization));
  const threw = await rejects(Promise.resolve().then(() => s3Client({ endpoint: "https://x.example" })));
  check("no client without a pair of keys", threw instanceof Error);
}

console.log(`\n${checks - failures}/${checks} verifications`);
// exitCode rather than exit(): on Windows, exiting right after a socket closes trips a
// libuv assertion and the process reports 127 instead of 1.
if (failures) process.exitCode = 1;
