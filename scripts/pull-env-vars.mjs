#!/usr/bin/env node
// Pull environment variables FROM the project's hosting for a given environment.
// Optionally filters by keys, optionally merges into local .env.local.
//
// The hosting is reached through its facade (scripts/host/host.mjs), whichever provider runs
// the site: the one the project's manifest records, else the one the host's own tool linked
// this folder to (rule 5 of the host contract).
//
// A secret is never given back by the host. It is NOT an empty value: it is never written over
// a local value, never added as an empty line, reported as not readable, and null in the JSON
// (as the organisation's pull workflow has always done). Until 3.3.3 it erased every local
// secret of a .env.local restored this way, and was announced "present".
//
// A value is never PRINTED unless it is public by nature (NEXT_PUBLIC_*, the site's own addresses):
// in the JSON every other variable is null, present at the host or not readable there. Some hosts
// give their secrets back (kept in a store that reads them; a variable created by hand as readable
// elsewhere), and what this script prints ends up in a conversation: a bench of 25/12/2026 saw a
// key that had just been renewed written there in full. --write-to-local writes the real values to
// the file, never to the output.
//
// The site's own addresses (SITE_ADDRESSES of _env-line.mjs: NEXT_PUBLIC_APP_URL and the others)
// are never merged into .env.local: this machine keeps its development address, which Next reads
// before .env, and a trial run here no longer comes back to the site online. They are read, said
// as left out, and given in the JSON (decision 3 of the final review, as decision 23 has it for an
// organisation's collaborator).
//
// Usage:
//   node pull-env-vars.mjs --target=<production|preview|development> [--keys=K1,K2] [--write-to-local] [--json]
//
// Exit codes:
//   0 = success
//   1 = invalid args, no site recorded nor linked for this folder, or the read failed

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { EXIT } from "./stack/contract.mjs";
import { ENVIRONMENTS } from "./host/contract.mjs";
import { openHost, readVars } from "./host/host.mjs";
import { dotenvLine, SITE_ADDRESSES } from "./_env-line.mjs";
import { isSystemVar, setApartSystem, systemNotice, systemOf } from "./_env-system.mjs";

// ─── Parse args ────────────────────────────────────────────────────────
const args = process.argv.slice(2);
let target = null;
let keysFilter = null;
let writeToLocal = false;
let asJson = false;

for (const arg of args) {
  if (arg.startsWith("--target=")) {
    target = arg.slice("--target=".length).trim();
  } else if (arg.startsWith("--keys=")) {
    keysFilter = arg.slice("--keys=".length).split(",").map((s) => s.trim()).filter(Boolean);
  } else if (arg === "--write-to-local") {
    writeToLocal = true;
  } else if (arg === "--json") {
    asJson = true;
  } else if (arg === "--help" || arg === "-h") {
    console.log("Usage: pull-env-vars.mjs --target=<env> [--keys=K1,K2] [--write-to-local] [--json]");
    process.exit(0);
  } else {
    console.error(`Unknown arg: ${arg}`);
    process.exit(1);
  }
}

if (!target || !ENVIRONMENTS.includes(target)) {
  console.error(`--target is required. Valid values: ${ENVIRONMENTS.join(", ")}`);
  process.exit(1);
}

// ─── Read the environment at the host ──────────────────────────────────
let st;
let read;
try {
  st = await openHost({ projectDir: process.cwd() });
  read = await readVars(st, target);
} catch (e) {
  console.error(
    e?.code === EXIT.NOT_FOUND
      ? "This project is not linked to its hosting: no site is recorded in its manifest nor linked in its folder. Call from the project root, or link it first."
      : `The ${target} variables could not be read: ${e?.message ?? e}${e?.procedure ? ` (procedure: ${e.procedure})` : ""}`,
  );
  process.exit(1);
}

// ─── Apply key filter, and set apart what the host would not give back ─
const filtered = {};
const unreadable = [];
// The variables the hosting sets itself (its deployment token among them, a real token) are never
// given back: not in the JSON, not in .env.local, named on the error output (_env-system.mjs).
const sysOpts = systemOf(st.module.meta);
const { kept: projectValues, system } = setApartSystem(read.values, sysOpts);
for (const [k, v] of Object.entries(projectValues)) {
  if (!keysFilter?.length || keysFilter.includes(k)) filtered[k] = v;
}
const leftOut = system.filter((k) => !keysFilter?.length || keysFilter.includes(k));
if (leftOut.length) console.error(systemNotice(leftOut));
for (const k of read.unreadable) {
  if ((!keysFilter?.length || keysFilter.includes(k)) && !isSystemVar(k, sysOpts)) unreadable.push(k);
}

