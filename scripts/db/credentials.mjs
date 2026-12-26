// credentials.mjs - Where THIS harness keeps the credential a database module manages with.
//
// One file per harness, the only part of the database capability that differs between
// them: the module says WHAT it needs (meta.secret), the harness says WHERE it lives.
//
// Here (the person's harness, and the administrator's in an organisation): the vault, read
// exactly as the storage capability reads it. A closed vault is an answer of its own (codes
// 2 and 3), never a reason to look elsewhere. A collaborator's harness carries another file
// under this name: it holds NO provider key at all (rule 7 of contract.mjs).

import { EXIT, ProviderError } from "../stack/contract.mjs";
import { putItem } from "../vault/vault.mjs";

export { KEPT_IN, managementCredential } from "../storage/credentials.mjs";

/** Whether this harness may manage databases at the provider. */
export const MANAGES_DATABASES = true;

/** Where an organisation files the connection of a database a copy was put back into (db.mjs
 *  restore-backup). Not here: the person's harness writes it in the project's .env itself (connection.mjs, RESTORED_ENV). */
export const restoredConnection = null;

/** Records a setting that is NOT a secret next to the credential (which organisation of the
 *  account is read, for instance): merged into the same vault item, never replacing it.
 *  @returns {"created"|"updated"} */
export function recordSetting(secret, fieldKey, value, { service, writeVault = putItem } = {}) {
  const field = secret?.fields?.[fieldKey];
  if (!field) throw new ProviderError(EXIT.ERROR, `This module declares no field "${fieldKey}" next to its credential.`);
  return writeVault(secret.item, [{ name: field, value, type: "text" }], { service });
}
