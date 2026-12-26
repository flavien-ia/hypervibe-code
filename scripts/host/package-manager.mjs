// package-manager.mjs - The version of pnpm a project's image is built with: the one the project is
// made with, recorded in package.json's `packageManager`, which corepack reads in the image's build.
// Asked by a host whose image installs the project (runtime().pinPackageManager), written wherever
// the harness writes that host's runtime files.
//
// Without it, corepack takes the latest pnpm, whatever made the lockfile: the real trial of
// 30/09/2026 built with pnpm 12.8.1 a project made with pnpm 11.1.1. It went through; a later major
// may change what a frozen install accepts, and the site would stop deploying one day for no change
// of its own.
//
//   import { pinPackageManager } from "./package-manager.mjs";
//   pinPackageManager(projectDir [, { write: false, version }])
//     -> { state: "written" | "missing" | "current" | "review", value?, reason? }
//
// `version`: recettes only (otherwise the pnpm of this machine, which wrote the lockfile). "review":
// nothing written, `reason` says what to do by hand (another package manager named, no package.json,
// no pnpm here). The caller says it; it never fails a whole run.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** The pnpm of this machine, or null. */
function localPnpm() {
  // One command line, never an argument array with a shell: Node warns of the pair (DEP0190, seen on
  // the bench, 08/11/2026), and the shell is what finds pnpm.cmd on Windows.
  const r = spawnSync("pnpm --version", { encoding: "utf8", shell: true, windowsHide: true, timeout: 30000 });
  const v = r.status === 0 ? String(r.stdout).trim().split(/\s+/).pop() : "";
  return SEMVER.test(v) ? v : null;
}

/** @param {string} projectDir
 *  @param {{write?: boolean, version?: string}} [opts] */
export function pinPackageManager(projectDir, { write = true, version } = {}) {
  const file = join(projectDir, "package.json");
  if (!existsSync(file)) return { state: "review", reason: "No package.json in the project: its image cannot install it." };
  const raw = readFileSync(file, "utf8");
  let pkg;
  try {
    pkg = JSON.parse(raw);
  } catch {
    return { state: "review", reason: "package.json is not valid JSON: the version of pnpm is not recorded (packageManager)." };
  }
  if (typeof pkg.packageManager === "string" && pkg.packageManager) {
    return /^pnpm@/.test(pkg.packageManager)
      ? { state: "current", value: pkg.packageManager }
      : { state: "review", value: pkg.packageManager, reason: `package.json names ${pkg.packageManager}: this harness builds with pnpm, its image would not install that project.` };
  }
  const v = version ?? localPnpm();
  if (!v || !SEMVER.test(v)) return { state: "review", reason: "The version of pnpm on this machine could not be read: record it by hand in package.json (\"packageManager\": \"pnpm@<version>\")." };
  const value = `pnpm@${v}`;
  if (!write) return { state: "missing", value };
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const indent = /^[{]\r?\n(\s+)"/.exec(raw)?.[1] ?? "  ";
  const out = `${JSON.stringify({ ...pkg, packageManager: value }, null, indent)}\n`;
  writeFileSync(file, out.split("\n").join(eol), "utf8");
  return { state: "written", value };
}
