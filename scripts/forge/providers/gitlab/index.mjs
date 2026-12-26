// index.mjs - The GitLab module of the forge capability (scripts/forge/contract.mjs), through GitLab's
// command line (glab): its REST API v4 (`glab api`), on GitLab.com.
//
// Who acts (rule 3) is decided by the harness (scripts/forge/credentials.mjs): the session of this
// machine (no key: glab's own sign-in), or the organisation's key, handed to glab in GITLAB_TOKEN,
// never on a command line. Every call names its host, never the one the machine's environment would
// choose. Every list is read page after page and a failed page throws (rule 4); every change of an
// access, a list or a file is read back before it is said done (rule 9).
//
// What is particular to GitLab, and what the module makes of it:
//   - A repository is a PROJECT, designated by its full path ("group/subgroup/name"), encoded whole
//     in one segment of the API's address.
//   - GitLab reads ONE file of automations, at the root. The harness keeps each of its automations
//     in a file of its own (sheet.CI_LAYOUT.workflows), and writeAutomation keeps a root file that
//     includes them. A run is a PIPELINE, started with the name of the automation it runs; its
//     identifier comes back with the answer (rule 6).
//   - A secret is a CI/CD variable masked and hidden: its value never comes back, from the page or
//     from the API. A variable is one that is neither. Both share one set of names: a secret is
//     never written over a variable, nor a variable over a secret.
//   - Its free plan already holds the real barrier: the merge into a protected branch reserved to
//     the Maintainers (meta.barrier).
// Written from GitLab's documentation (lot 7, 5f) and tried against a stand-in; the real trials are
// those of step 5g.
//
// Recettes: HYPERVIBE_GLAB_BIN (a stand-in for glab, tests/fixtures/fake-gitlab.mjs),
// HYPERVIBE_FORGE_POLL_MS (how often a run is read), HYPERVIBE_FORGE_APPEAR_MS (how long a new
// project, a retried pipeline or a merge request's check is given).

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, ProviderError } from "../../../stack/contract.mjs";
import { CI_CONTEXT, PUBLISH_LIST, commandWords, databaseCi, markShipped, shippedDigest, untouchedShipped, workingDirOf } from "../../contract.mjs";
import { glab as glabCommand } from "./glab.mjs";
import * as sheet from "./sheet.mjs";

const SETUP = "scripts/forge/providers/gitlab/SETUP.md";
const HERE = dirname(fileURLToPath(import.meta.url));
/** The host every call names (GitLab.com; an instance of one's own is not carried yet). */
const HOST = "gitlab.com";

export const meta = Object.freeze({
  capability: "forge",
  provider: "gitlab",
  displayName: "GitLab",
  hosts: Object.freeze([HOST]),
  // The organisation's key, where the administrator's harness keeps it (its start skill writes it): the key
  // in `org_token`, the organisation's group (its full path) in `org_group`.
  // `shapes`: what GitLab's keys look like (regular expressions, as text: a personal, project or
  // group key, an application's secret, a deploy key, a runner's, a job's, a trigger's, a feed's),
  // for a last-resort scan that must never let one through: composed by the facade (tokenShapes).
  // `keysPage`: where a person sees and revokes their own keys (/delete-project points to it; the
  // path given by GitLab's documentation, read on 2026-10-13). `accountHelp`: what the
  // organisation's account is, said to the administrator before they file it (the group's path
  // was not obvious to the first one who filed it, on 2026-10-13).
  secret: Object.freeze({ item: "GITLAB", field: "org_token", accountField: "org_group", accountHelp: `the full path of the organisation's group: what follows ${HOST}/ in the group's address (https://${HOST}/acme gives acme), never its display name nor its number`, env: ["GITLAB_TOKEN"], label: "the GitLab key", shapes: Object.freeze(["gl(?:pat|oas|dt|rt|cbt|ptt|ft)-[A-Za-z0-9_-]{20,}"]), keysPage: `https://${HOST}/-/user_settings/personal_access_tokens` }),
  identities: Object.freeze(["session", "organisation"]),
  // A personal key with the "api" scope reaches every project its holder reaches: the narrowest key
  // that also creates the organisation's projects. A project's own key is a Premium feature, and
  // creates none.
  narrowestAccess: "account",
  barrier: Object.freeze({
    free: "protected-branch",
    procedure:
      "On every plan, GitLab reserves the merge into a protected branch to some roles: the default branch of a project is protected, merging allowed to its Maintainers (the project's Settings, Repository, Protected branches). The organisation's collaborators join its group as Reporters (reading) and become Developers of each project opened to them: they push their own branches and open merge requests, and only a Maintainer merges, which publishes. Approvals required before a merge, and environments only some people may deploy to, need the Premium plan (29 USD per user and per month, billed yearly, pricing page read on 2026-10-06).",
  }),
  // Where its automations live, the file GitLab reads, and the file of each automation the harness
  // writes (lot 7, 5f).
  ciLayout: Object.freeze({ ...sheet.CI_LAYOUT, files: sheet.WORKFLOWS }),
  manifest: Object.freeze({ kinds: [] }),
  // A group holds subgroups: the account a project belongs to may be "group/subgroup" (rule 1).
  nestedOwners: true,
  // An archived project runs nothing on a schedule (GitLab stops its schedules, and resumes them
  // once it is unarchived): nothing to pause before an archive.
  archiveStopsSchedules: true,
  // Only those who may push or merge into a protected branch start a pipeline on it (GitLab's
  // `can_update_branch?`, read in its code on 2026-10-11): a collaborator, a Developer, starts the
  // sealed write and read on their own working branch.
  defaultBranchRuns: "publishers",
  // What its scheduler is and does, for the clock that goes through it (lot 7, 5f-4): a pipeline
  // schedule, an object of the API beside the task's file (armSchedule).
  scheduler: sheet.SCHEDULER,
  // What the clock's watch is here (lot 7, 5f-4b).
  watch: sheet.WATCH,
  costs: Object.freeze({
    checked: "2026-10-06",
    source: sheet.PRICING,
    free: "The Free plan on GitLab.com: 400 compute minutes a month for a top-level group or a personal namespace, shared by its projects and reset on the first day of each month; 10 GiB of storage; at most 5 people in a private top-level group (public groups and personal namespaces are not limited).",
    billedWhen: [
      "compute minutes beyond the monthly allowance, bought ahead (without them, once the month's minutes are spent, GitLab's runners stop taking the namespace's new jobs, the deployments included)",
      "a paid plan (Premium), for required approvals and protected environments, or for more than 5 people in a private group",
    ],
    prices: [
      { item: "1,000 compute minutes beyond the allowance", amount: 10, currency: "USD", per: "pack, paid once", source: sheet.PRICING },
      { item: "Premium plan", amount: 29, currency: "USD", per: "user and month, billed yearly", source: sheet.PRICING },
    ],
    options: [{ name: "Premium: approvals required before a merge, protected environments", amount: 29, currency: "USD", per: "user and month, billed yearly", source: sheet.PRICING }],
  }),
  implicit: Object.freeze({ privateByDefault: "project", secretsMasked: "provider" }),
  /** The optional verbs the module does not carry yet, each with the page where it is done by
   *  hand: none today. */
  unsupported: Object.freeze({
    // git's own sign-in: GitLab's command line gives it when it signs in (glab auth login, which /start-hypervibe-code runs),
    // so the harness sets nothing for git here (07/11/2026).
    gitSignIn: "GitLab's command line signs git in when it signs in (glab auth login): nothing to set.",
    setGitSignIn: "GitLab's command line signs git in when it signs in (glab auth login): nothing to set.",
    gitCredential: "GitLab's command line hands git its access (glab auth login).",
  }),
  notApplicable: Object.freeze(["inventory", "snapshot", "remove"]),
});

// ── configuration: who acts ─────────────────────────────────────────────────
let credential = () => null;
let identity = "session";
let options = {};

export function configure({ credential: c, identity: id, options: o } = {}) {
  credential = typeof c === "function" ? c : () => null;
  identity = id ?? "session";
  options = o ?? {};
  protocolRead = null;
}

/** The organisation's key for this gesture, or null (the session of this machine). */
const key = () => credential() ?? null;
const POLL_MS = () => Number(process.env.HYPERVIBE_FORGE_POLL_MS ?? 5000);
const APPEAR_MS = () => Number(process.env.HYPERVIBE_FORGE_APPEAR_MS ?? 45000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The forge's command line, as the identity this harness chose (rule 3). */
const glab = (args, input = null) => glabCommand(args, { input, token: key() });

/** One call of the API, on GitLab.com: the body on the standard input, as JSON with its type
 *  (GitLab refuses a body it cannot tell is JSON), never an argument (rule 2). `-i`: the answer's
 *  status line and headers come first, the only place glab always gives GitLab's status (its error
 *  line leaves it out when GitLab's message is not a sentence). */
async function call(method, path, body = undefined) {
  const args = ["api", path, "-X", method, "--hostname", HOST, "-i"];
  if (body !== undefined) args.push("--input", "-", "-H", "Content-Type: application/json");
  const r = await glab(args, body !== undefined ? JSON.stringify(body) : null);
  return { ...r, ...splitResponse(r.stdout) };
}

/** The status and the body of an answer glab printed with its headers ("HTTP/2.0 404 Not Found",
 *  a header a line, an empty line, the body); status 0 when no answer came (glab failed before). */
function splitResponse(stdout) {
  const text = String(stdout ?? "");
  const head = /^HTTP\/[0-9.]+ (\d{3})[^\n]*\n/.exec(text);
  if (!head) return { status: 0, body: text };
  let rest = text.slice(head[0].length);
  for (;;) {
    const nl = rest.indexOf("\n");
    if (nl < 0) return { status: Number(head[1]), body: "" };
    const line = rest.slice(0, nl).replace(/\r$/, "");
    rest = rest.slice(nl + 1);
    if (line === "") return { status: Number(head[1]), body: rest };
  }
}

/** GitLab's own words in the body of an answer: its `message` (a sentence, or each field it refused
 *  with its reasons, `base` being the request as a whole) or its `error`, on one line. glab prints
 *  the same words on its error line in Go's notation ("glab: map[message:map[base:[...]]]"), which
 *  is never shown to a person. Null when the body says neither. */
function gitlabWords(body) {
  let parsed;
  try {
    parsed = JSON.parse(String(body ?? ""));
  } catch {
    return null;
  }
  const flat = (v, field = null) => {
    if (v === null || v === undefined) return [];
    if (Array.isArray(v)) return v.flatMap((x) => flat(x, field));
    if (typeof v === "object") return Object.entries(v).flatMap(([k, x]) => flat(x, k));
    return [field && field !== "base" ? `${field}: ${v}` : String(v)];
  };
  const words = flat(parsed?.message ?? parsed?.error ?? null).join("; ").trim();
  return words || null;
}

const said = (r) => (gitlabWords(r.body) ?? String(r.stderr || r.body || "").trim().split("\n")[0]).slice(0, 200);

/** GitLab.com's refusal of a CI/CD job for an account that has not verified its identity (the
 *  Free plan, on GitLab's own runners): the first wall of a new account (SETUP.md#identity). */
const IDENTITY = /identity verification is required/i;

function refused(r, what) {
  const status = r.status || Number(/\(HTTP (\d{3})\)|glab: HTTP (\d{3})/.exec(String(r.stderr ?? ""))?.slice(1).find(Boolean) ?? 0);
  // `detail`: everything the command line said (GitLab names what it refused in its body).
  const detail = String(`${r.stderr ?? ""}\n${r.body ?? ""}`).trim().slice(0, 1000);
  if (IDENTITY.test(detail)) {
    return new ProviderError(EXIT.NOT_CONFIGURED, `${what}: GitLab runs no automation for an account that has not verified its identity yet, which it asks of new accounts on its Free plan. Verify it once in GitLab (${SETUP}#identity says how), then start it again.`, { status, detail, reason: "identity-verification", procedure: `${SETUP}#identity` });
  }
  return new ProviderError(status === 404 ? EXIT.NOT_FOUND : EXIT.ERROR, `${what}: the forge answered ${status || "with no status"} (${said(r)}).`, { status, detail });
}

/** @returns {Promise<any>} the answer's JSON (null when the forge answers with no body)
 *  @throws ProviderError 4 on the forge's "absent", 1 on anything else (rule 4) */
async function api(method, path, body = undefined, what = `${method} ${path}`) {
  const r = await call(method, path, body);
  if (r.code !== 0) throw refused(r, what);
  const text = String(r.body ?? "").trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new ProviderError(EXIT.ERROR, `${what}: the forge's answer could not be read.`);
  }
}

/** A text the forge gives as it is (a job's log), never read as JSON. */
async function plain(path, what) {
  const r = await call("GET", path);
  if (r.code !== 0) throw refused(r, what);
  return String(r.body ?? "");
}

/** The same, with the forge's "absent" given back as null (only after a read that succeeded). */
async function maybe(method, path, body, what) {
  try {
    return await api(method, path, body, what);
  } catch (e) {
    if (e.code === EXIT.NOT_FOUND) return null;
    throw e;
  }
}

/** Every page of a list (rule 4): a page that fails throws, a list longer than `max` pages too,
 *  never a shorter list. */
async function all(path, { max = 50 } = {}) {
  const sep = path.includes("?") ? "&" : "?";
  const items = [];
  for (let n = 1; n <= max; n += 1) {
    const page = await api("GET", `${path}${sep}per_page=100&page=${n}`, undefined, `reading ${path}`);
    if (!Array.isArray(page)) throw new ProviderError(EXIT.ERROR, `reading ${path}: a page that is no list.`);
    items.push(...page);
    if (page.length < 100) return items;
  }
  throw new ProviderError(EXIT.ERROR, `reading ${path}: longer than ${max * 100} items, not read whole, nothing was done.`);
}

/** One segment of the API's address: a project's path, a namespace, a branch, a tag, a file, a
 *  key. Every slash and every dot encoded: GitLab reads a project's or a file's path whole in one
 *  segment, and a dot left bare at its end could be read as the answer's format. */
const seg = (s) => encodeURIComponent(String(s)).replace(/\./g, "%2E");
const P = (repo) => `projects/${seg(repo)}`;
const q = (s) => encodeURIComponent(String(s));

/** A project's visibility as GitLab says it, or null when it does not: never guessed (C19, rule
 *  5). An "internal" project is not public. */
const privacyOf = (p) => (typeof p.visibility === "string" ? p.visibility !== "public" : null);
/** `description`: its own, null when GitLab gives none (what the harness goes by to tell a
 *  repository it created). */
