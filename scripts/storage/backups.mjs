// backups.mjs - Where a project's backups go: the storage that keeps the copies of its database
// made outside the database's provider (the weekly export of scripts/db/export.mjs).
//
// By default, the project's own storage: nothing is written anywhere, and nothing changes for a
// project that never chose. A project may name ANOTHER storage for them (decided on 09/12/2026: a
// backup is worth more when it does not live where what it backs up lives, and the person chooses
// the service that keeps it). That choice is one entry of the project's stack manifest
// (`.hypervibe/stack.json`, versioned with the code), next to the project's own storage:
//
//   { "storage": "<a storage module>", "backups": { "storage": "<another storage module>" } }
//   { "backups": { "storage": { "provider": "<a module>", "preset": "<one of its presets>" }, "residency": "<one of its residencies>" } }
//
// Not a capability of its own: the destination is a storage module like any other, reached by the
// storage contract's verbs (exportPlace, objectAccess), with the key this harness holds for that
// provider. This file only says WHICH module, and opens it.
//
// The manifest arrives with a clone. The entry therefore names a module this harness ships, by
// name and nothing else (PROVIDER_NAME: never a path), and carries only the options a project's
// manifest may set (PROJECT_OPTIONS): any other is refused, by name, before any module reads it.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import { EXIT, PROVIDER_NAME, ProviderError, projectOptions } from "../stack/contract.mjs";
import { hasModule, openModule, refuseOwn } from "../stack/modules.mjs";
import { projectStackFile, resolveProvider } from "../stack/resolve.mjs";
import { openStorage } from "./storage.mjs";

/** The key of the project's stack manifest that names where its backups go. */
export const BACKUPS_KEY = "backups";
const SHEET = "scripts/db/EXPORT.md#destination";

function readStack(file) {
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not a JSON object");
    return parsed;
  } catch (e) {
    throw new ProviderError(EXIT.ERROR, `Unreadable stack manifest: ${file} (${e.message}). Fix or remove it.`, { file });
  }
}

/** An entry as the manifest holds it, checked: {provider, options, residency}. */
function checkedEntry(raw, file) {
  const where = file ? `Stack manifest ${file}: ` : "";
  const bad = (why) => new ProviderError(EXIT.ERROR, `${where}"${BACKUPS_KEY}" ${why} Nothing was done.`, { ...(file ? { file } : {}), procedure: SHEET });
  const whole = typeof raw === "string" ? { storage: raw } : raw;
  if (!whole || typeof whole !== "object" || Array.isArray(whole)) throw bad('must be a storage\'s name, or an object with a "storage".');
  const { storage, residency = null, ...other } = whole;
  if (Object.keys(other).length) throw bad(`carries ${Object.keys(other).map((k) => `"${k}"`).join(", ")}, which it does not know: only "storage" and "residency".`);
  const entry = typeof storage === "string" ? { provider: storage } : storage;
  if (!entry || typeof entry !== "object" || Array.isArray(entry) || typeof entry.provider !== "string") throw bad('needs a "storage": a storage module\'s name, or an object with its "provider".');
  const { provider, ...options } = entry;
  if (!PROVIDER_NAME.test(provider)) throw bad("names a storage that is not a module's name: lowercase letters, digits and dashes, never a path.");
  const { kept, ignored } = projectOptions("storage", provider, options);
  if (ignored.length) throw bad(`sets ${ignored.map((k) => `"${k}"`).join(", ")} for its storage, which a project's manifest may not set (it arrives with a clone).`);
  if (residency !== null && !(typeof residency === "string" && /^[a-z0-9][a-z0-9-]{0,40}$/.test(residency))) throw bad("has a residency that is not one of a storage's own names.");
  return { provider, options: kept, residency };
}

/**
 * Where the project's backups go, read without changing anything.
 * @returns {{provider: string, options: object, residency: string|null, own: boolean, source: "project"|"default", file: string}}
 *   `own`: the project's own storage (nobody chose another, or the one chosen is the same module
 *   with nothing of its own); `source`: who said so.
 */
