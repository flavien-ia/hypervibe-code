#!/usr/bin/env node
// test-update-signature.mjs - The update installs only an archive signed by the author (18/12/2026).
//
// The copy that runs checks the signature with the key it carries (scripts/allowed_signers), the
// same module as the Harness Creator's (scripts/signature.mjs). This recette plays the real script,
// in a running copy that carries a key of the bench (tests/_signed-update.mjs), on archives built in
// a temporary folder, and the site played by a server of this very computer:
//   - `install` refuses an archive without signature, signed by another key, or whose signature is
//     another archive's, and leaves the installation in place untouched; it installs a signed one;
//   - `download` refuses a version the site announces without signature, or without fingerprint, or
//     whose archive is not the one announced, and keeps nothing; it keeps a signed one with its .sig,
//     which `install` then takes;
//   - the plugin carries the author's key, the very one of the Harness Creator.
//
// Nothing here reaches the network beyond 127.0.0.1.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { signedCopy } from "./_signed-update.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
let ok = 0;
let ko = 0;
function check(label, cond, detail = "") {
  if (cond) ok++;
  else ko++;
  console.log(`${cond ? "OK  " : "KO  "} ${label}${cond || !detail ? "" : `\n      ${detail}`}`);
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

function plugin(version, mark = "") {
  const files = { "hypervibe-code/.claude-plugin/plugin.json": JSON.stringify({ name: "hypervibe-code", version }) };
  for (let i = 0; i < 20; i++) {
    files[`hypervibe-code/skills/s${i}/SKILL.md`] = `skill ${i}${mark}`;
    files[`hypervibe-code/scripts/s${i}.mjs`] = `// script ${i}`;
    files[`hypervibe-code/templates/t${i}.txt`] = `template ${i}`;
  }
  return zip(files);
}

/** Runs the script of the copy, asynchronously (the bench's server answers in this same process). */
function run(script, args, env) {
  return new Promise((done) => {
    const p = spawn(process.execPath, [script, ...args], { env: { ...process.env, ...env }, windowsHide: true });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => {
      let json = null;
      try {
        json = JSON.parse(out);
      } catch {
        json = null;
      }
      done({ code, out: json, raw: `${out}${err}` });
    });
  });
}

const installedVersion = (dir) => JSON.parse(readFileSync(join(dir, ".claude-plugin", "plugin.json"), "utf8")).version;

