#!/usr/bin/env node
// test-shell-portable.mjs - A command a script runs through a shell must work in Windows' shell too.
// `VAR=1 command` is a POSIX prefix that Windows' shell does not know: the collaborator's bootstrap
// stopped at its second step on it at the trial of 30/09/2026 (and in the published 2.3.7). A
// variable goes in the child's environment (`env: { ...process.env, VAR: "1" }`), never before the
// command.
//
//   node tests/test-shell-portable.mjs

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts");
/** A call that hands a command line to a shell (or names a program), the line opening on a
 *  variable to set: `run` and `capture` are the harness's own helpers around spawnSync. */
const PREFIXED = /\b(?:run|capture|exec|execSync|spawn|spawnSync)\(\s*["'`][A-Z][A-Z0-9_]*=/g;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "node_modules" || name === "tests") continue;
      walk(full, out);
    } else if (name.endsWith(".mjs")) out.push(full);
  }
  return out;
}

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 500)})`}`);
}

const hits = [];
for (const file of walk(SCRIPTS)) {
  const text = readFileSync(file, "utf8");
  for (const m of text.matchAll(PREFIXED)) {
    const line = text.slice(0, m.index).split("\n").length;
    hits.push(`${relative(SCRIPTS, file).split("\\").join("/")}:${line}`);
  }
}
check("no command run through a shell opens on a POSIX variable prefix (Windows' shell does not know it)", hits.length === 0, hits.join(", "));
const sample = 'run("HYPERVIBE_GUARD_ALLOW_SWEEP=1 git add -A", PROJECT_DIR);';
check("... the check sees the case of 30/09/2026", [...sample.matchAll(PREFIXED)].length === 1);
check("... and its variants (single quotes, execSync)", [..."execSync('NODE_ENV=production pnpm build');".matchAll(PREFIXED)].length === 1);
check("... and not a variable given in the environment", [...'run("git add -A", PROJECT_DIR, { env: { ...process.env, HYPERVIBE_GUARD_ALLOW_SWEEP: "1" } });'.matchAll(PREFIXED)].length === 0);

// A file is erased by Node (rmSync), never by the shell's `rm`, which Windows' own shell does not
// have: the collaborator's setup-role.mjs left its temporary file behind there (final review, 8.14).
const SHELL_ERASER = /\b(?:run|capture|exec|execSync|spawn|spawnSync)\(\s*["'`](?:rm|rmdir|del)\b/g;
const erasers = [];
for (const file of walk(SCRIPTS)) {
  const text = readFileSync(file, "utf8");
  for (const m of text.matchAll(SHELL_ERASER)) erasers.push(`${relative(SCRIPTS, file).split("\\").join("/")}:${text.slice(0, m.index).split("\n").length}`);
}
check("no script erases a file through the shell's rm (Windows' shell does not have it): rmSync (final review, 8.14)", erasers.length === 0, erasers.join(", "));
check("... the check sees the case of setup-role.mjs, and lets rmSync pass", [...'try { spawnSync("rm", ["-f", tmpFile]); } catch {}'.matchAll(SHELL_ERASER)].length === 1 && [..."try { rmSync(tmpFile, { force: true }); } catch {}".matchAll(SHELL_ERASER)].length === 0);

// The commands a skill has Claude type: no `grep -P`, which macOS's grep does not have (its error
// went to /dev/null, and the check for Unicode escapes passed there without reading a line: final
// review, 8.19). `grep -E` reads the same patterns everywhere.
const PERL_GREP = /\bgrep\s+(?:-[A-Za-z]*P[A-Za-z]*\b|--perl-regexp)/;
const SKILLS = join(SCRIPTS, "..", "skills");
const perl = [];
const walkMd = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walkMd(full);
    else if (name.endsWith(".md")) readFileSync(full, "utf8").split(/\r?\n/).forEach((l, i) => PERL_GREP.test(l) && perl.push(`${relative(SKILLS, full).split("\\").join("/")}:${i + 1}`));
  }
};
walkMd(SKILLS);
check("no skill has Claude type grep -P, which macOS's grep does not have (final review, 8.19)", perl.length === 0, perl.join(", "));
check("... the check sees -P alone or among other flags, and lets grep -E pass", PERL_GREP.test("grep -rnP '\\\\u[0-9a-fA-F]{4}' src") && PERL_GREP.test("grep -P x /dev/null") && !PERL_GREP.test("grep -rnE '\\\\u[0-9a-fA-F]{4}' src"));

console.log(`\n${checks - failures}/${checks} checks`);
process.exitCode = failures ? 1 : 0;
