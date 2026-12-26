#!/usr/bin/env node
// make-key.mjs - The Scaleway account's key, made by the harness itself once the person signs in
// (decision of the author, 23/11/2026: the key's eleven lines ticked by hand in the console were where
// people got stuck). The module declares it (`make` on meta.secret), scripts/stack/account-keys.mjs
// passes it on, and /start-hypervibe-code runs it before falling back to the recipe by hand (scripts/stack/START.md).
//
//   node make-key.mjs [--item SCALEWAY] [--service Scaleway] [--timeout-minutes 8] [--vault-item <name>]
//   node make-key.mjs --renew [the same options]
//   node make-key.mjs --refresh-rules [--item SCALEWAY] [--timeout-minutes 8] [--vault-item <name>]
//
// --vault-item files the key under another name than the stack's item (a real trial that must not
// touch the person's own key); the lines are always those of --item.
//
// --refresh-rules (decision of the author, 27/11/2026): the key the vault holds already, made before a
// module of the stack needed one more line (a sending domain's line, for one), is given the stack's
// lines of today. No key ever gives itself rights: the person signs in as at the start, and with the
// sign-in's key the policies of the application that bears the vault's key are found and the lines they
// lack added to their rules (the rules already there stay, whoever wrote them: Scaleway replaces a
// policy's rules whole, so they are read first, and a policy that cannot be read is not written), a
// missing one made for that application. No key is made, the vault is
// not written, the vault's key keeps its value; the sign-in's key is deleted as always. A policy of
// that name borne by another application, or a vault key borne by a person, is never touched.
//
// --renew (22/12/2026): the key the vault holds is refused by Scaleway (a key ends after a year by
// default, or was deleted), and is made again. The vault's key is tried FIRST, and only Scaleway's own
// refusal of it (401) opens the way: a vault that does not answer, a network down, an error of
// Scaleway's, a key that works or that only lacks rights change nothing. The new key is for the same
// application as before, so what names that application keeps working; it is tried at Scaleway, then
// written in the vault in one go and read back. Until then the vault keeps the old values, and they are
// put back if the writing went wrong. The old key, already refused, is then deleted at Scaleway.
//
// What it does, in this order, and nothing more:
//   1. the vault must be open (2 or 3 otherwise, before anything is made);
//   2. Scaleway's command line, a PINNED version whose SHA-256 is written below for every system
//      (never read from the same place as the file), downloaded from Scaleway's own releases on
//      GitHub into ~/.hypervibe/bin, kept for the next time;
//   3. `scw login`: the person signs in in the browser; the command line makes a key of the PERSON
//      (one day, in a configuration file of its own, in a folder made for this run);
//   4. with that key, the IAM application `hypervibe`, its two policies (the stack's lines, each
//      scope read at Scaleway: the Projects' lines on the organisation, the organisation's lines on
//      the organisation) and the application's key, filed in the vault (access key, secret key, the
//      application's identifier);
//   5. ALWAYS, whatever happened: the person's key made by the sign-in is deleted at Scaleway, and its
//      configuration file with it. It holds every right of the account's owner: it never outlives
//      this run.
//
// Tried for real on 23/11/2026 (Windows, CLI 2.66.0): sign-in, application, both policies, key, every
// service of a Project opened by the new key, everything taken back.
//
// Prints one JSON object. Exit: 0 made (or, with --refresh-rules, the rules written) | 2 vault
// locked | 3 vault session expired | 9 the vault already holds this key (nothing done: /start-hypervibe-code
// validates it instead; --refresh-rules gives it its missing lines; `refused: true`: Scaleway refuses
// it, --renew makes it again) | 4 --refresh-rules or --renew, and the vault holds no key | 1 anything else (said; the recipe by hand remains,
// scripts/host/providers/scaleway/SETUP.md#key).

import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "..", "..");

/** The command line's version, and the SHA-256 of each file Scaleway publishes for it (its own
 *  SHA256SUMS of v2.66.0, read on 23/11/2026). A new version is a decision: its sums are copied here
 *  with it, and the recette checks every system has one. */
