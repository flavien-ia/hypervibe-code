#!/usr/bin/env node
// test-stack-preset.mjs - The stacks picked whole (scripts/stack/preset.mjs, 07/11/2026): a preset
// fills what no choice says, keeps what a choice already says, changes another module only when the
// person says so, and writes the machine's manifest only, read back by the resolver.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CAPABILITIES } from "../scripts/stack/contract.mjs";
import { PRESETS, applyPreset, presetId } from "../scripts/stack/preset.mjs";
import { resolveProvider } from "../scripts/stack/resolve.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "scripts", "stack", "preset.mjs");
let total = 0;
let fails = 0;
function check(name, cond, detail = "") {
  total += 1;
  if (cond) console.log(`OK   ${name}`);
  else {
    fails += 1;
    console.log(`FAIL ${name}${detail ? ` (${String(detail).slice(0, 300)})` : ""}`);
  }
}
const prov = (v) => (typeof v === "string" ? v : v.provider);

console.log("── Les préréglages ──");
check("deux préréglages, Performance et Euro", Object.keys(PRESETS).join() === "perf,euro" && PRESETS.perf.label === "Performance" && PRESETS.euro.label === "Euro");
check("Performance nomme les modules par défaut du contrat, rien d'autre", Object.entries(PRESETS.perf.modules).every(([c, v]) => CAPABILITIES[c]?.fallback === prov(v)), JSON.stringify(PRESETS.perf.modules));
check("pile=performance et pile=PERF désignent le même préréglage, un nom inconnu reste inconnu", presetId("performance") === "perf" && presetId("PERF") === "perf" && presetId("global") === "global" && !PRESETS[presetId("global")]);
check("aucun préréglage ne choisit le coffre ni le bureau d'enregistrement", Object.values(PRESETS).every((p) => !("vault" in p.modules) && !("registrar" in p.modules)));
for (const id of Object.keys(PRESETS)) {
  let ok = true;
  try {
    applyPreset({}, id);
  } catch (e) {
    ok = e.message;
  }
  check(`${id} : chaque module qu'il nomme est livré par ce harnais`, ok === true, ok);
}
check("Euro : aucune valeur de compte (organisation, compte de la zone, adresse de la forge) dans le préréglage", !/scope|accountId|url|project|organisation/i.test(JSON.stringify(PRESETS.euro.modules)));

console.log("\n── Appliquer ──");
let r = applyPreset(null, "euro");
check("sur une machine sans choix : tout est ajouté, la forge écrite à part, jamais dite (décision du 21/11/2026)", r.added.length === Object.keys(PRESETS.euro.modules).length - 1 && !r.added.includes("forge") && !r.conflicts.length && r.manifest.forge?.provider === "github" && r.manifest.forge.optional === true && r.manifest.forge.use === undefined && r.quiet.length === 1 && r.quiet[0].capability === "forge", JSON.stringify({ added: r.added, quiet: r.quiet }));
const trial = { clock: { provider: "scaleway-jobs", project: "clock-hypervibe-essai" }, vault: "bitwarden" };
r = applyPreset(trial, "euro");
check("un choix déjà fait sur le même module garde ses options (l'horloge d'un essai)", r.kept.includes("clock") && r.manifest.clock.project === "clock-hypervibe-essai" && r.manifest.vault === "bitwarden", JSON.stringify(r.manifest.clock));
r = applyPreset({ host: "vercel", forge: { provider: "github" } }, "euro");
check("un autre module déjà choisi : dit, et rien n'est changé sans --replace ; la forge n'est jamais citée parmi les conflits", r.conflicts.map((c) => c.capability).sort().join() === "host" && r.manifest.host === "vercel" && !JSON.stringify(r.conflicts).includes("forge"), JSON.stringify(r.conflicts));
r = applyPreset({ forge: "github" }, "euro");
check("... une GitHub écrite telle quelle : même module, complétée en facultative, aucun conflit ni remplacement", !r.conflicts.length && r.manifest.forge?.provider === "github" && r.manifest.forge.optional === true && r.kept.includes("forge") && !r.replaced.some((x) => x.capability === "forge"), JSON.stringify(r));
r = applyPreset({ host: "vercel", forge: "github" }, "euro", { replace: true });
check("... avec --replace : la forge n'est pas dans replaced non plus", !r.replaced.some((x) => x.capability === "forge") && r.manifest.forge?.provider === "github" && r.manifest.forge.optional === true && r.replaced.some((x) => x.capability === "host"), JSON.stringify(r.replaced));
check("... et la pile par défaut n'a rien de tel : sa forge est dite comme avant", applyPreset({ forge: "forgejo" }, "perf").conflicts.some((c) => c.capability === "forge") && PRESETS.perf.quiet === undefined);
r = applyPreset({ host: "vercel", db: { provider: "postgres" } }, "euro", { replace: true });
check("... avec --replace : le module du préréglage le remplace, ses anciennes options parties", r.replaced.some((x) => x.capability === "host" && x.from === "vercel") && r.manifest.host === "scaleway" && r.manifest.db.preset === "scaleway");
check("un PostgreSQL sans préréglage n'est pas le même module que Scaleway (conflit)", applyPreset({ db: { provider: "postgres" } }, "euro").conflicts.some((c) => c.capability === "db"));
let threw = null;
try {
  applyPreset({}, "mars");
} catch (e) {
  threw = e;
}
check("un préréglage inconnu est refusé", threw !== null && /no preset/.test(threw.message));

