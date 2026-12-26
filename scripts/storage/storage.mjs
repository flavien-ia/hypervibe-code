#!/usr/bin/env node
// storage.mjs - The storage facade: a project's object storage, whichever provider keeps it.
//
// Two planes (scripts/storage/contract.mjs). The MANAGEMENT plane is the storage module
// chosen for the project (scripts/stack/resolve.mjs, capability "storage"), configured
// here with the credential the module declares and that this harness finds where it keeps
// it (credentials.mjs: the vault, or for a collaborator the project's own files). The DATA
// plane is the neutral S3 client (s3.mjs), with the project's own settings and keys, read
// from its environment under the names it uses (neutral, or the older ones).
//
// Skills and scripts never name a provider: they call this file.
//
//   node storage.mjs providers                              the storage modules this harness ships
//   node storage.mjs use <provider> [--preset <p>] --project-dir <d>
//                             the provider of THIS project, written to its .hypervibe/stack.json
//                             (a preset only: an endpoint belongs in the machine's manifest)
//   node storage.mjs backups [--set <provider> [--preset <p>] [--residency <r>] | --reset] [--project-dir <d>]
//                                                           where the project's backups go (its own storage
//                                                           unless its stack manifest names another: backups.mjs)
//   node storage.mjs status        [--project-dir <d>]      provider, account, storage enabled or not
//   node storage.mjs residencies   [--project-dir <d>]      where this provider can keep a bucket
//   node storage.mjs list          [--residency <r>]        every bucket of the account
//   node storage.mjs create   <bucket> --residency <r> [--twin] [--project-dir <d>]   also recorded in the project's manifest
//   node storage.mjs env      <bucket> --residency <r> [--project-dir <d>]   the non-secret variables to push, under the project's names
//   node storage.mjs env-names                         [--project-dir <d>]   the names of the project's storage variables
//   node storage.mjs public   <bucket> --residency <r> --on|--off
//   node storage.mjs cors     <bucket> --residency <r> --origins <a,b> [--methods GET,PUT]
//   node storage.mjs credentials <bucket> --residency <r> [--project-dir <d>]  bucket-scoped keys, or the procedure (code 6)
//   node storage.mjs grant    <bucket> --residency <r> --principal <application ID>
//   node storage.mjs revoke   <bucket> --residency <r> --principal <application ID>
//                             a project's own key named in (or removed from) the access policy of
//                             its bucket, where the provider scopes keys that way; elsewhere the
//                             procedure (code 6)
//   node storage.mjs check                             [--project-dir <d>]   the project's keys reach its bucket
//   node storage.mjs csp      [--project-dir <d>] [--web-dir <d>]   the addresses of the project's files
//                             (read from its variables) let through by the site's Content-Security-Policy
//   node storage.mjs access        <project>                an organisation's side: what exists at the
//                             provider for this project (its scope, its key bearers), never a secret.
//                             Creating them returns secrets, so it is NOT a command: an
//                             administrator's script calls projectAccess() and files them itself.
//   node storage.mjs remove-access <project> --confirm <project> [--old-keys]
//                             the project's keys, bearers and scope removed (its buckets first,
//                             with destroy); --old-keys after a rotation: all but each newest
//   node storage.mjs inventory --project <name>        [--project-dir <d>] [--manifest <file|none>]
//   node storage.mjs snapshot  --project <name> --out-dir <dir> [--project-dir <d>] [--manifest <file|none>]
//   node storage.mjs destroy  <bucket> --residency <r> --confirm <bucket> --backed-up yes|refused
//                             [--project-dir <d>] [--manifest <file|none>]
//   node storage.mjs quotas | rules --residency <r>
//   node storage.mjs subprocessor --residency <r> [--apply] [--project-dir <d>]
//                             the provider's privacy registry entry, worded for the residency;
//                             --apply writes it into the project's registry
//
// --project-space <space>: an administrator acts on ONE project with that project's own
// management access, read from its space of the organisation's vault (where the provider
// bounds each project's access, the organisation's key does not reach a project's buckets).
//
// --manifest: the project's manifest when the project is not the folder the command runs
// in (an administrator reads it from the repository); `none` says the project has none.
// Either way, the folder's own manifest AND environment are then left alone: they may
// be another project's, and its bucket would pass for this one's.
//
// Every command prints ONE JSON object on stdout. Exit codes: scripts/stack/contract.mjs
// (0 ok, 1 error, 2 vault closed, 3 session expired, 4 absent, 6 not supported by this
// provider, with its `procedure`, 7 not set up).

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve as resolvePath, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, ProviderError, unsupported } from "../stack/contract.mjs";
import { applyEntry } from "../privacy/apply-entry.mjs";
import { ACCESS_ENV } from "./contract.mjs";
import { loadModule, projectStackFile, resolveProvider } from "../stack/resolve.mjs";
import { settledFor } from "../stack/settled.mjs";
import { everyModule, refuseOwn, sheetIn } from "../stack/modules.mjs";
import { ENV, LEGACY_ENV, defaultBucket, exportBucket, storageFromEnv } from "./contract.mjs";
import * as credentials from "./credentials.mjs";

const { managementCredential } = credentials;
import { readProjectEnv } from "./project-env.mjs";
import { s3Client } from "./s3.mjs";
import { manifestExistant } from "../manifest/locate.mjs";
import { tokenMatches } from "../_match.mjs";
import { addCspSources } from "../host/csp.mjs";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The storage of one project: its module, configured, and its environment.
 *  `module`, `options`, `source`, `credential`, `fetchImpl`: recettes only, in-process
 *  (never a command line). The module is told where its options come from: a project's
 *  manifest arrives with a clone, and a module may refuse there what it accepts from the
 *  machine's (an endpoint, for instance). */
