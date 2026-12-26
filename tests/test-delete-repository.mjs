#!/usr/bin/env node
// test-delete-repository.mjs - The repository /delete-project designates through the forge's facade
// (scripts/delete-project/_repository.mjs, lot 7, step 3b): the one the project's manifest
// declares, else the one its folder pushes to, a guess only when it pushes nowhere, and a read that
// failed said as such, never "no repository". And the ONE repository it deletes itself (rule 13 of
// the forge contract, step 5f-bis): the one /bootstrap created for the project, declared, at its
// forge, named as the forge names it, the one its folder pushes to; the right read first, never
// given in the person's place; read back, said as the forge did it.
//
// Against the forge kept in memory (tests/fixtures/forge-memory.mjs), then
// execute-deletions.mjs run for real against the stand-in of GitHub's command line
// (tests/fixtures/fake-github.mjs): nothing reaches a real forge.
//
//   node tests/test-delete-repository.mjs

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFakeState } from "./fixtures/fake-state.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const load = (rel) => import(pathToFileURL(join(ROOT, "scripts", rel)).href);
const { repositoryOf, repositoryToDelete, settleRepositoryDeletion, deleteProjectRepository, pauseExportAutomation } = await load("delete-project/_repository.mjs");
const { memoryForge } = await load("../tests/fixtures/forge-memory.mjs");
const { EXIT, ProviderError } = await load("stack/contract.mjs");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 300)})` : ""}`);
}

/** The forge as the facade opens it, its module the one kept in memory: its hosts, the kind it
 *  wrote before its seam, and its setup sheet (where the procedure of a manual deletion lives). */
function opened({ me = "alice" } = {}) {
  const { module, state, seed } = memoryForge({ me });
  const mod = {
    ...module,
    meta: { ...module.meta, manifest: { kinds: ["ancien-depot"] } },
    requirements: () => ({ clis: [], setup: "scripts/forge/providers/memoire/SETUP.md" }),
  };
  return { forge: { module: mod, provider: "memoire", displayName: "Mémoire" }, state, seed };
}
const origin = (path, host = "forge.memoire") => ({ host, path, owner: path.split("/").slice(0, -1).join("/"), name: path.split("/").pop() });

