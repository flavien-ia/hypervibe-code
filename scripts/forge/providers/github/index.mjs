// index.mjs - The GitHub module of the forge capability (scripts/forge/contract.mjs), through GitHub's
// command line (gh): its REST API (`gh api`), and the commands that do what the API alone does not
// (a secret sealed on this side, a run's failed log, an artifact).
//
// Who acts (rule 3) is decided by the harness (scripts/forge/credentials.mjs): the session of this
// machine (no key: gh's own sign-in), or the organisation's key, handed to gh in GH_TOKEN, never on
// a command line. Every list is read page after page and a failed page throws (rule 4); every change
// of an access, a list or a file is read back before it is said done (rule 9).
//
// Recettes: HYPERVIBE_GH_BIN (a stand-in for gh, tests/fixtures/fake-github.mjs),
// HYPERVIBE_FORGE_POLL_MS (how often a run is read), HYPERVIBE_FORGE_APPEAR_MS (how long a new
// repository is given to show).

import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, ProviderError, unsupported } from "../../../stack/contract.mjs";
import { CI_CONTEXT, PUBLISH_LIST, commandWords, databaseCi, markShipped, shippedDigest, untouchedShipped, workingDirOf } from "../../contract.mjs";
import { gh as ghCommand } from "./gh.mjs";
import * as sheet from "./sheet.mjs";

const SETUP = "scripts/forge/providers/github/SETUP.md";
const HERE = dirname(fileURLToPath(import.meta.url));
const BILLING = "https://docs.github.com/en/billing/concepts/product-billing/github-actions";

export const meta = Object.freeze({
  capability: "forge",
  provider: "github",
  displayName: "GitHub",
  hosts: Object.freeze(["github.com"]),
  // The organisation's key, where the administrator's harness keeps it (its start skill writes it).
  // `shapes`: what GitHub's keys look like (regular expressions, as text), for a last-resort scan
  // that must never let one through (the administrator's dashboard): composed by the facade
  // (tokenShapes), never written beside it.
  // `keysPage`: where a person sees and revokes their own keys (/delete-project points to it).
  // `accountHelp`: what the organisation's account is, said to the administrator before they file it.
  secret: Object.freeze({ item: "GITHUB", field: "org_pat", accountField: "org_name", accountHelp: "the organisation's name on GitHub: what follows github.com/ in its address (https://github.com/acme gives acme), never its display name", env: ["GH_TOKEN", "GITHUB_TOKEN"], label: "the GitHub key", shapes: Object.freeze(["(?:ghp_|github_pat_|gho_|ghu_|ghs_|ghr_)[A-Za-z0-9_]{10,}"]), keysPage: "https://github.com/settings/tokens" }),
  identities: Object.freeze(["session", "organisation"]),
  // A classic key opens every repository of its holder: the narrowest the harness holds today
  // (decision of 06/10/2026: the organisation keeps its classic key).
  narrowestAccess: "account",
  barrier: Object.freeze({
    free: "lock",
    paid: "protected-branch",
    procedure:
      "GitHub reserves the default branch of a private repository to some people only for an organisation's repository on its Team plan (4 USD per person and per month, pricing page read on 2026-10-06): the repository's Settings, Branches, a rule on the default branch that requires a pull request and restricts who can push to it. A person's own account (Pro plan) can require a pull request, not restrict who merges it. On the Free plan the deployment's lock stands in: it stops a mistake, not someone who can rewrite the automation.",
  }),
  // Where its automations live, and the file of each one the harness writes (lot 7, 5a).
  ciLayout: Object.freeze({ ...sheet.CI_LAYOUT, files: sheet.WORKFLOWS }),
  manifest: Object.freeze({ kinds: ["github-repo"] }),
  // What its scheduler is and does, for the clock that goes through it (lot 7, 5c).
  scheduler: sheet.SCHEDULER,
  // What the clock's watch is here (lot 7, 5d).
  watch: sheet.WATCH,
  costs: Object.freeze({
    checked: "2026-10-06",
    source: BILLING,
    free: "The Free plan: unlimited public and private repositories; for private repositories, 2,000 automation minutes and 500 MB of artifact storage a month, shared by the account's private repositories (standard runners are free on public repositories).",
    billedWhen: [
      "automation minutes beyond the monthly allowance on private repositories, once a payment method is set (without one, the automations stop until the next month)",
      "a paid plan, for the protected branches of private repositories (Team)",
    ],
    prices: [
      { item: "Linux 2-core runner, beyond the allowance", amount: 0.006, currency: "USD", per: "minute", source: BILLING },
      { item: "Team plan", amount: 4, currency: "USD", per: "person and month", source: "https://github.com/pricing" },
    ],
    options: [{ name: "a protected default branch (Team plan)", amount: 4, currency: "USD", per: "person and month", verb: "protectBranch", source: "https://github.com/pricing" }],
  }),
  implicit: Object.freeze({ privateByDefault: "project", secretsMasked: "provider" }),
  unsupported: Object.freeze({
    // git's own sign-in: GitHub's command line gives it when it signs in (gh auth login, which /start-hypervibe-code runs),
    // so the harness sets nothing for git here (07/11/2026).
    gitSignIn: "GitHub's command line signs git in when it signs in (gh auth login): nothing to set.",
    setGitSignIn: "GitHub's command line signs git in when it signs in (gh auth login): nothing to set.",
    gitCredential: "GitHub's command line hands git its access (gh auth login).",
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
const statusOf = (r) => Number(/\(HTTP (\d{3})\)/.exec(`${r.stderr}${r.stdout}`)?.[1] ?? 0);
const said = (r) => String(r.stderr || r.stdout || "").trim().split("\n")[0].slice(0, 200);

/** The forge's command line, as the identity this harness chose (rule 3). */
const gh = (args, input = null) => ghCommand(args, { input, token: key() });

/** One call of the API: the body on the standard input, never an argument (rule 2).
 *  @returns {Promise<any>} the answer's JSON (null when the forge answers with no body)
 *  @throws ProviderError 4 on the forge's "absent", 1 on anything else (rule 4) */
async function api(method, path, body = undefined, what = `${method} ${path}`) {
  const args = ["api", "-X", method, path];
  if (body !== undefined) args.push("--input", "-");
  const r = await gh(args, body !== undefined ? JSON.stringify(body) : null);
  if (r.code !== 0) {
    const status = statusOf(r);
    // `detail`: everything the command line said (a missing right is named on its second line).
    const detail = String(`${r.stderr ?? ""}\n${r.stdout ?? ""}`).trim().slice(0, 1000);
    throw new ProviderError(status === 404 ? EXIT.NOT_FOUND : EXIT.ERROR, `${what}: the forge answered ${status || "with no status"} (${said(r)}).`, { status, detail });
  }
  const text = String(r.stdout ?? "").trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new ProviderError(EXIT.ERROR, `${what}: the forge's answer could not be read.`);
  }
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
 *  never a shorter list. `pick` takes the items out of a page that wraps them. */
async function all(path, { max = 50, pick = (page) => page } = {}) {
  const sep = path.includes("?") ? "&" : "?";
  const items = [];
  for (let n = 1; n <= max; n += 1) {
    const page = pick(await api("GET", `${path}${sep}per_page=100&page=${n}`, undefined, `reading ${path}`));
    if (!Array.isArray(page)) throw new ProviderError(EXIT.ERROR, `reading ${path}: a page that is no list.`);
    items.push(...page);
    if (page.length < 100) return items;
  }
  throw new ProviderError(EXIT.ERROR, `reading ${path}: longer than ${max * 100} items, not read whole, nothing was done.`);
}

/** A repository's visibility as GitHub says it, or null when it does not: never guessed (C19, rule
 *  5). An "internal" repository is not public. */
const privacyOf = (r) => (typeof r.private === "boolean" ? r.private : typeof r.visibility === "string" ? r.visibility !== "public" : null);
/** `description`: its own, null when GitHub gives none (what the harness goes by to tell a
 *  repository it created, the clock's watch's). */
const view = (r, protocol = "https") => ({ repo: r.full_name, defaultBranch: r.default_branch, private: privacyOf(r), url: r.html_url, remote: (protocol === "ssh" ? r.ssh_url : r.clone_url) ?? r.clone_url ?? null, archived: Boolean(r.archived), description: typeof r.description === "string" ? r.description : null });

/** How git reaches the forge from here: the protocol the person chose for the forge's command line
 *  (ssh or https), as its own repository creation would have set the remote; https for the
 *  organisation's key, which no ssh key goes with. Read once per configuration. */
let protocolRead = null;
function gitProtocol() {
  if (identity === "organisation") return Promise.resolve("https");
  protocolRead ??= gh(["config", "get", "git_protocol", "-h", "github.com"]).then((r) => (r.code === 0 && String(r.stdout).trim() === "ssh" ? "ssh" : "https"), () => "https");
  return protocolRead;
}
const enc = (s) => String(s).split("/").map(encodeURIComponent).join("/");

// ── common verbs ─────────────────────────────────────────────────────────────
/** Its command line, and its setup sheet (the procedures a skill hands the person). */
export const requirements = () => ({ ...sheet.requirements(), setup: SETUP });

export async function status() {
  let me = null;
  try {
    me = (await api("GET", "user", undefined, "who is signed in"))?.login ?? null;
  } catch (e) {
    if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED) return { signedIn: false, reason: "vault-closed", detail: e.message };
    if (e?.code === EXIT.NOT_CONFIGURED) return { signedIn: false, reason: "not-configured", detail: e.message, procedure: `${SETUP}#organisation-key` };
    // The organisation's key always reaches GitHub (it goes in the environment of every call): only
    // GitHub's own refusal says the key is bad. No answer, a server error or a limit says nothing of
    // it, and is never "renew the key" (rule 4).
    if (identity === "organisation" && e?.status !== 401 && e?.status !== 403) return { signedIn: false, reason: "unreachable", detail: e?.message ?? String(e) };
    if (identity === "organisation") return { signedIn: false, reason: "key-refused", detail: e?.message ?? String(e), procedure: `${SETUP}#organisation-key` };
    // The session: a forge that answered in error (a server error, a limit) says nothing of the
    // sign-in (rule 4); a refusal, or a command line with no answer to give, is "not signed in".
    if (e?.status && e.status !== 401 && e.status !== 403) return { signedIn: false, reason: "unreachable", detail: e?.message ?? String(e) };
    return { signedIn: false, reason: "not-signed-in", detail: e?.message ?? String(e), procedure: `${SETUP}#sign-in` };
  }
  return { signedIn: Boolean(me), account: me, identity: identity === "organisation" ? "organisation" : "session" };
}

/** The month's automation minutes, from GitHub's usage report (its billing API), where the key
 *  may read it: the organisation's key, held by an owner, or a session granted the account's
 *  "user" right (which the harness never asks for). Otherwise said unknown, with where the person
 *  reads it: never a guess (rule 11). The report counts every repository; what the allowance
 *  covered and what was billed are said apart, as the report says them. */
export async function quotas() {
  const checked = meta.costs.checked;
  const lim = await limits();
  if (!lim.account) return { available: false, metrics: [], note: "No account is signed in to GitHub on this machine: nothing to read.", checked };
  const now = new Date();
  const kind = lim.accountType === "Organization" ? "organizations" : "users";
  try {
    const report = await api("GET", `${kind}/${enc(lim.account)}/settings/billing/usage/summary?year=${now.getUTCFullYear()}&month=${now.getUTCMonth() + 1}`, undefined, "reading the month's usage");
    if (!Array.isArray(report?.usageItems)) throw new ProviderError(EXIT.ERROR, "reading the month's usage: an answer without its lines.");
    const items = report.usageItems.filter((u) => /actions/i.test(String(u?.product ?? "")) && /minute/i.test(String(u?.unitType ?? "")));
    const sum = (field) => items.reduce((n, u) => n + (Number.isFinite(Number(u[field])) ? Number(u[field]) : 0), 0);
    return {
      available: true,
      metrics: [{ name: "automation minutes", used: sum("grossQuantity"), covered: sum("discountQuantity"), billed: sum("netQuantity"), included: lim.minutes.included, per: "month" }],
      checked,
    };
  } catch (e) {
    const right = /needs the "([^"]+)" scope/.exec(String(e?.detail ?? ""))?.[1];
    const why = right ? `the key may not read it: GitHub asks for its "${right}" right, which the harness does not request` : e.message;
    return { available: false, metrics: [], note: `GitHub's usage report could not be read (${why}). It is on GitHub: the account's Settings, Billing and licensing, Usage.`, checked };
  }
}

export function rules() {
  return [
    "- The project's code lives on GitHub. Whatever reaches its default branch is published to production by the deployment's automation: never push there an unfinished change.",
    "- A repository's secrets, variables, collaborators and automations change through the harness (scripts/forge/forge.mjs), never by hand: every change is read back, and an automation someone edited by hand is kept as it is.",
  ];
}

export async function subprocessor() {
  // "github", not the clock's "github-actions" (its scheduled tasks alone): the two entries
  // describe different processing, and one never replaces the other in the registry.
  return {
    key: "github",
    entry: {
      key: "github",
      name: "GitHub, Inc.",
      address: "88 Colin P. Kelly Jr. Street, San Francisco, CA 94107, USA",
      country: "US",
      purpose: "Hébergement du code du projet et exécution de ses automatismes (déploiement, prévisualisation, tâches planifiées)",
      dataTypes: ["Code source du projet", "Secrets des automatismes, chiffrés", "Journaux d'exécution des automatismes"],
      retention: "Durée de vie du dépôt ; journaux d'exécution conservés 90 jours par défaut (réglable dans les paramètres du dépôt)",
      legalBasis: "Exécution du contrat (art. 6.1.b RGPD)",
      isEUResident: false,
      transferMechanism: "Clauses contractuelles types (CCT)",
      privacyUrl: "https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement",
      i18n: {
        en: {
          purpose: "Hosting the project's code and running its automations (deployment, preview, scheduled tasks)",
          dataTypes: ["The project's source code", "The automations' secrets, encrypted", "Execution logs of the automations"],
          retention: "Lifetime of the repository; execution logs kept 90 days by default (set in the repository's settings)",
          legalBasis: "Contract performance (Art. 6.1.b GDPR)",
          transferMechanism: "Standard Contractual Clauses (SCC)",
        },
      },
    },
  };
}

// ── session ──────────────────────────────────────────────────────────────────
export async function signedInAccount() {
  const me = await maybe("GET", "user", undefined, "who is signed in");
  return { login: me?.login ?? null, identity: identity === "organisation" ? "organisation" : "session" };
}

/** The organisation's account (the administrator's harness says it, rule 5); null for a person
 *  or a collaborator, whose own account is the one. */
export async function homeAccount() {
  return typeof options.account === "function" ? options.account() : options.account ?? null;
}

/** The organisations whose owner the acting identity is (their logins), read at GitHub: what the
 *  administrator files as the organisation's name is checked against them (forge.mjs home). */
export async function ownedAccounts() {
  const memberships = await all("user/memberships/orgs?state=active");
  return memberships.filter((m) => m?.role === "admin" && m?.organization?.login).map((m) => String(m.organization.login)).sort();
}

async function accountType(login) {
  const a = await api("GET", `users/${enc(login)}`, undefined, `reading the account ${login}`);
  return a?.type ?? "User";
}

// ── repositories ─────────────────────────────────────────────────────────────
export async function repository(repo) {
  return view(await api("GET", `repos/${enc(repo)}`, undefined, `reading ${repo}`), await gitProtocol());
}

export async function listRepositories(owner) {
  const me = (await signedInAccount()).login;
  const protocol = await gitProtocol();
  if (me && me.toLowerCase() === String(owner).toLowerCase()) return (await all("user/repos?affiliation=owner")).map((r) => view(r, protocol));
  const kind = (await accountType(owner)) === "Organization" ? "orgs" : "users";
  return (await all(`${kind}/${enc(owner)}/repos`)).map((r) => view(r, protocol));
}

export async function createRepository({ owner, name, private: priv = true, description = "", empty = false }) {
  // A name that is not a repository's is refused before anything is asked of GitHub.
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(String(owner ?? "")) || !/^[A-Za-z0-9._-]{1,100}$/.test(String(name ?? "")) || /^\.+$/.test(String(name))) {
    throw new ProviderError(EXIT.ERROR, `"${owner}/${name}" is not a repository's name (owner/name). Nothing was created.`);
  }
  const home = await homeAccount();
  // Rule 12: with the organisation's key, its repositories are created in its own space.
  if (identity === "organisation" && home && home.toLowerCase() !== String(owner).toLowerCase()) {
    throw new ProviderError(EXIT.ERROR, `The organisation's repositories are created in its own space (${home}), not in ${owner}: nothing was created.`);
  }
  const full = `${owner}/${name}`;
  const there = await maybe("GET", `repos/${enc(full)}`, undefined, `reading ${full}`);
  const protocol = await gitProtocol();
  if (there) return { repo: view(there, protocol), created: false };
  const me = (await signedInAccount()).login;
  const path = me && me.toLowerCase() === String(owner).toLowerCase() ? "user/repos" : `orgs/${enc(owner)}/repos`;
  await api("POST", path, { name, private: priv, description, auto_init: !empty }, `creating ${full}`);
  const deadline = Date.now() + APPEAR_MS();
  for (;;) {
    const shown = await maybe("GET", `repos/${enc(full)}`, undefined, `reading ${full}`);
    if (shown) return { repo: view(shown, protocol), created: true };
    if (Date.now() >= deadline) throw new ProviderError(EXIT.ERROR, `${full} was accepted and never shown: it is not said created. Look at the account's repositories.`);
    await sleep(Math.min(2000, APPEAR_MS()));
  }
}

