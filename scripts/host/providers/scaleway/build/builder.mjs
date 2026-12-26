// builder.mjs - A site built and put online FROM THE PERSON'S MACHINE, by a task the host runs
// (a Serverless Job): no Docker anywhere, no forge automation. Decision of the author, 20/11/2026,
// after a real trial that day (a Next.js site built under the task's sandbox in 87 s, its image
// assembled and pushed without Docker, served by Serverless Containers: 181 s in all).
//
// One deployment, step by step:
//   1. the commit's archive (`git archive`: never the working tree, so nothing uncommitted and no
//      local secret travels) is pushed to the site's own registry, beside its images, as a small
//      artifact `sources:<environment>-<commit>`: the copy of the code outside the machine, too;
//   2. the task's key is found or made: an IAM application of its own, bounded to the site's
//      project (push to the registry, read the environment's values), never the account's key. Its
//      secret lives in Secret Manager and reaches the task by a REFERENCE: it is never in the
//      definition, nor in a run's variables, nor in its arguments;
//   3. the task's definition is found or made (one per site; its code, task.mjs and image.mjs,
//      travels in its arguments), and ONE run is started with this deployment's own variables
//      (its commit, its environment);
//   4. followDeployment follows THAT run (rule 7), reading the report the task leaves at each
//      step; a build that lacked memory is started again once, larger, and said; then the
//      container receives the image and the environment's values in ONE update (as the
//      continuous integration's script does), and is waited for until it serves this commit;
//   5. the older images, archives and reports of the environment are pruned, never one a
//      container runs.
//
// The same task builds a PROCESS beside the site (decision of the author, 21/11/2026: without a
// forge, the host builds the process's image as it builds the site's). One definition per site,
// one key, one registry, one archive of the commit: a run told its target (`HV_BUILD_TARGET`,
// `process-<its name>`) and its folder (`HV_BUILD_FOLDER`, `apps/<name>`) installs and builds that
// folder only, and pushes its image beside the site's (`<registry>/process-<name>:production-<commit>`).
// buildImage starts and follows such a run to its pushed image, and stops there: the process's own
// module gives the image to its container (scripts/process/providers/scaleway/).
//
// A preview of a site that has a sign-in receives its OWN address in AUTH_URL, in its container's
// variables, when it is deployed (21/11/2026): a preview has one address per branch, and the
// environment's values are one set for all of them. The commit's package.json says whether the site
// has a sign-in (`HV_BUILD_SIGN_IN` on the run). The first deployment of a branch learns its address
// once its container exists, and gives it in a second update.
//
// The module (index.mjs) hands its own readers over (`kit`): this file names no other capability
// and imports nothing outside the module's folder, so that a harness that ships no clock still
// ships it whole.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { EXIT, ProviderError } from "../../../../stack/contract.mjs";
import { openRegistry, pushArtifact, readReport } from "./image.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SETUP = "scripts/host/providers/scaleway/SETUP.md";

/** The official Node image, the one the module's Dockerfile builds on: the task runs it, and the
 *  site's image is its layers plus one. Floating on its tag, as the Dockerfile's is. */
export const NODE_IMAGE = "docker.io/library/node:22-alpine";
/** The task's sizes, the first by default: what the trial of 20/11/2026 ran a minimal Next.js
 *  site on (4 096 MB, 752 MB used at most). The second: the automatic fallback of a build that
 *  lacked memory, recorded on the site so that its later deployments start there. */
export const SIZES = Object.freeze([
  Object.freeze({ cpu_limit: 2240, memory_limit: 4096 }),
  Object.freeze({ cpu_limit: 4000, memory_limit: 8192 }),
]);
/** The ephemeral storage asked for, the first the provider accepts (its ceiling follows the memory). */
const STORAGE = [5000, 3000, 2000, 1000];
/** The longest a build may run at the provider. */
export const BUILD_SECONDS = 1800;
export const DEFINITION = "hv-build";
export const KEY_SECRET = "build-key";
export const KEY_VARIABLE = "HV_BUILD_KEY";
/** On the site's namespace: the size its builds start at, once one lacked memory. */
export const SIZE_TAG = "hypervibe-build-size:";
/** What the task's key may do, on its site's project only (rule 9): push to the site's registry
 *  (its images, and read the commit's archive there), and read the environment's values. */
export const BUILD_PERMISSIONS = Object.freeze(["ContainerRegistryFullAccess", "SecretManagerReadOnly", "SecretManagerSecretAccess"]);
/** A key that expires within this many days is renewed at the next deployment. */
export const RENEW_DAYS = 30;
/** A run the provider never started (interrupted, `technical_error`, no start date: 2 of the 4
 *  deployments tried on a real account on 20/11/2026) is no build failure: nothing ran. The same
 *  deployment is started again, this many starts at most, after these pauses. */
export const START_ATTEMPTS = 3;
const RESTART_PAUSES = [5000, 15000];
/** After the definition or its reference to the key was written, it is read back, then left this
 *  long before a run is started: both failures of 20/11/2026 followed such a write within a second,
 *  and five runs started by hand on the untouched definition all started. */
const SETTLE_MS = 3000;
const KEEP = 5;
const APP_URL = "NEXT_PUBLIC_APP_URL";
/** The variable the sign-in library reads its site's address from (scripts/_auth-url.mjs): named
 *  here, never imported, since this file imports nothing outside its module's folder. */
