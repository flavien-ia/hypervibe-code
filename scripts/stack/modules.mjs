// modules.mjs - Every module this machine can use, in one place: the ones this harness ships, and
// the person's own.
//
// A module this harness ships lives in the harness, scripts/<capability>/providers/<name>/, and an
// update replaces it. A module of the PERSON's own lives outside it, where no update ever writes:
//
//   ~/.hypervibe/modules/<capability>/<name>/     index.mjs, SETUP.md, whatever else it needs
//   ~/.hypervibe/modules/approved.json            what the person said yes to
//   ~/.hypervibe/modules/node_modules/hypervibe/  what the harness lends, as `hypervibe/<file>` (kit.mjs)
//
// Both keep the same contract and are found HERE, and nowhere else: no script lists a `providers`
// folder by itself (test-own-modules.mjs holds it). What this file guarantees, for a module of the
// person's own (decision of the author, 25/12/2026):
//
//   1. Nothing of it runs without a yes. The yes is given to a CONTENT: its fingerprint is recorded
//      (own-modules.mjs approve, which the guardrail always asks about). One byte moves, and the
//      module is no longer used until the person says yes again.
//   2. It never comes from a project. A project's manifest may name it, as it names any module; it
//      is only ever read under the person's own folder.
//   3. It never stands in for a module of the harness: a name the harness ships is the harness's. If
//      a later version ships a module of a name the person had approved, neither is taken in
//      silence: the choice is refused and says which to rename.
//   4. One that no longer keeps the contract is refused by name, never replaced by another service.
//   5. The vault and the registrar are closed: the vault opens every key, and a registrar is
//      detected domain by domain, never chosen.
//
// It is the person's code, and runs with the person's rights: the yes is what protects, not a wall
// around it (SECURITY.md says so).

import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CAPABILITIES, EXIT, PROVIDER_NAME, ProviderError, assertModule } from "./contract.mjs";
import { KIT } from "./kit.mjs";

export const SCRIPTS_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The capabilities a person may bring a module of their own for. */
export const OPEN_CAPABILITIES = Object.freeze(Object.keys(CAPABILITIES).filter((c) => !["vault", "registrar"].includes(c)));

/** A module is small: what is beyond is not one, and is never read whole. */
const MAX_FILES = 200;
const MAX_BYTES = 5 * 1024 * 1024;
/** What a system writes by itself in a folder someone opened: no part of a module, which would
 *  otherwise stop being the approved one for having been looked at. */
const SYSTEM_FILES = [".DS_Store", "Thumbs.db", "desktop.ini"];

const homeOf = (home) => home ?? process.env.HYPERVIBE_STACK_HOME ?? homedir();
/** The folder of the person's own modules. */
export const ownRoot = (home) => join(homeOf(home), ".hypervibe", "modules");
const approvedFile = (home) => join(ownRoot(home), "approved.json");
const keyOf = (capability, provider) => `${capability}/${provider}`;
const slashed = (p) => p.split(sep).join("/");
/** Off for the harness's own recettes, which must answer the same on every machine. */
const enabled = () => process.env.HYPERVIBE_OWN_MODULES !== "off";
/** A tree of modules of a recette's making is that tree and nothing else. */
const only = (scriptsRoot) => scriptsRoot !== undefined && scriptsRoot !== SCRIPTS_ROOT;

export const shippedDir = (capability, provider, scriptsRoot = SCRIPTS_ROOT) => join(scriptsRoot, capability, "providers", provider);
const ships = (capability, provider, scriptsRoot) => PROVIDER_NAME.test(String(provider ?? "")) && existsSync(join(shippedDir(capability, provider, scriptsRoot), "index.mjs"));

/** The names of the modules this harness ships for a capability. */
export function shippedNames(capability, scriptsRoot = SCRIPTS_ROOT) {
  const root = join(scriptsRoot, capability, "providers");
  if (!existsSync(root)) return [];
  return readdirSync(root).filter((name) => ships(capability, name, scriptsRoot)).sort();
}

// ── The person's own modules ─────────────────────────────────────────────────

/** What the person said yes to: {"<capability>/<name>": {digest, contract, approvedAt, ...}}. A
 *  file that cannot be read approves nothing, and says so: never read as "nothing approved". */
export const approvals = (home) => recorded(home).modules;

