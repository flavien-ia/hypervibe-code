// _app-pages.mjs - Where a page goes in a Next.js app, and whether an address is already taken.
//
// A site made multilingual by /add-i18n keeps every page under src/app/[locale]/, the admin space
// included (only api/ and the metadata files stay at the root), and its middleware rewrites
// /admin/signin to /<locale>/admin/signin. A page written at the root there answers 404, and a
// second /admin/signin at the root leaves the one that is served unchanged: a two-step sign-in
// written beside the page people reach locks the administrator out.
//
// Exports:
//   pagesBase(webDir): "src/app/[locale]" when that folder exists, else "src/app"
//   findPages(webDir, route): every page.* that answers `route`, on either side, route groups included
//   adminDir(webDir): the folder of the admin space: the one that holds the sign-in page, else the base's
//   takenRoutes(webDir, routes): [{ route, file }] for the addresses a page already answers

import { existsSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";

const APP = "src/app";
export const LOCALE_APP = `${APP}/[locale]`;
const PAGE = /^page\.(tsx|ts|jsx|js|mdx)$/;

/** The folder new pages go in, relative to the web folder. */
export function pagesBase(webDir) {
  return existsSync(join(webDir, LOCALE_APP)) ? LOCALE_APP : APP;
}

/** Every page file of the app with the address it answers, the locale's segment and the route
 *  groups left out (they are in no address): [{ route, file }]. */
function allPages(webDir) {
  const out = [];
  const walk = (rel, segments) => {
    let entries = [];
    try {
      entries = readdirSync(join(webDir, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const child = `${rel}/${e.name}`;
      if (!e.isDirectory()) {
        if (PAGE.test(e.name)) out.push({ route: `/${segments.join("/")}`, file: child });
        continue;
      }
      // Private folders, parallel slots and intercepted routes answer no address of their own.
      if (/^[_@]/.test(e.name) || /^\(\.{1,3}\)/.test(e.name) || child === `${APP}/api`) continue;
      const silent = child === LOCALE_APP || /^\(.*\)$/.test(e.name);
      walk(child, silent ? segments : [...segments, e.name]);
    }
  };
  walk(APP, []);
  return out;
}

/** The page files that answer an address, at the root or under [locale]. */
export function findPages(webDir, route) {
  return allPages(webDir).filter((p) => p.route === route).map((p) => p.file);
}

/** The addresses of a list a page already answers, on either side. */
export function takenRoutes(webDir, routes) {
  const pages = allPages(webDir);
  return routes.flatMap((route) => pages.filter((p) => p.route === route));
}

/** The admin space's folder. A sign-in page already there says where it lives (the side the site
 *  serves first when there is one on each); otherwise it goes with the site's pages. */
export function adminDir(webDir) {
  const base = pagesBase(webDir);
  const found = findPages(webDir, "/admin/signin");
  const signin = found.find((f) => f.startsWith(`${base}/`)) ?? found[0];
  return signin ? posix.dirname(posix.dirname(signin)) : `${base}/admin`;
}