const view = (p, protocol = "https") => ({
  repo: p.path_with_namespace,
  defaultBranch: p.default_branch ?? null,
  private: privacyOf(p),
  url: p.web_url,
  remote: (protocol === "ssh" ? p.ssh_url_to_repo : p.http_url_to_repo) ?? p.http_url_to_repo ?? null,
  archived: Boolean(p.archived),
  description: typeof p.description === "string" && p.description ? p.description : null,
  // A project whose deletion GitLab scheduled (rule 13): the day it goes.
  ...(p.marked_for_deletion_on ? { pendingDeletion: { until: daysAfter(p.marked_for_deletion_on, sheet.DELETION.days) } } : {}),
});

/** How git reaches the forge from here: the protocol the person chose for GitLab's command line
 *  (ssh or https); https for the organisation's key, which no ssh key goes with. Read once per
 *  configuration. */
let protocolRead = null;
function gitProtocol() {
  if (identity === "organisation") return Promise.resolve("https");
  protocolRead ??= glab(["config", "get", "git_protocol", "--host", HOST]).then((r) => (r.code === 0 && String(r.stdout).trim() === "ssh" ? "ssh" : "https"), () => "https");
  return protocolRead;
}

// ── common verbs ─────────────────────────────────────────────────────────────
/** Its command line, and its setup sheet (the procedures a skill hands the person). */
export const requirements = () => ({ ...sheet.requirements(), setup: SETUP });

export async function status() {
  let me = null;
  try {
    me = (await api("GET", "user", undefined, "who is signed in"))?.username ?? null;
  } catch (e) {
    if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED) return { signedIn: false, reason: "vault-closed", detail: e.message };
    if (e?.code === EXIT.NOT_CONFIGURED) return { signedIn: false, reason: "not-configured", detail: e.message, procedure: `${SETUP}#organisation-key` };
    // Only GitLab's own refusal says the key is bad: no answer, a server error or a limit says
    // nothing of it, and is never "renew the key" (rule 4).
    if (identity === "organisation" && e?.status !== 401 && e?.status !== 403) return { signedIn: false, reason: "unreachable", detail: e?.message ?? String(e) };
    if (identity === "organisation") return { signedIn: false, reason: "key-refused", detail: e?.message ?? String(e), procedure: `${SETUP}#organisation-key` };
    if (e?.status && e.status !== 401 && e.status !== 403) return { signedIn: false, reason: "unreachable", detail: e?.message ?? String(e) };
    return { signedIn: false, reason: "not-signed-in", detail: e?.message ?? String(e), procedure: `${SETUP}#sign-in` };
  }
  return { signedIn: Boolean(me), account: me, identity: identity === "organisation" ? "organisation" : "session" };
}

/** The month's compute minutes, as GitLab shows them to the Owners of a top-level group
 *  (`ci_minutes_usage` of its namespace, since its 19.4): used this month, and those bought that
 *  were used. A person's own namespace, or a group read by someone else, does not show them: said
 *  unknown, with where the person reads them, never a guess (rule 11). */
export async function quotas() {
  const checked = meta.costs.checked;
  const where = "They are on GitLab: the group's (or the account's) Settings, Usage quotas, Compute usage.";
  const { account, plan, usage } = await planOf();
  if (!account) return { available: false, metrics: [], note: "No account is signed in to GitLab on this machine: nothing to read.", checked };
  const used = Number(usage?.monthly_minutes_used);
  if (!usage || !Number.isFinite(used)) return { available: false, metrics: [], note: `GitLab shows the compute minutes of a top-level group to its Owners only. ${where}`, checked };
  const bought = Number(usage.purchased_minutes_used);
  return {
    available: true,
    metrics: [{ name: "compute minutes", used, ...(Number.isFinite(bought) ? { bought } : {}), included: plan ? sheet.PLANS[plan]?.minutes ?? null : null, per: "month" }],
    checked,
  };
}

export function rules() {
  return [
    "- The project's code lives on GitLab. Whatever reaches its default branch is published to production by the deployment's automation: never push there an unfinished change.",
    "- GitLab reads one file of automations, .gitlab-ci.yml, which includes those of the harness (.gitlab/ci): an edit of that file keeps the include.",
    "- A project's secrets, variables, members and automations change through the harness (scripts/forge/forge.mjs), never by hand: every change is read back, and an automation someone edited by hand is kept as it is.",
    "- A scheduled task runs only once GitLab holds its schedule, beside its file in .gitlab/ci: the harness makes the schedule when it registers the task, and removes it with the task. A task's file written alone never runs.",
  ];
}

export async function subprocessor() {
  return {
    key: "gitlab",
    entry: {
      key: "gitlab",
      name: "GitLab Inc.",
      address: "268 Bush Street no. 350, San Francisco, CA 94104, USA",
      country: "US",
      purpose: "Hébergement du code du projet et exécution de ses automatismes (déploiement, prévisualisation)",
      dataTypes: ["Code source du projet", "Secrets des automatismes, chiffrés", "Journaux d'exécution des automatismes"],
      retention: "Durée de vie du projet ; artefacts des automatismes expirés après 30 jours par défaut",
      legalBasis: "Exécution du contrat (art. 6.1.b RGPD)",
      isEUResident: false,
      transferMechanism: "Data Privacy Framework UE-États-Unis, selon la déclaration de confidentialité de GitLab ; clauses contractuelles types (CCT) en secours",
      privacyUrl: "https://about.gitlab.com/privacy/",
      i18n: {
        en: {
          purpose: "Hosting the project's code and running its automations (deployment, preview)",
          dataTypes: ["The project's source code", "The automations' secrets, encrypted", "Execution logs of the automations"],
          retention: "Lifetime of the project; artifacts of the automations expired after 30 days by default",
          legalBasis: "Contract performance (Art. 6.1.b GDPR)",
          transferMechanism: "EU-US Data Privacy Framework, as GitLab's privacy statement says; Standard Contractual Clauses (SCC) as a fallback",
        },
      },
    },
  };
}

// ── session ──────────────────────────────────────────────────────────────────
export async function signedInAccount() {
  const me = await maybe("GET", "user", undefined, "who is signed in");
  return { login: me?.username ?? null, identity: identity === "organisation" ? "organisation" : "session" };
}

/** The organisation's group (the administrator's harness says it, rule 5); null for a person or a
 *  collaborator, whose own account is the one. */
export async function homeAccount() {
  return typeof options.account === "function" ? options.account() : options.account ?? null;
}

/** The top-level groups whose Owner the acting identity is (their full paths), read at GitLab: a
 *  service account of the organisation's group is Owner of that one only. What the administrator
 *  files as the organisation's group is checked against them (forge.mjs home). */
export async function ownedAccounts() {
  return (await all("groups?min_access_level=50&top_level_only=true")).map((g) => String(g?.full_path ?? "")).filter(Boolean).sort();
}

/** A namespace, read at GitLab: a person's own, or a group's (its full path). */
const namespaceOf = (path) => api("GET", `namespaces/${seg(path)}`, undefined, `reading the namespace ${path}`);

// ── repositories ─────────────────────────────────────────────────────────────
export async function repository(repo) {
  return view(await api("GET", P(repo), undefined, `reading ${repo}`), await gitProtocol());
}

/** A group's projects, its subgroups' included and those shared with it from elsewhere left out
 *  (rule 12: the organisation's own); a person's, those of their own namespace. */
export async function listRepositories(owner) {
  const ns = await namespaceOf(owner);
  const protocol = await gitProtocol();
  const path = ns?.kind === "group" ? `groups/${seg(owner)}/projects?include_subgroups=true&with_shared=false&order_by=id&sort=asc` : `users/${seg(owner)}/projects?order_by=id&sort=asc`;
  return (await all(path)).map((p) => view(p, protocol));
}

/** A project's path, as GitLab takes one: letters, digits, "_", "-" and ".", not starting with
 *  "-" or ".", not ending in ".git" or ".atom". */
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}$/;
const pathOk = (s) => SEGMENT.test(String(s ?? "")) && !/\.(git|atom)$/i.test(String(s));
const inside = (owner, home) => owner.toLowerCase() === home.toLowerCase() || owner.toLowerCase().startsWith(`${home.toLowerCase()}/`);

export async function createRepository({ owner, name, private: priv = true, description = "", empty = false }) {
  // A name that is not a project's is refused before anything is asked of GitLab.
  if (!String(owner ?? "").split("/").every(pathOk) || !pathOk(name)) {
    throw new ProviderError(EXIT.ERROR, `"${owner}/${name}" is not a project's path (group/name). Nothing was created.`);
  }
  const home = await homeAccount();
  // Rule 12: with the organisation's key, its projects are created in its own group (or one of
  // its subgroups).
  if (identity === "organisation" && home && !inside(String(owner), home)) {
    throw new ProviderError(EXIT.ERROR, `The organisation's projects are created in its own group (${home}), not in ${owner}: nothing was created.`);
  }
  const full = `${owner}/${name}`;
  const protocol = await gitProtocol();
  // A path a project left (renamed when its deletion was scheduled, or moved) still answers, by
  // GitLab's redirect, with that project under its new path: the path itself is free.
  const at = (p) => String(p?.path_with_namespace ?? "").toLowerCase() === full.toLowerCase();
  const there = await maybe("GET", P(full), undefined, `reading ${full}`);
  if (there && at(there)) return { repo: view(there, protocol), created: false };
  const ns = await maybe("GET", `namespaces/${seg(owner)}`, undefined, `reading the namespace ${owner}`);
  if (!ns?.id) throw new ProviderError(EXIT.NOT_FOUND, `GitLab knows no group or account ${owner} that this identity may create a project in: nothing was created.`);
  await api("POST", "projects", { name, path: name, namespace_id: ns.id, visibility: priv ? "private" : "public", description, initialize_with_readme: !empty }, `creating ${full}`);
  const deadline = Date.now() + APPEAR_MS();
  for (;;) {
    const shown = await maybe("GET", P(full), undefined, `reading ${full}`);
    if (shown && at(shown)) return { repo: view(shown, protocol), created: true };
    if (Date.now() >= deadline) throw new ProviderError(EXIT.ERROR, `${full} was accepted and never shown: it is not said created. Look at the group's projects.`);
    await sleep(Math.min(2000, APPEAR_MS()));
  }
}

export async function archiveRepository(repo) {
  await api("POST", `${P(repo)}/archive`, undefined, `archiving ${repo}`);
  if (!(await repository(repo)).archived) throw new ProviderError(EXIT.ERROR, `${repo} was not read back archived.`);
  return { archived: true };
}

/** Rule 12: a project that enters or leaves the organisation. GitLab moves it in the background
 *  (since its 19.4) and answers with the project as it was: the project is read again by its
 *  NUMBER until its namespace is the one it goes to. A move GitLab could not make (a project whose
 *  container registry holds images never leaves its top-level group) is told to the person who
 *  asked, in their to-do list, never in the answer: not shown in time, it is not said done. */
export async function transferRepository(repo, { to }) {
  const before = await api("GET", P(repo), undefined, `reading ${repo}`);
  const target = await maybe("GET", `namespaces/${seg(to)}`, undefined, `reading the namespace ${to}`);
  if (!target?.id) throw new ProviderError(EXIT.NOT_FOUND, `GitLab knows no group or account ${to} that this identity may move a project to: nothing was moved.`);
  await api("PUT", `${P(repo)}/transfer`, { namespace: target.id }, `transferring ${repo} to ${to}`);
  const deadline = Date.now() + APPEAR_MS();
  for (;;) {
    const now = await api("GET", `projects/${seg(before.id)}`, undefined, `reading ${repo}`);
    if (now?.namespace?.id === target.id) return { repo: now.path_with_namespace, state: "transferred" };
    if (Date.now() >= deadline) break;
    await sleep(Math.min(2000, POLL_MS()));
  }
  throw new ProviderError(EXIT.ERROR, `The transfer of ${repo} to ${to} was accepted and GitLab does not show it there yet: it moves projects in the background, and tells a move it could not make in the to-do list of the person who asked. Look at the project's page before trying again.`, { procedure: `${SETUP}#transfer` });
}

/** What GitLab answers on the right to delete a project: its own rule, the one its deletion is
 *  authorised by (an Owner, by membership or inherited from a group above, or an administrator),
 *  read in its GraphQL API. GraphQL never follows a project that moved: the path is the one read. */
const RIGHT_QUERY = "query($path: ID!) { currentUser { username } project(fullPath: $path) { id userPermissions { removeProject } } }";

/** Rule 13: whether this identity may delete a project, read at GitLab without changing anything. */
export async function deletionRight(repo) {
  let d;
  try {
    d = await api("POST", "graphql", { query: RIGHT_QUERY, variables: { path: repo } }, `reading the right to delete ${repo}`);
  } catch (e) {
    return { ok: null, account: null, reason: String(e?.message ?? e).slice(0, 300) };
  }
  // The right is the account's role, whatever key it acts with: no remedy depends on the key.
  const account = d?.data?.currentUser?.username ?? null;
  if (!d?.data?.project) return { ok: null, account, reason: `GitLab does not show ${repo} to ${account ?? "this account"}` };
  const may = d.data.project.userPermissions?.removeProject;
  if (may === true) return { ok: true, account };
  if (may === false) {
    return { ok: false, account, reason: `${account ?? "This account"} is not an Owner of ${repo}: GitLab lets only a project's Owners delete it`, remedy: "an Owner of the project makes this account one of its Owners (the project's Manage, Members), or deletes it" };
  }
  return { ok: null, account, reason: `GitLab did not say whether ${account ?? "this account"} may delete ${repo}` };
}

/** "YYYY-MM-DD", `days` after a day GitLab gives as "YYYY-MM-DD" (null when it gives none). */
function daysAfter(day, days) {
  const t = Date.parse(`${String(day ?? "").slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(t) ? new Date(t + days * 86400000).toISOString().slice(0, 10) : null;
}

/** Rule 13: deletes a project, and reads it back by its NUMBER (the deletion renames it). GitLab.com
 *  schedules it and deletes it `sheet.DELETION.days` days later: "pending", with the day it goes,
 *  once GitLab shows it scheduled; "deleted" once it no longer shows it. A project GitLab accepted to
 *  delete and does not show scheduled (a group above it may be scheduled already, and GitLab then
 *  does nothing) is not said deleted. */
export async function deleteRepository(repo) {
  const before = await api("GET", P(repo), undefined, `reading ${repo}`);
  const id = before.id;
  if (!before.marked_for_deletion_on) {
    const r = await call("DELETE", `projects/${seg(id)}`);
    if (r.code !== 0 && !(r.status === 400 && sheet.DELETION.alreadyScheduled.test(`${r.body ?? ""}${r.stderr ?? ""}`))) throw refused(r, `deleting ${repo}`);
  }
  const deadline = Date.now() + APPEAR_MS();
  let unread = null;
  for (;;) {
    let now;
    try {
      now = await maybe("GET", `projects/${seg(id)}`, undefined, `reading ${repo}`);
      unread = null;
    } catch (e) {
      now = undefined;
      unread = e;
    }
    if (now === null) return { deleted: true, repo: before.path_with_namespace, state: "deleted" };
    if (now?.marked_for_deletion_on) {
      const until = daysAfter(now.marked_for_deletion_on, sheet.DELETION.days);
      return { deleted: true, repo: now.path_with_namespace, state: "pending", ...(until ? { until } : {}) };
    }
    if (Date.now() >= deadline) {
      throw new ProviderError(EXIT.ERROR, unread
        ? `GitLab accepted the deletion of ${repo}, and it could not be read back (${String(unread.message).slice(0, 200)}): it is not said deleted. Look at the project's page before trying again.`
        : `GitLab accepted the deletion of ${repo} and does not show it scheduled for deletion (a group above it may be scheduled already): it is not said deleted. Look at the project's page.`, { procedure: `${SETUP}#delete-repository` });
    }
    await sleep(Math.min(2000, APPEAR_MS()));
  }
}

