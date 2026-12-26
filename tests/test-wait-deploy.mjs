#!/usr/bin/env node
// test-wait-deploy.mjs - The waiter of a deployment (scripts/host/wait-deploy.mjs) waits for
// THIS deployment, never for "the latest one" (rule 7 of the host contract), and says at once
// what would otherwise burn the whole timeout.
//
// No network, no account: the host's API is the in-memory fake of the recettes, handed to the
// module in-process, and served on the loopback for the one case that runs the older address
// of the waiter as a process. The repositories are temporary, their remote a bare repository
// on disk.
//
//   node tests/test-wait-deploy.mjs

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as vercel from "../scripts/host/providers/vercel/index.mjs";
import { waitDeploy } from "../scripts/host/wait-deploy.mjs";
import { fakeVercel, serveFake } from "./fixtures/fake-vercel.mjs";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts");
const WORK = mkdtempSync(join(tmpdir(), "hv-wait-deploy-"));
const TOKEN = "jeton-de-recette-attente";
const TEAM = { id: "team_recette", slug: "recette", name: "Recette", plan: "pro" };

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${detail})`}`);
}

const v = fakeVercel({ token: TOKEN, teams: [TEAM] });
const site = v.project({ name: "site-attente", accountId: TEAM.id });
const inject = (credential = () => TOKEN) => ({ module: vercel, fetchImpl: v.fetch, credential, options: { pollSeconds: 0, retryDelays: [0], noLocalCli: true } });

