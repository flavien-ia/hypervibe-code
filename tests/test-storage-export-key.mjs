#!/usr/bin/env node
// test-storage-export-key.mjs - The check a key of a project's weekly exports passes before it is
// handed over (scripts/storage/export-key.mjs, lot 7, step 6c), against an S3 storage in memory
// (fixtures/fake-s3.mjs). No network, no account.
//
// What it holds: a key limited to the exports bucket passes, and leaves nothing behind it; a key
// that reaches the site's bucket is never "bounded", whether it is the account's own, a key with
// rights on every object of the account, or one that a bucket without a policy lets in where the
// provider keeps an allow-list; a key that cannot do what an export needs is "refused" (another
// bucket's key, an expired one, an unknown one); a storage that does not answer is "unreachable",
// never a verdict; a bucket that does not exist proves nothing and is passed over.

import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts");
const load = (...p) => import(pathToFileURL(join(SCRIPTS, ...p)).href);
const { checkExportKey, PROBE_KEY } = await load("storage", "export-key.mjs");
const { startFakeS3 } = await load("..", "tests", "fixtures", "fake-s3.mjs");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 300)})` : ""}`);
}

const OWN = { accessKeyId: "COMPTE", secretAccessKey: "secret-du-compte" };
const EXPORTS = "vitrine-exports";
const SITE = "vitrine-assets";
const valuesOf = (s3, key, bucket = EXPORTS) => ({ endpoint: s3.endpoint, region: "auto", bucket, accessKeyId: key.accessKeyId, secretAccessKey: key.secretAccessKey });
const filled = (s3) => {
  for (const b of [EXPORTS, SITE]) s3.buckets.set(b, new Map([["fichier.txt", Buffer.from("x")]]));
};