// ── files, without a clone ───────────────────────────────────────────────────
/** A file on a branch (HEAD: the default branch). `sha` is the commit that last changed it: what
 *  GitLab asks of whoever replaces it (putFile). */
export async function readFile(repo, path, { ref } = {}) {
  const f = await maybe("GET", `${P(repo)}/repository/files/${seg(path)}?ref=${q(ref ?? "HEAD")}`, undefined, `reading ${path} of ${repo}`);
  if (!f) return null;
  return { content: Buffer.from(String(f.content ?? "").replace(/\s+/g, ""), "base64").toString("utf8"), sha: f.last_commit_id };
}

/** Created when absent; replaced only by whoever names the commit that last changed it (`sha`):
 *  GitLab refuses otherwise. On the default branch unless `branch` says, read at GitLab (rule 5). */
export async function putFile(repo, path, content, { message, sha = null, branch } = {}) {
  if (!String(message ?? "").trim()) throw new ProviderError(EXIT.ERROR, `Writing ${path}: a commit message is required.`);
  const on = branch ?? (await repository(repo)).defaultBranch;
  const body = { branch: on, content: Buffer.from(String(content), "utf8").toString("base64"), encoding: "base64", commit_message: message, ...(sha ? { last_commit_id: sha } : {}) };
  await api(sha ? "PUT" : "POST", `${P(repo)}/repository/files/${seg(path)}`, body, `writing ${path} of ${repo}`);
  const back = await readFile(repo, path, { ref: on });
  if (back?.content !== String(content)) throw new ProviderError(EXIT.ERROR, `${path} was accepted and not read back as written on ${repo}.`);
  return { sha: back.sha };
}

/** Several files in ONE commit (GitLab's commits API): the automation and the root file that
 *  includes it land together, or not at all. */
async function commitFiles(repo, branch, message, files) {
  const actions = files.map((f) => ({ action: f.sha ? "update" : "create", file_path: f.path, content: Buffer.from(String(f.content), "utf8").toString("base64"), encoding: "base64", ...(f.sha ? { last_commit_id: f.sha } : {}) }));
  await api("POST", `${P(repo)}/repository/commits`, { branch, commit_message: message, actions }, `writing ${files.map((f) => f.path).join(", ")} on ${repo}`);
  for (const f of files) {
    const back = await readFile(repo, f.path, { ref: branch });
    if (back?.content !== String(f.content)) throw new ProviderError(EXIT.ERROR, `${f.path} was accepted and not read back as written on ${repo}.`);
  }
}

/** A file removed in a commit of its own, by whoever names the commit that last changed it
 *  (`sha`: GitLab refuses a removal otherwise), on the default branch unless `branch` says, read
 *  back absent. */
export async function removeFile(repo, path, { message, sha, branch } = {}) {
  const on = branch ?? (await repository(repo)).defaultBranch;
  await api("DELETE", `${P(repo)}/repository/files/${seg(path)}`, { branch: on, commit_message: message ?? `Remove ${path}`, ...(sha ? { last_commit_id: sha } : {}) }, `removing ${path} of ${repo}`);
  if (await readFile(repo, path, { ref: on })) throw new ProviderError(EXIT.ERROR, `${path} is still on ${repo}: not said removed.`);
  return { removed: true };
}

// ── branches and tags (rule 7) ───────────────────────────────────────────────
export async function branch(repo, name) {
  const b = await maybe("GET", `${P(repo)}/repository/branches/${seg(name)}`, undefined, `reading the branch ${name} of ${repo}`);
  return b ? { sha: b.commit?.id } : null;
}

export async function createBranch(repo, name, { from } = {}) {
  const base = from ?? (await repository(repo)).defaultBranch;
  const at = await branch(repo, base);
  if (!at) throw new ProviderError(EXIT.NOT_FOUND, `No branch ${base} in ${repo}: ${name} was not created.`);
  const there = await branch(repo, name);
  if (there) return { sha: there.sha, created: false };
  await api("POST", `${P(repo)}/repository/branches`, { branch: name, ref: at.sha }, `creating the branch ${name} of ${repo}`);
  const back = await branch(repo, name);
  if (!back) throw new ProviderError(EXIT.ERROR, `The branch ${name} was accepted and never shown on ${repo}.`);
  return { sha: back.sha, created: true };
}

/** What `head` holds that `base` does not, and the other way round: two comparisons from their
 *  common ancestor. GitLab lists every commit of a comparison, even when it stops computing the
 *  differences in time (compare_timeout): the count stands. An answer without its list is unknown,
 *  never "nothing ahead" (rule 4). */
export async function compareBranches(repo, base, head) {
  const one = async (from, to) => {
    const c = await api("GET", `${P(repo)}/repository/compare?from=${q(from)}&to=${q(to)}`, undefined, `comparing ${to} with ${from} on ${repo}`);
    if (!Array.isArray(c?.commits)) throw new ProviderError(EXIT.ERROR, `Comparing ${to} with ${from} on ${repo}: the forge's answer says no commits.`);
    return c.commits.length;
  };
  return { ahead: await one(base, head), behind: await one(head, base) };
}

export async function tag(repo, name, sha) {
  const read = () => maybe("GET", `${P(repo)}/repository/tags/${seg(name)}`, undefined, `reading the tag ${name}`);
  if (!(await read())) await api("POST", `${P(repo)}/repository/tags`, { tag_name: name, ref: sha }, `setting the tag ${name} on ${repo}`);
  const back = await read();
  if (back?.commit?.id !== sha) throw new ProviderError(EXIT.ERROR, `The tag ${name} was not read back at ${sha.slice(0, 7)} on ${repo}: the work is not kept.`);
  return { sha };
}

export async function deleteBranch(repo, name, { keptAs = null } = {}) {
  const main = (await repository(repo)).defaultBranch;
  if (name === main) throw new ProviderError(EXIT.ERROR, `${name} is the default branch of ${repo}: never deleted.`);
  const at = await branch(repo, name);
  if (!at) return { deleted: false };
  const { ahead } = await compareBranches(repo, main, name);
  if (ahead > 0) {
    const kept = keptAs ? await maybe("GET", `${P(repo)}/repository/tags/${seg(keptAs)}`, undefined, `reading the tag ${keptAs}`) : null;
    if (kept?.commit?.id !== at.sha) {
      throw new ProviderError(EXIT.ERROR, `${name} holds ${ahead} commit(s) ${main} does not, kept under no tag read back at its last commit (rule 7): not deleted.`);
    }
  }
  await api("DELETE", `${P(repo)}/repository/branches/${seg(name)}`, undefined, `deleting the branch ${name} of ${repo}`);
  if (await branch(repo, name)) throw new ProviderError(EXIT.ERROR, `The branch ${name} is still on ${repo}: not said deleted.`);
  return { deleted: true };
}

/** Every branch of the project, every page (rule 4). GitLab may show a list up to 30 seconds old:
 *  to show, never what a gesture acts on. */
export async function branches(repo) {
  return (await all(`${P(repo)}/repository/branches`)).map((b) => ({ name: b.name, sha: b.commit?.id ?? null }));
}

/** The latest commits of a branch, newest first, `limit` at most (100 at most). GitLab ties a
 *  commit to no account of its own, only to the name and address written in it: `login` is null,
 *  never guessed from them (rule 5). A branch GitLab does not know is absent (4). */
export async function commits(repo, { ref, limit = 20 } = {}) {
  if (!ref) throw new ProviderError(EXIT.ERROR, "commits: the branch is named (rule 5), never assumed.");
  const n = Math.min(Math.max(Math.trunc(Number(limit)) || 1, 1), 100);
  if (!(await branch(repo, ref))) throw new ProviderError(EXIT.NOT_FOUND, `${repo} has no branch ${ref}.`);
  const list = await api("GET", `${P(repo)}/repository/commits?ref_name=${q(ref)}&per_page=${n}`, undefined, `reading the commits of ${ref} on ${repo}`);
  if (!Array.isArray(list)) throw new ProviderError(EXIT.ERROR, `Reading the commits of ${ref} on ${repo}: the forge's answer is no list.`);
  return list.slice(0, n).map((c) => ({ sha: c.id, login: null, author: c.author_name ?? null, date: c.authored_date ?? c.created_at ?? null, message: String(c.message ?? "") }));
}

// ── merge requests ───────────────────────────────────────────────────────────
/** A request's number in its project (its iid): what GitLab's pages and the API name it by. */
const requestOf = (m) => ({ id: String(m.iid), url: m.web_url, state: m.state === "opened" ? "open" : m.state });

export async function openMergeRequest(repo, { head, base, title, body = "" }) {
  const into = base ?? (await repository(repo)).defaultBranch;
  const mr = await api("POST", `${P(repo)}/merge_requests`, { source_branch: head, target_branch: into, title, description: body }, `opening a merge request of ${head} on ${repo}`);
  if (!mr?.iid) throw new ProviderError(EXIT.ERROR, `The merge request of ${head} on ${repo}: the forge gave no number.`);
  return { id: String(mr.iid), url: mr.web_url };
}

/** The open request of a branch of the project itself (never one from a fork that bears the same
 *  branch's name), into `base` when it is given. */
export async function findMergeRequest(repo, { head, base } = {}) {
  const list = await all(`${P(repo)}/merge_requests?state=opened&source_branch=${q(head)}${base ? `&target_branch=${q(base)}` : ""}`, { max: 5 });
  const mr = list.find((m) => m.source_project_id === undefined || m.source_project_id === m.target_project_id);
  return mr ? requestOf(mr) : null;
}

/** The open requests, into `base` when it is given, every page (rule 4). */
export async function mergeRequests(repo, { base } = {}) {
  const list = await all(`${P(repo)}/merge_requests?state=opened${base ? `&target_branch=${q(base)}` : ""}`);
  return list.map((m) => ({ id: String(m.iid), url: m.web_url, title: String(m.title ?? ""), author: m.author?.username ?? null, head: m.source_branch ?? null, base: m.target_branch ?? null }));
}

/** GitLab checks in the background whether a request can be merged, after it opens or changes:
 *  merged too soon, it refuses. The check is waited for (bounded), then the request is merged at
 *  the commit it was read at, never one pushed in between. Merged, the commit its target branch
 *  now ends with comes back: the deployment of THAT commit is what follows (rule 6). */
// The merge commit's message is written here, never the branch's own messages gathered (bench of
// 08/11/2026: a "[skip ci]" in one commit of the branch reached the default branch with the squash,
// and the forge started no automation, so the publication was never deployed).
const MERGE_NOTE = "Published through the harness.";
const unskipped = (text) => String(text ?? "").replace(/\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]|\*\*\*NO_CI\*\*\*/gi, "").replace(/\s+/g, " ").trim();

export async function mergeMergeRequest(repo, id, { method = "squash" } = {}) {
  const path = `${P(repo)}/merge_requests/${seg(id)}`;
  const deadline = Date.now() + APPEAR_MS();
  let mr;
  for (;;) {
    mr = await api("GET", path, undefined, `reading the merge request ${id} of ${repo}`);
    if (!["checking", "unchecked", "preparing", "approvals_syncing"].includes(String(mr?.detailed_merge_status)) || Date.now() >= deadline) break;
    await sleep(Math.min(2000, POLL_MS()));
  }
  if (mr?.state !== "opened") throw new ProviderError(EXIT.ERROR, `The merge request ${id} of ${repo} is ${mr?.state ?? "unknown"}: nothing was merged.`);
  const squash = method === "squash";
  const r = await api("PUT", `${path}/merge`, { squash, ...(mr.sha ? { sha: mr.sha } : {}), ...(squash ? { squash_commit_message: `${unskipped(mr.title) || "Publication"}\n\n${MERGE_NOTE}` } : { merge_commit_message: `${unskipped(mr.title) || "Publication"}\n\n${MERGE_NOTE}` }) }, `merging the merge request ${id} of ${repo}`);
  if (r?.state !== "merged") throw new ProviderError(EXIT.ERROR, `The merge request ${id} of ${repo} was not read back merged.`);
  // A merge commit when the project makes one; else, fast-forwarded, the squashed commit or the
  // request's own last commit.
  const sha = r.merge_commit_sha ?? (squash ? r.squash_commit_sha : null) ?? r.sha ?? null;
  if (!sha) throw new ProviderError(EXIT.ERROR, `The merge request ${id} of ${repo}: the forge gave no merge commit.`);
  return { sha };
}

// ── secrets and variables (rule 2) ───────────────────────────────────────────
// One set of names for both, at the project's level, for every environment ("*"): named in the
// address of a read or a removal, in the body of a change. Always a RAW value: GitLab would read a
// "$" in it as a variable to expand otherwise (a password is no template), and masks a raw value
// whatever its characters.
const SCOPE = "filter%5Benvironment_scope%5D=%2A";
const EVERY = Object.freeze({ environment_scope: "*" });
const variableAt = (repo, name) => maybe("GET", `${P(repo)}/variables/${seg(name)}?${SCOPE}`, undefined, `reading the variable ${name} of ${repo}`);
const secretish = (v) => Boolean(v?.masked || v?.hidden);

/** The names of the project's secrets (its masked variables), every page; never a value (rule 2). */
export async function secretNames(repo) {
  const list = await all(`${P(repo)}/variables`);
  return new Set(list.filter(secretish).map((v) => v.key));
}

/** A secret: a variable masked and hidden, its value in the request's body (rule 2), never shown
 *  again. GitLab masks a raw value of one line, with no space, of 8 characters at least: another
 *  is refused there, and said. */
