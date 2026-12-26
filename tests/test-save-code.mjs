#!/usr/bin/env node
// test-save-code.mjs - Nothing of a project's code is lost in its backup, and whatever is missing
// is said (22/12/2026). scripts/save-project/build-snapshot.mjs is played for real on throwaway git
// repositories, its zip is opened on the disk, and the project is rebuilt from it: the history, the
// uncommitted changes, the untracked files and every stash.
//
// What it holds: an accented name is copied (git writes it escaped unless asked otherwise); a
// changed binary file and a diff above 1 MB come back identical; three stashes come back in their
// order, with their untracked files; an untracked file above the limit makes the step `partial` and
// is named in the report, in the archive and in its MANIFEST.md; the project's own repository keeps
// no trace of the backup; the conversations of another project whose name only resembles this one
// stay out of the archive, those of its worktrees and folders are in it.
//
// No network, no account, no vault: a home folder of its own.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WORK = realpathSync.native(mkdtempSync(join(tmpdir(), "hv-save-code-")));
const HOME = join(WORK, "maison");
mkdirSync(HOME);
const ENV = {
  ...process.env,
  HOME,
  USERPROFILE: HOME,
  APPDATA: join(HOME, "appdata"),
  LOCALAPPDATA: join(HOME, "localappdata"),
  HYPERVIBE_STACK_HOME: HOME,
  NODE_OPTIONS: `--import ${new URL("./_no-real-vault.mjs", import.meta.url).href}`,
  GIT_CONFIG_NOSYSTEM: "1",
};

let checks = 0;
let failures = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 600)})` : ""}`);
}

