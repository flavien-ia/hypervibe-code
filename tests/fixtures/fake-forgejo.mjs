// fake-forgejo.mjs - A stand-in for a Forgejo instance as the forge MODULE speaks to it (steps F1 and
// F2, scripts/forge/providers/forgejo/index.mjs): its REST API v1, through the module's access layer
// (http.mjs, HYPERVIBE_FORGEJO_STANDIN), in the recette's own process. No network.
//
// It answers as Forgejo does, on the points the module relies on (the descriptions of its API for
// v15, v16 and v17, and its code, read on 2026-11-07):
//   - a key in the `Authorization: token <key>` header; an unknown key: 401. A key written in the
//     address is refused here (400), and journalled: the module never sends one there;
//   - a JSON body comes with its type (415 otherwise, here: the module always says it);
//   - a list takes `page` and `limit` (50 at most);
//   - a file is read on a branch (the default one without `ref`), with its own sha (its blob's), and
//     replaced or removed only by whoever names that sha; a folder is read as the list of its
//     entries;
//   - a repository's secrets, variables and runners are its owner's (`reqOwner`): 403 below. A
//     secret's value never comes back; a variable's name is kept in capitals;
//   - a dispatch takes `return_run_info` and gives back the run's identifier; a run's jobs, their
//     logs and what it left behind answer from v16 only, a run started again from v17 only (404
//     before: no such route);
//   - a run waits ("waiting") while no runner can take it;
//   - a commit whose message says "[skip ci]" starts no automation;
//   - the branch of the default one says, for the account reading it, whether it may push or merge;
//   - an organisation's people are the members of its groups (its "teams"), the one whose right is
//     "owner" its Owners: an account is ADDED to a group, never invited by an address; the last
//     Owner is never removed;
//   - a repository moves to an organisation its doer owns at once, to another person's account once
//     that person accepts; it is deleted at once, by its owner, with a key that holds the scope of
//     its owner's kind (write:user, write:organization);
//   - a branch's protection lists who pushes and who merges (people and groups), set and read by an
//     administrator of the repository.
//
// State in the JSON file named by FAKE_FORGEJO_STATE (journal beside it, fixtures/fake-state.mjs):
//   version: "16.0.5"                    what /version says (its major gates the routes)
//   signinRequired: true                 the instance asks to be signed in for everything: 403 without a key, /version too
//   tokens: {key: login}                 who a key acts as
//   scopes: {key: ["write:user", ...]}   the scopes of a key (a key not listed holds every scope)
//   users: {login: {id, email?}}         the accounts the instance knows
//   orgs: {name: {id, owners: [login]}}  an organisation and its Owners (read as its group "Owners");
//                                        or {id, teams: [{id, name, permission, members}]}
//   repos: {"owner/name": {...}}         see repo() in the recette for what one keeps; a run's
//                                        `artifacts: [{id, name, files: {path: text}, expired?,
//                                        corrupt?}]` (corrupt: its archive comes back damaged)
//   runners: [{id, name, status}]        the runners every account sees (none, or all offline:
//                                        every run waits)
//   fail: {"METHOD /path-prefix": status}   that route answers this error (its path decoded)
//   pageFails: {"/path": page}           that page of that list answers 500
//   maxItems: 30                         the most a page holds, whatever `limit` asks (the instance's
//                                        MAX_RESPONSE_ITEMS, 50 unless its administrator lowered it)
//   lost: ["METHOD /path-prefix"]        accepted, never applied (what a read-back catches)
//   readable: false                      every GET answers 500
//   conclusion: "failure"                how the next runs end ("success" otherwise)
//   runStatus: "running"                 the next runs never end
//   log: "..."                           what the jobs of the next runs print
//   logUnreadable: true                  a job's log the instance will not give
//   noRunId: true                        a run started, its identifier not in the answer
//   ignoreShaFilter: true                the list of a commit's runs carries other commits' too
//   ignoreRunFilters: true               a list of runs ignores its status, event and file filters
//   ignoreArtifactFilter: true           a run's artifacts listed with other runs' and other names
//   noTotal: true                        a comparison that says no count
//   forcesPublic: true                   a repository created is public, whatever was asked
//   storedZip: true                      an artifact's archive stores its files without compressing

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { crc32, deflateRawSync } from "node:zlib";
import { appendCall, settleJournal } from "./fake-state.mjs";

const file = () => process.env.FAKE_FORGEJO_STATE;
const PREFIX = "/api/v1";
const DONE = new Set(["success", "failure", "cancelled", "skipped"]);
const SKIPS = ["[skip ci]", "[ci skip]", "[no ci]", "[skip actions]", "[actions skip]"];
const FOLDER = ".forgejo/workflows";

