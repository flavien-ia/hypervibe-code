// credentials.mjs - Where THIS harness keeps the credential a storage module manages with.
//
// One file per harness, the only part of the storage capability that differs between them:
// the module says WHAT it needs (meta.secret: a vault item and its field, or its fields when
// the credential is a pair, and the environment names of the same values), the harness says
// WHERE it lives.
//
// Here (the person's harness, and the administrator's in an organisation): the vault. A
// closed vault is an answer of its own (codes 2 and 3), never a reason to look elsewhere:
// quietly falling back on a variable left in the machine's environment is how a stale
// token reaches the wrong account. Only a key the vault does not hold (4) is looked for in
// the environment, for an installation that predates the vault.

import { EXIT, ProviderError } from "../stack/contract.mjs";
import { getSecret } from "../vault/vault.mjs";

/** Where this harness keeps it, for the recette that checks each harness on its own terms. */
export const KEPT_IN = "vault";

/** A person's harness has the storage module make the site's own key, where its provider's
 *  account API can (decided on 19/11/2026: no more six steps of console by hand). An
 *  organisation's harness does not say so: its projects get their keys with a scope of their
 *  own (the module's projectAccess), and its facade keeps answering "made by hand" here. */
export const MAKES_SITE_KEY = true;

/** @param {{item: string, field?: string, fields?: Record<string, string>,
 *           env: string[]|Record<string, string[]>, label: string}} secret
 *  @param {{readVault?: (item: string, field: string) => string}} [where]  `readVault`: recettes only
 *  @returns {() => string|Record<string, string>} read once, when a verb needs it: a string for
 *           one field, an object keyed like `fields` for a pair */
export function managementCredential(secret, { readVault = getSecret } = {}) {
  let value = null;
  const readOne = (field, envNames) => {
    try {
      return readVault(secret.item, field);
    } catch (e) {
      if (e.code === EXIT.LOCKED || e.code === EXIT.EXPIRED) {
        throw new ProviderError(e.code, `The vault is closed: ${secret.label} cannot be read. Open the vault, then retry.`);
      }
      if (e.code !== EXIT.NOT_FOUND && e.code !== EXIT.FIELD_NOT_FOUND) throw e;
    }
    for (const name of envNames ?? []) {
      if (process.env[name]?.trim()) return process.env[name].trim();
    }
    // `absent`: nothing of this key on this machine, told apart from a key that is here and refused
    // (the inventory of /delete-project reads it, D5 of the pass before lot 9).
    throw new ProviderError(EXIT.NOT_CONFIGURED, `${secret.label} is not in the vault (item ${secret.item}, field ${field}).`, { absent: true });
  };
  // A field the module marks optional (`secret.optional`) may be missing: it is then left out.
  const optional = new Set(secret.optional ?? []);
  const readPair = () => Object.fromEntries(Object.entries(secret.fields).flatMap(([k, field]) => {
    try {
      return [[k, readOne(field, secret.env?.[k])]];
    } catch (e) {
      if (optional.has(k) && e.code === EXIT.NOT_CONFIGURED) return [];
      throw e;
    }
  }));
  return () => {
    if (value) return value;
    value = secret.fields ? readPair() : readOne(secret.field, secret.env);
    return value;
  };
}

// ── The exports' key a person makes by hand (lot 7, step 6) ─────────────────────
/** The item a project's exports' key is filed under, where only a person can make it (the storage
 *  module says so: meta.exportKeyByHand). Here: the person's vault, one item per project. */
export const exportKeyItem = (project) => `STORAGE_EXPORT_${String(project ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
/** Its fields: the two halves of the key, and the application it belongs to where the provider
 *  names it in the bucket's policy (exportKeyByHand.principal). */
export const EXPORT_KEY_FIELDS = Object.freeze({ accessKeyId: "access_key_id", secretAccessKey: "secret_access_key", principal: "principal" });

/** A project's exports' key, as the person filed it: read in the process that files it in the
 *  repository, never printed. `read()` answers null while it is not filed (whole), and throws when
 *  the vault is closed: a closed vault is never taken for a key that is missing.
 *  @param {string} project
 *  @param {{readVault?: (item: string, field: string) => string}} [where]  `readVault`: recettes only
 *  @returns {{item: string, space: null, read(o?: {principal?: boolean}): object|null}} */
export function exportKeyOf(project, { readVault = getSecret } = {}) {
  const item = exportKeyItem(project);
  const one = (field) => {
    try {
      return String(readVault(item, field) ?? "").trim();
    } catch (e) {
      if (e.code === EXIT.LOCKED || e.code === EXIT.EXPIRED) {
        throw new ProviderError(e.code, `The vault is closed: the exports' key of ${project} cannot be read. Open the vault, then retry.`);
      }
      if (e.code === EXIT.NOT_FOUND || e.code === EXIT.FIELD_NOT_FOUND) return "";
      throw e;
    }
  };
  return {
    item,
    space: null,
    read({ principal = false } = {}) {
      const key = { accessKeyId: one(EXPORT_KEY_FIELDS.accessKeyId), secretAccessKey: one(EXPORT_KEY_FIELDS.secretAccessKey) };
      if (principal) key.principal = one(EXPORT_KEY_FIELDS.principal);
      return key.accessKeyId && key.secretAccessKey && (!principal || key.principal) ? key : null;
    },
  };
}
