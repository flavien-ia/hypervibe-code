#!/usr/bin/env node
/**
 * Recette : lire l'URL de production dans la sortie de `vercel --prod`.
 *
 * Cette recette existe parce que le défaut s'est produit (cafe-lumen,
 * 2026-09-10). La CLI Vercel 59 aligne ses libellés en colonnes, sans
 * deux-points, et fait précéder la ligne de production des séquences ANSI de
 * son indicateur d'attente. L'ancienne expression cherchait « Aliased: » et
 * « Production: », ne trouvait rien, et /bootstrap retombait sur
 * https://<nom>.vercel.app, faux dès que ce nom est déjà pris sur Vercel.
 *
 * Aucun accès réseau : on rejoue des sorties réelles de la CLI.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deploymentUrl, parseDeployOutput, stripAnsi } from "../scripts/host/providers/vercel/deploy-output.mjs";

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
const egal = (nom, obtenu, attendu) =>
  verifier(nom, obtenu === attendu, `obtenu ${JSON.stringify(obtenu)}, attendu ${JSON.stringify(attendu)}`);

console.log("\nCLI Vercel 59 (sortie réelle du /bootstrap de cafe-lumen)");
const cli59 = [
  "Build Completed in /vercel/output [40s]",
  "Deploying outputs...",
  "\x1b[2K\x1b[1A\x1b[2K\x1b[G  Production      https://cafe-lumen-48qzncdlj-studio-acme.vercel.app",
  "Completing…",
  "▲ Aliased         https://cafe-lumen.vercel.app",
  "",
].join("\n");
const r59 = parseDeployOutput(cli59);
egal("alias lu malgré l'absence de deux-points", r59.aliasUrl, "https://cafe-lumen.vercel.app");
egal(
  "URL de production lue malgré les séquences ANSI",
  r59.productionUrl,
  "https://cafe-lumen-48qzncdlj-studio-acme.vercel.app",
);

console.log("\nAnciennes CLI (libellés avec deux-points)");
const ancienne = parseDeployOutput(
  [
    "🔍  Inspect: https://vercel.com/studio/proj/8Hk2 [2s]",
    "✅  Production: https://proj-a1b2c3-studio.vercel.app [41s]",
    "🔗  Aliased: https://proj.vercel.app [41s]",
  ].join("\n"),
);
egal("alias", ancienne.aliasUrl, "https://proj.vercel.app");
egal("production", ancienne.productionUrl, "https://proj-a1b2c3-studio.vercel.app");

console.log("\nCouleurs et liens de terminal autour de l'URL");
egal(
  "URL colorée (sortie dans un terminal)",
  parseDeployOutput("▲ Aliased         \x1b[36mhttps://proj.vercel.app\x1b[39m\n").aliasUrl,
  "https://proj.vercel.app",
);
egal(
  "lien de terminal OSC 8",
  parseDeployOutput("▲ Aliased  \x1b]8;;https://proj.vercel.app\x07https://proj.vercel.app\x1b]8;;\x07\n").aliasUrl,
  "https://proj.vercel.app",
);
egal("stripAnsi retire les séquences du spinner", stripAnsi("\x1b[2K\x1b[1A\x1b[2K\x1b[GProduction"), "Production");

console.log("\nCe qui ne doit pas passer pour une URL de production");
const inspectSeul = parseDeployOutput("🔍  Inspect: https://vercel.com/studio/proj/8Hk2 [2s]\n");
verifier("la page Inspect n'est ni un alias ni une production", inspectSeul.aliasUrl === null && inspectSeul.productionUrl === null);
egal("un domaine qui imite vercel.app est refusé", parseDeployOutput("▲ Aliased  https://proj.vercel.app.example.com\n").aliasUrl, null);
const sansAlias = parseDeployOutput("  Production      https://proj-x1-studio.vercel.app\n");
verifier(
  "sans ligne Aliased, seul le déploiement est lu",
  sansAlias.aliasUrl === null && sansAlias.productionUrl === "https://proj-x1-studio.vercel.app",
);

console.log("\nCLI lancée par un agent : un rapport JSON sur stdout (sorties réelles des CLI 59 et 69, 2026-12-11)");
const rapport = (url, productionUrl) =>
  JSON.stringify(
    {
      status: "ok",
      deployment: { id: "dpl_x", url, productionUrl, inspectorUrl: "https://vercel.com/studio/proj/x", readyState: "READY" },
      message: `Deployment ${url.slice(8)} ready.`,
      next: [{ command: `vercel inspect ${url.slice(8)}`, when: "Inspect deployment" }],
    },
    null,
    2,
  );
const apercu = "https://proj-bt009qcmg-studio.vercel.app";
const prod = "https://proj-cm7qq71io-studio.vercel.app";
egal("aperçu : l'adresse vient du rapport", deploymentUrl(rapport(apercu, null), `\x1b[2K\x1b[G  Preview         ${apercu}\n`), apercu);
egal("aperçu : le rapport suffit, sans aucun libellé", deploymentUrl(rapport(apercu, null), ""), apercu);
egal(
  "production : l'adresse du déploiement, pas son alias",
  deploymentUrl(rapport(prod, "https://proj.vercel.app"), `  Production      ${prod}\n▲ Aliased         https://proj.vercel.app\n`),
  prod,
);
egal("aperçu : rapport illisible, le libellé Preview prend le relais", deploymentUrl('{ "status": "ok", ', `  Preview         ${apercu}\n`), apercu);
egal("hors agent : l'adresse nue sur stdout", deploymentUrl(`${apercu}\n`, ""), apercu);
egal("un rapport qui nomme un autre domaine est refusé", deploymentUrl(rapport("https://proj.vercel.app.example.com", null), ""), null);
egal("aucune adresse : null", deploymentUrl("", "Error: rien"), null);

console.log("\nLe module de l'hébergeur passe par ce parseur");
const module = readFileSync(join(RACINE, "scripts", "host", "providers", "vercel", "index.mjs"), "utf8");
verifier(
  "importe deploymentUrl",
  /import \{[^}]*deploymentUrl[^}]*\} from "\.\/deploy-output\.mjs"/.test(module),
);
verifier("n'exige plus « Aliased: » ni « Production: »", !/Aliased:\\s\+|Production:\\s\+/.test(module));
const bootstrap = readFileSync(join(RACINE, "scripts", "bootstrap-init.mjs"), "utf8");
verifier("/bootstrap lit l'adresse chez l'hébergeur, plus dans la sortie d'une commande", !/parseDeployOutput/.test(bootstrap) && /module\.address\(/.test(bootstrap));

console.log(`\n${total - echecs}/${total} vérifications passent`);
if (echecs) process.exit(1);