/** The file of approvals: {modules, removed}. `removed` keeps, of a module taken out of use, what
 *  tells the projects that still rely on it: {"<capability>/<name>": {displayName, detect, removedAt}}. */
function recorded(home) {
  const file = approvedFile(home);
  if (!existsSync(file)) return { modules: {}, removed: {} };
  const map = (v) => v && typeof v === "object" && !Array.isArray(v);
  try {
    const read = JSON.parse(readFileSync(file, "utf8"));
    if (!map(read?.modules)) throw new Error('no "modules"');
    return { modules: read.modules, removed: map(read.removed) ? read.removed : {} };
  } catch (e) {
    throw new ProviderError(EXIT.ERROR, `Unreadable list of approved modules: ${file} (${e.message}). Nothing of your own modules is used until it is fixed, or removed and the modules approved again.`, { reason: "approvals-unreadable" });
  }
}

/** Writes one approval, or takes it away (`record: null`), keeping then what it was detected by. */
export function recordApproval(capability, provider, record, home) {
  const file = approvedFile(home);
  const { modules, removed } = structuredClone(recorded(home));
  const key = keyOf(capability, provider);
  const was = modules[key];
  delete modules[key];
  if (record) {
    modules[key] = record;
    delete removed[key];
  } else if (was) removed[key] = { displayName: was.displayName ?? provider, detect: was.detect ?? null, removedAt: new Date().toISOString() };
  writeWhole(file, `${JSON.stringify({ version: 1, modules, ...(Object.keys(removed).length ? { removed } : {}) }, null, 2)}\n`);
  return file;
}

function writeWhole(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  const next = `${file}.${process.pid}.tmp`;
  writeFileSync(next, text, "utf8");
  try {
    renameSync(next, file);
  } catch (e) {
    rmSync(next, { force: true });
    throw e;
  }
}

/** Every file of a module's folder, and the fingerprint of the whole: its paths and its bytes.
 *  A link is refused (what it points at could change without the folder changing), and so are
 *  packages of its own (code nobody read). @returns {{files: string[], digest: string|null, problems: string[]}} */
export function contentOf(dir) {
  const problems = [];
  const files = [];
  let bytes = 0;
  const hash = createHash("sha256");
  const visit = (at) => {
    for (const name of readdirSync(at).sort()) {
      const full = join(at, name);
      const rel = slashed(relative(dir, full));
      const st = lstatSync(full);
      if (st.isSymbolicLink()) problems.push(`${rel} is a link: a module holds its own files`);
      else if (name === "node_modules") problems.push(`${rel}: a module brings no package, only Node and hypervibe/<file>`);
      else if (st.isDirectory()) visit(full);
      else if (!st.isFile()) problems.push(`${rel} is not a file`);
      else if (SYSTEM_FILES.includes(name)) continue;
      else {
        bytes += st.size;
        if (files.length >= MAX_FILES || bytes > MAX_BYTES) throw new RangeError();
        files.push(rel);
        hash.update(`${rel}\0${createHash("sha256").update(readFileSync(full)).digest("hex")}\n`);
      }
    }
  };
  try {
    if (lstatSync(dir).isSymbolicLink()) return { files, digest: null, problems: ["the module's folder is a link: it must be the folder itself"] };
    visit(dir);
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    return { files: [], digest: null, problems: [`more than ${MAX_FILES} files or ${MAX_BYTES / 1024 / 1024} MB: this is not a module`] };
  }
  return { files, digest: problems.length ? null : hash.digest("hex"), problems };
}

/** The fingerprint of what a capability asks of its modules today: its contract and the common one. */
export function contractPrint(capability) {
  const hash = createHash("sha256");
  for (const file of [join(SCRIPTS_ROOT, "stack", "contract.mjs"), join(SCRIPTS_ROOT, capability, "contract.mjs")]) hash.update(readFileSync(file, "utf8").replace(/\r\n/g, "\n"));
  return hash.digest("hex").slice(0, 16);
}

/** One module of the person's own, as it stands, without running anything of it.
 *  state: "approved"  used
 *         "waiting"   never approved
 *         "changed"   approved, and its files moved since
 *         "shadowed"  its name is one the harness ships
 *         "refused"   not a module: `problems` says why
 *         "gone"      approved, and its folder is no longer there
 *  @returns {{capability, provider, dir, state, digest, files, problems, approval} | null} null: nothing of that name */