const AUTH_URL = "AUTH_URL";
/** What a run builds besides the site: a process beside it, by its full name. */
export const PROCESS_TARGET = /^process-[a-z0-9][a-z0-9-]{0,62}$/;
/** A process's folder, relative to the repository's root: plain names, never `..`. */
const FOLDER_PATH = /^(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
/** What every later run of a deployment carries as its first did (a start the provider missed, a
 *  larger size): what it builds, from which folder, and whether the site has a sign-in. */
const CARRIED = ["HV_BUILD_TARGET", "HV_BUILD_FOLDER", "HV_BUILD_SIGN_IN"];
const carriedOf = (run) => Object.fromEntries(CARRIED.filter((k) => run?.environment_variables?.[k] !== undefined && run.environment_variables[k] !== "").map((k) => [k, String(run.environment_variables[k])]));
/** The process a run builds, or null for the site. */
const targetOf = (run) => run?.environment_variables?.HV_BUILD_TARGET || null;
/** Where a build's image and report live: the site's `site:<environment>-<commit>`, a process's
 *  `process-<name>:production-<commit>` and its report `process-<name>-production-<commit>`. */
function placesOf(target, environment, sha) {
  const tag = `${environment}-${sha}`;
  return { repo: target ?? "site", tag, report: target ? `${target}-${tag}` : tag };
}

/** What a person is told before the first deployment, dated (rule 8). */
export const BUILD_FACTS = Object.freeze({
  checked: "2026-11-20",
  estimate: {
    minutes: [3, 8],
    measured: "3 to 6 minutes on a minimal Next.js site (one page, one API route), on 20/11/2026: 183 s then 336 s for two deployments of the same site, one file apart. The build task's own speed varied twofold between the two (137 s then 283 s, on its computing steps only), at the same size; the rest (the task's start, the container, the pruning) took some 50 s both times. A larger site takes longer",
  },
  cost: {
    perBuild: "about 0.01 EUR excl. VAT a build at the default size (2.24 vCPU and 4 GB for 5 minutes: 0.00001 EUR per vCPU-s and 0.000002 EUR per GB-s, Scaleway's public catalogue read on 19/11/2026), within the account's monthly free allowance (200 000 vCPU-s and 400 000 GB-s) for some two hundred builds",
    stored: "the last five images, archives and reports of each environment stay in the site's registry: 0.027 EUR per GB and month, a few cents",
    source: "https://www.scaleway.com/en/pricing/serverless/",
  },
});

/** What each exit code of the task means, and the gesture that follows. */
export const EXIT_CAUSES = Object.freeze({
  1: { step: "task", what: "the build task stopped on an error it did not expect", next: "read the task's log in the provider's console, then deploy again" },
  10: { step: "sources", what: "the task could not read or unpack the commit's archive", next: "deploy again; if it repeats, the commit may hold a file the archive cannot carry" },
  11: { step: "tools", what: "corepack or pnpm could not be started in the task (the npm registry unreachable, or a write refused)", next: "deploy again in a moment" },
  12: { step: "install", what: "`pnpm install --frozen-lockfile` failed in the task", next: "fix what its output says (a lockfile that does not match package.json: run `pnpm install` here and commit the lockfile), commit, then deploy again" },
  13: { step: "build", what: "`pnpm build` (next build) failed in the task", next: "fix what the end of its output says (run `pnpm lint` and `pnpm tsc --noEmit` here; a variable the build reads may be missing at the host), commit, then deploy again" },
  14: { step: "standalone", what: "the build ended without Next.js's standalone output", next: "let the harness write the host's files again (the site's Next.js configuration must build `output: \"standalone\"` when HYPERVIBE_STANDALONE is set), commit, then deploy again" },
  15: { step: "values", what: "the task could not read the environment's values at the provider", next: "deploy again with a renewed task key (--renew-build-key)" },
  20: { step: "base-image", what: "the official Node image could not be read at its registry (a rate limit, the network)", next: "deploy again in a few minutes" },
  21: { step: "registry", what: "the site's registry refused the task's key", next: "deploy again with a renewed task key (--renew-build-key)" },
  22: { step: "push", what: "the registry refused a part of the image", next: "deploy again; if it repeats, look at the registry's quota in the provider's console" },
  23: { step: "layer", what: "the site's layer could not be written", next: "deploy again; if it repeats, the build's output may be larger than the task's disk" },
  24: { step: "push", what: "the registry refused the image's manifest", next: "deploy again" },
  16: { step: "entry", what: "the process's start script is not a plain `node <file>` command (its image runs it without pnpm)", next: "write the start script of the process's package.json as `node <file>` (as the harness's templates do), commit, then deploy again" },
});

const said = (e) => String(e?.message ?? e);
const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
const ENDED_BADLY = new Set(["failed", "interrupted", "canceled", "cancelled"]);
/** How a run ended: true, false, or null while it has not. */
export const outcomeOf = (state) => (state === "succeeded" ? true : ENDED_BADLY.has(state) ? false : null);
/** A run the provider ended for lack of memory: its own reason, or the code of a killed process. */
/** Ended without ever starting: nothing of the task ran (a run a person cancelled is not one). */
export const neverStarted = (run) => outcomeOf(run?.state) === false && !run?.started_at && !["canceled", "cancelled"].includes(run?.state);
/** Two maps of variables hold the same pairs, in whatever order the API returns them. */
const sameMap = (a, b) => {
  const flat = (m) => JSON.stringify(Object.entries(m ?? {}).map(([k, v]) => [k, String(v)]).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)));
  return flat(a) === flat(b);
};
export const lackedMemory = (run) => run?.reason === "memory_usage_exceeded" || Number(run?.exit_code) === 137;

// ── the commit's archive ────────────────────────────────────────────────────
/**
 * The archive of ONE commit of the folder's repository (`git archive`: what is committed, nothing
 * else), with what the deployment needs to say of it.
 * @returns {{sha: string, branch: string|null, bytes: Buffer, uncommitted: number, root: string}}
 */
