#!/usr/bin/env node
// test-enterprise-name.mjs - « Hypervibe Team » s'appelle désormais « Hypervibe Enterprise » (3.4.19 / 2.5.0,
// reportée dans la couture en R7g), et la demande était qu'il ne reste plus aucun « team » : ni dans les noms
// affichés, ni dans les noms techniques. Cette recette parcourt tout le harnais (les trois sont parcourus,
// chacun par sa copie de ce fichier, identique) et échoue sur toute occurrence de « team », casse ignorée,
// chemins compris, qui n'est pas dans la liste blanche ci-dessous.
//
// La liste blanche est courte, et chaque ligne dit pourquoi. Elle est recalculée sur la couture : ses modules
// de fournisseurs portent les mots de leur fournisseur, et les skills sont en anglais.
//   - les modules et les faux d'un fournisseur dont « team » est le mot à lui, et leurs recettes ;
//   - les mots des tiers, partout ;
//   - les lectures des anciens noms, voulues : la migration (un poste installé avant la 2.5.0 porte encore
//     les anciens noms), la clé de licence d'avant, valable sans limite ;
//   - l'annonce du changement de nom, qui nomme l'ancienne offre pour dire la nouvelle.
// Dans les fichiers qui ne parlent que d'un tiers, nos anciens noms restent interdits.
//
//   node tests/test-enterprise-name.mjs
//   HV_NAME_ROOTS="<racine>;<racine>" node tests/test-enterprise-name.mjs   (d'autres racines)

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROOTS = (process.env.HV_NAME_ROOTS || ROOT).split(";").filter(Boolean);
const SKIP = new Set(["node_modules", ".git", "__pycache__"]);

// Le mot cherché, et nos anciens noms (interdits même dans un fichier de tiers).
const MOT = /team/i;
const NOTRE = /hypervibe-team|update-hypervibe-team|\/api\/team\b|team-(?:seat|license|heartbeat|admin-audit)\b|hvteam|hv-team|HV-TEAM|Hypervibe Teams?\b|\bteam[- ]mode\b|\bteam projects?\b/i;

