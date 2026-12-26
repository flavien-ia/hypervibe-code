// api.mjs - Scaleway's APIs the site needs: Serverless Containers (v1), Container Registry (v1)
// and Secret Manager (v1beta1). The account side (Projects, IAM) is the storage module's client of
// the same API: one account, one client, whatever capability asks.
//
// Endpoints and shapes as Scaleway publishes them, read on 29/09/2026 (the API reference, and the
// official Go SDK generated from the same description): in v1 a container's image is `image`, its
// default address `public_endpoint`, and every update redeploys it; a variables dictionary is
// replaced whole by an update; a container's secrets are never given back. A request is
// authenticated by the SECRET key of an API key, in the X-Auth-Token header: it never goes in a URL,
// and no answer that carries a secret is ever logged here.

import { EXIT, ProviderError } from "../../../stack/contract.mjs";
import { invalidArguments } from "../../../storage/providers/s3/scaleway-account.mjs";

/** Loopback only: an environment variable must never be able to send the key to another host. A
 *  recette that runs the harness's scripts as processes aims them at its fake API. */
export const API = (() => {
  const override = process.env.HYPERVIBE_HOST_API;
  return override && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(override) ? override : "https://api.scaleway.com";
})();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REGION = /^[a-z]{2}-[a-z]{3}$/;
const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
/** How long one request may stay without an answer. */
const CALL_TIMEOUT_MS = 30000;

/** A refusal for lack of rights, told apart from every other failure: the module turns it into
 *  "this key may not", with the permission sets the site needs. */
export class HostPermissionError extends ProviderError {
  constructor(message, details = {}) {
    super(EXIT.ERROR, message, details);
    this.permission = true;
  }
}

/**
 * @param {{secretKey: string, fetchImpl?: typeof fetch, apiBase?: string, retryDelays?: number[], callTimeoutMs?: number, refusedDelays?: number[]}} o
 *   apiBase, retryDelays, callTimeoutMs, refusedDelays (the pauses before a refused registry call
 *   is sent again, see `insist`): recettes only
 */
