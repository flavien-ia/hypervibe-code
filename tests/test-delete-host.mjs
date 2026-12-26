#!/usr/bin/env node
// test-delete-host.mjs - /delete-project aims at THE site, by its identifier and its space, through
// the host's facade, never at a bare name.
//
// On 17/09/2026 a deletion ran `<host tool> project rm <name>` in whatever space the host's tool
// was set to: the site lived in the account's other space, and a same-named site there would
// have been deleted instead. Since lot 5 the inventory designates the site the manifest records or
// the folder is linked to, by its identifier, and the deletion goes through the facade by that
// identifier, each one checked gone.
//
// No network, no account: execute-deletions.mjs runs as a process against the in-memory fake of
// the host's API, served on the loopback (the module's only knob, loopback only).
//
//   node tests/test-delete-host.mjs

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pickTargets } from "../scripts/delete-project/_site-targets.mjs";
import { fakeVercel, serveFake } from "./fixtures/fake-vercel.mjs";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts");
const EXECUTE = join(SCRIPTS, "delete-project", "execute-deletions.mjs");
const WORK = mkdtempSync(join(tmpdir(), "hv-delete-host-"));
const TOKEN = "jeton-de-recette-suppression";
const TEAMS = [
  { id: "team_pro", slug: "equipe-pro", name: "Équipe Pro", plan: "pro" },
  { id: "team_free", slug: "equipe-gratuite", name: "Équipe gratuite", plan: "hobby" },
];

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${detail})`}`);
}

console.log("── Qui est vise : le site designe, puis le nom ──");
{
  const apps = [
    { id: "prj_1", name: "atelier", scope: "team_pro", space: "Équipe Pro" },
    { id: "prj_2", name: "atelier", scope: "team_free", space: "Équipe gratuite" },
    { id: "prj_3", name: "autre", scope: "team_pro", space: "Équipe Pro" },
  ];
  const linked = pickTargets({ name: "atelier", designated: { id: "prj_2", from: "link", status: "found", app: apps[1] }, apps });
  check("the site the folder is linked to is THE target, the homonym is listed apart", linked.targets.length === 1 && linked.targets[0].id === "prj_2" && linked.targets[0].via === "link" && !linked.ambiguous && linked.homonyms.map((h) => h.id).join() === "prj_1");
  const renamed = pickTargets({ name: "atelier", designated: { id: "prj_3", from: "manifest", status: "found", app: apps[2] }, apps });
  check("a site the manifest records is declared, and a name that differs is said", renamed.targets[0].declared === true && renamed.nameMismatch === true);
  const two = pickTargets({ name: "atelier", apps });
  check("two sites under the name, nothing designated: a choice for the person", two.ambiguous === true && two.targets.length === 2 && two.targets.every((t) => t.via === "name"));
  const unsure = pickTargets({ name: "autre", designated: { id: "prj_9", from: "link", status: "unknown" }, apps });
  check("one site under the name while the link could not be checked: a choice too", unsure.ambiguous === true && unsure.targets.length === 1);
  const stale = pickTargets({ name: "autre", designated: { id: "prj_9", from: "link", status: "missing" }, apps });
  check("a link to a site gone, one site under the name: no doubt left", stale.ambiguous === false && stale.targets.length === 1);
}

// ── execute-deletions.mjs, run for real ──────────────────────────────────────
const project = join(WORK, "atelier");
mkdirSync(join(project, ".hypervibe"), { recursive: true });
// The module's recette options: no pause between retries, never the machine's own sign-in.
writeFileSync(join(project, ".hypervibe", "stack.json"), JSON.stringify({ host: { provider: "vercel", retryDelays: [0], noLocalCli: true } }));

