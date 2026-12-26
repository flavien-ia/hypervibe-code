#!/usr/bin/env node
// test-db-export-setup.mjs - The weekly export of a project's database, put in place through the
// database's facade (scripts/db/export.mjs, lot 7, step 6c-3): export-status, export-setup,
// export-run, against the forge kept in memory (fixtures/forge-memory.mjs), an S3 storage in
// memory (fixtures/fake-s3.mjs), and doubles of a database and a storage module that carry the
// export's verbs. No network, no account, no vault.
//
// What it holds: a database that keeps backups of its own needs none, and says where they are; the
// keys come before any file, the exports' key is checked before anything is filed (one that reaches
// the site's bucket never is), a key the person makes is read where this harness keeps it and never
// typed, a key shown once and not in the repository is made again next to it, the old ones go once
// the new ones are filed; the six secrets are read back by their names; the files land in the
// project's folder, the automation marked, an automation the person edited kept; the harness never
// publishes, and once the automation is published as written, its schedule is armed and one export
// proves it. In an organisation, a collaborator's harness refuses, and says so.
//
//   node tests/test-db-export-setup.mjs

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts");
const load = (...p) => import(pathToFileURL(join(SCRIPTS, ...p)).href);
const { runCli } = await load("db", "db.mjs");
const { EXPORT } = await load("db", "contract.mjs");
const { MANAGES_DATABASES } = await load("db", "credentials.mjs");
const storageCredentials = await load("storage", "credentials.mjs");
const { EXIT, ProviderError } = await load("stack", "contract.mjs");
const { untouchedShipped } = await load("forge", "contract.mjs");
const { memoryForge } = await load("..", "tests", "fixtures", "forge-memory.mjs");
const { startFakeS3 } = await load("..", "tests", "fixtures", "fake-s3.mjs");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 400)})` : ""}`);
}

const PROJECT = "vitrine";
const REPO = "alice/vitrine";
const EXPORTS = `${PROJECT}-exports`;
const SITE = `${PROJECT}-assets`;
const SECRETS = Object.values(EXPORT.env);
const AUTHORITY = "-----BEGIN CERTIFICATE-----\nAUTORITE-DE-LA-BASE\n-----END CERTIFICATE-----\n";
const OWN = { accessKeyId: "COMPTE", secretAccessKey: "secret-du-compte" };
const BOUNDED = { accessKeyId: "EXPORT1", secretAccessKey: "secret-export-1", objectsOnly: true, buckets: [EXPORTS] };
const BOUNDED2 = { accessKeyId: "EXPORT2", secretAccessKey: "secret-export-2", objectsOnly: true, buckets: [EXPORTS] };
const WIDE = { accessKeyId: "LARGE", secretAccessKey: "secret-large", objectsOnly: true };

/** A database module that keeps nothing restorable (exports: true), or that keeps backups.
 *  `ownBackups`: one that can be exported AND keeps copies of its own inside itself (the export is
 *  then a copy kept outside it). `egressGB`, `sizeBytes`: what its plan lets out in a month, and
 *  what the database weighs (null: it does not say). */
function dbDouble({ exports = true, ownBackups = false, egressGB = null, sizeBytes = null } = {}) {
  const roles = [];
  const calls = [];
  const mod = {
    meta: {
      provider: "base-memoire",
      displayName: "Base en mémoire",
      secret: null,
      unsupported: exports ? {} : { exportAccess: "scripts/db/providers/memoire/SETUP.md#backups", removeExportAccess: "scripts/db/providers/memoire/SETUP.md#backups" },
      ...(ownBackups ? { ownBackups: { procedure: "scripts/db/providers/memoire/SETUP.md#backups" } } : {}),
    },
    configure() {},
    async findDatabase(name) {
      calls.push(["findDatabase", name]);
      if (name !== PROJECT) throw new ProviderError(EXIT.NOT_FOUND, `No database ${name}.`);
      return { id: "base-1", name, host: "base.memoire" };
    },
    limits: () => ({ perDatabase: { backupDays: exports ? 0 : 7, ...(egressGB === null ? {} : { egressGB }) } }),
  };
  if (exports) {
    mod.exportAccess = async (database, { rotate = false, inspect = false } = {}) => {
      calls.push(["exportAccess", { rotate, inspect }]);
      const described = { expiresAt: null, previousKeys: roles.length, authority: AUTHORITY, sizeBytes: inspect ? sizeBytes : null };
      if (inspect) return { ...described, existing: roles.length > 0, values: null, takeBack: async () => {} };
      if (roles.length && !rotate) return { ...described, existing: true, values: null, takeBack: async () => {} };
      const role = `hv_export${roles.length ? `_${roles.length + 1}` : ""}`;
      roles.push(role);
      let taken = false;
      return {
        ...described,
        existing: false,
        values: { url: `postgresql://${role}.ref:mdp-${role}@base.memoire:5432/postgres?sslmode=require` },
        takeBack: async () => {
          if (taken) return;
          taken = true;
          calls.push(["takeBack", role]);
          roles.splice(roles.indexOf(role), 1);
        },
      };
    };
    mod.removeExportAccess = async (database, { oldKeysOnly = false } = {}) => {
      calls.push(["removeExportAccess", { oldKeysOnly }]);
      const removed = oldKeysOnly ? roles.slice(0, -1) : [...roles];
      roles.splice(0, removed.length);
      return { removed, kept: [...roles] };
    };
  }
  return { mod, roles, calls };
}