// ─── Optional merge into .env.local ────────────────────────────────────
if (writeToLocal) {
  const localPath = ".env.local";
  const existing = existsSync(localPath) ? readFileSync(localPath, "utf8") : "";
  const lines = existing.split("\n");
  const presentKeys = new Set();
  for (const line of lines) {
    const idx = line.indexOf("=");
    if (idx > 0 && !line.trimStart().startsWith("#")) {
      presentKeys.add(line.slice(0, idx).trim());
    }
  }

  // Each line written so that the site's loader reads the host's value back unchanged
  // (_env-line.mjs): a `$` written bare or between double quotes was expanded by Next, and a `\"`
  // kept its backslash. The host's file writes line breaks as `\n` between double quotes. A value
  // no line can carry is not written, and said: the local line, if any, is kept.
  const unwritable = [];
  const lineOf = (k, v) => {
    try {
      return dotenvLine(k, String(v).replace(/\\n/g, "\n").replace(/\\r/g, "\r"));
    } catch {
      unwritable.push(k);
      return null;
    }
  };

  // The site's own addresses stay out (decision 3): the local line, if any, is kept, none is added.
  const merged = Object.fromEntries(Object.entries(filtered).filter(([k]) => !SITE_ADDRESSES.includes(k)));

  // Update lines that match a pulled key, leave others alone
  const updated = lines.map((line) => {
    const idx = line.indexOf("=");
    if (idx <= 0 || line.trimStart().startsWith("#")) return line;
    const key = line.slice(0, idx).trim();
    return key in merged ? (lineOf(key, merged[key]) ?? line) : line;
  });

  // Append keys that weren't in the existing file
  const toAppend = Object.entries(merged).filter(([k]) => !presentKeys.has(k));
  if (toAppend.length > 0) {
    if (updated.length > 0 && updated[updated.length - 1].trim() !== "") {
      updated.push("");
    }
    updated.push(`# Pulled from ${st.displayName} ${target} on ${new Date().toISOString().slice(0, 10)}`);
    for (const [k, v] of toAppend) {
      const written = lineOf(k, v);
      if (written) updated.push(written);
    }
  }

  writeFileSync(localPath, updated.join("\n"), "utf8");
  if (unwritable.length) {
    console.error(`Not written to .env.local (no .env line carries their value unchanged; the local line, if any, is kept): ${unwritable.sort().join(", ")}`);
  }

  // Make sure .env.local is gitignored
  const gitignorePath = ".gitignore";
  if (existsSync(gitignorePath)) {
    const gi = readFileSync(gitignorePath, "utf8");
    if (!localIgnored(gi)) {
      writeFileSync(gitignorePath, gi.trimEnd() + "\n.env.local\n", "utf8");
    }
  }
}

// ─── Output ────────────────────────────────────────────────────────────
if (asJson) {
  const printable = (k) => k.startsWith("NEXT_PUBLIC_") || SITE_ADDRESSES.includes(k);
  const shown = Object.fromEntries(Object.entries(filtered).map(([k, v]) => [k, printable(k) ? v : null]));
  process.stdout.write(JSON.stringify({ ...shown, ...Object.fromEntries(unreadable.map((k) => [k, null])) }));
} else {
  const count = Object.keys(filtered).length;
  if (count === 0 && unreadable.length === 0) {
    console.log(`No variable ${keysFilter ? "matching the filter " : ""}found in the ${target} environment.`);
  } else {
    console.log(`${count} variable${count > 1 ? "s" : ""} pulled from ${target} :`);
    for (const key of Object.keys(filtered).sort()) {
      console.log(`  - ${key} (present)`);
    }
    if (unreadable.length) {
      console.log(`${unreadable.length} not readable (a secret the host never gives back${writeToLocal ? "; the local value, if any, is kept" : ""}) :`);
      for (const key of unreadable.sort()) console.log(`  - ${key}`);
    }
    if (writeToLocal) {
      const keptLocal = Object.keys(filtered).filter((k) => SITE_ADDRESSES.includes(k)).sort();
      if (keptLocal.length) {
        console.log(`${keptLocal.length} left out of .env.local (the site's own address: this machine keeps its development one, so that a trial here never reaches the site online) :`);
        for (const key of keptLocal) console.log(`  - ${key}`);
      }
      console.log(`\nMerged into .env.local.`);
    }
  }
}

/** Whether .env.local is already ignored: git says it (any pattern, any .gitignore of the tree), else
 *  the patterns of the project's .gitignore that cover it are read (the T3 template writes
 *  ".env*.local", bench of 08/11/2026: the line was added twice and a step that must change nothing
 *  left the file modified). */
function localIgnored(gitignore) {
  const asked = spawnSync("git", ["check-ignore", "-q", ".env.local"], { encoding: "utf8", windowsHide: true });
  if (asked.status === 0) return true;
  if (asked.status === 1) return false;
  return gitignore.split("\n").map((l) => l.trim()).some((l) => [".env.local", ".env*.local", ".env.*.local", ".env*", ".env.*", "*.local"].includes(l));
}
