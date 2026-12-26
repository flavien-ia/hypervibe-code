// index.mjs - The registrar module for IONOS (scripts/registrar/contract.mjs), WITHOUT an API for
// what a registrar does.
//
// IONOS's DNS API manages the records of a zone (api.hosting.ionos.com/dns/v1), but the change of a
// domain's nameservers at the registrar is not publicly documented, and no public library makes it
// (read for the former sub-skill _dns-ionos-manual, May 2026). So every verb answers "not supported"
// (code 6) with its procedure, step by step, for the person to follow (rule 6), and the check after
// a change is made in public DNS by the dns facade.

import { manualVerb, MANUAL_NOT_APPLICABLE } from "../../manual.mjs";

const SETUP = "scripts/registrar/providers/ionos/SETUP.md";

export const meta = {
  capability: "registrar",
  provider: "ionos",
  displayName: "IONOS",
  /** IONOS SE (IANA 83), as the IANA registrar list names it (read on 14/10/2026); 1&1 its former name. */
  rdap: { ianaIds: [83], names: [/\bionos\b/i, /\b1\s*&\s*1\b/i, /\b1and1\b/i] },
  /** IONOS's own nameservers: ns1045.ui-dns.com, ns1094.ui-dns.de and their siblings. */
  servesZones: [/(^|\.)ui-dns\.(com|de|org|biz)$/i],
  manual: true,
  /** No key: the page where the person acts by hand. */
  dashboard: "https://www.ionos.com/",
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
