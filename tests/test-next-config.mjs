#!/usr/bin/env node
// test-next-config.mjs - What a host asks of the project's configuration: its Next.js configuration
// (scripts/host/next-config.mjs: the standalone output an image needs, written inside the existing
// config object, only for the image's build, never over what the person wrote; the configuration it
// writes is imported for real, with and without the variable, to see what Next.js would read), and
// the pnpm its image installs with (scripts/host/package-manager.mjs).
//
//   node tests/test-next-config.mjs

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const { applyNextConfig } = await import(pathToFileURL(join(HERE, "..", "scripts", "host", "next-config.mjs")).href);
const { pinPackageManager } = await import(pathToFileURL(join(HERE, "..", "scripts", "host", "package-manager.mjs")).href);
const WORK = mkdtempSync(join(tmpdir(), "hv-next-config-"));
const HINT = { output: "standalone", whenEnv: "HYPERVIBE_STANDALONE" };

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 400)})`}`);
}
let n = 0;
function project(files) {
  n += 1;
  const dir = join(WORK, `p${n}`);
  mkdirSync(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) writeFileSync(join(dir, rel), content);
  return dir;
}
/** What Next.js would read: the config's `output`, imported in a process of its own. */
function outputOf(file, withVar) {
  const env = { ...process.env };
  delete env.HYPERVIBE_STANDALONE;
  if (withVar) env.HYPERVIBE_STANDALONE = "1";
  const code = `const m = await import(${JSON.stringify(pathToFileURL(file).href)}); console.log(String(m.default.output));`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : `exit ${r.status}: ${r.stderr.trim().slice(0, 200)}`;
}
/** What Next.js would answer: the config's headers(), called in a process of its own, as
 *  "<X-Robots-Tag or none> <how many headers>". */
function robotsOf(file, withVar) {
  const env = { ...process.env };
  delete env.HYPERVIBE_PREVIEW;
  if (withVar) env.HYPERVIBE_PREVIEW = "1";
  const code = [
    `const m = await import(${JSON.stringify(pathToFileURL(file).href)});`,
    "const rules = m.default.headers ? await m.default.headers() : [];",
    "const all = rules.flatMap((r) => r.headers);",
    'const x = all.find((h) => h.key === "X-Robots-Tag");',
    'console.log(`${x ? x.value : "none"} ${all.length}`);',
  ].join(" ");
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : `exit ${r.status}: ${r.stderr.trim().slice(0, 200)}`;
}
const HINT_PV = { ...HINT, noindexWhenEnv: "HYPERVIBE_PREVIEW" };

const T3 = [
  "/**",
  " * Run `build` or `dev` with `SKIP_ENV_VALIDATION` to skip env validation.",
  " */",
  "",
  "/** @type {import(\"next\").NextConfig} */",
  "const config = {};",
  "",
  "export default config;",
  "",
].join("\n");

const SECURED = [
  "const securityHeaders = [",
  '  { key: "X-Content-Type-Options", value: "nosniff" },',
  "];",
  "",
  "/** @type {import(\"next\").NextConfig} */",
  "const config = {",
  "  poweredByHeader: false,",
  "  reactStrictMode: true,",
  "  async headers() {",
  '    return [{ source: "/(.*)", headers: securityHeaders }];',
  "  },",
  "};",
  "",
  "export default config;",
  "",
].join("\n");

