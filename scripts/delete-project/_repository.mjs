// _repository.mjs - The project's repository at its forge, as /delete-project designates it, and
// the one repository the harness deletes itself, through the forge's facade (scripts/forge/forge.mjs):
// no provider is named here (lot 7, steps 3b and 5f-bis).
//
// Rule 1 of the forge contract: the repository the project's manifest declares (the neutral kind,
// or a kind the forge's module wrote before its seam), else the one the project's folder pushes to
// (origin, read by the contract's one analysis); the signed-in account and the project's name only
// when the folder pushes nowhere, said as a guess. A read that failed is said as such, never taken
// for "no repository" (rule 4: until 3.4.7 the manual deletion step disappeared on a failed read).
//
// Rule 13 (decision of 10/10/2026: what the 3.4.9 did for one forge, written for the facade):
// /delete-project deletes ONE repository itself, the one /bootstrap created for this project and
// wrote in its manifest, which is also the one its folder pushes to (repositoryToDelete). The right
// to delete it is read at the inventory, so that the person gives it before the execution, never in
// the middle of it, and never in their place (settleRepositoryDeletion); the execution decides again
// from the inventory's facts, reads the right again, and deletes last (deleteProjectRepository). Any
// other repository stays the person's own gesture, with the module's procedure: a repository holds
// the code and its whole history, and none is deleted on a guess.
//
// Not a CLI: tests/test-delete-repository.mjs holds it.

import { MANIFEST_KIND } from "../forge/contract.mjs";
import { EXIT } from "../stack/contract.mjs";

/** The manifest kinds a repository of this forge is recorded under: the neutral one, and those its
 *  module wrote before its seam. */
const kindsOf = (module) => new Set([MANIFEST_KIND, ...(module?.meta?.manifest?.kinds ?? [])]);
/** Whether two names designate the same repository at the forge, which reads them whatever their case. */
const sameName = (a, b) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
/** Whether the forge's module lets the harness delete a repository (it carries both verbs, or neither). */
const deletes = (module) => typeof module?.deletionRight === "function" && typeof module?.deleteRepository === "function";
/** Where the module says a deletion is done by hand, when it does not let the harness do it. */
const byHand = (module) => (module?.meta?.unsupported?.deleteRepository ? { procedure: module.meta.unsupported.deleteRepository } : {});
/** The right to delete, as the module reads it; a module that throws instead of saying it cannot
 *  tell is read as "cannot tell" (rule 4: never taken for a right). */
async function rightOf(module, repo) {
  try {
    return (await module.deletionRight(repo)) ?? { ok: null, reason: "the forge's module said nothing" };
  } catch (e) {
    return { ok: null, reason: String(e?.message ?? e).slice(0, 300) };
  }
}

/** Whether a manifest entry records a repository, whichever forge's module wrote it: the neutral
 *  kind, or a kind of a module from before its seam (they all name a repository). Read without
 *  opening any forge: a project that has none must not need one to be told so. */
const recordsRepository = (r) => typeof r?.kind === "string" && (r.kind === MANIFEST_KIND || /repo/i.test(r.kind));

/**
 * A project that has NO forge (decision of the author, 21/11/2026, after a real deletion on the
 * European stack): its site is built by its host from this machine (the host's facade says
 * `selfBuilds`), its manifest declares no repository, and its folder pushes nowhere (no remote at
 * all, or no git). Then nothing is looked for at a forge, nothing is asked, and nothing is said of
 * a repository: the forge is not part of this project, and "nobody is signed in to the forge" was
 * a question about nothing. Any doubt (a host that does not build by itself, a remote, a declared
 * repository, git that did not answer) gives null: the repository is looked for as before.
 * @param {{selfBuilds: boolean, declared?: object[], remotes: string[]|null}} facts
 * @returns {{exists: false, none: true, reason: string}|null}
 */
export function withoutForge({ selfBuilds, declared = [], remotes = null } = {}) {
  if (selfBuilds !== true) return null;
  if (!Array.isArray(remotes) || remotes.length > 0) return null;
  if ((Array.isArray(declared) ? declared : []).some(recordsRepository)) return null;
  return { exists: false, none: true, reason: "the site is built by its host from this machine, the project's manifest declares no repository and its folder pushes nowhere: the project has no forge" };
}

