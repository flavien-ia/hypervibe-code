// index.mjs - The Forgejo module of the forge capability (scripts/forge/contract.mjs): the REST API
// v1 of a Forgejo instance, spoken to directly (http.mjs), whichever instance it is: one's own, or
// one an offer hosts.
//
// The instance is a SETTING, never written here: its address comes from the MACHINE's stack manifest
// (`~/.hypervibe/stack.json`: `{"forge": {"provider": "forgejo", "url": "https://..."}}`) or the
// harness's own, else from the vault (item FORGEJO, field `url`). Never from a project's manifest,
// which arrives with a clone: an address written there would receive the key, and
// scripts/stack/resolve.mjs refuses it by name (PROJECT_OPTIONS of scripts/stack/contract.mjs),
// before this module reads anything. Who acts (rule 3) is decided by the harness
// (scripts/forge/credentials.mjs): the person, with the key of their own account that they filed in
// the vault once (field `token`: Forgejo has no command line to sign in with), or the
// organisation's key. The key goes in a header, never in an address. Every list is read page after
// page and a failed page throws (rule 4); every change of an access, a list or a file is read back
// before it is said done (rule 9).
//
// What is particular to Forgejo, and what the module makes of it:
//   - Its automations run only on a RUNNER registered on the instance (forgejo-runner): without
//     one, a run waits for ever. requirements() says it, status() reads the runners it can see,
//     and a run that never started says why.
//   - Its API changes with its major version (one each quarter): a run's jobs and logs from v16, a
//     finished run started again from v17 (sheet.FEATURES). The version is read at the instance,
//     and what it does not offer is "not supported", with its procedure (code 6).
//   - A repository's secrets and variables are its OWNER's (an organisation's owners): a
//     collaborator reads none. A value every collaborator reads is a file of the default branch.
//   - Its API has no gesture that puts one automation to sleep: the harness's automations read a
//     variable of the repository, which the module sets.
//   - The protected branch is the real barrier on every instance (meta.barrier).
//   - An organisation's people are the members of its groups: Forgejo ADDS an account that exists
//     on the instance, and invites no address (the instance's administrator creates the accounts).
//   - A scheduled automation carries its schedule in its file (`on.schedule`): nothing to arm.
// Written from the descriptions of its API and its code (step F1, 07/11/2026; the heavy verbs,
// step F2, the same day) and tried against a stand-in; the real trials come once an instance exists.
//
// Recettes: HYPERVIBE_FORGEJO_STANDIN (a stand-in for an instance, tests/fixtures/
// fake-forgejo.mjs), HYPERVIBE_FORGE_POLL_MS (how often a run is read), HYPERVIBE_FORGE_APPEAR_MS
// (how long a new repository or a run started again is given); `options.readVault`, the vault a
// recette plays.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, ProviderError } from "../../../stack/contract.mjs";
import { getSecret } from "../../../vault/vault.mjs";
import { CI_CONTEXT, PUBLISH_LIST, shippedDigest, untouchedShipped, markShipped, workingDirOf } from "../../contract.mjs";
import { request } from "./http.mjs";
import * as sheet from "./sheet.mjs";
import { filesOf } from "./zip.mjs";

const SETUP = "scripts/forge/providers/forgejo/SETUP.md";
const HERE = dirname(fileURLToPath(import.meta.url));
const ITEM = "FORGEJO";
/** The host the module answers for while no instance is set: a name that no address ever has
 *  (the .invalid domain is reserved, RFC 2606), so that no folder is taken for this forge's. */
const NO_INSTANCE = "forgejo-instance-not-set.invalid";

/** What the module does not carry, each with what the person does by hand, in the words of
 *  Forgejo's pages (step F2, 07/11/2026). */
const LATER = Object.freeze({
  cancelInvitation: `Forgejo keeps no invitation: an account added to one of the organisation's groups is a member at once, and no address is ever invited. To take someone back, remove them from the organisation (remove-member); to bring in someone who has no account yet, the instance's administrator creates it (Site administration, User accounts, Create user account), then the person is added by their login (${SETUP}#people).`,
  appInstallationPage: "No host's application links a Forgejo repository: the host's script deploys from the automations.",
  organisationAutomations: `Not carried by the Forgejo module yet: the four automations of an organisation's project (the deployment with the lock of who may publish, the preview with the branch's copy of the database, the sealed write and read of the site's variables). The sealed read leaves its message as what the run left behind, and the action that uploads it on the other forges (upload-artifact v6, on Node 24) is to try against an instance's own store first. Meanwhile, the organisation's administrator sets the project's variables on the host's own pages, and its deployment runs from the automations of a person's project (${SETUP}#organisation-ci).`,
});

export const meta = Object.freeze({
  capability: "forge",
  provider: "forgejo",
  displayName: "Forgejo",
  /** The instance's host once it is set, the reserved name before. */
  get hosts() {
    return Object.freeze([hostOf(instanceSaid()) ?? NO_INSTANCE]);
  },
  // The organisation's key and account, where the administrator's harness keeps them; the
  // instance's address beside them (`url`), and the person's own key (`token`). No environment
  // name: the module reads none. No shape for a last-resort scan: a Forgejo key is 40 hexadecimal
  // characters, the shape of every commit's name. No page of keys: it is on the instance.
  secret: Object.freeze({ item: ITEM, field: "org_token", accountField: "org_account", urlField: "url", sessionField: "token", accountHelp: "the name of the organisation on the Forgejo instance: what follows the instance's address in the organisation's page (https://forge.example/acme gives acme), never its display name", env: Object.freeze([]), label: "the Forgejo key", shapes: Object.freeze([]) }),
  identities: Object.freeze(["session", "organisation"]),
  // A key's scopes are by category (repository, organization, user...) and reach every repository
  // of its account; "specific repositories" holds no gesture of administration, and a repository's
  // secrets and variables are its owner's. The organisation's key is that of a dedicated account in
  // organisation's Owners (SETUP.md#organisation-key).
  narrowestAccess: "account",
  barrier: Object.freeze({
    free: "protected-branch",
    procedure:
      "On every instance, at no cost, Forgejo protects a branch: in the repository's Settings, Branches, a rule for the default branch, with pushing and merging allowed to listed people or groups only, and approvals required before a merge. The module carries the gesture that reserves pushing and merging to the organisation's Owners (protectBranch), and no command of the harness calls it yet: the person sets the rule. The organisation's collaborators get write access to the repositories opened to them: they push their own branches and open pull requests, and only those the rule lists merge, which publishes. There are no environments: nothing reserves a secret to the protected branch.",
  }),
  ciLayout: Object.freeze({ ...sheet.CI_LAYOUT, files: sheet.WORKFLOWS }),
  manifest: Object.freeze({ kinds: [] }),
  costs: sheet.COSTS,
  // Forgejo Actions as a scheduler (the verbs of the task), and the clock's watch there.
  // Its privacy entry completed with the host the manifest names, like the forge's (step F3).
  scheduler: Object.freeze({
    ...sheet.SCHEDULER,
    get subprocessor() {
      return hostedEntry(sheet.SCHEDULER.subprocessor);
    },
  }),
  watch: sheet.WATCH,
  // The harness asks for a private repository; an instance may force it, and says so when read.
  implicit: Object.freeze({ privateByDefault: "project", secretsMasked: "project" }),
  unsupported: LATER,
  notApplicable: Object.freeze(["inventory", "snapshot", "remove"]),
});

// ── configuration: who acts, on which instance ──────────────────────────────
let credential = () => null;
let identity = "session";
let options = {};
let instanceRead = null;
let versionRead = null;
let sessionKey = null;

export function configure({ credential: c, identity: id, options: o } = {}) {
  credential = typeof c === "function" ? c : () => null;
  identity = id ?? "session";
  options = o ?? {};
  instanceRead = null;
  versionRead = null;
  sessionKey = null;
}

const POLL_MS = () => Number(process.env.HYPERVIBE_FORGE_POLL_MS ?? 5000);
const APPEAR_MS = () => Number(process.env.HYPERVIBE_FORGE_APPEAR_MS ?? 45000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const vault = (field) => (typeof options.readVault === "function" ? options.readVault : getSecret)(ITEM, field);

/** An instance's address: https, a host, maybe a port and a path, no query, no key, no slash at
 *  its end. The key travels in a header: never over plain HTTP. */
const INSTANCE = /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9._~-]+)*$/;
function checkedInstance(value, where) {
  const url = String(value ?? "").trim().replace(/\/+$/, "");
  if (!INSTANCE.test(url)) throw new ProviderError(EXIT.ERROR, `The Forgejo instance's address (${where}) is not one: an https address, with no query and no key in it, such as https://forge.example. Nothing was asked of it.`, { procedure: `${SETUP}#instance` });
  return url;
}
const hostOf = (url) => (url ? new URL(url).hostname.toLowerCase() : null);

/** The address, as the manifest says it, without reading the vault (for meta.hosts). */
function instanceSaid() {
  if (instanceRead) return instanceRead;
  if (options.url !== undefined) {
    try {
      return checkedInstance(options.url, "the stack manifest");
    } catch {
      return null;
    }
  }
  return null;
}

/** Where a vault's answer said nothing (absent), a closed vault said as such (codes 2 and 3). */
function fromVault(field, what, procedure) {
  try {
    const v = vault(field);
    if (v && String(v).trim()) return String(v).trim();
  } catch (e) {
    if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED) throw new ProviderError(e.code, `The vault is closed, and ${what} is kept there. Open the vault, then retry.`);
    if (e?.code !== EXIT.NOT_FOUND && e?.code !== EXIT.FIELD_NOT_FOUND) throw e;
  }
  throw new ProviderError(EXIT.NOT_CONFIGURED, `${what} is not set: neither in the stack manifest nor in the vault (item ${ITEM}, field ${field}). ${procedure} says how.`, { procedure });
}

/** The instance's address: the manifest's, else the vault's; never guessed (rule 5). */
function instance() {
  if (instanceRead) return instanceRead;
  instanceRead = options.url !== undefined ? checkedInstance(options.url, "the stack manifest") : checkedInstance(fromVault("url", "The Forgejo instance's address", `${SETUP}#instance`), "the vault");
  return instanceRead;
}

/** The key of this gesture: the organisation's (the harness's), else the person's own, filed in
 *  the vault (rule 3). */
function key() {
  const org = credential();
  if (org) return org;
  // The organisation acts with its own key, never with the person's filed beside it (rule 3; step
  // F3: the start skill of the administrator's harness reads which one is missing from this procedure).
  if (identity === "organisation") throw new ProviderError(EXIT.NOT_CONFIGURED, `The organisation's Forgejo key is not set: the vault holds none (item ${ITEM}, field ${meta.secret.field}). ${SETUP}#organisation-key says how.`, { procedure: `${SETUP}#organisation-key` });
  sessionKey ??= fromVault("token", "The key of your Forgejo account", `${SETUP}#sign-in`);
  return sessionKey;
}

// ── the API ─────────────────────────────────────────────────────────────────
/** Forgejo's own words in an answer's body ({"message": ...}), on one line. */
function forgejoWords(text) {
  try {
    const m = JSON.parse(String(text ?? ""))?.message;
    return typeof m === "string" && m.trim() ? m.trim() : null;
  } catch {
    return null;
  }
}

function refused(r, what) {
  const words = forgejoWords(r.text) ?? (r.status ? String(r.text ?? "").trim().split("\n")[0] : r.error ?? "no answer");
  if (r.status === 401) return new ProviderError(EXIT.ERROR, `${what}: the instance refused the key (401): it is wrong, revoked or expired. ${SETUP}#sign-in says how to make one.`, { status: 401, detail: words, procedure: `${SETUP}#sign-in` });
  if (r.status === 403 && /scope/i.test(words)) return new ProviderError(EXIT.ERROR, `${what}: the key lacks a scope this needs (${words.slice(0, 200)}). ${SETUP}#sign-in lists the scopes.`, { status: 403, detail: words, procedure: `${SETUP}#sign-in` });
  return new ProviderError(r.status === 404 ? EXIT.NOT_FOUND : EXIT.ERROR, `${what}: the forge answered ${r.status || "with no status"} (${String(words).slice(0, 200)}).`, { status: r.status, detail: String(words).slice(0, 1000) });
}

/** One call of the API, as the identity of this harness. `bare`: a route Forgejo answers without a
 *  key (its version). @returns the answer when it is a success (2xx) */
async function call(method, path, body = undefined, what = `${method} ${path}`, { bare = false } = {}) {
  const r = await request({ method, url: `${instance()}/api/v1/${path}`, token: bare ? null : key(), body });
  if (!(r.status >= 200 && r.status < 300)) throw refused(r, what);
  return r;
}

/** @returns {Promise<any>} the answer's JSON, null for an empty one
 *  @throws ProviderError 4 on the forge's "absent", 1 on anything else (rule 4) */
