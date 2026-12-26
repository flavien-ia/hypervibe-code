#!/usr/bin/env node
// transport.mjs - The values that travel between a collaborator's machine and a project's
// continuous integration, sealed end to end (rule 2 of scripts/host/contract.mjs): never in clear
// in a workflow's input, in the run's event, in an artifact, in a log.
//
// One file, two sides. The harness carries it (scripts/host/transport.mjs), and the
// administrator's harness pushes the same file into each project's repository, in the folder of
// its CI scripts, next to the host's own script (host-ci.mjs) and the forge's ci-context.mjs:
//   - on the machine: seal() the values for the repository's public key before they become a
//     workflow's input; open() what a read sends back, with a key pair made for that read alone,
//     whose private half never leaves the process;
//   - in the continuous integration, as a command:
//       write-vars  opens the input with the repository's private key (the secret
//                   TRANSPORT_PRIVATE_KEY), keeps the rule of publication (a production value
//                   only from those who may publish: PROD_ALLOWLIST, rule 3), then hands the
//                   values to host-ci.mjs, in the same process;
//       read-vars   asks host-ci.mjs, seals what it read for the requester's public key (the
//                   workflow's input `recipient`), and writes the file the workflow uploads.
//
// Each repository has its own pair (provision-project.mjs ensure-transport-key): the public key,
// TRANSPORT_PUBLIC_KEY, posted where every collaborator reads it (the forge's readSharedValue: a
// variable of the repository, or a file of its default branch), the private key its secret. X25519, then
// HKDF-SHA256, then AES-256-GCM, all in Node's own crypto: nothing to install. The two commands
// speak to the CI through the forge's ci-context.mjs (the run's inputs, who started it, the log's
// masks and errors): this file names no forge.
//
// What it does not change: a collaborator who rewrites a workflow on a branch can still read the
// repository's secrets. The Enterprise decision stands: this prevents mistakes, and leaks through the
// repository's readers and the traces the forge keeps, not malice.

import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PUBLIC = "hvt1:";
const PRIVATE = "hvt1-private:";
const INFO = "hypervibe-transport-v1";
const ENVIRONMENTS = ["production", "preview", "development"];
const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** How long a sealed write stays good: a payload found later in a run's event is refused. */
const WRITE_TTL_MS = 60 * 60 * 1000;

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const unb64u = (text) => Buffer.from(String(text ?? ""), "base64url");

/** The repository variable and secret that hold a repository's pair. */
export const PUBLIC_KEY_VARIABLE = "TRANSPORT_PUBLIC_KEY";
export const PRIVATE_KEY_SECRET = "TRANSPORT_PRIVATE_KEY";

/** A new pair, as text: the public key can be shown, the private one never. */
export function makeKeyPair() {
  const { privateKey } = generateKeyPairSync("x25519");
  const jwk = privateKey.export({ format: "jwk" });
  return { publicKey: `${PUBLIC}${jwk.x}`, privateKey: `${PRIVATE}${jwk.d}.${jwk.x}` };
}

function publicKeyOf(text) {
  const t = String(text ?? "").trim();
  const x = t.startsWith(PUBLIC) ? t.slice(PUBLIC.length) : "";
  if (unb64u(x).length !== 32) throw new Error("Not a transport public key.");
  return { key: createPublicKey({ key: { kty: "OKP", crv: "X25519", x }, format: "jwk" }), raw: unb64u(x) };
}

function privateKeyOf(text) {
  const t = String(text ?? "").trim();
  const [d, x] = (t.startsWith(PRIVATE) ? t.slice(PRIVATE.length) : "").split(".");
  if (unb64u(d).length !== 32 || unb64u(x).length !== 32) throw new Error("Not a transport private key.");
  return { key: createPrivateKey({ key: { kty: "OKP", crv: "X25519", x, d }, format: "jwk" }), raw: unb64u(x) };
}

