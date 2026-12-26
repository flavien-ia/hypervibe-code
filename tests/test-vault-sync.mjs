#!/usr/bin/env node
// test-vault-sync.mjs - The Bitwarden module reads bw's LOCAL copy of the vault, and bw brings
// nothing back by itself: what was shared, granted or added elsewhere since the last sync is not
// in that copy. On 04/12/2026 a key an administrator had just granted read as "absent" on the
// collaborator's computer, and a skill that reads "absent" offers to ADD a key that exists.
//
// This recette holds what the module does about it (providers/bitwarden/index.mjs, `refresh`):
//   - a read that finds neither the item nor the field syncs ONCE (forced), then reads again,
//     before it answers 4 or 5;
//   - several absent keys in a row pay one sync, not one each (a stamp beside the session, a minute);
//   - the list of the keys syncs first, under the same stamp;
//   - every unlock syncs, whatever the stamp says;
//   - a sync that fails changes no answer and is never taken for a fresh copy;
//   - the session's token never travels in an argument list.
//
// No account, no network: the stand-in CLI (fixtures/fake-bw.mjs) keeps the items "granted since"
// apart (`pending`) and hands them over only to a forced sync, the way the real one can.
//
//   node tests/test-vault-sync.mjs

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const BITWARDEN = join(HERE, "..", "scripts", "vault", "providers", "bitwarden");
const load = (file) => import(pathToFileURL(file).href);

let checks = 0;
let failures = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${detail})` : ""}`);
}
const codeOf = (fn) => {
  try {
    fn();
    return 0;
  } catch (e) {
    return e?.code ?? -1;
  }
};

const dir = mkdtempSync(join(tmpdir(), "hv-vault-sync-"));
const cli = await load(join(BITWARDEN, "cli.mjs"));
const session = await load(join(BITWARDEN, "session.mjs"));
cli.useCliForRecette(process.execPath, [join(HERE, "fixtures", "fake-bw.mjs")]);
session.useSessionFileForRecette(join(dir, "bw-session"));
process.env.FAKE_BW_DIR = dir;
const vault = await load(join(BITWARDEN, "index.mjs"));

