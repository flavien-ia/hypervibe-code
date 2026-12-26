#!/usr/bin/env node
// update-hypervibe.mjs - Mise a jour du plugin Hypervibe Code (solo, open source).
//
// Le solo se distribue de deux facons, et une seule des deux a besoin de ce script :
//   - installe par depot GitHub (`/plugin marketplace add flavien-ia/hypervibe-code`)
//     -> Claude Code met a jour par ses propres commandes (seul, si la personne l'a regle ainsi) :
//        on ne touche a rien, et on donne ces commandes.
//   - televerse a la main dans Claude Desktop (le zip du site)
//     -> personne ne previent l'utilisateur qu'une version est sortie : c'est notre travail, ici
//        quand il le demande, et par scripts/auto-update.mjs au debut d'une conversation.
// Le mode se lit dans le registre de Claude Code (known_marketplaces.json), pas par heuristique.
//
//   node update-hypervibe.mjs check
//   node update-hypervibe.mjs download
//   node update-hypervibe.mjs install  --zip FICHIER [--allow-downgrade] [--unless-changed]
//   node update-hypervibe.mjs verify   [--zip FICHIER]
//   node update-hypervibe.mjs reference
//
// Le dossier du plugin se deduit de l'emplacement de ce script. `--plugin-dir DIR` n'est pris que
// pour les recettes : un dossier sous ~/.claude/plugins/ ou sous le dossier temporaire du systeme,
// et nul autre (une installation ne doit pas pouvoir etre dirigee ailleurs, 21/12/2026).
//
// LE RETOUR EN ARRIERE (21/12/2026). `install` refuse une version plus ancienne que celle en place,
// meme signee : une version d'avant porte les defauts corriges depuis (le garde-fou du 9/12 en est
// un). `--allow-downgrade` le permet, quand c'est voulu, et la reponse le redit.
//
// CE QUI A CHANGE DEPUIS L'INSTALLATION (21/12/2026). `verify` compare l'arbre installe a l'archive
// signee de sa version : celle qu'`install` garde dans ~/.hypervibe/updates, signature revérifiee a
// chaque fois avec la cle de la copie qui tourne, sinon celle que le site sert quand c'est la meme
// version. Elle dit en clair les fichiers modifies, manquants et ajoutes. Elle ne bloque rien et ne
// remet rien : un plugin ne se protege pas contre la modification de ses propres fichiers (decision
// du 9/12/2026), il permet de la constater.
//
// CE QUE LA PERSONNE A CHANGE N'EST PAS ECRASE EN SILENCE (25/12/2026). Une mise a jour remplace le
// dossier du plugin : ce que quelqu'un y a ajoute ou modifie n'y est plus. `install` en garde donc
// une copie hors du dossier, et le dit. Avec `--unless-changed` (les mises a jour qui s'installent
// toutes seules), il ne pose rien : c'est a la personne de voir d'abord. La comparaison se fait avec
// l'archive signee de la version en place, que `reference` garde sur ce poste quand elle n'y est pas.
// Un service a soi se range ailleurs, ou aucune mise a jour ne passe (scripts/stack/modules.mjs).
//
// Contrairement à Hypervibe Code Enterprise, aucune licence n'entre en jeu : le plugin est sous Apache 2.0,
// l'annonce de version se lit sur le depot public et l'archive se telecharge sans jeton.
//
// LA SIGNATURE DE L'AUTEUR (18/12/2026). Une archive n'est gardee, puis posee, que si elle porte la
// signature de l'auteur, verifiee avec la cle publique que porte la copie qui tourne
// (scripts/allowed_signers, lue par scripts/signature.mjs, le meme module que le Harness Creator) :
// jamais avec une cle venue avec l'archive. Le site, ou n'importe quelle autre source, ne fait que
// servir l'archive, son empreinte et sa signature : qui en prendrait la main pourrait refuser une
// mise a jour, jamais en fabriquer une. Une version sans signature, ou sans empreinte, ne s'installe
// plus, meme si elle a l'air bonne : refuser a tort coute une mise a jour remise a plus tard,
// installer a tort coute le poste.
//
// Sortie (stdout) : un objet JSON unique.
// Codes de sortie : 0 = commande executee, 1 = erreur, 2 = reseau injoignable.

import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, renameSync, readdirSync, copyFileSync, statSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { placeDuPlugin } from "../plugin-place.mjs";
import { archiveRoot, pluginEntry } from "./manual-install.mjs";

// HYPERVIBE_UPDATE_BASE : pour les bancs, qui tiennent le role du site sur ce meme ordinateur. Seule
// une adresse de cet ordinateur est prise ; toute autre est ignoree, pour que personne (ni un
// assistant, devant sa propre commande) ne puisse envoyer la mise a jour ailleurs. La cle qui
// verifie la signature, elle, ne se change par aucune variable : c'est celle de la copie qui tourne.
const BOUCLE_LOCALE = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/;
const BASE_DEMANDEE = String(process.env.HYPERVIBE_UPDATE_BASE ?? "").replace(/\/+$/, "");
const BANC = BOUCLE_LOCALE.test(BASE_DEMANDEE) ? BASE_DEMANDEE : null;
const SITE = BANC ?? "https://hypervibe.fr";
const MANIFESTE_PUBLIC = BANC
  ? `${BANC}/marketplace.json`
  : "https://raw.githubusercontent.com/flavien-ia/hypervibe-code/main/.claude-plugin/marketplace.json";
