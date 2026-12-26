// index.mjs - The registrar module for GoDaddy (scripts/registrar/contract.mjs), WITHOUT an API.
//
// GoDaddy's Domains API has been closed to new accounts since 2024 (keys only for accounts with a
// large portfolio), and its MCP server only searches domain names: nothing changes a domain's
// nameservers but its dashboard (read for the former sub-skill _dns-godaddy-manual, May 2026). So every
// verb answers "not supported" (code 6) with its procedure, step by step, for the person to follow
// (rule 6), and the check after a change is made in public DNS by the dns facade.

import { manualVerb, MANUAL_NOT_APPLICABLE } from "../../manual.mjs";

const SETUP = "scripts/registrar/providers/godaddy/SETUP.md";

export const meta = {
  capability: "registrar",
  provider: "godaddy",
  displayName: "GoDaddy",
  /** GoDaddy.com, LLC (IANA 146) and GoDaddy Online Services Cayman Islands Ltd. (IANA 1659), as
   *  the IANA registrar list names them (read on 14/10/2026). */
  rdap: { ianaIds: [146, 1659], names: [/godaddy/i] },
  /** GoDaddy's own nameservers: ns01.domaincontrol.com and their siblings. */
  servesZones: [/(^|\.)domaincontrol\.com$/i],
  manual: true,
  /** No key: the page where the person acts by hand. */
  dashboard: "https://account.godaddy.com/products",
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
  return { signedIn: false, manual: true, reason: `${meta.displayName} offers no API: its gestures are made by hand, in its dashboard.`, procedure: `${SETUP}#name-servers` };
}
