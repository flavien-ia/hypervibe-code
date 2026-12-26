#!/usr/bin/env node
// test-update-manual.mjs - The plugin under its new name: what the update installs, and what it refuses.
//
// From 3.5.0 the plugin is named `hypervibe-code`, and an update cannot rename an installed
// plugin. This recette holds: the decision (which versions are installed by hand), the plugin
// found under either name in a manifest and in an archive, the update script refusing an archive
// of the new name before it unpacks anything, and the skill saying it.
//
// Nothing here reaches the network: the script's `install` is played on archives built in a
// temporary folder.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { signedCopy } from "./_signed-update.mjs";
import { DOWNLOAD_PAGE, FIRST_RENAMED_VERSION, PLUGIN_NAMES, archiveRoot, compareVersions, mustInstallByHand, pluginEntry } from "../scripts/update/manual-install.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "update", "update-hypervibe.mjs");
let ok = 0;
let ko = 0;
function check(label, cond, detail = "") {
  if (cond) ok++;
  else ko++;
  console.log(`${cond ? "OK  " : "KO  "} ${label}${cond || !detail ? "" : `\n      ${detail}`}`);
}

/** A zip of stored or deflated entries, as the site builds one (no zip64, no encryption). */
function zip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, "utf8");
    const data = deflateRawSync(Buffer.from(text, "utf8"));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(Buffer.byteLength(text), 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(Buffer.byteLength(text), 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

/** A whole plugin as an archive holds one, under `root`, at `version` (60 files: the script
 *  refuses an archive that is too thin). */
function pluginFiles(root, version, name = root) {
  const files = { [`${root}/.claude-plugin/plugin.json`]: JSON.stringify({ name, version }) };
  for (let i = 0; i < 20; i++) {
    files[`${root}/skills/s${i}/SKILL.md`] = `skill ${i}`;
    files[`${root}/scripts/s${i}.mjs`] = `// script ${i}`;
    files[`${root}/templates/t${i}.txt`] = `template ${i}`;
  }
  return files;
}

// Since 18/12/2026 an archive is installed only signed by the author: the bench runs a copy of the
// script that carries its own key (tests/_signed-update.mjs), and signs its archives with it.
// In a home of its own: an installation keeps its archive, and what it replaced, under ~/.hypervibe.
let copy = null;
let home = null;
const run = (args) => {
  const r = spawnSync(process.execPath, [copy.script, ...args], { encoding: "utf8", windowsHide: true, env: { ...process.env, HOME: home, USERPROFILE: home } });
  let out = null;
  try {
    out = JSON.parse(r.stdout);
  } catch {
    out = null;
  }
  return { code: r.status, out, raw: `${r.stdout}${r.stderr}` };
};

console.log("── La décision ──");
check("la première version sous le nouveau nom est la 3.5.0, et le plugin se cherche sous ses deux noms, le nouveau d'abord", FIRST_RENAMED_VERSION === "3.5.0" && PLUGIN_NAMES.join(",") === "hypervibe-code,hypervibe");
check("les versions se comparent nombre par nombre (3.4.38 avant 3.5.0, 3.10.0 après 3.9.9)", compareVersions("3.4.38", "3.5.0") === -1 && compareVersions("3.10.0", "3.9.9") === 1 && compareVersions("3.5", "3.5.0") === 0);
check("une copie d'avant le renommage n'installe jamais elle-même la 3.5.0 ni une suivante", mustInstallByHand("3.4.39", "3.5.0") && mustInstallByHand("3.4.38", "3.6.2") && mustInstallByHand("2.7.9", "4.0.0"));
check("... mais elle installe toujours une corrective de sa ligne", !mustInstallByHand("3.4.38", "3.4.39") && !mustInstallByHand("3.4.39", "3.4.40"));
check("... et une copie d'après le renommage se met à jour comme avant", !mustInstallByHand("3.5.0", "3.5.1") && !mustInstallByHand("3.5.0", "4.0.0"));
check("la page de téléchargement est celle du site", DOWNLOAD_PAGE === "https://hypervibe.fr/plugin");

console.log("\n── Le plugin sous ses deux noms ──");
check("dans un manifeste public : trouvé sous l'ancien nom", pluginEntry({ plugins: [{ name: "autre" }, { name: "hypervibe", version: "3.4.39" }] })?.version === "3.4.39");
check("... sous le nouveau", pluginEntry({ plugins: [{ name: "hypervibe-code", version: "3.5.0" }] })?.version === "3.5.0");
check("... le nouveau d'abord quand les deux y sont, et rien quand aucun n'y est (ni sur un manifeste illisible)", pluginEntry({ plugins: [{ name: "hypervibe", version: "1" }, { name: "hypervibe-code", version: "2" }] })?.version === "2" && pluginEntry({ plugins: [{ name: "hypervibe-enterprise-admin" }] }) === null && pluginEntry(null) === null && pluginEntry({ plugins: "x" }) === null);
check("dans une archive : la racine se reconnaît sous l'un ou l'autre nom, jamais sous un troisième", archiveRoot(["hypervibe/.claude-plugin/plugin.json", "hypervibe/skills/a"]) === "hypervibe" && archiveRoot(["hypervibe-code/.claude-plugin/plugin.json"]) === "hypervibe-code" && archiveRoot(["autre/.claude-plugin/plugin.json"]) === null && archiveRoot([]) === null);

console.log("\n── Le script ne pose que l'archive de son nom ──");
const work = mkdtempSync(join(tmpdir(), "hv-update-manual-"));
try {
  copy = signedCopy(work);
  home = join(work, "maison");
  mkdirSync(home, { recursive: true });
  const installed = join(work, "poste", "hypervibe-code");
  mkdirSync(join(installed, ".claude-plugin"), { recursive: true });
  writeFileSync(join(installed, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "hypervibe-code", version: "3.5.0" }));
  writeFileSync(join(installed, "temoin.txt"), "en place");

  const older = join(work, "ancien.zip");
  writeFileSync(older, zip(pluginFiles("hypervibe", "3.4.39")));
  copy.sign(older);
  let r = run(["install", "--zip", older, "--plugin-dir", installed]);
  check("archive `hypervibe/` (une version d'avant le renommage) donnée par --zip : refusée, dite telle", r.code === 1 && r.out?.ok === false && /Hypervibe Code/.test(r.out.message ?? ""), r.raw);
  check("... et l'installation en place n'a pas bougé (version, fichier témoin, aucune sauvegarde posée à côté)", JSON.parse(readFileSync(join(installed, ".claude-plugin", "plugin.json"), "utf8")).version === "3.5.0" && readFileSync(join(installed, "temoin.txt"), "utf8") === "en place" && !existsSync(installed + "-backup-3.5.0"));

  const next = join(work, "suivante.zip");
  writeFileSync(next, zip(pluginFiles("hypervibe-code", "3.5.1")));
  copy.sign(next);
  r = run(["install", "--zip", next, "--plugin-dir", installed]);
  check("une version suivante (`hypervibe-code/`, 3.5.1) s'installe", r.code === 0 && r.out?.ok === true && r.out.version === "3.5.1" && r.out.oldVersion === "3.5.0", r.raw);
  const posee = JSON.parse(readFileSync(join(installed, ".claude-plugin", "plugin.json"), "utf8"));
  check("... le dossier en place porte la nouvelle version et son nom", posee.version === "3.5.1" && posee.name === "hypervibe-code");
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log("\n── Ce que tiennent le script et les manifestes ──");
const source = readFileSync(SCRIPT, "utf8");
const plugin = JSON.parse(readFileSync(join(ROOT, ".claude-plugin", "plugin.json"), "utf8"));
const market = JSON.parse(readFileSync(join(ROOT, ".claude-plugin", "marketplace.json"), "utf8"));
check("le script lit la version publiée sur le site d'abord, le dépôt public en repli, sous l'un ou l'autre nom", /fetch\(MANIFESTE_COURANT[\s\S]{0,400}fetch\(MANIFESTE_PUBLIC/.test(source) && /pluginEntry\(await reponse\.json\(\)\)/.test(source));
check("il ne connaît qu'un nom, le sien, et plus aucun \"hypervibe\" en dur", /const NOM = "hypervibe-code";/.test(source) && !/"hypervibe"/.test(source));
check("le manifeste du plugin porte `hypervibe-code` et l'adresse du dépôt à ce nom", plugin.name === "hypervibe-code" && plugin.repository === "https://github.com/flavien-ia/hypervibe-code");
// Le numéro ne vit que dans plugin.json (décision du 14/12/2026) : la copie de travail du manifeste
// public n'en porte pas, c'est la construction de l'archive (publication/code/construire-archive.mjs)
// qui l'y remet, dérivé de plugin.json, pour le dépôt public que lit le repli de versionPubliee().
// Cette recette se joue sur les deux : la fiche .harnessignore, qui ne part jamais, les distingue.
const chezLAuteur = existsSync(join(ROOT, ".harnessignore"));
const numeroDuManifeste = chezLAuteur ? !("version" in market.plugins[0]) : market.plugins[0].version === plugin.version;
check(`le manifeste public : une seule entrée, au nouveau nom, ${chezLAuteur ? "sans numéro (il vit dans plugin.json, l'archive l'y remet)" : "au numéro de plugin.json (posé par la construction de l'archive)"}`, market.plugins.length === 1 && market.plugins[0].name === "hypervibe-code" && numeroDuManifeste && typeof plugin.version === "string" && pluginEntry(market) === market.plugins[0]);
check("... et le renommage y est déclaré, pour qu'une installation suivie par Claude Code passe seule de l'ancien nom au nouveau", market.renames?.hypervibe === "hypervibe-code" && Object.keys(market.renames).length === 1);

console.log(`\n${ok}/${ok + ko} vérifications`);
process.exit(ko ? 1 : 0);
