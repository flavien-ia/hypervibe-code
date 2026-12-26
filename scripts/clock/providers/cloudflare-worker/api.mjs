// api.mjs - What the clock reads and writes at Cloudflare, through its API: no command line, no
// address of the worker itself. Every read answers what it saw; a failed read is "unknown",
// never "absent" (rule 4 of scripts/clock/contract.mjs), and a secret travels in a request's body,
// never in an argument (rule 2).

// The question the clock's runs are read with, and how its answer is read, are the watch's too:
// one file, which the watch ships (watch/).
import { QUERY as SCHEDULED_RUNS, invocationsOf, runsOf } from "./watch/clock-pulse.mjs";

const API = "https://api.cloudflare.com/client/v4";

/** The plain-text variable each deployment carries: the hash of the registry it was built from.
 *  Reading it back at Cloudflare is how a registration is confirmed (rule 7). */
export const REGISTRY_VAR = "HYPERVIBE_REGISTRY_SHA256";
/** Two more, so that any machine can tell what CODE the clock runs without the folder that
 *  deployed it (rule 12): its fingerprint, and its version, which says which of two codes is the
 *  newer (scripts/clock/runtime/code-version.mjs). */
export const CODE_VAR = "HYPERVIBE_CODE_SHA256";
export const VERSION_VAR = "HYPERVIBE_CODE_VERSION";

