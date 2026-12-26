// contract.mjs - The forge capability: where the projects' code lives, and what hangs on it.
//
// FROZEN on 13/10/2026 (lot 7 of docs/conception-stack-modulaire.md, step 7e), once both providers
// had passed on real accounts: the default forge all along the lot, the second on 13/10/2026
// (step 5g: a person, an organisation with a service account of its group, the clock's watch),
// with the weekly export of a database (step 6e). Drafted on 06/10/2026 (step 1) from the
// inventory of the three harnesses (_outils/lot7/INVENTAIRE.md of the working copy: what they did
// with today's forge, twelve published defects corrected in the 3.4.7 / 2.4.6) and from the
// contract proposal the author decided on (_outils/lot7/PROJET-CONTRAT.md, plan section 10, point 20).
// Its last amendments before it froze came from the real trials (ownedAccounts) and from step 7b
// (what requirements().clis says of a tool's installation and sign-in).
//
// AMENDED on 30/11/2026, by the author's decision of the same day (decision 5 of 24/11/2026, the
// deletion of an organisation's project in two times): rule 13 says the second time. An
// organisation's repository is archived first, always; it is deleted only when the administrator
// answers yes to "delete for good?", after a double confirmation of its own, the project already
// archived. No verb nor list moved: the one deletion stays deleteRepository's.
//
// Frozen means: a verb, a rule or a list below changes here only by a decision written in the
// plan, with every module and the recette moved in the same change. The recette holds the frozen
// lists (test-forge-contract.mjs, "the contract is the frozen one"): a verb added in passing makes
// it fail. What a provider cannot do is never a reason to change the contract: it answers "not
// supported", with its procedure (code 6).
//
// The forge keeps the repositories of the projects, their branches and merge requests, their
// secrets and variables, their automations (deploy, preview, schedule, watch), the people who have
// access to them and the list of those who may publish. The site is another capability
// (scripts/host/contract.mjs), the clock another (scripts/clock/contract.mjs): the site reaches the
// forge for its automations, the clock may run on the forge's scheduler.
//
// A REPOSITORY belongs to a project. The harness designates it by the project's manifest, else by
// the repository its folder pushes to (parseRemote below, the ONE analysis of an address), and
// never by composing a name.
//
// IDENTITY. Every gesture is made either with the SESSION of this machine (the person signed in to
// the provider's command line) or with the ORGANISATION's key (the administrator's harness). Which
// one is decided once, by the harness (scripts/forge/credentials.mjs), never by a skill.
//
// Thirteen rules every provider keeps, because they are what the harness promises. Each one closes a
// defect the inventory found, the thirteenth a decision (10/10/2026).
//   1. A repository belongs to a project, and is designated, never guessed. By the project's
//      manifest, else by the repository its folder pushes to, read by ONE analysis (parseRemote,
//      which keeps a dot in a name and the groups of a forge that nests them); never "the account
//      signed in + the project's name".
//   2. A value never travels in clear. The standard input or the body of a request, never an
//      argument; sealed on the client where the provider allows it; a list gives names only.
//   3. Each gesture says which identity makes it, and the narrowest. The session or the
//      organisation's key, decided by the harness; each module says the narrowest key it can hold
//      (meta.narrowestAccess), and the automations it writes declare their rights and how long
//      they may run.
//   4. "Absent" (code 4) only after a lookup that succeeded. A failed read (a list, a comparison,
//      a variable, a run) is "unknown", and a destructive gesture or the withdrawal of a right
//      stops on "unknown".
//   5. Nothing is guessed: the account, the organisation, the default branch. Read at the provider
//      or in the vault; never "main" written by hand, never a name the command line did not set.
//   6. Started means THIS run, followed to its end. An automation started is followed by its
//      identifier or its commit; a rerun aims at THIS run; "the latest run" designates nothing.
//   7. Work is never lost. A branch is deleted only once its work is kept (a tag, set AND read
//      back); a machine never puts a local branch back on the remote one when it holds work not
//      sent yet.
//   8. Publishing to production is a confirmed human gesture. A merge into the default branch
//      publishes; the list of those who may publish is read through the facade, with one rule;
//      where the provider's plan allows a real barrier (a protected default branch), the module
//      says so (meta.barrier), and it is set only with the person's word.
//   9. A changed access is read back. Invitation, removal, role, right to publish: the forge is
//      read again after the gesture, pending invitations included, every page.
//  10. An edited automation is never replaced in silence. The harness's mark (markShipped) is on
//      every automation it writes, an organisation's included; a copy someone edited is theirs.
//  11. What the automations cost is said in one place, dated (limits()), and measured where the
//      provider allows it (quotas): a spent allowance stops the deployments too.
//  12. In an organisation, the repositories are the organisation's. Created with its key, in its
//      space; a collaborator creates none and holds no key; a project that enters or leaves goes
//      through the facade's transfer verbs.
//  13. A repository is archived; the harness deletes ONE, and on the person's word. The one
//      /bootstrap created for a person's project, deleted by /delete-project once the person has
//      confirmed it: designated by the project's manifest, written by /bootstrap, AND by the
//      address its folder pushes to, never by a guess; an organisation's repository is archived
//      first, and deleted only at the second time of its project's deletion (amendment of
//      30/11/2026): once archived, on the administrator's second yes with its own double
//      confirmation, designated by the name the forge gave it at the archiving, never composed.
//      The right to delete is read first, without changing anything at the forge
//      (deletionRight), and never given in the person's place: the gesture that gives it is said,
//      for the person to make; where the forge's tool keeps a right it gave until it is taken back,
//      the gesture that takes it back is said too (giveBack), for the person once the deletion is
//      done. The deletion names that repository and no other, is read back, and
//      is said as the forge did it: gone, or kept by the forge a while before it goes, with the
//      date (deleteRepository). Any other repository is the person's own gesture, with the
//      module's procedure.
//
// Errors are thrown as ProviderError (scripts/stack/contract.mjs): 4 absent, 6 unsupported (with
// its manual procedure), 7 not set up, 1 anything else, 2 and 3 a closed vault.

