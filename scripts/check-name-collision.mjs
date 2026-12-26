#!/usr/bin/env node
// check-name-collision.mjs - /bootstrap name guard.
//
// Before creating a project, verify the proposed name does not TOKEN-collide
// with an existing project on this account. A collision is exactly what forces
// /delete-project to fall back on its (imperfect) ownership heuristic later:
// deleting "bistro" would otherwise sweep up everything of "bistro-chic". We
// catch it at creation, where it is cheap to fix, and propose token-disjoint
// alternatives when the name can be auto-disambiguated.
//
// Existing names come from the same four sources as the /delete-project
// ownership pass, so the two skills agree on what "collides" means, and a fifth:
//   1. the projects the account's clock carries jobs for (scheduled routes, backups,
//      reminders), through the clock facade, whichever provider wakes them,
//   2. sibling folders of the parent dir (where the project will be created),
//   3. the databases of the account (the database facade, whichever provider keeps them),
//   4. the sites of the account at its host, every space, every page (the host facade),
//   5. the repositories of the account signed in to the forge, every page (the forge facade):
//      the creation of the repository would otherwise fail after the whole scaffold.
// Every source is fault-tolerant: a missing key or an absent CLI just drops
// that source (reported in `sources`), it never aborts the guard.
//
// Usage:
//   node check-name-collision.mjs --name <kebab> [--parent-dir <path>]
//
// Output: a single JSON object on stdout. A collision is NOT an error (exit 0):
// the caller decides what to do. Exit 1 only on a usage error (missing/invalid
// --name).
//
//   {
//     "proposed": "bistro",
//     "normalized": "bistro",
//     "status": "ok" | "exact" | "subset" | "superset" | "both",
//     "collisions": [ { "name": "bistro-chic", "relation": "proposed-is-subset-of" } ],
//     "suggestions": ["bistro-app", "bistro-web"],
//     "existingCount": 42,
//     "sources": { "clock": true, "siblings": true, "db": true, "host": false, "forge": true },
//     "notes": [ ... ]
//   }
//
// Relations (from the proposed name's point of view):
//   exact                  -> a project with this exact name already exists.
//   proposed-is-subset-of  -> the name is a token inside a LONGER existing name
//                             (deleting it later is the dangerous direction ->
//                             auto-fixable by lengthening, suggestions given).
//   proposed-is-superset-of-> the name CONTAINS a shorter existing name as a
//                             token (cannot be auto-disambiguated by affixing;
//                             suggestions may be empty -> the caller warns).

import { readdirSync } from "node:fs";
import { tokenMatches, normalizeName } from "./_match.mjs";
import { EXIT } from "./stack/contract.mjs";
import { openClock } from "./clock/clock.mjs";
import { openDb } from "./db/db.mjs";
import { openHost } from "./host/host.mjs";
import { openForge } from "./forge/forge.mjs";

// ─── args ──────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
function arg(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
}
const NAME = arg("--name");
const PARENT_DIR = arg("--parent-dir") || process.cwd();
if (!NAME) {
  console.error("Usage: node check-name-collision.mjs --name <kebab> [--parent-dir <path>]");
  process.exit(1);
}
// Same kebab constraint as bootstrap-init.mjs (2-50 chars), so a name that
// passes the guard is guaranteed creatable.
if (!/^[a-z0-9][a-z0-9-]{0,48}[a-z0-9]$/.test(NAME)) {
  console.error(`--name must be kebab-case (lowercase a-z, 0-9, -), 2-50 chars. Got: ${NAME}`);
  process.exit(1);
}
const P = normalizeName(NAME);

// ─── sources ─────────────────────────────────────────────────────────────
// The projects the account's clock carries jobs for, through the clock facade
// (scripts/clock/clock.mjs): whichever provider wakes them, and never the clock's own files read
// by hand. A machine with no clock set up has nothing to clash with there: the source is simply
// off, as before. A clock that is there but could not be read says so: a guard that cannot see
// is worse than no guard.
async function fromClock(opened) {
  const closed = (e) => e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED;
  const why = (e) => (closed(e) ? "vault closed" : String(e?.message || e).slice(0, 200));
  if (opened.error) return { names: [], ok: false, why: why(opened.error) };
  try {
    const jobs = await opened.value.module.jobs({});
    return { names: [...new Set(jobs.map((j) => j.project).filter(Boolean))], ok: true };
  } catch (e) {
    if (e?.code === EXIT.NOT_CONFIGURED) return { names: [], ok: false };
    return { names: [], ok: false, why: why(e) };
  }
}

