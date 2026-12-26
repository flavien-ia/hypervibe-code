#!/usr/bin/env node
// worker-check.mjs - compatibility relay, kept for the update in progress only.
//
// Up to the version before this one, the update skill brought the shared clock in step with
// scripts/shared-worker/worker-check.mjs. When that version installs this one, the rest of ITS skill
// keeps running in the same conversation, with its own instructions, on this version's files: without
// this relay, its clock step fails (MODULE_NOT_FOUND) and the clock is not brought in step during that
// update (seen at the bench on 06/11/2026). This file answers the old call with the clock facade of
// this version (scripts/clock/clock.mjs update --machine), in the old contract. It does nothing else,
// and nothing in this version calls it.
//
//   node worker-check.mjs [--dry-run]
//   { ok: true, status: "absent" | "up_to_date" }
//   { ok: true, status: "stale", knownBugs }              (--dry-run)
//   { ok: true, status: "updated", knownBugs, deployed }
//   { ok: false, status: "stale", knownBugs, error, howTo? }

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ici = dirname(fileURLToPath(import.meta.url));
const clock = join(ici, "..", "clock", "clock.mjs");
const dryRun = process.argv.includes("--dry-run");
const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);

const r = spawnSync(process.execPath, [clock, "update", "--machine", ...(dryRun ? ["--dry-run"] : [])], { encoding: "utf8", stdio: ["inherit", "pipe", "inherit"] });
let out = {};
try {
  out = JSON.parse(String(r.stdout ?? "").trim().split(/\r?\n/).filter(Boolean).pop() ?? "{}");
} catch {
  out = {};
}
const knownBugs = (out.fixes ?? []).map((f) => f?.message ?? String(f));

if (r.status === 7) say({ ok: true, status: "absent" });
else if (r.status !== 0) say({ ok: false, status: "stale", knownBugs, error: out.error ?? `the clock could not be read (code ${r.status})`, ...(out.procedure ? { howTo: out.procedure } : {}) });
else if (out.behind === false || out.reason === "ahead") say({ ok: true, status: "up_to_date" });
else if (dryRun) say({ ok: true, status: "stale", knownBugs });
else if (out.updated === true) say({ ok: true, status: "updated", knownBugs, deployed: out.confirmed !== false });
else say({ ok: false, status: "stale", knownBugs, error: out.error ?? "the clock was not brought in step" });
process.exitCode = r.status === 0 || r.status === 7 ? 0 : 1;