import { createHash } from "node:crypto";
import { EXIT, ProviderError } from "../stack/contract.mjs";

/** Who makes a gesture (rule 3): the person signed in on this machine, or the organisation's key. */
export const IDENTITIES = Object.freeze(["session", "organisation"]);

/** The manifest kind of a repository recorded from this contract on. */
export const MANIFEST_KIND = "repository";

/** The states a followed run ends in (rule 6). */
export const RUN_STATES = Object.freeze(["success", "failed", "canceled", "timeout"]);

/** What stands between a collaborator and production (rule 8), as a module says its plan has it:
 *  "protected-branch" the provider refuses a push or a merge to the default branch to whoever is
 *                     not allowed: a real barrier;
 *  "lock"             the deployment's automation reads the list of those who may publish and
 *                     stops: against a mistake, not against someone who can rewrite it. */
export const BARRIERS = Object.freeze(["protected-branch", "lock"]);

/** A collaborator's working branch, the same on every forge (git keeps branch names as they are). */
export const workBranch = (login) => `collab/${login}`;

/** The variable the deployment's lock reads (BARRIERS "lock"): the logins allowed to publish,
 *  separated by commas. Written and read through the facade only (rule 8). */
export const PUBLISH_LIST = "PROD_ALLOWLIST";

/** The module the repository's scripts import to speak to the forge's automations (the host's CI
 *  script, the sealed transport, a clock's watch), next to them (ciLayout.scripts), by THIS name at
 *  every forge: they name no forge. Each forge ships its own (ciFiles), in its own words, with the
 *  same functions (lot 7, 5e). */
export const CI_CONTEXT = "ci-context.mjs";
/** What a forge's context exports, whatever the forge: the run's inputs and who started it (and
 *  started it again), the repository, the commit, a value for the next steps, the step's summary,
 *  a value never printed again, and the three kinds of messages. */
export const CI_CONTEXT_EXPORTS = Object.freeze(["inputs", "actors", "repository", "commit", "output", "summary", "mask", "error", "warning", "notice"]);

/** What a database module declares for an organisation's continuous integration (its
 *  ci/index.mjs), checked before any automation is written with it (lot 7, 5f-3b): its secrets
 *  (repoSecrets), how a preview gets the branch's own copy (branchCopy: a script of its own, and
 *  the arguments written before the command it runs), and the guard of a schema change that
 *  removes something (schemaGuard: a script, its arguments, the code of a change that would lose
 *  data). null: it declares nothing. A declaration that is not one throws: an automation never
 *  calls what it cannot name. */
export function databaseCi(database) {
  if (database === null || database === undefined) return null;
  const bad = (why) => new ProviderError(EXIT.ERROR, `The database module's declaration for continuous integration ${why}: no automation was written.`);
  const secrets = database.repoSecrets ?? [];
  if (!Array.isArray(secrets) || secrets.some((n) => !/^[A-Z][A-Z0-9_]*$/.test(String(n)))) throw bad("names secrets that are not names of a repository's secret");
  const command = (c, what) => {
    if (c === null || c === undefined) return null;
    if (!/^[A-Za-z0-9._-]+\.m?js$/.test(String(c.script ?? ""))) throw bad(`names no script of its own for ${what}`);
    if (!Array.isArray(c.args) || c.args.some((a) => !/^[A-Za-z0-9._={}-]+$/.test(String(a)))) throw bad(`gives ${what} arguments that are not plain words`);
    return { script: String(c.script), args: c.args.map(String) };
  };
  const branchCopy = command(database.branchCopy, "a branch's copy");
  const guard = command(database.schemaGuard, "the schema's guard");
  const destructive = database.schemaGuard?.destructive;
  if (guard && !(Number.isInteger(destructive) && destructive > 1 && destructive < 126)) throw bad("gives the schema's guard no code for a change that would lose data");
  return { repoSecrets: secrets.map(String), branchCopy, schemaGuard: guard ? { ...guard, destructive } : null };
}

/** A declared command's arguments as words of a shell: its placeholders filled (`values`, such as
 *  {branch, run}, each in the forge's own words), a word that holds a variable of the shell quoted.
 *  A placeholder no automation fills throws. */
export function commandWords(args, values = {}) {
  return args.map((a) => {
    const word = String(a).replace(/\{(\w+)\}/g, (_, k) => {
      if (!Object.hasOwn(values, k)) throw new ProviderError(EXIT.ERROR, `A declared argument names {${k}}, which no automation fills: nothing was written.`);
      return String(values[k]);
    });
    return /[$\s]/.test(word) ? `"${word}"` : word;
  });
}

