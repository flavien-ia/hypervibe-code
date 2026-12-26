#!/usr/bin/env node
// test-tool-home.mjs - Where a command line keeps its sign-in (lot 8, step 6f), the same recette in the
// three harnesses. Claude Desktop installed from the Microsoft Store has Windows virtualise AppData for
// every program it starts: GitLab's command line signed in from Claude kept its sign-in in the app's
// private folder, which a terminal outside Claude never saw (14/10/2026). The cure, as for the vault
// in 3.4.1: a folder of the harness, outside AppData, that the module declares and the shared helper
// prepares, taking over an earlier sign-in once, by a copy.
//   - the helper (scripts/forge/tool-path.mjs): the folder, the earlier folders (a `*` for the app's
//     installations), the copy of the most recent sign-in, the mark, the person's own variable
//     winning, an undecided folder leaving the tool's own in use, and never during a recette;
//   - GitLab's module declares it on Windows; its runner never prepares it for a recette's stand-in;
//   - the recettes' guard turns the take-over off in every recette process;
//   - the facade's `tool` verb gives it to the installers and to /start-hypervibe-code, and the installers write
//     the declared form, which the command interpreter expands itself.
// Temporary folders only: never the machine's own.
//
//   node tests/test-tool-home.mjs

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
import { startText } from "./_start-texts.mjs";
const read = (...p) => (existsSync(join(ROOT, ...p)) ? readFileSync(join(ROOT, ...p), "utf8") : "");
const { adoptHome, homeEnv, toolEnv, toolHome } = await import(pathToFileURL(join(ROOT, "scripts", "forge", "tool-path.mjs")).href);

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${detail})`}`);
}

