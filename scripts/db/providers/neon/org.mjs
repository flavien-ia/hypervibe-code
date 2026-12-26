// org.mjs - WHICH Neon organisation the harness is talking to.
//
// Neon's /projects endpoints are organisation-scoped, and that is easy to miss because
// omitting the scope does NOT fail. A personal API key with no `org_id` silently answers for
// the account's DEFAULT organisation. So an account whose databases live in an organisation
// it created gets an empty list (the name-collision guard then confidently reports "no
// clash") and a creation that lands somewhere else. Both failures are silent, which is what
// makes them expensive. An ORGANISATION key scopes itself and needs no parameter at all.
//
// Resolution order, deliberately explicit rather than clever:
//   1. an organisation named by the person (the vault's NEON.org_id, or the stack manifest)
//   2. exactly one organisation  -> unambiguous, use it
//   3. anything else             -> null, plus the reason: callers keep Neon's implicit
//      default and SAY so, instead of lying
//
// Never guess among several: `users/me/organizations` lists every organisation the key is a
// MEMBER of, other people's included. Picking the first one would create a database inside
// someone else's account.
//
// Only a REFUSAL of that endpoint means "organisation key". A throttled or failing API (408,
// 429, 5xx) and a rejected key (401) say nothing about the key: they are "undecided", and an
// undecided answer is never memoised.

/**
 * @param {{configured?: string|null, call: (path: string) => Promise<{ok: boolean, status: number, json: any}>}} p
 * @returns {Promise<{orgId: string|null, source: "configured"|"unique"|"key"|"none"|"ambiguous"|"unreachable", orgs: {id: string, name: string}[]}>}
 *   `source`: the contract's vocabulary (SCOPE_SOURCES of scripts/db/contract.mjs).
 */
export async function resolveOrg({ configured, call }) {
  const named = String(configured ?? "").trim();
  if (named) return { orgId: named, source: "configured", orgs: [] };
  let r;
  try {
    r = await call("/users/me/organizations");
  } catch {
    return { orgId: null, source: "unreachable", orgs: [] };
  }
  if (!r.ok) {
    const undecided = r.status === 401 || r.status === 408 || r.status === 429 || r.status >= 500;
    return { orgId: null, source: undecided ? "unreachable" : "key", orgs: [], httpStatus: r.status };
  }
  const orgs = (r.json?.organizations || []).map((o) => ({ id: o.id, name: o.name }));
  if (orgs.length === 1) return { orgId: orgs[0].id, source: "unique", orgs };
  return { orgId: null, source: orgs.length === 0 ? "none" : "ambiguous", orgs };
}

/** Append `org_id` to a path, whatever query string it already carries. */
export function withOrg(path, orgId) {
  if (!orgId) return path;
  return `${path}${path.includes("?") ? "&" : "?"}org_id=${encodeURIComponent(orgId)}`;
}

/** One sentence naming what was read and, when it could not be decided, how to decide it.
 *  The previous failure mode was not that the call was wrong: nothing said which
 *  organisation was being read. Shown to the person, hence in French. */
export function describeOrg(resolved) {
  const { orgId, source, orgs } = resolved;
  if (source === "configured") return `Organisation Neon : ${orgId} (réglée par toi).`;
  if (source === "unique") return `Organisation Neon : ${orgId} (la seule du compte).`;
  if (source === "key") return "Organisation Neon : celle de la clé (clé d'organisation).";
  if (source === "unreachable") return "Organisation Neon indéterminée (Neon n'a pas répondu) : lecture sur l'organisation par défaut du compte.";
  if (source === "none") return "Aucune organisation Neon sur ce compte : lecture sur l'espace personnel.";
  const liste = (orgs || []).map((o) => `${o.name} (${o.id})`).join(", ");
  return `Ce compte Neon appartient à plusieurs organisations : ${liste}. Faute de savoir laquelle porte tes projets, c'est l'organisation par défaut du compte qui est lue, ce qui peut passer à côté de bases existantes. Pour trancher, range son identifiant dans le coffre (champ org_id de l'élément NEON) ou relance /start-hypervibe-code.`;
}