/** What names a public key without showing it whole: enough to tell two keys apart. */
export function fingerprint(publicKeyText) {
  return createHash("sha256").update(publicKeyOf(publicKeyText).raw).digest("hex").slice(0, 12);
}

/** Whether a text is a public key of this transport (its format only). */
export function isPublicKey(text) {
  try {
    publicKeyOf(text);
    return true;
  } catch {
    return false;
  }
}

function keyFor(shared, epkRaw, recipientRaw, purpose) {
  return Buffer.from(hkdfSync("sha256", shared, Buffer.concat([epkRaw, recipientRaw]), `${INFO}:${purpose}`, 32));
}

/** Seals `data` (JSON) for the holder of the private half of `publicKeyText`. `purpose` binds it
 *  to its use: a sealed write cannot be opened as a read, nor the reverse. */
export function seal(data, publicKeyText, purpose) {
  const recipient = publicKeyOf(publicKeyText);
  const ephemeral = generateKeyPairSync("x25519");
  const epk = ephemeral.publicKey.export({ format: "jwk" }).x;
  const key = keyFor(diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipient.key }), unb64u(epk), recipient.raw, purpose);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${INFO}:${purpose}`));
  const ct = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(data), "utf8")), cipher.final()]);
  return JSON.stringify({ v: 1, purpose, epk, iv: b64u(iv), ct: b64u(ct), tag: b64u(cipher.getAuthTag()) });
}

/** Opens what seal() made, or throws: a wrong key and an altered message are refused alike. */
export function open(sealedText, privateKeyText, purpose) {
  let sealed;
  try {
    sealed = JSON.parse(String(sealedText ?? ""));
  } catch {
    throw new Error("Not a sealed message.");
  }
  if (sealed?.v !== 1 || sealed.purpose !== purpose) throw new Error(`Not a sealed message for ${purpose}.`);
  const me = privateKeyOf(privateKeyText);
  let plain;
  try {
    const epk = createPublicKey({ key: { kty: "OKP", crv: "X25519", x: sealed.epk }, format: "jwk" });
    const key = keyFor(diffieHellman({ privateKey: me.key, publicKey: epk }), unb64u(sealed.epk), me.raw, purpose);
    const decipher = createDecipheriv("aes-256-gcm", key, unb64u(sealed.iv));
    decipher.setAAD(Buffer.from(`${INFO}:${purpose}`));
    decipher.setAuthTag(unb64u(sealed.tag));
    plain = Buffer.concat([decipher.update(unb64u(sealed.ct)), decipher.final()]);
  } catch {
    throw new Error("The sealed message could not be opened: it was not sealed for this key, or it was altered.");
  }
  return JSON.parse(plain.toString("utf8"));
}

/** The payload of a write, as the machine seals it. */
export function sealWrite({ vars, environments, repository }, publicKeyText) {
  return seal({ vars, environments, repository, at: new Date().toISOString() }, publicKeyText, "write-vars");
}

// ── in the continuous integration ───────────────────────────────────────────
class Refusal extends Error {}

/** A sibling of this file in the project's CI scripts folder. */
const sibling = (name) => import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), name)).href);

/** The rule of publication (rule 3): a production value only from those who may publish (the
 *  list the workflow reads, PROD_ALLOWLIST), the author of the run and whoever started it again
 *  alike. */
export function mayPublish(actors, allowlist = process.env.PROD_ALLOWLIST) {
  const allowed = String(allowlist ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const refused = actors.filter((a) => !allowed.includes(a));
  return { ok: actors.length > 0 && refused.length === 0, refused: actors.length ? refused : ["(unknown)"] };
}

async function writeVars(ci) {
  const sealed = ci.inputs().payload;
  if (!sealed) throw new Refusal("The run received no payload: nothing was written.");
  const privateKey = process.env[PRIVATE_KEY_SECRET];
  if (!privateKey) throw new Refusal(`The repository has no ${PRIVATE_KEY_SECRET}: the administrator's harness sets it (provision-project.mjs ensure-transport-key). Nothing was written.`);
  let data;
  try {
    data = open(sealed, privateKey, "write-vars");
  } catch (e) {
    throw new Refusal(`${e.message} The repository's key may have been renewed since it was sealed: do the gesture again. Nothing was written.`);
  }
  // Masked FIRST, before anything else can print: every line of every value.
  for (const value of Object.values(data?.vars ?? {})) ci.mask(value);
  const names = Object.keys(data?.vars ?? {});
  const environments = [...new Set(data?.environments ?? [])];
  if (!names.length || names.some((n) => !VAR_NAME.test(n))) throw new Refusal("The payload names no valid variable: nothing was written.");
  if (!environments.length || environments.some((e) => !ENVIRONMENTS.includes(e))) throw new Refusal(`Unknown environments in the payload (${environments.join(", ") || "none"}): nothing was written.`);
  // Without their case, as the forges compare repositories' names: a forge may give the repository's
  // path in its own case, which may not be the one the harness sealed for (lot 7, 5f-3b).
  if (data.repository && ci.repository() && String(data.repository).toLowerCase() !== String(ci.repository()).toLowerCase()) {
    throw new Refusal(`The payload was sealed for ${data.repository}, not for this repository: nothing was written.`);
  }
  const age = Date.now() - Date.parse(data.at ?? "");
  if (!Number.isFinite(age) || age > WRITE_TTL_MS || age < -5 * 60 * 1000) {
    throw new Refusal("This payload is too old to be applied (a sealed write is good for an hour): do the gesture again. Nothing was written.");
  }
  if (environments.includes("production")) {
    const rule = mayPublish(ci.actors());
    if (!rule.ok) {
      throw new Refusal(`${rule.refused.join(", ")} may not publish to production, so may not write a production variable: nothing was written. Without that right, a variable goes to the previews; the administrator grants it with /manage-collabs.`);
    }
  }
  const host = await sibling("host-ci.mjs");
  const r = await host.setVars(data.vars, { environments });
  for (const env of environments) console.log(`${env}: ${(r.written[env] ?? []).join(", ") || "nothing"}`);
  for (const [env, list] of Object.entries(r.readable ?? {})) {
    if (list.length) ci.warning(`${list.join(", ")} stays readable in ${env} at the host (it keeps no secret there).`);
  }
}

