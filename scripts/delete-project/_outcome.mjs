// _outcome.mjs - What a deletion of several things came to, and what must stay when one failed.
//
// One rule for every category of /delete-project (22/12/2026): `failed` when everything asked
// failed, `partial` when some of it did, `deleted` otherwise. Several categories said `partial` as
// soon as one thing failed, all of it included, and the report files `partial` with what was
// deleted: a database still there was read as gone.

/** @param {{status: string}[]} results  one per thing asked; a `kept` one was never asked to go */
export function outcomeOf(results) {
  const asked = results.filter((r) => r.status !== "kept");
  const failed = asked.filter((r) => r.status === "failed").length;
  return failed === 0 ? "deleted" : failed === asked.length ? "failed" : "partial";
}

/** Where the inventory says a category's scan failed: not found, there, is an unknown. */
const UNREAD = {
  db: (i) => i.db?.error,
  storage: (i) => i.storage?.error,
  host: (i) => i.host?.error,
  "email-keys": (i) => i.email?.error,
  "db-backup": (i) => i.dbBackup?.clockError ?? i.dbBackup?.error,
};

/**
 * Whether a category of the scope is gone: all of it deleted, or nothing of it found by a scan that
 * worked. One thing left of it, or an inventory that could not read it, and it is not. The backup of
 * a database that is still there may be the only one it has.
 */
export function isGone(category, report, inventory) {
  const done = report.deleted[category];
  // A backup that left the clock, not read back yet, is `partial`: it has left all the same.
  if (done) return done.status === "deleted" || category === "db-backup";
  const skipped = report.skipped[category];
  return Boolean(skipped) && !skipped.kept && !UNREAD[category]?.(inventory);
}
