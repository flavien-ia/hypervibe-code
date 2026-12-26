// index.mjs - The clock on Cloudflare Workers: ONE worker per account ("hypervibe-jobs"), woken
// every minute, that runs the jobs of its registry (the "dispatcher" of scripts/clock/contract.mjs).
// It is the clock the harness has always had, now behind the contract: what it runs, and how the
// worker runs it, do not change.
//
// The clock's folder (~/.hypervibe-jobs by default) is a git repository holding the worker's code
// (copied from this harness: scripts/clock/runtime/worker.js, and the job files the modules of
// the other capabilities bring, job-modules.mjs), its registry (jobs.js, registry.mjs) and its
// wrangler.toml. Every change of the registry is committed, deployed with the registry's hash as a
// plain-text variable, and said done only once that variable is read back at Cloudflare (rule 7).
//
// The provider is the truth, the folder a working copy (rule 12): the registry travels with each
// deployment as a file of its own, read back byte for byte, so that another machine reads what the
// clock runs, makes its own working copy, and changes the clock without erasing anything.
//
// The keys (rule 3): the clock is managed with the account's token, which stays in the vault. What
// only READS is given a token that can only read the account's analytics, made by the person and
// kept in the vault next to the other (meta.readSecret): the watch that reads the clock from
// elsewhere (watch(), watchAccess()), and the account's watch job, which reads what the storage
// consumes. Without it, the watch job keeps the account's token, as it always has, and the
// module says so.

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, ProviderError, unsupported } from "../../../stack/contract.mjs";
import { ALERT_LANGUAGES, WATCH_ENV, WATCH_SCRIPT, needsUnmet, projectSecretName } from "../../contract.mjs";
import { alertDeliveryOf, alertKeyOf, alertSenders, withDelivery } from "../../alert-key.mjs";
import { backupsSheetOf, ownBackupsOf } from "../../runtime/job-modules.mjs";
import { cloudflare, CODE_VAR, REGISTRY_VAR, VERSION_VAR } from "./api.mjs";
import { knownBugsIn } from "./known-bugs.mjs";
import { LEGACY_NAMES, applyLegacy, legacyWorkerNames, readLegacy } from "./legacy.mjs";
// What the clock's runs say is worked out in ONE file, which the watch ships (watch()): the
// module and its watch cannot say two different things.
import { WINDOW_SECONDS, reading } from "./watch/clock-pulse.mjs";
import { REGISTRY_FILE, applyJob, hashOf, locate, parseRegistry, readRegistry, removeJob, removeProject, setEnabled, toJobs, writeRegistry, writeRegistryBytes } from "./registry.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "..", "..");
const SOURCE = join(SCRIPTS, "clock", "runtime");
const PROVIDER = "cloudflare-worker";
/** The module's own sheet, from the harness root: what every `procedure` points to. */
const SETUP = "scripts/clock/providers/cloudflare-worker/SETUP.md";
const WORKER_NAME = "hypervibe-jobs";
/** The worker's administration key: its secret's name, and its field in the clock's vault item. */
const ADMIN_SECRET = "ADMIN_TOKEN";
const ADMIN_FIELD = "admin_token";
/** Where a clock set up before the contract left that key, read once to move it to the vault. */
const LEGACY_ADMIN_VAR = "HYPERVIBE_JOBS_ADMIN_TOKEN";
/** The secret the account's watch job reads the storage's consumption with. Its VALUE is the
 *  read-only token when the vault holds one (rule 3), the account's own token otherwise. */
const WATCH_SECRET = "CLOUDFLARE_API_TOKEN";
/** What one run may do (rule 8). The free plan's, the one the harness starts with: the account's
 *  plan is not read yet. A job that asks for more is refused when it is registered. */
const PER_RUN = Object.freeze({ calls: 50, cpuMs: 10, seconds: 900 });
/** The page where the account's token is made (its sheet, #key). */
const KEYS_PAGE = "https://dash.cloudflare.com/profile/api-tokens";
/** The lines this clock needs on the account's token, as Cloudflare's token page names them (its
 *  sheet, #key): its worker deployed, its secrets and its schedule written; what its quotas read;
 *  the accounts the token reaches, listed as the zone's sheet says. The token is the zone's and the
 *  storage's too: /start-hypervibe-code makes it once with every module's lines (scripts/stack/account-keys.mjs).
 *  Account Settings and User Details: what Wrangler may read of the account and of the person; the
 *  token /start-hypervibe-code made before lot 8 had them, and no gesture of the harness is known to need them.
 *  They stay until a real trial shows a token without them deploys: none has tried it yet (the
 *  trial of lot 8, step 8l, kept them). */
const KEY_RIGHTS = Object.freeze(["Account · Workers Scripts · Edit", "Account · Account Analytics · Read", "Account · Account Settings · Read", "User · Memberships · Read", "User · User Details · Read"]);
/** How Cloudflare's token page fills itself from its address, every line already ticked
 *  (developers.cloudflare.com/fundamentals/api/how-to/account-owned-token-template/): a JSON list
 *  of {key, type} in `permissionGroupKeys`, all accounts and all zones. A key the page does not know
 *  is DROPPED SILENTLY: each one below was read at the source, in the permission groups the
 *  dashboard loads (GET /user/tokens/permission_groups, 11/11/2026), whose `label` is the key
 *  followed by its level ("dns_write" is dns / edit, "cache_purge" cache / purge). The page was
 *  opened down to its summary with the whole stack's lines: every line ticked, at its level. */
const KEY_FILL = Object.freeze({ page: "https://dash.cloudflare.com/profile/api-tokens", list: "permissionGroupKeys", params: { accountId: "*", zoneId: "all" }, name: "name", keys: {
  "Account · Workers Scripts · Edit": { key: "workers_scripts", type: "edit" },
  "Account · Account Analytics · Read": { key: "account_analytics", type: "read" },
  "Account · Account Settings · Read": { key: "account_settings", type: "read" },
  "User · Memberships · Read": { key: "memberships", type: "read" },
  "User · User Details · Read": { key: "user_details", type: "read" },
} });
/** The page where the person makes the read-only token, its one right already chosen (the
 *  provider's documented address, read on 01/10/2026). */
const READ_KEY_PAGE = `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=${encodeURIComponent('[{"key":"account_analytics","type":"read"}]')}&accountId=*&zoneId=all&name=${encodeURIComponent("Hypervibe read-only")}`;

export const meta = {
  capability: "clock",
  provider: PROVIDER,
  displayName: "Cloudflare Workers",
  secret: { item: "CLOUDFLARE", field: "api_token", env: ["CLOUDFLARE_API_TOKEN"], label: "the Cloudflare token" },
  keeps: { item: "HYPERVIBE_JOBS", label: "the clock's administration key" },
  // The token that can only read the account's analytics. The person makes it (the harness never
  // asks for the right to make tokens: its own would then be able to make stronger ones), and it
  // is kept next to the account's token.
  readSecret: { item: "CLOUDFLARE", field: "read_token", env: ["CLOUDFLARE_READ_TOKEN"], label: "the Cloudflare read-only token (Account Analytics: Read)", page: READ_KEY_PAGE },
  model: "dispatcher",
  minIntervalSeconds: 60,
  timezones: false,
  runsCode: true,
  region: null,
  narrowestAccess: "account",
  narrowestAccessProcedure: `${SETUP}#key`,
  implicit: {
    catchUp: "never: a minute missed while the platform was down is not run later, the next due minute runs",
    retries: "no: a run that failed waits for its next due minute",
    overlap: "alongside: each minute's run starts whatever the previous one is still doing",
  },
  costs: {
    checked: "2026-09-30",
    source: "https://developers.cloudflare.com/workers/platform/pricing/",
    free: "Free plan: 100,000 requests a day, 10 ms of CPU and 50 calls per run, 5 cron triggers per account. The clock takes one trigger for all its jobs.",
    billedWhen: ["the account moves to the Workers Paid plan, to go past the free plan's ceilings"],
    prices: [{ item: "Workers Paid, monthly minimum", amount: 5, currency: "USD", per: "month", source: "https://developers.cloudflare.com/workers/platform/pricing/" }],
    options: [],
  },
  unsupported: {
    // The whole clock is the person's Worker and its cron: removed in the provider's dashboard
    // once no project has a job on it (clock.mjs jobs --former), as the sheet says.
    retire: `${SETUP}#setup`,
    // The read-only token is the person's own make: revoking it is done where it was made.
    removeWatchAccess: `${SETUP}#read-key`,
    // No job this clock runs reads a key made for one project: there is none to renew.
    renewKeys: `${SETUP}#jobs`,
    // A worker runs the clock's own JavaScript, never an image of another tool.
    runImage: `${SETUP}#jobs`,
  },
  notApplicable: ["inventory", "snapshot"],
};

let ctx = { credential: () => null, keep: null, credentialOf: null, options: {}, fetchImpl: fetch, projectDir: process.cwd() };

export function configure({ credential, keep = null, credentialOf = null, options = {}, fetchImpl, projectDir } = {}) {
  ctx = { credential: credential ?? (() => null), keep, credentialOf, options: options ?? {}, fetchImpl: fetchImpl ?? fetch, projectDir: projectDir ?? process.cwd() };
}