async function api(method, path, body = undefined, what = `${method} ${path}`, how = {}) {
  const r = await call(method, path, body, what, how);
  const text = r.text.trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new ProviderError(EXIT.ERROR, `${what}: the forge's answer could not be read.`);
  }
}

/** The same, the forge's "absent" given back as null: only after a read that succeeded. */
async function maybe(method, path, body, what) {
  try {
    return await api(method, path, body, what);
  } catch (e) {
    if (e.code === EXIT.NOT_FOUND) return null;
    throw e;
  }
}

const PAGE = 50;
/** Every page of a list (rule 4), `pick` the list in a page: a page that fails throws, a list
 *  longer than `max` pages too, never a shorter list. The list ends at an EMPTY page, never at a
 *  page shorter than the size asked: an instance caps a page at its own maximum (MAX_RESPONSE_ITEMS,
 *  50 unless its administrator lowered it), and a full page of 30 read as "the last one" cut every
 *  list there (review of 19/11/2026). One more request per list is the price. */
async function all(path, { max = 100, pick = (page) => page } = {}) {
  const sep = path.includes("?") ? "&" : "?";
  const items = [];
  for (let n = 1; n <= max; n += 1) {
    const page = pick(await api("GET", `${path}${sep}limit=${PAGE}&page=${n}`, undefined, `reading ${path}`));
    if (!Array.isArray(page)) throw new ProviderError(EXIT.ERROR, `reading ${path}: a page that is no list.`);
    if (!page.length) return items;
    items.push(...page);
  }
  throw new ProviderError(EXIT.ERROR, `reading ${path}: longer than ${max * PAGE} items, not read whole, nothing was done.`);
}

const seg = (s) => encodeURIComponent(String(s));
/** A path of several names (a file, a branch "collab/alice"), each encoded, its slashes kept. */
const segs = (s) => String(s).split("/").map(seg).join("/");
const q = (s) => encodeURIComponent(String(s));
/** A repository is "owner/name": Forgejo nests no account in another (rule 1). */
function R(repo) {
  const parts = String(repo ?? "").split("/");
  if (parts.length !== 2 || parts.some((p) => !NAME.test(p))) throw new ProviderError(EXIT.ERROR, `"${repo}" is not a Forgejo repository's name (owner/name). Nothing was asked of the forge.`);
  return `repos/${seg(parts[0])}/${seg(parts[1])}`;
}
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;

/** The instance's version. Forgejo serves it without a key, unless the instance asks to be signed
 *  in for everything (REQUIRE_SIGNIN_VIEW, seen on the bench, 08/11/2026: 403 without a key): that
 *  refusal is then asked again with the key. Every other failure is said at once. */
async function readVersion() {
  try {
    return await api("GET", "version", undefined, "reading the instance's version", { bare: true });
  } catch (e) {
    if (!(e instanceof ProviderError && (e.status === 401 || e.status === 403))) throw e;
    return api("GET", "version", undefined, "reading the instance's version");
  }
}

/** The major version the instance serves, read once. */
async function major() {
  versionRead ??= readVersion().then((v) => {
    const m = /^v?(\d+)\./.exec(String(v?.version ?? ""));
    if (!m) throw new ProviderError(EXIT.ERROR, `The instance did not say its version (${String(v?.version ?? "nothing").slice(0, 60)}).`);
    return { major: Number(m[1]), version: String(v.version) };
  });
  try {
    return await versionRead;
  } catch (e) {
    versionRead = null;
    throw e;
  }
}

/** What the version does not offer: "not supported", with the procedure (code 6). */
async function needs(feature, what, procedure) {
  const { major: m, version } = await major();
  if (m < sheet.FEATURES[feature]) throw new ProviderError(EXIT.UNSUPPORTED, `The instance serves Forgejo ${version}, whose API ${what} from version ${sheet.FEATURES[feature]} on only. ${procedure}`, { procedure: `${SETUP}#versions` });
}

const view = (r) => ({
  repo: r.full_name,
  defaultBranch: r.default_branch || null,
  private: typeof r.private === "boolean" ? r.private : null,
  url: r.html_url,
  remote: r.clone_url ?? null,
  archived: Boolean(r.archived),
  description: typeof r.description === "string" && r.description ? r.description : null,
});

// ── common verbs ─────────────────────────────────────────────────────────────
/** No command line; the instance's address and a key, in the vault; a runner on the instance. */
export const requirements = () => ({ ...sheet.requirements(), setup: SETUP });

/** The runners this identity sees, those of the instance included, and how many may take a job. */
async function runnersSeen() {
  const home = identity === "organisation" ? await homeAccount() : null;
  const list = await all(home ? `orgs/${seg(home)}/actions/runners?visible=true` : "user/actions/runners?visible=true");
  return { count: list.length, online: list.filter((x) => x?.status && x.status !== "offline").length };
}

export async function status() {
  let me = null;
  let url = null;
  try {
    url = instance();
    me = (await api("GET", "user", undefined, "who is signed in"))?.login ?? null;
  } catch (e) {
    if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED) return { signedIn: false, reason: "vault-closed", detail: e.message };
    if (e?.code === EXIT.NOT_CONFIGURED) return { signedIn: false, reason: "not-configured", detail: e.message, procedure: e.procedure ?? `${SETUP}#sign-in` };
    // Only the instance's refusal says the key is bad: no answer or a server's error says nothing
    // of it (rule 4).
    if (e?.status === 401 || e?.status === 403) return { signedIn: false, reason: identity === "organisation" ? "key-refused" : "not-signed-in", detail: e.message, procedure: `${SETUP}#${identity === "organisation" ? "organisation-key" : "sign-in"}` };
    return { signedIn: false, reason: "unreachable", detail: e?.message ?? String(e) };
  }
  let version = null;
  try {
    version = (await major()).version;
  } catch {
    version = null;
  }
  let runners = null;
  try {
    runners = await runnersSeen();
  } catch {
    runners = null;
  }
  return {
    signedIn: Boolean(me),
    account: me,
    identity: identity === "organisation" ? "organisation" : "session",
    instance: url,
    version,
    runners,
    ...(runners && runners.online === 0 ? { warning: `No runner this account can see takes jobs on ${url}: the automations would wait for ever (${SETUP}#runner).` } : {}),
    ...(runners === null ? { note: `The runners could not be read with this key: whether one takes the automations' jobs is not known (${SETUP}#runner).` } : {}),
    // Whether a repository's automation can run NOW, said in the words every stack reads
    // (19/11/2026): a first deployment that goes through an automation is never started on a
    // forge where nothing would take it. `ready: false`: no runner online; `null`: not readable.
    // `builds`: whether a job can build an image (Docker in the runner's jobs), which no read of
    // the API says: "unverified", with the section that says what to ask of the instance.
    automations: {
      ready: runners === null ? null : runners.online > 0,
      ...(runners && runners.online === 0 ? { reason: `no runner online on ${url}` } : runners === null ? { reason: "the runners could not be read with this key" } : {}),
      builds: "unverified",
      procedure: `${SETUP}#runner`,
    },
  };
}

/** Forgejo counts no minutes: the runs use the instance's runners. Said, never a guess (rule 11). */
export async function quotas() {
  return { available: false, metrics: [], note: "Forgejo counts no automation minutes: its runs use the runners registered on the instance, whose machines are billed by whoever hosts them.", checked: meta.costs.checked };
}

export function rules() {
  return [
    "- The project's code lives on a Forgejo instance. Whatever reaches its default branch is published to production by the deployment's automation: never push there an unfinished change.",
    "- Its automations (.forgejo/workflows) run only on a runner registered on the instance: without one, a run waits for ever.",
    "- A project's secrets, variables, collaborators and automations change through the harness (scripts/forge/forge.mjs), never by hand: every change is read back, and an automation someone edited by hand is kept as it is.",
  ];
}

/** The instance's host, as the stack manifest names it beside the address (`host`: its name, its
 *  postal address, its country, whether it is in the European Union, its privacy page, and how the
 *  data leaves the Union when it does), step F3: never guessed, never taken from the address. What
 *  is missing is said, field by field, and the entry stays to complete (SETUP.md#privacy). */
const HOST_TEXT = Object.freeze(["name", "address", "country", "privacyUrl"]);
function hostNamed() {
  const h = options.host && typeof options.host === "object" ? options.host : null;
  if (!h) return { host: null, missing: [...HOST_TEXT, "isEUResident"] };
  const text = (f) => (typeof h[f] === "string" && h[f].trim() ? h[f].trim() : null);
  const missing = HOST_TEXT.filter((f) => !text(f));
  if (text("privacyUrl") && !/^https:\/\/[^\s]+$/.test(text("privacyUrl"))) missing.push("privacyUrl (an https address)");
  if (typeof h.isEUResident !== "boolean") missing.push("isEUResident");
  if (h.isEUResident === false && !text("transferMechanism")) missing.push("transferMechanism");
  if (missing.length) return { host: null, missing };
  return { host: { name: text("name"), address: text("address"), country: text("country"), isEUResident: h.isEUResident, transferMechanism: h.isEUResident ? null : text("transferMechanism"), privacyUrl: text("privacyUrl") }, missing: [] };
}
/** An entry of this module, completed with the host the manifest names; otherwise left to complete,
 *  which the registry's script refuses (a half-filled legal statement is never published). */
function hostedEntry({ key, entry }) {
  const { host, missing } = hostNamed();
  if (!host) return { key, entry, toComplete: true, missing, procedure: `${SETUP}#privacy` };
  const { toComplete: _left, ...rest } = entry;
  return { key, entry: { ...rest, ...host } };
}

/** The instance's host is the one who keeps the code, the logs and the secrets: one's own machine
 *  or an offer. Who it is depends on the instance: the stack manifest names it (SETUP.md#privacy). */
export async function subprocessor() {
  return hostedEntry({
    key: "forgejo",
    entry: {
      key: "forgejo",
      name: "Hébergeur de l'instance Forgejo (à préciser : l'organisation elle-même, ou l'offre qui l'héberge)",
      address: null,
      country: null,
      purpose: "Hébergement du code du projet et exécution de ses automatismes (déploiement, prévisualisation)",
      dataTypes: ["Code source du projet", "Secrets des automatismes", "Journaux d'exécution des automatismes"],
      retention: "Durée de vie du projet ; artefacts conservés 90 jours et journaux 365 jours par défaut (réglables par l'administrateur de l'instance)",
      legalBasis: "Exécution du contrat (art. 6.1.b RGPD)",
      isEUResident: null,
      transferMechanism: null,
      privacyUrl: null,
      toComplete: true,
      i18n: {
        en: {
          purpose: "Hosting the project's code and running its automations (deployment, preview)",
          dataTypes: ["The project's source code", "The automations' secrets", "Execution logs of the automations"],
          retention: "Lifetime of the project; artifacts kept 90 days and logs 365 days by default (set by the instance's administrator)",
          legalBasis: "Contract performance (Art. 6.1.b GDPR)",
        },
      },
    },
  });
}

// ── session ──────────────────────────────────────────────────────────────────
/** login null: no key filed, or one the instance refuses (rule 3: never a guess). */
export async function signedInAccount() {
  const as = identity === "organisation" ? "organisation" : "session";
  try {
    const me = await api("GET", "user", undefined, "who is signed in");
    return { login: me?.login ?? null, identity: as };
  } catch (e) {
    if (e?.code === EXIT.NOT_CONFIGURED || e?.status === 401) return { login: null, identity: as };
    throw e;
  }
}

/** The organisation's account (the administrator's harness says it, rule 5); null for a person. */
export async function homeAccount() {
  return typeof options.account === "function" ? options.account() : options.account ?? null;
}

// ── repositories ─────────────────────────────────────────────────────────────
export async function repository(repo) {
  return view(await api("GET", R(repo), undefined, `reading ${repo}`));
}

/** Whether an account is an organisation, read at the instance (404 there: a person's). */
const organisationOf = (owner) => maybe("GET", `orgs/${seg(owner)}`, undefined, `reading the organisation ${owner}`);

export async function listRepositories(owner) {
  if (!NAME.test(String(owner ?? ""))) throw new ProviderError(EXIT.ERROR, `"${owner}" is not an account's name on Forgejo.`);
  const org = await organisationOf(owner);
  return (await all(org ? `orgs/${seg(owner)}/repos` : `users/${seg(owner)}/repos`)).map(view);
}

