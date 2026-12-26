#!/usr/bin/env node
// admin-gate.mjs - The gate of a project's admin space (the corrective 3.4.17, reported in R7c):
// the helper every page of admin/(protected)/ calls on its first line (src/server/require-admin.ts),
// and the first barrier in front of the whole space, a Next.js middleware (src/middleware.ts, or
// src/proxy.ts from Next.js 16).
//
// Why: Next.js renders a layout and its page at the same time. When the layout of admin/(protected)/
// redirected a visitor without a session, the page it had already rendered left in the body of the
// redirect (a 307 of several hundred kilobytes), readable with a plain `curl`: found on 26/10/2026 in
// production, on sites built with this harness, whose only check was that layout. So every page
// checks for itself, and the middleware sends a request without a session cookie to the sign-in page
// before anything is rendered. A first barrier, never the only one: a cookie is not a proof.
//
// A middleware the project already has (next-intl, routing by host name...) is NEVER replaced: the
// answer says so, and the skill merges by hand when that is safe, or tells the person what to add.
//
// The barrier looks for the session cookie of Auth.js 5 (`authjs.session-token`). Where the project's
// session cookie is another one, it would send the administrator back to sign-in forever: it is then
// `skipped`, with its `reason`, and never written (the corrective 3.4.18, reported in R7e): a next-auth
// older than 5 (`next-auth-4`, its cookie is `next-auth.session-token`; the installed version first,
// then the range of package.json), or an authentication file that configures `cookies` or
// `sessionToken` (`custom-cookie`). The pages stay protected by requireAdmin() either way. The rule
// is written here once: setup-auth-admin.mjs, setup-role.mjs, /security, /add-auth and
// repair-admin-gate.mjs (/update-hypervibe-code) all read it through ensureAdminMiddleware().
//
//   node admin-gate.mjs --web-dir <app folder> [--check]
//   last line: {"helper":"written|present|would-write","middleware":{"status":"written|present|existing|would-write|skipped","file":"src/middleware.ts","next":15,"reason":"next-auth-4|custom-cookie"}}
// --check writes nothing and says what it would do.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { render } from "./_render.mjs";

/** The marker of the middleware this file writes: a second run recognises its own file by it. */
export const GATE_MARKER = "hypervibe:admin-gate";

/** Where the helper lives, relative to the app folder. */
export const HELPER_FILE = "src/server/require-admin.ts";

/** Every file Next.js could read as the project's middleware: none of them is ever replaced. */
export const MIDDLEWARE_CANDIDATES = ["src/", ""].flatMap((base) =>
  ["middleware", "proxy"].flatMap((name) => ["ts", "js", "mjs", "mts", "tsx", "jsx"].map((ext) => `${base}${name}.${ext}`)),
);

/** The major version of Next.js the project runs: the installed one first (resolved the way Node
 *  resolves it, so a monorepo's hoisted copy counts), then the range of its package.json; null when
 *  neither says (a tag such as "latest", a workspace link, no package.json). */