/** A storage module: a key the person makes by hand (byHand), or one it makes itself, bounded. */
function storageDouble(s3, { byHand = true, projectDir, keys = [BOUNDED, BOUNDED2] }) {
  const calls = [];
  const made = [];
  const queue = [...keys];
  const meta = {
    provider: "stockage-memoire",
    displayName: "Stockage en mémoire",
    ...(byHand ? { exportKeyByHand: { procedure: "scripts/storage/providers/memoire/SETUP.md#export-key", page: "https://stockage.memoire/cles" } } : {}),
  };
  const values = (bucket, key) => ({ endpoint: s3.endpoint, region: "auto", bucket, accessKeyId: key.accessKeyId, secretAccessKey: key.secretAccessKey });
  const mod = {
    meta,
    async exportPlace(project, { residency = "eu", rotate = false, inspect = false, key = null } = {}) {
      calls.push(["exportPlace", { residency, rotate, inspect, key: key ? key.accessKeyId : null }]);
      const bucket = { name: `${project}-exports`, residency };
      const exists = s3.buckets.has(bucket.name);
      if (inspect) return { bucket, created: false, exists, existing: byHand ? Boolean(key) : made.length > 0, values: null, takeBack: async () => {} };
      let created = false;
      if (!exists) {
        s3.buckets.set(bucket.name, new Map());
        created = true;
      }
      if (byHand) {
        if (rotate || !key?.accessKeyId || !key?.secretAccessKey) {
          throw new ProviderError(EXIT.NOT_CONFIGURED, `The exports' key of ${project} is made by the person, limited to the bucket ${bucket.name}${created ? ", made just now" : ""}.`, { reason: "made-by-hand", procedure: meta.exportKeyByHand.procedure, page: meta.exportKeyByHand.page, bucket: bucket.name });
        }
        return { bucket, created, existing: true, values: values(bucket.name, key), takeBack: async () => {} };
      }
      if (made.length && !rotate) return { bucket, created, existing: true, values: null, previousKeys: made.length, takeBack: async () => {} };
      const k = queue.shift();
      made.push(k.accessKeyId);
      let taken = false;
      return {
        bucket,
        created,
        existing: false,
        previousKeys: made.length - 1,
        values: values(bucket.name, k),
        takeBack: async () => {
          if (taken) return;
          taken = true;
          calls.push(["takeBack", k.accessKeyId]);
          made.splice(made.indexOf(k.accessKeyId), 1);
        },
      };
    },
    objectAccess: (bucket) => ({ list: async () => [...(s3.buckets.get(bucket.name) ?? new Map()).keys()].map((key) => ({ key, size: 1 })) }),
  };
  if (!byHand) {
    mod.removeExportPlace = async (project, { oldKeysOnly = false } = {}) => {
      calls.push(["removeExportPlace", { oldKeysOnly }]);
      const removed = oldKeysOnly ? made.slice(0, -1) : [...made];
      made.splice(0, removed.length);
      return { removed, kept: [...made] };
    };
  }
  return { st: { provider: meta.provider, displayName: meta.displayName, module: mod, projectDir }, calls, made };
}

/** A project's folder: its manifest names its repository, its bucket, and its database (the one the
 *  double finds under the project's name: the export works only in that project's folder). */
