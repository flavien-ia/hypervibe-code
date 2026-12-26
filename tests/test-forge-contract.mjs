#!/usr/bin/env node
// test-forge-contract.mjs - The forge capability: its contract, its facade, its modules, and who
// this harness's forge gestures are made as.
//
// Every module under scripts/forge/providers/ that ships an index.mjs goes through the conformance
// check of scripts/forge/contract.mjs. The rules are then held against a module kept in memory
// (tests/fixtures/forge-memory.mjs), through the facade: nothing here reaches a real
// forge, and the vault is never opened. Checks are marked (rule N).
//
//   node tests/test-forge-contract.mjs

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const WORK = mkdtempSync(join(tmpdir(), "hv-forge-"));
// Never the machine's own stack manifest.
process.env.HYPERVIBE_STACK_HOME = join(WORK, "home");
delete process.env.HYPERVIBE_STACK_FORGE;

const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { CAPABILITIES, EXIT, assertModule, costProblems } = await load("stack/contract.mjs");
const contract = await load("forge/contract.mjs");
const { BARRIERS, IDENTITIES, MANAGEMENT, MANIFEST_KIND, PUBLISH_LIST, RUN_STATES, parseRemote, sameRepository, workBranch } = contract;
const facade = await load("forge/forge.mjs");
const creds = await load("forge/credentials.mjs");
const { memoryForge } = await load("../tests/fixtures/forge-memory.mjs");
// The harness this recette runs in: each one acts with its own identity.
const HARNESS = JSON.parse(readFileSync(join(SCRIPTS, "..", ".claude-plugin", "plugin.json"), "utf8")).name;

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 300)})` : ""}`);
}
async function threw(fn) {
  try {
    await fn();
    return null;
  } catch (e) {
    return e;
  }
}

