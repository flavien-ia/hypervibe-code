#!/usr/bin/env node
// test-repository-links.mjs - Recette of `host.mjs repository-links` (the report of 2.4.20): the sites of
// the chosen space still linked to their repository, and what each link does. Read only, always: a
// site linked to its repository is built by the host at every push, beside the forge's CI and
// without its checks (rule 1 of the host contract). A host that links no repository has nothing to
// say. And `repository-app` gives the forge's page of an installation, to widen it or remove it.
//
// No network, no vault: the host's module on a fake API, the forge in memory, as the contract's.
//
//   node tests/test-repository-links.mjs

process.env.HYPERVIBE_STACK_VAULT = "coffre-de-recette-absent";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...p) => pathToFileURL(join(ROOT, "scripts", ...p)).href;
const host = await import(at("host", "host.mjs"));
const vercel = await import(at("host", "providers", "vercel", "index.mjs"));
const scaleway = await import(at("host", "providers", "scaleway", "index.mjs"));
const { fakeVercel } = await import(at("..", "tests", "fixtures", "fake-vercel.mjs"));
const { memoryForge } = await import(at("..", "tests", "fixtures", "forge-memory.mjs"));

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 300)})`}`);
}

const dir = mkdtempSync(join(tmpdir(), "hv-repository-links-"));
const TOKEN = "hebergement-recette";
const TEAMS = [
  { id: "team_org", slug: "org", name: "Organisation", plan: "pro" },
  { id: "team_perso", slug: "perso", name: "Personnel", plan: "hobby" },
];
const mem = memoryForge({ account: "org" });
const F = mem.module.meta.ciLayout;
const deployFile = `${F.workflows}/${F.files.production}`;
const repoIn = (repo) => mem.state.repos.get(repo.toLowerCase()) ?? mem.seed(repo);
const unreadable = new Set();
const forgeModule = {
  ...mem.module,
  provider: "memoire",
  async readFile(repo, path, o) {
    if (unreadable.has(repo)) throw new Error(`${repo} refused`);
    return mem.module.readFile(repo, path, o);
  },
};
const forge = { provider: "memoire", module: forgeModule };
const cli = (v, argv, { space = "team_org", module = vercel, withForge = forge } = {}) =>
  host.runCli([...argv, "--project-dir", dir], {
    module,
    credential: () => TOKEN,
    fetchImpl: v.fetch,
    options: { noLocalCli: true, retryDelays: [0], pollSeconds: 0, ...(space ? { defaultScope: () => space, defaultScopeSource: "the organisation" } : {}) },
    ...(withForge ? { forge: withForge } : {}),
  });

