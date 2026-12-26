// conformance.mjs - What a module must be to be used, checked in one place: the modules this
// harness ships (test-own-modules.mjs plays it on every one of them) and the person's own
// (own-modules.mjs plays it before each approval, and after each update of the harness).
//
// Two readings, in this order:
//   filesProblems()     the files alone, nothing run: what the module imports, its sheet, what is
//                       left to write. Only for a module that lives outside the harness.
//   moduleProblems()    the module loaded: the verbs of its contract, then what the harness reads of
//                       it (its key, its costs, its hosts, the sections of its sheet it points at).
//
// A contract tells what a verb takes and gives; this file only holds what every module declares and
// that a script relies on without asking twice. A rule added here is a rule for everyone who wrote a
// module: it goes with an entry of the changelog, as a change of a contract does.
//
// Run by itself, it checks ONE module and prints {problems, facts}: own-modules.mjs starts it so,
// under Node's permission model, with an empty environment:
//   node conformance.mjs <capability> <the module's folder>

import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve as resolvePath, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertModule, costProblems, prepareProblems } from "./contract.mjs";
import { KIT } from "./kit.mjs";
import { OPEN_CAPABILITIES, SCRIPTS_ROOT } from "./modules.mjs";

const text = (v) => typeof v === "string" && v.trim().length > 0;
const list = (v) => Array.isArray(v) && v.length > 0;
const https = (v) => /^https:\/\/[^\s]+$/.test(String(v ?? ""));
const HOST = /^(?:\*\.(?=[^.]+\.))?(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?::\d{1,5})?$/;
const slashed = (p) => p.split(sep).join("/");
const contractOf = (capability) => import(pathToFileURL(join(SCRIPTS_ROOT, capability, "contract.mjs")).href);

// ── The files, nothing run ───────────────────────────────────────────────────