/**
 * @param {{project: string, forge: {module: object, provider: string, displayName: string},
 *          declared?: {kind: string, name?: string}[], origin?: {host: string, path: string}|null}} deps
 *        `declared`: the manifest's resources; `origin`: the address the folder pushes to, as the
 *        facade's remoteOf() reads it (null: the folder pushes nowhere)
 * @returns {Promise<object>} the inventory section: `exists`, `repo`, `url`, `private`, `provider`,
 *          `foundVia` ("manifest" | "origin") or `guessed: true`, `pushes` (the folder pushes to THIS
 *          repository), `pendingDeletion` (the forge deletes it already, and keeps it until a day),
 *          `procedure`; `looked` when the forge said it is not there, `error` when a read failed,
 *          `skipped` when the folder pushes to another forge.
 */
export async function repositoryOf({ project, forge, declared = [], origin = null }) {
  const { module, provider, displayName } = forge;
  const setup = typeof module.requirements === "function" ? module.requirements()?.setup ?? null : null;
  const base = { provider, displayName, ...(setup ? { procedure: `${setup}#delete-repository` } : {}) };
  try {
    const kinds = kindsOf(module);
    const fromManifest = declared.find((r) => kinds.has(r?.kind) && typeof r.name === "string" && r.name.includes("/"));
    let full = null;
    let foundVia = null;
    let guessed = false;
    if (fromManifest) {
      full = fromManifest.name;
      foundVia = "manifest";
    } else if (origin) {
      if (!(module.meta?.hosts ?? []).includes(origin.host)) return { ...base, exists: false, skipped: `the project's folder pushes to ${origin.host}, not to ${displayName}` };
      full = origin.path;
      foundVia = "origin";
    } else {
      const me = (await module.signedInAccount()).login;
      if (!me) return { ...base, exists: false, error: `the project's folder pushes to no repository, and nobody is signed in to ${displayName} on this machine: the repository was not looked for` };
      full = `${me}/${project}`;
      guessed = true;
    }
    const how = guessed ? { guessed: true } : { foundVia };
    try {
      const r = await module.repository(full);
      // Whether the folder pushes to THIS repository, as the forge names it (rule 13 asks it).
      const pushes = Boolean(origin && (module.meta?.hosts ?? []).includes(origin.host) && sameName(origin.path, r.repo));
      return { ...base, exists: true, repo: r.repo, url: r.url, private: r.private, ...how, pushes, ...(r.pendingDeletion ? { pendingDeletion: r.pendingDeletion } : {}) };
    } catch (e) {
      if (e?.code === EXIT.NOT_FOUND) return { ...base, exists: false, looked: full, ...how };
      return { ...base, exists: false, looked: full, ...how, error: String(e?.message ?? e).slice(0, 300) };
    }
  } catch (e) {
    return { ...base, exists: false, error: String(e?.message ?? e).slice(0, 300) };
  }
}

/**
 * Rule 13: whether /delete-project deletes the repository itself. Only the one /bootstrap created
 * for this project: declared in its manifest by /bootstrap, at this forge, not shared, named as the
 * forge names it, and the one the project's folder pushes to. Any other (found by the account and
 * the project's name, adopted from the folder's remote, declared by another skill, or shared) stays
 * a manual step. Decided from the inventory's facts alone: deleteProjectRepository decides again
 * before deleting, and never trusts a flag the inventory carries.
 * @param {object} section the inventory's `repository` section (repositoryOf)
 * @param {object[]} declared the resources the project's manifest declares
 * @param {object} module the forge's module (the kinds it recorded a repository under)
 * @returns {{deletable: true, repository: string} | {deletable: false, reason: string, pending?: true, until?: string|null}}
 */
