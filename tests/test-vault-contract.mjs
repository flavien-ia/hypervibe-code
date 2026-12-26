#!/usr/bin/env node
// test-vault-contract.mjs - Conformance recette of the vault contract.
//
// ONE suite, run against EVERY vault module: what the harness promises about
// secrets (exact names, merge on write, honest "absent", no guessing between
// two items, no secret in an argument list) is a property of the contract, so
// it is checked the same way whatever the provider. A new provider is done when
// this suite passes on it.
//
// Subjects: each real module in front of a stand-in CLI that misbehaves the way
// the real one does (fixtures/fake-bw.mjs: fuzzy search, wholesale edit;
// fixtures/fake-op.mjs: concealed values, wholesale edit, a session that can be
// refused), and the in-memory fixture. The next provider joins this list.
//
// No account, no network: every subject works in a temporary folder.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertModule } from "../scripts/stack/contract.mjs";
import { DEFAULT_FIELD, ITEM_NAME, PERSONAL } from "../scripts/vault/contract.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BITWARDEN = join(HERE, "..", "scripts", "vault", "providers", "bitwarden");
const ONEPASSWORD = join(HERE, "..", "scripts", "vault", "providers", "onepassword");
const MEMORY = join(HERE, "fixtures", "stack", "vault", "providers", "memory", "index.mjs");
const load = (file) => import(pathToFileURL(file).href);

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

/** A subject is a module plus the way to put ITS session in a given state:
 *  that part is provider business, the rest of the suite is not. */
const SUBJECTS = [
  {
    name: "bitwarden (module, stand-in CLI)",
    index: join(BITWARDEN, "index.mjs"),
    states: ["unlocked", "locked", "expired"],
    argvLog: true,
    async prepare(dir) {
      const cli = await load(join(BITWARDEN, "cli.mjs"));
      const session = await load(join(BITWARDEN, "session.mjs"));
      cli.useCliForRecette(process.execPath, [join(HERE, "fixtures", "fake-bw.mjs")]);
      session.useSessionFileForRecette(join(dir, "bw-session"));
      process.env.FAKE_BW_DIR = dir;
    },
    setState(dir, state) {
      const now = Math.floor(Date.now() / 1000);
      if (state === "locked") rmSync(join(dir, "bw-session"), { force: true });
      else writeFileSync(join(dir, "bw-session"), [state === "expired" ? now - 13 * 3600 : now, "recette-token"].join("\n"));
    },
  },
  {
    name: "1password (module, stand-in CLI)",
    index: join(ONEPASSWORD, "index.mjs"),
    states: ["unlocked", "locked", "expired"],
    argvLog: true,
    async prepare(dir) {
      const cli = await load(join(ONEPASSWORD, "cli.mjs"));
      const session = await load(join(ONEPASSWORD, "session.mjs"));
      cli.useCliForRecette(process.execPath, [join(HERE, "fixtures", "fake-op.mjs")]);
      cli.useConfigForRecette({ account: "recette.1password.eu", space: "Hypervibe", auth: "session" });
      session.useSessionFileForRecette(join(dir, "op-session"));
      process.env.FAKE_OP_DIR = dir;
    },
    setState(dir, state) {
      if (state === "locked") rmSync(join(dir, "op-session"), { force: true });
      else writeFileSync(join(dir, "op-session"), JSON.stringify({ name: "OP_SESSION_recette", token: state === "expired" ? "a-token-no-longer-accepted" : "recette-token" }));
    },
  },
  {
    name: "memory (fixture)",
    index: MEMORY,
    states: ["unlocked", "locked", "expired"],
    argvLog: false,
    async prepare(dir) {
      process.env.HYPERVIBE_VAULT_MEMORY_DIR = dir;
    },
    setState(dir, state) {
      writeFileSync(join(dir, "state"), state);
    },
  },
];

const codeOf = (fn) => { try { fn(); return 0; } catch (e) { return e.code ?? -1; } };

/** Values a vault must give back byte for byte. Each of them has broken a
 *  shell, a JSON encoder or a CLI argument parser somewhere. */
const AWKWARD = {
  quotes: `it's "quoted" and \`ticked\``,
  dollars: "pa$$word $(not run) ${HOME}",
  backslashes: "C:\\Users\\First Last\\key",
  leadingDash: "--not-an-option",
  spaces: "  padded  ",
  newlines: "line one\nline two\r\nline three",
  accents: "clé privée, déjà vu, cœur, Ω, 日本",
  json: JSON.stringify({ type: "service_account", private_key: "-----BEGIN KEY-----\nabc\n-----END KEY-----\n" }),
  long: "x".repeat(8192),
};
/** Secrets the suite writes, looked for afterwards in every argument list the CLI received. */
const SECRETS = ["tok-1", "tok-2", "admin-key", "inference-key", "pa$$word", "--not-an-option", "BEGIN KEY"];

