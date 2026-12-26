// A host that serves several providers through presets, and has no account key without one, for
// the recette of scripts/stack/companions.mjs: its account is read with the options its manifest
// entry carries.
const PRESETS = { alpha: { secret: { item: "ALPHA" } }, beta: { secret: { item: "BETA" } } };

export const meta = { capability: "host", provider: "multi-host", displayName: "Multi Sites", secret: null, presets: Object.keys(PRESETS) };

export function secretFor(options = {}) {
  return PRESETS[options?.preset]?.secret ?? null;
}
