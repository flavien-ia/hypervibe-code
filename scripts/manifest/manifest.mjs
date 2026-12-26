#!/usr/bin/env node
// manifest.mjs - The project resource manifest: `.hypervibe/resources.json`.
//
// WHY THIS FILE EXISTS
// --------------------
// Backups (/save-project) and deletion (/delete-project) used to rediscover a
// project's cloud resources by matching resource names against the project
// name. That is an inference, and it fails silently in both directions: a
// bucket named differently from the project is not found (a backup ships
// without a single file while reporting success), and a resource of ANOTHER
// project could match (a deletion sweeps up someone else's data - the strict
// token matching in `_match.mjs` exists to prevent exactly that).
//
// Yet at the moment a resource is CREATED, its identity is known with
// certainty. This manifest keeps that certainty instead of throwing it away:
// every `/add-*` skill records what it provisions, and save/delete read the
// manifest FIRST, falling back to name-matching only for what predates it.
//
// The manifest is the PRIMARY source, never the ONLY source: consumers must
// still scan the real accounts and surface the difference (declared but
// missing, present but undeclared). A declaration is not the reality.
//
// CONTENT RULES
// -------------
// - Identifiers only (ids, names, hosts, jurisdictions). NEVER secrets: no
//   tokens, keys, passwords, connection strings. The CLI refuses them.
// - Versioned with the code (do NOT gitignore `.hypervibe/`): the manifest
//   documents the project's infrastructure for humans too.
// - `shared: true` marks infrastructure used by several projects (e.g. a
//   database two projects read): consumers must NEVER delete a shared resource
//   when deleting one project. A project's own registration on the account's
//   clock (cron-job, db-backup) is not shared: `add` refuses the flag there, but
//   for the backup of a database the manifest itself declares shared. The clock
//   itself is the account's: it is never an entry of a project's manifest.
//
// USAGE
// -----
//   node manifest.mjs add    --project-dir <dir> --kind <kind> --name <name>
//                            [--id <id>] [--field k=v ...] [--added-by <skill>]
//                            [--shared] [--note "<text>"]
//   node manifest.mjs remove --project-dir <dir> --kind <kind> (--name <n> | --id <id>)
//   node manifest.mjs list   --project-dir <dir> [--kind <kind>]
//   node manifest.mjs adopt  --project-dir <dir> [--write]
//
// `add` is an upsert (re-running updates the entry in place), so skills can
// call it unconditionally. Every command prints one JSON object on stdout.
//
// KINDS (aligned with the /delete-project scans)
// ----------------------------------------------
//   host-app, db-database, r2-bucket, storage-bucket, cf-worker,
//   dns-zone, dns-record, process, stripe-webhook, upstash-db, cron-job, db-backup,
//   email-route, email-domain, email-key, ai-key, repository
// (dns-record: a record the zone's facade wrote for the project, by its identifier in its zone,
// with `zone`, `type` and what it is for (`purpose`), never its value: written by
// scripts/dns/dns.mjs, decision D2: /delete-project shows it, and keeps it unless it is named.)
// (repository: a project's repository at its forge, the forge contract's neutral kind, with
// `provider`.)
// (email-domain: the project's sending domain at its sender, with `provider`; email-key: the key
// the harness made for the project at its sender, by its id there, with `provider` and the
// `domain` it is limited to; never its value: written by scripts/email/email.mjs, decision D1.)
// (plus the kinds a module wrote before its seam, which the module declares:
// meta.manifest.kinds, accepted by `add` and read by every consumer.)
// (storage-bucket: a bucket of a storage provider that has no kind of its own,
// with `provider` and `residency`; written by scripts/storage/storage.mjs.)
// Unknown kinds are accepted (forward compatibility) but flagged in output.

import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { depotRacine, manifestExistant, emplacementCanonique } from "./locate.mjs";
import { sameResource } from "./same-resource.mjs";
import { parseRemote } from "../forge/contract.mjs";
import { CAPABILITIES } from "../stack/contract.mjs";
import { moduleNames, openModule } from "../stack/modules.mjs";

