#!/usr/bin/env node
// test-own-account.mjs - The key of a person's OWN account (lot 7, step 4d): the few gestures made on
// the accounts a person used before joining an organisation, and nothing else. A facade (database,
// site, forge) opened in that mode sees its module through the gesture's verbs only, in an instance
// of the module of its own, with the key this harness says; a harness that makes no such gesture
// refuses the mode. Against the in-memory copies of the providers: no network, never the vault, the
// keys are values of this recette.
//
//   node tests/test-own-account.mjs

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFakeState } from "./fixtures/fake-state.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const WORK = mkdtempSync(join(tmpdir(), "hv-own-account-"));
const GH_STATE = join(WORK, "github.json");
// Never the machine's own stack manifest, its forge's command line, or a key of this machine.
process.env.HYPERVIBE_STACK_HOME = join(WORK, "home");
process.env.HYPERVIBE_GH_BIN = join(HERE, "fixtures", "fake-github.mjs");
process.env.FAKE_GITHUB_STATE = GH_STATE;
process.env.HYPERVIBE_FORGE_POLL_MS = "5";
process.env.HYPERVIBE_FORGE_APPEAR_MS = "60";
for (const name of Object.keys(process.env)) {
  if (/^(GH_TOKEN|GITHUB_TOKEN|HV_[A-Z0-9_]+|HYPERVIBE_STACK_(DB|HOST|FORGE))$/.test(name)) delete process.env[name];
}
// Never a tool of the machine either. This recette calls every verb of a module through the view of
// a person's own account; when that view is broken (what its mutations try), the module's own verbs
// answer, and one of them launches the host's command line. With no PATH, no tool is found: the
// forge's stand-in runs through Node's own path.
process.env.PATH = join(WORK, "aucun-outil");

