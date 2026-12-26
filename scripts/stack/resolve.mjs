#!/usr/bin/env node
// resolve.mjs - Which module answers for a capability, here and now.
//
// Sources, first one that speaks wins:
//   1. HYPERVIBE_STACK_<CAPABILITY> in the environment   (benches and recettes)
//   2. <project>/.hypervibe/stack.json                   (project-scoped capabilities only; the nearest
//                                                         one up to the repository's root: projectStackFile)
//   3. ~/.hypervibe/stack.json                           (the person's or the organisation's choice;
//                                                         the stack in view when it carries several)
//   4. <harness>/stack.default.json                      (written at delivery for an organisation)
//   5. the built-in fallback of contract.mjs             (today's stack)
//
// No manifest anywhere means source 5: an installation that predates the seam
// behaves exactly as before. A manifest that exists but cannot be read is an
// ERROR, never a silent fallback: quietly reading secrets from the default
// vault when an organisation chose another one would be the wrong kind of
// robustness.
//
// A project manifest can arrive with a clone. It therefore chooses among the
// modules this harness ships, by NAME, and nothing else: a provider name never
// carries a path (PROVIDER_NAME), and a machine-scoped capability (the vault)
// ignores project manifests altogether, so a repository cannot redirect where
// secrets are read from. A module of the PERSON's own may be named too: it is
// found under their own folder, and opened only when they approved it as it
// stands (modules.mjs), so a clone can neither bring one nor change one.
//
// Several stacks on one machine. The first level of the machine's manifest IS a stack, and the
// manifest may name it: `"stack": "<id>"`. It may then carry the OTHER stacks set up on this
// machine under `stacks`, each the modules of its capabilities under its id, never the first
// level's own: every stack is read and written in one place. A manifest that names no stack
// (no `stack`, no `stacks`) reads exactly as before, and nothing below applies; one that
// carries `stacks` without naming its first level is an error. Source 3 then answers for ONE
// stack, the one in view:
//   - the one the project's manifest names (`"stack": "<id>"` at its first level: an id and
//     nothing else, STACK_ID), for what that manifest does not name itself;
//   - else the one HYPERVIBE_STACK_ID names in the environment (a command with no project);
//   - else the machine's only stack, when it carries one.
// With a stack in view, that stack and no other: what it does not say goes on to source 4,
// nothing is ever read in another stack. A stack named that the machine does not carry is
// refused (7), the stacks it carries listed, and so is one named on a machine that names none
// (7: its startup is to run again); a project's manifest and HYPERVIBE_STACK_ID that name two
// different stacks, refused (1). These hold even beside HYPERVIBE_STACK_<CAPABILITY>.
// No stack in view on a machine that carries several: nothing is guessed. What each stack WOULD
// answer for the capability is compared (its module, its preset and its options, the harness's
// own manifest and the fallback playing for a stack that says nothing): the same answer in
// each, the first level answers; anything else is refused (7), the wrong provider, or the right
// one at the wrong address, would answer in silence. A project that names its module names no
// stack: what each stack would GIVE that module is compared the same way (its settings where it
// answers with that module, none elsewhere), and the settings of the one stack that carries it
// never come along on their own. And nothing is WRITTEN without a stack in view on such a
// machine. The vault is the machine's, never a stack's: none of this touches it.
//
//   node scripts/stack/resolve.mjs <capability> [--project-dir <dir>] [--json]
//   node scripts/stack/resolve.mjs --all [--project-dir <dir>]
// (on a machine that names its stacks, each answer says the stack it was read in: `stack`.
// --all on a machine whose stacks were left to name: what resolves is printed, each capability
// left to name is marked `unresolved` and listed in the message, exit 7)
//
// Module usage:
//   import { resolveProvider, loadModule } from "../stack/resolve.mjs";
//   const { module: vault } = await loadModule("vault");
//
// A facade that needs one SIDE of a module (the organisation side of a vault) asks
// resolveSide instead: a machine's choice whose module lacks that side is set aside, and
// the harness's own choice answers (decision 1 of the pass before lot 9, 21/10/2026).
//
// A facade that reads the machine's manifest itself (an account recorded for this machine, the
// organisation's sender) asks machineEntry: the machine's entry for a capability in the stack
// in view, by the same rule, and where to write it back when a place is designated, never the
// file read on its own.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { CAPABILITIES, EXIT, PROVIDER_NAME, ProviderError, projectOptions } from "./contract.mjs";
import { depotRacine } from "../manifest/locate.mjs";
import { moduleDir, openModule } from "./modules.mjs";