export async function openStorage({ projectDir = process.cwd(), module, options, source, credential, fetchImpl, space, eager = false } = {}) {
  const dir = resolvePath(projectDir);
  // A project's own access, read from its space of the organisation's vault: only a harness
  // that holds that vault knows how. Elsewhere the option is refused, never ignored (the
  // organisation's or the person's own key would answer in its place, on the wrong buckets).
  if (space && !credential && credentials.READS_PROJECT_SPACE !== true) {
    throw new ProviderError(EXIT.ERROR, "--project-space is for an organisation's administrator: this harness does not read a project's space.");
  }
  const resolved = module
    ? { provider: module.meta.provider, source: source ?? "injected", options: options ?? {}, module }
    : await loadModule("storage", { projectDir: dir });
  const mod = resolved.module;
  const env = readProjectEnv(dir);
  // A module whose account depends on its options (one per preset) says which credential.
  const secret = typeof mod.secretFor === "function" ? mod.secretFor(resolved.options ?? {}) : mod.meta.secret;
  const read = credential ?? managementCredential(secret, { projectDir: dir, space });
  // `eager`: read the credential NOW rather than when a verb first needs it. Reading the vault
  // is synchronous and slow (seconds a field), and a synchronous read stops the whole process:
  // the timers of the requests already in flight keep running and expire during it. A script
  // that runs several services in parallel therefore opens with `eager`, before anything has
  // left (seen on 20/09/2026: four services out of six came out "too slow"). A closed vault or
  // a missing key then throws HERE, with its code, before any request.
  if (eager) read();
  mod.configure({
    credential: read,
    options: resolved.options ?? {},
    source: resolved.source,
    projectEnv: env,
    fetchImpl,
  });
  return { provider: resolved.provider, displayName: mod.meta.displayName, source: resolved.source, dir: resolved.dir ?? null, module: mod, projectDir: dir, env, fetchImpl, secretItem: secret?.item ?? null };
}

// ── the project's manifest ──────────────────────────────────────────────────
/** The buckets the project's manifest declares. `state`: read, absent, unreadable. */
export function manifestBuckets(st, file = manifestExistant(st.projectDir)) {
  if (!file || file === "none") return { state: "absent", buckets: [] };
  let m;
  try {
    m = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { state: "unreadable", buckets: [], file };
  }
  const own = st.module.meta.manifest ?? {};
  const kinds = new Set(["storage-bucket", ...(own.kinds ?? [])]);
  const buckets = (m.resources || [])
    .filter((r) => kinds.has(r.kind) && r.name && (r.kind !== "storage-bucket" || !r.provider || r.provider === st.provider))
    .map((r) => ({
      name: r.name,
      residency: r.kind === "storage-bucket" ? r.residency ?? null : own.residencyOf?.(r) ?? null,
      shared: Boolean(r.shared),
    }));
  return { state: "read", buckets, file };
}

function recordOf(st, bucket) {
  return st.module.meta.manifest?.record?.(bucket) ?? { kind: "storage-bucket", fields: { provider: st.provider, residency: bucket.residency } };
}

function manifestCall(st, verb, bucket) {
  const { kind, fields } = recordOf(st, bucket);
  const args = [join(SCRIPTS, "manifest", "manifest.mjs"), verb, "--project-dir", st.projectDir, "--kind", kind, "--name", bucket.name];
  for (const [k, v] of Object.entries(fields)) args.push("--field", `${k}=${v}`);
  if (verb === "add") args.push("--added-by", "storage");
  const r = spawnSync(process.execPath, args, { encoding: "utf8", windowsHide: true });
  if (r.status === 0) return verb === "add" ? "recorded" : "removed";
  return `${verb === "add" ? "not recorded" : "not removed"} (${(r.stdout || r.stderr || "").trim().slice(0, 200)})`;
}

// ── which buckets are the project's ─────────────────────────────────────────
/** A bucket is the project's when the manifest declares it, when the project's environment
 *  names it, or when it carries the name /add-storage gives. The bucket of the project's weekly
 *  exports (the name export-setup gives) is the project's too, and said APART (`exports`): it holds
 *  copies of its database, kept beside it like a backup, never the site's files; it used to fall
 *  among the names that only resemble the project's, as another project's (revue finale, 2.4). A
 *  bucket whose name only CONTAINS the project's belongs to another project until proven otherwise:
 *  `similar`, never counted, never destroyed. A bucket the manifest declares shared: `excluded`. */
export function classifyBuckets(project, found, { declared = [], shared = [], envBucket = null } = {}) {
  const p = String(project || "").toLowerCase();
  const sharedNames = new Set(shared.map((n) => String(n).toLowerCase()));
  const owned = [];
  const similar = [];
  const excluded = [];
  const exports = [];
  for (const b of found) {
    const name = String(b.name || "").toLowerCase();
    if (sharedNames.has(name)) {
      excluded.push({ ...b, why: "declared shared in the project's manifest: never touched from here" });
      continue;
    }
    if (p && name === exportBucket(p)) {
      exports.push({ ...b, why: "the name export-setup gives: the weekly exports of the project's database", purpose: "exports" });
      continue;
    }
    const isDeclared = declared.some((d) => String(d.name).toLowerCase() === name && (!d.residency || d.residency === b.residency));
    const why = isDeclared ? "declared in the project's manifest"
      : envBucket && name === String(envBucket).toLowerCase() ? "named in the project's environment"
        : p && name === defaultBucket(p) ? "the name /add-storage gives"
          : null;
    if (why) owned.push({ ...b, why });
    else if (p && tokenMatches(p, name)) similar.push({ ...b, why: "the name only resembles the project's: never touched from here" });
  }
  return { owned, similar, excluded, exports };
}

