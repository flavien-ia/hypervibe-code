#!/usr/bin/env node
// test-storage-site-key.mjs - The site's own key for its bucket, made by the harness (decided on
// 19/11/2026).
//
// Where the storage provider's account API makes bearers and keys, a person's harness makes the
// key the site's code reaches its bucket with, instead of six steps of the provider's console by
// hand. Held here, against a local S3 server that applies bucket policies as an allow-list and an
// in-memory account API (fixtures/fake-s3.mjs, fixtures/fake-scaleway-account.mjs):
//   - the key is the bucket's own: a bearer named after the bucket, rights on objects only on the
//     provider Project that holds it, named in that bucket's access policy and in no other;
//   - it reaches its bucket, and is refused in the neighbouring bucket, on the list of buckets,
//     on its own bucket's policy, and when asked to create a bucket;
//   - its two values are written in the project's .env under the project's names, never returned
//     nor printed; a key that exists is not doubled; a rotation makes a new one beside the old,
//     which goes only when asked;
//   - nothing is made while another bucket of the same Project has no access policy (the key
//     would reach it): they are named;
//   - whatever a failed call made is taken back; an account's key that may not make keys answers
//     "by hand", with the procedure; a destroyed bucket takes its bearer with it;
//   - a harness that does not ask for it (an organisation's) keeps answering "made by hand".
// The same file in the three harnesses. Nothing here reaches a provider.
//
//   node --import ./tests/_no-real-vault.mjs tests/test-storage-site-key.mjs

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { EXIT } = await load("stack/contract.mjs");
const storage = await load("storage/storage.mjs");
const creds = await load("storage/credentials.mjs");
const s3mod = await load("storage/providers/s3/index.mjs");
const { s3Client } = await load("storage/s3.mjs");
const { startFakeS3 } = await load("../tests/fixtures/fake-s3.mjs");
const { fakeScalewayAccount } = await load("../tests/fixtures/fake-scaleway-account.mjs");

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${!ok && detail ? ` (${String(detail).slice(0, 700)})` : ""}`);
}
const rejects = (p) => Promise.resolve().then(() => p).then(() => null, (e) => e);

const WORK = mkdtempSync(join(tmpdir(), "hv-site-key-"));
let n = 0;
const project = (env = null) => {
  n += 1;
  const dir = join(WORK, `projet-${n}`);
  mkdirSync(dir, { recursive: true });
  if (env !== null) writeFileSync(join(dir, ".env"), env, "utf8");
  return dir;
};
const NAMES = { accessKeyId: "S3_ACCESS_KEY_ID", secretAccessKey: "S3_SECRET_ACCESS_KEY" };
const envOf = (dir) => Object.fromEntries((existsSync(join(dir, ".env")) ? readFileSync(join(dir, ".env"), "utf8") : "").split(/\r?\n/).filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));

async function world({ caller = {} } = {}) {
  const account = fakeScalewayAccount({ caller });
  const s3 = await startFakeS3({ accessKeyId: account.callerKey.accessKeyId, secretAccessKey: account.callerKey.secretAccessKey, region: "fr-par", allowList: { principal: account.callerKey.principal } });
  account.onKey = (k) => s3.addKey(k);
  const options = { displayName: "Compte", pathStyle: true, policyDialect: "scaleway", account: "scaleway", settleWaits: [0, 0], residencies: [{ id: "fr-par", label: "Paris, France", eu: true, region: "fr-par", endpoint: s3.endpoint }] };
  const inject = { module: s3mod, options, source: "machine", credential: () => ({ ...account.callerKey }), fetchImpl: account.fetch };
  const dir = project();
  const open = (projectDir = dir) => storage.openStorage({ projectDir, ...inject });
  // A bucket the account's key makes lives in the provider Project that key prefers.
  const make = async (name) => {
    const st = await open();
    await st.module.createBucket({ name, residency: "fr-par" });
    s3.projectOf.set(name, account.organizationId);
  };
  const siteClient = (dir2) => {
    const e = envOf(dir2);
    return s3Client({ endpoint: s3.endpoint, region: "fr-par", forcePathStyle: true, accessKeyId: e.S3_ACCESS_KEY_ID, secretAccessKey: e.S3_SECRET_ACCESS_KEY });
  };
  return { account, s3, inject, open, make, siteClient, dir };
}

try {
  // ── 1. the key is made, bounded, written ────────────────────────────────────
  console.log("── La clé du site, faite par le harnais ──");
  {
    const w = await world();
    try {
      await w.make("vitrine-assets");
      await w.make("voisin-assets");
      const dir = project("NEXT_PUBLIC_APP_URL=http://localhost:3000\n");
      const st = await w.open(dir);
      const made = await st.module.provideCredentials({ name: "vitrine-assets", residency: "fr-par" }, { dir, names: NAMES, makeKey: true });
      const bearer = [...w.account.applications.values()].find((a) => a.name === "hypervibe-vitrine-assets-site");
      const rights = bearer ? w.account.rightsOf(bearer.id) : null;
      check("un porteur au nom du seau, des droits sur les objets seulement, sur le Project qui tient le seau", Boolean(bearer) && made.bearer?.name === "hypervibe-vitrine-assets-site" && made.bearer.created === true && JSON.stringify(rights) === JSON.stringify({ sets: ["ObjectStorageObjectsRead", "ObjectStorageObjectsWrite", "ObjectStorageObjectsDelete"], projects: [w.account.organizationId] }), JSON.stringify({ made: made.bearer, rights }));
      const env = envOf(dir);
      check("les deux valeurs sont écrites dans le .env du projet sous ses noms, la ligne d'avant gardée", JSON.stringify(made.written) === JSON.stringify(["S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"]) && Boolean(env.S3_ACCESS_KEY_ID) && Boolean(env.S3_SECRET_ACCESS_KEY) && env.NEXT_PUBLIC_APP_URL === "http://localhost:3000" && env.S3_ACCESS_KEY_ID !== w.account.callerKey.accessKeyId);
      check("... et jamais rendues : la réponse ne porte ni la clé ni son secret", !JSON.stringify(made).includes(env.S3_SECRET_ACCESS_KEY) && !JSON.stringify(made).includes(env.S3_ACCESS_KEY_ID));
      check("la clé dit le jour où elle s'arrête quand l'organisation plafonne la vie de ses clés (un rappel se pose sur l'horloge)", typeof made.keyExpiresAt === "string" && (Date.parse(made.keyExpiresAt) - Date.now()) / 86400000 > 300);
      const policy = JSON.parse(w.s3.policies.get("vitrine-assets"));
      const other = JSON.parse(w.s3.policies.get("voisin-assets"));
      const names = (p) => JSON.stringify(p.Statement.map((s) => s.Principal));
      check("elle est nommée dans la politique d'accès de SON seau, et d'aucun autre", names(policy).includes(`application_id:${bearer.id}`) && !names(other).includes(bearer.id));

      const site = w.siteClient(dir);
      await site.putObject("vitrine-assets", "photo.txt", Buffer.from("une photo"), "text/plain");
      const back = await site.getObject("vitrine-assets", "photo.txt");
      const listed = await site.listObjects("vitrine-assets");
      check("elle atteint son seau : écrire, relire, lister", Buffer.from(back.body ?? back).toString("utf8").includes("une photo") && listed.some((o) => o.key === "photo.txt"));
      const refused = async (p) => /AccessDenied/.test((await rejects(p))?.s3Code ?? "");
      check("elle est refusée dans le seau voisin (lire, écrire, lister)", (await refused(site.listObjects("voisin-assets"))) && (await refused(site.putObject("voisin-assets", "x.txt", Buffer.from("x"), "text/plain"))) && (await refused(site.getObject("voisin-assets", "x.txt"))));
      check("... et pour tout ce qui n'est pas un objet : la liste des seaux, la politique de son seau, créer un seau", (await refused(site.listBuckets())) && (await refused(site.getBucketPolicy("vitrine-assets"))) && (await refused(site.createBucket("encore-un"))));

      const keysBefore = w.account.keys.size;
      const again = await (await w.open(dir)).module.provideCredentials({ name: "vitrine-assets", residency: "fr-par" }, { dir, names: NAMES, makeKey: true });
      check("redemandée, la clé qui existe n'est ni relue ni doublée", again.existing === true && again.written.length === 0 && w.account.keys.size === keysBefore && envOf(dir).S3_ACCESS_KEY_ID === env.S3_ACCESS_KEY_ID);

      const rotated = await (await w.open(dir)).module.provideCredentials({ name: "vitrine-assets", residency: "fr-par" }, { dir, names: NAMES, makeKey: true, rotate: true });
      const after = envOf(dir);
      check("une rotation fait une clé neuve à côté de l'ancienne, qui marche encore", rotated.existing === false && rotated.previousKeys === 1 && after.S3_ACCESS_KEY_ID !== env.S3_ACCESS_KEY_ID && w.account.keys.size === keysBefore + 1 && (await site.listObjects("vitrine-assets")).length === 1 && (await w.siteClient(dir).listObjects("vitrine-assets")).length === 1);
      const retired = await (await w.open(dir)).module.provideCredentials({ name: "vitrine-assets", residency: "fr-par" }, { dir, names: NAMES, makeKey: true, retireOld: true });
      check("... et l'ancienne ne part que sur demande : elle est alors refusée, la neuve marche", retired.retired === 1 && retired.written.length === 0 && w.account.keys.size === keysBefore && (await refused(site.listObjects("vitrine-assets"))) && (await w.siteClient(dir).listObjects("vitrine-assets")).length === 1);

      // Beta 2 (26/11/2026): after a change of provider the .env still carries the previous
      // provider's key under the same names. The names alone must not make it "existing".
      const ownKey = envOf(dir).S3_ACCESS_KEY_ID;
      const envFile = join(dir, ".env");
      writeFileSync(envFile, readFileSync(envFile, "utf8").replace(`S3_ACCESS_KEY_ID=${ownKey}`, "S3_ACCESS_KEY_ID=CLE-D-UN-AUTRE-FOURNISSEUR"), "utf8");
      const keysForeign = w.account.keys.size;
      const replaced = await (await w.open(dir)).module.provideCredentials({ name: "vitrine-assets", residency: "fr-par" }, { dir, names: NAMES, makeKey: true });
      check("une clé d'un autre fournisseur sous les mêmes noms n'est pas prise pour celle du projet : une clé neuve est faite (26/11)", replaced.existing === false && replaced.written.length === 2 && w.account.keys.size === keysForeign + 1 && envOf(dir).S3_ACCESS_KEY_ID !== "CLE-D-UN-AUTRE-FOURNISSEUR" && (await w.siteClient(dir).listObjects("vitrine-assets")).length === 1, JSON.stringify(replaced));

      // By the facade, as a skill calls it: a person's harness asks for the key, an organisation's does not.
      const dir2 = project("");
      await w.make("boutique-assets");
      const cli = await storage.runCli(["credentials", "boutique-assets", "--residency", "fr-par", "--project-dir", dir2], w.inject);
      if (creds.MAKES_SITE_KEY === true) {
        check("par la façade, dans le harnais d'une personne : code 0, les noms écrits, aucun secret affiché", cli.code === 0 && JSON.stringify(cli.out.written) === JSON.stringify(["S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"]) && Boolean(envOf(dir2).S3_SECRET_ACCESS_KEY) && !JSON.stringify(cli.out).includes(envOf(dir2).S3_SECRET_ACCESS_KEY), JSON.stringify(cli.out));
        // Beta 2 (26/11/2026): --rotate and --retire-old were read as options with a value.
        const beforeRotate = envOf(dir2).S3_ACCESS_KEY_ID;
        const cliRotate = await storage.runCli(["credentials", "boutique-assets", "--residency", "fr-par", "--project-dir", dir2, "--rotate"], w.inject);
        check("par la façade, --rotate en dernière position fait bien la rotation", cliRotate.code === 0 && cliRotate.out.existing === false && cliRotate.out.previousKeys === 1 && envOf(dir2).S3_ACCESS_KEY_ID !== beforeRotate, JSON.stringify(cliRotate.out));
        const cliRetire = await storage.runCli(["credentials", "boutique-assets", "--retire-old", "--residency", "fr-par", "--project-dir", dir2], w.inject);
        check("... et --retire-old, même suivi d'une autre option, retire l'ancienne", cliRetire.code === 0 && cliRetire.out.retired === 1, JSON.stringify(cliRetire.out));
      } else {
        check("par la façade, dans le harnais d'une organisation : la clé reste faite à la main (code 6), rien n'est créé", cli.code === EXIT.UNSUPPORTED && !envOf(dir2).S3_SECRET_ACCESS_KEY && ![...w.account.applications.values()].some((a) => a.name === "hypervibe-boutique-assets-site"), JSON.stringify(cli.out));
      }
      const notAsked = await rejects((await w.open(dir2)).module.provideCredentials({ name: "boutique-assets", residency: "fr-par" }, { dir: dir2, names: NAMES }));
      check("sans `makeKey`, le module répond « à la main », avec sa procédure", notAsked?.code === EXIT.UNSUPPORTED && /SETUP\.md#s3-keys$|#scaleway-project-key$/.test(notAsked.procedure ?? ""));

      // A destroyed bucket takes the bearer of its key with it.
      const st3 = await w.open(dir);
      const gone = await st3.module.destroyBucket({ name: "vitrine-assets", residency: "fr-par" }, { confirm: "vitrine-assets", backedUp: "refused" });
      check("un seau détruit emporte le porteur de sa clé, ses clés et ses droits", gone.objectsDeleted === 1 && Array.isArray(gone.siteKeyRemoved) && gone.siteKeyRemoved.some((x) => /bearer hypervibe-vitrine-assets-site/.test(x)) && ![...w.account.applications.values()].some((a) => a.name === "hypervibe-vitrine-assets-site") && ![...w.account.policies.values()].some((p) => p.name === "hypervibe-vitrine-assets-site"), JSON.stringify(gone));
      const plain = await st3.module.destroyBucket({ name: "voisin-assets", residency: "fr-par" }, { confirm: "voisin-assets", backedUp: "refused" });
      check("... et un seau sans clé du site se détruit comme avant", plain.objectsDeleted === 0 && plain.siteKeyRemoved === undefined);
    } finally {
      await w.s3.close();
    }
  }

  // ── 2. nothing is made that is not bounded ──────────────────────────────────
  console.log("\n── Rien n'est fait qui ne soit pas borné ──");
  {
    const w = await world();
    try {
      await w.make("vitrine-assets");
      // A bucket of the same Project that the harness did not make: no access policy.
      w.s3.buckets.set("ancien-seau", new Map());
      w.s3.projectOf.set("ancien-seau", w.account.organizationId);
      const dir = project("");
      const apps = w.account.applications.size;
      const keys = w.account.keys.size;
      const e = await rejects((await w.open(dir)).module.provideCredentials({ name: "vitrine-assets", residency: "fr-par" }, { dir, names: NAMES, makeKey: true }));
      check("un seau du même Project sans politique d'accès : refus, le seau nommé, rien de créé, rien d'écrit", e?.reason === "not-bounded" && e.buckets?.[0]?.name === "ancien-seau" && /ancien-seau/.test(e.message) && w.account.applications.size === apps && w.account.keys.size === keys && !envOf(dir).S3_ACCESS_KEY_ID, e?.message);
      if (creds.MAKES_SITE_KEY === true) {
        const cli = await storage.runCli(["credentials", "vitrine-assets", "--residency", "fr-par", "--project-dir", dir], w.inject);
        check("par la façade : code 1, la raison, les seaux nommés et la procédure, pour que la skill les dise", cli.code === EXIT.ERROR && cli.out.reason === "not-bounded" && cli.out.buckets?.[0]?.name === "ancien-seau" && /#scaleway-project-key$|#s3-keys$/.test(cli.out.procedure ?? "") && !envOf(dir).S3_ACCESS_KEY_ID, JSON.stringify(cli.out));
      }
      const absent = await rejects((await w.open(dir)).module.provideCredentials({ name: "nulle-part", residency: "fr-par" }, { dir, names: NAMES, makeKey: true }));
      check("un seau qui n'existe pas : refus (code 4), rien de créé", absent?.code === EXIT.NOT_FOUND && w.account.applications.size === apps);
    } finally {
      await w.s3.close();
    }
  }

  // ── 3. what fails is taken back ─────────────────────────────────────────────
  console.log("\n── Ce qui échoue est repris ──");
  {
    const w = await world();
    try {
      await w.make("vitrine-assets");
      // The bucket lives in another provider Project than the one the account's key prefers.
      w.s3.projectOf.set("vitrine-assets", "un-autre-project");
      const dir = project("AUTRE=1\n");
      const apps = w.account.applications.size;
      const policies = w.account.policies.size;
      const keys = w.account.keys.size;
      const e = await rejects((await w.open(dir)).module.provideCredentials({ name: "vitrine-assets", residency: "fr-par" }, { dir, names: NAMES, makeKey: true }));
      const policy = JSON.parse(w.s3.policies.get("vitrine-assets"));
      check("une clé qui n'atteint pas son seau : refus, et tout ce qui a été fait pour elle est repris (porteur, droits, clé, ligne de la politique, .env intact)", e?.reason === "not-reaching" && /#scaleway-project-key$|#s3-keys$/.test(e.procedure ?? "") && w.account.applications.size === apps && w.account.policies.size === policies && w.account.keys.size === keys && policy.Statement.every((s) => s.Sid === "HypervibeManage") && readFileSync(join(dir, ".env"), "utf8") === "AUTRE=1\n", `${e?.message} | ${JSON.stringify(policy.Statement.map((s) => s.Sid))}`);
    } finally {
      await w.s3.close();
    }
  }
  {
    // The account's key may read the account, not make bearers nor keys.
    const w = await world({ caller: { rights: ["projects"] } });
    try {
      await w.make("vitrine-assets");
      const dir = project("");
      const e = await rejects((await w.open(dir)).module.provideCredentials({ name: "vitrine-assets", residency: "fr-par" }, { dir, names: NAMES, makeKey: true }));
      check("une clé de compte qui ne peut pas faire de clés : « à la main », avec la procédure, rien d'écrit", e?.code === EXIT.UNSUPPORTED && e.reason === "account-rights" && /#scaleway-project-key$|#s3-keys$/.test(e.procedure ?? "") && !envOf(dir).S3_ACCESS_KEY_ID && w.account.keys.size === 1, `${e?.code} ${e?.reason} ${e?.message}`);
    } finally {
      await w.s3.close();
    }
  }

  // ── the managing application's ID, read at the provider when it was not filed ──
  console.log("── L'identifiant de l'application qui gère le stockage ──");
  {
    const w = await world();
    try {
      // The vault holds the two keys only, as the host's sheet files them: no application ID.
      const deuxCles = () => ({ accessKeyId: w.account.callerKey.accessKeyId, secretAccessKey: w.account.callerKey.secretAccessKey });
      const st = await storage.openStorage({ projectDir: w.dir, ...w.inject, credential: deuxCles });
      const e = await rejects(st.module.createBucket({ name: "sans-id-assets", residency: "fr-par" }));
      const policy = w.s3.policies.get("sans-id-assets");
      check("sans identifiant au coffre, il est lu chez le fournisseur : le seau est créé et sa politique nomme l'application de la clé", e === null && typeof policy === "string" && policy.includes(`application_id:${w.account.callerKey.principal}`), e?.message ?? String(policy).slice(0, 300));
    } finally {
      await w.s3.close();
    }
  }
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} vérifications`);
if (failures) process.exit(1);
