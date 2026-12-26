#!/usr/bin/env node
// test-forge-gitlab.mjs - The GitLab module of the forge (scripts/forge/providers/gitlab/index.mjs),
// verb by verb, against a stand-in for GitLab's command line (tests/fixtures/fake-gitlab.mjs,
// through HYPERVIBE_GLAB_BIN): the rules of scripts/forge/contract.mjs (marked "règle N"), both
// identities, and the facade opening it in this harness when a manifest chooses it. No network,
// never the vault: the organisation's key, where one is used, is a value of this recette.
//
//   node tests/test-forge-gitlab.mjs

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFakeState } from "./fixtures/fake-state.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const WORK = mkdtempSync(join(tmpdir(), "hv-forge-gl-"));
const STATE = join(WORK, "gitlab.json");
// Never the machine's own stack manifest, GitLab's command line, or a key of this machine.
process.env.HYPERVIBE_STACK_HOME = join(WORK, "home");
process.env.HYPERVIBE_GLAB_BIN = join(HERE, "fixtures", "fake-gitlab.mjs");
process.env.FAKE_GITLAB_STATE = STATE;
process.env.HYPERVIBE_FORGE_POLL_MS = "5";
process.env.HYPERVIBE_FORGE_APPEAR_MS = "60";
for (const name of ["GITLAB_TOKEN", "GITLAB_ACCESS_TOKEN", "OAUTH_TOKEN", "GITLAB_HOST", "HYPERVIBE_STACK_FORGE", "HV_GITLAB_TOKEN", "HV_GITLAB_ACCOUNT"]) delete process.env[name];

const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { EXIT, ProviderError, assertModule, costProblems } = await load("stack/contract.mjs");
const { MANAGEMENT, PUBLISH_LIST, markShipped, shippedDigest } = await load("forge/contract.mjs");
const facade = await load("forge/forge.mjs");
const creds = await load("forge/credentials.mjs");
const gl = await load("forge/providers/gitlab/index.mjs");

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
/** What a gesture answered, or {error}: a gesture that fails fails a check by its name, never the
 *  whole recette. */
async function outcome(fn) {
  try {
    return await fn();
  } catch (e) {
    return { error: e?.message || String(e) };
  }
}

// ── the world the stand-in answers from ──────────────────────────────────────
const ORG_KEY = "cle-de-l-organisation-de-recette";
let ids = 100;
const project = (branch = "principale", extra = {}) => ({ id: (ids += 1), visibility: "private", description: "", archived: false, default_branch: branch, branches: { [branch]: ["c0"] }, files: { [branch]: {} }, tags: {}, variables: {}, members: {}, invitations: [], merge_requests: [], pipelines: [], ...extra });
const world = (extra = {}) => ({
  me: "alice",
  tokens: { [ORG_KEY]: "acme-robot" },
  users: { alice: { id: 11 }, bob: { id: 12 }, carla: { id: 13 }, "acme-robot": { id: 14 }, dora: { id: 15 } },
  groups: { acme: { id: 21, plan: "free", members: { "acme-robot": 50, dora: 30 } }, "acme/web": { id: 22, members: {} } },
  projects: { "acme/site.fr": project(), "acme/web/vitrine": project("main"), "alice/carnet": project("main") },
  ...extra,
});
const put = (s) => writeFileSync(STATE, JSON.stringify(s));
const get = () => readFakeState(STATE);
/** The state with one change, written back: a knob for the next calls. */
const tweak = (fn) => {
  const s = get();
  fn(s);
  put(s);
};
const R = "acme/site.fr";
const asSession = () => gl.configure({ credential: () => null, identity: "session", options: {} });
const asOrganisation = (key = ORG_KEY) => gl.configure({ credential: () => key, identity: "organisation", options: { account: () => "acme" } });
const calls = () => get().calls ?? [];
const bodyOf = (c) => (c?.stdin ? JSON.parse(c.stdin) : null);
/** The calls whose endpoint starts with `prefix` (as the module encodes it). */
const callsTo = (method, prefix) => calls().filter((c) => (c.args[c.args.indexOf("-X") + 1] ?? "GET") === method && c.args[1].startsWith(prefix));
/** An automation of the harness, marked, with one job. */
const automation = (job, extra = "") => markShipped(`${job}:\n  script:\n    - echo ${job}\n${extra}`);
const DEPLOY = ".gitlab/ci/deploy.yml";

/** HV_RECETTE_SECTIONS: a run of some sections only (a regular expression on their titles), for a
 *  mutation that one section catches: the recette whole outlasts what a mutation run allows. */
const ONLY = process.env.HV_RECETTE_SECTIONS ? new RegExp(process.env.HV_RECETTE_SECTIONS) : null;
let skipped = 0;

/** A section of the recette: an error it did not expect fails ONE named check, never the whole
 *  recette, and the next sections still run (each starts from a world of its own). */
async function section(title, body) {
  if (ONLY && !ONLY.test(title)) {
    skipped += 1;
    return;
  }
  console.log(`── ${title} ──`);
  try {
    await body();
  } catch (err) {
    check(`${title} : la section va jusqu'au bout`, false, err?.message ?? String(err));
  } finally {
    process.env.HYPERVIBE_FORGE_APPEAR_MS = "60";
  }
}
// What a section reads that another one set.
let st;
let journal;
let e;

