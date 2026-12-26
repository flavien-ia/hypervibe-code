#!/usr/bin/env node
// test-account-keys.mjs - Recette of scripts/stack/account-keys.mjs (lot 8, step 8e): the keys of a
// stack, each made once with every line the modules that share it declare.
//
// Two sides, as every recette of the seam:
//   - on fixture modules: lines merged once and grouped as the provider groups them, plain words
//     kept apart, a key per vault item and field, a module served through presets read for its
//     preset, a declaration that joins a key the modules compose and never makes one, a capability
//     whose module cannot be read said, never dropped;
//   - on the modules this harness ships: the key of today's stack is made with every line its
//     modules need, each line said by a module (or a written declaration), and none that nothing
//     needs.
//
// Works on temporary folders only: no real home, no real project, no vault.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
import { startText } from "./_start-texts.mjs";
const { accountKeys, grouped, DECLARATIONS } = await import(pathToFileURL(join(ROOT, "scripts", "stack", "account-keys.mjs")).href);

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${detail})` : ""}`);
}

const root = mkdtempSync(join(tmpdir(), "hv-account-keys-"));
const scripts = join(root, "scripts");
const home = join(root, "home");
const project = join(root, "project");
for (const d of [join(home, ".hypervibe"), project]) mkdirSync(d, { recursive: true });
const module = (capability, provider, body) => {
  const dir = join(scripts, capability, "providers", provider);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "index.mjs"), body);
};
const KEY = 'const SECRET = { item: "COMPTE_A", field: "jeton", env: ["COMPTE_A_JETON"], label: "le jeton du compte A" };';