export function archiveCommit(dir, ref) {
  const git = (args, cwd = dir, opts = {}) => spawnSync("git", args, { cwd, windowsHide: true, maxBuffer: 1024 * 1024 * 1024, ...opts });
  const text = (r) => String(r.stdout ?? "").trim();
  const top = git(["rev-parse", "--show-toplevel"]);
  if (top.status !== 0) throw new ProviderError(EXIT.ERROR, `This folder is not a git repository (${dir}): a deployment sends ONE commit, never a folder as it is. Commit the project first. Nothing was deployed.`, { reason: "no-repository" });
  const root = text(top);
  const head = git(["rev-parse", "--verify", "--quiet", `${ref || "HEAD"}^{commit}`], root);
  if (head.status !== 0 || !/^[0-9a-f]{40}$/.test(text(head))) throw new ProviderError(EXIT.ERROR, `"${ref || "HEAD"}" is not a commit of this repository${ref ? "" : " (it has no commit yet)"}. Nothing was deployed.`, { reason: "no-commit" });
  const sha = text(head);
  // The files as the repository holds them, whatever this machine's git converts at checkout (a
  // Windows machine that turns line ends into CRLF would send them so to a Linux build): what a
  // clone made at the host would hold.
  const made = git(["-c", "core.autocrlf=false", "archive", "--format=tar.gz", sha], root);
  if (made.status !== 0 || !made.stdout?.length) throw new ProviderError(EXIT.ERROR, `git could not archive the commit ${sha.slice(0, 8)} (${String(made.stderr ?? "").trim().split("\n")[0].slice(0, 200)}). Nothing was deployed.`);
  if (made.stdout.length > 300 * 1024 * 1024) throw new ProviderError(EXIT.ERROR, `The commit's archive weighs ${Math.round(made.stdout.length / 1048576)} MB: too large to send (large files are committed in the repository). Nothing was deployed.`);
  // The branch: the one asked for, else the one checked out (a detached HEAD has none).
  const named = ref && ref !== "HEAD" && !/^[0-9a-f]{7,40}$/i.test(ref) ? ref.replace(/^refs\/heads\//, "") : null;
  const current = text(git(["rev-parse", "--abbrev-ref", "HEAD"], root));
  const dirty = text(git(["status", "--porcelain"], root)).split(/\r?\n/).filter(Boolean).length;
  return { sha, branch: named ?? (current && current !== "HEAD" ? current : null), bytes: made.stdout, uncommitted: dirty, root };
}

/** A file of ONE commit, as the repository holds it: its text, or null when the commit has none. */
function fileOfCommit(root, sha, path) {
  const r = spawnSync("git", ["-c", "core.autocrlf=false", "show", `${sha}:${path}`], { cwd: root, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? String(r.stdout ?? "") : null;
}

/** Does the commit's site have the sign-in library (next-auth, in its package.json)? Read in the
 *  commit, never in the working tree: what is built is what is said. */
export function signInOfCommit(root, sha) {
  try {
    const pkg = JSON.parse(fileOfCommit(root, sha, "package.json") ?? "{}");
    return Boolean(pkg?.dependencies?.["next-auth"] ?? pkg?.devDependencies?.["next-auth"]);
  } catch {
    return false;
  }
}

// ── the task's code, in its arguments ───────────────────────────────────────
const ENTRY = "task.mjs";
/** One argument's size, in characters of base64 (an argument is capped at 131 072 bytes on Linux). */
const CHUNK = 100_000;
/** What the task's command evaluates: glue the arguments, inflate, write each file under a folder
 *  of the run's own, import the entry. No `$`, no quote but the double one: it travels as one
 *  argument, untouched (the provider rewrites `$(NAME)` in what a run is given). */
export const DECODER =
  'import{inflateRawSync as z}from"node:zlib";import{mkdirSync as m,writeFileSync as w}from"node:fs";import{tmpdir as t}from"node:os";import{dirname as d,join as j}from"node:path";import{pathToFileURL as u}from"node:url";' +
  'const r=j(t(),"hv-build-code-"+process.pid),f=JSON.parse(z(Buffer.from(process.argv.slice(1).join(""),"base64")).toString("utf8"));' +
  'for(const[p,c]of Object.entries(f)){if(p.includes("..")||/^[\\\\/]/.test(p)||p.includes(":"))throw new Error("refused path: "+p);const a=j(r,p);m(d(a),{recursive:true});w(a,c)}' +
  `await import(u(j(r,"${ENTRY}")).href);`;
export const COMMAND = Object.freeze(["node", "--input-type=module", "-e", DECODER]);

/** The task's code as the definition carries it: its command, its arguments, and a fingerprint
 *  that changes when the code does (a harness update rewrites the definition at the next deployment). */
export function delivery() {
  const files = { "image.mjs": readFileSync(join(HERE, "image.mjs"), "utf8").replace(/\r\n/g, "\n"), [ENTRY]: readFileSync(join(HERE, "task.mjs"), "utf8").replace(/\r\n/g, "\n"), "package.json": '{ "type": "module" }\n' };
  const packed = deflateRawSync(Buffer.from(JSON.stringify(files), "utf8"), { level: 9 }).toString("base64");
  const args = [];
  for (let i = 0; i < packed.length; i += CHUNK) args.push(packed.slice(i, i + CHUNK));
  const fingerprint = createHash("sha256").update(JSON.stringify(files)).update(COMMAND.join("\n")).digest("hex").slice(0, 16);
  return { command: [...COMMAND], args, fingerprint };
}

// ── where the site's images live ────────────────────────────────────────────
async function registryPlace(kit) {
  if (!kit.site.registry) throw new ProviderError(EXIT.ERROR, "The site records no image registry at Scaleway (its namespace's tags): the harness makes it with the site. Nothing was deployed.");
  const g = await kit.api.getRegistry(kit.region, kit.site.registry);
  if (!g?.endpoint) throw new ProviderError(EXIT.ERROR, "The site's image registry does not answer at Scaleway. Nothing was deployed.");
  const endpoint = String(g.endpoint).replace(/^https?:\/\//, "").replace(/\/+$/, "");
  return { id: g.id, endpoint, host: kit.options.registryBase ?? endpoint.split("/")[0], space: endpoint.split("/").slice(1).join("/") || g.name };
}

/** One repository of the site's registry, opened with the ACCOUNT's key (the person's machine). */
const repositoryOf = (kit, place, name) => openRegistry({ host: place.host, repository: `${place.space}/${name}`, credentials: { user: "nologin", secret: kit.secretKey }, fetchImpl: kit.fetchImpl, pauses: kit.options.retryDelays ?? [0, 3000, 8000] });

// ── the task's own key (rule 9) ─────────────────────────────────────────────
const sameRules = (current, wanted) => current.length === wanted.length && wanted.every((w, i) => {
  const set = (a) => JSON.stringify([...(a ?? [])].sort());
  return set(current[i]?.permission_set_names) === set(w.permission_set_names) && set(current[i]?.project_ids) === set(w.project_ids);
});

const expiresSoon = (iso, now = Date.now()) => Boolean(iso) && iso !== "never" && Number.isFinite(Date.parse(iso)) && Date.parse(iso) - now < RENEW_DAYS * 86400000;

/**
 * The task's key, in service or made now: an IAM application of its own, a policy bounded to the
 * site's project, a key whose secret goes to Secret Manager and nowhere else. A key in service is
 * never read again; one that expires soon (RENEW_DAYS), or `renew`, gets a NEW key beside it, and
 * `retire()` removes the older keys and versions once the definition names the new version.
 */
async function ensureKey(kit, definition, { renew = false } = {}) {
  const { account, api, org, names, region, site } = kit;
  // A project's publishing key (an organisation's collaborator, decision of the author, 30/11/2026)
  // reaches no IAM: the task's key is the one the administrator prepared, in service, never made
  // nor renewed here.
  if (kit.options?.projectKey === true) {
    const secret = await api.findSecret(region, { projectId: site.project, name: KEY_SECRET, path: names.secretsPath });
    const versions = secret ? (await api.listVersions(region, secret.id)).filter((v) => !["deleted", "scheduled_for_deletion", "disabled"].includes(v.status)).map((v) => Number(v.revision)).filter(Number.isFinite) : [];
    const expires = definition?.environment_variables?.HV_BUILD_KEY_EXPIRES ?? null;
    if (secret && versions.length > 0 && expires && !renew && !expiresSoon(expires)) {
      return { secretId: secret.id, revision: Math.max(...versions), expiresAt: expires === "never" ? null : expires, made: false, retire: async () => {} };
    }
    throw new ProviderError(EXIT.NOT_CONFIGURED, `The build task of the site ${site.name} is not prepared, or its key ${expires && expiresSoon(expires) ? "expires soon" : "is missing"}: the administrator prepares it with the organisation's key (/share-project). Nothing was built.`, { reason: "admin-gesture" });
  }
  let bearer = await account.findApplication(org, names.buildBearer);
  if (bearer && bearer.id === kit.callerId) throw new ProviderError(EXIT.ERROR, `"${names.buildBearer}" is the bearer of the account's own key: a site's build never touches it.`);
  const held = bearer ? await account.keysOf(org, bearer.id) : [];
  const secret = await api.findSecret(region, { projectId: site.project, name: KEY_SECRET, path: names.secretsPath });
  const versions = secret ? (await api.listVersions(region, secret.id)).filter((v) => !["deleted", "scheduled_for_deletion", "disabled"].includes(v.status)).map((v) => Number(v.revision)).filter(Number.isFinite) : [];
  const expires = definition?.environment_variables?.HV_BUILD_KEY_EXPIRES ?? null;
  const inService = bearer && held.length > 0 && secret && versions.length > 0 && Boolean(expires);
  if (inService && !renew && !expiresSoon(expires)) {
    return { secretId: secret.id, revision: Math.max(...versions), expiresAt: expires === "never" ? null : expires, made: false, retire: async () => {} };
  }
  if (!bearer) bearer = await account.createApplication(org, names.buildBearer, `Hypervibe: the build task of the site ${site.name}`);
  const rules = [{ permission_set_names: [...BUILD_PERMISSIONS], project_ids: [site.project] }];
  const policy = await account.findPolicy(org, names.buildBearer);
  if (!policy) await account.createPolicy({ organizationId: org, name: names.buildBearer, description: `Hypervibe: rights of ${names.buildBearer}, on its site's project only`, applicationId: bearer.id, rules });
  else {
    if (policy.application_id !== bearer.id) await account.attachPolicy(policy.id, bearer.id);
    if (!sameRules(await account.rulesOf(policy.id), rules)) await account.setRules(policy.id, rules);
  }
  const expiresAt = await account.keyExpiry(org);
  const k = await account.createKey({ applicationId: bearer.id, description: `Hypervibe: build task of ${site.name}`, expiresAt, defaultProjectId: site.project });
  let revision;
  let holder = secret;
  try {
    holder ??= await api.createPlainSecret(region, { projectId: site.project, name: KEY_SECRET, path: names.secretsPath, description: `Hypervibe: the key of the build task of the site ${site.name}. Managed by the harness, not by hand.`, tags: [kit.siteTag] });
    revision = await api.addPlainVersion(region, holder.id, k.secretKey);
  } catch (e) {
    // A key nothing holds would stay valid and unreachable: taken back at once.
    await account.deleteKey(k.accessKey).catch(() => {});
    throw e;
  }
  return {
    secretId: holder.id,
    revision,
    expiresAt: k.expiresAt ?? expiresAt ?? null,
    made: true,
    renewed: held.length > 0,
    retire: async () => {
      for (const old of held) await account.deleteKey(old.accessKey).catch(() => {});
      for (const v of versions) if (v !== revision) await api.deleteVersion(region, holder.id, v).catch(() => {});
    },
  };
}

// ── the task's definition ───────────────────────────────────────────────────
const sizeIndexOf = (kit) => Math.min(SIZES.length - 1, Math.max(0, Number((kit.site.tags ?? []).map(String).find((t) => t.startsWith(SIZE_TAG))?.slice(SIZE_TAG.length) ?? 0) || 0));

async function findDefinition(kit) {
  const list = await kit.api.listJobDefinitions(kit.region, { projectId: kit.site.project });
  return list.find((d) => d.environment_variables?.HV_BUILD_SITE === kit.nsId) ?? null;
}

/** Found or made, then brought in line: its code (a harness update), its size, its variables, and
 *  its ONE reference to the key's version in service. Written only when something differs (the
 *  variables compared whatever their order: the API returns them sorted), and `changed` says so. */
async function ensureDefinition(kit, { place, key, existing, sizeIndex }) {
  const { api, region, site, names } = kit;
  const d = delivery();
  const size = SIZES[sizeIndex];
  const environment = {
    HV_BUILD_SITE: kit.nsId,
    HV_BUILD_REGISTRY: place.host,
    HV_BUILD_SPACE: place.space,
    HV_BUILD_BASE: NODE_IMAGE,
    HV_BUILD_API: kit.apiBase,
    HV_BUILD_REGION: region,
    HV_BUILD_PROJECT: site.project,
    HV_BUILD_SECRETS_PATH: names.secretsPath,
    HV_BUILD_CODE: d.fingerprint,
    // Not a secret: the day the task's key expires (the next deployment renews it before).
    HV_BUILD_KEY_EXPIRES: key.expiresAt ?? "never",
  };
  const body = (storage) => ({
    description: `Hypervibe: builds the site ${site.name} and pushes its image. Managed by the harness, not by hand.`,
    image_uri: NODE_IMAGE,
    ...size,
    ...(storage ? { local_storage_capacity: storage } : {}),
    startup_command: d.command,
    args: d.args,
    job_timeout: `${BUILD_SECONDS}s`,
    retry_policy: { max_retries: 0 },
    // Never a secret here: these are read in the provider's console.
    environment_variables: environment,
  });
  let def = existing;
  let changed = false;
  if (!def) {
    changed = true;
    let refused = null;
    for (const storage of STORAGE) {
      try {
        def = await api.createJobDefinition(region, { name: DEFINITION, project_id: site.project, ...body(storage) });
        break;
      } catch (e) {
        refused = e;
        if (!/local_storage|storage/i.test(said(e))) throw e;
      }
    }
    if (!def?.id) throw refused ?? new ProviderError(EXIT.ERROR, "Scaleway accepted the build task and named none: whether it exists is not known.", { state: "unknown" });
  } else {
    const same = sameMap(def.environment_variables, environment) && def.cpu_limit === size.cpu_limit && def.memory_limit === size.memory_limit && def.image_uri === NODE_IMAGE && JSON.stringify(def.args ?? []) === JSON.stringify(d.args);
    if (!same) {
      changed = true;
      def = (await api.updateJobDefinition(region, def.id, body(null))) ?? def;
    }
  }
  const refs = (await api.listJobSecretRefs(region, def.id)).filter((r) => r.env_var?.name === KEY_VARIABLE || r.env_var_name === KEY_VARIABLE);
  const [first, ...extra] = refs;
  for (const r of extra) await api.deleteJobSecretRef(region, r.secret_id ?? r.id);
  if (extra.length) changed = true;
  if (!first) {
    changed = true;
    await api.createJobSecretRef(region, def.id, { secretId: key.secretId, revision: key.revision, envVar: KEY_VARIABLE });
  } else if (first.secret_manager_id !== key.secretId) {
    changed = true;
    await api.deleteJobSecretRef(region, first.secret_id ?? first.id);
    await api.createJobSecretRef(region, def.id, { secretId: key.secretId, revision: key.revision, envVar: KEY_VARIABLE });
  } else if (String(first.secret_manager_version) !== String(key.revision)) {
    changed = true;
    await api.updateJobSecretRef(region, first.secret_id ?? first.id, { revision: key.revision, envVar: KEY_VARIABLE });
  }
  return { def, changed };
}

/** A definition just written is read back until the provider shows what was written (its code, and
 *  ONE reference to the key's version), then left a moment: a run is never started in the second
 *  that follows a write. Nothing is waited for when nothing was written. */
async function settle(kit, def, key) {
  const { api, region } = kit;
  const fingerprint = delivery().fingerprint;
  const wait = kit.options.settleSeconds !== undefined ? kit.options.settleSeconds * 1000 : (kit.options.pollSeconds ?? 5) > 0 ? SETTLE_MS : 0;
  for (let i = 0; i < 5; i += 1) {
    const back = await api.getJobDefinition(region, def.id);
    const refs = back ? (await api.listJobSecretRefs(region, def.id)).filter((r) => r.env_var?.name === KEY_VARIABLE || r.env_var_name === KEY_VARIABLE) : [];
    if (back?.environment_variables?.HV_BUILD_CODE === fingerprint && refs.length === 1 && String(refs[0].secret_manager_version) === String(key.revision)) break;
    await sleep(wait || 0);
  }
  await sleep(wait);
}

// ── 1 to 3: start ───────────────────────────────────────────────────────────
/**
 * Starts ONE deployment: the commit archived and pushed, the task's key and definition in place,
 * one run started. Returns at once: followDeployment waits for it.
 * @param {object} kit
 * @param {{environment: string, ref?: string, folder?: string, renewKey?: boolean, sizeIndex?: number}} o
 */
export async function startDeployment(kit, { environment, ref, folder, renewKey = false, sizeIndex } = {}) {
  const src = archiveCommit(folder ?? kit.projectDir, ref);
  if (environment === "preview" && !src.branch) throw new ProviderError(EXIT.ERROR, "A preview belongs to a branch, and this commit is on none (a detached HEAD): give the branch (--ref <branch>). Nothing was deployed.");
  const tag = `${environment}-${src.sha}`;
  const place = await registryPlace(kit);
  const pushed = await pushArtifact(repositoryOf(kit, place, "sources"), tag, src.bytes);
  // Whether the site has a sign-in, read in the commit: a preview's deployment gives it its own address.
  const carried = signInOfCommit(src.root, src.sha) ? { HV_BUILD_SIGN_IN: "1" } : {};
  const started = await startRun(kit, { place, environment, sha: src.sha, branch: src.branch, renewKey, sizeIndex, carried });
  return {
    id: started.run.id,
    sha: src.sha,
    environment,
    branch: src.branch,
    image: `${place.endpoint}/site:${tag}`,
    archive: { bytes: src.bytes.length, digest: pushed.blob },
    uncommitted: src.uncommitted,
    size: started.size,
    key: started.key,
    estimate: BUILD_FACTS.estimate,
    cost: BUILD_FACTS.cost,
  };
}

/** The task's key and definition in place, then ONE run for a commit whose archive is already at
 *  the registry (a first start, or a build started again at a larger size: `link` then names the
 *  deployment it continues). `carried`: what the run builds and how (CARRIED). */
async function startRun(kit, { place, environment, sha, branch, renewKey = false, sizeIndex, link = {}, carried = {} }) {
  const existing = await findDefinition(kit);
  const key = await ensureKey(kit, existing, { renew: renewKey });
  const index = sizeIndex ?? sizeIndexOf(kit);
  const { def, changed } = await ensureDefinition(kit, { place, key, existing, sizeIndex: index });
  await key.retire();
  if (changed) await settle(kit, def, key);
  const run = await kit.api.startJob(kit.region, def.id, { HV_BUILD_ENVIRONMENT: environment, HV_BUILD_SHA: sha, ...(branch ? { HV_BUILD_BRANCH: branch } : {}), ...carried, ...link });
  return { run, size: { ...SIZES[index] }, key: { made: key.made, renewed: key.renewed === true, expiresAt: key.expiresAt } };
}

/**
 * The build task of an organisation's site, PREPARED by its administrator with the organisation's
 * key, for a collaborator who publishes from their computer with the project's publishing key
 * (decision of the author, 30/11/2026, SETUP.md#project-publishing). That key reaches no IAM:
 * ensureKey then takes the task's key and its definition only as they are in service, and says
 * anything missing as the administrator's gesture. This is that gesture: the definition found or
 * made, its key (its own application, bounded to the site's project, valid as long as the
 * organisation lets a key live, a year by default) found or made, its secret in Secret Manager and
 * nowhere else, renewed when it expires within RENEW_DAYS (or `renew`); nothing is built, no run
 * is started. `inspect` reads, and makes nothing. Never with a project's own key.
 * @param {object} kit  the site's kit, opened with the organisation's key
 * @param {{renew?: boolean, inspect?: boolean}} [o]
 * @returns {Promise<{prepared: boolean, made: boolean, renewed: boolean, expiresAt: string|null,
 *   expiresSoon: boolean, definition: string|null}>}
 */
export async function prepareBuild(kit, { renew = false, inspect = false } = {}) {
  if (kit.options?.projectKey === true) {
    throw new ProviderError(EXIT.NOT_CONFIGURED, `The build task of the site ${kit.site.name} is prepared by the administrator, with the organisation's key: a project's publishing key prepares nothing. Nothing was changed.`, { reason: "admin-gesture" });
  }
  const existing = await findDefinition(kit);
  if (inspect) {
    const secret = await kit.api.findSecret(kit.region, { projectId: kit.site.project, name: KEY_SECRET, path: kit.names.secretsPath });
    const expires = existing?.environment_variables?.HV_BUILD_KEY_EXPIRES ?? null;
    const expiresAt = expires && expires !== "never" ? expires : null;
    return { prepared: Boolean(existing && secret && expires), made: false, renewed: false, expiresAt, expiresSoon: expiresSoon(expires), definition: existing?.id ?? null };
  }
  const place = await registryPlace(kit);
  const key = await ensureKey(kit, existing, { renew });
  const { def, changed } = await ensureDefinition(kit, { place, key, existing, sizeIndex: sizeIndexOf(kit) });
  await key.retire();
  if (changed) await settle(kit, def, key);
  return { prepared: true, made: key.made, renewed: key.renewed === true, expiresAt: key.expiresAt ?? null, expiresSoon: false, definition: def.id };
}

/**
 * Builds the image of a PROCESS beside the site, from ONE commit, by the site's own build task (the
 * same definition, key, registry and archive as the site's deployments), and follows that build to
 * its pushed image: nothing here touches a container. The process's module then gives the image to
 * its own container (scripts/process/providers/scaleway/).
 * @param {object} kit  the site's kit (scripts/host/providers/scaleway/index.mjs, siteBuildKit)
 * @param {{target: string, folder: string, ref?: string, timeoutSeconds?: number, onProgress?: Function}} o
 *   target: `process-<the process's name>`; folder: its folder in the repository (`apps/<name>`)
 * @returns {Promise<object>} the build's end (`state` "ready" with `image`, or "failed" / "timeout",
 *   said as followDeployment says them), with the commit's `sha` and the files not committed
 */
export async function buildImage(kit, { target, folder, ref, timeoutSeconds = BUILD_SECONDS + 300, onProgress = () => {} } = {}) {
  if (!PROCESS_TARGET.test(String(target ?? ""))) throw new ProviderError(EXIT.ERROR, `"${target}" is not a process the build task builds (process-<its name>). Nothing was built.`);
  const where = String(folder ?? "").replace(/\\/g, "/").replace(/^\.\/|\/+$/g, "");
  if (!FOLDER_PATH.test(where)) throw new ProviderError(EXIT.ERROR, `"${folder}" is not a folder of the repository (apps/<name>, never outside it). Nothing was built.`);
  const src = archiveCommit(kit.projectDir, ref);
  if (fileOfCommit(src.root, src.sha, `${where}/package.json`) === null) {
    throw new ProviderError(EXIT.ERROR, `The commit ${src.sha.slice(0, 8)} has no ${where}/package.json: the process's folder is built as it is committed. Commit it first (by name), then run this again. Nothing was built.`, { reason: "not-committed" });
  }
  const { tag } = placesOf(target, "production", src.sha);
  const place = await registryPlace(kit);
  await pushArtifact(repositoryOf(kit, place, "sources"), tag, src.bytes);
  const started = await startRun(kit, { place, environment: "production", sha: src.sha, branch: src.branch, carried: { HV_BUILD_TARGET: target, HV_BUILD_FOLDER: where } });
  const done = await followDeployment(kit, { run: started.run, timeoutSeconds, onProgress });
  return { ...done, sha: src.sha, folder: where, uncommitted: src.uncommitted, size: started.size, key: started.key };
}

// ── 4 and 5: follow, finish, prune ──────────────────────────────────────────
/** The latest run of the site's build task for a commit (and an environment, when given): the
 *  site's own, never a process's built by the same task. */
async function findRun(kit, { sha, environment }) {
  const def = await findDefinition(kit);
  if (!def) return null;
  const runs = await kit.api.listJobRuns(kit.region, { definitionId: def.id });
  const same = (a, b) => Boolean(a && b) && (a.startsWith(b) || b.startsWith(a));
  return runs.find((r) => !targetOf(r) && same(String(r.environment_variables?.HV_BUILD_SHA ?? ""), String(sha).toLowerCase()) && (!environment || r.environment_variables?.HV_BUILD_ENVIRONMENT === environment)) ?? null;
}

/** Is this identifier one of the site's build runs? (a wait by id may also name a container; a
 *  process's build, run by the same task, is never followed as a deployment of the site) */
export async function buildRun(kit, { id, sha, environment }) {
  if (id) {
    const run = await kit.api.getJobRun(kit.region, id).catch(() => null);
    return run?.environment_variables?.HV_BUILD_SHA && !targetOf(run) ? run : null;
  }
  return findRun(kit, { sha, environment });
}

/** Why a run that ended badly did, in a person's words: the step the task named, the end of what
 *  the failing command printed, and the gesture that follows. */
function failureOf(run, report, starts = 1) {
  const failed = (report?.steps ?? []).find((s) => !s.ok) ?? null;
  const code = failed?.code ?? (Number.isInteger(run?.exit_code) ? run.exit_code : null);
  const cause = EXIT_CAUSES[code] ?? null;
  if (!run?.started_at && !report) return { step: null, reason: `the provider could not start the build task (${run?.reason && run.reason !== "unknown_reason" ? run.reason : run?.state ?? "unknown"})${starts > 1 ? `, ${starts} attempts` : ""}: nothing of it ran`, next: "deploy again in a moment: nothing ran, nothing is to undo (the provider's status page says whether it has an incident)" };
  if (run?.reason === "timeout") return { step: report?.running ?? failed?.name ?? null, reason: `the build did not end within ${BUILD_SECONDS / 60} minutes${report?.running ? ` (it was at the step ${report.running})` : ""}`, next: "look at what the build does for so long (a page rendered at build that waits on a service), then deploy again" };
  return {
    step: failed?.name ?? cause?.step ?? report?.running ?? null,
    reason: `${cause?.what ?? `the build task ended ${run?.state ?? "badly"}${code !== null ? ` (code ${code})` : ""}`}${failed?.detail ? `: ${failed.detail}` : ""}`,
    next: cause?.next ?? "read the task's log in the provider's console, then deploy again",
    ...(failed?.output ? { output: String(failed.output).split(/\r?\n/).slice(-40).join("\n") } : {}),
    code,
  };
}

/** The plain variable that names the deployment which last updated a container (22/11/2026). */
export const DEPLOYMENT_VAR = "HYPERVIBE_DEPLOYMENT";

/** The size a site's container is created at: 0.28 vCPU and 512 MB, the pair this harness already
 *  runs its processes at (scripts/process/providers/scaleway). Scaleway bills the size RESERVED for
 *  as long as an instance runs, whatever the site uses of it, and gives a container created without
 *  a size 1 vCPU and 2 GB (its limits page, read on 13/12/2026). Until that day a site was created
 *  without one: four times this size, and twice what the harness announced. */
export const SITE_SIZE = Object.freeze({ mvcpu_limit: 280, memory_limit_bytes: 512 * 1024 * 1024 });
/** On a container whose size this harness has settled: at its creation, or at the first deployment
 *  of one made before 13/12/2026. Settled once: a size chosen by hand afterwards is never touched. */
export const SIZED_TAG = "hypervibe-sized";
/** A container nobody chose a size for: Scaleway's own default (2048 MB, read as megabytes or as
 *  mebibytes: its documentation and its API do not say the same unit). */
const unchosen = (c) => Number(c?.mvcpu_limit) === 1000 && Number(c?.memory_limit_bytes) >= 2e9 && Number(c?.memory_limit_bytes) <= 2.2e9;
/** A container's size as a person reads it, or null where the provider does not say it. The memory
 *  is read in the unit it was written in: a round count of megabytes (2 048 000 000 bytes) is said
 *  as it is, anything else in mebibytes. */
const megabytes = (bytes) => (bytes % 1e6 === 0 && bytes % (1024 * 1024) !== 0 ? bytes / 1e6 : Math.round(bytes / (1024 * 1024)));
export const sizeOf = (c) => (Number(c?.mvcpu_limit) > 0 && Number(c?.memory_limit_bytes) > 0 ? { mvcpu: Number(c.mvcpu_limit), memoryMB: megabytes(Number(c.memory_limit_bytes)) } : null);

/** Was `run` asked for after `other`? By their creation dates; false when they do not say. */
function askedAfter(run, other) {
  const [a, b] = [run?.created_at, other?.created_at];
  const [x, y] = [Date.parse(a), Date.parse(b)];
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  return x !== y ? x > y : String(a) > String(b);
}

/**
 * The later deployment of the same environment (and, for a preview, of the same container: one per
 * branch) that takes this one's place, or null (22/12/2026: the wait of an old deployment, run again,
 * put its image back over the newer version, and answered "ready"). What counts is the day each was
 * ASKED FOR, its first run's: a start made again later does not make a deployment newer. One whose
 * every run failed never reached the site and replaces nothing; one still building does, its own wait
 * puts it online. An older commit deployed again on purpose is a new deployment, hence the latest.
 * `serving`: the deployment the container names, looked at beside the list, which is one page long.
 */
async function laterDeployment(kit, { first, rootId, environment, branch, serving = null }) {
  const runs = first.job_definition_id ? await kit.api.listJobRuns(kit.region, { definitionId: first.job_definition_id }) : [];
  const firstRun = async (id) => runs.find((r) => r.id === id) ?? (await kit.api.getJobRun(kit.region, id).catch(() => null));
  const root = first.id === rootId ? first : await firstRun(rootId);
  const sameContainer = (r) => {
    const v = r?.environment_variables ?? {};
    if (!v.HV_BUILD_SHA || targetOf(r) || v.HV_BUILD_ENVIRONMENT !== environment) return false;
    return environment === "production" || kit.previewName(v.HV_BUILD_BRANCH) === kit.previewName(branch);
  };
  const alive = new Set(runs.filter((r) => sameContainer(r) && outcomeOf(r.state) !== false).map((r) => r.environment_variables.HV_BUILD_FIRST ?? r.id));
  if (serving) alive.add(String(serving));
  alive.delete(rootId);
  let latest = null;
  for (const id of alive) {
    const r = await firstRun(id);
    if (sameContainer(r) && askedAfter(r, root) && (!latest || askedAfter(r, latest))) latest = r;
  }
  return latest;
}

/** The container of an environment receives the image and the whole environment in ONE update
 *  (every update redeploys it), even when it already runs this image: its environment may have
 *  changed since (on 22/11/2026, a password chosen after the last deployment, deployed again at the
 *  same commit, never reached the site, which kept refusing it). Returns {container, previous}: the
 *  container as it was before (null for a new one), for the wait to tell THIS redeployment from
 *  the one before. Production follows the site's choice, asleep or always on. A container is created
 *  at the harness's size (SITE_SIZE); one made before the harness chose a size, still at the
 *  provider's default, is brought to it in the same update, once (`shrunk`, then SIZED_TAG). A
 *  preview of a site that has a sign-in (`ownAddress`) gets its own address in AUTH_URL, among its
 *  plain variables (an address is public), whatever the previews' shared values say: known here
 *  for a branch's container that exists, given after its creation otherwise (followDeployment).
 *  `later` (the deployment the container names -> the one that takes this one's place, or null) is
 *  asked last, right before the write: `{replacedBy}` is then the answer, and nothing is written. */
async function updateContainer(kit, { environment, branch, image, ownAddress = false, deployment = null, later = async () => null }) {
  const { api, region, nsId } = kit;
  const { values } = await kit.readEnv(environment);
  const env = Object.fromEntries(Object.entries(values).filter(([k]) => kit.isPublicVar(k)));
  // The deployment that updated the container, among its plain variables (an identifier, public):
  // a second wait on the same deployment finds it and redeploys nothing.
  if (deployment) env[DEPLOYMENT_VAR] = String(deployment);
  const secrets = Object.fromEntries(Object.entries(values).filter(([k]) => !kit.isPublicVar(k)));
  const name = environment === "production" ? kit.productionName : kit.previewName(branch);
  const minScale = environment === "production" && (kit.site.tags ?? []).map(String).includes(kit.alwaysOnTag) ? 1 : 0;
  const current = (await kit.containers()).find((c) => c.name === name) ?? null;
  if (current && deployment && current.image === image && (current.environment_variables ?? {})[DEPLOYMENT_VAR] === String(deployment)) return { container: current, previous: null };
  const replacedBy = await later((current?.environment_variables ?? {})[DEPLOYMENT_VAR] ?? null);
  if (replacedBy) return { replacedBy };
  if (ownAddress) {
    delete env[AUTH_URL];
    delete secrets[AUTH_URL];
    const own = current ? kit.endpointUrl(current) : null;
    if (own) env[AUTH_URL] = own;
  }
  if (current) {
    // The size is settled once per container. One that carries no mark was made before the harness
    // chose a size: at the provider's default (nobody chose it), it takes the harness's size in this
    // same update (no redeployment more); at any other size, somebody chose, and it is kept.
    const tags = (current.tags ?? []).map(String);
    const settle = !tags.includes(SIZED_TAG);
    const shrink = settle && unchosen(current);
    const container = (await api.updateContainer(region, current.id, { image, environment_variables: env, secret_environment_variables: secrets, ...(environment === "production" ? { min_scale: minScale } : {}), ...(settle ? { tags: [...tags, SIZED_TAG] } : {}), ...(shrink ? SITE_SIZE : {}) })) ?? current;
    return { container, previous: current, ...(shrink ? { shrunk: { from: sizeOf(current), to: sizeOf(SITE_SIZE) } } : {}) };
  }
  const made = await api.createContainer(region, {
    namespace_id: nsId,
    name,
    image,
    environment_variables: env,
    secret_environment_variables: secrets,
    port: 8080,
    ...SITE_SIZE,
    min_scale: minScale,
    max_scale: 5,
    timeout: "300s",
    privacy: "public",
    protocol: "http1",
    https_connections_only: true,
    tags: [kit.siteTag, SIZED_TAG, ...(environment === "preview" && branch ? [`${kit.branchTag}${branch}`] : [])],
  });
  return { container: made, previous: null };
}

/** After a production deployment: NEXT_PUBLIC_APP_URL where it is missing, with the address the
 *  host gave (read, never composed), for the next build. Never fails the deployment. */
async function ensureAppUrl(kit) {
  try {
    const url = (await kit.address()).url;
    const missing = [];
    for (const environment of ["production", "preview"]) if (!(await kit.readEnv(environment)).values[APP_URL]) missing.push(environment);
    if (missing.length) await kit.setVars({ [APP_URL]: url }, { environments: missing });
    return missing.length ? { written: missing, url } : null;
  } catch {
    return null;
  }
}

/** The registry keeps the last KEEP images, archives and reports of each environment: every one
 *  is billed. Never the tag a container runs, nor this deployment's. Best effort. A process's
 *  build prunes its own image and reports, and the archives (`target`). */
async function prune(kit, place, environment, keepTag, target = null) {
  const removed = [];
  try {
    const running = new Set((await kit.containers()).map((c) => String(c.image ?? "").split(":").pop()).filter(Boolean));
    const kinds = target
      ? [[target, `${environment}-`, keepTag], ["sources", `${environment}-`, keepTag], ["build-report", `${target}-${environment}-`, `${target}-${keepTag}`]]
      : [["site", `${environment}-`, keepTag], ["sources", `${environment}-`, keepTag], ["build-report", `${environment}-`, keepTag]];
    for (const [name, prefix, kept] of kinds) {
      const images = (await kit.api.listImages(kit.region, { namespaceId: place.id, name })).filter((i) => i.name === name);
      for (const im of images) {
        const tags = (await kit.api.listTags(kit.region, im.id))
          .filter((t) => String(t.name ?? "").startsWith(prefix) && t.name !== kept && !running.has(t.name))
          .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
        for (const t of tags.slice(KEEP - 1)) {
          await kit.api.deleteTag(kit.region, t.id);
          removed.push(`${name}:${t.name}`);
        }
      }
    }
  } catch {
    // What could not be pruned is pruned by a later deployment.
  }
  return removed;
}

/**
 * Follows THIS deployment to its end (rule 7): the task's run, then the container. It can be asked
 * again after a timeout, or from another process: everything is read at the provider.
 * A deployment is the run `deploy` returned AND every run that replaced it (a start the provider
 * missed, a larger size): each names it (HV_BUILD_FIRST) and its rank (HV_BUILD_RUN), so the
 * identifier a person holds stays good from the first call to the last, and is the `id` returned.
 * @param {object} kit
 * @param {{run: object, timeoutSeconds: number, onProgress?: (line: string) => void}} o
 * @returns {Promise<object>} a Deployment (scripts/host/contract.mjs), with `steps`, and for a
 *   failure `reason`, `step`, `output` (the end of the failing command's output) and `next`
 */
export async function followDeployment(kit, { run: first, timeoutSeconds, onProgress = () => {} }) {
  const every = (kit.options.pollSeconds ?? 5) * 1000;
  const deadline = Date.now() + timeoutSeconds * 1000;
  const place = await registryPlace(kit);
  const reports = repositoryOf(kit, place, "build-report");
  let run = first;
  let resized = null;
  let told = 0;
  let report = null;
  const environment = run.environment_variables?.HV_BUILD_ENVIRONMENT;
  const sha = String(run.environment_variables?.HV_BUILD_SHA ?? "");
  const branch = run.environment_variables?.HV_BUILD_BRANCH ?? null;
  const rootId = first.environment_variables?.HV_BUILD_FIRST ?? first.id;
  const rankOf = (r) => Number(r.environment_variables?.HV_BUILD_RUN ?? 1) || 1;
  /** The deployment's runs, the first one first. */
  const chain = async () => {
    const runs = first.job_definition_id ? await kit.api.listJobRuns(kit.region, { definitionId: first.job_definition_id }) : [];
    const mine = runs.filter((r) => r.id === rootId || r.environment_variables?.HV_BUILD_FIRST === rootId).sort((a, b) => rankOf(a) - rankOf(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    // Two waits on the same deployment may each have started a replacement of the same rank, in
    // the same instant: the first by identifier is THE run of that rank, for every wait. The other
    // builds the same commit for nothing, once, and is neither followed nor counted.
    const elected = mine.filter((r, i) => i === 0 || rankOf(mine[i - 1]) !== rankOf(r));
    return elected.length ? elected : [first];
  };
  // Asked again (after a timeout, from another process, with the first identifier): the run that
  // replaced it is the one to follow, and what already happened is read, never done twice.
  let runs = await chain();
  run = runs.at(-1);
  let missed = runs.filter((r) => r.id !== run.id && neverStarted(r)).length;
  const before = runs.find((r) => r.id !== run.id && lackedMemory(r));
  if (before) resized = { from: before.memory_limit, to: run.memory_limit };
  const pauses = kit.options.restartPauses ?? ((kit.options.pollSeconds ?? 5) > 0 ? RESTART_PAUSES : []);
  const ids = () => ({ id: rootId, ...(run.id !== rootId ? { run: run.id } : {}), ...(missed ? { attempts: missed + (neverStarted(run) ? 0 : 1) } : {}) });
  // What the deployment builds (the site, or a process beside it), carried by each of its runs.
  const carried = carriedOf(first);
  const target = targetOf(first);
  const where = placesOf(target, environment, sha);
  const tag = where.tag;
  const image = `${place.endpoint}/${where.repo}:${tag}`;
  const head = { sha, environment, ...(branch ? { branch } : {}), ...(target ? { target } : {}) };
  const stepsOf = (r) => (r?.steps ?? []).map((s) => ({ name: s.name, ok: s.ok, seconds: Math.round(s.ms / 100) / 10 }));
  const tell = (r) => {
    // A run started again (a larger size) starts its report again: its steps are told from the first.
    const steps = r?.tag === where.report ? r.steps ?? [] : [];
    if (steps.length < told) told = 0;
    for (const s of steps.slice(told)) onProgress(`build: ${s.name} ${s.ok ? "done" : "FAILED"} (${Math.round(s.ms / 100) / 10} s)`);
    told = steps.length;
  };
  onProgress(`build task started (${run.id}) for commit ${sha.slice(0, 8)}, ${target ? `the process ${target.slice("process-".length)}` : environment}`);
  for (;;) {
    run = (await kit.api.getJobRun(kit.region, run.id)) ?? run;
    report = (await readReport(reports, where.report, { absentOk: true }).catch(() => null)) ?? report;
    if (report?.startedAt && run.started_at && Date.parse(report.startedAt) < Date.parse(run.created_at ?? run.started_at) - 1000) report = null; // a former run's report of the same commit
    tell(report);
    const ended = outcomeOf(run.state);
    if (ended === true) break;
    if (ended === false) {
      // A run the provider never started: nothing ran, nothing is to undo. The same deployment is
      // started again, START_ATTEMPTS starts at most, on the definition as it is (never rewritten
      // here), and it is said. Another wait may have done it already: its run is then followed.
      if (neverStarted(run)) {
        runs = await chain();
        if (runs.at(-1).id !== run.id) {
          run = runs.at(-1);
          report = null;
          told = 0;
          continue;
        }
        missed = runs.filter(neverStarted).length || 1;
        if (missed < START_ATTEMPTS) {
          onProgress(`the provider did not start the build task (${run.reason && run.reason !== "unknown_reason" ? run.reason : run.state}): nothing ran, new attempt ${missed + 1} of ${START_ATTEMPTS}`);
          await sleep(pauses[missed - 1] ?? 0);
          // Another wait on the same deployment may have started the replacement during the pause:
          // it is looked for before one is made, and followed.
          runs = await chain();
          if (runs.at(-1).id !== run.id) {
            run = runs.at(-1);
            report = null;
            told = 0;
            continue;
          }
          const rank = runs.length + 1;
          const made = await kit.api.startJob(kit.region, run.job_definition_id, { HV_BUILD_ENVIRONMENT: environment, HV_BUILD_SHA: sha, ...(branch ? { HV_BUILD_BRANCH: branch } : {}), ...carried, HV_BUILD_FIRST: rootId, HV_BUILD_RUN: String(rank) });
          // ... and when both made one in the same instant, both follow the same (see `chain`).
          run = (await chain()).find((r) => rankOf(r) === rank) ?? made;
          report = null;
          told = 0;
          continue;
        }
        return { state: "failed", ...ids(), ...head, ...failureOf(run, null, missed), steps: [], logs: `${SETUP}#logs` };
      }
      // A build that lacked memory is started again ONCE, at the next size, and the site remembers it.
      const index = SIZES.findIndex((s) => s.memory_limit === run.memory_limit);
      if (lackedMemory(run) && !resized && index >= 0 && index < SIZES.length - 1) {
        resized = { from: SIZES[index].memory_limit, to: SIZES[index + 1].memory_limit };
        onProgress(`the build lacked memory at ${resized.from} MB: started again with ${resized.to} MB (recorded for this site's later deployments)`);
        await kit.recordSize(index + 1);
        run = (await startRun(kit, { place, environment, sha, branch, sizeIndex: index + 1, carried, link: { HV_BUILD_FIRST: rootId, HV_BUILD_RUN: String((await chain()).length + 1) } })).run;
        report = null;
        told = 0;
        continue;
      }
      const why = failureOf(run, report);
      return { state: "failed", ...ids(), ...head, ...why, steps: stepsOf(report), ...(resized ? { resized } : {}), ...(lackedMemory(run) ? { memory: `the build lacked memory at ${run.memory_limit} MB, the largest size the harness asks for` } : {}), logs: `${SETUP}#logs` };
    }
    if (Date.now() >= deadline) return { state: "timeout", ...ids(), ...head, reason: `the build task is still ${run.state}${report?.running ? ` (step ${report.running})` : ""} after ${timeoutSeconds} s: wait for it again with the same identifier`, steps: stepsOf(report), ...(resized ? { resized } : {}) };
    await sleep(every);
  }
  // The image exists at the registry, said by the provider itself, before a container is given it.
  const pushed = (await kit.api.listImages(kit.region, { namespaceId: place.id, name: where.repo })).find((i) => i.name === where.repo);
  const tags = pushed ? await kit.api.listTags(kit.region, pushed.id) : [];
  if (!tags.some((t) => t.name === tag)) return { state: "failed", ...ids(), ...head, step: "push", reason: `the build task ended well and the site's registry shows no image ${where.repo}:${tag}`, next: "deploy again", steps: stepsOf(report) };
  // A process's image: built and pushed, which is all this task does for it. Its own module gives
  // it to its container.
  if (target) {
    const removed = await prune(kit, place, environment, tag, target);
    onProgress(`image pushed: ${image}`);
    return { state: "ready", ...ids(), ...head, image, steps: stepsOf(report), seconds: report?.seconds ?? null, ...(resized ? { resized } : {}), ...(removed.length ? { pruned: removed } : {}) };
  }
  onProgress("image pushed: the container receives it");
  // A preview of a site that has a sign-in: its own address, in AUTH_URL (see the header).
  const ownAddress = environment === "preview" && carried.HV_BUILD_SIGN_IN === "1";
  const later = (serving) => laterDeployment(kit, { first, rootId, environment, branch, serving });
  const canceled = (r) => {
    const by = { id: r.id, sha: String(r.environment_variables?.HV_BUILD_SHA ?? "") };
    onProgress(`not put online: a later deployment takes its place (${by.id}, commit ${by.sha.slice(0, 8)})`);
    return {
      state: "canceled",
      ...ids(),
      ...head,
      replacedBy: by,
      reason: `a later deployment of ${environment === "production" ? "production" : `the preview of ${branch}`} takes the place of this one (${by.id}, commit ${by.sha.slice(0, 8)}): this one is not put online over it, and the site was not touched`,
      next: `nothing is to repair: follow the later one (wait --id ${by.id}). To put the commit ${sha.slice(0, 8)} back online on purpose, deploy it again: deploy --ref ${sha}${environment === "preview" ? ` --environment preview, from the branch ${branch}` : ""} (a new deployment, hence the latest)`,
      steps: stepsOf(report),
    };
  };
  const update = await updateContainer(kit, { environment, branch, image, ownAddress, deployment: rootId, later });
  if (update.replacedBy) return canceled(update.replacedBy);
  let { container, previous, shrunk } = update;
  // Said with the deployment's answer, once: the container was at a size nobody chose.
  const siteResized = shrunk
    ? { ...shrunk, note: "This container was at Scaleway's default size, which nobody chose: it is brought, once, to the size this harness creates a site at. Scaleway bills the size reserved while an instance runs, whatever the site uses. A smaller container takes longer to wake: the first visit after a sleep waits about 25 s at this size, against about 16 s before (one measure each); `always-on --on` keeps one instance running and removes that wait, and its answer says what it costs at this size. A site that needs more: Scaleway's console, the container, its resources; a size chosen there is kept by every later deployment." }
    : null;
  // The same image deployed again: "ready" counts only once THIS redeployment has shown, by a state
  // other than ready or by a newer update date. Before it, the container still says the previous one.
  const sameImage = previous?.image === image;
  // The update's own answer counts too: a container it shows other than ready is redeploying.
  let redeployed = !sameImage || Boolean(container?.status && container.status !== "ready");
  let given = null;
  for (;;) {
    container = (await kit.api.getContainer(kit.region, container.id)) ?? container;
    // A later deployment updated the container while this one was waited for: said at once, rather
    // than waiting to the end for an image that will not come back.
    const serving = (container.environment_variables ?? {})[DEPLOYMENT_VAR];
    if (serving && serving !== rootId) {
      const by = await later(serving);
      if (by) return canceled(by);
    }
    const out = { ...ids(), container: container.id, url: kit.endpointUrl(container), ...head };
    if (!redeployed && (container.status !== "ready" || (container.updated_at && container.updated_at !== previous?.updated_at))) redeployed = true;
    if (container.image === image && container.status === "ready" && redeployed) {
      if (ownAddress) {
        const own = kit.endpointUrl(container);
        // A branch's first container learns its address once it exists: given now, in one more
        // update (it redeploys), then waited for like the first. Given once by this wait.
        if (own && (container.environment_variables ?? {})[AUTH_URL] !== own) {
          if (!given) {
            onProgress(`the preview receives its own address for the sign-in: ${own}`);
            await kit.api.updateContainer(kit.region, container.id, { environment_variables: { ...(container.environment_variables ?? {}), [AUTH_URL]: own } });
            given = own;
          }
          if (Date.now() >= deadline) return { state: "timeout", ...out, reason: `the preview was given its own address for the sign-in (${own}), and its container does not show it yet after ${timeoutSeconds} s: wait for it again with the same identifier`, steps: stepsOf(report) };
          await sleep(every);
          continue;
        }
        if (own) given = own;
      }
      const appUrl = environment === "production" ? await ensureAppUrl(kit) : null;
      const removed = await prune(kit, place, environment, tag);
      onProgress(`online: ${out.url}`);
      return { state: "ready", ...out, steps: stepsOf(report), seconds: report?.seconds ?? null, ...(resized ? { resized } : {}), ...(sizeOf(container) ? { siteSize: sizeOf(container) } : {}), ...(siteResized ? { siteResized } : {}), ...(appUrl ? { appUrl } : {}), ...(given ? { signInAddress: { url: given, environment: "preview", variable: AUTH_URL } } : {}), ...(removed.length ? { pruned: removed } : {}) };
    }
    if (container.image === image && ["error", "locked"].includes(container.status)) {
      return { state: "failed", ...out, step: "container", reason: `Scaleway could not start the ${environment} image: ${container.error_message ?? container.status}. The previous version, if any, keeps serving.${siteResized ? ` This deployment also brought the container from ${siteResized.from.mvcpu} mvCPU and ${siteResized.from.memoryMB} MB to ${siteResized.to.mvcpu} mvCPU and ${siteResized.to.memoryMB} MB: if the site needs more than that to start, give it more in Scaleway's console (the container, its resources), then deploy again; the harness keeps a size chosen there.` : ""}`, ...(siteResized ? { siteResized } : {}), next: "the site builds and does not start: read its container's log in the provider's console (a variable it needs at start may be missing), then deploy again", steps: stepsOf(report), logs: `${SETUP}#logs` };
    }
    if (Date.now() >= deadline) return { state: "timeout", ...out, reason: `the ${environment} container is still ${container.status} after ${timeoutSeconds} s: wait for it again with the same identifier`, steps: stepsOf(report) };
    await sleep(every);
  }
}

// ── what a site's destruction removes ───────────────────────────────────────
/** The build task of a site, removed: its definition, its key's secret, then its bearer, its
 *  policy and its keys. Returns what it removed. */
export async function removeBuild(kit) {
  const { api, account, org, names, region, site } = kit;
  const removed = [];
  const def = await findDefinition(kit);
  if (def) {
    await api.deleteJobDefinition(region, def.id);
    removed.push("build task");
  }
  const secret = await api.findSecret(region, { projectId: site.project, name: KEY_SECRET, path: names.secretsPath });
  if (secret) {
    for (const v of await api.listVersions(region, secret.id).catch(() => [])) await api.deleteVersion(region, secret.id, v.revision).catch(() => {});
    await api.deleteSecret(region, secret.id);
    removed.push("build key's secret");
  }
  const bearer = await account.findApplication(org, names.buildBearer);
  if (bearer && bearer.id !== kit.callerId) {
    for (const k of await account.keysOf(org, bearer.id)) await account.deleteKey(k.accessKey);
    const policy = await account.findPolicy(org, names.buildBearer);
    if (policy) await account.deletePolicy(policy.id);
    await account.deleteApplication(bearer.id);
    removed.push(names.buildBearer);
  }
  return removed;
}