// ── the ONE analysis of a repository's address (rule 1) ─────────────────────
// https://[user[:password]@]host[:port]/path[.git][/]   ssh://[user@]host[:port]/path   user@host:path
// The path is everything after the host: "owner/name", or "group/sub/name" where a forge nests its
// groups. A dot belongs to a name (a project named after its domain), ".git" does not. A path with
// an empty, a "." or a ".." segment, or a space, is no repository's.
const URL_FORM = /^(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?([^/:\s]+)(?::\d+)?\/(\S+)$/i;
const SCP_FORM = /^[^@\s/]+@([^:/\s]+):(?!\/)(\S+)$/;

/** @returns {{host: string, path: string, owner: string, name: string}|null} the host lowercased,
 *  the path as written (a forge reads it whatever its case: compare with sameRepository) */
export function parseRemote(address) {
  const s = String(address ?? "").trim();
  const m = URL_FORM.exec(s) ?? SCP_FORM.exec(s);
  if (!m) return null;
  const path = m[2].replace(/\/+$/, "").replace(/\.git$/i, "");
  const parts = path.split("/");
  if (parts.length < 2 || parts.some((p) => !p || p === "." || p === "..")) return null;
  return { host: m[1].toLowerCase(), path, owner: parts.slice(0, -1).join("/"), name: parts[parts.length - 1] };
}

/** Whether two addresses, or two parsed ones, designate the same repository: same host, same path,
 *  whatever the case and the form (https, ssh, with or without .git). */
export function sameRepository(a, b) {
  const pa = typeof a === "string" ? parseRemote(a) : a;
  const pb = typeof b === "string" ? parseRemote(b) : b;
  if (!pa || !pb) return false;
  return pa.host === pb.host && pa.path.toLowerCase() === pb.path.toLowerCase();
}

// ── the harness's mark on an automation it writes (rule 10) ──────────────────
// An automation the harness writes starts with a line that carries the digest of the rest. An
// untouched copy of ANY version is then recognised, and replaced by a newer one; a copy someone
// edited no longer matches its digest, and is theirs: never replaced without their word (group 7,
// 28/09/2026: an update of the chain rewrote every workflow that differed, edits included). Here
// rather than in the facade: every module checks it before it writes (writeAutomation), and the
// automations of every forge are files where "#" starts a comment.
const SHIPPED = /^# Written by the harness \(sha256:([0-9a-f]{64})\)/;
const eol = (s) => String(s).replace(/\r\n/g, "\n");
const digest = (s) => createHash("sha256").update(eol(s)).digest("hex");

/** An automation's text, marked as written by the harness. */
export function markShipped(body) {
  const text = eol(body);
  return `# Written by the harness (sha256:${digest(text)}). Edited, it is kept as it is: an update of the harness never replaces it without asking.\n${text}`;
}

/** Whether an automation is a copy the harness wrote that nobody edited since (whatever its version). */
export function untouchedShipped(text) {
  const t = eol(text);
  const nl = t.indexOf("\n");
  const m = nl > 0 ? SHIPPED.exec(t.slice(0, nl)) : null;
  return Boolean(m) && digest(t.slice(nl + 1)) === m[1];
}

/** The digest an automation's text is known by (its line ends as LF): the one its mark carries,
 *  and the one the versions shipped before the mark existed are listed by, so that an untouched
 *  copy of one of them is told from an edited one (writeAutomation's `before`). */
export const shippedDigest = (text) => digest(text);

/** What a provider does by itself, that a project relies on without asking for it. Each module
 *  says, for each (meta.implicit), "provider" (it does it) or "project" (the project must). */
export const IMPLICIT = Object.freeze({
  privateByDefault: "a repository the harness creates is private, and stays so unless the person says otherwise",
  secretsMasked: "a secret's value is masked in the automations' logs",
});

/**
 * @typedef {{repo: string, defaultBranch: string, private: boolean, url: string, remote: string|null, archived?: boolean,
 *   pendingDeletion?: {until: string|null}}} Repository
 *   repo: the provider's path ("owner/name"); url: its web page; remote: the address git pushes
 *   to, as the forge gives it (never composed, rule 5); defaultBranch: READ (rule 5);
 *   pendingDeletion: a repository the forge keeps a while before deleting it (rule 13), and the
 *   day it goes.
 * @typedef {{id: string, state: "queued"|"running"|"success"|"failed"|"canceled", url?: string,
 *   sha?: string, reason?: string}} Run
 * @typedef {{state: "success"|"failed"|"canceled"|"timeout", id?: string, url?: string, sha?: string,
 *   reason?: string, notes?: Record<string, string>}} RunEnd
 *   notes: what the run said for the harness to read (the host's script says "Deployment", "Site
 *   address"), never a value.
 */

/** The management plane of the forge. Every provider implements all of `required`; an optional
 *  verb its provider cannot do is declared in meta.unsupported with its manual procedure. */
export const MANAGEMENT = Object.freeze({
  capability: "forge",
  required: [
    // signedInAccount(): {login: string|null, identity: "session"|"organisation"}
    //   Who the gestures are made as (rule 3). login null: not signed in, never a guess.
    "signedInAccount",

    // repository(repo: string): Repository
    //   4 only after a read that succeeded (rule 4). defaultBranch read, never assumed (rule 5).
    "repository",

    // listRepositories(owner: string): Repository[]
    //   Every page; a failed page throws, never a shorter list (rule 4).
    "listRepositories",

    // createRepository({owner, name, private, description, empty}): {repo: Repository, created: boolean}
    //   Found or created, private unless said otherwise (IMPLICIT), in the organisation's space
    //   for an organisation (rule 12). Read back before it is said created. `empty`: no first
    //   commit, to receive the history a folder pushes (its default branch exists once pushed).
    "createRepository",

    // archiveRepository(repo: string): {archived: boolean}
    //   How the harness takes a repository out of use (rule 13): an organisation's is archived,
    //   never deleted.
    "archiveRepository",

    // readFile(repo, path, {ref?}): {content: string, sha: string}|null
    // putFile(repo, path, content, {message, sha?, branch?}): {sha: string}
    //   On the default branch unless `branch` says; without a clone. null only after a read that
    //   succeeded; a file already there is replaced only by whoever names the one it replaces.
    "readFile",
    "putFile",

    // branch(repo, name): {sha: string}|null
    // createBranch(repo, name, {from}): {sha: string, created: boolean}
    // compareBranches(repo, base, head): {ahead: number, behind: number}
    //   A comparison that failed throws: never "nothing ahead" (rule 4).
    // tag(repo, name, sha): {sha: string}   set, then read back (rule 7)
    // deleteBranch(repo, name, {keptAs?}): {deleted: boolean}
    //   Refused while the branch is ahead of the default branch and no tag read back at its last
    //   commit is named in `keptAs` (rule 7).
    "branch",
    "createBranch",
    "compareBranches",
    "tag",
    "deleteBranch",

    // openMergeRequest(repo, {head, base, title, body}): {id: string, url: string}
    // findMergeRequest(repo, {head, base?}): {id, url, state}|null
    // mergeMergeRequest(repo, id): {sha: string}   the merge commit: the run of THAT commit follows
    "openMergeRequest",
    "findMergeRequest",
    "mergeMergeRequest",

    // secretNames(repo): Set<string>      names only (rule 2); a failed read throws (rule 4)
    // setSecret(repo, name, value)       the value from the calling process, never an argument
    // deleteSecret(repo, name)           one already gone is not an error
    "secretNames",
    "setSecret",
    "deleteSecret",

    // readVariable(repo, name): {exists: true, value: string}|{exists: false}
    //   {exists: false} only on the provider's "absent"; anything else throws (rule 4).
    // setVariable(repo, name, value) / deleteVariable(repo, name)
    "readVariable",
    "setVariable",
    "deleteVariable",

    // readSharedValue(repo, name): {exists: true, value: string}|{exists: false}
    // setSharedValue(repo, name, value)    posted, then read back; posting it starts no run
    //   A value the administrator posts for every collaborator of the repository, never a secret
    //   (the transport's public key, scripts/host/transport.mjs): where every collaborator reads it
    //   and only those who may publish change it (lot 7, 5f-3b-3). A variable of the repository
    //   where every collaborator reads them; elsewhere where the module says (a forge that reserves
    //   its variables to its maintainers). {exists: false} only on the provider's "absent" (rule 4).
    "readSharedValue",
    "setSharedValue",

    // publishers(repo): string[]          who may publish (rule 8), read strictly
    // grantPublish(repo, login) / revokePublish(repo, login): {changed: boolean, publishers: string[]}
    //   Read the list (unreadable: nothing changes, rule 4), change it, read it back (rule 9).
    // mayPublish(repo, {login?}): {may: boolean|null, login: string|null}
    //   null when it cannot be read: the deployment's own gate decides then, and says so.
    "publishers",
    "grantPublish",
    "revokePublish",
    "mayPublish",

    // writeAutomation(repo, path, content, {message, before?, replace?}): {written: boolean, kept?: "edited"}
    //   content already marked (markShipped above); a copy someone edited is kept and
    //   said (rule 10). `before`: the digests (shippedDigest) of the versions the harness shipped
    //   before it marked them: a copy without the mark that is one of them is untouched, and
    //   replaced. `replace`: the person's word, an edited copy replaced (it stays in the history).
    // runAutomation(repo, file, {ref?, inputs?}): Run           THIS run, its identifier read
    // waitRun(repo, id, {timeoutSeconds, attempt?}): RunEnd      followed to its end (rule 6); given
    //                                                             `attempt`, THAT attempt's end: an
    //                                                             earlier one that ended is never it
    // waitDeployment(repo, {sha, environment, timeoutSeconds}): RunEnd   the run of THIS commit
    // rerun(repo, id): Run                                        THIS run again, never "the latest";
    //                                                             `attempt`: the new attempt's number,
    //                                                             when the forge numbers them (waitRun
    //                                                             follows THAT one)
    // runResult(repo, id, {markers?}): RunEnd                     the end of a run already finished,
    //                                                             with the reason it gave; `markers`:
    //                                                             names the run printed on a line of
    //                                                             their own ("<NAME> <value>"), the
    //                                                             first value of each, read in its log
    //                                                             (a log not read throws, rule 4)
    // setAutomationEnabled(repo, file, enabled): {enabled: boolean}   read back
    "writeAutomation",
    "runAutomation",
    "waitRun",
    "waitDeployment",
    "rerun",
    "runResult",
    "setAutomationEnabled",

    // collaborators(repo): {login: string, role: string, pending: boolean, push: boolean|null,
    //   invitation?: string}[]
    //   Every page, pending invitations included (rule 9). `role` in the forge's words; `push`
    //   whether that role may push to the repository (null where the forge does not say).
    // addCollaborator(repo, login, {role}) / removeCollaborator(repo, login): {state: "added"|"invited"|"removed"}
    //   Read back after the gesture: "removed" only once the forge says so (rule 9).
    "collaborators",
    "addCollaborator",
    "removeCollaborator",

    // limits(): {plan: string, checked: string, minutes: {included: number|null, atLeast?: number,
    //   per: string}, storageGb: number|null, people: number|null, barrier: BARRIERS,
    //   sources: string[], account?: string|null}
    //   Rule 11, dated. `plan` "unknown" when it could not be read, never a guess; `atLeast` what
    //   every plan includes. It may read the plan at the provider: callers await it.
    "limits",
  ],
  optional: [
    // homeAccount(): string|null    the organisation's account, where the harness knows one
    "homeAccount",

    // ownedAccounts(): string[]     the organisations whose top role the acting identity holds,
    //   read at the forge (at a forge whose accounts nest, the full paths of its top-level groups):
    //   what an administrator files as the organisation's account is checked against them, and
    //   the one to file is said when there is exactly one (rule 5: never chosen among several).
    "ownedAccounts",

    // transferRepository(repo, {to}): {repo: string, state: "transferred"|"requested"}
    //   Rule 12: a project that enters or leaves the organisation.
    "transferRepository",

    // The deletion of the ONE repository the harness deletes (rule 13), a module carries both or
    // neither (each then in meta.unsupported, with the procedure of a deletion by hand):
    // deletionRight(repo): {ok: true|false|null, account: string|null, reason?: string,
    //   remedy?: string, command?: string, giveBack?: string, fromEnvironment?: boolean}
    //   Whether this identity may delete that repository, read at the forge without changing
    //   anything. ok null when it cannot be told, never a guess (rule 5). When the right is
    //   missing: `remedy`, what gives it, in words, for the PERSON; `command`, when the forge's
    //   tool asks for it and the person completes it on the forge's page (a one-time code): the
    //   command, run for the person, who authorises, never authorised in their place;
    //   `fromEnvironment`, the identity comes from a key in the environment, which no such
    //   command changes; `giveBack`, with `command` only, where the forge's tool keeps the right it
    //   gives until it is taken back: the command that takes it back, run for the person the same
    //   way once the deletion is done (a right left behind lets every later session delete a
    //   repository, with only the guard's question in front of it). Never throws for a right it
    //   cannot read: it says so.
    // deleteRepository(repo): {deleted: true, repo: string, state: "deleted"|"pending", until?: string}
    //   Deletes the repository it names, and only it, then reads it back: "deleted" once the forge
    //   no longer shows it; "pending" when the forge keeps it a while before it goes (`repo`, the
    //   name it keeps it under; `until`, the day it goes, "YYYY-MM-DD", read or counted from the
    //   forge's dated retention). A repository the forge does not show before the gesture: 4,
    //   nothing asked. A refused gesture, or one the forge never shows done, throws: never said
    //   deleted on the answer alone.
    "deletionRight",
    "deleteRepository",

    // removeFile(repo, path, {message, sha}): {removed: boolean}
    "removeFile",

    // The organisation's people (a person's own account has none):
    // members(owner) / inviteMember(owner, {login|email, role}) / cancelInvitation(owner, id) /
    // removeMember(owner, login) / setMemberRole(owner, login, role): every page, read back (rule 9)
    //   members: {login: string|null, email?: string|null, role: "admin"|"member", pending: boolean,
    //   invitation?: string, createdAt?: string|null}[], the members and the invitations still
    //   waiting (pending: true, with the invitation's identifier and when it left): an invitation
    //   is someone the organisation is waiting for.
    "members",
    "inviteMember",
    "cancelInvitation",
    "removeMember",
    "setMemberRole",

    // protectBranch(repo, branch, {mergeBy: "maintainers"}): {protected: boolean}
    //   The real barrier (rule 8), where the plan allows it (meta.barrier); set only with the
    //   person's word, read back.
    "protectBranch",

    // artifact(repo, runId, name): Buffer|null     what a run left behind
    "artifact",

    // appInstallationPage({account, ownerType, installationId, app}): string|null
    //   Where another provider's application on the forge is set (a host that links a repository).
    //   With `app` (that application's name on the forge) and no installation: the forge's page
    //   that installs it, or null where the forge has no such page (13/11/2026).
    "appInstallationPage",

    // roles(repo): string[]|null    the roles a collaborator can be given there; null when the forge
    //   gives every collaborator the same right on that repository (addCollaborator then refuses a
    //   role, and says the right it gave)
    "roles",

    // automations(repo): {name: string|null, path: string|null, state: string|null}[]
    //   The repository's automations as the forge knows them, each with the state it shows them in
    //   (active, put to sleep...): every page, a failed page throws, never a shorter list (rule 4).
    //   What a backup keeps of the project's automations beside their files (lot 7, 3e).
    "automations",

    // scheduledAutomations(repo): {path: string, state: string|null}[]
    //   Those of them that run by themselves, on a schedule, as their files on the default branch
    //   say: what keeps running once nobody pushes to the repository any more. Every page and
    //   every file; one that cannot be read throws, never a shorter list (rule 4). What an archive
    //   pauses first (lot 7, 4d-5): the forge's documentation does not say that an archived
    //   repository stops them.
    "scheduledAutomations",

    // runsInProgress(repo): {id: string, automation: string|null}[]
    //   The runs still going or waiting to start, every page: what a change of the repository's
    //   keys or scripts would cut in the middle. A failed read throws, never "none" (rule 4).
    "runsInProgress",

    // What the administrator's dashboard shows of each project (lot 7, 4c). Reads to SHOW, never
    // what a gesture acts on or follows (rule 6: a gesture follows THIS run, THIS commit).
    // branches(repo): {name: string, sha: string}[]
    //   Every branch, every page; a failed page throws, never a shorter list (rule 4).
    "branches",

    // commits(repo, {ref, limit}): {sha: string, login: string|null, author: string|null,
    //   date: string|null, message: string}[]
    //   The latest commits of a branch, newest first, `limit` at most (100 at most). `login`: the
    //   forge's account the forge ties the commit to, null where it ties none, never guessed from
    //   the name written in the commit (`author`, rule 5). A branch the forge does not know: 4.
    "commits",

    // mergeRequests(repo, {base?}): {id: string, url: string, title: string, author: string|null,
    //   head: string, base: string}[]
    //   The open requests, into `base` when it is given, every page (rule 4).
    "mergeRequests",

    // gitAccess(): {env: Record<string, string>}
    //   What git needs, in its ENVIRONMENT, to reach the forge's repositories with this harness's
    //   identity (lot 7, 4c-bis): the organisation's key as an HTTP header bound to the forge's own
    //   address, never an argument and never written in a repository's configuration (rule 2);
    //   nothing for the session, git then using the machine's own sign-in (rule 3).
    "gitAccess",

    // gitSignIn(): {state: "ready"|"missing"|"other"|"not-applicable", instance?, helper?, procedure?}
    // setGitSignIn(): the same, with {changed, replaced?}, read back
    // gitCredential({protocol, host}): {username, password}|null
    //   git's OWN access to the forge for a person, where no command line of the forge gives git
    //   one at its sign-in (07/11/2026, bench of the Euro stack: a push otherwise waits on the
    //   system's credential window): a helper bound to the forge's address alone, in the person's git
    //   configuration, that reads the key in the vault when git asks (rule 2: never on the disk,
    //   never an argument). A forge whose tool signs git in has none of the three.
    "gitSignIn",
    "setGitSignIn",
    "gitCredential",

    // lastDeployment(repo): {automation: string|null, last: {id: string, state: "running"|"success"|
    //   "failed"|"canceled", date: string|null, actor: string|null, sha: string|null, url: string|null}|null}
    //   The repository's automation that publishes it to production (null: it has none, the
    //   harness's deployment is not set up there) and its latest run from the default branch (null:
    //   it never ran): when the site last changed, and who did it. A failed read throws (rule 4).
    "lastDeployment",

    // The forge as a clock (scripts/clock/providers/forge, lot 7, 5c): a scheduled TASK calls one of
    // the site's routes with the repository's secret (meta.scheduler.secretName). Verbs of the task,
    // never of a file: a forge may write a task's schedule in its automation's file, or keep the
    // schedule apart from the file the task runs. A module carries them all, or none (each then in
    // meta.unsupported, with the procedure that leads to another clock).
    // taskPath(task): string       the file of the task in the project, from its root
    // taskOf(path): string|null    the task a file of the project carries, by its name
    // taskText({task, schedule, timezone?, url}): string
    //   What the harness writes for a task, unmarked (the clock marks it, markShipped above). Every
    //   value is checked before it is written, in a file the forge RUNS: a value that does not pass
    //   throws, nothing is written.
    // readTask(text): {schedule: string, timezone: string|null, url: string|null, byHand: boolean}|null
    //   What a task's file says, nothing guessed (null: not a scheduled task); the files of earlier
    //   versions are read too.
    // scheduledTasks(repo): {task, path, text, state, detail?, createdAt, updatedAt}[]
    //   The tasks the forge carries, read on the default branch, where it runs them from. `state`:
    //   "active", "paused" (by a person), "asleep" (put to sleep by the forge itself), "unarmed"
    //   (on a forge that keeps a schedule apart from its file: the file is there, and no schedule
    //   runs it; armSchedule makes it), or "unknown" (`detail`: the forge's own word, null when it
    //   does not know the task's automation yet). A read that fails throws, never a shorter list
    //   (rule 4).
    // task(repo, task): the same for one task, or null when it is not on the default branch.
    // taskRuns(repo, task, {limit?, anyStart?}): {at: string, ok: boolean|null}[]
    //   The runs the forge started by itself on the task's schedule, newest first (`anyStart`: those
    //   started by hand too); `ok` null while one runs. A read that fails throws.
    // runTask(repo, task): Run       THIS run, started by hand, followed with waitRun (rule 6)
    // setTaskEnabled(repo, task, enabled): {enabled: boolean}
    //   What the forge shows once asked, read back after the gesture, never the request echoed:
    //   the caller says whether it took (rule 9). A refused gesture throws.
    // tasksPage(repo, task?): string    where the runs and what they printed are read
    // mayWriteAutomations(): boolean|null
    //   Whether this identity may push an automation's file to the forge: null when the forge does
    //   not say (rule 5: never guessed).
    // armSchedule(repo, file, {schedule, timezone?, label}): {armed: boolean, state?, nextRunAt?, owner?}
    //   What the forge needs, beyond a scheduled automation's file (a task's, the watch's), to run it
    //   on its schedule (lot 7, 5f-4). Where the file carries its own schedule: nothing (armed:
    //   false, nothing sent). Where the forge keeps the schedule apart from the file: that schedule
    //   made, or brought in line, on the default branch, in this identity's name (the one the forge
    //   then tells of a failure, `owner`), read back with its `state` (as scheduledTasks says it);
    //   `nextRunAt`, when the forge says it runs next, null when it does not say. It names
    //   the automation it starts, never by a variable of a run. Every value is checked before it is
    //   sent; `label`: what the forge shows of it (the task's name). A refused gesture throws.
    // disarmSchedule(repo, file): {disarmed: boolean, apart?: true}
    //   That schedule removed from the forge, read back gone (disarmed: true when one was removed
    //   now): a task stops at once, without waiting for the removal of its file to be published.
    //   `apart`: the forge keeps the schedule apart from the file, so the automation no longer runs
    //   whatever its file; one already gone is not an error. Nothing where the file carries it
    //   (disarmed: false, no `apart`).
    "taskPath",
    "taskOf",
    "taskText",
    "readTask",
    "scheduledTasks",
    "task",
    "taskRuns",
    "runTask",
    "setTaskEnabled",
    "tasksPage",
    "mayWriteAutomations",
    "armSchedule",
    "disarmSchedule",

    // The clock's watch (scripts/clock/watch.mjs, lot 7, 5d): ONE automation, in a private
    // repository of its own (never a project's), that runs the clock module's script with a key
    // that can only read, on a schedule; its failure is told by the forge itself (meta.watch says to
    // whom, and where a person sets it). A module carries them all, or none, and the verbs of the
    // task with them: the watch's automation runs once armed, like a task's (armSchedule).
    // watchPath(): string      the file of its automation, from the repository's root
    // watchText({schedule?, provider, space, id, everySeconds, notifies}): string
    //   Its automation, unmarked (the watch marks it): the clock it watches (its module, space and
    //   identifier, which are not secrets), the longest gap of its schedule, the account the forge
    //   tells of a failure. Every value is checked before it is written: a value that does not pass
    //   throws, nothing is written.
    // readWatch(text): {schedule, provider, space, id, everySeconds, notifies}|null
    //   What a watch's automation says, nothing guessed (null: not a watch's).
    // watchAutomation(repo): {path, text, state, detail?, createdAt, updatedAt}|null
    //   Its automation as the forge carries it on the default branch, the state in the contract's
    //   words (as scheduledTasks says it); null when it is not there. A read that fails throws.
    // watchRuns(repo, {limit?, anyStart?}): {at: string, ok: boolean|null}[]   as taskRuns
    // runWatch(repo): Run           THIS run, started by hand, followed with waitRun (rule 6)
    // notifyMe(repo): {awake: boolean, state: string}
    //   The forge tells the person of THIS identity of the watch's failures from now on, in the
    //   forge's own way; what it shows once done, read back (rule 9). A refused gesture throws.
    // secretsPage(repo): string    where a person sets a repository's secret by hand
    // watchPage(repo): string      where the watch's runs, and what they printed, are read
    "watchPath",
    "watchText",
    "readWatch",
    "watchAutomation",
    "watchRuns",
    "runWatch",
    "notifyMe",
    "secretsPage",
    "watchPage",

    // The side of the continuous integration (lot 7, 5e): what the forge's automations import next
    // to the repository's scripts, and the automations that deploy a person's project.
    // ciFiles(): {path, content}[]   paths relative to ciLayout.scripts, CI_CONTEXT among them: the
    //   context the scripts speak to the forge's automations through, exporting CI_CONTEXT_EXPORTS
    // deployAutomations({branch, container?}): {path, content}[]   paths relative to
    //   ciLayout.workflows, each marked (markShipped): the automations that deploy a person's project
    //   through the host's script, from the repository's default branch, read at the forge and never
    //   written by hand (no branch: it throws, nothing is written). `container`: the host's script
    //   builds an image during the run (the project's runtime files hold a Dockerfile), and the
    //   automations then give it Docker where the forge's runners do not have it by themselves.
    // ciRoot(): {path, content, keeps(text): boolean, procedure}|null   the ONE file a forge reads
    //   to find its automations (lot 7, 5f-3), which includes the harness's folder (ciLayout.workflows),
    //   marked; null where the forge reads every file of that folder. Whoever writes the automations
    //   into a project's folder writes it too (setup-ci.mjs): a person's own file of that name that
    //   already includes them `keeps`, and is kept; one that does not is never replaced without their
    //   word, and `procedure` says what to add to it.
    "ciFiles",
    "deployAutomations",
    "ciRoot",

    // organisationAutomations({branch, database, container?}): {path, content, before}[]
    //   The four automations of an organisation's project (lot 7, 5f-3b), paths relative to
    //   ciLayout.workflows, under the names of ciLayout.files (production, preview, write, read),
    //   each marked: the deployment to production (who may publish, the project's recette, the
    //   database's schema), the preview (with the branch's own copy of the database, where the
    //   database offers one), and the sealed write and read of the site's variables. `database`:
    //   what the organisation's database module declares for continuous integration (its
    //   ci/index.mjs: repoSecrets, branchCopy, schemaGuard), null when it declares nothing; the
    //   module writes it in its own words, and no automation names the database's provider.
    //   Without a guard, a schema change that removes something is never applied by itself.
    //   `container`: as for deployAutomations. `before`: the digests (shippedDigest) of the versions
    //   this forge's automations shipped before the harness marked them, [] for none. No branch: it
    //   throws, nothing is written.
    "organisationAutomations",

    // The weekly export of a project's database by its repository (lot 7, step 6): ONE scheduled
    // automation in the PROJECT's repository, that runs a script carried next to it (with the
    // forge's context, ciFiles) and reads its keys from the repository's secrets. What it runs and
    // the names of those secrets are the caller's: the forge names no database, no storage. A
    // module carries them all, or none; where the forge keeps a schedule apart from its file,
    // armSchedule makes it once the file is published, like a task's.
    // exportPath(): string     the file of its automation, from the repository's root
    // exportText({schedule, timezone?, script, env}): string
    //   Its automation, unmarked (the caller marks it, markShipped): on `schedule` (in `timezone`
    //   where the forge has them), and by hand; `script`, the file it runs (in ciLayout.scripts),
    //   with the secrets named in `env` in its environment, and nothing else. Every value is
    //   checked before it is written, in a file the forge RUNS: a value that does not pass
    //   throws, nothing is written.
    // readExport(text): {schedule, timezone, script, env}|null
    //   What an export's automation says, nothing guessed (null: not an export's).
    // exportAutomation(repo): {path, text, state, detail?, createdAt, updatedAt}|null
    //   As watchAutomation: on the default branch, the state in the contract's words (unarmed
    //   included), null only after a read that worked. A read that fails throws (rule 4).
    // exportRuns(repo, {limit?, anyStart?}): {at: string, ok: boolean|null}[]   as taskRuns
    // runExport(repo): Run         THIS run, started by hand, followed with waitRun (rule 6)
    // exportPage(repo): string     where its runs, and what they printed, are read
    "exportPath",
    "exportText",
    "readExport",
    "exportAutomation",
    "exportRuns",
    "runExport",
    "exportPage",

    // The project's recette at every push (lot 7, step 7a): the automation /add-test writes into a
    // project's folder, which the person publishes with the rest.
    // testsAutomation({workingDir}): {path, content}   its file from the repository's root, and its
    //   text, unmarked (the caller marks it, markShipped): at every push, the project's tests then
    //   its cahier de recette (scripts/check-recette.mjs), run in `workingDir` (the app's folder,
    //   workingDirOf below), with a key that can only read and a time it may not exceed. A
    //   working folder that does not pass throws, nothing is written.
    "testsAutomation",
  ],
});

/** The app's folder an automation runs in, from the repository's root: "." or a relative path of
 *  plain names, never one that climbs or that a forge's file would read as anything but a folder.
 *  @returns {string} */
export function workingDirOf(value) {
  const dir = String(value ?? "").trim().replace(/\/+$/, "");
  // Each name starts with a letter, a digit or "_": neither ".." nor "." can be one.
  if (dir === "." || /^[A-Za-z0-9_][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_][A-Za-z0-9._-]*)*$/.test(dir)) return dir;
  throw new ProviderError(EXIT.ERROR, `The app's folder is "." or a relative path of plain names, not "${value}". Nothing was written.`);
}