export async function archiveRepository(repo) {
  await api("PATCH", `repos/${enc(repo)}`, { archived: true }, `archiving ${repo}`);
  if (!(await repository(repo)).archived) throw new ProviderError(EXIT.ERROR, `${repo} was not read back archived.`);
  return { archived: true };
}

/** Rule 12: a project that enters or leaves the organisation. "transferred" once the forge shows
 *  the repository under its new owner; "requested" when a person's account must accept it first
 *  (GitHub mails them). Toward an organisation, a transfer that never shows is an error. */
export async function transferRepository(repo, { to }) {
  const next = `${to}/${repo.split("/").pop()}`;
  const toOrganisation = (await accountType(to)) === "Organization";
  await api("POST", `repos/${enc(repo)}/transfer`, { new_owner: to }, `transferring ${repo} to ${to}`);
  const deadline = Date.now() + APPEAR_MS();
  for (;;) {
    const shown = await maybe("GET", `repos/${enc(next)}`, undefined, `reading ${next}`);
    if (shown && String(shown.full_name).toLowerCase() === next.toLowerCase()) return { repo: shown.full_name, state: "transferred" };
    if (Date.now() >= deadline) break;
    await sleep(Math.min(2000, APPEAR_MS()));
  }
  if (!toOrganisation) return { repo: next, state: "requested" };
  throw new ProviderError(EXIT.ERROR, `The transfer of ${repo} to ${to} was accepted and the forge does not show it there: whether it moved is not known. Look at the repository's page before trying again.`);
}

/** The keys gh may act with that an environment variable gives (github.com), before its own sign-in. */
const ENVIRONMENT_KEYS = ["GH_TOKEN", "GITHUB_TOKEN"];

/** Rule 13: whether this identity may delete a repository. GitHub deletes one for an administrator
 *  of it (its owner, or an owner of its organisation), with a key that holds the `delete_repo`
 *  right, which gh's own sign-in does not ask for by default: both are read, nothing is changed.
 *  A key that does not say its rights (a fine-grained one, an application's) gives null. gh keeps
 *  a right it was given until it is taken back (its own help says so): with the command that asks
 *  for it comes the one that gives it back (giveBack; 10/10/2026). */
export async function deletionRight(repo) {
  const k = await keyScopes();
  if (!k.read) return { ok: null, account: null, reason: "gh could not say who is signed in to GitHub" };
  const account = k.login;
  let shown;
  try {
    shown = await maybe("GET", `repos/${enc(repo)}`, undefined, `reading ${repo}`);
  } catch (e) {
    return { ok: null, account, reason: String(e?.message ?? e).slice(0, 300) };
  }
  if (!shown) return { ok: null, account, reason: `GitHub does not show ${repo} to ${account ?? "this account"}` };
  if (shown.permissions?.admin === false) {
    return { ok: false, account, reason: `${account ?? "This account"} does not administer ${shown.full_name}: GitHub lets only its administrators delete it` };
  }
  const fromEnvironment = Boolean(key()) || ENVIRONMENT_KEYS.some((name) => Boolean(process.env[name]));
  if (!k.scopes) return { ok: null, account, reason: "GitHub does not say which rights this key holds (a fine-grained key, or an application's): its right to delete is not guessed" };
  if (!k.scopes.includes("delete_repo")) {
    return {
      ok: false,
      account,
      reason: `gh is signed in${account ? ` as ${account}` : ""} without the right to delete a repository (delete_repo)`,
      ...(fromEnvironment
        ? { fromEnvironment: true, remedy: "the key that GH_TOKEN or GITHUB_TOKEN gives is replaced by one that holds the delete_repo right, or the repository is deleted by hand" }
        : { remedy: "GitHub gives the right to delete repositories on its own page, with a one-time code", command: "gh auth refresh -h github.com -s delete_repo", giveBack: "gh auth refresh -h github.com --remove-scopes delete_repo" }),
    };
  }
  if (shown.permissions?.admin !== true) return { ok: null, account, reason: `GitHub does not say whether ${account ?? "this account"} administers ${shown.full_name}` };
  return { ok: true, account };
}

