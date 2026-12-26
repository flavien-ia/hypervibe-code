// _shared-exclusion.mjs - A resource the project's manifest declares SHARED never leaves
// with the project, whatever its kind.
//
// The name scans of discover-resources.mjs may pick it up (a shared database, service, zone
// or repository whose name contains the project's); this takes it back out of the deletion
// inventory, into the section's `excluded` list, with the reason. Until the storage lot
// (18/09/2026) only a shared worker was taken out, and until 3.2.4 only
// five kinds of the thirteen the manifest knows: a shared Upstash database was still deleted
// for good, and so were shared DNS records, email routes, backup targets, scheduled pings and
// hosting projects, and a shared repository was offered for deletion. A shared bucket is set
// apart by the storage facade itself (scripts/storage/storage.mjs, classifyBuckets), before
// any list is built.

const EXCLUDED_REASON = "declared shared in the project manifest (never deleted here)";

const lower = (value) => String(value ?? "").toLowerCase();
const byIdOrName = (item, r) => Boolean((r.id && item.id === r.id) || (r.name && item.name === r.name));

/** Does an email routing rule deliver to this address? (`address`: as the zone's facade reads a
 *  rule since lot 8; `matchers` and `name`: the inventories written before.) */
function routesTo(rule, address) {
  const wanted = lower(address);
  if (!wanted) return false;
  return lower(rule.address) === wanted || (rule.matchers || []).some((m) => lower(m.value) === wanted) || lower(rule.name) === wanted;
}

/** kind -> where its resources sit in the inventory, and "is this entry that resource?".
 *  `list`: the array of a section; `flag`: the key that says the section holds something,
 *  which execute-deletions.mjs reads before deleting. A section that holds ONE resource (the
 *  backup target, the repository) has no list: `same` then reads the section itself. */
export const SHARED_RULES = {
  "cf-worker": { section: "workers", list: "workers", flag: "found", same: (item, r) => lower(item.id) === lower(r.name) },
  "stripe-webhook": {
    section: "stripe",
    list: "webhooks",
    flag: "webhooksFound",
    same: (item, r) => Boolean((r.id && item.id === r.id) || (r.name && item.url === r.name)),
  },
  "upstash-db": { section: "upstash", list: "databases", flag: "found", same: byIdOrName },
  // A shared zone keeps every record the name scan found in it: which of them belong to
  // this project is a person's call, never a guess made before an irreversible deletion.
  "dns-zone": {
    section: "dns",
    list: "records",
    flag: "found",
    same: (item, r) => Boolean((r.id && item.zoneId === r.id) || (r.name && lower(item.zoneName) === lower(r.name))),
  },
  // A record the zone's facade wrote for the project, by its identifier (lot 8, decision D2).
  "dns-record": { section: "dns", list: "records", flag: "found", same: (item, r) => Boolean(r.id) && String(item.recordId) === String(r.id) },
  "email-route": { section: "emailRouting", list: "rules", flag: "found", same: (item, r) => routesTo(item, r.name) },
  // The project's own key at its sender, revoked with the project (decision D1): one declared
  // shared stays, as anything shared does.
  "email-key": { section: "email", list: "keys", flag: "found", same: (item, r) => Boolean(r.id) && String(item.id) === String(r.id) },
  // The manifest records the task. A job of the clock carries its task; the inventories written
  // before the clock's facade only had a name, `<project>-<task>` since 2026-07-05.
  "cron-job": {
    section: "cronJobs",
    list: "jobs",
    flag: "found",
    same: (item, r, context) =>
      (Boolean(item.task) && lower(item.task) === lower(r.name)) ||
      lower(item.name) === lower(r.name) ||
      (Boolean(context.project) && lower(item.name) === `${lower(context.project)}-${lower(r.name)}`),
  },
  "db-backup": { section: "dbBackup", flag: "isTarget", same: (section, r) => Boolean(section.isTarget) && lower(section.entry?.name) === lower(r.name) },
};

// The repository: under the forge contract's neutral kind, or under a kind the forge's module
// wrote before the seam (meta.manifest.kinds), which the caller hands over. The section holds ONE
// repository, designated by its path at the forge ("owner/name").
const REPOSITORY = {
  section: "repository",
  flag: "exists",
  same: (section, r) => Boolean(section.exists) && Boolean(r.name) && lower(section.repo) === lower(r.name),
};

// A database: under the neutral kind, or under a kind its provider wrote before the seam, which
// the project's database module declares (meta.manifest.kinds) and the caller hands over.
const DATABASE = { section: "db", list: "projects", flag: "found", same: byIdOrName };

// The site: under the neutral kind, or under a kind its host wrote before the seam, which the
// project's host module declares (meta.manifest.kinds) and the caller hands over.
const SITE = { section: "host", list: "projects", flag: "found", same: byIdOrName };

/** The kinds that mean "the site" when the caller hands none (the neutral one). */
export const SITE_KINDS = ["host-app"];