export function repositoryToDelete(section, declared = [], module = null) {
  if (!section?.exists) return { deletable: false, reason: "no repository was found" };
  if (section.pendingDeletion) {
    const until = section.pendingDeletion.until ?? null;
    return { deletable: false, pending: true, until, reason: `${section.displayName ?? "the forge"} deletes it already${until ? `, and keeps it until ${until}` : ""}` };
  }
  if (section.guessed === true || !["manifest", "origin"].includes(section.foundVia)) {
    return { deletable: false, reason: "the repository was found by the signed-in account and the project's name, not by the project's manifest or folder: none is deleted on a guess" };
  }
  if (section.pushes !== true) return { deletable: false, reason: `the project's folder does not push to ${section.repo}` };
  const kinds = kindsOf(module);
  const repos = (Array.isArray(declared) ? declared : []).filter((r) => kinds.has(r?.kind) && typeof r.name === "string");
  const same = repos.find((r) => sameName(r.name, section.repo));
  if (!same) {
    return {
      deletable: false,
      reason: repos.length
        ? `the project's manifest declares ${repos.map((r) => r.name).join(", ")}, and the forge names this repository ${section.repo}`
        : "the project's manifest does not declare this repository",
    };
  }
  if (same.shared === true) return { deletable: false, reason: "the project's manifest declares this repository shared with other projects" };
  // The neutral kind names its forge; a kind a module wrote before its seam is that forge's own.
  const provider = same.provider ?? same.fields?.provider ?? null;
  if (same.kind === MANIFEST_KIND && provider !== (section.provider ?? null)) {
    return { deletable: false, reason: `the project's manifest declares this repository at ${provider ?? "a forge it does not name"}, not at ${section.displayName ?? section.provider}` };
  }
  if (same.addedBy !== "bootstrap") {
    return { deletable: false, reason: `the project's manifest has this repository from ${same.addedBy ? `"${same.addedBy}"` : "an unknown source"}, not from /bootstrap: only a repository /bootstrap created is deleted here` };
  }
  return { deletable: true, repository: section.repo };
}

/**
 * The inventory's word on the repository, written into its section: `deletion` says whether
 * /delete-project deletes it (and why not), and, when it would, whether this identity has the right
 * (`deletion.right`, read now: the person is asked for it before the execution).
 */
export async function settleRepositoryDeletion(section, declared, forge) {
  if (!section || typeof section !== "object" || !forge?.module) return section;
  const module = forge.module;
  const decided = repositoryToDelete(section, declared, module);
  if (decided.deletable && !deletes(module)) {
    section.deletion = { deletable: false, reason: `${forge.displayName} does not let the harness delete a repository`, ...byHand(module) };
    return section;
  }
  section.deletion = decided;
  if (decided.deletable) section.deletion.right = await rightOf(module, decided.repository);
  return section;
}

/**
 * The deletion itself, last of all (execute-deletions.mjs): decided again from the inventory's facts
 * and the manifest, at the forge the inventory read; the repository read again there (gone since,
 * deleted by the forge already, or named otherwise since), the right read again, then the module's
 * verb, which reads the repository back. Any other repository is handed to the person, with the
 * module's procedure.
 * @param {{section: object, declared?: object[], forge: {module: object, provider: string, displayName: string}}} deps
 * @returns {Promise<object>} the executor's result: "deleted" (`results`: the repository, its
 *          `state` "deleted", "pending" with `until`, or "absent"), "skipped" (`manual`, `reason`; or
 *          `pending`, the forge deletes it already) or "failed" (`manual`, `error`, and `right`
 *          when the right is what stopped it)
 */
