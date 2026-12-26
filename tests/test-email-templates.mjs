#!/usr/bin/env node
// test-email-templates.mjs - The promises of the code a project receives to send mail, now shipped by
// each sender's module (scripts/email/providers/<p>/templates/, lot 8, step 4):
//   - each module ships the three roles (mail layer, contact router, password reset router), and its
//     package pinned to the major version its code is written for;
//   - every sender's client is built at the first send, never when the module loads: an SDK may
//     refuse to be built without a key, and every router that sends mail imports this module, so a
//     project without its key yet lost its whole API (3.4.11 for Resend; the same rule for Brevo);
//   - a password reset request never tells the caller that the email failed (that would say the
//     account exists), and an unknown address waits about as long as a send takes;
//   - no template is left where the harness used to keep them (templates/email/).
// Reads the templates as text: they are TypeScript, copied into a project, never run here.
//
//   node tests/test-email-templates.mjs

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PROVIDERS = join(ROOT, "scripts", "email", "providers");
const read = (p, f) => readFileSync(join(PROVIDERS, p, "templates", f), "utf8");

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${detail})`}`);
}

/** The lines of a module that run when it loads: outside any function, class or object body. */
function topLevel(text) {
  let depth = 0;
  const out = [];
  for (const line of text.split("\n")) {
    if (depth === 0) out.push(line);
    for (const c of line) {
      if (c === "{") depth += 1;
      if (c === "}") depth = Math.max(0, depth - 1);
    }
  }
  return out.join("\n");
}

const C = await import(pathToFileURL(join(ROOT, "scripts", "email", "contract.mjs")).href);
const senders = readdirSync(PROVIDERS).filter((p) => existsSync(join(PROVIDERS, p, "index.mjs"))).sort();

console.log("── Chaque module livre les trois rôles, et son paquet épinglé quand il en a un ──");
// Scaleway Transactional Email joined them on 26/11/2026 (decision of the author, the European stack's second sender).
check("les modules d'envoi livrés sont ceux attendus", JSON.stringify(senders) === JSON.stringify(["brevo", "resend", "scaleway-tem"]), senders.join(", "));
for (const p of senders) {
  const mod = await import(pathToFileURL(join(PROVIDERS, p, "index.mjs")).href);
  const files = mod.meta.templates?.files ?? [];
  check(`${p} : les trois rôles, chacun avec son fichier présent`, JSON.stringify(files.map((f) => f.role).sort()) === JSON.stringify([...C.TEMPLATE_ROLES].sort()) && files.every((f) => existsSync(join(PROVIDERS, p, "templates", f.file))));
  // Brevo's mail layer needs no package since 22/11/2026 (decision D2: fetch alone); every package a
  // module still declares is pinned to its major version.
  const pkgs = mod.meta.templates?.packages ?? [];
  check(`${p} : ${pkgs.length ? "le paquet épinglé à sa version majeure, sans accent circonflexe (l'invite de Windows le lit comme un échappement)" : "aucun paquet, et son code n'en importe aucun"}`, pkgs.length ? pkgs.every((s) => /@\d+$/.test(s)) : !/^import\s.+from\s+"(?![~.])/m.test(read(p, files.find((f) => f.role === "mail")?.file ?? "mail.ts")));
  const served = await mod.templates();
  check(`${p} : le verbe templates rend les trois fichiers tels qu'ils sont`, served.length === 3 && served.every((t) => t.content === read(p, files.find((f) => f.role === t.role).file)));
}
check("plus aucun gabarit d'envoi à l'ancienne place (templates/email/)", !existsSync(join(ROOT, "templates", "email")));
check("... ni les routeurs de réinitialisation propres à un fournisseur", !readdirSync(join(ROOT, "templates", "auth", "users")).some((f) => /auth-router-with-reset-/.test(f)));

console.log("\n── Les scripts demandent le code par son rôle, jamais à un fournisseur nommé ──");
const se = readFileSync(join(ROOT, "scripts", "setup-email.mjs"), "utf8");
check("setup-email installe les paquets que déclare le module de l'expéditeur", /const \{ packages \} = await templateFor\(await senderModule\(\), "mail"\);/.test(se) && /run\(`pnpm add \$\{packages\.join\(" "\)\}`, WEB_DIR\)/.test(se));
check("... et aucun `pnpm add` vide quand il n'en déclare aucun (Brevo, 22/11/2026)", /if \(!packages\?\.length\) \{[\s\S]{0,200}?return;\s*\}/.test(se) && se.indexOf("if (!packages?.length)") < se.indexOf("run(`pnpm add"));
check("... et pose le code d'envoi et le routeur du formulaire par leur rôle", (se.match(/templateFor\(await senderModule\(\), "mail"\)/g) ?? []).length === 2 && /templateFor\(await senderModule\(\), "contact-router"\)/.test(se) && !/templates\/email|email\/\$\{provider\}/.test(se));
const sa = readFileSync(join(ROOT, "scripts", "setup-auth-users.mjs"), "utf8");
check("setup-auth-users pose le routeur de réinitialisation que fournit le module de l'expéditeur", /"auth-reset-router"\)\)\.content/.test(sa) && !/auth-router-with-reset-/.test(sa));

