#!/usr/bin/env node
// Push environment variables to the local .env file AND to the project's hosting,
// targeting specific environments (production / preview / development).
//
// Usage:
//   node push-env-vars.mjs [--target=<env>[,<env>...]] [--no-local] KEY1=VALUE1 [KEY2=VALUE2 ...]
//   node push-env-vars.mjs [--target=...] [--no-local] --stdin   # KEY=VALUE lines on the standard input
//   node push-env-vars.mjs --remove KEY [KEY ...] [--target=...] [--no-local]
//   node push-env-vars.mjs --help
//
// An empty value is refused, and nothing is written: in a pipe, it is what a step that failed
// upstream sends. --allow-empty sets one on purpose.
//
// --stdin is for a value that is a secret whole (a database connection string): an
// argument can be read in the process list by anything running on the machine, the
// standard input cannot. Both forms can be mixed. To push again a value already in .env
// without it ever being typed or shown:
//   grep '^DATABASE_URL=' .env | node push-env-vars.mjs --stdin
// Each line on the standard input is read as the site's own loader reads a .env line
// (_env-line.mjs): KEY="abc" is abc, KEY=abc # note is abc. A raw value held by the shell goes
// through `printf '%s' "$VALUE" | node _env-line.mjs KEY` first, which quotes it when it has to;
// `printf 'KEY=%s\n'` straight is for a value the harness generated (hex, base64url). The local
// .env is written the same way: a value the site would read differently is quoted, and one no
// quoting can carry is refused before anything is written.
//
// --target options:
//   - omitted (default): "production" + "preview" for a secret, every environment the host
//     keeps for a public variable (NEXT_PUBLIC_*). Existing entries in other environments
//     are NEVER touched.
//   - --target=preview              → writes only to preview (production untouched)
//   - --target=production           → writes only to production (preview untouched)
//   - --target=production,preview   → writes to those two envs
//   - --target=all                  → every environment the host keeps, whatever the key
//
// --no-local: the hosting only, the local .env left as it is. A live key must reach production
// without replacing the test key a developer's machine runs on (hosting inventory, 27/09/2026).
//
// --remove KEY [KEY ...]: takes the variables OUT, names only, no value. Without --target, the
// line leaves the local .env (unless --no-local) and the variable leaves every environment the
// host keeps. With --target, only the named environments of the host lose it, and the local
// .env is left as it is. A variable that is not there counts as removed. It is the same tooled
// gesture as a push, for the day a variable must go: never the host's own tool by hand, one
// environment at a time.
//
// A host freezes its variables when a deployment is built: a value that replaces one the host
// already had, or a variable removed, only counts from the NEXT deployment. The last line says
// so when it applies.
//
// The hosting is reached through its facade (scripts/host/host.mjs), whichever provider runs
// the site. The site is the one the project's manifest records, else the one the host's own
// tool linked this folder to (rule 5 of the host contract): never one guessed from a name.
// An entry of the same variable is updated in place, or narrowed to its other environments,
// never deleted then recreated: a creation that failed used to leave the project without it.
// This matters when pushing a different value to a single environment (e.g. a TEST tax rate
// to preview while keeping the LIVE tax rate in production).
//
// Exit codes:
//   0 = success (or local only, when no site is recorded nor linked for this folder)
//   1 = invalid args, or one or more pushes to the hosting failed (details on stderr)

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dotenvExpands, dotenvLine, dotenvValue } from "./_env-line.mjs";
import { EXIT } from "./stack/contract.mjs";
import { ENVIRONMENTS, VAR_NAME, isPublicVar } from "./host/contract.mjs";
import { appOf, openHost, setVars } from "./host/host.mjs";

