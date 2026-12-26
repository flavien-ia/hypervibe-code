// The address of an account: one person, one account, however they type it.
//
// New accounts are kept in lower case (the sign-up does it). An account kept with capitals by an
// earlier version is neither rewritten nor merged: it is found whatever the case typed. Two old
// accounts that differ by their capitals alone stay two accounts, each opened by its own spelling.
// Every search of an account by its address goes through here, never `eq(users.email, ...)`.

import { inArray, sql } from "drizzle-orm";
import { db } from "~/server/db";
import { users } from "~/server/db/schema";

/** The account an address designates, or null. Spelled as typed first, then in lower case (both
 *  by the index of the column); any other case only when a single account answers to it. */
export async function findAccountByEmail(typed: string) {
  const asTyped = typed.trim();
  const normalized = asTyped.toLowerCase();
  if (!normalized) return null;
  const found = await db.query.users.findMany({
    columns: { id: true, email: true, name: true, image: true, emailVerified: true, passwordHash: true },
    where: inArray(users.email, [asTyped, normalized]),
    limit: 2,
  });
  const account = found.find((a) => a.email === asTyped) ?? found[0];
  if (account) return account;
  const others = await db.query.users.findMany({
    columns: { id: true, email: true, name: true, image: true, emailVerified: true, passwordHash: true },
    where: sql`lower(${users.email}) = ${normalized}`,
    limit: 2,
  });
  return others.length === 1 ? (others[0] ?? null) : null;
}

/** Does an account already bear this address, whatever the case? */
export async function emailTaken(email: string): Promise<boolean> {
  const found = await db.query.users.findMany({
    columns: { id: true },
    where: sql`lower(${users.email}) = ${email.trim().toLowerCase()}`,
    limit: 1,
  });
  return found.length > 0;
}