/** Two paths name the same file (case aside on Windows, whose file names ignore it). */
function samePath(a, b) {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** A project's stack manifest, read and written in one place: the nearest `.hypervibe/stack.json`
 *  from the project's folder up to its repository's root, where the resource manifest lives too (a
 *  monorepo aimed at `apps/web` reads and writes the one at its root, R7), else the root's, else the
 *  folder's own outside git. Never above the repository, never the machine's manifest. */
export function projectStackFile(projectDir, { home = process.env.HYPERVIBE_STACK_HOME ?? homedir() } = {}) {
  const start = resolvePath(projectDir ?? process.cwd());
  const machine = join(home, ".hypervibe", "stack.json");
  const root = depotRacine(start);
  if (root === null) return join(start, ".hypervibe", "stack.json");
  for (let dir = start; ; dir = dirname(dir)) {
    const file = join(dir, ".hypervibe", "stack.json");
    if (!samePath(file, machine) && existsSync(file)) return file;
    if (samePath(dir, root) || dirname(dir) === dir) break;
  }
  const canonical = join(root, ".hypervibe", "stack.json");
  return samePath(canonical, machine) ? join(start, ".hypervibe", "stack.json") : canonical;
}

const SCRIPTS_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function readManifest(file) {
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not a JSON object");
    return parsed;
  } catch (e) {
    throw new ProviderError(EXIT.ERROR, `Unreadable stack manifest: ${file} (${e.message}). Fix or remove it.`, { file });
  }
}

/** A manifest entry is a provider name, or an object carrying it with the
 *  provider's own options (an account address, a space name, a region). */
function entryOf(manifest, capability, file) {
  const raw = manifest?.[capability];
  if (raw === undefined || raw === null) return null;
  const entry = typeof raw === "string" ? { provider: raw } : raw;
  if (!entry || typeof entry !== "object" || typeof entry.provider !== "string") {
    throw new ProviderError(EXIT.ERROR, `Stack manifest ${file}: "${capability}" must be a provider name or an object with a "provider".`, { file });
  }
  return entry;
}

function checked(capability, provider, source, file) {
  if (!PROVIDER_NAME.test(provider)) {
    throw new ProviderError(
      EXIT.ERROR,
      `Invalid provider name for "${capability}" (from ${file ?? source}): a name is lowercase letters, digits and dashes, never a path.`,
      { file },
    );
  }
  return provider;
}

// ─── Several stacks on one machine ────────────────────────────────────────────

/** A stack's id: the machine's `"stack"` and the keys of its `stacks`, a project's `"stack"`,
 *  HYPERVIBE_STACK_ID. It obeys the rule of a provider's name: a project's manifest arrives with a
 *  clone, and what it says of its stack is a plain name, never anything else. */
export const STACK_ID = PROVIDER_NAME;

const isPlainObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const optionsOf = ({ provider: _p, ...options }) => options;
/** The module an entry names, as a person reads it (a preset is part of which module it is). */
const moduleOf = (entry) => (entry ? (typeof entry.preset === "string" ? `${entry.provider} (${entry.preset})` : entry.provider) : null);
/** Two answers say the same thing, whatever the order they were written in. */
const ordered = (v) => (Array.isArray(v) ? v.map(ordered) : isPlainObject(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, ordered(v[k])])) : v);
const same = (a, b) => JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));
/** How a stack is named, said in every refusal that asks for it. */
const HOW_TO_NAME = `"stack": "<id>" in the project's .hypervibe/stack.json, or HYPERVIBE_STACK_ID=<id> where there is no project`;

/** A project's manifest, read for the one thing only a NEW manifest says (its `"stack"`), where
 *  that manifest was never read before: one that cannot be read says nothing there, as it always
 *  did, and is still refused wherever it always was. */
function readLoosely(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** The stacks a machine's manifest names, or null when it names none (no `stack`, no `stacks`: it
 *  then reads exactly as it always has). The first level IS a stack, named by `"stack"`; `stacks`
 *  carries the OTHERS, never that one: each stack is read and written in one place.
 *  @returns {{first: string, ids: string[], modulesOf: (id: string) => object} | null} */
