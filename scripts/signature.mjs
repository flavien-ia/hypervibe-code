#!/usr/bin/env node
// signature.mjs - The signature of the Creator's own archives, by their author.
//
//   node scripts/signature.mjs verify --zip <archive.zip> [--sig <archive.zip.sig>]
//       Checks the archive against its signature, with the public key the INSTALLED
//       Creator carries (scripts/allowed_signers next to this script), never with a key
//       that came with the archive. The fingerprint (pack.mjs verify) proves the archive
//       is the one published; the signature proves it comes from whoever holds the key.
//   node scripts/signature.mjs sign --zip <archive.zip> --key <public key file>
//       The author's side: signs the archive with the private key matching that public
//       key, kept by the SSH agent (the private key never sits in a file the script
//       reads), writes <archive>.sig next to it, then checks it like `verify` does.
//
//   node scripts/signature.mjs sign-version --dir <harness> --from <archives folder> [--key-file <private key>]
//       The export's side, for any harness that signs (its scripts/allowed_signers, laid by
//       scaffold.mjs sign): signs the archive of the version written in its plugin.json and each
//       of its versions for the other assistants found next to it, with the key its
//       allowed_signers names (the SSH agent holds its private half), then checks each one
//       against that very file, as the copies of the harness will. A harness that does not sign
//       answers signed: false, and nothing is written. An archive already signed is checked,
//       never signed again. --key-file: a private key file instead of the agent (a computer
//       without agent, the benches); the check against allowed_signers is the same.
//
// Signing goes through `ssh-keygen -Y sign` (OpenSSH 8.1 or later, shipped with Windows 10 and
// 11, macOS and Linux), in the `file` namespace, distinct from git's. Checking needs nothing but
// Node: the signature is read with node:crypto (the same verifier in every harness, 2026-12-18).
//
// Output: one JSON object. Exit codes: 0 good, 1 refused, 2 usage.

import { spawnSync } from "node:child_process";
import { createHash, createPublicKey, verify as verifyEd25519 } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The name under which the release key is declared in allowed_signers. */
export const PRINCIPAL = "harness-creator-release";
export const NAMESPACE = "file";
/** The key of the installed version: the one that runs, never the one of the archive received. */
export const SIGNERS_FILE = join(dirname(fileURLToPath(import.meta.url)), "allowed_signers");
const MAX_SIGNATURE = 16 * 1024;

const OPENSSH_HELP =
  "Windows 10 et 11 : Paramètres, Système, Fonctionnalités facultatives, ajouter « Client OpenSSH ». macOS : il est livré avec le système. Linux : installer le paquet openssh-client (ou openssh) de la distribution. Puis recommencer.";

/** Where ssh-keygen is, or null. */
export function findSshKeygen() {
  const candidates =
    process.platform === "win32"
      ? (() => {
          const root = process.env.SystemRoot || process.env.windir || "C:\\Windows";
          return [join(root, "System32", "OpenSSH", "ssh-keygen.exe"), join(root, "Sysnative", "OpenSSH", "ssh-keygen.exe"), "ssh-keygen"];
        })()
      : ["/usr/bin/ssh-keygen", "/usr/local/bin/ssh-keygen", "/opt/homebrew/bin/ssh-keygen", "ssh-keygen"];
  for (const c of candidates) {
    if (isAbsolute(c)) {
      if (existsSync(c)) return c;
      continue;
    }
    const r = spawnSync(c, ["-?"], { stdio: "ignore", windowsHide: true });
    if (!r.error) return c;
  }
  return null;
}

const refusal = (reason, message, detail) => ({ ok: false, reason, message, ...(detail ? { detail } : {}) });

// ─── The check, in node:crypto alone (2026-12-18) ─────────────────────────────
// The copies of every harness check their updates here, and nowhere else: the same verifier for
// all of them (decision of 2026-12-18, the Brain's own verifier brought into the Creator). It
// needs no program on the person's computer: an OpenSSH signature ("SSH signature", made by
// `ssh-keygen -Y sign`) is read with node:crypto. Only the author's side, which signs, uses
// ssh-keygen and the SSH agent.
//
//   -----BEGIN SSH SIGNATURE-----      the envelope, in base64:
//     "SSHSIG"  version (1)              what it is
//     public key                         who signed
//     namespace                          what the signature is for
//     reserved  hash algorithm           sha512 (or sha256)
//     signature                          ed25519, over:
//   -----END SSH SIGNATURE-----            "SSHSIG" namespace reserved hash-algorithm H(archive)
//
// The keys are those of the copy's own allowed_signers (OpenSSH's format): the lines of the
// principal harness-creator-release, each with the namespaces it allows (`namespaces="..."`;
// `file` when the line says none). A signature is accepted when its key is one of these, to the
// byte, its namespace one that line allows, its hash a known one, and the signature holds.

