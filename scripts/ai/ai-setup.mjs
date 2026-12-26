#!/usr/bin/env node
/**
 * Outil en ligne de commande de la skill `/add-ai`.
 *
 *   node ai-setup.mjs modeles --gamme eco
 *   node ai-setup.mjs estimer --gamme eco --profil chat --par-jour 50
 *   node ai-setup.mjs cle --nom mon-projet --plafond 10 [--reset-quotidien] [--projet <dossier>] [--local]
 *   node ai-setup.mjs cles
 *   node ai-setup.mjs revoquer --hash <hash>
 *
 * `cle` pose la clé dans le .env du dossier `--projet` et chez l'hébergeur de son site ;
 * avec `--local`, dans le .env de ce dossier seulement, jamais chez un hébergeur.
 *
 * Sort du JSON sur stdout (la skill le lit), et rien d'autre : les messages
 * destinés à l'humain passent par la skill, pas par ce script.
 *
 * Codes de sortie : 0 succès, 1 erreur d'usage, 2 le coffre (`raison` dit
 * lequel : `coffre-verrouille`, `cle-absente`, ou `coffre-illisible` quand sa
 * réponse n'est ni une clé ni une absence), 3 catalogue ou API OpenRouter
 * injoignable, 7 geste de l'administrateur (`cle`, `cles` et `revoquer` dans le
 * harnais du collaborateur, qui ne tient pas la clé de gestion).
 */

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { dotenvLine } from "../_env-line.mjs";
import {
  candidats,
  creerCleProjet,
  GAMMES,
  listerCles,
  PROFILS,
  supprimerCle,
  tableauEstimation,
} from "./openrouter.mjs";

const ICI = path.dirname(fileURLToPath(import.meta.url));
const VAULT = path.join(ICI, "..", "vault", "vault.mjs");

/** Le harnais qui porte ce script (le même fichier dans les trois). Celui du
 *  collaborateur ne tient jamais la clé de gestion : c'est celle de
 *  l'organisation, dans l'espace de son administrateur (revue finale 4.17). */
const HARNAIS = (() => {
  try {
    return String(JSON.parse(readFileSync(path.join(ICI, "..", "..", ".claude-plugin", "plugin.json"), "utf8")).name ?? "");
  } catch {
    return "";
  }
})();
/** Ce qui lit la clé de gestion : des gestes de l'administrateur, en équipe. */
const GESTES_DE_LA_CLE_DE_GESTION = ["cle", "cles", "revoquer"];

const args = process.argv.slice(2);
const commande = args[0];

function opt(nom, defaut = null) {
  const i = args.indexOf(`--${nom}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--")
    ? args[i + 1]
    : defaut;
}
const drapeau = (nom) => args.includes(`--${nom}`);

/**
 * Toute clé ressemblant à un secret OpenRouter, où qu'elle se trouve dans ce
 * qu'on s'apprête à écrire.
 *
 * Ce filet existe parce qu'il a servi : une clé fraîchement créée s'est
 * retrouvée affichée dans une conversation, parce qu'un appelant a planté et
 * que Node a vidé l'objet d'erreur complet, stdout compris. Un secret ne doit
 * pas dépendre du fait que personne ne se trompe en aval.
 */
const MASQUE = /sk-or-v1-[A-Za-z0-9]{8,}/g;

const sortir = (objet, code = 0) => {
  const texte = JSON.stringify(objet, null, 2).replace(
    MASQUE,
    "sk-or-v1-<masquee>",
  );
  process.stdout.write(texte + "\n");
  process.exit(code);
};

/**
 * La clé de management, lue dans le coffre. C'est une clé GLOBALE, partagée
 * entre projets : elle n'a rien à faire dans un `.env`, et l'utilisateur n'a
 * jamais à la manipuler après l'avoir déposée une fois.
 */
function cleGestion() {
  try {
    return execFileSync("node", [VAULT, "get", "OPENROUTER", "management_key"], {
      encoding: "utf8",
    }).trim();
  } catch (e) {
    const code = e.status;
    if (code === 2 || code === 3) {
      sortir(
        {
          ok: false,
          raison: "coffre-verrouille",
          message:
            "Le coffre est verrouillé ou expiré : ouvrez-le puis relancez (voir _ensure-vault).",
        },
        2,
      );
    }
    // Absente, seulement quand le coffre l'a dit : l'élément (4) ou son champ (5).
    if (code === 4 || code === 5) {
      sortir(
        {
          ok: false,
          raison: "cle-absente",
          message:
            "Aucune clé de management OpenRouter dans le coffre (item OPENROUTER, champ management_key).",
        },
        2,
      );
    }
    // Toute autre réponse (une erreur du coffre, un coffre qui ne sait pas lire,
    // aucun module de coffre) n'est pas une absence : la mise en place rangerait
    // une seconde clé de gestion par-dessus la première, qui resterait valide
    // chez le fournisseur sans que personne ne la retire (revue finale 4.8).
    const dit = String(e.stderr ?? "").trim().split("\n")[0].slice(0, 200);
    sortir(
      {
        ok: false,
        raison: "coffre-illisible",
        code: code ?? null,
        message: `Le coffre n'a pas pu être lu (code ${code ?? "inconnu"}${dit ? ` : ${dit}` : ""}) : ce n'est pas une clé absente, rien n'a été créé. Ne refaites pas la mise en place : réglez ce que dit le coffre, puis relancez.`,
      },
      2,
    );
  }
}