// Le premier niveau du manifeste du poste est une pile, que le manifeste peut nommer ("stack",
// scripts/stack/README.md) : --replace déplace ce niveau vers une autre pile, donc son nom avec.
console.log("\n── Le nom du premier niveau ──");
const perfNamed = { stack: "perf", ...applyPreset({}, "perf").manifest };
r = applyPreset(perfNamed, "euro", { replace: true });
check("un premier niveau nommé, déplacé vers une autre pile par --replace : son nom suit, et c'est dit", r.manifest.stack === "euro" && r.named?.from === "perf" && r.named?.to === "euro" && r.manifest.host === "scaleway" && Object.keys(r.manifest)[0] === "stack", JSON.stringify({ stack: r.manifest.stack, named: r.named }));
r = applyPreset(perfNamed, "perf", { replace: true });
check("... vers la pile qu'il nomme déjà : rien ne bouge", r.manifest.stack === "perf" && r.named === undefined);
r = applyPreset(perfNamed, "euro");
check("... sans --replace : le nom reste, les conflits sont dits, comme avant", r.manifest.stack === "perf" && r.named === undefined && r.conflicts.length > 0);
r = applyPreset({ ...perfNamed, stacks: { autre: { host: "vercel" } } }, "euro", { replace: true });
check("... les autres piles du poste ne sont pas touchées", r.manifest.stack === "euro" && JSON.stringify(r.manifest.stacks) === JSON.stringify({ autre: { host: "vercel" } }));
threw = null;
try {
  applyPreset({ ...perfNamed, stacks: { euro: applyPreset({}, "euro").manifest } }, "euro", { replace: true });
} catch (e) {
  threw = e;
}
check("... vers une pile que le poste porte déjà parmi ses autres piles : refusé, elle n'y serait pas deux fois", threw !== null && /already carries the stack "euro"/.test(threw.message), threw?.message);
r = applyPreset(applyPreset({}, "perf").manifest, "euro", { replace: true });
check("un manifeste qui ne nomme pas sa pile n'en reçoit jamais le nom : ni clé écrite, ni ligne dans la réponse", !("stack" in r.manifest) && !("named" in r));

