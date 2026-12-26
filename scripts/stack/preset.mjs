#!/usr/bin/env node
// preset.mjs - The stacks a person picks whole (07/11/2026, decision of the author): one harness for
// everyone, every module in it, and the choice written in the MACHINE's manifest
// (~/.hypervibe/stack.json), outside the harness, so that an update of the harness never changes it.
//
//   node preset.mjs list                      the presets, each with the module of every capability
//   node preset.mjs apply <preset> [--replace] the preset written in the machine's manifest
//   node preset.mjs pin --project-dir <dir>   the providers a project uses today, written in its own
//                                             manifest, BEFORE the machine changes stack
//
// `apply` never undoes a choice made: a capability with no module yet takes the preset's; one
// already on the preset's module keeps its options (an account recorded, a region, a trial's
// clock); one on ANOTHER module is said, and nothing is written, unless --replace (the person
// said they change stack: then the preset's module replaces it, its old options gone). Account
// values (the organisation, the zone's account, the forge's address) are not the preset's: each
// module reads them from its key or the vault, or asks for them (never guessed).
//
// With --replace, what the stack being left had chosen and this preset leaves undecided is
// taken out too (`removed`): going back from the European stack to the default one leaves no
// piece of it in the machine's manifest. Projects are not touched: each carries its own (`pin`).
//
// A machine's manifest may name the stack its first level holds (`"stack": "<id>"`, see resolve.mjs,
// "Several stacks on one machine"). --replace moves that level to another stack, so it moves its
// name too (`named`: {from, to}); and it refuses, nothing written, when the machine already
// carries the preset's stack among its OTHER ones (`stacks`): the same stack would be there twice.
// A manifest that names no stack is never given a name here, and `pin` never writes one in a
// project's: which stack a project lives on is not this script's to say.
//
// Output: JSON {preset, file, written, added, kept, replaced, removed, conflicts, quiet, completed}, and `named` when
// the first level's name moved, and `formerClock` when the clock of the machine changed with it.
//
// `formerClock` (22/12/2026): the machine's clock before the write is not the one after (read by the
// resolver, so a machine with no manifest, on the stack's fallback, counts too). The former clock
// stays where it is, at its provider, with what it carries (the account's own jobs, the quota
// watch, its secrets): nothing here touches it. The answer names it and gives the two commands of
// the clock's facade that say what would go and remove it (`retire --former`, which refuses
// while a project still has a job there): /start-hypervibe-code offers them, the person's yes first. Exit 0, or 1 when a choice made differs and --replace was not given (nothing written).
//
// `pin`: a project made before its own manifest existed follows the machine's choice. Switching
// the machine to another stack would move it too, a site on one host suddenly read on another.
// Before /start-hypervibe-code writes a preset on a machine that already has projects, each of them is pinned:
// every capability its manifest does not name is written there with the module it resolves to
// now (the machine's choice, the harness's, else the default), with the options a project's
// manifest may carry (PROJECT_OPTIONS). What the manifest names stays. The
// 3.5.0 beta. Output: JSON {file, pinned, kept, written}.
// `--as <stack>` pins it on a named stack instead: the person's answer when a creation was stopped
// because the project's site is at another host than the machine's stack (settled.mjs, 22/12/2026).
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CAPABILITIES, EXIT, ProviderError, projectOptions } from "./contract.mjs";
import { shippedNames } from "./modules.mjs";
import { projectStackFile, resolveProvider } from "./resolve.mjs";

/** The presets: a module per capability the preset decides (the vault is never one of them:
 *  each harness keeps its own; the registrar is detected domain by domain). */
