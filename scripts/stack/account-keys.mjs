#!/usr/bin/env node
// account-keys.mjs - The keys the modules of a stack work with, each with every line the modules
// that share it declare (lot 8, step 8e, the author's decision of 16/10/2026).
//
// An account's key often serves several capabilities: one token for the zone, the storage and the
// clock, one API key for the site, the storage and the clock. Each module says in requirements() its
// key (its vault item) and what that key must be allowed: `rights`, the lines a person ticks where
// the key is made, in the provider's own words, or `need`, in plain words. A key is made ONCE, with
// every module's lines: this script reads them in the modules the stack resolves, groups them by
// vault item, and says which module needs which line. /start-hypervibe-code makes the key from its answer, and no
// right is written anywhere but in the module that needs it.
//
// Nothing here knows a provider. What is not a capability's module and works with an account's key
// (the agent's semantic memory) declares its own lines next to its code, in a file listed in
// DECLARATIONS below; those lines join a key that the stack's modules already compose, and never
// make one of their own.
//
//   node account-keys.mjs [--project-dir <dir>] [--for <capability,capability>] [--item <ITEM>]
//
// Prints one JSON object:
//   {keys: [{item, field|fields, label, service, env, page, rights, needs, vaultFields, checks, from}],
//    skipped, unresolved}
//   rights      the lines to tick, every module's together, grouped as the provider groups them
//               (by what precedes the first " · " of a line), in a stable order
//   prefilled   the provider's page that makes the key with every line already ticked, when its
//               modules say how their provider fills it (`fill` on a secret: the page, the list
//               parameter, the fixed parameters, the name's parameter, and each line's key there)
//               and EVERY line has its key; null otherwise (a page that dropped one line without a
//               word would be worse than ticking them by hand: the provider drops an unknown key
//               silently). --name names the key on that page (default "Claude Code").
//   unprefilled the lines no module gives a key for, when the page is not pre-filled for them
//   refresh     {script, args, says}, when the same provider gives a key the vault already holds the
//               lines it lacks, once the person signs in (27/11/2026): nothing made, nothing filed
//   renew       {script, args, says}, when the same provider makes again a key the vault holds and
//               the provider refuses (it ended, it was deleted), the vault keeping the old one until
//               the new one is made and tried
//   make        {script, says}, when a module's provider makes the key itself once the person signs
//               in: the script (from the plugin's root) does it all and files the key in the vault;
//               /start-hypervibe-code runs it first, and the page or the recipe by hand only when it fails
//   needs       what a module says in plain words instead: [{capability, provider, need}]
//   env         the names a project or a tool reads the key under, every module's together
//   vaultFields the --fields argument of the vault's window (scripts/vault/launch.mjs add)
//   checks      the facades whose `status` says whether the key has what each module needs
//   from        who needs what: [{capability, provider, displayName, rights?, need?, procedure?}],
//               or {companion, rights, procedure} for a declaration of DECLARATIONS
//   skipped     capabilities with no provider set (they detect theirs, or none is chosen), and those
//               whose built-in default this harness does not ship (it serves them otherwise)
//   unresolved  capabilities whose module could not be read: [{capability, reason}]
//   alongside   lines a module adds to its key only when another capability's module composes the
//               same key, that is when the account serves the stack beyond that one capability
//               (`alongside` on a secret: [{rights, fillKeys, for, procedure, check}]): the
//               anti-robot check of the zone's account joins a token that also keeps the site's
//               files and runs its clock, never one that only answers the domain's names (decision
//               of 13/11/2026). Those lines then appear in `rights`, their module's `from` entry
//               carries `alongside: true`, and their `check` joins `checks`.
// Exit: 0 (a capability that cannot be read is a finding, said in `unresolved`), 1 on a usage error.

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CAPABILITIES, EXIT } from "./contract.mjs";
import { hasModule, moduleNames, openModule } from "./modules.mjs";
import { loadModule, resolveProvider } from "./resolve.mjs";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..");

/** What is not a capability's module and works with an account's key: each file exports
 *  ACCOUNT_KEY_NEEDS, [{item, field, rights, for, procedure}], with the reason it is no module's. */
export const DECLARATIONS = Object.freeze([]);

const idOf = (s) => `${s.item}#${s.field ?? "*"}`;

/** Lines grouped as the provider groups them, by what precedes their first " · ", the groups in the
 *  order they first appear, each line once. */
export function grouped(lines) {
  const groups = new Map();
  for (const line of lines) {
    const head = String(line).split(" · ")[0];
    if (!groups.has(head)) groups.set(head, []);
    if (!groups.get(head).includes(line)) groups.get(head).push(line);
  }
  return [...groups.values()].flat();
}