const json = (status, body) => ({ status, body: body === undefined ? "" : JSON.stringify(body) });
const fail = (status, message) => json(status, { message });
const empty = (status = 204) => ({ status, body: "" });
const sha = (s) => (s.seq = (s.seq ?? 0) + 1).toString(16).padStart(40, "0");
const nextId = (s) => (s.ids = (s.ids ?? 1000) + 1);
const at = (s) => new Date(Date.UTC(2026, 10, 7, 8, 0, 0) + (s.seq ?? 0) * 1000).toISOString();
const major = (s) => Number(/^(\d+)/.exec(String(s.version ?? "16.0.0"))?.[1] ?? 16);
const b64 = (t) => Buffer.from(String(t), "utf8").toString("base64");
const unb64 = (t) => Buffer.from(String(t ?? ""), "base64").toString("utf8");
const blob = (path, content) => `b${Buffer.from(`${path}:${content}`).toString("hex").slice(0, 38).padEnd(39, "0")}`;
const low = (x) => String(x ?? "").toLowerCase();

// ── organisations and their groups ──────────────────────────────────────────
/** An organisation's groups, its Owners first: `owners` (the short form) becomes the group. */
function settleOrgs(s) {
  for (const org of Object.values(s.orgs ?? {})) {
    if (!org.teams) org.teams = [{ id: org.id * 100 + 1, name: "Owners", permission: "owner", members: [...(org.owners ?? [])] }];
    delete org.owners;
  }
}
const ownersOf = (s, name) => s.orgs?.[name]?.teams?.find((t) => t.permission === "owner")?.members ?? [];
const membersOf = (s, name) => [...new Set((s.orgs?.[name]?.teams ?? []).flatMap((t) => t.members))];
const teamById = (s, id) => {
  for (const [org, o] of Object.entries(s.orgs ?? {})) {
    const t = o.teams.find((x) => x.id === Number(id));
    if (t) return { org, team: t };
  }
  return null;
};
const teamView = (org, t) => ({ id: t.id, name: t.name, permission: t.permission, includes_all_repositories: Boolean(t.includes_all_repositories), units: t.units ?? [], organization: { name: org } });

/** The right an account holds on a repository: owner, admin, write, read, or null. */
function rightOf(s, full, login) {
  const r = s.repos[full];
  if (!r || !login) return r && !r.private ? "read" : null;
  const owner = full.split("/")[0];
  if (owner === login || ownersOf(s, owner).includes(login)) return "owner";
  return r.collaborators?.[login] ?? (r.private ? null : "read");
}
const RANK = { read: 1, write: 2, admin: 3, owner: 4 };
const atLeast = (right, need) => (RANK[right] ?? 0) >= RANK[need];

/** Whether a branch's protection lets an account push (or merge): named, or in a group it names. */
function allowed(s, full, guard, kind, login) {
  if ((guard[kind] ?? []).includes(login)) return true;
  const org = full.split("/")[0];
  return (guard[`${kind}Teams`] ?? []).some((name) => (s.orgs?.[org]?.teams ?? []).some((t) => t.name === name && t.members.includes(login)));
}
const protectionView = (b, g) => ({
  rule_name: b,
  branch_name: b,
  enable_push: true,
  enable_push_whitelist: g.enablePush !== false,
  push_whitelist_usernames: g.push ?? [],
  push_whitelist_teams: g.pushTeams ?? [],
  enable_merge_whitelist: g.enableMerge !== false,
  merge_whitelist_usernames: g.merge ?? [],
  merge_whitelist_teams: g.mergeTeams ?? [],
  required_approvals: g.approvals ?? 0,
});

function view(s, full) {
  const r = s.repos[full];
  return {
    id: r.id,
    full_name: full,
    name: full.split("/")[1],
    owner: { login: full.split("/")[0] },
    private: Boolean(r.private),
    archived: Boolean(r.archived),
    description: r.description ?? "",
    default_branch: r.default_branch,
    empty: Object.keys(r.branches).length === 0,
    html_url: `https://forge.recette/${full}`,
    clone_url: `https://forge.recette/${full}.git`,
    ssh_url: `git@forge.recette:${full}.git`,
    ...(r.transfer ? { repo_transfer: { doer: { login: r.transfer.by }, recipient: { login: r.transfer.to }, teams: [] } } : {}),
  };
}

const head = (r, b) => r.branches[b]?.at(-1) ?? null;

/** A commit on a branch, and what it starts (a push run of the automation that takes it). */
function commit(s, full, branch, message, by, change) {
  const r = s.repos[full];
  r.files[branch] ??= {};
  change(r.files[branch]);
  const id = sha(s);
  (r.branches[branch] ??= []).push(id);
  r.messages = { ...(r.messages ?? {}), [id]: message };
  if (SKIPS.some((w) => String(message).toLowerCase().includes(w))) return id;
  const wf = branch === r.default_branch ? "deploy.yml" : "preview.yml";
  if (r.files[branch][`${FOLDER}/${wf}`]) startRun(s, full, wf, branch, id, "push", by);
  return id;
}

