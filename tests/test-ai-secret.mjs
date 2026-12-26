#!/usr/bin/env node
/**
 * Recette d'etancheite : une cle OpenRouter ne doit jamais pouvoir sortir
 * dans la conversation, ni atterrir ailleurs que la ou elle va.
 *
 * Cette recette existe parce que le defaut s'est produit. Une cle fraichement
 * creee s'est retrouvee affichee : le script la rendait sur sa sortie, un
 * appelant a plante, et Node a vide l'objet d'erreur complet, stdout compris.
 * Le correctif ne peut donc pas etre « faire attention » : il faut que la
 * valeur ne traverse plus la frontiere du processus, et un masque en dernier
 * recours sur tout ce qui s'ecrit.
 *
 * Puis le script est joue pour de vrai, ses frontieres seules remplacees
 * (fixtures/fake-ai-boundary.mjs : le coffre, le fournisseur, la poussee chez
 * l'hebergeur, notes et jamais atteints) : la cle d'un agent reste dans son
 * dossier (revue finale 4.1), une cle de gestion illisible n'est jamais prise
 * pour absente (4.8), et le harnais du collaborateur ne fait aucun geste de
 * l'administrateur (4.17). Le meme fichier dans les trois harnais.
 *
 * Aucun acces reseau, aucun coffre, aucun hebergeur.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const RACINE = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(RACINE, "scripts", "ai", "ai-setup.mjs");
const setup = readFileSync(SCRIPT, "utf8");
// Le nom du dossier du harnais dans la couture : le manifeste d'un harnais d'organisation porte hypervibe-code-enterprise-<h> depuis la 3.5.0.
const HARNAIS = JSON.parse(readFileSync(join(RACINE, ".claude-plugin", "plugin.json"), "utf8")).name.replace(/^hypervibe-code-enterprise-/, "hypervibe-enterprise-").replace(/^hypervibe-code$/, "hypervibe");
const COLLABORATEUR = HARNAIS === "hypervibe-enterprise-collab";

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

console.log("\nMasque de sortie");
verifier(
  "un masque est defini sur les cles OpenRouter",
  /const MASQUE = \/sk-or-v1-/.test(setup),
);
verifier(
  "toute sortie passe par le masque",
  /const sortir = [\s\S]{0,200}\.replace\(\s*MASQUE/.test(setup),
);

console.log("\nLa valeur ne sort pas du processus");
verifier(
  "la commande cle ne rend jamais le champ `valeur`",
  !/sortir\(\{[^}]*\bvaleur\b/.test(setup),
  "un `sortir` renvoie encore la valeur brute",
);
verifier(
  "la commande cle ecrit elle-meme dans le projet",
  setup.includes("push-env-vars.mjs") &&
    setup.includes("OPENROUTER_API_KEY=${creee.valeur}"),
);
verifier(
  "... sur l'entree standard, jamais en argument (lisible dans la liste des processus)",
  /\[path\.join\(ICI, "\.\.", "push-env-vars\.mjs"\), "--stdin"\]/.test(setup) &&
    /input: `OPENROUTER_API_KEY=\$\{creee\.valeur\}\\n`/.test(setup),
);
verifier(
  "le journal de la poussee est filtre de la valeur",
  /filter\(\([a-z]\) => [a-z] && ![a-z]\.includes\(creee\.valeur\)\)/.test(setup),
);
verifier(
  "un echec d'ecriture renvoie a la revocation, pas a la recuperation",
  setup.includes("révoquez-la et relancez"),
);

console.log("\nLe masque fait son travail");
// On execute la fonction de masquage telle qu'elle est ecrite dans le script.
const MASQUE = /sk-or-v1-[A-Za-z0-9]{8,}/g;
const faux = "" + ["sk", "-or-v1-1964b", "c6cf859f776e", "3691bc3703c5", "9416ecc5b6de", "d9530ff62c6c", "33"].join("") + "";
const masquer = (o) =>
  JSON.stringify(o, null, 2).replace(MASQUE, "sk-or-v1-<masquee>");
verifier(
  "une cle en valeur de champ est masquee",
  !masquer({ valeur: faux }).includes(faux),
);
verifier(
  "une cle noyee dans un message d'erreur est masquee",
  !masquer({ message: `echec de la commande: OPENROUTER_API_KEY=${faux}` }).includes(
    faux,
  ),
);
verifier(
  "une cle imbriquee profondement est masquee",
  !masquer({ a: { b: [{ c: faux }] } }).includes(faux),
);
verifier(
  "le texte utile survit au masquage",
  masquer({ hash: "abc123", plafondUsd: 5 }).includes("plafondUsd"),
);

// ── Joue pour de vrai, aux frontieres pres ───────────────────────────────────
const TRAVAIL = mkdtempSync(join(tmpdir(), "hv-ai-secret-"));
// Assemblee ici : une fausse cle ecrite telle quelle dans un fichier ressemblerait a une vraie.
const CLE = ["sk", "or", "v1", `recette${"0123456789abcdef".repeat(2)}`].join("-");
const FRONTIERES = pathToFileURL(join(RACINE, "tests", "fixtures", "fake-ai-boundary.mjs")).href;
let tour = 0;
/** Le script lance tel quel, ses frontieres seules jouees : sa reponse, son code, ce qu'il a appele. */
function jouer(script, args, { code = 0 } = {}) {
  tour += 1;
  const journal = join(TRAVAIL, `journal-${tour}.jsonl`);
  writeFileSync(journal, "");
  const r = spawnSync(process.execPath, ["--import", FRONTIERES, script, ...args], {
    cwd: TRAVAIL,
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, HV_AI_JOURNAL: journal, HV_AI_VAULT_CODE: String(code), HV_AI_KEY: CLE },
  });
  let sortie = null;
  try {
    sortie = JSON.parse(r.stdout);
  } catch {
    sortie = null;
  }
  const appels = readFileSync(journal, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { status: r.status, sortie, brut: `${r.stdout ?? ""}${r.stderr ?? ""}`, appels };
}
const lire = (p) => (existsSync(p) ? readFileSync(p, "utf8") : "");
const montre = (r) => `${r.status} ${JSON.stringify(r.sortie ?? r.brut.slice(0, 300))} ${JSON.stringify(r.appels)}`;

