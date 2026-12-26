// forge-memory.mjs - A forge MODULE kept in memory, that keeps every rule of scripts/forge/contract.mjs:
// the reference the recettes hold the contract and the facade against. Not a server, no command
// line, nothing ever sent to a real forge.
//
// Its default branch is not called "main" on purpose: a caller that writes the default branch by
// hand instead of reading it (rule 5) is caught.
//
//   const { module, state } = memoryForge({ me: "alice" })
//   openForge({ module })               -> the facade, on this forge
//   state.readable = false              -> every read fails (rule 4: never an absence)
//   state.failOn = "<verb>"             -> that verb is refused by the forge
//   state.conclusion = "failure"        -> how the next run ends; state.reason, what it says
//   state.lostWrites = true             -> a write is accepted and never shown (what a read-back catches)
//   state.moved                         -> old name -> new name of a repository transferred: it still
//                                          answers under the old one, as the forges do (a redirect)
//   state.calls                         -> [verb, ...args] in order (values of secrets never recorded)
//   state.mayWriteAutomations           -> what mayWriteAutomations() answers (true by default)
//   state.unknownTasks                  -> tasks whose file is there and that the forge does not know yet
//   state.schedulesApart = true         -> the forge keeps a schedule apart from its file (as GitLab
//                                          does): a scheduled file with no schedule armed is
//                                          "unarmed"; armSchedule makes one in this identity's name,
//                                          disarmSchedule removes it (a repository's `schedules`)
//   state.ciRoot                        -> the ONE file it reads to find its automations
//                                          ({path, content, keeps, procedure}); none by default
//   seedTask(repo, task, {...})         -> a scheduled task on the default branch: its file, its state,
//                                          its dates, the runs the forge started by itself
//   seedWatch(repo, {...})              -> the clock's watch on the default branch, the same way
//   seedExport(repo, {...})             -> the weekly export of a database, the same way (lot 7, step 6)
//   state.stuckAsleep                   -> a watch put to sleep by notifyMe is not shown awake again
//   state.deletionRight                 -> what deletionRight() answers ({ok: true} for the account
//                                          signed in, by default)
//   state.emails = {address: login}     -> the accounts' addresses: an invitation to the address of a
//                                          member is answered "member", nothing sent (the forges'
//                                          members carry no address, revue finale 5.7)
//   state.keepsDeleted = "2026-11-09"   -> a repository deleted is kept until that day ("pending"),
//                                          under the name it had, as a forge that keeps one a while

import { EXIT, ProviderError, unsupported } from "../../scripts/stack/contract.mjs";
import { CI_CONTEXT, CI_CONTEXT_EXPORTS, PUBLISH_LIST, markShipped, shippedDigest, untouchedShipped, workingDirOf } from "../../scripts/forge/contract.mjs";

/** Its context for the repository's scripts: the contract's functions, in its own words. */
const MEMORY_CONTEXT = ["// ci-context.mjs de la forge en memoire : les fonctions du contrat, dans ses mots.", ...CI_CONTEXT_EXPORTS.map((name) => `export function ${name}() {\n  return null;\n}`), ""].join("\n");

