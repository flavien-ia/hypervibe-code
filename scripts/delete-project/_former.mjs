// _former.mjs - what a project's manifest still declares at a provider it no longer uses.
//
// A project that moved (its site, its database or its storage to another provider, then perhaps
// back) keeps in .hypervibe/resources.json the entries its former stack wrote. The inventory opens
// one module per capability, the one the project uses now: those entries came out "unverified"
// and the execution never touched them (report, 29/11/2026, after a round trip
// between two stacks). Each one is read here with the module of ITS OWN provider, by its
// identifier, and said present or gone. Nothing is deleted here: the execution destroys what the
// person agreed to, with the same module, under the same answers about backups as the project's
// own database and storage. No provider is named in this file: each module says which kinds of
// entry it wrote (meta.manifest.kinds), and a generic entry carries its provider in its fields.

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT } from "../stack/contract.mjs";
import { everyModule } from "../stack/modules.mjs";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..");
export const FORMER_CAPABILITIES = ["host", "db", "storage"];
/** The kind each facade writes for itself, the provider in its fields. */
const GENERIC = { host: "host-app", db: "db-database", storage: "storage-bucket" };

/** The modules this machine can open for one capability: { provider, module }. */
export async function shippedModules(capability, root = SCRIPTS) {
  return (await everyModule(capability, { scriptsRoot: root })).map(({ provider, module }) => ({ provider, module }));
}

/** Which capability and which provider wrote a manifest entry, or null when nothing says. */
export function ownerOf(entry, shipped) {
  for (const cap of FORMER_CAPABILITIES) {
    if (entry.kind === GENERIC[cap]) {
      const provider = entry.provider ?? entry.fields?.provider ?? null;
      return provider ? { capability: cap, provider } : null;
    }
    const hit = (shipped[cap] ?? []).find((m) => (m.module.meta.manifest?.kinds ?? []).includes(entry.kind));
    if (hit) return { capability: cap, provider: hit.provider };
  }
  return null;
}

const keyError = (e) =>
  e?.code === 2 || e?.code === 3
    ? "the vault is closed: open it (_ensure-vault), then run the inventory again"
    : e?.code === 7
      ? `the key of this provider is not on this machine (${String(e.message ?? "").slice(0, 160)})`
      : `${e?.message ?? e}${e?.procedure ? ` (procedure: ${e.procedure})` : ""}`.slice(0, 300);

/** The pointer a site entry carries: its identifier and its space. */
function sitePointer(entry, mod) {
  if (entry.kind === GENERIC.host) return { id: entry.id ?? entry.fields?.id ?? null, scope: entry.scope ?? entry.fields?.scope ?? null };
  return mod.meta.manifest?.appOf?.(entry) ?? null;
}

/**
 * Reads, with the module of its own provider, each entry the inventory could not verify.
 * `entries`: the manifest's entries left "unverified". `active`: the provider each capability uses
 * now ({ host, db, storage }), whose entries are not this file's. `open`: the facades
 * ({ openHost, openDb, openStorage, storageInventory }), injected so that a recette drives them.
 * Returns { found, groups: [{ capability, provider, displayName, items, error? }] }, each item
 * { kind, id, name, scope?, residency?, status: "present" | "missing" | "unverified", why? }.
 */