export function nextMajor(webDir) {
  try {
    const req = createRequire(join(resolve(webDir), "package.json"));
    const version = JSON.parse(readFileSync(req.resolve("next/package.json"), "utf8")).version;
    const major = Number(String(version).split(".")[0]);
    if (Number.isInteger(major) && major > 0) return major;
  } catch {
    // Not installed (yet): the range says it.
  }
  try {
    const pkg = JSON.parse(readFileSync(join(webDir, "package.json"), "utf8"));
    const range = String({ ...pkg.devDependencies, ...pkg.dependencies }.next ?? "");
    const m = range.match(/^[\^~>=v\s]*(\d+)(?:\.|$)/);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

/** The file the middleware goes in: src/proxy.ts from Next.js 16 (the version that renamed it),
 *  src/middleware.ts otherwise, and when the version is unknown (Next.js 16 still reads that name). */
export function gateFileFor(major) {
  return Number.isInteger(major) && major >= 16 ? "src/proxy.ts" : "src/middleware.ts";
}

/** The middleware files the project already has. */
export function existingMiddleware(webDir) {
  return MIDDLEWARE_CANDIDATES.filter((rel) => existsSync(join(webDir, rel)));
}

/** The helper, written from the template when the project does not have it yet. */
export function ensureRequireAdmin(webDir, { check = false } = {}) {
  const dest = join(webDir, HELPER_FILE);
  if (existsSync(dest)) return "present";
  if (check) return "would-write";
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, render("auth/admin/require-admin.ts", {}));
  return "written";
}

/** The first barrier: written only when the project has no middleware at all, and only where the
 *  project's session cookie is the one it looks for (`skipped` otherwise, with its `reason`).
 *  `projectDir`: how far up a hoisted next-auth is looked for (the folder above everything by default). */
export function ensureAdminMiddleware(webDir, { check = false, projectDir = null } = {}) {
  const next = nextMajor(webDir);
  const existing = existingMiddleware(webDir);
  if (existing.length) {
    const ours = existing.find((rel) => {
      try {
        return readFileSync(join(webDir, rel), "utf8").includes(GATE_MARKER);
      } catch {
        return false;
      }
    });
    return ours ? { status: "present", file: ours, next } : { status: "existing", file: existing[0], next };
  }
  const file = gateFileFor(next);
  const blocked = barrierBlock(webDir, { projectDir });
  if (blocked.reason) return { status: "skipped", reason: blocked.reason, file, next };
  if (check) return { status: "would-write", file, next };
  mkdirSync(dirname(join(webDir, file)), { recursive: true });
  writeFileSync(join(webDir, file), render("auth/admin/middleware.ts", {}));
  return { status: "written", file, next };
}

// ─── The project's session cookie (the corrective 3.4.18, reported in R7e) ─────

/** Why the barrier is not written, in one sentence each (said by the scripts and the skills). */
export const BARRIER_REASONS = {
  "next-auth-4": "a next-auth older than 5: its session cookie is not the one the barrier looks for, and it would send the administrator back to sign-in forever",
  "custom-cookie": "a configuration that renames the session cookie: the barrier would not find it, and would send the administrator back to sign-in forever",
};

/** The files of the app's authentication: src/server/auth.* and what src/server/auth/ holds. */
export const AUTH_FILES = ["src/server/auth.ts", "src/server/auth.tsx", "src/server/auth/index.ts", "src/server/auth.js", "src/server/auth/index.js"];

const readText = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};
const sameDir = (p) => {
  const flat = resolve(p).replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? flat.toLowerCase() : flat;
};

/**
 * The major version of a package the app runs: the installed one first (its node_modules, then those
 * of the folders above it, up to `projectDir` when given, where a monorepo hoists it), then the range
 * of its package.json; null when neither says (a tag such as "beta", a workspace link).
 */
