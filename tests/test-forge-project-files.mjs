#!/usr/bin/env node
// test-forge-project-files.mjs - What the harness reads and writes of a project's automations, in
// the project's own folder, wherever its forge keeps them (lot 7, step 7a): the facade's
// `automations` (whether a folder is an organisation's project, and whether it carries the
// automation that reads the host's values) and `tests-automation` (/add-test's automation, with the
// one file a forge reads to find it where it reads one), against GitHub's module and GitLab's, chosen
// by the project's own stack manifest. No forge is asked, no key, no network.
//
// What it holds: a forge's folder is never written by hand, in a skill or in a script; an
// organisation's project is told the same way at both forges; the recette's automation runs at every
// push, in the app's folder, with a key that can only read; a copy the person edited is never
// replaced without their word, an older copy of the harness's is; a root file of the person's own
// that does not include the harness's automations is said, never replaced; and (step 7c) a forge
// is acted on through its facade only, never by its command line or its API in a skill or a script.
//
//   node tests/test-forge-project-files.mjs

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts");
const ROOT = join(SCRIPTS, "..");
const imp = (...p) => import(pathToFileURL(join(SCRIPTS, ...p)).href);
const { runCli, writeTestsAutomation } = await imp("forge", "forge.mjs");
const { untouchedShipped, workingDirOf } = await imp("forge", "contract.mjs");
const github = await imp("forge", "providers", "github", "index.mjs");
const gitlab = await imp("forge", "providers", "gitlab", "index.mjs");
const { EXIT } = await imp("stack", "contract.mjs");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 400)})` : ""}`);
}
const show = (v) => JSON.stringify(v);
async function failure(p) {
  try {
    await p;
    return null;
  } catch (e) {
    return e;
  }
}

const work = mkdtempSync(join(tmpdir(), "hv-project-files-"));
let n = 0;
/** A project's folder: a git repository (unless asked otherwise), its forge chosen by its own
 *  stack manifest (the default forge when none). */
function project({ forge = null, git = true } = {}) {
  const dir = join(work, `projet-${(n += 1)}`);
  mkdirSync(dir, { recursive: true });
  if (git) spawnSync("git", ["init", "--quiet"], { cwd: dir, windowsHide: true });
  if (forge) {
    mkdirSync(join(dir, ".hypervibe"), { recursive: true });
    writeFileSync(join(dir, ".hypervibe", "stack.json"), JSON.stringify({ forge }));
  }
  return dir;
}
const put = (dir, path, text = "x\n") => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const cli = async (args) => runCli(args, { module: explosive });
/** A forge module that refuses to be opened: a verb that never needs the forge proves it, by never
 *  touching it. */
const explosive = new Proxy({}, { get: (_, k) => (k === "then" ? undefined : () => { throw new Error(`the forge was opened (${String(k)})`); }) });

