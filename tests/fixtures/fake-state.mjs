// fake-state.mjs - The state of a stand-in for the forge's command line (fake-github.mjs,
// fake-gitlab.mjs) and its journal of calls, as the stand-ins write them and the recettes read them.
//
// The state file holds the forge's world, written whole and compact at each call. The journal of
// the calls lives beside it, in `<state>.calls`, one JSON line per call, only ever appended to; the
// state counts how many of its bytes are its own (`_journalSize`). Until 13/10/2026 the journal was
// a list inside the state, written again, indented, at every call: a recette paid for each call
// again at every call after it, and the machine with it.
//
// What a recette may do with a state, as before:
//   - read it with readFakeState(file): the state, its journal in `calls`;
//   - write back what it read, `calls` included: the stand-in takes that list as the journal;
//   - write a state of its own, without `_journalSize`: its journal starts empty;
//   - put back a state it kept as it was (raw): the calls made since are dropped with it.
import { appendFileSync, existsSync, readFileSync, statSync, truncateSync, writeFileSync } from "node:fs";

/** Where the journal of a state file lives. */
export const journalOf = (file) => `${file}.calls`;

/** The calls of a journal, up to the number of bytes its state counts. */
function journalCalls(file, size) {
  if (!Number.isInteger(size) || size <= 0 || !existsSync(journalOf(file))) return [];
  return readFileSync(journalOf(file))
    .subarray(0, size)
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

/** The state of a stand-in, its journal of calls in `calls`, every call in order. */
export function readFakeState(file) {
  const state = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(state.calls)) state.calls = journalCalls(file, state._journalSize);
  return state;
}

/** For a stand-in, once it has read the state and before it adds its call: the journal made the
 *  state's own. A `calls` list in the state (a recette wrote back what it read) becomes the
 *  journal; otherwise the journal is cut back to what the state counts, so that a state written
 *  again, or put back as it was, never inherits calls it did not see. Returns the journal's size. */
export function settleJournal(file, state) {
  const journal = journalOf(file);
  if (Array.isArray(state.calls)) {
    const text = state.calls.map((call) => `${JSON.stringify(call)}\n`).join("");
    writeFileSync(journal, text);
    delete state.calls;
    return Buffer.byteLength(text);
  }
  const counted = Number.isInteger(state._journalSize) && state._journalSize > 0 ? state._journalSize : 0;
  const now = existsSync(journal) ? statSync(journal).size : 0;
  if (now > counted) truncateSync(journal, counted);
  return Math.min(now, counted);
}

/** For a stand-in: its call added at the end of the journal. Returns the journal's new size. */
export function appendCall(file, size, call) {
  const line = `${JSON.stringify(call)}\n`;
  appendFileSync(journalOf(file), line);
  return size + Buffer.byteLength(line);
}
