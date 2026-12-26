// fake-cloudflare-clock.mjs - The part of the Cloudflare API the clock's module talks to, in
// memory, for the clock's recettes. Not a server: a `fetch` handed to the module in-process (the
// module has no knob that would let a command line or a manifest point it elsewhere), and a
// `deploy` handed in place of the command line: a recette can never deploy for real.
//
// It keeps what the real account keeps for the clock: whether the worker is there, the secrets it
// holds, what its deployed code carries (plain-text variables: the registry's fingerprint, the
// code's fingerprint and version; and the registry itself, as a file of its own, when the folder's
// configuration attaches it), the runs the provider saw, and the worker's own control plane on its
// workers.dev address.
//
//   const cf = fakeCloudflareClock();
//   cf.fetch, cf.deploy     -> hand to the module (options.deploy, fetchImpl)
//   cf.deployed, cf.hash    -> what the account runs
//   cf.code, cf.codeVersion -> the fingerprint and the version of the code it runs (null: a clock
//                              deployed before it carried them)
//   cf.registryFile         -> the registry it carries as a file of its own (a Buffer), or null
//   cf.secrets              -> Map<name, value>
//   cf.unknown = true       -> every API call answers in error (nothing can be read)
//   cf.scriptsUnknown = true -> the list of the account's workers answers in error, whoever asks
//   cf.frozen = true        -> a deployment is accepted but the account keeps the old registry
//   cf.deploys, cf.requests, cf.triggers -> what was asked
//   cf.scripts, cf.zones    -> the account's workers and its domains, as their lists answer
//   cf.zonesUnknown = true  -> the list of the account's domains answers in error, whoever asks
//   cf.failing.set("subdomain", 429 | 0)
//                           -> a question about the workers answers that status whoever asks
//                              (0: no answer at all, the request fails)
//   cf.tokens.set(value, "all" | ["analytics", "workers", "zones"])
//                           -> the tokens the account knows, and what each may do. While none is
//                              set, any token may do everything (the recettes that are not about
//                              keys). Once one is: an unknown token is refused (401), and a token
//                              without the right answers as the real account does (read on
//                              02/10/2026 with a token that only reads the analytics): a single
//                              resource refuses it (403), a LIST answers 200 and shows it nothing
//                              (the workers, the domains, the accounts). The analytics ask for
//                              the right to read them.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const ACCOUNT = "0123456789abcdef0123456789abcdef";
/** The variables each deployment carries (the module's api.mjs). */
const REGISTRY_VAR = "HYPERVIBE_REGISTRY_SHA256";
const CODE_VAR = "HYPERVIBE_CODE_SHA256";
const VERSION_VAR = "HYPERVIBE_CODE_VERSION";
/** The registry's file in a clock's folder. */
const REGISTRY_FILE = "jobs.js";

/** Whether a clock's folder is configured to send its registry as a file of its own, next to the
 *  bundled worker (what the deployment tool does with `find_additional_modules` and a rule that
 *  names the file). */
function attachesRegistry(dir) {
  if (!dir || !existsSync(join(dir, "wrangler.toml"))) return false;
  const toml = readFileSync(join(dir, "wrangler.toml"), "utf8");
  return /^\s*find_additional_modules\s*=\s*true\s*$/m.test(toml) && /^\s*globs\s*=\s*\[[^\]]*"jobs\.js"[^\]]*\]\s*$/m.test(toml);
}
const WORKER = "hypervibe-jobs";

