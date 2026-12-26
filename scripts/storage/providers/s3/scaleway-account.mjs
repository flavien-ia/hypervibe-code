// scaleway-account.mjs - Scaleway's own account API, for what the S3 API cannot do: giving a
// project of an organisation a scope of its own (a Scaleway Project) and the key bearers it
// needs (IAM applications, their policies, their API keys).
//
// Endpoints and shapes as Scaleway publishes them (read on 20/09/2026 in its API descriptions:
// developers/api/iam, v1alpha1, and developers/api/account/project, v3). A request is
// authenticated by the SECRET key of an API key, in the X-Auth-Token header: it never goes in
// a URL, and no answer that carries a secret is ever logged here.
//
// What the calling key may do is its bearer's business (IAM): a refusal (403) is said as what
// it is, with the permission sets that were missing when the provider names them, so that the
// module can answer "not supported by this key" with the procedure, never a bare error.

import { EXIT, ProviderError } from "../../../stack/contract.mjs";

const API = "https://api.scaleway.com";
const IAM = "/iam/v1alpha1";
const ACCOUNT = "/account/v3";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An organisation may cap the life of its keys (its security settings,
 *  `max_api_key_expiration_duration`), and then refuses a key asked without an expiry or
 *  beyond the cap. Scaleway gives a NEW organisation a cap of a year (seen on a real account
 *  created on 19/09/2026, whose owner had set nothing); "0s" means no cap, which the owner
 *  can choose (Settings, Organization security, Credential limitations). Settings that cannot
 *  be read count as that default. */
export const DEFAULT_KEY_CAP_SECONDS = 365 * 86400;

/** When a key made now should expire: null without a cap (a key then lives until it is
 *  renewed, as a database password does elsewhere), otherwise a little before the cap, so
 *  that the request is never refused for a few hours' difference. Whatever bears such a key
 *  (a site's storage, a database's connection) stops working that day unless it is renewed
 *  before: the clock reminds it (scripts/clock/runtime, kind "expiry"). */
export function expiryWithin(capSeconds, now = Date.now()) {
  if (!Number.isFinite(capSeconds) || capSeconds <= 0) return null;
  const margin = Math.min(86400, capSeconds / 10);
  return new Date(now + (capSeconds - margin) * 1000).toISOString();
}