const MAGIC = Buffer.from("SSHSIG");
const ED25519 = "ssh-ed25519";
// The fixed head of an ed25519 public key in the form node:crypto reads (SPKI).
const SPKI_HEAD = Buffer.from("302a300506032b6570032100", "hex");

/** Reads the fields of an SSH structure: each string is its length on 4 bytes, then its bytes. */
class Fields {
  constructor(buf) {
    this.buf = buf;
    this.at = 0;
  }
  take(n) {
    if (n < 0 || this.at + n > this.buf.length) throw new Error("signature tronquée");
    const out = this.buf.subarray(this.at, this.at + n);
    this.at += n;
    return out;
  }
  u32() {
    return this.take(4).readUInt32BE(0);
  }
  string() {
    return this.take(this.u32());
  }
  get done() {
    return this.at === this.buf.length;
  }
}
const field = (b) => {
  const data = Buffer.isBuffer(b) ? b : Buffer.from(String(b), "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  return Buffer.concat([len, data]);
};

/**
 * The keys an allowed_signers text gives to a principal: [{ blob, raw, namespaces }], ed25519 only
 * (the publication key; a line of another type is not this harness's).
 */
export function keysOf(text, principal = PRINCIPAL) {
  const keys = [];
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(\S+)\s+(?:(.*?)\s+)?(ssh-ed25519)\s+([A-Za-z0-9+/=]+)/.exec(line);
    if (!m || !m[1].split(",").includes(principal)) continue;
    const ns = /(?:^|,|\s)namespaces="([^"]*)"/.exec(m[2] ?? "");
    try {
      const blob = Buffer.from(m[4], "base64");
      const f = new Fields(blob);
      if (f.string().toString("utf8") !== ED25519) continue;
      const key = f.string();
      if (key.length !== 32 || !f.done) continue;
      keys.push({ blob, raw: key, namespaces: ns ? ns[1].split(",").map((x) => x.trim()).filter(Boolean) : [NAMESPACE] });
    } catch {
      // A line that does not read is no key.
    }
  }
  return keys;
}

/**
 * Checks `bytes` (the archive) against `signature` (the text of the .sig file), with the keys of
 * the installed copy's allowed_signers. Never throws.
 * Returns { ok: true, signer, namespace } or a refusal { ok: false, reason, message }.
 * `options.signers` serves the benches only (`options.sshKeygen` is no longer read: nothing runs).
 */