export const PRESETS = Object.freeze({
  // Today's stack, the one with no manifest at all: written by name, so that the choice reads.
  // Its name says what it is for: the most efficient, best-tuned services, without being expensive.
  perf: Object.freeze({
    label: "Performance",
    about: "the most efficient, best-tuned services at a fair price: Vercel, Neon, Cloudflare R2 and Workers, GitHub",
    modules: Object.freeze({ host: "vercel", db: "neon", storage: "r2", clock: "cloudflare-worker", forge: "github", dns: "cloudflare", ai: "openrouter" }),
  }),
  // Everything in Europe, under European law (bench of the Euro stack, 07/11/2026).
  euro: Object.freeze({
    label: "Euro",
    // Said as it is. Since 20/11/2026 (decision of the author) this stack has NO zone host: a domain's
    // zone stays at its registrar (the dns module `registrar`), where the harness writes its
    // records; the site answers `www`, the bare domain is redirected to it. The default stack's zone
    // host is no longer named, nor its key asked. What that leaves out is said too: no routing of
    // addresses, and the vault is the harness's own. And since the site is built at its host (same
    // day), no forge is on the way of a deployment. Since 18/12/2026 (decision of the author) the
    // forge of a PERSON on this stack is GitHub, optional: /start-hypervibe-code asks once whether the code also
    // lives there (scripts/stack/forge-choice.mjs), and the site is built at its host from this
    // computer whatever the answer. It replaces the Forgejo named until then, which no person
    // could bring (the forge had left /start-hypervibe-code on 21/11/2026). An organisation's is another matter (decision of 24/11/2026): its
    // administrator chooses the forge at the start of their harness (scripts/org-stack.mjs, in the Enterprise harnesses),
    // and readiness.mjs checks it like every capability, its key and its cost, without a runner
    // (organisationBuildsFromComputers, lot C2 of 02/12/2026).
    about: "a stack whose site, database, files, scheduled tasks, AI models and emails stay with European providers: Scaleway (site, database, storage, clock, AI models in Paris, and the emails of a project that has a domain of its own) and Brevo (the emails of the others). The site is built at its host, from this computer, where your code lives. Your domain's DNS stays where it is, at its registrar: nothing is switched, your site answers www.<your domain>, and the bare domain is redirected to it where your registrar allows it (some refuse it: only the www address answers then). Not included: addresses at your domain routed to a mailbox (a mailbox at your registrar or a mail provider does that). Not European yet: the vault",
    modules: Object.freeze({
      host: "scaleway",
      db: Object.freeze({ provider: "postgres", preset: "scaleway" }),
      storage: Object.freeze({ provider: "s3", preset: "scaleway" }),
      clock: "scaleway-jobs",
      // The forge an ORGANISATION is offered first on this stack (org-stack.mjs reads it, its
      // administrator chooses). A PERSON's forge is `person.forge` below.
      forge: "forgejo",
      // Brevo for every project, and Scaleway's own sending PROPOSED first for a project that has a
      // domain of its own (decision of the author, 26/11/2026): on the stack's account, no other
      // account nor postal address. The email facade proposes it, never takes it (`withDomain`, B1
      // of scripts/email/contract.mjs).
      email: Object.freeze({ provider: "brevo", withDomain: "scaleway-tem" }),
      dns: "registrar",
      // The language models (22/11/2026, the European agent, lot B): Scaleway Generative APIs, in Paris.
      ai: "scaleway",
    }),
    // Moving a machine here with `apply` (a person's /start-hypervibe-code) never names the forge among what
    // changes: the preset's forge is written as it says, listed apart (`quiet`), never in `added`,
    // `replaced` nor `conflicts`. Its question is a step of its own of /start-hypervibe-code (forge-choice.mjs), asked
    // once, whatever the forge was before (the Forgejo an earlier version wrote is replaced). An organisation never goes through `apply`: its choice, forge
    // included, is written by org-stack.mjs, and the forge is said and checked there (lot C2).
    quiet: Object.freeze(["forge"]),
    // What a PERSON's machine receives in place of the modules above (`apply`, never an
    // organisation's): the forge is GitHub, optional (decision of the author, 18/12/2026).
    person: Object.freeze({ forge: Object.freeze({ provider: "github", optional: true }) }),
  }),
});

