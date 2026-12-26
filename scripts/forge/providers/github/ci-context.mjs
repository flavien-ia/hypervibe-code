// ci-context.mjs - What a project's continuous integration tells its scripts, and how they speak to
// it, in GitHub Actions' words. The forge's side of the CI (lot 7 of docs/conception-stack-modulaire.md
// will make it a capability): pushed into each project's repository next to the scripts that use it
// (the host's host-ci.mjs, the neutral transport.mjs), which name no forge.
//
//   inputs()                 the inputs the run was started with (a workflow started by hand)
//   actors()                 who started the run, and who started it again, if anyone
//   repository()             "owner/name"
//   commit()                 {sha, branch, actor}
//   output(name, value)      a value for the next steps
//   summary(lines)           the step's summary
//   mask(value)              never print this value, from now on: each of its lines
//   error(message) / warning(message) / notice(title, message)

import { appendFileSync, readFileSync } from "node:fs";

const env = process.env;

export function inputs() {
  if (!env.GITHUB_EVENT_PATH) return {};
  try {
    return JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")).inputs ?? {};
  } catch {
    return {};
  }
}

export function actors() {
  return [...new Set([env.GITHUB_ACTOR, env.GITHUB_TRIGGERING_ACTOR].filter(Boolean))];
}

export const repository = () => env.GITHUB_REPOSITORY ?? null;

export const commit = () => ({ sha: env.GITHUB_SHA ?? null, branch: env.GITHUB_REF_NAME ?? null, actor: env.GITHUB_ACTOR ?? null });

export function output(name, value) {
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

export function summary(lines) {
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
}

export function mask(value) {
  for (const line of String(value ?? "").split(/\r?\n/)) if (line.trim()) console.log(`::add-mask::${line}`);
}

const oneLine = (s) => String(s ?? "").replace(/\r?\n/g, " ");
export const error = (message) => console.log(`::error::${oneLine(message)}`);
export const warning = (message) => console.log(`::warning::${oneLine(message)}`);
export const notice = (title, message) => console.log(`::notice title=${oneLine(title)}::${oneLine(message)}`);
