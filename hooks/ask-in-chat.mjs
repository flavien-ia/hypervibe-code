// ask-in-chat.mjs - The guard's questions, on an assistant that opens no confirmation.
//
// Claude Code opens a window on an "ask". Codex runs the same hook, keeps its refusals, and ignores
// its questions: the command ran and nobody was asked (seen on codex-cli 0.160.0, 25/12/2026). There,
// and there only, a question becomes a refusal that says to ask the person in the conversation. The
// very same command passes once, in a LATER turn of that conversation: a new turn begins when
// somebody writes, so the assistant cannot answer its own question by trying again.
//
// What this does not do: read the answer. The person who writes "no" also opens a new turn, and the
// assistant is trusted to have read it, as it is trusted everywhere else in a conversation.
//
// A subagent talks to nobody: its command is refused each time, for the main conversation to run.
// The other assistants are not concerned (the porting engine's own adapter turns a question into what
// they can do), and Claude Code never reaches this file's refusal.
//
// Kept on this computer: ~/.hypervibe/guard/asked.json, fingerprints and times, never a command. When
// it cannot be written, the command goes through as it did, and stderr says so: a question nobody
// could ever answer would lock the person out (the guard is a seatbelt, see guard-bash.mjs).

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
/** What the porting engine leaves at the root of a ported plugin, whatever the target. */
const PORT_MARK = ".claude-plugin-to-codex.json";
const CANNOT_ASK = new Set(["codex"]);
/** How long a question waits for its answer. */
export const WAITS = 60 * 60 * 1000;

const HOW =
  "This assistant opens no confirmation window, so the command is refused this time. Tell the person in plain words what it does, ask whether they agree, and end your turn there: trying again before they have answered is refused too. After their yes, run exactly the same command again, within the hour: it passes once.";
const FROM_SUBAGENT = "A subagent cannot ask the person: hand this command back to the main conversation, which asks them and runs it.";

/** The assistant this plugin was ported to ("codex", "opencode"...), or null in Claude Code. */
export function portedTo(root = ROOT) {
  try {
    const { target } = JSON.parse(readFileSync(join(root, PORT_MARK), "utf8"));
    return typeof target === "string" ? target : null;
  } catch {
    return null;
  }
}

const stateFile = () => join(homedir(), ".hypervibe", "guard", "asked.json");

function pending(now) {
  let kept = {};
  try {
    kept = JSON.parse(readFileSync(stateFile(), "utf8"));
  } catch {
    /* none yet, or unreadable: nothing was asked */
  }
  const live = Object.entries(kept && typeof kept === "object" ? kept : {}).filter(([, q]) => typeof q?.at === "number" && now - q.at >= 0 && now - q.at <= WAITS);
  return Object.fromEntries(live);
}

function keep(questions) {
  mkdirSync(dirname(stateFile()), { recursive: true });
  writeFileSync(stateFile(), JSON.stringify(questions));
}

/**
 * What to answer to a question the guard has for the person.
 * @param {object} payload the hook's input
 * @returns {{decision: "ask"|"deny"|null, add?: string}} null: the person was asked and has written
 *   since, the command goes through; `add`: a sentence to put after the rule's reason.
 */
export function putToPerson(payload, { host = portedTo(), now = Date.now() } = {}) {
  if (!CANNOT_ASK.has(host)) return { decision: "ask" };
  if (payload.agent_id) return { decision: "deny", add: FROM_SUBAGENT };
  const key = createHash("sha256")
    .update(JSON.stringify([payload.session_id ?? null, payload.tool_name ?? null, payload.cwd ?? null, payload.tool_input ?? null]))
    .digest("hex");
  const turn = payload.turn_id ?? null;
  const questions = pending(now);
  const asked = questions[key];
  // Without a turn to compare, nothing shows that somebody answered: it stays a question.
  const answered = asked && turn !== null && asked.turn !== turn;
  if (answered) delete questions[key];
  else questions[key] = { at: now, turn };
  try {
    keep(questions);
  } catch (e) {
    process.stderr.write(`[Hypervibe] the question about this command could not be kept (${e instanceof Error ? e.message : String(e)}), letting it through.\n`);
    return { decision: null };
  }
  return answered ? { decision: null } : { decision: "deny", add: HOW };
}
