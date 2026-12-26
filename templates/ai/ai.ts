import { db } from "~/server/db";
import { aiUsage } from "~/server/db/schema";
import { env } from "~/env.js";

/**
 * Le point de passage unique vers l'IA de cette application.
 *
 * Tout appel de modèle passe par ici, et jamais par un `fetch` écrit à côté :
 * c'est ce qui garantit qu'aucun appel n'échappe au plafond de jetons, au
 * journal des coûts ni à la politique de confidentialité. Ajouter une
 * fonctionnalité intelligente veut dire ajouter une entrée dans `MODELES`,
 * pas ouvrir une nouvelle route vers le fournisseur.
 *
 * Le fournisseur (__AI_FOURNISSEUR__) parle le format d'OpenAI : changer de
 * modèle est une chaîne de caractères à changer, pas une migration de
 * bibliothèque. Sa clé est plafonnée hors de ce code (chez lui, ou par le
 * budget posé dans sa console) : même une boucle infinie ne dépasse pas le
 * budget.
 */

/** L'adresse du fournisseur, écrite à l'installation de ce fichier. */
const API = "__AI_BASE_URL__";

/**
 * Les champs que le fournisseur ajoute à chaque requête, écrits à
 * l'installation : la politique de confidentialité appliquée à chaque appel
 * quand elle passe par la requête (le refus des fournisseurs qui
 * s'entraînent sur ce qui passe, un routage restreint à des fournisseurs
 * nommés), et la demande du coût réel dans la réponse. Vide quand le
 * fournisseur garantit tout cela lui-même.
 */
const EXTRAS: Record<string, unknown> = __AI_EXTRAS__;

/** Des en-têtes propres au fournisseur (le nom de l'application dans ses statistiques). */
const EN_TETES: Record<string, string> = __AI_EN_TETES__;

/** Le champ qui borne la réponse : son nom change d'un fournisseur à l'autre. */
const CHAMP_JETONS = "__AI_CHAMP_JETONS__";

/** Faux quand les modèles du fournisseur refusent une température : elle n'est alors pas envoyée. */
const TEMPERATURE_ACCEPTEE = __AI_TEMPERATURE__;

/** La devise des coûts de ce fichier, celle du fournisseur. */
const DEVISE = "__AI_DEVISE__";

/**
 * Le prix de chaque modèle, au million de jetons, lu dans le catalogue du
 * fournisseur le __AI_PRIX_DATE__, quand le fournisseur ne rapporte pas le
 * coût de chaque appel dans sa réponse. `null` quand il le rapporte : le coût
 * vient alors de lui, et il n'est jamais recalculé ici. Un prix change : le
 * relire au catalogue quand le fournisseur le change (`ai.mjs prices`).
 */
const PRIX: Record<string, { entree: number; sortie: number }> | null = __AI_PRIX__;

/** Où relever le plafond de la clé. */
const PAGE_PLAFOND = "__AI_PAGE_PLAFOND__";

/**
 * Le modèle de chaque usage, et le nombre de jetons qu'il a le droit de
 * produire. `maxTokens` n'est pas une optimisation : c'est la borne qui évite
 * qu'une réponse partie en boucle coûte cent fois le prix d'une réponse
 * normale.
 */
export const MODELES = {
  // __MODELES__
} as const;

export type UsageIA = keyof typeof MODELES;

interface Message {
  role: "system" | "user" | "assistant";
  content: string;
}

interface OptionsAppel {
  usage: UsageIA;
  messages: Message[];
  /** Qui déclenche l'appel, pour le journal des coûts. NULL = tâche de fond. */
  userId?: string | null;
  /** Température : 0 pour classer ou extraire, 0.7 pour rédiger. Ignorée si le fournisseur la refuse. */
  temperature?: number;
  signal?: AbortSignal;
}

function corps(o: OptionsAppel, modele: string, maxTokens: number) {
  return {
    model: modele,
    messages: o.messages,
    [CHAMP_JETONS]: maxTokens,
    ...(TEMPERATURE_ACCEPTEE ? { temperature: o.temperature ?? 0.3 } : {}),
    ...EXTRAS,
  };
}

function enTetes() {
  return {
    Authorization: `Bearer ${env.__AI_CLE_ENV__}`,
    "Content-Type": "application/json",
    ...EN_TETES,
  };
}

/** Le coût d'un appel : celui que rapporte le fournisseur, sinon celui des prix du catalogue. */
function coutDe(modele: string, rapporte: number | undefined, tokensEntree: number, tokensSortie: number) {
  if (typeof rapporte === "number") return { cout: rapporte, source: "fournisseur" as const };
  const p = PRIX?.[modele];
  if (!p) return { cout: 0, source: "inconnu" as const };
  return { cout: (tokensEntree * p.entree + tokensSortie * p.sortie) / 1_000_000, source: "catalogue" as const };
}

/**
 * Enregistre ce que l'appel a coûté, dans la devise du fournisseur.
 *
 * Un tableau de bord qui ment sur la dépense est pire que pas de tableau de
 * bord : le coût est celui du fournisseur quand il le donne, sinon celui des
 * prix datés ci-dessus, et la ligne dit lequel (`coutSource`).
 */
async function journaliser(champs: {
  usage: string;
  modele: string;
  userId: string | null;
  tokensEntree: number;
  tokensSortie: number;
  cout: number;
  coutSource: string;
}) {
  try {
    const { cout, ...reste } = champs;
    // La colonne stocke des MILLIONIÈMES de la devise : un appel coûte souvent
    // 0,0002, qu'un arrondi au centime ramènerait à zéro, et le total du mois
    // vaudrait zéro lui aussi.
    await db.insert(aiUsage).values({ ...reste, devise: DEVISE, coutMicroUsd: Math.round(cout * 1_000_000) });
  } catch (e) {
    // Un journal en panne ne doit jamais faire échouer la fonctionnalité.
    console.error("[ia] coût non enregistré:", e);
  }
}