// The common verbs of scripts/stack/contract.mjs, as a forge provider answers them:
//   requirements  the command line and sign-in the gestures need. Each of its `clis` says, beside
//                 its name, label, `version` and `login` (the commands that check it), how it
//                 installs on each system (`installs`: win32, darwin, linux, each a `command`, or
//                 the `page` that says how, and on Windows the `dir` it lands in, environment
//                 variables written %LIKE_THIS%) and how it signs in (`signIn`: its `command`, and
//                 the `choices` to make there, in the tool's own words). /start-hypervibe-code installs it from
//                 there (forge.mjs tool), and the harness finds it there (tool-path.mjs): no tool of
//                 a forge is written anywhere else (lot 7, step 7b)
//   status        signed in or not, which account, which identity
//   quotas        the month's automation minutes against the plan (limits()), where readable
//   rules         lines for the CLAUDE.md of a project whose code lives there
//   subprocessor  the privacy registry entry (the automations handle the project's secrets)
// and three the FACADE carries for every module (a module lists them in meta.notApplicable):
//   inventory     the project's repository, from the manifest and its folder
//   snapshot      what the forge keeps of a project: secrets' names, automations, access
//   remove        archive, never delete (the one deletion is deleteRepository's, rule 13)
//
// What other capabilities ask of the forge goes through these verbs: the sealed transport of the
// site's values (readVariable, runAutomation, waitRun, artifact: scripts/host/sealed.mjs, lot 7, 5b),
// the forge as a clock (the verbs of the task above, lot 7, 5c), the clock's watch (the verbs of
// the watch, lot 7, 5d), the weekly export of a database (the verbs of the export, lot 7, step 6).
//
// A module also carries, in its meta:
//   hosts             the hosts whose addresses are its own ("is this folder's repository mine?")
//   secret            the organisation's key: a vault item and its fields, environment names
//                     (each harness reads it where it keeps it, scripts/forge/credentials.mjs)
//   identities        the IDENTITIES it acts with
//   narrowestAccess   the narrowest key it can hold: "repository" or "account" (rule 3)
//   barrier           {free: BARRIERS, paid?: BARRIERS, procedure}: what its free plan offers
//                     against an unwanted publication, and what a paid one adds (rule 8)
//   ciLayout          {workflows, scripts, files}: where a repository keeps its automations and the
//                     scripts they call; `files`, the file of each automation the harness writes
//                     (production, preview, write, read), relative to `workflows` (one file may carry
//                     several, on a forge whose automations live in one file)
//   manifest          how the manifest recorded a repository before the contract ({kinds})
//   nestedOwners      true where an account holds others (a group's subgroups): the account a
//                     repository belongs to may then be a path of names (rule 1)
//   archiveStopsSchedules  true where archiving a repository stops what runs in it on a schedule
//                     (and unarchiving resumes it): the facade's archive then pauses nothing first
//   defaultBranchRuns "publishers" where only those who may publish start a run on the protected
//                     default branch: a collaborator's harness then starts the sealed write
//                     and read on its own working branch (workBranch), which carries them
//                     (scripts/host/sealed.mjs, lot 7, 5f-3b); absent, anyone who may push starts
//                     one there
//   scheduler         what its scheduler is and does, for the clock that goes through it (with the
//                     verbs of the task): {displayName, checked, minIntervalSeconds, timezones,
//                     region, secretName, lateSeconds, perRunSeconds, implicit, delays, notifies,
//                     sleeps, monthly, sources, costs, subprocessor}, and where they apply
//                     (lot 7, 5f-4): `sleepsWhenIdle: "public"` where it puts a public
//                     repository's tasks to sleep for want of activity (absent: it never does),
//                     `billsPublic: true` where a public repository's runs count against the
//                     month's minutes too (absent: a private repository's only)
//   watch             what the clock's watch is there (with the verbs of the watch): {repository,
//                     description, file, schedule, secret, notifies, notificationsPage,
//                     notificationsSetting, writeRight}
//   costs, implicit   (scripts/stack/contract.mjs, IMPLICIT above)
//   unsupported       {verb: procedure} for each optional verb it cannot do
//   notApplicable     the common verbs the facade carries for it
