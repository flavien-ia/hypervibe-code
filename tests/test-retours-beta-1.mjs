#!/usr/bin/env node
// test-retours-beta-1.mjs - What the skills promise, in their own text, after the bugs found
// in the 3.5.0 beta (16/11/2026). The scripts' behaviour is held by their own
// recettes (test-clock-cloudflare-worker, test-host-contract, test-delete-zone,
// test-pull-sensitive-empty); this one holds what Claude is told to do with their answers, where
// no script carries it. The same file in the three harnesses: each checks what its harness ships.
// Reads files only.
//
//   node tests/test-retours-beta-1.mjs

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const has = (rel) => existsSync(join(ROOT, rel));
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${!ok && detail ? ` (${detail})` : ""}`);
}

// ── 1. A direct deployment builds the remote state, and every skill that starts one says so ──────
{
  const skills = readdirSync(join(ROOT, "skills")).filter((d) => has(`skills/${d}/SKILL.md`));
  const deploying = skills.filter((d) => /host\.mjs" deploy --ref [^\n]*--project-dir/.test(read(`skills/${d}/SKILL.md`)));
  const silent = deploying.filter((d) => {
    const t = read(`skills/${d}/SKILL.md`);
    return !/builds the repository's REMOTE state, never this machine's/.test(t) || !/reason: "unpushed"/.test(t) || !/explicit yes/.test(t) || !/source\.deployedSha/.test(t);
  });
  check(`every skill that deploys a branch from this machine says what is served, refuses on unpushed commits, and reports the commit served (${deploying.length} skill(s))`, silent.length === 0, silent.join(", "));
}

// ── 2. /add-cron: the route goes online before the clock calls it ─────────────────────────────────
if (has("skills/add-cron/SKILL.md") && /schedule-route\.mjs" \\\n  --web-dir/.test(read("skills/add-cron/SKILL.md"))) {
  const t = read("skills/add-cron/SKILL.md");
  const shared = t.slice(t.indexOf("### If `CHOICE=shared`"), t.indexOf("### If `CHOICE=repository`"));
  check("/add-cron, shared clock: the route is created alone, committed, pushed on the user's explicit yes, deployed and checked 401 BEFORE the task is registered", /The route goes online BEFORE the clock calls it/.test(shared) && /--route-only/.test(shared) && /explicit yes/.test(shared) && /wait-deploy\.mjs/.test(shared) && /answer `401`/.test(shared) && shared.indexOf("--route-only") < shared.indexOf("--schedule \"<CRON_EXPR>\""));
  check("... and the answer's route.live and warning are read: never \"in place\" while every run fails", /`route\.live`/.test(shared) && /every run fails until the route is online/.test(shared) && /publish\.steps/.test(shared));
}

// ── 3. The clock's logs: something read, or why not ───────────────────────────────────────────────
if (has("skills/add-backup-db/SKILL.md") && /"\$CLOCK" logs/.test(read("skills/add-backup-db/SKILL.md"))) {
  const t = read("skills/add-backup-db/SKILL.md");
  check("/add-backup-db: the clock's logs give what can be read (lines) and why the rest cannot (why), never a bare pointer", /`lines`/.test(t) && /`why`/.test(t) && !/`node "\$CLOCK" logs` returns the `procedure` to follow\./.test(t));
}

// ── 4. /delete-project: a sending key left active is said first ───────────────────────────────────
if (has("skills/delete-project/SKILL.md") && /email-keys|emailKeys/.test(read("skills/delete-project/SKILL.md"))) {
  const t = read("skills/delete-project/SKILL.md");
  check("/delete-project: a sending key that could not be revoked is put first in the final report, as STILL ACTIVE", /stillActive/.test(t) && /STILL ACTIVE|STILL ACTIVE at its sender|FIRST in the final report|comes FIRST/.test(t) && /never call the project cleaned up|Never call the project cleaned up/.test(t));
}

// ── 5. _pull-env-vars: the hosting's own variables never come back ───────────────────────────────
if (has("skills/_pull-env-vars/SKILL.md")) {
  const t = read("skills/_pull-env-vars/SKILL.md");
  check("_pull-env-vars: the hosting's own variables (its deployment token among them, TURBO_*, NX_*) are said to be left out, never printed", /its deployment token among them/.test(t) && /TURBO_\*/.test(t) && /NX_\*/.test(t) && /never in the JSON, never in `\.env\.local`/.test(t));
}

// ── 6. The Stripe CLI's two-step login, and the account read back ─────────────────────────────────
if (has("skills/_setup-stripe-cli/SKILL.md")) {
  const t = read("skills/_setup-stripe-cli/SKILL.md");
  const step4 = t.slice(t.indexOf("## Step 4"), t.indexOf("## Step 5"));
  const step5 = t.slice(t.indexOf("## Step 5"), t.indexOf("## Step 6"));
  check("_setup-stripe-cli: the login flow is read in the CLI's help, never guessed from its version", /stripe login --help 2>&1 \| grep -q -- "--non-interactive"/.test(step4) && /never from its version number/.test(step4));
  check("... the two-step login: --non-interactive, its browser_url and verification_code shown, next_step run at once in the background, --complete-device named", /stripe login --non-interactive/.test(step4) && /`browser_url`/.test(step4) && /`verification_code`/.test(step4) && /run `next_step` exactly as printed/.test(step4) && /run_in_background: true/.test(step4) && /--complete-device/.test(step4) && /Tell me when it is done/.test(step4));
  check("... the classic login kept for an older CLI", /### `classic`/.test(step4) && /^stripe login$/m.test(step4));
  check("... and after the login, the account authorized is read back (name and id) and confirmed by the user before going on", /read back WHICH account was authorized/.test(step5) && /\*\*<display_name>\*\* \(`<account_id>`\)/.test(step5) && /Never return to the calling skill on an account the user has not confirmed/.test(step5));
}

console.log(`\n${checks - failures}/${checks} checks`);
process.exitCode = failures ? 1 : 0;