const USAGE = [
  "Usage:",
  "  node push-env-vars.mjs [--target=<env>[,<env>...]] [--no-local] [--allow-empty] KEY=VALUE [KEY=VALUE ...]",
  "  node push-env-vars.mjs [--target=...] [--no-local] --stdin        KEY=VALUE lines on the standard input",
  "  node push-env-vars.mjs --remove KEY [KEY ...] [--target=...] [--no-local]",
  "",
  "Options:",
  `  --target=<envs>   ${ENVIRONMENTS.join(", ")} (comma-separated), or all.`,
  "                    Default for a push: production + preview for a secret, every environment",
  "                    the host keeps for a public variable (NEXT_PUBLIC_*).",
  "                    Default for --remove: every environment the host keeps, and the local .env.",
  "                    With --remove, naming environments leaves the local .env as it is.",
  "  --no-local        The hosting only: the local .env is left as it is.",
  "  --stdin           Read KEY=VALUE lines on the standard input (a secret never sits in an argument).",
  "  --allow-empty     Accept an empty value (refused otherwise).",
  "  --remove          Take the named variables out of the local .env and of the hosting.",
  "  --help, -h        This text.",
  "",
  "A value that replaces one the host already had, or a variable removed, counts from the next deployment.",
].join("\n");

// ─── Parse args ────────────────────────────────────────────────────────
const rawArgs = process.argv.slice(2);
// -h was taken for a malformed KEY=VALUE pair, and the only usage shown named half the options.
if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (rawArgs.length === 0) {
  console.error(
    "Usage: node push-env-vars.mjs [--target=<env>[,<env>...]] [--no-local] [--stdin] KEY=VALUE [KEY=VALUE ...]   (--help for everything)",
  );
  process.exit(1);
}

let readStdin = false;
let noLocal = false;
let allTargets = false;
let allowEmpty = false;
let explicitTargets = null; // null = smart per-key default
const pairs = [];
// --remove: every other bare word is then the NAME of a variable to take out.
const removeMode = rawArgs.includes("--remove");
const removeKeys = [];

for (const [n, arg] of rawArgs.entries()) {
  if (arg === "--remove") continue;
  if (arg === "--stdin") {
    readStdin = true;
    continue;
  }
  if (arg === "--no-local") {
    noLocal = true;
    continue;
  }
  if (arg === "--allow-empty") {
    allowEmpty = true;
    continue;
  }
  if (arg.startsWith("--target=")) {
    const v = arg.slice("--target=".length);
    if (v === "all") {
      allTargets = true;
      continue;
    }
    const envs = v.split(",").map((s) => s.trim()).filter(Boolean);
    const invalid = envs.filter((e) => !ENVIRONMENTS.includes(e));
    if (invalid.length || envs.length === 0) {
      console.error(
        `Invalid --target value: "${v}". Allowed: ${ENVIRONMENTS.join(", ")}, all (comma-separated).`,
      );
      process.exit(1);
    }
    explicitTargets = envs;
    continue;
  }
  if (removeMode) {
    // Names only. A value here would be a push hidden in a removal: two different commands.
    // Never repeated either: what follows a "=" may be a secret.
    if (!VAR_NAME.test(arg)) {
      console.error(
        arg.includes("=")
          ? "Refused: --remove takes variable names, never KEY=VALUE. A removal and a push are two commands. Nothing was changed."
          : `Invalid argument ${n + 1} after --remove (expected a variable name). Nothing was changed.`,
      );
      process.exit(1);
    }
    if (!removeKeys.includes(arg)) removeKeys.push(arg);
    continue;
  }
  // Never repeated: an argument that is not KEY=VALUE may be a value typed on its own.
  const idx = arg.indexOf("=");
  if (idx <= 0 || !VAR_NAME.test(arg.slice(0, idx))) {
    console.error(`Invalid argument ${n + 1} (expected KEY=VALUE, KEY a variable name).`);
    process.exit(1);
  }
  pairs.push({ key: arg.slice(0, idx), value: arg.slice(idx + 1) });
}

