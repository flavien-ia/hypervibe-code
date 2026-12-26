// A clock that serves a provider through a preset, and has no account key without one: what goes
// with the host "beta" is this module WITH its preset, and the manifest keeps both.
const PRESETS = { beta: { secret: { item: "BETA" } } };

export const meta = { capability: "clock", provider: "preset-clock", displayName: "Preset Clock", secret: null, presets: Object.keys(PRESETS) };

export function secretFor(options = {}) {
  return PRESETS[options?.preset]?.secret ?? null;
}

export function configure() {}
