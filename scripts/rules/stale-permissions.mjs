#!/usr/bin/env node
// stale-permissions.mjs - The permission rules of Claude Code's settings that name an older copy of
// this plugin. A read, never a write.
//
// Claude Code writes a permission rule when the person answers "yes, and don't ask again": the rule
// keeps the command as it ran, the plugin's folder included. For a plugin whose folder carries its
// version (…/plugins/cache/<marketplace>/<plugin>/<x.y.z>/), that rule stops matching at the next
// version, or keeps allowing an old copy of the scripts that is still on disk. Seen on 2026-11-09
//: two rules still named the folder of version 3.0.1.
//
// The plugin never writes Claude Code's settings (a promise of SECURITY.md, held by
// test-security-claims.mjs: no permission is ever granted by the plugin itself). So this script only
// finds those rules and says what each one would become on the folder of the version that runs; the
// person changes them in Claude Code (`/permissions`), or the file by hand.
//
// Usage:
//   node scripts/rules/stale-permissions.mjs [--home <dir>] [--plugin-dir <dir>]
//
// stdout: one JSON line
//   {"file":"…","pluginDir":"…","stale":[{"list":"allow","rule":"…","becomes":"…"}]}
// A settings file that does not exist, or that is not JSON, answers `stale: []` with a `note`.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PLUGIN_NAMES } from "../update/manual-install.mjs";
import { versionedPluginPaths } from "./managed-block.mjs";

const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const home = opt("--home") ?? homedir();
// This script's own plugin: its name is read in its manifest; --plugin-dir only names the folder the
// rules would point at (the version that runs, by default this very copy).
const ownDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const pluginDir = resolve(opt("--plugin-dir") ?? ownDir);
const file = join(home, ".claude", "settings.json");

/** The plugin's name, read in its manifest: only ITS folders are named, never another plugin's. */
function pluginName(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, ".claude-plugin", "plugin.json"), "utf8")).name ?? null;
  } catch {
    return null;
  }
}

const same = (a, b) => {
  const n = (p) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
};

/** The rule pointed at the running folder, where it names a stale folder of this plugin. */
function refreshRule(rule, name, current) {
  let becomes = rule;
  for (const path of versionedPluginPaths(rule)) {
    const parts = path.split(/[\\/]/);
    // Another plugin's folder. The names this plugin carried before are its own (22/12/2026).
    if (parts[parts.length - 2] !== name && !PLUGIN_NAMES.includes(parts[parts.length - 2])) continue;
    if (same(path, current)) continue;
    const sep = path.includes("\\") && !path.includes("/") ? "\\" : "/";
    becomes = becomes.split(path).join(current.replace(/[\\/]/g, sep));
  }
  return becomes;
}

const out = { file, pluginDir, stale: [] };
const name = pluginName(ownDir);
if (!name) {
  out.note = "plugin-manifest-unreadable";
} else if (!existsSync(file)) {
  out.note = "no-settings-file";
} else {
  let settings = null;
  try {
    settings = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    out.note = "settings-not-json";
  }
  const permissions = settings?.permissions;
  if (permissions && typeof permissions === "object") {
    for (const list of ["allow", "ask", "deny"]) {
      if (!Array.isArray(permissions[list])) continue;
      for (const rule of permissions[list]) {
        if (typeof rule !== "string") continue;
        const becomes = refreshRule(rule, name, pluginDir);
        if (becomes !== rule) out.stale.push({ list, rule, becomes });
      }
    }
  }
}
console.log(JSON.stringify(out));
