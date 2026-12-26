// task.mjs - What the site's build task runs AT THE HOST (a Serverless Job, the official Node
// image, no privilege): the commit's archive read, the site installed and built, its image
// assembled without Docker (image.mjs) and pushed to the site's registry, a report left at each step.
//
// Delivered in the task's arguments with image.mjs (the harness's packer, scripts/clock/runtime/
// node-delivery.mjs, writes both then imports this file). Nothing here needs a privilege: files
// written, processes started, HTTP.
//
// What a run reads in its environment:
//   HV_BUILD_REGISTRY   the registry's host                         rg.fr-par.scw.cloud
//   HV_BUILD_SPACE      the site's registry namespace               hv-<project>-<suffix>
//   HV_BUILD_BASE       the base image, by its digest               docker.io/library/node@sha256:...
//   HV_BUILD_API        the provider's API                          https://api.scaleway.com
//   HV_BUILD_REGION, HV_BUILD_PROJECT, HV_BUILD_SECRETS_PATH        where the environment's values live
//   HV_BUILD_ENVIRONMENT  production | preview                      (given when the run starts)
//   HV_BUILD_SHA          the commit                                (given when the run starts)
//   HV_BUILD_TARGET       absent for the site; `process-<name>` for a process beside it (21/11/2026)
//   HV_BUILD_FOLDER       the process's folder in the repository    apps/<name>
//                       A process's run installs and builds that folder alone (its own pnpm
//                       workspace), never reads the site's values (a process receives its own at
//                       its container), and pushes `<space>/process-<name>:production-<commit>`:
//                       the folder under /app, started by its own `node <file>` start script.
//   HV_BUILD_KEY        the task's own key: a reference to Secret Manager, never a variable of the
//                       definition; taken out of the environment of every command started (pnpm,
//                       next), never written nor printed
//
// Each step has its exit code: what the person's machine reads even when no report could be left
// (builder.mjs, EXIT_CAUSES).
//   10 sources   11 tools (corepack, pnpm)   12 pnpm install   13 pnpm build
//   14 no standalone output   15 the environment's values   16 a process's start script
//   20 base image unreadable   21 registry: key refused   22 registry: a blob refused
//   23 the site's (or the process's) layer   24 registry: manifest

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import * as image from "./image.mjs";

const started = Date.now();
const env = process.env;
const KEY = env.HV_BUILD_KEY ?? "";
const REGISTRY = env.HV_BUILD_REGISTRY ?? "";
const SPACE = env.HV_BUILD_SPACE ?? "";
const BASE = env.HV_BUILD_BASE ?? "";
const ENVIRONMENT = env.HV_BUILD_ENVIRONMENT ?? "";
const SHA = (env.HV_BUILD_SHA ?? "").toLowerCase();
const TAG = `${ENVIRONMENT}-${SHA}`;
/** What this run builds: the site (no target), or a process beside it. */
const TARGET = env.HV_BUILD_TARGET ?? "";
const PROCESS = /^process-[a-z0-9][a-z0-9-]{0,62}$/.test(TARGET) ? TARGET : null;
const FOLDER = String(env.HV_BUILD_FOLDER ?? "").replace(/\/+$/, "");
/** Where the report and the image go: the site's under its tag, a process's under its own name. */
const REPORT_TAG = PROCESS ? `${PROCESS}-${TAG}` : TAG;
const IMAGE_REPOSITORY = PROCESS ?? "site";
/** Recettes only (a recette plays this file in its own process): a fake registry and a fake API,
 *  and commands that stand in for corepack and pnpm. A task at the provider has neither. */
const fetchImpl = globalThis.__HV_BUILD_FETCH__ ?? fetch;
const runImpl = globalThis.__HV_BUILD_RUN__ ?? null;

const say = (line) => console.log(`[build ${((Date.now() - started) / 1000).toFixed(1).padStart(6)} s] ${line}`);
const read = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

/** What the sandbox says of itself: capabilities, kernel, size. Facts for whoever reads a failure. */
function sandbox() {
  const status = read("/proc/self/status");
  const field = (name) => new RegExp(`^${name}:\\s*(.+)$`, "m").exec(status)?.[1]?.trim() ?? null;
  return { uid: typeof process.getuid === "function" ? process.getuid() : null, capEff: field("CapEff"), kernel: os.release(), cpus: os.cpus().length, memoryMb: Math.round(os.totalmem() / 1048576) };
}