export function ownModule(capability, provider, { home, scriptsRoot } = {}) {
  if (!enabled() || only(scriptsRoot) || !OPEN_CAPABILITIES.includes(capability) || !PROVIDER_NAME.test(String(provider ?? ""))) return null;
  const dir = join(ownRoot(home), capability, provider);
  // The folder first: with none and no file of approvals, nothing is read at all.
  const there = existsSync(dir);
  const approval = approvals(home)[keyOf(capability, provider)] ?? null;
  if (!there && !approval) return null;
  const base = { capability, provider, dir, digest: null, files: [], problems: [], approval };
  if (!there) return { ...base, state: "gone" };
  const content = contentOf(dir);
  const at = { ...base, ...content };
  if (ships(capability, provider)) return { ...at, state: "shadowed" };
  if (content.problems.length) return { ...at, state: "refused" };
  if (!content.files.includes("index.mjs")) return { ...at, state: "refused", problems: ["no index.mjs"] };
  if (!approval) return { ...at, state: "waiting" };
  return { ...at, state: approval.digest === content.digest ? "approved" : "changed" };
}

/** Every module of the person's own, whatever its state, for one capability or for all. */
export function ownModules(capability = null, { home } = {}) {
  if (!enabled()) return [];
  const out = [];
  for (const c of capability ? [capability] : OPEN_CAPABILITIES) {
    if (!OPEN_CAPABILITIES.includes(c)) continue;
    const root = join(ownRoot(home), c);
    const names = new Set(existsSync(root) ? readdirSync(root).filter((n) => PROVIDER_NAME.test(n) && lstatSync(join(root, n)).isDirectory()) : []);
    for (const key of Object.keys(approvals(home))) if (key.startsWith(`${c}/`)) names.add(key.slice(c.length + 1));
    for (const name of [...names].sort()) {
      const own = ownModule(c, name, { home });
      if (own) out.push(own);
    }
  }
  return out;
}

/** Why a module of the person's own cannot be used, in words, with what to do. */
export function whyNot(own) {
  const called = `Your own ${own.capability} module "${own.provider}"`;
  const how = "Ask Claude for /add-module to look at it and approve it.";
  const said = {
    waiting: `${called} (${slashed(own.dir)}) was never approved: nothing of it runs without your yes. ${how}`,
    changed: `${called} (${slashed(own.dir)}) changed since you approved it: it is not used until you say yes to what it is now. ${how}`,
    shadowed: `${called} has the name of a module this harness ships: neither is taken in silence. Rename yours (its folder in ${slashed(dirname(own.dir))}, and its name in the stack), or remove it to use the harness's.`,
    refused: `${called} (${slashed(own.dir)}) is not a module as it stands: ${own.problems.join("; ")}.`,
    removed: `${called} was taken out of use on this computer, and this project still relies on it. Put it back and approve it again (/add-module), or set another service up in the project and take the former one's variables out of it.`,
    gone: `${called} was approved, and its folder is no longer there (${slashed(own.dir)}). Put it back, or choose another service.`,
    outdated: `${called} no longer keeps what this version of the harness asks: ${own.problems.join("; ")}. It is not used, and nothing else is taken in its place. Ask Claude for /add-module to bring it up to date.`,
  };
  // An error (1), never "not configured" (7): a deletion or a backup reads that one as "nothing of
  // it here", and would leave out what the service holds.
  return new ProviderError(EXIT.ERROR, said[own.state], { provider: own.provider, reason: `own-module-${own.state}`, module: { capability: own.capability, provider: own.provider, dir: own.dir } });
}

// ── Both, together ───────────────────────────────────────────────────────────

/** The folder of a module: the harness's own, else the person's when it is approved as it stands,
 *  else where the harness's would be (it does not exist there: the caller says what is missing).
 *  An approved module whose name the harness now ships is refused here (rule 3).
 *  `scriptsRoot`: a tree laid out like this harness's, for a recette: that tree alone. */
export function moduleDir(capability, provider, scriptsRoot = SCRIPTS_ROOT, { home } = {}) {
  const shipped = shippedDir(capability, provider, scriptsRoot);
  // A module of the harness that nothing of the person's is named after: the list of approvals is
  // not even read, so that a damaged one never stops what does not depend on it.
  if (ships(capability, provider, scriptsRoot) && (!enabled() || !existsSync(join(ownRoot(home), capability, String(provider))))) return shipped;
  const own = ownModule(capability, provider, { home, scriptsRoot });
  if (own?.state === "approved") return own.dir;
  if (own?.state === "shadowed" && own.approval) throw whyNot(own);
  return shipped;
}

