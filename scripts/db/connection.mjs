// connection.mjs - Where the harness finds a project's connection URL. ONE order, for every
// script (CONNECTION_SOURCES of scripts/db/contract.mjs).
//
// Before the seam, two scripts read the same two files in opposite orders, and a third
// walked up four folders while the first only looked next to where it was launched: when
// .env and .env.local diverged, the same machine reached two different databases depending
// on which script ran.
//
// The order: the process environment, then, in the project's folder, `.env` (the only file
// the schema tool loads) before `.env.local`; then the same two in `apps/web` (where a
// monorepo keeps its application), then in the parent folders up to the repository's root, and
// never above it (a command launched from packages/db finds the repository's; one launched
// outside any repository looks in its own folder only). A neighbouring project's .env, its
// production base included, never answers for this one (3.5.0 beta).
//
// A connection URL is a secret, whole (rule 2): this file returns it to a script that uses
// it in-process, and describes WHERE it came from with a path, never with the value.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ENV } from "./contract.mjs";
import { depotRacine } from "../manifest/locate.mjs";

const FILES = [".env", ".env.local"];

/** Where the person's harness keeps the connection of a database put back from a copy, in the
 *  project's .env and nowhere else (never the hosting): under a name of its own, never
 *  DATABASE_URL, so that the site and every command keep reaching the project's database. The
 *  SQL command reads it when asked (run-sql.mjs --restored). */
export const RESTORED_ENV = "DATABASE_URL_RESTORED";

function readFrom(file, name = ENV.url) {
  if (!existsSync(file)) return null;
  const line = new RegExp(`^\\s*${name}\\s*=\\s*(.+?)\\s*$`, "m").exec(readFileSync(file, "utf8"));
  if (!line) return null;
  const value = line[1].trim().replace(/^["']|["']$/g, "");
  return value || null;
}

/** A connection written into the project's own .env under `name`, the line replaced when it is
 *  there, and .env kept out of git: the way the harness's env helper writes the local file, for a
 *  value that goes nowhere else. Returns nothing of the value. */
export function writeLocalConnection(projectDir, name, url) {
  if (name === ENV.url) throw new Error(`${ENV.url} is written by the facade's delivery, with the hosting: never here`);
  const file = join(resolve(projectDir), ".env");
  const lines = (existsSync(file) ? readFileSync(file, "utf8") : "").split("\n").filter((l) => !new RegExp(`^${name}=`).test(l));
  while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
  lines.push(`${name}=${url}`);
  writeFileSync(file, `${lines.join("\n")}\n`);
  const ignore = join(resolve(projectDir), ".gitignore");
  const kept = existsSync(ignore) ? readFileSync(ignore, "utf8") : "";
  if (!kept.split("\n").some((l) => l.trim() === ".env")) writeFileSync(ignore, `${kept}${kept === "" || kept.endsWith("\n") ? "" : "\n"}.env\n`);
  return { written: name, file: ".env" };
}

/** That line taken out of the project's .env, when it is there: whether it was. */
export function removeLocalConnection(projectDir, name) {
  const file = join(resolve(projectDir), ".env");
  if (!existsSync(file)) return false;
  const lines = readFileSync(file, "utf8").split("\n");
  const kept = lines.filter((l) => !new RegExp(`^${name}=`).test(l));
  if (kept.length === lines.length) return false;
  writeFileSync(file, kept.join("\n"));
  return true;
}

/** The folders searched, in order, from a project folder. */
export function searchedFolders(projectDir) {
  const start = resolve(projectDir);
  const folders = [start, join(start, "apps", "web")];
  const root = depotRacine(start);
  if (root === null) return folders;
  for (let d = start; d !== root; ) {
    const up = dirname(d);
    if (up === d) break;
    folders.push(up);
    d = up;
  }
  return folders;
}

/**
 * @param {{projectDir?: string, env?: object, name?: string}} [where]  name: the variable, the
 *   project's DATABASE_URL unless another is asked (RESTORED_ENV), in the same order
 * @returns {{url: string, source: string} | null}  source: "environment", or the file's path
 */
export function resolveConnection({ projectDir = process.cwd(), env = process.env, name: variable = ENV.url } = {}) {
  if (env[variable]?.trim()) return { url: env[variable].trim(), source: "environment" };
  for (const folder of searchedFolders(projectDir)) {
    for (const name of FILES) {
      const file = join(folder, name);
      const url = readFrom(file, variable);
      if (url) return { url, source: file };
    }
  }
  return null;
}

/** The hosts that name this computer itself, as a connection URL writes them. */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** The host of a connection URL: the one part of it that is not a secret. Never throws. */
export function hostOf(connection) {
  try {
    return new URL(connection).hostname || null;
  } catch {
    return null;
  }
}

/** The host of the connection a project's .env already holds when it is ANOTHER provider's than
 *  this module's (`mod.ownsHost` answers false), else null: a module that cannot say, no .env, no
 *  connection. Only the host leaves this function, never the rest of the URL. setup-db.mjs stops on
 *  it without --replace (26/11/2026). */
export function wiredElsewhere(dir, mod) {
  const file = join(dir, ".env");
  if (!existsSync(file) || typeof mod?.ownsHost !== "function") return null;
  const line = readFileSync(file, "utf8").split(/\r?\n/).find((l) => l.startsWith(`${ENV.url}=`));
  const url = line ? line.slice(ENV.url.length + 1).trim().replace(/^(["'])(.*)\1$/, "$2") : "";
  const host = url ? hostOf(url) : null;
  // This computer is nobody's provider: the address /bootstrap leaves until /add-db
  // (placeholder@localhost), or a database of the workstation, which no site online reads.
  // Replacing it cuts no site from its data, so it is not a database "wired elsewhere" (12/2026:
  // the first /add-db of a new project stopped on the bootstrap's own placeholder).
  if (host && LOOPBACK.has(host.toLowerCase())) return null;
  return host && mod.ownsHost(host) === false ? host : null;
}

/** The user name of a connection URL, never its password: where a provider's host is shared
 *  between databases (a pooler), the user tells them apart. Never throws. */
export function userOf(connection) {
  try {
    const user = new URL(connection).username;
    return user ? decodeURIComponent(user) : null;
  } catch {
    return null;
  }
}