export function memoryForge({ me = "alice", provider = "memoire", defaultBranch = "principale", account = "atelier" } = {}) {
  const state = {
    me,
    account,
    readable: true,
    failOn: null,
    conclusion: "success",
    reason: null,
    lostWrites: false,
    calls: [],
    repos: new Map(),
    moved: new Map(),
    members: new Map([[me, "admin"]]),
    invitations: [],
    runs: new Map(),
    commitInfo: new Map(),
    nextId: 1,
    configured: null,
    schedulesApart: false,
  };
  let seq = 0;
  const sha = () => `c${String(++seq).padStart(39, "0")}`;
  const call = (verb, ...args) => {
    state.calls.push([verb, ...args]);
    if (state.failOn === verb) throw new ProviderError(EXIT.ERROR, `The forge refused ${verb}.`);
  };
  const read = (verb, ...args) => {
    call(verb, ...args);
    if (!state.readable) throw new ProviderError(EXIT.ERROR, `The forge could not be read (${verb}).`);
  };
  const repoOf = (repo) => {
    const key = String(repo).toLowerCase();
    // A repository moved to another account still answers under its old name (the forges redirect),
    // until another repository takes that name.
    const r = state.repos.get(key) ?? state.repos.get(state.moved.get(key));
    if (!r) throw new ProviderError(EXIT.NOT_FOUND, `No repository ${repo}.`);
    return r;
  };
  const view = (r) => ({ repo: r.repo, defaultBranch: r.defaultBranch, private: r.private, url: `https://forge.memoire/${r.repo}`, remote: `https://forge.memoire/${r.repo}.git`, archived: r.archived, description: typeof r.description === "string" ? r.description : null, ...(r.pendingUntil ? { pendingDeletion: { until: r.pendingUntil } } : {}) });
  const head = (r, branch) => {
    const commits = r.branches.get(branch);
    return commits ? commits[commits.length - 1] : null;
  };

  /** A repository made directly in the forge, for a recette's starting point. */
  function seed(repo, { private: priv = true, files = {}, secrets = {}, variables = {}, collaborators = {} } = {}) {
    const first = sha();
    const r = {
      repo,
      defaultBranch,
      private: priv,
      archived: false,
      branches: new Map([[defaultBranch, [first]]]),
      tags: new Map(),
      files: new Map(Object.entries(files).map(([p, c]) => [p, { content: c, sha: sha() }])),
      secrets: new Map(Object.entries(secrets)),
      variables: new Map(Object.entries(variables)),
      collaborators: new Map(Object.entries(collaborators)),
      pending: new Map(),
      automations: new Map(),
      mergeRequests: [],
    };
    state.repos.set(repo.toLowerCase(), r);
    return r;
  }

  function newRun(r, { file, sha: commit, ref }) {
    const id = String(state.nextId++);
    const run = { id, repo: r.repo, file, sha: commit, ref, attempt: 1, conclusion: state.conclusion, reason: state.reason, notes: {}, actor: state.me ?? null, createdAt: new Date(Date.now() + Number(id)).toISOString() };
    state.runs.set(id, run);
    return run;
  }
  const end = (run) => ({
    state: run.conclusion === "success" ? "success" : run.conclusion === "cancelled" ? "canceled" : "failed",
    id: run.id,
    url: `https://forge.memoire/${run.repo}/runs/${run.id}`,
    sha: run.sha,
    ...(run.conclusion !== "success" && run.reason ? { reason: run.reason } : {}),
    ...(Object.keys(run.notes).length ? { notes: run.notes } : {}),
  });

  function publishersOf(r) {
    if (!state.readable) throw new ProviderError(EXIT.ERROR, `The list of who may publish ${r.repo} could not be read.`);
    return String(r.variables.get(PUBLISH_LIST) ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  }
  function writePublishers(r, list) {
    if (!state.lostWrites) r.variables.set(PUBLISH_LIST, list.join(","));
    const back = publishersOf(r);
    if (back.join(",") !== list.join(",")) throw new ProviderError(EXIT.ERROR, `The list of who may publish ${r.repo} was not read back as written.`);
    return back;
  }

  const meta = {
    capability: "forge",
    provider,
    displayName: "Forge en mémoire",
    hosts: ["forge.memoire"],
    secret: { item: "MEMOIRE", field: "token", accountField: "account", label: "the memory forge's key" },
    identities: ["session", "organisation"],
    narrowestAccess: "repository",
    barrier: { free: "protected-branch", procedure: "Protect the default branch so that only maintainers merge into it." },
    ciLayout: { workflows: ".forge/automations", scripts: ".forge/scripts", files: { production: "deploy", preview: "preview", write: "set-env", read: "pull-env" } },
    // Its scheduler differs from the default forge's on purpose (a step of ten minutes, no
    // timezone): a clock that holds a task to the default forge's scheduler instead of the
    // project's is caught (lot 7, 5c).
    scheduler: {
      displayName: "Planificateur en mémoire",
      checked: "2026-10-09",
      minIntervalSeconds: 600,
      timezones: false,
      region: null,
      secretName: "CRON_SECRET",
      lateSeconds: 1800,
      perRunSeconds: 600,
      implicit: { catchUp: "never: a missed run is not run later", retries: "no: a failed run is not started again", overlap: "alongside: each run is its own" },
      delays: "A run of the memory forge can start late under the recette's load, never more than half an hour.",
      notifies: "A run that fails is told by the memory forge to whoever last changed the task.",
      sleeps: "The memory forge never puts a task to sleep by itself, unless a recette says so.",
      monthly: "The memory forge counts no minutes: it is a recette's forge.",
      sources: ["https://forge.memoire/planificateur"],
      costs: { checked: "2026-10-09", source: "https://forge.memoire/tarifs", free: "Everything, in memory, for the recettes.", billedWhen: ["never: it is a recette's forge"], prices: [], options: [] },
      subprocessor: { key: "forge-memoire-planificateur", entry: { key: "forge-memoire-planificateur", name: "Forge en mémoire" } },
    },
    // Its watch: a file of its own form, and its own way of telling who is warned (lot 7, 5d).
    watch: {
      repository: "veilleur-horloge",
      description: "Le veilleur de l'horloge de ce compte, écrit par le harnais.",
      file: "veilleur",
      schedule: "20 */3 * * *",
      secret: "CLOCK_TOKEN",
      notifies: "The memory forge tells of a failed watch the person who last asked it to (notifyMe).",
      notificationsPage: "https://forge.memoire/reglages/notifications",
      notificationsSetting: "Notifications, the watch",
      writeRight: "The memory forge gives every sign-in the right to write automations, unless a recette says otherwise.",
    },
    manifest: { kinds: [] },
    costs: {
      checked: "2026-10-06",
      source: "https://forge.memoire/tarifs",
      free: "Everything, in memory, for the recettes.",
      billedWhen: ["never: it is a recette's forge"],
      prices: [],
      options: [],
    },
    implicit: { privateByDefault: "provider", secretsMasked: "provider" },
    unsupported: {
      artifact: "The memory forge keeps no artifact: read the run's notes instead.",
      appInstallationPage: "The memory forge has no applications: link the repository by hand.",
      roles: "The memory forge gives every collaborator the same right.",
      gitSignIn: "The memory forge needs no sign-in of git.",
      setGitSignIn: "The memory forge needs no sign-in of git.",
      gitCredential: "The memory forge needs no sign-in of git.",
    },
    notApplicable: ["inventory", "snapshot", "remove"],
  };

  const module = {
    meta,
    configure(opts) {
      state.configured = opts;
    },

    // common verbs
    requirements: () => ({ clis: [] }),
    status: async () => {
      read("status");
      return { signedIn: Boolean(state.me), account: state.me, identity: state.configured?.identity ?? "session" };
    },
    quotas: async () => {
      read("quotas");
      return { minutes: { used: 0, included: 2000 }, checked: "2026-10-06" };
    },
    rules: () => ["The project's code lives on the memory forge."],
    subprocessor: () => ({ key: "forge-memoire", name: "Forge en mémoire", purpose: "the project's code and automations" }),

    // session
    async signedInAccount() {
      read("signedInAccount");
      return { login: state.me ?? null, identity: state.configured?.identity === "organisation" ? "organisation" : "session" };
    },
    async homeAccount() {
      read("homeAccount");
      return state.account;
    },
    async ownedAccounts() {
      read("ownedAccounts");
      return state.account ? [state.account] : [];
    },

    // repositories
    async repository(repo) {
      read("repository", repo);
      return view(repoOf(repo));
    },
    async listRepositories(owner) {
      read("listRepositories", owner);
      return [...state.repos.values()].filter((r) => r.repo.toLowerCase().startsWith(`${String(owner).toLowerCase()}/`)).map(view);
    },
    async createRepository({ owner, name, private: priv = true, description = "", empty = false }) {
      call("createRepository", owner, name);
      const repo = `${owner}/${name}`;
      if (state.repos.has(repo.toLowerCase())) return { repo: view(repoOf(repo)), created: false };
      if (state.lostWrites) throw new ProviderError(EXIT.ERROR, `${repo} was accepted and never shown: not said created.`);
      const r = seed(repo, { private: priv });
      r.description = description;
      // Empty: no first commit, the history a folder pushes will be its own.
      if (empty) r.branches.clear();
      return { repo: view(r), created: true };
    },
    async archiveRepository(repo) {
      call("archiveRepository", repo);
      const r = repoOf(repo);
      if (!state.lostWrites) r.archived = true;
      if (!r.archived) throw new ProviderError(EXIT.ERROR, `${repo} was not read back archived.`);
      return { archived: true };
    },
    async transferRepository(repo, { to }) {
      call("transferRepository", repo, to);
      const r = repoOf(repo);
      const next = `${to}/${r.repo.split("/").pop()}`;
      if (state.lostWrites) throw new ProviderError(EXIT.ERROR, `The transfer of ${repo} to ${to} was accepted and the forge does not show it there: not said transferred.`);
      // The former owner keeps an access to the repository, as the forges do: an administrator's.
      const formerOwner = r.repo.split("/")[0];
      state.repos.delete(r.repo.toLowerCase());
      state.moved.set(r.repo.toLowerCase(), next.toLowerCase());
      r.repo = next;
      if (!r.collaborators.has(formerOwner)) r.collaborators.set(formerOwner, "admin");
      state.repos.set(next.toLowerCase(), r);
      return { repo: r.repo, state: "transferred" };
    },
    // Rule 13: a right it cannot read is said (null), never thrown.
    async deletionRight(repo) {
      try {
        read("deletionRight", repo);
        repoOf(repo);
      } catch (e) {
        return { ok: null, account: state.me ?? null, reason: e.message };
      }
      return state.deletionRight ?? { ok: true, account: state.me ?? null };
    },
    async deleteRepository(repo) {
      call("deleteRepository", repo);
      const r = repoOf(repo);
      if (r.pendingUntil) return { deleted: true, repo: r.repo, state: "pending", until: r.pendingUntil };
      if (state.lostWrites) throw new ProviderError(EXIT.ERROR, `The deletion of ${repo} was accepted and the forge still shows it: not said deleted.`);
      if (state.keepsDeleted) {
        r.pendingUntil = state.keepsDeleted;
        return { deleted: true, repo: r.repo, state: "pending", until: r.pendingUntil };
      }
      state.repos.delete(r.repo.toLowerCase());
      return { deleted: true, repo: r.repo, state: "deleted" };
    },

    // files without a clone
    async readFile(repo, path) {
      read("readFile", repo, path);
      const f = repoOf(repo).files.get(path);
      return f ? { content: f.content, sha: f.sha } : null;
    },
    async putFile(repo, path, content, { sha: replaces = null, message = null } = {}) {
      // The commit's message is recorded too: a harness's commit must never publish ([skip ci]).
      call("putFile", repo, path, message);
      const r = repoOf(repo);
      const f = r.files.get(path);
      if (f && f.sha !== replaces) throw new ProviderError(EXIT.ERROR, `${path} is already in ${repo}: it is replaced only by whoever names the one it replaces.`);
      const next = { content, sha: sha() };
      if (!state.lostWrites) r.files.set(path, next);
      return { sha: next.sha };
    },
    async removeFile(repo, path, { sha: replaces }) {
      call("removeFile", repo, path);
      const r = repoOf(repo);
      if (r.files.get(path)?.sha !== replaces) throw new ProviderError(EXIT.ERROR, `${path} changed since it was read: not removed.`);
      r.files.delete(path);
      return { removed: true };
    },

    // branches
    async branch(repo, name) {
      read("branch", repo, name);
      const at = head(repoOf(repo), name);
      return at ? { sha: at } : null;
    },
    async createBranch(repo, name, { from }) {
      call("createBranch", repo, name);
      const r = repoOf(repo);
      if (r.branches.has(name)) return { sha: head(r, name), created: false };
      const base = r.branches.get(from ?? r.defaultBranch);
      if (!base) throw new ProviderError(EXIT.NOT_FOUND, `No branch ${from} in ${repo}.`);
      r.branches.set(name, [...base]);
      return { sha: head(r, name), created: true };
    },
    /** A recette's commit on a branch (what a person pushes), with what it says of itself:
     *  {login, author, message} (login: the forge's account it is tied to, when it is). */
    commit(repo, branch, info = {}) {
      const r = repoOf(repo);
      const c = sha();
      r.branches.get(branch).push(c);
      state.commitInfo.set(c, { date: new Date(Date.now() + seq).toISOString(), ...info });
      return c;
    },
    async branches(repo) {
      read("branches", repo);
      return [...repoOf(repo).branches].map(([name, commits]) => ({ name, sha: commits[commits.length - 1] }));
    },
    async commits(repo, { ref, limit = 20 } = {}) {
      if (!ref) throw new ProviderError(EXIT.ERROR, "commits: the branch is named (rule 5), never assumed.");
      read("commits", repo, ref);
      const list = repoOf(repo).branches.get(ref);
      if (!list) throw new ProviderError(EXIT.NOT_FOUND, `${repo} has no branch ${ref}.`);
      const n = Math.min(Math.max(Math.trunc(Number(limit)) || 1, 1), 100);
      return [...list].reverse().slice(0, n).map((c) => {
        const info = state.commitInfo.get(c) ?? {};
        return { sha: c, login: info.login ?? null, author: info.author ?? info.login ?? null, date: info.date ?? null, message: info.message ?? "" };
      });
    },
    async compareBranches(repo, base, headName) {
      read("compareBranches", repo, base, headName);
      const r = repoOf(repo);
      const a = r.branches.get(base);
      const b = r.branches.get(headName);
      if (!a || !b) throw new ProviderError(EXIT.NOT_FOUND, `No branch ${a ? headName : base} in ${repo}.`);
      return { ahead: b.filter((c) => !a.includes(c)).length, behind: a.filter((c) => !b.includes(c)).length };
    },
    async tag(repo, name, at) {
      call("tag", repo, name);
      const r = repoOf(repo);
      if (!state.lostWrites) r.tags.set(name, at);
      const back = r.tags.get(name);
      if (back !== at) throw new ProviderError(EXIT.ERROR, `The tag ${name} was not read back at ${at}: the work is not kept.`);
      return { sha: back };
    },
    async deleteBranch(repo, name, { keptAs = null } = {}) {
      call("deleteBranch", repo, name);
      const r = repoOf(repo);
      if (name === r.defaultBranch) throw new ProviderError(EXIT.ERROR, `${name} is the default branch of ${repo}: never deleted.`);
      const { ahead } = await module.compareBranches(repo, r.defaultBranch, name);
      if (ahead > 0 && (!keptAs || r.tags.get(keptAs) !== head(r, name))) {
        throw new ProviderError(EXIT.ERROR, `${name} holds ${ahead} commit(s) the default branch does not: kept nowhere yet (rule 7), not deleted.`);
      }
      r.branches.delete(name);
      return { deleted: true };
    },

    // merge requests
    async openMergeRequest(repo, { head: from, base, title }) {
      call("openMergeRequest", repo, from, base);
      const r = repoOf(repo);
      const mr = { id: String(r.mergeRequests.length + 1), head: from, base: base ?? r.defaultBranch, title, state: "open", author: state.me ?? null };
      r.mergeRequests.push(mr);
      return { id: mr.id, url: `https://forge.memoire/${repo}/merge/${mr.id}` };
    },
    async findMergeRequest(repo, { head: from, base }) {
      read("findMergeRequest", repo, from);
      const mr = repoOf(repo).mergeRequests.find((m) => m.head === from && (!base || m.base === base) && m.state === "open");
      return mr ? { id: mr.id, url: `https://forge.memoire/${repo}/merge/${mr.id}`, state: mr.state } : null;
    },
    async mergeRequests(repo, { base } = {}) {
      read("mergeRequests", repo);
      return repoOf(repo)
        .mergeRequests.filter((m) => m.state === "open" && (!base || m.base === base))
        .map((m) => ({ id: m.id, url: `https://forge.memoire/${repo}/merge/${m.id}`, title: m.title ?? "", author: m.author ?? null, head: m.head, base: m.base }));
    },
    async mergeMergeRequest(repo, id) {
      call("mergeMergeRequest", repo, id);
      const r = repoOf(repo);
      const mr = r.mergeRequests.find((m) => m.id === String(id));
      if (!mr || mr.state !== "open") throw new ProviderError(EXIT.NOT_FOUND, `No open merge request ${id} in ${repo}.`);
      const merged = sha();
      r.branches.get(mr.base).push(...r.branches.get(mr.head).filter((c) => !r.branches.get(mr.base).includes(c)), merged);
      mr.state = "merged";
      // A merge into the default branch publishes: the deployment's run of THAT commit.
      if (mr.base === r.defaultBranch) newRun(r, { file: "deploy", sha: merged, ref: mr.base });
      return { sha: merged };
    },

    // secrets and variables
    async secretNames(repo) {
      read("secretNames", repo);
      return new Set(repoOf(repo).secrets.keys());
    },
    async setSecret(repo, name, value) {
      call("setSecret", repo, name);
      if (!String(value ?? "").trim()) throw new ProviderError(EXIT.ERROR, `${name} would be set to an empty value on ${repo}: nothing was written.`);
      repoOf(repo).secrets.set(name, String(value));
    },
    async deleteSecret(repo, name) {
      call("deleteSecret", repo, name);
      if (!state.lostWrites) repoOf(repo).secrets.delete(name);
    },
    async readVariable(repo, name) {
      read("readVariable", repo, name);
      const v = repoOf(repo).variables.get(name);
      return v === undefined ? { exists: false } : { exists: true, value: v };
    },
    async setVariable(repo, name, value) {
      call("setVariable", repo, name);
      repoOf(repo).variables.set(name, String(value));
    },
    async deleteVariable(repo, name) {
      call("deleteVariable", repo, name);
      repoOf(repo).variables.delete(name);
    },
    // A value every collaborator reads: one of its variables, as on a forge whose collaborators read
    // them (each gesture journalled under its own verb).
    async readSharedValue(repo, name) {
      read("readSharedValue", repo, name);
      const v = repoOf(repo).variables.get(name);
      return v === undefined ? { exists: false } : { exists: true, value: v };
    },
    async setSharedValue(repo, name, value) {
      call("setSharedValue", repo, name);
      repoOf(repo).variables.set(name, String(value));
    },

    // who may publish (rule 8)
    async publishers(repo) {
      read("publishers", repo);
      return publishersOf(repoOf(repo));
    },
    async grantPublish(repo, login) {
      call("grantPublish", repo, login);
      const r = repoOf(repo);
      const now = publishersOf(r);
      if (now.includes(login)) return { changed: false, publishers: now };
      return { changed: true, publishers: writePublishers(r, [...now, login]) };
    },
    async revokePublish(repo, login) {
      call("revokePublish", repo, login);
      const r = repoOf(repo);
      const now = publishersOf(r);
      if (!now.includes(login)) return { changed: false, publishers: now };
      return { changed: true, publishers: writePublishers(r, now.filter((l) => l !== login)) };
    },
    async mayPublish(repo, { login } = {}) {
      call("mayPublish", repo);
      const who = login ?? state.me ?? null;
      if (!who) return { may: null, login: null };
      try {
        return { may: publishersOf(repoOf(repo)).includes(who), login: who };
      } catch {
        return { may: null, login: who };
      }
    },

    // automations
    async writeAutomation(repo, path, content, { before: shipped = [], replace = false } = {}) {
      call("writeAutomation", repo, path);
      const r = repoOf(repo);
      const before = r.files.get(path);
      if (before && before.content === String(content)) return { written: false };
      const untouched = before && (untouchedShipped(before.content) || shipped.includes(shippedDigest(before.content)));
      if (before && !untouched && !replace) {
        return { written: false, kept: "edited" };
      }
      if (!state.lostWrites) r.files.set(path, { content, sha: sha() });
      r.automations.set(path.split("/").pop(), true);
      return { written: true };
    },
    async runAutomation(repo, file, { ref } = {}) {
      call("runAutomation", repo, file);
      const r = repoOf(repo);
      const branch = ref ?? r.defaultBranch;
      const run = newRun(r, { file, sha: head(r, branch), ref: branch });
      return { id: run.id, state: "queued", url: end(run).url, sha: run.sha };
    },
    async waitRun(repo, id, { attempt } = {}) {
      read("waitRun", repo, id);
      const run = state.runs.get(String(id));
      if (!run || run.repo.toLowerCase() !== String(repo).toLowerCase()) throw new ProviderError(EXIT.NOT_FOUND, `No run ${id} in ${repo}.`);
      // An attempt asked for that the run has not reached: never the end of an earlier one.
      if (attempt !== undefined && run.attempt < attempt) return { state: "timeout", id: run.id, url: end(run).url, sha: run.sha, reason: `attempt ${attempt} has not started` };
      return end(run);
    },
    async waitDeployment(repo, { sha: commit, environment = "production" } = {}) {
      if (!commit) throw new ProviderError(EXIT.ERROR, "THIS deployment: its commit (rule 6), never the latest run.");
      read("waitDeployment", repo, commit, environment);
      const file = meta.ciLayout.files[environment === "production" ? "production" : "preview"];
      const run = [...state.runs.values()].find((x) => x.repo.toLowerCase() === String(repo).toLowerCase() && x.sha === commit && x.file === file);
      if (!run) return { state: "timeout", reason: `no run appeared for ${commit.slice(0, 7)}` };
      return end(run);
    },
    async rerun(repo, id) {
      call("rerun", repo, id);
      const run = state.runs.get(String(id));
      if (!run) throw new ProviderError(EXIT.NOT_FOUND, `No run ${id} in ${repo}.`);
      const attempt = run.attempt + 1;
      // lostWrites: a relaunch accepted and never applied, the run still at the attempt that ended.
      if (!state.lostWrites) {
        run.attempt = attempt;
        run.conclusion = state.conclusion;
        run.reason = state.reason;
      }
      return { id: run.id, state: "queued", url: end(run).url, sha: run.sha, attempt };
    },
    async runsInProgress(repo) {
      read("runsInProgress", repo);
      repoOf(repo);
      return [...state.runs.values()].filter((x) => x.repo.toLowerCase() === String(repo).toLowerCase() && (x.status === "in_progress" || x.status === "queued")).map((x) => ({ id: x.id, automation: x.file ?? null }));
    },
    // What git is given to reach it: what a recette sets in state.gitEnv (a marker, never a key).
    async gitAccess() {
      read("gitAccess");
      return { env: { ...(state.gitEnv ?? {}) } };
    },
    // Its merges into the default branch publish through its "deploy" automation (mergeMergeRequest).
    async lastDeployment(repo) {
      read("lastDeployment", repo);
      const r = repoOf(repo);
      const isDeploy = (name) => String(name ?? "").replace(/\.ya?ml$/, "") === "deploy";
      const runs = [...state.runs.values()].filter((x) => x.repo.toLowerCase() === r.repo.toLowerCase() && isDeploy(x.file));
      if (![...r.automations.keys()].some(isDeploy) && !runs.length) return { automation: null, last: null };
      const automation = `${meta.ciLayout.workflows}/deploy`;
      const x = runs.filter((y) => y.ref === r.defaultBranch).sort((a, b) => Number(b.id) - Number(a.id))[0];
      if (!x) return { automation, last: null };
      const going = x.status === "in_progress" || x.status === "queued";
      const ended = end(x).state;
      return { automation, last: { id: x.id, state: going ? "running" : ended, date: x.createdAt ?? null, actor: x.actor ?? null, sha: x.sha ?? null, url: end(x).url } };
    },
    async runResult(repo, id, { markers = [] } = {}) {
      read("runResult", repo, id);
      const run = state.runs.get(String(id));
      if (!run) throw new ProviderError(EXIT.NOT_FOUND, `No run ${id} in ${repo}.`);
      if (!markers.length) return end(run);
      const found = {};
      for (const line of String(run.log ?? "").split("\n")) {
        for (const name of markers) {
          if (found[name] === undefined && line.startsWith(`${name} `)) found[name] = line.slice(name.length + 1).trim();
        }
      }
      return { ...end(run), markers: found };
    },
    async automations(repo) {
      read("automations", repo);
      const r = repoOf(repo);
      return [...r.automations].map(([file, enabled]) => ({ name: file, path: `${meta.ciLayout.workflows}/${file}`, state: enabled ? "active" : "disabled" }));
    },
    // An automation is named by its path or its file, as the forges take it: by its file.
    async setAutomationEnabled(repo, file, enabled) {
      call("setAutomationEnabled", repo, file, enabled);
      const r = repoOf(repo);
      const name = String(file).split("/").pop();
      if (!r.automations.has(name)) throw new ProviderError(EXIT.NOT_FOUND, `No automation ${name} on ${repo}.`);
      if (!state.lostWrites) r.automations.set(name, Boolean(enabled));
      return { enabled: r.automations.get(name) === true };
    },
    // The ones whose file on the default branch says they run on a schedule ("schedule:" in this
    // forge's automations).
    async scheduledAutomations(repo) {
      read("scheduledAutomations", repo);
      const r = repoOf(repo);
      const out = [];
      for (const [name, enabled] of r.automations) {
        const path = `${meta.ciLayout.workflows}/${name}`;
        if (/^\s*schedule\s*:/m.test(r.files.get(path)?.content ?? "")) out.push({ path, state: enabled ? "active" : "disabled" });
      }
      return out;
    },

    // the forge as a clock (lot 7, 5c): a task is a file of its own, with its schedule in it
    taskPath: (task) => `${meta.ciLayout.workflows}/tache-${task}`,
    taskOf: (path) => /^tache-([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(String(path ?? "").split("/").pop())?.[1] ?? null,
    taskText({ task, schedule, timezone = null, url }) {
      const refused = (why) => new ProviderError(EXIT.ERROR, `${why} Nothing was written.`);
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(task ?? ""))) throw refused("A task's name is kebab-case.");
      if (!/^[0-9*,/-]+(?: [0-9*,/-]+){4}$/.test(String(schedule ?? "").trim())) throw refused("A schedule is five fields.");
      if (timezone !== null && !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(String(timezone))) throw refused("A timezone is an IANA name.");
      if (!/^https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/api\/cron\/[a-z0-9-]+$/.test(String(url ?? "")) || !String(url).endsWith(`/api/cron/${task}`)) throw refused(`The address is the site's own, ending in /api/cron/${task}.`);
      return [`# tâche planifiée ${task}`, `schedule: ${String(schedule).trim()}`, ...(timezone ? [`timezone: ${timezone}`] : []), `url: ${url}`, "byHand: yes", ""].join("\n");
    },
    readTask(text) {
      const t = String(text ?? "").replace(/\r\n/g, "\n");
      const schedule = /^schedule:\s*(.+)$/m.exec(t)?.[1]?.trim() ?? null;
      if (!schedule) return null;
      return { schedule, timezone: /^timezone:\s*(\S+)\s*$/m.exec(t)?.[1] ?? null, url: /^url:\s*(https:\/\/\S+)\s*$/m.exec(t)?.[1] ?? null, byHand: /^byHand:\s*yes\s*$/m.test(t) };
    },
    async scheduledTasks(repo) {
      read("scheduledTasks", repo);
      const r = repoOf(repo);
      const out = [];
      for (const [path, f] of r.files) {
        const name = module.taskOf(path);
        if (name && path === module.taskPath(name) && module.readTask(f.content)) out.push(taskView(r, name, path, f.content));
      }
      return out;
    },
    async task(repo, name) {
      read("task", repo, name);
      const r = repoOf(repo);
      const path = module.taskPath(name);
      const f = r.files.get(path);
      return f ? taskView(r, name, path, f.content) : null;
    },
    async taskRuns(repo, name, { limit = 10, anyStart = false } = {}) {
      read("taskRuns", repo, name);
      const r = repoOf(repo);
      if (!r.files.has(module.taskPath(name))) throw new ProviderError(EXIT.NOT_FOUND, `No task ${name} on ${repo}.`);
      return (r.taskRuns?.get(name) ?? []).filter((x) => anyStart || x.by === "schedule").slice(0, limit).map((x) => ({ at: x.at, ok: x.ok }));
    },
    async runTask(repo, name) {
      call("runTask", repo, name);
      const r = repoOf(repo);
      if (!r.files.has(module.taskPath(name)) || state.unknownTasks?.has?.(name)) throw new ProviderError(EXIT.NOT_FOUND, `No task ${name} on ${repo}: nothing was started.`);
      const run = newRun(r, { file: module.taskPath(name), sha: head(r, r.defaultBranch), ref: r.defaultBranch });
      return { id: run.id, state: "queued", url: end(run).url, sha: run.sha };
    },
    async setTaskEnabled(repo, name, enabled) {
      call("setTaskEnabled", repo, name, enabled);
      const r = repoOf(repo);
      if (!r.files.has(module.taskPath(name)) || state.unknownTasks?.has?.(name)) throw new ProviderError(EXIT.NOT_FOUND, `No task ${name} on ${repo}: nothing was changed.`);
      r.taskStates ??= new Map();
      if (!state.lostWrites) r.taskStates.set(name, enabled ? "active" : "paused");
      // What the forge shows once asked: the caller says whether it took (rule 9).
      return { enabled: (r.taskStates.get(name) ?? "active") === "active" };
    },
    tasksPage: (repo, name = null) => `https://forge.memoire/${repo}/taches${name ? `/${name}` : ""}`,
    async mayWriteAutomations() {
      read("mayWriteAutomations");
      return state.mayWriteAutomations === undefined ? true : state.mayWriteAutomations;
    },
    // A schedule apart from its file (state.schedulesApart), by the automation's file name.
    async armSchedule(repo, file, { schedule, timezone = null, label } = {}) {
      call("armSchedule", repo, file);
      const r = repoOf(repo);
      if (!state.schedulesApart) return { armed: false };
      const refused = (why) => new ProviderError(EXIT.ERROR, `${why} Nothing was sent.`);
      if (!/^[0-9*,/-]+(?: [0-9*,/-]+){4}$/.test(String(schedule ?? "").trim())) throw refused("A schedule is five fields.");
      if (timezone !== null && !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(String(timezone))) throw refused("A timezone is an IANA name.");
      if (!String(label ?? "").trim()) throw refused("A schedule is shown by a label.");
      const name = String(file).split("/").pop();
      r.schedules ??= new Map();
      if (!state.lostWrites) r.schedules.set(name, { schedule: String(schedule).trim(), timezone, label, owner: state.me, active: true });
      const back = r.schedules.get(name);
      return back ? { armed: true, state: back.active ? "active" : "paused", nextRunAt: "2026-10-10T09:00:00.000Z", owner: back.owner } : { armed: false };
    },
    async disarmSchedule(repo, file) {
      call("disarmSchedule", repo, file);
      const r = repoOf(repo);
      if (!state.schedulesApart) return { disarmed: false };
      const name = String(file).split("/").pop();
      const had = Boolean(r.schedules?.has(name));
      if (had && !state.lostWrites) r.schedules.delete(name);
      return { disarmed: had && !r.schedules.has(name), apart: true };
    },

    // the clock's watch (lot 7, 5d)
    watchPath: () => `${meta.ciLayout.workflows}/${meta.watch.file}`,
    watchText({ schedule = meta.watch.schedule, provider, space, id, everySeconds, notifies }) {
      const refused = (why) => new ProviderError(EXIT.ERROR, `${why} Nothing was written.`);
      if (!/^[0-9*,/-]+(?: [0-9*,/-]+){4}$/.test(String(schedule ?? "").trim())) throw refused("A schedule is five fields.");
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(provider ?? ""))) throw refused("The clock is named by its module.");
      if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(String(space ?? "")) || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(String(id ?? ""))) throw refused("An identifier of the clock.");
      if (!(Number.isInteger(everySeconds) && everySeconds >= meta.scheduler.minIntervalSeconds)) throw refused("A watch runs no more often than the forge's step.");
      if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(String(notifies ?? ""))) throw refused("An account of the forge.");
      return ["# veilleur de l'horloge", `schedule: ${String(schedule).trim()}`, `provider: ${provider}`, `space: ${space}`, `id: ${id}`, `every: ${everySeconds}`, `notifies: ${notifies}`, ""].join("\n");
    },
    readWatch(text) {
      const t = String(text ?? "").replace(/\r\n/g, "\n");
      const said = (name) => new RegExp(`^${name}:[ \\t]*(\\S+)[ \\t]*$`, "m").exec(t)?.[1] ?? null;
      const provider = said("provider");
      if (!provider) return null;
      const every = Number(said("every"));
      const schedule = /^schedule:[ \t]*(.+)$/m.exec(t)?.[1]?.trim() ?? null;
      return { schedule, provider, space: said("space"), id: said("id"), everySeconds: Number.isInteger(every) && every > 0 ? every : null, notifies: said("notifies") };
    },
    async watchAutomation(repo) {
      read("watchAutomation", repo);
      const r = repoOf(repo);
      const f = r.files.get(module.watchPath());
      if (!f) return null;
      const dates = r.watchDates ?? {};
      const now = armedFor(r, module.watchPath()) ? r.watchState ?? "active" : "unarmed";
      return { path: module.watchPath(), text: f.content, state: now, createdAt: dates.createdAt ?? null, updatedAt: dates.updatedAt ?? null };
    },
    async watchRuns(repo, { limit = 10, anyStart = false } = {}) {
      read("watchRuns", repo);
      const r = repoOf(repo);
      if (!r.files.has(module.watchPath())) throw new ProviderError(EXIT.NOT_FOUND, `No watch on ${repo}.`);
      return (r.watchRuns ?? []).filter((x) => anyStart || x.by === "schedule").slice(0, limit).map((x) => ({ at: x.at, ok: x.ok }));
    },
    async runWatch(repo) {
      call("runWatch", repo);
      const r = repoOf(repo);
      if (!r.files.has(module.watchPath())) throw new ProviderError(EXIT.NOT_FOUND, `No watch on ${repo}: nothing was started.`);
      const run = newRun(r, { file: module.watchPath(), sha: head(r, r.defaultBranch), ref: r.defaultBranch });
      return { id: run.id, state: "queued", url: end(run).url, sha: run.sha };
    },
    async notifyMe(repo) {
      call("notifyMe", repo);
      const r = repoOf(repo);
      if (!r.files.has(module.watchPath())) throw new ProviderError(EXIT.NOT_FOUND, `No watch on ${repo}: nothing was changed.`);
      if (!state.lostWrites) r.watchNotified = state.me;
      r.watchState = state.stuckAsleep ? "paused" : "active";
      return { awake: r.watchState === "active", state: r.watchState };
    },
    secretsPage: (repo) => `https://forge.memoire/${repo}/secrets`,
    watchPage: (repo) => `https://forge.memoire/${repo}/veilleur`,

    // the project's recette at every push (lot 7, step 7a): a file of its own, its folder in it
    testsAutomation: ({ workingDir } = {}) => ({ path: `${meta.ciLayout.workflows}/recette`, content: ["# la recette du projet, a chaque envoi", `dossier: ${workingDirOf(workingDir)}`, "lecture seule", ""].join("\n") }),

    // the weekly export of a database (lot 7, step 6): a file of its own, its schedule in it
    exportPath: () => `${meta.ciLayout.workflows}/export-base`,
    exportText({ schedule, timezone = null, script, env } = {}) {
      const refused = (why) => new ProviderError(EXIT.ERROR, `${why} Nothing was written.`);
      if (!/^[0-9*,/-]+(?: [0-9*,/-]+){4}$/.test(String(schedule ?? "").trim())) throw refused("A schedule is five fields.");
      if (timezone !== null && !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(String(timezone))) throw refused("A timezone is an IANA name.");
      if (!/^[a-z0-9][a-z0-9-]*\.mjs$/.test(String(script ?? ""))) throw refused("What it runs is a script of the repository.");
      if (!Array.isArray(env) || env.length === 0 || env.length > 12 || env.some((n) => !/^[A-Z][A-Z0-9_]*$/.test(String(n)))) throw refused("Its secrets are named as a repository's secrets.");
      return ["# export de la base", `schedule: ${String(schedule).trim()}`, ...(timezone ? [`timezone: ${timezone}`] : []), `script: ${script}`, `env: ${env.join(",")}`, ""].join("\n");
    },
    readExport(text) {
      const t = String(text ?? "").replace(/\r\n/g, "\n");
      const script = /^script:[ \t]*(\S+)[ \t]*$/m.exec(t)?.[1] ?? null;
      if (!script) return null;
      return {
        schedule: /^schedule:[ \t]*(.+)$/m.exec(t)?.[1]?.trim() ?? null,
        timezone: /^timezone:[ \t]*(\S+)[ \t]*$/m.exec(t)?.[1] ?? null,
        script,
        env: (/^env:[ \t]*(\S+)[ \t]*$/m.exec(t)?.[1] ?? "").split(",").filter(Boolean),
      };
    },
    async exportAutomation(repo) {
      read("exportAutomation", repo);
      const r = repoOf(repo);
      const f = r.files.get(module.exportPath());
      if (!f) return null;
      const dates = r.exportDates ?? {};
      const now = armedFor(r, module.exportPath()) ? r.exportState ?? "active" : "unarmed";
      return { path: module.exportPath(), text: f.content, state: now, createdAt: dates.createdAt ?? null, updatedAt: dates.updatedAt ?? null };
    },
    async exportRuns(repo, { limit = 10, anyStart = false } = {}) {
      read("exportRuns", repo);
      const r = repoOf(repo);
      if (!r.files.has(module.exportPath())) throw new ProviderError(EXIT.NOT_FOUND, `No export on ${repo}.`);
      return (r.exportRuns ?? []).filter((x) => anyStart || x.by === "schedule").slice(0, limit).map((x) => ({ at: x.at, ok: x.ok }));
    },
    async runExport(repo) {
      call("runExport", repo);
      const r = repoOf(repo);
      if (!r.files.has(module.exportPath())) throw new ProviderError(EXIT.NOT_FOUND, `No export on ${repo}: nothing was started.`);
      const run = newRun(r, { file: module.exportPath(), sha: head(r, r.defaultBranch), ref: r.defaultBranch });
      return { id: run.id, state: "queued", url: end(run).url, sha: run.sha };
    },
    exportPage: (repo) => `https://forge.memoire/${repo}/export`,

    // the side of the continuous integration (lot 7, 5e): a context of its own, and automations
    // of its own form
    ciFiles: () => [{ path: CI_CONTEXT, content: MEMORY_CONTEXT }],
    deployAutomations({ branch } = {}) {
      if (!/^[A-Za-z0-9._/-]+$/.test(String(branch ?? ""))) throw new ProviderError(EXIT.ERROR, "No default branch was given: nothing was written.");
      return [meta.ciLayout.files.production, meta.ciLayout.files.preview].map((name) => ({ path: name, content: markShipped(`# mise en ligne depuis ${branch}\n`) }));
    },
    // It reads every file of its automations' folder: no root file, unless a recette gives it one
    // (state.ciRoot: {path, content, keeps, procedure}, as a forge that reads ONE file).
    ciRoot: () => state.ciRoot ?? null,
    // An organisation's four automations (lot 7, 5f-3b), what the database declares written in:
    // what a recette reads back to tell that the module was asked, and with what.
    organisationAutomations({ branch, database = null, container = false } = {}) {
      if (!/^[A-Za-z0-9._/-]+$/.test(String(branch ?? ""))) throw new ProviderError(EXIT.ERROR, "No default branch was given: nothing was written.");
      const db = database ? `base ${(database.repoSecrets ?? []).join(",")}, copie ${database.branchCopy?.script ?? "aucune"}, garde ${database.schemaGuard?.script ?? "aucun"}` : "sans base";
      // The deployment to production gates on who may publish, as every forge's does (rule 8).
      const gate = (name) => (name === meta.ciLayout.files.production ? `, qui publie : ${PUBLISH_LIST}` : "");
      return Object.values(meta.ciLayout.files).map((name) => ({ path: name, content: markShipped(`# ${name} de l'organisation, depuis ${branch}${gate(name)}, ${db}${container ? ", avec Docker" : ""}\n`), before: [] }));
    },

    // access (rule 9)
    async collaborators(repo) {
      read("collaborators", repo);
      const r = repoOf(repo);
      return [
        ...[...r.collaborators].map(([login, role]) => ({ login, role, pending: false, push: role !== "read" })),
        ...[...r.pending].map(([login, role]) => ({ login, role, pending: true, push: role !== "read" })),
      ];
    },
    async addCollaborator(repo, login, { role = "write" } = {}) {
      call("addCollaborator", repo, login);
      const r = repoOf(repo);
      if (r.collaborators.has(login)) return { state: "added" };
      r.pending.set(login, role);
      return { state: "invited" };
    },
    async removeCollaborator(repo, login) {
      call("removeCollaborator", repo, login);
      const r = repoOf(repo);
      if (!state.lostWrites) {
        r.collaborators.delete(login);
        r.pending.delete(login);
      }
      const still = (await module.collaborators(repo)).some((c) => c.login === login);
      if (still) throw new ProviderError(EXIT.ERROR, `${login} is still listed on ${repo}: the removal did not go through.`);
      return { state: "removed" };
    },
    async members(owner) {
      read("members", owner);
      return [
        ...[...state.members].map(([login, role]) => ({ login, role, pending: false })),
        ...state.invitations.map((i) => ({ login: i.login ?? null, email: i.email ?? null, role: i.role, pending: true, invitation: i.id, createdAt: i.createdAt ?? null })),
      ];
    },
    async inviteMember(owner, { login, email, role = "member" }) {
      call("inviteMember", owner, login ?? email);
      const holder = email ? Object.entries(state.emails ?? {}).find(([a]) => a.toLowerCase() === String(email).toLowerCase())?.[1] ?? null : null;
      if (holder && state.members.has(holder)) return { id: null, state: "member" };
      const id = String(state.nextId++);
      if (!state.lostWrites) state.invitations.push({ id, login: login ?? null, email: email ?? null, role, createdAt: new Date().toISOString() });
      if (!state.invitations.some((i) => i.id === id)) throw new ProviderError(EXIT.ERROR, `The invitation of ${login ?? email} is not listed on ${owner}: not said sent.`);
      return { id, state: "invited" };
    },
    async cancelInvitation(owner, id) {
      call("cancelInvitation", owner, id);
      if (!state.lostWrites) state.invitations = state.invitations.filter((i) => i.id !== String(id));
      if (state.invitations.some((i) => i.id === String(id))) throw new ProviderError(EXIT.ERROR, `Invitation ${id} is still pending on ${owner}.`);
      return { canceled: true };
    },
    async removeMember(owner, login) {
      call("removeMember", owner, login);
      if (!state.lostWrites) state.members.delete(login);
      if (state.members.has(login)) throw new ProviderError(EXIT.ERROR, `${login} is still a member of ${owner}: not said removed.`);
      return { removed: true };
    },
    async setMemberRole(owner, login, role) {
      call("setMemberRole", owner, login, role);
      if (!state.members.has(login)) throw new ProviderError(EXIT.NOT_FOUND, `${login} is no member of ${owner}.`);
      if (!state.lostWrites) state.members.set(login, role);
      if (state.members.get(login) !== role) throw new ProviderError(EXIT.ERROR, `The role of ${login} was not read back ${role} on ${owner}.`);
      return { role };
    },
    async protectBranch(repo, branch) {
      call("protectBranch", repo, branch);
      repoOf(repo).protectedBranch = branch;
      return { protected: true };
    },

    limits() {
      return { plan: "memoire", checked: "2026-10-06", minutes: { included: 2000, per: "month" }, storageGb: null, people: null, barrier: "protected-branch", sources: ["https://forge.memoire/tarifs"] };
    },
  };
  for (const verb of Object.keys(meta.unsupported)) {
    if (module[verb]) delete module[verb];
  }
  // A verb declared unsupported answers with its procedure, the way a real module does.
  module.unsupportedCall = (verb) => {
    throw unsupported(provider, verb, meta.unsupported[verb]);
  };
  /** A task as this forge shows it: its state (active unless a person paused it or the forge put it
   *  to sleep), and its dates. A file the forge does not know yet is "unknown", with no word. */
  /** Whether the forge keeps a schedule for that automation's file (always, unless schedules live
   *  apart from the files and none was armed). */
  const armedFor = (r, path) => !state.schedulesApart || Boolean(r.schedules?.has(String(path).split("/").pop()));
  function taskView(r, name, path, text) {
    const dates = r.taskDates?.get(name) ?? {};
    if (state.unknownTasks?.has?.(name)) return { task: name, path, text, state: "unknown", detail: null, createdAt: null, updatedAt: null };
    const now = armedFor(r, path) ? r.taskStates?.get(name) ?? "active" : "unarmed";
    return { task: name, path, text, state: now, createdAt: dates.createdAt ?? null, updatedAt: dates.updatedAt ?? null };
  }
  /** A scheduled task on the default branch: its file (written by taskText unless `text` is given),
   *  its state, its dates, and the runs the forge started (`by: "schedule"`, or "hand"). */
  function seedTask(repo, name, { schedule = "0 8 * * *", timezone = null, url, text, state: taskState = "active", createdAt = null, updatedAt = null, runs = [], armed = true } = {}) {
    const r = repoOf(repo);
    const path = module.taskPath(name);
    const body = text ?? module.taskText({ task: name, schedule, timezone, url: url ?? `https://site.memoire/api/cron/${name}` });
    r.files.set(path, { content: body, sha: sha() });
    // Where schedules live apart from the files: its schedule armed too, unless said otherwise.
    if (state.schedulesApart && armed) (r.schedules ??= new Map()).set(path.split("/").pop(), { schedule, timezone, label: name, owner: state.me, active: true });
    (r.taskStates ??= new Map()).set(name, taskState);
    (r.taskDates ??= new Map()).set(name, { createdAt, updatedAt });
    (r.taskRuns ??= new Map()).set(name, runs.map((x) => ({ by: "schedule", ...x })));
    return { path, text: body };
  }
  /** A run of an automation for a commit, ended as a recette says (`conclusion`, `reason`, `notes`:
   *  what its scripts printed for the reader, such as a deployment's address). */
  function seedRun(repo, { file, sha: commit, ref = defaultBranch, conclusion = "success", reason = null, notes = {} }) {
    const r = repoOf(repo);
    const run = newRun(r, { file, sha: commit, ref });
    run.conclusion = conclusion;
    run.reason = reason;
    run.notes = notes;
    run.status = "completed";
    return run;
  }

  /** The clock's watch on the default branch: its file (written by watchText unless `text` is
   *  given), its state, its dates, its runs (`by: "schedule"`, or "hand"). */
  function seedWatch(repo, { text, watched = { provider: "memoire-horloge", space: "espace", id: "horloge", everySeconds: 10800, notifies: state.me ?? "alice" }, state: watchState = "active", createdAt = null, updatedAt = null, runs = [], armed = true } = {}) {
    const r = repoOf(repo);
    const body = text ?? module.watchText(watched);
    r.files.set(module.watchPath(), { content: body, sha: sha() });
    if (state.schedulesApart && armed) (r.schedules ??= new Map()).set(module.watchPath().split("/").pop(), { schedule: module.readWatch(body)?.schedule ?? null, timezone: null, label: "watch", owner: state.me, active: true });
    r.watchState = watchState;
    r.watchDates = { createdAt, updatedAt };
    r.watchRuns = runs.map((x) => ({ by: "schedule", ...x }));
    return { path: module.watchPath(), text: body };
  }

  /** The weekly export of a database on the default branch: its file (written by exportText unless
   *  `text` is given), its state, its dates, the runs the forge started (lot 7, step 6). */
  function seedExport(repo, { text, wanted = { schedule: "0 3 * * 1", script: "db-export.mjs", env: ["DB_EXPORT_URL"] }, state: exportState = "active", createdAt = null, updatedAt = null, runs = [], armed = true } = {}) {
    const r = repoOf(repo);
    const body = text ?? module.exportText(wanted);
    r.files.set(module.exportPath(), { content: body, sha: sha() });
    if (state.schedulesApart && armed) (r.schedules ??= new Map()).set(module.exportPath().split("/").pop(), { schedule: module.readExport(body)?.schedule ?? null, timezone: null, label: "export", owner: state.me, active: true });
    r.exportState = exportState;
    r.exportDates = { createdAt, updatedAt };
    r.exportRuns = runs.map((x) => ({ by: "schedule", ...x }));
    return { path: module.exportPath(), text: body };
  }

  return { module, state, seed, seedRun, seedTask, seedWatch, seedExport };
}