/** Whether a module can be opened here, the harness's or the person's own. */
export const hasModule = (capability, provider, scriptsRoot, opts) =>
  PROVIDER_NAME.test(String(provider ?? "")) && existsSync(join(moduleDir(capability, provider, scriptsRoot, opts), "index.mjs"));

/** The names of the modules that can be chosen for a capability: the harness's, then the person's. */
export function moduleNames(capability, { scriptsRoot = SCRIPTS_ROOT, home } = {}) {
  const shipped = shippedNames(capability, scriptsRoot);
  if (only(scriptsRoot)) return shipped;
  try {
    return [...shipped, ...ownModules(capability, { home }).filter((m) => m.state === "approved").map((m) => m.provider)];
  } catch (e) {
    // The harness's own modules stay; the person's say why the day one is asked for (openModule).
    if (e?.reason !== "approvals-unreadable") throw e;
    return shipped;
  }
}

/** Where a module says what a person does: its SETUP.md, from the harness's root for a module it
 *  ships (as every sheet is named), by its whole path for one of the person's own. null: none. */
export function sheetOf(capability, provider, { scriptsRoot = SCRIPTS_ROOT, home } = {}) {
  const dir = moduleDir(capability, provider, scriptsRoot, { home });
  return sheetIn(dir, scriptsRoot);
}
export const sheetIn = (dir, scriptsRoot = SCRIPTS_ROOT) => (dir && existsSync(join(dir, "SETUP.md")) ? sheetNamed(dir, scriptsRoot) : null);
/** The name of the sheet of the module that lives in `dir`, without looking whether it is there. */
export function sheetNamed(dir, scriptsRoot = SCRIPTS_ROOT) {
  const rel = slashed(relative(join(scriptsRoot, ".."), join(dir, "SETUP.md")));
  return rel.startsWith("..") || /^[A-Za-z]:/.test(rel) ? slashed(join(dir, "SETUP.md")) : rel;
}

/** Lays the harness's tools next to the person's modules, as the package `hypervibe`: each file
 *  hands over the harness that runs now, so that a module's import never names where the harness is
 *  installed, a folder that moves at each update. Written only where it differs. */
export function layKit(home) {
  const root = join(ownRoot(home), "node_modules", "hypervibe");
  // A module's .js files are ES modules, as they are in the harness, whatever a package.json higher
  // up in the person's folder says.
  const type = join(ownRoot(home), "package.json");
  const said = `${JSON.stringify({ private: true, type: "module", description: "Your own Hypervibe modules. Written by the harness: do not edit." }, null, 2)}\n`;
  if (!existsSync(type) || readFileSync(type, "utf8") !== said) writeWhole(type, said);
  const put = (rel, text) => {
    const file = join(root, rel);
    if (existsSync(file) && readFileSync(file, "utf8") === text) return;
    writeWhole(file, text);
  };
  put("package.json", `${JSON.stringify({ name: "hypervibe", private: true, type: "module", description: "The Hypervibe harness's tools, for the modules of this folder. Written by the harness: do not edit." }, null, 2)}\n`);
  for (const rel of KIT) put(rel, `// Written by the Hypervibe harness (scripts/stack/modules.mjs): do not edit.\nexport * from ${JSON.stringify(pathToFileURL(join(SCRIPTS_ROOT, rel)).href)};\n`);
  return root;
}

/** Opens a module by its name. One of the person's own is opened only when it is approved as it
 *  stands, and refused by name when it no longer keeps the contract (rule 4).
 *  `instance`: a module of its own, for a key that must never be lent to another facade of the
 *  process: the same file, imported under a query of its own.
 *  @returns {Promise<{provider: string, dir: string, own: boolean, module: object}>} */
