// A vault that lives in a folder, for the recettes only.
//
// It exists so the conformance suite of the vault contract can run anywhere,
// with no account and no network, and so the contract is exercised by
// something that is NOT the provider it was drawn from. It is laid out like a
// real module (scripts/<capability>/providers/<provider>/index.mjs) under a
// fixture root, and is never resolved outside a recette.
//
// State: $HYPERVIBE_VAULT_MEMORY_DIR/items.json and a `state` file holding
// "unlocked" | "locked" | "expired".

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ITEM_NAME = /^[A-Za-z0-9_]+$/;

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

function dir() {
  const d = process.env.HYPERVIBE_VAULT_MEMORY_DIR;
  if (!d) throw fail(1, "HYPERVIBE_VAULT_MEMORY_DIR is not set");
  return d;
}

function state() {
  const file = join(dir(), "state");
  return existsSync(file) ? readFileSync(file, "utf8").trim() : "locked";
}

function load() {
  const file = join(dir(), "items.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
}

function save(items) {
  writeFileSync(join(dir(), "items.json"), JSON.stringify(items, null, 1));
}

function readable() {
  const s = state();
  if (s === "locked") throw fail(2, "Vault locked. Run unlock.");
  if (s === "expired") throw fail(3, "Session expired. Run unlock.");
}

export const meta = {
  capability: "vault",
  provider: "memory",
  displayName: "Memory vault (recettes only)",
  notApplicable: ["inventory", "quotas", "snapshot", "remove"],
};

export function sessionStatus() {
  return state();
}

/** The facade's `sweep` (decision 20): a session in memory ends with the recette. */
export function sweep() {
  return { action: "none" };
}

export function getSecret(item, field = "value") {
  if (!ITEM_NAME.test(item)) throw fail(1, `Invalid item name: ${item}`);
  readable();
  const found = load().filter((i) => i.name === item);
  if (!found.length) throw fail(4, `Item '${item}' not found in vault`);
  const match = found[0].fields.find((f) => f.name === field);
  if (!match) throw fail(5, `Field '${field}' not found on '${item}'`);
  return match.value;
}

export function putItem(item, fields, { service, folder = "Global" } = {}) {
  if (!ITEM_NAME.test(item)) throw fail(1, `Invalid item name: ${item}`);
  readable();
  const items = load();
  const existing = items.find((i) => i.name === item);
  const merged = new Map((existing?.fields ?? []).map((f) => [f.name, f]));
  for (const f of fields) merged.set(f.name, { name: f.name, value: f.value, type: f.type === "text" ? "text" : "secret" });
  if (existing) {
    existing.fields = [...merged.values()];
    if (service) existing.service = service;
  } else {
    items.push({ name: item, folder, service: service ?? null, fields: [...merged.values()] });
  }
  save(items);
  return existing ? "updated" : "created";
}

export function deleteSecret(item) {
  if (!ITEM_NAME.test(item)) throw fail(1, `Invalid item name: ${item}`);
  readable();
  const items = load();
  const matches = items.filter((i) => i.name === item);
  if (!matches.length) throw fail(4, `Item '${item}' not found`);
  if (matches.length > 1) throw fail(1, `Ambiguous: ${matches.length} items named '${item}'`);
  save(items.filter((i) => i.name !== item));
}

/** The inventory, without any value (contract: listItems, amended on 29/11/2026). */
export function listItems() {
  readable();
  return load()
    .map((i) => ({ name: i.name, folder: i.folder ?? null, service: i.service ?? null, fields: i.fields.map((f) => ({ name: f.name, secret: f.type !== "text" })), updated: null }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function ensureCli() {
  return "OK";
}

export async function interactiveLogin() {
  writeFileSync(join(dir(), "state"), "unlocked");
}

export async function interactiveUnlock() {
  writeFileSync(join(dir(), "state"), "unlocked");
}

export function requirements() {
  return { clis: [], secrets: [] };
}

export function status() {
  return { signedIn: state() === "unlocked", account: "recette" };
}

export function rules() {
  return [];
}

export function subprocessor() {
  return null;
}
