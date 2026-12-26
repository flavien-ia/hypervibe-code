// write-key.mjs - A project's AI key written where it serves, by the module that made it, in the
// same process (rule 5 of scripts/ai/contract.mjs): the value never leaves this process, never goes
// on a command line, and is never printed.
//
// Two places, as the default provider's key script has always written them (scripts/ai/ai-setup.mjs,
// which this file follows line for line):
//   - a process's key (an agent's): the .env of its own folder ONLY, never pushed (the repository's
//     manifest names the SITE's host, and a push from apps/<agent> put the agent's key over the
//     site's, in production: final review 4.1);
//   - the site's key: the project's .env AND its host, through push-env-vars.mjs, the value on its
//     standard input.
// Each answers a journal (lines without the value), never the value.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { dotenvLine } from "../_env-line.mjs";

const PUSH = join(dirname(fileURLToPath(import.meta.url)), "..", "push-env-vars.mjs");

/** One line of a folder's .env: the line of the same name replaced, the others kept, the value
 *  written as the site's loader reads it back, the .env ignored by git. */
export function writeLocal(dir, name, value) {
  const file = join(dir, ".env");
  const line = dotenvLine(name, value);
  const before = existsSync(file) ? readFileSync(file, "utf8") : "";
  const kept = before.split("\n").filter((l) => {
    const m = l.match(/^([A-Za-z_][A-Za-z0-9_]*)=/);
    return !m || m[1] !== name;
  });
  while (kept.length > 0 && kept[kept.length - 1].trim() === "") kept.pop();
  kept.push(line);
  writeFileSync(file, `${kept.join("\n")}\n`);
  const journal = ["[env] Updated .env (1 var)"];
  const ignore = join(dir, ".gitignore");
  const gi = existsSync(ignore) ? readFileSync(ignore, "utf8") : "";
  if (!gi.split("\n").some((l) => l.trim() === ".env")) {
    writeFileSync(ignore, `${gi}${gi.length === 0 || gi.endsWith("\n") ? "" : "\n"}.env\n`);
    journal.push("[env] Added .env to .gitignore");
  }
  return { ok: true, journal };
}

/** The site's key: the project's .env and its host, by the harness's one push. */
export function pushToSite(dir, name, value) {
  const r = spawnSync(process.execPath, [PUSH, "--stdin"], { encoding: "utf8", cwd: dir, input: `${name}=${value}\n`, windowsHide: true });
  const journal = String(r.stdout ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.includes(value));
  return { ok: r.status === 0, journal };
}
