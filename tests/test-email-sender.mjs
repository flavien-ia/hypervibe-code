#!/usr/bin/env node
// test-email-sender.mjs - /add-email keeps the sender a project already has (3.4.11): the email
// contract's sender plan (scripts/email/contract.mjs, senderPlan), and setup-email.mjs reading the
// project's own environment for it before it pushes anything. Reads and computes only: nothing is
// installed, nothing sent.
//
//   node tests/test-email-sender.mjs

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { contactRouterPlan, senderPlan } = await import(pathToFileURL(join(ROOT, "scripts", "email", "contract.mjs")).href);
const { envValue } = await import(pathToFileURL(join(ROOT, "scripts", "env-value.mjs")).href);

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${detail})`}`);
}

// The names of the two senders of today, as setup-email.mjs gives them to the plan.
const RESEND = { env: { sender: "RESEND_FROM_EMAIL" } };
const BREVO = { env: { sender: "BREVO_SENDER_EMAIL", senderName: "BREVO_SENDER_NAME" } };

console.log("── Ce que /add-email pousse comme expéditeur ──");
let p = senderPlan({ sender: { address: "onboarding@resend.dev" }, inPlace: {} }, RESEND);
check("Resend, aucun expéditeur : l'adresse de test de Resend est posée", JSON.stringify(p.pushed) === '["RESEND_FROM_EMAIL=onboarding@resend.dev"]' && p.kept.length === 0);
p = senderPlan({ sender: { address: "onboarding@resend.dev" }, inPlace: { RESEND_FROM_EMAIL: "bonjour@atelier.fr" } }, RESEND);
check("Resend, un expéditeur vérifié en place : il est gardé, rien n'est poussé", p.pushed.length === 0 && JSON.stringify(p.kept) === '["RESEND_FROM_EMAIL"]', JSON.stringify(p));
p = senderPlan({ sender: { address: "contact@atelier.fr", name: "Atelier" }, inPlace: {} }, BREVO);
check("Brevo, rien en place : l'expéditeur saisi et son nom sont posés", JSON.stringify(p.pushed) === '["BREVO_SENDER_EMAIL=contact@atelier.fr","BREVO_SENDER_NAME=Atelier"]');
p = senderPlan({ sender: { address: "autre@atelier.fr", name: "Autre" }, inPlace: { BREVO_SENDER_EMAIL: "equipe@organisation.fr", BREVO_SENDER_NAME: "Organisation" } }, BREVO);
check("Brevo, l'expéditeur de l'administrateur en place : gardé, l'adresse saisie n'écrase rien", p.pushed.length === 0 && p.kept.length === 2, JSON.stringify(p));
p = senderPlan({ sender: { address: "x@y.fr", name: "Atelier" }, inPlace: { BREVO_SENDER_EMAIL: "equipe@organisation.fr" } }, BREVO);
check("Brevo, l'adresse en place sans nom : l'adresse gardée, seul le nom manquant est posé", JSON.stringify(p.pushed) === '["BREVO_SENDER_NAME=Atelier"]' && JSON.stringify(p.kept) === '["BREVO_SENDER_EMAIL"]', JSON.stringify(p));

