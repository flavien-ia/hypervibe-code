#!/usr/bin/env node
// admin-pages.mjs - The pages of the admin space, written where the site's pages live.
//
// Used by setup-auth-admin.mjs (a first sign-in) and by /add-auth when the admin login is added on
// top of users' accounts, where nothing else creates the admin sign-in page. On a multilingual site
// they go under src/app/[locale]/ (_app-pages.mjs). A page that exists is never written over.
//
// Usage:
//   node admin-pages.mjs --web-dir <app folder>
// Last line: {"ok":true,"written":[...]} or, exit 1 and nothing written, {"ok":false,"taken":[...]}
// (`taken`: the files already there; src/server/require-admin.ts is kept when it exists).

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { adminDir, takenRoutes } from "./_app-pages.mjs";
import { render } from "./_render.mjs";

export const REQUIRE_ADMIN = ["src/server/require-admin.ts", "auth/admin/require-admin.ts"];
/** Each page under the admin space's folder, and its template. */
export const ADMIN_PAGES = [
  ["signin/page.tsx", "auth/admin/pages/signin.tsx"],
  ["(protected)/layout.tsx", "auth/admin/pages/protected-layout.tsx"],
  ["(protected)/page.tsx", "auth/admin/pages/protected-page.tsx"],
  // A client signOut(): the server action it replaces left the session open (12/11/2026).
  ["(protected)/sign-out-button.tsx", "auth/admin/pages/sign-out-button.tsx"],
];

/** What is already in the way: a page that answers /admin or /admin/signin on either side of
 *  [locale], or one of the files themselves. [{ route, file }] */
export function takenAdminPages(webDir) {
  const taken = takenRoutes(webDir, ["/admin/signin", "/admin"]);
  const layout = `${adminDir(webDir)}/(protected)/layout.tsx`;
  if (existsSync(join(webDir, layout))) taken.push({ route: null, file: layout });
  return taken;
}

/** Writes the pages and the check they call: the files written, relative to the web folder. */
export function writeAdminPages(webDir) {
  const dir = adminDir(webDir);
  const written = [];
  for (const [rel, template] of [REQUIRE_ADMIN, ...ADMIN_PAGES.map(([page, t]) => [`${dir}/${page}`, t])]) {
    const dest = join(webDir, rel);
    if (existsSync(dest)) continue;
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, render(template, {}));
    written.push(rel);
  }
  return written;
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
  const taken = takenAdminPages(webDir);
  if (taken.length) {
    console.log(JSON.stringify({ ok: false, taken }));
    process.exit(1);
  }
  console.log(JSON.stringify({ ok: true, written: writeAdminPages(webDir) }));
}
