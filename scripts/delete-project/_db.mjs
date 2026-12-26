// _db.mjs - /delete-project and a project's database: what is asked of its module, and what its
// answer becomes in the report. Kept apart from execute-deletions.mjs (a script that runs as a
// process, with the machine's own keys) so that a recette holds it in memory.

/** The database a module is asked to destroy: the one the inventory found, with WHERE it lives.
 *  A provider with several regions is asked there, never at a default one: a database of another
 *  region would not be found, and the copies its backup made would be looked for in the wrong place. */
export const toDestroy = (p) => ({ id: p.id, name: p.name, ...(p.region ? { residency: p.region } : {}) });

/** What /delete-project asks of the database's module (decision of the author, 21/11/2026): the copies
 *  its backup made that are kept apart from it go WITH it, and the project's scope at the provider
 *  once nothing is left in it. The inventory shows them before the person decides (backupsOf). */
export const DESTROY_OPTIONS = Object.freeze({ withBackups: true });

/** What the report keeps of a destroyed database: what went with it, what its module should have
 *  removed and could not (`left`), the copies its backup made apart from it (`backups`: destroyed,
 *  with their number, or still there, with why), and the project's scope at the provider when the
 *  module removed it (`scopeRemoved`). */
export function destroyedEntry(p, r) {
  const b = r?.backups;
  const backups = !b?.bucket
    ? null
    : b.destroyed === true
      ? { bucket: b.bucket, destroyed: true, objectsDeleted: Number(b.objectsDeleted) || 0 }
      : { bucket: b.bucket, kept: true, ...(b.error ? { error: String(b.error) } : {}) };
  return {
    id: p.id,
    name: p.name,
    status: "deleted",
    copiesDestroyed: r?.copiesDestroyed,
    ...(backups ? { backups } : {}),
    ...(typeof r?.scopeRemoved === "string" && r.scopeRemoved ? { scopeRemoved: r.scopeRemoved } : {}),
    ...(r?.scopeHeld?.scope && Array.isArray(r.scopeHeld.buckets) ? { scopeHeld: { scope: String(r.scopeHeld.scope), buckets: r.scopeHeld.buckets.map(String), line: String(r.scopeHeld.line ?? "") } } : {}),
    ...(Array.isArray(r?.exportAccessRemoved) && r.exportAccessRemoved.length ? { exportAccessRemoved: r.exportAccessRemoved.map(String) } : {}),
    ...(Array.isArray(r?.left) && r.left.length ? { left: r.left.map(String) } : {}),
  };
}

/** The database's module kept the project's scope because it still held buckets (`scopeHeld`), and
 *  said so in `left`. When those buckets were the weekly exports' and the deletion destroyed them
 *  afterwards (report.exports), that line is no longer true: the report said "delete it in the
 *  console" while the end of the run removed the scope itself (European stack, 18/12/2026). Run
 *  once the scopes are settled (removeEmptyScopes): the line is taken back when every bucket it
 *  named is gone; then the scope is either removed (said on the site's line, `scopeRemoved`), or
 *  still in a site's `remains` with what kept it (said there, `holdsOther` among them), or, with
 *  no site that names it, said once in `left` as an empty scope to delete in the console. A bucket
 *  that is still there keeps the line as it is. `scopeHeld` leaves the report: it was only for this. */
export function settleExportsLeft(report) {
  const gone = new Set((report?.exports?.buckets ?? []).filter((b) => b?.status === "deleted").map((b) => b.name));
  const sites = report?.deleted?.host?.results ?? [];
  const removed = new Set([...sites.map((s) => s?.scopeRemoved), ...(report?.deleted?.db?.results ?? []).map((r) => r?.scopeRemoved)].filter(Boolean));
  const stillSaid = new Set(sites.flatMap((s) => (Array.isArray(s?.remains) ? s.remains : []).map((x) => x?.scope)).filter(Boolean));
  for (const r of report?.deleted?.db?.results ?? []) {
    const held = r?.scopeHeld;
    if (!held) continue;
    delete r.scopeHeld;
    if (!held.buckets.every((b) => gone.has(b))) continue;
    const left = (r.left ?? []).filter((line) => line !== held.line);
    if (!removed.has(held.scope) && !stillSaid.has(held.scope)) {
      left.push(`the project ${held.scope} of the account: the bucket${held.buckets.length > 1 ? "s" : ""} it held (${held.buckets.join(", ")}) went with the weekly exports, and nothing here could remove it; once it shows no resource, delete it in the console, Settings, Delete Project`);
    }
    if (left.length) r.left = left;
    else delete r.left;
  }
  return report;
}

/** The copies a database's backup keeps apart from it, for the inventory: where (`bucket`,
 *  `residency`) and how much (`objectCount`, `sizeBytes`), read by the module's listBackups. A
 *  module without the verb, or that says it keeps none apart (unsupported), gives nothing; a read
 *  that failed is said (`backupsError`), never taken for "no copy" (rule 5 of the contract). */
export async function backupsOf(module, p) {
  if (typeof module?.listBackups !== "function") return {};
  try {
    const r = await module.listBackups({ ...toDestroy(p), project: p.name });
    if (!r?.place?.bucket) return {};
    const copies = Array.isArray(r.copies) ? r.copies : [];
    return { backups: { bucket: r.place.bucket, residency: r.place.residency ?? null, objectCount: copies.length, sizeBytes: copies.reduce((n, c) => n + (Number(c?.size) || 0), 0) } };
  } catch (e) {
    // 6: the module keeps none apart; 4: no scope of the project at the provider, nothing apart.
    if (e?.code === 6 || e?.code === 4) return {};
    return { backupsError: String(e?.message ?? e).slice(0, 300) };
  }
}

