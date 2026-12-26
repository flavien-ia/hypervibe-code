// own-account.mjs - A capability's module reached with the key of a person's OWN account (lot 7,
// step 4d), for the few gestures made on the accounts a person used before joining an
// organisation: the hand-over request of the database they bring and the address taken off their
// former site (/transfer-project, a collaborator's), the repository of their own account moved into
// the organisation (/adopt-project, an administrator's). Rule 7 of the database contract names that
// exception, and only it.
//
// Two things keep such a key in its place:
//   - an INSTANCE of the module of its own. A module is loaded once per process, and `configure`
//     sets its key for the whole process: a facade opened with the organisation's key in the same
//     process would otherwise lend its key to the other, whichever was configured last. The own
//     instance is the module's index imported under a query of its own (resolve.mjs, loadModule),
//     with a state of its own, that no other facade ever configures;
//   - the verbs the gesture needs (OWN_ACCOUNT_VERBS): the facade sees the module through them, and
//     any other verb is refused before anything is sent, whoever calls it.
//
// A harness says whether it makes such gestures, and where the key is: the credentials.mjs of the
// capability exports ownAccountCredential, or does not, and the facade then refuses the mode.

import { EXIT, ProviderError } from "./contract.mjs";

/** The query an own instance of a module is imported under (resolve.mjs, loadModule). */
export const OWN_ACCOUNT_INSTANCE = "own-account";

/** What each capability does with a person's own key: the reads that find what the gesture is
 *  about, and the gesture. Nothing else, ever. A domain's status is not among the host's: at a host
 *  that attaches a domain only once its record is in place, a status completes the attachment, a
 *  write (the host's contract, amended on 23/10/2026, decision 2 of the pass before lot 9). */
export const OWN_ACCOUNT_VERBS = Object.freeze({
  db: Object.freeze(["status", "residencies", "scope", "listDatabases", "findDatabase", "requestTransfer"]),
  host: Object.freeze(["status", "scope", "listApps", "findApp", "localLink", "detachDomain"]),
  // The person's own repository read before it moves (what a transfer carries: its secrets, by
  // name, its collaborators, its automations), and moved.
  forge: Object.freeze(["status", "signedInAccount", "homeAccount", "repository", "secretNames", "collaborators", "automations", "transferRepository"]),
});

/** The module seen through the verbs one gesture needs: every other function answers a refusal
 *  before anything is sent. Its description (meta) and its data stay readable. */
export function restrictTo(mod, verbs, { label }) {
  const allowed = new Set(verbs);
  const view = {};
  for (const [name, value] of Object.entries(mod)) {
    view[name] =
      typeof value !== "function" || allowed.has(name)
        ? value
        : () => {
            throw new ProviderError(EXIT.ERROR, `With the key of your own account at ${label}, the harness only finds what the gesture is about and makes that gesture: "${name}" is refused. Nothing was sent.`);
          };
  }
  return Object.freeze(view);
}

/** The key of a person's own account, read in THEIR vault under the item the module declares
 *  (meta.secret): the item an installation of the person's own edition filled. Never the
 *  environment, where a variable left on the machine may be anyone's. A closed vault is an answer
 *  of its own (2, 3); a missing key says where it goes (7); a field the module marks optional is
 *  left out when absent.
 *  @param {{item: string, field?: string, fields?: Record<string, string>, optional?: string[], label: string}} secret
 *  @param {{readVault: (item: string, field: string) => string}} where  the harness's vault reader
 *  @returns {() => string|Record<string, string>} read once, when a verb first needs it */
export function personalCredential(secret, { readVault }) {
  const optional = new Set(secret?.optional ?? []);
  const readOne = (field, key) => {
    let value = "";
    try {
      value = readVault(secret.item, field);
    } catch (e) {
      if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED) {
        throw new ProviderError(e.code, `Your vault is closed: the key of your own account (${secret.label}) cannot be read. Open it, then retry.`);
      }
      if (e?.code !== EXIT.NOT_FOUND && e?.code !== EXIT.FIELD_NOT_FOUND) throw e;
    }
    if (value) return value;
    if (key && optional.has(key)) return undefined;
    throw new ProviderError(EXIT.NOT_CONFIGURED, `The key of your own account (${secret.label}) is not in your vault (item ${secret.item}, field ${field}): add it there, then retry.`);
  };
  let value = null;
  return () => {
    if (value) return value;
    if (!secret?.item) throw new ProviderError(EXIT.NOT_CONFIGURED, "This module declares no key: nothing is done with a person's own account.");
    if (secret.fields) {
      const pair = {};
      for (const [key, field] of Object.entries(secret.fields)) {
        const v = readOne(field, key);
        if (v !== undefined) pair[key] = v;
      }
      value = pair;
    } else value = readOne(secret.field);
    return value;
  };
}
