#!/usr/bin/env node
// db-export.mjs - The weekly export of a project's database, run by the project's repository on its
// forge (lot 7, step 6). The harness carries it there (scripts/db/export.mjs), with what it imports,
// all in the repository's scripts folder: pg-wire.mjs (the harness's PostgreSQL client),
// dump-core.mjs (the export of /save-project), s3.mjs (the harness's S3 client), ci-context.mjs (the
// forge's), and, where the database's provider has an authority of its own, db-export-ca.pem.
// Nothing is installed: Node, and these files.
//
// Each run:
//   1. reads the database with the connection the repository keeps for this export (READ-ONLY,
//      bounded to it), trusting the authority next to it on top of the usual ones;
//   2. writes the export, in the format of /save-project, in a folder of its own. Only what
//      changed is read (decided on 10/12/2026: what leaves a database is counted by its provider):
//      the latest export of the place says each table's fingerprint, the database computes today's
//      where the table is, and a table that has not moved is not read;
//   3. when every table was read or found unchanged, puts the export in the place the repository
//      keeps its exports, in the folder of the day (exports/YYYY-MM-DD/, in UTC): the files just
//      written, and, carried over from the latest export INSIDE the place, the file of each table
//      that has not moved. A folder of the day therefore holds every table, like any other. It is
//      read back, and is whole or absent: an export that does not read back whole is taken back,
//      and a second run the same day leaves nothing of the first. Only then are the folders beyond
//      the latest KEEP removed, and nothing else of that place;
//   4. says in one line what it did. A partial export puts nothing and fails: the forge tells of it.
//      So does an export that reads no row (a key that lost a right sees an empty database): the
//      earlier exports stay.
// It never prints a connection, a key, nor a row: the two clients never carry them in an error
// (test-pg-wire.mjs and test-s3-client.mjs hold it), and the forge is asked to mask them in its log.

import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pgExecutor } from "./pg-wire.mjs";
import { dump } from "./dump-core.mjs";
import { s3Client } from "./s3.mjs";
import * as ci from "./ci-context.mjs";

/** What the repository hands over: EXPORT of scripts/db/contract.mjs, held equal by the recette
 *  (test-db-export.mjs). This file runs where the harness is not, hence a copy. */
export const ENV = Object.freeze({
  url: "DB_EXPORT_URL",
  endpoint: "DB_EXPORT_S3_ENDPOINT",
  region: "DB_EXPORT_S3_REGION",
  bucket: "DB_EXPORT_S3_BUCKET",
  accessKeyId: "DB_EXPORT_S3_KEY_ID",
  secretAccessKey: "DB_EXPORT_S3_SECRET",
});
export const AUTHORITY = "db-export-ca.pem";
export const PREFIX = "exports/";
export const KEEP = 8;
/** A folder of the day, as this script writes it: nothing else of the place is ever removed. */
const DAY_KEY = /^(exports\/\d{4}-\d{2}-\d{2}\/)/;

const HERE = dirname(fileURLToPath(import.meta.url));

