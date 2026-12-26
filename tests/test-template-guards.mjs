#!/usr/bin/env node
// test-template-guards.mjs - Ce que les gabarits laissent passer d'une adresse venue d'ailleurs.
//
// Trois défauts de la même famille, corrigés en 3.3.11 (le premier repris en 3.4.19), tenus ici :
//   - une adresse de retour lue dans l'URL (`callbackUrl`) partait telle quelle dans le routeur
//     après la connexion : `javascript:...` y est exécuté, `//hote` mène ailleurs ;
//   - le lien d'une notification (cloche, notification système) était suivi tel quel ;
//   - l'adresse d'un abonnement aux notifications, déclarée par le navigateur donc par
//     l'utilisateur, était acceptée quelle qu'elle soit, et le serveur y écrivait ensuite.
// Et un quatrième, d'une autre famille : la commande Stripe qui liste les profils affichait la
// clé de test en clair quand une skill la lançait sans filtre.
//
// Les règles sont LUES dans les gabarits (le filtre tel qu'il est écrit, la liste telle qu'elle
// est écrite), puis jouées sur des adresses. Aucun réseau, aucun compte.
//
//   node tests/test-template-guards.mjs

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const lire = (rel) => readFileSync(join(ROOT, rel), "utf8");

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 500)})`}`);
}

// ── 1. Un chemin de ce site, et rien d'autre ──
// 3.4.19 : le filtre d'avant (un `/` en tête, ni `/` ni `\` derrière, un motif sur le texte brut)
// laissait passer `/\t/evil.com` : le navigateur retire tabulations et retours à la ligne avant de
// lire une adresse, et en fait `//evil.com`, un autre site (signalé le 28/10/2026). Chaque gabarit lit
// désormais l'adresse par le lecteur d'adresses (`new URL`) dans une fonction à lui, `internalPath`.
// Cette fonction est TIRÉE du texte de chaque gabarit, ses annotations de type retirées, puis jouée
// avec le lecteur d'adresses de Node (celui des navigateurs, WHATWG) : rien n'est recopié ici.
const ORIGINE = "https://site.exemple";
const INTERNES = ["/", "/admin", "/admin/commandes?page=2", "/admin/clients?tri=nom&page=3#liste", "/a/b#c"];
const AILLEURS = [
  "/\t/evil.com",
  new URLSearchParams("callbackUrl=/%09/evil.com").get("callbackUrl"),
  new URLSearchParams("callbackUrl=/%0A/evil.com").get("callbackUrl"),
  new URLSearchParams("callbackUrl=/%0D/evil.com").get("callbackUrl"),
  "/\n/evil.com",
  "/\r/evil.com",
  "/\r\n/evil.com",
  "\t//evil.com",
  " //evil.com",
  "//evil.com",
  "///evil.com",
  "/\\evil.com",
  "\\\\evil.com",
  "/\t\\evil.com",
  "/.//evil.com",
  "/a/..//evil.com",
  "/./\\evil.com",
  `${ORIGINE}//evil.com`,
  "https://evil.com",
  "http://evil.com",
  "http:evil.com",
  "HTTPS://evil.com",
  "https://site.exemple.evil.com/",
  "https://site.exemple@evil.com/",
  "javascript:alert(1)",
  "JaVaScRiPt:alert(1)",
  "\tjavascript:alert(1)",
  "java\tscript:alert(1)",
  "data:text/html,x",
  "https://ex ample.com/",
  "http://[::1",
  "",
];

/**
 * La fonction `internalPath` telle que le gabarit l'écrit, ses seules annotations de type retirées
 * (sa signature), compilée avec `global` (window ou self) pour seul monde. null si elle manque ou ne
 * se lit pas.
 */
function fonctionDe(source, global) {
  const at = source.indexOf("function internalPath(");
  if (at < 0) return null;
  const finParams = source.indexOf(")", at);
  const ouvre = source.indexOf("{", finParams);
  if (finParams < 0 || ouvre < 0) return null;
  let profondeur = 0;
  let ferme = -1;
  for (let i = ouvre; i < source.length; i += 1) {
    if (source[i] === "{") profondeur += 1;
    else if (source[i] === "}") {
      profondeur -= 1;
      if (profondeur === 0) {
        ferme = i;
        break;
      }
    }
  }
  if (ferme < 0) return null;
  const signature = source.slice(at, ouvre);
  if (!/^function internalPath\(raw: string \| null \| undefined\): string \| null\s*$/.test(signature)) return null;
  const corps = source.slice(ouvre, ferme + 1);
  try {
    return { corps, f: new Function(global, `return function internalPath(raw) ${corps};`)({ location: { origin: ORIGINE } }) };
  } catch {
    return null;
  }
}

