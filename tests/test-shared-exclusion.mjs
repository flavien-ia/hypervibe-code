#!/usr/bin/env node
// test-shared-exclusion.mjs - A resource the project's manifest declares shared never
// leaves with the project, whatever its kind (delete-project, discover-resources.mjs).
//
// Until the storage lot (18/09/2026), only a shared worker was taken out of the deletion
// inventory: a shared bucket, database, service or webhook found by the name scans stayed
// on the list. This recette builds inventories the way discover does and checks each kind.
// A shared BUCKET is set apart earlier, by the storage facade itself (its recette:
// test-storage-contract.mjs, rule 3): this helper leaves the storage section alone.

import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const { excludeShared } = await import(pathToFileURL(join(HERE, "..", "scripts", "delete-project", "_shared-exclusion.mjs")).href);

let failures = 0;
// The kinds a database module and a host module wrote before the seam: declared by each module,
// handed over by the caller.
const LEGACY = { dbKinds: ["db-database", "neon-project"], hostKinds: ["host-app", "vercel-project"] };
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

const inventory = () => ({
  workers: { found: true, workers: [{ id: "vitrine-api" }, { id: "hypervibe-jobs" }] },
  storage: {
    found: true,
    buckets: [{ name: "vitrine-assets", residency: "eu", objectCount: 543 }],
  },
  db: { found: true, projects: [{ id: "np-1", name: "vitrine" }, { id: "np-2", name: "vitrine-commun" }] },
  stripe: { found: true, webhooks: [{ id: "we_1", url: "https://vitrine.example/api/stripe" }] },
});

