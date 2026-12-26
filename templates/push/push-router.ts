// Router tRPC des abonnements push. À wirer dans appRouter (root.ts) sous la clé
// "push". Prérequis : auth en mode users (protectedProcedure) + table
// pushSubscriptions (schema). Posé par /add-push-notification.
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { createTRPCRouter, protectedProcedure } from "~/server/api/trpc";
import { pushSubscriptions } from "~/server/db/schema";
import { isPushServiceEndpoint } from "~/server/push";

export const pushRouter = createTRPCRouter({
  // Enregistre l'abonnement push d'un appareil (idempotent par endpoint).
  // L'adresse doit être celle d'un service de notification connu, en https :
  // c'est le serveur qui lui écrira.
  subscribe: protectedProcedure
    .input(
      z.object({
        endpoint: z
          .string()
          .url()
          .refine(isPushServiceEndpoint, "Service de notification non reconnu."),
        p256dh: z.string().min(1),
        auth: z.string().min(1),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const existing = await ctx.db.query.pushSubscriptions.findFirst({
        where: eq(pushSubscriptions.endpoint, input.endpoint),
      });
      if (existing) {
        await ctx.db
          .update(pushSubscriptions)
          .set({ userId: ctx.session.user.id, p256dh: input.p256dh, auth: input.auth })
          .where(eq(pushSubscriptions.endpoint, input.endpoint));
      } else {
        await ctx.db.insert(pushSubscriptions).values({
          userId: ctx.session.user.id,
          endpoint: input.endpoint,
          p256dh: input.p256dh,
          auth: input.auth,
        });
      }
      return { ok: true };
    }),

  unsubscribe: protectedProcedure
    .input(z.object({ endpoint: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .delete(pushSubscriptions)
        .where(
          and(
            eq(pushSubscriptions.endpoint, input.endpoint),
            eq(pushSubscriptions.userId, ctx.session.user.id),
          ),
        );
      return { ok: true };
    }),

  // Dit si CET appareil est abonné pour l'utilisateur (`endpoint`), et combien d'appareils il a :
  // chacun s'active depuis son propre bouton. Sans `endpoint` : au moins un appareil abonné.
  status: protectedProcedure
    .input(z.object({ endpoint: z.string().optional() }).optional())
    .query(async ({ ctx, input }) => {
      const subs = await ctx.db.query.pushSubscriptions.findMany({
        columns: { endpoint: true },
        where: eq(pushSubscriptions.userId, ctx.session.user.id),
        orderBy: desc(pushSubscriptions.createdAt),
        limit: 100,
      });
      const endpoint = input?.endpoint;
      return {
        subscribed: endpoint ? subs.some((s) => s.endpoint === endpoint) : subs.length > 0,
        devices: subs.length,
      };
    }),
});