const TELECHARGEMENT = `${SITE}/api/plugin/download-public`;
// Le nom du plugin depuis la 3.5.0 (`hypervibe` avant) : celui de son manifeste, du dossier racine de
// son archive et de son entree dans le manifeste public. Une copie d'avant ce nom ne se met pas a
// jour vers celle-ci : sa derniere version (3.4.39) dit de l'installer a la main.
const NOM = "hypervibe-code";
// Ce que le site annonce de la version courante : sa version et l'empreinte
// de l'archive servie. Sert a verifier le telechargement avant de remplacer
// une installation qui marche.
const MANIFESTE_COURANT = `${SITE}/api/plugin/current`;
// Le module de la signature et la cle de l'auteur, a cote de ce script dans la copie qui tourne.
const MODULE_SIGNATURE = new URL("../signature.mjs", import.meta.url);
const DOSSIER_TRAVAIL = path.join(homedir(), ".hypervibe", "updates");
// Hors du dossier du plugin et de ses sauvegardes, que Claude Desktop efface : ce qu'une mise à jour
// n'emporte pas y reste, rangé par date et par version quittée.
const DOSSIER_ORPHELINS = path.join(homedir(), ".hypervibe", "plugin-orphelins");
// Ce qui se reconstruit tout seul et n'est jamais le travail de quelqu'un.
const JAMAIS_ORPHELINS = /(^|\/)(node_modules|\.git|__pycache__|\.cache)(\/|$)|\.pyc$|(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/;

/** Les fichiers d'un arbre, en chemins relatifs à barres obliques. */
function fichiersDe(racine, sous = "") {
  const out = [];
  for (const nom of readdirSync(path.join(racine, sous))) {
    const rel = sous ? `${sous}/${nom}` : nom;
    if (JAMAIS_ORPHELINS.test(rel)) continue;
    const plein = path.join(racine, rel);
    if (statSync(plein).isDirectory()) out.push(...fichiersDe(racine, rel));
    else out.push(rel);
  }
  return out;
}

/** Copie hors du dossier du plugin, AVANT le remplacement, ce que la mise a jour n'y laissera pas :
 *  les fichiers que la nouvelle version ne porte pas (ajoutés à la main, ou retirés par elle ; une
 *  tâche planifiée qui lançait un script rangé là a échoué sans bruit après une mise à jour,
 *  29/11/2026) et, sous `modified/`, ceux que la personne avait changés. Jamais remis dans le nouveau
 *  dossier. `modifies` : null quand rien ne permet de le savoir ; chaque fichier que la nouvelle version
 *  porte autrement est alors gardé, sous `replaced/`. */
function mettreDeCote(ancienDossier, nouveauDossier, ancienne, modifies) {
  const rien = { fichiers: [], modifies: [], remplaces: [], dossier: null };
  if (!existsSync(ancienDossier)) return rien;
  const nouveaux = new Set(fichiersDe(nouveauDossier));
  const absents = fichiersDe(ancienDossier).filter((rel) => !nouveaux.has(rel));
  const changes = (modifies ?? []).filter((rel) => nouveaux.has(rel));
  const autres = modifies !== null ? [] : fichiersDe(ancienDossier).filter((rel) => nouveaux.has(rel) && !readFileSync(path.join(ancienDossier, rel)).equals(readFileSync(path.join(nouveauDossier, rel))));
  const dossier = path.join(DOSSIER_ORPHELINS, `${new Date().toISOString().slice(0, 10)}-depuis-${ancienne}`);
  const copier = (liste, sousDossier) =>
    liste.filter((rel) => {
      const cible = path.join(dossier, sousDossier, rel);
      try {
        mkdirSync(path.dirname(cible), { recursive: true });
        copyFileSync(path.join(ancienDossier, rel), cible);
        return true;
      } catch {
        // Un fichier illisible n'arrête pas la mise à jour : il reste dans la sauvegarde.
        return false;
      }
    });
  const gardes = { fichiers: copier(absents, ""), modifies: copier(changes, "modified"), remplaces: copier(autres, "replaced") };
  return { ...gardes, dossier: gardes.fichiers.length || gardes.modifies.length || gardes.remplaces.length ? dossier : null };
}

const args = process.argv.slice(2);
const commande = args[0];
function arg(nom, defaut = null) {
  const i = args.indexOf(nom);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : defaut;
}

// Ne jamais appeler process.exit() ici : sous Windows, une sortie dans les
// millisecondes qui suivent une reponse HTTPS avorte le processus (code 127 au
// lieu du vrai statut). On pose le code et on laisse la boucle se vider.
function rendre(objet, code = 0) {
  process.stdout.write(JSON.stringify(objet, null, 2) + "\n");
  process.exitCode = code;
}

function lireJson(p) {
  return JSON.parse(readFileSync(p, "utf8"));
}

function comparerVersions(a, b) {
  const na = String(a).split(".").map((n) => parseInt(n, 10) || 0);
  const nb = String(b).split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((na[i] || 0) > (nb[i] || 0)) return 1;
    if ((na[i] || 0) < (nb[i] || 0)) return -1;
  }
  return 0;
}

// --- Reperage du plugin et de son mode d'installation -----------------------

