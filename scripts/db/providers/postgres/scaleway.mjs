// scaleway.mjs - Scaleway's Serverless SQL Database API, for the `scaleway` preset of this module.
//
// Endpoints and shapes as Scaleway publishes them, read on 23/09/2026 in its official Go SDK
// (scaleway-sdk-go, api/serverless_sqldb/v1alpha1, generated from the same API description as
// its reference): one region, fr-par; databases listed per project of the
// account; a database answers `status` (creating, ready, deleting, restoring, locked, error),
// `endpoint`, `region`, `project_id`; backups are the provider's own, daily, kept 7 days.
//
// A request is authenticated by the SECRET key of an API key, in the X-Auth-Token header: it
// never goes in a URL, and no answer that carries a secret is ever kept here. The account side
// (projects, applications, policies, keys) is the storage module's client of the same API:
// one account, one client, whatever capability asks.

import { EXIT, ProviderError } from "../../../stack/contract.mjs";
import { invalidArguments } from "../../../storage/providers/s3/scaleway-account.mjs";

const API = "https://api.scaleway.com";
const BASE = "/serverless-sqldb/v1alpha1/regions";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REGION = /^[a-z]{2}-[a-z]{3}$/;

/**
 * @param {{secretKey: string, fetchImpl?: typeof fetch, apiBase?: string, timeoutMs?: number}} o
 *   apiBase: recettes only (a fake of this API); timeoutMs: how long a request may take, its
 *   answer read, 30 s by default: past it, it fails as such and never holds a run up (revue
 *   finale, 2.17)
 */
export function serverlessSql({ secretKey, fetchImpl = fetch, apiBase = API, timeoutMs = 30000 }) {
  if (!secretKey) throw new ProviderError(EXIT.NOT_CONFIGURED, "The Serverless SQL API needs the account's API key.");

  const late = (method, path) => new ProviderError(EXIT.ERROR, `The Serverless SQL API did not answer in time (timeout, ${method} ${path.split("?")[0]}).`);

  async function call(method, path, { query = {}, body } = {}) {
    const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== "")).toString();
    let res;
    try {
      res = await fetchImpl(`${apiBase}${path}${qs ? `?${qs}` : ""}`, {
        method,
        headers: { "X-Auth-Token": secretKey, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      if (e?.name === "TimeoutError") throw late(method, path);
      throw new ProviderError(EXIT.ERROR, `The Serverless SQL API could not be reached (${e?.cause?.code ?? e?.message ?? "network"}).`);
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
    const said = String(json?.message ?? "").slice(0, 200);
    const where = `${method} ${path.split("?")[0]}`;
    if (res.status === 401) throw new ProviderError(EXIT.ERROR, "The Serverless SQL API refused the key (expired, revoked, or mistyped).", { httpStatus: 401 });
    if (res.status === 403) {
      const err = new ProviderError(EXIT.ERROR, `The key may not do this (${where})${said ? `: ${said}` : ""}. Its policy needs the permission sets the setup sheet lists.`, { httpStatus: 403 });
      err.permission = true;
      throw err;
    }
    if (res.status === 404) throw new ProviderError(EXIT.NOT_FOUND, `Not found at the Serverless SQL API (${where}).`, { httpStatus: 404 });
    const which = invalidArguments(json);
    throw new ProviderError(EXIT.ERROR, `The Serverless SQL API answered ${res.status}${json?.type ? ` ${json.type}` : ""}${said ? `: ${said}` : ""}${which ? ` (${which})` : ""} (${where}).`, { httpStatus: res.status });
  }

  const region = (r) => {
    if (!REGION.test(String(r ?? ""))) throw new ProviderError(EXIT.ERROR, `Not a region: "${r}".`);
    return r;
  };
  const id = (value, what) => {
    if (!UUID.test(String(value ?? ""))) throw new ProviderError(EXIT.ERROR, `Not a valid ${what} identifier.`);
    return String(value);
  };

  /** Every page of a list. A list that failed THROWS: an empty array would read "no database". */
  async function all(path, key, query) {
    const out = [];
    for (let page = 1; page < 100; page += 1) {
      const r = await call("GET", path, { query: { ...query, page, page_size: 100 } });
      const items = r?.[key] ?? [];
      out.push(...items);
      if (!items.length || out.length >= Number(r?.total_count ?? out.length)) break;
    }
    return out;
  }

  return {
    /** The databases of ONE project of the account (the API lists them per project). */
    listDatabases: (r, projectId, name) => all(`${BASE}/${region(r)}/databases`, "databases", { project_id: id(projectId, "project"), name, order_by: "created_at_asc" }),
    /** Every database of the organisation, whatever its project: what is billed. A database
     *  being deleted leaves this list while a read by its identifier still answers for a while
     *  (live test of 23/09/2026). */
    listDatabasesInOrganization: (r, organizationId) => all(`${BASE}/${region(r)}/databases`, "databases", { organization_id: id(organizationId, "organization"), order_by: "created_at_asc" }),
    getDatabase: (r, databaseId) => call("GET", `${BASE}/${region(r)}/databases/${id(databaseId, "database")}`),
    createDatabase: (r, { projectId, name, cpuMin, cpuMax }) =>
      call("POST", `${BASE}/${region(r)}/databases`, { body: { project_id: id(projectId, "project"), name, cpu_min: cpuMin, cpu_max: cpuMax } }),
    updateDatabase: (r, databaseId, { cpuMin, cpuMax }) =>
      call("PATCH", `${BASE}/${region(r)}/databases/${id(databaseId, "database")}`, { body: { ...(cpuMin === undefined ? {} : { cpu_min: cpuMin }), ...(cpuMax === undefined ? {} : { cpu_max: cpuMax }) } }),
    deleteDatabase: (r, databaseId) => call("DELETE", `${BASE}/${region(r)}/databases/${id(databaseId, "database")}`),
    /** The provider's own backups of a database, newest first. */
    listBackups: (r, databaseId) => all(`${BASE}/${region(r)}/backups`, "backups", { database_id: id(databaseId, "database"), order_by: "created_at_desc" }),
  };
}
