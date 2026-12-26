#!/usr/bin/env node
// test-delete-keep.mjs - /delete-project never ships one person's accounts, and still keeps them.
//
// Until September 2026 templates/delete-project/third-party-services.json carried one person's
// own accounts (the ones they share between their projects, not to be deleted): shipped to every
// user of an open-source plugin. They now live on the person's machine, in
// ~/.hypervibe/delete-project-keep.json, read by scripts/delete-project/_keep-rules.mjs.
// This recette holds both halves, and that the variables the plugin sets itself are known.
//
//   node tests/test-delete-keep.mjs

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { keepRules } = await import(pathToFileURL(join(ROOT, "scripts", "delete-project", "_keep-rules.mjs")).href);

let checks = 0;
let failures = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${detail})` : ""}`);
}

const services = JSON.parse(readFileSync(join(ROOT, "templates/delete-project/third-party-services.json"), "utf8")).services;
const personal = services.filter((s) => /OPUSCLIP|PENNYLANE|WIKIDATA|BLUESKY|HOSTINGER|ZOOM_|SHOPIFY_/.test(s.pattern) || /personnel/i.test(s.service));
check("the plugin ships nobody's personal accounts", personal.length === 0, personal.map((s) => s.pattern).join(" | "));
check("every generic entry still has a pattern that compiles", services.every((s) => { try { new RegExp(s.pattern); return true; } catch { return false; } }));

const dir = mkdtempSync(join(tmpdir(), "hv-keep-"));
const file = join(dir, "delete-project-keep.json");
check("no file on the machine: nothing is kept", keepRules(file).length === 0);
writeFileSync(file, "{ not json");
{
  const said = [];
  const write = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk) => (said.push(String(chunk)), true);
  const kept = keepRules(file);
  process.stderr.write = write;
  check("an unreadable file keeps nothing, and does not crash", kept.length === 0);
  check("... and says so, naming the file (3.3.0)", said.some((s) => s.includes(file) && /could not be read/.test(s)), said.join(""));
}
const skillText = readFileSync(join(ROOT, "skills/delete-project/SKILL.md"), "utf8");
check("the skill names the keep list, where a person can find it", skillText.includes("~/.hypervibe/delete-project-keep.json"));
for (const doc of ["DOC.md", "DOC.fr.md"]) {
  check(`${doc} names it too, for whoever does not read the code`, readFileSync(join(ROOT, "skills/delete-project", doc), "utf8").includes("delete-project-keep.json"));
}
writeFileSync(file, JSON.stringify({ keep: [{ pattern: "^MYCRM_", label: "My CRM, shared" }, { pattern: "([" }, { label: "no pattern" }] }));
const rules = keepRules(file);
check("a rule on the machine becomes a keep entry", rules.length === 1 && rules[0].pattern === "^MYCRM_" && rules[0].actionUrl === null, JSON.stringify(rules));
check("its label is the person's", rules[0]?.label === "My CRM, shared");
check("a pattern that does not compile keeps nothing rather than everything", !rules.some((r) => r.pattern === "(["));
rmSync(dir, { recursive: true, force: true });