let v;
let server;
async function account() {
  if (server) await server.close();
  v = fakeVercel({ token: TOKEN, teams: TEAMS });
  server = await serveFake(v);
}
const site = (name, accountId) => v.project({ name, accountId });
const target = (p, space, via = "name", extra = {}) => ({ id: p.id, name: p.name, scope: p.accountId, space, via, ...extra });
const inventory = (name, host) => ({ project: name, localDir: { exists: true, path: project }, host: { provider: "vercel", displayName: "Vercel", found: true, names: [], ...host } });
const deletes = () => v.calls.filter((c) => c.method === "DELETE").length;

function run(inv, extra = [], { token = TOKEN, scope = '["host"]' } = {}) {
  const file = join(WORK, `inventaire-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(file, JSON.stringify(inv));
  const env = { ...process.env, VERCEL_TOKEN: token, HYPERVIBE_HOST_API: server.url, HYPERVIBE_STACK_HOME: project };
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [EXECUTE, "--inventory", file, "--scope", scope, ...extra], { env, cwd: WORK, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (status) => {
      let report = null;
      try {
        report = JSON.parse(stdout);
      } catch {
        report = null;
      }
      resolve({ status, report, stderr });
    });
  });
}

try {
  console.log("\n── Un site hors de l'espace que l'outil de l'hebergeur regarde ──");
  await account();
  {
    const free = site("atelier", "team_free");
    // A key limited to this site, made for its continuous integration (/add-collab), and another
    // site's key, which must stay. Asked in the sites' team, as Vercel requires (28/09/2026).
    const key = (projectId, suffix) => v.fetch("https://api.vercel.com/v3/user/tokens?teamId=team_free", { method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ name: `hvci-${projectId}-20260928-${suffix}`, projectId }) });
    const other = site("voisin", "team_free");
    await key(free.id, "aaaaaa");
    await key(other.id, "bbbbbb");
    const r = await run(inventory("atelier", { projects: [target(free, "Équipe gratuite", "link")], ambiguous: false }), ["--confirm", "atelier"]);
    check("the key limited to the deleted site goes with it, another site's key stays", v.tokens.length === 1 && v.tokens[0].projectId === other.id && (r.report?.deleted?.host?.results?.[0]?.keysRemoved ?? []).length === 1, JSON.stringify(r.report?.deleted?.host?.results?.[0]));
    const res = r.report?.deleted?.host?.results?.[0];
    check("deleted by its identifier, in its own space, and checked gone", r.status === 0 && res?.status === "deleted" && res.verified === true && !v.projects.includes(free), `${r.status} ${JSON.stringify(r.report?.failed ?? r.stderr.slice(0, 200))}`);
    check("... the report names the site's space", res?.space === "Équipe gratuite");
    const call = v.calls.find((c) => c.method === "DELETE");
    check("... the deletion names the site by its identifier, in its space", call?.path === `/v9/projects/${free.id}` && call.query.teamId === "team_free", JSON.stringify(call));
  }

  console.log("\n── Deux homonymes, personne n'a choisi ──");
  await account();
  {
    const pro = site("atelier", "team_pro");
    const free = site("atelier", "team_free");
    const both = [target(pro, "Équipe Pro"), target(free, "Équipe gratuite")];
    const r = await run(inventory("atelier", { projects: both, ambiguous: true }), ["--confirm", "atelier"]);
    check("refused, waiting for a choice, both candidates offered", r.report?.failed?.host?.needsChoice === true && r.report.failed.host.choices?.length === 2);
    check("... nothing sent to the host", deletes() === 0);
    const picked = await run(inventory("atelier", { projects: both, ambiguous: true }), ["--confirm", "atelier", "--host-site", free.id]);
    check("with a choice: only the site picked is deleted", picked.report?.deleted?.host?.results?.map((x) => x.id).join() === free.id && v.projects.includes(pro) && !v.projects.includes(free));
    const stranger = await run(inventory("atelier", { projects: both, ambiguous: true }), ["--confirm", "atelier", "--host-site", "prj_ailleurs"]);
    check("a choice the inventory does not list is refused", /does not list/.test(stranger.report?.failed?.host?.error ?? ""), stranger.report?.failed?.host?.error);
  }

  console.log("\n── Le site lie passe, l'homonyme devine attend ──");
  await account();
  {
    const pro = site("atelier", "team_pro");
    const free = site("atelier", "team_free");
    const r = await run(inventory("atelier", { projects: [target(free, "Équipe gratuite", "link"), target(pro, "Équipe Pro")], ambiguous: true }), ["--confirm", "atelier", "--host-site", free.id]);
    check("only the linked site is deleted, the guessed one not picked stays", r.report?.deleted?.host?.results?.map((x) => x.id).join() === free.id && v.projects.includes(pro));
  }

  console.log("\n── Ce qui ne peut pas etre sur est refuse, rien ne part ──");
  await account();
  {
    const kept = site("atelier", "team_pro");
    const old = await run({ project: "atelier", localDir: { exists: true, path: project }, host: { found: true, names: ["atelier"] } }, ["--confirm", "atelier"]);
    check("an inventory that does not list the sites with their identifier: run it again", /run the inventory again/.test(old.report?.failed?.host?.error ?? "") && deletes() === 0, old.report?.failed?.host?.error);
    const older = await run({ project: "atelier", ownerCandidates: [] }, ["--confirm", "atelier"]);
    check("an inventory from before the facade, without the site's section: refused (7), in the harness's language (final review, 3.23)", older.status === 7 && /comes from an earlier version/.test(older.stderr) && /Nothing was deleted/.test(older.stderr) && deletes() === 0, `${older.status} ${older.stderr.slice(0, 200)}`);
    const unknown = await run(inventory("atelier", { projects: [target(kept, "Équipe Pro", "link")] }), ["--confirm", "atelier"], { scope: '["site-web"]' });
    check("a category nobody knows is refused instead of deleting nothing in silence (1)", unknown.status === 1 && /unknown category/.test(unknown.stderr) && deletes() === 0 && v.projects.includes(kept), `${unknown.status} ${unknown.stderr.slice(0, 200)}`);
    const refused = await run(inventory("atelier", { projects: [target(kept, "Équipe Pro", "link")] }), ["--confirm", "atelier"], { token: "jeton-refuse" });
    check("a token the host refuses: failed with the sign-in procedure, the site intact", /#sign-in/.test(refused.report?.failed?.host?.error ?? "") && v.projects.includes(kept), refused.report?.failed?.host?.error);
  }

  console.log("\n── Un site deja parti ──");
  await account();
  {
    const gone = { id: "prj_parti", name: "atelier", accountId: "team_pro" };
    const r = await run(inventory("atelier", { projects: [target(gone, "Équipe Pro", "link")] }), ["--confirm", "atelier"]);
    check("a site already gone is said absent, never a failure", r.report?.deleted?.host?.results?.[0]?.status === "absent", JSON.stringify(r.report?.deleted ?? r.report?.failed));
  }

  console.log("\n── L'inventaire et la suppression passent par la facade ──");
  {
    const discover = readFileSync(join(SCRIPTS, "delete-project", "discover-resources.mjs"), "utf8");
    const execute = readFileSync(join(SCRIPTS, "delete-project", "execute-deletions.mjs"), "utf8");
    check("the inventory lists the host's sites and picks the target by the shared rule", /openHost\(/.test(discover) && /listApps\(\)/.test(discover) && /pickTargets\(/.test(discover));
    check("... hands the site's section and the host's kinds over to the sharing rules", /excludeShared\(\{ host,/.test(discover) && /hostKinds,/.test(discover));
    check("the deletion destroys through the facade, by identifier, never by a command line", /destroyApp\(/.test(execute) && !/project", "rm"|echo y/.test(execute));
  }
} finally {
  if (server) await server.close();
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks`);
process.exitCode = failures ? 1 : 0;
