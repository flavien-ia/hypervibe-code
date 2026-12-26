// api.mjs - Scaleway's Serverless Jobs API (v1alpha2), as the clock needs it: job definitions,
// their cron triggers, their runs, and their references to Secret Manager; and the clock's own
// secrets in Secret Manager (v1beta1): a plain value each (a project's secret, a key a module's
// job reads, the clock's alert channel), where the site's module keeps whole environments
// (another shape, another client). The account (Projects) is the
// storage module's client: one account, one client, whatever capability asks.
//
// Endpoints and shapes as Scaleway publishes them, read on 01/10/2026 in its API reference. The
// API is an alpha:
// what the provider answers is read, never assumed. A list whose answer does not carry the field
// it should is an answer that could not be read, never an empty list (rule 4 of
// scripts/clock/contract.mjs). A request is authenticated by the SECRET key of an API key, in the
// X-Auth-Token header: it never goes in a URL, and no answer is logged here.

import { EXIT, ProviderError } from "../../../stack/contract.mjs";
import { invalidArguments } from "../../../storage/providers/s3/scaleway-account.mjs";

const API = "https://api.scaleway.com";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REGION = /^[a-z]{2}-[a-z]{3}$/;
const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
/** How long one request may stay without an answer. */
const CALL_TIMEOUT_MS = 30000;

/** A refusal for lack of rights, told apart from every other failure: the module turns it into
 *  "this key may not", with what the clock needs. */
export class ClockPermissionError extends ProviderError {
  constructor(message, details = {}) {
    super(EXIT.ERROR, message, details);
    this.permission = true;
  }
}

/**
 * @param {{secretKey: string, fetchImpl?: typeof fetch, apiBase?: string, retryDelays?: number[], callTimeoutMs?: number}} o
 *   apiBase, retryDelays, callTimeoutMs: recettes only
 */
