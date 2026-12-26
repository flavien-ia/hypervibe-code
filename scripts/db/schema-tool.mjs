// schema-tool.mjs - How a project's schema tool (drizzle.config.ts) reaches its database, when
// the database module says it must go through what the module ships (driver().schemaTool): a
// provider that signs its servers' certificates with its own authority, say. A pure function,
// so that the recette reads what setup-db writes.
//
// Only the T3 shape (`dbCredentials: { url: env.DATABASE_URL }`) is rewritten. Anything else is
// left untouched and SAID: a configuration written by hand is the person's.

const T3_SHAPE = /dbCredentials:\s*\{\s*url:\s*env\.DATABASE_URL\s*,?\s*\}/;

/**
 * @param {string|null} before the file's text, null when it does not exist
 * @param {{importLine: string, credentials: string}} tool
 * @returns {{after: string|null, changed: boolean, reason: string|null}}
 */
export function wireSchemaTool(before, { importLine, credentials }) {
  if (before == null) return { after: null, changed: false, reason: "drizzle.config.ts not found" };
  if (before.includes(credentials)) return { after: before, changed: false, reason: null };
  if (!T3_SHAPE.test(before)) return { after: null, changed: false, reason: "drizzle.config.ts does not have the expected shape" };
  let after = before.replace(T3_SHAPE, `dbCredentials: ${credentials}`);
  const imports = [...after.matchAll(/^import .*;$/gm)];
  const newline = "\n";
  if (imports.length) {
    const last = imports.at(-1);
    const at = last.index + last[0].length;
    after = `${after.slice(0, at)}${newline}${importLine}${after.slice(at)}`;
  } else {
    after = `${importLine}${newline}${after}`;
  }
  return { after, changed: true, reason: null };
}
