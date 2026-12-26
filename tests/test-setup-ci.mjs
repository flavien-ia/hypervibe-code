#!/usr/bin/env node
// test-setup-ci.mjs - The chain /add-collab puts in place (scripts/setup-ci.mjs): the repository's
// automations deploy the site with a key limited to it, the person's own key never enters the
// repository, and nothing is left half done.
//
// Before lot 5, /add-collab put the person's OWN token of the whole account in the repository and
// asked them to suspend the host's application on the forge by hand. Now: a key limited to the
// site (made here when the credential may, by hand after a sign-in, which never may), the site
// unlinked at the host (rule 1), the older secrets removed LAST, and a repository never left
// without a working key.
//
// No network, no account: the script runs as a process against the fake of the host's API (served
// on the loopback, the module's only knob) and a stand-in for the forge's command line.
//
//   node tests/test-setup-ci.mjs

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fakeVercel, serveFake } from "./fixtures/fake-vercel.mjs";
import { readFakeState } from "./fixtures/fake-state.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "..", "scripts", "setup-ci.mjs");
const FAKE_GH = join(HERE, "fixtures", "fake-github.mjs");
const REPO = "proprietaire/atelier";
const WORK = mkdtempSync(join(tmpdir(), "hv-setup-ci-"));
const TOKEN = "jeton-de-recette-setup-ci";
const TEAMS = [{ id: "team_a", slug: "equipe-a", name: "Équipe A", plan: "hobby" }];
const LEGACY = { VERCEL_TOKEN: "ancien-jeton-personnel-du-compte-entier", VERCEL_ORG_ID: "team_a", VERCEL_PROJECT_ID: "prj_x" };

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${detail})`}`);
}

let n = 0;
/** A project folder: a git repository pushing to the forge, the site recorded in its manifest,
 *  the host module's recette options (never the machine's own sign-in, no pause). */
function project(site, { remote = true, record = true, files = {}, branch = "main" } = {}) {
  n += 1;
  const dir = join(WORK, `projet-${n}`);
  mkdirSync(join(dir, ".hypervibe"), { recursive: true });
  writeFileSync(join(dir, ".hypervibe", "stack.json"), JSON.stringify({ host: { provider: "vercel", retryDelays: [0], noLocalCli: true } }));
  if (record && site) {
    writeFileSync(join(dir, ".hypervibe", "resources.json"), JSON.stringify({ version: 1, resources: [{ kind: "host-app", name: site.name, id: site.id, provider: "vercel", scope: site.accountId, region: "cdg1" }] }));
  }
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  spawnSync("git", ["init", "-q", "-b", branch], { cwd: dir, windowsHide: true });
  if (remote) spawnSync("git", ["remote", "add", "origin", "https://github.com/proprietaire/atelier.git"], { cwd: dir, windowsHide: true });
  return dir;
}

let v;
let server;
async function host({ classic = true, teams = TEAMS } = {}) {
  if (server) await server.close();
  v = fakeVercel({ token: TOKEN, teams, classic });
  server = await serveFake(v);
}

/** The forge as the module's stand-in keeps it (fixtures/fake-github.mjs): the project's repository
 *  under REPO, its secrets set from `secrets` (name and value), `notSignedIn` (nobody signed in),
 *  `secretsFail` (their list cannot be read). `read()` gives the state with a top-level `secrets`:
 *  the value each secret was given, which only a recette sees (GitHub never gives one back).
 *  `staleAccount` (an old account kept beside the active one) needs nothing here: the module asks
 *  the forge which account is active, never the command line's local status. */
function forgeState({ secrets, notSignedIn, secretsFail, staleAccount: _stale, ...rest } = {}) {
  const file = join(WORK, `forge-${Math.random().toString(36).slice(2)}.json`);
  const state = rest.repos
    ? { calls: [], ...rest }
    : {
        calls: [],
        me: "proprietaire",
        accounts: { proprietaire: { type: "User" } },
        repos: { [REPO]: { private: true, default_branch: "main", branches: { main: ["c0"] }, tags: {}, files: { main: {} }, variables: {}, secrets: {}, collaborators: {}, invitations: [], pulls: [], workflows: {}, runs: [], protection: {} } },
      };
  if (secrets) {
    state.repos[REPO].secrets = Object.fromEntries(Object.keys(secrets).map((k) => [k, "(scellé)"]));
    state.repos[REPO].secretValues = { ...secrets };
  }
  if (notSignedIn) state.me = null;
  if (secretsFail) state.fail = { ...(state.fail ?? {}), "secret list": 500 };
  writeFileSync(file, JSON.stringify(state));
  return {
    file,
    read: () => {
      const s = readFakeState(file);
      return { ...s, secrets: s.repos[REPO].secretValues ?? {} };
    },
  };
}

/** The script, as a process: ASYNCHRONOUSLY, the fake host answers from this very process. */
function run(dir, args, forge) {
  const env = { ...process.env, VERCEL_TOKEN: TOKEN, HYPERVIBE_HOST_API: server.url, HYPERVIBE_STACK_HOME: dir, HYPERVIBE_GH_BIN: FAKE_GH, FAKE_GITHUB_STATE: forge.file };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args, "--project-dir", dir], { env, cwd: dir, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (status) => {
      let out = null;
      try {
        out = JSON.parse(stdout);
      } catch {
        out = null;
      }
      resolve({ status, out, stdout, stderr });
    });
  });
}

const secretCalls = (st) => st.calls.filter((c) => c.args[0] === "secret");
const indexOfCall = (st, verb, name) => st.calls.findIndex((c) => c.args[0] === "secret" && c.args[1] === verb && c.args[2] === name);

