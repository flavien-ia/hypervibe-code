#!/usr/bin/env node
// test-forge-github.mjs - The GitHub module of the forge (scripts/forge/providers/github/index.mjs),
// verb by verb, against a stand-in for GitHub's command line (tests/fixtures/fake-github.mjs,
// through HYPERVIBE_GH_BIN): the rules of scripts/forge/contract.mjs (marked "règle N"), both
// identities, and the facade opening it in this harness. No network, never the vault: the
// organisation's key, where one is used, is a value of this recette.
//
//   node tests/test-forge-github.mjs

import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFakeState } from "./fixtures/fake-state.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const WORK = mkdtempSync(join(tmpdir(), "hv-forge-gh-"));
const STATE = join(WORK, "github.json");
// Never the machine's own stack manifest, GitHub's command line, or a key of this machine.
process.env.HYPERVIBE_STACK_HOME = join(WORK, "home");
process.env.HYPERVIBE_GH_BIN = join(HERE, "fixtures", "fake-github.mjs");
process.env.FAKE_GITHUB_STATE = STATE;
process.env.HYPERVIBE_FORGE_POLL_MS = "5";
process.env.HYPERVIBE_FORGE_APPEAR_MS = "60";
for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "HYPERVIBE_STACK_FORGE", "HV_GITHUB_TOKEN", "HV_GITHUB_ACCOUNT"]) delete process.env[name];

