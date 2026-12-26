#!/usr/bin/env node
// image-check.mjs - Do the images of the deployed home page come out of the image optimizer? Read
// from the site itself, for the end of /bootstrap (13/11/2026). next/image serves a remote image
// through /_next/image only when its host is listed in images.remotePatterns: an unlisted host
// answers 400, and the page shows a broken image while the build and the smoke test pass.
//
//   node image-check.mjs --url https://example.fr [--max 20]
//
// Reads only, with a plain HTTP client (no browser, no JavaScript): the home page, then each
// distinct /_next/image address it names (in src and srcset), --max at most (20 by default). An
// image passes when it answers 200 with a content type image/*. Exit codes: 0 read (failures or
// not: `failed` says), 1 the site could not be reached, 5 usage. One JSON object on stdout:
// {ok, site, found, checked, failed: [{url, source, status, contentType}]}.

export const EXIT = { OK: 0, UNREACHABLE: 1, USAGE: 5 };
const UA = "Mozilla/5.0 (compatible; hypervibe-image-check/1.0; +https://hypervibe.fr)";

/** The distinct /_next/image addresses of a page, absolute, in their order of appearance. */
export function optimizerUrls(html, pageUrl) {
  const out = [];
  const seen = new Set();
  for (const m of String(html ?? "").matchAll(/\/_next\/image\?[^"'\s,<>]+/g)) {
    const raw = m[0].replace(/&amp;/g, "&");
    let abs;
    try {
      abs = new URL(raw, pageUrl).toString();
    } catch {
      continue;
    }
    if (seen.has(abs)) continue;
    seen.add(abs);
    out.push(abs);
  }
  return out;
}

/** The original image an optimizer address asks for (its `url` parameter), to name it. */
const sourceOf = (address) => {
  try {
    return new URL(address).searchParams.get("url");
  } catch {
    return null;
  }
};

export async function check({ url, max = 20, fetchImpl = fetch }) {
  const site = String(url).replace(/\/+$/, "");
  let home;
  try {
    const res = await fetchImpl(`${site}/`, { headers: { "User-Agent": UA, Accept: "text/html" }, signal: AbortSignal.timeout(20000) });
    home = { status: res.status, body: await res.text().catch(() => "") };
  } catch (e) {
    return { reachable: false, error: e.message };
  }
  if (home.status !== 200) return { reachable: false, error: `HTTP ${home.status}` };
  const all = optimizerUrls(home.body, `${site}/`);
  const failed = [];
  for (const address of all.slice(0, max)) {
    let status = null;
    let contentType = "";
    try {
      const res = await fetchImpl(address, { headers: { "User-Agent": UA, Accept: "image/avif,image/webp,image/*" }, signal: AbortSignal.timeout(20000) });
      status = res.status;
      contentType = res.headers.get("content-type") ?? "";
      await res.arrayBuffer().catch(() => null);
    } catch {}
    if (status !== 200 || !/^image\//i.test(contentType)) failed.push({ url: address, source: sourceOf(address), status, contentType });
  }
  return { reachable: true, site, found: all.length, checked: Math.min(all.length, max), failed };
}

async function main(argv) {
  const f = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith("--") || argv[i + 1] === undefined) return { code: EXIT.USAGE, out: { ok: false, error: "Usage: image-check.mjs --url https://example.fr [--max 20]" } };
    f[argv[i].slice(2)] = argv[i + 1];
  }
  if (!/^https?:\/\/[^\s/]+\/?$/.test(f.url ?? "")) return { code: EXIT.USAGE, out: { ok: false, error: "Give the site's address alone: --url https://example.fr" } };
  const r = await check({ url: f.url, max: Number(f.max ?? 20) || 20 });
  if (!r.reachable) return { code: EXIT.UNREACHABLE, out: { ok: false, site: f.url, error: `The site could not be read (${r.error}).` } };
  return { code: EXIT.OK, out: { ok: true, ...r } };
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
  const { code, out } = await main(process.argv.slice(2));
  process.stdout.write(`${JSON.stringify(out)}\n`);
  process.exitCode = code;
}
