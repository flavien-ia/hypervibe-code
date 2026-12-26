#!/usr/bin/env node
// test-update-relays.mjs - the scripts that the PUBLISHED update skill calls still exist.
//
// When the published version installs this one, the rest of its update skill keeps running in the same
// conversation, with its own instructions, on this version's files (bench of 06/11/2026: the published
// skill's clock step failed on scripts/shared-worker/worker-check.mjs, gone in this version). Every
// script that skill cites must therefore exist here, as the script itself or as a relay to this
// version's facade. The list is that of the version published when this one was written; it is updated
// when a newer version is published, and a relay leaves once no published version calls it. Read again
// on 11/12/2026 against the published 2.5.18 (bench, U-8): its update skills cite three scripts this
// list did not have (refresh-deploy-workflow.mjs and storage-handed-out.mjs for the administrator,
// csp.mjs for the collaborator).

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// Le nom du dossier du harnais dans la couture : le manifeste d'un harnais d'organisation porte hypervibe-code-enterprise-<h> depuis la 3.5.0.
const name = JSON.parse(readFileSync(join(ROOT, ".claude-plugin", "plugin.json"), "utf8")).name.replace(/^hypervibe-code-enterprise-/, "hypervibe-enterprise-").replace(/^hypervibe-code$/, "hypervibe");

// The scripts that the update skill of the published version calls (relayed when they are gone here).
const CITED = {
  hypervibe: ["scripts/shared-worker/worker-check.mjs"],
  "hypervibe-enterprise-admin": ["scripts/shared-worker/worker-check.mjs", "scripts/vercel-github-app.mjs", "scripts/refresh-deploy-workflow.mjs", "scripts/storage-handed-out.mjs"],
  "hypervibe-enterprise-collab": ["scripts/csp.mjs"],
};
// What each relay calls in this version.
const TARGET = {
  "scripts/shared-worker/worker-check.mjs": "scripts/clock/clock.mjs",
  "scripts/vercel-github-app.mjs": "scripts/host/host.mjs",
  "scripts/refresh-deploy-workflow.mjs": "scripts/provision-project.mjs",
  "scripts/storage-handed-out.mjs": "scripts/storage-access.mjs",
  "scripts/csp.mjs": "scripts/host/csp.mjs",
};

let failed = 0;
const ok = (label, cond, detail = "") => {
  console.log(`${cond ? "ok  " : "FAIL"} - ${label}${cond || !detail ? "" : ` (${detail})`}`);
  if (!cond) failed += 1;
};

for (const rel of CITED[name] ?? []) {
  const file = join(ROOT, rel);
  ok(`${rel} exists (the published update skill calls it)`, existsSync(file));
  if (!existsSync(file)) continue;
  const check = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  ok(`${rel} parses`, check.status === 0, check.stderr);
  const target = TARGET[rel];
  if (target) {
    ok(`${rel} relays to ${target}, which exists`, existsSync(join(ROOT, target)) && readFileSync(file, "utf8").includes(target.split("/").pop()), target);
  }
}
// csp.mjs (the collaborator's): `status` is passed on to scripts/host/csp.mjs as typed, and `storage`
// goes to the storage facade, a project without storage answering state "none" as before.
if ((CITED[name] ?? []).includes("scripts/csp.mjs")) {
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "hv-relay-csp-"));
  try {
    writeFileSync(join(dir, "package.json"), "{}");
    const json = (r) => {
      try {
        return JSON.parse(String(r.stdout ?? "").trim().split(/\r?\n/).filter(Boolean).pop() ?? "{}");
      } catch {
        return {};
      }
    };
    const relayed = spawnSync(process.execPath, [join(ROOT, "scripts", "csp.mjs"), "status", "--web-dir", dir], { encoding: "utf8" });
    const direct = spawnSync(process.execPath, [join(ROOT, "scripts", "host", "csp.mjs"), "status", "--web-dir", dir], { encoding: "utf8" });
    ok("csp.mjs status answers what scripts/host/csp.mjs status answers, same exit code", relayed.status === direct.status && typeof json(relayed).state === "string" && JSON.stringify(json(relayed)) === JSON.stringify(json(direct)), `${relayed.stdout} / ${direct.stdout}`);
    const storage = spawnSync(process.execPath, [join(ROOT, "scripts", "csp.mjs"), "storage", "--project-dir", dir, "--web-dir", dir], { encoding: "utf8", env: { ...process.env, HYPERVIBE_STACK_FILE: join(dir, "stack.json") } });
    ok("csp.mjs storage, a project without storage: {ok: true, state: \"none\"}, exit 0 (the old contract)", storage.status === 0 && json(storage).ok === true && json(storage).state === "none", `${storage.status} ${storage.stdout}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
console.log(`\n${failed ? `${failed} failure(s)` : "All checks passed."}`);
process.exitCode = failed ? 1 : 0;
