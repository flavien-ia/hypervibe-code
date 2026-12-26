#!/usr/bin/env node
// test-update-install-mode.mjs - How this copy was installed, and whether the plugin of the former
// name still runs next to it (22/12/2026). Real scripts, played from copies in a throwaway home:
//   - Claude Code keeps an installed plugin in plugins/cache/<marketplace>/<plugin>/<version>: the
//     marketplace is the segment after cache/, and one that follows a repository is Claude Code's to
//     update (it was read as a manual upload, and an update would have replaced files behind its back);
//   - the older shape, plugins/marketplaces/<marketplace>/<plugin>, is still read;
//   - the plugin `hypervibe` left installed is found, said with what the person does, never removed;
//   - a permission rule that names a folder of the former name is found too.
// No network: the update script reads a site played on this computer.
//
//   node --import ./tests/_no-real-vault.mjs tests/test-update-install-mode.mjs

import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${!ok && detail ? ` (${String(detail).slice(0, 500)})` : ""}`);
}

const box = mkdtempSync(join(tmpdir(), "hv-update-mode-"));
let n = 0;
const write = (file, value) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
};
/** A throwaway home, with this plugin's scripts at `place` (from ~/.claude/plugins). */
function computer(place, known) {
  const home = join(box, `poste-${(n += 1)}`);
  const plugins = join(home, ".claude", "plugins");
  const dir = join(plugins, ...place);
  mkdirSync(dir, { recursive: true });
  cpSync(join(ROOT, "scripts"), join(dir, "scripts"), { recursive: true });
  write(join(dir, ".claude-plugin", "plugin.json"), { name: "hypervibe-code", version: "3.5.0" });
  if (known) write(join(plugins, "known_marketplaces.json"), known);
  return { home, plugins, dir, env: { ...process.env, HOME: home, USERPROFILE: home } };
}
const server = createServer((req, res) => {
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ version: "4.0.0", sha256: null, signature: null }));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const run = (pc, script, args = []) =>
  new Promise((done) => {
    const p = spawn(process.execPath, [join(pc.dir, "scripts", script), ...args], { env: { ...pc.env, HYPERVIBE_UPDATE_BASE: base }, windowsHide: true });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("close", (code) => {
      try {
        done({ code, ...JSON.parse(out) });
      } catch {
        done({ code, raw: out });
      }
    });
  });
const github = { source: { source: "github", repo: "flavien-ia/hypervibe-code" } };

try {
  console.log("── Le mode d'installation ──");
  const cache = ["cache", "hypervibe-public", "hypervibe-code", "3.5.0"];
  let pc = computer(cache, { "hypervibe-public": github });
  let r = await run(pc, "update/update-hypervibe.mjs", ["check"]);
  check("cache/<marketplace>/<plugin>/<version>, dépôt suivi : c'est Claude Code qui met à jour", r.mode === "marketplace" && r.marketplace === "hypervibe-public" && r.commands?.join("|") === "claude plugin marketplace update hypervibe-public|claude plugin update hypervibe-code@hypervibe-public", JSON.stringify(r));
  check("... et la nouvelle version est annoncée", r.updateAvailable === true && r.publishedVersion === "4.0.0");
  pc = computer(cache, { "hypervibe-public": { source: { source: "git", url: "https://exemple.fr/depot.git" } } });
  r = await run(pc, "update/update-hypervibe.mjs", ["check"]);
  check("un dépôt git suivi par son adresse : pareil", r.mode === "marketplace", JSON.stringify(r));
  pc = computer(cache, { "hypervibe-public": { source: { source: "directory", path: "C:/quelque/part" } } });
  r = await run(pc, "update/update-hypervibe.mjs", ["check"]);
  check("la même forme depuis un dossier de l'ordinateur : à la main", r.mode === "manuel" && r.marketplace === "hypervibe-public", JSON.stringify(r));
  pc = computer(["marketplaces", "hypervibe-public", "hypervibe-code"], { "hypervibe-public": github });
  r = await run(pc, "update/update-hypervibe.mjs", ["check"]);
  check("l'ancienne forme marketplaces/<marketplace>/<plugin> est toujours lue", r.mode === "marketplace" && r.marketplace === "hypervibe-public", JSON.stringify(r));
  pc = computer(["marketplaces", "local-desktop-app-uploads", "hypervibe-code"], null);
  r = await run(pc, "update/update-hypervibe.mjs", ["check"]);
  check("un plugin téléversé, sans registre : à la main", r.mode === "manuel" && r.commands?.length === 0, JSON.stringify(r));

  console.log("\n── L'ancien plugin resté installé ──");
  const former = "update/former-plugin.mjs";
  pc = computer(cache, null);
  r = await run(pc, former);
  check("rien d'installé sous l'ancien nom : rien à dire", r.code === 0 && r.found?.length === 0, JSON.stringify(r));
  const old = join(pc.plugins, "cache", "hypervibe-public", "hypervibe", "3.4.40");
  write(join(old, ".claude-plugin", "plugin.json"), { name: "hypervibe", version: "3.4.40" });
  write(join(pc.plugins, "installed_plugins.json"), { version: 2, plugins: { "hypervibe-code@hypervibe-public": [{ installPath: pc.dir }], "hypervibe@hypervibe-public": [{ installPath: old }], "hypervibe-brain@autre": [{ installPath: pc.dir }] } });
  r = await run(pc, former);
  check("« hypervibe » dans le registre de Claude Code : trouvé, lui seul, avec la commande à donner", r.found?.length === 1 && r.found[0].version === "3.4.40" && r.found[0].enabled === true && r.found[0].remove === "/plugin uninstall hypervibe@hypervibe-public", JSON.stringify(r));
  check("... et rien n'est retiré", existsSync(join(old, ".claude-plugin", "plugin.json")) && /hypervibe@hypervibe-public/.test(readFileSync(join(pc.plugins, "installed_plugins.json"), "utf8")));
  write(join(pc.home, ".claude", "settings.json"), { enabledPlugins: { "hypervibe@hypervibe-public": false } });
  r = await run(pc, former);
  check("... désactivé : dit comme tel", r.found?.[0]?.enabled === false, JSON.stringify(r));
  rmSync(old, { recursive: true });
  r = await run(pc, former);
  check("une ligne du registre dont le dossier n'est plus là : rien à dire", r.found?.length === 0, JSON.stringify(r));
  pc = computer(["marketplaces", "local-desktop-app-uploads", "hypervibe-code"], null);
  write(join(pc.plugins, "marketplaces", "local-desktop-app-uploads", "hypervibe", ".claude-plugin", "plugin.json"), { name: "hypervibe", version: "3.4.38" });
  write(join(pc.plugins, "marketplaces", "local-desktop-app-uploads", "hypervibe-backup-3.4.37", ".claude-plugin", "plugin.json"), { name: "hypervibe", version: "3.4.37" });
  r = await run(pc, former);
  check("téléversé à côté de celui-ci : trouvé, sa sauvegarde non", r.found?.length === 1 && r.found[0].where === "desktop" && r.found[0].version === "3.4.38", JSON.stringify(r));
  pc = computer(["..", "..", "Claude-Data", "compte", "rpm", "a", "b", "plugin_nouveau1"], null);
  write(join(dirname(pc.dir), "plugin_ancien1", ".claude-plugin", "plugin.json"), { name: "hypervibe", version: "3.4.40" });
  write(join(dirname(pc.dir), "plugin_autre1", ".claude-plugin", "plugin.json"), { name: "map", version: "0.8.3" });
  r = await run(pc, former);
  check("dans le registre de Claude Desktop : trouvé, un autre plugin non", r.found?.length === 1 && r.found[0].version === "3.4.40", JSON.stringify(r));
  for (const skill of ["start-hypervibe-code", "update-hypervibe-code"]) {
    const text = readFileSync(join(ROOT, "skills", skill, "SKILL.md"), "utf8");
    check(`/${skill} le cherche, et ne retire rien elle-même`, text.includes("scripts/update/former-plugin.mjs") && /never remove it yourself/.test(text));
  }

  console.log("\n── Les autorisations qui nomment l'ancien dossier ──");
  pc = computer(cache, null);
  write(join(pc.home, ".claude", "settings.json"), {
    permissions: { allow: ["Bash(node C:/x/.claude/plugins/cache/hypervibe-public/hypervibe/3.4.40/scripts/a.mjs:*)", "Bash(node C:/x/.claude/plugins/cache/hypervibe-public/hypervibe-code/3.4.99/scripts/a.mjs:*)", "Bash(node C:/x/.claude/plugins/cache/autre/map/0.1.0/scripts/a.mjs:*)"] },
  });
  const s = spawnSync(process.execPath, [join(pc.dir, "scripts", "rules", "stale-permissions.mjs"), "--home", pc.home], { encoding: "utf8", env: pc.env, windowsHide: true });
  const stale = JSON.parse(s.stdout).stale;
  check("celles de l'ancien nom et d'une ancienne version sont dites, pas celles d'un autre plugin", stale.length === 2 && stale.every((x) => x.becomes.includes("hypervibe-code/3.5.0")), JSON.stringify(stale));
} finally {
  server.close();
  rmSync(box, { recursive: true, force: true });
}
console.log(`\n${checks - failures}/${checks} vérifications`);
process.exitCode = failures ? 1 : 0;
