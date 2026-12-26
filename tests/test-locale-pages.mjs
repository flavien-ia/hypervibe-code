#!/usr/bin/env node
// test-locale-pages.mjs - On a multilingual site, the pages of the sign-in, of the admin space and
// of the agents go where the site's pages live, src/app/[locale]/.
//
// They were written at the root of src/app: /signin answered 404, and the two-step sign-in went
// beside the sign-in page people reach, whose old form then sent a password that auth.ts no longer
// read: the administrator was locked out. The real scripts run here on throwaway projects
// (fixtures/fake-site.mjs): no network, no vault, nothing installed.
//
//   node --import ./tests/_no-real-vault.mjs tests/test-locale-pages.mjs

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fakeSites } from "./fixtures/fake-site.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const lf = (t) => t.replace(/\r\n/g, "\n");
const tpl = (rel) => lf(readFileSync(join(ROOT, "templates", rel), "utf8"));
const skill = (name) => lf(readFileSync(join(ROOT, "skills", name, "SKILL.md"), "utf8"));
let checks = 0;
let failures = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? `   (${String(detail).slice(-900)})` : ""}`);
}
const S = fakeSites();
const L = "src/app/[locale]";
const PAGE = "export default function Mine() { return null; }\n";
const lire = (dir, rel) => (existsSync(join(dir, rel)) ? lf(readFileSync(join(dir, rel), "utf8")) : null);
const has = (dir, rels) => rels.every((rel) => existsSync(join(dir, rel)));
const none = (dir, rels) => rels.every((rel) => !existsSync(join(dir, rel)));
const ADMIN_FILES = { "src/server/auth.ts": tpl("auth/admin/auth.ts"), "src/lib/password.ts": tpl("auth/admin/password.ts") };
const USERS_PAGES = ["signin", "signup", "dashboard", "account"];

try {
  console.log("── Les comptes (setup-auth-users) ──");
  {
    const d = S.project("u-plain");
    const r = S.run("setup-auth-users.mjs", d, ["--name", "atelier"]);
    check("un site d'une seule langue : les pages restent sous src/app", r.status === 0 && has(d, USERS_PAGES.map((p) => `src/app/${p}/page.tsx`)), r.text);
    const m = S.project("u-locale", { locale: true });
    const rm = S.run("setup-auth-users.mjs", m, ["--name", "atelier"]);
    check("un site multilingue : les pages vont sous [locale], aucune à la racine", rm.status === 0 && has(m, USERS_PAGES.map((p) => `${L}/${p}/page.tsx`)) && none(m, USERS_PAGES.map((p) => `src/app/${p}/page.tsx`)), rm.text);
    check("... la route de l'API reste à la racine", has(m, ["src/app/api/auth/[...nextauth]/route.ts"]) && none(m, [`${L}/api`]));
    check("... les pages traduites, et leurs messages dans chaque langue", /useTranslations/.test(lire(m, `${L}/signin/page.tsx`) ?? "") && ["fr", "en"].every((l) => JSON.parse(lire(m, `messages/${l}.json`)).signin));
    check("... la liste affichée donne des adresses, jamais le dossier [locale]", /Pages written \(i18n variant\): \/signin, \/signup, \/dashboard, \/account\n/.test(rm.text), rm.text);
    for (const [nom, rel] of [
      ["sous [locale], dans un groupe", `${L}/(auth)/signin/page.tsx`],
      ["à la racine d'un site multilingue", "src/app/signup/page.tsx"],
    ]) {
      const c = S.project(`u-prise-${nom.length}`, { locale: true, files: { [rel]: PAGE } });
      const avant = JSON.stringify(S.appFiles(c));
      const rc = S.run("setup-auth-users.mjs", c, ["--name", "atelier"]);
      check(`une page déjà là ${nom} : refus net, nommée, rien d'écrit`, rc.status !== 0 && rc.text.includes(rel) && JSON.stringify(S.appFiles(c)) === avant && lire(c, rel) === PAGE && none(c, ["src/server/auth.ts"]), rc.text);
    }
    const p = S.project("u-groupe", { files: { "src/app/(site)/dashboard/page.tsx": PAGE } });
    check("un site d'une seule langue : une page rangée dans un groupe est vue aussi", S.run("setup-auth-users.mjs", p, ["--name", "atelier"]).status !== 0 && none(p, ["src/app/dashboard"]));
    // Forgot and reset are written only with an email sender: read before anything is installed.
    const files = { ".env": "BREVO_API_KEY=xkeysib-recette-000000000000\n", "src/server/mail.ts": "export async function sendMail() {}\n" };
    const e = S.project("u-email", { locale: true, files });
    const re = S.run("setup-auth-users.mjs", e, ["--name", "atelier"]);
    check("avec un expéditeur : les deux pages de réinitialisation sous [locale] aussi", re.status === 0 && has(e, [`${L}/forgot-password/page.tsx`, `${L}/reset-password/page.tsx`]) && none(e, ["src/app/forgot-password", "src/app/reset-password"]), re.text);
    const e2 = S.project("u-email-prise", { locale: true, files: { ...files, [`${L}/reset-password/page.tsx`]: PAGE } });
    const re2 = S.run("setup-auth-users.mjs", e2, ["--name", "atelier"]);
    check("... une page de réinitialisation déjà là : refus avant toute écriture", re2.status !== 0 && lire(e2, `${L}/reset-password/page.tsx`) === PAGE && none(e2, ["src/server/auth.ts", `${L}/signin`]) && !/users = createTable/.test(lire(e2, "src/server/db/schema.ts")), re2.text);
  }

  console.log("── L'espace admin (setup-auth-admin) ──");
  const adminPages = (b) => [`${b}/admin/signin/page.tsx`, `${b}/admin/(protected)/layout.tsx`, `${b}/admin/(protected)/page.tsx`, `${b}/admin/(protected)/sign-out-button.tsx`];
  {
    const d = S.project("a-plain");
    const r = S.run("setup-auth-admin.mjs", d, ["--name", "atelier"]);
    check("un site d'une seule langue : l'espace admin reste sous src/app", r.status === 0 && has(d, adminPages("src/app")), r.text);
    const m = S.project("a-locale", { locale: true });
    const rm = S.run("setup-auth-admin.mjs", m, ["--name", "atelier"]);
    check("un site multilingue : l'espace admin sous [locale], rien à la racine", rm.status === 0 && has(m, adminPages(L)) && none(m, ["src/app/admin"]), rm.text);
    check("... la route de l'API et requireAdmin() à leur place habituelle", has(m, ["src/app/api/auth/[...nextauth]/route.ts", "src/server/require-admin.ts"]));
    check("... le middleware des langues laissé tel quel, et l'avertissement dit de couvrir l'espace admin dans chaque langue", rm.json?.adminGate?.status === "existing" && /\/<locale>\/admin/.test(rm.text), rm.text);
    for (const rel of [`${L}/admin/signin/page.tsx`, "src/app/admin/signin/page.tsx", `${L}/admin/page.tsx`]) {
      const c = S.project(`a-prise-${rel.length}`, { locale: true, files: { [rel]: PAGE } });
      const rc = S.run("setup-auth-admin.mjs", c, ["--name", "atelier"]);
      check(`une page déjà là (${rel}) : refus net, nommée, rien d'écrit`, rc.status !== 0 && rc.text.includes(rel) && lire(c, rel) === PAGE && none(c, ["src/server/auth.ts", "src/server/require-admin.ts"]), rc.text);
    }
  }

  console.log("── La double authentification (setup-2fa) ──");
  {
    const jouer = (nom, opts) => {
      const d = S.project(nom, { ...opts, files: { ...ADMIN_FILES, ...opts.files } });
      return [d, S.run("setup-2fa.mjs", d, ["--name", "atelier"])];
    };
    const deuxEtapes = (d, dossier) => lire(d, `${dossier}/page.tsx`) === tpl("2fa/signin-page.tsx") && has(d, [`${dossier}/actions.ts`]);
    const [p, rp] = jouer("t-plain", { files: { "src/app/admin/signin/page.tsx": tpl("auth/admin/pages/signin.tsx") } });
    check("un site d'une seule langue : la page de connexion remplacée à sa place", rp.status === 0 && deuxEtapes(p, "src/app/admin/signin"), rp.text);
    const [m, rm] = jouer("t-locale", { locale: true, files: { [`${L}/admin/signin/page.tsx`]: tpl("auth/admin/pages/signin.tsx") } });
    check("un site multilingue : la page que l'administrateur ouvre passe à deux étapes, aucune seconde page à la racine", rm.status === 0 && deuxEtapes(m, `${L}/admin/signin`) && none(m, ["src/app/admin"]), rm.text);
    const g = `${L}/(back)/admin/signin`;
    const [r, rr] = jouer("t-groupe", { locale: true, files: { [`${g}/page.tsx`]: tpl("auth/admin/pages/signin.tsx") } });
    check("... une page rangée dans un groupe : remplacée là où elle est", rr.status === 0 && deuxEtapes(r, g) && none(r, [`${L}/admin`, "src/app/admin"]), rr.text);
    check("... la réponse dit où est la page", rr.json?.signinPage === `${g}/page.tsx`, JSON.stringify(rr.json));
    const [v, rv] = jouer("t-vide", { locale: true, files: {} });
    check("aucune page de connexion : écrite sous [locale]", rv.status === 0 && deuxEtapes(v, `${L}/admin/signin`), rv.text);
    const deux = { [`${L}/admin/signin/page.tsx`]: PAGE, "src/app/admin/signin/page.tsx": PAGE };
    const [x, rx] = jouer("t-deux", { locale: true, files: deux });
    check("une page de chaque côté : refus avant de rien faire, les deux nommées", rx.status === 1 && Object.keys(deux).every((f) => rx.text.includes(f) && lire(x, f) === PAGE) && lire(x, "src/server/auth.ts") === tpl("auth/admin/auth.ts") && none(x, [".2fa-setup"]), rx.text);
    // The state the former version left: 2FA in auth.ts, its page at the root, the old one served.
    const [y, ry] = jouer("t-ancien", { locale: true, files: { ...deux, "src/server/auth.ts": tpl("auth/admin/auth.ts"), "src/lib/auth-2fa.ts": "export {};\n" } });
    check("l'état laissé par l'ancienne version (deux pages, deux étapes déjà posées) : dit, avec le geste", ry.status === 1 && /two sign-in pages/i.test(ry.text) && ry.text.includes(`${L}/admin/signin/page.tsx`) && has(y, ["src/app/admin/signin/page.tsx"]), ry.text);
  }

  // Not every harness ships it.
  const DASHBOARD = existsSync(join(ROOT, "scripts", "setup-agent-dashboard.mjs"));
  if (DASHBOARD) {
    console.log("── Le tableau de bord des agents (setup-agent-dashboard) ──");
    const files = { ...ADMIN_FILES, "src/server/db/schema.ts": 'export const agentInvocations = pgTable("agent_invocations", { costCurrency: text("cost_currency").notNull().default("USD") });\n' };
    const dash = (b) => ["page.tsx", "[name]/page.tsx", "[name]/trigger-form.tsx", "[name]/invocations/[id]/page.tsx"].map((f) => `${b}/admin/agents/${f}`);
    const d = S.project("d-plain", { files });
    const r = S.run("setup-agent-dashboard.mjs", d, ["--web-dir", "."]);
    check("un site d'une seule langue : sous src/app/admin", r.status === 0 && has(d, dash("src/app")), r.text);
    const m = S.project("d-locale", { locale: true, files });
    const rm = S.run("setup-agent-dashboard.mjs", m, ["--web-dir", "."]);
    check("un site multilingue : sous [locale], rien à la racine", rm.status === 0 && has(m, dash(L)) && none(m, ["src/app/admin"]) && rm.json?.filesCopied.includes(`${L}/admin/agents/page.tsx`), rm.text);
    const again = S.run("setup-agent-dashboard.mjs", m, ["--web-dir", "."]);
    check("... relancé : rien de plus", again.status === 0 && again.json?.filesCopied.length === 0, again.text);
    const g = S.project("d-groupe", { locale: true, files: { ...files, [`${L}/(back)/admin/signin/page.tsx`]: PAGE } });
    S.run("setup-agent-dashboard.mjs", g, ["--web-dir", "."]);
    check("un espace admin rangé dans un groupe : le tableau de bord à côté de lui", has(g, dash(`${L}/(back)`)) && none(g, [`${L}/admin`]));
    // Pages the former version wrote at the root of a multilingual site: they answered 404.
    const o = S.project("d-ancien", { locale: true, files: { ...files, "src/app/admin/agents/page.tsx": "// moi\nexport default function AgentsListPage() {}\n" } });
    const ro = S.run("setup-agent-dashboard.mjs", o, ["--web-dir", "."]);
    check("une page de l'ancienne version, à la racine : déplacée avec ce qu'elle contient, et dit", ro.status === 0 && has(o, dash(L)) && /^\/\/ moi\n/.test(lire(o, `${L}/admin/agents/page.tsx`)) && none(o, dash("src/app")) && ro.json?.filesMoved?.length === 1, ro.text);
    const f = S.project("d-mienne", { locale: true, files: { ...files, "src/app/admin/agents/page.tsx": PAGE } });
    const rf = S.run("setup-agent-dashboard.mjs", f, ["--web-dir", "."]);
    check("une page de la personne à cette adresse : laissée, nommée, aucune seconde écrite", lire(f, "src/app/admin/agents/page.tsx") === PAGE && none(f, [`${L}/admin/agents/page.tsx`]) && rf.json?.warnings.some((w) => w.includes("src/app/admin/agents/page.tsx")), rf.text);
  }

  console.log("── La page des utilisateurs (setup-role) ──");
  {
    const roles = (nom, opts) => {
      const d = S.project(nom, { ...opts, files: { "src/server/auth.ts": tpl("auth/users/auth.ts"), "src/server/db/schema.ts": tpl("auth/users/schema-additions.ts"), "src/server/api/routers/auth.ts": tpl("auth/users/auth-router.ts"), ...opts.files } });
      writeFileSync(join(d, "roles.json"), JSON.stringify({ webDir: d, roles: ["membre", "editeur"], defaultRole: "membre" }));
      return [d, S.run("setup-role.mjs", d, ["--config", join(d, "roles.json")])];
    };
    const page = "(protected)/users/page.tsx";
    const [d, r] = roles("r-plain", {});
    check("un site d'une seule langue : sous src/app/admin", r.status === 0 && has(d, [`src/app/admin/${page}`]), r.text);
    const [m, rm] = roles("r-locale", { locale: true });
    check("un site multilingue sans espace admin : sous [locale]", rm.status === 0 && has(m, [`${L}/admin/${page}`]) && none(m, ["src/app/admin"]), rm.text);
    const [g, rg] = roles("r-groupe", { locale: true, files: { [`${L}/(back)/admin/signin/page.tsx`]: PAGE } });
    check("un espace admin rangé dans un groupe : à côté de sa page de connexion", rg.status === 0 && has(g, [`${L}/(back)/admin/${page}`]) && none(g, [`${L}/admin`]), rg.text);
  }

  console.log("── Ajouter l'espace admin à des comptes (add-auth, cas B) ──");
  {
    const files = { "src/server/auth.ts": tpl("auth/users/auth.ts") };
    const m = S.project("b-locale", { locale: true, files });
    const r = S.run("admin-pages.mjs", m, ["--web-dir", "."]);
    check("les pages de l'espace admin écrites sous [locale], requireAdmin() avec elles", r.status === 0 && has(m, adminPages(L)) && has(m, ["src/server/require-admin.ts"]) && r.json?.ok === true && r.json.written.includes(`${L}/admin/signin/page.tsx`), r.text);
    const r2 = S.run("admin-pages.mjs", m, ["--web-dir", "."]);
    check("... relancé : refus, rien d'écrasé", r2.status === 1 && r2.json?.ok === false && r2.json.taken.some((t) => t.file === `${L}/admin/signin/page.tsx`), r2.text);
    const t = skill("add-auth");
    const casB = t.slice(t.indexOf("### Case B"), t.indexOf("### Case C"));
    const casA = t.slice(t.indexOf("### Case A"), t.indexOf("### Case B"));
    check("le cas B crée la page de connexion par ce script", /admin-pages\.mjs" --web-dir <WEB_DIR>/.test(casB));
    check("... et son résumé ne parle plus d'un fichier d'identifiants", !/file that holds the PROD credentials|delete the file/.test(t) && /masked window/.test(casB.slice(casB.indexOf("**Summary**"))));
    check("le cas A renvoie au même authorize() et place les pages comme le script", /hybrid `authorize\(\)`/i.test(casA) && /\[locale\]/.test(casA) && /_i18n-merge-messages\.mjs/.test(casA));

    // The hybrid authorize() of the skill, played.
    const code = /```ts\n(\s*async authorize\(credentials, request\) \{[\s\S]*?\n)\s*```/.exec(t)?.[1];
    check("la skill porte un authorize() hybride entier", Boolean(code));
    if (code) {
      const compte = { id: "u1", email: "ana@site.fr", name: "Ana", image: null, passwordHash: "h:secret" };
      const jouer = async (credentials, { ip = "1.2.3.4", plein = [] } = {}) => {
        const cles = [];
        class TooManyAttempts extends Error {}
        const js = code.replace(/ as string \| undefined/g, "");
        const objet = new Function("clientIp", "accountKey", "checkRateLimit", "TooManyAttempts", "verifyPassword", "getAdminPasswordHash", "findAccountByEmail", "db", "users", "eq", "process", `return ({ ${js} });`)(
          () => ip,
          (_h, prefix, who) => `${prefix}${who}`,
          (k) => (cles.push(k), { allowed: !plein.includes(k) }),
          TooManyAttempts,
          async (p, h) => h === `h:${p}`,
          () => "h:admin-secret",
          async (e) => (e === compte.email ? compte : undefined),
          { query: { users: { findFirst: async ({ where }) => (where === compte.email ? compte : undefined) } } },
          { email: "email" },
          (_c, v) => v,
          { env: { ADMIN_USERNAME: "admin" } },
        );
        try {
          return { out: await objet.authorize(credentials, { headers: {} }), cles };
        } catch (e) {
          return { out: e instanceof TooManyAttempts ? "trop" : e, cles };
        }
      };
      const admin = await jouer({ username: "admin", password: "admin-secret" });
      check("la page admin (qui envoie username) ouvre l'espace admin", admin.out?.id === "admin", admin.out);
      check("... un mauvais mot de passe : refusé", (await jouer({ username: "admin", password: "x" })).out === null);
      check("... un compte ne s'ouvre jamais par la page admin", (await jouer({ username: compte.email, password: "secret" })).out === null);
      const user = await jouer({ email: compte.email, password: "secret" });
      check("la page des comptes (qui envoie email) ouvre le compte", user.out?.id === "u1", user.out);
      check("... un mauvais mot de passe, un inconnu : refusés", (await jouer({ email: compte.email, password: "x" })).out === null && (await jouer({ email: "z@z.fr", password: "x" })).out === null);
      check("... l'adresse comptée d'abord, puis le compte, sur chaque chemin", [admin, user].every((r) => r.cles[0] === "login:1.2.3.4" && r.cles[1]?.startsWith("login:account:")), JSON.stringify([admin.cles, user.cles]));
      check("... au-delà de la limite : dit au formulaire, même avec le bon mot de passe", (await jouer({ username: "admin", password: "admin-secret" }, { plein: ["login:account:admin"] })).out === "trop" && (await jouer({ email: compte.email, password: "secret" }, { plein: ["login:1.2.3.4"] })).out === "trop");
    }
  }

  console.log("── Ce que disent les skills ──");
  for (const s of ["_setup-auth-admin", "_setup-auth-users", "_setup-2fa-admin", ...(DASHBOARD ? ["add-agent-dashboard"] : []), "add-role"]) {
    check(`${s} : dit que les pages vivent sous src/app/[locale]/ sur un site multilingue`, /src\/app\/\[locale\]\/[^\n]*multilingual|multilingual[^\n]*src\/app\/\[locale\]\//i.test(skill(s)));
  }
} finally {
  S.end();
}
console.log(failures ? `\n${failures} ECHEC(S) sur ${checks}` : `\n${checks} vérifications, toutes bonnes`);
process.exit(failures ? 1 : 0);
