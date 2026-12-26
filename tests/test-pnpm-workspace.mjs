#!/usr/bin/env node
/**
 * Recette : les planchers de sécurité de pnpm-workspace.yaml survivent au
 * /bootstrap, et ne vont jamais dans package.json.
 *
 * Vérifié le 2026-09-10 : un override posé dans le champ `pnpm` du
 * package.json est ignoré par pnpm 11 (celui de la machine) mais lu par
 * pnpm 10 (celui de Vercel), et le déploiement s'arrête sur
 * ERR_PNPM_LOCKFILE_CONFIG_MISMATCH. Dans pnpm-workspace.yaml, les deux
 * s'accordent. Encore faut-il que l'étape shadcn, qui réécrit ce fichier, ne
 * l'efface pas au passage.
 *
 * Aucun accès réseau : fichiers temporaires et lecture des sources.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { NPMRC_PUBLIC_HOIST, PNPM_ALLOW_BUILDS, PNPM_OVERRIDES, PNPM_PUBLIC_HOIST, addLines, missingLines, pnpmReadsHoist, readWorkspaceList, setWorkspaceBlock } from "../scripts/_pnpm-workspace.mjs";

const RACINE = join(dirname(fileURLToPath(import.meta.url)), "..");

let echecs = 0;
let total = 0;
const verifier = (nom, condition, detail = "") => {
  total += 1;
  if (condition) console.log(`  ok   ${nom}`);
  else {
    echecs += 1;
    console.log(`  ECHEC ${nom}${detail ? ` : ${detail}` : ""}`);
  }
};

const dossier = mkdtempSync(join(tmpdir(), "hv-ws-"));
const ws = join(dossier, "pnpm-workspace.yaml");
try {
  console.log("\nÉcriture d'un bloc");
  const cree = setWorkspaceBlock(ws, "overrides", { postcss: "^8.5.23" });
  verifier("fichier absent : le bloc overrides est créé", cree && readFileSync(ws, "utf8") === 'overrides:\n  postcss: "^8.5.23"\n');
  verifier("même contenu : rien n'est réécrit", setWorkspaceBlock(ws, "overrides", { postcss: "^8.5.23" }) === false);

  console.log("\nCohabitation avec allowBuilds (étape shadcn)");
  setWorkspaceBlock(ws, "allowBuilds", { msw: true, "@tailwindcss/oxide": true });
  const lesDeux = readFileSync(ws, "utf8");
  verifier("overrides conservé après l'écriture d'allowBuilds", /^overrides:\n {2}postcss: "\^8\.5\.23"$/m.test(lesDeux), lesDeux);
  verifier("les noms à barre oblique sont entre guillemets", lesDeux.includes('  "@tailwindcss/oxide": true'));
  setWorkspaceBlock(ws, "allowBuilds", { sharp: true });
  const remplace = readFileSync(ws, "utf8");
  verifier(
    "allowBuilds remplacé en entier, sans doublon",
    (remplace.match(/^allowBuilds:/gm) || []).length === 1 && !remplace.includes("msw") && remplace.includes("  sharp: true"),
    remplace,
  );
  verifier("overrides toujours là", remplace.includes('  postcss: "^8.5.23"'));

  console.log("\nFichier déjà écrit par pnpm (fins de ligne Windows, commentaire, autre bloc)");
  writeFileSync(ws, "# écrit par pnpm\r\nallowBuilds:\r\n  esbuild: set this to true or false\r\n\r\npackages:\r\n  - apps/*\r\n");
  setWorkspaceBlock(ws, "overrides", PNPM_OVERRIDES);
  const existant = readFileSync(ws, "utf8");
  verifier(
    "commentaire et autres blocs conservés",
    existant.includes("# écrit par pnpm") && existant.includes("  esbuild: set this to true or false") && existant.includes("  - apps/*"),
    existant,
  );
  verifier("overrides ajouté", existant.includes(`overrides:\n  postcss: "${PNPM_OVERRIDES.postcss}"`));

  console.log("\nUn bloc en liste (publicHoistPattern, 3.4.5)");
  verifier("absent : la lecture dit null, jamais une liste vide", readWorkspaceList(ws, "publicHoistPattern") === null);
  setWorkspaceBlock(ws, "publicHoistPattern", PNPM_PUBLIC_HOIST);
  const liste = readFileSync(ws, "utf8");
  verifier("écrit en liste, chaque motif entre guillemets", liste.includes('publicHoistPattern:\n  - "*eslint*"\n  - "*prettier*"'), liste);
  verifier("relu tel qu'écrit", JSON.stringify(readWorkspaceList(ws, "publicHoistPattern")) === JSON.stringify(PNPM_PUBLIC_HOIST));
  verifier("les autres blocs sont gardés", liste.includes(`overrides:\n  postcss: "${PNPM_OVERRIDES.postcss}"`) && liste.includes("  - apps/*"), liste);
  verifier("même liste : rien n'est réécrit", setWorkspaceBlock(ws, "publicHoistPattern", PNPM_PUBLIC_HOIST) === false);
  verifier("la liste d'un autre bloc se lit aussi (packages)", JSON.stringify(readWorkspaceList(ws, "packages")) === JSON.stringify(["apps/*"]));

  console.log("\nLes mêmes motifs dans .npmrc, pour un ancien pnpm 10 (3.4.6)");
  verifier("deux lignes, au format de .npmrc", JSON.stringify(NPMRC_PUBLIC_HOIST) === JSON.stringify(["public-hoist-pattern[]=*eslint*", "public-hoist-pattern[]=*prettier*"]));
  const rc = join(dossier, ".npmrc");
  verifier("absent : toutes les lignes manquent", missingLines(rc, NPMRC_PUBLIC_HOIST).length === 2);
  writeFileSync(rc, "# commentaire\r\nstrict-dep-builds=false");
  verifier("ajoutées à la fin, sans fin de ligne finale au départ", addLines(rc, NPMRC_PUBLIC_HOIST) === true);
  verifier("... les autres lignes et les fins de ligne du fichier gardées", readFileSync(rc, "utf8") === "# commentaire\r\nstrict-dep-builds=false\r\npublic-hoist-pattern[]=*eslint*\r\npublic-hoist-pattern[]=*prettier*\r\n", JSON.stringify(readFileSync(rc, "utf8")));
  verifier("déjà là : rien n'est réécrit", addLines(rc, NPMRC_PUBLIC_HOIST) === false && missingLines(rc, NPMRC_PUBLIC_HOIST).length === 0);

  console.log("\npnpm, interrogé dans le projet (réponses relevées le 06/10/2026)");
  const repond = (stdout, status = 0) => ({ ask: () => ({ status, stdout }) });
  verifier("pnpm 10.4.1 ou 10.5.2, bloc seul : « undefined », il ne le lit pas", pnpmReadsHoist(dossier, repond("undefined\n")) === false);
  verifier("pnpm 10.4.1 avec .npmrc : la liste séparée par des virgules", pnpmReadsHoist(dossier, repond("*eslint*,*prettier*\n")) === true);
  verifier("pnpm 10.28.0 : un avertissement, puis la liste", pnpmReadsHoist(dossier, repond("WARN  `pnpm config get` would display an array as comma-separated list due to legacy implementation, use `--json` to print them as json\n*eslint*,*prettier*\n")) === true);
  verifier("pnpm 11.1.1 : la liste en JSON", pnpmReadsHoist(dossier, repond('[\n  "*eslint*",\n  "*prettier*"\n]\n')) === true);
  verifier("un seul des deux motifs : pas lu", pnpmReadsHoist(dossier, repond("*eslint*\n")) === false);
  verifier("pnpm introuvable ou en échec : on ne sait pas (null), jamais « lu »", pnpmReadsHoist(dossier, repond("", 1)) === null);
} finally {
  rmSync(dossier, { recursive: true, force: true });
}

console.log("\nLe plancher postcss");
const plancher = /^[\^~]?(\d+)\.(\d+)\.(\d+)$/.exec(PNPM_OVERRIDES.postcss ?? "");
const auMoins = (v, [a, b, c]) => v[0] > a || (v[0] === a && (v[1] > b || (v[1] === b && v[2] >= c)));
verifier(
  "PNPM_OVERRIDES.postcss vaut au moins 8.5.23 (dernier avis corrigé)",
  plancher && auMoins(plancher.slice(1).map(Number), [8, 5, 23]),
  PNPM_OVERRIDES.postcss,
);

console.log("\nbootstrap-init.mjs");
const boot = readFileSync(join(RACINE, "scripts", "bootstrap-init.mjs"), "utf8");
const iOverrides = boot.indexOf('setWorkspaceBlock(join(PROJECT_DIR, "pnpm-workspace.yaml"), "overrides", PNPM_OVERRIDES)');
const iInstall = boot.indexOf("run(`pnpm install");
verifier("les overrides sont posés avant le premier pnpm install", iOverrides > 0 && iInstall > 0 && iOverrides < iInstall);
verifier(
  "l'étape shadcn ne réécrit plus que son bloc allowBuilds",
  !/writeFileSync\(wsPath, newWs\)/.test(boot) && /setWorkspaceBlock\(wsPath, "allowBuilds"/.test(boot),
);
verifier("aucun override dans package.json", !/pkg\.pnpm\.overrides/.test(boot));
const iHoist = boot.indexOf('setWorkspaceBlock(join(PROJECT_DIR, "pnpm-workspace.yaml"), "publicHoistPattern", PNPM_PUBLIC_HOIST)');
verifier("les greffons d'ESLint remontent à la racine : le bloc est posé avant le premier pnpm install", iHoist > 0 && iHoist < iInstall);
verifier("... et il porte *eslint* et *prettier* (ce que pnpm 9 faisait seul)", PNPM_PUBLIC_HOIST.includes("*eslint*") && PNPM_PUBLIC_HOIST.includes("*prettier*"));
const iAsk = boot.indexOf("const npmrcHoist = pnpmReadsHoist(PROJECT_DIR) !== true;");
const iRcBefore = boot.indexOf('if (npmrcHoist) addLines(join(PROJECT_DIR, ".npmrc"), NPMRC_PUBLIC_HOIST);');
verifier("pnpm interrogé dans le projet après le bloc, et .npmrc complété avant le premier pnpm install là où il ne le lit pas (3.4.6)", iHoist < iAsk && iAsk < iRcBefore && iRcBefore > 0 && iRcBefore < iInstall);
const iWriter = boot.indexOf("writeFileSync(\n    npmrcPath,");
const iRcAfter = boot.indexOf("if (npmrcHoist) addLines(npmrcPath, NPMRC_PUBLIC_HOIST);");
verifier("... et remis après l'écriture de .npmrc qui suit l'installation, qui remplace le fichier", iWriter > iInstall && iRcAfter > iWriter);

// Bêta 3.5.0 (13/11/2026).
console.log("\nCe que /bootstrap écrit dans package.json (pnpm 11 ne lit plus son champ pnpm)");
verifier("plus aucune liste onlyBuiltDependencies écrite dans package.json (pnpm 11 l'ignore et avertit à chaque installation)", !/pkg\.pnpm\.onlyBuiltDependencies\s*=/.test(boot) && !/pkg\.pnpm \?\?= \{\}/.test(boot));
verifier("... celle que l'échafaudage y poserait est retirée, et le champ pnpm vide avec elle", /delete pkg\.pnpm\.onlyBuiltDependencies;/.test(boot) && /if \(Object\.keys\(pkg\.pnpm\)\.length === 0\) delete pkg\.pnpm;/.test(boot));
const iAllow = boot.indexOf('setWorkspaceBlock(join(PROJECT_DIR, "pnpm-workspace.yaml"), "allowBuilds", Object.fromEntries(PNPM_ALLOW_BUILDS.map((p) => [p, true])));');
verifier("les scripts d'installation autorisés vont dans pnpm-workspace.yaml (allowBuilds), avant le premier pnpm install", iAllow > 0 && iAllow < iInstall);
verifier("... avec onlyBuiltDependencies dans ce même fichier pour un pnpm plus ancien que 11 seulement", /if \(!PNPM_BUILD_FLAGS\) setWorkspaceBlock\(join\(PROJECT_DIR, "pnpm-workspace\.yaml"\), "onlyBuiltDependencies", PNPM_ALLOW_BUILDS\);/.test(boot));
verifier("... et l'étape shadcn écrit la même liste (une seule source)", /const knownBuildPkgs = PNPM_ALLOW_BUILDS;/.test(boot));
verifier("la liste porte les paquets natifs de la pile", ["@tailwindcss/oxide", "esbuild", "sharp", "msw", "unrs-resolver", "@swc/core", "@parcel/watcher"].every((p) => PNPM_ALLOW_BUILDS.includes(p)), PNPM_ALLOW_BUILDS.join(", "));

console.log("\nDeux pnpm sur le poste : c'est celui qui répond qui est mis à jour (24/12/2026)");
{
  const { ensurePnpm, firstPnpm, pnpmAdvice, replacementOf } = await import(pathToFileURL(join(RACINE, "scripts", "_pnpm-current.mjs")).href);
  const node = "C:\\Programs\\nodejs";
  const files = new Set([`${node}\\pnpm.cmd`, `${node}\\node_modules\\pnpm`, "C:\\Roaming\\npm\\pnpm.cmd"]);
  const win = { platform: "win32", exists: (f) => files.has(f), read: () => "@node pnpm.cjs", real: (f) => f };
  const premier = firstPnpm({ ...win, env: { Path: `C:\\rien;${node};C:\\Roaming\\npm` } });
  verifier("le premier du PATH est trouvé, même quand un plus récent est plus loin", premier?.file === `${node}\\pnpm.cmd`, JSON.stringify(premier));
  const npm = replacementOf(premier, win);
  verifier("... installé par npm : remplacé dans son propre dossier", npm.by === "npm" && npm.command === `npm install -g --prefix "${node}" pnpm@latest`, JSON.stringify(npm));
  verifier("... posé par corepack : c'est corepack qui le change", replacementOf(premier, { ...win, read: () => "node corepack\\dist\\pnpm.js" }).command === "corepack prepare pnpm@latest --activate");
  const mac = { platform: "darwin", read: () => "", real: (f) => f };
  verifier("... sur Mac : le dossier de npm est celui au-dessus de bin", replacementOf({ dir: "/usr/local/bin", file: "/usr/local/bin/pnpm" }, { ...mac, exists: (f) => f === "/usr/local/lib/node_modules/pnpm" }).command === 'npm install -g --prefix "/usr/local" pnpm@latest');
  verifier("... d'origine inconnue : aucune commande inventée", replacementOf({ dir: "/x", file: "/x/pnpm" }, { ...mac, exists: () => false }).command === null);
  const joue = (versions) => {
    const cmds = [];
    const etat = ensurePnpm({ capture: () => ({ stdout: `${versions[Math.min(cmds.length, versions.length - 1)]}\n` }), run: (c) => cmds.push(c), find: () => premier, replacement: () => npm });
    return { etat, cmds };
  };
  verifier("un pnpm assez récent : rien n'est lancé", joue(["11.1.1"]).etat.ok && joue(["11.1.1"]).cmds.length === 0);
  verifier("sa propre mise à jour suffit : rien d'autre n'est lancé", joue(["10.34.1", "11.9.0"]).cmds.join() === "pnpm self-update");
  const deux = joue(["10.34.1", "10.34.1", "12.0.0"]);
  verifier("elle ne prend pas : celui qui répond est remplacé là où il est", deux.etat.ok && deux.etat.version === "12.0.0" && deux.cmds[1] === npm.command, JSON.stringify(deux));
  const trois = joue(["10.34.1"]);
  verifier("rien n'y fait : dit, avec le fichier et la commande, jamais « c'est fait »", !trois.etat.ok && pnpmAdvice(trois.etat).includes(premier.file) && pnpmAdvice(trois.etat).includes(npm.command), JSON.stringify(trois.etat));
  const fiche = readFileSync(join(RACINE, "skills", "bootstrap", "SKILL.md"), "utf8");
  verifier("/bootstrap ne passe plus un audit manqué sous silence", /not "nothing to report"/.test(fiche) && /say it in the final summary/.test(fiche) && !/guarantees pnpm 11/.test(fiche) && !/npm i -g pnpm@latest/.test(boot));
}

console.log("\nshadcn en devDependencies");
const iInit = boot.indexOf("runShadcn(\n    \"npx shadcn@latest add button");
const iMove = boot.indexOf('  moveToDevDependencies("shadcn");');
verifier("shadcn passe en devDependencies après l'ajout des composants de base", iInit > 0 && iMove > iInit && iMove < boot.indexOf('log("Writing LinkButton'));
const mover = /function moveToDevDependencies\(dep\) \{[\s\S]*?\n\}/.exec(boot)?.[0] ?? "";
verifier("... sa plage gardée, retiré des dependencies, puis une installation pour que le verrou le dise", /delete pkg\.dependencies\[dep\];/.test(mover) && /pkg\.devDependencies = \{ \.\.\.\(pkg\.devDependencies \?\? \{\}\), \[dep\]: pkg\.devDependencies\?\.\[dep\] \?\? range \};/.test(mover) && /run\(`pnpm install/.test(mover), mover);

console.log("\nzod 4 sur tout projet neuf");
const pins = /const SCAFFOLD_PINS = (\[[^\]]*\]);/.exec(boot)?.[1];
const pinList = pins ? JSON.parse(pins) : [];
const floor = (spec, name) => /^\^?(\d+)\.(\d+)\.(\d+)$/.exec(String(spec).slice(name.length + 1))?.slice(1).map(Number);
const zodPin = pinList.find((p) => p.startsWith("zod@"));
const envPin = pinList.find((p) => p.startsWith("@t3-oss/env-nextjs@"));
verifier("zod épinglé au moins en 4.6.6 (épuisement mémoire corrigé), avec @t3-oss/env-nextjs 0.13 qui l'accepte", Boolean(zodPin && envPin) && auMoins(floor(zodPin, "zod"), [4, 6, 6]) && floor(zodPin, "zod")[0] === 4 && auMoins(floor(envPin, "@t3-oss/env-nextjs"), [0, 13, 0]), pins);
const bump = /function bumpDrizzle\(\) \{[\s\S]*?\n\}/.exec(boot)?.[0] ?? "";
verifier("... installés par l'étape qui monte drizzle, juste après l'échafaudage", /run\(`pnpm add \$\{SCAFFOLD_PINS\.map/.test(bump), bump);

console.log(`\n${total - echecs}/${total} vérifications passent`);
if (echecs) process.exit(1);