export async function setSecret(repo, name, value) {
  if (!String(value ?? "").trim()) throw new ProviderError(EXIT.ERROR, `${name} would be set to an empty value on ${repo}: nothing was written.`);
  const now = await variableAt(repo, name);
  if (now && !secretish(now)) throw new ProviderError(EXIT.ERROR, `${repo} has a variable ${name} whose value can be read: a secret is never written over it. Nothing was written.`);
  try {
    if (now) await api("PUT", `${P(repo)}/variables/${seg(name)}`, { value: String(value), raw: true, filter: EVERY }, `setting ${name} on ${repo}`);
    else await api("POST", `${P(repo)}/variables`, { key: name, value: String(value), masked_and_hidden: true, protected: false, raw: true, environment_scope: "*", variable_type: "env_var" }, `setting ${name} on ${repo}`);
  } catch (e) {
    if (e?.status === 400 && /value/i.test(String(e.detail ?? ""))) {
      throw new ProviderError(EXIT.ERROR, `GitLab will not mask this value of ${name}: it masks one line, with no space, of 8 characters at least. ${name} was not written on ${repo}.`, { status: 400, procedure: `${SETUP}#secrets` });
    }
    throw e;
  }
  if (!secretish(await variableAt(repo, name))) throw new ProviderError(EXIT.ERROR, `${name} was accepted and is not listed as a secret on ${repo}.`);
}

/** One already gone is not an error; a variable of that name is no secret, and stays. */
export async function deleteSecret(repo, name) {
  const now = await variableAt(repo, name);
  if (!now || !secretish(now)) return;
  await maybe("DELETE", `${P(repo)}/variables/${seg(name)}?${SCOPE}`, undefined, `removing ${name} from ${repo}`);
  if (await variableAt(repo, name)) throw new ProviderError(EXIT.ERROR, `${name} is still on ${repo}: not said removed.`);
}

export async function readVariable(repo, name) {
  const v = await variableAt(repo, name);
  if (!v) return { exists: false };
  if (secretish(v)) throw new ProviderError(EXIT.ERROR, `${name} is a secret of ${repo}: its value is never read.`);
  return { exists: true, value: String(v.value ?? "") };
}

export async function setVariable(repo, name, value) {
  const now = await variableAt(repo, name);
  if (secretish(now)) throw new ProviderError(EXIT.ERROR, `${name} is a secret of ${repo}: a variable is never written over it. Nothing was written.`);
  if (now) await api("PUT", `${P(repo)}/variables/${seg(name)}`, { value: String(value), raw: true, filter: EVERY }, `writing the variable ${name} of ${repo}`);
  else await api("POST", `${P(repo)}/variables`, { key: name, value: String(value), masked: false, protected: false, raw: true, environment_scope: "*", variable_type: "env_var" }, `writing the variable ${name} of ${repo}`);
  const back = await readVariable(repo, name);
  if (!back.exists || back.value !== String(value)) throw new ProviderError(EXIT.ERROR, `The variable ${name} was not read back as written on ${repo}.`);
}

export async function deleteVariable(repo, name) {
  const now = await variableAt(repo, name);
  if (!now) return;
  if (secretish(now)) throw new ProviderError(EXIT.ERROR, `${name} is a secret of ${repo}: it is removed as one (deleteSecret). Nothing was removed.`);
  await maybe("DELETE", `${P(repo)}/variables/${seg(name)}?${SCOPE}`, undefined, `removing the variable ${name} of ${repo}`);
  if (await variableAt(repo, name)) throw new ProviderError(EXIT.ERROR, `The variable ${name} is still on ${repo}.`);
}

// ── a value every collaborator reads (lot 7, 5f-3b-3) ────────────────────────
// A collaborator, a Developer, reads no variable of the project: a value the administrator posts for
// every collaborator (the transport's public key) is a file of the default branch (sheet.SHARED),
// which every Developer reads and only those who may publish change. Posting it starts no pipeline.
const VALUE_NAME = /^[A-Z][A-Z0-9_]*$/;
function sharedPath(name) {
  if (!VALUE_NAME.test(String(name))) throw new ProviderError(EXIT.ERROR, `"${name}" is not the name of a value: nothing was read nor written.`);
  return `${sheet.SHARED}/${name}`;
}

export async function readSharedValue(repo, name) {
  const f = await readFile(repo, sharedPath(name));
  return f ? { exists: true, value: f.content.replace(/\r?\n$/, "") } : { exists: false };
}

export async function setSharedValue(repo, name, value) {
  const path = sharedPath(name);
  const text = String(value ?? "");
  if (!text.trim() || /[\r\n]/.test(text)) throw new ProviderError(EXIT.ERROR, `${name} is posted as one line, never empty: nothing was written on ${repo}.`);
  const there = await readFile(repo, path);
  if (there?.content === `${text}\n`) return { changed: false };
  await putFile(repo, path, `${text}\n`, { message: `${name}, posted for every collaborator of the project [skip ci]`, sha: there?.sha ?? null });
  return { changed: true };
}

// ── who may publish (rule 8) ─────────────────────────────────────────────────
const listOf = (v) => (v.exists ? v.value.split(",").map((s) => s.trim()).filter(Boolean) : []);

export async function publishers(repo) {
  return listOf(await readVariable(repo, PUBLISH_LIST));
}

async function changePublishers(repo, login, grant) {
  const now = await publishers(repo);
  const has = now.includes(login);
  if (has === grant) return { changed: false, publishers: now };
  const next = grant ? [...now, login] : now.filter((l) => l !== login);
  // An empty list is no variable at all: read the same (nobody), and never an empty value GitLab
  // might refuse.
  if (next.length) await setVariable(repo, PUBLISH_LIST, next.join(","));
  else await deleteVariable(repo, PUBLISH_LIST);
  const back = await publishers(repo);
  if (back.includes(login) !== grant) throw new ProviderError(EXIT.ERROR, `The list of who may publish ${repo} was not read back changed.`);
  return { changed: true, publishers: back };
}

export const grantPublish = (repo, login) => changePublishers(repo, login, true);
export const revokePublish = (repo, login) => changePublishers(repo, login, false);

/** Whether an account may update the default branch of a project, push or merge, read in GitLab's
 *  own rule of that branch, which every member reads, and the account's role in the project, its
 *  groups' included (lot 7, 5f-5c): true, false, or null when it cannot be told (the branch has no
 *  rule; a rule names people or groups; an answer that could not be read). */
async function mayUpdateDefault(repo, login) {
  try {
    const main = (await repository(repo)).defaultBranch;
    const rule = await maybe("GET", `${P(repo)}/protected_branches/${seg(main)}`, undefined, `reading the protection of ${main} on ${repo}`);
    if (!rule) return null;
    const levels = [...(Array.isArray(rule.push_access_levels) ? rule.push_access_levels : []), ...(Array.isArray(rule.merge_access_levels) ? rule.merge_access_levels : [])];
    if (levels.some((l) => l.user_id || l.group_id)) return null;
    const member = (await all(`${P(repo)}/members/all`)).find((m) => String(m.username ?? "").toLowerCase() === String(login).toLowerCase());
    const level = Number(member?.access_level ?? 0);
    return levels.some((l) => Number(l.access_level) > 0 && level >= Number(l.access_level));
  } catch {
    return null;
  }
}

/** GitLab's own barrier first (rule 8): an account that may neither push nor merge into the default
 *  branch publishes nothing, whatever the list says, and that is read without the list, which a
 *  Developer cannot read (a variable of the project, shown to its Maintainers only). The list is read
 *  for the others; unreadable, it says neither yes nor no. */
export async function mayPublish(repo, { login } = {}) {
  let who = login ?? null;
  try {
    who ??= (await signedInAccount()).login;
  } catch {
    who = null;
  }
  if (!who) return { may: null, login: null };
  if ((await mayUpdateDefault(repo, who)) === false) return { may: false, login: who };
  try {
    return { may: (await publishers(repo)).includes(who), login: who };
  } catch {
    return { may: null, login: who };
  }
}

// ── automations (rules 6 and 10) ─────────────────────────────────────────────
/** An automation's file name, from its path. */
const fileOf = (w) => String(w).split("@")[0].split("/").pop();
const ROOT = sheet.CI_LAYOUT.root;

/** What the root file needs for the harness's automations to run: written with the first of them,
 *  an earlier version of the harness's own replaced, a person's own kept when it includes them.
 *  A person's own that does not include them is refused, and said: the automation would never
 *  run (rule 10: never replaced without their word). */
async function rootFor(repo) {
  const wanted = markShipped(sheet.rootText());
  const there = await readFile(repo, ROOT);
  if (!there) return { path: ROOT, content: wanted, sha: null };
  if (there.content === wanted || sheet.includesAutomations(there.content)) return null;
  if (untouchedShipped(there.content)) return { path: ROOT, content: wanted, sha: there.sha };
  throw new ProviderError(EXIT.ERROR, `${ROOT} of ${repo} is the project's own, and does not include ${sheet.CI_LAYOUT.workflows}: an automation written there would never run. Add its include line (${SETUP}#automations), then retry. Nothing was written.`, { procedure: `${SETUP}#automations` });
}

/** Written with the harness's mark (the caller marks it); a copy someone edited is theirs. An
 *  automation of the harness's folder lands in ONE commit with the root file that includes it. */
export async function writeAutomation(repo, path, content, { message, before = [], replace = false } = {}) {
  const there = await readFile(repo, path);
  const same = there?.content === String(content);
  // An untouched copy: one the harness marked, or one of the versions it shipped before the mark.
  const untouched = there && (untouchedShipped(there.content) || before.includes(shippedDigest(there.content)));
  if (there && !same && !untouched && !replace) return { written: false, kept: "edited" };
  const root = path.startsWith(`${sheet.CI_LAYOUT.workflows}/`) ? await rootFor(repo) : null;
  if (same && !root) return { written: false };
  const files = [...(same ? [] : [{ path, content: String(content), sha: there?.sha ?? null }]), ...(root ? [root] : [])];
  const main = (await repository(repo)).defaultBranch;
  await commitFiles(repo, main, message ?? `Update ${fileOf(path)} (harness)`, files);
  return { written: !same, ...(root ? { root: "written" } : {}) };
}

/** GitLab's words for a pipeline that ended, in the contract's. A pipeline left waiting for a
 *  manual job ran nothing of the harness's: it failed. */
const PIPELINE_END = Object.freeze({ success: "success", failed: "failed", canceled: "canceled", skipped: "canceled", manual: "failed" });
const ended = (status) => Object.hasOwn(PIPELINE_END, String(status));
const RUN_STATE = Object.freeze({ created: "queued", waiting_for_resource: "queued", waiting_for_callback: "queued", preparing: "queued", pending: "queued", scheduled: "queued", running: "running", canceling: "running", ...PIPELINE_END });

/** The jobs of a pipeline, its last attempt of each (rule 4: every page). */
const jobsOf = (repo, pipeline) => all(`${P(repo)}/pipelines/${seg(pipeline)}/jobs?include_retried=false`);
const traceOf = (repo, job) => plain(`${P(repo)}/jobs/${seg(job.id)}/trace`, `reading the log of the job ${job.name} of ${repo}`);

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
/** The header GitLab's runner puts before each line of a log, unless a job turns it off: the time,
 *  the stream, and " " for a line or "+" for the rest of a line it cut (beyond 8 KB). */
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z [0-9a-f]{2}[OE][ +]/;
/** The lines a job printed, without their colours, nor the time GitLab writes before each, a line
 *  it cut joined again, as GitLab's own reader does. */
function linesOf(text) {
  const out = [];
  for (const raw of String(text ?? "").replace(ANSI, "").split(/\r\n|\n|\r/)) {
    const stamp = STAMP.exec(raw);
    if (!stamp) out.push(raw);
    else if (stamp[0].endsWith("+") && out.length) out[out.length - 1] += raw.slice(stamp[0].length);
    else out.push(raw.slice(stamp[0].length));
  }
  return out;
}
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** What follows a marker printed on a line of its own ("<NAME> <value>"), wherever the line starts. */
const valueAfter = (line, name) => new RegExp(`(?:^|\\s)${escape(name)} (.+)$`).exec(line)?.[1]?.trim() ?? null;

/** Why a run failed, in its own words: the last reason its scripts gave (MARKERS.error), else what
 *  GitLab says of its failed job. Best effort: a log that cannot be read leaves GitLab's word. */
async function reasonOf(repo, jobs) {
  const failed = jobs.filter((j) => j.status === "failed");
  let reason = null;
  for (const j of failed) {
    let text = "";
    try {
      text = await traceOf(repo, j);
    } catch {
      text = "";
    }
    for (const line of linesOf(text)) reason = valueAfter(line, sheet.MARKERS.error) ?? reason;
  }
  if (reason) return reason;
  const j = failed.at(-1);
  return j ? `${j.name}: ${j.failure_reason ?? "failed"}` : null;
}

/** What a run said for the harness to read (MARKERS.notice), never a value: a log that cannot be
 *  read throws (rule 4). */
async function notesOf(repo, jobs) {
  const notes = {};
  for (const j of jobs) {
    for (const line of linesOf(await traceOf(repo, j))) {
      const said = valueAfter(line, sheet.MARKERS.notice);
      if (!said) continue;
      try {
        const n = JSON.parse(said);
        if (typeof n?.title === "string" && typeof n?.message === "string") notes[n.title] = n.message;
      } catch {
        // a line that is no note of the harness's
      }
    }
  }
  return notes;
}

/** The end of a pipeline: `jobs` the jobs it is judged by (THE deployment's job, for a deployment). */
async function endOf(repo, p, jobs, state = PIPELINE_END[p.status] ?? "failed") {
  const out = { state, id: String(p.id), url: p.web_url, sha: p.sha };
  if (state !== "success") {
    const why = await reasonOf(repo, jobs);
    if (why) out.reason = why;
  } else {
    const notes = await notesOf(repo, jobs);
    if (Object.keys(notes).length) out.notes = notes;
  }
  return out;
}

/** THIS run (rule 6): a pipeline that runs the automation named, its identifier read in the answer.
 *  What it runs and its inputs travel as the INPUTS of the pipeline (sheet.RUN), never as variables
 *  of a pipeline, which GitLab may refuse. */