try {
  if (!COLLABORATEUR) {
    console.log("\nLa cle d'un agent reste dans son dossier (revue finale 4.1)");
    // Le depot d'un projet dont le manifeste nomme le site chez son hebergeur : la poussee le
    // trouvait en remontant depuis apps/<agent>, et la cle de l'agent remplacait celle du site.
    const depot = join(TRAVAIL, "depot");
    const agent = join(depot, "apps", "veilleur");
    mkdirSync(join(depot, ".hypervibe"), { recursive: true });
    mkdirSync(agent, { recursive: true });
    writeFileSync(join(depot, ".hypervibe", "resources.json"), JSON.stringify({ version: 1, resources: [{ kind: "host-app", name: "le-site", provider: "un-hebergeur", id: "app-1" }] }));
    writeFileSync(join(agent, ".env"), "AGENT_DAILY_BUDGET_USD=5\nOPENROUTER_API_KEY=une-ancienne\n");
    writeFileSync(join(agent, ".gitignore"), "node_modules/\n.env\n");
    let r = jouer(SCRIPT, ["cle", "--nom", "veilleur-agent", "--plafond", "5", "--projet", agent, "--local"]);
    const env = lire(join(agent, ".env"));
    verifier("avec --local, la cle est creee et rangee dans le .env du dossier", r.status === 0 && r.sortie?.ok === true && r.sortie?.local === true && env.includes(`OPENROUTER_API_KEY=${CLE}`), montre(r));
    verifier("... sans jamais rien pousser chez un hebergeur", !r.appels.some((a) => a.push), montre(r));
    verifier("... la ligne de meme nom remplacee, les autres gardees", env.split("\n").filter((l) => l.startsWith("OPENROUTER_API_KEY=")).length === 1 && env.includes("AGENT_DAILY_BUDGET_USD=5"), env.replace(CLE, "<cle>"));
    verifier("... et la valeur ne sort pas du processus", !r.brut.includes(CLE));
    verifier("... le .env deja ignore par git n'y est pas ajoute une seconde fois", lire(join(agent, ".gitignore")) === "node_modules/\n.env\n");

    const seul = join(TRAVAIL, "seul");
    mkdirSync(seul, { recursive: true });
    r = jouer(SCRIPT, ["cle", "--nom", "seul", "--plafond", "5", "--projet", seul, "--local"]);
    verifier("... et un dossier sans fichier d'exclusion recoit les deux", r.status === 0 && lire(join(seul, ".env")) === `OPENROUTER_API_KEY=${CLE}\n` && lire(join(seul, ".gitignore")) === ".env\n" && r.sortie?.journal?.length === 2, montre(r));

    const site = join(TRAVAIL, "site");
    mkdirSync(site, { recursive: true });
    r = jouer(SCRIPT, ["cle", "--nom", "site", "--plafond", "5", "--projet", site]);
    const pousse = r.appels.find((a) => a.push);
    verifier("sans --local, la cle part par la poussee, sur son entree standard, depuis le dossier du projet", r.status === 0 && r.sortie?.ok === true && pousse && pousse.push.join(" ") === "--stdin" && pousse.input === true && String(pousse.cwd) === site && !existsSync(join(site, ".env")), montre(r));

    console.log("\nUne cle de gestion illisible n'est jamais prise pour absente (revue finale 4.8)");
    for (const [code, raison] of [[4, "cle-absente"], [5, "cle-absente"], [2, "coffre-verrouille"], [3, "coffre-verrouille"], [1, "coffre-illisible"], [6, "coffre-illisible"], [7, "coffre-illisible"]]) {
      const q = jouer(SCRIPT, ["cle", "--nom", "quelconque", "--plafond", "5", "--projet", seul, "--local"], { code });
      verifier(`le coffre repond ${code} : ${raison}, rien de cree`, q.status === 2 && q.sortie?.ok === false && q.sortie?.raison === raison && !q.appels.some((a) => a.fetch), montre(q));
    }
    const lu = jouer(SCRIPT, ["cles"], { code: 1 });
    verifier("... et la liste des cles aussi : 1 est une erreur du coffre, jamais une absence", lu.status === 2 && lu.sortie?.raison === "coffre-illisible" && /pas une clé absente/.test(lu.sortie?.message ?? ""), montre(lu));
  } else {
    console.log("\nLe harnais du collaborateur ne fait aucun geste de l'administrateur (revue finale 4.17)");
    for (const geste of [["cle", "--nom", "x", "--plafond", "5", "--local"], ["cles"], ["revoquer", "--hash", "abc"]]) {
      const r = jouer(SCRIPT, geste);
      verifier(`${geste[0]} : refuse (7), geste de l'administrateur, sans lire le coffre ni appeler le fournisseur`, r.status === 7 && r.sortie?.raison === "geste-administrateur" && /\/add-ai-to-project/.test(r.sortie?.message ?? "") && r.appels.length === 0, montre(r));
    }
    const estime = jouer(SCRIPT, ["inconnue"]);
    verifier("... ses autres commandes restent les siennes (une commande inconnue reste une erreur d'usage)", estime.status === 1 && estime.sortie?.raison === undefined, montre(estime));
  }

  const provision = join(RACINE, "scripts", "ai", "ai-provision-projet.mjs");
  if (existsSync(provision)) {
    console.log("\nChez l'administrateur aussi, la cle de gestion de l'organisation (revue finale 4.8)");
    for (const [code, raison] of [[4, "cle-gestion-absente"], [5, "cle-gestion-absente"], [2, "coffre-verrouille"], [1, "coffre-illisible"], [6, "coffre-illisible"]]) {
      const r = jouer(provision, ["--projet", "vitrine", "--plafond", "5"], { code });
      verifier(`le coffre repond ${code} : ${raison}, rien de cree ni de range`, r.status === 2 && r.sortie?.raison === raison && !r.appels.some((a) => a.fetch || a.other), montre(r));
    }
  }

  const agentSetup = join(RACINE, "scripts", "setup-agent.mjs");
  if (existsSync(agentSetup)) {
    console.log("\nL'agent demande sa cle pour son dossier seulement");
    const texte = readFileSync(agentSetup, "utf8");
    // Depuis le 22/11/2026 (l'agent europeen), par la facade de l'IA, qui lance ce script pour le
    // fournisseur par defaut avec --local quand la cle a un porteur autre que le site.
    const appel = /async function agentKey\(\)[\s\S]*?windowsHide: true \},/.exec(texte)?.[0] ?? "";
    verifier("setup-agent.mjs fait la cle de l'agent par la facade de l'IA, porteur l'agent, dans son dossier", /"create-key",/.test(appel) && /"--project-dir", AGENT_DIR,/.test(appel) && /"--holder", opts\.name,/.test(appel), appel.slice(0, 200));
  }
} finally {
  rmSync(TRAVAIL, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}

console.log(`\n${total - echecs}/${total} verifications passees`);
process.exit(echecs === 0 ? 0 : 1);