interface ReponseIA {
  texte: string;
  /** Dans la devise du fournisseur (`devise`). */
  cout: number;
  devise: string;
  tokensEntree: number;
  tokensSortie: number;
}

/** 402 ou 429 au plafond : ce n'est pas une panne, c'est le garde-fou qui fait son travail. */
function plafondAtteint(status: number, detail: string) {
  return status === 402 || (status === 429 && /budget|quota|limit/i.test(detail));
}
const MESSAGE_PLAFOND = `Le budget IA du mois est épuisé. Relevez le plafond de la clé (${PAGE_PLAFOND}) pour reprendre.`;

/** Un appel complet, attendu jusqu'au bout. Pour classer, extraire, rédiger. */
export async function appelerIA(o: OptionsAppel): Promise<ReponseIA> {
  const { modele, maxTokens } = MODELES[o.usage];
  const res = await fetch(`${API}/chat/completions`, {
    method: "POST",
    headers: enTetes(),
    body: JSON.stringify(corps(o, modele, maxTokens)),
    signal: o.signal,
  });

  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    if (plafondAtteint(res.status, detail)) throw new Error(MESSAGE_PLAFOND);
    throw new Error(`Appel IA refusé (HTTP ${res.status}) : ${detail}`);
  }

  const data = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
    usage?: { cost?: number; prompt_tokens?: number; completion_tokens?: number };
  };

  const tokensEntree = data.usage?.prompt_tokens ?? 0;
  const tokensSortie = data.usage?.completion_tokens ?? 0;
  const { cout, source } = coutDe(modele, data.usage?.cost, tokensEntree, tokensSortie);

  await journaliser({ usage: o.usage, modele, userId: o.userId ?? null, tokensEntree, tokensSortie, cout, coutSource: source });

  return { texte: data.choices?.[0]?.message?.content ?? "", cout, devise: DEVISE, tokensEntree, tokensSortie };
}

/**
 * Un appel diffusé mot à mot, pour une conversation.
 *
 * Les jetons (et le coût, quand le fournisseur le donne) n'arrivent qu'au
 * tout dernier message du flux : on les lit là, une fois la réponse terminée,
 * et on les journalise comme les autres. Sans ça, le chat serait précisément
 * la fonctionnalité la plus utilisée et la seule absente du tableau des
 * dépenses.
 */
export async function diffuserIA(o: OptionsAppel): Promise<ReadableStream<Uint8Array>> {
  const { modele, maxTokens } = MODELES[o.usage];
  const res = await fetch(`${API}/chat/completions`, {
    method: "POST",
    headers: enTetes(),
    // `stream_options` : le décompte des jetons dans le dernier message du flux.
    body: JSON.stringify({ ...corps(o, modele, maxTokens), stream: true, stream_options: { include_usage: true } }),
    signal: o.signal,
  });

  if (!res.ok || !res.body) {
    const detail = res.ok ? "" : (await res.text()).slice(0, 300);
    if (plafondAtteint(res.status, detail)) throw new Error(MESSAGE_PLAFOND);
    throw new Error(`Appel IA refusé (HTTP ${res.status}).`);
  }

  const source = res.body.getReader();
  const decodeur = new TextDecoder();
  const encodeur = new TextEncoder();
  let tampon = "";
  let rapporte: number | undefined;
  let tEntree = 0;
  let tSortie = 0;

  return new ReadableStream({
    async pull(controleur) {
      // `pull` n'est rappelé que s'il a donné quelque chose : on lit donc
      // jusqu'au prochain mot ou jusqu'à la fin. Un paquet sans texte (le
      // premier message, une attente, le décompte final) arrêterait sinon la
      // conversation sur place.
      let donne = false;
      while (!donne) {
        const { done, value } = await source.read();
        tampon += done ? decodeur.decode() : decodeur.decode(value, { stream: true });
        const lignes = tampon.split("\n");
        // La dernière ligne peut être coupée en plein milieu : on la garde pour
        // le tour suivant plutôt que de la parser à moitié.
        tampon = done ? "" : (lignes.pop() ?? "");

        for (const ligne of lignes) {
          if (!ligne.startsWith("data: ")) continue;
          const charge = ligne.slice(6).trim();
          if (charge === "[DONE]") continue;
          try {
            const evenement = JSON.parse(charge) as {
              choices?: { delta?: { content?: string } }[];
              usage?: { cost?: number; prompt_tokens?: number; completion_tokens?: number };
            };
            const morceau = evenement.choices?.[0]?.delta?.content;
            if (morceau) {
              controleur.enqueue(encodeur.encode(morceau));
              donne = true;
            }
            if (evenement.usage) {
              rapporte = evenement.usage.cost ?? rapporte;
              tEntree = evenement.usage.prompt_tokens ?? tEntree;
              tSortie = evenement.usage.completion_tokens ?? tSortie;
            }
          } catch {
            // Un fragment illisible ne doit pas interrompre la conversation.
          }
        }

        if (done) {
          const { cout, source: d } = coutDe(modele, rapporte, tEntree, tSortie);
          await journaliser({ usage: o.usage, modele, userId: o.userId ?? null, tokensEntree: tEntree, tokensSortie: tSortie, cout, coutSource: d });
          controleur.close();
          return;
        }
      }
    },
    cancel() {
      void source.cancel();
    },
  });
}