const STATE = join(dir, "state.json");
const STAMP = join(dir, "bw-synced");
const now = () => Math.floor(Date.now() / 1000);
const field = (name, value) => ({ name, value, type: 1 });
const state = () => JSON.parse(readFileSync(STATE, "utf8"));
const patch = (changes) => writeFileSync(STATE, JSON.stringify({ ...state(), ...changes }, null, 1));
const openSession = () => writeFileSync(join(dir, "bw-session"), [now(), "recette-token"].join("\n"));
const calls = () => (existsSync(join(dir, "argv.log")) ? readFileSync(join(dir, "argv.log"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const syncs = () => calls().filter((a) => a[0] === "sync");
/** The last sync is older than the minute it vouches for. */
const age = () => writeFileSync(STAMP, String(now() - 3600));

writeFileSync(
  STATE,
  JSON.stringify({
    items: [{ id: "i-1", name: "BREVO", fields: [field("api_key", "here-already")] }],
    pending: [{ id: "i-2", name: "RESEND", organizationId: "org-1", fields: [field("api_key", "granted-since")] }],
  }),
);
openSession();

try {
  console.log("── A read ──");
  check("a key that is here is read without any sync", vault.getSecret("BREVO", "api_key") === "here-already" && syncs().length === 0);
  check("a key granted since the last sync is found: the read syncs, then reads again", vault.getSecret("RESEND", "api_key") === "granted-since", JSON.stringify(calls()));
  check("... by ONE sync, forced (an unforced one can decide nothing changed)", syncs().length === 1 && syncs()[0].includes("--force"), JSON.stringify(syncs()));
  check("... which left its stamp beside the session", existsSync(STAMP) && now() - Number(readFileSync(STAMP, "utf8")) < 30);

  check("a key that exists nowhere still answers 4", codeOf(() => vault.getSecret("NOWHERE", "api_key")) === 4);
  check("... and several absent keys in a row pay no second sync within the minute", codeOf(() => vault.getSecret("NOWHERE_EITHER")) === 4 && syncs().length === 1, JSON.stringify(syncs()));
  age();
  check("past the minute, an absent key syncs again before it answers 4", codeOf(() => vault.getSecret("NOWHERE", "api_key")) === 4 && syncs().length === 2, JSON.stringify(syncs()));

  console.log("── A field added since ──");
  patch({ pending: [{ id: "i-1", name: "BREVO", fields: [field("api_key", "here-already"), field("sender", "added-since")] }] });
  age();
  check("a field added to a key since the last sync is found the same way", vault.getSecret("BREVO", "sender") === "added-since" && syncs().length === 3, JSON.stringify(syncs()));
  check("... and the key is still one item, not two", state().items.filter((i) => i.name === "BREVO").length === 1);
  age();
  check("a field that exists nowhere still answers 5", codeOf(() => vault.getSecret("BREVO", "nope")) === 5);

  console.log("── A sync that fails ──");
  patch({ fail: ["sync --force"], pending: [{ id: "i-3", name: "STRIPE", fields: [field("api_key", "out-of-reach")] }] });
  age();
  const stampBefore = readFileSync(STAMP, "utf8");
  check("the answer stays 4, never another error", codeOf(() => vault.getSecret("STRIPE", "api_key")) === 4);
  check("... and a failed sync is never taken for a fresh copy: its stamp does not move", readFileSync(STAMP, "utf8") === stampBefore);
  check("a key that is here is still read, sync or not", vault.getSecret("BREVO", "api_key") === "here-already");
  patch({ fail: [] });
  check("once the sync works again, the next read finds the key", vault.getSecret("STRIPE", "api_key") === "out-of-reach");

  console.log("── The list of the keys ──");
  patch({ pending: [{ id: "i-4", name: "MAPBOX", fields: [field("api_key", "listed-since")] }] });
  age();
  const before = syncs().length;
  const names = vault.listItems().map((i) => i.name);
  check("the list syncs first: a key granted since is in it", names.includes("MAPBOX") && syncs().length === before + 1, names.join(","));
  check("... under the same stamp: a second list within the minute syncs nothing", vault.listItems().length === names.length && syncs().length === before + 1);

  console.log("── An unlock ──");
  rmSync(join(dir, "bw-session"), { force: true });
  patch({ pending: [{ id: "i-5", name: "SENTRY", fields: [field("api_key", "since-the-lock")] }] });
  const said = [];
  const io = {
    t: (key) => key,
    log: (line) => said.push(String(line)),
    maxAttempts: 3,
    promptMasked: async () => "recette-password",
    server: "https://vault.bitwarden.eu",
    probe: async () => true,
  };
  const beforeUnlock = syncs().length;
  let thrown = null;
  try {
    await vault.interactiveUnlock(io);
  } catch (e) {
    thrown = e;
  }
  check("the window opens the vault", thrown === null && vault.sessionStatus() === "unlocked", thrown?.message ?? said.join(" | "));
  check("every unlock syncs, although the stamp is a few seconds old", syncs().length === beforeUnlock + 1, JSON.stringify(syncs()));
  const afterUnlock = syncs().length;
  check("what was granted while the vault was closed is read at once, with no further sync", vault.getSecret("SENTRY", "api_key") === "since-the-lock" && syncs().length === afterUnlock);
  patch({ fail: ["sync --force"] });
  rmSync(join(dir, "bw-session"), { force: true });
  thrown = null;
  try {
    await vault.interactiveUnlock(io);
  } catch (e) {
    thrown = e;
  }
  check("a sync that fails never undoes an unlock", thrown === null && vault.sessionStatus() === "unlocked", thrown?.message ?? "");
  patch({ fail: [] });

  console.log("── What travels ──");
  const argv = readFileSync(join(dir, "argv.log"), "utf8");
  check("the session's token never sat in an argument list, a sync's included", !argv.includes("recette-token") && !argv.includes("recette-password"));

  console.log("── What the module says of it ──");
  const source = readFileSync(join(BITWARDEN, "index.mjs"), "utf8");
  check("the sheet of the module's code says why a read syncs: the local copy", /LOCAL copy/.test(source) && /function refresh\(/.test(source));
  check("the stand-in says what it reproduces: only a forced sync brings back what was granted since", /pending/.test(readFileSync(join(HERE, "fixtures", "fake-bw.mjs"), "utf8")));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures) process.exit(1);