/** The key the exports are written with: filed under `vaultItem` (the person's vault, or the
 *  project's space of an organisation's); a key a person made at the provider (meta.exportKeyByHand)
 *  is taken away there by a person, at `byHand`, with its `procedure`. */
function exportKeyNote(st, project) {
  const byHand = st.module.meta?.exportKeyByHand ?? null;
  const item = typeof credentials.exportKeyItem === "function" ? credentials.exportKeyItem(project) : null;
  return { ...(item ? { vaultItem: item } : {}), ...(byHand ? { byHand: byHand.page ?? null, procedure: byHand.procedure ?? null } : {}) };
}

async function countObjects(st, bucket) {
  if (typeof st.module.objectAccess !== "function") return { counted: false };
  try {
    const objects = await st.module.objectAccess(bucket).list();
    return { counted: true, objectCount: objects.length, bytes: objects.reduce((s, o) => s + o.size, 0) };
  } catch (e) {
    return { counted: false, countError: e.message };
  }
}

export async function inventory(st, { project, manifest = manifestBuckets(st), count = true, useEnv = true } = {}) {
  const found = await st.module.listBuckets();
  const conf = useEnv ? storageFromEnv(st.env) : { settings: null };
  const { owned, similar, excluded, exports: exported } = classifyBuckets(project, found, {
    declared: manifest.buckets.filter((b) => !b.shared),
    shared: manifest.buckets.filter((b) => b.shared).map((b) => b.name),
    envBucket: conf.settings?.bucket || null,
  });
  const buckets = [];
  for (const b of owned) buckets.push({ ...b, ...(count ? await countObjects(st, b) : {}) });
  // The weekly exports of the database: the project's, apart from its files (revue finale, 2.4),
  // with the key they are written with.
  const exports = [];
  for (const b of exported) exports.push({ ...b, ...(count ? await countObjects(st, b) : {}), key: exportKeyNote(st, project) });
  // Declared, yet nowhere on the account: said, never silently dropped.
  const missing = manifest.buckets.filter((d) => !d.shared && !found.some((f) => f.name === d.name && (!d.residency || f.residency === d.residency)));
  return { provider: st.provider, project, manifest: manifest.state, buckets, similar, excluded, missing, exports };
}

// ── snapshot ────────────────────────────────────────────────────────────────
/** Transient cuts are the norm on a large bucket (2172 objects, 5 GB): each object gets
 *  three tries, with a growing pause. An answer that will not change (a missing object, a
 *  refused request, a key that cannot be addressed) is not retried. */
async function withRetries(fn, { tries = 3, delayMs = 1500 } = {}) {
  let last;
  for (let i = 0; i < tries; i += 1) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      const final = (e?.status >= 400 && e?.status < 500 && e.status !== 408 && e.status !== 429)
        || e?.code === EXIT.NOT_FOUND || e?.reason === "unaddressable-key";
      if (final) break;
      if (i < tries - 1) await new Promise((r) => setTimeout(r, delayMs * (i + 1)));
    }
  }
  throw last;
}

/** Where an object lands on disk: under its bucket's folder, whatever its key says. A key
 *  is data from the bucket, and `../` or `C:` in it must never write elsewhere. Characters
 *  a file name cannot carry are percent-escaped; the renamed keys are listed for a restore. */
export function localPathFor(bucketDir, key) {
  const segments = String(key).split("/");
  const safe = segments.map((s, i) => {
    if (s === "" && i === segments.length - 1) return "";
    let out = s.replace(/[<>:"\\|?*\x00-\x1f%]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
    if (out === "" || out === "." || out === "..") out = out.replace(/\./g, "%2E") || "%00";
    out = out.replace(/[. ]$/, (c) => (c === "." ? "%2E" : "%20"));
    // Names Windows reserves for devices, with or without an extension.
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(out)) out = `%${out.charCodeAt(0).toString(16).toUpperCase()}${out.slice(1)}`;
    return out;
  });
  const path = resolvePath(bucketDir, ...safe.filter((s, i) => s !== "" || i < safe.length - 1));
  const rel = relative(resolvePath(bucketDir), path);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(`unsafe key: ${key}`);
  return { path, isFolder: safe[safe.length - 1] === "" && segments.length > 1, renamed: safe.join("/") !== String(key) };
}

async function downloadAll(access, bucketDir, { concurrency = 8, retryDelayMs = 1500 } = {}) {
  const objects = await access.list();
  mkdirSync(bucketDir, { recursive: true });
  let downloaded = 0;
  let bytes = 0;
  const failed = [];
  const renamed = [];
  let next = 0;
  async function worker() {
    while (next < objects.length) {
      const o = objects[next++];
      try {
        const { path, isFolder, renamed: wasRenamed } = localPathFor(bucketDir, o.key);
        if (isFolder) {
          mkdirSync(path, { recursive: true });
        } else {
          mkdirSync(dirname(path), { recursive: true });
          if (!(existsSync(path) && statSync(path).size === o.size)) {
            await withRetries(async () => writeFileSync(path, await access.get(o.key)), { delayMs: retryDelayMs });
          }
          bytes += statSync(path).size; // read AFTER the await: `+= await` loses updates under concurrency
        }
        // Only what is in the backup is listed: a key that could not be read is in _MANQUANTS.
        if (wasRenamed) renamed.push({ key: o.key, path: relative(bucketDir, path).split(sep).join("/") });
        downloaded += 1;
      } catch (e) {
        failed.push({ key: o.key, error: e.message });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, objects.length)) }, worker));
  return { objectCount: objects.length, downloaded, bytes, failed, renamed };
}