const KNOWN_KINDS = [
  "host-app", "db-database", "r2-bucket", "storage-bucket", "cf-worker", "dns-zone", "dns-record",
  "stripe-webhook", "upstash-db", "cron-job", "db-backup",
  "email-route", "email-domain", "email-key", "ai-key", "repository",
];

// --- args ------------------------------------------------------------------
const args = process.argv.slice(2);
const command = args[0];
function arg(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
}
function flag(name) {
  return args.includes(name);
}
function fields() {
  const out = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--field") {
      const raw = String(args[i + 1] || "");
      const eq = raw.indexOf("=");
      if (eq > 0) out[raw.slice(0, eq)] = raw.slice(eq + 1);
    }
  }
  return out;
}

const PROJECT_DIR = resolve(arg("--project-dir") || process.cwd());
// The rule "one manifest per repository, at its root" is enforced HERE, not
// left to callers: aimed at `apps/web` of a monorepo, the manifest still
// lands (and is found) at the repo root. An existing manifest written at
// another depth keeps being used rather than splitting the brain.
const FILE = manifestExistant(PROJECT_DIR) ?? emplacementCanonique(PROJECT_DIR);
/** Repo root (identity files can live there too, e.g. a monorepo root .env). */
const RACINE = depotRacine(PROJECT_DIR) ?? PROJECT_DIR;

function fail(reason, extra = {}) {
  console.log(JSON.stringify({ ok: false, reason, ...extra }));
  process.exit(1);
}

