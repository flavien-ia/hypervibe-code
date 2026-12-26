// A storage module that has an account key of its own, and another one under a preset (the shape
// of the S3 module), for the recette of scripts/stack/companions.mjs.
const PRESETS = { alpha: { secret: { item: "ALPHA" } } };

export const meta = { capability: "storage", provider: "generic", displayName: "Generic storage", secret: { item: "GENERIC", field: "key" }, presets: Object.keys(PRESETS) };

export function secretFor(options = {}) {
  const preset = PRESETS[options?.preset];
  return preset?.secret ? { ...meta.secret, ...preset.secret } : meta.secret;
}
