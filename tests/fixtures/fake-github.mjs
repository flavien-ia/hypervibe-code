#!/usr/bin/env node
// fake-github.mjs - A stand-in for the forge's command line as the forge MODULE uses it (lot 7,
// scripts/forge/providers/github/index.mjs): its REST API through `api`, and the few commands that
// do what the API alone does not (a secret sealed on this side, a run's failed log, an artifact).
// Run by node through HYPERVIBE_GH_BIN. No network.
//
// State in the JSON file named by FAKE_GITHUB_STATE:
//   me: "alice"                        the account the command line is signed in to (null: none)
//   tokens: {token: login}             who a key given in GH_TOKEN acts as (an unknown key: 401)
//   accounts: {login: {type, plan}}    "User" or "Organization"; plan: {name, ...}
//   repos: {"owner/name": {...}}       see newRepo() below for what one keeps; `secretValues`: the
//                                      value each secret was given, for a recette only (never answered)
//   orgs: {name: {members: {login: role}, invitations: [...]}}
//   emails: {address: login}           the accounts' addresses: an invitation to the address of a
//                                      member is refused, as GitHub refuses it (422)
//   fail: {"METHOD path-prefix": status}   that route answers this error
//   pageFails: {"path": page}          that page of that list answers 500
//   lost: ["METHOD path-prefix"]       accepted, never applied (what a read-back catches)
//   readable: false                    every GET answers 500
//   conclusion / failedLog / runStatus how the next run ends, what it says, or "in_progress" forever
//   log / logUnreadable                a run's whole log (its markers), or a log the forge will not give
//   noRunDetails: true                 a dispatch that does not say which run it started
//   annotations: [{title, message}]    what the next runs say in their annotations
//   ignoreHeadSha: true                the list of an automation's runs ignores the commit asked
//   protectionPlan: false              a protected branch is refused (the plan does not allow it)
//   usage: {account: [items]}          the month's usage report (its summary) of an account
//   usageScope: "user"                 the usage report refused: the key lacks that right
//   noWorkflowScope: true              an automation's file refused: the key lacks that right
//   scopes: "repo, workflow"           the scopes a classic key says it holds (the X-OAuth-Scopes header
//                                      of `api -i`); absent: a key that does not say (a fine-grained one).
//                                      Said, they bound the deletion of a repository (`delete_repo`)
//   repos[...].permissions             what the account reading it may do there ({admin, push, pull}),
//                                      when a recette sets it apart from the owner's and the roles'
//   repos[...].visibilityUnsaid: true  the forge does not say whether that repository is private
//   repos[...].workflows[file]: {state, createdAt, updatedAt}   an automation as the forge knows it
//                                      (a file pushed to the default branch becomes one, dated);
//                                      repos[...].runs carry `event` ("schedule", "workflow_dispatch",
//                                      "push") and `run_started_at` when a recette sets them
//   noRegister: true                   a file pushed to the automations' folder is not known as an
//                                      automation yet (the forge takes a moment to)
//   createsPublic: true                a repository created is shown public, whatever was asked
//   transferPending: true              a transfer waits for the new owner to accept it
//   unseenAfterTransfer: n             a repository moved in answers "not found" to its first n
//                                      reads by anyone but whoever moved it (the forge computing the
//                                      rights of its new place, as GitLab did on 2026-10-13)
//   gitProtocol: "ssh"                 the protocol the person chose for git with the forge
//   commitInfo: {sha: {login, author, date, message}}   what a commit says of itself (the fake fills it
//                                      for the commits it writes; login: the account GitHub ties it to)
//   calls: [{args, stdin, token, by}]  every call, in order, and the account it was made as (a
//                                      secret's value is never recorded): a journal kept beside the
//                                      state and read with it by readFakeState (fake-state.mjs)
//   pullData: {values, unreadable}     what the read automation finds at the host, and `address`,
//                                      the site's production address: with FAKE_GITHUB_TRANSPORT (the
//                                      host's transport.mjs), a dispatch that sends a `recipient` seals
//                                      it for that key, as the real automation does (its artifact `sealed`)

