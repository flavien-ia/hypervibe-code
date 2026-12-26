#!/usr/bin/env node
// test-clock-code-version.mjs - The clock's code never changes without its version going up.
//
// Each deployment of the clock carries the fingerprint of its code and its version (rule 12 of
// scripts/clock/contract.mjs). The fingerprint tells two codes apart; only the version says which
// one is the newer, and an administrator whose harness is older must never bring the
// organisation's clock back to its code. That holds only if the version goes up EVERY time the
// code changes: this recette recomputes the fingerprints of the code the harness ships and
// compares them with the ones recorded next to the version (scripts/clock/runtime/code-version.json).
//
// Two fingerprints, one version: the code a dispatcher is deployed with (`sha256`), and the
// delivery a clock that wakes a job per run executes under Node (`node`: the same code, its entry
// and the command that unpacks it). Either one changing asks for the version to go up.
//
//   node tests/test-clock-code-version.mjs            checks
//   node tests/test-clock-code-version.mjs --update   the code changed on purpose: raises
//                                                             the version by one and records the
//                                                             new fingerprints
//
// Read-only without --update, no network.

import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = join(ROOT, "scripts", "clock", "runtime");
const cv = await import(pathToFileURL(join(SOURCE, "code-version.mjs")).href);
const nd = await import(pathToFileURL(join(SOURCE, "node-delivery.mjs")).href);

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${detail})` : ""}`);
}

const now = await cv.harnessCodeFingerprint();
const delivered = await nd.deliveryFiles();
const nodeNow = nd.deliveryFingerprint(delivered);

