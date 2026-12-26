import { eq, sql } from "drizzle-orm";
import { db } from "~/server/db";
import { aiRun, type EtapeFaite } from "~/server/db/schema";

/**
 * Quelques étapes connues d'avance, jouées dans l'ordre quand un événement arrive.
 *
 * Tout tourne dans une fonction du site : le total doit donc tenir dans la durée
 * que l'hébergeur lui accorde. Une étape qui appelle un service (le modèle, une
 * API) est retentée une fois ; une étape qui agit (un email, un paiement) ne l'est
 * que si la rejouer est sans danger. Chaque passage laisse une ligne en base, avec
 * ce que chaque étape a donné et l'erreur qui l'a arrêtée : c'est là qu'on regarde
 * quand « il ne s'est rien passé ».
 */

type Options = {
  /** Le nom de l'enchaînement, tel qu'on le lira dans la trace. */
  nom: string;
  /** L'identifiant de l'événement, quand il en a un : le même événement reçu deux fois (un
   *  service qui renvoie son webhook) n'est alors traité qu'une fois. */
  evenement?: string;
};

type Etape = <T>(nom: string, faire: () => Promise<T>, options?: { retenter?: boolean }) => Promise<T>;

export type Passage<T> = { statut: "fait"; resultat: T } | { statut: "deja-recu" };

const PAUSE_MS = 2000;
const dire = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

/** Ouvre la trace du passage. Rend null quand cet événement est déjà traité, ou en cours. */
async function ouvrir({ nom, evenement }: Options): Promise<number | null> {
  const cle = evenement ? `${nom}:${evenement}` : null;
  const [neuf] = await db.insert(aiRun).values({ nom, cle, statut: "en-cours", etapes: [] }).onConflictDoNothing().returning({ id: aiRun.id });
  if (neuf) return neuf.id;
  // L'événement est connu : on ne le reprend que si son passage a échoué, ou s'est arrêté net il y
  // a plus d'une demi-heure (une fonction coupée par l'hébergeur ne ferme pas sa trace). La
  // condition est dans la mise à jour elle-même, pour que deux renvois simultanés n'en reprennent
  // qu'un.
  const [repris] = await db
    .update(aiRun)
    .set({ statut: "en-cours", etapes: [], erreur: null, commenceLe: sql`now()`, finiLe: null })
    .where(
      sql`${aiRun.cle} = ${cle} and (${aiRun.statut} = 'echec' or (${aiRun.statut} = 'en-cours' and ${aiRun.commenceLe} < now() - interval '30 minutes'))`,
    )
    .returning({ id: aiRun.id });
  return repris?.id ?? null;
}

export async function enchainer<T>(options: Options, derouler: (etape: Etape) => Promise<T>): Promise<Passage<T>> {
  const id = await ouvrir(options);
  if (id === null) return { statut: "deja-recu" };

  const etapes: EtapeFaite[] = [];
  const etape: Etape = async (nom, faire, { retenter = false } = {}) => {
    const debut = Date.now();
    for (let essai = 1; ; essai++) {
      try {
        const rendu = await faire();
        etapes.push({ nom, ok: true, essais: essai, ms: Date.now() - debut });
        return rendu;
      } catch (e) {
        if (retenter && essai === 1) {
          await new Promise((r) => setTimeout(r, PAUSE_MS));
          continue;
        }
        etapes.push({ nom, ok: false, essais: essai, ms: Date.now() - debut, erreur: dire(e) });
        throw e;
      }
    }
  };

  // La fin vient de l'horloge de la base, comme le début : avec celle du site, un passage court
  // pourrait finir avant d'avoir commencé.
  const fermer = (statut: "fait" | "echec", erreur: string | null) =>
    db.update(aiRun).set({ statut, etapes, erreur, finiLe: sql`now()` }).where(eq(aiRun.id, id));

  try {
    const resultat = await derouler(etape);
    await fermer("fait", null);
    return { statut: "fait", resultat };
  } catch (e) {
    await fermer("echec", dire(e));
    throw e;
  }
}
