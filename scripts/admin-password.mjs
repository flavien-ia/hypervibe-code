#!/usr/bin/env node
// admin-password.mjs - The admin's production password: chosen by its owner in the masked window,
// never generated, never in a file to copy, never in the conversation.
//
// History. Until 3.4.12 the password came back in a script's JSON and was displayed in the chat.
// From 3.4.13 it was generated and written in a file of the person's downloads folder, for them to
// copy into their password manager and delete: a password in clear on a disk, which many never
// deleted. Decision of 20/11/2026 (the author): the person CHOOSES it, in the masked window (typed
// twice, in stars), only its hash goes to the project and its hosting, and nothing readable stays
// on the computer.
//
// A site is born SEALED. While it is built without anyone at the keyboard, its admin space gets a
// hash that NO password opens (sealedHash: a salt of zeros, a hash drawn at random, that is the
// hash of nothing). Nobody has a password, not even this script. A sealed hash is recognised by
// its salt, so anyone holding the project can tell "nobody has chosen yet" from "a password is
// set" without knowing anything secret.
//
//   node admin-password.mjs status --project-dir <dir>
//        {ok, access: "sealed" | "chosen" | "unknown", username}  read in this machine's .env:
//        "sealed" nobody has a password yet, "chosen" one is set, "unknown" this .env holds no hash
//   node admin-password.mjs choose --project-dir <dir> [--lang <fr|en>]
//        opens the masked window (blocking), where the person types the password they choose,
//        twice; then its hash is pushed as ADMIN_PASSWORD_HASH_PROD (the local .env and the
//        hosting) and the file the window kept the entry in is erased, whatever happened.
//        {ok, access: "chosen", pushed, signin, activeAfter: "next-deployment"}
//        {ok: false, reason: "closed", access}  the window was closed without a password: nothing
//        was changed, and `access` says whether the admin space is still sealed
//   node admin-password.mjs choose --project-dir <dir> --from-vault <ITEM>[:<field>]
//        without anyone at the keyboard (a demonstration on stage, a scripted build): the password
//        its owner filed in the vault beforehand, through the same masked window (launch.mjs add).
//        Read by this script, never by the agent: no value crosses a command line.
//   node admin-password.mjs seal --project-dir <dir>
//        closes the admin space until a password is chosen again (a password that leaked while its
//        owner is away): a sealed hash is pushed. {ok, access: "sealed", pushed}
//   `rotate` is `choose`: the name older projects' CLAUDE.md still give.
//
// The new hash is read by the site at its next deployment: `activeAfter` says so.
//
// Where the hosting is reached through the project's repository (the collaborator's harness,
// REACHES_HOST "forge" in scripts/host/credentials.mjs), a production variable is for whoever may
// publish (rule 3 of scripts/host/contract.mjs), and the admin's password is one. That right is read
// BEFORE the window opens: without it nothing is asked ({ok: false, mayPublish}) (lot 8, step 8d).
//
// Imported by setup-auth-admin.mjs (sealedHash, publication) and setup-2fa.mjs (publication).
// Exit codes: 0 done, 1 not done (its `reason`, its words in `error`), 2 or 3 the vault is closed
// (--from-vault), 4 the vault holds no such item, 5 usage. One JSON object on stdout, never the
// password nor its hash.

import { spawnSync } from "node:child_process";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { envValue } from "./env-value.mjs";
import { hashPassword } from "./hash-password.mjs";
import { REACHES_HOST } from "./host/credentials.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const EXIT = { OK: 0, FAILED: 1, LOCKED: 2, EXPIRED: 3, NOT_FOUND: 4, USAGE: 5 };

/** The shortest password accepted (the window refuses a shorter one, and so does this script). */
export const MIN_LENGTH = 12;
/** The file of the project the window keeps the entry in, for the seconds it takes to hash it. */
export const STAGE_FILE = ".env.admin-password";
export const STAGE_KEY = "NEW_ADMIN_PASSWORD";

/** The window's file named in the project's .gitignore, from the installation of the admin space
 *  on. The window adds the line itself when it is missing, but it opens at the very end of
 *  /bootstrap, AFTER the last deployment: the commit of that one line was then the repository's
 *  last, and no longer the one online (first real /bootstrap on the European stack, 20/11/2026).
 *  {added, file}; never throws (the window still adds it). */
