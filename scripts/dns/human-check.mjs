#!/usr/bin/env node
// human-check.mjs - The anti-robot check of a project's contact form, offered by the account of the
// project's zone host (decision of the author, 13/11/2026: a site's form was spammed by robots that
// passed its hidden field and its sum checked in the browser).
//
// Nothing here names a provider. The zone's module says whether its account offers a check (its
// `meta.humanCheck`, and the sidecar beside its index.mjs that `meta.humanCheck.sidecar` names), and
// the stack says whether the project uses it: only when the zone's account already serves the
// stack beyond its zone, which scripts/stack/account-keys.mjs reads from the modules (the line of
// the check joins the account's key only then: `alongside`). On a stack where the zone host only
// answers the domain's names, a check from it would add a subprocessor the stack was chosen to
// avoid: the project then gets the neutral pair (templates/human-check/), with the same exports,
// and keeps its hidden field and its limit per address on the server.
//
// Never blocking: the project's check skips itself without its secret, and lets a message through
// when the check's provider cannot answer (the project's own server code says how).
//
//   node human-check.mjs offer [--project-dir <d>]     whether this project's stack has a check,
//                                                      and why not when it has none
//   node human-check.mjs install --web-dir <d> [--project-dir <d>]
//                                                      the two files of the check (or of the
//                                                      neutral pair) written in the site's folder;
//                                                      a file the person changed is kept, and said;
//                                                      the check's domains added to the site's
//                                                      Content-Security-Policy (scripts/host/csp.mjs)
//   node human-check.mjs csp --web-dir <d> [--project-dir <d>]
//                                                      those domains alone, for a project that
//                                                      already has the check (an existing project)
//   node human-check.mjs ensure --web-dir <d> --name <project> --domain <d> [--domain <d> ...]
//                                [--project-dir <d>]   the project's check made (or found) at the
//                                                      account for the site's domains, its two keys
//                                                      pushed to production (its secret on the
//                                                      standard input, never printed), the provider's
//                                                      published test keys written in the local .env
//                                                      (production keys never allow localhost), its
//                                                      registry entry written. Run it again with every
//                                                      address whenever the site's domain changes
//   node human-check.mjs status [--project-dir <d>]    whether the account's key may make the check
//                                                      (needed: false on a stack without one)
//   node human-check.mjs subprocessor [--apply --web-dir <d>] [--project-dir <d>]
//                                                      the check's registry entry; with --apply,
//                                                      written only for a project holding its keys
//
// One JSON object on stdout, never a key. Exit codes: those of scripts/stack/contract.mjs (EXIT):
// 0 done, 1 an error, 2 and 3 a closed vault, 6 no check on this stack (`ensure`), 7 not set up.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { EXIT, ProviderError } from "../stack/contract.mjs";
import { accountKeys } from "../stack/account-keys.mjs";
import { loadModule } from "../stack/resolve.mjs";
import { applyEntry } from "../privacy/apply-entry.mjs";
import { normaliseDomain } from "./contract.mjs";
import { dotenvLine } from "../_env-line.mjs";
import { addCspSources } from "../host/csp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const NEUTRAL = join(HERE, "..", "..", "templates", "human-check");
const PUSH = join(HERE, "..", "push-env-vars.mjs");
/** The neutral pair, by role, at the same paths as a check's. */
const NEUTRAL_FILES = [
  { role: "server", file: "server.ts", path: "src/server/human-check.ts" },
  { role: "widget", file: "widget.tsx", path: "src/components/human-check.tsx" },
];

/** The project a site's folder belongs to: two folders up for a site in apps/<name> (a monorepo,
 *  whose stack manifest lives at its root), the folder itself otherwise. */
export function projectOf(webDir) {
  const dir = resolvePath(webDir);
  return /[\\/]apps[\\/][^\\/]+$/.test(dir) ? resolvePath(dir, "..", "..") : dir;
}

/** The zone's module and its check's sidecar (null when its account offers none).
 *  `resolved`: recettes (an injected module). */
async function zoneSidecar({ projectDir, env, resolved } = {}) {
  const loaded = resolved ?? (await loadModule("dns", { projectDir, env }));
  const sidecar = loaded.module.meta?.humanCheck?.sidecar;
  if (!sidecar || !loaded.dir || !existsSync(join(loaded.dir, sidecar))) return { loaded, check: null };
  const check = await import(pathToFileURL(join(loaded.dir, sidecar)).href);
  return { loaded, check };
}