export function fakeCloudflareClock({ accounts = [{ id: ACCOUNT, name: "Compte de recette" }], subdomain = "exemple" } = {}) {
  const cf = { accounts, subdomain, deployed: false, hash: null, code: null, codeVersion: null, registryFile: null, frozen: false, unknown: false, contentUnknown: false, scriptsUnknown: false, zonesUnknown: false, scripts: [{ id: WORKER }, { id: "autre-worker" }], zones: [{ id: "zone-de-recette", name: "exemple.fr" }], failing: new Map(), secrets: new Map(), runs: [], invocations: [], requestsToday: null, graphqlError: null, deploys: [], requests: [], triggers: [], tokens: new Map() };
  const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const ok = (result) => answer(200, { success: true, result });
  const err = (status, message) => answer(status, { success: false, errors: [{ message }] });
  cf.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method ?? "GET";
    cf.requests.push({ method, where: `${u.hostname}${u.pathname}${u.search}`, body: init.body ?? null });
    if (u.hostname.endsWith(".workers.dev")) {
      cf.triggers.push(`${u.pathname}${u.search}`);
      const key = cf.secrets.get("ADMIN_TOKEN");
      return new Response("{}", { status: key && init.headers?.Authorization === `Bearer ${key}` ? 202 : 401 });
    }
    if (cf.unknown) return err(500, "indisponible");
    const path = u.pathname.replace(/^\/client\/v4\//, "");
    // Who asks, and what it may do (cf.tokens, above).
    const bearer = /^Bearer (.+)$/.exec(new Headers(init.headers ?? {}).get("authorization") ?? "")?.[1] ?? null;
    const rights = cf.tokens.size ? cf.tokens.get(bearer) ?? null : "all";
    if (rights === null) return answer(401, { success: false, errors: [{ code: 10000, message: "Authentication error" }] });
    const may = (what) => rights === "all" || rights.includes(what);
    if (path === "graphql") {
      if (!may("analytics")) return answer(403, { data: null, errors: [{ message: "not authorized for that account" }] });
      if (cf.graphqlError) return answer(200, { data: null, errors: [{ message: cf.graphqlError }] });
      // The pulse asks for the scheduled runs AND the worker's invocations (cf.invocations, rows as
      // Cloudflare gives them: {sum: {requests, errors}, dimensions: {datetime, status}}); the
      // quota's question asks for the day's requests only (cf.requestsToday).
      const pulse = String(init.body ?? "").includes("workersInvocationsScheduled");
      return answer(200, { data: { viewer: { accounts: [{ workersInvocationsScheduled: cf.runs, workersInvocationsAdaptive: pulse ? cf.invocations : cf.requestsToday ? [{ sum: cf.requestsToday }] : [] }] } } });
    }
    // A token that may not read the memberships lists no account (an empty list, not a refusal).
    if (path === "accounts") return ok(may("workers") ? cf.accounts : []);
    // The account's domains: a list too, so a token without the right is shown none of them.
    if (path === "zones") {
      if (cf.zonesUnknown) return err(500, "indisponible");
      return ok(may("zones") ? cf.zones : []);
    }
    const m = /^accounts\/([^/]+)\/workers\/(.+)$/.exec(path);
    if (!m || m[1] !== ACCOUNT) return err(404, "introuvable");
    // The list of the account's workers, down for whoever asks: what the probe of a token meets.
    if (cf.scriptsUnknown && m[2] === "scripts") return err(500, "indisponible");
    if (cf.failing.has(m[2])) {
      if (cf.failing.get(m[2]) === 0) throw new Error("pas de reponse");
      return err(cf.failing.get(m[2]), "indisponible");
    }
    // Without a right on the workers: their LIST answers, empty; everything else refuses.
    if (!may("workers")) return m[2] === "scripts" ? ok([]) : answer(403, { success: false, errors: [{ code: 10000, message: "Authentication error" }] });
    const rest = m[2];
    if (rest === "subdomain") return cf.subdomain ? ok({ subdomain: cf.subdomain }) : err(404, "This account has no workers.dev subdomain");
    if (rest === `services/${WORKER}`) return cf.deployed ? ok({ id: WORKER }) : err(404, "worker not found");
    if (rest === "scripts") return ok(cf.scripts);
    // What the deployed worker is made of, part by part, as the API gives it back: the bundled
    // worker, and the registry when the deployment attached it.
    const content = /^scripts\/([^/]+)\/content\/v2$/.exec(rest);
    if (content) {
      if (content[1] !== WORKER || !cf.deployed) return err(404, "worker not found");
      if (cf.contentUnknown) return err(500, "indisponible");
      const form = new FormData();
      form.append("worker.js", new File(["// le worker, fondu en un fichier\n"], "worker.js", { type: "application/javascript+module" }));
      if (cf.registryFile) form.append(REGISTRY_FILE, new File([cf.registryFile], REGISTRY_FILE, { type: "application/javascript+module" }));
      return new Response(form);
    }
    const s = /^scripts\/([^/]+)\/(settings|secrets|schedules)(?:\/(.+))?$/.exec(rest);
    if (!s) return err(404, "introuvable");
    const [, script, what, name] = s;
    if (what === "schedules") return ok({ schedules: script === WORKER ? [{ cron: "* * * * *" }] : [{ cron: "0 * * * *" }, { cron: "0 0 * * *" }] });
    if (script !== WORKER || !cf.deployed) return err(404, "worker not found");
    if (what === "settings") {
      const plain = [[REGISTRY_VAR, cf.hash], [CODE_VAR, cf.code], [VERSION_VAR, cf.codeVersion]].filter(([, v]) => v !== null && v !== undefined);
      return ok({ bindings: [...plain.map(([n, v]) => ({ type: "plain_text", name: n, text: String(v) })), ...[...cf.secrets.keys()].map((n) => ({ type: "secret_text", name: n }))] });
    }
    if (method === "GET") return ok([...cf.secrets.keys()].map((n) => ({ name: n, type: "secret_text" })));
    if (method === "PUT") {
      const body = JSON.parse(init.body);
      cf.secrets.set(body.name, body.text);
      return ok({ name: body.name });
    }
    if (method === "DELETE") {
      cf.secrets.delete(decodeURIComponent(name));
      return ok(null);
    }
    return err(405, "methode");
  };
  cf.deploy = ({ dir, hash, code = null, version = null }) => {
    cf.deploys.push(hash);
    if (!cf.frozen) {
      cf.deployed = true;
      cf.hash = hash;
      cf.code = code;
      cf.codeVersion = version;
      // The registry travels as a file of its own only when the folder's configuration says so:
      // a clock deployed by an earlier version carries it inside its bundled worker alone.
      cf.registryFile = attachesRegistry(dir) ? readFileSync(join(dir, REGISTRY_FILE)) : null;
    }
    return { ok: true };
  };
  return cf;
}

/** Where a harness keeps what the clock makes for itself, in memory. `closed`: a closed vault. */
export function fakeVault({ closed = false, lockedCode = 2 } = {}) {
  const fields = new Map();
  const closedError = () => Object.assign(new Error("coffre ferme"), { code: lockedCode });
  return {
    fields,
    keep: {
      read: (f) => {
        if (closed) throw closedError();
        return fields.get(f) ?? null;
      },
      write: (f, v) => {
        if (closed) throw closedError();
        fields.set(f, v);
      },
    },
  };
}

/** The environment of a recette whose module commits in throwaway folders: their commits skip
 *  the machine's hooks, as the other recettes' own repositories do (-c core.hooksPath=/dev/null),
 *  through the environment of the recette's process alone. */
export function quietGit(env = process.env) {
  Object.assign(env, {
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "core.hooksPath",
    GIT_CONFIG_VALUE_0: "/dev/null",
    GIT_CONFIG_KEY_1: "commit.gpgsign",
    GIT_CONFIG_VALUE_1: "false",
  });
}
