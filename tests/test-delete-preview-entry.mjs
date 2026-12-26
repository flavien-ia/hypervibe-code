#!/usr/bin/env node
// test-delete-preview-entry.mjs - /delete-project takes the project's entry out of the workspace's
// preview configuration (B5): only the entry whose folder is the project's, never one that shares
// its name, the other projects' entries kept as they are, a file that is not JSON left untouched,
// and nothing above the person's home folder. Temporary folders only.
//
//   node tests/test-delete-preview-entry.mjs

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "delete-project", "preview-entry.mjs");
const { previewEntry } = await import(pathToFileURL(SCRIPT).href);

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${detail})`}`);
}

const work = mkdtempSync(join(tmpdir(), "hv-preview-"));
try {
  const ws = join(work, "DEV");
  const file = join(ws, ".claude", "launch.json");
  mkdirSync(join(ws, ".claude"), { recursive: true });
  for (const p of ["mon-site", "autre", join("clients", "mon-site")]) mkdirSync(join(ws, p), { recursive: true });
  const entry = (name, cwd) => ({ name, runtimeExecutable: "pnpm", runtimeArgs: ["dev"], cwd, port: 3000, autoPort: true });
  const config = { version: "0.0.1", configurations: [entry("mon-site", "mon-site"), entry("autre", "autre"), entry("mon-site", "clients/mon-site")] };
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);

  const listed = previewEntry("list", join(ws, "mon-site"), { home: work });
  check("le fichier de l'espace de travail trouvé comme /bootstrap le trouve, l'entrée du projet lue", listed.launchJson === file && JSON.stringify(listed.entries) === '["mon-site"]' && listed.kept === 2, JSON.stringify(listed));
  check("lire ne change rien", readFileSync(file, "utf8") === `${JSON.stringify(config, null, 2)}\n`);
  const out = previewEntry("remove", join(ws, "mon-site"), { home: work });
  const after = JSON.parse(readFileSync(file, "utf8"));
  check("seule l'entrée dont le dossier est celui du projet est retirée", JSON.stringify(out.removed) === '["mon-site"]' && after.configurations.length === 2);
  check("... jamais une entrée qui porte le même nom dans un autre dossier, les autres projets gardés tels quels", JSON.stringify(after.configurations) === JSON.stringify([config.configurations[1], config.configurations[2]]) && after.version === "0.0.1");
  const again = previewEntry("remove", join(ws, "mon-site"), { home: work });
  check("une seconde fois : rien à retirer, rien de réécrit", again.removed.length === 0 && readFileSync(file, "utf8") === `${JSON.stringify(after, null, 2)}\n`);

  writeFileSync(file, "{ pas du json");
  const bad = spawnSync(process.execPath, [SCRIPT, "remove", "--project-dir", join(ws, "autre")], { encoding: "utf8" });
  check("un fichier qui ne se lit pas en JSON : code 1, et laissé tel quel", bad.status === 1 && readFileSync(file, "utf8") === "{ pas du json" && /nothing was changed/.test(bad.stdout));

  const alone = join(work, "seul", "projet");
  mkdirSync(alone, { recursive: true });
  check("aucun fichier dans l'espace de travail : rien, sans erreur", previewEntry("remove", alone, { home: work }).launchJson === null);
  const above = join(dirname(work), ".claude", "launch.json");
  check("jamais au-dessus du dossier de la personne", !existsSync(above) || previewEntry("list", alone, { home: work }).launchJson === null);
  check("la ligne de commande refuse un appel incomplet (code 1)", spawnSync(process.execPath, [SCRIPT, "remove"], { encoding: "utf8" }).status === 1);
} finally {
  rmSync(work, { recursive: true, force: true });
}

const skill = existsSync(join(ROOT, "skills", "delete-project", "SKILL.md")) ? readFileSync(join(ROOT, "skills", "delete-project", "SKILL.md"), "utf8") : "";
check("/delete-project retire l'entrée après l'exécution, et le dit au rapport", /preview-entry\.mjs" remove --project-dir/.test(skill) && /preview\.removed/.test(skill));

console.log(`\n${checks - failures}/${checks} checks`);
process.exitCode = failures ? 1 : 0;