try {
  console.log("── Le contrat ──");
  check("la forge est une capacité du projet, avec le fournisseur d'aujourd'hui pour repli", CAPABILITIES.forge?.scope === "project" && typeof CAPABILITIES.forge?.fallback === "string");
  const req = new Set(MANAGEMENT.required);
  check("les verbes requis et facultatifs ne se recouvrent pas, et ne se répètent pas", MANAGEMENT.required.length === req.size && MANAGEMENT.optional.every((v) => !req.has(v)) && new Set(MANAGEMENT.optional).size === MANAGEMENT.optional.length);
  check("deux identités, la session et la clé de l'organisation (règle 3)", IDENTITIES.join(",") === "session,organisation");
  check("deux barrières, et les états d'un passage suivi (règles 6 et 8)", BARRIERS.includes("protected-branch") && BARRIERS.includes("lock") && RUN_STATES.join(",") === "success,failed,canceled,timeout");
  check("un dépôt s'inscrit au manifeste sous un genre neutre", MANIFEST_KIND === "repository");
  check("la branche de travail d'un collaborateur, la même partout", workBranch("alice") === "collab/alice");
  check("la suppression du seul dépôt que le harnais supprime : deux verbes facultatifs (règle 13)", ["deletionRight", "deleteRepository"].every((v) => MANAGEMENT.optional.includes(v)));
  check("le contrat ne nomme aucun fournisseur", !/github|gitlab|\bgh\b|\bglab\b/i.test(readFileSync(join(SCRIPTS, "forge", "contract.mjs"), "utf8")));

  console.log("\n── Une seule analyse de l'adresse d'un dépôt (règle 1) ──");
  const cases = [
    ["https://forge.example/acme/site.git", "forge.example", "acme/site"],
    ["https://forge.example/acme/site", "forge.example", "acme/site"],
    ["https://forge.example/acme/site/", "forge.example", "acme/site"],
    ["https://jeton@forge.example/acme/site.git", "forge.example", "acme/site"],
    ["git@forge.example:acme/site.git", "forge.example", "acme/site"],
    ["ssh://git@forge.example:2222/acme/site.git", "forge.example", "acme/site"],
    ["https://FORGE.example/Acme/Site.git", "forge.example", "Acme/Site"],
    ["https://forge.example/acme/maison-lumen.fr.git", "forge.example", "acme/maison-lumen.fr"],
    ["git@forge.example:acme/maison-lumen.fr", "forge.example", "acme/maison-lumen.fr"],
    ["https://forge.example/groupe/sous-groupe/projet.git", "forge.example", "groupe/sous-groupe/projet"],
  ];
  for (const [address, host, path] of cases) {
    const p = parseRemote(address);
    check(`${address} : ${host} / ${path}`, p?.host === host && p?.path === path && p?.name === path.split("/").pop() && p?.owner === path.split("/").slice(0, -1).join("/"), JSON.stringify(p));
  }
  for (const junk of ["", "pas une adresse", "https://forge.example/seul", "https://forge.example/a/../b", "https://forge.example/a//b", "/chemin/local/depot", "C:\\projets\\site"]) {
    check(`« ${junk} » n'est l'adresse d'aucun dépôt`, parseRemote(junk) === null, JSON.stringify(parseRemote(junk)));
  }
  check("deux formes de la même adresse désignent le même dépôt, quelle que soit la casse", sameRepository("git@forge.example:Acme/Site.git", "https://forge.example/acme/site"));
  check("... deux hôtes, deux dépôts", !sameRepository("https://forge.example/acme/site", "https://autre.example/acme/site"));
  check("... et une adresse illisible ne ressemble à rien", !sameRepository("", ""));

  console.log("\n── Les modules livrés ──");
  const providersDir = join(SCRIPTS, "forge", "providers");
  const shipped = readdirSync(providersDir).filter((p) => existsSync(join(providersDir, p, "index.mjs")));
  if (!shipped.length) console.log("     (no module shipped yet: the conformance runs on the module held in memory)");
  for (const p of shipped) {
    const mod = await import(pathToFileURL(join(providersDir, p, "index.mjs")).href);
    const problems = assertModule(mod, MANAGEMENT);
    check(`${p} : conforme au contrat`, problems.length === 0, problems.join(" | "));
    const costs = costProblems(mod.meta?.costs);
    check(`${p} : ses coûts, datés et sourcés`, costs.length === 0, costs.join(" | "));
    check(`${p} : les deux verbes de la suppression, ensemble ou pas du tout (règle 13)`, (typeof mod.deletionRight === "function") === (typeof mod.deleteRepository === "function"));
    check(`${p} : ses hôtes, sa barrière et sa clé la plus étroite`, Array.isArray(mod.meta?.hosts) && mod.meta.hosts.length > 0 && BARRIERS.includes(mod.meta?.barrier?.free) && ["repository", "account"].includes(mod.meta?.narrowestAccess));
  }

  // Lot 7, 7b: the forge's command line, installed by /start-hypervibe-code and found by the harness from what its
  // module declares, never one tool written in the harness.
  // The contract is the frozen one (13/10/2026, lot 7, step 7e): a verb or a list changes only by
  // a decision written in the plan, with every module and this recette in the same change.
  console.log("\n── Le contrat figé (7e) ──");
  {
    const FROZEN = {
      required: ["signedInAccount", "repository", "listRepositories", "createRepository", "archiveRepository", "readFile", "putFile", "branch", "createBranch", "compareBranches", "tag", "deleteBranch", "openMergeRequest", "findMergeRequest", "mergeMergeRequest", "secretNames", "setSecret", "deleteSecret", "readVariable", "setVariable", "deleteVariable", "readSharedValue", "setSharedValue", "publishers", "grantPublish", "revokePublish", "mayPublish", "writeAutomation", "runAutomation", "waitRun", "waitDeployment", "rerun", "runResult", "setAutomationEnabled", "collaborators", "addCollaborator", "removeCollaborator", "limits"],
      optional: ["homeAccount", "ownedAccounts", "transferRepository", "deletionRight", "deleteRepository", "removeFile", "members", "inviteMember", "cancelInvitation", "removeMember", "setMemberRole", "protectBranch", "artifact", "appInstallationPage", "roles", "automations", "scheduledAutomations", "runsInProgress", "branches", "commits", "mergeRequests", "gitAccess", "gitSignIn", "setGitSignIn", "gitCredential", "lastDeployment", "taskPath", "taskOf", "taskText", "readTask", "scheduledTasks", "task", "taskRuns", "runTask", "setTaskEnabled", "tasksPage", "mayWriteAutomations", "armSchedule", "disarmSchedule", "watchPath", "watchText", "readWatch", "watchAutomation", "watchRuns", "runWatch", "notifyMe", "secretsPage", "watchPage", "ciFiles", "deployAutomations", "ciRoot", "organisationAutomations", "exportPath", "exportText", "readExport", "exportAutomation", "exportRuns", "runExport", "exportPage", "testsAutomation"],
      identities: ["session", "organisation"],
      manifestKind: "repository",
      runStates: ["success", "failed", "canceled", "timeout"],
      barriers: ["protected-branch", "lock"],
      publishList: "PROD_ALLOWLIST",
      ciContext: "ci-context.mjs",
      ciContextExports: ["inputs", "actors", "repository", "commit", "output", "summary", "mask", "error", "warning", "notice"],
      implicit: ["privateByDefault", "secretsMasked"],
      workBranch: "collab/LOGIN",
    };
    const fc = await load("forge/contract.mjs");
    const now = { required: [...fc.MANAGEMENT.required], optional: [...fc.MANAGEMENT.optional], identities: [...fc.IDENTITIES], manifestKind: fc.MANIFEST_KIND, runStates: [...fc.RUN_STATES], barriers: [...fc.BARRIERS], publishList: fc.PUBLISH_LIST, ciContext: fc.CI_CONTEXT, ciContextExports: [...fc.CI_CONTEXT_EXPORTS], implicit: Object.keys(fc.IMPLICIT), workBranch: fc.workBranch("LOGIN") };
    const moved = Object.keys(FROZEN).filter((k) => JSON.stringify(now[k]) !== JSON.stringify(FROZEN[k]));
    check("le contrat est celui qui est figé : ses verbes requis et facultatifs, ses identités, les états d'un passage, ses barrières, la liste de qui publie, le contexte des automatismes, ce qu'une forge fait d'elle-même, la branche de travail", moved.length === 0, moved.join(", "));
    check("... et son en-tête le dit, avec ce que figé veut dire", /^\/\/ FROZEN on 13\/10\/2026/m.test(readFileSync(join(SCRIPTS, "forge", "contract.mjs"), "utf8")) && /^\/\/ Frozen means:/m.test(readFileSync(join(SCRIPTS, "forge", "contract.mjs"), "utf8")));
  }

  console.log("\n── L'outil de la forge, installé et trouvé d'après son module (7b) ──");
  for (const p of shipped) {
    const mod = await import(pathToFileURL(join(providersDir, p, "index.mjs")).href);
    const cli = mod.requirements?.().clis?.[0];
    // A forge with no command line (step F1, 07/11/2026: Forgejo has no official one, its module
    // speaks to the API itself): nothing to install nor to find, the facade says so to /start-hypervibe-code
    // (code 6), and its module runs no program of its own.
    if (Array.isArray(mod.requirements?.().clis) && mod.requirements().clis.length === 0) {
      const asked = await facade.runCli(["tool", "--os", "win32"], { module: mod, credential: () => null, identity: "session" });
      // The one program such a module runs: git's own configuration, to give git its sign-in at the
      // forge (setGitSignIn, 07/11/2026), and nothing else of the machine.
      const runs = readdirSync(join(providersDir, p)).filter((f) => f.endsWith(".mjs") && /from "node:child_process"/.test(readFileSync(join(providersDir, p, f), "utf8")));
      const spawned = runs.flatMap((f) => [...readFileSync(join(providersDir, p, f), "utf8").matchAll(/spawnSync\(\s*"([^"]+)"\s*,\s*\[\s*"([^"]+)"/g)].map((m) => `${m[1]} ${m[2]}`));
      check(`${p} : aucune ligne de commande déclarée, la façade le dit à /start-hypervibe-code (code 6), et son module ne lance que git pour sa propre configuration`, asked.code === EXIT.UNSUPPORTED && spawned.every((c) => c === "git config") && runs.length === spawned.length && /--global/.test(runs.map((f) => readFileSync(join(providersDir, p, f), "utf8")).join("")), `${asked.code} ${runs.join(", ")} ${spawned.join(", ")}`);
      // Step F3: such a forge is ready once what it declares is filed (a vault item, a value to
      // read and a key), never because nothing is to install: with nothing filed, its state says
      // so, with the section of its sheet that says how, never "signed in".
      const needs = mod.requirements().secrets ?? [];
      const kinds = needs.flatMap((s) => Object.values(s?.fields ?? {}));
      check(`${p} : ... ce qui la rend prête est déclaré, l'élément du coffre et ses champs (une valeur en clair, une clé secrète)`, needs.length > 0 && needs.every((s) => typeof s.item === "string" && s.item && s.fields && typeof s.page === "string") && kinds.includes("text") && kinds.includes("secret"), JSON.stringify(needs));
      const absent = () => {
        throw Object.assign(new Error("absent"), { code: EXIT.NOT_FOUND });
      };
      mod.configure({ credential: () => null, identity: "session", options: { readVault: absent } });
      const st = await mod.status().catch((e) => ({ threw: e?.message }));
      const anchor = String(st?.procedure ?? "").split("#")[1];
      const sheetText = existsSync(join(providersDir, p, "SETUP.md")) ? readFileSync(join(providersDir, p, "SETUP.md"), "utf8") : "";
      check(`${p} : ... rien de rangé, elle n'est pas dite prête : son état dit pourquoi, avec une section de sa fiche qui existe`, st?.signedIn === false && st?.reason === "not-configured" && Boolean(anchor) && sheetText.includes(`{#${anchor}}`), JSON.stringify(st));
      mod.configure({});
      continue;
    }
    const systems = ["win32", "darwin", "linux"].map((os) => cli?.installs?.[os]);
    check(`${p} : son outil s'installe sur chaque système, par une commande ou par la page qui dit comment`, Boolean(cli?.name && cli.label) && systems.every((w) => (typeof w?.command === "string" && w.command.length > 0) || /^https:\/\//.test(w?.page ?? "")), JSON.stringify(cli?.installs));
    check(`${p} : ... et, sous Windows, le dossier où il se pose`, typeof cli?.installs?.win32?.command === "string" && /^%[A-Za-z]+%\\/.test(cli.installs.win32.dir ?? ""), cli?.installs?.win32?.dir);
    check(`${p} : ... sa connexion, et ce qu'on y choisit, dans les mots de l'outil`, typeof cli?.signIn?.command === "string" && cli.signIn.command.startsWith(`${cli.name} `) && Array.isArray(cli.signIn.choices) && cli.signIn.choices.length > 0, JSON.stringify(cli?.signIn));
    const runner = existsSync(join(providersDir, p, `${cli?.name}.mjs`)) ? readFileSync(join(providersDir, p, `${cli.name}.mjs`), "utf8") : "";
    check(`${p} : ... son module le trouve là, même quand une session ouverte avant l'installation l'ignore`, /toolEnv\(/.test(runner) && /requirements\(\)\.clis\[0\]/.test(runner));
    const asked = await facade.runCli(["tool", "--os", "win32"], { module: mod, credential: () => null, identity: "session" });
    check(`${p} : la façade le dit à /start-hypervibe-code, système par système (forge.mjs tool)`, asked.code === 0 && asked.out.name === cli?.name && asked.out.installCommand === cli?.installs?.win32?.command && asked.out.installDir === cli?.installs?.win32?.dir && asked.out.signInCommand === cli?.signIn?.command && asked.out.choices === cli?.signIn?.choices?.join(", "), JSON.stringify(asked.out));
    const one = await facade.runCli(["tool", "--os", "linux", "--field", cli?.installs?.linux?.command ? "installCommand" : "installPage"], { module: mod, credential: () => null, identity: "session" });
    check(`${p} : ... une valeur seule, en texte, pour un script du shell`, one.code === 0 && typeof one.out === "string" && one.out === (cli?.installs?.linux?.command ?? cli?.installs?.linux?.page), JSON.stringify(one.out));
  }
  {
    const os = await facade.runCli(["tool", "--os", "amiga"]);
    const field = await facade.runCli(["tool", "--field", "secret"]);
    check("un système inconnu, un champ inconnu : refusés", os.code === EXIT.ERROR && field.code === EXIT.ERROR, `${os.out?.error} | ${field.out?.error}`);
    const audit = existsSync(join(SCRIPTS, "audit-clis.mjs")) ? readFileSync(join(SCRIPTS, "audit-clis.mjs"), "utf8") : "";
    check("l'audit de /start-hypervibe-code trouve l'outil là où son module dit qu'il se pose, une ligne de commande installée à l'instant comprise", /import \{ toolEnv \} from "\.\/forge\/tool-path\.mjs"/.test(audit) && /env: cli \? toolEnv\(process\.env, cli\)/.test(audit) && /run\(t\.version, t\.cli\)/.test(audit) && /run\(t\.login, t\.cli\)/.test(audit));
    // R3, constat 5.1 : le préflight de /bootstrap cherchait l'outil de la forge par son seul nom,
    // dans le PATH de la session : installé par /start-hypervibe-code quelques minutes plus tôt, il y était
    // « manquant » alors que l'audit venait de le dire prêt. Là où un /bootstrap lit les outils que
    // déclarent les modules (le solo ; le collaborateur ne les vérifie pas, il passe par la façade).
    const boot = existsSync(join(SCRIPTS, "bootstrap-init.mjs")) ? readFileSync(join(SCRIPTS, "bootstrap-init.mjs"), "utf8") : "";
    if (/requirements\(\)\.clis/.test(boot)) {
      check("le préflight de /bootstrap trouve l'outil de la forge comme l'audit, là où son module dit qu'il se pose, jamais par son seul nom dans le PATH de la session", /import \{ toolEnv \} from "\.\/forge\/tool-path\.mjs"/.test(boot) && /capture\(cli\.version \?\? `\$\{cli\.name\} --version`, CWD, \{ env: toolEnv\(process\.env, cli\) \}\)/.test(boot) && /for \(const cli of \[\.\.\.forgeTools, \.\.\.hostTools\]\)/.test(boot) && !/\.\.\.forgeTools, \.\.\.hostTools, "node"/.test(boot) && !/clis \?\? \[\] : \[\]\)\.map\(\(c\) => c\.name\)/.test(boot));
    }
    const tp = await load("forge/tool-path.mjs");
    const env = { LocalAppData: "C:\\Users\\x\\AppData\\Local" };
    check("un dossier déclaré se lit avec les variables de Windows, sans égard à leur casse ; une variable absente ne donne aucun dossier", tp.expandDir("%LOCALAPPDATA%\\Programs\\outil", env) === "C:\\Users\\x\\AppData\\Local\\Programs\\outil" && tp.expandDir("%ABSENTE%\\outil", env) === null);
    const dir = mkdtempSync(join(WORK, "outil-"));
    const declared = { installs: { win32: { dir: "%OUTIL%" }, linux: { dir: "%OUTIL%" } } };
    const first = tp.toolEnv({ OUTIL: dir, Path: "C:\\Windows" }, declared, { platform: "win32" });
    check("le dossier de l'outil passe en tête du PATH, sous le nom que porte la variable (Path sous Windows)", first.Path === `${dir};C:\\Windows` && !("PATH" in first), JSON.stringify(first));
    check("... une fois seulement", tp.toolEnv(first, declared, { platform: "win32" }).Path === first.Path);
    check("... et jamais un dossier qui n'existe pas", tp.toolEnv({ OUTIL: join(dir, "absent"), PATH: "/usr/bin" }, declared, { platform: "linux" }).PATH === "/usr/bin");
  }

  console.log("\n── Chaque procédure d'un module mène à une section de sa fiche (F3) ──");
  for (const p of shipped) {
    const dir = join(providersDir, p);
    const sheetText = existsSync(join(dir, "SETUP.md")) ? readFileSync(join(dir, "SETUP.md"), "utf8") : "";
    const sections = new Set([...sheetText.matchAll(/\{#([a-z0-9-]+)\}/g)].map((m) => m[1]));
    const cited = [];
    // In its code, its sheet's anchors as written (`SETUP.md#x`, `${SETUP}#x`), and in its sheet,
    // the sections it points at (`#x`).
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".mjs"))) {
      const text = readFileSync(join(dir, f), "utf8");
      for (const m of text.matchAll(/(?:SETUP\.md|\$\{SETUP\})#([a-z0-9-]+)/g)) cited.push([f, m[1]]);
    }
    for (const m of sheetText.matchAll(/`#([a-z0-9-]+)`/g)) cited.push(["SETUP.md", m[1]]);
    // What it does not carry, each with the procedure of the hand (meta.unsupported), as served.
    const mod = await import(pathToFileURL(join(dir, "index.mjs")).href);
    for (const [verb, words] of Object.entries(mod.meta?.unsupported ?? {})) for (const m of String(words).matchAll(/SETUP\.md#([a-z0-9-]+)/g)) cited.push([`unsupported.${verb}`, m[1]]);
    const nowhere = cited.filter(([, a]) => !sections.has(a)).map(([w, a]) => `${w} #${a}`);
    check(`${p} : chaque ancre que citent son code, ses procédures et sa fiche existe dans sa fiche`, sheetText.length > 0 && nowhere.length === 0, nowhere.join(", "));
  }

  console.log("\n── Le module en mémoire, référence des règles ──");
  {
    const { module } = memoryForge();
    const problems = assertModule(module, MANAGEMENT);
    check("conforme au contrat", problems.length === 0, problems.join(" | "));
    check("ses coûts, datés et sourcés", costProblems(module.meta.costs).length === 0, costProblems(module.meta.costs).join(" | "));
  }

  console.log("\n── La forge comme horloge : les verbes de la tâche (lot 7, 5c) ──");
  {
    const { module, state, seed, seedTask } = memoryForge({ me: "alice" });
    seed("acme/site");
    const verbs = ["taskPath", "taskOf", "taskText", "readTask", "scheduledTasks", "task", "taskRuns", "runTask", "setTaskEnabled", "tasksPage", "mayWriteAutomations", "armSchedule", "disarmSchedule"];
    check("des verbes de la tâche, jamais d'un fichier, tous au contrat", verbs.every((v) => MANAGEMENT.optional.includes(v)));
    const sheet = module.meta.scheduler;
    check("la fiche de son planificateur : nom, pas le plus court, fuseaux, secret lu par une tâche, coûts sourcés", typeof sheet?.displayName === "string" && Number.isInteger(sheet.minIntervalSeconds) && typeof sheet.timezones === "boolean" && sheet.secretName === "CRON_SECRET" && costProblems(sheet.costs).length === 0);
    const text = module.taskText({ task: "digest", schedule: "0 8 * * *", url: "https://site.memoire/api/cron/digest" });
    check("le texte d'une tâche se relit, rien de deviné", JSON.stringify(module.readTask(text)) === JSON.stringify({ schedule: "0 8 * * *", timezone: null, url: "https://site.memoire/api/cron/digest", byHand: true }) && module.taskOf(module.taskPath("digest")) === "digest");
    check("... une valeur qui ne passe pas lève, rien n'est écrit", (await threw(() => module.taskText({ task: "Digest", schedule: "0 8 * * *", url: "https://site.memoire/api/cron/Digest" })))?.code === EXIT.ERROR);
    seedTask("acme/site", "digest", { createdAt: "2026-10-01T00:00:00Z", runs: [{ at: "2026-10-09T08:00:00Z", ok: true }, { at: "2026-10-08T09:00:00Z", ok: false, by: "hand" }] });
    seedTask("acme/site", "veille", { state: "asleep" });
    const tasks = await module.scheduledTasks("acme/site");
    check("les tâches que la forge porte, chacune dans son état", tasks.map((t) => `${t.task}:${t.state}`).sort().join() === "digest:active,veille:asleep" && tasks.find((t) => t.task === "digest")?.createdAt === "2026-10-01T00:00:00Z");
    check("... une tâche absente : null, après une lecture réussie", (await module.task("acme/site", "aucune")) === null);
    const runs = await module.taskRuns("acme/site", "digest");
    const every = await module.taskRuns("acme/site", "digest", { anyStart: true });
    check("ses passages planifiés seulement, sauf à demander aussi ceux lancés à la main", runs.length === 1 && runs[0].ok === true && every.length === 2);
    const started = await module.runTask("acme/site", "digest");
    const end = await module.waitRun("acme/site", started.id);
    check("un lancement à la main : CE passage, suivi jusqu'au bout", end.id === started.id && end.state === "success");
    check("une tâche se met en pause, relue", (await module.setTaskEnabled("acme/site", "digest", false)).enabled === false && (await module.task("acme/site", "digest")).state === "paused");
    state.lostWrites = true;
    check("... un réveil jamais appliqué : ce que la forge montre, relu, jamais la demande renvoyée (règle 9)", (await module.setTaskEnabled("acme/site", "digest", true)).enabled === false);
    state.lostWrites = false;
    state.unknownTasks = new Set(["digest"]);
    const fresh = await module.task("acme/site", "digest");
    check("une tâche que la forge ne connaît pas encore : inconnue, sans mot de la forge", fresh.state === "unknown" && fresh.detail === null);
    state.unknownTasks = new Set();
    state.readable = false;
    check("une lecture ratée lève, jamais une liste vide (règle 4)", (await threw(() => module.scheduledTasks("acme/site"))) !== null && (await threw(() => module.taskRuns("acme/site", "digest"))) !== null);
    state.readable = true;
    state.mayWriteAutomations = null;
    check("le droit d'écrire un automatisme : ce que dit la forge, null quand elle ne le dit pas", (await module.mayWriteAutomations()) === null);
  }

  console.log("\n── Le contexte des scripts du dépôt : un nom, des fonctions (lot 7, 5e) ──");
  {
    const { module } = memoryForge({ me: "alice" });
    const { CI_CONTEXT, CI_CONTEXT_EXPORTS } = contract;
    const own = module.ciFiles().find((f) => f.path === CI_CONTEXT);
    check("la forge en mémoire livre son contexte sous le nom du contrat, avec chaque fonction qu'il demande", own && CI_CONTEXT_EXPORTS.every((name) => new RegExp(`^export function ${name}\\(`, "m").test(own.content)), JSON.stringify(module.ciFiles().map((f) => f.path)));
    check("... et pas de fichier racine : elle lit chaque automatisme de son dossier (ciRoot, facultatif, rend null)", MANAGEMENT.optional.includes("ciRoot") && module.ciRoot() === null);
    // The organisation's automations (lot 7, 5f-3b): an optional verb, what a database module
    // declares checked before any automation is written with it, its arguments in the forge's words.
    const { databaseCi, commandWords } = contract;
    check("les automatismes de l'organisation : un verbe facultatif, que la forge en mémoire porte", MANAGEMENT.optional.includes("organisationAutomations") && typeof module.organisationAutomations === "function");
    const declared = databaseCi({ repoSecrets: ["BASE_KEY"], branchCopy: { script: "copie.mjs", args: ["--name", "dev-{branch}", "--exec", "--"] }, schemaGuard: { script: "garde.mjs", args: ["--run", "{run}"], destructive: 7 } });
    check("ce que déclare un module de base est relu avant d'être écrit dans un automatisme", declared.repoSecrets.join() === "BASE_KEY" && declared.branchCopy.script === "copie.mjs" && declared.schemaGuard.destructive === 7 && databaseCi(null) === null && databaseCi({}).branchCopy === null && databaseCi({}).schemaGuard === null, JSON.stringify(declared));
    const notOne = [
      { repoSecrets: ["base key"] },
      { branchCopy: { script: "../ailleurs.mjs", args: [] } },
      { branchCopy: { script: "copie.mjs", args: ["dev; rm -rf ."] } },
      { schemaGuard: { script: "garde.mjs", args: [], destructive: 1 } },
      { schemaGuard: { script: "garde.mjs", args: [] } },
    ];
    const refusedAll = notOne.every((d) => {
      try {
        databaseCi(d);
        return false;
      } catch (e) {
        return e?.code === EXIT.ERROR;
      }
    });
    check("... une déclaration qui n'en est pas une est refusée : un secret mal nommé, un script hors de son dossier, un argument qui n'est pas un mot, un garde-fou sans code de perte", refusedAll);
    const words = commandWords(["--name", "dev-{branch}", "--run", "{run}", "--"], { branch: "$SLUG", run: "${{ github.run_id }}" });
    check("les arguments d'une commande déclarée : remplis dans les mots de la forge, un mot qui porte une variable entre guillemets", JSON.stringify(words) === JSON.stringify(["--name", '"dev-$SLUG"', "--run", '"${{ github.run_id }}"', "--"]), JSON.stringify(words));
    let unfilled = null;
    try {
      commandWords(["{inconnu}"], {});
    } catch (e) {
      unfilled = e;
    }
    check("... un emplacement qu'aucun automatisme ne remplit est refusé", unfilled?.code === EXIT.ERROR, unfilled?.message);
    // Every script the harness pushes next to the forge's context imports it by that name, and no other.
    const importers = [];
    const walkScripts = (dir) => {
      for (const e of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
        const full = join(dir, e.name);
        if (e.isDirectory()) walkScripts(full);
        else if (e.name.endsWith(".mjs") && /ci-context|contexte/.test(readFileSync(full, "utf8")) && /["']\.\/[^"']*context[^"']*["']|sibling\(/.test(readFileSync(full, "utf8"))) importers.push(full);
      }
    };
    walkScripts(join(SCRIPTS, "host"));
    walkScripts(join(SCRIPTS, "clock", "providers"));
    const astray = importers.filter((f) => {
      const text = readFileSync(f, "utf8");
      const named = [...text.matchAll(/(?:from\s+["']\.\/|sibling\(["'])([^"']*context[^"']*)["']/g)].map((m) => m[1]);
      return named.length === 0 || named.some((n) => n !== CI_CONTEXT);
    });
    check("les scripts poussés à côté du contexte l'importent sous le nom du contrat, et aucun autre", importers.length >= 2 && astray.length === 0, astray.map((f) => f.slice(SCRIPTS.length)).join(", "));
  }

  console.log("\n── Le veilleur de l'horloge : les verbes du veilleur (lot 7, 5d) ──");
  {
    const { module, state, seed, seedWatch } = memoryForge({ me: "alice" });
    seed("acme/veilleur-horloge");
    const verbs = ["watchPath", "watchText", "readWatch", "watchAutomation", "watchRuns", "runWatch", "notifyMe", "secretsPage", "watchPage"];
    check("des verbes du veilleur, tous au contrat, et la forge en mémoire les porte tous", verbs.every((v) => MANAGEMENT.optional.includes(v) && typeof module[v] === "function"), verbs.filter((v) => typeof module[v] !== "function").join(", "));
    check("... ses deux pages : celle de ses passages, celle de ses secrets", /^https:\/\//.test(module.watchPage("acme/veilleur-horloge")) && module.watchPage("acme/veilleur-horloge") !== module.secretsPage("acme/veilleur-horloge"));
    check("ce qu'est le veilleur chez cette forge : son dépôt, son fichier, son horaire, son secret, qui il prévient", ["repository", "description", "file", "schedule", "secret", "notifies", "notificationsPage", "notificationsSetting", "writeRight"].every((k) => typeof module.meta.watch?.[k] === "string" && module.meta.watch[k]));
    const watched = { provider: "memoire-horloge", space: "espace", id: "horloge", everySeconds: 10800, notifies: "alice" };
    const text = module.watchText(watched);
    const read = module.readWatch(text);
    check("le texte d'un veilleur se relit, rien de deviné", read?.provider === "memoire-horloge" && read.space === "espace" && read.id === "horloge" && read.everySeconds === 10800 && read.notifies === "alice" && read.schedule === module.meta.watch.schedule, JSON.stringify(read));
    check("... une valeur qui ne passe pas lève, rien n'est écrit", (await threw(() => module.watchText({ ...watched, everySeconds: 60 })))?.code === EXIT.ERROR);
    check("pas de veilleur : null, après une lecture réussie", (await module.watchAutomation("acme/veilleur-horloge")) === null);
    seedWatch("acme/veilleur-horloge", { createdAt: "2026-10-01T00:00:00Z", runs: [{ at: "2026-10-09T08:00:00Z", ok: true }, { at: "2026-10-09T09:00:00Z", ok: false, by: "hand" }] });
    const auto = await module.watchAutomation("acme/veilleur-horloge");
    check("son automatisme tel que la forge le porte : son état, ses dates, son texte", auto?.state === "active" && auto.createdAt === "2026-10-01T00:00:00Z" && module.readWatch(auto.text)?.provider === "memoire-horloge");
    const runs = await module.watchRuns("acme/veilleur-horloge");
    const every = await module.watchRuns("acme/veilleur-horloge", { anyStart: true });
    check("ses passages planifiés seulement, sauf à demander aussi ceux lancés à la main", runs.length === 1 && every.length === 2);
    const started = await module.runWatch("acme/veilleur-horloge");
    check("un lancement à la main : CE passage, suivi jusqu'au bout", (await module.waitRun("acme/veilleur-horloge", started.id)).id === started.id);
    const told = await module.notifyMe("acme/veilleur-horloge");
    check("la forge prévient désormais cette identité, relu", told.awake === true);
    state.stuckAsleep = true;
    check("... un réveil qui ne prend pas : ce que la forge montre, le veilleur dort", (await module.notifyMe("acme/veilleur-horloge")).awake === false);
    state.stuckAsleep = false;
    state.readable = false;
    check("une lecture ratée lève, jamais une absence (règle 4)", (await threw(() => module.watchAutomation("acme/veilleur-horloge"))) !== null && (await threw(() => module.watchRuns("acme/veilleur-horloge"))) !== null);
    state.readable = true;
  }

  console.log("\n── L'export de la semaine d'une base, par le dépôt de son projet : les verbes de l'export (lot 7, étape 6) ──");
  {
    const { module, state, seed, seedExport } = memoryForge({ me: "alice" });
    seed("acme/site");
    const verbs = ["exportPath", "exportText", "readExport", "exportAutomation", "exportRuns", "runExport", "exportPage"];
    check("des verbes de l'export, tous au contrat, et la forge en mémoire les porte tous", verbs.every((v) => MANAGEMENT.optional.includes(v) && typeof module[v] === "function"), verbs.filter((v) => typeof module[v] !== "function").join(", "));
    const wanted = { schedule: "0 3 * * 1", timezone: "Europe/Paris", script: "db-export.mjs", env: ["DB_EXPORT_URL", "DB_EXPORT_S3_BUCKET"] };
    const text = module.exportText(wanted);
    check("le texte d'un export se relit, rien de deviné : son horaire, son fuseau, son script, ses secrets", JSON.stringify(module.readExport(text)) === JSON.stringify(wanted) && module.readExport("# autre chose\n") === null, JSON.stringify(module.readExport(text)));
    const refusals = [{ ...wanted, schedule: "chaque lundi" }, { ...wanted, timezone: "Paris; rm" }, { ...wanted, script: "../db-export.mjs" }, { ...wanted, env: [] }, { ...wanted, env: ["db_export_url"] }, { ...wanted, env: ["DB_EXPORT_URL", "$(x)"] }];
    const passed = [];
    for (const r of refusals) if ((await threw(() => module.exportText(r)))?.code !== EXIT.ERROR) passed.push(JSON.stringify(r));
    check("... une valeur qui ne passe pas lève, rien n'est écrit (un horaire, un fuseau, un script, des secrets)", passed.length === 0, passed.join(" | "));
    check("pas d'export : null, après une lecture réussie", (await module.exportAutomation("acme/site")) === null);
    seedExport("acme/site", { createdAt: "2026-10-05T03:00:00Z", runs: [{ at: "2026-10-12T03:00:00Z", ok: true }, { at: "2026-10-12T09:00:00Z", ok: false, by: "hand" }] });
    const auto = await module.exportAutomation("acme/site");
    check("son automatisme tel que la forge le porte : son état, ses dates, son texte", auto?.state === "active" && auto.createdAt === "2026-10-05T03:00:00Z" && module.readExport(auto.text)?.script === "db-export.mjs");
    const runs = await module.exportRuns("acme/site");
    const every = await module.exportRuns("acme/site", { anyStart: true });
    check("ses passages planifiés seulement, sauf à demander aussi ceux lancés à la main", runs.length === 1 && every.length === 2);
    const started = await module.runExport("acme/site");
    check("un lancement à la main : CE passage, suivi jusqu'au bout", (await module.waitRun("acme/site", started.id)).id === started.id);
    check("la page de ses passages n'est pas celle du veilleur", /^https:\/\//.test(module.exportPage("acme/site")) && module.exportPage("acme/site") !== module.watchPage("acme/site"));
    state.schedulesApart = true;
    seed("acme/autre");
    seedExport("acme/autre", { armed: false });
    check("chez une forge qui garde la planification à part : publié sans planification, « unarmed »", (await module.exportAutomation("acme/autre"))?.state === "unarmed");
    state.schedulesApart = false;
    state.readable = false;
    check("une lecture ratée lève, jamais une absence (règle 4)", (await threw(() => module.exportAutomation("acme/site"))) !== null && (await threw(() => module.exportRuns("acme/site"))) !== null);
    state.readable = true;
  }

  console.log("\n── Ce qui ne dépend d'aucun projet, et où la forge d'un dossier range ses automatismes (lot 7, 5e) ──");
  {
    const { resolveProvider } = await load("stack/resolve.mjs");
    const def = await facade.defaultForge();
    check("la forge par défaut : celle de la machine ou du harnais, jamais celle du dossier courant, son module demandé à rien", def.provider === resolveProvider("forge", { projectDir: null }).provider && typeof def.module.meta?.scheduler === "object" && typeof def.module.requirements === "function", def.provider);
    // Launched in a project whose manifest chose a forge this harness does not ship: the default
    // forge is still the harness's, the project of the folder is never read for it.
    const elsewhere = join(WORK, "projet-ailleurs");
    mkdirSync(join(elsewhere, ".hypervibe"), { recursive: true });
    writeFileSync(join(elsewhere, ".hypervibe", "stack.json"), JSON.stringify({ forge: "forge-inconnue" }));
    const here = process.cwd();
    let fromThere;
    try {
      process.chdir(elsewhere);
      fromThere = await facade.defaultForge().then((d) => d.provider, (e) => `refus : ${e.message}`);
    } finally {
      process.chdir(here);
    }
    check("... même lancée dans un projet qui en a choisi une autre : la forge par défaut ne lit jamais le projet du dossier", fromThere === def.provider, fromThere);
    const at = await facade.automationsOf(WORK);
    const layout = def.module.meta.ciLayout;
    check("où la forge d'un dossier range ses automatismes : lu dans son module, jamais écrit à la main (C17)", at.dir === join(WORK, layout.workflows) && at.production === join(WORK, layout.workflows, layout.files.production) && at.read === join(WORK, layout.workflows, layout.files.read), JSON.stringify(at));
    const { module: mem } = memoryForge();
    check("les dépôts que le harnais garde pour lui : ceux que nomme le module de CETTE forge (A10)", facade.harnessRepositories(mem).join() === mem.meta.watch.repository && facade.harnessRepositories({ meta: {} }).length === 0);
    check("... et la façade ne nomme plus de fournisseur pour un autre module", typeof facade.FORGE_PROVIDER === "undefined");
    const facadeSource = readFileSync(join(SCRIPTS, "forge", "forge.mjs"), "utf8");
    check("la façade ne nomme aucune forge et ne lit le fichier d'aucune : tout passe par le module ouvert (5e)", !/github|gitlab|run\.mjs/i.test(facadeSource) && ["CI_LAYOUT", "ForgeError", "SCHEDULER", "ready", "requirements", "secretNames", "setSecret", "signedInAccount", "appInstallationPage"].every((name) => facade[name] === undefined), /github|gitlab|run\.mjs/i.exec(facadeSource)?.[0]);
    // C17: the scripts that recognise a project of the organisation read where its forge keeps its
    // automations; none writes a forge's folder by hand (comments aside).
    const C17 = ["check-deps.mjs", "session-sync-check.mjs", "bootstrap-init.mjs"].map((f) => join(SCRIPTS, f)).filter((f) => existsSync(f) && /organisationProject|isEnterpriseProject|findProjectRepo/.test(readFileSync(f, "utf8")));
    const code = (f) => readFileSync(f, "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join("\n");
    const written = C17.filter((f) => /\.github|deploy\.yml|pull-env\.yml|PROD_ALLOWLIST/.test(code(f)) || !/automationsOf\(/.test(code(f)));
    check("les scripts qui reconnaissent un projet de l'organisation lisent où sa forge range ses automatismes, sans dossier de forge écrit à la main (C17)", written.length === 0, written.map((f) => f.slice(SCRIPTS.length)).join(", "));
  }

  console.log("\n── La façade ouvre le module, avec l'identité du harnais (règle 3) ──");
  {
    const { module, state, seed } = memoryForge({ me: "alice" });
    const st = await facade.openForge({ projectDir: WORK, module, credential: () => null });
    check("le module ouvert est celui qu'on lui donne", st.module === module && st.provider === "memoire");
    check("... configuré, avec son identité", state.configured?.identity === "injected" && typeof state.configured?.credential === "function");
    seed("acme/site");

    console.log("\n── « Absent » seulement après une lecture réussie (règle 4) ──");
    const absent = await threw(() => module.repository("acme/inconnu"));
    check("un dépôt qui n'existe pas : 4", absent?.code === EXIT.NOT_FOUND, absent?.message);
    state.readable = false;
    const unknown = await threw(() => module.repository("acme/site"));
    check("une lecture ratée n'est jamais une absence", unknown && unknown.code !== EXIT.NOT_FOUND, unknown?.message);
    const cmp = await threw(() => module.compareBranches("acme/site", "principale", "principale"));
    check("... une comparaison ratée non plus (jamais « rien d'avance »)", cmp && cmp.code !== EXIT.NOT_FOUND);
    check("... et une liste de publication illisible ne change rien", (await threw(() => module.revokePublish("acme/site", "bob"))) !== null);
    state.readable = true;

    console.log("\n── Rien n'est deviné : la branche principale se lit (règle 5) ──");
    const repo = await module.repository("acme/site");
    check("la branche principale est celle que dit la forge, pas « main »", repo.defaultBranch === "principale");
    check("... et l'adresse de poussée aussi, jamais composée", typeof repo.remote === "string" && parseRemote(repo.remote)?.path === "acme/site");
    const empty = await module.createRepository({ owner: "acme", name: "vide", empty: true });
    check("un dépôt vide n'a aucune branche avant la première poussée", empty.created === true && (await module.branch("acme/vide", empty.repo.defaultBranch)) === null);

    console.log("\n── Le travail n'est jamais perdu (règle 7) ──");
    await module.createBranch("acme/site", workBranch("bob"), { from: repo.defaultBranch });
    module.commit("acme/site", workBranch("bob"));
    const refused = await threw(() => module.deleteBranch("acme/site", workBranch("bob")));
    check("une branche en avance ne se supprime pas sans être gardée", refused !== null, refused?.message);
    const at = (await module.branch("acme/site", workBranch("bob"))).sha;
    await module.tag("acme/site", "garde/bob", at);
    check("... gardée sous une étiquette relue, elle se supprime", (await module.deleteBranch("acme/site", workBranch("bob"), { keptAs: "garde/bob" })).deleted === true);
    state.lostWrites = true;
    check("une étiquette acceptée mais jamais relue : le travail n'est pas dit gardé", (await threw(() => module.tag("acme/site", "garde/perdue", at))) !== null);
    state.lostWrites = false;

    console.log("\n── CE passage, suivi jusqu'au bout (règle 6) ──");
    const run = await module.runAutomation("acme/site", "tache.yml");
    check("un automatisme lancé rend son identifiant", typeof run.id === "string" && run.id.length > 0);
    check("... et c'est CE passage qu'on attend", (await module.waitRun("acme/site", run.id)).id === run.id);
    state.conclusion = "failure";
    state.reason = "étape refusée";
    state.lostWrites = true;
    const hidden = await module.rerun("acme/site", run.id);
    const notYet = await module.waitRun("acme/site", run.id, { attempt: hidden.attempt });
    check("une relance pas encore visible : le suivi de SA tentative ne rend jamais la fin de celle qu'elle remplace", hidden.attempt === 2 && notYet.state === "timeout", JSON.stringify(notYet));
    state.lostWrites = false;
    const again = await module.rerun("acme/site", run.id);
    check("une relance vise CE passage, jamais « le dernier »", again.id === run.id);
    const ended = await module.waitRun("acme/site", run.id, { attempt: again.attempt });
    check("... et un échec dit sa raison", ended.state === "failed" && ended.reason === "étape refusée");
    state.conclusion = "success";
    state.reason = null;
    check("un déploiement s'attend par son commit, jamais sans", (await threw(() => module.waitDeployment("acme/site", {}))) !== null);
    await module.createBranch("acme/site", "travail", { from: repo.defaultBranch });
    module.commit("acme/site", "travail");
    const mr = await module.openMergeRequest("acme/site", { head: "travail", base: repo.defaultBranch, title: "essai" });
    const merged = await module.mergeMergeRequest("acme/site", mr.id);
    check("une fusion rend son commit, et c'est le déploiement de CE commit qui se suit", (await module.waitDeployment("acme/site", { sha: merged.sha })).sha === merged.sha);

    console.log("\n── Publier, et la liste de ceux qui le peuvent (règles 8 et 9) ──");
    check("donner le droit le relit", (await module.grantPublish("acme/site", "bob")).publishers.includes("bob"));
    check("... la liste est la variable que lit le verrou", (await module.readVariable("acme/site", PUBLISH_LIST)).value === "bob");
    check("le retirer le relit", !(await module.revokePublish("acme/site", "bob")).publishers.includes("bob"));
    check("qui ne peut pas le lire n'est pas dit autorisé", (await module.mayPublish("acme/site", { login: "carol" })).may === false);

    console.log("\n── Un accès changé est relu (règle 9) ──");
    await module.addCollaborator("acme/site", "dave");
    check("une invitation en attente se voit dans la liste", (await module.collaborators("acme/site")).some((c) => c.login === "dave" && c.pending));
    check("retirer annule l'invitation, et n'est dit qu'une fois relu", (await module.removeCollaborator("acme/site", "dave")).state === "removed" && !(await module.collaborators("acme/site")).some((c) => c.login === "dave"));
    await module.addCollaborator("acme/site", "erin");
    state.lostWrites = true;
    check("un retrait que la forge ne montre pas n'est jamais dit fait", (await threw(() => module.removeCollaborator("acme/site", "erin"))) !== null);
    state.lostWrites = false;

    console.log("\n── Un automatisme retouché n'est jamais remplacé (règle 10) ──");
    const path = ".forge/automations/deploy.yml";
    check("écrit avec la marque", (await module.writeAutomation("acme/site", path, facade.markShipped("on: push\n"))).written === true);
    check("... une copie intacte se remplace", (await module.writeAutomation("acme/site", path, facade.markShipped("on: push\njobs: {}\n"))).written === true);
    const file = await module.readFile("acme/site", path);
    await module.putFile("acme/site", path, `${file.content}# retouché à la main\n`, { sha: file.sha });
    check("... une copie retouchée reste celle de la personne", (await module.writeAutomation("acme/site", path, facade.markShipped("on: push\n"))).kept === "edited");
    // A copy written before the mark existed: untouched when it is one of the versions the harness
    // shipped then (its digest listed), edited otherwise (lot 7, 4b).
    const legacyPath = ".forge/automations/preview.yml";
    const shippedBefore = "on: push\n# une version publiée avant la marque\n";
    await module.putFile("acme/site", legacyPath, shippedBefore, {});
    const listed = { before: [contract.shippedDigest(shippedBefore)] };
    check("une copie sans marque d'une version publiée avant elle : reconnue intacte, et remplacée", (await module.writeAutomation("acme/site", legacyPath, facade.markShipped("on: push\n"), listed)).written === true);
    await module.putFile("acme/site", legacyPath, "on: push\n# écrite à la main\n", { sha: (await module.readFile("acme/site", legacyPath)).sha });
    check("... une copie sans marque qui n'en est aucune : gardée, et c'est dit", (await module.writeAutomation("acme/site", legacyPath, facade.markShipped("on: push\n"), listed)).kept === "edited");
    check("... sauf sur la parole de la personne, qui la fait remplacer", (await module.writeAutomation("acme/site", legacyPath, facade.markShipped("on: push\n"), { replace: true })).written === true);
    check("... et le même texte ne se réécrit pas", (await module.writeAutomation("acme/site", legacyPath, facade.markShipped("on: push\n"))).written === false);

    console.log("\n── Les passages en cours, avant de toucher aux clés d'un dépôt (règle 4) ──");
    const going = await module.runAutomation("acme/site", "deploy");
    state.runs.get(going.id).status = "in_progress";
    check("un passage en cours se voit", (await module.runsInProgress("acme/site")).some((x) => x.id === going.id));
    state.runs.get(going.id).status = "completed";
    check("... fini, il ne se voit plus", !(await module.runsInProgress("acme/site")).some((x) => x.id === going.id));
    state.readable = false;
    check("une liste illisible n'est jamais « aucun passage »", (await threw(() => module.runsInProgress("acme/site"))) !== null);
    state.readable = true;

    console.log("\n── Ce que le tableau de bord montre d'un projet (4c) ──");
    const tip = module.commit("acme/site", repo.defaultBranch, { login: "bob", message: "Le travail de Bob" });
    module.commit("acme/site", repo.defaultBranch, { author: "Quelqu'un sans compte", message: "Sans compte" });
    const log = await module.commits("acme/site", { ref: repo.defaultBranch, limit: 2 });
    check("les derniers commits d'une branche, le plus récent d'abord", log.length === 2 && log[0].message === "Sans compte" && log[1].sha === tip, JSON.stringify(log));
    check("... le compte que la forge rattache, et aucun deviné d'un nom écrit (règle 5)", log[1].login === "bob" && log[0].login === null && log[0].author === "Quelqu'un sans compte");
    check("... une branche inconnue est absente (4)", (await threw(() => module.commits("acme/site", { ref: "nulle-part" })))?.code === EXIT.NOT_FOUND);
    check("les branches, chacune avec son dernier commit", (await module.branches("acme/site")).some((x) => x.name === repo.defaultBranch && x.sha === (log[0]?.sha ?? "")));
    await module.createBranch("acme/site", "proposition", { from: repo.defaultBranch });
    module.commit("acme/site", "proposition");
    await module.openMergeRequest("acme/site", { head: "proposition", base: repo.defaultBranch, title: "Une proposition" });
    const open = await module.mergeRequests("acme/site", { base: repo.defaultBranch });
    check("les demandes ouvertes, avec leur titre et leur auteur ; une demande fusionnée n'y est plus", open.length === 1 && open[0].title === "Une proposition" && open[0].author === "alice" && open[0].head === "proposition", JSON.stringify(open));
    const shipped = await module.lastDeployment("acme/site");
    check("la dernière mise en ligne depuis la branche principale, son commit et son état", shipped.automation !== null && shipped.last?.sha === merged.sha && shipped.last.state === "success", JSON.stringify(shipped));
    seed("acme/nu");
    check("un dépôt sans mise en ligne : « pas configuré »", JSON.stringify(await module.lastDeployment("acme/nu")) === JSON.stringify({ automation: null, last: null }));
    state.readable = false;
    const blind = await Promise.all([module.branches("acme/site"), module.commits("acme/site", { ref: repo.defaultBranch }), module.mergeRequests("acme/site"), module.lastDeployment("acme/site")].map((p) => p.then(() => null, (e) => e)));
    check("chacune de ces lectures, ratée, lève : jamais une liste vide ni « jamais publié » (règle 4)", blind.every((e) => e && e.code !== EXIT.NOT_FOUND), blind.map((e) => e?.code).join(","));
    state.readable = true;

    console.log("\n── Les gens de l'organisation : une invitation compte (règle 9) ──");
    const invited = await module.inviteMember("acme", { email: "dora@example.org" });
    const people = await module.members("acme");
    check("une invitation se relit en attente, avec son identifiant", people.some((m) => m.pending && m.email === "dora@example.org" && m.invitation === invited.id), JSON.stringify(people));
    check("... annulée, elle n'y est plus", (await module.cancelInvitation("acme", invited.id)).canceled && !(await module.members("acme")).some((m) => m.pending));
    state.lostWrites = true;
    check("un départ, un rôle ou une invitation que la forge ne montre pas ne sont jamais dits faits", [await threw(() => module.removeMember("acme", "alice")), await threw(() => module.inviteMember("acme", { login: "erin" }))].every(Boolean) && state.members.has("alice"));
    state.lostWrites = false;

    console.log("\n── Une valeur ne circule jamais en clair (règle 2) ──");
    check("une valeur vide est refusée avant toute écriture", (await threw(() => module.setSecret("acme/site", "CLE", "  "))) !== null);
    await module.setSecret("acme/site", "CLE", "valeur-de-recette");
    const names = await module.secretNames("acme/site");
    check("la liste des secrets ne rend que des noms", names.has("CLE") && ![...names].some((n) => n.includes("valeur")));
    check("... et rien n'a gardé la valeur dans le journal des gestes", !JSON.stringify(state.calls).includes("valeur-de-recette"));

    console.log("\n── Un verbe que le fournisseur ne sait pas faire dit sa procédure ──");
    const u = await threw(() => module.unsupportedCall("artifact"));
    check("code 6, avec la procédure", u?.code === EXIT.UNSUPPORTED && typeof u?.procedure === "string" && u.procedure.length > 0);
  }

  console.log("\n── La façade lit le dépôt d'un dossier (défaut 13 : un point dans le nom) ──");
  {
    const dir = join(WORK, "projet");
    spawnSync("git", ["init", "-q", dir], { windowsHide: true });
    spawnSync("git", ["remote", "add", "origin", "git@forge.example:acme/maison-lumen.fr.git"], { cwd: dir, windowsHide: true });
    const r = facade.remoteOf(dir);
    check("remoteOf lit le nom entier", r?.name === "maison-lumen.fr" && r?.owner === "acme" && r?.host === "forge.example", JSON.stringify(r));
    check("... et son chemin entier (le second lecteur, qui s'arrêtait au point, n'existe plus)", r?.path === "acme/maison-lumen.fr" && typeof facade.repositoryOf === "undefined");
    const none = join(WORK, "sans-origine");
    spawnSync("git", ["init", "-q", none], { windowsHide: true });
    check("un dossier sans origine ne pousse vers aucun dépôt", facade.remoteOf(none) === null);

    // No other analysis of an address left in the harness's scripts: the ones lot 7 replaced all
    // stopped at a dot (a class of characters that excludes the slash and the dot), and one copied
    // back would bring the defect back unseen.
    const left = [];
    const walk = (d) => {
      for (const n of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, n.name);
        if (n.isDirectory()) {
          if (n.name !== "tests" && n.name !== "node_modules") walk(p);
        } else if (n.name.endsWith(".mjs") && /\[\^\/\.(?:\\s)?\]/.test(readFileSync(p, "utf8"))) left.push(p.slice(SCRIPTS.length + 1));
      }
    };
    walk(SCRIPTS);
    check("aucune autre analyse de l'adresse ne subsiste dans les scripts", left.length === 0, left.join(", "));
  }

  console.log("\n── Un dossier comparé à un projet : ce qu'il déclare ET où il pousse ──");
  {
    const at = (origin) => {
      const d = mkdtempSync(join(WORK, "compare-"));
      spawnSync("git", ["init", "-q", d], { windowsHide: true });
      spawnSync("git", ["remote", "add", "origin", origin], { cwd: d, windowsHide: true });
      return d;
    };
    const acme = at("https://forge.memoire/acme/site.git");
    const bob = at("git@forge.memoire:bob/site.git");
    // A person's harness (no organisation's account), then an organisation's.
    for (const account of [null, "acme"]) {
      const { module, seed } = memoryForge({ account });
      seed("acme/site");
      seed("bob/site");
      const ask = (dir, ...args) => facade.runCli(["repository", ...args, "--project-dir", dir], { module, credential: () => null });
      const who = account ? "dans une organisation" : "pour une personne";
      let r = await ask(acme, "--same-as", "git@forge.memoire:ACME/site");
      check(`${who} : la même adresse, quelle qu'en soit la forme`, r.code === 0 && r.out.sameAs === true, JSON.stringify(r.out));
      r = await ask(bob, "--same-as", "https://forge.memoire/acme/site.git");
      check(`${who} : un autre dépôt n'est pas lui, et la réponse dit où pousse le dossier`, r.code === 0 && r.out.sameAs === false && r.out.pushesTo === "forge.memoire/bob/site", JSON.stringify(r.out));
      r = await ask(acme, "--named", "SITE");
      check(`${who} : un projet connu par son seul nom, celui du dépôt du dossier`, r.code === 0 && r.out.named === true, JSON.stringify(r.out));
      r = await ask(bob, "--named", "site");
      check(account ? "... hors de l'espace de l'organisation, le même nom n'est pas lui (règle 12)" : "... quel que soit son propriétaire", r.code === 0 && r.out.named === !account, JSON.stringify(r.out));
    }
  }

  console.log("\n── Un projet entré dans une organisation : son manifeste nomme encore le dépôt d'avant (revue finale 5.2) ──");
  {
    // The folder of a project made with a person's edition, then transferred into the organisation:
    // its manifest still declares alice/site (/bootstrap wrote it), it pushes to acme/site, and the
    // forge still answers the former name, under the new one (a redirect).
    const at = (origin) => {
      const d = mkdtempSync(join(WORK, "adopte-"));
      spawnSync("git", ["init", "-q", d], { windowsHide: true });
      spawnSync("git", ["remote", "add", "origin", origin], { cwd: d, windowsHide: true });
      mkdirSync(join(d, ".hypervibe"), { recursive: true });
      writeFileSync(join(d, ".hypervibe", "resources.json"), JSON.stringify({ version: 1, resources: [{ kind: "repository", name: "alice/site", provider: "memoire" }] }));
      return d;
    };
    for (const account of [null, "acme"]) {
      const { module, state, seed } = memoryForge({ me: "alice", account });
      seed("alice/site");
      await module.transferRepository("alice/site", { to: "acme" });
      seed("bob/autre");
      const moved = at("https://forge.memoire/acme/site.git");
      const elsewhere = at("https://forge.memoire/bob/autre.git");
      const ask = (dir, ...args) => facade.runCli([...args, "--project-dir", dir], { module, credential: () => null });
      const who = account ? "dans une organisation" : "pour une personne";
      let r = await ask(moved, "repository", "--same-as", "https://forge.memoire/acme/site.git");
      check(`${who} : le dossier qui pousse vers le dépôt sous son nouveau nom est ce projet, son manifeste nommant encore l'ancien (le nom que donne la forge)`, r.code === 0 && r.out.sameAs === true && r.out.repo === "acme/site", JSON.stringify(r.out));
      r = await ask(moved, "repository", "--named", "site");
      check(`${who} : ... et il est connu par son seul nom`, r.code === 0 && r.out.named === true, JSON.stringify(r.out));
      r = await ask(elsewhere, "repository", "--same-as", "https://forge.memoire/acme/site.git");
      check(`${who} : un dossier qui pousse vers un dépôt sans lien reste refusé, quel que soit son manifeste`, r.code === 0 && r.out.sameAs === false && r.out.pushesTo === "forge.memoire/bob/autre", JSON.stringify(r.out));
      r = await ask(moved, "create-branch", "--name", "collab/bob");
      check(`${who} : une branche se crée dans le dépôt, sous le nom que donne la forge`, r.code === 0 && r.out.created === true && state.repos.get("acme/site").branches.has("collab/bob"), JSON.stringify(r.out));
      module.commit("acme/site", "collab/bob", { login: "bob", message: "le travail de Bob" });
      state.calls.length = 0;
      r = await ask(moved, "merge-request", "--head", "collab/bob", "--title", "Le travail de Bob");
      const opened = r.out;
      r = await ask(moved, "merge-request", "--head", "collab/bob");
      const found = r.out;
      r = await ask(moved, "merge", "--head", "collab/bob");
      const onRequests = state.calls.filter((c) => ["findMergeRequest", "openMergeRequest", "mergeMergeRequest"].includes(c[0]));
      check(`${who} : la demande d'une branche ouverte, retrouvée puis fusionnée sous le nom que donne la forge, jamais sous celui de l'ancien propriétaire`, opened.created === true && found.created === false && found.id === opened.id && r.code === 0 && r.out.id === opened.id && onRequests.length >= 3 && onRequests.every((c) => c[1] === "acme/site"), JSON.stringify({ opened, found, merged: r.out, onRequests }));
      state.calls.length = 0;
      r = await ask(moved, "secrets");
      check(`${who} : les autres gestes du dossier aussi, sous le nom que donne la forge`, r.code === 0 && r.out.repo === "acme/site" && state.calls.some((c) => c[0] === "secretNames" && c[1] === "acme/site"), JSON.stringify(r.out));
    }
  }

  console.log("\n── Le chemin d'un dépôt, son propriétaire pouvant être un sous-groupe (revue finale 5.3) ──");
  {
    const ownerOk = ["acme", "acme/equipe", "acme/equipe/front"].every((p) => facade.isOwnerPath(p));
    const ownerKo = ["", "acme//equipe", "acme/", "/acme", "-acme", "acme/eq uipe"].every((p) => !facade.isOwnerPath(p));
    check("un propriétaire : un compte, ou un chemin de groupes ; jamais un segment vide ni qui n'est pas un nom", ownerOk && ownerKo);
    const repoOk = ["acme/site", "acme/equipe/site", "acme/maison-lumen.fr"].every((p) => facade.isRepositoryPath(p));
    const repoKo = ["site", "acme/", "acme//site", "acme/equipe/..", "acme/-x/site", "acme/si te"].every((p) => !facade.isRepositoryPath(p));
    check("un dépôt nommé en entier : son propriétaire, puis son nom, un point gardé ; jamais un nom seul ni un segment vide", repoOk && repoKo);
  }

  console.log("\n── La barrière : dite posée par le harnais seulement si un geste l'appelle (revue finale 5.4) ──");
  {
    // protectBranch has no caller: a sheet or a module that says the harness sets or tightens the
    // barrier is admitted only once a command of the facade calls it.
    const calledByFacade = /\.protectBranch\(/.test(readFileSync(join(SCRIPTS, "forge", "forge.mjs"), "utf8"));
    const claimsTheGesture = /sets it itself only with the person's word|harness reserves the default branch|the facade asks it|makes it when it is missing, tightens it/i;
    const claims = shipped.flatMap((p) => ["SETUP.md", "index.mjs"].filter((f) => existsSync(join(providersDir, p, f)) && claimsTheGesture.test(readFileSync(join(providersDir, p, f), "utf8"))).map((f) => `${p}/${f}`));
    check("aucune fiche ni aucun module ne dit le harnais poser ou resserrer la barrière tant qu'aucun geste de la façade n'appelle protectBranch", calledByFacade || claims.length === 0, claims.join(", "));
    const silent = shipped.filter((p) => existsSync(join(providersDir, p, "SETUP.md")) && !/The harness does not set this rule/.test(readFileSync(join(providersDir, p, "SETUP.md"), "utf8")));
    check("... et chaque fiche dit que la personne la pose elle-même, et où", calledByFacade || silent.length === 0, silent.join(", "));
  }

  console.log("\n── La ligne de commande : un projet nommé, ses branches, les gens de l'organisation (4c) ──");
  for (const account of [null, "acme"]) {
    const { module, state, seed } = memoryForge({ me: "robot", account });
    seed("acme/site");
    const cli = (...args) => facade.runCli([...args, "--project-dir", WORK], { module, credential: () => null });
    if (!account) {
      let r = await cli("repository", "--repo", "site");
      check("pour une personne, un projet ne se nomme pas : il se désigne par son dossier (règle 1)", r.code === EXIT.ERROR && /--project-dir/.test(r.out.error ?? ""), JSON.stringify(r.out));
      r = await cli("members");
      check("... et elle n'a pas de gens d'une organisation (règle 12)", r.code === EXIT.ERROR && /organisation/.test(r.out.error ?? ""), JSON.stringify(r.out));
      continue;
    }
    let r = await cli("repository", "--repo", "site");
    check("dans une organisation, un projet se nomme : celui de ce nom dans son espace (règle 12)", r.code === 0 && r.out.repo === "acme/site" && r.out.defaultBranch === "principale" && r.out.foundVia === "organisation", JSON.stringify(r.out));
    r = await cli("repository", "--repo", "..");
    check("... un nom qui n'en est pas un est refusé", r.code === EXIT.ERROR);
    r = await cli("repository", "--repo", "site", "--named", "site");
    check("... et --repo ne se mêle pas à la comparaison d'un dossier", r.code === EXIT.ERROR);

    r = await cli("create-branch", "--repo", "site", "--name", "collab/bob");
    check("une branche part de la branche principale lue (règle 5)", r.code === 0 && r.out.created === true && r.out.from === "principale", JSON.stringify(r.out));
    module.commit("acme/site", "collab/bob", { login: "bob", message: "le travail de Bob" });
    r = await cli("delete-branch", "--repo", "site", "--name", "collab/bob");
    check("une branche en avance ne part pas sans étiquette, et rien n'est supprimé (règle 7)", r.code === EXIT.ERROR && /--keep-as/.test(r.out.error ?? "") && state.repos.get("acme/site").branches.has("collab/bob"), JSON.stringify(r.out));
    r = await cli("delete-branch", "--repo", "site", "--name", "collab/bob", "--keep-as", "legacy/bob");
    check("... gardée sous une étiquette posée et relue, elle part", r.code === 0 && r.out.deleted === true && r.out.kept === "legacy/bob" && state.repos.get("acme/site").tags.get("legacy/bob") === r.out.sha && !state.repos.get("acme/site").branches.has("collab/bob"), JSON.stringify(r.out));
    r = await cli("delete-branch", "--repo", "site", "--name", "collab/bob");
    check("... une branche déjà partie se dit partie, sans erreur", r.code === 0 && r.out.absent === true);
    r = await cli("delete-branch", "--repo", "site", "--name", "principale");
    check("la branche principale ne se supprime jamais", r.code === EXIT.ERROR && state.repos.get("acme/site").branches.has("principale"));

    await module.createBranch("acme/site", "proposition", { from: "principale" });
    module.commit("acme/site", "proposition");
    const mr = await module.openMergeRequest("acme/site", { head: "proposition", base: "principale", title: "Proposition" });
    r = await cli("merge-requests", "--repo", "site");
    check("les demandes ouvertes vers la branche principale", r.code === 0 && r.out.base === "principale" && r.out.requests.length === 1 && r.out.requests[0].title === "Proposition", JSON.stringify(r.out));
    r = await cli("merge", "--repo", "site", "--id", mr.id, "--head", "proposition");
    check("une demande se désigne par son numéro ou par sa branche, pas les deux", r.code === EXIT.ERROR);
    r = await cli("merge", "--repo", "site", "--id", "99");
    check("... un numéro qu'aucune demande ouverte ne porte : rien n'est fusionné (4)", r.code === EXIT.NOT_FOUND);
    r = await cli("merge", "--repo", "site", "--id", mr.id);
    check("... par son numéro, la fusion rend son commit (règle 6)", r.code === 0 && r.out.head === "proposition" && r.out.sha === state.repos.get("acme/site").branches.get("principale").at(-1), JSON.stringify(r.out));

    r = await cli("invite-member", "--login", "carla");
    check("une invitation partie est relue", r.code === 0 && r.out.state === "invited" && r.out.already === false, JSON.stringify(r.out));
    r = await cli("invite-member", "--login", "carla");
    check("... la même personne n'est pas invitée deux fois", r.code === 0 && r.out.already === true && state.invitations.length === 1);
    r = await cli("invite-member", "--login", "robot");
    check("... ni un membre", r.code === 0 && r.out.state === "member" && state.invitations.length === 1);
    r = await cli("invite-member", "--login", "carla", "--email", "carla@example.org");
    check("... et une personne se désigne par son compte ou par son adresse, pas les deux", r.code === EXIT.ERROR);
    state.emails = { "robot@example.org": "robot" };
    r = await cli("invite-member", "--email", "Robot@example.org");
    check("... ni un membre désigné par son adresse, que la liste des membres ne porte pas : « déjà là », jamais un échec (revue finale 5.7)", r.code === 0 && r.out.state === "member" && r.out.already === true && state.invitations.length === 1, JSON.stringify(r.out));
    delete state.emails;
    r = await cli("members");
    check("les membres, et les invitations en attente à part", r.code === 0 && r.out.owner === "acme" && r.out.members.some((m) => m.login === "robot" && m.role === "admin") && r.out.invitations.some((i) => i.login === "carla" && i.id), JSON.stringify(r.out));
    r = await cli("remove-member", "--login", "carla");
    check("une personne seulement invitée ne se retire pas : c'est son invitation qui s'annule (4)", r.code === EXIT.NOT_FOUND && /invitation/.test(r.out.error ?? ""), JSON.stringify(r.out));
    r = await cli("remove-member", "--login", "robot");
    check("le compte avec lequel agit la clé ne se retire jamais", r.code === EXIT.ERROR && state.members.has("robot"));
    state.members.set("dave", "member");
    r = await cli("member-role", "--login", "dave", "--role", "admin");
    check("un rôle donné est relu", r.code === 0 && r.out.changed === true && state.members.get("dave") === "admin", JSON.stringify(r.out));
    r = await cli("member-role", "--login", "robot", "--role", "member");
    check("le compte de la clé reste administrateur", r.code === EXIT.ERROR && state.members.get("robot") === "admin");
    r = await cli("member-role", "--login", "dave", "--role", "member");
    check("... un autre administrateur redevient membre", r.code === 0 && state.members.get("dave") === "member");
    state.me = "zed";
    r = await cli("member-role", "--login", "robot", "--role", "member");
    check("le dernier administrateur ne redevient jamais membre", r.code === EXIT.ERROR && /last administrator/.test(r.out.error ?? "") && state.members.get("robot") === "admin", JSON.stringify(r.out));
    r = await cli("remove-member", "--login", "dave");
    check("un départ, relu", r.code === 0 && r.out.removed === true && !state.members.has("dave"), JSON.stringify(r.out));

    // The repository the harness keeps for itself is the one THIS forge names (meta.watch).
    seed(`acme/${memoryForge().module.meta.watch.repository}`);
    seed("acme/vieux-projet").archived = true;
    r = await cli("repositories");
    check("les projets de l'organisation, toutes les pages, sans le dépôt du veilleur (tel que le nomme sa forge) ni un dépôt archivé (A10)", r.code === 0 && r.out.owner === "acme" && r.out.repositories.map((x) => x.name).join(",") === "site" && r.out.repositories[0].defaultBranch === "principale", JSON.stringify(r.out));
    state.readable = false;
    r = await cli("repositories");
    check("... une liste illisible est une erreur, jamais « aucun projet » (règle 4)", r.code !== 0 && !r.out.repositories);
    state.readable = true;

    // A21: an archived repository loses its secrets first (they would stay valid where issued).
    const kept = seed("acme/ancien", { secrets: { HOST_TOKEN: "x", TRANSPORT_PRIVATE_KEY: "y" } });
    // A removal the forge accepts and never applies: the read-back alone stops the archive.
    const deaf = { ...module, deleteSecret: async () => {} };
    r = await facade.runCli(["archive", "--repo", "ancien", "--project-dir", WORK], { module: deaf, credential: () => null });
    check("un secret qui reste listé arrête l'archivage : rien n'est dit archivé", r.code === EXIT.ERROR && /still on/.test(r.out.error ?? "") && kept.archived === false && kept.secrets.size === 2, JSON.stringify(r.out));
    r = await cli("archive", "--repo", "ancien");
    check("archiver retire d'abord les secrets du dépôt, relus partis, puis archive, relu", r.code === 0 && r.out.archived === true && JSON.stringify(r.out.removedSecrets) === '["HOST_TOKEN","TRANSPORT_PRIVATE_KEY"]' && kept.secrets.size === 0 && kept.archived === true, JSON.stringify(r.out));
    r = await cli("archive", "--repo", "ancien");
    check("... un dépôt déjà archivé : dit, rien de plus", r.code === 0 && r.out.already === true);

    // 4d-5: what runs by itself in a repository nobody pushes to any more is paused first, each
    // pause read back, and named for a reactivation.
    const timed = seed("acme/planifie", { secrets: { CRON_SECRET: "z" } });
    const flow = (name, content, on = true) => {
      timed.files.set(`.forge/automations/${name}`, { content, sha: `s-${name}` });
      timed.automations.set(name, on);
    };
    flow("rapport", "schedule: 0 8 * * *\n");
    flow("nuit", "schedule: 0 2 * * *\n", false);
    flow("deploy", "on: push\n");
    state.failOn = "scheduledAutomations";
    r = await cli("archive", "--repo", "planifie");
    check("une liste des automatismes illisible arrête l'archivage, avant le moindre secret retiré (règle 4)", r.code !== 0 && timed.archived === false && timed.secrets.size === 1 && timed.automations.get("rapport") === true, JSON.stringify(r.out));
    state.failOn = null;
    // A pause the forge accepts and never applies: the read-back alone stops the archive.
    const stuck = { ...module, setAutomationEnabled: async () => ({ enabled: true }) };
    r = await facade.runCli(["archive", "--repo", "planifie", "--project-dir", WORK], { module: stuck, credential: () => null });
    check("une pause que la forge ne montre pas arrête l'archivage : aucun secret retiré, rien n'est dit archivé", r.code === EXIT.ERROR && /still runs/.test(r.out.error ?? "") && timed.archived === false && timed.secrets.size === 1, JSON.stringify(r.out));
    const before = state.calls.length;
    r = await cli("archive", "--repo", "planifie");
    const order = state.calls.slice(before).map((c) => c[0]).filter((v) => ["setAutomationEnabled", "deleteSecret", "archiveRepository"].includes(v));
    check(
      "archiver met d'abord en pause les automatismes qui tournent seuls, relus, et les nomme ; ceux qui ne tournent que sur un envoi restent",
      r.code === 0 && r.out.archived === true && JSON.stringify(r.out.pausedAutomations) === '[".forge/automations/rapport"]' && timed.automations.get("rapport") === false && timed.automations.get("deploy") === true,
      JSON.stringify(r.out),
    );
    check("... la pause d'abord, puis les secrets, puis l'archivage", order.join(",") === "setAutomationEnabled,deleteSecret,archiveRepository", order.join(","));
    seed("acme/aveugle");
    const { scheduledAutomations: _cannot, ...unaware } = module;
    const blind = { ...unaware, meta: { ...module.meta, unsupported: { ...(module.meta.unsupported ?? {}), scheduledAutomations: "Pause them on the forge's page before archiving." } } };
    r = await facade.runCli(["archive", "--repo", "aveugle", "--project-dir", WORK], { module: blind, credential: () => null });
    check("une forge qui ne sait pas les lister le dit, avec sa procédure, jamais « aucun » (règle 4)", r.code === 0 && r.out.pausedAutomations === null && /forge's page/.test(r.out.automationsProcedure ?? ""), JSON.stringify(r.out));
    // 5f-3: a forge whose archive stops what runs on a schedule (GitLab's), and whose unarchive
    // resumes it, has nothing to pause first, and says so.
    const stopping = seed("acme/arrete", { secrets: { CRON_SECRET: "w" } });
    stopping.files.set(".forge/automations/rapport", { content: "schedule: 0 8 * * *\n", sha: "s-rapport" });
    stopping.automations.set("rapport", true);
    const stops = { ...module, meta: { ...module.meta, archiveStopsSchedules: true } };
    const asked = state.calls.length;
    r = await facade.runCli(["archive", "--repo", "arrete", "--project-dir", WORK], { module: stops, credential: () => null });
    const verbs = state.calls.slice(asked).map((c) => c[0]);
    check(
      "une forge dont l'archivage arrête ce qui tourne seul : rien n'est mis en pause d'abord, et c'est dit ; les secrets partent quand même",
      r.code === 0 && r.out.archived === true && JSON.stringify(r.out.pausedAutomations) === "[]" && r.out.schedulesStopped === "by-archive" && stopping.automations.get("rapport") === true && !verbs.includes("scheduledAutomations") && !verbs.includes("setAutomationEnabled") && stopping.secrets.size === 0 && stopping.archived === true,
      JSON.stringify({ out: r.out, verbs }),
    );
    seed("acme/ordinaire");
    r = await cli("archive", "--repo", "ordinaire");
    check("... une forge qui ne le fait pas ne le dit pas", r.code === 0 && r.out.archived === true && !r.out.already && !("schedulesStopped" in r.out), JSON.stringify(r.out));
  }

  // Rule 13, the second time of an organisation's project's deletion (amendment of 30/11/2026; the
  // verb, decision of the author of 01/12/2026): ONE repository of the organisation's space, archived
  // first, designated by the full name the forge gave it, its name repeated, the right read first.
  console.log("\n── La suppression d'un dépôt d'organisation au second temps (règle 13, 01/12/2026) ──");
  for (const account of [null, "acme"]) {
    const { module, state, seed } = memoryForge({ me: "robot", account });
    seed("acme/vitrine");
    const cli = (...args) => facade.runCli([...args, "--project-dir", WORK], { module, credential: () => null });
    const asked = () => state.calls.filter((c) => c[0] === "deleteRepository");
    if (!account) {
      const r = await cli("delete-repository", "--repo", "acme/vitrine", "--confirm", "vitrine");
      check("pour une personne, delete-repository est refusé : son dépôt se supprime par /delete-project, d'après son manifeste", r.code === EXIT.ERROR && /organisation/.test(r.out.error ?? "") && asked().length === 0 && state.repos.has("acme/vitrine"), JSON.stringify(r.out));
      continue;
    }
    let r = await cli("delete-repository", "--repo", "vitrine", "--confirm", "vitrine");
    check("dans une organisation : un nom seul est refusé (le nom entier que la forge a donné, jamais composé)", r.code === EXIT.ERROR && /full name/.test(r.out.error ?? "") && asked().length === 0, JSON.stringify(r.out));
    r = await cli("delete-repository", "--repo", "acme/vitrine");
    const r2 = await cli("delete-repository", "--repo", "acme/vitrine", "--confirm", "autre");
    check("... sans son nom répété, ou un autre : refusé", r.code === EXIT.ERROR && r2.code === EXIT.ERROR && /--confirm vitrine/.test(r.out.error ?? "") && asked().length === 0);
    seed("bob/vitrine");
    r = await cli("delete-repository", "--repo", "bob/vitrine", "--confirm", "vitrine");
    check("... un dépôt hors de l'espace de l'organisation : refusé", r.code === EXIT.ERROR && /organisation's own space/.test(r.out.error ?? "") && asked().length === 0, JSON.stringify(r.out));
    r = await cli("delete-repository", "--repo", "acme/vitrine", "--confirm", "vitrine");
    check("... un dépôt qui n'est pas archivé : refusé (le premier temps archive)", r.code === EXIT.ERROR && /not archived/.test(r.out.error ?? "") && asked().length === 0 && state.repos.has("acme/vitrine"), JSON.stringify(r.out));
    r = await cli("delete-repository", "--repo", "acme/absent", "--confirm", "absent");
    check("... un dépôt absent : dit absent (4), rien demandé", r.code === EXIT.NOT_FOUND && asked().length === 0, JSON.stringify(r.out));
    await cli("archive", "--repo", "vitrine");
    state.deletionRight = { ok: false, account: "robot", reason: "the key may not delete repositories", remedy: "give the key the right to delete repositories", command: "outil auth refresh -s delete_repo", giveBack: "outil auth refresh -r delete_repo" };
    r = await cli("delete-repository", "--repo", "acme/vitrine", "--confirm", "vitrine");
    check("... sans le droit : rien n'est demandé à la forge, le droit dit (ce qui le donne, la commande, et celle qui le reprend), jamais donné à la place de l'administrateur", r.code === EXIT.ERROR && r.out.right?.ok === false && /delete_repo/.test(r.out.right?.command ?? "") && asked().length === 0 && state.repos.has("acme/vitrine"), JSON.stringify(r.out));
    state.deletionRight = { ok: true, account: "robot", giveBack: "outil auth refresh -r delete_repo" };
    r = await cli("delete-repository", "--repo", "acme/vitrine", "--confirm", "vitrine");
    check("... archivé, nommé en entier, son nom répété, le droit lu : supprimé, relu, et le geste qui reprend le droit dit", r.code === 0 && r.out.deleted === true && r.out.state === "deleted" && r.out.repo === "acme/vitrine" && /delete_repo/.test(r.out.giveBack ?? "") && !state.repos.has("acme/vitrine") && asked().length === 1 && asked()[0][1] === "acme/vitrine", JSON.stringify(r.out));
    seed("acme/gardee");
    await cli("archive", "--repo", "gardee");
    state.keepsDeleted = "2026-12-31";
    r = await cli("delete-repository", "--repo", "acme/gardee", "--confirm", "gardee");
    const again = await cli("delete-repository", "--repo", "acme/gardee", "--confirm", "gardee");
    check("... une forge qui le garde un temps : dit en attente, avec sa date, et pas redemandé ensuite", r.code === 0 && r.out.state === "pending" && r.out.until === "2026-12-31" && again.code === 0 && again.out.pending === true && asked().length === 2, JSON.stringify({ r: r.out, again: again.out }));
  }

  console.log("\n── Le transfert d'un dépôt par la façade (règle 12, 4d) ──");
  for (const account of [null, "acme"]) {
    const { module, state, seed } = memoryForge({ me: "bob", account });
    const cli = (...args) => facade.runCli([...args, "--project-dir", WORK], { module, credential: () => null });
    const who = account ? "dans une organisation" : "pour une personne";
    seed("bob/carnet");
    let r = await cli("transfer", "--from", "carnet", "--to", "acme");
    check(`${who} : un dépôt se nomme en entier pour être transféré, rien n'est déplacé`, r.code === EXIT.ERROR && state.repos.has("bob/carnet"), JSON.stringify(r.out));
    r = await cli("transfer", "--from", "bob/..", "--to", "acme");
    check(`${who} : ... un nom de dépôt qui n'en est pas un aussi`, r.code === EXIT.ERROR && !state.calls.some((c) => c[0] === "repository"), JSON.stringify(r.out));
    r = await cli("transfer", "--from", "bob/carnet", "--to", "acme/x");
    check(`${who} : ... et le compte qui le reçoit aussi`, r.code === EXIT.ERROR && state.repos.has("bob/carnet"), JSON.stringify(r.out));
    const watchRepo = memoryForge().module.meta.watch.repository;
    seed(`bob/${watchRepo}`);
    r = await cli("transfer", "--from", `bob/${watchRepo}`, "--to", "acme");
    check(`${who} : le dépôt du veilleur n'est jamais un projet, il ne se transfère pas`, r.code === EXIT.ERROR && state.repos.has(`bob/${watchRepo}`) && !state.calls.some((c) => c[0] === "transferRepository"), JSON.stringify(r.out));
    if (account) {
      r = await cli("transfer", "--from", "bob/carnet", "--to", "carla");
      check("dans une organisation, un transfert qui n'y fait ni entrer ni sortir un projet est refusé", r.code === EXIT.ERROR && /does neither/.test(r.out.error ?? "") && state.repos.has("bob/carnet"), JSON.stringify(r.out));
    }
    seed("bob/agenda");
    seed("acme/agenda");
    r = await cli("transfer", "--from", "bob/agenda", "--to", "acme");
    check(`${who} : un dépôt du même nom déjà chez le compte qui reçoit est un autre projet : refusé, rien n'est déplacé`, r.code === EXIT.ERROR && /already exists, distinct/.test(r.out.error ?? "") && state.repos.has("bob/agenda") && !state.calls.some((c) => c[0] === "transferRepository"), JSON.stringify(r.out));
    state.lostWrites = true;
    r = await cli("transfer", "--from", "bob/carnet", "--to", "acme");
    state.lostWrites = false;
    check(`${who} : un transfert accepté et jamais montré n'est pas dit fait`, r.code === EXIT.ERROR && state.repos.has("bob/carnet"), JSON.stringify(r.out));
    r = await cli("transfer", "--from", "bob/carnet", "--to", "acme");
    check(`${who} : un dépôt transféré, relu sous son nouveau nom`, r.code === 0 && r.out.state === "transferred" && r.out.repo === "acme/carnet" && r.out.from === "bob/carnet" && state.repos.has("acme/carnet") && !state.repos.has("bob/carnet"), JSON.stringify(r.out));
    check(`${who} : ... avec l'adresse où pousser désormais, lue chez la forge (jamais composée)`, r.out.remote === "https://forge.memoire/acme/carnet.git" && r.out.url === "https://forge.memoire/acme/carnet", JSON.stringify(r.out));
    r = await cli("transfer", "--from", "bob/carnet", "--to", "acme");
    check(`${who} : ... redemandé, il se dit déjà là, rien n'est refait`, r.code === 0 && r.out.state === "already-there" && r.out.repo === "acme/carnet" && state.calls.filter((c) => c[0] === "transferRepository").length === 2, JSON.stringify(r.out));
    r = await cli("transfer", "--from", "bob/absent", "--to", "acme");
    check(`${who} : un dépôt absent se dit absent (4), jamais pris pour un transfert déjà fait`, r.code === EXIT.NOT_FOUND, JSON.stringify(r.out));
    r = await facade.runCli(["transfer", "--from", "acme/carnet", "--to", "bob", "--project-dir", WORK], { module: { ...module, transferRepository: undefined }, credential: () => null });
    check(`${who} : une forge qui ne transfère pas le dit (6)`, r.code === EXIT.UNSUPPORTED, JSON.stringify(r.out));
    if (account) {
      r = await cli("transfer", "--from", "acme/carnet", "--to", "bob");
      check("... et un projet qui quitte l'organisation, relu chez son nouveau propriétaire", r.code === 0 && r.out.state === "transferred" && r.out.repo === "bob/carnet", JSON.stringify(r.out));
    }
  }

  console.log("\n── Le transfert, chez une forge dont les comptes s'imbriquent (lot 7, 5f-2) ──");
  {
    const { module, state, seed } = memoryForge({ me: "bob", account: "acme" });
    const nesting = { ...module, meta: { ...module.meta, nestedOwners: true } };
    const cli = (...args) => facade.runCli([...args, "--project-dir", WORK], { module: nesting, credential: () => null });
    seed("bob/carnet");
    let r = await cli("transfer", "--from", "bob/carnet", "--to", "acme/web");
    check("un projet entre dans un sous-groupe de l'organisation : c'est entrer dans l'organisation", r.code === 0 && r.out.state === "transferred" && r.out.repo === "acme/web/carnet" && state.repos.has("acme/web/carnet"), JSON.stringify(r.out));
    r = await cli("transfer", "--from", "acme/web/carnet", "--to", "acme/web");
    check("... redemandé, il se dit déjà là : son propriétaire lu en entier, jamais son seul premier segment", r.code === 0 && r.out.state === "already-there", JSON.stringify(r.out));
    r = await cli("transfer", "--from", "acme/web/carnet", "--to", "bob");
    check("... et il en sort, nommé par son chemin complet", r.code === 0 && r.out.state === "transferred" && r.out.repo === "bob/carnet", JSON.stringify(r.out));
    seed("bob/agenda");
    r = await cli("transfer", "--from", "bob/agenda", "--to", "autre/groupe");
    check("un transfert qui ne fait ni entrer ni sortir de l'organisation reste refusé, sous-groupe ou non", r.code === EXIT.ERROR && /does neither/.test(r.out.error ?? "") && state.repos.has("bob/agenda"), JSON.stringify(r.out));
  }

  console.log("\n── Ce qu'un transfert emporte : les secrets d'un dépôt, lus et retirés (4d, C13) ──");
  {
    const { module, state, seed } = memoryForge({ me: "bob", account: "acme" });
    const r0 = seed("bob/carnet", { secrets: { ANCIENNE_CLE: "x", AUTRE: "y" }, collaborators: { carla: "write" } });
    // The organisation's project, named in its space (--repo), once it moved in.
    const cli = (...args) => facade.runCli([...args, "--repo", "carnet", "--project-dir", WORK], { module, credential: () => null });
    const st = await facade.openForge({ projectDir: WORK, module, credential: () => null });
    // WORK designates no repository of its own: only the name given can be read.
    const snap = await facade.snapshotOf(st, { repo: "bob/carnet" }).catch((e) => ({ error: e?.message ?? String(e) }));
    check("le relevé d'un dépôt nommé : les noms de ses secrets et ses collaborateurs, jamais une valeur", snap.repo === "bob/carnet" && snap.foundVia === "named" && JSON.stringify(snap.secrets) === '["ANCIENNE_CLE","AUTRE"]' && snap.collaborators.some((c) => c.login === "carla") && !JSON.stringify(snap).includes('"x"'), JSON.stringify(snap));
    await module.transferRepository("bob/carnet", { to: "acme" });
    check("... la forge en mémoire garde l'ancien propriétaire parmi les collaborateurs du dépôt transféré, comme les forges", r0.collaborators.get("bob") === "admin");
    let r = await cli("delete-secret", "--name", "ANCIENNE_CLE");
    check("un secret retiré du dépôt, relu parti", r.code === 0 && r.out.removed === true && r.out.repo === "acme/carnet" && !r0.secrets.has("ANCIENNE_CLE") && r0.secrets.has("AUTRE"), JSON.stringify(r.out));
    r = await cli("delete-secret", "--name", "ANCIENNE_CLE");
    check("... redemandé : il n'y est plus, c'est dit, sans erreur", r.code === 0 && r.out.removed === false && r.out.absent === true);
    state.lostWrites = true;
    r = await cli("delete-secret", "--name", "AUTRE");
    state.lostWrites = false;
    check("un retrait accepté et jamais appliqué n'est jamais dit fait (relu)", r.code === EXIT.ERROR && /still listed/.test(r.out.error ?? "") && r0.secrets.has("AUTRE"), JSON.stringify(r.out));
    const removals = () => state.calls.filter((c) => c[0] === "deleteSecret").length;
    const before = removals();
    r = await cli("delete-secret", "--name", "pas-un-nom");
    check("un nom de secret qui n'en est pas un : refusé, rien de retiré", r.code === EXIT.ERROR && removals() === before && r0.secrets.has("AUTRE"));
    state.readable = false;
    r = await cli("delete-secret", "--name", "AUTRE");
    state.readable = true;
    check("une liste illisible arrête tout : rien n'est retiré à l'aveugle (règle 4)", r.code === EXIT.ERROR && removals() === before && r0.secrets.has("AUTRE"), JSON.stringify(r.out));
  }

  console.log("\n── git avec l'identité du harnais : cloner, pousser, relire (4c-bis) ──");
  {
    // A real bare repository plays the forge's git side; the memory module answers for the rest.
    const g = (args, cwd) => spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
    const commitIn = (dir, file, text, message) => {
      writeFileSync(join(dir, file), text);
      g(["add", file], dir);
      return g(["-c", "user.name=Recette", "-c", "user.email=recette@example.test", "commit", "-q", "-m", message], dir);
    };
    const bare = join(WORK, "depot-nu.git");
    g(["init", "-q", "--bare", bare]);
    const graine = join(WORK, "graine");
    g(["clone", "-q", bare, graine]);
    commitIn(graine, "lisez-moi.md", "projet\n", "premier");
    g(["push", "-q", "origin", "HEAD:refs/heads/principale"], graine);
    g(["symbolic-ref", "HEAD", "refs/heads/principale"], bare);
    const atBare = (b) => g(["--git-dir", bare, "rev-parse", `refs/heads/${b}`]).stdout.trim() || null;
    const { module, state, seed } = memoryForge({ account: "acme" });
    seed("acme/site");
    state.gitEnv = { HV_MARQUEUR_ACCES: "dans-l-environnement" };
    const onBare = { ...module, repository: async (r) => ({ ...(await module.repository(r)), remote: bare }), branch: async (_r, b) => (atBare(b) ? { sha: atBare(b) } : null) };
    const cli = (...args) => facade.runCli([...args, "--project-dir", WORK], { module: onBare, credential: () => null });

    const copie = join(WORK, "copie");
    let r = await cli("clone", "--repo", "site", "--to", copie, "--depth", "1");
    check("une copie de travail se clone depuis l'adresse que la forge donne", r.code === 0 && existsSync(join(copie, "lisez-moi.md")) && r.out.defaultBranch === "principale" && r.out.sha === atBare("principale"), JSON.stringify(r.out));
    r = await cli("clone", "--repo", "site", "--to", copie);
    check("... jamais dans un dossier qui n'est pas vide", r.code === EXIT.ERROR && /not empty/.test(r.out.error ?? ""));
    commitIn(copie, "page.md", "une page\n", "une page");
    r = await cli("push", "--repo", "site", "--dir", copie);
    check("ce que la copie porte part vers la branche principale lue, et la forge montre CE commit", r.code === 0 && r.out.branch === "principale" && r.out.default === true && r.out.rebased === false && r.out.sha === atBare("principale"), JSON.stringify(r.out));

    // A push git accepted and the forge does not show: never said pushed (its read-back).
    commitIn(copie, "relue.md", "relue\n", "une page relue");
    const stale = { ...onBare, branch: async () => ({ sha: "0".repeat(40) }) };
    r = await facade.runCli(["push", "--repo", "site", "--dir", copie, "--project-dir", WORK], { module: stale, credential: () => null });
    check("un envoi que la forge ne montre pas n'est jamais dit fait (relu)", r.code === EXIT.ERROR && /not said pushed/.test(r.out.error ?? ""), JSON.stringify(r.out));

    // Someone published meanwhile: the push catches up first, then sends, read back.
    const autre = join(WORK, "autre");
    g(["clone", "-q", bare, autre]);
    commitIn(autre, "autre.md", "le travail d'un autre\n", "un autre");
    g(["push", "-q", "origin", "HEAD:refs/heads/principale"], autre);
    commitIn(copie, "deuxieme.md", "une deuxième page\n", "une deuxième page");
    r = await cli("push", "--repo", "site", "--dir", copie);
    check("une branche qui a bougé est rattrapée, puis la copie part, relue", r.code === 0 && r.out.rebased === true && r.out.sha === atBare("principale") && existsSync(join(copie, "autre.md")), JSON.stringify(r.out));

    // The same line changed on both sides: nothing is sent, the copy is left as it was.
    commitIn(autre, "lisez-moi.md", "projet, version d'un autre\n", "conflit d'un côté");
    g(["pull", "-q", "--rebase", "origin", "principale"], autre);
    g(["push", "-q", "origin", "HEAD:refs/heads/principale"], autre);
    const avant = atBare("principale");
    commitIn(copie, "lisez-moi.md", "projet, ma version\n", "conflit de l'autre côté");
    const ici = g(["rev-parse", "HEAD"], copie).stdout.trim();
    r = await cli("push", "--repo", "site", "--dir", copie);
    check("des changements qui se heurtent : rien n'est envoyé, la copie reste telle qu'elle était", r.code === EXIT.ERROR && /collide/.test(r.out.error ?? "") && atBare("principale") === avant && g(["rev-parse", "HEAD"], copie).stdout.trim() === ici && !existsSync(join(copie, ".git", "rebase-merge")), JSON.stringify(r.out));

    const ailleurs = join(WORK, "ailleurs");
    g(["init", "-q", ailleurs]);
    g(["remote", "add", "origin", "https://forge.memoire/acme/autre-site.git"], ailleurs);
    commitIn(ailleurs, "x.md", "x\n", "x");
    r = await cli("push", "--repo", "site", "--dir", ailleurs);
    check("un dossier qui pousse vers un autre dépôt n'envoie rien (règle 1)", r.code === EXIT.ERROR && /does not push to/.test(r.out.error ?? ""), JSON.stringify(r.out));

    const inv = facade.gitInvocation(["push", "origin", "HEAD"], { env: { GIT_CONFIG_VALUE_0: "AUTHORIZATION: basic c2VjcmV0LWRlLXJlY2V0dGU=" } });
    check("l'accès que le module donne à git passe par son environnement, jamais par ses arguments (règle 2)", !inv.args.join(" ").includes("c2VjcmV0") && inv.env.GIT_CONFIG_VALUE_0 === "AUTHORIZATION: basic c2VjcmV0LWRlLXJlY2V0dGU=");
    check("... et git n'ouvre jamais de fenêtre : un accès refusé échoue au lieu d'attendre (banc du 07/11/2026)", inv.env.GIT_TERMINAL_PROMPT === "0" && inv.env.GCM_INTERACTIVE === "never" && facade.gitInvocation(["fetch"]).env.GIT_TERMINAL_PROMPT === "0");
    r = await cli("git-sign-in");
    check("git-sign-in sur une forge sans ce verbe : rien à régler, et rien d'écrit", r.code === 0 && r.out.state === "not-applicable", JSON.stringify(r.out));
    check("... et le module en a été demandé à chaque geste", state.calls.filter(([verb]) => verb === "gitAccess").length >= 3);
  }

  console.log(`\n── Qui agit dans ce harnais (${HARNESS}) ──`);
  check("une des deux identités du contrat", IDENTITIES.includes(creds.IDENTITY));
  {
    // The vault window that files the organisation's key: the administrator's harness only (4c).
    const { module } = memoryForge();
    const r = await facade.runCli(["requirements", "--project-dir", WORK], { module, credential: () => null });
    if (creds.IDENTITY === "organisation") {
      check("la façade dit où se range la clé de l'organisation, et la fenêtre qui la range", r.code === 0 && r.out.credential?.item === "MEMOIRE" && r.out.credential.accountField === "account" && JSON.stringify(r.out.vaultWindow) === JSON.stringify(["--name", "MEMOIRE", "--service", "Forge en mémoire", "--fields", "token:secret,account:text"]), JSON.stringify(r.out));
      check("... et, pour la renouveler, la clé seule : le compte de l'organisation reste tel qu'il est rangé", JSON.stringify(r.out.renewalWindow) === JSON.stringify(["--name", "MEMOIRE", "--service", "Forge en mémoire", "--fields", "token:secret"]));
      check("... et tous les champs de l'élément, que /start-hypervibe-code 8.b passe au tube qui le range dans l'organisation (décision 14)", r.out.itemFields === "token:secret,account:text", JSON.stringify(r.out.itemFields));
      // Une forge sur une instance de l'organisation garde son adresse à côté de sa clé (urlField) : elle
      // se range avec elle, sinon elle part avec la copie personnelle (banc du 12/12/2026, /start-hypervibe-code).
      const surInstance = { ...module, meta: { ...module.meta, secret: { ...module.meta.secret, urlField: "url" } } };
      const ri = await facade.runCli(["requirements", "--project-dir", WORK], { module: surInstance, credential: () => null });
      check("... l'adresse d'une forge sur une instance de l'organisation en fait partie, en champ texte", ri.code === 0 && ri.out.itemFields === "token:secret,account:text,url:text", JSON.stringify(ri.out.itemFields));
      check("... sans changer la fenêtre qui range la clé ni celle qui la renouvelle", JSON.stringify(ri.out.vaultWindow) === JSON.stringify(r.out.vaultWindow) && JSON.stringify(ri.out.renewalWindow) === JSON.stringify(r.out.renewalWindow));
    } else {
      check("une personne n'a aucune clé de la forge à ranger : elle agit avec la session de sa machine", r.code === 0 && r.out.credential === null && r.out.vaultWindow === null && r.out.renewalWindow === null && r.out.itemFields === null, JSON.stringify(r.out));
    }
  }
  if (creds.IDENTITY === "session") {
    check("la session : aucune clé lue", creds.managementCredential({ item: "X", field: "y", label: "x" })() === null);
    check("... et rien d'ajouté sous les options du module", Object.keys(creds.forgeOptions({ item: "X", field: "y", label: "x", accountField: "z" })).length === 0);
  } else {
    const secret = { item: "MEMOIRE", field: "token", accountField: "account", env: ["MEMOIRE_TOKEN"], label: "the memory forge's key" };
    const vault = (values) => (item, field) => {
      if (values === "closed") throw Object.assign(new Error("closed"), { code: EXIT.LOCKED });
      const v = values[`${item}.${field}`];
      if (v === undefined) throw Object.assign(new Error("absent"), { code: EXIT.FIELD_NOT_FOUND });
      return v;
    };
    const everywhere = vault({ "MEMOIRE.token": "jeton-coffre" });
    check("la clé de l'organisation : l'environnement du tableau de bord d'abord", creds.managementCredential(secret, { readVault: everywhere, env: { HV_MEMOIRE_TOKEN: "jeton-tableau", MEMOIRE_TOKEN: "jeton-module" } })() === "jeton-tableau");
    // Décision 7 de la revue finale (20/10/2026) : une clé personnelle laissée sur le poste sous le
    // nom du module agissait pour l'organisation.
    check("... jamais les noms du module : une clé laissée sur le poste sous l'un d'eux ne passe pas pour celle de l'organisation, le coffre la donne", creds.managementCredential(secret, { readVault: everywhere, env: { MEMOIRE_TOKEN: "jeton-module" } })() === "jeton-coffre");
    const moduleOnly = await threw(() => creds.managementCredential(secret, { readVault: vault({}), env: { MEMOIRE_TOKEN: "jeton-module" } })());
    check("... pas même quand le coffre ne l'a pas : 7", moduleOnly?.code === EXIT.NOT_CONFIGURED, moduleOnly?.message);
    check("... puis le coffre", creds.managementCredential(secret, { readVault: vault({ "MEMOIRE.token": "jeton-coffre" }), env: {} })() === "jeton-coffre");
    const closed = await threw(() => creds.managementCredential(secret, { readVault: vault("closed"), env: {} })());
    check("un coffre fermé est une réponse à part (2), jamais « pas de clé », et dit quoi faire", closed?.code === EXIT.LOCKED && /vault is closed/.test(closed?.message ?? ""), closed?.message);
    const missing = await threw(() => creds.managementCredential(secret, { readVault: vault({}), env: {} })());
    check("une clé introuvable : 7, avec ce qui la pose", missing?.code === EXIT.NOT_CONFIGURED && /\/start/.test(missing?.message ?? ""), missing?.message);
    const opts = creds.forgeOptions(secret, { readVault: vault({ "MEMOIRE.account": "atelier" }), env: {} });
    check("le compte de l'organisation se lit, jamais deviné (règle 5)", typeof opts.account === "function" && opts.account() === "atelier");
    check("... et pas avant qu'un verbe en ait besoin", typeof creds.forgeOptions(secret, { readVault: vault("closed"), env: {} }).account === "function");
    if (typeof creds.handDown === "function") {
      // The dashboard reads the vault once and hands the key down to the scripts it runs (4c).
      const down = creds.handDown(secret, { readVault: vault({ "MEMOIRE.token": "jeton-coffre", "MEMOIRE.account": "atelier" }), env: {} });
      check("le tableau de bord transmet la clé et le compte de l'organisation, sous les noms lus en premier", down.HV_MEMOIRE_TOKEN === "jeton-coffre" && down.HV_MEMOIRE_ACCOUNT === "atelier" && Object.keys(down).length === 2, JSON.stringify(Object.keys(down)));
      const again = creds.managementCredential(secret, { readVault: vault("closed"), env: down })();
      check("... que la façade relit sans rouvrir le coffre", again === "jeton-coffre" && creds.forgeOptions(secret, { readVault: vault("closed"), env: down }).account() === "atelier");
      check("... une clé posée nulle part : rien à transmettre", Object.keys(creds.handDown(secret, { readVault: vault({}), env: {} })).length === 0);
      const shut = await threw(() => creds.handDown(secret, { readVault: vault("closed"), env: {} }));
      check("... et un coffre fermé n'est pas « rien à transmettre »", shut?.code === EXIT.LOCKED, shut?.message);
    }
  }
  // Revue finale 5.15: the command line's usage names every command its head documents.
  {
    const { module } = memoryForge();
    const usage = await facade.runCli(["nimporte"], { module, credential: () => null });
    const head = readFileSync(join(SCRIPTS, "forge", "forge.mjs"), "utf8");
    const documented = [...new Set([...head.matchAll(/^\/\/ {3}node forge\.mjs ([a-z][a-z-]*)/gm)].map((m) => m[1]))];
    const said = String(usage.out?.error ?? "");
    const missing = documented.filter((v) => !said.split(/[\s|:,]+/).includes(v));
    check("l'usage de la ligne de commande nomme chaque commande que documente son en-tête, `transfer` comprise (revue finale 5.15)", usage.code !== 0 && /Usage: forge\.mjs/.test(said) && documented.length >= 30 && missing.length === 0, `${missing.join(", ")} | ${said.slice(0, 120)}`);
  }
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks`);
if (failures) process.exit(1);