function startRun(s, full, wf, ref, commitSha, event, by) {
  const r = s.repos[full];
  const id = nextId(s);
  const online = (s.runners ?? []).some((x) => x.status !== "offline");
  const paused = r.variables?.[`HV_PAUSED_${wf.replace(/\.ya?ml$/i, "").toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`] === "1";
  const status = paused ? "skipped" : !online ? "waiting" : s.runStatus ?? s.conclusion ?? "success";
  const run = { id, index_in_repo: (r.runs?.length ?? 0) + 1, workflow_id: wf, commit_sha: commitSha, prettyref: ref, event, status, html_url: `https://forge.recette/${full}/actions/runs/${id}`, trigger_user: { login: by }, started: at(s), stopped: DONE.has(status) ? at(s) : null, jobs: [{ id: nextId(s), name: wf.replace(/\.ya?ml$/, ""), status, attempt: 1, log: s.log ?? "" }] };
  (r.runs ??= []).push(run);
  return run;
}

const runView = (run) => { const { jobs, artifacts, inputs, ...rest } = run; return rest; };

function page(s, path, list, query) {
  const limit = Math.min(Number(query.get("limit") ?? 50) || 50, s.maxItems ?? 50);
  const n = Number(query.get("page") ?? 1) || 1;
  if (s.pageFails?.[path] === n) return fail(500, "page failed");
  return json(200, list.slice((n - 1) * limit, n * limit));
}

/** An archive of an artifact's files, as Forgejo serves it (zip, deflated unless `stored`). */
function zipOf(files, stored = false) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(String(content), "utf8");
    const packed = stored ? data : deflateRawSync(data);
    const method = stored ? 0 : 8;
    const n = Buffer.from(name, "utf8");
    const crc = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, packed);
    centrals.push(central, n);
    offset += local.length + n.length + packed.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

/** The scope a key needs to delete a repository of that owner's kind (tokenRequiresRepoOwnerScope). */
const deleteScope = (s, owner) => (s.orgs?.[owner] ? "write:organization" : "write:user");

