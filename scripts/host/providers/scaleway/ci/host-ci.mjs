#!/usr/bin/env node
// host-ci.mjs - What a project's continuous integration asks of its site's host. Scaleway's.
//
// Shipped by the host module (scripts/host/providers/scaleway/ci/, the module's pipeline()), and
// pushed into the folder where the forge keeps a project's CI scripts: by the administrator's
// harness in an organisation's projects, by the person's (/add-collab) in a project collaborators
// join. The project's workflows call it by that name whatever the host (CI_SCRIPT in
// scripts/host/contract.mjs): changing host changes this file, never the workflows. It speaks to
// the CI through the forge's ci-context.mjs, pushed next to it: it names no forge.
//
// It reads the three repository secrets the module's projectAccess() fills, under neutral names:
//   HOST_TOKEN  the secret key of a key limited to the site's Scaleway Project (rule 9)
//   HOST_SPACE  that project's identifier
//   HOST_SITE   the site: <region>/<namespace id>
// A value never comes as an argument (rule 2): the variables to write come from the neutral
// transport script (transport.mjs, which opened them in the same process), and a preview's own
// database address comes in the environment of the step, only its NAME given (--pass-env).
//
//   node host-ci.mjs deploy --environment production|preview [--pass-env NAME]...
//   node host-ci.mjs address
// and, for transport.mjs: the exported setVars(), readVars(), address().
//
// At Scaleway (scripts/host/providers/scaleway/SETUP.md#pipeline):
//   - Scaleway runs an image and builds nothing: this script builds it, here, with Docker, for
//     linux/amd64 (the only platform Scaleway runs), from the Dockerfile the harness wrote;
//   - the environment's values live in Scaleway's Secret Manager, one secret per environment. The
//     build sees them through a BuildKit secret (mounted the time of `next build` only, never
//     written into the image), and the container receives them whole, with its new image, in ONE
//     update: a container's variables are replaced as a whole by each update, and every update
//     redeploys it;
//   - the image is tagged `<environment>-<commit>`: the harness waits for THIS commit (rule 7);
//   - production follows the site's choice at each deployment, asleep when idle (the default) or
//     one instance always running (a tag the harness records on the site's namespace); a preview
//     always sleeps;
//   - a preview is built with HYPERVIBE_PREVIEW set: Scaleway does not keep previews out of search
//     engines, so the project's next.config answers X-Robots-Tag: noindex for that build (written
//     by the harness, scripts/host/next-config.mjs). Next.js computes its headers when it builds:
//     the build is what says it, never the container's variables;
//   - the registry's login takes the key on docker's standard input, never as an argument;
//   - after a production deployment, NEXT_PUBLIC_APP_URL is written where it is missing, with the
//     address Scaleway gave (read, never composed: rule 5), for the next build;
//   - the registry keeps the last five images of each environment;
//   - a preview of a site that has a sign-in (next-auth in its package.json) gets its OWN address
//     in AUTH_URL among its container's plain variables (21/11/2026): the previews share one set
//     of values, and each has its own address. A branch's first container learns it once it
//     exists, and gets it in a second update.
//
// Recettes only: HYPERVIBE_HOST_API (a fake API, on the loopback only, so that the key can never
// be sent anywhere else) and HYPERVIBE_HOST_DOCKER (a stand-in for docker, a .mjs).

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as ci from "./ci-context.mjs";

const API = (() => {
  const override = process.env.HYPERVIBE_HOST_API;
  return override && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(override) ? override : "https://api.scaleway.com";
})();
const ENVIRONMENTS = ["production", "preview"];
const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const isPublicVar = (name) => /^NEXT_PUBLIC_/.test(name);
const SITE_TAG = "hypervibe-site";
const REGISTRY_TAG = "hypervibe-registry:";
const BRANCH_TAG = "hypervibe-branch:";
const PRODUCTION = "web";
const PREVIEW_PREFIX = "pv-";
/** The site's choice, recorded by the harness (the module's alwaysOn): one instance of production always runs. */
const ALWAYS_ON_TAG = "hypervibe-always-on";
/** The size a site's container is created at, and the tag that says this harness settled it: the
 *  same pair and the same rule as a deployment from a person's machine (SITE_SIZE, SIZED_TAG and
 *  `unchosen` of build/builder.mjs; this file runs in a repository and imports nothing of the
 *  harness). Scaleway bills the size reserved while an instance runs, and gives a container created
 *  without a size 1 vCPU and 2 GB: four times this one. */
