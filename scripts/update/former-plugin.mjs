#!/usr/bin/env node
// former-plugin.mjs - Is the plugin still installed under its former name, next to this one?
//
// Until 3.4 the plugin was named `hypervibe`; from then on it is `hypervibe-code`, installed by hand
// once (manual-install.mjs). Nothing removed the former one: both then run side by side, with two
// sets of skills and two guards, and the older guard still asks (or lets through) by its old rules.
// This script only finds it and says how the person removes it. It never removes anything.
//
//   node scripts/update/former-plugin.mjs
//
// Read: Claude Code's own registry (~/.claude/plugins/installed_plugins.json, and whether
// settings.json turned the plugin off), the folder of the plugins uploaded by hand, and, for a copy
// that runs from the registry of Claude Desktop, the plugins next to it.
//
// Output: {found: [{name, version, where, enabled, remove}]}. `where`: "claude-code" | "desktop".
// `remove`: what the person does, to say in their language. Exit 0 in every case: what cannot be
// read is not a former plugin.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { placeDuPlugin } from "../plugin-place.mjs";
import { PLUGIN_NAMES } from "./manual-install.mjs";

const OWN = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const FORMER = PLUGIN_NAMES.slice(1);

function json(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}
const manifestOf = (dir) => json(join(dir, ".claude-plugin", "plugin.json"));

/** The former plugin still installed on this computer. `home`, `pluginDir`: recettes only. */
export function formerPlugins({ home = homedir(), pluginDir = OWN } = {}) {
  const plugins = join(home, ".claude", "plugins");
  const enabled = json(join(home, ".claude", "settings.json"))?.enabledPlugins ?? {};
  const found = [];

  for (const [key, copies] of Object.entries(json(join(plugins, "installed_plugins.json"))?.plugins ?? {})) {
    const name = key.split("@")[0];
    if (!FORMER.includes(name)) continue;
    // A line of the registry whose folder is gone runs nothing.
    const there = (Array.isArray(copies) ? copies : [copies]).find((c) => c?.installPath && existsSync(c.installPath));
    if (!there) continue;
    found.push({ name, version: manifestOf(there.installPath)?.version ?? there.version ?? null, where: "claude-code", enabled: enabled[key] !== false, remove: `/plugin uninstall ${key}` });
  }

  const desktop = [join(plugins, "marketplaces", "local-desktop-app-uploads")];
  if (placeDuPlugin(pluginDir, basename(pluginDir)).desktop) desktop.push(dirname(resolve(pluginDir)));
  for (const folder of desktop) {
    let names = [];
    try {
      names = readdirSync(folder, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      continue;
    }
    for (const n of names) {
      // The backup an update left aside is no installed plugin.
      if (/-backup-/.test(n)) continue;
      const dir = join(folder, n);
      const manifest = manifestOf(dir);
      if (!manifest || !FORMER.includes(manifest.name) || resolve(dir) === resolve(pluginDir)) continue;
      if (found.some((f) => f.name === manifest.name && f.where === "claude-code" && f.version === manifest.version)) continue;
      found.push({ name: manifest.name, version: manifest.version ?? null, where: "desktop", enabled: true, remove: `in Claude Desktop, the Plugins screen: remove the plugin "${manifest.name}", keep "${PLUGIN_NAMES[0]}"` });
    }
  }
  return found;
}

// ─── Launched as a script, or imported ────────────────────────────────────────
// Node gives a module its real path and keeps in argv[1] the path as it was typed. Compared as
// they come, the two differ as soon as the plugin is reached through a symbolic link (macOS's
// temporary folder, a ~/.claude kept by a configuration repository): the script then did
// nothing and exited 0, "I could not" read as "nothing to report" (3.3.9).
// Both are read to their real path. The same block in every script, held by
// tests/test-entry-point.mjs.
import { realpathSync as realPathOf } from "node:fs";
import { fileURLToPath as pathOfUrl } from "node:url";
function launchedDirectly() {
  try {
    if (!process.argv[1]) return false;
    const self = realPathOf(pathOfUrl(import.meta.url));
    const launched = realPathOf(process.argv[1]);
    return process.platform === "win32" ? self.toLowerCase() === launched.toLowerCase() : self === launched;
  } catch {
    return false;
  }
}

if (launchedDirectly()) {
  process.stdout.write(`${JSON.stringify({ found: formerPlugins() }, null, 2)}\n`);
}