console.log("\n── Resend : le client se construit au premier envoi ──");
const resendMail = read("resend", "mail.ts");
check("aucun « new Resend( » ne s'exécute au chargement du module", !/new Resend\(/.test(topLevel(resendMail)) && /new Resend\(process\.env\.RESEND_API_KEY\)/.test(resendMail));
check("sans clé, l'envoi dit pourquoi au lieu de faire tomber le module", /if \(!process\.env\.RESEND_API_KEY\)\s*\{\s*throw new Error\(/.test(resendMail));
check("l'envoi passe par le client construit à la demande", /await resend\(\)\.emails\.send\(/.test(resendMail) && !/await resend\.emails\.send\(/.test(resendMail));
check("témoin : l'ancien module serait vu", /new Resend\(/.test(topLevel('import { Resend } from "resend";\nconst resend = new Resend(process.env.RESEND_API_KEY);\n')));

console.log("\n── Brevo : rien n'est lu au chargement, le jeton se demande au premier envoi (22/11/2026) ──");
const brevoMail = read("brevo", "mail.ts");
const brevoTop = topLevel(brevoMail);
check("rien ne lit l'environnement ni n'appelle Brevo au chargement du module", !/process\.env/.test(brevoTop) && !/\bfetch\(/.test(brevoTop) && !/^import\s/m.test(brevoMail));
check("les identifiants se lisent dans l'envoi, et leur absence est dite par lui", /function credentials\(\): Credentials \{[\s\S]*?process\.env\.BREVO_CLIENT_ID[\s\S]*?throw new Error\("sendMail: BREVO_CLIENT_ID and BREVO_CLIENT_SECRET/.test(brevoMail));
check("le jeton se demande toujours avec la portée de l'envoi", /scope: SCOPE/.test(brevoMail) && /const SCOPE = "transactional\.email:write";/.test(brevoMail));
check("témoin : un client construit au chargement serait vu", /new BrevoClient\(/.test(topLevel('import { BrevoClient } from "@getbrevo/brevo";\nconst client = new BrevoClient({ apiKey: process.env.BREVO_API_KEY! });\n')));
check("témoin : une lecture de l'environnement au chargement serait vue", /process\.env/.test(topLevel('const id = process.env.BREVO_CLIENT_ID;\n')));
check("les accolades d'une valeur insérée restent échappées (Brevo lit {{ comme son propre langage)", /export function escapeForBrevo\(/.test(brevoMail) && /\\\{\/g, "&#123;"/.test(brevoMail));

console.log("\n── Scaleway : rien n'est lu au chargement, la clé du projet se lit dans l'envoi (26/11/2026) ──");
{
  const temMail = read("scaleway-tem", "mail.ts");
  const temTop = topLevel(temMail);
  check("rien ne lit l'environnement ni n'appelle Scaleway au chargement du module, aucun paquet importé", !/process\.env/.test(temTop) && !/\bfetch\(/.test(temTop) && !/^import\s/m.test(temMail));
  check("la clé et le Project du projet se lisent dans l'envoi, et leur absence est dite par lui", /function credentials\(\)[^{]*\{[\s\S]*?process\.env\.SCALEWAY_TEM_SECRET_KEY[\s\S]*?process\.env\.SCALEWAY_TEM_PROJECT_ID[\s\S]*?throw new Error\(\s*"sendMail: SCALEWAY_TEM_SECRET_KEY and SCALEWAY_TEM_PROJECT_ID/.test(temMail));
  check("l'envoi part du Project du projet, la clé en en-tête, jamais dans l'adresse", /project_id: projectId/.test(temMail) && /"X-Auth-Token": secretKey/.test(temMail) && !/secret|key/i.test(temMail.match(/const API = "([^"]+)"/)?.[1] ?? "x"));
  check("un texte accompagne toujours le HTML (Scaleway exige les deux)", /text: options\.text \?\? textOf\(options\.html\)/.test(temMail));
  check("témoin : une lecture de l'environnement au chargement serait vue", /process\.env/.test(topLevel('const key = process.env.SCALEWAY_TEM_SECRET_KEY;\n')));
}

console.log("\n── Mot de passe oublié : la même réponse, que le compte existe ou non ──");
for (const v of senders) {
  const t = read(v, "auth-router-with-reset.ts");
  const start = t.indexOf("requestPasswordReset:");
  const body = t.slice(start, t.indexOf("return { success: true };", start));
  const tryAt = body.indexOf("try {");
  const sendAt = body.indexOf("await sendMail(");
  const catchAt = body.indexOf("} catch (e) {");
  check(`${v} : l'envoi est dans un try, son échec reste côté serveur`, tryAt > 0 && tryAt < sendAt && sendAt < catchAt && /console\.error\("\[auth\] password reset email not sent:"/.test(body), `${tryAt} ${sendAt} ${catchAt}`);
  check(`${v} : le catch ne relance rien et ne répond rien d'autre`, !/throw\b/.test(body.slice(catchAt, body.indexOf("} else {", catchAt))) && !/return\b/.test(body.slice(catchAt)));
  check(`${v} : une adresse inconnue attend à peu près le temps d'un envoi`, /await new Promise\(\(resolve\) => setTimeout\(resolve, 250 \+ Math\.floor\(Math\.random\(\) \* 400\)\)\);/.test(body.slice(body.indexOf("} else {"))));
}

console.log("\n── Un lien de réinitialisation se retrouve par son empreinte et ne sert qu'une fois (relecture du 19/11/2026) ──");
{
  const { createHash } = await import("node:crypto");
  for (const v of senders) {
    const t = read(v, "auth-router-with-reset.ts").replace(/\r\n/g, "\n");
    const ask = t.slice(t.indexOf("requestPasswordReset:"), t.indexOf("resetPassword:"));
    const reset = t.slice(t.indexOf("resetPassword:"));
    // The function the router keeps a link by, run: the SHA-256 of the token, in hexadecimal.
    const fn = /const tokenHashOf = \(token: string\) => (createHash\("sha256"\)\.update\(token\)\.digest\("hex"\));/.exec(t)?.[1];
    const run = fn ? new Function("createHash", "token", `return ${fn};`) : null;
    check(`${v} : l'empreinte gardée d'un lien est son SHA-256, calculable sans rien lire en base`, Boolean(run) && run(createHash, "jeton") === createHash("sha256").update("jeton").digest("hex") && /import \{ createHash, randomBytes \} from "crypto";/.test(t));
    check(`${v} : la réinitialisation ne lit plus tous les liens vivants, et ne hache plus le lien contre chacun`, !/findMany\(/.test(reset) && !/verifyPassword\(input\.token/.test(reset) && !/for \(const c of candidates\)/.test(reset));
    const consume = /await db\s*\.update\(passwordResetTokens\)\s*\.set\(\{ consumedAt: new Date\(\) \}\)\s*\.where\(\s*and\(\s*eq\(passwordResetTokens\.tokenHash, tokenHashOf\(input\.token\)\),\s*isNull\(passwordResetTokens\.consumedAt\),\s*gt\(passwordResetTokens\.expiresAt, new Date\(\)\),\s*\),\s*\)\s*\.returning\(\{ userId: passwordResetTokens\.userId \}\);/.exec(reset);
    check(`${v} : le lien est trouvé par son empreinte et consommé dans la même instruction (deux demandes simultanées ne passent pas toutes les deux)`, Boolean(consume) && reset.indexOf("if (!used) {") > consume.index && reset.indexOf("await hashPassword(input.newPassword)") > reset.indexOf("if (!used) {"));
    const changed = reset.indexOf("passwordChangedAt: new Date()");
    const others = reset.indexOf("and(eq(passwordResetTokens.userId, used.userId), isNull(passwordResetTokens.consumedAt))");
    check(`${v} : une fois le mot de passe changé, les autres liens du compte sont consommés`, changed > 0 && others > changed);
    const end = ask.indexOf("and(eq(passwordResetTokens.userId, user.id), isNull(passwordResetTokens.consumedAt))");
    const insert = ask.indexOf("db.insert(passwordResetTokens)");
    check(`${v} : demander un lien met fin aux liens demandés avant, et garde l'empreinte, jamais le jeton`, end > 0 && insert > end && /tokenHash: tokenHashOf\(rawToken\),/.test(ask) && !/hashPassword\(rawToken\)/.test(ask));
    const count = ask.indexOf("const mayAsk = user ? checkRateLimit(`reset:account:${user.id}`).allowed : false;");
    check(`${v} : une seconde clé, par compte, sur la demande : au-delà, la même réponse et rien n'est envoyé`, count > 0 && ask.indexOf("if (user && mayAsk) {") > count && ask.indexOf("} else {") > ask.indexOf("await sendMail("));
  }
  const schema = readFileSync(join(ROOT, "templates", "auth", "users", "schema-additions-reset-tokens.ts"), "utf8");
  check("le schéma garde l'index sur l'empreinte, et dit qu'elle n'est pas un hachage lent", /tokenHashIdx: index\("password_reset_token_hash_idx"\)\.on\(t\.tokenHash\)/.test(schema) && /SHA-256/.test(schema) && !/hash via scrypt/.test(schema));
}

console.log("\n── Le lien de réinitialisation lit l'adresse du site (C17, lot 8, 6d) ──");
for (const v of senders) {
  const t = read(v, "auth-router-with-reset.ts");
  check(`${v} : le lien part de siteUrl(), jamais de localhost`, t.includes('import { siteUrl } from "~/lib/site-url";') && t.includes("const resetUrl = `${siteUrl()}/reset-password?token=${rawToken}`;") && !t.includes("http://localhost:3000"));
}

console.log("\n── Le formulaire de contact n'écrit jamais à l'adresse d'expédition (C16) ──");
for (const v of senders) {
  const t = read(v, "contact-router.ts");
  const guard = t.indexOf("const to = process.env.CONTACT_RECIPIENT_EMAIL?.trim();");
  const send = t.indexOf("await sendMail(");
  check(`${v} : sans destinataire, une erreur dite et rien d'envoyé`, guard > 0 && guard < send && /if \(!to\) \{[\s\S]*?throw new TRPCError\(/.test(t.slice(guard, send)) && !t.includes("CONTACT_RECIPIENT_EMAIL ??"));
}

console.log("\n── Un message de contact qui cite une adresse locale arrive quand même (relecture du 19/11/2026) ──");
for (const v of senders) {
  const mail = read(v, "mail.ts");
  const contact = read(v, "contact-router.ts");
  const reset = read(v, "auth-router-with-reset.ts");
  const send = contact.slice(contact.indexOf("await sendMail("));
  check(`${v} : le refus des liens vers le poste ne lit pas un mail qui porte les mots d'un visiteur`, /if \(options\.allowLocalLinks !== true\) refuseLocalLinks\(/.test(mail) && !/^\s*refuseLocalLinks\(options\./m.test(mail) && /allowLocalLinks\?: boolean;/.test(mail));
  check(`${v} : le formulaire de contact le dit, à son envoi`, /allowLocalLinks: true,/.test(send.slice(0, send.indexOf("});"))));
  check(`${v} : le mail de réinitialisation, lui, reste refusé s'il porte un lien vers le poste`, !reset.includes("allowLocalLinks"));
}

console.log("\n── La façade pose l'adresse du site avec le gabarit qui la lit ──");
{
  const dir = mkdtempSync(join(tmpdir(), "hv-tpl-"));
  const stack = mkdtempSync(join(tmpdir(), "hv-stack-"));
  try {
    writeFileSync(join(dir, "package.json"), "{}");
    const r = spawnSync(process.execPath, [join(ROOT, "scripts", "email", "email.mjs"), "template", "auth-reset-router", "--provider", senders[0], "--project-dir", dir, "--write"], { cwd: dir, encoding: "utf8", env: { ...process.env, HYPERVIBE_STACK_HOME: stack } });
    check("le routeur de réinitialisation écrit, et src/lib/site-url.ts avec lui", r.status === 0 && existsSync(join(dir, "src", "server", "api", "routers", "auth.ts")) && existsSync(join(dir, "src", "lib", "site-url.ts")), `${r.stdout}${r.stderr}`.slice(0, 300));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(stack, { recursive: true, force: true });
  }
}

console.log("\n── Le plan gratuit de chaque expéditeur, daté, à titre d'exemple (C30) ──");
{
  const r = spawnSync(process.execPath, [join(ROOT, "scripts", "email", "email.mjs"), "providers"], { encoding: "utf8" });
  let list = [];
  try {
    list = JSON.parse(r.stdout).providers;
  } catch {
    list = [];
  }
  check("chaque expéditeur dit son plan gratuit et la date où il a été relevé", list.length > 0 && list.every((p) => typeof p.free === "string" && /^\d{4}-\d{2}-\d{2}$/.test(String(p.checked))), r.stdout.slice(0, 300));
}

console.log(`\n${checks - failures}/${checks} checks`);
process.exitCode = failures ? 1 : 0;
