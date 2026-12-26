#!/usr/bin/env node
// fake-bw.mjs - A stand-in for the Bitwarden CLI, for the recettes only.
//
// It answers the subcommands the vault module uses, the way `bw` answers them,
// from a JSON state kept in $FAKE_BW_DIR/state.json. Two behaviours of the real
// CLI are reproduced on purpose, because the module's rules exist to survive
// them:
//   - `list items --search X` is FUZZY: it returns every item whose name
//     contains X (asking for OPENAI also returns OPENAI_ADMIN);
//   - `edit item` REPLACES the item wholesale: a caller that sends only the
//     fields it cares about loses the others;
//   - `list items --organizationid O --collectionid C` is an OR, not an AND: an item is
//     listed as soon as ONE of the two matches, so the pair lists every item of the
//     organisation (bw 2026.6.0, read on the bench of 07/11/2026: twelve items of two
//     projects for a space that holds four). Only `--collectionid` alone, or a filter on
//     each item's collectionIds, keeps to one space.
//
// The session is valid when $BW_SESSION equals the state's token.
//
// Recettes can make a command fail (`fail`) or answer as if it had worked without doing anything
// (`ignore`), named by its first two words in the state: { "fail": ["list items"] }. That is how
// a network failure, or a deletion the server did not keep, is played (revue finale 1.7, 1.9, 1.M3).

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const DIR = process.env.FAKE_BW_DIR;
if (!DIR) {
  process.stderr.write("FAKE_BW_DIR is not set\n");
  process.exit(1);
}
const FILE = join(DIR, "state.json");
const DEFAULTS = {
  token: "recette-token",
  password: "recette-password",
  status: { status: "locked", userEmail: "recette@example.test", serverUrl: "https://vault.bitwarden.eu" },
  folders: [],
  items: [],
  organizations: [],
  collections: [],
  members: [],
};
const state = existsSync(FILE) ? { ...DEFAULTS, ...JSON.parse(readFileSync(FILE, "utf8")) } : { ...DEFAULTS };
const save = () => writeFileSync(FILE, JSON.stringify(state, null, 1));

const args = process.argv.slice(2);
// Every argument list this stand-in receives is kept: a recette then checks that no secret
// ever travelled in one (other processes of a machine can read them).
appendFileSync(join(DIR, "argv.log"), `${JSON.stringify(args)}\n`);
const has = (flag) => args.includes(flag);
const valueOf = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const out = (value) => process.stdout.write(typeof value === "string" ? value : JSON.stringify(value));
const die = (message, code = 1) => { process.stderr.write(`${message}\n`); process.exit(code); };

function stdin() {
  try { return readFileSync(0, "utf8"); } catch { return ""; }
}
const decode = (b64) => JSON.parse(Buffer.from(String(b64).trim(), "base64").toString("utf8"));

function needSession() {
  if (process.env.BW_SESSION !== state.token) die("Vault is locked.");
}

const [a, b, c] = args;

if ((state.fail ?? []).includes(`${a} ${b}`)) die(`fake-bw: ${a} ${b} failed (simulated)`);
if ((state.ignore ?? []).includes(`${a} ${b}`)) process.exit(0);

if (a === "--version") { out("2026.4.2"); process.exit(0); }

if (a === "status") { out(state.status); process.exit(0); }

if (a === "config" && b === "server") {
  state.status.serverUrl = c;
  save();
  process.exit(0);
}

if (a === "logout") {
  state.status.status = "unauthenticated";
  save();
  process.exit(0);
}

if (a === "login") {
  const password = process.env[valueOf("--passwordenv")];
  if (password !== state.password) die("Username or password is incorrect. Try again.");
  state.status = { ...state.status, status: "locked", userEmail: b };
  save();
  out("You are logged in!");
  process.exit(0);
}

if (a === "unlock") {
  if (has("--check")) {
    if (process.env.BW_SESSION === state.token) { out("Vault is unlocked!"); process.exit(0); }
    die("Vault is locked.");
  }
  const password = process.env[valueOf("--passwordenv")];
  if (password !== state.password) die("Invalid master password.");
  out(state.token); // --raw: the token alone
  process.exit(0);
}

// `bw lock` (decision 20: an expired session is locked for real): what it received is written down,
// whether the session in its environment was the state's (a recette checks the token went there and
// never into its arguments). The token is not invalidated here: the recettes that set the session
// again afterwards keep theirs. No account signed in: bw says so and locks nothing.
if (a === "lock") {
  if (state.status.status === "unauthenticated") die("You are not logged in.");
  state.locks = [...(state.locks ?? []), { session: process.env.BW_SESSION === state.token }];
  save();
  out("Your vault is locked.");
  process.exit(0);
}