for (const subject of SUBJECTS) {
  console.log(`\n══ ${subject.name} ══`);
  const dir = mkdtempSync(join(tmpdir(), "hv-vault-"));
  try {
    await subject.prepare(dir);
    const vault = await load(subject.index);

    console.log("── Shape ──");
    const problems = assertModule(vault, PERSONAL);
    check("the module conforms to the personal contract", problems.length === 0, problems.join(" | "));
    check("the item-name rule is the contract's", ITEM_NAME.test("QONTO_HYPER_WISDOM") && !ITEM_NAME.test("a-b"));
    check("the module brings the sentences of its own window, or none", vault.strings === undefined || (typeof vault.strings.en === "object" && typeof vault.strings.fr === "object"));
    // Decision 20: the facade's sweep asks every module, at the start of a session. With no session
    // here, nothing is ended, and the answer comes at once, in the contract's shape.
    const swept = (() => { try { return vault.sweep(); } catch (e) { return { thrown: e.message }; } })();
    check("sweep answers at once, in the contract's shape, and throws nothing (decision 20)", swept?.action === "none" || (swept?.action === "ending" && typeof swept.message === "string"), JSON.stringify(swept));
    // Final review 1.12: the common verb answers {clis, secrets}, like every other module's.
    const needs = typeof vault.requirements === "function" ? vault.requirements() : null;
    const tools = vault.meta?.cli ? [vault.meta.cli] : [];
    check("requirements answers the common shape, {clis, secrets}: the vault's own tool, and no key (1.12)", Boolean(needs) && !Array.isArray(needs) && Array.isArray(needs.clis) && needs.clis.length === tools.length && needs.clis.every((c, i) => c.name === tools[i]) && Array.isArray(needs.secrets) && needs.secrets.length === 0, JSON.stringify(needs));

    console.log("── Locked: nothing is readable, nothing is guessed ──");
    subject.setState(dir, "locked");
    check("status says locked", vault.sessionStatus() === "locked");
    check("a read answers 2", codeOf(() => vault.getSecret("ANYTHING")) === 2);
    check("a write answers 2", codeOf(() => vault.putItem("ANYTHING", [{ name: "value", value: "x", type: "secret" }])) === 2);
    check("a deletion answers 2", codeOf(() => vault.deleteSecret("ANYTHING")) === 2);
    check("the inventory answers 2 (29/11/2026)", codeOf(() => vault.listItems()) === 2);
    if (subject.states.includes("expired")) {
      subject.setState(dir, "expired");
      check("status says expired", vault.sessionStatus() === "expired");
      // A vault whose session ends on a timer locks it on the way (decision 20): the next read then
      // finds it locked. Each of these checks starts from an expired session.
      subject.setState(dir, "expired");
      check("a read answers 3", codeOf(() => vault.getSecret("ANYTHING")) === 3);
    }

    console.log("── Unlocked: create, read, merge ──");
    subject.setState(dir, "unlocked");
    check("status says unlocked", vault.sessionStatus() === "unlocked");
    check("an absent item answers 4", codeOf(() => vault.getSecret("CLOUDFLARE")) === 4);
    check("a first write creates", vault.putItem("CLOUDFLARE", [{ name: "api_token", value: "tok-1", type: "secret" }, { name: "account_id", value: "acc-1", type: "text" }], { service: "Cloudflare" }) === "created");
    check("the value comes back", vault.getSecret("CLOUDFLARE", "api_token") === "tok-1");
    check("a text field comes back too", vault.getSecret("CLOUDFLARE", "account_id") === "acc-1");
    check("an absent field answers 5", codeOf(() => vault.getSecret("CLOUDFLARE", "nope")) === 5);
    check(`the default field is "${DEFAULT_FIELD}"`, codeOf(() => vault.getSecret("CLOUDFLARE")) === 5);
    check("a second write updates", vault.putItem("CLOUDFLARE", [{ name: "zone_id", value: "zone-1", type: "text" }]) === "updated");
    check("and MERGES: the fields it did not mention are still there", vault.getSecret("CLOUDFLARE", "api_token") === "tok-1" && vault.getSecret("CLOUDFLARE", "account_id") === "acc-1");
    vault.putItem("CLOUDFLARE", [{ name: "api_token", value: "tok-2", type: "secret" }]);
    check("a field written again takes the new value", vault.getSecret("CLOUDFLARE", "api_token") === "tok-2");
    check("and leaves its neighbours alone", vault.getSecret("CLOUDFLARE", "zone_id") === "zone-1");

    console.log("── A name resolves exactly ──");
    vault.putItem("OPENAI_ADMIN", [{ name: "api_key", value: "admin-key", type: "secret" }]);
    check("asking for a prefix of another item answers 4, never the neighbour", codeOf(() => vault.getSecret("OPENAI", "api_key")) === 4);
    vault.putItem("OPENAI", [{ name: "api_key", value: "inference-key", type: "secret" }]);
    check("both items then answer for themselves", vault.getSecret("OPENAI", "api_key") === "inference-key" && vault.getSecret("OPENAI_ADMIN", "api_key") === "admin-key");
    for (const bad of ["bad name", "a-b", "../x", "", "NAME;rm"]) {
      check(`an item name like ${JSON.stringify(bad)} is refused`, codeOf(() => vault.getSecret(bad)) === 1 && codeOf(() => vault.putItem(bad, [])) === 1 && codeOf(() => vault.deleteSecret(bad)) === 1);
    }

    console.log("── Values come back byte for byte ──");
    vault.putItem("AWKWARD", Object.entries(AWKWARD).map(([name, value]) => ({ name, value, type: "secret" })));
    for (const [name, value] of Object.entries(AWKWARD)) {
      check(`round trip: ${name}`, vault.getSecret("AWKWARD", name) === value);
    }

    console.log("── The inventory: names, never a value (29/11/2026) ──");
    const inventory = vault.listItems();
    const listed = JSON.stringify(inventory);
    const cf = inventory.find((i) => i.name === "CLOUDFLARE");
    check("the inventory lists every item, sorted by name", inventory.map((i) => i.name).join(",") === ["AWKWARD", "CLOUDFLARE", "OPENAI", "OPENAI_ADMIN"].join(","), inventory.map((i) => i.name).join(","));
    check("each item says its fields by name, secret or text, and its service", Boolean(cf) && cf.service === "Cloudflare" && cf.fields.some((f) => f.name === "api_token" && f.secret === true) && cf.fields.some((f) => f.name === "account_id" && f.secret === false) && cf.fields.some((f) => f.name === "zone_id"), JSON.stringify(cf));
    check("each item has the contract's shape", inventory.every((i) => typeof i.name === "string" && (i.folder === null || typeof i.folder === "string") && (i.service === null || typeof i.service === "string") && Array.isArray(i.fields) && (i.updated === null || typeof i.updated === "string")));
    check("no value appears in the inventory", ![...SECRETS, "acc-1", "zone-1", "tok-2", ...Object.values(AWKWARD).filter((v) => v.trim().length > 4)].some((s) => listed.includes(JSON.stringify(s).slice(1, -1))));

    console.log("── Deletion ──");
    vault.deleteSecret("OPENAI");
    check("a deleted item answers 4", codeOf(() => vault.getSecret("OPENAI", "api_key")) === 4);
    check("its neighbour is untouched", vault.getSecret("OPENAI_ADMIN", "api_key") === "admin-key");
    check("deleting what is absent answers 4", codeOf(() => vault.deleteSecret("OPENAI")) === 4);

    console.log("── Setup ──");
    check("ensureCli answers OK, INSTALLED or ERROR: <reason>", /^(OK|INSTALLED.*|ERROR: .+)$/.test(String(await vault.ensureCli())));
    const who = vault.status();
    check("status() says whether an account is connected, without unlocking anything", typeof who.signedIn === "boolean" && "account" in who);

    if (subject.argvLog) {
      console.log("── A secret never sits in an argument list ──");
      const log = existsSync(join(dir, "argv.log")) ? readFileSync(join(dir, "argv.log"), "utf8") : "";
      const calls = log.split("\n").filter(Boolean).map((line) => JSON.parse(line));
      check("the CLI was really driven through its arguments", calls.length > 20);
      // An encoded payload is still the secret: every argument that looks encoded is decoded too.
      const seen = calls.flat().flatMap((arg) => (/^[A-Za-z0-9+/]{16,}={0,2}$/.test(arg) ? [arg, Buffer.from(arg, "base64").toString("utf8")] : [arg]));
      const leaked = SECRETS.filter((s) => seen.some((arg) => arg.includes(s)));
      check("none of the secrets written above appears in any of them, encoded or not", leaked.length === 0, leaked.join(", "));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── Bitwarden: an expired session ends for real (decision 20, 23/10/2026) ─────
// Until the corrective 3.4.16 the session's limit was a rule of the scripts only: nothing ran
// `bw lock`, and the token kept opening the vault. The read that finds the session over locks it:
// `bw lock`, the token in its environment, never in its arguments, then the file removed.
{
  console.log("\n══ bitwarden: an expired session ends for real ══");
  const dir = mkdtempSync(join(tmpdir(), "hv-vault-bw-lock-"));
  try {
    const subject = SUBJECTS.find((s) => s.name.startsWith("bitwarden"));
    await subject.prepare(dir);
    const vault = await load(subject.index);
    const locks = () => (existsSync(join(dir, "state.json")) ? JSON.parse(readFileSync(join(dir, "state.json"), "utf8")).locks ?? [] : []);
    const argv = () => (existsSync(join(dir, "argv.log")) ? readFileSync(join(dir, "argv.log"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
    subject.setState(dir, "unlocked");
    check("a session still valid is never locked by a read", codeOf(() => vault.getSecret("ABSENT")) === 4 && locks().length === 0 && existsSync(join(dir, "bw-session")));
    subject.setState(dir, "expired");
    let thrown = null;
    try {
      vault.getSecret("ANYTHING");
    } catch (e) {
      thrown = e;
    }
    check("an expired session: the read answers 3, and says it locked the vault", thrown?.code === 3 && /locked/.test(thrown.message) && !thrown.message.includes("recette-token"), thrown?.message);
    check("... bw lock ran once, with the session in its environment", locks().length === 1 && locks()[0].session === true, JSON.stringify(locks()));
    check("... never with the token in its arguments", argv().some((a) => a[0] === "lock") && !argv().some((a) => a.some((x) => String(x).includes("recette-token"))));
    check("... the session's file is gone, and the next read says locked (2), without running bw again", !existsSync(join(dir, "bw-session")) && codeOf(() => vault.getSecret("ANYTHING")) === 2 && vault.sessionStatus() === "locked" && locks().length === 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── Bitwarden: doubles, and a listing that fails ─────────────────────
// Revue finale 1.9 (21/10/2026): the module read the FIRST item of a name while it wrote into the
// organisation's one, and took a listing that failed for "nothing there" (a second item, a second
// folder). A personal item and an organisation's item of the same name: the organisation's answers,
// as for a write; two of the organisation: an error, never a guess. A deletion through the person's
// side only ever reaches a personal item.
{
  console.log("\n══ bitwarden: doubles, and a listing that fails ══");
  const dir = mkdtempSync(join(tmpdir(), "hv-vault-bw-"));
  try {
    const subject = SUBJECTS.find((s) => s.name.startsWith("bitwarden"));
    await subject.prepare(dir);
    subject.setState(dir, "unlocked");
    const vault = await load(subject.index);
    const stateFile = join(dir, "state.json");
    const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
    const patch = (fn) => { const s = state(); fn(s); writeFileSync(stateFile, JSON.stringify(s)); };
    vault.putItem("PAGESPEED", [{ name: "api_key", value: "personnelle", type: "secret" }]);
    patch((s) => {
      s.organizations = [{ id: "org-1", name: "Organisation de recette", type: 2 }];
      s.items.push({ id: "org-pagespeed", organizationId: "org-1", collectionIds: ["c-partage"], type: 2, name: "PAGESPEED", fields: [{ name: "api_key", value: "organisation", type: 1 }] });
    });
    check("a personal item and an organisation's item of the same name: the organisation's answers, as for a write", vault.getSecret("PAGESPEED", "api_key") === "organisation");
    patch((s) => s.items.push({ id: "org-pagespeed-2", organizationId: "org-1", collectionIds: ["c-projet"], type: 2, name: "PAGESPEED", fields: [{ name: "api_key", value: "autre", type: 1 }] }));
    check("two of the organisation's items of that name: an error, never a guess", codeOf(() => vault.getSecret("PAGESPEED", "api_key")) === 1);
    patch((s) => s.items.push({ id: "perso-2", organizationId: null, folderId: null, type: 2, name: "SEUL", fields: [{ name: "value", value: "a", type: 1 }] }, { id: "perso-3", organizationId: null, folderId: null, type: 2, name: "SEUL", fields: [{ name: "value", value: "b", type: 1 }] }));
    check("two personal items of that name: an error too", codeOf(() => vault.getSecret("SEUL")) === 1);
    vault.deleteSecret("PAGESPEED");
    const left = state().items.filter((i) => i.name === "PAGESPEED");
    check("a deletion on the person's side removes the personal item alone, never an organisation's", left.length === 2 && left.every((i) => i.organizationId === "org-1"));
    check("with no personal item of that name left, it answers 4 and the organisation's items stay", codeOf(() => vault.deleteSecret("PAGESPEED")) === 4 && state().items.filter((i) => i.name === "PAGESPEED").length === 2);
    // Enterprise bench, 06/11/2026: the management key (personal, management_key) and a project's
    // AI key filed under the same name in the organisation (api_key). Each read finds its own item,
    // and renewing the management key never lands in the project's item.
    vault.putItem("OPENROUTER", [{ name: "management_key", value: "gestion", type: "secret" }]);
    patch((s) => s.items.push({ id: "org-openrouter", organizationId: "org-1", collectionIds: ["c-projet"], type: 2, name: "OPENROUTER", fields: [{ name: "api_key", value: "cle-du-projet", type: 1 }] }));
    check("a personal item and an organisation's item of that name, each with its own field: each read finds its own", vault.getSecret("OPENROUTER", "management_key") === "gestion" && vault.getSecret("OPENROUTER", "api_key") === "cle-du-projet");
    vault.putItem("OPENROUTER", [{ name: "management_key", value: "gestion-2", type: "secret" }]);
    const projet = state().items.find((i) => i.id === "org-openrouter");
    check("... renewing the field lands in the item that carries it, never in the other one", vault.getSecret("OPENROUTER", "management_key") === "gestion-2" && projet.fields.length === 1 && projet.fields[0].name === "api_key" && state().items.filter((i) => i.name === "OPENROUTER").length === 2);
    check("... a field neither carries still answers 5, from the organisation's item", codeOf(() => vault.getSecret("OPENROUTER", "autre")) === 5);
    patch((s) => s.items.push({ id: "org-openrouter-2", organizationId: "org-1", collectionIds: ["c-admin"], type: 2, name: "OPENROUTER", fields: [{ name: "management_key", value: "gestion-org", type: 1 }] }));
    check("... the organisation's item still wins among those that carry the field", vault.getSecret("OPENROUTER", "management_key") === "gestion-org");
    const items = state().items.length;
    patch((s) => { s.fail = ["list items"]; });
    check("a listing of the items that fails: the write is refused (1), nothing is created", codeOf(() => vault.putItem("NOUVELLE", [{ name: "value", value: "x", type: "secret" }])) === 1 && state().items.length === items);
    const folders = state().folders.length;
    patch((s) => { s.fail = ["list folders"]; });
    check("a listing of the folders that fails: refused too, no second folder", codeOf(() => vault.putItem("NOUVELLE", [{ name: "value", value: "x", type: "secret" }])) === 1 && state().folders.length === folders && state().items.length === items);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 1Password: what is particular to it ──────────────────────────────
{
  console.log("\n══ 1password: concealed values, the space, the way an item is kept ══");
  const dir = mkdtempSync(join(tmpdir(), "hv-vault-op-"));
  try {
    const cli = await load(join(ONEPASSWORD, "cli.mjs"));
    const session = await load(join(ONEPASSWORD, "session.mjs"));
    cli.useCliForRecette(process.execPath, [join(HERE, "fixtures", "fake-op.mjs")]);
    cli.useConfigForRecette({ account: "recette.1password.eu", space: "Hypervibe", auth: "session" });
    session.useSessionFileForRecette(join(dir, "op-session"));
    process.env.FAKE_OP_DIR = dir;
    writeFileSync(join(dir, "op-session"), JSON.stringify({ name: "OP_SESSION_recette", token: "recette-token" }));
    const vault = await load(join(ONEPASSWORD, "index.mjs"));
    const state = () => JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
    const patch = (extra) => writeFileSync(join(dir, "state.json"), JSON.stringify({ ...state(), ...extra }));

    check("reading before the space exists answers 4, not an error", codeOf(() => vault.getSecret("NEON", "api_key")) === 4);
    vault.putItem("NEON", [{ name: "api_key", value: "neon-secret", type: "secret" }, { name: "org_id", value: "org-1", type: "text" }], { service: "Neon" });
    check("the space is created on the first write", state().vaults.some((v) => v.name === "Hypervibe"));
    const item = state().items.find((i) => i.title === "NEON");
    check("the item is a secure note, tagged for the harness", item?.category === "SECURE_NOTE" && item.tags.includes("hypervibe"));
    check("a secret is a concealed field, a text a plain one", item.fields.find((f) => f.label === "api_key").type === "CONCEALED" && item.fields.find((f) => f.label === "org_id").type === "STRING");
    check("the service is kept in the notes", item.fields.find((f) => f.purpose === "NOTES")?.value === "Service: Neon");

    // The CLI conceals a secret unless asked otherwise, and its edit replaces the item:
    // a merge that sent the placeholder back would destroy the key it did not mean to touch.
    vault.putItem("NEON", [{ name: "region", value: "eu-central-1", type: "text" }]);
    check("a merge keeps the REAL value of the secret it does not rewrite", vault.getSecret("NEON", "api_key") === "neon-secret");
    check("the field keeps its identity across an update", state().items.find((i) => i.title === "NEON").fields.find((f) => f.label === "api_key").id === item.fields.find((f) => f.label === "api_key").id);

    patch({ ignoreReveal: true });
    const before = JSON.stringify(state().items);
    check("a CLI that conceals in spite of --reveal: the write is refused", codeOf(() => vault.putItem("NEON", [{ name: "note", value: "x", type: "text" }])) === 1);
    check("and the item is left exactly as it was", JSON.stringify(state().items) === before);
    patch({ ignoreReveal: false });

    const parse = session.parseSignin;
    check("the session printed for sh is understood", parse('export OP_SESSION_abc123="tok"')?.name === "OP_SESSION_abc123" && parse('export OP_SESSION_abc123="tok"').token === "tok");
    check("the one printed for PowerShell too", parse('$Env:OP_SESSION_abc123 = "tok"')?.token === "tok");
    check("and the one printed for fish", parse('set -x OP_SESSION_abc123 "tok"')?.token === "tok");
    check("a shell that does not quote is understood as well", parse("set OP_SESSION_abc123=tok\r\n")?.token === "tok" && parse("export OP_SESSION_abc123='tok'")?.token === "tok");
    check("what surrounds the line is ignored", parse('# comment\nexport OP_SESSION_abc123="tok"\n# Run eval $(op signin)')?.name === "OP_SESSION_abc123");
    check("anything else is no session", parse("Enter the password for recette@example.test:") === null);
    writeFileSync(join(dir, "op-session"), "{ not json");
    check("an unreadable session file is a closed vault, not a crash", vault.sessionStatus() === "locked");

    console.log("── A deletion can be undone ──");
    writeFileSync(join(dir, "op-session"), JSON.stringify({ name: "OP_SESSION_recette", token: "recette-token" }));
    vault.deleteSecret("NEON");
    check("a deleted item leaves every listing", codeOf(() => vault.getSecret("NEON", "api_key")) === 4);
    check("and sits in the archive, with its fields, for the person to restore", state().archive.some((i) => i.title === "NEON" && i.fields.some((f) => f.label === "api_key" && f.value === "neon-secret")));

    console.log("── Nothing foreign in the environment of the CLI ──");
    const foreign = { OP_SERVICE_ACCOUNT_TOKEN: "ops_x", OP_CONNECT_HOST: "http://localhost:8080", OP_CONNECT_TOKEN: "x", OP_INCLUDE_ARCHIVE: "true" };
    Object.assign(process.env, foreign);
    rmSync(join(dir, "env.log"), { force: true });
    vault.putItem("RENDER", [{ name: "api_key", value: "render-secret", type: "secret" }]);
    const envs = readFileSync(join(dir, "env.log"), "utf8").split("\n").filter(Boolean);
    check("another identity or the archive never reach the CLI", envs.length > 3 && envs.every((line) => line === "[]"), envs.find((line) => line !== "[]") ?? "");
    for (const name of Object.keys(foreign)) delete process.env[name];

    console.log("── The window frames the questions of 1Password's own tool, asked once ──");
    // A window whose person answers the TOOL's prompts (the stand-in's "typed" queue): what
    // the window said, asked itself, and how often it cleared itself is recorded.
    const window = (flags = {}) => {
      const said = [];
      const asked = [];
      let cleared = 0;
      const ask = (key) => { asked.push(key); return Promise.resolve(""); };
      return { said, asked, cleared: () => cleared, io: { log: (m) => said.push(String(m)), t: (key) => key, maxAttempts: 3, flags, promptVisible: ask, promptMasked: ask, clear: () => { cleared += 1; } } };
    };
    const tryWindow = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };
    const signIns = () => readFileSync(join(dir, "argv.log"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((argv) => argv[0] === "signin" || (argv[0] === "account" && argv[1] === "add")).length;
    const typed = (...entries) => patch({ typed: entries });
    const sessionFile = () => (existsSync(join(dir, "op-session")) ? JSON.parse(readFileSync(join(dir, "op-session"), "utf8")) : {});
    const PASSWORD = "recette-password";
    const KEY = "A3-RECETT-EAAAAA-AAAAA-AAAAA-AAAAA-AAAAA";
    const NEW_KEY = "A3-NEWKEY-BBBBBB-BBBBB-BBBBB-BBBBB-BBBBB";

    rmSync(join(dir, "op-session"), { force: true });
    check("before the window, the vault is closed", vault.sessionStatus() === "locked");
    let callsBefore = signIns();
    const opened = window();
    await tryWindow(() => vault.interactiveUnlock(opened.io));
    check("after it, the vault is open", vault.sessionStatus() === "unlocked" && vault.getSecret("RENDER", "api_key") === "render-secret");
    check("the tool asked for the password ONCE, and the window said beforehand that nothing shows", signIns() - callsBefore === 1 && opened.said.includes("typePassword"));
    check("the window asked nothing itself: never a double entry", opened.asked.length === 0);
    check("the token went to the session file", sessionFile().token === "recette-token");
    check("and into nothing the window said", !opened.said.join("\n").includes("recette-token"));
    check("an unlock shows no secret: the window is not cleared", opened.cleared() === 0);

    rmSync(join(dir, "op-session"), { force: true });
    typed({ password: "a typo" }, { password: PASSWORD });
    callsBefore = signIns();
    const typo = window();
    await tryWindow(() => vault.interactiveUnlock(typo.io));
    check("a wrong password: the tool asks again, and the right one opens", vault.sessionStatus() === "unlocked" && signIns() - callsBefore === 2 && typo.said.includes("signInRetry"));

    rmSync(join(dir, "op-session"), { force: true });
    typed({ password: "no" }, { password: "still no" }, { password: "never" });
    const refused = window();
    const gaveUp = await tryWindow(() => vault.interactiveUnlock(refused.io));
    check("three wrong passwords, then the window gives up", gaveUp?.message === "signInFailedFinal" && refused.said.filter((m) => m === "signInRetry").length === 2);
    check("and leaves no session behind", !existsSync(join(dir, "op-session")) && vault.sessionStatus() === "locked");

    patch({ twoFactor: "246810" });
    typed({ password: PASSWORD, code: "246810" });
    const twoStep = window();
    await tryWindow(() => vault.interactiveUnlock(twoStep.io));
    check("with two-step verification the tool asks the code itself: the window has nothing to add", vault.sessionStatus() === "unlocked" && twoStep.asked.length === 0);
    patch({ twoFactor: null });

    patch({ cliAccounts: [], storedKey: null, typed: [] });
    rmSync(join(dir, "op-session"), { force: true });
    check("no account known to the CLI: status() says the vault was never set up here", vault.status().signedIn === false);
    const tooEarly = await tryWindow(() => vault.interactiveUnlock(window().io));
    check("unlocking before any sign-in is refused with the reason", tooEarly?.message === "notSignedIn");
    typed({ key: KEY, password: PASSWORD });
    callsBefore = signIns();
    const first = window();
    await tryWindow(() => vault.interactiveLogin(first.io));
    check("the first sign-in adds the account AND opens the vault in ONE call of the tool: one password", signIns() - callsBefore === 1 && state().cliAccounts.length === 1 && vault.sessionStatus() === "unlocked");
    check("the window said beforehand what the tool would ask, and asked nothing itself", first.said.includes("addingAccount") && first.asked.length === 0);
    check("then cleared itself: the Secret Key the tool showed leaves the screen", first.cleared() === 1);
    check("status() then names the account", vault.status().signedIn === true && vault.status().account === "recette@example.test");
    rmSync(join(dir, "op-session"), { force: true });
    check("a CLOSED vault whose account the CLI knows is still 'set up', although the CLI writes the address with its protocol", vault.sessionStatus() === "locked" && vault.status().signedIn === true && vault.status().server === "https://recette.1password.eu");

    console.log("── A Secret Key regenerated since ──");
    patch({ secretKey: NEW_KEY });
    const stale = window();
    const staleEnd = await tryWindow(() => vault.interactiveUnlock(stale.io));
    check("the copy kept on this machine is stale: the right password no longer opens", staleEnd?.message === "signInFailedFinal" && vault.sessionStatus() === "locked");
    typed({ key: "A3-TYPOED-CCCCCC-CCCCC-CCCCC-CCCCC-CCCCC", password: PASSWORD }, { key: NEW_KEY, password: PASSWORD });
    const again = window({ again: "true" });
    await tryWindow(() => vault.interactiveLogin(again.io));
    check("login --again forgets that copy and connects the account again, with the new key", vault.sessionStatus() === "unlocked" && again.said.includes("forgotten") && again.said.includes("addingAccount") && state().cliAccounts.length === 1);
    check("a mistyped key is asked again, and the window is cleared after EVERY try, failed ones included", again.said.includes("addRetry") && again.cleared() === 2);
    const argvLog = readFileSync(join(dir, "argv.log"), "utf8");
    check("neither a Secret Key nor the password ever sat in an argument list", ![KEY, NEW_KEY, PASSWORD].some((secret) => argvLog.includes(secret)));

    cli.useConfigForRecette({ account: "ailleurs.1password.com", space: "Hypervibe", auth: "session" });
    rmSync(join(dir, "op-session"), { force: true });
    check("another account known to the CLI does not make THIS vault set up", vault.status().signedIn === false);

    console.log("── The two ways of being signed in do not leak into each other ──");
    cli.useConfigForRecette({ account: "recette.1password.eu", space: "Hypervibe", auth: "session" });
    patch({ appAuthorised: true });
    check("session way: the application's authorisation is not used", vault.sessionStatus() === "locked");
    cli.useConfigForRecette({ account: "recette.1password.eu", space: "Hypervibe", auth: "app" });
    check("app way: it is, and no token is needed", vault.sessionStatus() === "unlocked" && vault.getSecret("RENDER", "api_key") === "render-secret");
    patch({ appAuthorised: false });
    writeFileSync(join(dir, "op-session"), JSON.stringify({ name: "OP_SESSION_recette", token: "recette-token" }));
    check("app way: a token left on disk is not used, and closed is never called expired", vault.sessionStatus() === "locked" && codeOf(() => vault.getSecret("RENDER", "api_key")) === 2);
    rmSync(join(dir, "op-session"), { force: true });
    const viaApp = window();
    await vault.interactiveUnlock(viaApp.io);
    check("app way: the window lets the application authorise, and writes no token", vault.sessionStatus() === "unlocked" && !existsSync(join(dir, "op-session")));

    console.log("── The sign-in address ──");
    cli.useConfigForRecette(null);
    const previous = process.env.HYPERVIBE_STACK_HOME;
    process.env.HYPERVIBE_STACK_HOME = dir;
    mkdirSync(join(dir, ".hypervibe"), { recursive: true });
    writeFileSync(join(dir, ".hypervibe", "stack.json"), JSON.stringify({ vault: { provider: "onepassword", account: " https://Equipe.1Password.EU/ ", space: "Cles", auth: "app" } }));
    const read = cli.config();
    check("it is read from the machine manifest, tidied", read.account === "equipe.1password.eu" && read.space === "Cles" && read.auth === "app");
    writeFileSync(join(dir, ".hypervibe", "stack.json"), JSON.stringify({ vault: "onepassword" }));
    const bare = cli.config();
    check("with nothing said: no account forced, the space Hypervibe, the session way", bare.account === null && bare.space === "Hypervibe" && bare.auth === "session");
    if (previous === undefined) delete process.env.HYPERVIBE_STACK_HOME;
    else process.env.HYPERVIBE_STACK_HOME = previous;
  } catch (e) {
    // A module that breaks halfway must show up as a failed check with its reason, never
    // as a recette that stops without a verdict.
    check("the 1Password block runs to its end", false, e?.message ?? String(e));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── What the window that collects a project's keys tells its reader ─────
{
  console.log("\n══ the key window's summary ══");
  const { pushSummary } = await load(join(HERE, "..", "scripts", "vault", "push-summary.mjs"));
  const online = pushSummary("[env] Updated .env (1 var)\n[host] Pushing to Hébergeur (mon-site).\n  CLE  production:✅");
  check("values that went online: said so, the host named from the helper's own line", online.key === "collectSavedHost" && online.host === "Hébergeur", JSON.stringify(online));
  const previews = pushSummary("[host] You may not publish to production: the variables went to the previews.\n[host] Pushed to Hébergeur (previews only), sealed through the repository orga/site.");
  check("a collaborator without the right to publish: the previews only, relayed", previews.key === "collectSavedPreviews" && previews.host === "Hébergeur", JSON.stringify(previews));
  const published = pushSummary("[host] Pushed to Hébergeur (production, preview), sealed through the repository orga/site.");
  check("... who may publish: online", published.key === "collectSavedHost", JSON.stringify(published));
  const local = pushSummary("[host] No site is recorded for this project nor linked in its folder. Skipping the hosting.\n✅ Pushed 1 env var to local .env only.");
  check("a folder linked to no site: the .env only, never a host", local.key === "collectSavedLocal" && local.host === "", JSON.stringify(local));
  const { makeT } = await load(join(HERE, "..", "scripts", "vault", "i18n.mjs"));
  const phrases = ["en", "fr"].map((lang) => makeT(lang, {})("collectSavedPreviews", { names: "CLE", host: "Hébergeur" }));
  check("the summary of the previews exists in both languages", phrases.every((p) => p.includes("CLE") && p.includes("Hébergeur") && !p.includes("collectSavedPreviews")), phrases.join(" | "));
  const aside = ["en", "fr"].map((lang) => makeT(lang, {})("collectWhereFile", { file: ".env.ci-key" }));
  check("... and so does what the window says BEFORE a value is typed when it is kept aside in a file", aside.every((p) => p.includes(".env.ci-key") && !p.includes("collectWhereFile")), aside.join(" | "));
}

// ── The facade's command line, on a module it did not choose ─────────
{
  console.log("\n══ the facade's command line ══");
  const dir = mkdtempSync(join(tmpdir(), "hv-vault-cli-"));
  const previousHome = process.env.HYPERVIBE_STACK_HOME;
  try {
    process.env.HYPERVIBE_VAULT_MEMORY_DIR = dir;
    process.env.HYPERVIBE_STACK_HOME = dir; // `use` writes the machine manifest: never the real one
    const memory = await load(MEMORY);
    const { runCli, vaultInfo } = await load(join(HERE, "..", "scripts", "vault", "vault.mjs"));
    const run = async (argv, { chosen = memory } = {}) => {
      let text = "";
      let errors = "";
      const sink = (into) => new Writable({
        write(chunk, _enc, done) {
          if (into === "out") text += chunk; else errors += chunk;
          done();
        },
      });
      const code = await runCli(argv, { module: chosen, stdout: sink("out"), stderr: sink("err") });
      return { code, text, errors };
    };
    writeFileSync(join(dir, "state"), "locked");
    check("status prints the bare word every skill already parses", (await run(["status"])).text === "locked");
    check("a read on a locked vault exits 2", (await run(["get", "X"])).code === 2);
    writeFileSync(join(dir, "state"), "unlocked");
    memory.putItem("CLOUDFLARE", [{ name: "api_token", value: "tok", type: "secret" }]);
    const got = await run(["get", "CLOUDFLARE", "api_token"]);
    check("get prints the value alone, with no newline, and exits 0", got.code === 0 && got.text === "tok");
    check("an absent item exits 4", (await run(["get", "NOPE"])).code === 4);
    check("an absent field exits 5", (await run(["get", "CLOUDFLARE", "nope"])).code === 5);
    const json = JSON.parse((await run(["status", "--json"])).text);
    check("status --json names the vault, so a skill never hardcodes it", json.status === "unlocked" && json.provider === "memory" && typeof json.displayName === "string");
    check("install prints the status token and exits 0", (await run(["install"])).text === "OK");
    const account = JSON.parse((await run(["account"])).text);
    check("account says whether someone is signed in, without unlocking anything", account.signedIn === true && typeof account.account === "string");
    const removed = await run(["delete", "CLOUDFLARE"]);
    check("delete removes and says so", removed.code === 0 && (await run(["get", "CLOUDFLARE", "api_token"])).code === 4);
    const bare = await run([]);
    check("no subcommand exits 1 with the usage", bare.code === 1 && /Usage/.test(bare.errors));
    check("get without an item exits 1", (await run(["get"])).code === 1);
    check("with no manifest, the facade itself resolves today's vault", vaultInfo().provider === "bitwarden");
    // Revue finale 6.41: a script tells a closed vault from one never set up on this machine
    // (setup-2fa.mjs writes a secret into a file only in the second case). On the stand-in CLI,
    // which the module of the facade answers through in this process.
    const { vaultAccount } = await load(join(HERE, "..", "scripts", "vault", "vault.mjs"));
    const previousFake = process.env.FAKE_BW_DIR;
    process.env.FAKE_BW_DIR = dir;
    writeFileSync(join(dir, "state.json"), JSON.stringify({ status: { status: "unauthenticated", serverUrl: null } }));
    check("vaultAccount: no account on this machine says signedIn false, without unlocking anything (6.41)", vaultAccount().signedIn === false);
    writeFileSync(join(dir, "state.json"), JSON.stringify({ status: { status: "locked", userEmail: "compte@example.test", serverUrl: "https://vault.bitwarden.eu" } }));
    check("... a closed vault with its account says signedIn true, and which account (6.41)", vaultAccount().signedIn === true && vaultAccount().account === "compte@example.test");
    if (previousFake === undefined) delete process.env.FAKE_BW_DIR;
    else process.env.FAKE_BW_DIR = previousFake;

    console.log("── Choosing the vault ──");
    const listed = JSON.parse((await run(["providers"])).text);
    check("providers lists the modules this harness ships, with the name to say", listed.available.some((p) => p.provider === "bitwarden" && p.displayName === "Bitwarden") && listed.available.some((p) => p.provider === "onepassword" && p.displayName === "1Password"));
    check("and the one in use", listed.current === "bitwarden");
    check("every module keeps a person's own keys", listed.available.every((p) => p.sides.includes("personal")));

    // The choice itself is exercised on stand-in modules, so that this suite says the same
    // thing in every harness, whatever sides the real modules carry there.
    const standIns = (name, modules) => {
      const root = join(dir, name);
      for (const [provider, files] of Object.entries(modules)) {
        mkdirSync(join(root, provider), { recursive: true });
        for (const file of files) writeFileSync(join(root, provider, file), `export const meta = { provider: "${provider}", displayName: "${provider.toUpperCase()}" };\n`);
      }
      return async (argv) => {
        let text = "";
        let errors = "";
        const sink = (into) => new Writable({
          write(chunk, _enc, done) {
            if (into === "out") text += chunk; else errors += chunk;
            done();
          },
        });
        const code = await runCli(argv, { providersRoot: root, stdout: sink("out"), stderr: sink("err") });
        return { code, text, errors };
      };
    };
    const manifestFile = join(dir, ".hypervibe", "stack.json");
    const manifest = () => JSON.parse(readFileSync(manifestFile, "utf8"));

    const own = standIns("own-keys-only", { first: ["index.mjs"], second: ["index.mjs"] });
    const chosen = JSON.parse((await own(["use", "second", "--account", "equipe.example.test", "--auth", "session", "--space", "Cles"])).text);
    check("use writes the person's choice to the machine manifest", chosen.vault.provider === "second" && manifest().vault.account === "equipe.example.test" && manifest().vault.auth === "session" && manifest().vault.space === "Cles");
    check("the resolver then answers with it", JSON.parse((await own(["providers"])).text).current === "second");
    writeFileSync(manifestFile, JSON.stringify({ vault: "second", host: "somewhere" }));
    await own(["use", "first"]);
    check("choosing again leaves the other capabilities of the manifest alone", manifest().vault === "first" && manifest().host === "somewhere");
    const nowhere = await own(["use", "nowhere"]);
    check("a vault this harness does not ship is refused (7), with the list", nowhere.code === 7 && /first\|second/.test(nowhere.errors));
    check("a path is not a vault", (await own(["use", "../../evil"])).code === 7);
    check("no vault named at all is a usage error (1), never \"not set up\" (1.15)", (await own(["use"])).code === 1);
    check("an unknown option is refused", (await own(["use", "first", "--password", "x"])).code === 1);
    check("an option without its value too", (await own(["use", "first", "--account"])).code === 1);
    writeFileSync(manifestFile, "{ not json");
    check("a broken manifest is not overwritten blindly", (await own(["use", "first"])).code === 1 && readFileSync(manifestFile, "utf8") === "{ not json");

    console.log("── A harness that holds an organisation's vault only takes a module that can ──");
    // `whole` carries the organisation's side, `alone` only the person's keys.
    rmSync(manifestFile, { force: true });
    const inOrganisation = standIns("with-an-organisation", { whole: ["index.mjs", "org.mjs"], alone: ["index.mjs"] });
    const sides = JSON.parse((await inOrganisation(["providers"])).text).available;
    check("providers says which sides each module carries", sides.find((p) => p.provider === "whole").sides.join() === "personal,organisation" && sides.find((p) => p.provider === "alone").sides.join() === "personal");
    const refusedHere = await inOrganisation(["use", "alone"]);
    check("a module without the organisation's side is refused (6), and the reason names it", refusedHere.code === 6 && /organisation/.test(refusedHere.errors) && /ALONE/.test(refusedHere.errors));
    check("and nothing was written", !existsSync(manifestFile));
    check("the module that carries every side is accepted", (await inOrganisation(["use", "whole"])).code === 0 && manifest().vault === "whole");
    const collab = standIns("with-project-spaces", { whole: ["index.mjs", "project-space.mjs"], alone: ["index.mjs"] });
    check("the same holds for the project spaces a collaborator reads", (await collab(["use", "alone"])).code === 6 && (await collab(["use", "whole"])).code === 0);
  } finally {
    if (previousHome === undefined) delete process.env.HYPERVIBE_STACK_HOME;
    else process.env.HYPERVIBE_STACK_HOME = previousHome;
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── The contract is the frozen one (decision 15 of the pass before lot 9, 22/10/2026) ─────────
// Its lists, held here: a verb added in passing makes this fail. Changing one is a decision
// written in the plan, with every module and this list moved together.
{
  console.log("\n── The contract is the frozen one (decision 15) ──");
  const contract = await import(pathToFileURL(join(HERE, "..", "scripts", "vault", "contract.mjs")).href);
  const FROZEN = {
    personal: { required: ["sessionStatus", "getSecret", "putItem", "deleteSecret", "ensureCli", "interactiveLogin", "interactiveUnlock", "sweep", "listItems"], optional: [] },
    organisation: {
      required: ["ensure-base-spaces", "create-project-space", "resolve-space", "put-secret", "get-secret", "delete-secret", "move-secret", "delete-space", "list-members", "invite-member", "confirm-member", "share-spaces", "remove-member", "info"],
      optional: ["promote-member", "demote-member", "link-identity", "list-secrets", "get-secrets", "put-secrets"],
    },
    projectSpace: ["listProjectSpaceItems"],
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  check("the contract is the frozen one: its personal side, its organisation side and the collaborator's, verb by verb", same([...contract.PERSONAL.required], FROZEN.personal.required) && same([...contract.PERSONAL.optional], FROZEN.personal.optional) && same([...contract.ORGANISATION.required], FROZEN.organisation.required) && same([...contract.ORGANISATION.optional], FROZEN.organisation.optional) && same([...contract.PROJECT_SPACE.required], FROZEN.projectSpace), "a verb changed: that is a decision of the plan, with every module and this list moved together");
  const text = readFileSync(join(HERE, "..", "scripts", "vault", "contract.mjs"), "utf8");
  check("its header says it frozen, dated, by decision 15, and no longer a draft", /^\/\/ FROZEN on 22\/10\/2026, by decision 15 of the pass before lot 9/m.test(text) && !/^\/\/ DRAFT/m.test(text) && /Frozen means: a verb, a rule or a list below changes here only by a decision/.test(text));
  check("its header says the amendment of decision 20, dated: the verb sweep, its modules and its recettes", /^\/\/ AMENDED on 24\/10\/2026, by decision 20 of the pass before lot 9/m.test(text) && /"sweep",/.test(text) && /test-vault-session\.mjs/.test(text));
  check("rule 4 says which side merges and which replaces: the organisation's put-secret replaces the fields and the note, no gap left open", /4\. On the personal side, writing merges, it never replaces/.test(text) && /On the organisation side, put-secret REPLACES the item's fields\s+\/\/\s+and its note/.test(text) && !/One gap with the rules, open/.test(text) && !/To decide before the freeze/.test(text));
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures) process.exit(1);
