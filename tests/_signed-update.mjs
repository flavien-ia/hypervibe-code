// _signed-update.mjs - A running copy of the update script, carrying a key of the bench.
//
// From 18/12/2026 the update installs only an archive signed by the author, checked with the
// public key the copy that runs carries (scripts/allowed_signers). A bench cannot sign with the
// author's key (it is not there, and must not be), and no variable replaces that key: a variable
// is typed in front of a command, by anyone. So a bench makes its own copy of the script, in a
// throwaway folder, with its own key in that copy's allowed_signers, and runs that copy: exactly
// what a real copy does, with another key.
//
//   const copy = signedCopy(box);   // box: a temporary folder of the bench
//   copy.script                     // the update script of that copy
//   copy.sign(zip)                  // writes <zip>.sig, signed with the bench's key
//   copy.signOther(zip)             // writes <zip>.sig, signed with ANOTHER key (refused)

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { findSshKeygen, NAMESPACE, PRINCIPAL } from "../scripts/signature.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function newKey(keygen, file) {
  const r = spawnSync(keygen, ["-q", "-t", "ed25519", "-N", "", "-C", "banc", "-f", file], { encoding: "utf8", windowsHide: true });
  if (r.status !== 0 || !existsSync(file)) throw new Error(`ssh-keygen n'a pas fait de clé de banc : ${r.stderr}`);
  return readFileSync(`${file}.pub`, "utf8").trim().split(/\s+/).slice(0, 2).join(" ");
}

function signWith(keygen, key, zip) {
  rmSync(`${zip}.sig`, { force: true });
  const r = spawnSync(keygen, ["-Y", "sign", "-f", key, "-n", NAMESPACE, zip], { encoding: "utf8", windowsHide: true });
  if (r.status !== 0 || !existsSync(`${zip}.sig`)) throw new Error(`ssh-keygen n'a pas signé : ${r.stderr}`);
  return readFileSync(`${zip}.sig`, "utf8");
}

export function signedCopy(box) {
  const keygen = findSshKeygen();
  if (!keygen) throw new Error("ssh-keygen introuvable : le banc de la signature en a besoin (OpenSSH 8.1 ou plus).");
  const keys = join(box, "cles");
  mkdirSync(keys, { recursive: true });
  const key = join(keys, "banc");
  const other = join(keys, "autre");
  const pub = newKey(keygen, key);
  newKey(keygen, other);
  const copy = join(box, "copie-qui-tourne");
  for (const rel of ["scripts/update", "scripts/plugin-place.mjs", "scripts/signature.mjs"]) {
    mkdirSync(dirname(join(copy, rel)), { recursive: true });
    cpSync(join(ROOT, rel), join(copy, rel), { recursive: true });
  }
  writeFileSync(join(copy, "scripts", "allowed_signers"), `${PRINCIPAL} namespaces="file" ${pub} banc\n`);
  return {
    dir: copy,
    script: join(copy, "scripts", "update", "update-hypervibe.mjs"),
    sign: (zip) => signWith(keygen, key, zip),
    signOther: (zip) => signWith(keygen, other, zip),
    /** The text of a signature of `zip` by the bench's key, without leaving a .sig next to it. */
    signatureOf: (zip) => {
      const kept = existsSync(`${zip}.sig`) ? `${zip}.sig.garde` : null;
      if (kept) renameSync(`${zip}.sig`, kept);
      const text = signWith(keygen, key, zip);
      rmSync(`${zip}.sig`, { force: true });
      if (kept) renameSync(kept, `${zip}.sig`);
      return text;
    },
  };
}
