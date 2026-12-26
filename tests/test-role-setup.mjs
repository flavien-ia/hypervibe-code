#!/usr/bin/env node
// test-role-setup.mjs - /add-role: a role taken away stops counting at the next page, and the
// accounts that existed before get the role the person chose for them.
//
// The roles were put in the session at sign-in only (30 days): a moderator demoted by the
// administrator kept their rights until they signed in again. And the backfill updated a table
// named "user", when every table of a project carries its prefix, on rows without a role, when the
// column is added with a default: it failed, or changed nobody. The real script runs here on
// throwaway projects (fixtures/fake-site.mjs), and what it writes is played.
//
//   node --import ./tests/_no-real-vault.mjs tests/test-role-setup.mjs

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fakeSites } from "./fixtures/fake-site.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const lf = (t) => t.replace(/\r\n/g, "\n");
const lire = (rel) => lf(readFileSync(join(ROOT, rel), "utf8"));
let checks = 0;
let failures = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? `   (${String(detail).slice(-900)})` : ""}`);
}
const S = fakeSites();
const SCHEMA = `import { index, pgTableCreator } from "drizzle-orm/pg-core";\n\nexport const createTable = pgTableCreator((name) => \`atelier_\${name}\`);\n\n${lire("templates/auth/users/schema-additions.ts")}`;

function installer(nom, auth, { config = {}, files = {} } = {}) {
  const dir = S.project(nom, { files: { "src/server/auth.ts": auth, "src/server/db/schema.ts": SCHEMA, "src/server/api/routers/auth.ts": lire("templates/auth/users/auth-router.ts"), ...files } });
  writeFileSync(join(dir, "roles.json"), JSON.stringify({ webDir: dir, roles: ["membre", "editeur"], defaultRole: "membre", ...config }));
  const avant = S.calls().length;
  const r = S.run("setup-role.mjs", dir, ["--config", join(dir, "roles.json")]);
  return { dir, r, calls: S.calls().slice(avant), auth: lf(readFileSync(join(dir, "src/server/auth.ts"), "utf8")) };
}
/** The body of a callback of the file, braces counted. */
function corps(text, name) {
  const m = new RegExp(`(async )?${name}\\(\\{[^}]*\\}\\)\\s*\\{`).exec(text);
  if (!m) return null;
  let depth = 1;
  let i = m.index + m[0].length;
  const start = i;
  for (; i < text.length && depth > 0; i += 1) depth += text[i] === "{" ? 1 : text[i] === "}" ? -1 : 0;
  return text.slice(start, i - 1).replace(/ as (?:\{[^}]*\}|string\[\]|string)(?: \| undefined)?/g, "");
}
/** The jwt and session callbacks of the file, on accounts that the caller changes. */
function sessions(text, comptes) {
  const lectures = [];
  const accountOf = async (id) => (lectures.push(id), comptes.get(id));
  const rolesOf = async (id) => (lectures.push(id), comptes.get(id)?.roles ?? []);
  const jwt = new Function("accountOf", "rolesOf", `return async function ({ token, user }) {${corps(text, "jwt")}};`)(accountOf, rolesOf);
  const session = new Function(`return function ({ session, token }) {${corps(text, "session")}};`)();
  return {
    lectures,
    async ouvrir(id) {
      return jwt({ token: {}, user: { id } });
    },
    async lireSession(token) {
      const t = await jwt({ token: { ...token } });
      return t && session({ session: { user: {} }, token: t }).user;
    },
  };
}