const SITE_SIZE = Object.freeze({ mvcpu_limit: 280, memory_limit_bytes: 512 * 1024 * 1024 });
const SIZED_TAG = "hypervibe-sized";
const unchosen = (c) => Number(c?.mvcpu_limit) === 1000 && Number(c?.memory_limit_bytes) >= 2e9 && Number(c?.memory_limit_bytes) <= 2.2e9;
/** Set for a preview's build: the project's next.config then answers X-Robots-Tag: noindex (the module's runtime(), nextConfig.noindexWhenEnv). */
const PREVIEW_ENV = "HYPERVIBE_PREVIEW";
const IMAGE = "site";
const APP_URL = "NEXT_PUBLIC_APP_URL";
/** The variable the sign-in library reads its site's address from (scripts/_auth-url.mjs). */
const AUTH_URL = "AUTH_URL";
/** Does the project being deployed have the sign-in library? Read in its package.json, here. */
function hasSignIn(cwd) {
  try {
    const pkg = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
    return Boolean(pkg?.dependencies?.["next-auth"] ?? pkg?.devDependencies?.["next-auth"]);
  } catch {
    return false;
  }
}
const KEEP_IMAGES = 5;
const SITE_ID = /^([a-z]{2}-[a-z]{3})\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** A refusal said to the person reading the run, as it is: never a stack. */
export class CiError extends Error {}

/** Who posts the site's secrets and renews its key: the harness that set up this chain, which this
 *  file cannot know (the same script serves a person's project and an organisation's). Both
 *  gestures are said (final review, 3.4: a person was sent to an administrator they do not have). */
const POSTS_THEM = "the harness that set up this chain posts them: /add-collab in a person's project, the administrator's provision-project.mjs mint-site-key in an organisation's";
const RENEWS_IT = "The harness that set up this chain renews it: /rotate-secret in a person's project, the administrator's /rotate-tokens in an organisation's.";

// ── the site, from the repository's secrets ─────────────────────────────────
function site() {
  const token = process.env.HOST_TOKEN?.trim();
  const project = process.env.HOST_SPACE?.trim();
  const id = process.env.HOST_SITE?.trim();
  const missing = [!token && "HOST_TOKEN", !project && "HOST_SPACE", !id && "HOST_SITE"].filter(Boolean);
  if (missing.length) {
    throw new CiError(`The repository has no ${missing.join(", ")}: ${POSTS_THEM}. Nothing was done.`);
  }
  const m = SITE_ID.exec(id);
  if (!m) throw new CiError(`HOST_SITE is not a Scaleway site (<region>/<namespace id>): nothing was done.`);
  ci.mask(token);
  return { token, project, id, region: m[1], nsId: m[2] };
}

// ── the API, with the site's own key ────────────────────────────────────────
const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
const pause = () => Number(process.env.HYPERVIBE_HOST_POLL_MS ?? 5000);

async function call(method, path, { query = {}, body, absentOk = false } = {}) {
  const s = site();
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
  const url = `${API}${path}${params.size ? `?${params}` : ""}`;
  const write = method !== "GET";
  let last = null;
  for (const delay of [0, 2000, 5000]) {
    await sleep(process.env.HYPERVIBE_HOST_API ? 0 : delay);
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: { "X-Auth-Token": s.token, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
    } catch (e) {
      last = new CiError(`Scaleway could not be reached (${String(e?.message || e)}).`);
      if (write) throw last;
      continue;
    }
    const text = await res.text().catch(() => "");
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (res.ok) return data ?? {};
    if (res.status === 404 && absentOk) return null;
    const where = `${method} ${path.split("?")[0]}`;
    if (res.status === 401 || res.status === 403) {
      throw new CiError(`Scaleway refused the site's key (${where}): it may have been revoked, renewed or expired, or it lacks a right. ${RENEWS_IT}`);
    }
    last = new CiError(`Scaleway answered ${res.status}${data?.message ? ` (${String(data.message).slice(0, 200)})` : ""} (${where}).`);
    if (![429, 502, 503, 504].includes(res.status) || (write && ![429, 503].includes(res.status))) throw last;
  }
  throw last;
}