function projectFolder({ database = { kind: "db-database", id: "base-1", name: PROJECT }, repository = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hv-export-setup-"));
  mkdirSync(join(dir, ".hypervibe"), { recursive: true });
  const resources = [...(repository ? [{ kind: "repository", name: REPO }] : []), { kind: "storage-bucket", name: SITE, residency: "eu" }, ...(database ? [database] : [])];
  writeFileSync(join(dir, ".hypervibe", "resources.json"), JSON.stringify({ resources }, null, 2));
  return dir;
}

/** The forge in memory, the project's repository seeded, opened as the facade opens a forge. */
function forgeFor(dir, { schedulesApart = false } = {}) {
  const f = memoryForge({ me: "alice" });
  f.seed(REPO);
  if (schedulesApart) f.state.schedulesApart = true;
  return { ...f, fg: { module: f.module, provider: "memoire", displayName: f.module.meta.displayName, projectDir: dir } };
}

/** The key a person filed, as this harness reads it (exportKeyOf), from a vault in memory. */
const filedKey = (key) => ({ item: `STORAGE_EXPORT_${PROJECT.toUpperCase()}`, space: null, read: () => (key ? { ...key } : null) });

/** db.mjs, as a skill calls it, with the doubles handed over. */
async function db(args, { dbm, fg, st, key, dir }) {
  return runCli([...args, "--project-dir", dir], { module: dbm, credential: () => "cle-de-la-base", export_forge: fg, export_storage: st, ...(key !== undefined ? { export_exportKey: key } : {}) });
}

/** What the forge was asked to write, by verb. */
const asked = (f, verb) => f.state.calls.filter((c) => c[0] === verb);
const fileOf = (dir, path) => (existsSync(join(dir, path)) ? readFileSync(join(dir, path), "utf8").replace(/\r\n/g, "\n") : null);
/** The automation, published on the default branch as the folder holds it (what the person does
 *  with git, and the harness never does). */
const publish = (f, dir) => f.seedExport(REPO, { text: fileOf(dir, f.module.exportPath()) });

const dirs = [];
let s3 = null;
try {
  if (MANAGES_DATABASES !== true) {
    // ── A collaborator's harness: the administrator sets the export up ──
    console.log("── Le collaborateur : l'administrateur pose l'export ──");
    const dir = projectFolder();
    dirs.push(dir);
    const { mod } = dbDouble();
    const { fg } = forgeFor(dir);
    for (const verb of ["export-status", "export-setup", "export-run"]) {
      const r = await db([verb, PROJECT], { dbm: mod, fg, st: null, dir });
      check(`${verb} : refusé, en le disant (le collaborateur ne gère aucune base)`, r.code === EXIT.UNSUPPORTED && /administrator/.test(r.out.error) && r.out.procedure === "scripts/db/EXPORT.md#organisation", JSON.stringify(r));
    }
    let thrown = null;
    try {
      storageCredentials.exportKeyOf(PROJECT);
    } catch (e) {
      thrown = e;
    }
    check("... et la clé des exports n'est jamais lue ici (7, comme toute clé qu'un poste de collaborateur ne tient pas : 1.14)", thrown?.code === EXIT.NOT_CONFIGURED && /administrator/.test(thrown.message), String(thrown?.message));
  } else {
    console.log("── Où ce harnais range la clé des exports faite à la main ──");
    {
      const ref = storageCredentials.exportKeyOf(PROJECT, { readVault: () => "", readSpace: () => "" });
      check("l'élément de la clé : un par projet, nommé d'après lui", ref.item === "STORAGE_EXPORT_VITRINE" && storageCredentials.exportKeyItem("ma-vitrine") === "STORAGE_EXPORT_MA_VITRINE", ref.item);
      const where = storageCredentials.KEPT_IN === "vault" && typeof storageCredentials.READS_PROJECT_SPACE === "boolean" ? "space" : "vault";
      check(`... dans ${where === "space" ? "l'espace du projet, au coffre de l'organisation" : "le coffre de la personne"}`, where === "space" ? ref.space === `Projet - ${PROJECT}` : ref.space === null, String(ref.space));
      const reads = [];
      const reader = (...args) => {
        reads.push(args);
        const field = args.at(-1);
        return { access_key_id: "CLE", secret_access_key: "secret", principal: "" }[field] ?? "";
      };
      const got = storageCredentials.exportKeyOf(PROJECT, { readVault: reader, readSpace: reader }).read();
      check("... lue en entier, ses deux moitiés", got?.accessKeyId === "CLE" && got?.secretAccessKey === "secret" && reads.every((a) => a.includes("STORAGE_EXPORT_VITRINE")), JSON.stringify(got));
      check("... et rien quand l'application qu'elle doit nommer manque", storageCredentials.exportKeyOf(PROJECT, { readVault: reader, readSpace: reader }).read({ principal: true }) === null);
      const absent = storageCredentials.exportKeyOf(PROJECT, { readVault: () => { throw Object.assign(new Error("absent"), { code: EXIT.NOT_FOUND }); }, readSpace: () => { throw Object.assign(new Error("absent"), { code: EXIT.NOT_FOUND }); } }).read();
      check("une clé pas encore rangée : rien, jamais une erreur", absent === null);
      let closed = null;
      try {
        storageCredentials.exportKeyOf(PROJECT, { readVault: () => { throw Object.assign(new Error("ferme"), { code: EXIT.LOCKED }); }, readSpace: () => { throw Object.assign(new Error("ferme"), { code: EXIT.LOCKED }); } }).read();
      } catch (e) {
        closed = e;
      }
      check("un coffre fermé : dit comme tel, jamais pris pour une clé absente", closed?.code === EXIT.LOCKED, String(closed?.message));
    }

    console.log("\n── Une base qui garde ses sauvegardes n'en a pas besoin ──");
    {
      const dir = projectFolder();
      dirs.push(dir);
      const { mod } = dbDouble({ exports: false });
      const f = forgeFor(dir);
      const status = await db(["export-status", PROJECT], { dbm: mod, fg: f.fg, st: null, dir });
      check("export-status : pas besoin, et où sont ses sauvegardes", status.code === 0 && status.out.export === "not-needed" && /#backups/.test(status.out.procedure ?? ""), JSON.stringify(status.out));
      const setup = await db(["export-setup", PROJECT], { dbm: mod, fg: f.fg, st: null, dir });
      check("export-setup : refusé (code 6), rien demandé à la forge", setup.code === EXIT.UNSUPPORTED && /#backups/.test(setup.out.procedure ?? "") && asked(f, "setSecret").length === 0, JSON.stringify(setup.out));
    }

    s3 = await startFakeS3({ ...OWN, keys: [BOUNDED, BOUNDED2, WIDE] });
    s3.buckets.set(SITE, new Map([["logo.png", Buffer.from("x")]]));

    console.log("\n── Une clé faite à la main, pas encore rangée ──");
    const dir = projectFolder();
    dirs.push(dir);
    const base = dbDouble();
    const f = forgeFor(dir);
    const store = storageDouble(s3, { byHand: true, projectDir: dir });
    {
      const r = await db(["export-setup", PROJECT], { dbm: base.mod, fg: f.fg, st: store.st, key: filedKey(null), dir });
      check("code 7, avec la marche à suivre du stockage et sa page", r.code === EXIT.NOT_CONFIGURED && r.out.key === "needed" && /#export-key/.test(r.out.procedure ?? "") && r.out.page === "https://stockage.memoire/cles", JSON.stringify(r.out));
      check("... le compartiment des exports fait d'abord (la clé y sera limitée), et dit", s3.buckets.has(EXPORTS) && r.out.bucket === EXPORTS && r.out.changed.some((c) => c.includes(EXPORTS)), JSON.stringify(r.out.changed));
      check("... l'élément du coffre où la ranger, et ses champs, sans aucune valeur", r.out.window?.item === "STORAGE_EXPORT_VITRINE" && r.out.window.fields === "access_key_id:secret,secret_access_key:secret", JSON.stringify(r.out.window));
      check("... rien rangé dans le dépôt, aucune clé de la base faite, aucun fichier écrit", asked(f, "setSecret").length === 0 && base.roles.length === 0 && !existsSync(join(dir, f.module.exportPath())));
    }

    console.log("\n── Une clé qui atteint le site ──");
    {
      const r = await db(["export-setup", PROJECT], { dbm: base.mod, fg: f.fg, st: store.st, key: filedKey(WIDE), dir });
      check("jamais rangée : refusée, en le disant, avec la marche à suivre", r.code === EXIT.ERROR && /reaches a bucket of the site/.test(r.out.error) && /#export-key/.test(r.out.procedure ?? ""), JSON.stringify(r.out));
      check("... rien rangé, aucune clé de la base faite, aucun fichier écrit", asked(f, "setSecret").length === 0 && base.roles.length === 0 && !existsSync(join(dir, f.module.exportPath())));
      check("... et le site intact", [...s3.buckets.get(SITE).keys()].join() === "logo.png");
    }

    console.log("\n── À blanc ──");
    {
      const r = await db(["export-setup", PROJECT, "--dry-run"], { dbm: base.mod, fg: f.fg, st: store.st, key: filedKey(BOUNDED), dir });
      check("ce qui serait fait, sans rien faire", r.code === 0 && r.out.dryRun === true && r.out.would.some((w) => /read-only key/.test(w)) && r.out.would.some((w) => w.includes(f.module.exportPath())), JSON.stringify(r.out));
      check("... rien rangé, aucune clé de la base faite, aucun fichier écrit", asked(f, "setSecret").length === 0 && base.roles.length === 0 && !existsSync(join(dir, f.module.exportPath())));
      const wide = await db(["export-setup", PROJECT, "--dry-run"], { dbm: base.mod, fg: f.fg, st: store.st, key: filedKey(WIDE), dir });
      check("... et le refus que le vrai passage rencontrerait, déjà à blanc", wide.code === EXIT.ERROR && wide.out.key === "refused" && wide.out.reason === "not-bounded", JSON.stringify(wide.out));
    }

    console.log("\n── La pose ──");
    let first;
    {
      first = await db(["export-setup", PROJECT], { dbm: base.mod, fg: f.fg, st: store.st, key: filedKey(BOUNDED), dir });
      check("en place : les deux clés rangées", first.code === 0 && first.out.ok === true && first.out.storageKey === "filed" && first.out.databaseKey === "made", JSON.stringify(first.out));
      const set = asked(f, "setSecret").map((c) => c[2]);
      check("... les six secrets du dépôt, et aucun autre", SECRETS.every((n) => set.includes(n)) && set.every((n) => SECRETS.includes(n)), set.join(","));
      check("... aucune valeur dans la réponse", !JSON.stringify(first.out).includes("secret-export-1") && !JSON.stringify(first.out).includes("mdp-hv_export"));
      const order = f.state.calls.map((c) => c[0]);
      check("... les clés avant tout fichier, relues par leur nom", order.lastIndexOf("setSecret") < order.lastIndexOf("secretNames"), order.join(","));
      const scripts = f.module.meta.ciLayout.scripts;
      const carried = ["db-export.mjs", "pg-wire.mjs", "dump-core.mjs", "s3.mjs", "ci-context.mjs", EXPORT.authorityFile];
      check("... le script et ce qu'il emporte, dans le dossier des scripts de la forge", carried.every((n) => existsSync(join(dir, scripts, n))), carried.filter((n) => !existsSync(join(dir, scripts, n))).join(","));
      check("... l'autorité de la base posée à côté", fileOf(dir, `${scripts}/${EXPORT.authorityFile}`) === AUTHORITY);
      const auto = fileOf(dir, f.module.exportPath());
      check("... puis l'automatisme, marqué du harnais, qui lance le script avec ses six secrets", untouchedShipped(auto) && f.module.readExport(auto)?.script === EXPORT.script && SECRETS.every((n) => f.module.readExport(auto).env.includes(n)), auto);
      check("... le lundi à 3 h par défaut", f.module.readExport(auto)?.schedule === EXPORT.schedule);
      check("le harnais ne publie pas : il le dit, et rien n'est lancé", first.out.published === false && /publish/.test(first.out.then ?? "") && asked(f, "runExport").length === 0, JSON.stringify(first.out));
      check("... aucun fichier envoyé à la forge", asked(f, "putFile").length === 0 && asked(f, "writeFiles").length === 0);
      check("... ce qu'il y a à envoyer est dit", first.out.commit.includes(f.module.exportPath()), JSON.stringify(first.out.commit));
    }

    console.log("\n── Publié, puis la même commande ──");
    {
      publish(f, dir);
      f.state.calls.length = 0;
      const r = await db(["export-setup", PROJECT], { dbm: base.mod, fg: f.fg, st: store.st, key: filedKey(BOUNDED), dir });
      check("publié tel qu'écrit : la planification armée, un export lancé et suivi jusqu'au bout", r.code === 0 && r.out.published === true && asked(f, "armSchedule").length === 1 && asked(f, "runExport").length === 1 && r.out.firstRun?.ok === true, JSON.stringify(r.out));
      check("... la clé de la base gardée (le dépôt la tient, elle n'est jamais relue)", r.out.databaseKey === "kept" && base.roles.length === 1 && !asked(f, "setSecret").some((c) => c[2] === EXPORT.env.url), JSON.stringify(r.out));
      check("... aucun fichier réécrit", r.out.commit.length === 0, JSON.stringify(r.out.commit));
    }

    console.log("\n── Ce qui est en place, lu sans rien changer ──");
    {
      s3.buckets.get(EXPORTS).set("exports/2026-10-12/_summary.json", Buffer.from("{}"));
      s3.buckets.get(EXPORTS).set("exports/2026-10-05/_summary.json", Buffer.from("{}"));
      f.state.calls.length = 0;
      const r = await db(["export-status", PROJECT], { dbm: base.mod, fg: f.fg, st: store.st, dir });
      check("en place : son dépôt, sa planification, ses six secrets", r.code === 0 && r.out.export === "set" && r.out.repository === REPO && r.out.schedule === EXPORT.schedule && r.out.secrets.missing.length === 0, JSON.stringify(r.out));
      check("... ses fichiers à jour, le compartiment et les exports qu'il garde", r.out.files.every((x) => x.state === "current" || x.path.endsWith(EXPORT.authorityFile)) && r.out.bucket?.exists === true && r.out.exports?.count === 2 && r.out.exports.newest === "2026-10-12", JSON.stringify(r.out));
      check("... sans rien écrire nulle part", asked(f, "setSecret").length === 0 && asked(f, "armSchedule").length === 0 && asked(f, "runExport").length === 0);
    }

    console.log("\n── Un automatisme modifié par la personne ──");
    {
      const path = join(dir, f.module.exportPath());
      const edited = `${readFileSync(path, "utf8")}\n# ma note\n`;
      writeFileSync(path, edited);
      let r = await db(["export-setup", PROJECT], { dbm: base.mod, fg: f.fg, st: store.st, key: filedKey(BOUNDED), dir });
      check("gardé, et dit", r.code === 0 && r.out.customised.includes(f.module.exportPath()) && readFileSync(path, "utf8") === edited, JSON.stringify(r.out.customised));
      r = await db(["export-setup", PROJECT, "--replace-customised"], { dbm: base.mod, fg: f.fg, st: store.st, key: filedKey(BOUNDED), dir });
      check("... remplacé sur la parole de la personne seulement", r.code === 0 && !readFileSync(path, "utf8").includes("# ma note"), JSON.stringify(r.out.files));
    }

    console.log("\n── L'export à la main ──");
    {
      f.state.calls.length = 0;
      const r = await db(["export-run", PROJECT], { dbm: base.mod, fg: f.fg, st: store.st, dir });
      check("un export maintenant, suivi jusqu'au bout", r.code === 0 && r.out.started === true && r.out.ok === true && asked(f, "runExport").length === 1 && asked(f, "waitRun").length === 1, JSON.stringify(r.out));
      f.state.conclusion = "failure";
      const failed = await db(["export-run", PROJECT], { dbm: base.mod, fg: f.fg, st: store.st, dir });
      f.state.conclusion = undefined;
      check("... un export qui échoue est dit en échec, jamais réussi", failed.code === 0 && failed.out.ok === false, JSON.stringify(failed.out));
    }

    console.log("\n── Une clé de la base renouvelée ──");
    {
      f.state.calls.length = 0;
      base.calls.length = 0;
      // What the repository held when the old keys went: the new connection, already filed.
      let heldThen = null;
      const remove = base.mod.removeExportAccess;
      base.mod.removeExportAccess = async (...a) => {
        heldThen = asked(f, "setSecret").some((c) => c[2] === EXPORT.env.url);
        return remove(...a);
      };
      const r = await db(["export-setup", PROJECT, "--rotate-key"], { dbm: base.mod, fg: f.fg, st: store.st, key: filedKey(BOUNDED), dir });
      base.mod.removeExportAccess = remove;
      check("une nouvelle à côté, rangée, puis les anciennes retirées", r.code === 0 && r.out.databaseKey === "rotated" && base.roles.length === 1 && base.roles[0] === "hv_export_2" && base.calls.some((c) => c[0] === "removeExportAccess" && c[1].oldKeysOnly === true), JSON.stringify(r.out));
      check("... retirées seulement après que le dépôt a la nouvelle", heldThen === true, String(heldThen));
    }

    console.log("\n── Un refus de la forge en rangeant ──");
    {
      const d2 = projectFolder();
      dirs.push(d2);
      const b2 = dbDouble();
      const f2 = forgeFor(d2);
      const st2 = storageDouble(s3, { byHand: true, projectDir: d2 });
      f2.state.failOn = "setSecret";
      const r = await db(["export-setup", PROJECT], { dbm: b2.mod, fg: f2.fg, st: st2.st, key: filedKey(BOUNDED), dir: d2 });
      check("la clé de la base faite par cet appel est reprise, aucun fichier écrit", r.code !== 0 && b2.roles.length === 0 && b2.calls.some((c) => c[0] === "takeBack") && !existsSync(join(d2, f2.module.exportPath())), JSON.stringify(r.out));
    }

    console.log("\n── Un stockage qui fait ses clés, montrées une seule fois ──");
    {
      const d3 = projectFolder();
      dirs.push(d3);
      const b3 = dbDouble();
      const f3 = forgeFor(d3, { schedulesApart: true });
      const st3 = storageDouble(s3, { byHand: false, projectDir: d3 });
      let r = await db(["export-setup", PROJECT], { dbm: b3.mod, fg: f3.fg, st: st3.st, dir: d3 });
      check("une clé faite, vérifiée, rangée", r.code === 0 && r.out.storageKey === "made" && st3.made.length === 1, JSON.stringify(r.out));
      // The repository loses the storage's secrets: the key in place is never read again, a new one is made.
      for (const n of [EXPORT.env.accessKeyId, EXPORT.env.secretAccessKey]) await f3.module.deleteSecret(REPO, n);
      r = await db(["export-setup", PROJECT], { dbm: b3.mod, fg: f3.fg, st: st3.st, dir: d3 });
      check("... une clé en place que le dépôt ne tient plus : une nouvelle à côté, puis l'ancienne retirée", r.code === 0 && r.out.storageKey === "rotated" && st3.made.length === 1 && st3.made[0] === BOUNDED2.accessKeyId && st3.calls.some((c) => c[0] === "removeExportPlace" && c[1].oldKeysOnly === true), JSON.stringify(r.out));
      publish(f3, d3);
      r = await db(["export-setup", PROJECT], { dbm: b3.mod, fg: f3.fg, st: st3.st, dir: d3 });
      check("... là où la forge garde la planification à part : armée une fois publiée", r.code === 0 && r.out.armed === true && asked(f3, "armSchedule").length === 1, JSON.stringify(r.out));
    }

    console.log("\n── Seule sauvegarde, ou copie gardée hors du fournisseur ──");
    {
      const MB = 1024 * 1024;
      const scene = (o) => {
        const d = projectFolder();
        dirs.push(d);
        const b = dbDouble(o);
        return { d, b, f: forgeFor(d), st: storageDouble(s3, { byHand: false, projectDir: d }) };
      };
      const only = scene({});
      let r = await db(["export-setup", PROJECT, "--dry-run"], { dbm: only.b.mod, fg: only.f.fg, st: only.st.st, dir: only.d });
      check("une base dont le fournisseur ne garde rien : l'export est sa seule sauvegarde, et c'est dit", r.code === 0 && r.out.serves === "only-backup" && r.out.backups === undefined && r.out.volume === undefined, JSON.stringify(r.out));
      check("... sans plafond de trafic sortant déclaré, la base n'est pas pesée", !only.b.calls.some((c) => c[0] === "exportAccess" && c[1].inspect === true && only.b.calls.indexOf(c) < only.b.calls.findIndex((x) => x[0] === "findDatabase")), JSON.stringify(only.b.calls));

      const extra = scene({ ownBackups: true, egressGB: 5, sizeBytes: 100 * MB });
      let st = await db(["export-status", PROJECT], { dbm: extra.b.mod, fg: extra.f.fg, st: extra.st.st, dir: extra.d });
      check("une base dont le fournisseur garde ses copies : l'export absent est un choix, dit comme une copie en plus, avec où sont celles du fournisseur", st.code === 0 && st.out.export === "absent" && st.out.serves === "outside-copy" && /#backups$/.test(st.out.backups ?? ""), JSON.stringify(st.out));
      r = await db(["export-setup", PROJECT, "--dry-run"], { dbm: extra.b.mod, fg: extra.f.fg, st: extra.st.st, dir: extra.d });
      check("une base légère : chaque semaine, et ce qu'un export peut faire sortir est dit (le pire cas, toutes les tables lues)", r.code === 0 && r.out.serves === "outside-copy" && r.out.schedule === EXPORT.schedule && r.out.volume?.sizeBytes === 100 * MB && r.out.volume.monthly === false && Math.abs(r.out.volume.share - 0.085) < 0.002, JSON.stringify(r.out));

      const heavy = scene({ ownBackups: true, egressGB: 5, sizeBytes: 400 * MB });
      r = await db(["export-setup", PROJECT, "--dry-run"], { dbm: heavy.b.mod, fg: heavy.f.fg, st: heavy.st.st, dir: heavy.d });
      check("une base assez lourde pour qu'un export par semaine dépasse un cinquième du trafic sortant du mois : une fois par mois", r.code === 0 && r.out.schedule === EXPORT.monthlySchedule && r.out.volume?.monthly === true && r.out.volume.share > EXPORT.egressShare, JSON.stringify(r.out));
      r = await db(["export-setup", PROJECT, "--dry-run", "--schedule", "0 4 * * 2"], { dbm: heavy.b.mod, fg: heavy.f.fg, st: heavy.st.st, dir: heavy.d });
      check("... sauf si la personne choisit sa planification : la sienne, sans rien peser", r.code === 0 && r.out.schedule === "0 4 * * 2" && r.out.volume === undefined, JSON.stringify(r.out));
      r = await db(["export-setup", PROJECT], { dbm: heavy.b.mod, fg: heavy.f.fg, st: heavy.st.st, dir: heavy.d });
      const written = fileOf(heavy.d, heavy.f.module.exportPath()) ?? "";
      check("... posée pour de bon : l'automatisme écrit porte la planification du mois", r.code === 0 && r.out.schedule === EXPORT.monthlySchedule && heavy.f.module.readExport(written)?.schedule === EXPORT.monthlySchedule, JSON.stringify(r.out));
      publish(heavy.f, heavy.d);
      r = await db(["export-setup", PROJECT], { dbm: heavy.b.mod, fg: heavy.f.fg, st: heavy.st.st, dir: heavy.d });
      check("... et une fois en place, la planification du mois reste (elle n'est pas repesée ni ramenée à la semaine)", r.code === 0 && r.out.schedule === EXPORT.monthlySchedule && r.out.volume === undefined, JSON.stringify(r.out));
      st = await db(["export-status", PROJECT], { dbm: heavy.b.mod, fg: heavy.f.fg, st: heavy.st.st, dir: heavy.d });
      check("... son état : en place, copie hors du fournisseur, une fois par mois", st.code === 0 && st.out.export === "set" && st.out.serves === "outside-copy" && st.out.schedule === EXPORT.monthlySchedule, JSON.stringify(st.out));

      // The regression this guards (10/12/2026): a project created by an administrator has no clone
      // at hand, and the silent backup step read "the export could not be read" as a failure.
      const stray = projectFolder({ database: null });
      dirs.push(stray);
      const elsewhere = dbDouble({ ownBackups: true });
      const fe = forgeFor(stray);
      st = await db(["export-status", PROJECT], { dbm: elsewhere.mod, fg: fe.fg, st: storageDouble(s3, { byHand: false, projectDir: stray }).st, dir: stray });
      check("un dossier qui n'est pas celui du projet : l'export est inconnu, et il dit quand même qu'il n'est qu'une copie en plus (la sauvegarde de l'horloge ne s'arrête pas dessus)", st.code === 0 && st.out.export === "unknown" && st.out.reason === "not-the-project" && st.out.serves === "outside-copy" && /#backups$/.test(st.out.backups ?? ""), JSON.stringify(st.out));
      const broken = { module: { meta: { displayName: "Forge sans export" } }, provider: "sans-export", displayName: "Forge sans export", projectDir: stray };
      st = await db(["export-status", PROJECT], { dbm: elsewhere.mod, fg: broken, st: storageDouble(s3, { byHand: false, projectDir: stray }).st, dir: stray });
      check("une forge qui ne porte pas l'export : dit, avec la même précision", st.code === 0 && st.out.export === "unsupported" && st.out.serves === "outside-copy", JSON.stringify(st.out));
      const failing = { ...fe.fg, module: { ...fe.fg.module, status: async () => ({ signedIn: true }), exportAutomation: async () => { throw new Error("la forge est en panne"); } } };
      const mine = projectFolder();
      dirs.push(mine);
      st = await db(["export-status", PROJECT], { dbm: elsewhere.mod, fg: { ...failing, projectDir: mine }, st: storageDouble(s3, { byHand: false, projectDir: mine }).st, dir: mine });
      check("une forge en panne : inconnu, jamais une erreur qui arrête l'appelant", st.code === 0 && st.out.export === "unknown" && st.out.serves === "outside-copy", JSON.stringify(st.out));
      const onlyOne = dbDouble({});
      st = await db(["export-status", PROJECT], { dbm: onlyOne.mod, fg: fe.fg, st: storageDouble(s3, { byHand: false, projectDir: stray }).st, dir: stray });
      check("... et pour une base dont l'export est la seule sauvegarde : inconnu aussi, dit comme sa seule sauvegarde", st.code === 0 && st.out.export === "unknown" && st.out.serves === "only-backup", JSON.stringify(st.out));

      const mute = scene({ ownBackups: true, egressGB: 5, sizeBytes: null });
      r = await db(["export-setup", PROJECT, "--dry-run"], { dbm: mute.b.mod, fg: mute.f.fg, st: mute.st.st, dir: mute.d });
      check("une base qui ne dit pas son poids : chaque semaine, et aucun chiffre inventé", r.code === 0 && r.out.schedule === EXPORT.schedule && r.out.volume === undefined, JSON.stringify(r.out));
    }

    console.log("\n── Une clé que le stockage a faite trop large ──");
    {
      const d6 = projectFolder();
      dirs.push(d6);
      const b6 = dbDouble();
      const f6 = forgeFor(d6);
      const st6 = storageDouble(s3, { byHand: false, projectDir: d6, keys: [WIDE] });
      const r = await db(["export-setup", PROJECT], { dbm: b6.mod, fg: f6.fg, st: st6.st, dir: d6 });
      check("jamais rangée, et reprise : la clé que cet appel a faite ne reste pas", r.code === EXIT.ERROR && /reaches a bucket of the site/.test(r.out.error) && st6.made.length === 0 && st6.calls.some((c) => c[0] === "takeBack"), JSON.stringify(r.out));
      check("... rien rangé, aucune clé de la base faite", asked(f6, "setSecret").length === 0 && b6.roles.length === 0);
    }

    console.log("\n── Une clé de la base en place, que le dépôt ne tient pas ──");
    {
      const d7 = projectFolder();
      dirs.push(d7);
      const b7 = dbDouble();
      await b7.mod.exportAccess(await b7.mod.findDatabase(PROJECT));
      const f7 = forgeFor(d7);
      const st7 = storageDouble(s3, { byHand: true, projectDir: d7 });
      const r = await db(["export-setup", PROJECT], { dbm: b7.mod, fg: f7.fg, st: st7.st, key: filedKey(BOUNDED), dir: d7 });
      check("jamais relue : une nouvelle à côté, rangée, puis l'ancienne retirée", r.code === 0 && asked(f7, "setSecret").some((c) => c[2] === EXPORT.env.url) && b7.roles.join() === "hv_export_2" && b7.calls.some((c) => c[0] === "removeExportAccess"), JSON.stringify({ out: r.out, roles: b7.roles }));
    }

    console.log("\n── Revue finale 2.5 : le dossier doit être celui du projet ──");
    {
      // The clone of ANOTHER project: its manifest declares another database.
      const other = projectFolder({ database: { kind: "db-database", id: "base-2", name: "autre" } });
      dirs.push(other);
      const bo = dbDouble();
      const fo = forgeFor(other);
      const sto = storageDouble(s3, { byHand: true, projectDir: other });
      const setup = await db(["export-setup", PROJECT], { dbm: bo.mod, fg: fo.fg, st: sto.st, key: filedKey(BOUNDED), dir: other });
      check("le clone d'un autre projet : refusé (1), avant que rien ne soit fait, rangé ou écrit", setup.code === EXIT.ERROR && setup.out.reason === "another-project" && /another project's/.test(setup.out.error) && asked(fo, "setSecret").length === 0 && bo.roles.length === 0 && !existsSync(join(other, fo.module.exportPath())) && !sto.calls.some((c) => c[0] === "exportPlace"), JSON.stringify(setup.out));
      fo.seedExport(REPO);
      const st1 = await db(["export-status", PROJECT], { dbm: bo.mod, fg: fo.fg, st: sto.st, dir: other });
      check("... et son état n'est jamais lu comme celui de ce projet : inconnu, avec la raison", st1.code === 0 && st1.out.export === "unknown" && st1.out.reason === "another-project", JSON.stringify(st1.out));
      const run = await db(["export-run", PROJECT], { dbm: bo.mod, fg: fo.fg, st: sto.st, dir: other });
      check("... ni son export lancé", run.code === EXIT.ERROR && run.out.reason === "another-project" && asked(fo, "runExport").length === 0, JSON.stringify(run.out));
      // A folder that names no database at all: not taken for the project's either.
      const bare = projectFolder({ database: null });
      dirs.push(bare);
      const fb = forgeFor(bare);
      const st2 = await db(["export-status", PROJECT], { dbm: bo.mod, fg: fb.fg, st: storageDouble(s3, { byHand: true, projectDir: bare }).st, dir: bare });
      check("un dossier qui ne nomme aucune base : inconnu (not-the-project), jamais « en place » ni « absent »", st2.code === 0 && st2.out.export === "unknown" && st2.out.reason === "not-the-project", JSON.stringify(st2.out));
      // A folder that pushes to no repository: the export could not be designated, never "absent".
      const lone = projectFolder({ repository: false });
      dirs.push(lone);
      const st3 = await db(["export-status", PROJECT], { dbm: bo.mod, fg: forgeFor(lone).fg, st: storageDouble(s3, { byHand: true, projectDir: lone }).st, dir: lone });
      check("un dossier sans dépôt : inconnu (no-repository), jamais « absent »", st3.code === 0 && st3.out.export === "unknown" && st3.out.reason === "no-repository", JSON.stringify(st3.out));
    }

    console.log("\n── Ce qui n'est pas un export ──");
    {
      const d4 = projectFolder();
      dirs.push(d4);
      const b4 = dbDouble();
      const f4 = forgeFor(d4);
      const st4 = storageDouble(s3, { byHand: true, projectDir: d4 });
      f4.seedExport(REPO, { text: "# un automatisme écrit à la main\n" });
      const r = await db(["export-setup", PROJECT], { dbm: b4.mod, fg: f4.fg, st: st4.st, key: filedKey(BOUNDED), dir: d4 });
      check("jamais remplacé en silence : dit, et rien changé", r.code === EXIT.ERROR && /not an export's automation/.test(r.out.error) && asked(f4, "setSecret").length === 0 && b4.roles.length === 0, JSON.stringify(r.out));
    }

    console.log("\n── Une forge qu'on ne peut pas utiliser ──");
    {
      const d5 = projectFolder();
      dirs.push(d5);
      const b5 = dbDouble();
      const f5 = forgeFor(d5);
      const st5 = storageDouble(s3, { byHand: true, projectDir: d5 });
      f5.state.me = null;
      let r = await db(["export-setup", PROJECT], { dbm: b5.mod, fg: f5.fg, st: st5.st, key: filedKey(BOUNDED), dir: d5 });
      check("personne de connecté : code 7, rien changé", r.code === EXIT.NOT_CONFIGURED && /#forge/.test(r.out.procedure ?? "") && b5.roles.length === 0, JSON.stringify(r.out));
      f5.state.me = "alice";
      f5.state.readable = false;
      r = await db(["export-status", PROJECT], { dbm: b5.mod, fg: f5.fg, st: st5.st, dir: d5 });
      check("une forge injoignable : inconnu, jamais « absent »", r.code === 0 && r.out.export === "unknown", JSON.stringify(r.out));
    }
  }
} finally {
  if (s3) await s3.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
}

// ── What the skills make of it (6c-4): /add-backup-db asks for the export before anything about the
// clock, offers it, files its key through the masked window; /add-db relays it; the module's rule
// says it. Read in each harness that carries them. ──
{
  const ROOT = join(SCRIPTS, "..");
  const read = (...p) => (existsSync(join(ROOT, ...p)) ? readFileSync(join(ROOT, ...p), "utf8").replace(/\r\n/g, "\n") : null);
  const backup = read("skills", "add-backup-db", "SKILL.md");
  if (backup !== null) {
    console.log("\n── /add-backup-db ──");
    // The first command block that asks the clock anything, against the one that asks for the export.
    const status = backup.search(/```bash\n(?:HYPERVIBE_STACK_ID="\$PILE" )?node "\$\{CLAUDE_SKILL_DIR\}\/\.\.\/\.\.\/scripts\/db\/db\.mjs" export-status/);
    const clock = backup.search(/```bash\nCLOCK="\$\{CLAUDE_SKILL_DIR\}\/\.\.\/\.\.\/scripts\/clock\/clock\.mjs"\n(?:HYPERVIBE_STACK_ID="\$PILE" )?node "\$CLOCK" /);
    check("l'export est demandé avant tout ce qui touche à l'horloge", status > 0 && clock > status, `export ${status}, horloge ${clock}`);
    check("... en place : un statut à lui pour l'appelant (ok:forge-export)", /STATUS:ok:forge-export/.test(backup) && /export: "set"` with an empty `problems`[^\n]*STATUS:ok:forge-export/.test(backup));
    const blank = backup.search(/export-setup "<[A-Z_]+>" --dry-run/);
    const real = backup.search(/export-setup "<[A-Z_]+>"(?: --project-dir "<[^"\n]+>")?\n/);
    check("... chaque commande de l'export dit le dossier du projet, que l'export compare au projet nommé (revue finale 2.5)", /export-status "<[A-Z_]+>" --project-dir "<[^"\n]+>"/.test(backup) && /export-setup "<[A-Z_]+>" --dry-run --project-dir "<[^"\n]+>"/.test(backup) && /export-setup "<[A-Z_]+>" --project-dir "<[^"\n]+>"\n/.test(backup) && /another-project/.test(backup));
    check("... posé seulement sur un oui, après un essai à blanc", blank > 0 && real > blank && /AskUserQuestion/.test(backup.slice(blank, real)), `${blank} ${real}`);
    check("... la clé faite à la main rangée par la fenêtre masquée, jamais par la conversation", /launch\.mjs" add --lang <LANG> --name "<window\.item>" --service "<window\.service>" --fields "<window\.fields>"/.test(backup));
    check("... les fichiers envoyés nommés un par un, jamais tout le dossier", /git add <each path of commit>/.test(backup) && /never `git add -A`/.test(backup));
    // Décision 14 (R3, C3) : par le tube, la copie personnelle retirée une fois la clé rangée.
    if (storageCredentials.READS_PROJECT_SPACE === true) check("... et passée par le tube dans l'espace du projet, chez l'administrateur, la copie personnelle retirée une fois rangée (décision 14)", /secret-pipe\.mjs" --json --vault "<window\.item>" --fields "<window\.fields>" \| node "[^"\n]*org\.mjs" put-secret "<window\.space>" "<window\.item>" --stdin && node "[^"\n]*vault\.mjs" delete "<window\.item>"/.test(backup) && !/move-secret/.test(backup));
  }
  const addDb = read("skills", "add-db", "SKILL.md");
  if (addDb !== null && backup !== null) {
    check("/add-db relaie l'export en place, et le propose quand le fournisseur ne garde rien", /`ok:forge-export`/.test(addDb) && /\/add-backup-db` (?:sets up a weekly copy|met en place la copie de la semaine)/.test(addDb));
  }
  const supabase = read("scripts", "db", "providers", "supabase", "index.mjs");
  if (supabase !== null) check("la règle du module dit la copie de la semaine, et /save-project sans elle", /copie chaque semaine quand \/add-backup-db l'a mise en place/.test(supabase) && /sans elle, l'export du harnais \(\/save-project\)/.test(supabase));
}

console.log(`\n${checks - failures}/${checks} checks`);
if (failures) process.exit(1);