const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { EXIT, assertModule } = await load("stack/contract.mjs");
const { MANAGEMENT, PUBLISH_LIST, markShipped, shippedDigest, untouchedShipped } = await load("forge/contract.mjs");
const facade = await load("forge/forge.mjs");
const creds = await load("forge/credentials.mjs");
const gh = await load("forge/providers/github/index.mjs");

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
const repo = (branch = "principale", extra = {}) => ({ private: true, default_branch: branch, archived: false, description: null, branches: { [branch]: ["c0"] }, tags: {}, files: { [branch]: {} }, variables: {}, secrets: {}, collaborators: {}, invitations: [], pulls: [], workflows: {}, runs: [], protection: {}, ...extra });
const world = (extra = {}) => ({
  me: "alice",
  tokens: { [ORG_KEY]: "acme-robot" },
  accounts: { acme: { type: "Organization", plan: { name: "free" } }, alice: { type: "User" }, bob: { type: "User" }, carla: { type: "User" }, "acme-robot": { type: "User" } },
  repos: { "acme/site.fr": repo(), "alice/carnet": repo("main") },
  orgs: { acme: { members: { "acme-robot": "admin", alice: "member" }, invitations: [] } },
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
const asSession = () => gh.configure({ credential: () => null, identity: "session", options: {} });
const asOrganisation = (key = ORG_KEY) => gh.configure({ credential: () => key, identity: "organisation", options: { account: () => "acme" } });

try {
  console.log("── Le module se présente ──");
  const problems = assertModule(gh, MANAGEMENT);
  check("le module est conforme au contrat de la forge", problems.length === 0, problems.join("; "));
  check("ses adresses sont celles de GitHub, sa clé d'organisation est rangée au coffre sous GITHUB", gh.meta.hosts.includes("github.com") && gh.meta.secret.item === "GITHUB" && gh.meta.secret.field === "org_pat" && gh.meta.secret.accountField === "org_name");
  check("la barrière du gratuit est le verrou, la vraie demande une formule payante (règle 8)", gh.meta.barrier.free === "lock" && gh.meta.barrier.paid === "protected-branch" && /Team/.test(gh.meta.barrier.procedure));
  check("ses coûts sont datés et sourcés (règle 11)", /^\d{4}-\d{2}-\d{2}$/.test(gh.meta.costs.checked) && gh.meta.costs.prices.every((p) => p.source?.startsWith("https://")));

  console.log("── Qui agit (règle 3) ──");
  put(world());
  asSession();
  let st = await gh.status();
  check("la session de la machine : le compte connecté, sous l'identité « session »", st.signedIn === true && st.account === "alice" && st.identity === "session", JSON.stringify(st));
  asOrganisation();
  st = await gh.status();
  check("la clé de l'organisation : le compte qu'elle désigne, sous l'identité « organisation »", st.signedIn === true && st.account === "acme-robot" && st.identity === "organisation", JSON.stringify(st));
  const journal = get().calls;
  check("la clé passe dans l'environnement de la ligne de commande, jamais dans ses arguments (règle 2)", journal.at(-1).token === "(jeton)" && journal.every((c) => !c.args.includes(ORG_KEY) && !String(c.stdin ?? "").includes(ORG_KEY)));
  asOrganisation("une-cle-refusee");
  st = await gh.status();
  check("une clé refusée se dit refusée, avec la fiche de la clé de l'organisation", st.signedIn === false && st.reason === "key-refused" && /#organisation-key$/.test(st.procedure ?? ""), JSON.stringify(st));
  put(world({ fail: { "GET user": 502 } }));
  asOrganisation();
  st = await gh.status();
  check("une forge qui ne répond pas n'est jamais « clé refusée » : rien n'est su de la clé (règle 4)", st.signedIn === false && st.reason === "unreachable" && !st.procedure, JSON.stringify(st));
  put(world());
  gh.configure({ credential: () => { throw Object.assign(new Error("closed"), { code: EXIT.LOCKED }); }, identity: "organisation", options: {} });
  st = await gh.status();
  check("un coffre fermé n'est pas « pas connecté » (règle 4)", st.signedIn === false && st.reason === "vault-closed", JSON.stringify(st));
  gh.configure({ credential: () => { throw Object.assign(new Error("nowhere"), { code: EXIT.NOT_CONFIGURED }); }, identity: "organisation", options: {} });
  st = await gh.status();
  check("une clé introuvable renvoie à la fiche qui dit où la créer", st.signedIn === false && st.reason === "not-configured" && /#organisation-key$/.test(st.procedure ?? ""), JSON.stringify(st));
  tweak((s) => (s.me = null));
  asSession();
  st = await gh.status();
  check("une machine sans session renvoie à la connexion", st.signedIn === false && st.reason === "not-signed-in" && /#sign-in$/.test(st.procedure ?? ""), JSON.stringify(st));
  put(world({ fail: { "GET user": 502 } }));
  asSession();
  st = await gh.status();
  check("... une forge en panne n'est jamais « pas connecté » : la session n'en dit rien (règle 4)", st.signedIn === false && st.reason === "unreachable" && !st.procedure, JSON.stringify(st));

  console.log("── La façade ouvre le module dans ce harnais ──");
  put(world());
  if (creds.IDENTITY === "organisation") {
    process.env.HV_GITHUB_TOKEN = ORG_KEY;
    process.env.HV_GITHUB_ACCOUNT = "acme";
  }
  const opened = await facade.openForge({ projectDir: WORK });
  check("sans manifeste, la façade ouvre GitHub, le fournisseur d'aujourd'hui", opened.provider === "github" && opened.module.meta.provider === "github" && opened.displayName === "GitHub");
  st = await opened.module.status();
  check(`ce harnais agit avec son identité (${creds.IDENTITY})`, st.identity === creds.IDENTITY && st.account === (creds.IDENTITY === "organisation" ? "acme-robot" : "alice"), JSON.stringify(st));
  check("le compte de l'organisation, là seulement où le harnais le connaît", (await opened.module.homeAccount()) === (creds.IDENTITY === "organisation" ? "acme" : null));
  delete process.env.HV_GITHUB_TOKEN;
  delete process.env.HV_GITHUB_ACCOUNT;

  // The real trial of 13/10/2026 (at GitLab): the organisation's account was not obvious to file.
  console.log("── L'organisation, dite et vérifiée avec sa clé ──");
  put(world({ orgs: { acme: { members: { "acme-robot": "admin", alice: "member" }, invitations: [] }, voisine: { members: { "acme-robot": "member" }, invitations: [] } } }));
  asOrganisation();
  const ownedOrgs = await gh.ownedAccounts();
  check("les organisations dont la clé est propriétaire, lues chez GitHub : celles-là seules, jamais celles où elle n'est que membre", JSON.stringify(ownedOrgs) === '["acme"]', JSON.stringify(ownedOrgs));
  const homeOf = (name) => facade.runCli(["home", "--project-dir", WORK], { module: gh, credential: () => ORG_KEY, identity: "organisation", options: { account: () => name } });
  let home = await homeOf("acme");
  check("le nom rangé est celui de l'organisation de la clé : juste", home.code === 0 && home.out.ok === true && home.out.field === "org_name" && /what follows github\.com\//.test(home.out.accountHelp ?? ""), JSON.stringify(home.out));
  home = await homeOf("Acme SAS");
  check("... son nom affiché rangé à la place : faux, et le nom de l'organisation de la clé est dit", home.code === 0 && home.out.ok === false && home.out.suggest === "acme", JSON.stringify(home.out));

  console.log("── git avec la clé de l'organisation (4c-bis, règles 2 et 3) ──");
  asOrganisation();
  let access = await gh.gitAccess();
  const header = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${ORG_KEY}`, "utf8").toString("base64")}`;
  check("git reçoit la clé de l'organisation par son environnement, bornée à l'adresse de GitHub, sans fenêtre de saisie", access.env.GIT_CONFIG_COUNT === "1" && access.env.GIT_CONFIG_KEY_0 === "http.https://github.com/.extraheader" && access.env.GIT_CONFIG_VALUE_0 === header && access.env.GIT_TERMINAL_PROMPT === "0", JSON.stringify(Object.keys(access.env)));
  asSession();
  access = await gh.gitAccess();
  check("... avec la session de la machine, rien : git prend la connexion de la personne", Object.keys(access.env).length === 0);

  console.log("── Les dépôts (règles 1, 4, 5, 12) ──");
  put(world());
  asSession();
  const site = await gh.repository(R);
  check("un dépôt dont le nom porte un point se lit, sa branche principale lue sur lui (règles 1 et 5)", site.repo === R && site.defaultBranch === "principale" && site.private === true, JSON.stringify(site));
  check("un dépôt absent est « absent » (code 4) après une lecture réussie", (await threw(() => gh.repository("acme/absent")))?.code === EXIT.NOT_FOUND);
  tweak((s) => {
    for (let i = 0; i < 150; i += 1) s.repos[`acme/projet-${String(i).padStart(3, "0")}`] = repo();
  });
  const listed = await gh.listRepositories("acme");
  check("les 151 dépôts de l'organisation se lisent page après page, en entier (règle 4)", listed.length === 151 && listed.every((x) => x.repo.startsWith("acme/")), String(listed.length));
  tweak((s) => (s.pageFails = { "orgs/acme/repos": 2 }));
  check("une page qui échoue fait échouer la lecture, jamais une liste plus courte (règle 4)", (await threw(() => gh.listRepositories("acme")))?.code === EXIT.ERROR);
  put(world());
  asOrganisation();
  let e = await threw(() => gh.createRepository({ owner: "alice", name: "ailleurs" }));
  check("avec la clé de l'organisation, aucun dépôt ne se crée hors de son espace (règle 12)", e?.code === EXIT.ERROR && !get().repos["alice/ailleurs"], e?.message);
  let made = await outcome(() => gh.createRepository({ owner: "acme", name: "nouveau.fr", description: "Projet" }));
  check("un dépôt créé est privé, et dit créé une fois que la forge le montre", made.created === true && made.repo?.private === true && get().repos["acme/nouveau.fr"]?.private === true, JSON.stringify(made));
  check("son adresse de poussée est celle que la forge donne, jamais composée (règle 5)", made.repo?.remote === "https://github.com/acme/nouveau.fr.git", JSON.stringify(made.repo));
  const empty = await outcome(() => gh.createRepository({ owner: "acme", name: "vide", empty: true }));
  check("un dépôt vide se crée sans premier commit, pour recevoir l'historique d'un dossier", empty.created === true && Object.keys(get().repos["acme/vide"]?.branches ?? { x: 1 }).length === 0, JSON.stringify(get().repos["acme/vide"]?.branches));
  tweak((s) => (s.gitProtocol = "ssh"));
  asOrganisation();
  check("avec la clé de l'organisation, git passe par https, même quand la personne a choisi ssh", (await gh.repository(R)).remote === "https://github.com/acme/site.fr.git");
  asSession();
  check("avec la session, git passe par le protocole que la personne a choisi (ssh)", (await gh.repository(R)).remote === "git@github.com:acme/site.fr.git" && (await gh.listRepositories("acme")).every((x) => x.remote.startsWith("git@github.com:")));
  tweak((s) => delete s.gitProtocol);
  asOrganisation();
  made = await outcome(() => gh.createRepository({ owner: "acme", name: "nouveau.fr" }));
  check("un dépôt qui existe déjà est pris tel quel, rien n'est recréé", made.created === false);
  tweak((s) => (s.lost = ["POST orgs/acme/repos"]));
  e = await threw(() => gh.createRepository({ owner: "acme", name: "fantome" }));
  check("un dépôt accepté que la forge ne montre jamais n'est pas dit créé (règle 9)", e?.code === EXIT.ERROR && /never shown/.test(e.message), e?.message);
  put(world());
  check("un dépôt archivé est relu archivé", (await gh.archiveRepository("alice/carnet")).archived === true && get().repos["alice/carnet"].archived === true);
  tweak((s) => (s.lost = ["PATCH repos/acme/site.fr"]));
  check("un archivage perdu se dit perdu (règle 9)", (await threw(() => gh.archiveRepository(R)))?.code === EXIT.ERROR);

  console.log("── Le transfert d'un dépôt (règle 12) ──");
  put(world());
  asSession();
  let moved = await gh.transferRepository("alice/carnet", { to: "acme" });
  check("vers une organisation, le transfert est fait quand la forge le montre chez elle", moved.state === "transferred" && moved.repo === "acme/carnet" && get().repos["acme/carnet"] && !get().repos["alice/carnet"], JSON.stringify(moved));
  put(world({ transferPending: true }));
  moved = await gh.transferRepository("alice/carnet", { to: "bob" });
  check("vers le compte d'une personne, il attend qu'elle l'accepte", moved.state === "requested" && moved.repo === "bob/carnet", JSON.stringify(moved));
  e = await threw(() => gh.transferRepository("alice/carnet", { to: "acme" }));
  check("vers une organisation, un transfert qu'elle ne montre jamais n'est pas dit fait", e?.code === EXIT.ERROR, e?.message);

  console.log("── La suppression du seul dépôt que le harnais supprime (règle 13) ──");
  put(world({ scopes: "repo, workflow, delete_repo" }));
  asSession();
  let right = await gh.deletionRight("alice/carnet");
  check("le droit de supprimer : la clé le tient (delete_repo) et le compte administre le dépôt", right.ok === true && right.account === "alice", JSON.stringify(right));
  check("... un droit déjà là n'est pas à rendre : aucune commande pour le retirer", !("giveBack" in right), JSON.stringify(right));
  check("... lu sans rien changer chez GitHub", !(get().calls ?? []).some((c) => c.args.some((a) => ["DELETE", "PATCH", "POST", "PUT"].includes(a))));
  put(world({ scopes: "repo, workflow" }));
  right = await gh.deletionRight("alice/carnet");
  check("une connexion de gh sans le droit : non, et la commande qui le demande, pour la personne", right.ok === false && right.command === "gh auth refresh -h github.com -s delete_repo" && /delete_repo/.test(right.reason) && !right.fromEnvironment, JSON.stringify(right));
  check("... et celle qui le rend une fois le dépôt supprimé (gh garde un droit donné tant qu'on ne le retire pas)", right.giveBack === "gh auth refresh -h github.com --remove-scopes delete_repo", JSON.stringify(right));
  check("... jamais lancée par le module", !(get().calls ?? []).some((c) => c.args[0] === "auth"));
  process.env.GH_TOKEN = "";
  process.env.GITHUB_TOKEN = "cle-donnee-par-l-environnement";
  right = await gh.deletionRight("alice/carnet");
  delete process.env.GITHUB_TOKEN;
  delete process.env.GH_TOKEN;
  check("une clé donnée par l'environnement : aucune commande ne la change, dit", right.ok === false && right.fromEnvironment === true && !right.command && !right.giveBack && /GITHUB_TOKEN/.test(right.remedy ?? ""), JSON.stringify(right));
  put(world({ scopes: "repo, workflow, delete_repo" }));
  right = await gh.deletionRight(R);
  check("un compte qui n'administre pas le dépôt : non, sans commande à proposer", right.ok === false && /administer/.test(right.reason) && !right.command, JSON.stringify(right));
  put(world());
  right = await gh.deletionRight("alice/carnet");
  check("une clé qui ne dit pas ses droits (une clé fine) : on ne sait pas, jamais deviné", right.ok === null && /does not say/.test(right.reason), JSON.stringify(right));
  right = await gh.deletionRight("alice/disparu");
  check("un dépôt que GitHub ne montre pas : on ne sait pas, dit", right.ok === null && /does not show/.test(right.reason), JSON.stringify(right));
  put(world({ scopes: "repo, delete_repo", readable: false }));
  right = await gh.deletionRight("alice/carnet");
  check("une forge illisible : on ne sait pas, sans lever d'erreur (règle 4)", right.ok === null && typeof right.reason === "string", JSON.stringify(right));

  put(world({ scopes: "repo, workflow, delete_repo" }));
  let gone = await gh.deleteRepository("alice/carnet");
  check("supprimé, relu absent, dit tel que GitHub l'a fait", gone.deleted === true && gone.state === "deleted" && gone.repo === "alice/carnet" && !get().repos["alice/carnet"], JSON.stringify(gone));
  check("... ce dépôt-là seul", Boolean(get().repos[R]) && (get().calls ?? []).filter((c) => c.args.includes("DELETE")).length === 1);
  e = await threw(() => gh.deleteRepository("alice/carnet"));
  check("un dépôt que GitHub ne montre plus avant le geste : absent (4), rien demandé", e?.code === EXIT.NOT_FOUND && (get().calls ?? []).filter((c) => c.args.includes("DELETE")).length === 1, e?.message);
  put(world({ scopes: "repo, workflow, delete_repo", lost: ["DELETE repos/alice/carnet"] }));
  e = await threw(() => gh.deleteRepository("alice/carnet"));
  check("une suppression acceptée que GitHub montre encore n'est pas dite faite", e?.code === EXIT.ERROR && /still shows/.test(e.message) && get().repos["alice/carnet"], e?.message);
  put(world({ scopes: "repo, workflow" }));
  e = await threw(() => gh.deleteRepository("alice/carnet"));
  check("une suppression refusée faute du droit : une erreur, le dépôt reste", e?.code === EXIT.ERROR && /403/.test(e.message) && get().repos["alice/carnet"], e?.message);

  console.log("── Les fichiers, sans copie du dépôt (règle 9) ──");
  put(world());
  asSession();
  let w = await gh.putFile(R, "docs/note.md", "Bonjour, écrit à l'identique.\n", { message: "Une note" });
  let f = await gh.readFile(R, "docs/note.md");
  check("un fichier écrit est relu à l'identique, accents compris", f?.content === "Bonjour, écrit à l'identique.\n" && f.sha === w.sha);
  check("un fichier écrit l'est sur la branche principale lue, pas sur « main » (règle 5)", Boolean(get().repos[R].files.principale["docs/note.md"]) && !get().repos[R].files.main);
  check("un fichier ne s'écrit pas sans message", (await threw(() => gh.putFile(R, "x.md", "x", { message: " " })))?.code === EXIT.ERROR && !get().repos[R].files.principale["x.md"]);
  tweak((s) => (s.lost = ["PUT repos/acme/site.fr/contents/docs/perdu.md"]));
  e = await threw(() => gh.putFile(R, "docs/perdu.md", "x", { message: "Perdu" }));
  check("une écriture acceptée et non relue se dit perdue", e?.code === EXIT.ERROR && /not read back/.test(e.message), e?.message);
  put(world());
  w = await gh.putFile(R, "a-retirer.md", "x", { message: "Ajout" });
  check("un fichier retiré n'est plus là", (await gh.removeFile(R, "a-retirer.md", { message: "Retrait", sha: w.sha })).removed === true && !(await gh.readFile(R, "a-retirer.md")));
  check("un fichier absent se lit null après une lecture réussie", (await gh.readFile(R, "jamais.md")) === null);
  tweak((s) => (s.readable = false));
  check("une lecture qui échoue n'est jamais « absent » (règle 4)", (await threw(() => gh.readFile(R, "docs/note.md")))?.code === EXIT.ERROR);
  put(world({ noWorkflowScope: true }));
  e = await threw(() => gh.putFile(R, ".github/workflows/deploy.yml", "name: x\n", { message: "Automatisme" }));
  check("un automatisme refusé faute du droit de les écrire dit la commande qui le donne", e?.code === EXIT.ERROR && /gh auth refresh -h github\.com -s workflow/.test(e.message), e?.message);
  asOrganisation();
  e = await threw(() => gh.putFile(R, ".github/workflows/deploy.yml", "name: x\n", { message: "Automatisme" }));
  check("avec la clé de l'organisation, il dit qu'il faut une clé neuve qui porte ce droit", /rotate-tokens/.test(e?.message ?? "") && !/gh auth refresh/.test(e?.message ?? ""), e?.message);

  console.log("── Les branches et les étiquettes (règle 7) ──");
  put(world());
  asSession();
  let b = await gh.createBranch(R, "collab/bob");
  check("une branche part de la branche principale lue (règle 5)", b.created === true && get().repos[R].branches["collab/bob"]?.[0] === "c0");
  check("une branche qui existe n'est pas recréée", (await gh.createBranch(R, "collab/bob")).created === false);
  await gh.putFile(R, "travail.md", "le travail de Bob", { message: "Travail", branch: "collab/bob" });
  let cmp = await gh.compareBranches(R, "principale", "collab/bob");
  check("la comparaison compte le travail d'avance", cmp.ahead === 1 && cmp.behind === 0, JSON.stringify(cmp));
  e = await threw(() => gh.deleteBranch(R, "principale"));
  check("la branche principale ne se supprime jamais", e?.code === EXIT.ERROR && get().repos[R].branches.principale);
  e = await threw(() => gh.deleteBranch(R, "collab/bob"));
  check("une branche en avance ne se supprime pas tant que son travail n'est pas gardé", e?.code === EXIT.ERROR && get().repos[R].branches["collab/bob"], e?.message);
  tweak((s) => (s.fail = { "GET repos/acme/site.fr/compare": 500 }));
  e = await threw(() => gh.deleteBranch(R, "collab/bob", { keptAs: "garde/bob" }));
  check("une comparaison qui échoue arrête la suppression : « inconnu » n'est pas « rien d'avance » (règle 4)", e?.code === EXIT.ERROR && get().repos[R].branches["collab/bob"], e?.message);
  tweak((s) => {
    delete s.fail;
    s.lost = ["POST repos/acme/site.fr/git/refs"];
  });
  const head = get().repos[R].branches["collab/bob"].at(-1);
  e = await threw(() => gh.tag(R, "garde/bob", head));
  check("une étiquette acceptée et non relue n'est pas dite posée", e?.code === EXIT.ERROR, e?.message);
  e = await threw(() => gh.deleteBranch(R, "collab/bob", { keptAs: "garde/bob" }));
  check("sans étiquette relue au dernier commit, la branche reste", e?.code === EXIT.ERROR && get().repos[R].branches["collab/bob"]);
  tweak((s) => delete s.lost);
  check("une étiquette posée est relue à son commit", (await gh.tag(R, "garde/bob", head)).sha === head && get().repos[R].tags["garde/bob"] === head);
  check("le travail gardé, la branche se supprime, et n'est plus là", (await gh.deleteBranch(R, "collab/bob", { keptAs: "garde/bob" })).deleted === true && !get().repos[R].branches["collab/bob"]);
  check("une branche déjà absente n'est pas une erreur", (await gh.deleteBranch(R, "collab/bob")).deleted === false);

  console.log("── Les demandes de fusion et LE déploiement de leur commit (règle 6) ──");
  put(world({ annotations: [{ title: "Site address", message: "https://site.example" }] }));
  asSession();
  tweak((s) => (s.repos[R].workflows["deploy.yml"] = { state: "active" }));
  await gh.createBranch(R, "collab/alice");
  await gh.putFile(R, "page.md", "nouvelle page", { message: "Page", branch: "collab/alice" });
  const mr = await gh.openMergeRequest(R, { head: "collab/alice", title: "Ma page" });
  check("une demande de fusion vise la branche principale lue (règle 5)", get().repos[R].pulls[0]?.base === "principale" && mr.id === "1", JSON.stringify(mr));
  const found = await gh.findMergeRequest(R, { head: "collab/alice" });
  check("elle se retrouve par sa branche", found?.id === mr.id && found.state === "open");
  check("une branche sans demande ouverte n'en a pas", (await gh.findMergeRequest(R, { head: "collab/personne" })) === null);
  const merged = await gh.mergeMergeRequest(R, mr.id);
  check("la fusion écrit son message, jamais ceux de la branche (un « [skip ci] » de la branche arrêtait le déploiement, banc du 08/11/2026)", typeof get().lastMergeBody?.commit_message === "string" && get().lastMergeBody.commit_message.length > 0 && !/skip ci/i.test(get().lastMergeBody.commit_message), JSON.stringify(get().lastMergeBody));
  check("la fusion rend SON commit, écrit en entier", /^[0-9a-f]{40}$/.test(merged.sha) && get().repos[R].branches.principale.at(-1) === merged.sha);
  const dep = await gh.waitDeployment(R, { sha: merged.sha, timeoutSeconds: 2 });
  check("LE déploiement de ce commit, suivi jusqu'au bout, avec ce que le passage a dit (règle 6)", dep.state === "success" && dep.sha === merged.sha && dep.notes?.["Site address"] === "https://site.example", JSON.stringify(dep));
  check("après une fusion « squash », le travail de la branche reste à garder avant de la supprimer (règle 7)", (await threw(() => gh.deleteBranch(R, "collab/alice")))?.code === EXIT.ERROR && get().repos[R].branches["collab/alice"]);
  check("un déploiement se désigne par son commit, jamais « le dernier » (règle 6)", (await threw(() => gh.waitDeployment(R, {})))?.code === EXIT.ERROR);
  const none = await gh.waitDeployment(R, { sha: "s9999", timeoutSeconds: 0.05 });
  check("un commit sans passage finit en délai dépassé, qui le dit", none.state === "timeout" && /no run of deploy\.yml/.test(none.reason ?? ""), JSON.stringify(none));
  tweak((s) => (s.ignoreHeadSha = true));
  const other = await gh.waitDeployment(R, { sha: "s9999", timeoutSeconds: 0.05 });
  check("même quand la forge ignore le commit demandé, le passage d'un autre commit n'est jamais pris (règle 6)", other.state === "timeout" && !other.id, JSON.stringify(other));
  tweak((s) => delete s.ignoreHeadSha);
  const noAutomation = await gh.waitDeployment("alice/carnet", { sha: "c0", timeoutSeconds: 0.05 });
  check("un dépôt sans automatisme de mise en ligne le dit, au lieu d'annoncer un passage qui ne viendra pas", noAutomation.state === "timeout" && /not an automation/.test(noAutomation.reason ?? ""), JSON.stringify(noAutomation));

  console.log("── Ce que le tableau de bord montre d'un projet (4c, règles 4 et 5) ──");
  put(world({ commitInfo: { c0: { login: "alice", author: "Alice", date: "2026-10-01T10:00:00Z", message: "Premier envoi\n\nle détail" } } }));
  asOrganisation();
  tweak((s) => {
    for (let i = 0; i < 130; i += 1) s.repos[R].branches[`essai-${i}`] = ["c0"];
  });
  let all = await gh.branches(R);
  check("les 131 branches se lisent page après page, chacune avec son dernier commit", all.length === 131 && all.find((x) => x.name === "principale")?.sha === "c0", String(all.length));
  tweak((s) => (s.pageFails = { "repos/acme/site.fr/branches": 2 }));
  check("... une page qui échoue fait échouer la lecture, jamais une liste plus courte (règle 4)", (await threw(() => gh.branches(R)))?.code === EXIT.ERROR);
  put(world({ commitInfo: { c0: { login: "alice", author: "Alice", date: "2026-10-01T10:00:00Z", message: "Premier envoi\n\nle détail" } } }));
  asOrganisation();
  await gh.putFile(R, "page.md", "une page", { message: "Une page" });
  tweak((s) => {
    const sans = "e".repeat(40);
    s.repos[R].branches.principale.push(sans);
    s.commitInfo[sans] = { author: "Quelqu'un sans compte", message: "Sans compte" };
  });
  let log = await gh.commits(R, { ref: "principale", limit: 2 });
  check("les derniers commits d'une branche, le plus récent d'abord, pas plus que demandé", log.length === 2 && log[0].message === "Sans compte" && log[1].message === "Une page", JSON.stringify(log));
  check("... chacun avec le compte auquel la forge le rattache", log[1].login === "acme-robot");
  check("... et sans compte quand la forge n'en rattache aucun : le nom écrit reste un nom, jamais un compte deviné (règle 5)", log[0].login === null && log[0].author === "Quelqu'un sans compte", JSON.stringify(log[0]));
  log = await gh.commits(R, { ref: "principale", limit: 10 });
  check("... le premier commit dit son auteur et son message entier", log.at(-1)?.login === "alice" && log.at(-1).date === "2026-10-01T10:00:00Z" && log.at(-1).message.startsWith("Premier envoi"), JSON.stringify(log.at(-1)));
  check("une branche que la forge ne connaît pas est « absente » (4)", (await threw(() => gh.commits(R, { ref: "collab/personne" })))?.code === EXIT.NOT_FOUND);
  check("... et une branche jamais nommée est refusée, jamais supposée (règle 5)", (await threw(() => gh.commits(R, {})))?.code === EXIT.ERROR);
  tweak((s) => (s.fail = { "GET repos/acme/site.fr/commits": 500 }));
  check("des commits illisibles font échouer la lecture (règle 4)", (await threw(() => gh.commits(R, { ref: "principale" })))?.code === EXIT.ERROR);
  tweak((s) => delete s.fail);

  put(world());
  asSession();
  await gh.createBranch(R, "collab/alice");
  await gh.putFile(R, "a.md", "a", { message: "a", branch: "collab/alice" });
  await gh.openMergeRequest(R, { head: "collab/alice", title: "La page d'Alice" });
  tweak((s) => {
    for (let i = 0; i < 110; i += 1) s.repos[R].pulls.push({ number: 100 + i, head: `essai-${i}`, base: i % 2 ? "principale" : "autre", title: `Essai ${i}`, state: "open", user: "bob" });
    s.repos[R].pulls.push({ number: 999, head: "fermee", base: "principale", title: "Fermée", state: "closed", user: "bob" });
  });
  let requests = await gh.mergeRequests(R, { base: "principale" });
  const alices = requests.find((x) => x.head === "collab/alice");
  check("les demandes ouvertes vers la branche principale, toutes les pages, une demande fermée jamais", requests.length === 56 && !requests.some((x) => x.id === "999") && requests.every((x) => x.base === "principale"), String(requests.length));
  check("... chacune avec son titre, son auteur, sa branche et son adresse", alices?.title === "La page d'Alice" && alices.author === "alice" && alices.id === "1" && /\/pull\/1$/.test(alices.url ?? ""), JSON.stringify(alices));
  check("sans base, toutes les demandes ouvertes", (await gh.mergeRequests(R)).length === 111);
  tweak((s) => (s.pageFails = { "repos/acme/site.fr/pulls": 2 }));
  check("... une page qui échoue fait échouer la lecture (règle 4)", (await threw(() => gh.mergeRequests(R)))?.code === EXIT.ERROR);

  put(world());
  asSession();
  let last = await gh.lastDeployment(R);
  check("un dépôt sans automatisme de mise en ligne : « pas configuré », jamais « jamais publié »", last.automation === null && last.last === null, JSON.stringify(last));
  tweak((s) => (s.repos[R].workflows["deploy.yml"] = { state: "active" }));
  last = await gh.lastDeployment(R);
  check("un automatisme qui n'a jamais tourné : configuré, jamais publié", last.automation === ".github/workflows/deploy.yml" && last.last === null, JSON.stringify(last));
  await gh.createBranch(R, "collab/alice");
  await gh.putFile(R, "b.md", "b", { message: "b", branch: "collab/alice" });
  const pub = await gh.mergeMergeRequest(R, (await gh.openMergeRequest(R, { head: "collab/alice", title: "Publier" })).id);
  tweak((s) => s.repos[R].runs.push({ id: 7777, workflow: "deploy.yml", head_sha: "d".repeat(40), head_branch: "collab/alice", event: "workflow_dispatch", status: "completed", conclusion: "failure", run_attempt: 1, created_at: new Date().toISOString(), actor: "bob" }));
  last = await gh.lastDeployment(R);
  check("la dernière mise en ligne depuis la branche principale lue (règle 5) : son commit, son état, qui l'a faite", last.last?.sha === pub.sha && last.last.state === "success" && last.last.actor === "alice" && typeof last.last.date === "string", JSON.stringify(last));
  check("... un passage parti d'une autre branche n'est pas une mise en ligne", last.last?.id !== "7777");
  tweak((s) => s.repos[R].runs.push({ id: 7778, workflow: "deploy.yml", head_sha: "f".repeat(40), head_branch: "principale", event: "push", status: "in_progress", conclusion: null, run_attempt: 1, created_at: new Date().toISOString(), actor: "carla" }));
  last = await gh.lastDeployment(R);
  check("une mise en ligne en cours se dit en cours, dans les mots du contrat", last.last?.id === "7778" && last.last.state === "running" && last.last.actor === "carla", JSON.stringify(last));
  tweak((s) => (s.fail = { "GET repos/acme/site.fr/actions/workflows/deploy.yml/runs": 500 }));
  check("des passages illisibles lèvent, jamais « pas configuré » ni « jamais publié » (règle 4)", (await threw(() => gh.lastDeployment(R)))?.code === EXIT.ERROR);
  tweak((s) => {
    delete s.fail;
    s.readable = false;
  });
  check("... un dépôt illisible aussi", (await threw(() => gh.lastDeployment(R)))?.code === EXIT.ERROR);

  console.log("── Les secrets et les variables (règles 2 et 4) ──");
  put(world());
  asSession();
  await gh.setSecret(R, "HOST_TOKEN", "valeur-secrete-de-recette");
  const secretCall = get().calls.find((c) => c.args[0] === "secret" && c.args[1] === "set");
  check("un secret passe par l'entrée standard, jamais par un argument (règle 2)", secretCall?.stdin === "(valeur)" && !secretCall.args.includes("valeur-secrete-de-recette"));
  check("un secret posé est relu dans la liste des noms (règle 9)", (await gh.secretNames(R)).has("HOST_TOKEN"));
  check("une valeur vide ne s'écrit jamais", (await threw(() => gh.setSecret(R, "VIDE", "  ")))?.code === EXIT.ERROR && !get().repos[R].secrets.VIDE);
  tweak((s) => (s.lost = ["secret set"]));
  check("un secret accepté et absent de la liste n'est pas dit posé", (await threw(() => gh.setSecret(R, "PERDU", "x")))?.code === EXIT.ERROR);
  tweak((s) => (s.readable = false));
  check("une liste de secrets illisible échoue, jamais une liste vide (règle 4)", (await threw(() => gh.secretNames(R)))?.code === EXIT.ERROR);
  put(world());
  await gh.deleteSecret(R, "JAMAIS_POSE");
  check("retirer un secret déjà absent n'est pas une erreur", true);
  check("une variable absente se dit absente", (await gh.readVariable(R, "NEXT_PUBLIC_X")).exists === false);
  await gh.setVariable(R, "NEXT_PUBLIC_X", "un");
  await gh.setVariable(R, "NEXT_PUBLIC_X", "deux");
  check("une variable créée puis changée est relue à sa valeur", (await gh.readVariable(R, "NEXT_PUBLIC_X")).value === "deux");
  tweak((s) => (s.lost = ["PATCH repos/acme/site.fr/actions/variables/NEXT_PUBLIC_X"]));
  check("un changement perdu se dit perdu (règle 9)", (await threw(() => gh.setVariable(R, "NEXT_PUBLIC_X", "trois")))?.code === EXIT.ERROR);
  tweak((s) => {
    delete s.lost;
    s.fail = { "GET repos/acme/site.fr/actions/variables": 500 };
  });
  check("une variable illisible n'est jamais « absente » (règle 4)", (await threw(() => gh.readVariable(R, "NEXT_PUBLIC_X")))?.code === EXIT.ERROR);
  tweak((s) => delete s.fail);
  await gh.deleteVariable(R, "NEXT_PUBLIC_X");
  check("une variable retirée n'est plus là", (await gh.readVariable(R, "NEXT_PUBLIC_X")).exists === false);
  // A value every collaborator reads (5f-3b-3): GitHub's collaborators read the variables.
  const commitsBefore = JSON.stringify(get().repos[R].branches);
  await gh.setSharedValue(R, "TRANSPORT_PUBLIC_KEY", "cle-publique");
  const shared = await gh.readSharedValue(R, "TRANSPORT_PUBLIC_KEY");
  check("une valeur que lit tout collaborateur : une variable du dépôt, posée sans commit et relue", shared.exists === true && shared.value === "cle-publique" && get().repos[R].variables.TRANSPORT_PUBLIC_KEY !== undefined && JSON.stringify(get().repos[R].branches) === commitsBefore, JSON.stringify(shared));

  console.log("── Qui peut publier (règle 8) ──");
  put(world());
  asOrganisation();
  check("sans liste, personne ne peut publier", (await gh.publishers(R)).length === 0);
  let g = await gh.grantPublish(R, "bob");
  check("un droit accordé est relu dans la liste (règle 9)", g.changed === true && g.publishers.includes("bob") && get().repos[R].variables[PUBLISH_LIST] === "bob");
  check("l'accorder deux fois ne change rien", (await gh.grantPublish(R, "bob")).changed === false);
  await gh.grantPublish(R, "carla");
  g = await gh.revokePublish(R, "bob");
  check("un droit retiré n'est plus dans la liste, les autres y restent", g.changed === true && !g.publishers.includes("bob") && g.publishers.includes("carla"));
  tweak((s) => (s.fail = { "GET repos/acme/site.fr/actions/variables": 500 }));
  e = await threw(() => gh.revokePublish(R, "carla"));
  check("une liste illisible ne se change pas : le retrait d'un droit s'arrête sur « inconnu » (règle 4)", e?.code === EXIT.ERROR && get().repos[R].variables[PUBLISH_LIST] === "carla", e?.message);
  tweak((s) => delete s.fail);
  asSession();
  check("la personne connectée qui n'est pas sur la liste ne peut pas publier", (await gh.mayPublish(R)).may === false && (await gh.mayPublish(R)).login === "alice");
  await gh.grantPublish(R, "alice");
  check("sur la liste, elle peut", (await gh.mayPublish(R)).may === true);
  tweak((s) => (s.fail = { "GET repos/acme/site.fr/actions/variables": 500 }));
  check("une liste illisible ne dit ni oui ni non : la porte du déploiement décide", (await gh.mayPublish(R)).may === null);

  console.log("── Les automatismes (règles 6 et 10) ──");
  put(world());
  asSession();
  const PATH = ".github/workflows/deploy.yml";
  const v1 = markShipped("name: Deploy\non: push\n");
  let wr = await gh.writeAutomation(R, PATH, v1);
  check("un automatisme neuf s'écrit, avec la marque du harnais", wr.written === true && (await gh.readFile(R, PATH))?.content === v1);
  check("le même texte ne se réécrit pas", (await gh.writeAutomation(R, PATH, v1)).written === false);
  const v2 = markShipped("name: Deploy\non: push\njobs: {}\n");
  check("une copie intacte d'une version précédente est remplacée par la nouvelle", (await gh.writeAutomation(R, PATH, v2)).written === true && (await gh.readFile(R, PATH))?.content === v2);
  const edited = `${v2}# retouché à la main\n`;
  const there = await gh.readFile(R, PATH);
  await gh.putFile(R, PATH, edited, { message: "Retouche", sha: there.sha });
  wr = await gh.writeAutomation(R, PATH, markShipped("name: Deploy v3\n"));
  check("une copie retouchée à la main est gardée telle quelle, et c'est dit (règle 10)", wr.written === false && wr.kept === "edited" && (await gh.readFile(R, PATH))?.content === edited, JSON.stringify(wr));
  wr = await gh.writeAutomation(R, PATH, markShipped("name: Deploy v3\n"), { replace: true });
  check("... remplacée seulement sur la parole de la personne (elle reste dans l'historique)", wr.written === true && (await gh.readFile(R, PATH))?.content === markShipped("name: Deploy v3\n"), JSON.stringify(wr));
  // A copy written before the mark existed (lot 7, 4b): untouched when it is one of the versions
  // the harness shipped then, edited otherwise.
  const LEGACY = ".github/workflows/preview.yml";
  const shippedBefore = "name: Preview\non: push\n";
  await gh.putFile(R, LEGACY, shippedBefore, { message: "Version d'avant la marque" });
  wr = await gh.writeAutomation(R, LEGACY, markShipped("name: Preview v2\n"), { before: [shippedDigest(shippedBefore)] });
  check("une copie sans marque d'une version publiée avant elle : reconnue intacte, et remplacée", wr.written === true && (await gh.readFile(R, LEGACY))?.content === markShipped("name: Preview v2\n"), JSON.stringify(wr));
  const byHand = "name: Preview\non: push\n# écrite à la main\n";
  await gh.putFile(R, LEGACY, byHand, { message: "Retouche", sha: (await gh.readFile(R, LEGACY)).sha });
  wr = await gh.writeAutomation(R, LEGACY, markShipped("name: Preview v3\n"), { before: [shippedDigest(shippedBefore)] });
  check("... une copie sans marque qui n'en est aucune : gardée, et c'est dit", wr.written === false && wr.kept === "edited" && (await gh.readFile(R, LEGACY))?.content === byHand, JSON.stringify(wr));
  // A big file goes on the standard input of the forge's command line, never in an argument:
  // Windows caps a command line at 32 767 characters (trial of 30/09/2026, a 25 KB script
  // of the host lost without a word when the provisioning wrote it itself).
  const big = `// un script de 40 Ko\n${"x".repeat(40000)}\n`;
  const callsBefore = (get().calls ?? []).length;
  await gh.putFile(R, ".github/scripts/host-ci.mjs", big, { message: "Un gros script" });
  const puts = (get().calls ?? []).slice(callsBefore).filter((c) => (c.args ?? []).includes("PUT"));
  check("un fichier de 40 Ko part sur l'entrée standard de la ligne de commande de la forge, jamais en argument", puts.length === 1 && puts[0].args.includes("--input") && !puts[0].args.some((a) => String(a).length > 1000), JSON.stringify(puts.map((c) => (c.args ?? []).slice(0, 6))));
  check("... et se relit entier", (await gh.readFile(R, ".github/scripts/host-ci.mjs"))?.content === big);

  const run1 = await gh.runAutomation(R, "deploy.yml");
  check("un automatisme lancé rend l'identifiant de CE passage (règle 6)", /^\d+$/.test(run1.id) && run1.state === "queued", JSON.stringify(run1));
  check("il part de la branche principale lue (règle 5)", get().repos[R].runs.find((x) => String(x.id) === run1.id)?.head_branch === "principale");
  let end = await gh.waitRun(R, run1.id, { timeoutSeconds: 2 });
  check("CE passage suivi jusqu'à sa fin", end.state === "success" && end.id === run1.id, JSON.stringify(end));
  tweak((s) => {
    s.conclusion = "failure";
    s.failedLog = "deploy\tVerrou\t2026-10-06T10:00:00Z ##[error]bob n'est pas autorisé à publier en production.\ndeploy\tVerrou\t2026-10-06T10:00:01Z ##[error]Process completed with exit code 1.\n";
  });
  const run2 = await gh.runAutomation(R, "deploy.yml");
  end = await gh.waitRun(R, run2.id, { timeoutSeconds: 2 });
  check("un passage qui échoue dit pourquoi, avec ses propres mots, pas le code de sortie du runner", end.state === "failed" && end.reason === "bob n'est pas autorisé à publier en production.", JSON.stringify(end));
  // A relaunch accepted and not shown yet: the run still shows the attempt that failed.
  tweak((s) => {
    s.conclusion = "success";
    delete s.failedLog;
    s.lost = [`POST repos/${R}/actions/runs/${run2.id}/rerun`];
  });
  const hidden = await gh.rerun(R, run2.id);
  end = await gh.waitRun(R, run2.id, { timeoutSeconds: 0, attempt: hidden.attempt });
  check("une relance pas encore visible : le suivi de SA tentative attend, il ne rend jamais l'échec qu'elle remplace (règle 6)", hidden.attempt === 2 && end.state === "timeout" && /attempt 2/.test(end.reason ?? ""), JSON.stringify(end));
  tweak((s) => delete s.lost);
  const again = await gh.rerun(R, run2.id);
  end = await gh.waitRun(R, run2.id, { timeoutSeconds: 2, attempt: again.attempt });
  check("une relance vise CE passage, et sa tentative suivie finit cette fois réussie (règle 6)", again.id === run2.id && again.attempt === 2 && end.state === "success" && get().repos[R].runs.find((x) => String(x.id) === run2.id)?.run_attempt === 2, JSON.stringify(end));
  tweak((s) => (s.noRunDetails = true));
  e = await threw(() => gh.runAutomation(R, "deploy.yml"));
  check("une forge qui ne dit pas quel passage elle a lancé n'est jamais suivie à l'aveugle (règle 6)", e?.code === EXIT.ERROR && /not followed blind/.test(e.message), e?.message);
  tweak((s) => {
    delete s.noRunDetails;
    s.runStatus = "in_progress";
  });
  const run3 = await gh.runAutomation(R, "deploy.yml");
  end = await gh.waitRun(R, run3.id, { timeoutSeconds: 0.05 });
  check("un passage qui ne finit pas sort en délai dépassé, sans résultat inventé", end.state === "timeout" && end.id === run3.id, JSON.stringify(end));
  check("un passage en cours n'a pas encore de résultat", (await threw(() => gh.runResult(R, run3.id)))?.code === EXIT.ERROR);
  check("... et il se voit parmi les passages en cours", (await gh.runsInProgress(R)).some((x) => x.id === run3.id && x.automation === "deploy.yml"));
  tweak((s) => (s.pageFails = { [`repos/${R}/actions/runs`]: 1 }));
  check("une liste des passages en cours illisible n'est jamais « aucun » (règle 4)", (await threw(() => gh.runsInProgress(R))) !== null);
  tweak((s) => delete s.pageFails);
  check("lancer un automatisme absent échoue", (await threw(() => gh.runAutomation(R, "absent.yml"))) !== null);
  tweak((s) => delete s.runStatus);
  check("un automatisme désactivé est relu désactivé", (await gh.setAutomationEnabled(R, "deploy.yml", false)).enabled === false && get().repos[R].workflows["deploy.yml"].state === "disabled_manually");
  tweak((s) => (s.lost = ["PUT repos/acme/site.fr/actions/workflows/deploy.yml/enable"]));
  check("une réactivation perdue se dit perdue (règle 9)", (await threw(() => gh.setAutomationEnabled(R, "deploy.yml", true)))?.code === EXIT.ERROR);
  tweak((s) => {
    delete s.lost;
    s.repos[R].runs[0].artifacts = { lecture: '{"cle":"scellee"}' };
  });
  const art = await gh.artifact(R, get().repos[R].runs[0].id, "lecture");
  check("ce qu'un passage a laissé se télécharge", Buffer.isBuffer(art) && art.toString("utf8") === '{"cle":"scellee"}');
  check("un dépôt laissé absent se lit null", (await gh.artifact(R, get().repos[R].runs[0].id, "absent")) === null);

  console.log("── Les accès (règle 9) ──");
  put(world());
  asOrganisation();
  tweak((s) => {
    for (let i = 0; i < 120; i += 1) s.repos[R].collaborators[`personne${i}`] = "write";
  });
  let people = await gh.collaborators(R);
  check("120 personnes se lisent page après page, en entier", people.filter((p) => !p.pending).length === 120, String(people.length));
  let add = await gh.addCollaborator(R, "bob");
  people = await gh.collaborators(R);
  check("une invitation est relue en attente, avec la personne (règle 9)", add.state === "invited" && people.some((p) => p.login === "bob" && p.pending === true));
  check("sur le dépôt d'une organisation, le rôle par défaut est « push », et les rôles se disent", add.role === "push" && (await gh.roles(R))?.includes("maintain"));
  const maintainer = await gh.addCollaborator(R, "erin", { role: "maintain" });
  check("... un rôle demandé y est donné", maintainer.role === "maintain" && get().repos[R].invitations.some((i) => i.login === "erin" && i.permission === "maintain"));
  check("... un rôle que GitHub ne connaît pas est refusé, rien n'est envoyé", (await threw(() => gh.addCollaborator(R, "dora", { role: "chef" })))?.code === EXIT.ERROR && !get().repos[R].invitations.some((i) => i.login === "dora"));
  asSession();
  const own = await gh.addCollaborator("alice/carnet", "bob");
  check("sur le dépôt d'une personne, aucun rôle n'existe : chacun peut pousser, et c'est dit (défaut 15)", (await gh.roles("alice/carnet")) === null && own.role === "write" && own.roleFixed === true);
  check("... un rôle demandé y est refusé, rien n'est envoyé", (await threw(() => gh.addCollaborator("alice/carnet", "carla", { role: "admin" })))?.code === EXIT.ERROR && !get().repos["alice/carnet"].invitations.some((i) => i.login === "carla"));
  asOrganisation();
  tweak((s) => (s.pageFails = { "repos/acme/site.fr/collaborators": 2 }));
  check("une page d'accès qui échoue fait échouer la lecture (règle 4)", (await threw(() => gh.collaborators(R)))?.code === EXIT.ERROR);
  tweak((s) => delete s.pageFails);
  tweak((s) => (s.lost = ["PUT repos/acme/site.fr/collaborators/carla"]));
  check("une invitation acceptée et non relue n'est pas dite envoyée", (await threw(() => gh.addCollaborator(R, "carla")))?.code === EXIT.ERROR);
  tweak((s) => delete s.lost);
  check("retirer une personne invitée annule son invitation, relue absente", (await gh.removeCollaborator(R, "bob")).state === "removed" && !(await gh.collaborators(R)).some((p) => p.login === "bob"));
  tweak((s) => (s.lost = ["DELETE repos/acme/site.fr/collaborators/personne7"]));
  e = await threw(() => gh.removeCollaborator(R, "personne7"));
  check("un retrait perdu se dit perdu : la personne a encore accès", e?.code === EXIT.ERROR && /still listed/.test(e.message), e?.message);

  console.log("── Les automatismes du dépôt, pour une sauvegarde ──");
  put(world());
  asOrganisation();
  tweak((s) => {
    for (let i = 0; i < 130; i += 1) s.repos[R].workflows[`tache-${i}.yml`] = { state: i === 3 ? "disabled_inactivity" : "active" };
  });
  // A read that throws is a failed check here, never a crash of the recette.
  const flows = await gh.automations(R).catch((e) => e);
  check("130 automatismes se lisent page après page, chacun avec l'état où la forge le montre", Array.isArray(flows) && flows.length === 130 && flows.find((f) => f.path === ".github/workflows/tache-3.yml")?.state === "disabled_inactivity" && flows.every((f) => typeof f.name === "string"), Array.isArray(flows) ? String(flows.length) : flows?.message);
  tweak((s) => (s.pageFails = { "repos/acme/site.fr/actions/workflows": 2 }));
  check("... une page qui échoue fait échouer la lecture, jamais une liste plus courte (règle 4)", (await threw(() => gh.automations(R)))?.code === EXIT.ERROR);
  tweak((s) => delete s.pageFails);

  console.log("── Les automatismes qui tournent seuls, ce qu'un archivage arrête d'abord (4d-5) ──");
  put(world());
  asOrganisation();
  tweak((s) => {
    const files = (s.repos[R].files[s.repos[R].default_branch] ??= {});
    const flow = (name, content, state = "active") => {
      s.repos[R].workflows[name] = { state };
      files[`.github/workflows/${name}`] = { content, sha: `s-${name}` };
    };
    flow("cron-rapport.yml", "name: rapport\non:\n  schedule:\n    - cron: '0 8 * * *'\n  workflow_dispatch:\njobs:\n  appel:\n    runs-on: ubuntu-latest\n");
    flow("nuit.yml", "on: { schedule: [{cron: '0 2 * * *'}] }\njobs: {}\n", "disabled_inactivity");
    flow("deploy.yml", "on:\n  push:\n    branches: [principale]\n# schedule:\n#   - cron: '0 1 * * *'\njobs: {}\n");
    // Listed by GitHub, its file on no default branch: no schedule runs it.
    s.repos[R].workflows["ailleurs.yml"] = { state: "active" };
  });
  const due = await gh.scheduledAutomations(R).catch((e) => e);
  check(
    "les automatismes qui tournent seuls sont ceux dont le fichier le dit, sous ses deux écritures, chacun avec son état",
    Array.isArray(due) && due.length === 2 && due.find((a) => a.path === ".github/workflows/cron-rapport.yml")?.state === "active" && due.find((a) => a.path === ".github/workflows/nuit.yml")?.state === "disabled_inactivity",
    JSON.stringify(due?.message ?? due),
  );
  check("... un horaire laissé en commentaire ne compte pas, ni un automatisme dont le fichier n'est pas sur la branche par défaut", Array.isArray(due) && !due.some((a) => /deploy|ailleurs/.test(a.path)));
  tweak((s) => (s.fail = { [`GET repos/${R}/contents/.github/workflows/nuit.yml`]: 500 }));
  check("... un fichier illisible fait échouer la lecture, jamais une liste plus courte (règle 4)", (await threw(() => gh.scheduledAutomations(R)))?.code === EXIT.ERROR);
  tweak((s) => delete s.fail);

  console.log("── Les marqueurs d'un passage (4a) ──");
  put(world());
  asOrganisation();
  tweak((s) => {
    s.repos[R].workflows["deploy.yml"] = { state: "active" };
    s.repos[R].runs.push({ id: 4242, workflow: "deploy.yml", head_sha: "f".repeat(40), head_branch: "principale", event: "push", status: "completed", conclusion: "failure", run_attempt: 1, created_at: new Date().toISOString(), annotations: [], log: 'deploy\tschema\t2026-10-07T18:00:00Z SCHEMA_GUARD_DROP {"tables":["note"],"columns":[]}\ndeploy\tschema\t2026-10-07T18:00:01Z SCHEMA_GUARD_DROP {"tables":["autre"],"columns":[]}\n' });
  });
  const marked = await gh.runResult(R, "4242", { markers: ["SCHEMA_GUARD_DROP", "ABSENT"] }).catch((e) => e);
  check("ce qu'un passage a écrit sur une ligne à lui se lit par son nom, sa première valeur seulement", marked?.markers?.SCHEMA_GUARD_DROP === '{"tables":["note"],"columns":[]}' && !("ABSENT" in (marked?.markers ?? {})) && marked?.state === "failed", JSON.stringify(marked?.markers ?? marked?.message));
  tweak((s) => (s.logUnreadable = true));
  check("... un journal illisible fait échouer la lecture, jamais « rien d'écrit » (règle 4)", (await threw(() => gh.runResult(R, "4242", { markers: ["SCHEMA_GUARD_DROP"] })))?.code === EXIT.ERROR);
  tweak((s) => delete s.logUnreadable);

  console.log("── Les gens de l'organisation (règle 9) ──");
  put(world());
  asOrganisation();
  let members = await gh.members("acme");
  check("les membres et leur rôle", members.some((m) => m.login === "acme-robot" && m.role === "admin") && members.some((m) => m.login === "alice" && m.role === "member"), JSON.stringify(members));
  const inv = await gh.inviteMember("acme", { login: "bob" });
  members = await gh.members("acme");
  check("une invitation se relit en attente, au nom de la personne", inv.state === "invited" && members.some((m) => m.login === "bob" && m.pending === true && m.invitation === inv.id), JSON.stringify(members));
  check("une invitation annulée n'est plus en attente", (await gh.cancelInvitation("acme", inv.id)).canceled === true && !(await gh.members("acme")).some((m) => m.login === "bob"));
  tweak((s) => (s.emails = { "alice@exemple.fr": "alice" }));
  const already = await gh.inviteMember("acme", { email: "Alice@exemple.fr" }).catch((e) => e);
  check("l'adresse d'un membre : GitHub refuse l'invitation, et c'est dit « déjà là », jamais un échec (revue finale 5.7)", already?.state === "member" && !get().orgs.acme.invitations.some((i) => i.email), JSON.stringify(already?.message ?? already));
  const stranger = await gh.inviteMember("acme", { email: "zoe@exemple.fr" }).catch((e) => e);
  check("... une adresse qui n'est celle d'aucun membre est invitée, relue", stranger?.state === "invited" && get().orgs.acme.invitations.some((i) => i.email === "zoe@exemple.fr"), JSON.stringify(stranger?.message ?? stranger));
  await gh.cancelInvitation("acme", stranger.id);
  tweak((s) => delete s.emails);
  check("un rôle changé est relu", (await gh.setMemberRole("acme", "alice", "admin")).role === "admin" && get().orgs.acme.members.alice === "admin");
  tweak((s) => (s.lost = ["DELETE orgs/acme/memberships/alice"]));
  check("un départ perdu se dit perdu", (await threw(() => gh.removeMember("acme", "alice")))?.code === EXIT.ERROR && get().orgs.acme.members.alice);
  tweak((s) => delete s.lost);
  check("un départ est relu : la personne n'est plus membre", (await gh.removeMember("acme", "alice")).removed === true && !get().orgs.acme.members.alice);

  console.log("── Les automatismes livrés déclarent leurs droits et leur durée (règle 3) ──");
  // Every workflow this harness ships: the forge's own, and those of its templates (a project's
  // deployment, its tests, the transport of its values). An undeclared right takes the forge's
  // default ones; an unbounded job runs six hours on the month's shared minutes.
  const PLUGIN = join(SCRIPTS, "..");
  const workflows = [];
  const walk = (dir) => {
    for (const name of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
      const full = join(dir, name.name);
      if (name.isDirectory()) walk(full);
      else if (name.name.endsWith(".yml") && /^jobs:\s*$/m.test(readFileSync(full, "utf8"))) workflows.push(full);
    }
  };
  walk(join(SCRIPTS, "forge", "providers", "github", "workflows"));
  walk(join(PLUGIN, "templates"));
  check("les automatismes livrés sont trouvés", workflows.length >= 4, String(workflows.length));
  for (const file of workflows) {
    const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    const jobs = text.slice(text.search(/^jobs:\s*$/m)).split(/^(?= {2}[A-Za-z0-9_-]+:\s*$)/m).slice(1);
    const declared = /^permissions:/m.test(text);
    const bounded = jobs.length > 0 && jobs.every((job) => /^ {4}timeout-minutes: *\d+\s*$/m.test(job));
    // A checkout never leaves the run's key in the copy: nothing here pushes, and the host's tool
    // runs inside that copy.
    const lines = text.split("\n");
    const checkouts = lines.map((l, i) => (/^\s*- uses: actions\/checkout@/.test(l) ? i : -1)).filter((i) => i >= 0);
    const sealed = checkouts.every((i) => {
      const indent = lines[i].indexOf("-");
      const step = [];
      for (let j = i + 1; j < lines.length && (lines[j].trim() === "" || lines[j].search(/\S/) > indent); j += 1) step.push(lines[j]);
      return step.some((l) => /^\s*persist-credentials:\s*false\s*$/.test(l));
    });
    check(`${relative(PLUGIN, file).replace(/\\/g, "/")} : ses droits déclarés, chacune de ses tâches bornée, aucune clé laissée dans la copie`, declared && bounded && sealed, `droits ${declared}, tâches bornées ${bounded}, copie sans clé ${sealed}`);
  }

  console.log("── Ce que la forge pose pour l'intégration continue (lot 7, 5e) ──");
  {
    const files = gh.ciFiles();
    const { CI_CONTEXT, CI_CONTEXT_EXPORTS } = await load("forge/contract.mjs");
    check("le contexte par lequel les scripts du dépôt parlent aux automatismes : un fichier, sous le nom du contrat, celui que le module livre", files.length === 1 && files[0].path === CI_CONTEXT && files[0].content === readFileSync(join(SCRIPTS, "forge", "providers", "github", "ci-context.mjs"), "utf8"), JSON.stringify(files.map((f) => f.path)));
    const context = await load("forge/providers/github/ci-context.mjs");
    check("... avec chaque fonction que le contrat lui demande", CI_CONTEXT_EXPORTS.every((name) => typeof context[name] === "function"), CI_CONTEXT_EXPORTS.filter((name) => typeof context[name] !== "function").join(", "));
    let refused = null;
    try {
      gh.deployAutomations();
    } catch (e) {
      refused = e;
    }
    const written = gh.deployAutomations({ branch: "principale" });
    check("les automatismes de mise en ligne d'une personne : jamais sans la branche lue, marqués, la branche écrite à sa place", refused?.code === EXIT.ERROR && written.map((w) => w.path).join() === `${gh.meta.ciLayout.files.production},${gh.meta.ciLayout.files.preview}` && written.every((w) => untouchedShipped(w.content) && /\[principale\]/.test(w.content) && !/\{\{DEFAULT_BRANCH\}\}/.test(w.content)), JSON.stringify(written.map((w) => w.path)));
    check("... et aucun fichier racine à poser : GitHub lit chaque automatisme de son dossier (5f-3)", gh.ciRoot() === null);
    check("... et tout collaborateur qui pousse lance un passage sur la branche principale : rien à réserver (5f-3b)", gh.meta.defaultBranchRuns === undefined);
  }

  {
    const githubDir = join(SCRIPTS, "forge", "providers", "github");
    check("le module n'a plus d'ancien code à côté de lui : son outil et ce qu'il est, dans ses propres fichiers (5e)", !existsSync(join(githubDir, "run.mjs")) && existsSync(join(githubDir, "gh.mjs")) && existsSync(join(githubDir, "sheet.mjs")) && !/run\.mjs/.test(readFileSync(join(githubDir, "index.mjs"), "utf8")));
  }


  console.log("── Les automatismes de l'organisation, composés avec le module de base (lot 7, 5f-3b) ──");
  {
    // A database module's declaration, under names of this recette: the recette is every harness's,
    // and only the administrator's carries a database module's part for continuous integration.
    const DB = { repoSecrets: ["BASE_KEY", "BASE_PROJECT"], branchCopy: { script: "copie-de-branche.mjs", args: ["--name", "dev-{branch}", "--exec", "--"] }, schemaGuard: { script: "garde-du-schema.mjs", args: ["--run", "{run}"], destructive: 7 } };
    let refused = null;
    try {
      gh.organisationAutomations({ database: DB });
    } catch (e) {
      refused = e;
    }
    check("jamais sans la branche principale lue à la forge, rien n'est rendu", refused?.code === EXIT.ERROR);
    const files = gh.organisationAutomations({ branch: "principale", database: DB });
    const F = gh.meta.ciLayout.files;
    const text = Object.fromEntries(files.map((f) => [f.path, f.content]));
    check("les quatre automatismes de l'organisation, sous les noms de la forge, chacun marqué", files.map((f) => f.path).join() === [F.production, F.preview, F.write, F.read].join() && files.every((f) => untouchedShipped(f.content)), JSON.stringify(files.map((f) => f.path)));
    check("... la branche principale lue chez la forge dans leurs déclencheurs, aucun emplacement laissé", /branches: \[principale\]/.test(text[F.production]) && /branches-ignore: \[principale\]/.test(text[F.preview]) && files.every((f) => !/\{\{[A-Z_]+\}\}/.test(f.content)));
    check(
      "la mise en production : les secrets du module de base là où le garde-fou les lit, et son garde-fou nommé d'après le passage",
      /\n {10}DATABASE_URL: \$\{\{ secrets\.DATABASE_URL_PROD \}\}\n {10}BASE_KEY: \$\{\{ secrets\.BASE_KEY \}\}\n {10}BASE_PROJECT: \$\{\{ secrets\.BASE_PROJECT \}\}\n/.test(text[F.production]) && text[F.production].includes('node .github/scripts/garde-du-schema.mjs --run "${{ github.run_id }}"') && text[F.production].includes('if [ "$GUARD" = "7" ]; then'),
      text[F.production].slice(4000, 5600),
    );
    check(
      "l'aperçu : la copie de la branche lance elle-même la mise en ligne, l'adresse dans l'environnement de celle-ci seulement",
      text[F.preview].includes("SLUG=$(echo \"$GITHUB_REF_NAME\" | tr '/' '-')") && text[F.preview].includes('node .github/scripts/copie-de-branche.mjs --name "dev-$SLUG" --exec -- node .github/scripts/host-ci.mjs deploy --environment preview --fixed-address --pass-env DATABASE_URL') && /BASE_KEY: \$\{\{ secrets\.BASE_KEY \}\}/.test(text[F.preview]) && !/steps\.db\.outputs/.test(text[F.preview]),
      text[F.preview],
    );
    check("... une base qu'on ne retrouve pas chez git (un premier envoi, un historique repoussé) se vérifie comme un changement, et aucune lecture ne s'arrête en route", text[F.production].includes('! git cat-file -e "$BEFORE^{commit}"') && !/grep -q/.test(text[F.production]));
    const bare = Object.fromEntries(gh.organisationAutomations({ branch: "principale", database: null }).map((f) => [f.path, f.content]));
    check(
      "sans copie ni garde-fou : un changement qui retire quelque chose n'est jamais appliqué seul, et l'aperçu se met en ligne sans copie",
      /ne sait pas l'essayer sur une copie jetable[^\n]*\n\s*exit 1\n/.test(bare[F.production]) && !/BASE_KEY|garde-du-schema/.test(bare[F.production]) && bare[F.preview].includes("node .github/scripts/host-ci.mjs deploy --environment preview --fixed-address\n") && !/copie-de-branche|SLUG=/.test(bare[F.preview]),
      bare[F.preview],
    );
    check("... et aucun ne nomme le fournisseur de la base d'aujourd'hui, avec sa déclaration ou sans", [...files.map((f) => f.content), ...Object.values(bare)].every((t) => !/neon/i.test(t)));
    const dir = join(SCRIPTS, "forge", "providers", "github", "workflows", "organisation");
    const shipped = JSON.parse(readFileSync(join(dir, "shipped-before-the-mark.json"), "utf8")).files ?? {};
    const hex = (d) => /^[0-9a-f]{64}$/.test(d);
    const before = Object.fromEntries(files.map((f) => [f.path, f.before]));
    check("les versions publiées avant la marque : celles de la mise en production et de l'aperçu, en empreintes, rendues avec eux", before[F.production].length >= 5 && before[F.production].every(hex) && before[F.preview].length >= 4 && before[F.preview].every(hex) && before[F.write].length === 0 && before[F.read].length === 0 && Object.keys(shipped).every((f) => existsSync(join(dir, f))));
    check("l'écriture et la lecture scellées : lancées avec leurs entrées, ce qui est lu laissé sous le nom que lit le transport", /workflow_dispatch:/.test(text[F.write]) && /transport\.mjs write-vars/.test(text[F.write]) && /transport\.mjs read-vars --out sealed\.json/.test(text[F.read]) && /\n {10}name: sealed\n/.test(text[F.read]));
    const notOne = (() => {
      try {
        gh.organisationAutomations({ branch: "principale", database: { repoSecrets: ["base key"] } });
        return null;
      } catch (e) {
        return e;
      }
    })();
    check("une déclaration de la base qui n'en est pas une : rien n'est rendu", notOne?.code === EXIT.ERROR, notOne?.message);
  }
  console.log("── La vraie barrière, là où la formule la permet (règle 8) ──");
  put(world({ protectionPlan: false }));
  asOrganisation();
  e = await threw(() => gh.protectBranch(R, "principale"));
  check("sur le gratuit, GitHub refuse : « non pris en charge », avec la procédure (code 6)", e?.code === EXIT.UNSUPPORTED && /Team/.test(e.procedure ?? ""), e?.message);
  put(world());
  const prot = await gh.protectBranch(R, "principale");
  const rule = get().repos[R].protection.principale;
  check("sur une formule qui le permet, la branche principale n'est plus qu'aux mainteneurs, relue", prot.protected === true && Array.isArray(rule?.restrictions?.users) && rule.restrictions.users.length === 0 && rule.allow_force_pushes === false);
  e = await threw(() => gh.protectBranch("alice/carnet", "main"));
  check("le dépôt d'une personne ne peut pas réserver qui fusionne : « non pris en charge »", e?.code === EXIT.UNSUPPORTED && !get().repos["alice/carnet"].protection.main, e?.message);

  console.log("── Ce que coûtent les automatismes (règle 11) ──");
  put(world());
  asOrganisation();
  let lim = await gh.limits();
  check("la formule de l'organisation est lue chez GitHub, pas supposée (règle 5)", lim.plan === "free" && lim.account === "acme" && lim.minutes.included === 2000 && lim.storageGb === 0.5 && lim.barrier === "lock", JSON.stringify(lim));
  tweak((s) => (s.accounts.acme.plan = { name: "team" }));
  lim = await gh.limits();
  check("une organisation en Team : 3 000 minutes, et la vraie barrière", lim.plan === "team" && lim.minutes.included === 3000 && lim.barrier === "protected-branch", JSON.stringify(lim));
  asSession();
  lim = await gh.limits();
  check("une formule qui ne se montre pas est « inconnue », avec ce que toute formule inclut au moins", lim.plan === "unknown" && lim.minutes.included === null && lim.minutes.atLeast === 2000 && lim.barrier === "lock", JSON.stringify(lim));
  tweak((s) => (s.accounts.alice.plan = { name: "pro" }));
  lim = await gh.limits();
  check("le compte d'une personne en Pro : 3 000 minutes, mais pas de vraie barrière", lim.plan === "pro" && lim.minutes.included === 3000 && lim.barrier === "lock", JSON.stringify(lim));
  put(world({ fail: { "GET orgs/acme": 500 } }));
  asOrganisation();
  lim = await gh.limits();
  check("une formule que GitHub ne rend pas est « inconnue », jamais une erreur ni la gratuite (règle 11)", lim.plan === "unknown" && lim.account === "acme" && lim.minutes.included === null && lim.barrier === "lock", JSON.stringify(lim));
  gh.configure({ credential: () => ORG_KEY, identity: "organisation", options: { account: () => { throw Object.assign(new Error("closed"), { code: EXIT.LOCKED }); } } });
  check("un coffre fermé reste une réponse à part, pas une formule inconnue (règle 4)", (await threw(() => gh.limits()))?.code === EXIT.LOCKED);
  put(world({ usage: { acme: [
    { product: "Actions", sku: "actions_linux", unitType: "minutes", grossQuantity: 1500, discountQuantity: 1500, netQuantity: 0 },
    { product: "Actions", sku: "actions_windows", unitType: "minutes", grossQuantity: 700, discountQuantity: 500, netQuantity: 200 },
    { product: "Actions", sku: "actions_storage", unitType: "GigabyteHours", grossQuantity: 3, discountQuantity: 3, netQuantity: 0 },
  ] } }));
  asOrganisation();
  let q = await gh.quotas();
  const minutes = q.metrics?.[0];
  check("les minutes du mois, lues dans le relevé de GitHub : consommées, couvertes, facturées", q.available === true && minutes?.used === 2200 && minutes.covered === 2000 && minutes.billed === 200 && minutes.included === 2000, JSON.stringify(q));
  put(world({ usageScope: "user" }));
  asSession();
  q = await gh.quotas();
  check("un relevé refusé faute d'un droit dit lequel, et où le lire, sans le demander", q.available === false && /"user"/.test(q.note) && /Billing and licensing/.test(q.note) && !/gh auth refresh/.test(q.note), JSON.stringify(q));
  put(world({ usage: {} }));
  asOrganisation();
  q = await gh.quotas();
  check("un relevé introuvable est « inconnu », jamais zéro minute", q.available === false && q.metrics.length === 0, JSON.stringify(q));

  console.log("── Les verbes communs ──");
  const reqs = gh.requirements();
  check("ce qu'il faut sur une machine : la ligne de commande de GitHub", reqs.clis?.some((c) => c.name === "gh"));
  const lines = gh.rules();
  check("les règles d'un projet nomment la forge et la branche qui publie, sans promettre de verrou", lines.length > 0 && lines.some((l) => /GitHub/.test(l)) && !lines.some((l) => /lock|verrou/i.test(l)));
  const sub = await gh.subprocessor();
  check("l'entrée de confidentialité de la forge, distincte de celle des tâches planifiées", sub.key === "github" && sub.entry.key === "github" && sub.entry.country === "US" && sub.entry.isEUResident === false && sub.entry.transferMechanism && sub.entry.i18n?.en?.purpose);
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} vérifications`);
if (failures) {
  console.log(`${failures} échec(s)`);
  process.exitCode = 1;
}