if (readStdin) {
  // One KEY=VALUE per line, its value read as the site's loader reads a .env line (quotes taken
  // off, a comment left out). A line that is not one is refused WITHOUT being echoed: it may be
  // half of a secret.
  const lines = readFileSync(0, "utf8").split(/\r?\n/).filter((l) => l.trim() !== "");
  for (const [n, line] of lines.entries()) {
    const idx = line.indexOf("=");
    if (idx <= 0 || !VAR_NAME.test(line.slice(0, idx))) {
      console.error(`Invalid line ${n + 1} on the standard input (expected KEY=VALUE).`);
      process.exit(1);
    }
    // A `$name` the site's loader replaces with another variable's value: what the site reads
    // cannot be told from this line, and the text as it stands would give the hosting another
    // value than the site's own. Refused by its name, before anything is written (_env-line.mjs).
    if (dotenvExpands(line.slice(idx + 1))) {
      console.error(
        `Refused: ${line.slice(0, idx)}: its value holds a $ followed by a name, which the site's loader replaces with another variable's value. Nothing was written, neither the local .env nor the hosting. For a literal dollar, write \\$ in the .env line.`,
      );
      process.exit(1);
    }
    pairs.push({ key: line.slice(0, idx), value: dotenvValue(line.slice(idx + 1)) });
  }
}

if (removeMode && (readStdin || allowEmpty)) {
  console.error("Refused: --remove reads no value (--stdin and --allow-empty belong to a push). Nothing was changed.");
  process.exit(1);
}
if (removeMode && removeKeys.length === 0) {
  console.error("No variable name after --remove. Nothing was changed.");
  process.exit(1);
}
if (!removeMode && pairs.length === 0) {
  console.error("No KEY=VALUE pairs provided.");
  process.exit(1);
}

// An empty value is refused unless asked for (--allow-empty). In a pipe, a step that fails
// upstream still sends its line, empty: `KEY=` replaced a production key with nothing and the
// push ended on a success (3.3.2: /rotate-secret with a mistyped format,
// /add-stripe without its file of live keys). Refused before anything is written, the local
// .env included.
const emptyKeys = pairs.filter((p) => p.value.trim() === "").map((p) => p.key);
if (emptyKeys.length && !allowEmpty) {
  console.error(
    `Refused: ${emptyKeys.join(", ")} would be set to an empty value. Nothing was written, neither the local .env nor the hosting.`,
  );
  console.error(
    "In a pipe, an empty value is what a step that failed upstream sends: check that step. To really set an empty value, pass --allow-empty.",
  );
  process.exit(1);
}

// A key given twice keeps its last value, once.
const vars = new Map();
for (const { key, value } of pairs) {
  vars.delete(key);
  vars.set(key, value);
}
const plural = (removeMode ? removeKeys.length : vars.size) > 1 ? "s" : "";

// A value written into the local .env must come back unchanged when the site reads it: one no
// quoting can carry is refused here, by its name, before anything is written anywhere.
if (!noLocal && !removeMode) {
  try {
    for (const { key, value } of pairs) dotenvLine(key, value);
  } catch (e) {
    console.error(`Refused: ${e.message} Nothing was written, neither the local .env nor the hosting.`);
    process.exit(1);
  }
}