console.log("── Le dépôt du projet, désigné (règle 1) ──");
{
  const { forge, seed, state } = opened();
  seed("acme/vitrine.fr");
  seed("alice/site");
  const r = await repositoryOf({ project: "site", forge, declared: [{ kind: "repository", name: "acme/vitrine.fr" }], origin: origin("alice/site") });
  check("the repository the manifest declares wins over the folder's (rule 1), a dotted name included", r.exists === true && r.repo === "acme/vitrine.fr" && r.foundVia === "manifest" && r.url && r.provider === "memoire", JSON.stringify(r));
  check("... its manual deletion handed over as the module's own procedure", r.procedure === "scripts/forge/providers/memoire/SETUP.md#delete-repository", r.procedure);
  check("... and no account is asked for it", !state.calls.some((c) => c[0] === "signedInAccount"));
  check("... the folder pushes to another repository: said (rule 13 reads it)", r.pushes === false, JSON.stringify(r));
}
{
  const { forge, seed } = opened();
  seed("acme/vitrine");
  const r = await repositoryOf({ project: "site", forge, declared: [{ kind: "ancien-depot", name: "acme/vitrine" }], origin: null });
  check("a repository recorded under the kind the module wrote before its seam is the declared one too", r.exists === true && r.repo === "acme/vitrine" && r.foundVia === "manifest", JSON.stringify(r));
  check("... a folder that pushes nowhere pushes to no repository", r.pushes === false);
}
{
  const { forge, seed } = opened();
  seed("acme/site");
  const r = await repositoryOf({ project: "site", forge, declared: [{ kind: "dns-zone", name: "site.example" }], origin: origin("acme/site") });
  check("nothing declared: the repository the folder pushes to", r.exists === true && r.repo === "acme/site" && r.foundVia === "origin", JSON.stringify(r));
  check("... which it pushes to", r.pushes === true);
}
{
  const { forge, seed } = opened();
  seed("acme/site");
  const r = await repositoryOf({ project: "site", forge, declared: [{ kind: "repository", name: "acme/site" }], origin: origin("Acme/Site") });
  check("the folder pushes to the declared repository whatever the case of its address", r.foundVia === "manifest" && r.pushes === true, JSON.stringify(r));
}
{
  const { forge, state } = opened();
  const r = await repositoryOf({ project: "site", forge, origin: origin("acme/site", "forge.ailleurs.example") });
  check("a folder that pushes to another forge: skipped, said, nothing asked of this one", r.exists === false && /forge\.ailleurs\.example/.test(r.skipped ?? "") && state.calls.length === 0, JSON.stringify(r));
}
{
  const { forge, seed } = opened({ me: "alice" });
  seed("alice/site");
  const r = await repositoryOf({ project: "site", forge, origin: null });
  check("a folder that pushes nowhere: the account's repository of that name, said as a guess", r.exists === true && r.guessed === true && r.foundVia === undefined && r.repo === "alice/site", JSON.stringify(r));
}
{
  const { forge } = opened({ me: null });
  const r = await repositoryOf({ project: "site", forge, origin: null });
  check("... and when nobody is signed in: an error, the repository was not looked for", r.exists === false && /not looked for/.test(r.error ?? ""), JSON.stringify(r));
}
{
  const { forge } = opened();
  const r = await repositoryOf({ project: "site", forge, origin: origin("acme/disparu") });
  check("a repository the forge does not know: absent, after a read that succeeded", r.exists === false && !r.error && r.looked === "acme/disparu", JSON.stringify(r));
}
{
  const { forge, seed, state } = opened();
  seed("acme/site");
  state.readable = false;
  const r = await repositoryOf({ project: "site", forge, origin: origin("acme/site") });
  check("a read that failed is an error, never an absence (rule 4)", r.exists === false && typeof r.error === "string" && r.looked === "acme/site", JSON.stringify(r));
}
{
  const { forge, seed, state } = opened();
  seed("alice/site");
  state.keepsDeleted = "2026-11-09";
  await forge.module.deleteRepository("alice/site");
  const r = await repositoryOf({ project: "site", forge, declared: [{ kind: "repository", name: "alice/site" }], origin: origin("alice/site") });
  check("a repository its forge deletes already is said so, with the day it goes", r.exists === true && r.pendingDeletion?.until === "2026-11-09", JSON.stringify(r));
}