{
  const inv = inventory();
  const before = JSON.stringify(inv.storage);
  check("a declared bucket is left to the storage facade, which sets shared ones apart before any list", excludeShared(inv, { kind: "r2-bucket", name: "vitrine-assets", jurisdiction: "eu", shared: true }) === 0 && JSON.stringify(inv.storage) === before);
}
{
  const inv = inventory();
  check("a shared database leaves the list, found by its id", excludeShared(inv, { kind: "neon-project", id: "np-2", shared: true }, LEGACY) === 1 && inv.db.projects.length === 1 && inv.db.projects[0].id === "np-1");
  const byName = inventory();
  check("or by its name", excludeShared(byName, { kind: "neon-project", name: "vitrine-commun", shared: true }, LEGACY) === 1);
  // Since the seam the inventory names this section `db`, and a manifest may declare the
  // database under the neutral kind: a shared database must leave the list either way.
  const renamed = inventory();
  check("again on a fresh inventory", excludeShared(renamed, { kind: "neon-project", id: "np-2", shared: true }, LEGACY) === 1 && renamed.db.projects.length === 1);
  const neutral = inventory();
  check("and declared under the neutral kind", excludeShared(neutral, { kind: "db-database", name: "vitrine-commun", shared: true }) === 1 && neutral.db.excluded?.length === 1);
  const src = (await import("node:fs")).readFileSync(new URL("../scripts/delete-project/discover-resources.mjs", import.meta.url), "utf8");
  check("discover-resources.mjs hands the database section over under a name the exclusion reads", /excludeShared\(\{[^}]*\bdb: /.test(src));
}
{
  const inv = inventory();
  check("a shared webhook leaves the list, found by its address", excludeShared(inv, { kind: "stripe-webhook", name: "https://vitrine.example/api/stripe", shared: true }) === 1 && inv.stripe.webhooks.length === 0);
}
{
  const inv = inventory();
  check("a shared worker still leaves it, whatever the case of its name", excludeShared(inv, { kind: "cf-worker", name: "HYPERVIBE-JOBS", shared: true }) === 1 && inv.workers.workers.length === 1);
}
{
  const inv = inventory();
  const before = JSON.stringify(inv);
  check("a kind the inventory does not hold changes nothing", excludeShared(inv, { kind: "ai-key", name: "vitrine.example", shared: true }) === 0 && JSON.stringify(inv) === before);
  check("a declared resource that no scan found changes nothing", excludeShared(inv, { kind: "neon-project", name: "ailleurs", shared: true }, LEGACY) === 0 && JSON.stringify(inv) === before);
  check("a section that failed to scan (null) is left alone", excludeShared({ ...inv, db: null }, { kind: "neon-project", name: "vitrine", shared: true }, LEGACY) === 0);
}

// ── Every kind the manifest knows (3.2.4) ──
// Until 3.2.6 only five kinds of the thirteen were protected. Each kind below is checked the
// way discover builds its section, and the two last checks read the rules THEMSELVES: a kind
// added to the manifest, or a section added to the deletions, without its rule fails here.
const full = () => ({
  ...inventory(),
  host: { found: true, projects: [{ id: "prj_1", name: "vitrine", scope: "t1" }, { id: "prj_2", name: "vitrine-commun", scope: "t1" }] },
  dns: {
    found: true,
    records: [
      { zoneId: "z1", zoneName: "vitrine.example", recordId: "r1", type: "CNAME", name: "www.vitrine.example" },
      { zoneId: "z2", zoneName: "commun.example", recordId: "r2", type: "CNAME", name: "vitrine.commun.example" },
    ],
  },
  dbBackup: { isTarget: true, entry: { name: "vitrine", projectId: "np-1" }, totalTargets: 3, source: "hypervibe-jobs" },
  cronJobs: { found: true, jobs: [{ name: "vitrine-digest", cron: "0 8 * * *" }, { name: "vitrine-purge", cron: "0 3 * * *" }], secretName: "CRON_SECRET_VITRINE" },
  upstash: { found: true, databases: [{ id: "up-1", name: "vitrine-cache" }] },
  emailRouting: {
    found: true,
    rules: [
      { zoneId: "z1", tag: "t1", name: "contact", matchers: [{ type: "literal", field: "to", value: "contact@vitrine.example" }] },
      { zoneId: "z1", tag: "t2", name: "ventes", matchers: [{ type: "literal", field: "to", value: "ventes@vitrine.example" }] },
    ],
  },
  repository: { exists: true, repo: "studio/vitrine", url: "https://forge.example/studio/vitrine", private: true, provider: "memoire" },
});
{
  const inv = full();
  check("a shared Upstash database leaves the list (it was deleted for good)", excludeShared(inv, { kind: "upstash-db", id: "up-1", shared: true }) === 1 && inv.upstash.databases.length === 0 && inv.upstash.found === false);
}
{
  const inv = full();
  check("a shared site leaves the list, the project's own stays", excludeShared(inv, { kind: "host-app", id: "prj_2", shared: true }) === 1 && inv.host.projects.length === 1 && inv.host.projects[0].id === "prj_1" && inv.host.found === true);
  const legacy = full();
  check("... declared under the kind its host wrote before the seam, too", excludeShared(legacy, { kind: "vercel-project", id: "prj_2", shared: true }, LEGACY) === 1 && legacy.host.projects.length === 1);
}
{
  const inv = full();
  check("a shared zone keeps every record the scan found in it", excludeShared(inv, { kind: "dns-zone", name: "commun.example", id: "z2", shared: true }) === 1 && inv.dns.records.length === 1 && inv.dns.records[0].zoneName === "vitrine.example");
}
{
  const inv = full();
  check("a shared email route leaves the list, found by its address", excludeShared(inv, { kind: "email-route", name: "Ventes@vitrine.example", shared: true }) === 1 && inv.emailRouting.rules.length === 1 && inv.emailRouting.rules[0].tag === "t1");
}
{
  const inv = full();
  check("a shared scheduled task leaves the list, found by its <project>-<task> name", excludeShared(inv, { kind: "cron-job", name: "digest", shared: true }, { project: "vitrine" }) === 1 && inv.cronJobs.jobs.length === 1 && inv.cronJobs.jobs[0].name === "vitrine-purge");
}
{
  const inv = full();
  check("a shared backup target is no longer removed from the clock", excludeShared(inv, { kind: "db-backup", name: "vitrine", shared: true }) === 1 && inv.dbBackup.isTarget === false && inv.dbBackup.excluded?.[0]?.entry?.name === "vitrine");
}
{
  const inv = full();
  check("a shared repository is no longer offered for deletion", excludeShared(inv, { kind: "repository", name: "studio/vitrine", shared: true }) === 1 && inv.repository.exists === false && inv.repository.excluded?.[0]?.repo === "studio/vitrine");
  const other = full();
  check("another repository changes nothing", excludeShared(other, { kind: "repository", name: "studio/autre", shared: true }) === 0 && other.repository.exists === true);
  // The kind the forge's module wrote before its seam: protected when the caller hands it over
  // (the inventory reads it in the module), and not otherwise.
  const legacy = full();
  check("... and under a kind the forge's module wrote before its seam, when the caller hands it over", excludeShared(legacy, { kind: "legacy-repo", name: "studio/vitrine", shared: true }, { repositoryKinds: ["repository", "legacy-repo"] }) === 1 && legacy.repository.exists === false);
  const unknown = full();
  check("... never on a guess: a kind nobody declared protects nothing", excludeShared(unknown, { kind: "legacy-repo", name: "studio/vitrine", shared: true }) === 0 && unknown.repository.exists === true);
}
{
  const { readFileSync } = await import("node:fs");
  const { SHARED_RULES, SHARED_SECTIONS, OWN_SECTIONS, NOT_DELETED_KINDS, SET_APART_ELSEWHERE, DATABASE_KINDS, SITE_KINDS, REPOSITORY_KINDS } = await import(pathToFileURL(join(HERE, "..", "scripts", "delete-project", "_shared-exclusion.mjs")).href);
  // The kinds a host module wrote before the seam: it declares them, discover hands them over.
  const { readdirSync, existsSync } = await import("node:fs");
  const hostDir = join(HERE, "..", "scripts", "host", "providers");
  const legacyHost = [];
  for (const p of existsSync(hostDir) ? readdirSync(hostDir) : []) {
    const index = join(hostDir, p, "index.mjs");
    if (existsSync(index)) legacyHost.push(...((await import(pathToFileURL(index).href)).meta?.manifest?.kinds ?? []));
  }
  const manifest = readFileSync(join(HERE, "..", "scripts", "manifest", "manifest.mjs"), "utf8");
  const kinds = [...(/const KNOWN_KINDS = \[([\s\S]*?)\];/.exec(manifest)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  // In the seam: a database by its facade's rule, a bucket set apart by the storage facade.
  const unprotected = kinds.filter((k) => !SHARED_RULES[k] && !NOT_DELETED_KINDS.includes(k) && !DATABASE_KINDS.includes(k) && !(SITE_KINDS ?? []).includes(k) && !(REPOSITORY_KINDS ?? []).includes(k) && !legacyHost.includes(k) && !SET_APART_ELSEWHERE[k]);
  check("every kind the manifest knows has its sharing rule (or nothing deletes it)", kinds.length >= 13 && unprotected.length === 0, unprotected.join(", "));
  const deletions = readFileSync(join(HERE, "..", "scripts", "delete-project", "execute-deletions.mjs"), "utf8");
  // localDir: where the project lives, read to reach its host, never a resource to delete.
  // manifest: what the project declares, read again to decide the one repository deleted (rule 13).
  const notResources = new Set(["project", "cloudflareAccountId", "ownerCandidates", "memory", "localDir", "manifest"]);
  const deleted = [...new Set([...deletions.matchAll(/inventory\.(\w+)/g)].map((m) => m[1]))].filter((s) => !notResources.has(s));
  // A section that holds only the project's own registrations on its clock is named with its
  // reason (OWN_SECTIONS): nothing of it can be shared, and no manifest records it.
  const uncovered = deleted.filter((s) => !SHARED_SECTIONS.includes(s) && !Object.values(SET_APART_ELSEWHERE).includes(s) && !OWN_SECTIONS[s]);
  check("every inventory section the deletion empties is read by a sharing rule, or is the project's own with its reason", deleted.length > 5 && uncovered.length === 0, uncovered.join(", "));
  check("a section said to be the project's own carries its reason, and is not also a shared one", Object.entries(OWN_SECTIONS).every(([s, why]) => typeof why === "string" && why.length > 20 && !SHARED_SECTIONS.includes(s)));
}

// ── A project's own registration on the shared clock (3.3.9) ──
// Marked shared by mistake (the clock is shared, the flag followed), a scheduled task and a
// backup target were taken out of the deletion, and the clock would have kept backing up a
// deleted database. The rule is read before any exclusion.
{
  const { sharedIgnoredReason } = await import(pathToFileURL(join(HERE, "..", "scripts", "delete-project", "_shared-exclusion.mjs")).href);
  const task = { kind: "cron-job", name: "digest", shared: true };
  const backup = { kind: "db-backup", name: "vitrine", shared: true };
  check("a scheduled task marked shared stays in the deletion", Boolean(sharedIgnoredReason(task, [task])));
  check("a backup target marked shared stays in it while its database is not shared", Boolean(sharedIgnoredReason(backup, [backup, { kind: "db-database", id: "db-1" }])));
  check("and leaves it once the database itself is declared shared", sharedIgnoredReason(backup, [backup, { kind: "db-database", id: "db-1", shared: true }]) === null);
  check(
    "a database under the kind its module wrote before the seam counts, when the caller hands it over",
    sharedIgnoredReason(backup, [backup, { kind: "legacy-db", id: "db-1", shared: true }], { dbKinds: ["db-database", "legacy-db"] }) === null &&
      Boolean(sharedIgnoredReason(backup, [backup, { kind: "legacy-db", id: "db-1", shared: true }])),
  );
  check("the shared clock itself keeps its flag", sharedIgnoredReason({ kind: "cf-worker", name: "hypervibe-jobs", shared: true }, []) === null);
  check("an entry not marked shared has nothing to ignore", sharedIgnoredReason({ kind: "cron-job", name: "digest" }, []) === null);
  const { readFileSync } = await import("node:fs");
  const discover = readFileSync(join(HERE, "..", "scripts", "delete-project", "discover-resources.mjs"), "utf8");
  const reads = discover.indexOf("sharedIgnoredReason(r, manifest.resources, { dbKinds })");
  check("discover-resources.mjs reads the rule before excluding anything", reads > 0 && discover.indexOf("excludeShared({") > reads && discover.includes("if (r.shared && !ignored)"));
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) process.exit(1);
