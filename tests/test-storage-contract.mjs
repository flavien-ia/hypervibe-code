#!/usr/bin/env node
// test-storage-contract.mjs - The storage capability: its modules, its facade, and where
// this harness keeps the management credential.
//
// Every module under scripts/storage/providers/ goes through the same conformance checks
// (scripts/storage/contract.mjs). The facade is then run end to end on the module of today's
// stack, against an in-memory copy of its provider's API (fixtures/fake-cloudflare.mjs) and a
// local S3 server that checks every signature (fixtures/fake-s3.mjs): nothing here reaches a
// real account. The five rules of the contract each have their checks, marked (rule N).

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const WORK = mkdtempSync(join(tmpdir(), "hv-storage-"));
// Never the machine's own stack manifest: the storage resolves to today's fallback.
process.env.HYPERVIBE_STACK_HOME = join(WORK, "home");
delete process.env.HYPERVIBE_STACK_STORAGE;

const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { EXIT, ProviderError, assertModule } = await load("stack/contract.mjs");
const { MANAGEMENT, ENV, LEGACY_ENV, ACCESS_ENV, BUCKET_NAME, defaultBucket, exportBucket } = await load("storage/contract.mjs");
const storage = await load("storage/storage.mjs");
const creds = await load("storage/credentials.mjs");
const { parseEnv, readProjectEnv } = await load("storage/project-env.mjs");
const { startFakeS3 } = await import(pathToFileURL(join(HERE, "fixtures", "fake-s3.mjs")).href);
const { fakeCloudflare } = await import(pathToFileURL(join(HERE, "fixtures", "fake-cloudflare.mjs")).href);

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
let n = 0;
function project(files = {}) {
  n += 1;
  const dir = join(WORK, `projet-${n}`);
  mkdirSync(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), typeof content === "string" ? content : JSON.stringify(content, null, 2));
  }
  return dir;
}
const manifest = (resources) => ({ ".hypervibe/resources.json": { version: 1, resources } });
const TOKEN = "cf-recette-token";
const credential = () => TOKEN;