export function backupsDestination(projectDir = process.cwd()) {
  const dir = resolvePath(projectDir);
  const file = projectStackFile(dir);
  const raw = readStack(file)[BACKUPS_KEY];
  const project = resolveProvider("storage", { projectDir: dir });
  if (raw === undefined || raw === null) return { provider: project.provider, options: project.options ?? {}, residency: null, own: true, source: "default", file };
  const entry = checkedEntry(raw, file);
  const own = entry.provider === project.provider && Object.keys(entry.options).length === 0 && entry.residency === null;
  return { ...entry, own, source: "project", file };
}

/** Whether a storage module of this name can be opened here. */
const shipped = (provider) => hasModule("storage", provider);

/**
 * Records where the project's backups go, in its stack manifest. Nothing else of the manifest
 * moves. `provider: null`: the entry is removed (the project's own storage again).
 * @returns {{file: string, changed: boolean, backups: object|null}}
 */
export function recordBackupsDestination(projectDir, { provider, options = {}, residency = null } = {}) {
  const dir = resolvePath(projectDir);
  const file = projectStackFile(dir);
  const manifest = readStack(file);
  const before = JSON.stringify(manifest[BACKUPS_KEY] ?? null);
  let value = null;
  if (provider) {
    const entry = checkedEntry({ storage: Object.keys(options).length ? { provider, ...options } : provider, ...(residency ? { residency } : {}) }, null);
    if (!shipped(entry.provider)) throw new ProviderError(EXIT.NOT_CONFIGURED, `This harness ships no storage module named "${entry.provider}": the backups' destination was not recorded.`, { provider: entry.provider, procedure: SHEET });
    value = { storage: Object.keys(entry.options).length ? { provider: entry.provider, ...entry.options } : entry.provider, ...(entry.residency ? { residency: entry.residency } : {}) };
    manifest[BACKUPS_KEY] = value;
  } else {
    delete manifest[BACKUPS_KEY];
  }
  const changed = JSON.stringify(value) !== before;
  if (changed) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  }
  return { file, changed, backups: value };
}

/**
 * The storage the project's backups go to, opened as the storage facade opens one.
 * `entry`: a destination that is not recorded (yet): a blank run, or the call that is about to
 * record it. Everything else goes to openStorage as it is (recettes: credential, fetchImpl).
 * The answer is a storage like any other, with `backups`: {own, source, residency}.
 */
export async function openBackupsStorage({ projectDir = process.cwd(), entry = null, ...rest } = {}) {
  const dir = resolvePath(projectDir);
  let where;
  if (entry) {
    const given = checkedEntry({ storage: entry.options && Object.keys(entry.options).length ? { provider: entry.provider, ...entry.options } : entry.provider, ...(entry.residency ? { residency: entry.residency } : {}) }, null);
    const project = resolveProvider("storage", { projectDir: dir });
    where = { ...given, own: given.provider === project.provider && Object.keys(given.options).length === 0 && given.residency === null, source: "asked" };
  } else {
    where = backupsDestination(dir);
  }
  if (where.own) return { ...(await openStorage({ projectDir: dir, ...rest })), backups: { own: true, source: where.source, residency: null } };
  if (!shipped(where.provider)) {
    await refuseOwn("storage", where.provider);
    throw new ProviderError(EXIT.NOT_CONFIGURED, `This harness ships no storage module named "${where.provider}" (the backups' destination, chosen by: ${where.file ?? "the command"}).`, { provider: where.provider, procedure: SHEET });
  }
  // A module of its own: the project's own storage may be open in the same process, with another
  // account's key. The same file, imported under a query of its own (as own-account.mjs does).
  const { module } = await openModule("storage", where.provider, { instance: "backups" });
  // What this machine says of the same module comes along under the project's choice (an
  // account's address, a preset), as for any capability.
  const machine = resolveProvider("storage", { projectDir: null });
  const base = machine.provider === where.provider ? machine.options ?? {} : {};
  const st = await openStorage({ projectDir: dir, module, options: { ...base, ...where.options }, source: "project", ...rest });
  return { ...st, backups: { own: false, source: where.source, residency: where.residency } };
}