function route(s, method, path, query, body, login, key) {
  const m = (re) => re.exec(path);
  let x;
  if (method === "GET" && path === "/user") return json(200, { login, id: s.users?.[login]?.id ?? 1 });
  if (method === "GET" && path === "/user/actions/runners") return page(s, path, s.runners ?? [], query);
  if (method === "GET" && path === "/user/orgs") return page(s, path, Object.keys(s.orgs ?? {}).filter((o) => membersOf(s, o).includes(login)).map((o) => ({ id: s.orgs[o].id, name: o, username: o })), query);
  if ((x = m(/^\/users\/([^/]+)\/orgs\/([^/]+)\/permissions$/)) && method === "GET") {
    if (!s.users?.[x[1]] || !s.orgs?.[x[2]]) return fail(404, "not found");
    const owns = ownersOf(s, x[2]).includes(x[1]);
    const member = membersOf(s, x[2]).includes(x[1]);
    return json(200, { is_owner: owns, is_admin: owns, can_write: owns, can_read: member, can_create_repository: owns });
  }
  if ((x = m(/^\/orgs\/([^/]+)\/actions\/runners$/)) && method === "GET") {
    if (!ownersOf(s, x[1]).includes(login)) return fail(403, "user should be an owner of the organization");
    return page(s, path, s.runners ?? [], query);
  }
  if ((x = m(/^\/orgs\/([^/]+)$/)) && method === "GET") return s.orgs?.[x[1]] ? json(200, { id: s.orgs[x[1]].id, name: x[1] }) : fail(404, "org not found");
  // an organisation's people: the members of its groups
  if ((x = m(/^\/orgs\/([^/]+)\/(members|teams)(?:\/([^/]+))?$/))) {
    const org = x[1];
    if (!s.orgs?.[org]) return fail(404, "org not found");
    if (!membersOf(s, org).includes(login)) return fail(403, "user should be a member of the organization");
    if (x[2] === "members" && !x[3] && method === "GET") return page(s, path, membersOf(s, org).map((l) => ({ login: l, id: s.users?.[l]?.id ?? 0, email: s.users?.[l]?.email ?? "" })), query);
    if (x[2] === "members" && x[3] && method === "DELETE") {
      if (!ownersOf(s, org).includes(login)) return fail(403, "user should be an owner of the organization");
      const who = x[3];
      if (ownersOf(s, org).length === 1 && ownersOf(s, org).includes(who)) return fail(422, "user is the last member of the owner team");
      for (const t of s.orgs[org].teams) t.members = t.members.filter((l) => l !== who);
      return empty();
    }
    if (x[2] === "teams" && !x[3] && method === "GET") return page(s, path, s.orgs[org].teams.map((t) => teamView(org, t)), query);
    if (x[2] === "teams" && !x[3] && method === "POST") {
      if (!ownersOf(s, org).includes(login)) return fail(403, "user should be an owner of the organization");
      if (!body.name || !["read", "write", "admin"].includes(body.permission ?? "read")) return fail(422, "invalid team");
      if (s.orgs[org].teams.some((t) => low(t.name) === low(body.name))) return fail(422, "team already exists");
      const t = { id: nextId(s), name: body.name, permission: body.permission ?? "read", includes_all_repositories: Boolean(body.includes_all_repositories), units: body.units ?? [], members: [] };
      s.orgs[org].teams.push(t);
      return json(201, teamView(org, t));
    }
  }
  if ((x = m(/^\/teams\/(\d+)\/members(?:\/([^/]+))?$/))) {
    const found = teamById(s, x[1]);
    if (!found) return fail(404, "team not found");
    const { org, team } = found;
    if (!team.members.includes(login) && !ownersOf(s, org).includes(login)) return fail(403, "user should be a member of the team");
    if (!x[2] && method === "GET") return page(s, path, team.members.map((l) => ({ login: l, id: s.users?.[l]?.id ?? 0 })), query);
    const who = x[2];
    if (method === "GET") return team.members.includes(who) ? json(200, { login: who }) : fail(404, "not a member");
    if (!ownersOf(s, org).includes(login)) return fail(403, "user should be an owner of the organization");
    if (!s.users?.[who]) return fail(404, "user does not exist");
    if (method === "PUT") { if (!team.members.includes(who)) team.members.push(who); return empty(); }
    if (method === "DELETE") {
      if (team.permission === "owner" && team.members.length === 1 && team.members.includes(who)) return fail(409, "user is the last member of the owner team");
      team.members = team.members.filter((l) => l !== who);
      return empty();
    }
  }
  if ((x = m(/^\/(orgs|users)\/([^/]+)\/repos$/)) && method === "GET") {
    if (x[1] === "orgs" ? !s.orgs?.[x[2]] : !s.users?.[x[2]]) return fail(404, "owner not found");
    const list = Object.keys(s.repos).filter((f) => f.split("/")[0] === x[2] && rightOf(s, f, login)).map((f) => view(s, f));
    return page(s, path, list, query);
  }
  if (((x = m(/^\/orgs\/([^/]+)\/repos$/)) || (x = m(/^\/user\/repos$/))) && method === "POST") {
    const owner = x[1] ?? login;
    if (x[1] && !ownersOf(s, owner).includes(login)) return fail(403, "not an owner of the organization");
    const full = `${owner}/${body.name}`;
    if (s.repos[full]) return fail(409, "The repository with the same name already exists.");
    const main = "principale";
    s.repos[full] = { id: nextId(s), private: s.forcesPublic ? false : Boolean(body.private), description: body.description ?? "", archived: false, default_branch: main, branches: {}, files: {}, tags: {}, secrets: {}, variables: {}, collaborators: {}, protected: {}, pulls: [], runs: [] };
    if (body.auto_init) commit(s, full, main, "Initial commit", login, (f) => { f["README.md"] = { content: `# ${body.name}\n` }; });
    return json(201, view(s, full));
  }
  if (!(x = m(/^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/))) return fail(404, "route not found");
  const full = `${decodeURIComponent(x[1])}/${decodeURIComponent(x[2])}`;
  const rest = x[3] ?? "";
  const r = s.repos[full];
  const right = rightOf(s, full, login);
  if (!r || !right) return fail(404, "repository not found");
  const write = () => atLeast(right, "write") && !r.archived;
  const owner = () => right === "owner";
  const admin = () => atLeast(right, "admin");
  let y;
  const g = (re) => (y = re.exec(rest));

  if (rest === "") {
    if (method === "GET") return json(200, view(s, full));
    if (method === "PATCH") {
      if (!admin()) return fail(403, "forbidden");
      if (body.archived !== undefined) r.archived = Boolean(body.archived);
      return json(200, view(s, full));
    }
    if (method === "DELETE") {
      const need = deleteScope(s, full.split("/")[0]);
      const held = s.scopes?.[key];
      if (held && !held.includes(need)) return fail(403, `token does not have at least one of required scope(s), required=[${need}]`);
      if (!owner()) return fail(403, "user should be the owner of the repo");
      delete s.repos[full];
      return empty();
    }
  }
  // the transfer of a repository to another owner
  if (rest === "/transfer" && method === "POST") {
    if (!owner()) return fail(403, "user should be the owner of the repo");
    const to = body.new_owner;
    const isOrg = Boolean(s.orgs?.[to]);
    if (!isOrg && !s.users?.[to]) return fail(404, "new owner does not exist");
    const next = `${to}/${full.split("/")[1]}`;
    if (s.repos[next]) return fail(422, "repository already exists at the new owner");
    if ((isOrg && ownersOf(s, to).includes(login)) || to === login) {
      s.repos[next] = r;
      delete s.repos[full];
      delete r.transfer;
      return json(202, view(s, next));
    }
    r.transfer = { to, by: login };
    return json(202, view(s, full));
  }
  if (g(/^\/transfer\/(accept|reject)$/) && method === "POST") {
    if (!r.transfer || r.transfer.to !== login) return fail(403, "no transfer to accept");
    const to = r.transfer.to;
    delete r.transfer;
    if (y[1] === "reject") return json(200, view(s, full));
    const next = `${to}/${full.split("/")[1]}`;
    s.repos[next] = r;
    delete s.repos[full];
    return json(202, view(s, next));
  }
  // files
  if (g(/^\/contents\/(.+)$/)) {
    const p = y[1].split("/").map(decodeURIComponent).join("/");
    if (method === "GET") {
      const ref = query.get("ref") ?? r.default_branch;
      const branchName = r.branches[ref] ? ref : Object.keys(r.branches).find((b) => r.branches[b].includes(ref));
      const files = branchName ? r.files[branchName] ?? {} : {};
      const f = files[p];
      if (!f) {
        const inside = Object.keys(files).filter((k) => k.startsWith(`${p}/`));
        if (!inside.length) return fail(404, "file not found");
        const entries = new Map();
        for (const k of inside) {
          const name = k.slice(p.length + 1).split("/")[0];
          const isFile = !k.slice(p.length + 1).includes("/");
          entries.set(name, { name, path: `${p}/${name}`, type: isFile ? "file" : "dir", sha: isFile ? blob(k, files[k].content) : null });
        }
        return json(200, [...entries.values()]);
      }
      return json(200, { type: "file", name: p.split("/").pop(), path: p, content: b64(f.content), encoding: "base64", sha: blob(p, f.content) });
    }
    const on = body.branch ?? r.default_branch;
    if (!write()) return fail(403, "user should have a permission to write to this branch");
    const guard = r.protected?.[on];
    if (guard && !allowed(s, full, guard, "push", login)) return fail(403, "branch is protected");
    if (!r.branches[on]) return fail(404, "branch not found");
    const there = r.files[on]?.[p];
    if (method === "POST") {
      if (there) return fail(422, "repository file already exists");
      commit(s, full, on, body.message, login, (f) => { f[p] = { content: unb64(body.content) }; });
      return json(201, { content: { sha: blob(p, unb64(body.content)) } });
    }
    if (method === "PUT" || method === "DELETE") {
      if (!there) return fail(404, "file not found");
      if (body.sha !== blob(p, there.content)) return fail(409, "sha does not match");
      commit(s, full, on, body.message, login, (f) => { if (method === "PUT") f[p] = { content: unb64(body.content) }; else delete f[p]; });
      return json(200, {});
    }
  }
  // branches
  if (rest === "/branches" && method === "GET") return page(s, `/repos/${full}/branches`, Object.keys(r.branches).map((b) => ({ name: b, commit: { id: head(r, b) } })), query);
  if (rest === "/branches" && method === "POST") {
    if (!write()) return fail(403, "forbidden");
    if (r.branches[body.new_branch_name]) return fail(409, "branch exists");
    const from = body.old_branch_name ?? r.default_branch;
    if (!r.branches[from]) return fail(404, "The old branch does not exist.");
    r.branches[body.new_branch_name] = [...r.branches[from]];
    r.files[body.new_branch_name] = JSON.parse(JSON.stringify(r.files[from] ?? {}));
    return json(201, { name: body.new_branch_name, commit: { id: head(r, from) } });
  }
  if (g(/^\/branches\/(.+)$/)) {
    const b = y[1].split("/").map(decodeURIComponent).join("/");
    if (!r.branches[b]) return fail(404, "branch not found");
    if (method === "GET") {
      const guard = r.protected?.[b];
      const pushes = write() && (!guard || allowed(s, full, guard, "push", login));
      const merges = write() && (!guard || allowed(s, full, guard, "merge", login));
      return json(200, { name: b, commit: { id: head(r, b) }, protected: Boolean(guard), user_can_push: pushes, user_can_merge: merges });
    }
    if (method === "DELETE") {
      if (!write()) return fail(403, "forbidden");
      delete r.branches[b];
      delete r.files[b];
      return empty();
    }
  }
  // the protection of a branch: an administrator's
  if (g(/^\/branch_protections(?:\/(.+))?$/)) {
    if (!admin()) return fail(403, "user should be an administrator of the repo");
    const b = y[1] ? y[1].split("/").map(decodeURIComponent).join("/") : null;
    r.protected ??= {};
    if (!b && method === "GET") return json(200, Object.entries(r.protected).map(([n, gd]) => protectionView(n, gd)));
    const setFrom = (gd, o) => {
      if (o.enable_push_whitelist !== undefined) gd.enablePush = Boolean(o.enable_push_whitelist);
      if (o.enable_merge_whitelist !== undefined) gd.enableMerge = Boolean(o.enable_merge_whitelist);
      if (o.push_whitelist_usernames) gd.push = [...o.push_whitelist_usernames];
      if (o.push_whitelist_teams) gd.pushTeams = [...o.push_whitelist_teams];
      if (o.merge_whitelist_usernames) gd.merge = [...o.merge_whitelist_usernames];
      if (o.merge_whitelist_teams) gd.mergeTeams = [...o.merge_whitelist_teams];
      if (o.required_approvals !== undefined) gd.approvals = o.required_approvals;
      return gd;
    };
    if (!b && method === "POST") {
      if (r.archived) return fail(423, "repo is archived");
      const name = body.rule_name ?? body.branch_name;
      if (r.protected[name]) return fail(403, "Branch protection already exist");
      r.protected[name] = setFrom({}, body);
      return json(201, protectionView(name, r.protected[name]));
    }
    if (b && method === "GET") return r.protected[b] ? json(200, protectionView(b, r.protected[b])) : fail(404, "branch protection not found");
    if (b && method === "PATCH") {
      if (!r.protected[b]) return fail(404, "branch protection not found");
      setFrom(r.protected[b], body);
      return json(200, protectionView(b, r.protected[b]));
    }
  }
  if (g(/^\/compare\/(.+)\.\.\.(.+)$/) && method === "GET") {
    const [from, to] = [y[1], y[2]].map((v) => v.split("/").map(decodeURIComponent).join("/"));
    if (!r.branches[from] || !r.branches[to]) return fail(404, "ref not found");
    const base = new Set(r.branches[from]);
    const commits = r.branches[to].filter((c) => !base.has(c)).map((c) => ({ sha: c }));
    return json(200, s.noTotal ? { commits } : { total_commits: commits.length, commits });
  }
  if (rest === "/tags" && method === "POST") {
    if (!write()) return fail(403, "forbidden");
    r.tags[body.tag_name] = body.target;
    return json(201, { name: body.tag_name, commit: { sha: body.target } });
  }
  if (g(/^\/tags\/(.+)$/) && method === "GET") {
    const t = decodeURIComponent(y[1]);
    return r.tags[t] ? json(200, { name: t, commit: { sha: r.tags[t] } }) : fail(404, "tag not found");
  }
  if (rest === "/commits" && method === "GET") {
    const b = query.get("sha");
    if (!r.branches[b]) return fail(404, "ref not found");
    const list = [...r.branches[b]].reverse().map((c) => ({ sha: c, author: s.commitLogins?.[c] ? { login: s.commitLogins[c] } : null, commit: { message: r.messages?.[c] ?? "", author: { name: "Personne", date: at(s) } } }));
    return page(s, `/repos/${full}/commits`, list, query);
  }
  // pull requests
  const pullView = (p) => ({ number: p.number, html_url: `https://forge.recette/${full}/pulls/${p.number}`, state: p.state, merged: Boolean(p.merged), merge_commit_sha: p.merge_commit_sha ?? null, title: p.title, user: { login: p.by }, head: { ref: p.head, sha: head(r, p.head), repo_id: p.fork ? 9 : r.id }, base: { ref: p.base, repo_id: r.id } });
  if (rest === "/pulls" && method === "POST") {
    if (!write()) return fail(403, "forbidden");
    if (!r.branches[body.head] || !r.branches[body.base]) return fail(404, "branch not found");
    const p = { number: (r.pulls.length ?? 0) + 1, head: body.head, base: body.base, title: body.title, by: login, state: "open" };
    r.pulls.push(p);
    return json(201, pullView(p));
  }
  if (rest === "/pulls" && method === "GET") {
    const state = query.get("state") ?? "open";
    return page(s, `/repos/${full}/pulls`, r.pulls.filter((p) => (state === "all" || p.state === state) && (!query.get("base") || p.base === query.get("base"))).map(pullView), query);
  }
  if (g(/^\/pulls\/(\d+)(\/merge)?$/)) {
    const p = r.pulls.find((v) => v.number === Number(y[1]));
    if (!p) return fail(404, "pull request not found");
    if (!y[2] && method === "GET") return json(200, pullView(p));
    if (y[2] && method === "POST") {
      const guard = r.protected?.[p.base];
      if (!write() || (guard && !allowed(s, full, guard, "merge", login))) return fail(405, "not allowed to merge");
      if (body.head_commit_id && body.head_commit_id !== head(r, p.head)) return fail(409, "head out of date");
      const files = r.files[p.head];
      const id = commit(s, full, p.base, `${p.title} (#${p.number})`, login, (f) => Object.assign(f, JSON.parse(JSON.stringify(files ?? {}))));
      Object.assign(p, { state: "closed", merged: true, merge_commit_sha: id });
      return json(200);
    }
  }
  // secrets and variables: the owner's
  if (g(/^\/actions\/(secrets|variables)(?:\/([^/]+))?$/)) {
    if (!owner()) return fail(403, "user should be the owner of the repo");
    const name = y[2] ? decodeURIComponent(y[2]).toUpperCase() : null;
    if (y[1] === "secrets") {
      if (!name && method === "GET") return page(s, `/repos/${full}/actions/secrets`, Object.keys(r.secrets).map((n) => ({ name: n, created_at: at(s) })), query);
      if (method === "PUT") { const fresh = !(name in r.secrets); r.secrets[name] = body.data; return empty(fresh ? 201 : 204); }
      if (method === "DELETE") { if (!(name in r.secrets)) return fail(404, "secret not found"); delete r.secrets[name]; return empty(); }
    } else {
      if (!name && method === "GET") return page(s, `/repos/${full}/actions/variables`, Object.entries(r.variables).map(([n, v]) => ({ name: n, data: v })), query);
      if (method === "GET") return name in r.variables ? json(200, { name, data: r.variables[name], repo_id: r.id }) : fail(404, "variable not found");
      if (method === "POST") { if (name in r.variables) return fail(409, `variable name ${name} already exists`); r.variables[name] = body.value; return empty(201); }
      if (method === "PUT") { if (!(name in r.variables)) return fail(404, "variable not found"); r.variables[name] = body.value; return empty(); }
      if (method === "DELETE") { if (!(name in r.variables)) return fail(404, "variable not found"); delete r.variables[name]; return empty(); }
    }
  }
  // collaborators
  if (rest === "/collaborators" && method === "GET") return page(s, `/repos/${full}/collaborators`, Object.keys(r.collaborators).map((l) => ({ login: l })), query);
  if (g(/^\/collaborators\/([^/]+)(\/permission)?$/)) {
    const who = decodeURIComponent(y[1]);
    if (y[2] && method === "GET") return s.users?.[who] ? json(200, { permission: rightOf(s, full, who) ?? "none", role_name: rightOf(s, full, who) ?? "none" }) : fail(404, "user not found");
    if (method === "GET") return r.collaborators[who] ? empty() : fail(404, "not a collaborator");
    if (!admin()) return fail(403, "forbidden");
    if (method === "PUT") { if (!s.users?.[who]) return fail(422, "user does not exist"); r.collaborators[who] = body.permission ?? "write"; return empty(); }
    if (method === "DELETE") { delete r.collaborators[who]; return empty(); }
  }
  // automations
  if (g(/^\/actions\/workflows\/([^/]+)\/dispatches$/) && method === "POST") {
    if (!write()) return fail(403, "forbidden");
    const wf = decodeURIComponent(y[1]);
    const ref = body.ref;
    const text = r.files[ref]?.[`${FOLDER}/${wf}`]?.content;
    if (!text) return fail(404, "workflow not found");
    if (!/workflow_dispatch/.test(text)) return fail(400, "workflow does not take workflow_dispatch");
    const run = startRun(s, full, wf, ref, head(r, ref), "workflow_dispatch", login);
    run.inputs = body.inputs ?? {};
    if (!body.return_run_info) return empty();
    return json(201, s.noRunId ? { jobs: [] } : { id: run.id, run_number: run.index_in_repo, jobs: run.jobs.map((j) => j.name) });
  }
  if (rest === "/actions/runs" && method === "GET") {
    let list = [...(r.runs ?? [])].reverse();
    if (!s.ignoreShaFilter && query.get("head_sha")) list = list.filter((v) => v.commit_sha === query.get("head_sha"));
    if (!s.ignoreShaFilter && !s.ignoreRunFilters && query.get("workflow_id")) list = list.filter((v) => v.workflow_id === query.get("workflow_id"));
    const statuses = query.getAll("status");
    if (!s.ignoreRunFilters && statuses.length) list = list.filter((v) => statuses.includes(v.status));
    const events = query.getAll("event");
    if (!s.ignoreRunFilters && events.length) list = list.filter((v) => events.includes(v.event));
    const limit = Math.min(Number(query.get("limit") ?? 50) || 50, s.maxItems ?? 50);
    const n = Number(query.get("page") ?? 1) || 1;
    if (s.pageFails?.[`/repos/${full}/actions/runs`] === n) return fail(500, "page failed");
    return json(200, { total_count: list.length, workflow_runs: list.slice((n - 1) * limit, n * limit).map(runView) });
  }
  if (g(/^\/actions\/runs\/(\d+)(\/jobs|\/rerun|\/artifacts)?$/)) {
    const run = (r.runs ?? []).find((v) => v.id === Number(y[1]));
    if ((y[2] === "/jobs" || y[2] === "/artifacts") && major(s) < 16) return fail(404, "route not found");
    if (y[2] === "/rerun" && major(s) < 17) return fail(404, "route not found");
    if (!run) return fail(404, "run not found");
    if (!y[2] && method === "GET") return json(200, runView(run));
    if (y[2] === "/jobs" && method === "GET") return json(200, run.jobs.map(({ log, ...j }) => ({ ...j, run_id: run.id })));
    if (y[2] === "/artifacts" && method === "GET") {
      const name = query.get("name");
      const every = (r.runs ?? []).flatMap((v) => (v.artifacts ?? []).map((a) => ({ ...a, run_id: v.id })));
      const list = s.ignoreArtifactFilter ? every : every.filter((a) => a.run_id === run.id && (!name || a.name === name));
      return page(s, `/repos/${full}/actions/runs/${run.id}/artifacts`, list.map((a) => ({ id: a.id, name: a.name, run_id: a.run_id, size_in_bytes: 1, expired: Boolean(a.expired), archive_download_url: `https://forge.recette/api/v1/repos/${full}/actions/artifacts/${a.id}/zip` })), query);
    }
    if (y[2] === "/rerun" && method === "POST") {
      if (!write()) return fail(403, "forbidden");
      if (!DONE.has(run.status)) return fail(400, "run is not done");
      const status = s.runStatus ?? s.conclusion ?? "success";
      Object.assign(run, { status, stopped: DONE.has(status) ? at(s) + "+again" : null });
      for (const j of run.jobs) Object.assign(j, { status, attempt: j.attempt + 1, log: s.log ?? j.log });
      return empty();
    }
  }
  if (g(/^\/actions\/artifacts\/(\d+)\/zip$/) && method === "GET") {
    if (major(s) < 16) return fail(404, "route not found");
    const a = (r.runs ?? []).flatMap((v) => v.artifacts ?? []).find((v) => v.id === Number(y[1]));
    if (!a) return fail(404, "artifact not found");
    if (a.expired) return fail(404, "artifact has expired");
    const zip = zipOf(a.files ?? {}, Boolean(s.storedZip));
    // A damaged archive: one byte of its first file's data changed.
    if (a.corrupt) zip[30 + Buffer.byteLength(Object.keys(a.files)[0], "utf8")] ^= 0xff;
    return { status: 200, body: zip };
  }
  if (g(/^\/actions\/jobs\/(\d+)\/logs$/) && method === "GET") {
    if (major(s) < 16) return fail(404, "route not found");
    const job = (r.runs ?? []).flatMap((v) => v.jobs).find((j) => j.id === Number(y[1]));
    if (!job) return fail(404, "job not found");
    if (s.logUnreadable) return fail(500, "log unreadable");
    return { status: 200, body: String(job.log ?? "").split("\n").map((l) => `2026-11-07T08:00:00.0000000Z ${l}`).join("\n") };
  }
  return fail(404, "route not found");
}

