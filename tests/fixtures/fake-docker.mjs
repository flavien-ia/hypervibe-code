#!/usr/bin/env node
// fake-docker.mjs - A stand-in for docker, for the recettes of a host that runs images (the
// Scaleway module's ci/host-ci.mjs, through HYPERVIBE_HOST_DOCKER). It builds nothing: it writes
// down what it was asked, so that the recette can check it, and "pushes" by telling the fake API
// that the image now exists (POST <HYPERVIBE_HOST_API>/_fake/push).
//
//   FAKE_DOCKER_STATE   a JSON-lines file: one line per call {args, stdin, cwd, secretFile}
//   FAKE_DOCKER_FAIL    "build" -> the build fails (exit 1), "login" -> the login is refused
//
// What it checks on its own, as a real one would fail: `login --password-stdin` needs a password on
// its standard input; `buildx build` needs a Dockerfile in its context and the platform linux/amd64.

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const stdin = args.includes("--password-stdin") ? readFileSync(0, "utf8") : null;
const record = { args, stdin, cwd: process.cwd(), secretFile: null };
const fail = process.env.FAKE_DOCKER_FAIL ?? "";

function save() {
  if (process.env.FAKE_DOCKER_STATE) appendFileSync(process.env.FAKE_DOCKER_STATE, `${JSON.stringify(record)}\n`);
}

if (args[0] === "--version") {
  save();
  console.log("Docker version 0.0.0-recette");
  process.exit(0);
}

if (args[0] === "login") {
  save();
  if (fail === "login" || !stdin?.trim()) {
    console.error("Error response from daemon: unauthorized");
    process.exit(1);
  }
  console.log("Login Succeeded");
  process.exit(0);
}

if (args[0] === "buildx" && args[1] === "build") {
  const at = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : null;
  };
  const secret = at("--secret");
  const src = /(?:^|,)src=([^,]+)/.exec(secret ?? "")?.[1] ?? null;
  // The secret file as the build would see it: written down for the recette's eyes only.
  record.secretFile = src && existsSync(src) ? readFileSync(src, "utf8") : null;
  save();
  if (!existsSync(join(process.cwd(), "Dockerfile"))) {
    console.error("ERROR: failed to solve: failed to read dockerfile: open Dockerfile: no such file or directory");
    process.exit(1);
  }
  if (at("--platform") !== "linux/amd64") {
    console.error("the recette's docker only builds linux/amd64, as Scaleway runs");
    process.exit(1);
  }
  if (fail === "build") {
    console.error("ERROR: process \"/bin/sh -c pnpm build\" did not complete successfully: exit code: 1");
    process.exit(1);
  }
  const image = at("--tag");
  if (args.includes("--push")) {
    const r = await fetch(`${process.env.HYPERVIBE_HOST_API}/_fake/push`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ image }) });
    if (!r.ok) {
      console.error(`push refused: ${await r.text()}`);
      process.exit(1);
    }
  }
  console.log(`naming to ${image} done`);
  process.exit(0);
}

save();
console.error(`the recette's docker does not know: ${args.join(" ")}`);
process.exit(1);