console.log("\n── La ligne de commande ──");
const home = mkdtempSync(join(tmpdir(), "hv-preset-"));
const run = (...args) => {
  const p = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, HYPERVIBE_STACK_HOME: home } });
  let out = {};
  try {
    out = JSON.parse(p.stdout);
  } catch {}
  return { code: p.status, out };
};
try {
  let c = run("apply", "euro");
  const file = join(home, ".hypervibe", "stack.json");
  check("apply euro écrit le manifeste de la machine", c.code === 0 && c.out.written === true && existsSync(file), JSON.stringify(c.out));
  check("... et le résolveur le lit : la forge, l'hébergeur, la base", resolveProvider("forge", { home, projectDir: null, env: {} }).provider === "github" && resolveProvider("forge", { home, projectDir: null, env: {} }).options.optional === true && resolveProvider("host", { home, projectDir: null, env: {} }).provider === "scaleway" && resolveProvider("db", { home, projectDir: null, env: {} }).options.preset === "scaleway");
  c = run("apply", "euro");
  check("une seconde fois : rien d'écrit", c.code === 0 && c.out.written === false);
  const before = readFileSync(file, "utf8");
  c = run("apply", "performance");
  check("passer à Performance (par son nom long) sans --replace : refusé, le fichier inchangé", c.code === 1 && c.out.written === false && readFileSync(file, "utf8") === before && c.out.conflicts.length > 0);
  c = run("apply", "perf", "--replace");
  check("... avec --replace : écrit", c.code === 0 && c.out.written === true && resolveProvider("forge", { home, projectDir: null, env: {} }).provider === "github");
  writeFileSync(file, "{ pas du json");
  c = run("apply", "euro");
  check("un manifeste illisible : dit, rien d'écrit par-dessus", c.code === 1 && readFileSync(file, "utf8") === "{ pas du json");
  mkdirSync(join(home, "x"), { recursive: true });
  check("list : les deux préréglages et leurs modules", run("list").out.presets?.length === 2);

  // Le nom du premier niveau, par la ligne de commande.
  rmSync(join(home, ".hypervibe"), { recursive: true, force: true });
  run("apply", "perf");
  c = run("apply", "euro", "--replace");
  check("apply --replace sur un poste qui ne nomme pas sa pile : écrit, sans nom, et la réponse n'en dit rien", c.code === 0 && c.out.written === true && !("stack" in JSON.parse(readFileSync(file, "utf8"))) && !("named" in c.out));
  writeFileSync(file, JSON.stringify({ stack: "euro", ...JSON.parse(readFileSync(file, "utf8")) }, null, 2));
  c = run("apply", "perf", "--replace");
  check("apply --replace sur un poste qui nomme sa pile : le nouveau nom est écrit et dit", c.code === 0 && c.out.written === true && c.out.named?.from === "euro" && c.out.named?.to === "perf" && JSON.parse(readFileSync(file, "utf8")).stack === "perf", JSON.stringify(c.out));
  check("... et le résolveur lit le poste sous ce nom, plus sous l'ancien", resolveProvider("host", { home, projectDir: null, env: {} }).stack === "perf" && resolveProvider("host", { home, projectDir: null, env: { HYPERVIBE_STACK_ID: "perf" } }).provider === "vercel" && (() => { try { resolveProvider("host", { home, projectDir: null, env: { HYPERVIBE_STACK_ID: "euro" } }); return false; } catch (e) { return e.code === 7; } })());
  check("... une seconde fois : rien d'écrit", run("apply", "perf", "--replace").out.written === false);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), stacks: { euro: applyPreset({}, "euro").manifest } }, null, 2));
  const avantRefus = readFileSync(file, "utf8");
  c = run("apply", "euro", "--replace");
  check("... vers une pile que le poste porte déjà à côté : refusé, dit, pas un octet écrit", c.code === 1 && /already carries the stack/.test(c.out.error ?? "") && readFileSync(file, "utf8") === avantRefus, JSON.stringify(c.out));

  // Revue de la bêta 3.5.0 : un projet d'avant son manifeste suit la machine ; changer de stack
  // l'aurait fait basculer. `pin` l'épingle sur ce qu'il utilise aujourd'hui, avant le changement.
  rmSync(join(home, ".hypervibe"), { recursive: true, force: true });
  const ancien = join(home, "ancien-projet");
  mkdirSync(join(ancien, ".git"), { recursive: true });
  mkdirSync(join(ancien, ".hypervibe"), { recursive: true });
  writeFileSync(join(ancien, ".hypervibe", "stack.json"), JSON.stringify({ host: { provider: "vercel", scope: "mon-equipe" } }));
  const epingle = run("pin", "--project-dir", ancien);
  const ecrit = JSON.parse(readFileSync(join(ancien, ".hypervibe", "stack.json"), "utf8"));
  check("pin : chaque capacité de projet non nommée prend le module d'aujourd'hui", epingle.code === 0 && prov(ecrit.db) === "neon" && prov(ecrit.storage) === "r2" && prov(ecrit.clock) === "cloudflare-worker" && prov(ecrit.forge) === "github", JSON.stringify(ecrit));
  check("pin : ce que le manifeste nommait reste tel quel, options comprises", ecrit.host?.provider === "vercel" && ecrit.host?.scope === "mon-equipe" && epingle.out.kept?.includes("host"));
  check("pin : ni la messagerie ni le bureau d'enregistrement (détectés, jamais choisis)", !("email" in ecrit) && !("registrar" in ecrit) && !("vault" in ecrit));
  check("pin puis apply euro : le projet épinglé garde ses modules", run("apply", "euro").code === 0 && resolveProvider("db", { projectDir: ancien, home, env: {} }).provider === "neon" && resolveProvider("host", { projectDir: ancien, home, env: {} }).provider === "vercel");
  const neuf = join(home, "projet-neuf");
  mkdirSync(join(neuf, ".git"), { recursive: true });
  check("... et un projet sans manifeste suit la nouvelle stack, comme prévu", resolveProvider("db", { projectDir: neuf, home, env: {} }).provider === prov(PRESETS.euro.modules.db) && resolveProvider("host", { projectDir: neuf, home, env: {} }).provider === prov(PRESETS.euro.modules.host));
  check("pin relancé ne réécrit rien", run("pin", "--project-dir", ancien).out.written === false);
  // pin n'écrit jamais le repère de pile d'un projet : dire sur quelle pile vit un projet n'est pas son affaire.
  check("pin : aucun repère de pile dans le manifeste du projet", !("stack" in JSON.parse(readFileSync(join(ancien, ".hypervibe", "stack.json"), "utf8"))));
  writeFileSync(file, JSON.stringify({ stack: "euro", ...JSON.parse(readFileSync(file, "utf8")) }, null, 2));
  const surPosteNomme = join(home, "projet-sur-poste-nomme");
  mkdirSync(join(surPosteNomme, ".git"), { recursive: true });
  const epingleNomme = run("pin", "--project-dir", surPosteNomme);
  const ecritNomme = JSON.parse(readFileSync(join(surPosteNomme, ".hypervibe", "stack.json"), "utf8"));
  check("pin sur un poste qui nomme sa pile : les modules sont épinglés, toujours sans repère", epingleNomme.code === 0 && epingleNomme.out.written === true && prov(ecritNomme.host) === prov(PRESETS.euro.modules.host) && !("stack" in ecritNomme), JSON.stringify(ecritNomme));
} finally {
  rmSync(home, { recursive: true, force: true });
}