const SCRIPTS_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const entry = (v) => (v == null ? null : typeof v === "string" ? { provider: v } : v);
const plain = (e) => (Object.keys(e).length === 1 ? e.provider : { ...e });
/** Two entries name the same module (a db's preset is part of which module it is). */
const sameModule = (a, b) => a.provider === b.provider && (a.preset ?? null) === (b.preset ?? null);

/** Other names a person may type for a preset (the configurator's line says the short one). */
export const ALIASES = Object.freeze({ performance: "perf" });
/** The preset a typed name designates: its id, lower case, an alias read through. */
export const presetId = (name) => {
  const n = String(name ?? "").trim().toLowerCase();
  return ALIASES[n] ?? n;
};

/** Applies a preset to a manifest (an object), without writing. */
export function applyPreset(manifest, typed, { replace = false } = {}) {
  const name = presetId(typed);
  const preset = PRESETS[name];
  if (!preset) throw new ProviderError(EXIT.ERROR, `"${name}" is no preset (known: ${Object.keys(PRESETS).join(", ")}).`);
  const next = { ...(manifest ?? {}) };
  const out = { added: [], kept: [], replaced: [], conflicts: [], removed: [], quiet: [], completed: [] };
  // The first level's name follows the stack it is moved to (--replace), on a manifest that
  // already names it; one that names none is left without a name.
  const was = typeof next.stack === "string" ? next.stack : null;
  if (replace && was !== null && was !== name) {
    const others = next.stacks && typeof next.stacks === "object" && !Array.isArray(next.stacks) ? Object.keys(next.stacks) : [];
    if (others.includes(name)) {
      throw new ProviderError(EXIT.ERROR, `This machine already carries the stack "${name}" beside its first level (under "stacks"): its first level, which holds "${was}", cannot become "${name}" too. Nothing was written.`);
    }
    next.stack = name;
    out.named = { from: was, to: name };
  }
  const quiet = new Set(preset.quiet ?? []);
  for (const [capability, wanted] of Object.entries({ ...preset.modules, ...(preset.person ?? {}) })) {
    if (!CAPABILITIES[capability]) throw new ProviderError(EXIT.ERROR, `The preset ${name} names an unknown capability: ${capability}.`);
    const want = entry(wanted);
    if (!shippedNames(capability).includes(want.provider)) throw new ProviderError(EXIT.ERROR, `The preset ${name} names a module this harness does not ship: ${capability} ${want.provider}.`);
    const has = entry(next[capability]);
    if (quiet.has(capability)) {
      // Written as the preset says, said nowhere (see PRESETS.euro.quiet).
      if (!has || !sameModule(has, want)) {
        next[capability] = plain(want);
        out.quiet.push({ capability, from: has?.provider ?? null, to: want.provider });
      } else {
        out.kept.push(capability);
        // The same module, without what the preset says of it (a GitHub written plainly, before
        // the European forge became optional on 18/12/2026): completed, said nowhere either.
        const missing = Object.entries(want).filter(([k]) => !(k in has));
        if (missing.length) next[capability] = { ...has, ...Object.fromEntries(missing) };
      }
    } else if (!has) {
      next[capability] = plain(want);
      out.added.push(capability);
    } else if (sameModule(has, want)) {
      out.kept.push(capability);
      // Moving to a stack whose forge is required (--replace) takes back what the European stack said
      // of the same forge (optional, and the person's answer): a forge left optional there would keep
      // a default stack's projects without a repository.
      if (replace && has.optional === true && want.optional !== true) {
        const { optional, use, ...rest } = has;
        next[capability] = plain(rest);
      }
      // What the preset says of its module and the entry does not say yet is added, never what the
      // entry says replaced: a machine set on this stack before the email entry named a sender for
      // a project with a domain (26/11/2026) receives it at the next apply (`completed`).
      const missing = Object.entries(want).filter(([k]) => !(k in has));
      if (missing.length) {
        next[capability] = { ...has, ...Object.fromEntries(missing) };
        out.completed.push({ capability, added: missing.map(([k]) => k) });
      }
    } else if (replace) {
      next[capability] = plain(want);
      out.replaced.push({ capability, from: has.provider, to: want.provider });
    } else {
      out.conflicts.push({ capability, chosen: has.provider, preset: want.provider });
    }
  }
  // The person changes stack (--replace): what ANOTHER preset had chosen and this one leaves
  // undecided goes back to undecided too (the email service of the European stack, where the
  // default one detects it). Left in the manifest, the machine would keep a piece of the stack it
  // left. A choice no preset made (a module the person named by hand) stays.
  if (replace) {
    for (const [id, other] of Object.entries(PRESETS)) {
      if (id === name) continue;
      for (const [capability, theirs] of Object.entries(other.modules)) {
        if (preset.modules[capability] !== undefined) continue;
        const has = entry(next[capability]);
        if (has && sameModule(has, entry(theirs))) {
          delete next[capability];
          out.removed.push({ capability, from: has.provider, preset: id });
        }
      }
    }
  }
  return { manifest: next, ...out };
}

