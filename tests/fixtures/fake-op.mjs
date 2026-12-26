#!/usr/bin/env node
// fake-op.mjs - A stand-in for the 1Password CLI (`op`), for the recettes only.
//
// Written from the CLI's documentation. It answers the subcommands the vault module uses,
// from a JSON state kept in $FAKE_OP_DIR/state.json, and reproduces on purpose what the
// module's rules exist to survive:
//   - the session is an environment variable (OP_SESSION_<account>): absent or wrong, every
//     command answers "not currently signed in";
//   - `item get` CONCEALS the value of a secret field unless --reveal is passed (and, with
//     "ignoreReveal" in the state, even then: an older or stricter CLI);
//   - `item edit` REPLACES the item with what it is handed on stdin;
//   - `item delete --archive` takes the item out of every listing without destroying it;
//   - a secret travels on stdin, never in the arguments;
//   - with the desktop application's integration ("appAuthorised" in the state), a call is
//     accepted without any token, unless the caller turned the integration off
//     (OP_BIOMETRIC_UNLOCK_ENABLED=false), which is what the "session" way does.
// Signing in the "session" way: the CLI asks its own questions on the console (it refuses
// answers handed by another program, as the real one did on the first real account), and
// the person answers them. A recette cannot type: what the person types comes from the
// state, one entry per call ("typed": [{ key, password, code }]), and a call with nothing
// queued stands for right answers. The standard input is never read. The CLI keeps its own
// copy of the Secret Key ("storedKey"): once the key is regenerated ("secretKey" changed),
// the right password no longer opens anything until the account is forgotten and added
// again.

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

const DIR = process.env.FAKE_OP_DIR;
if (!DIR) {
  process.stderr.write("FAKE_OP_DIR is not set\n");
  process.exit(1);
}
const FILE = join(DIR, "state.json");
const DEFAULTS = {
  sessionName: "OP_SESSION_recette",
  token: "recette-token",
  // The real CLI writes the address WITH its protocol (seen on the first real account).
  account: { url: "https://recette.1password.eu", email: "recette@example.test", user_uuid: "USERRECETTE", account_uuid: "ACCOUNTRECETTE", shorthand: "recette" },
  ignoreReveal: false,
  appAuthorised: false,
  password: "recette-password",
  secretKey: "A3-RECETT-EAAAAA-AAAAA-AAAAA-AAAAA-AAAAA",
  storedKey: "A3-RECETT-EAAAAA-AAAAA-AAAAA-AAAAA-AAAAA",
  twoFactor: null,
  typed: [],
  cliAccounts: null, // accounts added to the CLI; null = the account above
  vaults: [],
  items: [],
  archive: [],
};
const state = existsSync(FILE) ? { ...DEFAULTS, ...JSON.parse(readFileSync(FILE, "utf8")) } : { ...DEFAULTS };
const save = () => writeFileSync(FILE, JSON.stringify(state, null, 1));

const CONCEALED = "[use 'op item get ... --reveal' to reveal]";
const args = process.argv.slice(2);
// Every argument list this stand-in receives is kept: a recette then checks that no secret
// ever travelled in one (other processes of a machine can read them).
appendFileSync(join(DIR, "argv.log"), `${JSON.stringify(args)}\n`);
// So is the presence of the variables that would send the real CLI to another identity:
// the module is expected to have taken them out of the environment.
const FOREIGN = ["OP_SERVICE_ACCOUNT_TOKEN", "OP_CONNECT_HOST", "OP_CONNECT_TOKEN", "OP_INCLUDE_ARCHIVE"];
appendFileSync(join(DIR, "env.log"), `${JSON.stringify(FOREIGN.filter((name) => process.env[name] !== undefined))}\n`);
const has = (flag) => args.includes(flag);
const valueOf = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const out = (value) => process.stdout.write(typeof value === "string" ? value : JSON.stringify(value));
const die = (message) => { process.stderr.write(`[ERROR] ${message}\n`); process.exit(1); };
const id = () => randomBytes(13).toString("hex").slice(0, 26);
const stdin = () => { try { return readFileSync(0, "utf8"); } catch { return ""; } };
function needSession() {
  const viaApp = state.appAuthorised && process.env.OP_BIOMETRIC_UNLOCK_ENABLED !== "false";
  if (viaApp) return;
  if (process.env[state.sessionName] !== state.token) die("You are not currently signed in. Please run `op signin --help` for instructions");
}
function vaultOf(nameOrId) {
  const v = state.vaults.find((x) => x.id === nameOrId || x.name === nameOrId);
  if (!v) die(`"${nameOrId}" isn't a vault in this account. Specify the vault with its ID or name.`);
  return v;
}
function itemOf(vault, nameOrId) {
  const found = state.items.filter((i) => i.vault.id === vault.id && (i.id === nameOrId || i.title === nameOrId));
  if (!found.length) die(`"${nameOrId}" isn't an item in the "${vault.name}" vault. Specify the item with its UUID, name, or domain.`);
  if (found.length > 1) die(`More than one item matches "${nameOrId}". Try again and specify the item by its ID.`);
  return found[0];
}
function withReferences(item) {
  const vault = state.vaults.find((v) => v.id === item.vault.id);
  return {
    ...item,
    fields: item.fields.map((f) => ({ ...f, reference: `op://${vault.name}/${item.title}/${f.label}` })),
  };
}

