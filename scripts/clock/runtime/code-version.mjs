// code-version.mjs - The version of the clock's CODE, and its fingerprint.
//
// The clock's code is what the harness ships to run the jobs: worker.js, and the job files the
// modules of the other capabilities bring (job-modules.mjs). A clock's module can make each
// deployment carry this fingerprint and this version, so that ANY machine can tell at the
// provider whether the clock runs the code of its harness, an older one or a newer one, without
// the folder that deployed it (rule 12 of scripts/clock/contract.mjs: in an organisation the
// clock belongs to the organisation, not to a machine).
//
// The fingerprint says "the same code or not". It cannot say which of two codes is the newer:
// the version does, an integer that only goes up, kept in code-version.json next to the
// fingerprint it was given for. A recette (tests/test-clock-code-version.mjs) recomputes
// the fingerprint: changing the code without raising the version fails it.
//
// The generated index (modules.js) is left out of the fingerprint on purpose: it names the
// database provider that answers for a target registered before targets named theirs, which is
// this machine's default. Two machines on the same harness would not agree on it.
//
// ONE version, two fingerprints. A clock that wakes a job per run under Node runs the same code,
// delivered otherwise (node-delivery.mjs: an entry, the command that unpacks it): what it runs has
// a fingerprint of its own, recorded here as `node`. The version goes up when EITHER changes, so
// that it says which is the newer on every kind of clock; a clock compares fingerprints first, and
// asks the version only when they differ.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { INDEX_FILE, MODULES_DIR, expectedFiles, shippedJobModules } from "./job-modules.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const VERSION_FILE = join(HERE, "code-version.json");
const WORKER = "worker.js";

const sha = (text) => createHash("sha256").update(text).digest("hex");
/** A file's content as it is compared: a checkout that turned line ends into CRLF is the same code. */
const normal = (text) => String(text).replace(/\r\n/g, "\n");

/** The fingerprint of a set of files: their paths (sorted) and their contents, nothing else.
 *  @param {{rel: string, content: string}[]} files */
export function fingerprintOf(files) {
  const lines = [...files]
    .map((f) => ({ rel: f.rel.replace(/\\/g, "/"), content: normal(f.content) }))
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
    .map((f) => `${f.rel}\n${sha(f.content)}\n`);
  return sha(lines.join(""));
}

/** The code this harness ships for the clock: [{rel, content}], as it sits in a clock's folder. */
export async function harnessCodeFiles(sourceDir = HERE) {
  const jobs = expectedFiles(await shippedJobModules()).filter((f) => f.rel !== INDEX_FILE);
  return [{ rel: WORKER, content: readFileSync(join(sourceDir, WORKER), "utf8") }, ...jobs];
}

/** The fingerprint of the code this harness ships. */
export async function harnessCodeFingerprint(sourceDir = HERE) {
  return fingerprintOf(await harnessCodeFiles(sourceDir));
}

/** The fingerprint of the code a clock's folder holds (the code its next deployment sends), or
 *  null when the folder has no worker. */
export function folderCodeFingerprint(dir) {
  if (!existsSync(join(dir, WORKER))) return null;
  const files = [{ rel: WORKER, content: readFileSync(join(dir, WORKER), "utf8") }];
  const walk = (at, rel) => {
    for (const name of readdirSync(at).sort()) {
      const full = join(at, name);
      if (statSync(full).isDirectory()) walk(full, `${rel}/${name}`);
      else files.push({ rel: `${rel}/${name}`, content: readFileSync(full, "utf8") });
    }
  };
  if (existsSync(join(dir, MODULES_DIR))) walk(join(dir, MODULES_DIR), MODULES_DIR);
  return fingerprintOf(files);
}

/** What code-version.json records: {version, sha256, node}: the version, the fingerprint of the
 *  code a dispatcher is deployed with, and the one of the delivery a clock under Node runs.
 *  Throws when it is missing or unreadable: a harness without it cannot say which code is the
 *  newer, and must not pretend to. */
export function recordedCodeVersion(file = VERSION_FILE) {
  const r = JSON.parse(readFileSync(file, "utf8"));
  const fingerprint = (v) => /^[0-9a-f]{64}$/.test(String(v));
  if (!Number.isInteger(r?.version) || r.version < 1 || !fingerprint(r?.sha256) || !fingerprint(r?.node)) {
    throw new Error(`${file}: expected {"version": <integer>, "sha256": "<fingerprint>", "node": "<fingerprint>"}`);
  }
  return { version: r.version, sha256: r.sha256, node: r.node };
}