/** Every bucket of the project, into `outDir`: the one its environment names through the
 *  S3 data plane (its own keys), the others through the management plane. Never "no
 *  storage" when that could not be checked: `unverified` says so, with the reason. */
export async function snapshot(st, { project, outDir, retryDelayMs = 1500, manifest = manifestBuckets(st), useEnv = true }) {
  mkdirSync(outDir, { recursive: true });
  const conf = useEnv ? storageFromEnv(st.env) : { settings: null, hasKeys: false, keys: null };
  const targets = [];
  const report = { provider: st.provider, buckets: [], totalObjects: 0, totalBytes: 0, errors: [], management: "ok" };

  if (conf.settings?.bucket && conf.hasKeys) {
    targets.push({ name: conf.settings.bucket, residency: null, via: "s3" });
  }
  let inv = null;
  try {
    inv = await inventory(st, { project, count: false, manifest, useEnv });
  } catch (e) {
    report.management = e.message;
    report.managementCode = e.code ?? EXIT.ERROR;
  }
  if (!inv) {
    // The management plane is out of reach: the manifest still says what exists, and what
    // cannot be read without it is a hole in the backup, said as such.
    for (const d of manifest.buckets) {
      if (d.shared || targets.some((t) => t.name === d.name)) continue;
      report.errors.push({ bucket: d.name, residency: d.residency, error: `declared in the manifest, unreadable here (${report.management})` });
      report.buckets.push({ folder: null, name: d.name, residency: d.residency, via: "management", listed: false });
    }
  }
  if (inv) {
    // Only resembling the project's name: left out of the backup, and said. A sibling
    // project's files have no place in this archive, and the person must know they are not in it.
    if (inv.similar.length) report.similar = inv.similar.map((b) => ({ name: b.name, residency: b.residency }));
    // The weekly exports of the database: copies of it, never the site's files. Left out of this
    // copy of the files, and said (the database's own copy is the dump next to it).
    if (inv.exports?.length) report.exports = inv.exports.map((b) => ({ name: b.name, residency: b.residency }));
    const twins = (name) => inv.buckets.filter((b) => b.name === name).length;
    for (const b of inv.buckets) {
      const sameAsEnv = targets.some((t) => t.via === "s3" && t.name === b.name) && twins(b.name) === 1;
      if (!sameAsEnv) targets.push({ name: b.name, residency: b.residency, via: "management" });
    }
    for (const m of inv.missing) report.errors.push({ bucket: m.name, residency: m.residency, error: "declared in the manifest, not found on the account" });
  }

  if (!targets.length) {
    const declared = inv ? inv.manifest === "read" && manifest.buckets.some((b) => !b.shared) : false;
    if (!inv) {
      return { ...report, status: "unverified", reason: `the storage could not be checked (${report.management}): nothing proves this project has no files`, code: report.managementCode };
    }
    if (conf.settings?.bucket && !conf.hasKeys) {
      return { ...report, status: "error", reason: `the environment names the bucket "${conf.settings.bucket}" but it was not found, and its keys are missing` };
    }
    return { ...report, status: declared ? "error" : "skipped", reason: declared ? "the manifest declares buckets that do not exist" : "this project has no storage" };
  }

  const used = new Set();
  const renamedAll = [];
  for (const t of targets) {
    let folder = t.name;
    if (used.has(folder)) folder = `${t.name}__${t.residency ?? "env"}`;
    used.add(folder);
    const access = t.via === "s3"
      ? (() => {
        const c = s3Client({ ...conf.settings, ...conf.keys, fetchImpl: st.fetchImpl });
        return { list: () => c.listObjects(t.name), get: (k) => c.getObject(t.name, k) };
      })()
      : st.module.objectAccess?.({ name: t.name, residency: t.residency });
    if (!access) {
      report.errors.push({ bucket: t.name, residency: t.residency, error: "this provider cannot read objects without the project's S3 keys" });
      report.buckets.push({ folder, name: t.name, residency: t.residency, via: t.via, listed: false });
      continue;
    }
    try {
      const r = await downloadAll(access, join(outDir, folder), { retryDelayMs });
      report.buckets.push({ folder, name: t.name, residency: t.residency, via: t.via, listed: true, objectCount: r.objectCount, downloaded: r.downloaded, failed: r.failed.length, bytes: r.bytes });
      report.totalObjects += r.downloaded;
      report.totalBytes += r.bytes;
      for (const f of r.failed) report.errors.push({ bucket: t.name, key: f.key, error: f.error });
      for (const x of r.renamed) renamedAll.push({ folder, ...x });
    } catch (e) {
      report.buckets.push({ folder, name: t.name, residency: t.residency, via: t.via, listed: false });
      report.errors.push({ bucket: t.name, residency: t.residency, error: `listing failed: ${e.message}` });
    }
  }

  writeFileSync(join(outDir, "_BUCKETS.json"), `${JSON.stringify({ provider: st.provider, displayName: st.displayName, buckets: report.buckets.map(({ folder, name, residency, via, objectCount }) => ({ folder, name, residency, via, objectCount })) }, null, 2)}\n`);
  if (renamedAll.length) writeFileSync(join(outDir, "_RENAMED.json"), `${JSON.stringify(renamedAll, null, 2)}\n`);
  const missingKeys = report.errors.filter((e) => e.key).map((e) => `${e.bucket}\t${e.key}`);
  if (missingKeys.length) {
    writeFileSync(join(outDir, "_MANQUANTS.txt"), [
      `${missingKeys.length} objet(s) n'ont pas pu etre telecharges, malgre 3 essais chacun.`,
      "Le reste de la sauvegarde est complet : ces cles-la, et elles seules, manquent a",
      "l'archive. Pour les recuperer, relancer la sauvegarde, ou les tirer une a une du",
      "stockage (bucket, puis cle) :",
      "",
      ...missingKeys,
      "",
    ].join("\n"), "utf8");
  }
  const unlisted = report.buckets.some((b) => !b.listed);
  const status = unlisted ? (report.totalObjects ? "partial" : "error") : missingKeys.length ? "partial" : "ok";
  return { ...report, status, bucketsScanned: report.buckets.length, ...(missingKeys.length ? { missingObjects: missingKeys.length, missingList: "_MANQUANTS.txt" } : {}) };
}