let n = 0;
function repo({ linked = true, pushed = true } = {}) {
  n += 1;
  const dir = join(WORK, `projet-${n}`);
  mkdirSync(dir, { recursive: true });
  const g = (...a) => spawnSync("git", ["-c", "user.name=Recette", "-c", "user.email=recette@example.com", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...a], { cwd: dir, encoding: "utf8", windowsHide: true });
  g("init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "un\n");
  g("add", "a.txt");
  g("commit", "-q", "-m", "un");
  if (pushed) {
    const remote = join(WORK, `distant-${n}.git`);
    spawnSync("git", ["init", "-q", "--bare", remote], { encoding: "utf8", windowsHide: true });
    g("remote", "add", "origin", remote);
    g("push", "-q", "origin", "main");
  }
  if (linked) {
    mkdirSync(join(dir, ".vercel"));
    writeFileSync(join(dir, ".vercel", "project.json"), JSON.stringify({ projectId: site.id, orgId: TEAM.id }));
  }
  const commit = (msg, push = true) => {
    writeFileSync(join(dir, "a.txt"), `${msg}\n`);
    g("commit", "-q", "-am", msg);
    if (push) g("push", "-q", "origin", "main");
    return g("rev-parse", "HEAD").stdout.trim();
  };
  return { dir, head: () => g("rev-parse", "HEAD").stdout.trim(), commit };
}

try {
  console.log("── Le deploiement de HEAD, par defaut ──");
  {
    const r = repo();
    const head = r.head();
    v.deployment({ projectId: site.id, sha: head, target: "production", states: ["BUILDING", "READY"] });
    const { code, out } = await waitDeploy({ projectDir: r.dir, timeoutSeconds: 30, inject: inject() });
    check("sans --sha, le waiter suit le deploiement du commit de HEAD, jusqu'a pret : exit 0", code === 0 && out.status === "ready", JSON.stringify(out));
    check("... et le dit : commit, adresse, page de suivi, hebergeur", out.deployment?.commitSha === head && /^https:\/\//.test(out.deployment?.url ?? "") && Boolean(out.deployment?.inspectorUrl) && out.host === "Vercel", JSON.stringify(out.deployment));
  }

  console.log("\n── Regle 7 : jamais « le dernier » deploiement ──");
  {
    const r = repo();
    const old = r.head();
    v.deployment({ projectId: site.id, sha: old, target: "production", states: ["READY"] });
    const head = r.commit("deux");
    v.deployment({ projectId: site.id, sha: head, target: "production", states: ["BUILDING", "ERROR"] });
    // A deployment of ANOTHER commit, more recent and ready, must not answer for this one.
    v.deployment({ projectId: site.id, sha: "f".repeat(40), target: "production", states: ["READY"] });
    const { code, out } = await waitDeploy({ projectDir: r.dir, timeoutSeconds: 30, inject: inject() });
    check("le commit de HEAD echoue alors qu'un autre est pret : failed, exit 1", code === 1 && out.status === "failed" && out.deployment?.commitSha === head, JSON.stringify(out));
  }

  console.log("\n── Un commit jamais pousse est dit tout de suite ──");
  {
    const r = repo();
    r.commit("local", false);
    const before = v.calls.length;
    const { code, out } = await waitDeploy({ projectDir: r.dir, timeoutSeconds: 600, inject: inject() });
    check("commit sur aucune branche distante : not-found, exit 1, sans attendre", code === 1 && out.status === "not-found" && /no remote branch/.test(out.reason ?? ""), JSON.stringify(out));
    check("... sans meme interroger l'hebergeur", v.calls.length === before);
  }

  console.log("\n── Un deploiement designe par son identifiant ──");
  {
    const r = repo();
    const d = v.deployment({ projectId: site.id, sha: r.head(), target: "production", states: ["QUEUED", "BUILDING", "READY"] });
    const { code, out } = await waitDeploy({ projectDir: r.dir, id: d.uid, timeoutSeconds: 30, inject: inject() });
    check("--id : ce deploiement-la, suivi jusqu'a pret", code === 0 && out.deployment?.uid === d.uid, JSON.stringify(out));
  }

  console.log("\n── Delai depasse ──");
  {
    const r = repo();
    r.commit("sans-deploiement");
    const { code, out } = await waitDeploy({ projectDir: r.dir, timeoutSeconds: 0, inject: inject() });
    check("aucun deploiement de ce commit dans le delai : timeout, exit 2", code === 2 && out.status === "timeout" && /commit/.test(out.reason ?? ""), JSON.stringify(out));
  }

  console.log("\n── Un site que seul son depot deploie : le deploiement, c'est son execution (groupe 7, 28/09/2026) ──");
  {
    const r = repo();
    mkdirSync(join(r.dir, ".github", "workflows"), { recursive: true });
    writeFileSync(join(r.dir, ".github", "workflows", "deploy.yml"), "jobs:\n  deploy:\n    steps:\n      - run: node .github/scripts/host-ci.mjs deploy --environment production\n");
    const head = r.head();
    // The forge, kept in memory, through its module (lot 7, 5a): the project's repository is the
    // one its manifest records, and the deploy automation's file is the one the module declares.
    const { memoryForge } = await import(pathToFileURL(join(SCRIPTS, "..", "tests", "fixtures", "forge-memory.mjs")).href);
    const mem = memoryForge({ me: "alice" });
    mem.seed("org/site");
    mkdirSync(join(r.dir, ".hypervibe"), { recursive: true });
    writeFileSync(join(r.dir, ".hypervibe", "resources.json"), JSON.stringify({ resources: [{ kind: "repository", name: "org/site", provider: "memoire" }] }));
    mkdirSync(join(r.dir, ".forge", "automations"), { recursive: true });
    writeFileSync(join(r.dir, ".forge", "automations", "deploy"), "deploy: node .forge/scripts/host-ci.mjs deploy --environment production\n");
    mem.seedRun("org/site", { file: "deploy", sha: head, conclusion: "failure", reason: "the run failed before reaching the host" });
    const before = v.calls.length;
    const { code, out } = await waitDeploy({ projectDir: r.dir, timeoutSeconds: 5, inject: { ...inject(), forgeModule: mem.module } });
    const asked = mem.state.calls.filter((c) => c[0] === "waitDeployment");
    check("le proprietaire suit l'execution du depot : un echec est dit tout de suite, pas au bout du delai", code === 1 && out.status === "failed" && out.waitedSeconds < 5 && asked.length === 1 && asked[0][1] === "org/site" && asked[0][2] === head && asked[0][3] === "production", JSON.stringify(out));
    check("... avec la page de l'execution, sans interroger l'hebergeur", /forge\.memoire\/org\/site\/runs\//.test(out.deployment?.inspectorUrl ?? "") && v.calls.length === before, JSON.stringify(out.deployment));
    // A run that succeeded is a ready deployment, with the address its scripts printed for the reader.
    const next = r.commit("deux");
    mem.seedRun("org/site", { file: "deploy", sha: next, notes: { Deployment: "https://site-attente-git.example", "Site address": "https://site.example" } });
    const ok = await waitDeploy({ projectDir: r.dir, sha: next, timeoutSeconds: 30, inject: { ...inject(), forgeModule: mem.module } });
    check("une execution reussie : le deploiement est pret, son adresse lue dans ce qu'elle a ecrit", ok.code === 0 && ok.out.status === "ready" && ok.out.deployment?.url === "https://site-attente-git.example" && ok.out.deployment?.address === "https://site.example", JSON.stringify(ok.out));
    // C7: runs the forge could not list are never "no run yet": said at once, never after the timeout.
    mem.state.failOn = "waitDeployment";
    const blind = await waitDeploy({ projectDir: r.dir, sha: next, timeoutSeconds: 5, inject: { ...inject(), forgeModule: mem.module } });
    mem.state.failOn = null;
    check("une forge qui ne se lit pas : dit tout de suite, jamais pris pour une execution qui n'est pas venue (C7)", blind.code === 1 && blind.out.status === "error" && blind.out.waitedSeconds < 5, JSON.stringify(blind.out));
    // The forge's tool signed out on the owner's machine: the host is followed, as before.
    mem.state.me = null;
    v.deployment({ projectId: site.id, sha: next, target: "production", states: ["READY"] });
    const back = await waitDeploy({ projectDir: r.dir, sha: next, timeoutSeconds: 30, inject: { ...inject(), forgeModule: mem.module } });
    mem.state.me = "alice";
    check("... et sans l'outil de la forge, l'hebergeur est suivi comme avant (c'est lui qui repond)", back.code === 0 && back.out.status === "ready" && back.out.deployment?.commitSha === next && Boolean(back.out.host) && Boolean(back.out.deployment?.uid), JSON.stringify(back.out));
  }

  console.log("\n── Le poste d'un collaborateur : tout par la forge, avec ses propres droits (lot 7, 5a) ──");
  {
    const hostCredentials = await import(pathToFileURL(join(SCRIPTS, "host", "credentials.mjs")).href);
    if (hostCredentials.REACHES_HOST !== "forge") {
      console.log("     (ce harnais tient la clé de l'hébergeur : le chemin du collaborateur se vérifie chez lui)");
    } else {
      const r = repo({ linked: false });
      const head = r.head();
      const { memoryForge } = await import(pathToFileURL(join(SCRIPTS, "..", "tests", "fixtures", "forge-memory.mjs")).href);
      const mem = memoryForge({ me: "bob" });
      mem.seed("org/site");
      mkdirSync(join(r.dir, ".hypervibe"), { recursive: true });
      writeFileSync(join(r.dir, ".hypervibe", "resources.json"), JSON.stringify({ resources: [{ kind: "repository", name: "org/site", provider: "memoire" }] }));
      mem.seedRun("org/site", { file: "preview", sha: head, notes: { Deployment: "https://site-git-collab-bob.example" } });
      const seen = await waitDeploy({ projectDir: r.dir, target: "preview", timeoutSeconds: 30, inject: { forgeModule: mem.module } });
      const asked = mem.state.calls.filter((c) => c[0] === "waitDeployment");
      check("la prévisualisation d'un collaborateur est CE passage, suivi par la forge, son adresse lue", seen.code === 0 && seen.out.status === "ready" && seen.out.deployment?.url === "https://site-git-collab-bob.example" && asked.length === 1 && asked[0][2] === head && asked[0][3] === "preview", JSON.stringify(seen.out));
      const byId = await waitDeploy({ projectDir: r.dir, id: "dpl_x", timeoutSeconds: 30, inject: { forgeModule: mem.module } });
      check("... suivi par son commit, jamais par un identifiant", byId.code === 3 && byId.out.status === "not-configured", JSON.stringify(byId.out));
      mem.state.me = null;
      const out = await waitDeploy({ projectDir: r.dir, target: "preview", timeoutSeconds: 30, inject: { forgeModule: mem.module } });
      mem.state.me = "bob";
      check("... et un outil de la forge déconnecté est dit, jamais pris pour un passage absent", out.code === 3 && out.out.status === "not-configured" && /forge/i.test(out.out.reason ?? "") && !/site/i.test(out.out.reason ?? ""), JSON.stringify(out.out));
    }
  }

  console.log("\n── Ce qui manque est dit comme tel (exit 3) ──");
  {
    const dir = join(WORK, "pas-un-depot");
    mkdirSync(join(dir, ".vercel"), { recursive: true });
    writeFileSync(join(dir, ".vercel", "project.json"), JSON.stringify({ projectId: site.id, orgId: TEAM.id }));
    const { code, out } = await waitDeploy({ projectDir: dir, timeoutSeconds: 30, inject: inject() });
    check("ni --sha ni --id, et pas de depot git : not-configured", code === 3 && out.status === "not-configured" && /--sha/.test(out.reason ?? ""), JSON.stringify(out));
  }
  {
    const r = repo({ linked: false });
    const before = v.calls.length;
    const { code, out } = await waitDeploy({ projectDir: r.dir, timeoutSeconds: 30, inject: inject() });
    check("aucun site inscrit ni relie : not-configured, sans appel", code === 3 && out.status === "not-configured" && v.calls.length === before, JSON.stringify(out));
  }
  {
    const r = repo();
    v.deployment({ projectId: site.id, sha: r.head(), target: "production", states: ["READY"] });
    const { code, out } = await waitDeploy({ projectDir: r.dir, timeoutSeconds: 30, inject: inject(() => "jeton-refuse") });
    check("un jeton refuse : not-configured, avec la procedure de connexion", code === 3 && /#sign-in/.test(out.reason ?? ""), JSON.stringify(out));
  }

  console.log("\n── Une preview ──");
  {
    const r = repo();
    const head = r.head();
    v.deployment({ projectId: site.id, sha: head, target: "production", states: ["READY"] });
    v.deployment({ projectId: site.id, sha: head, target: null, states: ["BUILDING", "ERROR"] });
    const { code, out } = await waitDeploy({ projectDir: r.dir, target: "preview", timeoutSeconds: 30, inject: inject() });
    check("--target preview suit la preview de ce commit, pas sa production", code === 1 && out.status === "failed", JSON.stringify(out));
  }

  console.log("\n── Depuis un dossier de travail a part (worktree git) ──");
  {
    // Le lien que l'outil de l'hebergeur ecrit dans un dossier n'est pas versionne : un worktree
    // ne le porte pas. Celui du depot principal est celui du projet (une session qui travaille a
    // cote d'une autre, 27/09/2026).
    const r = repo();
    const head = r.head();
    const arbre = join(WORK, `arbre-${n}`);
    const w = spawnSync("git", ["worktree", "add", "-q", arbre, "-b", "essai"], { cwd: r.dir, encoding: "utf8", windowsHide: true });
    v.deployment({ projectId: site.id, sha: head, target: "production", states: ["READY"] });
    check("le worktree est cree, et ne porte pas le lien (le fichier n'est pas versionne)", w.status === 0 && existsSync(join(arbre, "a.txt")) && !existsSync(join(arbre, ".vercel", "project.json")), w.stderr);
    const { code, out } = await waitDeploy({ projectDir: arbre, timeoutSeconds: 30, inject: inject() });
    check("depuis le worktree : le site que designe le depot principal est suivi jusqu'a pret", code === 0 && out.status === "ready" && out.deployment?.commitSha === head, JSON.stringify(out));
  }
  {
    // L'application d'un monorepo garde son propre lien, au meme endroit du depot principal.
    n += 1;
    const dir = join(WORK, `mono-${n}`);
    const autre = v.project({ name: "site-du-monorepo", accountId: TEAM.id });
    mkdirSync(join(dir, "apps", "web", ".vercel"), { recursive: true });
    const g = (...a) => spawnSync("git", ["-c", "user.name=Recette", "-c", "user.email=recette@example.com", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...a], { cwd: dir, encoding: "utf8", windowsHide: true });
    g("init", "-q", "-b", "main");
    writeFileSync(join(dir, ".gitignore"), ".vercel\n");
    writeFileSync(join(dir, "apps", "web", "page.txt"), "une page\n");
    writeFileSync(join(dir, "apps", "web", ".vercel", "project.json"), JSON.stringify({ projectId: autre.id, orgId: TEAM.id }));
    g("add", ".gitignore", "apps/web/page.txt");
    g("commit", "-q", "-m", "depart");
    const remote = join(WORK, `distant-mono-${n}.git`);
    spawnSync("git", ["init", "-q", "--bare", remote], { encoding: "utf8", windowsHide: true });
    g("remote", "add", "origin", remote);
    g("push", "-q", "origin", "main");
    const head = g("rev-parse", "HEAD").stdout.trim();
    const arbre = join(WORK, `arbre-mono-${n}`);
    g("worktree", "add", "-q", arbre, "-b", "essai");
    v.deployment({ projectId: autre.id, sha: head, target: "production", states: ["READY"] });
    const { code, out } = await waitDeploy({ projectDir: join(arbre, "apps", "web"), timeoutSeconds: 30, inject: inject() });
    check("depuis l'application d'un monorepo, dans le worktree : c'est SON lien qui est lu, au meme endroit du depot principal", code === 0 && out.status === "ready" && out.deployment?.commitSha === head, JSON.stringify(out));
    const racine = await waitDeploy({ projectDir: arbre, timeoutSeconds: 30, inject: inject() });
    check("... et la racine du worktree, que rien ne relie, reste sans site : not-configured", racine.code === 3 && racine.out.status === "not-configured", JSON.stringify(racine.out));
  }

  console.log("\n── L'ancienne adresse du waiter, lancee en processus ──");
  // Only where it was published (the solo's scripts/vercel/), kept for the notes that point to it.
  if (!existsSync(join(SCRIPTS, "vercel", "check-deploy.mjs"))) {
    console.log("     (ce harnais n'a jamais publié cette adresse : rien à vérifier ici)");
  } else {
    const r = repo();
    v.deployment({ projectId: site.id, sha: r.head(), target: "production", states: ["BUILDING", "READY"] });
    mkdirSync(join(r.dir, ".hypervibe"));
    writeFileSync(join(r.dir, ".hypervibe", "stack.json"), JSON.stringify({ host: { provider: "vercel", pollSeconds: 0, retryDelays: [0], noLocalCli: true } }));
    const server = await serveFake(v);
    try {
      const env = { ...process.env, VERCEL_TOKEN: TOKEN, HYPERVIBE_HOST_API: server.url, HYPERVIBE_STACK_HOME: r.dir };
      const res = await new Promise((resolve) => {
        const child = spawn(process.execPath, [join(SCRIPTS, "vercel", "check-deploy.mjs"), "--project-dir", r.dir, "--timeout", "30", "--interval", "1"], { env, windowsHide: true });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d) => (stdout += d));
        child.stderr.on("data", (d) => (stderr += d));
        child.on("close", (status) => resolve({ status, stdout, stderr }));
      });
      let out = null;
      try {
        out = JSON.parse(res.stdout);
      } catch {
        out = null;
      }
      check("les notes qui pointent l'ancienne adresse marchent toujours : meme reponse, meme code", res.status === 0 && out?.status === "ready", `${res.status} ${res.stdout.slice(0, 200)} ${res.stderr.slice(0, 200)}`);
    } finally {
      await server.close();
    }
  }
  // Beta 2 (26/11/2026): a Vercel site for a project without a forge (born on a stack
  // without one) was said to be published by its pushes. Its folder is what goes online.
  {
    const { publishedBy } = await import(pathToFileURL(join(SCRIPTS, "host", "wait-deploy.mjs")).href);
    const { publish } = await import(pathToFileURL(join(SCRIPTS, "host", "publish.mjs")).href);
    const bare = repo({ pushed: false });
    const noForge = { ...inject(), forgeModule: null };
    const by = await publishedBy({ projectDir: bare.dir, inject: noForge });
    check("un site Vercel d'un projet sans forge se publie par son dossier, jamais par un push (26/11)", by.how === "host" && by.folder === true, JSON.stringify(by));
    // Without a flag this command puts the site online: what it does not understand never does (24/12/2026).
    const spy = { ...noForge, module: new Proxy({}, { get: () => { throw new Error("the host was asked"); } }) };
    for (const [argv, code] of [[["--help"], 0], [["-h"], 0], [["--environement", "preview"], 1], [["--id"], 1], [["--environment", "--project-dir", bare.dir], 1], [["production"], 1]]) {
      const r = await publish(argv, spy);
      check(`publish.mjs ${argv.slice(0, 2).join(" ").slice(0, 40)}: nothing is put online, the usage is said`, r.code === code && r.out.published === false && /--check/.test(r.out.usage ?? ""), JSON.stringify(r));
    }
    const said = await publish(["--check", "--project-dir", bare.dir], noForge);
    check("... et --check le dit : how host, folder, et une marche à suivre qui ne parle pas de push", said.out.how === "host" && said.out.folder === true && /no repository/.test(said.out.do), JSON.stringify(said.out).slice(0, 300));
    const { memoryForge } = await import(pathToFileURL(join(SCRIPTS, "..", "tests", "fixtures", "forge-memory.mjs")).href);
    const mem = memoryForge({ me: "alice" });
    mem.seed("org/site");
    const withForge = repo();
    mkdirSync(join(withForge.dir, ".hypervibe"), { recursive: true });
    writeFileSync(join(withForge.dir, ".hypervibe", "resources.json"), JSON.stringify({ resources: [{ kind: "repository", name: "org/site", provider: "memoire" }] }));
    const pushes = await publishedBy({ projectDir: withForge.dir, inject: { ...inject(), forgeModule: mem.module } });
    check("... un projet qui a sa forge reste publié par ses pushes", pushes.how === "repository", JSON.stringify(pushes));
  }
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks`);
process.exitCode = failures ? 1 : 0;