if (process.argv.includes("--update")) {
  let before = null;
  try {
    before = JSON.parse(readFileSync(cv.VERSION_FILE, "utf8"));
  } catch {
    before = null;
  }
  const version = Number.isInteger(before?.version) && before.version >= 1 ? before.version : 0;
  if (version && before.sha256 === now && before.node === nodeNow) {
    console.log(`Nothing to record: the code is the one of version ${version}.`);
    process.exit(0);
  }
  const next = { version: version + 1, sha256: now, node: nodeNow };
  writeFileSync(cv.VERSION_FILE, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  console.log(`The clock's code is now version ${next.version} (dispatcher ${now.slice(0, 12)}..., under Node ${nodeNow.slice(0, 12)}...). Copy scripts/clock/runtime/code-version.json to every harness that ships the same code.`);
  process.exit(0);
}

console.log("── La version du code de l'horloge ──");
let recorded = null;
try {
  recorded = cv.recordedCodeVersion();
} catch (e) {
  check("code-version.json se lit : une version entiere et ses deux empreintes", false, e.message);
}
if (recorded) {
  check("code-version.json se lit : une version entiere et ses deux empreintes", true);
  check(
    "le code que livre le harnais est celui de la version enregistree (sinon : le code a change, monte la version avec --update)",
    recorded.sha256 === now,
    `enregistree ${recorded.sha256.slice(0, 12)}, calculee ${now.slice(0, 12)}`,
  );
  check(
    "ce qu'une horloge execute sous Node est aussi celui de la version enregistree (sinon : l'entree, la commande ou le code a change, monte la version avec --update)",
    recorded.node === nodeNow,
    `enregistree ${recorded.node.slice(0, 12)}, calculee ${nodeNow.slice(0, 12)}`,
  );
}

console.log("\n── L'empreinte : le code, rien que le code ──");
{
  const files = await cv.harnessCodeFiles();
  check("elle couvre le worker et les fichiers de jobs des modules", files.some((f) => f.rel === "worker.js") && files.some((f) => f.rel.startsWith("modules/")), files.map((f) => f.rel).join(", "));
  check("l'index genere n'y entre pas (il depend du poste)", !files.some((f) => f.rel === "modules.js"));
  check("un caractere change dans le worker la change", cv.fingerprintOf(files.map((f) => (f.rel === "worker.js" ? { ...f, content: `${f.content}\n// x` } : f))) !== now);
  const job = files.find((f) => f.rel.startsWith("modules/"));
  check("un caractere change dans un fichier de job la change", cv.fingerprintOf(files.map((f) => (f === job ? { ...f, content: `${f.content}\n// x` } : f))) !== now);
  check("un fichier de plus la change", cv.fingerprintOf([...files, { rel: "modules/db-autre/job.js", content: "export {};\n" }]) !== now);
  check("un fichier renomme la change", cv.fingerprintOf(files.map((f) => (f === job ? { ...f, rel: `${f.rel}.old` } : f))) !== now);
  check("l'ordre des fichiers ne la change pas", cv.fingerprintOf([...files].reverse()) === now);
  check("des fins de ligne Windows ne la changent pas (un depot recopie d'un poste a l'autre)", cv.fingerprintOf(files.map((f) => ({ ...f, content: f.content.replace(/\r?\n/g, "\r\n") }))) === now);
  check("un chemin ecrit a la mode de Windows est le meme fichier", cv.fingerprintOf(files.map((f) => ({ ...f, rel: f.rel.replace(/\//g, "\\") }))) === now);

  // A clock's folder built from the harness has the harness's fingerprint, its generated index and
  // its registry left out.
  const dir = mkdtempSync(join(tmpdir(), "hv-code-"));
  try {
    for (const f of files) {
      mkdirSync(dirname(join(dir, f.rel)), { recursive: true });
      writeFileSync(join(dir, f.rel), f.content, "utf8");
    }
    writeFileSync(join(dir, "modules.js"), "export const DB_JOBS = {};\nexport const DB_DEFAULT = \"un-fournisseur\";\n", "utf8");
    writeFileSync(join(dir, "jobs.js"), "export default {\"version\":1,\"jobs\":[]};\n", "utf8");
    check("un dossier d'horloge fait depuis le harnais porte la meme empreinte, quels que soient son index et son registre", cv.folderCodeFingerprint(dir) === now);
    writeFileSync(join(dir, "worker.js"), `${readFileSync(join(dir, "worker.js"), "utf8")}\n// retouche a la main\n`, "utf8");
    check("un worker retouche a la main dans le dossier se voit", cv.folderCodeFingerprint(dir) !== now);
    check("un dossier sans worker n'a pas d'empreinte", cv.folderCodeFingerprint(join(dir, "absent")) === null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log("\n── L'empreinte de ce qu'une horloge execute sous Node : les fichiers livres ET la commande ──");
{
  const changed = (rel) => nd.deliveryFingerprint(delivered.map((f) => (f.rel === rel ? { ...f, content: `${f.content}// x\n` } : f)));
  const rels = delivered.map((f) => f.rel);
  check("elle couvre l'entree, l'executeur, le code de l'horloge, le registre lu dans l'environnement, l'index et les jobs des modules", ["start.mjs", "run.mjs", "worker.js", "jobs.js", "modules.js", "package.json"].every((r) => rels.includes(r)) && rels.some((r) => r.startsWith("modules/")), rels.join(", "));
  for (const rel of ["start.mjs", "run.mjs", "worker.js", "jobs.js", "modules.js", "package.json", rels.find((r) => r.startsWith("modules/"))]) {
    check(`un caractere change dans ${rel} la change`, changed(rel) !== nodeNow);
  }
  check("la commande qui depaquette en fait partie : un decodeur change est une autre livraison", nd.deliveryFingerprint(delivered, [...nd.COMMAND.slice(0, -1), `${nd.DECODER};`]) !== nodeNow && nd.deliveryFingerprint(delivered, ["node", "-e", nd.DECODER]) !== nodeNow);
  check("... et la commande du harnais est celle qu'elle compte par defaut", nd.deliveryFingerprint(delivered, [...nd.COMMAND]) === nodeNow);
  check("un fichier de plus la change", nd.deliveryFingerprint([...delivered, { rel: "modules/db-autre/job.js", content: "export {};\n" }]) !== nodeNow);
  check("l'ordre des fichiers ne la change pas, ni des fins de ligne Windows", nd.deliveryFingerprint([...delivered].reverse()) === nodeNow && nd.deliveryFingerprint(delivered.map((f) => ({ ...f, content: f.content.replace(/\r?\n/g, "\r\n") }))) === nodeNow);
  check("elle n'est pas celle du code d'un repartiteur : les deux se disent a part", nodeNow !== now);
  check("depaquetee de ses arguments, la livraison a la meme empreinte (une horloge se relit chez le fournisseur)", nd.deliveryFingerprint(nd.unpack(nd.pack(delivered))) === nodeNow);
  check("l'index livre ne depend pas du poste : deux assemblages donnent la meme livraison", nd.deliveryFingerprint(await nd.deliveryFiles()) === nodeNow);
  const d = await nd.delivery();
  check("delivery() rend cette empreinte", d.sha256 === nodeNow);
}

console.log("\n── Un fichier illisible ne passe pas pour une version ──");
{
  const dir = mkdtempSync(join(tmpdir(), "hv-code-"));
  try {
    const read = (content) => {
      const file = join(dir, "code-version.json");
      writeFileSync(file, content, "utf8");
      try {
        return cv.recordedCodeVersion(file);
      } catch {
        return null;
      }
    };
    const A = "a".repeat(64);
    const B = "b".repeat(64);
    const good = read(`{"version":3,"sha256":"${A}","node":"${B}"}`);
    check("un fichier bien forme se lit : la version et ses deux empreintes", good?.version === 3 && good.sha256 === A && good.node === B);
    check("une version qui n'est pas un entier est refusee", read(`{"version":"3","sha256":"${A}","node":"${B}"}`) === null);
    check("une version nulle ou negative est refusee", read(`{"version":0,"sha256":"${A}","node":"${B}"}`) === null && read(`{"version":-1,"sha256":"${A}","node":"${B}"}`) === null);
    check("une empreinte mal formee est refusee", read(`{"version":3,"sha256":"abc","node":"${B}"}`) === null);
    check("l'empreinte de ce qui tourne sous Node est exigee, et bien formee", read(`{"version":3,"sha256":"${A}"}`) === null && read(`{"version":3,"sha256":"${A}","node":"abc"}`) === null);
    check("un fichier absent est une erreur, jamais la version zero", (() => {
      try {
        cv.recordedCodeVersion(join(dir, "absent.json"));
        return false;
      } catch {
        return true;
      }
    })());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

check("code-version.json est livre a cote du code", existsSync(cv.VERSION_FILE));

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) process.exit(1);