export function ensureStageIgnored(projectDir) {
  const gi = join(projectDir, ".gitignore");
  try {
    const now = existsSync(gi) ? readFileSync(gi, "utf8") : "";
    if (now.split(/\r?\n/).some((l) => l.trim() === STAGE_FILE)) return { added: false, file: STAGE_FILE };
    writeFileSync(gi, `${now}${now === "" || now.endsWith("\n") ? "" : "\n"}${STAGE_FILE}\n`, "utf8");
    return { added: true, file: STAGE_FILE };
  } catch {
    return { added: false, file: STAGE_FILE, failed: true };
  }
}

/** Whether this machine may change what production reads: {may, mayPublish?, reason?}. Asked only
 *  where the hosting is reached through the project's repository, by the host's own status (the
 *  forge tells whether this person may publish); a right that could not be read is no right. */
export function publication(projectDir, { reaches = REACHES_HOST, run = spawnSync } = {}) {
  if (reaches !== "forge") return { may: true };
  const r = run(process.execPath, [join(HERE, "host", "host.mjs"), "status"], { cwd: projectDir, encoding: "utf8", windowsHide: true });
  let out = null;
  try {
    out = JSON.parse(String(r.stdout ?? "").trim().split("\n").pop());
  } catch {
    out = null;
  }
  if (out?.mayPublish === true) return { may: true, mayPublish: true };
  if (out?.mayPublish === false) return { may: false, mayPublish: false, reason: "you may not publish to production on this project" };
  return { may: false, mayPublish: null, reason: `whether you may publish could not be read${out?.reason ? ` (${out.reason})` : out?.error ? ` (${out.error})` : ""}` };
}

/** The development password setup-auth-admin.mjs sets (ADMIN_PASSWORD_HASH_DEV): fixed, and said
 *  in the conversation, since it opens the site on this computer only. */
export const DEV_PASSWORD = "Admin1234!";

/** Whether a development hash (salt:hash, scrypt, the format of hash-password.mjs) is that of
 *  DEV_PASSWORD: true, false, or null when there is no hash to read. */
export function devPasswordIsDefault(devHash) {
  const m = /^([0-9a-f]+):([0-9a-f]+)$/i.exec(String(devHash ?? "").trim());
  if (!m) return null;
  const expected = Buffer.from(m[2], "hex");
  const got = scryptSync(DEV_PASSWORD, m[1], expected.length);
  return got.length === expected.length && timingSafeEqual(got, expected);
}

// ── a sealed admin space ──────────────────────────────────────────────────────
/** The salt of a sealed hash: zeros, which the generator of real hashes never draws. */
const SEALED_SALT = "0".repeat(32);

/** A hash no password opens, in the format the site reads (salt:hash, hex): its second half is
 *  drawn at random, not derived from anything, so there is no password to find, to keep or to
 *  lose. The site's own check (templates/auth/admin/password.ts, verifyPassword) answers "wrong
 *  password" to every entry, in the same time as for a real hash. */
export function sealedHash() {
  return `${SEALED_SALT}:${randomBytes(64).toString("hex")}`;
}

/** Whether a hash is a sealed one (told by its salt alone). */
export function isSealed(hash) {
  return new RegExp(`^${SEALED_SALT}:[0-9a-f]{128}$`, "i").test(String(hash ?? "").trim());
}

/** Where the admin's production access stands, as this machine's .env says: "sealed" (nobody has
 *  a password), "chosen" (a password is set), "unknown" (no hash in this .env: a machine that did
 *  not build the project, or a project without an admin space). */
export function accessState(projectDir) {
  const hash = envValue(projectDir, "ADMIN_PASSWORD_HASH_PROD");
  if (!hash) return "unknown";
  return isSealed(hash) ? "sealed" : "chosen";
}

/** The sign-in page in production, read at the site's host (`host.mjs address`), never in a .env:
 *  the local .env keeps the development address (decision 3 of the pass before lot 9). Only where
 *  the hosting is reached directly: through the project's repository (a collaborator's machine),
 *  that read is a run of its automations (30 to 60 s), and the page is named in words. Null when
 *  it cannot be read (never deployed, no key, a closed vault). `reaches`, `run`: recettes only. */