export function machineManifestFile({ home = process.env.HYPERVIBE_STACK_HOME ?? homedir() } = {}) {
  return join(home, ".hypervibe", "stack.json");
}

/** Pins a project on the modules it uses today (see `pin` above). `resolve` and `home`: recettes.
 *  The folder must exist: one the person typed by hand, mistyped, would otherwise be created
 *  empty and pinned, and the real project left to follow the machine. */
export function pinProject(projectDir, { resolve = resolveProvider, home, as = null } = {}) {
  // `as`: the stack the person said the project lives on (settled.mjs asks it), in place of what
  // the machine resolves today. What the project's manifest names already stays in both cases.
  const stack = as === null ? null : PRESETS[presetId(as)];
  if (as !== null && !stack) throw new ProviderError(EXIT.ERROR, `"${as}" is no stack (known: ${Object.keys(PRESETS).join(", ")}): nothing was pinned.`);
  const modules = stack ? { ...stack.modules, ...(stack.person ?? {}) } : null;
  if (!projectDir || !existsSync(projectDir) || !statSync(projectDir).isDirectory()) {
    throw new ProviderError(EXIT.ERROR, `No folder at ${projectDir}: nothing was pinned. Give the project's folder as it is on this machine.`);
  }
  const file = projectStackFile(projectDir, home ? { home } : {});
  let manifest = {};
  if (existsSync(file)) {
    manifest = JSON.parse(readFileSync(file, "utf8"));
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new ProviderError(EXIT.ERROR, `Unreadable stack manifest: ${file} (not a JSON object). Fix or remove it: nothing was written.`);
  }
  const pinned = [];
  const kept = [];
  for (const [capability, spec] of Object.entries(CAPABILITIES)) {
    if (spec.scope !== "project" || !spec.fallback) continue;
    if (manifest[capability] !== undefined) { kept.push(capability); continue; }
    if (modules && !modules[capability]) continue;
    const named = modules ? entry(modules[capability]) : null;
    const r = named
      ? { provider: named.provider, options: Object.fromEntries(Object.entries(named).filter(([k]) => k !== "provider")), source: presetId(as) }
      : resolve(capability, { projectDir, ...(home ? { home } : {}) });
    if (!r.provider) continue;
    const { kept: options } = projectOptions(capability, r.provider, r.options);
    manifest[capability] = Object.keys(options).length ? { provider: r.provider, ...options } : r.provider;
    pinned.push({ capability, provider: r.provider, from: r.source });
  }
  if (pinned.length) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  }
  return { file, pinned, kept, written: pinned.length > 0 };
}

