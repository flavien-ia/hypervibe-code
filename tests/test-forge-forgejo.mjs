#!/usr/bin/env node
// test-forge-forgejo.mjs - The Forgejo module of the forge (scripts/forge/providers/forgejo/index.mjs),
// verb by verb, against a stand-in for an instance (tests/fixtures/fake-forgejo.mjs, through
// HYPERVIBE_FORGEJO_STANDIN): the rules of scripts/forge/contract.mjs (marked "règle N"), both
// identities, the instance as a setting, what each version allows, and the facade opening it when a
// manifest chooses it. No network, never the vault: the vault is one this recette plays, and the keys
// are values of this recette.
//
//   node tests/test-forge-forgejo.mjs

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { readFakeState } from "./fixtures/fake-state.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const WORK = mkdtempSync(join(tmpdir(), "hv-forge-fj-"));
const STATE = join(WORK, "forgejo.json");
process.env.HYPERVIBE_STACK_HOME = join(WORK, "home");
process.env.HYPERVIBE_FORGEJO_STANDIN = join(HERE, "fixtures", "fake-forgejo.mjs");
process.env.FAKE_FORGEJO_STATE = STATE;
process.env.HYPERVIBE_FORGE_POLL_MS = "5";
process.env.HYPERVIBE_FORGE_APPEAR_MS = "60";
delete process.env.HYPERVIBE_STACK_FORGE;

const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { EXIT, assertModule, costProblems } = await load("stack/contract.mjs");
const { MANAGEMENT, CI_CONTEXT, CI_CONTEXT_EXPORTS, PUBLISH_LIST, markShipped, untouchedShipped } = await load("forge/contract.mjs");
const facade = await load("forge/forge.mjs");
const fj = await load("forge/providers/forgejo/index.mjs");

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
async function outcome(fn) {
  try {
    return await fn();
  } catch (e) {
    return { error: e?.message || String(e), code: e?.code };
  }
}

// ── the world the stand-in answers from ──────────────────────────────────────
// Keys of this recette, assembled at run time (no key is ever written whole in a file).
const KEY = ["cle", "personne", "recette"].join("-");
const ORG_KEY = ["cle", "organisation", "recette"].join("-");
const BOB_KEY = ["cle", "collaborateur", "recette"].join("-");
const URL_ = "https://forge.recette";
let ids = 100;
const repo = (extra = {}) => ({ id: (ids += 1), private: true, description: "", archived: false, default_branch: "principale", branches: { principale: ["c0"] }, files: { principale: { "README.md": { content: "# site\n" } } }, tags: {}, secrets: {}, variables: {}, collaborators: {}, protected: {}, pulls: [], runs: [], ...extra });
const world = (extra = {}) => ({
  version: "16.0.5+gitea-1.22.0",
  tokens: { [KEY]: "alice", [ORG_KEY]: "acme-robot", [BOB_KEY]: "bob" },
  users: { alice: { id: 11 }, bob: { id: 12 }, carla: { id: 13 }, "acme-robot": { id: 14 } },
  orgs: { acme: { id: 21, owners: ["acme-robot"] } },
  runners: [{ id: 1, name: "runner-1", status: "idle" }],
  repos: { "acme/site.fr": repo({ collaborators: { bob: "write" } }), "alice/carnet": repo() },
  ...extra,
});
const put = (s) => writeFileSync(STATE, JSON.stringify(s));
const get = () => readFakeState(STATE);
const tweak = (fn) => {
  const s = get();
  delete s.calls;
  fn(s);
  put(s);
};
const calls = () => get().calls ?? [];
const R = "acme/site.fr";
const vaultOf = (fields) => (item, field) => {
  if (item !== "FORGEJO") throw Object.assign(new Error("no such item"), { code: EXIT.NOT_FOUND });
  if (fields === "locked") throw Object.assign(new Error("locked"), { code: EXIT.LOCKED });
  if (!(field in fields)) throw Object.assign(new Error("no such field"), { code: EXIT.FIELD_NOT_FOUND });
  return fields[field];
};
const asAlice = (extra = {}) => fj.configure({ credential: () => null, identity: "session", options: { url: URL_, readVault: vaultOf({ token: KEY }), ...extra } });
const asBob = () => fj.configure({ credential: () => null, identity: "session", options: { url: URL_, readVault: vaultOf({ token: BOB_KEY }) } });
const asOrganisation = () => fj.configure({ credential: () => ORG_KEY, identity: "organisation", options: { url: URL_, account: () => "acme", readVault: vaultOf({}) } });
const DEPLOY = ".forgejo/workflows/deploy.yml";
const automation = (job) => markShipped(`name: ${job}\non:\n  push:\n  workflow_dispatch:\njobs:\n  ${job}:\n    if: \${{ vars.HV_PAUSED_${job.toUpperCase()} != '1' }}\n    runs-on: docker\n    steps:\n      - run: echo ${job}\n`);
/** A run as the stand-in keeps it, for the lists that read runs (F2). */
const run = (id, extra = {}) => ({ id, index_in_repo: id, workflow_id: "deploy.yml", commit_sha: "c0", prettyref: "principale", event: "push", status: "success", html_url: `https://forge.recette/${R}/actions/runs/${id}`, trigger_user: { login: "alice" }, started: `2026-11-0${(id % 9) + 1}T08:00:00Z`, stopped: null, jobs: [], ...extra });

const ONLY = process.env.HV_RECETTE_SECTIONS ? new RegExp(process.env.HV_RECETTE_SECTIONS) : null;
async function section(title, body) {
  if (ONLY && !ONLY.test(title)) return;
  console.log(`── ${title} ──`);
  put(world());
  asOrganisation();
  try {
    await body();
  } catch (err) {
    check(`${title} : la section va jusqu'au bout`, false, err?.stack ?? String(err));
  }
}