/** @param {{token: string, fetchImpl?: typeof fetch}} ctx */
export function cloudflare({ token, fetchImpl = fetch }) {
  async function call(path, { method = "GET", body, headers = {} } = {}) {
    let res;
    try {
      res = await fetchImpl(`${API}/${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      return { ok: false, status: 0, json: null, error: e?.message || String(e) };
    }
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    const detail = json?.errors?.map((x) => x?.message).filter(Boolean).join("; ") || null;
    return { ok: res.ok && json?.success !== false, status: res.status, json, ...(detail ? { error: detail } : {}) };
  }

  const refused = (r) => r.status === 401 || r.status === 403;

  /** One analytics query: the account's rows, or why they could not be read. */
  async function graphql(query, variables) {
    let res;
    try {
      res = await fetchImpl(`${API}/graphql`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ query, variables }),
      });
    } catch (e) {
      return { error: e?.message || String(e) };
    }
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    if (!res.ok || json?.errors?.length) {
      const error = json?.errors?.map((e) => e?.message).join("; ") || `HTTP ${res.status}`;
      // A refusal is told apart from every other failure: the token, not the provider.
      return { error, refused: res.status === 401 || res.status === 403 || /not authori[sz]ed|authentication/i.test(error) };
    }
    return { account: json?.data?.viewer?.accounts?.[0] ?? null };
  }

  return {
    call,

    /** The accounts the token sees: "read" (one or more), "empty", "refused" or "unknown". A token
     *  without the membership permission answers an empty list: "empty" says that, and it is not
     *  "no account" either: the clock's account is then recorded, never guessed. */
    async accounts() {
      const r = await call("accounts?per_page=50");
      if (!r.ok) return { state: refused(r) ? "refused" : "unknown", accounts: [], status: r.status };
      const accounts = (r.json?.result ?? []).map((a) => ({ id: a.id, name: a.name }));
      return { state: accounts.length ? "read" : "empty", accounts };
    },

    /** Is the worker on the account: "deployed", "absent" (the API said 404), "refused" or "unknown". */
    async script(accountId, name) {
      const r = await call(`accounts/${accountId}/workers/services/${encodeURIComponent(name)}`);
      if (r.ok) return { state: "deployed" };
      if (r.status === 404) return { state: "absent" };
      return { state: refused(r) ? "refused" : "unknown", status: r.status, error: r.error ?? null };
    },

    /** The account's workers.dev subdomain: "present" (with it), "absent", or "unknown". */
    async subdomain(accountId) {
      const r = await call(`accounts/${accountId}/workers/subdomain`);
      if (r.ok) return r.json?.result?.subdomain ? { state: "present", subdomain: r.json.result.subdomain } : { state: "absent" };
      // An account that never registered one answers an error saying so: absent, read. Cloudflare's
      // error 10007 ("not found") says it too, whatever the status, and wrangler reads it the same way.
      if (r.status === 404 || /subdomain/i.test(r.error ?? "") || (r.json?.errors ?? []).some((e) => e?.code === 10007)) return { state: "absent" };
      return { state: "unknown", status: r.status };
    },

    /** The registry hash the deployed worker carries (REGISTRY_VAR), or null when it carries none
     *  (a worker deployed before this module); `state` "unknown" when it could not be read. */
    async deployedRegistryHash(accountId, name) {
      const r = await call(`accounts/${accountId}/workers/scripts/${encodeURIComponent(name)}/settings`);
      if (!r.ok) return { state: r.status === 404 ? "absent" : "unknown", status: r.status };
      const binding = (r.json?.result?.bindings ?? []).find((b) => b?.name === REGISTRY_VAR);
      return { state: "read", hash: typeof binding?.text === "string" ? binding.text : null };
    },

    /** What the deployed worker says of itself, in its plain-text variables: the fingerprint of
     *  its registry, the fingerprint and the version of its code. Each is null when the worker does
     *  not carry it (deployed before it did). `state`: "read", "absent" (no such worker) or
     *  "unknown" (it could not be read, which is never "it carries none", rule 4). */
    async deployedState(accountId, name) {
      const r = await call(`accounts/${accountId}/workers/scripts/${encodeURIComponent(name)}/settings`);
      if (!r.ok) return { state: r.status === 404 ? "absent" : "unknown", status: r.status };
      const text = (variable) => {
        const b = (r.json?.result?.bindings ?? []).find((x) => x?.name === variable);
        return typeof b?.text === "string" && b.text ? b.text : null;
      };
      const version = /^\d+$/.test(text(VERSION_VAR) ?? "") ? Number(text(VERSION_VAR)) : null;
      return { state: "read", registryHash: text(REGISTRY_VAR), codeHash: text(CODE_VAR), codeVersion: version };
    },

    /** One file of the deployed worker, read back at Cloudflare: its bytes, exactly as deployed.
     *  `state`: "read" (with `bytes`), "none" (the worker is there and carries no such file: the
     *  deployment tool melted everything into one), "absent" (no such worker), or "unknown". */
    async deployedFile(accountId, name, file) {
      let res;
      try {
        res = await fetchImpl(`${API}/accounts/${accountId}/workers/scripts/${encodeURIComponent(name)}/content/v2`, { headers: { Authorization: `Bearer ${token}` } });
      } catch (e) {
        return { state: "unknown", error: e?.message || String(e) };
      }
      if (res.status === 404) return { state: "absent" };
      if (!res.ok) return { state: "unknown", status: res.status };
      let form;
      try {
        form = await res.formData();
      } catch (e) {
        return { state: "unknown", error: e?.message || String(e) };
      }
      for (const [part, value] of form.entries()) {
        // A part is named by its path in the upload; the file's own name says the same.
        const names = [part, typeof value === "string" ? null : value?.name].filter(Boolean).map((n) => String(n).split("/").pop());
        if (!names.includes(file)) continue;
        const bytes = typeof value === "string" ? Buffer.from(value, "utf8") : Buffer.from(await value.arrayBuffer());
        return { state: "read", bytes };
      }
      return { state: "none" };
    },

    /** The secrets' names on the worker; `state` "unknown" when the list could not be read, which is
     *  never "no secret" (rule 4). */
    async secretNames(accountId, name) {
      const r = await call(`accounts/${accountId}/workers/scripts/${encodeURIComponent(name)}/secrets`);
      if (!r.ok) return { state: "unknown", names: [], status: r.status };
      return { state: "read", names: (r.json?.result ?? []).map((s) => s.name) };
    },

    /** Puts one secret: the value in the request's body. */
    async putSecret(accountId, name, secretName, value) {
      const r = await call(`accounts/${accountId}/workers/scripts/${encodeURIComponent(name)}/secrets`, {
        method: "PUT",
        body: { name: secretName, text: value, type: "secret_text" },
      });
      return { ok: r.ok, status: r.status, error: r.ok ? null : r.error ?? `HTTP ${r.status}` };
    },

    async deleteSecret(accountId, name, secretName) {
      const r = await call(`accounts/${accountId}/workers/scripts/${encodeURIComponent(name)}/secrets/${encodeURIComponent(secretName)}`, { method: "DELETE" });
      return { ok: r.ok, status: r.status, error: r.ok ? null : r.error ?? `HTTP ${r.status}` };
    },

    /** The worker's scheduled runs as Cloudflare recorded them, newest first (GraphQL analytics).
     *  `refused`: the token may not read them. */
    async scheduledRuns(accountId, name, since) {
      // The variables are typed like the storage query the worker already runs (worker.js).
      const r = await graphql(SCHEDULED_RUNS, { accountTag: accountId, scriptName: name, since });
      if (r.error) return { state: "unknown", runs: [], error: r.error, ...(r.refused ? { refused: true } : {}) };
      const runs = runsOf(r.account);
      if (!runs) return { state: "unknown", runs: [], error: "no scheduled invocations in the answer" };
      // Every invocation of the worker, in the same answer: what keeps an empty record of scheduled
      // runs from being read as a clock that stopped (clock-pulse.mjs).
      return { state: "read", runs, invocations: invocationsOf(r.account) };
    },

    /** The requests the account's workers answered between two instants, and their errors: what
     *  the free plan caps per day. No row at all is "none yet" (zero), after a read that succeeded. */
    async workersRequests(accountId, start, end) {
      const query = `query ($accountTag: String!, $start: String!, $end: String!) {
  viewer { accounts(filter: {accountTag: $accountTag}) {
    workersInvocationsAdaptive(limit: 1, filter: {datetime_geq: $start, datetime_leq: $end}) { sum { requests errors } }
  } }
}`;
      const r = await graphql(query, { accountTag: accountId, start, end });
      if (r.error) return { state: "unknown", requests: null, errors: null, error: r.error };
      if (!r.account) return { state: "unknown", requests: null, errors: null, error: "no account in the answer" };
      const sum = r.account.workersInvocationsAdaptive?.[0]?.sum;
      return { state: "read", requests: sum?.requests ?? 0, errors: sum?.errors ?? 0 };
    },

    /** How many cron triggers the account's workers hold, and which workers hold them. One list
     *  that could not be read makes the whole count unknown, never a smaller number. */
    async cronTriggers(accountId) {
      const list = await call(`accounts/${accountId}/workers/scripts`);
      if (!list.ok) return { state: "unknown", used: null, holders: [] };
      let used = 0;
      const holders = [];
      for (const s of list.json?.result ?? []) {
        const r = await call(`accounts/${accountId}/workers/scripts/${encodeURIComponent(s.id)}/schedules`);
        if (!r.ok) return { state: "unknown", used: null, holders: [] };
        const n = (r.json?.result?.schedules ?? []).length;
        used += n;
        if (n) holders.push({ name: s.id, triggers: n });
      }
      return { state: "read", used, holders };
    },
  };
}