export async function createRepository({ owner, name, private: priv = true, description = "", empty = false }) {
  if (!NAME.test(String(owner ?? "")) || !NAME.test(String(name ?? "")) || /\.(git|wiki)$/i.test(String(name))) {
    throw new ProviderError(EXIT.ERROR, `"${owner}/${name}" is not a Forgejo repository's name (owner/name). Nothing was created.`);
  }
  const home = await homeAccount();
  // Rule 12: with the organisation's key, its repositories are created in its own space.
  if (identity === "organisation" && home && String(owner).toLowerCase() !== String(home).toLowerCase()) {
    throw new ProviderError(EXIT.ERROR, `The organisation's repositories are created in its own space (${home}), not in ${owner}: nothing was created.`);
  }
  const full = `${owner}/${name}`;
  const there = await maybe("GET", R(full), undefined, `reading ${full}`);
  if (there) return { repo: view(there), created: false };
  const body = { name, private: Boolean(priv), description: String(description ?? ""), auto_init: !empty };
  if (await organisationOf(owner)) await api("POST", `orgs/${seg(owner)}/repos`, body, `creating ${full}`);
  else {
    const me = (await signedInAccount()).login;
    if (!me || me.toLowerCase() !== String(owner).toLowerCase()) throw new ProviderError(EXIT.NOT_FOUND, `The instance knows no organisation ${owner}, and ${owner} is not this account (${me ?? "none"}): nothing was created.`);
    await api("POST", "user/repos", body, `creating ${full}`);
  }
  const deadline = Date.now() + APPEAR_MS();
  for (;;) {
    const shown = await maybe("GET", R(full), undefined, `reading ${full}`);
    if (shown) return { repo: view(shown), created: true };
    if (Date.now() >= deadline) throw new ProviderError(EXIT.ERROR, `${full} was accepted and never shown: it is not said created. Look at the owner's repositories.`);
    await sleep(Math.min(2000, APPEAR_MS()));
  }
}

export async function archiveRepository(repo) {
  await api("PATCH", R(repo), { archived: true }, `archiving ${repo}`);
  if (!(await repository(repo)).archived) throw new ProviderError(EXIT.ERROR, `${repo} was not read back archived.`);
  return { archived: true };
}

// ── files, without a clone ───────────────────────────────────────────────────
/** A file on a branch (the default one unless `ref` says). `sha`: the file's own (its blob), what
 *  Forgejo asks of whoever replaces or removes it. A folder at that path is no file. */
export async function readFile(repo, path, { ref } = {}) {
  const f = await maybe("GET", `${R(repo)}/contents/${segs(path)}${ref ? `?ref=${q(ref)}` : ""}`, undefined, `reading ${path} of ${repo}`);
  if (!f || Array.isArray(f) || f.type !== "file") return null;
  return { content: Buffer.from(String(f.content ?? "").replace(/\s+/g, ""), "base64").toString("utf8"), sha: f.sha };
}

/** Created when absent; replaced only by whoever names the file it replaces (`sha`). */
export async function putFile(repo, path, content, { message, sha = null, branch } = {}) {
  if (!String(message ?? "").trim()) throw new ProviderError(EXIT.ERROR, `Writing ${path}: a commit message is required.`);
  const on = branch ?? (await repository(repo)).defaultBranch;
  if (!on) throw new ProviderError(EXIT.ERROR, `${repo} has no default branch yet: ${path} was not written.`);
  const body = { content: Buffer.from(String(content), "utf8").toString("base64"), message, branch: on, ...(sha ? { sha } : {}) };
  await api(sha ? "PUT" : "POST", `${R(repo)}/contents/${segs(path)}`, body, `writing ${path} of ${repo}`);
  const back = await readFile(repo, path, { ref: on });
  if (back?.content !== String(content)) throw new ProviderError(EXIT.ERROR, `${path} was accepted and not read back as written on ${repo}.`);
  return { sha: back.sha };
}

export async function removeFile(repo, path, { message, sha, branch } = {}) {
  const on = branch ?? (await repository(repo)).defaultBranch;
  const there = sha ?? (await readFile(repo, path, { ref: on }))?.sha;
  if (!there) return { removed: false };
  await api("DELETE", `${R(repo)}/contents/${segs(path)}`, { sha: there, message: message ?? `Remove ${path}`, branch: on }, `removing ${path} of ${repo}`);
  if (await readFile(repo, path, { ref: on })) throw new ProviderError(EXIT.ERROR, `${path} is still on ${repo}: not said removed.`);
  return { removed: true };
}

// ── branches and tags (rule 7) ───────────────────────────────────────────────
export async function branch(repo, name) {
  const b = await maybe("GET", `${R(repo)}/branches/${segs(name)}`, undefined, `reading the branch ${name} of ${repo}`);
  return b ? { sha: b.commit?.id } : null;
}

export async function createBranch(repo, name, { from } = {}) {
  const base = from ?? (await repository(repo)).defaultBranch;
  if (!(await branch(repo, base))) throw new ProviderError(EXIT.NOT_FOUND, `No branch ${base} in ${repo}: ${name} was not created.`);
  const there = await branch(repo, name);
  if (there) return { sha: there.sha, created: false };
  await api("POST", `${R(repo)}/branches`, { new_branch_name: name, old_branch_name: base }, `creating the branch ${name} of ${repo}`);
  const back = await branch(repo, name);
  if (!back) throw new ProviderError(EXIT.ERROR, `The branch ${name} was accepted and never shown on ${repo}.`);
  return { sha: back.sha, created: true };
}

/** What `head` holds that `base` does not, and the other way round. An answer without its count
 *  is unknown, never "nothing ahead" (rule 4). */
export async function compareBranches(repo, base, head) {
  const one = async (from, to) => {
    const c = await api("GET", `${R(repo)}/compare/${segs(from)}...${segs(to)}`, undefined, `comparing ${to} with ${from} on ${repo}`);
    if (!Number.isInteger(c?.total_commits)) throw new ProviderError(EXIT.ERROR, `Comparing ${to} with ${from} on ${repo}: the forge's answer says no count of commits.`);
    return c.total_commits;
  };
  return { ahead: await one(base, head), behind: await one(head, base) };
}

export async function tag(repo, name, sha) {
  const read = () => maybe("GET", `${R(repo)}/tags/${segs(name)}`, undefined, `reading the tag ${name}`);
  if (!(await read())) await api("POST", `${R(repo)}/tags`, { tag_name: name, target: sha }, `setting the tag ${name} on ${repo}`);
  const back = await read();
  if (back?.commit?.sha !== sha) throw new ProviderError(EXIT.ERROR, `The tag ${name} was not read back at ${String(sha).slice(0, 7)} on ${repo}: the work is not kept.`);
  return { sha };
}

export async function deleteBranch(repo, name, { keptAs = null } = {}) {
  const main = (await repository(repo)).defaultBranch;
  if (name === main) throw new ProviderError(EXIT.ERROR, `${name} is the default branch of ${repo}: never deleted.`);
  const at = await branch(repo, name);
  if (!at) return { deleted: false };
  const { ahead } = await compareBranches(repo, main, name);
  if (ahead > 0) {
    const kept = keptAs ? await maybe("GET", `${R(repo)}/tags/${segs(keptAs)}`, undefined, `reading the tag ${keptAs}`) : null;
    if (kept?.commit?.sha !== at.sha) throw new ProviderError(EXIT.ERROR, `${name} holds ${ahead} commit(s) ${main} does not, kept under no tag read back at its last commit (rule 7): not deleted.`);
  }
  await api("DELETE", `${R(repo)}/branches/${segs(name)}`, undefined, `deleting the branch ${name} of ${repo}`);
  if (await branch(repo, name)) throw new ProviderError(EXIT.ERROR, `The branch ${name} is still on ${repo}: not said deleted.`);
  return { deleted: true };
}

export async function branches(repo) {
  return (await all(`${R(repo)}/branches`)).map((b) => ({ name: b.name, sha: b.commit?.id ?? null }));
}

/** `login`: the account Forgejo ties the commit to (by its address), null when it ties none,
 *  never guessed from the name written in it (rule 5). */
export async function commits(repo, { ref, limit = 20 } = {}) {
  if (!ref) throw new ProviderError(EXIT.ERROR, "commits: the branch is named (rule 5), never assumed.");
  const n = Math.min(Math.max(Math.trunc(Number(limit)) || 1, 1), 100);
  if (!(await branch(repo, ref))) throw new ProviderError(EXIT.NOT_FOUND, `${repo} has no branch ${ref}.`);
  const list = [];
  for (let page = 1; list.length < n; page += 1) {
    const got = await api("GET", `${R(repo)}/commits?sha=${q(ref)}&stat=false&verification=false&files=false&limit=${PAGE}&page=${page}`, undefined, `reading the commits of ${ref} on ${repo}`);
    if (!Array.isArray(got)) throw new ProviderError(EXIT.ERROR, `Reading the commits of ${ref} on ${repo}: the forge's answer is no list.`);
    list.push(...got);
    // An empty page ends the list, never a short one (see all()).
    if (!got.length) break;
  }
  return list.slice(0, n).map((c) => ({ sha: c.sha, login: c.author?.login || null, author: c.commit?.author?.name ?? null, date: c.commit?.author?.date ?? c.created ?? null, message: String(c.commit?.message ?? "") }));
}

// ── merge requests (Forgejo's pull requests) ─────────────────────────────────
const sameRepo = (p) => p?.head?.repo_id === undefined || p.head.repo_id === p.base?.repo_id;
const requestOf = (p) => ({ id: String(p.number), url: p.html_url, state: p.merged ? "merged" : p.state });

export async function openMergeRequest(repo, { head, base, title, body = "" }) {
  const into = base ?? (await repository(repo)).defaultBranch;
  const p = await api("POST", `${R(repo)}/pulls`, { head, base: into, title, body }, `opening a pull request of ${head} on ${repo}`);
  if (!p?.number) throw new ProviderError(EXIT.ERROR, `The pull request of ${head} on ${repo}: the forge gave no number.`);
  return { id: String(p.number), url: p.html_url };
}

/** The open request of a branch of the repository itself (never one from a fork that bears the
 *  same branch's name), into `base` when it is given. */
export async function findMergeRequest(repo, { head, base } = {}) {
  const list = await all(`${R(repo)}/pulls?state=open${base ? `&base=${q(base)}` : ""}`);
  const p = list.find((x) => x && x.head?.ref === head && sameRepo(x) && (!base || x.base?.ref === base));
  return p ? requestOf(p) : null;
}

export async function mergeRequests(repo, { base } = {}) {
  const list = (await all(`${R(repo)}/pulls?state=open${base ? `&base=${q(base)}` : ""}`)).filter(Boolean);
  return list.filter((p) => !base || p.base?.ref === base).map((p) => ({ id: String(p.number), url: p.html_url, title: String(p.title ?? ""), author: p.user?.login ?? null, head: p.head?.ref ?? null, base: p.base?.ref ?? null }));
}

/** Merged at the commit it was read at (`head_commit_id`), never one pushed in between; the merge
 *  commit read back: the deployment of THAT commit is what follows (rule 6). */
// The merge commit's message is written here, never the branch's own messages gathered (bench of
// 08/11/2026: a "[skip ci]" in one commit of the branch reached the default branch with the squash,
// and the forge started no automation, so the publication was never deployed).
const MERGE_NOTE = "Published through the harness.";
const unskipped = (text) => String(text ?? "").replace(/\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]|\*\*\*NO_CI\*\*\*/gi, "").replace(/\s+/g, " ").trim();

export async function mergeMergeRequest(repo, id, { method = "squash" } = {}) {
  const path = `${R(repo)}/pulls/${seg(id)}`;
  const p = await api("GET", path, undefined, `reading the pull request ${id} of ${repo}`);
  if (p?.state !== "open" || p.merged) throw new ProviderError(EXIT.ERROR, `The pull request ${id} of ${repo} is ${p?.merged ? "merged" : p?.state ?? "unknown"}: nothing was merged.`);
  await api("POST", `${path}/merge`, { Do: method === "squash" ? "squash" : "merge", head_commit_id: p.head?.sha, MergeTitleField: `${unskipped(p.title) || "Publication"} (#${id})`, MergeMessageField: MERGE_NOTE }, `merging the pull request ${id} of ${repo}`);
  const back = await api("GET", path, undefined, `reading the pull request ${id} of ${repo}`);
  if (!back?.merged) throw new ProviderError(EXIT.ERROR, `The pull request ${id} of ${repo} was not read back merged.`);
  if (!back.merge_commit_sha) throw new ProviderError(EXIT.ERROR, `The pull request ${id} of ${repo}: the forge gave no merge commit.`);
  return { sha: back.merge_commit_sha };
}

// ── secrets and variables (rule 2) ───────────────────────────────────────────
// A repository's own, its owner's alone at Forgejo. A secret's value travels in the request's body,
// in clear over HTTPS (Forgejo seals nothing on the client), and never comes back: a list gives
// names only. A variable is read back.
const VALUE_NAME = /^[A-Z_][A-Z0-9_]*$/;
function named(name, what) {
  if (!VALUE_NAME.test(String(name)) || /^(FORGEJO|GITEA)_/.test(String(name))) throw new ProviderError(EXIT.ERROR, `"${name}" is not the name of ${what} at Forgejo (capitals, digits and "_", never one of its own prefixes). Nothing was read nor written.`);
  return String(name);
}