export function scalewayHostApi({ secretKey, fetchImpl = fetch, apiBase = API, retryDelays = [0, 2000, 5000], callTimeoutMs = CALL_TIMEOUT_MS, refusedDelays = [3000, 8000] }) {
  if (!secretKey) throw new ProviderError(EXIT.NOT_CONFIGURED, "Scaleway's APIs need the account's API key.");

  /** One request. 404 is an answer when `absentOk` (null), every other failure is thrown, said
   *  as what it is; a busy or unreachable API is tried again, a write only when it was refused
   *  before anything happened (429, 503). */
  async function call(method, path, { query = {}, body, absentOk = false } = {}) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === "") continue;
      for (const one of [].concat(v)) qs.append(k, String(one));
    }
    const url = `${apiBase}${path}${qs.size ? `?${qs}` : ""}`;
    const write = method !== "GET";
    let last = null;
    for (const delay of retryDelays) {
      await sleep(delay);
      let res;
      try {
        res = await fetchImpl(url, {
          method,
          headers: { "X-Auth-Token": secretKey, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
          body: body === undefined ? undefined : JSON.stringify(body),
          // A connection that stops answering must end: without a limit, the command that asked
          // waits for ever, with nothing said (review of 19/11/2026).
          signal: AbortSignal.timeout(callTimeoutMs),
        });
      } catch (e) {
        last = new ProviderError(EXIT.ERROR, `Scaleway's API could not be reached (${e?.name === "TimeoutError" ? `no answer in ${callTimeoutMs / 1000} s` : e?.cause?.code ?? e?.message ?? "network"}).`);
        if (write) throw last;
        continue;
      }
      const text = await res.text().catch(() => "");
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      if (res.ok) return json ?? {};
      if (res.status === 404 && absentOk) return null;
      const said = String(json?.message ?? "").slice(0, 200);
      const where = `${method} ${path.split("?")[0]}`;
      if (res.status === 401) throw new ProviderError(EXIT.ERROR, `Scaleway refused the API key (expired, revoked, or mistyped) (${where}).`, { status: 401 });
      if (res.status === 403) throw new HostPermissionError(`The API key may not do this at Scaleway (${where})${said ? `: ${said}` : ""}.`, { status: 403 });
      const which = invalidArguments(json);
      last = new ProviderError(EXIT.ERROR, `Scaleway answered ${res.status}${json?.type ? ` ${json.type}` : ""}${said ? `: ${said}` : ""}${which ? ` (${which})` : ""} (${where}).`, { status: res.status });
      last.apiType = json?.type ?? null;
      if (![429, 502, 503, 504].includes(res.status) || (write && ![429, 503].includes(res.status))) throw last;
    }
    throw last;
  }

  /** A registry call Scaleway refused (403), sent again. Its registry service sometimes answers
   *  403 ("insufficient permissions", type `permissions_denied`, or "Not authorized") to a key
   *  that does hold the right, and the same call sent a moment later goes through. Seen twice on
   *  a real account: on 07/12/2026 on the creation of a site's registry (POST
   *  /registry/v1/regions/fr-par/namespaces) during a /bootstrap, which took the Project back and
   *  stopped there, and on 08/12/2026 on a registry's deletion. Why it happens at Scaleway is not
   *  known. A 403 is a refusal before anything was done: sending a write again is safe. Twice
   *  more, a few seconds apart (`refusedDelays`), then the same error as before: a key that
   *  really lacks the right is still told so, some seconds later. The registry's creation and
   *  deletion only (decision of the author, 08/12/2026): every other call keeps its 403 as it is. */
  async function insist(send) {
    for (const delay of refusedDelays) {
      try {
        return await send();
      } catch (e) {
        if (!(e instanceof HostPermissionError)) throw e;
      }
      await sleep(delay);
    }
    return send();
  }

  /** Every page of a list: a first page is not the list. An answer without the list's own field
   *  could not be read: a field the API renamed must never make an account look empty (a site
   *  "absent" would then be created a second time), as the clock's client reads its lists. */
  async function all(path, key, query = {}) {
    const out = [];
    for (let page = 1; page < 200; page += 1) {
      const r = await call("GET", path, { query: { ...query, page, page_size: 100 } });
      if (!Array.isArray(r?.[key])) throw new ProviderError(EXIT.ERROR, `Scaleway's answer carries no \`${key}\` (GET ${path}): its API may have changed, and nothing can be said of what it holds.`, { state: "unknown" });
      const items = r[key];
      out.push(...items);
      if (!items.length || out.length >= Number(r?.total_count ?? out.length)) break;
    }
    return out;
  }

  const id = (value, what) => {
    if (!UUID.test(String(value ?? ""))) throw new ProviderError(EXIT.ERROR, `Not a valid ${what} identifier.`);
    return String(value);
  };
  const region = (value) => {
    if (!REGION.test(String(value ?? ""))) throw new ProviderError(EXIT.ERROR, `Not a valid region: "${value}".`);
    return String(value);
  };
  const C = (r) => `/containers/v1/regions/${region(r)}`;
  const R = (r) => `/registry/v1/regions/${region(r)}`;
  const S = (r) => `/secret-manager/v1beta1/regions/${region(r)}`;
  const J = (r) => `/serverless-jobs/v1alpha2/regions/${region(r)}`;
  const b64 = (text) => Buffer.from(String(text), "utf8").toString("base64");
  const unb64 = (data) => Buffer.from(String(data ?? ""), "base64").toString("utf8");

  return {
    // ── Serverless Containers ──
    listNamespaces: (r, { projectId, name } = {}) => all(`${C(r)}/namespaces`, "namespaces", { project_id: projectId, name }),
    getNamespace: (r, nsId) => call("GET", `${C(r)}/namespaces/${id(nsId, "namespace")}`, { absentOk: true }),
    createNamespace: (r, { name, projectId, description, tags }) => call("POST", `${C(r)}/namespaces`, { body: { name, project_id: id(projectId, "project"), description, tags } }),
    updateNamespace: (r, nsId, body) => call("PATCH", `${C(r)}/namespaces/${id(nsId, "namespace")}`, { body }),
    deleteNamespace: (r, nsId) => call("DELETE", `${C(r)}/namespaces/${id(nsId, "namespace")}`, { absentOk: true }),
    listContainers: (r, { namespaceId, name } = {}) => all(`${C(r)}/containers`, "containers", { namespace_id: namespaceId, name }),
    getContainer: (r, cId) => call("GET", `${C(r)}/containers/${id(cId, "container")}`, { absentOk: true }),
    createContainer: (r, body) => call("POST", `${C(r)}/containers`, { body }),
    /** Every update redeploys the container (v1): an image and its variables go in ONE update. */
    updateContainer: (r, cId, body) => call("PATCH", `${C(r)}/containers/${id(cId, "container")}`, { body }),
    deleteContainer: (r, cId) => call("DELETE", `${C(r)}/containers/${id(cId, "container")}`, { absentOk: true }),
    listDomains: (r, { containerId } = {}) => all(`${C(r)}/domains`, "domains", { container_id: containerId }),
    createDomain: (r, { containerId, hostname }) => call("POST", `${C(r)}/domains`, { body: { container_id: id(containerId, "container"), hostname } }),
    deleteDomain: (r, dId) => call("DELETE", `${C(r)}/domains/${id(dId, "domain")}`, { absentOk: true }),

    // ── Container Registry ──
    listRegistries: (r, { projectId, name } = {}) => all(`${R(r)}/namespaces`, "namespaces", { project_id: projectId, name }),
    getRegistry: (r, nsId) => call("GET", `${R(r)}/namespaces/${id(nsId, "registry")}`, { absentOk: true }),
    // A refusal (403) of these two is sent again before it is believed (`insist`, 07 and 08/12/2026).
    createRegistry: (r, { name, projectId, description }) => insist(() => call("POST", `${R(r)}/namespaces`, { body: { name, project_id: id(projectId, "project"), is_public: false, description } })),
    deleteRegistry: (r, nsId) => insist(() => call("DELETE", `${R(r)}/namespaces/${id(nsId, "registry")}`, { absentOk: true })),
    listImages: (r, { namespaceId, name } = {}) => all(`${R(r)}/images`, "images", { namespace_id: id(namespaceId, "registry"), name }),
    listTags: (r, imageId) => all(`${R(r)}/images/${id(imageId, "image")}/tags`, "tags", { order_by: "created_at_asc" }),
    deleteTag: (r, tagId) => call("DELETE", `${R(r)}/tags/${id(tagId, "tag")}`, { absentOk: true }),

    // ── Secret Manager ──
    /** The filter on names matches exactly here only after this side checks it. */
    async findSecret(r, { projectId, name, path }) {
      const found = await all(`${S(r)}/secrets`, "secrets", { project_id: id(projectId, "project"), name, path });
      return found.find((s) => s.name === name && (path === undefined || s.path === path)) ?? null;
    },
    listSecrets: (r, { projectId, path }) => all(`${S(r)}/secrets`, "secrets", { project_id: id(projectId, "project"), path }),
    createSecret: (r, { projectId, name, path, description, tags }) => call("POST", `${S(r)}/secrets`, {
      body: { project_id: id(projectId, "project"), name, path, description, tags, type: "key_value" },
    }),
    deleteSecret: (r, sId) => call("DELETE", `${S(r)}/secrets/${id(sId, "secret")}`, { absentOk: true }),
    /** A new version; the previous one is disabled (kept for a step back), never read again. */
    addVersion: (r, sId, text) => call("POST", `${S(r)}/secrets/${id(sId, "secret")}/versions`, { body: { data: b64(text), disable_previous: true } }),
    /** The latest enabled version's text, or null when the secret has none yet. */
    async readLatest(r, sId) {
      const v = await call("GET", `${S(r)}/secrets/${id(sId, "secret")}/versions/latest_enabled/access`, { absentOk: true });
      return v ? unb64(v.data) : null;
    },
    /** The same, with the revision it was read at: what a writer compares its own version to. */
    async readLatestVersion(r, sId) {
      const v = await call("GET", `${S(r)}/secrets/${id(sId, "secret")}/versions/latest_enabled/access`, { absentOk: true });
      return v ? { text: unb64(v.data), revision: Number.isFinite(Number(v.revision)) ? Number(v.revision) : null } : null;
    },
    listVersions: (r, sId) => all(`${S(r)}/secrets/${id(sId, "secret")}/versions`, "versions"),
    deleteVersion: (r, sId, revision) => call("DELETE", `${S(r)}/secrets/${id(sId, "secret")}/versions/${encodeURIComponent(String(revision))}`, { absentOk: true }),
    /** A plain value (the build task's own key), where the environments are key_value secrets. */
    createPlainSecret: (r, { projectId, name, path, description, tags }) => call("POST", `${S(r)}/secrets`, {
      body: { project_id: id(projectId, "project"), name, path, description, tags, type: "opaque" },
    }),
    /** A new version beside the previous ones (a reference still names the one in service). */
    async addPlainVersion(r, sId, text) {
      const v = await call("POST", `${S(r)}/secrets/${id(sId, "secret")}/versions`, { body: { data: b64(text) } });
      if (!Number.isInteger(v?.revision)) throw new ProviderError(EXIT.ERROR, "Scaleway kept the secret's new version without naming it: nothing can point at it.", { state: "unknown" });
      return v.revision;
    },

    // ── Serverless Jobs (v1alpha2): the site's build task (build/builder.mjs) ──
    // Shapes read in Scaleway's API reference and its official SDK on 20/11/2026; the task's own
    // run tried on a real account that day. Kept here, not borrowed from the clock's client: a
    // harness that ships no clock still ships this module.
    listJobDefinitions: (r, { projectId }) => all(`${J(r)}/job-definitions`, "job_definitions", { project_id: id(projectId, "project") }),
    getJobDefinition: (r, dId) => call("GET", `${J(r)}/job-definitions/${id(dId, "job definition")}`, { absentOk: true }),
    createJobDefinition: (r, body) => call("POST", `${J(r)}/job-definitions`, { body }),
    updateJobDefinition: (r, dId, body) => call("PATCH", `${J(r)}/job-definitions/${id(dId, "job definition")}`, { body }),
    deleteJobDefinition: (r, dId) => call("DELETE", `${J(r)}/job-definitions/${id(dId, "job definition")}`, { absentOk: true }),
    /** One run now, with the variables of THIS run (its commit, its environment). */
    async startJob(r, dId, environmentVariables = {}) {
      const started = await call("POST", `${J(r)}/job-definitions/${id(dId, "job definition")}/start`, { body: { environment_variables: environmentVariables } });
      if (!Array.isArray(started?.job_runs) || !started.job_runs.length) throw new ProviderError(EXIT.ERROR, "Scaleway accepted the run and named none: whether it started is not known.", { state: "unknown" });
      return started.job_runs[0];
    },
    getJobRun: (r, runId) => call("GET", `${J(r)}/job-runs/${id(runId, "job run")}`, { absentOk: true }),
    /** The most recent runs of a definition first. One page: the latest. */
    async listJobRuns(r, { definitionId }) {
      const got = await call("GET", `${J(r)}/job-runs`, { query: { job_definition_id: id(definitionId, "job definition"), order_by: "created_at_desc", page: 1, page_size: 50 } });
      return got?.job_runs ?? [];
    },
    /** Not paginated: a definition takes twenty references at most. */
    async listJobSecretRefs(r, dId) {
      const got = await call("GET", `${J(r)}/secrets`, { query: { job_definition_id: id(dId, "job definition") } });
      return got?.secrets ?? [];
    },
    createJobSecretRef: (r, dId, { secretId, revision, envVar }) => call("POST", `${J(r)}/secrets`, {
      body: { job_definition_id: id(dId, "job definition"), secrets: [{ secret_manager_id: id(secretId, "secret"), secret_manager_version: String(revision), env_var_name: envVar }] },
    }),
    updateJobSecretRef: (r, refId, { revision, envVar }) => call("PATCH", `${J(r)}/secrets/${id(refId, "secret reference")}`, { body: { secret_manager_version: String(revision), env_var_name: envVar } }),
    deleteJobSecretRef: (r, refId) => call("DELETE", `${J(r)}/secrets/${id(refId, "secret reference")}`, { absentOk: true }),
  };
}