function stacksOf(manifest, file) {
  const first = manifest?.stack ?? null;
  const others = manifest?.stacks ?? null;
  if (first === null && others === null) return null;
  if (first === null) {
    throw new ProviderError(
      EXIT.ERROR,
      `Stack manifest ${file}: it carries "stacks" and does not name the stack of its first level. The first level is a stack too: name it ("stack": "<id>"), "stacks" lists the others.`,
      { file },
    );
  }
  if (typeof first !== "string" || !STACK_ID.test(first)) {
    throw new ProviderError(EXIT.ERROR, `Stack manifest ${file}: "stack" must be the id of the stack its first level holds (lowercase letters, digits and dashes), and nothing else.`, { file });
  }
  if (others !== null && (!isPlainObject(others) || Object.entries(others).some(([id, modules]) => !STACK_ID.test(id) || id === first || !isPlainObject(modules)))) {
    throw new ProviderError(
      EXIT.ERROR,
      `Stack manifest ${file}: "stacks" must list the OTHER stacks of this machine, each under its id (lowercase letters, digits and dashes; never "${first}", which its first level holds), with the modules of its capabilities.`,
      { file },
    );
  }
  return { first, ids: [first, ...Object.keys(others ?? {})], modulesOf: (id) => (id === first ? manifest : others[id]) };
}

/** The stack that is NAMED: by the project's manifest, else by HYPERVIBE_STACK_ID, else none
 *  (null). A stack named that this machine does not carry is refused with the ones it carries,
 *  never read elsewhere; so is one named on a machine that does not name its own stack yet.
 *  `named`: stacksOf(machine); `machine`: its manifest, null when it has none.
 *  @returns {{id: string, from: "project"|"env"} | null} */
function aimOf({ env, project, projectFile, machine, named, machineFile }) {
  const fromEnv = env.HYPERVIBE_STACK_ID || null;
  if (fromEnv !== null && !STACK_ID.test(fromEnv)) {
    throw new ProviderError(EXIT.ERROR, "Invalid stack id in HYPERVIBE_STACK_ID: an id is lowercase letters, digits and dashes, never a path.");
  }
  // A project's manifest arrives with a clone: what it says of its stack is an id, and nothing
  // else. It is no capability's entry, so it is never read as a module, and it carries no option.
  const marker = project?.stack ?? null;
  if (marker !== null && (typeof marker !== "string" || !STACK_ID.test(marker))) {
    throw new ProviderError(
      EXIT.ERROR,
      `Stack manifest ${projectFile}: "stack" must be the id of a stack (lowercase letters, digits and dashes), and nothing else.`,
      { file: projectFile },
    );
  }
  if (marker !== null && fromEnv !== null && marker !== fromEnv) {
    throw new ProviderError(
      EXIT.ERROR,
      `The project's manifest (${projectFile}) says this project lives on the stack "${marker}", and HYPERVIBE_STACK_ID names "${fromEnv}": the two contradict each other. Remove one of them.`,
      { file: projectFile },
    );
  }
  const id = marker ?? fromEnv;
  if (id === null) return null;
  const by = marker !== null ? `the project's manifest ${projectFile}` : "HYPERVIBE_STACK_ID";
  if (!named) {
    // A machine from before the stacks had names: nothing says which one its first level holds.
    const why = machine === null ? `this machine has no stack manifest yet (${machineFile})` : `this machine's manifest (${machineFile}) does not name its stack yet`;
    throw new ProviderError(
      EXIT.NOT_CONFIGURED,
      `The stack "${id}" is named by ${by}, and ${why}: nothing says which stack this machine is on. Run this harness's startup again on this machine: it names the machine's stack. Nothing was read.`,
      { file: machineFile, reason: "machine-unnamed", stackId: id, stacks: [] },
    );
  }
  if (!named.ids.includes(id)) {
    throw new ProviderError(
      EXIT.NOT_CONFIGURED,
      `The stack "${id}" (named by ${by}) is not set up on this machine: its manifest (${machineFile}) carries ${named.ids.join(", ")}. Set that stack up on this machine, or name one it carries.`,
      { file: machineFile, reason: "stack-absent", stackId: id, stacks: named.ids },
    );
  }
  return { id, from: marker !== null ? "project" : "env" };
}

/**
 * The stack a command NAMES (its project's manifest, else HYPERVIBE_STACK_ID), checked: null when
 * nothing names one, and then nothing more is read than before, a project's manifest that cannot
 * be read saying nothing here (it is refused wherever it always was). A stack named that this
 * machine does not carry, one named on a machine that names none, a marker that is no id, a
 * project against the variable: refused, as everywhere. For what must say so before it reads
 * anything else: a module the environment forces, readiness.mjs.
 * @param {{projectDir?: string|null, env?: object, home?: string}} [opts]
 * @returns {{stack: string, from: "project"|"env", stacks: string[], file: string} | null}
 */
