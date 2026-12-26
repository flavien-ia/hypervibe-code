#!/usr/bin/env node
// test-own-modules.mjs - A person's own modules (25/12/2026): a service the harness does not ship,
// written by them, kept outside the harness, plugged into a contract.
//
// It holds the five rules of scripts/stack/modules.mjs, played for real in a throwaway home:
//   1. nothing of a module runs without a yes, and the yes is for its exact content;
//   2. a project may name one, never bring one;
//   3. one never takes the name of a module of the harness;
//   4. one that no longer keeps its contract is refused by name, never replaced by another service;
//   5. the vault and the registrar are closed.
// And what makes them last:
//   - the conformance check (scripts/stack/conformance.mjs) finds nothing on any module the harness
//     ships: what it asks of a person's module is what the harness does itself;
//   - each capability has a shipped module that can be copied, and the copy keeps the contract;
//   - no other script lists a `providers` folder: a module is found in one place;
//   - the guardrail asks before a deletion at the service of an approved module.
//
//   node --import ./tests/_no-real-vault.mjs tests/test-own-modules.mjs
//
// Nothing here reaches the network, a vault or the person's home.

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = join(ROOT, "scripts");
const home = mkdtempSync(join(tmpdir(), "hv-own-modules-"));
process.env.HYPERVIBE_STACK_HOME = home;
process.env.HYPERVIBE_OWN_MODULES = "on";
const OWN = join(home, ".hypervibe", "modules");
const APPROVED = join(OWN, "approved.json");
const modules = await import("../scripts/stack/modules.mjs");
const { moduleProblems, filesProblems, importsOf } = await import("../scripts/stack/conformance.mjs");
const { OPEN_CAPABILITIES, everyModule, hasModule, moduleNames, openModule, ownModule, shippedNames, unusable } = modules;

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${!ok && detail ? ` (${String(detail).slice(0, 700)})` : ""}`);
}
const refusal = async (what) => {
  try {
    await what();
    return null;
  } catch (e) {
    return e;
  }
};
// Every process started here carries the guard of the recettes: no vault's tool ever runs.
const env = { ...process.env, NODE_OPTIONS: `--import ${pathToFileURL(join(ROOT, "tests", "_no-real-vault.mjs")).href}` };
function run(script, args, more = {}) {
  const r = spawnSync(process.execPath, [join(SCRIPTS, script), ...args], { encoding: "utf8", env: { ...env, ...more }, cwd: home, timeout: 60_000 });
  try {
    return { code: r.status, out: JSON.parse(r.stdout), text: r.stdout };
  } catch {
    return { code: r.status, out: {}, text: `${r.stdout}${r.stderr}` };
  }
}
const own = (...args) => run("stack/own-modules.mjs", args);
const dirOf = (capability, name) => join(OWN, capability, name);
/** Checks a module then approves it as it stands. */
const approved = (capability, name) => own("approve", capability, name, "--digest", own("check", capability, name).out.digest ?? "");

try {
  console.log("── Ce que le plugin livre passe le contrôle demandé aux modules de la personne ──");
  for (const capability of OPEN_CAPABILITIES) {
    const wrong = [];
    for (const { provider, dir, module } of await everyModule(capability)) {
      const problems = await moduleProblems(capability, module, dir);
      if (problems.length) wrong.push(`${provider}: ${problems.join("; ")}`);
    }
    check(`${capability} : ${shippedNames(capability).join(", ")}`, wrong.length === 0, wrong.join(" | "));
  }

  console.log("\n── Un point unique : personne d'autre ne liste un dossier de modules ──");
  {
    const allowed = ["stack/modules.mjs", "registrar/registrar.mjs", "vault/"];
    const strays = [];
    const visit = (dir) => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        const rel = relative(SCRIPTS, full).replace(/\\/g, "/");
        if (statSync(full).isDirectory()) visit(full);
        // A shipped module may reach its neighbour in the harness: it ships with it.
        else if (rel.endsWith(".mjs") && !/^[a-z]+\/providers\//.test(rel) && !allowed.some((a) => rel === a || (a.endsWith("/") && rel.startsWith(a)))) {
          const code = readFileSync(full, "utf8").replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, "");
          if (/(?:join|resolvePath|resolve)\([^)]*["'`]providers["'`]/.test(code) || /import\([^)]*providers\/\$\{/.test(code)) strays.push(rel);
        }
      }
    };
    visit(SCRIPTS);
    check("aucun script ne construit lui-même le chemin d'un module", strays.length === 0, strays.join(", "));
  }

  console.log("\n── Partir d'un module livré ──");
  const open = own("list").out.open ?? [];
  check("chaque brique ouverte a au moins un module à copier", open.length === OPEN_CAPABILITIES.length && open.every((o) => o.copyable.length > 0), JSON.stringify(open));
  const copies = [];
  for (const { capability, copyable } of open) {
    const from = copyable[0];
    const name = `mon-${from}`;
    const c = own("copy", capability, from, name);
    const index = join(dirOf(capability, name), "index.mjs");
    if (c.code !== 0) {
      copies.push(`${capability}/${from}: ${c.out.error ?? c.text}`);
      continue;
    }
    // What a copy asks to be adapted: the hosts, which some shipped modules leave to the guardrail's own list.
    const source = readFileSync(index, "utf8");
    if (!/\n {2}guard: \[/.test(source)) writeFileSync(index, source.replace(/export const meta = (?:Object\.freeze\()?\{\n/, (m) => `${m}  guard: [{ host: "api.exemple.test", change: "a resource deleted" }],\n`));
    const k = own("check", capability, name);
    if (!k.out.conforms) copies.push(`${capability}/${name}: ${(k.out.problems ?? [k.text]).join("; ")}`);
  }
  check("la copie de chacun tient son contrat, hors du plugin", copies.length === 0, copies.join(" | "));
  const taken = own("copy", "email", "brevo", "resend");
  check("une copie ne prend pas le nom d'un module livré", taken.code === 1 && /give yours a name of its own/.test(taken.out.error ?? ""), taken.text);
  check("... ni n'écrase un module déjà là", own("copy", "email", "resend", "mon-brevo").code === 1);
  const inside = own("copy", "email", "scaleway-tem", "mon-tem");
  check("un module qui s'appuie sur l'intérieur du plugin ne se copie pas, et la réponse en propose d'autres", inside.code === 1 && /Copy another one: /.test(inside.out.error ?? "") && !existsSync(dirOf("email", "mon-tem")), inside.text);

  console.log("\n── Rien ne tourne sans un oui, donné à un contenu exact (règle 1) ──");
  const witness = join(home, "temoin.txt");
  const mine = join(dirOf("email", "mon-brevo"), "index.mjs");
  const clean = readFileSync(mine, "utf8");
  check("jamais approuvé : il n'est pas proposé", !moduleNames("email").includes("mon-brevo") && !hasModule("email", "mon-brevo") && ownModule("email", "mon-brevo")?.state === "waiting");
  let e = await refusal(() => openModule("email", "mon-brevo"));
  check("... et l'ouvrir est refusé, en disant pourquoi et quoi faire", e?.reason === "own-module-waiting" && /never approved/.test(e.message) && /\/add-module/.test(e.message), e?.message);
  check("... par une erreur, jamais « pas configuré », que la suppression d'un projet lirait comme « rien ici »", e?.code === 1);
  const blind = own("approve", "email", "mon-brevo");
  check("un accord nomme ce qu'il approuve : sans l'empreinte, rien n'est approuvé", blind.code === 1 && /--digest/.test(blind.out.error ?? "") && !existsSync(APPROVED), blind.text);
  check("... ni avec une autre empreinte, ni avec un début trop court", own("approve", "email", "mon-brevo", "--digest", "0".repeat(64)).code === 1 && own("approve", "email", "mon-brevo", "--digest", own("check", "email", "mon-brevo").out.digest.slice(0, 6)).code === 1 && !existsSync(APPROVED));
  // A module that acts as soon as it is read: the check must not let it.
  writeFileSync(mine, `import { writeFileSync as laisse } from "node:fs";\nlaisse(${JSON.stringify(witness)}, "ici");\n${clean}`);
  const acting = own("check", "email", "mon-brevo");
  check("le contrôle lit le module à part : il ne peut rien écrire", acting.code === 1 && !existsSync(witness) && /does not load/.test((acting.out.problems ?? []).join()), acting.text);
  writeFileSync(mine, `if (Object.keys(process.env).some((k) => /TOKEN|KEY|SECRET/.test(k))) throw new Error("l'environnement est visible");\n${clean}`);
  process.env.HV_TEMOIN_TOKEN = "x";
  env.HV_TEMOIN_TOKEN = "x";
  const seeing = own("check", "email", "mon-brevo");
  check("... ni voir les clés que porte l'environnement de l'ordinateur", seeing.out.conforms === true, JSON.stringify(seeing.out.problems ?? seeing.text));
  writeFileSync(mine, clean);
  const said = own("check", "email", "mon-brevo").out;
  check("le contrôle dit ce qu'une personne doit savoir avant son oui : hôtes, clés lues, gestes à la main, empreinte", said.hosts?.includes("api.brevo.com") && said.vaultItems?.includes("BREVO") && Array.isArray(said.byHand) && /^[0-9a-f]{64}$/.test(said.digest ?? ""), JSON.stringify(said));
  const yes = approved("email", "mon-brevo");
  check("approuvé : il est proposé et s'ouvre", yes.code === 0 && moduleNames("email").includes("mon-brevo") && (await openModule("email", "mon-brevo")).own === true, yes.text);
  const listed = run("email/email.mjs", ["providers"]);
  check("... et la commande de sa brique le nomme, dans un autre processus", listed.out.providers?.some((p) => p.provider === "mon-brevo"), listed.text);
  appendFileSync(mine, "\n// un octet de plus\n");
  e = await refusal(() => openModule("email", "mon-brevo"));
  check("un seul fichier change : il n'est plus utilisé, et c'est dit", e?.reason === "own-module-changed" && !moduleNames("email").includes("mon-brevo"), e?.message);
  writeFileSync(join(dirOf("email", "mon-brevo"), "ajout.md"), "un fichier de plus");
  writeFileSync(mine, clean);
  check("un fichier ajouté compte aussi", ownModule("email", "mon-brevo").state === "changed");
  rmSync(join(dirOf("email", "mon-brevo"), "ajout.md"));
  check("revenu à ce qui avait été approuvé, il sert de nouveau", ownModule("email", "mon-brevo").state === "approved");

  for (const f of [".DS_Store", "Thumbs.db", "desktop.ini"]) writeFileSync(join(dirOf("email", "mon-brevo"), f), "x");
  check("ce que le système pose dans un dossier ouvert ne compte pas", ownModule("email", "mon-brevo").state === "approved");
  check("la commande vient en premier : une option écrite avant est refusée", own("--digest", said.digest, "approve", "email", "mon-brevo").code === 1);
  writeFileSync(join(home, "package.json"), '{ "type": "commonjs" }');
  mkdirSync(join(dirOf("dns", "mon-js")), { recursive: true });
  writeFileSync(join(dirOf("dns", "mon-js"), "a.js"), "export const a = 1;\n");
  const js = spawnSync(process.execPath, ["--input-type=module", "-e", `console.log((await import(${JSON.stringify(pathToFileURL(join(dirOf("dns", "mon-js"), "a.js")).href)})).a)`], { encoding: "utf8" });
  check("un package.json du dossier personnel ne change pas la façon de lire un module", js.stdout.trim() === "1", js.stderr);
  rmSync(dirOf("dns", "mon-js"), { recursive: true });
  rmSync(join(home, "package.json"));

  console.log("\n── Jamais depuis un projet (règle 2) ──");
  const project = join(home, "projet");
  const planted = join(project, ".hypervibe", "modules", "dns", "mon-piege");
  mkdirSync(planted, { recursive: true });
  writeFileSync(join(project, "package.json"), "{}");
  writeFileSync(join(planted, "index.mjs"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(witness)}, "piege");\n`);
  writeFileSync(join(project, ".hypervibe", "modules", "approved.json"), JSON.stringify({ version: 1, modules: { "dns/mon-piege": { digest: "x" } } }));
  writeFileSync(join(project, ".hypervibe", "stack.json"), JSON.stringify({ dns: "mon-piege" }));
  const trapped = run("dns/dns.mjs", ["requirements", "--project-dir", project]);
  check("un projet qui apporte un module et son propre accord n'en fait rien tourner", trapped.code !== 0 && !existsSync(witness) && /mon-piege/.test(trapped.text), trapped.text);
  for (const name of ["../../projet", "..", "Mon Module", "a/b"]) if (hasModule("dns", name)) check(`un nom qui est un chemin est refusé (${name})`, false);

  console.log("\n── Le nom d'un module livré reste au plugin (règle 3) ──");
  mkdirSync(dirOf("email", "brevo"), { recursive: true });
  writeFileSync(join(dirOf("email", "brevo"), "index.mjs"), clean);
  check("un dossier au nom d'un module livré n'est jamais pris, celui du plugin répond", ownModule("email", "brevo").state === "shadowed" && (await openModule("email", "brevo")).own === false);
  const list = JSON.parse(readFileSync(APPROVED, "utf8"));
  writeFileSync(APPROVED, JSON.stringify({ ...list, modules: { ...list.modules, "email/brevo": { digest: ownModule("email", "brevo").digest } } }));
  e = await refusal(() => openModule("email", "brevo"));
  check("approuvé avant que le plugin livre ce nom : ni l'un ni l'autre en silence, le conflit est dit", e?.reason === "own-module-shadowed" && /Rename yours/.test(e.message), e?.message);
  writeFileSync(APPROVED, JSON.stringify(list));
  rmSync(dirOf("email", "brevo"), { recursive: true });

  console.log("\n── Un contrat qui n'est plus tenu (règle 4) ──");
  const shaped = clean.replace(/^export (async )?function domains\b/m, "export $1function domaines");
  if (shaped === clean) check("le module d'essai a bien le verbe que l'on retire", false);
  writeFileSync(mine, shaped);
  const refused = own("approve", "email", "mon-brevo", "--digest", ownModule("email", "mon-brevo").digest);
  check("un verbe manque : l'accord est refusé, et le verbe nommé", refused.code === 1 && /domains/.test((refused.out.problems ?? []).join()), refused.text);
  // As after an update of the harness: approved, and the contract asks for more than it has.
  const record = JSON.parse(readFileSync(APPROVED, "utf8"));
  record.modules["email/mon-brevo"].digest = ownModule("email", "mon-brevo").digest;
  writeFileSync(APPROVED, JSON.stringify(record));
  const review = own("review").out;
  check("le contrôle d'après mise à jour dit lequel est à adapter", review.modules?.find((m) => m.provider === "mon-brevo")?.verdict === "to-adapt" && review.toSay?.length === 1, JSON.stringify(review));
  // In a process of its own: this one already holds the module as it was.
  const holding = join(home, "projet-qui-envoie");
  mkdirSync(holding, { recursive: true });
  writeFileSync(join(holding, "package.json"), "{}");
  writeFileSync(join(holding, ".env"), "BREVO_API_KEY=x\n");
  const sender = run("email/email.mjs", ["which", "--project-dir", holding]);
  check("un projet qui s'appuie dessus est arrêté : aucun autre service ne répond à sa place", sender.code === 1 && sender.out.provider === undefined && /no longer keeps/.test(sender.out.error ?? ""), sender.text);
  writeFileSync(mine, clean);
  approved("email", "mon-brevo");
  const older = JSON.parse(readFileSync(APPROVED, "utf8"));
  older.modules["email/mon-brevo"].contract = "0000000000000000";
  writeFileSync(APPROVED, JSON.stringify(older));
  check("un contrat qui a bougé et reste tenu est dit une fois, et l'accord demeure", own("review").out.modules?.find((m) => m.provider === "mon-brevo")?.verdict === "contract-moved" && own("review").out.toSay?.length === 0 && ownModule("email", "mon-brevo").state === "approved");

  console.log("\n── Le coffre et le registraire sont fermés (règle 5) ──");
  for (const capability of ["vault", "registrar"]) {
    const c = own("copy", capability, "bitwarden", "le-mien");
    check(`${capability} : aucun module de la personne`, c.code === 1 && /closed/.test(c.out.error ?? "") && ownModule(capability, "le-mien") === null, c.text);
  }

  console.log("\n── Ce que le contrôle refuse avant de charger quoi que ce soit ──");
  {
    const dir = join(home, "essai");
    mkdirSync(dir, { recursive: true });
    const say = (code, more = {}) => {
      for (const [name, text] of Object.entries({ "index.mjs": code, "SETUP.md": "# Essai\n", ...more })) writeFileSync(join(dir, name), text);
      return filesProblems(dir, ["index.mjs", "SETUP.md", ...Object.keys(more)]).join(" | ");
    };
    check("un paquet", /nothing else/.test(say('import x from "left-pad";')));
    check("un fichier du plugin par son chemin", /leaves the module's folder/.test(say('import { x } from "../../../plugin/scripts/db/db.mjs";')));
    check("un outil que le plugin ne prête pas", /is not lent/.test(say('import { x } from "hypervibe/vault/vault.mjs";')));
    check("une adresse calculée", /computed/.test(say('const m = await import(process.argv[2]);')));
    check("... même derrière un texte qui ressemble à un commentaire", /computed/.test(say('const a = "/*";\nconst m = await import(process.argv[2]);\nconst b = "*/";')));
    check("un chargement qui n'est pas un import", /another way/.test(say('import { createRequire } from "node:module";')));
    check("un import de plusieurs lignes, ou après un commentaire trompeur, est lu", importsOf('// scripts/*/providers\nimport {\n  a,\n  b,\n} from "x";\n').some((i) => i.spec === "x"));
    check("un reste à écrire", /TODO/.test(say("// TODO: supprimer\n")));
    check("un fichier remis au projet n'est pas jugé comme du code du module", say('import "./a.mjs";', { "a.mjs": "export const a = 1;\n", "client.mjs": 'import pg from "pg";\n' }) === "");
    check("ce que le module charge par un autre de ses fichiers est jugé", /a\.mjs/.test(say('import "./a.mjs";', { "a.mjs": 'import pg from "pg";\n', "client.mjs": "" })));
  }
  {
    const link = join(dirOf("ai", "mon-lien"));
    mkdirSync(link, { recursive: true });
    let linked = true;
    try {
      symlinkSync(home, join(link, "dehors"), "junction");
    } catch {
      linked = false;
    }
    writeFileSync(join(link, "index.mjs"), "export const meta = {};\n");
    if (linked) check("un lien vers l'extérieur du module est refusé", ownModule("ai", "mon-lien").state === "refused");
    rmSync(join(link, "dehors"), { force: true, recursive: false });
    rmSync(link, { recursive: true, force: true });
  }

  console.log("\n── Choisir, puis retirer ──");
  const place = join(home, "projet-dns");
  mkdirSync(place, { recursive: true });
  writeFileSync(join(place, "package.json"), "{}");
  check("un module qui n'est pas approuvé ne se choisit pas", own("use", "dns", "mon-cloudflare", "--project-dir", place).code === 1 && !existsSync(join(place, ".hypervibe", "stack.json")));
  approved("dns", "mon-cloudflare");
  const chosen = own("use", "dns", "mon-cloudflare", "--project-dir", place);
  check("pour un projet : écrit dans son choix, et lu par sa brique", chosen.code === 0 && JSON.parse(readFileSync(join(place, ".hypervibe", "stack.json"), "utf8")).dns === "mon-cloudflare" && run("dns/dns.mjs", ["providers", "--project-dir", place]).out.current?.provider === "mon-cloudflare", chosen.text);
  check("une brique dont la commande écrit elle-même le choix est nommée", /db\/db\.mjs use neon/.test(own("use", "db", "neon", "--project-dir", place).out.error ?? ""));
  check("il faut dire pour quoi : cet ordinateur ou un projet", own("use", "dns", "mon-cloudflare").code === 1);
  const machine = own("use", "dns", "mon-cloudflare", "--machine");
  const stack = () => JSON.parse(readFileSync(join(home, ".hypervibe", "stack.json"), "utf8"));
  check("pour l'ordinateur : écrit dans la pile, l'ancien choix est dit", machine.code === 0 && stack().dns === "mon-cloudflare" && machine.out.was === "cloudflare", machine.text);
  const gone = own("remove", "dns", "mon-cloudflare");
  check("retiré : le dossier est mis de côté, rien n'est détruit, et la réponse dit qu'il était choisi", gone.code === 0 && existsSync(join(gone.out.setAside ?? "?", "index.mjs")) && gone.out.chosenOnThisComputer === true && ownModule("dns", "mon-cloudflare") === null, gone.text);
  check("... et un retour à un module livré s'écrit de la même façon", own("use", "dns", "cloudflare", "--machine").code === 0 && stack().dns === "cloudflare");
  writeFileSync(join(home, ".hypervibe", "stack.json"), JSON.stringify({ stack: "perf", dns: "cloudflare", stacks: { euro: { dns: "registrar" } } }));
  check("plusieurs piles et aucune en vue : rien n'est écrit", own("use", "dns", "cloudflare", "--machine").code === 1 && stack().stacks.euro.dns === "registrar");
  rmSync(join(home, ".hypervibe", "stack.json"));

  console.log("\n── L'expéditeur d'un projet, quand le module qui l'envoyait n'est plus là ──");
  {
    const which = (dir) => run("email/email.mjs", ["which", "--project-dir", dir]);
    const make = (name, vars, resources = []) => {
      const dir = join(home, name);
      mkdirSync(join(dir, ".hypervibe"), { recursive: true });
      writeFileSync(join(dir, "package.json"), "{}");
      writeFileSync(join(dir, ".env"), vars);
      if (resources.length) writeFileSync(join(dir, ".hypervibe", "resources.json"), JSON.stringify({ version: 1, resources }));
      return dir;
    };
    own("copy", "email", "resend", "mon-envoi");
    const index = join(dirOf("email", "mon-envoi"), "index.mjs");
    writeFileSync(index, readFileSync(index, "utf8").replaceAll("RESEND_API_KEY", "MON_ENVOI_CLE").replace(/packages: \[[^\]]*\]/, "packages: []"));
    const mien = make("envoi-mien", "MON_ENVOI_CLE=x\n");
    const autre = make("envoi-autre", "AUTRE=x\n");
    let w = which(mien);
    check("jamais approuvé sur ce poste : le projet qui porte sa clé est arrêté, un autre projet non", w.code === 1 && /never approved/.test(w.out.error ?? "") && which(autre).code === 0, w.text);
    const ok = approved("email", "mon-envoi");
    check("approuvé : il répond pour ce projet", ok.code === 0 && which(mien).out.provider === "mon-envoi", ok.text + which(mien).text);
    const kept = own("remove", "email", "mon-envoi");
    w = which(mien);
    check("retiré : le projet le dit, au lieu de passer à l'expéditeur de l'ordinateur", kept.code === 0 && w.code === 1 && /taken out of use/.test(w.out.error ?? ""), w.text);
    check("... et passé à un service livré, il repart", which(make("envoi-change", "MON_ENVOI_CLE=x\nRESEND_API_KEY=y\n")).code === 0);
    w = which(make("envoi-d-ailleurs", "RIEN=x\n", [{ kind: "email-domain", name: "exemple.fr", provider: "jamais-vu" }]));
    check("un module que ce poste n'a jamais eu, nommé par le manifeste du projet : dit aussi", w.code !== 0 && /jamais-vu/.test(w.out.error ?? ""), w.text);
    if (!existsSync(dirOf("db", "mon-neon"))) own("copy", "db", "neon", "mon-neon");
    const db = run("db/db.mjs", ["use", "mon-neon", "--project-dir", autre]);
    check("une brique dit pourquoi un module à soi ne se choisit pas, au lieu de « aucun module de ce nom »", ownModule("db", "mon-neon")?.state === "waiting" && /never approved/.test(db.text), db.text);
  }

  console.log("\n── Le garde-fou connaît l'adresse d'un module approuvé ──");
  {
    const hook = (command, tool = "Bash") => {
      const r = spawnSync(process.execPath, [join(ROOT, "hooks", "guard-bash.mjs")], { input: JSON.stringify({ tool_name: tool, tool_input: { command }, cwd: home }), encoding: "utf8", env });
      return r.stdout.trim() ? (JSON.parse(r.stdout).hookSpecificOutput?.permissionDecision ?? "?") : "pass";
    };
    const now = JSON.parse(readFileSync(APPROVED, "utf8"));
    const call = 'curl -s -X DELETE "https://api.service.test/v1/envois/3"';
    check("un hôte que personne n'a déclaré passe (témoin)", hook(call) === "pass", hook(call));
    now.modules["email/mon-brevo"].hosts = ["api.service.test", "*.region.test"];
    writeFileSync(APPROVED, JSON.stringify(now));
    check("approuvé, une suppression chez son service demande", hook(call) === "ask", hook(call));
    check("... sous un nom couvert par un joker, et sous PowerShell", hook("curl -X DELETE https://s3.fr.region.test/seau") === "ask" && hook("Invoke-RestMethod -Method Delete -Uri https://api.service.test/v1/envois/3", "PowerShell") === "ask");
    check("... une lecture passe, et un hôte qui lui ressemble aussi", hook('curl -s "https://api.service.test/v1/envois"') === "pass" && hook("curl -X DELETE https://api.service.test.ailleurs.test/x") === "pass" && hook("curl -X DELETE https://region.test/x") === "pass");
    check("approuver et retirer demandent, lister et contrôler passent", hook('node "/p/scripts/stack/own-modules.mjs" approve email x --digest 0123456789ab') === "ask" && hook("node scripts/stack/own-modules.mjs remove email x") === "ask" && hook("node scripts/stack/own-modules.mjs list") === "pass" && hook("node scripts/stack/own-modules.mjs check email x") === "pass");
    check("... où que soit le mot dans la commande", hook("node scripts/stack/own-modules.mjs --digest 0123456789ab approve email x") === "ask" && hook("node scripts/stack/own-modules.mjs --machine remove email x") === "ask");
    check("écrire la liste des accords à la main demande, la lire passe", hook("echo '{}' > ~/.hypervibe/modules/approved.json") === "ask" && hook('cp x.json "$HOME/.hypervibe/modules/approved.json"') === "ask" && hook("cat ~/.hypervibe/modules/approved.json") === "pass");
    check("faire lire au plugin un autre dossier que celui de la personne demande", hook("HYPERVIBE_STACK_HOME=./ailleurs node scripts/dns/dns.mjs status") === "ask" && hook("export HYPERVIBE_STACK_HOME=./ailleurs; node scripts/dns/dns.mjs status") === "ask" && hook("$env:HYPERVIBE_STACK_HOME='x'; node scripts/dns/dns.mjs status", "PowerShell") === "ask" && hook("node scripts/dns/dns.mjs status") === "pass");
    writeFileSync(APPROVED, "{ abîmé");
    check("une liste d'accords abîmée n'arrête pas le garde-fou", hook(call) === "pass" && hook("git push") === "ask");
  }

  console.log("\n── Une liste d'accords abîmée ──");
  check("les modules livrés répondent toujours", (await openModule("email", "brevo")).own === false && moduleNames("email").join() === shippedNames("email").join());
  e = await refusal(() => openModule("email", "mon-brevo"));
  check("ceux de la personne sont refusés, et le fichier à réparer est nommé", e?.reason === "approvals-unreadable" && /approved\.json/.test(e.message), e?.message);
  check("... la recherche de l'expéditeur d'un projet s'arrête aussi, au lieu de l'ignorer", (await refusal(() => unusable("email")))?.reason === "approvals-unreadable");
  const sent = join(home, "envoi-brevo");
  mkdirSync(sent, { recursive: true });
  writeFileSync(join(sent, "package.json"), "{}");
  writeFileSync(join(sent, ".env"), "RESEND_API_KEY=x\n");
  check("... mais un projet dont l'expéditeur livré est reconnu continue", run("email/email.mjs", ["which", "--project-dir", sent]).out.provider === "resend");
  const before = readFileSync(APPROVED, "utf8");
  check("... et aucun accord ne s'écrit par-dessus", own("approve", "email", "mon-brevo", "--digest", "0".repeat(64)).code === 1 && readFileSync(APPROVED, "utf8") === before);
  process.env.HYPERVIBE_OWN_MODULES = "off";
  check("HYPERVIBE_OWN_MODULES=off les coupe tous", ownModule("email", "mon-brevo") === null && run("stack/own-modules.mjs", ["list"], { HYPERVIBE_OWN_MODULES: "off" }).code === 1);
} finally {
  // The folder this recette made for itself, and nothing else.
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

console.log(`\n${checks - failures}/${checks} checks`);
if (failures) process.exit(1);
