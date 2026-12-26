// fake-site.mjs - A throwaway Next.js project the setup scripts really run on, for the recettes only.
//
// `pnpm` and `npx` are stand-ins put first in the PATH: they answer 0, install nothing and write
// each command down (calls()). The vault is the stand-in of fake-bw.mjs, with no account on the
// machine, wired by a preload; the machine's own manifest and folders are never read. Nothing
// reaches the network: the project is linked to no site.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const url = (...rel) => pathToFileURL(join(...rel)).href;

const TRPC = `import { initTRPC } from "@trpc/server";\n\nconst t = initTRPC.create();\nexport const createTRPCRouter = t.router;\nexport const publicProcedure = t.procedure;\nexport const adminProcedure = t.procedure;\n`;
const SCHEMA = `import { index, pgTableCreator } from "drizzle-orm/pg-core";\n\nexport const createTable = pgTableCreator((name) => \`atelier_\${name}\`);\n`;

// A harness whose scripts refuse any database but the person's own sandbox, and any change to
// production without the right to publish: its projects here have the one, the host says the
// other, and what goes to production through the repository is answered for, never sent.
const SANDBOXED = existsSync(join(ROOT, "scripts", "db-target.mjs"));
const MAY_PUBLISH = `import cp from "node:child_process";\nimport { syncBuiltinESMExports } from "node:module";\nconst real = cp.spawnSync;\ncp.spawnSync = (cmd, args, opts) => (/[\\\\/]host\\.mjs$/.test(String(args?.[0])) && args[1] === "status" ? { status: 0, stdout: '{"mayPublish":true}', stderr: "" } : /[\\\\/]push-env-vars\\.mjs$/.test(String(args?.[0])) ? { status: 0, stdout: "", stderr: "" } : real(cmd, args, opts));\nsyncBuiltinESMExports();\n`;

