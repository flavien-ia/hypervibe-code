// api.mjs - Supabase's Management API, for the supabase database module.
//
// Endpoints and shapes as Supabase publishes them, read on 23/09/2026 in its OpenAPI
// description (https://api.supabase.com/api/v1-json, v1): organisations and projects of the
// account, a project's database password (set, never read), its pooler (Supavisor) settings,
// pausing and restoring, its backups, and running a statement on it.
//
// A request is authenticated by a personal access token of the account, in the Authorization
// header (Bearer): it never goes in a URL. No answer of this API carries a secret: the
// database password is the harness's own, chosen when it creates or renews it.

import { EXIT, ProviderError } from "../../../stack/contract.mjs";

const API = "https://api.supabase.com";
/** A project's reference: twenty lowercase letters. */
export const REF = /^[a-z]{20}$/;

/**
 * @param {{token: string, fetchImpl?: typeof fetch, apiBase?: string, timeoutMs?: number}} o
 *   apiBase: recettes only (a fake of this API); timeoutMs: how long a request may take, its
 *   answer read, 30 s by default: past it, it fails as such and never holds a run up (revue
 *   finale, 2.17)
 */
export function managementApi({ token, fetchImpl = fetch, apiBase = API, timeoutMs = 30000 }) {
  if (!token) throw new ProviderError(EXIT.NOT_CONFIGURED, "The Supabase Management API needs the account's access token.");

  const late = (method, path) => new ProviderError(EXIT.ERROR, `The Supabase Management API did not answer in time (timeout, ${method} ${path}).`);

  async function call(method, path, { body } = {}) {
    let res;
    try {
      res = await fetchImpl(`${apiBase}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      if (e?.name === "TimeoutError") throw late(method, path);
      throw new ProviderError(EXIT.ERROR, `The Supabase Management API could not be reached (${e?.cause?.code ?? e?.message ?? "network"}).`);
    }
    // An answer cut by the delay is a failure, never an empty answer.
    const text = await res.text().catch((e) => {
      if (e?.name === "TimeoutError") throw late(method, path);
      return "";
    });
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (res.ok) return json;
    const said = String(json?.message ?? json?.error ?? "").slice(0, 200);
    const where = `${method} ${path}`;
    if (res.status === 401) throw new ProviderError(EXIT.ERROR, "The Supabase Management API refused the access token (expired, revoked, or mistyped).", { httpStatus: 401 });
    if (res.status === 403) {
      const err = new ProviderError(EXIT.ERROR, `The access token may not do this (${where})${said ? `: ${said}` : ""}.`, { httpStatus: 403 });
      err.permission = true;
      throw err;
    }
    if (res.status === 404) throw new ProviderError(EXIT.NOT_FOUND, `Not found at the Supabase Management API (${where}).`, { httpStatus: 404 });
    if (res.status === 429) throw new ProviderError(EXIT.ERROR, `The Supabase Management API asks to slow down (429, ${where}): wait a minute before retrying.`, { httpStatus: 429 });
    throw new ProviderError(EXIT.ERROR, `The Supabase Management API answered ${res.status}${said ? `: ${said}` : ""} (${where}).`, { httpStatus: res.status });
  }

  const ref = (r) => {
    if (!REF.test(String(r ?? ""))) throw new ProviderError(EXIT.ERROR, `Not a Supabase project reference: "${r}".`);
    return String(r);
  };

  return {
    /** The organisations the token sees: [{slug, name}]. */
    organizations: () => call("GET", "/v1/organizations"),
    /** One organisation, by its slug: {id, name, plan}, `plan` its subscription ("free", "pro"...),
     *  read for /quotas (revue finale, 2.12); a field the answer lacks is never guessed. */
    organization: (slug) => call("GET", `/v1/organizations/${encodeURIComponent(String(slug))}`),
    /** Every project the token sees, of every organisation: [{ref, name, organization_slug, region, status, created_at, database}]. */
    projects: () => call("GET", "/v1/projects"),
    project: (r) => call("GET", `/v1/projects/${ref(r)}`),
    /** The password is chosen by the caller and travels in this body only. */
    createProject: ({ name, organizationSlug, region, dbPass }) =>
      call("POST", "/v1/projects", { body: { name, organization_slug: organizationSlug, region, db_pass: dbPass } }),
    deleteProject: (r) => call("DELETE", `/v1/projects/${ref(r)}`),
    pause: (r) => call("POST", `/v1/projects/${ref(r)}/pause`),
    restore: (r) => call("POST", `/v1/projects/${ref(r)}/restore`),
    /** One password per database: the new one replaces the one in service at once. */
    setPassword: (r, password) => call("PATCH", `/v1/projects/${ref(r)}/database/password`, { body: { password } }),
    /** The pooler's settings: [{db_host, db_port, db_user, db_name, pool_mode, database_type}]. */
    pooler: (r) => call("GET", `/v1/projects/${ref(r)}/config/database/pooler`),
    backups: (r) => call("GET", `/v1/projects/${ref(r)}/database/backups`),
    /** A statement run by the platform itself (read-only unless said): what is measured. */
    query: (r, text, { readOnly = true } = {}) => call("POST", `/v1/projects/${ref(r)}/database/query`, { body: { query: text, read_only: readOnly } }),
  };
}
