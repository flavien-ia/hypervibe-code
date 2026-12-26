// manual.mjs - What the modules of registrars WITHOUT an API share (rule 6 of contract.mjs): each of
// their verbs answers "not supported" (code 6), with the section of their procedure (SETUP.md) the
// person follows by hand in the registrar's dashboard. Nothing is read, nothing is sent: no key.

import { EXIT, ProviderError } from "../stack/contract.mjs";

/** The common verbs that make no sense for a registrar (contract.mjs). */
export const MANUAL_NOT_APPLICABLE = Object.freeze(["inventory", "quotas", "snapshot", "remove", "rules", "subprocessor"]);

/** A verb of a registrar without an API: always 6, with the anchor of its procedure.
 *  @param {{displayName: string}} meta  @param {string} setup  @param {string} anchor */
export function manualVerb(meta, setup, anchor) {
  return async () => {
    throw new ProviderError(EXIT.UNSUPPORTED, `${meta.displayName} offers no API for this: it is done by hand, in its dashboard. Nothing was sent.`, { procedure: `${setup}#${anchor}`, manual: true });
  };
}