/** One request of the module: what the instance would answer, the call journalled. */
export function answer({ method, url, headers = {}, body }) {
  const f = file();
  const state = existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : {};
  const size = settleJournal(f, state);
  settleOrgs(state);
  const u = new URL(url);
  const path = u.pathname.startsWith(PREFIX) ? decodeURIComponent(u.pathname.slice(PREFIX.length)).replace(/%2F/g, "/") : u.pathname;
  const raw = u.pathname.slice(PREFIX.length);
  const auth = /^token (.+)$/.exec(String(headers.Authorization ?? ""));
  const by = auth ? state.tokens?.[auth[1]] ?? null : null;
  const keyInAddress = [...u.searchParams.keys()].some((k) => /^(token|access_token|sudo)$/i.test(k)) || Object.keys(state.tokens ?? {}).some((k) => url.includes(k));
  const parsed = body ? JSON.parse(body) : {};
  const call = { method, path, raw, query: u.search, by, keyInAddress, body: body ? parsed : null, host: u.host };
  let reply;
  const key = `${method} ${path}`;
  const failing = Object.entries(state.fail ?? {}).find(([prefix]) => key.startsWith(prefix));
  if (keyInAddress) reply = fail(400, "a key is never written in the address");
  else if (body && !/^application\/json/.test(String(headers["Content-Type"] ?? ""))) reply = fail(415, "a JSON body without its type");
  else if (failing) reply = fail(failing[1], `${failing[1]} refused`);
  else if (method === "GET" && state.readable === false) reply = fail(500, "unreadable");
  else if (state.signinRequired && !by) reply = fail(403, "Only signed in user is allowed to call APIs.");
  else if (method === "GET" && path === "/version") reply = json(200, { version: state.version ?? "16.0.5+gitea-1.22.0" });
  else if (!by) reply = fail(401, "token is required");
  else {
    const lost = (state.lost ?? []).some((prefix) => key.startsWith(prefix));
    const before = lost ? JSON.stringify({ repos: state.repos, orgs: state.orgs }) : null;
    state.repos ??= {};
    reply = route(state, method, path, u.searchParams, parsed, by, auth[1]);
    if (lost) Object.assign(state, JSON.parse(before));
  }
  state._journalSize = appendCall(f, size, call);
  writeFileSync(`${f}.next`, JSON.stringify(state));
  renameSync(`${f}.next`, f);
  return reply;
}
