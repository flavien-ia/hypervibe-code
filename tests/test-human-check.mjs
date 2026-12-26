#!/usr/bin/env node
// test-human-check.mjs - The contact form's anti-robot check (decision of the author, 13/11/2026: a
// site's form was spammed by robots that passed its hidden field and its sum checked in the browser).
//
// What it holds, with fakes only (no network, no vault, no real provider):
//   - the server's verification a project receives, RUN (Node strips its types): with its secret, a
//     post without a token or with a token the fake siteverify refuses is refused; one it accepts
//     passes; without the secret it is skipped; when the provider cannot answer, or says the fault is
//     its own or the site's secret, the message goes through (never a broken form);
//   - the contact router of each sender, RUN with stubs of tRPC, zod and the mail layer, and the
//     rate-limited procedure exactly as the security setup writes it: refused (FORBIDDEN, HTTP 403)
//     without a valid token when a secret is set, sent otherwise, and refused beyond its limit per
//     address on every stack;
//   - the widget made at the account (a fake API): its request's shape, found again rather than
//     made twice, an address added by a PUT, a refused token named with its sheet's section;
//   - the stack decides: the check on a stack whose zone account serves more than its zone, the
//     neutral pair on one where it only answers the domain's names (the European one); a file the
//     person changed is kept;
//   - the token's line declared by the zone's module with its key on the pre-filled page, joining
//     the key only on the first kind of stack, and named missing by the zone's status;
//   - the privacy registry's entry written only for a project that holds the check's keys.
//
//   node tests/test-human-check.mjs

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SIDECAR = join(ROOT, "scripts", "dns", "providers", "cloudflare", "human-check");
const read = (...p) => readFileSync(join(ROOT, ...p), "utf8");
/** Whether this harness builds projects (the person's and the collaborator's): the contact page,
 *  the neutral pair, the router's setup. The administrator's harness only makes the key, and keeps
 *  the zone's status: the sections on what a project receives are passed there, and said. */
const BUILDS = existsSync(join(ROOT, "templates", "human-check")) && existsSync(join(ROOT, "templates", "contact-page"));

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${detail})`}`);
}
const work = mkdtempSync(join(tmpdir(), "hv-human-check-"));
// The project's TypeScript copied here is run as ES modules (Node strips its types).
writeFileSync(join(work, "package.json"), '{ "type": "module" }\n');
const realFetch = globalThis.fetch;
const realError = console.error;
const realWarn = console.warn;
const logged = [];
console.error = (...a) => logged.push(["error", a.map(String).join(" ")]);
console.warn = (...a) => logged.push(["warn", a.map(String).join(" ")]);