const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { EXIT } = await load("stack/contract.mjs");
const own = await load("stack/own-account.mjs");
const { loadModule } = await load("stack/resolve.mjs");
const db = await load("db/db.mjs");
const dbCreds = await load("db/credentials.mjs");
const dbContract = await load("db/contract.mjs");
const host = await load("host/host.mjs");
const hostCreds = await load("host/credentials.mjs");
const hostContract = await load("host/contract.mjs");
const forge = await load("forge/forge.mjs");
const forgeCreds = await load("forge/credentials.mjs");
const forgeContract = await load("forge/contract.mjs");
const { fakeNeon } = await load("../tests/fixtures/fake-neon.mjs");
const { fakeVercel } = await load("../tests/fixtures/fake-vercel.mjs");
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
/** A call whose failure a check must say, never a crash that would hide the checks after it. */
async function attempt(fn) {
  try {
    return { value: await fn(), error: null };
  } catch (e) {
    return { value: null, error: e };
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
const manifest = (resources) => ({ ".hypervibe/resources.json": { version: 1, resources } });
const vaultOf = (values) => (item, field) => {
  if (values === "closed") throw Object.assign(new Error("closed"), { code: EXIT.LOCKED });
  const v = values[`${item}.${field}`];
  if (v === undefined) throw Object.assign(new Error("absent"), { code: EXIT.FIELD_NOT_FOUND });
  return v;
};
/** Every function of a module outside a gesture's verbs, called on the facade's view: each must
 *  answer the refusal, and `sent()` must not move (nothing reached the provider). The list is read
 *  in the module itself, never copied here. */
async function othersRefused(view, raw, verbs, sent) {
  const before = sent();
  const leaks = [];
  let tried = 0;
  for (const [name, fn] of Object.entries(raw)) {
    if (typeof fn !== "function" || verbs.includes(name)) continue;
    tried += 1;
    const e = await threw(() => view[name]({ id: "x", name: "x", scope: null }, "x"));
    if (e?.code !== EXIT.ERROR || !/is refused/.test(e?.message ?? "")) leaks.push(name);
  }
  return { leaks, tried, quiet: sent() === before };
}

try {
  console.log("── Le module commun (scripts/stack/own-account.mjs) ──");
  {
    let calls = 0;
    const mod = { meta: { displayName: "Essai" }, lire: () => ((calls += 1), "lu"), geste: () => ((calls += 1), "fait"), autre: () => ((calls += 1), "jamais") };
    const view = own.restrictTo(mod, ["lire", "geste"], { label: "Essai" });
    check("les verbes du geste passent", view.lire() === "lu" && view.geste() === "fait" && calls === 2);
    const refused = await threw(() => view.autre());
    check("tout autre verbe est refusé avant d'être appelé", refused?.code === EXIT.ERROR && /"autre" is refused/.test(refused?.message ?? "") && calls === 2, refused?.message);
    check("... la description du module reste lisible, et la vue ne se modifie pas", view.meta.displayName === "Essai" && Object.isFrozen(view));
    const pair = { item: "ESSAI", fields: { apiKey: "api_key", orgId: "org_id" }, optional: ["orgId"], env: { apiKey: ["ESSAI_KEY"] }, label: "la clé d'essai" };
    const alone = await attempt(() => own.personalCredential(pair, { readVault: vaultOf({ "ESSAI.api_key": "jeton-perso" }) })());
    check("la clé personnelle se lit dans le coffre de la personne, un champ facultatif absent laissé de côté", JSON.stringify(alone.value) === '{"apiKey":"jeton-perso"}', alone.error?.message);
    const both = await attempt(() => own.personalCredential(pair, { readVault: vaultOf({ "ESSAI.api_key": "k", "ESSAI.org_id": "org-x" }) })());
    check("... un champ facultatif présent est lu aussi", both.value?.orgId === "org-x", both.error?.message);
    process.env.ESSAI_KEY = "jeton-de-l-environnement";
    const absent = await threw(() => own.personalCredential(pair, { readVault: vaultOf({}) })());
    delete process.env.ESSAI_KEY;
    check("... jamais dans l'environnement : absente du coffre, elle se dit absente (7), même quand une variable porte une valeur", absent?.code === EXIT.NOT_CONFIGURED && /not in your vault/.test(absent?.message ?? ""), absent?.message);
    const closed = await threw(() => own.personalCredential(pair, { readVault: vaultOf("closed") })());
    check("un coffre fermé est une réponse à part (2), jamais « pas de clé »", closed?.code === EXIT.LOCKED && /vault is closed/.test(closed?.message ?? ""));
    const broken = await threw(() => own.personalCredential(pair, { readVault: () => { throw Object.assign(new Error("the vault's tool failed"), { code: EXIT.ERROR }); } })());
    check("... et une autre réponse du coffre reste ce qu'elle est, jamais « la clé n'est pas dans ton coffre » (C36)", broken?.code === EXIT.ERROR && /tool failed/.test(broken?.message ?? "") && !/not in your vault/.test(broken?.message ?? ""), broken?.message);
    const single = await attempt(() => own.personalCredential({ item: "ESSAI", field: "token", label: "x" }, { readVault: vaultOf({ "ESSAI.token": "t" }) })());
    check("... une clé d'un seul champ se lit de même", single.value === "t", single.error?.message);
    check("chaque capacité dit ses verbes, et aucune n'y met une écriture d'organisation", ["db", "host", "forge"].every((c) => own.OWN_ACCOUNT_VERBS[c].length > 0) && !Object.values(own.OWN_ACCOUNT_VERBS).flat().some((v) => /^(create|destroy|set|remove|accept|projectAccess|deploy|suspend|archive|invite|merge)/.test(v)));
    check("... ni l'état d'un domaine chez l'hébergeur, qui peut achever un rattachement (décision 2 de la passe avant le lot 9) ; le retrait d'une adresse, lui, en est", !own.OWN_ACCOUNT_VERBS.host.includes("domainStatus") && own.OWN_ACCOUNT_VERBS.host.includes("detachDomain"));
  }

  console.log("\n── La base ──");
  {
    const dir = project();
    if (typeof dbCreds.ownAccountCredential !== "function") {
      const refused = await threw(() => db.openDb({ projectDir: dir, ownAccount: true, credential: () => ({ apiKey: "jeton-personnel" }) }));
      check(`${HARNESS} : aucun geste avec la clé d'un compte personnel chez le fournisseur de base, le mode est refusé`, refused?.code === EXIT.ERROR && /no gesture with the key of a person's own account/.test(refused?.message ?? ""), refused?.message);
      const cli = await db.runCli(["find", "atelier", "--own-account", "--project-dir", dir], { credential: () => ({ apiKey: "jeton-personnel" }) });
      check("... par la ligne de commande aussi", cli.code === EXIT.ERROR && /no gesture/.test(cli.out.error ?? ""), JSON.stringify(cli.out));
    } else {
      // The person's account and the organisation's: two copies of the provider, each answering for
      // its own databases only, each told the key it must receive.
      const mine = fakeNeon({ organisations: [{ id: "org-perso", name: "Perso" }] });
      const brought = mine.addProject("atelier", { orgId: "org-perso" });
      const theirs = fakeNeon({ organisations: [{ id: "org-equipe", name: "Equipe" }] });
      theirs.addProject("vitrine", { orgId: "org-equipe" });
      const keyOf = (fake) => [...new Set(fake.calls.map((c) => c.headers?.Authorization ?? null))];
      const ownDb = await db.openDb({ projectDir: dir, ownAccount: true, credential: () => ({ apiKey: "jeton-personnel" }), fetchImpl: mine.fetch });
      const found = await attempt(() => ownDb.module.findDatabase("atelier"));
      check("avec la clé du compte personnel, la façade trouve la base que la personne apporte, chez son compte", found.value?.id === brought.id && JSON.stringify(keyOf(mine)) === '["Bearer jeton-personnel"]', found.error?.message ?? JSON.stringify(keyOf(mine)));
      const orgDb = await db.openDb({ projectDir: dir, credential: () => ({ apiKey: "jeton-organisation" }), fetchImpl: theirs.fetch });
      const theirsFound = await attempt(() => orgDb.module.findDatabase("vitrine"));
      const again = await attempt(() => ownDb.module.findDatabase("atelier"));
      check("une façade ouverte ENSUITE avec la clé de l'organisation, dans le même processus, ne prend pas sa clé à la première : chacune son instance du module", theirsFound.value?.name === "vitrine" && again.value?.id === brought.id && JSON.stringify(keyOf(mine)) === '["Bearer jeton-personnel"]' && JSON.stringify(keyOf(theirs)) === '["Bearer jeton-organisation"]', again.error?.message ?? `${keyOf(mine)} / ${keyOf(theirs)}`);
      await db.openDb({ projectDir: dir, ownAccount: true, credential: () => ({ apiKey: "jeton-personnel" }), fetchImpl: mine.fetch });
      const orgAgain = await attempt(() => orgDb.module.findDatabase("vitrine"));
      check("... ni dans l'autre ordre : la façade de l'organisation garde la sienne", orgAgain.value?.name === "vitrine" && JSON.stringify(keyOf(theirs)) === '["Bearer jeton-organisation"]', orgAgain.error?.message);
      const raw = (await loadModule("db", { projectDir: dir, instance: own.OWN_ACCOUNT_INSTANCE })).module;
      const others = await othersRefused(ownDb.module, raw, own.OWN_ACCOUNT_VERBS.db, () => mine.calls.length);
      check("tout autre verbe du module est refusé, sans rien envoyer, quel que soit l'appelant (la liste lue dans le module)", others.leaks.length === 0 && others.quiet && others.tried >= 10, `${others.leaks.join(", ")} (${others.tried})`);
      const contractVerbs = [...dbContract.MANAGEMENT.required, ...dbContract.MANAGEMENT.optional].filter((v) => typeof raw[v] === "function" && !own.OWN_ACCOUNT_VERBS.db.includes(v));
      check("... les verbes du contrat compris", contractVerbs.length >= 10 && contractVerbs.every((v) => typeof ownDb.module[v] === "function"), contractVerbs.join(","));
      const asked = await attempt(() => db.requestTransfer(ownDb, "atelier"));
      check("la demande de transfert part avec la clé personnelle : le seul geste permis", typeof asked.value?.requestId === "string" && mine.calls.some((c) => c.method === "POST" && c.url.includes("/transfer_requests") && c.headers?.Authorization === "Bearer jeton-personnel"), asked.error?.message);
      const accepted = await threw(() => db.acceptTransfer(ownDb, { databaseId: brought.id, requestId: asked.value?.requestId ?? "tr1-0000-4000-8000-000000000000" }));
      check("... jamais l'acceptation, qui est le geste de l'organisation", accepted?.code === EXIT.ERROR && /is refused/.test(accepted?.message ?? "") && brought.org_id === "org-perso", accepted?.message);
      const secret = raw.meta.secret;
      const field = secret.fields ? Object.values(secret.fields)[0] : secret.field;
      const read = await attempt(() => dbCreds.ownAccountCredential(secret, { readVault: vaultOf({ [`${secret.item}.${field}`]: "jeton-du-coffre" }) })());
      check("la clé personnelle de ce harnais se lit dans le coffre de la personne, sous l'élément que déclare le module", JSON.stringify(read.value ?? "").includes("jeton-du-coffre"), read.error?.message);
      const cliOpts = { credential: () => ({ apiKey: "jeton-personnel" }), fetchImpl: mine.fetch };
      const cliFind = await db.runCli(["find", "atelier", "--own-account", "--project-dir", dir], cliOpts);
      check("la ligne de commande lit avec --own-account", cliFind.code === 0 && cliFind.out.database?.id === brought.id, JSON.stringify(cliFind.out));
      const quiet = mine.calls.length;
      const refusedCli = [];
      for (const argv of [["create", "atelier", "--residency", "aws-eu-central-1"], ["deliver", "atelier"], ["scope", "--set", "org-perso"], ["renew-password", "atelier"], ["destroy", "atelier", "--confirm", "atelier", "--backed-up", "yes"]]) {
        const r = await db.runCli([...argv, "--own-account", "--project-dir", dir], cliOpts);
        if (r.code !== EXIT.ERROR || !/--own-account only reads/.test(r.out.error ?? "")) refusedCli.push(argv[0]);
      }
      check("... et refuse tout autre geste avant d'ouvrir quoi que ce soit", refusedCli.length === 0 && mine.calls.length === quiet, refusedCli.join(", "));
      // A part the module would not pick by itself (the account shows only one): the choice is read.
      const scoped = await db.runCli(["list", "--own-account", "--scope", "org-autre", "--project-dir", dir], cliOpts);
      const lastList = [...mine.calls].reverse().find((c) => c.method === "GET" && /\/projects\?/.test(c.url));
      check("--scope choisit une partie du compte personnel pour cette commande, sans rien enregistrer", scoped.code === 0 && /org_id=org-autre/.test(lastList?.url ?? ""), lastList?.url);
      const scopeAlone = await db.runCli(["list", "--scope", "org-perso", "--project-dir", dir], cliOpts);
      check("... et ne va jamais sans --own-account", scopeAlone.code === EXIT.ERROR && /goes with --own-account/.test(scopeAlone.out.error ?? ""), JSON.stringify(scopeAlone.out));
    }
  }

  console.log("\n── Le site ──");
  {
    if (typeof hostCreds.ownAccountCredential !== "function") {
      const refused = await threw(() => host.openHost({ projectDir: project(), ownAccount: true, credential: () => "jeton-personnel" }));
      check(`${HARNESS} : aucun geste avec la clé d'un compte personnel chez l'hébergeur, le mode est refusé`, refused?.code === EXIT.ERROR && /no gesture with the key of a person's own account/.test(refused?.message ?? ""), refused?.message);
      const cli = await host.runCli(["domain", "detach", "exemple.fr", "--own-account", "--project-dir", project()], { credential: () => "jeton-personnel" });
      check("... par la ligne de commande aussi", cli.code === EXIT.ERROR && /no gesture/.test(cli.out.error ?? ""), JSON.stringify(cli.out));
      const status = await host.runCli(["domain", "status", "exemple.fr", "--own-account", "--project-dir", project()], { credential: () => "jeton-personnel" });
      check("... et l'état d'un domaine est refusé avec --own-account avant d'ouvrir quoi que ce soit : il peut achever un rattachement (décision 2)", status.code === EXIT.ERROR && /--own-account finds a person's former site/.test(status.out.error ?? ""), JSON.stringify(status.out));
    } else {
      const mine = fakeVercel({ token: "jeton-personnel", teams: [{ id: "team_perso", slug: "perso", name: "Perso", plan: "hobby" }] });
      const former = mine.project({ name: "ancien", accountId: "team_perso" });
      const theirs = fakeVercel({ token: "jeton-organisation", teams: [{ id: "team_org", slug: "org", name: "Organisation", plan: "pro" }] });
      const current = theirs.project({ name: "nouveau", accountId: "team_org" });
      const shown = async (name) => (await mine.fetch(`https://api.vercel.com/v9/projects/${former.id}/domains/${name}?teamId=team_perso`, { headers: { Authorization: "Bearer jeton-personnel" } })).status === 200;
      await mine.fetch(`https://api.vercel.com/v10/projects/${former.id}/domains?teamId=team_perso`, { method: "POST", headers: { Authorization: "Bearer jeton-personnel", "Content-Type": "application/json" }, body: JSON.stringify({ name: "exemple.fr" }) });
      const dirMine = project(manifest([{ kind: "host-app", name: "ancien", id: former.id, provider: "vercel", scope: "team_perso" }]));
      const dirOrg = project(manifest([{ kind: "host-app", name: "nouveau", id: current.id, provider: "vercel", scope: "team_org" }]));
      const wrongKey = (fake) => fake.calls.filter((c) => c.by === "unknown").length;
      const ownHost = await host.openHost({ projectDir: dirMine, ownAccount: true, credential: () => "jeton-personnel", fetchImpl: mine.fetch });
      const orgHost = await host.openHost({ projectDir: dirOrg, credential: () => "jeton-organisation", fetchImpl: theirs.fetch });
      const a = await attempt(() => ownHost.module.findApp({ name: "ancien" }));
      const b = await attempt(() => orgHost.module.findApp({ name: "nouveau" }));
      const c = await attempt(() => ownHost.module.findApp({ name: "ancien" }));
      check("le site d'avant se trouve avec la clé personnelle, celui de l'organisation avec la sienne, dans le même processus : chacune son instance du module", a.value?.id === former.id && b.value?.id === current.id && c.value?.id === former.id && wrongKey(mine) === 0 && wrongKey(theirs) === 0, (a.error ?? b.error ?? c.error)?.message ?? `${wrongKey(mine)} / ${wrongKey(theirs)}`);
      const raw = (await loadModule("host", { projectDir: dirMine, instance: own.OWN_ACCOUNT_INSTANCE })).module;
      const others = await othersRefused(ownHost.module, raw, own.OWN_ACCOUNT_VERBS.host, () => mine.calls.length);
      check("tout autre verbe du module est refusé, sans rien envoyer (la liste lue dans le module)", others.leaks.length === 0 && others.quiet && others.tried >= 10, `${others.leaks.join(", ")} (${others.tried})`);
      const contractVerbs = [...hostContract.MANAGEMENT.required, ...hostContract.MANAGEMENT.optional].filter((v) => typeof raw[v] === "function" && !own.OWN_ACCOUNT_VERBS.host.includes(v));
      check("... les verbes du contrat compris", contractVerbs.length >= 10, contractVerbs.join(","));
      const cliOpts = { credential: () => "jeton-personnel", fetchImpl: mine.fetch };
      const quiet = mine.calls.length;
      const refusedCli = [];
      for (const argv of [["vars", "list"], ["deploy", "--ref", "main"], ["domain", "attach", "exemple.fr"], ["domain", "status", "exemple.fr"], ["destroy", "--confirm", "ancien"], ["disconnect"]]) {
        const r = await host.runCli([...argv, "--own-account", "--project-dir", dirMine], cliOpts);
        if (r.code !== EXIT.ERROR || !/--own-account finds a person's former site/.test(r.out.error ?? "")) refusedCli.push(argv.join(" "));
      }
      check("la ligne de commande refuse avec --own-account tout geste autre que retrouver le site et en retirer une adresse, avant d'ouvrir quoi que ce soit", refusedCli.length === 0 && mine.calls.length === quiet, refusedCli.join(", "));
      const detached = await host.runCli(["domain", "detach", "exemple.fr", "--own-account", "--project-dir", dirMine], cliOpts);
      check("... et retire l'adresse de l'ancien site, en direct (jamais par la forge), relue chez l'hébergeur", detached.code === 0 && detached.out.detached === true && !(await shown("exemple.fr")), JSON.stringify(detached.out));
      const secret = raw.meta.secret;
      const field = secret.fields ? Object.values(secret.fields)[0] : secret.field;
      const read = await attempt(() => hostCreds.ownAccountCredential(secret, { readVault: vaultOf({ [`${secret.item}.${field}`]: "jeton-du-coffre" }) })());
      check("la clé personnelle de ce harnais se lit dans le coffre de la personne, sous l'élément que déclare le module", JSON.stringify(read.value ?? "").includes("jeton-du-coffre"), read.error?.message);
    }
  }

  console.log("\n── La forge ──");
  {
    const repo = (branch = "main") => ({ private: true, default_branch: branch, archived: false, description: null, branches: { [branch]: ["c0"] }, tags: {}, files: { [branch]: {} }, variables: {}, secrets: {}, collaborators: {}, invitations: [], pulls: [], workflows: {}, runs: [], protection: {} });
    const ORG_KEY = "cle-de-l-organisation-de-recette";
    writeFileSync(GH_STATE, JSON.stringify({
      me: "alice",
      tokens: { [ORG_KEY]: "acme-robot" },
      accounts: { acme: { type: "Organization", plan: { name: "free" } }, alice: { type: "User" }, "acme-robot": { type: "User" } },
      repos: { "alice/carnet": repo(), "acme/site": repo() },
      orgs: { acme: { members: { "acme-robot": "admin", alice: "admin" }, invitations: [] } },
    }));
    const ghState = () => readFakeState(GH_STATE);
    const dir = project();
    if (typeof forgeCreds.ownAccountCredential !== "function") {
      const refused = await threw(() => forge.openForge({ projectDir: dir, ownAccount: true }));
      check(`${HARNESS} : à la forge, ce harnais agit déjà comme la personne connectée, le mode est refusé`, refused?.code === EXIT.ERROR && /no gesture on a person's own account at the forge/.test(refused?.message ?? ""), refused?.message);
      const cli = await forge.runCli(["transfer", "--from", "alice/carnet", "--to", "acme", "--own-account", "--project-dir", dir]);
      check("... par la ligne de commande aussi, rien n'est déplacé", cli.code === EXIT.ERROR && Boolean(ghState().repos["alice/carnet"]), JSON.stringify(cli.out));
    } else {
      // The organisation's account, as the dashboard hands it down: never the vault here.
      const item = (await loadModule("forge", { projectDir: dir })).module.meta.secret?.item;
      process.env[`HV_${item}_ACCOUNT`] = "acme";
      const ownForge = await forge.openForge({ projectDir: dir, ownAccount: true });
      const orgForge = await forge.openForge({ projectDir: dir, credential: () => ORG_KEY, identity: "organisation" });
      const a = await attempt(() => ownForge.module.signedInAccount());
      const b = await attempt(() => orgForge.module.signedInAccount());
      const c = await attempt(() => ownForge.module.signedInAccount());
      check("la personne connectée sur la machine d'un côté, la clé de l'organisation de l'autre, dans le même processus : chacune son instance du module", a.value?.login === "alice" && b.value?.login === "acme-robot" && c.value?.login === "alice", (a.error ?? b.error ?? c.error)?.message ?? `${a.value?.login} / ${b.value?.login} / ${c.value?.login}`);
      check("... et le mode personnel agit comme la session, jamais avec la clé de l'organisation", ownForge.identity === "session" && orgForge.identity === "organisation");
      const raw = (await loadModule("forge", { projectDir: dir, instance: own.OWN_ACCOUNT_INSTANCE })).module;
      const others = await othersRefused(ownForge.module, raw, own.OWN_ACCOUNT_VERBS.forge, () => ghState().calls?.length ?? 0);
      check("tout autre verbe du module est refusé, sans rien envoyer (la liste lue dans le module)", others.leaks.length === 0 && others.quiet && others.tried >= 10, `${others.leaks.join(", ")} (${others.tried})`);
      const contractVerbs = [...forgeContract.MANAGEMENT.required, ...forgeContract.MANAGEMENT.optional].filter((v) => typeof raw[v] === "function" && !own.OWN_ACCOUNT_VERBS.forge.includes(v));
      check("... les verbes du contrat compris", contractVerbs.length >= 10, contractVerbs.join(","));
      const quiet = ghState().calls?.length ?? 0;
      const refusedCli = [];
      for (const argv of [["merge", "--head", "x"], ["archive", "--repo", "site"], ["invite-member", "--login", "bob"], ["push", "--dir", dir]]) {
        const r = await forge.runCli([...argv, "--own-account", "--project-dir", dir]);
        if (r.code !== EXIT.ERROR || !/--own-account reads a repository of the person's own account/.test(r.out.error ?? "")) refusedCli.push(argv[0]);
      }
      check("la ligne de commande refuse avec --own-account tout geste autre que lire et transférer, avant d'ouvrir quoi que ce soit", refusedCli.length === 0 && (ghState().calls?.length ?? 0) === quiet, refusedCli.join(", "));
      // The ordinary instance, with the organisation's key and account: the rule depends on who acts.
      const ordinary = (await loadModule("forge", { projectDir: dir })).module;
      const asOrg = await forge.runCli(["transfer", "--from", "alice/carnet", "--to", "acme", "--project-dir", dir], { credential: () => ORG_KEY, identity: "organisation", options: { account: () => "acme" }, module: ordinary });
      check("avec la clé de l'organisation, un dépôt d'un compte personnel n'y entre jamais : c'est la personne qui le déplace (A24)", asOrg.code === EXIT.ERROR && /--own-account/.test(asOrg.out.error ?? "") && Boolean(ghState().repos["alice/carnet"]), JSON.stringify(asOrg.out));
      // The organisation's key, as the dashboard hands it down: what reads the repository once moved.
      process.env[`HV_${item}_TOKEN`] = ORG_KEY;
      const moved = await forge.runCli(["transfer", "--from", "alice/carnet", "--to", "acme", "--own-account", "--project-dir", dir]);
      const post = (ghState().calls ?? []).find((x) => x.args?.includes("repos/alice/carnet/transfer"));
      check("... avec --own-account, le dépôt entre dans l'organisation, déplacé par la personne connectée (aucune clé passée), relu sous son nouveau nom", moved.code === 0 && moved.out.state === "transferred" && moved.out.repo === "acme/carnet" && Boolean(ghState().repos["acme/carnet"]) && post?.token === null, JSON.stringify(moved.out));
      check("... et la clé de l'organisation, qui fera la suite, le lit", moved.out.organisationSees === true && !moved.out.note, JSON.stringify(moved.out));
      // The real trial of 13/10/2026: GitLab gave the organisation its rights on a project moved in
      // a moment after the move (404 to its key, then the project).
      const orgReads = (name) => (ghState().calls ?? []).filter((x) => x.token === "(jeton)" && x.args?.includes(`repos/acme/${name}`)).length;
      const later = ghState();
      later.repos["alice/agenda"] = repo();
      later.unseenAfterTransfer = 2;
      writeFileSync(GH_STATE, JSON.stringify(later));
      // Time enough for a few reads (this recette's own waits are 60 ms, read every 5 ms).
      process.env.HYPERVIBE_FORGE_APPEAR_MS = "20000";
      const shown = await forge.runCli(["transfer", "--from", "alice/agenda", "--to", "acme", "--own-account", "--project-dir", dir]);
      check("un dépôt que la forge ne montre à l'organisation qu'un instant après : relu avec sa clé jusqu'à ce qu'elle le lise, jamais dit absent", shown.code === 0 && shown.out.state === "transferred" && shown.out.organisationSees === true && !shown.out.note && orgReads("agenda") >= 3, JSON.stringify({ out: shown.out, reads: orgReads("agenda") }));
      const never = ghState();
      never.repos["alice/journal"] = repo();
      never.unseenAfterTransfer = 1000;
      writeFileSync(GH_STATE, JSON.stringify(never));
      process.env.HYPERVIBE_FORGE_APPEAR_MS = "60";
      const unseen = await forge.runCli(["transfer", "--from", "alice/journal", "--to", "acme", "--own-account", "--project-dir", dir]);
      check("... et qu'elle ne lui montre pas dans l'attente : le transfert tient, et la réponse dit d'attendre avant la suite, jamais « absent »", unseen.code === 0 && unseen.out.state === "transferred" && unseen.out.organisationSees === false && /Wait a minute/.test(unseen.out.note ?? "") && Boolean(ghState().repos["acme/journal"]), JSON.stringify(unseen.out));
      delete process.env[`HV_${item}_TOKEN`];
      delete process.env[`HV_${item}_ACCOUNT`];
    }
  }
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} vérifications`);
process.exitCode = failures ? 1 : 0;