try {
  const users = lire("templates/auth/users/auth.ts");
  const combine = users.replace("// hypervibe:auth-modes users", "// hypervibe:auth-modes admin, users").replace('      if (typeof token.id !== "string") return null;', '      if (token.id === "admin") return token;\n      if (typeof token.id !== "string") return null;');
  const ancien = lire("tests/fixtures/login-3422/auth-users.ts.txt");
  for (const [nom, texte] of [["le gabarit d'aujourd'hui", users], ["la connexion combinée (admin et comptes)", combine], ["une connexion faite par la 3.4.22", ancien]]) {
    console.log(`── ${nom} ──`);
    const { r, auth } = installer(`role-${nom.length}`, texte);
    check("le script va au bout, sans avertir d'une connexion non reconnue", r.status === 0 && !/could not be wired/i.test(r.text), r.text);
    const comptes = new Map([["u1", { id: "u1", passwordChangedAt: null, roles: ["editeur"] }]]);
    const s = sessions(auth, comptes);
    const token = await s.ouvrir("u1");
    check("la session porte les rôles du compte", JSON.stringify((await s.lireSession(token))?.roles) === '["editeur"]', auth.slice(auth.indexOf("callbacks:")));
    comptes.get("u1").roles = ["membre"];
    check("un rôle changé par l'administrateur compte à la lecture suivante, sans se reconnecter", JSON.stringify((await s.lireSession(token))?.roles) === '["membre"]');
    comptes.get("u1").roles = [];
    check("... un rôle retiré aussi", JSON.stringify((await s.lireSession(token))?.roles) === "[]");
    s.lectures.length = 0;
    await s.lireSession(token);
    check("... par une seule lecture du compte", s.lectures.length === 1, s.lectures.length);
    if (texte !== users) {
      s.lectures.length = 0;
      const admin = await s.lireSession({ id: "admin" });
      check("l'administrateur, qui n'a pas de ligne en base, garde sa session, sans rôle ni lecture", admin?.id === "admin" && JSON.stringify(admin.roles) === "[]" && s.lectures.length === 0, JSON.stringify(admin));
    }
    check("le type de la session porte les rôles", /user: \{[^}]*id: string;[^}]*roles: string\[\];/.test(auth));
    check("la lecture nomme ses colonnes, gardée pour la requête (cache), et ses imports sont là", /cache\(async \(id: string\)[\s\S]{0,120}columns: \{[^}]*roles: true[^}]*\}/.test(auth) && /import \{ cache \} from "react";/.test(auth) && (auth.match(/^import \{ cache \} from "react";$/gm) ?? []).length === 1);
  }
  {
    const { r, auth } = installer("role-main", users.replace("async jwt({ token, user }) {", "jwt: async (params) => {"));
    check("une connexion réécrite à la main : dite, jamais réputée branchée", /could not be wired/i.test(r.text) && !/auth\.ts patched/.test(r.text), r.text);
    check("... et laissée telle quelle", !/token\.roles/.test(auth));
  }

  console.log("── Les comptes d'avant ──");
  {
    const { dir, r, calls } = installer("reprise", users, { config: { backfillRole: "editeur" }, files: { ".env": "DATABASE_URL=postgres://x\n" } });
    check("la reprise passe", r.status === 0 && /Backfill done/.test(r.text), r.text);
    const appel = calls.find((c) => /npx tsx/.test(c)) ?? "";
    check("... avec les variables du projet, que sa base demande", /--env-file=\.env/.test(appel), appel);
    const script = S.lastScript() ?? "";
    check("... aucun nom de table écrit à la main", !/"user"/.test(script) && /import \{ users \} from "~\/server\/db\/schema";/.test(script), script);
    // Played on a stand-in of the query builder that writes the SQL out.
    const table = { nom: '"atelier_user"', roles: { nom: '"roles"' } };
    const sql = (parts, ...vals) => parts.reduce((t, p, i) => t + p + (i < vals.length ? (vals[i]?.nom ?? vals[i]?.texte ?? String(vals[i])) : ""), "");
    const tag = Object.assign((parts, ...vals) => ({ texte: sql(parts, ...vals) }), { raw: (t) => ({ texte: t }) });
    const vues = [];
    const db = { update: (t) => ({ set: (v) => ({ where: async (w) => (vues.push({ table: t.nom, roles: v.roles.texte, ou: w.texte }), { rowCount: 3 }) }) }) };
    let sortie = "";
    let fin = null;
    if (script) {
      const AsyncFunction = (async () => {}).constructor;
      await new AsyncFunction("sql", "db", "users", "console", "process", script.replace(/^import .*$/gm, ""))(tag, db, table, { log: (t) => (sortie += t) }, { exit: (c) => (fin = c) });
    }
    check("... la table du projet, préfixe compris, et le rôle choisi", vues.length === 1 && vues[0].table === '"atelier_user"' && vues[0].roles === "ARRAY['editeur']::user_role[]", JSON.stringify(vues));
    check("... les comptes d'avant : ceux qui n'ont que le rôle par défaut, que la colonne vient de leur donner", /"roles" = ARRAY\['membre'\]::user_role\[\]/.test(vues[0]?.ou ?? "") && /"roles" IS NULL/.test(vues[0]?.ou ?? ""), vues[0]?.ou);
    check("... le nombre de comptes est dit, et le script rend la main", /"rowsAffected":3/.test(sortie) && fin === 0, sortie);
    check("... rien ne reste dans le projet", !existsSync(join(dir, ".hypervibe-backfill-roles.mts")));
    installer("reprise-meme", users);
    check("le même rôle que celui par défaut : la condition ne le vise pas (la colonne l'a déjà posé)", !/= ARRAY\[/.test(S.lastScript() ?? ""), S.lastScript());
  }

  console.log("── Ce que dit la skill ──");
  const t = lire("skills/add-role/SKILL.md");
  check("aucun UPDATE sur une table nommée à la main", !/UPDATE "user"/.test(t) && !/UPDATE "user"/.test(lire("scripts/setup-role.mjs")) && /UPDATE \$\{users\}/.test(t));
  check("un projet d'avant : la skill sait reconnaître des rôles posés à la seule connexion, et les faire relire", /only at sign-in/.test(t) && /accountOf/.test(t));
} finally {
  S.end();
}
console.log(failures ? `\n${failures} ECHEC(S) sur ${checks}` : `\n${checks} vérifications, toutes bonnes`);
process.exit(failures ? 1 : 0);