export async function secretNames(repo) {
  return new Set((await all(`${R(repo)}/actions/secrets`)).map((s) => s.name));
}

export async function setSecret(repo, name, value) {
  named(name, "a secret");
  if (!String(value ?? "").trim()) throw new ProviderError(EXIT.ERROR, `${name} would be set to an empty value on ${repo}: nothing was written.`);
  await api("PUT", `${R(repo)}/actions/secrets/${seg(name)}`, { data: String(value) }, `setting ${name} on ${repo}`);
  if (!(await secretNames(repo)).has(name)) throw new ProviderError(EXIT.ERROR, `${name} was accepted and is not listed as a secret of ${repo}.`);
}

export async function deleteSecret(repo, name) {
  named(name, "a secret");
  if (!(await secretNames(repo)).has(name)) return;
  await maybe("DELETE", `${R(repo)}/actions/secrets/${seg(name)}`, undefined, `removing ${name} from ${repo}`);
  if ((await secretNames(repo)).has(name)) throw new ProviderError(EXIT.ERROR, `${name} is still on ${repo}: not said removed.`);
}

const variableAt = (repo, name) => maybe("GET", `${R(repo)}/actions/variables/${seg(named(name, "a variable"))}`, undefined, `reading the variable ${name} of ${repo}`);

export async function readVariable(repo, name) {
  const v = await variableAt(repo, name);
  return v ? { exists: true, value: String(v.data ?? "") } : { exists: false };
}

export async function setVariable(repo, name, value) {
  const now = await variableAt(repo, name);
  if (now) await api("PUT", `${R(repo)}/actions/variables/${seg(name)}`, { name, value: String(value) }, `writing the variable ${name} of ${repo}`);
  else await api("POST", `${R(repo)}/actions/variables/${seg(name)}`, { value: String(value) }, `writing the variable ${name} of ${repo}`);
  const back = await readVariable(repo, name);
  if (!back.exists || back.value !== String(value)) throw new ProviderError(EXIT.ERROR, `The variable ${name} was not read back as written on ${repo}.`);
}

export async function deleteVariable(repo, name) {
  if (!(await variableAt(repo, name))) return;
  await maybe("DELETE", `${R(repo)}/actions/variables/${seg(name)}`, undefined, `removing the variable ${name} of ${repo}`);
  if (await variableAt(repo, name)) throw new ProviderError(EXIT.ERROR, `The variable ${name} is still on ${repo}.`);
}

// ── a value every collaborator reads ─────────────────────────────────────────
// A collaborator reads no variable of the repository: a value the administrator posts for every
// collaborator (the transport's public key) is a file of the default branch (sheet.SHARED), which
// every collaborator reads and the barrier reserves to those who may publish. Posting it starts no
// automation (sheet.SKIP).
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
  await putFile(repo, path, `${text}\n`, { message: `${name}, posted for every collaborator of the repository ${sheet.SKIP}`, sha: there?.sha ?? null });
  return { changed: true };
}

// ── who may publish (rule 8) ─────────────────────────────────────────────────
const listOf = (v) => (v.exists ? v.value.split(",").map((s) => s.trim()).filter(Boolean) : []);

export async function publishers(repo) {
  return listOf(await readVariable(repo, PUBLISH_LIST));
}

async function changePublishers(repo, login, grant) {
  const now = await publishers(repo);
  if (now.includes(login) === grant) return { changed: false, publishers: now };
  const next = grant ? [...now, login] : now.filter((l) => l !== login);
  if (next.length) await setVariable(repo, PUBLISH_LIST, next.join(","));
  else await deleteVariable(repo, PUBLISH_LIST);
  const back = await publishers(repo);
  if (back.includes(login) !== grant) throw new ProviderError(EXIT.ERROR, `The list of who may publish ${repo} was not read back changed.`);
  return { changed: true, publishers: back };
}

export const grantPublish = (repo, login) => changePublishers(repo, login, true);
export const revokePublish = (repo, login) => changePublishers(repo, login, false);

/** Forgejo's own barrier first (rule 8): the default branch, read as the signed-in account, says
 *  whether it may push or merge there; one that may do neither publishes nothing, whatever the
 *  list says (which a collaborator cannot read: a variable, its owner's). Then the list;
 *  unreadable, it says neither yes nor no. */
export async function mayPublish(repo, { login } = {}) {
  let me = null;
  try {
    me = (await signedInAccount()).login;
  } catch {
    me = null;
  }
  const who = login ?? me;
  if (!who) return { may: null, login: null };
  if (me && who.toLowerCase() === me.toLowerCase()) {
    try {
      const main = (await repository(repo)).defaultBranch;
      const b = await api("GET", `${R(repo)}/branches/${segs(main)}`, undefined, `reading the branch ${main} of ${repo}`);
      if (b?.user_can_push === false && b?.user_can_merge === false) return { may: false, login: who };
    } catch {
      // the branch could not be read: the list decides, or nothing does
    }
  }
  try {
    return { may: (await publishers(repo)).includes(who), login: who };
  } catch {
    return { may: null, login: who };
  }
}

// ── automations (rules 6 and 10) ─────────────────────────────────────────────
const fileOf = (w) => String(w).split("@")[0].split("/").pop();
const WORKFLOW_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.ya?ml$/;
function workflowFile(file) {
  const name = fileOf(file);
  if (!WORKFLOW_FILE.test(name)) throw new ProviderError(EXIT.ERROR, `"${file}" names no automation's file. Nothing was started.`);
  return name;
}
const done = (status) => Object.hasOwn(sheet.RUN_END, String(status));

/** Written with the harness's mark (the caller marks it); a copy someone edited is theirs. Forgejo
 *  reads every file of its folder: no root file includes them. */
export async function writeAutomation(repo, path, content, { message, before = [], replace = false } = {}) {
  const there = await readFile(repo, path);
  if (there && there.content === String(content)) return { written: false };
  const untouched = there && (untouchedShipped(there.content) || before.includes(shippedDigest(there.content)));
  if (there && !untouched && !replace) return { written: false, kept: "edited" };
  await putFile(repo, path, content, { message: message ?? `Update ${fileOf(path)} (harness)`, sha: there?.sha ?? null });
  return { written: true };
}

const runPath = (repo, id) => `${R(repo)}/actions/runs/${seg(id)}`;
const jobsOf = (repo, id) => api("GET", `${runPath(repo, id)}/jobs`, undefined, `reading the jobs of the run ${id} of ${repo}`).then((list) => {
  if (!Array.isArray(list)) throw new ProviderError(EXIT.ERROR, `Reading the jobs of the run ${id} of ${repo}: the forge's answer is no list.`);
  return list;
});
const logOf = (repo, job) => call("GET", `${R(repo)}/actions/jobs/${seg(job.id)}/logs`, undefined, `reading the log of the job ${job.name} of ${repo}`).then((r) => r.text);

/** The lines a job printed, without the time Forgejo writes before each. */
const linesOf = (text) => String(text ?? "").split(/\r\n|\n|\r/).map((l) => l.replace(sheet.STAMP, ""));
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const valueAfter = (line, name) => new RegExp(`(?:^|\\s)${escape(name)} (.+)$`).exec(line)?.[1]?.trim() ?? null;

/** Every job's log of a run, read whole: a log that cannot be read throws (rule 4). */
async function logsOf(repo, id) {
  await needs("logs", "gives a run's jobs and their logs", "Read them on the run's page.");
  const out = [];
  for (const j of await jobsOf(repo, id)) out.push({ job: j, lines: linesOf(await logOf(repo, j)) });
  return out;
}

/** Why a run failed, in its own words (its last HV-ERROR line), else the job that failed. Best
 *  effort: an instance that gives no logs, or a log that cannot be read, leaves the state alone. */
async function reasonOf(repo, run) {
  if (run.status === "skipped") return `Forgejo skipped every job of it: the automation is paused (its variable ${sheet.pausedVariable(fileOf(run.workflow_id ?? ""))}), or none of its jobs takes this run`;
  try {
    let reason = null;
    let failed = null;
    for (const { job, lines } of await logsOf(repo, run.id)) {
      if (job.status === "failure") failed = job.name;
      for (const line of lines) reason = valueAfter(line, sheet.MARKERS.error) ?? reason;
    }
    return reason ?? (failed ? `${failed}: failed` : null);
  } catch {
    return null;
  }
}

/** What a run said for the harness to read (HV-NOTICE lines), never a value. Where the version
 *  gives no log, none is read (and none is said). */