try {
  // ── 1. automations: an organisation's project, told the same way at both forges ──
  console.log("\n=== automations: where the project's forge keeps its automations, and which are there ===\n");
  {
    const plain = project({ git: false });
    const p = await cli(["automations", "--project-dir", plain]);
    check("hors de tout depot : pas un projet d'organisation, et rien ne l'invente", p.code === 0 && p.out.root === null && p.out.organisation === false, show(p));
    put(plain, `${github.meta.ciLayout.workflows}/${github.meta.ciLayout.files.production}`);
    const loose = await cli(["automations", "--project-dir", plain]);
    check("... meme quand un automatisme de deploiement y traine : sans depot git, pas de projet", loose.out.production?.present === true && loose.out.organisation === false, show(loose.out));

    const gh = project();
    const empty = await cli(["automations", "--project-dir", gh]);
    check("un depot sans automatisme : pas un projet d'organisation", empty.code === 0 && empty.out.organisation === false && empty.out.production?.present === false, show(empty));
    check("... et la forge par defaut dit ou elle les garderait (son module, jamais un dossier ecrit a la main)", empty.out.production?.path === `${github.meta.ciLayout.workflows}/${github.meta.ciLayout.files.production}`, show(empty.out));
    put(gh, `${github.meta.ciLayout.workflows}/${github.meta.ciLayout.files.production}`);
    const org = await cli(["automations", "--project-dir", gh]);
    check("son automatisme de deploiement la : un projet d'organisation", org.out.organisation === true && org.out.read?.present === false, show(org.out));
    put(gh, `${github.meta.ciLayout.workflows}/${github.meta.ciLayout.files.read}`);
    const read = await cli(["automations", "--project-dir", gh]);
    check("... et celui qui lit les valeurs de l'hebergeur, dit present", read.out.read?.present === true && read.out.read.path === `${github.meta.ciLayout.workflows}/${github.meta.ciLayout.files.read}`, show(read.out));
    mkdirSync(join(gh, "apps", "web"), { recursive: true });
    const deep = await cli(["automations", "--project-dir", join(gh, "apps", "web")]);
    check("depuis un sous-dossier du projet : la racine du depot, et le meme verdict", deep.out.organisation === true && deep.out.root !== null && existsSync(join(deep.out.root, ".git")), show(deep.out));

    const gl = project({ forge: "gitlab" });
    put(gl, `${github.meta.ciLayout.workflows}/${github.meta.ciLayout.files.production}`);
    const wrongPlace = await cli(["automations", "--project-dir", gl]);
    check("chez GitLab, un fichier au dossier d'une autre forge ne fait pas un projet d'organisation", wrongPlace.out.organisation === false && wrongPlace.out.production?.path === `${gitlab.meta.ciLayout.workflows}/${gitlab.meta.ciLayout.files.production}`, show(wrongPlace.out));
    put(gl, `${gitlab.meta.ciLayout.workflows}/${gitlab.meta.ciLayout.files.production}`);
    put(gl, `${gitlab.meta.ciLayout.workflows}/${gitlab.meta.ciLayout.files.read}`);
    const glOrg = await cli(["automations", "--project-dir", gl]);
    check("... la ou GitLab les garde, si", glOrg.out.organisation === true && glOrg.out.read?.present === true && glOrg.out.read.path === `${gitlab.meta.ciLayout.workflows}/${gitlab.meta.ciLayout.files.read}`, show(glOrg.out));
    // Un projet que l'ordinateur du collaborateur met en ligne (decision du 30/11/2026) : son depot ne porte
    // aucun automatisme de deploiement, sa marque est le manifeste du projet (banc du 11/12/2026 : /bootstrap
    // du collaborateur refusait un tel projet).
    const stack = (dir, o) => {
      mkdirSync(join(dir, ".hypervibe"), { recursive: true });
      writeFileSync(join(dir, ".hypervibe", "stack.json"), JSON.stringify(o));
    };
    const euro = project();
    stack(euro, { host: { provider: "scaleway" }, forge: { provider: "forgejo" } });
    const computer = await cli(["automations", "--project-dir", euro]);
    check("un depot sans automatisme dont l'hebergeur construit le site : son manifeste en fait un projet d'organisation, mis en ligne depuis l'ordinateur", computer.code === 0 && computer.out.organisation === true && computer.out.publishes === "computer" && computer.out.production?.present === false && computer.out.manifest?.present === true, show(computer.out));
    const parDepot = project();
    stack(parDepot, { host: { provider: "vercel" }, forge: { provider: "github" } });
    const sansAutomatisme = await cli(["automations", "--project-dir", parDepot]);
    check("... le meme manifeste chez un hebergeur que le depot publie, sans son automatisme : pas un projet d'organisation", sansAutomatisme.out.organisation === false && sansAutomatisme.out.publishes === null && sansAutomatisme.out.manifest?.present === true, show(sansAutomatisme.out));
    const horsDepot = project({ git: false });
    stack(horsDepot, { host: { provider: "scaleway" }, forge: { provider: "forgejo" } });
    const sansGit = await cli(["automations", "--project-dir", horsDepot]);
    check("... et hors de tout depot git, ce manifeste ne fait pas un projet", sansGit.out.organisation === false && sansGit.out.root === null, show(sansGit.out));
    check("... un depot que ses automatismes publient se dit par le depot", org.out.publishes === "repository" && empty.out.publishes === null, show(org.out));
    check("aucune forge n'est ouverte pour le dire (ni identite, ni cle, ni reseau)", [p, empty, org, read, deep, wrongPlace, glOrg, computer, sansAutomatisme, sansGit].every((r) => r.code === 0), show([p, empty].map((r) => r.out)));
  }

  // ── 2. the recette's automation, at each forge ─────────────────────────────
  console.log("\n=== the recette's automation, written by each forge's module ===\n");
  {
    const a = github.testsAutomation({ workingDir: "apps/web" });
    check("chez GitHub : son fichier dans le dossier de ses automatismes", a.path === `${github.meta.ciLayout.workflows}/tests.yml`, a.path);
    check("... a chaque envoi et chaque demande, dans le dossier de l'app, sa cle limitee a la lecture, son temps borne", /^on:\n\s+push:\n\s+pull_request:/m.test(a.content) && /working-directory: apps\/web$/m.test(a.content) && /^permissions:\n\s+contents: read$/m.test(a.content) && /timeout-minutes: 20/.test(a.content) && /persist-credentials: false/.test(a.content), a.content.slice(0, 300));
    check("... les tests puis le cahier de recette", /run: pnpm test/.test(a.content) && /run: node scripts\/check-recette\.mjs/.test(a.content) && !/\{\{/.test(a.content));
    const b = gitlab.testsAutomation({ workingDir: "apps/web" });
    check("chez GitLab : un fichier du dossier que son fichier racine inclut", b.path === `${gitlab.meta.ciLayout.workflows}/tests.yml`, b.path);
    check("... a chaque envoi, dans le dossier de l'app, son temps borne, la cle du passage jamais laissee dans la copie", /\$CI_PIPELINE_SOURCE == "push"/.test(b.content) && /- cd "apps\/web"/.test(b.content) && /timeout: 20 minutes/.test(b.content) && /FF_GIT_URLS_WITHOUT_TOKENS: "true"/.test(b.content) && /^\s+stage: test$/m.test(b.content), b.content);
    check("... les tests puis le cahier de recette", /- pnpm test/.test(b.content) && /- node scripts\/check-recette\.mjs/.test(b.content) && !/\{\{/.test(b.content));
    const refused = [];
    for (const mod of [github, gitlab]) for (const bad of ["../x", "a b", "/abs", "apps/../web", ""]) if ((await failure((async () => mod.testsAutomation({ workingDir: bad }))()))?.code !== EXIT.ERROR) refused.push(`${mod.meta.provider}:${bad}`);
    check("un dossier qui remonte, ou qu'un fichier de la forge lirait comme autre chose, est refuse", refused.length === 0 && workingDirOf("apps/web/") === "apps/web", refused.join(", "));
  }

  // ── 3. tests-automation: written into the project's folder ────────────────
  console.log("\n=== tests-automation: written in the project's folder, never over what the person edited ===\n");
  {
    const gh = project();
    const w = await cli(["tests-automation", "--web-dir", ".", "--project-dir", gh]);
    const file = `${github.meta.ciLayout.workflows}/tests.yml`;
    check("chez GitHub : l'automatisme ecrit, sans fichier racine (GitHub lit tout son dossier)", w.code === 0 && show(w.out.files) === show([{ path: file, state: "written" }]), show(w));
    check("... marque par le harnais, et jamais demande a une forge", untouchedShipped(readFileSync(join(gh, file), "utf8")), readFileSync(join(gh, file), "utf8").slice(0, 120));
    const again = await cli(["tests-automation", "--web-dir", ".", "--project-dir", gh]);
    check("relance : deja tel que le harnais l'ecrit", show(again.out.files) === show([{ path: file, state: "current" }]), show(again.out));

    const old = project();
    put(old, file, github.testsAutomation({ workingDir: "." }).content);
    const up = await cli(["tests-automation", "--web-dir", ".", "--project-dir", old]);
    check("la copie d'avant, que le harnais ecrivait sans marque, est remplacee", show(up.out.files) === show([{ path: file, state: "replaced" }]) && untouchedShipped(readFileSync(join(old, file), "utf8")), show(up.out));

    const mine = project();
    put(mine, file, "name: la mienne\n");
    const kept = await cli(["tests-automation", "--web-dir", ".", "--project-dir", mine]);
    check("la version de la personne est gardee, et dite", show(kept.out.files) === show([{ path: file, state: "customised" }]) && readFileSync(join(mine, file), "utf8") === "name: la mienne\n", show(kept.out));
    const forced = await cli(["tests-automation", "--web-dir", ".", "--replace-customised", "--project-dir", mine]);
    check("... remplacee seulement sur sa parole", show(forced.out.files) === show([{ path: file, state: "replaced" }]) && untouchedShipped(readFileSync(join(mine, file), "utf8")), show(forced.out));

    const gl = project({ forge: "gitlab" });
    const g = await cli(["tests-automation", "--web-dir", "apps/web", "--project-dir", gl]);
    const glFile = `${gitlab.meta.ciLayout.workflows}/tests.yml`;
    const root = gitlab.ciRoot().path;
    check("chez GitLab : l'automatisme, et le fichier racine qui l'inclut", g.code === 0 && show(g.out.files) === show([{ path: glFile, state: "written" }, { path: root, state: "written" }]), show(g));
    check("... le fichier racine tel que le module l'ecrit", readFileSync(join(gl, root), "utf8") === gitlab.ciRoot().content, readFileSync(join(gl, root), "utf8").slice(0, 120));

    const ownRoot = project({ forge: "gitlab" });
    put(ownRoot, root, `# le mien\n${gitlab.ciRoot().content.split("\n").slice(1).join("\n")}`);
    const keep = await cli(["tests-automation", "--web-dir", ".", "--project-dir", ownRoot]);
    check("un fichier racine de la personne qui inclut les automatismes du harnais est garde", keep.out.files?.find((f) => f.path === root)?.state === "kept" && !keep.out.procedure, show(keep.out));
    const lacking = project({ forge: "gitlab" });
    put(lacking, root, "stages:\n  - test\n");
    const rev = await cli(["tests-automation", "--web-dir", ".", "--project-dir", lacking]);
    check("un fichier racine de la personne qui ne les inclut pas est dit, jamais remplace, avec la marche a suivre", rev.out.files?.find((f) => f.path === root)?.state === "review" && /#automations$/.test(rev.out.procedure ?? "") && readFileSync(join(lacking, root), "utf8") === "stages:\n  - test\n", show(rev.out));

    const bad = project();
    const r = await cli(["tests-automation", "--web-dir", "../ailleurs", "--project-dir", bad]);
    check("un dossier de l'app refuse : rien n'est ecrit", r.code === EXIT.ERROR && !existsSync(join(bad, github.meta.ciLayout.workflows)), show(r));
    const direct = await writeTestsAutomation(project(), { workingDir: ".", module: github });
    check("la facade ecrit avec le module qu'on lui donne (une recette, un banc)", direct.files?.[0]?.state === "written", show(direct));
  }

  // ── 4. the keys of every forge, for a last-resort scan ─────────────────────
  console.log("\n=== the keys of every forge, as their modules say them, for a scan that must catch one ===\n");
  {
    const { tokenShapes } = await imp("forge", "forge.mjs");
    const shapes = await tokenShapes();
    const net = new RegExp(shapes.join("|"));
    const fake = (prefix, n) => `${prefix}${"A1b2C3d4".repeat(8).slice(0, n)}`;
    check("les cles de GitHub sont reconnues (classique, fine, celles d'une application)", ["ghp_", "github_pat_", "gho_", "ghs_"].every((p) => net.test(`x ${fake(p, 36)} y`)), shapes.join(" | "));
    check("... celles de GitLab aussi (personnelle, de projet ou de groupe, de deploiement)", ["glpat-", "gldt-"].every((p) => net.test(`x ${fake(p, 20)} y`)), shapes.join(" | "));
    check("... chacune declaree par son module, jamais par la facade", shapes.length >= 2 && shapes.every((s) => github.meta.secret.shapes.includes(s) || gitlab.meta.secret.shapes.includes(s)), shapes.join(" | "));
    check("un texte ordinaire ne ressemble a aucune", !net.test("une phrase sans cle, glpat- trop court, ghp_court"), "un faux positif");
    const serve = existsSync(join(SCRIPTS, "dashboard", "serve.mjs")) ? readFileSync(join(SCRIPTS, "dashboard", "serve.mjs"), "utf8") : null;
    if (serve !== null) check("le dernier filet du tableau de bord compose les cles de chaque forge, et n'en ecrit aucune", /\.\.\.\(await tokenShapes\(\)\)/.test(serve) && !/ghp_|github_pat_|glpat/.test(serve), serve.match(/.*(?:ghp_|github_pat_|glpat).*/)?.[0]);
  }

  // ── 4b. the key of every forge, for /delete-project (lot 7, step 7c) ───────
  console.log("\n=== the key of every forge, its names and the page where it is revoked, as its module says them ===\n");
  {
    const { forgeKeys } = await imp("forge", "forge.mjs");
    const keys = await forgeKeys();
    const modules = { github, gitlab };
    check("chaque forge livree donne les noms de sa cle et la page ou on la revoque", keys.length === 2 && Boolean(keys.find((k) => k.provider === "github")) && Boolean(keys.find((k) => k.provider === "gitlab")), show(keys));
    check("... ses noms sont ceux sous lesquels son module lit une cle, rien de plus", keys.every((k) => show(k.names) === show(modules[k.provider]?.meta.secret.env)), show(keys));
    const atHome = (k) => {
      try {
        const u = new URL(k.keysPage);
        return u.protocol === "https:" && modules[k.provider].meta.hosts.includes(u.hostname);
      } catch {
        return false;
      }
    };
    check("... sa page est chez la forge elle-meme (un de ses hotes), en https", keys.every(atHome), show(keys));
  }

  // ── 5. what the skills and the scripts no longer write by hand ─────────────
  console.log("\n=== no forge's folder written by hand: the skills ask the facade ===\n");
  {
    const read = (...p) => (existsSync(join(ROOT, ...p)) ? readFileSync(join(ROOT, ...p), "utf8").replace(/\r\n/g, "\n") : null);
    check("le gabarit de la recette vit dans le module de la forge, plus dans les gabarits du harnais", !existsSync(join(ROOT, "templates", "tests", "tests.yml")) && existsSync(join(SCRIPTS, "forge", "providers", "github", "workflows", "tests.yml")));
    const addTest = read("skills", "add-test", "SKILL.md");
    if (addTest !== null) {
      check("/add-test pose l'automatisme par la facade, et n'envoie que les fichiers qu'elle a ecrits", /forge\.mjs" tests-automation --web-dir "<WEB_DIR>"/.test(addTest) && /<each path of files\[\] from tests-automation>/.test(addTest) && !/\.github/.test(addTest), addTest.match(/.*\.github.*/)?.[0]);
      check("... et ne remplace la version de la personne que sur sa parole", /`customised`[^\n]*--replace-customised/.test(addTest));
    }
    const bootstrap = read("skills", "bootstrap", "SKILL.md");
    const pull = read("skills", "pull-project-secrets", "SKILL.md");
    const sync = read("skills", "_sync-branch", "SKILL.md");
    if (pull !== null && sync !== null) {
      // The collaborator's three skills that told an organisation's project by GitHub's folder.
      check("/bootstrap reconnait un projet d'organisation par la facade, a toutes les forges", /forge\.mjs" automations/.test(bootstrap ?? "") && /`organisation: false`/.test(bootstrap ?? "") && !/\.github\/workflows/.test(bootstrap ?? ""), bootstrap?.match(/.*\.github\/workflows.*/)?.[0]);
      check("/pull-project-secrets lit la presence de l'automatisme de lecture par la facade", /forge\.mjs" automations/.test(pull) && /`read\.present: false`/.test(pull) && !/\.github\/workflows/.test(pull), pull.match(/.*\.github\/workflows.*/)?.[0]);
      check("_sync-branch aussi, et se tait hors d'un projet d'organisation", /forge\.mjs" automations/.test(sync) && /`organisation: false` → this is not an organisation project: return silently/.test(sync) && !/\.github\/workflows/.test(sync), sync.match(/.*\.github\/workflows.*/)?.[0]);
      const snapshot = read("scripts", "save-project", "build-snapshot.mjs") ?? "";
      check("/save-project du collaborateur lit ou sont les automatismes par la facade, jamais un dossier compose", /automationsOf\(PROJECT_DIR\)/.test(snapshot) && !/"\.github"/.test(snapshot), snapshot.match(/.*"\.github".*/)?.[0]);
    }
  }

  // ── 6. a forge is acted on through its facade only (lot 7, step 7c) ─────────
  // The ratchet excuses a whole file for naming a forge (a sign-in, a download): never for acting on
  // it. This net holds what the excuse no longer sees, in every skill and script outside the forge's
  // modules: neither a forge's command line nor its API. The one download read from an API (the
  // releases of gitleaks, which /start-hypervibe-code installs) is named.
  console.log("\n=== a forge is acted on through its facade only: no skill or script calls its command line or its API ===\n");
  {
    const ACTS = /\b(?:gh|glab) (?:api|repo|pr|mr|run|ci|variable|secret|release|workflow|auth|issue|label|ssh-key|gpg-key|org|project|schedule)\b|api\.github\.com(?!\/repos\/gitleaks\/gitleaks\/releases\/)|gitlab\.com\/api\//;
    const walk = (dir, prefix = "", out = []) => {
      for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name === ".git") continue;
        const rel = prefix ? `${prefix}/${name}` : name;
        if (statSync(join(dir, name)).isDirectory()) walk(join(dir, name), rel, out);
        else out.push(rel);
      }
      return out;
    };
    const scanned = (rel) => (/^skills\/[^/]+\/SKILL\.md$/.test(rel) || (/^scripts\/.+\.(mjs|js)$/.test(rel) && !rel.startsWith("tests/"))) && !rel.startsWith("scripts/forge/providers/");
    const files = walk(ROOT).filter(scanned);
    const acting = files.filter((rel) => ACTS.test(readFileSync(join(ROOT, rel), "utf8")));
    check("aucune skill ni aucun script hors des modules de la forge n'appelle sa ligne de commande ou son API, les fichiers excuses par le cliquet compris", files.length > 50 && acting.length === 0, acting.join(", "));
    check("... et le filet voit ce qu'il cherche", ACTS.test('gh api "repos/o/r"') && ACTS.test("glab mr merge 3") && ACTS.test("curl https://api.github.com/user") && !ACTS.test("https://api.github.com/repos/gitleaks/gitleaks/releases/latest") && !ACTS.test("the gh command line"));
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log("\n── Revue finale 2.10 : la sauvegarde récupère les branches des autres, et n'en perd aucune ──");
if (existsSync(join(SCRIPTS, "save-project", "build-snapshot.mjs"))) {
  // Every harness that backs a project up (the solo, the collaborator): the collaborator's had no fetch.
  const snapshotCode = readFileSync(join(SCRIPTS, "save-project", "build-snapshot.mjs"), "utf8");
  const at = snapshotCode.indexOf("fetchBeforeBundle(PROJECT_DIR)");
  // The bundle is made by _code.mjs (saveCode) where the harness has it, in place otherwise.
  const codeFile = join(SCRIPTS, "save-project", "_code.mjs");
  const apart = existsSync(codeFile) && readFileSync(codeFile, "utf8").includes('"bundle", "create"');
  const bundled = snapshotCode.indexOf(apart ? "= saveCode({" : '"bundle", "create"');
  check("/save-project récupère les branches du dépôt AVANT le paquet du code, dans ce harnais aussi", existsSync(join(SCRIPTS, "save-project", "_fetch.mjs")) && at > 0 && at < bundled);
  if (existsSync(join(SCRIPTS, "save-project", "_fetch.mjs"))) {
    const { fetchBeforeBundle } = await imp("save-project", "_fetch.mjs");
    const work = mkdtempSync(join(tmpdir(), "hv-fetch-"));
    const g = (dir, ...args) => spawnSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.name=Recette", "-c", "user.email=recette@example.com", "-C", dir, ...args], { encoding: "utf8", windowsHide: true });
    const bare = mkdtempSync(join(work, "origine-"));
    g(bare, "init", "-q", "--bare");
    const seed = mkdtempSync(join(work, "graine-"));
    g(seed, "init", "-q");
    writeFileSync(join(seed, "lisez-moi.md"), "un\n");
    g(seed, "add", "lisez-moi.md");
    g(seed, "commit", "-q", "-m", "premier");
    g(seed, "push", "-q", bare, "HEAD:refs/heads/main");
    g(seed, "push", "-q", bare, "HEAD:refs/heads/ancienne");
    const clone = mkdtempSync(join(work, "clone-"));
    spawnSync("git", ["-c", "core.hooksPath=/dev/null", "clone", "-q", bare, clone], { encoding: "utf8", windowsHide: true });
    g(seed, "push", "-q", bare, "HEAD:refs/heads/travail-de-carla");
    g(seed, "push", "-q", bare, ":refs/heads/ancienne");
    const f = fetchBeforeBundle(clone);
    const bundle = join(work, "paquet.bundle");
    g(clone, "bundle", "create", bundle, "--all");
    const heads = spawnSync("git", ["bundle", "list-heads", bundle], { encoding: "utf8", windowsHide: true }).stdout ?? "";
    check("une branche poussée par un autre depuis le dernier fetch entre dans le paquet", f.fetched === true && /refs\/remotes\/origin\/travail-de-carla/.test(heads), `${show(f)} | ${heads}`);
    check("... et une branche que le clone avait, supprimée depuis sur le dépôt, y reste (jamais --prune)", /refs\/remotes\/origin\/ancienne/.test(heads), heads);
    rmSync(work, { recursive: true, force: true });
  }
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.log(`${failures} ECHEC(S)`);
  process.exit(1);
}
