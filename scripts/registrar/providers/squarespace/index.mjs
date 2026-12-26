// index.mjs - The registrar module for Squarespace (scripts/registrar/contract.mjs), WITHOUT an API.
//
// Squarespace took over Google Domains in 2023 and did not keep a public API: no REST API, no MCP
// server, no maintained tool (read for the former sub-skill _dns-squarespace-manual, May 2026). So every
// verb answers "not supported" (code 6) with its procedure, step by step, for the person to follow
// (rule 6), and the check after a change is made in public DNS by the dns facade.

import { manualVerb, MANUAL_NOT_APPLICABLE } from "../../manual.mjs";

const SETUP = "scripts/registrar/providers/squarespace/SETUP.md";

export const meta = {
  capability: "registrar",
  provider: "squarespace",
  displayName: "Squarespace",
  /** Squarespace Domains II LLC (IANA 895, formerly Google Domains') and Squarespace Domains LLC
   *  (IANA 3827), as the IANA registrar list names them (read on 14/10/2026). */
  rdap: { ianaIds: [895, 3827], names: [/squarespace/i] },
  /** The nameservers of the zones that came from Google Domains (ns-cloud-*.googledomains.com). The
   *  hosts of Squarespace's own DNS are not established (sources disagree on 14/10/2026): never
   *  guessed, a domain they serve is said "not recognised". */
  servesZones: [/(^|\.)googledomains\.com$/i],
  manual: true,
  /** No key: the page where the person acts by hand. */
  dashboard: "https://account.squarespace.com/domains",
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