// `bw sync`: the items of `pending` are what was granted, shared or added elsewhere since the last
// sync. They are NOT in the local copy (`items`) until a FORCED sync brings them: an unforced one
// answers 0 and brings nothing, the way the real CLI can when it decides nothing changed. An item
// of the same id replaces its local copy (a field added since), another one is added.
if (a === "sync") {
  needSession();
  if (has("--force") && Array.isArray(state.pending) && state.pending.length) {
    for (const item of state.pending) {
      const at = state.items.findIndex((i) => i.id === item.id);
      if (at === -1) state.items.push(item);
      else state.items[at] = item;
    }
    state.pending = [];
    save();
  }
  process.exit(0);
}

if (a === "encode") { out(Buffer.from(stdin(), "utf8").toString("base64")); process.exit(0); }

if (a === "list" && b === "folders") { needSession(); out(state.folders); process.exit(0); }

if (a === "list" && b === "items") {
  needSession();
  let found = state.items;
  const search = valueOf("--search");
  if (search !== undefined) found = found.filter((i) => i.name.toLowerCase().includes(search.toLowerCase()));
  const org = valueOf("--organizationid");
  const coll = valueOf("--collectionid");
  if (org !== undefined || coll !== undefined) {
    found = found.filter((i) => (org !== undefined && i.organizationId === org) || (coll !== undefined && (i.collectionIds ?? []).includes(coll)));
  }
  out(found);
  process.exit(0);
}

if (a === "list" && b === "organizations") { needSession(); out(state.organizations); process.exit(0); }

if (a === "list" && b === "org-collections") {
  needSession();
  out(state.collections.filter((x) => x.organizationId === valueOf("--organizationid")));
  process.exit(0);
}

if (a === "list" && b === "org-members") {
  needSession();
  out(state.members.filter((m) => m.organizationId === valueOf("--organizationid")));
  process.exit(0);
}

if (a === "get" && b === "org-collection") {
  needSession();
  const found = state.collections.find((x) => x.id === c);
  if (!found) die("Not found.");
  out(found);
  process.exit(0);
}

if (a === "get" && b === "item") {
  needSession();
  const found = state.items.find((x) => x.id === c);
  if (!found) die("Not found.");
  out(found);
  process.exit(0);
}

if (a === "create" && b === "folder") {
  needSession();
  const folder = { id: randomUUID(), ...decode(stdin()) };
  state.folders.push(folder);
  save();
  out(folder);
  process.exit(0);
}

if (a === "create" && b === "item") {
  needSession();
  const item = { id: randomUUID(), ...decode(stdin()) };
  state.items.push(item);
  save();
  out(item);
  process.exit(0);
}

if (a === "edit" && b === "item") {
  needSession();
  const at = state.items.findIndex((x) => x.id === c);
  if (at < 0) die("Not found.");
  state.items[at] = { id: c, ...decode(stdin()) }; // wholesale, like the real CLI
  save();
  out(state.items[at]);
  process.exit(0);
}

// An organisation's item is attached to its collections by a second call, whose payload
// (an encoded array of collection ids) is the LAST ARGUMENT.
if (a === "edit" && b === "item-collections") {
  needSession();
  const item = state.items.find((x) => x.id === c);
  if (!item) die("Not found.");
  item.collectionIds = decode(args[args.length - 1]);
  save();
  out(item);
  process.exit(0);
}

if (a === "delete" && b === "item") {
  needSession();
  const before = state.items.length;
  state.items = state.items.filter((x) => x.id !== c);
  if (state.items.length === before) die("Not found.");
  save();
  process.exit(0);
}

if (a === "delete" && b === "org-collection") {
  needSession();
  const before = state.collections.length;
  state.collections = state.collections.filter((x) => !(x.id === c && x.organizationId === valueOf("--organizationid")));
  if (state.collections.length === before) die("Not found.");
  save();
  process.exit(0);
}

// The organisation's collections take their payload as the LAST ARGUMENT, not on stdin.
if (a === "create" && b === "org-collection") {
  needSession();
  const coll = { id: randomUUID(), ...decode(args[args.length - 1]) };
  state.collections.push(coll);
  save();
  out(coll);
  process.exit(0);
}

if (a === "edit" && b === "org-collection") {
  needSession();
  const at = state.collections.findIndex((x) => x.id === c);
  if (at < 0) die("Not found.");
  state.collections[at] = { id: c, ...decode(args[args.length - 1]) };
  save();
  out(state.collections[at]);
  process.exit(0);
}

if (a === "confirm" && b === "org-member") {
  needSession();
  const member = state.members.find((m) => m.id === c);
  if (!member) die("Not found.");
  member.status = 2;
  save();
  process.exit(0);
}

die(`fake-bw: unsupported command: ${args.join(" ")}`);