const gitIn = (dir) => (...args) => {
  const r = spawnSync("git", ["-c", "user.name=Recette", "-c", "user.email=recette@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir, env: ENV, encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
};
let n = 0;
function repository(files = {}) {
  n += 1;
  const dir = join(WORK, `depot-${n}`, "atelier");
  mkdirSync(dir, { recursive: true });
  const git = gitIn(dir);
  git("init", "-q", "-b", "main");
  const all = { "package.json": '{"name":"atelier"}\n', ".gitignore": ".env\n", ...files };
  for (const [name, content] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  writeFileSync(join(dir, ".env"), "CLE=valeur\n");
  git("add", ...Object.keys(all));
  git("commit", "-q", "-m", "premier");
  return { dir, git };
}

/** The archive written on the disk, as the person would open it. */
function extract(zipPath, into) {
  const buf = readFileSync(zipPath);
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  let at = buf.readUInt32LE(end + 16);
  for (let i = buf.readUInt16LE(end + 10); i > 0; i -= 1) {
    const [size, name, extra, comment, local] = [buf.readUInt32LE(at + 20), buf.readUInt16LE(at + 28), buf.readUInt16LE(at + 30), buf.readUInt16LE(at + 32), buf.readUInt32LE(at + 42)];
    const path = join(into, buf.toString("utf8", at + 46, at + 46 + name).split("/").slice(1).join("/"));
    const from = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, inflateRawSync(buf.subarray(from, from + size)));
    at += 46 + name + extra + comment;
  }
  return into;
}
function save(dir, extra = ["--skip-memory"]) {
  const out = mkdtempSync(join(WORK, "sortie-"));
  const r = spawnSync(process.execPath, [join(ROOT, "scripts", "save-project", "build-snapshot.mjs"), "--project", "atelier", "--project-dir", dir, "--out", out, "--skip-db", "--skip-storage", ...extra], { cwd: dir, env: ENV, encoding: "utf8", windowsHide: true, timeout: 180000, maxBuffer: 64 * 1024 * 1024 });
  let report = null;
  try {
    report = JSON.parse(r.stdout);
  } catch {
    report = null;
  }
  const opened = report?.zipPath ? extract(report.zipPath, join(out, "ouvert")) : null;
  return { report, step: report?.steps?.["git-bundle"] ?? {}, at: (...p) => join(opened ?? out, ...p), stderr: r.stderr };
}
const text = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");

try {
  console.log("── Tout revient ──");
  {
    const before = randomBytes(5000);
    const { dir, git } = repository({ "logo.png": before, "grand.txt": "x\n", "a.txt": "un\n" });
    // Three stashes, the oldest first, one with an untracked file of its own.
    for (const k of [1, 2, 3]) {
      writeFileSync(join(dir, "a.txt"), `mis de côté ${k}\n`);
      if (k === 2) writeFileSync(join(dir, "brouillon é.txt"), "brouillon\n");
      git("stash", "push", "-q", "-u", "-m", `essai ${k}`);
    }
    const after = Buffer.concat([randomBytes(6000), Buffer.from([0, 0, 10, 13])]);
    writeFileSync(join(dir, "logo.png"), after);
    const large = Array.from({ length: 60000 }, (_, i) => `ligne ${i} du grand fichier de la recette`).join("\n");
    writeFileSync(join(dir, "grand.txt"), large);
    writeFileSync(join(dir, "idées d'été.md"), "un document jamais commité\n");
    mkdirSync(join(dir, "données"));
    writeFileSync(join(dir, "données", "à trier.csv"), "a;b\n");
    const refsBefore = git("for-each-ref") + git("stash", "list") + git("count-objects", "-v");

    const s = save(dir);
    check("rien ne manque au code : l'étape est « ok »", s.step.status === "ok" && s.step.missing === undefined, JSON.stringify(s.report?.incompleteSteps ?? s.stderr));
    check("les fichiers aux noms accentués sont copiés", text(s.at("code", "untracked", "idées d'été.md")) === "un document jamais commité\n" && text(s.at("code", "untracked", "données", "à trier.csv")) === "a;b\n" && s.step.untracked?.copied === 2, JSON.stringify(s.step));
    check("le dépôt de la personne ne garde aucune trace de la sauvegarde", git("for-each-ref") + git("stash", "list") + git("count-objects", "-v") === refsBefore);

    // Restored as MANIFEST.md says it.
    const clone = join(WORK, "restaure");
    gitIn(WORK)("clone", "-q", s.at("code", "repo.bundle"), clone);
    const back = gitIn(clone);
    let applied = "";
    try {
      back("apply", "--whitespace=nowarn", s.at("code", "working-changes.patch"));
    } catch (e) {
      applied = e.message;
    }
    check("le correctif s'applique sur le dépôt restauré", applied === "", applied);
    check("... le fichier binaire modifié revient à l'identique", readFileSync(join(clone, "logo.png")).equals(after));
    check("... et une modification de plus d'1 Mo aussi", large.length > 1048576 && text(join(clone, "grand.txt")) === large);
    back("checkout", "-q", "--", ".");
    let stashed = "";
    try {
      back("fetch", "-q", s.at("code", "stashes.bundle"), "refs/stashes/*:refs/stashes/*");
      const lines = text(s.at("code", "stashes.txt")).trim().split("\n");
      for (const line of lines.reverse()) {
        const [ref, , message] = line.split("\t");
        back("stash", "store", "-m", message, ref);
      }
      stashed = back("stash", "list");
    } catch (e) {
      stashed = e.message;
    }
    check("les trois stashes reviennent, dans leur ordre", /^stash@\{0\}: .*essai 3\nstash@\{1\}: .*essai 2\nstash@\{2\}: .*essai 1\n$/.test(stashed) && s.step.stashes === 3, stashed);
    let popped = "";
    try {
      back("stash", "apply", "-q", "stash@{1}");
      popped = text(join(clone, "a.txt")) + text(join(clone, "brouillon é.txt"));
    } catch (e) {
      popped = e.message;
    }
    check("... et le plus ancien que le dernier s'applique, son fichier non suivi compris", popped === "mis de côté 2\nbrouillon\n", popped);
    check("MANIFEST.md dit comment les remettre", /git stash store/.test(text(s.at("MANIFEST.md"))) && /refs\/stashes\/\*/.test(text(s.at("MANIFEST.md"))));
  }

  console.log("\n── Ce qui manque est dit ──");
  {
    const { dir } = repository();
    writeFileSync(join(dir, "vidéo.mov"), Buffer.alloc(200 * 1024));
    writeFileSync(join(dir, "note.md"), "petit\n");
    const s = save(dir, ["--skip-memory", "--max-untracked-mb", "0.1"]);
    const hole = s.report?.incompleteSteps?.find((x) => x.step === "git-bundle");
    check("un fichier au-dessus de la limite : l'étape et la sauvegarde sont « partial »", s.step.status === "partial" && s.report?.status === "partial", JSON.stringify(s.step));
    check("... le rapport le nomme, avec sa raison", hole?.missing?.[0]?.what === "vidéo.mov" && /above the limit/.test(hole.missing[0].reason) && /vidéo\.mov/.test(hole.error ?? "") && hole.missingCount === 1, JSON.stringify(hole));
    check("... l'archive aussi, dans MANIFEST.md et dans sa liste", /Ce qui manque[\s\S]*vidéo\.mov/.test(text(s.at("MANIFEST.md"))) && /vidéo\.mov/.test(text(s.at("code", "_MANQUANTS.txt"))));
    check("... et les autres fichiers sont copiés", text(s.at("code", "untracked", "note.md")) === "petit\n");
    const whole = save(dir, ["--skip-memory", "--max-untracked-mb", "1"]);
    check("la limite relevée : le fichier est dans l'archive, l'étape est « ok »", whole.step.status === "ok" && existsSync(whole.at("code", "untracked", "vidéo.mov")), JSON.stringify(whole.step));
  }
  {
    const { dir, git } = repository({ "a.txt": "un\n" });
    // The changes cannot be read: an object git needs for the diff is gone.
    const blob = git("rev-parse", "HEAD:a.txt").trim();
    writeFileSync(join(dir, "a.txt"), "deux\n");
    writeFileSync(join(dir, "reste.md"), "reste\n");
    rmSync(join(dir, ".git", "objects", blob.slice(0, 2), blob.slice(2)), { force: true });
    const s = save(dir);
    check("un diff que git ne peut pas écrire : jamais « ok », les changements nommés manquants, aucun correctif tronqué", s.step.status === "error" && /uncommitted changes/.test(s.step.error ?? "") && !existsSync(s.at("code", "working-changes.patch")), JSON.stringify(s.step));
    check("... et le reste est sauvé quand même", text(s.at("code", "untracked", "reste.md")) === "reste\n");
  }
  {
    const { dir } = repository();
    mkdirSync(join(dir, "outil"));
    gitIn(join(dir, "outil"))("init", "-q");
    writeFileSync(join(dir, "outil", "x.txt"), "x");
    const s = save(dir);
    check("un dépôt à part, posé dans le projet : nommé manquant", s.step.status === "partial" && s.step.missing?.[0]?.what === "outil/", JSON.stringify(s.step));
  }
  {
    const { dir, git } = repository();
    git("worktree", "add", "-q", "-b", "essai", join(dir, "arbre"));
    const clean = save(dir);
    check("un worktree du projet, propre : rien ne manque, sa branche est dans le bundle", clean.step.status === "ok", JSON.stringify(clean.step));
    writeFileSync(join(dir, "arbre", "neuf.txt"), "neuf");
    const dirty = save(dir);
    check("... avec un travail non commité : nommé manquant", dirty.step.status === "partial" && dirty.step.missing?.[0]?.what === "arbre/", JSON.stringify(dirty.step));
  }
  {
    const dir = join(WORK, "sans-git", "atelier");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), "{}");
    writeFileSync(join(dir, ".env"), "CLE=valeur\n");
    const s = save(dir);
    check("un dossier qui n'est pas un dépôt : son code n'est pas dans l'archive, et la sauvegarde n'est pas « ok »", s.step.status === "error" && s.report?.status === "partial", JSON.stringify(s.step));
  }
  {
    const { dir } = repository();
    let linked = true;
    try {
      symlinkSync("package.json", join(dir, "lien.json"));
    } catch {
      linked = false; // Windows without the right to make one
    }
    if (linked) {
      const s = save(dir);
      check("un lien non suivi : sa cible est écrite", s.step.status === "ok" && text(s.at("code", "untracked-links.txt")) === "lien.json\tpackage.json\n", JSON.stringify(s.step));
    }
  }

  console.log("\n── Ce que les deux skills en disent ──");
  {
    const skill = (name) => readFileSync(join(ROOT, "skills", name, "SKILL.md"), "utf8");
    const saves = skill("save-project");
    const deletes = skill("delete-project");
    check("/save-project nomme ce qui manque du code, et propose de reprendre les fichiers trop gros", /`git-bundle` step has `status: "partial"`[^\n]*Name what is missing \(`missing`[^\n]*--max-untracked-mb/.test(saves) && /`git-bundle` step has `status: "error"`/.test(saves));
    check("/delete-project s'arrête sur une sauvegarde partielle, nomme le code qui manque, et attend un accord donné après l'avoir vu", /status: "partial"`\*\*[^\n]*Stop here too[^\n]*`git-bundle`|status: "partial"`\*\*[^\n]*`git-bundle`[^\n]*Stop here too/.test(deletes) && /for the code, name each thing missing with its reason/.test(deletes) && /given after seeing that list/.test(deletes));
    check("... et dit le dépôt qui n'a pas pu être relu avant la sauvegarde", /`git-bundle` step carries a `warning`\*\*, even with `status: "ok"`/.test(deletes));
  }

  console.log("\n── Les conversations du projet, et d'aucun autre ──");
  {
    const { dir, git } = repository();
    const aside = join(dirname(dir), "atelier-essai");
    git("worktree", "add", "-q", "-b", "a-cote", aside);
    const projects = join(HOME, ".claude", "projects");
    const encode = (p) => p.replace(/[^A-Za-z0-9]/g, "-");
    const folder = (path, name = encode(path)) => {
      mkdirSync(join(projects, name), { recursive: true });
      writeFileSync(join(projects, name, "s.jsonl"), `${JSON.stringify({ type: "user", cwd: path })}\n`);
      return name;
    };
    const parent = dirname(dir);
    const own = [folder(dir), folder(join(dir, "apps", "web")), folder(join(dir, ".claude", "worktrees", "essai-1")), folder(aside)];
    const others = [folder(join(parent, "mon-atelier")), folder(join(parent, "atelier-client")), folder(join(parent, "ailleurs", "atelier"))];
    const s = save(dir, []);
    const step = s.report?.steps?.memory ?? {};
    const kept = existsSync(s.at("memory")) ? readdirSync(s.at("memory")).sort() : [];
    check("le dossier du projet, ses sous-dossiers, ses worktrees dedans et à côté", own.every((d) => kept.includes(d)) && step.matchedDirs === 4, kept.join(" | "));
    check("... et rien d'un projet dont le nom ressemble", others.every((d) => !kept.includes(d)), kept.join(" | "));
    check("... ces dossiers laissés de côté sont dits", others.every((d) => step.similarNotIncluded?.includes(d)) && step.similarNotIncluded.length === 3, JSON.stringify(step));
  }
} catch (e) {
  check("la recette va jusqu'au bout", false, e?.stack ?? e);
} finally {
  rmSync(WORK, { recursive: true, force: true, maxRetries: 5 });
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.error(`${failures} ECHEC(S)`);
  process.exit(1);
}