const [a, b, c] = args;

if (a === "--version") { out("2.31.0"); process.exit(0); }

if (a === "account" && b === "list") { out(state.cliAccounts ?? [state.account]); process.exit(0); }

if (a === "account" && b === "forget") {
  const known = state.cliAccounts ?? [state.account];
  state.cliAccounts = known.filter((acc) => ![acc.account_uuid, acc.shorthand, acc.url].includes(c));
  if (state.cliAccounts.length === known.length) die(`"${c}" isn't an account on this device.`);
  state.storedKey = null;
  save();
  process.exit(0);
}

if (a === "signout") process.exit(0);

if (a === "signin" || (a === "account" && b === "add")) {
  const adding = a === "account";
  if (!adding && process.env.OP_BIOMETRIC_UNLOCK_ENABLED !== "false") {
    state.appAuthorised = true; // the application's own prompt, answered
    save();
    process.exit(0);
  }
  const answer = (state.typed ?? []).shift() ?? {};
  save();
  const key = adding ? answer.key ?? state.secretKey : state.storedKey;
  if (key !== state.secretKey || (answer.password ?? state.password) !== state.password) {
    die("Authentication: (401) Unauthorized, Invalid email, Secret Key or password.");
  }
  if (state.twoFactor && (answer.code ?? state.twoFactor) !== state.twoFactor) die("Authentication: (401) Unauthorized, invalid authentication code.");
  if (adding) {
    const known = state.cliAccounts ?? [state.account];
    if (!known.some((acc) => acc.url === state.account.url)) state.cliAccounts = [...known, state.account];
    state.storedKey = key;
    save();
    if (!has("--signin")) {
      process.stderr.write("Now run 'Invoke-Expression $(op signin)' to sign in.\n");
      process.exit(0);
    }
  }
  out(`export ${state.sessionName}="${state.token}"\n# This command is meant to be used with your shell's eval function.\n`);
  process.exit(0);
}

if (a === "whoami") { needSession(); out(state.account); process.exit(0); }

if (a === "vault" && b === "list") { needSession(); out(state.vaults); process.exit(0); }

if (a === "vault" && b === "get") { needSession(); out(vaultOf(c)); process.exit(0); }

if (a === "vault" && b === "create") {
  needSession();
  if (state.vaults.some((v) => v.name === c)) die(`A vault named "${c}" already exists.`);
  const vault = { id: id(), name: c };
  state.vaults.push(vault);
  save();
  out(vault);
  process.exit(0);
}

if (a === "item" && b === "list") {
  needSession();
  const vault = vaultOf(valueOf("--vault"));
  out(state.items.filter((i) => i.vault.id === vault.id).map(({ id: itemId, title, category, vault: v, tags }) => ({ id: itemId, title, category, vault: v, tags })));
  process.exit(0);
}

if (a === "item" && b === "get") {
  needSession();
  const item = withReferences(itemOf(vaultOf(valueOf("--vault")), c));
  const reveal = has("--reveal") && !state.ignoreReveal;
  out({ ...item, fields: item.fields.map((f) => (f.type === "CONCEALED" && !reveal ? { ...f, value: CONCEALED } : f)) });
  process.exit(0);
}

if (a === "read") {
  needSession();
  const reference = args.find((x) => x.startsWith("op://"));
  const [vaultName, itemName, ...rest] = reference.slice("op://".length).split("/");
  const item = itemOf(vaultOf(vaultName), itemName);
  const label = rest[rest.length - 1];
  const field = item.fields.find((f) => f.label === label || f.id === label);
  if (!field) die(`"${label}" isn't a field in the "${item.title}" item.`);
  out(has("--no-newline") || has("-n") ? field.value : `${field.value}\n`);
  process.exit(0);
}

if (a === "item" && b === "create") {
  needSession();
  if (!has("-")) die("the recette expects the template on stdin (`-`)");
  const vault = vaultOf(valueOf("--vault"));
  const template = JSON.parse(stdin());
  const item = {
    id: id(), title: template.title, category: template.category, tags: template.tags ?? [],
    vault: { id: vault.id, name: vault.name },
    fields: (template.fields ?? []).map((f) => ({ id: f.id ?? id(), ...f })),
  };
  state.items.push(item);
  save();
  out(withReferences(item));
  process.exit(0);
}

if (a === "item" && b === "edit") {
  needSession();
  const item = itemOf(vaultOf(valueOf("--vault")), c);
  const template = JSON.parse(stdin());
  item.title = template.title ?? item.title;
  item.tags = template.tags ?? item.tags;
  // Wholesale: what the template does not carry is gone.
  item.fields = (template.fields ?? []).map(({ reference, ...f }) => ({ id: f.id ?? id(), ...f }));
  save();
  out(withReferences(item));
  process.exit(0);
}

if (a === "item" && b === "delete") {
  needSession();
  const item = itemOf(vaultOf(valueOf("--vault")), c);
  state.items = state.items.filter((i) => i !== item);
  if (has("--archive")) state.archive.push(item);
  save();
  process.exit(0);
}

die(`fake-op: unsupported command: ${args.join(" ")}`);
