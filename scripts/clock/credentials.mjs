// credentials.mjs - Where THIS harness keeps the credential a clock module manages with.
//
// One file per harness, the only part of the clock capability that differs between them: the
// module says WHAT it needs (meta.secret, null for a clock that needs no key of its own), the
// harness says WHERE it lives.
//
// Here (the person's harness): the person's vault, read exactly as the storage capability reads
// it. A closed vault is an answer of its own (codes 2 and 3), never a reason to look elsewhere.
// An organisation's harnesses carry another file under this name: its administrator keeps the
// clock's keys in the organisation's own space of the vault, its collaborators hold none.

import { EXIT } from "../stack/contract.mjs";
import { getSecret, putItem } from "../vault/vault.mjs";

export { KEPT_IN, managementCredential } from "../storage/credentials.mjs";

/** Whether this harness may manage a clock that needs a key (its own account's). */
export const MANAGES_CLOCK = true;

/** Whether this harness adopts the clocks an earlier version of itself left on the machine (the
 *  facade's `migrate`). Here yes: they are this person's, on this person's account. */
export const LEGACY_CLOCKS = true;

/** The clock a project runs its tasks on when no manifest names one. Here none of this harness's
 *  own: the stack's fallback (scripts/stack/contract.mjs). */
export const DEFAULT_CLOCK = null;

/** Where the clock keeps what it makes for itself, such as its administration key (rule 2 of
 *  contract.mjs): the vault item its module names (meta.keeps). Read and written by this
 *  process, never printed. An absent field reads null; a closed vault throws (2, 3).
 *  @param {{item: string}} keeps
 *  @param {{readVault?: Function, writeVault?: Function}} [where]  recettes only
 *  @returns {{read(field: string): string|null, write(field: string, value: string): void}} */
export function keeper({ item }, { readVault = getSecret, writeVault = putItem } = {}) {
  return {
    read(field) {
      try {
        return readVault(item, field) || null;
      } catch (e) {
        if (e.code === EXIT.NOT_FOUND || e.code === EXIT.FIELD_NOT_FOUND) return null;
        throw e;
      }
    },
    write(field, value) {
      writeVault(item, [{ name: field, value, type: "secret" }]);
    },
  };
}