export function signinUrl(projectDir, { reaches = REACHES_HOST, run = spawnSync } = {}) {
  if (reaches === "forge") return null;
  const r = run(process.execPath, [join(HERE, "host", "host.mjs"), "address", "--project-dir", projectDir], { cwd: projectDir, encoding: "utf8", windowsHide: true });
  let url = null;
  try {
    if (r.status === 0) url = JSON.parse(String(r.stdout ?? "").trim().split("\n").pop())?.url ?? null;
  } catch {
    url = null;
  }
  return typeof url === "string" && /^https:\/\//i.test(url) ? `${url.replace(/\/+$/, "")}/admin/signin` : null;
}

// ── the window, and the file it keeps the entry in ────────────────────────────
/** What the window calls the password, in the two languages it speaks (no accent, no apostrophe:
 *  the label crosses a command line to reach the window). */
const WINDOW_LABEL = Object.freeze({
  fr: "Mot de passe administrateur du site en ligne",
  en: "Admin password of the site online",
});

/** Opens the masked window and waits for it. The entry lands in STAGE_FILE, in the project. */
function openWindow(projectDir, lang) {
  const label = WINDOW_LABEL[String(lang ?? "").toLowerCase().slice(0, 2)] ?? WINDOW_LABEL.en;
  const r = spawnSync(
    process.execPath,
    [join(HERE, "vault", "launch.mjs"), "collect-env", "--keys", `${STAGE_KEY}:password:${label}`, "--project-dir", projectDir, "--file", STAGE_FILE, "--min-length", String(MIN_LENGTH), ...(lang ? ["--lang", String(lang)] : [])],
    { stdio: "ignore", windowsHide: true },
  );
  return r.status ?? 1;
}

/** Erases the file the window kept the entry in: written over first, then removed. Never throws:
 *  what could not be removed is answered (`left`), for the person to delete by hand. */
export function eraseStage(projectDir) {
  const file = join(projectDir, STAGE_FILE);
  if (!existsSync(file)) return { erased: false, left: null };
  try {
    writeFileSync(file, "0".repeat(Math.max(64, statSync(file).size)), "utf8");
  } catch {
    // Removing it is what matters; a file that cannot be written over is still removed below.
  }
  try {
    rmSync(file, { force: true });
  } catch {}
  return existsSync(file) ? { erased: false, left: file } : { erased: true, left: null };
}