/** Ce qu'une navigation vers `chemin` atteint, lu comme un navigateur le lit depuis ce site. */
const atteint = (chemin) => new URL(chemin, `${ORIGINE}/admin/signin`).origin;

// Toutes les adresses faites de quelques morceaux piégés suivis d'un hôte : aucune ne doit sortir du site.
const MORCEAUX = ["/", "\\", "\t", "\n", "\r", " ", ".", "..", "%2F", "%5C", "%09", ":", "@", "?", "#", "http:", "https:", "javascript:"];
const FUZZ = [];
for (const a of MORCEAUX) {
  FUZZ.push(`${a}evil.com`);
  for (const b of MORCEAUX) {
    FUZZ.push(`${a}${b}evil.com`);
    for (const c of MORCEAUX) FUZZ.push(`${a}${b}${c}evil.com`);
  }
}

const GABARITS = [
  ["templates/auth/admin/pages/signin.tsx", "window", "la connexion de l'admin", "/admin"],
  ["templates/2fa/signin-page.tsx", "window", "la connexion à deux facteurs", "/admin"],
  ["templates/auth-signin/plain.tsx", "window", "la connexion des membres", "/dashboard"],
  ["templates/auth-signin/i18n.tsx", "window", "la connexion des membres (traduite)", "/dashboard"],
  ["templates/notif-center/notification-bell.tsx", "window", "la cloche", null],
  ["templates/push/sw-push-handlers.ts", "self", "le clic sur une notification système", null],
];
const corps = new Set();
for (const [fichier, global, quoi, repli] of GABARITS) {
  if (!existsSync(join(ROOT, fichier))) {
    check(`${quoi} : le gabarit existe (${fichier})`, false);
    continue;
  }
  const source = lire(fichier);
  const lue = fonctionDe(source, global);
  check(`${quoi} : l'adresse passe par internalPath, lue dans le gabarit et jouée`, lue !== null, fichier);
  if (!lue) continue;
  corps.add(lue.corps.replace(/\b(window|self)\.location/g, "LIEU.location"));
  // Une adresse que le lecteur refuse (un hôte invalide) lève une exception : la fonction la rattrape
  // et rend null. Une exception qui sort d'elle est comptée comme une réponse fausse, et dite.
  const internalPath = (a) => {
    try {
      return lue.f(a);
    } catch (e) {
      return `EXCEPTION ${e?.code ?? e?.message ?? e}`;
    }
  };
  const passees = AILLEURS.filter((a) => internalPath(a) !== null);
  check(`${quoi} : aucune adresse d'ailleurs ne passe (tabulation, retour à la ligne, //, \\, /.//, javascript:, un autre site, un hôte invalide, vide)`, passees.length === 0, JSON.stringify(passees.map((a) => [a, internalPath(a)])));
  const abimes = INTERNES.filter((a) => internalPath(a) !== a);
  check(`${quoi} : un chemin de ce site passe intact, paramètres et ancre compris`, abimes.length === 0, JSON.stringify(abimes.map((a) => [a, internalPath(a)])));
  check(`${quoi} : l'adresse complète de ce site se ramène à son chemin`, internalPath(`${ORIGINE}/admin/clients?x=1#y`) === "/admin/clients?x=1#y");
  const sorties = FUZZ.filter((a) => {
    const r = internalPath(a);
    return r !== null && (!r.startsWith("/") || r.startsWith("//") || atteint(r) !== ORIGINE);
  });
  check(`${quoi} : ${FUZZ.length} adresses piégées, aucune ne mène hors du site`, sorties.length === 0, JSON.stringify(sorties.slice(0, 8).map((a) => [a, internalPath(a)])));
  check(`${quoi} : plus aucun motif sur le texte brut`, !source.includes("/^\\/(?![") && !/\.test\((raw|rawCallback|n\.url)\)/.test(source), fichier);
  // L'appel : ce que la page ou le clic fait de la réponse.
  if (repli) {
    const appel = new RegExp(`const callbackUrl = (internalPath\\(params\\.get\\("callbackUrl"\\)\\) \\?\\? "${repli.replace(/\//g, "\\/")}");`).exec(source);
    check(`${quoi} : callbackUrl vient de internalPath, avec ${repli} à défaut, et c'est lui que suit le routeur`, appel !== null && /router\.push\(callbackUrl\)/.test(source), fichier);
    if (appel) {
      const joue = (lien) => new Function("internalPath", "params", `return ${appel[1]};`)(internalPath, new URLSearchParams(lien));
      check(`${quoi} : ?callbackUrl=/%09/evil.com (décodé par searchParams.get) ramène à ${repli}`, joue("callbackUrl=/%09/evil.com") === repli && joue("callbackUrl=%2F%0A%2Fevil.com") === repli && joue("") === repli && joue("callbackUrl=") === repli);
      check(`${quoi} : ?callbackUrl=/admin/clients%3Fpage%3D2 est suivi tel quel`, joue("callbackUrl=%2Fadmin%2Fclients%3Fpage%3D2%23liste") === "/admin/clients?page=2#liste");
    }
  }
}
check("la même fonction dans tous les gabarits (seul window ou self change)", corps.size === 1, `${corps.size} versions`);
{
  const cloche = lire("templates/notif-center/notification-bell.tsx");
  check("la cloche ne suit le lien que s'il est un chemin de ce site, et rien d'autre", /const lien = internalPath\(n\.url\);\s*\n\s*if \(lien\) window\.location\.assign\(lien\);/.test(cloche) && (cloche.match(/location\.assign\(/g) ?? []).length === 1);
  const sw = lire("templates/push/sw-push-handlers.ts");
  check("le clic sur une notification système ouvre le chemin de ce site, l'accueil sinon", /const url = internalPath\(\(event\.notification\.data as \{ url\?: string \}\)\?\.url\) \?\? "\/";/.test(sw) && /navigate\(url\)/.test(sw) && /openWindow\(url\)/.test(sw));
}
// Aucun gabarit ni aucune skill ne garde l'ancien filtre, ni ne le propose en correctif.
{
  const restes = [];
  const parcours = (rel) => {
    for (const e of readdirSync(join(ROOT, rel), { withFileTypes: true })) {
      const p = `${rel}/${e.name}`;
      if (e.isDirectory()) parcours(p);
      else if (e.isFile()) {
        const t = readFileSync(join(ROOT, p), "utf8");
        if (t.includes("/^\\/(?![") || /rawCallback && \/\^/.test(t)) restes.push(p);
      }
    }
  };
  for (const rel of ["templates", "skills"]) if (existsSync(join(ROOT, rel))) parcours(rel);
  check("aucun gabarit ni aucune skill ne contient plus l'ancien filtre (un motif sur le texte brut de l'adresse)", restes.length === 0, restes.join(", "));
}

// ── 2. L'adresse d'un abonnement : un service de notification connu ──
{
  const src = lire("templates/push/server-push.ts");
  const liste = /const PUSH_SERVICE_HOSTS = \[([\s\S]*?)\];/.exec(src);
  const hotes = liste ? [...liste[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]) : [];
  check("la liste des services est lisible dans le gabarit", hotes.length >= 4, src.slice(0, 200));
  // La règle écrite dans le gabarit, rejouée ici sur la liste lue.
  const regle = /url\.protocol !== "https:" \|\| url\.port \|\| url\.username \|\| url\.password/.test(src) && /host === known \|\| host\.endsWith\(`\.\$\{known\}`\)/.test(src);
  check("la règle : https, sans port ni identifiants, l'hôte ou l'un de ses sous-domaines", regle);
  const accepte = (endpoint) => {
    try {
      const url = new URL(endpoint);
      if (url.protocol !== "https:" || url.port || url.username || url.password) return false;
      const host = url.hostname.toLowerCase();
      return hotes.some((known) => host === known || host.endsWith(`.${known}`));
    } catch {
      return false;
    }
  };
  const VRAIS = [
    "https://fcm.googleapis.com/fcm/send/abc:def",
    "https://jmt17.google.com/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://web.push.apple.com/QabcDEF",
    "https://wns2-par02p.notify.windows.com/w/?token=abc",
  ];
  const FAUX = [
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://fcm.googleapis.com:8443/fcm/send/abc",
    "https://user:pass@fcm.googleapis.com/fcm/send/abc",
    "https://fcm.googleapis.com.exemple.invalid/fcm/send/abc",
    "https://exemple.invalid/fcm.googleapis.com",
    "https://notify.windows.com.exemple.invalid/w/",
    "https://faux-notify.windows.com.exemple.invalid/",
    "https://169.254.169.254/latest/meta-data/",
    "https://localhost/",
    "http://127.0.0.1:3000/api",
    "pas une adresse",
  ];
  check("les adresses des navigateurs passent (Chrome, Chrome en préversion, Firefox, Safari, Edge)", VRAIS.every(accepte), JSON.stringify(VRAIS.filter((v) => !accepte(v))));
  check("rien d'autre ne passe (http, un port, des identifiants, un hôte qui imite, une adresse interne)", !FAUX.some(accepte), JSON.stringify(FAUX.filter(accepte)));
  const routeur = lire("templates/push/push-router.ts");
  check("l'inscription refuse une adresse qui n'est pas celle d'un service", /\.refine\(isPushServiceEndpoint,/.test(routeur) && /import \{ isPushServiceEndpoint \} from "~\/server\/push"/.test(routeur));
  check("l'envoi saute une adresse enregistrée avant la liste", /if \(!isPushServiceEndpoint\(s\.endpoint\)\) continue;/.test(src));
  const securite = lire("skills/security/SKILL.md");
  check("/security nomme les mêmes services que le gabarit", hotes.every((h) => securite.includes(`\`${h}\``)), hotes.filter((h) => !securite.includes(`\`${h}\``)).join(", "));
}

// ── 3. Stripe : le gabarit et les commandes ──
{
  const gabarit = lire("scripts/setup-stripe.mjs");
  check("le gabarit de paiement ne passe plus payment_method_types (retiré des types en stripe 23)", !/^\s*payment_method_types\s*:/m.test(gabarit));
  const skill = lire("skills/add-stripe/SKILL.md");
  check("/add-stripe installe stripe épinglé sur sa version majeure", /pnpm add stripe@\^23\b/.test(skill) && !/pnpm add stripe(\s|`|$)/m.test(skill));

  // `stripe config --list` écrit la clé de test en clair : aucune skill ne le lance sans filtre.
  const nus = [];
  const skillsDir = join(ROOT, "skills");
  for (const nom of readdirSync(skillsDir)) {
    const f = join(skillsDir, nom, "SKILL.md");
    if (!existsSync(f)) continue;
    readFileSync(f, "utf8")
      .split(/\r?\n/)
      .forEach((ligne, i) => {
        if (!/stripe config --list/.test(ligne)) return;
        // Une commande à lancer (pas une phrase qui la nomme pour l'interdire) : elle est filtrée.
        const commande = /^\s*(stripe config --list|[A-Z_]+=\$\(stripe config --list)/.test(ligne) || /^\s*```/.test(ligne);
        const filtree = /stripe config --list[^|\n]*\|\s*grep -E/.test(ligne);
        if (commande && !filtree) nus.push(`${nom}:${i + 1}`);
      });
  }
  check("aucune skill ne lance `stripe config --list` sans filtrer ce qu'il affiche", nus.length === 0, nus.join(", "));
  check("/add-stripe ne lit du profil que le nom du compte et son identifiant", /stripe config --list 2>\/dev\/null \| grep -E '[^']*display_name\|account_id/.test(skill));
  const commandes = skill.split(/\r?\n/).filter((l) => /^\s*stripe (listen|trigger|products|prices|webhook_endpoints)\b/.test(l));
  const sansProfil = commandes.filter((l) => !l.includes("<STRIPE_PROFILE>"));
  check("chaque commande Stripe de /add-stripe porte le profil du projet", commandes.length >= 3 && sansProfil.length === 0, sansProfil.join(" | "));
}