/** Rule 13: deletes the repository it names, and reads it back gone. GitHub deletes at once: a
 *  repository it still shows once the gesture was accepted is not said deleted. */
export async function deleteRepository(repo) {
  const before = await api("GET", `repos/${enc(repo)}`, undefined, `reading ${repo}`);
  const name = before.full_name;
  await api("DELETE", `repos/${enc(name)}`, undefined, `deleting ${name}`);
  const deadline = Date.now() + APPEAR_MS();
  let unread = null;
  for (;;) {
    let shown;
    try {
      shown = await maybe("GET", `repos/${enc(name)}`, undefined, `reading ${name}`);
      unread = null;
    } catch (e) {
      shown = undefined;
      unread = e;
    }
    // Gone, or another repository under that name since: this one is no longer there.
    if (shown === null || (shown && before.id !== undefined && shown.id !== before.id)) return { deleted: true, repo: name, state: "deleted" };
    if (Date.now() >= deadline) {
      throw new ProviderError(EXIT.ERROR, unread
        ? `GitHub accepted the deletion of ${name}, and it could not be read back (${String(unread.message).slice(0, 200)}): it is not said deleted. Look at the account's repositories before trying again.`
        : `GitHub accepted the deletion of ${name} and still shows it: it is not said deleted. Look at the account's repositories before trying again.`);
    }
    await sleep(Math.min(2000, APPEAR_MS()));
  }
}

// ── files, without a clone ───────────────────────────────────────────────────
export async function readFile(repo, path, { ref } = {}) {
  const f = await maybe("GET", `repos/${enc(repo)}/contents/${enc(path)}${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`, undefined, `reading ${path} of ${repo}`);
  if (!f) return null;
  return { content: Buffer.from(String(f.content ?? "").replace(/\s+/g, ""), "base64").toString("utf8"), sha: f.sha };
}

export async function putFile(repo, path, content, { message, sha = null, branch } = {}) {
  if (!String(message ?? "").trim()) throw new ProviderError(EXIT.ERROR, `Writing ${path}: a commit message is required.`);
  const body = { message, content: Buffer.from(String(content), "utf8").toString("base64"), ...(sha ? { sha } : {}), ...(branch ? { branch } : {}) };
  try {
    await api("PUT", `repos/${enc(repo)}/contents/${enc(path)}`, body, `writing ${path} of ${repo}`);
  } catch (e) {
    // GitHub keeps the right to write automations apart from the right to write files.
    const said = String(e?.detail ?? "");
    if (/workflow/i.test(said) && /scope|permission/i.test(said)) {
      const fix = identity === "organisation" ? "The organisation's key needs its \"workflow\" right: a new key, through /rotate-tokens." : "Run `gh auth refresh -h github.com -s workflow`, then retry.";
      throw new ProviderError(EXIT.ERROR, `GitHub refused ${path}: this key may not write automations. ${fix} ${path} was not written.`, { status: e.status, procedure: `${SETUP}#sign-in` });
    }
    throw e;
  }
  const back = await readFile(repo, path, { ref: branch });
  if (back?.content !== String(content)) throw new ProviderError(EXIT.ERROR, `${path} was accepted and not read back as written on ${repo}.`);
  return { sha: back.sha };
}

export async function removeFile(repo, path, { message, sha, branch } = {}) {
  await api("DELETE", `repos/${enc(repo)}/contents/${enc(path)}`, { message: message ?? `Remove ${path}`, sha, ...(branch ? { branch } : {}) }, `removing ${path} of ${repo}`);
  if (await readFile(repo, path, { ref: branch })) throw new ProviderError(EXIT.ERROR, `${path} is still on ${repo}: not said removed.`);
  return { removed: true };
}

// ── branches and tags (rule 7) ───────────────────────────────────────────────
export async function branch(repo, name) {
  const r = await maybe("GET", `repos/${enc(repo)}/git/ref/heads/${enc(name)}`, undefined, `reading the branch ${name} of ${repo}`);
  return r ? { sha: r.object.sha } : null;
}

export async function createBranch(repo, name, { from } = {}) {
  const base = from ?? (await repository(repo)).defaultBranch;
  const at = await branch(repo, base);
  if (!at) throw new ProviderError(EXIT.NOT_FOUND, `No branch ${base} in ${repo}: ${name} was not created.`);
  const there = await branch(repo, name);
  if (there) return { sha: there.sha, created: false };
  await api("POST", `repos/${enc(repo)}/git/refs`, { ref: `refs/heads/${name}`, sha: at.sha }, `creating the branch ${name} of ${repo}`);
  const back = await branch(repo, name);
  if (!back) throw new ProviderError(EXIT.ERROR, `The branch ${name} was accepted and never shown on ${repo}.`);
  return { sha: back.sha, created: true };
}

export async function compareBranches(repo, base, head) {
  const c = await api("GET", `repos/${enc(repo)}/compare/${enc(base)}...${enc(head)}`, undefined, `comparing ${head} with ${base} on ${repo}`);
  if (!Number.isInteger(c?.ahead_by) || !Number.isInteger(c?.behind_by)) throw new ProviderError(EXIT.ERROR, `Comparing ${head} with ${base} on ${repo}: the forge's answer says no count.`);
  return { ahead: c.ahead_by, behind: c.behind_by };
}

export async function tag(repo, name, sha) {
  const there = await maybe("GET", `repos/${enc(repo)}/git/ref/tags/${enc(name)}`, undefined, `reading the tag ${name}`);
  if (!there) await api("POST", `repos/${enc(repo)}/git/refs`, { ref: `refs/tags/${name}`, sha }, `setting the tag ${name} on ${repo}`);
  const back = await maybe("GET", `repos/${enc(repo)}/git/ref/tags/${enc(name)}`, undefined, `reading the tag ${name}`);
  if (back?.object?.sha !== sha) throw new ProviderError(EXIT.ERROR, `The tag ${name} was not read back at ${sha.slice(0, 7)} on ${repo}: the work is not kept.`);
  return { sha };
}

export async function deleteBranch(repo, name, { keptAs = null } = {}) {
  const main = (await repository(repo)).defaultBranch;
  if (name === main) throw new ProviderError(EXIT.ERROR, `${name} is the default branch of ${repo}: never deleted.`);
  const at = await branch(repo, name);
  if (!at) return { deleted: false };
  const { ahead } = await compareBranches(repo, main, name);
  if (ahead > 0) {
    const kept = keptAs ? await maybe("GET", `repos/${enc(repo)}/git/ref/tags/${enc(keptAs)}`, undefined, `reading the tag ${keptAs}`) : null;
    if (kept?.object?.sha !== at.sha) {
      throw new ProviderError(EXIT.ERROR, `${name} holds ${ahead} commit(s) ${main} does not, kept under no tag read back at its last commit (rule 7): not deleted.`);
    }
  }
  await api("DELETE", `repos/${enc(repo)}/git/refs/heads/${enc(name)}`, undefined, `deleting the branch ${name} of ${repo}`);
  if (await branch(repo, name)) throw new ProviderError(EXIT.ERROR, `The branch ${name} is still on ${repo}: not said deleted.`);
  return { deleted: true };
}

/** Every branch of the repository, every page (rule 4). */
export async function branches(repo) {
  return (await all(`repos/${enc(repo)}/branches`)).map((b) => ({ name: b.name, sha: b.commit?.sha ?? null }));
}

/** The latest commits of a branch, newest first. The account is the one GitHub ties the commit to
 *  (null where it ties none: an address no account has), never one guessed from the name written
 *  in the commit (rule 5). */
export async function commits(repo, { ref, limit = 20 } = {}) {
  if (!ref) throw new ProviderError(EXIT.ERROR, "commits: the branch is named (rule 5), never assumed.");
  const n = Math.min(Math.max(Math.trunc(Number(limit)) || 1, 1), 100);
  const list = await maybe("GET", `repos/${enc(repo)}/commits?sha=${encodeURIComponent(ref)}&per_page=${n}`, undefined, `reading the commits of ${ref} on ${repo}`);
  if (list === null) throw new ProviderError(EXIT.NOT_FOUND, `${repo} has no branch ${ref}.`);
  if (!Array.isArray(list)) throw new ProviderError(EXIT.ERROR, `Reading the commits of ${ref} on ${repo}: the forge's answer is no list.`);
  return list.slice(0, n).map((c) => ({ sha: c.sha, login: c.author?.login ?? null, author: c.commit?.author?.name ?? null, date: c.commit?.author?.date ?? null, message: String(c.commit?.message ?? "") }));
}

// ── merge requests ───────────────────────────────────────────────────────────
export async function openMergeRequest(repo, { head, base, title, body = "" }) {
  const into = base ?? (await repository(repo)).defaultBranch;
  const pr = await api("POST", `repos/${enc(repo)}/pulls`, { head, base: into, title, body }, `opening a pull request of ${head} on ${repo}`);
  return { id: String(pr.number), url: pr.html_url };
}

export async function findMergeRequest(repo, { head, base } = {}) {
  const owner = repo.split("/")[0];
  const q = `head=${encodeURIComponent(`${owner}:${head}`)}${base ? `&base=${encodeURIComponent(base)}` : ""}&state=open`;
  const list = await all(`repos/${enc(repo)}/pulls?${q}`, { max: 5 });
  const pr = list[0];
  return pr ? { id: String(pr.number), url: pr.html_url, state: pr.state } : null;
}

/** The open pull requests, into `base` when it is given, every page (rule 4). */
export async function mergeRequests(repo, { base } = {}) {
  const list = await all(`repos/${enc(repo)}/pulls?state=open${base ? `&base=${encodeURIComponent(base)}` : ""}`);
  return list.map((p) => ({ id: String(p.number), url: p.html_url, title: String(p.title ?? ""), author: p.user?.login ?? null, head: p.head?.ref ?? null, base: p.base?.ref ?? null }));
}