let s3 = null;
try {
  console.log("── Une clé limitée au compartiment des exports ──");
  {
    const bounded = { accessKeyId: "EXPORT", secretAccessKey: "secret-export", objectsOnly: true, buckets: [EXPORTS] };
    s3 = await startFakeS3({ ...OWN, keys: [bounded] });
    filled(s3);
    const r = await checkExportKey(valuesOf(s3, bounded), { others: [SITE] });
    check("elle passe : elle écrit, relit, liste et retire dans le sien, et le site lui est refusé", r.ok === true, JSON.stringify(r));
    check("... sans rien laisser derrière elle", !s3.buckets.get(EXPORTS).has(PROBE_KEY) && s3.requests.some((q) => q.method === "DELETE" && q.path === `/${EXPORTS}/${PROBE_KEY}`));
    check("... ni rien toucher au site", [...s3.buckets.get(SITE).keys()].join() === "fichier.txt" && !s3.requests.some((q) => q.path.startsWith(`/${SITE}`) && q.method !== "GET"));
    const absent = await checkExportKey(valuesOf(s3, bounded), { others: ["autre-projet-assets", EXPORTS, ""] });
    check("un compartiment qui n'existe pas ne prouve rien, et n'est pas un refus de la clé", absent.ok === true, JSON.stringify(absent));
    await s3.close();
    s3 = null;
  }

  console.log("\n── Une clé qui atteint le site ──");
  {
    const objects = { accessKeyId: "OBJETS", secretAccessKey: "secret-objets", objectsOnly: true };
    s3 = await startFakeS3({ ...OWN, keys: [objects] });
    filled(s3);
    let r = await checkExportKey(valuesOf(s3, OWN), { others: [SITE] });
    check("la clé du compte : jamais remise", r.ok === false && r.reason === "not-bounded" && r.detail.includes(SITE), JSON.stringify(r));
    r = await checkExportKey(valuesOf(s3, objects), { others: [SITE] });
    check("une clé qui a des droits sur tous les objets du compte : jamais remise", r.ok === false && r.reason === "not-bounded", JSON.stringify(r));
    check("... et l'objet témoin est retiré quand même", !s3.buckets.get(EXPORTS).has(PROBE_KEY));
    await s3.close();
    s3 = null;
  }

  console.log("\n── Chez un fournisseur dont les compartiments n'admettent que ceux qu'ils nomment ──");
  {
    const MANAGER = "11111111-1111-4111-8111-111111111111";
    const APP = "22222222-2222-4222-8222-222222222222";
    const app = { accessKeyId: "APPLI", secretAccessKey: "secret-appli", principal: APP, objectsOnly: true };
    s3 = await startFakeS3({ ...OWN, allowList: { principal: MANAGER }, keys: [app] });
    filled(s3);
    const policy = (...principals) => JSON.stringify({ Version: "2023-04-17", Statement: principals.map((p, i) => ({ Sid: `S${i}`, Effect: "Allow", Principal: { SCW: `application_id:${p}` }, Action: ["s3:*"], Resource: [EXPORTS, `${EXPORTS}/*`, SITE, `${SITE}/*`] })) });
    s3.policies.set(EXPORTS, policy(MANAGER, APP));
    s3.policies.set(SITE, policy(MANAGER));
    let r = await checkExportKey(valuesOf(s3, app), { others: [SITE] });
    check("nommée dans la seule politique des exports : elle passe", r.ok === true, JSON.stringify(r));
    s3.policies.delete(SITE);
    r = await checkExportKey(valuesOf(s3, app), { others: [SITE] });
    check("un compartiment du site sans politique la laisse entrer : jamais remise", r.ok === false && r.reason === "not-bounded", JSON.stringify(r));
    s3.policies.set(EXPORTS, policy(MANAGER));
    s3.policies.set(SITE, policy(MANAGER));
    r = await checkExportKey(valuesOf(s3, app), { others: [SITE] });
    check("absente de la politique des exports : refusée", r.ok === false && r.reason === "refused", JSON.stringify(r));
    await s3.close();
    s3 = null;
  }

  console.log("\n── Une clé qui ne peut pas exporter ──");
  {
    const other = { accessKeyId: "AUTRE", secretAccessKey: "secret-autre", objectsOnly: true, buckets: [SITE] };
    const expired = { accessKeyId: "PERIMEE", secretAccessKey: "secret-perime", objectsOnly: true, buckets: [EXPORTS], expired: true };
    s3 = await startFakeS3({ ...OWN, keys: [other, expired] });
    filled(s3);
    let r = await checkExportKey(valuesOf(s3, other), { others: [SITE] });
    check("la clé d'un autre compartiment : refusée, en disant ce qu'elle ne peut pas", r.ok === false && r.reason === "refused" && /may not write in the exports bucket/.test(r.detail), JSON.stringify(r));
    r = await checkExportKey(valuesOf(s3, expired), { others: [SITE] });
    check("une clé expirée : refusée", r.ok === false && r.reason === "refused", JSON.stringify(r));
    r = await checkExportKey({ ...valuesOf(s3, OWN), accessKeyId: "INCONNUE" }, { others: [SITE] });
    check("une clé inconnue : refusée", r.ok === false && r.reason === "refused", JSON.stringify(r));
    r = await checkExportKey({ ...valuesOf(s3, OWN), secretAccessKey: "pas-le-bon-secret" }, { others: [SITE] });
    check("un secret qui ne va pas avec la clé : refusée, sans le répéter", r.ok === false && r.reason === "refused" && !r.detail.includes("pas-le-bon-secret"), JSON.stringify(r));
    await s3.close();
    s3 = null;
  }
  {
    // A key that may write and delete, and not read back (rights by provider project, as Scaleway).
    const blind = { accessKeyId: "AVEUGLE", secretAccessKey: "secret-aveugle", project: "p1", rights: () => ({ sets: ["ObjectStorageObjectsWrite", "ObjectStorageObjectsDelete"], projects: ["p1"] }) };
    s3 = await startFakeS3({ ...OWN, keys: [blind] });
    filled(s3);
    s3.projectOf.set(EXPORTS, "p1");
    const r = await checkExportKey(valuesOf(s3, blind), { others: [SITE] });
    check("une clé qui écrit sans pouvoir relire : refusée, et son objet témoin ne reste pas", r.ok === false && r.reason === "refused" && /may not read back what it wrote/.test(r.detail) && !s3.buckets.get(EXPORTS).has(PROBE_KEY), JSON.stringify(r));
    await s3.close();
    s3 = null;
  }

  console.log("\n── Un stockage qui ne répond pas ──");
  {
    // A port that was just free, and closed again: nothing answers there.
    const port = await new Promise((done) => {
      const srv = createServer().listen(0, "127.0.0.1", () => {
        const p = srv.address().port;
        srv.close(() => done(p));
      });
    });
    const r = await checkExportKey({ endpoint: `http://127.0.0.1:${port}`, region: "auto", bucket: EXPORTS, ...OWN }, { others: [SITE] });
    check("rien ne répond : « injoignable », jamais un verdict sur la clé", r.ok === false && r.reason === "unreachable", JSON.stringify(r));
  }
} catch (e) {
  check("la recette va jusqu'au bout", false, e?.stack ?? e);
} finally {
  await s3?.close();
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.error(`${failures} ECHEC(S)`);
  process.exit(1);
}