const box = mkdtempSync(join(tmpdir(), "hv-update-signature-"));
const home = join(box, "home");
mkdirSync(home, { recursive: true });
const env = { HOME: home, USERPROFILE: home };
let server = null;
try {
  const copy = signedCopy(box);
  const installed = join(box, "poste", "hypervibe-code");
  mkdirSync(join(installed, ".claude-plugin"), { recursive: true });
  writeFileSync(join(installed, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "hypervibe-code", version: "3.5.0" }));
  writeFileSync(join(installed, "temoin.txt"), "en place");
  const untouched = () => installedVersion(installed) === "3.5.0" && readFileSync(join(installed, "temoin.txt"), "utf8") === "en place";

  console.log("── install : seule une archive signée par l'auteur est posée ──");
  const next = join(box, "suivante.zip");
  writeFileSync(next, plugin("3.5.1"));
  let r = await run(copy.script, ["install", "--zip", next, "--plugin-dir", installed], env);
  check("une archive sans signature est refusée (signature-absente)", r.code === 1 && r.out?.ok === false && r.out.reason === "signature-absente", r.raw);
  check("... et le refus le dit en clair, sans parler du Harness Creator", /signature de l'auteur/.test(r.out?.message ?? "") && !/Harness Creator/.test(r.out?.message ?? ""), r.out?.message);
  check("... l'installation en place n'a pas bougé", untouched());

  copy.signOther(next);
  r = await run(copy.script, ["install", "--zip", next, "--plugin-dir", installed], env);
  check("une archive signée par une autre clé est refusée (signature-fausse)", r.code === 1 && r.out?.reason === "signature-fausse", r.raw);
  check("... l'installation en place n'a pas bougé", untouched());

  const other = join(box, "autre.zip");
  writeFileSync(other, plugin("3.5.1", " changée"));
  writeFileSync(`${next}.sig`, copy.signatureOf(other));
  r = await run(copy.script, ["install", "--zip", next, "--plugin-dir", installed], env);
  check("une archive qui porte la signature d'une autre archive est refusée (signature-fausse)", r.code === 1 && r.out?.reason === "signature-fausse", r.raw);

  writeFileSync(`${next}.sig`, "pas une signature");
  r = await run(copy.script, ["install", "--zip", next, "--plugin-dir", installed], env);
  check("un fichier de signature illisible est refusé (signature-illisible)", r.code === 1 && r.out?.reason === "signature-illisible", r.raw);
  check("... l'installation en place n'a toujours pas bougé", untouched());

  copy.sign(next);
  r = await run(copy.script, ["install", "--zip", next, "--plugin-dir", installed], env);
  check("la même archive, signée par la clé que porte la copie qui tourne, s'installe", r.code === 0 && r.out?.ok === true && r.out.version === "3.5.1" && r.out.signatureVerified === true, r.raw);
  check("... le dossier en place porte la nouvelle version", installedVersion(installed) === "3.5.1");

  console.log("\n── download : le site sert l'archive, son empreinte et sa signature ──");
  const site = { manifest: null, archive: null };
  server = createServer((req, res) => {
    if (req.url.startsWith("/api/plugin/current")) {
      res.writeHead(site.manifest ? 200 : 404, { "content-type": "application/json" });
      return res.end(JSON.stringify(site.manifest ?? { error: "aucune" }));
    }
    if (req.url.startsWith("/api/plugin/download-public")) {
      res.writeHead(200, { "content-type": "application/zip" });
      return res.end(site.archive);
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${server.address().port}`;
  const benv = { ...env, HYPERVIBE_UPDATE_BASE: base };
  const updates = join(home, ".hypervibe", "updates");
  // Ce que download aurait garde de la 3.5.2 (install garde aussi l'archive qu'il pose, sa reference pour verify).
  const kept = () => (existsSync(updates) ? readdirSync(updates).filter((f) => f.endsWith("-3.5.2.zip")) : []);

  const v2 = join(box, "v352.zip");
  writeFileSync(v2, plugin("3.5.2"));
  const bytes = readFileSync(v2);
  const sha = createHash("sha256").update(bytes).digest("hex");
  const signature = copy.signatureOf(v2);
  site.archive = bytes;

  site.manifest = { version: "3.5.2", sha256: sha };
  r = await run(copy.script, ["download"], benv);
  check("une version annoncée sans signature est refusée au téléchargement, et rien n'est gardé", r.code === 1 && r.out?.reason === "signature-absente" && kept().length === 0, r.raw);

  site.manifest = { version: "3.5.2", sha256: null, signature };
  r = await run(copy.script, ["download"], benv);
  check("... sans empreinte aussi (l'ancien « on installe sans vérifier » n'existe plus)", r.code === 1 && r.out?.reason === "sha256-absent" && kept().length === 0, r.raw);

  site.manifest = { version: "3.5.2", sha256: sha, signature: copy.signatureOf(other) };
  r = await run(copy.script, ["download"], benv);
  check("... avec la signature d'une autre archive aussi", r.code === 1 && r.out?.reason === "signature-fausse" && kept().length === 0, r.raw);

  site.manifest = { version: "3.5.3", sha256: sha, signature };
  r = await run(copy.script, ["download"], benv);
  check("... et quand l'archive servie n'est pas la version annoncée (publication en cours)", r.code === 1 && r.out?.reason === "version-changee" && kept().length === 0, r.raw);

  site.manifest = { version: "3.5.2", sha256: sha, signature };
  r = await run(copy.script, ["download"], benv);
  check("une version annoncée avec son empreinte et sa signature est gardée, la signature à côté", r.code === 0 && r.out?.ok === true && r.out.signatureVerified === true && r.out.sha256Verified === true && existsSync(r.out.signatureFile ?? "\0"), r.raw);
  if (r.out?.ok) {
    const again = await run(copy.script, ["install", "--zip", r.out.file, "--plugin-dir", installed], env);
    check("... et `install` la pose, après avoir vérifié la signature de nouveau", again.code === 0 && again.out?.version === "3.5.2" && installedVersion(installed) === "3.5.2", again.raw);
  }

  console.log("\n── Ce que porte le plugin ──");
  const signers = readFileSync(join(ROOT, "scripts", "allowed_signers"), "utf8");
  const creator = "C:/DEV/HYPERVIBE/harness-creator/scripts/allowed_signers";
  const keyOf = (t) => /(ssh-ed25519 [A-Za-z0-9+/=]+)/.exec(t)?.[1] ?? null;
  check("le plugin porte la clé publique de l'auteur, celle qui signe aussi le Harness Creator", keyOf(signers) === "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAqVH7FUXHPiorT/puz89VLIE9MvFuYIINFqIBG+erLm" && (!existsSync(creator) || keyOf(readFileSync(creator, "utf8")) === keyOf(signers)));
  const module = readFileSync(join(ROOT, "scripts", "signature.mjs"), "utf8");
  check("... et le module de la signature du Creator (scaffold.mjs status du Creator le tient au pas)", /export function verifySignature/.test(module) && /export const PRINCIPAL = "harness-creator-release"/.test(module));
  const source = readFileSync(join(ROOT, "scripts", "update", "update-hypervibe.mjs"), "utf8");
  check("le site ne se remplace que par une adresse de cet ordinateur, et la clé par aucune variable", /BOUCLE_LOCALE = \/\^http:\\\/\\\/\(\?:127/.test(source) && !/process\.env\.[A-Z_]*(KEY|CLE|SIGNERS)/.test(source));
} finally {
  if (server) server.close();
  rmSync(box, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

console.log(`\n${ok}/${ok + ko} vérifications`);
process.exit(ko ? 1 : 0);
