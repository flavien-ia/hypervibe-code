// credentials.mjs - Where THIS harness keeps the key a zone host's module manages with.
//
// One file per harness, the only part of the dns capability that differs between them: the
// module says WHAT it needs (meta.secret: a vault item and its field, the environment names of the
// same value), the harness says WHERE it lives.
//
// Here (the person's harness): the vault. A closed vault is an answer of its own (codes 2 and 3),
// never a reason to look elsewhere: quietly falling back on a variable left in the machine's
// environment is how a stale key reaches the wrong account (S3). Only a key the vault does not hold
// (4) is looked for in the environment, for an installation that predates the vault.

import { EXIT, ProviderError } from "../stack/contract.mjs";
import { getSecret } from "../vault/vault.mjs";

/** Where this harness keeps it, for the recette that checks each harness on its own terms. */
export const KEPT_IN = "vault";

/** @param {{item: string, field: string, env?: string[], label: string}} secret
 *  @param {{readVault?: (item: string, field: string) => string, env?: Record<string, string|undefined>}} [where]
 *         recettes only
 *  @returns {(() => string) & {reset: () => void}} the key, read once, when a verb first needs it */
export function managementCredential(secret, { readVault = getSecret, env = process.env } = {}) {
  let value = null;
  const read = () => {
    try {
      const v = String(readVault(secret.item, secret.field) ?? "").trim();
      if (v) return v;
    } catch (e) {
      if (e.code === EXIT.LOCKED || e.code === EXIT.EXPIRED) {
        throw new ProviderError(e.code, `The vault is closed: ${secret.label} cannot be read. Open the vault, then retry.`);
      }
      if (e.code !== EXIT.NOT_FOUND && e.code !== EXIT.FIELD_NOT_FOUND) throw e;
    }
    for (const name of secret.env ?? []) {
      if (env[name]?.trim()) return env[name].trim();
    }
    throw new ProviderError(EXIT.NOT_CONFIGURED, `${secret.label} is not in the vault (item ${secret.item}, field ${secret.field}): /start-hypervibe-code sets it up.`);
  };
  const credential = () => {
    value ??= read();
    return value;
  };
  credential.reset = () => {
    value = null;
  };
  return credential;
}