function option(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

const USAGE = "Usage: admin-password.mjs <status|choose|seal> --project-dir <the project's folder> [--lang <fr|en>] [--from-vault <ITEM>[:<field>]]";

/** The password its owner filed in the vault, for a build nobody watches: {password} or the refusal. */
async function fromVault(spec, readVault) {
  const [item, field = "password"] = String(spec).split(":");
  let read = readVault;
  if (!read) ({ getSecret: read } = await import("./vault/vault.mjs"));
  try {
    return { password: String(read(item, field) ?? "") };
  } catch (e) {
    if (e?.code === EXIT.LOCKED || e?.code === EXIT.EXPIRED) return { code: e.code, reason: "vault-closed", error: "The vault is closed: open it, then run this again. Nothing was changed." };
    if (e?.code === 4 || e?.code === 5) return { code: EXIT.NOT_FOUND, reason: "not-in-vault", error: `The vault holds no "${item}" with a field "${field}": its owner files the password there first, in the masked window (launch.mjs add --name ${item} --fields "${field}:secret"). Nothing was changed.` };
    return { code: EXIT.FAILED, reason: "vault-unread", error: `The vault could not be read (${e?.message ?? e}). Nothing was changed.` };
  }
}

/** `push`, `right`, `signin` (the sign-in page, read at the host by default), `window` (opens the
 *  masked window and waits; the recette writes the stage file instead), `readVault`: recettes only. */
export async function main(argv, { push, right, signin = signinUrl, window = openWindow, readVault = null } = {}) {
  const verb = argv[0] === "rotate" ? "choose" : argv[0];
  const projectDir = option(argv, "--project-dir");
  if (!["status", "choose", "seal"].includes(verb) || !projectDir || !existsSync(join(projectDir, "package.json"))) {
    return { code: EXIT.USAGE, out: { ok: false, error: USAGE } };
  }
  const username = envValue(projectDir, "ADMIN_USERNAME") ?? "admin";
  if (verb === "status") return { code: EXIT.OK, out: { ok: true, access: accessState(projectDir), username } };

  const allowed = (right ?? publication)(projectDir);
  if (!allowed.may) {
    return { code: EXIT.FAILED, out: { ok: false, reason: "may-not-publish", mayPublish: allowed.mayPublish ?? null, access: accessState(projectDir), error: `The admin's production password is set by whoever may publish, and ${allowed.reason}: nothing was asked nor changed. Your administrator sets it, or gives you that right.` } };
  }
  const send = push ?? pushHash;
  const retry = `Push it again from .env, without showing it: grep '^ADMIN_PASSWORD_HASH_PROD=' .env | node "${join(HERE, "push-env-vars.mjs")}" --stdin`;

  if (verb === "seal") {
    if (!send(projectDir, sealedHash()).ok) return { code: EXIT.FAILED, out: { ok: false, reason: "push-failed", error: `The sealed hash could not be pushed: the current password still works online. ${retry}` } };
    return { code: EXIT.OK, out: { ok: true, access: "sealed", pushed: ["ADMIN_PASSWORD_HASH_PROD"], activeAfter: "next-deployment" } };
  }

  // choose
  let password = "";
  const vaultSpec = option(argv, "--from-vault");
  if (vaultSpec) {
    const got = await fromVault(vaultSpec, readVault);
    if (got.error) return { code: got.code, out: { ok: false, reason: got.reason, access: accessState(projectDir), error: got.error } };
    password = got.password;
  } else {
    // An entry left by a window that was interrupted is never taken for this one.
    eraseStage(projectDir);
    let left = null;
    try {
      window(projectDir, option(argv, "--lang"));
      password = envValue(projectDir, STAGE_KEY, { file: STAGE_FILE }) ?? "";
    } finally {
      ({ left } = eraseStage(projectDir));
    }
    if (left) {
      return { code: EXIT.FAILED, out: { ok: false, reason: "stage-left", access: accessState(projectDir), error: `The file the window kept the entry in could not be removed (${left}): nothing was changed. The person deletes that file by hand, then this is run again.` } };
    }
    if (!password) {
      const access = accessState(projectDir);
      return { code: EXIT.FAILED, out: { ok: false, reason: "closed", access, error: `The window was closed without a password: nothing was changed.${access === "sealed" ? " The site's admin space stays closed to everyone until a password is chosen: run this again whenever the person is ready." : ""}` } };
    }
  }
  if ([...password].length < MIN_LENGTH) {
    return { code: EXIT.FAILED, out: { ok: false, reason: "too-short", min: MIN_LENGTH, access: accessState(projectDir), error: `A password of at least ${MIN_LENGTH} characters is needed: nothing was changed.` } };
  }
  const hash = hashPassword(password);
  password = "";
  if (!send(projectDir, hash).ok) {
    return { code: EXIT.FAILED, out: { ok: false, reason: "push-failed", error: `The password was taken but its hash could not be pushed: it does not work online yet. ${retry}` } };
  }
  return { code: EXIT.OK, out: { ok: true, access: "chosen", username, pushed: ["ADMIN_PASSWORD_HASH_PROD"], signin: signin(projectDir), activeAfter: "next-deployment" } };
}

/** The hash goes to the local .env and the hosting on push-env-vars' standard input, never as an argument. */
function pushHash(projectDir, hash) {
  const r = spawnSync(process.execPath, [join(HERE, "push-env-vars.mjs"), "--stdin"], { cwd: projectDir, input: `ADMIN_PASSWORD_HASH_PROD=${hash}\n`, stdio: ["pipe", "ignore", "pipe"], encoding: "utf8", windowsHide: true });
  return { ok: r.status === 0 };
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
  const { code, out } = await main(process.argv.slice(2));
  process.stdout.write(`${JSON.stringify(out)}\n`);
  process.exitCode = code;
}
