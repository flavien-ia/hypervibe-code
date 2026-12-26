// node-delivery.mjs - The clock's code, packed for a clock that runs it under Node.
//
// A clock that wakes ONE job per run (a container with Node, started by a trigger) has no
// deployment that carries files: what it runs is written in the job itself. This file packs the
// code the harness ships for the clock (worker.js, the job files the modules bring, run.mjs and
// its short entry) into the ARGUMENTS of a command:
//
//   node --input-type=module -e <DECODER> <chunk> <chunk> ...
//
// The chunks are one JSON object {path: content}, compressed, in base64. Base64 on purpose: a
// provider may rewrite `$(NAME)` inside an argument (seen for real on 02/10/2026), and base64
// holds none. Chunks of 100 000 characters: one argument is capped by the system that starts the
// process (131 072 bytes on Linux); the provider tried took fifteen of them, a real delivery is
// one. The decoder writes the files where the run may write and imports the entry.
//
// The same delivery for every job of a clock: WHICH job a run does is in its environment (run.mjs).
// Its fingerprint tells two deliveries apart, whatever compressed them: it is computed on the
// files and on the command, never on the packed bytes (two versions of Node need not compress
// alike). The harness records it next to the version of the clock's code (code-version.json,
// `node`): the delivery never changes without that version going up.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { fingerprintOf } from "./code-version.mjs";
import { expectedFiles, shippedJobModules } from "./job-modules.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

/** The file a run starts with, and the one it reads its job from. */
export const ENTRY = "start.mjs";
export const RUN = "run.mjs";
/** One argument's size, in characters of base64. */
export const CHUNK = 100_000;

/** The entry: keeps the job's journal back, runs the job, writes the verdict FIRST and the
 *  journal after it, sets the exit code (run.mjs says why). */
const START = [
  "// start.mjs - GENERATED (scripts/clock/runtime/node-delivery.mjs of the Hypervibe harness).",
  'import { exitCodeOf, journal, main, verdict } from "./run.mjs";',
  "const kept = journal(process.env.HV_JOB);",
  "const { name, outcome } = await main();",
  "kept.release(verdict(name, outcome));",
  "process.exitCode = exitCodeOf(outcome);",
  "",
].join("\n");

/** The registry of a run: what its clock wrote in its environment. worker.js imports it under
 *  the name it imports a dispatcher's registry file. The registry comes in base64: a provider may
 *  rewrite `$(NAME)` inside a variable's value as it does inside an argument, and a registry
 *  carries values the harness does not write (a database's identifier). The clock's alert channel
 *  comes apart (HV_ALERT, as it is: a secret's value is handed over untouched): an address is kept
 *  where the keys are, not where anyone who reads the jobs reads it. What cannot be read is said
 *  so (run.mjs), never taken for an empty registry. */
const REGISTRY_FROM_ENV = [
  "// jobs.js - GENERATED (scripts/clock/runtime/node-delivery.mjs of the Hypervibe harness): the",
  "// registry of this run, as its clock wrote it in the run's environment.",
  "const read = (name, decode = (v) => v) => (process.env[name] ? JSON.parse(decode(process.env[name])) : null);",
  "let registry;",
  "try {",
  '  const written = read("HV_REGISTRY", (v) => Buffer.from(v, "base64").toString("utf8"));',
  '  const alert = read("HV_ALERT");',
  '  if ((written !== null && (typeof written !== "object" || Array.isArray(written))) || (alert !== null && (typeof alert !== "object" || Array.isArray(alert)))) throw new Error("not an object");',
  "  registry = { ...(written ?? {}), ...(alert ? { alert } : {}) };",
  "} catch {",
  "  registry = { unreadable: true };",
  "}",
  "export default registry;",
  "",
].join("\n");

/** What the command evaluates: glue the arguments, inflate, write each file under a folder of
 *  the run's own, import the entry. A path that leaves that folder is refused. No `$`, no quote
 *  but the double one: it travels as one argument, untouched. */
export const DECODER =
  'import{inflateRawSync as z}from"node:zlib";import{mkdirSync as m,writeFileSync as w}from"node:fs";import{tmpdir as t}from"node:os";import{dirname as d,join as j}from"node:path";import{pathToFileURL as u}from"node:url";' +
  'const r=j(t(),"hv-clock-"+process.pid),f=JSON.parse(z(Buffer.from(process.argv.slice(1).join(""),"base64")).toString("utf8"));' +
  'for(const[p,c]of Object.entries(f)){if(p.includes("..")||/^[\\\\/]/.test(p)||p.includes(":"))throw new Error("refused path: "+p);const a=j(r,p);m(d(a),{recursive:true});w(a,c)}' +
  `await import(u(j(r,"${ENTRY}")).href);`;

/** The command of every job. */
export const COMMAND = Object.freeze(["node", "--input-type=module", "-e", DECODER]);

const normal = (text) => String(text).replace(/\r\n/g, "\n");

/**
 * The files a run needs, [{rel, content}]: the same on every machine of the same harness. The
 * index of the modules' jobs is generated without a machine's default: a job of this kind of
 * clock names its provider (it was registered after targets named theirs).
 * @param {{sourceDir?: string, modules?: object[]}} [o]  recettes only
 */
export async function deliveryFiles({ sourceDir = HERE, modules } = {}) {
  const read = (name) => normal(readFileSync(join(sourceDir, name), "utf8"));
  const jobs = expectedFiles(modules ?? (await shippedJobModules()), {}).map((f) => ({ rel: f.rel, content: normal(f.content) }));
  return [
    // Without it Node reads a .js file as CommonJS first, then again as a module, with a warning.
    { rel: "package.json", content: '{ "type": "module" }\n' },
    { rel: ENTRY, content: START },
    { rel: RUN, content: read(RUN) },
    { rel: "worker.js", content: read("worker.js") },
    { rel: "jobs.js", content: REGISTRY_FROM_ENV },
    ...jobs,
  ];
}

/** What tells two deliveries apart: their files (paths and contents), and the command that
 *  unpacks them. The command is part of what a run executes: a decoder that changes is another
 *  delivery, whatever it carries. */
export function deliveryFingerprint(files, command = COMMAND) {
  return createHash("sha256").update(`${fingerprintOf(files)}\n${command.join("\n")}\n`).digest("hex");
}

/** The arguments that carry these files. */
export function pack(files) {
  const map = {};
  for (const f of [...files].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))) {
    const rel = f.rel.replace(/\\/g, "/");
    if (rel.includes("..") || rel.startsWith("/") || rel.includes(":")) throw new Error(`A delivered file's path stays inside the delivery: "${f.rel}".`);
    map[rel] = normal(f.content);
  }
  const packed = deflateRawSync(Buffer.from(JSON.stringify(map), "utf8"), { level: 9 }).toString("base64");
  const chunks = [];
  for (let i = 0; i < packed.length; i += CHUNK) chunks.push(packed.slice(i, i + CHUNK));
  return chunks;
}

/** The files a set of arguments carries (recettes, and reading a job back): [{rel, content}]. */
export function unpack(chunks) {
  const map = JSON.parse(inflateRawSync(Buffer.from(chunks.join(""), "base64")).toString("utf8"));
  return Object.entries(map).map(([rel, content]) => ({ rel, content }));
}

/** One call for a clock's module: the command, its arguments, and the delivery's fingerprint. */
export async function delivery() {
  const files = await deliveryFiles();
  return { command: [...COMMAND], args: pack(files), sha256: deliveryFingerprint(files), files: files.map((f) => f.rel) };
}