const discover = readFileSync(join(ROOT, "scripts/delete-project/discover-resources.mjs"), "utf8");
check("the discovery reads the machine's rules, before the generic ones", /import \{ keepRules \} from "\.\/_keep-rules\.mjs"/.test(discover) && /\[\.\.\.keepRules\(\), \.\.\./.test(discover));

// ─── The key of a forge: from its module, never written into the catalogue (lot 7, 7c) ──
// The catalogue used to carry one forge's key, by hand: a key of any other forge went unnamed.
{
  const catalogue = JSON.parse(readFileSync(join(ROOT, "templates/delete-project/third-party-services.json"), "utf8"));
  const { forgeKeys } = await import(pathToFileURL(join(ROOT, "scripts", "forge", "forge.mjs")).href);
  const { forgeKeyEntries } = await import(pathToFileURL(join(ROOT, "scripts", "delete-project", "_inventory-rules.mjs")).href);
  const keys = await forgeKeys();
  const names = keys.flatMap((k) => k.names);
  const byHand = catalogue.services.filter((s) => names.some((n) => new RegExp(s.pattern).test(n)));
  check("the catalogue writes no forge's key by hand", names.length > 0 && byHand.length === 0, byHand.map((s) => s.pattern).join(" | "));
  const entries = forgeKeyEntries(keys, catalogue.forgeKey);
  const told = (v) => entries.find((e) => new RegExp(e.pattern).test(v));
  check("a forge's key in a project is told, with the page where it is revoked, for each forge shipped", keys.length >= 2 && keys.every((k) => k.names.every((n) => told(n)?.actionUrl === k.keysPage && told(n)?.service === k.displayName)), JSON.stringify(entries));
  check("... in the catalogue's words, the forge named in them", entries.length === keys.length && entries.every((e) => e.label.includes(e.service) && e.instructions.includes(e.service) && !/\{forge\}/.test(e.label + e.instructions)), JSON.stringify(entries));
  check("... and only under its names: a project's variable that merely resembles one is not taken for it", !told(`MY_${names[0]}`) && !told(`${names[0]}S`), JSON.stringify(entries.map((e) => e.pattern)));
  const without = (template) => {
    try {
      return forgeKeyEntries(keys, template).length;
    } catch (e) {
      return `throws: ${e.message}`;
    }
  };
  check("no template, no entry: such a variable stays listed as unclassified, never dropped", without(undefined) === 0 && without({ label: "x" }) === 0, `${without(undefined)} / ${without({ label: "x" })}`);
  check("the discovery composes them after the machine's rules, before the catalogue", /import \{ forgeKeys, openForge, remoteOf \} from "\.\.\/forge\/forge\.mjs"/.test(discover) && /\[\.\.\.keepRules\(\), \.\.\.forgeKeyEntries\(await forgeKeys\(\), catalogue\.forgeKey\), \.\.\.catalogue\.services\]/.test(discover));
}

const known = JSON.parse(readFileSync(join(ROOT, "templates/delete-project/known-env-vars.json"), "utf8")).vars;
for (const v of ["OPENROUTER_API_KEY", "NEXT_PUBLIC_VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"]) {
  check(`${v}, set by the plugin itself, is known`, known.includes(v));
}

// The storage's variables come from its contract, never from the list kept for /delete-project.
{
  const { ENV, ACCESS_ENV, LEGACY_ENV } = await import(pathToFileURL(join(ROOT, "scripts", "storage", "contract.mjs")).href);
  const source = readFileSync(join(ROOT, "scripts", "delete-project", "discover-resources.mjs"), "utf8");
  check("the inventory knows the storage's variables from its contract (S3_*, the bearer's, the older R2_*)", /storageVars = \[STORAGE_ENV, STORAGE_ACCESS_ENV, STORAGE_LEGACY_ENV\]/.test(source) && /\.\.\.storageVars, \.\.\.senderVars\];/.test(source) && /ENV as STORAGE_ENV, ACCESS_ENV as STORAGE_ACCESS_ENV, LEGACY_ENV as STORAGE_LEGACY_ENV/.test(source));
  check("... and the contract names the six a new project carries", ["S3_ENDPOINT", "S3_REGION", "S3_BUCKET", "S3_PUBLIC_URL", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"].every((v) => Object.values(ENV).includes(v)) && Object.values(ACCESS_ENV).includes("S3_SITE_PRINCIPAL") && Object.values(LEGACY_ENV).filter(Boolean).every((v) => /^R2_/.test(v)));
}

// ─── The inventory of one run, and only its own ──────────────────────────
// On 25/09/2026 two deletions running at once wrote the same fixed temp file: one inventory
// ended with a fragment of the other project's. The run folder is now unique, and Phase 3
// refuses an inventory it cannot read, or one that describes another project.
{
  const { spawnSync } = await import("node:child_process");
  const skill = readFileSync(join(ROOT, "skills/delete-project/SKILL.md"), "utf8");
  check("the skill writes no fixed temp file name", !/delete-project-(inventory|report)\.json/.test(skill));
  check("each run gets its own folder (mkdtemp)", /mkdtempSync\(p\.join\(os\.tmpdir\(\),'hv-delete-/.test(skill));
  check("Phase 3 is handed the path Phase 1 printed", /INV="<INVENTORY_FILE printed by Phase 1>"/.test(skill));

  const EXEC = join(ROOT, "scripts/delete-project/execute-deletions.mjs");
  const d = mkdtempSync(join(tmpdir(), "hv-exec-"));
  const run = (inv, confirm) => {
    const f = join(d, "inventory.json");
    writeFileSync(f, inv);
    return spawnSync(process.execPath, [EXEC, "--inventory", f, "--scope", '["all"]', "--confirm", confirm], { encoding: "utf8" });
  };
  const mixed = run('{"project":"cool-trattoria","host":{"found":false}}\n{"kind":"host-app","id":"prj_x"}', "cool-trattoria");
  check("an inventory mixed with another file's is refused, nothing deleted", mixed.status === 7 && /cannot be read/.test(mixed.stderr) && /Nothing was deleted/.test(mixed.stderr), mixed.stderr.slice(0, 200));
  const noProject = run('{"host":{"found":false}}', "cool-trattoria");
  check("an inventory that names no project is refused", noProject.status === 7 && /which project it describes/.test(noProject.stderr), noProject.stderr.slice(0, 200));
  const other = run('{"project":"registre-ia","host":{"found":false}}', "cool-trattoria");
  check("another project's inventory is refused by --confirm", other.status === 7 && /registre-ia/.test(other.stderr), other.stderr.slice(0, 200));
  rmSync(d, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks`);
if (failures) {
  console.error(`${failures} FAILURE(S)`);
  process.exit(1);
}