try {
  // ── The configuration T3 writes: an empty object ──────────────────────────
  {
    const dir = project({ "next.config.mjs": T3 });
    const file = join(dir, "next.config.mjs");
    const first = applyNextConfig(dir, HINT);
    const text = readFileSync(file, "utf8");
    check("an empty config object gets the line, its closing brace on a line of its own", first.state === "written" && first.file === "next.config.mjs" && /const config = \{\n(?:  \/\/.*\n)+  output: process\.env\.HYPERVIBE_STANDALONE \? "standalone" : undefined,\n\};/.test(text), text);
    check("... the image's build reads the standalone output (the variable set)", outputOf(file, true) === "standalone", outputOf(file, true));
    check("... every other build keeps the usual output (the variable unset)", outputOf(file, false) === "undefined", outputOf(file, false));
    const again = applyNextConfig(dir, HINT);
    check("a second pass changes nothing: current", again.state === "current" && readFileSync(file, "utf8") === text);
  }

  // ── After the security headers: the object already carries options ─────────
  {
    const dir = project({ "next.config.js": SECURED, "package.json": JSON.stringify({ type: "module" }) });
    const file = join(dir, "next.config.js");
    const r = applyNextConfig(dir, HINT);
    const text = readFileSync(file, "utf8");
    check("an object with options: the line goes first inside it, every option kept", r.state === "written" && text.includes("const config = {\n  // ") && ["poweredByHeader: false,", "reactStrictMode: true,", "async headers()", "const securityHeaders"].every((s) => text.includes(s)), text);
    check("... and the configuration still loads, with the right output either way", outputOf(file, true) === "standalone" && outputOf(file, false) === "undefined", `${outputOf(file, true)} / ${outputOf(file, false)}`);
  }

  // ── A TypeScript configuration, typed ──────────────────────────────────────
  {
    const src = 'import type { NextConfig } from "next";\n\nconst nextConfig: NextConfig = {\n  images: { unoptimized: true },\n};\n\nexport default nextConfig;\n';
    const dir = project({ "next.config.ts": src });
    const r = applyNextConfig(dir, HINT);
    const text = readFileSync(join(dir, "next.config.ts"), "utf8");
    check("a typed TypeScript configuration: found by its annotation, written the same way", r.state === "written" && r.file === "next.config.ts" && text.includes('const nextConfig: NextConfig = {\n  // ') && text.includes("images: { unoptimized: true },"), text);
  }

  // ── A wrapped configuration (next-intl) ────────────────────────────────────
  {
    const src = 'import createNextIntlPlugin from "next-intl/plugin";\n\nconst withNextIntl = createNextIntlPlugin();\n\nconst config = {\n  reactStrictMode: true,\n};\n\nexport default withNextIntl(config);\n';
    const dir = project({ "next.config.mjs": src });
    const r = applyNextConfig(dir, HINT);
    const text = readFileSync(join(dir, "next.config.mjs"), "utf8");
    check("a wrapped configuration: the object inside the wrapper gets the line, the wrapper is kept", r.state === "written" && text.includes("export default withNextIntl(config);") && /const config = \{\n(?:  \/\/.*\n)+  output: process\.env\.HYPERVIBE_STANDALONE/.test(text), text);
  }

  // ── What is never overwritten ──────────────────────────────────────────────
  {
    const src = 'const config = {\n  output: "export",\n};\n\nexport default config;\n';
    const dir = project({ "next.config.mjs": src });
    const r = applyNextConfig(dir, HINT);
    check("an output already set to something else: left as it is, and said (review)", r.state === "review" && /already sets an output/.test(r.reason) && readFileSync(join(dir, "next.config.mjs"), "utf8") === src, JSON.stringify(r));
  }
  {
    const src = "export default {\n  reactStrictMode: true,\n};\n";
    const dir = project({ "next.config.mjs": src });
    const r = applyNextConfig(dir, HINT);
    check("no config object it can find: left as it is, and the line to add is said", r.state === "review" && r.reason.includes("output: process.env.HYPERVIBE_STANDALONE") && readFileSync(join(dir, "next.config.mjs"), "utf8") === src, JSON.stringify(r));
  }
  {
    const dir = project({ "package.json": "{}" });
    const r = applyNextConfig(dir, HINT);
    check("no configuration file: nothing created, said", r.state === "review" && r.file === null && /No next\.config/.test(r.reason));
  }

  // ── The request itself ─────────────────────────────────────────────────────
  {
    const dir = project({ "next.config.mjs": T3 });
    const none = [null, undefined, {}].map((h) => applyNextConfig(dir, h).state);
    check("a host that asks nothing: none, and nothing touched", none.every((s) => s === "none") && readFileSync(join(dir, "next.config.mjs"), "utf8") === T3);
    const unknown = [{ output: "export" }, { output: "standalone", images: {} }, { output: "standalone", whenEnv: "pas une variable" }].map((h) => applyNextConfig(dir, h));
    check("a request this harness does not know is never half-applied: review, nothing touched", unknown.every((r) => r.state === "review") && readFileSync(join(dir, "next.config.mjs"), "utf8") === T3, JSON.stringify(unknown.map((r) => r.state)));
    const always = project({ "next.config.mjs": T3 });
    const r = applyNextConfig(always, { output: "standalone" });
    const text = readFileSync(join(always, "next.config.mjs"), "utf8");
    check("without whenEnv, the standalone output for every build", r.state === "written" && text.includes('  output: "standalone",') && outputOf(join(always, "next.config.mjs"), false) === "standalone");
  }

  // ── A preview kept out of search engines (noindexWhenEnv) ──────────────────
  // A host that does not do it by itself builds a preview with the variable set (trial at
  // Scaleway, 30/09/2026: a preview said `index, follow`). Next.js computes headers when it builds.
  {
    const dir = project({ "next.config.js": SECURED, "package.json": JSON.stringify({ type: "module" }) });
    const file = join(dir, "next.config.js");
    const r = applyNextConfig(dir, HINT_PV);
    const text = readFileSync(file, "utf8");
    const arr = text.slice(text.indexOf("const securityHeaders"), text.indexOf("\n];") + 3);
    check("the harness's security headers get the noindex of a preview, inside their list", r.state === "written" && arr.includes('...(process.env.HYPERVIBE_PREVIEW ? [{ key: "X-Robots-Tag", value: "noindex" }] : []),') && arr.includes("X-Content-Type-Options"), text);
    check("... a preview's build answers noindex, with the security headers", robotsOf(file, true) === "noindex 2", robotsOf(file, true));
    check("... every other build answers as before, indexable", robotsOf(file, false) === "none 1", robotsOf(file, false));
    check("... and the output is written in the same pass", outputOf(file, true) === "standalone" && outputOf(file, false) === "undefined");
    const again = applyNextConfig(dir, HINT_PV);
    check("... a second pass changes nothing: current", again.state === "current" && readFileSync(file, "utf8") === text);
  }
  {
    const dir = project({ "next.config.mjs": T3 });
    const file = join(dir, "next.config.mjs");
    const r = applyNextConfig(dir, HINT_PV);
    check("a configuration without headers gets a headers() of its own, next to the output", r.state === "written" && readFileSync(file, "utf8").includes("async headers()") && robotsOf(file, true) === "noindex 1" && robotsOf(file, false) === "none 0" && outputOf(file, true) === "standalone", readFileSync(file, "utf8"));
    check("... and it is current afterwards", applyNextConfig(dir, HINT_PV).state === "current");
  }
  {
    const src = 'const config = {\n  async headers() {\n    return [{ source: "/(.*)", headers: [{ key: "X-Frame-Options", value: "DENY" }] }];\n  },\n};\n\nexport default config;\n';
    const dir = project({ "next.config.mjs": src });
    const file = join(dir, "next.config.mjs");
    const r = applyNextConfig(dir, HINT_PV);
    const text = readFileSync(file, "utf8");
    check("headers() of the person's own: never rewritten, the noindex said to add by hand (review)", r.state === "review" && /headers\(\) of its own/.test(r.reason) && /X-Robots-Tag/.test(r.reason) && !text.includes("X-Robots-Tag") && text.includes('key: "X-Frame-Options"'), JSON.stringify(r));
    check("... what could be written is: the output", text.includes("output: process.env.HYPERVIBE_STANDALONE") && outputOf(file, true) === "standalone");
  }
  {
    // Security headers that no headers() serves: a line inside them would change nothing.
    const src = "const securityHeaders = [];\n\nconst config = {\n  poweredByHeader: false,\n};\n\nexport default config;\n";
    const dir = project({ "next.config.mjs": src });
    const file = join(dir, "next.config.mjs");
    const r = applyNextConfig(dir, HINT_PV);
    check("security headers that no headers() serves: a headers() of its own, which does answer", r.state === "written" && robotsOf(file, true) === "noindex 1" && robotsOf(file, false) === "none 0" && readFileSync(file, "utf8").includes("const securityHeaders = [];"), `${JSON.stringify(r)} ${robotsOf(file, true)}`);
  }
  {
    const src = 'const securityHeaders = [{ key: "X-Content-Type-Options", value: "nosniff" }];\n\nconst config = {\n  async headers() {\n    return [{ source: "/(.*)", headers: securityHeaders }];\n  },\n};\n\nexport default config;\n';
    const dir = project({ "next.config.mjs": src });
    const r = applyNextConfig(dir, HINT_PV);
    check("security headers not written as the harness writes them (one line): the noindex said, never guessed", r.state === "review" && /not written as the harness writes them/.test(r.reason) && !readFileSync(join(dir, "next.config.mjs"), "utf8").includes("X-Robots-Tag"), JSON.stringify(r));
  }
  {
    const dir = project({ "next.config.mjs": SECURED });
    const r = applyNextConfig(dir, HINT_PV, { write: false });
    check("write: false with the noindex asked: missing, the file untouched", r.state === "missing" && readFileSync(join(dir, "next.config.mjs"), "utf8") === SECURED);
    const bad = applyNextConfig(dir, { ...HINT, noindexWhenEnv: "pas une variable" });
    check("a noindex variable that is not one: review, nothing touched", bad.state === "review" && readFileSync(join(dir, "next.config.mjs"), "utf8") === SECURED);
  }

  // ── Reading only, and line endings ─────────────────────────────────────────
  {
    const dir = project({ "next.config.mjs": T3 });
    const r = applyNextConfig(dir, HINT, { write: false });
    check("write: false reads only: missing, the file untouched", r.state === "missing" && readFileSync(join(dir, "next.config.mjs"), "utf8") === T3);
    const crlf = project({ "next.config.mjs": SECURED.split("\n").join("\r\n") });
    applyNextConfig(crlf, HINT);
    const text = readFileSync(join(crlf, "next.config.mjs"), "utf8");
    check("a file with Windows line endings keeps them, every line", text.split("\r\n").length - 1 === text.split("\n").length - 1 && text.includes("HYPERVIBE_STANDALONE"));
  }

  // ── The pnpm an image installs the project with (scripts/host/package-manager.mjs) ──
  // The real trial of 30/09/2026 built with pnpm 12.8.1 a project made with pnpm 11.1.1: corepack
  // takes the latest unless package.json names one.
  {
    const PKG = '{\n  "name": "atelier",\n  "private": true,\n  "scripts": {\n    "build": "next build"\n  }\n}\n';
    const dir = project({ "package.json": PKG });
    const r = pinPackageManager(dir, { version: "11.1.1" });
    const text = readFileSync(join(dir, "package.json"), "utf8");
    const pkg = JSON.parse(text);
    check("package.json records the pnpm that made the lockfile, everything else kept, same indentation", r.state === "written" && r.value === "pnpm@11.1.1" && pkg.packageManager === "pnpm@11.1.1" && pkg.scripts.build === "next build" && text.startsWith('{\n  "name"') && text.endsWith("}\n"), text);
    const again = pinPackageManager(dir, { version: "12.8.1" });
    check("... never changed afterwards: another pnpm on the machine later does not move it", again.state === "current" && again.value === "pnpm@11.1.1" && readFileSync(join(dir, "package.json"), "utf8") === text);
    const read = pinPackageManager(project({ "package.json": PKG }), { version: "11.1.1", write: false });
    check("write: false reads only: missing, with the value it would write", read.state === "missing" && read.value === "pnpm@11.1.1");
    const npm = project({ "package.json": '{\n  "name": "a",\n  "packageManager": "npm@10.8.0"\n}\n' });
    const other = pinPackageManager(npm, { version: "11.1.1" });
    check("a project that names another package manager: left as it is, and said", other.state === "review" && /npm@10\.8\.0/.test(other.reason) && readFileSync(join(npm, "package.json"), "utf8").includes('"npm@10.8.0"'));
    check("no package.json, or no version of pnpm to read: said, nothing written", pinPackageManager(project({ "next.config.mjs": T3 }), { version: "11.1.1" }).state === "review" && pinPackageManager(project({ "package.json": PKG }), { version: "pas une version" }).state === "review");
    const crlf = project({ "package.json": PKG.split("\n").join("\r\n") });
    pinPackageManager(crlf, { version: "11.1.1" });
    const back = readFileSync(join(crlf, "package.json"), "utf8");
    check("... and a package.json with Windows line endings keeps them", back.split("\r\n").length - 1 === back.split("\n").length - 1 && back.includes('"packageManager": "pnpm@11.1.1"'));
  }
} catch (e) {
  failures += 1;
  console.log(`FAIL the recette stopped: ${e?.stack ?? e}`);
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks`);
if (failures) {
  console.error(`${failures} FAILURE(S)`);
  process.exit(1);
}