// ── the clock's world ───────────────────────────────────────────────────────
const dir = () => ctx.options.dir ?? join(homedir(), ".hypervibe-jobs");
const workerName = () => ctx.options.workerName ?? WORKER_NAME;
const api = () => cloudflare({ token: ctx.credential(), fetchImpl: ctx.fetchImpl });
const held = () => ["wrangler.toml", "worker.js", "jobs.js"].every((f) => existsSync(join(dir(), f)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const where = (d) => `${d.project ?? "(account)"}/${d.task}`;

function recordedAccount() {
  try {
    return /^\s*account_id\s*=\s*"([0-9a-fA-F]{32})"\s*$/m.exec(readFileSync(join(dir(), "wrangler.toml"), "utf8"))?.[1] ?? null;
  } catch {
    return null;
  }
}

/** The account the clock lives on, never guessed (rule 5): the one the project's stack manifest
 *  names, else the one the clock's folder records, else the token's only account. `reason` when
 *  there is none: "no-account" (several, or none listed: it is to be chosen), "refused" (the
 *  token), "unreachable" (nothing could be read, rule 4). */
async function account() {
  const recorded = recordedAccount();
  if (ctx.options.accountId && recorded && recorded !== ctx.options.accountId) {
    // The API would be asked about one account while the deployment goes to another.
    return {
      id: null,
      reason: "no-account",
      detail: `This project names the clock of the account ${ctx.options.accountId}, but the clock's folder on this machine (${dir()}) belongs to the account ${recorded}: a clock on another account has a folder of its own (the \`dir\` of the clock entry in this machine's manifest, ~/.hypervibe/stack.json: a project's manifest never chooses the folder a clock deploys from).`,
    };
  }
  if (ctx.options.accountId) return { id: ctx.options.accountId };
  if (recorded) return { id: recorded };
  const seen = await api().accounts();
  if (seen.state === "read" && seen.accounts.length === 1) return { id: seen.accounts[0].id };
  if (seen.state === "read") {
    return {
      id: null,
      reason: "no-account",
      detail: `The Cloudflare token sees ${seen.accounts.length} accounts (${seen.accounts.map((a) => `${a.name} [${a.id}]`).join(", ")}): the clock's is chosen, never guessed.`,
    };
  }
  if (seen.state === "empty") {
    return { id: null, reason: "no-account", detail: "The Cloudflare token lists no account (it lacks the account membership permission): the clock's account is to be recorded." };
  }
  if (seen.state === "refused") return { id: null, reason: "refused", detail: "Cloudflare refused the token." };
  return { id: null, reason: "unreachable", detail: "Cloudflare's accounts could not be read (network, a limit, an error)." };
}

async function accountOrFail() {
  const a = await account();
  if (a.id) return a.id;
  if (a.reason === "unreachable") throw new ProviderError(EXIT.ERROR, `${a.detail} Nothing was changed (rule 4). Retry in a moment.`, { reason: a.reason, state: "unknown" });
  throw new ProviderError(EXIT.NOT_CONFIGURED, `${a.detail} Nothing was changed.`, { reason: a.reason, procedure: a.reason === "refused" ? `${SETUP}#key` : `${SETUP}#account` });
}

function needHeld() {
  if (held()) return;
  throw new ProviderError(
    EXIT.NOT_CONFIGURED,
    `No clock is set up on this account yet (and this machine holds no folder of one, ${dir()}): set it up first (clock.mjs setup). Nothing was changed.`,
    { reason: "absent", procedure: `${SETUP}#setup` },
  );
}

const unknownState = (what) =>
  new ProviderError(EXIT.ERROR, `The clock's state could not be read at Cloudflare (network, a limit, a refusal): ${what} (rule 4). Retry in a moment.`, { state: "unknown" });

/** The database modules that bring a backup job, and what they call a target's identifier.
 *  `options.jobModules`: recettes (other modules than the ones this harness ships). */
async function databases() {
  const jm = await import("../../runtime/job-modules.mjs");
  const shipped = (ctx.options.jobModules ?? (await jm.shippedJobModules())).filter((m) => m.capability === "db");
  const defaultProvider = (await jm.defaultProviders()).db ?? shipped[0]?.provider ?? null;
  const moduleOf = (provider) => shipped.find((m) => m.provider === (provider ?? defaultProvider)) ?? null;
  // What the account's watch reads: the database of this clock's stack only, so that no account
  // key of another provider is ever copied to this clock (jm.watchedDatabases). A recette that
  // brings its own modules says it with `options.watchedDatabases` (null: all of them).
  const names = ctx.options.watchedDatabases !== undefined ? ctx.options.watchedDatabases : ctx.options.jobModules ? null : await jm.watchedDatabases(PROVIDER);
  const watched = names ? shipped.filter((m) => names.includes(m.provider)) : shipped;
  return { shipped, watched, defaultProvider, moduleOf, targetIdOf: (provider) => moduleOf(provider)?.declaration?.targetId ?? null };
}

/** Why the CODE of the clock's folder is behind this harness: the worker, the modules' job
 *  files. Read on this machine alone: no provider, no key. */
async function codeBehind() {
  const reasons = [];
  if (readFileSync(join(dir(), "worker.js"), "utf8") !== readFileSync(join(SOURCE, "worker.js"), "utf8")) reasons.push("worker.js is behind this harness");
  const jm = await import("../../runtime/job-modules.mjs");
  for (const why of jm.jobModulesBehind(dir(), (await jm.jobFilesForThisMachine()).files)) reasons.push(why);
  return reasons;
}

/** What this machine holds of the clock, against this harness, without the provider and without
 *  the key: a line a dependency check says for free. Never a proof of what runs (status). */
export async function local() {
  if (!held()) return { heldHere: false, behind: null, reasons: [] };
  const reasons = await codeBehind();
  return { heldHere: true, behind: reasons.length > 0, reasons };
}

/** What the clock itself is made of at its provider, by kind and name: the account's, never a
 *  project's (rule 6). Whoever lists a project's resources to delete them leaves these out, even
 *  when a project's name is a word of theirs ("hypervibe" against "hypervibe-jobs"). The workers
 *  an earlier version left are the clock's too, until the person retires them. No key, no network. */
export function ownResources() {
  const names = new Set([workerName(), ...Object.values(LEGACY_NAMES), "db-backup-worker", ...legacyWorkerNames(ctx.options.legacyDirs)]);
  return [...names].map((name) => ({ kind: "cf-worker", name }));
}

/** Why the clock is behind this harness. A clock that says what code it runs is compared at the
 *  provider (rule 12: whichever machine deployed it); one deployed before it said so is compared
 *  through the folder that deployed it. Changing any of it is update's gesture alone (rule 10).
 *  @param {string|null} accountId  @param {object|null} now  what the provider shows (shown) */
async function behindReasons(accountId, now = null) {
  const reasons = [];
  if (readable(now)) {
    const harness = await harnessCode();
    if (now.codeHash !== harness.sha256) reasons.push(`the clock runs version ${now.codeVersion ?? "?"} of its code, this harness ships version ${harness.version}`);
  } else if (held()) {
    reasons.push(...(await codeBehind()));
    if (!attachesRegistry()) reasons.push("the clock does not carry its registry as a file of its own yet: it cannot be read back from another machine");
  }
  if (accountId && held() && !servesControlPlane() && (await api().subdomain(accountId)).state === "present") {
    reasons.push("the control plane (/status, /trigger) is off although the account has a workers.dev address");
  }
  return reasons;
}

/** A schedule the worker reads (worker.js, cronMatches): a field it cannot read never matches,
 *  and the job would never run, silently. */
const FIELDS = [["minute", 0, 59], ["hour", 0, 23], ["day of the month", 1, 31], ["month", 1, 12], ["day of the week", 0, 6]];
function scheduleProblem(expr) {
  const parts = String(expr ?? "").trim().split(/\s+/);
  if (parts.length !== 5) return "five fields";
  for (let i = 0; i < 5; i += 1) {
    const [name, min, max] = FIELDS[i];
    for (const part of parts[i].split(",")) {
      const m = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
      const lo = m?.[1] !== undefined ? Number(m[1]) : min;
      const hi = m?.[2] !== undefined ? Number(m[2]) : m?.[1] !== undefined && m?.[3] === undefined ? lo : max;
      if (!m || lo < min || hi > max || lo > hi || (m[3] !== undefined && Number(m[3]) < 1)) {
        return `the ${name} field ("${parts[i]}"): numbers from ${min} to ${max}, *, ranges a-b, lists and steps /n; no names`;
      }
    }
  }
  return null;
}

// ── the control plane, in wrangler.toml ─────────────────────────────────────
function servesControlPlane() {
  try {
    const m = /^\s*workers_dev\s*=\s*(true|false)\s*$/m.exec(readFileSync(join(dir(), "wrangler.toml"), "utf8"));
    return m ? m[1] === "true" : true;
  } catch {
    return false;
  }
}

const CONTROL_ON = [
  "# The control plane (/status, /trigger) answers on the account's workers.dev address, behind",
  "# the ADMIN_TOKEN secret. It is off only on an account that has no workers.dev subdomain.",
  "workers_dev = true",
];
const CONTROL_OFF = [
  "# This account has no workers.dev subdomain: wrangler refuses to deploy a worker that serves one,",
  "# so the clock answers to its cron trigger only, until the account registers a subdomain.",
  "workers_dev = false",
];

function switchControlPlaneOn() {
  const file = join(dir(), "wrangler.toml");
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  const at = lines.findIndex((l) => /^\s*workers_dev\s*=\s*false\s*$/.test(l));
  if (at < 0) return false;
  let from = at;
  while (from > 0 && /^\s*#/.test(lines[from - 1])) from -= 1;
  lines.splice(from, at - from + 1, ...CONTROL_ON);
  writeFileSync(file, lines.join("\n"));
  return true;
}

// ── the registry as a file of its own, in wrangler.toml ─────────────────────
// The deployment tool melts every imported file into one: the registry would sit inside the
// worker, where nothing reads it back. These lines make it travel as a file of its own too.
const ATTACH_KEY = [
  "# The registry travels as a file of its own, next to the bundled worker, so that any machine can",
  "# read it back at the provider: the clock is the account's, not one machine's.",
  "find_additional_modules = true",
];
const ATTACH_RULE = ["[[rules]]", 'type = "ESModule"', `globs = ["${REGISTRY_FILE}"]`, "fallthrough = true"];

function attachesRegistry() {
  try {
    const toml = readFileSync(join(dir(), "wrangler.toml"), "utf8");
    return /^\s*find_additional_modules\s*=\s*true\s*$/m.test(toml) && toml.split(/\r?\n/).some((l) => /^\s*globs\s*=\s*\[/.test(l) && l.includes(`"${REGISTRY_FILE}"`));
  } catch {
    return false;
  }
}

/** The folder's configuration made to attach the registry (a folder an earlier version wrote
 *  does not). True when it changed. A top-level key goes before the first table. */
function attachRegistry() {
  if (attachesRegistry()) return false;
  const file = join(dir(), "wrangler.toml");
  const lines = readFileSync(file, "utf8").split(/\r?\n/).filter((l) => !/^\s*find_additional_modules\s*=/.test(l));
  const firstTable = lines.findIndex((l) => /^\s*\[/.test(l));
  const trim = (a) => {
    while (a.length && a[a.length - 1].trim() === "") a.pop();
    return a;
  };
  const head = trim(firstTable < 0 ? lines : lines.slice(0, firstTable));
  const tail = trim(firstTable < 0 ? [] : lines.slice(firstTable));
  writeFileSync(file, [...head, ...ATTACH_KEY, "", ...tail, ...(tail.length ? [""] : []), ...ATTACH_RULE, ""].join("\n"));
  return true;
}

// ── versioning, deployment, confirmation ────────────────────────────────────
const git = (args) => spawnSync("git", args, { cwd: dir(), encoding: "utf8", windowsHide: true });

function ensureRepo() {
  if (existsSync(join(dir(), ".git"))) return;
  if (git(["init", "-b", "main"]).status !== 0 && git(["init"]).status !== 0) {
    throw new ProviderError(EXIT.ERROR, `git could not version the clock's folder (${dir()}): nothing was deployed.`);
  }
}

/** Every change of the clock's folder is a commit of its own repository. A machine without a git
 *  identity commits under the clock's own, for this folder only; a remote the person configured
 *  receives the commit, best effort. A commit that fails never stops a deployment: the registry
 *  the clock runs is the one read back at the provider, not the one git holds. */
function commit(message) {
  ensureRepo();
  git(["add", "-A"]);
  if (!(git(["status", "--porcelain"]).stdout || "").trim()) return;
  let r = git(["commit", "-m", message]);
  if (r.status !== 0 && /user\.(name|email)|Author identity unknown/i.test(`${r.stderr || ""}${r.stdout || ""}`)) {
    r = git(["-c", "user.name=Hypervibe", "-c", "user.email=jobs@hypervibe.local", "commit", "-m", message]);
  }
  if (r.status === 0 && (git(["remote"]).stdout || "").trim()) git(["push"]);
}

function wranglerReady() {
  if (typeof ctx.options.wranglerReady === "boolean") return ctx.options.wranglerReady;
  return spawnSync("wrangler --version", { encoding: "utf8", shell: true, windowsHide: true }).status === 0;
}

/** `wrangler deploy` of the clock's folder. The deployment says what it carries, in plain-text
 *  variables: the registry's fingerprint always, and the code's fingerprint and version exactly
 *  when the folder attaches the registry (the two come together: `readable` relies on it).
 *  The token goes through the environment, never the command line. `options.deploy`: recettes.
 *  @param {string} hash  @param {{sha256: string, version: number|null}} code */
function deploy(hash, code) {
  const attached = attachesRegistry();
  const vars = [[REGISTRY_VAR, hash], ...(attached ? [[CODE_VAR, code.sha256], ...(code.version === null ? [] : [[VERSION_VAR, String(code.version)]])] : [])];
  if (typeof ctx.options.deploy === "function") return ctx.options.deploy({ dir: dir(), hash, code: attached ? code.sha256 : null, version: attached ? code.version : null });
  // They reach a command line: fingerprints and a number, nothing else.
  if (!vars.every(([, v]) => /^[0-9a-f]{1,64}$/.test(v))) return { ok: false, reason: "wrangler deploy was not run: a deployment variable is neither a fingerprint nor a number" };
  const token = ctx.credential();
  const r = spawnSync(`wrangler deploy ${vars.map(([n, v]) => `--var ${n}:${v}`).join(" ")}`, {
    cwd: dir(),
    encoding: "utf8",
    shell: true,
    windowsHide: true,
    env: { ...process.env, CLOUDFLARE_API_TOKEN: token, CF_API_TOKEN: token },
  });
  if (r.status !== 0) return { ok: false, reason: `wrangler deploy failed: ${(r.stderr || r.stdout || "").slice(0, 400)}` };
  return { ok: true };
}

/** Rule 7: the deployed worker carries THIS registry, read back at Cloudflare. `patient`: a
 *  first deployment, or one wrangler said failed: Cloudflare may take a minute or two to show a
 *  worker it has just created (banc Enterprise of 10/12/2026: wrangler 4.157 answered « This
 *  Worker does not exist on your account » [10007] on a first deployment, two reads 20 and 30 s
 *  later could not read it, and minutes later the clock was there, deployed and up to date). */
async function confirm(accountId, hash, { patient = false } = {}) {
  const tries = patient ? ctx.options.patientConfirmTries ?? 12 : ctx.options.confirmTries ?? 4;
  const wait = patient ? ctx.options.patientConfirmWaitMs ?? 10000 : ctx.options.confirmWaitMs ?? 3000;
  let last = null;
  for (let i = 0; i < tries; i += 1) {
    last = await api().deployedRegistryHash(accountId, workerName());
    if (last.state === "read" && last.hash === hash) return { confirmed: true };
    if (i + 1 < tries) await sleep(wait);
  }
  return {
    confirmed: false,
    reason: last?.state === "read" ? "Cloudflare runs another registry than the one just deployed" : "the deployed clock could not be read back at Cloudflare",
  };
}

/** Deploys the folder over a clock whose state was READ (rule 4). `change` writes the registry,
 *  and only once that read succeeded: a clock that could not be read leaves the folder as it was.
 *  `now`: what the provider shows, when the caller already read it (workingCopy). */
async function deployRegistry(accountId, message, change, now = null) {
  const seen = now ?? (await shown(accountId));
  if (seen.state !== "deployed" && seen.state !== "absent") throw unknownState("nothing was changed");
  if (!wranglerReady()) throw new ProviderError(EXIT.NOT_CONFIGURED, "wrangler is not installed on this machine: /start-hypervibe-code installs it. Nothing was changed.", { procedure: `${SETUP}#setup` });
  const jm = await import("../../runtime/job-modules.mjs");
  const registryFile = join(dir(), REGISTRY_FILE);
  const before = existsSync(registryFile) ? readFileSync(registryFile) : null;
  if (change) change();
  try {
    jm.refuseWithoutBackups(readRegistry(dir()).registry, jm.folderCarries(dir()));
  } catch (e) {
    if (before) writeFileSync(registryFile, before);
    throw e;
  }
  // A clock that carries its registry keeps carrying it, whichever folder deploys: a folder an
  // earlier version wrote would otherwise send it without, and close it to every other machine.
  if (readable(seen)) attachRegistry();
  const { hash } = readRegistry(dir());
  const harness = await harnessCode();
  const sha256 = await folderCode();
  // The version of the code this folder sends: the harness's when it is the harness's code, the
  // one the clock already declared when the folder still holds that same code, unknown otherwise.
  const version = sha256 === harness.sha256 ? harness.version : seen.codeHash === sha256 ? seen.codeVersion ?? null : null;
  commit(message);
  const d = deploy(hash, { sha256, version });
  const first = seen.state === "absent";
  if (!d.ok) {
    // wrangler may say it failed while Cloudflare did take the deployment (a worker it has just
    // created, not visible yet to wrangler's last call): the clock is read back before anything
    // is concluded. Carrying THIS registry, it is deployed; otherwise the failure stands, and
    // `setup` run again picks up where this one stopped.
    const late = await confirm(accountId, hash, { patient: true });
    if (late.confirmed) return { confirmed: true, lateConfirmation: true, deployWarning: d.reason };
    throw new ProviderError(EXIT.ERROR, `${d.reason} The clock could not be read back afterwards either: it may still appear at Cloudflare in a few minutes. Run the same setup again then: it reads the clock first, and does again only what is missing.`, { reason: "deploy-unconfirmed" });
  }
  return confirm(accountId, hash, { patient: first });
}

// ── what the provider shows, and this machine's working copy (rule 12) ──────
// The provider is the truth, the clock's folder a working copy of it. Each deployment made from
// a folder that attaches the registry (attachesRegistry) carries, in plain-text variables, the
// fingerprint of its registry, the fingerprint of its code and its code's version; the registry
// itself travels as a file of its own, read back byte for byte. Any machine that holds the key
// can then read what the clock runs, make its own working copy of it, and change it without
// erasing what another machine did. A clock deployed before this carries none of it: only the
// machine that holds its folder can work on it, until that machine brings it up to date once.

/** The code this harness ships for the clock: its fingerprint, and its version, which says which
 *  of two codes is the newer. `options.harnessCode`: recettes (another version of the harness). */
async function harnessCode() {
  if (ctx.options.harnessCode) return ctx.options.harnessCode;
  if (!ctx.harness) {
    const cv = await import("../../runtime/code-version.mjs");
    ctx.harness = { sha256: await cv.harnessCodeFingerprint(), version: cv.recordedCodeVersion().version };
  }
  return ctx.harness;
}

/** The fingerprint of the code this machine's folder holds (what its next deployment sends). */
async function folderCode() {
  const cv = await import("../../runtime/code-version.mjs");
  return cv.folderCodeFingerprint(dir());
}

/** What the provider shows of the clock: whether it is there, and what its deployment says of
 *  itself (each null on a clock deployed before it said it). "unknown" when any of it could not
 *  be read: never taken for a clock that says nothing (rule 4). */
async function shown(accountId) {
  const s = await api().script(accountId, workerName());
  if (s.state !== "deployed") return { state: s.state };
  const d = await api().deployedState(accountId, workerName());
  if (d.state !== "read") return { state: "unknown" };
  return { state: "deployed", registryHash: d.registryHash, codeHash: d.codeHash, codeVersion: d.codeVersion };
}

/** Whether the deployed clock carries its registry as a file of its own: a deployment says what
 *  code it runs exactly when its folder attached the registry (deploy). */
const readable = (now) => now?.state === "deployed" && Boolean(now.registryHash) && Boolean(now.codeHash);

/** A clock that runs on the account and carries nothing to read back: its registry lives with the
 *  machine that deployed it. */
const heldElsewhere = (code = EXIT.NOT_CONFIGURED) =>
  new ProviderError(
    code,
    "A clock runs on this account, deployed by a version of the harness that kept its registry on the machine that set it up: nothing of it can be read nor changed from this machine yet. That machine brings it up to date once (clock.mjs update, there); any machine then works on it. Nothing was changed.",
    { reason: "held-elsewhere", procedure: `${SETUP}#elsewhere` },
  );

/** The registry the deployed clock carries, read back at the provider and checked against the
 *  fingerprint its deployment declares: {state: "read", bytes, registry}, "none" (it carries no
 *  such file), "mismatch" or "unknown". PARSED, never run. */
async function registryAtProvider(accountId, expected) {
  const f = await api().deployedFile(accountId, workerName(), REGISTRY_FILE);
  if (f.state === "none") return { state: "none" };
  if (f.state !== "read") return { state: "unknown" };
  if (hashOf(f.bytes) !== expected) return { state: "mismatch" };
  return { state: "read", bytes: f.bytes, registry: parseRegistry(f.bytes, "read back at Cloudflare") };
}

/** The registry the clock RUNS, for a read: this folder's when the provider shows the same one
 *  (or when the clock carries none to read back), the provider's otherwise. Never writes.
 *  `confirmed`: the provider shows this very registry (rule 7); else `why`. */
async function registryToRead(accountId, now) {
  const here = held();
  const local = here ? readRegistry(dir()) : null;
  // `unread`: the provider runs ANOTHER registry than this folder's, and it could not be read
  // (rule 4). A read shows the folder's and says so; a change is refused (workingCopy).
  const fromFolder = (why, unread = false) => ({ registry: local.registry, hash: local.hash, confirmed: false, why, source: "folder", ...(unread ? { unread: true } : {}) });
  if (now.state === "absent") {
    needHeld();
    return fromFolder("the clock's folder is here but its worker is not on the account: clock.mjs setup deploys it again");
  }
  if (now.state !== "deployed") {
    if (!here) throw unknownState("the clock was not read");
    return fromFolder("the deployed clock could not be read at Cloudflare");
  }
  if (here && now.registryHash && local.hash === now.registryHash) return { registry: local.registry, hash: local.hash, confirmed: true, source: "folder" };
  if (readable(now)) {
    const at = await registryAtProvider(accountId, now.registryHash);
    if (at.state === "read") return { registry: at.registry, bytes: at.bytes, hash: now.registryHash, confirmed: true, source: "provider" };
    if (at.state === "mismatch") {
      const why = "the registry read back at Cloudflare is not the one its deployment declares (the two fingerprints differ): a deployment is probably in progress";
      if (!here) throw new ProviderError(EXIT.ERROR, `The clock's registry could not be read: ${why}. Nothing was changed. Retry in a moment.`, { state: "unknown" });
      return fromFolder(why, true);
    }
    if (!here) throw at.state === "none" ? heldElsewhere() : unknownState("the clock's registry was not read");
    // "none": the deployment says what code it runs and carries no registry to read back: the
    // folder that deployed it is the only copy there is, as for a clock of an earlier version.
    if (at.state === "none") return fromFolder("Cloudflare runs another registry than the one this folder holds, and the clock carries none to read back");
    return fromFolder("Cloudflare runs another registry than the one this folder holds, and it could not be read back", true);
  }
  if (!here) throw heldElsewhere();
  return fromFolder(
    now.registryHash === null
      ? "the clock was deployed before it carried its registry's fingerprint: the next change through the harness confirms it"
      : "Cloudflare runs another registry than the one this folder holds",
  );
}

/** A clock whose code is neither this harness's nor the one this machine's folder holds: no
 *  change of its registry is deployed from here, since it would carry this machine's code with it
 *  (rule 10: the code changes by `update` alone, and never backwards). */
function otherVersion(now, harness) {
  const ahead = now.codeVersion !== null && now.codeVersion > harness.version;
  return new ProviderError(
    EXIT.ERROR,
    ahead
      ? `The clock runs a newer version of its code (${now.codeVersion}) than the harness of this machine ships (${harness.version}): update the harness on this machine first. Nothing was changed.`
      : `The clock runs another version of its code (${now.codeVersion ?? "unversioned"}) than this harness ships (${harness.version}), and this machine does not hold the code it runs: bring the clock up to date first (clock.mjs update, a gesture you confirm). Nothing was changed.`,
    { reason: ahead ? "ahead" : "behind", procedure: `${SETUP}#versions` },
  );
}

/** This machine's folder made a working copy of the clock the provider runs: scaffolded around the
 *  registry read back there, byte for byte. Nothing is deployed. */
async function takeOver(accountId, bytes) {
  const sub = await api().subdomain(accountId);
  // The folder's configuration says whether the clock serves its control plane: written from a
  // subdomain that could not be read, the next deployment could switch it off.
  if (sub.state !== "present" && sub.state !== "absent") throw unknownState("no working copy was made");
  // A folder that is not a clock's (some of its files only) and is versioned keeps what it held.
  if (existsSync(join(dir(), ".git"))) commit("clock: what this folder held before it became the working copy of the clock");
  await scaffold(accountId, sub.state === "present", null);
  writeRegistryBytes(dir(), bytes);
  commit("clock: working copy made from the registry read back at the provider");
}

/** The folder's CODE brought in step with this harness's, without deploying: done when the
 *  provider already runs that code (another machine brought the clock up to date). */
async function refreshCode() {
  copyFileSync(join(SOURCE, "worker.js"), join(dir(), "worker.js"));
  const jm = await import("../../runtime/job-modules.mjs");
  jm.syncJobModules(dir(), (await jm.jobFilesForThisMachine()).files);
  attachRegistry();
  commit("clock: the folder's code brought in step with the one the clock runs");
}

/**
 * Before a change: what the provider shows, and the registry to change, with this machine's folder
 * made a faithful working copy of it (rule 12). With `dryRun` nothing is written: the registry is
 * the one a real run would start from, and a refusal the real run would meet is met here too.
 * A refusal always comes before anything is written on this machine.
 * `anyCode`: the caller changes the code itself (update) and settles versions on its own.
 * @returns {Promise<{now: object, registry: object, hash: string, tookOver: boolean, synced: boolean}>}
 */
async function workingCopy(accountId, { dryRun = false, anyCode = false } = {}) {
  const now = await shown(accountId);
  if (now.state !== "deployed" && now.state !== "absent") throw unknownState("nothing was changed");
  const view = await registryToRead(accountId, now);
  // The provider runs another registry than this folder's and it could not be read: changing the
  // clock from the folder would erase it (rule 4).
  if (view.unread) throw new ProviderError(EXIT.ERROR, `The registry the clock runs could not be read (${view.why}): nothing was changed (rule 4). Retry in a moment.`, { state: "unknown" });
  const hadFolder = held();
  // The code first, before anything is written on this machine: a refusal leaves it as it was.
  let refresh = false;
  if (!anyCode && readable(now)) {
    const harness = await harnessCode();
    // A working copy made now would hold this harness's code.
    const mine = hadFolder ? await folderCode() : harness.sha256;
    if (mine !== now.codeHash) {
      if (harness.sha256 !== now.codeHash) throw otherVersion(now, harness);
      // The clock already runs this harness's code (another machine brought it up to date):
      // the folder's is brought in step, nothing of the clock changes.
      refresh = true;
    }
  }
  const tookOver = view.source === "provider" && !hadFolder;
  const synced = view.source === "provider" && hadFolder;
  if (!dryRun) {
    // What the folder held is kept in its history before any of it is replaced: an edit made
    // there by hand, a change whose deployment failed.
    if (hadFolder && (synced || refresh)) commit("clock: the folder as it was, before it is brought in step with the clock");
    if (tookOver) await takeOver(accountId, view.bytes);
    if (synced) {
      writeRegistryBytes(dir(), view.bytes);
      commit("clock: the registry read back at the provider (the clock was changed from another machine)");
    }
    if (refresh) await refreshCode();
  }
  const registry = !dryRun && view.source === "provider" ? readRegistry(dir()).registry : view.registry;
  return { now, registry, hash: view.hash, tookOver, synced };
}

// ── the secrets the clock holds ─────────────────────────────────────────────
/** Another module's credential, read the way this harness reads it. A closed vault is said,
 *  never taken for an absence. */
function readOther(secret, field) {
  if (!ctx.credentialOf || !secret) return { value: null, state: "not-here" };
  try {
    const v = ctx.credentialOf(secret)();
    const value = typeof v === "string" ? v : v?.[field] ?? null;
    return { value, state: value ? "read" : "missing" };
  } catch (e) {
    if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED) return { value: null, state: "vault-closed" };
    return { value: null, state: "missing" };
  }
}

/** The clock's own credential, as a read that says a closed vault instead of throwing. */
function ownCredential() {
  try {
    return { value: ctx.credential(), state: "read" };
  } catch (e) {
    return { value: null, state: e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED ? "vault-closed" : "missing" };
  }
}

async function putIfMissing(accountId, names, name, read) {
  if (names.includes(name)) return "present";
  const r = read();
  if (!r.value) return r.state === "vault-closed" ? "vault-closed" : "missing";
  return (await api().putSecret(accountId, workerName(), name, r.value)).ok ? "put" : "failed";
}

/** The key the account's watch job is given: the read-only token when the vault holds one that
 *  is what it must be (rule 3), the account's own otherwise, as it has always been. `access`
 *  says which one; `readKey`, why it is not the read-only one. */
async function watchJobKey(accountId) {
  const found = await checkedReadKey(accountId);
  if (found.state === "read") return { read: () => ({ value: found.value, state: "read" }), access: "read-only" };
  if (found.state === "vault-closed") return { read: () => ({ value: null, state: "vault-closed" }), access: null, readKey: "vault-closed" };
  return { read: ownCredential, access: "account", readKey: found.state === "not-here" ? "missing" : found.state };
}

/** What an answer says of the key the watch job was just given: which one, and, when it is the
 *  account's own, the section of the sheet that says how to give it one that only reads. Said
 *  only for a key this call put: what the clock already held cannot be read back. */
const watchKeySaid = (key) => ({
  access: { [WATCH_SECRET]: key.access },
  ...(key.readKey ? { readKey: key.readKey, readKeyProcedure: `${SETUP}#read-key` } : {}),
});

/** The clock's administration key (rule 2): in the vault, and on the clock, nowhere else. */
async function ensureAdminKey(accountId, names) {
  if (!ctx.keep) return "not-kept-here";
  let kept;
  try {
    kept = ctx.keep.read(ADMIN_FIELD);
  } catch {
    return "vault-closed";
  }
  const onClock = names.includes(ADMIN_SECRET);
  if (onClock && kept) return "kept";
  if (onClock) {
    // A clock set up before the contract: its key sits in the machine's environment. It moves to
    // the vault, and the one on the clock stays as it is.
    const legacy = typeof ctx.options.legacyAdminKey === "function" ? ctx.options.legacyAdminKey() : (await import("../../../_read-user-env.mjs")).readUserEnv(LEGACY_ADMIN_VAR);
    if (!legacy) return "held-elsewhere";
    try {
      ctx.keep.write(ADMIN_FIELD, legacy);
    } catch {
      return "vault-closed";
    }
    return "moved-to-vault";
  }
  // None on the clock: the vault's if it has one (a clock set up again), else a new one, kept in
  // the vault BEFORE it goes on the clock, so that it is never on the clock and nowhere else.
  const value = kept ?? randomBytes(32).toString("hex");
  if (!kept) {
    try {
      ctx.keep.write(ADMIN_FIELD, value);
    } catch {
      return "vault-closed";
    }
  }
  return (await api().putSecret(accountId, workerName(), ADMIN_SECRET, value)).ok ? "set" : "failed";
}

/** Whether the clock's administration key is where it must be (rule 2): on the clock AND in this
 *  machine's vault. "missing": one of the two lacks it, and `setup` puts it, without deploying
 *  (banc Enterprise of 10/12/2026: a first setup stopped before it, and a /start-hypervibe-code run again read
 *  the clock in step and never called setup). null when it cannot be said from here (no vault
 *  kept by this harness, a closed vault, the clock's secrets unread). */
async function adminKeyStanding(accountId) {
  if (!ctx.keep) return null;
  let kept;
  try {
    kept = ctx.keep.read(ADMIN_FIELD);
  } catch {
    return null;
  }
  const seen = await api().secretNames(accountId, workerName());
  if (seen.state !== "read") return null;
  return seen.names.includes(ADMIN_SECRET) && kept ? "kept" : "missing";
}

/** The clock's administration key, as this machine knows it. */
function adminKey() {
  try {
    return ctx.keep?.read(ADMIN_FIELD) || null;
  } catch {
    return null;
  }
}

/** The secrets a job needs on the clock that it does not hold yet (NAMES only). The module jobs'
 *  are put from their modules' credentials, read only when one is missing. */
async function secretsFor(accountId, job, db) {
  const seen = await api().secretNames(accountId, workerName());
  if (seen.state !== "read") return { secretsChecked: false };
  const put = [];
  const missing = [];
  const note = (name, state, required) => {
    if (state === "put") put.push(name);
    else if (state !== "present" && required) missing.push(name);
  };
  const declared = [...(job.secrets ?? []), ...(job.kind === "route" ? [projectSecretName(job.project)] : [])];
  for (const name of declared) note(name, seen.names.includes(name) ? "present" : "missing", true);
  const modules = job.kind !== "module" ? [] : job.module.job === "snapshot" ? db.shipped.filter((m) => m.provider === (job.module.provider ?? db.defaultProvider)) : db.watched;
  for (const mod of modules) {
    for (const [name, s] of Object.entries(mod.declaration?.secrets ?? {})) {
      // A key its module makes for ONE project is never a field of the account's key.
      if (s.issued) continue;
      // The account's watch reads every database module it can: a key missing only skips that part.
      const required = job.module.job === "snapshot" && s.required === true;
      note(name, await putIfMissing(accountId, seen.names, name, () => readOther(mod.secret, s.from)), required);
    }
  }
  let said = {};
  if (job.kind === "module" && job.module.job === "usage") {
    if (seen.names.includes(WATCH_SECRET)) note(WATCH_SECRET, "present", true);
    else {
      const key = await watchJobKey(accountId);
      const state = await putIfMissing(accountId, seen.names, WATCH_SECRET, key.read);
      note(WATCH_SECRET, state, true);
      if (state === "put") said = watchKeySaid(key);
    }
  }
  return { secretsChecked: true, secretsPut: put, missingSecrets: [...new Set(missing)], ...said };
}

// ── the verbs ───────────────────────────────────────────────────────────────
/** What this clock's management plane needs (scripts/clock/contract.mjs, amended on 17/10/2026,
 *  lot 8 step 8e): Wrangler, which deploys the clock's program and never signs in (the key it acts
 *  with comes from the vault each time it runs), and the account's token with this clock's lines.
 *  The read-only token is not one of them: the watch's own gesture has it made (meta.readSecret). */
export function requirements() {
  return {
    clis: [{
      name: "wrangler",
      label: "Wrangler",
      install: "installed by /start-hypervibe-code",
      // npm and not pnpm: the installers run during /start-hypervibe-code, before pnpm may be on the PATH; npm
      // ships with Node, which /start-hypervibe-code installs first. The same on every system.
      installs: { win32: { command: "npm install -g wrangler" }, darwin: { command: "npm install -g wrangler" }, linux: { command: "npm install -g wrangler" } },
      version: "wrangler --version",
      login: null,
      why: "deploys the clock's program; it never signs in: the key it acts with comes from the vault each time it runs",
    }],
    secrets: [{ ...meta.secret, rights: [...KEY_RIGHTS], page: KEYS_PAGE, fill: KEY_FILL, procedure: `${SETUP}#key` }],
  };
}

/** The alert channel a registry carries: the clock's own, or one borrowed from a job (a registry
 *  written before the contract), or none. */
function channelOf(registry) {
  if (registry?.alert?.recipient && registry.alert.senderEmail) return { channel: registry.alert, from: "clock" };
  for (const e of registry?.jobs ?? []) {
    const c = e?.config;
    if (c?.recipient && c?.senderEmail) {
      return { channel: { recipient: c.recipient, senderEmail: c.senderEmail, senderName: c.senderName ?? "Hypervibe", ...(c.emailProvider ? { emailProvider: c.emailProvider } : {}) }, from: "borrowed" };
    }
  }
  return { channel: null, from: null };
}

export async function status() {
  try {
    ctx.credential();
  } catch (e) {
    if (e?.code === EXIT.NOT_CONFIGURED) return { connected: false, account: null, state: "unknown", upToDate: null, reason: "no-key", detail: e.message, procedure: `${SETUP}#key` };
    throw e;
  }
  const a = await account();
  if (!a.id) {
    // What the person can do about it, when there is something: a read that failed is retried.
    const procedure = a.reason === "refused" ? `${SETUP}#key` : a.reason === "no-account" ? `${SETUP}#account` : null;
    return { connected: true, account: null, state: "unknown", upToDate: null, heldHere: held(), reason: a.reason, detail: a.detail, ...(procedure ? { procedure } : {}) };
  }
  const now = await shown(a.id);
  const here = held();
  const deployed = now.state === "deployed";
  // What can be said of the clock from this machine: it holds the folder, or the clock carries its
  // registry and says what code it runs (any machine reads it then, rule 12).
  const known = deployed && (here || readable(now));
  const harness = deployed ? await harnessCode() : null;
  // A clock that runs a NEWER code than this harness ships is not behind: bringing it "up to date"
  // from here would take it back. Said for what it is.
  const ahead = readable(now) && now.codeHash !== harness.sha256 && now.codeVersion !== null && now.codeVersion > harness.version;
  const behind = known && !ahead ? await behindReasons(a.id, now) : [];
  // "held-elsewhere": it runs, this machine holds no folder of it, and it carries nothing to read
  // back. The same word a change from here is refused with.
  const elsewhere = deployed && !known;
  const reason = now.state === "refused" ? "refused" : now.state === "unknown" ? "unreachable" : now.state === "absent" ? "absent" : elsewhere ? "held-elsewhere" : ahead ? "ahead" : behind.length ? "behind" : null;
  // The alert channel lives in the registry the clock runs, wherever that is read.
  let alert = null;
  try {
    if (known) alert = channelOf((await registryToRead(a.id, now)).registry);
    else if (here) alert = channelOf(readRegistry(dir()).registry);
  } catch {
    alert = null;
  }
  // An account that has never opened its Workers page has no workers.dev address yet (a new one,
  // typically): a clock made then has no control plane (/status, /trigger). The first opening of
  // that page in the dashboard registers it, with nothing to do on it (seen on 06/10/2026): the
  // sheet says how a skill opens it. Asked only of a clock to create, and of this machine's clock
  // whose control plane is off.
  const noAddress = (now.state === "absent" || (deployed && here && !servesControlPlane())) && (await api().subdomain(a.id)).state === "absent";
  const procedure = now.state === "refused" ? `${SETUP}#key` : elsewhere ? `${SETUP}#elsewhere` : ahead ? `${SETUP}#versions` : noAddress ? `${SETUP}#workers-dev` : null;
  // The administration key, on a clock this machine can work on: `setup` puts it when missing.
  const admin = known && !ahead ? await adminKeyStanding(a.id) : null;
  return {
    connected: true,
    account: a.id,
    state: now.state === "refused" ? "unknown" : now.state,
    upToDate: known ? !ahead && behind.length === 0 : null,
    heldHere: here,
    // Whether the deployed clock carries its registry: any machine that holds the key reads it
    // back and works on it. False on a clock deployed before it did (SETUP.md#elsewhere).
    ...(deployed ? { carriesRegistry: readable(now) } : {}),
    ...(reason ? { reason } : {}),
    ...(behind.length ? { behind } : {}),
    ...(procedure ? { procedure } : {}),
    ...(admin === "missing" ? { adminKey: "missing" } : {}),
    ...(alert ? { alert: alert.from === "clock" ? "set" : alert.from === "borrowed" ? "borrowed" : "missing" } : {}),
    // Where the alerts go: addresses, never a key, and the language they are written in (the
    // first of the contract's when the channel names none). What a skill tells the person, and
    // what lets one of the two be changed without asking for the other again.
    ...(alert?.channel ? { channel: { recipient: alert.channel.recipient, senderEmail: alert.channel.senderEmail, emailProvider: alert.channel.emailProvider ?? null, lang: ALERT_LANGUAGES.includes(alert.channel.lang) ? alert.channel.lang : ALERT_LANGUAGES[0] } } : {}),
  };
}

export async function limits() {
  return {
    plan: "unknown",
    checked: "2026-09-30",
    model: "dispatcher",
    minIntervalSeconds: 60,
    perRun: { ...PER_RUN },
    perDay: { requests: 100000 },
    triggers: { max: 5, perJob: false },
    monthly: "Free plan: 100,000 requests a day. Workers Paid: from 5 USD a month, 10,000 calls per run, 30 s of CPU per run (15 min for a schedule of an hour or more), 250 cron triggers.",
    sources: [
      "https://developers.cloudflare.com/workers/platform/limits/",
      "https://developers.cloudflare.com/workers/platform/pricing/",
      "https://developers.cloudflare.com/workers/configuration/cron-triggers/",
    ],
  };
}

/** The clock's alert channel as the registry keeps it (rule 9): what was given, over what the
 *  clock already had. A channel takes both addresses the first time; afterwards one of them, the
 *  email provider, or the language the alerts are written in (`lang`, amended on 23/10/2026),
 *  changes alone. A channel that names no language keeps naming none: its alerts are written in
 *  the contract's first. */
function alertOf(given, before) {
  const recipient = given.recipient ?? before?.recipient;
  const senderEmail = given.senderEmail ?? before?.senderEmail;
  if (!recipient || !senderEmail) {
    throw new ProviderError(EXIT.ERROR, "This clock has no alert channel yet: it takes both addresses, the one that receives the alerts and the one they are sent from. Nothing was set.");
  }
  if (given.lang !== undefined && !ALERT_LANGUAGES.includes(given.lang)) {
    throw new ProviderError(EXIT.ERROR, `The clock's alerts are written in ${ALERT_LANGUAGES.join(" or ")}, not "${given.lang}". Nothing was set.`);
  }
  const provider = given.emailProvider ?? before?.emailProvider;
  const lang = given.lang ?? before?.lang;
  // What the service asks for beyond the message (C1, 27/11/2026): given with the channel, kept
  // while the service stays the same one.
  const fields = given.fields ?? (given.emailProvider && given.emailProvider !== before?.emailProvider ? undefined : before?.fields);
  return { recipient, senderEmail, senderName: given.senderName ?? before?.senderName ?? "Hypervibe", ...(provider ? { emailProvider: provider } : {}), ...(lang ? { lang } : {}), ...(fields ? { fields } : {}), ...(before?.delivery && provider === before?.emailProvider ? { delivery: before.delivery } : {}) };
}

export async function setup({ dryRun = false, alert } = {}) {
  const accountId = await accountOrFail();
  const now = await shown(accountId);
  if (now.state !== "deployed" && now.state !== "absent") throw unknownState("nothing was created, nothing deployed");
  const here = held();
  // A clock that runs on the account while this machine holds no folder of it is NEVER created
  // over (rules 4 and 12). Either it carries its registry, and this machine makes its working copy
  // from it; or it was deployed before it did, and it lives with the machine that set it up.
  const takesOver = now.state === "deployed" && !here;
  if (takesOver && !readable(now)) throw heldElsewhere(EXIT.ERROR);
  const creates = !here && !takesOver;
  const sub = await api().subdomain(accountId);
  // What the clock runs, as a change would find it: a refusal the real run would meet (a clock
  // that runs another code than this harness, a registry that could not be read) is met here,
  // before anything is written or said.
  const running = creates ? null : now.state === "deployed" ? (await workingCopy(accountId, { dryRun: true })).registry : readRegistry(dir()).registry;
  const before = running ? channelOf(running) : { channel: null, from: null };
  // A channel borrowed from a job becomes the clock's own: every failure has one address. It
  // carries the description of how its service sends (C1, 27/11/2026), its module's, written
  // again with it whenever the channel is given (a channel of before the descriptions is
  // converted then, or at the next update).
  const channel = alert ? await withDelivery(alertOf(alert, before.channel)) : before.channel;
  const channelChanges = Boolean(channel) && (before.from !== "clock" || JSON.stringify(channel) !== JSON.stringify(before.channel));
  const reasons = [];
  if (creates) reasons.push("no clock on this account: it is created and deployed");
  else if (now.state === "absent") reasons.push("the clock's folder is here but its worker is not on the account: it is deployed again");
  if (!creates && channelChanges) {
    reasons.push(before.from === "borrowed" && !alert ? "the alert channel, borrowed from a job, becomes the clock's own" : before.channel ? "the alert channel changes" : "the alert channel is set");
  }
  if (here && !servesControlPlane() && sub.state === "present") reasons.push("the control plane (/status, /trigger) is switched on");
  const alertState = !channel ? "missing" : channelChanges ? "set" : "kept";
  // The administration key is put after the deployment, without one when nothing else changes.
  const adminMissing = !creates && now.state === "deployed" && (await adminKeyStanding(accountId)) === "missing";
  if (dryRun) {
    const said = adminMissing ? [...reasons, "the clock's administration key is not kept here and on the clock: it is put, without deploying"] : reasons;
    return { state: creates ? "would-create" : takesOver ? "would-take-over" : said.length ? "would-repair" : "existing", deployed: now.state === "deployed", reasons: said, alert: alertState };
  }
  if (!wranglerReady()) throw new ProviderError(EXIT.NOT_CONFIGURED, "wrangler is not installed on this machine: /start-hypervibe-code installs it. Nothing was created.", { procedure: `${SETUP}#setup` });

  // A new clock's folder is written now (its account was just read: there is none). An existing
  // one is first made a faithful working copy of what the provider runs (taken over, or brought
  // in step when another machine changed it); it changes only once deployRegistry has read the
  // clock again.
  let copy = null;
  if (creates) await scaffold(accountId, sub.state === "present", channel);
  else if (now.state === "deployed") copy = await workingCopy(accountId);
  const repair = () => {
    if (channelChanges) {
      const { registry } = readRegistry(dir());
      registry.alert = channel;
      writeRegistry(dir(), registry);
    }
    if (!servesControlPlane() && sub.state === "present") switchControlPlaneOn();
  };
  const confirmation = reasons.length ? await deployRegistry(accountId, creates ? "clock: created" : "clock: repaired by setup", creates ? null : repair, copy?.now ?? now) : {};
  const seen = await api().secretNames(accountId, workerName());
  const names = seen.state === "read" ? seen.names : null;
  const adminKeyState = names ? await ensureAdminKey(accountId, names) : "unknown";
  let alertKey = "no-channel";
  if (channel && !channel.emailProvider) alertKey = "provider-unknown";
  else if (channel && !names) alertKey = "unknown";
  else if (channel) {
    // The key's name on the clock and where this harness keeps it, as the email service's module
    // declares them (S29): a service without a module here has no key the clock could read.
    const sender = await alertKeyOf(channel.emailProvider);
    alertKey = sender ? await putIfMissing(accountId, names, sender.name, () => readOther(sender.secret, sender.secret.field)) : "provider-unknown";
  }
  // The clock is there, but something of it still needs the person: the sheet says what.
  const needsThePerson = ["held-elsewhere", "vault-closed", "failed"].includes(adminKeyState) || ["missing", "vault-closed", "failed", "provider-unknown"].includes(alertKey);
  return {
    // "taken-over": the clock ran already, this machine made its working copy of it; nothing was
    // deployed for that.
    state: creates ? "created" : copy?.tookOver ? "taken-over" : "existing",
    deployed: true,
    ...confirmation,
    reasons,
    alert: alertState,
    alertKey,
    adminKey: adminKeyState,
    ...(copy?.synced ? { synced: true } : {}),
    ...(needsThePerson ? { procedure: `${SETUP}#setup` } : {}),
  };
}

async function scaffold(accountId, controlPlane, channel) {
  mkdirSync(dir(), { recursive: true });
  copyFileSync(join(SOURCE, "worker.js"), join(dir(), "worker.js"));
  const template = readRegistry(SOURCE).registry;
  writeRegistry(dir(), { ...template, ...(channel ? { alert: channel } : {}) });
  const jm = await import("../../runtime/job-modules.mjs");
  jm.syncJobModules(dir(), (await jm.jobFilesForThisMachine()).files);
  writeFileSync(
    join(dir(), "wrangler.toml"),
    [
      `name = "${workerName()}"`,
      'main = "worker.js"',
      'compatibility_date = "2024-12-01"',
      `account_id = "${accountId}"`,
      ...(controlPlane ? CONTROL_ON : CONTROL_OFF),
      ...ATTACH_KEY,
      "",
      "[triggers]",
      'crons = ["* * * * *"]',
      "",
      ...ATTACH_RULE,
      "",
    ].join("\n"),
  );
  writeFileSync(join(dir(), ".gitignore"), ".wrangler/\nnode_modules/\n.dev.vars\n");
  writeFileSync(
    join(dir(), "README.md"),
    [
      "# hypervibe-jobs",
      "",
      "The shared clock of this account, managed by the Hypervibe harness (scripts/clock/clock.mjs).",
      "ONE Cloudflare worker, woken every minute (UTC), that runs the jobs of its registry: the",
      "scheduled routes of the sites, the databases' backups, the account's watch, the reminders.",
      "",
      "- `jobs.js` is the registry, versioned here. The harness changes it, deploys it, and reads it",
      "  back at Cloudflare before saying a job is registered.",
      "- The secrets (each project's CRON_SECRET, the keys the jobs declare, the clock's own) live in",
      "  Cloudflare's secret store and in the vault, never in this folder.",
      "- Live logs: from this folder, with the account's key read from the vault in the same command",
      "  (wrangler never signs in here): the harness's clock sheet gives that command, at the section",
      "  that `scripts/clock/clock.mjs logs` names.",
      "",
    ].join("\n"),
  );
}

/** A backup registered before targets named their provider answers to whichever provider the
 *  machine that deploys takes as its default. Named here, once, with the provider the harness knew
 *  before the seam (the database capability's fallback, jm.defaultProviders): no machine, and no
 *  project's folder, ever answers it with its own. True when one was named. */
function nameProviders(registry, provider) {
  if (!provider) return false;
  let named = false;
  for (const e of registry.jobs) {
    if (e.kind !== "snapshot") continue;
    for (const t of e.targets ?? []) {
      if (t.provider) continue;
      t.provider = provider;
      named = true;
    }
  }
  return named;
}

/**
 * What a real update would leave as it is and what it would open, said before the person agrees
 * (16/11/2026: a blank run gave the reasons and the fixes, and she had
 * to read the code to learn that her backups and their schedules stay, and that the control plane
 * opens). `stays`: the jobs with their schedules, and the alert channel; `opens`: what the
 * deployment switches on; `says`: the same in plain lines, to be shown as they are.
 */
async function updatePlan(accountId, view) {
  const db = await databases();
  const jobs = toJobs(view.registry, db).map((j) => ({ project: j.project, task: j.task, schedule: j.schedule, enabled: j.enabled }));
  const channel = channelOf(view.registry);
  const alert = channel.channel ? { recipient: channel.channel.recipient, from: channel.from } : null;
  const opens = [];
  const sub = await api().subdomain(accountId);
  // Open already when this machine's folder says so; unknown from a machine without the folder.
  const openNow = held() ? servesControlPlane() : null;
  const plane = sub.state === "present" ? { what: "control-plane", paths: ["/status", "/trigger"], address: `https://${workerName()}.${sub.subdomain}.workers.dev`, protectedBy: ADMIN_SECRET } : null;
  if (plane && openNow !== true) opens.push({ ...plane, ...(openNow === null ? { maybeOpenAlready: true } : {}) });
  const says = [
    jobs.length
      ? `Stays as it is: the ${jobs.length} task(s) the clock runs, with their schedules (${jobs.map((j) => `${j.project ?? "account"}/${j.task} at ${j.schedule}${j.enabled ? "" : ", paused"}`).join("; ")}).`
      : "Stays as it is: the clock carries no task yet.",
    alert
      ? `Stays as it is: the alert channel, to ${alert.recipient}${alert.from === "borrowed" ? " (today read from one task's settings; the update makes it the clock's own, same address)" : ""}.`
      : "No alert channel before, none after: failures go to nobody until one is set (clock.mjs setup --alert).",
    "Stays as it is: the clock's secrets (the projects' keys, its administration key) and its every-minute trigger.",
    ...(opens.length
      ? opens.map((o) => `Opens${o.maybeOpenAlready ? " (or stays open, this machine cannot tell)" : ""}: the control plane (${o.paths.join(" and ")}) at ${o.address}, which answers only with the clock's administration key (${o.protectedBy}): it lets a task be run now and the clock's state be read.`)
      : [plane ? `Stays as it is: the control plane (${plane.paths.join(" and ")}), already open at ${plane.address} behind the administration key (${plane.protectedBy}).` : "Opens nothing new."]),
    "Changes: the clock's code, brought up to this harness, in one deployment that is read back.",
  ];
  return { stays: { jobs, alert }, opens, says };
}

export async function update({ dryRun = false } = {}) {
  const accountId = await accountOrFail();
  const now = await shown(accountId);
  if (now.state !== "deployed" && now.state !== "absent") throw unknownState("nothing was changed");
  const harness = await harnessCode();
  // Never backwards (rule 10): a clock that runs a newer code than this harness ships is left as
  // it is, and the machine's harness is what gets updated.
  if (readable(now) && now.codeHash !== harness.sha256 && now.codeVersion !== null && now.codeVersion > harness.version) throw otherVersion(now, harness);
  // Read first: a clock nothing can be read of from here is said before anything is compared.
  const view = await registryToRead(accountId, now);
  const reasons = await behindReasons(accountId, now);
  // What the person gains, in words: the known defects of the code the clock runs now, when this
  // machine holds that very code.
  const holdsRunningCode = held() && (!readable(now) || (await folderCode()) === now.codeHash);
  const fixes = holdsRunningCode ? knownBugsIn(readFileSync(join(dir(), "worker.js"), "utf8")) : [];
  if (!reasons.length) {
    // The clock already runs this harness's code. A working copy that still holds an older one
    // (another machine brought the clock up to date) is brought in step: files of this machine
    // only, nothing of the clock changes; a blank run only says so. `local` then
    // stops saying this machine is behind.
    const stale = held() && readable(now) && (await folderCode()) !== now.codeHash;
    // A blank run writes nothing: it says the working copy is behind, and the real run (the one
    // the person agreed to) brings it in step. The 3.5.0 beta: the commit below
    // could push the folder to a remote the person configured.
    if (stale && dryRun) return { behind: false, updated: false, reasons, fixes, workingCopy: "stale" };
    if (stale) {
      commit("clock: the folder as it was, before it is brought in step with the clock");
      await refreshCode();
    }
    return { behind: false, updated: false, reasons, fixes, ...(stale ? { workingCopy: "refreshed" } : {}) };
  }
  if (dryRun) return { behind: true, updated: false, reasons, fixes, ...(await updatePlan(accountId, view)) };
  // The working copy first, whatever code it holds: this is the gesture that changes the code.
  const copy = now.state === "deployed" ? await workingCopy(accountId, { anyCode: true }) : { now };
  const jm = await import("../../runtime/job-modules.mjs");
  const { files, modules } = await jm.jobFilesForThisMachine();
  if (held()) jm.refuseWithoutBackups(readRegistry(dir()).registry, (provider) => modules.some((m) => m.capability === "db" && m.provider === provider));
  const db = await databases();
  const controlPlane = (await api().subdomain(accountId)).state === "present";
  // The descriptions of how each service sends (C1, 27/11/2026), read before the registry is
  // written: a channel of before them is converted on the way, since this deployment carries the
  // registry anyway (the program keeps reading such a channel, LEGACY_DELIVERIES).
  const deliveries = Object.fromEntries(await Promise.all((await alertSenders()).map(async (s) => [s.provider, await alertDeliveryOf(s.provider)])));
  const confirmation = await deployRegistry(
    accountId,
    "clock: brought up to the harness",
    () => {
      copyFileSync(join(SOURCE, "worker.js"), join(dir(), "worker.js"));
      jm.syncJobModules(dir(), files);
      // From now on the registry travels as a file of its own: any machine reads it back.
      attachRegistry();
      if (controlPlane) switchControlPlaneOn();
      const { registry } = readRegistry(dir());
      // A registry written before the contract kept its alert address inside a job: it becomes
      // the clock's own (rule 9) on the way, since this deployment carries the registry anyway.
      const borrowed = channelOf(registry);
      const owned = borrowed.from === "borrowed";
      if (owned) registry.alert = borrowed.channel;
      const p = registry.alert?.emailProvider;
      const described = Boolean(registry.alert && p && !registry.alert.delivery && deliveries[p]);
      if (described) registry.alert = { ...registry.alert, delivery: deliveries[p] };
      const named = nameProviders(registry, db.defaultProvider);
      if (owned || named || described) writeRegistry(dir(), registry);
    },
    copy.now,
  );
  // And the administration key such a clock left in the machine's environment moves to the vault
  // (rule 2): a run by hand looks for it there. Said, never an error: the clock runs without it.
  const seen = await api().secretNames(accountId, workerName());
  const adminKeyState = seen.state === "read" ? await ensureAdminKey(accountId, seen.names) : "unknown";
  return { behind: true, updated: true, reasons, fixes, ...confirmation, adminKey: adminKeyState, ...(copy.tookOver ? { tookOver: true } : {}), ...(copy.synced ? { synced: true } : {}) };
}

/** The clocks an earlier version left on this account (legacy.mjs), adopted into this one: their
 *  jobs join the registry, the keys their jobs need are put, the old workers are listed for the
 *  person to retire once this clock is seen running them (SETUP.md#legacy). Never deletes.
 *  The old folders stay until the person retires them, so this is run again: `unchanged` says
 *  the clock already carries all of it (what remains is the retiring), and what the clock
 *  already carries is never overwritten by the old workers' copy (legacy.mjs). */
export async function migrate({ dryRun = false } = {}) {
  const { found, skipped, present } = readLegacy(ctx.options.legacyDirs);
  const procedure = `${SETUP}#legacy`;
  // An old worker whose folder is still here with nothing to adopt (no database, no task left):
  // it holds one of the account's triggers for nothing, and nothing is waited for to retire it.
  const empty = present.filter((p) => !found.some((f) => f.legacy === p.legacy));
  const leftover = empty.length ? { empty } : {};
  // Reading the old folders needs no clock: "nothing to adopt" is said on any machine.
  if (!found.length) return { migrated: [], skipped, nothing: true, ...leftover, ...(empty.length ? { procedure } : {}) };
  if (!held() && dryRun) {
    // Someone coming from before 2.5 has the old workers and no shared clock yet: what would be
    // adopted is said all the same, with what comes first (setting the clock up).
    return { migrated: applyLegacy({ version: 1, jobs: [] }, found, { accountId: null }), skipped, dryRun: true, needsSetup: true, ...leftover, procedure: `${SETUP}#setup` };
  }
  const accountId = await accountOrFail();
  // At blank, the plan is built on what this machine holds: no key, nothing asked of the
  // provider. The real run starts from the registry the clock runs (rule 12): from a machine that
  // has no folder of it, the clock is taken over on the way, and an account that has no clock
  // answers that it is set up first (7).
  const copy = dryRun ? { ...readRegistry(dir()), now: null } : await workingCopy(accountId);
  const { registry, hash: hashBefore } = copy;
  const before = JSON.stringify(registry);
  const migrated = applyLegacy(registry, found, { accountId });
  const unchanged = JSON.stringify(registry) === before;
  const retire = found.map((f) => ({ legacy: f.legacy, dir: f.dir }));
  if (dryRun) return { migrated, skipped, dryRun: true, ...(unchanged ? { unchanged: true, retire } : {}), ...leftover, ...(unchanged || empty.length ? { procedure } : {}) };
  const db = await databases();
  const seen = await api().secretNames(accountId, workerName());
  if (seen.state !== "read") throw unknownState("nothing was changed");
  const put = [];
  const missing = [];
  const note = (name, state, required) => {
    if (state === "put") put.push(name);
    else if (state !== "present" && required) missing.push(name);
  };
  const sources = new Set(found.map((f) => f.legacy));
  if (sources.has("backups")) {
    const mod = db.shipped.find((m) => m.provider === db.defaultProvider) ?? db.shipped[0];
    for (const [name, s] of Object.entries(mod?.declaration?.secrets ?? {})) {
      note(name, await putIfMissing(accountId, seen.names, name, () => readOther(mod.secret, s.from)), s.required === true);
    }
  }
  let watchKey = {};
  if (sources.has("watch")) {
    if (seen.names.includes(WATCH_SECRET)) note(WATCH_SECRET, "present", true);
    else {
      const key = await watchJobKey(accountId);
      const state = await putIfMissing(accountId, seen.names, WATCH_SECRET, key.read);
      note(WATCH_SECRET, state, true);
      if (state === "put") watchKey = watchKeySaid(key);
    }
  }
  const channel = registry.alert;
  const sender = channel?.emailProvider ? await alertKeyOf(channel.emailProvider) : null;
  if (sender) note(sender.name, await putIfMissing(accountId, seen.names, sender.name, () => readOther(sender.secret, sender.secret.field)), true);
  else if (channel?.emailProvider) missing.push(`the key of ${channel.emailProvider} (no module of that email service here)`);
  // A route's key cannot be read back from anywhere but the project: each is put from its .env.
  const routeSecrets = [...new Set(found.filter((f) => f.legacy === "routes").flatMap((f) => f.tasks.map((t) => t.secretName)))].filter((n) => !seen.names.includes(n));
  // Nothing joined and the provider shows this very registry: nothing to deploy. When it could not
  // be read, nothing is claimed (rule 7); when it runs another registry, the folder is deployed.
  let confirmation = null;
  if (unchanged && copy.now.state === "deployed" && copy.now.registryHash === hashBefore) confirmation = { confirmed: true };
  confirmation ??= await deployRegistry(accountId, `clock: adopt the clocks of an earlier version (${[...sources].join(", ")})`, () => writeRegistry(dir(), registry), copy.now);
  return {
    migrated,
    skipped,
    ...(unchanged ? { unchanged: true } : {}),
    ...confirmation,
    secretsPut: put,
    missingSecrets: [...new Set(missing)],
    ...watchKey,
    routeSecrets,
    retire,
    ...leftover,
    procedure,
  };
}

/** The keys the clock's module jobs declare, the watch's and the alert channel's, put AGAIN from
 *  where this harness keeps them: a key renewed in the vault reaches the clock (defect 2). The
 *  watch job's key is the read-only token as soon as the vault holds one: this is the gesture that
 *  takes the account's own token off a clock that has held it since it was set up (rule 3). */
export async function refreshSecrets() {
  const accountId = await accountOrFail();
  const now = await shown(accountId);
  if (now.state !== "deployed" && now.state !== "absent") throw unknownState("no key was written");
  // Which keys the jobs need is read in the registry the clock runs, from any machine.
  const { registry } = await registryToRead(accountId, now);
  const seen = await api().secretNames(accountId, workerName());
  if (seen.state !== "read") throw unknownState("no key was written");
  const db = await databases();
  const jobsNow = toJobs(registry, db);
  const backups = new Set(jobsNow.filter((j) => j.kind === "module" && j.module.job === "snapshot").map((j) => j.module.provider ?? db.defaultProvider));
  const watch = jobsNow.some((j) => j.kind === "module" && j.module.job === "usage");
  const put = [];
  const missing = [];
  const again = async (name, read, required) => {
    const r = read();
    if (!r.value) {
      if (required) missing.push(r.state === "vault-closed" ? `${name} (vault closed)` : name);
      return;
    }
    if ((await api().putSecret(accountId, workerName(), name, r.value)).ok) put.push(name);
    else missing.push(name);
  };
  for (const mod of db.shipped.filter((m) => backups.has(m.provider) || (watch && db.watched.includes(m)))) {
    for (const [name, s] of Object.entries(mod.declaration?.secrets ?? {})) {
      if (s.issued) continue;
      await again(name, () => readOther(mod.secret, s.from), backups.has(mod.provider) && s.required === true);
    }
  }
  let said = {};
  if (watch) {
    const key = await watchJobKey(accountId);
    await again(WATCH_SECRET, key.read, true);
    if (put.includes(WATCH_SECRET)) said = watchKeySaid(key);
    else if (key.readKey) said = { readKey: key.readKey, readKeyProcedure: `${SETUP}#read-key` };
  }
  const channel = channelOf(registry).channel;
  const sender = channel?.emailProvider ? await alertKeyOf(channel.emailProvider) : null;
  if (sender) await again(sender.name, () => readOther(sender.secret, sender.secret.field), true);
  else if (channel?.emailProvider) missing.push(`the key of ${channel.emailProvider} (no module of that email service here)`);
  return { put, missing, ...said };
}

/** What the keys a job reads on the clock can reach, for those that say it (rule 3): a route's
 *  own secret, its project; a module job's keys, what their module declares. */
function heldBy(job, db) {
  if (job.kind === "route") return [{ secret: projectSecretName(job.project), reaches: "project" }];
  if (job.kind !== "module") return [];
  const modules = job.module.job === "snapshot" ? db.shipped.filter((m) => m.provider === (job.module.provider ?? db.defaultProvider)) : db.watched;
  const out = [];
  for (const mod of modules) {
    for (const [name, s] of Object.entries(mod.declaration?.secrets ?? {})) if (s.reaches && !s.issued && !out.some((h) => h.secret === name)) out.push({ secret: name, reaches: s.reaches });
  }
  return out;
}

/** The secrets a job reads on the clock, by NAME: its own (a route's project secret), the ones
 *  its module declares as required, the key the account's watch reads the storage with. */
function requiredSecrets(job, db) {
  const names = [...(job.secrets ?? [])];
  if (job.kind === "module" && job.module.job === "snapshot") {
    for (const mod of db.shipped.filter((m) => m.provider === (job.module.provider ?? db.defaultProvider))) {
      for (const [name, s] of Object.entries(mod.declaration?.secrets ?? {})) if (s.required === true) names.push(name);
    }
  }
  if (job.kind === "module" && job.module.job === "usage") names.push(WATCH_SECRET);
  return [...new Set(names)];
}

export async function jobs({ project } = {}) {
  const accountId = await accountOrFail();
  // Rule 7: what is listed is what the clock runs only when Cloudflare says so. Rule 12: read at
  // the provider, from any machine, when the clock carries its registry.
  const view = await registryToRead(accountId, await shown(accountId));
  const db = await databases();
  // The keys each job reads and the clock does not hold: said by name, when their list could be
  // read (an unreadable list is not an empty one, rule 4: then nothing is said).
  const seen = await api().secretNames(accountId, workerName());
  const lacking = (j) => (seen.state === "read" ? requiredSecrets(j, db).filter((n) => !seen.names.includes(n)) : []);
  return toJobs(view.registry, db)
    .filter((j) => project === undefined || j.project === project)
    .map((j) => {
      const missing = lacking(j);
      const holds = heldBy(j, db);
      return { ...j, confirmed: view.confirmed, ...(view.why ? { why: view.why } : {}), ...(missing.length ? { missingSecrets: missing } : {}), ...(holds.length ? { holds } : {}) };
    });
}

export async function register(job, { dryRun = false, sharedSchedule = false } = {}) {
  if (job.timezone && job.timezone !== "UTC") {
    throw unsupported(PROVIDER, "a timezone", "This clock runs in UTC: write the schedule in UTC (and mind that summer time moves it by an hour).");
  }
  const problem = scheduleProblem(job.schedule);
  if (problem) throw new ProviderError(EXIT.ERROR, `This schedule cannot be read by the clock (${problem}): nothing was registered, a job it cannot read would never run.`);
  const accountId = await accountOrFail();
  // The registry the clock RUNS, this machine's folder made its working copy (rule 12); a dry run
  // writes nothing, and meets the refusals the real run would meet.
  const copy = await workingCopy(accountId, { dryRun });
  const { registry, hash: hashBefore, now } = copy;
  const before = JSON.stringify(registry);
  const db = await databases();
  if (job.kind === "module" && job.module.job === "snapshot") {
    // A provider that backs its databases up by itself (or keeps none) brings no job: an answer
    // of its own (6), with what its module says of it, and nothing is written.
    const provider = job.module.provider ?? db.defaultProvider;
    const own = db.targetIdOf(provider) ? null : await ownBackupsOf(provider);
    if (own) throw unsupported(provider, "backupJob", own);
    // A backup that asks of a run more than this clock's runs give would fail at every run:
    // refused (6), with what the database's own module says of its backups.
    const bringer = db.moduleOf(provider);
    const unmet = needsUnmet(bringer?.declaration?.needs, PER_RUN);
    if (unmet.length) {
      throw new ProviderError(EXIT.UNSUPPORTED, `A run of this clock does not give what a backup of this database asks (${unmet.join(", ")}): it would fail at every run. Nothing was registered.`, { verb: "backupJob", procedure: backupsSheetOf(bringer) ?? `${SETUP}#jobs` });
    }
    // This clock keeps ONE value under a key's name, whatever the project: a key its module makes
    // for one project alone has no place here, and the backup would run without it.
    if (Object.values(bringer?.declaration?.secrets ?? {}).some((s) => s.issued)) {
      throw new ProviderError(EXIT.UNSUPPORTED, "A backup of this database works with a key made for its project alone, and this clock keeps one value under a key's name, whatever the project: it cannot hold such a key. Nothing was registered.", { verb: "backupJob", procedure: backupsSheetOf(bringer) ?? `${SETUP}#jobs` });
    }
  }
  const applied = applyJob(registry, job, { ...db, accountId, sharedSchedule });
  const behind = await behindReasons(accountId, now);
  // Rule 9: a failure of this job, or a reminder, is mailed to the clock's alert channel; a clock
  // without one says so here rather than staying silent later.
  const alert = channelOf(registry).from;
  const extra = {
    ...(behind.length ? { behind } : {}),
    alert: alert === "clock" ? "set" : alert === "borrowed" ? "borrowed" : "missing",
    // The other projects whose job moved to this schedule with it (a schedule they share).
    ...(applied.moved?.length ? { moved: applied.moved } : {}),
    // What it took on this machine to work on the clock: its working copy made, or brought in step
    // with what another machine changed.
    ...(copy.tookOver ? { tookOver: true } : {}),
    ...(copy.synced ? { synced: true } : {}),
  };
  if (dryRun) return { registered: false, confirmed: false, job, replaced: applied.replaced, dryRun: true, ...extra };
  // The keys first: a job deployed before its secrets would run once without them.
  const secrets = await secretsFor(accountId, job, db);
  if (JSON.stringify(registry) === before) {
    // The registry the clock runs already carries exactly this job: nothing to write nor to
    // deploy. A clock of an earlier version, whose registry cannot be read back, is deployed
    // again below when it does not show this folder's registry, so that what is said registered
    // is what runs.
    if (now.state === "deployed" && now.registryHash === hashBefore) return { registered: true, confirmed: true, unchanged: true, job, replaced: true, ...secrets, ...extra };
  }
  const confirmation = await deployRegistry(accountId, `clock: ${applied.replaced ? "update" : "add"} ${where(job)}`, () => writeRegistry(dir(), registry), now);
  return { registered: confirmation.confirmed === true, ...confirmation, job, replaced: applied.replaced, ...secrets, ...extra };
}

export async function unregister(designated) {
  const accountId = await accountOrFail();
  const copy = await workingCopy(accountId);
  const { registry } = copy;
  if (!removeJob(registry, designated)) return { removed: false };
  return { removed: true, ...(await deployRegistry(accountId, `clock: remove ${where(designated)}`, () => writeRegistry(dir(), registry), copy.now)) };
}

/** Every job of a project, reminders included, in ONE deployment (rule 6). */
export async function remove({ project }) {
  const accountId = await accountOrFail();
  const copy = await workingCopy(accountId);
  const { registry } = copy;
  const removed = removeProject(registry, project, await databases());
  if (!removed.length) return { removed };
  return { removed, ...(await deployRegistry(accountId, `clock: remove the project ${project}`, () => writeRegistry(dir(), registry), copy.now)) };
}

export async function putSecret(name, value) {
  const accountId = await accountOrFail();
  const seen = await api().secretNames(accountId, workerName());
  if (seen.state !== "read") throw new ProviderError(EXIT.ERROR, `The clock's secrets could not be read at Cloudflare: ${name} was not written.`, { state: "unknown" });
  const r = await api().putSecret(accountId, workerName(), name, value);
  if (!r.ok) throw new ProviderError(EXIT.ERROR, `Cloudflare refused ${name}: ${r.error}.`);
  return { put: true, replaced: seen.names.includes(name) };
}

export async function removeSecret(name) {
  const accountId = await accountOrFail();
  const seen = await api().secretNames(accountId, workerName());
  if (seen.state !== "read") throw new ProviderError(EXIT.ERROR, `The clock's secrets could not be read at Cloudflare: ${name} was not removed.`, { state: "unknown" });
  if (!seen.names.includes(name)) return { removed: false };
  const r = await api().deleteSecret(accountId, workerName(), name);
  if (!r.ok) throw new ProviderError(EXIT.ERROR, `Cloudflare refused to remove ${name}: ${r.error}.`);
  return { removed: true };
}

/** Rule 1: what Cloudflare saw run. The clock ticks every minute: silent after half an hour.
 *  Worked out in watch/clock-pulse.mjs, which the watch ships: both say the same. */
export async function lastRuns({ since } = {}) {
  const accountId = await accountOrFail();
  const from = since ?? new Date(Date.now() - WINDOW_SECONDS * 1000).toISOString();
  return reading(await api().scheduledRuns(accountId, workerName(), from), Date.now());
}

// ── the key that can only read (rule 3), and the watch that reads with it (rule 1) ─────────────
/** The token the person made to READ the account's analytics, where this harness keeps it:
 *  {value, state}, state "read", "missing", "vault-closed" or "not-here". */
const readKey = () => readOther(meta.readSecret);

/** What a token that only reads the analytics must be given NOTHING of: each question is one only
 *  a broader token gets an answer to. `gives` is said of a token that got one. */
const READ_KEY_PROBES = [
  { path: (accountId) => `accounts/${accountId}/workers/scripts`, gives: "it is shown the account's workers, which a token that only reads the analytics is shown none of" },
  { path: (accountId) => `accounts/${accountId}/workers/subdomain`, gives: "Cloudflare answers it about the account's workers.dev address, which it refuses to a token that only reads the analytics" },
  { path: () => "zones?per_page=1", gives: "it is shown the account's domains, which a token that only reads the analytics is shown none of" },
];

/**
 * Whether a token filed as the clock's read-only key is what it must be: it reads the clock's
 * runs, AND the provider gives it nothing else. A token cannot say what it may do: it is asked
 * for things only a broader one is given (READ_KEY_PROBES). Cloudflare does not refuse a LIST to
 * a token that may not read it: it answers an empty one (seen for real on 02/10/2026, for the
 * account's workers and for its domains, where a single resource answers 403). So a list is
 * judged by what it shows, never by the fact that it was answered. Filing the account's own
 * token again is the likeliest mistake: caught before any call.
 * @returns {Promise<{ok: true}|{ok: false, reason: "not-bounded"|"refused"|"unreachable", detail: string}>}
 */
async function readKeyCheck(accountId, value) {
  if (value === ownCredential().value) return { ok: false, reason: "not-bounded", detail: "it is the account's own token, filed a second time" };
  const reader = cloudflare({ token: value, fetchImpl: ctx.fetchImpl });
  const runs = await reader.scheduledRuns(accountId, workerName(), new Date(Date.now() - WINDOW_SECONDS * 1000).toISOString());
  if (runs.state !== "read") return { ok: false, reason: runs.refused ? "refused" : "unreachable", detail: runs.error ?? "no answer" };
  for (const probe of READ_KEY_PROBES) {
    const r = await reader.call(probe.path(accountId));
    if (r.status === 401 || r.status === 403) continue;
    if (r.ok && Array.isArray(r.json?.result) && r.json.result.length === 0) continue;
    // No answer, or the provider's own failure: nothing was shown, and nothing was refused either.
    if (r.status === 0 || r.status === 429 || r.status >= 500) return { ok: false, reason: "unreachable", detail: r.error ?? `HTTP ${r.status}` };
    return { ok: false, reason: "not-bounded", detail: probe.gives };
  }
  return { ok: true };
}

/** The read-only key, checked, or why it cannot be used: never handed over unchecked. */
async function checkedReadKey(accountId) {
  const kept = readKey();
  if (kept.state !== "read") return { state: kept.state };
  const check = await readKeyCheck(accountId, kept.value);
  return check.ok ? { state: "read", value: kept.value } : { state: check.reason, detail: check.detail };
}

/** What a refusal of the read-only key says, by its state. */
function readKeyError(found, nothing) {
  if (found.state === "vault-closed") return new ProviderError(EXIT.LOCKED, `The vault is closed: open it, then retry. ${nothing}`);
  if (found.state === "unreachable") return new ProviderError(EXIT.ERROR, `The read-only token could not be checked at Cloudflare (${found.detail}). ${nothing} Retry in a moment.`, { state: "unknown" });
  if (found.state === "not-bounded") {
    return new ProviderError(EXIT.ERROR, `The token filed as the clock's read-only token is not one: ${found.detail}. ${nothing} Make one that only reads the account's analytics, and file it in its place.`, { reason: "not-bounded", procedure: `${SETUP}#read-key` });
  }
  if (found.state === "refused") {
    return new ProviderError(EXIT.ERROR, `Cloudflare refused the read-only token (${found.detail}): revoked, expired, or without the right to read the account's analytics. ${nothing}`, { reason: "refused", procedure: `${SETUP}#read-key` });
  }
  return new ProviderError(EXIT.NOT_CONFIGURED, `The clock has no read-only token yet: Cloudflare has the person make it (the harness never asks for the right to make tokens), and it is kept in the vault next to the account's. ${nothing}`, {
    reason: "no-read-key",
    procedure: `${SETUP}#read-key`,
    // What the window that files it is opened with: where the token goes, and the page that makes it.
    window: { item: meta.readSecret.item, field: meta.readSecret.field, page: meta.readSecret.page },
  });
}

/** What a watch runs: this module's own reading of the clock's runs, and the script that asks the
 *  provider with the watch's token. Carried next to this module (watch/). */
export function watch() {
  const read = (name) => readFileSync(join(HERE, "watch", name), "utf8");
  return {
    files: [
      { path: WATCH_SCRIPT, content: read("clock-watch.mjs") },
      { path: "clock-pulse.mjs", content: read("clock-pulse.mjs") },
    ],
    env: [WATCH_ENV.token, WATCH_ENV.space, WATCH_ENV.id],
    alertsOn: [
      "the clock could not be read at the provider",
      "the clock's last run is older than half an hour (it is woken every minute)",
      "the clock runs and every run of the last half hour failed (it can no longer send its own alerts)",
    ],
  };
}

/**
 * The key a watch reads the clock with: the read-only token the person made, kept in the vault
 * (meta.readSecret), handed over once it is checked. The harness cannot make it, nor a second one
 * (`rotate`): the person makes a new token and files it in the same place, then this is run
 * again. The answer carries the token under the names a watch reads (WATCH_ENV): it goes to a
 * script that files it in the same process, never to a command line.
 */
export async function watchAccess({ rotate = false, inspect = false } = {}) {
  const accountId = await accountOrFail();
  const now = await shown(accountId);
  if (now.state === "absent") throw new ProviderError(EXIT.NOT_CONFIGURED, "No clock is set up on this account yet: there is nothing to watch. Set it up first (clock.mjs setup).", { reason: "absent", procedure: `${SETUP}#setup` });
  if (now.state !== "deployed") throw unknownState("no key was handed over");
  const identifiers = [
    { name: WATCH_ENV.space, value: accountId, secret: false },
    { name: WATCH_ENV.id, value: workerName(), secret: false },
  ];
  const described = { scope: accountId, expiresAt: null, previousKeys: null, identifiers, takeBack: async () => {} };
  if (inspect) {
    const kept = readKey();
    // "existing": the vault holds one, as far as this machine can tell without asking the provider.
    return { ...described, existing: kept.state === "read" ? true : kept.state === "vault-closed" ? null : false, variables: [] };
  }
  if (rotate) {
    throw new ProviderError(
      EXIT.NOT_CONFIGURED,
      "The clock's read-only token is made by the person, at Cloudflare: to renew it, make a new one, file it in the vault in place of the old one, revoke the old one there, then run this again without asking for a new key. Nothing was changed.",
      { reason: "made-by-hand", procedure: `${SETUP}#read-key`, window: { item: meta.readSecret.item, field: meta.readSecret.field, page: meta.readSecret.page } },
    );
  }
  const found = await checkedReadKey(accountId);
  if (found.state !== "read") throw readKeyError(found, "No key was handed over.");
  return { ...described, existing: true, variables: [{ name: WATCH_ENV.token, value: found.value, secret: true }, ...identifiers] };
}


/** One run now, through the worker's control plane: its address read at Cloudflare, its key in
 *  the vault (rule 11). Without either, the procedure. */
export async function trigger(designated) {
  const accountId = await accountOrFail();
  // The job is looked up in the registry the clock runs, from any machine.
  const { registry } = await registryToRead(accountId, await shown(accountId));
  const found = locate(registry, designated);
  if (!found) throw new ProviderError(EXIT.NOT_FOUND, `The clock carries no job ${where(designated)}.`);
  if (found.entry.kind === "expiry") {
    throw unsupported(PROVIDER, "trigger (a reminder)", "A reminder goes out on its day, by itself: there is nothing to run by hand. The dates the clock watches: clock.mjs jobs.");
  }
  const sub = await api().subdomain(accountId);
  const key = adminKey();
  // Whether the clock serves its control plane is written in the folder. A machine without one
  // asks: the clock answers on the account's address whenever setup or update found one.
  const serves = held() ? servesControlPlane() : true;
  if (!serves || sub.state !== "present" || !key) throw unsupported(PROVIDER, "trigger", `${SETUP}#trigger`);
  const target = found.target ? `&target=${encodeURIComponent(designated.project)}` : "";
  let res;
  try {
    res = await ctx.fetchImpl(`https://${workerName()}.${sub.subdomain}.workers.dev/trigger?name=${encodeURIComponent(found.entry.name)}${target}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
    });
  } catch (e) {
    throw new ProviderError(EXIT.ERROR, `The clock did not answer (${e?.message || e}).`);
  }
  if (res.status === 401) throw new ProviderError(EXIT.ERROR, "The clock refused the administration key this machine holds: the two no longer match.", { procedure: `${SETUP}#trigger` });
  if (res.status !== 202) throw new ProviderError(EXIT.ERROR, `The clock did not start the run (HTTP ${res.status}).`);
  return { started: true, at: new Date().toISOString() };
}

/** What can be read from here of what the jobs did (16/11/2026: the
 *  verb answered a pointer to the sheet and nothing else). Cloudflare keeps no copy of what a run
 *  printed (the clock does not switch its log retention on): that is read live only, by the
 *  sheet's procedure. What it does keep is how each run ended: those are read and given as
 *  `lines`, and `why` says plainly what is missing and why. */
export async function logs({ job, since } = {}) {
  const procedure = `${SETUP}#logs`;
  const printed = "Cloudflare keeps no copy of what the tasks printed (a backup's \"+rolling\" lines, for instance): the clock does not switch its log retention on, so that output is read only live, while a run happens, by the procedure.";
  let r;
  try {
    r = await lastRuns(since ? { since } : {});
  } catch (e) {
    return { lines: [], readable: false, why: `${printed} And how the runs ended could not be read either: ${e?.message ?? e}.`, procedure };
  }
  if (r.state === "unknown") return { lines: [], readable: false, why: `${printed} And how the runs ended could not be read either (${r.reason ?? "no reason given"}).`, procedure };
  const end = (x) => (x.ok === true ? "ended well" : x.ok === false ? "did not end well" : "end not reported");
  const lines = r.runs.slice(0, 30).map((x) => `${x.at} run of the clock${x.cron ? ` (${x.cron})` : ""}: ${end(x)}${x.count > 1 ? ` (${x.count} invocations)` : ""}`);
  const note = job ? ` Cloudflare records the clock's runs, not each task's: these lines are every run of the clock, ${job.project ?? "account"}/${job.task} included.` : "";
  return {
    lines,
    readable: "outcomes",
    why: `${lines.length ? "These lines are how the clock's runs ended, as Cloudflare recorded them." : "Cloudflare recorded no run of the clock in this span."}${r.basis === "invocations" ? " Read from the worker's invocations: its record of scheduled runs is empty." : ""}${note} ${printed}`,
    procedure,
  };
}

export async function slots() {
  const accountId = await accountOrFail();
  const r = await api().cronTriggers(accountId);
  const max = 5;
  return {
    used: r.used,
    max,
    // null: the count could not be read. Never taken for "none left", nor for "all free".
    left: r.used === null ? null : Math.max(0, max - r.used),
    // Who holds them: what the person looks at to free one.
    holders: r.holders ?? [],
    what: "cron triggers of the account (5 on the free plan); the clock takes one for all its jobs",
  };
}

async function toggle(designated, enabled) {
  const accountId = await accountOrFail();
  const copy = await workingCopy(accountId);
  const { registry, now } = copy;
  const found = locate(registry, designated);
  if (!found) throw new ProviderError(EXIT.NOT_FOUND, `The clock carries no job ${where(designated)}.`);
  // Code written before target pauses would still run a paused database or reminder. A clock
  // that says its code's version runs code that knows them; an older one is judged on the
  // folder that deployed it.
  if (found.target && !readable(now) && (await codeBehind()).some((r) => r.startsWith("worker.js"))) {
    throw new ProviderError(
      EXIT.ERROR,
      "The clock runs code that cannot pause one database or one reminder: bring it up to date first (clock.mjs update, a gesture you confirm), then pause it. Nothing was changed.",
      { reason: "behind" },
    );
  }
  setEnabled(registry, designated, enabled);
  return { enabled, ...(await deployRegistry(accountId, `clock: ${enabled ? "resume" : "pause"} ${where(designated)}`, () => writeRegistry(dir(), registry), now)) };
}

export const pause = (designated) => toggle(designated, false);
export const resume = (designated) => toggle(designated, true);

/** The clock's own consumption against limits(): the requests the account's workers answered
 *  today, which is what the free plan caps, and the cron triggers the account holds. A read that
 *  failed is said (`available: false`), never shown as zero. */
export async function quotas({ now = new Date() } = {}) {
  const accountId = await accountOrFail();
  const cap = await limits();
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const r = await api().workersRequests(accountId, dayStart.toISOString(), now.toISOString());
  const t = await api().cronTriggers(accountId);
  const metrics = [];
  if (r.state === "read") {
    metrics.push({ name: "Requêtes aujourd'hui", used: r.requests, limit: cap.perDay.requests, unit: "requêtes", scope: "account-day" });
    metrics.push({ name: "Erreurs aujourd'hui", used: r.errors, limit: null, unit: "erreurs", scope: "account-day" });
  }
  if (t.state === "read") metrics.push({ name: "Déclencheurs planifiés du compte", used: t.used, limit: cap.triggers.max, unit: "déclencheurs", scope: "account" });
  return {
    available: r.state === "read",
    metrics,
    note: r.state === "read" ? (r.requests === 0 ? "Aucune requête aujourd'hui." : null) : `Les statistiques de l'horloge n'ont pas pu être lues chez son fournisseur (${r.error ?? "sans réponse"}).`,
    checked: cap.checked,
  };
}

export async function rules() {
  return {
    lines: [
      "Scheduled tasks run on the account's shared clock (Cloudflare Workers, woken every minute, UTC): each calls the site's /api/cron/<task> route with the project's CRON_SECRET.",
      "Register, change or remove a task through the harness (/add-cron, clock.mjs), never in the clock's folder by hand.",
    ],
  };
}

export async function subprocessor() {
  return {
    key: "cloudflare-workers",
    entry: {
      key: "cloudflare-workers",
      name: "Cloudflare, Inc.",
      address: "101 Townsend Street, San Francisco, CA 94107, USA",
      country: "US",
      purpose: "Exécution des tâches planifiées du site (horloge partagée du compte) : appel des routes planifiées, sauvegardes des bases, alertes",
      dataTypes: ["Adresses des routes planifiées", "Journaux d'exécution des tâches"],
      retention: "Journaux d'exécution lus en direct, non conservés (l'horloge n'active pas leur conservation chez Cloudflare)",
      legalBasis: "Exécution du contrat (art. 6.1.b RGPD)",
      isEUResident: false,
      transferMechanism: "Clauses contractuelles types (CCT)",
      privacyUrl: "https://www.cloudflare.com/privacypolicy/",
      i18n: {
        en: {
          purpose: "Running the site's scheduled tasks (the account's shared clock): scheduled routes, database backups, alerts",
          dataTypes: ["Addresses of the scheduled routes", "Execution logs of the tasks"],
          retention: "Execution logs read live, not kept (the clock does not switch their retention on at Cloudflare)",
          legalBasis: "Contract performance (Art. 6.1.b GDPR)",
          transferMechanism: "Standard Contractual Clauses (SCC)",
        },
      },
    },
  };
}