import { closeSync, existsSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { appendCall, settleJournal } from "./fake-state.mjs";

// The read automation seals what it found for the key the caller sent (lot 7, 5b).
const transport = process.env.FAKE_GITHUB_TRANSPORT ? await import(pathToFileURL(process.env.FAKE_GITHUB_TRANSPORT).href) : null;

const file = process.env.FAKE_GITHUB_STATE;
const args = process.argv.slice(2);

// A commit written in full, as a real forge gives it: forty hexadecimal digits (a facade refuses a
// short one, which the forge would have to guess).
const sha = (state) => (state.seq = (state.seq ?? 0) + 1).toString(16).padStart(40, "0");
const fail = (status, message) => ({ err: `gh: ${message} (HTTP ${status})\n`, code: 1 });
const ok = (body) => ({ out: body === undefined ? "" : `${JSON.stringify(body)}\n` });
const NOT_FOUND = () => fail(404, "Not Found");

function repoView(state, full, r, login = null) {
  const owner = full.split("/")[0];
  const visibility = r.visibilityUnsaid ? {} : { private: r.private !== false };
  // Its number (a new repository under the same name has another), and, read by an account, what
  // that account may do there: an administrator is its owner, an owner of its organisation, or a
  // collaborator made one (`repos[...].permissions` sets it for a recette).
  const id = r.id ?? 7000 + [...full.toLowerCase()].reduce((n, c) => n + c.charCodeAt(0), 0);
  const admin = Boolean(login) && (owner.toLowerCase() === String(login).toLowerCase() || state.orgs?.[owner]?.members?.[login] === "admin" || r.collaborators?.[login] === "admin");
  const permissions = login ? { permissions: r.permissions ?? { admin, push: admin || Boolean(r.collaborators?.[login]), pull: true } } : {};
  return { id, full_name: full, name: full.split("/")[1], default_branch: r.default_branch, ...visibility, archived: Boolean(r.archived), html_url: `https://github.com/${full}`, clone_url: `https://github.com/${full}.git`, ssh_url: `git@github.com:${full}.git`, description: r.description ?? null, owner: { login: owner, type: state.accounts?.[owner]?.type ?? "User" }, ...permissions };
}

// auto_init false: an EMPTY repository, no branch until a folder pushes its history.
function newRepo(state, { private: priv = true, description = null, auto_init: init = true } = {}) {
  const first = init === false ? null : sha(state);
  return { private: priv, default_branch: "main", archived: false, description, branches: first ? { main: [first] } : {}, tags: {}, files: first ? { main: {} } : {}, variables: {}, secrets: {}, collaborators: {}, invitations: [], pulls: [], workflows: {}, runs: [], protection: {} };
}

function page(list, query, path, state) {
  const per = Number(query.get("per_page") ?? 30);
  const n = Number(query.get("page") ?? 1);
  if (state.pageFails?.[path] === n) return fail(500, "Server Error");
  return ok(list.slice((n - 1) * per, n * per));
}

function route(state, method, rawPath, body, login) {
  const [path, qs] = rawPath.replace(/^\//, "").split("?");
  const query = new URLSearchParams(qs ?? "");
  const key = `${method} ${path}`;
  for (const [prefix, status] of Object.entries(state.fail ?? {})) if (key.startsWith(prefix)) return fail(status, "Refused");
  if (method === "GET" && state.readable === false) return fail(500, "Server Error");
  const lost = (state.lost ?? []).some((p) => key.startsWith(p));
  let m;

  // A person's plan shows to that person only (GitHub: with the right to read it).
  if (path === "user") return ok({ login, type: "User", plan: state.accounts?.[login]?.plan ?? null });
  if ((m = /^users\/([^/]+)$/.exec(path))) {
    const known = state.accounts?.[m[1]] || m[1] === login;
    const id = 9000 + [...m[1]].reduce((n, c) => n + c.charCodeAt(0), 0);
    if (known) (state.ids ??= {})[id] = m[1];
    return known ? ok({ login: m[1], id, type: state.accounts?.[m[1]]?.type ?? "User" }) : NOT_FOUND();
  }
  if ((m = /^(?:users|organizations)\/([^/]+)\/settings\/billing\/usage\/summary$/.exec(path)) && method === "GET") {
    if (state.usageScope) return { err: `gh: Not Found (HTTP 404)\ngh: This API operation needs the "${state.usageScope}" scope. To request it, run:  gh auth refresh -h github.com -s ${state.usageScope}\n`, out: '{"message":"Not Found","status":"404"}', code: 1 };
    const items = state.usage?.[m[1]];
    return items ? ok({ timePeriod: { year: Number(query.get("year")), month: Number(query.get("month")) }, usageItems: items }) : NOT_FOUND();
  }
  if ((m = /^orgs\/([^/]+)$/.exec(path))) return state.accounts?.[m[1]]?.type === "Organization" ? ok({ login: m[1], plan: state.accounts[m[1]].plan ?? { name: "free" } }) : NOT_FOUND();

  // repositories of an account
  if ((m = /^(orgs|users)\/([^/]+)\/repos$/.exec(path)) && method === "GET") {
    const list = Object.entries(state.repos ?? {}).filter(([f]) => f.split("/")[0].toLowerCase() === m[2].toLowerCase()).map(([f, r]) => repoView(state, f, r));
    return page(list, query, path, state);
  }
  // The organisations the account belongs to, and its role in each (an owner's is "admin").
  if (path === "user/memberships/orgs" && method === "GET") {
    const list = Object.entries(state.orgs ?? {})
      .filter(([, o]) => o.members?.[login])
      .map(([name, o]) => ({ state: "active", role: o.members[login] === "admin" ? "admin" : "member", organization: { login: name } }));
    return page(list, query, path, state);
  }
  if (path === "user/repos" && method === "GET") {
    const list = Object.entries(state.repos ?? {}).filter(([f]) => f.split("/")[0].toLowerCase() === String(login).toLowerCase()).map(([f, r]) => repoView(state, f, r));
    return page(list, query, path, state);
  }
  // createsPublic: what the forge made of the request, not what was asked.
  const madeOf = (b) => (state.createsPublic ? { ...b, private: false } : b);
  if ((m = /^orgs\/([^/]+)\/repos$/.exec(path)) && method === "POST") {
    const full = `${m[1]}/${body.name}`;
    if (state.repos?.[full]) return fail(422, "Repository creation failed: name already exists on this account");
    if (!lost) (state.repos ??= {})[full] = newRepo(state, madeOf(body));
    return ok(repoView(state, full, state.repos?.[full] ?? newRepo(state, madeOf(body))));
  }
  if (path === "user/repos" && method === "POST") {
    const full = `${login}/${body.name}`;
    if (state.repos?.[full]) return fail(422, "Repository creation failed: name already exists on this account");
    if (!lost) (state.repos ??= {})[full] = newRepo(state, madeOf(body));
    return ok(repoView(state, full, state.repos?.[full] ?? newRepo(state, madeOf(body))));
  }

  m = /^repos\/([^/]+\/[^/]+)(?:\/(.*))?$/.exec(path);
  if (!m) return fail(404, `Not Found: ${path}`);
  const full = Object.keys(state.repos ?? {}).find((f) => f.toLowerCase() === m[1].toLowerCase());
  const r = full ? state.repos[full] : null;
  const rest = m[2] ?? "";
  if (!r) return NOT_FOUND();
  // A repository just moved in, not shown yet to anyone but whoever moved it (unseenAfterTransfer).
  if (state.unseen && full === state.unseen.repo && login !== state.unseen.mover && state.unseen.left > 0) {
    state.unseen.left -= 1;
    return NOT_FOUND();
  }

  if (rest === "" && method === "GET") return ok(repoView(state, full, r, login));
  // A deletion: for an administrator of the repository, with a key that holds the `delete_repo`
  // right when the key says its rights (what gh then adds to GitHub's refusal).
  if (rest === "" && method === "DELETE") {
    const held = typeof state.scopes === "string" ? state.scopes.split(",").map((s) => s.trim()) : null;
    if (held && !held.includes("delete_repo")) return { err: 'gh: Must have admin rights to Repository. (HTTP 403)\ngh: This API operation needs the "delete_repo" scope. To request it, run:  gh auth refresh -h github.com -s delete_repo\n', out: '{"message":"Must have admin rights to Repository.","status":"403"}', code: 1 };
    if (!repoView(state, full, r, login).permissions.admin) return fail(403, "Must have admin rights to Repository.");
    if (!lost) delete state.repos[full];
    return ok();
  }
  if (rest === "" && method === "PATCH") {
    if (!lost) Object.assign(r, body.archived !== undefined ? { archived: body.archived } : {}, body.private !== undefined ? { private: body.private } : {});
    return ok(repoView(state, full, r));
  }
  if (rest === "transfer" && method === "POST") {
    const to = `${body.new_owner}/${full.split("/")[1]}`;
    if (!lost && !state.transferPending) {
      state.repos[to] = r;
      delete state.repos[full];
      if (state.unseenAfterTransfer) state.unseen = { repo: to, mover: login, left: state.unseenAfterTransfer };
    }
    // GitHub answers with the repository under its ORIGINAL owner: the move goes on afterwards.
    return ok(repoView(state, full, r));
  }

  // files, without a clone
  if ((m = /^contents\/(.+)$/.exec(rest))) {
    const branch = query.get("ref") ?? body?.branch ?? r.default_branch;
    const files = (r.files[branch] ??= {});
    const at = files[m[1]];
    if (method === "GET" && !at) {
      // A folder: its files, one level down, as GitHub lists them.
      const inside = Object.keys(files).filter((p) => p.startsWith(`${m[1]}/`) && !p.slice(m[1].length + 1).includes("/") && files[p]);
      return inside.length ? ok(inside.sort().map((p) => ({ name: p.split("/").pop(), path: p, type: "file", sha: files[p].sha }))) : NOT_FOUND();
    }
    if (method === "GET") return ok({ path: m[1], sha: at.sha, content: Buffer.from(at.content, "utf8").toString("base64"), encoding: "base64" });
    if (method === "PUT") {
      if (state.noWorkflowScope && m[1].startsWith(".github/workflows/")) return fail(404, `refusing to allow an OAuth App to create or update workflow \`${m[1]}\` without \`workflow\` scope`);
      if (!String(body.message ?? "").trim()) return fail(422, '"message" wasn\'t supplied.');
      if (at && !body.sha) return fail(422, '"sha" wasn\'t supplied.');
      if (at && body.sha !== at.sha) return fail(409, `${m[1]} does not match ${body.sha}`);
      const next = { content: Buffer.from(body.content ?? "", "base64").toString("utf8"), sha: sha(state) };
      const commit = sha(state);
      if (!lost) {
        files[m[1]] = next;
        (r.branches[branch] ??= []).push(commit);
        (state.commitInfo ??= {})[commit] = { login, date: new Date().toISOString(), message: body.message };
        // An automation's file on the default branch is an automation of the repository, dated as
        // the forge dates it (unless the forge does not know it yet: noRegister).
        const wf = /^\.github\/workflows\/([^/]+)$/.exec(m[1]);
        const now = new Date().toISOString();
        if (wf && branch === r.default_branch && !state.noRegister) r.workflows[wf[1]] ??= { state: "active", createdAt: now, updatedAt: now };
      }
      return ok({ content: { path: m[1], sha: next.sha }, commit: { sha: commit } });
    }
    if (method === "DELETE") {
      if (!at) return NOT_FOUND();
      if (body?.sha !== at.sha) return fail(409, `${m[1]} does not match ${body?.sha}`);
      const commit = sha(state);
      if (!lost) {
        delete files[m[1]];
        (r.branches[branch] ??= []).push(commit);
        (state.commitInfo ??= {})[commit] = { login, date: new Date().toISOString(), message: body.message };
      }
      return ok({ commit: { sha: commit } });
    }
  }

  // branches and tags
  if ((m = /^git\/ref\/(heads|tags)\/(.+)$/.exec(rest)) && method === "GET") {
    const at = m[1] === "heads" ? r.branches[m[2]]?.at(-1) : r.tags[m[2]];
    return at ? ok({ ref: `refs/${m[1]}/${m[2]}`, object: { sha: at } }) : NOT_FOUND();
  }
  if (rest === "git/refs" && method === "POST") {
    const [, kind, name] = /^refs\/(heads|tags)\/(.+)$/.exec(body.ref ?? "") ?? [];
    if (!kind) return fail(422, "Reference name is invalid");
    if ((kind === "heads" && r.branches[name]) || (kind === "tags" && r.tags[name])) return fail(422, "Reference already exists");
    if (!lost) {
      if (kind === "heads") {
        const from = Object.values(r.branches).find((c) => c.at(-1) === body.sha) ?? [body.sha];
        r.branches[name] = [...from.slice(0, from.indexOf(body.sha) + 1)];
        r.files[name] = { ...(r.files[r.default_branch] ?? {}) };
      } else r.tags[name] = body.sha;
    }
    return ok({ ref: body.ref, object: { sha: body.sha } });
  }
  if ((m = /^git\/refs\/heads\/(.+)$/.exec(rest)) && method === "DELETE") {
    if (!r.branches[m[1]]) return fail(422, "Reference does not exist");
    if (!lost) delete r.branches[m[1]];
    return ok();
  }
  if (rest === "branches" && method === "GET") {
    return page(Object.entries(r.branches).map(([name, commits]) => ({ name, commit: { sha: commits.at(-1) } })), query, path, state);
  }
  // A branch's commits, newest first, with what each says of itself (commitInfo: a recette's, or
  // the fake's own for the commits it wrote). GitHub ties a commit to an account when it can.
  if (rest === "commits" && method === "GET") {
    const list = r.branches[query.get("sha") ?? r.default_branch];
    if (!list) return fail(404, `No commit found for SHA: ${query.get("sha")}`);
    const info = (c) => state.commitInfo?.[c] ?? {};
    return page([...list].reverse().map((c) => ({ sha: c, author: info(c).login ? { login: info(c).login } : null, commit: { author: { name: info(c).author ?? info(c).login ?? "Recette", date: info(c).date ?? null }, message: info(c).message ?? "" } })), query, path, state);
  }
  if ((m = /^compare\/(.+)\.\.\.(.+)$/.exec(rest)) && method === "GET") {
    const a = r.branches[m[1]];
    const b = r.branches[m[2]];
    if (!a || !b) return NOT_FOUND();
    return ok({ ahead_by: b.filter((c) => !a.includes(c)).length, behind_by: a.filter((c) => !b.includes(c)).length, status: "ahead" });
  }
  if ((m = /^branches\/(.+)\/protection$/.exec(rest)) && method === "PUT") {
    if (state.protectionPlan === false) return fail(403, "Upgrade to GitHub Pro or make this repository public to enable this feature.");
    if (!lost) r.protection[m[1]] = body;
    return ok({ url: `https://api.github.com/repos/${full}/branches/${m[1]}/protection` });
  }
  if ((m = /^branches\/(.+)\/protection$/.exec(rest)) && method === "GET") {
    return r.protection[m[1]] ? ok(r.protection[m[1]]) : fail(404, "Branch not protected");
  }

  // merge requests
  if (rest === "pulls" && method === "POST") {
    if (!r.branches[body.head] || !r.branches[body.base]) return fail(422, "Validation Failed");
    const pr = { number: r.pulls.length + 1, head: body.head, base: body.base, title: body.title, state: "open", user: login };
    if (!lost) r.pulls.push(pr);
    return ok({ number: pr.number, html_url: `https://github.com/${full}/pull/${pr.number}`, state: "open" });
  }
  if (rest === "pulls" && method === "GET") {
    const head = (query.get("head") ?? "").split(":").pop();
    const list = r.pulls.filter((p) => (!head || p.head === head) && (!query.get("base") || p.base === query.get("base")) && p.state === (query.get("state") ?? "open"));
    return page(list.map((p) => ({ number: p.number, html_url: `https://github.com/${full}/pull/${p.number}`, title: p.title ?? "", user: p.user ? { login: p.user } : null, state: p.state, head: { ref: p.head }, base: { ref: p.base } })), query, path, state);
  }
  if ((m = /^pulls\/(\d+)\/merge$/.exec(rest)) && method === "PUT") {
    const pr = r.pulls.find((p) => p.number === Number(m[1]));
    if (!pr || pr.state !== "open") return fail(405, "Pull Request is not mergeable");
    state.lastMergeBody = body ?? null;
    const merged = sha(state);
    if (!lost) {
      const base = r.branches[pr.base];
      // A squash puts ONE new commit on the base: the branch's own commits stay its own (ahead).
      (state.commitInfo ??= {})[merged] = { login, date: new Date().toISOString(), message: pr.title ?? "" };
      if (body?.merge_method === "squash") base.push(merged);
      else base.push(...r.branches[pr.head].filter((c) => !base.includes(c)), merged);
      r.files[pr.base] = { ...(r.files[pr.base] ?? {}), ...(r.files[pr.head] ?? {}) };
      pr.state = "closed";
      // A merge into the default branch starts its deployment: the run of THAT commit.
      if (pr.base === r.default_branch && r.workflows["deploy.yml"]) {
        r.runs.push({ id: 1000 + r.runs.length + 1, workflow: "deploy.yml", head_sha: merged, head_branch: pr.base, event: "push", status: state.runStatus ?? "completed", conclusion: state.conclusion ?? "success", run_attempt: 1, created_at: new Date().toISOString(), actor: login, annotations: state.annotations ?? [], ...(state.log !== undefined ? { log: state.log } : {}) });
      }
    }
    return ok({ sha: merged, merged: true });
  }

  // variables (secrets go through the command line: sealed on this side)
  if ((m = /^actions\/variables\/([^/]+)$/.exec(rest))) {
    const v = r.variables[m[1]];
    if (method === "GET") return v === undefined ? NOT_FOUND() : ok({ name: m[1], value: v });
    if (method === "PATCH") {
      if (v === undefined) return NOT_FOUND();
      if (!lost) r.variables[m[1]] = body.value;
      return ok();
    }
    if (method === "DELETE") {
      if (v === undefined) return NOT_FOUND();
      if (!lost) delete r.variables[m[1]];
      return ok();
    }
  }
  if (rest === "actions/variables" && method === "POST") {
    if (r.variables[body.name] !== undefined) return fail(409, "Already exists");
    if (!lost) r.variables[body.name] = body.value;
    return ok();
  }

  // collaborators and invitations
  if (rest === "collaborators" && method === "GET") {
    return page(Object.entries(r.collaborators).map(([l, role]) => ({ login: l, role_name: role, permissions: { admin: role === "admin", push: role !== "read" } })), query, path, state);
  }
  if (rest === "invitations" && method === "GET") return page(r.invitations.map((i) => ({ id: i.id, invitee: { login: i.login }, permissions: i.permission })), query, path, state);
  if ((m = /^collaborators\/([^/]+)$/.exec(rest))) {
    if (method === "GET") return r.collaborators[m[1]] ? ok() : NOT_FOUND();
    if (method === "PUT") {
      // A role is GitHub's on an organisation's repository only.
      if (body?.permission && state.accounts?.[full.split("/")[0]]?.type !== "Organization") return fail(422, "permission is only valid on organization-owned repositories");
      if (r.collaborators[m[1]]) return ok();
      const inv = { id: 500 + r.invitations.length + 1, login: m[1], permission: body?.permission ?? "write" };
      if (!lost) r.invitations.push(inv);
      return ok({ id: inv.id, invitee: { login: m[1] } });
    }
    if (method === "DELETE") {
      if (!lost) delete r.collaborators[m[1]];
      return ok();
    }
  }
  if ((m = /^invitations\/(\d+)$/.exec(rest)) && method === "DELETE") {
    if (!lost) r.invitations = r.invitations.filter((i) => i.id !== Number(m[1]));
    return ok();
  }

  // automations and their runs
  if ((m = /^actions\/workflows\/([^/]+)\/dispatches$/.exec(rest)) && method === "POST") {
    if (!r.workflows[m[1]]) return fail(404, `Not Found: no workflow ${m[1]}`);
    const branch = body.ref ?? r.default_branch;
    const run = { id: 1000 + r.runs.length + 1, workflow: m[1], head_sha: r.branches[branch]?.at(-1) ?? null, head_branch: branch, event: "workflow_dispatch", status: state.runStatus ?? "completed", conclusion: state.conclusion ?? "success", run_attempt: 1, created_at: new Date().toISOString(), actor: login, inputs: body.inputs ?? {}, annotations: state.annotations ?? [] };
    if (transport && body.inputs?.recipient) {
      const data = body.inputs.what === "address" ? { address: state.address ?? null } : state.pullData ?? { values: {}, unreadable: [] };
      run.artifacts = { sealed: transport.seal(data, body.inputs.recipient, "read-vars") };
    }
    r.runs.push(run);
    // noRunDetails: a forge that starts the run and does not say which (an older version of its API).
    return body.return_run_details && !state.noRunDetails ? ok({ workflow_run_id: run.id, run_url: `https://api.github.com/repos/${full}/actions/runs/${run.id}`, html_url: `https://github.com/${full}/actions/runs/${run.id}` }) : ok();
  }
  if ((m = /^actions\/runs\/(\d+)$/.exec(rest)) && method === "GET") {
    const run = r.runs.find((x) => x.id === Number(m[1]));
    return run ? ok({ id: run.id, status: run.status, conclusion: run.status === "completed" ? run.conclusion : null, head_sha: run.head_sha, head_branch: run.head_branch, run_attempt: run.run_attempt, html_url: `https://github.com/${full}/actions/runs/${run.id}`, path: `.github/workflows/${run.workflow}` }) : NOT_FOUND();
  }
  if ((m = /^actions\/runs\/(\d+)\/rerun$/.exec(rest)) && method === "POST") {
    const run = r.runs.find((x) => x.id === Number(m[1]));
    if (!run) return NOT_FOUND();
    if (!lost) Object.assign(run, { run_attempt: run.run_attempt + 1, status: state.runStatus ?? "completed", conclusion: state.conclusion ?? "success" });
    return ok();
  }
  if (rest === "actions/runs" && method === "GET") {
    if (state.pageFails?.[path] === Number(query.get("page") ?? 1)) return fail(500, "Server Error");
    const list = r.runs.filter((x) => (!query.get("head_sha") || x.head_sha === query.get("head_sha")) && (!query.get("event") || x.event === query.get("event")) && (!query.get("status") || x.status === query.get("status")));
    return ok({ total_count: list.length, workflow_runs: list.map((x) => ({ id: x.id, status: x.status, conclusion: x.status === "completed" ? x.conclusion : null, head_sha: x.head_sha, path: `.github/workflows/${x.workflow}`, html_url: `https://github.com/${full}/actions/runs/${x.id}`, created_at: x.created_at })) });
  }
  if ((m = /^actions\/runs\/(\d+)\/jobs$/.exec(rest)) && method === "GET") {
    const run = r.runs.find((x) => x.id === Number(m[1]));
    return run ? ok({ jobs: [{ id: run.id * 10 }] }) : NOT_FOUND();
  }
  if ((m = /^check-runs\/(\d+)\/annotations$/.exec(rest)) && method === "GET") {
    const run = r.runs.find((x) => x.id * 10 === Number(m[1]));
    return ok(run?.annotations ?? []);
  }
  // The repository's automations, a page at a time, under the key GitHub wraps them in.
  if (rest === "actions/workflows" && method === "GET") {
    const per = Number(query.get("per_page") ?? 30);
    const n = Number(query.get("page") ?? 1);
    if (state.pageFails?.[path] === n) return fail(500, "Server Error");
    const list = Object.entries(r.workflows).map(([name, w]) => ({ id: name, name: w.name ?? name, path: `.github/workflows/${name}`, state: w.state ?? "active" }));
    return ok({ total_count: list.length, workflows: list.slice((n - 1) * per, n * per) });
  }
  if ((m = /^actions\/workflows\/([^/]+)\/runs$/.exec(rest)) && method === "GET") {
    if (!r.workflows[m[1]]) return NOT_FOUND();
    // Newest first, as GitHub lists them; `branch`: the runs started from that branch.
    const list = r.runs.filter((x) => x.workflow === m[1] && (state.ignoreHeadSha || !query.get("head_sha") || x.head_sha === query.get("head_sha")) && (!query.get("branch") || x.head_branch === query.get("branch")) && (!query.get("event") || x.event === query.get("event"))).reverse();
    const per = Number(query.get("per_page") ?? 30);
    return ok({ total_count: list.length, workflow_runs: list.slice(0, per).map((x) => ({ id: x.id, event: x.event ?? null, status: x.status, conclusion: x.status === "completed" ? x.conclusion : null, head_sha: x.head_sha, head_branch: x.head_branch, path: `.github/workflows/${x.workflow}@refs/heads/${x.head_branch}`, html_url: `https://github.com/${full}/actions/runs/${x.id}`, created_at: x.created_at, run_started_at: x.run_started_at ?? x.created_at, actor: x.actor ? { login: x.actor } : null })) });
  }
  if ((m = /^actions\/workflows\/([^/]+)$/.exec(rest)) && method === "GET") {
    const w = r.workflows[m[1]];
    return w ? ok({ name: w.name ?? m[1], path: `.github/workflows/${m[1]}`, state: w.state ?? "active", created_at: w.createdAt ?? null, updated_at: w.updatedAt ?? null }) : NOT_FOUND();
  }
  if ((m = /^actions\/workflows\/([^/]+)\/(enable|disable)$/.exec(rest)) && method === "PUT") {
    if (!r.workflows[m[1]]) return NOT_FOUND();
    if (!lost) Object.assign(r.workflows[m[1]], { state: m[2] === "enable" ? "active" : "disabled_manually", updatedAt: new Date().toISOString() });
    return ok();
  }
  return fail(404, `Not Found: ${method} ${path}`);
}

function orgRoute(state, method, path, body) {
  const m = /^orgs\/([^/]+)\/(members|memberships\/[^/]+|invitations(?:\/\d+)?)$/.exec(path.replace(/^\//, "").split("?")[0]);
  if (!m) return null;
  const key = `${method} ${path.replace(/^\//, "").split("?")[0]}`;
  for (const [prefix, status] of Object.entries(state.fail ?? {})) if (key.startsWith(prefix)) return fail(status, "Refused");
  if (method === "GET" && state.readable === false) return fail(500, "Server Error");
  const lost = (state.lost ?? []).some((p) => key.startsWith(p));
  const org = (state.orgs ??= {})[m[1]] ??= { members: {}, invitations: [] };
  const [what, arg] = m[2].split("/");
  const query = new URLSearchParams(path.split("?")[1] ?? "");
  if (what === "members" && method === "GET") {
    const role = query.get("role");
    const list = Object.entries(org.members).filter(([, r]) => !role || role === "all" || r === role).map(([l]) => ({ login: l }));
    return page(list, query, path.split("?")[0].replace(/^\//, ""), state);
  }
  if (what === "memberships") {
    if (method === "GET") return org.members[arg] ? ok({ state: "active", role: org.members[arg] }) : NOT_FOUND();
    if (method === "PUT") {
      if (!lost) org.members[arg] = body.role ?? "member";
      return ok({ state: "active", role: body.role ?? "member" });
    }
    if (method === "DELETE") {
      if (!lost) delete org.members[arg];
      return ok();
    }
  }
  if (what === "invitations" && !arg && method === "GET") return page(org.invitations.map((i) => ({ id: i.id, login: i.login, email: i.email ?? null, role: i.role, created_at: i.created_at ?? null })), query, path.split("?")[0].replace(/^\//, ""), state);
  if (what === "invitations" && !arg && method === "POST") {
    // GitHub takes a person by their account's number (users/<login> gives it), or an address.
    const invitee = body.invitee_id !== undefined ? state.ids?.[body.invitee_id] ?? null : null;
    if (body.invitee_id !== undefined && !invitee) return fail(422, "Invitee is not a valid user");
    const holder = body.email ? Object.entries(state.emails ?? {}).find(([a]) => a.toLowerCase() === String(body.email).toLowerCase())?.[1] ?? null : null;
    if (holder && org.members[holder] !== undefined) return fail(422, "Validation Failed: Invitee is already a part of this organization");
    const inv = { id: 700 + org.invitations.length + 1, login: invitee, email: body.email ?? null, role: body.role ?? "direct_member", created_at: new Date().toISOString() };
    if (!lost) org.invitations.push(inv);
    return ok({ id: inv.id });
  }
  if (what === "invitations" && arg && method === "DELETE") {
    if (!lost) org.invitations = org.invitations.filter((i) => i.id !== Number(arg));
    return ok();
  }
  return fail(404, "Not Found");
}

function answer(state, stdin, token) {
  if (args[0] === "--version") return { out: "gh version 2.99.0 (fake-github)\n" };
  // The protocol git uses with the forge, as the person set it for the command line.
  if (args[0] === "config" && args[1] === "get" && args[2] === "git_protocol") return { out: `${state.gitProtocol ?? "https"}\n` };
  const login = token ? state.tokens?.[token] ?? null : state.me ?? null;
  if (!login) return fail(401, "Requires authentication");
  const flag = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : null;
  };
  if (args[0] === "api") {
    const method = (flag("-X") ?? flag("--method") ?? "GET").toUpperCase();
    const path = args.slice(1).find((a, i) => !a.startsWith("-") && !["-X", "--method", "--input", "-H", "--header"].includes(args[i])) ?? "";
    if (args.some((a) => /^(-f|-F|--field|--raw-field)$/.test(a))) return { err: "fake-github: fields go in a body on the standard input (--input -)\n", code: 1 };
    let body = null;
    if (args.includes("--input")) {
      try {
        body = JSON.parse(stdin || "{}");
      } catch {
        return { err: "fake-github: the body on the standard input is no JSON\n", code: 1 };
      }
    }
    const reply = orgRoute(state, method, path, body ?? {}) ?? route(state, method, path, body ?? {}, login);
    // `-i`: the answer's headers first, then a blank line; a classic key says its scopes there.
    if (args.includes("-i") && !reply.code) {
      const scopes = typeof state.scopes === "string" ? `X-OAuth-Scopes: ${state.scopes}\r\n` : "";
      return { ...reply, out: `HTTP/2.0 200 OK\r\nContent-Type: application/json; charset=utf-8\r\n${scopes}\r\n${reply.out ?? ""}` };
    }
    return reply;
  }
  const repo = flag("--repo");
  const full = Object.keys(state.repos ?? {}).find((f) => f.toLowerCase() === String(repo).toLowerCase());
  const r = full ? state.repos[full] : null;
  if (args[0] === "secret") {
    if (!r) return NOT_FOUND();
    if ((state.fail ?? {})[`secret ${args[1]}`]) return fail(state.fail[`secret ${args[1]}`], "Refused");
    if (args[1] === "list") {
      if (state.readable === false) return fail(500, "Server Error");
      return ok(Object.keys(r.secrets).map((name) => ({ name, updatedAt: "2026-10-06T00:00:00Z" })));
    }
    if (args[1] === "set") {
      if (!stdin) return { err: "no value on the standard input\n", code: 1 };
      if (!(state.lost ?? []).includes("secret set")) {
        r.secrets[args[2]] = "(scellé)";
        // The value, apart, for a recette that checks which key reached the repository: never in
        // an answer, as GitHub never gives one back.
        (r.secretValues ??= {})[args[2]] = stdin;
      }
      return ok();
    }
    if (args[1] === "delete") {
      if (!(args[2] in r.secrets)) return fail(404, "Not Found");
      delete r.secrets[args[2]];
      if (r.secretValues) delete r.secretValues[args[2]];
      return ok();
    }
  }
  // A run's whole log (what its scripts printed, markers included), or the knob's for any run.
  if (args[0] === "run" && args[1] === "view" && args.includes("--log")) {
    if (!r) return NOT_FOUND();
    if (state.logUnreadable) return { err: "failed to get run log: HTTP 500\n", code: 1 };
    const run = r.runs.find((x) => x.id === Number(args[2]));
    return run ? { out: run.log ?? state.log ?? "" } : NOT_FOUND();
  }
  if (args[0] === "run" && args[1] === "view" && args.includes("--log-failed")) {
    if (!r) return NOT_FOUND();
    const run = r.runs.find((x) => x.id === Number(args[2]));
    return run ? { out: run.failedLog ?? state.failedLog ?? "" } : NOT_FOUND();
  }
  if (args[0] === "run" && args[1] === "download") {
    if (!r) return NOT_FOUND();
    const run = r.runs.find((x) => x.id === Number(args[2]));
    const dir = flag("--dir");
    const name = flag("--name");
    if (!run?.artifacts?.[name] || !dir) return { err: "no valid artifacts found to download\n", code: 1 };
    writeFileSync(join(dir, `${name}.json`), run.artifacts[name]);
    return ok();
  }
  return { err: `fake-github: unknown call ${args.join(" ")}\n`, code: 1 };
}

if (!file) {
  process.stderr.write("FAKE_GITHUB_STATE is not set\n");
  process.exitCode = 2;
} else {
  const readsInput = args.includes("--input") || (args[0] === "secret" && args[1] === "set");
  const stdin = readsInput ? readFileSync(0, "utf8") : null;
  const token = process.env.GH_TOKEN || null;
  // Calls made at the same time (the facade reads in parallel, as GitHub allows) take turns on the
  // state: a lock around each read-modify-write, the state written whole and renamed into place,
  // the call added at the end of its journal (fake-state.mjs).
  const lock = `${file}.lock`;
  const since = Date.now();
  for (;;) {
    try {
      closeSync(openSync(lock, "wx"));
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      // A lock older than ten seconds belongs to a call that died: taken over.
      if (Date.now() - since > 10_000) rmSync(lock, { force: true });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  let reply;
  try {
    const state = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
    const journalled = settleJournal(file, state);
    // A secret's value is never kept in the journal: only whether one came.
    // `by`: the account the call was made as, as the forge sees it (null: nobody).
    const by = token ? state.tokens?.[token] ?? null : state.me ?? null;
    const call = { args, stdin: args[0] === "secret" ? (stdin ? "(valeur)" : null) : stdin, token: token ? "(jeton)" : null, by };
    reply = answer(state, stdin, token);
    state._journalSize = appendCall(file, journalled, call);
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
