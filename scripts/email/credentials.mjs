// credentials.mjs - Where THIS harness keeps the key an email module manages with.
//
// One file per harness, the only part of the email capability that differs between them: the
// module says WHAT it needs (meta.secret: a vault item and its field, the environment names of the
// same value), the harness says WHERE it lives.
//
// Here (the person's harness): the ACCOUNT's key, in the vault. It makes the projects' keys
// (decision D1) and reads the account; a project's own key lives in the project's environment and
// is read there by the project's code, never here. A closed vault is an answer of its own (codes 2
// and 3), never "no key" (rule 4 of scripts/email/contract.mjs: S32). Only a key the vault does not
// hold (4) is looked for in the environment, for an installation that predates the vault.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, ProviderError } from "../stack/contract.mjs";
import { getSecret } from "../vault/vault.mjs";
import { dotenvLine } from "../_env-line.mjs";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Where this harness keeps it, for the recette that checks each harness on its own terms. */
export const KEPT_IN = "vault";

/** Whether this harness may make a project's key (decision D1): the account's key is here. */
export const MAKES_PROJECT_KEYS = true;

/** @param {{item: string, field?: string, fields?: Record<string, string>, env?: string[], label: string}} secret
 *    `fields` (26/11/2026, the sender whose account's key is the stack's own, a pair kept under one
 *    vault item as storage/credentials.mjs reads it): each field read in the vault, the vault alone
 *    (a pair has no variable of an installation that predates the vault)
 *  @param {{readVault?: (item: string, field: string) => string, env?: Record<string, string|undefined>}} [where]
 *         recettes only
 *  @returns {(() => string|Record<string, string>) & {reset: () => void}} the account's key, read
 *    once, when a verb needs it: a string for one field, an object keyed like `fields` for a pair */
export function managementCredential(secret, { readVault = getSecret, env = process.env } = {}) {
  let value = null;
  const readOne = (field, envNames) => {
    try {
      const v = String(readVault(secret.item, field) ?? "").trim();
      if (v) return v;
    } catch (e) {
      if (e.code === EXIT.LOCKED || e.code === EXIT.EXPIRED) {
        throw new ProviderError(e.code, `The vault is closed: ${secret.label} cannot be read. Open the vault, then retry.`);
      }
      if (e.code !== EXIT.NOT_FOUND && e.code !== EXIT.FIELD_NOT_FOUND) throw e;
    }
    for (const name of envNames ?? []) {
      if (env[name]?.trim()) return env[name].trim();
    }
    throw new ProviderError(EXIT.NOT_CONFIGURED, `${secret.label} is not in the vault (item ${secret.item}, field ${field}): /start-hypervibe-code sets it up.`);
  };
  const read = () =>
    secret.fields && typeof secret.fields === "object"
      ? Object.fromEntries(Object.entries(secret.fields).map(([k, field]) => [k, readOne(field, [])]))
      : readOne(secret.field, secret.env);
  const credential = () => {
    value ??= read();
    return value;
  };
  credential.reset = () => {
    value = null;
  };
  return credential;
}

/** Where a project's own key goes here (decision D1): the project's environment, its local .env
 *  and its site's host, through push-env-vars.mjs, the value on its standard input (never an
 *  argument, never printed). `push`: recettes only. Where it went is said as push-env-vars says it:
 *  the local .env alone when no site is recorded nor linked for the folder, or when the host keeps
 *  no such environment (`hostSkipped` then says why). Answering "host" for a key the site does not
 *  hold would let the person deploy a site that cannot send (a real trial, 20/10/2026).
 *  A key of several variables (A1 of the email contract, 22/11/2026: `values`) is filed in the same
 *  single push, every line together, and put back together.
 *  @param {{webDir: string, name?: string, value?: string, values?: Record<string, string>}} what
 *  @returns {Promise<{filed: string[], variable: string, variables: string[], hostSkipped?: string}>} */
export async function fileProjectKey({ webDir, name: one, value, values }, { push = pushEnvVars } = {}) {
  const pairs = values && typeof values === "object" ? Object.entries(values) : [[one, value]];
  const name = pairs.map(([n]) => n).join(", ");
  const line = pairs.map(([n, v]) => dotenvLine(n, v)).join("\n");
  // push-env-vars writes the local .env before the host: when the host then refuses, the .env would
  // keep the new key, which the facade revokes at once, in place of the one that still works. The
  // .env is put back as it was, and the error says so (final review, 20/10/2026).
  const envFile = join(webDir, ".env");
  const before = existsSync(envFile) ? readFileSync(envFile) : null;
  const r = push(webDir, `${line}\n`);
  if (r.status !== 0) {
    let restored = true;
    try {
      if (before === null) rmSync(envFile, { force: true });
      else writeFileSync(envFile, before);
    } catch {
      restored = false;
    }
    throw new ProviderError(EXIT.ERROR, `${name} could not be filed in the project's environment (push-env-vars: ${String(r.stderr || r.stdout || "").trim().split("\n").pop()?.slice(0, 200) ?? `exit ${r.status}`}). ${restored ? "The local .env was put back as it was." : `The local .env could not be put back: its ${name} line may hold the new key, revoked with it; put the previous value back by hand.`}`);
  }
  const said = String(r.stdout ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  const localOnly = said.some((l) => /local \.env only/.test(l));
  const variables = pairs.map(([n]) => n);
  if (!localOnly) return { filed: [".env", "host"], variable: name, variables };
  return { filed: [".env"], variable: name, variables, hostSkipped: said.find((l) => l.startsWith("[host]")) ?? said.at(-1) };
}

function pushEnvVars(webDir, input) {
  return spawnSync(process.execPath, [join(SCRIPTS, "push-env-vars.mjs"), "--stdin"], { cwd: webDir, input, encoding: "utf8", windowsHide: true });
}