const report = { tag: REPORT_TAG, ...(PROCESS ? { target: PROCESS, folder: FOLDER } : {}), environment: ENVIRONMENT, sha: SHA, startedAt: new Date(started).toISOString(), node: process.version, steps: [], running: null, versions: {}, sandbox: sandbox(), image: null, code: null, endedAt: null };

// The lowest free memory seen: what tells a build that lacks memory from one that fails otherwise.
let freeMin = os.freemem();
const watch = setInterval(() => {
  freeMin = Math.min(freeMin, os.freemem());
}, 2000);
watch.unref();

class Stop extends Error {
  constructor(code, message, output = "") {
    super(message);
    this.code = code;
    this.output = output;
  }
}

// The report, left in the site's registry beside its images: the person's machine reads it there
// (a task's logs live in the provider's console). Best effort: its absence never changes the
// exit code.
const reports = KEY && REGISTRY && SPACE ? image.openRegistry({ host: REGISTRY, repository: `${SPACE}/build-report`, credentials: { user: "nologin", secret: KEY }, fetchImpl, pauses: [0, 5000, 10000] }) : null;
let reportBroken = false;
async function leaveReport() {
  if (!reports || reportBroken) return;
  try {
    await image.pushReport(reports, REPORT_TAG, { ...report, memory: { totalMb: Math.round(os.totalmem() / 1048576), freeMinMb: Math.round(Math.min(freeMin, os.freemem()) / 1048576) }, seconds: Math.round((Date.now() - started) / 1000) });
  } catch (e) {
    reportBroken = true;
    say(`the report could not be left at the registry: ${e?.message ?? e}`);
  }
}

async function step(name, code, f) {
  const t = Date.now();
  say(`step ${name}: started`);
  report.running = name;
  await leaveReport();
  try {
    const detail = (await f()) ?? null;
    report.steps.push({ name, ok: true, ms: Date.now() - t, ...(detail ? { detail } : {}) });
    say(`step ${name}: done in ${((Date.now() - t) / 1000).toFixed(1)} s`);
  } catch (e) {
    const c = e instanceof Stop ? e.code : code;
    report.steps.push({ name, ok: false, ms: Date.now() - t, code: c, detail: String(e?.message ?? e).slice(0, 600), ...(e?.output ? { output: e.output } : {}) });
    say(`step ${name}: FAILED (code ${c}): ${e?.message ?? e}`);
    throw e instanceof Stop ? e : new Stop(c, String(e?.message ?? e), e?.output ?? "");
  }
}

// A working folder on the task's disk: /tmp is kept in memory in this sandbox.
let work = null;
for (const candidate of [env.HV_BUILD_DIR, "/hv-build", "/home/node/hv-build", join(os.tmpdir(), "hv-build")].filter(Boolean)) {
  try {
    mkdirSync(candidate, { recursive: true });
    work = candidate;
    break;
  } catch {
    // the next one
  }
}
const site = work ? join(work, "site") : null;
const home = work ? join(work, "home") : null;
const commandEnv = { ...env, CI: "1", COREPACK_ENABLE_DOWNLOAD_PROMPT: "0", NEXT_TELEMETRY_DISABLED: "1", ...(work ? { HOME: home, TMPDIR: join(work, "tmp"), XDG_DATA_HOME: join(home, ".local", "share"), XDG_CACHE_HOME: join(home, ".cache"), XDG_STATE_HOME: join(home, ".local", "state") } : {}) };
delete commandEnv.HV_BUILD_KEY;

/** One command, its output shown as it comes and its end kept for the report. The task's key is
 *  never in its environment. */