export function namedStack(opts = {}) {
  const env = opts.env ?? process.env;
  const home = opts.home ?? env.HYPERVIBE_STACK_HOME ?? homedir();
  const machineFile = join(home, ".hypervibe", "stack.json");
  let projectFile = null;
  if (opts.projectDir !== null) {
    const file = projectStackFile(opts.projectDir, { home });
    if (!samePath(file, machineFile)) projectFile = file;
  }
  const project = projectFile ? readLoosely(projectFile) : null;
  if (!env.HYPERVIBE_STACK_ID && (project?.stack ?? null) === null) return null;
  const machine = readManifest(machineFile);
  const stacks = stacksOf(machine, machineFile);
  const aim = aimOf({ env, project, projectFile, machine, named: stacks, machineFile });
  return { stack: aim.id, from: aim.from, stacks: stacks.ids, file: machineFile };
}

/** What each stack of the machine WOULD answer for a capability, were it the one in view: its own
 *  entry (`own`), else the harness's own manifest's, else the built-in fallback (`answer`, null
 *  for a capability that detects its provider). The one comparison behind every refusal to guess:
 *  the answers, with their options, never the raw entries. */
function answersOf(named, capability, machineFile, fromHarness, fallback) {
  return named.ids.map((id) => {
    const own = entryOf(named.modulesOf(id), capability, machineFile);
    return { id, own, answer: own ?? fromHarness ?? (fallback ? { provider: fallback } : null) };
  });
}

/** No stack is in view, and the machine's stacks would not answer the same for this capability:
 *  refused where it is read, never taken at the first level (the wrong provider, or the right
 *  one at the wrong address, would answer in silence). */
function refuseUnnamed(capability, answers, file) {
  const modules = answers.map((a) => moduleOf(a.answer) ?? "none");
  const detail = modules.every((m) => m === modules[0])
    ? `each answers ${modules[0]}, with different settings`
    : answers.map((a, i) => `${a.id}: ${modules[i]}`).join(", ");
  throw new ProviderError(
    EXIT.NOT_CONFIGURED,
    `This machine carries several stacks (${answers.map((a) => a.id).join(", ")}), none is in view, and they would not answer the same for "${capability}" (${detail}): nothing says which stack is meant here, and none is taken without being named. Name it: ${HOW_TO_NAME}.`,
    { file, reason: "stack-unnamed", capability, stacks: answers.map((a) => a.id) },
  );
}

/** No stack is in view, and the module is known (the project names it, or the facade works with
 *  it). A module names no stack: what each stack WOULD GIVE that module is compared, by the same
 *  rule as above: its settings where it answers with that module, none elsewhere. The same in
 *  each: those settings, and `stack`, the first level's when every stack answers with that
 *  module (`own`: its own entry there), null when they do not (no stack is told then, and the
 *  machine says nothing of that module). Anything else is refused: the settings of the one stack
 *  that carries a module are never given to a project that did not name that stack.
 *  @returns {{options: object, stack: string|null, own: object|null}} */
function settingsFor(named, capability, name, machineFile, fromHarness, fallback) {
  const answers = answersOf(named, capability, machineFile, fromHarness, fallback);
  const carries = (a) => a.answer?.provider === name;
  const given = answers.map((a) => (carries(a) ? optionsOf(a.answer) : {}));
  if (given.some((g) => !same(g, given[0]))) {
    const detail = answers.map((a, i) => `${a.id}: ${carries(a) ? (Object.keys(given[i]).length ? "its own settings" : "no setting") : "another module"}`).join(", ");
    throw new ProviderError(
      EXIT.NOT_CONFIGURED,
      `This machine carries several stacks (${answers.map((a) => a.id).join(", ")}), none is in view, and they would not give the ${capability} module "${name}" the same settings (${detail}): a module names no stack, and none is taken without being named. Name the stack: ${HOW_TO_NAME}.`,
      { file: machineFile, reason: "stack-unnamed", capability, stacks: answers.map((a) => a.id) },
    );
  }
  const all = answers.every(carries);
  return { options: given[0], stack: all ? named.first : null, own: all ? answers[0].own : null };
}