/** The authority the export connects with, when one lies next to it. */
export function authorityOf(dir) {
  const file = join(dir, AUTHORITY);
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

/** The folders of the day in the place, newest first: only those this script writes. */
export function dayFolders(keys) {
  return [...new Set(keys.map((k) => DAY_KEY.exec(k)?.[1]).filter(Boolean))].sort().reverse();
}

/** Those beyond the KEEP latest. */
export const foldersToRemove = (keys, keep = KEEP) => dayFolders(keys).slice(keep);

/** An error's message, said once: without the final period the line adds. */
const said = (e) => String(e?.message ?? e).trim().replace(/\.+$/, "");

/** The tables an export could not read, and what the database answered for the first of them, as
 *  _summary.json keeps it (the folder goes with the run: the line is all that stays). */
function unread(work, report) {
  const names = report.failedTables ?? [];
  let first = null;
  try {
    const t = JSON.parse(readFileSync(join(work, "_summary.json"), "utf8")).tables.find((x) => x.error);
    if (t) first = said(t.error).slice(0, 200);
  } catch {
    // no summary: the names say enough
  }
  const listed = `${names.slice(0, 5).join(", ")}${names.length > 5 ? ` and ${names.length - 5} more` : ""}`;
  return `${names.length} of ${report.tableCount} table(s) could not be read (${listed})${first ? `, the first one: ${first}` : ""}`;
}

/** What the latest export of the place says of each table, for the tables whose file is still
 *  there: {folder, tables: Map<name, {fingerprint}>}. Nothing readable there: nothing is carried
 *  over and every table is read, which is never a failure. */
async function latestExport(s3, bucket) {
  const none = { folder: null, tables: new Map() };
  try {
    const keys = (await s3.listObjects(bucket, { prefix: PREFIX })).map((o) => o.key);
    const folder = dayFolders(keys)[0] ?? null;
    if (!folder || !keys.includes(`${folder}_summary.json`)) return none;
    const summary = JSON.parse(String(await s3.getObject(bucket, `${folder}_summary.json`)));
    const tables = new Map();
    for (const t of Array.isArray(summary?.tables) ? summary.tables : []) {
      if (!t?.name || !t.fingerprint || t.error) continue;
      if (keys.includes(`${folder}${fileOf(t.name)}`)) tables.set(t.name, { fingerprint: String(t.fingerprint) });
    }
    return { folder, tables };
  } catch {
    return none;
  }
}

/** The file dump-core.mjs writes a table's rows into. */
const fileOf = (name) => `${String(name).replace(/[^\w.-]/g, "_")}.json`;

/**
 * @param {{env?: object, dir?: string, now?: Date}} [o]  recettes: another environment, folder, day
 * @returns {Promise<{code: number, line: string}>}
 */
export async function run({ env = process.env, dir = HERE, now = new Date() } = {}) {
  const required = [ENV.url, ENV.endpoint, ENV.bucket, ENV.accessKeyId, ENV.secretAccessKey];
  const missing = required.filter((n) => !String(env[n] ?? "").trim());
  if (missing.length) return { code: 1, line: `The repository does not hand the export ${missing.join(", ")}: nothing was exported. The harness sets ${missing.length > 1 ? "them" : "it"} when it sets the export up.` };
  for (const n of [ENV.url, ENV.accessKeyId, ENV.secretAccessKey]) ci.mask?.(env[n]);

  const authority = authorityOf(dir);
  const bucket = env[ENV.bucket];
  const folder = `${PREFIX}${now.toISOString().slice(0, 10)}/`;
  const s3 = s3Client({ endpoint: env[ENV.endpoint], region: env[ENV.region] || "auto", forcePathStyle: true, accessKeyId: env[ENV.accessKeyId], secretAccessKey: env[ENV.secretAccessKey] });
  // What the place already holds decides what is read. A table carried over that turns out not to
  // be readable in the place any more: the whole export is read again, once, with nothing carried.
  let latest = await latestExport(s3, bucket);
  for (let pass = 0; pass < 2; pass += 1) {
    const out = await exportOnce({ env, authority, s3, bucket, folder, latest });
    if (out.retryWhole && pass === 0) {
      latest = { folder: null, tables: new Map() };
      continue;
    }
    return { code: out.code, line: out.line };
  }
  return { code: 1, line: "The export could not be put in its place: nothing was put, the earlier exports stay." };
}

/** One export: read (what changed), put, carried over, read back, the older ones removed. */
async function exportOnce({ env, authority, s3, bucket, folder, latest }) {
  let executor;
  try {
    executor = pgExecutor(env[ENV.url], authority ? { ca: authority } : {});
  } catch (e) {
    return { code: 1, line: `The connection the repository hands the export cannot be read (${said(e)}). Nothing was exported.` };
  }
  const work = mkdtempSync(join(tmpdir(), "hv-db-export-"));
  try {
    let report;
    try {
      report = await dump({ executor, outDir: work, via: "the repository's weekly export", previous: latest.tables });
    } catch (e) {
      return { code: 1, line: `The database could not be read: ${said(e)}. Nothing was exported.` };
    } finally {
      await executor.close?.().catch(() => {});
    }
    if (report.status !== "ok") {
      return { code: 1, line: `The export is ${report.status}: ${unread(work, report)}. Nothing was put, the earlier exports stay.` };
    }
    if (report.totalRows === 0) {
      return { code: 1, line: `The export read no row (${report.tableCount} table(s)): nothing was put, the earlier exports stay. If the database does hold data, the key the export reads it with does not see it.` };
    }

    const written = readdirSync(work).sort();
    const unchanged = report.unchanged ?? [];
    const carried = unchanged.map((t) => t.file);
    const files = [...new Set([...written, ...carried])].sort();
    let step = "putting the export in its place";
    try {
      for (const name of written) await s3.putObject(bucket, `${folder}${name}`, readFileSync(join(work, name)), "application/json");
      // The tables that have not moved: their file, from the latest export, inside the place. A
      // second run the same day finds them where they are.
      if (carried.length && latest.folder !== folder) {
        step = "carrying over the tables that have not moved";
        try {
          for (const t of unchanged) {
            // What is carried over is read first: the rows of that table, as many as the database
            // counts today. A file cut short, or emptied, is never carried into a new export.
            const body = await s3.getObject(bucket, `${latest.folder}${t.file}`);
            let rows = null;
            try {
              rows = JSON.parse(String(body));
            } catch {
              rows = null;
            }
            if (!Array.isArray(rows) || rows.length !== t.rows) throw new Error("not the table's rows");
            await s3.putObject(bucket, `${folder}${t.file}`, body, "application/json");
          }
        } catch {
          for (const name of files) await s3.deleteObject(bucket, `${folder}${name}`).catch(() => {});
          return { code: 1, retryWhole: true, line: "The tables that have not moved could not be carried over from the latest export: nothing was put, the earlier exports stay." };
        }
      }
      // Read back before anything older goes: an export that is not there replaces nothing.
      step = "reading the export back";
      const there = (await s3.listObjects(bucket, { prefix: folder })).map((o) => o.key);
      const absent = files.filter((name) => !there.includes(`${folder}${name}`));
      if (absent.length) {
        // A folder of the day is whole or absent: what is there of it is taken back.
        step = "taking back an export that does not read back whole";
        for (const key of there) await s3.deleteObject(bucket, key);
        return { code: 1, line: `The export did not read back whole (${absent.length} file(s) missing in ${folder}): it was taken back, the earlier exports stay.` };
      }
      // A run earlier the same day may have read a table that is gone since: the folder of the day
      // holds this export, and nothing of an earlier one.
      step = "removing what an earlier run left in the folder of the day";
      for (const key of there.filter((k) => !files.includes(k.slice(folder.length)))) await s3.deleteObject(bucket, key);

      step = "removing the older exports";
      const keys = (await s3.listObjects(bucket, { prefix: PREFIX })).map((o) => o.key);
      const gone = foldersToRemove(keys);
      for (const old of gone) for (const key of keys.filter((k) => k.startsWith(old))) await s3.deleteObject(bucket, key);
      const spared = carried.length ? `, ${carried.length} of them unchanged since ${latest.folder} and not read again` : "";
      return { code: 0, line: `Exported to ${folder} (${report.tableCount} table(s), ${report.totalRows} row(s)${spared}); ${Math.min(KEEP, dayFolders(keys).length)} export(s) kept${gone.length ? `, ${gone.length} older removed` : ""}.` };
    } catch (e) {
      return { code: 1, line: `The place of the exports refused ${step}: ${said(e)}.` };
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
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
  const { code, line } = await run();
  if (code === 0) ci.notice?.(line);
  else ci.error?.(line);
  console.log(`DB_EXPORT ${code === 0 ? "ok" : "failed"} ${line}`);
  process.exitCode = code;
}