function run(command, args, { cwd, more = {}, minutes = 15 } = {}) {
  if (runImpl) return runImpl(command, args, { cwd, env: { ...commandEnv, ...more } });
  return new Promise((done) => {
    let tail = "";
    const keep = (chunk) => {
      process.stdout.write(chunk);
      tail = (tail + chunk.toString("utf8")).slice(-6000);
    };
    let child;
    try {
      child = spawn(command, args, { cwd, env: { ...commandEnv, ...more }, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      done({ code: null, signal: null, tail: `could not be started: ${e?.message ?? e}` });
      return;
    }
    const limit = setTimeout(() => child.kill("SIGKILL"), minutes * 60000);
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.on("error", (e) => {
      clearTimeout(limit);
      done({ code: null, signal: null, tail: `${tail}\ncould not be started: ${e?.message ?? e}` });
    });
    child.on("close", (code, signal) => {
      clearTimeout(limit);
      done({ code, signal, tail });
    });
  });
}
const must = (r, what) => {
  if (r.code !== 0) throw Object.assign(new Error(`${what} ended ${r.signal ? `killed by ${r.signal}` : `with code ${r.code}`}`), { output: r.tail.slice(-3000) });
  return r;
};

/** The environment's values, read at the provider with the task's own key: as the continuous
 *  integration's script reads them (ci/host-ci.mjs). {} when the environment has none yet. */
async function environmentValues() {
  const api = env.HV_BUILD_API || "https://api.scaleway.com";
  const base = `${api}/secret-manager/v1beta1/regions/${env.HV_BUILD_REGION}`;
  const ask = async (url) => {
    const r = await fetchImpl(url, { headers: { "X-Auth-Token": KEY } });
    const text = await r.text().catch(() => "");
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`the provider answered ${r.status} when the task read the ${ENVIRONMENT} values (${text.replace(/\s+/g, " ").slice(0, 160)})`);
    return JSON.parse(text);
  };
  const q = new URLSearchParams({ project_id: env.HV_BUILD_PROJECT ?? "", name: ENVIRONMENT, path: env.HV_BUILD_SECRETS_PATH ?? "", page_size: "100" });
  const found = ((await ask(`${base}/secrets?${q}`))?.secrets ?? []).find((s) => s.name === ENVIRONMENT && s.path === env.HV_BUILD_SECRETS_PATH);
  if (!found) return {};
  const v = await ask(`${base}/secrets/${found.id}/versions/latest_enabled/access`);
  if (!v) return {};
  const values = JSON.parse(Buffer.from(String(v.data ?? ""), "base64").toString("utf8"));
  if (!values || typeof values !== "object" || Array.isArray(values) || Object.values(values).some((x) => typeof x !== "string")) throw new Error(`the ${ENVIRONMENT} values of the site are not readable at the provider`);
  return values;
}

/** A process's start script, as its image runs it without pnpm: `node <file> [arguments]`, plain
 *  words only (no shell). The command, or null. */
export function startCommand(script) {
  const s = String(script ?? "").trim();
  if (!s || /[;&|<>$`"'(){}*?\\!#~=%]/.test(s)) return null;
  const words = s.split(/\s+/);
  return words[0] === "node" && words.length >= 2 && !words[1].startsWith("-") ? words : null;
}

let code = 0;
let pnpm = ["pnpm"];
/** Where the commands run: the site's root, or the process's own folder. */
let here = site;
try {
  say(`sandbox: uid ${report.sandbox.uid}, CapEff ${report.sandbox.capEff}, kernel ${report.sandbox.kernel}, ${report.sandbox.cpus} CPU, ${report.sandbox.memoryMb} MB`);

  await step("sources", 10, async () => {
    if (!work) throw new Error("no folder to write to in this task");
    if (!REGISTRY || !SPACE || !BASE) throw new Error("the task's definition does not say the registry, its namespace or the base image");
    if (!/^(production|preview)$/.test(ENVIRONMENT) || !/^[0-9a-f]{40}$/.test(SHA)) throw new Error("this run was not told its environment and its commit");
    if (TARGET && !PROCESS) throw new Error(`this run was told to build "${TARGET}", which is neither the site nor a process (process-<name>)`);
    if (PROCESS && (ENVIRONMENT !== "production" || !/^(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(FOLDER))) throw new Error("this process's run was not told its folder in the repository, or was told another environment than production");
    if (!KEY) throw new Error("the task's key is not in its environment (its reference to Secret Manager is missing or unreadable)");
    for (const d of [home, join(work, "tmp")]) mkdirSync(d, { recursive: true });
    const sources = image.openRegistry({ host: REGISTRY, repository: `${SPACE}/sources`, credentials: { user: "nologin", secret: KEY }, fetchImpl, pauses: [0, 5000, 10000, 20000, 30000] });
    let archive;
    try {
      archive = await image.readArtifact(sources, TAG);
    } catch (e) {
      throw new Stop(e?.step === "token" ? 21 : 10, `the commit's archive could not be read at the registry: ${e?.message ?? e}`);
    }
    const count = image.unpackArchive(archive, site);
    if (!existsSync(join(site, "package.json"))) throw new Error("the commit's archive has no package.json at its root");
    if (PROCESS) {
      here = join(site, ...FOLDER.split("/"));
      if (!existsSync(join(here, "package.json"))) throw new Error(`the commit has no ${FOLDER}/package.json: the process's folder is built as it is committed`);
    }
    return `${count.files} files of commit ${SHA.slice(0, 8)} (${archive.length} bytes) in ${work}${work.startsWith(os.tmpdir()) ? " (IN MEMORY: no other folder could be written)" : ""}${PROCESS ? `, the process's folder ${FOLDER}` : ""}`;
  });

  // A process never reads the site's values: it receives its own, at its container.
  let values = {};
  if (!PROCESS) {
    await step("values", 15, async () => {
      values = await environmentValues();
      return `${Object.keys(values).length} value(s) of ${ENVIRONMENT}`;
    });
  }

  await step("tools", 11, async () => {
    const enabled = await run("corepack", ["enable"], { cwd: here, minutes: 3 });
    if (enabled.code !== 0) pnpm = ["corepack", "pnpm"];
    let v = await run(pnpm[0], [...pnpm.slice(1), "--version"], { cwd: here, minutes: 5 });
    let how = enabled.code !== 0 ? " (corepack enable refused: started as `corepack pnpm`)" : "";
    if (v.code !== 0) {
      // Fallback: corepack could not provide pnpm; npm installs the version the site names.
      const wanted = /^pnpm@([\w.-]+)/.exec(JSON.parse(read(join(here, "package.json")) || read(join(site, "package.json")) || "{}").packageManager ?? "")?.[1] ?? "latest";
      must(await run("npm", ["install", "--global", `pnpm@${wanted}`], { cwd: here, more: { COREPACK_ENABLE_STRICT: "0" }, minutes: 5 }), `corepack did not provide pnpm, and npm install --global pnpm@${wanted}`);
      pnpm = ["pnpm"];
      v = must(await run("pnpm", ["--version"], { cwd: here, minutes: 3 }), "pnpm --version");
      how = " (corepack did not provide pnpm: installed by npm)";
    }
    report.versions.pnpm = v.tail.trim().split(/\r?\n/).pop();
    return `pnpm ${report.versions.pnpm}${how}`;
  });

  await step("install", 12, async () => {
    // A process's folder installs from its own lockfile when it has one (an agent does); a folder
    // with no dependency has none, and pnpm refuses a frozen install without it.
    const frozen = !PROCESS || existsSync(join(here, "pnpm-lock.yaml"));
    const flag = frozen ? "--frozen-lockfile" : "--no-frozen-lockfile";
    must(await run(pnpm[0], [...pnpm.slice(1), "install", flag], { cwd: here, minutes: 15 }), `pnpm install ${flag}`);
    return PROCESS && !frozen ? "no lockfile in the process's folder: installed without one" : null;
  });

  await step("build", 13, async () => {
    if (PROCESS) {
      // The process's own build (`tsc`, a syntax check), when its package.json has one.
      must(await run(pnpm[0], [...pnpm.slice(1), "run", "--if-present", "build"], { cwd: here, minutes: 25 }), "pnpm run build");
      return null;
    }
    // The environment's values, for the build only (the NEXT_PUBLIC_ ones are written into the code
    // sent to browsers, and pages rendered at build may read the database): never in the image.
    const more = { ...values, HYPERVIBE_STANDALONE: "1", NODE_ENV: "production", ...(ENVIRONMENT === "preview" ? { HYPERVIBE_PREVIEW: "1" } : {}) };
    must(await run(pnpm[0], [...pnpm.slice(1), "build"], { cwd: here, more, minutes: 25 }), "pnpm build");
    return null;
  });

  // How the process's image starts it: its own start script, as a plain `node <file>`.
  let command = ["node", "server.js"];
  if (PROCESS) {
    await step("entry", 16, async () => {
      let scripts = {};
      try {
        scripts = JSON.parse(read(join(here, "package.json")) || "{}").scripts ?? {};
      } catch {
        scripts = {};
      }
      const words = startCommand(scripts.start);
      if (!words) throw new Error(`the start script of ${FOLDER}/package.json is ${scripts.start ? `"${String(scripts.start).slice(0, 120)}"` : "missing"}: its image starts it as a plain \`node <file>\`, without pnpm nor a shell`);
      if (!existsSync(join(here, ...words[1].split("/")))) throw new Error(`the start script runs ${words[1]}, which is not in ${FOLDER} after its build`);
      command = words;
      return command.join(" ");
    });
  }

  if (!PROCESS) await step("standalone", 14, async () => {
    if (!existsSync(join(site, ".next", "standalone", "server.js"))) throw new Error('next.config must build the standalone output when HYPERVIBE_STANDALONE is set (output: "standalone"): the site\'s image needs it. The harness writes it (scripts/host/next-config.mjs).');
    try {
      report.versions.next = JSON.parse(read(join(site, "node_modules", "next", "package.json"))).version ?? null;
    } catch {
      report.versions.next = null;
    }
    return `next ${report.versions.next}`;
  });

  let layer = null;
  let written = null;
  await step("layer", 23, async () => {
    let entries;
    if (PROCESS) {
      // The process's folder whole, under /app: its code, what its build made, its node_modules.
      entries = image.folderEntries({ folder: here });
      if (!entries.some((e) => e.name === "app/package.json")) throw new Error("the layer would have no app/package.json");
    } else {
      const statics = join(site, ".next", "static");
      const publics = join(site, "public");
      entries = image.siteEntries({ standalone: join(site, ".next", "standalone"), statics: existsSync(statics) ? statics : null, publics: existsSync(publics) ? publics : null });
      if (!entries.some((e) => e.name === "app/server.js")) throw new Error("the layer would have no app/server.js");
    }
    written = image.writeLayer(entries, join(work, "layer.tar"), { uid: 1000, gid: 1000, mtime: Math.floor(started / 1000) });
    layer = image.compressLayer(join(work, "layer.tar"));
    report.layer = { ...written, compressed: layer.size, digest: layer.digest };
    return `${written.files} files, ${written.links} links, ${written.size} bytes, ${layer.size} compressed`;
  });

  const ref = image.parseReference(BASE);
  const source = image.openRegistry({ host: ref.host, repository: ref.repository, actions: "pull", fetchImpl });
  const destination = image.openRegistry({ host: REGISTRY, repository: `${SPACE}/${IMAGE_REPOSITORY}`, credentials: { user: "nologin", secret: KEY }, fetchImpl, pauses: [0, 5000, 10000, 20000, 30000] });

  await step("base-image", 20, async () => {
    const b = await image.readBase(source, ref.ref);
    return `${ref.repository}: ${b.manifest.layers.length} layers`;
  });

  await step("push", 22, async () => {
    try {
      report.image = await image.pushImage({
        source,
        destination,
        base: ref.ref,
        layer,
        diffId: written.diffId,
        tag: TAG,
        // As the module's Dockerfile says them; the user is the one the official image carries. A
        // process listens on the port its provider gives it (PORT), as its template does.
        settings: PROCESS
          ? { env: { NODE_ENV: "production", PORT: "8080" }, workdir: "/app", user: "node", command, port: 8080 }
          : { env: { NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", HOSTNAME: "0.0.0.0", PORT: "8080" }, workdir: "/app", user: "node", command: ["node", "server.js"], port: 8080 },
        createdAt: new Date().toISOString(),
        say,
      });
    } catch (e) {
      throw new Stop(e?.step === "token" ? 21 : e?.step === "manifest" ? 24 : e?.step === "base" ? 20 : 22, String(e?.message ?? e));
    }
    return `${REGISTRY}/${SPACE}/${IMAGE_REPOSITORY}:${TAG} ${report.image.digest.slice(0, 19)}, ${report.image.layers} layers, ${report.image.imageSize} bytes`;
  });
} catch (e) {
  code = e instanceof Stop ? e.code : 1;
}

clearInterval(watch);
report.running = null;
report.code = code;
report.endedAt = new Date().toISOString();
await leaveReport();
say(code === 0 ? "DONE: the image is pushed" : `STOPPED with code ${code}`);
process.exitCode = code;