// The merge commit's message is written here, never the branch's own messages gathered (bench of
// 08/11/2026: a "[skip ci]" in one commit of the branch reached the default branch with the squash,
// and the forge started no automation, so the publication was never deployed).
const MERGE_NOTE = "Published through the harness.";
const unskipped = (text) => String(text ?? "").replace(/\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]|\*\*\*NO_CI\*\*\*/gi, "").replace(/\s+/g, " ").trim();

/** Merged, its merge commit given back: the deployment of THAT commit is what follows (rule 6). */
export async function mergeMergeRequest(repo, id, { method = "squash" } = {}) {
  const r = await api("PUT", `repos/${enc(repo)}/pulls/${encodeURIComponent(id)}/merge`, { merge_method: method, commit_message: MERGE_NOTE }, `merging the pull request ${id} of ${repo}`);
  if (!r?.sha) throw new ProviderError(EXIT.ERROR, `The pull request ${id} of ${repo}: the forge gave no merge commit.`);
  return { sha: r.sha };
}

// ── secrets and variables (rule 2) ───────────────────────────────────────────
export async function secretNames(repo) {
  const r = await gh(["secret", "list", "--repo", repo, "--json", "name"]);
  let list = null;
  try {
    list = r.code === 0 ? JSON.parse(r.stdout) : null;
  } catch {
    list = null;
  }
  if (!Array.isArray(list)) throw new ProviderError(EXIT.ERROR, `The secrets of ${repo} could not be read (${said(r)}).`);
  return new Set(list.map((s) => s.name));
}

export async function setSecret(repo, name, value) {
  if (!String(value ?? "").trim()) throw new ProviderError(EXIT.ERROR, `${name} would be set to an empty value on ${repo}: nothing was written.`);
  const r = await gh(["secret", "set", name, "--repo", repo], String(value));
  if (r.code !== 0) throw new ProviderError(EXIT.ERROR, `${name} could not be set on ${repo} (${said(r)}).`);
  if (!(await secretNames(repo)).has(name)) throw new ProviderError(EXIT.ERROR, `${name} was accepted and is not listed on ${repo}.`);
}

export async function deleteSecret(repo, name) {
  const r = await gh(["secret", "delete", name, "--repo", repo]);
  if (r.code !== 0 && statusOf(r) !== 404 && !/not found/i.test(`${r.stderr}${r.stdout}`)) throw new ProviderError(EXIT.ERROR, `${name} could not be removed from ${repo} (${said(r)}).`);
}

export async function readVariable(repo, name) {
  const v = await maybe("GET", `repos/${enc(repo)}/actions/variables/${enc(name)}`, undefined, `reading the variable ${name} of ${repo}`);
  return v ? { exists: true, value: String(v.value ?? "") } : { exists: false };
}

export async function setVariable(repo, name, value) {
  const now = await readVariable(repo, name);
  if (now.exists) await api("PATCH", `repos/${enc(repo)}/actions/variables/${enc(name)}`, { name, value: String(value) }, `writing the variable ${name} of ${repo}`);
  else await api("POST", `repos/${enc(repo)}/actions/variables`, { name, value: String(value) }, `writing the variable ${name} of ${repo}`);
  const back = await readVariable(repo, name);
  if (!back.exists || back.value !== String(value)) throw new ProviderError(EXIT.ERROR, `The variable ${name} was not read back as written on ${repo}.`);
}

export async function deleteVariable(repo, name) {
  await maybe("DELETE", `repos/${enc(repo)}/actions/variables/${enc(name)}`, undefined, `removing the variable ${name} of ${repo}`);
  if ((await readVariable(repo, name)).exists) throw new ProviderError(EXIT.ERROR, `The variable ${name} is still on ${repo}.`);
}

/** A value every collaborator reads (the transport's public key): a variable of the repository,
 *  which every collaborator who may push reads (lot 7, 5b), posted without a commit (5f-3b-3). */
export const readSharedValue = (repo, name) => readVariable(repo, name);
export const setSharedValue = (repo, name, value) => setVariable(repo, name, value);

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
  await setVariable(repo, PUBLISH_LIST, next.join(","));
  const back = await publishers(repo);
  if (back.includes(login) !== grant) throw new ProviderError(EXIT.ERROR, `The list of who may publish ${repo} was not read back changed.`);
  return { changed: true, publishers: back };
}

export const grantPublish = (repo, login) => changePublishers(repo, login, true);
export const revokePublish = (repo, login) => changePublishers(repo, login, false);

export async function mayPublish(repo, { login } = {}) {
  let who = login ?? null;
  try {
    who ??= (await signedInAccount()).login;
  } catch {
    who = null;
  }
  if (!who) return { may: null, login: null };
  try {
    return { may: (await publishers(repo)).includes(who), login: who };
  } catch {
    return { may: null, login: who };
  }
}

// ── automations (rules 6 and 10) ─────────────────────────────────────────────
/** Written with the harness's mark (the caller marks it); a copy someone edited is theirs. */
export async function writeAutomation(repo, path, content, { message, before = [], replace = false } = {}) {
  const there = await readFile(repo, path);
  if (there && there.content === String(content)) return { written: false };
  // An untouched copy: one the harness marked, or one of the versions it shipped before the mark.
  const untouched = there && (untouchedShipped(there.content) || before.includes(shippedDigest(there.content)));
  if (there && !untouched && !replace) return { written: false, kept: "edited" };
  await putFile(repo, path, content, { message: message ?? `Update ${path.split("/").pop()} (harness)`, sha: there?.sha ?? null });
  return { written: true };
}

/** An automation's file name, from its path (a run's path may end in "@<ref>"). */
const fileOf = (w) => String(w).split("@")[0].split("/").pop();
const RUN_STATE = { success: "success", failure: "failed", cancelled: "canceled", timed_out: "failed", action_required: "failed", startup_failure: "failed", stale: "failed", skipped: "canceled", neutral: "success" };

async function notesOf(repo, runId) {
  const notes = {};
  const jobs = await maybe("GET", `repos/${enc(repo)}/actions/runs/${runId}/jobs`, undefined, `reading the jobs of run ${runId}`);
  for (const job of jobs?.jobs ?? []) {
    const list = (await maybe("GET", `repos/${enc(repo)}/check-runs/${job.id}/annotations`, undefined, `reading the annotations of job ${job.id}`)) ?? [];
    for (const a of list) if (a?.title && a?.message) notes[a.title] = a.message;
  }
  return notes;
}

