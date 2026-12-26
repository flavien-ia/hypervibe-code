#!/usr/bin/env node
// test-forge-solo.mjs - Lot 7, step 3: the person's harness goes through the forge's facade
// (scripts/forge/forge.mjs), each sub-step its section. What runs end to end here runs against
// local folders only; what needs the forge is read in the scripts (their code, comments left out),
// the module itself being held by test-forge-github.mjs.
//   3a  the tools audit of /start-hypervibe-code; /bootstrap (sign-in read at the forge, the repository created
//       EMPTY in the account signed in, pushed to the address the forge gives, read back, recorded
//       under the neutral kind); the name guard (the account's repositories); the manifest's
//       adoption (a repository recorded only when it is at the project's forge).
//
//   node tests/test-forge-solo.mjs

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFakeState } from "./fixtures/fake-state.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const WORK = mkdtempSync(join(tmpdir(), "hv-forge-solo-"));
const ENV = { ...process.env, HYPERVIBE_STACK_HOME: join(WORK, "home") };
delete ENV.HYPERVIBE_STACK_FORGE;

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 300)})` : ""}`);
}
/** A script's code, its comments left out: a comment may name what the code no longer does. */
const code = (rel) => readFileSync(join(SCRIPTS, rel), "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

try {
  console.log("── 3a. L'audit des outils de /start-hypervibe-code ──");
  const audit = code("audit-clis.mjs");
  check("les outils de la forge viennent de son module, comme ceux de l'hébergeur", /toolsOf\("forge"/.test(audit) && /loadModule\(capability/.test(audit) && !/name:\s*"gh"/.test(audit));

  console.log("\n── 3a. /bootstrap ──");
  const boot = code("bootstrap-init.mjs");
  check("la connexion se vérifie par la façade de la forge (le compte actif, un vrai appel)", /openForge\(/.test(boot) && /module\.status\(\)/.test(boot) && !/auth status/.test(boot));
  check("... et une machine qui n'est pas connectée arrête tout avant l'échafaudage, sauf chez un hébergeur qui construit lui-même (le projet se fait alors sans forge)", /if \(signedInForge && \(!signedInForge\.signedIn \|\| !signedInForge\.account\)\) \{\s*if \(!st\.selfBuilds\) fail\(/.test(boot) && /if \(!noForge\) forgeAccount = signedInForge\.account;/.test(boot) && /NO_FORGE: /.test(boot));
  check("le dépôt se crée vide par la façade, dans le compte connecté", /module\.createRepository\(\{ owner: forgeAccount, name, private: visibility !== "public", description: "", empty: true \}\)/.test(boot));
  check("... un dépôt qui existe déjà arrête tout, rien n'y est poussé", /if \(!made\.created\) \{\s*fail\(`REPO_EXISTS/.test(boot));
  check("... poussé à l'adresse que la forge donne, jamais composée", /"remote", "add", "origin", repository\.remote/.test(boot) && !/github\.com\/\$\{/.test(boot) && !/repo create/.test(boot));
  check("... relu à la branche poussée avant d'être dit créé (règle 9)", /module\.branch\(repository\.repo, branchName\)/.test(boot) && /back\?\.sha !== pushed/.test(boot));
  check("... relu de nouveau quelques fois avant d'être dit non fait (une forge montre un push un instant après, banc du 08/11/2026)", /for \(const wait of \[0, 2, 4, 8, 15\]\)/.test(boot) && /if \(back\?\.sha === pushed\) break;/.test(boot));
  check("... et inscrit au registre du projet sous le genre neutre", /"--kind", "repository"/.test(boot));
  check("l'adresse annoncée à la fin est celle que la forge a donnée", /Code:\s+\$\{repository\?\.url/.test(boot));
  check("le script ne nomme plus le fournisseur de la forge", !/\bgh\b|github/i.test(boot));

  console.log("\n── 3a. La garde de nom de /bootstrap ──");
  const guard = code("check-name-collision.mjs");
  check("elle lit les dépôts du compte connecté, toutes les pages, par la façade", /openForge\(/.test(guard) && /listRepositories\(me\)/.test(guard) && /\.\.\.repositories\.names/.test(guard));
  check("... et dit quand elle n'a pas pu les lire", /forge: repositories\.ok/.test(guard) && /if \(!repositories\.ok\) notes\.push/.test(guard));

  console.log("\n── 3a. Le registre des ressources du projet ──");
  const manifest = join(SCRIPTS, "manifest", "manifest.mjs");
  const git = (dir, ...args) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", windowsHide: true });
  const folder = (origin) => {
    const dir = mkdtempSync(join(WORK, "projet-"));
    git(dir, "init", "-q");
    git(dir, "remote", "add", "origin", origin);
    return dir;
  };
  const adopt = (dir) => {
    const r = spawnSync(process.execPath, [manifest, "adopt", "--project-dir", dir], { encoding: "utf8", env: ENV, windowsHide: true });
    try {
      return JSON.parse(String(r.stdout).trim().split("\n").pop());
    } catch {
      return { ok: false, raw: `${r.stdout}${r.stderr}` };
    }
  };
  const ours = adopt(folder("https://github.com/acme/mon-site.fr.git"));
  const repo = (ours.found ?? []).map((f) => f.resource).find((r) => r.kind === "repository");
  check("le dépôt d'un dossier est adopté sous le genre neutre, avec son fournisseur, le point gardé", repo?.name === "acme/mon-site.fr" && repo.provider === "github", JSON.stringify(ours));
  check("... lu par l'analyse unique, en ssh aussi", (adopt(folder("git@github.com:acme/autre.git")).found ?? []).some((f) => f.resource.kind === "repository" && f.resource.name === "acme/autre"));
  const elsewhere = adopt(folder("https://forge.ailleurs.example/acme/site.git"));
  check("un dépôt qui n'est pas chez la forge du projet n'est pas inscrit comme le sien", elsewhere.ok === true && !(elsewhere.found ?? []).some((f) => f.resource.kind === "repository"), JSON.stringify(elsewhere));
  const added = spawnSync(process.execPath, [manifest, "add", "--project-dir", folder("https://github.com/acme/x.git"), "--kind", "repository", "--name", "acme/x", "--field", "provider=github", "--added-by", "recette"], { encoding: "utf8", env: ENV, windowsHide: true });
  check("le genre neutre est connu du registre (aucun avertissement)", added.status === 0 && !/unknown kind/.test(added.stdout), added.stdout);
  const legacy = spawnSync(process.execPath, [manifest, "add", "--project-dir", folder("https://github.com/acme/y.git"), "--kind", "github-repo", "--name", "acme/y", "--added-by", "recette"], { encoding: "utf8", env: ENV, windowsHide: true });
  check("... l'ancien genre aussi, parce que le module de la forge le déclare, et non plus la liste du registre", legacy.status === 0 && !/unknown kind/.test(legacy.stdout) && !/"github-repo"/.test(code("manifest/manifest.mjs")), legacy.stdout);

  console.log("\n── 3b. /delete-project ──");
  const discover = code("delete-project/discover-resources.mjs");
  check("l'inventaire désigne le dépôt par la façade : le registre, sinon le dossier", /openForge\(\{ projectDir: PROJECT_DIR \}\)/.test(discover) && /repositoryOf\(\{ project: PROJECT, forge, declared, origin: remoteOf\(PROJECT_DIR\) \}\)/.test(discover));
  check("... sous la section neutre, protégée par les genres que déclare le module de la forge", /\n  repository,\n\] = await Promise\.all/.test(discover) && /repositoryKinds, project: PROJECT_LOWER/.test(discover) && /forge\.module\.meta\.manifest\?\.kinds/.test(discover));
  const settled = discover.indexOf("await settleRepositoryDeletion(repository, manifestReport?.resources ?? [], repositoryForge)");
  check("l'inventaire décide du seul dépôt supprimé et lit son droit, une fois le manifeste relu (règle 13)", settled > discover.indexOf("const manifestReport = await reconcileManifest();") && discover.indexOf("const manifestReport = await reconcileManifest();") > 0);
  check("... le dépôt que le manifeste nomme y est reconnu, déclaré et vu", /\} else if \(repositoryKinds\.has\(r\.kind\)\) \{[\s\S]{0,400}repository\.declared = true;[\s\S]{0,80}status = "seen-in-scan";/.test(discover));
  // The sign-in "with GitHub" of the project's own site is not the forge: it stays named (an
  // exception of the seal, step 7).
  const deleteScripts = ["delete-project/discover-resources.mjs", "delete-project/_repository.mjs", "delete-project/_shared-exclusion.mjs", "delete-project/execute-deletions.mjs"].map(code).join("\n").replace(/AUTH_GITHUB_\w+|hasGitHubOAuth/g, "");
  check("les scripts de la suppression ne nomment plus le fournisseur de la forge", !/\bgh\b|github/i.test(deleteScripts));
  const deps = code("check-deps.mjs");
  check("le contrôle du dépôt lit l'origine par l'analyse unique, chez la forge du projet (défaut 9)", /remoteOf\(found\.root\)/.test(deps) && /forge\.module\.meta\.hosts/.test(deps) && /repository: checkRepository/.test(deps) && !/github\.com/.test(deps));
  const sheet = readFileSync(join(SCRIPTS, "forge", "providers", "github", "SETUP.md"), "utf8");
  check("la fiche du module dit comment supprimer un dépôt à la main, à l'ancre que donne l'inventaire", /\{#delete-repository\}/.test(sheet));

  console.log("\n── 3c-i. La ligne de commande de la façade, et /add-collab ──");
  const STATE = join(WORK, "github.json");
  writeFileSync(STATE, JSON.stringify({
    me: "alice",
    accounts: { alice: { type: "User" }, bob: { type: "User" }, acme: { type: "Organization" } },
    repos: {
      "alice/site": { private: true, default_branch: "main", branches: { main: ["c0"] }, tags: {}, files: { main: {} }, variables: {}, secrets: {}, collaborators: { alice: "admin" }, invitations: [], pulls: [], workflows: {}, runs: [], protection: {} },
      "acme/vitrine.fr": { private: true, default_branch: "principale", branches: { principale: ["c1"] }, tags: {}, files: { principale: {} }, variables: {}, secrets: {}, collaborators: {}, invitations: [], pulls: [], workflows: {}, runs: [], protection: {} },
    },
  }));
  const FENV = { ...ENV, HYPERVIBE_GH_BIN: join(HERE, "fixtures", "fake-github.mjs"), FAKE_GITHUB_STATE: STATE };
  delete FENV.GH_TOKEN;
  delete FENV.GITHUB_TOKEN;
  const forgeCli = (...args) => {
    const r = spawnSync(process.execPath, [join(SCRIPTS, "forge", "forge.mjs"), ...args], { encoding: "utf8", env: FENV, windowsHide: true });
    let out = null;
    try {
      out = JSON.parse(String(r.stdout).trim().split("\n").pop());
    } catch {
      out = { raw: `${r.stdout}${r.stderr}` };
    }
    return { code: r.status, out };
  };
  const state = () => readFakeState(STATE);
  const mine = folder("https://github.com/alice/site.git");
  let r = forgeCli("collaborators", "--project-dir", mine);
  check("les accès du dépôt du dossier, lus par la façade : sans rôle sur le dépôt d'une personne", r.code === 0 && r.out.repo === "alice/site" && r.out.roles === null && r.out.me === "alice" && r.out.collaborators.some((c) => c.login === "alice"), JSON.stringify(r));
  r = forgeCli("invite", "--login", "bob", "--project-dir", mine);
  check("une invitation part, relue en attente, avec le droit donné (le même pour tous)", r.code === 0 && r.out.state === "invited" && r.out.role === "write" && r.out.roleFixed === true && state().repos["alice/site"].invitations.some((i) => i.login === "bob"), JSON.stringify(r));
  r = forgeCli("invite", "--login", "carla", "--role", "admin", "--project-dir", mine);
  check("un rôle demandé sur le dépôt d'une personne est refusé, rien n'est envoyé (défaut 15)", r.code === 1 && !state().repos["alice/site"].invitations.some((i) => i.login === "carla"), JSON.stringify(r));
  r = forgeCli("remove", "--login", "alice", "--project-dir", mine);
  check("personne ne retire son propre accès", r.code === 1 && /signed in here/.test(r.out.error ?? "") && state().repos["alice/site"].collaborators.alice, JSON.stringify(r));
  r = forgeCli("remove", "--login", "bob", "--project-dir", mine);
  check("retirer une personne invitée annule l'invitation, relue absente (défaut 14)", r.code === 0 && r.out.state === "removed" && !state().repos["alice/site"].invitations.some((i) => i.login === "bob"), JSON.stringify(r));
  r = forgeCli("collaborators", "--project-dir", folder("https://forge.ailleurs.example/x/y.git"));
  check("un dossier qui pousse vers une autre forge : refusé (4), rien n'est lu ni changé", r.code === 4 && /not to GitHub/.test(r.out.error ?? ""), JSON.stringify(r));
  const declared = folder("https://github.com/alice/site.git");
  spawnSync(process.execPath, [manifest, "add", "--project-dir", declared, "--kind", "repository", "--name", "acme/vitrine.fr", "--field", "provider=github", "--added-by", "recette"], { encoding: "utf8", env: ENV, windowsHide: true });
  r = forgeCli("repository", "--project-dir", declared);
  check("le dépôt que déclare le registre l'emporte sur celui du dossier (règle 1), sa branche principale lue", r.code === 0 && r.out.repo === "acme/vitrine.fr" && r.out.foundVia === "manifest" && r.out.defaultBranch === "principale", JSON.stringify(r));
  r = forgeCli("invite", "--login=bob", "--project-dir", mine);
  check("un drapeau et sa valeur sont deux mots : sinon refusé, rien n'est changé", r.code === 1 && /two words/.test(r.out.error ?? ""), JSON.stringify(r));

  console.log("\n── 3d. Les secrets du dépôt, par la façade ──");
  const forgeIn = (input, ...args) => {
    const r = spawnSync(process.execPath, [join(SCRIPTS, "forge", "forge.mjs"), ...args], { encoding: "utf8", env: FENV, windowsHide: true, input });
    let out = null;
    try {
      out = JSON.parse(String(r.stdout).trim().split("\n").pop());
    } catch {
      out = { raw: `${r.stdout}${r.stderr}` };
    }
    return { code: r.status, out };
  };
  const held = () => state().repos["alice/site"].secretValues ?? {};
  r = forgeIn("valeur-de-recette-cron\n", "set-secret", "--name", "CRON_SECRET", "--project-dir", mine);
  check("un secret posé sur le dépôt du projet par la façade, lu sur l'entrée standard sans la fin de ligne du tube, jamais rendu", r.code === 0 && r.out.set === true && r.out.replaced === false && r.out.name === "CRON_SECRET" && r.out.repo === "alice/site" && held().CRON_SECRET === "valeur-de-recette-cron" && !JSON.stringify(r.out).includes("valeur-de-recette"), JSON.stringify(r));
  r = forgeCli("secrets", "--project-dir", mine);
  check("... la liste des secrets n'en dit que les noms", r.code === 0 && JSON.stringify(r.out.names) === '["CRON_SECRET"]' && !JSON.stringify(r.out).includes("valeur-de-recette"), JSON.stringify(r));
  r = forgeIn("autre-valeur\n", "set-secret", "--name", "CRON_SECRET", "--project-dir", mine);
  check("... posé de nouveau, il dit qu'il remplace", r.code === 0 && r.out.replaced === true && held().CRON_SECRET === "autre-valeur", JSON.stringify(r));
  r = forgeIn("", "set-secret", "--name", "CRON_SECRET", "--project-dir", mine);
  check("sans valeur sur l'entrée standard : refusé, rien n'est écrit", r.code === 1 && held().CRON_SECRET === "autre-valeur", JSON.stringify(r));
  r = forgeIn("x\n", "set-secret", "--name", "cron-secret", "--project-dir", mine);
  check("un nom qui n'est pas celui d'un secret : refusé, rien n'est écrit", r.code === 1 && !("cron-secret" in held()), JSON.stringify(r));
  r = forgeIn("x\n", "set-secret", "--name", "CRON_SECRET", "--project-dir", folder("https://forge.ailleurs.example/x/y.git"));
  check("un dossier qui pousse vers une autre forge : refusé (4), rien n'est écrit", r.code === 4 && held().CRON_SECRET === "autre-valeur", JSON.stringify(r));
  {
    const lost = state();
    lost.lost = ["secret set"];
    writeFileSync(STATE, JSON.stringify(lost));
    r = forgeIn("perdue\n", "set-secret", "--name", "AUTRE_SECRET", "--project-dir", mine);
    check("une écriture acceptée que la forge ne montre jamais : une erreur, jamais « posé »", r.code !== 0 && r.out.set !== true, JSON.stringify(r));
    const back = state();
    delete back.lost;
    writeFileSync(STATE, JSON.stringify(back));
  }
  console.log("\n── 3d. Les tâches planifiées sur le planificateur du dépôt ──");
  const cron = readFileSync(join(SCRIPTS, "..", "skills", "add-cron", "SKILL.md"), "utf8").replace(/\r\n/g, "\n");
  const repoFrom = cron.indexOf("### If `CHOICE=repository`");
  const repoTo = cron.indexOf("## Step 7");
  const repoPath = repoFrom >= 0 && repoTo > repoFrom ? cron.slice(repoFrom, repoTo) : "";
  check("/add-cron ne rédige plus aucun automatisme du dépôt : un seul gabarit, celui du module (défaut 10)", repoPath.length > 0 && !/runs-on:|gh secret set|gh workflow run|gh repo view|\.github\/workflows|keepalive\.yml/.test(cron) && /schedule-route\.mjs/.test(repoPath));
  check("... le projet choisit le planificateur de son dépôt par la façade de l'horloge, et le reprend si elle n'est pas prête", /node "\$CLOCK" use forge --project-dir/.test(repoPath) && /node "\$CLOCK" use --unset --project-dir/.test(repoPath));
  check("... l'adresse du site lue et vérifiée par la commande d'inscription, jamais une valeur recopiée (défaut 11)", !/CRON_APP_URL|<NEXT_PUBLIC_APP_URL>/.test(repoPath) && /reads the site's production address at its host/.test(repoPath));
  {
    const w = repoPath.indexOf("wait-deploy.mjs");
    const j = repoPath.indexOf('node "$CLOCK" jobs --project');
    const t = repoPath.indexOf('node "$CLOCK" trigger --project');
    check("... rien n'est dit en place avant CETTE mise en ligne, la tâche relue chez la forge et un passage suivi jusqu'au bout (défaut 27)", w > 0 && j > w && t > j && /--sha \$\(git rev-parse HEAD\)/.test(repoPath) && /Only once this run went well is the task "in place"/.test(repoPath));
  }
  check("... et le registre du projet nomme l'horloge qui porte la tâche", /--field clock=<shared\|repository>/.test(cron));

  console.log("\n── 3e. Ce que garde une sauvegarde, et les minutes du mois ──");
  {
    const s = state();
    s.repos["alice/site"].workflows["deploy.yml"] = { state: "active" };
    s.repos["alice/site"].workflows["cron-digest.yml"] = { state: "disabled_inactivity" };
    writeFileSync(STATE, JSON.stringify(s));
  }
  r = forgeCli("snapshot", "--project-dir", mine);
  check("le relevé de la forge : le dépôt et sa branche principale, les NOMS des secrets, les accès, les automatismes et leur état", r.code === 0 && r.out.repo === "alice/site" && r.out.repository?.defaultBranch === "main" && JSON.stringify(r.out.secrets) === '["CRON_SECRET"]' && r.out.collaborators?.some((c) => c.login === "alice") && r.out.automations?.find((a) => a.path === ".github/workflows/cron-digest.yml")?.state === "disabled_inactivity" && r.out.unread === undefined, JSON.stringify(r));
  check("... sans aucune valeur de secret", !JSON.stringify(r.out).includes("autre-valeur") && !JSON.stringify(r.out).includes("valeur-de-recette"));
  {
    const s = state();
    s.pageFails = { "repos/alice/site/collaborators": 1 };
    writeFileSync(STATE, JSON.stringify(s));
  }
  r = forgeCli("snapshot", "--project-dir", mine);
  check("... une partie illisible est dite (unread), jamais écrite vide, et le reste est gardé (règle 4)", r.code === 0 && typeof r.out.unread?.collaborators === "string" && r.out.collaborators === undefined && JSON.stringify(r.out.secrets) === '["CRON_SECRET"]', JSON.stringify(r.out));
  {
    const s = state();
    delete s.pageFails;
    writeFileSync(STATE, JSON.stringify(s));
  }
  const snapshotCode = code("save-project/build-snapshot.mjs");
  check("/save-project range ce relevé dans sa configuration, par la façade de la forge", /const kept = await snapshotOf\(fg\)/.test(snapshotCode) && /"forge\.json"/.test(snapshotCode) && /if \(e\?\.code !== EXIT\.NOT_FOUND\) captured\.forgeUnread/.test(snapshotCode));
  check("... et récupère les branches du dépôt AVANT le paquet du code (défaut 26)", snapshotCode.indexOf("fetchBeforeBundle(PROJECT_DIR)") > 0 && snapshotCode.indexOf("fetchBeforeBundle(PROJECT_DIR)") < snapshotCode.indexOf("= saveCode({") && code("save-project/_code.mjs").includes('"bundle", "create"'));
  {
    // A branch someone else pushed after this clone last fetched: in the bundle once fetched.
    const { fetchBeforeBundle } = await import(pathToFileURL(join(SCRIPTS, "save-project", "_fetch.mjs")).href);
    const g = (dir, ...args) => spawnSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.name=Recette", "-c", "user.email=recette@example.com", "-C", dir, ...args], { encoding: "utf8", windowsHide: true });
    const bare = mkdtempSync(join(WORK, "origine-"));
    g(bare, "init", "-q", "--bare");
    const seed = mkdtempSync(join(WORK, "graine-"));
    g(seed, "init", "-q");
    writeFileSync(join(seed, "lisez-moi.md"), "un\n");
    g(seed, "add", "lisez-moi.md");
    g(seed, "commit", "-q", "-m", "premier");
    g(seed, "push", "-q", bare, "HEAD:refs/heads/main");
    const clone = mkdtempSync(join(WORK, "clone-"));
    spawnSync("git", ["-c", "core.hooksPath=/dev/null", "clone", "-q", bare, clone], { encoding: "utf8", windowsHide: true });
    g(seed, "push", "-q", bare, "HEAD:refs/heads/travail-de-carla");
    const before = g(clone, "branch", "-r").stdout;
    const f = fetchBeforeBundle(clone);
    const bundle = join(WORK, "paquet.bundle");
    g(clone, "bundle", "create", bundle, "--all");
    const heads = spawnSync("git", ["bundle", "list-heads", bundle], { encoding: "utf8", windowsHide: true }).stdout;
    check("une branche poussée par quelqu'un d'autre depuis le dernier fetch entre dans le paquet, une fois les branches récupérées (défaut 26)", !/travail-de-carla/.test(before) && f.fetched === true && /refs\/remotes\/origin\/travail-de-carla/.test(heads), `${JSON.stringify(f)} | ${heads}`);
    const lost = mkdtempSync(join(WORK, "perdu-"));
    g(lost, "init", "-q");
    g(lost, "remote", "add", "origin", join(WORK, "nulle-part"));
    const no = fetchBeforeBundle(lost);
    check("... un dépôt injoignable : dit avec ses mots, rien d'autre n'est tenté", no.fetched === false && typeof no.why === "string" && no.why.length > 0, JSON.stringify(no));
    const alone = mkdtempSync(join(WORK, "seul-"));
    g(alone, "init", "-q");
    check("... un dossier sans dépôt distant : rien à récupérer, rien n'est dit en défaut", fetchBeforeBundle(alone).fetched === null);
  }
  const quotas = code("quotas-fetch.mjs");
  const forgeFetch = quotas.slice(quotas.indexOf("async function fetchForge"), quotas.indexOf("async function", quotas.indexOf("async function fetchForge") + 10));
  check("/quotas lit les minutes d'automatismes du mois par la façade de la forge, et dit ce qu'il n'a pas pu lire (défaut 20)", /safeRun\("forge", fetchForge\)/.test(quotas) && /openForge\(\{ projectDir: process\.cwd\(\) \}\)/.test(quotas) && /await st\.module\.quotas\(\)/.test(forgeFetch) && /q\.note/.test(forgeFetch));
  const saveSkill = readFileSync(join(SCRIPTS, "..", "skills", "save-project", "SKILL.md"), "utf8");
  const quotasSkill = readFileSync(join(SCRIPTS, "..", "skills", "quotas", "SKILL.md"), "utf8");
  check("... et les deux skills le disent : une partie du relevé illisible n'est jamais vide, un fetch raté est dit, des minutes illisibles jamais zéro", /forge\.unread/.test(saveSkill) && /`fetched: false`/.test(saveSkill) && /\(`service: "forge"`\)/.test(quotasSkill) && /never a zero/.test(quotasSkill));

  console.log("\n── 4a. Les gestes de la publication, par la façade ──");
  const tweakState = (fn) => {
    const s = state();
    fn(s);
    writeFileSync(STATE, JSON.stringify(s));
  };
  tweakState((s) => {
    s.repos["alice/site"].branches["collab/alice"] = ["c0", "c9"];
    s.repos["alice/site"].files["collab/alice"] = {};
  });
  r = forgeCli("branch", "--project-dir", mine);
  check("la branche principale lue chez la forge, avec son dernier commit", r.code === 0 && r.out.branch === "main" && r.out.default === true && r.out.sha === "c0", JSON.stringify(r.out));
  r = forgeCli("branch", "--name", "collab/alice", "--project-dir", mine);
  check("une branche nommée : son dernier commit, et elle n'est pas dite principale", r.code === 0 && r.out.branch === "collab/alice" && r.out.default === false && r.out.sha === "c9", JSON.stringify(r.out));
  r = forgeCli("branch", "--name", "../ailleurs", "--project-dir", mine);
  check("un nom qui n'est pas celui d'une branche : refusé, rien n'est lu", r.code === 1, JSON.stringify(r.out));
  r = forgeCli("branch", "--name", "absente", "--project-dir", mine);
  check("une branche absente : 4, jamais un commit inventé", r.code === 4, JSON.stringify(r.out));
  r = forgeCli("merge-request", "--head", "collab/alice", "--project-dir", mine);
  check("une demande de fusion absente, sans titre : refusée, rien n'est ouvert", r.code === 1 && /--title/.test(r.out.error ?? "") && state().repos["alice/site"].pulls.length === 0, JSON.stringify(r.out));
  r = forgeCli("merge-request", "--head", "collab/alice", "--title", "Ma correction", "--body", "Publication de recette", "--project-dir", mine);
  check("... avec son titre : ouverte vers la branche principale lue", r.code === 0 && r.out.created === true && r.out.base === "main" && /\/pull\/1$/.test(r.out.url ?? "") && state().repos["alice/site"].pulls[0]?.base === "main", JSON.stringify(r.out));
  r = forgeCli("merge-request", "--head", "collab/alice", "--title", "Autre", "--project-dir", mine);
  check("... redemandée : la même est retrouvée, aucune seconde n'est ouverte", r.code === 0 && r.out.created === false && r.out.id === "1" && state().repos["alice/site"].pulls.length === 1, JSON.stringify(r.out));
  r = forgeCli("merge-request", "--head", "main", "--title", "x", "--project-dir", mine);
  check("la branche principale ne se fusionne pas en elle-même", r.code === 1 && state().repos["alice/site"].pulls.length === 1, JSON.stringify(r.out));
  tweakState((s) => (s.repos["alice/site"].variables.PROD_ALLOWLIST = "bob"));
  r = forgeCli("may-publish", "--project-dir", mine);
  check("le droit de publier, lu pour le compte connecté : absent de la liste", r.code === 0 && r.out.may === false && r.out.login === "alice", JSON.stringify(r.out));
  tweakState((s) => (s.repos["alice/site"].variables.PROD_ALLOWLIST = "bob,alice"));
  r = forgeCli("may-publish", "--project-dir", mine);
  check("... présent sur la liste", r.code === 0 && r.out.may === true, JSON.stringify(r.out));
  tweakState((s) => (s.fail = { "GET repos/alice/site/actions/variables/PROD_ALLOWLIST": 500 }));
  r = forgeCli("may-publish", "--project-dir", mine);
  check("... une liste illisible : inconnu (null), jamais « oui » (règle 8)", r.code === 0 && r.out.may === null, JSON.stringify(r.out));
  tweakState((s) => {
    delete s.fail;
    s.conclusion = "failure";
    s.log = 'deploy\tGarde du schema\t2026-10-07T18:00:00Z SCHEMA_GUARD_DROP {"tables":[],"columns":["note.author"]}\n';
  });
  r = forgeCli("merge", "--head", "collab/alice", "--project-dir", mine);
  const merged = r.out.sha;
  check("la fusion rend le commit qu'elle a écrit sur la branche principale : celui que la production construit", r.code === 0 && /^[0-9a-f]{40}$/.test(merged ?? "") && state().repos["alice/site"].branches.main.at(-1) === merged, JSON.stringify(r.out));
  r = forgeCli("deployment", "--sha", merged, "--timeout", "0", "--markers", "SCHEMA_GUARD_DROP", "--project-dir", mine);
  const runId = r.out.id;
  check("CE déploiement, celui du commit fusionné, avec ce que le garde du schéma a écrit dans son journal", r.code === 0 && r.out.state === "failed" && r.out.sha === merged && r.out.markers?.SCHEMA_GUARD_DROP === '{"tables":[],"columns":["note.author"]}', JSON.stringify(r.out));
  r = forgeCli("deployment", "--sha", "abc123", "--timeout", "0", "--project-dir", mine);
  check("un commit écrit en court : refusé, jamais deviné", r.code === 1 && /in full/.test(r.out.error ?? ""), JSON.stringify(r.out));
  r = forgeCli("deployment", "--sha", merged, "--markers", "schema", "--project-dir", mine);
  check("un marqueur qui n'est pas un nom en capitales : refusé", r.code === 1, JSON.stringify(r.out));
  tweakState((s) => (s.logUnreadable = true));
  r = forgeCli("deployment", "--sha", merged, "--timeout", "0", "--markers", "SCHEMA_GUARD_DROP", "--project-dir", mine);
  check("un journal illisible est une erreur, jamais un passage qui n'aurait rien écrit (règle 4)", r.code !== 0 && r.out.markers === undefined, JSON.stringify(r.out));
  // A relaunch the forge accepted and does not show yet: the run still shows the attempt that ended.
  tweakState((s) => {
    delete s.logUnreadable;
    s.conclusion = "success";
    s.lost = [`POST repos/alice/site/actions/runs/${runId}/rerun`];
  });
  r = forgeCli("rerun", "--id", String(runId), "--project-dir", mine);
  check("CE passage relancé, et pas « le dernier » : la relance rend le numéro de sa tentative", r.code === 0 && r.out.id === String(runId) && r.out.attempt === 2, JSON.stringify(r.out));
  r = forgeCli("wait-run", "--id", String(runId), "--attempt", "2", "--timeout", "0", "--project-dir", mine);
  check("... pas encore visible : le suivi de CETTE tentative attend, il ne rend jamais l'échec qu'elle remplace", r.code === 0 && r.out.state === "timeout" && /attempt 2/.test(r.out.reason ?? ""), JSON.stringify(r.out));
  r = forgeCli("wait-run", "--id", String(runId), "--timeout", "0", "--project-dir", mine);
  check("... témoin : sans le numéro, l'ancienne fin serait prise pour la nouvelle", r.code === 0 && r.out.state === "failed", JSON.stringify(r.out));
  r = forgeCli("wait-run", "--id", String(runId), "--attempt", "deux", "--project-dir", mine);
  check("un numéro de tentative qui n'en est pas un : refusé", r.code === 1, JSON.stringify(r.out));
  tweakState((s) => delete s.lost);
  r = forgeCli("rerun", "--id", String(runId), "--project-dir", mine);
  const attempt = r.out.attempt;
  check("... relancé pour de bon", r.code === 0 && attempt === 2 && state().repos["alice/site"].runs.find((x) => String(x.id) === String(runId))?.run_attempt === 2, JSON.stringify(r.out));
  r = forgeCli("wait-run", "--id", String(runId), "--attempt", String(attempt), "--timeout", "5", "--project-dir", mine);
  check("... puis CETTE tentative suivie jusqu'à sa fin", r.code === 0 && r.out.state === "success" && r.out.id === String(runId), JSON.stringify(r.out));
  r = forgeCli("merge", "--head", "collab/alice", "--project-dir", mine);
  check("plus aucune demande ouverte : rien à fusionner (4)", r.code === 4, JSON.stringify(r.out));
  r = forgeCli("repository", "--same-as", "https://github.com/Alice/Site.git", "--project-dir", mine);
  check("le dépôt du dossier comparé à une adresse notée ailleurs, par l'analyse unique (forme et casse indifférentes)", r.code === 0 && r.out.sameAs === true, JSON.stringify(r.out));
  r = forgeCli("repository", "--same-as", "git@github.com:alice/autre.git", "--project-dir", mine);
  check("... et un autre dépôt n'est pas le sien", r.code === 0 && r.out.sameAs === false, JSON.stringify(r.out));
  r = forgeCli("repository", "--same-as", "https://github.com/acme/vitrine.fr.git", "--project-dir", declared);
  check("un dossier qui pousse ailleurs que le dépôt noté n'est pas ce projet, quoi que déclare son registre", r.code === 0 && r.out.foundVia === "manifest" && r.out.sameAs === false && r.out.pushesTo === "github.com/alice/site", JSON.stringify(r.out));
  r = forgeCli("repository", "--named", "vitrine.fr", "--project-dir", declared);
  check("... ni comparé à son seul nom", r.code === 0 && r.out.named === false, JSON.stringify(r.out));
  r = forgeCli("repository", "--named", "SITE", "--project-dir", mine);
  check("un projet connu par son seul nom : le nom du dépôt du dossier, casse indifférente", r.code === 0 && r.out.named === true, JSON.stringify(r.out));
  r = forgeCli("repository", "--named", "autre", "--project-dir", mine);
  check("... et un autre nom n'est pas le sien", r.code === 0 && r.out.named === false, JSON.stringify(r.out));
  r = forgeCli("repository", "--same-as", "https://github.com/alice/site.git", "--named", "site", "--project-dir", mine);
  check("les deux comparaisons à la fois : refusé", r.code === 1, JSON.stringify(r.out));
  const both = folder("https://github.com/acme/vitrine.fr.git");
  spawnSync(process.execPath, [manifest, "add", "--project-dir", both, "--kind", "repository", "--name", "acme/vitrine.fr", "--field", "provider=github", "--added-by", "recette"], { encoding: "utf8", env: ENV, windowsHide: true });
  r = forgeCli("repository", "--same-as", "git@github.com:ACME/vitrine.fr.git", "--project-dir", both);
  check("... celui dont le registre et l'adresse de poussée disent le même dépôt l'est", r.code === 0 && r.out.foundVia === "manifest" && r.out.sameAs === true, JSON.stringify(r.out));
  r = forgeCli("repository", "--named", "Vitrine.fr", "--project-dir", both);
  check("... par son nom aussi", r.code === 0 && r.out.named === true, JSON.stringify(r.out));

  console.log("\n── 3c-ii. La chaîne de déploiement ──");
  const ci = code("setup-ci.mjs");
  check("la chaîne désigne le dépôt par la façade, et ne nomme plus aucune fonction d'avant le contrat", /projectRepository\(fg\)/.test(ci) && /fg\.module\.secretNames\(repo\)/.test(ci) && /fg\.module\.setSecret\(repo, token, typed\)/.test(ci) && !/\bforge\.(repositoryOf|setSecret|secretNames|deleteSecret|ready|ForgeError|CI_LAYOUT)\b/.test(ci));
  check("... la clé tapée à la main n'est effacée qu'une fois relue chez la forge (défaut 13)", !/finally \{\s*rmSync\(file/.test(ci) && /rmSync\(keyFile, \{ force: true \}\);/.test(ci) && ci.indexOf("rmSync(keyFile") > ci.indexOf("await fg.module.setSecret(repo, token, typed)"));
  check("... et les automatismes publient depuis la branche principale lue (défaut 8), tels que les écrit le module de la forge, Docker compris quand l'hébergeur construit une image (5f-3)", /fg\.module\.deployAutomations\(\{ branch, container: buildsImage\(st\) \}\)/.test(ci) && /fg\.module\.ciFiles\(\)/.test(ci) && /const \{ defaultBranch \} = await fg\.module\.repository\(repo\)/.test(ci) && !/"deploy\.yml"|"preview\.yml"/.test(ci));
  const moduleCode = code("forge/providers/github/index.mjs");
  const { deployAutomations } = await import(pathToFileURL(join(SCRIPTS, "forge", "providers", "github", "index.mjs")).href);
  let unwritten = false;
  try {
    deployAutomations();
  } catch {
    unwritten = true;
  }
  const written = deployAutomations({ branch: "principale" });
  check("le module refuse d'écrire ces automatismes sans la branche lue, et l'y écrit quand il l'a", unwritten && /\{\{DEFAULT_BRANCH\}\}/.test(moduleCode) && written.every((w) => /\[principale\]/.test(w.content) && !/\{\{DEFAULT_BRANCH\}\}/.test(w.content)));
  const deployHelper = readFileSync(join(SCRIPTS, "..", "skills", "_setup-ci-deploy", "SKILL.md"), "utf8");
  check("la skill de la chaîne inscrit le dépôt sous le genre neutre, tel que la façade le désigne", /forge\.mjs" repository --project-dir/.test(deployHelper) && /--kind repository/.test(deployHelper) && !/--kind github-repo/.test(deployHelper));
  const collab = readFileSync(join(SCRIPTS, "..", "skills", "add-collab", "SKILL.md"), "utf8");
  check("/add-collab passe par la façade pour lister, inviter et retirer, et lit la procédure à la main dans la fiche", /forge\.mjs"\s*\n?node "\$FORGE" collaborators|node "\$FORGE" collaborators/.test(collab) && /node "\$FORGE" invite --login/.test(collab) && /node "\$FORGE" remove --login/.test(collab) && /#collaborators/.test(collab) && !/gh api|gh repo/.test(collab));

  console.log("\n── 3c-iii. L'échéance de la clé de la chaîne (défaut 5) ──");
  check("la chaîne dit le jour où sa clé expire, dans les trois chemins (faite, tapée à la main, gardée)", /keyExpiresAt: expiresAt/.test(ci) && (ci.match(/expiresAt = described\.expiresAt \?\? null;/g) ?? []).length === 2 && /expiresAt = access\.expiresAt \?\? null;/.test(ci));
  const reminderOf = (text) => /"task":"expiry-ci-key","kind":"expiry"[^\n]*"expiresAt":"<keyExpiresAt>","what":"ci-key"\}' \| node "\$CLOCK" register/.test(text);
  check("la mise en place de la chaîne pose le rappel sur l'horloge, par sa façade, quand la clé expire", reminderOf(deployHelper) && /Go to Step 3b\./.test(deployHelper) && /When it is `null`, nothing to do\./.test(deployHelper));
  // Revue finale, zone 3, 3.3 : /bootstrap chez un hébergeur à image met la chaîne en place lui-même,
  // sans passer par _setup-ci-deploy, et /add-collab ne l'appelle plus une fois la chaîne prête : le
  // rappel n'était jamais posé. Le script le dit (HOST_CI_KEY_EXPIRES), la skill le pose, aussi
  // après une clé faite à la main ; et la mise en place le pose sur une chaîne déjà prête.
  check("/bootstrap : le script dit le jour où la clé de la chaîne expire, tel que la mise en place le rend (revue finale 3.3)", /if \(out\.keyExpiresAt\) \{\s*warn\(`HOST_CI_KEY_EXPIRES: \$\{out\.keyExpiresAt\}/.test(boot));
  const bootSkill = readFileSync(join(SCRIPTS, "..", "skills", "bootstrap", "SKILL.md"), "utf8");
  const expiresFrom = bootSkill.indexOf("### Warning: `HOST_CI_KEY_EXPIRES`");
  const expiresSection = expiresFrom >= 0 ? bootSkill.slice(expiresFrom, bootSkill.indexOf("\n### ", expiresFrom + 10)) : "";
  check("... et la skill pose le rappel sur l'horloge, aussi après une clé faite à la main (HOST_CI_KEY_NEEDED)", reminderOf(expiresSection) && /when its answer carries `keyExpiresAt`, a date, put the reminder on the clock as for the `HOST_CI_KEY_EXPIRES` warning/.test(bootSkill));
  check("la mise en place le pose aussi sur une chaîne déjà prête, l'échéance relue par l'état de la chaîne", /`ready` true: everything is already in place\. When `keyExpiresAt` is a date[^\n]*do Step 3b/.test(deployHelper) && /keyExpiresAt,\n/.test(readFileSync(join(SCRIPTS, "setup-ci.mjs"), "utf8")));
  const rotateSkill = readFileSync(join(SCRIPTS, "..", "skills", "rotate-secret", "SKILL.md"), "utf8");
  // Its own section: the database's, just above, removes its reminder with the same command.
  const ciFrom = rotateSkill.indexOf("### The key the repository deploys the site with (strategy `ci-key`)");
  const ciTo = rotateSkill.indexOf("## Step 4bis");
  const ciSection = ciFrom >= 0 && ciTo > ciFrom ? rotateSkill.slice(ciFrom, ciTo) : "";
  check("/rotate-secret renouvelle la clé de la chaîne (--rotate-key enfin appelé), puis déplace le rappel à la nouvelle date ou le retire", /setup-ci\.mjs" apply --rotate-key --project-dir/.test(ciSection) && reminderOf(ciSection) && /node "\$CLOCK" unregister --project "<project-name>" --task "<TASK>"/.test(ciSection) && /`what` is `ci-key`/.test(ciSection));
  check("... et la trouve là où elle vit, dans le dépôt (jamais dans .env), par l'état de la chaîne", /`HOST_TOKEN` in `secrets\.present`/.test(rotateSkill) && /Strategy = `ci-key`/.test(rotateSkill));
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} vérifications`);
if (failures) {
  console.log(`${failures} échec(s)`);
  process.exitCode = 1;
}