/** Whether the project's stack has a check: {offered, reason, displayName, env, rights, procedure}.
 *  `accountKeysImpl`, `resolved`, `home`: recettes. */
export async function offer({ projectDir = process.cwd(), env = process.env, home, resolved, accountKeysImpl = accountKeys } = {}) {
  const { loaded, check } = await zoneSidecar({ projectDir, env, resolved });
  const zoneName = loaded.module.meta?.displayName ?? loaded.provider;
  if (!check) return { offered: false, reason: `The zone host of this stack (${zoneName}) offers no anti-robot check: the form keeps its hidden field and its limit per address.` };
  const item = loaded.module.meta?.secret?.item;
  const keys = await accountKeysImpl({ projectDir, env, ...(home ? { home } : {}) });
  const key = keys.keys.find((k) => k.item === item);
  const joined = Boolean(key?.from?.some((f) => f.alongside && f.capability === "dns"));
  const base = { displayName: check.meta.displayName, env: { ...check.meta.env }, rights: [...check.meta.rights], procedure: check.meta.procedure };
  if (!joined) {
    return {
      offered: false,
      ...base,
      reason: `${zoneName} only answers the domain's names in this stack: its anti-robot check would add a subprocessor outside the EU that this stack avoids. The form keeps its hidden field and its limit per address.`,
    };
  }
  return { offered: true, reason: null, ...base };
}

/** The two files a project receives: the check's when its stack has one, the neutral pair
 *  otherwise. [{role, path, content}] */
async function filesFor(o, opts) {
  if (o.offered) {
    const { check } = await zoneSidecar(opts);
    return check.templates();
  }
  return NEUTRAL_FILES.map((f) => ({ role: f.role, path: f.path, content: readFileSync(join(NEUTRAL, f.file), "utf8") }));
}

/** Every version of the two files this harness writes: a file that is one of them may be replaced
 *  by the stack's; any other was changed by the person, and is kept. */
async function knownContents(opts) {
  const known = new Set(NEUTRAL_FILES.map((f) => readFileSync(join(NEUTRAL, f.file), "utf8").replace(/\r\n/g, "\n")));
  const { check } = await zoneSidecar(opts);
  for (const t of check?.templates() ?? []) known.add(t.content.replace(/\r\n/g, "\n"));
  return known;
}

/** The two files written in the site's folder: {offered, reason, files: [{path, state}]},
 *  state "written", "replaced", "same", or "kept" (changed by the person: left as it is). */
export async function install({ webDir, projectDir = webDir ? projectOf(webDir) : undefined, env = process.env, home, resolved, accountKeysImpl } = {}) {
  if (!webDir) throw new ProviderError(EXIT.ERROR, "install takes --web-dir <the site's folder>.");
  const opts = { projectDir, env, home, resolved, accountKeysImpl };
  const o = await offer(opts);
  const files = await filesFor(o, opts);
  const known = await knownContents(opts);
  const out = [];
  for (const f of files) {
    const dest = join(resolvePath(webDir), f.path);
    if (existsSync(dest)) {
      const now = readFileSync(dest, "utf8").replace(/\r\n/g, "\n");
      if (now === f.content.replace(/\r\n/g, "\n")) {
        out.push({ path: f.path, state: "same" });
        continue;
      }
      if (!known.has(now)) {
        out.push({ path: f.path, state: "kept" });
        continue;
      }
      writeFileSync(dest, f.content, "utf8");
      out.push({ path: f.path, state: "replaced" });
      continue;
    }
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, f.content, "utf8");
    out.push({ path: f.path, state: "written" });
  }
  return { offered: o.offered, reason: o.reason, ...(o.displayName ? { displayName: o.displayName } : {}), files: out, ...(await cspOf(o, webDir, opts)) };
}

/** The check's domains in the site's Content-Security-Policy (the widget's script and frame), as
 *  its sidecar declares them: {csp: {state, reason?}}, nothing for the neutral pair (it loads
 *  nothing from elsewhere). The policy is the harness's (scripts/host/csp.mjs): a policy of the
 *  person's own answers "own", with the sources to add by hand. */
async function cspOf(o, webDir, opts) {
  if (!o.offered) return {};
  const { check } = await zoneSidecar(opts);
  if (!check?.meta?.csp) return {};
  const r = addCspSources(resolvePath(webDir), "human-check", check.meta.csp);
  return { csp: { state: r.state, ...(r.reason ? { reason: r.reason } : {}) } };
}

