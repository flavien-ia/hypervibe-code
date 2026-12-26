#!/usr/bin/env node
// test-detect-projects-dir.mjs - Recette of scripts/detect-projects-dir.mjs, the folder /bootstrap
// creates a project in. Cases of the ticket of 30/09/2026 (an Enterprise collaborator on Windows 11): a
// path as Git Bash writes it, with spaces; a projects folder named freely, which held projects;
// a conventional folder that does not exist. Every profile is simulated (--home): nothing of the
// real Desktop is read.
//
//   node tests/test-detect-projects-dir.mjs

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "..", "scripts", "detect-projects-dir.mjs");
const { detect, fromGitBashPath, isSynced } = await import(pathToFileURL(SCRIPT).href);
const WORK = mkdtempSync(join(tmpdir(), "hv detect "));
const WIN = process.platform === "win32";

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 500)})`}`);
}
/** A folder holding `n` projects (each a folder with a package.json). */
function projects(dir, n) {
  mkdirSync(dir, { recursive: true });
  for (let i = 1; i <= n; i++) {
    mkdirSync(join(dir, `projet-${i}`), { recursive: true });
    writeFileSync(join(dir, `projet-${i}`, "package.json"), "{}\n");
  }
  return dir;
}
const profile = (name) => {
  const home = join(WORK, name, "home");
  mkdirSync(home, { recursive: true });
  return home;
};
/** The script as /bootstrap runs it, as its own process. */
function cli(args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", windowsHide: true });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    // not JSON
  }
  return { code: r.status, json, err: r.stderr };
}
/** The Git Bash form of a Windows path (C:\a b\c -> /c/a b/c). */
const gitBash = (p) => `/${p[0].toLowerCase()}/${p.slice(3).split("\\").join("/")}`;
/** Never a folder that does not exist while an existing one, outside a sync tool's folder, holds
 *  projects. */
const neverAbsent = (out) => {
  const rec = out.candidates.find((c) => c.path.toLowerCase() === String(out.recommended).toLowerCase());
  return !out.candidates.some((c) => c.exists && c.projectCount > 0 && !c.synced) || Boolean(rec?.exists);
};