export async function runAutomation(repo, file, { ref, inputs = {} } = {}) {
  const on = ref ?? (await repository(repo)).defaultBranch;
  const name = fileOf(file);
  const given = { [sheet.RUN.inputs.automation]: name };
  if (Object.keys(inputs).length) given[sheet.RUN.inputs.inputs] = Buffer.from(JSON.stringify(inputs), "utf8").toString("base64");
  let p;
  try {
    p = await api("POST", `${P(repo)}/pipeline`, { ref: on, inputs: given }, `starting ${name} on ${repo}`);
  } catch (e) {
    // GitLab refuses a pipeline none of whose jobs would run, and creates nothing: the automation
    // is paused, or none of its jobs takes this run (read without the project's variables, which a
    // collaborator may not read).
    if (e?.status === 400 && /would have been empty|did not run/i.test(String(e.detail ?? ""))) {
      throw new ProviderError(EXIT.ERROR, `GitLab started nothing on ${repo}: ${name} is paused (its project variable ${sheet.pausedVariable(name)}), or none of its jobs takes a run on ${on}. Nothing was done.`, { status: 400, detail: e.detail });
    }
    // A protected branch: only those who may push or merge into it start a pipeline there.
    if (e?.status === 400 && /sufficient permission to run a pipeline/i.test(String(e.detail ?? ""))) {
      throw new ProviderError(EXIT.ERROR, `GitLab starts a pipeline on ${on} only for those who may push or merge into it, and this account may not: nothing was started on ${repo}.`, { status: 400, detail: e.detail });
    }
    throw e;
  }
  if (!p?.id) {
    throw new ProviderError(EXIT.ERROR, `${name} was started on ${repo}, and the forge did not say which pipeline: it is not followed blind (rule 6). Look at the project's pipelines.`);
  }
  return { id: String(p.id), state: RUN_STATE[p.status] ?? "queued", url: p.web_url ?? null, ...(p.sha ? { sha: p.sha } : {}) };
}

/** THIS run, followed to its end. GitLab numbers no attempt of a pipeline: rerun gives the
 *  pipeline back once its retry has started, so the end read here is the new one's (`attempt`,
 *  the number of an attempt where a forge numbers them, has nothing to designate here). */
export async function waitRun(repo, id, { timeoutSeconds = 900 } = {}) {
  const deadline = Date.now() + timeoutSeconds * 1000;
  for (;;) {
    const p = await api("GET", `${P(repo)}/pipelines/${seg(id)}`, undefined, `reading the pipeline ${id} of ${repo}`);
    if (ended(p.status)) return endOf(repo, p, await jobsOf(repo, p.id));
    if (Date.now() >= deadline) return { state: "timeout", id: String(id), url: p.web_url, sha: p.sha, reason: `still ${p.status} after ${timeoutSeconds} s` };
    await sleep(POLL_MS());
  }
}

/** THE deployment of a commit: the pipeline of THAT commit that carries the deployment's job
 *  (sheet.JOBS), followed until it ends, and judged by that job alone. A pipeline of another
 *  commit is never taken for it, even when the forge would hand one (rule 6). */
export async function waitDeployment(repo, { sha, environment = "production", timeoutSeconds = 900 } = {}) {
  if (!sha) throw new ProviderError(EXIT.ERROR, "THIS deployment: its commit (rule 6), never the latest run.");
  const job = environment === "production" ? sheet.JOBS.production : sheet.JOBS.preview;
  const deadline = Date.now() + timeoutSeconds * 1000;
  for (;;) {
    const list = await api("GET", `${P(repo)}/pipelines?sha=${q(sha)}&order_by=id&sort=desc&per_page=20`, undefined, `reading the pipelines of ${sha.slice(0, 7)} on ${repo}`);
    let mine = null;
    for (const p of (Array.isArray(list) ? list : []).filter((x) => x.sha === sha)) {
      const jobs = await jobsOf(repo, p.id);
      const j = jobs.find((x) => x.name === job);
      if (j) {
        mine = { p, j };
        break;
      }
    }
    if (mine && ended(mine.p.status)) return endOf(repo, mine.p, [mine.j], PIPELINE_END[mine.j.status] ?? "failed");
    if (Date.now() >= deadline) {
      if (mine) return { state: "timeout", id: String(mine.p.id), url: mine.p.web_url, sha, reason: `still ${mine.p.status} after ${timeoutSeconds} s` };
      const file = environment === "production" ? sheet.WORKFLOWS.production : sheet.WORKFLOWS.preview;
      const known = await readFile(repo, `${sheet.CI_LAYOUT.workflows}/${file}`, { ref: sha });
      return { state: "timeout", sha, reason: known ? `no pipeline of ${sha.slice(0, 7)} ran ${job} in ${timeoutSeconds} s` : `${file} is not an automation of ${repo} at ${sha.slice(0, 7)}: nothing deploys this commit` };
    }
    await sleep(POLL_MS());
  }
}

/** THIS run again (rule 6): GitLab retries the pipeline's failed jobs, in the same pipeline. It
 *  numbers no attempt, so the pipeline is given back only once it shows the retry started (or
 *  ended anew): read right after the gesture, it can still show the end that was retried. */
export async function rerun(repo, id) {
  const path = `${P(repo)}/pipelines/${seg(id)}`;
  const before = await api("GET", path, undefined, `reading the pipeline ${id} of ${repo}`);
  await api("POST", `${path}/retry`, undefined, `starting the pipeline ${id} of ${repo} again`);
  const deadline = Date.now() + APPEAR_MS();
  for (;;) {
    const now = await api("GET", path, undefined, `reading the pipeline ${id} of ${repo}`);
    if (!ended(now.status) || now.finished_at !== before.finished_at) return { id: String(id), state: RUN_STATE[now.status] ?? "queued" };
    if (Date.now() >= deadline) throw new ProviderError(EXIT.ERROR, `The retry of the pipeline ${id} of ${repo} was accepted and never shown started: it is not said started. Look at the pipeline's page.`);
    await sleep(Math.min(2000, POLL_MS()));
  }
}

/** The first value each named marker took in a run's logs ("<NAME> <value>", printed on a line of
 *  its own by the run's scripts). A log that could not be read throws: it is never taken for a run
 *  that printed nothing (rule 4). */
async function markersOf(repo, jobs, names) {
  const out = {};
  for (const j of jobs) {
    for (const line of linesOf(await traceOf(repo, j))) {
      for (const name of names) {
        if (out[name] !== undefined) continue;
        const v = valueAfter(line, name);
        if (v !== null) out[name] = v;
      }
    }
  }
  return out;
}

export async function runResult(repo, id, { markers = [] } = {}) {
  const p = await api("GET", `${P(repo)}/pipelines/${seg(id)}`, undefined, `reading the pipeline ${id} of ${repo}`);
  if (!ended(p.status)) throw new ProviderError(EXIT.ERROR, `The pipeline ${id} of ${repo} is still ${p.status}: it has no result yet (waitRun follows it).`);
  const jobs = await jobsOf(repo, p.id);
  const end = await endOf(repo, p, jobs);
  if (!markers.length) return end;
  return { ...end, markers: await markersOf(repo, jobs, markers) };
}

/** An automation put to sleep, or woken: a variable of the project its jobs read
 *  (sheet.pausedVariable), read back. An automation the project does not carry is absent. */
export async function setAutomationEnabled(repo, file, enabled) {
  const name = fileOf(file);
  if (!(await readFile(repo, `${sheet.CI_LAYOUT.workflows}/${name}`))) throw new ProviderError(EXIT.NOT_FOUND, `${name} is not an automation of ${repo}.`);
  const paused = sheet.pausedVariable(name);
  if (enabled) await deleteVariable(repo, paused);
  else await setVariable(repo, paused, "1");
  const now = !(await readVariable(repo, paused)).exists;
  if (now !== Boolean(enabled)) throw new ProviderError(EXIT.ERROR, `${name} was not read back ${enabled ? "enabled" : "disabled"} on ${repo}.`);
  return { enabled: now };
}

// ── the forge as a clock (scripts/clock/providers/forge, lot 7, 5f-4) ───────
// A scheduled task is one automation of the project, `cron-<task>.yml` in the harness's folder, that
// calls the site's route with the project's secret. GitLab runs it from a PIPELINE SCHEDULE, an
// object of its API beside the file (faits-5f4.md): publishing the file makes none, removing it
// stops none. armSchedule makes it, in the name of the account the harness acts with, who alone is
// told when a run fails; disarmSchedule removes it. A schedule is found again by the automation it
// starts: its description, which every reader of the project sees, else its input, which GitLab
// shows to its owner and to the Maintainers.
const TASK_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TASK_FILE = /^cron-([a-z0-9]+(?:-[a-z0-9]+)*)\.yml$/;
const ROUTE_ADDRESS = /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/api\/cron\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TIMEZONE = /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/;
const SCHEDULE = /^[0-9*,/-]+(?: [0-9*,/-]+){4}$/;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}$/;
const AUTOMATION_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.ya?ml$/;

export const taskPath = (task) => `${sheet.CI_LAYOUT.workflows}/cron-${task}.yml`;
export const taskOf = (path) => TASK_FILE.exec(String(path ?? "").split("/").pop())?.[1] ?? null;

/** The automation that calls a task's route on its schedule (unmarked: the clock marks it). Every
 *  value is checked before it is written: it lands in a file GitLab runs. */
export function taskText({ task, schedule, timezone = null, url }) {
  const refused = (why) => new ProviderError(EXIT.ERROR, `${why} Nothing was written.`);
  if (!TASK_NAME.test(String(task ?? ""))) throw refused("A scheduled task's name is kebab-case.");
  if (!SCHEDULE.test(String(schedule ?? "").trim())) throw refused("A schedule is five fields of numbers, *, ranges, lists and steps.");
  if (timezone !== null && !TIMEZONE.test(String(timezone))) throw refused("A timezone is an IANA name (Europe/Paris).");
  if (!ROUTE_ADDRESS.test(String(url ?? "")) || !String(url).endsWith(`/api/cron/${task}`)) throw refused(`The address a scheduled task calls is the site's own, https, ending in /api/cron/${task}.`);
  // Its schedule written in two comment lines, for the harness to read again: GitLab keeps the
  // schedule itself apart, and reads none of them.
  const values = {
    TASK: task,
    SCHEDULE: String(schedule).trim(),
    TIMEZONE: timezone ? `#   timezone: "${timezone}"` : "#   (in UTC)",
    URL: url,
    FILE: fileOf(taskPath(task)),
    IMAGE: sheet.IMAGE,
    ERROR: sheet.MARKERS.error,
    AUTOMATION: sheet.RUN.variables.automation,
  };
  return readFileSync(join(HERE, "workflows", "cron.yml"), "utf8")
    .replace(/\r\n/g, "\n")
    .replace(/\{\{([A-Z]+)\}\}/g, (whole, name) => (Object.hasOwn(values, name) ? values[name] : whole));
}

/** What a task's automation says: the schedule the harness made from it, its timezone and the
 *  address it calls; null when the text carries no schedule. What it does not show is null. */
export function readTask(text) {
  const t = String(text ?? "").replace(/\r\n/g, "\n");
  const schedule = /^#\s+schedule:\s*"([^"\n]+)"\s*$/m.exec(t)?.[1]?.trim() ?? null;
  if (!schedule) return null;
  const timezone = /^#\s+timezone:\s*"([A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*)"\s*$/m.exec(t)?.[1] ?? null;
  const url = /(https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/api\/cron\/[a-z0-9]+(?:-[a-z0-9]+)*)/.exec(t)?.[1] ?? null;
  return { schedule, timezone, url, byHand: /\$CI_PIPELINE_SOURCE == "api"/.test(t) };
}

/** The project's pipeline schedules the harness made, by the automation's file each starts: by its
 *  description, else by its input when GitLab shows it (one read each). Every page (rule 4). */
async function schedulesOf(repo) {
  const out = new Map();
  for (const s of await all(`${P(repo)}/pipeline_schedules`)) {
    let file = sheet.scheduleFileOf(s.description);
    if (!file) {
      const one = await api("GET", `${P(repo)}/pipeline_schedules/${seg(s.id)}`, undefined, `reading the schedule ${s.id} of ${repo}`);
      const named = (Array.isArray(one?.inputs) ? one.inputs : []).find((i) => i?.name === sheet.RUN.inputs.automation)?.value;
      file = typeof named === "string" && AUTOMATION_FILE.test(named) ? named : null;
    }
    if (file && !out.has(file)) out.set(file, s);
  }
  return out;
}

/** A schedule's state, in the contract's words: active; asleep when GitLab switched it off by itself
 *  (its owner gone, blocked, or no longer able to run a pipeline in the project: below Developer);
 *  paused when a person did; unarmed when there is none. A member that cannot be read leaves it
 *  "unknown", never guessed. */
async function scheduleState(repo, s) {
  if (!s) return { state: "unarmed" };
  if (s.active) return { state: "active" };
  const owner = s.owner ?? null;
  if (!owner || (owner.state && owner.state !== "active")) return { state: "asleep" };
  try {
    const m = await maybe("GET", `${P(repo)}/members/all/${seg(owner.id)}`, undefined, `reading ${owner.username} among the members of ${repo}`);
    return { state: !m || Number(m.access_level) < 30 ? "asleep" : "paused" };
  } catch (e) {
    return { state: "unknown", detail: e?.message ?? String(e) };
  }
}

/** A task as GitLab carries it: its file on the default branch, and the schedule that runs it. */
async function taskAt(repo, name, path, text, schedules) {
  const s = schedules.get(fileOf(path)) ?? null;
  return { task: name, path, text, ...(await scheduleState(repo, s)), createdAt: s?.created_at ?? null, updatedAt: s?.updated_at ?? null };
}

export async function task(repo, name) {
  const path = taskPath(name);
  const f = await readFile(repo, path);
  return f ? taskAt(repo, name, path, f.content, await schedulesOf(repo)) : null;
}

/** The tasks on the default branch: the files of the harness's folder that carry a schedule, each
 *  with the schedule that runs it; a project without that folder has none. A read that fails throws
 *  (rule 4). */
export async function scheduledTasks(repo) {
  const main = (await repository(repo)).defaultBranch;
  let entries;
  try {
    entries = await all(`${P(repo)}/repository/tree?path=${q(sheet.CI_LAYOUT.workflows)}&ref=${q(main)}`);
  } catch (e) {
    if (e?.code === EXIT.NOT_FOUND) return [];
    throw e;
  }
  const schedules = await schedulesOf(repo);
  const out = [];
  for (const entry of entries) {
    const name = entry?.type === "blob" ? taskOf(entry.name) : null;
    if (!name) continue;
    const path = entry.path ?? taskPath(name);
    const f = await readFile(repo, path, { ref: main });
    if (f && readTask(f.content)) out.push(await taskAt(repo, name, path, f.content, schedules));
  }
  return out;
}

/** A pipeline's end, in the contract's words: ok null while it runs. */
const pipelineOk = (p) => (ended(p?.status) ? p.status === "success" : null);

/** The runs GitLab started by itself on the schedule of an automation, newest first (`anyStart`:
 *  those the harness started too, by the API); at the pipeline's creation, `ok` null while one runs.
 *  A read that fails throws. */
async function scheduleRuns(repo, file, { limit = 10, anyStart = false } = {}) {
  const n = Math.max(1, Math.min(100, Number(limit) || 10));
  const s = (await schedulesOf(repo)).get(file) ?? null;
  const runs = [];
  if (s) for (const p of await api("GET", `${P(repo)}/pipeline_schedules/${seg(s.id)}/pipelines?sort=desc&per_page=${n}`, undefined, `reading the runs of ${file} on ${repo}`)) runs.push(p);
  if (anyStart) for (const p of await api("GET", `${P(repo)}/pipelines?source=api&name=${q(file)}&per_page=${n}`, undefined, `reading the runs of ${file} on ${repo}`)) runs.push(p);
  return runs
    .sort((a, b) => Number(b.id) - Number(a.id))
    .slice(0, n)
    .map((p) => ({ at: p.created_at ?? null, ok: pipelineOk(p) }));
}

