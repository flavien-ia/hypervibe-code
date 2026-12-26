// known-bugs.mjs - Defects of past versions of the clock's code, recognised by their source. They
// only serve to TELL the person what bringing the clock up to date fixes (update): any
// difference with this harness's worker.js is brought up to date, known or not.

export const KNOWN_BUGS = Object.freeze([
  {
    id: "r2-storage-single-bucket",
    // The storage query took one max over the whole account, over the month, without grouping by
    // bucket: the largest bucket, never the total.
    test: (src) => /r2StorageAdaptiveGroups\(\s*limit:\s*1\s*,/.test(src),
    message: "The storage quota alert only looked at the largest storage bucket, never at the account total: it could stay silent past the free 10 GB.",
  },
  {
    id: "db-egress-summed-across-projects",
    // Outgoing traffic was compared to its ceiling for the whole account; the plan caps it PER
    // DATABASE. The old constant ended in `.egressGB`, the new one names the project.
    test: (src) => /_FREE\.egressGB\b/.test(src),
    message: "The database egress alert added up every project and compared the total with the ceiling, while the free plan allows that much per project: it could fire with no project anywhere near its cap.",
  },
  {
    id: "snapshot-failure-never-mailed",
    // The backup job only looked for an alert address on itself, and no path of the harness ever
    // wrote one there.
    test: (src) => /const cfg = job\.config \|\| \{\};\s*if \(!resolveEmailProvider\(env, cfg\) \|\| !cfg\.senderEmail/.test(src),
    message: "A failed database backup was never emailed on a standard install: the backup job looked for an alert address on itself only, and nothing ever wrote one there.",
  },
  {
    id: "every-secret-to-every-job",
    // Every job a module brought received every secret of the clock (lot 6, rule 3).
    test: (src) => /secrets:\s*env,/.test(src),
    message: "Every job a module brings received every key the clock holds, the other projects' included: it now receives only the keys it declares.",
  },
  {
    id: "backup-not-started-never-mailed",
    // A database whose backup could not even start (its key missing from the clock, no module for
    // its provider) was skipped with a line in the journal, and nobody was told.
    test: (src) => /secret missing - skipping/.test(src) && !/notStartedSaid/.test(src),
    message: "A database backup that could not even start (its key missing from the clock, or no module for its provider) was skipped without an email: it is now emailed like a backup that failed.",
  },
  {
    id: "quota-watch-org-required",
    // The watch listed the databases without naming the part of the account to read (nothing ever
    // wrote it), and some accounts refuse that outright: 400 "org_id is required" (a participant's
    // clock, 08/10/2026). A clock of that time read its database usage in a function of its own;
    // 3.4.8 taught it the refusal, and the code of the seam reads usage through the module.
    test: (src) => /async function check\w*Usage\(env, cfg\)/.test(src) && !/org_id is required/.test(src),
    message: "On some database accounts the quota watch read no database at all: the provider asks which part of the account to read, and the watch did not know it. The watch now says what to do, and the update records that part when it is certain.",
  },
]);

/** What bringing this code up to date fixes, among the known defects. */
export const knownBugsIn = (src) => KNOWN_BUGS.filter((b) => b.test(src)).map(({ id, message }) => ({ id, message }));
