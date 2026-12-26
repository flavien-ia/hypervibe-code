// fake-scaleway-build.mjs - What a site's build at Scaleway speaks to, in memory, for the recette
// of the host module's build (test-host-scaleway-build.mjs): the Serverless Jobs routes the build
// task uses, the registry's own protocol (rg.<region>.scw.cloud/v2, and its token service), and
// Docker Hub for the base image. A `fetch` handed in-process; every other route goes on to the
// fake of the site's APIs (fake-scaleway-host.mjs), which hands the rest to the fake account.
//
// A run that starts PLAYS THE REAL TASK (scripts/host/providers/scaleway/build/task.mjs), in this
// process, with what the provider would hand it: the definition's variables, the run's own, and
// its key through its reference to Secret Manager. Its network is this fake, its commands
// (corepack, pnpm) are stand-ins (`commands`). So the task's key is refused exactly what its
// policy does not give: a build that needs one right more fails here.
//
// It answers the way the real services answer where it matters: a registry refuses without a
// token (401 and a Bearer challenge), gives one against the key (Basic, user `nologin`), checks
// every blob's digest and every manifest's blobs; a key pushes only where its policy gives
// ContainerRegistryFullAccess; a run goes through `queued` to `succeeded` or `failed`, without an
// exit code when it went well (a real account, 20/11/2026); a run killed for lack of memory says
// `memory_usage_exceeded`; a run's own variables are added to the definition's.
//
//   const build = fakeScalewayBuild({ account, host, taskFile })
//   build.fetch                 -> hand to the module
//   build.definitions / runs / refs / repos   -> Maps, to inspect
//   build.finishesAfter = 2     -> reads of a run before it is played to its end
//   build.oomUnder = 8192       -> a run with less memory than this is killed for lack of memory
//   build.neverStarts = true    -> the provider ends the next run without starting it
//   build.maxStorage = 3000     -> the largest ephemeral storage a definition is given
//   build.commands = (command, args, {cwd, env}) => ({code, tail}) | null   -> a stand-in's answer
//                                  (null: the default stand-ins, which build a tiny standalone site)
//   build.seen                  -> what the task's commands received, the tokens asked, the writes

import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const JOBS = /^\/serverless-jobs\/v1alpha2\/regions\/([a-z]{2}-[a-z]{3})\/(job-definitions|job-runs|secrets)(\/.*)?$/;
const TOKENS = /^\/registry-internal\/v1\/regions\/([a-z]{2}-[a-z]{3})\/tokens$/;
const sha256 = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const OCI = "application/vnd.oci.image.manifest.v1+json";
const OCI_INDEX = "application/vnd.oci.image.index.v1+json";

