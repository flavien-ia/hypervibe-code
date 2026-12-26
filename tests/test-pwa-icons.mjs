#!/usr/bin/env node
// test-pwa-icons.mjs - The icons of /add-pwa start from the project's icon.svg, which /bootstrap
// writes but another project may not have (16/11/2026: the skill took
// it for granted, and the icons would have failed). Held, without sharp (the script draws the source
// before it needs sharp):
//   1. no icon.svg and no initials: the error says so (icon-svg-missing), nothing written;
//   2. no icon.svg, with initials: the rounded square is drawn, on --bg, in --fg, its letters escaped;
//   3. an icon.svg already there is never rewritten.
//
//   node tests/test-pwa-icons.mjs

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "generate-pwa-icons.mjs");

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 400)})`}`);
}

const dir = mkdtempSync(join(tmpdir(), "hv-pwa-"));
try {
  writeFileSync(join(dir, "package.json"), "{}\n");
  const svg = join(dir, "src", "app", "icon.svg");
  const run = (...extra) => spawnSync(process.execPath, [SCRIPT, "--svg", svg, "--out", join(dir, "public", "icons"), "--bg", "#1A1410", ...extra], { cwd: dir, encoding: "utf8" });

  const bare = run();
  check("no icon.svg and no initials: icon-svg-missing, said, and nothing written", bare.status === 1 && /"error":"icon-svg-missing"/.test(bare.stderr) && !existsSync(svg), bare.stderr);

  const drawn = run("--initials", "S<F", "--fg", "#FFFFFF");
  const text = existsSync(svg) ? readFileSync(svg, "utf8") : "";
  check("no icon.svg, with initials: the rounded square is drawn from the palette and the initials", /<rect width="32" height="32" rx="7" fill="#1A1410"\/>/.test(text) && /fill="#FFFFFF">SF<\/text>/.test(text), text || drawn.stderr);

  mkdirSync(dirname(svg), { recursive: true });
  writeFileSync(svg, "<svg>le logo de la personne</svg>\n");
  run("--initials", "XX");
  check("an icon.svg already there is never rewritten", readFileSync(svg, "utf8") === "<svg>le logo de la personne</svg>\n");

  const skill = readFileSync(join(ROOT, "skills", "add-pwa", "SKILL.md"), "utf8");
  check("/add-pwa never assumes the icon.svg of /bootstrap, and passes the initials when it is missing", /may not have it: never assume it/.test(skill) && /--initials "<one to three letters of the project's name>"/.test(skill));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks`);
process.exitCode = failures ? 1 : 0;