function main(argv) {
  const [cmd, name] = argv;
  if (cmd === "pin") {
    const at = argv.indexOf("--project-dir");
    const dir = at >= 0 ? argv[at + 1] : null;
    const as = argv.indexOf("--as");
    if (!dir || (as >= 0 && !argv[as + 1])) return { code: 1, out: { error: "Usage: preset.mjs pin --project-dir <dir> [--as <stack>]" } };
    try {
      return { code: 0, out: pinProject(dir, as >= 0 ? { as: argv[as + 1] } : {}) };
    } catch (e) {
      return { code: 1, out: { error: e.message } };
    }
  }
  if (cmd === "list") {
    return { code: 0, out: { presets: Object.entries(PRESETS).map(([id, p]) => ({ id, label: p.label, about: p.about, modules: Object.fromEntries(Object.entries(p.modules).map(([c, v]) => [c, entry(v).provider])) })) } };
  }
  if (cmd !== "apply" || !name) return { code: 1, out: { error: "Usage: preset.mjs list | apply <preset> [--replace] | pin --project-dir <dir>" } };
  const file = machineManifestFile();
  let current = null;
  if (existsSync(file)) {
    try {
      current = JSON.parse(readFileSync(file, "utf8"));
      if (!current || typeof current !== "object" || Array.isArray(current)) throw new Error("not a JSON object");
    } catch (e) {
      return { code: 1, out: { error: `The machine's manifest ${file} is unreadable (${e.message}): fix or remove it, nothing was written.` } };
    }
  }
  const clockBefore = machineClock();
  const r = applyPreset(current, name, { replace: argv.includes("--replace") });
  const said = { preset: presetId(name), label: PRESETS[presetId(name)].label, file, added: r.added, kept: r.kept, replaced: r.replaced, removed: r.removed, conflicts: r.conflicts, quiet: r.quiet, completed: r.completed, ...(r.named ? { named: r.named } : {}) };
  if (r.conflicts.length) {
    return { code: 1, out: { ...said, written: false, error: `This machine already chose other modules (${r.conflicts.map((c) => `${c.capability}: ${c.chosen}, not ${c.preset}`).join("; ")}). Nothing was written: --replace changes them, once the person said they change stack.` } };
  }
  if (!r.added.length && !r.replaced.length && !r.removed.length && !r.quiet.length && !r.completed.length && !r.named) return { code: 0, out: { ...said, written: false } };
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(r.manifest, null, 2)}\n`, "utf8");
  renameSync(tmp, file);
  const former = formerClockOf(clockBefore, machineClock());
  return { code: 0, out: { ...said, written: true, ...(former ? { formerClock: former } : {}) } };
}

/** The clock this machine's projects without a manifest of their own run on, as the resolver
 *  reads it (the environment, the machine's manifest, this harness's, else the stack's fallback).
 *  null when it cannot be read: nothing is then said of a former clock, never guessed. */
function machineClock() {
  try {
    return resolveProvider("clock", { projectDir: null }).provider ?? null;
  } catch {
    return null;
  }
}

/** What the answer says of the clock left behind: its module, and the facade's two commands. */
export function formerClockOf(before, after) {
  if (!before || !after || before === after) return null;
  return {
    provider: before,
    now: after,
    check: `node scripts/clock/clock.mjs retire --former ${before} --machine --dry-run`,
    retire: `node scripts/clock/clock.mjs retire --former ${before} --machine`,
    note: "The former clock stays at its provider with the account's own jobs, its quota watch and its secrets: nothing was removed. The first command says what would go, the second removes it, the person's yes first; both refuse while a project still has a job there (the projects pinned on it keep using it).",
  };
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
    const { code, out } = main(process.argv.slice(2));
    console.log(JSON.stringify(out, null, 2));
    process.exit(code);
  } catch (e) {
    console.log(JSON.stringify({ error: e.message }, null, 2));
    process.exit(e?.code ?? 1);
  }
}