try {
  await section("Le module se présente", async () => {
  const problems = assertModule(gl, MANAGEMENT);
  check("le module est conforme au contrat de la forge", problems.length === 0, problems.join("; "));
  check("ses adresses sont celles de GitLab.com, sa clé d'organisation est rangée au coffre sous GITLAB", gl.meta.hosts.includes("gitlab.com") && gl.meta.secret.item === "GITLAB" && gl.meta.secret.field === "org_token" && gl.meta.secret.accountField === "org_group" && gl.meta.secret.env.includes("GITLAB_TOKEN"));
  check("la vraie barrière dès la formule gratuite : la fusion réservée aux mainteneurs (règle 8)", gl.meta.barrier.free === "protected-branch" && !gl.meta.barrier.paid && /Maintainers/.test(gl.meta.barrier.procedure) && /Premium/.test(gl.meta.barrier.procedure));
  check("ses coûts sont datés et sourcés (règle 11)", costProblems(gl.meta.costs).length === 0 && gl.meta.costs.prices.every((p) => p.source?.startsWith("https://")), costProblems(gl.meta.costs).join("; "));
  check("ses automatismes vivent dans .gitlab/ci, que le fichier lu par GitLab inclut", gl.meta.ciLayout.workflows === ".gitlab/ci" && gl.meta.ciLayout.scripts === ".gitlab/scripts" && gl.meta.ciLayout.root === ".gitlab-ci.yml" && gl.meta.ciLayout.files.production === "deploy.yml");
  const setup = readFileSync(join(SCRIPTS, "forge", "providers", "gitlab", "SETUP.md"), "utf8");
  const anchors = new Set([...setup.matchAll(/\{#([a-z0-9-]+)\}/g)].map((m) => m[1]));
  // git's own access to the instance (gitSignIn, setGitSignIn, gitCredential) is the business of a
  // forge without a command line of its own (Forgejo): here glab auth login sets git up itself.
  const GIT_SIGN_IN = new Set(["gitSignIn", "setGitSignIn", "gitCredential"]);
  const notHere = Object.keys(gl.meta.unsupported).filter((k) => !GIT_SIGN_IN.has(k));
  const loose = Object.entries(gl.meta.unsupported).filter(([, where]) => !anchors.has(String(where).split("#")[1] ?? ""));
  check("il porte tous les gestes du contrat : plus aucun n'est renvoyé à la main (5f-4b)", notHere.length === 0 && loose.filter(([k]) => !GIT_SIGN_IN.has(k)).length === 0, notHere.join(", "));
  check("... et sa fiche décrit les tâches planifiées et le veilleur, chacun à son ancre", ["scheduled-tasks", "watch"].every((a) => anchors.has(a)) && !anchors.has("not-yet"), [...anchors].join(", "));
  check("ce qu'il porte déjà n'est pas dit non pris en charge : le compte de l'organisation, les rôles", typeof gl.homeAccount === "function" && typeof gl.roles === "function" && !("homeAccount" in gl.meta.unsupported) && !("roles" in gl.meta.unsupported));
  check("ses comptes s'imbriquent : un projet peut vivre dans un sous-groupe (règle 1)", gl.meta.nestedOwners === true);
  const ciVerbs = ["ciFiles", "ciRoot", "deployAutomations", "automations", "scheduledAutomations", "runsInProgress", "lastDeployment", "artifact", "appInstallationPage"];
  const handed = ciVerbs.filter((v) => typeof gl[v] !== "function" || v in gl.meta.unsupported);
  check("le côté de l'intégration continue est porté, plus renvoyé à la main (5f-3)", handed.length === 0, handed.join(", "));
  check("... et sa fiche le décrit, chaque geste à son ancre", ["automations", "ci", "artifacts", "application", "dashboard", "archive"].every((a) => anchors.has(a)), [...anchors].join(", "));
  check("archiver un projet arrête ce qui y tourne seul : rien à mettre en pause d'abord", gl.meta.archiveStopsSchedules === true);
  check("un collaborateur ne lance aucun passage sur la branche principale protégée : la forge le dit (5f-3b)", gl.meta.defaultBranchRuns === "publishers");

  });

  await section("Qui agit (règle 3)", async () => {
  put(world());
  asSession();
  st = await gl.status();
  check("la session de la machine : le compte connecté, sous l'identité « session »", st.signedIn === true && st.account === "alice" && st.identity === "session", JSON.stringify(st));
  asOrganisation();
  st = await gl.status();
  check("la clé de l'organisation : le compte qu'elle désigne, sous l'identité « organisation »", st.signedIn === true && st.account === "acme-robot" && st.identity === "organisation", JSON.stringify(st));
  journal = calls();
  check("la clé passe dans l'environnement de la ligne de commande, jamais dans ses arguments (règle 2)", journal.at(-1).token === "(jeton)" && journal.every((c) => !c.args.includes(ORG_KEY) && !String(c.stdin ?? "").includes(ORG_KEY)));
  check("chaque appel nomme son hôte, jamais celui que choisirait l'environnement de la machine", journal.every((c) => c.args[c.args.indexOf("--hostname") + 1] === "gitlab.com"));
  check("... et demande les en-têtes de la réponse, seul endroit où glab donne toujours le statut de GitLab", journal.every((c) => c.args.includes("-i")));
  asOrganisation("une-cle-refusee");
  st = await gl.status();
  check("une clé refusée se dit refusée, avec la fiche de la clé de l'organisation", st.signedIn === false && st.reason === "key-refused" && /#organisation-key$/.test(st.procedure ?? ""), JSON.stringify(st));
  put(world({ fail: { "GET user": 502 } }));
  asOrganisation();
  st = await gl.status();
  check("une forge qui ne répond pas n'est jamais « clé refusée » : rien n'est su de la clé (règle 4)", st.signedIn === false && st.reason === "unreachable" && !st.procedure, JSON.stringify(st));
  put(world());
  gl.configure({ credential: () => { throw Object.assign(new Error("closed"), { code: EXIT.LOCKED }); }, identity: "organisation", options: {} });
  st = await gl.status();
  check("un coffre fermé n'est pas « pas connecté » (règle 4)", st.signedIn === false && st.reason === "vault-closed", JSON.stringify(st));
  gl.configure({ credential: () => { throw Object.assign(new Error("nowhere"), { code: EXIT.NOT_CONFIGURED }); }, identity: "organisation", options: {} });
  st = await gl.status();
  check("une clé introuvable renvoie à la fiche qui dit où la créer", st.signedIn === false && st.reason === "not-configured" && /#organisation-key$/.test(st.procedure ?? ""), JSON.stringify(st));
  tweak((s) => (s.me = null));
  asSession();
  st = await gl.status();
  check("une machine sans session renvoie à la connexion", st.signedIn === false && st.reason === "not-signed-in" && /#sign-in$/.test(st.procedure ?? ""), JSON.stringify(st));
  put(world({ fail: { "GET user": 502 } }));
  asSession();
  st = await gl.status();
  check("... une forge en panne n'est jamais « pas connecté » : la session n'en dit rien (règle 4)", st.signedIn === false && st.reason === "unreachable" && !st.procedure, JSON.stringify(st));

  });

  await section("La façade ouvre le module quand un manifeste le choisit", async () => {
  put(world());
  process.env.HYPERVIBE_STACK_FORGE = "gitlab";
  if (creds.IDENTITY === "organisation") {
    process.env.HV_GITLAB_TOKEN = ORG_KEY;
    process.env.HV_GITLAB_ACCOUNT = "acme";
  }
  const opened = await facade.openForge({ projectDir: WORK });
  check("la façade ouvre GitLab, par son nom", opened.provider === "gitlab" && opened.module.meta.provider === "gitlab" && opened.displayName === "GitLab");
  st = await opened.module.status();
  check(`ce harnais agit avec son identité (${creds.IDENTITY})`, st.identity === creds.IDENTITY && st.account === (creds.IDENTITY === "organisation" ? "acme-robot" : "alice"), JSON.stringify(st));
  check("le groupe de l'organisation, là seulement où le harnais le connaît", (await opened.module.homeAccount()) === (creds.IDENTITY === "organisation" ? "acme" : null));
  delete process.env.HYPERVIBE_STACK_FORGE;
  delete process.env.HV_GITLAB_TOKEN;
  delete process.env.HV_GITLAB_ACCOUNT;

  });

  await section("Le groupe de l'organisation, dit et vérifié avec sa clé (essai réel du 13/10/2026)", async () => {
  // The first administrator who filed it did not know what « the group's path » was.
  put(world({ groups: { acme: { id: 21, plan: "free", members: { "acme-robot": 50, dora: 30 } }, "acme/web": { id: 22, members: {} }, ailleurs: { id: 23, members: { dora: 50 } } } }));
  asOrganisation();
  const owned = await outcome(() => gl.ownedAccounts());
  check("les groupes dont la clé est Owner, en haut de l'arbre, lus chez GitLab : ceux-là seuls", JSON.stringify(owned) === '["acme"]', JSON.stringify(owned));
  // Through the facade, as /start-hypervibe-code asks it, the account filed (or not) by the administrator.
  const home = (account) => facade.runCli(["home", "--project-dir", WORK], { module: gl, credential: () => ORG_KEY, identity: "organisation", options: { account } });
  const unfiled = () => {
    throw new ProviderError(EXIT.NOT_CONFIGURED, "the organisation's account at the GitLab key was found nowhere");
  };
  let h = await home(() => "acme");
  check("le groupe rangé est celui de la clé : juste, rien d'autre à dire", h.code === 0 && h.out.filed === "acme" && h.out.ok === true && !("suggest" in h.out) && h.out.field === "org_group" && /what follows gitlab\.com\//.test(h.out.accountHelp ?? ""), JSON.stringify(h.out));
  h = await home(() => "acme/web");
  check("... un groupe sous le sien aussi : les droits d'un groupe valent sous lui", h.code === 0 && h.out.ok === true, JSON.stringify(h.out));
  h = await home(() => "21");
  check("son numéro rangé à la place de son chemin : faux, et le groupe de la clé est dit", h.code === 0 && h.out.ok === false && h.out.suggest === "acme", JSON.stringify(h.out));
  h = await home(unfiled);
  check("rien de rangé : le groupe que la clé tient est dit, à ranger", h.code === 0 && h.out.filed === null && h.out.ok === null && h.out.suggest === "acme", JSON.stringify(h.out));
  tweak((s) => (s.groups.ailleurs.members["acme-robot"] = 50));
  h = await home(unfiled);
  check("une clé Owner de deux groupes : les deux dits, aucun choisi à la place de l'administrateur (règle 5)", h.code === 0 && JSON.stringify(h.out.owned) === '["acme","ailleurs"]' && !("suggest" in h.out), JSON.stringify(h.out));
  tweak((s) => (s.fail = { "GET groups": 500 }));
  h = await home(() => "acme");
  check("une liste que GitLab ne donne pas : dite illisible, jamais vide, et rien n'est jugé (règle 4)", h.code === 0 && h.out.owned === null && h.out.ok === null && /500/.test(h.out.unread ?? "") && !("suggest" in h.out), JSON.stringify(h.out));
  tweak((s) => delete s.fail);
  const req = await facade.runCli(["requirements", "--project-dir", WORK], { module: gl, credential: () => ORG_KEY, identity: "organisation", options: { account: () => "acme" } });
  check("ce que demande /start-hypervibe-code dit ce qu'est le groupe, là où le harnais range une clé de l'organisation", req.code === 0 && (creds.IDENTITY === "organisation" ? /what follows gitlab\.com\//.test(req.out.credential?.accountHelp ?? "") && req.out.credential.accountField === "org_group" : req.out.credential === null), JSON.stringify(req.out.credential));

  });

  await section("git avec la clé de l'organisation (règles 2 et 3)", async () => {
  asOrganisation();
  let access = await gl.gitAccess();
  const header = `AUTHORIZATION: basic ${Buffer.from(`oauth2:${ORG_KEY}`, "utf8").toString("base64")}`;
  check("git reçoit la clé de l'organisation par son environnement, bornée à l'adresse de GitLab, sans fenêtre de saisie", access.env.GIT_CONFIG_COUNT === "1" && access.env.GIT_CONFIG_KEY_0 === "http.https://gitlab.com/.extraheader" && access.env.GIT_CONFIG_VALUE_0 === header && access.env.GIT_TERMINAL_PROMPT === "0", JSON.stringify(Object.keys(access.env)));
  asSession();
  access = await gl.gitAccess();
  check("... avec la session de la machine, rien : git prend la connexion de la personne", Object.keys(access.env).length === 0);
  });

  await section("Les dépôts (règles 1, 4, 5, 12)", async () => {
  put(world());
  asSession();
  const site = await gl.repository(R);
  check("un projet dont le nom porte un point se lit, sa branche principale lue sur lui (règles 1 et 5)", site.repo === R && site.defaultBranch === "principale" && site.private === true && site.url === "https://gitlab.com/acme/site.fr", JSON.stringify(site));
  check("son chemin complet tient en un seul segment de l'adresse, points et barres encodés", callsTo("GET", "projects/").at(-1)?.args[1] === "projects/acme%2Fsite%2Efr", callsTo("GET", "projects/").at(-1)?.args[1]);
  check("son adresse de poussée est celle que GitLab donne, jamais composée (règle 5)", site.remote === "https://gitlab.com/acme/site.fr.git", site.remote);
  check("un projet absent est « absent » (code 4) après une lecture réussie", (await threw(() => gl.repository("acme/absent")))?.code === EXIT.NOT_FOUND);
  tweak((s) => {
    for (let i = 0; i < 150; i += 1) s.projects[`acme/projet-${String(i).padStart(3, "0")}`] = project();
  });
  let listed = await gl.listRepositories("acme");
  check("les projets du groupe, ses sous-groupes compris, se lisent page après page, en entier (règle 4)", listed.length === 152 && listed.every((x) => x.repo.startsWith("acme/")) && listed.some((x) => x.repo === "acme/web/vitrine"), String(listed.length));
  tweak((s) => (s.pageFails = { "groups/acme/projects": 2 }));
  check("une page qui échoue fait échouer la lecture, jamais une liste plus courte (règle 4)", (await threw(() => gl.listRepositories("acme")))?.code === EXIT.ERROR);
  put(world({ sharedWith: { acme: ["alice/carnet"] } }));
  listed = await gl.listRepositories("acme");
  check("un projet partagé avec le groupe depuis ailleurs n'est pas l'un des siens (règle 12)", listed.length === 2 && !listed.some((x) => x.repo === "alice/carnet"), JSON.stringify(listed.map((x) => x.repo)));
  put(world());
  listed = await gl.listRepositories("alice");
  check("les projets d'une personne : ceux de son espace, rien d'autre", listed.length === 1 && listed[0].repo === "alice/carnet", JSON.stringify(listed.map((x) => x.repo)));
  asOrganisation();
  e = await threw(() => gl.createRepository({ owner: "alice", name: "ailleurs" }));
  check("avec la clé de l'organisation, aucun projet ne se crée hors de son groupe (règle 12)", e?.code === EXIT.ERROR && !get().projects["alice/ailleurs"], e?.message);
  const before = calls().length;
  e = await threw(() => gl.createRepository({ owner: "acme", name: "projet.git" }));
  check("un nom qu'aucun projet ne peut porter est refusé avant de rien demander à GitLab", e?.code === EXIT.ERROR && calls().length === before, e?.message);
  let made = await outcome(() => gl.createRepository({ owner: "acme", name: "nouveau.fr", description: "Projet" }));
  check("un projet créé est privé, et dit créé une fois que GitLab le montre", made.created === true && made.repo?.private === true && get().projects["acme/nouveau.fr"]?.visibility === "private", JSON.stringify(made));
  check("... dans le groupe que GitLab désigne, lu chez lui (son identifiant), jamais composé", bodyOf(callsTo("POST", "projects").at(-1))?.namespace_id === 21 && made.repo?.remote === "https://gitlab.com/acme/nouveau.fr.git", JSON.stringify(bodyOf(callsTo("POST", "projects").at(-1))));
  made = await outcome(() => gl.createRepository({ owner: "acme/web", name: "boutique" }));
  check("... ou dans l'un de ses sous-groupes, toujours le sien (règle 12)", made.created === true && Boolean(get().projects["acme/web/boutique"]), JSON.stringify(made));
  const empty = await outcome(() => gl.createRepository({ owner: "acme", name: "vide", empty: true }));
  check("un projet vide se crée sans premier commit, pour recevoir l'historique d'un dossier", empty.created === true && Object.keys(get().projects["acme/vide"]?.branches ?? { x: 1 }).length === 0, JSON.stringify(get().projects["acme/vide"]?.branches));
  made = await outcome(() => gl.createRepository({ owner: "acme", name: "nouveau.fr" }));
  check("un projet qui existe déjà est pris tel quel, rien n'est recréé", made.created === false);
  tweak((s) => (s.lost = ["POST projects"]));
  e = await threw(() => gl.createRepository({ owner: "acme", name: "fantome" }));
  check("un projet accepté que GitLab ne montre jamais n'est pas dit créé (règle 9)", e?.code === EXIT.ERROR && /never shown/.test(e.message), e?.message);
  put(world());
  check("un projet archivé est relu archivé", (await gl.archiveRepository("alice/carnet")).archived === true && get().projects["alice/carnet"].archived === true);
  tweak((s) => (s.lost = ["POST projects/acme/site.fr/archive"]));
  check("un archivage perdu se dit perdu (règle 9)", (await threw(() => gl.archiveRepository(R)))?.code === EXIT.ERROR);

  });

  await section("Le transfert d'un projet (règle 12)", async () => {
  // GitLab moves a project in the background: the module reads it again a few times.
  process.env.HYPERVIBE_FORGE_APPEAR_MS = "5000";
  put(world());
  asSession();
  let moved = await outcome(() => gl.transferRepository("alice/carnet", { to: "acme" }));
  check("un projet qui entre dans l'organisation : fait quand GitLab le montre dans son groupe", moved.state === "transferred" && moved.repo === "acme/carnet" && Boolean(get().projects["acme/carnet"]) && !get().projects["alice/carnet"], JSON.stringify(moved));
  check("... le groupe désigné par son numéro, lu chez GitLab, et le projet relu par le sien", bodyOf(callsTo("PUT", "projects/alice%2Fcarnet/transfer").at(-1))?.namespace === 21 && callsTo("GET", "projects/").some((c) => /^projects\/\d+$/.test(c.args[1])));
  put(world({ transferAfter: 2 }));
  moved = await outcome(() => gl.transferRepository("alice/carnet", { to: "acme/web" }));
  check("... GitLab le déplace en arrière-plan : suivi jusqu'à ce qu'il le montre, un sous-groupe compris", moved.state === "transferred" && moved.repo === "acme/web/carnet", JSON.stringify(moved));
  process.env.HYPERVIBE_FORGE_APPEAR_MS = "60";
  put(world({ transferFails: true }));
  e = await threw(() => gl.transferRepository("alice/carnet", { to: "acme" }));
  check("un transfert accepté que GitLab ne fait jamais n'est pas dit fait, avec où lire pourquoi", e?.code === EXIT.ERROR && /to-do list/.test(e.message) && /#transfer$/.test(e.procedure ?? ""), e?.message);
  put(world());
  e = await threw(() => gl.transferRepository("alice/carnet", { to: "inconnu" }));
  check("vers un groupe que GitLab ne connaît pas : absent (4), rien n'est demandé", e?.code === EXIT.NOT_FOUND && callsTo("PUT", "projects/").length === 0, e?.message);
  });

  await section("La suppression du seul projet que le harnais supprime (règle 13)", async () => {
  put(world());
  asSession();
  let right = await gl.deletionRight("alice/carnet");
  check("le droit de supprimer : la propriétaire de l'espace est Owner, lu par la règle de GitLab elle-même", right.ok === true && right.account === "alice", JSON.stringify(right));
  check("... demandé à son API GraphQL, le projet en variable, sans rien changer", callsTo("POST", "graphql").length === 1 && bodyOf(callsTo("POST", "graphql")[0])?.variables?.path === "alice/carnet" && !calls().some((c) => ["DELETE", "PUT", "PATCH"].includes(c.args[c.args.indexOf("-X") + 1])), JSON.stringify(calls().map((c) => c.args.slice(0, 4).join(" "))));
  right = await gl.deletionRight(R);
  check("un compte qui n'est pas Owner du projet : non, et qui peut le lui donner, sans commande", right.ok === false && /Owner/.test(right.reason) && /Owners/.test(right.remedy ?? "") && !right.command, JSON.stringify(right));
  tweak((s) => (s.groups.acme.members.alice = 50));
  right = await gl.deletionRight(R);
  check("Owner du groupe au-dessus : oui, le rôle hérité compte", right.ok === true, JSON.stringify(right));
  right = await gl.deletionRight("acme/absent");
  check("un projet que GitLab ne montre pas : on ne sait pas, dit", right.ok === null && /does not show/.test(right.reason), JSON.stringify(right));
  put(world({ fail: { "POST graphql": 500 } }));
  right = await gl.deletionRight("alice/carnet");
  check("une réponse en erreur : on ne sait pas, sans lever d'erreur (règle 4)", right.ok === null && typeof right.reason === "string", JSON.stringify(right));

  put(world({ today: "2026-10-10" }));
  const id = get().projects["alice/carnet"].id;
  let gone = await outcome(() => gl.deleteRepository("alice/carnet"));
  check("GitLab programme la suppression : dite en attente, avec le jour où le projet part (30 jours)", gone.deleted === true && gone.state === "pending" && gone.until === "2026-11-09", JSON.stringify(gone));
  check("... sous le nom que GitLab lui donne alors, relu par son numéro", gone.repo === `alice/carnet-deletion_scheduled-${id}` && callsTo("DELETE", `projects/${id}`).length === 1 && callsTo("GET", `projects/${id}`).length >= 1, JSON.stringify(gone));
  const kept = await outcome(() => gl.repository(gone.repo));
  check("un projet que GitLab va supprimer se lit comme tel, avec le jour où il part", kept.pendingDeletion?.until === "2026-11-09", JSON.stringify(kept));
  let again = await outcome(() => gl.deleteRepository(gone.repo));
  check("redemandé, rien n'est refait : toujours en attente, aucun second geste", again.state === "pending" && callsTo("DELETE", "projects/").length === 1, JSON.stringify(again));
  again = await outcome(() => gl.deleteRepository("alice/carnet"));
  check("... ni par son ancien chemin, que GitLab redirige vers lui", again.state === "pending" && callsTo("DELETE", "projects/").length === 1, JSON.stringify(again));
  const fresh = await outcome(() => gl.createRepository({ owner: "alice", name: "carnet" }));
  check("l'ancien chemin est libre : un nouveau projet le prend, jamais confondu avec celui qui part", fresh.created === true && fresh.repo?.repo === "alice/carnet" && !fresh.repo?.pendingDeletion && Boolean(get().projects[gone.repo]), JSON.stringify(fresh));

  put(world({ markedMeanwhile: true }));
  gone = await outcome(() => gl.deleteRepository("alice/carnet"));
  check("programmée par une autre main entre la lecture et le geste : GitLab le dit, c'est en attente", gone.state === "pending" && Boolean(gone.until), JSON.stringify(gone));
  put(world());
  e = await threw(() => gl.deleteRepository(R));
  check("un compte qui n'est pas Owner : refusé (403), le projet reste", e?.code === EXIT.ERROR && /403/.test(e.message) && Boolean(get().projects[R]), e?.message);
  e = await threw(() => gl.deleteRepository("acme/absent"));
  check("un projet que GitLab ne montre pas avant le geste : absent (4), rien demandé", e?.code === EXIT.NOT_FOUND && callsTo("DELETE", "projects/").length === 1, e?.message);
  put(world({ groupScheduled: true }));
  tweak((s) => (s.groups.acme.members.alice = 50));
  e = await threw(() => gl.deleteRepository("acme/web/vitrine"));
  check("un groupe au-dessus déjà programmé : GitLab accepte et ne fait rien, rien n'est dit supprimé", e?.code === EXIT.ERROR && /scheduled/.test(e.message) && /#delete-repository$/.test(e.procedure ?? "") && Boolean(get().projects["acme/web/vitrine"]), e?.message);
  put(world({ lost: ["DELETE projects/"] }));
  e = await threw(() => gl.deleteRepository("alice/carnet"));
  check("une suppression acceptée que GitLab ne montre jamais n'est pas dite faite", e?.code === EXIT.ERROR && Boolean(get().projects["alice/carnet"]), e?.message);
  check("la durée de conservation est datée et sourcée", gl.meta && /^\d{4}-\d{2}-\d{2}$/.test((await load("forge/providers/gitlab/sheet.mjs")).DELETION.checked) && (await load("forge/providers/gitlab/sheet.mjs")).DELETION.source.startsWith("https://docs.gitlab.com/"));
  });

  await section("Les fichiers, sans copie du dépôt (règle 9)", async () => {
  put(world());
  asSession();
  let w = await outcome(() => gl.putFile(R, "docs/note.md", "Bonjour, écrit à l'identique.\n", { message: "Une note" }));
  let f = await gl.readFile(R, "docs/note.md");
  check("un fichier écrit sans copie du dépôt se relit à l'identique, accents compris", f?.content === "Bonjour, écrit à l'identique.\n" && f.sha === w.sha && /^[0-9a-f]{40}$/.test(f.sha), JSON.stringify({ w, f }));
  check("... son chemin tient en un segment de l'adresse, et sa branche est la principale, lue (règle 5)", callsTo("POST", "projects/acme%2Fsite%2Efr/repository/files/docs%2Fnote%2Emd").length === 1 && bodyOf(callsTo("POST", "projects/acme%2Fsite%2Efr/repository/files/").at(-1))?.branch === "principale");
  e = await threw(() => gl.putFile(R, "docs/note.md", "Autre chose\n", { message: "Écrasée ?" }));
  check("un fichier déjà là n'est remplacé que par qui nomme le commit qui l'a changé en dernier", e?.code === EXIT.ERROR && (await gl.readFile(R, "docs/note.md"))?.content === "Bonjour, écrit à l'identique.\n", e?.message);
  w = await outcome(() => gl.putFile(R, "docs/note.md", "Deuxième version\n", { message: "Remplacée", sha: f.sha }));
  check("... et le nommant, il est remplacé", (await gl.readFile(R, "docs/note.md"))?.content === "Deuxième version\n" && w.sha !== f.sha, JSON.stringify(w));
  e = await threw(() => gl.putFile(R, "docs/note.md", "Troisième\n", { message: "Trop tard", sha: f.sha }));
  check("... un commit qui n'est plus le dernier à l'avoir changé est refusé : rien n'est écrasé à l'aveugle", e?.code === EXIT.ERROR && (await gl.readFile(R, "docs/note.md"))?.content === "Deuxième version\n", e?.message);
  check("un fichier absent est null, après une lecture réussie", (await gl.readFile(R, "docs/absent.md")) === null);
  tweak((s) => (s.fail = { "GET projects/acme/site.fr/repository/files": 500 }));
  check("... une lecture qui échoue n'est jamais « absent » (règle 4)", (await threw(() => gl.readFile(R, "docs/note.md")))?.code === EXIT.ERROR);
  put(world({ lost: ["POST projects/acme/site.fr/repository/files"] }));
  e = await threw(() => gl.putFile(R, "docs/perdu.md", "x\n", { message: "Perdue" }));
  check("une écriture acceptée et jamais faite se dit perdue (règle 9)", e?.code === EXIT.ERROR && /not read back/.test(e.message), e?.message);
  put(world());
  check("un message de commit est exigé, rien n'est écrit sans", (await threw(() => gl.putFile(R, "x.md", "x", {})))?.code === EXIT.ERROR && callsTo("POST", "projects/acme%2Fsite%2Efr/repository/files").length === 0);

  });

  await section("Retirer un fichier (règle 9)", async () => {
  put(world());
  asSession();
  const w = await gl.putFile(R, "docs/vieux.md", "à retirer\n", { message: "Vieux" });
  const removed = await outcome(() => gl.removeFile(R, "docs/vieux.md", { message: "Retiré", sha: w.sha }));
  check("un fichier se retire en nommant le commit qui l'a changé en dernier, relu absent", removed.removed === true && (await gl.readFile(R, "docs/vieux.md")) === null && bodyOf(callsTo("DELETE", "projects/acme%2Fsite%2Efr/repository/files/").at(-1))?.last_commit_id === w.sha, JSON.stringify(removed));
  const v1 = await gl.putFile(R, "docs/autre.md", "v1\n", { message: "v1" });
  await gl.putFile(R, "docs/autre.md", "v2\n", { message: "v2", sha: v1.sha });
  e = await threw(() => gl.removeFile(R, "docs/autre.md", { message: "Trop tard", sha: v1.sha }));
  check("... un commit qui n'est plus le dernier à l'avoir changé : refusé, le fichier reste", e?.code === EXIT.ERROR && (await gl.readFile(R, "docs/autre.md"))?.content === "v2\n", e?.message);
  const v2 = await gl.readFile(R, "docs/autre.md");
  tweak((s) => (s.lost = ["DELETE projects/acme/site.fr/repository/files"]));
  e = await threw(() => gl.removeFile(R, "docs/autre.md", { message: "Perdu", sha: v2.sha }));
  check("... un retrait accepté et jamais fait se dit non fait (règle 9)", e?.code === EXIT.ERROR && /still on/.test(e.message), e?.message);
  });

  await section("Les branches et les étiquettes (règle 7)", async () => {
  put(world());
  asSession();
  let b = await gl.createBranch(R, "collab/alice");
  check("une branche se crée depuis la branche principale, lue, et se relit", b.created === true && b.sha === (await gl.branch(R, "principale")).sha && (await gl.branch(R, "collab/alice"))?.sha === b.sha, JSON.stringify(b));
  check("... une branche qui existe est prise telle quelle", (await gl.createBranch(R, "collab/alice")).created === false);
  check("une branche absente est null", (await gl.branch(R, "collab/personne")) === null);
  await gl.putFile(R, "travail.md", "en cours\n", { message: "Travail", branch: "collab/alice" });
  let cmp = await gl.compareBranches(R, "principale", "collab/alice");
  check("ce qu'une branche porte que la principale n'a pas, et l'inverse (règle 7)", cmp.ahead === 1 && cmp.behind === 0, JSON.stringify(cmp));
  tweak((s) => (s.compareTimeout = true));
  cmp = await gl.compareBranches(R, "principale", "collab/alice");
  check("... GitLab compte tous les commits même quand il arrête de calculer les différences : le compte tient", cmp.ahead === 1 && cmp.behind === 0, JSON.stringify(cmp));
  tweak((s) => (s.compareTimeout = false));
  tweak((s) => (s.fail = { "GET projects/acme/site.fr/repository/compare": 500 }));
  e = await threw(() => gl.compareBranches(R, "principale", "collab/alice"));
  check("une comparaison qui échoue est inconnue, jamais « rien d'avance » (règle 4)", e?.code === EXIT.ERROR, e?.message);
  tweak((s) => (s.fail = {}));
  e = await threw(() => gl.deleteBranch(R, "collab/alice"));
  check("une branche qui porte du travail ne se supprime pas sans étiquette relue (règle 7)", e?.code === EXIT.ERROR && Boolean(get().projects[R].branches["collab/alice"]), e?.message);
  const last = (await gl.branch(R, "collab/alice")).sha;
  check("une étiquette posée se relit à son commit", (await gl.tag(R, "garde/alice", last)).sha === last && get().projects[R].tags["garde/alice"] === last);
  tweak((s) => (s.lost = ["POST projects/acme/site.fr/repository/tags"]));
  e = await threw(() => gl.tag(R, "garde/perdue", last));
  check("... une étiquette acceptée et jamais posée : le travail n'est pas dit gardé (règle 7)", e?.code === EXIT.ERROR && /not kept/.test(e.message), e?.message);
  tweak((s) => (s.lost = []));
  let del = await gl.deleteBranch(R, "collab/alice", { keptAs: "garde/alice" });
  check("... gardée sous une étiquette relue, elle se supprime, et se relit absente", del.deleted === true && !get().projects[R].branches["collab/alice"]);
  check("la branche principale ne se supprime jamais", (await threw(() => gl.deleteBranch(R, "principale")))?.code === EXIT.ERROR);
  check("une branche absente n'est pas supprimée, sans erreur", (await gl.deleteBranch(R, "collab/personne")).deleted === false);

  });

  await section("Ce que le tableau de bord montre d'un projet (règles 4 et 5)", async () => {
  put(world());
  asSession();
  tweak((s) => {
    for (let i = 0; i < 150; i += 1) s.projects[R].branches[`collab/b${String(i).padStart(3, "0")}`] = ["c0"];
  });
  const list = await gl.branches(R);
  check("toutes les branches, page après page (règle 4)", list.length === 151 && list.some((b) => b.name === "principale" && b.sha === "c0"), String(list.length));
  tweak((s) => (s.pageFails = { "projects/acme/site.fr/repository/branches": 2 }));
  check("... une page qui échoue fait échouer la lecture, jamais une liste plus courte", (await threw(() => gl.branches(R)))?.code === EXIT.ERROR);
  put(world());
  await gl.putFile(R, "a.md", "a\n", { message: "Premier ajout" });
  await gl.putFile(R, "b.md", "b\n", { message: "Second ajout\n\nAvec un corps" });
  const recent = await gl.commits(R, { ref: "principale", limit: 2 });
  check("les derniers commits d'une branche, du plus récent au plus ancien, au plus ce qui est demandé", recent.length === 2 && recent[0].message.startsWith("Second ajout") && recent[1].message === "Premier ajout", JSON.stringify(recent));
  check("... GitLab ne relie un commit à aucun compte : le nom écrit dedans, jamais un compte deviné (règle 5)", recent.every((c) => c.login === null && c.author === "Alice Martin"));
  check("une branche que GitLab ne connaît pas est absente (4)", (await threw(() => gl.commits(R, { ref: "personne" })))?.code === EXIT.NOT_FOUND);
  check("... et la branche se nomme, jamais supposée (règle 5)", (await threw(() => gl.commits(R, {})))?.code === EXIT.ERROR);
  await gl.createBranch(R, "collab/alice");
  await gl.putFile(R, "c.md", "c\n", { message: "C", branch: "collab/alice" });
  await gl.openMergeRequest(R, { head: "collab/alice", base: "principale", title: "Une demande" });
  const open = await gl.mergeRequests(R, { base: "principale" });
  check("les demandes ouvertes vers une branche, avec leur auteur et leurs branches", open.length === 1 && open[0].id === "1" && open[0].author === "alice" && open[0].head === "collab/alice" && open[0].base === "principale" && open[0].title === "Une demande", JSON.stringify(open));
  check("... vers une autre branche, aucune", (await gl.mergeRequests(R, { base: "autre" })).length === 0);
  });

  await section("Les automatismes (règles 6 et 10)", async () => {
  put(world());
  asOrganisation();
  const commitsBefore = get().projects[R].branches.principale.length;
  let a = await outcome(() => gl.writeAutomation(R, DEPLOY, automation("hv-deploy")));
  let p = get().projects[R];
  check("le premier automatisme s'écrit avec le fichier que lit GitLab, en UN commit", a.written === true && a.root === "written" && p.branches.principale.length === commitsBefore + 1 && callsTo("POST", "projects/acme%2Fsite%2Efr/repository/commits").length === 1, JSON.stringify(a));
  const root = p.files.principale[".gitlab-ci.yml"]?.content ?? "";
  check("... ce fichier inclut le dossier du harnais, et porte sa marque (règle 10)", /local: "\.gitlab\/ci\/\*\.yml"/.test(root) && /^# Written by the harness/.test(root));
  check("... il déclare les entrées d'un pipeline que lance le harnais, et les donne aux tâches comme variables", /\nspec:\n {2}inputs:\n {4}hv_automation:/.test(root) && /\n {4}hv_inputs:/.test(root) && /HV_AUTOMATION: "\$\[\[ inputs\.hv_automation \]\]"/.test(root) && /HV_INPUTS: "\$\[\[ inputs\.hv_inputs \]\]"/.test(root), root);
  a = await gl.writeAutomation(R, DEPLOY, automation("hv-deploy"));
  check("le même automatisme, déjà là : rien n'est réécrit", a.written === false && !a.root && get().projects[R].branches.principale.length === commitsBefore + 1, JSON.stringify(a));
  tweak((s) => (s.projects[R].files.principale[DEPLOY].content = "hv-deploy:\n  script:\n    - echo modifié à la main\n"));
  a = await gl.writeAutomation(R, DEPLOY, automation("hv-deploy", "# v2\n"));
  check("une copie modifiée à la main est gardée telle quelle, et dite (règle 10)", a.written === false && a.kept === "edited" && /modifié à la main/.test(get().projects[R].files.principale[DEPLOY].content), JSON.stringify(a));
  a = await gl.writeAutomation(R, DEPLOY, automation("hv-deploy", "# v2\n"), { replace: true });
  check("... remplacée seulement sur la parole de la personne", a.written === true && /# v2/.test(get().projects[R].files.principale[DEPLOY].content));
  const legacy = "hv-deploy:\n  script:\n    - echo une version publiée avant la marque\n";
  tweak((s) => (s.projects[R].files.principale[DEPLOY].content = legacy));
  a = await gl.writeAutomation(R, DEPLOY, automation("hv-deploy", "# v3\n"), { before: [shippedDigest(legacy)] });
  check("une version publiée avant la marque, intacte, est remplacée (son empreinte est connue)", a.written === true && /# v3/.test(get().projects[R].files.principale[DEPLOY].content));
  const own = "spec:\n  inputs:\n    hv_automation:\n      default: \"\"\n    hv_inputs:\n      default: \"\"\n---\nstages: [test]\nvariables:\n  HV_AUTOMATION: \"$[[ inputs.hv_automation ]]\"\n  HV_INPUTS: \"$[[ inputs.hv_inputs ]]\"\ninclude:\n  - local: '.gitlab/ci/*.yml'\ntests:\n  script: [npm test]\n";
  tweak((s) => (s.projects[R].files.principale[".gitlab-ci.yml"].content = own));
  a = await gl.writeAutomation(R, ".gitlab/ci/preview.yml", automation("hv-preview"));
  check("le fichier racine de la personne, qui fait ce que fait celui du harnais, est gardé tel quel", a.written === true && !a.root && /tests:/.test(get().projects[R].files.principale[".gitlab-ci.yml"].content), JSON.stringify(a));
  tweak((s) => (s.projects[R].files.principale[".gitlab-ci.yml"].content = "include:\n  - local: '.gitlab/ci/*.yml'\ntests:\n  script: [npm test]\n"));
  e = await threw(() => gl.writeAutomation(R, ".gitlab/ci/set-env.yml", automation("hv-set-env")));
  check("... celui qui inclut le dossier sans les entrées du harnais : refusé, ses automatismes lancés ne tourneraient pas", e?.code === EXIT.ERROR && /#automations$/.test(e.procedure ?? "") && !get().projects[R].files.principale[".gitlab/ci/set-env.yml"], e?.message);
  tweak((s) => (s.projects[R].files.principale[".gitlab-ci.yml"].content = "tests:\n  script: [npm test]\n"));
  const kept = get().projects[R].files.principale;
  e = await threw(() => gl.writeAutomation(R, ".gitlab/ci/set-env.yml", automation("hv-set-env")));
  check("... celui qui ne l'inclut pas : rien n'est écrit, et la marche à suivre est dite (règle 10)", e?.code === EXIT.ERROR && /#automations$/.test(e.procedure ?? "") && !get().projects[R].files.principale[".gitlab-ci.yml"].content.includes("include") && !get().projects[R].files.principale[".gitlab/ci/set-env.yml"] && Object.keys(kept).length === Object.keys(get().projects[R].files.principale).length, e?.message);
  tweak((s) => (s.projects[R].files.principale[".gitlab-ci.yml"].content = markShipped("include:\n  - local: \".gitlab/ci/ancien.yml\"\n")));
  a = await gl.writeAutomation(R, ".gitlab/ci/set-env.yml", automation("hv-set-env"));
  check("une version antérieure du fichier racine du harnais, intacte, est remplacée", a.root === "written" && /\.gitlab\/ci\/\*\.yml/.test(get().projects[R].files.principale[".gitlab-ci.yml"].content));

  });

  await section("Lancer CE passage, le suivre jusqu'au bout (règle 6)", async () => {
  put(world());
  asOrganisation();
  await gl.writeAutomation(R, ".gitlab/ci/pull-env.yml", automation("hv-pull-env"));
  tweak((s) => (s.trace = "Récupération\nHV-NOTICE {\"title\":\"Variables\",\"message\":\"12 lues\"}\n"));
  let run = await outcome(() => gl.runAutomation(R, "pull-env.yml", { inputs: { recipient: "cle-publique", correlation_id: "abc" } }));
  const started = bodyOf(callsTo("POST", "projects/acme%2Fsite%2Efr/pipeline").at(-1));
  check("un passage lancé est CE pipeline, son identifiant lu dans la réponse (règle 6)", /^\d+$/.test(String(run.id)) && get().projects[R].pipelines.some((x) => String(x.id) === run.id), JSON.stringify(run));
  const sent = started?.inputs?.hv_inputs ? JSON.parse(Buffer.from(started.inputs.hv_inputs, "base64").toString("utf8")) : {};
  check("... il dit l'automatisme qu'il fait tourner et ses entrées, comme ENTRÉES du pipeline, sur la branche principale lue", started?.ref === "principale" && started.inputs?.hv_automation === "pull-env.yml" && sent.recipient === "cle-publique" && sent.correlation_id === "abc", JSON.stringify(started));
  check("... jamais comme variables d'un pipeline, que GitLab refuse sur un projet neuf", calls().every((c) => !("variables" in (bodyOf(c) ?? {}))));
  let end = await gl.waitRun(R, run.id);
  check("suivi jusqu'au bout : réussi, avec ce que ses scripts ont dit pour le harnais, jamais une valeur", end.state === "success" && end.id === run.id && end.notes?.Variables === "12 lues", JSON.stringify(end));
  tweak((s) => (s.noPipelineId = true));
  e = await threw(() => gl.runAutomation(R, "pull-env.yml"));
  check("un lancement dont GitLab ne dit pas le pipeline n'est jamais suivi à l'aveugle (règle 6)", e?.code === EXIT.ERROR && /not followed blind/.test(e.message), e?.message);
  tweak((s) => (s.noPipelineId = false));
  const pipelinesBefore = get().projects[R].pipelines.length;
  e = await threw(() => gl.runAutomation(R, "absent.yml"));
  check("un automatisme que le projet ne porte pas : GitLab refuse, rien n'est lancé", e?.code === EXIT.ERROR && get().projects[R].pipelines.length === pipelinesBefore, e?.message);
  e = await threw(() => gl.runAutomation(R, "pull-env.yml", { ref: "absente" }));
  check("un refus de GitLab se dit avec ses mots, lus dans sa réponse, jamais dans l'écriture de Go que glab imprime", e?.code === EXIT.ERROR && /\(Reference not found\)/.test(e.message) && !/map\[|glab:/.test(e.message) && /map\[message:map\[base:\[Reference not found\]\]\]/.test(String(e.detail ?? "")), e?.message);
  // The real trial of 13/10/2026: a new account at GitLab.com, its identity not verified yet.
  tweak((s) => (s.identityUnverified = true));
  e = await threw(() => gl.runAutomation(R, "pull-env.yml"));
  check("un compte dont GitLab n'a pas encore vérifié l'identité : rien n'est lancé, et la marche à suivre est dite en une phrase (7), jamais le refus brut", e?.code === EXIT.NOT_CONFIGURED && e.reason === "identity-verification" && /SETUP\.md#identity$/.test(e.procedure ?? "") && /\{#identity\}/.test(readFileSync(join(SCRIPTS, "forge", "providers", "gitlab", "SETUP.md"), "utf8")) && /not verified its identity/.test(e.message) && !/map\[|glab:/.test(e.message) && get().projects[R].pipelines.length === pipelinesBefore, e?.message);
  tweak((s) => delete s.identityUnverified);
  tweak((s) => {
    s.conclusion = "failed";
    s.trace = "Étape 1\n2026-10-10T08:00:01Z 01O HV-ERROR La clé du site est refusée\n";
  });
  run = await gl.runAutomation(R, "pull-env.yml");
  end = await gl.waitRun(R, run.id);
  check("un échec se dit avec la raison que ses scripts ont donnée, même précédée de l'heure de GitLab", end.state === "failed" && end.reason === "La clé du site est refusée", JSON.stringify(end));
  tweak((s) => (s.trace = "rien de dit\n"));
  const silent = await gl.waitRun(R, (await gl.runAutomation(R, "pull-env.yml")).id);
  check("... sans raison donnée, ce que GitLab dit de la tâche qui a échoué", silent.state === "failed" && silent.reason === "hv-pull-env: script_failure", JSON.stringify(silent));
  tweak((s) => {
    s.conclusion = "success";
    s.trace = "";
  });
  const again = await gl.rerun(R, silent.id);
  end = await gl.waitRun(R, again.id);
  check("un passage relancé est CE pipeline, suivi jusqu'à la fin de sa relance, jamais celle qu'il remplace", again.id === silent.id && !("attempt" in again) && end.state === "success", JSON.stringify({ again, end }));
  tweak((s) => (s.lost = [`POST projects/${R}/pipelines`]));
  e = await threw(() => gl.rerun(R, silent.id));
  check("... une relance acceptée que GitLab ne montre jamais n'est pas dite lancée", e?.code === EXIT.ERROR && /never shown started/.test(e.message), e?.message);
  tweak((s) => {
    s.lost = [];
    s.trace = "Migration\nSCHEMA_GUARD ok\nSCHEMA_GUARD encore\n";
  });
  run = await gl.runAutomation(R, "pull-env.yml");
  let result = await gl.runResult(R, run.id, { markers: ["SCHEMA_GUARD", "ABSENT"] });
  check("les marqueurs d'un passage fini : la première valeur de chacun, lue dans ses journaux", result.state === "success" && result.markers?.SCHEMA_GUARD === "ok" && !("ABSENT" in result.markers), JSON.stringify(result));
  tweak((s) => (s.traceUnreadable = true));
  check("... un journal illisible n'est jamais « rien d'imprimé » (règle 4)", (await threw(() => gl.runResult(R, run.id, { markers: ["SCHEMA_GUARD"] })))?.code === EXIT.ERROR);
  tweak((s) => {
    s.traceUnreadable = false;
    s.runStatus = "running";
  });
  run = await gl.runAutomation(R, "pull-env.yml");
  check("un passage en cours n'a pas encore de résultat", (await threw(() => gl.runResult(R, run.id)))?.code === EXIT.ERROR);
  end = await gl.waitRun(R, run.id, { timeoutSeconds: 0 });
  check("... et suivi trop peu longtemps, il se dit en cours, jamais réussi", end.state === "timeout" && end.id === run.id, JSON.stringify(end));
  tweak((s) => delete s.runStatus);
  let en = await gl.setAutomationEnabled(R, "pull-env.yml", false);
  check("un automatisme se met en sommeil par une variable du projet, relue", en.enabled === false && get().projects[R].variables.HV_PAUSED_PULL_ENV?.value === "1");
  e = await threw(() => gl.runAutomation(R, "pull-env.yml"));
  check("... endormi, il ne se lance plus, et la variable qui l'endort est nommée", e?.code === EXIT.ERROR && /HV_PAUSED_PULL_ENV/.test(e.message) && /Nothing was done/.test(e.message), e?.message);
  en = await gl.setAutomationEnabled(R, "pull-env.yml", true);
  check("... et se réveille, la variable retirée, relue", en.enabled === true && !get().projects[R].variables.HV_PAUSED_PULL_ENV);
  check("un automatisme que le projet ne porte pas est absent (code 4)", (await threw(() => gl.setAutomationEnabled(R, "absent.yml", false)))?.code === EXIT.NOT_FOUND);

  });

  await section("Les demandes de fusion et LE déploiement de leur commit (règle 6)", async () => {
  // GitLab checks a request in the background: each read of it here takes a process, so the
  // check is given the time of a few reads (and no more, after this section).
  process.env.HYPERVIBE_FORGE_APPEAR_MS = "5000";
  put(world({ mergeChecks: 2 }));
  asOrganisation();
  await gl.writeAutomation(R, DEPLOY, automation("hv-deploy"));
  await gl.createBranch(R, "collab/alice");
  await gl.putFile(R, "page.md", "Nouvelle page\n", { message: "Page", branch: "collab/alice" });
  const opened2 = await gl.openMergeRequest(R, { head: "collab/alice", base: "principale", title: "Nouvelle page" });
  check("une demande de fusion ouverte : son numéro dans le projet, son adresse", opened2.id === "1" && opened2.url === "https://gitlab.com/acme/site.fr/-/merge_requests/1", JSON.stringify(opened2));
  const found = await gl.findMergeRequest(R, { head: "collab/alice", base: "principale" });
  check("... retrouvée par sa branche, ouverte", found?.id === "1" && found.state === "open", JSON.stringify(found));
  check("... une branche sans demande : aucune", (await gl.findMergeRequest(R, { head: "collab/personne" })) === null);
  tweak((s) => (s.trace = "Mise en ligne\nHV-NOTICE {\"title\":\"Site address\",\"message\":\"https://site.fr\"}\n"));
  const merged = await outcome(() => gl.mergeMergeRequest(R, "1"));
  const mergeBody = bodyOf(callsTo("PUT", "projects/acme%2Fsite%2Efr/merge_requests/1/merge").at(-1));
  check("la fusion attend que GitLab ait vérifié la demande, puis la fusionne", merged.sha === get().projects[R].branches.principale.at(-1) && get().projects[R].merge_requests[0].state === "merged", JSON.stringify(merged));
  check("... avec son propre message, jamais ceux de la branche ni un « [skip ci] » (banc du 08/11/2026)", typeof (mergeBody?.squash_commit_message ?? mergeBody?.merge_commit_message) === "string" && !/skip ci/i.test(mergeBody?.squash_commit_message ?? mergeBody?.merge_commit_message ?? ""), JSON.stringify(mergeBody));
  check("... au commit lu, jamais un commit poussé entre-temps", mergeBody?.sha === get().projects[R].branches["collab/alice"].at(-1), JSON.stringify(mergeBody));
  let dep = await gl.waitDeployment(R, { sha: merged.sha });
  check("LE déploiement de ce commit : le pipeline qui porte sa tâche, réussi, avec ce qu'il a dit", dep.state === "success" && dep.sha === merged.sha && dep.notes?.["Site address"] === "https://site.fr" && /^\d+$/.test(dep.id), JSON.stringify(dep));
  tweak((s) => (s.ignoreShaFilter = true));
  const otherSha = "f".repeat(40);
  dep = await gl.waitDeployment(R, { sha: otherSha, timeoutSeconds: 0 });
  check("le pipeline d'un autre commit n'est jamais pris pour lui, même tendu par la forge (règle 6)", dep.state === "timeout" && dep.sha === otherSha && !dep.id, JSON.stringify(dep));
  tweak((s) => (s.ignoreShaFilter = false));
  check("une demande déjà fusionnée ne se fusionne pas deux fois", (await threw(() => gl.mergeMergeRequest(R, "1")))?.code === EXIT.ERROR);
  tweak((s) => (s.extraJob = { name: "tests", status: "failed" }));
  await gl.createBranch(R, "collab/carla");
  await gl.putFile(R, "carla.md", "x\n", { message: "Carla", branch: "collab/carla" });
  await gl.openMergeRequest(R, { head: "collab/carla", base: "principale", title: "Carla" });
  const merged3 = await gl.mergeMergeRequest(R, "2");
  dep = await gl.waitDeployment(R, { sha: merged3.sha });
  check("LE déploiement est jugé sur sa propre tâche : réussi, même quand une autre tâche du pipeline échoue", dep.state === "success" && get().projects[R].pipelines.at(-1).status === "failed", JSON.stringify(dep));
  tweak((s) => {
    delete s.extraJob;
    s.conclusion = "failed";
    s.trace = "HV-ERROR Le build a échoué\n";
  });
  await gl.createBranch(R, "collab/bob");
  await gl.putFile(R, "autre.md", "x\n", { message: "Autre", branch: "collab/bob" });
  await gl.openMergeRequest(R, { head: "collab/bob", base: "principale", title: "Autre" });
  const merged2 = await gl.mergeMergeRequest(R, "3");
  dep = await gl.waitDeployment(R, { sha: merged2.sha });
  check("un déploiement qui échoue se dit avec sa raison", dep.state === "failed" && dep.reason === "Le build a échoué", JSON.stringify(dep));
  put(world());
  dep = await gl.waitDeployment(R, { sha: get().projects[R].branches.principale.at(-1), timeoutSeconds: 0 });
  check("un commit dont le projet ne porte pas l'automatisme : rien ne le déploie, et c'est dit", dep.state === "timeout" && /not an automation/.test(dep.reason ?? ""), JSON.stringify(dep));
  check("LE déploiement se demande par son commit, jamais « le dernier »", (await threw(() => gl.waitDeployment(R, {})))?.code === EXIT.ERROR);
  process.env.HYPERVIBE_FORGE_APPEAR_MS = "60";

  });

  await section("Le côté de l'intégration continue (5f-3)", async () => {
  const { CI_CONTEXT, CI_CONTEXT_EXPORTS, untouchedShipped } = await load("forge/contract.mjs");
  const files = gl.ciFiles();
  check("le contexte des scripts du dépôt : un fichier, sous le nom du contrat, celui que le module livre", files.length === 1 && files[0].path === CI_CONTEXT && files[0].content === readFileSync(join(SCRIPTS, "forge", "providers", "gitlab", "ci-context.mjs"), "utf8"), JSON.stringify(files.map((f) => f.path)));
  const context = await load("forge/providers/gitlab/ci-context.mjs");
  check("... avec chaque fonction que le contrat lui demande", CI_CONTEXT_EXPORTS.every((name) => typeof context[name] === "function"), CI_CONTEXT_EXPORTS.filter((name) => typeof context[name] !== "function").join(", "));

  // What GitLab CI tells a job, as one of its jobs sees it; put back afterwards.
  const NAMES = ["HV_INPUTS", "GITLAB_USER_LOGIN", "CI_JOB_RETRY_COUNT", "CI_PROJECT_PATH", "CI_COMMIT_SHA", "CI_COMMIT_BRANCH", "CI_COMMIT_REF_NAME", "CI_PROJECT_DIR"];
  const saved = Object.fromEntries(NAMES.map((k) => [k, process.env[k]]));
  /** The lines the context prints while `fn` runs. */
  const printedBy = (fn) => {
    const out = [];
    const log = console.log;
    console.log = (...a) => out.push(a.join(" "));
    try {
      fn();
    } finally {
      console.log = log;
    }
    return out;
  };
  let said = [];
  try {
    const job = join(WORK, "tache");
    mkdirSync(job, { recursive: true });
    Object.assign(process.env, { HV_INPUTS: Buffer.from(JSON.stringify({ recipient: "cle-publique", correlation_id: "abc" }), "utf8").toString("base64"), GITLAB_USER_LOGIN: "bob", CI_PROJECT_PATH: R, CI_COMMIT_SHA: "a".repeat(40), CI_COMMIT_BRANCH: "principale", CI_COMMIT_REF_NAME: "principale", CI_PROJECT_DIR: job });
    delete process.env.CI_JOB_RETRY_COUNT;
    const given = context.inputs();
    check("les entrées du passage : celles que le harnais donne en une seule, relues telles quelles", given.recipient === "cle-publique" && given.correlation_id === "abc", JSON.stringify(given));
    process.env.HV_INPUTS = "pas du JSON";
    const garbled = context.inputs();
    process.env.HV_INPUTS = Buffer.from("[1,2]", "utf8").toString("base64");
    const notObject = context.inputs();
    delete process.env.HV_INPUTS;
    check("... illisibles, qui ne sont pas un objet, ou absentes (un passage lancé par un envoi) : aucune, jamais une erreur", JSON.stringify([garbled, notObject, context.inputs()]) === "[{},{},{}]");
    check("qui a lancé la tâche : le compte que GitLab donne", JSON.stringify(context.actors()) === '["bob"]', JSON.stringify(context.actors()));
    process.env.CI_JOB_RETRY_COUNT = "1";
    const retried = context.actors();
    delete process.env.CI_JOB_RETRY_COUNT;
    check("... une tâche relancée ajoute l'auteur que GitLab ne nomme plus, qui n'est le compte de personne", retried.length === 2 && retried[0] === "bob" && !/^[A-Za-z0-9_.-]+$/.test(retried[1]), JSON.stringify(retried));
    const at = context.commit();
    check("le projet et le commit, dans les mots de GitLab", context.repository() === R && at.sha === "a".repeat(40) && at.branch === "principale" && at.actor === "bob", JSON.stringify(at));
    delete process.env.CI_COMMIT_BRANCH;
    process.env.CI_COMMIT_REF_NAME = "v1.0";
    check("... un passage sans branche (une étiquette) : la référence que GitLab donne", context.commit().branch === "v1.0");
    context.output("url", "https://site.fr");
    context.output("deployment id", "dpl_1");
    const report = readFileSync(join(job, "hv-output.env"), "utf8");
    check("une valeur pour la suite : une ligne du rapport que déclare l'automatisme, sous un nom du harnais", report === "HV_OUTPUT_URL=https://site.fr\nHV_OUTPUT_DEPLOYMENT_ID=dpl_1\n", report);
    const multi = await threw(() => context.output("note", "deux\nlignes"));
    check("... une valeur sur plusieurs lignes est refusée, rien n'est écrit (GitLab la refuserait à la fin de la tâche)", multi !== null && readFileSync(join(job, "hv-output.env"), "utf8") === report, multi?.message);
    check("masquer une valeur n'imprime RIEN : GitLab ne sait pas cacher une valeur pendant un passage", printedBy(() => context.mask("valeur-secrete")).length === 0);
    said = printedBy(() => {
      context.error("La clé du site\nest refusée");
      context.warning("Une alerte");
      context.notice("Site address", "https://site.fr");
    });
    check("une erreur, un avertissement, une note : chacun sur une ligne, que lit le harnais", said.length === 3 && said[0] === "HV-ERROR La clé du site est refusée" && said[1] === "HV-WARNING Une alerte" && said[2] === 'HV-NOTICE {"title":"Site address","message":"https://site.fr"}', JSON.stringify(said));
    const folded = printedBy(() => context.summary(["Ligne 1", "Ligne 2"]));
    check("un résumé : une section du journal, que GitLab replie", folded.length === 4 && /section_start:\d+:hv_summary_\d+/.test(folded[0]) && folded[1] === "Ligne 1" && folded[2] === "Ligne 2" && /section_end:\d+:hv_summary_\d+/.test(folded[3]), JSON.stringify(folded));
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }

  // What the context prints, the module reads: in a log as GitLab's runner writes it by default,
  // each line after its time, a long one cut in pieces.
  put(world({ timestamps: true, stampCut: 24 }));
  asOrganisation();
  await gl.writeAutomation(R, ".gitlab/ci/pull-env.yml", automation("hv-pull-env"));
  const long = "https://site.fr/une/adresse/assez/longue/pour/etre/coupee";
  tweak((s) => (s.trace = `Étape 1\n${said[1]}\nHV-NOTICE ${JSON.stringify({ title: "Site address", message: long })}\nSCHEMA_GUARD ok\n`));
  let run = await gl.runAutomation(R, "pull-env.yml");
  let end = await gl.waitRun(R, run.id);
  check("ce que le contexte imprime, le module le lit, précédé de l'heure de GitLab et coupé en morceaux", end.state === "success" && end.notes?.["Site address"] === long, JSON.stringify(end));
  const marked = await gl.runResult(R, run.id, { markers: ["SCHEMA_GUARD"] });
  check("... les marqueurs aussi", marked.markers?.SCHEMA_GUARD === "ok", JSON.stringify(marked));
  tweak((s) => {
    s.conclusion = "failed";
    s.trace = `${said[0]}\n`;
  });
  end = await gl.waitRun(R, (await gl.runAutomation(R, "pull-env.yml")).id);
  check("... et la raison d'un échec", end.state === "failed" && end.reason === "La clé du site est refusée", JSON.stringify(end));

  // The ONE file GitLab reads, as setup-ci.mjs writes it into a project's folder.
  const root = gl.ciRoot();
  const own = "spec:\n  inputs:\n    hv_automation:\n      default: \"\"\n    hv_inputs:\n      default: \"\"\n---\nvariables:\n  HV_AUTOMATION: \"$[[ inputs.hv_automation ]]\"\n  HV_INPUTS: \"$[[ inputs.hv_inputs ]]\"\ninclude:\n  - local: '.gitlab/ci/*.yml'\ntests:\n  script: [npm test]\n";
  check("le fichier que lit GitLab, posé avec les automatismes : à la racine, marqué, chaque pipeline nommé d'après l'automatisme qu'il fait tourner", root.path === ".gitlab-ci.yml" && untouchedShipped(root.content) && /\nworkflow:\n {2}name: "\$HV_AUTOMATION"\n/.test(root.content) && /#automations$/.test(root.procedure ?? ""), root.content);
  check("... celui d'une personne qui inclut le dossier et passe les entrées est gardé, un autre ne l'est pas", root.keeps(own) === true && root.keeps("tests:\n  script: [npm test]\n") === false && root.keeps(root.content) === true);

  // The automations that deploy a person's project.
  check("les automatismes de mise en ligne : jamais sans la branche principale lue à la forge", (await threw(() => gl.deployAutomations()))?.code === EXIT.ERROR && (await threw(() => gl.deployAutomations({ branch: "a b" })))?.code === EXIT.ERROR);
  const written = gl.deployAutomations({ branch: "principale" });
  const [prod, prev] = written.map((w) => w.content);
  check("... deux fichiers du dossier des automatismes, marqués, sans branche écrite : GitLab la nomme lui-même", written.map((w) => w.path).join() === "deploy.yml,preview.yml" && written.every((w) => untouchedShipped(w.content)) && !/principale/.test(prod + prev), JSON.stringify(written.map((w) => w.path)));
  check(
    "la production : sur un envoi à la branche principale, ou lancée par le harnais, jamais endormie",
    /^hv-deploy:$/m.test(prod) && /\n {2}rules:\n {4}- if: \$HV_PAUSED_DEPLOY == "1"\n {6}when: never\n {4}- if: \$CI_PIPELINE_SOURCE == "push" && \$CI_COMMIT_BRANCH == \$CI_DEFAULT_BRANCH\n {4}- if: \$CI_PIPELINE_SOURCE == "api" && \$CI_COMMIT_BRANCH == \$CI_DEFAULT_BRANCH && \$HV_AUTOMATION == "deploy\.yml"\n/.test(prod),
    prod,
  );
  check(
    "... une à la fois, bornée, dans Node, déployée par le script de l'hébergeur, GitLab tenant le registre de la production",
    /\n {2}image: node:22\n/.test(prod) && /\n {2}resource_group: production\n/.test(prod) && !/interruptible/.test(prod) && /\n {2}timeout: 30 minutes\n/.test(prod) && /\n {2}environment:\n {4}name: production\n {4}deployment_tier: production\n {4}url: \$HV_OUTPUT_URL\n/.test(prod) && /\n {4}- node \.gitlab\/scripts\/host-ci\.mjs deploy --environment production\n/.test(prod),
    prod,
  );
  check(
    "... sans la clé du passage dans la copie, l'adresse du site rendue par le rapport de la tâche, lisible des seuls développeurs",
    /FF_GIT_URLS_WITHOUT_TOKENS: "true"/.test(prod) && /\n {2}artifacts:\n {4}access: developer\n {4}reports:\n {6}dotenv: hv-output\.env\n/.test(prod),
    prod,
  );
  check(
    "l'aperçu : sur un envoi à toute autre branche, ou lancé par le harnais, un par branche, le plus ancien interrompu",
    /^hv-preview:$/m.test(prev) && /- if: \$HV_PAUSED_PREVIEW == "1"\n {6}when: never\n/.test(prev) && /- if: \$CI_PIPELINE_SOURCE == "push" && \$CI_COMMIT_BRANCH && \$CI_COMMIT_BRANCH != \$CI_DEFAULT_BRANCH\n/.test(prev) && /\$HV_AUTOMATION == "preview\.yml"\n/.test(prev) && /\n {2}resource_group: preview\/\$CI_COMMIT_REF_SLUG\n {2}interruptible: true\n/.test(prev) && /\n {4}name: preview\/\$CI_COMMIT_REF_SLUG\n/.test(prev) && /--environment preview\n/.test(prev),
    prev,
  );
  const boxed = gl.deployAutomations({ branch: "principale", container: true }).map((w) => w.content);
  check(
    "un hébergeur qui construit une image pendant le passage : le service Docker de GitLab, joint en TLS, et la ligne de commande de Docker installée avant le script",
    boxed.length === 2 && boxed.every((t) => /\n {2}image: node:22-alpine\n {2}services:\n {4}- name: docker:27-dind\n {6}alias: docker\n/.test(t) && /DOCKER_HOST: "tcp:\/\/docker:2376"/.test(t) && /DOCKER_TLS_CERTDIR: "\/certs"/.test(t) && /\n {4}- apk add --no-cache docker-cli docker-cli-buildx\n(?: {4}- [^\n]*\n)* {4}- node \.gitlab\/scripts\/host-ci\.mjs deploy/.test(t)),
    boxed[0],
  );
  check("... et sans image à construire, ni Docker ni service", !/services:|DOCKER_|apk add/.test(prod + prev));

  // What the stand-in plays of them, and the latest deployment GitLab records.
  put(world());
  asOrganisation();
  let last = await gl.lastDeployment(R);
  check("le dernier déploiement d'un projet sans l'automatisme : aucun, la mise en ligne n'y passe pas", last.automation === null && last.last === null, JSON.stringify(last));
  tweak((s) => (s.projects[R].files.principale[DEPLOY] = { content: prod, commit: "c0" }));
  last = await gl.lastDeployment(R);
  check("... l'automatisme posé, jamais lancé : aucun déploiement encore", last.automation === DEPLOY && last.last === null, JSON.stringify(last));
  put(world());
  await gl.writeAutomation(R, DEPLOY, prod);
  const first = get().projects[R].branches.principale.at(-1);
  const dep = await gl.waitDeployment(R, { sha: first });
  check("joués par la doublure : un envoi à la branche principale déploie la production", dep.state === "success" && dep.sha === first, JSON.stringify(dep));
  await gl.writeAutomation(R, ".gitlab/ci/preview.yml", prev);
  const second = get().projects[R].branches.principale.at(-1);
  const secondRun = get().projects[R].pipelines.at(-1);
  last = await gl.lastDeployment(R);
  check("le dernier déploiement : le plus récent que GitLab a enregistré (il rend le plus ancien en premier), avec son passage, son commit et qui l'a fait", last.automation === DEPLOY && last.last?.state === "success" && last.last.sha === second && last.last.actor === "acme-robot" && last.last.id === String(secondRun.id) && last.last.url === secondRun.web_url, JSON.stringify(last));
  tweak((s) => (s.conclusion = "failed"));
  asSession();
  await gl.putFile(R, "page.md", "x\n", { message: "Page" });
  const third = get().projects[R].branches.principale.at(-1);
  last = await gl.lastDeployment(R);
  check("... un échec qui vient d'avoir lieu se dit, avec la personne qui l'a lancé", last.last?.state === "failed" && last.last.sha === third && last.last.actor === "alice", JSON.stringify(last));
  tweak((s) => (s.conclusion = "success"));
  await gl.createBranch(R, "collab/alice");
  await gl.putFile(R, "brouillon.md", "x\n", { message: "Brouillon", branch: "collab/alice" });
  const preview = get().projects[R].deployments.at(-1);
  last = await gl.lastDeployment(R);
  check("un envoi à une autre branche déploie son aperçu, jamais pris pour la production", preview?.environment?.name === "preview/collab-alice" && preview.status === "success" && last.last?.sha === third && last.last.state === "failed", JSON.stringify({ preview: preview?.environment, last }));
  tweak((s) => {
    const elsewhere = (id, extra = {}) => ({ id, iid: id, ref: "collab/alice", sha: "e".repeat(40), status: "success", created_at: "2026-10-11T09:00:00.000Z", user: { username: "carla" }, environment: { name: "production" }, deployable: { id, pipeline: { id, web_url: `https://gitlab.com/${R}/-/pipelines/${id}` } }, ...extra });
    for (let i = 0; i < 25; i += 1) s.projects[R].deployments.push(elsewhere(900000 + i));
    s.projects[R].deployments.push(elsewhere(990000, { ref: "principale", status: "skipped" }));
  });
  last = await gl.lastDeployment(R);
  check("... ni une production lancée d'une autre branche, ni un déploiement sauté, même plus récents, même au-delà d'une page", last.last?.sha === third && last.last.state === "failed", JSON.stringify(last));
  tweak((s) => (s.fail = { "GET projects/acme/site.fr/deployments": 500 }));
  check("... un registre illisible lève, jamais « aucun déploiement » (règle 4)", (await threw(() => gl.lastDeployment(R)))?.code === EXIT.ERROR);

  // The runs under way.
  put(world({ runStatus: "running" }));
  asOrganisation();
  await gl.writeAutomation(R, ".gitlab/ci/pull-env.yml", automation("hv-pull-env"));
  const started = await gl.runAutomation(R, "pull-env.yml");
  await gl.writeAutomation(R, DEPLOY, prod);
  const pushedRun = get().projects[R].pipelines.at(-1);
  let going = await gl.runsInProgress(R);
  check("les passages en cours : ceux que le harnais a lancés, nommés d'après leur automatisme, et celui d'un envoi, sans nom", going.length === 2 && going.some((g) => g.id === started.id && g.automation === "pull-env.yml") && going.some((g) => g.id === String(pushedRun.id) && g.automation === null), JSON.stringify(going));
  tweak((s) => {
    for (const pl of s.projects[R].pipelines) pl.status = "success";
    s.projects[R].pipelines[0].status = "pending";
  });
  going = await gl.runsInProgress(R);
  check("... un passage qui attend de démarrer en est, un passage fini non", going.length === 1 && going[0].id === started.id, JSON.stringify(going));
  tweak((s) => (s.fail = { "GET projects/acme/site.fr/pipelines": 500 }));
  check("... une liste illisible lève, jamais « aucun passage » (règle 4)", (await threw(() => gl.runsInProgress(R)))?.code === EXIT.ERROR);

  // The automations as GitLab carries them, and what runs by itself.
  put(world());
  asOrganisation();
  const none = await outcome(() => gl.automations(R));
  check("les automatismes d'un projet qui n'en a aucun : aucun, le projet lu", Array.isArray(none) && none.length === 0, JSON.stringify(none));
  await gl.writeAutomation(R, ".gitlab/ci/pull-env.yml", automation("hv-pull-env"));
  await gl.writeAutomation(R, DEPLOY, prod);
  await gl.putFile(R, ".gitlab/ci/LISEZMOI.md", "Les automatismes du projet.\n", { message: "Note" });
  await gl.putFile(R, ".gitlab/ci/parties/commun.yml", "x: 1\n", { message: "Partie" });
  let list = await gl.automations(R);
  check("ses automatismes : les fichiers de leur dossier sur la branche principale, chacun actif", JSON.stringify(list) === JSON.stringify([{ name: "deploy.yml", path: DEPLOY, state: "active" }, { name: "pull-env.yml", path: ".gitlab/ci/pull-env.yml", state: "active" }]), JSON.stringify(list));
  await gl.setAutomationEnabled(R, "pull-env.yml", false);
  list = await gl.automations(R);
  check("... un automatisme mis en sommeil se dit en sommeil", list.find((a) => a.name === "pull-env.yml")?.state === "paused" && list.find((a) => a.name === "deploy.yml")?.state === "active", JSON.stringify(list));
  tweak((s) => (s.fail = { "GET projects/acme/site.fr/repository/tree": 500 }));
  check("... un dossier illisible lève, jamais « aucun automatisme » (règle 4)", (await threw(() => gl.automations(R)))?.code === EXIT.ERROR);
  tweak((s) => {
    delete s.fail;
    s.projects[R].schedules = [
      { id: 7, description: "Rapport du matin", ref: "principale", cron: "0 8 * * *", active: true, owner: { username: "alice" }, inputs: [{ name: "hv_automation", value: "rapport.yml" }] },
      { id: 8, description: "", ref: "principale", cron: "0 2 * * *", active: false, owner: { username: "alice" }, inputs: [] },
    ];
  });
  const timed = await gl.scheduledAutomations(R);
  check("ce qui tourne seul : chaque programmation, l'automatisme qu'elle lance (sinon le fichier racine), active ou en pause", JSON.stringify(timed) === JSON.stringify([{ path: ".gitlab/ci/rapport.yml", state: "active", description: "Rapport du matin" }, { path: ".gitlab-ci.yml", state: "paused" }]), JSON.stringify(timed));
  check("... la liste de GitLab ne montrant pas ce qu'elle lance, chacune est relue", callsTo("GET", "projects/acme%2Fsite%2Efr/pipeline_schedules/7").length === 1 && callsTo("GET", "projects/acme%2Fsite%2Efr/pipeline_schedules/8").length === 1);
  tweak((s) => (s.fail = { "GET projects/acme/site.fr/pipeline_schedules/8": 500 }));
  check("... une programmation illisible lève, jamais une liste plus courte (règle 4)", (await threw(() => gl.scheduledAutomations(R)))?.code === EXIT.ERROR);
  tweak((s) => {
    delete s.fail;
    s.projects[R].schedules = [];
  });
  check("... aucune programmation : aucune", (await gl.scheduledAutomations(R)).length === 0);

  // What a run left behind, read in the jobs of THAT pipeline.
  put(world({ jobFiles: { "hv-artifacts/env.enc": "contenu chiffré é" } }));
  asOrganisation();
  await gl.writeAutomation(R, ".gitlab/ci/pull-env.yml", markShipped("hv-seal:\n  script:\n    - echo a\nhv-read:\n  script:\n    - echo b\n"));
  run = await gl.runAutomation(R, "pull-env.yml");
  await gl.waitRun(R, run.id);
  tweak((s) => {
    delete s.projects[R].pipelines.at(-1).jobs[0].files;
  });
  const got = await outcome(() => gl.artifact(R, run.id, "env.enc"));
  check("ce qu'un passage a laissé : le fichier tel quel, cherché dans les tâches de CE pipeline, une à une", Buffer.isBuffer(got) && got.equals(Buffer.from("contenu chiffré é", "utf8")), Buffer.isBuffer(got) ? String(got) : JSON.stringify(got));
  const absent = await outcome(() => gl.artifact(R, run.id, "absent.bin"));
  check("... un fichier qu'aucune de ses tâches n'a laissé : aucun", absent === null, JSON.stringify(absent));
  const callsBefore = calls().length;
  check("... un nom qui n'est pas celui d'un fichier est refusé, sans rien demander à GitLab", (await threw(() => gl.artifact(R, run.id, "../cle")))?.code === EXIT.ERROR && calls().length === callsBefore);
  tweak((s) => (s.fail = { "GET projects/acme/site.fr/jobs": 500 }));
  check("... une lecture qui échoue lève, jamais « aucun fichier » (règle 4)", (await threw(() => gl.artifact(R, run.id, "env.enc")))?.code === EXIT.ERROR);

  check("où une personne voit, et retire, ce qu'elle a accordé à un autre service sur GitLab", gl.appInstallationPage({ account: "acme" }) === "https://gitlab.com/-/user_settings/applications");
  });

  await section("Les automatismes de l'organisation, composés avec le module de base (5f-3b)", async () => {
  const { untouchedShipped } = await load("forge/contract.mjs");
  // A database module's declaration, under names of this recette (it is every harness's).
  const DB = { repoSecrets: ["BASE_KEY", "BASE_PROJECT"], branchCopy: { script: "copie-de-branche.mjs", args: ["--name", "dev-{branch}", "--exec", "--"] }, schemaGuard: { script: "garde-du-schema.mjs", args: ["--run", "{run}"], destructive: 7 } };
  check("jamais sans la branche principale lue à la forge, rien n'est rendu", (await threw(() => gl.organisationAutomations({ database: DB })))?.code === EXIT.ERROR);
  const files = gl.organisationAutomations({ branch: "principale", database: DB });
  const F = gl.meta.ciLayout.files;
  const text = Object.fromEntries(files.map((f) => [f.path, f.content]));
  check("les quatre automatismes de l'organisation, sous les noms de la forge, chacun marqué, aucun publié avant la marque", files.map((f) => f.path).join() === [F.production, F.preview, F.write, F.read].join() && files.every((f) => untouchedShipped(f.content) && Array.isArray(f.before) && f.before.length === 0), JSON.stringify(files.map((f) => f.path)));
  const prod = text[F.production];
  check(
    "la mise en production : sur un envoi à la branche principale ou lancée par le harnais, jamais endormie, une à la fois, tout l'historique pour lire le schéma",
    /^hv-deploy:$/m.test(prod) && /\n {2}rules:\n {4}- if: \$HV_PAUSED_DEPLOY == "1"\n {6}when: never\n {4}- if: \$CI_PIPELINE_SOURCE == "push" && \$CI_COMMIT_BRANCH == \$CI_DEFAULT_BRANCH\n {4}- if: \$CI_PIPELINE_SOURCE == "api" && \$CI_COMMIT_BRANCH == \$CI_DEFAULT_BRANCH && \$HV_AUTOMATION == "deploy\.yml"\n/.test(prod) && /\n {2}resource_group: production\n/.test(prod) && /\n {4}GIT_DEPTH: "0"\n/.test(prod) && /\n {2}image: node:22\n/.test(prod),
    prod.slice(0, 2500),
  );
  check(
    "... le verrou de qui publie, lu dans la variable du projet, au nom de qui a lancé le passage",
    prod.includes('ALLOW=",$PROD_ALLOWLIST,"') && prod.includes('*",$GITLAB_USER_LOGIN,"*)') && prod.includes("HV-ERROR $GITLAB_USER_LOGIN n'est pas autorise a publier en production."),
  );
  check(
    "... la recette du projet quand il en a une, sans jamais sortir du passage avant la mise en ligne",
    prod.includes("if [ ! -f docs/recette.md ]; then") && prod.includes("pnpm test ||") && !/^\s*exit 0\s*$/m.test(prod),
  );
  check(
    "... le schéma : le commit d'avant dans les mots de GitLab, une base qu'on ne retrouve pas vérifiée comme un changement, et le garde-fou nommé d'après le passage",
    prod.includes('BEFORE="$CI_COMMIT_BEFORE_SHA"') && prod.includes('! git cat-file -e "$BEFORE^{commit}"') && !/grep -q/.test(prod) && prod.includes('DATABASE_URL="$DATABASE_URL_PROD" node .gitlab/scripts/garde-du-schema.mjs --run "$CI_PIPELINE_ID"') && prod.includes('if [ "$GUARD" = "7" ]; then') && prod.includes('DATABASE_URL="$DATABASE_URL_PROD" pnpm drizzle-kit push --force'),
    prod.slice(2500, 6500),
  );
  check(
    "... puis le script de l'hébergeur, l'adresse du site rendue par le rapport de la tâche",
    /\n {4}- node \.gitlab\/scripts\/host-ci\.mjs deploy --environment production\n {2}artifacts:\n {4}access: developer\n {4}reports:\n {6}dotenv: hv-output\.env\n/.test(prod) && /\n {4}url: \$HV_OUTPUT_URL\n/.test(prod),
  );
  const prev = text[F.preview];
  check(
    "l'aperçu : sur toute autre branche, la copie de la branche lançant elle-même la mise en ligne, l'adresse dans l'environnement de celle-ci seulement",
    /^hv-preview:$/m.test(prev) && prev.includes("SLUG=$(echo \"$CI_COMMIT_REF_NAME\" | tr '/' '-')") && prev.includes('node .gitlab/scripts/copie-de-branche.mjs --name "dev-$SLUG" --exec -- node .gitlab/scripts/host-ci.mjs deploy --environment preview --pass-env DATABASE_URL') && /\n {2}interruptible: true\n/.test(prev),
    prev,
  );
  const write = text[F.write];
  const read = text[F.read];
  check(
    "l'écriture scellée : lancée par le harnais sur toute branche (un collaborateur ne lance rien sur la branche protégée), jamais endormie",
    /^hv-set-env:$/m.test(write) && /\n {4}- if: \$HV_PAUSED_SET_ENV == "1"\n {6}when: never\n {4}- if: \$CI_PIPELINE_SOURCE == "api" && \$HV_AUTOMATION == "set-env\.yml"\n/.test(write) && !/CI_COMMIT_BRANCH/.test(write) && /\n {4}- node \.gitlab\/scripts\/transport\.mjs write-vars\n/.test(write) && !/artifacts:/.test(write),
    write,
  );
  check(
    "la lecture scellée : le message scellé laissé sous le nom que lit le transport, un jour, aux seuls développeurs",
    /^hv-pull-env:$/m.test(read) && /\$HV_AUTOMATION == "pull-env\.yml"/.test(read) && read.includes("- node .gitlab/scripts/transport.mjs read-vars --out hv-artifacts/sealed") && /\n {2}artifacts:\n {4}paths:\n {6}- hv-artifacts\/\n {4}expire_in: 1 day\n {4}access: developer\n/.test(read),
    read,
  );
  const bare = Object.fromEntries(gl.organisationAutomations({ branch: "principale", database: null }).map((f) => [f.path, f.content]));
  check(
    "sans copie ni garde-fou : un changement qui retire quelque chose n'est jamais appliqué seul, et l'aperçu se met en ligne sans copie",
    /HV-ERROR Ce changement de base retire peut-etre des elements[^\n]*\n\s*exit 1\n/.test(bare[F.production]) && !/garde-du-schema|BASE_KEY/.test(bare[F.production]) && /\n {4}- node \.gitlab\/scripts\/host-ci\.mjs deploy --environment preview\n/.test(bare[F.preview]) && !/copie-de-branche|SLUG=/.test(bare[F.preview]),
    bare[F.preview],
  );
  check("... et aucun ne nomme le fournisseur de la base d'aujourd'hui", [...files.map((f) => f.content), ...Object.values(bare)].every((t) => !/neon/i.test(t)));
  const boxed = Object.fromEntries(gl.organisationAutomations({ branch: "principale", database: DB, container: true }).map((f) => [f.path, f.content]));
  check(
    "un hébergeur qui construit une image : Docker pour la mise en ligne et l'aperçu, git en plus pour lire le schéma, rien de plus pour l'écriture et la lecture",
    boxed[F.production].includes("- apk add --no-cache git docker-cli docker-cli-buildx") && boxed[F.preview].includes("- apk add --no-cache docker-cli docker-cli-buildx") && [F.production, F.preview].every((n) => /\n {2}image: node:22-alpine\n {2}services:\n {4}- name: docker:27-dind\n/.test(boxed[n])) && [F.write, F.read].every((n) => /\n {2}image: node:22\n/.test(boxed[n]) && !/docker/.test(boxed[n])),
  );
  check("une déclaration de la base qui n'en est pas une : rien n'est rendu", (await threw(() => gl.organisationAutomations({ branch: "principale", database: { branchCopy: { script: "../ailleurs.mjs", args: [] } } })))?.code === EXIT.ERROR);

  // Played by the stand-in: written by the harness's gesture, run as GitLab runs them.
  put(world({ jobFiles: { "hv-artifacts/sealed": "message scellé pour ce poste" } }));
  asOrganisation();
  for (const f of files) await gl.writeAutomation(R, `.gitlab/ci/${f.path}`, f.content);
  const deployed = await gl.waitDeployment(R, { sha: get().projects[R].branches.principale.at(-1) });
  check("joués par la doublure : un envoi à la branche principale met en production", deployed.state === "success", JSON.stringify(deployed));
  const wrote = await gl.runAutomation(R, F.write, { inputs: { payload: "valeurs-scellees", correlation_id: "abc" } });
  const wroteEnd = await gl.waitRun(R, wrote.id);
  const wrotePipeline = get().projects[R].pipelines.find((p) => String(p.id) === wrote.id);
  check("... l'écriture scellée tourne sa seule tâche, ses entrées reçues", wroteEnd.state === "success" && wrotePipeline?.jobs.map((j) => j.name).join() === "hv-set-env" && JSON.parse(Buffer.from(wrotePipeline.inputs.hv_inputs, "base64").toString("utf8")).payload === "valeurs-scellees", JSON.stringify(wrotePipeline?.jobs?.map((j) => j.name)));
  const readRun = await gl.runAutomation(R, F.read, { inputs: { recipient: "cle-publique-du-poste" } });
  const readEnd = await gl.waitRun(R, readRun.id);
  const sealed = await outcome(() => gl.artifact(R, readEnd.id, "sealed"));
  check("... la lecture scellée laisse son message, repris tel quel comme le fait le transport", readEnd.state === "success" && Buffer.isBuffer(sealed) && sealed.toString("utf8") === "message scellé pour ce poste", Buffer.isBuffer(sealed) ? String(sealed) : JSON.stringify(sealed));
  });

  await section("Une valeur que lit tout collaborateur (5f-3b-3)", async () => {
  // GitLab reserves a project's variables to its Maintainers; a collaborator joins as a Developer
  // (dora, in the group's members).
  put(world());
  asOrganisation();
  // The harness's automations on the default branch: a commit that starts a run would show.
  await gl.writeAutomation(R, DEPLOY, automation("hv-deploy"));
  const pipelinesBefore = get().projects[R].pipelines.length;
  const KEY = "hvt1-public:cle-de-recette";
  const set = await outcome(() => gl.setSharedValue(R, "TRANSPORT_PUBLIC_KEY", KEY));
  const file = get().projects[R].files.principale[".gitlab/shared/TRANSPORT_PUBLIC_KEY"];
  check("posée dans un fichier de la branche principale, que tout Developer lit et que seuls ceux qui publient changent, jamais en variable", set.changed === true && file?.content === `${KEY}\n` && !get().projects[R].variables.TRANSPORT_PUBLIC_KEY, JSON.stringify(set));
  const said = String(get().projects[R].messages?.[file?.commit] ?? "");
  check("... sans lancer de passage : son commit dit [skip ci]", get().projects[R].pipelines.length === pipelinesBefore && /\[skip ci\]/.test(said), said);
  const commits = get().projects[R].branches.principale.length;
  const again = await outcome(() => gl.setSharedValue(R, "TRANSPORT_PUBLIC_KEY", KEY));
  check("... la même valeur reposée : aucun commit", again.changed === false && get().projects[R].branches.principale.length === commits, JSON.stringify(again));
  tweak((st) => (st.me = "dora"));
  asSession();
  const read = await outcome(() => gl.readSharedValue(R, "TRANSPORT_PUBLIC_KEY"));
  check("un collaborateur Developer la lit", read.exists === true && read.value === KEY, JSON.stringify(read));
  e = await threw(() => gl.readVariable(R, "PROD_ALLOWLIST"));
  check("... lui qui ne lit aucune variable du projet : GitLab les réserve aux Maintainers (403, dit)", e?.code === EXIT.ERROR && /403/.test(e.message), e?.message);
  check("une valeur jamais posée est absente, après une lecture qui a répondu", (await outcome(() => gl.readSharedValue(R, "AUTRE_VALEUR"))).exists === false);
  const before = calls().length;
  e = await threw(() => gl.readSharedValue(R, "../.gitlab-ci.yml"));
  check("un nom qui n'est pas celui d'une valeur est refusé, sans rien demander à GitLab", e?.code === EXIT.ERROR && calls().length === before, e?.message);
  asOrganisation();
  e = await threw(() => gl.setSharedValue(R, "TRANSPORT_PUBLIC_KEY", "deux\nlignes"));
  const blank = await threw(() => gl.setSharedValue(R, "TRANSPORT_PUBLIC_KEY", " "));
  check("une valeur sur plusieurs lignes, ou vide, n'est jamais posée", e?.code === EXIT.ERROR && blank?.code === EXIT.ERROR && get().projects[R].files.principale[".gitlab/shared/TRANSPORT_PUBLIC_KEY"]?.content === `${KEY}\n`, e?.message);
  });

  await section("Le transport scellé d'un collaborateur, de bout en bout (5f-3b-3)", async () => {
  const sealedT = await load("host/sealed.mjs");
  const transport = await load("host/transport.mjs");
  const { workBranch } = await load("forge/contract.mjs");
  const PAIR = transport.makeKeyPair();
  // The stand-in plays the read automation: what it finds at the host, sealed for the caller's key.
  process.env.FAKE_GITLAB_TRANSPORT = join(SCRIPTS, "host", "transport.mjs");
  try {
    put(world({ pullData: { values: { NEXT_PUBLIC_URL: "https://site.exemple" }, unreadable: ["SECRET_KEY"] }, address: { url: "https://site.exemple", aliases: [] } }));
    // The project as the administrator sets it: its default branch protected as GitLab protects a
    // new project's, the organisation's automations, the transport key posted for every collaborator.
    tweak((st) => (st.projects[R].protected = { principale: { push: [{ id: 1, access_level: 40 }], merge: [{ id: 2, access_level: 40 }], allow_force_push: false } }));
    asOrganisation();
    for (const a of gl.organisationAutomations({ branch: "principale", database: null })) await gl.writeAutomation(R, `.gitlab/ci/${a.path}`, a.content);
    await gl.setSharedValue(R, transport.PUBLIC_KEY_VARIABLE, PAIR.publicKey);
    const mine = workBranch("dora");
    await gl.createBranch(R, mine);
    tweak((st) => (st.me = "dora"));
    asSession();
    const fg = { module: gl, identity: "session", displayName: gl.meta.displayName };
    const pipelines = () => get().projects[R].pipelines;
    const n0 = pipelines().length;
    const w = await outcome(() => sealedT.writeVarsSealed(fg, R, { vars: { STRIPE_SECRET_KEY: "sk_live_valeur_de_recette" }, environments: ["production"], timeoutSeconds: 5 }));
    const wp = pipelines().slice(n0).at(-1);
    let opened = null;
    try {
      opened = transport.open(JSON.parse(Buffer.from(wp.inputs.hv_inputs, "base64").toString("utf8")).payload, PAIR.privateKey, "write-vars");
    } catch {
      opened = null;
    }
    check("un collaborateur Developer écrit scellé : le passage part de SA branche de travail, la clé du transport lue là où il la lit", w.written?.join() === "STRIPE_SECRET_KEY" && wp?.ref === mine && wp.inputs?.hv_automation === "set-env.yml", JSON.stringify({ w, ref: wp?.ref }));
    check("... seule la clé privée du dépôt l'ouvre, et aucune valeur claire ne passe par GitLab", opened?.vars?.STRIPE_SECRET_KEY === "sk_live_valeur_de_recette" && opened.repository === R && !JSON.stringify(get().calls).includes("sk_live_valeur_de_recette"));
    const n1 = pipelines().length;
    const r = await outcome(() => sealedT.readVarsSealed(fg, R, "production"));
    const rp = pipelines().slice(n1).at(-1);
    check("... et lit scellé, sur sa branche aussi : ce qui revient ne s'ouvre qu'ici", r.values?.NEXT_PUBLIC_URL === "https://site.exemple" && r.unreadable?.join() === "SECRET_KEY" && rp?.ref === mine && !String(rp?.jobs?.[0]?.files?.["hv-artifacts/sealed"] ?? "site.exemple").includes("site.exemple"), JSON.stringify(r));
    e = await threw(() => gl.runAutomation(R, gl.meta.ciLayout.files.read, { ref: "principale", inputs: { recipient: PAIR.publicKey } }));
    check("sur la branche principale protégée, GitLab refuse le passage d'un Developer, et c'est dit", e?.code === EXIT.ERROR && /only for those who may push or merge/.test(e.message) && /nothing was started/.test(e.message), e?.message);
    asOrganisation();
    const admin = { module: gl, identity: "organisation", displayName: gl.meta.displayName };
    const n2 = pipelines().length;
    const addr = await outcome(() => sealedT.readAddressSealed(admin, R));
    check("l'administrateur, avec la clé de l'organisation, part de la branche principale", addr?.url === "https://site.exemple" && pipelines().slice(n2).at(-1)?.ref === "principale", JSON.stringify(addr));
  } finally {
    delete process.env.FAKE_GITLAB_TRANSPORT;
  }
  });

  await section("Les secrets et les variables (règles 2 et 4)", async () => {
  put(world());
  asOrganisation();
  const set = await outcome(() => gl.setSecret(R, "SITE_TOKEN", "jeton-secret-de-recette-123"));
  let v = get().projects[R].variables.SITE_TOKEN;
  check("un secret est une variable masquée ET cachée : GitLab ne la remontre plus jamais", !set?.error && v?.masked === true && v.hidden === true && get().projects[R].secretValues?.SITE_TOKEN === "jeton-secret-de-recette-123", JSON.stringify(set?.error ?? v));
  journal = calls();
  check("sa valeur passe dans le corps de la requête, jamais en argument, et le journal ne la garde pas (règle 2)", journal.every((c) => !c.args.some((x) => x.includes("jeton-secret")) && !String(c.stdin ?? "").includes("jeton-secret")));
  check("la liste des secrets ne donne que des noms", (await gl.secretNames(R)).has("SITE_TOKEN"));
  check("la valeur d'un secret ne se lit jamais, même demandée comme variable", (await threw(() => gl.readVariable(R, "SITE_TOKEN")))?.code === EXIT.ERROR);
  await gl.setSecret(R, "SITE_TOKEN", "un-autre-jeton-de-recette-456");
  check("un secret se remplace (rotation), toujours masqué et caché", get().projects[R].secretValues.SITE_TOKEN === "un-autre-jeton-de-recette-456" && get().projects[R].variables.SITE_TOKEN.hidden === true && !String(calls().at(-2)?.stdin ?? "").includes("un-autre-jeton"));
  const url = await outcome(() => gl.setSecret(R, "DATABASE_URL", "postgres://u:p$w@hote/base?ssl=1&mode=require"));
  v = get().projects[R].variables.DATABASE_URL;
  check("une adresse de base de données, $ ? & = compris, se masque : une valeur brute, jamais lue comme un modèle", !url?.error && v?.hidden === true && v.raw === true && get().projects[R].secretValues?.DATABASE_URL === "postgres://u:p$w@hote/base?ssl=1&mode=require", JSON.stringify(url?.error ?? v));
  e = await threw(() => gl.setSecret(R, "CLE_PRIVEE", "une clé avec des espaces"));
  check("une valeur que GitLab refuse de masquer n'est pas écrite, et c'est dit avec la marche à suivre", e?.code === EXIT.ERROR && /#secrets$/.test(e.procedure ?? "") && /8 characters/.test(e.message) && !get().projects[R].variables.CLE_PRIVEE, e?.message);
  check("une valeur vide n'est jamais écrite", (await threw(() => gl.setSecret(R, "VIDE", "  ")))?.code === EXIT.ERROR && !get().projects[R].variables.VIDE);
  await gl.setVariable(R, "SITE_URL", "https://site.fr");
  check("une variable s'écrit et se relit", JSON.stringify(await gl.readVariable(R, "SITE_URL")) === JSON.stringify({ exists: true, value: "https://site.fr" }) && get().projects[R].variables.SITE_URL.masked === false);
  check("... lue pour toutes les portées d'environnement, jamais une autre par hasard", callsTo("GET", "projects/acme%2Fsite%2Efr/variables/SITE_URL").every((c) => c.args[1].includes("filter%5Benvironment_scope%5D=%2A")));
  check("un secret ne s'écrit jamais par-dessus une variable lisible", (await threw(() => gl.setSecret(R, "SITE_URL", "jeton-secret-de-recette-789")))?.code === EXIT.ERROR && get().projects[R].variables.SITE_URL.value === "https://site.fr");
  check("... ni une variable par-dessus un secret", (await threw(() => gl.setVariable(R, "SITE_TOKEN", "en-clair-1234")))?.code === EXIT.ERROR && get().projects[R].variables.SITE_TOKEN.hidden === true && get().projects[R].secretValues.SITE_TOKEN === "un-autre-jeton-de-recette-456");
  await gl.deleteSecret(R, "SITE_URL");
  check("supprimer un secret du nom d'une variable laisse la variable", get().projects[R].variables.SITE_URL?.value === "https://site.fr");
  check("... et une variable ne se supprime pas comme secret, ni l'inverse", (await threw(() => gl.deleteVariable(R, "SITE_TOKEN")))?.code === EXIT.ERROR && Boolean(get().projects[R].variables.SITE_TOKEN));
  await gl.deleteSecret(R, "SITE_TOKEN");
  check("un secret se supprime, relu absent ; une seconde fois, sans erreur", !get().projects[R].variables.SITE_TOKEN && (await threw(() => gl.deleteSecret(R, "SITE_TOKEN"))) === null);
  await gl.deleteVariable(R, "SITE_URL");
  check("une variable se supprime, relue absente", (await gl.readVariable(R, "SITE_URL")).exists === false);
  tweak((s) => (s.lost = ["POST projects/acme/site.fr/variables"]));
  check("une écriture acceptée et perdue se dit perdue (règle 9)", (await threw(() => gl.setVariable(R, "PERDUE", "x")))?.code === EXIT.ERROR);
  tweak((s) => {
    s.lost = [];
    s.fail = { "GET projects/acme/site.fr/variables": 500 };
  });
  check("une lecture qui échoue n'est jamais « absente » (règle 4)", (await threw(() => gl.readVariable(R, "SITE_URL")))?.code === EXIT.ERROR && (await threw(() => gl.secretNames(R)))?.code === EXIT.ERROR);

  });

  await section("La forge comme horloge : les tâches planifiées (5f-4)", async () => {
  const s = gl.meta.scheduler;
  check(
    "son planificateur : les planifications de GitLab, une heure au plus court (la formule gratuite), des fuseaux, le secret du projet, ses coûts sourcés",
    s?.displayName === "GitLab CI/CD pipeline schedules" && s.minIntervalSeconds === 3600 && s.timezones === true && s.secretName === "CRON_SECRET" && costProblems(s.costs).length === 0 && s.sources.every((u) => /^https:\/\//.test(u)) && [s.delays, s.notifies, s.sleeps, s.monthly].every((t) => typeof t === "string" && t.length > 20),
  );
  const TASK = ".gitlab/ci/cron-digest.yml";
  check("le fichier d'une tâche : un par tâche, dans le dossier des automatismes, et son nom se relit", gl.taskPath("digest") === TASK && gl.taskOf(TASK) === "digest" && gl.taskOf("deploy.yml") === null && gl.taskOf(".gitlab/ci/cron-.yml") === null);
  const text = gl.taskText({ task: "digest", schedule: "0 8 * * *", timezone: "Europe/Paris", url: "https://vitrine.example/api/cron/digest" });
  check(
    "il appelle la route avec le secret du projet, lancé par sa planification ou par le harnais, jamais par un envoi, sans copier le dépôt",
    /^hv-cron-digest:$/m.test(text) && text.includes('$CI_PIPELINE_SOURCE == "schedule" || $CI_PIPELINE_SOURCE == "api") && $HV_AUTOMATION == "cron-digest.yml"') && !/"push"/.test(text) && text.includes('"https://vitrine.example/api/cron/digest"') && /CRON_SECRET/.test(text) && /GIT_STRATEGY: none/.test(text) && /\n {2}image: node:22\n/.test(text),
    text,
  );
  check("... et il se relit : sa planification, son fuseau, son adresse, lancé aussi à la main", JSON.stringify(gl.readTask(text)) === JSON.stringify({ schedule: "0 8 * * *", timezone: "Europe/Paris", url: "https://vitrine.example/api/cron/digest", byHand: true }) && gl.readTask(gl.taskText({ task: "digest", schedule: "0 8 * * *", url: "https://vitrine.example/api/cron/digest" }))?.timezone === null && gl.readTask("hv-deploy:\n  script: []\n") === null);
  const refusals = [
    { task: "Digest", schedule: "0 8 * * *", url: "https://vitrine.example/api/cron/Digest" },
    { task: "digest", schedule: "0 8 * *", url: "https://vitrine.example/api/cron/digest" },
    { task: "digest", schedule: "0 8 * * *", timezone: "Paris; rm", url: "https://vitrine.example/api/cron/digest" },
    { task: "digest", schedule: "0 8 * * *", url: "https://vitrine.example/api/cron/autre" },
  ];
  const passed = [];
  for (const job of refusals) if ((await threw(() => gl.taskText(job)))?.code !== EXIT.ERROR) passed.push(JSON.stringify(job));
  check("une valeur qui ne passe pas lève, rien n'est écrit (un nom, une planification, un fuseau, une adresse d'ailleurs)", passed.length === 0, passed.join(" | "));

  // The schedule beside the file, made in the name of whoever acts.
  put(world());
  asOrganisation();
  let armed = await outcome(() => gl.armSchedule(R, TASK, { schedule: "0 8 * * *", timezone: "Europe/Paris", label: "digest" }));
  const sent = bodyOf(callsTo("POST", "projects/acme%2Fsite%2Efr/pipeline_schedules").at(-1));
  check(
    "armée : la planification est faite à la forge, sur la branche principale lue, au nom de qui agit, l'automatisme nommé par une ENTRÉE",
    armed.armed === true && armed.state === "active" && typeof armed.nextRunAt === "string" && armed.owner === "acme-robot" && sent?.ref === "principale" && sent.cron === "0 8 * * *" && sent.cron_timezone === "Europe/Paris" && sent.description === "Hypervibe: digest (cron-digest.yml)" && JSON.stringify(sent.inputs) === JSON.stringify([{ name: "hv_automation", value: "cron-digest.yml" }]) && !("variables" in sent),
    JSON.stringify({ armed, sent }),
  );
  armed = await outcome(() => gl.armSchedule(R, TASK, { schedule: "30 7 * * *", label: "digest" }));
  const kept = get().projects[R].schedules ?? [];
  check("armée de nouveau : la même planification remise au niveau, jamais une seconde, en UTC sans fuseau", kept.length === 1 && kept[0].cron === "30 7 * * *" && kept[0].cron_timezone === "UTC" && callsTo("PUT", `projects/acme%2Fsite%2Efr/pipeline_schedules/${kept[0].id}`).length === 1 && armed.armed === true, JSON.stringify({ armed, kept }));
  tweak((st) => (st.projects[R].schedules[0].active = false));
  armed = await outcome(() => gl.armSchedule(R, TASK, { schedule: "30 7 * * *", label: "digest" }));
  check("... une planification qu'une personne a mise en pause le reste", armed.state === "paused" && get().projects[R].schedules[0].active === false, JSON.stringify(armed));
  tweak((st) => {
    st.groups.acme.members.carla = 40;
    st.projects[R].schedules[0].owner = { id: 13, username: "carla", name: "carla", state: "active" };
  });
  armed = await outcome(() => gl.armSchedule(R, TASK, { schedule: "30 7 * * *", label: "digest" }));
  check("... celle d'un autre est d'abord reprise : GitLab ne laisse que son propriétaire la changer, et prévient désormais qui agit", armed.owner === "acme-robot" && callsTo("POST", `projects/acme%2Fsite%2Efr/pipeline_schedules/${kept[0].id}/take_ownership`).length === 1, JSON.stringify(armed));

  // Who may make one, and how many.
  tweak((st) => (st.projects[R].protected = { principale: { push: [{ id: 1, access_level: 40 }], merge: [{ id: 2, access_level: 40 }], allow_force_push: false } }));
  tweak((st) => (st.me = "dora"));
  asSession();
  e = await threw(() => gl.armSchedule(R, ".gitlab/ci/cron-veille.yml", { schedule: "0 6 * * *", label: "veille" }));
  check(
    "un Developer sur la branche principale protégée : GitLab ne lui fait aucune planification, et c'est dit avec qui la fait",
    e?.code === EXIT.NOT_CONFIGURED && e.reason === "no-schedule-right" && /#scheduled-tasks$/.test(e.procedure ?? "") && (get().projects[R].schedules ?? []).length === 1,
    e?.message,
  );
  asOrganisation();
  tweak((st) => {
    for (let i = 0; i < 9; i += 1) st.projects[R].schedules.push({ id: 9000 + i, description: `La mienne ${i}`, ref: "refs/heads/principale", cron: "0 1 * * *", cron_timezone: "UTC", active: true, owner: { id: 15, username: "dora", state: "active" }, inputs: [] });
  });
  e = await threw(() => gl.armSchedule(R, ".gitlab/ci/cron-veille.yml", { schedule: "0 6 * * *", label: "veille" }));
  check("la onzième planification d'un projet gratuit : refusée par GitLab, et dite, rien n'est fait", e?.code === EXIT.ERROR && e.reason === "schedules-full" && get().projects[R].schedules.length === 10, e?.message);
  check("une valeur qui ne passe pas lève, sans rien demander à GitLab", await (async () => {
    const before = calls().length;
    const bad = [
      await threw(() => gl.armSchedule(R, TASK, { schedule: "toutes les heures", label: "digest" })),
      await threw(() => gl.armSchedule(R, TASK, { schedule: "0 8 * * *", timezone: "Paris; rm", label: "digest" })),
      await threw(() => gl.armSchedule(R, "../.gitlab-ci.yml", { schedule: "0 8 * * *", label: "digest" })),
      await threw(() => gl.armSchedule(R, TASK, { schedule: "0 8 * * *", label: "" })),
    ];
    return bad.every((x) => x?.code === EXIT.ERROR) && calls().length === before;
  })());

  // The tasks GitLab carries: the files of the default branch, each with the schedule that runs it.
  put(world());
  asOrganisation();
  const job = (task) => ({ task, schedule: "0 8 * * *", url: `https://vitrine.example/api/cron/${task}` });
  // Written as the clock's tasks reach the default branch: with the root file that includes them.
  for (const name of ["digest", "veille", "rappel", "ancien"]) await gl.writeAutomation(R, gl.taskPath(name), markShipped(gl.taskText(job(name))));
  await gl.armSchedule(R, gl.taskPath("digest"), { schedule: "0 8 * * *", label: "digest" });
  await gl.armSchedule(R, gl.taskPath("veille"), { schedule: "0 8 * * *", label: "veille" });
  await gl.armSchedule(R, gl.taskPath("rappel"), { schedule: "0 8 * * *", label: "rappel" });
  tweak((st) => {
    const [, veille, rappel] = st.projects[R].schedules;
    veille.active = false;
    rappel.active = false;
    // GitLab switched it off by itself: its owner left the project.
    rappel.owner = { id: 12, username: "bob", name: "bob", state: "active" };
    // A schedule made in GitLab's page, renamed: found by its input.
    st.projects[R].schedules.push({ id: 9100, description: "Rapport du matin", ref: "refs/heads/principale", cron: "0 7 * * *", cron_timezone: "UTC", active: true, created_at: "2026-10-01T00:00:00Z", owner: { id: 14, username: "acme-robot", state: "active" }, inputs: [{ name: "hv_automation", value: "cron-ancien.yml" }] });
  });
  const tasks = await outcome(() => gl.scheduledTasks(R));
  const states = Array.isArray(tasks) ? tasks.map((t) => `${t.task}:${t.state}`).sort().join() : JSON.stringify(tasks);
  check("les tâches de la branche principale, chacune dans l'état de sa planification : active, en pause, endormie par GitLab, retrouvée par son entrée", states === "ancien:active,digest:active,rappel:asleep,veille:paused", states);
  await gl.writeAutomation(R, gl.taskPath("orpheline"), markShipped(gl.taskText(job("orpheline"))));
  const lone = await outcome(() => gl.task(R, "orpheline"));
  check("un fichier publié dont GitLab ne garde aucune planification : non armée", lone?.state === "unarmed" && lone.task === "orpheline", JSON.stringify(lone));
  check("une tâche absente : null, après une lecture réussie", (await outcome(() => gl.task(R, "aucune"))) === null);
  tweak((st) => (st.fail = { "GET projects/acme/site.fr/pipeline_schedules": 500 }));
  check("des planifications illisibles : la lecture échoue, jamais « aucune » (règle 4)", (await threw(() => gl.scheduledTasks(R)))?.code === EXIT.ERROR);
  tweak((st) => delete st.fail);

  // Its runs, THIS run, its pause.
  const digestId = get().projects[R].schedules[0].id;
  tweak((st) => {
    const base = { project_id: st.projects[R].id, ref: "principale", sha: "a".repeat(40), web_url: "https://gitlab.com/x", jobs: [] };
    st.projects[R].pipelines.push(
      { ...base, id: 7001, status: "success", source: "schedule", name: "cron-digest.yml", pipeline_schedule_id: digestId, created_at: "2026-10-09T08:00:00.000Z" },
      { ...base, id: 7002, status: "failed", source: "schedule", name: "cron-digest.yml", pipeline_schedule_id: digestId, created_at: "2026-10-10T08:00:00.000Z" },
      { ...base, id: 7003, status: "running", source: "schedule", name: "cron-digest.yml", pipeline_schedule_id: digestId, created_at: "2026-10-11T08:00:00.000Z" },
      { ...base, id: 7004, status: "success", source: "api", name: "cron-digest.yml", created_at: "2026-10-11T09:00:00.000Z" },
    );
  });
  const runs = await outcome(() => gl.taskRuns(R, "digest"));
  check("ses passages : ceux de sa planification, le plus récent d'abord, réussi, échoué, en cours", JSON.stringify(runs) === JSON.stringify([{ at: "2026-10-11T08:00:00.000Z", ok: null }, { at: "2026-10-10T08:00:00.000Z", ok: false }, { at: "2026-10-09T08:00:00.000Z", ok: true }]), JSON.stringify(runs));
  const latest = await outcome(() => gl.taskRuns(R, "digest", { limit: 1 }));
  check("... et pas plus que demandé : les plus récents, jamais les plus anciens", JSON.stringify(latest) === JSON.stringify([{ at: "2026-10-11T08:00:00.000Z", ok: null }]), JSON.stringify(latest));
  const all = await outcome(() => gl.taskRuns(R, "digest", { limit: 2, anyStart: true }));
  check("... avec ceux que le harnais a lancés quand on les demande", Array.isArray(all) && all.map((x) => x.at).join() === "2026-10-11T09:00:00.000Z,2026-10-11T08:00:00.000Z", JSON.stringify(all));
  const run = await outcome(() => gl.runTask(R, "digest"));
  const startedRun = bodyOf(callsTo("POST", "projects/acme%2Fsite%2Efr/pipeline").at(-1));
  check("CE passage à la main : lancé par l'API avec l'entrée de la tâche, sur la branche principale, et suivi", /^\d+$/.test(String(run?.id)) && startedRun?.ref === "principale" && startedRun.inputs?.hv_automation === "cron-digest.yml" && (await gl.waitRun(R, run.id)).state === "success", JSON.stringify({ run, startedRun }));
  tweak((st) => (st.projects[R].schedules[0].owner = { id: 13, username: "carla", name: "carla", state: "active" }));
  tweak((st) => (st.groups.acme.members.carla = 40));
  let en = await outcome(() => gl.setTaskEnabled(R, "digest", false));
  check("une tâche mise en pause : la planification reprise si elle est à un autre, puis relue", en.enabled === false && get().projects[R].schedules[0].active === false && get().projects[R].schedules[0].owner.username === "acme-robot", JSON.stringify(en));
  en = await outcome(() => gl.setTaskEnabled(R, "digest", true));
  check("... et réveillée, relue", en.enabled === true && get().projects[R].schedules[0].active === true, JSON.stringify(en));
  e = await threw(() => gl.setTaskEnabled(R, "orpheline", true));
  check("... une tâche sans planification : rien n'est changé, et ce qui la refait est nommé", e?.code === EXIT.NOT_FOUND && e.reason === "unarmed" && /register/.test(e.message), e?.message);
  check("où ses passages se lisent : les planifications du projet", gl.tasksPage(R) === "https://gitlab.com/acme/site.fr/-/pipeline_schedules");
  check("GitLab ne tient aucun droit d'écrire un automatisme à part du droit de pousser : il ne le dit pas, jamais deviné", (await gl.mayWriteAutomations()) === null);

  // Disarmed.
  const left = get().projects[R].schedules.length;
  let gone = await outcome(() => gl.disarmSchedule(R, gl.taskPath("digest")));
  check("désarmée : sa planification retirée de GitLab, relue absente, la tâche ne tourne plus quel que soit son fichier", gone.disarmed === true && gone.apart === true && get().projects[R].schedules.length === left - 1 && !get().projects[R].schedules.some((x) => x.id === digestId), JSON.stringify(gone));
  gone = await outcome(() => gl.disarmSchedule(R, gl.taskPath("digest")));
  check("... une planification déjà partie n'est pas une erreur", gone.disarmed === false && gone.apart === true, JSON.stringify(gone));
  });

  await section("Le veilleur de l'horloge (5f-4b)", async () => {
  const Wt = gl.meta.watch;
  check(
    "son veilleur : un projet à lui, un automatisme, toutes les trois heures à l'heure pile, sa clé dans une variable du projet, qui GitLab prévient et où se règle son courriel",
    Wt?.repository === "hypervibe-clock-watch" && Wt.file === "clock-watch.yml" && Wt.schedule === "0 */3 * * *" && Wt.secret === "CLOCK_TOKEN" && /owner of its schedule/.test(Wt.notifies) && Wt.notificationsPage === "https://gitlab.com/-/profile/notifications",
  );
  const WATCHED = { provider: "cloudflare-worker", space: "compte-1", id: "horloge-1", everySeconds: 10800, notifies: "jean.dupont" };
  // A GitLab account may carry a dot: the watch is written for it, never refused (its own check, so
  // that a refusal is named, and the section goes on).
  let text = "";
  let dotRefused = null;
  try {
    text = gl.watchText(WATCHED);
  } catch (err) {
    dotRefused = err?.message ?? String(err);
  }
  check("le veilleur s'écrit pour un compte GitLab à point (jean.dupont)", dotRefused === null, dotRefused ?? "");
  check(
    "son automatisme : lancé par sa planification ou par le harnais, en Node, le script de l'horloge, ce qu'il veille écrit, un seul à la fois, sa clé jamais dans le fichier",
    gl.watchPath() === ".gitlab/ci/clock-watch.yml" && /^hv-clock-watch:$/m.test(text) && text.includes('$CI_PIPELINE_SOURCE == "schedule" || $CI_PIPELINE_SOURCE == "api") && $HV_AUTOMATION == "clock-watch.yml"') && /\n {2}image: node:22\n/.test(text) && text.includes("- node .gitlab/scripts/clock-watch.mjs") && text.includes('CLOCK_PROVIDER: "cloudflare-worker"') && text.includes('CLOCK_WATCH_SINCE: ""') && /resource_group: clock-watch/.test(text) && !/\{\{[A-Z]+\}\}/.test(text) && !/CLOCK_TOKEN:/.test(text),
    text,
  );
  check("... et il se relit, un compte à point compris", JSON.stringify(gl.readWatch(text)) === JSON.stringify({ schedule: "0 */3 * * *", ...WATCHED }) && gl.readWatch("hv-deploy:\n  script: []\n") === null, JSON.stringify(gl.readWatch(text)));
  const refusals = [{ ...WATCHED, provider: "Cloudflare" }, { ...WATCHED, id: "horloge; rm" }, { ...WATCHED, everySeconds: 1800 }, { ...WATCHED, notifies: "jean dupont" }, { ...WATCHED, schedule: "toutes les heures" }];
  const passed = [];
  for (const w of refusals) if ((await threw(() => gl.watchText(w)))?.code !== EXIT.ERROR) passed.push(JSON.stringify(w));
  check("une valeur qui ne passe pas lève, rien n'est écrit (une horloge, un identifiant, un pas sous l'heure, un compte, un horaire)", passed.length === 0, passed.join(" | "));

  put(world());
  asOrganisation();
  check("pas de veilleur : null, après une lecture réussie", (await outcome(() => gl.watchAutomation(R))) === null);
  await gl.writeAutomation(R, gl.watchPath(), markShipped(text));
  let auto = await outcome(() => gl.watchAutomation(R));
  check("son automatisme publié sans planification : non armé", auto?.state === "unarmed" && gl.readWatch(auto.text)?.id === "horloge-1", JSON.stringify(auto));
  await gl.armSchedule(R, gl.watchPath(), { schedule: "0 */3 * * *", label: "clock watch" });
  auto = await outcome(() => gl.watchAutomation(R));
  check("... armé : actif, avec ses dates", auto?.state === "active" && typeof auto.createdAt === "string", JSON.stringify(auto));
  const run = await outcome(() => gl.runWatch(R));
  const started = bodyOf(callsTo("POST", "projects/acme%2Fsite%2Efr/pipeline").at(-1));
  check("CE passage à la main : lancé par l'API avec l'entrée du veilleur, et suivi", /^\d+$/.test(String(run?.id)) && started?.inputs?.hv_automation === "clock-watch.yml" && (await gl.waitRun(R, run.id)).state === "success", JSON.stringify({ run, started }));
  const wid = get().projects[R].schedules.find((x) => /clock-watch\.yml/.test(x.description)).id;
  tweak((st) => {
    const base = { project_id: st.projects[R].id, ref: "principale", sha: "b".repeat(40), web_url: "https://gitlab.com/x", jobs: [] };
    st.projects[R].pipelines.push({ ...base, id: 8001, status: "failed", source: "schedule", name: "clock-watch.yml", pipeline_schedule_id: wid, created_at: "2026-10-11T06:00:00.000Z" });
  });
  const runs = await outcome(() => gl.watchRuns(R, { limit: 3 }));
  check("ses passages : ceux de sa planification, jamais celui lancé à la main", JSON.stringify(runs) === JSON.stringify([{ at: "2026-10-11T06:00:00.000Z", ok: false }]), JSON.stringify(runs));

  // Who GitLab tells: the owner of the schedule.
  tweak((st) => {
    st.groups.acme.members.carla = 40;
    const s = st.projects[R].schedules.find((x) => x.id === wid);
    s.owner = { id: 13, username: "carla", name: "carla", state: "active" };
    s.active = false;
  });
  let told = await outcome(() => gl.notifyMe(R));
  const after = get().projects[R].schedules.find((x) => x.id === wid);
  check(
    "se faire prévenir : la planification reprise au nom de qui agit, et réveillée si elle dormait, relue",
    told.awake === true && told.state === "active" && after?.owner?.username === "acme-robot" && after.active === true && callsTo("POST", `projects/acme%2Fsite%2Efr/pipeline_schedules/${wid}/take_ownership`).length === 1,
    JSON.stringify(told),
  );
  tweak((st) => (st.projects[R].schedules = st.projects[R].schedules.filter((x) => x.id !== wid)));
  told = await outcome(() => gl.notifyMe(R));
  check("... un veilleur sans planification : dit, jamais réveillé à l'aveugle", told.awake === false && told.state === "unarmed", JSON.stringify(told));
  check("ses pages : les variables du projet, ses planifications", gl.secretsPage(R) === "https://gitlab.com/acme/site.fr/-/settings/ci_cd#js-cicd-variables-settings" && gl.watchPage(R) === "https://gitlab.com/acme/site.fr/-/pipeline_schedules");
  });

  await section("L'export de la semaine d'une base, dans le dépôt du projet (étape 6)", async () => {
  put(world());
  asOrganisation();
  const WANTED = { schedule: "0 3 * * 1", timezone: "Europe/Paris", script: "db-export.mjs", env: ["DB_EXPORT_URL", "DB_EXPORT_S3_BUCKET"] };
  const text = gl.exportText(WANTED);
  check("pas d'export : null, après une lecture réussie", (await outcome(() => gl.exportAutomation(R))) === null);
  await gl.writeAutomation(R, gl.exportPath(), markShipped(text));
  let auto = await outcome(() => gl.exportAutomation(R));
  check("son automatisme publié sans planification : non armé", auto?.state === "unarmed" && gl.readExport(auto.text)?.script === "db-export.mjs", JSON.stringify(auto));
  const armed = await gl.armSchedule(R, gl.exportPath(), { schedule: WANTED.schedule, timezone: WANTED.timezone, label: "database export" });
  auto = await outcome(() => gl.exportAutomation(R));
  const sched = get().projects[R].schedules.find((x) => /db-export\.yml/.test(x.description));
  check("... armé depuis ce qu'il dit : son horaire, son fuseau, sur la branche par défaut, actif", armed.armed === true && auto?.state === "active" && sched?.cron === "0 3 * * 1" && sched?.cron_timezone === "Europe/Paris" && ["principale", "refs/heads/principale"].includes(sched?.ref), JSON.stringify({ armed, state: auto?.state, sched: sched && { cron: sched.cron, tz: sched.cron_timezone, ref: sched.ref, active: sched.active } }));
  const run = await outcome(() => gl.runExport(R));
  const started = bodyOf(callsTo("POST", "projects/acme%2Fsite%2Efr/pipeline").at(-1));
  check("CE passage à la main : lancé par l'API avec l'entrée de l'export, et suivi", /^\d+$/.test(String(run?.id)) && started?.inputs?.hv_automation === "db-export.yml" && (await gl.waitRun(R, run.id)).state === "success", JSON.stringify({ run, started }));
  tweak((st) => {
    const base = { project_id: st.projects[R].id, ref: "principale", sha: "c".repeat(40), web_url: "https://gitlab.com/x", jobs: [] };
    st.projects[R].pipelines.push({ ...base, id: 9001, status: "success", source: "schedule", name: "db-export.yml", pipeline_schedule_id: sched.id, created_at: "2026-10-12T03:00:00.000Z" });
  });
  const runs = await outcome(() => gl.exportRuns(R, { limit: 3 }));
  check("ses passages : ceux de sa planification, jamais celui lancé à la main", JSON.stringify(runs) === JSON.stringify([{ at: "2026-10-12T03:00:00.000Z", ok: true }]), JSON.stringify(runs));
  check("la page de sa planification et de son dernier passage", gl.exportPage(R) === "https://gitlab.com/acme/site.fr/-/pipeline_schedules");
  });

  await section("Qui peut publier (règle 8)", async () => {
  put(world());
  asOrganisation();
  let pub = await gl.grantPublish(R, "bob");
  check("le droit de publier se donne, relu", pub.changed === true && JSON.stringify(pub.publishers) === '["bob"]' && get().projects[R].variables[PUBLISH_LIST].value === "bob");
  await gl.grantPublish(R, "carla");
  check("... une seconde personne s'ajoute, la première gardée", JSON.stringify(await gl.publishers(R)) === '["bob","carla"]');
  check("... le redonner ne change rien", (await gl.grantPublish(R, "bob")).changed === false);
  pub = await gl.revokePublish(R, "bob");
  check("il se retire, relu", pub.changed === true && JSON.stringify(pub.publishers) === '["carla"]');
  pub = await gl.revokePublish(R, "carla");
  check("... la liste vidée n'est plus une variable du tout : personne ne publie", pub.changed === true && pub.publishers.length === 0 && !get().projects[R].variables[PUBLISH_LIST]);
  check("qui ne figure pas sur la liste ne peut pas publier", (await gl.mayPublish(R, { login: "bob" })).may === false);
  tweak((s) => (s.fail = { "GET projects/acme/site.fr/variables": 500 }));
  const may = await gl.mayPublish(R, { login: "bob" });
  check("... une liste illisible ne dit ni oui ni non : la barrière du déploiement décide (règle 4)", may.may === null && may.login === "bob", JSON.stringify(may));
  // GitLab's own barrier first (lot 7, 5f-5c): the default branch's rule, which every member reads,
  // and the account's role; the list only for who may update that branch.
  tweak((s) => {
    s.fail = {};
    s.projects[R].protected = { principale: { push: [{ id: 901, access_level: 40 }], merge: [{ id: 902, access_level: 40 }], allow_force_push: false } };
    s.projects[R].members.bob = { level: 30, membership: "active" };
  });
  await gl.grantPublish(R, "bob");
  check("un Developer ne publie pas, même sur la liste : la branche par défaut ne lui laisse ni pousser ni fusionner", (await gl.mayPublish(R, { login: "bob" })).may === false);
  tweak((s) => (s.projects[R].members.bob.level = 40));
  check("... un Maintainer sur la liste publie", (await gl.mayPublish(R, { login: "bob" })).may === true);
  tweak((s) => (s.fail = { "GET projects/acme/site.fr/variables": 500 }));
  check("... pour lui, une liste illisible ne dit ni oui ni non", (await gl.mayPublish(R, { login: "bob" })).may === null);
  tweak((s) => {
    s.fail = {};
    s.projects[R].members.bob.level = 30;
    s.projects[R].protected.principale.merge = [{ id: 903, user_id: 12 }];
  });
  check("... une règle qui nomme des personnes n'est pas jugée ici : la liste décide", (await gl.mayPublish(R, { login: "bob" })).may === true);
  tweak((s) => (s.projects[R].protected.principale = { push: [{ id: 904, access_level: 30 }], merge: [{ id: 905, access_level: 40 }], allow_force_push: false }));
  check("... une branche qui laisse pousser les Developers : la liste décide", (await gl.mayPublish(R, { login: "bob" })).may === true);
  tweak((s) => {
    s.projects[R].protected.principale = { push: [{ id: 901, access_level: 40 }], merge: [{ id: 902, access_level: 40 }], allow_force_push: false };
    s.fail = { "GET projects/acme/site.fr/protected_branches/principale": 500 };
  });
  check("... une règle de branche illisible n'est pas un non : la liste décide", (await gl.mayPublish(R, { login: "bob" })).may === true);
  tweak((s) => {
    s.fail = {};
    s.me = "bob";
  });
  asSession();
  const before = calls().length;
  const mine = await gl.mayPublish(R);
  check("un Developer lit son propre droit sans la liste, qu'il ne peut pas lire : non", mine.may === false && mine.login === "bob" && !calls().slice(before).some((c) => /\/variables/.test(String(c.args[1] ?? ""))), JSON.stringify(mine));

  });

  await section("Les accès (règle 9)", async () => {
  put(world());
  tweak((s) => {
    s.projects[R].members = { bob: { level: 30, state: "active" } };
    s.projects[R].invitations = [{ invite_email: "eve@exemple.fr", access_level: 30, created_at: "2026-10-01T00:00:00Z" }];
  });
  asOrganisation();
  let people = await gl.collaborators(R);
  const one = (login) => people.find((x) => x.login === login);
  check("les membres du projet, ceux de son groupe, et les invitations en attente, chacun avec son rôle", one("bob")?.role === "developer" && one("bob").push === true && !one("bob").inherited && one("dora")?.inherited === true && one("acme-robot")?.role === "owner" && people.some((x) => x.email === "eve@exemple.fr" && x.pending === true), JSON.stringify(people));
  check("les rôles de GitLab, dans ses mots", JSON.stringify(await gl.roles(R)) === '["guest","planner","reporter","developer","maintainer"]');
  let add = await gl.addCollaborator(R, "carla");
  check("un collaborateur entre comme Developer : il pousse ses branches, il ne fusionne pas dans la principale", add.state === "added" && add.role === "developer" && get().projects[R].members.carla?.level === 30, JSON.stringify(add));
  add = await outcome(() => gl.addCollaborator(R, "carla", { role: "reporter" }));
  check("... déjà là, son rôle change, relu", add.role === "reporter" && get().projects[R].members.carla.level === 20, JSON.stringify(add));
  check("un rôle que GitLab ne donne pas est refusé, rien ne change", (await threw(() => gl.addCollaborator(R, "carla", { role: "owner" })))?.code === EXIT.ERROR && get().projects[R].members.carla.level === 20);
  check("un compte inconnu de GitLab est absent (code 4)", (await threw(() => gl.addCollaborator(R, "personne")))?.code === EXIT.NOT_FOUND);
  tweak((s) => (s.seatsFull = true));
  add = await gl.addCollaborator(R, "alice");
  check("un groupe sans place libre fait attendre la personne : dite invitée, en attente", add.state === "invited" && add.awaiting === true && (await gl.collaborators(R)).find((x) => x.login === "alice")?.pending === true, JSON.stringify(add));
  tweak((s) => {
    s.seatsFull = false;
    s.freeLimitReached = true;
  });
  e = await threw(() => gl.addCollaborator(R, "dora"));
  check("un groupe gratuit qui a ses cinq personnes refuse la sixième : dit, avec la marche à suivre", e?.code === EXIT.ERROR && /five people/.test(e.message) && /#collaborators$/.test(e.procedure ?? ""), e?.message);
  tweak((s) => (s.freeLimitReached = false));
  let rm = await gl.removeCollaborator(R, "carla");
  check("un membre du projet se retire, relu absent", rm.state === "removed" && !get().projects[R].members.carla);
  e = await threw(() => gl.removeCollaborator(R, "dora"));
  check("un membre du groupe s'en retire par le groupe : refusé ici, rien ne change", e?.code === EXIT.ERROR && /#people$/.test(e.procedure ?? "") && (await gl.collaborators(R)).some((x) => x.login === "dora"), e?.message);
  rm = await gl.removeCollaborator(R, "eve@exemple.fr");
  check("une invitation en attente s'annule", rm.state === "removed" && get().projects[R].invitations.length === 0);
  tweak((s) => (s.lost = ["DELETE projects/acme/site.fr/members"]));
  check("un retrait accepté et jamais fait se dit non fait (règle 9)", (await threw(() => gl.removeCollaborator(R, "bob")))?.code === EXIT.ERROR);
  tweak((s) => {
    s.lost = [];
    s.pageFails = { "projects/acme/site.fr/members/all": 1 };
  });
  check("une liste des accès qui échoue n'est jamais une liste plus courte (règle 4)", (await threw(() => gl.collaborators(R)))?.code === EXIT.ERROR);

  });

  await section("Les gens de l'organisation (règle 9)", async () => {
  put(world());
  tweak((s) => {
    s.groups.acme.invitations = [{ invite_email: "eve@exemple.fr", access_level: 30, created_at: "2026-10-01T00:00:00Z" }];
    s.groups.acme.members.dora = 40;
  });
  asOrganisation();
  const everyone = await gl.members("acme");
  check("les membres du groupe et les invitations en attente, chacun avec son rôle dans l'organisation : seul un Owner l'administre", everyone.some((m) => m.login === "acme-robot" && m.role === "admin" && !m.pending) && everyone.some((m) => m.login === "dora" && m.role === "member" && !m.pending) && everyone.some((m) => m.email === "eve@exemple.fr" && m.pending && m.invitation === "eve@exemple.fr"), JSON.stringify(everyone));
  let r = await outcome(() => gl.inviteMember("acme", { login: "carla" }));
  check("quelqu'un qui a un compte entre aussitôt dans le groupe, en lecture, comme Reporter (décision 8, revue finale 5.M1)", r.state === "added" && get().groups.acme.members.carla === 20, JSON.stringify(r));
  let seen = (await gl.collaborators(R)).find((c) => c.login === "carla");
  check("... un membre à qui aucun projet n'est ouvert lit les projets du groupe, n'y pousse sur aucun", seen?.inherited === true && seen.role === "reporter" && seen.push === false, JSON.stringify(seen));
  await gl.addCollaborator(R, "carla");
  seen = (await gl.collaborators(R)).find((c) => c.login === "carla");
  check("... et devient Developer d'un projet quand il lui est ouvert, celui-là seul", seen?.role === "developer" && seen.push === true && !seen.inherited && !(await gl.collaborators("acme/web/vitrine")).some((c) => c.login === "carla" && c.push), JSON.stringify(seen));
  r = await outcome(() => gl.inviteMember("acme", { login: "bob", role: "admin" }));
  check("... un administrateur, comme Owner du groupe", r.state === "added" && get().groups.acme.members.bob === 50, JSON.stringify(r));
  r = await outcome(() => gl.inviteMember("acme", { email: "zoe@exemple.fr" }));
  check("une adresse sans compte est invitée, l'invitation connue par son adresse, relue", r.state === "invited" && r.id === "zoe@exemple.fr" && get().groups.acme.invitations.some((i) => i.invite_email === "zoe@exemple.fr"), JSON.stringify(r));
  tweak((s) => {
    s.users.erwan = { id: 77, email: "erwan@exemple.fr" };
    s.users.dora = { ...(s.users.dora ?? { id: 78 }), email: "dora@exemple.fr" };
  });
  r = await outcome(() => gl.inviteMember("acme", { email: "Erwan@exemple.fr" }));
  check("l'adresse d'un compte qui existe : GitLab l'ajoute aussitôt au groupe, sans invitation, et c'est dit « entré », son compte nommé (revue finale 5.7)", r.state === "added" && r.login === "erwan" && get().groups.acme.members.erwan !== undefined && !get().groups.acme.invitations.some((i) => i.invite_email === "Erwan@exemple.fr"), JSON.stringify(r));
  r = await outcome(() => gl.inviteMember("acme", { email: "dora@exemple.fr" }));
  check("... l'adresse d'un membre : « déjà là », rien d'envoyé, jamais un échec", r.state === "member" && !get().groups.acme.invitations.some((i) => i.invite_email === "dora@exemple.fr"), JSON.stringify(r));
  tweak((s) => (s.inviteRefused = "Email has already been taken"));
  e = await threw(() => gl.inviteMember("acme", { email: "yves@exemple.fr" }));
  check("une invitation que GitLab refuse dans son corps, même sous un 201, n'est jamais dite envoyée", e?.code === EXIT.ERROR && /already been taken/.test(e.message) && !get().groups.acme.invitations.some((i) => i.invite_email === "yves@exemple.fr"), e?.message);
  tweak((s) => {
    delete s.inviteRefused;
    s.freeLimitReached = true;
  });
  e = await threw(() => gl.inviteMember("acme", { login: "alice" }));
  check("un groupe gratuit qui a ses cinq personnes refuse la sixième : dit, avec la marche à suivre", e?.code === EXIT.ERROR && /five people/.test(e.message) && /#collaborators$/.test(e.procedure ?? ""), e?.message);
  tweak((s) => {
    s.freeLimitReached = false;
    s.lost = ["POST groups/acme/invitations"];
  });
  e = await threw(() => gl.inviteMember("acme", { email: "xavier@exemple.fr" }));
  check("... une invitation acceptée et jamais posée n'est pas dite envoyée (règle 9)", e?.code === EXIT.ERROR && /not said sent/.test(e.message), e?.message);
  tweak((s) => (s.lost = ["DELETE groups/acme/invitations"]));
  e = await threw(() => gl.cancelInvitation("acme", "zoe@exemple.fr"));
  check("une annulation acceptée et jamais faite se dit non faite", e?.code === EXIT.ERROR && /still pending/.test(e.message), e?.message);
  tweak((s) => (s.lost = []));
  r = await outcome(() => gl.cancelInvitation("acme", "zoe@exemple.fr"));
  check("une invitation s'annule, relue partie", r.canceled === true && !get().groups.acme.invitations.some((i) => i.invite_email === "zoe@exemple.fr"), JSON.stringify(r));
  tweak((s) => (s.lost = ["PUT groups/acme/members"]));
  e = await threw(() => gl.setMemberRole("acme", "carla", "admin"));
  check("un rôle accepté et jamais changé n'est pas dit changé", e?.code === EXIT.ERROR && /not read back/.test(e.message), e?.message);
  tweak((s) => (s.lost = []));
  r = await outcome(() => gl.setMemberRole("acme", "carla", "admin"));
  check("un rôle change, relu", r.role === "admin" && get().groups.acme.members.carla === 50, JSON.stringify(r));
  r = await outcome(() => gl.removeMember("acme", "carla"));
  check("un membre se retire, relu parti", r.removed === true && get().groups.acme.members.carla === undefined, JSON.stringify(r));
  put(world());
  asOrganisation();
  e = await threw(() => gl.removeMember("acme", "acme-robot"));
  check("le dernier Owner du groupe ne se retire pas : GitLab refuse, et c'est dit en mots", e?.code === EXIT.ERROR && /last Owner/.test(e.message) && get().groups.acme.members["acme-robot"] === 50, e?.message);
  e = await threw(() => gl.setMemberRole("acme", "acme-robot", "member"));
  check("... ni ne se rétrograde", e?.code === EXIT.ERROR && /last Owner/.test(e.message) && get().groups.acme.members["acme-robot"] === 50, e?.message);
  tweak((s) => (s.lost = ["DELETE groups/acme/members"]));
  e = await threw(() => gl.removeMember("acme", "dora"));
  check("un retrait accepté et jamais fait se dit non fait (règle 9)", e?.code === EXIT.ERROR && /still a member/.test(e.message), e?.message);
  tweak((s) => {
    s.lost = [];
    s.pageFails = { "groups/acme/members": 1 };
  });
  check("une liste qui échoue n'est jamais une liste plus courte (règle 4)", (await threw(() => gl.members("acme")))?.code === EXIT.ERROR);
  });

  await section("La vraie barrière, sur toutes les formules (règle 8)", async () => {
  put(world());
  asOrganisation();
  let r = await outcome(() => gl.protectBranch(R, "principale"));
  let rule = get().projects[R].protected?.principale;
  check("une branche principale sans règle est réservée aux mainteneurs : poussée et fusion, jamais forcée, relue", r.protected === true && rule?.merge.every((l) => l.access_level === 40) && rule.push.every((l) => l.access_level === 40) && rule.allow_force_push === false, JSON.stringify(r.error ?? rule));
  tweak((s) => (s.projects[R].protected.principale = { push: [{ id: 1, access_level: 30 }], merge: [{ id: 2, access_level: 30 }, { id: 3, access_level: 40, user_id: 12 }], allow_force_push: true }));
  r = await outcome(() => gl.protectBranch(R, "principale"));
  rule = get().projects[R].protected.principale;
  check("une règle qui laisse entrer les Developers, ou des personnes nommées, est resserrée sur place", r.protected === true && rule.merge.length === 1 && rule.merge[0].access_level === 40 && rule.push.every((l) => l.access_level === 40) && rule.allow_force_push === false && callsTo("PATCH", "projects/acme%2Fsite%2Efr/protected_branches/").length === 1, JSON.stringify(r.error ?? rule));
  check("... jamais en la retirant pour la refaire : la branche n'est jamais nue entre les deux", callsTo("DELETE", "projects/acme%2Fsite%2Efr/protected_branches").length === 0);
  const before = calls().length;
  r = await outcome(() => gl.protectBranch(R, "principale"));
  check("une règle déjà juste n'est pas réécrite", r.protected === true && calls().slice(before).every((c) => (c.args[c.args.indexOf("-X") + 1] ?? "GET") === "GET"), JSON.stringify(r));
  tweak((s) => {
    s.projects[R].protected.principale = { push: [{ id: 1, access_level: 30 }], merge: [{ id: 2, access_level: 30 }], allow_force_push: false };
    s.lost = ["PATCH projects/acme/site.fr/protected_branches"];
  });
  e = await threw(() => gl.protectBranch(R, "principale"));
  check("une règle acceptée et jamais appliquée n'est pas dite posée (règle 9)", e?.code === EXIT.ERROR && /not read back/.test(e.message), e?.message);
  check("la branche principale n'est réservée qu'à ses mainteneurs, ou pas du tout", (await threw(() => gl.protectBranch(R, "principale", { mergeBy: "developers" })))?.code === EXIT.ERROR);
  });

  await section("Ce que coûtent les automatismes (règle 11)", async () => {
  put(world());
  asOrganisation();
  let lim = await gl.limits();
  check("la formule du groupe est lue chez GitLab, pas supposée (règle 5)", lim.plan === "free" && lim.account === "acme" && lim.minutes.included === 400 && lim.storageGb === 10 && lim.people === 5 && lim.barrier === "protected-branch", JSON.stringify(lim));
  tweak((s) => (s.groups.acme.plan = "premium"));
  lim = await gl.limits();
  check("un groupe en Premium : 10 000 minutes, sans plafond de personnes", lim.plan === "premium" && lim.minutes.included === 10000 && lim.people === null, JSON.stringify(lim));
  tweak((s) => (s.planHidden = true));
  lim = await gl.limits();
  check("une formule qui ne se montre pas est « inconnue », avec ce que toute formule inclut au moins", lim.plan === "unknown" && lim.minutes.included === null && lim.minutes.atLeast === 400 && lim.barrier === "protected-branch", JSON.stringify(lim));
  put(world());
  asSession();
  lim = await gl.limits();
  check("l'espace d'une personne : sa formule, sans plafond de personnes", lim.plan === "free" && lim.account === "alice" && lim.people === null, JSON.stringify(lim));
  put(world({ fail: { "GET namespaces": 500 } }));
  asOrganisation();
  lim = await gl.limits();
  check("une formule que GitLab ne rend pas est « inconnue », jamais une erreur ni la gratuite (règle 11)", lim.plan === "unknown" && lim.account === "acme" && lim.minutes.included === null, JSON.stringify(lim));
  gl.configure({ credential: () => ORG_KEY, identity: "organisation", options: { account: () => { throw Object.assign(new Error("closed"), { code: EXIT.LOCKED }); } } });
  check("un coffre fermé reste une réponse à part, pas une formule inconnue (règle 4)", (await threw(() => gl.limits()))?.code === EXIT.LOCKED);
  put(world({ minutesUsed: { acme: { monthly_minutes_used: 312, purchased_minutes_used: 0, total_minutes_used: 1840 } } }));
  asOrganisation();
  let quota = await gl.quotas();
  check("les minutes du mois, que GitLab montre aux propriétaires du groupe : consommées, et ce que la formule inclut", quota.available === true && quota.metrics[0]?.used === 312 && quota.metrics[0].included === 400 && quota.metrics[0].per === "month", JSON.stringify(quota));
  asSession();
  quota = await gl.quotas();
  check("... ailleurs, elles ne se devinent pas : dites inconnues, avec la page où les lire", quota.available === false && quota.metrics.length === 0 && /Usage quotas/.test(quota.note), JSON.stringify(quota));

  });

  await section("Les verbes communs", async () => {
  check("les règles du projet disent qu'un fichier de tâche écrit seul ne tourne jamais", gl.rules().some((l) => /schedule/.test(l) && /never runs/.test(l)));
  const reqs = gl.requirements();
  check("ce qu'il faut sur une machine : la ligne de commande de GitLab, et sa fiche", reqs.clis?.some((c) => c.name === "glab") && reqs.setup === "scripts/forge/providers/gitlab/SETUP.md");
  const lines = gl.rules();
  check("les règles d'un projet nomment la forge, la branche qui publie, et le fichier qui inclut les automatismes", lines.some((l) => /GitLab/.test(l)) && lines.some((l) => /\.gitlab-ci\.yml/.test(l)) && !lines.some((l) => /lock|verrou/i.test(l)));
  const sub = await gl.subprocessor();
  check("l'entrée de confidentialité de la forge", sub.key === "gitlab" && sub.entry.key === "gitlab" && sub.entry.country === "US" && sub.entry.isEUResident === false && sub.entry.transferMechanism && sub.entry.i18n?.en?.purpose);
  const gitlabDir = join(SCRIPTS, "forge", "providers", "gitlab");
  check("le module tient dans son dossier : son outil, ce qu'est GitLab, ses verbes, le contexte de ses automatismes, sa fiche", ["glab.mjs", "sheet.mjs", "index.mjs", "ci-context.mjs", "SETUP.md"].every((n) => existsSync(join(gitlabDir, n))));
  });
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

if (skipped) console.log(`\n${skipped} section(s) laissée(s) de côté (HV_RECETTE_SECTIONS)`);
console.log(`\n${checks - failures}/${checks} vérifications`);
if (failures) {
  console.log(`${failures} échec(s)`);
  process.exitCode = 1;
}
