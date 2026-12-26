import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createTRPCRouter, publicProcedure } from "~/server/api/trpc";
import { checkRateLimit } from "~/lib/rate-limit";
import { addressKey, clientIp } from "~/lib/client-ip";
import { verifyHuman } from "~/server/human-check";
import { sendMail, escapeForBrevo } from "~/server/mail";

export const contactRouter = createTRPCRouter({
  send: publicProcedure
    .input(
      z.object({
        name: z.string().min(1).max(100),
        email: z.string().email(),
        message: z.string().min(1).max(5000),
        website: z.string().max(200).optional(), // honeypot field
        humanToken: z.string().max(2048).optional(), // the anti-robot check's token, when the stack has one
      }),
    )
    .mutation(async ({ input, ctx }) => {
      // A limit per address on the server, whatever the stack, with a count of its own
      // ("contact:<address>"): a robot that floods the form never locks the address out of
      // signing in or creating an account, nor the reverse.
      // The address is read where this project's host gives it (~/lib/client-ip), never in a
      // header's first value by habit.
      const ip = clientIp(ctx.headers) ?? undefined;
      const { allowed, retryAfterMs } = checkRateLimit(addressKey(ctx.headers, "contact:"));
      if (!allowed) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: `Too many attempts. Try again in ${Math.ceil((retryAfterMs ?? 0) / 1000 / 60)} minute(s).`,
        });
      }

      // Honeypot: if the hidden field is filled, it's a bot - reject silently
      if (input.website && input.website.length > 0) {
        return { success: true }; // Fake success to not alert the bot
      }

      // The anti-robot check, verified here, never in the browser (src/server/human-check.ts): it
      // refuses only a token its provider refuses, and lets the message through when it cannot ask.
      const human = await verifyHuman(input.humanToken, ip);
      if (!human.ok) {
        throw new TRPCError({ code: "FORBIDDEN", message: "The anti-robot check did not pass." });
      }

      const safeName = escapeForBrevo(input.name);
      const safeEmail = escapeForBrevo(input.email);
      const safeMessage = escapeForBrevo(input.message);

      // The form writes to CONTACT_RECIPIENT_EMAIL, never to the sending address: an address that
      // sends is not always one that is read (a test sender refuses, another drops the message).
      const to = process.env.CONTACT_RECIPIENT_EMAIL?.trim();
      if (!to) {
        console.error("[contact] CONTACT_RECIPIENT_EMAIL is not set: the message was not sent.");
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The contact form has no recipient yet." });
      }

      await sendMail({
        to: [{ email: to }],
        // Every pair of braces split: `{{{` gives `{ { {`, never a `{{` left for Brevo's templating.
        subject: `Contact form: ${input.name.replace(/\{(?=\{)/g, "{ ")}`,
        htmlContent: `<p><strong>From:</strong> ${safeName} (${safeEmail})</p><p>${safeMessage}</p>`,
        textContent: `From: ${input.name} (${input.email})\n\n${input.message}`.replace(
          /\{(?=\{)/g,
          "{ ",
        ),
        // A visitor's own words, and no link of the site's: never refused for an address they quote.
        allowLocalLinks: true,
      });
      return { success: true };
    }),
});