/**
 * @param {string} capability  one of contract.mjs CAPABILITIES
 * @param {{projectDir?: string|null, env?: object, home?: string, harnessRoot?: string, machine?: boolean}} [opts]
 *   `projectDir: null`: no project at all (the machine's choice, the harness's, else the default),
 *   never the project of the folder the process runs in
 *   `machine: false`: the machine manifest is not read (resolveSide, once it has set it aside),
 *   and no stack is told either: the stacks are the machine's
 * @returns {{capability: string, provider: string|null, source: string, options: object, file?: string, stack?: string}}
 *   `stack`: on a machine that names its stacks, the one the answer was read in: the one in
 *   view, or the only one, or, when none is in view and its stacks agree, the first level's (for
 *   a project that names its module: only when every stack answers with that module; none
 *   otherwise, a module names no stack). Never for a machine-scoped capability, nor for a module
 *   the environment forces, nor on a machine that names no stack.
 */
export function resolveProvider(capability, opts = {}) {
  const spec = CAPABILITIES[capability];
  if (!spec) {
    throw new ProviderError(EXIT.ERROR, `Unknown capability "${capability}". Known: ${Object.keys(CAPABILITIES).join(", ")}.`);
  }
  const env = opts.env ?? process.env;
  // HYPERVIBE_STACK_HOME: where a recette makes the CLI look for the machine manifest.
  const home = opts.home ?? env.HYPERVIBE_STACK_HOME ?? homedir();
  const harnessRoot = opts.harnessRoot ?? join(SCRIPTS_ROOT, "..");
  const machineFile = join(home, ".hypervibe", "stack.json");
  const harnessFile = join(harnessRoot, "stack.default.json");
  // The vault is the machine's, never a stack's: a machine-scoped capability reads the first
  // level, always, and nothing about stacks is read for it.
  const stacked = spec.scope === "project" && opts.machine !== false;

  const forced = env[`HYPERVIBE_STACK_${capability.toUpperCase()}`];
  if (forced) {
    const provider = checked(capability, forced, "env");
    // A stack named is checked all the same: one this machine does not carry, or a marker that
    // is no id, is an error everywhere. Nothing names one: nothing more is read than before.
    if (stacked) namedStack({ env, projectDir: opts.projectDir, home });
    return { capability, provider, source: "env", options: {} };
  }

  // The project's manifest is read first, and what it names for this capability is checked
  // before anything else is read.
  let projectFile = null;
  if (spec.scope === "project" && opts.projectDir !== null) {
    // The machine's manifest is never read as a project's (a folder at the home folder, outside
    // any repository): it is the person's, and a project's would be filtered (PROJECT_OPTIONS).
    const file = projectStackFile(opts.projectDir, { home });
    if (!samePath(file, machineFile)) projectFile = file;
  }
  const project = projectFile ? readManifest(projectFile) : null;
  const projectEntry = projectFile ? entryOf(project, capability, projectFile) : null;
  let chosen = null;
  if (projectEntry) {
    const { provider, ...options } = projectEntry;
    const name = checked(capability, provider, "project", projectFile);
    // A project's manifest arrives with a clone: only the options PROJECT_OPTIONS lists may be in
    // it (contract.mjs). Any other is refused, by name, before any module reads it: never passed
    // on, and never dropped in silence either (the person moves it, or removes it).
    const { kept, ignored } = projectOptions(capability, name, options);
    if (ignored.length) {
      throw new ProviderError(
        EXIT.ERROR,
        `Stack manifest ${projectFile}: the project's "${capability}" entry sets ${ignored.map((k) => `"${k}"`).join(", ")}, which a project's manifest may not set: it arrives with a clone, and these say where code runs from, where a key goes, or what a recette injects. A setting of this machine belongs in the machine's manifest (~/.hypervibe/stack.json); otherwise remove it. Nothing was done.`,
        { file: projectFile, ignored },
      );
    }
    chosen = { name, kept };
  }

  // The machine's manifest, the stacks it names, and the one in view.
  const machine = opts.machine !== false ? readManifest(machineFile) : null;
  const stacks = stacked ? stacksOf(machine, machineFile) : null;
  const aim = stacked ? aimOf({ env, project, projectFile, machine, named: stacks, machineFile }) : null;
  // With a stack in view, that stack and no other: nothing is ever read in another one.
  const inView = aim ? stacks.modulesOf(aim.id) : machine;
  // No stack in view on a machine that carries several: nothing is guessed (see answersOf).
  const several = !aim && stacks !== null && stacks.ids.length > 1;
  let stack = aim ? aim.id : stacks ? stacks.first : null;

  if (chosen) {
    // The machine's settings for the SAME module come along under the project's (the address of
    // the forge's instance the person uses, the organisation's space): a project that names its
    // module, as pin writes it, does not lose what this machine says of that module. They are
    // read in the stack in view (the first level on a machine that carries one stack), then in
    // the harness's own manifest, the first of the two that names a module.
    const fromMachine = entryOf(inView, capability, machineFile);
    const fromHarness = entryOf(readManifest(harnessFile), capability, harnessFile);
    let base = {};
    if (several) {
      // No stack in view: the project names its module, not its stack. Whatever the stacks would
      // all give this module comes along; where they would not give the same, nothing is taken
      // (a second forge's address is read once the project names the stack that carries it).
      const told = settingsFor(stacks, capability, chosen.name, machineFile, fromHarness, spec.fallback);
      base = told.options;
      stack = told.stack;
    } else {
      const below = fromMachine ?? fromHarness;
      if (below && below.provider === chosen.name) base = optionsOf(below);
    }
    return { capability, provider: chosen.name, source: "project", options: { ...base, ...chosen.kept }, file: projectFile, ...(stack ? { stack } : {}) };
  }

  if (several) {
    const answers = answersOf(stacks, capability, machineFile, entryOf(readManifest(harnessFile), capability, harnessFile), spec.fallback);
    if (answers.some((a) => !same(a.answer, answers[0].answer))) refuseUnnamed(capability, answers, machineFile);
  }

  const said = stack ? { stack } : {};
  const fromMachine = entryOf(inView, capability, machineFile);
  if (fromMachine) {
    const { provider, ...options } = fromMachine;
    return { capability, provider: checked(capability, provider, "machine", machineFile), source: "machine", options, file: machineFile, ...said };
  }
  const fromHarness = entryOf(readManifest(harnessFile), capability, harnessFile);
  if (fromHarness) {
    const { provider, ...options } = fromHarness;
    return { capability, provider: checked(capability, provider, "harness", harnessFile), source: "harness", options, file: harnessFile, ...said };
  }
  return { capability, provider: spec.fallback, source: "default", options: {}, ...said };
}