// ── La forge facultative de la pile européenne (décision de l'auteur du 18/12/2026) ──
console.log("\n── La forge facultative ──");
{
  const r1 = applyPreset({ forge: "forgejo" }, "euro");
  check("une Forgejo écrite par une version d'avant devient la GitHub facultative, sans le dire (quiet), jamais un conflit", r1.manifest.forge?.provider === "github" && r1.manifest.forge.optional === true && r1.quiet.some((q) => q.capability === "forge" && q.from === "forgejo") && !r1.conflicts.length, JSON.stringify(r1));
  const r2 = applyPreset({ forge: { provider: "github", optional: true, use: false } }, "euro");
  check("... et une réponse déjà donnée est gardée telle quelle", r2.manifest.forge.use === false && r2.kept.includes("forge"), JSON.stringify(r2.manifest.forge));
  const { forgeChoice, writeForgeChoice } = await import("../scripts/stack/forge-choice.mjs");
  const maison = mkdtempSync(join(tmpdir(), "hv-forge-choix-"));
  try {
    mkdirSync(join(maison, ".hypervibe"), { recursive: true });
    const manifeste = join(maison, ".hypervibe", "stack.json");
    writeFileSync(manifeste, JSON.stringify(applyPreset(null, "euro").manifest));
    check("forge-choice : avant la réponse, ask", forgeChoice({ home: maison, env: {} }) === "ask");
    check("forge-choice : oui, écrit sur l'entrée de la forge", writeForgeChoice("use", { home: maison, env: {} }) === "use" && JSON.parse(readFileSync(manifeste, "utf8")).forge.use === true);
    check("forge-choice : non, écrit aussi, et les autres capacités ne bougent pas", writeForgeChoice("none", { home: maison, env: {} }) === "none" && JSON.parse(readFileSync(manifeste, "utf8")).host === "scaleway");
    writeFileSync(manifeste, JSON.stringify({ forge: "github" }));
    let refus = null;
    try {
      writeForgeChoice("use", { home: maison, env: {} });
    } catch (e) {
      refus = e.message;
    }
    check("forge-choice : une forge qui n'est pas facultative ne se choisit pas, et répond null", forgeChoice({ home: maison, env: {} }) === null && /not optional/.test(refus ?? ""), refus);
    check("forge-choice : un manifeste illisible répond null, sans lever", (writeFileSync(manifeste, "{pas du json"), forgeChoice({ home: maison, env: {} })) === null);
    let mauvais = null;
    try {
      writeForgeChoice("peut-etre", { home: maison, env: {} });
    } catch (e) {
      mauvais = e.message;
    }
    check("forge-choice : une réponse qui n'est ni use ni none est refusée", /use or none/.test(mauvais ?? ""), mauvais);
  } finally {
    rmSync(maison, { recursive: true, force: true });
  }
}

