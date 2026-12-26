// fixtures/opencode-glob.mjs - OpenCode's own matching of a permission table, for the recettes that
// read hooks/opencode.permission.json (tests/test-hooks.mjs, tests/test-guard-coverage.mjs).
// One model, read in OpenCode's source (packages/core/src/util/wildcard.ts, 16/10/2026): backslashes
// read as slashes, `*` for anything INCLUDING a line break, `?` for one character, a final " *" made
// optional, and the LAST matching rule wins. Until R7 the two recettes kept a model each, one of them
// older (no line break under `*`, `?` taken literally): the same table read two ways.

/** A glob of the table, as OpenCode compiles it. */
export function asGlob(glob) {
  let escaped = glob.replaceAll("\\", "/").replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  if (escaped.endsWith(" .*")) escaped = `${escaped.slice(0, -3)}( .*)?`;
  return new RegExp(`^${escaped}$`, "s");
}

/** What a table answers a command line: the verdict of its last matching rule, "allow" when none. */
export function openCodeSays(table, command) {
  let said = "allow";
  const input = String(command).replaceAll("\\", "/");
  for (const [glob, verdict] of Object.entries(table ?? {})) if (asGlob(glob).test(input)) said = verdict;
  return said;
}
