// modules.js - The jobs the harness's modules bring to the clock.
//
// This is the EMPTY default the plugin ships, and what the recettes load. In the clock's own
// folder this file is GENERATED at each deployment (job-modules.mjs), from the modules the
// harness ships: it then imports each module's job file and names the default one. The clock
// itself (worker.js) names no provider: whatever backs a database up or reads its consumption
// arrives through here.

export const DB_JOBS = {};
/** Which module answers for a target that names no provider (registered before the seam). */
export const DB_DEFAULT = null;