export async function deleteProjectRepository({ section, declared = [], forge }) {
  if (!section?.exists) return { status: "skipped", reason: "no repository in the inventory" };
  const module = forge.module;
  const manual = { manual: true, repository: section.repo, url: section.url ?? null, ...(section.procedure ? { procedure: section.procedure } : {}) };
  if (section.provider && forge.provider !== section.provider) {
    return { status: "skipped", ...manual, reason: `the inventory found it at ${section.displayName ?? section.provider}, and the project's forge is now ${forge.displayName}: nothing was asked of either` };
  }
  const target = repositoryToDelete(section, declared, module);
  if (target.pending) return { status: "skipped", repository: section.repo, url: section.url ?? null, pending: true, ...(target.until ? { until: target.until } : {}), reason: target.reason };
  if (!target.deletable) return { status: "skipped", ...manual, reason: target.reason };
  if (!deletes(module)) return { status: "skipped", ...manual, reason: `${forge.displayName} does not let the harness delete a repository`, ...byHand(module) };
  // Read again at the forge: gone since the inventory (deleted by hand), deleted by the forge
  // already, or named otherwise since; a read that fails stops it (rule 4).
  let now;
  try {
    now = await module.repository(target.repository);
  } catch (e) {
    if (e?.code === EXIT.NOT_FOUND) return { status: "deleted", results: [{ repository: target.repository, url: section.url ?? null, state: "absent" }] };
    return { status: "failed", ...manual, error: `${target.repository} could not be read again at ${forge.displayName} (${String(e?.message ?? e).slice(0, 200)}): nothing was asked of it` };
  }
  if (now?.pendingDeletion) {
    return { status: "skipped", repository: now.repo ?? target.repository, url: section.url ?? null, pending: true, ...(now.pendingDeletion.until ? { until: now.pendingDeletion.until } : {}), reason: `${forge.displayName} deletes it already` };
  }
  if (typeof now?.repo === "string" && !sameName(now.repo, target.repository)) {
    return { status: "skipped", ...manual, reason: `${forge.displayName} names it ${now.repo} since the inventory: nothing was asked of it` };
  }
  const right = await rightOf(module, target.repository);
  if (right.ok !== true) {
    return {
      status: "failed",
      ...manual,
      right,
      error: `${right.reason ?? (right.ok === false ? "no right to delete it" : "the right to delete it could not be read")}: nothing was asked of ${forge.displayName}`,
    };
  }
  try {
    const done = await module.deleteRepository(target.repository);
    return { status: "deleted", results: [{ repository: done?.repo ?? target.repository, url: section.url ?? null, state: done?.state ?? "deleted", ...(done?.until ? { until: done.until } : {}) }] };
  } catch (e) {
    // Gone before the gesture (deleted by hand since the inventory): nothing is left to delete.
    if (e?.code === EXIT.NOT_FOUND) return { status: "deleted", results: [{ repository: target.repository, url: section.url ?? null, state: "absent" }] };
    return { status: "failed", ...manual, error: String(e?.message ?? e).slice(0, 300) };
  }
}

/**
 * The weekly export of the project's database (lot 7, step 6), in a repository the person keeps once
 * the database is destroyed: it would run on against a database that is gone, fail every week, and
 * have the forge email each failure. Paused at the forge and read back, as a scheduled task is
 * (revue finale, 2.4). The bucket of the exports stays, with the copies it made, like the clock's
 * backups kept apart: only the person deletes it. A read that failed is said, never "no export".
 * @param {{forge: {module: object, displayName?: string}, repo: string}} deps
 * @returns {Promise<{status: "paused"|"skipped"|"failed", path?: string, reason?: string, error?: string}>}
 */
export async function pauseExportAutomation({ forge, repo }) {
  const module = forge.module;
  if (typeof module?.exportAutomation !== "function" || typeof module?.setAutomationEnabled !== "function") {
    return { status: "skipped", reason: "this forge carries no weekly export" };
  }
  let info;
  try {
    info = await module.exportAutomation(repo);
  } catch (e) {
    return { status: "failed", error: `the export's automation could not be read: ${String(e?.message ?? e).slice(0, 200)}` };
  }
  if (!info) return { status: "skipped", reason: "no weekly export in the repository" };
  if (info.state !== "active") return { status: "skipped", path: info.path, reason: `the export does not run (${info.state})` };
  try {
    const back = await module.setAutomationEnabled(repo, info.path, false);
    if (back?.enabled !== false) return { status: "failed", path: info.path, error: "its pause was not read back" };
    return { status: "paused", path: info.path };
  } catch (e) {
    return { status: "failed", path: info.path, error: `its pause failed: ${String(e?.message ?? e).slice(0, 200)}` };
  }
}