/** The cap an organisation's security settings give, in seconds, or null for none. */
export function capOfSettings(settings) {
  const n = Number(String(settings?.max_api_key_expiration_duration ?? "").replace(/s$/, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** What a refusal for invalid arguments names: the arguments and why, never their values. */
export function invalidArguments(json) {
  if (json?.type !== "invalid_arguments" || !Array.isArray(json.details)) return "";
  return json.details
    .map((d) => [d?.argument_name, d?.reason, d?.help_message].filter(Boolean).join(" "))
    .filter(Boolean)
    .join("; ")
    .slice(0, 300);
}

/** A refusal for lack of rights, told apart from every other failure. */
export class AccountPermissionError extends ProviderError {
  constructor(message, details = {}) {
    super(EXIT.ERROR, message, details);
    this.permission = true;
  }
}

/**
 * @param {{accessKeyId: string, secretAccessKey: string, fetchImpl?: typeof fetch, apiBase?: string,
 *          retryDelays?: number[], timeoutMs?: number}} o
 *   apiBase: recettes only (a fake of this API); retryDelays: the pause before each attempt;
 *   timeoutMs: how long one attempt may take, its answer read, 30 s by default: past it, the
 *   attempt fails as such and never holds a run up (revue finale, 2.17)
 */
export function scalewayAccount({ accessKeyId, secretAccessKey, fetchImpl = fetch, apiBase = API, retryDelays = [0, 2000, 5000], timeoutMs = 30000 }) {
  if (!accessKeyId || !secretAccessKey) throw new ProviderError(EXIT.NOT_CONFIGURED, "The provider's account API needs the organisation's API key.");

  /** One request. A busy or unreachable API is tried again: a read whatever went wrong on the way,
   *  a write only when it was refused before anything happened (429, 503), never after a dropped
   *  connection (it may have been done). One dropped connection must not stop a whole run: the
   *  real bootstrap of 30/09/2026 stopped on its first call to this API (UND_ERR_SOCKET). An
   *  attempt past its delay is a dropped connection: a read is tried again, a write is not. */
  async function call(method, path, { query = {}, body } = {}) {
    const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== "")).toString();
    const write = method !== "GET";
    let last = null;
    for (const delay of retryDelays.length ? retryDelays : [0]) {
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      let res;
      try {
        res = await fetchImpl(`${apiBase}${path}${qs ? `?${qs}` : ""}`, {
          method,
          headers: { "X-Auth-Token": secretAccessKey, ...(body ? { "Content-Type": "application/json" } : {}) },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        last = e?.name === "TimeoutError"
          ? new ProviderError(EXIT.ERROR, `The provider's account API did not answer in time (timeout, ${method} ${path.split("?")[0]}).`)
          : new ProviderError(EXIT.ERROR, `The provider's account API could not be reached (${e?.cause?.code ?? e?.message ?? "network"}).`);
        if (write) throw last;
        continue;
      }
      // An answer cut by the delay is a failure, never an empty answer.
      let text = "";
      try {
        text = await res.text();
      } catch (e) {
        if (e?.name !== "TimeoutError") text = "";
        else {
          last = new ProviderError(EXIT.ERROR, `The provider's account API did not answer in time (timeout, ${method} ${path.split("?")[0]}).`);
          if (write) throw last;
          continue;
        }
      }
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      if (res.ok) return json;
      const said = String(json?.message ?? "").slice(0, 200);
      if (res.status === 401) throw new ProviderError(EXIT.ERROR, "The provider's account API refused the organisation's API key (expired, revoked, or mistyped).", { status: 401 });
      if (res.status === 403) {
        const missing = (json?.details ?? []).map((d) => d?.resource ?? d?.action).filter(Boolean);
        throw new AccountPermissionError(`The organisation's API key may not do this (${method} ${path.split("?")[0]})${missing.length ? `: ${missing.join(", ")}` : ""}.`, { status: 403 });
      }
      const which = invalidArguments(json);
      const err = new ProviderError(EXIT.ERROR, `The provider's account API answered ${res.status}${json?.type ? ` ${json.type}` : ""}${said ? `: ${said}` : ""}${which ? ` (${which})` : ""} (${method} ${path.split("?")[0]}).`, { status: res.status });
      err.apiType = json?.type ?? null;
      if (![429, 502, 503, 504].includes(res.status) || (write && ![429, 503].includes(res.status))) throw err;
      last = err;
    }
    throw last;
  }

  /** Every page of a list. */
  async function all(path, key, query) {
    const out = [];
    for (let page = 1; page < 200; page += 1) {
      const r = await call("GET", path, { query: { ...query, page, page_size: 100 } });
      const items = r?.[key] ?? [];
      out.push(...items);
      if (!items.length || out.length >= Number(r?.total_count ?? out.length)) break;
    }
    return out;
  }

  const id = (value, what) => {
    if (!UUID.test(String(value ?? ""))) throw new ProviderError(EXIT.ERROR, `Not a valid ${what} identifier.`);
    return String(value);
  };

  return {
    /** Who bears the calling key, in which organisation, and the day the key ends (null: never). */
    async identity() {
      const key = await call("GET", `${IAM}/api-keys/${encodeURIComponent(accessKeyId)}`);
      if (key?.application_id) {
        const app = await call("GET", `${IAM}/applications/${id(key.application_id, "application")}`);
        return { bearer: { type: "application", id: app.id, name: app.name }, organizationId: app.organization_id, defaultProjectId: key.default_project_id ?? null, keyExpiresAt: key.expires_at ?? null };
      }
      const user = await call("GET", `${IAM}/users/${id(key?.user_id, "user")}`);
      return { bearer: { type: "user", id: user.id, name: user.email ?? null }, organizationId: user.organization_id, defaultProjectId: key.default_project_id ?? null, keyExpiresAt: key?.expires_at ?? null };
    },

    // ── what the organisation holds (names and identifiers: a list never carries a secret) ──
    listProjects: (organizationId) => all(`${ACCOUNT}/projects`, "projects", { organization_id: organizationId }),
    listApplications: (organizationId) => all(`${IAM}/applications`, "applications", { organization_id: organizationId }),
    listPolicies: (organizationId) => all(`${IAM}/policies`, "policies", { organization_id: organizationId }),
    listKeys: (organizationId) => all(`${IAM}/api-keys`, "api_keys", { organization_id: organizationId }),

    // ── scopes (Scaleway Projects) ──
    async findProject(organizationId, name) {
      const found = await all(`${ACCOUNT}/projects`, "projects", { organization_id: organizationId, name });
      return found.find((p) => p.name === name) ?? null; // the filter matches parts of names: the exact one only
    },
    createProject: (organizationId, name, description) => call("POST", `${ACCOUNT}/projects`, { body: { name, organization_id: organizationId, description } }),
    /** A scope is only deleted empty: the provider refuses otherwise, and that answer is kept. */
    deleteProject: (projectId) => call("DELETE", `${ACCOUNT}/projects/${id(projectId, "project")}`),

    // ── bearers (IAM applications) ──
    async findApplication(organizationId, name) {
      const found = await all(`${IAM}/applications`, "applications", { organization_id: organizationId, name });
      return found.find((a) => a.name === name) ?? null;
    },
    createApplication: (organizationId, name, description) => call("POST", `${IAM}/applications`, { body: { name, organization_id: organizationId, description } }),
    deleteApplication: (applicationId) => call("DELETE", `${IAM}/applications/${id(applicationId, "application")}`),

    // ── rights (IAM policies and their rules) ──
    async findPolicy(organizationId, name) {
      const found = await all(`${IAM}/policies`, "policies", { organization_id: organizationId, policy_name: name });
      return found.find((p) => p.name === name) ?? null;
    },
    createPolicy: ({ organizationId, name, description, applicationId, rules }) => call("POST", `${IAM}/policies`, {
      body: { name, description, organization_id: organizationId, application_id: id(applicationId, "application"), rules },
    }),
    attachPolicy: (policyId, applicationId) => call("PATCH", `${IAM}/policies/${id(policyId, "policy")}`, { body: { application_id: id(applicationId, "application") } }),
    rulesOf: (policyId) => all(`${IAM}/rules`, "rules", { policy_id: id(policyId, "policy") }),
    setRules: (policyId, rules) => call("PUT", `${IAM}/rules`, { body: { policy_id: id(policyId, "policy"), rules } }),
    deletePolicy: (policyId) => call("DELETE", `${IAM}/policies/${id(policyId, "policy")}`),

    // ── keys ──
    /** When a key made now for this organisation should expire (null: never), read in its
     *  security settings; unreadable settings count as the default cap. */
    async keyExpiry(organizationId, now = Date.now()) {
      let cap = DEFAULT_KEY_CAP_SECONDS;
      try {
        cap = capOfSettings(await call("GET", `${IAM}/organizations/${id(organizationId, "organization")}/security-settings`));
      } catch {
        // a key that may not read the settings: the default cap, which any organisation accepts
      }
      return expiryWithin(cap, now);
    },
    /** The keys a bearer holds: their access keys and dates, never a secret (the provider
     *  shows a secret once, at creation). */
    async keysOf(organizationId, applicationId) {
      const found = await all(`${IAM}/api-keys`, "api_keys", { organization_id: organizationId, bearer_id: id(applicationId, "application") });
      return found
        .filter((k) => k.application_id === applicationId)
        .map((k) => ({ accessKey: k.access_key, createdAt: k.created_at ?? null, expiresAt: k.expires_at ?? null }));
    },
    /** @returns {Promise<{accessKey: string, secretKey: string, expiresAt: string|null}>} the only call whose answer carries a secret */
    async createKey({ applicationId, description, expiresAt, defaultProjectId }) {
      const k = await call("POST", `${IAM}/api-keys`, {
        body: { application_id: id(applicationId, "application"), description, ...(expiresAt ? { expires_at: expiresAt } : {}), default_project_id: id(defaultProjectId, "project") },
      });
      if (!k?.access_key || !k?.secret_key) throw new ProviderError(EXIT.ERROR, "The provider created a key without returning it: look at the bearer's keys in the console, and delete the one just made.");
      return { accessKey: k.access_key, secretKey: k.secret_key, expiresAt: k.expires_at ?? null };
    },
    deleteKey: (accessKey) => call("DELETE", `${IAM}/api-keys/${encodeURIComponent(accessKey)}`),
  };
}
