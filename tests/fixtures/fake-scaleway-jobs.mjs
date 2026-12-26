// fake-scaleway-jobs.mjs - Scaleway's Serverless Jobs API (v1alpha2), in memory, for the clock's
// recettes. A `fetch` handed in-process. The routes it keeps are told by their PATH; every other
// one goes on to the fake of the site's APIs (fake-scaleway-host.mjs: Secret Manager), which hands
// the rest to the fake account API (Projects, IAM): nothing is ever sent to a real address.
//
// It keeps what the real API keeps, and answers the way it answers where it matters (shapes read
// in Scaleway's API reference on 01/10/2026): the secret key authenticates in X-Auth-Token; the
// account's own key may do everything, another key only what its policies give, on their
// projects (a key that may only read is refused every write); the list of runs takes the
// parameters of its published schema and no other, a state among them; lists are paginated, except the one of secret references, which takes ONE parameter
// (its published schema gives it no other: any other is refused here, so that a module that sends
// one is caught); the lists of triggers and of secret references are asked for ONE job
// definition; a definition's name is lowercase letters, digits and dashes; a trigger has no state
// (it is there, or it is not); a run goes through `queued` and `running` to `succeeded`, `failed`
// or `interrupted`, and does not say which trigger started it; a definition takes 20 secret
// references at most, each naming a secret of the same region and one of its versions; a run
// whose reference names a version that is no longer enabled fails. Where the reference is silent
// or ambiguous, the fake takes the strictest reading: a trigger's name is taken once in a Project,
// a job has 1000 MiB of ephemeral storage at least, and a change of a reference says where the
// secret lands. Its dates
// are the real ones (the module compares them with the present), never two the same.
//
//   const jobs = fakeScalewayJobs({ account, host })   account, host: the two other fakes
//   jobs.fetch                     -> hand to the module
//   jobs.definitions / triggers / runs / refs  -> Maps, to inspect or seed
//   jobs.calls                     -> [{method, path, body}]
//   jobs.outcome = "failed"        -> how the next run started ends ("succeeded", "failed", "interrupted";
//                                     "never-started": the provider ends it "interrupted" without ever
//                                     starting it, as seen on a real account on 02/10/2026: no start,
//                                     no exit code, no words, the reason "technical_error")
//   jobs.finishesAfter = 2         -> reads of a run before it reaches its final state
//   jobs.ran(definitionId, {state, at, message, exitCode, neverStarted})
//                                  -> a run the provider started by itself (a trigger fired); `message`:
//                                     what it says of its failure; `exitCode`: the code a run that
//                                     failed ended with (1); `neverStarted`: it never started
//   jobs.failOn = "GET triggers"   -> that kind of call answers 500 (null: none);
//                                     "GET job-runs#2": the second such call only
//   jobs.failWith = 503            -> the status of that failure (500 by default; 503: a provider
//                                     that is only busy)
//   jobs.renamed = "job_definitions" -> the lists answer without that field (the API changed)
//   jobs.frozen = true             -> writes are accepted and change nothing (what a read-back catches)
//   jobs.message = ""              -> what a failed run says of itself (`error_message`)
//   jobs.exitCode = 40             -> the code a run that fails ends with (`exit_code`; 1 by default)
//   jobs.denied = "write"          -> the key may read and not change (403); "all": nothing at all
//   jobs.executes = ({definition, secrets}) => ({outcome, exitCode, message}) | null
//                                  -> what a run started by hand DOES, decided as it starts: `secrets`
//                                     the values its references hand it, under the names it reads them
//                                     by, as the provider injects them (a recette plays the image with
//                                     them); its answer is how the run ends (null: as `outcome` says)

import { randomUUID } from "node:crypto";

const MINE = /^\/serverless-jobs\/v1alpha2\/regions\/([a-z]{2}-[a-z]{3})\/(job-definitions|triggers|job-runs|secrets)(\/.*)?$/;
const REGIONS = new Set(["fr-par", "nl-ams", "pl-waw"]);
const FINAL = new Set(["succeeded", "failed", "interrupted"]);
/** What the list of runs takes, and the states a run can be in: the published schema's. */
const RUNS_PARAMETERS = new Set(["page", "page_size", "order_by", "job_definition_id", "project_id", "organization_id", "state", "states", "reasons"]);
const RUN_STATES = new Set(["unknown_state", "initialized", "validated", "queued", "running", "succeeded", "failed", "interrupting", "interrupted", "retrying"]);

