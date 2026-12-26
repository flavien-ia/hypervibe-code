#!/usr/bin/env node
// remember-global-key.mjs
// Documente une clé du coffre dans le CLAUDE.md global de l'utilisateur
// (~/.claude/CLAUDE.md), de façon idempotente. Sert aux skills qui stockent une
// clé globale réutilisable (ex: seo-perf -> PAGESPEED), pour que l'utilisateur
// la retrouve documentée dans sa mémoire Claude Code.
//
// Comportement :
//   - Si la clé (--name) est déjà mentionnée n'importe où dans le fichier -> no-op
//     (idempotent ; évite aussi de dupliquer une entrée déjà rédigée à la main).
//   - Sinon, ajoute une ligne sous une section gérée, dans la langue du harnais
//     ("## API keys recorded by the skills" au solo, "## Clés API enregistrées
//     par les skills" chez Enterprise ; celle déjà présente est gardée). Crée la section
//     (et le fichier) si besoin.
//
// Usage :
//   node remember-global-key.mjs --name PAGESPEED --line "PAGESPEED (api_key) : ..."

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

function arg(flag) {
  const i = process.argv.indexOf(flag);
  return i !== -1 && i + 1 < process.argv.length ? process.argv[i + 1] : "";
}

const name = arg("--name");
const line = arg("--line");
if (!name || !line) {
  console.log("SKIP: --name et --line requis");
  process.exit(0);
}

const file = path.join(os.homedir(), ".claude", "CLAUDE.md");
let content = "";
try {
  content = fs.readFileSync(file, "utf8");
} catch {
  content = ""; // le fichier n'existe pas encore
}

// Idempotent : si la clé est déjà documentée (table à la main, ou run précédent), ne rien faire.
if (content.includes(name)) {
  console.log(`ALREADY: ${name} déjà documentée`);
  process.exit(0);
}

// The heading speaks the harness's language: English in the solo, French in the Enterprise harnesses (R7, revue
// finale 7.4: the solo, an English harness, wrote a French heading). A heading of either language
// already in the file is kept, so that a person who changed harness never gets a second section.
const HEADINGS = { en: "## API keys recorded by the skills", fr: "## Clés API enregistrées par les skills" };
let harness = "";
try {
  harness = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".claude-plugin", "plugin.json"), "utf8")).name ?? "";
} catch {
  harness = "";
}
// The solo under either of its names (`hypervibe-code` since 3.5.0, `hypervibe` before): never an
// organisation's harness, whose names all start with the same words.
const SOLO = /^hypervibe(?:-code)?$/.test(harness);
const HEADING = Object.values(HEADINGS).find((h) => content.includes(h + "\n")) ?? (SOLO ? HEADINGS.en : HEADINGS.fr);
const entry = `- ${line}`;

let out;
if (content.includes(HEADING + "\n")) {
  // Insérer la nouvelle entrée juste sous la section gérée existante.
  out = content.replace(HEADING + "\n", `${HEADING}\n${entry}\n`);
} else {
  const sep = content.length === 0 ? "" : content.endsWith("\n") ? "\n" : "\n\n";
  out = `${content}${sep}${HEADING}\n\n${entry}\n`;
}

fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, out, "utf8");
console.log(`ADDED: ${name}`);
