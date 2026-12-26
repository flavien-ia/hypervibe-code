// credentials.mjs - Who THIS harness's forge gestures are made as, and where its key would be.
//
// One file per harness (rule 3 of scripts/forge/contract.mjs): the module says WHAT an
// organisation's key is (meta.secret: a vault item, its fields, environment names), the harness
// says WHO acts.
//
// Here (the person's harness): the SESSION of this machine, the person signed in to the provider's
// command line. No key is read: a person's repositories are their own account's, and the sign-in
// of the command line is how the provider knows them.

/** Who acts (one of IDENTITIES), for the recette that checks each harness on its own terms. */
export const IDENTITY = "session";

/** @returns {(() => null) & {reset: () => void}} no key: the module acts with the sign-in of this
 *  machine */
export function managementCredential() {
  const credential = () => null;
  credential.reset = () => {};
  return credential;
}

/** What this harness adds under the module's options: nothing, for a person. */
export function forgeOptions() {
  return {};
}