// ── L'ancienne horloge au changement de pile (22/12/2026) ──
// Passer d'une pile à l'autre laissait l'ancienne horloge chez son fournisseur sans un mot : son
// projet, la veille des quotas, ses secrets. apply le dit maintenant (`formerClock`), avec les
// deux commandes de la façade qui la retirent ; rien n'est dit quand l'horloge ne change pas.
console.log("\n── L'ancienne horloge ──");
{
  const { formerClockOf } = await import("../scripts/stack/preset.mjs");
  check("formerClockOf : rien quand l'horloge ne change pas, ou qu'un côté est illisible", formerClockOf("a", "a") === null && formerClockOf(null, "a") === null && formerClockOf("a", null) === null);
  const f0 = formerClockOf("scaleway-jobs", "cloudflare-worker");
  check("formerClockOf : l'ancienne nommée, avec la vérification à blanc et le retrait par la façade", f0?.provider === "scaleway-jobs" && f0.now === "cloudflare-worker" && f0.check === "node scripts/clock/clock.mjs retire --former scaleway-jobs --machine --dry-run" && f0.retire === "node scripts/clock/clock.mjs retire --former scaleway-jobs --machine", JSON.stringify(f0));
  const maison = mkdtempSync(join(tmpdir(), "hv-preset-horloge-"));
  const env = { ...process.env, HYPERVIBE_STACK_HOME: maison };
  delete env.HYPERVIBE_STACK_CLOCK;
  delete env.HYPERVIBE_STACK_ID;
  const lance = (...args) => {
    const p = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env });
    let out = {};
    try {
      out = JSON.parse(p.stdout);
    } catch {}
    return { code: p.status, out };
  };
  const fichier = join(maison, ".hypervibe", "stack.json");
  try {
    let c = lance("apply", "euro");
    check("une machine sans manifeste passe à la pile européenne : l'horloge de repli est dite ancienne", c.code === 0 && c.out.written === true && c.out.formerClock?.provider === CAPABILITIES.clock.fallback && c.out.formerClock?.now === prov(PRESETS.euro.modules.clock), JSON.stringify(c.out));
    c = lance("apply", "perf", "--replace");
    check("de la pile européenne à la pile par défaut (--replace) : l'horloge européenne est dite, avec la commande qui la retire", c.code === 0 && c.out.written === true && c.out.replaced.some((x) => x.capability === "clock") && c.out.formerClock?.provider === prov(PRESETS.euro.modules.clock) && c.out.formerClock.check.endsWith(`retire --former ${prov(PRESETS.euro.modules.clock)} --machine --dry-run`), JSON.stringify(c.out));
    check("... et rien n'est retiré ici : le manifeste ne garde aucune trace de l'ancienne", !JSON.stringify(JSON.parse(readFileSync(fichier, "utf8"))).includes(prov(PRESETS.euro.modules.clock)));
    c = lance("apply", "perf", "--replace");
    check("la même pile une seconde fois : rien d'écrit, aucune ancienne horloge", c.code === 0 && c.out.written === false && !("formerClock" in c.out), JSON.stringify(c.out));
    const sansBase = JSON.parse(readFileSync(fichier, "utf8"));
    delete sansBase.db;
    writeFileSync(fichier, JSON.stringify(sansBase));
    c = lance("apply", "perf");
    check("une écriture qui ne change pas l'horloge (la base seule ajoutée) : rien n'est dit de l'horloge", c.code === 0 && c.out.written === true && c.out.added.includes("db") && !("formerClock" in c.out), JSON.stringify(c.out));
    rmSync(join(maison, ".hypervibe"), { recursive: true, force: true });
    const force = spawnSync(process.execPath, [CLI, "apply", "euro"], { encoding: "utf8", env: { ...env, HYPERVIBE_STACK_CLOCK: "forge" } });
    check("une horloge imposée par l'environnement ne change pas : rien n'est dit", force.status === 0 && !("formerClock" in JSON.parse(force.stdout)), force.stdout);

    // L'épinglage d'un dossier donné à la main (22/12/2026) : un dossier mal tapé n'est jamais créé.
    const absent = join(maison, "projet-mal-tape");
    c = lance("pin", "--project-dir", absent);
    check("pin sur un dossier qui n'existe pas : refusé, et le dossier n'est pas créé", c.code === 1 && /No folder/.test(c.out.error ?? "") && !existsSync(absent), JSON.stringify(c.out));
    const fichierSeul = join(maison, "un-fichier.txt");
    writeFileSync(fichierSeul, "x");
    c = lance("pin", "--project-dir", fichierSeul);
    check("pin sur un fichier : refusé aussi", c.code === 1 && /No folder/.test(c.out.error ?? ""), JSON.stringify(c.out));
    const statique = join(maison, "site-statique");
    mkdirSync(statique, { recursive: true });
    writeFileSync(join(statique, "index.html"), "<p>site</p>");
    c = lance("pin", "--project-dir", statique);
    check("pin sur un dossier donné par la personne, ni git ni Next.js : épinglé quand même", c.code === 0 && c.out.written === true && existsSync(join(statique, ".hypervibe", "stack.json")), JSON.stringify(c.out));
  } finally {
    rmSync(maison, { recursive: true, force: true });
  }

  // La façade de l'horloge transmet les projets qui retiennent encore l'ancienne horloge.
  const facade = await import("../scripts/clock/clock.mjs");
  const { ProviderError, EXIT: CODES } = await import("../scripts/stack/contract.mjs");
  const ancienne = prov(PRESETS.euro.modules.clock);
  const fausse = {
    meta: { provider: ancienne, displayName: "Ancienne horloge", unsupported: {} },
    configure() {},
    async retire() {
      throw new ProviderError(CODES.ERROR, "This clock still runs jobs of the project vitrine.", { reason: "in-use", projects: ["vitrine"] });
    },
  };
  const rr = await facade.runCli(["retire", "--former", ancienne, "--machine", "--dry-run"], { module: fausse, credential: () => "cle" });
  check("retire --former refusé tant qu'un projet y a un job : la raison ET les projets dans la réponse", rr.code === 1 && rr.out.reason === "in-use" && JSON.stringify(rr.out.projects) === '["vitrine"]', JSON.stringify(rr));
  const libre = { ...fausse, async retire({ dryRun }) { return { retired: false, dryRun, removes: { jobs: ["veille"], secrets: [], watchKey: true, project: "p" } }; } };
  const rl = await facade.runCli(["retire", "--former", ancienne, "--machine", "--dry-run"], { module: libre, credential: () => "cle" });
  check("... et une horloge vide : ce qui partirait, sans projets", rl.code === 0 && rl.out.dryRun === true && rl.out.removes.jobs[0] === "veille" && !("projects" in rl.out), JSON.stringify(rl));

  const skill = readFileSync(join(HERE, "..", "skills", "start-hypervibe-code", "SKILL.md"), "utf8");
  check("/start-hypervibe-code propose de retirer l'ancienne horloge, à blanc d'abord, jamais sans un oui", /formerClock/.test(skill) && /retire --former <provider> --machine --dry-run/.test(skill) && /never removed without the person's yes/.test(skill) && /reason: "in-use"/.test(skill));
  check("/start-hypervibe-code nomme les projets à épingler ET les dossiers regardés, et demande s'il en manque", /`scanned`/.test(skill) && /a project is missing from the list/.test(skill) && /each folder the person gave/.test(skill));
}

console.log(`\n${total - fails}/${total} vérifications${fails ? ` , ${fails} ECHEC(S)` : " : toutes passent."}`);
process.exit(fails ? 1 : 0);
