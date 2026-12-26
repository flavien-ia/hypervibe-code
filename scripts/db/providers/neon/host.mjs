// host.mjs - Is this host one of Neon's?
//
// SQL over HTTP posts the WHOLE connection string, password included, in a header of a
// request to https://<host>/sql. The executor asks here first: a connection URL pointing
// anywhere else (another Postgres, a stale .env, a pasted value) is refused, never posted
// to whatever web server answers at that name.

/** True for ep-xxx.<region>.aws.neon.tech, its -pooler twin, and the (deprecated) azure hosts. */
export function hoteDuFournisseur(host) {
  return /(?:^|\.)neon\.tech$/i.test(String(host || ""));
}