/** The runs GitLab started by itself on the task's schedule (scheduleRuns). */
export const taskRuns = (repo, name, options) => scheduleRuns(repo, fileOf(taskPath(name)), options);

/** THIS run of the task, started by hand (rule 6): a pipeline started by the API with the task's
 *  input, as its schedule starts it (a schedule's "play" gives no pipeline back to follow). */
export const runTask = (repo, name) => runAutomation(repo, fileOf(taskPath(name)));

/** A schedule another account owns is taken over first: GitLab lets only its owner change it, and
 *  from then on tells this account of a failed run. */
async function ownSchedule(repo, s, what) {
  const me = (await signedInAccount()).login;
  if (!me) throw new ProviderError(EXIT.NOT_CONFIGURED, `GitLab does not say who is signed in: ${what} was not changed.`, { procedure: `${SETUP}#sign-in` });
  if (s.owner?.username === me) return false;
  await api("POST", `${P(repo)}/pipeline_schedules/${seg(s.id)}/take_ownership`, undefined, `taking over the schedule of ${what} on ${repo}`);
  return true;
}

/** The task put to sleep or woken: the `active` of its schedule, read back, never the request
 *  echoed (a gesture accepted and never applied is seen by the caller). */
export async function setTaskEnabled(repo, name, enabled) {
  const file = fileOf(taskPath(name));
  const s = (await schedulesOf(repo)).get(file) ?? null;
  if (!s) throw new ProviderError(EXIT.NOT_FOUND, `GitLab keeps no schedule for ${name} on ${repo}: registering it again (clock.mjs register) makes it. Nothing was changed.`, { reason: "unarmed" });
  await ownSchedule(repo, s, name);
  await api("PUT", `${P(repo)}/pipeline_schedules/${seg(s.id)}`, { active: Boolean(enabled) }, `${enabled ? "waking" : "pausing"} the schedule of ${name} on ${repo}`);
  const back = await api("GET", `${P(repo)}/pipeline_schedules/${seg(s.id)}`, undefined, `reading the schedule of ${name} on ${repo}`);
  return { enabled: back?.active === true };
}

export const tasksPage = (repo) => `https://gitlab.com/${repo}/-/pipeline_schedules`;

/** GitLab keeps no right to write an automation apart from the right to push to a branch (no scope
 *  of a key holds it): it does not say it here (rule 5: never guessed). */
export async function mayWriteAutomations() {
  return null;
}

/** GitLab's refusals of a schedule, in the harness's words. */
function scheduleRefused(e, repo, what) {
  const said = String(e?.detail ?? e?.message ?? "");
  if (e?.status === 400 && /not authorized to (create|update) the pipeline schedule/i.test(said)) {
    return new ProviderError(EXIT.NOT_CONFIGURED, `GitLab makes a schedule on ${repo}'s default branch only for those who may push or merge into it (a Maintainer, in an organisation's project): ${what} has no schedule at GitLab. ${SETUP}#scheduled-tasks says who makes it.`, { reason: "no-schedule-right", status: 400, procedure: `${SETUP}#scheduled-tasks`, detail: e.detail });
  }
  if (e?.status === 400 && /maximum number of ci pipeline schedules/i.test(said)) {
    return new ProviderError(EXIT.ERROR, `${repo} holds as many schedules as its GitLab plan allows (10 on the Free plan): ${what} has no schedule at GitLab. Remove a task first, or another schedule in GitLab's page.`, { reason: "schedules-full", status: 400, procedure: `${SETUP}#scheduled-tasks`, detail: e.detail });
  }
  return e;
}

/** The schedule of a scheduled automation (a task's, the watch's), made or brought in line on the
 *  default branch, in the name of the account the harness acts with (lot 7, 5f-4), read back: its
 *  state, when GitLab says it runs next, and who it tells of a failure. A schedule someone paused
 *  stays paused. It names the automation it starts by an INPUT, never by a variable of a run. */
export async function armSchedule(repo, file, { schedule, timezone = null, label } = {}) {
  const name = fileOf(file);
  const refused = (why) => new ProviderError(EXIT.ERROR, `${why} Nothing was sent.`);
  if (!AUTOMATION_FILE.test(name)) throw refused(`"${name}" is not the file of an automation.`);
  if (!SCHEDULE.test(String(schedule ?? "").trim())) throw refused("A schedule is five fields of numbers, *, ranges, lists and steps.");
  if (timezone !== null && !TIMEZONE.test(String(timezone))) throw refused("A timezone is an IANA name (Europe/Paris).");
  if (!LABEL.test(String(label ?? ""))) throw refused("What GitLab shows of a schedule is a short label (letters, digits, spaces, . _ -).");
  const main = (await repository(repo)).defaultBranch;
  const wanted = { description: sheet.scheduleDescription(label, name), ref: main, cron: String(schedule).trim(), cron_timezone: timezone ?? "UTC", inputs: [{ name: sheet.RUN.inputs.automation, value: name }] };
  const there = (await schedulesOf(repo)).get(name) ?? null;
  let id;
  try {
    if (there) {
      await ownSchedule(repo, there, label);
      await api("PUT", `${P(repo)}/pipeline_schedules/${seg(there.id)}`, wanted, `bringing the schedule of ${label} in line on ${repo}`);
      id = there.id;
    } else {
      id = (await api("POST", `${P(repo)}/pipeline_schedules`, { ...wanted, active: true }, `making the schedule of ${label} on ${repo}`))?.id;
    }
  } catch (e) {
    throw scheduleRefused(e, repo, label);
  }
  if (id === undefined || id === null) throw new ProviderError(EXIT.ERROR, `GitLab accepted the schedule of ${label} on ${repo}, and did not say which: it is not said made. Look at the project's pipeline schedules.`);
  const back = await maybe("GET", `${P(repo)}/pipeline_schedules/${seg(id)}`, undefined, `reading the schedule of ${label} on ${repo}`);
  const me = (await signedInAccount()).login;
  const sameRef = [main, `refs/heads/${main}`].includes(String(back?.ref ?? ""));
  if (!back || back.cron !== wanted.cron || back.cron_timezone !== wanted.cron_timezone || !sameRef || (me && back.owner?.username !== me)) {
    throw new ProviderError(EXIT.ERROR, `The schedule of ${label} was accepted and is not read back as made on ${repo}: look at the project's pipeline schedules.`);
  }
  return { armed: true, ...(await scheduleState(repo, back)), nextRunAt: back.next_run_at ?? null, owner: back.owner?.username ?? null };
}

/** The schedule of a scheduled automation removed from GitLab, read back gone: the automation stops
 *  at once, whatever its file. One already gone is not an error. `apart`: GitLab keeps a schedule
 *  apart from the file, so the automation no longer runs. */
export async function disarmSchedule(repo, file) {
  const name = fileOf(file);
  const there = (await schedulesOf(repo)).get(name) ?? null;
  if (!there) return { disarmed: false, apart: true };
  await maybe("DELETE", `${P(repo)}/pipeline_schedules/${seg(there.id)}`, undefined, `removing the schedule of ${name} on ${repo}`);
  if (await maybe("GET", `${P(repo)}/pipeline_schedules/${seg(there.id)}`, undefined, `reading the schedule of ${name} on ${repo}`)) {
    throw new ProviderError(EXIT.ERROR, `The schedule of ${name} is still on ${repo}: not said removed.`);
  }
  return { disarmed: true, apart: true };
}

// ── the clock's watch (scripts/clock/watch.mjs, lot 7, 5f-4b) ───────────────
// ONE automation, `clock-watch.yml`, in a private project of its own, that runs the clock module's
// script with a key that can only read, on a pipeline schedule the harness makes beside it
// (armSchedule). GitLab tells of a failed run the schedule's owner: notifyMe takes it over.
const WATCH_PROVIDER = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** An identifier of a clock at its provider: letters, digits and the punctuation of an identifier,
 *  nothing a file GitLab runs could read as anything else. */
const WATCH_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
/** A GitLab account's name: letters, digits, dots, underscores and hyphens. */
const WATCH_LOGIN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;

export const watchPath = () => `${sheet.CI_LAYOUT.workflows}/${sheet.WATCH.file}`;

/** The watch's automation (unmarked: the watch marks it). Every value is checked before it is
 *  written: it lands in a file GitLab runs. */
export function watchText({ schedule = sheet.WATCH.schedule, provider, space, id, everySeconds, notifies }) {
  const refused = (why) => new ProviderError(EXIT.ERROR, `${why} Nothing was written.`);
  if (!SCHEDULE.test(String(schedule ?? "").trim())) throw refused("A watch's schedule is five fields of numbers, *, ranges, lists and steps.");
  if (!WATCH_PROVIDER.test(String(provider ?? ""))) throw refused("The clock a watch watches is named by its module (kebab-case).");
  if (!WATCH_IDENTIFIER.test(String(space ?? "")) || !WATCH_IDENTIFIER.test(String(id ?? ""))) throw refused("What a watch watches is an identifier of the clock at its provider (letters, digits, . _ : / -).");
  if (!(Number.isInteger(everySeconds) && everySeconds >= sheet.SCHEDULER.minIntervalSeconds)) throw refused(`A watch runs every ${sheet.SCHEDULER.minIntervalSeconds / 60} minutes at the shortest.`);
  if (!WATCH_LOGIN.test(String(notifies ?? ""))) throw refused("The account GitLab tells of a failure is one of its own.");
  const values = {
    SCHEDULE: String(schedule).trim(),
    PROVIDER: provider,
    SPACE: space,
    ID: id,
    EVERY: String(everySeconds),
    NOTIFIES: notifies,
    IMAGE: sheet.IMAGE,
    AUTOMATION: sheet.RUN.variables.automation,
    FILE: sheet.WATCH.file,
    SCRIPTS: sheet.CI_LAYOUT.scripts,
  };
  return readFileSync(join(HERE, "workflows", "watch.yml"), "utf8")
    .replace(/\r\n/g, "\n")
    .replace(/\{\{([A-Z]+)\}\}/g, (whole, name) => (Object.hasOwn(values, name) ? values[name] : whole));
}

/** What a watch's automation says: its schedule, the clock it watches, who GitLab tells of a
 *  failure; null when the text is not a watch's. What it does not show is null: nothing guessed. */
export function readWatch(text) {
  const t = String(text ?? "").replace(/\r\n/g, "\n");
  const said = (name) => new RegExp(`^\\s*${name}:\\s*"([^"\\n]*)"\\s*$`, "m").exec(t)?.[1] || null;
  const provider = said("CLOCK_PROVIDER");
  if (!provider) return null;
  const every = Number(said("CLOCK_WATCH_EVERY"));
  return {
    schedule: /^#\s+schedule:\s*"([^"\n]+)"\s*$/m.exec(t)?.[1]?.trim() ?? null,
    provider,
    space: said("CLOCK_SPACE"),
    id: said("CLOCK_ID"),
    everySeconds: Number.isInteger(every) && every > 0 ? every : null,
    notifies: said("CLOCK_WATCH_NOTIFIES"),
  };
}

/** Its automation as GitLab carries it on the default branch, with the schedule that runs it; null
 *  when it is not there. A read that fails throws. */
export async function watchAutomation(repo) {
  const f = await readFile(repo, watchPath());
  if (!f) return null;
  const s = (await schedulesOf(repo)).get(sheet.WATCH.file) ?? null;
  return { path: watchPath(), text: f.content, ...(await scheduleState(repo, s)), createdAt: s?.created_at ?? null, updatedAt: s?.updated_at ?? null };
}

export const watchRuns = (repo, options) => scheduleRuns(repo, sheet.WATCH.file, options);

/** THIS run of the watch, started by hand (rule 6). */
export const runWatch = (repo) => runAutomation(repo, sheet.WATCH.file);

/** GitLab tells of a failed scheduled run the schedule's owner: the watch's schedule taken over by
 *  this identity (a Maintainer's gesture, or its owner's), and woken if it was put to sleep, which
 *  only its owner may do. What GitLab shows once done, read back. A watch with no schedule is
 *  said so, never woken: watch-setup makes it. */
export async function notifyMe(repo) {
  const s = (await schedulesOf(repo)).get(sheet.WATCH.file) ?? null;
  if (!s) return { awake: false, state: "unarmed" };
  await ownSchedule(repo, s, "the clock's watch");
  if (!s.active) await api("PUT", `${P(repo)}/pipeline_schedules/${seg(s.id)}`, { active: true }, `waking the schedule of the clock's watch on ${repo}`);
  const back = await api("GET", `${P(repo)}/pipeline_schedules/${seg(s.id)}`, undefined, `reading the schedule of the clock's watch on ${repo}`);
  const me = (await signedInAccount()).login;
  const { state } = await scheduleState(repo, back);
  return { awake: back?.active === true && Boolean(me) && back.owner?.username === me, state };
}

/** The page where a project's CI/CD variables (its secrets) are set by hand, by a Maintainer. */
export const secretsPage = (repo) => `https://gitlab.com/${repo}/-/settings/ci_cd#js-cicd-variables-settings`;

/** The page where the watch's schedule, and its last run, are read. */
export const watchPage = (repo) => `https://gitlab.com/${repo}/-/pipeline_schedules`;

// ── the weekly export of a database (lot 7, step 6) ────────────────────────
// ONE automation, `db-export.yml`, in the PROJECT's own folder (.gitlab/ci): it runs a script carried
// next to it (CI_LAYOUT.scripts), started by its schedule or by the harness, never by a push. The
// project's CI/CD variables reach every job of a pipeline by themselves: the secrets it reads are
// named in a comment, for the harness to read again. Its schedule is kept apart like a task's
// (armSchedule), from the two lines written in the file.
const EXPORT_SCRIPT = /^[a-z0-9][a-z0-9-]*\.mjs$/;
const SECRET_NAME = /^[A-Z][A-Z0-9_]*$/;

export const exportPath = () => `${sheet.CI_LAYOUT.workflows}/${sheet.EXPORT.file}`;

/** The export's automation (unmarked: the caller marks it). Every value is checked before it is
 *  written: it lands in a file GitLab runs. */