// ── destruction ─────────────────────────────────────────────────────────────
export async function destroy(st, bucket, { confirm, backedUp, manifest = manifestBuckets(st), updateManifest = true } = {}) {
  const shared = manifest.buckets.find((b) => b.shared && b.name === bucket.name);
  if (shared) throw new ProviderError(EXIT.ERROR, `"${bucket.name}" is declared shared in the project's manifest: it is never destroyed with a project.`, { reason: "shared" });
  const result = await st.module.destroyBucket(bucket, { confirm, backedUp });
  const inManifest = manifest.buckets.some((b) => b.name === bucket.name && (!b.residency || b.residency === bucket.residency));
  // A manifest read from elsewhere (the repository, for an administrator) is not written
  // here: the folder the command runs in may be another project's.
  const note = !inManifest ? "not in the manifest" : updateManifest ? manifestCall(st, "remove", bucket) : "left to the repository's manifest";
  return { ...result, manifest: note };
}

// ── the project's variables ─────────────────────────────────────────────────
export function envNames(st) {
  const naming = storageFromEnv(st.env).naming ?? "neutral";
  const names = naming === "legacy" ? LEGACY_ENV : ENV;
  return { naming, names: Object.fromEntries(Object.entries(names).filter(([, v]) => v)), keys: { accessKeyId: names.accessKeyId, secretAccessKey: names.secretAccessKey } };
}

export function envVars(st, settings) {
  const { names } = envNames(st);
  const vars = {};
  for (const field of ["endpoint", "region", "forcePathStyle", "bucket", "publicUrl"]) {
    if (!names[field] || settings[field] === null || settings[field] === undefined) continue;
    vars[names[field]] = String(settings[field]);
  }
  return vars;
}

export async function check(st) {
  const conf = storageFromEnv(st.env);
  if (!conf.settings?.bucket || !conf.settings?.endpoint) {
    throw new ProviderError(EXIT.NOT_CONFIGURED, "The project's environment names no bucket or no endpoint: storage is not set up here.");
  }
  if (!conf.hasKeys) {
    throw new ProviderError(EXIT.NOT_CONFIGURED, `The project's S3 keys are missing from its environment (${envNames(st).keys.accessKeyId}, ${envNames(st).keys.secretAccessKey}).`, { reason: "keys-missing" });
  }
  const c = s3Client({ ...conf.settings, ...conf.keys, fetchImpl: st.fetchImpl });
  try {
    const sample = await c.listObjects(conf.settings.bucket, { max: 5 });
    return { ok: true, naming: conf.naming, bucket: conf.settings.bucket, sampleKeys: sample.map((o) => o.key), publicUrl: conf.settings.publicUrl };
  } catch (e) {
    const hint = e.s3Code === "NoSuchBucket" ? "the bucket does not exist at this endpoint (name, or residency in the endpoint)"
      : /AccessDenied|InvalidAccessKeyId|SignatureDoesNotMatch/.test(e.s3Code ?? "") ? "the keys are refused (expired, revoked, or not allowed in this bucket)"
        : "the endpoint could not be reached";
    throw new ProviderError(EXIT.ERROR, `The bucket "${conf.settings.bucket}" does not answer: ${hint}.`, { s3Code: e.s3Code ?? null });
  }
}

// ── the site's Content-Security-Policy ─────────────────────────────────────
/** The origins the visitor's browser reaches the project's files at, read from the project's own
 *  variables (whatever the provider): the endpoint its signed addresses point to (the bucket in the
 *  host name unless the addresses are path style), and its public address when it has one. */
export function storageOrigins(env) {
  const conf = storageFromEnv(env);
  if (!conf.settings?.endpoint) return null;
  const origins = [];
  const add = (url) => {
    try {
      const u = new URL(url);
      if (u.protocol === "https:") origins.push(`https://${u.host.toLowerCase()}`);
    } catch {
      // not an address: nothing to let through
    }
  };
  if (conf.settings.forcePathStyle || !conf.settings.bucket) add(conf.settings.endpoint);
  else {
    try {
      const u = new URL(conf.settings.endpoint);
      add(`https://${conf.settings.bucket}.${u.host}`);
    } catch {
      // not an address
    }
  }
  if (conf.settings.publicUrl) add(conf.settings.publicUrl);
  return [...new Set(origins)];
}