export function fakeScalewayBuild({ account, host, taskFile }) {
  const definitions = new Map();
  const runs = new Map();
  const refs = new Map();
  const repos = new Map(); // "<host>/<repository>" -> {blobs, manifests}
  const uploads = new Map();
  const tokens = new Map();
  const seen = { commands: [], tokenRequests: [], keyAtRegistry: 0, pushes: [], played: 0 };
  const state = { finishesAfter: 2, oomUnder: 0, neverStarts: false, maxStorage: 5000, commands: null, hubDown: false };
  const json = (status, body, headers = {}) => new Response(status === 204 ? null : typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body ?? {}), { status, headers: { "content-type": "application/json", ...headers } });
  let stamp = 0;
  const now = () => new Date((stamp = Math.max(Date.now(), stamp + 1))).toISOString();
  const repo = (name) => {
    if (!repos.has(name)) repos.set(name, { blobs: new Map(), manifests: new Map() });
    return repos.get(name);
  };

  // ── Docker Hub: the official Node image, an index and its linux/amd64 manifest ──
  {
    const hub = repo("registry-1.docker.io/library/node");
    const layers = ["bin/", "usr/"].map((name) => {
      const tar = Buffer.alloc(1536);
      tar.write(name, 0);
      const gz = gzipSync(tar);
      hub.blobs.set(sha256(gz), gz);
      return { diff: sha256(tar), digest: sha256(gz), size: gz.length };
    });
    const config = Buffer.from(JSON.stringify({ architecture: "amd64", os: "linux", config: { Env: ["PATH=/usr/local/bin:/usr/bin", "NODE_VERSION=22.0.0"], Entrypoint: ["docker-entrypoint.sh"], Cmd: ["node"] }, rootfs: { type: "layers", diff_ids: layers.map((l) => l.diff) }, history: [] }));
    hub.blobs.set(sha256(config), config);
    const manifest = Buffer.from(JSON.stringify({ schemaVersion: 2, mediaType: OCI, config: { mediaType: "application/vnd.oci.image.config.v1+json", size: config.length, digest: sha256(config) }, layers: layers.map((l) => ({ mediaType: "application/vnd.oci.image.layer.v1.tar+gzip", size: l.size, digest: l.digest })) }));
    hub.manifests.set(sha256(manifest), { bytes: manifest, type: OCI });
    const index = Buffer.from(JSON.stringify({ schemaVersion: 2, mediaType: OCI_INDEX, manifests: [{ mediaType: OCI, digest: sha256(manifest), size: manifest.length, platform: { os: "linux", architecture: "amd64" } }] }));
    hub.manifests.set("22-alpine", { bytes: index, type: OCI_INDEX });
  }

  /** Who a key is, and what it may do: the account's own key everything, another its policies. */
  function bearerOf(secret) {
    const key = [...account.keys.values()].find((k) => k.secret_key === secret);
    if (!key) return null;
    const own = key.access_key === account.callerKey.accessKeyId;
    const rights = key.application_id ? account.rightsOf(key.application_id) : { sets: [], projects: [] };
    return { key, own, may: (set, projectId) => own || (rights.sets.includes(set) && (!projectId || rights.projects.includes(projectId))) };
  }

  // ── the registry's protocol ──
  async function registry(u, method, headers, body) {
    const hostName = u.host;
    const scaleway = /^rg\.([a-z]{2}-[a-z]{3})\.scw\.cloud$/.exec(hostName);
    const auth = headers.get("authorization") ?? "";
    if (auth.startsWith("Basic ")) seen.keyAtRegistry += 1;
    const holder = tokens.get(auth.replace(/^Bearer /, ""));
    if (!holder || holder.host !== hostName) {
      const realm = scaleway ? `https://api.scaleway.com/registry-internal/v1/regions/${scaleway[1]}/tokens` : "https://auth.docker.io/token";
      return json(401, { errors: [{ code: "UNAUTHORIZED" }] }, { "www-authenticate": `Bearer realm="${realm}",service="registry"` });
    }
    const m = /^\/v2\/(.+)\/(tags\/list|blobs\/uploads\/?|blobs\/uploads\/[\w-]+|blobs\/sha256:[0-9a-f]{64}|manifests\/[^/]+)$/.exec(u.pathname);
    if (!m) return json(404, "no such path");
    const name = m[1];
    const what = m[2];
    const write = !["GET", "HEAD"].includes(method);
    if (scaleway) {
      const space = host.registries && [...host.registries.values()].find((r) => r.name === name.split("/")[0] && r.region === scaleway[1]);
      if (!space) return json(404, { errors: [{ code: "NAME_UNKNOWN" }] });
      const may = holder.bearer.may(write ? "ContainerRegistryFullAccess" : "ContainerRegistryReadOnly", space.project_id) || holder.bearer.may("ContainerRegistryFullAccess", space.project_id);
      if (!may) return json(403, { errors: [{ code: "DENIED" }] });
    } else if (write) return json(403, { errors: [{ code: "DENIED" }] });
    if (!scaleway && state.hubDown) return json(429, { errors: [{ code: "TOOMANYREQUESTS" }] });
    const r = repo(`${hostName}/${name}`);
    const bytes = body === undefined || body === null ? Buffer.alloc(0) : Buffer.from(body);
    if (what === "tags/list") return json(200, { name, tags: [...r.manifests.keys()].filter((k) => !k.startsWith("sha256:")) });
    if (what.startsWith("blobs/sha256:")) {
      const b = r.blobs.get(what.slice(6));
      if (!b) return json(404, { errors: [{ code: "BLOB_UNKNOWN" }] });
      return method === "HEAD" ? new Response(null, { status: 200 }) : new Response(b, { status: 200 });
    }
    if (/^blobs\/uploads\/?$/.test(what) && method === "POST") {
      const id = randomUUID();
      uploads.set(id, Buffer.alloc(0));
      return json(202, "", { location: `/v2/${name}/blobs/uploads/${id}?_state=x` });
    }
    if (what.startsWith("blobs/uploads/") && method === "PUT") {
      const digest = u.searchParams.get("digest");
      if (sha256(bytes) !== digest) return json(400, { errors: [{ code: "DIGEST_INVALID" }] });
      r.blobs.set(digest, bytes);
      return json(201, "");
    }
    if (what.startsWith("manifests/")) {
      const ref = decodeURIComponent(what.slice(10));
      if (method === "PUT") {
        let j;
        try {
          j = JSON.parse(bytes.toString("utf8"));
        } catch {
          return json(400, { errors: [{ code: "MANIFEST_INVALID" }] });
        }
        for (const x of [j.config, ...(j.layers ?? [])]) {
          const b = r.blobs.get(x?.digest);
          if (!b || b.length !== x.size) return json(400, { errors: [{ code: "MANIFEST_BLOB_UNKNOWN", detail: x?.digest }] });
        }
        r.manifests.set(ref, { bytes, type: j.mediaType });
        r.manifests.set(sha256(bytes), { bytes, type: j.mediaType });
        seen.pushes.push({ repository: name, tag: ref, by: holder.bearer.own ? "account" : holder.bearer.key.application_id });
        // What the provider's own API shows of it: an image and its tag.
        if (scaleway) host.push(`${hostName}/${name}:${ref}`);
        return json(201, "", { "docker-content-digest": sha256(bytes) });
      }
      const man = r.manifests.get(ref);
      if (!man) return json(404, { errors: [{ code: "MANIFEST_UNKNOWN" }] });
      return new Response(man.bytes, { status: 200, headers: { "content-type": man.type, "docker-content-digest": sha256(man.bytes) } });
    }
    return json(405, "unexpected method");
  }

  // ── the task, played for real with stand-ins for its commands ──
  function standIns(command, args, { cwd, env }) {
    seen.commands.push({ command, args, env: { ...env } });
    const custom = state.commands?.(command, args, { cwd, env });
    if (custom) return { signal: null, tail: "", ...custom };
    if (command === "corepack") return { code: 0, signal: null, tail: "" };
    if (args.includes("--version")) return { code: 0, signal: null, tail: "11.1.1\n" };
    if (args.includes("install")) {
      mkdirSync(join(cwd, "node_modules", "next"), { recursive: true });
      writeFileSync(join(cwd, "node_modules", "next", "package.json"), '{"version":"15.5.29"}');
      return { code: 0, signal: null, tail: "Done" };
    }
    if (args.includes("build")) {
      mkdirSync(join(cwd, ".next", "standalone", "node_modules"), { recursive: true });
      mkdirSync(join(cwd, ".next", "static", "chunks"), { recursive: true });
      writeFileSync(join(cwd, ".next", "standalone", "server.js"), "console.log('site');\n");
      writeFileSync(join(cwd, ".next", "static", "chunks", "main.js"), "//\n");
      return { code: 0, signal: null, tail: "Compiled" };
    }
    return { code: 127, signal: null, tail: `${command}: not found` };
  }

  /** A definition as the API returns it: its variables sorted by name, whatever order they were
   *  written in (a map serialised by the provider), which a comparison must not read as a change. */
  const shown = (d) => ({ ...d, environment_variables: Object.fromEntries(Object.entries(d.environment_variables ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) });

  async function play(run, def) {
    if (state.neverStarts > 0) {
      state.neverStarts -= 1;
      Object.assign(run, { state: "interrupted", reason: "technical_error", exit_code: null, error_message: "" });
      return;
    }
    run.started_at = now();
    if (run.memory_limit < state.oomUnder) {
      Object.assign(run, { state: "failed", reason: "memory_usage_exceeded", exit_code: 137, error_message: "", terminated_at: now(), run_duration: "40s" });
      return;
    }
    // What the provider hands the run: each reference's version, under its variable's name.
    const handed = {};
    for (const ref of refs.values()) {
      if (ref.job_definition_id !== def.id) continue;
      const v = (host.versions.get(ref.secret_manager_id) ?? []).find((x) => String(x.revision) === String(ref.secret_manager_version));
      if (v?.data && v.status !== "disabled") handed[ref.env_var.name] = Buffer.from(String(v.data), "base64").toString("utf8");
      else {
        Object.assign(run, { state: "failed", reason: v ? "secret_disabled" : "secret_not_found", exit_code: null, error_message: "", terminated_at: now() });
        return;
      }
    }
    const work = mkdtempSync(join(tmpdir(), "hv-fake-build-"));
    const env = { ...def.environment_variables, ...run.environment_variables, ...handed, HV_BUILD_DIR: work };
    const before = {};
    for (const k of Object.keys(env)) {
      before[k] = process.env[k];
      process.env[k] = env[k];
    }
    const exitBefore = process.exitCode;
    const log = console.log;
    const said = [];
    console.log = (line) => said.push(String(line));
    globalThis.__HV_BUILD_FETCH__ = fakeFetch;
    globalThis.__HV_BUILD_RUN__ = async (command, args, o) => standIns(command, args, o);
    try {
      seen.played += 1;
      process.exitCode = 0;
      await import(`${pathToFileURL(taskFile).href}?run=${seen.played}-${Date.now()}`);
      const code = Number(process.exitCode ?? 0);
      // A run that went well has no exit code and no reason (a real account, 20/11/2026).
      Object.assign(run, code === 0 ? { state: "succeeded", exit_code: null, reason: null, error_message: "" } : { state: "failed", exit_code: code, reason: "exited_with_error", error_message: said.join("\n").slice(0, 200) });
    } finally {
      console.log = log;
      process.exitCode = exitBefore;
      delete globalThis.__HV_BUILD_FETCH__;
      delete globalThis.__HV_BUILD_RUN__;
      for (const k of Object.keys(env)) {
        if (before[k] === undefined) delete process.env[k];
        else process.env[k] = before[k];
      }
      rmSync(work, { recursive: true, force: true });
    }
    run.said = said;
    run.terminated_at = now();
    run.run_duration = "118s";
  }

  // ── Serverless Jobs ──
  async function jobs(m, u, method, headers, body) {
    const who = bearerOf(headers.get("x-auth-token"));
    if (!who) return json(401, { type: "denied_authentication", message: "authentication is denied" });
    const region = m[1];
    const kind = m[2];
    const seg = (m[3] ?? "").split("/").filter(Boolean);
    const denied = () => json(403, { type: "permissions_denied", message: "insufficient permissions: serverless jobs", details: [{ resource: "job", action: "write" }] });
    const q = u.searchParams;
    if (kind === "job-definitions") {
      if (!seg.length && method === "GET") {
        if (!who.may("ServerlessJobsFullAccess", q.get("project_id"))) return denied();
        const list = [...definitions.values()].filter((d) => d.region === region && d.project_id === q.get("project_id"));
        return json(200, { job_definitions: list.map(shown), total_count: list.length });
      }
      if (!seg.length && method === "POST") {
        if (!who.may("ServerlessJobsFullAccess", body.project_id)) return denied();
        if (!/^[a-z0-9][a-z0-9-]*$/.test(body.name ?? "")) return json(400, { type: "invalid_arguments", message: "invalid argument(s)", details: [{ argument_name: "name", reason: "constraint" }] });
        if (Number(body.local_storage_capacity) > state.maxStorage) return json(400, { type: "invalid_arguments", message: "invalid argument(s)", details: [{ argument_name: "local_storage_capacity", reason: "constraint", help_message: "too large for this memory" }] });
        if (JSON.stringify(body.environment_variables ?? {}).length > 20000) return json(400, { type: "invalid_arguments", message: "environment too large" });
        const d = { id: randomUUID(), region, created_at: now(), ...body };
        definitions.set(d.id, d);
        return json(200, shown(d));
      }
      const d = definitions.get(seg[0]);
      if (!d || d.region !== region) return json(404, { type: "not_found", message: "job definition not found" });
      if (!who.may("ServerlessJobsFullAccess", d.project_id)) return denied();
      if (seg.length === 1 && method === "GET") return json(200, shown(d));
      if (seg.length === 1 && method === "PATCH") {
        Object.assign(d, body, { updated_at: now() });
        return json(200, shown(d));
      }
      if (seg.length === 1 && method === "DELETE") {
        definitions.delete(d.id);
        for (const [id, r] of refs) if (r.job_definition_id === d.id) refs.delete(id);
        return json(204);
      }
      if (seg[1] === "start" && method === "POST") {
        const at = now();
        const run = { id: randomUUID(), job_definition_id: d.id, region, state: "queued", created_at: at, updated_at: at, started_at: null, terminated_at: null, run_duration: null, exit_code: null, error_message: "", reason: null, cpu_limit: d.cpu_limit, memory_limit: d.memory_limit, local_storage_capacity: d.local_storage_capacity, startup_command: d.startup_command, args: d.args, environment_variables: { ...d.environment_variables, ...(body.environment_variables ?? {}) } };
        Object.defineProperty(run, "_", { value: { reads: 0 }, enumerable: false });
        runs.set(run.id, run);
        return json(200, { job_runs: [run] });
      }
    }
    if (kind === "job-runs") {
      if (!seg.length && method === "GET") {
        const list = [...runs.values()].filter((r) => r.job_definition_id === q.get("job_definition_id")).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
        return json(200, { job_runs: list, total_count: list.length });
      }
      const run = runs.get(seg[0]);
      if (!run) return json(404, { type: "not_found", message: "job run not found" });
      if (run.state === "queued" || run.state === "running") {
        run._.reads += 1;
        if (run._.reads >= state.finishesAfter) await play(run, definitions.get(run.job_definition_id));
        else run.state = "running";
      }
      return json(200, run);
    }
    if (kind === "secrets") {
      if (!seg.length && method === "GET") return json(200, { secrets: [...refs.values()].filter((r) => r.job_definition_id === q.get("job_definition_id")) });
      if (!seg.length && method === "POST") {
        const made = (body.secrets ?? []).map((s) => {
          const r = { secret_id: randomUUID(), job_definition_id: body.job_definition_id, secret_manager_id: s.secret_manager_id, secret_manager_version: String(s.secret_manager_version), env_var: { name: s.env_var_name } };
          refs.set(r.secret_id, r);
          return r;
        });
        return json(200, { secrets: made });
      }
      const r = refs.get(seg[0]);
      if (!r) return json(404, { type: "not_found", message: "secret reference not found" });
      if (method === "PATCH") {
        Object.assign(r, { secret_manager_version: String(body.secret_manager_version), env_var: { name: body.env_var_name } });
        return json(200, r);
      }
      if (method === "DELETE") {
        refs.delete(r.secret_id);
        return json(204);
      }
    }
    return json(404, { type: "not_found", message: `no route ${method} ${u.pathname}` });
  }

  async function fakeFetch(url, init = {}) {
    const u = new URL(String(url));
    const method = String(init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers ?? {});
    if (u.host === "auth.docker.io") {
      const t = `hub-${randomUUID()}`;
      tokens.set(t, { host: "registry-1.docker.io", bearer: { own: false, key: {}, may: () => false } });
      return json(200, { token: t });
    }
    if (u.host === "api.scaleway.com" && TOKENS.test(u.pathname)) {
      const [user, secret] = Buffer.from(String(headers.get("authorization") ?? "").replace(/^Basic /, ""), "base64").toString("utf8").split(":");
      const bearer = user === "nologin" ? bearerOf(secret) : null;
      seen.tokenRequests.push({ scope: u.searchParams.get("scope"), known: Boolean(bearer), own: bearer?.own ?? null });
      if (!bearer) return json(401, { message: "denied" });
      const t = `rg-${randomUUID()}`;
      tokens.set(t, { host: `rg.${TOKENS.exec(u.pathname)[1]}.scw.cloud`, bearer });
      return json(200, { token: t });
    }
    if (/^rg\.[a-z]{2}-[a-z]{3}\.scw\.cloud$/.test(u.host) || u.host === "registry-1.docker.io") return registry(u, method, headers, init.body);
    const m = u.host === "api.scaleway.com" ? JOBS.exec(u.pathname) : null;
    if (m) return jobs(m, u, method, headers, init.body ? JSON.parse(String(init.body)) : {});
    return host.fetch(url, init);
  }

  return {
    fetch: fakeFetch,
    definitions,
    runs,
    refs,
    repos,
    seen,
    /** The bytes an artifact carries (the commit's archive, a report), as the registry holds them. */
    artifact(hostName, repository, tag) {
      const r = repos.get(`${hostName}/${repository}`);
      const man = r?.manifests.get(tag);
      if (!man) return null;
      return r.blobs.get(JSON.parse(man.bytes.toString("utf8")).layers[0].digest) ?? null;
    },
    set finishesAfter(n) {
      state.finishesAfter = n;
    },
    set oomUnder(n) {
      state.oomUnder = n;
    },
    /** The next n runs are never started by the provider (true: the next one). */
    set neverStarts(on) {
      state.neverStarts = on === true ? 1 : Number(on) || 0;
    },
    set maxStorage(n) {
      state.maxStorage = n;
    },
    set commands(f) {
      state.commands = f;
    },
    set hubDown(on) {
      state.hubDown = Boolean(on);
    },
  };
}