async function notesOf(repo, run) {
  if ((await major()).major < sheet.FEATURES.logs) return {};
  const notes = {};
  for (const { lines } of await logsOf(repo, run.id)) {
    for (const line of lines) {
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

async function endOf(repo, run) {
  const state = sheet.RUN_END[run.status] ?? "failed";
  const out = { state, id: String(run.id), url: run.html_url ?? null, sha: run.commit_sha ?? null };
  if (state !== "success") {
    const why = await reasonOf(repo, run);
    if (why) out.reason = why;
  } else {
    const notes = await notesOf(repo, run);
    if (Object.keys(notes).length) out.notes = notes;
  }
  return out;
}

/** THIS run (rule 6): Forgejo gives back the identifier of the run a dispatch started when asked
 *  (`return_run_info`, v15 to v17). */
export async function runAutomation(repo, file, { ref, inputs = {} } = {}) {
  const name = workflowFile(file);
  const on = ref ?? (await repository(repo)).defaultBranch;
  const given = Object.fromEntries(Object.entries(inputs ?? {}).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  let r;
  try {
    r = await api("POST", `${R(repo)}/actions/workflows/${seg(name)}/dispatches`, { ref: on, inputs: given, return_run_info: true }, `starting ${name} on ${repo}`);
  } catch (e) {
    if (e?.code === EXIT.NOT_FOUND) throw new ProviderError(EXIT.NOT_FOUND, `${name} is not an automation of ${repo} on ${on}, or it takes no start by hand (workflow_dispatch): nothing was started.`, { status: 404 });
    throw e;
  }
  if (!r?.id) throw new ProviderError(EXIT.ERROR, `${name} was started on ${repo}, and the forge did not say which run: it is not followed blind (rule 6). Look at the repository's Actions tab.`);
  const run = await maybe("GET", runPath(repo, r.id), undefined, `reading the run ${r.id} of ${repo}`);
  return { id: String(r.id), state: sheet.RUN_STATE[run?.status] ?? "queued", url: run?.html_url ?? null, ...(run?.commit_sha ? { sha: run.commit_sha } : {}) };
}

/** Why a run that never ended may not have started: no runner took it. */
const waiting = (run, seconds) => (["waiting", "blocked", "unknown"].includes(String(run.status)) ? `still ${run.status} after ${seconds} s: no runner of the instance took it (${SETUP}#runner)` : `still ${run.status} after ${seconds} s`);

/** THIS run, followed to its end (rule 6). */
export async function waitRun(repo, id, { timeoutSeconds = 900 } = {}) {
  const deadline = Date.now() + timeoutSeconds * 1000;
  for (;;) {
    const run = await api("GET", runPath(repo, id), undefined, `reading the run ${id} of ${repo}`);
    if (done(run.status)) return endOf(repo, run);
    if (Date.now() >= deadline) return { state: "timeout", id: String(id), url: run.html_url ?? null, sha: run.commit_sha ?? null, reason: waiting(run, timeoutSeconds) };
    await sleep(POLL_MS());
  }
}

/** THE deployment of a commit: the run of THAT automation (deploy.yml, or preview.yml) for THAT
 *  commit, the commit and the file checked here too: a forge that ignored a filter would hand
 *  another commit's run (rule 6). */
export async function waitDeployment(repo, { sha, environment = "production", timeoutSeconds = 900 } = {}) {
  if (!sha) throw new ProviderError(EXIT.ERROR, "THIS deployment: its commit (rule 6), never the latest run.");
  const file = environment === "production" ? sheet.WORKFLOWS.production : sheet.WORKFLOWS.preview;
  const deadline = Date.now() + timeoutSeconds * 1000;
  for (;;) {
    const list = await api("GET", `${R(repo)}/actions/runs?head_sha=${q(sha)}&workflow_id=${q(file)}&limit=${PAGE}`, undefined, `reading the runs of ${file} for ${sha.slice(0, 7)} on ${repo}`);
    const runs = Array.isArray(list?.workflow_runs) ? list.workflow_runs : [];
    const mine = runs.filter((x) => x.commit_sha === sha && fileOf(x.workflow_id ?? "") === file).sort((a, b) => Number(b.id) - Number(a.id))[0];
    if (mine && done(mine.status)) return endOf(repo, mine);
    if (Date.now() >= deadline) {
      if (mine) return { state: "timeout", id: String(mine.id), url: mine.html_url ?? null, sha, reason: waiting(mine, timeoutSeconds) };
      const known = await readFile(repo, `${sheet.CI_LAYOUT.workflows}/${file}`, { ref: sha });
      return { state: "timeout", sha, reason: known ? `no run of ${file} appeared for ${sha.slice(0, 7)} in ${timeoutSeconds} s` : `${file} is not an automation of ${repo} at ${sha.slice(0, 7)}: nothing deploys this commit` };
    }
    await sleep(POLL_MS());
  }
}

/** THIS run again (rule 6), from v17: Forgejo starts a finished run's jobs again in the SAME run,
 *  and numbers no attempt of a run (only of its jobs). The run is given back once it shows the new
 *  start: read right after the gesture, it can still show the end that was started again. */
export async function rerun(repo, id) {
  await needs("rerun", "starts a finished run again", `Start it again from the run's page (${SETUP}#versions).`);
  const before = await api("GET", runPath(repo, id), undefined, `reading the run ${id} of ${repo}`);
  if (!done(before.status)) throw new ProviderError(EXIT.ERROR, `The run ${id} of ${repo} is still ${before.status}: only a finished run is started again.`);
  await api("POST", `${runPath(repo, id)}/rerun`, undefined, `starting the run ${id} of ${repo} again`);
  const deadline = Date.now() + APPEAR_MS();
  for (;;) {
    const now = await api("GET", runPath(repo, id), undefined, `reading the run ${id} of ${repo}`);
    if (!done(now.status) || now.stopped !== before.stopped) return { id: String(id), state: sheet.RUN_STATE[now.status] ?? "queued" };
    if (Date.now() >= deadline) throw new ProviderError(EXIT.ERROR, `The new start of the run ${id} of ${repo} was accepted and never shown: it is not said started. Look at the run's page.`);
    await sleep(Math.min(2000, POLL_MS()));
  }
}

/** The end of a run already finished; `markers`, the first value of each in its logs (from v16:
 *  before, no log can be read, and that is said, never "it printed nothing", rule 4). */
export async function runResult(repo, id, { markers = [] } = {}) {
  const run = await api("GET", runPath(repo, id), undefined, `reading the run ${id} of ${repo}`);
  if (!done(run.status)) throw new ProviderError(EXIT.ERROR, `The run ${id} of ${repo} is still ${run.status}: it has no result yet (waitRun follows it).`);
  const end = await endOf(repo, run);
  if (!markers.length) return end;
  const found = {};
  for (const { lines } of await logsOf(repo, run.id)) {
    for (const line of lines) {
      for (const name of markers) {
        if (found[name] !== undefined) continue;
        const v = valueAfter(line, name);
        if (v !== null) found[name] = v;
      }
    }
  }
  return { ...end, markers: found };
}

/** Whether an automation's text reads its pause variable: only then does the variable pause it
 *  (Forgejo's API has no gesture that pauses one workflow). */
const readsPause = (text, file) => String(text ?? "").includes(`vars.${sheet.pausedVariable(file)} != '1'`);

/** An automation's file on the default branch, which must read its pause variable: a file that
 *  does not (one a person wrote) cannot be paused by the harness, and is said so before anything
 *  changes. Absent: 4. */
async function pausable(repo, file) {
  const name = workflowFile(file);
  const f = await readFile(repo, `${sheet.CI_LAYOUT.workflows}/${name}`);
  if (!f) throw new ProviderError(EXIT.NOT_FOUND, `${name} is not an automation of ${repo}.`);
  if (!readsPause(f.content, name)) throw new ProviderError(EXIT.UNSUPPORTED, `${name} on ${repo} does not read its pause (the variable ${sheet.pausedVariable(name)}), and Forgejo has no gesture that pauses one automation: the harness cannot pause it. Nothing was changed. By hand: add to each of its jobs the condition the harness's automations carry (if: \${{ vars.${sheet.pausedVariable(name)} != '1' }}), or remove the file.`, { procedure: `${SETUP}#pause` });
  return name;
}

/** The pause variable set or removed, then read: what Forgejo shows, never the request echoed
 *  (rule 9). */
async function pauseTo(repo, name, enabled) {
  const paused = sheet.pausedVariable(name);
  const now = await variableAt(repo, paused);
  if (enabled && now) await maybe("DELETE", `${R(repo)}/actions/variables/${seg(paused)}`, undefined, `waking ${name} on ${repo}`);
  if (!enabled && now) await api("PUT", `${R(repo)}/actions/variables/${seg(paused)}`, { name: paused, value: "1" }, `pausing ${name} on ${repo}`);
  if (!enabled && !now) await api("POST", `${R(repo)}/actions/variables/${seg(paused)}`, { value: "1" }, `pausing ${name} on ${repo}`);
  const back = await readVariable(repo, paused);
  return { enabled: !(back.exists && back.value === "1") };
}

/** An automation put to sleep, or woken: a variable of the repository its jobs read
 *  (sheet.pausedVariable), read back. An automation the repository does not carry is absent; one
 *  whose file does not read the variable is not paused by the harness (code 6). */
export async function setAutomationEnabled(repo, file, enabled) {
  const name = await pausable(repo, file);
  const { enabled: now } = await pauseTo(repo, name, Boolean(enabled));
  if (now !== Boolean(enabled)) throw new ProviderError(EXIT.ERROR, `${name} was not read back ${enabled ? "enabled" : "disabled"} on ${repo}.`);
  return { enabled: now };
}

// ── the side of the continuous integration ───────────────────────────────────
export const ciFiles = () => [{ path: CI_CONTEXT, content: readFileSync(join(HERE, "ci-context.mjs"), "utf8") }];

/** The automations that deploy a person's project through the host's script. `branch`: the
 *  default branch, as Forgejo says it (rule 5). Each starts with the harness's mark. */
export function deployAutomations({ branch: main } = {}) {
  if (!/^[A-Za-z0-9._/-]+$/.test(String(main ?? ""))) throw new ProviderError(EXIT.ERROR, "The automations publish from the repository's default branch, read at the forge: none was given. Nothing was written.");
  return [sheet.WORKFLOWS.production, sheet.WORKFLOWS.preview].map((path) => ({
    path,
    content: markShipped(readFileSync(join(HERE, "workflows", path), "utf8").split("{{DEFAULT_BRANCH}}").join(main).split("{{PAUSED}}").join(sheet.pausedVariable(path)).split("{{RUNS_ON}}").join(sheet.RUNS_ON)),
  }));
}

/** Forgejo runs every workflow of its folder: no root file includes them. */
export const ciRoot = () => null;

// ── access (rule 9) ──────────────────────────────────────────────────────────
/** The rights a collaborator is given on a repository, in Forgejo's words. */
const ROLES = Object.freeze(["read", "write", "admin"]);
const PUSHES = new Set(["write", "admin", "owner"]);

export async function roles() {
  return [...ROLES];
}

const rightOf = (repo, login) => maybe("GET", `${R(repo)}/collaborators/${seg(login)}/permission`, undefined, `reading the right of ${login} on ${repo}`);

/** The repository's collaborators, every page: Forgejo adds an account at once (no invitation is
 *  pending); the right of each read one by one (rule 9). */
export async function collaborators(repo) {
  const out = [];
  for (const u of await all(`${R(repo)}/collaborators`)) {
    const p = await rightOf(repo, u.login);
    if (!p) throw new ProviderError(EXIT.ERROR, `The right of ${u.login} on ${repo} could not be read: the list is not given half read.`);
    out.push({ login: u.login, role: String(p.permission), pending: false, push: PUSHES.has(String(p.permission)) });
  }
  return out;
}

/** Whether an account is a collaborator of the repository: Forgejo's check answers 204 for one,
 *  404 for anyone else; any other answer is unknown, and throws (rule 4). */
async function isCollaborator(repo, login) {
  const r = await request({ method: "GET", url: `${instance()}/api/v1/${R(repo)}/collaborators/${seg(login)}`, token: key() });
  if (r.status === 404) return false;
  if (r.status >= 200 && r.status < 300) return true;
  throw refused(r, `reading ${login} on ${repo}`);
}

export async function addCollaborator(repo, login, { role = "write" } = {}) {
  if (!ROLES.includes(role)) throw new ProviderError(EXIT.ERROR, `Forgejo gives a collaborator ${ROLES.join(", ")}, not "${role}": nothing was changed.`);
  await api("PUT", `${R(repo)}/collaborators/${seg(login)}`, { permission: role }, `adding ${login} to ${repo}`);
  const back = await isCollaborator(repo, login);
  const right = await rightOf(repo, login);
  if (!back || String(right?.permission) !== role) throw new ProviderError(EXIT.ERROR, `${login} was not read back as a collaborator of ${repo} with the right ${role}.`);
  return { state: "added" };
}

export async function removeCollaborator(repo, login) {
  await maybe("DELETE", `${R(repo)}/collaborators/${seg(login)}`, undefined, `removing ${login} from ${repo}`);
  // "Removed" only once the check says the account is no collaborator any more.
  if (await isCollaborator(repo, login)) throw new ProviderError(EXIT.ERROR, `${login} is still a collaborator of ${repo}: not said removed.`);
  return { state: "removed" };
}

// ── the organisation's people (rule 9), step F2 ──────────────────────────────
// Forgejo keeps an organisation's people in its groups ("teams" in its API): its Owners are the
// group whose right is "owner", and a member who is not an administrator is put in the harness's
// own group (sheet.MEMBERS). Forgejo ADDS an account that exists on the instance and invites no
// address; nothing is ever pending.
const low = (s) => String(s ?? "").toLowerCase();
const PEOPLE = `${SETUP}#people`;

function orgName(owner) {
  if (!NAME.test(String(owner ?? ""))) throw new ProviderError(EXIT.ERROR, `"${owner}" is not an organisation's name on Forgejo. Nothing was asked of it.`);
  return String(owner);
}
function loginOf(login) {
  if (!NAME.test(String(login ?? ""))) throw new ProviderError(EXIT.ERROR, `"${login}" is not an account's name on Forgejo. Nothing was changed.`);
  return String(login);
}

/** The organisation's groups, every page (rule 4). */
const groupsOf = (owner) => all(`orgs/${seg(orgName(owner))}/teams`);

/** Its Owners: the group whose right is "owner", Forgejo's own. */
async function ownersGroup(owner) {
  const g = (await groupsOf(owner)).find((t) => t?.permission === "owner");
  if (!g?.id) throw new ProviderError(EXIT.ERROR, `The groups of ${owner} were read, and none holds its Owners: who administers it is not known. Nothing was changed.`);
  return g;
}

/** The group of its members who are not administrators, the harness's own: made when first needed
 *  (`make`), read back before anyone is put in it. */
async function membersGroup(owner, { make = false } = {}) {
  const find = (list) => list.find((t) => t?.id && t.permission !== "owner" && t.name === sheet.MEMBERS.name) ?? null;
  const there = find(await groupsOf(owner));
  if (there || !make) return there;
  await api("POST", `orgs/${seg(owner)}/teams`, { name: sheet.MEMBERS.name, description: sheet.MEMBERS.description, permission: sheet.MEMBERS.permission, units: [...sheet.MEMBERS.units], includes_all_repositories: false, can_create_org_repo: false }, `making the group ${sheet.MEMBERS.name} of ${owner}`);
  const made = find(await groupsOf(owner));
  if (!made) throw new ProviderError(EXIT.ERROR, `The group ${sheet.MEMBERS.name} of ${owner} was accepted and never shown: nobody was added.`);
  return made;
}

/** The organisations whose Owners the acting identity is among, read at the instance (rule 5):
 *  its organisations, then its rights on each (`is_owner`). A right that says nothing throws. */
export async function ownedAccounts() {
  const me = (await signedInAccount()).login;
  if (!me) throw new ProviderError(EXIT.NOT_CONFIGURED, `No key of a Forgejo account is filed on this machine, or the instance refuses it: the organisations it owns are not known (${SETUP}#sign-in).`, { procedure: `${SETUP}#sign-in` });
  const out = [];
  for (const o of await all("user/orgs")) {
    const name = o?.username || o?.name;
    if (!name) throw new ProviderError(EXIT.ERROR, "The instance listed an organisation without its name: the organisations this key owns are not known.");
    const p = await api("GET", `users/${seg(me)}/orgs/${seg(name)}/permissions`, undefined, `reading the rights of ${me} on ${name}`);
    if (typeof p?.is_owner !== "boolean") throw new ProviderError(EXIT.ERROR, `The rights of ${me} on ${name} say nothing of its Owners: the organisations this key owns are not known.`);
    if (p.is_owner) out.push(String(name));
  }
  return out.sort();
}

/** Every member, every page, "admin" for its Owners (rule 9). Forgejo keeps no invitation: nobody
 *  is pending. */
export async function members(owner) {
  const admins = new Set((await all(`teams/${seg((await ownersGroup(owner)).id)}/members`)).map((u) => low(u?.login)));
  const everyone = await all(`orgs/${seg(orgName(owner))}/members`);
  if (everyone.some((u) => !u?.login)) throw new ProviderError(EXIT.ERROR, `The members of ${owner} were listed without their names: the list is not given half read.`);
  return everyone.map((u) => ({ login: u.login, email: u.email || null, role: admins.has(low(u.login)) ? "admin" : "member", pending: false }));
}

/** An account of the instance added to the organisation: to its Owners for an administrator, to the
 *  harness's group otherwise; read back (rule 9). An address is never invited: Forgejo has no such
 *  gesture, and none is made to look like one (code 6, with what the person does instead). */
export async function inviteMember(owner, { login, email, role = "member" } = {}) {
  if (!login) {
    throw new ProviderError(EXIT.UNSUPPORTED, `Forgejo invites no address${email ? ` (${email})` : ""}: it adds to an organisation an account that exists on the instance. The instance's administrator creates the account (Site administration, User accounts, Create user account), then the person is added by their login. Nothing was sent.`, { procedure: PEOPLE });
  }
  const who = loginOf(login);
  if (!["admin", "member"].includes(role)) throw new ProviderError(EXIT.ERROR, `A member of an organisation is admin or member, not "${role}". Nothing was changed.`);
  const group = role === "admin" ? await ownersGroup(owner) : await membersGroup(owner, { make: true });
  try {
    await api("PUT", `teams/${seg(group.id)}/members/${seg(who)}`, undefined, `adding ${who} to ${owner}`);
  } catch (e) {
    if (e?.code === EXIT.NOT_FOUND) throw new ProviderError(EXIT.NOT_FOUND, `The instance knows no account ${who}: Forgejo adds an account that exists, which the instance's administrator creates first. Nothing was changed.`, { procedure: PEOPLE });
    throw e;
  }
  const back = (await members(owner)).find((m) => low(m.login) === low(who));
  if (!back || (role === "admin" && back.role !== "admin")) throw new ProviderError(EXIT.ERROR, `${who} was not read back ${role === "admin" ? "an administrator" : "a member"} of ${owner}: not said added.`);
  return { state: "added", role: back.role };
}

/** Out of every group of the organisation, read back (rule 9). Forgejo never lets its last Owner go. */
export async function removeMember(owner, login) {
  const who = loginOf(login);
  await api("DELETE", `orgs/${seg(orgName(owner))}/members/${seg(who)}`, undefined, `removing ${who} from ${owner}`);
  if ((await members(owner)).some((m) => low(m.login) === low(who))) throw new ProviderError(EXIT.ERROR, `${who} is still a member of ${owner}: not said removed.`);
  return { removed: true };
}

/** An administrator is one of the Owners; a member leaves them for the harness's group (put there
 *  first, so that they never leave the organisation in between). Read back. */
export async function setMemberRole(owner, login, role) {
  const who = loginOf(login);
  if (!["admin", "member"].includes(role)) throw new ProviderError(EXIT.ERROR, `A member of an organisation is admin or member, not "${role}". Nothing was changed.`);
  const owners = await ownersGroup(owner);
  if (role === "admin") await api("PUT", `teams/${seg(owners.id)}/members/${seg(who)}`, undefined, `making ${who} an administrator of ${owner}`);
  else {
    const group = await membersGroup(owner, { make: true });
    await api("PUT", `teams/${seg(group.id)}/members/${seg(who)}`, undefined, `keeping ${who} a member of ${owner}`);
    await api("DELETE", `teams/${seg(owners.id)}/members/${seg(who)}`, undefined, `taking ${who} out of the Owners of ${owner}`);
  }
  const back = (await members(owner)).find((m) => low(m.login) === low(who));
  if (back?.role !== role) throw new ProviderError(EXIT.ERROR, `The role of ${who} was not read back ${role} on ${owner}.`);
  return { role };
}

// ── a repository that moves, or goes (rules 12 and 13) ───────────────────────
/** Rule 12: "transferred" once Forgejo shows the repository under its new owner (at once toward an
 *  organisation this key owns); "requested" only once the repository shows the transfer waiting
 *  for the person's account that must accept it. Anything else is not known, and throws. */
export async function transferRepository(repo, { to } = {}) {
  const from = R(repo);
  const name = String(repo).split("/")[1];
  const target = loginOf(to);
  const next = `${target}/${name}`;
  const toOrganisation = Boolean(await organisationOf(target));
  await api("POST", `${from}/transfer`, { new_owner: target }, `transferring ${repo} to ${target}`);
  const deadline = Date.now() + APPEAR_MS();
  for (;;) {
    const shown = await maybe("GET", R(next), undefined, `reading ${next}`);
    if (shown && low(shown.full_name) === low(next)) return { repo: shown.full_name, state: "transferred" };
    if (Date.now() >= deadline) break;
    await sleep(Math.min(2000, APPEAR_MS()));
  }
  const still = await maybe("GET", from, undefined, `reading ${repo}`);
  if (!toOrganisation && still?.repo_transfer && low(still.repo_transfer.recipient?.login) === low(target)) return { repo: next, state: "requested" };
  throw new ProviderError(EXIT.ERROR, `The transfer of ${repo} to ${target} was accepted, and Forgejo shows it neither there nor waiting for ${target}: whether it moved is not known. Look at the repository's page before trying again.`);
}

/** Whether an account is the owner of a repository as Forgejo's rule reads it (`reqOwner`): its own
 *  account, or one of the Owners of its organisation. null when it cannot be told. */
async function ownerRight(shown, me) {
  const owner = shown.owner?.login ?? String(shown.full_name).split("/")[0];
  if (low(owner) === low(me)) return { owns: true, organisation: false };
  if (!(await organisationOf(owner))) return { owns: false, organisation: false };
  const p = await api("GET", `users/${seg(me)}/orgs/${seg(owner)}/permissions`, undefined, `reading the rights of ${me} on ${owner}`);
  return { owns: typeof p?.is_owner === "boolean" ? p.is_owner : null, organisation: true };
}

/** Rule 13: whether this identity may delete a repository, read without changing anything. Forgejo
 *  deletes one for its owner (an Owner of its organisation), with a key that holds the scope of the
 *  owner's kind (write:user, write:organization); it says no key's scopes, so that half is never
 *  guessed: an owner reads `ok: null`, with what gives the right. Forgejo deletes AT ONCE, with no
 *  delay to restore it: said before anything is asked. Never throws for a right it cannot read. */
export async function deletionRight(repo) {
  let me = null;
  try {
    me = (await signedInAccount()).login;
  } catch (e) {
    return { ok: null, account: null, reason: String(e?.message ?? e).slice(0, 300) };
  }
  if (!me) return { ok: null, account: null, reason: "no key of a Forgejo account is filed on this machine, or the instance refuses it" };
  let shown;
  let right;
  try {
    shown = await maybe("GET", R(repo), undefined, `reading ${repo}`);
    if (shown) right = await ownerRight(shown, me);
  } catch (e) {
    return { ok: null, account: me, reason: String(e?.message ?? e).slice(0, 300) };
  }
  if (!shown) return { ok: null, account: me, reason: `Forgejo does not show ${repo} to ${me}` };
  if (right.owns === false) return { ok: false, account: me, reason: `${me} is not the owner of ${shown.full_name}: Forgejo lets only its owner (one of the Owners of its organisation) delete it`, remedy: "its owner deletes it, by hand on the repository's page (Settings, Danger zone, Delete this repository)" };
  if (right.owns === null) return { ok: null, account: me, reason: `Forgejo does not say whether ${me} is one of the Owners of the organisation of ${shown.full_name}` };
  const scope = right.organisation ? "organization: Read and write" : "user: Read and write";
  return {
    ok: null,
    account: me,
    reason: `${me} owns ${shown.full_name}, and Forgejo says no key's scopes: deleting it needs a key that holds ${scope}, which is not guessed. Forgejo deletes a repository at once, with no delay to restore it`,
    remedy: `a key of ${me} that holds ${scope} (the account's Settings, Applications), or the deletion by hand on the repository's page (Settings, Danger zone, Delete this repository)`,
  };
}

/** Rule 13: deletes the repository it names, and only it, once its owner is read to be this
 *  identity (the harness never asks Forgejo otherwise); then reads it back gone. Forgejo deletes at
 *  once: a repository it still shows is not said deleted. */
export async function deleteRepository(repo) {
  const before = await api("GET", R(repo), undefined, `reading ${repo}`);
  const name = before.full_name;
  const me = (await signedInAccount()).login;
  const right = me ? await ownerRight(before, me) : { owns: null };
  if (right.owns !== true) throw new ProviderError(EXIT.ERROR, `${me ?? "This key"} is ${right.owns === false ? "not" : "not known to be"} the owner of ${name}: Forgejo lets only its owner delete it, and the harness asks nothing else. Nothing was deleted.`);
  await api("DELETE", R(name), undefined, `deleting ${name}`);
  const deadline = Date.now() + APPEAR_MS();
  let unread = null;
  for (;;) {
    let shown;
    try {
      shown = await maybe("GET", R(name), undefined, `reading ${name}`);
      unread = null;
    } catch (e) {
      shown = undefined;
      unread = e;
    }
    // Gone, or another repository under that name since: this one is no longer there.
    if (shown === null || (shown && before.id !== undefined && shown.id !== before.id)) return { deleted: true, repo: name, state: "deleted" };
    if (Date.now() >= deadline) {
      throw new ProviderError(EXIT.ERROR, unread ? `Forgejo accepted the deletion of ${name}, and it could not be read back (${String(unread.message).slice(0, 200)}): it is not said deleted. Look at the owner's repositories before trying again.` : `Forgejo accepted the deletion of ${name} and still shows it: it is not said deleted. Look at the owner's repositories before trying again.`);
    }
    await sleep(Math.min(2000, APPEAR_MS()));
  }
}

// ── the real barrier (rule 8) ────────────────────────────────────────────────
/** The default branch reserved to its maintainers: pushing and merging allowed to the
 *  organisation's Owners (a person's own repository: its owner) and nobody else, set on the
 *  person's word (the caller asks it), read back. A rule already there is brought in line. */
export async function protectBranch(repo, branchName, { mergeBy = "maintainers" } = {}) {
  if (mergeBy !== "maintainers") throw new ProviderError(EXIT.ERROR, `"${mergeBy}": the default branch is reserved to its maintainers or not at all. Nothing was changed.`);
  const b = String(branchName ?? "");
  if (!/^[A-Za-z0-9._/-]+$/.test(b)) throw new ProviderError(EXIT.ERROR, `"${branchName}" is not a branch's name. Nothing was changed.`);
  if (!(await branch(repo, b))) throw new ProviderError(EXIT.NOT_FOUND, `${repo} has no branch ${b}: nothing was protected.`);
  const owner = String(repo).split("/")[0];
  const who = (await organisationOf(owner)) ? { teams: [String((await ownersGroup(owner)).name)], usernames: [] } : { teams: [], usernames: [owner] };
  const rule = { enable_push: true, enable_push_whitelist: true, push_whitelist_usernames: who.usernames, push_whitelist_teams: who.teams, enable_merge_whitelist: true, merge_whitelist_usernames: who.usernames, merge_whitelist_teams: who.teams };
  const path = `${R(repo)}/branch_protections`;
  const there = await maybe("GET", `${path}/${segs(b)}`, undefined, `reading the protection of ${b} on ${repo}`);
  if (there) await api("PATCH", `${path}/${segs(b)}`, rule, `protecting ${b} of ${repo}`);
  else await api("POST", path, { rule_name: b, branch_name: b, ...rule }, `protecting ${b} of ${repo}`);
  const back = await api("GET", `${path}/${segs(b)}`, undefined, `reading the protection of ${b} on ${repo}`);
  const same = (got, want) => JSON.stringify([...(got ?? [])].map(low).sort()) === JSON.stringify([...want].map(low).sort());
  const held = back?.enable_push_whitelist === true && back.enable_merge_whitelist === true && same(back.push_whitelist_teams, who.teams) && same(back.merge_whitelist_teams, who.teams) && same(back.push_whitelist_usernames, who.usernames) && same(back.merge_whitelist_usernames, who.usernames);
  if (!held) throw new ProviderError(EXIT.ERROR, `${b} of ${repo} was not read back reserved to its maintainers.`);
  return { protected: true };
}

// ── what a run left behind, and what the dashboard shows ────────────────────
const ARTIFACT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** THIS run's artifact of that name (rule 6: never another run's, whatever the list gives), from
 *  v16: its archive read in memory, the file of that name in it (or its only file). null only after
 *  a list that worked shows none; an expired one, or an archive that cannot be read, throws. */
export async function artifact(repo, runId, name) {
  if (!ARTIFACT_NAME.test(String(name ?? "")) || !/^\d+$/.test(String(runId ?? ""))) throw new ProviderError(EXIT.ERROR, `"${name}" of the run "${runId}" names no artifact. Nothing was asked of the forge.`);
  await needs("artifacts", "gives what a run left behind", "Download it from the run's page.");
  const list = await all(`${runPath(repo, runId)}/artifacts?name=${q(name)}`);
  const mine = list.filter((a) => String(a?.run_id) === String(runId) && a?.name === name);
  if (!mine.length) return null;
  if (mine.length > 1) throw new ProviderError(EXIT.ERROR, `The run ${runId} of ${repo} left ${mine.length} artifacts named ${name}: which one is not guessed.`);
  if (mine[0].expired) throw new ProviderError(EXIT.ERROR, `The artifact ${name} of the run ${runId} of ${repo} has expired: Forgejo no longer keeps it.`);
  const r = await call("GET", `${R(repo)}/actions/artifacts/${seg(mine[0].id)}/zip`, undefined, `downloading the artifact ${name} of the run ${runId} of ${repo}`);
  let files;
  try {
    files = filesOf(r.bytes);
  } catch (e) {
    throw new ProviderError(EXIT.ERROR, `The artifact ${name} of the run ${runId} of ${repo} could not be read (${e.message}).`);
  }
  const file = files.get(name) ?? (files.size === 1 ? [...files.values()][0] : null);
  if (!file) throw new ProviderError(EXIT.ERROR, `The artifact ${name} of the run ${runId} of ${repo} holds ${files.size} files, none of them ${name}: which one is not guessed.`);
  return file;
}

/** The automations' files on the default branch, each read whole (rule 4: a file listed and not
 *  read throws). A repository without the folder has none. */
async function workflowFiles(repo) {
  const main = (await repository(repo)).defaultBranch;
  if (!main) return [];
  const folder = await maybe("GET", `${R(repo)}/contents/${segs(sheet.CI_LAYOUT.workflows)}?ref=${q(main)}`, undefined, `listing the automations of ${repo}`);
  if (folder === null) return [];
  if (!Array.isArray(folder)) throw new ProviderError(EXIT.ERROR, `Listing the automations of ${repo}: ${sheet.CI_LAYOUT.workflows} is no folder.`);
  const out = [];
  for (const e of folder) {
    if (e?.type !== "file" || !WORKFLOW_FILE.test(String(e.name ?? ""))) continue;
    const path = `${sheet.CI_LAYOUT.workflows}/${e.name}`;
    const f = await readFile(repo, path, { ref: main });
    if (!f) throw new ProviderError(EXIT.ERROR, `${path} of ${repo} was listed and could not be read: the list is not given half read.`);
    out.push({ path, file: e.name, text: f.content });
  }
  return out;
}

/** An automation's state as the harness can tell it: "paused" while its variable says so (and its
 *  file reads it), "active" otherwise; null when the variable cannot be read with this key (a
 *  collaborator: the variables are the owner's). */
async function stateOf(repo, file, text) {
  if (!readsPause(text, file)) return "active";
  try {
    const v = await readVariable(repo, sheet.pausedVariable(file));
    return v.exists && v.value === "1" ? "paused" : "active";
  } catch (e) {
    if (e?.status === 403) return null;
    throw e;
  }
}

/** The repository's automations, as their files on the default branch say them (Forgejo keeps no
 *  list of its workflows apart from them), each with its state. */
export async function automations(repo) {
  const out = [];
  for (const w of await workflowFiles(repo)) out.push({ name: /^name:\s*["']?(.+?)["']?\s*$/m.exec(w.text)?.[1] ?? null, path: w.path, state: await stateOf(repo, w.file, w.text) });
  return out;
}

/** Whether a workflow's text runs it on a schedule: a `schedule` trigger with a `cron`, the comments
 *  left out. */
function runsOnSchedule(text) {
  const live = String(text ?? "").replace(/\r\n/g, "\n").split("\n").map((line) => line.replace(/(^|\s)#.*$/, "")).join("\n");
  return /(^|[\s{,])schedule\s*:/m.test(live) && /(^|[\s{,-])cron\s*:/m.test(live);
}

/** Those that run by themselves on a schedule, read in their files on the default branch, the only
 *  one Forgejo runs a schedule from. */
export async function scheduledAutomations(repo) {
  const out = [];
  for (const w of await workflowFiles(repo)) if (runsOnSchedule(w.text)) out.push({ path: w.path, state: await stateOf(repo, w.file, w.text) });
  return out;
}

/** The runs still going or waiting to start, status by status, every page; a status the list did
 *  not keep to is left out (rule 4: never another run). */
const UNDERWAY = Object.freeze(["unknown", "waiting", "blocked", "running"]);
export async function runsInProgress(repo) {
  const seen = new Map();
  for (const status of UNDERWAY) {
    const list = await all(`${R(repo)}/actions/runs?status=${status}`, { pick: (page) => page?.workflow_runs });
    for (const x of list) if (String(x?.status) === status) seen.set(String(x.id), { id: String(x.id), automation: x.workflow_id ? fileOf(x.workflow_id) : null });
  }
  return [...seen.values()];
}

/** What git needs to reach the instance as the organisation: its key as a basic authorisation of its
 *  account, bound to the instance's own address so that no other host receives it, in git's
 *  environment, never an argument; prompts off. Nothing for the session: git uses the person's own
 *  sign-in. To try on a real instance: Forgejo takes a key as the password of its account. */
export async function gitAccess() {
  const k = credential();
  if (!k) return { env: {} };
  const login = (await signedInAccount()).login;
  if (!login) throw new ProviderError(EXIT.ERROR, `The instance refuses the organisation's key: git would not reach its repositories with it. Nothing was given to git (${SETUP}#organisation-key).`, { procedure: `${SETUP}#organisation-key` });
  const basic = Buffer.from(`${login}:${k}`, "utf8").toString("base64");
  return { env: { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `http.${instance()}/.extraheader`, GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" } };
}

// ── git's own sign-in at the instance, for a person ─────────────────────────────
// Forgejo has no command line to sign in with: nothing gives git the person's access the way a
// forge's own tool does at its sign-in, and a push then falls to the system's credential window,
// which a session without a screen never shows (bench of 07/11/2026, U-2: the first push of
// /bootstrap waited an hour). The harness gives git a helper bound to the instance's address
// alone, in the person's own git configuration: git asks it for the key when it pushes or fetches
// there, and the helper reads it in the vault at that moment (never written on the disk). The
// organisation's harness has nothing to set: its key reaches git through gitAccess.
const HELPER = fileURLToPath(new URL("./git-credential.mjs", import.meta.url)).split("\\").join("/");
const helperLine = () => `!node "${HELPER}"`;
const helperKey = () => `credential.${instance()}.helper`;

/** git's global configuration, as this machine's git reads it (options.runGit: recettes only). */
function gitConfig(args) {
  if (typeof options.runGit === "function") return options.runGit(args);
  const r = spawnSync("git", ["config", "--global", ...args], { encoding: "utf8", windowsHide: true });
  return { code: r.status ?? 1, out: String(r.stdout ?? ""), err: String(r.stderr || r.error?.message || "") };
}

/** The helpers git takes for the instance, in order (an empty one resets those before it). */
function helpersSet() {
  const r = gitConfig(["--get-all", helperKey()]);
  if (r.code === 1) return [];
  if (r.code !== 0) throw new ProviderError(EXIT.ERROR, `git's configuration could not be read (${String(r.err).trim().split("\n")[0] || `exit ${r.code}`}). Nothing was changed.`);
  return r.out.replace(/\r?\n$/, "").split(/\r?\n/);
}

/** Where git stands to reach the instance as the person: `ready` (the harness's helper, alone),
 *  `missing` (nothing set: git would ask the system's window), `other` (something else is set
 *  for this address, left as it is). Reads, changes nothing. */
export async function gitSignIn() {
  if (identity === "organisation") return { state: "not-applicable", reason: "the organisation's key reaches git through gitAccess" };
  const set = helpersSet();
  const state = set.length === 2 && set[0] === "" && set[1] === helperLine() ? "ready" : set.length === 0 ? "missing" : "other";
  return { state, instance: instance(), helper: HELPER, procedure: `${SETUP}#git-sign-in` };
}

/** Sets git's sign-in at the instance: the harness's helper alone for this address (the empty
 *  entry before it keeps the system's window out), after checking that the person's key opens the
 *  instance; read back. What git uses for any other address is not touched. */
export async function setGitSignIn() {
  if (identity === "organisation") return { state: "not-applicable", changed: false, reason: "the organisation's key reaches git through gitAccess" };
  const before = await gitSignIn();
  if (before.state === "ready") return { ...before, changed: false };
  const login = (await signedInAccount()).login;
  if (!login) throw new ProviderError(EXIT.ERROR, `The instance refuses the key of your account: git would not reach it with it. Nothing was changed (${SETUP}#sign-in).`, { procedure: `${SETUP}#sign-in` });
  const unset = gitConfig(["--unset-all", helperKey()]);
  if (unset.code !== 0 && unset.code !== 5) throw new ProviderError(EXIT.ERROR, `git's configuration could not be changed (${String(unset.err).trim().split("\n")[0]}).`);
  for (const value of ["", helperLine()]) {
    const r = gitConfig(["--add", helperKey(), value]);
    if (r.code !== 0) throw new ProviderError(EXIT.ERROR, `git's configuration could not be changed (${String(r.err).trim().split("\n")[0]}).`);
  }
  const after = await gitSignIn();
  if (after.state !== "ready") throw new ProviderError(EXIT.ERROR, `git's sign-in at ${instance()} was written and not read back as set (${after.state}).`);
  return { ...after, changed: true, replaced: before.state === "other" };
}

/** What git's helper hands git when it asks (its credential protocol): the person's account and
 *  key, for the instance's own address only, else nothing. */
export async function gitCredential({ protocol, host } = {}) {
  if (identity === "organisation") return null;
  const at = new URL(instance());
  if (String(protocol ?? "") !== "https" || String(host ?? "").toLowerCase() !== at.host.toLowerCase()) return null;
  const password = key();
  const login = (await signedInAccount()).login;
  if (!login) throw new ProviderError(EXIT.ERROR, `the instance refuses the key of your account (${SETUP}#sign-in).`);
  return { username: login, password };
}

/** A run's state, as the dashboard shows the last deployment. */
const DEPLOYED = Object.freeze({ unknown: "running", waiting: "running", blocked: "running", running: "running", success: "success", failure: "failed", cancelled: "canceled" });

/** When the site last changed, and who did it: the latest run of the automation that publishes to
 *  production, from the default branch (read, rule 5), a skipped one (paused) left out. To show,
 *  never to follow (rule 6). Without its file on the default branch: not set up. */
export async function lastDeployment(repo) {
  const main = (await repository(repo)).defaultBranch;
  const file = sheet.WORKFLOWS.production;
  const automation = `${sheet.CI_LAYOUT.workflows}/${file}`;
  if (!main || !(await readFile(repo, automation, { ref: main }))) return { automation: null, last: null };
  let best = null;
  for (let n = 1; n <= 10; n += 1) {
    const got = await api("GET", `${R(repo)}/actions/runs?workflow_id=${q(file)}&limit=${PAGE}&page=${n}`, undefined, `reading the runs of ${file} on ${repo}`);
    const runs = got?.workflow_runs;
    if (!Array.isArray(runs)) throw new ProviderError(EXIT.ERROR, `Reading the runs of ${file} on ${repo}: the forge's answer is no list.`);
    for (const x of runs) if (fileOf(x?.workflow_id ?? "") === file && x.prettyref === main && x.status !== "skipped" && (!best || Number(x.id) > Number(best.id))) best = x;
    if (!runs.length) break;
  }
  if (!best) return { automation, last: null };
  return { automation, last: { id: String(best.id), state: DEPLOYED[best.status] ?? "failed", date: best.started ?? best.created ?? null, actor: best.trigger_user?.login ?? null, sha: best.commit_sha ?? null, url: best.html_url ?? null } };
}

/** The project's recette at every push and every pull request (/add-test's workflow), run in the
 *  app's folder, on the instance's runner. */
export function testsAutomation({ workingDir } = {}) {
  const dir = workingDirOf(workingDir);
  return { path: `${sheet.CI_LAYOUT.workflows}/${sheet.TESTS}`, content: readFileSync(join(HERE, "workflows", sheet.TESTS), "utf8").split("{{WEB_DIR}}").join(dir).split("{{RUNS_ON}}").join(sheet.RUNS_ON) };
}

// ── the forge as a clock (the verbs of the task) ─────────────────────────────
// A scheduled task is one workflow of the repository, `cron-<task>.yml`, that carries its own
// schedule (`on.schedule`) and calls the site's route with the repository's secret. Forgejo runs a
// schedule from the default branch only: there is nothing to arm. Its jobs read their pause.
const TASK_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TASK_FILE = /^cron-([a-z0-9]+(?:-[a-z0-9]+)*)\.yml$/;
const ROUTE_ADDRESS = /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/api\/cron\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TIMEZONE = /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/;
const SCHEDULE = /^[0-9*,/-]+(?: [0-9*,/-]+){4}$/;
const refusedValue = (why) => new ProviderError(EXIT.ERROR, `${why} Nothing was written.`);
/** A template of this module, its placeholders filled (a placeholder nothing fills stays, and the
 *  recette sees it). */
const filled = (file, values) => readFileSync(join(HERE, "workflows", file), "utf8").replace(/\r\n/g, "\n").replace(/\{\{([A-Z_]+)\}\}/g, (whole, n) => (Object.hasOwn(values, n) ? values[n] : whole));
const zone = (timezone) => (timezone ? `      timezone: "${timezone}"\n` : "");

export const taskPath = (task) => `${sheet.CI_LAYOUT.workflows}/cron-${task}.yml`;
export const taskOf = (path) => TASK_FILE.exec(String(path ?? "").split("/").pop())?.[1] ?? null;

/** The automation that calls a task's route on a schedule (unmarked: the clock marks it). Every
 *  value is checked before it is written: it lands in a file the forge runs. */
export function taskText({ task, schedule, timezone = null, url }) {
  if (!TASK_NAME.test(String(task ?? ""))) throw refusedValue("A scheduled task's name is kebab-case.");
  if (!SCHEDULE.test(String(schedule ?? "").trim())) throw refusedValue("A schedule is five fields of numbers, *, ranges, lists and steps.");
  if (timezone !== null && !TIMEZONE.test(String(timezone))) throw refusedValue("A timezone is an IANA name (Europe/Paris).");
  if (!ROUTE_ADDRESS.test(String(url ?? "")) || !String(url).endsWith(`/api/cron/${task}`)) throw refusedValue(`The address a scheduled task calls is the site's own, https, ending in /api/cron/${task}.`);
  return filled("cron.yml", { TASK: task, SCHEDULE: String(schedule).trim(), TIMEZONE: zone(timezone), URL: url, PAUSED: sheet.pausedVariable(`cron-${task}.yml`), RUNS_ON: sheet.RUNS_ON });
}

/** What a task's automation says: its schedule, its timezone and the address it calls; null when
 *  the text carries no schedule. What it does not show is null: nothing is guessed. */
export function readTask(text) {
  const t = String(text ?? "").replace(/\r\n/g, "\n");
  const schedule = /^\s*-\s*cron:\s*["']([^"'\n]+)["']/m.exec(t)?.[1]?.trim() ?? null;
  if (!schedule) return null;
  const timezone = /^\s*timezone:\s*["']?([A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*)["']?\s*$/m.exec(t)?.[1] ?? null;
  const url = /(https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/api\/cron\/[a-z0-9]+(?:-[a-z0-9]+)*)/.exec(t)?.[1] ?? null;
  return { schedule, timezone, url, byHand: /^\s*workflow_dispatch\s*:/m.test(t) };
}

/** An automation as Forgejo carries it: its file on the default branch, its state. Forgejo keeps no
 *  record of a workflow apart from its file: no date is said (null). A pause that cannot be read
 *  with this key is "unknown", and why. */
async function automationAt(repo, path, text) {
  const state = await stateOf(repo, fileOf(path), text);
  if (state === null) return { path, text, state: "unknown", detail: `its pause (the variable ${sheet.pausedVariable(fileOf(path))}) is read by the repository's owner only`, createdAt: null, updatedAt: null };
  return { path, text, state, createdAt: null, updatedAt: null };
}
const taskAt = async (repo, name, path, text) => ({ task: name, ...(await automationAt(repo, path, text)) });

export async function task(repo, name) {
  const path = taskPath(name);
  const f = await readFile(repo, path);
  return f ? taskAt(repo, name, path, f.content) : null;
}

/** The tasks on the default branch: the files of the automations' folder, read one by one. */
export async function scheduledTasks(repo) {
  const out = [];
  for (const w of await workflowFiles(repo)) {
    const name = taskOf(w.file);
    if (name && readTask(w.text)) out.push(await taskAt(repo, name, w.path, w.text));
  }
  return out;
}

/** An automation's runs that Forgejo started by itself on its schedule (`anyStart`: those started by
 *  hand too), newest first, `ok` null while one runs; a skipped one (paused) ran nothing and is left
 *  out. The file and the event checked here too: a list that ignored its filters would give
 *  another automation's runs. */
async function runsOf(repo, file, { limit = 10, anyStart = false } = {}) {
  const n = Math.max(1, Math.min(100, Number(limit) || 10));
  const found = [];
  for (let page = 1; page <= 10 && found.length < n; page += 1) {
    const got = await api("GET", `${R(repo)}/actions/runs?workflow_id=${q(file)}${anyStart ? "" : "&event=schedule"}&limit=${PAGE}&page=${page}`, undefined, `reading the runs of ${file} on ${repo}`);
    const runs = got?.workflow_runs;
    if (!Array.isArray(runs)) throw new ProviderError(EXIT.ERROR, `Reading the runs of ${file} on ${repo}: the forge's answer is no list.`);
    for (const x of runs) if (fileOf(x?.workflow_id ?? "") === file && (anyStart || x.event === "schedule") && x.status !== "skipped") found.push(x);
    if (!runs.length) break;
  }
  return found.sort((a, b) => Number(b.id) - Number(a.id)).slice(0, n).map((x) => ({ at: x.started ?? x.created ?? null, ok: done(x.status) ? x.status === "success" : null }));
}
export const taskRuns = (repo, name, options) => runsOf(repo, fileOf(taskPath(name)), options);

/** THIS run of the task, started by hand (rule 6): the clock follows it with waitRun. */
export const runTask = (repo, name) => runAutomation(repo, fileOf(taskPath(name)));

/** The task paused or woken, and what Forgejo shows once asked: read back, never the request echoed
 *  (a gesture accepted and never applied is seen by the caller). */
export async function setTaskEnabled(repo, name, enabled) {
  return pauseTo(repo, await pausable(repo, fileOf(taskPath(name))), Boolean(enabled));
}

export const tasksPage = (repo, name = null) => `${instance()}/${repo}/actions${name ? `?workflow=${q(fileOf(taskPath(name)))}` : ""}`;

/** Forgejo keeps no right to write an automation apart from the right to push: null, never guessed. */
export async function mayWriteAutomations() {
  return null;
}

/** A workflow carries its own schedule (`on.schedule`): once its file is on the default branch,
 *  Forgejo runs it, and there is nothing more to make or to remove. Nothing is sent. */
export const armSchedule = async () => ({ armed: false });
export const disarmSchedule = async () => ({ disarmed: false });

// ── the clock's watch ────────────────────────────────────────────────────────
// ONE workflow, `clock-watch.yml`, in a private repository of its own, that runs the clock module's
// script with a key that can only read. A scheduled run is no one's: Forgejo tells its failure to
// the repository's owner, because the file asks it (enable-email-notifications).
const WATCH_PROVIDER = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const WATCH_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

export const watchPath = () => `${sheet.CI_LAYOUT.workflows}/${sheet.WATCH.file}`;

/** The watch's workflow (unmarked: the watch marks it). Every value is checked before it is written:
 *  it lands in a file Forgejo runs. */
export function watchText({ schedule = sheet.WATCH.schedule, provider, space, id, everySeconds, notifies }) {
  if (!SCHEDULE.test(String(schedule ?? "").trim())) throw refusedValue("A watch's schedule is five fields of numbers, *, ranges, lists and steps.");
  if (!WATCH_PROVIDER.test(String(provider ?? ""))) throw refusedValue("The clock a watch watches is named by its module (kebab-case).");
  if (!WATCH_IDENTIFIER.test(String(space ?? "")) || !WATCH_IDENTIFIER.test(String(id ?? ""))) throw refusedValue("What a watch watches is an identifier of the clock at its provider (letters, digits, . _ : / -).");
  if (!(Number.isInteger(everySeconds) && everySeconds >= sheet.SCHEDULER.minIntervalSeconds)) throw refusedValue(`A watch runs every ${sheet.SCHEDULER.minIntervalSeconds / 60} minutes at the shortest.`);
  if (!NAME.test(String(notifies ?? ""))) throw refusedValue("The account Forgejo tells of a failure is one of the instance's.");
  return filled("watch.yml", { SCHEDULE: String(schedule).trim(), PROVIDER: provider, SPACE: space, ID: id, EVERY: String(everySeconds), NOTIFIES: notifies, PAUSED: sheet.pausedVariable(sheet.WATCH.file), RUNS_ON: sheet.RUNS_ON });
}

/** What a watch's workflow says; null when the text is not a watch's. Nothing guessed. */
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

/** Forgejo tells the owner of the watch's repository, and no other account: this identity must be
 *  that owner, and the file must ask Forgejo to tell (enable-email-notifications). The watch is
 *  then woken, and what Forgejo shows read back (rule 9). Anything else throws, nothing changed. */
export async function notifyMe(repo) {
  const me = (await signedInAccount()).login;
  const shown = await repository(repo);
  const owner = String(shown.repo).split("/")[0];
  if (!me || low(owner) !== low(me)) throw new ProviderError(EXIT.UNSUPPORTED, `Forgejo tells the owner of ${shown.repo} (${owner}) of the watch's failures, and no other account: ${me ?? "this key"} is not that owner. The watch lives in the repository of whoever is to be told. Nothing was changed.`, { procedure: `${SETUP}#watch` });
  const f = await readFile(repo, watchPath());
  if (!f) throw new ProviderError(EXIT.NOT_FOUND, `${repo} carries no watch (${watchPath()}).`);
  if (!/^enable-email-notifications:\s*true\s*$/m.test(f.content.replace(/\r\n/g, "\n"))) throw new ProviderError(EXIT.ERROR, `The watch of ${repo} does not ask Forgejo to tell of its failures (enable-email-notifications): write it again (watch-setup). Nothing was changed.`);
  const { enabled } = await pauseTo(repo, await pausable(repo, sheet.WATCH.file), true);
  return { awake: enabled, state: enabled ? "active" : "paused" };
}

/** The page where a repository's secret is set by hand, by the person. */
export const secretsPage = (repo) => `${instance()}/${repo}/settings/actions/secrets`;

/** The page where the watch's runs, and what they printed, are read. */
export const watchPage = (repo) => `${instance()}/${repo}/actions?workflow=${q(sheet.WATCH.file)}`;

// ── the weekly export of a database ──────────────────────────────────────────
// ONE workflow, `db-export.yml`, in the PROJECT's repository: it runs a script carried next to it
// (CI_LAYOUT.scripts), with the repository's secrets the caller names in its environment, on its
// schedule and by hand. The schedule lives in the file: armSchedule has nothing to make here.
const EXPORT_SCRIPT = /^[a-z0-9][a-z0-9-]*\.mjs$/;
const SECRET_NAME = /^[A-Z][A-Z0-9_]*$/;

export const exportPath = () => `${sheet.CI_LAYOUT.workflows}/${sheet.EXPORT.file}`;

/** The export's workflow (unmarked: the caller marks it). Every value is checked before it is
 *  written: it lands in a file Forgejo runs. */
export function exportText({ schedule, timezone = null, script, env } = {}) {
  if (!SCHEDULE.test(String(schedule ?? "").trim())) throw refusedValue("A schedule is five fields of numbers, *, ranges, lists and steps.");
  if (timezone !== null && !TIMEZONE.test(String(timezone))) throw refusedValue("A timezone is an IANA name (Europe/Paris).");
  if (!EXPORT_SCRIPT.test(String(script ?? ""))) throw refusedValue("What the export runs is a script of the repository's own, by its file name.");
  if (!Array.isArray(env) || env.length === 0 || env.length > 12 || env.some((n) => !SECRET_NAME.test(String(n)) || /^(FORGEJO|GITEA)_/.test(String(n))) || new Set(env).size !== env.length) {
    throw refusedValue("The export reads named secrets of the repository (capitals, digits, _), each once.");
  }
  return filled("export.yml", {
    SCHEDULE: String(schedule).trim(),
    TIMEZONE: zone(timezone),
    SCRIPTS: sheet.CI_LAYOUT.scripts,
    SCRIPT: script,
    SECRETS: env.map((n) => `#   ${n}`).join("\n"),
    ENV: env.map((n) => `          ${n}: \${{ secrets.${n} }}`).join("\n"),
    PAUSED: sheet.pausedVariable(sheet.EXPORT.file),
    RUNS_ON: sheet.RUNS_ON,
  });
}

/** What an export's workflow says; null when the text is not an export's. Nothing guessed. */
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
export const exportPage = (repo) => `${instance()}/${repo}/actions?workflow=${q(sheet.EXPORT.file)}`;

// ── limits (rule 11) ─────────────────────────────────────────────────────────
export async function limits() {
  let account = null;
  try {
    account = (await signedInAccount()).login;
  } catch {
    account = null;
  }
  return {
    plan: "instance",
    checked: meta.costs.checked,
    minutes: { included: null, per: "month" },
    storageGb: null,
    people: null,
    barrier: meta.barrier.free,
    sources: [...sheet.SOURCES],
    account,
  };
}