/**
 * The stack a command is about, told before anything else is read (readiness.mjs --stack): the
 * one the project's manifest names, else HYPERVIBE_STACK_ID's, by the rule resolveProvider
 * follows, with the same refusals (a stack this machine does not carry, a machine that names no
 * stack, a project against the variable).
 * @param {{projectDir?: string|null, env?: object, home?: string}} [opts]
 * @returns {{stack: string|null, from: "project"|"env"|null, stacks: string[], file: string}}
 *   `stacks`: the stacks this machine carries, its first level's first; empty when it names none
 */
export function stackInView(opts = {}) {
  const env = opts.env ?? process.env;
  const home = opts.home ?? env.HYPERVIBE_STACK_HOME ?? homedir();
  const file = join(home, ".hypervibe", "stack.json");
  let projectFile = null;
  if (opts.projectDir !== null) {
    const candidate = projectStackFile(opts.projectDir, { home });
    if (!samePath(candidate, file)) projectFile = candidate;
  }
  const project = projectFile ? readManifest(projectFile) : null;
  const machine = readManifest(file);
  const stacks = stacksOf(machine, file);
  const aim = aimOf({ env, project, projectFile, machine, named: stacks, machineFile: file });
  return { stack: aim?.id ?? null, from: aim?.from ?? null, stacks: stacks?.ids ?? [], file };
}

/**
 * The machine's entry for a capability, for a facade that reads the machine's manifest itself
 * (the account recorded for this machine, the organisation's sender): read by the rule
 * resolveProvider follows, never the file on its own.
 *
 * On a machine that names no stack (no `stack`, no `stacks`), the first level's entry, exactly as
 * those facades always read it: an entry that is no entry comes as it is, and a project's
 * manifest that cannot be read changes nothing. Only a stack NAMED there (by a project's
 * manifest, by HYPERVIBE_STACK_ID) is refused, as resolveProvider refuses it.
 *
 * On a machine that names its stacks: the entry of the stack in view, and of no other; with one
 * stack, that one's. With several and none in view, nothing designates a stack: the first level's
 * entry when every stack would answer the same, else the same refusal (7) as resolveProvider;
 * and, when the facade says which module it works with (`provider`), what resolveProvider does
 * for a project that names its module: the first level's entry when every stack answers with
 * that module and gives it the same settings, no entry (and no stack told) when they give it
 * nothing, the same refusal when they would not give it the same. What a project's manifest
 * names for the capability designates no stack, and is not read here.
 *
 * Writing: a place is designated (`modules`) only by a stack in view, or on a machine that
 * carries one stack (or names none). With several and none in view, `modules` is null: the
 * facade refuses to write, and asks for the stack to be named.
 *
 * A machine-scoped capability (the vault) reads the first level, always.
 * @param {string} capability  one of contract.mjs CAPABILITIES
 * @param {{projectDir?: string|null, env?: object, home?: string, harnessRoot?: string, provider?: string}} [opts]
 *   `projectDir: null`: no project at all, never the one of the folder the process runs in
 *   `provider`: the module the facade already works with, when it asks for the machine's settings
 *   of THAT module
 * @returns {{file: string, manifest: object, stack: string|null, stacks: string[], modules: object|null, entry: object|null}}
 *   `file`, `manifest`: the machine's manifest, whole ({} when the machine has none), for a
 *   facade that writes it back; `modules`: the object of `manifest` the entry was read in, where
 *   a facade writes it back (`modules[capability] = ...`), or null when no place is designated;
 *   `stack`: the id of the stack the entry was read in, null on a machine that names none, and
 *   where no stack is told; `stacks`: the stacks this machine carries, its first level's first
 *   (empty when it names none); `entry`: the entry, with its provider's name, or null when
 *   nothing is said there
 */