async function all(path, key, query = {}) {
  const out = [];
  for (let page = 1; page < 200; page += 1) {
    const r = await call("GET", path, { query: { ...query, page, page_size: 100 } });
    const items = r?.[key] ?? [];
    out.push(...items);
    if (!items.length || out.length >= Number(r?.total_count ?? out.length)) break;
  }
  return out;
}

const C = (region) => `/containers/v1/regions/${region}`;
const R = (region) => `/registry/v1/regions/${region}`;
const S = (region) => `/secret-manager/v1beta1/regions/${region}`;

/** The site's namespace, read with ITS key: a key of another project stops here. */
async function namespace() {
  const s = site();
  const ns = await call("GET", `${C(s.region)}/namespaces/${s.nsId}`, { absentOk: true });
  if (!ns) throw new CiError(`The site ${s.id} does not exist at Scaleway (or not in the project this key opens): nothing was done.`);
  if (ns.project_id && ns.project_id !== s.project) throw new CiError("HOST_SPACE is not the project of the site HOST_SITE: nothing was done.");
  return ns;
}

// ── the environments' values, in Secret Manager ─────────────────────────────
async function envSecret(ns, environment) {
  const s = site();
  const path = `/hypervibe/${ns.name}`;
  const found = await all(`${S(s.region)}/secrets`, "secrets", { project_id: s.project, name: environment, path });
  return found.find((x) => x.name === environment && x.path === path) ?? null;
}

async function readEnv(ns, environment) {
  const s = site();
  const secret = await envSecret(ns, environment);
  if (!secret) return { secret: null, values: {}, revision: null };
  const v = await call("GET", `${S(s.region)}/secrets/${secret.id}/versions/latest_enabled/access`, { absentOk: true });
  if (!v) return { secret, values: {}, revision: null };
  let values;
  try {
    values = JSON.parse(Buffer.from(String(v.data ?? ""), "base64").toString("utf8"));
  } catch {
    values = null;
  }
  if (!values || typeof values !== "object" || Array.isArray(values) || Object.values(values).some((x) => typeof x !== "string")) {
    throw new CiError(`The ${environment} values of the site are not readable at Scaleway: nothing was deployed.`);
  }
  for (const [name, value] of Object.entries(values)) if (!isPublicVar(name) && value) ci.mask(value);
  return { secret, values, revision: Number.isFinite(Number(v.revision)) ? Number(v.revision) : null };
}

/** `readRevision`: the version these values were built from. A version another writer added in
 *  between (the harness on a person's machine, another run) was replaced by this one without being
 *  read: said, never left silent, as the host module says it. */
async function writeEnv(ns, environment, values, secret, readRevision = null) {
  const s = site();
  let sec = secret;
  if (!sec) {
    sec = await call("POST", `${S(s.region)}/secrets`, {
      body: { project_id: s.project, name: environment, path: `/hypervibe/${ns.name}`, type: "key_value", tags: [SITE_TAG], description: `Hypervibe: the ${environment} values of the site ${ns.name}` },
    });
  }
  const sorted = Object.fromEntries(Object.keys(values).sort().map((k) => [k, values[k]]));
  const made = await call("POST", `${S(s.region)}/secrets/${sec.id}/versions`, { body: { data: Buffer.from(JSON.stringify(sorted), "utf8").toString("base64"), disable_previous: true } });
  const mine = Number(made?.revision ?? 0);
  const keep = mine - 1;
  let crossed = false;
  for (const v of await all(`${S(s.region)}/secrets/${sec.id}/versions`, "versions")) {
    const revision = Number(v.revision);
    if (!Number.isFinite(revision)) continue;
    if (readRevision !== null && revision > readRevision && revision < mine) crossed = true;
    if (revision < keep && !["deleted", "scheduled_for_deletion"].includes(v.status)) {
      await call("DELETE", `${S(s.region)}/secrets/${sec.id}/versions/${revision}`, { absentOk: true }).catch(() => {});
    }
  }
  if (crossed) {
    throw new CiError(`The ${environment} values of the site were also changed by someone else at the same moment: this write went through and replaced theirs, without having read it. List the site's variables, and write again what is missing.`);
  }
}

