#!/usr/bin/env node
// _account-email.mjs - src/server/account-email.ts of a project: how an account is found by its
// address (templates/auth/users/account-email.ts). Written with the code that imports it, never
// over the project's own.
//
//   import { ensureAccountEmail, accountEmailSource, ACCOUNT_EMAIL_FILE } from "./_account-email.mjs";
//   ensureAccountEmail(webDir)   "created" | "present"
//
//   node _account-email.mjs --web-dir <web folder>     { "ok": true, "file", "state" }

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ACCOUNT_EMAIL_FILE = "src/server/account-email.ts";

export function accountEmailSource() {
  return readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "templates", "auth", "users", "account-email.ts"), "utf8").replace(/\r\n/g, "\n");
}

export function ensureAccountEmail(webDir) {
  const file = join(webDir, ACCOUNT_EMAIL_FILE);
  if (existsSync(file)) return "present";
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, accountEmailSource());
  return "created";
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
  const args = process.argv.slice(2);
  const at = args.indexOf("--web-dir");
  const webDir = resolve(at >= 0 && args[at + 1] ? args[at + 1] : ".");
  if (!existsSync(join(webDir, "package.json"))) {
    console.error(`No package.json in ${webDir}: pass --web-dir <app folder>.`);
    process.exit(1);
  }
  console.log(JSON.stringify({ ok: true, file: ACCOUNT_EMAIL_FILE, state: ensureAccountEmail(webDir) }));
}