const CODE = /\.(?:mjs|cjs|js)$/;
const CALL = /(?<![\w$.])(?:import|require)\s*\(\s*(?:(["'`])([^"'`$]+)\1\s*\)|)/g;
/** What loads code from an address the files do not show. */
const LOADERS = /\bcreateRequire\b|\bgetBuiltinModule\b|["']node:(?:module|vm)["']/;
/** Every import of a source: {spec} when its address is written, {computed: true} otherwise. */
export function importsOf(source) {
  // The lines of comment first: one may hold a "/*" (scripts/*/providers) that opens nothing.
  const code = source.replace(/^\s*\/\/.*$/gm, " ").replace(/\/\*[\s\S]*?\*\//g, " ");
  const out = [];
  for (const m of code.matchAll(/(?:^|[\n;}])\s*(?:import|export)\b[^"'`;()]*?\bfrom\s*["']([^"']+)["']/g)) out.push({ spec: m[1] });
  for (const m of code.matchAll(/(?:^|[\n;}])\s*import\s*["']([^"']+)["']/g)) out.push({ spec: m[1] });
  for (const m of code.matchAll(CALL)) out.push(m[2] ? { spec: m[2] } : { computed: true });
  // A "/*" inside a text opens no comment: a call hidden that way is looked for in the lines too.
  if (!out.some((i) => i.computed) && [...source.replace(/^\s*(?:\/\/|\/?\*).*$/gm, " ").matchAll(CALL)].some((m) => !m[2])) out.push({ computed: true });
  return out;
}

/** The files a module loads here, from its index.mjs on. The others are what it hands over (a
 *  project's client, a CI's script, a watch): they run elsewhere, beside other files. */
function loadedFiles(dir, files) {
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file) || !files.includes(file) || !CODE.test(file)) return;
    seen.add(file);
    for (const { spec } of importsOf(readFileSync(join(dir, file), "utf8"))) if (/^\.\.?\//.test(spec ?? "")) visit(slashed(relative(dir, resolvePath(dirname(join(dir, file)), spec))));
  };
  visit("index.mjs");
  return seen;
}

/** What is wrong in the files of a module that lives outside the harness. `files`: their paths in
 *  its folder (modules.mjs contentOf). */
export function filesProblems(dir, files) {
  const problems = [];
  if (!files.includes("index.mjs")) problems.push("no index.mjs");
  if (!files.includes("SETUP.md")) problems.push("no SETUP.md: what a person does by hand, and what the service costs");
  const runsHere = loadedFiles(dir, files);
  for (const file of files) {
    if (!CODE.test(file) && !file.endsWith(".md")) continue;
    const source = readFileSync(join(dir, file), "utf8");
    if (/\bTODO\b/.test(source)) problems.push(`${file}: a TODO is left`);
    if (!runsHere.has(file)) continue;
    if (/(["'])\.\.\1\s*,\s*(["'])\.\.\2/.test(source)) problems.push(`${file}: a path that leaves the module's folder ("..", ".."): what it needs of the harness is imported as hypervibe/<file>`);
    if (LOADERS.test(source)) problems.push(`${file}: it loads code another way than an import (createRequire, node:module, node:vm): what a module runs is read in its imports`);
    for (const { spec, computed } of importsOf(source)) {
      if (computed) problems.push(`${file}: an import whose address is computed: write it whole`);
      else if (spec.startsWith("node:")) continue;
      else if (spec.startsWith("hypervibe/")) {
        if (!KIT.includes(spec.slice("hypervibe/".length))) problems.push(`${file}: "${spec}" is not lent to modules (stack/kit.mjs)`);
      } else if (/^\.\.?\//.test(spec)) {
        const target = slashed(relative(dir, resolvePath(dirname(join(dir, file)), spec)));
        if (target.startsWith("..") || isAbsolute(target)) problems.push(`${file}: "${spec}" leaves the module's folder`);
        else if (!files.includes(target)) problems.push(`${file}: "${spec}" is not in the module`);
      } else problems.push(`${file}: "${spec}": a module imports Node (node:...), its own files and hypervibe/<file>, nothing else`);
    }
  }
  return problems;
}

// ── The module, loaded ───────────────────────────────────────────────────────

/** Every string a declaration holds, however deep. */
function stringsOf(value, out = []) {
  if (typeof value === "string") out.push(value);
  else if (value && typeof value === "object" && !(value instanceof RegExp)) for (const v of Object.values(value)) stringsOf(v, out);
  return out;
}

/** The sections of its own sheet a module points at, and that are not there. */
function lostSections(dir, sheet, mod) {
  const own = slashed(join(dir, "SETUP.md"));
  const shipped = slashed(relative(join(SCRIPTS_ROOT, ".."), join(dir, "SETUP.md")));
  const cited = new Set();
  for (const s of stringsOf(mod.meta)) {
    for (const m of slashed(s).matchAll(/(\S*SETUP\.md)#([a-z0-9-]+)/g)) if (m[1] === own || m[1] === shipped) cited.add(m[2]);
  }
  for (const m of readFileSync(join(dir, "index.mjs"), "utf8").matchAll(/\$\{SETUP\}#([a-z0-9-]+)/g)) cited.add(m[1]);
  return [...cited].filter((anchor) => !sheet.includes(`{#${anchor}}`)).sort();
}

/** The keys a module asks for (requirements().secrets): each says its item, what it must be allowed,
 *  and the section of the sheet that tells how to make it. */
async function secretsProblems(mod) {
  let needs;
  try {
    needs = await mod.requirements();
  } catch {
    return []; // it cannot say before it is configured: the facade asks it then
  }
  return (needs?.secrets ?? []).flatMap((s) => {
    const at = `requirements().secrets (${s?.item ?? s?.label ?? "?"})`;
    if (!text(s?.item)) return [`${at} names no vault item`];
    return [
      ...(list(s.rights) || text(s.need) || text(s.label) ? [] : [`${at} says neither its rights nor its need`]),
      ...(s.procedure === undefined || /SETUP\.md#[a-z0-9-]+$/.test(s.procedure) ? [] : [`${at}.procedure must be a section of a setup sheet`]),
    ];
  });
}

/** A key as a facade reads it: one field, or several by the name the module gives them. */
function secretProblems(secret) {
  if (secret === null) return [];
  if (!text(secret?.item)) return ["meta.secret.item must name the vault item of the account's key (or meta.secret be null: no key)"];
  const problems = [];
  if (!text(secret.label)) problems.push("meta.secret.label must say what the key is, in words");
  if (!text(secret.field) && !(secret.fields && Object.keys(secret.fields).length)) problems.push("meta.secret must name its field, or its fields");
  return problems;
}

/** The hosts whose deletions the guardrail asks about: [{host, change}] (hooks/rules.mjs). */
function guardProblems(meta) {
  if (!Array.isArray(meta.guard)) return ["meta.guard must list the hosts of the service's API, [{host, change}]: the guardrail asks before a deletion there"];
  if (!meta.guard.length && meta.secret) return ["meta.guard is empty, and the module holds a key: name the host it is used on"];
  return meta.guard.flatMap((g, i) => [
    ...(HOST.test(String(g?.host ?? "")) ? [] : [`meta.guard[${i}].host must be a host name, without https:// nor a path`]),
    ...(text(g?.change) ? [] : [`meta.guard[${i}].change must say in words what a deletion there does`]),
  ]);
}

const oneOf = (name, value, values) => (values.includes(value) ? [] : [`meta.${name} must be one of: ${values.join(", ")}`]);
const need = (ok, problem) => (ok ? [] : [problem]);

/** What each capability relies on beyond its verbs. `c`: its contract. */
const CHECKS = {
  ai: (mod) => {
    const m = mod.meta;
    return [
      ...need(/^[A-Z][A-Z0-9_]*$/.test(String(m.keyEnv ?? "")), "meta.keyEnv must name the variable of the project's key"),
      ...need(text(m.training) && m.training.length > 20, "meta.training must say how a request is kept out of training, in words"),
      ...need(text(m.residency), "meta.residency must say where the models run"),
      ...oneOf("costSource", m.costSource, ["provider", "catalogue"]),
      ...oneOf("capped", m.capped, ["provider", "by-hand"]),
      ...need(/^[A-Z]{3}$/.test(String(m.currency ?? "")), "meta.currency must be a currency code"),
      ...need(https(m.capPage), "meta.capPage must be the page where the spending is capped"),
      ...costProblems(m.costs),
    ];
  },
  email: async (mod, c) => {
    const m = mod.meta;
    const verbs = ["projectKey", "projectKeys", "revokeProjectKey"];
    const key = m.projectKey ?? {};
    let rules = [];
    try {
      rules = (await mod.rules())?.rules ?? [];
    } catch {
      rules = [];
    }
    return [
      ...need(text(m.env?.key) && text(m.env?.sender), "meta.env must name the project's variables: key, sender"),
      ...need((m.detect?.env ?? []).includes(m.env?.key), "meta.detect.env must hold the key's variable: it tells which project uses this sender"),
      ...oneOf("projectKey.level", key.level, [...c.PROJECT_KEY_LEVELS]),
      ...need(["sending", "domain", "byApi"].every((k) => typeof key[k] === "boolean") && text(key.procedure), "meta.projectKey must say sending, domain, byApi (true or false) and procedure"),
      ...need(verbs.every((v) => (key.level === "dedicated" ? typeof mod[v] !== "function" : typeof mod[v] === "function")), `a dedicated key is made by a person (${verbs.join(", ")} declared unsupported), any other by the module (all three written)`),
      ...need(https(m.keysPage), "meta.keysPage must be the page where the account's key is made"),
      ...(m.unsupported?.alertChannel ? need(!m.alertDelivery, "meta.alertDelivery and meta.unsupported.alertChannel exclude each other") : c.alertDeliveryProblems(m.alertDelivery)),
      ...need(Array.isArray(rules) && rules.every((r) => String(r?.id ?? "").startsWith(`email-${m.provider}-`) && r.scope === "project"), `each of its rules must have an id that starts with "email-${m.provider}-" and the scope "project"`),
      ...costProblems(m.costs),
    ];
  },
  storage: (mod) => {
    let places = [];
    try {
      places = mod.residencies();
    } catch {
      return [];
    }
    return [
      ...need(Array.isArray(places) && places.filter((r) => r.default).length === 1, "residencies() must have one default, and one only"),
      ...need(Array.isArray(places) && (places.some((r) => r.default && r.eu) || !places.some((r) => r.eu)), "residencies(): where the service has a European place, it is the default"),
      ...ownCosts(mod.meta),
    ];
  },
  db: (mod) => {
    const problems = ownCosts(mod.meta);
    let driver = null;
    try {
      driver = mod.driver();
    } catch {
      return problems; // it cannot say before it is configured
    }
    if (!text(driver?.orm)) problems.push("driver().orm must name the driver of the ORM");
    if (!list(driver?.packages)) problems.push("driver().packages must list what the project installs");
    for (const file of [driver?.clientFile, ...(driver?.supportFiles ?? [])]) {
      if (!text(file) || !existsSync(resolvePath(SCRIPTS_ROOT, "..", file))) problems.push(`driver(): the file ${file ?? "clientFile"} is not there (a module of your own gives its whole path)`);
    }
    if (typeof mod.meta.archiveFreesName !== "boolean") problems.push("meta.archiveFreesName must be true or false");
    return problems;
  },
  host: (mod, c) => {
    const m = mod.meta;
    return [
      ...oneOf("build", m.build, ["source", "image"]),
      ...oneOf("previews", m.previews, ["native", "per-branch", "none"]),
      ...oneOf("narrowestAccess", m.narrowestAccess, ["project", "account"]),
      ...need(Object.keys(c.IMPLICIT).every((k) => ["host", "project"].includes(m.implicit?.[k])), `meta.implicit must say who does each of: ${Object.keys(c.IMPLICIT).join(", ")} ("host" or "project")`),
      ...costProblems(m.costs),
      ...(m.costs?.options ?? []).filter((o) => o.verb && typeof mod[o.verb] !== "function").map((o) => `meta.costs.options: "${o.verb}" is not a verb of the module`),
    ];
  },
  dns: (mod) => {
    const m = mod.meta;
    if (m.delegates) return []; // it holds nothing itself: no key, no price, no nameserver
    return [
      ...need(list(m.keyRights), "meta.keyRights must list the rights of the account's key, in the service's words"),
      ...need(list(m.servesZones) && m.servesZones.every((r) => r instanceof RegExp), "meta.servesZones must hold the patterns of the nameservers the service assigns"),
      ...oneOf("apexCname", m.apexCname, ["flattened", "unsupported"]),
      ...costProblems(m.costs),
    ];
  },
  forge: (mod, c) => [
    ...need(list(mod.meta.hosts), "meta.hosts must list the hosts of its repositories' addresses"),
    ...oneOf("barrier.free", mod.meta.barrier?.free, [...c.BARRIERS]),
    ...oneOf("narrowestAccess", mod.meta.narrowestAccess, ["repository", "account"]),
    ...need((typeof mod.deletionRight === "function") === (typeof mod.deleteRepository === "function"), "deletionRight and deleteRepository are written together, or not at all"),
    ...costProblems(mod.meta.costs),
  ],
  clock: (mod, c) => c.metaProblems(mod.meta),
};

/** The costs of a service that may be the person's own machine: `costs: null` says so. */
const ownCosts = (meta) => (meta.costs === undefined || meta.costs === null ? need(meta.costs === null || text(meta.freeTier?.summary), "meta.costs is missing (null when the service is the person's own and has no price list)") : costProblems(meta.costs));

/** What keeps a loaded module from being used, empty when it conforms. `own`: it lives outside the
 *  harness, which then has nothing else of it than what it declares. */
export async function moduleProblems(capability, mod, dir, { own = false } = {}) {
  const contract = await contractOf(capability);
  const problems = assertModule(mod, contract.MANAGEMENT);
  if (problems.length) return problems; // the rest reads what these say is missing
  const meta = mod.meta;
  if (meta.provider !== basename(dir)) problems.push(`meta.provider is "${meta.provider}", its folder is "${basename(dir)}"`);
  const file = join(dir, "SETUP.md");
  const sheet = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (sheet) problems.push(...(own ? prepareProblems(sheet).map((p) => `SETUP.md: ${p}`) : []), ...lostSections(dir, sheet, mod).map((a) => `SETUP.md has no section {#${a}}, and the module points at it`));
  else problems.push("no SETUP.md");
  problems.push(...secretProblems(meta.secret ?? null), ...(await secretsProblems(mod)), ...(own || meta.guard ? guardProblems(meta) : []));
  const said = (await CHECKS[capability]?.(mod, contract)) ?? [];
  return [...problems, ...said];
}

/** What a person is told of a module before their yes, and what its approval keeps of it: the
 *  guardrail reads `hosts`, and the sender's detection `detect`, without ever running the module. */
export async function factsOf(mod) {
  const meta = mod?.meta ?? {};
  let needs = {};
  try {
    needs = (await mod.requirements()) ?? {};
  } catch {
    needs = {};
  }
  const names = [meta.secret, meta.mintingSecret, meta.readSecret, meta.keeps, ...(needs.secrets ?? [])].map((s) => s?.item).filter(text);
  return {
    displayName: text(meta.displayName) ? meta.displayName : null,
    hosts: (Array.isArray(meta.guard) ? meta.guard : []).map((g) => String(g?.host ?? "").toLowerCase()).filter((h) => HOST.test(h)),
    vaultItems: [...new Set(names)].sort(),
    byHand: Object.keys(meta.unsupported ?? {}).sort(),
    detect: { env: (meta.detect?.env ?? []).filter(text), packages: (meta.detect?.packages ?? []).filter(text) },
  };
}

// ── One module, in a process of its own ──────────────────────────────────────

async function main([capability, dir]) {
  if (!OPEN_CAPABILITIES.includes(capability) || !dir) throw new Error("Usage: conformance.mjs <capability> <the module's folder>");
  let mod;
  try {
    mod = await import(pathToFileURL(join(dir, "index.mjs")).href);
  } catch (e) {
    return { problems: [`it does not load: ${String(e?.message ?? e).split("\n")[0].slice(0, 400)}`], facts: null };
  }
  return { problems: await moduleProblems(capability, mod, dir, { own: true }), facts: await factsOf(mod) };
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
    const said = await main(process.argv.slice(2));
    process.stdout.write(`\n${JSON.stringify(said)}\n`);
    process.exitCode = said.problems.length ? 1 : 0;
  } catch (e) {
    process.stderr.write(`${e?.message ?? e}\n`);
    process.exitCode = 1;
  }
}