/** `csp`: the check's domains added to the site's policy, for a project that already has the check
 *  (an existing project: /update-hypervibe-code). Nothing when the project has no check of its stack. */
export async function csp({ webDir, projectDir = webDir ? projectOf(webDir) : undefined, env = process.env, home, resolved, accountKeysImpl } = {}) {
  if (!webDir) throw new ProviderError(EXIT.ERROR, "csp takes --web-dir <the site's folder>.");
  const opts = { projectDir, env, home, resolved, accountKeysImpl };
  const o = await offer(opts);
  const widget = NEUTRAL_FILES.find((f) => f.role === "widget");
  if (!o.offered || !existsSync(join(resolvePath(webDir), widget.path))) return { offered: o.offered, csp: { state: "none" } };
  return { offered: true, ...(await cspOf(o, webDir, opts)) };
}

/** The widget's two keys pushed by the harness's own script to production ONLY (--no-local), the
 *  secret on the standard input (never an argument: the process list). Previews keep no key: their
 *  addresses change with every deployment and are not among the widget's host names, so the check
 *  skips itself there instead of refusing everyone. The local .env receives the provider's test
 *  keys instead (writeLocalTestKeys): a production key never allows localhost. */
function pushKeys(webDir, names, values, { env = process.env } = {}) {
  const lines = `${names.siteKey}=${values.siteKey}\n${names.secret}=${values.secret}\n`;
  const r = spawnSync(process.execPath, [PUSH, "--target=production", "--no-local", "--stdin"], { cwd: webDir, input: lines, encoding: "utf8", env, windowsHide: true });
  if (r.status !== 0) {
    throw new ProviderError(EXIT.ERROR, `The anti-robot check was made, but its keys were not pushed: ${String(r.stderr || r.stdout || "").trim().slice(0, 300)} Run ensure again: the check is found again, never made twice.`);
  }
  return [names.siteKey, names.secret];
}

/** The provider's published test keys in the site's local .env, each line replaced or added: the
 *  check then runs for real on this machine, against the provider's verification, with a key that
 *  works on any address, localhost included. They are public test values, never secrets. */
export function writeLocalTestKeys(webDir, names, keys) {
  const file = join(resolvePath(webDir), ".env");
  let text = existsSync(file) ? readFileSync(file, "utf8") : "";
  for (const [name, value] of [[names.siteKey, keys.siteKey], [names.secret, keys.secret]]) {
    const line = dotenvLine(name, value);
    const at = new RegExp(`^\\s*${name}\\s*=.*$`, "m");
    if (at.test(text)) text = text.replace(at, () => line);
    else text = `${text}${text && !text.endsWith("\n") ? "\n" : ""}${line}\n`;
  }
  writeFileSync(file, text, "utf8");
  return [names.siteKey, names.secret];
}

/** The project's check made or found, its keys pushed, its registry entry written.
 *  `open`, `push`, `resolved`, `accountKeysImpl`: recettes. */
export async function ensure({ webDir, projectDir = webDir ? projectOf(webDir) : undefined, name, domains = [], env = process.env, home, resolved, accountKeysImpl, open, push = pushKeys, local = writeLocalTestKeys, apply = applyEntry } = {}) {
  if (!webDir) throw new ProviderError(EXIT.ERROR, "ensure takes --web-dir <the site's folder>.");
  if (typeof name !== "string" || !name.trim()) throw new ProviderError(EXIT.ERROR, "ensure takes --name <the project's name>.");
  const hosts = [];
  for (const d of domains) {
    const n = normaliseDomain(d);
    if (!n) throw new ProviderError(EXIT.ERROR, `Not a domain: "${d}" (a name like monsite.fr, without https:// nor a path). Nothing was done.`);
    if (!hosts.includes(n)) hosts.push(n);
  }
  if (!hosts.length) throw new ProviderError(EXIT.ERROR, "ensure takes at least one --domain <the site's address, without https://>.");
  const opts = { projectDir, env, home, resolved, accountKeysImpl };
  const o = await offer(opts);
  if (!o.offered) throw new ProviderError(EXIT.UNSUPPORTED, o.reason, { reason: o.reason });
  // The zone's module configured with the account's key (the same module the sidecar imports).
  if (open) await open();
  else await (await import("./dns.mjs")).openDns({ projectDir, env });
  const { check } = await zoneSidecar(opts);
  const widget = await check.ensureWidget({ name: `${name.trim()} contact form`.slice(0, 254), domains: hosts });
  const pushed = push(resolvePath(webDir), check.meta.env, { siteKey: widget.siteKey, secret: widget.secret }, { env });
  const localKeys = local(resolvePath(webDir), check.meta.env, check.meta.testKeys);
  const privacy = apply(resolvePath(webDir), check.subprocessor().entry);
  return { displayName: check.meta.displayName, created: widget.created, updated: widget.updated, siteKey: widget.siteKey, domains: widget.domains, pushed, target: "production", local: { keys: localKeys, test: true }, privacy };
}

