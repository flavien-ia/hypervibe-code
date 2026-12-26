// credentials.mjs - Where THIS harness keeps the keys of a registrar's module.
//
// One file per harness, the only part of the registrar capability that differs between them: the
// module says WHAT it needs (meta.secret: a vault item and its field, or its fields when the key
// comes in several parts), the harness says WHERE it lives.
//
// Here (the person's harness): the vault, and nowhere else. A registrar's keys change where a
// domain points, its site and its mail with it: unlike a zone host's key, none is ever looked for
// in the machine's environment (rule 3 of scripts/registrar/contract.mjs). A closed vault is an
// answer of its own (codes 2 and 3), never "no keys" (rule 4): taken for missing keys, it made a
// person create new ones and left the old ones valid (H2 of the administrator's review).

import { EXIT, ProviderError } from "../stack/contract.mjs";
import { getSecret } from "../vault/vault.mjs";

/** Where this harness keeps them, for the recette that checks each harness on its own terms. */
export const KEPT_IN = "vault";

/** @param {{item: string, field?: string, fields?: Record<string, string>, label: string}} secret
 *  @param {{readVault?: (item: string, field: string) => string}} [where]  recettes only
 *  @returns {(() => string|Record<string, string>) & {reset: () => void}} read once, when a verb
 *           first needs it: a string for one field, an object keyed like `fields` for several */
export function managementCredential(secret, { readVault = getSecret } = {}) {
  let value = null;
  const readOne = (field) => {
    try {
      const v = String(readVault(secret.item, field) ?? "").trim();
      if (v) return v;
    } catch (e) {
      if (e.code === EXIT.LOCKED || e.code === EXIT.EXPIRED) {
        throw new ProviderError(e.code, `The vault is closed: ${secret.label} cannot be read. Open the vault, then retry.`);
      }
      if (e.code !== EXIT.NOT_FOUND && e.code !== EXIT.FIELD_NOT_FOUND) throw e;
    }
    throw new ProviderError(EXIT.NOT_CONFIGURED, `${secret.label} is not in the vault (item ${secret.item}, field ${field}).`);
  };
  const credential = () => {
    value ??= secret.fields ? Object.fromEntries(Object.entries(secret.fields).map(([k, field]) => [k, readOne(field)])) : readOne(secret.field);
    return value;
  };
  credential.reset = () => {
    value = null;
  };
  return credential;
}
