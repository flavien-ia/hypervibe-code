// deploy-output.mjs - Read the production alias URL and the deployment URL out of the output
// of `vercel deploy --prod` (the folder deploy of this module).
//
// Two traps, seen on a real /bootstrap on 2026-09-10 with Vercel CLI 59:
//   - labels are aligned in columns with no colon
//     ("▲ Aliased         https://x.vercel.app"), where older CLIs printed
//     "Aliased: https://x.vercel.app";
//   - the production line comes right after the spinner's ANSI sequences
//     (ESC[2K ESC[1A ESC[2K ESC[G), even when the output is captured rather
//     than shown in a terminal.
// So every ANSI sequence is stripped first, then both label forms are accepted.
//
// A third one, measured on 2026-12-11 with CLI 59 and 69: run by an AI agent, the command line
// prints a JSON report on stdout instead of the bare address, and labels a preview "Preview".
// A preview deployed from its folder was then reported as a failure although it was online.

// CSI (colors, erase, cursor moves) and OSC (terminal hyperlinks).
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

/** Remove ANSI escape sequences from terminal output. */
export function stripAnsi(text) {
  return String(text ?? "").replace(ANSI, "");
}

// A whole *.vercel.app URL: nothing may follow ".vercel.app" that would
// extend the host name (".vercel.app.example.com" is rejected).
const VERCEL_URL = String.raw`(https:\/\/[^\s]+?\.vercel\.app)(?![\w.-])`;

function afterLabel(text, label) {
  return new RegExp(String.raw`\b${label}:?\s+` + VERCEL_URL).exec(text)?.[1] ?? null;
}

/** The address in the JSON report the command line prints on stdout for an agent, or null. */
function reportedUrl(stdout) {
  const from = stdout.indexOf("{");
  const to = stdout.lastIndexOf("}");
  if (from < 0 || to < from) return null;
  try {
    const url = JSON.parse(stdout.slice(from, to + 1))?.deployment?.url;
    return typeof url === "string" && new RegExp(`^${VERCEL_URL}$`).test(url) ? url : null;
  } catch {
    return null;
  }
}

/**
 * The address of the deployment just made, in production or in preview: the JSON report first,
 * then the labels, then the bare address on stdout, and the alias as a last resort.
 * @param {string} stdout
 * @param {string} stderr
 * @returns {string | null}
 */
export function deploymentUrl(stdout, stderr) {
  const said = stripAnsi(stdout);
  const all = `${said}\n${stripAnsi(stderr)}`;
  const { productionUrl, aliasUrl } = parseDeployOutput(all);
  const bare = said.split(/\s+/).find((w) => new RegExp(`^${VERCEL_URL}$`).test(w)) ?? null;
  return reportedUrl(said) ?? productionUrl ?? bare ?? afterLabel(all, "Preview") ?? aliasUrl;
}

/**
 * @param {string} output stdout + stderr of `vercel --prod`
 * @returns {{ aliasUrl: string | null, productionUrl: string | null }}
 */
export function parseDeployOutput(output) {
  const clean = stripAnsi(output);
  return {
    aliasUrl: afterLabel(clean, "Aliased"),
    productionUrl: afterLabel(clean, "Production"),
  };
}
