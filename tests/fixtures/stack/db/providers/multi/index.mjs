// A database module that serves several providers through presets, and has no account key
// without one (the shape of the PostgreSQL module), for the recette of scripts/stack/companions.mjs.
const PRESETS = { alpha: { secret: { item: "ALPHA" } }, beta: { secret: { item: "BETA" } } };

export const meta = { capability: "db", provider: "multi", displayName: "Multi DB", secret: null, presets: Object.keys(PRESETS) };

export function secretFor(options = {}) {
  return PRESETS[options?.preset]?.secret ?? null;
}