try {
  await section("Le module, conforme au contrat dès son arrivée", async () => {
    check("conforme : les verbes requis, chaque facultatif porté ou non pris en charge avec sa procédure", assertModule(fj, MANAGEMENT).length === 0, assertModule(fj, MANAGEMENT).join(" | "));
    check("ses coûts, datés et sourcés", costProblems(fj.meta.costs).length === 0, costProblems(fj.meta.costs).join(" | "));
    check("la barrière gratuite : la branche protégée, dite avec sa procédure (règle 8)", fj.meta.barrier.free === "protected-branch" && /Settings, Branches/.test(fj.meta.barrier.procedure));
    check("la clé la plus étroite : celle d'un compte (règle 3)", fj.meta.narrowestAccess === "account");
    check("aucun outil à installer : Forgejo n'a pas de ligne de commande officielle", fj.requirements().clis.length === 0 && /runner/.test(fj.requirements().runner) && fj.requirements().secrets[0].item === "FORGEJO");
    check("la façade le dit à /start-hypervibe-code : aucune ligne de commande à installer (code 6)", (await facade.runCli(["tool", "--os", "win32"], { module: fj, credential: () => null, identity: "session" })).code === EXIT.UNSUPPORTED);
    check("aucun nom de l'environnement, aucune forme de clé (40 chiffres hexadécimaux : la forme d'un commit)", fj.meta.secret.env.length === 0 && fj.meta.secret.shapes.length === 0);
    check("F2 : les verbes lourds portés, sauf trois, chacun avec la procédure de la main", Object.keys(fj.meta.unsupported).sort().join() === "appInstallationPage,cancelInvitation,organisationAutomations" && /SETUP\.md#people/.test(fj.meta.unsupported.cancelInvitation) && /SETUP\.md#organisation-ci/.test(fj.meta.unsupported.organisationAutomations), Object.keys(fj.meta.unsupported).join());
  });

  await section("L'adresse de l'instance est un réglage, jamais écrite dans le code", async () => {
    const text = ["index.mjs", "http.mjs", "sheet.mjs"].map((f) => readFileSync(join(SCRIPTS, "forge", "providers", "forgejo", f), "utf8")).join("\n");
    check("aucune adresse d'instance dans le module", !/https:\/\/(?!codeberg\.org\/forgejo|forgejo\.org\/docs|dinao\.com|www\.codey\.ch|forge\.example)[a-z0-9.-]+\.[a-z]{2,}/i.test(text.replace(/\/\/ .*$/gm, "")));
    fj.configure({ credential: () => null, identity: "session", options: { readVault: vaultOf({ token: KEY }) } });
    check("sans instance, ses hôtes ne désignent aucun dossier (un nom réservé)", fj.meta.hosts.length === 1 && fj.meta.hosts[0].endsWith(".invalid"));
    const before = calls().length;
    const none = await threw(() => fj.repository(R));
    check("... et rien n'est demandé : l'instance n'est pas réglée (code 7), jamais devinée (règle 5)", none?.code === EXIT.NOT_CONFIGURED && /instance/.test(none.message) && calls().length === before, none?.message);
    fj.configure({ credential: () => null, identity: "session", options: { readVault: vaultOf({ url: `${URL_}/`, token: KEY }) } });
    check("l'adresse lue au coffre, sans sa barre finale", (await outcome(() => fj.repository("alice/carnet"))).repo === "alice/carnet" && fj.meta.hosts[0] === "forge.recette");
    for (const bad of ["http://forge.recette", "https://forge.recette/?token=x", "forge.recette", "https://jeton@forge.recette"]) {
      fj.configure({ credential: () => null, identity: "session", options: { url: bad, readVault: vaultOf({ token: KEY }) } });
      const n = calls().length;
      const e = await threw(() => fj.repository(R));
      check(`« ${bad} » refusée avant tout appel (la clé ne voyage jamais en clair)`, e?.code === EXIT.ERROR && calls().length === n, e?.message);
    }
    asAlice();
    check("l'adresse du manifeste fait l'hôte du module", fj.meta.hosts[0] === "forge.recette");
  });

  await section("La clé : dans l'en-tête seulement, celle de l'identité du harnais (règles 2 et 3)", async () => {
    asAlice();
    await fj.repository("alice/carnet");
    const c = calls().at(-1);
    check("la personne agit avec la clé de son compte, rangée au coffre", c.by === "alice" && !c.keyInAddress && !c.raw.includes(KEY) && !c.query.includes(KEY));
    asOrganisation();
    await fj.repository(R);
    check("l'administrateur avec la clé de l'organisation", calls().at(-1).by === "acme-robot");
    fj.configure({ credential: () => null, identity: "session", options: { url: URL_, readVault: vaultOf("locked") } });
    const locked = await threw(() => fj.repository("alice/carnet"));
    check("un coffre fermé est dit tel (code 2), jamais « pas de clé »", locked?.code === EXIT.LOCKED, locked?.message);
    fj.configure({ credential: () => null, identity: "session", options: { url: URL_, readVault: vaultOf({}) } });
    check("aucune clé rangée : personne n'est connecté, jamais un compte deviné", (await fj.signedInAccount()).login === null);
    const st = await fj.status();
    check("... et l'état le dit, avec la procédure", st.signedIn === false && st.reason === "not-configured" && /#sign-in/.test(st.procedure ?? ""), JSON.stringify(st));
    // F3 : l'organisation agit avec sa clé à elle, jamais avec celle de la personne rangée à côté.
    fj.configure({ credential: () => null, identity: "organisation", options: { url: URL_, account: () => "acme", readVault: vaultOf({ token: KEY }) } });
    const before = calls().length;
    const orgSt = await fj.status();
    check("F3 : sans la clé de l'organisation, l'administrateur n'agit pas avec celle de la personne : dite manquante, avec sa section, rien de demandé", orgSt.signedIn === false && orgSt.reason === "not-configured" && /#organisation-key$/.test(orgSt.procedure ?? "") && calls().length === before, JSON.stringify(orgSt));
  });

  await section("L'état : le compte, la version, les exécuteurs", async () => {
    asAlice();
    let st = await fj.status();
    check("le compte, l'instance, sa version et ses exécuteurs", st.signedIn && st.account === "alice" && st.instance === URL_ && /^16\./.test(st.version) && st.runners?.online === 1, JSON.stringify(st));
    tweak((s) => (s.runners = [{ id: 1, name: "r", status: "offline" }]));
    st = await fj.status();
    check("aucun exécuteur qui prenne les tâches : dit, jamais supposé", st.runners?.online === 0 && /runner/.test(st.warning ?? ""), JSON.stringify(st));
    tweak((s) => (s.fail = { "GET /user/actions/runners": 500 }));
    st = await fj.status();
    check("des exécuteurs illisibles : inconnus, jamais « aucun »", st.runners === null && /not known/.test(st.note ?? ""), JSON.stringify(st));
    tweak((s) => (s.tokens = {}));
    st = await fj.status();
    check("une clé refusée : « pas connecté », avec la procédure", st.signedIn === false && st.reason === "not-signed-in", JSON.stringify(st));
  });

  await section("Les dépôts (règles 1, 4, 5 et 12)", async () => {
    const r = await fj.repository(R);
    check("un dépôt, sa branche par défaut lue (règle 5), privé, son adresse donnée par la forge", r.defaultBranch === "principale" && r.private === true && r.remote === "https://forge.recette/acme/site.fr.git");
    check("un nom qui n'est pas celui d'un dépôt de Forgejo : refusé avant tout appel (règle 1)", (await threw(() => fj.repository("acme/equipe/site")))?.code === EXIT.ERROR);
    tweak((s) => { for (let i = 0; i < 60; i += 1) s.repos[`acme/p${i}`] = repo(); });
    check("toutes les pages d'une liste", (await fj.listRepositories("acme")).length === 61);
    // Une instance dont l'administrateur a baissé le plafond des pages (MAX_RESPONSE_ITEMS) rend 30
    // éléments quand on en demande 50 : une page pleine, jamais la dernière (relecture du 19/11/2026).
    tweak((s) => (s.maxItems = 30));
    check("une instance qui plafonne ses pages à 30 : la liste entière, jamais coupée à sa première page pleine", (await fj.listRepositories("acme")).length === 61);
    tweak((s) => { delete s.maxItems; });
    tweak((s) => (s.pageFails = { "/orgs/acme/repos": 2 }));
    check("une page en échec : la liste lève, jamais plus courte (règle 4)", (await threw(() => fj.listRepositories("acme"))) !== null);
    let made = await fj.createRepository({ owner: "acme", name: "neuf", description: "Projet" });
    const sent = calls().find((c) => c.method === "POST" && c.path === "/orgs/acme/repos");
    check("créé dans l'espace de l'organisation, privé, relu", made.created && made.repo.private === true && sent?.body?.private === true && sent?.body?.auto_init === true);
    made = await fj.createRepository({ owner: "acme", name: "neuf" });
    check("... déjà là : trouvé, pas recréé", made.created === false);
    check("avec la clé de l'organisation, jamais ailleurs que chez elle (règle 12)", (await threw(() => fj.createRepository({ owner: "alice", name: "x" })))?.code === EXIT.ERROR);
    tweak((s) => (s.lost = ["POST /orgs/acme/repos"]));
    check("une création acceptée et jamais montrée n'est pas dite faite", /never shown/.test((await threw(() => fj.createRepository({ owner: "acme", name: "perdu" })))?.message ?? ""));
    asAlice();
    made = await fj.createRepository({ owner: "alice", name: "vide", empty: true });
    check("la personne crée dans son propre compte ; vide, sans premier commit", made.created && calls().some((c) => c.path === "/user/repos" && c.body.auto_init === false));
    check("... jamais chez un autre compte", (await threw(() => fj.createRepository({ owner: "carla", name: "x" })))?.code === EXIT.NOT_FOUND);
    asOrganisation();
    check("archivé, relu", (await fj.archiveRepository(R)).archived && (await fj.repository(R)).archived);
    put(world({ lost: ["PATCH /repos/acme/site.fr"] }));
    check("un archivage perdu n'est pas dit fait", (await threw(() => fj.archiveRepository(R))) !== null);
  });

  await section("Les fichiers sans clone", async () => {
    check("un fichier absent : null, après une lecture réussie", (await fj.readFile(R, "absent.txt")) === null);
    tweak((s) => (s.fail = { "GET /repos/acme/site.fr/contents": 500 }));
    check("une lecture ratée lève, jamais « absent » (règle 4)", (await threw(() => fj.readFile(R, "README.md"))) !== null);
    tweak((s) => (s.fail = {}));
    const w = await fj.putFile(R, "docs/a b.md", "un\n", { message: "Ajout" });
    const read = await fj.readFile(R, "docs/a b.md");
    check("écrit sur la branche par défaut lue, relu, avec son sha", read?.content === "un\n" && read.sha === w.sha);
    check("remplacer sans nommer le fichier remplacé : refusé", (await threw(() => fj.putFile(R, "docs/a b.md", "deux\n", { message: "x" }))) !== null && (await fj.readFile(R, "docs/a b.md")).content === "un\n");
    await fj.putFile(R, "docs/a b.md", "deux\n", { message: "x", sha: w.sha });
    check("... en le nommant : remplacé", (await fj.readFile(R, "docs/a b.md")).content === "deux\n");
    tweak((s) => (s.lost = ["PUT /repos/acme/site.fr/contents"]));
    check("une écriture perdue n'est pas dite faite", (await threw(async () => fj.putFile(R, "docs/a b.md", "trois\n", { message: "x", sha: (await fj.readFile(R, "docs/a b.md")).sha }))) !== null);
    tweak((s) => (s.lost = []));
    check("retiré, relu absent", (await fj.removeFile(R, "docs/a b.md", { message: "Retrait" })).removed && (await fj.readFile(R, "docs/a b.md")) === null);
    check("un dossier n'est pas un fichier", (await fj.readFile(R, "docs")) === null);
  });

  await section("Les branches, les étiquettes, les comparaisons (règles 4 et 7)", async () => {
    const b = await fj.createBranch(R, "collab/bob");
    check("une branche créée depuis la branche par défaut, relue", b.created && (await fj.branch(R, "collab/bob"))?.sha === b.sha);
    await fj.putFile(R, "x.txt", "x", { message: "travail", branch: "collab/bob" });
    const c = await fj.compareBranches(R, "principale", "collab/bob");
    check("ce que la branche a en plus, et en moins", c.ahead === 1 && c.behind === 0, JSON.stringify(c));
    tweak((s) => (s.noTotal = true));
    check("une comparaison sans compte : inconnue, jamais « rien en avance »", (await threw(() => fj.compareBranches(R, "principale", "collab/bob"))) !== null);
    check("... et la branche n'est pas supprimée sur une comparaison inconnue", (await threw(() => fj.deleteBranch(R, "collab/bob"))) !== null && (await fj.branch(R, "collab/bob")) !== null);
    tweak((s) => (s.noTotal = false));
    check("une branche en avance, sans étiquette relue à son dernier commit : jamais supprimée (règle 7)", (await threw(() => fj.deleteBranch(R, "collab/bob"))) !== null);
    const at = (await fj.branch(R, "collab/bob")).sha;
    await fj.tag(R, "garde-bob", at);
    check("gardée sous une étiquette relue : supprimée, relue absente", (await fj.deleteBranch(R, "collab/bob", { keptAs: "garde-bob" })).deleted && (await fj.branch(R, "collab/bob")) === null);
    check("la branche par défaut n'est jamais supprimée", (await threw(() => fj.deleteBranch(R, "principale"))) !== null);
    tweak((s) => (s.commitLogins = { c0: "alice" }));
    const log = await fj.commits(R, { ref: "principale", limit: 5 });
    check("les commits d'une branche, le compte que la forge leur lie, jamais deviné", log[0]?.sha === "c0" && log[0].login === "alice" && (await fj.branches(R)).some((x) => x.name === "principale"));
  });

  await section("Les demandes de fusion", async () => {
    await fj.createBranch(R, "fonction");
    await fj.putFile(R, "f.txt", "f", { message: "f", branch: "fonction" });
    const pr = await fj.openMergeRequest(R, { head: "fonction", title: "Fonction" });
    check("ouverte vers la branche par défaut lue", pr.id === "1" && (await fj.findMergeRequest(R, { head: "fonction" }))?.state === "open");
    tweak((s) => s.repos[R].pulls.push({ number: 2, head: "autre", base: "principale", title: "fourche", by: "carla", state: "open", fork: true }));
    check("jamais celle d'une fourche qui porte le même nom de branche", (await fj.findMergeRequest(R, { head: "autre" })) === null);
    const merged = await fj.mergeMergeRequest(R, pr.id);
    const s = get();
    check("fusionnée au commit lu ; le commit de fusion rendu, celui que suit le déploiement (règle 6)", merged.sha === s.repos[R].branches.principale.at(-1) && calls().some((c) => c.path === "/repos/acme/site.fr/pulls/1/merge" && c.body.head_commit_id));
    check("la fusion écrit son titre et son message, jamais les messages de la branche (banc du 08/11/2026)", calls().some((c) => c.path === "/repos/acme/site.fr/pulls/1/merge" && typeof c.body.MergeMessageField === "string" && c.body.MergeMessageField.length > 0 && /\(#1\)$/.test(c.body.MergeTitleField ?? "") && !/skip ci/i.test(`${c.body.MergeTitleField} ${c.body.MergeMessageField}`)));
    check("une demande déjà fusionnée ne l'est pas deux fois", (await threw(() => fj.mergeMergeRequest(R, pr.id))) !== null);
  });

  await section("Les secrets et les variables (règles 2 et 4)", async () => {
    const value = ["valeur", "secrete", "recette"].join("-");
    await fj.setSecret(R, "HOST_TOKEN", value);
    const c = calls().find((x) => x.method === "PUT" && x.path.endsWith("/actions/secrets/HOST_TOKEN"));
    check("la valeur dans le corps seulement, jamais dans l'adresse (règle 2)", c?.body?.data === value && !c.raw.includes(value) && !c.query.includes(value));
    check("la liste rend des noms seulement", [...(await fj.secretNames(R))].join() === "HOST_TOKEN" && !JSON.stringify(calls().filter((x) => x.method === "GET").map((x) => x.path)).includes(value));
    check("une valeur vide n'est jamais écrite", (await threw(() => fj.setSecret(R, "HOST_TOKEN", " "))) !== null);
    await fj.deleteSecret(R, "HOST_TOKEN");
    await fj.deleteSecret(R, "HOST_TOKEN");
    check("retiré, relu ; déjà parti n'est pas une erreur", (await fj.secretNames(R)).size === 0);
    tweak((s) => (s.lost = ["PUT /repos/acme/site.fr/actions/secrets"]));
    check("un secret accepté et pas listé n'est pas dit posé", (await threw(() => fj.setSecret(R, "HOST_TOKEN", value))) !== null);
    tweak((s) => (s.lost = []));
    check("une variable absente : « absente » après une lecture réussie", (await fj.readVariable(R, "SITE")).exists === false);
    await fj.setVariable(R, "SITE", "un");
    await fj.setVariable(R, "SITE", "deux");
    check("écrite, puis changée, relue", (await fj.readVariable(R, "SITE")).value === "deux");
    tweak((s) => (s.fail = { "GET /repos/acme/site.fr/actions/variables": 500 }));
    check("une lecture ratée lève, jamais « absente » (règle 4)", (await threw(() => fj.readVariable(R, "SITE"))) !== null);
    tweak((s) => (s.fail = {}));
    await fj.deleteVariable(R, "SITE");
    check("retirée, relue absente", (await fj.readVariable(R, "SITE")).exists === false);
    asBob();
    check("un collaborateur ne lit aucun secret : la liste lève, jamais vide (règle 4)", (await threw(() => fj.secretNames(R)))?.status === 403);
  });

  await section("La valeur que lit tout collaborateur, et qui publie (règles 8 et 9)", async () => {
    const runs = get().repos[R].runs.length;
    await fj.setSharedValue(R, "TRANSPORT_PUBLIC_KEY", "cle-publique");
    const msg = Object.values(get().repos[R].messages ?? {}).at(-1);
    check("un fichier de la branche par défaut, posé sans lancer d'automatisme", (await fj.readFile(R, ".forgejo/shared/TRANSPORT_PUBLIC_KEY"))?.content === "cle-publique\n" && /\[skip ci\]/.test(msg) && get().repos[R].runs.length === runs);
    check("... inchangé : rien de réécrit", (await fj.setSharedValue(R, "TRANSPORT_PUBLIC_KEY", "cle-publique")).changed === false);
    asBob();
    check("un collaborateur la lit, lui qui ne lit aucune variable", (await fj.readSharedValue(R, "TRANSPORT_PUBLIC_KEY")).value === "cle-publique" && (await threw(() => fj.readVariable(R, "X")))?.status === 403);
    asOrganisation();
    check("une valeur sur deux lignes, ou un nom qui n'en est pas un : refusés", (await threw(() => fj.setSharedValue(R, "CLE", "a\nb"))) !== null && (await threw(() => fj.readSharedValue(R, "../x"))) !== null);
    const g = await fj.grantPublish(R, "bob");
    check("le droit de publier donné, relu", g.changed && (await fj.publishers(R)).join() === "bob" && (await fj.readVariable(R, PUBLISH_LIST)).value === "bob");
    check("... retiré, la liste vide n'est plus une variable", (await fj.revokePublish(R, "bob")).changed && (await fj.readVariable(R, PUBLISH_LIST)).exists === false);
    tweak((s) => (s.fail = { "GET /repos/acme/site.fr/actions/variables": 500 }));
    check("une liste illisible : rien ne change", (await threw(() => fj.grantPublish(R, "bob"))) !== null);
    tweak((s) => { s.fail = {}; s.repos[R].variables[PUBLISH_LIST] = "bob"; s.repos[R].protected = { principale: { push: ["acme-robot"], merge: ["acme-robot"] } }; });
    asBob();
    const m = await fj.mayPublish(R);
    check("la barrière de Forgejo d'abord : qui ne peut ni pousser ni fusionner ne publie pas, quoi que dise la liste", m.may === false && m.login === "bob", JSON.stringify(m));
    tweak((s) => (s.repos[R].protected = {}));
    check("... sans barrière, la liste qu'il ne lit pas : inconnu, jamais deviné", (await fj.mayPublish(R)).may === null);
    asOrganisation();
    check("la clé de l'organisation lit la liste", (await fj.mayPublish(R, { login: "bob" })).may === true);
  });

  await section("Les automatismes : écrire, lancer CE passage, le suivre (règles 6 et 10)", async () => {
    const text = automation("deploy");
    check("écrit, marqué", (await fj.writeAutomation(R, DEPLOY, text)).written && untouchedShipped((await fj.readFile(R, DEPLOY)).content));
    tweak((s) => { const f = s.repos[R].files.principale[DEPLOY]; f.content += "# ajout de la personne\n"; });
    check("une copie retouchée est gardée, et dite (règle 10)", (await fj.writeAutomation(R, DEPLOY, text)).kept === "edited");
    check("... remplacée seulement sur la parole de la personne", (await fj.writeAutomation(R, DEPLOY, text, { replace: true })).written);
    const run = await fj.runAutomation(R, "deploy.yml", { inputs: { site: "vitrine", n: 2 } });
    const sent = calls().find((c) => c.path.endsWith("/actions/workflows/deploy.yml/dispatches"));
    check("CE passage : son identifiant lu dans la réponse (règle 6)", /^\d+$/.test(run.id) && sent?.body?.return_run_info === true && sent.body.ref === "principale" && sent.body.inputs.n === "2", JSON.stringify(sent?.body));
    tweak((s) => (s.log = "étape\nHV-NOTICE {\"title\":\"Deployment\",\"message\":\"en ligne\"}\nSITE_URL https://vitrine.example\n"));
    const run2 = await fj.runAutomation(R, "deploy.yml");
    const end = await fj.waitRun(R, run2.id, { timeoutSeconds: 1 });
    check("suivi jusqu'au bout, ce qu'il a dit pour le harnais lu dans son journal", end.state === "success" && end.id === run2.id && end.notes?.Deployment === "en ligne", JSON.stringify(end));
    const res = await fj.runResult(R, run2.id, { markers: ["SITE_URL"] });
    check("ses marqueurs, la première valeur de chacun", res.markers?.SITE_URL === "https://vitrine.example", JSON.stringify(res));
    tweak((s) => { s.conclusion = "failure"; s.log = "HV-ERROR la clé du site est refusée\n"; });
    const bad = await fj.waitRun(R, (await fj.runAutomation(R, "deploy.yml")).id, { timeoutSeconds: 1 });
    check("un passage raté, avec sa raison dans ses mots", bad.state === "failed" && /clé du site/.test(bad.reason ?? ""), JSON.stringify(bad));
    tweak((s) => { s.conclusion = "success"; s.runners = []; });
    const stuck = await fj.waitRun(R, (await fj.runAutomation(R, "deploy.yml")).id, { timeoutSeconds: 0.05 });
    check("sans exécuteur, le passage attend : son délai dit pourquoi", stuck.state === "timeout" && /runner/.test(stuck.reason ?? ""), JSON.stringify(stuck));
    tweak((s) => { s.runners = [{ id: 1, status: "idle" }]; s.noRunId = true; });
    check("lancé sans identifiant rendu : jamais suivi à l'aveugle (règle 6)", /not followed blind/.test((await threw(() => fj.runAutomation(R, "deploy.yml")))?.message ?? ""));
    tweak((s) => (s.noRunId = false));
    check("un automatisme que le dépôt ne porte pas : absent", (await threw(() => fj.runAutomation(R, "absent.yml")))?.code === EXIT.NOT_FOUND);
    check("un nom qui n'est pas celui d'un fichier : refusé avant tout appel", (await threw(() => fj.runAutomation(R, "../x")))?.code === EXIT.ERROR);
  });

  await section("LE déploiement d'un commit, la relance, la pause", async () => {
    await fj.writeAutomation(R, DEPLOY, automation("deploy"));
    await fj.putFile(R, "page.html", "un", { message: "Une page" });
    const shaA = get().repos[R].branches.principale.at(-1);
    await fj.putFile(R, "page.html", "deux", { message: "Une autre", sha: (await fj.readFile(R, "page.html")).sha });
    tweak((s) => (s.ignoreShaFilter = true));
    const d = await fj.waitDeployment(R, { sha: shaA, timeoutSeconds: 1 });
    const runA = get().repos[R].runs.find((x) => x.commit_sha === shaA);
    check("le passage de CE commit, même quand la forge en rend d'autres (règle 6)", d.state === "success" && d.id === String(runA.id) && d.sha === shaA, JSON.stringify(d));
    check("sans commit : refusé, jamais « le dernier »", (await threw(() => fj.waitDeployment(R, {}))) !== null);
    const none = await fj.waitDeployment(R, { sha: "f".repeat(40), timeoutSeconds: 0.02 });
    check("un commit qu'aucun passage ne déploie : dit", none.state === "timeout" && /nothing deploys|no run/.test(none.reason ?? ""), JSON.stringify(none));
    const e16 = await threw(() => fj.rerun(R, String(runA.id)));
    check("relancer avant la v17 : non pris en charge, avec sa procédure (code 6)", e16?.code === EXIT.UNSUPPORTED && /#versions/.test(e16.procedure ?? ""), e16?.message);
    // Banc européen, 08/11/2026 : une instance qui exige d'être connecté pour tout refuse aussi sa
    // version sans clé (403). La relance v17 se fait ici sur une telle instance.
    tweak((s) => { s.version = "17.0.1"; s.signinRequired = true; });
    asOrganisation();
    tweak((s) => (s.runStatus = "running"));
    const again = await fj.rerun(R, String(runA.id));
    check("v17 : CE passage repart, le même, montré reparti", again.id === String(runA.id) && again.state === "running" && calls().some((c) => c.path === `/repos/acme/site.fr/actions/runs/${runA.id}/rerun`));
    check("une instance fermée sans connexion (version refusée sans clé) : la version se relit avec la clé", calls().some((c) => c.path === "/version" && c.by));
    tweak((s) => { delete s.signinRequired; s.version = "15.0.3"; delete s.runStatus; s.repos[R].runs.find((x) => x.id === runA.id).status = "success"; });
    asOrganisation();
    const e15 = await threw(() => fj.runResult(R, String(runA.id), { markers: ["X"] }));
    check("v15 : ses journaux ne se lisent pas, c'est dit, jamais « rien d'imprimé » (règle 4)", e15?.code === EXIT.UNSUPPORTED, e15?.message);
    tweak((s) => (s.version = "16.0.5"));
    asOrganisation();
    tweak((s) => (s.logUnreadable = true));
    check("un journal illisible lève (règle 4)", (await threw(() => fj.runResult(R, String(runA.id), { markers: ["X"] }))) !== null);
    tweak((s) => (s.logUnreadable = false));
    check("mis en pause : la variable que lisent ses tâches, relue", (await fj.setAutomationEnabled(R, "deploy.yml", false)).enabled === false && (await fj.readVariable(R, "HV_PAUSED_DEPLOY")).value === "1");
    const paused = await fj.waitRun(R, (await fj.runAutomation(R, "deploy.yml")).id, { timeoutSeconds: 1 });
    check("... un passage lancé saute ses tâches, et la raison nomme la pause", paused.state === "canceled" && /HV_PAUSED_DEPLOY/.test(paused.reason ?? ""), JSON.stringify(paused));
    check("réveillé, relu", (await fj.setAutomationEnabled(R, "deploy.yml", true)).enabled && (await fj.readVariable(R, "HV_PAUSED_DEPLOY")).exists === false);
    check("un automatisme absent ne se met pas en pause", (await threw(() => fj.setAutomationEnabled(R, "absent.yml", false)))?.code === EXIT.NOT_FOUND);
  });

  await section("Les collaborateurs (règle 9)", async () => {
    check("les droits qu'on peut donner, dans les mots de Forgejo", (await fj.roles()).join() === "read,write,admin");
    const list = await fj.collaborators(R);
    check("la liste, le droit de chacun, et s'il pousse", list.length === 1 && list[0].login === "bob" && list[0].role === "write" && list[0].push === true && list[0].pending === false);
    check("ajouté, relu avec son droit", (await fj.addCollaborator(R, "carla", { role: "read" })).state === "added" && (await fj.collaborators(R)).find((c) => c.login === "carla")?.push === false);
    check("un droit qui n'existe pas : refusé", (await threw(() => fj.addCollaborator(R, "carla", { role: "maintainer" }))) !== null);
    check("retiré, relu parti", (await fj.removeCollaborator(R, "carla")).state === "removed" && !(await fj.collaborators(R)).some((c) => c.login === "carla"));
    tweak((s) => (s.lost = ["DELETE /repos/acme/site.fr/collaborators"]));
    check("un retrait perdu n'est pas dit fait", (await threw(() => fj.removeCollaborator(R, "bob"))) !== null);
    tweak((s) => { s.lost = []; s.fail = { "GET /repos/acme/site.fr/collaborators/bob": 500 }; });
    check("un retrait qu'on ne peut relire n'est pas dit fait", (await threw(() => fj.removeCollaborator(R, "bob"))) !== null);
  });

  await section("Les coûts, les plafonds, les règles d'un projet (règle 11)", async () => {
    const l = await fj.limits();
    check("les plafonds, datés : aucune minute comptée par Forgejo, la barrière gratuite", l.plan === "instance" && l.minutes.included === null && l.barrier === "protected-branch" && /^\d{4}-\d{2}-\d{2}$/.test(l.checked) && l.sources.length > 0 && l.account === "acme-robot");
    const qq = await fj.quotas();
    check("pas de minutes à lire : dit", qq.available === false && /runner/.test(qq.note));
    check("les règles d'un projet, l'exécuteur compris", fj.rules().some((r) => /runner/.test(r)));
    const sub = await fj.subprocessor();
    check("l'entrée de confidentialité, à compléter pour l'instance choisie", sub.key === "forgejo" && sub.entry.toComplete === true);
    // Step F3: the instance's host is named in the manifest beside the address, never guessed. Until
    // then the entry says what is missing, with the section of the sheet, and the registry's own
    // script refuses it; named, it is complete, and the registry writes it.
    check("... avec ce qui manque, champ par champ, et la section de la fiche", sub.toComplete === true && ["name", "address", "country", "privacyUrl", "isEUResident"].every((f) => sub.missing.includes(f)) && /SETUP\.md#privacy$/.test(sub.procedure) && sub.entry.name.includes("à préciser") && sub.entry.address === null);
    const site = join(WORK, "registre");
    mkdirSync(join(site, "src", "lib"), { recursive: true });
    writeFileSync(join(site, "package.json"), JSON.stringify({ name: "registre", private: true }));
    const { applyEntry } = await load("privacy/apply-entry.mjs");
    let refused = null;
    try {
      applyEntry(site, sub.entry);
    } catch (e) {
      refused = e;
    }
    check("... et le registre la refuse telle quelle : rien n'est publié à moitié", refused !== null && /address|country|privacyUrl|isEUResident/.test(refused.message), refused?.message);
    const HOST = { name: "Hébergeur Recette SAS", address: "1 rue de la Recette, 75000 Paris, France", country: "FR", isEUResident: true, privacyUrl: "https://hebergeur.recette/confidentialite" };
    asAlice({ host: HOST });
    const named = await fj.subprocessor();
    check("l'hébergeur nommé dans le manifeste : l'entrée est complète, ses mots à lui, rien d'autre de changé", !named.toComplete && named.entry.toComplete === undefined && named.entry.name === HOST.name && named.entry.address === HOST.address && named.entry.country === "FR" && named.entry.isEUResident === true && named.entry.transferMechanism === null && named.entry.privacyUrl === HOST.privacyUrl && named.entry.purpose === sub.entry.purpose && named.entry.key === "forgejo");
    applyEntry(site, named.entry);
    const written = JSON.parse(readFileSync(join(site, "src", "lib", "subprocessors.json"), "utf8"));
    check("... et le registre l'écrit", written.some((e) => e.key === "forgejo" && e.name === HOST.name));
    const S = fj.meta.scheduler.subprocessor;
    check("... comme celle du planificateur, quand la forge est l'horloge", S.key === "forgejo-actions" && S.entry.name === HOST.name && !S.toComplete);
    asAlice({ host: { ...HOST, privacyUrl: "http://hebergeur.recette" } });
    check("une page de confidentialité qui n'est pas en https : dite manquante", (await fj.subprocessor()).missing?.some((f) => /privacyUrl/.test(f)));
    asAlice({ host: { ...HOST, isEUResident: false } });
    check("un hébergeur hors de l'Union sans le mécanisme du transfert : dit manquant, jamais deviné", (await fj.subprocessor()).missing?.join() === "transferMechanism" && fj.meta.scheduler.subprocessor.toComplete === true);
    asAlice({ host: { ...HOST, isEUResident: false, transferMechanism: "Clauses contractuelles types" } });
    check("... avec lui : complète", (await fj.subprocessor()).entry.transferMechanism === "Clauses contractuelles types");
    asOrganisation();
  });

  await section("Le côté intégration continue", async () => {
    check("sans branche : rien d'écrit", (await threw(() => fj.deployAutomations({}))) !== null);
    const files = fj.deployAutomations({ branch: "principale" });
    const prod = files.find((f) => f.path === "deploy.yml")?.content ?? "";
    const prev = files.find((f) => f.path === "preview.yml")?.content ?? "";
    check("deux automatismes marqués, sous les noms de la fiche", files.length === 2 && files.every((f) => untouchedShipped(f.content)) && fj.meta.ciLayout.files.production === "deploy.yml");
    check("la branche lue, la pause, l'exécuteur, le délai, aucun emplacement laissé", /branches: \[principale\]/.test(prod) && /branches-ignore: \[principale\]/.test(prev) && /vars\.HV_PAUSED_DEPLOY != '1'/.test(prod) && /vars\.HV_PAUSED_PREVIEW != '1'/.test(prev) && /runs-on: docker/.test(prod) && /timeout-minutes: 30/.test(prod) && !/\{\{[A-Z_]+\}\}/.test(prod + prev) && /persist-credentials: false/.test(prod));
    check("... qui appellent le script de l'hébergeur rangé à côté d'eux", /node \.forgejo\/scripts\/host-ci\.mjs deploy --environment production/.test(prod) && fj.meta.ciLayout.scripts === ".forgejo/scripts");
    check("aucun fichier racine : Forgejo lit tout son dossier", fj.ciRoot() === null);
    const ctx = fj.ciFiles().find((f) => f.path === CI_CONTEXT)?.content ?? "";
    check("son contexte, sous le nom du contrat, avec chaque fonction", CI_CONTEXT_EXPORTS.every((n) => new RegExp(`^export (?:function ${n}\\(|const ${n} = )`, "m").test(ctx)));
    const dir = join(WORK, "ci");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "ci-context.mjs"), ctx);
    writeFileSync(join(dir, "event.json"), JSON.stringify({ inputs: { cible: "vitrine" } }));
    writeFileSync(join(dir, "essai.mjs"), "import * as c from './ci-context.mjs'; c.mask('valeur-cachee'); c.output('url', 'https://x'); console.log(JSON.stringify({ i: c.inputs(), a: c.actors(), r: c.repository(), k: c.commit() }));");
    const out = join(dir, "out.txt");
    const run = (attempt) => spawnSync(process.execPath, [join(dir, "essai.mjs")], { encoding: "utf8", env: { ...process.env, FORGEJO_EVENT_PATH: join(dir, "event.json"), FORGEJO_ACTOR: "bob", FORGEJO_RUN_ATTEMPT: attempt, FORGEJO_REPOSITORY: R, FORGEJO_SHA: "abc", FORGEJO_REF_NAME: "principale", FORGEJO_OUTPUT: out } });
    const first = run("1");
    const said = JSON.parse(first.stdout.trim().split("\n").at(-1));
    check("le contexte lit les variables de Forgejo", said.i.cible === "vitrine" && said.a.join() === "bob" && said.r === R && said.k.sha === "abc" && readFileSync(out, "utf8") === "url=https://x\n", first.stdout + first.stderr);
    check("mask n'imprime rien, jamais la valeur", !first.stdout.includes("valeur-cachee"));
    const again = JSON.parse(run("2").stdout.trim().split("\n").at(-1));
    check("un passage relancé ajoute un auteur qui n'est le compte de personne", again.a.length === 2 && again.a[0] === "bob" && /\(.+ .+\)/.test(again.a[1]));
  });

  await section("F2 : les gens d'une organisation, ajoutés à ses groupes, jamais invités par une adresse (règles 4, 5 et 9)", async () => {
    check("les organisations dont la clé est parmi les Owners, lues à l'instance (règle 5)", JSON.stringify(await fj.ownedAccounts()) === '["acme"]');
    asAlice();
    check("... une personne de nulle part : aucune", (await fj.ownedAccounts()).length === 0);
    tweak((s) => { s.orgs.beta = { id: 22, owners: ["alice"] }; s.orgs.gamma = { id: 23, teams: [{ id: 2301, name: "Owners", permission: "owner", members: ["carla"] }, { id: 2302, name: "Lecteurs", permission: "read", members: ["alice"] }] }; });
    check("... celles où elle est Owner, jamais celles où elle n'est que membre", JSON.stringify(await fj.ownedAccounts()) === '["beta"]');
    tweak((s) => (s.fail = { "GET /users/alice/orgs/gamma/permissions": 500 }));
    check("... un droit illisible : la liste lève, jamais plus courte (règle 4)", (await threw(() => fj.ownedAccounts())) !== null);
    asOrganisation();
    let people = await fj.members("acme");
    check("les membres, les Owners dits administrateurs, personne en attente", people.length === 1 && people[0].login === "acme-robot" && people[0].role === "admin" && people[0].pending === false, JSON.stringify(people));
    let n = calls().length;
    const byMail = await threw(() => fj.inviteMember("acme", { email: "carla@exemple.fr", role: "member" }));
    check("une adresse n'est jamais invitée : non pris en charge (code 6), ce que fait la personne, et rien n'est demandé", byMail?.code === EXIT.UNSUPPORTED && /#people/.test(byMail.procedure ?? "") && /Create user account/.test(byMail.message) && calls().length === n, byMail?.message);
    const bob = await fj.inviteMember("acme", { login: "bob" });
    people = await fj.members("acme");
    check("un compte de l'instance ajouté comme membre : le groupe du harnais fait d'abord, relu", bob.state === "added" && people.find((m) => m.login === "bob")?.role === "member" && calls().some((c) => c.method === "POST" && c.path === "/orgs/acme/teams" && c.body.name === "Members" && c.body.includes_all_repositories === false), JSON.stringify(bob));
    check("... comme administrateur : parmi les Owners", (await fj.inviteMember("acme", { login: "carla", role: "admin" })).role === "admin" && (await fj.members("acme")).find((m) => m.login === "carla")?.role === "admin");
    const nobody = await threw(() => fj.inviteMember("acme", { login: "inconnu" }));
    check("un compte que l'instance ne connaît pas : absent (code 4), l'administrateur de l'instance le crée", nobody?.code === EXIT.NOT_FOUND && /#people/.test(nobody.procedure ?? ""), nobody?.message);
    check("un administrateur redevient membre : dans le groupe du harnais, plus parmi les Owners, relu", (await fj.setMemberRole("acme", "carla", "member")).role === "member" && (await fj.members("acme")).find((m) => m.login === "carla")?.role === "member");
    check("... et un membre devient administrateur, relu", (await fj.setMemberRole("acme", "bob", "admin")).role === "admin");
    check("retiré de l'organisation, relu parti", (await fj.removeMember("acme", "bob")).removed && !(await fj.members("acme")).some((m) => m.login === "bob"));
    tweak((s) => (s.lost = ["DELETE /orgs/acme/members"]));
    check("un retrait perdu n'est pas dit fait (règle 9)", (await threw(() => fj.removeMember("acme", "carla"))) !== null);
    tweak((s) => (s.lost = ["PUT /teams"]));
    check("un ajout perdu n'est pas dit fait (règle 9)", /not read back/.test((await threw(() => fj.inviteMember("acme", { login: "bob" })))?.message ?? ""));
    tweak((s) => (s.lost = []));
    check("le dernier des Owners ne part pas : Forgejo refuse, et c'est dit", (await threw(() => fj.removeMember("acme", "acme-robot"))) !== null && (await fj.members("acme")).some((m) => m.login === "acme-robot"));
    tweak((s) => (s.fail = { "GET /orgs/acme/members": 500 }));
    check("une liste illisible lève, jamais vide (règle 4)", (await threw(() => fj.members("acme"))) !== null);
  });

  await section("F2 : le transfert d'un dépôt (règle 12)", async () => {
    asAlice();
    put(world({ orgs: { acme: { id: 21, owners: ["acme-robot", "alice"] } } }));
    asAlice();
    const moved = await fj.transferRepository("alice/carnet", { to: "acme" });
    check("vers une organisation dont la clé est Owner : déplacé, relu sous son nouveau propriétaire", moved.state === "transferred" && moved.repo === "acme/carnet" && Boolean(get().repos["acme/carnet"]) && !get().repos["alice/carnet"], JSON.stringify(moved));
    asOrganisation();
    const asked = await fj.transferRepository(R, { to: "bob" });
    check("vers le compte d'une personne : demandé, vu en attente de son accord, rien de dit déplacé", asked.state === "requested" && asked.repo === "bob/site.fr" && Boolean(get().repos[R]?.transfer), JSON.stringify(asked));
    put(world({ orgs: { acme: { id: 21, owners: ["acme-robot"] }, beta: { id: 22, owners: ["carla"] } } }));
    asOrganisation();
    check("vers une organisation qui ne le montre pas, et qui n'attend rien : inconnu, jamais dit fait", /not known/.test((await threw(() => fj.transferRepository(R, { to: "beta" })))?.message ?? ""));
    put(world({ lost: ["POST /repos/acme/site.fr/transfer"] }));
    asOrganisation();
    check("un transfert perdu n'est dit ni fait ni demandé", (await threw(() => fj.transferRepository(R, { to: "bob" }))) !== null);
  });

  await section("F2 : la suppression d'UN dépôt, son droit lu sans rien changer (règle 13)", async () => {
    asAlice();
    let right = await fj.deletionRight("alice/carnet");
    check("son propriétaire : le droit dit inconnu, Forgejo ne disant aucune portée de clé, jamais deviné", right.ok === null && right.account === "alice" && /user: Read and write/.test(right.reason) && /user: Read and write/.test(right.remedy ?? ""), JSON.stringify(right));
    check("... et la suppression immédiate dite avant d'agir", /at once/.test(right.reason));
    asBob();
    right = await fj.deletionRight(R);
    check("un collaborateur qui écrit : pas le droit, et ce qui le donne", right.ok === false && right.account === "bob" && /owner/.test(right.reason) && /Delete this repository/.test(right.remedy ?? ""), JSON.stringify(right));
    asOrganisation();
    tweak((s) => (s.fail = { "GET /users/acme-robot/orgs/acme/permissions": 500 }));
    right = await outcome(() => fj.deletionRight(R));
    check("un droit illisible : inconnu, sans lever (règle 4)", right.ok === null && !right.error, JSON.stringify(right));
    check("un dépôt que la forge ne montre pas : inconnu", (await fj.deletionRight("acme/absent")).ok === null);
    tweak((s) => (s.fail = {}));
    asBob();
    const n = calls().length;
    const refusedBob = await threw(() => fj.deleteRepository(R));
    check("supprimer sans être propriétaire : refusé AVANT toute demande de suppression", refusedBob?.code === EXIT.ERROR && !calls().slice(n).some((c) => c.method === "DELETE") && Boolean(get().repos[R]), refusedBob?.message);
    asAlice();
    tweak((s) => (s.scopes = { [KEY]: ["write:repository"] }));
    const scoped = await threw(() => fj.deleteRepository("alice/carnet"));
    check("une clé sans la portée : Forgejo refuse, c'est dit, le dépôt reste", /scope/.test(scoped?.message ?? "") && Boolean(get().repos["alice/carnet"]), scoped?.message);
    tweak((s) => { delete s.scopes; s.lost = ["DELETE /repos/alice/carnet"]; });
    check("une suppression perdue n'est pas dite faite", /still shows/.test((await threw(() => fj.deleteRepository("alice/carnet")))?.message ?? ""));
    tweak((s) => (s.lost = []));
    const gone = await fj.deleteRepository("alice/carnet");
    check("supprimé par son propriétaire, relu parti, dit tel que Forgejo l'a fait (à l'instant)", gone.deleted && gone.state === "deleted" && gone.repo === "alice/carnet" && !get().repos["alice/carnet"], JSON.stringify(gone));
    check("un dépôt absent : absent (code 4), rien demandé", (await threw(() => fj.deleteRepository("alice/carnet")))?.code === EXIT.NOT_FOUND);
  });

  await section("F2 : la barrière posée sur la parole de la personne (règle 8)", async () => {
    check("réservée à ses responsables, ou pas du tout", (await threw(() => fj.protectBranch(R, "principale", { mergeBy: "everyone" }))) !== null && (await threw(() => fj.protectBranch(R, "absente")))?.code === EXIT.NOT_FOUND);
    tweak((s) => (s.repos[R].protected = { principale: { push: ["bob"], merge: ["bob"] } }));
    const done = await fj.protectBranch(R, "principale");
    const rule = get().repos[R].protected.principale;
    check("une règle déjà là, remise au niveau : pousser et fusionner réservés aux Owners, relue", done.protected && JSON.stringify(rule.pushTeams) === '["Owners"]' && JSON.stringify(rule.mergeTeams) === '["Owners"]' && rule.push.length === 0 && rule.merge.length === 0 && calls().some((c) => c.method === "PATCH"), JSON.stringify(rule));
    asBob();
    check("... un collaborateur qui écrit ne publie plus", (await fj.mayPublish(R)).may === false);
    put(world());
    asAlice();
    check("le dépôt d'une personne : posée, réservée à son propriétaire", (await fj.protectBranch("alice/carnet", "principale")).protected && JSON.stringify(get().repos["alice/carnet"].protected.principale.push) === '["alice"]' && calls().some((c) => c.method === "POST" && c.path.endsWith("/branch_protections")));
    tweak((s) => (s.lost = ["PATCH /repos/alice/carnet/branch_protections"]));
    tweak((s) => (s.repos["alice/carnet"].protected.principale.push = ["bob"]));
    check("une règle perdue n'est pas dite posée", /not read back/.test((await threw(() => fj.protectBranch("alice/carnet", "principale")))?.message ?? ""));
  });

  await section("F2 : ce que CE passage a laissé (règles 4 et 6)", async () => {
    tweak((s) => {
      s.repos[R].runs = [
        run(900, { artifacts: [{ id: 9001, name: "sealed", files: { sealed: "celui d'un autre passage" } }] }),
        run(901, { artifacts: [{ id: 9011, name: "sealed", files: { sealed: "celui-ci" } }, { id: 9012, name: "deux", files: { a: "1", b: "2" } }, { id: 9013, name: "vieux", files: { vieux: "x" }, expired: true }, { id: 9014, name: "abime", files: { abime: "contenu" }, corrupt: true }] }),
      ];
      s.ignoreArtifactFilter = true;
    });
    const got = await fj.artifact(R, "901", "sealed");
    check("CE passage, même quand la forge donne ceux des autres (règle 6)", got?.toString("utf8") === "celui-ci", got?.toString("utf8"));
    tweak((s) => { s.ignoreArtifactFilter = false; s.storedZip = true; });
    check("... une archive dont les fichiers ne sont pas compressés : lue aussi", (await fj.artifact(R, "901", "sealed"))?.toString("utf8") === "celui-ci");
    check("... une archive abîmée : dite illisible, jamais un contenu faux", /could not be read/.test((await threw(() => fj.artifact(R, "901", "abime")))?.message ?? ""));
    check("aucun de ce nom : null, après une lecture réussie", (await fj.artifact(R, "901", "aucun")) === null);
    check("plusieurs fichiers, aucun de ce nom : jamais un choisi au hasard", (await threw(() => fj.artifact(R, "901", "deux"))) !== null);
    check("expiré : dit, jamais « absent »", /expired/.test((await threw(() => fj.artifact(R, "901", "vieux")))?.message ?? ""));
    tweak((s) => (s.fail = { "GET /repos/acme/site.fr/actions/runs/901/artifacts": 500 }));
    check("une liste ratée lève, jamais « absent » (règle 4)", (await threw(() => fj.artifact(R, "901", "sealed"))) !== null);
    const n = calls().length;
    check("un nom qui n'en est pas un : refusé avant tout appel", (await threw(() => fj.artifact(R, "901", "../x")))?.code === EXIT.ERROR && calls().length === n);
    tweak((s) => { s.fail = {}; s.version = "15.0.3"; });
    asOrganisation();
    check("v15 : non pris en charge, avec sa procédure (code 6)", (await threw(() => fj.artifact(R, "901", "sealed")))?.code === EXIT.UNSUPPORTED);
  });

  await section("F2 : les automatismes listés, les passages en cours, la dernière mise en ligne, l'accès de git", async () => {
    const [deploy] = fj.deployAutomations({ branch: "principale" });
    await fj.writeAutomation(R, DEPLOY, deploy.content);
    await fj.putFile(R, ".forgejo/workflows/nuit.yml", "name: Nuit\non:\n  schedule:\n    - cron: '0 3 * * *'\njobs:\n  n:\n    runs-on: docker\n    steps:\n      - run: echo nuit\n", { message: "La nuit [skip ci]" });
    let list = await fj.automations(R);
    check("les automatismes, d'après leurs fichiers sur la branche par défaut, avec leur état", list.length === 2 && list.find((a) => a.path === DEPLOY)?.state === "active" && list.find((a) => a.path.endsWith("nuit.yml"))?.name === "Nuit", JSON.stringify(list));
    await fj.setAutomationEnabled(R, "deploy.yml", false);
    check("... en pause, lue dans sa variable", (await fj.automations(R)).find((a) => a.path === DEPLOY)?.state === "paused");
    check("ceux qui tournent sur un horaire : le seul qui en porte un", JSON.stringify((await fj.scheduledAutomations(R)).map((a) => a.path)) === '[".forgejo/workflows/nuit.yml"]');
    const n = calls().length;
    const own = await threw(() => fj.setAutomationEnabled(R, "nuit.yml", false));
    check("celui d'une personne, qui ne lit pas sa pause : jamais dit en pause, rien de changé (code 6)", own?.code === EXIT.UNSUPPORTED && !calls().slice(n).some((c) => c.method !== "GET") && !("HV_PAUSED_NUIT" in get().repos[R].variables), own?.message);
    tweak((s) => (s.fail = { "GET /repos/acme/site.fr/contents/.forgejo/workflows/nuit.yml": 500 }));
    check("un fichier listé et illisible : la liste lève, jamais plus courte (règle 4)", (await threw(() => fj.automations(R))) !== null && (await threw(() => fj.scheduledAutomations(R))) !== null);
    tweak((s) => (s.fail = {}));
    asAlice();
    check("un dépôt sans dossier d'automatismes : aucun", (await fj.automations("alice/carnet")).length === 0);
    asBob();
    check("un collaborateur, qui ne lit aucune variable : l'état inconnu, jamais deviné", (await fj.automations(R)).find((a) => a.path === DEPLOY)?.state === null);
    asOrganisation();
    tweak((s) => {
      s.repos[R].runs = [run(1, { status: "success" }), run(2, { status: "failure", trigger_user: { login: "bob" } }), run(3, { status: "skipped" }), run(4, { workflow_id: "preview.yml", status: "running" }), run(5, { prettyref: "collab/bob", status: "waiting" }), run(6, { status: "blocked" })];
      s.ignoreRunFilters = true;
    });
    const going = await fj.runsInProgress(R);
    check("les passages en cours, même quand la forge ignore son filtre : jamais un passage fini", going.map((x) => x.id).sort().join() === "4,5,6" && going.find((x) => x.id === "4")?.automation === "preview.yml", JSON.stringify(going));
    tweak((s) => (s.pageFails = { "/repos/acme/site.fr/actions/runs": 1 }));
    check("... une lecture ratée lève, jamais « aucun » (règle 4)", (await threw(() => fj.runsInProgress(R))) !== null);
    tweak((s) => { s.pageFails = {}; s.repos[R].runs.push(run(7, { status: "success" }), run(8, { status: "skipped" })); s.repos[R].runs.find((x) => x.id === 6).status = "success"; s.repos[R].runs.find((x) => x.id === 7).prettyref = "autre"; });
    const last = await fj.lastDeployment(R);
    check("la dernière mise en ligne : la plus récente de la branche par défaut, un passage sauté laissé de côté", last.automation === DEPLOY && last.last?.id === "6" && last.last.state === "success", JSON.stringify(last));
    tweak((s) => (s.repos[R].runs.find((x) => x.id === 6).status = "failure"));
    check("... ratée, et qui l'a lancée", (await fj.lastDeployment(R)).last?.state === "failed" && (await fj.lastDeployment(R)).last?.actor === "alice");
    const access = await fj.gitAccess();
    const basic = Buffer.from(`acme-robot:${ORG_KEY}`, "utf8").toString("base64");
    check("git avec la clé de l'organisation : un en-tête lié à l'adresse de l'instance, dans l'environnement, jamais un argument", access.env.GIT_CONFIG_KEY_0 === "http.https://forge.recette/.extraheader" && access.env.GIT_CONFIG_VALUE_0 === `Authorization: Basic ${basic}` && access.env.GIT_TERMINAL_PROMPT === "0", JSON.stringify(access.env));
    asAlice();
    check("sans son fichier : pas mise en place", (await fj.lastDeployment("alice/carnet")).automation === null);
    check("... rien pour la session : git prend la connexion de la personne", Object.keys((await fj.gitAccess()).env).length === 0);
    // git's own sign-in at the instance, for a person (bench of 07/11/2026, U-2: a push waited on the
    // system's window). A git configuration in memory: what the module writes, and nothing else.
    const conf = new Map();
    const runGit = (args) => {
      const [op, k, v] = args;
      const vals = conf.get(k) ?? [];
      if (op === "--get-all") return vals.length ? { code: 0, out: `${vals.join("\n")}\n`, err: "" } : { code: 1, out: "", err: "" };
      if (op === "--unset-all") return vals.length ? (conf.delete(k), { code: 0, out: "", err: "" }) : { code: 5, out: "", err: "" };
      if (op === "--add") return conf.set(k, [...vals, v]), { code: 0, out: "", err: "" };
      return { code: 2, out: "", err: `unknown ${op}` };
    };
    const CLE_GIT = "credential.https://forge.recette.helper";
    asAlice({ runGit });
    let signIn = await fj.gitSignIn();
    check("la connexion de git à l'instance : absente tant que rien n'est réglé, lue sans rien écrire", signIn.state === "missing" && conf.size === 0 && /#git-sign-in$/.test(signIn.procedure), JSON.stringify(signIn));
    signIn = await fj.setGitSignIn();
    const vals = conf.get(CLE_GIT) ?? [];
    check("... réglée : l'aide du harnais SEULE pour l'adresse de l'instance (l'entrée vide écarte la fenêtre du système), relue", signIn.state === "ready" && signIn.changed === true && vals.length === 2 && vals[0] === "" && /^!node ".*\/forgejo\/git-credential\.mjs"$/.test(vals[1]) && conf.size === 1, JSON.stringify({ signIn, vals }));
    check("... aucune clé dans la configuration de git (règle 2)", !JSON.stringify([...conf]).includes(KEY));
    check("... une seconde fois : rien de changé", (await fj.setGitSignIn()).changed === false && (conf.get(CLE_GIT) ?? []).length === 2);
    conf.set(CLE_GIT, ["manager"]);
    check("une autre aide déjà réglée pour cette adresse : dite, puis remplacée sur demande", (await fj.gitSignIn()).state === "other" && (await fj.setGitSignIn()).replaced === true && (conf.get(CLE_GIT) ?? [])[0] === "");
    const given = await fj.gitCredential({ protocol: "https", host: "forge.recette" });
    check("ce que l'aide donne à git : le compte et la clé de la personne, pour l'instance", given?.username === "alice" && given?.password === KEY, JSON.stringify(given?.username));
    check("... rien pour une autre adresse, ni en clair", (await fj.gitCredential({ protocol: "https", host: "github.com" })) === null && (await fj.gitCredential({ protocol: "http", host: "forge.recette" })) === null && (await fj.gitCredential({ protocol: "https", host: "forge.recette.ailleurs.example" })) === null);
    asAlice({ runGit, readVault: vaultOf("locked") });
    check("... coffre fermé : l'aide le dit, aucune clé donnée", (await threw(() => fj.gitCredential({ protocol: "https", host: "forge.recette" })))?.code === EXIT.LOCKED);
    conf.clear();
    asAlice({ runGit, readVault: vaultOf({ token: "cle-refusee" }) });
    check("une clé que l'instance refuse : rien n'est réglé", (await threw(() => fj.setGitSignIn())) !== null && conf.size === 0);
    asOrganisation();
    check("l'organisation n'a rien à régler : sa clé passe par gitAccess", (await fj.gitSignIn()).state === "not-applicable" && (await fj.setGitSignIn()).changed === false && (await fj.gitCredential({ protocol: "https", host: "forge.recette" })) === null);
    asAlice();
    const tests = fj.testsAutomation({ workingDir: "apps/web" });
    check("la recette à chaque poussée : son fichier, son dossier, l'exécuteur, le délai", tests.path === ".forgejo/workflows/tests.yml" && /working-directory: apps\/web/.test(tests.content) && /runs-on: docker/.test(tests.content) && /timeout-minutes: 20/.test(tests.content) && !/\{\{[A-Z_]+\}\}/.test(tests.content) && /persist-credentials: false/.test(tests.content));
    check("... un dossier qui remonte : refusé, rien d'écrit", (await threw(() => fj.testsAutomation({ workingDir: "../x" }))) !== null);
  });

  await section("F2 : la forge comme horloge, le veilleur, l'export de la semaine", async () => {
    const S = fj.meta.scheduler;
    check("la fiche de son planificateur : nom, pas le plus court, fuseaux, secret, coûts sourcés", S.displayName === "Forgejo Actions" && Number.isInteger(S.minIntervalSeconds) && S.timezones === true && S.secretName === "CRON_SECRET" && costProblems(S.costs).length === 0 && S.subprocessor.entry.toComplete === true);
    const text = fj.taskText({ task: "digest", schedule: "0 8 * * *", timezone: "Europe/Paris", url: "https://site.example/api/cron/digest" });
    check("le texte d'une tâche se relit, rien de deviné", JSON.stringify(fj.readTask(text)) === JSON.stringify({ schedule: "0 8 * * *", timezone: "Europe/Paris", url: "https://site.example/api/cron/digest", byHand: true }) && fj.taskOf(fj.taskPath("digest")) === "digest" && /enable-email-notifications: true/.test(text) && /vars\.HV_PAUSED_CRON_DIGEST != '1'/.test(text) && /runs-on: docker/.test(text) && !/\{\{[A-Z_]+\}\}/.test(text));
    check("... une valeur qui ne passe pas lève, rien n'est écrit", (await threw(() => fj.taskText({ task: "Digest", schedule: "0 8 * * *", url: "https://site.example/api/cron/Digest" })))?.code === EXIT.ERROR && (await threw(() => fj.taskText({ task: "digest", schedule: "0 8 * * *", url: "https://site.example/api/cron/autre" }))) !== null);
    let n = calls().length;
    check("armer, désarmer : rien à faire, le fichier porte son horaire, rien n'est envoyé", (await fj.armSchedule(R, "cron-digest.yml", { schedule: "0 8 * * *", label: "digest" })).armed === false && (await fj.disarmSchedule(R, "cron-digest.yml")).disarmed === false && calls().length === n);
    await fj.putFile(R, fj.taskPath("digest"), markShipped(text), { message: "La tâche [skip ci]" });
    let tasks = await fj.scheduledTasks(R);
    check("les tâches de la branche par défaut, chacune dans son état", tasks.length === 1 && tasks[0].task === "digest" && tasks[0].state === "active", JSON.stringify(tasks.map((t) => [t.task, t.state])));
    check("... une tâche absente : null, après une lecture réussie", (await fj.task(R, "aucune")) === null);
    tweak((s) => {
      s.repos[R].runs = [run(11, { workflow_id: "cron-digest.yml", event: "schedule", status: "success" }), run(12, { workflow_id: "cron-digest.yml", event: "workflow_dispatch", status: "failure" }), run(13, { workflow_id: "cron-digest.yml", event: "schedule", status: "skipped" }), run(14, { workflow_id: "deploy.yml", event: "schedule", status: "failure" })];
      s.ignoreRunFilters = true;
    });
    const runs = await fj.taskRuns(R, "digest");
    const every = await fj.taskRuns(R, "digest", { anyStart: true });
    check("ses passages planifiés seulement, même quand la forge ignore ses filtres ; un passage sauté n'a rien fait", runs.length === 1 && runs[0].ok === true && every.length === 2 && every[0].ok === false, JSON.stringify({ runs, every }));
    tweak((s) => (s.ignoreRunFilters = false));
    const started = await fj.runTask(R, "digest");
    check("un lancement à la main : CE passage, suivi jusqu'au bout", (await fj.waitRun(R, started.id, { timeoutSeconds: 1 })).state === "success");
    check("une tâche mise en pause, relue", (await fj.setTaskEnabled(R, "digest", false)).enabled === false && (await fj.task(R, "digest")).state === "paused");
    tweak((s) => (s.lost = ["DELETE /repos/acme/site.fr/actions/variables"]));
    check("... un réveil jamais appliqué : ce que la forge montre, relu, jamais la demande renvoyée (règle 9)", (await fj.setTaskEnabled(R, "digest", true)).enabled === false);
    tweak((s) => (s.lost = []));
    asBob();
    const unread = await fj.task(R, "digest");
    check("un collaborateur, qui ne lit pas la pause : « inconnu », et pourquoi", unread.state === "unknown" && /owner/.test(unread.detail ?? ""), JSON.stringify(unread));
    asOrganisation();
    tweak((s) => (s.fail = { "GET /repos/acme/site.fr/contents/.forgejo/workflows": 500 }));
    check("une lecture ratée lève, jamais une liste vide (règle 4)", (await threw(() => fj.scheduledTasks(R))) !== null);
    tweak((s) => (s.fail = { "GET /repos/acme/site.fr/actions/runs": 500 }));
    check("... ni des passages vides", (await threw(() => fj.taskRuns(R, "digest"))) !== null);
    tweak((s) => (s.fail = {}));
    check("le droit d'écrire un automatisme : Forgejo n'en garde aucun à part, jamais deviné ; la page des passages sur l'instance", (await fj.mayWriteAutomations()) === null && fj.tasksPage(R, "digest") === `${URL_}/${R}/actions?workflow=cron-digest.yml`);

    const W = fj.meta.watch;
    check("ce qu'est le veilleur ici : son dépôt, son fichier, son horaire, son secret, qui il prévient", ["repository", "description", "file", "schedule", "secret", "notifies", "notificationsPage", "notificationsSetting"].every((k) => typeof W[k] === "string" && W[k]) && W.writeRight === null);
    const wText = fj.watchText({ provider: "memoire-horloge", space: "espace", id: "horloge", everySeconds: 10800, notifies: "alice" });
    const back = fj.readWatch(wText);
    check("le texte d'un veilleur se relit, rien de deviné", back?.provider === "memoire-horloge" && back.space === "espace" && back.id === "horloge" && back.everySeconds === 10800 && back.notifies === "alice" && back.schedule === W.schedule && /enable-email-notifications: true/.test(wText) && !/\{\{[A-Z_]+\}\}/.test(wText) && fj.readWatch("name: autre\n") === null);
    check("... une valeur qui ne passe pas lève", (await threw(() => fj.watchText({ provider: "x", space: "e", id: "h", everySeconds: 60, notifies: "alice" }))) !== null && (await threw(() => fj.watchText({ provider: "x", space: "e", id: "h", everySeconds: 10800, notifies: "a b" }))) !== null);
    asAlice();
    tweak((s) => (s.repos["alice/hypervibe-clock-watch"] = repo({ collaborators: { bob: "admin" } })));
    const WR = "alice/hypervibe-clock-watch";
    check("pas de veilleur : null, après une lecture réussie", (await fj.watchAutomation(WR)) === null);
    await fj.putFile(WR, fj.watchPath(), markShipped(wText), { message: "Le veilleur [skip ci]" });
    await fj.setVariable(WR, "HV_PAUSED_CLOCK_WATCH", "1");
    check("son automatisme tel que la forge le porte, en pause", (await fj.watchAutomation(WR))?.state === "paused");
    const told = await fj.notifyMe(WR);
    check("le propriétaire de son dépôt : prévenu, le veilleur réveillé, relu (règle 9)", told.awake === true && told.state === "active" && (await fj.readVariable(WR, "HV_PAUSED_CLOCK_WATCH")).exists === false, JSON.stringify(told));
    asBob();
    n = calls().length;
    const other = await threw(() => fj.notifyMe(WR));
    check("un autre compte : Forgejo ne prévient que le propriétaire, c'est dit, rien de changé", other?.code === EXIT.UNSUPPORTED && !calls().slice(n).some((c) => c.method !== "GET"), other?.message);
    asAlice();
    await fj.putFile(WR, fj.watchPath(), markShipped(wText.replace("enable-email-notifications: true\n", "")), { message: "x", sha: (await fj.readFile(WR, fj.watchPath())).sha });
    check("un veilleur dont le fichier ne demande pas à prévenir : dit, rien de changé", /enable-email-notifications/.test((await threw(() => fj.notifyMe(WR)))?.message ?? ""));
    check("ses pages, sur l'instance", fj.watchPage(WR) === `${URL_}/${WR}/actions?workflow=clock-watch.yml` && fj.secretsPage(WR) === `${URL_}/${WR}/settings/actions/secrets`);

    asOrganisation();
    const wanted = { schedule: "0 3 * * 1", timezone: "Europe/Paris", script: "db-export.mjs", env: ["DB_EXPORT_URL", "DB_EXPORT_S3_BUCKET"] };
    const eText = fj.exportText(wanted);
    check("le texte d'un export se relit, rien de deviné : son horaire, son fuseau, son script, ses secrets", JSON.stringify(fj.readExport(eText)) === JSON.stringify(wanted) && /node \.forgejo\/scripts\/db-export\.mjs/.test(eText) && /vars\.HV_PAUSED_DB_EXPORT != '1'/.test(eText) && !/\{\{[A-Z_]+\}\}/.test(eText) && fj.readExport("# autre chose\n") === null);
    const refusals = [{ ...wanted, schedule: "chaque lundi" }, { ...wanted, timezone: "Paris; rm" }, { ...wanted, script: "../db-export.mjs" }, { ...wanted, env: [] }, { ...wanted, env: ["db_export_url"] }, { ...wanted, env: ["DB_EXPORT_URL", "$(x)"] }, { ...wanted, env: ["FORGEJO_TOKEN"] }];
    let refusedAll = true;
    for (const r of refusals) if (!(await threw(() => fj.exportText(r)))) refusedAll = false;
    check("... une valeur qui ne passe pas lève, rien n'est écrit", refusedAll);
    check("pas d'export : null, après une lecture réussie", (await fj.exportAutomation(R)) === null);
    await fj.putFile(R, fj.exportPath(), markShipped(eText), { message: "L'export [skip ci]" });
    check("son automatisme tel que la forge le porte", (await fj.exportAutomation(R))?.state === "active" && fj.readExport((await fj.exportAutomation(R)).text)?.script === "db-export.mjs");
    const exp = await fj.runExport(R);
    check("lancé à la main : CE passage, suivi ; ses passages ; sa page", (await fj.waitRun(R, exp.id, { timeoutSeconds: 1 })).state === "success" && (await fj.exportRuns(R, { anyStart: true })).length === 1 && (await fj.exportRuns(R)).length === 0 && fj.exportPage(R) === `${URL_}/${R}/actions?workflow=db-export.yml`);
  });

  await section("La façade l'ouvre quand le manifeste le choisit, avec son adresse", async () => {
    const proj = join(WORK, "projet");
    mkdirSync(join(proj, ".hypervibe"), { recursive: true });
    // L'adresse de l'instance dans le manifeste d'un projet : refusée, par son nom. Elle arrive avec
    // un clone, et la clé Forgejo du coffre la suivrait (revue de la bêta 3.5.0).
    writeFileSync(join(proj, ".hypervibe", "stack.json"), JSON.stringify({ forge: { provider: "forgejo", url: "https://ailleurs.exemple" } }));
    let refus = null;
    try { await facade.openForge({ projectDir: proj, credential: () => ORG_KEY, identity: "organisation" }); } catch (e) { refus = e; }
    check("l'adresse d'une instance dans le manifeste d'un projet : refusée, par son nom, rien demandé à personne", refus?.code === 1 && /"url"/.test(refus.message) && !calls().some((c) => c.host === "ailleurs.exemple"), refus?.message);
    // Sa place : le manifeste de la machine, celui de la personne.
    writeFileSync(join(proj, ".hypervibe", "stack.json"), JSON.stringify({ forge: "forgejo" }));
    mkdirSync(join(process.env.HYPERVIBE_STACK_HOME, ".hypervibe"), { recursive: true });
    writeFileSync(join(process.env.HYPERVIBE_STACK_HOME, ".hypervibe", "stack.json"), JSON.stringify({ forge: { provider: "forgejo", url: URL_ } }));
    const opened = await facade.openForge({ projectDir: proj, credential: () => ORG_KEY, identity: "organisation" });
    check("forge: forgejo, avec son adresse : un choix valide", opened.provider === "forgejo" && opened.module.meta.hosts[0] === "forge.recette", JSON.stringify({ p: opened.provider, h: opened.module?.meta?.hosts }));
    check("... qui agit sur cette instance", (await opened.module.repository(R)).repo === R && calls().at(-1).host === "forge.recette");
  });

  await section("Une instance qui ne répond plus (relecture du 19/11/2026)", async () => {
    // Le vrai chemin (fetch), sans la doublure : une demande qui ne reçoit jamais de réponse doit
    // finir, et dire pourquoi. Le fetch de la recette ne rend la main que si on l'interrompt.
    const { request } = await load("forge/providers/forgejo/http.mjs");
    const standIn = process.env.HYPERVIBE_FORGEJO_STANDIN;
    const realFetch = globalThis.fetch;
    delete process.env.HYPERVIBE_FORGEJO_STANDIN;
    process.env.HYPERVIBE_FORGE_CALL_MS = "60";
    let signalled = false;
    globalThis.fetch = (_url, init = {}) =>
      new Promise((_ok, ko) => {
        signalled = Boolean(init.signal);
        init.signal?.addEventListener("abort", () => ko(init.signal.reason));
      });
    try {
      const r = await Promise.race([request({ url: "https://forge.recette/api/v1/version" }), new Promise((ok) => setTimeout(() => ok("sans fin"), 3000))]);
      check("une demande sans réponse finit après son délai, dite comme telle, jamais une attente sans fin", signalled && r !== "sans fin" && r?.status === 0 && /no answer in/.test(r?.error ?? ""), JSON.stringify(r));
    } finally {
      globalThis.fetch = realFetch;
      process.env.HYPERVIBE_FORGEJO_STANDIN = standIn;
      delete process.env.HYPERVIBE_FORGE_CALL_MS;
    }
  });
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} vérifications.`);
if (failures) {
  console.log(`${failures} échec(s).`);
  process.exit(1);
}
console.log(`${checks}/${checks} vérifications : toutes passent.`);
