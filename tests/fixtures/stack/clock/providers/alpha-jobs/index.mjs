// A clock that works with the same account as the host "alpha", for the recettes of
// scripts/stack/companions.mjs and of the clock facade's `settle`: what those read of a module,
// and nothing a clock does.
export const meta = { capability: "clock", provider: "alpha-jobs", displayName: "Alpha Jobs", secret: { item: "ALPHA", field: "token" } };

export function configure() {}
