#!/usr/bin/env node
// own-modules.mjs - The person's own modules, from the first draft to their yes (/add-module).
//
// Where they live, what an approval covers and why nothing of one runs without it: modules.mjs.
// What a module must be: conformance.mjs and the contract of its capability.
//
//   node own-modules.mjs list
//       every module of the person's own, its state, and what the harness ships for each capability
//   node own-modules.mjs copy <capability> <a module the harness ships> <new name>
//       a draft to work from, in ~/.hypervibe/modules: the shipped module under another name, its
//       imports pointed at what the harness lends. Nothing is approved.
//   node own-modules.mjs check <capability> <name>
//       the files read, then the module loaded in a process of its own that reads nothing but the
//       modules and the harness, with an empty environment. `digest` is what an approval names.
//   node own-modules.mjs approve <capability> <name> --digest <what check gave, 12 characters at least>
//       the person's yes, for this content and no other. The guardrail always asks before it.
//   node own-modules.mjs use <capability> <a module> --machine | --project-dir <dir>
//       the module chosen for this computer's projects, or for one project: one of the person's own
//       once approved, or one of the harness's to come back to it
//   node own-modules.mjs remove <capability> <name>
//       the yes taken back, and the folder set aside (~/.hypervibe/modules-removed): nothing destroyed
//   node own-modules.mjs review
//       after an update of the harness: which approved modules still keep their contract
//
// One JSON object on stdout. Exit code 0; 1 when what was asked is refused, or a check fails.

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve as resolvePath, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { CAPABILITIES, EXIT, PROVIDER_NAME, ProviderError } from "./contract.mjs";
import { filesProblems, importsOf } from "./conformance.mjs";
import { KIT } from "./kit.mjs";
import { OPEN_CAPABILITIES, SCRIPTS_ROOT, contentOf, contractPrint, layKit, openModule, ownModule, ownModules, ownRoot, recordApproval, shippedDir, shippedNames, whyNot } from "./modules.mjs";
import { machineEntry, projectStackFile, resolveProvider } from "./resolve.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const slashed = (p) => p.split(sep).join("/");
const refuse = (message, extra) => new ProviderError(EXIT.ERROR, message, extra);
const isCode = (file) => /\.(?:mjs|cjs|js)$/.test(file);

function named(capability, provider) {
  if (!OPEN_CAPABILITIES.includes(capability)) throw refuse(`No module of your own for "${capability ?? ""}". Open: ${OPEN_CAPABILITIES.join(", ")}. The vault and the registrar are closed: the harness keeps them to itself.`);
  if (!PROVIDER_NAME.test(String(provider ?? ""))) throw refuse(`"${provider ?? ""}" is not a module's name: lowercase letters, figures and hyphens, 41 at most.`);
}

function mine(capability, provider, home) {
  named(capability, provider);
  const own = ownModule(capability, provider, { home });
  if (!own) throw refuse(`No module of your own named "${provider}" for ${capability}: nothing in ${slashed(join(ownRoot(home), capability, provider))}.`);
  return own;
}

// ── A draft from a module the harness ships ──────────────────────────────────

/** The files of a shipped module as they would be outside the harness: {files: Map(path -> text or
 *  bytes), stops: string[]}. `stops`: what it takes from the inside of the harness and that is not
 *  lent. Such a module cannot be copied, and says why. */
