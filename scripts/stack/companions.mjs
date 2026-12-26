// companions.mjs - Which modules work with the SAME ACCOUNT as another one.
//
// A person who chose a provider for one capability has an account there, and its key. A module
// of another capability that works with that same key asks for no account more: it is the one
// to propose first (the plan's "recommendation by affinity"), and, for the clock of a NEW
// project, the one taken when nobody chose (decision of 02/10/2026).
//
// "The same account" is read where every module already says it: the name its account key is
// kept under (`meta.secret.item`; for a module that serves several providers through presets,
// what `secretFor(options)` names for a preset). One item per account, whatever the capability.
// Nothing here knows a provider: it compares names the modules give.
//
// Affinity FILLS a manifest, it never resolves. resolve.mjs reads what was chosen and nothing
// else; what is found here is written down by whoever asks (the clock facade's `settle`), then
// read like any other choice. A clock that changes under a project without anyone deciding it
// is the worst case: its jobs stay on the old one, where nobody looks any more.
//
// Module usage:
//   import { siteCompanion } from "../stack/companions.mjs";
//   const clock = await siteCompanion("clock", { projectDir });

import { CAPABILITIES, EXIT, ProviderError } from "./contract.mjs";
import { everyModule, hasModule, openModule } from "./modules.mjs";
import { resolveProvider } from "./resolve.mjs";

/** The account a module works with, configured with these options: the name its account key is
 *  kept under. null when the module has no key of its own, or none for these options (a module
 *  that only knows its provider through a preset, asked without one). */
export function accountOf(mod, options = {}) {
  const secret = typeof mod?.secretFor === "function" ? mod.secretFor(options) : mod?.meta?.secret;
  return typeof secret?.item === "string" && secret.item ? secret.item : null;
}

/** Every way this harness can serve `capability` with the account `account`: a module once, a
 *  module with presets once per preset that names this account.
 *  @param {string} capability  one of contract.mjs CAPABILITIES
 *  @param {string|null} account  what accountOf() said of another module
 *  @param {{scriptsRoot?: string}} [opts]  `scriptsRoot`: a fixture tree, for a recette
 *  @returns {Promise<{provider: string, options: object}[]>} */
export async function companions(capability, account, { scriptsRoot, home } = {}) {
  if (!CAPABILITIES[capability]) {
    throw new ProviderError(EXIT.ERROR, `Unknown capability "${capability}". Known: ${Object.keys(CAPABILITIES).join(", ")}.`);
  }
  if (typeof account !== "string" || !account) return [];
  const found = [];
  for (const { provider: name, module: mod } of await everyModule(capability, { scriptsRoot, home })) {
    const presets = Array.isArray(mod.meta?.presets) ? mod.meta.presets : [];
    for (const options of [{}, ...presets.map((preset) => ({ preset }))]) {
      if (accountOf(mod, options) === account) found.push({ provider: name, options });
    }
  }
  return found;
}

/** The module of `capability` that works with the same account as the SITE of the project in
 *  `projectDir`, when that site's host was CHOSEN: a manifest or the environment names it. The
 *  built-in fallback is not a choice, so an installation without a manifest stays on today's
 *  stack.
 *  @param {string} capability
 *  @param {{projectDir?: string, env?: object, home?: string, harnessRoot?: string, scriptsRoot?: string}} [opts]
 *  @returns {Promise<{provider: string, options: object, host: string, hostName: string} | null>}
 *    `host`, `hostName`: the site's host, and the name its module shows a person. null: no host
 *    was chosen, the chosen host has no module here or no account key, or no module of this
 *    capability works with that account. Several do: thrown (7) with their names, never guessed. */
export async function siteCompanion(capability, opts = {}) {
  const host = resolveProvider("host", opts);
  if (host.source === "default") return null;
  const at = { scriptsRoot: opts.scriptsRoot, home: opts.home };
  if (!hasModule("host", host.provider, opts.scriptsRoot, at)) return null;
  const { module: hostModule } = await openModule("host", host.provider, at);
  const account = accountOf(hostModule, host.options);
  const found = await companions(capability, account, at);
  if (!found.length) return null;
  if (found.length > 1) {
    const names = found.map((f) => (f.options.preset ? `${f.provider} (${f.options.preset})` : f.provider)).join(", ");
    throw new ProviderError(
      EXIT.NOT_CONFIGURED,
      `Several ${capability} modules of this harness work with the same account as this project's site (${names}): none is taken without being named. Name one in the project's stack manifest.`,
      { reason: "several", candidates: found },
    );
  }
  return { ...found[0], host: host.provider, hostName: hostModule.meta.displayName };
}
