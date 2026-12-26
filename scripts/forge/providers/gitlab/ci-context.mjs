// ci-context.mjs - What a project's continuous integration tells its scripts, and how they speak to
// it, in GitLab CI's words. The forge's side of the CI, pushed into each project's repository next to
// the scripts that use it (the host's host-ci.mjs, the neutral transport.mjs, a clock's watch), which
// name no forge. It exports the functions the forge's contract names (CI_CONTEXT_EXPORTS).
//
//   inputs()                 the inputs the run was started with: the harness hands them as ONE
//                            input of the pipeline, JSON in base64, that the root file passes on as
//                            HV_INPUTS (GitLab may refuse a pipeline's variables, never its inputs)
//   actors()                 who started the job; after a retry GitLab names only who retried, so a
//                            retried job adds an author it cannot name, never allowed to publish
//   repository()             "group/name", the project's path as GitLab keeps it
//   commit()                 {sha, branch, actor}
//   output(name, value)      a value for what follows the job: a line of the report its automation
//                            declares (hv-output.env, HV_OUTPUT_<NAME>); never a secret: whoever
//                            reads the pipeline reads it
//   summary(lines)           a section of the job's log, open
//   mask(value)              prints NOTHING: GitLab cannot hide a value during a run (its runner
//                            masks only the variables saved masked, fixed before the job starts), and
//                            the line that asks it of another forge would print the value itself;
//                            the harness's scripts never print a value
//   error(message) / warning(message) / notice(title, message)   lines of the log the harness reads

import { appendFileSync } from "node:fs";
import { join } from "node:path";

const env = process.env;

export function inputs() {
  if (!env.HV_INPUTS) return {};
  try {
    const value = JSON.parse(Buffer.from(env.HV_INPUTS, "base64").toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

/** Who a retried job was started by at first: GitLab no longer says it (the job's account is then
 *  the one who retried). Named so, it is never on a list of who may publish. */
const RETRIED = "(the job's first author: GitLab no longer says it after a retry)";

export function actors() {
  const retried = Number(env.CI_JOB_RETRY_COUNT ?? 0) > 0;
  return [...new Set([env.GITLAB_USER_LOGIN, retried ? RETRIED : null].filter(Boolean))];
}

export const repository = () => env.CI_PROJECT_PATH ?? null;

export const commit = () => ({ sha: env.CI_COMMIT_SHA ?? null, branch: env.CI_COMMIT_BRANCH ?? env.CI_COMMIT_REF_NAME ?? null, actor: env.GITLAB_USER_LOGIN ?? null });

/** One line of the job's report: GitLab refuses a value on several lines when the job ends. */
export function output(name, value) {
  const key = `HV_OUTPUT_${String(name).toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
  const text = String(value ?? "");
  if (/[\r\n]/.test(text)) throw new Error(`The value of ${name} holds a line break: GitLab's report takes one line. Nothing was written.`);
  appendFileSync(join(env.CI_PROJECT_DIR ?? process.cwd(), "hv-output.env"), `${key}=${text}\n`);
}

let sections = 0;
/** A section of the log, as GitLab folds one (a name of letters, digits, "_", "." and "-"). */
export function summary(lines) {
  sections += 1;
  const name = `hv_summary_${sections}`;
  console.log(`\x1b[0Ksection_start:${Math.floor(Date.now() / 1000)}:${name}\r\x1b[0KSummary`);
  for (const line of lines) console.log(line);
  console.log(`\x1b[0Ksection_end:${Math.floor(Date.now() / 1000)}:${name}\r\x1b[0K`);
}

export function mask() {}

const oneLine = (s) => String(s ?? "").replace(/\r?\n/g, " ");
export const error = (message) => console.log(`HV-ERROR ${oneLine(message)}`);
export const warning = (message) => console.log(`HV-WARNING ${oneLine(message)}`);
export const notice = (title, message) => console.log(`HV-NOTICE ${JSON.stringify({ title: oneLine(title), message: oneLine(message) })}`);
