#!/usr/bin/env node
// fake-gitlab.mjs - A stand-in for GitLab's command line as the forge MODULE uses it (lot 7, 5f,
// scripts/forge/providers/gitlab/index.mjs): its REST API v4 through `glab api`, and nothing else.
// Run by node through HYPERVIBE_GLAB_BIN. No network.
//
// It answers as GitLab.com and glab do, on the points the module relies on (GitLab's documentation
// and the sources of GitLab and glab, read on 2026-10-10):
//   - glab prints the answer's body on its standard output, and with -i its status line and
//     headers before it; when GitLab answers in error, its error line says the status only when
//     GitLab's message is a sentence ("glab: 404 Project Not Found (HTTP 404)"), never for a
//     validation error ("glab: map[...]"), and it ends with code 1;
//   - a project is designated by its full path, encoded whole in one segment of the address;
//   - a file is read on a branch (or HEAD, the default branch), and replaced only by whoever names
//     the commit that last changed it;
//   - a CI/CD variable masked and hidden never gives its value back; GitLab masks a raw value of
//     one line, with no space, of 8 characters at least (another set of characters otherwise);
//   - a pipeline started by the API takes INPUTS, declared by the root file; the variables of a
//     pipeline are refused, as on a project made on GitLab.com since its 17.7;
//   - a member's membership state ("awaiting") is apart from the account's state;
//   - the CI/CD variables of a project are a Maintainer's, the whole API (`admin_cicd_variables`):
//     403 below;
//   - a pipeline on a protected branch is started only by whoever may push or merge there
//     (`can_run_pipeline_on_branch?`): 400 otherwise, in GitLab's words;
//   - a commit whose message says [skip ci] or [ci skip], whatever its case, starts no pipeline.
// It refuses what the real tool would get wrong: a call that does not name its host (--hostname),
// a JSON body sent without its content type (415), a field on the command line instead of the body.
//
// State in the JSON file named by FAKE_GITLAB_STATE:
//   me: "alice"                          the account the command line is signed in to (null: none)
//   tokens: {token: username}            who a key given in GITLAB_TOKEN acts as (an unknown key: 401)
//   users: {username: {id, plan?, email?}}   the accounts GitLab knows; plan: their own namespace's;
//                                        email: an invitation to it adds that account at once (a
//                                        member already: refused in the answer's body)
//   groups: {"acme": {id, plan, members: {username: level}}}   a group, and its subgroups
//                                        ("acme/web"), each with its members (their access level)
//   projects: {"acme/site": {...}}       see newProject() for what one keeps; `secretValues`: the
//                                        value each masked variable was given, for a recette only
//   fail: {"METHOD path-prefix": status} that route answers this error (its path decoded)
//   pageFails: {"path": page}            that page of that list answers 500 (its path decoded)
//   lost: ["METHOD path-prefix"]         accepted, never applied (what a read-back catches)
//   readable: false                      every GET answers 500
//   conclusion: "failed"                 how the next pipelines end ("success" otherwise)
//   runStatus: "running"                 the next pipelines never end
//   trace: "..."                         what the jobs of the next pipelines print
//   traceUnreadable: true                a job's log the forge will not give
//   noPipelineId: true                   a pipeline started, its identifier not in the answer
//   mergeChecks: n                       a new merge request stays "checking" for its first n reads
//   seatsFull: true                      a new member waits ("awaiting"): the group's places are taken
//   freeLimitReached: true               a new member is refused: the free plan's five people are there
//   compareTimeout: true                 a comparison that stopped computing its differences in time
//   planHidden: true                     a namespace's plan is not shown
//   minutesUsed: {group: {...}}          the compute minutes of a top-level group, shown to its Owners
//   createsPublic: true                  a project created is shown public, whatever was asked
//   ignoreShaFilter: true                the list of a commit's pipelines carries other commits' too
//   sharedWith: {group: ["path"]}        projects of elsewhere shared with a group (listed with it
//                                        unless with_shared=false)
//   extraJob: {name, status}             a job of the person's own in the next push pipelines; a
//                                        failed one fails the pipeline
//   groups[g].invitations, .awaiting     the invitations a group waits on ({invite_email,
//                                        access_level, created_at}), its members held back
//   inviteRefused: "why"                 an invitation GitLab refuses (still 201, the refusal in its body)
//   transferAfter: n                     a transfer shows only after n reads of the project by its number
//   transferFails: true                  a transfer GitLab accepts and never makes
//   identityUnverified: true             the account has not verified its identity: a pipeline it
//                                        starts is refused (400), as GitLab.com refuses the CI jobs
//                                        of a new account on its Free plan
//   projects[...].protected: {branch: {push: [levels], merge: [levels], allow_force_push}}
//                                        the rules of the protected branches (a level: {id,
//                                        access_level, user_id?}); a new project's default branch
//                                        is protected for the Maintainers, as on GitLab.com
//   calls: [{args, stdin, token, by}]    every call, in order, and the account it was made as (a
//                                        masked variable's value is never recorded): a journal
//                                        kept beside the state and read with it by readFakeState
//                                        (fake-state.mjs)
//   today: "2026-10-10"                  the day a deletion is scheduled on (that one by default)
//   groupScheduled: true                 a group above every project is scheduled for deletion:
//                                        GitLab accepts a project's deletion (202) and does nothing
//   markedMeanwhile: true                a project's deletion is scheduled by another hand just
//                                        before the module's: GitLab refuses the second (400)
//   projects[...].marked_for_deletion_on the day its deletion was scheduled: GitLab renamed it
//                                        "<path>-deletion_scheduled-<number>", and its former path
//                                        redirects to it (`redirects`, a GET followed as glab
//                                        follows it, any other method refused with 405) until a new
//                                        project takes that path
//   timestamps: true, stampCut: n        a job's log as the runner writes it by default: each line
//                                        after its time, a line longer than n cut in pieces ("+")
//   jobFiles: {"path": "content"}        what the jobs of the next pipelines leave behind
//                                        (read one file at a time: jobs/:id/artifacts/<path>)
//   pullData: {values, unreadable}       what the read automation finds at the host, and `address`,
//                                        the site's production address: with FAKE_GITLAB_TRANSPORT (the
//                                        host's transport.mjs), a pipeline whose inputs carry a
//                                        `recipient` leaves it sealed for that key, as the real
//                                        automation does (hv-artifacts/sealed)
//   projects[...].schedules              the pipeline schedules ({id, description, ref, cron,
//                                        cron_timezone, next_run_at, active, owner, inputs: [{name,
//                                        value}]}; the list shows no inputs, a schedule read on its
//                                        own shows them to its owner and the Maintainers only). Made
//                                        by a Developer at least, with the right to push or merge
//                                        into its branch when protected; changed by its owner alone;
//                                        taken over and removed by a Maintainer or its owner; at most
//                                        10 in a project of a Free namespace (50 on a paid one); its
//                                        next run on the next hour on the Free plan, on the next 5
//                                        minutes on a paid one (simplified: never the cron's own time)
//   projects[...].pipelines[].pipeline_schedule_id   the schedule that started a pipeline (source
//                                        "schedule"), listed among that schedule's runs
//   projects[...].deployments            GitLab's record of each deployment, made by a pipeline
//                                        whose automation names its environment (oldest first,
//                                        unless asked newest first)
//   the GraphQL API (`api graphql`)      the one question the module asks of it: who is signed in,
//                                        and whether they may delete a project (an Owner: by its
//                                        membership, a group's above it, or its own namespace)