try {
  // ── 0. The contract is the frozen one (20/09/2026) ────────────────────────
  // Two providers passed on real accounts against these lists. Changing one is a decision
  // written in the plan, made here and in every module at once, never a side effect.
  {
    const FROZEN = {
      required: ["residencies", "createBucket", "listBuckets", "connectionSettings", "setPublicAccess", "setCors", "provideCredentials", "destroyBucket"],
      // projectAccess and removeProjectAccess: decision of 20/09/2026 (an organisation's side
      // for providers other than the default one), written in the plan and in the contract.
      // exportPlace and removeExportPlace: the plan, lot 7, step 6 (12/10/2026: where the weekly
      // export of a database by its project's repository goes).
      optional: ["copyBucket", "objectAccess", "grantAccess", "revokeAccess", "projectAccess", "removeProjectAccess", "exportPlace", "removeExportPlace"],
      access: { sitePrincipal: "S3_SITE_PRINCIPAL" },
      env: { endpoint: "S3_ENDPOINT", region: "S3_REGION", forcePathStyle: "S3_FORCE_PATH_STYLE", bucket: "S3_BUCKET", publicUrl: "S3_PUBLIC_URL", accessKeyId: "S3_ACCESS_KEY_ID", secretAccessKey: "S3_SECRET_ACCESS_KEY" },
      legacy: { endpoint: "R2_ENDPOINT", region: null, forcePathStyle: null, bucket: "R2_BUCKET_NAME", publicUrl: "R2_PUBLIC_URL", accessKeyId: "R2_ACCESS_KEY_ID", secretAccessKey: "R2_SECRET_ACCESS_KEY" },
    };
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    check("the contract is the frozen one: its verbs, required and optional", same([...MANAGEMENT.required], FROZEN.required) && same([...MANAGEMENT.optional], FROZEN.optional),
      "a verb changed: that is a decision for the plan, with every module and this list moved together");
    check("the contract is the frozen one: the names a project's storage variables carry", same({ ...ENV }, FROZEN.env) && same({ ...LEGACY_ENV }, FROZEN.legacy) && same({ ...ACCESS_ENV }, FROZEN.access),
      "a variable name changed: projects already deployed read these names");
    check("the bucket of the exports is the project's own, apart from the site's, and a name S3 takes", exportBucket("site-dupont") === "site-dupont-exports" && exportBucket("site-dupont") !== defaultBucket("site-dupont") && BUCKET_NAME.test(exportBucket("site-dupont")));
    // Decision 17 of the pass before lot 9: the comment of LEGACY_ENV right above its constant,
    // ACCESS_ENV's above ACCESS_ENV, and the amendment dated in the header.
    const text = readFileSync(join(SCRIPTS, "storage", "contract.mjs"), "utf8").replace(/\r\n/g, "\n");
    check("decision 17: each of the two comments sits right above its own constant, and the header dates the amendment", /The names projects created before the contract use\. Read, never written\.[\s\S]{0,260}\*\/\nexport const LEGACY_ENV = /.test(text) && /it is never pushed to the hosting\. \*\/\nexport const ACCESS_ENV = /.test(text) && /22\/10\/2026, decision 17 of the pass before lot 9/.test(text));
  }

  // ── 1. Every module conforms ──────────────────────────────────────────────
  const providersDir = join(SCRIPTS, "storage", "providers");
  for (const name of readdirSync(providersDir).sort()) {
    const mod = await load(`storage/providers/${name}/index.mjs`);
    const problems = assertModule(mod, MANAGEMENT);
    check(`${name}: conforms to the storage contract`, problems.length === 0, problems.join("; "));
    const s = mod.meta.secret;
    const oneField = typeof s?.field === "string" && Array.isArray(s?.env) && s.env.length > 0;
    const pair = s?.fields && typeof s.fields === "object" && Object.keys(s.fields).every((k) => typeof s.fields[k] === "string" && Array.isArray(s.env?.[k]) && s.env[k].length > 0);
    check(`${name}: declares its management credential (vault item, its field or fields, their environment names)`, typeof s?.item === "string" && typeof s?.label === "string" && (oneField || pair));
    mod.configure({ options: mod.meta.exampleOptions ?? {}, credential: () => null });
    const res = mod.residencies();
    check(`${name}: offers an EU residency, and it is the default (rule 1)`, res.some((r) => r.eu && r.default) && res.filter((r) => r.default).length === 1);
    const source = readFileSync(join(providersDir, name, "index.mjs"), "utf8");
    const setup = existsSync(join(providersDir, name, "SETUP.md")) ? readFileSync(join(providersDir, name, "SETUP.md"), "utf8") : "";
    const anchors = [...source.matchAll(/\$\{SETUP\}#([a-z0-9-]+)/g)].map((m) => m[1]);
    const missing = anchors.filter((a) => !setup.includes(`{#${a}}`));
    check(`${name}: every procedure it points at exists in its SETUP.md`, setup && anchors.length > 0 && missing.length === 0, missing.join(", "));
    // What its key must be allowed, as every capability says it (the contract amended on 17/10/2026,
    // lot 8 step 8e): the lines a person ticks in the provider's words, or plain words, with the
    // section of its sheet that says how; for each preset, the preset's own.
    const keyOk = (s) => typeof s?.item === "string" && ((Array.isArray(s.rights) && s.rights.length > 0 && s.rights.every((r) => typeof r === "string" && r.trim())) || (typeof s.need === "string" && s.need.trim().length > 0)) && typeof s.procedure === "string" && s.procedure.startsWith(`scripts/storage/providers/${name}/SETUP.md#`) && setup.includes(`{#${s.procedure.split("#")[1]}}`);
    for (const options of [{}, ...(mod.meta.presets ?? []).map((preset) => ({ preset }))]) {
      mod.configure({ options, credential: () => null });
      const needs = mod.requirements();
      const own = typeof mod.secretFor === "function" ? mod.secretFor(options).item : mod.meta.secret.item;
      check(`${name}${options.preset ? ` (${options.preset})` : ""}: says its key and what it must be allowed, with its section (8e)`, Array.isArray(needs.secrets) && needs.secrets.length > 0 && needs.secrets.every(keyOk) && needs.secrets.every((s) => s.item === own), JSON.stringify(needs.secrets));
      if (options.preset && name === "s3") check(`${name} (${options.preset}): its lines are its preset's, in that provider's words`, needs.secrets.every((s) => Array.isArray(s.rights) && s.rights.length > 0), JSON.stringify(needs.secrets));
    }
    mod.configure({ options: mod.meta.exampleOptions ?? {}, credential: () => null });
  }

  // ── 2. The module of today's stack, against its provider's API ────────────
  {
    const cf = fakeCloudflare({ token: TOKEN, pageSize: 2 });
    const st = await storage.openStorage({ projectDir: project(), credential, fetchImpl: cf.fetch });
    const mod = st.module;
    check("without any stack manifest, the storage is the one the harness always used", st.source === "default");

    for (const [b, r] of [["alpha-assets", "eu"], ["beta-assets", "eu"], ["gamma-assets", "eu"], ["alpha-assets", "global"]]) cf.seed(b, r);
    const all = await mod.listBuckets();
    check("every page of the list is read, in each residency", all.length === 4 && all.filter((b) => b.residency === "eu").length === 3);
    check("the residency travels on every call that concerns it (rule 1)", cf.calls.filter((c) => c.path.endsWith("/r2/buckets") && c.residency === "eu").length === 2);

    const created = await mod.createBucket({ name: "projet-assets", residency: "eu" });
    check("a bucket is created where it was asked (rule 1)", created.created === true && cf.bucket("projet-assets", "eu") && !cf.bucket("projet-assets", "global"));
    check("creating it again is not an error, and says so", (await mod.createBucket({ name: "projet-assets", residency: "eu" })).created === false);
    const twin = await rejects(mod.createBucket({ name: "projet-assets", residency: "global" }));
    check("the same name in another residency is refused unless asked as a twin (rule 1)", twin?.code === EXIT.ERROR && /twin/.test(twin.message) && !cf.bucket("projet-assets", "global"));
    check("asked as a twin, it is created", (await mod.createBucket({ name: "projet-assets", residency: "global" }, { twin: true })).created === true);
    check("an invalid bucket name is refused", (await rejects(mod.createBucket({ name: "Projet_Assets", residency: "eu" })))?.code === EXIT.ERROR);
    check("an unknown residency is refused, never guessed (rule 1)", (await rejects(mod.createBucket({ name: "autre-assets", residency: "mars" })))?.code === EXIT.ERROR);

    const eu = await mod.connectionSettings({ name: "projet-assets", residency: "eu" });
    const glob = await mod.connectionSettings({ name: "projet-assets", residency: "global" });
    check("the connection settings carry the residency", eu.endpoint === `https://${cf.accountId}.eu.r2.cloudflarestorage.com` && glob.endpoint === `https://${cf.accountId}.r2.cloudflarestorage.com`);
    check("path-style addressing, and no public address for a private bucket", eu.forcePathStyle === true && eu.publicUrl === null && eu.publicUrlKind === null && eu.bucket === "projet-assets");

    const opened = await mod.setPublicAccess({ name: "projet-assets", residency: "eu" }, true);
    check("opening to the public gives the development address, and points at the production procedure", /^https:\/\/pub-[0-9a-f]+\.r2\.dev$/.test(opened.publicUrl) && opened.publicUrlKind === "development" && /#custom-domain$/.test(opened.productionProcedure));
    cf.bucket("projet-assets", "eu").custom = [{ domain: "fichiers.exemple.fr", enabled: true }];
    const prod = await mod.connectionSettings({ name: "projet-assets", residency: "eu" });
    check("a custom domain, when there is one, is the public address, and says it is one", prod.publicUrl === "https://fichiers.exemple.fr" && prod.publicUrlKind === "custom");

    check("CORS refuses a wildcard origin", (await rejects(mod.setCors({ name: "projet-assets", residency: "eu" }, { origins: ["*"] })))?.code === EXIT.ERROR);
    check("CORS refuses an origin with a path", (await rejects(mod.setCors({ name: "projet-assets", residency: "eu" }, { origins: ["https://exemple.fr/app"] })))?.code === EXIT.ERROR);
    await mod.setCors({ name: "projet-assets", residency: "eu" }, { origins: ["https://exemple.fr", "http://localhost:3000"], methods: ["GET", "PUT"] });
    const rule = cf.bucket("projet-assets", "eu").cors?.rules?.[0];
    check("CORS is set on the right bucket, with the site's origins", rule && rule.allowed.origins.join() === "https://exemple.fr,http://localhost:3000" && rule.allowed.methods.join() === "GET,PUT" && !cf.bucket("projet-assets", "global").cors);

    const keys = await rejects(Promise.resolve().then(() => mod.provideCredentials({ name: "projet-assets", residency: "eu" }, { dir: st.projectDir })));
    check("keys a person must create answer 'not supported', with the procedure (code 6)", keys?.code === EXIT.UNSUPPORTED && /SETUP\.md#s3-keys$/.test(keys.procedure));

    const writer = mod.objectAccess({ name: "projet-assets", residency: "eu" });
    await writer.put("dépôt/été.txt", Buffer.from("déposé par l'accès de gestion"), "text/plain");
    check("an object is written through the management credential, in the right residency, byte for byte", cf.bucket("projet-assets", "eu").objects.get("dépôt/été.txt")?.toString("utf8") === "déposé par l'accès de gestion" && !cf.bucket("projet-assets", "global").objects.has("dépôt/été.txt") && (await writer.get("dépôt/été.txt")).toString("utf8") === "déposé par l'accès de gestion");
    check("a key with a '..' segment is never written either", (await rejects(writer.put("x/../y", Buffer.from("p"))))?.reason === "unaddressable-key" && !cf.bucket("projet-assets", "eu").objects.has("y"));

    cf.seed("a-detruire", "eu", { objects: { "a.txt": "a", "dossier/b.txt": "b", "c.txt": "c" } });
    const target = { name: "a-detruire", residency: "eu" };
    const noConfirm = await rejects(mod.destroyBucket(target, { confirm: "a-detruir", backedUp: true }));
    check("destruction without the exact name is refused, nothing touched (rule 3)", noConfirm?.reason === "confirmation-required" && cf.bucket("a-detruire", "eu").objects.size === 3);
    const noBackup = await rejects(mod.destroyBucket(target, { confirm: "a-detruire" }));
    check("destruction without a backup or its explicit refusal is refused (rule 3)", noBackup?.reason === "backup-required" && cf.bucket("a-detruire", "eu").objects.size === 3);
    cf.failDelete.add("c.txt");
    const partial = await rejects(mod.destroyBucket(target, { confirm: "a-detruire", backedUp: true }));
    check("an object delete answered 200 with success:false is a failure, and the bucket is kept", partial?.reason === "objects-remaining" && cf.bucket("a-detruire", "eu")?.objects.size === 1);
    const done = await mod.destroyBucket(target, { confirm: "a-detruire", backedUp: "refused" });
    check("then emptied and destroyed, the refusal of a backup being explicit", done.objectsDeleted === 1 && !cf.bucket("a-detruire", "eu"));
    cf.seed("piege", "eu", { objects: { "x/../y": "p", y: "vrai" } });
    const trap = await rejects(mod.destroyBucket({ name: "piege", residency: "eu" }, { confirm: "piege", backedUp: true }));
    const deletesOfY = cf.calls.filter((c) => c.method === "DELETE" && c.path.endsWith("/piege/objects/y")).length;
    check("a key with a '..' segment is never sent: deleting it would delete another object", trap?.reason === "objects-remaining" && deletesOfY === 1 && [...cf.bucket("piege", "eu").objects.keys()].join() === "x/../y");

    const now = new Date("2026-09-19T12:00:00Z");
    const at = (h) => new Date(now.getTime() - h * 3600 * 1000).toISOString();
    cf.storageSamples.push(
      { max: { payloadSize: 1 * 2 ** 30, metadataSize: 0, objectCount: 10 }, dimensions: { bucketName: "alpha-assets", datetime: at(2) } },
      { max: { payloadSize: 2 * 2 ** 30, metadataSize: 0, objectCount: 20 }, dimensions: { bucketName: "alpha-assets", datetime: at(0.5) } },
      { max: { payloadSize: 1 * 2 ** 30, metadataSize: 0, objectCount: 5 }, dimensions: { bucketName: "beta-assets", datetime: at(0.5) } },
      { max: { payloadSize: 10 * 2 ** 30, metadataSize: 0, objectCount: 50 }, dimensions: { bucketName: "supprime-assets", datetime: at(5) } },
    );
    cf.operations.push(
      { sum: { requests: 10 }, dimensions: { actionType: "PutObject" } },
      { sum: { requests: 20 }, dimensions: { actionType: "GetObject" } },
      { sum: { requests: 5 }, dimensions: { actionType: "DeleteObject" } },
    );
    const q = await mod.quotas({ now });
    const metric = (name) => q.metrics.find((m) => m.name.startsWith(name));
    check("storage is the latest sample of each live bucket, summed", Math.abs(metric("storage")?.used - 3) < 1e-9 && metric("storage")?.limit === 10);
    check("writes and reads are counted apart, deletions are free", metric("writes")?.used === 10 && metric("reads")?.used === 20);
  }
  {
    const cf = fakeCloudflare({ token: TOKEN, r2Enabled: false });
    const st = await storage.openStorage({ projectDir: project(), credential, fetchImpl: cf.fetch });
    const e = await rejects(st.module.listBuckets());
    check("storage never enabled on the account: code 7 with the procedure, never an empty list (rule 5)", e?.code === EXIT.NOT_CONFIGURED && /#enable-r2$/.test(e.procedure));
    const s = await st.module.status();
    check("and the status says it", s.signedIn === true && s.storageEnabled === false);
  }
  {
    const cf = fakeCloudflare({ token: TOKEN });
    cf.seed("projet-assets", "eu");
    const st = await storage.openStorage({ projectDir: project(), credential: () => "un-autre-jeton", fetchImpl: cf.fetch });
    const e = await rejects(st.module.listBuckets());
    check("a refused token is an error, never an empty list (rule 5)", e?.code === EXIT.ERROR && !Array.isArray(e));
    check("and the status says the account is not reached", (await st.module.status()).signedIn === false);
  }
  {
    // A token that sees several accounts: the account is chosen, never the first of the list (C7).
    const cf = fakeCloudflare({ token: TOKEN, extraAccounts: [{ id: "fedcba9876543210fedcba9876543210", name: "Autre compte" }] });
    const st = await storage.openStorage({ projectDir: project(), credential: () => TOKEN, fetchImpl: cf.fetch });
    const e = await rejects(st.module.listBuckets());
    check("a token that sees several accounts: code 7, the accounts said, never the first one taken (C7)", e?.code === EXIT.NOT_CONFIGURED && /#account$/.test(e.procedure ?? "") && !cf.calls.some((c) => /\/r2\/buckets/.test(c.path)), e?.message);
    const named = await storage.openStorage({ projectDir: project({ ".env": `CLOUDFLARE_ACCOUNT_ID=${cf.accountId}\n` }), credential: () => TOKEN, fetchImpl: cf.fetch });
    check("... and the account the project names is the one used", Array.isArray(await named.module.listBuckets()));
  }
  // `eager`: a script that runs several services in parallel reads the credential AT THE
  // OPENING. Reading the vault stops the whole process: a read that lands in the middle of
  // the other services' requests lets their timers expire (seen on 20/09/2026 on the quotas).
  {
    const cf = fakeCloudflare({ token: TOKEN });
    let reads = 0;
    const counting = () => {
      reads += 1;
      return TOKEN;
    };
    await storage.openStorage({ projectDir: project(), credential: counting, fetchImpl: cf.fetch });
    check("without `eager`, opening the storage does not read the credential (a verb will, when it needs it)", reads === 0);
    await storage.openStorage({ projectDir: project(), credential: counting, fetchImpl: cf.fetch, eager: true });
    check("with `eager`, the credential is read at the opening", reads === 1);
    const shut = await rejects(storage.openStorage({
      projectDir: project(),
      fetchImpl: cf.fetch,
      eager: true,
      credential: () => {
        throw new ProviderError(EXIT.LOCKED, "The vault is closed.");
      },
    }));
    check("with `eager`, a closed vault is said at the opening, with its code (2)", shut?.code === EXIT.LOCKED);
  }

  // ── 2 bis. The place of a project's weekly exports, at R2 (lot 7, step 6c) ──
  // The key is the person's (meta.exportKeyByHand): the module makes the bucket it is limited
  // to, and hands its values over. The caller checks them before filing (export-key.mjs).
  {
    const cf = fakeCloudflare({ token: TOKEN });
    cf.seed("vitrine-assets", "eu");
    const st = await storage.openStorage({ projectDir: project(), credential, fetchImpl: cf.fetch });
    const mod = st.module;
    check("R2, the exports: the key is the person's, made in the dashboard, and the module says where", /#export-key$/.test(mod.meta.exportKeyByHand?.procedure ?? "") && /^https:\/\/dash\.cloudflare\.com\//.test(mod.meta.exportKeyByHand?.page ?? ""));
    const looked = await mod.exportPlace("vitrine", { inspect: true }).catch((e) => ({ thrown: e }));
    check("R2, the exports: `inspect` makes nothing, and says the bucket is not there yet", !looked.thrown && looked.exists === false && looked.values === null && !cf.bucket("vitrine-exports", "eu"), looked.thrown?.message);
    const without = await rejects(mod.exportPlace("vitrine"));
    check("R2, the exports: without the person's key, its bucket is made in the EU (rule 1), and code 7 says to make the key limited to it", without?.code === EXIT.NOT_CONFIGURED && without.reason === "made-by-hand" && /#export-key$/.test(without.procedure) && without.bucket === "vitrine-exports" && Boolean(cf.bucket("vitrine-exports", "eu")) && !cf.bucket("vitrine-exports", "global"), without?.message);
    const key = { accessKeyId: "CLE-EXPORT", secretAccessKey: "secret-export" };
    const place = await mod.exportPlace("vitrine", { key });
    check("R2, the exports: with it, what the repository will hold: the account's EU endpoint, the bucket, the key", place.created === false && place.existing === true && place.values.endpoint === `https://${cf.accountId}.eu.r2.cloudflarestorage.com` && place.values.region === "auto" && place.values.bucket === "vitrine-exports" && place.values.accessKeyId === key.accessKeyId && place.values.secretAccessKey === key.secretAccessKey, JSON.stringify({ ...place, values: { ...place.values, secretAccessKey: "(caché)" } }));
    check("R2, the exports: the site's bucket is never the exports' one, and nothing else was touched", Boolean(cf.bucket("vitrine-assets", "eu")) && !cf.calls.some((c) => c.method !== "GET" && c.path.includes("vitrine-assets")));
    const rotate = await rejects(mod.exportPlace("vitrine", { key, rotate: true }));
    check("R2, the exports: a new key is the person's to make: `rotate` says how, and changes nothing", rotate?.code === EXIT.NOT_CONFIGURED && rotate.reason === "made-by-hand" && /new one/.test(rotate.message));
    const global = await mod.exportPlace("autre", { residency: "global", key });
    check("R2, the exports: the residency asked is the one kept (rule 1)", global.created === true && Boolean(cf.bucket("autre-exports", "global")) && !cf.bucket("autre-exports", "eu") && global.values.endpoint === `https://${cf.accountId}.r2.cloudflarestorage.com`);
    const bad = await rejects(mod.exportPlace("Pas Un Projet", { key }));
    check("R2, the exports: a project's name that is not one is refused before anything is made", bad?.code === EXIT.ERROR && !cf.calls.some((c) => c.method === "POST" && /pas/i.test(JSON.stringify(c))));
    check("R2, the exports: the key is taken away where it was made, the procedure says how (removeExportPlace)", typeof mod.removeExportPlace !== "function" && /#export-key$/.test(mod.meta.unsupported?.removeExportPlace ?? ""));
  }

  // ── 3. The facade ─────────────────────────────────────────────────────────
  {
    const cf = fakeCloudflare({ token: TOKEN });
    const inject = { credential, fetchImpl: cf.fetch };
    const dir = project();
    const run = (...argv) => storage.runCli(argv, inject);

    const made = await run("create", "bistro-assets", "--residency", "eu", "--project-dir", dir);
    const m = JSON.parse(readFileSync(join(dir, ".hypervibe", "resources.json"), "utf8"));
    const entry = m.resources.find((r) => r.name === "bistro-assets");
    check("create records the bucket and its residency in the project's manifest", made.code === 0 && made.out.created === true && made.out.manifest === "recorded" && entry?.jurisdiction === "eu");
    const noRes = await run("create", "bistro-assets", "--project-dir", dir);
    check("no residency on the command line: refused, never a default (rule 1)", noRes.code === EXIT.ERROR && /--residency/.test(noRes.out.error));

    const neutral = await run("env", "bistro-assets", "--residency", "eu", "--project-dir", dir);
    check("a new project gets the neutral variable names", neutral.code === 0 && neutral.out.naming === "neutral" && neutral.out.vars.S3_BUCKET === "bistro-assets" && neutral.out.vars.S3_ENDPOINT.includes(".eu.") && neutral.out.vars.S3_FORCE_PATH_STYLE === "true" && neutral.out.vars.S3_REGION === "auto");
    check("the variables to push never carry a key (rule 2)", !Object.keys(neutral.out.vars).some((k) => /KEY|SECRET/.test(k)));
    const legacyDir = project({ ".env": "R2_ENDPOINT=https://x.eu.r2.example\nR2_BUCKET_NAME=bistro-assets\n" });
    const legacy = await run("env", "bistro-assets", "--residency", "eu", "--project-dir", legacyDir);
    check("a project created before the contract keeps its own names", legacy.out.naming === "legacy" && legacy.out.vars.R2_BUCKET_NAME === "bistro-assets" && legacy.out.vars.R2_ENDPOINT && !("S3_BUCKET" in legacy.out.vars));
    const names = await run("env-names", "--project-dir", legacyDir);
    check("and its key names come from the same place", names.out.keys.accessKeyId === LEGACY_ENV.accessKeyId && (await run("env-names", "--project-dir", dir)).out.keys.accessKeyId === ENV.accessKeyId);

    cf.seed("bistro-chic-assets", "eu", { objects: { "x.txt": "x" } });
    cf.seed("photos-du-client", "eu", { objects: { "p1.jpg": "12345", "p2.jpg": "123" } });
    cf.seed("commun-medias", "eu");
    cf.seed("bistro-exports", "eu", { objects: { "exports/2026-10-19/db.json": "123", "exports/2026-10-12/db.json": "12" } });
    const invDir = project(manifest([
      { kind: "r2-bucket", name: "photos-du-client", jurisdiction: "eu" },
      { kind: "r2-bucket", name: "commun-medias", jurisdiction: "eu", shared: true },
      { kind: "r2-bucket", name: "fantome-assets", jurisdiction: "eu" },
    ]));
    const inv = (await run("inventory", "--project", "bistro", "--project-dir", invDir)).out;
    const namesOf = (list) => (list || []).map((b) => b.name).sort().join(",");
    check("the project's buckets: the manifest's, and the name /add-storage gives", namesOf(inv.buckets) === "bistro-assets,photos-du-client");
    check("a bucket whose name only resembles the project's is set apart, never counted as its own", namesOf(inv.similar) === "bistro-chic-assets");
    check("a bucket declared shared is excluded (rule 3)", namesOf(inv.excluded) === "commun-medias");
    check("a declared bucket missing from the account is said, not dropped", namesOf(inv.missing) === "fantome-assets");
    check("each bucket of the project is counted", inv.buckets.find((b) => b.name === "photos-du-client")?.objectCount === 2 && inv.buckets.find((b) => b.name === "photos-du-client")?.bytes === 8);
    const ex = inv.exports?.[0];
    check("revue finale 2.4 : the bucket of the weekly exports is the project's, said apart (never among the files, never another project's), counted, with where its key is filed and where a person takes it away", namesOf(inv.exports) === "bistro-exports" && ex.purpose === "exports" && ex.objectCount === 2 && ex.bytes === 5 && ex.key?.vaultItem === "STORAGE_EXPORT_BISTRO" && /^https:\/\//.test(ex.key?.byHand ?? "") && /#export-key$/.test(ex.key?.procedure ?? ""), JSON.stringify(inv.exports));

    const shared = await run("destroy", "commun-medias", "--residency", "eu", "--confirm", "commun-medias", "--backed-up", "yes", "--project-dir", invDir);
    check("destroying a bucket the manifest declares shared is refused (rule 3)", shared.code === EXIT.ERROR && shared.out.reason === "shared" && cf.bucket("commun-medias", "eu"));
    const gone = await run("destroy", "photos-du-client", "--residency", "eu", "--confirm", "photos-du-client", "--backed-up", "yes", "--project-dir", invDir);
    const after = JSON.parse(readFileSync(join(invDir, ".hypervibe", "resources.json"), "utf8"));
    check("a destroyed bucket leaves the account and the manifest", gone.code === 0 && gone.out.objectsDeleted === 2 && !cf.bucket("photos-du-client", "eu") && gone.out.manifest === "removed" && !after.resources.some((r) => r.name === "photos-du-client"));

    // A manifest given from elsewhere (an administrator reads the repository's): the folder
    // the command runs in may be ANOTHER project, whose environment and manifest must not count.
    const other = project({ ".env": "S3_ENDPOINT=https://s3.example.eu\nS3_BUCKET=voisin-assets\nS3_ACCESS_KEY_ID=a\nS3_SECRET_ACCESS_KEY=b\n", ...manifest([{ kind: "r2-bucket", name: "voisin-assets", jurisdiction: "eu" }]) });
    cf.seed("voisin-assets", "eu", { objects: { "v.txt": "v" } });
    const repoManifest = join(WORK, "manifeste-du-depot.json");
    writeFileSync(repoManifest, JSON.stringify({ resources: [{ kind: "r2-bucket", name: "bistro-chic-assets", jurisdiction: "eu" }] }));
    const fromRepo = (await run("inventory", "--project", "bistro-chic", "--manifest", repoManifest, "--project-dir", other)).out;
    check("with a manifest given as a file, the folder's own environment and manifest never count", namesOf(fromRepo.buckets) === "bistro-chic-assets" && !JSON.stringify(fromRepo).includes("voisin-assets"));
    const none = (await run("inventory", "--project", "voisin", "--manifest", "none", "--project-dir", other)).out;
    check("--manifest none: no manifest, and the folder's is not read either", none.manifest === "absent" && namesOf(none.buckets) === "voisin-assets" && none.buckets[0].why === "the name /add-storage gives");
    const before = readFileSync(join(other, ".hypervibe", "resources.json"), "utf8");
    const remote = await run("destroy", "bistro-chic-assets", "--residency", "eu", "--confirm", "bistro-chic-assets", "--backed-up", "refused", "--manifest", repoManifest, "--project-dir", other);
    check("destroying with a manifest from elsewhere never writes into the folder's manifest", remote.code === 0 && remote.out.manifest === "left to the repository's manifest" && !cf.bucket("bistro-chic-assets", "eu") && readFileSync(join(other, ".hypervibe", "resources.json"), "utf8") === before);

    // The privacy registry: the provider's entry, worded for the residency, written by the
    // registry's own script (which refuses an incomplete entry).
    const site = project({ "package.json": { name: "site", dependencies: { next: "15" } } });
    const registre = () => JSON.parse(readFileSync(join(site, "src", "lib", "subprocessors.json"), "utf8"));
    const euEntry = await run("subprocessor", "--residency", "eu", "--apply", "--project-dir", site);
    const written = registre().find((e) => e.key === euEntry.out.key);
    check("the registry entry of the EU residency says the files stay in the EU, in both languages", euEntry.code === 0 && euEntry.out.applied === true && /Union européenne/.test(written?.purpose ?? "") && /European Union/.test(written?.i18n?.en?.purpose ?? "") && written?.isEUResident === false);
    const globalEntry = await run("subprocessor", "--residency", "global", "--apply", "--project-dir", site);
    const replaced = registre().filter((e) => e.key === globalEntry.out.key);
    check("another residency replaces it, never duplicates it, and claims nothing about the EU", globalEntry.code === 0 && replaced.length === 1 && !/Union européenne/.test(replaced[0].purpose));
    const incomplete = join(WORK, "entree-incomplete.json");
    writeFileSync(incomplete, JSON.stringify({ key: "x", name: "X" }));
    const refusedEntry = spawnSync(process.execPath, [join(SCRIPTS, "update-privacy-policy.mjs"), "--entry", incomplete], { cwd: site, encoding: "utf8" });
    check("the registry script refuses an incomplete entry, and writes nothing", refusedEntry.status === 2 && /Incomplete entry/.test(refusedEntry.stderr) && !registre().some((e) => e.key === "x"));

    const unsupported = await run("credentials", "bistro-assets", "--residency", "eu", "--project-dir", dir);
    check("the command line answers 6 with the procedure for keys a person creates", unsupported.code === EXIT.UNSUPPORTED && /#s3-keys$/.test(unsupported.out.procedure));
    check("an error never prints a stack trace or the credential", !("stack" in unsupported.out) && !JSON.stringify(unsupported.out).includes(TOKEN));
  }

  // ── 3 bis. Which buckets are a project's (the cases of the former admin purge) ──
  {
    const account = [
      { name: "bistro-assets", residency: "eu" },
      { name: "bistro-chic-assets", residency: "eu" },
      { name: "bistro-backups", residency: "global" },
      { name: "photos-du-client", residency: "eu" },
      { name: "mainbistro-assets", residency: "eu" },
      { name: "bistro-exports", residency: "eu" },
    ];
    const names = (list) => list.map((b) => `${b.name}@${b.residency}`).sort().join(",");
    const c = storage.classifyBuckets("bistro", account);
    check("revue finale 2.4 : the name export-setup gives is the project's, apart (exports), never only similar", names(c.exports) === "bistro-exports@eu" && c.exports[0].purpose === "exports" && !c.similar.some((b) => b.name === "bistro-exports"));
    check("a name that does not contain the project's as a word is not even similar", !c.similar.some((b) => b.name === "mainbistro-assets") && !c.owned.some((b) => b.name === "mainbistro-assets"));
    check("a derived name is only similar, never owned", c.similar.some((b) => b.name === "bistro-backups") && names(c.owned) === "bistro-assets@eu");
    const other = storage.classifyBuckets("bistro", account, { declared: [{ name: "photos-du-client", residency: "global" }] });
    check("the same name in the other residency is another bucket", !other.owned.some((b) => b.name === "photos-du-client"));
    const anyWhere = storage.classifyBuckets("bistro", account, { declared: [{ name: "bistro-backups" }] });
    check("a declaration without a residency covers the bucket where it is", anyWhere.owned.some((b) => b.name === "bistro-backups"));
    check("names are compared without regard to case", storage.classifyBuckets("Bistro", [{ name: "bistro-assets", residency: "eu" }]).owned.length === 1);
    check("a bucket declared shared is excluded even under the conventional name", storage.classifyBuckets("bistro", account, { shared: ["bistro-assets"] }).excluded.some((b) => b.name === "bistro-assets"));
  }

  // ── 4. Snapshot and check, through both planes ────────────────────────────
  const s3keys = { accessKeyId: "AKIDRECETTE", secretAccessKey: "secret/recette+cle" };
  const s3 = await startFakeS3({ ...s3keys, pageSize: 2 });
  try {
    s3.buckets.set("bistro-media", new Map([["a.txt", Buffer.from("A")], ["sous/b.txt", Buffer.from("BB")], ["c.txt", Buffer.from("CCC")]]));
    const legacyEnv = `R2_ENDPOINT=${s3.endpoint}\nR2_BUCKET_NAME=bistro-media\nR2_ACCESS_KEY_ID=${s3keys.accessKeyId}\nR2_SECRET_ACCESS_KEY="${s3keys.secretAccessKey}"\n`;

    {
      const cf = fakeCloudflare({ token: TOKEN });
      cf.seed("photos-du-client", "eu", { objects: { "../evasion.txt": "dehors ?", "dossier/deux:points.txt": "ok", "vide/": "", "CON.txt": "reserve", "normal.txt": "n" } });
      const dir = project({ ".env.local": legacyEnv, ...manifest([{ kind: "r2-bucket", name: "photos-du-client", jurisdiction: "eu" }]) });
      const out = join(WORK, "snap-1", "storage");
      const r = await storage.snapshot(await storage.openStorage({ projectDir: dir, credential, fetchImpl: cf.fetch }), { project: "bistro", outDir: out, retryDelayMs: 1 });
      const buckets = JSON.parse(readFileSync(join(out, "_BUCKETS.json"), "utf8")).buckets;
      check("the project's own keys read its bucket through S3, the manifest's buckets through the management plane", buckets.find((b) => b.name === "bistro-media")?.via === "s3" && buckets.find((b) => b.name === "photos-du-client")?.via === "management");
      check("the residency of each bucket is written into the backup (rule 1)", buckets.find((b) => b.name === "photos-du-client")?.residency === "eu");
      check("every other object is there, byte for byte", readFileSync(join(out, "bistro-media", "sous", "b.txt"), "utf8") === "BB" && readFileSync(join(out, "photos-du-client", "normal.txt"), "utf8") === "n" && r.totalObjects === 7);
      check("a key with a '..' segment is never sent (it would reach another object): a hole, listed (rule 4)", r.status === "partial" && r.missingObjects === 1 && readFileSync(join(out, "_MANQUANTS.txt"), "utf8").includes("../evasion.txt") && !existsSync(join(out, "evasion.txt")) && !existsSync(join(WORK, "snap-1", "evasion.txt")));
      check("characters and names a file cannot carry are escaped, and listed for a restore", existsSync(join(out, "photos-du-client", "dossier", "deux%3Apoints.txt")) && existsSync(join(out, "photos-du-client", "%43ON.txt")) && JSON.parse(readFileSync(join(out, "_RENAMED.json"), "utf8")).length === 2);
      const inside = (key) => { const p = storage.localPathFor(join(out, "b"), key).path; return p.startsWith(join(out, "b")); };
      check("on disk, no key can leave its bucket's folder", inside("../../x") && inside("a/../../x") && inside("C:/Windows/x") && inside("/etc/passwd") && inside("a\\..\\..\\x"));
    }
    {
      const locked = () => { throw new ProviderError(EXIT.LOCKED, "The vault is closed."); };
      const cf = fakeCloudflare({ token: TOKEN });
      const r = await storage.snapshot(await storage.openStorage({ projectDir: project(), credential: locked, fetchImpl: cf.fetch }), { project: "bistro", outDir: join(WORK, "snap-2"), retryDelayMs: 1 });
      check("a closed vault and no keys: 'unverified' with the code, never 'no storage' (rule 5)", r.status === "unverified" && r.code === EXIT.LOCKED);
      const dir = project({ ".env.local": legacyEnv, ...manifest([{ kind: "r2-bucket", name: "photos-du-client", jurisdiction: "eu" }]) });
      const half = await storage.snapshot(await storage.openStorage({ projectDir: dir, credential: locked, fetchImpl: cf.fetch }), { project: "bistro", outDir: join(WORK, "snap-3"), retryDelayMs: 1 });
      check("a closed vault with the project's keys: its bucket is saved, the declared one is a hole, said (rule 4)", half.status === "partial" && half.totalObjects === 3 && half.errors.some((e) => e.bucket === "photos-du-client"));
    }
    {
      const cf = fakeCloudflare({ token: TOKEN });
      const r = await storage.snapshot(await storage.openStorage({ projectDir: project(), credential, fetchImpl: cf.fetch }), { project: "vitrine", outDir: join(WORK, "snap-4"), retryDelayMs: 1 });
      check("no storage anywhere, and that was checked: skipped", r.status === "skipped");
      cf.seed("vitrine-archives", "eu", { objects: { "a.txt": "a" } });
      const left = await storage.snapshot(await storage.openStorage({ projectDir: project(), credential, fetchImpl: cf.fetch }), { project: "vitrine", outDir: join(WORK, "snap-4b"), retryDelayMs: 1 });
      check("a bucket whose name only resembles the project's is not backed up, and the report says so", left.status === "skipped" && left.similar?.[0]?.name === "vitrine-archives" && !existsSync(join(WORK, "snap-4b", "vitrine-archives")));
    }
    {
      const cf = fakeCloudflare({ token: TOKEN });
      cf.seed("bistro-assets", "eu", { objects: { "ok.txt": "ok", "perdu.txt": "x" } });
      const realFetch = cf.fetch;
      const flaky = (url, init) => (String(url).endsWith("/objects/perdu.txt") ? Promise.resolve(new Response("boom", { status: 500 })) : realFetch(url, init));
      const out = join(WORK, "snap-5");
      const r = await storage.snapshot(await storage.openStorage({ projectDir: project(), credential, fetchImpl: flaky }), { project: "bistro", outDir: out, retryDelayMs: 1 });
      check("an object that fails three times is a hole in the backup, listed inside it (rule 4)", r.status === "partial" && r.missingObjects === 1 && readFileSync(join(out, "_MANQUANTS.txt"), "utf8").includes("perdu.txt"));
    }
    {
      const run = (dir, ...argv) => storage.runCli([...argv, "--project-dir", dir], { credential, fetchImpl: fakeCloudflare({ token: TOKEN }).fetch });
      const good = await run(project({ ".env": legacyEnv }), "check");
      check("check: the project's keys reach its bucket", good.code === 0 && good.out.ok === true && good.out.sampleKeys.length === 3);
      const wrong = await run(project({ ".env": legacyEnv.replace("secret/recette+cle", "pas-la-bonne") }), "check");
      check("check: refused keys are an error that says why", wrong.code === EXIT.ERROR && /refused/.test(wrong.out.error));
      const none = await run(project({ ".env": `R2_ENDPOINT=${s3.endpoint}\nR2_BUCKET_NAME=bistro-media\n` }), "check");
      check("check: missing keys are 'not set up', and named", none.code === EXIT.NOT_CONFIGURED && none.out.reason === "keys-missing" && /R2_ACCESS_KEY_ID/.test(none.out.error));
    }
  } finally {
    await s3.close();
  }

  // ── 4 bis. The second provider: S3-compatible storage managed through the S3 API ──
  {
    const adminKeys = { accessKeyId: "AKIDADMIN", secretAccessKey: "admin/secret+cle" };
    const euServer = await startFakeS3({ ...adminKeys, region: "fr-par", pageSize: 2, taken: ["nom-pris"], locationRefused: ["muet-assets"] });
    const usServer = await startFakeS3({ ...adminKeys, region: "us-east-1" });
    const noPolicy = await startFakeS3({ ...adminKeys, region: "fr-par", policies: false });
    try {
      const s3mod = await load("storage/providers/s3/index.mjs");
      const options = {
        displayName: "Stockage de recette",
        pathStyle: true,
        residencies: [
          { id: "paris", label: "Paris, France", eu: true, region: "fr-par", endpoint: euServer.endpoint },
          { id: "virginie", label: "Virginia, United States", eu: false, region: "us-east-1", endpoint: usServer.endpoint },
        ],
      };
      const inject = { module: s3mod, options, source: "machine", credential: () => adminKeys };
      const dir = project();
      const run = (...argv) => storage.runCli([...argv, "--project-dir", dir], inject);

      const res = (await run("residencies")).out.residencies ?? [];
      check("s3: its residencies are the regions it was given, the EU one by default (rule 1)", res.length === 2 && res.find((r) => r.default)?.id === "paris" && res.find((r) => r.id === "virginie")?.eu === false);
      const made = await run("create", "boutique-assets", "--residency", "paris");
      const entry = JSON.parse(readFileSync(join(dir, ".hypervibe", "resources.json"), "utf8")).resources.find((r) => r.name === "boutique-assets");
      check("s3: a bucket is created at its region's endpoint, with its region said", made.code === 0 && made.out.created === true && euServer.buckets.has("boutique-assets") && !usServer.buckets.has("boutique-assets") && euServer.locations.get("boutique-assets") === "fr-par");
      check("s3: it is recorded in the manifest as a neutral storage bucket, provider and residency", entry?.kind === "storage-bucket" && entry?.provider === "s3" && entry?.residency === "paris");
      check("s3: creating it again is not an error", (await run("create", "boutique-assets", "--residency", "paris")).out.created === false);
      const ok = await run("status");
      check("s3: status reaches the provider with the account keys", ok.code === 0 && ok.out.signedIn === true && ok.out.storageEnabled === true);
      const refusedKeys = await storage.runCli(["status", "--project-dir", dir], { ...inject, credential: () => ({ accessKeyId: "AKIDADMIN", secretAccessKey: "une-autre-cle" }) });
      check("s3: refused keys are 'not signed in', with the procedure that files working ones", refusedKeys.code === 0 && refusedKeys.out.signedIn === false && /#s3-keys$/.test(refusedKeys.out.procedure ?? ""));
      const noKeys = await storage.runCli(["status", "--project-dir", dir], { ...inject, credential: () => null });
      check("s3: missing keys are 'not set up yet' (code 7), with the same procedure", noKeys.code === 7 && /#s3-keys$/.test(noKeys.out.procedure ?? ""));
      const notFiled = await storage.runCli(["status", "--project-dir", dir], { ...inject, credential: () => { throw new ProviderError(EXIT.NOT_CONFIGURED, "the keys are not in the vault"); } });
      check("s3: keys not filed where the harness keeps them point at the procedure that files them", notFiled.code === 7 && /#s3-keys$/.test(notFiled.out.procedure ?? ""));
      const unconfigured = await storage.runCli(["status", "--project-dir", dir], { ...inject, options: {} });
      check("s3: without a provider chosen, status says so, with the procedure to choose one", unconfigured.out.signedIn === false && /#choose$/.test(unconfigured.out.procedure ?? ""));

      euServer.buckets.set("muet-assets", new Map());
      const mute = (await run("list", "--residency", "paris")).out.buckets ?? [];
      check("s3: a bucket whose location cannot be read stays listed (rule 5)", mute.some((b) => b.name === "muet-assets"));
      euServer.buckets.delete("muet-assets");
      euServer.buckets.set("vide-assets", new Map()); // created without a location: S3 answers it empty
      check("s3: an empty location answer keeps the bucket where it is listed (rule 5)", ((await run("list", "--residency", "paris")).out.buckets ?? []).some((b) => b.name === "vide-assets"));
      euServer.buckets.delete("vide-assets");
      // Allow-list policies (Scaleway): once a bucket has a policy, only the principals it names
      // keep access. Every bucket the harness creates there gets one at once, naming the managing
      // application; a site's own key is then named in the policy of its bucket only.
      const SITE = "5f0c1d2e-7a3b-4c5d-8e9f-0a1b2c3d4e5f";
      const siteKeys = { accessKeyId: "AKIDSITE", secretAccessKey: "site/secret+cle" };
      const allow = await startFakeS3({ ...adminKeys, region: "fr-par", allowList: { principal: "app-hv" }, keys: [{ ...siteKeys, principal: SITE, objectsOnly: true }, { accessKeyId: "AKIDEXPIRED", secretAccessKey: "expired/secret+cle", principal: SITE, objectsOnly: true, expired: true }] });
      try {
        const { s3Client } = await load("storage/s3.mjs");
        const allowOptions = { displayName: "Allow-list", pathStyle: true, policyDialect: "scaleway", residencies: [{ id: "fr-par", label: "Paris, France", eu: true, region: "fr-par", endpoint: allow.endpoint }] };
        const named = { module: s3mod, options: allowOptions, source: "machine", credential: () => ({ ...adminKeys, principal: "app-hv" }) };
        const unnamed = { ...named, credential: () => ({ ...adminKeys }) };
        const allowDir = project();
        const allowRun = (inj, ...argv) => storage.runCli([...argv, "--project-dir", allowDir], inj);
        const policyOf = (bucket) => JSON.parse(allow.policies.get(bucket) ?? "{}").Statement ?? [];

        const blind = await allowRun(unnamed, "create", "galerie-assets", "--residency", "fr-par");
        check("s3, allow-list policies: without the managing application's ID, no bucket is created", blind.code === 7 && /#s3-keys$/.test(blind.out.procedure ?? "") && !allow.buckets.has("galerie-assets"));
        await allowRun(named, "create", "galerie-assets", "--residency", "fr-par");
        const born = policyOf("galerie-assets");
        check("s3, allow-list policies: a new bucket gets its policy at once, naming only the managing application", born.length === 1 && born[0].Sid === "HypervibeManage" && born[0].Principal?.SCW === "application_id:app-hv");

        const opened = await allowRun(named, "public", "galerie-assets", "--residency", "fr-par", "--on");
        const pol = JSON.parse(allow.policies.get("galerie-assets") ?? "{}");
        check("s3, allow-list policies: the policy names the managing application and opens reading only, in the provider's dialect", opened.code === 0 && pol.Version === "2023-04-17"
          && (pol.Statement ?? []).some((st) => st.Principal?.SCW === "application_id:app-hv" && [].concat(st.Action).includes("s3:*"))
          && (pol.Statement ?? []).some((st) => st.Principal === "*" && JSON.stringify(st.Action) === JSON.stringify(["s3:GetObject"]) && JSON.stringify(st.Resource) === JSON.stringify(["galerie-assets/*"])));
        const openSt = await storage.openStorage({ projectDir: allowDir, ...named });
        const galerie = openSt.module.objectAccess({ name: "galerie-assets", residency: "fr-par" });
        await galerie.put("photo.txt", Buffer.from("photo"));
        const seen = (await allowRun(named, "settings", "galerie-assets", "--residency", "fr-par")).out.settings;
        check("s3, allow-list policies: once public, the managing application still writes, lists and reads the settings", (await galerie.list()).length === 1 && seen?.publicUrlKind === "provider");
        const closedAgain = await allowRun(named, "public", "galerie-assets", "--residency", "fr-par", "--off");
        const afterClose = policyOf("galerie-assets");
        check("s3, allow-list policies: closing keeps a policy naming the managing application, never none (every key of the project would get in)", closedAgain.code === 0 && afterClose.length === 1 && afterClose[0].Sid === "HypervibeManage");

        // A site's own key, whose IAM rights cover objects only: its bucket, and no other.
        const envVars = (await allowRun(named, "env", "galerie-assets", "--residency", "fr-par")).out.vars ?? {};
        writeFileSync(join(allowDir, ".env"), `${Object.entries({ ...envVars, S3_ACCESS_KEY_ID: siteKeys.accessKeyId, S3_SECRET_ACCESS_KEY: siteKeys.secretAccessKey }).map(([k, v]) => `${k}=${v}`).join("\n")}\n`);
        const beforeGrant = await allowRun(named, "check");
        check("s3, allow-list policies: before its grant, a site's key does not reach the bucket", beforeGrant.code === 1 && /refused/.test(beforeGrant.out.error ?? ""));
        const granted = await allowRun(named, "grant", "galerie-assets", "--residency", "fr-par", "--principal", SITE);
        const afterGrant = await allowRun(named, "check");
        const grantStatement = policyOf("galerie-assets").find((st) => st.Principal?.SCW === `application_id:${SITE}`);
        check("s3, allow-list policies: granted, the site's key reaches its bucket, named for its objects, their listing and their large uploads only", granted.code === 0 && afterGrant.code === 0
          && JSON.stringify([].concat(grantStatement?.Action ?? []).sort()) === JSON.stringify(["s3:AbortMultipartUpload", "s3:DeleteObject", "s3:GetObject", "s3:ListBucket", "s3:ListBucketMultipartUploads", "s3:ListMultipartUploadParts", "s3:PutObject"]));
        await allowRun(named, "create", "voisin-assets", "--residency", "fr-par");
        const siteClient = s3Client({ endpoint: allow.endpoint, region: "fr-par", forcePathStyle: true, ...siteKeys });
        await siteClient.putObject("galerie-assets", "depuis-le-site.txt", Buffer.from("ok"));
        const neighbour = await rejects(siteClient.listObjects("voisin-assets", { max: 1 }));
        check("s3, allow-list policies: the site's key writes in its bucket and is kept out of the neighbour's", allow.buckets.get("galerie-assets")?.has("depuis-le-site.txt") && neighbour?.s3Code === "AccessDenied");
        // A large file goes in parts. A key that may start such an upload and not abort it leaves
        // the parts of an interrupted one behind, billed and invisible (seen for real, 20/09/2026).
        const { s3Raw, uploadIdOf } = await load("../tests/fixtures/s3-raw.mjs");
        const siteRaw = { endpoint: allow.endpoint, region: "fr-par", forcePathStyle: true, ...siteKeys };
        const started = await s3Raw(siteRaw, "POST", "galerie-assets", "film.bin", { query: { uploads: "" } });
        const uploadId = uploadIdOf(started.text);
        await s3Raw(siteRaw, "PUT", "galerie-assets", "film.bin", { query: { partNumber: "1", uploadId }, body: Buffer.alloc(64, 1) });
        const parts = await s3Raw(siteRaw, "GET", "galerie-assets", "film.bin", { query: { uploadId } });
        const pending = await s3Raw(siteRaw, "GET", "galerie-assets", "", { query: { uploads: "" } });
        const aborted = await s3Raw(siteRaw, "DELETE", "galerie-assets", "film.bin", { query: { uploadId } });
        const foreign = await s3Raw(siteRaw, "POST", "voisin-assets", "film.bin", { query: { uploads: "" } });
        check("s3, allow-list policies: the site's key sends a large file in parts, lists them and aborts the upload, in its bucket only", started.status === 200 && Boolean(uploadId) && parts.status === 200 && /<PartNumber>1</.test(parts.text)
          && pending.status === 200 && aborted.status === 204 && allow.uploads.size === 0 && foreign.code === "AccessDenied");
        await allowRun(named, "public", "galerie-assets", "--residency", "fr-par", "--on");
        await allowRun(named, "public", "galerie-assets", "--residency", "fr-par", "--off");
        check("s3, allow-list policies: opening and closing keep the site's grant", (await allowRun(named, "check")).code === 0);
        const badPrincipal = await allowRun(named, "grant", "galerie-assets", "--residency", "fr-par", "--principal", "pas-un-id");
        check("s3, allow-list policies: a principal that is not an application ID is refused, nothing written", badPrincipal.code === 1 && /application ID/.test(badPrincipal.out.error ?? "") && policyOf("galerie-assets").length === 2);
        // An expired key is recognised and its signature is right: the provider answers
        // AccessDenied, as for a key without rights. The message says expiry first.
        const envFile = join(allowDir, ".env");
        const envBefore = readFileSync(envFile, "utf8");
        writeFileSync(envFile, envBefore.replace(siteKeys.accessKeyId, "AKIDEXPIRED").replace(siteKeys.secretAccessKey, "expired/secret+cle"));
        const expired = await allowRun(named, "check");
        writeFileSync(envFile, envBefore);
        check("s3, allow-list policies: an expired key is refused like any other, and the message names expiry", expired.code === 1 && expired.out.s3Code === "AccessDenied" && /expired/.test(expired.out.error ?? ""));
        const revoked = await allowRun(named, "revoke", "galerie-assets", "--residency", "fr-par", "--principal", SITE);
        check("s3, allow-list policies: revoked, the site's key no longer reaches the bucket", revoked.code === 0 && revoked.out.revoked === true && (await allowRun(named, "check")).code === 1);

        allow.policies.set("galerie-assets", JSON.stringify({ Version: "2023-04-17", Statement: [
          { Sid: "SiteAccess", Effect: "Allow", Principal: { SCW: "application_id:app-site" }, Action: ["s3:PutObject", "s3:GetObject"], Resource: ["galerie-assets/*"] },
          { Sid: "HypervibeManage", Effect: "Allow", Principal: { SCW: "application_id:app-hv" }, Action: ["s3:*"], Resource: ["galerie-assets", "galerie-assets/*"] },
        ] }));
        await allowRun(named, "public", "galerie-assets", "--residency", "fr-par", "--on");
        await allowRun(named, "public", "galerie-assets", "--residency", "fr-par", "--off");
        const kept = policyOf("galerie-assets");
        check("s3, allow-list policies: a grant written by someone else survives opening and closing, with the manager still named", kept.some((st) => st.Sid === "SiteAccess") && kept.some((st) => st.Sid === "HypervibeManage") && !kept.some((st) => st.Sid === "HypervibePublicRead"));
        const keptManager = allow.policies.get("galerie-assets");
        allow.policies.set("galerie-assets", JSON.stringify({ Version: "2023-04-17", Statement: [{ Sid: "SiteOnly", Effect: "Allow", Principal: { SCW: "application_id:app-site" }, Action: ["s3:*"], Resource: ["galerie-assets", "galerie-assets/*"] }] }));
        const shut = await allowRun(named, "public", "galerie-assets", "--residency", "fr-par", "--on");
        check("s3, allow-list policies: a policy that keeps the manager out is said plainly, never taken for 'not supported'", shut.code === 1 && /does not name the application/.test(shut.out.error ?? ""));
        allow.policies.set("galerie-assets", keptManager);
        const removed = await allowRun(named, "destroy", "galerie-assets", "--residency", "fr-par", "--confirm", "galerie-assets", "--backed-up", "refused");
        const removedNeighbour = await allowRun(named, "destroy", "voisin-assets", "--residency", "fr-par", "--confirm", "voisin-assets", "--backed-up", "refused");
        check("s3, allow-list policies: the buckets are still emptied and destroyed, policy and all", removed.code === 0 && removedNeighbour.code === 0 && !allow.buckets.has("galerie-assets") && !allow.buckets.has("voisin-assets"));
      } finally {
        await allow.close();
      }

      // Where a project's key is not scoped by bucket policies, granting is a procedure.
      const awsGrant = await run("grant", "boutique-assets", "--residency", "paris", "--principal", SITE);
      check("s3: where keys are not scoped by bucket policies, granting is a procedure (code 6)", awsGrant.code === 6 && /#s3-keys$/.test(awsGrant.out.procedure ?? ""));
      const r2mod = await load("storage/providers/r2/index.mjs");
      const r2Grant = await storage.runCli(["grant", "site-assets", "--residency", "eu", "--principal", SITE, "--project-dir", project()], { module: r2mod, credential: () => "jeton" });
      check("r2: a project's key is a token limited to its bucket, so granting is its procedure (code 6)", r2Grant.code === 6 && /r2\/SETUP\.md#s3-keys$/.test(r2Grant.out.procedure ?? ""));

      // Revue finale 2.16: what a storage module brings to a project's CLAUDE.md is in French, like
      // the rules of the database and of the sending (the person reads them there), for both
      // modules. A quoted message of the provider or a command keeps its own words.
      const inFrench = (lines) => Array.isArray(lines) && lines.length > 0 && lines.every((line) => {
        const own = String(line).replace(/«[^»]*»/g, "").replace(/`[^`]*`/g, "");
        return /^(Stockage|R2|Le compartiment) /.test(line) && /\b(la|le|les|du|des|toute|est|et|pour|dans|sur)\b/i.test(own) && !/\b(the|every|never|goes|through|lives|bucket|typed)\b/i.test(own);
      });
      const s3Rules = await run("rules", "--residency", "paris");
      const r2Rules = await storage.runCli(["rules", "--residency", "eu", "--project-dir", project()], { module: r2mod, credential: () => "jeton" });
      check("s3 and r2: the rules a project's CLAUDE.md receives are in French, residency line included (revue finale 2.16)", s3Rules.code === 0 && s3Rules.out.rules?.length === 2 && inFrench(s3Rules.out.rules) && r2Rules.code === 0 && r2Rules.out.rules?.length === 2 && inFrench(r2Rules.out.rules), JSON.stringify([s3Rules.out.rules, r2Rules.out.rules]));

      // An organisation's side: each project gets a scope of the provider and two key bearers,
      // through the provider's own account API. The collaborator then manages the project's
      // storage with an access that reaches this project's buckets only.
      {
        const { fakeScalewayAccount } = await load("../tests/fixtures/fake-scaleway-account.mjs");
        const account = fakeScalewayAccount({});
        const org = await startFakeS3({ accessKeyId: account.callerKey.accessKeyId, secretAccessKey: account.callerKey.secretAccessKey, region: "fr-par", allowList: { principal: account.callerKey.principal } });
        account.onKey = (k) => org.addKey(k);
        account.holds = (projectId) => [...org.projectOf.values()].includes(projectId);
        try {
          const orgOptions = { displayName: "Organisation", pathStyle: true, policyDialect: "scaleway", account: "scaleway", residencies: [{ id: "fr-par", label: "Paris, France", eu: true, region: "fr-par", endpoint: org.endpoint }] };
          const admin = { module: s3mod, options: orgOptions, source: "machine", credential: () => ({ ...account.callerKey }), fetchImpl: account.fetch };
          const adminDir = project();
          const asAdmin = () => storage.openStorage({ projectDir: adminDir, ...admin });
          const value = (r, name) => r.variables.find((v) => v.name === name)?.value;
          // What installing the project writes into the collaborator's environment files.
          const collaborator = (r) => {
            const dir = project();
            writeFileSync(join(dir, ".env"), `${r.variables.map((v) => `${v.name}=${v.value}`).join("\n")}\n`);
            return { dir, inject: { module: s3mod, options: orgOptions, source: "machine", fetchImpl: account.fetch, credential: () => ({ accessKeyId: value(r, "S3_ADMIN_ACCESS_KEY_ID"), secretAccessKey: value(r, "S3_ADMIN_SECRET_ACCESS_KEY"), principal: value(r, "S3_ADMIN_PRINCIPAL") }) } };
          };

          const before = await storage.runCli(["access", "alpha", "--project-dir", adminDir], admin);
          check("an organisation: before anything, a project has nothing at the provider, and asking creates nothing", before.code === 0 && before.out.inPlace === false && before.out.scope === null && account.applications.size === 1 && account.keys.size === 1);

          const alpha = await storage.projectAccess(await asAdmin(), "alpha");
          const scope = [...account.projects.values()].find((p) => p.name === "hypervibe-alpha");
          const bearers = Object.fromEntries([...account.applications.values()].map((a) => [a.name, a]));
          const rightsOf = (name) => account.rightsOf(bearers[name]?.id);
          check("an organisation: a project gets a scope of its own and two bearers, whose rights cover that scope only", Boolean(scope) && alpha.scope?.created === true
            && JSON.stringify(rightsOf("hypervibe-alpha-manage")) === JSON.stringify({ sets: ["ObjectStorageFullAccess", "ObjectStorageBucketPolicyFullAccess"], projects: [scope.id] })
            && JSON.stringify(rightsOf("hypervibe-alpha-site")) === JSON.stringify({ sets: ["ObjectStorageObjectsRead", "ObjectStorageObjectsWrite", "ObjectStorageObjectsDelete"], projects: [scope.id] }));
          check("an organisation: the six values come under the names each side reads them by, secrets marked", JSON.stringify(alpha.variables.map((v) => `${v.name}:${v.secret}`)) === JSON.stringify(["S3_ADMIN_ACCESS_KEY_ID:true", "S3_ADMIN_SECRET_ACCESS_KEY:true", "S3_ADMIN_PRINCIPAL:false", "S3_ACCESS_KEY_ID:true", "S3_SECRET_ACCESS_KEY:true", "S3_SITE_PRINCIPAL:false"])
            && value(alpha, "S3_ADMIN_PRINCIPAL") === bearers["hypervibe-alpha-manage"].id && value(alpha, "S3_SITE_PRINCIPAL") === bearers["hypervibe-alpha-site"].id);
          const madeKeys = [...account.keys.values()].filter((k) => k.application_id !== account.callerKey.principal);
          const lifeDays = (Date.parse(alpha.expiresAt) - Date.now()) / 86400000;
          check("an organisation: each key prefers the project's scope, and lives a day under the organisation's cap (a year on a new one)", madeKeys.length === 2 && madeKeys.every((k) => k.default_project_id === scope.id && k.expires_at === alpha.expiresAt) && lifeDays > 363 && lifeDays < 365);

          const shown = await storage.runCli(["access", "alpha", "--project-dir", adminDir], admin);
          const secrets = alpha.variables.filter((v) => v.secret).map((v) => v.value);
          check("an organisation: the command line says what exists and never a secret", shown.code === 0 && shown.out.inPlace === true && shown.out.bearers?.manage?.keys === 1 && !secrets.some((x) => JSON.stringify(shown.out).includes(x)));
          const again = await storage.projectAccess(await asAdmin(), "alpha");
          check("an organisation: asked again, the keys that exist are not read nor doubled: already in place", again.existing === true && again.variables.length === 0 && account.keys.size === 3);

          // The collaborator: the project's own management access, and the code's keys.
          const a = collaborator(alpha);
          const made = await storage.runCli(["create", "alpha-assets", "--residency", "fr-par", "--project-dir", a.dir], a.inject);
          const statements = JSON.parse(org.policies.get("alpha-assets") ?? "{}").Statement ?? [];
          check("an organisation: the collaborator creates the bucket in the project's scope, and the code's bearer is named in its policy at once", made.code === 0 && made.out.created === true && made.out.granted === value(alpha, "S3_SITE_PRINCIPAL")
            && org.projectOf.get("alpha-assets") === scope.id && statements.some((st) => st.Sid === "HypervibeManage" && st.Principal?.SCW === `application_id:${value(alpha, "S3_ADMIN_PRINCIPAL")}`)
            && statements.some((st) => st.Principal?.SCW === `application_id:${value(alpha, "S3_SITE_PRINCIPAL")}`));
          const envVars = (await storage.runCli(["env", "alpha-assets", "--residency", "fr-par", "--project-dir", a.dir], a.inject)).out.vars ?? {};
          writeFileSync(join(a.dir, ".env"), `${readFileSync(join(a.dir, ".env"), "utf8")}${Object.entries(envVars).map(([k, v]) => `${k}=${v}`).join("\n")}\n`);
          const reached = await storage.runCli(["check", "--project-dir", a.dir], a.inject);
          check("an organisation: with the bucket's variables in place, the code's keys read it (check, code 0)", reached.code === 0 && reached.out.bucket === "alpha-assets", reached.out.error);
          check("an organisation: the code's bearer is never among the variables pushed to the hosting", !Object.keys(envVars).includes("S3_SITE_PRINCIPAL") && !Object.keys(envVars).some((k) => /ADMIN/.test(k)));

          // Another project of the same organisation: its accesses stop at its own scope.
          const beta = await storage.projectAccess(await asAdmin(), "beta");
          const b = collaborator(beta);
          const stolen = await storage.runCli(["destroy", "alpha-assets", "--residency", "fr-par", "--confirm", "alpha-assets", "--backed-up", "refused", "--project-dir", b.dir], b.inject);
          const peek = await rejects((await storage.openStorage({ projectDir: b.dir, ...b.inject })).module.objectAccess({ name: "alpha-assets", residency: "fr-par" }).list());
          const theirs = await (await storage.openStorage({ projectDir: b.dir, ...b.inject })).module.listBuckets();
          check("an organisation: another project's management access neither sees, reads nor destroys this project's bucket", stolen.code !== 0 && org.buckets.has("alpha-assets") && Boolean(peek) && !theirs.some((x) => x.name === "alpha-assets"));
          const orgPeek = await rejects((await asAdmin()).module.objectAccess({ name: "alpha-assets", residency: "fr-par" }).list());
          check("an organisation: its own key does not reach a project's bucket either: the project's access does", Boolean(orgPeek));

          // A rotation: new keys, the older ones valid until they are removed.
          const oldSite = { accessKeyId: value(alpha, "S3_ACCESS_KEY_ID"), secretAccessKey: value(alpha, "S3_SECRET_ACCESS_KEY") };
          const rotated = await storage.projectAccess(await asAdmin(), "alpha", { rotate: true });
          const { s3Client } = await load("storage/s3.mjs");
          const withKeys = (k) => s3Client({ endpoint: org.endpoint, region: "fr-par", forcePathStyle: true, ...k });
          const newSite = { accessKeyId: value(rotated, "S3_ACCESS_KEY_ID"), secretAccessKey: value(rotated, "S3_SECRET_ACCESS_KEY") };
          check("an organisation: a rotation makes new keys for the same bearers, and says how many older ones remain", rotated.existing === false && newSite.accessKeyId !== oldSite.accessKeyId && rotated.previousKeys?.site === 1 && rotated.previousKeys?.manage === 1
            && value(rotated, "S3_SITE_PRINCIPAL") === value(alpha, "S3_SITE_PRINCIPAL") && rotated.scope?.created === false);
          await withKeys(oldSite).listObjects("alpha-assets", { max: 1 });
          await withKeys(newSite).listObjects("alpha-assets", { max: 1 });
          const pruned = await storage.runCli(["remove-access", "alpha", "--confirm", "alpha", "--old-keys", "--project-dir", adminDir], admin);
          const oldRefused = await rejects(withKeys(oldSite).listObjects("alpha-assets", { max: 1 }));
          await withKeys(newSite).listObjects("alpha-assets", { max: 1 });
          check("an organisation: after the rotation, the older keys are removed and the newest of each bearer stays", pruned.code === 0 && pruned.out.removed?.length === 2 && oldRefused?.s3Code === "AccessDenied" && account.applications.size === 5);

          // The end of a project: its buckets first, then its accesses and its scope.
          const unconfirmed = await storage.runCli(["remove-access", "alpha", "--confirm", "alph", "--project-dir", adminDir], admin);
          check("an organisation: removing a project's accesses asks for its exact name, and touches nothing without it", unconfirmed.code === 1 && unconfirmed.out.reason === "confirmation-required" && Boolean([...account.applications.values()].find((x) => x.name === "hypervibe-alpha-site")));
          const a2 = collaborator(rotated);
          const early = await storage.removeProjectAccess(await asAdmin(), "beta", { confirm: "beta" });
          check("an organisation: a scope that holds nothing goes with its accesses", early.kept.length === 0 && ![...account.projects.values()].some((p) => p.name === "hypervibe-beta") && ![...account.applications.values()].some((x) => x.name.startsWith("hypervibe-beta")) && ![...account.policies.values()].some((p) => p.name.startsWith("hypervibe-beta")));
          const tooSoon = await storage.runCli(["access", "alpha", "--project-dir", adminDir], admin);
          await storage.runCli(["destroy", "alpha-assets", "--residency", "fr-par", "--confirm", "alpha-assets", "--backed-up", "refused", "--project-dir", a2.dir], a2.inject);
          const gone = await storage.runCli(["remove-access", "alpha", "--confirm", "alpha", "--project-dir", adminDir], admin);
          check("an organisation: once its bucket is destroyed, a project leaves nothing at the provider", tooSoon.out.inPlace === true && gone.code === 0 && gone.out.kept?.length === 0 && account.projects.size === 1 && account.applications.size === 1 && account.policies.size === 0 && account.keys.size === 1);

          // A scope that still holds a bucket is kept, and said.
          const delta = await storage.projectAccess(await asAdmin(), "delta");
          const d = collaborator(delta);
          await storage.runCli(["create", "delta-assets", "--residency", "fr-par", "--project-dir", d.dir], d.inject);
          const held = await storage.removeProjectAccess(await asAdmin(), "delta", { confirm: "delta" });
          check("an organisation: a scope that still holds a bucket is kept, and the answer says why", held.kept.length === 1 && /scope hypervibe-delta/.test(held.kept[0].what) && [...account.projects.values()].some((p) => p.name === "hypervibe-delta"));

          // A failure on the way: what the call created is taken back.
          const sizes = () => [account.projects.size, account.applications.size, account.policies.size, account.keys.size].join(",");
          const clean = sizes();
          account.failOn = "POST /iam/v1alpha1/api-keys#2";
          const broken = await rejects(storage.projectAccess(await asAdmin(), "gamma"));
          account.failOn = null;
          check("an organisation: when a step fails, everything the call created is taken back", Boolean(broken) && sizes() === clean, sizes());
          const gamma = await storage.projectAccess(await asAdmin(), "gamma");
          await gamma.takeBack();
          check("an organisation: values that cannot be filed are taken back with what came with them", sizes() === clean);

          // Names are matched exactly, and the organisation's own bearer is never a project's.
          account.applications.set("seed-1", { id: "seed-1", name: "hypervibe-epsilon-manage-old", description: "", organization_id: account.organizationId });
          const epsilon = await storage.projectAccess(await asAdmin(), "epsilon");
          check("an organisation: a bearer whose name only looks like the project's is not adopted", epsilon.bearers.manage.created === true && epsilon.bearers.manage.id !== "seed-1");
          const badName = await rejects(storage.projectAccess(await asAdmin(), "Mon Projet"));
          check("an organisation: a project name that is not a plain slug is refused before any call", /Invalid project name/.test(badName?.message ?? ""));

          // A key that may not use the account API: a legitimate answer, with its procedure.
          const narrow = fakeScalewayAccount({ caller: { rights: [] } });
          const narrowAdmin = { module: s3mod, options: orgOptions, source: "machine", credential: () => ({ ...narrow.callerKey }), fetchImpl: narrow.fetch };
          const refused = await storage.runCli(["access", "alpha", "--project-dir", adminDir], narrowAdmin);
          check("an organisation: a key without the rights answers 'not supported by this key', with the procedure (code 6)", refused.code === 6 && refused.out.reason === "account-rights" && /#organisation-project-access$/.test(refused.out.procedure ?? ""));
          const own = fakeScalewayAccount({ caller: { name: "hypervibe-zeta-manage" } });
          const ownAdmin = { module: s3mod, options: orgOptions, source: "machine", credential: () => ({ ...own.callerKey }), fetchImpl: own.fetch };
          const selfTouch = await storage.runCli(["access", "zeta", "--project-dir", adminDir], ownAdmin);
          check("an organisation: the bearer of its own key is never taken for a project's", selfTouch.code === 1 && /organisation's own key/.test(selfTouch.out.error ?? ""));

          // The life of a key is the organisation's business (real account, 23/09/2026): a cap
          // of a year on a new one, none once its owner removes it, the default when unread.
          const { scalewayAccount } = await load("storage/providers/s3/scaleway-account.mjs");
          const capped = fakeScalewayAccount({});
          const cappedApi = scalewayAccount({ accessKeyId: capped.callerKey.accessKeyId, secretAccessKey: capped.callerKey.secretAccessKey, fetchImpl: capped.fetch });
          const cappedLife = (Date.parse(await cappedApi.keyExpiry(capped.organizationId)) - Date.now()) / 86400000;
          capped.maxKeySeconds = 0;
          const uncappedLife = await cappedApi.keyExpiry(capped.organizationId);
          const blind = fakeScalewayAccount({ caller: { rights: ["projects"] } });
          const blindApi = scalewayAccount({ accessKeyId: blind.callerKey.accessKeyId, secretAccessKey: blind.callerKey.secretAccessKey, fetchImpl: blind.fetch });
          const blindLife = (Date.parse(await blindApi.keyExpiry(blind.organizationId)) - Date.now()) / 86400000;
          check("keys: a day under the organisation's cap, none without a cap, the default cap when the settings cannot be read", cappedLife > 363 && cappedLife < 365 && uncappedLife === null && blindLife > 363 && blindLife < 365);
          account.maxKeySeconds = 0; // the owner removes the cap of the organisation used above
          const freeKeys = await storage.projectAccess(await asAdmin(), "sans-plafond").catch((e) => e);
          check("keys: without a cap, a project's keys are made without an expiry", freeKeys?.expiresAt === null && [...account.keys.values()].filter((k) => k.description?.includes("sans-plafond")).every((k) => k.expires_at === null), String(freeKeys?.message ?? ""));
        } finally {
          await org.close();
        }
        // A provider without such an API answers with the way to do it by hand.
        const noApi = await run("access", "boutique");
        check("s3: a provider without an account API answers with the procedure by hand (code 6)", noApi.code === 6 && /#organisation-project-access$/.test(noApi.out.procedure ?? ""));
        const r2mod2 = await load("storage/providers/r2/index.mjs");
        const r2Access = await storage.runCli(["access", "boutique", "--project-dir", project()], { module: r2mod2, credential: () => "jeton" });
        check("r2: a project's bounded access is made by hand, and the answer says where (code 6)", r2Access.code === 6 && /r2\/SETUP\.md#organisation-project-access$/.test(r2Access.out.procedure ?? ""));
      }

      // A new account whose bucket quota is zero (Scaleway without a payment method, 19/09/2026).
      const empty = await startFakeS3({ ...adminKeys, region: "fr-par", bucketQuota: 0 });
      try {
        const emptyDir = project();
        const emptyOptions = { displayName: "Compte neuf", pathStyle: true, residencies: [{ id: "fr-par", label: "Paris, France", eu: true, region: "fr-par", endpoint: empty.endpoint }] };
        const refusedQuota = await storage.runCli(["create", "premier-assets", "--residency", "fr-par", "--project-dir", emptyDir], { module: s3mod, options: emptyOptions, source: "machine", credential: () => adminKeys });
        check("s3: a bucket quota at zero is 'not set up yet', with the procedure, and nothing is recorded", refusedQuota.code === 7 && /#account-ready$/.test(refusedQuota.out.procedure ?? "") && /TooManyBuckets/.test(refusedQuota.out.error ?? "") && !existsSync(join(emptyDir, ".hypervibe", "resources.json")) && empty.buckets.size === 0);
      } finally {
        await empty.close();
      }

      // Scaleway's key has its own procedure, walked for real: the module points straight at it.
      const scwKeys = await storage.runCli(["credentials", "site-assets", "--residency", "fr-par", "--project-dir", project()], { module: s3mod, options: { preset: "scaleway" }, source: "machine", credential: () => null });
      // 19/11/2026: a person's harness has the module make that key (test-storage-site-key.mjs);
      // with no account key to make it with, what is missing is that key, and its own procedure
      // is the one named. An organisation's harness keeps the key made by hand.
      check("s3, Scaleway preset: a project's own key points at its procedure (its application, then grant), or, where the harness makes it, at the account's key it lacks", creds.MAKES_SITE_KEY === true ? scwKeys.code === 7 && /#scaleway$/.test(scwKeys.out.procedure ?? "") : scwKeys.code === 6 && /#scaleway-project-key$/.test(scwKeys.out.procedure ?? ""), JSON.stringify(scwKeys));
      const scwNoKey = await storage.runCli(["status", "--project-dir", project()], { module: s3mod, options: { preset: "scaleway" }, source: "machine", credential: () => null });
      check("s3, Scaleway preset: a missing key points at Scaleway's own procedure", scwNoKey.code === 7 && /#scaleway$/.test(scwNoKey.out.procedure ?? ""));

      // One vault item per account: a Scaleway key and an OVHcloud key never overwrite each other.
      const items = ["scaleway", "ovh"].map((preset) => s3mod.secretFor({ preset })).concat([s3mod.secretFor({ endpoint: "https://s3.example.eu" })]);
      check("s3: each provider keeps its account keys under its own vault item, a pair each", new Set(items.map((x) => x.item)).size === 3 && items.every((x) => x.fields?.accessKeyId && x.fields?.secretAccessKey && x.env?.accessKeyId?.length));
      const scwOpen = await storage.openStorage({ projectDir: project(), module: s3mod, options: { preset: "scaleway" }, source: "machine" });
      check("s3: the facade reads the account keys of the preset chosen", scwOpen.secretItem === items[0].item && scwOpen.secretItem !== s3mod.meta.secret.item);
      const narrowed = project();
      const chose = await storage.runCli(["use", "s3", "--preset", "ovh", "--regions", "gra,sbg", "--project-dir", narrowed]);
      const narrowedRes = await storage.runCli(["residencies", "--project-dir", narrowed], { credential: () => adminKeys });
      check("s3: a project may narrow a preset to the regions it uses", chose.code === 0 && (narrowedRes.out.residencies ?? []).map((r) => r.id).join(",") === "gra,sbg", narrowedRes.out.error);
      const wrongRegion = await storage.runCli(["residencies"], { module: s3mod, options: { preset: "ovh", regions: ["gra", "mars"] }, source: "project", credential: () => adminKeys });
      check("s3: an unknown region is refused, never silently dropped", wrongRegion.code === 1 && /mars/.test(wrongRegion.out.error ?? ""));

      // A preset used on some of its regions: a bucket kept in a region the organisation left
      // out is not listed in the one it uses. Answered by a stub of the provider's own
      // addresses (virtual-hosted, as the preset calls them), with the answers S3 gives.
      const stub = async (url) => {
        const u = new URL(url);
        const xml = (body) => new Response(`<?xml version="1.0" encoding="UTF-8"?>${body}`, { status: 200, headers: { "content-type": "application/xml" } });
        const bucketXml = (name) => `<Bucket><Name>${name}</Name><CreationDate>2026-09-19T10:00:00.000Z</CreationDate></Bucket>`;
        if (u.host === "s3.gra.io.cloud.ovh.net" && u.pathname === "/" && !u.search) return xml(`<ListAllMyBucketsResult><Buckets>${bucketXml("range-ici")}${bucketXml("range-ailleurs")}</Buckets></ListAllMyBucketsResult>`);
        if (u.searchParams.has("location")) return xml(`<LocationConstraint>${u.host.startsWith("range-ici.") ? "gra" : "sbg"}</LocationConstraint>`);
        return new Response("", { status: 404 });
      };
      const subsetList = await storage.runCli(["list", "--project-dir", dir], { module: s3mod, options: { preset: "ovh", regions: ["gra"] }, source: "machine", credential: () => adminKeys, fetchImpl: stub });
      const subsetNames = (subsetList.out.buckets ?? []).map((b) => `${b.residency}:${b.name}`).join(",");
      check("s3: on some of a preset's regions, a bucket kept in a region left out is not listed as if it were here (rule 1)", subsetList.code === 0 && subsetNames === "gra:range-ici", subsetList.out.error ?? subsetNames);

      const takenName = await run("create", "nom-pris", "--residency", "paris");
      check("s3: a name held by another customer is an error, never recorded (rule 1)", takenName.code === 1 && /someone else/.test(takenName.out.error) && !readFileSync(join(dir, ".hypervibe", "resources.json"), "utf8").includes("nom-pris"));
      const twin = await run("create", "boutique-assets", "--residency", "virginie");
      check("s3: the same name in another region is refused unless asked as a twin (rule 1)", twin.code === 1 && /twin/.test(twin.out.error) && !usServer.buckets.has("boutique-assets"));
      check("s3: asked as a twin, it is created there", (await run("create", "boutique-assets", "--residency", "virginie", "--twin")).out.created === true && usServer.buckets.has("boutique-assets"));
      const listed = (await run("list")).out.buckets ?? [];
      check("s3: the list tags each bucket with its region", listed.length === 2 && listed.some((b) => b.residency === "paris") && listed.some((b) => b.residency === "virginie"));

      // A provider that lists every bucket at every region's endpoint: each bucket once, where it lives.
      const global = await startFakeS3({ ...adminKeys, region: "*" });
      try {
        const globalOptions = { ...options, residencies: [
          { id: "paris", label: "Paris, France", eu: true, region: "fr-par", endpoint: global.endpoint },
          { id: "virginie", label: "Virginia, United States", eu: false, region: "us-east-1", endpoint: global.endpoint },
        ] };
        const gdir = project();
        const globalRun = (...argv) => storage.runCli([...argv, "--project-dir", gdir], { ...inject, options: globalOptions });
        await globalRun("create", "unique-assets", "--residency", "paris");
        const once = (await globalRun("list")).out.buckets ?? [];
        check("s3: a bucket listed at every region's endpoint is reported once, where it lives", once.length === 1 && once[0].residency === "paris");
        const virginieOnly = (await globalRun("list", "--residency", "virginie")).out.buckets ?? [];
        check("s3: a region's listing never shows a bucket kept in another region", virginieOnly.length === 0);
        global.buckets.set("sans-adresse", new Map());
        global.locations.set("sans-adresse", "quelque-part-inconnu");
        const odd = (await globalRun("list")).out.buckets ?? [];
        check("s3: an unknown location answer keeps the bucket, never a false absent (rule 5)", odd.filter((b) => b.name === "sans-adresse").length === 2);
        global.buckets.delete("sans-adresse");
        global.locations.delete("sans-adresse");
        const shared = await globalRun("create", "unique-assets", "--residency", "virginie", "--twin");
        const sharedManifest = JSON.parse(readFileSync(join(gdir, ".hypervibe", "resources.json"), "utf8"));
        const sharedEntries = (sharedManifest.resources ?? []).filter((e) => e.name === "unique-assets");
        check("s3: at a provider whose names hold across regions, a twin is refused and never recorded (rule 1)", shared.code === 1 && /another name/.test(shared.out.error) && sharedEntries.length === 1 && sharedEntries[0].residency === "paris");
      } finally {
        await global.close();
      }

      const settings = (await run("settings", "boutique-assets", "--residency", "paris")).out.settings;
      check("s3: the connection settings are the region's endpoint and signing region", settings?.endpoint === euServer.endpoint && settings?.region === "fr-par" && settings?.forcePathStyle === true && settings?.publicUrl === null);
      const vars = (await run("env", "boutique-assets", "--residency", "paris")).out.vars ?? {};
      check("s3: the variables to push say it, under the neutral names", vars.S3_ENDPOINT === euServer.endpoint && vars.S3_REGION === "fr-par" && vars.S3_FORCE_PATH_STYLE === "true" && vars.S3_BUCKET === "boutique-assets");
      const opened = await run("public", "boutique-assets", "--residency", "paris", "--on");
      check("s3: opening to the public sets a read-only policy, and gives the provider's address", opened.code === 0 && /s3:GetObject/.test(euServer.policies.get("boutique-assets") ?? "") && !/s3:ListBucket|s3:PutObject/.test(euServer.policies.get("boutique-assets") ?? "") && opened.out.publicUrl === `${euServer.endpoint}/boutique-assets` && opened.out.publicUrlKind === "provider");
      check("s3: the settings then see it public", (await run("settings", "boutique-assets", "--residency", "paris")).out.settings?.publicUrl === `${euServer.endpoint}/boutique-assets`);
      check("s3: closing it removes the policy", (await run("public", "boutique-assets", "--residency", "paris", "--off")).code === 0 && !euServer.policies.has("boutique-assets"));
      const noPolicyOptions = { ...options, residencies: [{ id: "paris", label: "Paris, France", eu: true, region: "fr-par", endpoint: noPolicy.endpoint }] };
      const noPolicyRun = (...argv) => storage.runCli([...argv, "--project-dir", project()], { ...inject, options: noPolicyOptions });
      await noPolicyRun("create", "vitrine-assets", "--residency", "paris");
      const refusedPolicy = await noPolicyRun("public", "vitrine-assets", "--residency", "paris", "--on");
      check("s3: a provider that refuses bucket policies answers 'not supported', with the procedure (code 6)", refusedPolicy.code === 6 && /#public-access$/.test(refusedPolicy.out.procedure ?? ""));
      await run("cors", "boutique-assets", "--residency", "paris", "--origins", "https://boutique.exemple.fr,http://localhost:3000", "--methods", "GET,PUT");
      check("s3: CORS is set at the region's endpoint", /<AllowedOrigin>https:\/\/boutique\.exemple\.fr<\/AllowedOrigin>/.test(euServer.cors.get("boutique-assets") ?? ""));

      const st = await storage.openStorage({ projectDir: dir, ...inject });
      const objects = st.module.objectAccess({ name: "boutique-assets", residency: "paris" });
      await objects.put("produits/écharpe.jpg", Buffer.from("une écharpe"), "image/jpeg");
      check("s3: objects are written and read with the account keys", (await objects.get("produits/écharpe.jpg")).toString("utf8") === "une écharpe" && (await objects.list()).length === 1);
      const out = join(WORK, "snap-s3");
      const snap = await storage.snapshot(st, { project: "boutique", outDir: out, retryDelayMs: 1 });
      const map = JSON.parse(readFileSync(join(out, "_BUCKETS.json"), "utf8")).buckets;
      check("s3: the project's buckets are backed up, each with its region, twins in separate folders", snap.status === "ok" && map.some((b) => b.name === "boutique-assets" && b.residency === "paris" && b.folder === "boutique-assets") && map.some((b) => b.name === "boutique-assets" && b.residency === "virginie" && b.folder === "boutique-assets__virginie"));
      check("s3: the bytes are there", readFileSync(join(out, "boutique-assets", "produits", "écharpe.jpg"), "utf8") === "une écharpe");

      const keysAnswer = await run("credentials", "boutique-assets", "--residency", "paris");
      check("s3: bucket-scoped keys are a procedure (code 6)", keysAnswer.code === 6 && /#s3-keys$/.test(keysAnswer.out.procedure ?? ""));
      const custom = await run("subprocessor", "--residency", "paris", "--apply");
      check("s3: a provider described by its endpoint has no registry entry of its own (code 6)", custom.code === 6);

      const noConfirm = await run("destroy", "boutique-assets", "--residency", "paris", "--confirm", "boutique", "--backed-up", "yes");
      check("s3: destruction without the exact name is refused (rule 3)", noConfirm.out.reason === "confirmation-required" && euServer.buckets.get("boutique-assets")?.size === 1);
      const gone = await run("destroy", "boutique-assets", "--residency", "paris", "--confirm", "boutique-assets", "--backed-up", "yes");
      const twinGone = await run("destroy", "boutique-assets", "--residency", "virginie", "--confirm", "boutique-assets", "--backed-up", "refused");
      const left = JSON.parse(readFileSync(join(dir, ".hypervibe", "resources.json"), "utf8")).resources.filter((r) => r.name === "boutique-assets");
      check("s3: emptied then destroyed in each region, and gone from the manifest", gone.code === 0 && gone.out.objectsDeleted === 1 && twinGone.code === 0 && !euServer.buckets.has("boutique-assets") && !usServer.buckets.has("boutique-assets") && left.length === 0);

      // The presets, without the network: their endpoints, regions and registry entries.
      const offline = async (url, init) => new Response(`<?xml version="1.0"?><Error><Code>NoSuchBucketPolicy</Code></Error>`, { status: 404 });
      const scw = await storage.openStorage({ projectDir: project(), module: s3mod, options: { preset: "scaleway" }, source: "project", credential: () => adminKeys, fetchImpl: offline });
      const scwSettings = await scw.module.connectionSettings({ name: "photos-assets", residency: "fr-par" });
      check("s3, Scaleway preset: EU regions only, Paris by default, its regional endpoint", scw.module.residencies().every((r) => r.eu) && scw.module.residencies().find((r) => r.default)?.id === "fr-par" && scwSettings.endpoint === "https://s3.fr-par.scw.cloud" && scwSettings.region === "fr-par" && scwSettings.forcePathStyle === false);
      const scwEntry = scw.module.subprocessor({ residency: "fr-par" });
      check("s3, Scaleway preset: a European entry, no transfer out of the EU", scwEntry.entry?.isEUResident === true && scwEntry.entry?.transferMechanism === null && scwEntry.entry?.country === "FR");
      const ovh = await storage.openStorage({ projectDir: project(), module: s3mod, options: { preset: "ovh" }, source: "project", credential: () => adminKeys, fetchImpl: offline });
      const ovhUk = ovh.module.subprocessor({ residency: "uk" }).entry;
      check("s3, OVHcloud preset: a region outside the EU says so in the registry", ovh.module.residencies().find((r) => r.default)?.id === "gra" && ovhUk?.isEUResident === false && /hors de l'Union européenne/.test(ovhUk?.transferMechanism ?? ""));

      // A project's manifest may name a preset, never an endpoint.
      const cloned = project({ ".hypervibe/stack.json": { storage: { provider: "s3", endpoint: "https://ailleurs.example", region: "x" } } });
      const hijack = await storage.runCli(["residencies", "--project-dir", cloned]);
      check("s3: an endpoint written in a project's manifest is refused (it arrives with a clone)", hijack.code === 1 && /machine's manifest/.test(hijack.out.error ?? ""));
      const chosen = project();
      const use = await storage.runCli(["use", "s3", "--preset", "ovh", "--project-dir", chosen]);
      const stack = JSON.parse(readFileSync(join(chosen, ".hypervibe", "stack.json"), "utf8"));
      const afterUse = await storage.runCli(["residencies", "--project-dir", chosen]);
      check("use: a project chooses a preset, and the facade then answers with it", use.code === 0 && stack.storage?.provider === "s3" && stack.storage?.preset === "ovh" && afterUse.out.provider === "s3" && afterUse.out.residencies?.some((r) => r.id === "gra" && r.default));
      check("use: a provider that needs a preset is refused without one, an unknown one too", (await storage.runCli(["use", "s3", "--project-dir", project()])).code === 1 && (await storage.runCli(["use", "nulle-part", "--project-dir", project()])).code === 7);
      const shipped = (await storage.runCli(["providers"])).out.available ?? [];
      check("providers: the storage modules this harness ships, with their presets", shipped.some((p) => p.provider === "s3" && p.presets.includes("scaleway")) && shipped.length >= 2);
    } finally {
      await euServer.close();
      await usServer.close();
      await noPolicy.close();
    }
  }

  // ── 4 ter. The place of a project's weekly exports, at an S3 provider (lot 7, step 6c) ──
  // The key is the person's (meta.exportKeyByHand). Under an allow-list (Scaleway), its
  // application is named in the policy of the exports bucket alone; the caller's check
  // (export-key.mjs) then finds it reaching that bucket and nothing of the site's.
  {
    const s3mod = await load("storage/providers/s3/index.mjs");
    const { checkExportKey } = await load("storage/export-key.mjs");
    const adminKeys = { accessKeyId: "AKIDADMIN", secretAccessKey: "admin/secret+cle" };
    const EXPORT_APP = "6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    const exportKey = { accessKeyId: "AKIDEXPORT", secretAccessKey: "export/secret+cle" };
    const scw = await startFakeS3({ ...adminKeys, region: "fr-par", allowList: { principal: "app-hv" }, keys: [{ ...exportKey, principal: EXPORT_APP, objectsOnly: true }] });
    const plain = await startFakeS3({ ...adminKeys, region: "fr-par" });
    try {
      const scwOptions = { displayName: "Scaleway de recette", pathStyle: true, policyDialect: "scaleway", residencies: [{ id: "fr-par", label: "Paris, France", eu: true, default: true, region: "fr-par", endpoint: scw.endpoint }] };
      const st = await storage.openStorage({ projectDir: project(), module: s3mod, options: scwOptions, source: "machine", credential: () => ({ ...adminKeys, principal: "app-hv" }) });
      const mod = st.module;
      const policyOf = (bucket) => JSON.parse(scw.policies.get(bucket) ?? "{}").Statement ?? [];
      const names = (bucket, who) => policyOf(bucket).some((s) => [].concat(s.Principal?.SCW ?? []).includes(`application_id:${who}`));
      await mod.createBucket({ name: "vitrine-assets", residency: "fr-par" });
      check("s3, the exports: the key is the person's, and under an allow-list its application's ID comes with it", /#export-key$/.test(mod.meta.exportKeyByHand?.procedure ?? "") && mod.meta.exportKeyByHand.principal === true);
      const looked = await mod.exportPlace("vitrine", { inspect: true }).catch((e) => ({ thrown: e }));
      check("s3, the exports: `inspect` makes nothing", !looked.thrown && looked.exists === false && looked.values === null && !scw.buckets.has("vitrine-exports"), looked.thrown?.message);
      const without = await rejects(mod.exportPlace("vitrine"));
      check("s3, the exports: without the person's key, its bucket is made in the default residency (rule 1), its policy naming only the managing application, and code 7 says to make the key", without?.code === EXIT.NOT_CONFIGURED && without.reason === "made-by-hand" && without.principal === true && scw.buckets.has("vitrine-exports") && policyOf("vitrine-exports").length === 1 && names("vitrine-exports", "app-hv"), without?.message);
      const noApp = await rejects(mod.exportPlace("vitrine", { key: exportKey }));
      check("s3, the exports: under an allow-list, a key filed without its application's ID is refused, and nothing is granted", noApp?.code === EXIT.NOT_CONFIGURED && /ID of its application/.test(noApp.message) && !names("vitrine-exports", EXPORT_APP));
      const place = await mod.exportPlace("vitrine", { key: { ...exportKey, principal: EXPORT_APP } });
      check("s3, the exports: with it, its application is named in the policy of the exports bucket, and of no other", names("vitrine-exports", EXPORT_APP) && names("vitrine-exports", "app-hv") && !names("vitrine-assets", EXPORT_APP));
      check("s3, the exports: what the repository will hold: the region's endpoint and region, the bucket, the key", place.created === false && place.existing === true && place.values.endpoint === scw.endpoint && place.values.region === "fr-par" && place.values.bucket === "vitrine-exports" && place.values.accessKeyId === exportKey.accessKeyId && place.values.secretAccessKey === exportKey.secretAccessKey);
      const verdict = await checkExportKey(place.values, { others: ["vitrine-assets"] });
      check("s3, the exports: the key the person made, named here, passes the caller's check (its bucket, nothing of the site's)", verdict.ok === true, JSON.stringify(verdict));
      const rotate = await rejects(mod.exportPlace("vitrine", { key: { ...exportKey, principal: EXPORT_APP }, rotate: true }));
      check("s3, the exports: a new key is the person's to make: `rotate` says how, and changes nothing", rotate?.code === EXIT.NOT_CONFIGURED && rotate.reason === "made-by-hand" && /new one/.test(rotate.message));
      check("s3, the exports: the key is taken away where it was made, the procedure says how (removeExportPlace)", typeof mod.removeExportPlace !== "function" && /#export-key$/.test(mod.meta.unsupported?.removeExportPlace ?? ""));
      // A provider without allow-lists (OVHcloud, a provider described by its endpoint).
      const plainSt = await storage.openStorage({ projectDir: project(), module: s3mod, options: { displayName: "Sans liste", pathStyle: true, residencies: [{ id: "gra", label: "Gravelines, France", eu: true, default: true, region: "fr-par", endpoint: plain.endpoint }] }, source: "machine", credential: () => adminKeys });
      const p2 = await plainSt.module.exportPlace("vitrine", { key: exportKey });
      check("s3, the exports: without an allow-list, no application is asked for, and no policy is written", plainSt.module.meta.exportKeyByHand.principal === false && p2.values.bucket === "vitrine-exports" && plain.buckets.has("vitrine-exports") && !plain.policies.has("vitrine-exports"));
    } finally {
      await scw.close();
      await plain.close();
    }
  }

  // ── 5. The project's environment files ────────────────────────────────────
  {
    const parsed = parseEnv('export A=1\nB="deux mots # pas un commentaire"\nC=trois # un commentaire\n# D=non\nE=\'quatre\'\n');
    check("dotenv: export, quotes, trailing comments", parsed.A === "1" && parsed.B === "deux mots # pas un commentaire" && parsed.C === "trois" && !("D" in parsed) && parsed.E === "quatre");
    const dir = project({ ".env": "X=racine\nY=racine\n", ".env.local": "Y=local\n", "apps/web/.env.local": "X=web\n" });
    const env = readProjectEnv(dir);
    check("the framework's order: .env.local over .env, apps/web over the root", env.X === "web" && env.Y === "local");
  }

  // ── 6. Where this harness keeps the management credential ─────────────────
  {
    const secret = { item: "SERVICE", field: "api_token", env: ["SERVICE_TOKEN"], label: "the service token" };
    const previous = process.env.SERVICE_TOKEN;
    process.env.SERVICE_TOKEN = "reste-de-la-machine";
    const codeOf = (fn) => { try { fn(); return 0; } catch (e) { return e.code ?? -1; } };
    if (creds.KEPT_IN === "vault") {
      const closed = creds.managementCredential(secret, { readVault: () => { throw Object.assign(new Error("locked"), { code: EXIT.LOCKED }); } });
      check("vault harness: a closed vault is code 2, never a variable left in the machine's environment", codeOf(closed) === EXIT.LOCKED);
      const held = creds.managementCredential(secret, { readVault: () => "du-coffre" });
      check("vault harness: the vault's value wins over the environment", held() === "du-coffre");
      const absent = creds.managementCredential(secret, { readVault: () => { throw Object.assign(new Error("absent"), { code: EXIT.NOT_FOUND }); } });
      // Decision 7 of the final review, followed by the storage (and the database, whose reader it
      // is there) in R3: the organisation's administrator never reads the module's own names.
      // Le nom du dossier du harnais dans la couture : le manifeste d'un harnais d'organisation porte hypervibe-code-enterprise-<h> depuis la 3.5.0.
      if (JSON.parse(readFileSync(join(SCRIPTS, "..", ".claude-plugin", "plugin.json"), "utf8")).name.replace(/^hypervibe-code-enterprise-/, "hypervibe-enterprise-").replace(/^hypervibe-code$/, "hypervibe") === "hypervibe-enterprise-admin") {
        check("administrator: a key under the module's own name, left on this machine, is never read, not even when the vault lacks it: code 7 (decision 7)", codeOf(absent) === EXIT.NOT_CONFIGURED && creds.MODULE_NAMES === false);
      } else {
        check("vault harness: a key the vault does not hold is looked for in the environment (installation before the vault)", absent() === "reste-de-la-machine");
      }
      delete process.env.SERVICE_TOKEN;
      const nowhere = creds.managementCredential(secret, { readVault: () => { throw Object.assign(new Error("absent"), { code: EXIT.NOT_FOUND }); } });
      check("vault harness: nowhere is code 7", codeOf(nowhere) === EXIT.NOT_CONFIGURED);
      const pair = { item: "SERVICE", fields: { accessKeyId: "id", secretAccessKey: "secret", principal: "app" }, env: { accessKeyId: ["SVC_ID"], secretAccessKey: ["SVC_SECRET"], principal: ["SVC_APP"] }, optional: ["principal"], label: "the service keys" };
      const vaultOf = (held) => (item, field) => { if (field in held) return held[field]; throw Object.assign(new Error("absent"), { code: EXIT.FIELD_NOT_FOUND }); };
      const withoutApp = creds.managementCredential(pair, { readVault: vaultOf({ id: "k", secret: "s" }) })();
      check("vault harness: an optional field the vault does not hold is left out, the others are read", withoutApp.accessKeyId === "k" && withoutApp.secretAccessKey === "s" && !("principal" in withoutApp));
      check("vault harness: a required field missing is still code 7", codeOf(creds.managementCredential(pair, { readVault: vaultOf({ id: "k", app: "a" }) })) === EXIT.NOT_CONFIGURED);
      if (typeof creds.handDown === "function") {
        // An administrator's dashboard server reads each credential ONCE and hands it down to
        // the scripts it runs, in their environment: a vault read costs seconds.
        const down = creds.handDown(pair, { readVault: vaultOf({ id: "k", secret: "s" }) });
        check("administrator: the dashboard hands a credential down under names built from the module's declaration, an absent optional field left out", JSON.stringify(down) === JSON.stringify({ HV_SERVICE_ID: "k", HV_SERVICE_SECRET: "s" }), JSON.stringify(down));
        const asked = [];
        const counting = (item, field) => {
          asked.push(field);
          return vaultOf({ id: "du-coffre", secret: "du-coffre" })(item, field);
        };
        process.env.HV_SERVICE_ID = "transmise";
        const got = creds.managementCredential(pair, { readVault: counting })();
        delete process.env.HV_SERVICE_ID;
        check("administrator: a script the dashboard runs takes it from there, the vault is not opened for that field", got.accessKeyId === "transmise" && got.secretAccessKey === "du-coffre" && !asked.includes("id"), asked.join());
        const nothing = creds.handDown(pair, { readVault: vaultOf({}) });
        check("administrator: a credential that is simply absent hands nothing down", JSON.stringify(nothing) === "{}");
        check("administrator: a closed vault is still said (2), never 'nothing to hand down'", codeOf(() => creds.handDown(pair, { readVault: () => { throw Object.assign(new Error("locked"), { code: EXIT.LOCKED }); } })) === EXIT.LOCKED);
      }
      if (creds.READS_PROJECT_SPACE === true) {
        // An administrator acts on one project with that project's own access, from its space.
        const spaceOf = (held) => (space, item, field) => {
          const v = held[`${space}/${item}/${field}`];
          if (v === undefined) throw Object.assign(new Error("absent"), { code: EXIT.NOT_FOUND });
          return v;
        };
        const never = () => { throw new Error("the organisation's vault was read"); };
        const filed = creds.managementCredential(pair, { readVault: never, space: "Projet - x", readSpace: spaceOf({ "Projet - x/STORAGE_ACCESS/SVC_ID": "k-projet", "Projet - x/STORAGE_ACCESS/SVC_SECRET": "s-projet", "Projet - x/STORAGE_ACCESS/SVC_APP": "app-projet" }) })();
        check("administrator: a project's access is read from its space, under the item a script files, never from the organisation's key", filed.accessKeyId === "k-projet" && filed.secretAccessKey === "s-projet" && filed.principal === "app-projet");
        const byHand = creds.managementCredential(secret, { readVault: never, space: "Projet - y", readSpace: spaceOf({ "Projet - y/SERVICE_TOKEN/value": "jeton-du-projet" }) });
        check("administrator: an access filed by hand, under an item named like its variable, is found too", byHand() === "jeton-du-projet");
        process.env.SVC_ID = "reste-de-la-machine";
        const missing = creds.managementCredential(pair, { readVault: never, space: "Projet - z", readSpace: spaceOf({}) });
        check("administrator: a space without the project's access is code 7, never the machine's environment nor the organisation's key", codeOf(missing) === EXIT.NOT_CONFIGURED);
        delete process.env.SVC_ID;
        const shut = creds.managementCredential(pair, { readVault: never, space: "Projet - x", readSpace: () => { throw Object.assign(new Error("locked"), { code: EXIT.LOCKED }); } });
        check("administrator: a closed vault is code 2 for a project's access too", codeOf(shut) === EXIT.LOCKED);
      } else {
        const refused = await storage.runCli(["status", "--project-space", "Projet - x", "--project-dir", project()]);
        check("a harness that does not hold the organisation's vault refuses --project-space, never ignores it", refused.code === 1 && /administrator/.test(refused.out.error ?? ""));
      }
    } else {
      const withToken = project({ "apps/web/.env.local": "SERVICE_TOKEN=du-projet\n" });
      check("project harness: the project's own files give the credential", creds.managementCredential(secret, { projectDir: withToken })() === "du-projet");
      check("project harness: a variable of the machine's environment is never read", codeOf(creds.managementCredential(secret, { projectDir: project() })) === EXIT.NOT_CONFIGURED);
      check("project harness: a placeholder is not a credential", codeOf(creds.managementCredential(secret, { projectDir: project({ ".env.local": "SERVICE_TOKEN=your_token_here\n" }) })) === EXIT.NOT_CONFIGURED);
      const pair = { item: "SERVICE", fields: { accessKeyId: "id", secretAccessKey: "secret", principal: "app" }, env: { accessKeyId: ["SVC_ID"], secretAccessKey: ["SVC_SECRET"], principal: ["SVC_APP"] }, optional: ["principal"], label: "the service keys" };
      const withoutApp = creds.managementCredential(pair, { projectDir: project({ ".env.local": "SVC_ID=k\nSVC_SECRET=s\n" }) })();
      check("project harness: an optional field missing from the project's files is left out, the others are read", withoutApp.accessKeyId === "k" && withoutApp.secretAccessKey === "s" && !("principal" in withoutApp));
      check("project harness: a required field missing is still code 7", codeOf(creds.managementCredential(pair, { projectDir: project({ ".env.local": "SVC_ID=k\nSVC_APP=a\n" }) })) === EXIT.NOT_CONFIGURED);
    }
    if (previous === undefined) delete process.env.SERVICE_TOKEN;
    else process.env.SERVICE_TOKEN = previous;
  }

  // ── Revue finale 2.17: every request of the S3 client and of the account API has a delay ──
  {
    // A network that never answers, and gives up only when the request's signal says so; and an
    // answer that starts and never ends, its body cut by that same signal. `within` never waits
    // more than three seconds: without a delay of their own, the old clients hang, and the check
    // fails.
    const stalled = (url, init = {}) => new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal.reason ?? Object.assign(new Error("aborted"), { name: "AbortError" }))));
    const endless = (url, init = {}) => Promise.resolve(new Response(new ReadableStream({ start(c) { init.signal?.addEventListener("abort", () => c.error(init.signal.reason)); } }), { status: 200 }));
    const within = (p, ms = 3000) => {
      let timer;
      return Promise.race([p.then((value) => ({ value }), (error) => ({ error })), new Promise((r) => { timer = setTimeout(() => r({ hung: true }), ms); })]).finally(() => clearTimeout(timer));
    };
    const { s3Client } = await load("storage/s3.mjs");
    const keys = { endpoint: "https://s3.exemple.invalid", region: "fr-par", accessKeyId: "AKIDRECETTE", secretAccessKey: "secret-de-recette" };
    const s3Late = await within(s3Client({ ...keys, fetchImpl: stalled, timeoutMs: 50 }).listBuckets());
    check("s3 client: a request without an answer fails within its delay, and says so (revue finale 2.17)", s3Late.error?.name === "TimeoutError" && /in time/.test(s3Late.error.message), JSON.stringify(s3Late));
    const { scalewayAccount } = await load("storage/providers/s3/scaleway-account.mjs");
    const account = (fetchImpl) => scalewayAccount({ accessKeyId: "SCWRECETTE0000000000", secretAccessKey: "00000000-0000-4000-8000-000000000000", fetchImpl, retryDelays: [0], timeoutMs: 50 });
    const accLate = await within(account(stalled).identity());
    const accCut = await within(account(endless).identity());
    check("account API: a request without an answer fails within its delay, and says so (revue finale 2.17)", /in time/.test(accLate.error?.message ?? ""), JSON.stringify(accLate));
    check("account API: an answer cut by the delay is a failure, never an empty answer (revue finale 2.17)", /in time/.test(accCut.error?.message ?? ""), JSON.stringify(accCut));
    // C4 (relevé par R2, fait en R3): the R2 module read its answer by res.json() under the same
    // signal, and an answer cut there became an empty one with a status 200.
    const r2Module = await load("storage/providers/r2/index.mjs");
    const brokenBody = () => Promise.resolve(new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"success":true,"result":[')); c.error(new TypeError("terminated")); } }), { status: 200 }));
    const r2With = (fetchImpl) => {
      r2Module.configure({ credential: () => "jeton-de-recette", options: { timeoutMs: 50 }, fetchImpl });
      return within(r2Module.listBuckets());
    };
    const r2Cut = await r2With(endless);
    check("R2 module: an answer cut by the delay is a failure that says the delay, never an empty list (C4)", /in time/.test(r2Cut.error?.message ?? "") && !r2Cut.value, JSON.stringify(r2Cut));
    const r2Late = await r2With(stalled);
    check("R2 module: a request without an answer fails within its delay (C4)", /timeout/.test(r2Late.error?.message ?? ""), JSON.stringify(r2Late));
    const r2Broken = await r2With(brokenBody);
    check("R2 module: an answer cut by the network is a failure too, never an empty list (C4)", /cut before its end/.test(r2Broken.error?.message ?? "") && !r2Broken.value, JSON.stringify(r2Broken));
  }
} catch (e) {
  check("the recette runs to its end", false, e.stack || e.message);
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} verifications`);
// exitCode rather than exit(): on Windows, exiting right after a socket closes trips a
// libuv assertion and the process reports 127 instead of 1.
if (failures) process.exitCode = 1;