export function machineEntry(capability, opts = {}) {
  const spec = CAPABILITIES[capability];
  if (!spec) {
    throw new ProviderError(EXIT.ERROR, `Unknown capability "${capability}". Known: ${Object.keys(CAPABILITIES).join(", ")}.`);
  }
  const env = opts.env ?? process.env;
  const home = opts.home ?? env.HYPERVIBE_STACK_HOME ?? homedir();
  const harnessFile = join(opts.harnessRoot ?? join(SCRIPTS_ROOT, ".."), "stack.default.json");
  const file = join(home, ".hypervibe", "stack.json");
  const machine = readManifest(file);
  const manifest = machine ?? {};
  const asBefore = () => {
    const raw = machine?.[capability] ?? null;
    return { file, manifest, stack: null, stacks: [], modules: manifest, entry: typeof raw === "string" ? { provider: raw } : raw };
  };
  if (spec.scope !== "project") return asBefore();
  const stacks = stacksOf(machine, file);
  let projectFile = null;
  if (opts.projectDir !== null) {
    const candidate = projectStackFile(opts.projectDir, { home });
    if (!samePath(candidate, file)) projectFile = candidate;
  }
  if (!stacks) {
    aimOf({ env, project: projectFile ? readLoosely(projectFile) : null, projectFile, machine, named: null, machineFile: file });
    return asBefore();
  }
  const project = projectFile ? readManifest(projectFile) : null;
  const aim = aimOf({ env, project, projectFile, machine, named: stacks, machineFile: file });
  const at = (id) => {
    const modules = stacks.modulesOf(id);
    return { file, manifest, stack: id, stacks: stacks.ids, modules, entry: entryOf(modules, capability, file) };
  };
  // With a stack in view, that stack and no other: nothing is ever read, nor written, in another.
  if (aim) return at(aim.id);
  if (stacks.ids.length === 1) return at(stacks.first);
  // Several stacks and none in view: nothing designates one. What is read is what they would all
  // answer, and no place is given to write in.
  const fromHarness = entryOf(readManifest(harnessFile), capability, harnessFile);
  const undesignated = (stack, entry) => ({ file, manifest, stack, stacks: stacks.ids, modules: null, entry });
  if (opts.provider) {
    const told = settingsFor(stacks, capability, opts.provider, file, fromHarness, spec.fallback);
    return undesignated(told.stack, told.own);
  }
  const answers = answersOf(stacks, capability, file, fromHarness, spec.fallback);
  if (answers.some((a) => !same(a.answer, answers[0].answer))) refuseUnnamed(capability, answers, file);
  return undesignated(stacks.first, answers[0].own);
}

/** Where a module lives, the harness's or the person's own: modules.mjs, the one place that knows. */
export { moduleDir };

/**
 * For a facade that needs one SIDE of a module, a file next to its index.mjs (the organisation
 * side of a vault: org.mjs for its administrator, project-space.mjs for a collaborator). The
 * machine manifest is shared by every harness of the computer: a vault chosen there for the
 * person's own keys (from a harness that has no organisation, the solo one) may carry no
 * organisation side. That choice is then SET ASIDE for this side only, and the harness's own
 * choice answers (its stack.default.json, else the default of contract.mjs); `setAside` names
 * what was passed over, for the facade to say so. A choice from any other source (the
 * environment, the harness) whose module lacks the side, or a default that lacks it too:
 * refused (6, UNSUPPORTED), the error carrying `reason` when the caller gives one.
 * @param {string} capability
 * @param {string} side  the file of the side, e.g. "org.mjs"
 * @param {{reason?: string, scriptsRoot?: string} & Parameters<typeof resolveProvider>[1]} [opts]
 * @returns {{capability: string, provider: string, source: string, options: object, file?: string, dir: string,
 *   setAside?: {provider: string, file: string}}}
 */