function checkEnvironments(environments) {
  const envs = [...new Set(environments ?? [])];
  if (!envs.length || envs.some((e) => !ENVIRONMENTS.includes(e))) {
    throw new CiError(`Unknown environments: ${envs.join(", ") || "none"} (${ENVIRONMENTS.join(", ")}; development is the project's local .env).`);
  }
  return envs;
}

/** @returns {Promise<{written: Record<string, string[]>, readable: Record<string, string[]>}>} names only */
export async function setVars(vars, { environments }) {
  const envs = checkEnvironments(environments);
  const bad = Object.keys(vars ?? {}).filter((n) => !VAR_NAME.test(n));
  if (bad.length) throw new CiError(`Not a variable name: ${bad.join(", ")}.`);
  const ns = await namespace();
  const written = {};
  for (const environment of envs) {
    const { secret, values, revision } = await readEnv(ns, environment);
    await writeEnv(ns, environment, { ...values, ...Object.fromEntries(Object.entries(vars ?? {}).map(([k, v]) => [k, String(v)])) }, secret, revision);
    written[environment] = Object.keys(vars ?? {});
  }
  return { written, readable: {} };
}

/** A backup's read (rule 2: the caller seals the values; they are never printed). */
export async function readVars(environment) {
  const [env] = checkEnvironments([environment]);
  const ns = await namespace();
  return { values: (await readEnv(ns, env)).values, unreadable: [] };
}

// ── the containers ─────────────────────────────────────────────────────────
async function containers() {
  const s = site();
  return (await all(`${C(s.region)}/containers`, "containers", { namespace_id: s.nsId })).filter((c) => !c.namespace_id || c.namespace_id === s.nsId);
}

const endpointUrl = (c) => (c?.public_endpoint ? `https://${String(c.public_endpoint).replace(/^https?:\/\//, "").replace(/\/+$/, "")}` : null);

/** The same name as the host module gives a branch's preview: `pv-`, the branch readable, and a
 *  short digest of the whole branch. */
export function previewName(branch) {
  const slug = String(branch ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 20).replace(/-+$/, "");
  let h = 2166136261;
  for (const ch of String(branch ?? "")) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0;
  return `${PREVIEW_PREFIX}${slug || "branche"}-${h.toString(16).padStart(8, "0").slice(0, 6)}`;
}

// ── the address, read at the host ───────────────────────────────────────────
/** The production address, read (rule 5): a ready domain of the person's wins over Scaleway's
 *  own. null while the site was never deployed to production. */
export async function address() {
  const s = site();
  const prod = (await containers()).find((c) => c.name === PRODUCTION);
  const own = endpointUrl(prod);
  if (!own) return null;
  const domains = (await all(`${C(s.region)}/domains`, "domains", { container_id: prod.id })).filter((d) => d.container_id === prod.id && d.status === "ready");
  const mine = domains.map((d) => `https://${d.hostname}`);
  return { url: mine[0] ?? own, aliases: [...mine, own] };
}

// ── docker ──────────────────────────────────────────────────────────────────
function docker(args, { input, cwd, show = false } = {}) {
  const standIn = (process.env.HYPERVIBE_HOST_DOCKER ?? "").endsWith(".mjs") ? process.env.HYPERVIBE_HOST_DOCKER : null;
  const [command, lead] = standIn ? [process.execPath, [standIn]] : ["docker", []];
  const r = spawnSync(command, [...lead, ...args], {
    cwd,
    input,
    encoding: "utf8",
    stdio: [input === undefined ? "ignore" : "pipe", show ? "inherit" : "pipe", show ? "inherit" : "pipe"],
    timeout: 30 * 60 * 1000,
    windowsHide: true,
  });
  return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "", error: r.error ?? null };
}