export function scalewayJobsApi({ secretKey, fetchImpl = fetch, apiBase = API, retryDelays = [0, 2000, 5000], callTimeoutMs = CALL_TIMEOUT_MS }) {
  if (!secretKey) throw new ProviderError(EXIT.NOT_CONFIGURED, "Scaleway's APIs need the account's API key.");

  /** One request. 404 is an answer when `absentOk` (null), every other failure is thrown, said as
   *  what it is; a busy or unreachable API is tried again, a write only when it was refused before
   *  anything happened (429, 503). */
  async function call(method, path, { query = {}, body, absentOk = false } = {}) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === "") continue;
      qs.append(k, String(v));
    }
    const url = `${apiBase}${path}${qs.size ? `?${qs}` : ""}`;
    const write = method !== "GET";
    let last = null;
    for (const delay of retryDelays.length ? retryDelays : [0]) {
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
      const where = `${method} ${path}`;
      if (res.status === 401) throw new ProviderError(EXIT.ERROR, `Scaleway refused the API key (expired, revoked, or mistyped) (${where}).`, { status: 401 });
      if (res.status === 403) throw new ClockPermissionError(`The API key may not do this at Scaleway (${where})${said ? `: ${said}` : ""}.`, { status: 403 });
      const which = invalidArguments(json);
      last = new ProviderError(EXIT.ERROR, `Scaleway answered ${res.status}${json?.type ? ` ${json.type}` : ""}${said ? `: ${said}` : ""}${which ? ` (${which})` : ""} (${where}).`, { status: res.status });
      last.apiType = json?.type ?? null;
      if (![429, 502, 503, 504].includes(res.status) || (write && ![429, 503].includes(res.status))) throw last;
    }
    throw last;
  }

  /** Every page of a list. An answer without the list's own field could not be read: an alpha API
   *  that renamed it must never make a clock look empty (rule 4). */
  async function all(path, key, query = {}) {
    const out = [];
    for (let page = 1; page < 200; page += 1) {
      const r = await call("GET", path, { query: { ...query, page, page_size: 100 } });
      if (!Array.isArray(r?.[key])) throw new ProviderError(EXIT.ERROR, `Scaleway's answer carries no \`${key}\` (GET ${path}): its API may have changed, and nothing can be said of what it holds.`, { state: "unknown" });
      out.push(...r[key]);
      if (!r[key].length || out.length >= Number(r.total_count ?? out.length)) break;
    }
    return out;
  }

  /** A list the API does not paginate (its schema gives it no `page`): one call, and the same
   *  rule: an answer without the list's own field could not be read. */
  async function whole(path, key, query = {}) {
    const r = await call("GET", path, { query });
    if (!Array.isArray(r?.[key])) throw new ProviderError(EXIT.ERROR, `Scaleway's answer carries no \`${key}\` (GET ${path}): its API may have changed, and nothing can be said of what it holds.`, { state: "unknown" });
    return r[key];
  }

  const id = (value, what) => {
    if (!UUID.test(String(value ?? ""))) throw new ProviderError(EXIT.ERROR, `Not a valid ${what} identifier.`);
    return String(value);
  };
  const region = (r) => {
    if (!REGION.test(String(r ?? ""))) throw new ProviderError(EXIT.ERROR, `Not a valid region: "${r}".`);
    return String(r);
  };
  const J = (r) => `/serverless-jobs/v1alpha2/regions/${region(r)}`;
  const S = (r) => `/secret-manager/v1beta1/regions/${region(r)}`;

  return {
    // ── job definitions ──
    listDefinitions: (r, { projectId }) => all(`${J(r)}/job-definitions`, "job_definitions", { project_id: id(projectId, "project") }),
    /** How many job definitions the key sees in a region, every Project of the organisation
     *  included: the list's own count, without reading the list. */
    async countDefinitions(r, { organizationId }) {
      const got = await call("GET", `${J(r)}/job-definitions`, { query: { organization_id: id(organizationId, "organisation"), page: 1, page_size: 1 } });
      if (!Array.isArray(got?.job_definitions) || !Number.isInteger(got.total_count)) throw new ProviderError(EXIT.ERROR, "Scaleway's answer does not say how many job definitions there are: its API may have changed.", { state: "unknown" });
      return got.total_count;
    },
    getDefinition: (r, dId) => call("GET", `${J(r)}/job-definitions/${id(dId, "job definition")}`, { absentOk: true }),
    createDefinition: (r, body) => call("POST", `${J(r)}/job-definitions`, { body }),
    updateDefinition: (r, dId, body) => call("PATCH", `${J(r)}/job-definitions/${id(dId, "job definition")}`, { body }),
    deleteDefinition: (r, dId) => call("DELETE", `${J(r)}/job-definitions/${id(dId, "job definition")}`, { absentOk: true }),
    /** One run now. The answer carries the run(s) it started. */
    async start(r, dId) {
      const started = await call("POST", `${J(r)}/job-definitions/${id(dId, "job definition")}/start`, { body: {} });
      if (!Array.isArray(started?.job_runs) || !started.job_runs.length) throw new ProviderError(EXIT.ERROR, "Scaleway accepted the run and named none: whether it started is not known.", { state: "unknown" });
      return started.job_runs;
    },

    // ── triggers ──
    listTriggers: (r, dId) => all(`${J(r)}/triggers`, "triggers", { job_definition_id: id(dId, "job definition") }),
    createTrigger: (r, body) => call("POST", `${J(r)}/triggers`, { body }),
    updateTrigger: (r, tId, body) => call("PATCH", `${J(r)}/triggers/${id(tId, "trigger")}`, { body }),
    deleteTrigger: (r, tId) => call("DELETE", `${J(r)}/triggers/${id(tId, "trigger")}`, { absentOk: true }),

    // ── runs ──
    /** The most recent runs first, of one definition or of a whole Project. One page: the latest. */
    async listRuns(r, { projectId, definitionId, limit = 100 }) {
      const got = await call("GET", `${J(r)}/job-runs`, {
        query: { project_id: projectId ? id(projectId, "project") : undefined, job_definition_id: definitionId ? id(definitionId, "job definition") : undefined, order_by: "created_at_desc", page: 1, page_size: Math.min(100, limit) },
      });
      if (!Array.isArray(got?.job_runs)) throw new ProviderError(EXIT.ERROR, "Scaleway's answer carries no `job_runs`: its API may have changed, and nothing can be said of what ran.", { state: "unknown" });
      return got.job_runs;
    },
    getRun: (r, runId) => call("GET", `${J(r)}/job-runs/${id(runId, "job run")}`, { absentOk: true }),

    // ── references to Secret Manager ──
    /** Not paginated: a definition takes twenty references at most. */
    listSecretRefs: (r, dId) => whole(`${J(r)}/secrets`, "secrets", { job_definition_id: id(dId, "job definition") }),
    createSecretRef: (r, dId, { secretId, revision, envVar }) => call("POST", `${J(r)}/secrets`, {
      body: { job_definition_id: id(dId, "job definition"), secrets: [{ secret_manager_id: id(secretId, "secret"), secret_manager_version: String(revision), env_var_name: envVar }] },
    }),
    /** The published schema asks a change of a reference to say where the secret lands (a
     *  variable, or a file): the variable's name goes with the version. */
    updateSecretRef: (r, refId, { revision, envVar }) => call("PATCH", `${J(r)}/secrets/${id(refId, "secret reference")}`, { body: { secret_manager_version: String(revision), env_var_name: envVar } }),
    deleteSecretRef: (r, refId) => call("DELETE", `${J(r)}/secrets/${id(refId, "secret reference")}`, { absentOk: true }),

    // ── Secret Manager: the clock's own secrets (one per project, a plain value) ──
    /** The filter on names matches parts of names: the exact one only. A secret promised to
     *  deletion is no longer the clock's: said to the provider, as its schema asks. */
    async findSecret(r, { projectId, name, path }) {
      const found = await all(`${S(r)}/secrets`, "secrets", { project_id: id(projectId, "project"), name, path, scheduled_for_deletion: false });
      return found.find((s) => s.name === name && s.path === path) ?? null;
    },
    listSecrets: (r, { projectId, path }) => all(`${S(r)}/secrets`, "secrets", { project_id: id(projectId, "project"), path, scheduled_for_deletion: false }),
    createSecret: (r, { projectId, name, path, description }) => call("POST", `${S(r)}/secrets`, {
      body: { project_id: id(projectId, "project"), name, path, description, type: "opaque" },
    }),
    /** A new version, the previous ones left as they are: the caller points every reference at
     *  the new one before the old ones go. The value never comes back. */
    async addVersion(r, sId, text) {
      const v = await call("POST", `${S(r)}/secrets/${id(sId, "secret")}/versions`, { body: { data: Buffer.from(String(text), "utf8").toString("base64") } });
      if (!Number.isInteger(v?.revision)) throw new ProviderError(EXIT.ERROR, "Scaleway kept the secret's new version without naming it: nothing can point at it.", { state: "unknown" });
      return v.revision;
    },
    /** What a secret holds, read back: its newest enabled version, or null when it has none. For
     *  the clock's own alert channel, which is addresses: no key is ever read back this way. */
    async readSecret(r, sId) {
      const v = await call("GET", `${S(r)}/secrets/${id(sId, "secret")}/versions/latest_enabled/access`, { absentOk: true });
      if (v === null) return null;
      if (typeof v?.data !== "string") throw new ProviderError(EXIT.ERROR, "Scaleway's answer carries no `data` for this secret: its API may have changed, and nothing can be said of what it holds.", { state: "unknown" });
      return Buffer.from(v.data, "base64").toString("utf8");
    },
    /** The versions of a secret: their numbers and states, never a value. */
    listVersions: (r, sId) => all(`${S(r)}/secrets/${id(sId, "secret")}/versions`, "versions"),
    deleteVersion: (r, sId, revision) => call("DELETE", `${S(r)}/secrets/${id(sId, "secret")}/versions/${encodeURIComponent(String(revision))}`, { absentOk: true }),
    deleteSecret: (r, sId) => call("DELETE", `${S(r)}/secrets/${id(sId, "secret")}`, { absentOk: true }),
  };
}