export function packageMajor(webDir, name, { projectDir = null } = {}) {
  const top = projectDir ? sameDir(projectDir) : null;
  for (let d = resolve(webDir); ; d = dirname(d)) {
    const text = readText(join(d, "node_modules", name, "package.json"));
    if (text !== null) {
      try {
        const major = Number(String(JSON.parse(text).version).split(".")[0]);
        if (Number.isInteger(major) && major > 0) return major;
      } catch {
        // An unreadable copy: the range says it.
      }
      break;
    }
    if ((top !== null && sameDir(d) === top) || dirname(d) === d) break;
  }
  try {
    const pkg = JSON.parse(readText(join(webDir, "package.json")) ?? "{}");
    const range = String({ ...pkg.devDependencies, ...pkg.dependencies }[name] ?? "");
    const m = range.match(/^[\^~>=v\s]*(\d+)(?:\.|$)/);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

/** The authentication files the app has: src/server/auth.* and what src/server/auth/ holds. */
export function authSources(webDir) {
  const files = AUTH_FILES.filter((f) => existsSync(join(webDir, f)));
  try {
    for (const e of readdirSync(join(webDir, "src", "server", "auth"), { withFileTypes: true })) {
      if (e.isFile() && /\.(ts|tsx|js|mjs)$/.test(e.name)) files.push(`src/server/auth/${e.name}`);
    }
  } catch {
    // No auth folder.
  }
  return [...new Set(files)];
}

/**
 * Whether the barrier may go in, read in the project: `reason` is `next-auth-4` (a next-auth older
 * than 5), `custom-cookie` (an authentication file that configures `cookies` or `sessionToken`, read
 * in its code, comments and strings left out), or null. `nextAuth` and `customCookie` say what was read.
 */
export function barrierBlock(webDir, { projectDir = null } = {}) {
  const nextAuth = packageMajor(webDir, "next-auth", { projectDir });
  const customCookie = authSources(webDir).some((f) => /\bcookies\s*:|\bsessionToken\s*:/.test(maskSource(readText(join(webDir, f)) ?? "")));
  const reason = nextAuth !== null && nextAuth < 5 ? "next-auth-4" : customCookie ? "custom-cookie" : null;
  return { nextAuth, customCookie, reason };
}

// ─── Reading a source file (the masker of repair-admin-gate.mjs, 3.4.18) ─────

/** The words after which an expression starts: a string or a regular expression may follow them. */
const BEFORE_EXPRESSION = new Set(["return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "yield", "await", "instanceof", "from", "import", "export", "default", "as", "satisfies", "extends", "module"]);
/** The punctuation after which an expression starts. Never a closing brace: in JSX, what follows
 *  `{name}` is text (`{name}'s`), or the slash of a self-closing tag (`<A b={c} />`). */
const BEFORE_EXPRESSION_CHARS = "(,=:[!&|?{;~+-*%<>^";

/**
 * The source with its comments, and the insides of its strings, template literals and regular
 * expressions, turned into spaces (line breaks kept): what is left is the code, at the same offsets.
 * A quote opens a string only where an expression can start (after a punctuation or a keyword, never
 * right after a word): an apostrophe in JSX text (`l'été`) is text. A quote that meets a line break
 * before its closing one is not a string either.
 */
export function maskSource(src) {
  const out = src.split("");
  const n = src.length;
  const blank = (a, b) => {
    for (let k = a; k < b && k < n; k += 1) if (out[k] !== "\n" && out[k] !== "\r") out[k] = " ";
  };
  let prevChar = "";
  let prevWord = "";
  const regexEnd = (i) => {
    let j = i + 1;
    let inClass = false;
    while (j < n) {
      const ch = src[j];
      if (ch === "\n" || ch === "\r") return -1;
      if (ch === "\\") {
        j += 2;
        continue;
      }
      if (ch === "[") inClass = true;
      else if (ch === "]") inClass = false;
      else if (ch === "/" && !inClass) {
        j += 1;
        while (j < n && /[a-z]/i.test(src[j])) j += 1;
        return j;
      }
      j += 1;
    }
    return -1;
  };
  const template = (start) => {
    let i = start;
    let from = start;
    while (i < n) {
      const c = src[i];
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === "`") {
        blank(from, i);
        return i + 1;
      }
      if (c === "$" && src[i + 1] === "{") {
        blank(from, i);
        const close = code(i + 2, true);
        i = close + 1;
        from = i;
        continue;
      }
      i += 1;
    }
    blank(from, n);
    return n;
  };
  // Code until the end, or (inside a template's ${...}) until the brace that closes it.
  const code = (start, inExpression) => {
    let i = start;
    let depth = 0;
    while (i < n) {
      const c = src[i];
      const d = src[i + 1];
      if (c === "/" && d === "/") {
        let e = src.indexOf("\n", i);
        if (e < 0) e = n;
        blank(i, e);
        i = e;
        continue;
      }
      if (c === "/" && d === "*") {
        const e = src.indexOf("*/", i + 2);
        const end = e < 0 ? n : e + 2;
        blank(i, end);
        i = end;
        continue;
      }
      const expressionStarts = prevChar === "" || BEFORE_EXPRESSION_CHARS.includes(prevChar) || BEFORE_EXPRESSION.has(prevWord);
      if (c === "'" || c === '"') {
        if (expressionStarts) {
          let j = i + 1;
          while (j < n && src[j] !== c && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
          if (j < n && src[j] === c) {
            blank(i + 1, j);
            i = j + 1;
            prevChar = c;
            prevWord = "";
            continue;
          }
        }
        prevChar = c;
        prevWord = "";
        i += 1;
        continue;
      }
      if (c === "`") {
        i = template(i + 1);
        prevChar = "`";
        prevWord = "";
        continue;
      }
      if (c === "/" && expressionStarts) {
        const end = regexEnd(i);
        if (end > 0) {
          blank(i + 1, end);
          i = end;
          prevChar = "/";
          prevWord = "";
          continue;
        }
      }
      if (inExpression) {
        if (c === "{") depth += 1;
        else if (c === "}") {
          if (depth === 0) return i;
          depth -= 1;
        }
      }
      if (/[A-Za-z_$]/.test(c)) {
        let j = i + 1;
        while (j < n && /[\w$]/.test(src[j])) j += 1;
        prevWord = src.slice(i, j);
        prevChar = src[j - 1];
        i = j;
        continue;
      }
      if (!/\s/.test(c)) {
        prevChar = c;
        prevWord = "";
      }
      i += 1;
    }
    return n;
  };
  code(0, false);
  return out.join("");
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
  const check = args.includes("--check");
  if (!existsSync(join(webDir, "package.json"))) {
    console.error(`No package.json in ${webDir}: pass --web-dir <app folder>.`);
    process.exit(1);
  }
  const helper = ensureRequireAdmin(webDir, { check });
  const middleware = ensureAdminMiddleware(webDir, { check });
  if (middleware.status === "skipped") {
    console.log(`No middleware written (${middleware.reason}): ${BARRIER_REASONS[middleware.reason]}. The pages stay protected by requireAdmin().`);
  }
  if (middleware.status === "existing") {
    console.log(`The project already has a middleware (${middleware.file}): left as it is. Merge the admin gate into it by hand when that is safe (templates/auth/admin/middleware.ts), or tell the person what to add.`);
  }
  console.log(JSON.stringify({ helper, middleware }));
}