/** A site's deletion says what it leaves at its host (`remains`), the project's scope among them
 *  where the host keeps one. Once the database's module has removed that scope, saying it stays
 *  would be false: those entries leave the report, the scope's removal said on the database's line. */
export function settleRemains(report) {
  const removed = new Set((report?.deleted?.db?.results ?? []).map((r) => r?.scopeRemoved).filter(Boolean));
  if (!removed.size) return report;
  for (const site of report?.deleted?.host?.results ?? []) {
    if (!Array.isArray(site.remains)) continue;
    site.remains = site.remains.filter((x) => !(x?.scope && removed.has(x.scope)));
    if (!site.remains.length) delete site.remains;
  }
  return report;
}

/** The scopes the sites' lines still say stay, removed by the host's own module once they are
 *  empty (decision of the author, 08/12/2026, after a real deletion of a project without a
 *  database on 07/12/2026: nobody removed the scope then, and the person was sent to the
 *  provider's console). `removeEmptyScope` is the host module's verb (scripts/host/contract.mjs),
 *  or anything else when the host has none: the report is then left as it is. Asked once per
 *  scope, after everything else of the project is gone. Removed: the entry leaves `remains`, and
 *  the site's line says it (`scopeRemoved`, with `scopeWaitedSeconds` when the host made the
 *  deletion wait). Already gone (`absent`): the entry leaves, nothing more is said. Not removed:
 *  the entry stays, its `why` completed by what was tried and why it did not work (`holdsOther`
 *  kept when the scope holds something else than the site). `say(scope)` is called before each
 *  wait, for a line of progress. */
export async function removeEmptyScopes(report, removeEmptyScope, { say } = {}) {
  if (typeof removeEmptyScope !== "function") return report;
  const asked = new Map();
  for (const site of report?.deleted?.host?.results ?? []) {
    if (!Array.isArray(site.remains)) continue;
    const kept = [];
    for (const entry of site.remains) {
      if (typeof entry?.scope !== "string" || !entry.scope) {
        kept.push(entry);
        continue;
      }
      if (!asked.has(entry.scope)) {
        if (typeof say === "function") say(entry.scope);
        let r;
        try {
          r = await removeEmptyScope({ scope: entry.scope });
        } catch (e) {
          r = { removed: false, why: String(e?.message ?? e).slice(0, 200) };
        }
        asked.set(entry.scope, r ?? { removed: false, why: "the host gave no answer" });
      }
      const r = asked.get(entry.scope);
      if (r.removed === true) {
        if (!r.absent) {
          site.scopeRemoved = entry.scope;
          if (Number(r.waitedSeconds) > 0) site.scopeWaitedSeconds = Number(r.waitedSeconds);
        }
        continue;
      }
      const tried = `The deletion tried to remove it itself and could not: ${String(r.why ?? "the host did not say why").replace(/[.\s]+$/, "")}.`;
      kept.push({ ...entry, why: entry.why ? `${String(entry.why).replace(/[.\s]+$/, "")}. ${tried}` : tried, ...(r.holdsOther === true ? { holdsOther: true } : {}) });
    }
    if (kept.length) site.remains = kept;
    else delete site.remains;
  }
  return report;
}

/** The bucket of the database's weekly exports, destroyed with the database (decision 19 of the
 *  pass before lot 9): it holds copies of the database that the project's repository made, and the
 *  backup the deletion asked for at its start covers the same data, so it goes under the database's
 *  answer (`backedUp`: true, or "refused" said by the person). `destroy(bucket, opts)` is the storage
 *  facade's (emptied, then deleted; refused when the manifest declares the bucket shared), asked
 *  once per bucket with its residency and its exact name. A bucket that resists is said, never
 *  counted as gone; each line keeps where the key the copies were written with is (`key`): a key a
 *  person made at the provider is taken away there, by a person.
 *  @returns {Promise<Array<{name: string, residency: string|null, status: "deleted"|"failed", objectsDeleted?: number, error?: string, key?: object}>>} */
export async function destroyExports(destroy, listed, backedUp) {
  const lines = [];
  for (const b of listed ?? []) {
    const line = { name: b.name, residency: b.residency ?? null, ...(b.key ? { key: b.key } : {}) };
    try {
      const r = await destroy({ name: b.name, residency: b.residency ?? null }, { confirm: b.name, backedUp });
      lines.push({ ...line, status: "deleted", objectsDeleted: r?.objectsDeleted ?? 0 });
    } catch (e) {
      lines.push({ ...line, status: "failed", error: String(e?.message ?? e).slice(0, 300), ...(e?.objectsDeleted ? { objectsDeleted: e.objectsDeleted } : {}) });
    }
  }
  return lines;
}

/** The folder the database is opened in to be destroyed: the project's, as the inventory read it,
 *  like the site, the storage, the zone and the clock; never the folder the command happens to run
 *  in, which can resolve another provider's module (revue finale, 2.6). */
export const dbFolderOf = (inventory, cwd) => (inventory?.localDir?.exists && inventory.localDir.path ? inventory.localDir.path : cwd);

/** The database is destroyed by the module the inventory read it with, or not at all: a module
 *  resolved since to another provider is refused before anything is asked of it. null: the same. */
export function providerChanged(section, provider) {
  if (!section?.provider || section.provider === provider) return null;
  return `the database was inventoried at ${section.provider}, and the project's folder now resolves ${provider}: nothing was destroyed. Run the inventory again.`;
}
