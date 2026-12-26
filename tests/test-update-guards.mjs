#!/usr/bin/env node
// test-update-guards.mjs - Three rules of the update script (21/12/2026), each played both ways:
//   - `install` refuses a version older than the one in place, even signed, and leaves the place
//     untouched; `--allow-downgrade` lets it through, and the answer says it was a step back;
//   - `--plugin-dir` is taken only under ~/.claude/plugins/ or under the system's temporary folder
//     (where the recettes work): any other folder is refused, and nothing is done;
//   - `verify` compares the installed tree with the signed archive of its version (the one
//     `install` keeps): intact, or the files modified, missing and added, said plainly; it changes
//     nothing; an archive whose signature is not the author's is never taken as the reference.
// The real script runs in a copy that carries a key of the bench (tests/_signed-update.mjs), on
// archives built here. Nothing reaches the network.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { signedCopy } from "./_signed-update.mjs";

let ok = 0;
let ko = 0;
function check(label, cond, detail = "") {
  if (cond) ok++;
  else ko++;
  console.log(`${cond ? "OK  " : "KO  "} ${label}${cond || !detail ? "" : `\n      ${String(detail).slice(0, 600)}`}`);
}

/** A zip of deflated entries, as the site builds one. */
function zip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, "utf8");
    const data = deflateRawSync(Buffer.from(text, "utf8"));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(Buffer.byteLength(text), 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(Buffer.byteLength(text), 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

function plugin(version) {
  const files = { "hypervibe-code/.claude-plugin/plugin.json": JSON.stringify({ name: "hypervibe-code", version }) };
  for (let i = 0; i < 20; i++) {
    files[`hypervibe-code/skills/s${i}/SKILL.md`] = `skill ${i} de la ${version}`;
    files[`hypervibe-code/scripts/s${i}.mjs`] = `// script ${i}`;
    files[`hypervibe-code/templates/t${i}.txt`] = `template ${i}`;
  }
  return zip(files);
}

function run(script, args, env) {
  const r = spawnSync(process.execPath, [script, ...args], { env: { ...process.env, ...env }, encoding: "utf8", windowsHide: true });
  let out = null;
  try {
    out = JSON.parse(r.stdout);
  } catch {
    out = null;
  }
  return { code: r.status, out, raw: `${r.stdout}${r.stderr}` };
}

const versionOf = (dir) => JSON.parse(readFileSync(join(dir, ".claude-plugin", "plugin.json"), "utf8")).version;

const box = mkdtempSync(join(tmpdir(), "hv-update-guards-"));
const home = join(box, "home");
mkdirSync(home, { recursive: true });
// HYPERVIBE_UPDATE_BASE on a port nobody listens to: `verify` without a reference never reaches the network.
const env = { HOME: home, USERPROFILE: home, HYPERVIBE_UPDATE_BASE: "http://127.0.0.1:9" };
try {
  const copy = signedCopy(box);
  const archive = (version) => {
    const file = join(box, `hypervibe-code-${version}.zip`);
    writeFileSync(file, plugin(version));
    copy.sign(file);
    return file;
  };
  const installed = join(box, "poste", "hypervibe-code");
  mkdirSync(join(box, "poste"), { recursive: true });

  console.log("── Le retour en arrière ──");
  let r = run(copy.script, ["install", "--zip", archive("3.5.2"), "--plugin-dir", installed], env);
  check("une version signée s'installe sur une place vide", r.code === 0 && versionOf(installed) === "3.5.2", r.raw);
  writeFileSync(join(installed, "temoin.txt"), "en place");
  r = run(copy.script, ["install", "--zip", archive("3.5.1"), "--plugin-dir", installed], env);
  check("une version plus ancienne, même signée, est refusée (retour-en-arriere)", r.code === 1 && r.out?.reason === "retour-en-arriere" && r.out.oldVersion === "3.5.2" && r.out.version === "3.5.1", r.raw);
  check("... le refus le dit en clair et nomme l'option", /plus ancienne que celle en place/.test(r.out?.message ?? "") && /--allow-downgrade/.test(r.out?.message ?? ""), r.out?.message);
  check("... et l'installation en place n'a pas bougé", versionOf(installed) === "3.5.2" && readFileSync(join(installed, "temoin.txt"), "utf8") === "en place" && !existsSync(`${installed}-backup-3.5.2`));
  r = run(copy.script, ["install", "--zip", archive("3.5.1"), "--plugin-dir", installed, "--allow-downgrade"], env);
  check("avec --allow-downgrade, elle est posée, et la réponse dit le retour en arrière", r.code === 0 && versionOf(installed) === "3.5.1" && r.out?.downgrade === true && /Retour en arriere/.test(r.out?.message ?? ""), r.raw);
  r = run(copy.script, ["install", "--zip", archive("3.5.1"), "--plugin-dir", installed], env);
  check("la même version se réinstalle sans option (rien n'est plus ancien)", r.code === 0 && versionOf(installed) === "3.5.1" && r.out?.downgrade === undefined, r.raw);
  r = run(copy.script, ["install", "--zip", archive("3.5.3"), "--plugin-dir", installed], env);
  check("une version plus récente s'installe sans option", r.code === 0 && versionOf(installed) === "3.5.3" && r.out?.downgrade === undefined, r.raw);

  console.log("\n── --plugin-dir, réservé aux recettes ──");
  // A temporary folder of its own, apart from the home folder: `outside` is then under neither.
  const tmpApart = join(box, "tmp-a-part");
  mkdirSync(tmpApart, { recursive: true });
  const aside = { ...env, TMP: tmpApart, TEMP: tmpApart, TMPDIR: tmpApart };
  const outside = join(home, "ailleurs", "hypervibe-code");
  r = run(copy.script, ["install", "--zip", archive("3.5.3"), "--plugin-dir", outside], aside);
  check("un dossier hors de ~/.claude/plugins/ et du dossier temporaire est refusé, rien n'est fait", r.code === 1 && r.out?.reason === "plugin-dir-refuse" && !existsSync(outside), r.raw);
  check("... le refus dit où l'option est prise, et que le dossier est sinon celui du script", /~\/\.claude\/plugins\//.test(r.out?.message ?? "") && /dossier temporaire/.test(r.out?.message ?? ""), r.out?.message);
  r = run(copy.script, ["verify", "--plugin-dir", outside], aside);
  check("... pour verify aussi", r.code === 1 && r.out?.reason === "plugin-dir-refuse", r.raw);
  const market = join(home, ".claude", "plugins", "marketplaces", "essai", "hypervibe-code");
  mkdirSync(join(home, ".claude", "plugins", "marketplaces", "essai"), { recursive: true });
  r = run(copy.script, ["install", "--zip", archive("3.5.3"), "--plugin-dir", market], aside);
  check("un dossier sous ~/.claude/plugins/ est pris", r.code === 0 && versionOf(market) === "3.5.3", r.raw);
  r = run(copy.script, ["install", "--zip", archive("3.5.3"), "--plugin-dir", join(home, ".claude", "plugins", "..", "..", "evasion")], aside);
  check("... mais pas un chemin qui en ressort par ..", r.code === 1 && r.out?.reason === "plugin-dir-refuse", r.raw);

  console.log("\n── verify : ce qui a changé depuis l'installation ──");
  r = run(copy.script, ["verify", "--plugin-dir", installed], env);
  check("juste après l'installation : intact, comparé à l'archive signée gardée par install", r.code === 0 && r.out?.intact === true && r.out.signatureVerified === true && r.out.counts?.checked === 61 && /hypervibe-code-3\.5\.3\.zip$/.test(r.out.reference ?? ""), r.raw);
  writeFileSync(join(installed, "skills", "s1", "SKILL.md"), "changée à la main");
  rmSync(join(installed, "templates", "t2.txt"));
  writeFileSync(join(installed, "scripts", "ajout.mjs"), "// posé après");
  r = run(copy.script, ["verify", "--plugin-dir", installed], env);
  check("après des changements : modifiés, manquants et ajoutés, nommés", r.code === 0 && r.out?.intact === false && r.out.modified.includes("skills/s1/SKILL.md") && r.out.missing.includes("templates/t2.txt") && r.out.added.includes("scripts/ajout.mjs"), r.raw);
  check("... dits en clair, comme un constat : rien n'est changé ni bloqué", /1 fichier\(s\) modifie\(s\), 1 manquant\(s\), 1 ajoute\(s\)/.test(r.out?.message ?? "") && /c'est un constat/.test(r.out?.message ?? "") && readFileSync(join(installed, "skills", "s1", "SKILL.md"), "utf8") === "changée à la main" && existsSync(join(installed, "scripts", "ajout.mjs")), r.out?.message);
  const kept = join(home, ".hypervibe", "updates", "hypervibe-code-3.5.3.zip");
  copy.signOther(kept);
  r = run(copy.script, ["verify", "--plugin-dir", installed], env);
  check("une référence dont la signature n'est pas celle de l'auteur n'est jamais prise", r.code === 1 && r.out?.reason === "signature-fausse" && /rien n'est compare/.test(r.out?.message ?? ""), r.raw);
  copy.sign(kept);
  r = run(copy.script, ["verify", "--plugin-dir", installed, "--zip", archive("3.5.2")], env);
  check("une archive donnée d'une autre version n'est pas comparée", r.code === 1 && r.out?.reason === "autre-version", r.raw);
  rmSync(kept);
  rmSync(`${kept}.sig`);
  r = run(copy.script, ["verify", "--plugin-dir", installed], env);
  check("sans archive de la version sur le poste, et le site muet : dit, sans rien comparer", r.code === 1 && r.out?.reason === "reference-absente" && /--zip/.test(r.out?.message ?? ""), r.raw);
} finally {
  rmSync(box, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

console.log(`\n${ok}/${ok + ko} vérifications`);
process.exit(ko ? 1 : 0);