/** A fake siteverify: the requests it received, and its answer. */
function fakeSiteverify(answer) {
  const seen = [];
  globalThis.fetch = async (url, init = {}) => {
    seen.push({ url: String(url), method: init.method, body: init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : init.body });
    if (answer === "throw") throw new TypeError("fetch failed");
    if (typeof answer === "number") return new Response("oops", { status: answer });
    return new Response(JSON.stringify(answer), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  return seen;
}

try {
  // ── 1. The server's verification, run ────────────────────────────────────────
  console.log("── La vérification côté serveur, exécutée ──");
  const serverDir = join(work, "server");
  mkdirSync(serverDir);
  copyFileSync(join(SIDECAR, "server.ts"), join(serverDir, "human-check.ts"));
  if (BUILDS) copyFileSync(join(ROOT, "templates", "human-check", "server.ts"), join(serverDir, "none.ts"));
  const { verifyHuman } = await import(pathToFileURL(join(serverDir, "human-check.ts")).href);
  const none = BUILDS ? await import(pathToFileURL(join(serverDir, "none.ts")).href) : null;

  delete process.env.TURNSTILE_SECRET_KEY;
  let seen = fakeSiteverify({ success: false, "error-codes": ["invalid-input-response"] });
  let r = await verifyHuman(undefined, "1.2.3.4");
  check("sans clé secrète : la vérification est sautée, sans appel", r.ok === true && r.why === "no-secret" && seen.length === 0, JSON.stringify(r));

  process.env.TURNSTILE_SECRET_KEY = "secret-de-recette";
  seen = fakeSiteverify({ success: true });
  r = await verifyHuman(undefined, "1.2.3.4");
  check("avec la clé secrète, sans jeton : refusé, sans appel", r.ok === false && r.why === "refused" && seen.length === 0, JSON.stringify(r));
  r = await verifyHuman("x".repeat(2049), "1.2.3.4");
  check("... un jeton plus long que ce que Cloudflare documente : refusé", r.ok === false && seen.length === 0);

  seen = fakeSiteverify({ success: false, "error-codes": ["invalid-input-response"] });
  r = await verifyHuman("faux-jeton", "1.2.3.4");
  check("un faux jeton, refusé par siteverify : refusé", r.ok === false && r.why === "refused", JSON.stringify(r));
  check("... la requête : POST sur siteverify, la clé secrète, le jeton et l'adresse du visiteur", seen.length === 1 && seen[0].url === "https://challenges.cloudflare.com/turnstile/v0/siteverify" && seen[0].method === "POST" && seen[0].body?.secret === "secret-de-recette" && seen[0].body?.response === "faux-jeton" && seen[0].body?.remoteip === "1.2.3.4", JSON.stringify(seen));
  seen = fakeSiteverify({ success: false, "error-codes": ["timeout-or-duplicate"] });
  r = await verifyHuman("deja-servi", "unknown");
  check("un jeton déjà servi : refusé, et une adresse inconnue n'est pas transmise", r.ok === false && seen.length === 1 && !("remoteip" in (seen[0].body ?? {})), JSON.stringify(seen));

  seen = fakeSiteverify({ success: true, "error-codes": [] });
  r = await verifyHuman("bon-jeton", "1.2.3.4");
  check("un jeton que siteverify accepte : le message passe", r.ok === true && r.why === "passed", JSON.stringify(r));

  for (const [label, answer] of [["Cloudflare injoignable", "throw"], ["Cloudflare en erreur (HTTP 503)", 503], ["Cloudflare dit sa propre erreur (internal-error)", { success: false, "error-codes": ["internal-error"] }], ["la clé secrète du site est fausse (invalid-input-secret)", { success: false, "error-codes": ["invalid-input-secret"] }]]) {
    logged.length = 0;
    fakeSiteverify(answer);
    r = await verifyHuman("un-jeton", "1.2.3.4");
    check(`${label} : le message passe (ouvert en cas d'échec), et c'est écrit côté serveur`, r.ok === true && r.why === "unverified" && logged.some(([k]) => k === "error"), JSON.stringify({ r, logged }));
  }
  if (BUILDS) {
    r = await none.verifyHuman("n-importe", "1.2.3.4");
    check("la paire neutre (pile sans contrôle) laisse tout passer, sans appel", r.ok === true && r.why === "none");
  }

  // ── 2. The contact router of each sender, run ───────────────────────────────
  console.log("\n── Le routeur du formulaire, exécuté (chaque expéditeur) ──");
  if (!BUILDS) console.log("(ce harnais ne fait pas de projet : passé)");
  if (BUILDS) {
  const security = read("scripts", "setup-security.mjs");
  const block = security.match(/const procedureBlock = `([\s\S]*?)\n`;\n/)?.[1];
  check("la procédure limitée par adresse se lit telle que la pose la mise en sécurité", Boolean(block) && /checkRateLimit\(addressKey\(ctx\.headers\)\)/.test(block ?? ""));
  // L'adresse du visiteur est lue dans le fichier du projet (src/lib/client-ip.ts), écrit pour ce
  // que déclare son hébergeur : ici la dernière valeur de l'en-tête, celle qu'un visiteur n'écrit pas.
  const { clientIpSource } = await import(pathToFileURL(join(ROOT, "scripts", "_client-ip.mjs")).href);
  const clientIpFile = clientIpSource({ header: "x-forwarded-for", take: "last", host: "Recette", declared: true });
  const procedure = (block ?? "").replace(/\\`/g, "`").replace(/\\\$\{/g, "${");
  for (const sender of ["brevo", "resend"]) {
    const dir = join(work, `router-${sender}`);
    mkdirSync(dir);
    copyFileSync(join(SIDECAR, "server.ts"), join(dir, "human-check.ts"));
    copyFileSync(join(ROOT, "templates", "2fa", "rate-limit.ts"), join(dir, "rate-limit.ts"));
    writeFileSync(join(dir, "client-ip.ts"), clientIpFile);
    writeFileSync(join(dir, "zod.mjs"), "const chain = () => new Proxy({}, { get: (_t, k) => (k === 'parse' ? (v) => v : () => chain()) });\nexport const z = { object: () => ({ parse: (v) => v }), string: () => chain() };\n");
    writeFileSync(join(dir, "trpc-server.mjs"), "export class TRPCError extends Error { constructor({ code, message }) { super(message); this.code = code; } }\n");
    writeFileSync(join(dir, "mail.mjs"), "export const sent = [];\nexport async function sendMail(m) { sent.push(m); }\nexport const escapeForBrevo = (s) => s;\nexport const escapeHtml = (s) => s;\n");
    writeFileSync(
      join(dir, "trpc.mjs"),
      `import { TRPCError } from "./trpc-server.mjs";\nimport { checkRateLimit } from "./rate-limit.ts";\nimport { addressKey } from "./client-ip.ts";\n` +
        "function builder(mws) { return { use: (mw) => builder([...mws, mw]), input: (schema) => ({ mutation: (fn) => ({ call: async ({ input, ctx }) => { const parsed = schema.parse(input); let i = 0; const run = async () => (i < mws.length ? mws[i++]({ ctx, next: run }) : fn({ input: parsed, ctx })); return run(); } }) }) }; }\n" +
        "export const publicProcedure = builder([]);\nexport const createTRPCRouter = (o) => o;\n" +
        procedure,
    );
    const router = read("scripts", "email", "providers", sender, "templates", "contact-router.ts")
      .replace('from "zod"', 'from "./zod.mjs"')
      .replace('from "@trpc/server"', 'from "./trpc-server.mjs"')
      .replace('from "~/server/api/trpc"', 'from "./trpc.mjs"')
      .replace('from "~/server/mail"', 'from "./mail.mjs"')
      .replace('from "~/server/human-check"', 'from "./human-check.ts"')
      .replace('from "~/lib/rate-limit"', 'from "./rate-limit.ts"')
      .replace('from "~/lib/client-ip"', 'from "./client-ip.ts"');
    writeFileSync(join(dir, "contact.ts"), router);
    const { contactRouter } = await import(pathToFileURL(join(dir, "contact.ts")).href);
    const { sent } = await import(pathToFileURL(join(dir, "mail.mjs")).href);
    process.env.CONTACT_RECIPIENT_EMAIL = "moi@exemple.fr";
    let n = 0;
    const post = async (extra, ip) => {
      n += 1;
      const ctx = { headers: new Headers({ "x-forwarded-for": ip ?? `192.0.2.${n}` }) };
      try {
        return { result: await contactRouter.send.call({ input: { name: "Ada", email: "ada@exemple.fr", message: "Bonjour", ...extra }, ctx }) };
      } catch (e) {
        return { error: e.code ?? e.message };
      }
    };
    process.env.TURNSTILE_SECRET_KEY = "secret-de-recette";
    fakeSiteverify({ success: true });
    let before = sent.length;
    let out = await post({});
    check(`${sender} : avec la clé secrète, un envoi sans jeton est refusé (FORBIDDEN, soit 403), rien n'est envoyé`, out.error === "FORBIDDEN" && sent.length === before, JSON.stringify(out));
    fakeSiteverify({ success: false, "error-codes": ["invalid-input-response"] });
    out = await post({ humanToken: "faux" });
    check(`${sender} : ... un faux jeton aussi`, out.error === "FORBIDDEN" && sent.length === before, JSON.stringify(out));
    fakeSiteverify({ success: true });
    out = await post({ humanToken: "bon" });
    check(`${sender} : un jeton accepté : le message part`, out.result?.success === true && sent.length === before + 1, JSON.stringify(out));
    fakeSiteverify("throw");
    before = sent.length;
    out = await post({ humanToken: "bon" });
    check(`${sender} : Cloudflare injoignable : le message part quand même`, out.result?.success === true && sent.length === before + 1, JSON.stringify(out));
    delete process.env.TURNSTILE_SECRET_KEY;
    const calls = fakeSiteverify({ success: false });
    before = sent.length;
    out = await post({});
    check(`${sender} : sans clé secrète : le message part, sans vérification`, out.result?.success === true && sent.length === before + 1 && calls.length === 0, JSON.stringify(out));
    before = sent.length;
    out = await post({ website: "http://robot.example" });
    check(`${sender} : le champ caché rempli : faux succès, rien n'est envoyé`, out.result?.success === true && sent.length === before);
    const results = [];
    for (let i = 0; i < 6; i += 1) results.push(await post({}, `203.0.113.${sender === "brevo" ? 7 : 8}`));
    check(`${sender} : la limite par adresse refuse au-delà de son seuil (cinq envois passent, le sixième est refusé)`, results.slice(0, 5).every((x) => x.result?.success === true) && results[5].error === "TOO_MANY_REQUESTS", JSON.stringify(results.map((x) => x.error ?? "ok")));
    // Its count is its own: the same limiter, the same address, other uses.
    const { checkRateLimit } = await import(pathToFileURL(join(dir, "rate-limit.ts")).href);
    const { rateLimitedProcedure } = await import(pathToFileURL(join(dir, "trpc.mjs")).href);
    const signup = rateLimitedProcedure.input({ parse: (v) => v }).mutation(async () => ({ ok: true }));
    const signupFrom = async (ip) => {
      try {
        return await signup.call({ input: {}, ctx: { headers: new Headers({ "x-forwarded-for": ip }) } });
      } catch (e) {
        return { error: e.code ?? e.message };
      }
    };
    const flooded = `203.0.113.${sender === "brevo" ? 7 : 8}`;
    const afterFlood = await signupFrom(flooded);
    check(`${sender} : le formulaire inondé ne bloque ni la connexion ni la création de compte de la même adresse`, afterFlood.ok === true && checkRateLimit(`login:${flooded}`).allowed === true, JSON.stringify(afterFlood));
    const other = `198.51.100.${sender === "brevo" ? 7 : 8}`;
    const signups = [];
    for (let i = 0; i < 6; i += 1) signups.push(await signupFrom(other));
    const contactAfter = await post({}, other);
    check(`${sender} : ... ni l'inverse (cinq créations de compte, la sixième refusée, puis le formulaire passe pour cette adresse)`, signups[5].error === "TOO_MANY_REQUESTS" && contactAfter.result?.success === true, JSON.stringify({ last: signups[5], contactAfter }));
    // Relecture du 19/11/2026 : un visiteur qui écrit lui-même la première valeur de l'en-tête ne
    // repart plus à zéro à chaque envoi. La valeur que l'hébergeur ajoute reste la même : la limite tient.
    const host = `203.0.114.${sender === "brevo" ? 7 : 8}`;
    const forged = [];
    for (let i = 0; i < 7; i += 1) forged.push(await post({}, `198.51.100.${100 + i}, ${host}`));
    check(`${sender} : une première valeur forgée à chaque envoi ne contourne plus la limite (cinq passent, les suivants sont refusés)`, forged.slice(0, 5).every((x) => x.result?.success === true) && forged.slice(5).every((x) => x.error === "TOO_MANY_REQUESTS"), JSON.stringify(forged.map((x) => x.error ?? "ok")));
    // Sans en-tête, plus de seau commun de cinq : dix envois de suite passent encore.
    const bare = [];
    for (let i = 0; i < 10; i += 1) {
      try {
        bare.push({ result: await contactRouter.send.call({ input: { name: "Ada", email: "ada@exemple.fr", message: "Bonjour" }, ctx: { headers: new Headers() } }) });
      } catch (e) {
        bare.push({ error: e.code ?? e.message });
      }
    }
    check(`${sender} : sans adresse, cinq envois de n'importe qui ne ferment plus le formulaire à tous`, bare.filter((x) => x.result?.success === true).length >= 8, JSON.stringify(bare.map((x) => x.error ?? "ok")));
    check(`${sender} : la limite de la connexion garde sa propre clé, inchangée`, /checkRateLimit\(addressKey\(ctx\.headers\)\)/.test(procedure) && !/contact:/.test(procedure));
  }
  }

  // ── 3. The widget made at the account (a fake API) ──────────────────────────
  console.log("\n── Le widget fait sur le compte (API factice) ──");
  const zone = await import(pathToFileURL(join(ROOT, "scripts", "dns", "providers", "cloudflare", "index.mjs")).href);
  const hc = await import(pathToFileURL(join(ROOT, "scripts", "dns", "human-check.mjs")).href);
  const home = join(work, "home");
  mkdirSync(join(home, ".hypervibe"), { recursive: true });
  const env = { HYPERVIBE_STACK_HOME: home };
  const project = join(work, "projet");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "package.json"), "{}\n");
  const fakeApi = ({ widgets = [], refuse = false } = {}) => {
    const requests = [];
    const store = widgets.map((w) => ({ ...w }));
    const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    const fetchImpl = async (url, init = {}) => {
      const u = new URL(String(url));
      const path = u.pathname.replace(/^\/client\/v4/, "");
      const body = init.body ? JSON.parse(init.body) : undefined;
      requests.push({ method: init.method ?? "GET", path, query: Object.fromEntries(u.searchParams), body, auth: init.headers?.Authorization });
      if (path === "/accounts") return answer(200, { success: true, result: [{ id: "acc1", name: "Compte" }], result_info: { page: 1, total_pages: 1 } });
      if (refuse && path.includes("/challenges/")) return answer(403, { success: false, errors: [{ code: 10000, message: "Authentication error" }] });
      if (path === "/accounts/acc1/challenges/widgets" && (init.method ?? "GET") === "GET") {
        const f = (u.searchParams.get("filter") ?? "").replace(/^name:/, "").toLowerCase();
        return answer(200, { success: true, result: store.filter((w) => w.name.toLowerCase().includes(f)).map(({ secret, ...w }) => w), result_info: { page: 1, total_count: store.length } });
      }
      if (path === "/accounts/acc1/challenges/widgets" && init.method === "POST") {
        const w = { ...body, sitekey: `0xSITE${store.length + 1}`, secret: `0xSECRET${store.length + 1}` };
        store.push(w);
        return answer(200, { success: true, result: w });
      }
      const m = path.match(/^\/accounts\/acc1\/challenges\/widgets\/([^/]+)$/);
      if (m) {
        const w = store.find((x) => x.sitekey === decodeURIComponent(m[1]));
        if (!w) return answer(404, { success: false, errors: [{ code: 10404, message: "not found" }] });
        if (init.method === "PUT") Object.assign(w, body);
        return answer(200, { success: true, result: w });
      }
      return answer(404, { success: false, errors: [{ code: 7003, message: `no route ${path}` }] });
    };
    return { requests, store, fetchImpl };
  };
  const openWith = (api) => async () => {
    zone.configure({ credential: () => "jeton-de-recette", options: {}, fetchImpl: api.fetchImpl, env: {} });
    return { module: zone, provider: "cloudflare", projectDir: project, env };
  };
  const pushed = [];
  const push = (dir, names, values) => {
    pushed.push({ dir, names, values });
    return [names.siteKey, names.secret];
  };
  const applied = [];
  const apply = (dir, entry) => {
    applied.push({ dir, entry });
    return { applied: true };
  };
  let api = fakeApi();
  const made = await hc.ensure({ webDir: project, name: "monsite", domains: ["https://monsite.fr/", "monsite.vercel.app"], env, open: openWith(api), push, apply });
  const post = api.requests.find((q) => q.method === "POST");
  check("la création : POST /accounts/{compte}/challenges/widgets, ses trois champs requis (name, domains, mode managed), les domaines du site seuls, jamais localhost", post?.path === "/accounts/acc1/challenges/widgets" && post.body?.mode === "managed" && post.body?.name === "monsite contact form" && JSON.stringify(post.body?.domains) === JSON.stringify(["monsite.fr", "monsite.vercel.app"]) && JSON.stringify(Object.keys(post.body ?? {}).sort()) === JSON.stringify(["domains", "mode", "name"]), JSON.stringify(post));
  const localEnv = readFileSync(join(project, ".env"), "utf8");
  check("le .env local reçoit les clés de test publiées par Cloudflare (valables partout, localhost compris), jamais les vraies", /^NEXT_PUBLIC_TURNSTILE_SITE_KEY=1x00000000000000000000BB$/m.test(localEnv) && /^TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA$/m.test(localEnv) && !/0xSITE|0xSECRET/.test(localEnv) && made.local?.test === true, localEnv);
  check("... et les vraies vont en production seule (--no-local), les aperçus sans clé", /\[PUSH, "--target=production", "--no-local", "--stdin"\]/.test(read("scripts", "dns", "human-check.mjs")));
  // The site's server, run with the local test secret: it really asks siteverify.
  process.env.TURNSTILE_SECRET_KEY = "1x0000000000000000000000000000000AA";
  const local = fakeSiteverify({ success: true });
  const localCheck = await verifyHuman("XXXX.DUMMY.TOKEN.XXXX", "127.0.0.1");
  delete process.env.TURNSTILE_SECRET_KEY;
  check("en local, la vérification tourne vraiment, avec la clé secrète de test et le jeton factice", localCheck.ok === true && local.length === 1 && local[0].body?.secret === "1x0000000000000000000000000000000AA" && local[0].body?.response === "XXXX.DUMMY.TOKEN.XXXX", JSON.stringify(local));
  writeFileSync(join(project, ".env"), "AUTRE=1\nTURNSTILE_SECRET_KEY=ancienne\n");
  await hc.ensure({ webDir: project, name: "monsite", domains: ["monsite.fr"], env, open: openWith(api), push, apply });
  const rewritten = readFileSync(join(project, ".env"), "utf8");
  check("... une ligne déjà là est remplacée, le reste du .env gardé", /^AUTRE=1$/m.test(rewritten) && (rewritten.match(/^TURNSTILE_SECRET_KEY=/gm) ?? []).length === 1 && /^TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA$/m.test(rewritten), rewritten);
  pushed.splice(1);
  applied.splice(1);
  check("... avec le jeton du compte, en Bearer", post?.auth === "Bearer jeton-de-recette");
  check("... cherchée d'abord par son nom, puis relue après l'écriture", api.requests.some((q) => q.method === "GET" && q.query.filter === "name:monsite contact form") && api.requests.at(-1)?.method === "GET" && api.requests.at(-1)?.path === "/accounts/acc1/challenges/widgets/0xSITE1");
  check("les deux clés poussées (le secret à part), la clé publique seule dite dans la réponse", pushed.length === 1 && pushed[0].values.siteKey === "0xSITE1" && pushed[0].values.secret === "0xSECRET1" && made.siteKey === "0xSITE1" && !JSON.stringify(made).includes("0xSECRET1") && made.target === "production", JSON.stringify(made));
  check("l'entrée du registre de confidentialité écrite avec la création", applied.length === 1 && applied[0].entry.key === "cloudflare-turnstile");
  const again = await hc.ensure({ webDir: project, name: "monsite", domains: ["monsite.fr"], env, open: openWith(api), push, apply });
  check("une seconde fois : retrouvé, jamais fait deux fois", again.created === false && again.updated === false && api.store.length === 1 && !api.requests.slice(-3).some((q) => q.method === "POST"), JSON.stringify(again));
  const more = await hc.ensure({ webDir: project, name: "monsite", domains: ["autre.fr"], env, open: openWith(api), push, apply });
  const put = api.requests.find((q) => q.method === "PUT");
  check("un domaine nouveau : ajouté par un PUT, les anciens gardés", more.updated === true && put?.body?.domains?.includes("autre.fr") && put.body.domains.includes("monsite.fr") && put.body.mode === "managed", JSON.stringify(put));
  api = fakeApi({ refuse: true });
  let refusal = null;
  try {
    await hc.ensure({ webDir: project, name: "monsite", domains: ["monsite.fr"], env, open: openWith(api), push, apply });
  } catch (e) {
    refusal = e;
  }
  check("un jeton sans la ligne Turnstile : refusé, la ligne nommée, la section de la fiche donnée, rien poussé", refusal && /Account · Turnstile · Edit/.test(refusal.message) && /SETUP\.md#turnstile$/.test(refusal.procedure ?? "") && pushed.length === 3, refusal?.message);
  const st = await hc.status({ projectDir: project, env, open: openWith(api) });
  check("son état : la ligne manquante nommée", st.needed === true && st.state === "refused" && JSON.stringify(st.missing) === JSON.stringify(["Account · Turnstile · Edit"]), JSON.stringify(st));
  const dnsMod = await import(pathToFileURL(join(ROOT, "scripts", "dns", "dns.mjs")).href);
  await openWith(api)();
  const merged = await dnsMod.withHumanCheck({ module: zone, provider: "cloudflare", projectDir: project, env }, { signedIn: true, missing: [] });
  check("le statut de la zone la compte parmi ce qui manque à la clé, avec sa section (ce que /start-hypervibe-code lit)", JSON.stringify(merged.missing) === JSON.stringify(["Account · Turnstile · Edit"]) && /#turnstile$/.test(merged.procedure ?? "") && merged.humanCheck?.state === "refused", JSON.stringify(merged));
  api = fakeApi();
  await openWith(api)();
  const fine = await dnsMod.withHumanCheck({ module: zone, provider: "cloudflare", projectDir: project, env }, { signedIn: true, missing: [] });
  check("... et rien quand la clé l'a", JSON.stringify(fine.missing) === "[]" && fine.humanCheck?.state === "read", JSON.stringify(fine));

  // ── 4. The stack decides ─────────────────────────────────────────────────────
  console.log("\n── La pile décide ──");
  const euroHome = join(work, "home-euro");
  mkdirSync(join(euroHome, ".hypervibe"), { recursive: true });
  writeFileSync(join(euroHome, ".hypervibe", "stack.json"), JSON.stringify({ host: "scaleway", db: { provider: "postgres", preset: "scaleway" }, storage: { provider: "s3", preset: "scaleway" }, clock: "scaleway-jobs", process: "scaleway", forge: "forgejo", email: "brevo", dns: "cloudflare" }));
  const euroEnv = { HYPERVIBE_STACK_HOME: euroHome };
  const perf = await hc.offer({ projectDir: project, env });
  const euro = await hc.offer({ projectDir: project, env: euroEnv });
  check("la pile par défaut (le compte de la zone garde aussi les fichiers et l'horloge) : le contrôle est offert", perf.offered === true && perf.env.secret === "TURNSTILE_SECRET_KEY" && perf.env.siteKey === "NEXT_PUBLIC_TURNSTILE_SITE_KEY", JSON.stringify(perf));
  check("la pile européenne (Cloudflare ne répond qu'aux noms du domaine) : aucun contrôle, et la raison dite", euro.offered === false && /subprocessor outside the EU/.test(euro.reason ?? ""), JSON.stringify(euro));
  let refusedEuro = null;
  try {
    await hc.ensure({ webDir: project, name: "monsite", domains: ["monsite.fr"], env: euroEnv, open: openWith(fakeApi()), push, apply });
  } catch (e) {
    refusedEuro = e;
  }
  check("... et ensure n'y fait rien (6, pas pris en charge)", refusedEuro?.code === 6 && pushed.length === 3);
  if (BUILDS) {
  const siteEuro = join(work, "site-euro");
  const sitePerf = join(work, "site-perf");
  for (const d of [siteEuro, sitePerf]) mkdirSync(d);
  const inEuro = await hc.install({ webDir: siteEuro, env: euroEnv });
  const inPerf = await hc.install({ webDir: sitePerf, env });
  const serverEuro = readFileSync(join(siteEuro, "src", "server", "human-check.ts"), "utf8");
  const widgetEuro = readFileSync(join(siteEuro, "src", "components", "human-check.tsx"), "utf8");
  check("sur la pile européenne, la paire neutre : rien qui nomme le fournisseur ni ne joigne son hôte", inEuro.offered === false && !/turnstile|cloudflare/i.test(serverEuro + widgetEuro) && inEuro.files.every((f) => f.state === "written"), JSON.stringify(inEuro));
  check("sur la pile par défaut, le contrôle du compte", inPerf.offered === true && readFileSync(join(sitePerf, "src", "server", "human-check.ts"), "utf8") === readFileSync(join(SIDECAR, "server.ts"), "utf8") && readFileSync(join(sitePerf, "src", "components", "human-check.tsx"), "utf8") === readFileSync(join(SIDECAR, "widget.tsx"), "utf8"));
  const exportsOf = (t) => [...t.matchAll(/^export (?:async )?(?:function|const|type) (\w+)/gm)].map((m) => m[1]).sort().join();
  check("les deux paires ont les mêmes exports (le routeur et la page sont les mêmes partout)", exportsOf(serverEuro) === exportsOf(read("scripts", "dns", "providers", "cloudflare", "human-check", "server.ts")) && exportsOf(widgetEuro) === exportsOf(read("scripts", "dns", "providers", "cloudflare", "human-check", "widget.tsx")), `${exportsOf(serverEuro)} / ${exportsOf(widgetEuro)}`);
  check("la paire neutre ne charge rien d'ailleurs : rien n'est ajouté à la politique du site", inEuro.csp === undefined, JSON.stringify(inEuro));
  // The check's script and frame in the site's Content-Security-Policy (scripts/host/csp.mjs).
  const siteCsp = join(work, "site-csp");
  mkdirSync(siteCsp);
  writeFileSync(join(siteCsp, "next.config.mjs"), "const config = {};\n\nexport default config;\n");
  const inCsp = await hc.install({ webDir: siteCsp, env });
  const cfgCsp = readFileSync(join(siteCsp, "next.config.mjs"), "utf8");
  check("le contrôle du compte : son script et son cadre ajoutés à la politique rapportée du site", inCsp.csp?.state === "written" && /\/\/ csp-source human-check \{"script-src":\["https:\/\/challenges\.cloudflare\.com"\],"frame-src":\["https:\/\/challenges\.cloudflare\.com"\]\}/.test(cfgCsp), JSON.stringify(inCsp.csp) + cfgCsp.slice(0, 300));
  const again = await hc.csp({ webDir: siteCsp, env });
  check("... csp, pour un projet qui a déjà le contrôle : rien de plus (« current »)", again.csp?.state === "current", JSON.stringify(again));
  const noCheck = await hc.csp({ webDir: siteEuro, env: euroEnv });
  check("... et rien sur une pile sans contrôle", noCheck.csp?.state === "none", JSON.stringify(noCheck));
  const changed = await hc.install({ webDir: siteEuro, env });
  check("la paire neutre remplacée quand la pile gagne un contrôle", changed.offered === true && changed.files.every((f) => f.state === "replaced"), JSON.stringify(changed.files));
  writeFileSync(join(siteEuro, "src", "server", "human-check.ts"), "// mon code\nexport async function verifyHuman() { return { ok: true, why: 'none' }; }\n");
  const kept = await hc.install({ webDir: siteEuro, env: euroEnv });
  check("un fichier changé à la main : gardé, et dit", kept.files.find((f) => f.path === "src/server/human-check.ts")?.state === "kept" && /mon code/.test(readFileSync(join(siteEuro, "src", "server", "human-check.ts"), "utf8")), JSON.stringify(kept.files));
  }

  // ── 5. The token's line ─────────────────────────────────────────────────────
  console.log("\n── La ligne de la clé ──");
  const { accountKeys } = await import(pathToFileURL(join(ROOT, "scripts", "stack", "account-keys.mjs")).href);
  const keyPerf = (await accountKeys({ projectDir: null, env, capabilities: ["dns", "storage", "clock"] })).keys.find((k) => k.item === "CLOUDFLARE");
  const keyEuro = (await accountKeys({ projectDir: null, env: euroEnv, capabilities: ["dns", "storage", "clock"] })).keys.find((k) => k.item === "CLOUDFLARE");
  const filled = keyPerf?.prefilled ? JSON.parse(new URL(keyPerf.prefilled).searchParams.get("permissionGroupKeys")) : [];
  check("la ligne « Account · Turnstile · Edit » rejoint la clé du compte sur la pile par défaut, déclarée par le module de la zone", keyPerf?.rights.includes("Account · Turnstile · Edit") && keyPerf.from.some((f) => f.alongside && f.capability === "dns" && /#turnstile$/.test(f.procedure ?? "")), JSON.stringify(keyPerf?.rights));
  check("... sa clé sur la page préremplie : challenge_widgets, edit", filled.some((k) => k.key === "challenge_widgets" && k.type === "edit"), JSON.stringify(filled));
  check("... et le contrôle de l'état qui la lit parmi ceux de la clé", keyPerf?.checks.includes("scripts/dns/human-check.mjs status"));
  check("jamais sur la pile européenne", keyEuro && !keyEuro.rights.includes("Account · Turnstile · Edit") && !keyEuro.checks.includes("scripts/dns/human-check.mjs status"), JSON.stringify(keyEuro?.rights));

  // ── 6. The privacy registry ─────────────────────────────────────────────────
  console.log("\n── Le registre de confidentialité ──");
  const site = join(work, "site-rgpd");
  mkdirSync(site);
  applied.length = 0;
  const withoutKeys = await hc.subprocessor({ projectDir: site, webDir: site, applyIt: true, env: {}, apply });
  check("un projet sans les clés du contrôle : aucune entrée écrite, et la raison dite", withoutKeys.applied === false && applied.length === 0, JSON.stringify(withoutKeys));
  writeFileSync(join(site, ".env"), "TURNSTILE_SECRET_KEY=0xS\n");
  const withKeys = await hc.subprocessor({ projectDir: site, webDir: site, applyIt: true, env: {}, apply });
  const entry = applied[0]?.entry;
  check("un projet qui les tient : l'entrée du module écrite", withKeys.applied === true && entry?.key === "cloudflare-turnstile" && entry.country === "US" && entry.isEUResident === false, JSON.stringify(withKeys));
  check("... avec ses signes de détection (ses variables, son hôte) et sa version anglaise", JSON.stringify(entry?.detect?.env) === JSON.stringify(["NEXT_PUBLIC_TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY"]) && entry.detect.hosts.includes("challenges.cloudflare.com") && typeof entry.i18n?.en?.purpose === "string");
  const audit = existsSync(join(ROOT, "scripts", "rgpd-audit.mjs")) ? read("scripts", "rgpd-audit.mjs") : null;
  if (audit !== null) check("l'audit la détecte par ses variables, et lui donne la commande du module", /human-check\.mjs subprocessor --apply/.test(audit) && /names\.some\(\(n\) => envNames\.has\(n\)\)/.test(audit));

  // ── 7. What the project receives is wired ───────────────────────────────────
  console.log("\n── Le formulaire est branché ──");
  if (!BUILDS) console.log("(ce harnais ne fait pas de projet : passé)");
  if (BUILDS) {
  for (const variant of ["plain", "i18n"]) {
    const page = read("templates", "contact-page", `${variant}.tsx`);
    check(`la page ${variant} rend le contrôle et envoie son jeton, renouvelé après chaque envoi`, /import \{ HumanCheck \} from "~\/components\/human-check";/.test(page) && /<HumanCheck onToken=\{setHumanToken\} resetKey=\{checkRound\} \/>/.test(page) && /mutation\.mutate\(\{ \.\.\.data, humanToken \}\)/.test(page) && (page.match(/setCheckRound\(/g) ?? []).length === 2);
    check(`la page ${variant} dit le refus du contrôle`, /err\.data\?\.code === "FORBIDDEN"/.test(page));
  }
  for (const lang of ["fr", "en"]) check(`le message du refus en ${lang}`, typeof JSON.parse(read("templates", "contact-page", `messages-${lang}.json`)).contact.errors.humanCheck === "string");
  const se = read("scripts", "setup-email.mjs");
  check("le routeur posé, les deux fichiers du contrôle viennent avec lui (même routeur déjà là)", /import \{ install as installHumanCheck \} from "\.\/dns\/human-check\.mjs";/.test(se) && (se.match(/await writeHumanCheck\(\);/g) ?? []).length === 2);
  const skill = read("skills", "_create-contact-page", "SKILL.md");
  check("la page de contact fait le contrôle par la façade, sans nommer le fournisseur", /scripts\/dns\/human-check\.mjs"/.test(skill) && /"\$HC" install --web-dir/.test(skill) && (/"\$HC" ensure --web-dir/.test(skill) || /Do not run `ensure` here/.test(skill)) && !/cloudflare|turnstile/i.test(skill));
  }
} finally {
  globalThis.fetch = realFetch;
  console.error = realError;
  console.warn = realWarn;
  delete process.env.TURNSTILE_SECRET_KEY;
  delete process.env.CONTACT_RECIPIENT_EMAIL;
  rmSync(work, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} vérifications`);
if (failures) process.exit(1);