const tail = (r) => `${r.stderr}\n${r.stdout}\n${r.error?.message ?? ""}`.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-2).join(" / ").slice(0, 300);

/** KEY='value' lines, as a POSIX shell reads them: every character kept, quotes included. */
const shellLine = (name, value) => `${name}='${String(value).split("'").join(`'"'"'`)}'`;

// ── deploy ──────────────────────────────────────────────────────────────────
/** After a production deployment: NEXT_PUBLIC_APP_URL where it is missing, with the address the
 *  host gave, for the next build. A value already there (a domain of the person's) is never
 *  replaced. Never fails the run. */
async function ensureAppUrl(ns) {
  try {
    const a = await address();
    if (!a) {
      ci.warning("The site has no production address yet: NEXT_PUBLIC_APP_URL was not written.");
      return null;
    }
    const missing = [];
    for (const environment of ENVIRONMENTS) {
      const { values } = await readEnv(ns, environment);
      if (!values[APP_URL]) missing.push(environment);
    }
    if (missing.length) {
      await setVars({ [APP_URL]: a.url }, { environments: missing });
      console.log(`${APP_URL} written (${missing.join(", ")}): ${a.url}. The next build carries it.`);
    }
    ci.notice("Site address", a.url);
    return a.url;
  } catch (e) {
    ci.warning(`${APP_URL} could not be checked: ${e.message}`);
    return null;
  }
}

/** The registry keeps the last KEEP_IMAGES images of each environment: every image is billed. */
async function pruneImages(registryId, environment, keepTag) {
  const s = site();
  try {
    const images = (await all(`${R(s.region)}/images`, "images", { namespace_id: registryId, name: IMAGE })).filter((i) => i.name === IMAGE);
    // An image a container of the site still runs is never pruned: every branch's preview shares
    // the `preview-` tags of this one image, and the five newest across all branches left the
    // preview of an older branch pointing at an image that was gone (review of 19/11/2026).
    const running = new Set((await containers()).map((c) => /:([^:/]+)$/.exec(String(c.image ?? ""))?.[1]).filter(Boolean));
    for (const image of images) {
      const tags = (await all(`${R(s.region)}/images/${image.id}/tags`, "tags", { order_by: "created_at_desc" }))
        .filter((t) => String(t.name ?? "").startsWith(`${environment}-`) && t.name !== keepTag && !running.has(String(t.name)))
        .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
      for (const t of tags.slice(KEEP_IMAGES - 1)) await call("DELETE", `${R(s.region)}/tags/${t.id}`, { absentOk: true });
    }
  } catch (e) {
    ci.warning(`The older images were not pruned: ${e.message}`);
  }
}

