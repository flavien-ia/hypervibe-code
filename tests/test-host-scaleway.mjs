#!/usr/bin/env node
// test-host-scaleway.mjs - The host capability's Scaleway module (the site in Serverless
// Containers), end to end on an in-memory copy of Scaleway's APIs (fixtures/fake-scaleway-host.mjs
// behind fixtures/fake-scaleway-account.mjs): the credential that is a pair, the site and its
// things, the values in Secret Manager, the key of a continuous integration bounded to the site's
// project, the continuous integration's own script run as a process with a stand-in for docker
// (fixtures/fake-docker.mjs), the previews, a domain, suspending and destroying, the project's
// Project removed once empty, a registry call Scaleway refuses and then accepts. Nothing reaches a
// real account, nothing runs docker. The contract's rules have their checks, marked (rule N).

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const WORK = mkdtempSync(join(tmpdir(), "hv-host-scw-"));
process.env.HYPERVIBE_STACK_HOME = join(WORK, "home");
delete process.env.HYPERVIBE_STACK_HOST;

const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { EXIT, assertModule } = await load("stack/contract.mjs");
const { MANAGEMENT, CI_SECRETS } = await load("host/contract.mjs");
const host = await load("host/host.mjs");
const creds = await load("host/credentials.mjs");
const scw = await load("host/providers/scaleway/index.mjs");
const { fakeScalewayAccount } = await import(pathToFileURL(join(HERE, "fixtures", "fake-scaleway-account.mjs")).href);
const { fakeScalewayHost, serveScaleway } = await import(pathToFileURL(join(HERE, "fixtures", "fake-scaleway-host.mjs")).href);
const MODULE_DIR = join(SCRIPTS, "host", "providers", "scaleway");
const FAKE_DOCKER = join(HERE, "fixtures", "fake-docker.mjs");
const CI_CONTEXT = join(SCRIPTS, "forge", "providers", "github", "ci-context.mjs");
// The continuous integration's folder, as a project carries it: the host's script beside the
// forge's ci-context.mjs, which it imports.
const ciDir = join(WORK, "ci");
mkdirSync(ciDir, { recursive: true });
if (existsSync(join(MODULE_DIR, "ci", "host-ci.mjs"))) copyFileSync(join(MODULE_DIR, "ci", "host-ci.mjs"), join(ciDir, "host-ci.mjs"));
copyFileSync(CI_CONTEXT, join(ciDir, "ci-context.mjs"));
const ciScript = existsSync(join(ciDir, "host-ci.mjs")) ? await import(pathToFileURL(join(ciDir, "host-ci.mjs")).href) : null;

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 400)})` : ""}`);
}
async function rejects(promise) {
  try {
    await promise;
    return null;
  } catch (e) {
    return e;
  }
}
let n = 0;
function project(files = {}) {
  n += 1;
  const dir = join(WORK, `projet-${n}`);
  mkdirSync(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), typeof content === "string" ? content : JSON.stringify(content, null, 2));
  }
  return dir;
}
/** A script as a process, ASYNCHRONOUSLY: the fake it calls answers from this very process. */
function run(script, args, { env, cwd }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

const account = fakeScalewayAccount({ caller: { rights: ["iam", "projects"] } });
const scaleway = fakeScalewayHost({ account });
const KEY = { accessKeyId: account.callerKey.accessKeyId, secretKey: account.callerKey.secretAccessKey };
const OPTS = { pollSeconds: 0, retryDelays: [0], resolve: async (h) => scaleway.dns.get(h) ?? [] };
function cli(argv, { dir, stdin } = {}) {
  return host.runCli([...argv, ...(dir ? ["--project-dir", dir] : [])], {
    module: scw,
    options: OPTS,
    credential: () => KEY,
    fetchImpl: scaleway.fetch,
    // This recette holds the path of an organisation's project (the forge's continuous integration
    // builds the image), whichever harness runs it: the path of a person's project, built at the
    // host from the person's machine, has its own (test-host-scaleway-build.mjs).
    ownMachine: false,
    ...(stdin !== undefined ? { stdin } : {}),
  });
}
function direct() {
  scw.configure({ credential: () => KEY, options: { ...OPTS, ownMachine: false }, projectDir: WORK, fetchImpl: scaleway.fetch });
  return scw;
}
const SECRET_VALUE = "postgres://utilisateur:" + ["mo", "t-de-passe-s", "ecret"].join("") + "@hote.exemple/base";

let server = null;
try {
  // ── 0. The module against the contract ─────────────────────────────────────
  {
    const problems = assertModule(scw, MANAGEMENT);
    check("the Scaleway module keeps the host contract", problems.length === 0, problems.join("; "));
    check("... it runs images built by the continuous integration, previews per branch, a key per project (rule 9)", scw.meta.build === "image" && scw.meta.previews === "per-branch" && scw.meta.narrowestAccess === "project");
    check("... its credential is a pair, in the account's vault item shared with the storage and the database", scw.meta.secret.item === "SCALEWAY" && scw.meta.secret.fields?.accessKeyId === "access_key_id" && scw.meta.secret.fields?.secretKey === "secret_access_key");
    check("... every region it offers is in the EU, Paris by default (rule 10)", scw.regions().every((r) => r.eu) && scw.regions().find((r) => r.default)?.id === "fr-par");
    check("the continuous integration's script is shipped with the module", Boolean(ciScript) && existsSync(join(MODULE_DIR, "ci", "host-ci.mjs")));
    const branches = ["main", "feat/Essai", "fix/un-nom-de-branche-vraiment-tres-long-qui-depasse", "é", ""];
    check("a branch's preview has the same name on both sides (module and continuous integration)", branches.every((b) => ciScript?.previewName(b) === scw.previewName(b)), branches.map((b) => `${scw.previewName(b)}|${ciScript?.previewName(b)}`).join(" "));
    check("... a readable name that two branches never share", scw.previewName("feat/Essai").startsWith("pv-feat-essai-") && scw.previewName("feat/essai") !== scw.previewName("feat/Essai") && scw.previewName("x".repeat(80)).length <= 30);
    const ciSource = readFileSync(join(MODULE_DIR, "ci", "host-ci.mjs"), "utf8");
    check("the continuous integration's script names no forge: it speaks through ci-context.mjs", !/github|gitlab/i.test(ciSource.replace(/scripts\/forge/g, "")) && /from "\.\/ci-context\.mjs"/.test(ciSource));
    check("... and sends the key to an overridden API on the loopback only", /127\\\.0\\\.0\\\.1\|localhost/.test(ciSource) && /127\\\.0\\\.0\\\.1\|localhost/.test(readFileSync(join(MODULE_DIR, "api.mjs"), "utf8")));
  }

  // ── 1. A credential that is a pair (the collaborator holds no key: nothing to check) ─
  if (creds.REACHES_HOST === "forge") {
    check("the collaborator's harness holds no key of the host, pair or not (7)", (await rejects(Promise.resolve().then(() => creds.managementCredential(scw.meta.secret)())))?.code === EXIT.NOT_CONFIGURED);
  } else {
    const secret = scw.meta.secret;
    const coded = (code) => Object.assign(new Error("vault"), { code });
    let reads = [];
    const vault = (values) => (item, field) => {
      reads.push(field);
      const v = values[field];
      if (v instanceof Error) throw v;
      if (v === undefined) throw coded(EXIT.FIELD_NOT_FOUND);
      return v;
    };
    const inVault = { access_key_id: "SCWVAULTACCESS", secret_access_key: "vault-secret" };
    const envNames = creds.LOCAL_SIGN_IN === false
      ? { HV_SCALEWAY_ACCESS_KEY_ID: "SCWENVACCESS", HV_SCALEWAY_SECRET_ACCESS_KEY: "env-secret" }
      : { SCW_ACCESS_KEY: "SCWENVACCESS", SCW_SECRET_KEY: "env-secret" };
    const whole = creds.managementCredential(secret, { env: envNames, readVault: vault(inVault) })();
    check("a pair whole in the environment comes from there, and the vault is not opened", whole.accessKeyId === "SCWENVACCESS" && whole.secretKey === "env-secret" && reads.length === 0, JSON.stringify(whole));
    reads = [];
    const half = creds.managementCredential(secret, { env: { [Object.keys(envNames)[0]]: "SCWENVACCESS" }, readVault: vault(inVault) })();
    check("half a pair in the environment: both halves from the vault, never mixed (two keys could answer)", half.accessKeyId === "SCWVAULTACCESS" && half.secretKey === "vault-secret" && reads.length === 2, JSON.stringify(half));
    if (creds.LOCAL_SIGN_IN === false) {
      // Decision 7 of the final review (20/10/2026): the organisation's administrator reads the
      // pair the dashboard hands down, then the vault; never the module's own names.
      reads = [];
      const theirs = creds.managementCredential(secret, { env: { SCW_ACCESS_KEY: "SCWENVACCESS", SCW_SECRET_KEY: "env-secret" }, readVault: vault(inVault) })();
      check("the organisation's administrator: a pair under the module's own names, left on this machine, never stands for the organisation's: the vault's", theirs.accessKeyId === "SCWVAULTACCESS" && theirs.secretKey === "vault-secret" && reads.length === 2, JSON.stringify(theirs));
    }
    const closed = await rejects(Promise.resolve().then(() => creds.managementCredential(secret, { env: {}, readVault: vault({ access_key_id: coded(EXIT.LOCKED) }) })()));
    check("a closed vault is said as such (code 2)", closed?.code === EXIT.LOCKED, closed?.message);
    const lacking = await rejects(Promise.resolve().then(() => creds.managementCredential(secret, { env: {}, readVault: vault({ access_key_id: "SCWVAULTACCESS" }) })()));
    check("a vault that lacks the secret half: not set up (7), naming the field", lacking?.code === EXIT.NOT_CONFIGURED && /secret_access_key/.test(lacking.message), lacking?.message);
    if (typeof creds.handDown === "function") {
      const down = creds.handDown(secret, { env: {}, readVault: vault(inVault) });
      check("the dashboard hands a pair down field by field, under the names read first", down.HV_SCALEWAY_ACCESS_KEY_ID === "SCWVAULTACCESS" && down.HV_SCALEWAY_SECRET_ACCESS_KEY === "vault-secret" && Object.keys(down).length === 2, JSON.stringify(Object.keys(down)));
      const again = creds.managementCredential(secret, { env: down, readVault: () => { throw new Error("the vault must not be read"); } })();
      check("... and read back from there by the script it runs", again.accessKeyId === "SCWVAULTACCESS" && again.secretKey === "vault-secret");
    }
  }
  {
    const req = await cli(["requirements"]);
    check("the facade says the credential's two fields, and the vault's window asks for both", req.code === 0 && JSON.stringify(req.out.credential?.fields) === JSON.stringify(["access_key_id", "secret_access_key"]) && (creds.KEPT_IN !== "vault" || req.out.vaultWindow?.includes("access_key_id:secret,secret_access_key:secret")), JSON.stringify(req.out));
    check("... and nothing to install on the person's machine: docker runs in the continuous integration", req.code === 0 && req.out.clis.length === 0);
  }

  // ── 1 bis. One dropped connection must not stop a run ───────────────────────
  // The real bootstrap of 30/09/2026 stopped on its first call to the account API (UND_ERR_SOCKET):
  // a read is tried again, a write never (it may have been done).
  {
    const dropOnce = (match) => {
      let left = 1;
      const f = (url, init = {}) => {
        const method = String(init.method ?? "GET").toUpperCase();
        if (left > 0 && match(method, String(url))) {
          left -= 1;
          return Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } }));
        }
        return scaleway.fetch(url, init);
      };
      f.left = () => left;
      return f;
    };
    const readDrop = dropOnce((m, u) => m === "GET" && /\/iam\/v1alpha1\/api-keys\//.test(u));
    scw.configure({ credential: () => KEY, options: { ...OPTS, retryDelays: [0, 0] }, projectDir: WORK, fetchImpl: readDrop });
    let s;
    try {
      s = await scw.scope();
    } catch (e) {
      s = e;
    }
    check("a read of the account API is tried again after a dropped connection", readDrop.left() === 0 && s?.id === account.organizationId, s?.message ?? JSON.stringify(s));
    const writeDrop = dropOnce((m, u) => m === "POST" && /\/account\/v3\/projects$/.test(u));
    scw.configure({ credential: () => KEY, options: { ...OPTS, retryDelays: [0, 0] }, projectDir: WORK, fetchImpl: writeDrop });
    const made = await rejects(scw.createApp({ name: "coupure" }));
    check("... a write is never sent twice: the dropped connection is said, nothing was made", writeDrop.left() === 0 && /could not be reached/.test(made?.message ?? "") && ![...account.projects.values()].some((p) => p.name === "hypervibe-coupure") && ![...scaleway.namespaces.values()].some((x) => x.name === "coupure"), made?.message);
  }

  // ── 1 bis. An answer that cannot be read, a call that gets none (review of 19/11/2026) ──
  {
    // A list whose own field is missing (an API that renamed it) could not be read: never an
    // empty account, where a site "absent" would be created a second time.
    const renamed = async (url, init = {}) => {
      const r = await scaleway.fetch(url, init);
      if (String(init.method ?? "GET").toUpperCase() !== "GET" || !/\/containers\/v1\/regions\/[^/]+\/namespaces(\?|$)/.test(String(url))) return r;
      const { namespaces, ...rest } = await r.json();
      return new Response(JSON.stringify({ ...rest, items: namespaces }), { status: 200, headers: { "content-type": "application/json" } });
    };
    scw.configure({ credential: () => KEY, options: OPTS, projectDir: WORK, fetchImpl: renamed });
    const unread = await rejects(scw.findApp({ name: "personne" }));
    check("a list that comes without its own field could not be read: an error, never \"no site\" (rule 4)", unread?.code === EXIT.ERROR && /carries no `namespaces`/.test(unread?.message ?? ""), `${unread?.code} ${unread?.message}`);
    // A connection that never answers ends after its delay, said as such.
    let signalled = false;
    const silent = (url, init = {}) => {
      if (!/\/containers\/v1\//.test(String(url))) return scaleway.fetch(url, init);
      signalled = Boolean(init.signal);
      return new Promise((_ok, ko) => init.signal?.addEventListener("abort", () => ko(init.signal.reason)));
    };
    scw.configure({ credential: () => KEY, options: { ...OPTS, callTimeoutMs: 60 }, projectDir: WORK, fetchImpl: silent });
    const waited = await Promise.race([rejects(scw.listApps()), new Promise((ok) => setTimeout(() => ok("endless"), 3000))]);
    check("a call that gets no answer ends after its delay, said as such: never an endless wait", signalled && waited !== "endless" && /no answer in/.test(waited?.message ?? ""), waited === "endless" ? "still waiting after 3 s" : waited?.message);
    direct();
  }

  // ── 2. The site and its things ─────────────────────────────────────────────
  const dir = project({});
  const made = await cli(["create", "--name", "atelier", "--region", "fr-par"], { dir });
  check("a site is created where asked, in the EU (rule 10), and recorded in the project's manifest", made.code === 0 && made.out.created === true && made.out.region === "fr-par" && made.out.manifest === "recorded", JSON.stringify(made.out));
  const scope = [...account.projects.values()].find((p) => p.name === "hypervibe-atelier");
  check("... in the project's own Scaleway Project, the one its storage and database use", Boolean(scope));
  const ns = [...scaleway.namespaces.values()].find((x) => x.name === "atelier");
  const registry = [...scaleway.registries.values()].find((r) => r.name.startsWith("hv-atelier-"));
  check("... a namespace tagged as the harness's, that records its private registry (rule 5)", Boolean(ns) && ns.project_id === scope?.id && ns.tags.includes("hypervibe-site") && ns.tags.includes(`hypervibe-registry:${registry?.id}`) && registry?.is_public === false, JSON.stringify(ns?.tags));
  const manifest = JSON.parse(readFileSync(join(dir, ".hypervibe", "resources.json"), "utf8"));
  const entry = manifest.resources.find((r) => r.kind === "host-app");
  const f = { ...entry, ...(entry?.fields ?? {}) };
  check("... the manifest keeps its identifier (region inside), its provider, its organisation and its region", f.id === `fr-par/${ns?.id}` && f.provider === "scaleway" && f.scope === account.organizationId && f.region === "fr-par", JSON.stringify(entry));
  const again = await cli(["create", "--name", "atelier", "--region", "fr-par"], { dir });
  check("the same name again: found, never created twice", again.code === 0 && again.out.created === false && again.out.app?.id === `fr-par/${ns?.id}` && scaleway.namespaces.size === 1 && scaleway.registries.size === 1);
  const milan = await cli(["create", "--name", "ailleurs", "--region", "it-mil"]);
  check("a region the host does not have is refused before anything is created (6)", milan.code === EXIT.UNSUPPORTED && scaleway.namespaces.size === 1);
  scaleway.taken = ["hv-toto-000000"];
  {
    // A registry name another organisation holds: another suffix, found by trying.
    const before = scaleway.registries.size;
    const other = await cli(["create", "--name", "voisin"]);
    check("a second site gets its own project, registry and namespace", other.code === 0 && other.out.created === true && scaleway.registries.size === before + 1 && [...account.projects.values()].some((p) => p.name === "hypervibe-voisin"), JSON.stringify(other.out));
  }

  // ── 3. The values, in Secret Manager (rule 2) ───────────────────────────────
  {
    const set = await cli(["vars", "set", "--environments", "production,preview"], { dir, stdin: `DATABASE_URL=${SECRET_VALUE}\nNEXT_PUBLIC_SITE=bonjour\n` });
    check("values are written on the standard input, to both environments, the answer carrying names only", set.code === 0 && JSON.stringify(set.out.written) === JSON.stringify({ production: ["DATABASE_URL", "NEXT_PUBLIC_SITE"], preview: ["DATABASE_URL", "NEXT_PUBLIC_SITE"] }) && !JSON.stringify(set.out).includes("mot-de-passe"), JSON.stringify(set.out));
    const stored = [...scaleway.secrets.values()].filter((s) => s.path === "/hypervibe/atelier");
    check("... into one secret per environment, in the site's project, a flat JSON of its values", stored.length === 2 && stored.every((s) => s.type === "key_value" && s.project_id === scope?.id) && stored.map((s) => s.name).sort().join(",") === "preview,production");
    const latest = (name) => {
      const s = stored.find((x) => x.name === name);
      const v = [...scaleway.versions.get(s.id)].reverse().find((x) => x.status === "enabled");
      return JSON.parse(Buffer.from(v.data, "base64").toString("utf8"));
    };
    check("... the value whole, where Scaleway keeps it", latest("production").DATABASE_URL === SECRET_VALUE && latest("preview").NEXT_PUBLIC_SITE === "bonjour");
    for (let i = 0; i < 3; i += 1) await cli(["vars", "set", "--environments", "production"], { dir, stdin: `COMPTEUR=${i}\n` });
    const prodVersions = scaleway.versions.get(stored.find((x) => x.name === "production").id);
    check("each write keeps the environment whole, and only the previous version beside it: every version is billed", prodVersions.filter((v) => v.status !== "deleted").length === 2 && prodVersions.filter((v) => v.status === "enabled").length === 1 && latest("production").DATABASE_URL === SECRET_VALUE && latest("production").COMPTEUR === "2", JSON.stringify(prodVersions.map((v) => v.status)));
    const list = await cli(["vars", "list"], { dir });
    const byName = Object.fromEntries((list.out.vars ?? []).map((v) => [v.name, v]));
    check("the list gives names, environments and whether each is a secret: never a value", list.code === 0 && byName.DATABASE_URL?.secret === true && byName.NEXT_PUBLIC_SITE?.secret === false && JSON.stringify(byName.DATABASE_URL.environments) === JSON.stringify(["production", "preview"]) && !JSON.stringify(list.out).includes("mot-de-passe"), JSON.stringify(list.out));
    const removed = await cli(["vars", "remove", "NEXT_PUBLIC_SITE", "--environments", "preview"], { dir });
    check("a variable is removed from the environments named, and only there", removed.code === 0 && JSON.stringify(removed.out.removed) === JSON.stringify({ preview: ["NEXT_PUBLIC_SITE"] }) && latest("production").NEXT_PUBLIC_SITE === "bonjour" && !("NEXT_PUBLIC_SITE" in latest("preview")));
    const dev = await cli(["vars", "set", "--environments", "development"], { dir, stdin: "X=1\n" });
    check("there is no development at Scaleway: refused with its procedure (6)", dev.code === EXIT.UNSUPPORTED && /environments/.test(dev.out.procedure ?? ""), JSON.stringify(dev.out));
    const st = await host.openHost({ projectDir: dir, module: scw, options: OPTS, credential: () => KEY, fetchImpl: scaleway.fetch });
    const back = await host.readVars(st, "production");
    check("a backup reads every value back, secrets included, and names nothing unreadable", back.values.DATABASE_URL === SECRET_VALUE && back.unreadable.length === 0);
    // An environment is written whole from what was read a moment before: a version another writer
    // added in between is replaced without having been read. Said, never silent (review of 19/11/2026).
    const app = await direct().findApp({ name: "atelier" });
    let once = true;
    const crossing = async (url, init = {}) => {
      if (once && String(init.method ?? "GET").toUpperCase() === "POST" && /\/secrets\/[^/]+\/versions$/.test(String(url).split("?")[0])) {
        once = false;
        await scaleway.fetch(url, { ...init, body: JSON.stringify({ data: Buffer.from(JSON.stringify({ ...latest("production"), AUTRE_ECRIVAIN: "1" }), "utf8").toString("base64"), disable_previous: true }) });
      }
      return scaleway.fetch(url, init);
    };
    scw.configure({ credential: () => KEY, options: OPTS, projectDir: WORK, fetchImpl: crossing });
    const crossed = await rejects(scw.setVars(app, { CROISE: "1" }, { environments: ["production"] }));
    check("a write that crossed another writer's is said: it went through, theirs was replaced unread", crossed?.reason === "crossed-write" && /replaced theirs/.test(crossed?.message ?? "") && latest("production").CROISE === "1" && !("AUTRE_ECRIVAIN" in latest("production")), `${crossed?.reason} ${crossed?.message}`);
    const calm = await rejects(direct().setVars(app, { CROISE: "2" }, { environments: ["production"] }));
    check("... and a write nobody crossed says nothing", calm === null && latest("production").CROISE === "2", calm?.message);
    await direct().removeVars(app, ["CROISE"], { environments: ["production"] });
  }

  // ── 4. Before any deployment ────────────────────────────────────────────────
  {
    const deploy = await cli(["deploy", "--ref", "main"], { dir });
    check("the management plane builds nothing: deploying is pushing, the continuous integration builds (6)", deploy.code === EXIT.UNSUPPORTED && /#deploy/.test(deploy.out.procedure ?? "") && /push/.test(deploy.out.error ?? ""), JSON.stringify(deploy.out));
    const addr = await cli(["address"], { dir });
    check("no production address before the first deployment (4)", addr.code === EXIT.NOT_FOUND);
  }

  // ── 5. The continuous integration's key, bounded to the site's project (rule 9) ─
  const mod = direct();
  const site = await mod.findApp({ name: "atelier" });
  const first = await mod.projectAccess(site);
  const token = first.variables.find((v) => v.name === CI_SECRETS.token);
  check("a key is made for the continuous integration, filed under the neutral names", first.existing === false && token?.secret === true && first.variables.find((v) => v.name === CI_SECRETS.space)?.value === scope?.id && first.variables.find((v) => v.name === CI_SECRETS.site)?.value === site.id, JSON.stringify(first.variables.map((v) => v.name)));
  const bearer = [...account.applications.values()].find((a) => a.name === "hypervibe-atelier-ci");
  const rights = bearer ? account.rightsOf(bearer.id) : { sets: [], projects: [] };
  check("... borne by an application of its own, whose rights stop at the site's project", Boolean(bearer) && JSON.stringify([...rights.sets].sort()) === JSON.stringify([...scw.CI_PERMISSIONS].sort()) && JSON.stringify(rights.projects) === JSON.stringify([scope?.id]), JSON.stringify(rights));
  const second = await mod.projectAccess(site);
  check("a key in place is described, never made again: its secret was shown once", second.existing === true && second.variables.length === 0 && [...account.keys.values()].filter((k) => k.application_id === bearer?.id).length === 1);
  const rotated = await mod.projectAccess(site, { rotate: true });
  const rotatedToken = rotated.variables.find((v) => v.name === CI_SECRETS.token)?.value;
  await mod.removeProjectAccess(site, { oldKeysOnly: true });
  const heldNow = [...account.keys.values()].filter((k) => k.application_id === bearer?.id);
  check("a rotation makes a new key next to the old one, which goes once the new one is filed", heldNow.length === 1 && heldNow[0].secret_key === rotatedToken);

  // ── 6. The continuous integration deploys: its own script, as a process ─────
  server = await serveScaleway(scaleway);
  const rt = scw.runtime();
  const repo = project({ "package.json": { name: "atelier", private: true } });
  for (const file of rt.files) writeFileSync(join(repo, file.path), file.content);
  const dockerLog = join(WORK, "docker.jsonl");
  const outputs = join(WORK, "outputs.txt");
  const siteEnv = { HOST_TOKEN: rotatedToken, HOST_SPACE: scope?.id, HOST_SITE: site.id };
  const ciEnv = (extra = {}) => ({
    ...process.env,
    ...siteEnv,
    HYPERVIBE_HOST_API: server.url,
    HYPERVIBE_HOST_DOCKER: FAKE_DOCKER,
    HYPERVIBE_HOST_POLL_MS: "0",
    FAKE_DOCKER_STATE: dockerLog,
    GITHUB_REF_NAME: "main",
    GITHUB_ACTOR: "admin-de-recette",
    GITHUB_OUTPUT: outputs,
    GITHUB_STEP_SUMMARY: join(WORK, "summary.md"),
    ...extra,
  });
  const sha = (i) => `${String(i).repeat(40)}`.slice(0, 40).replace(/[^0-9a-f]/g, "a");
  const docker = () => (existsSync(dockerLog) ? readFileSync(dockerLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const callsBefore = scaleway.calls.length;
  const deployed = await run(join(ciDir, "host-ci.mjs"), ["deploy", "--environment", "production"], { cwd: repo, env: ciEnv({ GITHUB_SHA: sha(1) }) });
  const web = [...scaleway.containers.values()].find((c) => c.name === "web");
  check("the continuous integration builds, pushes and deploys production", deployed.code === 0 && web?.status === "ready" && web?.image.endsWith(`/site:production-${sha(1)}`), `${deployed.code} ${deployed.out.slice(-400)} ${deployed.err.slice(-400)}`);
  check("... its container created at the harness's size (0.28 vCPU, 512 MB), and marked as sized: never the provider's default", web?.mvcpu_limit === 280 && web?.memory_limit_bytes === 512 * 1024 * 1024 && web?.tags.includes("hypervibe-sized") && web?.tags.includes("hypervibe-site"), JSON.stringify({ cpu: web?.mvcpu_limit, memory: web?.memory_limit_bytes, tags: web?.tags }));
  const d = docker();
  const login = d.find((x) => x.args[0] === "login");
  const build = d.find((x) => x.args[0] === "buildx");
  check("... the registry's login takes the key on docker's standard input, never as an argument (rule 2)", login?.stdin === rotatedToken && !login.args.join(" ").includes(rotatedToken) && login.args.includes("nologin"), JSON.stringify(login?.args));
  check("... the build sees the environment through a secret file, never through its arguments", build && build.secretFile?.includes("DATABASE_URL='postgres://") && build.secretFile.includes("NEXT_PUBLIC_SITE='bonjour'") && !build.args.join(" ").includes("mot-de-passe") && build.args.includes("--platform") && build.args.includes("linux/amd64"), JSON.stringify(build?.args));
  const secretSrc = /src=([^,\s]+)/.exec(build?.args.find((a) => a.startsWith("id=buildenv")) ?? "")?.[1] ?? "";
  check("... that file lives outside the project and is gone once the build is over", Boolean(secretSrc) && !secretSrc.startsWith(repo) && !existsSync(secretSrc), secretSrc);
  check("... the container gets NEXT_PUBLIC_ values as variables and every other one as a secret, in the same update", web && web.environment_variables.NEXT_PUBLIC_SITE === "bonjour" && web.secret_environment_variables.DATABASE_URL === SECRET_VALUE && !("DATABASE_URL" in web.environment_variables) && web.deployments === 1);
  check("... scaled to zero by default, public, on the port the image listens on", web?.min_scale === 0 && web?.privacy === "public" && web?.port === 8080);
  const ciCalls = scaleway.calls.slice(callsBefore);
  const ciKey = [...account.keys.values()].find((k) => k.secret_key === rotatedToken)?.access_key;
  check("... with the site's own key only, never the account's (rule 9)", ciCalls.length > 0 && ciCalls.every((c) => c.key === ciKey), JSON.stringify([...new Set(ciCalls.map((c) => c.key))]));
  check("... and no value in any address it called", !ciCalls.some((c) => c.path.includes("mot-de-passe")));
  const appUrl = (name) => {
    const s = [...scaleway.secrets.values()].find((x) => x.path === "/hypervibe/atelier" && x.name === name);
    const v = [...scaleway.versions.get(s.id)].reverse().find((x) => x.status === "enabled");
    return JSON.parse(Buffer.from(v.data, "base64").toString("utf8")).NEXT_PUBLIC_APP_URL;
  };
  const endpoint = `https://${web?.public_endpoint}`;
  check("... then NEXT_PUBLIC_APP_URL is written where it was missing, with the address read at the host (rule 5)", appUrl("production") === endpoint && appUrl("preview") === endpoint);
  check("... and the address is given to the next steps", readFileSync(outputs, "utf8").includes(`url=${endpoint}`));

  // ── 7. Waiting for THIS deployment, and the addresses (rules 5, 7) ─────────
  {
    const waited = await cli(["wait", "--sha", sha(1), "--timeout", "5"], { dir });
    check("waiting for a commit finds the container that runs it, ready (rule 7)", waited.code === 0 && waited.out.state === "ready" && waited.out.url === endpoint, JSON.stringify(waited.out));
    const never = await cli(["wait", "--sha", "f".repeat(40), "--timeout", "1"], { dir });
    check("... a commit no container runs times out, said as such, never taken for another", never.code === EXIT.ERROR && never.out.state === "timeout", JSON.stringify(never.out));
    const addr = await cli(["address"], { dir });
    check("the production address is read at the host", addr.code === 0 && addr.out.url === endpoint);
    const owns = await cli(["owns", endpoint], { dir });
    const other = await cli(["owns", "https://voisinabcdef12-web.functions.fnc.fr-par.scw.cloud"], { dir });
    const elsewhere = await cli(["owns", "https://exemple.fr"], { dir });
    check("its own address is the site's, on the host's domain; another container's is not; a domain elsewhere is not the host's", owns.out.owned === true && owns.out.kind === "production" && owns.out.onHostDomain === true && other.out.owned === false && other.out.onHostDomain === true && elsewhere.out.owned === false && elsewhere.out.onHostDomain === false);
  }

  // ── 8. The next deployments: one update each, and a bounded registry ────────
  {
    const before = scaleway.calls.length;
    const next = await run(join(ciDir, "host-ci.mjs"), ["deploy", "--environment", "production"], { cwd: repo, env: ciEnv({ GITHUB_SHA: sha(2) }) });
    const webNow = [...scaleway.containers.values()].find((c) => c.name === "web");
    const patches = scaleway.calls.slice(before).filter((c) => c.method === "PATCH" && c.path.endsWith(`/containers/${webNow?.id}`));
    check("a new commit updates the container ONCE, image and values together: one redeployment", next.code === 0 && patches.length === 1 && patches[0].body.image?.endsWith(`production-${sha(2)}`) && patches[0].body.secret_environment_variables?.DATABASE_URL === SECRET_VALUE && webNow.deployments === 2, `${next.err.slice(-300)} ${patches.length}`);
    for (let i = 3; i <= 7; i += 1) await run(join(ciDir, "host-ci.mjs"), ["deploy", "--environment", "production"], { cwd: repo, env: ciEnv({ GITHUB_SHA: sha(i) }) });
    const kept = [...scaleway.tags.values()].filter((t) => t.name.startsWith("production-"));
    check("the registry keeps the last five images of production: every image is billed", kept.length === 5 && kept.some((t) => t.name === `production-${sha(7)}`), kept.map((t) => t.name.slice(0, 16)).join(","));
  }

  // ── 9. A preview per branch ─────────────────────────────────────────────────
  {
    const branchDb = "postgres://branche:" + ["se", "cret-de-bran", "che"].join("") + "@hote/branche";
    const pv = await run(join(ciDir, "host-ci.mjs"), ["deploy", "--environment", "preview", "--pass-env", "DATABASE_URL"], { cwd: repo, env: ciEnv({ GITHUB_SHA: sha(8), GITHUB_REF_NAME: "feat/Essai", DATABASE_URL: branchDb }) });
    const preview = [...scaleway.containers.values()].find((c) => c.name === scw.previewName("feat/Essai"));
    check("a branch gets its own container, named after it, its database given by name for this deployment", pv.code === 0 && preview?.status === "ready" && preview.secret_environment_variables.DATABASE_URL === branchDb && preview.tags.includes("hypervibe-branch:feat/Essai"), `${pv.err.slice(-300)}`);
    const pvSecret = [...scaleway.secrets.values()].find((x) => x.path === "/hypervibe/atelier" && x.name === "preview");
    const pvValues = JSON.parse(Buffer.from([...scaleway.versions.get(pvSecret.id)].reverse().find((x) => x.status === "enabled").data, "base64").toString("utf8"));
    check("... and that branch's database is never written into the previews' shared values", pvValues.DATABASE_URL === SECRET_VALUE);
    // Scaleway does not keep a preview out of search engines (a preview of the trial of
    // 30/09/2026 said `index, follow`): its build says it is one, and the project answers noindex.
    const builds = docker().filter((x) => x.args[0] === "buildx");
    const pvBuild = builds[builds.length - 1];
    check("... its build says it is a preview (HYPERVIBE_PREVIEW), the project then answering noindex", /^HYPERVIBE_PREVIEW='1'$/m.test(pvBuild?.secretFile ?? ""), pvBuild?.secretFile?.split("\n").map((l) => l.split("=")[0]).join(","));
    check("... the build only: never a variable of the container, never a production build", preview && !("HYPERVIBE_PREVIEW" in preview.environment_variables) && !("HYPERVIBE_PREVIEW" in preview.secret_environment_variables) && !("HYPERVIBE_PREVIEW" in pvValues) && builds.filter((x) => x.args.some((a) => /:production-/.test(a))).every((x) => !(x.secretFile ?? "").includes("HYPERVIBE_PREVIEW")) && builds.some((x) => x.args.some((a) => /:production-/.test(a))));
    const list = await cli(["previews"], { dir });
    check("the previews are listed with their branch and their state", list.code === 0 && list.out.previews?.length === 1 && list.out.previews[0].branch === "feat/Essai" && list.out.previews[0].state === "ready", JSON.stringify(list.out));
    check("... a project without a sign-in gives its preview no address of its own", preview && !("AUTH_URL" in preview.environment_variables) && !("AUTH_URL" in preview.secret_environment_variables));
    // A project that has a sign-in (21/11/2026): a branch's first preview, made by the continuous
    // integration, is given ITS OWN address once its container exists, in one more update.
    {
      const pkg = readFileSync(join(repo, "package.json"), "utf8");
      writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "atelier", private: true, dependencies: { "next-auth": "5.0.0-beta.32" } }));
      const signed = await run(join(ciDir, "host-ci.mjs"), ["deploy", "--environment", "preview"], { cwd: repo, env: ciEnv({ GITHUB_SHA: "c".repeat(40), GITHUB_REF_NAME: "feat/connexion" }) });
      writeFileSync(join(repo, "package.json"), pkg);
      const pvSigned = [...scaleway.containers.values()].find((c) => c.name === scw.previewName("feat/connexion"));
      const own = pvSigned?.public_endpoint ? `https://${pvSigned.public_endpoint}` : null;
      check("a preview of a project that has a sign-in, made by the continuous integration, gets its OWN address in AUTH_URL, a plain variable, in one more update", signed.code === 0 && pvSigned?.status === "ready" && pvSigned.environment_variables.AUTH_URL === own && !("AUTH_URL" in pvSigned.secret_environment_variables) && pvSigned.deployments === 2, `${signed.err.slice(-300)} ${JSON.stringify(pvSigned?.environment_variables)}`);
      const pvShared = [...scaleway.secrets.values()].find((x) => x.path === "/hypervibe/atelier" && x.name === "preview");
      const sharedValues = JSON.parse(Buffer.from(String(scaleway.versions.get(pvShared?.id)?.filter((v) => v.status === "enabled").at(-1)?.data ?? "e30="), "base64").toString("utf8"));
      check("... never among the previews' shared values", !("AUTH_URL" in sharedValues), JSON.stringify(Object.keys(sharedValues)));
      if (pvSigned) await cli(["delete-preview", pvSigned.id], { dir });
    }
    const webId = [...scaleway.containers.values()].find((c) => c.name === "web")?.id;
    const refused = await cli(["delete-preview", webId], { dir });
    check("the production container is never deleted as a preview", refused.code === EXIT.ERROR && [...scaleway.containers.values()].some((c) => c.name === "web"));
    const del = await cli(["delete-preview", preview?.id], { dir });
    check("... a preview is", del.code === 0 && del.out.deleted === true && !scaleway.containers.has(preview?.id));
    // Every branch's preview shares the `preview-` tags of the site's one image: with the five
    // newest kept across all branches, a sixth branch took the image an older preview still ran
    // (review of 19/11/2026).
    const old = await run(join(ciDir, "host-ci.mjs"), ["deploy", "--environment", "preview"], { cwd: repo, env: ciEnv({ GITHUB_SHA: sha(9), GITHUB_REF_NAME: "ancienne" }) });
    for (let i = 1; i <= 6; i += 1) await run(join(ciDir, "host-ci.mjs"), ["deploy", "--environment", "preview"], { cwd: repo, env: ciEnv({ GITHUB_SHA: `${i}`.repeat(39) + "b", GITHUB_REF_NAME: `branche-${i}` }) });
    const olderOne = [...scaleway.containers.values()].find((c) => c.name === scw.previewName("ancienne"));
    const previewTags = [...scaleway.tags.values()].filter((t) => t.name.startsWith("preview-")).map((t) => t.name);
    check("the image a preview still runs is never pruned, however many branches came after", old.code === 0 && olderOne?.image.endsWith(`:preview-${sha(9)}`) && previewTags.includes(`preview-${sha(9)}`), `${old.err.slice(-200)} ${previewTags.map((t) => t.slice(0, 14)).join(",")}`);
    const run_ = new Set([...scaleway.containers.values()].map((c) => c.image.split(":").pop()));
    check("... and the registry stays bounded: beside the images still run, four older ones at most", previewTags.filter((t) => !run_.has(t)).length <= 4, String(previewTags.length));
    for (const c of [...scaleway.containers.values()].filter((x) => x.name.startsWith("pv-"))) await cli(["delete-preview", c.id], { dir });
  }

  // ── 10. A build that fails leaves production as it was ─────────────────────
  {
    const before = [...scaleway.containers.values()].find((c) => c.name === "web")?.image;
    const broken = await run(join(ciDir, "host-ci.mjs"), ["deploy", "--environment", "production"], { cwd: repo, env: ciEnv({ GITHUB_SHA: sha(9), FAKE_DOCKER_FAIL: "build" }) });
    const after = [...scaleway.containers.values()].find((c) => c.name === "web")?.image;
    const lastBuild = docker().filter((x) => x.args[0] === "buildx").at(-1);
    const src = /src=([^,\s]+)/.exec(lastBuild?.args.find((a) => a.startsWith("id=buildenv")) ?? "")?.[1] ?? "";
    check("a build that fails stops the run, and production keeps its image", broken.code === 1 && after === before && /could not be built/.test(broken.out), broken.out.slice(-300));
    check("... the values' file is gone all the same", Boolean(src) && !existsSync(src));
  }

  // ── 11. Keys that may not ──────────────────────────────────────────────────
  {
    const voisin = await mod.findApp({ name: "voisin" });
    const theirs = await mod.projectAccess(voisin);
    const theirToken = theirs.variables.find((v) => v.name === CI_SECRETS.token)?.value;
    const wrong = await run(join(ciDir, "host-ci.mjs"), ["deploy", "--environment", "production"], { cwd: repo, env: ciEnv({ GITHUB_SHA: sha(9), HOST_TOKEN: theirToken }) });
    check("another site's key cannot touch this site: refused before anything is built (rule 9)", wrong.code === 1 && /refused the site's key/.test(wrong.out) && !docker().some((x) => x.args[0] === "login" && x.stdin === theirToken), wrong.out.slice(-300));
    // The same script serves a person's project and an organisation's: who renews the key is said for
    // both, never "the administrator" alone (final review, 3.4).
    check("... and who renews the key is said for both harnesses: /rotate-secret in a person's project, /rotate-tokens in an organisation's", /\/rotate-secret in a person's project/.test(wrong.out) && /\/rotate-tokens in an organisation's/.test(wrong.out), wrong.out.slice(-300));
    const missing = await run(join(ciDir, "host-ci.mjs"), ["deploy", "--environment", "production"], { cwd: repo, env: ciEnv({ GITHUB_SHA: sha(9), HOST_TOKEN: "" }) });
    check("... and a repository without its key says what is missing, and who posts it in both harnesses", missing.code === 1 && /HOST_TOKEN/.test(missing.out) && /\/add-collab in a person's project/.test(missing.out) && /mint-site-key in an organisation's/.test(missing.out), missing.out.slice(-300));
  }

  // ── 12. A domain of the person's ───────────────────────────────────────────
  {
    const web = [...scaleway.containers.values()].find((c) => c.name === "web");
    const early = await cli(["domain", "attach", "app.exemple.fr"], { dir });
    check("a domain whose record is not in place yet: the records are given, nothing is added at Scaleway (it would fail its check)", early.code === 0 && early.out.verified === false && early.out.waiting === "dns" && early.out.records?.some((r) => r.type === "CNAME" && r.value === web.public_endpoint && r.for === "subdomain") && early.out.records?.some((r) => r.for === "apex" && r.flattening === true) && scaleway.domains.size === 0, JSON.stringify(early.out));
    scaleway.dns.set("app.exemple.fr", ["51.159.0.10"]);
    scaleway.dns.set(web.public_endpoint, ["51.159.0.10"]);
    const pending = await cli(["domain", "status", "app.exemple.fr"], { dir });
    check("... once the record leads to the container, the status completes the attachment", pending.code === 0 && scaleway.domains.size === 1 && ["pending", "ready"].includes(pending.out.certificate), JSON.stringify(pending.out));
    const ready = await cli(["domain", "status", "app.exemple.fr"], { dir });
    check("... then its certificate is ready", ready.code === 0 && ready.out.verified === true && ready.out.certificate === "ready", JSON.stringify(ready.out));
    const addr = await cli(["address"], { dir });
    check("the person's ready domain wins over Scaleway's address, which stays an alias", addr.out.url === "https://app.exemple.fr" && addr.out.aliases.includes(`https://${web.public_endpoint}`));
    const owns = await cli(["owns", "https://app.exemple.fr"], { dir });
    check("... it is the site's own, and not on the host's domain (a new domain never repoints it)", owns.out.owned === true && owns.out.onHostDomain === false);
    // An address taken off the site, so that another one carries it (lot 7, 4d: /transfer-project).
    const off = await cli(["domain", "detach", "app.exemple.fr"], { dir });
    const back = await cli(["address"], { dir });
    check("taking the domain off: deleted at Scaleway and read back; the site's address is Scaleway's again", off.code === 0 && off.out.detached === true && off.out.wasAttached === true && scaleway.domains.size === 0 && back.out.url === `https://${web.public_endpoint}`, JSON.stringify(off.out));
    const twice = await cli(["domain", "detach", "app.exemple.fr"], { dir });
    check("... asked again: not carried, said so, not a failure", twice.code === 0 && twice.out.detached === false && twice.out.wasAttached === false, JSON.stringify(twice.out));
    await cli(["domain", "status", "app.exemple.fr"], { dir });
    scaleway.keepDomainsOnDelete = true;
    const lost = await cli(["domain", "detach", "app.exemple.fr"], { dir });
    scaleway.keepDomainsOnDelete = false;
    check("a removal Scaleway answers and does not apply is never said done (read back)", lost.code === EXIT.ERROR && /not said detached/.test(lost.out.error ?? "") && scaleway.domains.size === 1, JSON.stringify(lost.out));
    // A host that keeps no redirect (lot 8, step 5b): www attached as it is, the redirect in the code.
    const wwwScw = await cli(["domain", "attach", "www.exemple.fr", "--redirect-to", "exemple.fr"], { dir });
    check("a host that keeps no redirect: the address attached as it is, the redirect left to the project's code", wwwScw.code === 0 && wwwScw.out.redirect === null && wwwScw.out.redirectIn === "code" && wwwScw.out.records?.some((r) => r.for === "subdomain"), JSON.stringify(wwwScw.out));
  }

  // ── 12 bis. Asleep by default, or one instance always on (the author, 29/09/2026) ─
  {
    const lim = await cli(["limits"], { dir });
    check("the site sleeps by default after 15 minutes without a visit, and the plan says what keeping it awake costs", lim.code === 0 && lim.out.sleep?.afterMinutes === 15 && lim.out.sleep.byDefault === true && /EUR/.test(lim.out.sleep.alwaysOnCost ?? ""), JSON.stringify(lim.out.sleep));
    const web = () => [...scaleway.containers.values()].find((c) => c.name === "web");
    const asleep = await cli(["always-on"], { dir });
    check("reading the choice: asleep, production scaled to zero, the cost said", asleep.code === 0 && asleep.out.on === false && asleep.out.production?.running === false && /EUR/.test(asleep.out.cost ?? ""), JSON.stringify(asleep.out));
    const both = await cli(["always-on", "--on", "--off"], { dir });
    check("--on and --off together: refused, nothing changed", both.code === EXIT.ERROR && !ns.tags.includes("hypervibe-always-on") && web()?.min_scale === 0);
    const on = await cli(["always-on", "--on"], { dir });
    check("--on: recorded on the site, and production keeps one instance at once (read back)", on.code === 0 && on.out.on === true && on.out.verified === true && ns.tags.includes("hypervibe-always-on") && web()?.min_scale === 1, JSON.stringify(on.out));
    // A minimum changed by hand in the console lasts until the next deployment: the site's choice wins.
    web().min_scale = 0;
    const kept = await run(join(ciDir, "host-ci.mjs"), ["deploy", "--environment", "production"], { cwd: repo, env: ciEnv({ GITHUB_SHA: sha(10) }) });
    check("... the next deployment keeps it, over a minimum changed by hand: the continuous integration applies the site's choice", kept.code === 0 && web()?.min_scale === 1 && web()?.image.endsWith(`production-${sha(10)}`), `exit ${kept.code}, min_scale ${web()?.min_scale}`);
    const pv = await run(join(ciDir, "host-ci.mjs"), ["deploy", "--environment", "preview"], { cwd: repo, env: ciEnv({ GITHUB_SHA: sha(13), GITHUB_REF_NAME: "veille" }) });
    const preview = [...scaleway.containers.values()].find((c) => c.name === scw.previewName("veille"));
    check("... a preview still sleeps", pv.code === 0 && preview?.min_scale === 0, pv.out.slice(-300));
    const off = await cli(["always-on", "--off"], { dir });
    const redeployed = await run(join(ciDir, "host-ci.mjs"), ["deploy", "--environment", "production"], { cwd: repo, env: ciEnv({ GITHUB_SHA: sha(12) }) });
    check("--off: asleep again, the tag gone, production scaled to zero, and still after the next deployment", off.code === 0 && off.out.on === false && off.out.verified === true && !ns.tags.includes("hypervibe-always-on") && redeployed.code === 0 && web()?.min_scale === 0, JSON.stringify(off.out));
    check("the wake announced is the one of the size a site is created at", lim.out.sleep.wakeSeconds === 25, String(lim.out.sleep.wakeSeconds));
    // A container the continuous integration made before 13/12/2026: no size asked, so the
    // provider's default, and no mark.
    Object.assign(web(), { mvcpu_limit: 1000, memory_limit_bytes: 2048 * 1000 * 1000, tags: web().tags.filter((t) => t !== "hypervibe-sized") });
    const costly = await cli(["always-on"], { dir });
    check("always-on says the cost at the size the container really has (about 34 EUR at the provider's default)", costly.code === 0 && /about 34 EUR/.test(costly.out.cost ?? "") && costly.out.size?.mvcpu === 1000, JSON.stringify(costly.out));
    const deploysBefore = web().deployments;
    const shrunk = await run(join(ciDir, "host-ci.mjs"), ["deploy", "--environment", "production"], { cwd: repo, env: ciEnv({ GITHUB_SHA: sha(14) }) });
    check("the continuous integration brings a container nobody sized to the harness's size, once, in the same update as the image", shrunk.code === 0 && web().mvcpu_limit === 280 && web().memory_limit_bytes === 512 * 1024 * 1024 && web().tags.includes("hypervibe-sized") && web().tags.includes("hypervibe-site") && web().deployments === deploysBefore + 1, JSON.stringify({ code: shrunk.code, cpu: web().mvcpu_limit, tags: web().tags, deployments: web().deployments - deploysBefore }));
    check("... and its log says it, with what it changes for the first visit after a sleep", /nobody chose/.test(shrunk.out) && /longer to wake/.test(shrunk.out), shrunk.out.slice(-500));
    Object.assign(web(), { mvcpu_limit: 1000, memory_limit_bytes: 2048 * 1024 * 1024 });
    const keptSize = await run(join(ciDir, "host-ci.mjs"), ["deploy", "--environment", "production"], { cwd: repo, env: ciEnv({ GITHUB_SHA: sha(15) }) });
    check("a size given by hand after that is a choice: the continuous integration keeps it, and says nothing", keptSize.code === 0 && web().mvcpu_limit === 1000 && web().memory_limit_bytes === 2048 * 1024 * 1024 && !/nobody chose/.test(keptSize.out), JSON.stringify({ code: keptSize.code, cpu: web().mvcpu_limit }));
    Object.assign(web(), { mvcpu_limit: 280, memory_limit_bytes: 512 * 1024 * 1024 });
  }

  // ── 12 ter. Writing the values for development, which Scaleway does not have ─
  // Development is the project's .env there: the helper writes it and never asks the host (which
  // would refuse, and fail the whole push). The collaborator's harness writes through the forge:
  // its facade keeps to the same environments, played by its test-push-env-enterprise.mjs.
  if (creds.REACHES_HOST !== "forge") {
    const proj = project({
      ".env": "AUTRE=1\n",
      ".hypervibe/stack.json": { host: "scaleway" },
      ".hypervibe/resources.json": manifest,
    });
    const home = join(WORK, "home-push");
    // The module's recette options in the machine's manifest: a project's may not carry them.
    mkdirSync(join(home, ".hypervibe"), { recursive: true });
    writeFileSync(join(home, ".hypervibe", "stack.json"), JSON.stringify({ host: { provider: "scaleway", retryDelays: [0], pollSeconds: 0 } }));
    const keyEnv = creds.LOCAL_SIGN_IN === false
      ? { HV_SCALEWAY_ACCESS_KEY_ID: KEY.accessKeyId, HV_SCALEWAY_SECRET_ACCESS_KEY: KEY.secretKey }
      : { SCW_ACCESS_KEY: KEY.accessKeyId, SCW_SECRET_KEY: KEY.secretKey };
    const env = { ...process.env, ...keyEnv, HYPERVIBE_HOST_API: server.url, HYPERVIBE_STACK_HOME: home };
    delete env.HYPERVIBE_STACK_HOST;
    const PUSH = join(SCRIPTS, "push-env-vars.mjs");
    const prod = [...scaleway.secrets.values()].find((s) => s.path === "/hypervibe/atelier" && s.name === "production");
    const versions = () => scaleway.versions.get(prod.id).length;
    const prodValues = () => JSON.parse(Buffer.from([...scaleway.versions.get(prod.id)].reverse().find((x) => x.status === "enabled").data, "base64").toString("utf8"));
    const before = versions();
    const dev = await run(PUSH, ["--target=development", "NEXT_PUBLIC_APP_URL=http://localhost:3000"], { cwd: proj, env });
    check("push-env-vars for development, at a host that has none: the .env holds it, the host is not asked, a success", dev.code === 0 && /keeps no development environment/.test(dev.out) && readFileSync(join(proj, ".env"), "utf8").includes("NEXT_PUBLIC_APP_URL=http://localhost:3000") && versions() === before, `${dev.code} ${dev.out.slice(-300)} ${dev.err.slice(-300)}`);
    const mixed = await run(PUSH, ["--target=production,development", "MELANGE=oui"], { cwd: proj, env });
    check("... asked with production: production gets it, development stays in the .env", mixed.code === 0 && prodValues().MELANGE === "oui" && readFileSync(join(proj, ".env"), "utf8").includes("MELANGE=oui"), `${mixed.code} ${mixed.out.slice(-300)} ${mixed.err.slice(-300)}`);
    const beforeMany = versions();
    const many = await run(PUSH, ["--no-local", "LOT_A=1", "LOT_B=2", "LOT_C=3"], { cwd: proj, env });
    check("push-env-vars writes the keys of the same environments in ONE write: an environment kept whole is not rewritten key after key", many.code === 0 && versions() === beforeMany + 1 && prodValues().LOT_A === "1" && prodValues().LOT_B === "2" && prodValues().LOT_C === "3", `${many.code} ${versions() - beforeMany} ${many.err.slice(-300)}`);
    const nowhere = await run(PUSH, ["--no-local", "--target=development", "RIEN=1"], { cwd: proj, env });
    check("... --no-local with development only: written nowhere, so a failure, never a success", nowhere.code === 1 && /Nothing written/.test(nowhere.err) && !("RIEN" in prodValues()), `${nowhere.code} ${nowhere.err.slice(-300)}`);
  }

  // ── 13. What the plan allows, what a project carries (rule 8) ──────────────
  {
    const lim = await cli(["limits"], { dir });
    check("the plan is said in one place, dated: pay as you go, commercial use, a DPA, scale to zero", lim.code === 0 && lim.out.plan === "pay-as-you-go" && lim.out.commercialUse === true && lim.out.dpa === true && lim.out.scaleToZero === true && Boolean(lim.out.checked) && lim.out.sources.length > 0);
    const runtime = await cli(["runtime"], { dir });
    const files = Object.fromEntries((runtime.out.files ?? []).map((x) => [x.path, x.content]));
    check("a project carries a Dockerfile building Next.js's standalone output, its values as a build secret", /output: \\"standalone\\"/.test(files.Dockerfile ?? "") && /--mount=type=secret,id=buildenv/.test(files.Dockerfile ?? "") && /HOSTNAME=0\.0\.0\.0/.test(files.Dockerfile ?? "") && runtime.out.nextConfig?.output === "standalone");
    check("... and a .dockerignore that keeps every .env out of the image", /^\.env$/m.test(files[".dockerignore"] ?? "") && /^\.env\.\*$/m.test(files[".dockerignore"] ?? ""));
    const dockerfile = files.Dockerfile ?? "";
    const envAt = dockerfile.search(/^ENV .*\bHYPERVIBE_STANDALONE=1\b/m);
    // The build command itself (the last line of its RUN), not a comment that names it.
    const buildAt = dockerfile.search(/^\s+pnpm build\s*$/m);
    check("the standalone output is asked for the image's build only: the Dockerfile sets the variable the configuration reads, before the build", runtime.out.nextConfig?.whenEnv === "HYPERVIBE_STANDALONE" && envAt >= 0 && buildAt > envAt, JSON.stringify(runtime.out.nextConfig));
    // The frozen install needs pnpm's settings where the harness writes them (overrides, the
    // dependencies allowed to build): without them it refuses the lockfile.
    const install = dockerfile.split("\n").find((l) => l.startsWith("COPY package.json")) ?? "";
    check("the install step copies pnpm-workspace.yaml with the lockfile: a frozen install would refuse it without", install.includes("pnpm-lock.yaml*") && install.includes("pnpm-workspace.yaml*"), install);
    check("the image installs with the pnpm the project records (asked of the writers, said in the build's log): never corepack's latest", runtime.out.pinPackageManager === true && /^RUN pnpm --version && pnpm install --frozen-lockfile$/m.test(dockerfile));
    const chain = readFileSync(join(MODULE_DIR, "ci", "host-ci.mjs"), "utf8");
    check("a preview answers noindex: the configuration is asked for it on the variable the chain sets for a preview's build, the same name on both sides", runtime.out.nextConfig?.noindexWhenEnv === "HYPERVIBE_PREVIEW" && chain.includes('const PREVIEW_ENV = "HYPERVIBE_PREVIEW";'), JSON.stringify(runtime.out.nextConfig));
    const sub = await cli(["subprocessor", "--region", "fr-par"], { dir });
    check("the privacy registry entry says the EU, no transfer, and the region", sub.code === 0 && sub.out.entry?.isEUResident === true && /fr-par/.test(sub.out.entry?.purpose ?? ""));
  }

  // ── 14. Suspend, destroy ───────────────────────────────────────────────────
  {
    const wrongName = await cli(["suspend", "--confirm", "atelier2"], { dir });
    check("suspending needs the site's exact name repeated", wrongName.code === EXIT.ERROR);
    const sus = await cli(["suspend", "--confirm", "atelier"], { dir });
    check("suspended: every container private, nothing destroyed", sus.code === 0 && sus.out.suspended === true && [...scaleway.containers.values()].filter((c) => c.namespace_id === ns?.id).every((c) => c.privacy === "private"));
    // A step that fails must leave the site findable: its namespace, its only record, goes last
    // (review of 19/11/2026: removed first, it left the values and the registry with nothing to
    // find them by, and the next run answered "absent").
    let refuse = true;
    const registryDown = (url, init = {}) => {
      if (refuse && String(init.method ?? "GET").toUpperCase() === "DELETE" && /\/registry\/v1\/regions\/[^/]+\/namespaces\//.test(String(url))) {
        refuse = false;
        return Promise.resolve(new Response(JSON.stringify({ message: "internal error" }), { status: 500, headers: { "content-type": "application/json" } }));
      }
      return scaleway.fetch(url, init);
    };
    scw.configure({ credential: () => KEY, options: OPTS, projectDir: WORK, fetchImpl: registryDown });
    const halfway = await rejects(scw.destroyApp(await scw.findApp({ name: "atelier" }), { confirm: "atelier" }));
    const still = [...scaleway.namespaces.values()].find((x) => x.name === "atelier");
    check("a destruction that fails half-way leaves the site's record: the namespace is still there, the registry too, nothing orphaned", halfway !== null && Boolean(still) && still.status !== "deleting" && scaleway.registries.has(registry?.id), `${halfway?.message} ${still?.status}`);
    const gone = await cli(["destroy", "--confirm", "atelier"], { dir });
    check("... and the next run takes it up again: the containers, the namespace, the registry and the values", gone.code === 0 && gone.out.destroyed === true && ![...scaleway.namespaces.values()].some((x) => x.name === "atelier") && !scaleway.registries.has(registry?.id) && [...scaleway.secrets.values()].filter((s) => s.path === "/hypervibe/atelier").every((s) => s.status === "scheduled_for_deletion"), JSON.stringify(gone.out));
    check("... and the project's Scaleway Project stays: it may hold the project's storage and database", [...account.projects.values()].some((p) => p.name === "hypervibe-atelier"));
  }

  // ── 15. The project's Project, removed once it is empty (removeEmptyScope, 08/12/2026) ──
  // A real /delete-project of a project without a database (07/12/2026) left the Project, empty:
  // only the database's module removed it. Scaleway deletes a Project only when it holds nothing
  // (412), and what a site had in it takes a moment to leave.
  {
    const projectOf = (name) => [...account.projects.values()].find((p) => p.name === name);
    const deletions = (id) => account.calls.filter((c) => c.method === "DELETE" && c.path === `/account/v3/projects/${id}`).length;
    // The stand-in refuses a Project that holds a registry, a namespace, or something else
    // (`other`: the project's files or database); `onAsk` lets time pass between two asks.
    const other = new Set();
    let onAsk = () => {};
    account.holds = (id) => {
      onAsk(id);
      return other.has(id) || [...scaleway.registries.values()].some((r) => r.project_id === id) || [...scaleway.namespaces.values()].some((x) => x.project_id === id);
    };
    const mod = direct();

    const everyDeletion = () => account.calls.filter((c) => c.method === "DELETE" && c.path.startsWith("/account/v3/projects/")).length;
    const deletionsBefore = everyDeletion();
    const nobody = await mod.removeEmptyScope({ scope: "hypervibe-personne" });
    check("a Project that is not there: said gone already, no deletion asked of Scaleway", nobody.removed === true && nobody.absent === true && everyDeletion() === deletionsBefore, JSON.stringify(nobody));
    const unnamed = await rejects(mod.removeEmptyScope({}));
    check("... and without its exact name nothing is looked for", unnamed?.code === EXIT.ERROR && /exact name/.test(unnamed.message ?? ""), unnamed?.message);

    // The site destroyed above left its Project empty: it goes at the first ask.
    const empty = projectOf("hypervibe-atelier");
    const first = await mod.removeEmptyScope({ scope: "hypervibe-atelier" });
    check("an empty Project is deleted at the first ask", first.removed === true && first.absent === undefined && deletions(empty?.id) === 1 && !projectOf("hypervibe-atelier"), `${JSON.stringify(first)} ${deletions(empty?.id)}`);

    // What the site had is still leaving: its registry (images take minutes), then a namespace on
    // its way out (the processes', deleted beside the site). Waited for, well past the grace.
    const late = await mod.createApp({ name: "tardif" });
    const lateProject = projectOf("hypervibe-tardif");
    const lateNs = [...scaleway.namespaces.values()].find((x) => x.name === "tardif");
    const lateRegistry = [...scaleway.registries.values()].find((r) => r.project_id === lateProject?.id);
    scaleway.namespaces.delete(lateNs?.id);
    const leavingNs = { id: randomUUID(), name: "processes", project_id: lateProject?.id, region: "nl-ams", status: "deleting", description: "", tags: ["hypervibe-processes"], environment_variables: {}, secret_environment_variables: {}, created_at: "2026-12-08T10:00:00.000Z" };
    let asks = 0;
    onAsk = (id) => {
      if (id !== lateProject?.id) return;
      asks += 1;
      if (asks === 5) {
        scaleway.registries.delete(lateRegistry?.id);
        scaleway.namespaces.set(leavingNs.id, leavingNs);
      }
      if (asks === 10) scaleway.namespaces.delete(leavingNs.id);
    };
    const waited = await mod.removeEmptyScope({ scope: "hypervibe-tardif" });
    check("a Project whose site is still leaving (its registry, then a namespace on its way out in another region) is waited for, then deleted", late.created === true && waited.removed === true && asks === 10 && deletions(lateProject?.id) === 10 && !projectOf("hypervibe-tardif") && typeof waited.waitedSeconds === "number", `${JSON.stringify(waited)} asks ${asks}`);

    // ... but never for ever: the wait has an end, said as what it is.
    await mod.createApp({ name: "lent" });
    const slowProject = projectOf("hypervibe-lent");
    scaleway.namespaces.delete([...scaleway.namespaces.values()].find((x) => x.name === "lent")?.id);
    onAsk = () => {};
    const slow = await mod.removeEmptyScope({ scope: "hypervibe-lent" }, { tries: 8, every: 0 });
    check("... a registry that has not left at the end of the wait: not removed, said as still being emptied with what is left, the Project kept", slow.removed === false && slow.holdsOther === undefined && /still emptying it after 0 s \(the registry hv-lent-[0-9a-f]{6}\)$/.test(slow.why ?? "") && deletions(slowProject?.id) === 8 && Boolean(projectOf("hypervibe-lent")), JSON.stringify(slow));

    // Nothing of the site is left and Scaleway still refuses: the Project holds something else
    // (the files or the database the person kept). Said at once, never after five minutes.
    await mod.createApp({ name: "garde" });
    const keptProject = projectOf("hypervibe-garde");
    const keptNs = [...scaleway.namespaces.values()].find((x) => x.name === "garde");
    scaleway.registries.delete([...scaleway.registries.values()].find((r) => r.project_id === keptProject?.id)?.id);
    // A namespace of another capability that stays (not the site's, not leaving) is "something else".
    keptNs.tags = ["hypervibe-processes"];
    other.add(keptProject?.id);
    const held = await mod.removeEmptyScope({ scope: "hypervibe-garde" });
    check("a Project that holds something else than the site: the wait stops after a short grace (6 asks out of 60), said with why, the Project kept", held.removed === false && held.holdsOther === true && /something else/.test(held.why ?? "") && deletions(keptProject?.id) === 6 && Boolean(projectOf("hypervibe-garde")), `${JSON.stringify(held)} ${deletions(keptProject?.id)}`);

    // Every other refusal stops at once, with what Scaleway said.
    account.callerRights = ["iam"];
    const before = deletions(keptProject?.id);
    const refused = await mod.removeEmptyScope({ scope: "hypervibe-garde" });
    account.callerRights = ["iam", "projects"];
    check("a refusal that is not \"it still holds something\" stops at the first ask, with its reason", refused.removed === false && refused.holdsOther === undefined && /may not/.test(refused.why ?? "") && deletions(keptProject?.id) === before + 1, JSON.stringify(refused));
    // A look that fails is never read as "nothing of the site is left" (rule 4).
    const blind = (url, init = {}) => (String(init.method ?? "GET").toUpperCase() === "GET" && /\/registry\/v1\/regions\/[^/]+\/namespaces(\?|$)/.test(String(url)) ? Promise.resolve(new Response(JSON.stringify({ message: "internal error" }), { status: 500, headers: { "content-type": "application/json" } })) : scaleway.fetch(url, init));
    scw.configure({ credential: () => KEY, options: { ...OPTS, ownMachine: false }, projectDir: WORK, fetchImpl: blind });
    const unread = await scw.removeEmptyScope({ scope: "hypervibe-garde" });
    check("... and a refused Project whose content cannot be read: not removed, said so, never taken for one that holds something else", unread.removed === false && unread.holdsOther === undefined && /could not be read/.test(unread.why ?? ""), JSON.stringify(unread));
    account.holds = () => false;
    direct();
  }

  // ── 16. A registry call Scaleway refuses, then accepts (07 and 08/12/2026) ──────
  // Its registry service sometimes answers 403 to a key that holds the right, and the same call
  // sent again goes through: on the creation of a site's registry during a real /bootstrap (the
  // Project was taken back, the run stopped), then on a registry's deletion.
  {
    const { scalewayHostApi, HostPermissionError } = await load("host/providers/scaleway/api.mjs");
    const isRegistryWrite = (method, url) => ["POST", "DELETE"].includes(method) && /\/registry\/v1\/regions\/[^/]+\/namespaces(\/[^/?]+)?$/.test(String(url).split("?")[0]);
    /** Scaleway's refusal, `times` times, on the calls `match` names; then the stand-in answers. */
    const refusing = (times, match = isRegistryWrite) => {
      const f = (url, init = {}) => {
        const method = String(init.method ?? "GET").toUpperCase();
        if (!match(method, url)) return scaleway.fetch(url, init);
        f.sent += 1;
        if (f.sent > times) return scaleway.fetch(url, init);
        return Promise.resolve(new Response(JSON.stringify({ type: "permissions_denied", message: "insufficient permissions" }), { status: 403, headers: { "content-type": "application/json" } }));
      };
      f.sent = 0;
      return f;
    };
    const client = (fetchImpl) => scalewayHostApi({ secretKey: KEY.secretKey, fetchImpl, retryDelays: [0], refusedDelays: [0, 0] });
    const settled = (promise) => promise.then((value) => ({ value }), (error) => ({ error }));
    const home = [...account.projects.values()].find((p) => p.name === "hypervibe-voisin");
    const named = (name) => [...scaleway.registries.values()].find((r) => r.name === name);

    const once = refusing(1);
    const made = await settled(client(once).createRegistry("fr-par", { name: "hv-rebond-0a1b2c", projectId: home?.id, description: "recette" }));
    check("a registry's creation refused once (403) is sent again, and made", Boolean(made.value?.id) && once.sent === 2 && named("hv-rebond-0a1b2c")?.id === made.value?.id, `${made.error?.message} sent ${once.sent}`);
    const thrice = refusing(3);
    const never = await rejects(client(thrice).createRegistry("fr-par", { name: "hv-refus-0a1b2c", projectId: home?.id, description: "recette" }));
    check("... refused three times: the refusal for lack of rights it always was, and nothing made", never instanceof HostPermissionError && never.permission === true && never.status === 403 && thrice.sent === 3 && !named("hv-refus-0a1b2c"), `${never?.name} ${never?.message} sent ${thrice.sent}`);

    const gone = refusing(1);
    // Made without a refusal, so that the deletion's own cases stand whatever became of the creation's.
    const leaves = await client(scaleway.fetch).createRegistry("fr-par", { name: "hv-part-0a1b2c", projectId: home?.id, description: "recette" });
    const deleted = await settled(client(gone).deleteRegistry("fr-par", leaves.id));
    check("a registry's deletion refused once (403) is sent again, and done", !deleted.error && gone.sent === 2 && !named("hv-part-0a1b2c"), `${deleted.error?.message} sent ${gone.sent}`);
    const stays = await client(scaleway.fetch).createRegistry("fr-par", { name: "hv-reste-0a1b2c", projectId: home?.id, description: "recette" });
    const stuck = refusing(3);
    const kept = await rejects(client(stuck).deleteRegistry("fr-par", stays.id));
    check("... refused three times: the same refusal, the registry still there", kept instanceof HostPermissionError && stuck.sent === 3 && named("hv-reste-0a1b2c")?.id === stays.id, `${kept?.name} ${kept?.message} sent ${stuck.sent}`);
    await client(scaleway.fetch).deleteRegistry("fr-par", stays.id);

    // Every other call keeps its refusal as it is: one 403, said at once.
    const elsewhere = refusing(1, (method, url) => method === "POST" && /\/containers\/v1\/regions\/[^/]+\/namespaces$/.test(String(url).split("?")[0]));
    const other = await rejects(client(elsewhere).createNamespace("fr-par", { name: "ailleurs", projectId: home?.id }));
    check("a refusal of any other call is believed at once: sent one time", other instanceof HostPermissionError && elsewhere.sent === 1 && ![...scaleway.namespaces.values()].some((x) => x.name === "ailleurs"), `${other?.message} sent ${elsewhere.sent}`);

    // The real case: the creation of a site whose registry is refused once goes through, and its
    // Project is not taken back.
    const bounce = refusing(1);
    scw.configure({ credential: () => KEY, options: { ...OPTS, refusedDelays: [0, 0], ownMachine: false }, projectDir: WORK, fetchImpl: bounce });
    const site = await settled(scw.createApp({ name: "rebond" }));
    check("a site whose registry is refused once at its creation is made all the same: its Project, its registry, its namespace", site.value?.created === true && bounce.sent === 2 && [...account.projects.values()].some((p) => p.name === "hypervibe-rebond") && [...scaleway.namespaces.values()].some((x) => x.name === "rebond"), `${site.error?.message} sent ${bounce.sent}`);
    direct();
  }
} catch (e) {
  failures += 1;
  console.log(`FAIL the recette stopped: ${e?.stack ?? e}`);
} finally {
  await server?.close();
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks`);
if (failures) {
  console.error(`${failures} FAILURE(S)`);
  process.exit(1);
}
