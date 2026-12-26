// _role-auth.mjs - The roles in the session, wired into a project's src/server/auth.ts.
//
// The session is a signed cookie valid 30 days: roles put in it at sign-in outlive the day the
// administrator takes them away. So they are read again at every read of the session, with the
// account: the read of the users template (`accountOf`) carries them, at no extra cost; a sign-in
// made before that read existed gets one of its own (`rolesOf`), kept for the request.
//
//   exposeRoles(text): { text, missing } - `missing` names what was not recognised; the file is
//   then to be left as it is (`text` is the original), never half wired.

/** The body of a callback `name({ ... }) { ... }`: { at, open, close } (offsets), or null. */
function callback(text, name) {
  const m = new RegExp(`(?:async\\s+)?\\b${name}\\(\\{[^}]*\\}\\)\\s*\\{`).exec(text);
  if (!m) return null;
  const open = m.index + m[0].length;
  let depth = 1;
  let i = open;
  for (; i < text.length && depth > 0; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}") depth -= 1;
  }
  return depth === 0 ? { at: m.index, open, close: i - 1 } : null;
}

/** `line` written just before the last `returned` of a callback, with its indentation; null when
 *  the callback does not end that way. */
function beforeLastReturn(text, name, returned, line) {
  const c = callback(text, name);
  if (!c) return null;
  const at = text.slice(c.open, c.close).lastIndexOf(returned);
  if (at < 0 || text.slice(c.open + at + returned.length, c.close).trim() !== "") return null;
  return `${text.slice(0, c.open + at)}${line}\n      ${text.slice(c.open + at)}`;
}

const ROLES_OF = `/** The roles of an account, read again at every read of the session (one read per request): a role
 *  taken away by the administrator stops counting at the next page, not at the next sign-in. */
const rolesOf = cache(async (id: string) => {
  const account = await db.query.users.findFirst({
    columns: { roles: true },
    where: eq(users.id, id),
  });
  return account?.roles ?? [];
});

`;

export function exposeRoles(source) {
  const crlf = source.includes("\r\n");
  let text = source.replace(/\r\n/g, "\n");
  const missing = [];
  const step = (what, next) => {
    if (next === null || next === text) missing.push(what);
    else text = next;
  };

  if (!/roles:\s*string\[\]/.test(text)) {
    step("the type of the session (interface Session)", text.replace(/(interface Session extends DefaultSession\s*\{\s*user:\s*\{)([^}]*?)\s*\}/, (_all, head, body) => `${head}${body}${/[;,]$/.test(body) ? "" : ";"}\n      roles: string[];\n    }`));
  }

  if (!/token\.roles\s*=/.test(text)) {
    const jwt = callback(text, "jwt");
    const reads = jwt && /const account = await accountOf\(/.test(text.slice(jwt.open, jwt.close));
    if (reads) {
      step("the columns accountOf reads", text.replace(/(const accountOf = cache\([\s\S]{0,200}?columns:\s*\{)([^}]*?)(,?)\s*\}/, (_all, head, columns) => `${head}${columns}, roles: true }`));
      step("the jwt callback", beforeLastReturn(text, "jwt", "return token;", "// Read again here, never kept from the sign-in: a role taken away stops counting at once.\n      token.roles = account.roles ?? [];"));
    } else {
      const known = ["db", "users", "eq"].every((n) => new RegExp(`import\\s*\\{[^}]*\\b${n}\\b[^}]*\\}\\s*from`).test(text));
      const marker = /^\/\/\s*hypervibe:auth-modes\b/m.exec(text);
      step("the jwt callback", known && marker ? beforeLastReturn(text, "jwt", "return token;", '// The administrator (id "admin") has no row in the database, hence no role to read.\n      if (typeof token.id === "string" && token.id !== "admin") token.roles = await rolesOf(token.id);') : null);
      if (!missing.length) {
        const c = callback(text, "jwt");
        if (!text.slice(c.at, c.open).startsWith("async")) text = `${text.slice(0, c.at)}async ${text.slice(c.at)}`;
        const m = /^\/\/\s*hypervibe:auth-modes\b/m.exec(text);
        text = `${text.slice(0, m.index)}${ROLES_OF}${text.slice(m.index)}`;
        if (!/import\s*\{[^}]*\bcache\b[^}]*\}\s*from\s*["']react["']/.test(text)) text = `import { cache } from "react";\n${text}`;
      }
    }
  }

  if (!/session\.user\.roles\s*=/.test(text)) {
    step("the session callback", beforeLastReturn(text, "session", "return session;", "if (session.user) session.user.roles = (token.roles as string[] | undefined) ?? [];"));
  }
  if (missing.length) return { text: source, missing };
  return { text: crlf ? text.replace(/\n/g, "\r\n") : text, missing };
}
