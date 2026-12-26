import { cache } from "react";
import NextAuth, { CredentialsSignin, type DefaultSession } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { DrizzleAdapter } from "@auth/drizzle-adapter";
import { eq } from "drizzle-orm";
import { db } from "~/server/db";
import { users, accounts, sessions, verificationTokens } from "~/server/db/schema";
import { verifyPassword } from "~/lib/password";
import { checkRateLimit } from "~/lib/rate-limit";
import { accountKey, clientIp } from "~/lib/client-ip";
import { findAccountByEmail } from "~/server/account-email";

// Module augmentation: NextAuth's default Session.User has `id?: string`. We
// know `id` is always set (we set it in the jwt → session callbacks below),
// so we narrow the type to make `session.user.id` non-nullable in `protectedProcedure`.
declare module "next-auth" {
  interface Session extends DefaultSession {
    user: {
      id: string;
    } & DefaultSession["user"];
  }
}

/**
 * Too many sign-in attempts: from one address (at most 5 in 15 minutes, ~/lib/rate-limit), or on
 * one account from every address together (a second count, which does not depend on the address).
 * The address is read where this project's host gives it (~/lib/client-ip), never in a header's
 * first value by habit: a visitor who writes that value starts a new count at each request.
 * Thrown by authorize(): Auth.js answers the sign-in form as it answers a wrong
 * password, with `code: "too_many_attempts"`, and the form says so. The limit lives
 * here and not in the API route: a 429 sent by the route broke next-auth's client
 * signIn() and froze the form (reported on 02/11/2026).
 */
class TooManyAttempts extends CredentialsSignin {
  code = "too_many_attempts";
}

/**
 * Is the session still worth something? The session is a signed cookie valid 30 days: its
 * signature alone says nothing of an account deleted since (by the person on another device, or
 * by the site's administrator), nor of a password changed since (a reset ends the sessions opened
 * before it). Read once per request (React's cache), by primary key, two columns: the jwt callback
 * below calls it every time the session is read, so every `await auth()` and every
 * protectedProcedure checks it, never the signature alone (report of 12/11/2026).
 */
const accountOf = cache(async (id: string) =>
  db.query.users.findFirst({
    columns: { id: true, passwordChangedAt: true },
    where: eq(users.id, id),
  }),
);

// hypervibe:auth-modes users
//
// Drizzle adapter is wired even though session strategy is "jwt" (NextAuth doesn't
// write to the sessions table in JWT mode). Reason: it lets /add-google-auth or
// /add-github-auth plug an OAuth provider in later without schema migration -
// OAuth needs the accounts/sessions tables.
export const { auth, handlers, signIn, signOut } = NextAuth({
  adapter: {
    ...DrizzleAdapter(db, {
      usersTable: users,
      accountsTable: accounts,
      sessionsTable: sessions,
      verificationTokensTable: verificationTokens,
    }),
    // An outside provider gives the address in lower case: an account kept with capitals is found
    // all the same, instead of a second one opened beside it.
    getUserByEmail: findAccountByEmail,
  },
  session: { strategy: "jwt" },
  providers: [
    Credentials({
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials, request) {
        // Without an address (local development), only the count by account applies: no count
        // shared by everyone, which five attempts of anyone would close for all.
        const ip = clientIp(request.headers);
        if (ip && !checkRateLimit(`login:${ip}`).allowed) throw new TooManyAttempts();

        const email = credentials?.email as string | undefined;
        const password = credentials?.password as string | undefined;
        if (!email || !password) return null;
        // The account's own count, whatever address asks: what stops its password being guessed
        // from many addresses at once. By the address typed, whether an account bears it or not:
        // the refusal never says that the account exists.
        if (!checkRateLimit(accountKey(request.headers, "login:account:", email)).allowed) throw new TooManyAttempts();

        const user = await findAccountByEmail(email);
        if (!user?.passwordHash) return null;

        const ok = await verifyPassword(password, user.passwordHash);
        if (!ok) return null;

        return {
          id: user.id,
          email: user.email,
          name: user.name,
          image: user.image,
        };
      },
    }),
  ],
  callbacks: {
    // At sign-in, persist the user id in the JWT - needed because we use jwt strategy without
    // the sessions table; the default callback drops `id` otherwise - and when the session opened.
    // Then, on every later read of the session, check that the account still exists and that the
    // session was opened after its last password change: otherwise `null` ends it (Auth.js deletes
    // the cookie, and auth() answers no session).
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        token.signedInAt = Date.now();
        return token;
      }
      if (typeof token.id !== "string") return null;
      const account = await accountOf(token.id);
      if (!account) return null;
      const signedInAt = typeof token.signedInAt === "number" ? token.signedInAt : 0;
      if (account.passwordChangedAt && signedInAt < account.passwordChangedAt.getTime()) return null;
      return token;
    },
    session({ session, token }) {
      if (token.id && session.user) session.user.id = token.id as string;
      return session;
    },
  },
  pages: {
    signIn: "/signin",
  },
});
