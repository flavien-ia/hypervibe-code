// ci-context.mjs - What a project's continuous integration tells its scripts, and how they speak to
// it, in Forgejo Actions' words. The forge's side of the CI, pushed into each project's repository
// next to the scripts that use it (the host's host-ci.mjs, the neutral transport.mjs), which name no
// forge. It exports the functions the forge's contract names (CI_CONTEXT_EXPORTS). The variables are
// those Forgejo's documentation lists (docs/user/actions/reference.md, branch v16.0, read on
// 2026-11-07), which need forgejo-runner 7 or later.
//
//   inputs()                 the inputs the run was started with (a workflow started by hand or by
//                            the API): those of the event's payload (FORGEJO_EVENT_PATH)
//   actors()                 who started the run (FORGEJO_ACTOR); a run started again
//                            (FORGEJO_RUN_ATTEMPT above 1) adds an author the documentation does not
//                            name, so that it is never on a list of who may publish
//   repository()             "owner/name" (FORGEJO_REPOSITORY)
//   commit()                 {sha, branch, actor}
//   output(name, value)      a value for the next steps (FORGEJO_OUTPUT)
//   summary(lines)           lines of the step's log: the documentation names no summary of a step
//   mask(value)              prints NOTHING: the documentation says nothing of a command that hides a
//                            value during a run, and the line that asks it of another forge would
//                            print the value itself where it is not understood; the harness's
//                            scripts never print a value
//   error(message) / warning(message) / notice(title, message)   lines of the log the harness reads

import { appendFileSync, readFileSync } from "node:fs";

const env = process.env;

export function inputs() {
  if (!env.FORGEJO_EVENT_PATH) return {};
  try {
    const value = JSON.parse(readFileSync(env.FORGEJO_EVENT_PATH, "utf8")).inputs;
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

/** Who a run started again was started by at first: the documentation does not say which account
 *  FORGEJO_ACTOR names then. Named so, it is never on a list of who may publish. */
const AGAIN = "(the run's first author: not said once it is started again)";

export function actors() {
  const again = Number(env.FORGEJO_RUN_ATTEMPT ?? 1) > 1;
  return [...new Set([env.FORGEJO_ACTOR, again ? AGAIN : null].filter(Boolean))];
}

export const repository = () => env.FORGEJO_REPOSITORY ?? null;

export const commit = () => ({ sha: env.FORGEJO_SHA ?? null, branch: env.FORGEJO_REF_NAME ?? null, actor: env.FORGEJO_ACTOR ?? null });

/** One line for the next steps: a value on several lines would need a delimiter. */
export function output(name, value) {
  const text = String(value ?? "");
  if (/[\r\n]/.test(text)) throw new Error(`The value of ${name} holds a line break: one line only. Nothing was written.`);
  if (env.FORGEJO_OUTPUT) appendFileSync(env.FORGEJO_OUTPUT, `${name}=${text}\n`);
}

export function summary(lines) {
  console.log("Summary");
  for (const line of lines) console.log(line);
}

export function mask() {}

const oneLine = (s) => String(s ?? "").replace(/\r?\n/g, " ");
export const error = (message) => console.log(`HV-ERROR ${oneLine(message)}`);
export const warning = (message) => console.log(`HV-WARNING ${oneLine(message)}`);
export const notice = (title, message) => console.log(`HV-NOTICE ${JSON.stringify({ title: oneLine(title), message: oneLine(message) })}`);