async function readVars(ci, argv) {
  const at = argv.indexOf("--out");
  const out = at >= 0 ? argv[at + 1] : null;
  if (!out) throw new Refusal("read-vars needs --out <file>.");
  const inputs = ci.inputs();
  if (!isPublicKey(inputs.recipient)) throw new Refusal("The run received no valid recipient key: nothing was read.");
  const what = inputs.what || "vars";
  const host = await sibling("host-ci.mjs");
  let data;
  if (what === "address") {
    data = { address: await host.address() };
  } else if (what === "vars") {
    const environment = inputs.target;
    if (!ENVIRONMENTS.includes(environment)) throw new Refusal(`Unknown environment: ${environment ?? "none"}.`);
    data = await host.readVars(environment);
  } else {
    throw new Refusal(`Unknown read: ${what}.`);
  }
  writeFileSync(out, seal(data, inputs.recipient, "read-vars"), "utf8");
  console.log(what === "address" ? "The address is sealed for the requester." : `${Object.keys(data.values ?? {}).length} readable value(s) and ${(data.unreadable ?? []).length} secret name(s), sealed for the requester.`);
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

function isMain() {
  return launchedDirectly();
}

if (isMain()) {
  const [verb, ...rest] = process.argv.slice(2);
  const ci = await sibling("ci-context.mjs");
  try {
    if (verb === "write-vars") await writeVars(ci);
    else if (verb === "read-vars") await readVars(ci, rest);
    else throw new Refusal("Usage: transport.mjs write-vars | read-vars --out <file>");
  } catch (e) {
    ci.error(e instanceof Refusal || e?.constructor?.name === "CiError" ? e.message : `transport.mjs stopped: ${e?.message || e}`);
    process.exitCode = 1;
  }
}
