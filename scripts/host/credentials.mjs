// credentials.mjs - Where THIS harness keeps the credential a host module manages with.
//
// One file per harness, like the storage's: the module says WHAT it needs (meta.secret: a
// vault item and field, and the environment names of the same value), the harness says WHERE.
//
// Here (the person's harness), in this order, the one the harness has always followed for its
// host: a token given explicitly in the environment, then the sign-in the host's own command
// line left on this machine (the module's `localLogin()`: the person signs in once, in a
// browser, and that is the usual case), then the vault. The vault comes last because the
// person's sign-in does not need it: putting it first would stop every gesture on a closed
// vault that works without it. When the vault is reached and closed, that is an answer of
// its own (codes 2 and 3). The module knows where its command line keeps the sign-in; this
// file does not.

import { EXIT, ProviderError } from "../stack/contract.mjs";
import { getSecret } from "../vault/vault.mjs";

/** Where this harness keeps it, for the recette that checks each harness on its own terms. */
export const KEPT_IN = "vault";

/** This harness reaches the host itself (an organisation's collaborator reaches it through
 *  the forge's CI, and says so here). */
export const REACHES_HOST = "direct";

/** Whether the sign-in of the host's command line on this machine may stand for the credential. */
export const LOCAL_SIGN_IN = true;

/** @param {{item: string, field?: string, fields?: Record<string, string>,
 *           env: string[]|Record<string, string[]>, label: string}} secret
 *           `fields`: a credential that is a pair (an access key and its secret), each value in its
 *           own field of the item, with `env` naming, per key, where the same value may be given
 *  @param {{readVault?: (item: string, field: string) => string, localLogin?: () => string|null,
 *           env?: Record<string, string|undefined>}} [where]  `readVault`, `env`: recettes only
 *  @returns {(() => string|Record<string, string>) & {reset: () => void}} read once, when a verb
 *           first needs it (a string for one field, an object keyed like `fields` for a pair);
 *           `reset` forgets it, for a module that has just refreshed the sign-in it came from */
export function managementCredential(secret, { readVault = getSecret, localLogin = null, env = process.env } = {}) {
  let value = null;
  // A pair comes whole from the environment, or whole from the vault: never an access key from one
  // place and a secret from the other, which could belong to two different keys. A command line's
  // sign-in stands for a single token only.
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
        if (e.code === EXIT.LOCKED || e.code === EXIT.EXPIRED) {
          throw new ProviderError(e.code, `The vault is closed, and ${secret.label} is not in the environment. Open the vault, then retry.`);
        }
        if (e.code !== EXIT.NOT_FOUND && e.code !== EXIT.FIELD_NOT_FOUND) throw e;
      }
      if (v) out[k] = v;
      else missing.push(secret.fields[k]);
    }
    if (missing.length) {
      // `absent`: nothing of this key on this machine, told apart from a key that is here and refused
      // (the inventory of /delete-project reads it, D5 of the pass before lot 9).
      throw new ProviderError(EXIT.NOT_CONFIGURED, `${secret.label} was found nowhere whole: not in the environment, and the vault lacks ${missing.join(", ")} (item ${secret.item}).`, { absent: true });
    }
    return out;
  };
  const read = () => {
    if (secret.fields) return readPair();
    for (const name of secret.env ?? []) {
      if (env[name]?.trim()) return env[name].trim();
    }
    const signedIn = typeof localLogin === "function" ? localLogin() : null;
    if (signedIn) return signedIn;
    try {
      return readVault(secret.item, secret.field);
    } catch (e) {
      if (e.code === EXIT.LOCKED || e.code === EXIT.EXPIRED) {
        throw new ProviderError(e.code, `The vault is closed, and ${secret.label} is neither in the environment nor signed in on this machine. Sign in, or open the vault, then retry.`);
      }
      if (e.code !== EXIT.NOT_FOUND && e.code !== EXIT.FIELD_NOT_FOUND) throw e;
    }
    throw new ProviderError(EXIT.NOT_CONFIGURED, `${secret.label} was found nowhere: not in the environment, no sign-in on this machine, not in the vault (item ${secret.item}, field ${secret.field}).`, { absent: true });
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
