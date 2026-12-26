#!/usr/bin/env node
// test-repository-kind.mjs - A project's repository in its resource registry and in the dependency
// check, the same in every harness: the forge contract's neutral kind (`repository`, with its
// provider), the origin read by the contract's one analysis (a dot kept in a name), and only at a
// host of the project's forge. The Enterprise harnesses had been left with the older kind (`github-repo`,
// a remote found by a regex on github.com) when the solo moved, at step 3a and 3b of lot 7; ported
// in 4e-2.
//
// Against real git folders made here, with no remote ever reached: nothing is pushed, nothing read
// over the network, never the vault.
//
//   node tests/test-repository-kind.mjs

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = join(ROOT, "scripts");
const WORK = mkdtempSync(join(tmpdir(), "hv-genre-depot-"));
// The machine's own stack manifest is never read: a recette's home of its own.
const ENV = { ...process.env, HYPERVIBE_STACK_HOME: join(WORK, "home") };
delete ENV.HYPERVIBE_STACK_FORGE;

let checks = 0;
let failures = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 400)})` : ""}`);
}

const git = (dir, ...args) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", windowsHide: true });
const folder = (origin) => {
  const dir = mkdtempSync(join(WORK, "projet-"));
  git(dir, "init", "-q");
  if (origin) git(dir, "remote", "add", "origin", origin);
  return dir;
};
const lastJson = (r) => {
  try {
    return JSON.parse(String(r.stdout).trim().split("\n").pop());
  } catch {
    return { raw: `${r.stdout}${r.stderr}` };
  }
};
const manifest = (...args) => spawnSync(process.execPath, [join(SCRIPTS, "manifest", "manifest.mjs"), ...args], { encoding: "utf8", env: ENV, windowsHide: true });
const deps = (dir) => lastJson(spawnSync(process.execPath, [join(SCRIPTS, "check-deps.mjs"), "repository"], { cwd: dir, encoding: "utf8", env: ENV, windowsHide: true }));

try {
  console.log("── Le registre des ressources du projet ──");
  const adopted = lastJson(manifest("adopt", "--project-dir", folder("https://github.com/acme/mon-site.fr.git")));
  const repo = (adopted.found ?? []).map((f) => f.resource).find((r) => r.kind === "repository");
  check("le dépôt d'un dossier est adopté sous le genre neutre, avec son fournisseur, le point gardé", repo?.name === "acme/mon-site.fr" && repo.provider === "github", JSON.stringify(adopted));
  check("... lu par l'analyse unique, en ssh aussi", (lastJson(manifest("adopt", "--project-dir", folder("git@github.com:acme/autre.git"))).found ?? []).some((f) => f.resource.kind === "repository" && f.resource.name === "acme/autre"));
  const elsewhere = lastJson(manifest("adopt", "--project-dir", folder("https://forge.ailleurs.example/acme/site.git")));
  check("un dépôt qui n'est pas chez la forge du projet n'est pas inscrit comme le sien", elsewhere.ok === true && !(elsewhere.found ?? []).some((f) => f.resource.kind === "repository"), JSON.stringify(elsewhere));
  const added = manifest("add", "--project-dir", folder("https://github.com/acme/x.git"), "--kind", "repository", "--name", "acme/x", "--field", "provider=github", "--added-by", "recette");
  check("le genre neutre est connu du registre (aucun avertissement)", added.status === 0 && !/unknown kind/.test(added.stdout), added.stdout);
  const legacy = manifest("add", "--project-dir", folder("https://github.com/acme/y.git"), "--kind", "github-repo", "--name", "acme/y", "--added-by", "recette");
  check("... l'ancien genre aussi, parce que le module de la forge le déclare (un projet plus ancien)", legacy.status === 0 && !/unknown kind/.test(legacy.stdout), legacy.stdout);

  console.log("\n── Le contrôle du dépôt (check-deps.mjs repository) ──");
  const ours = deps(folder("https://github.com/acme/mon-site.fr.git"));
  check("un dossier qui pousse chez la forge du projet : le dépôt, son fournisseur, le point gardé", ours.repository?.ok === true && ours.repository.provider === "github" && ours.repository.nameWithOwner === "acme/mon-site.fr", JSON.stringify(ours));
  const far = deps(folder("https://forge.ailleurs.example/acme/site.git"));
  check("... un dossier qui pousse ailleurs n'est pas dit poussé chez elle", far.repository?.ok === false && /forge.ailleurs.example/.test(far.repository.reason ?? ""), JSON.stringify(far));
  const none = deps(folder(null));
  check("... un dossier sans origine le dit", none.repository?.ok === false, JSON.stringify(none));
  const old = deps(folder("https://github.com/acme/z.git"));
  check("l'ancien contrôle n'existe plus : son nom est un contrôle inconnu", lastJson(spawnSync(process.execPath, [join(SCRIPTS, "check-deps.mjs"), "github-repo"], { cwd: folder("https://github.com/acme/z.git"), encoding: "utf8", env: ENV, windowsHide: true }))["github-repo"]?.ok === false && old.repository?.ok === true);

  console.log("\n── Revue finale 7.22 : l'adoption dit ce qu'elle n'a pas pu inscrire ──");
  {
    const said = (r, kind) => (r.notRecorded ?? []).find((n) => n.kind === kind);
    check("un dépôt qui pousse ailleurs est dit non inscrit, avec sa raison", said(elsewhere, "repository")?.name === "acme/site" && /forge\.ailleurs\.example/.test(said(elsewhere, "repository")?.reason ?? ""), JSON.stringify(elsewhere));
    // A folder whose stack manifest cannot be read: no module opens, and the database, the site and
    // the repository it holds are said, never left out in silence. The connection is assembled when
    // the recette runs (a secret scanner reads the source), and only its host may come out.
    const broken = folder("https://github.com/acme/casse.git");
    mkdirSync(join(broken, ".hypervibe"), { recursive: true });
    writeFileSync(join(broken, ".hypervibe", "stack.json"), "{ illisible");
    const secret = ["mdp", "-de-", "recette"].join("");
    writeFileSync(join(broken, ".env"), `DATABASE_URL=${["postgresql://", "lecteur", ":", secret, "@", "base.exemple.test", ":5432/app"].join("")}\n`);
    const r = manifest("adopt", "--project-dir", broken);
    const out = lastJson(r);
    check("un manifeste de pile illisible : l'adoption répond, et nomme la base (par son hôte), le site et le dépôt qu'elle n'a pas pu inscrire, chacun avec sa raison", out.ok === true && said(out, "db-database")?.name === "base.exemple.test" && Boolean(said(out, "db-database")?.reason) && Boolean(said(out, "host-app")?.reason) && said(out, "repository")?.name === "acme/casse", JSON.stringify(out));
    check("... sans jamais la connexion", !`${r.stdout}${r.stderr}`.includes(secret));
    const plain = lastJson(manifest("adopt", "--project-dir", folder(null)));
    check("... et un dossier sans rien à adopter ne dit rien de plus", plain.ok === true && !(plain.notRecorded ?? []).length, JSON.stringify(plain));
  }
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} vérifications`);
if (failures) process.exit(1);
