#!/usr/bin/env node
// test-pnpm-store.mjs - Recette: a pnpm command of the plugin uses the store the project was
// installed from (scripts/_pnpm-store.mjs).
//
// Beta 3.5.0, 11/11/2026, Windows, Claude Desktop: every `pnpm add` a setup script launched
// stopped on ERR_PNPM_UNEXPECTED_STORE, pnpm wanting C:\.pnpm-store when the project had been
// installed from %LOCALAPPDATA%\pnpm\store. The cure: the store recorded in the project's
// node_modules/.modules.yaml, named to pnpm through npm_config_store_dir, for pnpm alone.
//
//   1. reading the store: plain, quoted, without its version folder, from a monorepo's root;
//   2. the environment: only for pnpm, never over a store already named;
//   3. for real, with a FAKE pnpm first in the PATH (it writes what it received and fails, so
//      that nothing is installed): setup-map.mjs hands it the project's store, and nothing when
//      the project has no node_modules yet;
//   4. the sources: every build script that runs pnpm routes it through pnpmEnv.
//
//   node tests/test-pnpm-store.mjs

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { isPnpmCommand, pnpmEnv, recordedStore, storeDirOf } = await import(pathToFileURL(join(ROOT, "scripts", "_pnpm-store.mjs")).href);
const IS_WIN = process.platform === "win32";