try {
  // ── A path as Git Bash writes it ─────────────────────────────────────────────
  check("Git Bash's /c/... is a Windows path under Windows, spaces kept", fromGitBashPath("/c/DEV CLAUDE CODE/PRO", true) === "C:\\DEV CLAUDE CODE\\PRO");
  check("... /cygdrive/d/... too, and a disk's root alone", fromGitBashPath("/cygdrive/d/Projets/app", true) === "D:\\Projets\\app" && fromGitBashPath("/c", true) === "C:\\" && fromGitBashPath("/c/", true) === "C:\\");
  check("... a Windows path, a path that is not a drive, and any path elsewhere: unchanged", fromGitBashPath("C:\\DEV", true) === "C:\\DEV" && fromGitBashPath("/tmp/x", true) === "/tmp/x" && fromGitBashPath("/c/DEV", false) === "/c/DEV");

  // ── The ticket: a projects folder named freely, given as Git Bash writes it ───
  {
    const home = profile("ticket");
    const pro = projects(join(WORK, "ticket", "DEV CLAUDE CODE", "PRO"), 3);
    const args = ["--cwd", WIN ? gitBash(pro) : pro, "--home", home];
    const r = cli(args);
    check("the folder given as $(pwd) is read where it is, spaces and all (never C:\\c\\...)", r.code === 0 && r.json?.cwd.path.toLowerCase() === pro.toLowerCase(), JSON.stringify(r.json?.cwd));
    check("a projects folder named freely, which holds projects, is a candidate", r.json?.candidates.some((c) => c.path.toLowerCase() === pro.toLowerCase() && c.source === "cwd" && c.projectCount === 3), JSON.stringify(r.json?.candidates));
    check("... and it is the one recommended, never the conventional folder that does not exist", r.json?.recommended.toLowerCase() === pro.toLowerCase() && r.json.ambiguous === false && neverAbsent(r.json), JSON.stringify(r.json));
  }

  // ── Inside a project of that folder: its parent ───────────────────────────────
  {
    const home = profile("dedans");
    const pro = projects(join(WORK, "dedans", "Mes sites"), 2);
    const out = detect({ cwd: join(pro, "projet-1"), home });
    check("inside one of its projects: the parent folder is the candidate, and recommended", out.cwd.insideProject === true && out.recommended.toLowerCase() === pro.toLowerCase() && out.candidates.some((c) => c.source === "cwd-parent"), JSON.stringify(out));
  }

  // ── The conventional folder absent, nothing anywhere: the convention, to create ─
  {
    const home = profile("vide");
    const empty = join(WORK, "vide", "ailleurs");
    mkdirSync(empty, { recursive: true });
    const out = detect({ cwd: empty, home });
    const conv = out.candidates.find((c) => c.source === "convention");
    check("no folder holds a project: the convention is proposed, said as absent (to create)", out.recommended === conv?.path && conv.exists === false && !out.candidates.some((c) => c.source === "cwd"), JSON.stringify(out));
  }

  // ── A folder in the profile that holds projects, and the folder the user is in ─
  {
    const home = profile("deux");
    const desk = projects(join(home, "Desktop", "DEV"), 5);
    const pro = projects(join(WORK, "deux", "Clients"), 2);
    const out = detect({ cwd: pro, home });
    check("two folders hold projects: ambiguous (the skill asks), the hint is the folder the user is in", out.ambiguous === true && out.recommended.toLowerCase() === pro.toLowerCase() && out.candidates.some((c) => c.path.toLowerCase() === desk.toLowerCase()) && neverAbsent(out), JSON.stringify(out));
    const elsewhere = detect({ cwd: join(WORK, "deux"), home });
    check("... from a folder without projects, the one that holds them", elsewhere.recommended.toLowerCase() === desk.toLowerCase() && neverAbsent(elsewhere), JSON.stringify(elsewhere));
  }

  // ── Never a projects folder in a sync tool's folder (a user, 13/10/2026) ─
  check("the sync tools known by their folders' names, a look-alike left alone", isSynced("C:\\Users\\x\\OneDrive - Contoso\\DEV") && isSynced("C:\\Users\\x\\OneDrive\\Bureau\\DEV") && isSynced("C:\\Users\\x\\Dropbox (Personnel)\\dev") && isSynced("G:\\Mon Drive\\projets") && isSynced("C:\\Users\\x\\iCloudDrive\\dev") && isSynced("/Users/x/Library/CloudStorage/GoogleDrive-x/dev") && isSynced("/Users/x/Library/Mobile Documents/com~apple~CloudDocs/dev") && !isSynced("C:\\DEV\\OneDriveTools") && !isSynced("C:\\DEV") && !isSynced("/home/x/dev"));
  {
    const home = profile("synchro");
    const synced = projects(join(home, "OneDrive", "Bureau", "DEV"), 3);
    const out = detect({ cwd: join(WORK, "synchro"), home });
    const listed = out.candidates.find((c) => c.path.toLowerCase() === synced.toLowerCase());
    const proposed = out.candidates.find((c) => c.path === out.recommended);
    check("projects only in a folder OneDrive keeps in sync: listed and marked, never recommended; the convention proposed outside it, the folder named aside", listed?.synced === true && listed.projectCount === 3 && proposed?.source === "convention" && proposed.synced === false && out.syncedAside.length === 1 && out.syncedAside[0].toLowerCase() === synced.toLowerCase(), JSON.stringify(out));
    const local = projects(join(home, "Desktop", "dev"), 2);
    const both = detect({ cwd: join(WORK, "synchro"), home });
    check("... beside a folder outside it that holds projects: that one, unambiguous, the synced one still named aside (it holds projects)", both.recommended.toLowerCase() === local.toLowerCase() && both.ambiguous === false && both.syncedAside.length === 1 && neverAbsent(both), JSON.stringify(both));
  }
  {
    // The bug this script was written for, in a sync tool: the person's own folder, still empty.
    const home = profile("synchro-vide");
    const own = join(home, "OneDrive", "Bureau", "DEV");
    mkdirSync(own, { recursive: true });
    const out = detect({ cwd: join(WORK, "synchro-vide"), home });
    check("an empty folder of the person's own in OneDrive: never proposed, but named aside, so the skill says why the app goes elsewhere", out.candidates.find((c) => c.path === out.recommended)?.source === "convention" && out.syncedAside.some((p) => p.toLowerCase() === own.toLowerCase()), JSON.stringify(out));
  }
  {
    const home = profile("synchro-calme");
    const dev = projects(join(home, "DEV"), 2);
    mkdirSync(join(home, "OneDrive", "Bureau", "DEV"), { recursive: true });
    const out = detect({ cwd: join(WORK, "synchro-calme"), home });
    check("... and nothing said about it when the projects live outside and it holds none", out.recommended.toLowerCase() === dev.toLowerCase() && out.syncedAside.length === 0, JSON.stringify(out));
  }
  {
    const home = profile("synchro-ici");
    const here = projects(join(WORK, "synchro-ici", "OneDrive - Contoso", "Clients"), 2);
    const r = cli(["--cwd", WIN ? gitBash(here) : here, "--home", home]);
    check("the folder the user is in, inside a sync tool's folder and holding projects: said synced, listed, never recommended, named aside", r.code === 0 && r.json?.cwd.synced === true && r.json.candidates.some((c) => c.source === "cwd" && c.synced === true && c.projectCount === 2) && r.json.recommended.toLowerCase() !== here.toLowerCase() && r.json.syncedAside.some((p) => p.toLowerCase() === here.toLowerCase()), JSON.stringify(r.json));
    const elsewhere = cli(["--cwd", join(WORK, "synchro-ici"), "--home", home]);
    check("... and a folder outside any sync tool said so", elsewhere.code === 0 && elsewhere.json?.cwd.synced === false, JSON.stringify(elsewhere.json?.cwd));
  }

  // ── Never the profile itself, never a disk's root ─────────────────────────────
  {
    const home = profile("profil");
    projects(home, 2);
    const out = detect({ cwd: home, home });
    check("the profile itself, even holding repositories, is not a projects folder", !out.candidates.some((c) => c.source === "cwd" || c.source === "cwd-parent"), JSON.stringify(out.candidates));
  }
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks`);
process.exitCode = failures ? 1 : 0;
