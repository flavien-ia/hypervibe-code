// _archive.mjs - Whether a snapshot is complete, read in the archive itself, so that the script that
// removes the old ones never removes the last complete one (cold-backup.mjs).
//
// Never a plain yes or no. `complete`: the archive carries SNAPSHOT.json, written since 22/12/2026
// by a backup that checks everything it saves, and it says so. `incomplete`: the archive names a
// hole of its own, or cannot be opened as an archive. `unknown`: an archive made before that date
// whose report names no hole (the backup of that time could miss some without a word). `unread`: it
// could not be read here (a file held open, a storage that did not answer). Either may be the only
// complete one there is: the rotation treats them so.

import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

/** The file of the archive that says what it is worth. */
export const STATEMENT = "SNAPSHOT.json";
const HOLES = ["partial", "error", "unverified"];

/** A step left out on request (--skip-storage...): fine for the person who asked, not a complete
 *  backup of the project. */
const leftOut = (steps) => Object.entries(steps ?? {}).filter(([, s]) => s?.status === "skipped" && /^--skip-/.test(String(s.reason ?? ""))).map(([step]) => step);

export function statementOf({ project, timestamp, status, steps }) {
  const skipped = leftOut(steps);
  return {
    format: 1,
    project,
    timestamp,
    status,
    complete: status === "ok" && skipped.length === 0,
    ...(skipped.length ? { leftOut: skipped } : {}),
    steps: Object.fromEntries(Object.entries(steps).map(([step, s]) => [step, s.status])),
  };
}

/** One archive as bytes to read by pieces: a file of this computer, or a buffer. */
function source(archive) {
  if (Buffer.isBuffer(archive)) return { size: archive.length, read: (at, length) => archive.subarray(at, at + length), close() {} };
  const fd = openSync(archive, "r");
  return {
    size: fstatSync(fd).size,
    read(at, length) {
      const out = Buffer.alloc(length);
      let done = 0;
      while (done < length) {
        const n = readSync(fd, out, done, length - done, at + done);
        if (!n) break;
        done += n;
      }
      return out.subarray(0, done);
    },
    close: () => closeSync(fd),
  };
}

/** The text of the files at the archive's root that `names` lists: {name: text}. Null when the
 *  bytes are not a whole archive (a copy cut short: its table is at the end). */
function rootTexts(src, names) {
  const tail = src.read(Math.max(0, src.size - 65557), Math.min(src.size, 65557));
  const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0 || end + 22 > tail.length) return null;
  const table = src.read(tail.readUInt32LE(end + 16), tail.readUInt32LE(end + 12));
  const found = {};
  for (let at = 0; at + 46 <= table.length && table.readUInt32LE(at) === 0x02014b50; ) {
    const [nameLength, extra, comment] = [table.readUInt16LE(at + 28), table.readUInt16LE(at + 30), table.readUInt16LE(at + 32)];
    const path = table.toString("utf8", at + 46, at + 46 + nameLength).split("/");
    if (path.length === 2 && names.includes(path[1])) {
      const header = table.readUInt32LE(at + 42);
      const local = src.read(header, 30);
      const bytes = src.read(header + 30 + local.readUInt16LE(26) + local.readUInt16LE(28), table.readUInt32LE(at + 20));
      found[path[1]] = (table.readUInt16LE(at + 10) === 0 ? bytes : inflateRawSync(bytes)).toString("utf8");
    }
    at += 46 + nameLength + extra + comment;
  }
  return found;
}

/** What an archive made before SNAPSHOT.json says of itself: its report, in MANIFEST.md. */
function olderReport(manifest) {
  const block = /## Rapport d'exécution\s+```json\r?\n([\s\S]*?)\r?\n```/.exec(manifest ?? "");
  if (!block) return "unknown";
  const steps = JSON.parse(block[1]);
  const code = steps["git-bundle"];
  const hole = Object.values(steps).some((s) => HOLES.includes(s?.status)) || code?.untracked?.skipped?.length > 0 || code?.status === "skipped" || leftOut(steps).length > 0;
  return hole ? "incomplete" : "unknown";
}

/** @param {string|Buffer} archive  the path of an archive, or its bytes
 *  @returns {"complete"|"incomplete"|"unknown"|"unread"} */
export function archiveState(archive) {
  let src = null;
  let texts = null;
  try {
    src = source(archive);
    texts = rootTexts(src, [STATEMENT, "MANIFEST.md"]);
  } catch {
    return "unread";
  } finally {
    src?.close();
  }
  if (!texts) return "incomplete";
  try {
    if (texts[STATEMENT]) return JSON.parse(texts[STATEMENT]).complete === true ? "complete" : "incomplete";
    return olderReport(texts["MANIFEST.md"]);
  } catch {
    return "unknown";
  }
}

/**
 * The archives a rotation may remove. Kept: the latest `keep`, then the latest complete one; and
 * while none is known to be complete, the latest that could be, and every one that could not be read.
 * `stateOf` is asked only for what the decision needs, newest first.
 * @param {string[]} names  newest first
 * @param {(name: string) => string|Promise<string>} stateOf
 * @returns {Promise<{remove: string[], held: string[]}>}  `held`: those kept beyond `keep`
 */
export async function toRemove(names, keep, stateOf) {
  const old = names.slice(keep);
  if (!old.length) return { remove: [], held: [] };
  const possible = [];
  let complete = null;
  for (const name of names) {
    const state = await stateOf(name);
    if (state === "complete") {
      complete = name;
      break;
    }
    if (state === "unread" || (state === "unknown" && !possible.some((p) => p.state === state))) possible.push({ name, state });
  }
  const last = complete ? [complete] : possible.map((p) => p.name);
  return { remove: old.filter((name) => !last.includes(name)), held: old.filter((name) => last.includes(name)) };
}