export function verifySignature(bytes, signature, options = {}) {
  const signers = options.signers ?? SIGNERS_FILE;
  if (signature === null || signature === undefined || String(signature).trim() === "") {
    return refusal("signature-absente", "Aucune signature n'accompagne cette archive : rien ne prouve qu'elle vient de l'auteur. Ne pas l'installer ; reprendre l'archive et son fichier .sig là où elle est publiée.");
  }
  const text = String(signature);
  const armour = /-----BEGIN SSH SIGNATURE-----([\s\S]+?)-----END SSH SIGNATURE-----/.exec(text);
  if (text.length > MAX_SIGNATURE || !armour) {
    return refusal("signature-illisible", "Le fichier de signature n'est pas une signature SSH lisible. Ne pas installer cette archive.");
  }
  if (!existsSync(signers)) {
    return refusal("cle-absente", "La clé publique qui vérifie les versions manque dans la copie installée. Ne rien installer ; réinstaller le harnais depuis sa page officielle.");
  }
  const keys = keysOf(readFileSync(signers, "utf8"));
  if (!keys.length) return refusal("cle-absente", "La copie installée ne nomme aucune clé de publication lisible. Ne rien installer ; réinstaller le harnais depuis sa page officielle.");
  const wrong = (detail) => refusal("signature-fausse", "La signature ne correspond pas à cette archive, ou n'a pas été faite par la clé de l'auteur. Ne pas installer cette archive, même si son empreinte semble bonne.", detail);
  let f;
  try {
    f = new Fields(Buffer.from(armour[1].replace(/\s+/g, ""), "base64"));
    if (!f.take(6).equals(MAGIC) || f.u32() !== 1) return refusal("signature-illisible", "Le fichier de signature n'est pas une signature SSH lisible. Ne pas installer cette archive.");
  } catch {
    return refusal("signature-illisible", "Le fichier de signature n'est pas une signature SSH lisible. Ne pas installer cette archive.");
  }
  try {
    const signer = f.string();
    const namespace = f.string().toString("utf8");
    const reserved = f.string();
    const hash = f.string().toString("utf8");
    const sig = new Fields(f.string());
    if (!f.done) return wrong("la signature porte plus qu'une signature");
    // The key that signed is one of the copy's, to the byte: any other key, however valid, is nobody.
    const key = keys.find((k) => k.blob.equals(signer));
    if (!key) return wrong("l'archive n'a pas été signée par une clé que porte la copie installée");
    if (!key.namespaces.includes(namespace)) return wrong(`la signature a été faite pour autre chose (« ${namespace.slice(0, 60)} »)`);
    if (hash !== "sha512" && hash !== "sha256") return wrong(`empreinte non acceptée (${hash.slice(0, 20)})`);
    if (sig.string().toString("utf8") !== ED25519) return wrong("ce n'est pas une signature ed25519");
    const raw = sig.string();
    if (raw.length !== 64 || !sig.done) return wrong("ce n'est pas une signature ed25519");
    const signed = Buffer.concat([MAGIC, field(namespace), field(reserved), field(hash), field(createHash(hash).update(bytes).digest())]);
    const pub = createPublicKey({ key: Buffer.concat([SPKI_HEAD, key.raw]), format: "der", type: "spki" });
    if (!verifyEd25519(null, signed, pub, raw)) return wrong("la signature ne correspond pas à cette archive");
    return { ok: true, signer: PRINCIPAL, namespace };
  } catch (e) {
    return wrong(`signature illisible (${e?.message ?? e})`);
  }
}

/**
 * Signs every archive of the version of a harness found in its archives folder, with the key of
 * its own allowed_signers, and checks each one against that file (2026-12-18).
 * @param {string | null} dirArg @param {string | null} fromArg @param {(o: any, code: number) => void} say @param {string | null} [keyFile]
 */
function signVersion(dirArg, fromArg, say, keyFile = null) {
  const dir = dirArg ? resolve(dirArg) : null;
  const from = fromArg ? resolve(fromArg) : null;
  if (!dir || !from || !existsSync(from)) return say({ ok: false, message: "Usage : node scripts/signature.mjs sign-version --dir <harnais> --from <dossier des archives>" }, 2);
  let plugin = null;
  try {
    plugin = JSON.parse(readFileSync(join(dir, ".claude-plugin", "plugin.json"), "utf8"));
  } catch {
    return say({ ok: false, message: `plugin.json de ${dir} ne se lit pas.` }, 1);
  }
  const signers = join(dir, "scripts", "allowed_signers");
  if (!existsSync(signers)) return say({ ok: true, signed: false, message: "Ce harnais ne signe pas ses versions (pas de scripts/allowed_signers) : rien n'est signé. scaffold.mjs sign le fait signer." }, 0);
  const keygen = findSshKeygen();
  if (!keygen) return say({ ok: false, reason: "ssh-keygen-absent", message: OPENSSH_HELP }, 1);
  const line = readFileSync(signers, "utf8").split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith("#"));
  const key = /((?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp\d+) [A-Za-z0-9+/=]+)/.exec(line ?? "")?.[1];
  if (!key) return say({ ok: false, reason: "cle-absente", message: `${signers} ne nomme aucune clé publique.` }, 1);
  const stem = `${plugin.name}-v${plugin.version}`;
  const archives = [`${stem}.zip`, ...["codex", "opencode", "antigravity", "vibe"].map((h) => `${stem}-${h}.zip`)].filter((f) => existsSync(join(from, f)));
  if (!archives.includes(`${stem}.zip`)) return say({ ok: false, reason: "archive-absente", message: `${stem}.zip n'est pas dans ${from} : construire l'archive avant de la signer.` }, 1);
  const box = mkdtempSync(join(tmpdir(), "harness-signature-key-"));
  const results = [];
  try {
    const pub = keyFile ? resolve(keyFile) : join(box, "release.pub");
    if (!keyFile) writeFileSync(pub, `${key}\n`);
    else if (!existsSync(pub)) return say({ ok: false, reason: "cle-absente", message: `--key-file : ${pub} introuvable.` }, 2);
    for (const f of archives) {
      const file = join(from, f);
      let fresh = false;
      if (!existsSync(`${file}.sig`)) {
        const r = spawnSync(keygen, ["-Y", "sign", "-f", pub, "-n", NAMESPACE, file], { encoding: "utf8", windowsHide: true });
        if (r.status !== 0 || !existsSync(`${file}.sig`)) {
          return say({ ok: false, reason: "signature-impossible", archive: f, message: "La signature n'a pas pu se faire : l'agent SSH tient-il la clé privée de publication ? Rien n'est publié sans elle.", detail: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().slice(0, 300), done: results }, 1);
        }
        fresh = true;
      }
      const v = verifySignature(readFileSync(file), readFileSync(`${file}.sig`, "utf8"), { signers });
      if (!v.ok) return say({ ok: false, reason: v.reason, archive: f, message: v.message, done: results }, 1);
      results.push({ archive: f, sig: `${f}.sig`, signed: fresh ? "now" : "already" });
    }
  } finally {
    rmSync(box, { recursive: true, force: true });
  }
  return say({ ok: true, signed: true, version: plugin.version, archives: results }, 0);
}