// ─── Step 1 - Update .env (unless --no-local) ──────────────────────────
// A removal narrowed by --target names environments of the HOST: the local .env is not one of
// them, and losing its line for "take it out of preview" would break the machine in silence.
const keepLocal = noLocal || (removeMode && (explicitTargets !== null || allTargets));
if (noLocal) console.log("[env] --no-local: the local .env is left as it is");
else if (keepLocal) console.log("[env] --remove with --target: only the host's named environments, the local .env is left as it is");
const envPath = ".env";
let removedLocally = 0;
if (removeMode) {
  // A removal never creates a .env, and never rewrites one it has nothing to take out of.
  if (!keepLocal) {
    const lines = existsSync(envPath) ? readFileSync(envPath, "utf8").split("\n") : [];
    const filtered = lines.filter((line) => {
      const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=/);
      return !m || !removeKeys.includes(m[1]);
    });
    removedLocally = lines.length - filtered.length;
    if (removedLocally > 0) {
      // The host never gives a secret's value back: a variable removed by mistake would be lost on
      // both sides. Its lines are copied first into .env.removed, beside the .env and ignored by git
      // like it (report, 29/11/2026). One file that grows, emptied by hand.
      const gone = lines.filter((line) => removeKeys.includes(line.match(/^([A-Za-z_][A-Za-z0-9_]*)=/)?.[1]));
      const keptPath = ".env.removed";
      const before = existsSync(keptPath) ? readFileSync(keptPath, "utf8") : "";
      const stamp = `# removed on ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC by push-env-vars --remove ${removeKeys.join(" ")}`;
      writeFileSync(keptPath, `${before}${before && !before.endsWith("\n") ? "\n" : ""}${stamp}\n${gone.join("\n")}\n`);
      // Ignored by git wherever the .env is: in a .gitignore already there, or in a repository.
      const gitignorePath = ".gitignore";
      if (existsSync(gitignorePath) || existsSync(".git")) {
        const gitignore = existsSync(gitignorePath) ? readFileSync(gitignorePath, "utf8") : "";
        if (!gitignore.split("\n").some((l) => l.trim() === keptPath)) {
          writeFileSync(gitignorePath, gitignore + (gitignore.length === 0 || gitignore.endsWith("\n") ? "" : "\n") + keptPath + "\n");
        }
      }
      while (filtered.length > 0 && filtered[filtered.length - 1].trim() === "") filtered.pop();
      writeFileSync(envPath, filtered.join("\n") + "\n");
      console.log(`[env] Removed ${removedLocally} line${removedLocally > 1 ? "s" : ""} from ${envPath} (copied first into ${keptPath}, ignored by git: the host never gives a value back)`);
    } else {
      console.log(`[env] Nothing to remove from ${envPath}`);
    }
  }
} else if (!noLocal) {
  const existingContent = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
  const filtered = existingContent.split("\n").filter((line) => {
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=/);
    return !m || !vars.has(m[1]);
  });
  while (filtered.length > 0 && filtered[filtered.length - 1].trim() === "") filtered.pop();
  for (const [key, value] of vars) filtered.push(dotenvLine(key, value));
  writeFileSync(envPath, filtered.join("\n") + "\n");
  console.log(`[env] Updated ${envPath} (${vars.size} var${plural})`);

  const gitignorePath = ".gitignore";
  const gitignore = existsSync(gitignorePath) ? readFileSync(gitignorePath, "utf8") : "";
  if (!gitignore.split("\n").some((l) => l.trim() === ".env")) {
    const suffix = gitignore.length === 0 || gitignore.endsWith("\n") ? "" : "\n";
    writeFileSync(gitignorePath, gitignore + suffix + ".env\n");
    console.log(`[env] Added .env to .gitignore`);
  }
}

// What an error says, never a value: the host's messages name variables, not their values.
const said = (e) => `${e?.message ?? e}${e?.procedure ? ` (procedure: ${e.procedure})` : ""}`;

// ─── Step 2 - The project's site at its host ───────────────────────────
let st;
let app;
try {
  st = await openHost({ projectDir: process.cwd() });
  ({ app } = await appOf(st));
} catch (e) {
  if (e?.code !== EXIT.NOT_FOUND) {
    console.error(`${noLocal ? "Nothing written" : "The local .env is written, the hosting is not"}: ${said(e)}`);
    process.exit(1);
  }
  console.log("[host] No site is recorded for this project nor linked in its folder. Skipping the hosting.");
  if (keepLocal) {
    // Nothing was written anywhere: never a success.
    console.error(
      `Nothing ${removeMode ? "removed" : "written"}: the local .env is left as it is (${noLocal ? "--no-local" : "--remove with --target"}), and this folder is not linked to its hosting.`,
    );
    process.exit(1);
  }
  if (removeMode && removedLocally === 0) console.log(`ℹ️ Nothing removed: ${removeKeys.join(", ")} ${removeKeys.length > 1 ? "are" : "is"} not in the local .env, and this folder is not linked to a hosting.`);
  else if (removeMode) console.log(`✅ Removed ${removeKeys.length} env var${plural} from the local .env only.`);
  else console.log(`✅ Pushed ${vars.size} env var${plural} to local .env only.`);
  process.exit(0);
}

const host = st.displayName;
const kept = (st.module.meta.environments ?? ENVIRONMENTS).filter((e) => ENVIRONMENTS.includes(e));

