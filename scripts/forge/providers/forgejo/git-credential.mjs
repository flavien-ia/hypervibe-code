#!/usr/bin/env node
// git-credential.mjs - git's credential helper for a Forgejo instance (git's credential protocol:
// `get` reads `protocol=`, `host=` lines on its input and answers `username=`, `password=`).
//
// Set by `node scripts/forge/forge.mjs set-git-sign-in`, for the instance's address alone, in the
// person's own git configuration (credential.<instance>.helper): Forgejo has no command line to sign
// in with, so nothing else gives git the person's access there. The key is read in the vault when
// git asks, through the forge's module of the folder git runs in, and handed to git on its input:
// never written on the disk, never an argument. `store` and `erase` do nothing (the vault keeps the
// key). Any failure answers nothing and says why on git's error output, which git shows: git then
// fails the push instead of waiting on a window nobody sees.
import { openForge } from "../../forge.mjs";

const op = process.argv[2];
if (op !== "get") process.exit(0);

let input = "";
for await (const chunk of process.stdin) input += chunk;
const asked = Object.fromEntries(
  input
    .split(/\r?\n/)
    .map((l) => l.match(/^([a-z_]+)=(.*)$/))
    .filter(Boolean)
    .map((m) => [m[1], m[2]]),
);

try {
  const st = await openForge({ projectDir: process.cwd() });
  const given = typeof st.module.gitCredential === "function" ? await st.module.gitCredential(asked) : null;
  if (given?.username && given?.password) process.stdout.write(`username=${given.username}\npassword=${given.password}\n`);
} catch (e) {
  const closed = e?.code === 2 || e?.code === 3;
  process.stderr.write(`hypervibe: ${closed ? "the vault is closed: open it (scripts/vault/launch.mjs unlock), then push again" : String(e?.message ?? e).split("\n")[0]}\n`);
}
process.exit(0);
