#!/usr/bin/env node
// test-account-email.mjs - One person, one account, however they type their address.
//
// The sign-up kept the address as typed and every read compared it to the letter: "Ana@site.fr"
// signed up on a phone could not sign in as "ana@site.fr", asked for a reset that never came, and
// opened a second account. New accounts are now kept in lower case. The accounts that existed are
// neither changed nor merged: one kept with capitals still opens, however its address is typed,
// and two accounts that differ by their capitals alone stay two accounts.
//
// The templates themselves are played (Node strips their types), on an in-memory table.
//
//   node --import ./tests/_no-real-vault.mjs tests/test-account-email.mjs

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const lire = (rel) => readFileSync(join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");
let checks = 0;
let failures = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? `   (${String(detail).slice(0, 500)})` : ""}`);
}
const WORK = mkdtempSync(join(tmpdir(), "hv-account-email-"));

// ─── What the templates import, in memory ───────────────────────────────────
// A condition is a function of a row; a read or a write goes through it.
const FAKES = `
const col = (name) => ({ col: name });
const tableOf = (name, cols) => ({ table: name, ...Object.fromEntries(cols.map((c) => [c, col(c)])) });
export const users = tableOf("users", ["id", "email", "name", "image", "emailVerified", "passwordHash", "passwordChangedAt"]);
export const passwordResetTokens = tableOf("tokens", ["userId", "tokenHash", "expiresAt", "consumedAt"]);
export const accounts = {}, sessions = {}, verificationTokens = {};
export const eq = (c, v) => (r) => r[c.col] === v;
export const gt = (c, v) => (r) => r[c.col] > v;
export const isNull = (c) => (r) => r[c.col] == null;
export const and = (...l) => (r) => l.every((f) => f(r));
export const inArray = (c, vs) => (r) => vs.includes(r[c.col]);
export const sql = (parts, ...vals) => {
  if (parts.join("?").trim() !== "lower(?) = ?") throw new Error("a condition this recette does not know: " + parts.join("?"));
  return (r) => String(r[vals[0].col]).toLowerCase() === vals[1];
};
export const rows = { users: [], tokens: [] };
export const seen = { columns: [], counts: [], mails: [] };
const read = ({ columns, where, limit }) => {
  seen.columns.push(columns ? Object.keys(columns) : null);
  return rows.users.filter(where ?? (() => true)).slice(0, limit ?? Infinity);
};
const values = (t, v) => { const l = Array.isArray(v) ? v : [v]; for (const x of l) rows[t.table].push({ id: "u" + (rows[t.table].length + 1), ...x }); return l.map((_, i) => rows[t.table].at(i - l.length)); };
export const db = {
  query: { users: { findFirst: async (q) => read({ ...q, limit: 1 })[0], findMany: async (q) => read(q) } },
  insert: (t) => ({ values: (v) => { const added = values(t, v); return { returning: async () => added, then: (ok) => ok() }; } }),
  update: (t) => ({ set: (v) => ({ where: (w) => { const hit = rows[t.table].filter(w); hit.forEach((r) => Object.assign(r, v)); return { returning: async () => hit, then: (ok) => ok() }; } }) }),
  delete: (t) => ({ where: async (w) => { rows[t.table] = rows[t.table].filter((r) => !w(r)); } }),
};
export const hashPassword = async (p) => "h:" + p;
export const verifyPassword = async (p, h) => h === "h:" + p;
export const checkRateLimit = (k) => (seen.counts.push(k), { allowed: true });
export const clientIp = () => null;
export const accountKey = (_h, scope, a) => scope + a.trim().toLowerCase();
export const siteUrl = () => "https://site.fr";
export const sendMail = async (m) => { seen.mails.push(m.to); };
export const escapeHtml = (t) => t, escapeForBrevo = (t) => t;
export class TRPCError extends Error { constructor(o) { super(o.message); this.code = o.code; } }
const chain = (steps) => ({
  trim: () => chain([...steps, (v) => v.trim()]), toLowerCase: () => chain([...steps, (v) => v.toLowerCase()]),
  email: () => chain([...steps, (v) => { if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(v)) throw new Error("invalid email"); return v; }]),
  min: () => chain(steps), max: () => chain(steps), optional: () => ({ parse: (v) => (v === undefined ? v : chain(steps).parse(v)) }),
  parse: (v) => steps.reduce((x, f) => f(x), v),
});
export const z = { string: () => chain([]), object: (o) => ({ parse: (v) => Object.fromEntries(Object.entries(o).map(([k, s]) => [k, s.parse(v[k])])) }) };
const procedure = { input: (s) => ({ mutation: (f) => (v) => f({ input: s.parse(v), ctx: {} }) }) };
export const createTRPCRouter = (r) => r, protectedProcedure = procedure, rateLimitedProcedure = procedure, publicProcedure = procedure;
export const cache = (f) => f;
export class CredentialsSignin extends Error {}
export const DrizzleAdapter = () => ({ getUserByEmail: async (email) => rows.users.find((r) => r.email === email) ?? null, createUser: async (u) => values(users, u)[0] });
export const Credentials = (o) => o;
export default (config) => ({ config, auth: null, handlers: null, signIn: null, signOut: null });
`;
let serial = 0;
/** One template loaded on a fresh set of fakes: { mod, rows, seen }. */
async function load(text) {
  const dir = join(WORK, `p${(serial += 1)}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  writeFileSync(join(dir, "fakes.mjs"), FAKES);
  // `class X extends Y { code = ...}`, `declare module`: Node strips them; only the imports change.
  const local = (t) =>
    t
      .replace(/^import NextAuth, \{ CredentialsSignin, type DefaultSession \} from "next-auth";$/m, 'import NextAuth, { CredentialsSignin } from "./fakes.mjs";')
      .replace(/^import Credentials from .*$/m, 'import { Credentials } from "./fakes.mjs";')
      .replace(/from "~\/server\/account-email"/g, 'from "./account-email.ts"')
      .replace(/^((?:import|\}) .*?)from "(?!\.\/|crypto)[^"]+";/gm, '$1from "./fakes.mjs";');
  const helper = join(ROOT, "templates/auth/users/account-email.ts");
  if (existsSync(helper)) writeFileSync(join(dir, "account-email.ts"), local(readFileSync(helper, "utf8").replace(/\r\n/g, "\n")));
  writeFileSync(join(dir, "mod.ts"), local(text));
  const fakes = await import(pathToFileURL(join(dir, "fakes.mjs")).href);
  return { mod: await import(pathToFileURL(join(dir, "mod.ts")).href), rows: fakes.rows, seen: fakes.seen };
}
const compte = (id, email, password = "secret") => ({ id, email, name: id, image: null, emailVerified: null, passwordHash: `h:${password}` });