/** `csp`: those origins in the site's policy (images, media, and the browser's own uploads),
 *  replacing what the storage had asked for before (a new public domain). */
export function storageCsp(projectDir, webDir) {
  const origins = storageOrigins(readProjectEnv(resolvePath(projectDir)));
  if (!origins) throw new ProviderError(EXIT.NOT_CONFIGURED, "The project's environment names no storage endpoint: storage is not set up here.");
  if (!origins.length) throw new ProviderError(EXIT.ERROR, "The project's storage endpoint is not an https address: nothing was added to the site's policy.");
  const r = addCspSources(resolvePath(webDir), "storage", { "img-src": origins, "media-src": origins, "connect-src": origins }, { replace: true });
  return { origins, csp: { state: r.state, ...(r.reason ? { reason: r.reason } : {}) } };
}

// ── an organisation's side: a project's scope and accesses at the provider ──
const byHand = (st, verb) => unsupported(st.provider, verb, st.module.meta.projectAccessProcedure ?? st.module.meta.unsupported?.[verb] ?? null);

/** The scope and the two accesses of a project (contract: projectAccess). The answer carries
 *  secrets: for a script that files them in the same process, never for a command line. */
export async function projectAccess(st, project, opts = {}) {
  if (typeof st.module.projectAccess !== "function") throw byHand(st, "projectAccess");
  return st.module.projectAccess(project, opts);
}

export async function removeProjectAccess(st, project, { confirm, oldKeysOnly = false } = {}) {
  if (typeof st.module.removeProjectAccess !== "function") throw byHand(st, "removeProjectAccess");
  if (confirm !== project) {
    throw new ProviderError(EXIT.ERROR, `Removing a project's accesses cuts its site from its files: repeat the project's exact name (--confirm ${project}).`, { reason: "confirmation-required" });
  }
  return st.module.removeProjectAccess(project, { oldKeysOnly });
}

// ── command line ────────────────────────────────────────────────────────────
function parse(argv) {
  const [cmd, ...rest] = argv;
  const flags = {};
  const positional = [];
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const key = a.slice(2);
    if (["on", "off", "twin", "apply", "old-keys", "rotate", "retire-old", "reset"].includes(key)) flags[key] = true;
    else {
      flags[key] = rest[i + 1];
      i += 1;
    }
  }
  return { cmd, flags, positional };
}

const manifestArg = (st, flags) => (flags.manifest === undefined
  ? manifestBuckets(st)
  : manifestBuckets(st, flags.manifest === "none" ? "none" : resolvePath(flags.manifest)));

const bucketArg = (positional, flags) => {
  if (!positional[0]) throw new ProviderError(EXIT.ERROR, "A bucket name is expected.");
  if (!flags.residency) throw new ProviderError(EXIT.ERROR, "--residency is required: where a bucket lives is always said, never guessed.");
  return { name: positional[0], residency: flags.residency };
};

/** The storage modules this harness ships, and their presets. */
async function shippedProviders() {
  const out = [];
  for (const { provider, dir, own, module: mod } of await everyModule("storage")) {
    out.push({ provider, presets: mod.meta.presets ?? [], setup: sheetIn(dir), ...(own ? { own } : {}) });
  }
  return out;
}

/** `use <provider> [--preset <p>]`: the project's choice, merged into its stack manifest. */
async function useProvider(provider, flags) {
  const dir = resolvePath(flags["project-dir"] ?? process.cwd());
  const shipped = await shippedProviders();
  const target = shipped.find((p) => p.provider === provider);
  if (!target) await refuseOwn("storage", provider);
  if (!target) throw new ProviderError(EXIT.NOT_CONFIGURED, `No storage module named "${provider}" (shipped: ${shipped.map((p) => p.provider).join(", ")}).`);
  if (target.presets.length && !flags.preset) throw new ProviderError(EXIT.ERROR, `"${provider}" needs a preset: --preset ${target.presets.join("|")}.`);
  if (flags.preset && !target.presets.includes(flags.preset)) throw new ProviderError(EXIT.ERROR, `Unknown preset "${flags.preset}" for "${provider}" (${target.presets.join(", ") || "none"}).`);
  const file = projectStackFile(dir);
  let manifest = {};
  if (existsSync(file)) {
    try {
      manifest = JSON.parse(readFileSync(file, "utf8"));
      if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("not a JSON object");
    } catch (e) {
      throw new ProviderError(EXIT.ERROR, `Unreadable stack manifest: ${file} (${e.message}). Fix or remove it, then choose again.`);
    }
  }
  const regions = typeof flags.regions === "string" ? flags.regions.split(",").map((r) => r.trim()).filter(Boolean) : null;
  if (regions && !flags.preset) throw new ProviderError(EXIT.ERROR, "--regions narrows a preset: say --preset too.");
  manifest.storage = flags.preset ? { provider, preset: flags.preset, ...(regions ? { regions } : {}) } : provider;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return { storage: manifest.storage, file };
}