/** Kinds whose sharing is handled elsewhere, and where: a shared bucket never enters the
 *  deletion inventory, the storage facade sets it apart itself. */
export const SET_APART_ELSEWHERE = { "r2-bucket": "storage", "storage-bucket": "storage" };

/** The kinds that mean "a database" when the caller hands none (the neutral one). */
export const DATABASE_KINDS = ["db-database"];

/** The kinds that mean "the repository" when the caller hands none (the neutral one). */
export const REPOSITORY_KINDS = ["repository"];

/** The kinds of the manifest that nothing here deletes, so that nothing needs to protect. The
 *  project's sending domain is shown and kept (lot 8, decision D2: removing it at the sender is the
 *  person's gesture, its procedure said); its key is revoked with the project (`email-key` above). */
export const NOT_DELETED_KINDS = ["ai-key", "email-domain"];

/** Every inventory section a rule reads: discover-resources.mjs hands them all over. */
export const SHARED_SECTIONS = [...new Set([...Object.values(SHARED_RULES).map((rule) => rule.section), DATABASE.section, SITE.section, REPOSITORY.section])];

/** Inventory sections that hold only the project's OWN registrations on its clock, which no
 *  manifest records and no sharing applies to, each with its reason. A section the deletion
 *  empties is either read by a sharing rule above, or named here. */
export const OWN_SECTIONS = Object.freeze({
  formerStack: "what the project's own manifest declares at a provider it no longer uses, found there by its identifier: the project's, never another's, and an entry the manifest marks shared is already set apart before this section is read",
  reminders: "a reminder is about this project's own credential (its database connection, its storage keys): it leaves with that credential, and nothing of it is shared",
});

/** A project's own registrations on the shared clock are never shared, whatever the manifest
 *  says (3.3.9): a scheduled task calls this project's own route, and a backup is this project's
 *  database's, shared only when the manifest declares that database shared. Marked shared by
 *  mistake (the clock is shared, the flag followed), they were taken out of the deletion, and the
 *  clock would have kept backing up a deleted database. manifest.mjs refuses the flag on them
 *  since; this covers the manifests written before.
 *  @param {{kind: string, shared?: boolean}} resource  a manifest entry
 *  @param {Array<{kind: string, shared?: boolean}>} resources  the whole manifest
 *  @param {{dbKinds?: Iterable<string>}} [context]  the kinds that mean "a database", as for excludeShared
 *  @returns {string|null} why its shared flag is ignored, or null when the flag holds */
export function sharedIgnoredReason(resource, resources = [], { dbKinds = DATABASE_KINDS } = {}) {
  if (!resource?.shared) return null;
  if (resource.kind === "cron-job") {
    return "a scheduled task calls this project's own route: it leaves with the project, even marked shared";
  }
  if (resource.kind === "db-backup" && !resources.some((r) => [...dbKinds].includes(r?.kind) && r.shared)) {
    return "the backup of this project's database, which the manifest does not declare shared: it leaves with the project, even marked shared";
  }
  return null;
}

/** Takes a declared shared resource out of its inventory section, in place.
 *  @param {Record<string, any>} sections  the inventory sections, as discover builds them
 *  @param {{kind: string, name?: string, id?: string}} resource
 *  @param {{dbKinds?: Iterable<string>, hostKinds?: Iterable<string>, repositoryKinds?: Iterable<string>, project?: string}} [context]
 *         the manifest kinds that mean "a database", "the site" and "the repository", and the project
 *         being deleted
 *  @returns {number} how many inventory entries left the deletion list */
export function excludeShared(sections, resource, { dbKinds = DATABASE_KINDS, hostKinds = SITE_KINDS, repositoryKinds = REPOSITORY_KINDS, project } = {}) {
  const kind = resource?.kind;
  const rule = [...dbKinds].includes(kind) ? DATABASE : [...hostKinds].includes(kind) ? SITE : [...repositoryKinds].includes(kind) ? REPOSITORY : SHARED_RULES[kind];
  if (!rule) return 0;
  const context = { project };
  const section = sections?.[rule.section];
  if (!section || typeof section !== "object") return 0;

  if (!rule.list) {
    if (!rule.same(section, resource, context)) return 0;
    const { excluded, ...held } = section;
    delete held[rule.flag];
    section.excluded = [...(excluded || []), { ...held, excludedReason: EXCLUDED_REASON }];
    section[rule.flag] = false;
    return 1;
  }

  if (!Array.isArray(section[rule.list])) return 0;
  const kept = [];
  let moved = 0;
  for (const item of section[rule.list]) {
    if (rule.same(item, resource, context)) {
      section.excluded = [...(section.excluded || []), { ...item, excludedReason: EXCLUDED_REASON }];
      moved += 1;
    } else {
      kept.push(item);
    }
  }
  if (moved) {
    section[rule.list] = kept;
    section[rule.flag] = kept.length > 0;
  }
  return moved;
}