export const CLI = Object.freeze({
  version: "2.66.0",
  sums: Object.freeze({
    "windows-x64": "5ad685351324b746b7601bd3db5319f6e9619b4919ca5378322d2874512c4138",
    "windows-arm64": "05f3b7621e6de6da8592a0d18badb385b65c853f9a16d18fb68d684ce888c28a",
    "darwin-x64": "82554330a661b8c70acf4ed4f0af0dad074a37bfd712cbc6c28a3c8962939ce1",
    "darwin-arm64": "30fcdcb46f50839f857bdca487859528b8bac031bce0bf2dfa78ff5f56bbed81",
    "linux-x64": "4d7891fe42ea4d4507fc50df678e9acc000d00780074fb38618ea69d0789fb14",
    "linux-arm64": "74bd47e655e2ca0083788caa5097b87a99daba6bc98f139313e695b254990db3",
  }),
});

/** The release's file for a system, and where it comes from. */
export function cliAsset(platform = process.platform, arch = process.arch) {
  const os = { win32: "windows", darwin: "darwin", linux: "linux" }[platform];
  const cpu = { x64: "amd64", arm64: "arm64" }[arch];
  const key = `${os}-${arch}`;
  if (!os || !cpu || !CLI.sums[key]) return null;
  const name = `scaleway-cli_${CLI.version}_${os}_${cpu}${os === "windows" ? ".exe" : ""}`;
  return { key, name, sha256: CLI.sums[key], url: `https://github.com/scaleway/scaleway-cli/releases/download/v${CLI.version}/${name}` };
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** The command line, installed or already there with the right sum. Never run unchecked. */
export async function ensureCli({ home = homedir(), fetchImpl = fetch, platform = process.platform, arch = process.arch, asset = cliAsset(platform, arch) } = {}) {
  if (!asset) throw Object.assign(new Error(`Scaleway's command line is not published for this system (${platform} ${arch}).`), { code: 1 });
  const dir = join(home, ".hypervibe", "bin");
  const path = join(dir, platform === "win32" ? "scw.exe" : "scw");
  if (existsSync(path) && sha256(readFileSync(path)) === asset.sha256) return { path, version: CLI.version, installed: false };
  const res = await fetchImpl(asset.url, { redirect: "follow", signal: AbortSignal.timeout(180000) });
  if (!res.ok) throw Object.assign(new Error(`Scaleway's command line could not be downloaded (${res.status} from github.com/scaleway/scaleway-cli).`), { code: 1 });
  const buf = Buffer.from(await res.arrayBuffer());
  const got = sha256(buf);
  if (got !== asset.sha256) throw Object.assign(new Error(`The downloaded command line is not the one Scaleway published (SHA-256 ${got.slice(0, 12)}… instead of ${asset.sha256.slice(0, 12)}…): it was not installed.`), { code: 1 });
  mkdirSync(dir, { recursive: true });
  const part = `${path}.${randomBytes(4).toString("hex")}.part`;
  writeFileSync(part, buf);
  if (platform !== "win32") chmodSync(part, 0o755);
  renameSync(part, path);
  return { path, version: CLI.version, installed: true };
}

/** `key: value` lines of the command line's configuration file (no nesting is read). */
export function readConfig(text) {
  return Object.fromEntries(
    String(text)
      .split(/\r?\n/)
      .map((l) => /^([a-z_]+):\s*(.*)$/.exec(l))
      .filter(Boolean)
      .map((m) => [m[1], m[2].trim().replace(/^"|"$/g, "")]),
  );
}

/** `scw login` in a configuration file of its own: the browser opens, the person signs in. */
function signIn({ cli, config, timeoutMinutes }) {
  return new Promise((resolve, reject) => {
    const child = spawn(cli, ["login", "-c", config, "expires-at=+1d"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const say = (chunk) => {
      // What the command line prints goes to the person (the address of the sign-in, when the
      // browser did not open); nothing secret is ever printed by `login`.
      process.stderr.write(chunk);
    };
    child.stdout.on("data", say);
    child.stderr.on("data", say);
    const timer = setTimeout(() => {
      child.kill();
      reject(Object.assign(new Error(`Nobody signed in to Scaleway within ${timeoutMinutes} minutes: nothing was made.`), { code: 1 }));
    }, timeoutMinutes * 60000);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(Object.assign(new Error(`Scaleway's command line could not start (${e.message}).`), { code: 1 }));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(Object.assign(new Error(`The sign-in to Scaleway did not end well (the command line ended with ${code}): nothing was made.`), { code: 1 }));
    });
  });
}

/** Each line's scope, read at Scaleway: "projects" or "organization" (the permission sets' own). */
export async function scopesOf({ secretKey, organizationId, fetchImpl = fetch, apiBase = "https://api.scaleway.com" }) {
  const scopes = {};
  for (let page = 1; page < 20; page += 1) {
    const res = await fetchImpl(`${apiBase}/iam/v1alpha1/permission-sets?organization_id=${organizationId}&page_size=100&page=${page}`, { headers: { "X-Auth-Token": secretKey }, signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw Object.assign(new Error(`Scaleway did not list its permission sets (${res.status}).`), { code: 1 });
    const sets = (await res.json()).permission_sets ?? [];
    for (const s of sets) scopes[s.name] = s.scope_type;
    if (sets.length < 100) break;
  }
  return scopes;
}

export const NAMES = Object.freeze({ application: "hypervibe", resources: "hypervibe-ressources", organisation: "hypervibe-organisation" });

/** A rule as it is sent back: what Scaleway lets one write, without the identifiers it adds. */
const ruleOf = (r) => ({
  permission_set_names: [...(r.permission_set_names ?? [])],
  ...(r.project_ids?.length ? { project_ids: [...r.project_ids] } : r.organization_id ? { organization_id: r.organization_id } : {}),
  ...(r.condition ? { condition: r.condition } : {}),
});

/** The rules a policy must have to hold `sets` on the whole organisation, everything it holds
 *  already kept (setRules replaces them all): null when it lacks nothing. */
export function rulesWith(held, sets, { organizationId, scopes }) {
  const rules = (held ?? []).map(ruleOf);
  const wide = rules.filter((r) => r.organization_id === organizationId && !r.condition);
  const lacking = sets.filter((name) => !wide.some((r) => r.permission_set_names.includes(name)));
  if (!lacking.length) return null;
  // A rule holds sets of one kind only (the Projects' or the organisation's): joined to one of the
  // same kind, else in a rule of their own.
  const home = wide.find((r) => r.permission_set_names.every((name) => scopes[name] === scopes[lacking[0]]));
  if (home) home.permission_set_names.push(...lacking);
  else rules.push({ permission_set_names: lacking, organization_id: organizationId });
  return rules;
}

/**
 * With the person's key: the application, its two policies and its key. `api` is the account's
 * client (storage/providers/s3/scaleway-account.mjs); `scopes` the lines' scopes read at Scaleway.
 * A line Scaleway does not know is refused before anything is made. The application and the
 * policies are found again by their names (twice is once), and a policy found keeps the rules it has;
 * a new key is made each time. `applicationId`: the application to make it for (a key made again is for
 * the one it had); a policy of the stack's name borne by another application is then left as it is.
 * @returns {Promise<{applicationId: string, accessKey: string, secretKey: string, expiresAt: string|null, rights: {projects: string[], organisation: string[]}, reused: string[], takeBack: () => Promise<void>}>}
 */
export async function makeApplicationKey({ api, organizationId, defaultProjectId, rights, scopes, applicationId = null }) {
  const unknown = rights.filter((r) => !scopes[r]);
  if (unknown.length) throw Object.assign(new Error(`Scaleway does not know ${unknown.join(", ")}: nothing was made (a line renamed at Scaleway is to be renamed in its module).`), { code: 1 });
  const projects = rights.filter((r) => scopes[r] === "projects");
  const organisation = rights.filter((r) => scopes[r] !== "projects");
  const reused = [];
  let app = applicationId ? { id: applicationId } : await api.findApplication(organizationId, NAMES.application);
  if (app) reused.push(applicationId ? "the application of the key it replaces" : `the application ${NAMES.application}`);
  else app = await api.createApplication(organizationId, NAMES.application, "Hypervibe: the key of this computer's projects (made by /start-hypervibe-code)");
  // The Projects' lines are given on the organisation: every Project, those to come included (a site
  // gets a Project of its own). A rule without a scope is refused by Scaleway (tried on 23/11/2026).
  for (const [name, sets] of [[NAMES.resources, projects], [NAMES.organisation, organisation]]) {
    if (!sets.length) continue;
    const policy = await api.findPolicy(organizationId, name);
    if (policy) {
      if (applicationId && policy.application_id && policy.application_id !== app.id) continue;
      const rules = rulesWith(await api.rulesOf(policy.id), sets, { organizationId, scopes });
      reused.push(`the policy ${name}`);
      if (policy.application_id !== app.id) await api.attachPolicy(policy.id, app.id);
      if (rules) await api.setRules(policy.id, rules);
    } else {
      const rules = [{ permission_set_names: sets, organization_id: organizationId }];
      await api.createPolicy({ organizationId, name, description: "Hypervibe: the lines of the stack's key (made by /start-hypervibe-code)", applicationId: app.id, rules });
    }
  }
  const made = await api.createKey({ applicationId: app.id, description: "Hypervibe (made by /start-hypervibe-code)", expiresAt: await api.keyExpiry(organizationId), defaultProjectId });
  return {
    applicationId: app.id,
    accessKey: made.accessKey,
    secretKey: made.secretKey,
    expiresAt: made.expiresAt ?? null,
    rights: { projects, organisation },
    reused,
    takeBack: () => api.deleteKey(made.accessKey),
  };
}

/**
 * With the person's key (--refresh-rules, 27/11/2026): the stack's lines added to what is there in the
 * policies of the application that bears the vault's key, `accessKey` (its access key, an
 * identifier, never its secret). No key is made. A line Scaleway does not know is refused before
 * anything is written; a vault key borne by a person, or a policy of that name another application
 * bears, is refused, and nothing is written.
 * @returns {Promise<{applicationId: string, policies: {name: string, state: "updated"|"unchanged"|"created"}[], rights: {projects: string[], organisation: string[]}}>}
 */
export async function refreshApplicationRules({ api, organizationId, accessKey, rights, scopes }) {
  const unknown = rights.filter((r) => !scopes[r]);
  if (unknown.length) throw Object.assign(new Error(`Scaleway does not know ${unknown.join(", ")}: nothing was written (a line renamed at Scaleway is to be renamed in its module).`), { code: 1 });
  const key = (await api.listKeys(organizationId)).find((k) => k.access_key === accessKey);
  if (!key) throw Object.assign(new Error(`The key the vault holds (${accessKey}) is not among this organisation's keys: it belongs to another account, or it was deleted. Nothing was written: make the key again (make-key.mjs --renew).`), { code: 1 });
  if (!key.application_id) throw Object.assign(new Error("The key the vault holds is borne by a person, not by an application: its rights are that person's, and are not written here. Nothing was written: make the stack's key (SETUP.md#key)."), { code: 1 });
  const projects = rights.filter((r) => scopes[r] === "projects");
  const organisation = rights.filter((r) => scopes[r] !== "projects");
  const plan = [];
  for (const [name, sets] of [[NAMES.resources, projects], [NAMES.organisation, organisation]]) {
    if (!sets.length) continue;
    const policy = await api.findPolicy(organizationId, name);
    if (policy && policy.application_id && policy.application_id !== key.application_id) {
      throw Object.assign(new Error(`The policy ${name} is borne by another application than the vault key's: it is not touched. Nothing was written; the recipe by hand says which lines to add (SETUP.md#rights).`), { code: 1 });
    }
    // Every policy is read before any is written: one that cannot be read stops the gesture whole.
    plan.push({ name, sets, policy, rules: policy ? rulesWith(await api.rulesOf(policy.id), sets, { organizationId, scopes }) : null });
  }
  const done = [];
  for (const { name, sets, policy, rules } of plan) {
    if (policy) {
      if (!policy.application_id) await api.attachPolicy(policy.id, key.application_id);
      if (rules) await api.setRules(policy.id, rules);
      done.push({ name, state: rules ? "updated" : "unchanged" });
    } else {
      await api.createPolicy({ organizationId, name, description: "Hypervibe: the lines of the stack's key (made by /start-hypervibe-code)", applicationId: key.application_id, rules: [{ permission_set_names: sets, organization_id: organizationId }] });
      done.push({ name, state: "created" });
    }
  }
  return { applicationId: key.application_id, policies: done, rights: { projects, organisation } };
}

/** The stack's lines and the vault's fields for the key, from the modules (account-keys.mjs). */
function keyOfStack(item) {
  const r = spawnSync(process.execPath, [join(SCRIPTS, "stack", "account-keys.mjs"), "--no-project", "--item", item], { encoding: "utf8" });
  if (r.status !== 0) throw Object.assign(new Error(`The stack's key could not be read (account-keys.mjs: ${String(r.stderr || r.stdout).slice(0, 200)}).`), { code: 1 });
  const entry = (JSON.parse(r.stdout).keys ?? []).find((k) => k.item === item);
  if (!entry) throw Object.assign(new Error(`No module of this computer's stack works with ${item}: there is no key to make.`), { code: 1 });
  return entry;
}

async function main() {
  const argv = process.argv.slice(2);
  const opt = (name, fallback) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback);
  const item = opt("--item", "SCALEWAY");
  const refresh = argv.includes("--refresh-rules");
  const vaultItem = opt("--vault-item", item);
  const service = opt("--service", "Scaleway");
  const timeoutMinutes = Number(opt("--timeout-minutes", "8"));
  const out = (o, code) => {
    console.log(JSON.stringify(o, null, 2));
    process.exit(code);
  };

  const vault = await import(pathToFileURL(join(SCRIPTS, "vault", "vault.mjs")).href);
  const state = vault.sessionStatus();
  if (state === "unresponsive") out({ made: false, reason: "the vault's tool did not answer in time: the vault is not closed, do not open it again; the computer may be too busy, run this again in a moment", vault: state }, 1);
  if (state !== "unlocked") out({ made: false, reason: `the vault is ${state}: open it, then run this again`, vault: state }, state === "expired" ? 3 : 2);
  const entry = keyOfStack(item);
  const fields = entry.fields ?? {};
  if (refresh) return refreshRules({ vault, entry, fields, vaultItem, timeoutMinutes, out });
  return makeKey({ vault, entry, fields, vaultItem, service, renew: argv.includes("--renew"), timeoutMinutes, out });
}

/** One field of the vault: {value}, {absent: true} for an item or a field that is not there (4, 5), or
 *  the answer to stop on. Any other failure is a vault that did not answer: never "no key". */
function readField(vault, vaultItem, field) {
  try {
    return { value: vault.getSecret(vaultItem, field) };
  } catch (e) {
    if (e?.code === 4 || e?.code === 5) return { absent: true };
    if (e?.code === 2 || e?.code === 3) return { stop: [{ reason: "the vault closed meanwhile: open it, then run this again", vault: e.code === 3 ? "expired" : "locked" }, e.code] };
    return { stop: [{ reason: `the vault did not say what it holds under ${vaultItem} (${String(e?.message ?? e).slice(0, 200)}): nothing was done, run this again in a moment` }, 1] };
  }
}

const accountOf = async (credential) => (await import(pathToFileURL(join(SCRIPTS, "storage", "providers", "s3", "scaleway-account.mjs")).href)).scalewayAccount(credential);
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** Whether Scaleway takes a key: "accepted", "rights" (it opens the account and may do little there),
 *  "refused" (401, the provider's own word) or "unverified" (anything else). */
async function tryKey(open, credential) {
  try {
    await (await open(credential)).identity();
    return { state: "accepted" };
  } catch (e) {
    if (e?.status === 401) return { state: "refused" };
    if (e?.status === 403) return { state: "rights" };
    return { state: "unverified", detail: String(e?.message ?? e).slice(0, 200) };
  }
}

/** The key made and filed, or made AGAIN (`renew`: the vault's key is one Scaleway refuses), through
 *  the person's sign-in. `deps`: recettes only (as refreshRules', with `account`, the client a key
 *  is tried with, and `verifyDelays`). */
export async function makeKey({ vault, entry, fields, vaultItem, service = "Scaleway", renew = false, timeoutMinutes = 8, out, deps = {} }) {
  const names = { accessKey: fields.accessKeyId ?? "access_key_id", secretKey: fields.secretKey ?? "secret_access_key", principal: fields.principal ?? null };
  const open = deps.account ?? accountOf;
  const stop = ([o, code]) => out({ made: false, ...o }, code);

  // ── the vault's key: there or not, and what Scaleway says of it ──
  const secret = readField(vault, vaultItem, names.secretKey);
  if (secret.stop) return stop(secret.stop);
  if (secret.absent && renew) return stop([{ reason: `the vault holds no ${vaultItem} key to make again: make it (make-key.mjs without --renew)`, absent: true }, 4]);
  let old = null;
  if (!secret.absent) {
    const access = readField(vault, vaultItem, names.accessKey);
    if (access.stop) return stop(access.stop);
    if (access.absent) return stop(renew ? [{ reason: `the vault's ${vaultItem} has no ${names.accessKey}: the key cannot be tried, so it is not replaced; add that field to it, then run this again` }, 1] : [{ reason: `the vault already holds ${vaultItem}, without its ${names.accessKey}: add that field instead of making another key`, already: true }, 9]);
    const principal = names.principal ? readField(vault, vaultItem, names.principal) : { absent: true };
    if (principal.stop) return stop(principal.stop);
    old = { accessKey: access.value, secretKey: secret.value, principal: principal.value ?? null };
    const said = await tryKey(open, { accessKeyId: old.accessKey, secretAccessKey: old.secretKey });
    if (!renew) {
      return stop([said.state === "refused"
        ? { reason: `the vault already holds ${vaultItem}, and Scaleway refuses it (expired, deleted, or mistyped): make it again (make-key.mjs --renew)`, already: true, refused: true }
        : { reason: `the vault already holds ${vaultItem}: validate it (readiness.mjs check) instead of making another one`, already: true }, 9]);
    }
    if (said.state === "accepted") return stop([{ reason: "Scaleway accepts the vault's key: there is nothing to make again", already: true }, 9]);
    if (said.state === "rights") return stop([{ reason: "Scaleway accepts the vault's key, which lacks rights: give them to it (make-key.mjs --refresh-rules), it is not made again", already: true }, 9]);
    if (said.state === "unverified") return stop([{ reason: `whether Scaleway refuses the vault's key could not be read (${said.detail}): nothing was done, run this again in a moment`, unverified: true }, 1]);
  }

  const filedAs = (k) => [
    { name: names.accessKey, value: k.accessKey, type: "secret" },
    { name: names.secretKey, value: k.secretKey, type: "secret" },
    ...(names.principal && k.principal ? [{ name: names.principal, value: k.principal, type: "text" }] : []),
  ];
  const holds = (k) => filedAs(k).every((f) => readField(vault, vaultItem, f.name).value === f.value);
  const work = join(tmpdir(), `hypervibe-scw-${randomBytes(6).toString("hex")}`);
  const config = join(work, "config.yaml");
  let login = null;
  let made = null;
  let keep = false;
  const result = { made: false, item: vaultItem, ...(renew ? { mode: "renew" } : {}) };
  try {
    const cli = await (deps.ensureCli ?? ensureCli)();
    result.cli = { version: cli.version, installed: cli.installed, path: cli.path };
    mkdirSync(work, { recursive: true });
    await (deps.signIn ?? signIn)({ cli: cli.path, config, timeoutMinutes });
    login = deps.login ?? readConfig(readFileSync(config, "utf8"));
    if (!login.access_key || !login.secret_key || !login.default_organization_id) throw Object.assign(new Error("The sign-in ended, but Scaleway's command line wrote no key: nothing was made."), { code: 1 });
    const organizationId = login.default_organization_id;
    const api = deps.api ?? (await accountOf({ accessKeyId: login.access_key, secretAccessKey: login.secret_key }));
    const scopes = await (deps.scopesOf ?? scopesOf)({ secretKey: login.secret_key, organizationId });

    // The same application as the key it replaces. An organisation that knows neither that key nor its
    // application is another account: a key of that one would leave every project's resources behind.
    let applicationId = null;
    let listed = null;
    if (renew) {
      listed = (await api.listKeys(organizationId)).find((k) => k.access_key === old.accessKey) ?? null;
      const known = old.principal ? (await api.listApplications(organizationId)).some((x) => x.id === old.principal) : false;
      applicationId = listed?.application_id ?? (known ? old.principal : null);
      if (old.principal && !applicationId && !listed) throw Object.assign(new Error("The account signed in to does not know the vault's key nor its application: sign in to the account the vault's key belongs to. Nothing was made, the vault is as it was."), { code: 1 });
    }

    made = await makeApplicationKey({ api, organizationId, defaultProjectId: login.default_project_id || undefined, rights: entry.rights ?? [], scopes, applicationId });
    const fresh = { accessKey: made.accessKey, secretKey: made.secretKey, principal: made.applicationId };
    if (renew) {
      // Tried before the vault is touched. A key just made may take a moment to be known everywhere.
      let said = null;
      for (const ms of deps.verifyDelays ?? [0, 3000, 5000, 10000]) {
        if (ms) await pause(ms);
        said = await tryKey(open, { accessKeyId: fresh.accessKey, secretAccessKey: fresh.secretKey });
        if (said.state === "accepted") break;
      }
      if (said.state !== "accepted") throw Object.assign(new Error(`The new key was made, and did not open the account (${said.detail ?? said.state}): the vault keeps the one it had.`), { code: 1 });
    }
    let wrote = null;
    try {
      vault.putItem(vaultItem, filedAs(fresh), { service });
    } catch (e) {
      wrote = e;
    }
    // Read back: a key that did not land in the vault is a key nobody can use.
    if (!holds(fresh)) {
      const why = wrote ? ` (${String(wrote.message ?? wrote).slice(0, 200)})` : "";
      if (!old) throw wrote ?? Object.assign(new Error("The key was made but could not be read back from the vault."), { code: 1 });
      if (!holds(old)) {
        try {
          vault.putItem(vaultItem, filedAs(old), { service });
        } catch {
          // said just below, from what the vault holds
        }
      }
      if (holds(old)) throw Object.assign(new Error(`The new key could not be written in the vault${why}: the vault holds the one it had, whole.`), { code: 1 });
      // Not known: the new key may be what the vault holds, so it is left at Scaleway.
      keep = true;
      throw Object.assign(new Error(`The new key could not be read back from the vault${why}, and what the vault holds is not known: the new key (${fresh.accessKey}) is left at Scaleway. Check the vault answers, then run this again.`), { code: 1 });
    }
    keep = true;
    Object.assign(result, { made: true, ...(renew ? { renewed: true } : {}), application: NAMES.application, policies: [NAMES.resources, NAMES.organisation], rights: made.rights, expiresAt: made.expiresAt, reused: made.reused });
    if (listed) result.oldKey = await api.deleteKey(old.accessKey).then(() => "deleted", () => `not deleted: delete ${old.accessKey} in the console, IAM, API keys (Scaleway refuses it already)`);
  } catch (e) {
    result.reason = String(e?.message ?? e);
    result.byHand = "scripts/host/providers/scaleway/SETUP.md#key";
  } finally {
    // The application's key, made but not filed: taken back.
    if (made && !keep) await made.takeBack().catch(() => {});
    await signOut({ login, result, deps });
    rmSync(work, { recursive: true, force: true });
  }
  return out(result, result.made ? 0 : 1);
}

/** The person's key, made by the sign-in: ALWAYS deleted (it holds every right of the owner). */
async function signOut({ login, result, deps }) {
  if (!login?.access_key || !login?.secret_key) return;
  const res = await (deps.deleteSignInKey ?? ((l) => fetch(`https://api.scaleway.com/iam/v1alpha1/api-keys/${encodeURIComponent(l.access_key)}`, { method: "DELETE", headers: { "X-Auth-Token": l.secret_key }, signal: AbortSignal.timeout(30000) })))(login).catch(() => null);
  result.signInKey = res && (res.status === 204 || res.status === 404) ? "deleted" : `NOT deleted (${res?.status ?? "no answer"}): delete the key "Generated by the Scaleway CLI" in the console, IAM, API keys`;
}

/** --refresh-rules: the vault's key given the stack's lines of today, through the person's
 *  sign-in; nothing made, nothing filed. `deps`: recettes only (the command line, the sign-in, the
 *  account's client, the scopes and the deletion of the sign-in's key, without a network). */
export async function refreshRules({ vault, entry, fields, vaultItem, timeoutMinutes = 8, out, deps = {} }) {
  const read = readField(vault, vaultItem, fields.accessKeyId ?? "access_key_id");
  if (read.stop) return out({ updated: false, ...read.stop[0] }, read.stop[1]);
  if (read.absent) {
    return out({ updated: false, reason: `the vault holds no ${vaultItem} key to give its lines to: make it (make-key.mjs without --refresh-rules)`, absent: true }, 4);
  }
  const accessKey = read.value;
  const work = join(tmpdir(), `hypervibe-scw-${randomBytes(6).toString("hex")}`);
  const config = join(work, "config.yaml");
  let login = null;
  const result = { updated: false, item: vaultItem, mode: "refresh-rules" };
  try {
    const cli = await (deps.ensureCli ?? ensureCli)();
    result.cli = { version: cli.version, installed: cli.installed, path: cli.path };
    mkdirSync(work, { recursive: true });
    await (deps.signIn ?? signIn)({ cli: cli.path, config, timeoutMinutes });
    login = deps.login ?? readConfig(readFileSync(config, "utf8"));
    if (!login.access_key || !login.secret_key || !login.default_organization_id) throw Object.assign(new Error("The sign-in ended, but Scaleway's command line wrote no key: nothing was written."), { code: 1 });
    const api = deps.api ?? (await accountOf({ accessKeyId: login.access_key, secretAccessKey: login.secret_key }));
    const scopes = await (deps.scopesOf ?? scopesOf)({ secretKey: login.secret_key, organizationId: login.default_organization_id });
    const done = await refreshApplicationRules({ api, organizationId: login.default_organization_id, accessKey, rights: entry.rights ?? [], scopes });
    Object.assign(result, { updated: true, application: NAMES.application, policies: done.policies, rights: done.rights, keyKept: "the vault's key keeps its value: nothing was made, nothing filed" });
  } catch (e) {
    result.reason = String(e?.message ?? e);
    result.byHand = "scripts/host/providers/scaleway/SETUP.md#rights";
  } finally {
    await signOut({ login, result, deps });
    rmSync(work, { recursive: true, force: true });
  }
  return out(result, result.updated ? 0 : 1);
}

// ─── Launched as a script, or imported ────────────────────────────────────────
// Node gives a module its real path and keeps in argv[1] the path as it was typed. Compared as
// they come, the two differ as soon as the plugin is reached through a symbolic link (macOS's
// temporary folder, a ~/.claude kept by a configuration repository): the script then did
// nothing and exited 0, "I could not" read as "nothing to report" (3.3.9).
// Both are read to their real path. The same block in every script, held by
// tests/test-entry-point.mjs.
import { realpathSync as realPathOf } from "node:fs";
import { fileURLToPath as pathOfUrl } from "node:url";
function launchedDirectly() {
  try {
    if (!process.argv[1]) return false;
    const self = realPathOf(pathOfUrl(import.meta.url));
    const launched = realPathOf(process.argv[1]);
    return process.platform === "win32" ? self.toLowerCase() === launched.toLowerCase() : self === launched;
  } catch {
    return false;
  }
}

if (launchedDirectly()) await main();