export async function openModule(capability, provider, { scriptsRoot = SCRIPTS_ROOT, home, instance, chosenBy = null } = {}) {
  const dir = PROVIDER_NAME.test(String(provider ?? "")) ? moduleDir(capability, provider, scriptsRoot, { home }) : null;
  const index = dir && join(dir, "index.mjs");
  if (!index || !existsSync(index)) {
    const own = ownModule(capability, provider, { home, scriptsRoot });
    if (own) throw whyNot(own);
    throw new ProviderError(EXIT.NOT_CONFIGURED, `This harness ships no ${capability} module named "${provider}"${chosenBy ? ` (chosen by: ${chosenBy})` : ""}, and this computer holds none of that name: a module of someone's own is added on each computer that uses it (/add-module).`, { provider });
  }
  const own = !only(scriptsRoot) && dir !== shippedDir(capability, provider, scriptsRoot);
  const url = `${pathToFileURL(index).href}${instance ? `?instance=${encodeURIComponent(instance)}` : ""}`;
  if (!own) return { provider, dir, own, module: await import(url) };
  layKit(home);
  const outdated = (problems) => whyNot({ capability, provider, dir, state: "outdated", problems });
  let mod;
  try {
    mod = await import(url);
  } catch (e) {
    throw outdated([`it does not load (${String(e?.message ?? e).split("\n")[0].slice(0, 300)})`]);
  }
  const { MANAGEMENT } = await import(pathToFileURL(join(SCRIPTS_ROOT, capability, "contract.mjs")).href);
  const problems = assertModule(mod, MANAGEMENT);
  if (!problems.length && mod.meta.provider !== provider) problems.push(`meta.provider is "${mod.meta.provider}", its folder is "${provider}"`);
  if (problems.length) throw outdated(problems);
  return { provider, dir, own, module: mod };
}

/** For a facade that did not find a module among those that can be chosen: when it is one of the
 *  person's own that cannot be used today, throws why, in place of "no such module". */
export async function refuseOwn(capability, provider) {
  try {
    await openModule(capability, provider);
  } catch (e) {
    if (String(e?.reason ?? "").startsWith("own-module-") || e?.reason === "approvals-unreadable") throw e;
  }
}

/** Every module that can be opened for a capability, opened. A module of the person's own that does
 *  not load is left out: a reading of all of them never stops on one, and the module says why the
 *  day it is chosen (openModule). One the harness ships and that fails is a damaged installation:
 *  thrown, as ever. @returns {Promise<{provider: string, dir: string, own: boolean, module: object}[]>} */
export async function everyModule(capability, { scriptsRoot = SCRIPTS_ROOT, home } = {}) {
  const out = [];
  for (const provider of moduleNames(capability, { scriptsRoot, home })) {
    try {
      out.push(await openModule(capability, provider, { scriptsRoot, home }));
    } catch (e) {
      if (!String(e?.reason ?? "").startsWith("own-module-")) throw e;
    }
  }
  return out;
}

/** The modules of the person's own that cannot be used now, for a capability that DETECTS its
 *  service (the email), with what says that a project relies on one, so that no other service
 *  answers for it in silence:
 *    detect   what its approval recorded, the module being approved once (then changed, gone, no
 *             longer conforming, or removed); null for one that never was
 *    names    whether its files write this name: all that is known of one never approved, since
 *             nothing of it runs
 *  @returns {Promise<{provider: string, removed: boolean, detect: object|null, names: (name: string) => boolean, error: ProviderError}[]>} */
export async function unusable(capability, { home } = {}) {
  const out = [];
  for (const own of ownModules(capability, { home })) {
    let error = null;
    if (own.state !== "approved") error = whyNot(own);
    else {
      try {
        await openModule(capability, own.provider, { home });
      } catch (e) {
        error = e;
      }
    }
    if (!error) continue;
    const sources = own.approval ? [] : own.files.filter((f) => /\.(?:mjs|cjs|js)$/.test(f)).map((f) => readFileSync(join(own.dir, f), "utf8"));
    out.push({ provider: own.provider, removed: false, detect: own.approval?.detect ?? null, names: (name) => sources.some((s) => ['"', "'", "`"].some((q) => s.includes(`${q}${name}${q}`))), error });
  }
  if (!enabled() || !OPEN_CAPABILITIES.includes(capability)) return out;
  for (const [key, was] of Object.entries(recorded(home).removed)) {
    const provider = key.slice(capability.length + 1);
    if (!key.startsWith(`${capability}/`) || out.some((o) => o.provider === provider)) continue;
    out.push({ provider, removed: true, detect: was?.detect ?? null, names: () => false, error: whyNot({ capability, provider, dir: join(ownRoot(home), capability, provider), problems: [], state: "removed" }) });
  }
  return out;
}