export function resolveSide(capability, side, opts = {}) {
  const { reason, scriptsRoot, ...rest } = opts;
  const dirOf = (r) => (r.provider ? moduleDir(capability, r.provider, scriptsRoot) : null);
  const carries = (r) => Boolean(dirOf(r)) && existsSync(join(dirOf(r), side));
  const chosen = resolveProvider(capability, rest);
  if (carries(chosen)) return { ...chosen, dir: dirOf(chosen) };
  const extra = { ...(reason ? { reason } : {}), provider: chosen.provider, side };
  if (chosen.source === "machine") {
    const fallback = resolveProvider(capability, { ...rest, machine: false });
    if (carries(fallback)) return { ...fallback, dir: dirOf(fallback), setAside: { provider: chosen.provider, file: chosen.file } };
    throw new ProviderError(
      EXIT.UNSUPPORTED,
      `The ${capability} chosen for this machine ("${chosen.provider}", from ${chosen.file}) has no ${side.replace(/\.mjs$/, "")} side in this harness, and neither has this harness's own choice ("${fallback.provider}", from ${fallback.file ?? fallback.source}).`,
      extra,
    );
  }
  throw new ProviderError(
    EXIT.UNSUPPORTED,
    `The ${capability} chosen here ("${chosen.provider}", from ${chosen.file ?? chosen.source}) has no ${side.replace(/\.mjs$/, "")} side in this harness.`,
    extra,
  );
}

/** Resolves, then imports the module. Throws NOT_CONFIGURED when the chosen
 *  provider has no module in this harness: the message names who chose it. */
export async function loadModule(capability, opts = {}) {
  const resolved = resolveProvider(capability, opts);
  if (!resolved.provider) {
    throw new ProviderError(EXIT.NOT_CONFIGURED, `No provider is set for "${capability}": this capability detects its provider itself.`);
  }
  // `instance`: a module of its own, for a key that must never be lent to another facade of the
  // process (own-account.mjs).
  const { dir, own, module: mod } = await openModule(capability, resolved.provider, {
    scriptsRoot: opts.scriptsRoot,
    home: opts.home,
    instance: opts.instance,
    chosenBy: resolved.file ?? resolved.source,
  });
  return { ...resolved, dir, ...(own ? { own } : {}), module: mod };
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

const isMain = launchedDirectly();
if (isMain) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--project-dir");
  const projectDir = at >= 0 ? args[at + 1] : undefined;
  const positional = args.filter((a, i) => !a.startsWith("--") && (at < 0 || i !== at + 1));
  try {
    if (args.includes("--all")) {
      // Stacks left to name stop a capability, not the list: what resolves is printed (the vault
      // always does), each capability that waits for a stack is marked, and the exit says so.
      const waiting = [];
      const all = Object.keys(CAPABILITIES).map((c) => {
        try {
          return resolveProvider(c, { projectDir });
        } catch (e) {
          if (e?.reason !== "stack-unnamed") throw e;
          waiting.push(c);
          return { capability: c, unresolved: e.reason, stacks: e.stacks };
        }
      });
      process.stdout.write(`${JSON.stringify(all, null, 2)}\n`);
      if (waiting.length) {
        const stacks = [...new Set(all.flatMap((r) => (r.unresolved ? r.stacks : [])))];
        throw new ProviderError(
          EXIT.NOT_CONFIGURED,
          `This machine carries several stacks (${stacks.join(", ")}) and none is in view: ${waiting.join(", ")} cannot be told without one, and are marked unresolved in the list. Name the stack: ${HOW_TO_NAME}. What does not depend on a stack is resolved (the vault: resolve.mjs vault).`,
        );
      }
    } else if (positional[0]) {
      const r = resolveProvider(positional[0], { projectDir });
      process.stdout.write(args.includes("--json") ? `${JSON.stringify(r)}\n` : `${r.provider ?? "(detected)"}\t${r.source}\n`);
    } else {
      console.error("Usage: resolve.mjs <capability> [--project-dir <dir>] [--json] | --all");
      process.exit(EXIT.ERROR);
    }
  } catch (e) {
    process.stderr.write(`${e.message || String(e)}\n`);
    process.exit(e.code || EXIT.ERROR);
  }
}