export function fakeScalewayJobs({ account, host, pageSize = 100 } = {}) {
  const definitions = new Map();
  const triggers = new Map();
  const runs = new Map();
  const refs = new Map();
  const calls = [];
  const state = { outcome: "succeeded", finishesAfter: 2, failOn: null, failStatus: 500, renamed: null, frozen: false, failed: 0, denied: null, message: "the job exited with a non-zero code", exitCode: 1, executes: null };

  const json = (status, body) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const denied = (what) => json(403, { type: "permissions_denied", message: `insufficient permissions: ${what}`, details: [{ resource: what, action: "write" }] });
  const notFound = (what) => json(404, { type: "not_found", message: `${what} not found`, resource: what });
  const invalid = (argument_name, reason) => json(400, { type: "invalid_arguments", message: "invalid argument(s)", details: [{ argument_name, reason }] });
  // Real dates (the module compares them with the present), and never two the same.
  let stamp = 0;
  const now = () => new Date((stamp = Math.max(Date.now(), stamp + 1))).toISOString();

  function page(items, key, q) {
    const size = Math.min(pageSize, Number(q.get("page_size") ?? pageSize));
    const n = Math.max(1, Number(q.get("page") ?? 1));
    const field = state.renamed === key ? `${key}_v2` : key;
    return json(200, { [field]: items.slice((n - 1) * size, n * size), total_count: items.length });
  }

  /** Who calls, and what it may do: the account's own key everything, another key its policies. */
  function caller(init) {
    const token = new Headers(init.headers ?? {}).get("x-auth-token");
    const key = [...account.keys.values()].find((k) => k.secret_key === token);
    if (!key) return null;
    const own = key.access_key === account.callerKey.accessKeyId;
    const rights = key.application_id ? account.rightsOf(key.application_id) : { sets: [], projects: [] };
    const may = (set, projectId) => own || (rights.sets.includes(set) && (!projectId || rights.projects.includes(projectId)));
    return { key, own, may };
  }
  const reads = (who, projectId) => who.may("ServerlessJobsReadOnly", projectId) || who.may("ServerlessJobsFullAccess", projectId);
  const writes = (who, projectId) => who.may("ServerlessJobsFullAccess", projectId);

  /** Whether every secret a definition references can still be read: its secret there, the
   *  version it names enabled. */
  function referencesHold(definitionId) {
    for (const ref of refs.values()) {
      if (ref.job_definition_id !== definitionId) continue;
      const secret = host.secrets.get(ref.secret_manager_id);
      const version = (host.versions.get(ref.secret_manager_id) ?? []).find((v) => String(v.revision) === String(ref.secret_manager_version));
      if (!secret || secret.status === "scheduled_for_deletion" || !version || version.status !== "enabled") return false;
    }
    return true;
  }

  function newRun(d, { state: runState = "queued", at = now(), outcome = state.outcome, message = "the job exited with a non-zero code", exitCode = 1, neverStarted = false } = {}) {
    const ended = FINAL.has(runState);
    const run = {
      id: randomUUID(),
      job_definition_id: d.id,
      region: d.region,
      state: runState,
      created_at: at,
      updated_at: at,
      started_at: ended && !neverStarted ? at : null,
      terminated_at: ended && !neverStarted ? at : null,
      run_duration: ended && !neverStarted ? "3s" : null,
      // A run that went well has no exit code and no reason (a real account, 02/10/2026): only a
      // run that failed says the code its process ended with, as it is.
      exit_code: !neverStarted && runState === "failed" ? exitCode : null,
      error_message: neverStarted ? "" : runState === "failed" ? message : "",
      reason: neverStarted ? "technical_error" : runState === "failed" ? "exited_with_error" : null,
      attempts: 1,
      cpu_limit: d.cpu_limit,
      memory_limit: d.memory_limit,
      local_storage_capacity: d.local_storage_capacity,
      startup_command: d.startup_command,
      args: d.args,
      environment_variables: d.environment_variables,
    };
    Object.defineProperty(run, "_", { value: { reads: 0, outcome }, enumerable: false });
    runs.set(run.id, run);
    return run;
  }

  /** A run moves on at each read, to the end it was given. */
  function progress(run) {
    if (FINAL.has(run.state)) return;
    run._.reads += 1;
    const t = now();
    run.updated_at = t;
    // A run the provider cannot start never reaches "running": it ends interrupted, without a
    // start, an exit code or a word (a real account, 02/10/2026).
    if (run._.outcome === "never-started") {
      if (run._.reads < state.finishesAfter) return;
      run.state = "interrupted";
      run.exit_code = null;
      run.error_message = "";
      run.reason = "technical_error";
      return;
    }
    if (run._.reads < state.finishesAfter) {
      run.state = "running";
      run.started_at ??= t;
      return;
    }
    const holds = referencesHold(run.job_definition_id);
    run.state = holds ? run._.outcome : "failed";
    run.started_at ??= t;
    run.terminated_at = t;
    run.run_duration = "3s";
    run.exit_code = run.state === "failed" ? (holds ? (run._.exitCode ?? state.exitCode) : 1) : null;
    run.error_message = run.state === "failed" ? (holds ? (run._.message ?? state.message) : "a secret the job references could not be read") : "";
    run.reason = run.state === "failed" ? (holds ? "exited_with_error" : "secret_not_found") : null;
  }

  async function fakeFetch(url, init = {}) {
    const u = new URL(String(url));
    const method = String(init.method ?? "GET").toUpperCase();
    const mine = MINE.exec(u.pathname);
    if (!mine) return host.fetch(url, init);
    const [, region, kind, rest = ""] = mine;
    const seg = rest.split("/").filter(Boolean);
    const q = u.searchParams;
    const body = init.body ? JSON.parse(String(init.body)) : {};
    calls.push({ method, path: u.pathname, body });
    const who = caller(init);
    if (!who) return json(401, { type: "denied_authentication", message: "authentication is denied" });
    if (!REGIONS.has(region)) return invalid("region", "unknown region");
    // A key whose policy gives it less than the clock needs: refused for what it may not do.
    if (state.denied === "all" || (state.denied === "write" && method !== "GET")) return denied("serverless jobs");
    if (state.failOn) {
      // "GET triggers": every such call fails; "GET job-runs#2": the second one only.
      const [what, nth] = state.failOn.split("#");
      if (what === `${method} ${kind}`) {
        state.failed += 1;
        if (!nth || Number(nth) === state.failed) return json(state.failStatus, { type: "internal", message: "the provider failed" });
      }
    }

    // ── job definitions ──
    if (kind === "job-definitions") {
      if (seg.length === 0 && method === "GET") {
        const inOrganisation = (d) => !q.get("organization_id") || account.projects.get(d.project_id)?.organization_id === q.get("organization_id");
        const list = [...definitions.values()].filter((d) => d.region === region && (!q.get("project_id") || d.project_id === q.get("project_id")) && inOrganisation(d) && reads(who, d.project_id));
        return page(list, "job_definitions", q);
      }
      if (seg.length === 0 && method === "POST") {
        if (!writes(who, body.project_id)) return denied("job definition");
        if (!account.projects.has(body.project_id)) return notFound("project");
        if (!/^[a-z0-9-]+$/.test(String(body.name ?? ""))) return invalid("name", "lowercase alphanumeric characters and dashes only");
        if (!body.image_uri) return invalid("image_uri", "required");
        for (const k of ["cpu_limit", "memory_limit"]) if (!(Number.isInteger(body[k]) && body[k] > 0)) return invalid(k, "required");
        // The least ephemeral storage the provider accepts (its changelog of 25/11/2024).
        if (!(Number.isInteger(body.local_storage_capacity) && body.local_storage_capacity >= 1000)) return invalid("local_storage_capacity", "at least 1000");
        if (state.frozen) return json(200, { id: randomUUID(), name: body.name, project_id: body.project_id, region });
        const t = now();
        const d = {
          id: randomUUID(),
          name: body.name,
          project_id: body.project_id,
          region,
          created_at: t,
          updated_at: t,
          cpu_limit: body.cpu_limit,
          memory_limit: body.memory_limit,
          local_storage_capacity: body.local_storage_capacity ?? 0,
          image_uri: body.image_uri,
          command: "",
          startup_command: body.startup_command ?? [],
          args: body.args ?? [],
          environment_variables: body.environment_variables ?? {},
          job_timeout: body.job_timeout ?? "3600s",
          description: body.description ?? "",
          cron_schedule: null,
          retry_policy: { max_retries: body.retry_policy?.max_retries ?? 0 },
        };
        definitions.set(d.id, d);
        return json(200, d);
      }
      const d = definitions.get(seg[0]);
      if (!d || d.region !== region) return notFound("job definition");
      if (seg.length === 1 && method === "GET") return reads(who, d.project_id) ? json(200, d) : denied("job definition");
      if (!writes(who, d.project_id)) return denied("job definition");
      if (seg.length === 1 && method === "PATCH") {
        if (body.name !== undefined && !/^[a-z0-9-]+$/.test(String(body.name))) return invalid("name", "lowercase alphanumeric characters and dashes only");
        if (body.local_storage_capacity !== undefined && !(Number.isInteger(body.local_storage_capacity) && body.local_storage_capacity >= 1000)) return invalid("local_storage_capacity", "at least 1000");
        if (!state.frozen) {
          // Each field given replaces the one in place; a dictionary is replaced whole.
          for (const k of ["name", "cpu_limit", "memory_limit", "local_storage_capacity", "image_uri", "startup_command", "args", "environment_variables", "job_timeout", "description"]) if (body[k] !== undefined) d[k] = body[k];
          if (body.retry_policy !== undefined) d.retry_policy = { max_retries: body.retry_policy?.max_retries ?? 0 };
          d.updated_at = now();
        }
        return json(200, d);
      }
      if (seg.length === 1 && method === "DELETE") {
        if (!state.frozen) {
          for (const [id, t] of [...triggers]) if (t.job_definition_id === d.id) triggers.delete(id);
          for (const [id, r] of [...refs]) if (r.job_definition_id === d.id) refs.delete(id);
          definitions.delete(d.id);
        }
        return json(204);
      }
      if (seg.length === 2 && seg[1] === "start" && method === "POST") {
        const run = newRun(d);
        if (typeof state.executes === "function") {
          // What the provider hands the run: each reference's version, under its variable's name.
          const handed = {};
          for (const ref of refs.values()) {
            if (ref.job_definition_id !== d.id || !ref.env_var?.name) continue;
            const v = (host.versions.get(ref.secret_manager_id) ?? []).find((x) => String(x.revision) === String(ref.secret_manager_version));
            if (v?.data) handed[ref.env_var.name] = Buffer.from(String(v.data), "base64").toString("utf8");
          }
          const did = state.executes({ definition: d, secrets: handed });
          if (did) Object.assign(run._, { outcome: did.outcome ?? run._.outcome, ...(did.exitCode !== undefined ? { exitCode: did.exitCode } : {}), ...(did.message !== undefined ? { message: did.message } : {}) });
        }
        return json(200, { job_runs: [run] });
      }
    }

    // ── triggers ──
    if (kind === "triggers") {
      if (seg.length === 0 && method === "GET") {
        const d = definitions.get(q.get("job_definition_id") ?? "");
        if (!q.get("job_definition_id")) return invalid("job_definition_id", "required");
        if (!d || d.region !== region) return page([], "triggers", q);
        if (!reads(who, d.project_id)) return denied("triggers");
        return page([...triggers.values()].filter((t) => t.job_definition_id === d.id), "triggers", q);
      }
      if (seg.length === 0 && method === "POST") {
        const d = definitions.get(body.job_definition_id ?? "");
        if (!d || d.region !== region) return notFound("job definition");
        if (!writes(who, d.project_id)) return denied("trigger");
        if (!body.name) return invalid("name", "required");
        // The strictest a provider could be: a trigger's name is taken once in a Project.
        if ([...triggers.values()].some((t) => t.name === body.name && definitions.get(t.job_definition_id)?.project_id === d.project_id)) return json(409, { type: "conflict", message: "a trigger with this name exists" });
        if (!/^\S+(?: \S+){4}$/.test(String(body.cron_config?.schedule ?? ""))) return invalid("cron_config.schedule", "five fields");
        if (state.frozen) return json(200, { id: randomUUID(), job_definition_id: d.id, name: body.name });
        const at = now();
        const t = { id: randomUUID(), job_definition_id: d.id, name: body.name, cron_config: { schedule: body.cron_config.schedule, timezone: body.cron_config.timezone ?? "UTC", startup_command: body.cron_config.startup_command ?? [], args: body.cron_config.args ?? [] }, created_at: at, updated_at: at };
        triggers.set(t.id, t);
        return json(200, t);
      }
      const t = triggers.get(seg[0]);
      const d = t ? definitions.get(t.job_definition_id) : null;
      if (!t || !d || d.region !== region) return notFound("trigger");
      if (seg.length === 1 && method === "GET") return reads(who, d.project_id) ? json(200, t) : denied("trigger");
      if (!writes(who, d.project_id)) return denied("trigger");
      if (seg.length === 1 && method === "PATCH") {
        if (body.cron_config !== undefined && !/^\S+(?: \S+){4}$/.test(String(body.cron_config?.schedule ?? ""))) return invalid("cron_config.schedule", "five fields");
        if (!state.frozen) {
          if (body.name !== undefined) t.name = body.name;
          if (body.cron_config !== undefined) t.cron_config = { schedule: body.cron_config.schedule, timezone: body.cron_config.timezone ?? "UTC", startup_command: body.cron_config.startup_command ?? [], args: body.cron_config.args ?? [] };
          t.updated_at = now();
        }
        return json(200, t);
      }
      if (seg.length === 1 && method === "DELETE") {
        if (!state.frozen) triggers.delete(t.id);
        return json(204);
      }
    }

    // ── runs ──
    if (kind === "job-runs") {
      if (seg.length === 0 && method === "GET") {
        // The parameters of the published schema, and no other; a state is one of its own.
        for (const k of q.keys()) if (!RUNS_PARAMETERS.has(k)) return invalid(k, "unknown parameter");
        if (q.get("state") && !RUN_STATES.has(q.get("state"))) return invalid("state", "unknown state");
        let list = [...runs.values()].filter((r) => {
          const d = definitions.get(r.job_definition_id);
          return r.region === region && (!q.get("job_definition_id") || r.job_definition_id === q.get("job_definition_id")) && (!q.get("project_id") || d?.project_id === q.get("project_id")) && reads(who, d?.project_id);
        });
        for (const r of list) progress(r);
        if (q.get("state")) list = list.filter((r) => r.state === q.get("state"));
        list = list.sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
        if (q.get("order_by") === "created_at_desc") list.reverse();
        return page(list, "job_runs", q);
      }
      const r = runs.get(seg[0]);
      if (!r || r.region !== region) return notFound("job run");
      if (seg.length === 1 && method === "GET") {
        progress(r);
        return json(200, r);
      }
    }

    // ── references to Secret Manager ──
    if (kind === "secrets") {
      const version = (secretId, revision) => (host.versions.get(secretId) ?? []).find((v) => String(v.revision) === String(revision));
      if (seg.length === 0 && method === "GET") {
        if (!q.get("job_definition_id")) return invalid("job_definition_id", "required");
        // Not paginated: its schema gives it this one parameter, and any other is refused here,
        // so that a module that sends one is caught.
        for (const k of q.keys()) if (k !== "job_definition_id") return invalid(k, "unknown parameter");
        const d = definitions.get(q.get("job_definition_id"));
        const field = state.renamed === "secrets" ? "secrets_v2" : "secrets";
        if (!d || d.region !== region) return json(200, { [field]: [], total_count: 0 });
        if (!reads(who, d.project_id)) return denied("secret references");
        const mine = [...refs.values()].filter((r) => r.job_definition_id === d.id);
        return json(200, { [field]: mine, total_count: mine.length });
      }
      if (seg.length === 0 && method === "POST") {
        const d = definitions.get(body.job_definition_id ?? "");
        if (!d || d.region !== region) return notFound("job definition");
        if (!writes(who, d.project_id)) return denied("secret reference");
        const asked = body.secrets ?? [];
        if (!asked.length) return invalid("secrets", "required");
        if ([...refs.values()].filter((r) => r.job_definition_id === d.id).length + asked.length > 20) return invalid("secrets", "a job definition takes 20 secret references at most");
        for (const s of asked) {
          const secret = host.secrets.get(s.secret_manager_id);
          // Only a secret of the same region can be referenced.
          if (!secret || secret.region !== region || secret.status === "scheduled_for_deletion") return notFound("secret");
          if (!version(s.secret_manager_id, s.secret_manager_version)) return notFound("secret version");
          if (!s.env_var_name && !s.path) return invalid("secrets", "an environment variable name or a file path");
        }
        if (state.frozen) return json(200, { secrets: [] });
        const made = asked.map((s) => {
          const ref = { secret_id: randomUUID(), job_definition_id: d.id, secret_manager_id: s.secret_manager_id, secret_manager_version: String(s.secret_manager_version), ...(s.env_var_name ? { env_var: { name: s.env_var_name } } : { file: { path: s.path } }) };
          refs.set(ref.secret_id, ref);
          return ref;
        });
        return json(200, { secrets: made });
      }
      const ref = refs.get(seg[0]);
      const d = ref ? definitions.get(ref.job_definition_id) : null;
      if (!ref || !d || d.region !== region) return notFound("secret reference");
      if (seg.length === 1 && method === "GET") return reads(who, d.project_id) ? json(200, ref) : denied("secret reference");
      if (!writes(who, d.project_id)) return denied("secret reference");
      if (seg.length === 1 && method === "PATCH") {
        // The strictest reading of the published schema: a change says where the secret lands.
        if (!body.env_var_name && !body.path) return invalid("secrets", "an environment variable name or a file path");
        if (body.secret_manager_version !== undefined && !version(ref.secret_manager_id, body.secret_manager_version)) return notFound("secret version");
        if (!state.frozen) {
          if (body.secret_manager_version !== undefined) ref.secret_manager_version = String(body.secret_manager_version);
          if (body.env_var_name) {
            ref.env_var = { name: body.env_var_name };
            delete ref.file;
          }
        }
        return json(200, ref);
      }
      if (seg.length === 1 && method === "DELETE") {
        if (!state.frozen) refs.delete(ref.secret_id);
        return json(204);
      }
    }
    return json(404, { type: "not_found", message: `no route ${method} ${u.pathname}` });
  }

  return {
    fetch: fakeFetch,
    definitions,
    triggers,
    runs,
    refs,
    calls,
    /** A run the provider started by itself: a trigger fired at `at`. `message`: what a run that
     *  failed says of it; `exitCode`: the code it ended with; `neverStarted`: the provider ended
     *  it without ever starting it. */
    ran(definitionId, { state: runState = "succeeded", at, message, exitCode, neverStarted = false } = {}) {
      const d = definitions.get(definitionId);
      if (!d) throw new Error(`no job definition ${definitionId}`);
      return newRun(d, { state: neverStarted ? "interrupted" : runState, at: at ?? now(), neverStarted, ...(message !== undefined ? { message } : {}), ...(exitCode !== undefined ? { exitCode } : {}) });
    },
    get outcome() {
      return state.outcome;
    },
    set outcome(v) {
      state.outcome = v;
    },
    set finishesAfter(n) {
      state.finishesAfter = n;
    },
    set failOn(v) {
      state.failOn = v;
      state.failed = 0;
    },
    /** The status a failing call answers: 500, or 503 for a provider that is only busy. */
    set failWith(status) {
      state.failStatus = Number(status);
    },
    set renamed(v) {
      state.renamed = v;
    },
    set frozen(v) {
      state.frozen = Boolean(v);
    },
    /** "write": the key may read and not change; "all": it may do nothing here (null: everything). */
    set denied(v) {
      state.denied = v;
    },
    /** What a run that fails says of it (`error_message`): "" for a provider that gives no words. */
    set message(v) {
      state.message = String(v);
    },
    /** The code a run that fails ends with (`exit_code`): 1, or the one its job set. */
    set exitCode(v) {
      state.exitCode = Number(v);
    },
    /** What a run started by hand does, given the secrets it is handed (null: nothing particular). */
    set executes(fn) {
      state.executes = typeof fn === "function" ? fn : null;
    },
  };
}