export async function findFormerStack({ entries, active = {}, projectDir, project, open, shipped }) {
  const mods = shipped ?? Object.fromEntries(await Promise.all(FORMER_CAPABILITIES.map(async (c) => [c, await shippedModules(c)])));
  const groups = new Map();
  for (const entry of entries) {
    const owner = ownerOf(entry, mods);
    if (!owner || owner.provider === active[owner.capability]) continue;
    const mod = (mods[owner.capability] ?? []).find((m) => m.provider === owner.provider)?.module;
    if (!mod) continue;
    const key = `${owner.capability}:${owner.provider}`;
    if (!groups.has(key)) groups.set(key, { capability: owner.capability, provider: owner.provider, displayName: mod.meta.displayName ?? owner.provider, module: mod, entries: [] });
    groups.get(key).entries.push(entry);
  }
  const out = [];
  for (const g of groups.values()) {
    const group = { capability: g.capability, provider: g.provider, displayName: g.displayName, items: [] };
    try {
      if (g.capability === "host") {
        const st = await open.openHost({ projectDir, module: g.module, source: "former" });
        for (const e of g.entries) {
          const pointer = sitePointer(e, g.module);
          if (!pointer?.id) {
            group.items.push({ kind: e.kind, id: null, name: e.name ?? null, status: "unverified", why: "the entry carries no identifier" });
            continue;
          }
          try {
            const app = await st.module.findApp({ id: pointer.id, scope: pointer.scope ?? null });
            group.items.push({ kind: e.kind, id: app.id, name: app.name ?? e.name ?? null, scope: app.scope ?? pointer.scope ?? null, status: "present" });
          } catch (err) {
            if (err?.code === EXIT.NOT_FOUND) group.items.push({ kind: e.kind, id: pointer.id, name: e.name ?? null, status: "missing" });
            else group.items.push({ kind: e.kind, id: pointer.id, name: e.name ?? null, status: "unverified", why: keyError(err) });
          }
        }
      } else if (g.capability === "db") {
        const db = await open.openDb({ projectDir, module: g.module, source: "former" });
        const { databases } = await db.module.listDatabases();
        for (const e of g.entries) {
          const d = databases.find((x) => (e.id && x.id === e.id) || (!e.id && e.name && x.name === e.name));
          const residency = g.module.meta.manifest?.residencyOf?.(e) ?? e.fields?.residency ?? null;
          group.items.push(d
            ? { kind: e.kind, id: d.id, name: d.name, ...(d.residency ?? residency ? { residency: d.residency ?? residency } : {}), status: "present" }
            : { kind: e.kind, id: e.id ?? null, name: e.name ?? null, status: "missing" });
        }
      } else {
        const st = await open.openStorage({ projectDir, module: g.module, source: "former" });
        const inv = await open.storageInventory(st, { project, useEnv: false, count: false });
        for (const e of g.entries) {
          const b = (inv.buckets ?? []).find((x) => x.name === e.name);
          if (b) group.items.push({ kind: e.kind, id: null, name: b.name, residency: b.residency ?? null, status: "present" });
          else if ((inv.missing ?? []).some((m) => m.name === e.name)) group.items.push({ kind: e.kind, id: null, name: e.name, status: "missing" });
          else group.items.push({ kind: e.kind, id: null, name: e.name ?? null, status: "unverified", why: "not in the provider's answer" });
        }
      }
    } catch (err) {
      group.error = keyError(err);
      for (const e of g.entries) group.items.push({ kind: e.kind, id: e.id ?? null, name: e.name ?? null, status: "unverified", why: group.error });
    }
    out.push(group);
  }
  return { found: out.some((g) => g.items.some((i) => i.status === "present")), groups: out };
}

/**
 * Destroys what findFormerStack found present, with the module of its own provider. `backups`:
 * { db, storage }, each true (copied) or "refused" (the person said no copy), or null (not
 * answered: that capability's items are not touched). `open`: the facades, plus storageDestroy.
 */
export async function destroyFormerStack(section, { projectDir, backups = {}, open, shipped }) {
  const mods = shipped ?? Object.fromEntries(await Promise.all(FORMER_CAPABILITIES.map(async (c) => [c, await shippedModules(c)])));
  const results = [];
  for (const g of section?.groups ?? []) {
    const present = g.items.filter((i) => i.status === "present");
    if (!present.length) continue;
    const mod = (mods[g.capability] ?? []).find((m) => m.provider === g.provider)?.module;
    const said = (i, status, extra = {}) => results.push({ capability: g.capability, provider: g.provider, name: i.name, id: i.id ?? null, status, ...extra });
    if (!mod) {
      for (const i of present) said(i, "failed", { error: `this harness no longer ships the module "${g.provider}"` });
      continue;
    }
    const answer = g.capability === "host" ? true : backups[g.capability];
    if (answer !== true && answer !== "refused") {
      const flag = g.capability === "db" ? "--db-backup" : "--storage-backup";
      for (const i of present) said(i, "failed", { error: `${flag} yes|refused is required: it is destroyed with everything it holds` });
      continue;
    }
    try {
      if (g.capability === "host") {
        const st = await open.openHost({ projectDir, module: mod, source: "former" });
        for (const i of present) {
          try {
            const r = await st.module.destroyApp({ id: i.id, name: i.name, scope: i.scope ?? null }, { confirm: i.name });
            said(i, r.absent ? "absent" : "deleted", { verified: r.absent ? true : r.verified });
          } catch (e) {
            said(i, "failed", { error: keyError(e) });
          }
        }
      } else if (g.capability === "db") {
        const db = await open.openDb({ projectDir, module: mod, source: "former" });
        for (const i of present) {
          try {
            const r = await db.module.destroyDatabase({ id: i.id, name: i.name, ...(i.residency ? { residency: i.residency } : {}) }, { confirm: i.name, backedUp: answer, withBackups: true });
            said(i, r?.absent ? "absent" : "deleted", { verified: r?.verified ?? null });
          } catch (e) {
            said(i, "failed", { error: keyError(e) });
          }
        }
      } else {
        const st = await open.openStorage({ projectDir, module: mod, source: "former" });
        for (const i of present) {
          try {
            const r = await open.storageDestroy(st, { name: i.name, residency: i.residency ?? null }, { confirm: i.name, backedUp: answer });
            said(i, "deleted", { objectsDeleted: r.objectsDeleted ?? null });
          } catch (e) {
            said(i, "failed", { error: keyError(e) });
          }
        }
      }
    } catch (e) {
      for (const i of present) said(i, "failed", { error: keyError(e) });
    }
  }
  if (!results.length) return { status: "skipped", reason: "nothing of a former stack is present" };
  const failed = results.filter((r) => r.status === "failed").length;
  return { status: failed === results.length ? "failed" : failed ? "partial" : "deleted", results };
}