// --- secret guard ----------------------------------------------------------
// The manifest holds identifiers, never credentials. Refuse loudly rather
// than letting a secret slip into a file that is committed to git.
const SECRET_FIELD_RE = /secret|password|passwd|token|credential|api.?key|private/i;
const SECRET_VALUE_RES = [
  /^(sk|rk|pk)[-_](live|test|proj|svcacct|admin)[-_]?[A-Za-z0-9]{8,}/, // Stripe/OpenAI-style keys
  /^sk-[A-Za-z0-9_-]{16,}/,
  /^whsec_/,
  /^re_[A-Za-z0-9_]{16,}/,
  /^xkeysib-/,
  /^tsk_[A-Za-z0-9]{8,}/,
  /^AIza[A-Za-z0-9_-]{20,}/,
  /^ey[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{5,}/,
  /^(postgres(ql)?|mysql|redis|rediss|amqp):\/\/[^\s]*:[^\s]*@/,
  /-----BEGIN [A-Z ]*KEY-----/,
  /^AKIA[A-Z0-9]{12,}/,
];
function assertNoSecret(key, value) {
  if (SECRET_FIELD_RE.test(key)) {
    fail(`field name "${key}" looks like a credential - the manifest stores identifiers only`);
  }
  const v = String(value);
  for (const re of SECRET_VALUE_RES) {
    if (re.test(v)) {
      fail(`value of "${key}" looks like a secret - the manifest stores identifiers only`);
    }
  }
}

// --- load / save -----------------------------------------------------------
function load() {
  if (!existsSync(FILE)) return null;
  try {
    const m = JSON.parse(readFileSync(FILE, "utf8"));
    if (!Array.isArray(m.resources)) m.resources = [];
    return m;
  } catch (e) {
    fail(`could not parse ${FILE}: ${e.message} - fix or delete the file first`, { file: FILE });
  }
}
function projectNameFromPackageJson() {
  for (const base of [RACINE, PROJECT_DIR]) {
    try {
      const nom = JSON.parse(readFileSync(join(base, "package.json"), "utf8")).name;
      if (nom) return nom;
    } catch {
      /* try the next one */
    }
  }
  return null;
}
function save(manifest) {
  manifest.updatedAt = new Date().toISOString();
  // Stable order: one resource added should produce a one-line git diff, not
  // a reshuffle of the whole file.
  manifest.resources.sort(
    (a, b) =>
      String(a.kind).localeCompare(String(b.kind)) ||
      String(a.id ?? a.name ?? "").localeCompare(String(b.id ?? b.name ?? "")),
  );
  mkdirSync(dirname(FILE), { recursive: true });
  writeFileSync(FILE, JSON.stringify(manifest, null, 2) + "\n", "utf8");
}
function emptyManifest() {
  return {
    version: 1,
    project: projectNameFromPackageJson(),
    about:
      "Cloud resources this project owns, recorded when they are created. " +
      "Read by /save-project and /delete-project. Identifiers only - never secrets.",
    updatedAt: null,
    resources: [],
  };
}

// --- add -------------------------------------------------------------------
/** The kinds a module wrote before the seam (meta.manifest.kinds of every module this harness
 *  ships): known too, without this file naming a provider. `only` keeps one capability's. */
async function moduleKinds(only) {
  const kinds = [];
  for (const capability of only ? [only] : Object.keys(CAPABILITIES)) {
    for (const name of moduleNames(capability)) {
      try {
        const { module: mod } = await openModule(capability, name);
        kinds.push(...(mod.meta?.manifest?.kinds ?? []));
      } catch {
        // A module that does not load is not this command's problem.
      }
    }
  }
  return kinds;
}

// A project's own registration on the shared clock is never shared, even though the clock is: a
// scheduled task calls this project's own route, and a backup is this project's database's, shared
// only when the manifest declares that database shared (under the neutral kind, or a kind its
// module wrote before the seam: `dbKinds`). Marked shared (the flag followed the clock's), the
// deletion of the project left them in place, and the clock kept backing up a deleted database
// (a user's migration, 29/09/2026).
function neverSharedReason(kind, manifest, dbKinds) {
  if (kind === "cron-job") {
    return "--shared does not apply to a cron-job: the task calls this project's own route, and leaves with it. The shared clock itself is the account's, and is never deleted with a project.";
  }
  if (kind === "db-backup" && !manifest.resources.some((r) => dbKinds.includes(r.kind) && r.shared)) {
    return "--shared does not apply to this db-backup: the backup is this project's database's, which the manifest does not declare shared (db-database --shared). Marked shared, deleting the project would leave the clock backing up a deleted database.";
  }
  return null;
}

async function cmdAdd() {
  const known = [...KNOWN_KINDS, ...(await moduleKinds())];
  const kind = arg("--kind");
  const name = arg("--name");
  const id = arg("--id");
  if (!kind || (!name && !id)) fail("add needs --kind and --name (or --id)");
  const extra = fields();
  for (const [k, v] of Object.entries(extra)) assertNoSecret(k, v);
  if (name) assertNoSecret("name", name);
  if (id) assertNoSecret("id", id);

  // A project's own registration on the shared clock is never shared (neverSharedReason): refused
  // here, and a flag written before 3.3.9 is dropped at the entry's next write, below.
  const manifest = load() || emptyManifest();
  const neverShared = neverSharedReason(kind, manifest, ["db-database", ...(await moduleKinds("db"))]);
  if (neverShared && flag("--shared")) fail(neverShared);

  const entry = {
    kind,
    ...(id ? { id } : {}),
    ...(name ? { name } : {}),
    ...extra,
    ...(flag("--shared") ? { shared: true } : {}),
    ...(arg("--note") ? { note: arg("--note") } : {}),
    addedBy: arg("--added-by") || "manual",
    addedAt: new Date().toISOString().slice(0, 10),
  };

  const existing = manifest.resources.findIndex((r) => sameResource(r, entry));
  let action;
  let stored;
  if (existing >= 0) {
    const before = manifest.resources[existing];
    // Update in place but keep the original provenance: who first created the
    // resource is history, not something a re-run should rewrite.
    stored = { ...before, ...entry, addedBy: before.addedBy, addedAt: before.addedAt };
    // Such a registration marked shared before 3.3.9 loses the flag here.
    if (neverShared) delete stored.shared;
    action = JSON.stringify(stored) === JSON.stringify(before) ? "unchanged" : "updated";
    manifest.resources[existing] = stored;
  } else {
    manifest.resources.push(entry);
    stored = entry;
    action = "added";
  }
  if (action !== "unchanged") save(manifest);
  console.log(
    JSON.stringify({
      ok: true,
      action,
      resource: stored,
      file: FILE,
      ...(known.includes(kind) ? {} : { warning: `unknown kind "${kind}" (accepted, but check for a typo)` }),
    }),
  );
}

// --- remove ----------------------------------------------------------------
function cmdRemove() {
  const kind = arg("--kind");
  const name = arg("--name");
  const id = arg("--id");
  if (!kind || (!name && !id)) fail("remove needs --kind and --name (or --id)");
  const manifest = load();
  if (!manifest) fail("no manifest file", { file: FILE });
  const probe = {
    kind,
    ...(id ? { id } : {}),
    ...(name ? { name } : {}),
    ...fields(),
    ...(arg("--jurisdiction") ? { jurisdiction: arg("--jurisdiction") } : {}),
  };
  const before = manifest.resources.length;
  manifest.resources = manifest.resources.filter((r) => !sameResource(r, probe));
  if (manifest.resources.length === before) {
    fail("resource not found in manifest", { file: FILE });
  }
  save(manifest);
  console.log(
    JSON.stringify({ ok: true, action: "removed", removed: before - manifest.resources.length, file: FILE }),
  );
}

// --- list ------------------------------------------------------------------
function cmdList() {
  const manifest = load();
  if (!manifest) {
    console.log(JSON.stringify({ ok: true, exists: false, file: FILE, resources: [] }));
    return;
  }
  const kind = arg("--kind");
  const resources = kind ? manifest.resources.filter((r) => r.kind === kind) : manifest.resources;
  console.log(
    JSON.stringify({ ok: true, exists: true, file: FILE, project: manifest.project, resources }),
  );
}

// --- adopt -----------------------------------------------------------------
// Deterministic adoption for projects that predate the manifest: derive
// resources from the project's OWN identifiers (env vars, the host tool's link,
// wrangler.toml, git remote) - never from name similarity. Name-based
// discovery stays where it belongs: in /delete-project's scans, presented to
// a human for validation.
function readEnvFile(file, base = PROJECT_DIR) {
  const out = {};
  try {
    for (const line of readFileSync(join(base, file), "utf8").split(/\r?\n/)) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch {
    /* absent */
  }
  return out;
}

/** The database an existing project already has, as the manifest records it. The database
 *  facade asks the project's module which database answers on the HOST of its connection
 *  (only the host is handed over, never the connection). When it cannot tell (no provider
 *  key in this harness, which is a collaborator's case on purpose, or the provider in
 *  error), the host alone is recorded: still an identifier, and the reason is said. When
 *  nothing can be recorded (the facade could not be opened, or the project's module does not
 *  recognise the host), `{notRecorded}` says it, by the host alone, with the reason: never left
 *  out in silence (R7, revue finale 7.22). */
async function adoptDatabase(url) {
  let host = null;
  try {
    host = new URL(url).hostname || null;
  } catch {
    host = null;
  }
  const notRecorded = (reason) => ({ notRecorded: { kind: "db-database", name: host, reason } });
  let adoption = null;
  try {
    const { openDb, adoptionOf } = await import("../db/db.mjs");
    adoption = await adoptionOf(await openDb({ projectDir: PROJECT_DIR }), url);
  } catch (e) {
    return notRecorded(`the database's facade could not be opened: ${String(e?.message ?? e).replaceAll(url, "[connection]").slice(0, 160)}`);
  }
  if (!adoption) return notRecorded("its connection names no host that can be read");
  if (!adoption.entry) {
    return notRecorded(adoption.ours === false ? "its host is not one of the project's database provider" : (adoption.reason ?? "the project's database module could not tell which database answers on its host"));
  }
  const { kind, id, name, fields } = adoption.entry;
  return {
    resource: { kind, ...(id ? { id } : {}), ...(name ? { name } : {}), ...(fields ?? {}) },
    source: adoption.resolved
      ? "DATABASE_URL host, resolved at the provider"
      : `DATABASE_URL host (database unresolved${adoption.reason ? `: ${adoption.reason}` : ""})`,
  };
}

async function cmdAdopt() {
  const found = [];
  // What could not be recorded, and why: said in the output, never left out in silence.
  const notRecorded = [];
  // Root first, aimed folder second: in a monorepo, `apps/web` values are the
  // more specific ones and win over the repo root's.
  const env = {
    ...readEnvFile(".env", RACINE),
    ...readEnvFile(".env.local", RACINE),
    ...readEnvFile(".env"),
    ...readEnvFile(".env.local"),
  };

  // The site: the link the host's own tool left in the aimed folder or at the repo root, read by
  // the host module, and recorded under the neutral kind with its provider, its space and, when
  // the host answers, its region (rule 10). Its region unread is said, never assumed.
  let sharedDomain = null;
  try {
    const { openHost } = await import("../host/host.mjs");
    const st = await openHost({ projectDir: PROJECT_DIR });
    sharedDomain = st.module.meta.sharedDomain ?? null;
    const link = [PROJECT_DIR, RACINE].map((b) => (typeof st.module.localLink === "function" ? st.module.localLink(b) : null)).find(Boolean);
    if (link?.id) {
      let region = null;
      let note = null;
      try {
        region = (await st.module.findApp({ id: link.id, scope: link.scope ?? null })).region ?? null;
      } catch (e) {
        note = `region unread: ${String(e?.message || e).slice(0, 120)}`;
      }
      found.push({
        resource: {
          kind: "host-app",
          id: link.id,
          ...(link.name ? { name: link.name } : {}),
          provider: st.provider,
          ...(link.scope ? { scope: link.scope } : {}),
          ...(region ? { region } : {}),
        },
        source: `the link of ${st.displayName}'s own tool${note ? ` (${note})` : ""}`,
      });
    }
  } catch (e) {
    // The host's facade could not be opened (an unreadable stack manifest, a module missing):
    // whether the folder holds a site is then unknown, and said (R7, revue finale 7.22). A folder
    // with no link is not this: the facade opens and finds nothing to record.
    notRecorded.push({ kind: "host-app", name: null, reason: `the host's facade could not be opened: ${String(e?.message ?? e).slice(0, 160)}` });
  }

  // The database: the host of its connection pins it (see adoptDatabase).
  const dbUrl = env.DATABASE_URL || env.POSTGRES_URL || "";
  if (dbUrl) {
    const adopted = await adoptDatabase(dbUrl);
    if (adopted?.notRecorded) notRecorded.push(adopted.notRecorded);
    else if (adopted) found.push(adopted);
  }

  // R2: bucket name + jurisdiction are spelled out by the env.
  if (env.R2_BUCKET_NAME) {
    const jurisdiction = /\.eu\.r2\.cloudflarestorage\.com/.test(env.R2_ENDPOINT || "")
      ? "eu"
      : "default";
    found.push({
      resource: { kind: "r2-bucket", name: env.R2_BUCKET_NAME, jurisdiction },
      source: "R2_BUCKET_NAME / R2_ENDPOINT",
    });
  }

  // Upstash: the REST host identifies the database.
  const upstash = /https?:\/\/([a-z0-9-]+\.upstash\.io)/.exec(env.UPSTASH_REDIS_REST_URL || "");
  if (upstash) {
    found.push({ resource: { kind: "upstash-db", name: upstash[1] }, source: "UPSTASH_REDIS_REST_URL" });
  }

  // Dedicated worker: wrangler.toml names it (aimed folder or repo root).
  try {
    const tomlPath = [PROJECT_DIR, RACINE]
      .map((b) => join(b, "wrangler.toml"))
      .find(existsSync);
    const toml = readFileSync(tomlPath, "utf8");
    const m = /^\s*name\s*=\s*"([^"]+)"/m.exec(toml);
    if (m) found.push({ resource: { kind: "cf-worker", name: m[1] }, source: "wrangler.toml" });
  } catch {
    /* none */
  }

  // The repository: the origin remote, when its host is one of the project's forge (the hosts its
  // module declares), recorded under the forge contract's neutral kind with its provider.
  const remote = spawnSync("git", ["-C", PROJECT_DIR, "config", "--get", "remote.origin.url"], {
    encoding: "utf8",
  });
  // The forge contract's ONE analysis: a dot kept in the name (it stopped there until lot 7).
  const origin = parseRemote((remote.stdout || "").trim());
  if (origin) {
    try {
      const { openForge } = await import("../forge/forge.mjs");
      const fg = await openForge({ projectDir: PROJECT_DIR });
      if ((fg.module.meta.hosts ?? []).includes(origin.host)) found.push({ resource: { kind: "repository", name: origin.path, provider: fg.provider }, source: "git remote origin" });
      else notRecorded.push({ kind: "repository", name: origin.path, reason: `its origin pushes to ${origin.host}, not to a host of the project's forge (${fg.displayName})` });
    } catch (e) {
      // The forge could not be opened: the repository is left out rather than recorded unchecked,
      // and said (R7, revue finale 7.22).
      notRecorded.push({ kind: "repository", name: origin.path, reason: `the forge's facade could not be opened: ${String(e?.message ?? e).slice(0, 160)}` });
    }
  }

  // Custom domain: the public app URL names a zone, unless it sits on the host's shared domain (the
  // module says which). Which zone: the one of the zone host's account that serves the name (the
  // longest that does, read through the facade), never the last two labels (S35: monsite.co.uk gave
  // "co.uk"). A name no zone of the account serves records nothing: its zone lives elsewhere, not the
  // project's to declare. A zone host that cannot be read says so, and nothing is recorded. The zone
  // is the project's only when the site sits at its apex (or at www under it): a site at
  // app.monsite.fr lives in a zone that serves the whole domain, its mail included, and recording
  // that zone as the project's made /delete-project offer it for deletion with the project (decision
  // D3; final review, 20/10/2026). Then nothing is recorded, and why is said.
  const appUrl = env.NEXT_PUBLIC_APP_URL || env.APP_URL || "";
  let appHost = null;
  try {
    appHost = new URL(appUrl).hostname;
  } catch {
    /* no usable URL */
  }
  if (appHost && appHost !== "localhost" && !(sharedDomain && appHost.endsWith(sharedDomain))) {
    try {
      const { openDns } = await import("../dns/dns.mjs");
      const zone = await (await openDns({ projectDir: PROJECT_DIR })).module.zoneOf(appHost);
      const host = appHost.toLowerCase().replace(/\.$/, "");
      if (zone && (host === zone.name || host === `www.${zone.name}`)) found.push({ resource: { kind: "dns-zone", name: zone.name, id: zone.id }, source: "NEXT_PUBLIC_APP_URL" });
      else if (zone) notRecorded.push({ kind: "dns-zone", name: appHost, reason: `a name under the zone ${zone.name}, which serves the whole domain (its mail included): not the project's to record` });
      else notRecorded.push({ kind: "dns-zone", name: appHost, reason: "no zone of the zone host's account serves it" });
    } catch (e) {
      notRecorded.push({ kind: "dns-zone", name: appHost, reason: `the zone host could not be read: ${String(e?.message ?? e).slice(0, 160)}` });
    }
  }

  const write = flag("--write");
  if (write && found.length) {
    const manifest = load() || emptyManifest();
    let added = 0;
    for (const f of found) {
      const entry = { ...f.resource, addedBy: "adopt", addedAt: new Date().toISOString().slice(0, 10) };
      const i = manifest.resources.findIndex((r) => sameResource(r, entry));
      if (i >= 0) {
        manifest.resources[i] = {
          ...manifest.resources[i],
          ...entry,
          addedBy: manifest.resources[i].addedBy,
          addedAt: manifest.resources[i].addedAt,
        };
      } else {
        manifest.resources.push(entry);
        added++;
      }
    }
    save(manifest);
    console.log(JSON.stringify({ ok: true, action: "adopted", found, added, ...(notRecorded.length ? { notRecorded } : {}), file: FILE }));
    return;
  }
  console.log(
    JSON.stringify({ ok: true, action: "dry-run", found, ...(notRecorded.length ? { notRecorded } : {}), file: FILE, hint: "re-run with --write to record" }),
  );
}

// --- dispatch --------------------------------------------------------------
if (command === "add") await cmdAdd();
else if (command === "remove") cmdRemove();
else if (command === "list") cmdList();
else if (command === "adopt") await cmdAdopt();
else fail("usage: manifest.mjs <add|remove|list|adopt> --project-dir <dir> ...");