// An environment the host does not keep (development, at a host where the project's .env is it):
// the .env written above holds it, and that is said. The host is never asked for it: it would
// refuse, and the whole push would end in a failure for a value that is where it belongs.
const notKept = explicitTargets ? explicitTargets.filter((e) => !kept.includes(e)) : [];
if (notKept.length) {
  explicitTargets = explicitTargets.filter((e) => kept.includes(e));
  console.log(`[host] ${host} keeps no ${notKept.join(", ")} environment: ${noLocal ? "nothing is written for it" : "the local .env holds it"}.`);
}
const localOnly = explicitTargets !== null && explicitTargets.length === 0;

// A secret goes to production + preview by default: in development the project reads its .env.
// A public variable is in the page the browser receives anyway: every environment.
function targetsFor(key) {
  if (allTargets) return [...kept];
  if (explicitTargets) return [...explicitTargets];
  return isPublicVar(key) ? [...kept] : ["production", "preview"].filter((e) => kept.includes(e));
}

// A failure that is not one key's makes every other key fail the same way: said once, never
// retried key after key (a closed vault, no sign-in, a site recorded but gone).
const results = [];
let stopped = null;
async function stopIfNotAKeysFailure(e) {
  if ([EXIT.LOCKED, EXIT.EXPIRED, EXIT.NOT_CONFIGURED].includes(e?.code)) {
    stopped = said(e);
    return;
  }
  try {
    await st.module.findApp(app);
  } catch (gone) {
    if (gone?.code === EXIT.NOT_FOUND) stopped = `the site recorded for this project is not at ${host} any more (${said(gone)})`;
  }
}

// What the host already had: a value replaced, or a variable removed. It only counts from the
// next deployment, and the last line says so. Read once before anything is written; a host
// whose module cannot list, or a listing that fails for a reason of its own, simply leaves
// that line out.
const alreadyThere = new Set();
let listed = [];
if (!localOnly && !removeMode && typeof st.module.listVars === "function") {
  try {
    listed = await st.module.listVars(app);
  } catch (e) {
    listed = [];
    await stopIfNotAKeysFailure(e);
  }
}
const hadOne = (key, targets) => listed.some((v) => v.name === key && !v.branch && v.environments.some((e) => targets.includes(e)));

// ─── Step 3 - Push, the keys of the same environments together (or take them out) ───
if (removeMode && !localOnly) {
  // A removal means every environment the host keeps, unless --target names some.
  const targets = explicitTargets ? [...explicitTargets] : [...kept];
  console.log(`[host] Removing from ${host} (${app.name ?? app.id}).`);
  try {
    const { removed } = await st.module.removeVars(app, removeKeys, { environments: targets });
    for (const key of removeKeys) {
      const gone = targets.filter((env) => (removed?.[env] ?? []).includes(key));
      if (gone.length) alreadyThere.add(key);
      for (const env of targets) results.push({ key, env, ok: true, absent: gone.length === 0 });
    }
  } catch (e) {
    for (const key of removeKeys) for (const env of targets) results.push({ key, env, ok: false, error: said(e) });
  }
}
if (!localOnly && !removeMode) console.log(`[host] Pushing to ${host} (${app.name ?? app.id}).`);
// The keys that go to the same environments are written in ONE call. A host that keeps an
// environment as one document (read whole, written whole) then writes it once: a call per key
// rewrote it as many times as there are keys, each one a window in which another writer's change
// could be lost (review of 19/11/2026). A host that writes key by key does so inside that call.
const groups = new Map();
for (const [key, value] of removeMode ? [] : vars) {
  const targets = targetsFor(key);
  if (targets.length === 0) continue;
  const id = targets.join(",");
  if (!groups.has(id)) groups.set(id, { targets, values: {} });
  groups.get(id).values[key] = value;
}
const confirmed = (keys, targets, r) => {
  for (const key of keys) {
    if (hadOne(key, targets)) alreadyThere.add(key);
    for (const env of targets) {
      results.push({ key, env, ok: (r.written?.[env] ?? []).includes(key), readable: (r.readable?.[env] ?? []).includes(key), error: "not confirmed by the host" });
    }
  }
};
const failed = (keys, targets, error) => {
  for (const key of keys) for (const env of targets) results.push({ key, env, ok: false, error });
};
for (const { targets, values } of groups.values()) {
  const keys = Object.keys(values);
  if (stopped) {
    failed(keys, targets, stopped);
    continue;
  }
  try {
    confirmed(keys, targets, await setVars(st, values, { environments: targets.join(","), app }));
  } catch (e) {
    await stopIfNotAKeysFailure(e);
    // One key, a failure that is no key's, or a write that crossed someone else's (it went
    // through: writing it again would only bury what it replaced): said as it is.
    if (keys.length === 1 || stopped || e?.reason === "crossed-write") {
      failed(keys, targets, said(e));
      continue;
    }
    // Several keys: each is tried on its own, so that the failure is said of the key it belongs to.
    for (const key of keys) {
      if (stopped) {
        failed([key], targets, stopped);
        continue;
      }
      try {
        confirmed([key], targets, await setVars(st, { [key]: values[key] }, { environments: targets.join(","), app }));
      } catch (one) {
        failed([key], targets, said(one));
        await stopIfNotAKeysFailure(one);
      }
    }
  }
}