try {
  console.log("── La connexion ──");
  const hybrid = /```ts\n( {6}async authorize\(credentials, request\) \{[\s\S]*?\n {6}\},\n)```/.exec(lire("skills/add-auth/SKILL.md"))?.[1];
  const users = lire("templates/auth/users/auth.ts");
  const combined = users.replace(/ {6}async authorize\([\s\S]*?\n {6}\},\n/, () => hybrid).replace("import { verifyPassword }", "import { verifyPassword, hashPassword as getAdminPasswordHash }");
  for (const [nom, text] of [["le gabarit des comptes", users], ["la connexion combinée de /add-auth", combined]]) {
    const { mod, rows, seen } = await load(`${text}\nexport const played = NextAuth;\n`.replace(/export const \{ auth, handlers, signIn, signOut \} = NextAuth\(/, "export const { config } = NextAuth("));
    const authorize = mod.config.providers[0].authorize;
    const entrer = async (email, password = "secret") => (await authorize({ email, password }, { headers: new Headers() }))?.id ?? null;
    rows.users.push(compte("neuf", "ana@site.fr"), compte("ancien", "Bob.Martin@Site.fr"), compte("deux-a", "Lea@site.fr", "un"), compte("deux-b", "lea@site.fr", "deux"), compte("trois-a", "Max@site.fr"), compte("trois-b", "MAX@site.fr"));
    check(`${nom} : une adresse tapée avec des majuscules ou des espaces ouvre son compte`, (await entrer(" Ana@Site.fr ")) === "neuf" && (await entrer("ana@site.fr")) === "neuf");
    check("... un compte d'avant, enregistré avec des majuscules, s'ouvre toujours, comme il était tapé et en minuscules", (await entrer("Bob.Martin@Site.fr")) === "ancien" && (await entrer("bob.martin@site.fr")) === "ancien" && (await entrer("BOB.MARTIN@SITE.FR")) === "ancien");
    check("... deux comptes qui ne diffèrent que par la casse restent deux comptes, chacun par sa graphie", (await entrer("Lea@site.fr", "un")) === "deux-a" && (await entrer("lea@site.fr", "deux")) === "deux-b" && (await entrer("lea@site.fr", "un")) === null);
    check("... une graphie qui n'en désigne aucun plutôt que l'autre n'en ouvre aucun", (await entrer("max@site.fr")) === null && (await entrer("Max@site.fr")) === "trois-a" && (await entrer("MAX@site.fr")) === "trois-b");
    check("... aucun compte réécrit", rows.users.map((u) => u.email).join() === "ana@site.fr,Bob.Martin@Site.fr,Lea@site.fr,lea@site.fr,Max@site.fr,MAX@site.fr");
    check("... chaque lecture nomme ses colonnes", seen.columns.length > 0 && seen.columns.every((c) => c?.length));
    const adapter = mod.config.adapter;
    check("... un fournisseur extérieur, qui donne l'adresse en minuscules, retrouve le compte d'avant au lieu d'en ouvrir un second", (await adapter.getUserByEmail("bob.martin@site.fr"))?.id === "ancien" && (await adapter.getUserByEmail("lea@site.fr"))?.id === "deux-b" && (await adapter.getUserByEmail("personne@site.fr")) === null && typeof adapter.createUser === "function");
  }

  console.log("── L'inscription et l'oubli ──");
  const senders = readdirSync(join(ROOT, "scripts/email/providers")).filter((d) => existsSync(join(ROOT, "scripts/email/providers", d, "templates/auth-router-with-reset.ts")));
  check("les routeurs de réinitialisation sont trouvés", senders.length >= 3, senders);
  for (const [nom, rel] of [["le routeur sans email", "templates/auth/users/auth-router.ts"], ...senders.map((d) => [d, `scripts/email/providers/${d}/templates/auth-router-with-reset.ts`])]) {
    const { mod, rows, seen } = await load(lire(rel));
    const r = mod.authRouter;
    const inscrire = async (email) => (async () => r.signup({ email, password: "motdepasse" }))().then(() => true, () => false);
    check(`${nom} : l'adresse est gardée sans espaces, en minuscules`, (await inscrire(" Ana@Site.FR ")) && rows.users[0]?.email === "ana@site.fr", JSON.stringify(rows.users));
    check("... la même personne ne peut pas ouvrir un second compte en changeant la casse", !(await inscrire("ANA@site.fr")) && rows.users.length === 1);
    rows.users.push(compte("ancien", "Bob@Site.fr"));
    check("... ni à côté d'un compte d'avant, gardé avec des majuscules", !(await inscrire("bob@site.fr")) && rows.users.length === 2);
    if (r.requestPasswordReset) {
      await r.requestPasswordReset({ email: " bob@site.fr " });
      const to = seen.mails.map((m) => (Array.isArray(m) ? m[0].email : m));
      check("... l'oubli retrouve le compte d'avant, et écrit à l'adresse qu'il porte", to.join() === "Bob@Site.fr" && rows.tokens.length === 1 && rows.tokens[0].userId === "ancien", JSON.stringify(to));
      await r.requestPasswordReset({ email: "Ana@site.fr" });
      check("... et le compte neuf, quelle que soit la casse tapée", rows.tokens.at(-1)?.userId !== "ancien" && rows.tokens.length === 2);
    }
  }

  console.log("── Le fichier est posé avec le code qui l'importe ──");
  {
    const dir = join(WORK, "projet");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), "{}");
    const env = { ...process.env, HYPERVIBE_STACK_HOME: join(WORK, "stack") };
    const ecrire = (...plus) => spawnSync(process.execPath, [join(ROOT, "scripts/email/email.mjs"), "template", "auth-reset-router", "--provider", senders[0], "--project-dir", dir, "--write", ...plus], { cwd: dir, encoding: "utf8", env });
    const r = ecrire();
    const file = join(dir, "src/server/account-email.ts");
    check("le routeur de réinitialisation arrive avec src/server/account-email.ts", r.status === 0 && existsSync(file), `${r.stdout}${r.stderr}`);
    if (existsSync(file)) {
      writeFileSync(file, "// the project's own\n");
      ecrire("--replace");
      check("... jamais par-dessus celui du projet", readFileSync(file, "utf8") === "// the project's own\n");
    }
    check("/add-auth, comptes seuls : le script le pose", /ensureAccountEmail\(WEB_DIR\)/.test(lire("scripts/setup-auth-users.mjs")));
  }

  console.log("── Ce que disent les skills ──");
  const twoFa = lire("skills/_setup-2fa-users/SKILL.md");
  const addAuth = lire("skills/add-auth/SKILL.md");
  check("la double authentification des comptes lit le compte par la même fonction, et signe la preuve pour l'adresse du compte", !/where: eq\(users\.email, email\)/.test(twoFa) && (twoFa.match(/await findAccountByEmail\(email\)/g) ?? []).length >= 2 && /createLoginProof\(user\.email\)/.test(twoFa));
  check("les cas de /add-auth qui changent le routeur changent aussi la lecture d'authorize()", !/where: eq\(users\.email, email\)/.test(addAuth) && /_account-email\.mjs/.test(addAuth) && /findAccountByEmail/.test(addAuth.slice(addAuth.indexOf("### Case C"))));
  check("un compte ajouté à la main l'est en minuscules", /lower\('<email>'\)/.test(lire("skills/_setup-auth-users/SKILL.md")));
} catch (e) {
  failures += 1;
  console.log(`FAIL la recette s'est arrêtée : ${e?.stack ?? e}`);
} finally {
  rmSync(WORK, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} ECHEC(S) sur ${checks}` : `\n${checks} vérifications, toutes bonnes`);
process.exit(failures ? 1 : 0);