/** Une ligne du .env d'un dossier, écrite comme la partie locale de
 *  push-env-vars.mjs : la ligne de même nom remplacée, les autres gardées, la
 *  valeur écrite comme le chargeur du site la relira (_env-line.mjs), le .env
 *  ignoré par git. Rend le journal, jamais la valeur. */
function ecrireLocal(dossier, nom, valeur) {
  const fichier = path.join(dossier, ".env");
  const ligne = dotenvLine(nom, valeur);
  const avant = existsSync(fichier) ? readFileSync(fichier, "utf8") : "";
  const gardees = avant.split("\n").filter((l) => {
    const m = l.match(/^([A-Za-z_][A-Za-z0-9_]*)=/);
    return !m || m[1] !== nom;
  });
  while (gardees.length > 0 && gardees[gardees.length - 1].trim() === "") gardees.pop();
  gardees.push(ligne);
  writeFileSync(fichier, gardees.join("\n") + "\n");
  const journal = ["[env] Updated .env (1 var)"];
  const ignore = path.join(dossier, ".gitignore");
  const gi = existsSync(ignore) ? readFileSync(ignore, "utf8") : "";
  if (!gi.split("\n").some((l) => l.trim() === ".env")) {
    writeFileSync(ignore, gi + (gi.length === 0 || gi.endsWith("\n") ? "" : "\n") + ".env\n");
    journal.push("[env] Added .env to .gitignore");
  }
  return journal;
}