/** The --fields argument of the vault's window for a key: each field a secret, but one a module
 *  marks optional, an identifier shown as text that the person may leave empty (`text?`: the module
 *  finds it on its own; banc réel du 22/11/2026 : la fenêtre refusait ce champ laissé vide). */
function vaultFields(entry) {
  if (entry.field) return `${entry.field}:secret`;
  // Two modules may name the same vault field differently (`secretKey` and `secretAccessKey` both
  // for `secret_access_key`): one field, asked once. It is text only when every name for it is
  // optional (banc réel du 22/11/2026 : la clé secrète d’un fournisseur était demandée deux fois).
  const byField = new Map();
  for (const [k, f] of Object.entries(entry.fields ?? {})) {
    byField.set(f, (byField.get(f) ?? true) && entry.optional.has(k));
  }
  return [...byField].map(([f, text]) => `${f}:${text ? "text?" : "secret"}`).join(",");
}

/** The page that makes a key with every line already ticked, or null: the modules' `fill` must
 *  agree (one page, one way of filling it), and every line must have its key there. */
function prefilledPage(entry, rights, name) {
  if (!entry.fill || entry.fillConflict) return { prefilled: null, unprefilled: entry.fill ? [] : null };
  const unprefilled = rights.filter((r) => !entry.fillKeys[r]);
  if (unprefilled.length) return { prefilled: null, unprefilled };
  const q = new URLSearchParams();
  q.set(entry.fill.list, JSON.stringify(rights.map((r) => entry.fillKeys[r])));
  for (const [k, v] of Object.entries(entry.fill.params ?? {})) q.set(k, String(v));
  if (entry.fill.name) q.set(entry.fill.name, name);
  // URLSearchParams writes a space as "+", which a page may keep as it is: %20 everywhere.
  return { prefilled: `${entry.fill.page}?${q.toString().replace(/\+/g, "%20")}`, unprefilled: [] };
}

/** What a module or a declaration says of how its provider fills the key's page: the page's own
 *  shape must be the same for every one of them, and a line keeps one key. */
function addFill(entry, fill, keys) {
  if (fill && typeof fill.page === "string" && typeof fill.list === "string") {
    const shape = JSON.stringify({ page: fill.page, list: fill.list, params: fill.params ?? {}, name: fill.name ?? null });
    if (!entry.fill) entry.fill = { page: fill.page, list: fill.list, params: fill.params ?? {}, name: fill.name ?? null };
    else if (JSON.stringify({ ...entry.fill }) !== shape) entry.fillConflict = true;
  }
  for (const [line, k] of Object.entries(keys ?? {})) {
    if (!k || typeof k.key !== "string" || typeof k.type !== "string") continue;
    if (entry.fillKeys[line] && JSON.stringify(entry.fillKeys[line]) !== JSON.stringify({ key: k.key, type: k.type })) entry.fillConflict = true;
    entry.fillKeys[line] = { key: k.key, type: k.type };
  }
}

/** The keys of the stack resolved for `projectDir`.
 *  @param {{projectDir?: string, capabilities?: string[], item?: string, env?: object, home?: string,
 *    scriptsRoot?: string, declarations?: object[]}} [opts]  `scriptsRoot`, `declarations`: fixtures */
