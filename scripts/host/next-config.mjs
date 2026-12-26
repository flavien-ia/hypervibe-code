// next-config.mjs - What a host asks of the project's Next.js configuration (the `nextConfig` of
// its module's runtime()), written into next.config.(ts|mjs|js) as the harness writes everything
// there (setup-security.mjs): inside the existing config object, never regenerated. The object may
// be wrapped (next-intl), or carry the person's own options.
//
// Two requests are known today:
//   - the standalone output an image needs (a host that runs an image). With `whenEnv`, only when
//     that variable is set, which the host's Dockerfile does for the image's build: a `pnpm build`
//     on a machine keeps Next.js's usual output (on Windows, copying pnpm's linked dependencies into
//     a standalone folder can fail for lack of the right to make links), and `next start` keeps
//     working.
//   - `noindexWhenEnv`: a host that does not keep its previews out of search engines by itself
//     builds a preview with that variable set, and the project then answers `X-Robots-Tag: noindex`
//     on every response of that build (a preview of the trial of 30/09/2026 said `index,
//     follow`). Written into the security headers the harness writes (setup-security.mjs) when a
//     headers() serves them, or as a headers() of its own when the project has none. Next.js
//     computes its headers when it builds: the variable counts at the build, not at run time.
//
//   import { applyNextConfig } from "./next-config.mjs";
//   applyNextConfig(projectDir, runtime.nextConfig [, { write: false }])
//     -> { state: "written" | "missing" | "current" | "none" | "review", file, reason? }
//
// "none": the host asks nothing. "missing": what `write: false` answers where it would write.
// "review": what could not be written, `reason` saying what to do by hand (no configuration file, a
// config object it cannot find, an output already set to something else, headers of the person's own
// without the harness's security headers, a request this harness does not know); what could be
// written is. The caller says it; it never fails a whole run.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const FILES = ["next.config.ts", "next.config.mjs", "next.config.js"];
const KNOWN = new Set(["output", "whenEnv", "noindexWhenEnv"]);
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;
/** The config object literal, found as setup-security.mjs finds it: `const <name>[: Type] = {`. */
const OBJECT = /(const\s+\w+\s*(?::\s*[\w.]+)?\s*=\s*\{)(\s*\})?/;
/** The security headers setup-security.mjs writes: `const securityHeaders[: Type] = [`. */
const SECURITY_HEADERS = /const\s+securityHeaders\b[^=\n]*=\s*\[/;

/** The output line the request becomes, and its comment. */
function outputLines(hint) {
  if (hint.whenEnv) {
    return [
      "  // The site's host runs an image built from Next.js's standalone output: its Dockerfile sets",
      `  // ${hint.whenEnv}. Every other build keeps the usual output (pnpm build, next start).`,
      `  output: process.env.${hint.whenEnv} ? "standalone" : undefined,`,
    ];
  }
  return ["  // The site's host runs Next.js's standalone output.", '  output: "standalone",'];
}

const NOINDEX_COMMENT = (env, pad) => [
  `${pad}// A preview is kept out of search engines: the site's host builds it with ${env} set,`,
  `${pad}// and does not do it by itself.`,
];
/** The line added to the harness's security headers. */
const noindexHeader = (env) => `  ...(process.env.${env} ? [{ key: "X-Robots-Tag", value: "noindex" }] : []),`;
/** A headers() of its own, for a configuration that has none. */
const noindexHeadersKey = (env) => [
  ...NOINDEX_COMMENT(env, "  "),
  "  async headers() {",
  `    return process.env.${env} ? [{ source: "/(.*)", headers: [{ key: "X-Robots-Tag", value: "noindex" }] }] : [];`,
  "  },",
];

/** @param {string} projectDir
 *  @param {{output?: string, whenEnv?: string, noindexWhenEnv?: string}|null|undefined} hint
 *  @param {{write?: boolean}} [opts]  write: false reads only ("missing" where it would write) */
export function applyNextConfig(projectDir, hint, { write = true } = {}) {
  if (!hint || typeof hint !== "object" || Object.keys(hint).length === 0) return { state: "none", file: null };
  const unknown = Object.keys(hint).filter((k) => !KNOWN.has(k));
  const badEnv = [hint.whenEnv, hint.noindexWhenEnv].some((v) => v !== undefined && !ENV_NAME.test(String(v)));
  if (unknown.length || hint.output !== "standalone" || badEnv) {
    return { state: "review", file: null, reason: `The site's host asks the Next.js configuration for something this harness does not write (${JSON.stringify(hint)}): set it by hand.` };
  }
  const when = hint.whenEnv ? ` when ${hint.whenEnv} is set` : "";
  const noindex = hint.noindexWhenEnv ?? null;
  const name = FILES.find((f) => existsSync(join(projectDir, f)));
  if (!name) {
    const also = noindex ? `, and answer X-Robots-Tag: noindex on every response when ${noindex} is set (a preview)` : "";
    return { state: "review", file: null, reason: `No next.config.(ts|mjs|js) in the project: build the standalone output${when} by hand (output: "standalone")${also}.` };
  }
  const file = join(projectDir, name);
  const raw = readFileSync(file, "utf8");
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  let text = raw.split("\r\n").join("\n");
  const reviews = [];
  let changed = false;

  // 1. The noindex of a preview: into the harness's security headers when a headers() serves them,
  //    as a headers() of its own when there is none, said to add by hand otherwise.
  const intoObject = [];
  if (noindex) {
    const lines = text.split("\n");
    const done = lines.some((l) => l.includes(`process.env.${noindex}`) && l.includes("X-Robots-Tag"));
    if (!done) {
      const start = SECURITY_HEADERS.exec(text);
      if (!/\bheaders\s*\(/.test(text)) {
        intoObject.push(...noindexHeadersKey(noindex));
      } else if (start && /\bheaders\s*:\s*securityHeaders\b/.test(text)) {
        const from = text.slice(0, start.index).split("\n").length - 1;
        const close = lines.findIndex((l, i) => i > from && l.trim() === "];");
        if (close < 0) {
          reviews.push(`The security headers of ${name} are not written as the harness writes them: add ${noindexHeader(noindex).trim()} to them by hand.`);
        } else {
          lines.splice(close, 0, ...NOINDEX_COMMENT(noindex, "  "), noindexHeader(noindex));
          text = lines.join("\n");
          changed = true;
        }
      } else {
        reviews.push(`${name} has headers() of its own: make them answer X-Robots-Tag: noindex on every response when ${noindex} is set (a preview), by hand.`);
      }
    }
  }

  // 2. The output, first inside the config object (with the headers() of step 1 when there is one).
  const outLines = outputLines(hint);
  const outLine = outLines[outLines.length - 1].trim();
  if (!text.includes(outLine)) {
    if (/\boutput\s*:/.test(text)) {
      reviews.push(`${name} already sets an output: make it "standalone"${when}, by hand, keeping what it does now.`);
    } else {
      intoObject.unshift(...outLines);
    }
  }
  if (intoObject.length) {
    const m = OBJECT.exec(text);
    if (!m) {
      reviews.push(`The config object of ${name} was not found: add ${intoObject.filter((l) => !l.trim().startsWith("//")).map((l) => l.trim()).join(" ")} to it by hand.`);
    } else {
      // An empty object (`= {}`) gets its closing brace on a line of its own.
      const inserted = m[2] ? `${m[1]}\n${intoObject.join("\n")}\n}` : `${m[1]}\n${intoObject.join("\n")}`;
      text = text.slice(0, m.index) + inserted + text.slice(m.index + m[0].length);
      changed = true;
    }
  }

  if (changed && write) writeFileSync(file, text.split("\n").join(eol), "utf8");
  if (reviews.length) return { state: "review", file: name, reason: reviews.join(" ") };
  if (!changed) return { state: "current", file: name };
  return { state: write ? "written" : "missing", file: name };
}
