// _env-system.mjs - The variables a hosting sets itself in a site's environment, set apart from the
// project's own when they are read back (pull-env-vars.mjs).
//
// Beta 3.5.0 (16/11/2026): a read of the preview's variables gave back every
// secret of the site as null, as it must, and the host's own deployment token in clear, 1 403
// characters, on the standard output: a short-lived token, but a real access token, shown in the
// conversation as soon as the JSON was read. The host makes these variables for its own
// deployments; the project never wrote them, a machine never needs them, and a token among them is
// never printed. They are left out of the JSON and of .env.local, and named (never their value) on
// the error output.
//
// Which names are the host's is said by the host's module (its meta.injectedEnv and
// meta.injectedEnvPrefixes); the build tools' own prefixes are added here, whatever the host.
//
// No import, no network: names and values come as arguments.

/** Prefixes of the variables the build tools of a site set themselves, whatever the host. */
export const SYSTEM_PREFIXES = Object.freeze(["TURBO_", "NX_"]);

/** Whether a variable is one the hosting sets itself. `injected`, `prefixes`: what the host's module
 *  declares (its meta.injectedEnv and meta.injectedEnvPrefixes). */
export function isSystemVar(name, { injected = [], prefixes = [] } = {}) {
  const n = String(name ?? "");
  if (injected.includes(n)) return true;
  return [...SYSTEM_PREFIXES, ...prefixes].some((p) => p && n.startsWith(p));
}

/** The host's own names, read in its module's meta: {injected, prefixes}, empty without one. */
export function systemOf(meta) {
  return { injected: Array.isArray(meta?.injectedEnv) ? meta.injectedEnv : [], prefixes: Array.isArray(meta?.injectedEnvPrefixes) ? meta.injectedEnvPrefixes : [] };
}

/** The values read, split: {kept: {NAME: value}, system: [NAME, ...]} (names sorted). */
export function setApartSystem(values, opts = {}) {
  const kept = {};
  const system = [];
  for (const [k, v] of Object.entries(values ?? {})) {
    if (isSystemVar(k, opts)) system.push(k);
    else kept[k] = v;
  }
  return { kept, system: system.sort() };
}

/** The line said on the error output: names only, never a value. Empty when there is none. */
export function systemNotice(system) {
  if (!system?.length) return "";
  return `Left out (set by the hosting itself for its deployments, never the project's, and a token among them is never printed): ${system.join(", ")}`;
}