/** Whether the account's key may make the check, when the stack has one. */
export async function status({ projectDir = process.cwd(), env = process.env, home, resolved, accountKeysImpl, open } = {}) {
  const o = await offer({ projectDir, env, home, resolved, accountKeysImpl });
  if (!o.offered) return { needed: false, reason: o.reason };
  if (open) await open();
  else await (await import("./dns.mjs")).openDns({ projectDir, env });
  const { check } = await zoneSidecar({ projectDir, env, resolved });
  const s = await check.status();
  return { needed: true, displayName: o.displayName, right: s.right, state: s.state, missing: s.state === "refused" ? [s.right] : [], ...(s.procedure ? { procedure: s.procedure } : {}) };
}

/** Whether the site holds the check's keys: its local .env or its environment. */
function holdsKeys(webDir, names, env = process.env) {
  const file = join(resolvePath(webDir), ".env");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  return [names.siteKey, names.secret].some((n) => new RegExp(`^\\s*${n}\\s*=\\s*\\S`, "m").test(text) || Boolean(env[n]?.trim()));
}

/** The check's registry entry; with apply, written only for a project that holds its keys. */
export async function subprocessor({ projectDir = process.cwd(), webDir, applyIt = false, env = process.env, resolved, apply = applyEntry } = {}) {
  const { check } = await zoneSidecar({ projectDir, env, resolved });
  if (!check) throw new ProviderError(EXIT.UNSUPPORTED, "The zone host of this stack offers no anti-robot check: there is no entry to write.");
  const sub = check.subprocessor();
  if (!applyIt) return sub;
  if (!webDir) throw new ProviderError(EXIT.ERROR, "subprocessor --apply takes --web-dir <the site's folder>.");
  if (!holdsKeys(webDir, check.meta.env, env)) {
    return { key: sub.key, applied: false, reason: "The site holds no key of the anti-robot check: it is no subprocessor of this project, and nothing was written." };
  }
  return { key: sub.key, ...apply(resolvePath(webDir), sub.entry) };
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

const USAGE = "Usage: human-check.mjs offer | install --web-dir <d> | csp --web-dir <d> | ensure --web-dir <d> --name <project> --domain <d> [--domain <d> ...] | status | subprocessor [--apply --web-dir <d>]   [--project-dir <d>]";

function parseArgs(argv) {
  const flags = { domain: [] };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--apply") flags.apply = true;
    else if (a === "--domain") {
      flags.domain.push(argv[i + 1]);
      i += 1;
    } else if (a.startsWith("--")) {
      flags[a.slice(2)] = argv[i + 1];
      i += 1;
    } else positional.push(a);
  }
  return { flags, positional };
}

async function main(argv) {
  const { flags, positional } = parseArgs(argv);
  const [verb] = positional;
  const projectDir = flags["project-dir"] ?? (flags["web-dir"] ? projectOf(flags["web-dir"]) : process.cwd());
  switch (verb) {
    case "offer":
      return offer({ projectDir });
    case "install":
      return install({ webDir: flags["web-dir"], projectDir });
    case "csp":
      return csp({ webDir: flags["web-dir"], projectDir });
    case "ensure":
      return ensure({ webDir: flags["web-dir"], projectDir, name: flags.name, domains: flags.domain.filter(Boolean) });
    case "status":
      return status({ projectDir });
    case "subprocessor":
      return subprocessor({ projectDir, webDir: flags["web-dir"], applyIt: flags.apply === true });
    default:
      throw new ProviderError(EXIT.ERROR, USAGE);
  }
}

if (launchedDirectly()) {
  try {
    const out = await main(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify({ ok: true, ...out })}\n`);
  } catch (e) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: e.message || String(e), ...(e.reason ? { reason: e.reason } : {}), ...(e.procedure ? { procedure: e.procedure } : {}) })}\n`);
    process.exitCode = typeof e.code === "number" ? e.code : EXIT.ERROR;
  }
}
