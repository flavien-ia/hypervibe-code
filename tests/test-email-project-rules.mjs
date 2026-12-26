#!/usr/bin/env node
// test-email-project-rules.mjs - Recette of the sender's rules in a project's rule block (lot 8, step 8g,
// The author's decision 3 of 16/10/2026: /add-email no longer writes a section of each provider by hand).
//
//   - the project's own sender (the one its files hold) has its rules active, every other sender this
//     harness ships has its rules retired;
//   - a project that sends no mail gets none, nor does one whose sender is only the organisation's
//     choice;
//   - end to end, through the block's own script: a project that changes sender gains the new
//     sender's rules, loses the old one's untouched ones, and keeps the one the person edited, and
//     the person's own lines outside the block are never touched.
//
// Works on temporary folders only: no real home, no real project, no key.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const { emailRules } = await import(pathToFileURL(join(SCRIPTS, "email", "project-rules.mjs")).href);
const facade = await import(pathToFileURL(join(SCRIPTS, "email", "email.mjs")).href);

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 400)})` : ""}`);
}

const WORK = mkdtempSync(join(tmpdir(), "hv-email-rules-"));
const home = join(WORK, "home");
mkdirSync(join(home, ".hypervibe"), { recursive: true });
const stackHome = { HYPERVIBE_STACK_HOME: home };
const shipped = await facade.shippedProviders();
const rulesOf = async (p) => (await (await import(pathToFileURL(join(SCRIPTS, "email", "providers", p, "index.mjs")).href)).rules()).rules ?? [];
const project = (name, envText) => {
  const dir = join(WORK, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".env"), envText);
  writeFileSync(join(dir, "CLAUDE.md"), "# Projet\n\n## Conventions\n\n- une ligne de la personne\n");
  return dir;
};

try {
  console.log("── Les regles de l'expediteur du projet, et seulement les siennes ──");
  for (const { provider, meta } of shipped) {
    const dir = project(`projet-${provider}`, `${meta.env.key}=valeur-de-recette\n`);
    const entries = await emailRules(dir, { env: stackHome });
    const own = (await rulesOf(provider)).map((r) => r.id);
    const others = (await Promise.all(shipped.filter((s) => s.provider !== provider).map((s) => rulesOf(s.provider)))).flat().map((r) => r.id);
    const active = entries.filter((e) => !e.retired).map((e) => e.id);
    const retired = entries.filter((e) => e.retired).map((e) => e.id);
    check(`${provider} : ses regles actives, celles de tout autre expediteur retirees`, own.length > 0 && JSON.stringify(active) === JSON.stringify(own) && others.every((id) => retired.includes(id)), JSON.stringify({ active, retired }));
  }
  const silent = project("sans-envoi", "AUTRE=1\n");
  check("un projet qui n'envoie rien : aucune regle active", (await emailRules(silent, { env: stackHome })).every((e) => e.retired));
  writeFileSync(join(home, ".hypervibe", "stack.json"), JSON.stringify({ email: shipped[0]?.provider ?? "aucun" }));
  check("le seul choix de l'organisation n'est pas l'expediteur du projet : aucune regle active", (await emailRules(silent, { env: stackHome })).every((e) => e.retired));
  rmSync(join(home, ".hypervibe", "stack.json"), { force: true });

  console.log("\n── Un projet qui change d'expediteur, par le script du bloc ──");
  if (shipped.length < 2) {
    check("(un seul expediteur livre : pas de changement a essayer)", true);
  } else {
    const [first, second] = shipped;
    const dir = project("changement", `${first.meta.env.key}=valeur\n`);
    const run = () => spawnSync(process.execPath, [join(SCRIPTS, "rules", "update-project-claude-md.mjs"), "--dir", dir], { encoding: "utf8", windowsHide: true, env: { ...process.env, ...stackHome } });
    let r = run();
    let md = readFileSync(join(dir, "CLAUDE.md"), "utf8");
    const firstIds = (await rulesOf(first.provider)).map((x) => x.id);
    const secondIds = (await rulesOf(second.provider)).map((x) => x.id);
    check(`le bloc recoit les regles de ${first.provider}, aucune de ${second.provider}, et la ligne de la personne reste`, r.status === 0 && firstIds.every((id) => md.includes(`rule:${id} `)) && secondIds.every((id) => !md.includes(`rule:${id} `)) && md.includes("- une ligne de la personne"), r.stderr || r.stdout);
    // The person edits one of the first sender's rules: it is theirs from then on.
    const edited = firstIds[0];
    md = md.replace(new RegExp(`(<!-- rule:${edited} sha:[0-9a-f]+ -->\\n- [^\\n]*)`), "$1 (modifiee par la personne)");
    writeFileSync(join(dir, "CLAUDE.md"), md);
    writeFileSync(join(dir, ".env"), `${second.meta.env.key}=valeur\n`);
    r = run();
    md = readFileSync(join(dir, "CLAUDE.md"), "utf8");
    check(`... passe a ${second.provider} : ses regles arrivent, celles de ${first.provider} non modifiees partent, la modifiee reste a la personne`, r.status === 0 && secondIds.every((id) => md.includes(`rule:${id} `)) && firstIds.filter((id) => id !== edited).every((id) => !md.includes(`rule:${id} `)) && md.includes("(modifiee par la personne)") && md.includes("- une ligne de la personne"), r.stderr || r.stdout);
    r = run();
    check("... et une seconde passe ne change plus rien", r.status === 0 && readFileSync(join(dir, "CLAUDE.md"), "utf8") === md, r.stdout);
  }
} finally {
  rmSync(WORK, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) process.exit(1);