console.log("\n── Un projet sans forge : rien cherché, rien demandé (décision du 21/11/2026) ──");
{
  const { withoutForge } = await load("delete-project/_repository.mjs");
  const none = typeof withoutForge === "function" ? withoutForge({ selfBuilds: true, declared: [{ kind: "db-database", name: "site" }, { kind: "storage-bucket", name: "site-assets" }], remotes: [] }) : null;
  check("le site construit par son hébergeur depuis ce poste, aucun dépôt déclaré, aucun remote : pas de forge, dit comme tel, sans erreur", none?.exists === false && none?.none === true && !("error" in none) && !("guessed" in none) && /no forge/.test(none?.reason ?? ""), JSON.stringify(none));
  check("... un dossier qui n'est pas un dépôt git (aucun remote) : de même", withoutForge?.({ selfBuilds: true, declared: [], remotes: [] })?.none === true);
  // With a forge, nothing changes: the repository is looked for as before.
  check("avec forge, rien ne change : un hébergeur qui ne construit pas lui-même", withoutForge?.({ selfBuilds: false, declared: [], remotes: [] }) === null);
  check("... un dossier qui pousse vers un remote", withoutForge?.({ selfBuilds: true, declared: [], remotes: ["origin"] }) === null);
  check("... un dépôt déclaré au manifeste (genre neutre, ou celui d'un module d'avant sa couture)", withoutForge?.({ selfBuilds: true, declared: [{ kind: "repository", name: "alice/site" }], remotes: [] }) === null && withoutForge?.({ selfBuilds: true, declared: [{ kind: "github-repo", name: "alice/site" }], remotes: [] }) === null);
  check("... git qui n'a pas répondu (remotes inconnus) : on cherche, jamais « pas de forge » sur un doute", withoutForge?.({ selfBuilds: true, declared: [], remotes: null }) === null);
  const { forge, state } = opened({ me: null });
  if (!withoutForge?.({ selfBuilds: false, declared: [], remotes: [] })) {
    const r = await repositoryOf({ project: "site", forge, origin: null });
    check("... et avec forge, personne connecté, le dossier ne poussant nulle part : l'erreur d'aujourd'hui reste (le dépôt n'a pas été cherché)", r.exists === false && /not looked for/.test(r.error ?? "") && state.calls.some((c) => c[0] === "signedInAccount"), JSON.stringify(r));
  }
  const discover = readFileSync(join(ROOT, "scripts", "delete-project", "discover-resources.mjs"), "utf8").replace(/\r\n/g, "\n");
  const scan = discover.slice(discover.indexOf("async function scanRepository()"), discover.indexOf("// ─── orchestrator"));
  check("l'inventaire décide « pas de forge » AVANT d'ouvrir la forge, sur l'hébergeur ouvert, le manifeste et les remotes du dossier", scan.indexOf("withoutForge(") > 0 && scan.indexOf("withoutForge(") < scan.indexOf("openForge(") && /selfBuilds: hostSt\?\.selfBuilds === true/.test(scan) && /git\?\.repo === false \? \[\] : git\?\.remotes \?\? null/.test(scan) && /if \(none\) return none;/.test(scan));
  check("... un manifeste illisible ne vaut jamais « pas de forge »", /const none = manifestRead \? withoutForge\(/.test(scan));
  const skill = readFileSync(join(ROOT, "skills", "delete-project", "SKILL.md"), "utf8");
  check("la skill : `repository.none` ne donne ni ligne, ni étape à la main, ni question, ni vérification manquée", /`repository\.none: true`/.test(skill) && /no question, no manual step and no scan that could not run/.test(skill));
}

console.log("\n── La règle 13 : le seul dépôt que /delete-project supprime ──");
const { module: rule } = opened().forge;
const bootstrap = (name = "alice/site", extra = {}) => ({ kind: "repository", name, fields: { provider: "memoire", url: `https://forge.memoire/${name}` }, addedBy: "bootstrap", ...extra });
const section = (extra = {}) => ({ exists: true, repo: "alice/site", url: "https://forge.memoire/alice/site", provider: "memoire", displayName: "Mémoire", procedure: "scripts/forge/providers/memoire/SETUP.md#delete-repository", foundVia: "manifest", pushes: true, ...extra });
{
  const d = repositoryToDelete(section(), [bootstrap()], rule);
  check("declared by /bootstrap, at this forge, named as the forge names it, the folder pushing to it: deleted", d.deletable === true && d.repository === "alice/site", JSON.stringify(d));
  check("... found by the folder rather than the manifest, the same", repositoryToDelete(section({ foundVia: "origin" }), [bootstrap()], rule).deletable === true);
  check("... the manifest's name in another case is the same repository", repositoryToDelete(section(), [bootstrap("Alice/Site")], rule).deletable === true);
  check("... under the kind the module wrote before its seam, by /bootstrap: the same", repositoryToDelete(section(), [{ kind: "ancien-depot", name: "alice/site", addedBy: "bootstrap" }], rule).deletable === true);
}
const refused = (label, d, pattern) => check(label, d.deletable === false && pattern.test(d.reason ?? ""), JSON.stringify(d));
refused("adopted from the folder's remote: kept, said", repositoryToDelete(section(), [bootstrap("alice/site", { addedBy: "adopt" })], rule), /"adopt".*\/bootstrap/);
refused("declared by hand (no source): kept", repositoryToDelete(section(), [bootstrap("alice/site", { addedBy: undefined })], rule), /unknown source/);
refused("declared shared with other projects: kept", repositoryToDelete(section(), [bootstrap("alice/site", { shared: true })], rule), /shared/);
refused("declared at another forge: kept", repositoryToDelete(section(), [bootstrap("alice/site", { fields: { provider: "autre" } })], rule), /at autre, not at Mémoire/);
refused("declared under the neutral kind without its forge: kept", repositoryToDelete(section(), [bootstrap("alice/site", { fields: {} })], rule), /does not name/);
refused("the manifest names another repository: kept, both said", repositoryToDelete(section(), [bootstrap("alice/autre")], rule), /alice\/autre.*alice\/site/);
refused("the manifest declares none: kept", repositoryToDelete(section(), [{ kind: "dns-zone", name: "site.example", addedBy: "bootstrap" }], rule), /does not declare/);
refused("the folder does not push to it: kept", repositoryToDelete(section({ pushes: false }), [bootstrap()], rule), /does not push/);
refused("found by the account and the project's name: never deleted on a guess", repositoryToDelete(section({ guessed: true, foundVia: undefined }), [bootstrap()], rule), /guess/);
refused("no repository found: nothing", repositoryToDelete({ exists: false }, [bootstrap()], rule), /no repository/);
{
  const d = repositoryToDelete(section({ pendingDeletion: { until: "2026-11-09" } }), [bootstrap()], rule);
  check("a repository its forge deletes already: not asked again, the day said", d.deletable === false && d.pending === true && d.until === "2026-11-09" && /2026-11-09/.test(d.reason), JSON.stringify(d));
}

console.log("\n── L'inventaire : le droit lu avant, jamais demandé à la place de la personne ──");
{
  const { forge, seed, state } = opened();
  seed("alice/site");
  const s = await settleRepositoryDeletion(section(), [bootstrap()], forge);
  check("deletable: the right is read, and recorded with the decision", s.deletion?.deletable === true && s.deletion.right?.ok === true && state.calls.some((c) => c[0] === "deletionRight"), JSON.stringify(s.deletion));
  check("... nothing is deleted by an inventory", state.repos.has("alice/site") && !state.calls.some((c) => c[0] === "deleteRepository"));
}
{
  const { forge, seed, state } = opened();
  seed("alice/site");
  const s = await settleRepositoryDeletion(section(), [bootstrap("alice/site", { addedBy: "adopt" })], forge);
  check("not deletable: no right is asked of the forge", s.deletion?.deletable === false && !s.deletion.right && !state.calls.some((c) => c[0] === "deletionRight"), JSON.stringify(s.deletion));
}
{
  const { forge, seed } = opened();
  seed("alice/site");
  const { deletionRight, deleteRepository, ...rest } = forge.module;
  const without = { ...forge, module: { ...rest, meta: { ...rest.meta, unsupported: { ...rest.meta.unsupported, deletionRight: "SETUP.md#a-la-main", deleteRepository: "SETUP.md#a-la-main" } } } };
  const s = await settleRepositoryDeletion(section(), [bootstrap()], without);
  check("a forge whose module does not delete: a manual step, with its procedure", s.deletion?.deletable === false && s.deletion.procedure === "SETUP.md#a-la-main", JSON.stringify(s.deletion));
}
{
  const { forge, seed } = opened();
  seed("alice/site");
  const throwing = { ...forge, module: { ...forge.module, deletionRight: async () => { throw new Error("la forge a répondu 500"); } } };
  const s = await settleRepositoryDeletion(section(), [bootstrap()], throwing);
  check("a module that throws on the right: read as unknown, never as a right (rule 4)", s.deletion?.right?.ok === null && /500/.test(s.deletion.right.reason ?? ""), JSON.stringify(s.deletion));
}
{
  const { forge, seed, state } = opened();
  seed("alice/site");
  state.deletionRight = { ok: false, account: "alice", reason: "alice may not delete it", remedy: "the forge gives the right on its page", command: "forge auth refresh --delete", giveBack: "forge auth refresh --give-back" };
  const s = await settleRepositoryDeletion(section(), [bootstrap()], forge);
  check("the right missing: the command that gives it and the one that gives it back, handed over as the module said them", s.deletion?.right?.command === "forge auth refresh --delete" && s.deletion.right.giveBack === "forge auth refresh --give-back", JSON.stringify(s.deletion));
}

console.log("\n── L'exécution : décidée de nouveau, le droit relu, la suppression relue ──");
const execute = (forge, sec = section(), declared = [bootstrap()]) => deleteProjectRepository({ section: sec, declared, forge });
{
  const { forge, seed, state } = opened();
  seed("alice/site");
  const r = await execute(forge);
  const verbs = state.calls.map((c) => c[0]);
  check("deleted, read back gone, said as the forge did it", r.status === "deleted" && r.results?.[0]?.state === "deleted" && r.results[0].repository === "alice/site" && !state.repos.has("alice/site"), JSON.stringify(r));
  check("... the right read again before the gesture", verbs.indexOf("deletionRight") >= 0 && verbs.indexOf("deletionRight") < verbs.indexOf("deleteRepository"), verbs.join(","));
}
{
  const { forge, seed, state } = opened();
  seed("alice/site");
  state.keepsDeleted = "2026-11-09";
  const r = await execute(forge);
  check("a forge that keeps it a while: deleted, pending, with the day it goes", r.status === "deleted" && r.results?.[0]?.state === "pending" && r.results[0].until === "2026-11-09", JSON.stringify(r));
}
{
  const { forge, seed, state } = opened();
  seed("alice/site");
  state.deletionRight = { ok: false, account: "alice", reason: "alice may not delete it", remedy: "the forge gives the right on its page", command: "forge auth refresh --delete" };
  const r = await execute(forge);
  check("the right missing at the execution: nothing asked of the forge, a manual step", r.status === "failed" && r.manual === true && state.repos.has("alice/site") && !state.calls.some((c) => c[0] === "deleteRepository"), JSON.stringify(r));
  check("... the right handed over as the module said it (its remedy, its command), never acted on", r.right?.ok === false && r.right.command === "forge auth refresh --delete" && /alice may not delete it/.test(r.error ?? "") && r.procedure, JSON.stringify(r));
}
{
  const { forge, seed, state } = opened();
  seed("alice/site");
  state.deletionRight = { ok: null, account: "alice", reason: "the forge does not say" };
  const r = await execute(forge);
  check("a right that cannot be read: nothing asked of the forge", r.status === "failed" && r.right?.ok === null && state.repos.has("alice/site") && !state.calls.some((c) => c[0] === "deleteRepository"), JSON.stringify(r));
}
{
  const { forge, seed, state } = opened();
  seed("alice/site");
  const r = await execute(forge, section({ deletion: { deletable: true, repository: "alice/site" } }), [bootstrap("alice/site", { addedBy: "adopt" })]);
  check("decided again from the facts, never from the inventory's flag: an adopted repository stays", r.status === "skipped" && r.manual === true && /adopt/.test(r.reason ?? "") && state.repos.has("alice/site") && !state.calls.some((c) => c[0] === "deletionRight" || c[0] === "deleteRepository"), JSON.stringify(r));
  check("... handed to the person with the module's procedure and the address read at the forge", r.procedure === "scripts/forge/providers/memoire/SETUP.md#delete-repository" && r.url === "https://forge.memoire/alice/site");
}
{
  const { forge, seed, state } = opened();
  seed("alice/site");
  const r = await deleteProjectRepository({ section: section(), declared: [bootstrap()], forge: { ...forge, provider: "autre-forge", displayName: "Autre forge" } });
  check("the project's forge changed since the inventory: nothing asked of either", r.status === "skipped" && /Autre forge/.test(r.reason ?? "") && state.calls.length === 0, JSON.stringify(r));
}
{
  const { forge, seed, state } = opened();
  seed("alice/site");
  state.lostWrites = true;
  const r = await execute(forge);
  check("a deletion the forge accepts and never shows: not said deleted, a manual step", r.status === "failed" && r.manual === true && /not said deleted/.test(r.error ?? ""), JSON.stringify(r));
}
{
  const { forge } = opened();
  const r = await execute(forge);
  check("gone since the inventory (deleted by hand): nothing left, said absent", r.status === "deleted" && r.results?.[0]?.state === "absent", JSON.stringify(r));
  check("... read again at the forge, no right asked", !r.manual);
}
{
  const { forge, seed, state } = opened();
  seed("alice/site");
  state.readable = false;
  const r = await execute(forge);
  check("read again and the forge cannot be read: nothing asked of it (rule 4)", r.status === "failed" && r.manual === true && /could not be read again/.test(r.error ?? "") && !state.calls.some((c) => c[0] === "deletionRight" || c[0] === "deleteRepository"), JSON.stringify(r));
}
{
  const { forge, seed, state } = opened();
  seed("alice/site");
  await forge.module.transferRepository("alice/site", { to: "acme" });
  const r = await execute(forge);
  check("named otherwise since the inventory (moved): nothing asked, a manual step", r.status === "skipped" && r.manual === true && /acme\/site/.test(r.reason ?? "") && state.repos.has("acme/site") && !state.calls.some((c) => c[0] === "deleteRepository"), JSON.stringify(r));
}
{
  const { forge, seed, state } = opened();
  seed("alice/site");
  state.keepsDeleted = "2026-11-09";
  await forge.module.deleteRepository("alice/site");
  state.calls.length = 0;
  const r = await execute(forge);
  check("deleted by the forge already since the inventory: skipped, the day said, no second gesture", r.status === "skipped" && r.pending === true && r.until === "2026-11-09" && !state.calls.some((c) => c[0] === "deleteRepository"), JSON.stringify(r));
}
{
  const { forge, seed, state } = opened();
  seed("alice/site");
  const r = await execute(forge, section({ pendingDeletion: { until: "2026-11-09" } }));
  check("a repository its forge deletes already: skipped, the day said, nothing asked", r.status === "skipped" && r.pending === true && r.until === "2026-11-09" && state.calls.length === 0, JSON.stringify(r));
}
{
  const { forge, seed, state } = opened();
  seed("alice/site");
  const { deletionRight, deleteRepository, ...rest } = forge.module;
  const r = await execute({ ...forge, module: { ...rest, meta: { ...rest.meta, unsupported: { deleteRepository: "SETUP.md#a-la-main" } } } });
  check("a forge whose module does not delete: a manual step with its procedure", r.status === "skipped" && r.procedure === "SETUP.md#a-la-main" && state.repos.has("alice/site"), JSON.stringify(r));
}
{
  const { forge, seed, state } = opened();
  seed("alice/site");
  const refusing = { ...forge, module: { ...forge.module, deleteRepository: async () => { throw new ProviderError(EXIT.ERROR, "deleting alice/site: the forge answered 403 (Must have admin rights)"); } } };
  const r = await execute(refusing);
  check("a gesture the forge refuses: failed, its words, a manual step", r.status === "failed" && r.manual === true && /403/.test(r.error ?? "") && state.repos.has("alice/site"), JSON.stringify(r));
}
{
  const { forge } = opened();
  const r = await execute(forge, { exists: false });
  check("no repository in the inventory: nothing", r.status === "skipped" && !r.manual, JSON.stringify(r));
}

// ── execute-deletions.mjs, run for real against the stand-in of GitHub's command line ──
console.log("\n── L'exécution réelle, contre la copie de GitHub ──");
const WORK = mkdtempSync(join(tmpdir(), "hv-delete-repo-"));
const EXECUTE = join(ROOT, "scripts", "delete-project", "execute-deletions.mjs");
const FAKE = join(ROOT, "tests", "fixtures", "fake-github.mjs");
const project = join(WORK, "site");
mkdirSync(join(project, ".hypervibe"), { recursive: true });
writeFileSync(join(project, ".hypervibe", "stack.json"), JSON.stringify({ forge: { provider: "github" } }));
const STATE = join(WORK, "github.json");
const github = ({ repo = {}, ...extra } = {}) => writeFileSync(STATE, JSON.stringify({ me: "alice", accounts: { alice: { type: "User" } }, scopes: "repo, workflow, delete_repo", repos: { "alice/site": { private: true, default_branch: "main", archived: false, branches: { main: ["a".repeat(40)] }, files: { main: {} }, variables: {}, secrets: {}, collaborators: {}, invitations: [], pulls: [], workflows: {}, runs: [], protection: {}, ...repo } }, ...extra }));
const fakeState = () => readFakeState(STATE);
const inventory = (repoExtra = {}, declared = [{ kind: "repository", name: "alice/site", fields: { provider: "github" }, addedBy: "bootstrap" }]) => ({
  project: "site",
  localDir: { exists: true, path: project },
  repository: { exists: true, repo: "alice/site", url: "https://github.com/alice/site", provider: "github", displayName: "GitHub", procedure: "scripts/forge/providers/github/SETUP.md#delete-repository", foundVia: "manifest", pushes: true, ...repoExtra },
  manifest: { found: true, resources: declared },
});
function run(inv, scope = '["repository"]') {
  const file = join(WORK, `inventaire-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(file, JSON.stringify(inv));
  const env = { ...process.env, HYPERVIBE_GH_BIN: FAKE, FAKE_GITHUB_STATE: STATE, HYPERVIBE_FORGE_APPEAR_MS: "300", HYPERVIBE_STACK_HOME: project, GH_TOKEN: "", GITHUB_TOKEN: "" };
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [EXECUTE, "--inventory", file, "--scope", scope, "--confirm", "site"], { env, cwd: WORK, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (status) => {
      let report = null;
      try {
        report = JSON.parse(stdout);
      } catch {
        report = null;
      }
      resolve({ status, report, stderr });
    });
  });
}
const deletes = () => (fakeState().calls ?? []).filter((c) => c.args[0] === "api" && c.args.includes("DELETE")).length;
try {
  github();
  let r = await run(inventory());
  check("the repository /bootstrap created: deleted at GitHub, read back gone", r.status === 0 && r.report?.deleted?.repository?.results?.[0]?.state === "deleted" && !fakeState().repos["alice/site"], `${r.status} ${JSON.stringify(r.report?.failed ?? r.stderr.slice(-300))}`);
  check("... by its name, once", deletes() === 1 && (fakeState().calls ?? []).some((c) => c.args.includes("DELETE") && c.args.includes("repos/alice/site")), JSON.stringify((fakeState().calls ?? []).map((c) => c.args.join(" "))));

  github({ scopes: "repo, workflow" });
  r = await run(inventory());
  check("gh without the right to delete: nothing asked of GitHub, the gesture that gives it handed over", r.report?.failed?.repository?.right?.command === "gh auth refresh -h github.com -s delete_repo" && fakeState().repos["alice/site"] && deletes() === 0, JSON.stringify(r.report?.failed?.repository ?? r.stderr.slice(-300)));

  github();
  r = await run(inventory({}, [{ kind: "repository", name: "alice/site", fields: { provider: "github" }, addedBy: "adopt" }]));
  check("a repository /bootstrap did not create: a manual step, whatever the scope says", r.report?.skipped?.repository?.manual === true && fakeState().repos["alice/site"] && deletes() === 0, JSON.stringify(r.report?.skipped?.repository));

  github({ repo: { permissions: { admin: false, push: true, pull: true } } });
  r = await run(inventory());
  check("an account that does not administer it: nothing asked of GitHub", r.report?.failed?.repository?.right?.ok === false && fakeState().repos["alice/site"] && deletes() === 0, JSON.stringify(r.report?.failed?.repository));

  github({ lost: ["DELETE repos/alice/site"] });
  r = await run(inventory());
  check("a deletion GitHub accepts and still shows: not said deleted", r.report?.failed?.repository?.manual === true && /still shows/.test(r.report.failed.repository.error ?? ""), JSON.stringify(r.report?.failed?.repository));

  github();
  r = await run(inventory(), JSON.stringify(["memory"]));
  check("out of the scope: untouched, said not in scope", r.report?.skipped?.repository?.reason === "not in scope" && fakeState().repos["alice/site"] && deletes() === 0, JSON.stringify(r.report?.skipped?.repository));

  const executeText = readFileSync(EXECUTE, "utf8");
  check("the repository goes last of all, after the memory", executeText.indexOf('scopeSet.has("repository")') > executeText.indexOf('if (scopeSet.has("memory"))'));
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

// The forge's tool may keep the right it gave (a remark, 10/10/2026): the skill
// gives it back at the end, after the report, and only when its own gesture asked for it.
{
  const skill = readFileSync(join(ROOT, "skills", "delete-project", "SKILL.md"), "utf8").replace(/\r\n/g, "\n");
  const at = skill.indexOf("right.giveBack");
  check("the skill gives the right back at the end, once the report is given, only when section 2.6 ran its command in this run", at > skill.indexOf("### 4.3") && skill.indexOf("### 4.3") > skill.indexOf("## Phase 3") && /only when section 2\.6 ran its `command` in this run/.test(skill), `at ${at}`);
  check("... in the background, the person authorising on the forge's page, never in their place", /run `right\.giveBack` in the background, exactly as in section 2\.6/.test(skill));
}

console.log("\n── Revue finale 2.4 : un depot garde, la base detruite : l'export de la semaine mis en pause ──");
{
  const f = memoryForge({ me: "alice" });
  f.seed("alice/vitrine");
  f.seedExport("alice/vitrine");
  // The forge knows the export's automation under its file, as every automation of the repository.
  f.state.repos.get("alice/vitrine").automations.set(f.module.exportPath().split("/").pop(), true);
  const forge = { module: f.module, provider: "memoire", displayName: "Forge en memoire" };
  const paused = await pauseExportAutomation({ forge, repo: "alice/vitrine" });
  const asked = f.state.calls.filter((c) => c[0] === "setAutomationEnabled");
  check("l'automatisme de l'export est mis en pause chez la forge, et relu", paused.status === "paused" && paused.path === f.module.exportPath() && asked.length === 1 && asked[0][3] === false && f.state.repos.get("alice/vitrine").automations.get(f.module.exportPath().split("/").pop()) === false, JSON.stringify(paused));
  f.seed("alice/blog");
  check("un depot sans export : rien a mettre en pause, et dit", (await pauseExportAutomation({ forge, repo: "alice/blog" })).status === "skipped");
  f.state.lostWrites = true;
  f.seed("alice/atelier");
  f.seedExport("alice/atelier");
  f.state.repos.get("alice/atelier").automations.set(f.module.exportPath().split("/").pop(), true);
  const lost = await pauseExportAutomation({ forge, repo: "alice/atelier" });
  check("une pause que la forge n'a pas gardee : un echec dit, jamais « en pause »", lost.status === "failed" && /not read back/.test(lost.error ?? ""), JSON.stringify(lost));
  f.state.lostWrites = false;
  f.state.readable = false;
  const unread = await pauseExportAutomation({ forge, repo: "alice/vitrine" });
  check("une lecture ratee : un echec dit, jamais « aucun export »", unread.status === "failed" && /could not be read/.test(unread.error ?? ""), JSON.stringify(unread));
  f.state.readable = true;
  const execute = readFileSync(join(ROOT, "scripts", "delete-project", "execute-deletions.mjs"), "utf8");
  check("execute-deletions.mjs le fait une fois la base detruite, et seulement pour un depot garde", /if \(scopeSet\.has\("db"\) && \(report\.deleted\.db \|\| report\.failed\.db\)\) \{[\s\S]{0,300}report\.exports = await exportsAfterTheDatabase\(scopeSet\.has\("repository"\), report\.deleted\.db\?\.status === "deleted"\);/.test(execute) && /if \(!dbWhole\) return \{ buckets, automation: \{ status: "skipped"/.test(execute) && /if \(repositoryGoes\) return \{ buckets, automation: \{ status: "skipped"/.test(execute) && /pauseExportAutomation\(\{ forge, repo: inventory\.repository\.repo \}\)/.test(execute));
}

console.log(`\n${checks - failures}/${checks} checks`);
if (failures) process.exit(1);
