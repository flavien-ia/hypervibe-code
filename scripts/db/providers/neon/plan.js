// plan.js - What Neon's free plan allows, in ONE place, dated (rule 6 of scripts/db/contract.mjs).
//
// Pure data, web-standard JavaScript: read by the module (index.mjs, limits()) on the person's
// machine AND by the jobs the module brings to the clock (clock-job.js), which run where the
// clock runs. Read in Neon's documentation on the date below; re-read it before trusting it.

// Storage, read again on 23/10/2026 (the corrective 3.4.16 / 2.4.15, reported in R5c): « The Free
// plan is limited to 1 GB of Postgres storage per project, and to 20 GB in total across all your
// projects » (it was 0.5 GB per project). The size it caps is the sum of the logical_size of a
// project's branches, which is where quotas() reads it.
export const PLAN = Object.freeze({
  checkedOn: "2026-10-23",
  plan: "free",
  url: "https://neon.com/docs/introduction/plans",
  perDatabase: Object.freeze({ storageGB: 1, computeHours: 100, egressGB: 5, copies: 10 }),
  perAccount: Object.freeze({ databases: 100, storageGB: 20 }),
  /** After how long without a query the provider stops billing compute. */
  idleAfterSeconds: 300,
  /** Compute hours billed per hour AWAKE, at the smallest size (0.25 compute unit; more under
   *  load). A database kept awake around the clock therefore burns about 182 compute hours a
   *  month: nearly twice the free ceiling, with no traffic at all. */
  computeHoursPerAwakeHour: 0.25,
  /** What happens at a ceiling: the database is suspended until the next month. */
  atCeiling: "suspended-until-next-month",
});