// ── 4. Stripe : les adresses de retour du paiement (revue finale 8.M3) ──
// Le routeur de paiement que pose setup-stripe.mjs lit l'adresse du site dans src/lib/site-url.ts,
// jamais `NEXT_PUBLIC_APP_URL ?? "http://localhost:3000"` : un site dont l'adresse de production
// manquait renvoyait l'acheteur sur localhost après le paiement. Le gabarit est joué sur un projet
// de recette, la pile du poste jamais lue.
if (existsSync(join(ROOT, "scripts", "setup-stripe.mjs"))) {
  const work = mkdtempSync(join(tmpdir(), "hv-stripe-setup-"));
  try {
    const projet = join(work, "projet");
    mkdirSync(join(projet, "src", "server", "api"), { recursive: true });
    writeFileSync(join(projet, "package.json"), JSON.stringify({ name: "boutique", private: true }));
    writeFileSync(join(projet, "src", "server", "api", "trpc.ts"), "export const protectedProcedure = null;\nexport const createTRPCRouter = null;\n");
    const env = { ...process.env, HYPERVIBE_STACK_HOME: join(work, "maison") };
    delete env.HYPERVIBE_STACK_HOST;
    const r = spawnSync(process.execPath, [join(ROOT, "scripts", "setup-stripe.mjs")], { cwd: projet, env, encoding: "utf8", windowsHide: true, timeout: 120000 });
    const routeur = existsSync(join(projet, "src", "server", "api", "routers", "payment.ts")) ? readFileSync(join(projet, "src", "server", "api", "routers", "payment.ts"), "utf8") : "";
    check("setup-stripe.mjs pose le routeur de paiement", r.status === 0 && routeur.includes("createCheckoutSession"), (r.stderr || r.stdout || "").trim().slice(-300));
    check("... ses adresses de retour lisent l'adresse du site (siteUrl), jamais un repli écrit sur localhost (revue finale 8.M3)", routeur.includes('import { siteUrl } from "~/lib/site-url";') && /const appUrl = siteUrl\(\);/.test(routeur) && !routeur.includes("localhost"), routeur.slice(0, 400));
    // Qui peut demander une page de paiement : une personne connectée quand le projet a des comptes,
    // sinon tout le monde, compté par adresse (banc du 12/12/2026 : la route était publique sans limite).
    const pose = (nom, trpc) => {
      const p = join(work, nom);
      mkdirSync(join(p, "src", "server", "api"), { recursive: true });
      writeFileSync(join(p, "package.json"), JSON.stringify({ name: nom, private: true }));
      writeFileSync(join(p, "src", "server", "api", "trpc.ts"), trpc);
      const jouer = () => spawnSync(process.execPath, [join(ROOT, "scripts", "setup-stripe.mjs")], { cwd: p, env, encoding: "utf8", windowsHide: true, timeout: 120000 });
      const un = jouer();
      return { dit: un.stdout ?? "", texte: readFileSync(join(p, "src", "server", "api", "routers", "payment.ts"), "utf8"), redit: () => jouer().stdout ?? "" };
    };
    const emploie = (t, p) => t.includes(`import { createTRPCRouter, ${p} } from`) && t.includes(`createCheckoutSession: ${p}\n`);
    const BASE = "export const createTRPCRouter = null;\nexport const publicProcedure = null;\n";
    const LIMITE = "export const rateLimitedProcedure = publicProcedure;\n";
    const comptes = pose("comptes", `${BASE}export const protectedProcedure = null;\n${LIMITE}`);
    const limitee = pose("limitee", `${BASE}${LIMITE}`);
    const nue = pose("nue", `${BASE}// rateLimitedProcedure : pas encore posée\n`);
    check("... avec des comptes, la route de paiement demande une personne connectée", emploie(comptes.texte, "protectedProcedure") && !comptes.dit.includes("RATE_LIMIT_MISSING"), comptes.texte.slice(0, 300));
    check("... sans comptes, elle est limitée par adresse, jamais publique sans limite", emploie(limitee.texte, "rateLimitedProcedure") && !limitee.texte.includes("publicProcedure") && !limitee.dit.includes("RATE_LIMIT_MISSING"), limitee.texte.slice(0, 300));
    check("... sans procédure limitée (la nommer en commentaire n'en est pas une), le code compile encore et le manque est dit, une fois", emploie(nue.texte, "publicProcedure") && nue.dit.includes("RATE_LIMIT_MISSING") && !nue.redit().includes("RATE_LIMIT_MISSING"), nue.dit.slice(-300));
    check("... et la skill dit quoi faire de ce manque", /RATE_LIMIT_MISSING[\s\S]{0,400}setup-security\.mjs[\s\S]{0,300}rateLimitedProcedure/.test(lire("skills/add-stripe/SKILL.md")));
    check("... et le fichier de l'adresse du site est posé avec lui", existsSync(join(projet, "src", "lib", "site-url.ts")) && readFileSync(join(projet, "src", "lib", "site-url.ts"), "utf8").includes("export function siteUrl()"));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// ── La page du compte porte son SessionProvider ──
// useSession() sans fournisseur fait échouer `next build` au pré-rendu de /account, et rien d'autre
// dans un projet n'est sûr de le fournir (banc solo du 04/11/2026, un site sans en-tête).
for (const f of ["plain", "i18n"]) {
  const t = lire(`templates/auth-account/${f}.tsx`);
  check(`templates/auth-account/${f}.tsx : la page enveloppe son contenu dans un SessionProvider, et useSession n'est lu que dessous`, /export default function AccountPage\(\)\s*\{\s*return \(\s*<SessionProvider>\s*<AccountContent \/>\s*<\/SessionProvider>/.test(t) && t.indexOf("= useSession()") > t.indexOf("function AccountContent()"), t.slice(0, 300));
}

// ── Les bibliothèques dont les gabarits appellent l'API : leur version majeure épinglée (report de la 3.4.28 / 2.5.7) ──
// web-push 4 est un module ESM sans export par défaut : templates/push/server-push.ts (import webpush)
// ne démarrait plus sur un projet neuf. import * as webpush n'en sort pas : il casse à l'exécution en 3.
{
  const push = lire("skills/add-push-notification/SKILL.md").replace(/\r\n/g, "\n");
  const serveur = lire("templates/push/server-push.ts");
  check("/add-push-notification installe web-push 3 et ses types 3, jamais une version flottante", /pnpm add "web-push@\^3\.6\.7"/.test(push) && /pnpm add -D "@types\/web-push@\^3\.6\.4"/.test(push) && !/pnpm add (-D )?(@types\/)?web-push(\s|$)/m.test(push));
  check("... le gabarit garde l'import par défaut que la 3 sait charger", /^import webpush from "web-push";$/m.test(serveur));
  const zero = push.slice(push.indexOf("## Step 0"), push.indexOf("## Step 1"));
  check("... à la relance, la version du projet est lue et repassée en 3 avant le menu", /node_modules\/web-push\/package\.json/.test(zero) && /Anything but `ok`: run `cd <WEB_DIR> && pnpm add "web-push@\^3\.6\.7" && pnpm add -D "@types\/web-push@\^3\.6\.4"`/.test(zero) && zero.indexOf("Anything but `ok`") < zero.indexOf("Then the menu"));
  check("... et le générateur de clés VAPID dit la même version", /pnpm add \\"web-push@\^3\.6\.7\\"/.test(lire("scripts/generate-vapid-keys.mjs")));
  const contact = lire("skills/_create-contact-page/SKILL.md");
  check("_create-contact-page installe @hookform/resolvers épinglé sur sa version majeure", /pnpm add react-hook-form "@hookform\/resolvers@\^7"/.test(contact) && !/pnpm add react-hook-form @hookform\/resolvers /.test(contact));
}

// ── Une seule version majeure de zod par projet (13/11/2026) ──
// /bootstrap passe l'échafaudage en zod 4 (zod 3 : faille haute à l'audit). Aucun gabarit ne
// ramène zod 3, et aucun n'écrit ce que zod 4 a retiré.
{
  const contact = lire("skills/_create-contact-page/SKILL.md");
  check("_create-contact-page n'installe zod que s'il manque, en 4, et jamais zod 3", /pnpm add "zod@\^4\.6\.7"\s+# only when zod itself is missing/.test(contact) && !/zod@\^3/.test(contact));
  const fichiers = [];
  const parcourir = (rel) => {
    const abs = join(ROOT, rel);
    if (!existsSync(abs)) return;
    for (const nom of readdirSync(abs)) {
      const r = `${rel}/${nom}`;
      if (statSync(join(ROOT, r)).isDirectory()) parcourir(r);
      else if (/\.(tsx?|mjs|md)$/.test(nom) && !r.startsWith("tests/")) fichiers.push(r);
    }
  };
  parcourir("templates");
  parcourir("scripts");
  parcourir("skills");
  const zod = fichiers.filter((f) => /from ["']zod["']|\bz\.object\(/.test(lire(f)));
  const retires = zod.flatMap((f) => {
    const t = lire(f);
    const trouves = [];
    if (/\berrorMap\b|\binvalid_type_error\b|\brequired_error\b/.test(t)) trouves.push("errorMap / *_error");
    if (/\bz\.record\(\s*z\.[a-z]+\(\)\s*\)/.test(t)) trouves.push("z.record à un argument");
    if (/ZodError[\s\S]{0,200}\.errors\b/.test(t)) trouves.push("ZodError.errors");
    return trouves.map((x) => `${f} : ${x}`);
  });
  check("aucun gabarit n'écrit ce que zod 4 a retiré (errorMap, z.record à un argument, ZodError.errors)", zod.length > 5 && retires.length === 0, retires.join(" | ") || `${zod.length} fichiers`);
}

// ── La politique de confidentialité générée (13/11/2026) ──
{
  const plain = lire("templates/privacy-policy/plain.tsx");
  const i18n = lire("templates/privacy-policy/i18n.tsx");
  const couleur = /\b(?:bg|text|border|ring)-(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone)-\d{2,3}\b/;
  check("la politique n'emploie que les jetons du thème, jamais les couleurs par défaut de Tailwind", !couleur.test(plain) && !couleur.test(i18n), couleur.exec(plain + i18n)?.[0]);
  check("... aucun rappel « Pensez à remplacer » affiché aux visiteurs", !/Pensez à remplacer|sections\.controller\.placeholder/.test(plain + i18n) && !/"placeholder"/.test(lire("templates/privacy-policy/messages-fr.json") + lire("templates/privacy-policy/messages-en.json")));
  const deux = (t) => /^const CONTROLLER = "\{\{CONTROLLER\}\}";$/m.test(t) && /^const CONTACT_EMAIL = "\{\{CONTACT_EMAIL\}\}";$/m.test(t);
  check("... le responsable et son adresse en un seul endroit, en tête de page", deux(plain) && deux(i18n) && /<strong>\{CONTROLLER\}<\/strong>/.test(plain) && /project: CONTROLLER,/.test(i18n));
  const man = JSON.parse(lire("templates/privacy-policy/manifest.json"));
  const garde = (p) => man.preserveSubstitutions.some((s) => s.placeholder === p);
  check("... et le passage à la page traduite les garde (preserveSubstitutions)", garde("CONTROLLER") && garde("CONTACT_EMAIL"));
  const ancienne = '<strong>{"atelier-photo"}</strong>';
  const re = new RegExp(man.preserveSubstitutions.find((s) => s.placeholder === "CONTROLLER").extractRegex);
  check("... y compris depuis une page écrite avant (le nom en gras)", re.exec(ancienne)?.[1] === "atelier-photo" && re.exec('const CONTROLLER = "Atelier SAS";')?.[1] === "Atelier SAS");
  const boot = lire("scripts/bootstrap-init.mjs");
  check("/bootstrap les remplit : le nom du projet et l'adresse d'exemple, que la skill remplace", /CONTROLLER: name,\n\s*CONTACT_EMAIL: "contact@example\.com",/.test(boot));
  const skill = lire("skills/bootstrap/SKILL.md").replace(/\r\n/g, "\n");
  check("... la skill écrit le responsable et l'adresse de 7b.1 dans ces deux constantes", /two constants at the top of that page[^\n]*`CONTROLLER`[^\n]*`CONTACT_EMAIL`/.test(skill));
  check("... et ne lie que des pages qui existent (jamais de mentions légales absentes)", /\*\*Link only to a page that exists\*\*/.test(skill) && /never leave a link that answers 404/.test(skill));
}

console.log(`\n${checks - failures}/${checks} verifications`);
process.exitCode = failures ? 1 : 0;