/** Un dossier est-il sous un autre, une fois les liens suivis (le dossier temporaire de macOS en est un) ? */
function sous(parent, enfant) {
  const reel = (p) => {
    try {
      return realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  // Le dossier demande n'existe pas toujours encore : son parent le plus proche qui existe fait foi.
  let cible = path.resolve(enfant);
  const reste = [];
  while (!existsSync(cible) && path.dirname(cible) !== cible) {
    reste.unshift(path.basename(cible));
    cible = path.dirname(cible);
  }
  const rel = path.relative(reel(parent), path.join(reel(cible), ...reste));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

class DossierRefuse extends Error {}

function dossierPlugin() {
  const fourni = arg("--plugin-dir");
  if (fourni) {
    // Reserve aux recettes : sous ~/.claude/plugins/ ou sous le dossier temporaire du systeme.
    if (!sous(path.join(homedir(), ".claude", "plugins"), fourni) && !sous(tmpdir(), fourni)) {
      throw new DossierRefuse(`--plugin-dir n'est pris que pour les recettes (sous ~/.claude/plugins/ ou sous le dossier temporaire du systeme) : ${path.resolve(fourni)} est refuse, rien n'a ete fait. Sans cette option, le dossier du plugin est celui de ce script.`);
    }
    return path.resolve(fourni);
  }
  // Depuis scripts/update/ : deux crans au-dessus.
  const ici = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
  return path.resolve(decodeURIComponent(ici), "..", "..");
}

/** La marketplace d'ou vient ce dossier : { nom, dossier }. Claude Code range un plugin installe dans
 *  plugins/cache/<marketplace>/<plugin>/<version> : la marketplace est le segment apres cache/, et ce
 *  n'est pas la que vit son catalogue (dossier null). L'autre forme, marketplaces/<marketplace>/<plugin>,
 *  est celle d'un plugin televerse. */
function marketplaceDe(pluginDir) {
  const segments = path.resolve(pluginDir).split(/[\\/]+/).filter(Boolean);
  const i = segments.length - 4;
  if (i > 0 && segments[i] === "cache" && segments[i - 1] === "plugins") return { nom: segments[i + 1], dossier: null };
  const dossier = path.dirname(pluginDir);
  return { nom: path.basename(dossier), dossier };
}

/** Ce qui met a jour un plugin venu d'une marketplace. */
const commandesNatives = (marketplace) => [`claude plugin marketplace update ${marketplace}`, `claude plugin update ${NOM}@${marketplace}`];

/** Les sources que Claude Code suit et met a jour par ses propres commandes. */
const SUIVIES = new Set(["github", "git", "url"]);

function modeInstallation(pluginDir) {
  const { nom: nomMarket, dossier: marketDir } = marketplaceDe(pluginDir);
  const registre = path.join(homedir(), ".claude", "plugins", "known_marketplaces.json");
  let source = null;
  if (existsSync(registre)) {
    try {
      const connus = lireJson(registre);
      const entree =
        connus[nomMarket] ||
        Object.values(connus).find(
          (e) => marketDir !== null && String(e?.installLocation || "").toLowerCase() === marketDir.toLowerCase(),
        );
      source = entree?.source?.source ?? null;
    } catch {
      source = null;
    }
  }
  // `directory` = televersement manuel dans Claude Desktop. `github`, `git`, `url` = depot suivi
  // par Claude Code, qui gere lui-meme la mise a jour. Registre absent (installation
  // exotique) : on se rabat sur le manuel, le seul cas ou notre aide sert a quelque chose.
  return {
    mode: SUIVIES.has(source) ? "marketplace" : "manuel",
    marketplace: nomMarket,
    marketplaceDir: marketDir,
    sourceRegistre: source,
  };
}

// La version publiee se lit d'abord sur le site, qui sert aussi l'archive : c'est lui qui dit ce
// qu'on telechargerait. Le depot public ne sert que de repli (site injoignable), et le plugin s'y
// lit sous l'un ou l'autre de ses noms (3.4.39).
async function versionPubliee() {
  try {
    const r = await fetch(MANIFESTE_COURANT, { headers: { "User-Agent": "hypervibe-update" } });
    if (r.ok) {
      const j = await r.json();
      if (typeof j?.version === "string" && /^\d+\.\d+\.\d+$/.test(j.version)) return j.version;
    }
  } catch {
    // Site injoignable : le depot public repond peut-etre.
  }
  const reponse = await fetch(MANIFESTE_PUBLIC, { headers: { "User-Agent": "hypervibe-update" } });
  if (!reponse.ok) throw new Error(`le depot public a repondu ${reponse.status}`);
  const entree = pluginEntry(await reponse.json());
  if (!entree?.version) throw new Error("le plugin n'est pas dans le manifeste public");
  return entree.version;
}

// --- Lecture d'archive zip (sans dependance) --------------------------------
// L'archive vient de notre propre API (JSZip, deflate) : pas de zip64, pas de
// chiffrement. Tout autre cas leve une erreur au lieu d'ecrire des fichiers douteux.

function lireArchive(buf) {
  let fin = -1;
  const plancher = Math.max(0, buf.length - 66000);
  for (let i = buf.length - 22; i >= plancher; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      fin = i;
      break;
    }
  }
  if (fin < 0) throw new Error("archive illisible (fin de repertoire introuvable)");
  const nombre = buf.readUInt16LE(fin + 10);
  let p = buf.readUInt32LE(fin + 16);
  if (p === 0xffffffff) throw new Error("archive au format zip64, non geree");

  const entrees = [];
  for (let i = 0; i < nombre; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("repertoire d'archive corrompu");
    const methode = buf.readUInt16LE(p + 10);
    const tailleComp = buf.readUInt32LE(p + 20);
    const lNom = buf.readUInt16LE(p + 28);
    const lExtra = buf.readUInt16LE(p + 30);
    const lComm = buf.readUInt16LE(p + 32);
    const decalage = buf.readUInt32LE(p + 42);
    const nom = buf.toString("utf8", p + 46, p + 46 + lNom);
    entrees.push({ nom, methode, tailleComp, decalage });
    p += 46 + lNom + lExtra + lComm;
  }

  return entrees
    .filter((e) => !e.nom.endsWith("/"))
    .map((e) => {
      if (buf.readUInt32LE(e.decalage) !== 0x04034b50) throw new Error(`entree illisible : ${e.nom}`);
      const lNom = buf.readUInt16LE(e.decalage + 26);
      const lExtra = buf.readUInt16LE(e.decalage + 28);
      const debut = e.decalage + 30 + lNom + lExtra;
      const brut = buf.subarray(debut, debut + e.tailleComp);
      if (e.methode === 0) return { nom: e.nom, contenu: brut };
      if (e.methode === 8) return { nom: e.nom, contenu: inflateRawSync(brut) };
      throw new Error(`compression non geree (${e.methode}) : ${e.nom}`);
    });
}

function extraire(entrees, destination) {
  for (const e of entrees) {
    // Une archive ne doit jamais pouvoir ecrire hors de sa destination.
    if (e.nom.includes("..") || path.isAbsolute(e.nom) || /^[A-Za-z]:/.test(e.nom)) {
      throw new Error(`chemin refuse dans l'archive : ${e.nom}`);
    }
    const cible = path.join(destination, e.nom);
    mkdirSync(path.dirname(cible), { recursive: true });
    writeFileSync(cible, e.contenu);
  }
}

// --- La signature de l'auteur ------------------------------------------------

/** Ce que l'auteur a signe est-il cette archive ? Jamais d'exception : { ok } ou un refus en clair. */
async function verifierSignature(octets, signature) {
  let module;
  try {
    module = await import(MODULE_SIGNATURE.href);
  } catch {
    return {
      ok: false,
      reason: "verificateur-absent",
      message: "La copie installee ne porte plus de quoi verifier la signature de l'auteur (scripts/signature.mjs) : rien n'est installe. Reinstaller le plugin depuis https://hypervibe.fr/plugin.",
    };
  }
  const v = module.verifySignature(octets, signature);
  if (v.ok) return v;
  // Les mots du module parlent du Harness Creator, d'ou il vient : ceux-ci parlent du plugin.
  const MOTS = {
    "signature-absente": "Aucune signature de l'auteur n'accompagne cette version : rien ne prouve qu'elle vient de lui. Rien n'est installe.",
    "signature-illisible": "La signature publiee avec cette version ne se lit pas. Rien n'est installe.",
    "signature-fausse": "Cette archive n'est pas signee par l'auteur d'Hypervibe Code (ou elle a ete changee apres sa signature). Rien n'est installe, meme si son empreinte semble bonne.",
    "cle-absente": "La cle publique de l'auteur manque dans le plugin installe : rien n'est installe. Reinstaller le plugin depuis https://hypervibe.fr/plugin.",
  };
  return { ok: false, reason: v.reason, message: MOTS[v.reason] ?? v.message, ...(v.detail ? { detail: v.detail } : {}) };
}

/** Le manifeste courant du site : { version, sha256, signature } ou null. */
async function manifesteCourant() {
  try {
    const r = await fetch(MANIFESTE_COURANT, { headers: { "User-Agent": "hypervibe-update" }, cache: "no-store" });
    if (!r.ok) return null;
    const j = await r.json();
    if (!j || typeof j.version !== "string") return null;
    return {
      version: j.version,
      sha256: typeof j.sha256 === "string" && /^[0-9a-f]{64}$/.test(j.sha256) ? j.sha256 : null,
      signature: typeof j.signature === "string" && j.signature.trim() ? j.signature : null,
    };
  } catch {
    return null;
  }
}

// --- Ce qui a change depuis l'installation ------------------------------------

/** L'archive d'une version et sa signature, gardees dans ~/.hypervibe/updates (copiees si besoin). */
function garderReference(zip, sig, version) {
  mkdirSync(DOSSIER_TRAVAIL, { recursive: true });
  const cible = path.join(DOSSIER_TRAVAIL, `${NOM}-${version}.zip`);
  if (path.resolve(zip) !== path.resolve(cible)) copyFileSync(zip, cible);
  if (path.resolve(sig) !== path.resolve(`${cible}.sig`)) copyFileSync(sig, `${cible}.sig`);
  return cible;
}

const empreinteDe = (octets) => createHash("sha256").update(octets).digest("hex");

/** Les fichiers d'une archive du plugin : { chemin relatif sous la racine -> empreinte }. */
function empreintesArchive(entrees) {
  const out = new Map();
  for (const e of entrees) {
    if (!e.nom.startsWith(`${NOM}/`)) continue;
    const rel = e.nom.slice(NOM.length + 1);
    if (!rel || JAMAIS_ORPHELINS.test(rel)) continue;
    out.set(rel, empreinteDe(e.contenu));
  }
  return out;
}

/** L'archive de cette version gardee sur ce poste, ou null : { octets, signature, source }. */
function referenceGardee(version) {
  const zip = path.join(DOSSIER_TRAVAIL, `${NOM}-${version}.zip`);
  if (!existsSync(zip)) return null;
  return { octets: readFileSync(zip), signature: existsSync(`${zip}.sig`) ? readFileSync(`${zip}.sig`, "utf8") : null, source: zip };
}

/** L'archive de cette version prise au site, quand c'est elle qu'il sert : { octets, signature,
 *  source }, ou { refus, code } a rendre tel quel. */
async function referenceDuSite(version) {
  const annonce = await manifesteCourant();
  if (!annonce || annonce.version !== version) {
    return {
      refus: {
        ok: false,
        reason: "reference-absente",
        version,
        message: `Aucune archive signee de la version ${version} sur ce poste, et le site ${annonce ? `sert la ${annonce.version}` : "ne repond pas"} : rien a comparer. Donner l'archive de cette version avec --zip (sa signature a cote, en .sig).`,
      },
      code: 1,
    };
  }
  let octets;
  try {
    const rep = await fetch(TELECHARGEMENT, { headers: { "User-Agent": "hypervibe-update" } });
    if (!rep.ok) throw new Error(`le site a repondu ${rep.status}`);
    octets = Buffer.from(await rep.arrayBuffer());
  } catch (e) {
    return { refus: { ok: false, offline: true, message: `Archive de reference injoignable : ${e.message}` }, code: 2 };
  }
  if (!annonce.sha256 || annonce.sha256 !== empreinteDe(octets)) {
    return { refus: { ok: false, reason: "sha256-mismatch", message: "L'archive servie par le site ne correspond pas a l'empreinte qu'il publie : rien n'est compare. Une publication est peut-etre en cours : reessayer dans quelques minutes." }, code: 1 };
  }
  return { octets, signature: annonce.signature, source: TELECHARGEMENT };
}

/** L'installation en place face a l'archive signee de sa version : { attendus, modifies, manquants,
 *  ajoutes }, ou { refus } quand l'archive ne peut pas servir de reference. */
async function ecarts(pluginDir, version, { octets, signature }) {
  const signee = await verifierSignature(octets, signature);
  if (!signee.ok) return { refus: { ok: false, reason: signee.reason, message: `${signee.message.replace(/ Rien n'est installe\.?/, "")} L'archive de reference n'est pas prise : rien n'est compare.` } };
  let entrees;
  try {
    entrees = lireArchive(octets);
  } catch (e) {
    return { refus: { ok: false, message: `Archive de reference inexploitable : ${e.message}` } };
  }
  if (archiveRoot(entrees.map((e) => e.nom)) !== NOM) return { refus: { ok: false, message: "L'archive de reference n'est pas celle de Hypervibe Code." } };
  const versionArchive = JSON.parse(entrees.find((e) => e.nom === `${NOM}/.claude-plugin/plugin.json`).contenu.toString("utf8")).version;
  if (versionArchive !== version) {
    return { refus: { ok: false, reason: "autre-version", version, archiveVersion: versionArchive, message: `L'archive de reference est la ${versionArchive}, l'installation la ${version} : rien n'est compare.` } };
  }
  const attendu = empreintesArchive(entrees);
  const presents = new Set(fichiersDe(pluginDir));
  const modifies = [];
  const manquants = [];
  for (const [rel, empreinte] of attendu) {
    if (!presents.has(rel)) manquants.push(rel);
    else if (empreinteDe(readFileSync(path.join(pluginDir, rel))) !== empreinte) modifies.push(rel);
  }
  return { attendus: attendu.size, modifies, manquants, ajoutes: [...presents].filter((rel) => !attendu.has(rel)) };
}

const cinquante = (liste) => liste.slice(0, 50);

/** Le dossier du plugin et sa version, ou null (et c'est dit). */
function enPlace() {
  const pluginDir = dossierPlugin();
  const manifeste = path.join(pluginDir, ".claude-plugin", "plugin.json");
  if (existsSync(manifeste)) return { pluginDir, version: lireJson(manifeste).version };
  rendre({ ok: false, raison: "plugin_introuvable", pluginDir, message: `Aucun plugin Hypervibe dans ${pluginDir}.` }, 1);
  return null;
}

async function cmdVerify() {
  const ici = enPlace();
  if (!ici) return;
  const { pluginDir, version } = ici;

  // La reference : une archive de CETTE version, signee par l'auteur. Celle qu'on donne, celle que
  // ce poste garde, sinon celle du site s'il sert justement cette version.
  const donnee = arg("--zip");
  let reference;
  if (donnee && existsSync(donnee)) {
    const sig = arg("--sig") ?? `${donnee}.sig`;
    reference = { octets: readFileSync(donnee), signature: existsSync(sig) ? readFileSync(sig, "utf8") : null, source: donnee };
  } else reference = referenceGardee(version) ?? (await referenceDuSite(version));
  if (reference.refus) return rendre(reference.refus, reference.code);

  const e = await ecarts(pluginDir, version, reference);
  if (e.refus) return rendre(e.refus, 1);
  const intact = !e.modifies.length && !e.manquants.length && !e.ajoutes.length;
  rendre({
    ok: true,
    version,
    pluginDir,
    reference: reference.source,
    signatureVerified: true,
    intact,
    modified: cinquante(e.modifies),
    missing: cinquante(e.manquants),
    added: cinquante(e.ajoutes),
    counts: { checked: e.attendus, modified: e.modifies.length, missing: e.manquants.length, added: e.ajoutes.length },
    message: intact
      ? `L'installation est exactement la version ${version} signee par l'auteur (${e.attendus} fichiers).`
      : `Depuis l'installation de la ${version} : ${e.modifies.length} fichier(s) modifie(s), ${e.manquants.length} manquant(s), ${e.ajoutes.length} ajoute(s). Rien n'a ete change ni bloque : c'est un constat. Pour revenir a la version signee, la reinstaller.`,
  });
}

/** Garde sur ce poste l'archive signee de la version en place, si elle n'y est pas et que le site la
 *  sert encore : sans elle, la mise a jour suivante ne saurait pas dire ce que la personne a change.
 *  Une archive ajoutee a la main dans l'application arrive sans elle. */
async function cmdReference() {
  const ici = enPlace();
  if (!ici) return;
  // Une archive que l'auteur n'a pas signee ne sert a rien : elle est reprise au site.
  const gardee = referenceGardee(ici.version);
  if (gardee && (await verifierSignature(gardee.octets, gardee.signature)).ok) return rendre({ ok: true, version: ici.version, kept: true, downloaded: false });
  const prise = await referenceDuSite(ici.version);
  if (prise.refus) return rendre(prise.refus, prise.code);
  const signee = await verifierSignature(prise.octets, prise.signature);
  if (!signee.ok) return rendre({ ok: false, reason: signee.reason, message: signee.message }, 1);
  mkdirSync(DOSSIER_TRAVAIL, { recursive: true });
  const zip = path.join(DOSSIER_TRAVAIL, `${NOM}-${ici.version}.zip`);
  writeFileSync(`${zip}.sig`, prise.signature.replace(/\r\n/g, "\n"));
  writeFileSync(zip, prise.octets);
  rendre({ ok: true, version: ici.version, kept: true, downloaded: true });
}

// --- Commandes ---------------------------------------------------------------

async function cmdCheck() {
  const pluginDir = dossierPlugin();
  const manifeste = path.join(pluginDir, ".claude-plugin", "plugin.json");
  if (!existsSync(manifeste)) {
    return rendre(
      { ok: false, raison: "plugin_introuvable", pluginDir, message: `Aucun plugin Hypervibe dans ${pluginDir}.` },
      1,
    );
  }
  const locale = lireJson(manifeste).version;
  const install = modeInstallation(pluginDir);

  let publiee;
  try {
    publiee = await versionPubliee();
  } catch (e) {
    return rendre(
      {
        ok: false,
        offline: true,
        ...install,
        pluginDir,
        localVersion: locale,
        message: `Impossible de joindre le depot public : ${e.message}`,
      },
      2,
    );
  }

  rendre({
    ok: true,
    ...install,
    pluginDir,
    localVersion: locale,
    publishedVersion: publiee,
    updateAvailable: comparerVersions(publiee, locale) > 0,
    // Pour une installation suivie par Claude Code, la mise a jour lui appartient :
    // remplacer les fichiers dans son dos le mettrait en desaccord avec son registre.
    // Deux commandes, dans cet ordre (24/12/2026, essaye sur un poste) : la premiere ne rafraichit que la
    // liste de la marketplace, c'est la seconde qui installe la version qu'elle annonce.
    commands: install.mode === "marketplace" ? commandesNatives(install.marketplace) : [],
  });
}

async function cmdDownload() {
  mkdirSync(DOSSIER_TRAVAIL, { recursive: true });
  // Ce que le site annonce de la version courante : son numero, l'empreinte de son archive et la
  // signature de l'auteur. Lu AVANT l'archive : c'est a cette annonce que l'archive recue doit repondre.
  const annonce = await manifesteCourant();
  if (!annonce) {
    return rendre({ ok: false, offline: true, message: "Le site ne dit pas quelle version il sert (manifeste injoignable) : rien n'est telecharge. Reessayer plus tard." }, 2);
  }
  let reponse;
  try {
    reponse = await fetch(TELECHARGEMENT, { headers: { "User-Agent": "hypervibe-update" } });
  } catch (e) {
    return rendre({ ok: false, offline: true, message: `Telechargement injoignable : ${e.message}` }, 2);
  }
  if (!reponse.ok) {
    return rendre({ ok: false, message: `Le site a repondu ${reponse.status} au telechargement.` }, 1);
  }
  const buf = Buffer.from(await reponse.arrayBuffer());

  let entrees;
  try {
    entrees = lireArchive(buf);
  } catch (e) {
    return rendre({ ok: false, message: `Archive inexploitable : ${e.message}` }, 1);
  }
  const racine = archiveRoot(entrees.map((e) => e.nom));
  if (racine !== NOM) {
    return rendre({ ok: false, message: racine ? "L'archive est celle d'une version d'avant la 3.5.0 (le plugin s'y appelle encore hypervibe) : rien n'a ete installe." : "L'archive ne contient pas de plugin Hypervibe Code." }, 1);
  }
  const manifeste = entrees.find((e) => e.nom === `${NOM}/.claude-plugin/plugin.json`);
  const version = JSON.parse(manifeste.contenu.toString("utf8")).version;
  const empreinte = createHash("sha256").update(buf).digest("hex");

  // Une version publiee entre les deux lectures (ou un cache pas encore rafraichi) : l'annonce ne
  // parle pas de l'archive recue, donc rien ne la verifie. Rien n'est garde ; cela passe en quelques minutes.
  if (annonce.version !== version) {
    return rendre({ ok: false, reason: "version-changee", announced: annonce.version, got: version, message: `Le site annonce la version ${annonce.version} et a servi la ${version} : une publication est en cours. Rien n'est installe ; reessayer dans quelques minutes.` }, 1);
  }
  // L'empreinte : que le fichier recu est celui que le site annonce (un transfert abime, un cache).
  if (!annonce.sha256) {
    return rendre({ ok: false, reason: "sha256-absent", message: "Le site ne publie pas l'empreinte de cette version : rien ne prouve que le fichier recu est celui qui a ete publie. Rien n'est installe." }, 1);
  }
  if (annonce.sha256 !== empreinte) {
    return rendre(
      {
        ok: false,
        reason: "sha256-mismatch",
        expected: annonce.sha256,
        got: empreinte,
        message:
          "L'archive telechargee ne correspond pas a l'empreinte publiee par le site. Rien n'a ete installe. Reessayer plus tard, et si l'ecart persiste, verifier l'empreinte sur la release GitHub avant d'installer quoi que ce soit.",
      },
      1,
    );
  }
  // La signature : que le fichier est celui de l'auteur. L'empreinte venait du meme endroit que
  // l'archive, elle ne prouve que le transfert ; la signature se verifie avec la cle de cette copie.
  const signee = await verifierSignature(buf, annonce.signature);
  if (!signee.ok) return rendre({ ok: false, reason: signee.reason, version, message: signee.message, ...(signee.detail ? { detail: signee.detail } : {}) }, 1);

  const fichier = path.join(DOSSIER_TRAVAIL, `${NOM}-${version}.zip`);
  writeFileSync(fichier, buf);
  // La signature a cote : `install` la verifie de nouveau, par lui-meme.
  writeFileSync(`${fichier}.sig`, annonce.signature.replace(/\r\n/g, "\n"));
  rendre({
    ok: true,
    file: fichier,
    signatureFile: `${fichier}.sig`,
    version,
    files: entrees.length,
    sizeBytes: buf.length,
    sha256: empreinte,
    sha256Verified: true,
    signatureVerified: true,
  });
}

/** Renomme un dossier, en laissant a Windows le temps de le lacher : un antivirus ou l'indexation y
 *  tient souvent un fichier une fraction de seconde, et le renommage est alors refuse (EPERM). Vu sur
 *  un poste charge le 25/12/2026, la mise a jour abandonnait du premier coup. Six secondes en tout. */
function renommer(de, vers) {
  const attentes = [50, 100, 200, 400, 800, 1500, 3000];
  for (let i = 0; ; i += 1) {
    try {
      return renameSync(de, vers);
    } catch (e) {
      if (i >= attentes.length || !["EPERM", "EACCES", "EBUSY"].includes(e?.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, attentes[i]);
    }
  }
}

async function cmdInstall() {
  const zip = arg("--zip");
  if (!zip || !existsSync(zip)) return rendre({ ok: false, message: "Archive absente : passer --zip <fichier>." }, 1);
  // La signature se verifie encore ici, par ce script : une archive donnee a la main (ou changee
  // depuis le telechargement) n'est posee que si l'auteur l'a signee.
  const fichierSignature = arg("--sig") ?? `${zip}.sig`;
  const octets = readFileSync(zip);
  const signee = await verifierSignature(octets, existsSync(fichierSignature) ? readFileSync(fichierSignature, "utf8") : null);
  if (!signee.ok) {
    return rendre({ ok: false, reason: signee.reason, message: `${signee.message} L'installation en place n'a pas bouge.`, ...(signee.detail ? { detail: signee.detail } : {}) }, 1);
  }
  const pluginDir = dossierPlugin();
  const install = modeInstallation(pluginDir);
  if (install.mode === "marketplace" && !args.includes("--force")) {
    return rendre(
      {
        ok: false,
        raison: "gere_par_claude_code",
        commands: commandesNatives(install.marketplace),
        message: `Ce plugin vient d'une marketplace, c'est Claude Code qui le met a jour : ${commandesNatives(install.marketplace).join(", puis ")}.`,
      },
      1,
    );
  }

  const manifesteActuel = path.join(pluginDir, ".claude-plugin", "plugin.json");
  const ancienne = existsSync(manifesteActuel) ? lireJson(manifesteActuel).version : "inconnue";

  let entrees;
  try {
    entrees = lireArchive(octets);
  } catch (e) {
    return rendre({ ok: false, message: `Archive inexploitable : ${e.message}` }, 1);
  }
  // Une archive d'avant le changement de nom (dossier `hypervibe/`) n'est jamais posee ici : elle
  // laisserait un plugin qui porte un nom sur le disque et un autre dans l'application.
  if (archiveRoot(entrees.map((e) => e.nom)) !== NOM) {
    return rendre({ ok: false, message: "L'archive n'est pas celle de Hypervibe Code (3.5.0 ou suivante) : rien n'a ete remplace." }, 1);
  }

  // On deballe et on controle AVANT de toucher au plugin en place : tant que la
  // nouvelle version n'est pas prouvee complete, l'installation actuelle ne bouge pas.
  const temporaire = path.join(DOSSIER_TRAVAIL, `extraction-${process.pid}`);
  rmSync(temporaire, { recursive: true, force: true });
  mkdirSync(temporaire, { recursive: true });
  let nouvelle;
  try {
    extraire(entrees, temporaire);
    const racine = path.join(temporaire, NOM);
    nouvelle = lireJson(path.join(racine, ".claude-plugin", "plugin.json")).version;
    // Les trois piliers du plugin. Pas de `commands/` : ici ce sont les skills qui
    // portent les commandes. Une archive valide mais amputee est ainsi refusee avant
    // d'avoir touche a l'installation en place.
    for (const requis of ["skills", "scripts", "templates"]) {
      const p = path.join(racine, requis);
      if (!existsSync(p) || readdirSync(p).length === 0) throw new Error(`dossier ${requis} absent ou vide`);
    }
    if (entrees.length < 50) throw new Error(`archive trop maigre (${entrees.length} fichiers)`);
  } catch (e) {
    rmSync(temporaire, { recursive: true, force: true });
    return rendre({ ok: false, message: `Nouvelle version incomplete, rien n'a ete remplace : ${e.message}` }, 1);
  }

  // Une version plus ancienne que celle en place n'est posee que si on le demande : elle porte les
  // defauts corriges depuis. Decide ici, l'installation en place n'a pas encore bouge.
  const retour = ancienne !== "inconnue" && comparerVersions(nouvelle, ancienne) < 0;
  if (retour && !args.includes("--allow-downgrade")) {
    rmSync(temporaire, { recursive: true, force: true });
    return rendre(
      {
        ok: false,
        reason: "retour-en-arriere",
        oldVersion: ancienne,
        version: nouvelle,
        message: `L'archive est la version ${nouvelle}, plus ancienne que celle en place (${ancienne}) : rien n'a ete remplace. Revenir en arriere reinstalle les defauts corriges depuis, garde-fous compris. Si c'est voulu, relancer avec --allow-downgrade.`,
      },
      1,
    );
  }

  // Ce que la personne a change dans le dossier du plugin, d'apres l'archive signee de la version en
  // place. Sans elle (ou si elle ne vaut rien), on ne sait pas : c'est dit, et rien n'est suppose.
  const reference0 = ancienne === "inconnue" ? null : referenceGardee(ancienne);
  const vu = reference0 ? await ecarts(pluginDir, ancienne, reference0) : null;
  const touches = vu && !vu.refus ? { modified: vu.modifies, added: vu.ajoutes } : null;
  if (args.includes("--unless-changed") && !touches) {
    rmSync(temporaire, { recursive: true, force: true });
    return rendre(
      {
        ok: false,
        reason: "changes-unknown",
        oldVersion: ancienne,
        version: nouvelle,
        message: `Rien sur ce poste ne dit si des fichiers du plugin ont ete changes depuis l'installation de la ${ancienne} (pas d'archive signee de cette version) : rien n'a ete installe tout seul. Une installation demandee garde une copie de ce qu'elle remplace, et les suivantes sauront comparer.`,
      },
      1,
    );
  }
  if (args.includes("--unless-changed") && (touches.modified.length || touches.added.length)) {
    rmSync(temporaire, { recursive: true, force: true });
    return rendre(
      {
        ok: false,
        reason: "files-changed",
        oldVersion: ancienne,
        version: nouvelle,
        modified: cinquante(touches.modified),
        added: cinquante(touches.added),
        counts: { modified: touches.modified.length, added: touches.added.length },
        message: `Des fichiers du plugin ont ete changes sur ce poste (${touches.modified.length} modifie(s), ${touches.added.length} ajoute(s)), et une mise a jour les remplacerait : rien n'a ete installe. A voir avec la personne ; une installation demandee en garde une copie.`,
      },
      1,
    );
  }

  // Ce que la nouvelle version ne laissera pas est mis de côté avant que le dossier ne change.
  let deCote = { fichiers: [], modifies: [], remplaces: [], dossier: null };
  try {
    deCote = mettreDeCote(pluginDir, path.join(temporaire, NOM), ancienne, touches?.modified ?? null);
  } catch {
    deCote = { fichiers: [], modifies: [], remplaces: [], dossier: null };
  }
  const sauvegarde = `${pluginDir}-backup-${ancienne}`;
  rmSync(sauvegarde, { recursive: true, force: true });
  try {
    if (existsSync(pluginDir)) renommer(pluginDir, sauvegarde);
    renommer(path.join(temporaire, NOM), pluginDir);
  } catch (e) {
    // Permutation ratee : on remet l'ancienne en place plutot que de laisser un trou.
    if (!existsSync(pluginDir) && existsSync(sauvegarde)) renommer(sauvegarde, pluginDir);
    rmSync(temporaire, { recursive: true, force: true });
    return rendre({ ok: false, message: `Remplacement impossible, version precedente restauree : ${e.message}` }, 1);
  }
  rmSync(temporaire, { recursive: true, force: true });

  const posee = lireJson(path.join(pluginDir, ".claude-plugin", "plugin.json")).version;
  if (posee !== nouvelle) {
    rmSync(pluginDir, { recursive: true, force: true });
    renommer(sauvegarde, pluginDir);
    return rendre({ ok: false, message: "Verification finale en echec, version precedente restauree." }, 1);
  }

  // Catalogue local : par NOM, jamais par index (il porte aussi les plugins d'equipe).
  let catalogue = false;
  const fichierCatalogue = install.marketplaceDir ? path.join(install.marketplaceDir, ".claude-plugin", "marketplace.json") : null;
  if (fichierCatalogue && existsSync(fichierCatalogue)) {
    try {
      const j = lireJson(fichierCatalogue);
      const entree = pluginEntry(j);
      if (entree) {
        entree.version = nouvelle;
        writeFileSync(fichierCatalogue, JSON.stringify(j, null, 2) + "\n");
        catalogue = true;
      }
    } catch {
      catalogue = false;
    }
  }

  // L'archive posee et sa signature restent dans ~/.hypervibe/updates : c'est la reference de
  // `verify`, qui revérifie la signature a chaque fois. Un echec ici ne defait rien.
  let reference = null;
  try {
    reference = garderReference(zip, fichierSignature, nouvelle);
  } catch {
    reference = null;
  }

  // La sauvegarde n'est promise que dans un dossier de marketplace : le registre des plugins
  // televerses de Claude Desktop l'efface en quelques minutes (voir scripts/plugin-place.mjs).
  const { place, backupKept, desktop } = placeDuPlugin(pluginDir, NOM);
  rendre({
    ok: true,
    signatureVerified: true,
    ...(retour ? { downgrade: true, message: `Retour en arriere vers la ${nouvelle}, demande par --allow-downgrade : les defauts corriges depuis la ${nouvelle} sont de retour. Reinstaller la version publiee des que possible.` } : {}),
    ...(reference ? { reference } : {}),
    oldVersion: ancienne,
    version: nouvelle,
    pluginDir,
    backup: sauvegarde,
    backupKept,
    desktop,
    place,
    catalogueMisAJour: catalogue,
    // Les fichiers de l'ancienne installation absents de la nouvelle : à dire à la personne, avec
    // l'endroit où ils sont gardés (la skill les liste ; un script qu'une tâche lançait est à recopier).
    ...(deCote.fichiers.length ? { foreignFiles: deCote.fichiers.slice(0, 50), foreignCount: deCote.fichiers.length, foreignKeptIn: deCote.dossier } : {}),
    // Ceux que la personne avait changés, remplacés par ceux de la nouvelle version : la copie des
    // siens est sous `modified/`. `changesKnown: false` : rien ne permettait de le savoir.
    ...(deCote.modifies.length ? { changedFiles: cinquante(deCote.modifies), changedCount: deCote.modifies.length, changedKeptIn: path.join(deCote.dossier, "modified") } : {}),
    changesKnown: touches !== null,
    // Rien a quoi comparer : l'ancienne version de chaque fichier remplace est sous `replaced/`.
    ...(deCote.remplaces.length ? { replacedCount: deCote.remplaces.length, replacedKeptIn: path.join(deCote.dossier, "replaced") } : {}),
  });
}

try {
  if (commande === "check") await cmdCheck();
  else if (commande === "download") await cmdDownload();
  else if (commande === "install") await cmdInstall();
  else if (commande === "verify") await cmdVerify();
  else if (commande === "reference") await cmdReference();
  else rendre({ ok: false, message: "Commande attendue : check | download | install | verify | reference" }, 1);
} catch (e) {
  if (e instanceof DossierRefuse) rendre({ ok: false, reason: "plugin-dir-refuse", message: e.message }, 1);
  else rendre({ ok: false, message: e?.message || String(e) }, 1);
}