function fromSiblings() {
  try {
    const names = [];
    for (const e of readdirSync(PARENT_DIR, { withFileTypes: true })) {
      if (names.length >= 500) break;
      if (e.isDirectory() && !e.name.startsWith(".")) names.push(e.name);
    }
    return { names, ok: true };
  } catch {
    return { names: [], ok: false };
  }
}

// The databases of the account, through the database facade (scripts/db/db.mjs): whichever
// provider keeps them. A provider's key can see several parts of an account (organisations):
// when the one that was read could not be decided, the list says `partial`, and this guard
// then says that a clash elsewhere cannot be seen. A guard that cannot see is worse than no
// guard. The database is OPENED before anything runs in parallel (see the orchestration):
// reading the vault stops the whole process, and must not land in the middle of requests.
async function fromDatabases(opened) {
  if (opened.error) return { names: [], ok: false, why: opened.error.code === 2 || opened.error.code === 3 ? "vault closed" : "key absent" };
  try {
    const listed = await opened.value.module.listDatabases();
    const note = listed.partial
      ? `The databases were read without knowing which part of the account holds the projects, so a clash elsewhere cannot be seen. ${listed.organisation ?? ""} Settle it once: node scripts/db/db.mjs scope, then scope --set <id> (or run /start-hypervibe-code again).`
      : null;
    return { names: listed.databases.map((d) => d.name).filter(Boolean), ok: true, note };
  } catch {
    return { names: [], ok: false, why: "list failed" };
  }
}

// Every site of every space, all pages: the same listing as /delete-project (the host facade), so
// that both skills see the same names. Reading the host tool's own list here saw its current space
// only, and its first page only (20 sites). A listing that fails says so, never "no site".
async function fromHost(opened) {
  if (opened.error) return { names: [], ok: false, why: String(opened.error?.message || opened.error).slice(0, 200) };
  try {
    const sites = await opened.value.module.listApps();
    return { names: sites.map((s) => s.name), ok: true, label: opened.value.displayName };
  } catch (e) {
    return { names: [], ok: false, why: String(e?.message || e).slice(0, 200), label: opened.value.displayName };
  }
}

// The repositories of the account signed in to the forge, every page (the forge facade): the
// account /bootstrap creates the repository in. A repository of that name made the creation fail
// after the whole scaffold, in a script that does not start over (lot 7, defect 19).
async function fromForge(opened) {
  if (opened.error) return { names: [], ok: false, why: String(opened.error?.message || opened.error).slice(0, 200) };
  const label = opened.value.displayName;
  try {
    const me = (await opened.value.module.signedInAccount()).login;
    if (!me) return { names: [], ok: false, why: "this machine is not signed in", label };
    const repos = await opened.value.module.listRepositories(me);
    return { names: repos.map((r) => r.repo.split("/").pop()), ok: true, label };
  } catch (e) {
    return { names: [], ok: false, why: String(e?.message || e).slice(0, 200), label };
  }
}

// ─── suggestion generator ──────────────────────────────────────────────────
const AFFIXES = ["app", "web", "site", "hq", "studio", "pro", "io", "hub", "2", "3", "4"];

function isKebabLen(s) {
  return /^[a-z0-9][a-z0-9-]{0,48}[a-z0-9]$/.test(s);
}

// A candidate is a SAFE suggestion when its own future deletion cannot sweep a
// sibling, i.e. it is not a token-SUBSET of any existing name (the dangerous
// direction) and not an exact dupe. Being a token-SUPERSET of an existing name
// is allowed: that is the natural disambiguation for an exact clash
// ("cool-trattoria" -> "cool-trattoria-2"), and the /delete-project ownership
// pass already protects the longer name against the shorter one.
function isSafeSuggestion(cand, existing) {
  const c = normalizeName(cand);
  for (const e of existing) {
    if (!e) continue;
    if (c === e) return false;
    if (tokenMatches(c, e)) return false; // c is a subset of e -> dangerous
  }
  return true;
}