/** @returns {Promise<{code: number, out: object}>} */
export async function runCli(argv, inject = {}) {
  const { cmd, flags, positional } = parse(argv);
  try {
    // Choosing the storage does not need a storage to answer: these two come first.
    if (cmd === "providers") return { code: 0, out: { available: await shippedProviders() } };
    if (cmd === "use") return { code: 0, out: await useProvider(positional[0], flags) };
    // Where the project's backups go (backups.mjs): read, or recorded on the person's word. The
    // project's own storage, named with nothing of its own, takes the entry away, as --reset does.
    if (cmd === "backups") {
      const { backupsDestination, recordBackupsDestination } = await import("./backups.mjs");
      const dir = flags["project-dir"] ?? process.cwd();
      let recorded = null;
      if (flags.reset === true) recorded = recordBackupsDestination(dir, { provider: null });
      else if (flags.set !== undefined) {
        const asked = { provider: String(flags.set), options: flags.preset !== undefined ? { preset: String(flags.preset) } : {}, residency: flags.residency !== undefined ? String(flags.residency) : null };
        const itsOwn = asked.provider === resolveProvider("storage", { projectDir: dir }).provider && !Object.keys(asked.options).length && asked.residency === null;
        recorded = recordBackupsDestination(dir, itsOwn ? { provider: null } : asked);
      }
      const d = backupsDestination(dir);
      return {
        code: 0,
        out: {
          storage: d.provider,
          ...(Object.keys(d.options ?? {}).length && !d.own ? { options: d.options } : {}),
          residency: d.residency,
          own: d.own,
          source: d.source,
          ...(recorded ? { changed: recorded.changed, ...(recorded.changed ? { commit: [relative(resolvePath(dir), recorded.file).split(sep).join("/")] } : {}) } : {}),
        },
      };
    }
    // The site's policy reads the project's own variables: no provider has to answer.
    if (cmd === "csp") return { code: 0, out: storageCsp(flags["project-dir"] ?? process.cwd(), flags["web-dir"] ?? flags["project-dir"] ?? process.cwd()) };
    // A project whose site is at another host than the stack it would resolve to: nothing is created
    // before the person said where it lives (stack/settled.mjs).
    if (!inject.module) await settledFor("storage", cmd, flags["project-dir"] ?? process.cwd());
    const st = await openStorage({ projectDir: flags["project-dir"] ?? process.cwd(), space: flags["project-space"], ...inject });
    const mod = st.module;
    const head = { provider: st.provider, displayName: st.displayName };
    switch (cmd) {
      case "status": {
        // Where the provider's own procedures are (enabling the service, creating keys,
        // a production domain), and what it costs: the skills read and say both.
        const setup = sheetIn(st.dir);
        return { code: 0, out: { ...head, setup, freeTier: mod.meta.freeTier ?? null, ...(await mod.status()) } };
      }
      case "residencies":
        return { code: 0, out: { ...head, residencies: mod.residencies() } };
      case "list":
        return { code: 0, out: { ...head, buckets: await mod.listBuckets(flags.residency ? { residency: flags.residency } : {}) } };
      case "create": {
        const bucket = bucketArg(positional, flags);
        const r = await mod.createBucket(bucket, { twin: Boolean(flags.twin) });
        // Where the code's keys are scoped by the bucket's access policy and the project's
        // environment names their bearer, the bucket names it from its first minute. Asked
        // again it is harmless, so a creation interrupted here is repaired by running it again.
        const bearer = String(st.env[ACCESS_ENV.sitePrincipal] ?? "").trim();
        let granted = null;
        if (bearer && typeof mod.grantAccess === "function") {
          try {
            granted = (await mod.grantAccess(bucket, bearer)).principal;
          } catch (e) {
            if (e?.code !== EXIT.UNSUPPORTED) throw e;
          }
        }
        return { code: 0, out: { ...head, bucket, ...r, ...(granted ? { granted } : {}), manifest: flags["project-dir"] ? manifestCall(st, "add", bucket) : "no --project-dir: not recorded" } };
      }
      case "env": {
        const bucket = bucketArg(positional, flags);
        const settings = await mod.connectionSettings(bucket);
        return { code: 0, out: { ...head, naming: envNames(st).naming, vars: envVars(st, settings), publicUrlKind: settings.publicUrlKind ?? null } };
      }
      case "settings": {
        const bucket = bucketArg(positional, flags);
        return { code: 0, out: { ...head, settings: await mod.connectionSettings(bucket) } };
      }
      case "env-names":
        return { code: 0, out: { ...head, ...envNames(st) } };
      case "public": {
        const bucket = bucketArg(positional, flags);
        if (Boolean(flags.on) === Boolean(flags.off)) throw new ProviderError(EXIT.ERROR, "Say --on or --off.");
        return { code: 0, out: { ...head, bucket, ...(await mod.setPublicAccess(bucket, Boolean(flags.on))) } };
      }
      case "cors": {
        const bucket = bucketArg(positional, flags);
        const split = (s) => String(s ?? "").split(",").map((x) => x.trim()).filter(Boolean);
        return { code: 0, out: { ...head, bucket, ...(await mod.setCors(bucket, { origins: split(flags.origins), ...(flags.methods ? { methods: split(flags.methods) } : {}) })) } };
      }
      case "credentials": {
        const bucket = bucketArg(positional, flags);
        // `makeKey`: this harness has the module make the site's own key where its provider's
        // account API can (a person's harness, 19/11/2026); elsewhere the key is made by hand, or
        // by the organisation's own accesses. --rotate: a new key although the project holds one;
        // --retire-old: the bearer's older keys deleted, once the site online reads the new one.
        return { code: 0, out: { ...head, bucket, ...(await mod.provideCredentials(bucket, { dir: st.projectDir, names: envNames(st).keys, makeKey: credentials.MAKES_SITE_KEY === true, rotate: Boolean(flags.rotate), retireOld: Boolean(flags["retire-old"]) })) } };
      }
      case "check":
        return { code: 0, out: { ...head, ...(await check(st)) } };
      case "grant":
      case "revoke": {
        // A project's own key, named in the access policy of one bucket (allow-list providers).
        const bucket = bucketArg(positional, flags);
        if (!flags.principal) throw new ProviderError(EXIT.ERROR, "--principal <the project key's application ID> is required.");
        const verb = cmd === "grant" ? "grantAccess" : "revokeAccess";
        if (typeof mod[verb] !== "function") throw unsupported(st.provider, verb, mod.meta.unsupported?.[verb] ?? null);
        return { code: 0, out: { ...head, bucket, ...(await mod[verb](bucket, flags.principal)) } };
      }
      case "access": {
        if (!positional[0]) throw new ProviderError(EXIT.ERROR, "access <project>: the project's name is required.");
        return { code: 0, out: { ...head, project: positional[0], ...(await projectAccess(st, positional[0], { inspect: true })) } };
      }
      case "remove-access": {
        if (!positional[0]) throw new ProviderError(EXIT.ERROR, "remove-access <project>: the project's name is required.");
        return { code: 0, out: { ...head, project: positional[0], ...(await removeProjectAccess(st, positional[0], { confirm: flags.confirm, oldKeysOnly: Boolean(flags["old-keys"]) })) } };
      }
      case "inventory": {
        if (!flags.project) throw new ProviderError(EXIT.ERROR, "--project <name> is required.");
        return { code: 0, out: await inventory(st, { project: flags.project, manifest: manifestArg(st, flags), useEnv: flags.manifest === undefined }) };
      }
      case "snapshot": {
        if (!flags.project || !flags["out-dir"]) throw new ProviderError(EXIT.ERROR, "--project <name> and --out-dir <dir> are required.");
        const r = await snapshot(st, { project: flags.project, outDir: resolvePath(flags["out-dir"]), manifest: manifestArg(st, flags), useEnv: flags.manifest === undefined });
        return { code: r.status === "error" ? EXIT.ERROR : 0, out: { ...head, ...r } };
      }
      case "destroy": {
        const bucket = bucketArg(positional, flags);
        const backedUp = flags["backed-up"] === "yes" ? true : flags["backed-up"] === "refused" ? "refused" : null;
        return { code: 0, out: { ...head, bucket, ...(await destroy(st, bucket, { confirm: flags.confirm, backedUp, manifest: manifestArg(st, flags), updateManifest: flags.manifest === undefined })) } };
      }
      case "quotas":
        return { code: 0, out: { ...head, ...(await mod.quotas()) } };
      case "rules":
        return { code: 0, out: { ...head, rules: mod.rules({ residency: flags.residency }) } };
      case "subprocessor": {
        const sub = mod.subprocessor({ residency: flags.residency });
        if (!flags.apply) return { code: 0, out: { ...head, ...sub } };
        if (!sub.entry) throw new ProviderError(EXIT.UNSUPPORTED, `${st.displayName} gives no registry entry of its own: add its catalogue key with the privacy registry script.`);
        // Written into the project's registry by the registry's own script, which checks the entry;
        // a project marked as a private tool keeps none: `applied: false`, said (6.44).
        return { code: 0, out: { ...head, key: sub.key, residency: sub.residency, euResident: sub.euResident, ...applyEntry(st.projectDir, sub.entry) } };
      }
      default:
        throw new ProviderError(EXIT.ERROR, "Usage: storage.mjs <providers|use|status|residencies|list|create|env|settings|env-names|public|cors|credentials|grant|revoke|check|access|remove-access|inventory|snapshot|destroy|quotas|rules|subprocessor> (see the header of this file)");
    }
  } catch (e) {
    // What the person and the skill need, never the stack trace.
    const extra = {};
    for (const k of ["reason", "verb", "procedure", "existing", "objectsDeleted", "failed", "s3Code", "buckets"]) if (e?.[k] !== undefined) extra[k] = e[k];
    const code = Number.isInteger(e?.code) && e.code > 0 ? e.code : EXIT.ERROR;
    return { code, out: { error: e?.message || String(e), ...extra } };
  }
}