let checks = 0;
let failures = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` : ${detail}` : ""}`);
}

const work = mkdtempSync(join(tmpdir(), "hv-pnpm-store-"));
try {
  // ── 1. Reading the store ─────────────────────────────────────────────────
  check("storeDir plain", storeDirOf("layoutVersion: 5\nstoreDir: C:\\Users\\Prénom Nom\\AppData\\Local\\pnpm\\store\\v11\nvirtualStoreDir: .pnpm\n") === "C:\\Users\\Prénom Nom\\AppData\\Local\\pnpm\\store\\v11");
  check("storeDir between single quotes", storeDirOf(`storeDir: '/${"home"}/a b/.local/share/pnpm/store/v10'\n`) === `/${"home"}/a b/.local/share/pnpm/store/v10`);
  check("storeDir between double quotes, backslashes unescaped", storeDirOf('storeDir: "C:\\\\Users\\\\x\\\\store\\\\v11"\n') === "C:\\Users\\x\\store\\v11");
  check("no storeDir: null", storeDirOf("layoutVersion: 5\n") === null);

  // A space in the profile, as on many machines (ASCII: the fake pnpm of Windows writes in the
  // console code page).
  const store = join(work, "First Last", "AppData", "Local", "pnpm", "store");
  mkdirSync(join(store, "v11"), { recursive: true });
  const project = join(work, "projet");
  mkdirSync(join(project, "node_modules"), { recursive: true });
  mkdirSync(join(project, ".git"));
  writeFileSync(join(project, "node_modules", ".modules.yaml"), `layoutVersion: 5\nstoreDir: ${join(store, "v11")}\n`);
  check("the project's store, without its version folder (pnpm adds its own)", recordedStore(project) === store, String(recordedStore(project)));
  mkdirSync(join(project, "apps", "web"), { recursive: true });
  check("from a monorepo's site folder: the root's node_modules", recordedStore(join(project, "apps", "web")) === store);
  const fresh = join(work, "neuf");
  mkdirSync(join(fresh, ".git"), { recursive: true });
  check("a project without node_modules yet: null (its first install chooses)", recordedStore(fresh) === null);
  const gone = join(work, "ailleurs");
  mkdirSync(join(gone, "node_modules"), { recursive: true });
  writeFileSync(join(gone, "node_modules", ".modules.yaml"), `storeDir: ${join(work, "plus-la", "v11")}\n`);
  check("a recorded store that no longer exists: null, never invented", recordedStore(gone) === null);

  // ── 2. The environment ───────────────────────────────────────────────────
  const base = { PATH: "x" };
  check("pnpm add: the store named to pnpm", pnpmEnv("pnpm add next-auth@beta", project, base).npm_config_store_dir === store);
  check("pnpm.cmd install too", isPnpmCommand("pnpm.cmd install") && isPnpmCommand('"C:\\Program Files\\pnpm\\pnpm.cmd" add x'));
  check("any other command: its environment untouched (npm would warn about the setting)", pnpmEnv("npx drizzle-kit push", project, base) === base && pnpmEnv("node x.mjs", project, base) === base);
  check("a store the person already names: left alone", pnpmEnv("pnpm add x", project, { ...base, npm_config_store_dir: "D:\\store" }).npm_config_store_dir === "D:\\store" && !("npm_config_store_dir" in pnpmEnv("pnpm add x", project, { ...base, pnpm_config_store_dir: "D:\\s" })));
  check("the caller's environment is never modified", !("npm_config_store_dir" in base));

  // ── 3. For real, with a fake pnpm ────────────────────────────────────────
  const bin = join(work, "bin");
  mkdirSync(bin);
  const out = join(work, "pnpm-received.txt");
  if (IS_WIN) {
    writeFileSync(join(bin, "pnpm.cmd"), '@echo off\r\nif defined npm_config_store_dir (echo %npm_config_store_dir%> "%HV_FAKE_PNPM_OUT%") else (echo NONE> "%HV_FAKE_PNPM_OUT%")\r\nexit /b 1\r\n');
  } else {
    writeFileSync(join(bin, "pnpm"), '#!/bin/sh\nprintf "%s\\n" "${npm_config_store_dir:-NONE}" > "$HV_FAKE_PNPM_OUT"\nexit 1\n');
    chmodSync(join(bin, "pnpm"), 0o755);
  }
  // The folders the plugin puts in front of the PATH when they are missing from it
  // (scripts/_ensure-tools-path.mjs) are already there, AFTER the fake: the real pnpm is never
  // reached. The profile's folders point into the recette's own.
  const home = join(work, "home");
  mkdirSync(home);
  const already = IS_WIN
    ? ["C:\\Program Files\\nodejs", "C:\\Program Files\\Git\\cmd", join(home, "npm"), join(home, "pnpm")]
    : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", join(home, "Library", "pnpm"), join(home, ".cargo", "bin"), join(home, ".local", "bin"), join(home, ".local", "share", "pnpm")];
  const env = { ...process.env, PATH: [bin, ...already, process.env.PATH ?? ""].join(delimiter), Path: undefined, APPDATA: home, LOCALAPPDATA: home, HOME: home, USERPROFILE: IS_WIN ? home : process.env.USERPROFILE, HV_FAKE_PNPM_OUT: out };
  for (const k of Object.keys(env)) if (env[k] === undefined || /^(npm|pnpm)_config_store_dir$/i.test(k)) delete env[k];
  if (IS_WIN) {
    // Windows reads its PATH under whichever case it holds: one only.
    for (const k of Object.keys(env)) if (k !== "PATH" && k.toUpperCase() === "PATH") delete env[k];
  }
  const site = (dir) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "site", dependencies: { next: "15.5.0" } }, null, 2));
    rmSync(out, { force: true });
    const r = spawnSync(process.execPath, [join(ROOT, "scripts", "setup-map.mjs"), "--web-dir", dir], { env, encoding: "utf8" });
    const received = existsSync(out) ? readFileSync(out, "utf8").trim() : null;
    return { r, received };
  };
  const one = site(join(project, "apps", "web"));
  check("setup-map with a fake pnpm: pnpm reached (and failed, nothing installed)", one.received !== null && one.r.status === 1, `${one.r.stdout}${one.r.stderr}`.slice(-300));
  check("... and it received the store the project was installed from", one.received === store, String(one.received));
  const two = site(join(fresh, "site"));
  check("a project without node_modules yet: pnpm receives no store", two.received === "NONE", String(two.received));

  // ── 4. The sources ───────────────────────────────────────────────────────
  const scripts = readdirSync(join(ROOT, "scripts")).filter((f) => f.endsWith(".mjs"));
  const routed = [];
  const bare = [];
  for (const f of scripts) {
    const s = readFileSync(join(ROOT, "scripts", f), "utf8");
    if (!/\brun\(\s*["'`]pnpm (?:add|install)\b|spawnSync\(\s*["'`]pnpm (?:add|install)\b/.test(s)) continue;
    (/pnpmEnv\(/.test(s) && /from "\.\/_pnpm-store\.mjs"/.test(s) ? routed : bare).push(f);
  }
  check("every build script that runs pnpm add or install routes it through pnpmEnv", bare.length === 0 && routed.length > 0, `bare: ${bare.join(", ")}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures) process.exit(1);