// Only meaningful for `exact` and `subset`. For `superset`/`both` the proposed
// name CONTAINS a shorter existing name as a token, which no affix can remove,
// so we return [] and let the caller warn + ask for a different name.
function buildSuggestions(existing) {
  const out = [];
  const seen = new Set();
  for (const affix of AFFIXES) {
    for (const cand of [`${P}-${affix}`, `${affix}-${P}`]) {
      if (seen.has(cand) || !isKebabLen(cand)) continue;
      seen.add(cand);
      if (isSafeSuggestion(cand, existing)) out.push(cand);
      if (out.length >= 3) return out;
    }
  }
  return out;
}

// ─── orchestration ─────────────────────────────────────────────────────────
const siblings = fromSiblings();
// Every synchronous read FIRST (the vault, for the keys of the three facades), then the requests.
const opened = await openDb({ projectDir: PARENT_DIR, eager: true }).then((value) => ({ value }), (error) => ({ error }));
const openedHost = await openHost({ projectDir: PARENT_DIR, eager: true }).then((value) => ({ value }), (error) => ({ error }));
// The clock the project about to be created will take (the one that goes with its site when
// nobody chose one), not the one this folder would read today.
const openedClock = await openClock({ projectDir: PARENT_DIR, eager: true, ofNewProject: true }).then((value) => ({ value }), (error) => ({ error }));
const openedForge = await openForge({ projectDir: PARENT_DIR }).then((value) => ({ value }), (error) => ({ error }));
const [hostSites, databases, registry, repositories] = await Promise.all([fromHost(openedHost), fromDatabases(opened), fromClock(openedClock), fromForge(openedForge)]);

const sources = { clock: registry.ok, siblings: siblings.ok, db: databases.ok, host: hostSites.ok, forge: repositories.ok };
const notes = [];
if (!registry.ok && registry.why) notes.push(`The scheduled tasks of the account's clock could not be read (${registry.why}): a clash that only exists among them cannot be seen.`);
if (!databases.ok) notes.push(`Database list unavailable (${databases.why}): a name clash that only exists among the databases cannot be seen.`);
if (databases.note) notes.push(databases.note);
if (!hostSites.ok) notes.push(`The site list of the host${hostSites.label ? ` (${hostSites.label})` : ""} is unavailable (${hostSites.why}): a clash that only exists among the sites cannot be seen.`);
if (!repositories.ok) notes.push(`The repositories at the forge${repositories.label ? ` (${repositories.label})` : ""} could not be read (${repositories.why}): a repository of the same name would stop the creation after the scaffold.`);

// Dedup the existing names (normalized).
const existing = [...new Set(
  [...registry.names, ...siblings.names, ...databases.names, ...hostSites.names, ...repositories.names].map(normalizeName).filter(Boolean),
)];

// Classify every collision from the proposed name's point of view.
const collisions = [];
let hasExact = false, hasSubset = false, hasSuperset = false;
for (const e of existing) {
  if (e === P) {
    collisions.push({ name: e, relation: "exact" });
    hasExact = true;
  } else if (tokenMatches(P, e)) {
    // P appears as a whole token inside the longer name e.
    collisions.push({ name: e, relation: "proposed-is-subset-of" });
    hasSubset = true;
  } else if (tokenMatches(e, P)) {
    // The shorter existing name e appears as a token inside P.
    collisions.push({ name: e, relation: "proposed-is-superset-of" });
    hasSuperset = true;
  }
}

let status = "ok";
if (hasExact) status = "exact";
else if (hasSubset && hasSuperset) status = "both";
else if (hasSubset) status = "subset";
else if (hasSuperset) status = "superset";

// Auto-disambiguation is only possible when we can affix the name without
// leaving a contained sibling token: that is the exact and subset cases. For
// superset/both, the name wraps a shorter existing project name and must be
// changed by hand.
const suggestions = (status === "exact" || status === "subset") ? buildSuggestions(existing) : [];

console.log(JSON.stringify({
  proposed: NAME,
  normalized: P,
  status,
  collisions,
  suggestions,
  existingCount: existing.length,
  sources,
  notes,
}, null, 2));