export function copyOf(capability, from, to) {
  const root = shippedDir(capability, from);
  const inHarness = `scripts/${capability}/providers/${from}/`;
  const files = new Map();
  const stops = [];
  /** One source of the module, or a neighbour it brings along (`shared/`), at its new place. */
  const take = (abs, at) => {
    if (files.has(at)) return;
    if (!isCode(at)) {
      files.set(at, at.endsWith(".md") ? readFileSync(abs, "utf8").split(inHarness).join("") : readFileSync(abs));
      return;
    }
    files.set(at, "");
    let code = readFileSync(abs, "utf8");
    for (const { spec } of importsOf(code)) {
      if (!spec || !/^\.\.?\//.test(spec)) continue;
      const target = resolvePath(dirname(abs), spec);
      const own = slashed(relative(root, target));
      const lent = slashed(relative(SCRIPTS_ROOT, target));
      let next = null;
      if (!own.startsWith("..") && at === slashed(relative(root, abs))) continue;
      if (KIT.includes(lent)) next = `hypervibe/${lent}`;
      else if (/^[a-z]+\/providers\/[^/]+\/[^/]+\.mjs$/.test(lent) && !lent.endsWith("/index.mjs")) {
        const beside = `shared/${lent.split("/").pop()}`;
        take(target, beside);
        const rel = slashed(relative(dirname(at), beside));
        next = rel.startsWith(".") ? rel : `./${rel}`;
      } else stops.push(`${at} uses scripts/${lent}, which is not lent to modules`);
      if (next) code = code.replace(new RegExp(`(["'])${spec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\1`, "g"), JSON.stringify(next));
    }
    // What the harness names from its root, a module outside it names by its whole path.
    let paths = 0;
    code = code.replace(new RegExp(`"${inHarness}([^"\\s]*)"`, "g"), (_, file) => {
      paths += 1;
      const rel = slashed(relative(dirname(at), file.split("#")[0]));
      return `pathIn(import.meta.url, ${JSON.stringify(rel + (file.includes("#") ? `#${file.split("#")[1]}` : ""))})`;
    });
    if (paths) code = withImport(code, 'import { pathIn } from "hypervibe/stack/kit.mjs";');
    code = code
      .replace(new RegExp(`(\\bprovider: |\\bPROVIDER = )"${from}"`, "g"), `$1"${to}"`)
      .replace(new RegExp(`(["'\`])${capability}-${from}-`, "g"), `$1${capability}-${to}-`);
    if (/(["'])\.\.\1\s*,\s*(["'])\.\.\2/.test(code)) stops.push(`${at} reads files of the harness by their place next to it`);
    files.set(at, code);
  };
  for (const file of contentOf(root).files) take(join(root, file), file);
  return { files, stops };
}

/** An import added after the last one of the head of a file. */
function withImport(code, line) {
  const all = [...code.matchAll(/^import [^;]*;[^\S\n]*\n/gm)];
  const at = all.length ? all.at(-1).index + all.at(-1)[0].length : 0;
  return `${code.slice(0, at)}${line}\n${code.slice(at)}`;
}

function copy([capability, from, to], { home }) {
  named(capability, to);
  const shipped = shippedNames(capability);
  if (!shipped.includes(from)) throw refuse(`The harness ships no ${capability} module named "${from ?? ""}" to copy (${shipped.join(", ")}).`);
  if (shipped.includes(to)) throw refuse(`"${to}" is a module of the harness: give yours a name of its own.`);
  const dir = join(ownRoot(home), capability, to);
  if (existsSync(dir)) throw refuse(`${slashed(dir)} is already there: nothing was written.`);
  const { files, stops } = copyOf(capability, from, to);
  if (stops.length) {
    const others = shipped.filter((n) => n !== from && !copyOf(capability, n, to).stops.length);
    throw refuse(`"${from}" cannot live outside the harness: ${stops.join("; ")}. ${others.length ? `Copy another one: ${others.join(", ")}.` : ""} Nothing was written.`);
  }
  for (const [file, content] of files) {
    const at = join(dir, file);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, content);
  }
  layKit(home);
  const word = new RegExp(from.replace(/-/g, "[-_ ]?"), "gi");
  const stillNamed = [...files].map(([file, content]) => ({ file, times: (String(content).match(word) ?? []).length })).filter((f) => f.times);
  return { copied: from, capability, provider: to, dir: slashed(dir), files: [...files.keys()].sort(), stillNamed, contract: slashed(join(SCRIPTS_ROOT, capability, "contract.mjs")), next: `Adapt it to the service, then check it: node own-modules.mjs check ${capability} ${to}` };
}

// ── The check ────────────────────────────────────────────────────────────────

/** Loads a module in a process that can read the modules and the harness, write nowhere, start
 *  nothing, and that holds none of this machine's environment: {problems, facts}. */
function loaded(capability, dir, home) {
  layKit(home);
  const allowed = process.allowedNodeEnvironmentFlags;
  const permission = allowed.has("--permission") ? "--permission" : allowed.has("--experimental-permission") ? "--experimental-permission" : null;
  if (!permission) return { problems: [`Node ${process.versions.node} cannot run a module apart: update Node to its current long-term version, then check again`], facts: null };
  const reads = [realpathSync(ownRoot(home)), realpathSync(join(SCRIPTS_ROOT, ".."))].map((d) => `--allow-fs-read=${join(d, "*")}`);
  // Checked against the harness alone: the person's other modules are not its business.
  const env = { HYPERVIBE_OWN_MODULES: "off", ...Object.fromEntries(["SystemRoot", "windir"].filter((k) => process.env[k]).map((k) => [k, process.env[k]])) };
  const r = spawnSync(process.execPath, [permission, ...reads, "--no-warnings", join(realpathSync(HERE), "conformance.mjs"), capability, realpathSync(dir)], { encoding: "utf8", env, cwd: realpathSync(HERE), timeout: 30_000, windowsHide: true });
  try {
    return JSON.parse(r.stdout.trim().split("\n").at(-1));
  } catch {
    const why = r.error?.code === "ETIMEDOUT" ? "it was still running after 30 seconds" : (r.stderr || r.error?.message || "it gave no answer").trim().split("\n").filter(Boolean).slice(0, 3).join(" ").slice(0, 400);
    return { problems: [`it could not be checked: ${why}`], facts: null };
  }
}

/** One module, checked whole. The files first: one that reaches out is never loaded. */
function examined(own, home) {
  if (own.state === "gone" || own.state === "shadowed" || own.state === "refused") return { problems: own.problems.length ? own.problems : [whyNot(own).message], facts: null };
  const problems = filesProblems(own.dir, own.files);
  if (problems.length) return { problems, facts: null };
  return loaded(own.capability, own.dir, home);
}

const shown = (own) => ({ capability: own.capability, provider: own.provider, state: own.state, dir: slashed(own.dir), digest: own.digest, approvedAt: own.approval?.approvedAt ?? null });

function check([capability, provider], { home }) {
  const own = mine(capability, provider, home);
  const { problems, facts } = examined(own, home);
  return { ...shown(own), conforms: problems.length === 0, problems, files: own.files, ...(facts ?? {}), code: problems.length ? 1 : 0 };
}

// ── The yes, and its end ─────────────────────────────────────────────────────

function approve([capability, provider], { home, digest }) {
  const own = mine(capability, provider, home);
  if (own.state === "gone" || own.state === "shadowed") throw whyNot(own);
  if (typeof digest !== "string" || digest.length < 12 || !own.digest?.startsWith(digest)) {
    throw refuse(`An approval names what it approves: --digest, as \`check\` gives it, and the module as it stands is ${own.digest ?? "not readable"}. If it is not what was shown to the person, show it again. Nothing was approved.`, { digest: own.digest });
  }
  const { problems, facts } = examined(own, home);
  if (problems.length) throw refuse(`This module does not keep its contract yet: ${problems.join("; ")}. Nothing was approved.`, { problems });
  // What was checked is what is recorded: a file that moved in between approves nothing.
  if (contentOf(own.dir).digest !== own.digest) throw refuse("A file of this module changed while it was being checked. Nothing was approved: check it again.");
  const record = { digest: own.digest, contract: contractPrint(capability), approvedAt: new Date().toISOString(), displayName: facts.displayName, hosts: facts.hosts, vaultItems: facts.vaultItems, detect: facts.detect };
  recordApproval(capability, provider, record, home);
  return { approved: true, capability, provider, ...record };
}

// ── The choice ───────────────────────────────────────────────────────────────

/** The facades that write a project's choice themselves, with what goes with it (the files of a
 *  project that change with its host, the jobs left on its former clock). */
const WRITES_ITS_CHOICE = ["host", "db", "storage", "clock"];

function manifestAt(file) {
  if (!existsSync(file)) return {};
  try {
    const read = JSON.parse(readFileSync(file, "utf8"));
    if (!read || typeof read !== "object" || Array.isArray(read)) throw new Error("not a JSON object");
    return read;
  } catch (e) {
    throw refuse(`Unreadable stack manifest: ${slashed(file)} (${e.message}). Fix it or remove it: nothing was written.`);
  }
}

function writeManifest(file, manifest) {
  mkdirSync(dirname(file), { recursive: true });
  const next = `${file}.${process.pid}.tmp`;
  writeFileSync(next, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  renameSync(next, file);
}

/** Writes the choice of a module: for this computer, or for one project. It is opened first: what
 *  cannot be used is never chosen. */
async function use([capability, provider], { home, machine, projectDir }) {
  named(capability, provider);
  if (Boolean(machine) === Boolean(projectDir)) throw refuse("Say for what: --machine (the projects of this computer that name nothing themselves), or --project-dir <dir> (that project). Nothing was written.");
  await openModule(capability, provider, { home });
  if (machine) {
    const read = machineEntry(capability, { projectDir: null, home });
    if (!read.modules) throw refuse(`This computer carries several stacks (${read.stacks.join(", ")}) and none is in view: name one in front of the command (HYPERVIBE_STACK_ID=<stack>). Nothing was written.`);
    const was = read.entry?.provider ?? CAPABILITIES[capability].fallback;
    // The same module keeps its settings (an account, a region); another one starts without the former's.
    if (read.entry?.provider !== provider) {
      read.modules[capability] = provider;
      writeManifest(read.file, read.manifest);
    }
    return { used: true, for: "machine", capability, provider, was, file: slashed(read.file), note: "The projects that name their own module keep it. One that names nothing follows this choice from now on." };
  }
  const dir = resolvePath(projectDir);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw refuse(`No folder at ${slashed(dir)}: nothing was written.`);
  if (WRITES_ITS_CHOICE.includes(capability)) throw refuse(`This choice changes more than a name in the project: its facade writes it. Run: node scripts/${capability}/${capability}.mjs use ${provider} --project-dir "${slashed(dir)}". Nothing was written.`);
  if (capability === "email") throw refuse(`A project's sender is read in what the project holds, not in a choice: /add-email sets "${provider}" up in it. Nothing was written.`);
  const file = projectStackFile(dir, { home });
  const manifest = manifestAt(file);
  const was = resolveProvider(capability, { projectDir: dir, home }).provider;
  if (was !== provider || manifest[capability] === undefined) {
    manifest[capability] = provider;
    writeManifest(file, manifest);
  }
  return { used: true, for: "project", capability, provider, was, file: slashed(file), note: "Commit this file with the project." };
}

/** Whether this computer's choice names a module; null when it cannot be told. */
function chosenHere(capability, provider, home) {
  try {
    return machineEntry(capability, { projectDir: null, home }).entry?.provider === provider;
  } catch {
    return null;
  }
}

function remove([capability, provider], { home }) {
  const own = mine(capability, provider, home);
  recordApproval(capability, provider, null, home);
  let setAside = null;
  if (own.state !== "gone") {
    const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
    setAside = join(ownRoot(home), "..", "modules-removed", `${capability}-${provider}-${stamp}`);
    mkdirSync(dirname(setAside), { recursive: true });
    try {
      renameSync(own.dir, setAside);
    } catch {
      cpSync(own.dir, setAside, { recursive: true });
      rmSync(own.dir, { recursive: true, force: true });
    }
  }
  return { removed: true, capability, provider, setAside: setAside && slashed(setAside), chosenOnThisComputer: chosenHere(capability, provider, home), note: "A project or a machine whose stack still names it is refused by name until another service is chosen. Nothing was touched at the service." };
}

/** After an update: every approved module against the harness as it is now. One that conforms to a
 *  contract that moved is said once, and stays approved: its files are what the person approved. */
export function review({ home } = {}) {
  const out = [];
  for (const own of ownModules(null, { home }).filter((m) => m.approval)) {
    if (own.state !== "approved") {
      out.push({ ...shown(own), verdict: own.state, message: whyNot(own).message });
      continue;
    }
    const { problems } = examined(own, home);
    const now = contractPrint(own.capability);
    const moved = own.approval.contract !== now;
    if (problems.length) out.push({ ...shown(own), verdict: "to-adapt", problems, message: whyNot({ ...own, state: "outdated", problems }).message });
    else {
      if (moved) recordApproval(own.capability, own.provider, { ...own.approval, contract: now }, home);
      out.push({ ...shown(own), verdict: moved ? "contract-moved" : "ok", ...(moved ? { message: `Your own ${own.capability} module "${own.provider}" still keeps its contract, which moved in this version: have Claude read what changed (/add-module) before you rely on something new.` } : {}) });
    }
  }
  return { modules: out, toSay: out.filter((m) => m.verdict !== "ok").map((m) => m.message) };
}

function listed({ home }) {
  return {
    folder: slashed(ownRoot(home)),
    modules: ownModules(null, { home }).map((own) => ({ ...shown(own), ...(own.approval ? { displayName: own.approval.displayName, hosts: own.approval.hosts, vaultItems: own.approval.vaultItems } : {}), ...(own.state === "approved" ? {} : { why: whyNot(own).message }) })),
    open: OPEN_CAPABILITIES.map((capability) => {
      const shipped = shippedNames(capability);
      return { capability, shipped, copyable: shipped.filter((n) => !copyOf(capability, n, "copy").stops.length) };
    }),
  };
}

function main(argv) {
  const words = [];
  const opts = { home: process.env.HYPERVIBE_STACK_HOME ?? homedir() };
  // The command first: it is what the guardrail and the person read.
  if (argv[0]?.startsWith("--")) throw refuse(`The command comes first, its options after it: own-modules.mjs <command> ... ${argv[0]}.`);
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--digest") opts.digest = argv[(i += 1)];
    else if (argv[i] === "--project-dir") opts.projectDir = argv[(i += 1)];
    else if (argv[i] === "--machine") opts.machine = true;
    else if (argv[i].startsWith("--")) throw refuse(`Unknown option: ${argv[i]}.`);
    else words.push(argv[i]);
  }
  const [command, ...rest] = words;
  if (process.env.HYPERVIBE_OWN_MODULES === "off") throw refuse("The modules of your own are turned off on this machine (HYPERVIBE_OWN_MODULES=off).");
  switch (command) {
    case "list":
      return listed(opts);
    case "copy":
      return copy(rest, opts);
    case "check":
      return check(rest, opts);
    case "approve":
      return approve(rest, opts);
    case "use":
      return use(rest, opts);
    case "remove":
      return remove(rest, opts);
    case "review":
      return review(opts);
    default:
      throw refuse("Usage: own-modules.mjs list | copy | check | approve | use | remove | review");
  }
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
  try {
    const { code = 0, ...said } = await main(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(said, null, 2)}\n`);
    process.exitCode = code;
  } catch (e) {
    process.stdout.write(`${JSON.stringify({ error: e?.message ?? String(e), ...(e?.problems ? { problems: e.problems } : {}), ...(e?.digest ? { digest: e.digest } : {}) }, null, 2)}\n`);
    process.exitCode = 1;
  }
}