export function exportText({ schedule, timezone = null, script, env } = {}) {
  const refused = (why) => new ProviderError(EXIT.ERROR, `${why} Nothing was written.`);
  if (!SCHEDULE.test(String(schedule ?? "").trim())) throw refused("A schedule is five fields of numbers, *, ranges, lists and steps.");
  if (timezone !== null && !TIMEZONE.test(String(timezone))) throw refused("A timezone is an IANA name (Europe/Paris).");
  if (!EXPORT_SCRIPT.test(String(script ?? ""))) throw refused("What the export runs is a script of the repository's own, by its file name.");
  if (!Array.isArray(env) || env.length === 0 || env.length > 12 || env.some((n) => !SECRET_NAME.test(String(n))) || new Set(env).size !== env.length) {
    throw refused("The export reads named CI/CD variables of the project (capitals, digits, _), each once.");
  }
  const values = {
    SCHEDULE: String(schedule).trim(),
    TIMEZONE: timezone ? `#   timezone: "${timezone}"` : "#   (in UTC)",
    SCRIPTS: sheet.CI_LAYOUT.scripts,
    SCRIPT: script,
    SECRETS: env.map((n) => `#   reads: ${n}`).join("\n"),
    IMAGE: sheet.IMAGE,
    AUTOMATION: sheet.RUN.variables.automation,
    FILE: sheet.EXPORT.file,
  };
  return readFileSync(join(HERE, "workflows", "export.yml"), "utf8")
    .replace(/\r\n/g, "\n")
    .replace(/\{\{([A-Z]+)\}\}/g, (whole, name) => (Object.hasOwn(values, name) ? values[name] : whole));
}

/** What an export's automation says: the schedule the harness made from it, its timezone, the
 *  script it runs and the variables it reads; null when the text is not an export's. What it does
 *  not show is null: nothing guessed. */
