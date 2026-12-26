// index.mjs - The registrar module for Infomaniak (scripts/registrar/contract.mjs), WITHOUT an API
// for what a registrar does.
//
// Infomaniak's API is clean (a Bearer token, REST, JSON), but it documents only the records of a
// zone, never the change of a domain's nameservers at the registrar; the public libraries manage
// records only (read for the former sub-skill _dns-infomaniak-manual, May 2026). So every verb answers
// "not supported" (code 6) with its procedure, step by step, for the person to follow (rule 6), and
// the check after a change is made in public DNS by the dns facade.

import { manualVerb, MANUAL_NOT_APPLICABLE } from "../../manual.mjs";

const SETUP = "scripts/registrar/providers/infomaniak/SETUP.md";

export const meta = {
  capability: "registrar",
  provider: "infomaniak",
  displayName: "Infomaniak",
  /** Infomaniak Network SA (IANA 3240), as the IANA registrar list names it (read on 14/10/2026);
   *  a .ch or a .fr is recognised by the name its registry gives. */
  rdap: { ianaIds: [3240], names: [/infomaniak/i] },
  /** Infomaniak's own nameservers: ns11.infomaniak.ch, ns12.infomaniak.ch. */
  servesZones: [/(^|\.)infomaniak\.ch$/i],
  manual: true,
  /** No key: the page where the person acts by hand. */
  dashboard: "https://manager.infomaniak.com/v3/ng/products/web/domains",
  /** Offered beside the default when Switzerland is in the picture (/add-domain, step 2). */
  purchase: {
    proposed: "swiss",
    pages: { fr: "https://www.infomaniak.com/fr/domaines", en: "https://www.infomaniak.com/en/domains", de: "https://www.infomaniak.com/de/domains" },
    why: "Swiss company, infrastructure in Switzerland, sells .ch",
    handwork: "its API does not change a domain's nameservers: that single step is done by hand in its Manager, guided click by click, in about two minutes",
  },
  guard: [],
  unsupported: {
    redirection: `${SETUP}#redirect`,
    setRedirection: `${SETUP}#redirect`,
    records: `${SETUP}#records`,
    putRecord: `${SETUP}#records`,
    deleteRecord: `${SETUP}#records`,
  },
  notApplicable: MANUAL_NOT_APPLICABLE,
};

export function configure() {}

export const check = manualVerb(meta, SETUP, "why");
export const nameServers = manualVerb(meta, SETUP, "name-servers");
export const setNameServers = manualVerb(meta, SETUP, "name-servers");

export async function requirements() {
  return { clis: [], secrets: [], manual: true, procedure: `${SETUP}#name-servers` };
}

export async function status() {
  return { signedIn: false, manual: true, reason: `${meta.displayName} offers no API for a registrar's gestures: they are made by hand, in its dashboard.`, procedure: `${SETUP}#name-servers` };
}
