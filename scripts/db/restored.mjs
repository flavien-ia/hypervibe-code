// restored.mjs - The name a database takes when something is put back into it, and how such a
// database is known again: a copy of a backup (db.mjs restore-backup, by a clock), an export of the
// project's repository (db.mjs restore-export). One rule for every module that makes one, so that
// the facade forgets a restored database's connection with it, and touches nothing for any other.

/** The project's name, a mark and the minute it was asked (UTC), within the forty characters a
 *  project's name may take. Never the project's own name. */
export function restoredNameOf(project, now = new Date()) {
  const stamp = now.toISOString().replace(/[-:T]/g, "").slice(2, 12);
  return `${String(project).slice(0, 40 - 2 - stamp.length).replace(/-+$/, "")}-r${stamp}`;
}

/** Whether a database is one something was put back into (its name, as restoredNameOf makes it). */
export const isRestoredDatabase = (database) => /-r\d{10}$/.test(String(database?.name ?? ""));