export function readExport(text) {
  const t = String(text ?? "").replace(/\r\n/g, "\n");
  if (!/^hv-db-export:\s*$/m.test(t)) return null;
  const run = /^\s*-\s*node\s+(\S+)\s*$/m.exec(t)?.[1] ?? null;
  const script = run ? run.split("/").pop() : null;
  if (!script || !EXPORT_SCRIPT.test(script)) return null;
  return {
    schedule: /^#\s+schedule:\s*"([^"\n]+)"\s*$/m.exec(t)?.[1]?.trim() ?? null,
    timezone: /^#\s+timezone:\s*"([A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*)"\s*$/m.exec(t)?.[1] ?? null,
    script,
    env: [...t.matchAll(/^#\s+reads:\s*([A-Z][A-Z0-9_]*)\s*$/gm)].map((m) => m[1]),
  };
}

export async function exportAutomation(repo) {
  const f = await readFile(repo, exportPath());
  if (!f) return null;
  const s = (await schedulesOf(repo)).get(sheet.EXPORT.file) ?? null;
  return { path: exportPath(), text: f.content, ...(await scheduleState(repo, s)), createdAt: s?.created_at ?? null, updatedAt: s?.updated_at ?? null };
}

export const exportRuns = (repo, options) => scheduleRuns(repo, sheet.EXPORT.file, options);

/** THIS run of the export, started by hand (rule 6). */
export const runExport = (repo) => runAutomation(repo, sheet.EXPORT.file);

/** The page where the export's schedule, and its last run, are read. */
export const exportPage = (repo) => `https://gitlab.com/${repo}/-/pipeline_schedules`;

// ── the side of the continuous integration (lot 7, 5f-3) ─────────────────────
/** What the automations import next to the repository's scripts: the context they speak to
 *  GitLab CI through. */
export const ciFiles = () => [{ path: CI_CONTEXT, content: readFileSync(join(HERE, "ci-context.mjs"), "utf8") }];

/** The ONE file GitLab reads, which includes the harness's automations and passes on what the
 *  harness gives a pipeline (marked); a person's own file that already does both is kept
 *  (`keeps`); one that does not is never replaced without their word, and `procedure` says what
 *  to add to it. */
export const ciRoot = () => ({ path: ROOT, content: markShipped(sheet.rootText()), keeps: (text) => sheet.includesAutomations(text), procedure: `${SETUP}#automations` });

/** The project's recette at every push (lot 7, step 7a): /add-test's automation, a file of the
 *  harness's folder that the root file includes (ciRoot, written with it). */
export function testsAutomation({ workingDir } = {}) {
  return { path: `${sheet.CI_LAYOUT.workflows}/tests.yml`, content: sheet.testsText(workingDirOf(workingDir)) };
}

/** The automations that deploy a person's project through the host's script: GitLab reads the
 *  default branch itself (no branch is written in them), yet they are refused without one read at
 *  the forge, as at any forge (rule 5). `container`: the host builds an image during the run. */
export function deployAutomations({ branch, container = false } = {}) {
  if (!/^[A-Za-z0-9._/-]+$/.test(String(branch ?? ""))) throw new ProviderError(EXIT.ERROR, "The automations publish from the repository's default branch, read at the forge: none was given. Nothing was written.");
  return [
    { path: sheet.WORKFLOWS.production, content: markShipped(sheet.deployText("production", { container })) },
    { path: sheet.WORKFLOWS.preview, content: markShipped(sheet.deployText("preview", { container })) },
  ];
}

/** The four automations of an organisation's project (lot 7, 5f-3b), written by the sheet in
 *  GitLab's words, what the organisation's database module declares put in (no automation names
 *  the database's provider). GitLab reads the default branch itself, yet they are refused without
 *  one read at the forge, as at any forge (rule 5). None was shipped before the mark. */
export function organisationAutomations({ branch, database = null, container = false } = {}) {
  if (!/^[A-Za-z0-9._/-]+$/.test(String(branch ?? ""))) throw new ProviderError(EXIT.ERROR, "The automations publish from the repository's default branch, read at the forge: none was given. Nothing was written.");
  const db = databaseCi(database);
  return ["production", "preview", "write", "read"].map((kind) => ({
    path: sheet.WORKFLOWS[kind],
    content: markShipped(sheet.organisationText(kind, { database: db, words: commandWords, container })),
    before: [],
  }));
}

/** The harness's automations as GitLab carries them: the files of their folder on the default
 *  branch (GitLab keeps no object for them), each paused while its variable says so
 *  (sheet.pausedVariable). A folder that is not there holds none, once the project was read. */
export async function automations(repo) {
  const main = (await repository(repo)).defaultBranch;
  let entries;
  try {
    entries = await all(`${P(repo)}/repository/tree?path=${q(sheet.CI_LAYOUT.workflows)}&ref=${q(main)}`);
  } catch (e) {
    if (e?.code === EXIT.NOT_FOUND) return [];
    throw e;
  }
  const files = entries.filter((x) => x.type === "blob" && /\.ya?ml$/i.test(String(x.name)));
  const paused = new Set((await all(`${P(repo)}/variables`)).filter((v) => v.value === "1").map((v) => v.key));
  return files.map((f) => ({ name: f.name, path: f.path, state: paused.has(sheet.pausedVariable(f.name)) ? "paused" : "active" }));
}

/** What runs by itself on a schedule: the project's pipeline schedules, each read on its own (the
 *  automation it runs is its "hv_automation" input, which GitLab shows to the schedule's owner and
 *  to Maintainers), active or paused. A schedule that names none runs the project's own pipeline:
 *  its root file. Every page (rule 4). */
export async function scheduledAutomations(repo) {
  const out = [];
  for (const s of await all(`${P(repo)}/pipeline_schedules`)) {
    const one = await api("GET", `${P(repo)}/pipeline_schedules/${seg(s.id)}`, undefined, `reading the schedule ${s.id} of ${repo}`);
    const named = (Array.isArray(one?.inputs) ? one.inputs : []).find((i) => i?.name === sheet.RUN.inputs.automation)?.value;
    out.push({ path: named ? `${sheet.CI_LAYOUT.workflows}/${named}` : ROOT, state: one?.active ? "active" : "paused", ...(one?.description ? { description: one.description } : {}) });
  }
  return out;
}

/** The statuses of a pipeline that has not ended, or has not started yet but will by itself. */
const UNDERWAY = Object.freeze(["created", "waiting_for_resource", "preparing", "waiting_for_callback", "pending", "running", "canceling", "scheduled"]);

/** The runs still going or waiting to start, every page of each status (GitLab filters on one
 *  status at a time); the automation by the pipeline's name, which the root file sets. */
export async function runsInProgress(repo) {
  const seen = new Map();
  for (const status of UNDERWAY) {
    for (const p of await all(`${P(repo)}/pipelines?status=${status}`)) seen.set(String(p.id), { id: String(p.id), automation: p.name ? p.name : null });
  }
  return [...seen.values()];
}

/** GitLab's words for a deployment, in the contract's. A skipped one is no deployment. */
const DEPLOYED = Object.freeze({ created: "running", running: "running", blocked: "running", success: "success", failed: "failed", canceled: "canceled" });

/** When the site last changed, and who did it: GitLab's latest deployment to production from the
 *  default branch, newest first (GitLab's own order is the oldest first). To show, never to follow
 *  (rule 6). Not set up: the automation is not on the default branch. */
export async function lastDeployment(repo) {
  const main = (await repository(repo)).defaultBranch;
  const automation = `${sheet.CI_LAYOUT.workflows}/${sheet.WORKFLOWS.production}`;
  if (!(await readFile(repo, automation, { ref: main }))) return { automation: null, last: null };
  for (let page = 1; page <= 10; page += 1) {
    const list = await api("GET", `${P(repo)}/deployments?environment=production&order_by=id&sort=desc&per_page=20&page=${page}`, undefined, `reading the deployments of ${repo}`);
    if (!Array.isArray(list)) throw new ProviderError(EXIT.ERROR, `reading the deployments of ${repo}: a page that is no list.`);
    for (const d of list) {
      if (d.ref !== main || !Object.hasOwn(DEPLOYED, d.status)) continue;
      const run = d.deployable?.pipeline ?? null;
      return { automation, last: { id: String(run?.id ?? d.id), state: DEPLOYED[d.status], date: d.created_at ?? null, actor: d.user?.username ?? null, sha: d.sha ?? null, url: run?.web_url ?? d.deployable?.web_url ?? null } };
    }
    if (list.length < 20) break;
  }
  return { automation, last: null };
}

/** A file a run left behind, as it is (bytes): GitLab keeps no named artifact, so the harness's
 *  automations put each in one folder (sheet.ARTIFACTS) under its name, and this reads it in the
 *  jobs of THAT pipeline, newest first, one file at a time (never the archive). null when none of
 *  its jobs has it. */
export async function artifact(repo, runId, name) {
  if (!/^[A-Za-z0-9._-]+$/.test(String(name))) throw new ProviderError(EXIT.ERROR, `"${name}" is not the name of a file a run leaves behind.`);
  for (const j of await jobsOf(repo, runId)) {
    const r = await glab(["api", `${P(repo)}/jobs/${seg(j.id)}/artifacts/${sheet.ARTIFACTS}/${name}`, "--hostname", HOST]);
    if (r.code === 0) return r.bytes;
    const status = Number(/\(HTTP (\d{3})\)|glab: HTTP (\d{3})/.exec(String(r.stderr ?? ""))?.slice(1).find(Boolean) ?? 0) || (/404/.test(String(r.stderr ?? "")) ? 404 : 0);
    if (status === 404) continue;
    throw refused({ ...r, status, body: r.stdout }, `reading ${name} of the pipeline ${runId} of ${repo}`);
  }
  return null;
}

/** Where a person sees what another service was granted on GitLab, and takes it back: GitLab has no
 *  installation of an application; a host that deploys from it holds the person's own grant, and
 *  needs the Maintainer role on the project. */
export const appInstallationPage = ({ app, installationId } = {}) => (app && installationId == null ? null : sheet.APPLICATIONS_PAGE);

// ── access (rule 9) ──────────────────────────────────────────────────────────
/** GitLab's roles, and their access levels. Owner is not given to a collaborator. */
const LEVELS = Object.freeze({ guest: 10, planner: 15, reporter: 20, developer: 30, maintainer: 40, owner: 50 });
const ROLE_OF = Object.freeze(Object.fromEntries(Object.entries(LEVELS).map(([name, level]) => [level, name])));
const ROLES = Object.freeze(["guest", "planner", "reporter", "developer", "maintainer"]);
/** A Developer pushes to the branches that are not protected: a collaborator's own. */
const PUSHES = LEVELS.developer;

/** The roles a collaborator can be given on a project, in GitLab's words (every project has them,
 *  a person's own as a group's). */
export async function roles() {
  return [...ROLES];
}

/** Everyone who reaches the project: its own members, those of its groups (`inherited`, removed by
 *  the group, never here), and the invitations still waiting (by email), every page (rule 9). A
 *  member GitLab holds back for want of a place is pending: its MEMBERSHIP's state says so
 *  (`membership_state`, "awaiting"), not `state`, which is the account's. */
async function people(repo) {
  const direct = await all(`${P(repo)}/members`);
  const everyone = await all(`${P(repo)}/members/all`);
  const invited = await all(`${P(repo)}/invitations`);
  const own = new Set(direct.map((m) => m.id));
  return [
    ...everyone.map((m) => ({ id: m.id, login: m.username, role: ROLE_OF[m.access_level] ?? String(m.access_level), pending: m.membership_state === "awaiting", push: Number(m.access_level) >= PUSHES, ...(own.has(m.id) ? {} : { inherited: true }) })),
    ...invited.map((i) => ({ id: null, login: null, email: i.invite_email ?? null, role: ROLE_OF[i.access_level] ?? null, pending: true, push: Number(i.access_level) >= PUSHES, invitation: String(i.invite_email ?? "") })),
  ];
}

export async function collaborators(repo) {
  return (await people(repo)).map(({ id, ...rest }) => rest);
}

/** An account of GitLab, by its username: absent (4) after a read that succeeded. */
async function userOf(login) {
  const list = await api("GET", `users?username=${q(login)}`, undefined, `reading the account ${login}`);
  const u = (Array.isArray(list) ? list : []).find((x) => String(x.username).toLowerCase() === String(login).toLowerCase());
  if (!u) throw new ProviderError(EXIT.NOT_FOUND, `GitLab knows no account ${login}. Nothing was changed.`);
  return u;
}

/** A Developer unless a role is named. GitLab adds an account at once; it holds one back
 *  ("awaiting") when the group's paid places are all taken: said invited, waiting. A private group
 *  of the free plan that has its five people refuses a sixth: said, with the way out. */
export async function addCollaborator(repo, login, { role } = {}) {
  if (role && !ROLES.includes(role)) throw new ProviderError(EXIT.ERROR, `"${role}" is no role GitLab gives a collaborator (${ROLES.join(", ")}). Nothing was changed.`);
  const given = role ?? "developer";
  const user = await userOf(login);
  try {
    await api("POST", `${P(repo)}/members`, { user_id: user.id, access_level: LEVELS[given] }, `opening ${repo} to ${login}`);
  } catch (e) {
    if (e?.status === 400 && /member limit/i.test(String(e.detail ?? ""))) {
      throw new ProviderError(EXIT.ERROR, `GitLab refuses ${login} on ${repo}: the group already has the five people its free plan allows. Nothing was changed.`, { status: 400, procedure: `${SETUP}#collaborators` });
    }
    if (e?.status !== 409) throw e;
    await api("PUT", `${P(repo)}/members/${seg(user.id)}`, { access_level: LEVELS[given] }, `setting the role of ${login} on ${repo}`);
  }
  const listed = (await people(repo)).find((c) => !c.inherited && c.login?.toLowerCase() === login.toLowerCase());
  if (!listed) throw new ProviderError(EXIT.ERROR, `${login} is not listed on ${repo} after the gesture: not said added.`);
  if (listed.role !== given) throw new ProviderError(EXIT.ERROR, `${login} is listed on ${repo} as ${listed.role}, not ${given}: the role did not take.`);
  return { state: listed.pending ? "invited" : "added", role: given, ...(listed.pending ? { awaiting: true } : {}) };
}

/** A member of the project, or an invitation of theirs; one who reaches it through a group is the
 *  group's to remove: refused, before anything is removed. */
export async function removeCollaborator(repo, login) {
  const matches = (await people(repo)).filter((x) => x.login?.toLowerCase() === login.toLowerCase() || x.email?.toLowerCase() === login.toLowerCase());
  if (matches.some((m) => m.inherited)) {
    throw new ProviderError(EXIT.ERROR, `${login} reaches ${repo} through its group: removing them is the group's gesture (${SETUP}#people). Nothing was changed.`, { procedure: `${SETUP}#people` });
  }
  for (const c of matches) {
    if (c.invitation) await api("DELETE", `${P(repo)}/invitations/${seg(c.invitation)}`, undefined, `canceling the invitation of ${login} on ${repo}`);
    else await api("DELETE", `${P(repo)}/members/${seg(c.id)}`, undefined, `removing ${login} from ${repo}`);
  }
  if ((await people(repo)).some((x) => x.login?.toLowerCase() === login.toLowerCase() || x.email?.toLowerCase() === login.toLowerCase())) {
    throw new ProviderError(EXIT.ERROR, `${login} is still listed on ${repo}: the removal did not go through.`);
  }
  return { state: "removed" };
}

// ── the organisation's people ────────────────────────────────────────────────
/** What a member of the organisation's group is, in the contract's words: its Owners administer
 *  it; the others are its members, Reporters in the group: they read its projects, and write only
 *  to those opened to them one by one, as a Developer of each (addCollaborator: /share-project, the
 *  step 4.c-bis of /onboard-collab), as an organisation's base permission does at other forges
 *  (décision 8 de la passe, revue finale 5.M1: a Developer of the group pushed a branch to every
 *  project of the organisation, and its pipelines read the project's variables, its secrets). */
const GROUP_LEVEL = Object.freeze({ admin: LEVELS.owner, member: LEVELS.reporter });
const groupRole = (level) => (Number(level) >= LEVELS.owner ? "admin" : "member");
const sameName = (a, b) => String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();

/** The group's own members and the invitations still waiting, every page of each (rule 9). An
 *  invitation is known by its address: GitLab gives it no number. A member GitLab holds back for
 *  want of a place is pending. */
export async function members(owner) {
  const everyone = await all(`groups/${seg(owner)}/members`);
  const invited = await all(`groups/${seg(owner)}/invitations`);
  return [
    ...everyone.map((m) => ({ login: m.username, role: groupRole(m.access_level), pending: m.membership_state === "awaiting", createdAt: m.created_at ?? null })),
    ...invited.map((i) => ({ login: null, email: i.invite_email ?? null, role: groupRole(i.access_level), pending: true, invitation: String(i.invite_email ?? ""), createdAt: i.created_at ?? null })),
  ];
}

/** Someone who has an account joins the group at once ("added"); an address that has none is
 *  invited ("invited", the invitation known by that address). GitLab answers 201 to an invitation
 *  even when it refused it, and names the refusal in its body: read there, then the list is read
 *  again (rule 9). An address that is an account's makes that account join at once, no invitation
 *  left: the members are read again, and the one who appeared is "added"; an address of a member is
 *  "member", nothing sent (revue finale 5.7: both were "not said sent"). A private group of the free
 *  plan that has its five people refuses a sixth. */
export async function inviteMember(owner, { login, email, role = "member" }) {
  const level = GROUP_LEVEL[role === "admin" ? "admin" : "member"];
  if (login) {
    const user = await userOf(login);
    try {
      await api("POST", `groups/${seg(owner)}/members`, { user_id: user.id, access_level: level }, `adding ${login} to ${owner}`);
    } catch (e) {
      if (e?.status === 400 && /member limit/i.test(String(e.detail ?? ""))) {
        throw new ProviderError(EXIT.ERROR, `GitLab refuses ${login} in ${owner}: the group already has the five people its free plan allows. Nothing was changed.`, { status: 400, procedure: `${SETUP}#collaborators` });
      }
      throw e;
    }
    const listed = (await members(owner)).find((m) => !m.email && sameName(m.login, login));
    if (!listed) throw new ProviderError(EXIT.ERROR, `${login} is not listed in ${owner} after the gesture: not said added.`);
    return { id: String(user.id), state: listed.pending ? "invited" : "added" };
  }
  const before = new Set((await all(`groups/${seg(owner)}/members`)).map((m) => String(m.username).toLowerCase()));
  const r = await api("POST", `groups/${seg(owner)}/invitations`, { email, access_level: level }, `inviting ${email} to ${owner}`);
  if (r?.status !== "success") {
    const why = r?.message && typeof r.message === "object" ? Object.values(r.message).join("; ") : String(r?.message ?? "no reason given");
    if (/already (?:a )?member|member already exists|already exists in (?:the )?source/i.test(why)) return { id: null, state: "member" };
    throw new ProviderError(EXIT.ERROR, `GitLab did not invite ${email} to ${owner} (${why}). Nothing was sent.`);
  }
  if ((await all(`groups/${seg(owner)}/invitations`)).some((i) => sameName(i.invite_email, email))) return { id: email, state: "invited" };
  const joined = (await all(`groups/${seg(owner)}/members`)).filter((m) => !before.has(String(m.username).toLowerCase()));
  if (joined.length !== 1) {
    throw new ProviderError(EXIT.ERROR, `The invitation of ${email} is not listed on ${owner}, and no account joined it: not said sent.`);
  }
  return { id: joined[0].id === undefined || joined[0].id === null ? null : String(joined[0].id), login: joined[0].username, state: joined[0].membership_state === "awaiting" ? "invited" : "added" };
}

/** An invitation still waiting, known by its address, withdrawn and read back gone. */
export async function cancelInvitation(owner, id) {
  await api("DELETE", `groups/${seg(owner)}/invitations/${seg(id)}`, undefined, `canceling the invitation of ${id} to ${owner}`);
  if ((await all(`groups/${seg(owner)}/invitations`)).some((i) => sameName(i.invite_email, id))) throw new ProviderError(EXIT.ERROR, `The invitation of ${id} is still pending on ${owner}.`);
  return { canceled: true };
}

/** GitLab never removes nor demotes a group's last Owner, and says so only by a refusal (403):
 *  said in words. */
const lastOwner = (e, what) => (e?.status === 403 ? new ProviderError(EXIT.ERROR, `GitLab refused ${what}: it never removes nor demotes a group's last Owner, and asks an Owner's rights for it. Nothing was changed.`, { status: 403 }) : e);

/** A member of the group removed, read back gone. */
export async function removeMember(owner, login) {
  const user = await userOf(login);
  try {
    await api("DELETE", `groups/${seg(owner)}/members/${seg(user.id)}`, undefined, `removing ${login} from ${owner}`);
  } catch (e) {
    throw lastOwner(e, `to remove ${login} from ${owner}`);
  }
  if ((await members(owner)).some((m) => !m.email && sameName(m.login, login))) throw new ProviderError(EXIT.ERROR, `${login} is still a member of ${owner}: not said removed.`);
  return { removed: true };
}

/** A member's role in the organisation (admin: an Owner of its group), read back. */
export async function setMemberRole(owner, login, role) {
  if (!Object.hasOwn(GROUP_LEVEL, role)) throw new ProviderError(EXIT.ERROR, `"${role}": a member of the organisation is admin or member. Nothing was changed.`);
  const user = await userOf(login);
  try {
    await api("PUT", `groups/${seg(owner)}/members/${seg(user.id)}`, { access_level: GROUP_LEVEL[role] }, `setting the role of ${login} on ${owner}`);
  } catch (e) {
    throw lastOwner(e, `to change the role of ${login} on ${owner}`);
  }
  const back = (await members(owner)).find((m) => !m.email && sameName(m.login, login));
  if (back?.role !== role) throw new ProviderError(EXIT.ERROR, `The role of ${login} was not read back ${role} on ${owner}.`);
  return { role };
}

// ── the real barrier, on every plan (rule 8) ─────────────────────────────────
/** The levels of a rule that let in more than the Maintainers: Developers (30), and the people or
 *  groups named one by one (a paid plan's), which the barrier does not count on. */
const wider = (levels, allowed) => (Array.isArray(levels) ? levels : []).filter((l) => !allowed.includes(Number(l.access_level)) || l.user_id || l.group_id);
const keepsOnly = (levels, allowed) => Array.isArray(levels) && levels.length > 0 && wider(levels, allowed).length === 0;

/** The default branch reserved to the Maintainers: pushed to by them or nobody, merged into by
 *  them, never forced. GitLab protects a new project's default branch so; the rule is read first,
 *  made when missing, tightened when it lets more in (its levels changed in place, never the
 *  branch left bare between a removal and a new rule), and read back. No gesture of the harness
 *  calls it yet (revue finale 5.4): the person reserves the branch by hand (the sheet's #barrier),
 *  and a gesture that would call it takes the person's word first (rule 8). */
export async function protectBranch(repo, branchName, { mergeBy = "maintainers" } = {}) {
  if (mergeBy !== "maintainers") throw new ProviderError(EXIT.ERROR, `"${mergeBy}": the default branch is reserved to its Maintainers or not at all. Nothing was changed.`);
  const path = `${P(repo)}/protected_branches/${seg(branchName)}`;
  const rule = await maybe("GET", path, undefined, `reading the protection of ${branchName} on ${repo}`);
  const PUSH = [LEVELS.maintainer, 0];
  const MERGE = [LEVELS.maintainer];
  if (!rule) {
    await api("POST", `${P(repo)}/protected_branches`, { name: branchName, push_access_level: LEVELS.maintainer, merge_access_level: LEVELS.maintainer, allow_force_push: false }, `protecting ${branchName} of ${repo}`);
  } else {
    const change = (levels, allowed) => [
      ...wider(levels, allowed).map((l) => ({ id: l.id, _destroy: true })),
      ...((Array.isArray(levels) ? levels : []).some((l) => Number(l.access_level) === LEVELS.maintainer && !l.user_id && !l.group_id) ? [] : [{ access_level: LEVELS.maintainer }]),
    ];
    const body = {};
    const push = keepsOnly(rule.push_access_levels, PUSH) ? [] : change(rule.push_access_levels, PUSH);
    const merge = keepsOnly(rule.merge_access_levels, MERGE) ? [] : change(rule.merge_access_levels, MERGE);
    if (push.length) body.allowed_to_push = push;
    if (merge.length) body.allowed_to_merge = merge;
    if (rule.allow_force_push) body.allow_force_push = false;
    if (Object.keys(body).length) await api("PATCH", path, body, `reserving ${branchName} of ${repo} to its Maintainers`);
  }
  const back = await maybe("GET", path, undefined, `reading the protection of ${branchName} on ${repo}`);
  if (!back || !keepsOnly(back.push_access_levels, PUSH) || !keepsOnly(back.merge_access_levels, MERGE) || back.allow_force_push) {
    throw new ProviderError(EXIT.ERROR, `${branchName} of ${repo} was not read back reserved to its Maintainers.`);
  }
  return { protected: true };
}

/** What git needs to reach GitLab as the organisation: its key as a basic authorisation (GitLab
 *  reads the key and takes any name with it; "oauth2" is the one its documentation shows), bound
 *  to GitLab's address so that no other host ever receives it, carried by git's environment
 *  (GIT_CONFIG_*), never an argument; prompts off, so that a refused key fails instead of opening
 *  a window. Nothing for the session: git uses the person's own sign-in. */
export async function gitAccess() {
  const k = key();
  if (!k) return { env: {} };
  const basic = Buffer.from(`oauth2:${k}`, "utf8").toString("base64");
  return {
    env: {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `http.https://${HOST}/.extraheader`,
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
      GIT_TERMINAL_PROMPT: "0",
      GCM_INTERACTIVE: "never",
    },
  };
}

// ── what the plan allows (rule 11) ───────────────────────────────────────────
/** The namespace the projects live in and its plan, read at GitLab (rule 5): a group's plan shows
 *  to its owners, a person's own to that person. `plan` null when it does not show: never taken
 *  for the free one. */
async function planOf() {
  let account = null;
  let kind = null;
  let plan = null;
  let usage = null;
  try {
    account = (await homeAccount()) ?? (await signedInAccount()).login;
    if (!account) return { account: null, kind: null, plan: null, usage: null };
    const ns = await namespaceOf(String(account).split("/")[0]);
    kind = ns?.kind ?? null;
    plan = typeof ns?.plan === "string" && ns.plan ? ns.plan.toLowerCase() : null;
    usage = ns?.ci_minutes_usage && typeof ns.ci_minutes_usage === "object" ? ns.ci_minutes_usage : null;
  } catch (e) {
    // A closed vault, or a key set up nowhere, is an answer of its own (rule 4); a read that
    // failed leaves the plan unknown, never taken for the free one.
    if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED || e?.code === EXIT.NOT_CONFIGURED) throw e;
  }
  return { account, kind, plan, usage };
}

/** What the namespace's plan includes, read and dated (rule 11). A plan that does not show is
 *  "unknown", with what every plan includes at least (the free plan's figures). The real barrier
 *  comes with every plan (meta.barrier). People: the limit of a PRIVATE top-level group on the
 *  free plan; a person's own namespace has none. */
export async function limits() {
  const { account, kind, plan } = await planOf();
  const figures = plan ? sheet.PLANS[plan] ?? null : null;
  return {
    plan: plan ?? "unknown",
    account,
    accountType: kind,
    checked: meta.costs.checked,
    minutes: { included: figures?.minutes ?? null, atLeast: sheet.PLANS.free.minutes, per: "month, shared by the namespace's projects" },
    storageGb: figures?.storageGb ?? null,
    people: kind === "group" ? figures?.people ?? null : null,
    barrier: meta.barrier.free,
    sources: [sheet.PRICING, sheet.COMPUTE, sheet.FREE_LIMIT],
  };
}
