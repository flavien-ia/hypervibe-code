// stack/settled.mjs - Nothing is created for a project that visibly lives on another stack.
//
// A project whose own `.hypervibe/stack.json` names nothing follows the machine's stack
// (resolve.mjs). After the machine changed stack, a project nobody pinned followed it without a
// word: its site stayed at its host, while a new database, bucket or scheduled task would have been
// created at the new stack's providers, and the project cut in two (decision of the author,
// 22/12/2026). So each facade asks here before a verb that CREATES something, and only then:
// reading, saving, removing, `use` and `pin` never come through this file, whatever the project.
//
// The project is settled, and nothing is said, when:
//   - its manifest (or the environment) names its host, or the capability asked, or its stack:
//     somebody chose, a deliberate mix of providers included;
//   - nothing in it says where its site is (a new project), or what says it is the host resolved.
// Otherwise the command stops before anything is created, and says what to ask the person and how
// to write the answer in the project (preset.mjs pin --as).
//
// What says where the site is: the resource manifest first (the harness wrote it), else the link a
// host's own tool left in the folder, or, asked from the root of a monorepo, in one of its sites'
// (apps/<site>). A former link beside a manifest that is up to date is no
// trace: a project moved to another host keeps the old folder for years.
//
// An organisation's harness never stops here: its stack is no person's choice to move, and its
// administrator names the project's stack in front of the command (scripts/project-stack.mjs).

import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { depotRacine } from "../manifest/locate.mjs";
import { EXIT, ProviderError } from "./contract.mjs";
import { everyModule } from "./modules.mjs";
import { PRESETS } from "./preset.mjs";
import { namedStack, resolveProvider } from "./resolve.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..");

/** The verbs of each facade that create something for a project, at a provider. */
export const CREATES = Object.freeze({
  host: Object.freeze(["create", "connect", "deploy"]),
  db: Object.freeze(["create", "backup-target", "export-setup"]),
  storage: Object.freeze(["create"]),
  clock: Object.freeze(["register", "put-secret"]),
  ai: Object.freeze(["create-key"]),
  email: Object.freeze(["add-domain", "project-key"]),
  dns: Object.freeze(["create-zone", "put"]),
});

const chosen = (r) => r?.source === "project" || r?.source === "env";

/** The folders of a monorepo's sites, where a host's tool links each of them: apps/<site>. */
function siteFolders(dir) {
  try {
    return readdirSync(join(dir, "apps"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(dir, "apps", e.name));
  } catch {
    return [];
  }
}

/** Where the project's site is, by what the project itself carries: {from, sites: [{provider,
 *  displayName}]}, or null when nothing says it. Files only, no key and no network. */
export async function traceOfHost(projectDir) {
  const { mainCheckoutOf, manifestApp } = await import("../host/host.mjs");
  const modules = [];
  for (const { provider, module } of await everyModule("host")) modules.push({ provider, displayName: module.meta?.displayName ?? provider, module, projectDir });
  const said = (list) => list.map(({ provider, displayName }) => ({ provider, displayName }));
  const recorded = modules.filter((m) => manifestApp(m).app);
  if (recorded.length) return { from: "manifest", sites: said(recorded) };
  const folders = [...new Set([projectDir, depotRacine(projectDir), mainCheckoutOf(projectDir)].filter(Boolean).map((d) => resolvePath(d)))];
  // From a site's own folder only its link counts: its neighbour's says nothing of it.
  const root = resolvePath(depotRacine(projectDir) ?? projectDir);
  if (resolvePath(projectDir) === root) for (const d of new Set(folders.flatMap(siteFolders))) folders.push(d);
  const linked = modules.filter((m) => typeof m.module.localLink === "function" && folders.some((d) => m.module.localLink(d)));
  return linked.length ? { from: "local link", sites: said(linked) } : null;
}

/**
 * Stops a creation in a project that visibly lives on another stack than the one it would resolve
 * to. Returns when there is nothing to say. `organisation`: recettes only.
 * @throws {ProviderError} 1, reason "stack-unsettled", with `lives`, `resolved` and `stacks`
 */
export async function refuseStray({ capability, projectDir = process.cwd(), organisation = existsSync(join(SCRIPTS, "org-stack.mjs")) }) {
  if (organisation) return;
  const dir = resolvePath(projectDir);
  let host;
  try {
    if (namedStack({ projectDir: dir })) return;
    host = resolveProvider("host", { projectDir: dir });
    if (chosen(host) || chosen(resolveProvider(capability, { projectDir: dir }))) return;
  } catch {
    // What cannot be resolved is refused by the facade itself, with its own words.
    return;
  }
  const trace = await traceOfHost(dir);
  if (!trace || trace.sites.some((s) => s.provider === host.provider)) return;

  const hostOf = (preset) => (typeof preset.modules.host === "string" ? preset.modules.host : preset.modules.host?.provider);
  const stacks = Object.entries(PRESETS).map(([id, p]) => ({ id, label: p.label, host: hostOf(p) }));
  const lives = trace.sites.map((s) => s.displayName).join(", ");
  const pin = `node "${join(HERE, "preset.mjs")}" pin --project-dir "${dir}" --as <stack>`;
  const likely = stacks.filter((s) => trace.sites.some((t) => t.provider === s.host)).map((s) => s.id);
  throw new ProviderError(
    EXIT.ERROR,
    `This project's site is at ${lives} (${trace.from === "manifest" ? "its resource manifest says so" : "a link in its folder says so"}), but the project names no stack of its own, so this would have been created on the stack of this machine, whose host is another one (${host.provider}). Nothing was created. ` +
      `Ask the person which stack this project lives on (${stacks.map((s) => `${s.id}: ${s.label}`).join("; ")}${likely.length ? `; its site points to ${likely.join(" or ")}` : ""}), never answer for them, then write their answer in the project and run the same command again: ${pin}. ` +
      `A project that mixes providers on purpose names each one instead, with the \`use <provider>\` of its facade.`,
    { reason: "stack-unsettled", lives: trace.sites.map((s) => s.provider), resolved: host.provider, stacks: stacks.map((s) => s.id), likely, pin },
  );
}

/** The same, at a facade's door: only for a verb that creates. */
export async function settledFor(capability, verb, projectDir) {
  if ((CREATES[capability] ?? []).includes(verb)) await refuseStray({ capability, projectDir });
}
