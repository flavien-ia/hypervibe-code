// credentials.mjs - Where THIS harness keeps the credential an AI module manages with.
//
// One file per harness, like the other capabilities': the module says WHAT it needs (meta.secret: a
// vault item and field, or a pair of fields, and the environment names of the same values), the
// harness says WHERE. Here (the person's harness): a key given explicitly in the environment, then
// the vault. A closed vault is an answer of its own (codes 2 and 3), never "no key".
//
// A module whose own script reads its key (the default provider's key script reads the vault
// itself, in its own process) is given this reader all the same, and never calls it.

import { EXIT, ProviderError } from "../stack/contract.mjs";
import { getSecret } from "../vault/vault.mjs";

/** Where this harness keeps it, for the recette that checks each harness on its own terms. */
export const KEPT_IN = "vault";

/** @param {{item: string, field?: string, fields?: Record<string, string>,
 *           env?: string[]|Record<string, string[]>, label: string}} secret
 *           `fields`: a credential that is a pair (an access key and its secret), each value in
 *           its own field of the item, with `env` naming, per key, where the same value may be given
 *  @param {{readVault?: (item: string, field: string) => string, env?: Record<string, string|undefined>}} [where]
 *           recettes only
 *  @returns {(() => string|Record<string, string>) & {reset: () => void}} read once, when a verb
 *           first needs it */
export function managementCredential(secret, { readVault = getSecret, env = process.env } = {}) {
  let value = null;
  const closed = (e) =>
    new ProviderError(e.code, `The vault is closed, and ${secret.label} is not in the environment. Open the vault, then retry.`);
  // A pair comes whole from the environment, or whole from the vault: never an access key from one
  // place and a secret from the other, which could belong to two different keys.
  const readPair = () => {
    const keys = Object.keys(secret.fields);
    const given = Object.fromEntries(keys.map((k) => [k, (secret.env?.[k] ?? []).map((n) => env[n]?.trim()).find(Boolean) ?? null]));
    if (keys.every((k) => given[k])) return given;
    const out = {};
    const missing = [];
    for (const k of keys) {
      let v = null;
      try {
        v = readVault(secret.item, secret.fields[k]);
      } catch (e) {
        if (e.code === EXIT.LOCKED || e.code === EXIT.EXPIRED) throw closed(e);
        if (e.code !== EXIT.NOT_FOUND && e.code !== EXIT.FIELD_NOT_FOUND) throw e;
      }
      if (v) out[k] = v;
      else missing.push(secret.fields[k]);
    }
    if (missing.length) {
      // `absent`: nothing of this key on this machine, told apart from a key that is here and refused
      // (the inventory of /delete-project reads it: the corrective 3.4.17, reported in R7c).
      throw new ProviderError(EXIT.NOT_CONFIGURED, `${secret.label} was found nowhere whole: not in the environment, and the vault lacks ${missing.join(", ")} (item ${secret.item}).`, { absent: true });
    }
    return out;
  };
  const read = () => {
    if (secret.fields) return readPair();
    for (const name of Array.isArray(secret.env) ? secret.env : []) {
      if (env[name]?.trim()) return env[name].trim();
    }
    try {
      const v = readVault(secret.item, secret.field);
      if (v) return v;
    } catch (e) {
      if (e.code === EXIT.LOCKED || e.code === EXIT.EXPIRED) throw closed(e);
      if (e.code !== EXIT.NOT_FOUND && e.code !== EXIT.FIELD_NOT_FOUND) throw e;
    }
    throw new ProviderError(EXIT.NOT_CONFIGURED, `${secret.label} was found nowhere: not in the environment, not in the vault (item ${secret.item}, field ${secret.field}).`, { absent: true });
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