import { closeSync, existsSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { appendCall, settleJournal } from "./fake-state.mjs";

// The read automation seals what it found for the key the caller sent (lot 7, 5f-3b-3).
const transport = process.env.FAKE_GITLAB_TRANSPORT ? await import(pathToFileURL(process.env.FAKE_GITLAB_TRANSPORT).href) : null;

const file = process.env.FAKE_GITLAB_STATE;
const args = process.argv.slice(2);

/** GitLab's access levels. */
const LEVEL = Object.freeze({ guest: 10, planner: 15, reporter: 20, developer: 30, maintainer: 40, owner: 50 });
/** The keys of a CI/CD configuration that are not jobs. */
const RESERVED = new Set(["include", "variables", "workflow", "stages", "default", "spec", "image", "services", "cache", "before_script", "after_script"]);
const FOLDER = ".gitlab/ci";
const ROOT = ".gitlab-ci.yml";
const REASON = Object.freeze({ 200: "OK", 201: "Created", 202: "Accepted", 204: "No Content", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed", 409: "Conflict", 415: "Unsupported Media Type", 422: "Unprocessable Entity", 500: "Internal Server Error", 502: "Bad Gateway" });

// A commit written in full, as GitLab gives it: forty hexadecimal digits.
const sha = (state) => (state.seq = (state.seq ?? 0) + 1).toString(16).padStart(40, "0");
const nextId = (state) => (state.ids = (state.ids ?? 1000) + 1);
const at = (state) => new Date(Date.UTC(2026, 9, 10, 8, 0, 0) + (state.seq ?? 0) * 1000).toISOString();

/** GitLab's answer: a status, and its body (JSON, or a text). */
const answerOf = (status, body) => ({ status, body });
const ok = (body, status = 200) => answerOf(status, body);
/** An error as GitLab gives it: a message that is a sentence ("404 Project Not Found"), or the
 *  fields a validation refused ({field: [why]}). */
const fail = (status, message) => answerOf(status, { message });
const NOT_FOUND = (what = "404 Not Found") => fail(404, what);

const b64 = (s) => Buffer.from(String(s), "utf8").toString("base64");
const unb64 = (s) => Buffer.from(String(s), "base64").toString("utf8");

// ── the world ────────────────────────────────────────────────────────────────
/** A project as the stand-in keeps it. `empty`: no commit yet, no branch until a history is pushed. */
function newProject(state, { visibility = "private", description = "", empty = false, defaultBranch = "main" } = {}) {
  const first = empty ? null : sha(state);
  return {
    id: nextId(state),
    visibility,
    description,
    archived: false,
    default_branch: defaultBranch,
    branches: first ? { [defaultBranch]: [first] } : {},
    files: first ? { [defaultBranch]: { "README.md": { content: "# README\n", commit: first } } } : {},
    tags: {},
    variables: {},
    members: {},
    invitations: [],
    merge_requests: [],
    pipelines: [],
    protected: { [defaultBranch]: { push: [{ id: nextId(state), access_level: 40 }], merge: [{ id: nextId(state), access_level: 40 }], allow_force_push: false } },
  };
}

/** The rule of a protected branch, as GitLab shows it. */
function protectionView(name, rule) {
  const level = (l) => ({ id: l.id, access_level: l.access_level ?? null, access_level_description: { 0: "No one", 30: "Developers + Maintainers", 40: "Maintainers" }[l.access_level] ?? "Someone", user_id: l.user_id ?? null, group_id: l.group_id ?? null });
  return { id: 1, name, allow_force_push: Boolean(rule.allow_force_push), push_access_levels: rule.push.map(level), merge_access_levels: rule.merge.map(level) };
}

/** A group's members, the account's state apart from the membership's. */
function groupMembers(state, g) {
  const group = state.groups?.[g];
  return Object.entries(group?.members ?? {}).map(([u, level]) => memberView(state, u, level, (group.awaiting ?? []).includes(u) ? "awaiting" : "active"));
}

/** Whether removing or demoting this member would leave the group without an Owner. */
const lastOwnerOf = (state, g, username) => {
  const owners = Object.entries(state.groups?.[g]?.members ?? {}).filter(([, level]) => level >= 50).map(([u]) => u);
  return owners.length === 1 && owners[0] === username;
};

function namespaceOf(state, path) {
  const user = Object.keys(state.users ?? {}).find((u) => u.toLowerCase() === String(path).toLowerCase());
  if (user) return { id: state.users[user].id, kind: "user", path: user, full_path: user, plan: state.users[user].plan ?? "free" };
  const group = Object.keys(state.groups ?? {}).find((g) => g.toLowerCase() === String(path).toLowerCase());
  if (group) return { id: state.groups[group].id, kind: "group", path: group.split("/").pop(), full_path: group, plan: state.groups[group.split("/")[0]]?.plan ?? "free" };
  return null;
}

function namespaceById(state, id) {
  for (const [u, v] of Object.entries(state.users ?? {})) if (v.id === Number(id)) return namespaceOf(state, u);
  for (const [g, v] of Object.entries(state.groups ?? {})) if (v.id === Number(id)) return namespaceOf(state, g);
  return null;
}

/** The project a decoded identifier designates (its full path, or its number). */
function projectOf(state, id) {
  const all = state.projects ?? {};
  const full = /^\d+$/.test(id) ? Object.keys(all).find((f) => all[f].id === Number(id)) : Object.keys(all).find((f) => f.toLowerCase() === String(id).toLowerCase());
  return full ? { full, p: all[full] } : null;
}

function projectView(full, p) {
  const visibility = p.visibilityUnsaid ? {} : { visibility: p.visibility };
  return {
    id: p.id,
    name: full.split("/").pop(),
    path: full.split("/").pop(),
    path_with_namespace: full,
    namespace: { id: namespaceOf(CURRENT, full.split("/").slice(0, -1).join("/"))?.id ?? null, full_path: full.split("/").slice(0, -1).join("/") },
    // GitLab names a default branch even before the first commit (the instance's or the group's).
    default_branch: p.default_branch,
    empty_repo: Object.keys(p.branches).length === 0,
    ...visibility,
    archived: Boolean(p.archived),
    description: p.description ?? null,
    web_url: `https://gitlab.com/${full}`,
    http_url_to_repo: `https://gitlab.com/${full}.git`,
    ssh_url_to_repo: `git@gitlab.com:${full}.git`,
    // The day its deletion was scheduled (and its deprecated twin), null when it is not.
    marked_for_deletion_on: p.marked_for_deletion_on ?? null,
    marked_for_deletion_at: p.marked_for_deletion_on ?? null,
  };
}

/** The access level an account holds on a project, as GitLab's rules give it: its own namespace's
 *  owner is an Owner, else the highest of its membership of the project and of the groups above. */
function levelOn(state, full, username) {
  if (!username) return 0;
  const parts = full.split("/").slice(0, -1);
  if (parts.length === 1 && parts[0].toLowerCase() === String(username).toLowerCase() && state.users?.[username] !== undefined) return LEVEL.owner;
  let level = state.projects?.[full]?.members?.[username]?.level ?? 0;
  for (let n = parts.length; n > 0; n -= 1) level = Math.max(level, state.groups?.[parts.slice(0, n).join("/")]?.members?.[username] ?? 0);
  return level;
}

/** Whether an account may push or merge into a protected branch (GitLab's
 *  can_run_pipeline_on_branch?): a level its rules allow, or the account they name. A branch no rule
 *  protects is not judged here. */
function mayUpdateBranch(state, full, p, branch, username) {
  const rule = p.protected?.[branch];
  if (!rule) return true;
  const level = levelOn(state, full, username);
  const id = state.users?.[username]?.id;
  return [...(rule.push ?? []), ...(rule.merge ?? [])].some((l) => (l.user_id ? l.user_id === id : l.access_level > 0 && level >= l.access_level));
}

/** The plan of the namespace a project lives in: its top-level group's, or its owner's own. */
function planOf(state, full) {
  const top = full.split("/")[0];
  return state.groups?.[top]?.plan ?? state.users?.[top]?.plan ?? "free";
}

/** When a schedule runs next, simplified: on the next hour on the Free plan, the next 5 minutes on
 *  a paid one (GitLab also keeps to the cron's own time where the plan allows it). */
function nextRunAt(state, full) {
  const now = Date.parse(at(state));
  const step = planOf(state, full) === "free" ? 3600000 : 300000;
  return new Date(Math.floor(now / step) * step + step).toISOString();
}

/** A schedule's owner, as GitLab shows it (a basic view of the account). */
const ownerView = (state, username) => ({ id: state.users?.[username]?.id ?? null, username, name: username, state: state.users?.[username]?.state ?? "active" });

/** What GitLab refuses in a schedule it is asked to make or change: a cron or a timezone it cannot
 *  read, a ref that is no branch, a protected one the caller may neither push nor merge into. */
function scheduleProblem(p, body, { full, login, state, creating }) {
  if (creating && (!body.description || !body.ref || !body.cron)) return fail(400, "400 Bad request - description, ref, cron are missing");
  if (!/^[0-9*,/-]+(?: [0-9*,/-]+){4}$/.test(String(body.cron ?? "").trim())) return fail(400, { cron: ["syntax is invalid"] });
  if (body.cron_timezone !== undefined && !/^[A-Z][A-Za-z_]*(?:\/[A-Za-z0-9_+-]+)*$/.test(String(body.cron_timezone))) return fail(400, { cron_timezone: ["syntax is invalid"] });
  if (!p.branches[body.ref]) return fail(400, { ref: ["is ambiguous"] });
  if (!mayUpdateBranch(state, full, p, body.ref, login)) return fail(400, { base: [`The current user is not authorized to ${creating ? "create" : "update"} the pipeline schedule`] });
  return null;
}

const head = (p, b) => p.branches[b]?.at(-1) ?? null;
/** A branch, a tag or a commit, as a ref names it; HEAD is the default branch. */
function resolveRef(p, ref) {
  const name = ref === "HEAD" ? p.default_branch : ref;
  if (p.branches[name]) return { branch: name, commit: head(p, name) };
  if (p.tags[name]) return { branch: null, commit: p.tags[name] };
  for (const [b, list] of Object.entries(p.branches)) if (list.includes(name)) return { branch: b, commit: name };
  return null;
}

/** The files a commit holds: the branch's, as the stand-in keeps them (one tree per branch). */
const filesAt = (p, ref) => {
  const r = resolveRef(p, ref);
  return r?.branch ? p.files[r.branch] ?? {} : null;
};

function page(list, query, path, state) {
  const per = Math.min(Number(query.get("per_page") ?? 20), 100);
  const n = Number(query.get("page") ?? 1);
  if (state.pageFails?.[path] === n) return fail(500, "500 Internal Server Error");
  return ok(list.slice((n - 1) * per, n * per));
}

// ── automations: what the stand-in runs of a project's configuration ────────
/** The jobs a configuration file declares: its top-level keys that are not keywords. */
const jobsOf = (text) =>
  String(text ?? "")
    .split(/\r?\n/)
    .map((l) => /^([A-Za-z0-9_.-]+):\s*(#.*)?$/.exec(l)?.[1])
    .filter((k) => k && !RESERVED.has(k) && !k.startsWith("."));

/** Whether GitLab would read the harness's folder on that branch: a root file that includes it. */
const rootIncludes = (files) => /["']?\.gitlab\/ci\/\*\.yml["']?/.test(files?.[ROOT]?.content ?? "");
/** The inputs the root file declares (its spec header). */
const declaredInputs = (files) => {
  const text = String(files?.[ROOT]?.content ?? "");
  const header = text.split(/\n---\s*\n/)[0];
  return /(^|\n)spec:\s*\n\s+inputs:/.test(header) ? [...header.matchAll(/\n {4}([a-z_]+):\s*\n/g)].map((m) => m[1]) : [];
};

const pausedName = (name) => `HV_PAUSED_${name.replace(/\.ya?ml$/i, "").toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;

/** The environment an automation's job deploys to (`environment:` then `name:`), the branch's slug
 *  put in, as GitLab does; null when it names none. */
function environmentOf(text, ref) {
  const name = /\n {2}environment:\s*\n {4}name:\s*([^\n]+)/.exec(`\n${String(text ?? "")}`)?.[1]?.trim();
  if (!name) return null;
  return name.replace(/\$CI_COMMIT_REF_SLUG/g, String(ref).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""));
}

/** A pipeline of the jobs `jobs`, ended (or running) as the knobs say. A job of an automation that
 *  names its environment makes GitLab's record of a deployment, with the pipeline's user. The
 *  pipeline is named after the automation the root file names (workflow:name). */
function newPipeline(state, full, p, { ref, commit, source, inputs = {}, jobs, text = null, login = LOGIN, name = null }) {
  const id = nextId(state);
  const status = state.runStatus ?? (state.conclusion ?? "success");
  const ended = status !== "running";
  const pipeline = {
    id,
    iid: p.pipelines.length + 1,
    project_id: p.id,
    sha: commit,
    ref,
    status,
    source,
    name,
    inputs,
    created_at: at(state),
    finished_at: ended ? at(state) : null,
    web_url: `https://gitlab.com/${full}/-/pipelines/${id}`,
    jobs: jobs.map((job) => {
      const jid = nextId(state);
      return { id: jid, name: job, status, stage: "test", trace: state.trace ?? "", ...(state.jobFiles ? { files: { ...state.jobFiles } } : {}), failure_reason: status === "failed" ? "script_failure" : null, web_url: `https://gitlab.com/${full}/-/jobs/${jid}`, finished_at: ended ? at(state) : null };
    }),
  };
  p.pipelines.push(pipeline);
  const environment = environmentOf(text, ref);
  if (environment) {
    const job = pipeline.jobs[0];
    (p.deployments ??= []).push({
      id: nextId(state),
      iid: (p.deployments?.length ?? 0) + 1,
      ref,
      sha: commit,
      status: status === "running" ? "running" : status,
      created_at: pipeline.created_at,
      user: login ? { username: login } : null,
      environment: { name: environment },
      deployable: { id: job.id, name: job.name, status: job.status, web_url: job.web_url, pipeline: { id: pipeline.id, sha: commit, ref, status, web_url: pipeline.web_url } },
    });
  }
  return pipeline;
}

/** The name the root file gives a pipeline: the automation it runs, when it names its pipelines
 *  after it (workflow:name). */
const pipelineName = (files, automation) => (/(^|\n)workflow:\s*\n\s+name:\s*["']?\$HV_AUTOMATION["']?/.test(String(files?.[ROOT]?.content ?? "")) && automation ? automation : null);

/** What a push to a branch starts: the deployment's job on the default branch, the preview's on
 *  any other, when the harness's files are there and not put to sleep. */
function pushed(state, full, p, branch) {
  const files = p.files[branch] ?? {};
  if (!rootIncludes(files)) return;
  const name = branch === p.default_branch ? "deploy.yml" : "preview.yml";
  const text = files[`${FOLDER}/${name}`]?.content;
  if (!text || p.variables[pausedName(name)]?.value === "1") return;
  const jobs = jobsOf(text);
  if (!jobs.length) return;
  const pl = newPipeline(state, full, p, { ref: branch, commit: head(p, branch), source: "push", jobs, text });
  if (state.extraJob) {
    const id = nextId(state);
    pl.jobs.push({ id, name: state.extraJob.name, status: state.extraJob.status, stage: "test", trace: "", failure_reason: state.extraJob.status === "failed" ? "script_failure" : null, web_url: `https://gitlab.com/${full}/-/jobs/${id}`, finished_at: pl.finished_at });
    if (state.extraJob.status === "failed" && pl.status !== "running") pl.status = "failed";
  }
}

/** A commit on a branch: the files changed, the branch moved, what a push starts. */
function commitOn(state, full, p, branch, change, message = "Commit") {
  const commit = sha(state);
  (p.messages ??= {})[commit] = message;
  const files = { ...(p.files[branch] ?? {}) };
  change(files, commit);
  p.files[branch] = files;
  (p.branches[branch] ??= []).push(commit);
  if (!/\[(skip ci|ci skip)\]/i.test(String(message))) pushed(state, full, p, branch);
  return commit;
}

function pipelineView(pl) {
  const { jobs, inputs, ...rest } = pl;
  return rest;
}

/** A log as GitLab's runner writes it by default: each line after a header of 32 bytes (the time,
 *  the stream, then " " for a line, or "+" for the rest of a line it cut, beyond `cut` bytes). */
function stamped(text, cut) {
  const out = [];
  for (const line of String(text).split("\n")) {
    const chunks = [];
    for (let i = 0; i < Math.max(line.length, 1); i += cut) chunks.push(line.slice(i, i + cut));
    chunks.forEach((c, n) => out.push(`2026-10-11T08:00:00.123456Z 01O${n ? "+" : " "}${c}`));
  }
  return out.join("\n");
}

function mrView(p, mr) {
  const { checks, ...rest } = mr;
  return { ...rest, sha: head(p, mr.source_branch), detailed_merge_status: mr.state !== "opened" ? "not_open" : checks > 0 ? "checking" : "mergeable" };
}

/** A variable as GitLab shows it: a hidden one's value is null. */
function varView(key, v) {
  return { key, value: v.hidden ? null : v.value, masked: Boolean(v.masked), hidden: Boolean(v.hidden), protected: Boolean(v.protected), raw: Boolean(v.raw), environment_scope: v.environment_scope ?? "*", variable_type: "env_var" };
}

/** What GitLab refuses to mask: a raw value that spans lines, has a space, or is shorter than 8
 *  characters; an expanded one outside its set of characters. */
function maskRefusal(v) {
  if (!(v.masked || v.masked_and_hidden)) return null;
  const value = String(v.value ?? "");
  const fits = v.raw ? /^\S{8,}$/.test(value) : /^[a-zA-Z0-9_+=/@:.~-]{8,}$/.test(value);
  return fits ? null : { value: ["is invalid"] };
}

/** A member as GitLab shows one: its account's state apart from its membership's. */
function memberView(state, username, level, membership = "active") {
  return { id: state.users?.[username]?.id ?? null, username, name: username, state: "active", access_level: level, membership_state: membership };
}

// ── the routes ───────────────────────────────────────────────────────────────
/** The state the views read (a project's namespace, by its path). */
let CURRENT = null;
/** Who makes the call being answered (the user GitLab gives a pipeline it starts). */
let LOGIN = null;

function route(state, method, rawPath, body, login) {
  CURRENT = state;
  LOGIN = login;
  const [raw, qs] = rawPath.replace(/^\//, "").split("?");
  const seg = raw.split("/").map((s) => decodeURIComponent(s));
  const path = seg.join("/");
  const query = new URLSearchParams(qs ?? "");
  const key = `${method} ${path}`;
  for (const [prefix, status] of Object.entries(state.fail ?? {})) if (key.startsWith(prefix)) return fail(status, `${status} Refused`);
  if (method === "GET" && state.readable === false) return fail(500, "500 Internal Server Error");
  const lost = (state.lost ?? []).some((pre) => key.startsWith(pre));
  if (!login) return fail(401, "401 Unauthorized");

  if (path === "user" && method === "GET") return ok({ id: state.users?.[login]?.id ?? 1, username: login, name: login, state: "active" });
  // GraphQL: the one question the module asks. It never follows a project that moved.
  if (path === "graphql" && method === "POST") {
    const asked = String(body.query ?? "");
    if (!/project\(fullPath: \$path\)/.test(asked) || !/userPermissions \{ removeProject \}/.test(asked)) return { ...ok({ errors: [{ message: "fake-gitlab: a question it does not know" }] }), graphqlError: true };
    const wanted = String(body.variables?.path ?? "");
    const full = Object.keys(state.projects ?? {}).find((f) => f.toLowerCase() === wanted.toLowerCase());
    const project = full ? { id: `gid://gitlab/Project/${state.projects[full].id}`, userPermissions: { removeProject: levelOn(state, full, login) >= LEVEL.owner } } : null;
    return ok({ data: { currentUser: { username: login }, project } });
  }
  // The groups the account holds a role in, at least the one asked (min_access_level), the top
  // ones only when asked (top_level_only): a role given in a group holds in the groups under it.
  if (path === "groups" && method === "GET") {
    const min = Math.max(1, Number(query.get("min_access_level") ?? 0));
    const top = query.get("top_level_only") === "true";
    const levelIn = (g) => Math.max(0, ...g.split("/").map((_, i, parts) => state.groups?.[parts.slice(0, i + 1).join("/")]?.members?.[login] ?? 0));
    const list = Object.entries(state.groups ?? {})
      .filter(([g]) => (!top || !g.includes("/")) && levelIn(g) >= min)
      .map(([g, v]) => ({ id: v.id, full_path: g, path: g.split("/").pop(), name: g.split("/").pop() }));
    return page(list, query, path, state);
  }
  if (path === "users" && method === "GET") {
    const wanted = String(query.get("username") ?? "").toLowerCase();
    return ok(Object.entries(state.users ?? {}).filter(([u]) => u.toLowerCase() === wanted).map(([u, v]) => ({ id: v.id, username: u, name: u, state: "active" })));
  }
  if (seg[0] === "namespaces" && seg.length === 2 && method === "GET") {
    const ns = namespaceOf(state, seg[1]);
    if (!ns) return NOT_FOUND("404 Namespace Not Found");
    const owner = ns.kind === "user" ? ns.path === login : (state.groups[ns.full_path.split("/")[0]]?.members?.[login] ?? 0) >= LEVEL.owner;
    const { plan, ...rest } = ns;
    const usage = ns.kind === "group" && !ns.full_path.includes("/") && owner ? state.minutesUsed?.[ns.full_path] : null;
    return ok({ ...rest, ...(owner && !state.planHidden ? { plan } : {}), ...(usage ? { ci_minutes_usage: usage } : {}) });
  }
  if (seg[0] === "groups" && seg.at(-1) === "projects" && method === "GET") {
    const group = seg.slice(1, -1).join("/");
    if (namespaceOf(state, group)?.kind !== "group") return NOT_FOUND("404 Group Not Found");
    const deep = query.get("include_subgroups") === "true";
    const list = Object.entries(state.projects ?? {})
      .filter(([f]) => {
        const ns = f.split("/").slice(0, -1).join("/").toLowerCase();
        return ns === group.toLowerCase() || (deep && ns.startsWith(`${group.toLowerCase()}/`));
      })
      .map(([f, p]) => projectView(f, p));
    // GitLab lists the projects shared with a group from elsewhere too, unless told not to.
    if (query.get("with_shared") !== "false") for (const f of state.sharedWith?.[group] ?? []) if (state.projects?.[f]) list.push(projectView(f, state.projects[f]));
    return page(list, query, path, state);
  }
  // the people of a group, and its invitations
  if (seg[0] === "groups" && ["members", "invitations"].includes(seg[2]) && seg.length <= 4) {
    const g = Object.keys(state.groups ?? {}).find((x) => x.toLowerCase() === seg[1].toLowerCase());
    if (!g) return NOT_FOUND("404 Group Not Found");
    const group = state.groups[g];
    if (seg[2] === "members" && seg.length === 3 && method === "GET") return page(groupMembers(state, g), query, path, state);
    if (seg[2] === "members" && seg.length === 3 && method === "POST") {
      const user = Object.entries(state.users ?? {}).find(([u, v]) => v.id === Number(body.user_id) || u === body.username);
      if (!user) return NOT_FOUND("404 User Not Found");
      if (group.members?.[user[0]] !== undefined) return fail(409, "Member already exists");
      if (state.freeLimitReached) return fail(400, { base: [`cannot be added since you've reached your 5 member limit for ${g}`] });
      if (!lost) {
        (group.members ??= {})[user[0]] = Number(body.access_level);
        if (state.seatsFull) (group.awaiting ??= []).push(user[0]);
      }
      return ok(memberView(state, user[0], Number(body.access_level), state.seatsFull ? "awaiting" : "active"), 201);
    }
    if (seg[2] === "members" && seg.length === 4 && (method === "PUT" || method === "DELETE")) {
      const user = Object.entries(state.users ?? {}).find(([, v]) => v.id === Number(seg[3]));
      if (!user || group.members?.[user[0]] === undefined) return NOT_FOUND("404 Member Not Found");
      const demoted = method === "DELETE" || Number(body.access_level) < 50;
      if (demoted && lastOwnerOf(state, g, user[0])) return fail(403, "403 Forbidden");
      if (method === "DELETE") {
        if (!lost) delete group.members[user[0]];
        return ok(null, 204);
      }
      if (!lost) group.members[user[0]] = Number(body.access_level);
      return ok(memberView(state, user[0], group.members[user[0]]));
    }
    if (seg[2] === "invitations" && seg.length === 3 && method === "GET") return page(group.invitations ?? [], query, path, state);
    if (seg[2] === "invitations" && seg.length === 3 && method === "POST") {
      const email = String(body.email ?? "");
      if (state.inviteRefused) return ok({ status: "error", message: { [email]: state.inviteRefused } }, 201);
      if ((group.invitations ?? []).some((i) => i.invite_email === email)) return ok({ status: "error", message: { [email]: "Member already invited" } }, 201);
      const holder = Object.entries(state.users ?? {}).find(([, v]) => String(v.email ?? "").toLowerCase() === email.toLowerCase())?.[0] ?? null;
      if (holder && group.members?.[holder] !== undefined) return ok({ status: "error", message: { [email]: "Already a member" } }, 201);
      if (holder) {
        if (!lost) (group.members ??= {})[holder] = Number(body.access_level);
        return ok({ status: "success" }, 201);
      }
      if (!lost) (group.invitations ??= []).push({ invite_email: email, access_level: Number(body.access_level), created_at: at(state), user_name: null, created_by_name: login });
      return ok({ status: "success" }, 201);
    }
    if (seg[2] === "invitations" && seg.length === 4 && method === "DELETE") {
      const i = (group.invitations ?? []).findIndex((x) => x.invite_email === seg[3]);
      if (i < 0) return NOT_FOUND("404 Invitation Not Found");
      if (!lost) group.invitations.splice(i, 1);
      return ok(null, 204);
    }
  }
  if (seg[0] === "users" && seg.at(-1) === "projects" && seg.length === 3 && method === "GET") {
    const list = Object.entries(state.projects ?? {}).filter(([f]) => f.split("/").length === 2 && f.split("/")[0].toLowerCase() === seg[1].toLowerCase()).map(([f, p]) => projectView(f, p));
    return page(list, query, path, state);
  }
  if (path === "projects" && method === "POST") {
    const ns = body.namespace_id ? namespaceById(state, body.namespace_id) : namespaceOf(state, login);
    if (!ns) return NOT_FOUND("404 Namespace Not Found");
    const full = `${ns.full_path}/${body.path ?? body.name}`;
    if (projectOf(state, full)) return fail(400, { path: ["has already been taken"] });
    const made = newProject(state, { visibility: state.createsPublic ? "public" : body.visibility ?? "private", description: body.description ?? "", empty: !body.initialize_with_readme });
    if (!lost) {
      (state.projects ??= {})[full] = made;
      // A new project takes the path: the former one's redirect goes.
      if (state.redirects) delete state.redirects[full.toLowerCase()];
    }
    return ok(projectView(full, made), 201);
  }

  if (seg[0] !== "projects" || seg.length < 2) return NOT_FOUND(`404 Not Found: ${path}`);
  let found = projectOf(state, seg[1]);
  // A path a project left (renamed when its deletion was scheduled): a GET is followed to it, as
  // glab follows GitLab's redirect; any other method is refused.
  const movedTo = !found && !/^\d+$/.test(seg[1]) ? state.redirects?.[String(seg[1]).toLowerCase()] : null;
  if (movedTo && method !== "GET") return fail(405, "Non GET methods are not allowed for moved projects");
  if (movedTo) found = projectOf(state, movedTo);
  if (!found) return NOT_FOUND("404 Project Not Found");
  // A transfer GitLab makes in the background: it shows to a read by the project's number, once
  // the reads it waits for have gone by.
  if (found.p.transfer && method === "GET" && /^\d+$/.test(seg[1])) {
    if (found.p.transfer.after > 0) found.p.transfer.after -= 1;
    else if (!found.p.transfer.fails) {
      const moved = `${found.p.transfer.to}/${found.full.split("/").pop()}`;
      const { transfer, ...kept } = found.p;
      delete state.projects[found.full];
      state.projects[moved] = kept;
      found = { full: moved, p: kept };
    }
  }
  const { full, p } = found;
  const rest = seg.slice(2);
  const sub = rest.join("/");

  if (sub === "" && method === "GET") return ok(projectView(full, p));
  // A deletion, as GitLab.com makes it since its 18.0: scheduled, the project renamed and kept
  // read-only for 30 days. Only an Owner; a group above that is scheduled already takes it all.
  if (sub === "" && method === "DELETE") {
    if (levelOn(state, full, login) < LEVEL.owner) return fail(403, "403 Forbidden");
    if (state.groupScheduled) return ok({ message: "202 Accepted" }, 202);
    const schedule = () => {
      const renamed = `${full.split("/").slice(0, -1).join("/")}/${full.split("/").pop()}-deletion_scheduled-${p.id}`;
      p.marked_for_deletion_on = state.today ?? "2026-10-10";
      delete state.projects[full];
      state.projects[renamed] = p;
      (state.redirects ??= {})[full.toLowerCase()] = renamed;
    };
    // Another hand scheduled it between the module's read and its gesture.
    if (state.markedMeanwhile && !p.marked_for_deletion_on) {
      schedule();
      return fail(400, "Project has already been marked for deletion");
    }
    if (p.marked_for_deletion_on) return fail(400, "Project has already been marked for deletion");
    if (!lost) schedule();
    return ok({ message: "202 Accepted" }, 202);
  }
  if (sub === "archive" && method === "POST") {
    if (!lost) p.archived = true;
    return ok(projectView(full, p), 201);
  }
  if (sub === "transfer" && method === "PUT") {
    const ns = /^\d+$/.test(String(body.namespace)) ? namespaceById(state, body.namespace) : namespaceOf(state, body.namespace);
    if (!ns) return NOT_FOUND("404 Namespace Not Found");
    if (ns.full_path === full.split("/").slice(0, -1).join("/")) return fail(400, "Project is already in this namespace.");
    if (p.transfer) return fail(400, "A transfer is already in progress");
    if (!lost) p.transfer = { to: ns.full_path, after: state.transferAfter ?? 0, fails: Boolean(state.transferFails) };
    // GitLab answers with the project as it was: the move happens in the background.
    return ok(projectView(full, p));
  }

  // protected branches
  if (rest[0] === "protected_branches") {
    p.protected ??= {};
    if (rest.length === 2 && method === "GET") return p.protected[rest[1]] ? ok(protectionView(rest[1], p.protected[rest[1]])) : NOT_FOUND("404 Not found");
    if (rest.length === 1 && method === "POST") {
      if (p.protected[body.name]) return fail(409, `Protected branch '${body.name}' already exists`);
      if (!lost) p.protected[body.name] = { push: [{ id: nextId(state), access_level: Number(body.push_access_level ?? 40) }], merge: [{ id: nextId(state), access_level: Number(body.merge_access_level ?? 40) }], allow_force_push: Boolean(body.allow_force_push) };
      return ok(protectionView(body.name, p.protected[body.name] ?? { push: [], merge: [] }), 201);
    }
    if (rest.length === 2 && method === "PATCH") {
      const rule = p.protected[rest[1]];
      if (!rule) return NOT_FOUND("404 Not found");
      if (!lost) {
        const apply = (levels, changes) => {
          let out = [...levels];
          for (const c of changes ?? []) {
            if (c._destroy) out = out.filter((l) => l.id !== c.id);
            else if (c.id) out = out.map((l) => (l.id === c.id ? { ...l, access_level: c.access_level } : l));
            else out.push({ id: nextId(state), access_level: c.access_level });
          }
          return out;
        };
        rule.push = apply(rule.push, body.allowed_to_push);
        rule.merge = apply(rule.merge, body.allowed_to_merge);
        if ("allow_force_push" in body) rule.allow_force_push = Boolean(body.allow_force_push);
      }
      return ok(protectionView(rest[1], rule));
    }
  }

  // the dashboard's lists
  if (sub === "repository/branches" && method === "GET") {
    return page(Object.keys(p.branches).map((name) => ({ name, commit: { id: head(p, name) }, default: name === p.default_branch, protected: Boolean(p.protected?.[name]) })), query, path, state);
  }
  if (sub === "repository/commits" && method === "GET") {
    const ref = query.get("ref_name") ?? p.default_branch;
    // A branch GitLab does not know: the stand-in answers an empty list, the less helpful answer a
    // forge may give (the module reads the branch first).
    if (!p.branches[ref]) return ok([]);
    const list = [...p.branches[ref]].reverse().map((id, i) => ({ id, title: String(p.messages?.[id] ?? "Commit").split("\n")[0], message: p.messages?.[id] ?? "Commit", author_name: p.authors?.[id] ?? "Alice Martin", author_email: "alice@exemple.fr", authored_date: new Date(Date.UTC(2026, 9, 10, 8, 0, 0) - i * 60000).toISOString() }));
    return ok(list.slice(0, Math.min(Number(query.get("per_page") ?? 20), 100)));
  }

  // files, without a clone
  if (rest[0] === "repository" && rest[1] === "files" && rest.length === 3) {
    const name = rest[2];
    if (method === "GET") {
      if (!query.get("ref")) return fail(400, "400 Bad request - ref is missing");
      const files = filesAt(p, query.get("ref"));
      if (!files) return NOT_FOUND("404 Commit Not Found");
      const f = files[name];
      if (!f) return NOT_FOUND("404 File Not Found");
      return ok({ file_name: name.split("/").pop(), file_path: name, encoding: "base64", content: b64(f.content), ref: query.get("ref"), last_commit_id: f.commit, commit_id: f.commit, blob_id: `blob-${f.commit}` });
    }
    if (method === "POST" || method === "PUT") {
      if (!body.branch || !body.commit_message) return fail(400, "400 Bad request - branch, commit_message are missing");
      if (body.encoding !== "base64") return fail(400, "the stand-in takes base64 only");
      const files = p.files[body.branch] ?? {};
      if (method === "POST" && files[name]) return fail(400, "A file with this name already exists");
      if (method === "PUT" && !files[name]) return fail(400, "A file with this name doesn't exist");
      if (method === "PUT" && body.last_commit_id && files[name].commit !== body.last_commit_id) return fail(400, "You are attempting to update a file that has changed since you started editing it.");
      if (!lost) commitOn(state, full, p, body.branch, (fs, c) => (fs[name] = { content: unb64(body.content), commit: c }), body.commit_message);
      return ok({ file_path: name, branch: body.branch }, method === "POST" ? 201 : 200);
    }
    if (method === "DELETE") {
      if (!body.branch || !body.commit_message) return fail(400, "400 Bad request - branch, commit_message are missing");
      const files = p.files[body.branch] ?? {};
      if (!files[name]) return fail(400, "A file with this name doesn't exist");
      if (body.last_commit_id && files[name].commit !== body.last_commit_id) return fail(400, "You are attempting to delete a file that has been previously updated.");
      if (!lost) commitOn(state, full, p, body.branch, (fs) => delete fs[name], body.commit_message);
      return ok(null, 204);
    }
  }
  if (sub === "repository/commits" && method === "POST") {
    if (!body.branch || !body.commit_message || !Array.isArray(body.actions) || !body.actions.length) return fail(400, "400 Bad request - branch, commit_message, actions are missing");
    const files = p.files[body.branch] ?? {};
    for (const a of body.actions) {
      if (a.encoding !== "base64") return fail(400, "the stand-in takes base64 only");
      if (!["create", "update"].includes(a.action)) return fail(400, "the stand-in takes create and update only");
      if (a.action === "create" && files[a.file_path]) return fail(400, "A file with this name already exists");
      if (a.action === "update" && !files[a.file_path]) return fail(400, "A file with this name doesn't exist");
      if (a.action === "update" && a.last_commit_id && files[a.file_path].commit !== a.last_commit_id) return fail(400, "You are attempting to update a file that has changed since you started editing it.");
    }
    let commit = null;
    if (!lost) commit = commitOn(state, full, p, body.branch, (fs, c) => body.actions.forEach((a) => (fs[a.file_path] = { content: unb64(a.content), commit: c })), body.commit_message);
    return ok({ id: commit ?? sha(state), title: body.commit_message }, 201);
  }

  // branches and tags
  if (rest[0] === "repository" && rest[1] === "branches") {
    if (rest.length === 3 && method === "GET") return p.branches[rest[2]] ? ok({ name: rest[2], commit: { id: head(p, rest[2]) }, default: rest[2] === p.default_branch }) : NOT_FOUND("404 Branch Not Found");
    if (rest.length === 2 && method === "POST") {
      if (p.branches[body.branch]) return fail(400, "Branch already exists");
      const from = resolveRef(p, body.ref);
      if (!from) return fail(400, "Invalid reference name");
      if (!lost) {
        const list = from.branch ? p.branches[from.branch] : [];
        p.branches[body.branch] = list.slice(0, list.indexOf(from.commit) + 1);
        p.files[body.branch] = { ...(p.files[from.branch] ?? {}) };
        pushed(state, full, p, body.branch);
      }
      return ok({ name: body.branch, commit: { id: from.commit } }, 201);
    }
    if (rest.length === 3 && method === "DELETE") {
      if (!p.branches[rest[2]]) return NOT_FOUND("404 Branch Not Found");
      if (rest[2] === p.default_branch) return fail(400, "The default branch of a project cannot be deleted.");
      if (!lost) {
        delete p.branches[rest[2]];
        delete p.files[rest[2]];
      }
      return ok(null, 204);
    }
  }
  if (rest[0] === "repository" && rest[1] === "tags") {
    if (rest.length === 3 && method === "GET") return p.tags[rest[2]] ? ok({ name: rest[2], message: null, target: p.tags[rest[2]], commit: { id: p.tags[rest[2]] } }) : NOT_FOUND("404 Tag Not Found");
    if (rest.length === 2 && method === "POST") {
      if (p.tags[body.tag_name]) return fail(400, `Tag ${body.tag_name} already exists`);
      const target = resolveRef(p, body.ref);
      if (!target) return fail(400, "Target does not exist");
      if (!lost) p.tags[body.tag_name] = target.commit;
      return ok({ name: body.tag_name, message: null, target: target.commit, commit: { id: target.commit } }, 201);
    }
  }
  if (sub === "repository/compare" && method === "GET") {
    const from = resolveRef(p, query.get("from"));
    const to = resolveRef(p, query.get("to"));
    if (!from || !to) return NOT_FOUND("404 Ref Not Found");
    const reach = (r) => (r.branch ? p.branches[r.branch].slice(0, p.branches[r.branch].indexOf(r.commit) + 1) : [r.commit]);
    const base = new Set(reach(from));
    // compareTimeout: GitLab stopped computing the differences, and still lists every commit.
    return ok({ commits: reach(to).filter((c) => !base.has(c)).map((id) => ({ id })), diffs: [], compare_timeout: Boolean(state.compareTimeout), compare_same_ref: from.commit === to.commit });
  }

  // merge requests
  if (sub === "merge_requests" && method === "POST") {
    if (!p.branches[body.source_branch] || !p.branches[body.target_branch]) return fail(400, "Source branch or target branch does not exist");
    const open = p.merge_requests.find((m) => m.state === "opened" && m.source_branch === body.source_branch && m.target_branch === body.target_branch);
    if (open) return fail(409, `Another open merge request already exists for this source branch: !${open.iid}`);
    const iid = p.merge_requests.length + 1;
    const mr = { iid, id: nextId(state), project_id: p.id, source_project_id: p.id, target_project_id: p.id, source_branch: body.source_branch, target_branch: body.target_branch, title: body.title, description: body.description ?? "", state: "opened", merge_commit_sha: null, squash_commit_sha: null, checks: state.mergeChecks ?? 0, author: { username: login }, web_url: `https://gitlab.com/${full}/-/merge_requests/${iid}` };
    if (!lost) p.merge_requests.push(mr);
    return ok(mrView(p, mr), 201);
  }
  if (sub === "merge_requests" && method === "GET") {
    const list = p.merge_requests.filter((m) => (!query.get("state") || m.state === query.get("state")) && (!query.get("source_branch") || m.source_branch === query.get("source_branch")) && (!query.get("target_branch") || m.target_branch === query.get("target_branch"))).map((m) => mrView(p, m));
    return page(list, query, path, state);
  }
  if (rest[0] === "merge_requests" && rest.length === 2 && method === "GET") {
    const mr = p.merge_requests.find((m) => String(m.iid) === rest[1]);
    if (!mr) return NOT_FOUND("404 Not found");
    const view = mrView(p, mr);
    if (mr.checks > 0) mr.checks -= 1;
    return ok(view);
  }
  if (rest[0] === "merge_requests" && rest[2] === "merge" && method === "PUT") {
    const mr = p.merge_requests.find((m) => String(m.iid) === rest[1]);
    if (!mr) return NOT_FOUND("404 Not found");
    if (mr.state !== "opened") return fail(405, "405 Method Not Allowed");
    if (mr.checks > 0) return fail(422, "Branch cannot be merged");
    if (body.sha && body.sha !== head(p, mr.source_branch)) return fail(409, "SHA does not match HEAD of source branch");
    if (!lost) {
      const squash = body.squash ? sha(state) : null;
      const merge = sha(state);
      p.files[mr.target_branch] = { ...p.files[mr.target_branch], ...p.files[mr.source_branch] };
      p.branches[mr.target_branch].push(...(squash ? [squash] : []), merge);
      Object.assign(mr, { state: "merged", merge_commit_sha: merge, squash_commit_sha: squash });
      pushed(state, full, p, mr.target_branch);
    }
    return ok(mrView(p, mr));
  }

  // CI/CD variables: the whole API is a Maintainer's (admin_cicd_variables), whatever the variable.
  if (rest[0] === "variables" && levelOn(state, full, login) < LEVEL.maintainer) return fail(403, "403 Forbidden");
  if (sub === "variables" && method === "GET") return page(Object.entries(p.variables).map(([k, v]) => varView(k, v)), query, path, state);
  if (rest[0] === "variables" && rest.length === 2 && method === "GET") return p.variables[rest[1]] ? ok(varView(rest[1], p.variables[rest[1]])) : NOT_FOUND("404 Variable Not Found");
  if (sub === "variables" && method === "POST") {
    if (p.variables[body.key]) return fail(400, { key: [`(${body.key}) has already been taken`] });
    const refused = maskRefusal(body);
    if (refused) return fail(400, refused);
    if (!lost) {
      // `raw` is stored as it is sent: GitLab keeps false when it is left out.
      p.variables[body.key] = { value: String(body.value), masked: Boolean(body.masked || body.masked_and_hidden), hidden: Boolean(body.masked_and_hidden), protected: Boolean(body.protected), raw: body.raw === true, environment_scope: body.environment_scope ?? "*" };
      if (body.masked_and_hidden || body.masked) (p.secretValues ??= {})[body.key] = String(body.value);
    }
    return ok(varView(body.key, p.variables[body.key] ?? { value: body.value }), 201);
  }
  if (rest[0] === "variables" && rest.length === 2 && method === "PUT") {
    const v = p.variables[rest[1]];
    if (!v) return NOT_FOUND("404 Variable Not Found");
    if ("masked_and_hidden" in body || ("masked" in body && v.hidden)) return fail(400, { base: ["The visibility setting cannot be changed for masked and hidden variables."] });
    const refused = maskRefusal({ ...v, ...body, masked: v.masked });
    if (refused) return fail(400, refused);
    if (!lost) {
      if (body.value !== undefined) v.value = String(body.value);
      if (body.raw !== undefined) v.raw = body.raw === true;
      if (v.masked) (p.secretValues ??= {})[rest[1]] = v.value;
    }
    return ok(varView(rest[1], v));
  }
  if (rest[0] === "variables" && rest.length === 2 && method === "DELETE") {
    if (!p.variables[rest[1]]) return NOT_FOUND("404 Variable Not Found");
    if (!lost) {
      delete p.variables[rest[1]];
      if (p.secretValues) delete p.secretValues[rest[1]];
    }
    return ok(null, 204);
  }

  // members and invitations
  if ((sub === "members" || sub === "members/all") && method === "GET") {
    const list = Object.entries(p.members).map(([u, m]) => memberView(state, u, m.level, m.membership));
    if (sub === "members/all") {
      const seen = new Set(list.map((m) => m.username));
      const groups = full.split("/").slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join("/"));
      for (const g of groups) {
        for (const [u, level] of Object.entries(state.groups?.[g]?.members ?? {})) {
          if (seen.has(u)) continue;
          seen.add(u);
          list.push(memberView(state, u, level));
        }
      }
    }
    return page(list, query, path, state);
  }
  if (rest[0] === "members" && rest[1] === "all" && rest.length === 3 && method === "GET") {
    const user = Object.entries(state.users ?? {}).find(([, v]) => String(v.id) === rest[2]);
    const level = user ? levelOn(state, full, user[0]) : 0;
    return user && level > 0 ? ok(memberView(state, user[0], level)) : NOT_FOUND("404 Not found");
  }
  if (sub === "members" && method === "POST") {
    const user = Object.entries(state.users ?? {}).find(([, v]) => v.id === Number(body.user_id));
    if (!user) return NOT_FOUND("404 User Not Found");
    if (p.members[user[0]]) return fail(409, "Member already exists");
    if (state.freeLimitReached) return fail(400, `${user[0]} cannot be added since you've reached your 5 member limit for ${full.split("/")[0]}`);
    const membership = state.seatsFull ? "awaiting" : "active";
    if (!lost) p.members[user[0]] = { level: Number(body.access_level), membership };
    return ok(memberView(state, user[0], Number(body.access_level), membership), 201);
  }
  if (rest[0] === "members" && rest.length === 2 && (method === "PUT" || method === "DELETE")) {
    const user = Object.entries(state.users ?? {}).find(([, v]) => v.id === Number(rest[1]));
    if (!user || !p.members[user[0]]) return NOT_FOUND("404 Member Not Found");
    if (method === "DELETE") {
      if (!lost) delete p.members[user[0]];
      return ok(null, 204);
    }
    if (!lost) p.members[user[0]].level = Number(body.access_level);
    return ok(memberView(state, user[0], p.members[user[0]].level, p.members[user[0]].membership));
  }
  if (sub === "invitations" && method === "GET") return page(p.invitations, query, path, state);
  if (rest[0] === "invitations" && rest.length === 2 && method === "DELETE") {
    const i = p.invitations.findIndex((x) => x.invite_email === rest[1]);
    if (i < 0) return NOT_FOUND("404 Invitation Not Found");
    if (!lost) p.invitations.splice(i, 1);
    return ok(null, 204);
  }

  // pipelines and their jobs
  if (sub === "pipeline" && method === "POST") {
    if (Array.isArray(body.variables) && body.variables.length) return fail(400, { base: ["Insufficient permissions to set pipeline variables"] });
    const on = resolveRef(p, body.ref);
    if (!on?.branch) return fail(400, { base: ["Reference not found"] });
    if (!mayUpdateBranch(state, full, p, on.branch, login)) return fail(400, { base: [`You do not have sufficient permission to run a pipeline on '${body.ref}'. Please select a different branch or contact your administrator for assistance.`] });
    const files = p.files[on.branch] ?? {};
    const inputs = body.inputs && typeof body.inputs === "object" ? body.inputs : {};
    const unknown = Object.keys(inputs).filter((k) => !declaredInputs(files).includes(k));
    if (unknown.length) return fail(400, { base: [`Unknown input name provided: \`${unknown[0]}\``] });
    const automation = inputs.hv_automation;
    const text = automation ? files[`${FOLDER}/${automation}`]?.content : null;
    const jobs = text && rootIncludes(files) && p.variables[pausedName(automation)]?.value !== "1" ? jobsOf(text) : [];
    if (!jobs.length) return fail(400, { base: ["The resulting pipeline would have been empty. Review the rules configuration."] });
    // GitLab.com's refusal of a new account on its Free plan, as it answered on 2026-10-13.
    if (state.identityUnverified) return fail(400, { base: ["Identity verification is required in order to run CI jobs"] });
    const pl = lost ? { id: nextId(state), status: "created" } : newPipeline(state, full, p, { ref: on.branch, commit: on.commit, source: "api", inputs, jobs, text, name: pipelineName(files, automation) });
    // The read automation, played: what it finds at the host, sealed for the key the caller sent.
    const sent = (() => {
      try {
        return JSON.parse(Buffer.from(String(inputs.hv_inputs ?? ""), "base64").toString("utf8")) ?? {};
      } catch {
        return {};
      }
    })();
    if (transport && !lost && sent.recipient) {
      const data = sent.what === "address" ? { address: state.address ?? null } : state.pullData ?? { values: {}, unreadable: [] };
      const sealed = transport.seal(data, sent.recipient, "read-vars");
      for (const j of pl.jobs) j.files = { ...(j.files ?? {}), "hv-artifacts/sealed": sealed };
    }
    const view = pipelineView(pl);
    if (state.noPipelineId) delete view.id;
    return ok(view, 201);
  }
  if (sub === "pipelines" && method === "GET") {
    // ignoreShaFilter: a forge that hands the pipelines of other commits too.
    const list = p.pipelines.filter((x) => (state.ignoreShaFilter || !query.get("sha") || x.sha === query.get("sha")) && (!query.get("ref") || x.ref === query.get("ref")) && (!query.get("status") || x.status === query.get("status")) && (!query.get("name") || x.name === query.get("name")) && (!query.get("source") || x.source === query.get("source"))).sort((a, b) => b.id - a.id).map(pipelineView);
    return page(list, query, path, state);
  }
  if (rest[0] === "pipelines" && rest.length >= 2) {
    const pl = p.pipelines.find((x) => String(x.id) === rest[1]);
    if (!pl) return NOT_FOUND("404 Not found");
    if (rest.length === 2 && method === "GET") return ok(pipelineView(pl));
    if (rest[2] === "jobs" && method === "GET") return page(pl.jobs.map(({ trace, files, ...j }) => ({ ...j, artifacts: files ? [{ file_type: "archive", filename: "artifacts.zip" }] : [], pipeline: { id: pl.id, sha: pl.sha } })), query, path, state);
    if (rest[2] === "retry" && method === "POST") {
      if (!lost) {
        const status = state.runStatus ?? (state.conclusion ?? "success");
        sha(state);
        pl.status = status;
        pl.finished_at = status === "running" ? null : at(state);
        pl.jobs = pl.jobs.map((j) => (j.status === "success" ? j : { ...j, id: nextId(state), status, trace: state.trace ?? "", failure_reason: status === "failed" ? "script_failure" : null, finished_at: pl.finished_at }));
      }
      return ok(pipelineView(pl), 201);
    }
  }
  if (rest[0] === "jobs" && rest[2] === "trace" && method === "GET") {
    if (state.traceUnreadable) return fail(500, "500 Internal Server Error");
    const job = p.pipelines.flatMap((x) => x.jobs).find((j) => String(j.id) === rest[1]);
    return job ? answerOf(200, { text: state.timestamps ? stamped(job.trace ?? "", state.stampCut ?? 8192) : job.trace ?? "" }) : NOT_FOUND("404 Not found");
  }
  // One file of a job's artifacts, as it is (never the archive): 404 when the job has none by that path.
  if (rest[0] === "jobs" && rest[2] === "artifacts" && rest.length >= 4 && method === "GET") {
    const job = p.pipelines.flatMap((x) => x.jobs).find((j) => String(j.id) === rest[1]);
    const file = rest.slice(3).join("/");
    return job?.files?.[file] !== undefined ? answerOf(200, { text: job.files[file] }) : NOT_FOUND("404 Not Found");
  }

  // the repository's tree: the entries right under a path of a branch (404 when the path holds none)
  if (sub === "repository/tree" && method === "GET") {
    const on = resolveRef(p, query.get("ref") ?? "HEAD");
    if (!on?.branch) return NOT_FOUND("404 Tree Not Found");
    const under = String(query.get("path") ?? "").replace(/\/+$/, "");
    const prefix = under ? `${under}/` : "";
    const names = new Map();
    for (const f of Object.keys(p.files[on.branch] ?? {})) {
      if (!f.startsWith(prefix)) continue;
      const restOf = f.slice(prefix.length).split("/");
      names.set(restOf[0], restOf.length > 1 ? "tree" : "blob");
    }
    if (under && !names.size) return NOT_FOUND("404 Tree Not Found");
    return page([...names].sort().map(([name, type]) => ({ id: name, name, type, path: `${prefix}${name}`, mode: type === "tree" ? "040000" : "100644" })), query, path, state);
  }

  // GitLab's record of the deployments: oldest first unless `sort=desc`, an environment by its name
  if (sub === "deployments" && method === "GET") {
    const list = (p.deployments ?? []).filter((d) => !query.get("environment") || d.environment?.name === query.get("environment")).sort((a, b) => (query.get("sort") === "desc" ? b.id - a.id : a.id - b.id));
    return page(list, query, path, state);
  }

  // pipeline schedules: the list shows no inputs, one read on its own does (to its owner, a Maintainer)
  if (sub === "pipeline_schedules" && method === "GET") return page((p.schedules ?? []).map(({ inputs, ...s }) => s), query, path, state);
  if (rest[0] === "pipeline_schedules" && rest.length === 2 && method === "GET") {
    const s = (p.schedules ?? []).find((x) => String(x.id) === rest[1]);
    if (!s) return NOT_FOUND("404 Pipeline Schedule Not Found");
    const { inputs, ...seen } = s;
    return ok(s.owner?.username === login || levelOn(state, full, login) >= LEVEL.maintainer ? s : seen);
  }
  if (sub === "pipeline_schedules" && method === "POST") {
    if (levelOn(state, full, login) < LEVEL.developer) return fail(403, "403 Forbidden");
    const wrong = scheduleProblem(p, body, { full, login, state, creating: true });
    if (wrong) return wrong;
    if ((p.schedules ?? []).length >= (planOf(state, full) === "free" ? 10 : 50)) return fail(400, { base: [`Maximum number of ci pipeline schedules (${planOf(state, full) === "free" ? 10 : 50}) exceeded`] });
    const made = {
      id: nextId(state),
      description: String(body.description),
      ref: `refs/heads/${body.ref}`,
      cron: String(body.cron).trim(),
      cron_timezone: body.cron_timezone ?? "UTC",
      next_run_at: nextRunAt(state, full),
      active: body.active !== false,
      created_at: at(state),
      updated_at: at(state),
      owner: ownerView(state, login),
      inputs: Array.isArray(body.inputs) ? body.inputs.map((i) => ({ name: i.name, value: i.value })) : [],
    };
    if (!lost) (p.schedules ??= []).push(made);
    return ok(made, 201);
  }
  if (rest[0] === "pipeline_schedules" && rest.length === 2 && method === "PUT") {
    const sch = (p.schedules ?? []).find((x) => String(x.id) === rest[1]);
    if (!sch) return NOT_FOUND("404 Pipeline Schedule Not Found");
    if (sch.owner?.username !== login) return fail(403, "403 Forbidden");
    const wrong = scheduleProblem(p, { ...sch, ref: String(sch.ref).replace(/^refs\/heads\//, ""), ...body }, { full, login, state, creating: false });
    if (wrong) return wrong;
    if (!lost) {
      const timing = ["cron", "cron_timezone"].some((k) => k in body && body[k] !== sch[k]) || (body.active === true && !sch.active);
      for (const k of ["description", "cron", "cron_timezone", "active"]) if (k in body) sch[k] = k === "cron" ? String(body.cron).trim() : body[k];
      if ("ref" in body) sch.ref = `refs/heads/${body.ref}`;
      for (const i of Array.isArray(body.inputs) ? body.inputs : []) {
        const there = sch.inputs.find((x) => x.name === i.name);
        if (i.destroy) sch.inputs = sch.inputs.filter((x) => x.name !== i.name);
        else if (there) there.value = i.value;
        else sch.inputs.push({ name: i.name, value: i.value });
      }
      if (timing) sch.next_run_at = nextRunAt(state, full);
      sch.updated_at = at(state);
    }
    return ok(sch);
  }
  if (rest[0] === "pipeline_schedules" && rest[2] === "take_ownership" && method === "POST") {
    const sch = (p.schedules ?? []).find((x) => String(x.id) === rest[1]);
    if (!sch) return NOT_FOUND("404 Pipeline Schedule Not Found");
    if (sch.owner?.username === login) return ok(sch);
    if (levelOn(state, full, login) < LEVEL.maintainer) return fail(403, "403 Forbidden");
    if (!lost) sch.owner = ownerView(state, login);
    return ok(sch, 201);
  }
  if (rest[0] === "pipeline_schedules" && rest.length === 2 && method === "DELETE") {
    const i = (p.schedules ?? []).findIndex((x) => String(x.id) === rest[1]);
    if (i < 0) return NOT_FOUND("404 Pipeline Schedule Not Found");
    if (p.schedules[i].owner?.username !== login && levelOn(state, full, login) < LEVEL.maintainer) return fail(403, "403 Forbidden");
    if (!lost) p.schedules.splice(i, 1);
    return ok(null, 204);
  }
  // A schedule's runs: the oldest first unless `sort=desc`, as GitLab gives them.
  if (rest[0] === "pipeline_schedules" && rest[2] === "pipelines" && method === "GET") {
    if (!(p.schedules ?? []).some((x) => String(x.id) === rest[1])) return NOT_FOUND("404 Pipeline Schedule Not Found");
    const list = p.pipelines.filter((x) => String(x.pipeline_schedule_id) === rest[1]).sort((a, b) => (query.get("sort") === "desc" ? b.id - a.id : a.id - b.id)).map(pipelineView);
    return page(list, query, path, state);
  }

  return NOT_FOUND(`404 Not Found: ${method} ${path}`);
}

// ── the command line ─────────────────────────────────────────────────────────
/** The endpoint a call names (its first argument that is neither a flag nor a flag's value). */
function endpointOf(list) {
  const takes = new Set(["-X", "--method", "--input", "-H", "--header", "--hostname"]);
  return list.slice(1).find((a, i) => !a.startsWith("-") && !takes.has(list[i])) ?? "";
}

/** What glab prints of GitLab's answer: with -i, the status line and the headers first; the body
 *  on the standard output always; on an error status, its error line (the status said only when
 *  GitLab's message is a sentence), and code 1. A GraphQL answer that carries errors is one too,
 *  under its 200: glab says its first error, and ends with code 1. */
function printed({ status, body, graphqlError = false }, withHeaders) {
  const isText = body && typeof body === "object" && "text" in body;
  const text = status === 204 || body === null || body === undefined ? "" : isText ? body.text : `${JSON.stringify(body)}\n`;
  const type = isText ? "text/plain" : "application/json";
  const headers = withHeaders ? `HTTP/2.0 ${status} ${REASON[status] ?? ""}\nContent-Type: ${type}\r\nX-Request-Id: recette\r\n\r\n` : "";
  if (graphqlError) return { out: `${headers}${text}`, err: `glab: ${body?.errors?.[0]?.message ?? "GraphQL error"}\n`, code: 1 };
  if (status < 300) return { out: `${headers}${text}` };
  const message = body?.message;
  const line = typeof message === "string" ? `glab: ${message} (HTTP ${status})` : message && typeof message === "object" ? `glab: map[message:${goMap(message)}]` : `glab: HTTP ${status}`;
  return { out: `${headers}${text}`, err: `${line}\n`, code: 1 };
}
/** A JSON object the way Go's %+v prints it (what glab's error line shows for a validation). */
const goMap = (v) => (Array.isArray(v) ? `[${v.map(goMap).join(" ")}]` : v && typeof v === "object" ? `map[${Object.entries(v).map(([k, x]) => `${k}:${goMap(x)}`).join(" ")}]` : String(v));

function answer(state, stdin, token) {
  const login = token ? state.tokens?.[token] ?? null : state.me ?? null;
  const withHeaders = args.includes("-i") || args.includes("--include");
  if (args[0] !== "api") return { err: `fake-gitlab: unknown call ${args.join(" ")}\n`, code: 1 };
  if (token && !login) return printed(fail(401, "401 Unauthorized"), withHeaders);
  const flag = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  if (flag("--hostname") !== "gitlab.com") return { err: "fake-gitlab: every call names its host (--hostname gitlab.com), never the environment's\n", code: 1 };
  if (args.some((a) => /^(-f|-F|--field|--raw-field)$/.test(a))) return { err: "fake-gitlab: fields go in a body on the standard input (--input -)\n", code: 1 };
  const method = (flag("-X") ?? flag("--method") ?? "GET").toUpperCase();
  const path = endpointOf(args);
  let body = null;
  if (args.includes("--input")) {
    const headers = args.filter((a, i) => args[i - 1] === "-H" || args[i - 1] === "--header");
    if (!headers.some((h) => /^content-type:\s*application\/json$/i.test(h))) return printed(answerOf(415, { error: "The provided content-type '' is not supported." }), withHeaders);
    try {
      body = JSON.parse(stdin || "{}");
    } catch {
      return { err: "fake-gitlab: the body on the standard input is no JSON\n", code: 1 };
    }
  }
  return printed(route(state, method, path, body ?? {}, login), withHeaders);
}

/** The body as the journal keeps it: the value of a masked variable never written there, whether
 *  the body makes one (its flags) or changes one that is (an update names only the value). */
function journalled(state, stdin) {
  if (!stdin) return stdin ?? null;
  try {
    const b = JSON.parse(stdin);
    if (!b || typeof b !== "object" || !("value" in b)) return stdin;
    const seg = endpointOf(args).split("?")[0].split("/").map((s) => decodeURIComponent(s));
    const there = seg[0] === "projects" ? projectOf(state, seg[1] ?? "")?.p.variables?.[seg[3] ?? b.key] : null;
    if (b.masked || b.masked_and_hidden || b.hidden || there?.masked) return JSON.stringify({ ...b, value: "(valeur)" });
  } catch {
    // not JSON: kept as it came
  }
  return stdin;
}

if (!file) {
  process.stderr.write("FAKE_GITLAB_STATE is not set\n");
  process.exitCode = 2;
} else {
  const stdin = args.includes("--input") ? readFileSync(0, "utf8") : null;
  const token = process.env.GITLAB_TOKEN || null;
  // Calls made at the same time take turns on the state: a lock around each read-modify-write, the
  // state written whole and renamed into place, the call added at the end of its journal
  // (fake-state.mjs).
  const lock = `${file}.lock`;
  const since = Date.now();
  for (;;) {
    try {
      closeSync(openSync(lock, "wx"));
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      if (Date.now() - since > 10_000) rmSync(lock, { force: true });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  let reply;
  try {
    const state = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
    const size = settleJournal(file, state);
    const by = token ? state.tokens?.[token] ?? null : state.me ?? null;
    // What the call sent is journalled as the state stood before it answered: a variable masked
    // until this call keeps its value out of the journal, whatever the call does to it.
    const call = { args, stdin: journalled(state, stdin), token: token ? "(jeton)" : null, by };
    reply = answer(state, stdin, token);
    state._journalSize = appendCall(file, size, call);
    writeFileSync(`${file}.next`, JSON.stringify(state));
    renameSync(`${file}.next`, file);
  } finally {
    rmSync(lock, { force: true });
  }
  const { out = "", err = "", code = 0 } = reply;
  if (out) process.stdout.write(out);
  if (err) process.stderr.write(err);
  process.exitCode = code;
}