async function principal() {
  // Le collaborateur sous l'un de ses trois noms (Hypervibe Code Enterprise depuis la 3.5.0, celui de la 2.5.0, le plus ancien).
  if (/^hypervibe-(?:code-enterprise|enterprise|team)-collab$/.test(HARNAIS) && GESTES_DE_LA_CLE_DE_GESTION.includes(commande)) {
    sortir(
      {
        ok: false,
        raison: "geste-administrateur",
        message:
          "Créer, lister ou révoquer une clé d'IA est un geste de l'administrateur de l'organisation, qui tient sa clé de gestion : ce poste ne la tient pas, et rien n'a été fait. La clé du projet vient de l'administrateur (/add-ai-to-project), puis de /pull-project-secrets.",
      },
      7,
    );
  }
  switch (commande) {
    case "modeles": {
      const gamme = opt("gamme", "eco");
      if (!GAMMES[gamme]) {
        sortir({ ok: false, message: `Gamme inconnue : ${gamme}` }, 1);
      }
      const liste = await candidats(gamme, {
        limite: Number(opt("limite", "6")),
      });
      sortir({
        ok: true,
        gamme,
        libelle: GAMMES[gamme].libelle,
        usage: GAMMES[gamme].usage,
        modeles: liste,
      });
      break;
    }

    case "estimer": {
      const gamme = opt("gamme", "eco");
      const profil = opt("profil", "chat");
      const parJour = Number(opt("par-jour", "50"));
      if (!PROFILS[profil]) {
        sortir(
          {
            ok: false,
            message: `Profil inconnu : ${profil}. Attendus : ${Object.keys(PROFILS).join(", ")}`,
          },
          1,
        );
      }
      const tableau = await tableauEstimation({
        gamme,
        profil,
        appelsParJour: parJour,
      });
      // Le plafond suggéré arrondit au-dessus du coût mensuel estimé : il doit
      // laisser respirer un mois normal, et couper un mois anormal.
      const pire = Math.max(0, ...tableau.lignes.map((l) => l.parMoisNum));
      const plafondSuggere = Math.max(5, Math.ceil((pire * 2) / 5) * 5);
      sortir({ ok: true, ...tableau, plafondSuggere });
      break;
    }

    case "cle": {
      const nom = opt("nom");
      const plafond = Number(opt("plafond", "0"));
      if (!nom || !(plafond > 0)) {
        sortir(
          {
            ok: false,
            message:
              "Usage : cle --nom <projet> --plafond <dollars> [--reset-quotidien]",
          },
          1,
        );
      }
      // Le prefixe situe la cle parmi les autres du compte, mais un projet qui
      // s'appelle deja « hypervibe » n'a pas besoin de s'appeler deux fois.
      const etiquette = nom.startsWith("hypervibe") ? nom : `hypervibe-${nom}`;
      const creee = await creerCleProjet({
        cleGestion: cleGestion(),
        nom: etiquette,
        plafondUsd: plafond,
        resetQuotidien: drapeau("reset-quotidien"),
      });

      // La valeur ne SORT PAS de ce processus : le script la pose lui-même
      // dans le .env du projet et chez son hébergeur, puis ne rend que de quoi en
      // parler. Aucun appelant n'a besoin de la voir, donc aucun appelant ne
      // peut la divulguer, y compris en plantant.
      // Sur l'entrée standard, jamais en argument : un argument se lit dans la liste des
      // processus par tout ce qui tourne sur la machine.
      const projet = opt("projet", process.cwd());
      // `--local` : le .env de ce dossier seulement, jamais l'hébergeur. C'est la
      // clé propre d'un programme à part : son dossier, apps/<agent>, n'a
      // pas de site chez un hébergeur, mais la poussée y lisait le manifeste du
      // dépôt en remontant jusqu'à sa racine, trouvait celui du SITE, et la clé
      // de l'agent y remplaçait la sienne, en production (revue finale 4.1).
      if (drapeau("local")) {
        let journal;
        try {
          journal = ecrireLocal(projet, "OPENROUTER_API_KEY", creee.valeur);
        } catch {
          sortir({
            ok: false,
            hash: creee.hash,
            plafondUsd: creee.plafondUsd,
            nom: etiquette,
            installeeDans: projet,
            local: true,
            journal: [],
            message:
              "La clé est créée mais n'a pas pu être écrite dans le projet. Elle est visible sur openrouter.ai/settings/keys : révoquez-la et relancez plutôt que de la récupérer à la main.",
          });
        }
        sortir({
          ok: true,
          hash: creee.hash,
          plafondUsd: creee.plafondUsd,
          nom: etiquette,
          installeeDans: projet,
          local: true,
          journal,
        });
      }
      const pousse = spawnSync(
        process.execPath,
        [path.join(ICI, "..", "push-env-vars.mjs"), "--stdin"],
        { encoding: "utf8", cwd: projet, input: `OPENROUTER_API_KEY=${creee.valeur}\n` },
      );
      const journal = (pousse.stdout ?? "")
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !l.includes(creee.valeur));

      sortir({
        ok: pousse.status === 0,
        hash: creee.hash,
        plafondUsd: creee.plafondUsd,
        nom: etiquette,
        installeeDans: projet,
        journal,
        ...(pousse.status === 0
          ? {}
          : {
              message:
                "La clé est créée mais n'a pas pu être écrite dans le projet. Elle est visible sur openrouter.ai/settings/keys : révoquez-la et relancez plutôt que de la récupérer à la main.",
            }),
      });
      break;
    }

    case "cles": {
      const liste = await listerCles(cleGestion());
      sortir({
        ok: true,
        cles: liste.map((k) => ({
          nom: k.name,
          hash: k.hash,
          plafond: k.limit,
          restant: k.limit_remaining,
          desactivee: k.disabled ?? false,
        })),
      });
      break;
    }

    case "revoquer": {
      // La révocation ferme le robinet d'une clé compromise ou d'un projet
      // supprimé. Le hash vient de `cles` ou de la sortie de `cle` : il
      // identifie la clé, il ne permet pas de s'en servir.
      const hash = opt("hash");
      if (!hash) {
        sortir(
          { ok: false, message: "Usage : revoquer --hash <hash>" },
          1,
        );
      }
      await supprimerCle(cleGestion(), hash);
      sortir({ ok: true, hash, revoquee: true });
      break;
    }

    default:
      sortir(
        {
          ok: false,
          message:
            "Commandes : modeles | estimer | cle | cles | revoquer (voir l'en-tête du script).",
        },
        1,
      );
  }
}

principal().catch((e) => {
  sortir({ ok: false, message: e.message }, 3);
});