console.log("\n── Le script lit l'expéditeur du projet avant de pousser ──");
{
  const dir = mkdtempSync(join(tmpdir(), "hv-sender-"));
  try {
    writeFileSync(join(dir, ".env"), "AUTRE=1\n");
    writeFileSync(join(dir, ".env.local"), 'RESEND_FROM_EMAIL="bonjour@atelier.fr"\n');
    check("l'expéditeur rangé dans .env.local (là où l'équipe le dépose) est lu", envValue(dir, "RESEND_FROM_EMAIL") === "bonjour@atelier.fr");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const setup = readFileSync(join(ROOT, "scripts", "setup-email.mjs"), "utf8");
// Lot 8, step 8b: the sender's variables and its test address are its module's (meta.env); the
// script names no sender, and reads the module before its first step.
check("setup-email.mjs lit les variables de l'expéditeur et son adresse de test dans son module (meta.env), et ne nomme aucun expéditeur", /SENDER_ENV = \{ sender: SENDER\.env\.sender, \.\.\.\(SENDER\.env\.senderName \? \{ senderName: SENDER\.env\.senderName \} : \{\}\) \};/.test(setup) && /SENDER\.env\.testSender \? \{ address: SENDER\.env\.testSender \}/.test(setup) && !/RESEND_|BREVO_|"resend"|"brevo"|onboarding@|\bResend\b|\bBrevo\b|brevoSender/.test(setup));
check("... et lit par envValue, dans le projet, celles de l'expéditeur choisi, avant la première étape", /senderInPlace = Object\.fromEntries\(Object\.values\(SENDER_ENV\)\.map\(\(n\) => \[n, envValue\(WEB_DIR, n\)\]\)\);/.test(setup) && /await readSender\(\);\nawait step\("preflight", preflight\);/.test(setup));
check("... prend la règle du contrat d'envoi, et ne pousse que ce qu'elle dit manquer", /import \{ contactRouterPlan, senderPlan \} from "\.\/email\/contract\.mjs";/.test(setup) && /senderPlan\(\{ sender, inPlace: senderInPlace \}/.test(setup) && /\.\.\.pushed\]|const kvs = pushed;/.test(setup));
check("... et ne réclame une adresse que pour un expéditeur sans adresse de test, quand le projet n'en a pas", /if \(!SENDER\.env\.testSender && !senderInPlace\[SENDER_ENV\.sender\] && !contactRouterOnly\)/.test(setup));

console.log("\n── Le routeur de contact n'est écrit que s'il est voulu et s'il compile (3.4.13) ──");
const AVEC = "export const rateLimitedProcedure = t.procedure;";
let plan = contactRouterPlan({ skip: true, trpc: AVEC });
check("--no-contact-router : ni écrit ni enregistré, et c'est dit", plan.write === false && plan.reason === "asked", JSON.stringify(plan));
plan = contactRouterPlan({ trpc: "export const publicProcedure = t.procedure;" });
check("sans rateLimitedProcedure : pas écrit (il casserait la compilation)", plan.write === false && plan.reason === "no-rate-limit", JSON.stringify(plan));
plan = contactRouterPlan({ trpc: null });
check("sans trpc.ts : pas écrit", plan.write === false && plan.reason === "no-trpc", JSON.stringify(plan));
plan = contactRouterPlan({ trpc: AVEC });
check("avec rateLimitedProcedure : écrit", plan.write === true, JSON.stringify(plan));
plan = contactRouterPlan({ only: true, skip: true, trpc: AVEC });
check("--contact-router-only l'emporte : c'est tout ce qu'on lui demande", plan.write === true, JSON.stringify(plan));
check("setup-email.mjs n'écrit ni n'enregistre le routeur sans le feu vert du plan", /if \(ROUTER\.write\) \{\s*await step\("writeContactRouter", writeContactRouter\);\s*await step\("registerRouter", registerRouter\);\s*\}/.test(setup) && /contactRouterPlan\(\{\s*skip: noContactRouter,\s*only: contactRouterOnly,/.test(setup));
check("... et dit dans sa dernière ligne ce qu'il en a fait", /contactRouter: ROUTER\.write \? "written" : `skipped:\$\{ROUTER\.reason\}`/.test(setup));

{
  // Un projet de test : le routeur de contact seul, demandé après coup par la page de contact.
  const dir = mkdtempSync(join(tmpdir(), "hv-routeur-"));
  const projet = (trpc) => {
    mkdirSync(join(dir, "src", "server", "api", "routers"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", dependencies: { next: "15.0.0", "@trpc/server": "11.0.0" } }));
    writeFileSync(join(dir, "src", "server", "api", "trpc.ts"), trpc);
    writeFileSync(join(dir, "src", "server", "api", "root.ts"), 'import { createTRPCRouter } from "~/server/api/trpc";\n\nexport const appRouter = createTRPCRouter({\n  post: postRouter,\n});\n');
    writeFileSync(join(dir, "src", "server", "mail.ts"), "export async function sendMail() {}\n");
  };
  const lancer = () => spawnSync(process.execPath, [join(ROOT, "scripts", "setup-email.mjs"), "--provider", "brevo", "--name", "demo", "--web-dir", dir, "--contact-router-only"], { encoding: "utf8", windowsHide: true, env: { ...process.env, HYPERVIBE_STACK_HOME: dir } });
  try {
    projet(AVEC);
    let r = lancer();
    const routeur = join(dir, "src", "server", "api", "routers", "contact.ts");
    check("--contact-router-only : le routeur du module écrit, sans rien installer ni pousser", r.status === 0 && existsSync(routeur) && /"contactRouter":"written"/.test(r.stdout) && !/pnpm add|push-env-vars/.test(r.stdout), `${r.status} ${r.stdout.slice(-300)} ${r.stderr.slice(-300)}`);
    check("... et enregistré dans root.ts", readFileSync(join(dir, "src", "server", "api", "root.ts"), "utf8").includes("contact: contactRouter"));
    r = lancer();
    check("... relancé : rien n'est écrasé, rien n'est enregistré deux fois", r.status === 0 && readFileSync(join(dir, "src", "server", "api", "root.ts"), "utf8").split("contactRouter,").length === 2, `${r.status} ${r.stderr.slice(-300)}`);
    rmSync(dir, { recursive: true, force: true });
    projet("export const publicProcedure = t.procedure;");
    r = lancer();
    check("--contact-router-only sans rateLimitedProcedure : refusé, et rien n'est écrit", r.status !== 0 && !existsSync(routeur) && /rateLimitedProcedure/.test(`${r.stdout}${r.stderr}`), `${r.status} ${r.stderr.slice(-300)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

check("setup-email.mjs ne pousse jamais la cle du compte d'un expediteur dans un projet (D1, S30)", !/"(?:RESEND|BREVO)_API_KEY"\}=\$\{state\.apiKey\}/.test(setup) && !/kvs\.push\(`(?:RESEND|BREVO)_API_KEY/.test(setup));
if (JSON.parse(readFileSync(join(ROOT, ".claude-plugin", "plugin.json"), "utf8")).name.replace(/^hypervibe-code$/, "hypervibe") === "hypervibe") {
  check("... et sa derniere ligne dit ce que la cle propre du projet demande ensuite (la facade, ou une personne)", /projectKey: state\.keyMadeBy/.test(setup) && /byApi === true \? "by-facade" : "by-person"/.test(setup) && !/getSecret\(/.test(setup));
  // B4 (06/11/2026): a sender that also signs with its account's own key gets it published with
  // the domain's records: read first, written only when it was found, never over another record.
  const skill = readFileSync(join(ROOT, "skills", "add-email", "SKILL.md"), "utf8");
  const step3 = skill.slice(skill.indexOf("3. **The domain at the sender, and its records in the zone:**"), skill.indexOf("4. **Checked at the sender:**"));
  check("/add-email publie la signature du compte avec les enregistrements du domaine : lue d'abord, ecrite seulement trouvee, jamais par-dessus un autre enregistrement", /account-key <domain> --provider <PROVIDER>\n/.test(step3) && /`found: true` → [^\n]*account-key <domain> --provider <PROVIDER> --publish/.test(step3) && /never over another record of that name/.test(step3));
}

console.log(`\n${checks - failures}/${checks} checks`);
process.exitCode = failures ? 1 : 0;