// ─── Step 4 - Report ───────────────────────────────────────────────────
console.log("");
for (const key of localOnly ? [] : removeMode ? removeKeys : vars.keys()) {
  const statuses = results
    .filter((r) => r.key === key)
    .map((r) => `${r.env}:${r.ok ? "✅" : "❌"}${r.ok && r.readable ? " (readable there)" : ""}`)
    .join("  ");
  const absent = removeMode && results.some((r) => r.key === key && r.ok && r.absent) ? "  (was not there)" : "";
  console.log(`  ${key}  ${statuses}${absent}`);
}
if (results.some((r) => r.ok && r.readable)) {
  console.log(`  (readable there: ${host} keeps no secret in that environment, the value stays readable in its dashboard)`);
}

// exitCode, never exit(): on Windows, exiting within milliseconds of an HTTPS answer trips a
// libuv assertion, and the process reports 127 instead of its real code.
const failures = results.filter((r) => !r.ok);
if (failures.length > 0) {
  console.error("");
  console.error("Failures:");
  const seen = new Set();
  for (const f of failures) {
    const sig = `${f.key}|${f.error}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    console.error(`  ${f.key}: ${f.error}`);
  }
  process.exitCode = 1;
} else if (localOnly) {
  // Every environment asked is one the host does not keep: the .env is the only place.
  if (keepLocal) {
    console.error(`Nothing ${removeMode ? "removed" : "written"}: the local .env is left as it is, and ${host} keeps none of the environments asked.`);
    process.exitCode = 1;
  } else {
    console.log(`✅ Pushed ${vars.size} env var${plural} to the local .env only (${host} keeps no ${notKept.join(", ")} environment).`);
  }
} else {
  console.log("");
  const targetSummary = allTargets
    ? "every environment"
    : explicitTargets
      ? explicitTargets.join(", ")
      : removeMode
        ? "every environment"
        : "smart per-key (production + preview, every environment for NEXT_PUBLIC_*)";
  if (removeMode) console.log(`✅ Removed ${removeKeys.length} env var${plural} from ${keepLocal ? "" : ".env + "}${host} (${targetSummary}).`);
  else console.log(`✅ Pushed ${vars.size} env var${plural} to ${noLocal ? "" : ".env + "}${host} (${targetSummary}).`);
  if (alreadyThere.size > 0) {
    console.log(
      removeMode
        ? `ℹ️ ${[...alreadyThere].join(", ")}: removed at the host. The deployment that is online keeps ${alreadyThere.size > 1 ? "them" : "it"} until the NEXT deployment.`
        : `ℹ️ ${[...alreadyThere].join(", ")}: the host already had a value. The new one is taken into account at the NEXT deployment; the one online keeps the old value until then.`,
    );
  }
}
