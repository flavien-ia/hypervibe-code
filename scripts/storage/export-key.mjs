// export-key.mjs - The check every key of a project's weekly exports passes before it is handed
// over (lot 7, step 6c), whoever made it: a provider's API, or the person in a dashboard.
//
// The exports have a bucket of their own so that the key the repository holds reaches them and
// nothing else: a key that reaches the site's objects would put them within reach of every run
// of the repository's automations. So, through the harness's own S3 client, the key must:
//   - write a probe object in the exports bucket, read it back, find it in the listing, remove it;
//   - be refused the listing of every other bucket it is checked against (the site's).
// A provider cannot be asked what a key may do: it is asked to do it. A refusal answers
// AccessDenied (or 401/403); a bucket that does not exist (404) proves nothing either way and is
// passed over. Any other answer means nothing could be decided: "unreachable", never "bounded".

import { s3Client } from "./s3.mjs";

/** The probe's key: under the folder the exports go to, so that a key limited to that folder
 *  passes too, and named so that nobody takes it for an export. */
export const PROBE_KEY = "exports/.hypervibe-key-check";
const PROBE_BODY = "This object checks the key of the weekly exports. It is removed at once.";

const refusal = (e) => e?.status === 401 || e?.status === 403 || /^(AccessDenied|InvalidAccessKeyId|SignatureDoesNotMatch|AllAccessDisabled)$/.test(String(e?.s3Code ?? ""));
const said = (e) => String(e?.message ?? e).trim().replace(/\.+$/, "");

/**
 * @param {{endpoint: string, region?: string, bucket: string, accessKeyId: string, secretAccessKey: string}} values
 *   what the repository will hold
 * @param {{others?: string[], fetchImpl?: typeof fetch}} [o]  `others`: the buckets the key must
 *   not reach (the site's), by name
 * @returns {Promise<{ok: true} | {ok: false, reason: "refused"|"not-bounded"|"unreachable", detail: string}>}
 *   "refused": the key cannot do what an export needs in its bucket (revoked, expired, without
 *   the rights, or limited to another bucket); "not-bounded": it reaches a bucket it must not.
 */
export async function checkExportKey(values, { others = [], fetchImpl } = {}) {
  const c = s3Client({
    endpoint: values.endpoint,
    region: values.region || "auto",
    forcePathStyle: true,
    accessKeyId: values.accessKeyId,
    secretAccessKey: values.secretAccessKey,
    ...(fetchImpl ? { fetchImpl } : {}),
  });

  // 1. What an export needs, in its own bucket.
  let step = "write in the exports bucket";
  try {
    await c.putObject(values.bucket, PROBE_KEY, Buffer.from(PROBE_BODY), "text/plain");
    step = "read back what it wrote";
    const back = String(await c.getObject(values.bucket, PROBE_KEY));
    step = "list the exports bucket";
    const listed = (await c.listObjects(values.bucket, { prefix: PROBE_KEY })).some((o) => o.key === PROBE_KEY);
    step = "remove what it wrote";
    await c.deleteObject(values.bucket, PROBE_KEY);
    if (back !== PROBE_BODY) return { ok: false, reason: "unreachable", detail: `the object it wrote in ${values.bucket} did not read back as written` };
    if (!listed) return { ok: false, reason: "refused", detail: `it wrote in ${values.bucket} and does not see it in the bucket's listing` };
  } catch (e) {
    // What it wrote, if it could, does not stay: tried once, whatever the key may do.
    if (step !== "write in the exports bucket") await c.deleteObject(values.bucket, PROBE_KEY).catch(() => {});
    return refusal(e) ? { ok: false, reason: "refused", detail: `it may not ${step} (${said(e)})` } : { ok: false, reason: "unreachable", detail: `${step}: ${said(e)}` };
  }

  // 2. What it must never reach.
  for (const name of others) {
    if (!name || name === values.bucket) continue;
    try {
      await c.listObjects(name, { max: 1 });
      return { ok: false, reason: "not-bounded", detail: `it lists the bucket ${name}, which is not the exports'` };
    } catch (e) {
      if (refusal(e) || e?.status === 404) continue;
      return { ok: false, reason: "unreachable", detail: `listing ${name}: ${said(e)}` };
    }
  }
  return { ok: true };
}