try {
  const v = fakeVercel({ token: TOKEN, teams: TEAMS, gitNamespaces: [{ provider: "github", id: 11, installationId: 4242, isAccessRestricted: false, ownerType: "team", slug: "atelier", name: "atelier" }] });
  const link = (org, repo, type = "memoire") => ({ type, repoId: 7, org, repo });
  repoIn("org/double").files.set(deployFile, { content: "on: push\n# PROD_ALLOWLIST\n", sha: "s1" });
  repoIn("org/seul");
  repoIn("quelquun/dehors");
  repoIn("org/illisible").files.set(deployFile, { content: "x", sha: "s2" });
  unreadable.add("org/illisible");
  v.project({ name: "double", accountId: "team_org", link: link("org", "double") });
  v.project({ name: "seul", accountId: "team_org", link: link("org", "seul") });
  v.project({ name: "dehors", accountId: "team_org", link: link("quelquun", "dehors") });
  v.project({ name: "autre-forge", accountId: "team_org", link: link("org", "autre-forge", "bitbucket") });
  v.project({ name: "illisible", accountId: "team_org", link: link("org", "illisible") });
  v.project({ name: "sans-lien", accountId: "team_org" });
  v.project({ name: "espace-perso", accountId: "team_perso", link: link("org", "espace-perso") });

  const r = await cli(v, ["repository-links"]);
  const of = (name) => r.out.sites?.find((s) => s.name === name);
  check("la lecture répond, avec le compte de la forge", r.code === 0 && r.out.status === "ok" && r.out.account === "org", JSON.stringify(r.out));
  check("lié à un dépôt du compte qui porte l'automatisme de mise en ligne : bypass", of("double")?.state === "bypass" && of("double")?.linked === "org/double", JSON.stringify(of("double")));
  check("lié à un dépôt sans cet automatisme : git-only, c'est le lien qui le publie", of("seul")?.state === "git-only", JSON.stringify(of("seul")));
  check("lié hors du compte : elsewhere", of("dehors")?.state === "elsewhere" && of("dehors")?.linked === "quelquun/dehors", JSON.stringify(of("dehors")));
  check("lié chez une autre forge : elsewhere", of("autre-forge")?.state === "elsewhere", JSON.stringify(of("autre-forge")));
  check("un dépôt qui ne se lit pas : unread, jamais pris pour un état", of("illisible")?.state === "unread" && /refused/.test(of("illisible")?.reason ?? ""), JSON.stringify(of("illisible")));
  check("un site sans lien n'est pas listé", !of("sans-lien"));
  check("seul l'espace choisi est lu", !of("espace-perso"));
  check("les comptes par état", r.out.counts?.bypass === 1 && r.out.counts?.["git-only"] === 1 && r.out.counts?.elsewhere === 2 && r.out.counts?.unread === 1, JSON.stringify(r.out.counts));
  check("rien n'est écrit chez l'hébergeur", !v.calls.some((c) => c.method !== "GET"), JSON.stringify(v.calls.filter((c) => c.method !== "GET")));
  check("rien n'est écrit chez la forge", !mem.state.calls.some(([verb]) => /^(put|write|remove|delete|create)/i.test(verb)), JSON.stringify(mem.state.calls.map((c) => c[0])));

  const compte = await cli(v, ["repository-links", "--account", "quelquun"]);
  check("--account désigne le compte comparé", compte.out.sites.find((s) => s.name === "dehors")?.state === "git-only", JSON.stringify(compte.out.sites));

  const indecis = await cli(v, ["repository-links"], { space: null });
  check("plusieurs espaces et aucun choisi : undecided, rien n'est listé", indecis.code === 0 && indecis.out.status === "undecided" && indecis.out.sites.length === 0, JSON.stringify(indecis.out));

  v.fail("GET", /^\/v9\/projects\/prj_/, 500, { times: 1 });
  const panne = await cli(v, ["repository-links"]);
  check("un site qui ne se lit pas est dit unread, et la lecture continue", panne.code === 0 && panne.out.sites.some((s) => s.state === "unread" && s.linked === null) && panne.out.sites.some((s) => s.state === "bypass"), JSON.stringify(panne.out.sites));

  // Un hébergeur qui ne relie aucun dépôt n'a rien à dire : ses sites ne portent pas de lien.
  const sansLien = { ...scaleway, meta: scaleway.meta, scope: undefined, listApps: async () => [{ id: "a", name: "a", scope: null }], findApp: async () => ({ id: "a", name: "a", scope: null }) };
  const scw = await host.runCli(["repository-links", "--project-dir", dir], { module: sansLien, credential: () => "cle", options: {}, forge });
  check("un hébergeur qui ne relie aucun dépôt : rien à faire", scw.code === 0 && scw.out.status === "ok" && scw.out.sites.length === 0, JSON.stringify(scw.out));

  // repository-app : la page de la forge, pour élargir ou pour retirer.
  const a = await cli(v, ["repository-app", "--account", "atelier"], { withForge: { provider: "github", module: { ...forgeModule, appInstallationPage: ({ installationId }) => `https://forge/${installationId}` } } });
  check("une application installée : la page de la forge où la retirer", a.code === 0 && a.out.state === "installed" && /^https:\/\/forge\//.test(a.out.configureUrl ?? ""), JSON.stringify(a.out));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks}${failures ? `, ${failures} en échec` : ""}`);
process.exit(failures ? 1 : 0);