export async function accountKeys({ projectDir = process.cwd(), capabilities = Object.keys(CAPABILITIES), item = null, env, home, scriptsRoot, declarations, name = "Claude Code" } = {}) {
  const keys = new Map();
  const skipped = [];
  const unresolved = [];
  for (const capability of capabilities) {
    if (!CAPABILITIES[capability]) {
      unresolved.push({ capability, reason: `Unknown capability "${capability}".` });
      continue;
    }
    let loaded;
    try {
      // A built-in default this harness does not ship is not a choice it failed to honour: the
      // capability is served here otherwise (a collaborator's clock is the forge's, named by the
      // project), so it is passed, never said unreadable.
      const chosen = resolveProvider(capability, { projectDir, env, home });
      if (chosen.provider && chosen.source === "default" && !hasModule(capability, chosen.provider, scriptsRoot, { home })) {
        skipped.push(capability);
        continue;
      }
      loaded = await loadModule(capability, { projectDir, env, home, scriptsRoot });
    } catch (e) {
      if (e?.code === EXIT.NOT_CONFIGURED && !e.provider && /No provider is set/.test(e.message)) skipped.push(capability);
      else unresolved.push({ capability, reason: e?.message ?? String(e) });
      continue;
    }
    const mod = loaded.module;
    // A module served through presets says its key, and its rights, for the preset it is set with:
    // it is configured with its options, and with no key (requirements reads none).
    if (Array.isArray(mod.meta?.presets) && typeof mod.configure === "function") mod.configure({ credential: null, options: loaded.options, source: loaded.source });
    let needs;
    try {
      needs = typeof mod.requirements === "function" ? await mod.requirements() : {};
    } catch (e) {
      unresolved.push({ capability, reason: e?.message ?? String(e) });
      continue;
    }
    for (const s of needs?.secrets ?? []) {
      if (typeof s?.item !== "string" || !s.item || (item && s.item !== item)) continue;
      const id = idOf(s);
      if (!keys.has(id)) {
        keys.set(id, { item: s.item, ...(s.field ? { field: s.field } : { fields: {} }), optional: new Set(), label: s.label ?? null, service: mod.meta?.displayName ?? null, env: [], page: null, rights: [], needs: [], checks: [], from: [], fill: null, fillKeys: {}, fillConflict: false, alongside: [] });
      }
      const entry = keys.get(id);
      if (s.fields) Object.assign(entry.fields, s.fields);
      const names = Array.isArray(s.env) ? s.env : s.env && typeof s.env === "object" ? Object.values(s.env).flat() : [];
      for (const n of names) if (typeof n === "string" && n && !entry.env.includes(n)) entry.env.push(n);
      for (const k of s.optional ?? []) entry.optional.add(k);
      // The shortest name the modules give the service is the provider's own (not one product).
      if (mod.meta?.displayName && (!entry.service || mod.meta.displayName.length < entry.service.length)) entry.service = mod.meta.displayName;
      entry.page ??= s.page ?? null;
      // A provider that makes the key itself once the person signs in (`make` on a secret: the
      // script, from the plugin's root, that does it all and files the key): /start-hypervibe-code runs it before
      // anything is ticked by hand (START.md#key). The first module that says it is enough.
      if (!entry.make && s.make && typeof s.make.script === "string") entry.make = { script: s.make.script, ...(s.make.says ? { says: s.make.says } : {}) };
      // The same provider giving a key the vault holds the lines it lacks, once the person signs in
      // (`refresh`, 27/11/2026): for a key `to-complete`, never a key made again.
      if (!entry.refresh && s.refresh && typeof s.refresh.script === "string") entry.refresh = { script: s.refresh.script, args: Array.isArray(s.refresh.args) ? [...s.refresh.args] : [], ...(s.refresh.says ? { says: s.refresh.says } : {}) };
      // And making again a key the provider refuses (`renew`): for a key `to-renew`.
      if (!entry.renew && s.renew && typeof s.renew.script === "string") entry.renew = { script: s.renew.script, args: Array.isArray(s.renew.args) ? [...s.renew.args] : [], ...(s.renew.says ? { says: s.renew.says } : {}) };
      addFill(entry, s.fill, s.fill?.keys);
      const lines = Array.isArray(s.rights) ? s.rights.filter((r) => typeof r === "string" && r.trim()) : [];
      // Plain words: `need`, or a module that says its rights as a sentence (`rights` or, written
      // before the contracts said `need`, `permissions`).
      const words = [s.need, typeof s.rights === "string" ? s.rights : null, s.permissions].find((w) => typeof w === "string" && w.trim()) ?? null;
      entry.rights.push(...lines);
      if (words) entry.needs.push({ capability, provider: loaded.provider, need: words });
      const check = `scripts/${capability}/${capability}.mjs status`;
      if (!entry.checks.includes(check)) entry.checks.push(check);
      entry.from.push({ capability, provider: loaded.provider, displayName: mod.meta?.displayName ?? null, ...(lines.length ? { rights: lines } : {}), ...(words ? { need: words } : {}), ...(s.procedure ? { procedure: s.procedure } : {}) });
      for (const a of Array.isArray(s.alongside) ? s.alongside : []) {
        const more = Array.isArray(a?.rights) ? a.rights.filter((r) => typeof r === "string" && r.trim()) : [];
        if (more.length) entry.alongside.push({ capability, provider: loaded.provider, displayName: mod.meta?.displayName ?? null, rights: more, fillKeys: a.fillKeys ?? {}, for: a.for ?? null, procedure: a.procedure ?? null, check: a.check ?? null });
      }
    }
  }
  // The email capability detects its sender project by project, and a stack may propose another one
  // than the sender it names (a project with a domain of its own: B1 of scripts/email/contract.mjs,
  // 26/11/2026). A shipped sender whose account's key is a key the stack's OTHER modules already
  // compose joins that key with its lines, so that the key made once serves it too: never a key of
  // its own, and never the capability's key in readiness (`alongside`).
  if (capabilities.includes("email")) {
    const resolved = (() => {
      try {
        return resolveProvider("email", { projectDir, env, home }).provider;
      } catch {
        return null;
      }
    })();
    for (const name of moduleNames("email", { scriptsRoot, home })) {
      if (name === resolved) continue;
      let mod;
      let needs;
      try {
        mod = (await openModule("email", name, { scriptsRoot, home })).module;
        needs = typeof mod.requirements === "function" ? await mod.requirements() : {};
      } catch (e) {
        unresolved.push({ capability: "email", reason: `${name}: ${e?.message ?? String(e)}` });
        continue;
      }
      for (const s of needs?.secrets ?? []) {
        if (typeof s?.item !== "string" || (item && s.item !== item)) continue;
        const entry = keys.get(idOf(s));
        if (!entry || !entry.from.some((f) => f.capability && f.capability !== "email")) continue;
        const lines = Array.isArray(s.rights) ? s.rights.filter((r) => typeof r === "string" && r.trim()) : [];
        if (!lines.length) continue;
        entry.rights.push(...lines);
        const check = `scripts/email/email.mjs status --provider ${name}`;
        if (!entry.checks.includes(check)) entry.checks.push(check);
        entry.from.push({ capability: "email", provider: name, displayName: mod.meta?.displayName ?? null, rights: lines, alongside: true, for: "the emails of a project this sender may serve, on the same account", ...(s.procedure ? { procedure: s.procedure } : {}) });
      }
    }
  }
  // A module's lines that need the account to serve the stack beyond it: they join its key only
  // when a module of ANOTHER capability composes the same key.
  for (const entry of keys.values()) {
    const capabilities = new Set(entry.from.map((f) => f.capability).filter(Boolean));
    for (const a of entry.alongside) {
      if (![...capabilities].some((c) => c !== a.capability)) continue;
      entry.rights.push(...a.rights);
      addFill(entry, null, a.fillKeys);
      if (a.check && !entry.checks.includes(a.check)) entry.checks.push(a.check);
      entry.from.push({ capability: a.capability, provider: a.provider, displayName: a.displayName, rights: [...a.rights], alongside: true, ...(a.for ? { for: a.for } : {}), ...(a.procedure ? { procedure: a.procedure } : {}) });
    }
  }
  const declared = declarations ?? (await Promise.all(DECLARATIONS.map(async (rel) => {
    const file = join(scriptsRoot ?? SCRIPTS, rel);
    if (!existsSync(file)) return [];
    return (await import(pathToFileURL(file).href)).ACCOUNT_KEY_NEEDS ?? [];
  }))).flat();
  for (const d of declared) {
    const entry = keys.get(idOf(d));
    if (!entry || !Array.isArray(d.rights) || !d.rights.length) continue;
    entry.rights.push(...d.rights);
    addFill(entry, null, d.fillKeys);
    entry.from.push({ companion: d.for, rights: [...d.rights], ...(d.procedure ? { procedure: d.procedure } : {}) });
  }
  return {
    keys: [...keys.values()].map(({ optional, fill, fillKeys, fillConflict, alongside, ...e }) => {
      const rights = grouped(e.rights);
      const page = prefilledPage({ fill, fillKeys, fillConflict }, rights, name);
      return { ...e, rights, ...(page.unprefilled === null ? {} : page), vaultFields: vaultFields({ ...e, optional }) };
    }),
    skipped,
    unresolved,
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
  const args = process.argv.slice(2);
  const value = (flag) => {
    const at = args.indexOf(flag);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const known = new Set(["--project-dir", "--for", "--item", "--name"]);
  const bad = args.filter((a, i) => a.startsWith("--") && !known.has(a) && a !== "--no-project").concat(args.filter((a, i) => !a.startsWith("--") && !known.has(args[i - 1])));
  if (bad.length || ["--project-dir", "--for", "--item", "--name"].some((f) => args.includes(f) && !value(f)) || (args.includes("--no-project") && args.includes("--project-dir"))) {
    process.stderr.write("Usage: account-keys.mjs [--project-dir <dir> | --no-project] [--for <capability,capability>] [--item <ITEM>] [--name <the key's name>]\n");
    process.exit(EXIT.ERROR);
  }
  const out = await accountKeys({
    // --no-project: the machine's own choice (what /start-hypervibe-code composes), never that of the project the
    // command happens to run in (R7, revue finale 7.16).
    projectDir: args.includes("--no-project") ? null : (value("--project-dir") ?? process.cwd()),
    capabilities: value("--for") ? value("--for").split(",").map((c) => c.trim()).filter(Boolean) : undefined,
    item: value("--item") ?? null,
    ...(value("--name") ? { name: value("--name") } : {}),
  });
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
}
