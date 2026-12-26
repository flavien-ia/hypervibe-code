// scaleway-rights.mjs - What the account's API key may do, READ at the provider, never supposed
// (decision of 19/11/2026: a module says itself ready only once every right the stack's gestures
// need has been checked by a read that changes nothing).
//
// A key of this provider is borne by an application (or a person), and its rights are the rules of
// the policies attached to that bearer: each rule names permission sets and the scope they hold
// on (some Projects, every Project of the organisation, or the organisation itself). Three reads
// say them: who bears the key, the organisation's policies, the rules of the bearer's ones. None
// of them writes, and none needs more than the right every module of this provider already asks
// for (the one that manages the organisation's identities).
//
// Every module that works with this account's key (the site's host, the storage, the database,
// the clock, the processes) declares the sets it needs and asks here which ones are missing: its
// `status()` then answers `missing` (the sets to add to the key), `untried` (what could not be
// read) and the `procedure` that adds them, the convention the zone's module already follows.
// Next to scaleway-account.mjs, which every one of those modules already imports.
//
// The shape of a rule read back (`permission_set_names`, `project_ids`) is the one the modules
// write and compare (tried on real accounts, 23/09 to 06/10/2026). The scope "every Project"
// (`organization_id` on the rule, no `project_ids`) is read from the provider's API reference:
// to read again on an account.

/** A set that gives every right on the resources of a scope: it covers each product's own set. */
const COVERS_RESOURCES = new Set(["AllProductsFullAccess"]);
/** The sets that hold on the organisation itself, never on a Project. */
const ORGANISATION_SETS = new Set(["IAMManager", "ProjectManager", "OrganizationManager", "IAMReadOnly", "ProjectReadOnly"]);

/**
 * What a module needs: one entry per permission set.
 * @typedef {{set: string, everywhere?: boolean, why?: string}} Need
 *   `everywhere`: the set must hold on every Project (the harness makes a Project per project);
 *   false: holding on some Projects is enough (the key's own Project).
 */

/** The rights of the key's bearer, read. Never throws for a refusal: says what could not be read.
 *  @param {object} account  scalewayAccount(...) of scaleway-account.mjs
 *  @returns {Promise<{readable: boolean, reason?: string, detail?: string, bearer?: object,
 *    organizationId?: string, sets?: Map<string, {everywhere: boolean, organisation: boolean, projects: Set<string>}>}>} */
export async function readKeyRights(account) {
  let who;
  try {
    who = await account.identity();
  } catch (e) {
    return { readable: false, reason: e?.permission || e?.status === 403 ? "rights" : e?.status === 401 ? "refused" : "unreachable", detail: e?.message ?? String(e) };
  }
  if (who.bearer?.type !== "application") {
    // A person's key carries that person's rights, through their own policies and their groups':
    // nothing here reads them whole. The sheets ask for an application's key.
    return { readable: false, reason: "person", bearer: who.bearer, organizationId: who.organizationId, detail: "The key is borne by a person, not by an application: its rights are that person's, and are not read here." };
  }
  const sets = new Map();
  try {
    const policies = (await account.listPolicies(who.organizationId)).filter((p) => p?.application_id === who.bearer.id);
    for (const policy of policies) {
      for (const rule of await account.rulesOf(policy.id)) {
        const projects = Array.isArray(rule?.project_ids) ? rule.project_ids.filter(Boolean) : [];
        const organisationWide = !projects.length && Boolean(rule?.organization_id);
        for (const name of rule?.permission_set_names ?? []) {
          if (!sets.has(name)) sets.set(name, { everywhere: false, organisation: false, projects: new Set() });
          const at = sets.get(name);
          if (organisationWide) {
            at.everywhere = true;
            at.organisation = true;
          }
          for (const p of projects) at.projects.add(p);
        }
      }
    }
  } catch (e) {
    return { readable: false, reason: e?.permission || e?.status === 403 ? "rights" : "unreachable", bearer: who.bearer, organizationId: who.organizationId, detail: e?.message ?? String(e) };
  }
  return { readable: true, bearer: who.bearer, organizationId: who.organizationId, sets };
}

/** Whether the rights read hold one need. */
function holds(sets, need) {
  const named = [need.set, ...(ORGANISATION_SETS.has(need.set) ? [] : [...COVERS_RESOURCES])];
  for (const name of named) {
    const at = sets.get(name);
    if (!at) continue;
    if (ORGANISATION_SETS.has(need.set)) return true;
    if (at.everywhere || (!need.everywhere && at.projects.size > 0)) return true;
  }
  return false;
}

/** How a need is said to the person: the set, and the scope it must hold on. */
export const lineOf = (need) => (ORGANISATION_SETS.has(need.set) ? `${need.set} (on the organisation)` : need.everywhere ? `${need.set} (on all Projects)` : need.set);

/**
 * What a module's `status()` adds to its answer once the key is known good: the convention of the
 * zone's module (`missing`, `untried`, `procedure`).
 * @param {object} account    scalewayAccount(...)
 * @param {Need[]} needs      the sets this module's gestures need
 * @param {string} procedure  the section of the module's sheet that adds a set to the key
 * @returns {Promise<{missing: string[], untried: string[], rightsRead: boolean, rightsNote?: string, procedure?: string}>}
 */
export async function keyReadiness(account, needs, procedure) {
  const rights = await readKeyRights(account);
  if (!rights.readable) {
    // Not read is never "granted": every need stays untried, and the reason is said. A key that
    // may not even read its own rights lacks the right every module asks for first.
    const missing = rights.reason === "rights" ? needs.filter((n) => n.set === "IAMManager").map(lineOf) : [];
    return {
      missing,
      untried: needs.filter((n) => !missing.includes(lineOf(n))).map(lineOf),
      rightsRead: false,
      rightsNote: rights.reason === "person"
        ? "The key is borne by a person: its rights could not be read. The sheet asks for an application's key, whose rights are read and checked."
        : `The key's rights could not be read (${rights.detail ?? rights.reason}).`,
      procedure,
    };
  }
  const missing = needs.filter((n) => !holds(rights.sets, n)).map(lineOf);
  return { missing, untried: [], rightsRead: true, ...(missing.length ? { procedure } : {}) };
}