// ─── La liste blanche ──────────────────────────────────────────────────────────
// Partout : les mots des tiers. Chaque motif est retiré de la ligne avant de chercher « team ».
const TIERS = [
  [/Bitwarden Teams|\b(?:plan|org|en) (?:\*\*)?Teams\b|\bTeams (?:plan|organization|subscription)\b|<team plan>/g, "le plan d'équipe du coffre"],
  [/GitHub Team\b|Collaborators and teams/g, "l'offre d'équipe de la forge, et l'écran de ses collaborateurs"],
  [/user\(s\), teams,|\|users\|teams\|admin\|/g, "les chemins de l'API d'une forge (Forgejo, Gitea), qui nomme teams ses groupes : la règle du garde-fou sur les suppressions par appel direct"],
  [/TURBO_TEAM|orm\.drizzle\.team/g, "Turborepo et le site de Drizzle"],
  [/\bIT team\b/g, "le service informatique d'une entreprise, en anglais courant : les textes « Node manque » que pose le Harness Creator (adoption du 10/12/2026)"],
  [/HV_<ITEM>_TEAM|HV_[A-Z]+_TEAM|envName\(secret, "TEAM"\)/g, "la variable qui transmet l'espace chez un fournisseur (décision 12)"],
  [/several teams|member of its team|member of the host's team|a team, a project|\(a team\)|Vercel team|free team|another of your teams/g, "le mot de l'hébergeur pour son espace, dit tel qu'il l'affiche"],
  [/\bteam_(?:recette|org|perso|x|a|b)\b|\bteam_id\b|\bteamId\b|\bteams: |HV_VERCEL_TEAM/g, "les identifiants d'un espace, dans le faux de l'hébergeur et le coffre (décision 12)"],
];

// L'annonce du changement de nom : elle nomme l'ancienne offre pour dire la nouvelle. Retirée avant
// tout le reste (sinon l'ancien nom qu'elle porte serait pris pour un oubli).
const ANNONCE = /Hypervibe Team (?:s'appelle|s’appelle|is now called)/g;

// Les fichiers qui ne parlent que d'un tiers : « team » y est son mot. Nos anciens noms y restent interdits.
const FICHIERS_TIERS = [
  [/^scripts\/host\/providers\/vercel\//, "l'équipe de cet hébergeur : le module"],
  [/^tests\/fixtures\/fake-vercel/, "... et ses faux"],
  [/^scripts\/forge\/providers\/github\//, "l'offre d'équipe de cette forge : le module"],
  [/^scripts\/forge\/providers\/forgejo\/|^tests\/fixtures\/fake-forgejo\.mjs$|^tests\/test-forge-forgejo\.mjs$/, "les groupes d'une organisation chez cette forge, que son API nomme teams : le module, son faux et sa recette (F2)"],
  [/^scripts\/db\/providers\/supabase\//, "les plans de ce fournisseur de base : le module"],
  [/^scripts\/vault\/providers\/(?:onepassword|bitwarden)\//, "les comptes et le plan d'équipe de ces coffres : les modules"],
  [/^scripts\/process\/providers\/render\/|^tests\/fixtures\/fake-render/, "le type de compte de ce service de processus : le module et son faux"],
  [/^tests\/test-(?:host-contract|host-ci|host-scaleway|wait-deploy|delete-host|dashboard-host|email-key-admin|repository-links|provision-site|setup-ci|forge-github|process-render|process-contract|quotas-buckets-cost)\.mjs$/, "les recettes de ces modules, qui parlent à leurs faux"],
  [/^tests\/test-db-load\.mjs$/, "la table `teams` d'un projet d'exemple, dans la recette de chargement d'une base"],
  [/^scripts\/host\/contract\.mjs$/, "le contrat figé de l'hébergeur, qui nomme l'espace d'un compte (décision 12)"],
  [/^scripts\/delete-project\/_site-targets\.mjs$/, "un commentaire sur l'espace d'un compte chez l'hébergeur"],
];
const estTiers = (rel) => FICHIERS_TIERS.some(([re]) => re.test(rel));

// Les lectures des anciens noms, fichier par fichier (null : tout le fichier).
const ANCIENS = [
  ["scripts/license/enterprise-migration.mjs", null, "le module qui nomme les anciens noms : la migration d'un poste installé avant la 2.5.0"],
  ["tests/test-enterprise-migration.mjs", null, "la recette de la migration pose un poste d'avant la 2.5.0"],
  ["tests/test-enterprise-name.mjs", null, "cette recette nomme ce qu'elle cherche"],
  ["tests/test-enterprise-texts.mjs", null, "la recette des textes pose ceux qu'écrivaient les versions d'avant la 2.5.0"],
  ["scripts/license/ask-key.mjs", /HV-\(ENT\|TEAM\)|"team-(?:seat|license)\.json"/g, "la clé de licence d'avant, valable sans limite, et le siège d'avant, repris"],
  ["tests/test-ask-key.mjs", /HV-TEAM\b[-A-Z0-9]*|team-(?:seat|license)\.json|hv-team[-a-z0-9]*/g, "la clé et le siège d'avant, que la fenêtre accepte encore"],
  ["tests/test-license-holder.mjs", /hv-team-[a-z0-9-]+|HV-TEAM-[A-Z0-9-]+/g, "la clé d'avant, que la licence accepte encore"],
  ["scripts/db/providers/neon/index.mjs", /`hvteam-\$\{project\}`/g, "le nom d'avant d'une clé limitée à un projet, encore en service"],
  ["tests/test-db-contract.mjs", /hvteam-(?:vitrine)?/g, "la recette de la clé sous son nom d'avant"],
  ["scripts/db/db.mjs", /hypervibe-\(\?:code-enterprise\|enterprise\|team\)-/g, "le relais : un harnais de cette version sous l'un de ses trois noms (3.5.0)"],
  ["scripts/setup-2fa.mjs", /hypervibe-\(\?:code-enterprise\|enterprise\|team\)-/g, "le relais : un harnais de cette version sous l'un de ses trois noms (3.5.0)"],
  ["scripts/ai/ai-setup.mjs", /hypervibe-\(\?:code-enterprise\|enterprise\|team\)-/g, "le collaborateur sous l'un de ses trois noms (3.5.0)"],
  ["tests/test-code-enterprise-names.mjs", null, "la recette des trois noms (3.5.0) pose un poste sous chacun"],
  ["skills/start-hypervibe-code/SKILL.md", /'hypervibe-team-admin'/g, "le plugin administrateur d'un poste pas encore mis à jour"],
  ["skills/install-project/SKILL.md", /## Projet d'équipe \(Hypervibe Team\)/g, "le titre que des projets portent, lu pour être remplacé"],
  ["tests/test-skill-texts.mjs", /## Projet d'équipe \(Hypervibe Team\)|skills\/update-hypervibe-team\/SKILL\.md|'hypervibe-team-admin'|\\\(\\\?:code-enterprise\\\|enterprise\\\|team\\\)|hypervibe-team-admin/g, "ce que la recette des textes exige de ces lectures"],
];

// ─── Le parcours ─────────────────────────────────────────────────────────────
let checks = 0;
const failures = [];
function walk(root, dir, out) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(root, p, out);
    else out.push(relative(root, p).replace(/\\/g, "/"));
  }
  return out;
}

/** Ce que la liste blanche laisse d'une ligne, et si un ancien nom à nous y reste. */
export function examiner(rel, line) {
  const ancien = ANCIENS.find(([f]) => f === rel);
  if (ancien && ancien[1] === null) return { ok: true };
  let reste = line.replace(ANNONCE, "");
  if (ancien) reste = reste.replace(ancien[1], "");
  if (NOTRE.test(reste)) return { ok: false, why: "un ancien nom de l'offre" };
  if (estTiers(rel)) return { ok: true };
  for (const [re] of TIERS) reste = reste.replace(re, "");
  return MOT.test(reste) ? { ok: false, why: "team" } : { ok: true };
}

for (const root of ROOTS) {
  for (const rel of walk(root, root, [])) {
    checks += 1;
    if (MOT.test(rel) && !estTiers(rel) && !ANCIENS.some(([f, m]) => f === rel && m === null)) {
      failures.push(`${root}: ${rel} (chemin)`);
    }
    const raw = readFileSync(join(root, rel));
    const text = raw.toString("utf8");
    if (!Buffer.from(text, "utf8").equals(raw)) continue; // un binaire n'a pas de texte
    text.split(/\r?\n/).forEach((line, i) => {
      if (!MOT.test(line)) return;
      const r = examiner(rel, line);
      if (!r.ok) failures.push(`${root}: ${rel}:${i + 1} (${r.why}) ${line.trim().slice(0, 160)}`);
    });
  }
}

for (const f of failures.slice(0, 200)) console.log(`FAIL ${f}`);
if (failures.length > 200) console.log(`... et ${failures.length - 200} de plus`);
console.log(`${failures.length ? "FAIL" : "OK  "} aucun « team » hors de la liste blanche (${checks} fichiers parcourus, ${failures.length} occurrence(s))`);
process.exitCode = failures.length ? 1 : 0;