try {
  console.log("── Sur des modules de recette ──");
  module("dns", "zone-a", `${KEY}\nexport const meta = { displayName: "Fournisseur A" };\nexport async function requirements() { return { clis: [], secrets: [{ ...SECRET, rights: ["Compte · Lister · Lire", "Zone · Enregistrements · Ecrire", "Zone · Zone · Ecrire"], page: "https://a.example/jetons", procedure: "zone#jeton", alongside: [{ rights: ["Compte · Defis · Ecrire"], fillKeys: { "Compte · Defis · Ecrire": { key: "defis", type: "edit" } }, for: "le controle anti-robot", procedure: "zone#defi", check: "scripts/dns/human-check.mjs status" }] }] }; }\n`);
  module("storage", "stock-a", `${KEY}\nexport const meta = { displayName: "Fournisseur A Stockage" };\nexport function requirements() { return { clis: [], secrets: [{ ...SECRET, rights: ["Compte · Seaux · Ecrire", "Compte · Lister · Lire"], procedure: "stock#cle" }] }; }\n`);
  module("clock", "horloge-a", `${KEY}\nexport const meta = { displayName: "Fournisseur A Horloge" };\nexport function requirements() { return { clis: [{ name: "outil-a" }], secrets: [{ ...SECRET, rights: ["Compte · Programmes · Ecrire", "Utilisateur · Adhesions · Lire"], procedure: "horloge#cle" }] }; }\n`);
  module("host", "hote-b", `export const meta = { displayName: "Fournisseur B" };\nexport function requirements() { return { clis: [], secrets: [{ item: "COMPTE_B", fields: { accessKeyId: "acces", secretKey: "secret", principal: "application" }, optional: ["principal"], label: "la cle du compte B", need: "gerer les sites du compte", procedure: "hote#cle" }] }; }\n`);
  // Served through presets: its key depends on the preset it is set with.
  module("ai", "multi", `let ctx = { preset: null };\nexport const meta = { displayName: "Multi", presets: ["b", "c"] };\nexport function configure({ options = {} } = {}) { ctx = { preset: options.preset ?? null }; }\nexport function requirements() { return { clis: [], secrets: [ctx.preset === "b" ? { item: "COMPTE_B", fields: { accessKeyId: "acces", secretAccessKey: "secret" }, need: "appeler des modeles", procedure: "multi#b" } : { item: "AUTRE", field: "cle", need: "rien", procedure: "multi#autre" }] }; }\n`);
  writeFileSync(join(home, ".hypervibe", "stack.json"), JSON.stringify({ dns: "zone-a", storage: "stock-a", clock: "horloge-a", host: "hote-b", ai: { provider: "multi", preset: "b" }, db: "absente" }));
  const declarations = [
    { item: "COMPTE_A", field: "jeton", rights: ["Compte · Calcul · Lire"], for: "un compagnon", procedure: "compagnon#cle" },
    { item: "COMPTE_Z", field: "jeton", rights: ["Compte · Rien · Lire"], for: "un compagnon sans cle composee" },
  ];
  const r = await accountKeys({ projectDir: project, home, env: {}, scriptsRoot: scripts, capabilities: ["host", "db", "storage", "clock", "ai", "dns", "email"], declarations });
  const a = r.keys.find((k) => k.item === "COMPTE_A");
  const b = r.keys.find((k) => k.item === "COMPTE_B");
  check("une cle par element du coffre et par champ : celle du compte A, celle du compte B", r.keys.length === 2 && a && b, JSON.stringify(r.keys.map((k) => k.item)));
  check("la cle du compte A porte les lignes de la zone, du stockage et de l'horloge, chacune une fois", a.rights.length === 8 && new Set(a.rights).size === 8 && ["Compte · Lister · Lire", "Zone · Zone · Ecrire", "Compte · Seaux · Ecrire", "Compte · Programmes · Ecrire", "Utilisateur · Adhesions · Lire"].every((l) => a.rights.includes(l)), JSON.stringify(a.rights));
  const heads = a.rights.map((l) => l.split(" · ")[0]);
  check("... rangees comme le fournisseur les range, groupe par groupe, dans l'ordre ou chaque groupe apparait", JSON.stringify([...new Set(heads)]) === JSON.stringify(["Compte", "Utilisateur", "Zone"]) && heads.every((h, i) => i === 0 || h === heads[i - 1] || !heads.slice(0, i).includes(h)), JSON.stringify(heads));
  check("... avec la ligne du compagnon, qui rejoint une cle deja composee", a.rights.includes("Compte · Calcul · Lire") && a.from.some((f) => f.companion === "un compagnon" && f.procedure === "compagnon#cle"));
  check("un compagnon dont la cle n'est composee par aucun module n'en fait pas une", !r.keys.some((k) => k.item === "COMPTE_Z"));
  check("chaque module dit ses lignes et sa section, et la page vient du module qui la donne", a.from.filter((f) => f.capability && !f.alongside).map((f) => `${f.capability}:${f.procedure}`).join() === "storage:stock#cle,clock:horloge#cle,dns:zone#jeton" && a.page === "https://a.example/jetons", JSON.stringify(a.from));
  check("le service est le nom le plus court que les modules donnent du fournisseur", a.service === "Fournisseur A", a.service);
  check("les facades qui disent si la cle a ce qu'il faut a chaque module", a.checks.join() === "scripts/storage/storage.mjs status,scripts/clock/clock.mjs status,scripts/dns/dns.mjs status,scripts/dns/human-check.mjs status", a.checks.join());
  check("la fenetre du coffre recoit son champ, secret", a.vaultFields === "jeton:secret", a.vaultFields);
  check("des mots plutot que des lignes restent des mots, module par module, et le module a prereglages est lu pour le sien", b.rights.length === 0 && b.needs.map((n) => `${n.capability}:${n.need}`).join("|") === "host:gerer les sites du compte|ai:appeler des modeles", JSON.stringify(b.needs));
  check("... la cle a plusieurs champs les reunit, un identifiant facultatif en clair qu'on peut laisser vide (text?), et un champ que deux modules nomment autrement n'est demande qu'une fois (banc reel du 22/11/2026)", b.vaultFields === "acces:secret,secret:secret,application:text?", b.vaultFields);
  check("une capacite dont le module manque est dite, jamais tue", r.unresolved.length === 1 && r.unresolved[0].capability === "db" && /absente/.test(r.unresolved[0].reason), JSON.stringify(r.unresolved));
  check("une capacite sans fournisseur choisi est passee, et dite", r.skipped.join() === "email", JSON.stringify(r.skipped));
  check("une ligne « a cote » rejoint la cle quand un module d'une AUTRE capacite la compose, avec sa section et son controle", a.rights.includes("Compte · Defis · Ecrire") && a.from.some((f) => f.alongside === true && f.capability === "dns" && f.procedure === "zone#defi" && f.for === "le controle anti-robot"), JSON.stringify(a.from));
  const seule = await accountKeys({ projectDir: project, home, env: {}, scriptsRoot: scripts, capabilities: ["dns"], declarations: [] });
  const zoneSeule = seule.keys.find((k) => k.item === "COMPTE_A");
  check("... et jamais quand la zone est seule a la composer (le compte ne sert que les noms du domaine)", zoneSeule && !zoneSeule.rights.includes("Compte · Defis · Ecrire") && !zoneSeule.from.some((f) => f.alongside) && !zoneSeule.checks.includes("scripts/dns/human-check.mjs status"), JSON.stringify(zoneSeule?.rights));
  const one = await accountKeys({ projectDir: project, home, env: {}, scriptsRoot: scripts, capabilities: ["storage", "clock", "dns"], item: "COMPTE_A", declarations: [] });
  check("--item : cette cle seule", one.keys.length === 1 && one.keys[0].item === "COMPTE_A" && !one.keys[0].rights.includes("Compte · Calcul · Lire"));
  check("le rangement garde chaque ligne une fois et l'ordre de chaque groupe", JSON.stringify(grouped(["Z · a", "C · b", "Z · c", "C · b"])) === JSON.stringify(["Z · a", "Z · c", "C · b"]));

  console.log("\n── Sur les modules que ce harnais livre ──");
  // Every declaration file named declares, with its reason, in the harness that ships what it is for
  // (the agent's memory is the person's harness's only).
  const agentShipped = existsSync(join(ROOT, "templates", "agent", "memory-pgvector.ts"));
  for (const rel of DECLARATIONS) {
    const file = join(ROOT, "scripts", rel);
    if (!existsSync(file)) {
      check(`${rel} : absent, et ce harnais ne livre pas ce qu'il declarerait`, !agentShipped);
      continue;
    }
    const d = (await import(pathToFileURL(file).href)).ACCOUNT_KEY_NEEDS;
    check(`${rel} : un compagnon declare ses lignes, avec sa raison et sa section`, Array.isArray(d) && d.length > 0 && d.every((x) => typeof x.item === "string" && Array.isArray(x.rights) && x.rights.length > 0 && typeof x.for === "string" && typeof x.procedure === "string"), JSON.stringify(d));
  }
  const empty = mkdtempSync(join(tmpdir(), "hv-account-keys-home-"));
  const today = await accountKeys({ projectDir: null, home: empty, env: {}, capabilities: ["dns", "storage", "clock"] });
  rmSync(empty, { recursive: true, force: true });
  check("la pile d'aujourd'hui se lit sans rien laisser de cote", today.unresolved.length === 0, JSON.stringify(today.unresolved));
  for (const key of today.keys) {
    const fromModules = key.from.flatMap((f) => f.rights ?? []);
    check(`${key.item} : chaque ligne vient d'un module ou d'une declaration ecrite, et chacune y est une fois`, key.rights.length === new Set(fromModules).size && fromModules.every((l) => key.rights.includes(l)), JSON.stringify(key.rights));
    check(`${key.item} : chaque module qui la sert dit sa section`, key.from.every((f) => typeof f.procedure === "string" && f.procedure.length > 0), JSON.stringify(key.from));
  }
  // The lines /start-hypervibe-code dictated by hand before step 8e, in Cloudflare's dashboard words: the token the
  // modules compose keeps every one of them that a gesture needs, and drops the one nothing uses.
  const BEFORE = [
    "Account · Workers Scripts · Edit", "Account · Workers R2 Storage · Edit", "Account · Workers AI · Read", "Account · Email Routing Addresses · Edit", "Account · Account Settings · Read", "Account · Account Analytics · Read",
    "User · User Details · Read", "User · Memberships · Read",
    "Zone · Zone · Edit", "Zone · DNS · Edit", "Zone · Zone Settings · Edit", "Zone · Email Routing Rules · Edit", "Zone · Bot Management · Read", "Zone · Cache Purge · Purge",
  ];
  const shared = today.keys.find((k) => k.from.filter((f) => f.capability && !f.alongside).length === 3);
  if (shared) {
    const dropped = BEFORE.filter((l) => !shared.rights.includes(l));
    const added = shared.rights.filter((l) => !BEFORE.includes(l));
    // The agent's memory is the person's harness's only: elsewhere its line has nothing to serve.
    const unused = [...(agentShipped ? [] : ["Account · Workers AI · Read"]), "Zone · Cache Purge · Purge"];
    check("la cle que partagent la zone, le stockage et l'horloge garde chaque ligne d'avant dont un geste a besoin, et perd celles que rien n'utilise (la purge du cache, et la memoire d'un agent que ce harnais ne livre pas)", JSON.stringify(dropped) === JSON.stringify(unused), JSON.stringify({ dropped, added }));
    // 13/11/2026 : le controle anti-robot des formulaires de contact, seule ligne nouvelle.
    check("... et ne gagne que la ligne du controle anti-robot (Turnstile), declaree par le module de la zone", JSON.stringify(added) === JSON.stringify(["Account · Turnstile · Edit"]) && shared.from.some((f) => f.alongside && f.capability === "dns"), JSON.stringify(added));
  } else {
    check("ce harnais ne compose aucune cle partagee par la zone, le stockage et l'horloge", today.keys.every((k) => k.from.filter((f) => f.capability && !f.alongside).length < 3));
  }
  // R7 (revue finale 7.16) : ce qui ne depend d'aucun projet ne vient jamais du projet du dossier
  // courant. /start-hypervibe-code compose la cle de la machine (--no-project), lance pour de vrai depuis un dossier
  // dont le manifeste choisit un autre stockage ; le bloc global du CLAUDE.md lit le module de base
  // de la machine, et l'administrateur ouvre la forge de l'organisation pour lire un depot nomme.
  {
    const { execFileSync } = await import("node:child_process");
    const { readFileSync } = await import("node:fs");
    const SCRIPT = join(ROOT, "scripts", "stack", "account-keys.mjs");
    const maison = join(root, "maison-machine");
    const courant = join(root, "dossier-courant");
    const vide = join(root, "dossier-vide");
    for (const d of [join(maison, ".hypervibe"), join(courant, ".hypervibe"), vide]) mkdirSync(d, { recursive: true });
    writeFileSync(join(courant, ".hypervibe", "stack.json"), JSON.stringify({ storage: { provider: "s3", preset: "scaleway" } }));
    const lance = (cwd, args) => {
      try {
        return execFileSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: "utf8", env: { ...process.env, HYPERVIBE_STACK_HOME: maison }, stdio: ["ignore", "pipe", "pipe"] });
      } catch (e) {
        return `code ${e.status}: ${e.stderr}`;
      }
    };
    const machine = lance(vide, ["--for", "storage"]);
    const sansProjet = lance(courant, ["--no-project", "--for", "storage"]);
    const avecProjet = lance(courant, ["--for", "storage"]);
    check("--no-project : la cle composee depuis un projet qui choisit un autre stockage est celle de la machine", machine === sansProjet && avecProjet !== machine, `${machine.slice(0, 80)} / ${sansProjet.slice(0, 80)}`);
    check("--no-project avec --project-dir est refuse", /^code 1/.test(lance(vide, ["--no-project", "--project-dir", courant])));
    const lire = (rel) => (existsSync(join(ROOT, rel)) ? readFileSync(join(ROOT, rel), "utf8") : "");
    const start = startText(ROOT);
    const appels = start.split("\n").filter((l) => /account-keys\.mjs"/.test(l));
    check("/start-hypervibe-code compose la cle de la machine, jamais celle du projet du dossier courant", appels.every((l) => /--no-project/.test(l)), appels.filter((l) => !/--no-project/.test(l)).join(" | "));
    check("le bloc global du CLAUDE.md lit le module de base de la machine", /databaseRules\(null\)/.test(lire("scripts/update-global-claude-md.mjs")) && !/databaseRules\(process\.cwd\(\)\)/.test(lire("scripts/update-global-claude-md.mjs")));
    const depuisDepot = lire("scripts/manifest/from-repo.mjs");
    if (depuisDepot) check("l'administrateur ouvre la forge de l'organisation pour lire un depot nomme, jamais celle du dossier courant", /openForge\(\{ projectDir: null \}\)/.test(depuisDepot) && !/openForge\(\{ projectDir: process\.cwd\(\) \}\)/.test(depuisDepot));
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) process.exit(1);
