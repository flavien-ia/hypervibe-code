#!/usr/bin/env node
// audit-clis.mjs - Report which CLIs are installed and logged in, WITHOUT ever hanging.
//
// The /start-hypervibe-code audit used to run the sign-in checks of the forge's, the host's and the clock's tools
// in one Bash block. Those are network calls: a single one hanging burned the whole
// 2-minute Bash timeout and the user got no report at all. Here every check runs with
// its own timeout, so one slow service degrades to `timeout` on that row only.
//
//   node audit-clis.mjs              # human table on stdout
//   node audit-clis.mjs --json       # machine-readable
//   node audit-clis.mjs --timeout 8  # per-check timeout in seconds (default 10); a sign-in
//                                    # check that does not answer in time is asked once more
//
// Exit code is always 0: "tool missing" is a finding to report, not a script failure.

import { spawnSync } from "node:child_process";
import { loadModule } from "./stack/resolve.mjs";
import { toolEnv } from "./forge/tool-path.mjs";
import { forgeChoice } from "./stack/forge-choice.mjs";

const args = process.argv.slice(2);
const JSON_OUT = args.includes("--json");
const ti = args.indexOf("--timeout");
const TIMEOUT_MS = (ti >= 0 && Number(args[ti + 1]) ? Number(args[ti + 1]) : 10) * 1000;

// The site host's own tools come from its module (requirements().clis: the name, the command
// that prints the version, the one that says who is signed in). An unreadable stack manifest
// leaves them out, said in the report rather than guessed.
// The forge's own tools come from its module the same way: the command line the projects' code
// is pushed and its automations followed with.
const notes = [];
async function toolsOf(capability, what) {
  try {
    const { module: mod } = await loadModule(capability, { projectDir: process.cwd() });
    return (typeof mod.requirements === "function" ? mod.requirements().clis ?? [] : []).map((c) => ({ name: c.name, version: c.version ?? `${c.name} --version`, login: c.login ?? null, cli: c }));
  } catch (e) {
    notes.push(`${what} could not be resolved (${e?.message ?? e}): its tools are not audited`);
    return [];
  }
}
// An OPTIONAL forge (the European stack, 18/12/2026) brings its tools only once the person chose
// it (stack/forge-choice.mjs): before the answer, or after a no, its command line is not audited.
const optionalForgeOff = ["ask", "none"].includes(forgeChoice());
const forgeTools = optionalForgeOff ? [] : await toolsOf("forge", "the forge");
const hostTools = await toolsOf("host", "the site's host");
// The shared clock's own tool, from its module the same way (lot 8, step 8f), once: a clock
// whose tool is the forge's adds nothing.
const clockTools = (await toolsOf("clock", "the shared clock")).filter((t) => !forgeTools.some((f) => f.name === t.name));

// `login: null` = nothing to log into (version check is enough).
const TOOLS = [
  { name: "node", version: "node --version", login: null },
  { name: "pnpm", version: "pnpm --version", login: null },
  { name: "git", version: "git --version", login: null },
  ...forgeTools,
  ...hostTools,
  // The clock's: one that never signs in declares `login: null`, and its version is all there is
  // to check, the key it acts with coming from the vault each time it runs.
  ...clockTools,
];

function run(cmd, cli = null) {
  // Single command string + shell:true (an args array alongside shell:true trips
  // Node's DEP0190 warning and pollutes the output).
  // A tool installed minutes earlier: its folder, as its module declares it, in front of the PATH.
  const r = spawnSync(cmd, { shell: true, encoding: "utf8", timeout: TIMEOUT_MS, env: cli ? toolEnv(process.env, cli) : process.env });
  if (r.error && (r.error.code === "ETIMEDOUT" || r.signal)) return { timedOut: true };
  if (r.error) return { ok: false, out: r.error.message };
  const out = `${r.stdout || ""}${r.stderr || ""}`.trim();
  return { ok: r.status === 0, out };
}

// First non-empty line, ANSI stripped, capped - enough to show a version or an account.
function firstLine(s) {
  const clean = (s || "").replace(/\x1B\[[0-9;]*[A-Za-z]/g, "");
  const line = clean.split(/\r?\n/).find((l) => l.trim()) || "";
  return line.trim().slice(0, 90);
}

const results = [];
for (const t of TOOLS) {
  const v = run(t.version, t.cli);
  if (v.timedOut) {
    results.push({ tool: t.name, status: "timeout", detail: `\`${t.version}\` did not answer in ${TIMEOUT_MS / 1000}s` });
    continue;
  }
  if (!v.ok) {
    results.push({ tool: t.name, status: "missing", detail: firstLine(v.out) });
    continue;
  }
  const version = firstLine(v.out);
  if (!t.login) {
    results.push({ tool: t.name, status: "ready", version });
    continue;
  }
  // A sign-in check is a network call, and the first one of a session may renew a token: asked a
  // second time before the tool is said silent (12/2026: one that took more than 10 s answered in
  // 1.5 s the moment after, and the machine was said not ready meanwhile).
  let l = run(t.login, t.cli);
  if (l.timedOut) l = run(t.login, t.cli);
  if (l.timedOut) {
    results.push({ tool: t.name, status: "timeout", version, detail: `\`${t.login}\` did not answer in ${TIMEOUT_MS / 1000}s, asked twice` });
  } else if (!l.ok) {
    results.push({ tool: t.name, status: "logged-out", version, detail: firstLine(l.out) });
  } else {
    results.push({ tool: t.name, status: "ready", version, account: firstLine(l.out) });
  }
}

if (JSON_OUT) {
  process.stdout.write(JSON.stringify({ results, timeoutSeconds: TIMEOUT_MS / 1000, ...(notes.length ? { note: notes.join("; ") } : {}) }, null, 2) + "\n");
} else {
  const ICON = { ready: "OK      ", "logged-out": "LOGGEDOUT", missing: "MISSING ", timeout: "TIMEOUT " };
  for (const r of results) {
    const extra = r.account || r.detail || r.version || "";
    process.stdout.write(`${ICON[r.status] || r.status}  ${r.tool.padEnd(9)} ${extra}\n`);
  }
  const bad = results.filter((r) => r.status !== "ready");
  process.stdout.write(
    bad.length
      ? `\n${bad.length} tool(s) need attention: ${bad.map((b) => `${b.tool} (${b.status})`).join(", ")}\n`
      : "\nAll tools installed and connected.\n",
  );
}