// ─── Launched as a script, or imported ────────────────────────────────────────
// Node gives a module its real path and keeps in argv[1] the path as it was typed. Compared as
// they come, the two differ as soon as the plugin is reached through a symbolic link (macOS's
// temporary folder, a ~/.claude kept by a configuration repository): the script then did
// nothing and exited 0, "I could not" read as "nothing to report" (3.3.9).
// Both are read to their real path. The same block in every script, held by
// tests/test-entry-point.mjs.
import { realpathSync as realPathOf } from "node:fs";
import { fileURLToPath as pathOfUrl } from "node:url";
function launchedDirectly() {
  try {
    if (!process.argv[1]) return false;
    const self = realPathOf(pathOfUrl(import.meta.url));
    const launched = realPathOf(process.argv[1]);
    return process.platform === "win32" ? self.toLowerCase() === launched.toLowerCase() : self === launched;
  } catch {
    return false;
  }
}

if (launchedDirectly()) {
  const argv = process.argv.slice(2);
  const opt = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : null;
  };
  const say = (o, code) => {
    process.stdout.write(`${JSON.stringify(o, null, 2)}\n`);
    process.exitCode = code;
  };
  const zip = opt("zip") ? resolve(opt("zip")) : null;
  const command = argv[0];
  if (command === "sign-version") {
    signVersion(opt("dir"), opt("from"), say, opt("key-file"));
  } else if (!["verify", "sign"].includes(command) || !zip || !existsSync(zip)) {
    say({ ok: false, message: "Usage : node scripts/signature.mjs verify --zip <archive.zip> [--sig <fichier.sig>] | sign --zip <archive.zip> --key <clé publique>" }, 2);
  } else if (command === "verify") {
    const sigFile = opt("sig") ? resolve(opt("sig")) : `${zip}.sig`;
    const r = verifySignature(readFileSync(zip), existsSync(sigFile) ? readFileSync(sigFile, "utf8") : null);
    say({ ...r, zip, sig: existsSync(sigFile) ? sigFile : null }, r.ok ? 0 : 1);
  } else {
    const key = opt("key") ? resolve(opt("key")) : null;
    const keygen = findSshKeygen();
    if (!key || !existsSync(key)) say({ ok: false, reason: "cle-absente", message: "--key : le fichier de la clé publique de publication." }, 2);
    else if (!keygen) say({ ok: false, reason: "ssh-keygen-absent", message: OPENSSH_HELP }, 1);
    else if (existsSync(`${zip}.sig`)) say({ ok: false, reason: "deja-signee", message: "Cette archive a déjà sa signature : une version publiée ne se refait pas." }, 1);
    else {
      const r = spawnSync(keygen, ["-Y", "sign", "-f", key, "-n", NAMESPACE, zip], { encoding: "utf8", windowsHide: true });
      if (r.status !== 0 || !existsSync(`${zip}.sig`)) {
        say({ ok: false, reason: "signature-impossible", message: "La signature n'a pas pu se faire : l'agent SSH tient-il la clé privée de publication ?", detail: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().slice(0, 300) }, 1);
      } else {
        const v = verifySignature(readFileSync(zip), readFileSync(`${zip}.sig`, "utf8"));
        say({ ...v, zip, sig: `${zip}.sig` }, v.ok ? 0 : 1);
      }
    }
  }
}