try {
  // ── 1. A classic key of the whole account: the site's key is made here ─────
  console.log("── Une clé du compte entier : la clé du site est fabriquée ici ──");
  await host();
  {
    const p = v.project({ name: "atelier", accountId: "team_a", link: { type: "github", repo: "atelier", org: "proprietaire" } });
    const dir = project(p, { files: { "vercel.json": `${JSON.stringify({ regions: ["cdg1"], headers: [{ source: "/(.*)", headers: [{ key: "X-Frame-Options", value: "DENY" }] }] }, null, 2)}\n` } });
    const f = forgeState({ secrets: { ...LEGACY } });

    // From a working branch, the automations would reach production only at its merge, and the site
    // would be unlinked at once: nothing is changed (24/12/2026).
    const onBranch = (b) => spawnSync("git", ["symbolic-ref", "HEAD", `refs/heads/${b}`], { cwd: dir, windowsHide: true });
    onBranch("chantier");
    const side = await run(dir, ["apply"], f);
    check("apply from a working branch: refused, both branches named", side.status === 1 && side.out?.branch?.current === "chantier" && side.out?.branch?.default === "main", side.stdout + side.stderr);
    check("... and nothing changed: no key, no automation, no secret, the site still linked", v.tokens.length === 0 && !existsSync(join(dir, ".github")) && !secretCalls(f.read()).some((c) => c.args[1] !== "list") && !v.projects.find((x) => x.id === p.id)?.unlinked && Boolean(v.projects.find((x) => x.id === p.id)?.link), JSON.stringify(secretCalls(f.read()).map((c) => c.args.slice(0, 2))));
    const sideStatus = await run(dir, ["status"], f);
    check("status names the branch the folder is on, beside the default one", sideStatus.out?.currentBranch === "chantier" && sideStatus.out?.defaultBranch === "main", sideStatus.stdout);
    onBranch("main");

    const before = await run(dir, ["status"], f);
    check("status on a project without the chain: not ready, the site and the repository found", before.status === 0 && before.out?.ready === false && before.out?.site?.id === p.id && before.out?.repo === "proprietaire/atelier", before.stdout + before.stderr);
    check("... the older secrets are named, never their values", JSON.stringify(before.out?.secrets?.legacy) === JSON.stringify(Object.keys(LEGACY)) && !before.stdout.includes(LEGACY.VERCEL_TOKEN));

    const r = await run(dir, ["apply"], f);
    const st = f.read();
    const made = v.tokens.find((t) => t.projectId === p.id);
    check("apply: the site's key is made at the host, limited to that site, and filed as the repository's HOST_TOKEN", r.status === 0 && r.out?.key === "made" && made && st.secrets?.HOST_TOKEN === made.bearer, r.stdout + r.stderr);
    check("... a host that sets no end to its keys: no day of expiry said", r.out?.keyExpiresAt === null, JSON.stringify(r.out?.keyExpiresAt));
    check("... with the site's space and identifier", st.secrets?.HOST_SPACE === "team_a" && st.secrets?.HOST_SITE === p.id);
    check("... every value on the forge's standard input, never in an argument, never printed", secretCalls(st).every((c) => !c.args.join(" ").includes(made?.bearer ?? "?")) && secretCalls(st).filter((c) => c.args[1] === "set").every((c) => c.stdin) && !r.stdout.includes(made?.bearer ?? "?"));
    const deploy = readFileSync(join(dir, ".github", "workflows", "deploy.yml"), "utf8");
    const preview = readFileSync(join(dir, ".github", "workflows", "preview.yml"), "utf8");
    check("the two automations are written, and call the host's script with the site's key", /host-ci\.mjs deploy --environment production/.test(deploy) && /host-ci\.mjs deploy --environment preview/.test(preview) && /secrets\.HOST_TOKEN/.test(deploy));
    check("... the host's script and the forge's context beside them", existsSync(join(dir, ".github", "scripts", "host-ci.mjs")) && existsSync(join(dir, ".github", "scripts", "ci-context.mjs")));
    // The step that holds the key runs a fixed version of Vercel's command line, never the latest
    // one published nor a floor (03/11/2026, on 3.4.22), and never below 65.
    const hostCi = readFileSync(join(dir, ".github", "scripts", "host-ci.mjs"), "utf8");
    const pin = (hostCi.match(/VERCEL_CLI = "vercel@(\d+)\.(\d+)\.(\d+)"/) ?? []).slice(1).map(Number);
    check("the shipped host's script runs a fixed version of Vercel's CLI, 65 or later, never vercel@latest", pin.length === 3 && pin[0] >= 65 && !/vercel@latest|vercel@>=/.test(hostCi), pin.join("."));
    const runtime = JSON.parse(readFileSync(join(dir, "vercel.json"), "utf8"));
    check("the runtime file turns the host's own deployments off, and keeps its region and settings", runtime.git?.deploymentEnabled === false && JSON.stringify(runtime.regions) === '["cdg1"]' && runtime.headers?.[0]?.source === "/(.*)", JSON.stringify(runtime));
    check("the site is unlinked from its repository at the host (rule 1)", p.link === null && r.out?.link?.wasLinked === true);
    check("the older secrets are removed, the person's own token among them, and its revocation is pointed to", !("VERCEL_TOKEN" in (st.secrets ?? {})) && !("VERCEL_ORG_ID" in (st.secrets ?? {})) && /#legacy-key/.test(r.out?.legacyKeyProcedure ?? ""));
    check("... LAST: only once the site's key is filed", indexOfCall(st, "set", "HOST_TOKEN") >= 0 && indexOfCall(st, "delete", "VERCEL_TOKEN") > indexOfCall(st, "set", "HOST_TOKEN"));
    check("the files to commit are named", ["deploy.yml", "preview.yml", "host-ci.mjs", "ci-context.mjs", "vercel.json"].every((name) => (r.out?.commit ?? []).some((path) => path.endsWith(name))), JSON.stringify(r.out?.commit));

    const again = await run(dir, ["apply"], f);
    check("apply again: the key in place is kept, none made, nothing left to commit", again.status === 0 && again.out?.key === "kept" && v.tokens.filter((t) => t.projectId === p.id).length === 1 && (again.out?.commit ?? []).length === 0, again.stdout);
    const ready = await run(dir, ["status"], f);
    check("status: ready", ready.out?.ready === true && ready.out?.older === false, ready.stdout);
    check("... and a host that sets no end to its keys: no day of expiry said by the status either", ready.out?.keyExpiresAt === null && !("keyExpiryUnread" in (ready.out ?? {})), JSON.stringify(ready.out?.keyExpiresAt));

    // A workflow the person edited is theirs: kept and said, replaced only on their word; an
    // untouched copy of an earlier version is replaced (group 7, 28/09/2026).
    const forgeApi = await import(new URL("../scripts/forge/forge.mjs", import.meta.url).href);
    const wf = join(dir, ".github", "workflows", "deploy.yml");
    const shipped = readFileSync(wf, "utf8");
    check("the automations carry the harness's mark, the digest of their content", /^# Written by the harness \(sha256:[0-9a-f]{64}\)/.test(shipped) && forgeApi.untouchedShipped(shipped));
    const body = shipped.slice(shipped.indexOf("\n") + 1);
    writeFileSync(wf, forgeApi.markShipped(body.replace("actions/checkout@v5", "actions/checkout@v4")));
    const older = await run(dir, ["apply"], f);
    check("an untouched copy of an earlier version is replaced", older.status === 0 && readFileSync(wf, "utf8") === shipped && (older.out?.commit ?? []).some((x) => x.endsWith("deploy.yml")) && (older.out?.customised ?? []).length === 0, older.stdout);
    const edited = shipped.replace("      - uses: actions/checkout@v5", "      - uses: actions/checkout@v5\n\n      - run: echo tests first");
    writeFileSync(wf, edited);
    const keptRun = await run(dir, ["apply"], f);
    check("an edited copy is kept as it is, named in `customised`, and not in the files to commit", keptRun.status === 0 && readFileSync(wf, "utf8") === edited && JSON.stringify(keptRun.out?.customised) === JSON.stringify([".github/workflows/deploy.yml"]) && !(keptRun.out?.commit ?? []).some((x) => x.endsWith("deploy.yml")), keptRun.stdout);
    const seen = await run(dir, ["status"], f);
    check("... status says it, and the chain stays ready", seen.out?.files?.find((x) => x.path.endsWith("deploy.yml"))?.state === "customised" && seen.out?.ready === true, seen.stdout);
    writeFileSync(wf, "name: Deploy\non:\n  push:\n    branches: [main]\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n    steps:\n      - run: node .github/scripts/host-ci.mjs deploy --environment production\n");
    const byHand = await run(dir, ["apply"], f);
    check("... as is a workflow written by hand that calls the host's script", byHand.status === 0 && (byHand.out?.customised ?? []).includes(".github/workflows/deploy.yml") && !readFileSync(wf, "utf8").startsWith("# Written by the harness"), byHand.stdout);
    const replaced = await run(dir, ["apply", "--replace-customised"], f);
    check("--replace-customised replaces it, on the person's word", replaced.status === 0 && readFileSync(wf, "utf8") === shipped && (replaced.out?.commit ?? []).some((x) => x.endsWith("deploy.yml")), replaced.stdout);

    // An old account left beside the active one: a local status check fails, the forge must not
    // (group 7, 28/09/2026); the module asks the forge which account is active. No sign-in at all
    // is still said.
    const stale = forgeState({ ...f.read(), staleAccount: true });
    const seenStale = await run(dir, ["status"], stale);
    check("an old account left beside the active one does not stop the forge: the ACTIVE account is asked", seenStale.out?.ready === true && !seenStale.out?.secrets?.unread, seenStale.stdout);
    const nobody = forgeState({ ...f.read(), notSignedIn: true });
    const seenNobody = await run(dir, ["status"], nobody);
    check("... while no sign-in at all is said", /not signed in/.test(seenNobody.out?.secrets?.unread ?? ""), seenNobody.stdout);

    const rotated = await run(dir, ["apply", "--rotate-key"], f);
    const keys = v.tokens.filter((t) => t.projectId === p.id);
    check("--rotate-key: a new key filed, then the older one removed at the host", rotated.status === 0 && rotated.out?.key === "rotated" && keys.length === 1 && f.read().secrets?.HOST_TOKEN === keys[0].bearer && keys[0].bearer !== made.bearer && (rotated.out?.keysRemoved ?? []).length === 1, rotated.stdout);

    const lost = forgeState({ secrets: {} });
    const refilled = await run(dir, ["apply"], lost);
    const now = v.tokens.filter((t) => t.projectId === p.id);
    check("a repository that lost its key gets a new one, and the key the host kept for it goes", refilled.status === 0 && refilled.out?.key === "rotated" && now.length === 1 && lost.read().secrets?.HOST_TOKEN === now[0].bearer, refilled.stdout);
  }

  // ── 2. A sign-in: the key is made by hand, typed in the window ────────────
  console.log("\n── Une connexion de l'outil : la clé se fait à la main ──");
  await host({ classic: false });
  {
    const p = v.project({ name: "atelier", accountId: "team_a", link: { type: "github", repo: "atelier", org: "proprietaire" } });
    const dir = project(p);
    const f = forgeState({ secrets: { ...LEGACY } });
    const r = await run(dir, ["apply"], f);
    const st = f.read();
    check("a credential that may not make keys: exit 7, the key is needed, with the procedure and its name", r.status === 7 && r.out?.key === "needed" && /#ci-access/.test(r.out?.procedure ?? "") && r.out?.keyName === `hvci-${p.id}`, r.stdout + r.stderr);
    check("... the window to type it in, and the command that files it", r.out?.window?.command === "collect-env" && r.out?.window?.file === ".env.ci-key" && /HOST_TOKEN:secret/.test(r.out?.window?.keys ?? "") && /--key-file \.env\.ci-key/.test(r.out?.then ?? ""));
    check("... and NOTHING changed: no automation written, no secret set, the site still linked, the older secrets kept", !existsSync(join(dir, ".github")) && !secretCalls(st).some((c) => c.args[1] === "set" || c.args[1] === "delete") && p.link !== null && "VERCEL_TOKEN" in (st.secrets ?? {}));

    // The person made the key at the host (named as told), and typed it in the window.
    const byHand = { bearer: "cle-faite-a-la-main-pour-le-site" };
    writeFileSync(join(dir, ".env.ci-key"), `HOST_TOKEN=${byHand.bearer}\n`);
    const filed = await run(dir, ["apply", "--key-file", ".env.ci-key"], f);
    const after = f.read();
    check("apply --key-file: the typed key filed as HOST_TOKEN, with the site's identifiers", filed.status === 0 && filed.out?.key === "filed" && after.secrets?.HOST_TOKEN === byHand.bearer && after.secrets?.HOST_SPACE === "team_a" && after.secrets?.HOST_SITE === p.id, filed.stdout + filed.stderr);
    check("... the file it was typed in is deleted", !existsSync(join(dir, ".env.ci-key")));
    check("... then the chain as with a key made here: automations, site unlinked, older secrets removed last", existsSync(join(dir, ".github", "workflows", "deploy.yml")) && p.link === null && !("VERCEL_TOKEN" in (after.secrets ?? {})) && indexOfCall(after, "delete", "VERCEL_TOKEN") > indexOfCall(after, "set", "HOST_TOKEN"));
    check("... the typed key never printed, never in an argument", !filed.stdout.includes(byHand.bearer) && secretCalls(after).every((c) => !c.args.join(" ").includes(byHand.bearer)));

    const dir2 = project(p);
    writeFileSync(join(dir2, ".env.ci-key"), "HOST_TOKEN=\n");
    const f2 = forgeState({ secrets: {} });
    const empty = await run(dir2, ["apply", "--key-file", ".env.ci-key"], f2);
    check("an empty key typed: refused before anything is sent, and the file deleted", empty.status === 1 && !secretCalls(f2.read()).some((c) => c.args[1] === "set") && !existsSync(join(dir2, ".env.ci-key")), empty.stdout);
  }

  // ── 3. What stops before anything is done ──────────────────────────────────
  console.log("\n── Ce qui s'arrête avant de rien faire ──");
  await host();
  {
    const p = v.project({ name: "atelier", accountId: "team_a" });
    const noRemote = await run(project(p, { remote: false }), ["apply"], forgeState({ secrets: {} }));
    check("a folder that pushes to no repository: exit 4, said", noRemote.status === 4 && /no repository/.test(noRemote.out?.error ?? ""), noRemote.stdout);
    const noSite = await run(project(null, { record: false }), ["apply"], forgeState({ secrets: {} }));
    check("a project with no site recorded nor linked: exit 4, said", noSite.status === 4 && /No site/.test(noSite.out?.error ?? ""), noSite.stdout);
    const unreadable = forgeState({ secrets: {}, secretsFail: true });
    const dir = project(p);
    const blind = await run(dir, ["apply"], unreadable);
    check("the repository's secrets cannot be read: nothing is made at the host, nothing written", blind.status === 1 && v.tokens.length === 0 && !existsSync(join(dir, ".github")), blind.stdout);
  }

  // ── 3b. The forge's facade designates, reads and keeps (lot 7, step 3c-ii) ───
  console.log("\n── La forge par sa façade : le dépôt désigné, sa branche principale lue, la clé tapée gardée ──");
  await host({ classic: false });
  {
    const p = v.project({ name: "atelier", accountId: "team_a" });
    // The repository's default branch is not "main": the automations publish from the one read.
    const f = forgeState({ secrets: {} });
    const s0 = f.read();
    s0.repos[REPO].default_branch = "principale";
    s0.repos[REPO].branches = { principale: ["c0"] };
    // The forge refuses the first secret: the key typed by hand must survive it (defect 13).
    s0.fail = { "secret set": 500 };
    writeFileSync(f.file, JSON.stringify(s0));
    const dir = project(p, { branch: "principale" });
    writeFileSync(join(dir, ".env.ci-key"), "HOST_TOKEN=cle-tapee-une-seule-fois\n");
    const refused = await run(dir, ["apply", "--key-file", ".env.ci-key"], f);
    check("the forge refuses the key: the file it was typed in stays, and the answer says how to file it again (defect 13)", refused.status !== 0 && existsSync(join(dir, ".env.ci-key")) && /still in \.env\.ci-key/.test(refused.out?.error ?? "") && !refused.stdout.includes("cle-tapee-une-seule-fois"), refused.stdout);
    const s1 = readFakeState(f.file);
    delete s1.fail;
    writeFileSync(f.file, JSON.stringify(s1));
    const filed = await run(dir, ["apply", "--key-file", ".env.ci-key"], f);
    check("... filed once the forge answers, read back, and only then the file goes", filed.status === 0 && filed.out?.key === "filed" && f.read().secrets?.HOST_TOKEN === "cle-tapee-une-seule-fois" && !existsSync(join(dir, ".env.ci-key")), filed.stdout + filed.stderr);
    const deploy = readFileSync(join(dir, ".github", "workflows", "deploy.yml"), "utf8");
    const preview = readFileSync(join(dir, ".github", "workflows", "preview.yml"), "utf8");
    check("the automations publish from the default branch read at the forge, never \"main\" (defect 8)", /branches: \[principale\]/.test(deploy) && /branches-ignore: \[principale\]/.test(preview) && !/\[main\]|\{\{DEFAULT_BRANCH\}\}/.test(deploy + preview) && filed.out?.defaultBranch === "principale", deploy.slice(0, 600));
    const elsewhere = project(p, { remote: false });
    spawnSync("git", ["remote", "add", "origin", "https://forge.ailleurs.example/proprietaire/atelier.git"], { cwd: elsewhere, windowsHide: true });
    const other = await run(elsewhere, ["apply"], forgeState({ secrets: {} }));
    check("a folder that pushes to another forge than the project's: exit 4, nothing done", other.status === 4 && /not to GitHub/.test(other.out?.error ?? "") && !existsSync(join(elsewhere, ".github")), other.stdout);
  }

  // ── 4. A host that runs an image (Scaleway, lot 5 step 5) ──────────────────
  console.log("\n── Un hébergeur qui fait tourner une image (Scaleway) : la chaîne, ce que l'image demande, la clé faite à la main ──");
  {
    const { fakeScalewayAccount } = await import("./fixtures/fake-scaleway-account.mjs");
    const { fakeScalewayHost, serveScaleway } = await import("./fixtures/fake-scaleway-host.mjs");
    const scw = await import("../scripts/host/providers/scaleway/index.mjs");
    const CONFIG = 'const securityHeaders = [];\n\nconst config = {\n  poweredByHeader: false,\n};\n\nexport default config;\n';
    /** A Scaleway account whose own key has these IAM rights, a site made there, served on the loopback. */
    const account = async (rights) => {
      const acc = fakeScalewayAccount({ caller: { rights } });
      const fake = fakeScalewayHost({ account: acc });
      const key = { accessKeyId: acc.callerKey.accessKeyId, secretKey: acc.callerKey.secretAccessKey };
      scw.configure({ credential: () => key, options: { pollSeconds: 0, retryDelays: [0] }, projectDir: WORK, fetchImpl: fake.fetch });
      const { app } = await scw.createApp({ name: "atelier", region: "fr-par" });
      return { acc, fake, key, app, srv: await serveScaleway(fake) };
    };
    const scwProject = (app) => {
      n += 1;
      const dir = join(WORK, `projet-scw-${n}`);
      mkdirSync(join(dir, ".hypervibe"), { recursive: true });
      writeFileSync(join(dir, ".hypervibe", "stack.json"), JSON.stringify({ host: { provider: "scaleway", retryDelays: [0], pollSeconds: 0 } }));
      writeFileSync(join(dir, ".hypervibe", "resources.json"), JSON.stringify({ version: 1, resources: [{ kind: "host-app", name: app.name, id: app.id, provider: "scaleway", scope: app.scope, region: app.region }] }));
      writeFileSync(join(dir, "next.config.mjs"), CONFIG);
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "atelier", private: true }));
      spawnSync("git", ["init", "-q", "-b", "main"], { cwd: dir, windowsHide: true });
      spawnSync("git", ["remote", "add", "origin", "https://github.com/proprietaire/atelier.git"], { cwd: dir, windowsHide: true });
      return dir;
    };
    const runScw = (s, dir, args, forge) => {
      const env = { ...process.env, SCW_ACCESS_KEY: s.key.accessKeyId, SCW_SECRET_KEY: s.key.secretKey, HYPERVIBE_HOST_API: s.srv.url, HYPERVIBE_STACK_HOME: dir, HYPERVIBE_GH_BIN: FAKE_GH, FAKE_GITHUB_STATE: forge.file };
      delete env.HYPERVIBE_STACK_HOST;
      delete env.GH_TOKEN;
      delete env.GITHUB_TOKEN;
      delete env.VERCEL_TOKEN;
      return new Promise((resolve) => {
        const child = spawn(process.execPath, [SCRIPT, ...args, "--project-dir", dir], { env, cwd: dir, windowsHide: true });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d) => (stdout += d));
        child.stderr.on("data", (d) => (stderr += d));
        child.on("close", (status) => {
          let out = null;
          try {
            out = JSON.parse(stdout);
          } catch {
            out = null;
          }
          resolve({ status, out, stdout, stderr });
        });
      });
    };

    // A key that may make keys: the chain, as with any host, plus what the image needs.
    const s = await account(["iam", "projects"]);
    try {
      const dir = scwProject(s.app);
      const f = forgeState({ secrets: {} });
      const r = await runScw(s, dir, ["apply"], f);
      const st = f.read();
      const bearer = [...s.acc.applications.values()].find((a) => a.name === "hypervibe-atelier-ci");
      const ciKey = [...s.acc.keys.values()].find((k) => k.application_id === bearer?.id);
      const policy = [...s.acc.policies.values()].find((p) => p.name === "hypervibe-atelier-ci");
      check("Scaleway: the site's key is made, borne by an application of its own, bounded to the site's project (rule 9)", r.status === 0 && r.out?.key === "made" && ciKey && st.secrets?.HOST_TOKEN === ciKey.secret_key && policy?.rules?.every((x) => JSON.stringify(x.project_ids) === JSON.stringify([s.app.project])), r.stdout + r.stderr);
      check("... and the day it expires is said, its organisation capping the life of its keys (defect 5)", typeof r.out?.keyExpiresAt === "string" && Date.parse(r.out.keyExpiresAt) === Date.parse(ciKey?.expires_at ?? ""), `${r.out?.keyExpiresAt} / ${ciKey?.expires_at}`);
      check("... with the site's project and identifier, under the neutral names", st.secrets?.HOST_SPACE === s.app.project && st.secrets?.HOST_SITE === s.app.id);
      const script = readFileSync(join(dir, ".github", "scripts", "host-ci.mjs"), "utf8");
      check("... the automations call the script Scaleway's module ships", existsSync(join(dir, ".github", "workflows", "deploy.yml")) && script === readFileSync(join(HERE, "..", "scripts", "host", "providers", "scaleway", "ci", "host-ci.mjs"), "utf8"));
      const config = readFileSync(join(dir, "next.config.mjs"), "utf8");
      check("... the image's Dockerfile and .dockerignore are written, and the standalone output asked for the image's build only", existsSync(join(dir, "Dockerfile")) && existsSync(join(dir, ".dockerignore")) && config.includes('output: process.env.HYPERVIBE_STANDALONE ? "standalone" : undefined,') && config.includes("poweredByHeader: false,"), config);
      check("... all of it listed to commit", ["Dockerfile", ".dockerignore", "next.config.mjs", ".github/workflows/deploy.yml"].every((p) => r.out?.commit?.includes(p)), JSON.stringify(r.out?.commit));
      // The pnpm the image installs with: this machine's, recorded in package.json (the real trial
      // of 30/09/2026 built with corepack's latest otherwise).
      const here = spawnSync("pnpm", ["--version"], { encoding: "utf8", shell: process.platform === "win32", windowsHide: true });
      const pnpmHere = here.status === 0 ? String(here.stdout).trim() : null;
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      check("... and package.json records the pnpm that made the lockfile, listed to commit", pnpmHere ? pkg.packageManager === `pnpm@${pnpmHere}` && r.out?.commit?.includes("package.json") : r.out?.review?.includes("package.json"), `${pkg.packageManager} / ${pnpmHere}`);
      const status = await runScw(s, dir, ["status"], f);
      // Without pnpm on the machine (the XPS of the recettes, 15/12/2026), package.json is left to
      // record by hand: the chain is then rightly not ready, and that is what is said.
      const nextCurrent = status.out?.runtime?.some((x) => x.path === "next.config.mjs" && x.state === "current");
      const pkgToReview = status.out?.runtime?.some((x) => x.path === "package.json" && x.state === "review");
      check(
        pnpmHere ? "status then says ready, the Next.js configuration included" : "status then says not ready while package.json waits for its pnpm, the Next.js configuration included",
        status.status === 0 && nextCurrent && (pnpmHere ? status.out?.ready === true : status.out?.ready === false && pkgToReview),
        status.stdout,
      );
      check("... and the day the key expires, read at the host: a chain already in place still gets its reminder (final review, 3.3)", typeof status.out?.keyExpiresAt === "string" && Date.parse(status.out.keyExpiresAt) === Date.parse(ciKey?.expires_at ?? ""), `${status.out?.keyExpiresAt} / ${ciKey?.expires_at}`);
      const again = await runScw(s, dir, ["apply"], f);
      check("a second apply keeps the key in service, and has nothing more to commit", again.status === 0 && again.out?.key === "kept" && (again.out?.commit ?? []).length === 0 && readFileSync(join(dir, "next.config.mjs"), "utf8") === config, JSON.stringify(again.out?.commit));
      check("... and the key kept, the day it expires is still said (the reminder survives a re-run)", typeof again.out?.keyExpiresAt === "string" && Date.parse(again.out.keyExpiresAt) === Date.parse(ciKey?.expires_at ?? ""), `${again.out?.keyExpiresAt} / ${ciKey?.expires_at}`);
    } finally {
      await s.srv.close();
    }

    // A key that may not make keys: nothing changes, both ways out are said; the key made by hand
    // is filed with the site's identifiers, which reading the site is enough to know.
    const t = await account(["projects"]);
    try {
      const dir = scwProject(t.app);
      const f = forgeState({ secrets: {} });
      const r = await runScw(t, dir, ["apply"], f);
      check("Scaleway, a key without the right to make keys: nothing changed, the key made by hand is asked (7)", r.status === 7 && r.out?.key === "needed" && /#ci-access$/.test(r.out?.procedure ?? "") && r.out?.keyName === "hypervibe-atelier-ci" && !secretCalls(f.read()).some((c) => c.args[1] === "set") && !existsSync(join(dir, ".github")) && readFileSync(join(dir, "next.config.mjs"), "utf8") === CONFIG, r.stdout + r.stderr);
      check("... and the other way out is said: the rights the key lacks, with their procedure", /#key$/.test(r.out?.rightsProcedure ?? ""), JSON.stringify(r.out));
      writeFileSync(join(dir, ".env.ci-key"), "HOST_TOKEN=cle-faite-a-la-main\n");
      const filed = await runScw(t, dir, ["apply", "--key-file", ".env.ci-key"], f);
      const st = f.read();
      check("... the key typed by hand is filed with the site's identifiers, read without any right on keys", filed.status === 0 && filed.out?.key === "filed" && st.secrets?.HOST_TOKEN === "cle-faite-a-la-main" && st.secrets?.HOST_SPACE === t.app.project && st.secrets?.HOST_SITE === t.app.id && !existsSync(join(dir, ".env.ci-key")), filed.stdout + filed.stderr);
    } finally {
      await t.srv.close();
    }

    // The same host on GitLab (lot 7, 5f-3): the image is built during the run, and GitLab's own
    // runners give no Docker by themselves; the automations bring its service.
    const g = await account(["iam", "projects"]);
    try {
      const dir = scwProject(g.app);
      writeFileSync(join(dir, ".hypervibe", "stack.json"), JSON.stringify({ host: { provider: "scaleway", retryDelays: [0], pollSeconds: 0 }, forge: { provider: "gitlab" } }));
      spawnSync("git", ["remote", "set-url", "origin", `https://gitlab.com/${REPO}.git`], { cwd: dir, windowsHide: true });
      const glFile = join(WORK, `gitlab-scaleway-${n}.json`);
      writeFileSync(glFile, JSON.stringify({ me: "proprietaire", users: { proprietaire: { id: 11 } }, groups: {}, projects: { [REPO]: { id: 601, visibility: "private", description: "", archived: false, default_branch: "main", branches: { main: ["b".repeat(40)] }, files: { main: {} }, tags: {}, variables: {}, members: {}, invitations: [], merge_requests: [], pipelines: [], protected: {} } } }));
      const env = { ...process.env, SCW_ACCESS_KEY: g.key.accessKeyId, SCW_SECRET_KEY: g.key.secretKey, HYPERVIBE_HOST_API: g.srv.url, HYPERVIBE_STACK_HOME: dir, HYPERVIBE_GLAB_BIN: join(HERE, "fixtures", "fake-gitlab.mjs"), FAKE_GITLAB_STATE: glFile };
      for (const name of ["HYPERVIBE_STACK_HOST", "GITLAB_TOKEN", "GITLAB_ACCESS_TOKEN", "OAUTH_TOKEN", "GITLAB_HOST", "GH_TOKEN", "GITHUB_TOKEN", "VERCEL_TOKEN"]) delete env[name];
      const r = await new Promise((resolve) => {
        const child = spawn(process.execPath, [SCRIPT, "apply", "--project-dir", dir], { env, cwd: dir, windowsHide: true });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d) => (stdout += d));
        child.stderr.on("data", (d) => (stderr += d));
        child.on("close", (status) => resolve({ status, stdout, stderr }));
      });
      const read = (rel) => (existsSync(join(dir, rel)) ? readFileSync(join(dir, rel), "utf8") : "");
      const deploy = read(".gitlab/ci/deploy.yml");
      const preview = read(".gitlab/ci/preview.yml");
      check("Scaleway on GitLab: the image built during the run gets GitLab's Docker service, reached over TLS, and Docker's command line", r.status === 0 && [deploy, preview].every((t) => /\n {2}image: node:22-alpine\n {2}services:\n {4}- name: docker:27-dind\n/.test(t) && /DOCKER_HOST: "tcp:\/\/docker:2376"/.test(t) && /apk add --no-cache docker-cli/.test(t)), (r.stdout + r.stderr).slice(0, 600));
      const vars = readFakeState(glFile).projects[REPO].variables ?? {};
      check("... beside the image's Dockerfile, the site's key and identifiers saved as variables of the project, the key hidden", existsSync(join(dir, "Dockerfile")) && vars.HOST_TOKEN?.hidden === true && Boolean(vars.HOST_SPACE) && Boolean(vars.HOST_SITE), JSON.stringify(Object.keys(vars)));
    } finally {
      await g.srv.close();
    }
  }

  // ── GitLab reads ONE file, which includes the automations: written with them (lot 7, 5f-3) ──
  console.log("\n── GitLab : le fichier que lit la forge, écrit avec les automatismes ──");
  // A space named as a host names one (24 characters at Vercel): GitLab masks no value shorter than 8.
  const SPACE = "team_gitlab0123456789abcd";
  await host({ teams: [{ id: SPACE, slug: "equipe-gitlab", name: "Équipe GitLab", plan: "hobby" }] });
  {
    const FAKE_GL = join(HERE, "fixtures", "fake-gitlab.mjs");
    const GL_REPO = "proprietaire/atelier";
    const glState = () => {
      const file = join(WORK, `gitlab-${Math.random().toString(36).slice(2)}.json`);
      const project = { id: 501, visibility: "private", description: "", archived: false, default_branch: "main", branches: { main: ["a".repeat(40)] }, files: { main: {} }, tags: {}, variables: {}, members: {}, invitations: [], merge_requests: [], pipelines: [], protected: {} };
      writeFileSync(file, JSON.stringify({ me: "proprietaire", users: { proprietaire: { id: 11 } }, groups: {}, projects: { [GL_REPO]: project } }));
      return { file, read: () => readFakeState(file).projects[GL_REPO] };
    };
    const glDir = (site, files = {}) => {
      const dir = project(site, { remote: false, files });
      writeFileSync(join(dir, ".hypervibe", "stack.json"), JSON.stringify({ host: { provider: "vercel", retryDelays: [0], noLocalCli: true }, forge: { provider: "gitlab" } }));
      spawnSync("git", ["remote", "add", "origin", `https://gitlab.com/${GL_REPO}.git`], { cwd: dir, windowsHide: true });
      return dir;
    };
    const runGl = (dir, args, gl) => {
      const env = { ...process.env, VERCEL_TOKEN: TOKEN, HYPERVIBE_HOST_API: server.url, HYPERVIBE_STACK_HOME: dir, HYPERVIBE_GLAB_BIN: FAKE_GL, FAKE_GITLAB_STATE: gl.file };
      for (const name of ["GITLAB_TOKEN", "GITLAB_ACCESS_TOKEN", "OAUTH_TOKEN", "GITLAB_HOST"]) delete env[name];
      return new Promise((resolve) => {
        const child = spawn(process.execPath, [SCRIPT, ...args, "--project-dir", dir], { env, cwd: dir, windowsHide: true });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d) => (stdout += d));
        child.stderr.on("data", (d) => (stderr += d));
        child.on("close", (status) => {
          let out = null;
          try {
            out = JSON.parse(stdout);
          } catch {
            out = null;
          }
          resolve({ status, out, stdout, stderr });
        });
      });
    };
    const forgeApi = await import(new URL("../scripts/forge/forge.mjs", import.meta.url).href);

    const p = v.project({ name: "atelier", accountId: SPACE });
    const dir = glDir(p);
    const gl = glState();
    const r = await runGl(dir, ["apply"], gl);
    const made = v.tokens.find((t) => t.projectId === p.id);
    const vars = gl.read().variables ?? {};
    check("GitLab: the site's key is made, and filed as a CI/CD variable of the project, masked and hidden", r.status === 0 && r.out?.key === "made" && vars.HOST_TOKEN?.hidden === true && gl.read().secretValues?.HOST_TOKEN === made?.bearer && Boolean(vars.HOST_SPACE) && Boolean(vars.HOST_SITE), r.stdout + r.stderr);
    const root = join(dir, ".gitlab-ci.yml");
    const rootText = existsSync(root) ? readFileSync(root, "utf8") : "";
    check("... the one file GitLab reads is written, marked, and includes the automations", forgeApi.untouchedShipped(rootText) && /local: "\.gitlab\/ci\/\*\.yml"/.test(rootText) && /HV_INPUTS: "\$\[\[ inputs\.hv_inputs \]\]"/.test(rootText), rootText.slice(0, 300));
    const deploy = existsSync(join(dir, ".gitlab", "ci", "deploy.yml")) ? readFileSync(join(dir, ".gitlab", "ci", "deploy.yml"), "utf8") : "";
    const preview = existsSync(join(dir, ".gitlab", "ci", "preview.yml")) ? readFileSync(join(dir, ".gitlab", "ci", "preview.yml"), "utf8") : "";
    check("... GitLab's two automations beside it, which call the host's script", /^hv-deploy:/m.test(deploy) && /host-ci\.mjs deploy --environment production/.test(deploy) && /^hv-preview:/m.test(preview) && /host-ci\.mjs deploy --environment preview/.test(preview), deploy.slice(0, 200));
    check("... in Node, without Docker for a host that builds no image", /\n {2}image: node:22\n/.test(deploy) && !/dind/.test(deploy));
    const context = existsSync(join(dir, ".gitlab", "scripts", "ci-context.mjs")) ? readFileSync(join(dir, ".gitlab", "scripts", "ci-context.mjs"), "utf8") : "";
    check("... the host's script and GitLab's own context in .gitlab/scripts, nothing of another forge", existsSync(join(dir, ".gitlab", "scripts", "host-ci.mjs")) && /HV_INPUTS/.test(context) && !existsSync(join(dir, ".github")));
    check("... the file GitLab reads among the files to commit", (r.out?.commit ?? []).includes(".gitlab-ci.yml"), JSON.stringify(r.out?.commit));
    const again = await runGl(dir, ["apply"], gl);
    const ready = await runGl(dir, ["status"], gl);
    check("apply again: nothing more to commit, and the chain is ready", again.status === 0 && (again.out?.commit ?? []).length === 0 && ready.out?.ready === true, `${again.stdout}\n${ready.stdout}`);

    // A person's own root file: kept when it already includes the automations, said when it does not.
    const own = "stages: [build, test, deploy]\n\nbuild:\n  stage: build\n  script:\n    - echo build\n";
    const p2 = v.project({ name: "atelier", accountId: SPACE });
    const keeps = `spec:\n  inputs:\n    hv_automation:\n      default: ""\n    hv_inputs:\n      default: ""\n---\nvariables:\n  HV_AUTOMATION: "$[[ inputs.hv_automation ]]"\n  HV_INPUTS: "$[[ inputs.hv_inputs ]]"\n\ninclude:\n  - local: ".gitlab/ci/*.yml"\n\n${own}`;
    const dir2 = glDir(p2, { ".gitlab-ci.yml": keeps });
    const gl2 = glState();
    const kept = await runGl(dir2, ["apply"], gl2);
    check("a person's own file that includes the automations and passes the inputs on: kept as it is, said", kept.status === 0 && readFileSync(join(dir2, ".gitlab-ci.yml"), "utf8") === keeps && (kept.out?.customised ?? []).includes(".gitlab-ci.yml") && !(kept.out?.commit ?? []).includes(".gitlab-ci.yml"), kept.stdout + kept.stderr);
    const keptStatus = await runGl(dir2, ["status"], gl2);
    check("... and the chain is ready with it", keptStatus.out?.ready === true, keptStatus.stdout);
    const p3 = v.project({ name: "atelier", accountId: SPACE });
    const dir3 = glDir(p3, { ".gitlab-ci.yml": own });
    const gl3 = glState();
    const refused = await runGl(dir3, ["apply", "--replace-customised"], gl3);
    check("a person's own file that does not include them: never replaced, even on --replace-customised, and what to add is said", refused.status === 0 && readFileSync(join(dir3, ".gitlab-ci.yml"), "utf8") === own && (refused.out?.review ?? []).includes(".gitlab-ci.yml") && /#automations$/.test((refused.out?.files ?? []).find((f) => f.path === ".gitlab-ci.yml")?.procedure ?? ""), refused.stdout + refused.stderr);
    const notReady = await runGl(dir3, ["status"], gl3);
    check("... and the chain is not said ready while GitLab would run none of it", notReady.out?.ready === false && notReady.out?.files?.find((f) => f.path === ".gitlab-ci.yml")?.state === "review", notReady.stdout);
  }
} finally {
  if (server) await server.close();
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks`);
process.exitCode = failures ? 1 : 0;