// ─── Launched as a script, or imported ────────────────────────────────────────
// Node gives a module its real path and keeps in argv[1] the path as it was typed. Compared as
// they come, the two differ as soon as the plugin is reached through a symbolic link (macOS's
// temporary folder, a ~/.claude kept by a configuration repository): the script then did
// nothing and exited 0, "I could not" read as "nothing to report" (3.3.9).
// Both are read to their real path. The same block in every script, held by
// tests/test-entry-point.mjs.
import { realpathSync as realPathOf } from "node:fs";
import { fileURLToPath as pathOfUrl } from "node:url";
function launchedDirectly() {
  try {
    if (!process.argv[1]) return false;
    const self = realPathOf(pathOfUrl(import.meta.url));
    const launched = realPathOf(process.argv[1]);
    return process.platform === "win32" ? self.toLowerCase() === launched.toLowerCase() : self === launched;
  } catch {
    return false;
  }
}

const isMain = launchedDirectly();
if (isMain) {
  const { code, out } = await runCli(process.argv.slice(2));
  process.stdout.write(`${JSON.stringify(out)}\n`);
  // exitCode, not exit(): on Windows, exiting within milliseconds of an HTTPS response
  // trips a libuv assertion and the process reports 127 instead of its real code.
  process.exitCode = code;
}