const root = mkdtempSync(join(tmpdir(), "hv-toolhome-"));
try {
  console.log("── L'aide partagée : le dossier du harnais, la reprise une fois ──");
  const profile = join(root, "profil");
  const local = join(root, "local");
  mkdirSync(profile, { recursive: true });
  const env = { USERPROFILE: profile, LOCALAPPDATA: local, Path: "C:\\Windows" };
  const declared = {
    name: "outil",
    home: {
      win32: {
        variable: "OUTIL_CONFIG_DIR",
        dir: "%USERPROFILE%\\.hypervibe\\outil-cli",
        earlier: ["%LOCALAPPDATA%\\outil-cli", "%LOCALAPPDATA%\\Packages\\Claude_*\\LocalCache\\Local\\outil-cli"],
        files: ["config.yml", "aliases.yml"],
      },
    },
  };
  const write = (dir, name, text, ageSeconds) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), text);
    const t = Date.now() / 1000 - ageSeconds;
    utimesSync(join(dir, name), t, t);
  };
  check("rien hors de Windows, rien pour un outil qui ne déclare rien", toolHome(declared, { platform: "linux", env }) === null && JSON.stringify(homeEnv({ name: "x" }, { platform: "win32", env })) === "{}");
  // The rest plays Windows's own folders (backslashes, %VARIABLES%), which only exist on Windows:
  // elsewhere a backslash is part of a file's name, and the module declares nothing there anyway.
  if (process.platform !== "win32") {
    check("(pas sous Windows : les dossiers de Windows ne sont pas joués ici, et rien n'est déclaré sur ce système)", toolHome(declared, { env }) === null);
  } else {
  const ordinary = join(local, "outil-cli");
  const privateOne = join(local, "Packages", "Claude_abc123", "LocalCache", "Local", "outil-cli");
  write(ordinary, "config.yml", "ancienne", 3600);
  write(privateOne, "config.yml", "recente", 60);
  write(privateOne, "aliases.yml", "alias", 60);
  write(join(local, "Packages", "Autre_app", "LocalCache", "Local", "outil-cli"), "config.yml", "autre", 1);
  const h = toolHome(declared, { platform: "win32", env });
  check("les dossiers d'avant trouvés, l'étoile ne désignant que les installations de l'application", h?.earlier.length === 2, JSON.stringify(h?.earlier));
  check("pendant une recette, rien n'est repris", JSON.stringify(homeEnv(declared, { platform: "win32", env: { ...env, HYPERVIBE_TOOL_HOMES: "off" } })) === "{}" && !existsSync(h.dir));
  check("la variable posée par la personne gagne", JSON.stringify(homeEnv(declared, { platform: "win32", env: { ...env, outil_config_dir: "X" } })) === "{}" && !existsSync(h.dir));
  check("un remplaçant de recette ne prépare jamais le dossier", toolEnv(env, declared, { platform: "win32", home: false }).OUTIL_CONFIG_DIR === undefined && !existsSync(h.dir));
  const first = homeEnv(declared, { platform: "win32", env });
  check("la reprise : la variable pointe le dossier du harnais, hors d'AppData", first.OUTIL_CONFIG_DIR === h.dir && h.dir.startsWith(profile), JSON.stringify(first));
  check("... qui reçoit la connexion la plus récente, fichier par fichier", readFileSync(join(h.dir, "config.yml"), "utf8") === "recente" && readFileSync(join(h.dir, "aliases.yml"), "utf8") === "alias");
  check("... copiée, jamais déplacée", existsSync(join(privateOne, "config.yml")) && existsSync(join(ordinary, "config.yml")));
  check("... et une marque le dit", readFileSync(join(h.dir, ".taken-over"), "utf8").includes("Claude_abc123"));
  write(ordinary, "config.yml", "plus-recente-encore", 0);
  check("une fois marqué, les anciens dossiers ne sont plus jamais relus", adoptHome(toolHome(declared, { platform: "win32", env })).copiedFrom === null && readFileSync(join(h.dir, "config.yml"), "utf8") === "recente");
  const t = toolEnv(env, declared, { platform: "win32" });
  check("toolEnv la pose, le PATH intact sans dossier d'installation", t.OUTIL_CONFIG_DIR === h.dir && t.Path === "C:\\Windows");
  const profile2 = join(root, "profil2");
  mkdirSync(profile2);
  const env2 = { USERPROFILE: profile2, LOCALAPPDATA: join(root, "vide") };
  const dir2 = toolHome(declared, { platform: "win32", env: env2 }).dir;
  check("une machine jamais connectée : le dossier prêt, vide, marqué", homeEnv(declared, { platform: "win32", env: env2 }).OUTIL_CONFIG_DIR === dir2 && existsSync(join(dir2, ".taken-over")) && !existsSync(join(dir2, "config.yml")));
  const profile3 = join(root, "profil3-fichier");
  writeFileSync(profile3, "un fichier, pas un dossier");
  check("un dossier impossible à faire : rien décidé, le dossier de l'outil reste en service", JSON.stringify(homeEnv(declared, { platform: "win32", env: { USERPROFILE: profile3, LOCALAPPDATA: local } })) === "{}");
  }

  console.log("\n── GitLab, ses lanceurs et le garde-fou des recettes ──");
  const { requirements } = await import(pathToFileURL(join(ROOT, "scripts", "forge", "providers", "gitlab", "sheet.mjs")).href);
  const g = requirements().clis[0].home?.win32;
  check("le module GitLab déclare sous Windows le dossier du harnais, hors d'AppData, et où chercher la connexion d'avant", g?.variable === "GLAB_CONFIG_DIR" && /^%USERPROFILE%\\\.hypervibe\\/.test(g.dir ?? "") && g.earlier?.some((d) => /Packages\\Claude_\*/.test(d)) && g.files?.[0] === "config.yml", JSON.stringify(g));
  check("son lanceur ne prépare jamais le dossier pour un remplaçant de recette", /toolEnv\([\s\S]*?CLI, \{ home: !standIn \}\)/.test(read("scripts", "forge", "providers", "gitlab", "glab.mjs")));
  check("le garde-fou des recettes coupe la reprise dans chaque processus d'une recette", /process\.env\.HYPERVIBE_TOOL_HOMES \?\?= "off";/.test(read("tests", "_no-real-vault.mjs")) && process.env.HYPERVIBE_TOOL_HOMES === "off");
  const forge = read("scripts", "forge", "forge.mjs");
  check("la façade le donne aux installeurs et à /start-hypervibe-code (forge.mjs tool)", /\bhomeVariable,/.test(forge) && /homeDeclared:/.test(forge) && /signInShell:/.test(forge));
  const ps = read("scripts", "setup-clis-windows.ps1");
  if (ps) check("l'installeur Windows écrit la forme déclarée, que l'interpréteur développe lui-même, avant toute commande de l'outil", ps.includes("$forge.homeDeclared") && /\$forgeHome\r?\nwhere \$\(\$forge\.name\)/.test(ps));
  const start = startText(ROOT);
  if (start.includes("signInCommand") || start.includes("signInShell")) check("/start-hypervibe-code connecte par la commande qui porte le dossier", start.includes("signInShell"));
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks`);
process.exitCode = failures ? 1 : 0;