/** Why a run failed, in its own words (its last ::error:: line other than the runner's own). */
async function reasonOf(repo, runId) {
  const r = await gh(["run", "view", String(runId), "--repo", repo, "--log-failed"]);
  const errors = String(r.stdout ?? "").split(/\r?\n/).map((l) => /##\[error\](.*)$/.exec(l)?.[1]?.trim()).filter(Boolean);
  return errors.filter((e) => !/^Process completed with exit code \d+\.?$/.test(e)).at(-1) ?? errors.at(-1) ?? null;
}

async function endOf(repo, r) {
  const state = RUN_STATE[r.conclusion] ?? "failed";
  const out = { state, id: String(r.id), url: r.html_url, sha: r.head_sha };
  if (state !== "success") {
    const why = await reasonOf(repo, r.id);
    if (why) out.reason = why;
  } else {
    const notes = await notesOf(repo, r.id);
    if (Object.keys(notes).length) out.notes = notes;
  }
  return out;
}

/** THIS run (rule 6): the forge gives back the identifier of the run a dispatch started. */
export async function runAutomation(repo, file, { ref, inputs = {} } = {}) {
  const on = ref ?? (await repository(repo)).defaultBranch;
  const r = await api("POST", `repos/${enc(repo)}/actions/workflows/${enc(fileOf(file))}/dispatches`, { ref: on, inputs, return_run_details: true }, `starting ${fileOf(file)} on ${repo}`);
  if (!r?.workflow_run_id) {
    throw new ProviderError(EXIT.ERROR, `${fileOf(file)} was started on ${repo}, and the forge did not say which run: it is not followed blind (rule 6). Look at the repository's Actions tab.`);
  }
  return { id: String(r.workflow_run_id), state: "queued", url: r.html_url ?? null };
}

/** THIS run, followed to its end. Given `attempt` (what rerun gave back), the end of THAT attempt:
 *  an earlier one that ended (the very failure that was relaunched, still shown for a moment) is
 *  never taken for it. */
export async function waitRun(repo, id, { timeoutSeconds = 900, attempt } = {}) {
  const deadline = Date.now() + timeoutSeconds * 1000;
  for (;;) {
    const r = await api("GET", `repos/${enc(repo)}/actions/runs/${encodeURIComponent(id)}`, undefined, `reading run ${id} of ${repo}`);
    const earlier = attempt !== undefined && Number(r.run_attempt ?? 1) < attempt;
    if (r.status === "completed" && !earlier) return endOf(repo, r);
    if (Date.now() >= deadline) {
      const reason = earlier ? `attempt ${attempt} of run ${id} has not started after ${timeoutSeconds} s` : `still ${r.status} after ${timeoutSeconds} s`;
      return { state: "timeout", id: String(id), url: r.html_url, sha: r.head_sha, reason };
    }
    await sleep(POLL_MS());
  }
}

/** THE deployment of a commit: the run of the deploy workflow (or the preview one) for it. */
export async function waitDeployment(repo, { sha, environment = "production", timeoutSeconds = 900 } = {}) {
  if (!sha) throw new ProviderError(EXIT.ERROR, "THIS deployment: its commit (rule 6), never the latest run.");
  const workflow = environment === "production" ? sheet.WORKFLOWS.production : sheet.WORKFLOWS.preview;
  const deadline = Date.now() + timeoutSeconds * 1000;
  let known = false;
  for (;;) {
    // The runs of THAT automation (the forge filters by its file) for THAT commit, the commit
    // checked here too: a forge that ignored the filter would hand another commit's run (rule 6).
    // An automation the forge does not know yet (a first push that adds it) is waited for.
    const list = await maybe("GET", `repos/${enc(repo)}/actions/workflows/${enc(workflow)}/runs?head_sha=${encodeURIComponent(sha)}&per_page=100`, undefined, `reading the runs of ${workflow} for ${sha.slice(0, 7)} on ${repo}`);
    known ||= list !== null;
    const mine = (list?.workflow_runs ?? []).filter((x) => x.head_sha === sha).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
    if (mine?.status === "completed") return endOf(repo, mine);
    if (Date.now() >= deadline) {
      if (mine) return { state: "timeout", id: String(mine.id), url: mine.html_url, sha, reason: `still ${mine.status} after ${timeoutSeconds} s` };
      return { state: "timeout", sha, reason: known ? `no run of ${workflow} appeared for ${sha.slice(0, 7)} in ${timeoutSeconds} s` : `${workflow} is not an automation of ${repo}: nothing deploys this commit` };
    }
    await sleep(POLL_MS());
  }
}

/** THIS run again (rule 6). GitHub numbers the attempts of a run: the new one's number comes back,
 *  read from the attempt the run was at, so that waitRun follows THAT attempt. Read right after the
 *  relaunch, the run can still show the attempt that ended, and its old end would be taken for the
 *  new one's. */
export async function rerun(repo, id) {
  const before = await api("GET", `repos/${enc(repo)}/actions/runs/${encodeURIComponent(id)}`, undefined, `reading run ${id} of ${repo}`);
  await api("POST", `repos/${enc(repo)}/actions/runs/${encodeURIComponent(id)}/rerun`, undefined, `starting run ${id} of ${repo} again`);
  return { id: String(id), state: "queued", attempt: Number(before.run_attempt ?? 1) + 1 };
}

/** The first value each named marker took in a run's log ("<NAME> <value>", printed on a line of its
 *  own by the run's scripts, such as the database's schema guard). A log that could not be read
 *  throws: it is never taken for a run that printed nothing (rule 4). */
async function markersOf(repo, runId, names) {
  const r = await gh(["run", "view", String(runId), "--repo", repo, "--log"]);
  if (r.code !== 0) throw new ProviderError(EXIT.ERROR, `The log of run ${runId} of ${repo} could not be read (${said(r)}).`);
  const out = {};
  for (const line of String(r.stdout ?? "").split(/\r?\n/)) {
    for (const name of names) {
      if (out[name] !== undefined) continue;
      const m = new RegExp(`(?:^|\\s)${name} (.+)$`).exec(line);
      if (m) out[name] = m[1].trim();
    }
  }
  return out;
}

export async function runResult(repo, id, { markers = [] } = {}) {
  const r = await api("GET", `repos/${enc(repo)}/actions/runs/${encodeURIComponent(id)}`, undefined, `reading run ${id} of ${repo}`);
  if (r.status !== "completed") throw new ProviderError(EXIT.ERROR, `Run ${id} of ${repo} is still ${r.status}: it has no result yet (waitRun follows it).`);
  const end = await endOf(repo, r);
  if (!markers.length) return end;
  return { ...end, markers: await markersOf(repo, r.id, markers) };
}

/** The runs still going or waiting to start (in progress, queued), every page of each. */
export async function runsInProgress(repo) {
  const seen = new Map();
  for (const status of ["in_progress", "queued"]) {
    const list = await all(`repos/${enc(repo)}/actions/runs?status=${status}`, { pick: (page) => page?.workflow_runs });
    for (const x of list) seen.set(String(x.id), { id: String(x.id), automation: x.path ? fileOf(x.path) : (x.name ?? null) });
  }
  return [...seen.values()];
}

/** What git needs to reach GitHub as the organisation: its key as a basic authorisation for the
 *  account GitHub names `x-access-token`, bound to GitHub's address so that no other host (a
 *  submodule elsewhere) ever receives it, carried by git's environment (GIT_CONFIG_*), never an
 *  argument; prompts off, so that a refused key fails instead of opening a window. Nothing for the
 *  session: git uses the person's own sign-in. */
export async function gitAccess() {
  const k = key();
  if (!k) return { env: {} };
  const basic = Buffer.from(`x-access-token:${k}`, "utf8").toString("base64");
  return {
    env: {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
      GIT_TERMINAL_PROMPT: "0",
      GCM_INTERACTIVE: "never",
    },
  };
}

/** When the site last changed, and who did it: the latest run of the automation that publishes to
 *  production, from the default branch (read, rule 5). To show, never to follow (rule 6). An
 *  automation GitHub does not know (404 on its runs, the repository read first) is "not set up". */
export async function lastDeployment(repo) {
  const main = (await repository(repo)).defaultBranch;
  const file = sheet.WORKFLOWS.production;
  const list = await maybe("GET", `repos/${enc(repo)}/actions/workflows/${enc(file)}/runs?branch=${encodeURIComponent(main)}&per_page=1`, undefined, `reading the runs of ${file} on ${repo}`);
  if (list === null) return { automation: null, last: null };
  const automation = `${sheet.CI_LAYOUT.workflows}/${file}`;
  const r = (list.workflow_runs ?? [])[0];
  if (!r) return { automation, last: null };
  const state = r.status === "completed" ? RUN_STATE[r.conclusion] ?? "failed" : "running";
  return { automation, last: { id: String(r.id), state, date: r.run_started_at ?? r.created_at ?? null, actor: r.actor?.login ?? r.triggering_actor?.login ?? null, sha: r.head_sha ?? null, url: r.html_url ?? null } };
}

export async function setAutomationEnabled(repo, file, enabled) {
  await api("PUT", `repos/${enc(repo)}/actions/workflows/${enc(fileOf(file))}/${enabled ? "enable" : "disable"}`, undefined, `${enabled ? "enabling" : "disabling"} ${fileOf(file)} on ${repo}`);
  const w = await api("GET", `repos/${enc(repo)}/actions/workflows/${enc(fileOf(file))}`, undefined, `reading ${fileOf(file)} of ${repo}`);
  const now = w?.state === "active";
  if (now !== Boolean(enabled)) throw new ProviderError(EXIT.ERROR, `${fileOf(file)} was not read back ${enabled ? "enabled" : "disabled"} on ${repo}.`);
  return { enabled: now };
}

// ── access (rule 9) ──────────────────────────────────────────────────────────
/** The repository's automations as GitHub knows them, with their state (active, disabled by hand,
 *  put to sleep for inactivity): every page; a failed page throws, never a shorter list. */
export async function automations(repo) {
  const list = await all(`repos/${enc(repo)}/actions/workflows`, { pick: (page) => page?.workflows });
  return list.map((w) => ({ name: w.name ?? null, path: w.path ?? null, state: w.state ?? null }));
}

/** Whether a workflow's text runs it on a schedule: a `schedule` trigger with a `cron`, in the
 *  block form (`schedule:` then `- cron:`) or the flow form (`schedule: [{cron: ...}]`), the
 *  comments left out. */
export function runsOnSchedule(text) {
  const live = String(text ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/(^|\s)#.*$/, ""))
    .join("\n");
  return /(^|[\s{,])schedule\s*:/m.test(live) && /(^|[\s{,-])cron\s*:/m.test(live);
}

/** The automations that run by themselves on a schedule, read in their files on the default
 *  branch, the only one GitHub runs a schedule from: a workflow GitHub lists whose file is not
 *  there runs on no schedule. The dynamic ones (Pages, Dependabot) have no file in the repository
 *  and run on events. A file that cannot be read throws: never a shorter list (rule 4). */
export async function scheduledAutomations(repo) {
  const out = [];
  for (const a of await automations(repo)) {
    if (!a.path || !a.path.startsWith(".github/workflows/")) continue;
    const f = await readFile(repo, a.path);
    if (f && runsOnSchedule(f.content)) out.push({ path: a.path, state: a.state });
  }
  return out;
}

// ── the forge as a clock (scripts/clock/providers/forge, lot 7, 5c) ──────────
// A scheduled task is one workflow of the repository, `cron-<task>.yml`, that carries its own
// schedule (`on.schedule`) and calls the site's route with the repository's secret. GitHub runs a
// schedule from the default branch only.
const TASK_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TASK_FILE = /^cron-([a-z0-9]+(?:-[a-z0-9]+)*)\.yml$/;
const ROUTE_ADDRESS = /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/api\/cron\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TIMEZONE = /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/;
const SCHEDULE = /^[0-9*,/-]+(?: [0-9*,/-]+){4}$/;
/** GitHub's words for an automation's state, in the contract's. */
const TASK_STATE = Object.freeze({ active: "active", disabled_manually: "paused", disabled_inactivity: "asleep" });

export const taskPath = (task) => `${sheet.CI_LAYOUT.workflows}/cron-${task}.yml`;
export const taskOf = (path) => TASK_FILE.exec(String(path ?? "").split("/").pop())?.[1] ?? null;

/** The automation that calls a task's route on a schedule (unmarked: the clock marks it). Every
 *  value is checked before it is written: it lands in a file the forge runs. */
export function taskText({ task, schedule, timezone = null, url }) {
  const refused = (why) => new ProviderError(EXIT.ERROR, `${why} Nothing was written.`);
  if (!TASK_NAME.test(String(task ?? ""))) throw refused("A scheduled task's name is kebab-case.");
  if (!SCHEDULE.test(String(schedule ?? "").trim())) throw refused("A schedule is five fields of numbers, *, ranges, lists and steps.");
  if (timezone !== null && !TIMEZONE.test(String(timezone))) throw refused("A timezone is an IANA name (Europe/Paris).");
  if (!ROUTE_ADDRESS.test(String(url ?? "")) || !String(url).endsWith(`/api/cron/${task}`)) throw refused(`The address a scheduled task calls is the site's own, https, ending in /api/cron/${task}.`);
  return readFileSync(join(HERE, "workflows", "cron.yml"), "utf8")
    .replace(/\r\n/g, "\n")
    .replaceAll("{{TASK}}", task)
    .replaceAll("{{SCHEDULE}}", String(schedule).trim())
    .replace("{{TIMEZONE}}", timezone ? `      timezone: "${timezone}"\n` : "")
    .replaceAll("{{URL}}", url);
}

/** What a task's automation says: its schedule, its timezone and the address it calls; null when
 *  the text carries no schedule. What it does not show is null: nothing is guessed. Reads the
 *  automations of earlier versions too. */
export function readTask(text) {
  const t = String(text ?? "").replace(/\r\n/g, "\n");
  const schedule = /^\s*-\s*cron:\s*["']([^"'\n]+)["']/m.exec(t)?.[1]?.trim() ?? null;
  if (!schedule) return null;
  const timezone = /^\s*timezone:\s*["']?([A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*)["']?\s*$/m.exec(t)?.[1] ?? null;
  const url = /(https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/api\/cron\/[a-z0-9]+(?:-[a-z0-9]+)*)/.exec(t)?.[1] ?? null;
  return { schedule, timezone, url, byHand: /^\s*workflow_dispatch\s*:/m.test(t) };
}

/** An automation as GitHub carries it: its file on the default branch, and the workflow GitHub made
 *  of it (its state, when GitHub first saw it and last saw it change). A file GitHub does not know
 *  as a workflow yet (just pushed) is "unknown", with no word of the forge. */
async function automationAt(repo, path, text) {
  const w = await maybe("GET", `repos/${enc(repo)}/actions/workflows/${enc(fileOf(path))}`, undefined, `reading ${fileOf(path)} of ${repo}`);
  const word = w?.state ?? null;
  const state = TASK_STATE[word] ?? "unknown";
  return { path, text, state, ...(state === "unknown" ? { detail: word } : {}), createdAt: w?.created_at ?? null, updatedAt: w?.updated_at ?? null };
}
const taskAt = async (repo, name, path, text) => ({ task: name, ...(await automationAt(repo, path, text)) });

export async function task(repo, name) {
  const path = taskPath(name);
  const f = await readFile(repo, path);
  return f ? taskAt(repo, name, path, f.content) : null;
}

/** The tasks on the default branch: the files the automations' folder lists, read one by one; a
 *  repository without that folder has none. A read that fails throws (rule 4). */
export async function scheduledTasks(repo) {
  const folder = await maybe("GET", `repos/${enc(repo)}/contents/${enc(sheet.CI_LAYOUT.workflows)}`, undefined, `listing the automations of ${repo}`);
  if (folder === null) return [];
  if (!Array.isArray(folder)) throw new ProviderError(EXIT.ERROR, `listing the automations of ${repo}: an answer that is no list.`);
  const out = [];
  for (const entry of folder) {
    const name = entry?.type === "file" ? taskOf(entry.name) : null;
    if (!name) continue;
    const path = entry.path ?? taskPath(name);
    const f = await readFile(repo, path);
    if (f && readTask(f.content)) out.push(await taskAt(repo, name, path, f.content));
  }
  return out;
}

/** The runs GitHub started by itself on the task's schedule (`anyStart`: those started by hand
 *  too), newest first, `ok` null while one runs. A read that fails throws. */
export const taskRuns = (repo, name, options) => runsOf(repo, fileOf(taskPath(name)), options);

/** An automation's runs that GitHub started by itself on its schedule (`anyStart`: those started
 *  by hand too), newest first, at their real start, `ok` null while one runs. */
async function runsOf(repo, file, { limit = 10, anyStart = false } = {}) {
  const query = `${anyStart ? "" : "event=schedule&"}per_page=${Math.max(1, Math.min(100, Number(limit) || 10))}`;
  const list = await api("GET", `repos/${enc(repo)}/actions/workflows/${enc(file)}/runs?${query}`, undefined, `reading the runs of ${file} on ${repo}`);
  return (list?.workflow_runs ?? []).map((x) => ({ at: x.run_started_at ?? x.created_at ?? null, ok: x.status !== "completed" ? null : x.conclusion === "success" }));
}

/** THIS run of the task, started by hand (rule 6): the clock follows it with waitRun. */
export const runTask = (repo, name) => runAutomation(repo, fileOf(taskPath(name)));

/** The task put to sleep or woken, and what GitHub shows once asked: read back, never the request
 *  echoed (a gesture accepted and never applied is seen by the caller). */
export async function setTaskEnabled(repo, name, enabled) {
  const file = fileOf(taskPath(name));
  await api("PUT", `repos/${enc(repo)}/actions/workflows/${enc(file)}/${enabled ? "enable" : "disable"}`, undefined, `${enabled ? "waking" : "pausing"} ${file} on ${repo}`);
  const w = await api("GET", `repos/${enc(repo)}/actions/workflows/${enc(file)}`, undefined, `reading ${file} of ${repo}`);
  return { enabled: w?.state === "active" };
}

export const tasksPage = (repo, name = null) => `https://github.com/${repo}/actions${name ? `/workflows/${fileOf(taskPath(name))}` : ""}`;

/** The rights of the key this identity acts with, as GitHub says them in the scopes of a classic
 *  key, and the account it acts as: `scopes` null when the key does not say (a fine-grained one),
 *  `read` false when gh could not ask. */
async function keyScopes() {
  const r = await gh(["api", "-i", "user"]);
  if (r.code !== 0) return { read: false, login: null, scopes: null };
  const [head = "", ...body] = String(r.stdout ?? "").split(/\r?\n\r?\n/);
  let login = null;
  try {
    login = JSON.parse(body.join("\n\n")).login ?? null;
  } catch {
    login = null;
  }
  const line = /^x-oauth-scopes:[ \t]*(.*)$/im.exec(head);
  return { read: true, login, scopes: line ? line[1].split(",").map((s) => s.trim()).filter(Boolean) : null };
}

/** Whether this identity may push an automation's file: GitHub says it in the scopes of a classic
 *  key (`workflow`); a key that does not say (a fine-grained one) gives null, never a guess. */
export async function mayWriteAutomations() {
  const k = await keyScopes();
  if (!k.read || !k.scopes) return null;
  return k.scopes.includes("workflow");
}

/** A workflow carries its own schedule (`on.schedule`): once its file is on the default branch,
 *  GitHub runs it, and there is nothing more to make or to remove (lot 7, 5f-4). */
export const armSchedule = async () => ({ armed: false });
export const disarmSchedule = async () => ({ disarmed: false });

// ── the clock's watch (scripts/clock/watch.mjs, lot 7, 5d) ───────────────────
// ONE workflow, `clock-watch.yml`, in a private repository of its own, that runs the clock module's
// script with a key that can only read. GitHub tells of a failed scheduled run the person who last
// set its schedule, or woke it: that is how notifyMe makes it tell this identity.
const WATCH_PROVIDER = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** An identifier of a clock at its provider: letters, digits and the punctuation of an identifier,
 *  nothing a file GitHub runs could read as anything else. */
const WATCH_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const WATCH_LOGIN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;

export const watchPath = () => `${sheet.CI_LAYOUT.workflows}/${sheet.WATCH.file}`;

/** The watch's workflow (unmarked: the watch marks it). Every value is checked before it is
 *  written: it lands in a file GitHub runs. */
export function watchText({ schedule = sheet.WATCH.schedule, provider, space, id, everySeconds, notifies }) {
  const refused = (why) => new ProviderError(EXIT.ERROR, `${why} Nothing was written.`);
  if (!SCHEDULE.test(String(schedule ?? "").trim())) throw refused("A watch's schedule is five fields of numbers, *, ranges, lists and steps.");
  if (!WATCH_PROVIDER.test(String(provider ?? ""))) throw refused("The clock a watch watches is named by its module (kebab-case).");
  if (!WATCH_IDENTIFIER.test(String(space ?? "")) || !WATCH_IDENTIFIER.test(String(id ?? ""))) throw refused("What a watch watches is an identifier of the clock at its provider (letters, digits, . _ : / -).");
  if (!(Number.isInteger(everySeconds) && everySeconds >= sheet.SCHEDULER.minIntervalSeconds)) throw refused(`A watch runs every ${sheet.SCHEDULER.minIntervalSeconds / 60} minutes at the shortest.`);
  if (!WATCH_LOGIN.test(String(notifies ?? ""))) throw refused("The account GitHub tells of a failure is one of its own.");
  const values = { SCHEDULE: String(schedule).trim(), PROVIDER: provider, SPACE: space, ID: id, EVERY: String(everySeconds), NOTIFIES: notifies };
  return readFileSync(join(HERE, "workflows", "watch.yml"), "utf8")
    .replace(/\r\n/g, "\n")
    .replace(/\{\{([A-Z]+)\}\}/g, (whole, name) => (Object.hasOwn(values, name) ? values[name] : whole));
}

/** What a watch's workflow says: its schedule, the clock it watches, who GitHub tells of a
 *  failure; null when the text is not a watch's. What it does not show is null: nothing guessed. */
export function readWatch(text) {
  const t = String(text ?? "").replace(/\r\n/g, "\n");
  const said = (name) => new RegExp(`^\\s*${name}:\\s*"([^"\\n]*)"\\s*$`, "m").exec(t)?.[1] || null;
  const provider = said("CLOCK_PROVIDER");
  if (!provider) return null;
  const every = Number(said("CLOCK_WATCH_EVERY"));
  return {
    schedule: /^\s*-\s*cron:\s*["']([^"'\n]+)["']/m.exec(t)?.[1]?.trim() ?? null,
    provider,
    space: said("CLOCK_SPACE"),
    id: said("CLOCK_ID"),
    everySeconds: Number.isInteger(every) && every > 0 ? every : null,
    notifies: said("CLOCK_WATCH_NOTIFIES"),
  };
}

export async function watchAutomation(repo) {
  const f = await readFile(repo, watchPath());
  return f ? automationAt(repo, watchPath(), f.content) : null;
}

export const watchRuns = (repo, options) => runsOf(repo, sheet.WATCH.file, options);

/** THIS run of the watch, started by hand (rule 6). */
export const runWatch = (repo) => runAutomation(repo, sheet.WATCH.file);

/** GitHub tells of a failed scheduled run the person who last woke the workflow: put to sleep, then
 *  woken, by this identity. What GitHub shows once done, read back: a wake-up that did not take is
 *  seen by the caller (the watch is then asleep, which the caller says). */
export async function notifyMe(repo) {
  const file = sheet.WATCH.file;
  await api("PUT", `repos/${enc(repo)}/actions/workflows/${enc(file)}/disable`, undefined, `pausing ${file} on ${repo}`);
  await api("PUT", `repos/${enc(repo)}/actions/workflows/${enc(file)}/enable`, undefined, `waking ${file} on ${repo}`);
  const w = await api("GET", `repos/${enc(repo)}/actions/workflows/${enc(file)}`, undefined, `reading ${file} of ${repo}`);
  return { awake: w?.state === "active", state: TASK_STATE[w?.state] ?? "unknown" };
}

/** The page where a repository's secrets are set by hand, by the person. */
export const secretsPage = (repo) => `https://github.com/${repo}/settings/secrets/actions`;

/** The page where the watch's runs, and what they printed, are read. */
export const watchPage = (repo) => `https://github.com/${repo}/actions/workflows/${sheet.WATCH.file}`;

// ── the weekly export of a database (lot 7, step 6) ────────────────────────
// ONE workflow, `db-export.yml`, in the PROJECT's repository: it runs a script carried next to it
// (CI_LAYOUT.scripts), with the repository's secrets the caller names in its environment, on its
// schedule and by hand. The schedule lives in the file: armSchedule has nothing to make here.
const EXPORT_SCRIPT = /^[a-z0-9][a-z0-9-]*\.mjs$/;
const SECRET_NAME = /^[A-Z][A-Z0-9_]*$/;

export const exportPath = () => `${sheet.CI_LAYOUT.workflows}/${sheet.EXPORT.file}`;

/** The export's workflow (unmarked: the caller marks it). Every value is checked before it is
 *  written: it lands in a file GitHub runs. */
export function exportText({ schedule, timezone = null, script, env } = {}) {
  const refused = (why) => new ProviderError(EXIT.ERROR, `${why} Nothing was written.`);
  if (!SCHEDULE.test(String(schedule ?? "").trim())) throw refused("A schedule is five fields of numbers, *, ranges, lists and steps.");
  if (timezone !== null && !TIMEZONE.test(String(timezone))) throw refused("A timezone is an IANA name (Europe/Paris).");
  if (!EXPORT_SCRIPT.test(String(script ?? ""))) throw refused("What the export runs is a script of the repository's own, by its file name.");
  if (!Array.isArray(env) || env.length === 0 || env.length > 12 || env.some((n) => !SECRET_NAME.test(String(n))) || new Set(env).size !== env.length) {
    throw refused("The export reads named secrets of the repository (capitals, digits, _), each once.");
  }
  const values = {
    SCHEDULE: String(schedule).trim(),
    TIMEZONE: timezone ? `      timezone: "${timezone}"\n` : "",
    SCRIPTS: sheet.CI_LAYOUT.scripts,
    SCRIPT: script,
    SECRETS: env.map((n) => `#   ${n}`).join("\n"),
    ENV: env.map((n) => `          ${n}: \${{ secrets.${n} }}`).join("\n"),
  };
  return readFileSync(join(HERE, "workflows", "export.yml"), "utf8")
    .replace(/\r\n/g, "\n")
    .replace(/\{\{([A-Z]+)\}\}/g, (whole, name) => (Object.hasOwn(values, name) ? values[name] : whole));
}

/** What an export's workflow says: its schedule, its timezone, the script it runs and the secrets
 *  it reads; null when the text is not an export's. What it does not show is null: nothing guessed. */
export function readExport(text) {
  const t = String(text ?? "").replace(/\r\n/g, "\n");
  const run = /^\s*run:\s*node\s+(\S+)\s*$/m.exec(t)?.[1] ?? null;
  const script = run ? run.split("/").pop() : null;
  if (!script || !EXPORT_SCRIPT.test(script) || !/^name:\s*Database export\s*$/m.test(t)) return null;
  return {
    schedule: /^\s*-\s*cron:\s*["']([^"'\n]+)["']/m.exec(t)?.[1]?.trim() ?? null,
    timezone: /^\s*timezone:\s*["']([^"'\n]+)["']/m.exec(t)?.[1] ?? null,
    script,
    env: [...t.matchAll(/^\s*([A-Z][A-Z0-9_]*):\s*\$\{\{\s*secrets\.([A-Z][A-Z0-9_]*)\s*\}\}\s*$/gm)].filter((m) => m[1] === m[2]).map((m) => m[1]),
  };
}

export async function exportAutomation(repo) {
  const f = await readFile(repo, exportPath());
  return f ? automationAt(repo, exportPath(), f.content) : null;
}

export const exportRuns = (repo, options) => runsOf(repo, sheet.EXPORT.file, options);

/** THIS run of the export, started by hand (rule 6). */
export const runExport = (repo) => runAutomation(repo, sheet.EXPORT.file);

/** The page where the export's runs, and what they printed, are read. */
export const exportPage = (repo) => `https://github.com/${repo}/actions/workflows/${sheet.EXPORT.file}`;

// ── the side of the continuous integration (lot 7, 5e) ─────────────────────
/** What the automations import next to the repository's scripts: the context they speak to
 *  GitHub Actions through. */
export const ciFiles = () => [{ path: CI_CONTEXT, content: readFileSync(join(HERE, "ci-context.mjs"), "utf8") }];

/** The automations that deploy a person's project through the host's script, with no gate but
 *  GitHub's own rights: whoever may push to the default branch publishes. `branch`: that branch,
 *  as GitHub says it (rule 5: never "main" by hand). Each starts with the harness's mark. */
export function deployAutomations({ branch } = {}) {
  if (!/^[A-Za-z0-9._/-]+$/.test(String(branch ?? ""))) throw new ProviderError(EXIT.ERROR, "The automations publish from the repository's default branch, read at the forge: none was given. Nothing was written.");
  return [sheet.WORKFLOWS.production, sheet.WORKFLOWS.preview].map((path) => ({ path, content: markShipped(readFileSync(join(HERE, "workflows", path), "utf8").split("{{DEFAULT_BRANCH}}").join(branch)) }));
}

/** GitHub runs every workflow of its folder: no root file includes them. */
export const ciRoot = () => null;

/** The project's recette at every push and every pull request (lot 7, step 7a): /add-test's
 *  workflow, in CI_LAYOUT.workflows, run in the app's folder, its key limited to reading. */
export function testsAutomation({ workingDir } = {}) {
  const dir = workingDirOf(workingDir);
  return { path: `${sheet.CI_LAYOUT.workflows}/tests.yml`, content: readFileSync(join(HERE, "workflows", "tests.yml"), "utf8").split("{{WEB_DIR}}").join(dir) };
}

/** The lines a placeholder of the organisation's templates stands for, written in GitHub's words
 *  from what the database module declares (lot 7, 5f-3b): its secrets where a step needs them,
 *  the guard of a schema change (or, without one, the refusal of a change that removes something),
 *  and the preview's deployment, through the branch's copy where the database makes one. */
function organisationBlocks(database) {
  const secrets = (database?.repoSecrets ?? []).map((name) => `${name}: \${{ secrets.${name} }}`);
  const script = (name) => `${sheet.CI_LAYOUT.scripts}/${name}`;
  // An organisation's preview keeps its branch's address from push to push (Enterprise 2.5.16).
  const deploy = `node ${script("host-ci.mjs")} deploy --environment preview --fixed-address`;
  const guard = database?.schemaGuard;
  return {
    GUARD_SECRETS: guard ? secrets : [],
    COPY_SECRETS: database?.branchCopy ? secrets : [],
    SCHEMA_GUARD: guard
      ? [
          'echo "Le schema retire des elements : verification anti-destructif (copie jetable de la base)."',
          "set +e",
          ["node", script(guard.script), ...commandWords(guard.args, { run: "${{ github.run_id }}" })].join(" "),
          "GUARD=$?",
          "set -e",
          `if [ "$GUARD" = "${guard.destructive}" ]; then`,
          '  echo "::error::Ce changement de base SUPPRIME des elements existants (perte de donnees possible). Par securite il n\'est pas applique automatiquement. Un responsable doit le valider avec la commande /confirm-db-change, puis ce deploiement repartira."',
          "  exit 1",
          'elif [ "$GUARD" != "0" ]; then',
          '  echo "::error::Verification du schema impossible (voir les logs ci-dessus). Par securite le deploiement est stoppe."',
          "  exit 1",
          "fi",
        ]
      : [
          'echo "::error::Ce changement de base retire peut-etre des elements, et la base de ce projet ne sait pas l\'essayer sur une copie jetable : par securite il n\'est pas applique automatiquement. Applique-le a la main sur la base de production, puis republie."',
          "exit 1",
        ],
    PREVIEW_DEPLOY: database?.branchCopy
      ? [
          '# The branch\'s own database: the copy\'s name derives from the branch ("/" is illegal in it).',
          "SLUG=$(echo \"$GITHUB_REF_NAME\" | tr '/' '-')",
          ["node", script(database.branchCopy.script), ...commandWords(database.branchCopy.args, { branch: "$SLUG" }), deploy, "--pass-env", "DATABASE_URL"].join(" "),
        ]
      : [deploy],
  };
}

/** A template's placeholders filled: a line that is a placeholder alone becomes its lines, at its
 *  indentation (none: the line goes). A placeholder without lines to give throws: a template never
 *  ships one. */
function fillTemplate(text, blocks) {
  return text
    .split("\n")
    .flatMap((line) => {
      const m = /^(\s*)\{\{([A-Z_]+)\}\}\s*$/.exec(line);
      if (!m) return [line];
      if (!Object.hasOwn(blocks, m[2])) throw new ProviderError(EXIT.ERROR, `The template names {{${m[2]}}}, which nothing fills: nothing was written.`);
      return blocks[m[2]].map((l) => `${m[1]}${l}`);
    })
    .join("\n");
}

/** The four automations of an organisation's project (lot 7, 5f-3b), from this module's templates
 *  (workflows/organisation/): the default branch read at the forge put in their triggers, what the
 *  organisation's database module declares for continuous integration written in GitHub's words
 *  (no automation names the database's provider), with the digests of the versions shipped before
 *  the mark. `container` changes nothing here: GitHub's runners have Docker. */
export function organisationAutomations({ branch, database = null } = {}) {
  if (!/^[A-Za-z0-9._/-]+$/.test(String(branch ?? ""))) throw new ProviderError(EXIT.ERROR, "The automations publish from the repository's default branch, read at the forge: none was given. Nothing was written.");
  const dir = join(HERE, "workflows", "organisation");
  const blocks = organisationBlocks(databaseCi(database));
  const before = JSON.parse(readFileSync(join(dir, "shipped-before-the-mark.json"), "utf8")).files ?? {};
  return [sheet.WORKFLOWS.production, sheet.WORKFLOWS.preview, sheet.WORKFLOWS.write, sheet.WORKFLOWS.read].map((path) => ({
    path,
    content: markShipped(fillTemplate(readFileSync(join(dir, path), "utf8").split("{{DEFAULT_BRANCH}}").join(branch), blocks)),
    before: before[path] ?? [],
  }));
}

export async function collaborators(repo) {
  const people = await all(`repos/${enc(repo)}/collaborators`);
  const invited = await all(`repos/${enc(repo)}/invitations`);
  return [
    ...people.map((p) => ({ login: p.login, role: p.role_name ?? (p.permissions?.admin ? "admin" : p.permissions?.push ? "write" : "read"), pending: false, push: typeof p.permissions?.push === "boolean" ? p.permissions.push : null })),
    ...invited.map((i) => ({ login: i.invitee?.login ?? null, role: i.permissions ?? null, pending: true, push: i.permissions ? PUSHES.has(i.permissions) : null, invitation: String(i.id) })),
  ];
}
/** The roles of an invitation to a repository that may push, in GitHub's words. */
const PUSHES = new Set(["write", "maintain", "admin", "push"]);

/** The roles GitHub gives on an organisation's repository. A person's own repository has none:
 *  every collaborator may push there, and GitHub's API takes a role on an organisation's only. */
const ROLES = Object.freeze(["pull", "triage", "push", "maintain", "admin"]);

export async function roles(repo) {
  return (await accountType(repo.split("/")[0])) === "Organization" ? [...ROLES] : null;
}

export async function addCollaborator(repo, login, { role } = {}) {
  const offered = await roles(repo);
  if (role && !offered) throw new ProviderError(EXIT.ERROR, `${repo} is a person's repository: GitHub gives every collaborator there the same right (write), no role to choose. Nothing was changed.`);
  if (role && !offered.includes(role)) throw new ProviderError(EXIT.ERROR, `"${role}" is no role of GitHub (${offered.join(", ")}). Nothing was changed.`);
  const given = offered ? role ?? "push" : "write";
  const r = await api("PUT", `repos/${enc(repo)}/collaborators/${enc(login)}`, offered ? { permission: given } : {}, `opening ${repo} to ${login}`);
  const listed = (await collaborators(repo)).find((c) => c.login?.toLowerCase() === login.toLowerCase());
  if (!listed) throw new ProviderError(EXIT.ERROR, `${login} is not listed on ${repo} after the invitation: not said invited.`);
  return { state: r?.id ? "invited" : "added", role: given, ...(offered ? {} : { roleFixed: true }) };
}

export async function removeCollaborator(repo, login) {
  const before = await collaborators(repo);
  for (const c of before.filter((x) => x.login?.toLowerCase() === login.toLowerCase())) {
    if (c.pending) await api("DELETE", `repos/${enc(repo)}/invitations/${c.invitation}`, undefined, `canceling the invitation of ${login} on ${repo}`);
    else await api("DELETE", `repos/${enc(repo)}/collaborators/${enc(login)}`, undefined, `removing ${login} from ${repo}`);
  }
  if ((await collaborators(repo)).some((c) => c.login?.toLowerCase() === login.toLowerCase())) {
    throw new ProviderError(EXIT.ERROR, `${login} is still listed on ${repo}: the removal did not go through.`);
  }
  return { state: "removed" };
}

// ── the organisation's people ────────────────────────────────────────────────
/** Every member and every pending invitation (rule 9), every page of each. */
export async function members(owner) {
  const everyone = await all(`orgs/${enc(owner)}/members`);
  const admins = new Set((await all(`orgs/${enc(owner)}/members?role=admin`)).map((m) => m.login));
  const invited = await all(`orgs/${enc(owner)}/invitations`);
  return [
    ...everyone.map((m) => ({ login: m.login, role: admins.has(m.login) ? "admin" : "member", pending: false })),
    ...invited.map((i) => ({ login: i.login ?? null, email: i.email ?? null, role: i.role === "admin" ? "admin" : "member", pending: true, invitation: String(i.id), createdAt: i.created_at ?? null })),
  ];
}

export async function inviteMember(owner, { login, email, role = "member" }) {
  const body = { role: role === "admin" ? "admin" : "direct_member" };
  if (email) body.email = email;
  else body.invitee_id = (await api("GET", `users/${enc(login)}`, undefined, `reading the account ${login}`)).id;
  let inv;
  try {
    inv = await api("POST", `orgs/${enc(owner)}/invitations`, body, `inviting ${login ?? email} to ${owner}`);
  } catch (e) {
    // An address that is already a member's account: GitHub refuses the invitation, and there is
    // nothing to send, the person is there (revue finale 5.7; the members it lists carry no address,
    // so the facade could not see it before asking).
    if (e?.status === 422 && /already a part of this organization/i.test(String(e.detail ?? e.message ?? ""))) return { id: null, state: "member" };
    throw e;
  }
  const pending = await all(`orgs/${enc(owner)}/invitations`);
  if (!pending.some((i) => String(i.id) === String(inv?.id))) throw new ProviderError(EXIT.ERROR, `The invitation of ${login ?? email} is not listed on ${owner}: not said sent.`);
  return { id: String(inv.id), state: "invited" };
}

export async function cancelInvitation(owner, id) {
  await api("DELETE", `orgs/${enc(owner)}/invitations/${encodeURIComponent(id)}`, undefined, `canceling invitation ${id} of ${owner}`);
  if ((await all(`orgs/${enc(owner)}/invitations`)).some((i) => String(i.id) === String(id))) throw new ProviderError(EXIT.ERROR, `Invitation ${id} is still pending on ${owner}.`);
  return { canceled: true };
}

export async function removeMember(owner, login) {
  await api("DELETE", `orgs/${enc(owner)}/memberships/${enc(login)}`, undefined, `removing ${login} from ${owner}`);
  if (await maybe("GET", `orgs/${enc(owner)}/memberships/${enc(login)}`, undefined, `reading the membership of ${login}`)) {
    throw new ProviderError(EXIT.ERROR, `${login} is still a member of ${owner}: not said removed.`);
  }
  return { removed: true };
}

export async function setMemberRole(owner, login, role) {
  await api("PUT", `orgs/${enc(owner)}/memberships/${enc(login)}`, { role }, `setting the role of ${login} on ${owner}`);
  const back = await api("GET", `orgs/${enc(owner)}/memberships/${enc(login)}`, undefined, `reading the membership of ${login}`);
  if (back?.role !== role) throw new ProviderError(EXIT.ERROR, `The role of ${login} was not read back ${role} on ${owner}.`);
  return { role };
}

// ── the real barrier, where the plan allows it (rule 8) ──────────────────────
/** Written from GitHub's documentation and never tried on a paid plan (none at hand on
 *  2026-10-06): the Free plan answers 403, said "not supported" with the procedure. Only an
 *  organisation's repository can reserve its default branch to some people (meta.barrier). No
 *  gesture of the harness calls it yet (revue finale 5.4): the person reserves the branch by hand
 *  (the sheet's #barrier), and a gesture that would call it takes the person's word first (rule 8). */
export async function protectBranch(repo, branchName, { mergeBy = "maintainers" } = {}) {
  if (mergeBy !== "maintainers") throw new ProviderError(EXIT.ERROR, `"${mergeBy}": the default branch is reserved to its maintainers or not at all. Nothing was changed.`);
  if ((await accountType(repo.split("/")[0])) !== "Organization") throw unsupported("github", "protectBranch", meta.barrier.procedure);
  const body = {
    required_status_checks: null,
    enforce_admins: false,
    required_pull_request_reviews: { required_approving_review_count: 0 },
    // Nobody listed: only the organisation's owners and the repository's administrators push or merge.
    restrictions: { users: [], teams: [], apps: [] },
    allow_force_pushes: false,
    allow_deletions: false,
  };
  try {
    await api("PUT", `repos/${enc(repo)}/branches/${enc(branchName)}/protection`, body, `protecting ${branchName} of ${repo}`);
  } catch (e) {
    if (e.status === 403) throw unsupported("github", "protectBranch", meta.barrier.procedure);
    throw e;
  }
  const back = await maybe("GET", `repos/${enc(repo)}/branches/${enc(branchName)}/protection`, undefined, `reading the protection of ${branchName}`);
  if (!back?.restrictions) throw new ProviderError(EXIT.ERROR, `${branchName} of ${repo} was not read back reserved to its maintainers.`);
  return { protected: true };
}

export async function artifact(repo, runId, name) {
  const dir = mkdtempSync(join(tmpdir(), "hv-artifact-"));
  try {
    const r = await gh(["run", "download", String(runId), "--repo", repo, "--name", name, "--dir", dir]);
    if (r.code !== 0) {
      if (/no valid artifacts|not found/i.test(`${r.stderr}${r.stdout}`)) return null;
      throw new ProviderError(EXIT.ERROR, `The artifact ${name} of run ${runId} could not be downloaded (${said(r)}).`);
    }
    const file = readdirSync(dir).map((f) => join(dir, f))[0];
    return file ? readFileSync(file) : null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const appInstallationPage = (opts) => sheet.appInstallationPage(opts);

// ── what the plan allows (rule 11) ───────────────────────────────────────────
// GitHub's table of what each plan includes for the private repositories, read on 2026-10-06
// (BILLING): automation minutes a month, and storage for what the runs leave behind.
const FIGURES = Object.freeze({
  User: Object.freeze({ free: { minutes: 2000, storageGb: 0.5 }, pro: { minutes: 3000, storageGb: 1 } }),
  Organization: Object.freeze({ free: { minutes: 2000, storageGb: 0.5 }, team: { minutes: 3000, storageGb: 2 }, enterprise: { minutes: 50000, storageGb: 50 } }),
});
const MINUTES_PER = "month, shared by the account's private repositories (public ones: free)";

/** The account the projects live in and its plan, read at the forge (rule 5): an organisation's
 *  plan shows to its owners, a person's own to that person when the key may read it. `plan` null
 *  when it does not show: never taken for the free one. */
async function planOf() {
  let account = null;
  let type = null;
  let plan = null;
  try {
    account = (await homeAccount()) ?? (await signedInAccount()).login;
    if (!account) return { account: null, accountType: null, plan: null };
    type = await accountType(account);
    if (type === "Organization") {
      plan = (await maybe("GET", `orgs/${enc(account)}`, undefined, `reading the organisation ${account}`))?.plan?.name ?? null;
    } else {
      const me = await maybe("GET", "user", undefined, "who is signed in");
      if (String(me?.login ?? "").toLowerCase() === account.toLowerCase()) plan = me?.plan?.name ?? null;
    }
  } catch (e) {
    // A closed vault, or a key set up nowhere, is an answer of its own (rule 4); a read that
    // failed leaves the plan unknown, never taken for the free one.
    if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED || e?.code === EXIT.NOT_CONFIGURED) throw e;
  }
  return { account, accountType: type, plan: plan ? String(plan).toLowerCase() : null };
}

/** What the account's plan includes, read and dated (rule 11). A plan that does not show is
 *  "unknown", with what every plan includes at least (the free plan's figures). A real barrier
 *  needs an organisation's repository on a paid plan (meta.barrier). */
export async function limits() {
  const { account, accountType: type, plan } = await planOf();
  const figures = plan ? (FIGURES[type] ?? {})[plan] ?? null : null;
  return {
    plan: plan ?? "unknown",
    account,
    accountType: type,
    checked: meta.costs.checked,
    minutes: { included: figures?.minutes ?? null, atLeast: FIGURES.User.free.minutes, per: MINUTES_PER },
    storageGb: figures?.storageGb ?? null,
    people: null,
    barrier: type === "Organization" && plan && plan !== "free" ? meta.barrier.paid : meta.barrier.free,
    sources: [BILLING, "https://github.com/pricing"],
  };
}
