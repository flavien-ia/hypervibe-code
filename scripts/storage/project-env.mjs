// project-env.mjs - What a project's environment files say, merged as the framework reads them.
//
// Files, lowest priority first (a later one overrides an earlier one): .env,
// .env.development, .env.development.local, .env.local. At the project's root, then in
// apps/web/ (the monorepo layout, where the site lives and where its .env.local is
// written): apps/web wins over the root.
//
// Values only, never printed: the callers take the names they need (the storage settings,
// a collaborator's project-scoped token).

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const FILES = [".env", ".env.development", ".env.development.local", ".env.local"];

/** One dotenv file: `KEY=value`, `export KEY=value`, quoted values (double quotes unescape
 *  \n), an unquoted value's trailing ` # comment` dropped. */
export function parseEnv(text) {
  const out = {};
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2];
    const quote = value[0];
    if ((quote === '"' || quote === "'" || quote === "`") && value.indexOf(quote, 1) > 0) {
      value = value.slice(1, value.indexOf(quote, 1));
      if (quote === '"') value = value.replace(/\\n/g, "\n");
    } else {
      value = value.replace(/\s+#.*$/, "").trim();
    }
    out[m[1]] = value;
  }
  return out;
}

/** @param {string} projectDir @returns {Record<string, string>} */
export function readProjectEnv(projectDir = process.cwd()) {
  const root = resolve(projectDir);
  const merged = {};
  for (const dir of [root, join(root, "apps", "web")]) {
    for (const file of FILES) {
      const p = join(dir, file);
      if (!existsSync(p)) continue;
      try {
        Object.assign(merged, parseEnv(readFileSync(p, "utf8")));
      } catch {
        // an unreadable file is skipped, the next one may still speak
      }
    }
  }
  return merged;
}