export async function deploy({ environment, passEnv = [], cwd = process.cwd() }) {
  if (!ENVIRONMENTS.includes(environment)) throw new CiError(`deploy takes --environment production or preview, not "${environment ?? ""}".`);
  for (const name of passEnv) {
    if (!VAR_NAME.test(name)) throw new CiError(`Not a variable name: ${name}.`);
    if (!process.env[name]) throw new CiError(`${name} is not in the environment of this step: nothing was deployed.`);
  }
  if (!existsSync(join(cwd, "Dockerfile"))) {
    throw new CiError("The project has no Dockerfile: the harness writes it with the host's files (the host module's runtime). Nothing was deployed.");
  }
  const s = site();
  // 1. The site, read with ITS key: a refused key stops here, before anything is built.
  const ns = await namespace();
  const registryId = (ns.tags ?? []).map(String).find((t) => t.startsWith(REGISTRY_TAG))?.slice(REGISTRY_TAG.length);
  if (!registryId) throw new CiError("The site records no image registry at Scaleway (its namespace's tags): the harness makes it with the site (/bootstrap in a person's project, the administrator's /new-project in an organisation's). Nothing was deployed.");
  const registry = await call("GET", `${R(s.region)}/namespaces/${registryId}`, { absentOk: true });
  if (!registry?.endpoint) throw new CiError("The site's image registry does not answer at Scaleway: nothing was deployed.");
  const made = ci.commit();
  if (!/^[0-9a-f]{40}$/i.test(made.sha ?? "")) throw new CiError("This run has no commit to deploy: nothing was deployed.");
  const tag = `${environment}-${made.sha.toLowerCase()}`;
  const image = `${registry.endpoint}/${IMAGE}:${tag}`;

  // 2. The environment's values, and those given by NAME for this deployment only.
  const { values } = await readEnv(ns, environment);
  for (const name of passEnv) {
    values[name] = process.env[name];
    ci.mask(process.env[name]);
  }

  // 3. Build and push, the key on docker's standard input, the values in a file of this run only.
  const version = docker(["--version"]);
  if (version.status !== 0) throw new CiError("This runner has no Docker: the site's image is built with it (the forge's Linux runners have it). Nothing was deployed.");
  const login = docker(["login", registry.endpoint.split("/")[0], "-u", "nologin", "--password-stdin"], { input: s.token });
  if (login.status !== 0) throw new CiError(`The image registry refused the site's key${tail(login) ? ` (${tail(login)})` : ""}. ${RENEWS_IT}`);
  const dir = mkdtempSync(join(tmpdir(), "hv-build-"));
  const file = join(dir, "buildenv");
  try {
    // A preview's build also says it is one: the build only, never the container's variables.
    const build = { ...values, ...(environment === "preview" ? { [PREVIEW_ENV]: "1" } : {}) };
    writeFileSync(file, `${Object.entries(build).map(([k, v]) => shellLine(k, v)).join("\n")}\n`, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(file, 0o600);
    } catch {
      // a file system without modes: the file lives in this run's own folder anyway
    }
    const built = docker(["buildx", "build", "--platform", "linux/amd64", "--provenance=false", "--secret", `id=buildenv,src=${file}`, "--tag", image, "--push", "."], { cwd, show: true });
    if (built.status !== 0) throw new CiError(`The ${environment} image could not be built or pushed: its log is above.`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // 4. The container gets the image and the whole environment in ONE update: one redeployment.
  //    Production also follows the site's choice, asleep when idle or one instance always on (the
  //    tag the harness's alwaysOn records on the namespace); a preview always sleeps.
  const env = Object.fromEntries(Object.entries(values).filter(([k]) => isPublicVar(k)));
  const secrets = Object.fromEntries(Object.entries(values).filter(([k]) => !isPublicVar(k)));
  const name = environment === "production" ? PRODUCTION : previewName(made.branch);
  const minScale = environment === "production" && (ns.tags ?? []).map(String).includes(ALWAYS_ON_TAG) ? 1 : 0;
  let container = (await containers()).find((c) => c.name === name) ?? null;
  // A preview of a site that has a sign-in: its own address, whatever the previews' shared values
  // say (see the header); known now for a branch's container that exists.
  const ownAddress = environment === "preview" && hasSignIn(cwd);
  if (ownAddress) {
    delete env[AUTH_URL];
    delete secrets[AUTH_URL];
    if (container && endpointUrl(container)) env[AUTH_URL] = endpointUrl(container);
  }
  if (container) {
    // A container made before 13/12/2026 has no size of its own: still at Scaleway's default, it is
    // brought to the harness's size in this same update, once; at any other size it was sized by
    // somebody and is kept. Marked either way, so that a size chosen later is never touched.
    const tags = (container.tags ?? []).map(String);
    const settle = !tags.includes(SIZED_TAG);
    const shrink = settle && unchosen(container);
    const body = { image, environment_variables: env, secret_environment_variables: secrets, ...(environment === "production" ? { min_scale: minScale } : {}), ...(settle ? { tags: [...tags, SIZED_TAG] } : {}), ...(shrink ? SITE_SIZE : {}) };
    await call("PATCH", `${C(s.region)}/containers/${container.id}`, { body });
    if (shrink) console.log(`The ${environment} container was at Scaleway's default size (1 vCPU, 2 GB), which nobody chose: brought once to 0.28 vCPU and 512 MB, the size this harness creates a site at. Scaleway bills the size reserved while an instance runs. A smaller container takes longer to wake (about 25 s for the first visit after a sleep, against about 16 s); a size chosen in Scaleway's console is kept by every later deployment.`);
  } else {
    container = await call("POST", `${C(s.region)}/containers`, {
      body: {
        namespace_id: s.nsId,
        name,
        image,
        environment_variables: env,
        secret_environment_variables: secrets,
        port: 8080,
        min_scale: minScale,
        max_scale: 5,
        timeout: "300s",
        privacy: "public",
        protocol: "http1",
        https_connections_only: true,
        ...SITE_SIZE,
        tags: [SITE_TAG, SIZED_TAG, ...(environment === "preview" && made.branch ? [`${BRANCH_TAG}${made.branch}`] : [])],
      },
    });
  }

  // 5. THIS deployment: the container runs this image, ready or in error, said as such.
  const deadline = Date.now() + 15 * 60 * 1000;
  let current = container;
  let given = false;
  for (;;) {
    current = await call("GET", `${C(s.region)}/containers/${container.id}`, { absentOk: true });
    if (!current) throw new CiError("The container disappeared while it was being deployed.");
    if (current.image === image && current.status === "ready") {
      const own = ownAddress ? endpointUrl(current) : null;
      // A branch's first container learns its address once it exists: given in one more update.
      if (!own || (current.environment_variables ?? {})[AUTH_URL] === own) break;
      if (!given) {
        await call("PATCH", `${C(s.region)}/containers/${container.id}`, { body: { environment_variables: { ...(current.environment_variables ?? {}), [AUTH_URL]: own } } });
        given = true;
      }
    }
    if (current.image === image && ["error", "locked"].includes(current.status)) {
      throw new CiError(`Scaleway could not start the ${environment} image: ${current.error_message ?? current.status}. The previous version, if any, keeps serving.`);
    }
    if (Date.now() >= deadline) throw new CiError(`The ${environment} container was still "${current.status}" after 15 minutes: look at it in Scaleway's console.`);
    await sleep(pause());
  }
  const url = endpointUrl(current);
  ci.output("url", url);
  ci.summary([`### ${environment === "production" ? "Production" : "Preview"}`, "", url]);
  // Said as the run's annotation too: a machine that follows the run through the forge reads it
  // there (scripts/forge: waitDeployment), never in the log.
  ci.notice("Deployment", url);
  console.log(url);
  const appUrl = environment === "production" ? await ensureAppUrl(ns) : null;
  await pruneImages(registryId, environment, tag);
  return { url, appUrl, image: tag };
}

// ── the command ─────────────────────────────────────────────────────────────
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

function isMain() {
  return launchedDirectly();
}

async function main(argv) {
  const [verb, ...rest] = argv;
  const flags = { passEnv: [] };
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === "--environment") flags.environment = rest[++i];
    else if (rest[i] === "--pass-env") flags.passEnv.push(rest[++i]);
    // An organisation's preview workflow asks for a fixed address (Enterprise 2.5.16, the workflow
    // names no host): here each branch already has its own container, whose address never changes.
    else if (rest[i] === "--fixed-address") flags.fixedAddress = true;
    else throw new CiError(`Unknown argument: ${rest[i]}.`);
  }
  if (verb === "deploy") return deploy(flags);
  if (verb === "address") {
    const a = await address();
    console.log(a ? a.url : "The site has no production address yet.");
    if (a) ci.output("url", a.url);
    return a;
  }
  throw new CiError("Usage: host-ci.mjs deploy --environment production|preview [--pass-env NAME]... | address");
}

if (isMain()) {
  try {
    await main(process.argv.slice(2));
  } catch (e) {
    ci.error(e instanceof CiError ? e.message : `host-ci.mjs stopped: ${e?.message || e}`);
    process.exitCode = 1;
  }
}