export function fakeSites() {
  const work = mkdtempSync(join(tmpdir(), "hv-site-"));
  const bin = join(work, "bin");
  const log = join(work, "calls.log");
  mkdirSync(bin);
  mkdirSync(join(work, "bw"));
  mkdirSync(join(work, "home"));
  writeFileSync(join(work, "bw", "state.json"), JSON.stringify({ status: { status: "unauthenticated", serverUrl: null } }));
  writeFileSync(join(bin, "stub.mjs"), `import { appendFileSync, copyFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(" ") + "\\n");\nconst script = process.argv.find((a) => a.endsWith(".mts"));\nif (script) copyFileSync(script, ${JSON.stringify(join(work, "last.mts"))});\nif (process.argv.includes("--version")) console.log("10.0.0");\n`);
  for (const tool of ["pnpm", "npx"]) {
    writeFileSync(join(bin, `${tool}.cmd`), `@"${process.execPath}" "%~dp0stub.mjs" ${tool} %*\r\n`);
    writeFileSync(join(bin, tool), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, "stub.mjs")}" ${tool} "$@"\n`);
    chmodSync(join(bin, tool), 0o755);
  }
  writeFileSync(
    join(work, "preload.mjs"),
    `${SANDBOXED ? MAY_PUBLISH : ""}import { useCliForRecette } from ${JSON.stringify(url(ROOT, "scripts/vault/providers/bitwarden/cli.mjs"))};\nimport { useSessionFileForRecette } from ${JSON.stringify(url(ROOT, "scripts/vault/providers/bitwarden/session.mjs"))};\nuseCliForRecette(process.execPath, [${JSON.stringify(join(HERE, "fake-bw.mjs"))}]);\nuseSessionFileForRecette(${JSON.stringify(join(work, "bw", "session"))});\n`,
  );
  // The folders ensureToolsInPath() would put in front, already in the PATH behind the stand-ins.
  const known = ["C:\\Program Files\\nodejs", "C:\\Program Files\\Git\\cmd", process.env.APPDATA && join(process.env.APPDATA, "npm"), process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "pnpm"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", join(homedir(), "Library", "pnpm"), join(homedir(), ".cargo", "bin"), join(homedir(), ".local", "bin"), join(homedir(), ".local", "share", "pnpm")].filter((d) => d && existsSync(d));
  const env = { ...process.env, HYPERVIBE_STACK_HOME: join(work, "home"), FAKE_BW_DIR: join(work, "bw") };
  for (const k of Object.keys(env)) if (/^path$/i.test(k)) delete env[k];
  env.PATH = [bin, dirname(process.execPath), ...known, process.env.PATH ?? process.env.Path].join(delimiter);
  delete env.DATABASE_URL;

  return {
    work,
    /** A project: `locale` for one /add-i18n has been through, `files` on top. */
    project(name, { locale = false, files = {} } = {}) {
      const dir = join(work, name);
      const base = {
        "package.json": JSON.stringify({ name, dependencies: { next: "15.5.0", "@trpc/server": "11.0.0", "drizzle-orm": "0.41.0", "next-auth": "5.0.0-beta.32" } }),
        "src/lib/rate-limit.ts": "export const checkRateLimit = () => ({ allowed: true });\n",
        "src/components/ui/textarea.tsx": "export {};\n",
        "src/server/db/schema.ts": SCHEMA,
        "src/server/api/trpc.ts": TRPC,
        "src/server/api/root.ts": 'import { createTRPCRouter } from "~/server/api/trpc";\n\nexport const appRouter = createTRPCRouter({\n});\n',
        "node_modules/qrcode/package.json": '{"name":"qrcode","version":"1.0.0","main":"index.js"}',
        "node_modules/qrcode/index.js": 'exports.toFile = async (f) => require("node:fs").writeFileSync(f, "png");\n',
        ...(locale
          ? {
              "src/i18n/routing.ts": 'export const routing = defineRouting({ locales: ["fr", "en"], defaultLocale: "fr", localePrefix: "as-needed" });\n',
              "messages/fr.json": '{\n  "common": {}\n}\n',
              "messages/en.json": '{\n  "common": {}\n}\n',
              "src/app/[locale]/layout.tsx": "export default function L({ children }) { return children; }\n",
              "src/app/[locale]/page.tsx": "export default function P() { return null; }\n",
              "src/middleware.ts": 'import createMiddleware from "next-intl/middleware";\nexport default createMiddleware(routing);\n',
            }
          : { "src/app/layout.tsx": "export default function L({ children }) { return children; }\n", "src/app/page.tsx": "export default function P() { return null; }\n" }),
        ...files,
      };
      if (SANDBOXED) base[".env"] = `HYPERVIBE_DB_TARGET=sandbox\n${base[".env"] ?? ""}`;
      for (const [rel, text] of Object.entries(base)) {
        mkdirSync(dirname(join(dir, rel)), { recursive: true });
        writeFileSync(join(dir, rel), text);
      }
      return dir;
    },
    run(script, dir, args = [], extraEnv = {}) {
      const opts = [process.env.NODE_OPTIONS, `--import=${url(work, "preload.mjs")}`].filter(Boolean).join(" ");
      const r = spawnSync(process.execPath, [join(ROOT, "scripts", script), ...args], { cwd: dir, encoding: "utf8", env: { ...env, NODE_OPTIONS: opts, ...extraEnv }, timeout: 120000 });
      let json = null;
      try {
        json = JSON.parse(String(r.stdout).trim().split("\n").pop());
      } catch {
        json = null;
      }
      return { status: r.status, json, text: `${r.stdout ?? ""}${r.stderr ?? ""}` };
    },
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []),
    /** The last throwaway script given to `npx tsx`, as it was then. */
    lastScript: () => (existsSync(join(work, "last.mts")) ? readFileSync(join(work, "last.mts"), "utf8") : null),
    /** Every file under src/app, sorted, with "/" separators. */
    appFiles(dir) {
      const out = [];
      const walk = (rel) => {
        for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) e.isDirectory() ? walk(`${rel}/${e.name}`) : out.push(`${rel}/${e.name}`);
      };
      walk("src/app");
      return out.sort();
    },
    end: () => rmSync(work, { recursive: true, force: true, maxRetries: 5 }),
  };
}
