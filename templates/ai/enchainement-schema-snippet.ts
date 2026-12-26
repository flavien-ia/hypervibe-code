// ─── Trace des enchaînements ─────────────────────────────────────────────────
// À coller dans src/server/db/schema.ts, puis `pnpm db:push`.
//
// Une ligne par passage, et dans `etapes` ce que chaque étape a donné. `cle` porte
// l'identifiant de l'événement quand il en a un : unique, elle empêche de traiter
// deux fois un webhook que le service renvoie.

export type EtapeFaite = { nom: string; ok: boolean; essais: number; ms: number; erreur?: string };

export const aiRun = createTable(
  "ai_run",
  {
    id: serial("id").primaryKey(),
    nom: text("nom").notNull(),
    cle: text("cle").unique(),
    /** "en-cours", "fait" ou "echec". */
    statut: text("statut").notNull(),
    etapes: jsonb("etapes").$type<EtapeFaite[]>().notNull(),
    erreur: text("erreur"),
    commenceLe: timestamp("commence_le", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    finiLe: timestamp("fini_le", { withTimezone: true }),
  },
  (t) => [index("ai_run_nom_idx").on(t.nom, t.commenceLe)],
);
